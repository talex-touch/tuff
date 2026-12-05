#!/usr/bin/env node
/**
 * Asserts that every directory under plugins/ is reachable by `pnpm lint`.
 *
 * The root lint script reaches plugin code two ways, and a plugin has to be in one of them:
 *
 *   - `pnpm -r --filter "./plugins/*"` runs eslint inside each plugin *workspace*, which
 *     requires the directory to have a package.json.
 *   - the lint runner's explicit brace glob names package.json-less directories for the root pass.
 *
 * touch-dictation was in neither (#562), so `pnpm lint` reported clean while the Prelude the
 * app actually loads went unchecked. The omission is not interesting on its own — the list is
 * maintained by hand, so the next package.json-less plugin repeats it silently. This turns
 * that silence into a failing check.
 *
 * Read-only. `--self-test` proves the detector fires, because a coverage checker that matches
 * nothing looks exactly like full coverage.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PLUGINS_DIR = path.join(ROOT, 'plugins')

/** Directories that are deliberately not linted, with the reason. Empty today. */
const EXEMPT = {}

/**
 * The brace list from the lint execution plan: `plugins/{a,b,c}/**`.
 * When every plugin is a workspace package, pass 1 still covers them via
 * `--filter ./plugins/*` and pass 2 carries no explicit brace glob (`[]`).
 * Returns null when the plan carries an empty `plugins/{}` glob or neither
 * a brace list nor `--filter ./plugins/*`, failing closed instead of
 * silently reading zero names from an unrecognized command.
 */
export function parseBraceList(lintScript) {
  const source = lintScript ?? ''
  if (/plugins\/\{\s*\}/.test(source))
    return null
  const match = /plugins\/\{([^}]+)\}/.exec(source)
  if (match)
    return match[1].split(',').map(name => name.trim()).filter(Boolean)
  if (/--filter\s+\.\/plugins\/\*/.test(source))
    return []
  return null
}

export function findUncovered(pluginDirs, braceList, hasPackageJson, exempt = EXEMPT) {
  const named = new Set(braceList)
  return pluginDirs
    .filter(dir => !(dir in exempt))
    .filter(dir => !hasPackageJson(dir) && !named.has(dir))
}

/** Names in the brace list that no longer exist — dead entries that hide real drift. */
export function findStaleEntries(pluginDirs, braceList) {
  const present = new Set(pluginDirs)
  return braceList.filter(name => !present.has(name))
}

/**
 * `pnpm lint` coverage is not the same question as pre-commit coverage.
 *
 * Five plugins carry their own eslint.config.*, and each adds a rule the root config does not
 * have — axios/fetch must go through @talex-touch/utils/network. Only a `pnpm -C <plugin>` run
 * applies it, so a plugin owning a config needs its own lint-staged entry or that rule is
 * enforced solely by a full lint nobody runs before committing. clipboard-history and
 * touch-dev-utils were in exactly that state (#1133).
 *
 * Reported both ways: a config owner with no entry is the gap, and an entry for a plugin with
 * no config is a `pnpm -C` invocation that resolves to the root config and quietly does nothing
 * per-plugin.
 */
export function findLintStagedGaps(configOwners, lintStagedPlugins) {
  const staged = new Set(lintStagedPlugins)
  const owners = new Set(configOwners)
  return {
    unstaged: configOwners.filter(name => !staged.has(name)),
    pointless: lintStagedPlugins.filter(name => !owners.has(name)),
  }
}

function listPluginDirs() {
  if (!existsSync(PLUGINS_DIR))
    return []
  return readdirSync(PLUGINS_DIR, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name)
    .sort()
}

function readLintScript() {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  if (manifest.scripts?.lint !== 'node scripts/lint.mjs')
    return null

  const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts/lint.mjs'), '--print-plan'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  if (result.status !== 0)
    throw new Error(`Unable to read the lint execution plan: ${result.stderr || result.error?.message || result.status}`)

  const plan = JSON.parse(result.stdout)
  if (!Array.isArray(plan) || plan.some(command => !Array.isArray(command) || command.some(arg => typeof arg !== 'string')))
    throw new Error('The lint execution plan must be an array of command argument arrays.')

  return plan.map(command => command.join(' ')).join(' && ')
}

/** Plugins that own an eslint.config.* — the ones a per-plugin lint run is meaningful for. */
function listConfigOwningPlugins(pluginDirs) {
  return pluginDirs.filter(dir =>
    ['js', 'mjs', 'cjs', 'ts'].some(ext =>
      existsSync(path.join(PLUGINS_DIR, dir, `eslint.config.${ext}`)),
    ),
  )
}

