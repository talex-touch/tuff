import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const ERRORS_MODULE = code`
  export class ConfigError extends Error {
    path: string

    constructor(path: string, message: string) {
      super(path + ': ' + message)
      this.name = 'ConfigError'
      this.path = path
    }
  }

  export function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
  }
`

export const refactorSplitConfigSchema: BenchmarkTask = {
  id: 'refactor-split-config-schema',
  title: 'Split a monolithic config validator into per-section modules',
  category: 'refactor',
  difficulty: 'medium',
  tags: ['multi-file', 'module-boundaries', 'validation'],
  prompt: [
    '`src/config.ts` validates the whole app config in one 80-line function. Split it so each',
    'section can be validated and tested on its own:',
    '',
    '- `src/config/errors.ts`: `ConfigError` (with its `path` property) and the `isObject` helper.',
    '- `src/config/server.ts`: `parseServerConfig(raw: unknown): ServerConfig`',
    '- `src/config/database.ts`: `parseDatabaseConfig(raw: unknown): DatabaseConfig`',
    '- `src/config/logging.ts`: `parseLoggingConfig(raw: unknown): LoggingConfig`',
    '- `src/config/index.ts`: `parseConfig(raw: unknown): AppConfig` composed from the three section',
    '  parsers, re-exporting the section parsers, their types and `ConfigError`.',
    '',
    'Each section parser receives that section\'s raw value (possibly `undefined`) and must keep the',
    'exact defaults and error messages of today, including the full path prefix (for example',
    '`server.port: must be an integer between 1 and 65535`). Section modules may import only from',
    '`./errors.ts` — never from each other, from `./index.ts` or from `../config.ts`. Finally,',
    'turn `src/config.ts` into a thin re-export of `./config/index.ts` with no validation logic left',
    'in it, so existing imports (see `src/app.ts`) keep working.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('app-config'),
    'src/config.ts': code`
      export interface ServerConfig {
        host: string
        port: number
        tls: boolean
      }

      export interface DatabaseConfig {
        url: string
        poolSize: number
      }

      export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

      export interface LoggingConfig {
        level: LogLevel
        json: boolean
      }

      export interface AppConfig {
        server: ServerConfig
        database: DatabaseConfig
        logging: LoggingConfig
      }

      export class ConfigError extends Error {
        path: string

        constructor(path: string, message: string) {
          super(path + ': ' + message)
          this.name = 'ConfigError'
          this.path = path
        }
      }

      function isObject(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null && !Array.isArray(value)
      }

      const LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error']

      export function parseConfig(raw: unknown): AppConfig {
        if (!isObject(raw)) throw new ConfigError('$', 'must be an object')

        const server = raw.server ?? {}
        if (!isObject(server)) throw new ConfigError('server', 'must be an object')
        const host = server.host ?? '127.0.0.1'
        if (typeof host !== 'string' || host.length === 0) {
          throw new ConfigError('server.host', 'must be a non-empty string')
        }
        const port = server.port ?? 8080
        if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
          throw new ConfigError('server.port', 'must be an integer between 1 and 65535')
        }
        const tls = server.tls ?? false
        if (typeof tls !== 'boolean') throw new ConfigError('server.tls', 'must be a boolean')

        const database = raw.database
        if (database === undefined) throw new ConfigError('database', 'is required')
        if (!isObject(database)) throw new ConfigError('database', 'must be an object')
        const url = database.url
        if (typeof url !== 'string' || !/^(postgres:\/\/|sqlite:)/.test(url)) {
          throw new ConfigError('database.url', 'must start with postgres:// or sqlite:')
        }
        const poolSize = database.poolSize ?? 10
        if (typeof poolSize !== 'number' || !Number.isInteger(poolSize) || poolSize < 1 || poolSize > 100) {
          throw new ConfigError('database.poolSize', 'must be an integer between 1 and 100')
        }

        const logging = raw.logging ?? {}
        if (!isObject(logging)) throw new ConfigError('logging', 'must be an object')
        const level = logging.level ?? 'info'
        if (typeof level !== 'string' || !LEVELS.includes(level as LogLevel)) {
          throw new ConfigError('logging.level', 'must be one of ' + LEVELS.join(', '))
        }
        const json = logging.json ?? false
        if (typeof json !== 'boolean') throw new ConfigError('logging.json', 'must be a boolean')

        return {
          server: { host, port, tls },
          database: { url, poolSize },
          logging: { level: level as LogLevel, json }
        }
      }
    `,
    'src/app.ts': code`
      import { parseConfig, type AppConfig } from './config.ts'

      export function describeApp(raw: unknown): string {
        const config: AppConfig = parseConfig(raw)
        return config.server.host + ':' + config.server.port + ' -> ' + config.database.url + ' [' + config.logging.level + ']'
      }
    `,
  },
  verifier: nodeVerifier(code`
    const SECTIONS = ['server', 'database', 'logging']
    const VALID = { server: { port: 9000 }, database: { url: 'sqlite:app.db' }, logging: { json: true } }
    function thrown(fn) {
      try {
        fn()
      } catch (error) {
        return error
      }
      throw new Error('expected a ConfigError to be thrown')
    }
    function importsOf(rel) {
      return [...read(rel).matchAll(/(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]/g)].map((m) => m[1])
    }

    check('section modules exist and export their parsers', async () => {
      for (const section of SECTIONS) {
        const rel = 'src/config/' + section + '.ts'
        assert.ok(exists(rel), rel + ' is missing')
        const mod = await load(rel)
        const name = 'parse' + section[0].toUpperCase() + section.slice(1) + 'Config'
        assert.equal(typeof mod[name], 'function', rel + ' must export ' + name)
      }
      assert.ok(exists('src/config/errors.ts'), 'src/config/errors.ts is missing')
      assert.ok(exists('src/config/index.ts'), 'src/config/index.ts is missing')
    })
    check('section parsers keep defaults and path-prefixed errors', async () => {
      const { parseServerConfig } = await load('src/config/server.ts')
      const { parseDatabaseConfig } = await load('src/config/database.ts')
      const { parseLoggingConfig } = await load('src/config/logging.ts')
      assert.deepEqual(parseServerConfig(undefined), { host: '127.0.0.1', port: 8080, tls: false })
      assert.deepEqual(parseLoggingConfig(undefined), { level: 'info', json: false })
      assert.deepEqual(parseDatabaseConfig({ url: 'postgres://db' }), { url: 'postgres://db', poolSize: 10 })
      let e = thrown(() => parseServerConfig({ port: 0 }))
      assert.equal(e.name, 'ConfigError')
      assert.equal(e.path, 'server.port')
      assert.equal(e.message, 'server.port: must be an integer between 1 and 65535')
      e = thrown(() => parseDatabaseConfig(undefined))
      assert.equal(e.message, 'database: is required')
      e = thrown(() => parseDatabaseConfig({ url: 'mysql://x' }))
      assert.equal(e.message, 'database.url: must start with postgres:// or sqlite:')
      e = thrown(() => parseLoggingConfig({ level: 'verbose' }))
      assert.equal(e.message, 'logging.level: must be one of debug, info, warn, error')
      e = thrown(() => parseServerConfig([]))
      assert.equal(e.message, 'server: must be an object')
    })
    check('parseConfig composes the sections with unchanged behaviour', async () => {
      const index = await load('src/config/index.ts')
      assert.deepEqual(index.parseConfig(VALID), {
        server: { host: '127.0.0.1', port: 9000, tls: false },
        database: { url: 'sqlite:app.db', poolSize: 10 },
        logging: { level: 'info', json: true }
      })
      assert.equal(thrown(() => index.parseConfig(null)).message, '$: must be an object')
      assert.equal(thrown(() => index.parseConfig({ ...VALID, database: { url: 'sqlite:x', poolSize: 500 } })).message, 'database.poolSize: must be an integer between 1 and 100')
      assert.equal(typeof index.ConfigError, 'function')
      assert.equal(typeof index.parseServerConfig, 'function')
    })
    check('section modules import only ./errors.ts', () => {
      for (const section of SECTIONS) {
        const rel = 'src/config/' + section + '.ts'
        const local = importsOf(rel).filter((spec) => spec.startsWith('.'))
        assert.deepEqual(local.filter((spec) => spec !== './errors.ts'), [], rel + ' imports ' + local.join(', '))
      }
    })
    check('validation lives in the section modules only', () => {
      assert.match(read('src/config/server.ts'), /65535/)
      assert.match(read('src/config/database.ts'), /poolSize/)
      assert.match(read('src/config/logging.ts'), /verbose|debug/)
      for (const rel of ['src/config.ts', 'src/config/index.ts']) {
        const text = read(rel)
        assert.ok(!/65535|postgres:|poolSize\s*</.test(text), rel + ' still contains section validation')
      }
      const shim = read('src/config.ts').split('\n').filter((line) => line.trim() && !line.trim().startsWith('//'))
      assert.ok(shim.length <= 6, 'src/config.ts should be a thin re-export, has ' + shim.length + ' lines')
      assert.ok(!/\bthrow\b/.test(read('src/config.ts')), 'src/config.ts still throws')
    })
    check('existing imports of src/config.ts keep working', async () => {
      const { describeApp } = await load('src/app.ts')
      assert.equal(describeApp(VALID), '127.0.0.1:9000 -> sqlite:app.db [info]')
      const legacy = await load('src/config.ts')
      assert.equal(typeof legacy.parseConfig, 'function')
      assert.equal(thrown(() => legacy.parseConfig({ database: { url: 'sqlite:x' }, logging: { json: 1 } })).message, 'logging.json: must be a boolean')
    })
  `),
  oracleSolution: {
    files: {
      'src/config/errors.ts': ERRORS_MODULE,
      'src/config/server.ts': code`
        import { ConfigError, isObject } from './errors.ts'

        export interface ServerConfig {
          host: string
          port: number
          tls: boolean
        }

        export function parseServerConfig(raw: unknown): ServerConfig {
          const server = raw ?? {}
          if (!isObject(server)) throw new ConfigError('server', 'must be an object')
          const host = server.host ?? '127.0.0.1'
          if (typeof host !== 'string' || host.length === 0) {
            throw new ConfigError('server.host', 'must be a non-empty string')
          }
          const port = server.port ?? 8080
          if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
            throw new ConfigError('server.port', 'must be an integer between 1 and 65535')
          }
          const tls = server.tls ?? false
          if (typeof tls !== 'boolean') throw new ConfigError('server.tls', 'must be a boolean')
          return { host, port, tls }
        }
      `,
      'src/config/database.ts': code`
        import { ConfigError, isObject } from './errors.ts'

        export interface DatabaseConfig {
          url: string
          poolSize: number
        }

        export function parseDatabaseConfig(raw: unknown): DatabaseConfig {
          if (raw === undefined) throw new ConfigError('database', 'is required')
          if (!isObject(raw)) throw new ConfigError('database', 'must be an object')
          const url = raw.url
          if (typeof url !== 'string' || !/^(postgres:\/\/|sqlite:)/.test(url)) {
            throw new ConfigError('database.url', 'must start with postgres:// or sqlite:')
          }
          const poolSize = raw.poolSize ?? 10
          if (typeof poolSize !== 'number' || !Number.isInteger(poolSize) || poolSize < 1 || poolSize > 100) {
            throw new ConfigError('database.poolSize', 'must be an integer between 1 and 100')
          }
          return { url, poolSize }
        }
      `,
      'src/config/logging.ts': code`
        import { ConfigError, isObject } from './errors.ts'

        export type LogLevel = 'debug' | 'info' | 'warn' | 'error'

        export interface LoggingConfig {
          level: LogLevel
          json: boolean
        }

        const LEVELS: readonly LogLevel[] = ['debug', 'info', 'warn', 'error']

        export function parseLoggingConfig(raw: unknown): LoggingConfig {
          const logging = raw ?? {}
          if (!isObject(logging)) throw new ConfigError('logging', 'must be an object')
          const level = logging.level ?? 'info'
          if (typeof level !== 'string' || !LEVELS.includes(level as LogLevel)) {
            throw new ConfigError('logging.level', 'must be one of ' + LEVELS.join(', '))
          }
          const json = logging.json ?? false
          if (typeof json !== 'boolean') throw new ConfigError('logging.json', 'must be a boolean')
          return { level: level as LogLevel, json }
        }
      `,
      'src/config/index.ts': code`
        import { parseDatabaseConfig, type DatabaseConfig } from './database.ts'
        import { ConfigError, isObject } from './errors.ts'
        import { parseLoggingConfig, type LoggingConfig } from './logging.ts'
        import { parseServerConfig, type ServerConfig } from './server.ts'

        export { ConfigError } from './errors.ts'
        export { parseDatabaseConfig, type DatabaseConfig } from './database.ts'
        export { parseLoggingConfig, type LogLevel, type LoggingConfig } from './logging.ts'
        export { parseServerConfig, type ServerConfig } from './server.ts'

        export interface AppConfig {
          server: ServerConfig
          database: DatabaseConfig
          logging: LoggingConfig
        }

        export function parseConfig(raw: unknown): AppConfig {
          if (!isObject(raw)) throw new ConfigError('$', 'must be an object')
          return {
            server: parseServerConfig(raw.server),
            database: parseDatabaseConfig(raw.database),
            logging: parseLoggingConfig(raw.logging)
          }
        }
      `,
      'src/config.ts': code`
        export * from './config/index.ts'
      `,
    },
  },
}
