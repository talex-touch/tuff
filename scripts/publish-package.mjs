#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { getArgValue, hasFlag } from './lib/argv-utils.mjs'
import { publishPackages } from './package-publish.config.mjs'

const scriptDir = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(scriptDir, '..')
const argv = process.argv
const filterValue = getArgValue(argv, '--filter')
const explicitTag = getArgValue(argv, '--tag')
const dryRun = hasFlag(argv, '--dry-run')
const skipBuild = hasFlag(argv, '--skip-build')
const skipTests = hasFlag(argv, '--skip-tests')
const skipGitCheck = hasFlag(argv, '--skip-git-check')
const sleepBuffer = new SharedArrayBuffer(4)
const sleepArray = new Int32Array(sleepBuffer)

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'))
}

function normalizePackagePath(packagePath) {
  return packagePath.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, '')
}

const SEMVER_VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9a-z-]+(?:\.[0-9a-z-]+)*)?(?:\+[0-9a-z-]+(?:\.[0-9a-z-]+)*)?$/i
const DIST_TAG_PATTERN = /^[0-9a-z][\w.-]{0,63}$/i
const PACKAGE_NAME_PATTERN = /^(?:@[\w.-]+\/)?[\w.-]+$/
const ALLOWED_ACCESS_VALUES = new Set(['public', 'restricted'])
const SHELL_METACHAR_PATTERN = /[;&|`$<>()\\\n\r]/

export function assertValidVersion(version) {
  if (typeof version !== 'string' || !SEMVER_VERSION_PATTERN.test(version)) {
    throw new Error(`Invalid package version: ${String(version)}`)
  }
  return version
}

export function assertValidDistTag(tag) {
  if (typeof tag !== 'string' || !DIST_TAG_PATTERN.test(tag)) {
    throw new Error(`Invalid npm dist-tag: ${String(tag)}`)
  }
  return tag
}

export function assertValidPackageName(name) {
  if (typeof name !== 'string' || !PACKAGE_NAME_PATTERN.test(name)) {
    throw new Error(`Invalid package name: ${String(name)}`)
  }
  return name
}

export function parseConfiguredCommand(command) {
  if (Array.isArray(command)) {
    if (command.length === 0 || command.some(part => typeof part !== 'string' || !part.length)) {
      throw new Error('Configured command array must contain non-empty strings')
    }
    return { bin: command[0], args: command.slice(1) }
  }
  if (typeof command !== 'string' || !command.trim() || SHELL_METACHAR_PATTERN.test(command)) {
    throw new Error(`Refusing unsafe configured command: ${String(command)}`)
  }
  const tokens = []
  let current = ''
  let quote = ''
  let hasToken = false
  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index]
    if (quote) {
      if (ch === quote) {
        quote = ''
      }
      else {
        current += ch
      }
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (quote) {
    throw new Error(`Unclosed quote in configured command: ${command}`)
  }
  if (hasToken) {
    tokens.push(current)
  }
  if (tokens.length === 0) {
    throw new Error(`Empty configured command: ${command}`)
  }
  return { bin: tokens[0], args: tokens.slice(1) }
}

function runFile(bin, args = [], options = {}) {
  const execOptions = {
    cwd: repoRoot,
    stdio: 'inherit',
    env: process.env,
    ...options,
  }
  if (bin === 'pnpm') {
    execPnpmSync(args, execOptions)
    return
  }
  execFileSync(bin, args, execOptions)
}

function runFileOutput(bin, args = [], options = {}) {
  const execOptions = {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: process.env,
    ...options,
  }
  const result = bin === 'pnpm'
    ? execPnpmSync(args, execOptions)
    : execFileSync(bin, args, execOptions)
  return String(result).trim()
}

function runConfiguredCommand(command, options = {}) {
  const { bin, args } = parseConfiguredCommand(command)
  runFile(bin, args, options)
}

function execPnpmSync(args, options) {
  try {
    return execFileSync('pnpm', args, options)
  }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return execFileSync('corepack', ['pnpm', ...args], options)
    }
    throw error
  }
}

function sleep(ms) {
  Atomics.wait(sleepArray, 0, 0, ms)
}

function getPackageInfo() {
  if (!filterValue) {
    throw new Error('Missing --filter. Example: node scripts/publish-package.mjs --filter @talex-touch/tuffex')
  }

  const matched = publishPackages.filter((packageInfo) => {
    return packageInfo.name === filterValue
      || normalizePackagePath(packageInfo.path) === normalizePackagePath(filterValue)
  })

  if (matched.length !== 1) {
    throw new Error(`Expected exactly one publish package for --filter ${filterValue}, got ${matched.length}`)
  }

  return matched[0]
}

function ensureCleanGit() {
  if (skipGitCheck)
    return

  const status = runFileOutput('git', ['status', '--porcelain'])
  if (status) {
    throw new Error(`Working tree is not clean. Commit or stash changes before publishing.\n${status}`)
  }
}

function getDistTag(version) {
  assertValidVersion(version)
  if (explicitTag)
    return assertValidDistTag(explicitTag)
  return version.includes('-') ? 'next' : 'latest'
}

function npmVersionExists(packageName, version) {
  assertValidPackageName(packageName)
  assertValidVersion(version)
  try {
    runFileOutput('npm', ['view', `${packageName}@${version}`, 'version'])
    return true
  }
  catch {
    return false
  }
}

/*
 * 180 × 10 s, about 30 minutes: the same budget verifyRegistryManifest gives a
 * version this job published itself. npm took up to 13.6 minutes to serve a
 * newly accepted version on 2026-12-01 (tuffex@0.9.11), far past the 2 minutes
 * that 12 attempts allowed.
 */
function waitForPackage(packageName, timeoutAttempts = 180) {
  const packageInfo = publishPackages.find(item => item.name === packageName)
  if (!packageInfo) {
    throw new Error(`Cannot wait for unknown package ${packageName}`)
  }

  const manifest = readJson(path.join(repoRoot, packageInfo.path, 'package.json'))
  for (let attempt = 1; attempt <= timeoutAttempts; attempt += 1) {
    if (npmVersionExists(packageName, manifest.version)) {
      console.log(`[publish-package] ${packageName}@${manifest.version} is available on npm.`)
      return
    }
    if (attempt === timeoutAttempts)
      break
    console.log(`[publish-package] Waiting for ${packageName}@${manifest.version} (${attempt}/${timeoutAttempts})...`)
    sleep(10_000)
  }

  throw new Error(`${packageName}@${manifest.version} is not available on npm`)
}

function packPackage(packageInfo, tempRoot) {
  const destination = path.join(tempRoot, packageInfo.name.replace(/[@/]/g, '_'))
  fs.mkdirSync(destination, { recursive: true })
  const output = execPnpmSync(['pack', '--pack-destination', destination], {
    cwd: path.join(repoRoot, packageInfo.path),
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const packedPath = output
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(Boolean)
    .find(line => line.endsWith('.tgz'))

  if (packedPath) {
    if (path.isAbsolute(packedPath))
      return packedPath

    const destinationPath = path.join(destination, packedPath)
    if (fs.existsSync(destinationPath))
      return destinationPath

    return path.join(repoRoot, packageInfo.path, packedPath)
  }

  const packedFiles = fs.readdirSync(destination)
    .filter(fileName => fileName.endsWith('.tgz'))
    .map(fileName => path.join(destination, fileName))

  if (packedFiles.length !== 1) {
    throw new Error(`Unable to locate packed tarball for ${packageInfo.name}`)
  }

  return packedFiles[0]
}

export const REGISTRY_MANIFEST_FIELDS = [
  'dependencies',
  'peerDependencies',
  'optionalDependencies',
]

function readRegistryField(packageName, version, field) {
  assertValidPackageName(packageName)
  assertValidVersion(version)
  if (!REGISTRY_MANIFEST_FIELDS.includes(field)) {
    throw new Error(`Unsupported registry manifest field: ${String(field)}`)
  }
  return runFileOutput('npm', ['view', `${packageName}@${version}`, field, '--json'])
}

/**
 * Post-publish check that the registry copy carries no catalog:/workspace:/file:/link: spec.
 *
 * The throw used to live inside a try whose catch rethrew only its own message, so any
 * failure of `npm view` itself — rate limit, auth, proxy, a registry hiccup — was swallowed
 * and the check reported success (#560). That is the worst possible default for this
 * particular check: it is the last line between a forbidden protocol and consumers, and the
 * conditions that break `npm view` are exactly the ones around a release.
 *
 * `readField` is injectable so the failure path can be tested without a registry.
 */
export function verifyRegistryManifest(packageInfo, version, readField = readRegistryField, options = {}) {
  /*
   * Waits double up to `maxDelayMs`: 5 + 10 + 20 + 40 s, then 60 s each. The
   * default 34 attempts give the published version about 30 minutes to become
   * readable. The previous 8 attempts (about four minutes) marked good releases
   * red on 2026-12-01: npm took 9.6 minutes to serve tuffex-wc@0.2.0 and 13.6
   * minutes for tuffex@0.9.11.
   */
  const { attempts = 34, delayMs = 5_000, maxDelayMs = 60_000, sleep: sleepFn = sleep } = options

  // A non-positive `attempts` would skip the loop entirely, leaving `value`
  // undefined and `lastError` unset — and the regex below would then test the
  // string "undefined", find nothing forbidden, and report a manifest clean
  // without ever having read one. That is #560 again through another door.
  if (!Number.isSafeInteger(attempts) || attempts < 1)
    throw new TypeError(`verifyRegistryManifest: attempts must be a positive integer, got ${String(attempts)}`)

  for (const field of REGISTRY_MANIFEST_FIELDS) {
    let value
    let lastError

    /*
     * Retried because this runs immediately after `npm publish` and the version
     * is not always queryable yet: tuffex@0.4.0 published correctly and then
     * failed here seconds later with `404 No match found for version 0.4.0`,
     * marking a good release red, and tuffex@0.6.0 was still 404 five minutes
     * after npm answered the publish with `+ @talex-touch/tuffex@0.6.0` — a
     * fixed 6 × 5 s was still narrower than the registry's own
     * "being processed and may take a few minutes". The waits therefore double.
     * The throw below is unchanged and deliberate (#560): an unreadable
     * manifest must never be reported as clean.
     */
    // Clamped up front too: maxDelayMs is a ceiling on every wait, including a
    // caller that configures it below delayMs.
    let waitMs = Math.min(delayMs, maxDelayMs)
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        value = readField(packageInfo.name, version, field)
        lastError = undefined
        break
      }
      catch (error) {
        lastError = error
        if (attempt < attempts) {
          sleepFn(waitMs)
          waitMs = Math.min(waitMs * 2, maxDelayMs)
        }
      }
    }

    if (lastError !== undefined) {
      throw new Error(
        `Could not read the published manifest for ${packageInfo.name}@${version} (${field}) `
        + `after ${attempts} attempt(s): ${String(lastError?.message || lastError)}. Refusing `
        + `to treat an unreadable manifest as clean — this check is what stops a forbidden `
        + `protocol reaching consumers.`,
      )
    }

    if (/"(?:catalog|workspace|file|link):/.test(value)) {
      throw new Error(`Registry manifest still contains forbidden protocol in ${field}: ${value}`)
    }
  }
}

function main() {
  const packageInfo = getPackageInfo()
  assertValidPackageName(packageInfo.name)
  const manifest = readJson(path.join(repoRoot, packageInfo.path, 'package.json'))
  const version = assertValidVersion(manifest.version)
  const distTag = getDistTag(version)

  ensureCleanGit()

  if (!skipTests && packageInfo.testCommand)
    runConfiguredCommand(packageInfo.testCommand)
  for (const command of packageInfo.preBuildCommands ?? []) {
    if (!skipBuild)
      runConfiguredCommand(command)
  }
  if (!skipBuild && packageInfo.buildCommand)
    runConfiguredCommand(packageInfo.buildCommand)

  for (const packageName of packageInfo.waitForPackages ?? []) {
    waitForPackage(packageName)
  }

  runFile(process.execPath, ['scripts/validate-publish-manifests.mjs', '--filter', packageInfo.name, '--pack'])

  if (npmVersionExists(packageInfo.name, version)) {
    console.log(`[publish-package] ${packageInfo.name}@${version} already exists on npm. Skipping publish.`)
    verifyRegistryManifest(packageInfo, version)
    return
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-publish-package-'))
  try {
    const tarballPath = packPackage(packageInfo, tempRoot)
    const access = packageInfo.access ?? 'public'
    if (!ALLOWED_ACCESS_VALUES.has(access)) {
      throw new Error(`Unsupported npm publish access level: ${String(access)}`)
    }
    const publishArgs = ['publish', tarballPath, '--access', access, '--tag', distTag]
    if (dryRun) {
      publishArgs.push('--dry-run')
    }
    runFile('npm', publishArgs)

    if (!dryRun) {
      try {
        verifyRegistryManifest(packageInfo, version)
      }
      catch (error) {
        // npm has accepted the version by now, so whoever reads this failure
        // must not bump or republish to "fix" it.
        throw new Error(
          `${error instanceof Error ? error.message : String(error)} `
          + `npm accepted ${packageInfo.name}@${version}, so that version is taken. `
          + `If the manifest was only unreadable, re-run this job once `
          + `\`npm view ${packageInfo.name}@${version} version\` prints it: the re-run finds it on npm, `
          + `skips \`npm publish\` and repeats only this check. A re-run before then fails with `
          + `"cannot publish over the previously published versions".`,
          { cause: error },
        )
      }
    }
  }
  finally {
    fs.rmSync(tempRoot, { recursive: true, force: true })
  }
}

function invokedDirectly() {
  if (!process.argv[1])
    return false
  const self = fileURLToPath(import.meta.url)
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(self)
  }
  catch {
    return path.resolve(process.argv[1]) === self
  }
}

// Guarded so the tests can import verifyRegistryManifest without running a publish.
if (invokedDirectly()) {
  try {
    main()
  }
  catch (error) {
    console.error('[publish-package] Failed:', error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
