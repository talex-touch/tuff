import fs from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const require = createRequire(import.meta.url)
const {
  cleanStaleNodeGypBins,
  ensureExecutable,
  ensureSpawnHelper,
  getHelperSearchDirs,
  resolveNodePtyRoot
} = require('./ensure-node-pty-helper.cjs') as {
  cleanStaleNodeGypBins: (
    nodePtyRoot: string,
    options?: { fsImpl?: typeof fs; logger?: Pick<Console, 'warn'> }
  ) => boolean
  ensureExecutable: (
    filePath: string,
    options?: { fsImpl?: typeof fs; maxAttempts?: number; delayMs?: number }
  ) => { path: string; ok: boolean; status: string; warningCode?: string; error?: unknown }
  ensureSpawnHelper: (options?: {
    platform?: string
    arch?: string
    nodeVersion?: string
    fsImpl?: typeof fs
    resolveFn?: (id: string) => string
    logger?: Pick<Console, 'warn'>
    maxAttempts?: number
    delayMs?: number
  }) => {
    status: string
    nodePtyRoot?: string
    prepared: Array<{
      path: string
      ok: boolean
      status: string
      kind: string
      hasBinding: boolean
    }>
    staleBinsCleaned: boolean
    warnings: string[]
  }
  getHelperSearchDirs: (
    nodePtyRoot: string,
    platform?: string,
    arch?: string
  ) => Array<{ kind: string; dir: string }>
  resolveNodePtyRoot: (resolveFn?: (id: string) => string) => string | null
}

const tempRoots: string[] = []