/** Plugin names appearing in lint-staged globs, e.g. `plugins/touch-image/**` -> touch-image. */
function readLintStagedPluginNames() {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  const config = manifest['lint-staged'] ?? {}
  const names = new Set()
  for (const glob of Object.keys(config)) {
    const match = /^plugins\/([^/*]+)\//.exec(glob)
    if (match)
      names.add(match[1])
  }
  return [...names].sort()
}

function selfTest() {
  const cases = [
    {
      name: 'a package.json-less plugin missing from the brace list is caught',
      dirs: ['touch-dictation', 'touch-image'],
      brace: ['touch-image'],
      hasPkg: dir => dir === 'touch-image',
      expect: ['touch-dictation'],
    },
    {
      name: 'a workspace plugin needs no brace entry',
      dirs: ['touch-music'],
      brace: [],
      hasPkg: () => true,
      expect: [],
    },
    {
      name: 'a named plugin needs no package.json',
      dirs: ['touch-snipaste'],
      brace: ['touch-snipaste'],
      hasPkg: () => false,
      expect: [],
    },
    {
      name: 'an exempt directory is skipped',
      dirs: ['fixtures'],
      brace: [],
      hasPkg: () => false,
      exempt: { fixtures: 'test fixtures, not shipped plugin code' },
      expect: [],
    },
  ]

  let failures = 0
  for (const testCase of cases) {
    const found = findUncovered(testCase.dirs, testCase.brace, testCase.hasPkg, testCase.exempt)
    const ok = JSON.stringify(found) === JSON.stringify(testCase.expect)
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${testCase.name}`)
    if (!ok) {
      failures += 1
      console.log(`     expected ${JSON.stringify(testCase.expect)}, got ${JSON.stringify(found)}`)
    }
  }

  const stale = findStaleEntries(['touch-image'], ['touch-image', 'touch-deleted'])
  const staleOk = JSON.stringify(stale) === JSON.stringify(['touch-deleted'])
  console.log(`${staleOk ? 'ok  ' : 'FAIL'} a brace entry for a deleted plugin is reported`)
  if (!staleOk)
    failures += 1

  const noList = parseBraceList('eslint "src/**/*.ts"')
  console.log(`${noList === null ? 'ok  ' : 'FAIL'} a lint script without a brace list or workspace plugin filter is rejected, not read as empty`)
  if (noList !== null)
    failures += 1

  const emptyBrace = parseBraceList('pnpm -r --filter ./plugins/* exec eslint && exec eslint plugins/{}/**/*.js')
  console.log(`${emptyBrace === null ? 'ok  ' : 'FAIL'} an empty plugins/{} brace glob is rejected`)
  if (emptyBrace !== null)
    failures += 1

  const workspaceOnly = parseBraceList('pnpm -r --filter ./plugins/* exec eslint **/*.js')
  const workspaceOnlyOk = Array.isArray(workspaceOnly) && workspaceOnly.length === 0
  console.log(`${workspaceOnlyOk ? 'ok  ' : 'FAIL'} a workspace-only lint plan with --filter ./plugins/* parses as an empty explicit list`)
  if (!workspaceOnlyOk)
    failures += 1

  const gaps = findLintStagedGaps(['owns-config', 'also-owns'], ['also-owns', 'no-config'])
  const gapsOk = JSON.stringify(gaps) === JSON.stringify({
    unstaged: ['owns-config'],
    pointless: ['no-config'],
  })
  console.log(`${gapsOk ? 'ok  ' : 'FAIL'} a config owner missing from lint-staged, and a stray entry, are both reported`)
  if (!gapsOk) {
    failures += 1
    console.log(`     got ${JSON.stringify(gaps)}`)
  }

  const noGaps = findLintStagedGaps(['a', 'b'], ['b', 'a'])
  const noGapsOk = noGaps.unstaged.length === 0 && noGaps.pointless.length === 0
  console.log(`${noGapsOk ? 'ok  ' : 'FAIL'} matching sets report no gap regardless of order`)
  if (!noGapsOk)
    failures += 1

  const real = evaluate()
  console.log(`${real.problems.length === 0 ? 'ok  ' : 'FAIL'} the real tree is covered`)
  if (real.problems.length > 0) {
    failures += 1
    for (const problem of real.problems) console.log(`     ${problem}`)
  }

  return failures
}

function evaluate() {
  const problems = []
  const lintScript = readLintScript()
  const braceList = parseBraceList(lintScript)

  if (braceList === null) {
    problems.push(
      'The root `lint` script must invoke `node scripts/lint.mjs`, whose --print-plan output '
      + 'must contain `--filter ./plugins/*` (and any explicit `plugins/{…}` glob); do not leave this check reading nothing.',
    )
    return { problems, braceList: [], pluginDirs: [] }
  }

  const pluginDirs = listPluginDirs()
  const hasPackageJson = dir => existsSync(path.join(PLUGINS_DIR, dir, 'package.json'))

  for (const dir of findUncovered(pluginDirs, braceList, hasPackageJson)) {
    problems.push(
      `plugins/${dir} has no package.json and is not in the lint execution plan's brace list, `
      + `so \`pnpm lint\` never sees it. Add it to the list, or give the plugin a package.json.`,
    )
  }

  for (const name of findStaleEntries(pluginDirs, braceList)) {
    problems.push(
      `The brace list names plugins/${name}, which does not exist. Remove the entry.`,
    )
  }

  const configOwners = listConfigOwningPlugins(pluginDirs)
  const { unstaged, pointless } = findLintStagedGaps(configOwners, readLintStagedPluginNames())

  for (const name of unstaged) {
    problems.push(
      `plugins/${name} owns an eslint.config.* but has no lint-staged entry, so its own rules `
      + `(the network restriction the root config lacks) are never applied on commit. Add a `
      + `"plugins/${name}/**" entry running \`pnpm -C "plugins/${name}" exec eslint\`.`,
    )
  }

  for (const name of pointless) {
    problems.push(
      `lint-staged runs \`pnpm -C "plugins/${name}"\` but that plugin owns no eslint.config.*, `
      + `so the run resolves to the root config and adds nothing. Remove the entry, or give the `
      + `plugin the config it is supposed to have.`,
    )
  }

  return { problems, braceList, pluginDirs, configOwners }
}

if (process.argv.includes('--self-test')) {
  process.exit(selfTest() > 0 ? 1 : 0)
}

const { problems, braceList, pluginDirs, configOwners } = evaluate()
if (problems.length > 0) {
  console.error('[plugin-lint-coverage] plugin lint coverage gaps:\n')
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(
  `[plugin-lint-coverage] ${pluginDirs.length} plugin directories covered `
  + `(${pluginDirs.length - braceList.length} as workspaces, ${braceList.length} by name); `
  + `${configOwners.length} own an eslint config and all are in lint-staged`,
)
