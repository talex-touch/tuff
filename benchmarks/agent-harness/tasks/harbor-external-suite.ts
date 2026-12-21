import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

/**
 * 10 self-contained Harbor / Terminal-Bench 2 external engineering tasks covering
 * real-world systems, security, parsing, concurrency/FSM, and tooling invariants.
 *
 * Every task fails on its untouched baseline fixture (0/10) and passes with its
 * oracle solution (10/10), and round-trips losslessly through `harbor-adapter.ts`.
 */

const task01SemverRange: BenchmarkTask = {
  id: 'harbor-ext-01-semver-range-matcher',
  title: 'Fix caret and tilde semver range matching including 0.x and prereleases',
  category: 'bugfix',
  difficulty: 'medium',
  tags: ['harbor', 'semver', 'parsing'],
  prompt: [
    'Fix `satisfies(version, range)` in `src/semver.ts` to properly handle `^` (caret), `~` (tilde),',
    'exact versions, 0.x caret rules (`^0.2.3` => `>=0.2.3 <0.3.0`, `^0.0.3` => `=0.0.3`), and',
    'prerelease exclusion unless the range comparator itself targets the same major.minor.patch.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('semver-lite'),
    'src/semver.ts': code`
      export function satisfies(version: string, range: string): boolean {
        const cleanV = version.replace(/^v/, '')
        const cleanR = range.replace(/^[~^]/, '')
        return cleanV === cleanR
      }
    `,
  },
  verifier: nodeVerifier(code`
    check('caret >=1.0.0 allows minor and patch bumps only', async () => {
      const { satisfies } = await load('src/semver.ts')
      assert.equal(satisfies('1.2.3', '^1.2.3'), true)
      assert.equal(satisfies('1.9.0', '^1.2.3'), true)
      assert.equal(satisfies('2.0.0', '^1.2.3'), false)
      assert.equal(satisfies('1.2.2', '^1.2.3'), false)
    })
    check('caret 0.x rules restrict breaking minor/patch bumps', async () => {
      const { satisfies } = await load('src/semver.ts')
      assert.equal(satisfies('0.2.9', '^0.2.3'), true)
      assert.equal(satisfies('0.3.0', '^0.2.3'), false)
      assert.equal(satisfies('0.0.3', '^0.0.3'), true)
      assert.equal(satisfies('0.0.4', '^0.0.3'), false)
    })
    check('tilde allows patch bumps only and excludes unrelated prereleases', async () => {
      const { satisfies } = await load('src/semver.ts')
      assert.equal(satisfies('1.2.9', '~1.2.3'), true)
      assert.equal(satisfies('1.3.0', '~1.2.3'), false)
      assert.equal(satisfies('1.3.0-alpha.1', '^1.2.3'), false)
      assert.equal(satisfies('1.2.3-beta.2', '^1.2.3-beta.1'), true)
    })
  `),
  oracleSolution: {
    files: {
      'src/semver.ts': code`
        interface ParsedSemver {
          major: number
          minor: number
          patch: number
          pre: string | null
        }

        function parse(raw: string): ParsedSemver {
          const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(raw.trim())
          if (!m) throw new Error('Invalid semver: ' + raw)
          return {
            major: Number(m[1]),
            minor: Number(m[2]),
            patch: Number(m[3]),
            pre: m[4] ?? null,
          }
        }

        function cmpCore(a: ParsedSemver, b: ParsedSemver): number {
          if (a.major !== b.major) return a.major - b.major
          if (a.minor !== b.minor) return a.minor - b.minor
          return a.patch - b.patch
        }

        function cmp(a: ParsedSemver, b: ParsedSemver): number {
          const core = cmpCore(a, b)
          if (core !== 0) return core
          if (a.pre === null && b.pre === null) return 0
          if (a.pre === null) return 1
          if (b.pre === null) return -1
          return a.pre.localeCompare(b.pre)
        }

        export function satisfies(version: string, range: string): boolean {
          const v = parse(version)
          const trimmed = range.trim()
          const op = trimmed.startsWith('^') || trimmed.startsWith('~') ? trimmed[0] : '='
          const target = parse(op === '=' ? trimmed : trimmed.slice(1))

          if (v.pre !== null) {
            if (target.pre === null || cmpCore(v, target) !== 0) return false
          }

          if (op === '=') return cmp(v, target) === 0
          if (cmp(v, target) < 0) return false

          if (op === '~') {
            return v.major === target.major && v.minor === target.minor
          }
          if (target.major > 0) return v.major === target.major
          if (target.minor > 0) return v.major === 0 && v.minor === target.minor
          return v.major === 0 && v.minor === 0 && v.patch === target.patch
        }
      `,
    },
  },
}

