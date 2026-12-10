#!/usr/bin/env node
/**
 * Fails when a test file exists that no CI job executes.
 *
 * This is the third time the same defect has been found by hand in a month, each time by someone
 * happening to count: #924 (623 core-app and 180 nexus files in no workflow), #1629 (16 plugin
 * suites, 97 cases), #1670 (8 vitest files in two plugin packages, 39 cases). Every one of them
 * had been passing the whole time, which is why nothing complained — a test that never runs looks
 * exactly like a test that always passes.
 *
 * Finding them takes a directory walk and a set difference. Leaving that to whoever next thinks
 * to look is the actual problem, so this asserts it on every PR.
 *
 * The map below is the whole design. Coverage is declared per directory, and each entry names the
 * workflow and the command that runs it. The script checks the claim rather than trusting it: a
 * declared runner whose workflow no longer contains that command fails, and so does a declared
 * root with no test files under it. A map that can only be edited to add exemptions is a map that
 * stops meaning anything within a month.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { findSuites, findVitestSuites } from './test-plugins.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const SKIP_DIRECTORIES = new Set([
  '.git',
  '.nuxt',
  '.output',
  'coverage',
  'dist',
  'node_modules',
  'out',
])

const GENERATED_BUILD_MARKERS = [
  'binding.Makefile',
  'CMakeCache.txt',
  'config.gypi',
  '.ninja_deps',
]

export function shouldSkipDirectory(name, skip = SKIP_DIRECTORIES) {
  return skip.has(name) || name.startsWith('.dsh-plugin-hub-')
}

/**
 * Distinguishes generated native/tooling `build/` output (such as node-gyp's
 * `packages/tuff-native/build`) from authored `build/` source directories that
 * hold build scripts and their unit tests (`apps/nexus/build`, `apps/tuff-web/build`,
 * `apps/tuffex-docs/build`, `packages/tuffex/packages/script/build`).
 */
export function isGeneratedBuildDirectory(dirPath, exists = fs.existsSync) {
  return GENERATED_BUILD_MARKERS.some(marker => exists(path.join(dirPath, marker)))
}

/**
 * The rule above is about directories. Applying it to an entry by name alone also drops a real
 * test file whose name happens to start with a staging prefix (`.dsh-plugin-hub-example.test.ts`),
 * so the decision is taken on the entry, not on its name.
 */
export function shouldSkipEntry(entry, skip = SKIP_DIRECTORIES, parentDir = null, exists = fs.existsSync) {
  if (!entry.isDirectory())
    return false
  if (shouldSkipDirectory(entry.name, skip))
    return true
  if (entry.name === 'build' && parentDir)
    return isGeneratedBuildDirectory(path.join(parentDir, entry.name), exists)
  return false
}

const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/

/**
 * Directory -> the workflow command that runs its tests.
 *
 * `root` is matched as a path prefix, longest first, so a narrower entry can carve an exception
 * out of a wider one. `workflow` and `command` are verified against the file on disk.
 */
