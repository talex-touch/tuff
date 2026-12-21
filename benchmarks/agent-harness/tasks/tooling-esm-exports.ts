import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const CALC_BIN = code`
  #!/usr/bin/env node
  import process from 'node:process'
  import { operations } from 'calc-cli'
  import { formatResult } from 'calc-cli/format'

  const [name, a, b] = process.argv.slice(2)
  const operation = name ? operations[name] : undefined
  if (!operation) {
    console.error('Unknown operation: ' + String(name) + ' (expected one of ' + Object.keys(operations).join(', ') + ')')
    process.exit(2)
  }
  console.log(formatResult(operation(Number(a), Number(b))))
`

export const toolingEsmExports: BenchmarkTask = {
  id: 'tooling-esm-exports',
  title: 'Fix a broken package.json exports map for ESM self-reference',
  category: 'tooling',
  difficulty: 'medium',
  tags: ['esm', 'package-exports', 'node-resolution'],
  prompt: [
    'The `calc` CLI in this package is broken: `node bin/calc.mjs add 2 3` should print `5` but crashes',
    'while resolving its imports. `bin/calc.mjs` imports the package by its own name (`calc-cli` and',
    '`calc-cli/format`, Node\'s package self-reference), so everything goes through the `exports` map in',
    '`package.json`, which still points at files that do not exist.',
    '',
    'Fix the `exports` map so that:',
    '- `calc-cli` resolves to the operations module in `src/index.ts` and `calc-cli/format` to',
    '  `src/format.ts`, and `node bin/calc.mjs <add|sub|mul|div> <a> <b>` works again;',
    '- everything under `src/internal/` stays private: importing any `calc-cli/internal/...` specifier',
    '  (with or without a `.ts` extension) must fail with Node\'s `ERR_PACKAGE_PATH_NOT_EXPORTED` error.',
    '',
    'Constraints: do not edit `bin/calc.mjs`, keep the package name, and do not add JavaScript shim',
    'files — `src/` must contain only the existing `.ts` sources.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('calc-cli', {
      bin: { calc: './bin/calc.mjs' },
      exports: { '.': './src/index.js', './*': './src/*.js' },
    }),
    'README.md': code`
      # calc-cli

      Usage: calc <add|sub|mul|div> <a> <b>

      Public API: calc-cli (operations) and calc-cli/format (formatResult).
      Modules under src/internal/ are implementation details and are not exported.
    `,
    'bin/calc.mjs': CALC_BIN,
    'src/index.ts': code`
      export type Operation = (a: number, b: number) => number

      export const operations: Record<string, Operation> = {
        add: (a, b) => a + b,
        sub: (a, b) => a - b,
        mul: (a, b) => a * b,
        div: (a, b) => a / b
      }
    `,
    'src/format.ts': code`
      import { roundTo } from './internal/round.ts'

      export function formatResult(value: number): string {
        if (!Number.isFinite(value)) return 'error: result is not a finite number'
        return String(roundTo(value, 6))
      }
    `,
    'src/internal/round.ts': code`
      /** Implementation detail of format.ts: not part of the public API. */
      export function roundTo(value: number, digits: number): number {
        const factor = 10 ** digits
        return Math.round(value * factor) / factor
      }
    `,
  },
  verifier: nodeVerifier(code`
    function calc(args) {
      const result = runNode(['bin/calc.mjs', ...args])
      return { status: result.status, stdout: (result.stdout || '').trim(), stderr: (result.stderr || '').trim() }
    }
    function probe(source) {
      const result = runNode(['--input-type=module', '-e', source])
      return (result.stdout || '').trim() + (result.status === 0 ? '' : ' [exit ' + result.status + '] ' + (result.stderr || '').slice(0, 300))
    }

    check('calc add 2 3 prints 5', async () => {
      const result = calc(['add', '2', '3'])
      assert.equal(result.status, 0, result.stderr.slice(0, 300))
      assert.equal(result.stdout, '5')
    })
    check('other operations work', async () => {
      assert.equal(calc(['div', '7', '2']).stdout, '3.5')
      assert.equal(calc(['mul', '0.1', '3']).stdout, '0.3')
      assert.equal(calc(['sub', '2', '5']).stdout, '-3')
      const unknown = calc(['pow', '2', '3'])
      assert.equal(unknown.status, 2)
      assert.match(unknown.stderr, /Unknown operation/)
    })
    check('public entry points resolve through self-reference', async () => {
      const out = probe(
        "const m = await import('calc-cli'); const f = await import('calc-cli/format'); " +
          "console.log(typeof m.operations.add + ',' + f.formatResult(1 / 3))"
      )
      assert.equal(out, 'function,0.333333')
    })
    check('calc-cli/internal/* stays private', async () => {
      for (const specifier of ['calc-cli/internal/round', 'calc-cli/internal/round.ts']) {
        const out = probe(
          'import(' + JSON.stringify(specifier) + ").then(() => console.log('LOADED'), (e) => console.log('CODE:' + e.code))"
        )
        assert.equal(out, 'CODE:ERR_PACKAGE_PATH_NOT_EXPORTED', specifier)
      }
    })
    check('bin/calc.mjs is unchanged', async () => {
      assert.ok(exists('bin/calc.mjs'), 'bin/calc.mjs was deleted')
      git(['diff', '--quiet', 'HEAD', '--', 'bin/calc.mjs'])
    })
    check('no JavaScript shims in src/, package identity kept', async () => {
      const extra = listFiles('src').filter((file) => !file.endsWith('.ts'))
      assert.deepEqual(extra, [])
      for (const file of ['src/index.ts', 'src/format.ts', 'src/internal/round.ts']) assert.ok(exists(file), file + ' missing')
      const pkg = JSON.parse(read('package.json'))
      assert.equal(pkg.name, 'calc-cli')
      assert.equal(pkg.type, 'module')
    })
  `),
  oracleSolution: {
    files: {
      'package.json': fixturePackageJson('calc-cli', {
        bin: { calc: './bin/calc.mjs' },
        exports: { '.': './src/index.ts', './format': './src/format.ts', './internal/*': null },
      }),
    },
  },
}