const task02LruTtlCache: BenchmarkTask = {
  id: 'harbor-ext-02-lru-ttl-cache',
  title: 'Implement capacity-bounded LRU cache with monotonic TTL expiration',
  category: 'feature',
  difficulty: 'medium',
  tags: ['harbor', 'cache', 'lru', 'ttl'],
  prompt: [
    'Implement `LruTtlCache<K, V>` in `src/cache.ts` with constructor `{ capacity, defaultTtlMs, now }`.',
    'Support `get(key)`, `set(key, value, ttlMs?)`, `has(key)`, `size()`, and `prune()`.',
    'Accessing a live key refreshes recency; expired keys must not be returned or counted after `prune()`.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('lru-ttl-cache'),
    'src/cache.ts': code`
      export interface CacheOptions {
        capacity: number
        defaultTtlMs: number
        now?: () => number
      }

      export class LruTtlCache<K, V> {
        private store = new Map<K, V>()
        constructor(_options: CacheOptions) {}
        get(key: K): V | undefined {
          return this.store.get(key)
        }
        set(key: K, value: V, _ttlMs?: number): void {
          this.store.set(key, value)
        }
        has(key: K): boolean {
          return this.store.has(key)
        }
        size(): number {
          return this.store.size
        }
        prune(): number {
          return 0
        }
      }
    `,
  },
  verifier: nodeVerifier(code`
    check('evicts least-recently-used entry and refreshes recency on get()', async () => {
      const { LruTtlCache } = await load('src/cache.ts')
      let clock = 1000
      const cache = new LruTtlCache({ capacity: 2, defaultTtlMs: 5000, now: () => clock })
      cache.set('a', 1)
      cache.set('b', 2)
      assert.equal(cache.get('a'), 1)
      cache.set('c', 3)
      assert.equal(cache.get('b'), undefined)
      assert.equal(cache.get('a'), 1)
      assert.equal(cache.get('c'), 3)
      assert.equal(cache.size(), 2)
    })
    check('expires entries by TTL and prunes expired count', async () => {
      const { LruTtlCache } = await load('src/cache.ts')
      let clock = 1000
      const cache = new LruTtlCache({ capacity: 4, defaultTtlMs: 100, now: () => clock })
      cache.set('short', 'x', 50)
      cache.set('long', 'y', 200)
      clock = 1060
      assert.equal(cache.has('short'), false)
      assert.equal(cache.get('short'), undefined)
      assert.equal(cache.get('long'), 'y')
      clock = 1250
      assert.equal(cache.prune(), 1)
      assert.equal(cache.size(), 0)
    })
  `),
  oracleSolution: {
    files: {
      'src/cache.ts': code`
        export interface CacheOptions {
          capacity: number
          defaultTtlMs: number
          now?: () => number
        }

        interface Entry<V> {
          value: V
          expiresAt: number
        }

        export class LruTtlCache<K, V> {
          private readonly capacity: number
          private readonly defaultTtlMs: number
          private readonly now: () => number
          private readonly map = new Map<K, Entry<V>>()

          constructor(options: CacheOptions) {
            this.capacity = Math.max(1, Math.floor(options.capacity))
            this.defaultTtlMs = Math.max(1, Math.floor(options.defaultTtlMs))
            this.now = options.now ?? Date.now
          }

          get(key: K): V | undefined {
            const entry = this.map.get(key)
            if (!entry) return undefined
            if (entry.expiresAt <= this.now()) {
              this.map.delete(key)
              return undefined
            }
            this.map.delete(key)
            this.map.set(key, entry)
            return entry.value
          }

          set(key: K, value: V, ttlMs?: number): void {
            const ttl = ttlMs !== undefined ? ttlMs : this.defaultTtlMs
            const now = this.now()
            this.prune()
            this.map.delete(key)
            while (this.map.size >= this.capacity) {
              const oldest = this.map.keys().next().value
              if (oldest === undefined) break
              this.map.delete(oldest)
            }
            this.map.set(key, { value, expiresAt: now + ttl })
          }

          has(key: K): boolean {
            const entry = this.map.get(key)
            if (!entry) return false
            if (entry.expiresAt <= this.now()) {
              this.map.delete(key)
              return false
            }
            return true
          }

          size(): number {
            this.prune()
            return this.map.size
          }

          prune(): number {
            const now = this.now()
            let removed = 0
            for (const [key, entry] of this.map) {
              if (entry.expiresAt <= now) {
                this.map.delete(key)
                removed += 1
              }
            }
            return removed
          }
        }
      `,
    },
  },
}