export const COVERAGE = [
  // `${{ matrix.app }}` is GitHub Actions syntax being matched literally, not a JS template.
  /* eslint-disable no-template-curly-in-string */
  {
    root: 'apps/core-app',
    // apps/core-app/vitest.config.ts excludes scripts/search-index-stress/** so the blanket
    // apps/core-app root must not falsely mark those stress-harness tests as CI-covered.
    exclude: ['scripts/search-index-stress'],
    workflow: '.github/workflows/ci.yml',
    command: 'pnpm -C "apps/${{ matrix.app }}" exec vitest run',
  },
  {
    root: 'apps/nexus',
    workflow: '.github/workflows/ci.yml',
    command: 'pnpm -C "apps/${{ matrix.app }}" exec vitest run',
  },
  /* eslint-enable no-template-curly-in-string */
  {
    root: 'apps/nexus-api',
    workflow: '.github/workflows/nexus-razor-ci.yml',
    command: 'pnpm -C apps/nexus-api exec vitest run',
  },
  {
    root: 'apps/nexus-console',
    workflow: '.github/workflows/nexus-razor-ci.yml',
    command: 'pnpm -C apps/nexus-console exec vitest run',
  },
  {
    root: 'apps/tuff-web',
    workflow: '.github/workflows/nexus-razor-ci.yml',
    command: 'pnpm -C apps/tuff-web exec vitest run',
  },
  {
    root: 'apps/tuffex-docs',
    workflow: '.github/workflows/tuffex-docs-ci.yml',
    command: 'pnpm -C apps/tuffex-docs exec vitest run',
  },
  {
    root: 'packages/test',
    workflow: '.github/workflows/ci.yml',
    command: 'pnpm -C "packages/test" exec vitest run',
  },
  { root: 'packages/utils', workflow: '.github/workflows/package-utils-ci.yml', command: 'pnpm exec vitest run --exclude "**/*.benchmark.test.ts"' },
  { root: 'packages/tuffex', workflow: '.github/workflows/package-tuffex-ci.yml', command: 'package-name: tuffex' },
  { root: 'packages/tuffex-core', workflow: '.github/workflows/package-tuffex-ci.yml', command: 'package-name: tuffex-core' },
  { root: 'packages/tuffex-fx', workflow: '.github/workflows/package-tuffex-ci.yml', command: 'package-name: tuffex-fx' },
  { root: 'packages/tuffex-ai', workflow: '.github/workflows/package-tuffex-ci.yml', command: 'package-name: tuffex-ai' },
  { root: 'packages/tuffex-charts', workflow: '.github/workflows/package-tuffex-ci.yml', command: 'package-name: tuffex-charts' },
  { root: 'packages/tuffex-editors', workflow: '.github/workflows/package-tuffex-ci.yml', command: 'package-name: tuffex-editors' },
  { root: 'packages/tuffex-terminal', workflow: '.github/workflows/package-tuffex-ci.yml', command: 'package-name: tuffex-terminal' },
  { root: 'packages/eslint-plugin-tuffex', workflow: '.github/workflows/package-tuffex-ci.yml', command: 'package-name: eslint-plugin-tuffex' },
  { root: 'packages/tuffex-react', workflow: '.github/workflows/package-tuffex-ci.yml', command: 'package-name: tuffex-react' },
  { root: 'packages/tuffex-wc', workflow: '.github/workflows/package-tuffex-ci.yml', command: 'package-name: tuffex-wc' },
  { root: 'packages/tuffex-v1/tokens', workflow: '.github/workflows/package-tuffex-v1-ci.yml', command: 'pnpm -C packages/tuffex-v1/tokens run test' },
  { root: 'packages/tuffex-v1/styles', workflow: '.github/workflows/package-tuffex-v1-ci.yml', command: 'pnpm -C packages/tuffex-v1/styles run test' },
  { root: 'packages/tuffex-v1/machines', workflow: '.github/workflows/package-tuffex-v1-ci.yml', command: 'pnpm -C packages/tuffex-v1/machines run test' },
  { root: 'packages/tuffex-v1/parity', workflow: '.github/workflows/package-tuffex-v1-ci.yml', command: 'pnpm -C packages/tuffex-v1/parity run test' },
  { root: 'packages/tuff-cli', workflow: '.github/workflows/package-tuff-cli-ci.yml', command: 'test-command: pnpm test' },
  { root: 'packages/tuff-cli-core', workflow: '.github/workflows/package-tuff-cli-ci.yml', command: 'test-command: pnpm test' },
  {
    root: 'packages/tuff-intelligence',
    workflow: '.github/workflows/package-tuff-intelligence-ci.yml',
    command: 'package-name: tuff-intelligence',
  },
  {
    root: 'packages/tuff-voice',
    workflow: '.github/workflows/package-tuff-voice-ci.yml',
    command: 'package-name: tuff-voice',
  },
  {
    root: 'packages/unplugin-export-plugin',
    workflow: '.github/workflows/package-unplugin-ci.yml',
    command: 'test-command: pnpm test',
  },
  // Two Windows-only files under a package otherwise covered by the protocol runs below.
  {
    root: 'packages/tuff-native/everything-resources.test.js',
    workflow: '.github/workflows/windows-everything-production.yml',
    command: 'node --test scripts/everything-selfcheck.test.js everything-resources.test.js',
  },
  {
    root: 'packages/tuff-native/scripts/everything-selfcheck.test.js',
    workflow: '.github/workflows/windows-everything-production.yml',
    command: 'node --test scripts/everything-selfcheck.test.js everything-resources.test.js',
  },
  {
    root: 'packages/tuff-native/ocr-helper.test.js',
    workflow: '.github/workflows/native-protocol.yml',
    command: 'pnpm -C packages/tuff-native run test:ocr-helper',
  },
  {
    root: 'packages/tuff-native/file-index.test.js',
    workflow: '.github/workflows/native-protocol.yml',
    command: 'pnpm -C packages/tuff-native run test:file-index',
  },
  {
    root: 'packages/tuff-native',
    workflow: '.github/workflows/native-protocol.yml',
    command: 'pnpm -C packages/tuff-native run test:protocol',
  },
  {
    root: 'packages/intelligence-uikit',
    workflow: '.github/workflows/package-intelligence-uikit-ci.yml',
    command: 'test-command: pnpm test',
  },
  {
    root: 'packages/pi-extension-tuff',
    workflow: '.github/workflows/package-pi-extension-ci.yml',
    command: 'test-command: pnpm test',
  },
  { root: 'scripts', workflow: '.github/workflows/ci.yml', command: 'pnpm test:scripts' },
]

