'use strict'

const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const process = require('node:process')
const test = require('node:test')

const {
  TUFF_HELPER_DISABLE_ENV,
  TUFF_HELPER_PATH_ENV,
  getTuffHelperBinaryName,
  getTuffHelperCandidatePaths,
  getTuffHelperStatus,
  buildTuffHelperSpawnArgs,
  buildTuffHelperSpawnEnv,
} = require('./tuff-helper')

test('buildTuffHelperSpawnEnv strips ELECTRON_RUN_AS_NODE, NODE_OPTIONS, and DYLD_* variables', () => {
  const env = buildTuffHelperSpawnEnv({
    PATH: '/usr/bin',
    HOME: '/Users/test',
    ELECTRON_RUN_AS_NODE: '1',
    NODE_OPTIONS: '--inspect=9229',
    DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
    DYLD_LIBRARY_PATH: '/tmp/lib',
    CUSTOM_SAFE_FLAG: 'yes',
  })
  assert.equal(env.PATH, '/usr/bin')
  assert.equal(env.HOME, '/Users/test')
  assert.equal(env.CUSTOM_SAFE_FLAG, 'yes')
  assert.equal('ELECTRON_RUN_AS_NODE' in env, false)
  assert.equal('NODE_OPTIONS' in env, false)
  assert.equal('DYLD_INSERT_LIBRARIES' in env, false)
  assert.equal('DYLD_LIBRARY_PATH' in env, false)
})

test('getTuffHelperCandidatePaths prefers Contents/Helpers on macOS packaged resources before fallback paths', () => {
  const candidates = getTuffHelperCandidatePaths({
    platform: 'darwin',
    env: {},
    resourcesPath: '/Applications/Tuff.app/Contents/Resources',
    baseDir: '/Applications/Tuff.app/Contents/Resources/app.asar/node_modules/@talex-touch/tuff-native',
  })

  assert.equal(candidates[0], '/Applications/Tuff.app/Contents/Helpers/tuff-helper')
  assert.equal(
    candidates[1],
    '/Applications/Tuff.app/Contents/Resources/node_modules/@talex-touch/tuff-native/build/Release/tuff-helper',
  )
  assert.equal(
    candidates[2],
    '/Applications/Tuff.app/Contents/Resources/app.asar.unpacked/node_modules/@talex-touch/tuff-native/build/Release/tuff-helper',
  )
})

test('getTuffHelperStatus fails closed for disabled env, symlinks, and non-executable files', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-helper-locator-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))

  const binPath = path.join(dir, getTuffHelperBinaryName())
  fs.writeFileSync(binPath, '#!/bin/sh\nexit 0\n', 'utf8')
  fs.chmodSync(binPath, 0o644)

  if (process.platform !== 'win32') {
    const nonExec = getTuffHelperStatus({ binaryPath: binPath, env: {} })
    assert.equal(nonExec.available, false)
  }

  fs.chmodSync(binPath, 0o755)
  const valid = getTuffHelperStatus({ binaryPath: binPath, env: {} })
  assert.equal(valid.available, true)
  assert.equal(valid.binaryPath, binPath)

  const disabled = getTuffHelperStatus({
    binaryPath: binPath,
    env: { [TUFF_HELPER_DISABLE_ENV]: '1' },
  })
  assert.equal(disabled.available, false)
  assert.equal(disabled.reason, 'disabled-by-env')

  const envOverride = getTuffHelperStatus({
    env: { [TUFF_HELPER_PATH_ENV]: binPath },
  })
  assert.equal(envOverride.available, true)
  assert.equal(envOverride.binaryPath, binPath)

  if (process.platform !== 'win32') {
    const linkPath = path.join(dir, 'symlink-helper')
    fs.symlinkSync(binPath, linkPath)
    const symlinkStatus = getTuffHelperStatus({ binaryPath: linkPath, env: {} })
    assert.equal(symlinkStatus.available, false)
    assert.equal(symlinkStatus.reason, 'helper-not-regular-file')
  }
})

test('buildTuffHelperSpawnArgs emits exact search-daemon CLI flags', () => {
  const args = buildTuffHelperSpawnArgs({
    socketPath: '/tmp/tuff.sock',
    dataDir: '/tmp/tuff-data',
    parentPid: 12345,
    watchdogMs: 250,
    watchStdin: true,
    maxFrameBytes: 1024 * 1024,
  })
  assert.deepEqual(args, [
    'search-daemon',
    '--socket',
    '/tmp/tuff.sock',
    '--parent-pid',
    '12345',
    '--data-dir',
    '/tmp/tuff-data',
    '--watchdog-ms',
    '250',
    '--watch-stdin',
    '--max-frame-bytes',
    String(1024 * 1024),
  ])
})

test('compiled tuff-helper binary answers version, capabilities, and Phase-3 stub subcommands', (t) => {
  const status = getTuffHelperStatus()
  if (!status.available) {
    t.skip(`tuff-helper binary not yet built at ${status.binaryPath}`)
    return
  }

  const ver = spawnSync(status.binaryPath, ['version'], { encoding: 'utf8' })
  assert.equal(ver.status, 0)
  assert.match(ver.stdout, /^tuff-helper \d+\.\d+\.\d+/)

  const caps = spawnSync(status.binaryPath, ['capabilities'], { encoding: 'utf8' })
  assert.equal(caps.status, 0)
  const parsed = JSON.parse(caps.stdout)
  assert.equal(parsed.name, 'tuff-helper')
  assert.equal(parsed.subcommands['search-daemon'], 'ready')
  assert.equal(parsed.subcommands.ocr, 'planned')

  const stub = spawnSync(status.binaryPath, ['ocr'], { encoding: 'utf8' })
  assert.equal(stub.status, 3)
  const stubJson = JSON.parse(stub.stderr)
  assert.equal(stubJson.code, 'ERR_SUBCOMMAND_NOT_YET_CONSOLIDATED')
})