const task03HeaderRedactor: BenchmarkTask = {
  id: 'harbor-ext-03-http-header-redactor',
  title: 'Strip sensitive HTTP headers case-insensitively on cross-origin redirects',
  category: 'bugfix',
  difficulty: 'easy',
  tags: ['harbor', 'security', 'http'],
  prompt: [
    'Fix `prepareRedirectHeaders(fromUrl, toUrl, headers)` in `src/redirect-headers.ts` so that',
    'same-origin redirects preserve all headers, while cross-origin redirects strip `Authorization`,',
    '`Proxy-Authorization`, `Cookie`, and `X-Api-Key` regardless of header casing without mutating input.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('redirect-headers'),
    'src/redirect-headers.ts': code`
      export function prepareRedirectHeaders(
        _fromUrl: string,
        _toUrl: string,
        headers: Record<string, string>,
      ): Record<string, string> {
        return { ...headers }
      }
    `,
  },
  verifier: nodeVerifier(code`
    check('preserves headers on same-origin redirect', async () => {
      const { prepareRedirectHeaders } = await load('src/redirect-headers.ts')
      const input = { Authorization: 'Bearer tok', Accept: 'application/json' }
      const out = prepareRedirectHeaders('https://api.example.com/a', 'https://api.example.com/b', input)
      assert.deepEqual(out, input)
    })
    check('strips sensitive headers case-insensitively on cross-origin redirect without mutating input', async () => {
      const { prepareRedirectHeaders } = await load('src/redirect-headers.ts')
      const input = {
        authorization: 'Bearer secret',
        'Proxy-Authorization': 'Basic abc',
        COOKIE: 'sid=1',
        'x-api-key': 'k123',
        Accept: 'application/json',
      }
      const out = prepareRedirectHeaders('https://api.example.com/a', 'https://other.example.org/b', input)
      assert.deepEqual(out, { Accept: 'application/json' })
      assert.equal(input.authorization, 'Bearer secret')
    })
    check('treats scheme or port change as cross-origin', async () => {
      const { prepareRedirectHeaders } = await load('src/redirect-headers.ts')
      const out = prepareRedirectHeaders(
        'https://api.example.com:443/a',
        'https://api.example.com:8443/a',
        { Authorization: 'Bearer tok', 'X-Trace': '1' },
      )
      assert.deepEqual(out, { 'X-Trace': '1' })
    })
  `),
  oracleSolution: {
    files: {
      'src/redirect-headers.ts': code`
        const SENSITIVE = new Set(['authorization', 'proxy-authorization', 'cookie', 'x-api-key'])

        export function prepareRedirectHeaders(
          fromUrl: string,
          toUrl: string,
          headers: Record<string, string>,
        ): Record<string, string> {
          const fromOrigin = new URL(fromUrl).origin
          const toOrigin = new URL(toUrl).origin
          if (fromOrigin === toOrigin) {
            return { ...headers }
          }
          const out: Record<string, string> = {}
          for (const [key, value] of Object.entries(headers)) {
            if (!SENSITIVE.has(key.toLowerCase())) {
              out[key] = value
            }
          }
          return out
        }
      `,
    },
  },
}

const task04NdjsonFramer: BenchmarkTask = {
  id: 'harbor-ext-04-ndjson-stream-framer',
  title: 'Decode chunked UTF-8 NDJSON streams without splitting multibyte code points',
  category: 'bugfix',
  difficulty: 'medium',
  tags: ['harbor', 'streaming', 'utf8', 'ndjson'],
  prompt: [
    'Fix `NdjsonStreamDecoder` in `src/ndjson.ts` so `push(chunk: Uint8Array)` and `flush()` properly',
    'handle arbitrary byte splits across multibyte UTF-8 characters (like emoji/CJK), CRLF line endings,',
    'blank lines, and a trailing record without a final newline.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('ndjson-framer'),
    'src/ndjson.ts': code`
      export class NdjsonStreamDecoder {
        push(chunk: Uint8Array): unknown[] {
          const text = Buffer.from(chunk).toString('utf8')
          return text
            .split('\n')
            .filter(Boolean)
            .map((line) => JSON.parse(line))
        }
        flush(): unknown[] {
          return []
        }
      }
    `,
  },
  verifier: nodeVerifier(code`
    check('handles split multibyte UTF-8 across chunks, CRLF, and trailing line without newline', async () => {
      const { NdjsonStreamDecoder } = await load('src/ndjson.ts')
      const payload = Buffer.from('{"msg":"你好😀"}\r\n\n{"id":2}', 'utf8')
      const decoder = new NdjsonStreamDecoder()
      const items = []
      for (let i = 0; i < payload.length; i += 2) {
        items.push(...decoder.push(payload.subarray(i, i + 2)))
      }
      items.push(...decoder.flush())
      assert.deepEqual(items, [{ msg: '你好😀' }, { id: 2 }])
    })
  `),
  oracleSolution: {
    files: {
      'src/ndjson.ts': code`
        import { StringDecoder } from 'node:string_decoder'

        export class NdjsonStreamDecoder {
          private readonly decoder = new StringDecoder('utf8')
          private remainder = ''

          push(chunk: Uint8Array): unknown[] {
            this.remainder += this.decoder.write(Buffer.from(chunk))
            return this.drainLines(false)
          }

          flush(): unknown[] {
            this.remainder += this.decoder.end()
            return this.drainLines(true)
          }

          private drainLines(includeFinal: boolean): unknown[] {
            const results: unknown[] = []
            let idx = this.remainder.indexOf('\n')
            while (idx >= 0) {
              const line = this.remainder.slice(0, idx).replace(/\r$/, '').trim()
              this.remainder = this.remainder.slice(idx + 1)
              if (line) results.push(JSON.parse(line))
              idx = this.remainder.indexOf('\n')
            }
            if (includeFinal) {
              const tail = this.remainder.replace(/\r$/, '').trim()
              this.remainder = ''
              if (tail) results.push(JSON.parse(tail))
            }
            return results
          }
        }
      `,
    },
  },
}

