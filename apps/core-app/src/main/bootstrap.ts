import fs from 'node:fs'
import * as nodeModule from 'node:module'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'

interface CompileCacheModule {
  enableCompileCache?: (cacheDir?: string) => {
    status?: number
    directory?: string
    message?: string
  }
}

/**
 * Enable Node.js / Electron V8 persistent bytecode compile cache BEFORE loading
 * the main runtime chunk (`./main-runtime.js`) and lazily imported feature tiers.
 *
 * Keeping this bootstrap entry tiny (<1 KB) and loading `./main-runtime.js` via
 * synchronous `createRequire` guarantees two invariants simultaneously:
 * 1. V8 caches compiled bytecode for the entire main runtime on warm starts.
 * 2. Synchronous pre-ready Electron hooks (`protocol.registerSchemesAsPrivileged`,
 *    `app.requestSingleInstanceLock`, Sentry pre-init) still run on tick 0 before
 *    Electron emits `ready`.
 */
function enableMainCompileCache(): void {
  if (process.env.TUFF_DISABLE_COMPILE_CACHE === '1') {
    return
  }

  const enableCompileCache = (nodeModule as unknown as CompileCacheModule).enableCompileCache
  if (typeof enableCompileCache !== 'function') {
    return
  }

  try {
    const cacheDir =
      process.env.NODE_COMPILE_CACHE || path.join(os.tmpdir(), 'tuff-v8-compile-cache')
    fs.mkdirSync(cacheDir, { recursive: true })
    enableCompileCache(cacheDir)
  } catch {
    // Compile cache is a best-effort accelerator; never block app startup.
  }
}

enableMainCompileCache()

const runtimeRequire = nodeModule.createRequire(__filename)
runtimeRequire('./main-runtime.js')
