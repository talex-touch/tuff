import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { getArgValue } from './lib/argv-utils.mjs'

export const ZERO_GIT_SHA = '0000000000000000000000000000000000000000'

function defaultCheckNpmVersion(packageName, version) {
  const result = spawnSync('npm', ['view', `${packageName}@${version}`, 'version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return result.status === 0 && Boolean(result.stdout?.trim())
}

function defaultReadGitFileAtCommit(sha, repoRelativePosixPath, cwd, log) {
  try {
    execFileSync('git', ['cat-file', '-e', `${sha}^{commit}`], {
      cwd,
      stdio: 'ignore',
    })
  }
  catch {
    log(`Previous commit ${sha} is unreachable (force-push?); treating as no previous version.`)
    return null
  }

  try {
    return execFileSync('git', ['show', `${sha}:${repoRelativePosixPath}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
  }
  catch {
    return null
  }
}

function parsePackageVersion(rawJson) {
  if (!rawJson) {
    return ''
  }
  try {
    const parsed = JSON.parse(rawJson)
    return typeof parsed?.version === 'string' ? parsed.version : ''
  }
  catch {
    return ''
  }
}

/**
 * Determine whether a workspace package needs to be built and published.
 * Covers manual dispatch (empty beforeSha), branch creation (zero SHA),
 * unreachable rewritten history, version bumps, and missing npm versions.
 */
export function evaluatePublishBump(options) {
  const {
    packageDir,
    beforeSha = '',
    cwd = process.cwd(),
    log = console.log,
    readFileSync = fs.readFileSync,
    checkNpmVersion = defaultCheckNpmVersion,
    readGitFileAtCommit = (sha, relPath) =>
      defaultReadGitFileAtCommit(sha, relPath, cwd, log),
  } = options ?? {}

  if (!packageDir || typeof packageDir !== 'string') {
    throw new Error('Missing required --package-dir option')
  }

  const resolvedPkgDir = path.resolve(cwd, packageDir)
  const pkgJsonPath = path.join(resolvedPkgDir, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8'))

  if (typeof pkg?.name !== 'string' || !pkg.name.trim()) {
    throw new Error(`Invalid or missing "name" in ${pkgJsonPath}`)
  }
  if (typeof pkg?.version !== 'string' || !pkg.version.trim()) {
    throw new Error(`Invalid or missing "version" in ${pkgJsonPath}`)
  }

  const packageName = pkg.name.trim()
  const currentVersion = pkg.version.trim()
  const npmHasVersion = Boolean(checkNpmVersion(packageName, currentVersion))
  const trimmedSha = String(beforeSha ?? '').trim()

  if (!trimmedSha) {
    const shouldPublish = !npmHasVersion
    return {
      packageName,
      currentVersion,
      previousVersion: '',
      npmHasVersion,
      shouldPublish,
      reason: shouldPublish
        ? 'missing_on_npm_manual_dispatch'
        : 'already_published_manual_dispatch',
    }
  }

  if (trimmedSha === ZERO_GIT_SHA) {
    return {
      packageName,
      currentVersion,
      previousVersion: '',
      npmHasVersion,
      shouldPublish: true,
      reason: 'initial_push',
    }
  }

  const repoRelativePosixPath = path.relative(cwd, pkgJsonPath).split(path.sep).join('/')
  const previousRaw = readGitFileAtCommit(trimmedSha, repoRelativePosixPath)
  const previousVersion = parsePackageVersion(previousRaw)
  const versionChanged = currentVersion !== previousVersion
  const shouldPublish = versionChanged || !npmHasVersion

  let reason = 'unchanged_and_published'
  if (versionChanged) {
    reason = 'version_changed'
  }
  else if (!npmHasVersion) {
    reason = 'missing_on_npm'
  }

  return {
    packageName,
    currentVersion,
    previousVersion,
    npmHasVersion,
    shouldPublish,
    reason,
  }
}

export function formatGithubOutputs(result) {
  return [
    `current_version=${result.currentVersion}`,
    `npm_has_version=${result.npmHasVersion}`,
    `previous_version=${result.previousVersion}`,
    `should_publish=${result.shouldPublish}`,
  ].join('\n')
}

function main() {
  const argv = process.argv.slice(2)
  const packageDir = getArgValue(argv, '--package-dir', '')
  const beforeSha = getArgValue(argv, '--before-sha', process.env.BEFORE_SHA ?? '')
  const githubOutputPath = getArgValue(argv, '--github-output', process.env.GITHUB_OUTPUT ?? '')

  const result = evaluatePublishBump({
    packageDir,
    beforeSha,
  })

  const outputLines = formatGithubOutputs(result)
  if (githubOutputPath) {
    fs.appendFileSync(githubOutputPath, `${outputLines}\n`, 'utf8')
  }

  console.log(
    `[${result.packageName}] current=${result.currentVersion} previous=${result.previousVersion || '(none)'} npm_has_version=${result.npmHasVersion} should_publish=${result.shouldPublish} (${result.reason})`,
  )
}

const isMain
  = Boolean(process.argv[1])
    && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url

if (isMain) {
  main()
}