const task05DagTopoSort: BenchmarkTask = {
  id: 'harbor-ext-05-dag-topo-cycle-detect',
  title: 'Implement deterministic topological sort with cycle reporting',
  category: 'feature',
  difficulty: 'medium',
  tags: ['harbor', 'dag', 'graph'],
  prompt: [
    'Implement `topoSort(nodes: Record<string, string[]>)` in `src/dag.ts` where `nodes[id]` lists',
    'the prerequisite ids that `id` depends on. Return `{ ok: true, order: string[] }` in lexicographically',
    'smallest valid execution order (prerequisites before dependents), or `{ ok: false, cycle: string[] }`',
    'listing nodes participating in a dependency cycle when a cycle exists.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('dag-topo'),
    'src/dag.ts': code`
      export type TopoResult =
        | { ok: true; order: string[] }
        | { ok: false; cycle: string[] }

      export function topoSort(nodes: Record<string, string[]>): TopoResult {
        return { ok: true, order: Object.keys(nodes) }
      }
    `,
  },
  verifier: nodeVerifier(code`
    check('returns deterministic lexicographical order respecting dependencies', async () => {
      const { topoSort } = await load('src/dag.ts')
      const res = topoSort({ deploy: ['build', 'test'], test: ['build'], build: ['lint'], lint: [] })
      assert.deepEqual(res, { ok: true, order: ['lint', 'build', 'test', 'deploy'] })
      const tie = topoSort({ c: ['a'], b: ['a'], a: [] })
      assert.deepEqual(tie, { ok: true, order: ['a', 'b', 'c'] })
    })
    check('detects cycles and reports cycle participants', async () => {
      const { topoSort } = await load('src/dag.ts')
      const res = topoSort({ a: ['b'], b: ['c'], c: ['a'], leaf: [] })
      assert.equal(res.ok, false)
      assert.ok(res.cycle.includes('a') && res.cycle.includes('b') && res.cycle.includes('c'))
      assert.equal(res.cycle.includes('leaf'), false)
    })
  `),
  oracleSolution: {
    files: {
      'src/dag.ts': code`
        export type TopoResult =
          | { ok: true; order: string[] }
          | { ok: false; cycle: string[] }

        export function topoSort(nodes: Record<string, string[]>): TopoResult {
          const allNodes = new Set<string>(Object.keys(nodes))
          for (const deps of Object.values(nodes)) {
            for (const dep of deps) allNodes.add(dep)
          }
          const inDegree = new Map<string, number>()
          const dependents = new Map<string, string[]>()
          for (const id of allNodes) {
            inDegree.set(id, 0)
            dependents.set(id, [])
          }
          for (const [id, deps] of Object.entries(nodes)) {
            const uniqueDeps = new Set(deps)
            inDegree.set(id, uniqueDeps.size)
            for (const dep of uniqueDeps) {
              dependents.get(dep)!.push(id)
            }
          }
          const ready = Array.from(allNodes)
            .filter((id) => inDegree.get(id) === 0)
            .sort()
          const order: string[] = []
          while (ready.length > 0) {
            const current = ready.shift()!
            order.push(current)
            for (const next of dependents.get(current) ?? []) {
              const deg = (inDegree.get(next) ?? 0) - 1
              inDegree.set(next, deg)
              if (deg === 0) {
                ready.push(next)
                ready.sort()
              }
            }
          }
          if (order.length !== allNodes.size) {
            const cycle = Array.from(allNodes)
              .filter((id) => (inDegree.get(id) ?? 0) > 0)
              .sort()
            return { ok: false, cycle }
          }
          return { ok: true, order }
        }
      `,
    },
  },
}