/**
 * Orphans that are known and not fixed here, each with the reason.
 *
 * This list ratchets in both directions. An entry naming a file that is no longer an orphan
 * fails, so it cannot outlive the problem it describes -- an exemption list that can only be
 * appended to is how a gate becomes decoration.
 */
export const KNOWN_ORPHANS = [
  {
    prefix: 'apps/core-app/scripts/search-index-stress',
    reason: 'Excluded by apps/core-app/vitest.config.ts (macOS-only search/index stress harness); tracked explicitly until wired into a dedicated CI job.',
  },
]

function matchesKnownEntry(file, entry) {
  if (entry.file)
    return file === entry.file
  if (entry.prefix)
    return file === entry.prefix || file.startsWith(`${entry.prefix}/`)
  return false
}

export function partitionKnown(orphans, known = KNOWN_ORPHANS) {
  return {
    unexpected: orphans.filter(file => !known.some(entry => matchesKnownEntry(file, entry))),
    staleEntries: known
      .filter(entry => !orphans.some(file => matchesKnownEntry(file, entry)))
      .map(entry => entry.file ?? entry.prefix),
  }
}

/**
 * Plugin coverage is asked of the runner, not declared.
 *
 * `pnpm test:plugins` reaches a plugin only if it ships `index.test.cjs` or declares a vitest
 * `test` script. A blanket `plugins` entry in COVERAGE would call every plugin covered and hide
 * exactly the case this check is for -- `plugins/touch-music` has one test file, no test script
 * and no `index.test.cjs`, so nothing runs it, and a coarse entry said it was fine.
 */
export function pluginCoverage(root = repoRoot, discover = { findSuites, findVitestSuites }) {
  const pluginsDir = path.join(root, 'plugins')
  const covered = [...discover.findSuites(pluginsDir), ...discover.findVitestSuites(pluginsDir)]
  return covered.map(suite => ({
    root: `plugins/${suite.name}`,
    workflow: '.github/workflows/ci.yml',
    command: 'pnpm test:plugins',
  }))
}

export function findTestFiles(root, skip = SKIP_DIRECTORIES) {
  const found = []
  const walk = (dir) => {
    let entries
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    }
    catch {
      return
    }
    for (const entry of entries) {
      if (shouldSkipEntry(entry, skip, dir))
        continue
      const full = path.join(dir, entry.name)
      if (entry.isDirectory())
        walk(full)
      else if (TEST_FILE.test(entry.name))
        found.push(path.relative(root, full))
    }
  }
  walk(root)
  return found.sort()
}

function matchesCoverageEntry(file, entry) {
  if (file !== entry.root && !file.startsWith(`${entry.root}/`))
    return false
  if (Array.isArray(entry.exclude) && entry.exclude.length > 0) {
    const relative = file === entry.root ? '' : file.slice(entry.root.length + 1)
    const excluded = entry.exclude.some(
      prefix => relative === prefix || relative.startsWith(`${prefix}/`),
    )
    if (excluded)
      return false
  }
  return true
}

/** Longest prefix wins, so a single-file entry can override the package it sits in. */
export function coverageFor(file, coverage = COVERAGE) {
  return [...coverage]
    .sort((a, b) => b.root.length - a.root.length)
    .find(entry => matchesCoverageEntry(file, entry))
}

export function findOrphans(files, coverage = COVERAGE) {
  return files.filter(file => !coverageFor(file, coverage))
}

/**
 * A declared runner that no longer exists is the failure this map is most likely to develop.
 *
 * Renaming a workflow step would otherwise leave every file under that root marked covered by a
 * command nobody runs — the same silence the whole check exists to break, relocated into the
 * check itself.
 */
export function findBrokenClaims(coverage = COVERAGE, readFile = readWorkflow) {
  const broken = []
  for (const entry of coverage) {
    const text = readFile(entry.workflow)
    if (text === null) {
      broken.push({ ...entry, reason: 'the workflow file does not exist' })
      continue
    }
    if (!text.includes(entry.command))
      broken.push({ ...entry, reason: `the workflow no longer contains \`${entry.command}\`` })
  }
  return broken
}

