'use strict'

const fs = require('node:fs')
const path = require('node:path')
const process = require('node:process')

const TUFF_HELPER_DISABLE_ENV = 'TUFF_DISABLE_HELPER'
const TUFF_HELPER_PATH_ENV = 'TUFF_HELPER_PATH'

function getTuffHelperBinaryName(platform = process.platform) {
  return platform === 'win32' ? 'tuff-helper.exe' : 'tuff-helper'
}

function normalizeAsarUnpacked(candidate) {
  return candidate.replace(/app\.asar([\\/])/g, 'app.asar.unpacked$1')
}

function getTuffHelperCandidatePaths(options = {}) {
  const platform = options.platform || process.platform
  const pathMod = platform === 'win32' ? path.win32 : path.posix
  const env = options.env || process.env
  const binaryName = getTuffHelperBinaryName(platform)
  const candidates = []
  const seen = new Set()

  const pushUnique = (value) => {
    if (typeof value !== 'string')
      return
    const trimmed = value.trim()
    if (!trimmed || seen.has(trimmed))
      return
    seen.add(trimmed)
    candidates.push(trimmed)
  }

  if (typeof options.binaryPath === 'string' && options.binaryPath.trim().length > 0) {
    pushUnique(options.binaryPath)
    return candidates
  }

  if (typeof env[TUFF_HELPER_PATH_ENV] === 'string' && env[TUFF_HELPER_PATH_ENV].trim().length > 0) {
    pushUnique(env[TUFF_HELPER_PATH_ENV])
    return candidates
  }

  const resourcesPath = typeof options.resourcesPath === 'string'
    ? options.resourcesPath
    : (typeof process.resourcesPath === 'string' ? process.resourcesPath : null)

  if (resourcesPath && resourcesPath.trim().length > 0) {
    // Canonical macOS bundle placement: Tuff.app/Contents/Helpers/tuff-helper
    if (platform === 'darwin') {
      pushUnique(pathMod.join(resourcesPath, '..', 'Helpers', binaryName))
    }
    pushUnique(
      pathMod.join(
        resourcesPath,
        'node_modules',
        '@talex-touch',
        'tuff-native',
        'build',
        'Release',
        binaryName,
      ),
    )
  }

  const baseDir = typeof options.baseDir === 'string' ? options.baseDir : __dirname
  pushUnique(pathMod.join(normalizeAsarUnpacked(baseDir), 'build', 'Release', binaryName))

  return candidates
}

function probeExecutableFile(candidate, platform) {
  try {
    const stats = fs.lstatSync(candidate)
    if (!stats.isFile()) {
      return { ok: false, reason: 'helper-not-regular-file' }
    }
    if (platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK)
    }
    return { ok: true }
  }
  catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : 'helper-unavailable',
    }
  }
}

function getTuffHelperStatus(options = {}) {
  const platform = options.platform || process.platform
  const env = options.env || process.env
  const candidates = getTuffHelperCandidatePaths({ ...options, platform, env })
  const fallbackPath = candidates[candidates.length - 1] || ''

  if (env[TUFF_HELPER_DISABLE_ENV] === '1') {
    return {
      available: false,
      binaryPath: fallbackPath,
      reason: 'disabled-by-env',
    }
  }

  let lastReason = 'helper-not-found'
  for (const candidate of candidates) {
    const check = probeExecutableFile(candidate, platform)
    if (check.ok) {
      return {
        available: true,
        binaryPath: candidate,
      }
    }
    lastReason = check.reason || lastReason
  }

  return {
    available: false,
    binaryPath: candidates[0] || fallbackPath,
    reason: lastReason,
  }
}

function resolveTuffHelperBinaryPath(options = {}) {
  return getTuffHelperStatus(options).binaryPath
}

function buildTuffHelperSpawnArgs(options) {
  if (!options || typeof options.socketPath !== 'string' || !options.socketPath.trim()) {
    throw new Error('buildTuffHelperSpawnArgs requires a non-empty socketPath')
  }
  if (typeof options.dataDir !== 'string' || !options.dataDir.trim()) {
    throw new Error('buildTuffHelperSpawnArgs requires a non-empty dataDir')
  }
  const parentPid = Number.isInteger(options.parentPid) && options.parentPid > 0
    ? options.parentPid
    : process.pid

  const args = [
    'search-daemon',
    '--socket',
    options.socketPath,
    '--parent-pid',
    String(parentPid),
    '--data-dir',
    options.dataDir,
  ]

  if (
    typeof options.watchdogMs === 'number'
    && Number.isFinite(options.watchdogMs)
    && options.watchdogMs > 0
  ) {
    args.push('--watchdog-ms', String(Math.floor(options.watchdogMs)))
  }
  if (options.watchStdin === true) {
    args.push('--watch-stdin')
  }
  if (
    typeof options.maxFrameBytes === 'number'
    && Number.isFinite(options.maxFrameBytes)
    && options.maxFrameBytes > 0
  ) {
    args.push('--max-frame-bytes', String(Math.floor(options.maxFrameBytes)))
  }
  return args
}

/**
 * Strips ELECTRON_RUN_AS_NODE, NODE_OPTIONS, and all DYLD_* dynamic-linker variables so
 * the spawned helper preserves Tuff.app's single TCC identity without dyld injection risk.
 */
function buildTuffHelperSpawnEnv(baseEnv = process.env) {
  const sanitized = {}
  for (const [key, value] of Object.entries(baseEnv || {})) {
    if (value === undefined)
      continue
    if (key === 'ELECTRON_RUN_AS_NODE' || key === 'NODE_OPTIONS' || key.startsWith('DYLD_')) {
      continue
    }
    sanitized[key] = value
  }
  return sanitized
}

module.exports = {
  TUFF_HELPER_DISABLE_ENV,
  TUFF_HELPER_PATH_ENV,
  getTuffHelperBinaryName,
  getTuffHelperCandidatePaths,
  getTuffHelperStatus,
  resolveTuffHelperBinaryPath,
  buildTuffHelperSpawnArgs,
  buildTuffHelperSpawnEnv,
}