const task06DotenvParser: BenchmarkTask = {
  id: 'harbor-ext-06-dotenv-parser-quotes',
  title: 'Fix .env parser for export prefixes, inline comments, and escaped quotes',
  category: 'bugfix',
  difficulty: 'easy',
  tags: ['harbor', 'dotenv', 'parser'],
  prompt: [
    'Fix `parseDotenv(source: string)` in `src/dotenv.ts` to handle optional `export ` prefix,',
    'blank/comment lines, unquoted inline `#` comments, single-quoted literal values, and',
    'double-quoted values with `\\n`, `\\r`, `\\t`, `\\"`, and `\\\\` escapes (preserving `#` inside quotes).',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('dotenv-lite'),
    'src/dotenv.ts': code`
      export function parseDotenv(source: string): Record<string, string> {
        const out: Record<string, string> = {}
        for (const line of source.split('\n')) {
          const idx = line.indexOf('=')
          if (idx > 0) out[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
        }
        return out
      }
    `,
  },
  verifier: nodeVerifier(code`
    check('parses export, comments, single quotes, and double-quoted escapes', async () => {
      const { parseDotenv } = await load('src/dotenv.ts')
      const raw = [
        '# header comment',
        'export API_URL=https://api.example.com # inline comment',
        "SINGLE='literal # not comment \\n'",
        'DOUBLE="line1\\nline2 # hash \\"quoted\\""',
        'EMPTY=',
      ].join('\n')
      assert.deepEqual(parseDotenv(raw), {
        API_URL: 'https://api.example.com',
        SINGLE: 'literal # not comment \\n',
        DOUBLE: 'line1\nline2 # hash "quoted"',
        EMPTY: '',
      })
    })
  `),
  oracleSolution: {
    files: {
      'src/dotenv.ts': code`
        export function parseDotenv(source: string): Record<string, string> {
          const out: Record<string, string> = {}
          for (const rawLine of source.split(/\r?\n/)) {
            const line = rawLine.trim()
            if (!line || line.startsWith('#')) continue
            const stripped = line.startsWith('export ') ? line.slice(7).trim() : line
            const eq = stripped.indexOf('=')
            if (eq <= 0) continue
            const key = stripped.slice(0, eq).trim()
            let val = stripped.slice(eq + 1).trim()
            if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
              val = val.slice(1, -1)
            } else if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
              val = val
                .slice(1, -1)
                .replace(/\\n/g, '\n')
                .replace(/\\r/g, '\r')
                .replace(/\\t/g, '\t')
                .replace(/\\"/g, '"')
                .replace(/\\\\/g, '\\')
            } else {
              const hash = val.indexOf(' #')
              if (hash >= 0) val = val.slice(0, hash).trim()
            }
            out[key] = val
          }
          return out
        }
      `,
    },
  },
}

const task07GlobIgnoreMatcher: BenchmarkTask = {
  id: 'harbor-ext-07-glob-ignore-matcher',
  title: 'Implement .gitignore rule matcher with **, anchored /, and ! negation',
  category: 'feature',
  difficulty: 'hard',
  tags: ['harbor', 'glob', 'gitignore'],
  prompt: [
    'Implement `createIgnoreMatcher(rules: string[])` in `src/ignore.ts` returning `(relPath: string) => boolean`.',
    'Support comments (`#`), blank lines, `*`, `**`, `?`, anchored leading `/`, directory trailing `/`,',
    'and `!` negation rules where the last matching rule wins.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('ignore-matcher'),
    'src/ignore.ts': code`
      export function createIgnoreMatcher(_rules: string[]): (relPath: string) => boolean {
        return () => false
      }
    `,
  },
  verifier: nodeVerifier(code`
    check('matches globs, **, anchored patterns, and negation precedence', async () => {
      const { createIgnoreMatcher } = await load('src/ignore.ts')
      const isIgnored = createIgnoreMatcher([
        '# build outputs',
        '*.log',
        '!important.log',
        '/root-only.txt',
        'dist/**',
        'build/',
      ])
      assert.equal(isIgnored('debug.log'), true)
      assert.equal(isIgnored('nested/debug.log'), true)
      assert.equal(isIgnored('important.log'), false)
      assert.equal(isIgnored('root-only.txt'), true)
      assert.equal(isIgnored('sub/root-only.txt'), false)
      assert.equal(isIgnored('dist/a/b.js'), true)
      assert.equal(isIgnored('build/out.js'), true)
      assert.equal(isIgnored('src/index.ts'), false)
    })
  `),
  oracleSolution: {
    files: {
      'src/ignore.ts': code`
        function globToRegex(pattern: string): RegExp {
          let re = ''
          let i = 0
          while (i < pattern.length) {
            const ch = pattern[i]!
            if (ch === '*' && pattern[i + 1] === '*') {
              if (pattern[i + 2] === '/') {
                re += '(?:.*/)?'
                i += 3
              } else {
                re += '.*'
                i += 2
              }
            } else if (ch === '*') {
              re += '[^/]*'
              i += 1
            } else if (ch === '?') {
              re += '[^/]'
              i += 1
            } else {
              re += ch.replace(/[.+^$|()[\]{}\\]/g, '\\$&')
              i += 1
            }
          }
          return new RegExp('^' + re + '$')
        }

        export function createIgnoreMatcher(rules: string[]): (relPath: string) => boolean {
          const compiled = rules
            .map((raw) => raw.trim())
            .filter((line) => line.length > 0 && !line.startsWith('#'))
            .map((line) => {
              const negated = line.startsWith('!')
              let body = negated ? line.slice(1) : line
              const dirOnly = body.endsWith('/')
              if (dirOnly) body = body.slice(0, -1)
              const anchored = body.startsWith('/')
              if (anchored) body = body.slice(1)
              const hasSlash = body.includes('/')
              const effectivePattern = anchored || hasSlash
                ? (dirOnly ? body + '(?:/.*)?' : body)
                : (dirOnly ? '**/' + body + '/**' : '**/' + body)
              const regex = dirOnly && (anchored || hasSlash)
                ? new RegExp('^' + globToRegex(body).source.slice(1, -1) + '(?:/.*)?$')
                : globToRegex(effectivePattern)
              return { negated, regex, bareRegex: !anchored && !hasSlash && !dirOnly ? globToRegex(body) : null }
            })

          return (relPath: string): boolean => {
            const normalized = relPath.replace(/^\/+/, '')
            let ignored = false
            for (const rule of compiled) {
              const matched = rule.regex.test(normalized) || (rule.bareRegex ? rule.bareRegex.test(normalized) : false)
              if (matched) ignored = !rule.negated
            }
            return ignored
          }
        }
      `,
    },
  },
}