/** A root that matches nothing means the directory moved and the entry is now decorative. */
export function findEmptyRoots(files, coverage = COVERAGE) {
  return coverage
    .filter(entry => !files.some(file => matchesCoverageEntry(file, entry)))
    .map(entry => entry.root)
}

function readWorkflow(relative) {
  try {
    return fs.readFileSync(path.join(repoRoot, relative), 'utf8')
  }
  catch {
    return null
  }
}

function selfTest() {
  const coverage = [
    { root: 'apps/a', workflow: 'w.yml', command: 'run a' },
    { root: 'apps/a/special.test.ts', workflow: 'other.yml', command: 'run special' },
  ]
  const workflows = { 'w.yml': 'steps:\n  run a\n', 'other.yml': 'steps:\n  run special\n' }
  const read = name => workflows[name] ?? null

  const cases = [
    {
      name: 'a file under a covered root is not an orphan',
      actual: findOrphans(['apps/a/one.test.ts'], coverage).length,
      expected: 0,
    },
    {
      name: 'a file outside every root is an orphan',
      actual: findOrphans(['packages/b/one.test.ts'], coverage)[0],
      expected: 'packages/b/one.test.ts',
    },
    {
      name: 'a root prefix does not match a sibling directory with the same start',
      actual: findOrphans(['apps/another/one.test.ts'], coverage)[0],
      expected: 'apps/another/one.test.ts',
    },
    {
      name: 'the longest matching root wins',
      actual: coverageFor('apps/a/special.test.ts', coverage).command,
      expected: 'run special',
    },
    { name: 'an intact claim is not broken', actual: findBrokenClaims(coverage, read).length, expected: 0 },
    {
      name: 'a claim whose workflow is gone fails',
      actual: findBrokenClaims([{ root: 'x', workflow: 'missing.yml', command: 'c' }], read)[0]?.reason,
      expected: 'the workflow file does not exist',
    },
    {
      name: 'a claim whose command is gone fails',
      actual: findBrokenClaims([{ root: 'x', workflow: 'w.yml', command: 'run renamed' }], read).length,
      expected: 1,
    },
    {
      name: 'a root matching no test file fails',
      actual: findEmptyRoots(['apps/a/one.test.ts'], coverage)[0],
      expected: 'apps/a/special.test.ts',
    },
    {
      name: 'a root that does match is not reported empty',
      actual: findEmptyRoots(['apps/a/special.test.ts'], coverage).includes('apps/a'),
      expected: false,
    },
    {
      name: 'a recorded orphan is not reported as unexpected',
      actual: partitionKnown(['a.test.ts'], [{ file: 'a.test.ts', reason: 'r', issue: 1 }]).unexpected.length,
      expected: 0,
    },
    {
      name: 'an unrecorded orphan is reported',
      actual: partitionKnown(['b.test.ts'], [{ file: 'a.test.ts', reason: 'r', issue: 1 }]).unexpected,
      expected: ['b.test.ts'],
    },
    {
      name: 'a record whose file stopped being an orphan fails, so the list cannot only grow',
      actual: partitionKnown([], [{ file: 'a.test.ts', reason: 'r', issue: 1 }]).staleEntries,
      expected: ['a.test.ts'],
    },
    {
      name: 'every recorded orphan carries a reason',
      actual: KNOWN_ORPHANS.every(entry => typeof entry.reason === 'string' && entry.reason.length > 40),
      expected: true,
    },
    {
      name: 'discovery finds the .cjs and .mjs shapes, not just .ts',
      actual: ['a.test.cjs', 'b.test.mjs', 'c.spec.tsx', 'd.ts'].filter(name => TEST_FILE.test(name)).length,
      expected: 3,
    },
    {
      name: 'local DSH plugin-hub staging directories are excluded from test discovery',
      actual: shouldSkipDirectory('.dsh-plugin-hub-adapter-staging'),
      expected: true,
    },
    {
      name: 'the skip rule is not applied to a file with a staging prefix in its name',
      actual: shouldSkipEntry({ name: '.dsh-plugin-hub-example.test.ts', isDirectory: () => false }),
      expected: false,
    },
    {
      name: 'a staging directory is still skipped',
      actual: shouldSkipEntry({ name: '.dsh-plugin-hub-staging', isDirectory: () => true }),
      expected: true,
    },
    {
      name: 'an excluded subtree under a covered root is surfaced as an orphan',
      actual: findOrphans(
        ['apps/a/excluded/one.test.ts', 'apps/a/keep.test.ts'],
        [{ root: 'apps/a', exclude: ['excluded'], workflow: 'w.yml', command: 'run a' }],
      ),
      expected: ['apps/a/excluded/one.test.ts'],
    },
    {
      name: 'a known orphan prefix matches files under it and goes stale when none remain',
      actual: {
        covered: partitionKnown(['apps/a/ex/1.test.ts'], [{ prefix: 'apps/a/ex', reason: 'r' }]).unexpected.length,
        stale: partitionKnown([], [{ prefix: 'apps/a/ex', reason: 'r' }]).staleEntries,
      },
      expected: { covered: 0, stale: ['apps/a/ex'] },
    },
    {
      name: 'authored build/ directories are traversed while generated node-gyp build/ directories are skipped',
      actual: {
        authoredSkipped: shouldSkipEntry(
          { name: 'build', isDirectory: () => true },
          SKIP_DIRECTORIES,
          '/repo/apps/tuff-web',
          () => false,
        ),
        generatedSkipped: shouldSkipEntry(
          { name: 'build', isDirectory: () => true },
          SKIP_DIRECTORIES,
          '/repo/packages/tuff-native',
          candidate => candidate.endsWith('config.gypi'),
        ),
      },
      expected: { authoredSkipped: false, generatedSkipped: true },
    },
  ]

  let failures = 0
  for (const testCase of cases) {
    const ok = JSON.stringify(testCase.actual) === JSON.stringify(testCase.expected)
    if (!ok) {
      failures += 1
      console.log(`\x1B[31mFAIL\x1B[0m  ${testCase.name} — got ${JSON.stringify(testCase.actual)}`)
    }
    else {
      console.log(`\x1B[32m  ok\x1B[0m  ${testCase.name}`)
    }
  }
  console.log(
    failures === 0
      ? `\n\x1B[32mSelf-test passed: ${cases.length} cases.\x1B[0m\n`
      : `\n\x1B[31mSelf-test failed: ${failures}/${cases.length} cases.\x1B[0m\n`,
  )
  return failures
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)

