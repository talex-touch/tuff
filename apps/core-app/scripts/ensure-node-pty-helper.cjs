const fs = require('node:fs')
const path = require('node:path')

const TRANSIENT_CHMOD_CODES = new Set(['EBUSY', 'EAGAIN', 'ETXTBSY'])
const NON_FATAL_CHMOD_CODES = new Set(['EPERM', 'EACCES', 'EROFS'])
const SHARED_SLEEP_VIEW = new Int32Array(new SharedArrayBuffer(4))

function pauseSync(delayMs) {
  if (delayMs > 0) {
    Atomics.wait(SHARED_SLEEP_VIEW, 0, 0, delayMs)
  }
}

/**
 * Resolve the installed `node-pty` package root directory, or `null` if absent.
 */
function resolveNodePtyRoot(resolveFn = require.resolve) {
  try {
    const manifestPath = resolveFn('node-pty/package.json')
    return path.dirname(manifestPath)
  } catch {
    // Fallback for test doubles or custom resolvers that only map `node-pty`.
  }

  try {
    const entryPath = resolveFn('node-pty')
    return path.resolve(path.dirname(entryPath), '..')
  } catch {
    return null
  }
}

/**
 * Ordered candidate directories checked by `node-pty`'s `loadNativeModule('pty')`.
 */
function getHelperSearchDirs(nodePtyRoot, platform = process.platform, arch = process.arch) {
  return [
    { kind: 'build-release', dir: path.join(nodePtyRoot, 'build', 'Release') },
    { kind: 'build-debug', dir: path.join(nodePtyRoot, 'build', 'Debug') },
    { kind: 'prebuild', dir: path.join(nodePtyRoot, 'prebuilds', `${platform}-${arch}`) }
  ]
}

/**
 * Remove stale `build/node_gyp_bins` when no native `pty.node` build completed so
 * subsequent Node 26 `node-gyp rebuild` runs do not trip `EEXIST` (#1843).
 */
function cleanStaleNodeGypBins(nodePtyRoot, options = {}) {
  const fsImpl = options.fsImpl || fs
  const logger = options.logger || console
  const binsDir = path.join(nodePtyRoot, 'build', 'node_gyp_bins')
  if (!fsImpl.existsSync(binsDir)) {
    return false
  }

  const hasBuiltRelease = fsImpl.existsSync(path.join(nodePtyRoot, 'build', 'Release', 'pty.node'))
  const hasBuiltDebug = fsImpl.existsSync(path.join(nodePtyRoot, 'build', 'Debug', 'pty.node'))
  if (hasBuiltRelease || hasBuiltDebug) {
    return false
  }

  try {
    fsImpl.rmSync(binsDir, { recursive: true, force: true })
    return true
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.warn(`[ensure-node-pty-helper] failed to clear stale ${binsDir}: ${message}`)
    return false
  }
}