const task08CircuitBreakerFsm: BenchmarkTask = {
  id: 'harbor-ext-08-circuit-breaker-fsm',
  title: 'Implement closed/open/half-open circuit breaker state machine',
  category: 'feature',
  difficulty: 'medium',
  tags: ['harbor', 'resilience', 'fsm'],
  prompt: [
    'Implement `CircuitBreaker` in `src/circuit-breaker.ts` accepting `{ failureThreshold, cooldownMs, now }`.',
    'Support `getState()`, `canRequest()`, `recordSuccess()`, `recordFailure()`.',
    'After `failureThreshold` consecutive failures, enter `open` (denying requests) until `cooldownMs` elapses,',
    'then enter `half-open` allowing only ONE concurrent probe; probe success returns to `closed`, probe failure re-opens.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('circuit-breaker'),
    'src/circuit-breaker.ts': code`
      export interface CircuitBreakerOptions {
        failureThreshold: number
        cooldownMs: number
        now?: () => number
      }

      export class CircuitBreaker {
        constructor(_options: CircuitBreakerOptions) {}
        getState(): 'closed' | 'open' | 'half-open' {
          return 'closed'
        }
        canRequest(): boolean {
          return true
        }
        recordSuccess(): void {}
        recordFailure(): void {}
      }
    `,
  },
  verifier: nodeVerifier(code`
    check('transitions closed -> open -> half-open (single probe) -> closed/open', async () => {
      const { CircuitBreaker } = await load('src/circuit-breaker.ts')
      let clock = 1000
      const cb = new CircuitBreaker({ failureThreshold: 3, cooldownMs: 5000, now: () => clock })
      assert.equal(cb.getState(), 'closed')
      cb.recordFailure()
      cb.recordFailure()
      assert.equal(cb.getState(), 'closed')
      cb.recordFailure()
      assert.equal(cb.getState(), 'open')
      assert.equal(cb.canRequest(), false)

      clock = 6001
      assert.equal(cb.getState(), 'half-open')
      assert.equal(cb.canRequest(), true)
      assert.equal(cb.canRequest(), false)

      cb.recordFailure()
      assert.equal(cb.getState(), 'open')
      assert.equal(cb.canRequest(), false)

      clock = 12000
      assert.equal(cb.canRequest(), true)
      cb.recordSuccess()
      assert.equal(cb.getState(), 'closed')
      assert.equal(cb.canRequest(), true)
    })
  `),
  oracleSolution: {
    files: {
      'src/circuit-breaker.ts': code`
        export interface CircuitBreakerOptions {
          failureThreshold: number
          cooldownMs: number
          now?: () => number
        }

        export class CircuitBreaker {
          private readonly failureThreshold: number
          private readonly cooldownMs: number
          private readonly now: () => number
          private failures = 0
          private openUntil: number | null = null
          private probeActive = false

          constructor(options: CircuitBreakerOptions) {
            this.failureThreshold = Math.max(1, options.failureThreshold)
            this.cooldownMs = Math.max(1, options.cooldownMs)
            this.now = options.now ?? Date.now
          }

          getState(): 'closed' | 'open' | 'half-open' {
            if (this.openUntil === null) return 'closed'
            if (this.now() < this.openUntil) return 'open'
            return 'half-open'
          }

          canRequest(): boolean {
            const state = this.getState()
            if (state === 'closed') return true
            if (state === 'open') return false
            if (this.probeActive) return false
            this.probeActive = true
            return true
          }

          recordSuccess(): void {
            this.failures = 0
            this.openUntil = null
            this.probeActive = false
          }

          recordFailure(): void {
            this.failures += 1
            if (this.probeActive || this.failures >= this.failureThreshold) {
              this.openUntil = this.now() + this.cooldownMs
              this.probeActive = false
            }
          }
        }
      `,
    },
  },
}

