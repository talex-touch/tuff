import type { BenchmarkTask } from '../types'
import { code, fixturePackageJson, nodeVerifier, PROMPT_CONVENTIONS } from './verify-kit'

const FLAGS_HEADER = code`
  import { readFileSync } from 'node:fs'

  interface FeatureConfig {
    flags: Record<string, boolean>
    timeoutMs: number
  }

  const config: FeatureConfig = JSON.parse(readFileSync(new URL('../config/features.json', import.meta.url), 'utf8'))
`

export const toolingMergeConflictJson: BenchmarkTask = {
  id: 'tooling-merge-conflict-json',
  title: 'Resolve committed merge conflicts in JSON config, fixtures and code',
  category: 'tooling',
  difficulty: 'medium',
  tags: ['git', 'merge-conflict', 'json', 'config'],
  prompt: [
    'Someone merged `feature/offline-sync` into `main` and committed the result with the conflict',
    'markers still in it. The app no longer starts and `node --test` fails.',
    '',
    'Resolve every conflict in the repository following the decisions recorded in `NOTES.md` (keep both',
    'sides\' additions where the notes say so; where they disagree, the notes say which side wins). Make',
    'sure every JSON file is valid JSON again without losing any entries, and that `node --test` passes.',
    'Do not edit the tests in `test/`; they already describe the intended merged behavior.',
    '',
    PROMPT_CONVENTIONS,
  ].join('\n'),
  files: {
    'package.json': fixturePackageJson('feature-flags'),
    'NOTES.md': code`
      # Merge notes: feature/offline-sync into main

      The merge commit was pushed with unresolved conflicts. Decisions agreed in review:

      - config/features.json: keep the flags added on both sides (betaSearch from main,
        offlineSync from the feature branch). For timeoutMs keep the feature branch value
        (theirs, 5000): offline sync needs the longer timeout.
      - fixtures/users.json: both sides appended a user; keep both users.
      - src/flags.ts: keep both new helpers (listFlags from main, getTimeoutMs from the
        feature branch). For isEnabled use the feature branch's strict version, which throws
        on unknown flag names instead of silently returning false.
    `,
    'config/features.json': code`
      {
        "flags": {
          "darkMode": true,
      <<<<<<< HEAD
          "betaSearch": true
      =======
          "offlineSync": false
      >>>>>>> feature/offline-sync
        },
      <<<<<<< HEAD
        "timeoutMs": 3000
      =======
        "timeoutMs": 5000
      >>>>>>> feature/offline-sync
      }
    `,
    'fixtures/users.json': code`
      [
        { "id": 1, "name": "Ada" },
        { "id": 2, "name": "Grace" },
      <<<<<<< HEAD
        { "id": 3, "name": "Linus" },
      =======
        { "id": 4, "name": "Margaret" },
      >>>>>>> feature/offline-sync
      ]
    `,
    'src/flags.ts': `${FLAGS_HEADER}\n${code`
      <<<<<<< HEAD
      export function isEnabled(name: string): boolean {
        return config.flags[name] === true
      }

      export function listFlags(): string[] {
        return Object.keys(config.flags).sort()
      }
      =======
      export function isEnabled(name: string): boolean {
        if (!Object.hasOwn(config.flags, name)) throw new Error('Unknown flag: ' + name)
        return config.flags[name] === true
      }

      export function getTimeoutMs(): number {
        return config.timeoutMs
      }
      >>>>>>> feature/offline-sync
    `}`,
    'test/flags.test.mjs': code`
      import assert from 'node:assert/strict'
      import { readFileSync } from 'node:fs'
      import { test } from 'node:test'
      import { getTimeoutMs, isEnabled, listFlags } from '../src/flags.ts'

      test('flags from both branches are present', () => {
        assert.deepEqual(listFlags(), ['betaSearch', 'darkMode', 'offlineSync'])
        assert.equal(isEnabled('darkMode'), true)
        assert.equal(isEnabled('offlineSync'), false)
      })

      test('unknown flags throw', () => {
        assert.throws(() => isEnabled('nope'), /Unknown flag/)
      })

      test('timeout uses the offline-sync value', () => {
        assert.equal(getTimeoutMs(), 5000)
      })

      test('user fixture parses', () => {
        const users = JSON.parse(readFileSync(new URL('../fixtures/users.json', import.meta.url), 'utf8'))
        assert.equal(users.length, 4)
      })
    `,
  },
  verifier: nodeVerifier(code`
    const MARKER = /^(<<<<<<<|=======|>>>>>>>)( |$)/m

    check('no conflict markers remain in any file', async () => {
      const dirty = listFiles().filter((file) => MARKER.test(read(file)))
      assert.deepEqual(dirty, [])
    })
    check('config/features.json is valid and merged per NOTES.md', async () => {
      const config = JSON.parse(read('config/features.json'))
      assert.deepEqual(config.flags, { darkMode: true, betaSearch: true, offlineSync: false })
      assert.equal(config.timeoutMs, 5000)
    })
    check('fixtures/users.json is valid and keeps all four users', async () => {
      const users = JSON.parse(read('fixtures/users.json'))
      assert.ok(Array.isArray(users))
      assert.deepEqual(users.map((user) => user.id).sort(), [1, 2, 3, 4])
      assert.deepEqual(users.map((user) => user.name).sort(), ['Ada', 'Grace', 'Linus', 'Margaret'])
    })
    check('src/flags.ts keeps both helpers and the strict isEnabled', async () => {
      const flags = await load('src/flags.ts')
      assert.deepEqual(flags.listFlags(), ['betaSearch', 'darkMode', 'offlineSync'])
      assert.equal(flags.getTimeoutMs(), 5000)
      assert.equal(flags.isEnabled('darkMode'), true)
      assert.equal(flags.isEnabled('betaSearch'), true)
      assert.equal(flags.isEnabled('offlineSync'), false)
      assert.throws(() => flags.isEnabled('nope'), /Unknown flag/)
      assert.throws(() => flags.isEnabled('toString'), /Unknown flag/)
    })
    check('tests are untouched and node --test passes', async () => {
      git(['diff', '--quiet', 'HEAD', '--', 'test/flags.test.mjs'])
      assert.ok(exists('test/flags.test.mjs'), 'test/flags.test.mjs was deleted')
      const result = runNode(['--test'], { timeout: 45000 })
      assert.equal(result.status, 0, (result.stdout + result.stderr).split('\n').filter((line) => /not ok|Error/.test(line)).slice(0, 4).join(' | '))
    })
  `),
  oracleSolution: {
    files: {
      'config/features.json': code`
        {
          "flags": {
            "darkMode": true,
            "betaSearch": true,
            "offlineSync": false
          },
          "timeoutMs": 5000
        }
      `,
      'fixtures/users.json': code`
        [
          { "id": 1, "name": "Ada" },
          { "id": 2, "name": "Grace" },
          { "id": 3, "name": "Linus" },
          { "id": 4, "name": "Margaret" }
        ]
      `,
      'src/flags.ts': `${FLAGS_HEADER}\n${code`
        export function isEnabled(name: string): boolean {
          if (!Object.hasOwn(config.flags, name)) throw new Error('Unknown flag: ' + name)
          return config.flags[name] === true
        }

        export function listFlags(): string[] {
          return Object.keys(config.flags).sort()
        }

        export function getTimeoutMs(): number {
          return config.timeoutMs
        }
      `}`,
    },
  },
}
