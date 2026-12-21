import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const COMMANDS = code`
  import { describeAlias, ALIASES } from './aliases.ts'
  import { listCommands } from './registry.ts'
  import type { Command } from './registry.ts'
  import { VERSION } from './version.ts'

  function printCommandList(): void {
    for (const command of listCommands()) console.log(command.name + ' - ' + command.summary)
  }

  export const builtinCommands: Command[] = [
    {
      name: 'list',
      summary: 'List available commands',
      run() {
        printCommandList()
        return 0
      }
    },
    {
      name: 'help',
      summary: 'Show usage',
      run() {
        console.log('Usage: tasker <command> [args]')
        console.log('')
        printCommandList()
        const aliases = Object.keys(ALIASES).map(describeAlias).filter(Boolean)
        console.log('')
        console.log('Aliases: ' + aliases.join(', '))
        return 0
      }
    },
    {
      name: 'greet',
      summary: 'Greet someone by name',
      run(args) {
        console.log('Hello, ' + (args[0] ?? 'world') + '!')
        return 0
      }
    },
    {
      name: 'version',
      summary: 'Print the version',
      run() {
        console.log(VERSION)
        return 0
      }
    }
  ]
`

const ALIASES_TS = code`
  import { lookup } from './registry.ts'

  export const ALIASES: Record<string, string> = {
    ls: 'list',
    '-h': 'help',
    '--help': 'help',
    '-v': 'version',
    '--version': 'version'
  }

  export function resolveAlias(name: string): string {
    return Object.hasOwn(ALIASES, name) ? ALIASES[name] : name
  }

  export function describeAlias(alias: string): string | undefined {
    const target = ALIASES[alias]
    return target && lookup(target) ? alias + ' -> ' + target : undefined
  }
`

const BUGGY_REGISTRY = code`
  import { builtinCommands } from './commands.ts'
  import { resolveAlias } from './aliases.ts'

  export interface Command {
    name: string
    summary: string
    run(args: string[]): number
  }

  const commands = new Map<string, Command>()

  export function register(command: Command): void {
    if (commands.has(command.name)) throw new Error('Duplicate command: ' + command.name)
    commands.set(command.name, command)
  }

  export function lookup(name: string): Command | undefined {
    return commands.get(resolveAlias(name))
  }

  export function listCommands(): Command[] {
    return [...commands.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }

  for (const command of builtinCommands) register(command)
`

const BUGGY_CLI = code`
  import process from 'node:process'
  // Load the built-in commands before anything looks them up.
  import './commands.ts'
  import { lookup } from './registry.ts'

  export function main(argv: string[]): number {
    const [name = 'help', ...rest] = argv
    const command = lookup(name)
    if (!command) {
      console.log('no such command: ' + name)
      return 0
    }
    return command.run(rest)
  }

  process.exitCode = main(process.argv.slice(2))
`

const FIXED_REGISTRY = code`
  export interface Command {
    name: string
    summary: string
    run(args: string[]): number
  }

  const commands = new Map<string, Command>()

  export function register(command: Command): void {
    if (commands.has(command.name)) throw new Error('Duplicate command: ' + command.name)
    commands.set(command.name, command)
  }

  export function lookup(name: string): Command | undefined {
    return commands.get(name)
  }

  export function listCommands(): Command[] {
    return [...commands.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  }
`

const FIXED_CLI = code`
  import process from 'node:process'
  import { resolveAlias } from './aliases.ts'
  import { builtinCommands } from './commands.ts'
  import { lookup, register } from './registry.ts'

  for (const command of builtinCommands) register(command)

  export function main(argv: string[]): number {
    const [name = 'help', ...rest] = argv
    const command = lookup(resolveAlias(name))
    if (!command) {
      console.error('Unknown command: ' + name)
      console.error('Run "tasker help" to see the available commands.')
      return 2
    }
    return command.run(rest)
  }

  process.exitCode = main(process.argv.slice(2))
`