const task09PathContainment: BenchmarkTask = {
  id: 'harbor-ext-09-path-containment-guard',
  title: 'Fix path traversal guard against sibling prefix collisions and null bytes',
  category: 'bugfix',
  difficulty: 'easy',
  tags: ['harbor', 'security', 'filesystem'],
  prompt: [
    'Fix `resolveContainedPath(rootDir, userPath)` in `src/path-guard.ts` so it rejects null bytes,',
    'parent traversals (`..`), absolute escapes, and sibling prefix collisions (e.g. `/tmp/ws-evil`',
    'when root is `/tmp/ws`), returning the normalized resolved path when safely inside `rootDir`.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('path-guard'),
    'src/path-guard.ts': code`
      import path from 'node:path'

      export function resolveContainedPath(rootDir: string, userPath: string): string {
        const resolved = path.resolve(rootDir, userPath)
        if (!resolved.startsWith(path.resolve(rootDir))) {
          throw new Error('PATH_OUTSIDE_ROOT')
        }
        return resolved
      }
    `,
  },
  verifier: nodeVerifier(code`
    check('allows nested paths and rejects sibling prefix collision, .., and null bytes', async () => {
      const { resolveContainedPath } = await load('src/path-guard.ts')
      const ok = resolveContainedPath('/tmp/ws', 'a/b/file.txt')
      assert.equal(ok, '/tmp/ws/a/b/file.txt')
      assert.equal(resolveContainedPath('/tmp/ws', '.'), '/tmp/ws')
      assert.throws(() => resolveContainedPath('/tmp/ws', '../ws-evil/secret.txt'), /PATH_OUTSIDE_ROOT/)
      assert.throws(() => resolveContainedPath('/tmp/ws', '/etc/passwd'), /PATH_OUTSIDE_ROOT/)
      assert.throws(() => resolveContainedPath('/tmp/ws', 'ok\0.txt'), /PATH_INVALID/)
    })
  `),
  oracleSolution: {
    files: {
      'src/path-guard.ts': code`
        import path from 'node:path'

        export function resolveContainedPath(rootDir: string, userPath: string): string {
          if (userPath.includes('\0') || rootDir.includes('\0')) {
            throw new Error('PATH_INVALID')
          }
          const root = path.resolve(rootDir)
          const target = path.resolve(root, userPath)
          const rel = path.relative(root, target)
          if (rel.startsWith('..') || path.isAbsolute(rel)) {
            throw new Error('PATH_OUTSIDE_ROOT')
          }
          return target
        }
      `,
    },
  },
}