function isExecutable(filePath, fsImpl) {
  try {
    fsImpl.accessSync(filePath, fsImpl.constants.X_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Ensure `filePath` is executable (mode 0755), retrying transient file locks and
 * degrading cleanly if chmod is blocked on a read-only store/filesystem.
 */
function ensureExecutable(filePath, options = {}) {
  const fsImpl = options.fsImpl || fs
  const maxAttempts = options.maxAttempts ?? 3
  const delayMs = options.delayMs ?? 25

  if (!fsImpl.existsSync(filePath)) {
    return { path: filePath, ok: false, status: 'missing' }
  }

  try {
    const mode = fsImpl.statSync(filePath).mode & 0o777
    if ((mode & 0o111) === 0o111 && isExecutable(filePath, fsImpl)) {
      return { path: filePath, ok: true, status: 'already-executable' }
    }
  } catch {
    // Proceed to chmod attempt when stat fails unexpectedly.
  }

  let lastError = null
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      fsImpl.chmodSync(filePath, 0o755)
      if (isExecutable(filePath, fsImpl)) {
        return { path: filePath, ok: true, status: 'chmodded' }
      }
      return {
        path: filePath,
        ok: false,
        status: 'not-executable',
        error: new Error(`spawn-helper at ${filePath} is still not executable after chmod 0755`)
      }
    } catch (error) {
      lastError = error
      const code = error && typeof error === 'object' ? error.code : undefined
      if (TRANSIENT_CHMOD_CODES.has(code) && attempt < maxAttempts) {
        pauseSync(delayMs * attempt)
        continue
      }
      if (NON_FATAL_CHMOD_CODES.has(code) && isExecutable(filePath, fsImpl)) {
        return {
          path: filePath,
          ok: true,
          status: 'already-executable',
          warningCode: code
        }
      }
      break
    }
  }

  return {
    path: filePath,
    ok: false,
    status: 'chmod-failed',
    error: lastError
  }
}

/**
 * Best-effort postinstall preparation for `node-pty`'s `spawn-helper` across
 * `build/Release`, `build/Debug`, and `prebuilds/<platform>-<arch>`.
 *
 * Warns rather than throwing so platforms without prebuilds or environments hitting
 * transient Node 26 `node-gyp` build issues (#1843) do not break workspace installs.
 */
function ensureSpawnHelper(options = {}) {
  const platform = options.platform || process.platform
  const arch = options.arch || process.arch
  const nodeVersion = options.nodeVersion || process.version
  const fsImpl = options.fsImpl || fs
  const resolveFn = options.resolveFn || require.resolve
  const logger = options.logger || console

  if (platform === 'win32') {
    return { status: 'skipped-win32', prepared: [], staleBinsCleaned: false, warnings: [] }
  }

  const nodePtyRoot = resolveNodePtyRoot(resolveFn)
  if (!nodePtyRoot) {
    const warning = '[ensure-node-pty-helper] node-pty is not installed; nothing to prepare.'
    logger.warn(warning)
    return { status: 'not-installed', prepared: [], staleBinsCleaned: false, warnings: [warning] }
  }

  const staleBinsCleaned = cleanStaleNodeGypBins(nodePtyRoot, { fsImpl, logger })
  const candidates = getHelperSearchDirs(nodePtyRoot, platform, arch)
  const prepared = []
  const warnings = []
  let hasCompleteRuntime = false

  for (const candidate of candidates) {
    const helperPath = path.join(candidate.dir, 'spawn-helper')
    const bindingPath = path.join(candidate.dir, 'pty.node')
    const hasBinding = fsImpl.existsSync(bindingPath)
    const result = ensureExecutable(helperPath, {
      fsImpl,
      maxAttempts: options.maxAttempts,
      delayMs: options.delayMs
    })

    if (result.status !== 'missing') {
      prepared.push({ ...result, kind: candidate.kind, hasBinding })
      if (result.ok && hasBinding) {
        hasCompleteRuntime = true
      }
      if (!result.ok) {
        const reason =
          result.error instanceof Error
            ? result.error.message
            : String(result.error || result.status)
        const warning = `[ensure-node-pty-helper] failed to prepare ${helperPath} (${reason})`
        warnings.push(warning)
        logger.warn(warning)
      } else if (result.warningCode) {
        const warning =
          `[ensure-node-pty-helper] ${helperPath} is already executable; ` +
          `skipped chmod (${result.warningCode})`
        warnings.push(warning)
        logger.warn(warning)
      }
    } else if (hasBinding) {
      const warning =
        `[ensure-node-pty-helper] ${bindingPath} exists without a sibling spawn-helper; ` +
        `node-pty may fail to fork until rebuilt.`
      warnings.push(warning)
      logger.warn(warning)
    }
  }

  if (hasCompleteRuntime) {
    return {
      status: 'ready',
      nodePtyRoot,
      prepared,
      staleBinsCleaned,
      warnings
    }
  }

  if (prepared.some((item) => item.ok)) {
    const warning =
      `[ensure-node-pty-helper] spawn-helper is executable for ${platform}-${arch}, ` +
      'but no sibling pty.node binary was found; local AI CLI terminal may require rebuild.'
    warnings.push(warning)
    logger.warn(warning)
    return {
      status: 'helper-only',
      nodePtyRoot,
      prepared,
      staleBinsCleaned,
      warnings
    }
  }

  const checkedDirs = candidates.map((item) => item.dir).join(', ')
  const warning =
    `[ensure-node-pty-helper] no usable node-pty spawn-helper for ${platform}-${arch} ` +
    `(node ${nodeVersion}; checked: ${checkedDirs}); ` +
    'the local AI CLI terminal will be unavailable until node-pty prebuilds or native rebuild succeeds.'
  warnings.push(warning)
  logger.warn(warning)
  return {
    status: 'missing',
    nodePtyRoot,
    prepared,
    staleBinsCleaned,
    warnings
  }
}

if (require.main === module) {
  ensureSpawnHelper()
}

module.exports = {
  cleanStaleNodeGypBins,
  ensureExecutable,
  ensureSpawnHelper,
  getHelperSearchDirs,
  resolveNodePtyRoot
}