export const toolingCircularDependency: BenchmarkTask = {
  id: 'tooling-circular-dependency',
  title: 'Break ESM import cycles that crash a CLI with a TDZ error',
  category: 'tooling',
  difficulty: 'hard',
  tags: ['esm', 'circular-imports', 'module-graph', 'cli'],
  prompt: [
    'The `tasker` CLI (`node src/cli.ts <command> [args]`) crashes on every invocation, e.g.',
    '`node src/cli.ts list` fails with `ReferenceError: Cannot access \'builtinCommands\' before',
    'initialization`. The modules in `src/` import each other in a circle, so one of them is evaluated',
    'before the module it reads from has initialized.',
    '',
    'Fix it so that:',
    '- every command works as before and keeps its output format: `list` (one `name - summary` line per',
    '  command, sorted by name), `help` (usage line, the command list and the aliases line), `greet <name>`,',
    '  `version`; the aliases in `src/aliases.ts` (`ls`, `-h`, `--help`, `-v`, `--version`) keep working;',
    '  running with no command behaves like `help`;',
    '- an unknown command prints `Unknown command: <name>` to stderr and exits with code 2 (today it',
    '  prints to stdout and exits 0); `help` and the other commands exit 0;',
    '- there are no circular imports left anywhere in `src/`: a CI guard will check that the static',
    '  import graph of `src/**/*.ts` is acyclic. `import type` statements are erased at runtime and do',
    '  not count; every other `import`/`export … from` of a local module does. Do not paper over the',
    '  cycle with dynamic `import()` or by inlining everything into one file — restructure the modules',
    '  so dependencies point one way.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('tasker'),
    'src/cli.ts': BUGGY_CLI,
    'src/registry.ts': BUGGY_REGISTRY,
    'src/commands.ts': COMMANDS,
    'src/aliases.ts': ALIASES_TS,
    'src/version.ts': code`
      export const VERSION = '1.4.0'
    `,
  },
  verifier: nodeVerifier(code`
    const LIST = [
      'greet - Greet someone by name',
      'help - Show usage',
      'list - List available commands',
      'version - Print the version'
    ]
    function cli(args) {
      const result = runNode(['src/cli.ts', ...args])
      const stderr = result.stderr || ''
      assert.ok(!/ReferenceError|SyntaxError|TypeError/.test(stderr), 'crashed: ' + stderr.slice(0, 300))
      return { status: result.status, stdout: (result.stdout || '').trim(), stderr: stderr.trim() }
    }
    const lines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean)

    check('list prints the sorted command list', async () => {
      const result = cli(['list'])
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(lines(result.stdout), LIST)
    })
    check('aliases resolve (ls, --version, -h)', async () => {
      assert.deepEqual(lines(cli(['ls']).stdout), LIST)
      assert.equal(cli(['--version']).stdout, '1.4.0')
      assert.equal(cli(['-v']).stdout, '1.4.0')
      assert.match(cli(['-h']).stdout, /^Usage: tasker <command> \[args\]/)
    })
    check('help and no-arg runs print usage, commands and aliases', async () => {
      for (const args of [['help'], []]) {
        const result = cli(args)
        assert.equal(result.status, 0, result.stderr)
        const out = lines(result.stdout)
        assert.equal(out[0], 'Usage: tasker <command> [args]')
        for (const entry of LIST) assert.ok(out.includes(entry), 'missing ' + entry)
        assert.ok(result.stdout.includes('ls -> list') && result.stdout.includes('--version -> version'), 'aliases line missing')
      }
    })
    check('greet and version work', async () => {
      const greet = cli(['greet', 'Ada'])
      assert.equal(greet.status, 0, greet.stderr)
      assert.equal(greet.stdout, 'Hello, Ada!')
      assert.equal(cli(['greet']).stdout, 'Hello, world!')
      assert.equal(cli(['version']).stdout, '1.4.0')
    })
    check('unknown command exits 2 with a stderr message', async () => {
      const result = cli(['frobnicate'])
      assert.equal(result.status, 2, 'exit code')
      assert.match(result.stderr, /Unknown command: frobnicate/)
    })
    check('static import graph of src/ is acyclic', async () => {
      const files = listFiles('src').filter((file) => file.endsWith('.ts'))
      const IMPORT = /^[ \t]*(?:import|export)\s+(?!type\s)(?:[^'";]*?\sfrom\s*)?['"](\.{1,2}\/[^'"]+)['"]/gm
      const graph = new Map()
      for (const file of files) {
        const dir = file.split('/').slice(0, -1)
        const deps = []
        for (const match of read(file).matchAll(IMPORT)) {
          const parts = [...dir]
          for (const piece of match[1].split('/')) {
            if (piece === '..') parts.pop()
            else if (piece !== '.') parts.push(piece)
          }
          deps.push(parts.join('/'))
        }
        graph.set(file, deps)
      }
      assert.ok(!files.some((file) => /import\(/.test(read(file))), 'dynamic import() is not allowed in src/')
      assert.ok(files.length >= 3, 'expected the modules to stay split across files')
      const state = new Map()
      const stack = []
      function visit(node) {
        state.set(node, 1)
        stack.push(node)
        for (const dep of graph.get(node) || []) {
          if (!graph.has(dep)) continue
          if (state.get(dep) === 1) throw new Error('import cycle: ' + [...stack.slice(stack.indexOf(dep)), dep].join(' -> '))
          if (!state.has(dep)) visit(dep)
        }
        stack.pop()
        state.set(node, 2)
      }
      for (const file of files) if (!state.has(file)) visit(file)
    })
  `),
  oracleSolution: {
    files: {
      'src/cli.ts': FIXED_CLI,
      'src/registry.ts': FIXED_REGISTRY,
    },
  },
}