const task10JsonPatchRfc6902: BenchmarkTask = {
  id: 'harbor-ext-10-json-patch-rfc6902',
  title: 'Refactor RFC 6902 JSON Patch applier to be atomic with test/add/remove/replace',
  category: 'refactor',
  difficulty: 'hard',
  tags: ['harbor', 'json-patch', 'atomicity'],
  prompt: [
    'Refactor `applyJsonPatch(doc, ops)` in `src/json-patch.ts` to support RFC 6902 `add`, `remove`,',
    '`replace`, and `test` operations with JSON Pointer escaping (`~1` => `/`, `~0` => `~`) and `-`',
    'array append. Operations must be atomic: never mutate the input document, and throw on failed `test`',
    'or missing target without partial state leakage.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('json-patch-lite'),
    'src/json-patch.ts': code`
      export interface PatchOp {
        op: 'add' | 'remove' | 'replace' | 'test'
        path: string
        value?: unknown
      }

      export function applyJsonPatch<T>(doc: T, _ops: PatchOp[]): T {
        return doc
      }
    `,
  },
  verifier: nodeVerifier(code`
    check('applies add, remove, replace, test, array append, and escaped pointers immutably', async () => {
      const { applyJsonPatch } = await load('src/json-patch.ts')
      const original = { a: 1, arr: ['x'], 'k/1': { 't~0': true } }
      const next = applyJsonPatch(original, [
        { op: 'test', path: '/a', value: 1 },
        { op: 'replace', path: '/a', value: 2 },
        { op: 'add', path: '/arr/-', value: 'y' },
        { op: 'remove', path: '/k~11/t~00' },
      ])
      assert.deepEqual(next, { a: 2, arr: ['x', 'y'], 'k/1': {} })
      assert.deepEqual(original, { a: 1, arr: ['x'], 'k/1': { 't~0': true } })
    })
    check('fails atomically when test op mismatches', async () => {
      const { applyJsonPatch } = await load('src/json-patch.ts')
      const original = { a: 1 }
      assert.throws(() =>
        applyJsonPatch(original, [
          { op: 'replace', path: '/a', value: 99 },
          { op: 'test', path: '/a', value: 1 },
        ]),
      )
      assert.deepEqual(original, { a: 1 })
    })
  `),
  oracleSolution: {
    files: {
      'src/json-patch.ts': code`
        export interface PatchOp {
          op: 'add' | 'remove' | 'replace' | 'test'
          path: string
          value?: unknown
        }

        function decodePointer(pointer: string): string[] {
          if (pointer === '') return []
          if (!pointer.startsWith('/')) throw new Error('Invalid JSON Pointer: ' + pointer)
          return pointer
            .slice(1)
            .split('/')
            .map((seg) => seg.replace(/~1/g, '/').replace(/~0/g, '~'))
        }

        function resolveParent(root: unknown, tokens: string[]): { parent: Record<string, unknown> | unknown[]; key: string } {
          let cursor: unknown = root
          for (let i = 0; i < tokens.length - 1; i += 1) {
            const key = tokens[i]!
            if (Array.isArray(cursor)) {
              const idx = Number(key)
              if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) throw new Error('Missing array path')
              cursor = cursor[idx]
            } else if (cursor && typeof cursor === 'object' && key in cursor) {
              cursor = (cursor as Record<string, unknown>)[key]
            } else {
              throw new Error('Missing object path: ' + key)
            }
          }
          if (!cursor || typeof cursor !== 'object') throw new Error('Target parent is not a container')
          return { parent: cursor as Record<string, unknown> | unknown[], key: tokens[tokens.length - 1]! }
        }

        export function applyJsonPatch<T>(doc: T, ops: PatchOp[]): T {
          let current: unknown = structuredClone(doc)
          for (const op of ops) {
            const tokens = decodePointer(op.path)
            if (tokens.length === 0) {
              if (op.op === 'add' || op.op === 'replace') current = structuredClone(op.value)
              else if (op.op === 'test') {
                if (JSON.stringify(current) !== JSON.stringify(op.value)) throw new Error('PATCH_TEST_FAILED')
              } else {
                throw new Error('Cannot remove root')
              }
              continue
            }
            const { parent, key } = resolveParent(current, tokens)
            if (Array.isArray(parent)) {
              if (op.op === 'add') {
                if (key === '-') parent.push(structuredClone(op.value))
                else {
                  const idx = Number(key)
                  if (!Number.isInteger(idx) || idx < 0 || idx > parent.length) throw new Error('Invalid index')
                  parent.splice(idx, 0, structuredClone(op.value))
                }
              } else {
                const idx = Number(key)
                if (!Number.isInteger(idx) || idx < 0 || idx >= parent.length) throw new Error('Invalid index')
                if (op.op === 'remove') parent.splice(idx, 1)
                else if (op.op === 'replace') parent[idx] = structuredClone(op.value)
                else if (op.op === 'test') {
                  if (JSON.stringify(parent[idx]) !== JSON.stringify(op.value)) throw new Error('PATCH_TEST_FAILED')
                }
              }
            } else {
              if (op.op === 'add') {
                parent[key] = structuredClone(op.value)
              } else if (op.op === 'remove') {
                if (!(key in parent)) throw new Error('Missing key: ' + key)
                delete parent[key]
              } else if (op.op === 'replace') {
                if (!(key in parent)) throw new Error('Missing key: ' + key)
                parent[key] = structuredClone(op.value)
              } else if (op.op === 'test') {
                if (!(key in parent) || JSON.stringify(parent[key]) !== JSON.stringify(op.value)) {
                  throw new Error('PATCH_TEST_FAILED')
                }
              }
            }
          }
          return current as T
        }
      `,
    },
  },
}

export const HARBOR_EXTERNAL_TASKS: readonly BenchmarkTask[] = [
  task01SemverRange,
  task02LruTtlCache,
  task03HeaderRedactor,
  task04NdjsonFramer,
  task05DagTopoSort,
  task06DotenvParser,
  task07GlobIgnoreMatcher,
  task08CircuitBreakerFsm,
  task09PathContainment,
  task10JsonPatchRfc6902,
]