function makeTempRoot(): string {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'ensure-node-pty-helper-'))
  tempRoots.push(dir)
  return dir
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('ensure-node-pty-helper', () => {
  it('resolves node-pty root via package.json first and falls back to entry path', () => {
    const root = path.resolve('/tmp/fake-node-pty')
    expect(
      resolveNodePtyRoot((id) =>
        id === 'node-pty/package.json' ? path.join(root, 'package.json') : ''
      )
    ).toBe(root)

    expect(
      resolveNodePtyRoot((id) => {
        if (id === 'node-pty/package.json') throw new Error('missing package.json')
        if (id === 'node-pty') return path.join(root, 'lib', 'index.js')
        throw new Error('unexpected')
      })
    ).toBe(root)

    expect(
      resolveNodePtyRoot(() => {
        throw new Error('MODULE_NOT_FOUND')
      })
    ).toBeNull()
  })

  it('searches build/Release, build/Debug, and prebuilds in node-pty load order', () => {
    const root = path.resolve('/opt/node-pty')
    expect(getHelperSearchDirs(root, 'darwin', 'arm64')).toEqual([
      { kind: 'build-release', dir: path.join(root, 'build', 'Release') },
      { kind: 'build-debug', dir: path.join(root, 'build', 'Debug') },
      { kind: 'prebuild', dir: path.join(root, 'prebuilds', 'darwin-arm64') }
    ])
  })

  it('skips cleanly on win32 and warns best-effort when node-pty is not installed', () => {
    const logger = { warn: vi.fn() }
    expect(ensureSpawnHelper({ platform: 'win32', logger }).status).toBe('skipped-win32')
    expect(logger.warn).not.toHaveBeenCalled()

    const missing = ensureSpawnHelper({
      platform: 'darwin',
      arch: 'arm64',
      resolveFn: () => {
        throw new Error('Cannot find module')
      },
      logger
    })
    expect(missing.status).toBe('not-installed')
    expect(logger.warn).toHaveBeenCalledTimes(1)
  })

  it('chmods prebuild and build/Release spawn-helper to 0755 and verifies executability', () => {
    const root = makeTempRoot()
    const prebuildDir = path.join(root, 'prebuilds', 'darwin-arm64')
    fs.mkdirSync(prebuildDir, { recursive: true })
    const helperPath = path.join(prebuildDir, 'spawn-helper')
    fs.writeFileSync(helperPath, '#!/bin/sh\nexit 0\n', { mode: 0o644 })
    fs.writeFileSync(path.join(prebuildDir, 'pty.node'), '')

    const logger = { warn: vi.fn() }
    const result = ensureSpawnHelper({
      platform: 'darwin',
      arch: 'arm64',
      resolveFn: () => path.join(root, 'package.json'),
      logger
    })

    expect(result.status).toBe('ready')
    expect(result.prepared).toHaveLength(1)
    expect(result.prepared[0]).toMatchObject({
      path: helperPath,
      ok: true,
      status: 'chmodded',
      kind: 'prebuild',
      hasBinding: true
    })
    if (process.platform !== 'win32') {
      expect(fs.statSync(helperPath).mode & 0o777).toBe(0o755)
    }
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('normalizes world-writable 0777 spawn-helper permissions to 0755', () => {
    const root = makeTempRoot()
    const prebuildDir = path.join(root, 'prebuilds', 'darwin-arm64')
    fs.mkdirSync(prebuildDir, { recursive: true })
    const helperPath = path.join(prebuildDir, 'spawn-helper')
    fs.writeFileSync(helperPath, '#!/bin/sh\nexit 0\n', { mode: 0o777 })
    fs.chmodSync(helperPath, 0o777)
    fs.writeFileSync(path.join(prebuildDir, 'pty.node'), '')

    const logger = { warn: vi.fn() }
    const result = ensureSpawnHelper({
      platform: 'darwin',
      arch: 'arm64',
      resolveFn: () => path.join(root, 'package.json'),
      logger
    })

    expect(result.status).toBe('ready')
    expect(result.prepared[0]).toMatchObject({
      path: helperPath,
      ok: true,
      status: 'chmodded',
      kind: 'prebuild',
      hasBinding: true
    })
    if (process.platform !== 'win32') {
      expect(fs.statSync(helperPath).mode & 0o777).toBe(0o755)
    }
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it('cleans stale build/node_gyp_bins only when no compiled pty.node exists', () => {
    const root = makeTempRoot()
    const staleBins = path.join(root, 'build', 'node_gyp_bins')
    fs.mkdirSync(staleBins, { recursive: true })
    fs.writeFileSync(path.join(staleBins, 'python3'), '')

    expect(cleanStaleNodeGypBins(root)).toBe(true)
    expect(fs.existsSync(staleBins)).toBe(false)

    fs.mkdirSync(staleBins, { recursive: true })
    fs.mkdirSync(path.join(root, 'build', 'Release'), { recursive: true })
    fs.writeFileSync(path.join(root, 'build', 'Release', 'pty.node'), '')
    expect(cleanStaleNodeGypBins(root)).toBe(false)
    expect(fs.existsSync(staleBins)).toBe(true)
  })

  it('retries transient EBUSY chmod failures and handles read-only EROFS stores gracefully', () => {
    const root = makeTempRoot()
    const helperPath = path.join(root, 'spawn-helper')
    fs.writeFileSync(helperPath, '#!/bin/sh\nexit 0\n', { mode: 0o644 })

    let attempts = 0
    const retryFs = {
      ...fs,
      chmodSync(target: string, mode: number) {
        attempts += 1
        if (attempts < 2) {
          const err = new Error('busy') as NodeJS.ErrnoException
          err.code = 'EBUSY'
          throw err
        }
        fs.chmodSync(target, mode)
      }
    } as unknown as typeof fs

    const retried = ensureExecutable(helperPath, { fsImpl: retryFs, maxAttempts: 3, delayMs: 0 })
    expect(retried).toMatchObject({ ok: true, status: 'chmodded' })
    expect(attempts).toBe(2)

    const erofsFs = {
      ...fs,
      statSync() {
        return { mode: 0o100744 }
      },
      chmodSync() {
        const err = new Error('read-only') as NodeJS.ErrnoException
        err.code = 'EROFS'
        throw err
      },
      accessSync() {
        return undefined
      }
    } as unknown as typeof fs

    const readOnlyOk = ensureExecutable(helperPath, { fsImpl: erofsFs, maxAttempts: 2, delayMs: 0 })
    expect(readOnlyOk).toMatchObject({
      ok: true,
      status: 'already-executable',
      warningCode: 'EROFS'
    })
  })

  it('warns without throwing when built pty.node lacks sibling spawn-helper or no helper exists', () => {
    const root = makeTempRoot()
    const releaseDir = path.join(root, 'build', 'Release')
    fs.mkdirSync(releaseDir, { recursive: true })
    fs.writeFileSync(path.join(releaseDir, 'pty.node'), '')
    const logger = { warn: vi.fn() }

    const result = ensureSpawnHelper({
      platform: 'linux',
      arch: 'x64',
      nodeVersion: 'v26.0.0',
      resolveFn: () => path.join(root, 'package.json'),
      logger
    })

    expect(result.status).toBe('missing')
    expect(logger.warn).toHaveBeenCalledTimes(2)
    expect(logger.warn.mock.calls[0]?.[0]).toContain('without a sibling spawn-helper')
    expect(logger.warn.mock.calls[1]?.[0]).toContain('v26.0.0')
  })
})