if (isMain) {
  if (process.argv.includes('--self-test'))
    process.exit(selfTest() > 0 ? 1 : 0)

  const files = findTestFiles(repoRoot)

  // Finding nothing is not a pass. A moved repo root or a broken walk would otherwise report a
  // clean sweep, which is precisely the failure shape this script exists to detect.
  if (files.length === 0) {
    console.error('\n\x1B[31mNo test files found at all — this check read nothing.\x1B[0m\n')
    process.exit(1)
  }

  const coverage = [...COVERAGE, ...pluginCoverage()]
  const orphans = findOrphans(files, coverage)
  const { unexpected, staleEntries } = partitionKnown(orphans)
  const broken = findBrokenClaims(coverage)
  const empty = findEmptyRoots(files, coverage)

  if (unexpected.length > 0) {
    console.error(`\n\x1B[31m${unexpected.length} test file(s) no CI job runs:\x1B[0m`)
    for (const file of unexpected)
      console.error(`  ${file}`)
    console.error(
      '\nEither wire them into a workflow and add the root to COVERAGE in this script, or delete them.\n',
    )
  }

  if (staleEntries.length > 0) {
    console.error('\n\x1B[31mKNOWN_ORPHANS names files that are no longer orphans — remove them:\x1B[0m')
    for (const file of staleEntries)
      console.error(`  ${file}`)
    console.error('')
  }

  if (broken.length > 0) {
    console.error('\n\x1B[31mCOVERAGE claims a runner that is not there:\x1B[0m')
    for (const entry of broken)
      console.error(`  ${entry.root} — ${entry.reason} (${entry.workflow})`)
    console.error('')
  }

  if (empty.length > 0) {
    console.error('\n\x1B[31mCOVERAGE roots matching no test file — the directory moved:\x1B[0m')
    for (const root of empty)
      console.error(`  ${root}`)
    console.error('')
  }

  if (unexpected.length > 0 || staleEntries.length > 0 || broken.length > 0 || empty.length > 0)
    process.exit(1)

  const recordedCount = orphans.length - unexpected.length
  console.log(
    `\n\x1B[32m${files.length} test files, ${files.length - recordedCount} reachable by a CI job `
    + `(${COVERAGE.length} declared roots, ${coverage.length - COVERAGE.length} plugin suites, `
    + `${recordedCount} recorded orphan${recordedCount === 1 ? '' : 's'}).\x1B[0m\n`,
  )
}
