import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ISearchProvider, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import { TuffSearchResultBuilder } from '@talex-touch/utils'
import type {
  IndexedSourceDelta,
  IndexedSourceRecord,
  IndexedSourceRecordBatch
} from '@talex-touch/utils/search'
import type { ProviderContext } from '../types'
import {
  TuffHelperError,
  type CatalogRemoveParams,
  type CatalogSearchResult,
  type CatalogUpsertParams,
  type DaemonStatsResult,
  type FileSearchResult
} from './tuff-helper-protocol'
import {
  TUFF_HELPER_SEARCH_DAEMON_ENV,
  TuffHelperRuntime,
  createDisabledTuffHelperDiagnosticsSnapshot,
  createSearchCoreHelperRuntime,
  isTuffHelperSearchDaemonEnabled,
  type TuffHelperCandidateHydrator,
  type TuffHelperClientLike
} from './tuff-helper-runtime'

const tempDirs: string[] = []
const activeRuntimes: TuffHelperRuntime[] = []

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function makeShortSocketPath(prefix: string): string {
  const dir = makeTempDir(prefix)
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\${prefix}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  }
  return path.join(dir, 'h.sock')
}

function trackRuntime(runtime: TuffHelperRuntime): TuffHelperRuntime {
  activeRuntimes.push(runtime)
  return runtime
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function waitForPidExit(pid: number, timeoutMs = 2_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (!isPidAlive(pid)) return true
    await new Promise((resolve) => setTimeout(resolve, 15))
  }
  return !isPidAlive(pid)
}

/**
 * Pure-Node mock `tuff-helper` daemon speaking the exact 4-byte BE length-prefixed JSON-RPC wire
 * protocol over Unix domain socket / Windows named pipe, implementing file + catalog + content +
 * vector + ping + stats + shutdown for deterministic end-to-end runtime tests.
 */
function createStatefulMockHelperBinary(dir: string): string {
  const scriptPath = path.join(dir, 'mock-tuff-helper-runtime.sh')
  const jsPath = path.join(dir, 'mock-tuff-helper-runtime.cjs')
  fs.writeFileSync(
    jsPath,
    `'use strict'
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const args = process.argv.slice(2)
const sockIdx = args.indexOf('--socket')
const socketPath = sockIdx >= 0 ? args[sockIdx + 1] : ''
if (!socketPath) process.exit(2)
try { fs.unlinkSync(socketPath) } catch {}

const files = new Map()
const catalog = new Map()
const sockets = new Set()
const startedAt = Date.now()

function handleRpc(req) {
  const params = req.params || {}
  switch (req.method) {
    case 'ping':
      return {
        ok: true,
        result: {
          pong: true,
          pid: process.pid,
          uptimeMs: Math.max(1, Date.now() - startedAt),
          protocolVersion: 1,
          backend: 'mock-stateful-node'
        }
      }
    case 'stats':
      return {
        ok: true,
        result: {
          pid: process.pid,
          uptimeMs: Math.max(1, Date.now() - startedAt),
          protocolVersion: 1,
          backend: 'mock-stateful-node',
          file: {
            fileCount: files.size,
            dirCount: 0,
            activeCount: files.size,
            tombstoneCount: 0,
            arenaBytes: 0,
            lastScanMs: 1,
            backend: 'mock-stateful-node',
            walPendingOps: 0,
            walBytes: 0
          },
          catalog: { totalItems: catalog.size, sources: 1 },
          vector: { totalVectors: 1, dimension: 2, slabBytes: 16 },
          content: { totalDocs: 1, totalChunks: 1, totalTerms: 2 },
          embedding: {
            available: false,
            configured: false,
            running: false,
            ready: false,
            helperPath: null,
            modelDirectory: null,
            modelKey: '',
            dimension: 0,
            textOnly: true,
            restartCount: 0,
            lastError: null
          }
        }
      }
    case 'file.applyDelta': {
      for (const entry of params.upserts || []) {
        const fullPath = path.join(entry.dir, entry.name)
        files.set(fullPath, {
          path: fullPath,
          name: entry.name,
          dir: entry.dir,
          isDir: Boolean(entry.isDir),
          mtimeMs: typeof entry.mtimeSec === 'number' ? entry.mtimeSec * 1000 : 1000
        })
      }
      for (const removed of params.removedPaths || []) {
        files.delete(removed)
      }
      return {
        ok: true,
        result: {
          fileCount: files.size,
          dirCount: 0,
          activeCount: files.size,
          tombstoneCount: 0,
          arenaBytes: 0,
          lastScanMs: 1,
          backend: 'mock-stateful-node',
          walPendingOps: 0,
          walBytes: 0
        }
      }
    }
    case 'file.search': {
      const q = String(params.query || '').toLowerCase()
      if (q === 'trigger-rpc-error') {
        return { ok: false, error: { code: 'ERR_SYNTHETIC', message: 'synthetic file error' } }
      }
      const items = []
      for (const entry of files.values()) {
        if (entry.name.toLowerCase().includes(q) || entry.path.toLowerCase().includes(q)) {
          items.push({
            path: entry.path,
            name: entry.name,
            extension: path.extname(entry.name).replace(/^\\./, '') || '',
            isDir: Boolean(entry.isDir),
            mtimeSec: Math.floor(entry.mtimeMs / 1000),
            mtimeMs: entry.mtimeMs,
            size: 128,
            score: 95,
            matchKind: 'substring',
            matchedRanges: [[0, q.length]]
          })
        }
      }
      return {
        ok: true,
        result: {
          items: items.slice(0, params.limit || 50),
          stalePaths: [],
          totalIndexed: files.size,
          bitmapRejected: 0,
          evaluatedCandidates: files.size,
          durationMs: 1
        }
      }
    }
    case 'catalog.upsert': {
      for (const item of params.items || []) {
        catalog.set(item.source + '::' + item.id, item)
      }
      return { ok: true, result: { totalItems: catalog.size, affected: (params.items || []).length } }
    }
    case 'catalog.remove': {
      let affected = 0
      const ids = params.ids || []
      const source = params.source
      for (const [key, item] of Array.from(catalog.entries())) {
        if (ids.length > 0) {
          if (ids.includes(item.id) && (!source || item.source === source)) {
            catalog.delete(key)
            affected += 1
          }
        } else if (source && item.source === source) {
          catalog.delete(key)
          affected += 1
        }
      }
      return { ok: true, result: { totalItems: catalog.size, affected } }
    }
    case 'catalog.search': {
      const q = String(params.query || '').toLowerCase()
      const sources = Array.isArray(params.sources) ? params.sources : null
      let sourceTotal = 0
      const items = []
      for (const item of catalog.values()) {
        if (sources && !sources.includes(item.source)) continue
        sourceTotal += 1
        const haystack = [item.title, item.subtitle || '', ...(item.aliases || []), ...(item.keywords || [])]
          .join(' ')
          .toLowerCase()
        if (haystack.includes(q)) {
          items.push({
            id: item.id,
            source: item.source,
            title: item.title,
            subtitle: item.subtitle,
            category: item.category,
            pinned: false,
            score: 92,
            matchKind: 'prefix',
            matchedRanges: [[0, q.length]],
            payload: item.payload
          })
        }
      }
      return {
        ok: true,
        result: {
          items: items.slice(0, params.limit || 50),
          totalIndexed: sourceTotal,
          durationMs: 1
        }
      }
    }
    case 'content.search':
      return {
        ok: true,
        result: {
          items: [
            {
              docId: 'doc-1',
              path: '/docs/readme.md',
              chunkIndex: 0,
              snippet: 'matched ' + String(params.query || ''),
              matchedTerms: [String(params.query || '')],
              score: 88
            }
          ],
          totalDocs: 1,
          totalChunks: 1,
          durationMs: 1
        }
      }
    case 'vector.search':
      return {
        ok: true,
        result: {
          items: [{ id: 'vec-1', source: 'file-provider', score: 0.97 }],
          totalScanned: 1,
          durationMs: 1
        }
      }
    case 'shutdown':
      return { ok: true, result: { shuttingDown: true } }
    default:
      return { ok: false, error: { code: 'ERR_METHOD_NOT_FOUND', message: req.method } }
  }
}

const server = net.createServer((sock) => {
  sockets.add(sock)
  sock.on('close', () => sockets.delete(sock))
  let buf = Buffer.alloc(0)
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk])
    while (buf.length >= 4) {
      const len = buf.readUInt32BE(0)
      if (buf.length < 4 + len) break
      const req = JSON.parse(buf.subarray(4, 4 + len).toString('utf8'))
      buf = buf.subarray(4 + len)
      const outcome = handleRpc(req)
      const resp = outcome.ok
        ? { id: req.id, ok: true, result: outcome.result }
        : { id: req.id, ok: false, error: outcome.error }
      const body = Buffer.from(JSON.stringify(resp), 'utf8')
      const frame = Buffer.alloc(4 + body.length)
      frame.writeUInt32BE(body.length, 0)
      body.copy(frame, 4)
      sock.write(frame)
      if (req.method === 'shutdown') {
        shutdown()
      }
    }
  })
})

function shutdown() {
  for (const s of sockets) s.destroy()
  server.close(() => {
    try { fs.unlinkSync(socketPath) } catch {}
    process.exit(0)
  })
}

process.on('SIGTERM', shutdown)
server.listen(socketPath, () => {
  if (process.platform !== 'win32') {
    try { fs.chmodSync(socketPath, 0o600) } catch {}
  }
  process.stdout.write(JSON.stringify({
    ready: true,
    pid: process.pid,
    socket: socketPath,
    protocolVersion: 1,
    backend: 'mock-stateful-node'
  }) + '\\n')
})
`,
    'utf8'
  )
  fs.writeFileSync(scriptPath, `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`, 'utf8')
  fs.chmodSync(scriptPath, 0o755)
  return scriptPath
}

function makeFileIndexStats(count = 0) {
  return {
    fileCount: count,
    dirCount: 0,
    activeCount: count,
    tombstoneCount: 0,
    arenaBytes: 0,
    lastScanMs: 1,
    backend: 'fake',
    walPendingOps: 0,
    walBytes: 0
  }
}

function makeEmptyFileSearchResult(totalIndexed = 0): FileSearchResult {
  return {
    items: [],
    stalePaths: [],
    totalIndexed,
    bitmapRejected: 0,
    evaluatedCandidates: 0,
    durationMs: 1
  }
}

function createFakeClient(overrides: Partial<TuffHelperClientLike> = {}): TuffHelperClientLike {
  const defaultStats: DaemonStatsResult = {
    pid: 4242,
    uptimeMs: 100,
    protocolVersion: 1,
    backend: 'fake',
    file: makeFileIndexStats(1),
    catalog: { totalItems: 1, sources: 1 },
    vector: { totalVectors: 0, dimension: 0, slabBytes: 0 },
    content: { totalDocs: 0, totalChunks: 0, totalTerms: 0 },
    embedding: {
      available: false,
      configured: false,
      running: false,
      ready: false,
      helperPath: null,
      modelDirectory: null,
      modelKey: '',
      dimension: 0,
      textOnly: true,
      restartCount: 0,
      lastError: null
    }
  }
  return {
    getState: () => 'ready',
    getChildPid: () => 4242,
    getSocketPath: () => '/tmp/fake.sock',
    getLastFailureReason: () => null,
    getCrashStats: () => ({
      crashesInWindow: 0,
      maxRestartAttempts: 5,
      restartWindowMs: 30_000,
      backoffUntilMs: 0,
      degraded: false
    }),
    shouldFallbackToInProcess: () => false,
    getAvailability: () => ({ available: true, binaryPath: '/fake/tuff-helper' }),
    resetBackoff: vi.fn(),
    start: vi.fn(async () => ({
      ready: true as const,
      pid: 4242,
      socket: '/tmp/fake.sock',
      protocolVersion: 1,
      backend: 'fake'
    })),
    stop: vi.fn(async () => {}),
    ping: vi.fn(async () => ({
      pong: true,
      pid: 4242,
      uptimeMs: 100,
      protocolVersion: 1,
      backend: 'fake'
    })),
    stats: vi.fn(async () => defaultStats),
    searchFiles: vi.fn(async () => makeEmptyFileSearchResult(0)),
    indexRoots: vi.fn(async () => makeFileIndexStats(0)),
    applyFileDelta: vi.fn(async () => makeFileIndexStats(1)),
    reconcileSubtrees: vi.fn(async () => ({
      stats: makeFileIndexStats(1),
      scannedCount: 1,
      mutatedCount: 1,
      newRecentFilePaths: [],
      settleCandidatePaths: []
    })),
    upsertCatalog: vi.fn(async () => ({ totalItems: 1, affected: 1 })),
    removeCatalog: vi.fn(async () => ({ totalItems: 0, affected: 1 })),
    searchCatalog: vi.fn(async () => ({ items: [], totalIndexed: 0, durationMs: 1 })),
    upsertVectors: vi.fn(async () => ({ totalVectors: 1, affected: 1, dimension: 2 })),
    removeVectors: vi.fn(async () => ({ totalVectors: 0, affected: 1, dimension: 2 })),
    searchVectors: vi.fn(async () => ({ items: [], totalScanned: 0, durationMs: 1 })),
    ingestFileContent: vi.fn(async () => ({
      docId: 'doc-1',
      path: '/a.txt',
      mimeType: 'text/plain',
      bytesRead: 10,
      charCount: 10,
      chunkCount: 1,
      truncated: false,
      embeddedChunks: 0,
      durationMs: 1
    })),
    searchContent: vi.fn(async () => ({ items: [], totalDocs: 0, totalChunks: 0, durationMs: 1 })),
    ...overrides
  }
}

class FakeSearchProvider implements ISearchProvider<ProviderContext>, TuffHelperCandidateHydrator {
  readonly id: string
  readonly name: string
  readonly type: ISearchProvider<ProviderContext>['type']
  readonly onSearch: (query: TuffQuery, signal: AbortSignal) => Promise<TuffSearchResult>
  readonly hasSearchFilters?: (rawText: string) => boolean
  readonly hydrateHelperFileCandidates?: (
    query: TuffQuery,
    candidates: FileSearchResult,
    signal: AbortSignal
  ) => Promise<TuffSearchResult | null>
  readonly hydrateHelperCatalogCandidates?: (
    query: TuffQuery,
    candidates: CatalogSearchResult,
    signal: AbortSignal
  ) => Promise<TuffSearchResult | null>
  private readonly fastReady: boolean

  constructor(
    id: string,
    type: ISearchProvider<ProviderContext>['type'],
    onSearch: (query: TuffQuery, signal: AbortSignal) => Promise<TuffSearchResult>,
    extra: Partial<TuffHelperCandidateHydrator & { fastReady?: boolean }> = {}
  ) {
    this.id = id
    this.name = id
    this.type = type
    this.onSearch = onSearch
    this.hasSearchFilters = extra.hasSearchFilters
    this.hydrateHelperFileCandidates = extra.hydrateHelperFileCandidates
    this.hydrateHelperCatalogCandidates = extra.hydrateHelperCatalogCandidates
    this.fastReady = extra.fastReady ?? true
  }

  isFastReady(): boolean {
    return this.fastReady
  }
}

function makeFakeProvider(
  id: string,
  type: ISearchProvider<ProviderContext>['type'],
  fallbackItems: string[],
  extra: Partial<TuffHelperCandidateHydrator & { fastReady?: boolean }> = {}
): {
  provider: FakeSearchProvider
  onSearchSpy: ReturnType<typeof vi.fn>
} {
  const onSearchSpy = vi.fn(async (query: TuffQuery): Promise<TuffSearchResult> => {
    return new TuffSearchResultBuilder(query)
      .setItems(
        fallbackItems.map((title) => ({
          id: `fallback:${id}:${title}`,
          kind: type === 'file' ? 'file' : 'app',
          source: { id, name: id, type },
          render: { mode: 'default', basic: { title } }
        }))
      )
      .setDuration(2)
      .build()
  })

  const provider = new FakeSearchProvider(id, type, onSearchSpy, extra)
  return { provider, onSearchSpy }
}

afterEach(async () => {
  vi.useRealTimers()
  while (activeRuntimes.length > 0) {
    const runtime = activeRuntimes.pop()
    await runtime?.stop().catch(() => undefined)
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('isTuffHelperSearchDaemonEnabled & disabled diagnostics', () => {
  it('defaults off, activates strictly on TUFF_HELPER_SEARCH_DAEMON_ENABLED=1, and honors TUFF_DISABLE_HELPER=1 kill switch', () => {
    expect(isTuffHelperSearchDaemonEnabled({})).toBe(false)
    expect(isTuffHelperSearchDaemonEnabled({ [TUFF_HELPER_SEARCH_DAEMON_ENV]: '0' })).toBe(false)
    expect(isTuffHelperSearchDaemonEnabled({ [TUFF_HELPER_SEARCH_DAEMON_ENV]: 'true' })).toBe(false)
    expect(isTuffHelperSearchDaemonEnabled({ [TUFF_HELPER_SEARCH_DAEMON_ENV]: '1' })).toBe(true)
    expect(isTuffHelperSearchDaemonEnabled({ [TUFF_HELPER_SEARCH_DAEMON_ENV]: ' 1 ' })).toBe(true)
    expect(
      isTuffHelperSearchDaemonEnabled({
        [TUFF_HELPER_SEARCH_DAEMON_ENV]: '1',
        TUFF_DISABLE_HELPER: '1'
      })
    ).toBe(false)

    expect(createDisabledTuffHelperDiagnosticsSnapshot({})).toMatchObject({
      enabled: false,
      state: 'disabled',
      availabilityReason: 'feature-flag-disabled',
      fallbackToInProcess: true
    })
    expect(createDisabledTuffHelperDiagnosticsSnapshot({ TUFF_DISABLE_HELPER: '1' })).toMatchObject(
      {
        enabled: false,
        state: 'disabled',
        availabilityReason: 'disabled-by-env',
        fallbackToInProcess: true
      }
    )
  })

  it('keeps disabled runtime strictly lazy with zero client instantiation, zero hooks, and passthrough provider arrays', async () => {
    const createClient = vi.fn(() => createFakeClient())
    const registerBeforeQuit = vi.fn(() => () => {})

    const runtime = trackRuntime(
      new TuffHelperRuntime({
        env: {},
        createClient,
        registerBeforeQuit
      })
    )

    expect(runtime.isEnabled()).toBe(false)
    expect(runtime.shouldFallbackToInProcess()).toBe(true)
    expect(runtime.getClient()).toBeNull()
    expect(await runtime.ensureReady()).toBeNull()

    const fallback = vi.fn(() => 'node-fallback')
    const outcome = await runtime.runWithFallback(
      'file.search',
      async () => 'helper-value',
      fallback
    )
    expect(outcome).toEqual({
      value: 'node-fallback',
      executor: 'fallback',
      fallbackReason: 'feature-flag-disabled'
    })
    expect(fallback).toHaveBeenCalledTimes(1)

    const { provider } = makeFakeProvider('file-provider', 'file', ['local.txt'])
    const providers = [provider]
    expect(runtime.wrapProvidersForDelegation(providers, { text: 'local' })).toBe(providers)

    expect(
      await runtime.mirrorIndexedBatch({
        sourceId: 'file-provider',
        records: [],
        done: true
      })
    ).toBe(false)
    expect(
      await runtime.mirrorIndexedDelta({
        sourceId: 'file-provider',
        action: 'delete',
        path: '/a.txt'
      })
    ).toBe(false)
    expect(await runtime.mirrorClearSource('app-provider')).toBe(false)

    const probe = await runtime.probeHealth()
    expect(probe.healthy).toBe(false)
    expect(probe.diagnostics.state).toBe('disabled')
    expect(probe.diagnostics.fallbackCount).toBe(2)
    expect(createClient).not.toHaveBeenCalled()
    expect(registerBeforeQuit).not.toHaveBeenCalled()
  })
})

describe('TuffHelperRuntime fail-closed fallback, crash budget, aborts, and bounded shutdown', () => {
  it('falls back fail-closed when binary is missing without spawning a process', async () => {
    const missingPath = path.join(makeTempDir('tuff-missing-bin-'), 'nonexistent-tuff-helper')
    const dataDir = makeTempDir('tuff-missing-data-')
    const runtime = trackRuntime(
      new TuffHelperRuntime({
        env: { [TUFF_HELPER_SEARCH_DAEMON_ENV]: '1' },
        binaryPath: missingPath,
        dataDir,
        registerBeforeQuit: () => () => {}
      })
    )

    expect(runtime.isEnabled()).toBe(true)
    expect(runtime.shouldFallbackToInProcess()).toBe(true)

    const diag = runtime.getDiagnosticsSnapshot()
    expect(diag.enabled).toBe(true)
    expect(diag.available).toBe(false)
    expect(diag.state).toBe('unavailable')
    expect(diag.fallbackToInProcess).toBe(true)
    expect(diag.availabilityReason).toMatch(/ENOENT|binary-missing/i)

    const outcome = await runtime.searchFilesWithFallback({ query: 'report' }, () =>
      makeEmptyFileSearchResult(4)
    )
    expect(outcome.executor).toBe('fallback')
    expect(outcome.value.totalIndexed).toBe(4)
    expect(outcome.fallbackReason).toMatch(/ENOENT|binary-missing/i)
  })

  it('fails closed immediately when helper crash budget is exhausted (degraded state) and surfaces crash telemetry', async () => {
    const searchFilesSpy = vi.fn()
    const fakeClient = createFakeClient({
      getState: () => 'degraded',
      getChildPid: () => null,
      getLastFailureReason: () => 'exit-code-137',
      shouldFallbackToInProcess: () => true,
      getCrashStats: () => ({
        crashesInWindow: 5,
        maxRestartAttempts: 5,
        restartWindowMs: 30_000,
        backoffUntilMs: 99_999,
        degraded: true
      }),
      searchFiles: searchFilesSpy
    })

    const runtime = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        createClient: () => fakeClient,
        registerBeforeQuit: () => () => {}
      })
    )

    const outcome = await runtime.searchFilesWithFallback({ query: 'budget' }, () =>
      makeEmptyFileSearchResult(2)
    )

    expect(searchFilesSpy).not.toHaveBeenCalled()
    expect(outcome.executor).toBe('fallback')
    expect(outcome.fallbackReason).toBe('crash-budget-exhausted:exit-code-137')

    const diag = runtime.getDiagnosticsSnapshot()
    expect(diag.state).toBe('degraded')
    expect(diag.degraded).toBe(true)
    expect(diag.crashesInWindow).toBe(5)
    expect(diag.maxRestartAttempts).toBe(5)
    expect(diag.backoffUntilMs).toBe(99_999)
    expect(diag.fallbackCount).toBe(1)
    expect(diag.lastError).toBe('exit-code-137')
  })

  it('propagates caller AbortSignal instead of masking cancellation with fallback', async () => {
    const fallbackSpy = vi.fn(() => makeEmptyFileSearchResult(1))
    const controller = new AbortController()
    const fakeClient = createFakeClient({
      searchFiles: vi.fn(async () => {
        controller.abort()
        throw new TuffHelperError('HELPER_ABORTED', 'caller aborted')
      })
    })

    const runtime = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        createClient: () => fakeClient,
        registerBeforeQuit: () => () => {}
      })
    )

    await expect(
      runtime.searchFilesWithFallback({ query: 'cancel-me' }, fallbackSpy, {
        signal: controller.signal
      })
    ).rejects.toMatchObject({ code: 'HELPER_ABORTED' })
    expect(fallbackSpy).not.toHaveBeenCalled()
  })

  it('enforces bounded shutdown timeout, disarms before-quit, and avoids client creation after stop', async () => {
    vi.useFakeTimers()
    const disarmSpy = vi.fn()
    const registerBeforeQuit = vi.fn(() => disarmSpy)
    const hangingStop = vi.fn(() => new Promise<void>(() => undefined))
    const createClient = vi.fn(() =>
      createFakeClient({
        stop: hangingStop
      })
    )

    const runtime = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        shutdownTimeoutMs: 120,
        createClient,
        registerBeforeQuit
      })
    )

    await runtime.ensureReady()
    expect(registerBeforeQuit).toHaveBeenCalledTimes(1)

    const stopPromise = runtime.stop()
    // Duplicate concurrent stop shares the same bounded shutdown promise.
    const stopPromise2 = runtime.stop()
    await vi.advanceTimersByTimeAsync(120)
    await Promise.all([stopPromise, stopPromise2])

    expect(hangingStop).toHaveBeenCalledTimes(1)
    expect(disarmSpy).toHaveBeenCalledTimes(1)
    expect(runtime.isDisposed()).toBe(true)
    expect(runtime.isEnabled()).toBe(false)
    expect(runtime.getDiagnosticsSnapshot()).toMatchObject({
      state: 'stopped',
      fallbackToInProcess: true
    })

    // Fresh runtime stopped before ever instantiating a client must stay lazy on diagnostics reads.
    const neverStartedCreate = vi.fn(() => createFakeClient())
    const neverStarted = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        createClient: neverStartedCreate,
        registerBeforeQuit: () => () => {}
      })
    )
    await neverStarted.stop()
    const afterStopDiag = neverStarted.getDiagnosticsSnapshot()
    expect(afterStopDiag.state).toBe('stopped')
    expect(afterStopDiag.fallbackToInProcess).toBe(true)
    expect(neverStartedCreate).not.toHaveBeenCalled()
  })
})

describe('TuffHelperRuntime end-to-end with stateful mock UDS helper binary', () => {
  const itUnix = process.platform === 'win32' ? it.skip : it

  itUnix(
    'lazily starts daemon, mirrors batches/deltas, delegates queries with parity fallback, probes health, and shuts down cleanly without orphans',
    async () => {
      const binDir = makeTempDir('tuff-helper-rt-bin-')
      const dataDir = makeTempDir('tuff-helper-rt-data-')
      const binaryPath = createStatefulMockHelperBinary(binDir)
      const socketPath = makeShortSocketPath('tuff-rt-')
      let beforeQuitListener: (() => void) | null = null
      const unregisterSpy = vi.fn(() => {
        beforeQuitListener = null
      })

      const runtime = trackRuntime(
        createSearchCoreHelperRuntime(path.join(dataDir, 'search-index.db'), {
          env: { [TUFF_HELPER_SEARCH_DAEMON_ENV]: '1' },
          binaryPath,
          socketPath,
          shutdownTimeoutMs: 2_000,
          registerBeforeQuit: (listener) => {
            beforeQuitListener = listener
            return unregisterSpy
          }
        })
      )

      // Lazy: before any RPC, daemon is idle and not spawned.
      const beforeDiag = runtime.getDiagnosticsSnapshot()
      expect(beforeDiag.enabled).toBe(true)
      expect(beforeDiag.available).toBe(true)
      expect(beforeDiag.state).toBe('idle')
      expect(beforeDiag.pid).toBeNull()
      expect(beforeQuitListener).toBeNull()

      // 1. Lazy startup + live health probe
      const banner = await runtime.ensureReady()
      expect(banner?.ready).toBe(true)
      const childPid = banner!.pid
      expect(isPidAlive(childPid)).toBe(true)
      expect(beforeQuitListener).toBeTypeOf('function')

      const health = await runtime.probeHealth()
      expect(health.healthy).toBe(true)
      expect(health.ping?.pong).toBe(true)
      expect(health.stats?.backend).toBe('mock-stateful-node')
      expect(health.diagnostics.pid).toBe(childPid)
      expect(health.diagnostics.lastStats?.pid).toBe(childPid)

      // 2. Parity fallback when helper file index is still cold/empty (`requireIndexed: true`)
      const coldFallback: FileSearchResult = {
        items: [
          {
            path: '/local/fallback.md',
            name: 'fallback.md',
            extension: 'md',
            isDir: false,
            mtimeSec: 1_700_000_000,
            mtimeMs: 1_700_000_000_000,
            score: 80,
            matchKind: 'substring',
            matchedRanges: [[0, 4]]
          }
        ],
        stalePaths: [],
        totalIndexed: 1,
        bitmapRejected: 0,
        evaluatedCandidates: 1,
        durationMs: 2
      }
      const coldOutcome = await runtime.searchFilesWithFallback(
        { query: 'report' },
        () => coldFallback,
        { requireIndexed: true }
      )
      expect(coldOutcome.executor).toBe('fallback')
      expect(coldOutcome.fallbackReason).toBe('helper-file-index-empty')
      expect(coldOutcome.value).toBe(coldFallback)

      // 3. Incremental batches never promote cold sources to delegation-ready;
      //    only a completed full snapshot on the current daemon generation enables delegation.
      const fileRecords: IndexedSourceRecord[] = [
        {
          sourceId: 'file-provider',
          recordId: 'file:/docs/quarterly-report.pdf',
          stableKey: '/docs/quarterly-report.pdf',
          kind: 'file',
          title: 'quarterly-report.pdf',
          path: '/docs/quarterly-report.pdf',
          mtime: 1_700_000_000_000
        }
      ]
      const fileBatch: IndexedSourceRecordBatch = {
        sourceId: 'file-provider',
        done: true,
        records: fileRecords
      }
      expect(await runtime.mirrorIndexedBatch(fileBatch)).toBe(true)
      expect(runtime.isSourceDelegationReady('file-provider')).toBe(false)

      const appRecords: IndexedSourceRecord[] = [
        {
          sourceId: 'app-provider',
          recordId: 'app:safari',
          stableKey: '/Applications/Safari.app',
          kind: 'app',
          title: 'Safari',
          subtitle: 'Web Browser',
          path: '/Applications/Safari.app',
          keywords: ['browser', 'internet']
        }
      ]
      expect(await runtime.mirrorFullSnapshot('file-provider', fileRecords)).toBe(true)
      expect(await runtime.mirrorFullSnapshot('app-provider', appRecords)).toBe(true)
      expect(runtime.isSourceDelegationReady('file-provider')).toBe(true)
      expect(runtime.isSourceDelegationReady('app-provider')).toBe(true)

      const addDelta: IndexedSourceDelta = {
        sourceId: 'file-provider',
        action: 'add',
        path: '/docs/budget-notes.md',
        record: {
          sourceId: 'file-provider',
          recordId: 'file:/docs/budget-notes.md',
          stableKey: '/docs/budget-notes.md',
          kind: 'file',
          title: 'budget-notes.md',
          path: '/docs/budget-notes.md'
        }
      }
      expect(await runtime.mirrorIndexedDelta(addDelta)).toBe(true)
      expect(runtime.isSourceDelegationReady('file-provider')).toBe(true)

      // 4. Provider delegation requires opt-in authoritative hydration, passes query.text string to
      //    hasSearchFilters, preserves prototype methods (isFastReady), and falls back on RPC error.
      const fileProv = makeFakeProvider('file-provider', 'file', ['fallback-file'], {
        hasSearchFilters: (rawText) => rawText.split(/\s+/).some((tok) => tok.startsWith('ext:')),
        hydrateHelperFileCandidates: async (query, candidates) =>
          new TuffSearchResultBuilder(query)
            .setItems(
              candidates.items.map((item) => ({
                id: `hydrated:file:${item.path}`,
                kind: 'file',
                source: { id: 'file-provider', name: 'file-provider', type: 'file' },
                render: { mode: 'default', basic: { title: item.name } },
                meta: { file: { path: item.path } }
              }))
            )
            .setDuration(candidates.durationMs)
            .build()
      })
      const appProv = makeFakeProvider('app-provider', 'application', ['FallbackApp'], {
        hydrateHelperCatalogCandidates: async (query, candidates) =>
          new TuffSearchResultBuilder(query)
            .setItems(
              candidates.items.map((item) => ({
                id: `hydrated:app:${item.id}`,
                kind: 'app',
                source: { id: 'app-provider', name: 'app-provider', type: 'application' },
                render: { mode: 'default', basic: { title: item.title } },
                meta: {
                  app: {
                    path: typeof item.payload?.path === 'string' ? item.payload.path : ''
                  }
                }
              }))
            )
            .setDuration(candidates.durationMs)
            .build()
      })
      const unhydratedAppProv = makeFakeProvider('app-provider', 'application', ['NativeOnlyApp'])
      const pluginProv = makeFakeProvider('plugin-provider', 'plugin', ['PluginResult'])

      // Providers without opt-in hydrators are NEVER wrapped.
      const unhydratedWrapped = runtime.wrapProvidersForDelegation([unhydratedAppProv.provider], {
        text: 'safari'
      })
      expect(unhydratedWrapped[0]).toBe(unhydratedAppProv.provider)

      const delegated = runtime.wrapProvidersForDelegation(
        [fileProv.provider, appProv.provider, pluginProv.provider],
        { text: 'quarterly' }
      )
      expect(delegated).not.toBe([fileProv.provider, appProv.provider, pluginProv.provider])
      // Prototype methods (e.g. isFastReady) survive Proxy wrapping intact.
      expect((delegated[0] as unknown as { isFastReady?: () => boolean }).isFastReady?.()).toBe(
        true
      )
      // Unmirrored plugin provider stays unwrapped.
      expect(delegated[2]).toBe(pluginProv.provider)

      const fileRes = await delegated[0].onSearch(
        { text: 'quarterly' },
        new AbortController().signal
      )
      expect(fileRes.items).toHaveLength(1)
      expect(fileRes.items[0].render?.basic?.title).toBe('quarterly-report.pdf')
      expect(fileRes.items[0].meta?.file?.path).toBe('/docs/quarterly-report.pdf')
      expect(fileProv.onSearchSpy).not.toHaveBeenCalled()

      const appDelegated = runtime.wrapProvidersForDelegation([appProv.provider], {
        text: 'safari'
      })
      const appRes = await appDelegated[0].onSearch(
        { text: 'safari' },
        new AbortController().signal
      )
      expect(appRes.items).toHaveLength(1)
      expect(appRes.items[0].render?.basic?.title).toBe('Safari')
      expect(appRes.items[0].meta?.app?.path).toBe('/Applications/Safari.app')
      expect(appProv.onSearchSpy).not.toHaveBeenCalled()

      // File query with search filters is NOT delegated to helper.
      const filtered = runtime.wrapProvidersForDelegation([fileProv.provider], {
        text: 'ext:pdf quarterly'
      })
      expect(filtered[0]).toBe(fileProv.provider)

      // Synthetic RPC error triggers automatic fail-closed fallback to underlying provider.
      const errorDelegated = runtime.wrapProvidersForDelegation([fileProv.provider], {
        text: 'trigger-rpc-error'
      })
      const fallbackRes = await errorDelegated[0].onSearch(
        { text: 'trigger-rpc-error' },
        new AbortController().signal
      )
      expect(fallbackRes.items[0].render?.basic?.title).toBe('fallback-file')
      expect(fileProv.onSearchSpy).toHaveBeenCalledTimes(1)

      // 5. Content & vector delegation helpers work end-to-end
      const contentOutcome = await runtime.searchContentWithFallback({ query: 'hello' }, () => ({
        items: [],
        totalDocs: 0,
        totalChunks: 0,
        durationMs: 0
      }))
      expect(contentOutcome.executor).toBe('tuff-helper')
      expect(contentOutcome.value.items[0].path).toBe('/docs/readme.md')

      const vectorOutcome = await runtime.searchVectorsWithFallback(
        { vector: [0.1, 0.2] },
        () => ({ items: [], totalScanned: 0, durationMs: 0 }),
        { requireIndexed: true }
      )
      expect(vectorOutcome.executor).toBe('tuff-helper')
      expect(vectorOutcome.value.items[0].id).toBe('vec-1')

      // 6. Clear source actually removes entries from helper and disables delegation until full snapshot.
      expect(await runtime.mirrorClearSource('app-provider')).toBe(true)
      const clearedCatalogSearch = await runtime.searchCatalogWithFallback(
        { query: 'safari', sources: ['app-provider'] },
        () => ({ items: [], totalIndexed: 0, durationMs: 0 })
      )
      expect(clearedCatalogSearch.value.totalIndexed).toBe(0)

      expect(await runtime.mirrorClearSource('file-provider')).toBe(true)
      const clearedFileSearch = await runtime.searchFilesWithFallback({ query: 'quarterly' }, () =>
        makeEmptyFileSearchResult(0)
      )
      expect(clearedFileSearch.value.totalIndexed).toBe(0)

      const diagMid = runtime.getDiagnosticsSnapshot()
      expect(diagMid.mirroredBatches).toBe(3)
      expect(diagMid.mirroredDeltas).toBe(1)
      expect(diagMid.mirroredSources).toEqual([])
      expect(diagMid.delegatedSuccesses).toBeGreaterThanOrEqual(6)
      expect(diagMid.fallbackCount).toBeGreaterThanOrEqual(2)

      // 7. Graceful shutdown via stop() terminates child cleanly with zero orphans
      await runtime.stop()
      expect(unregisterSpy).toHaveBeenCalledTimes(1)
      expect(await waitForPidExit(childPid, 2_000)).toBe(true)
      expect(runtime.getDiagnosticsSnapshot().state).toBe('stopped')
    }
  )
})

describe('TuffHelperRuntime delegation invariants, mirror queue & single-fallback guarantees', () => {
  it('invokes rejecting fallback strictly once and propagates pre-aborted signals before helper/fallback', async () => {
    const helperSpy = vi.fn(async () => 'helper')
    const rejectingFallback = vi.fn(async () => {
      throw new Error('primary-fallback-boom')
    })

    const fakeClient = createFakeClient({
      searchFiles: vi.fn(async () => {
        throw new TuffHelperError('HELPER_RPC_ERROR', 'boom')
      })
    })
    const runtime = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        createClient: () => fakeClient,
        registerBeforeQuit: () => () => {}
      })
    )

    await expect(
      runtime.runWithFallback(
        'file.search',
        () => fakeClient.searchFiles({ query: 'x' }),
        rejectingFallback
      )
    ).rejects.toThrow('primary-fallback-boom')
    expect(rejectingFallback).toHaveBeenCalledTimes(1)

    const preAborted = new AbortController()
    preAborted.abort(new Error('already-aborted'))
    const fallbackNotCalled = vi.fn(() => 'never')
    await expect(
      runtime.runWithFallback('file.search', helperSpy, fallbackNotCalled, {
        signal: preAborted.signal
      })
    ).rejects.toThrow('already-aborted')
    expect(helperSpy).not.toHaveBeenCalled()
    expect(fallbackNotCalled).not.toHaveBeenCalled()
  })

  it('invalidates delegation readiness on daemon restart, failed writes, or summary-only replacement events', async () => {
    let currentPid = 4242
    let failNextDelta = false
    const fakeClient = createFakeClient({
      getChildPid: () => currentPid,
      applyFileDelta: vi.fn(async () => {
        if (failNextDelta) {
          throw new TuffHelperError('HELPER_RPC_ERROR', 'delta-write-failed')
        }
        return makeFileIndexStats(2)
      })
    })

    const runtime = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        createClient: () => fakeClient,
        registerBeforeQuit: () => () => {}
      })
    )

    const record: IndexedSourceRecord = {
      sourceId: 'file-provider',
      recordId: 'file:/a.txt',
      stableKey: '/a.txt',
      kind: 'file',
      title: 'a.txt',
      path: '/a.txt'
    }

    // Incremental batch alone never enables delegation.
    expect(
      await runtime.mirrorIndexedBatch({ sourceId: 'file-provider', records: [record], done: true })
    ).toBe(true)
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(false)

    // Full snapshot establishes readiness on PID 4242.
    expect(await runtime.mirrorFullSnapshot('file-provider', [record])).toBe(true)
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(true)

    // Summary-only completion event (without records) invalidates readiness until next full snapshot.
    expect(await runtime.mirrorIndexedBatch(undefined, 'file-provider')).toBe(false)
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(false)
    expect(
      await runtime.mirrorIndexedBatch({ sourceId: 'file-provider', records: [record], done: true })
    ).toBe(true)
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(false)

    // Re-establish full snapshot, then simulate daemon restart (new PID).
    expect(await runtime.mirrorFullSnapshot('file-provider', [record])).toBe(true)
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(true)
    currentPid = 5353
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(false)

    // Re-establish on PID 5353, then fail a delta write -> readiness invalidated.
    expect(await runtime.mirrorFullSnapshot('file-provider', [record])).toBe(true)
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(true)
    failNextDelta = true
    expect(
      await runtime.mirrorIndexedDelta({
        sourceId: 'file-provider',
        action: 'delete',
        path: '/a.txt'
      })
    ).toBe(false)
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(false)
  })

  it('coalesces queued deltas and enforces bounded mirror queue overflow invalidation', async () => {
    const gate: { release: (() => void) | null } = { release: null }
    const releaseGate = (): void => {
      const fn = gate.release
      gate.release = null
      fn?.()
    }
    let deltaCallCount = 0
    const appliedDeltas: Array<{ upserts?: unknown[]; removedPaths?: string[] }> = []

    const fakeClient = createFakeClient({
      applyFileDelta: vi.fn(async (params) => {
        deltaCallCount += 1
        appliedDeltas.push({
          upserts: params.upserts,
          removedPaths: params.removedPaths
        })
        if (deltaCallCount === 1) {
          await new Promise<void>((resolve) => {
            gate.release = resolve
          })
        }
        return makeFileIndexStats(1)
      })
    })

    const runtime = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        maxPendingMirrorTasksPerSource: 2,
        createClient: () => fakeClient,
        registerBeforeQuit: () => () => {}
      })
    )

    // 1. Start an in-flight write, then enqueue 2 consecutive deltas -> they coalesce into 1 pending task.
    const first = runtime.mirrorIndexedDelta({
      sourceId: 'file-provider',
      action: 'add',
      path: '/first.txt',
      record: {
        sourceId: 'file-provider',
        recordId: 'file:/first.txt',
        stableKey: '/first.txt',
        kind: 'file',
        title: 'first.txt',
        path: '/first.txt'
      }
    })
    const second = runtime.mirrorIndexedDelta({
      sourceId: 'file-provider',
      action: 'add',
      path: '/coalesced.txt',
      record: {
        sourceId: 'file-provider',
        recordId: 'file:/coalesced.txt',
        stableKey: '/coalesced.txt',
        kind: 'file',
        title: 'coalesced.txt',
        path: '/coalesced.txt'
      }
    })
    const third = runtime.mirrorIndexedDelta({
      sourceId: 'file-provider',
      action: 'delete',
      path: '/coalesced.txt'
    })

    releaseGate()
    expect(await Promise.all([first, second, third])).toEqual([true, true, true])
    // Second and third coalesced into a single applyFileDelta with removedPaths=['/coalesced.txt'] and no upsert.
    expect(appliedDeltas).toHaveLength(2)
    expect(appliedDeltas[1].upserts).toBeUndefined()
    expect(appliedDeltas[1].removedPaths).toEqual(['/coalesced.txt'])

    // 2. Overflow: block in-flight batch, fill maxPendingMirrorTasksPerSource=2 with non-coalescing batches, then overflow.
    deltaCallCount = 0
    gate.release = null
    const mkBatch = (name: string): IndexedSourceRecordBatch => ({
      sourceId: 'file-provider',
      done: true,
      records: [
        {
          sourceId: 'file-provider',
          recordId: `file:/${name}`,
          stableKey: `/${name}`,
          kind: 'file',
          title: name,
          path: `/${name}`
        }
      ]
    })
    const inFlight = runtime.mirrorIndexedBatch(mkBatch('b0.txt'))
    const queued1 = runtime.mirrorIndexedBatch(mkBatch('b1.txt'))
    const queued2 = runtime.mirrorIndexedBatch(mkBatch('b2.txt'))
    const overflowed = runtime.mirrorIndexedBatch(mkBatch('b3.txt'))

    expect(await overflowed).toBe(false)
    expect(await queued1).toBe(false)
    expect(await queued2).toBe(false)
    releaseGate()
    await inFlight

    const diag = runtime.getDiagnosticsSnapshot()
    expect(diag.mirrorOverflowCount).toBe(1)
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(false)
  })

  it('invalidates readiness when direct mutation helpers fail or fall back', async () => {
    let failDirectDelta = false
    let failDirectCatalog = false
    const fakeClient = createFakeClient({
      applyFileDelta: vi.fn(async () => {
        if (failDirectDelta) {
          throw new TuffHelperError('HELPER_RPC_ERROR', 'direct-delta-failed')
        }
        return makeFileIndexStats(1)
      }),
      upsertCatalog: vi.fn(async () => {
        if (failDirectCatalog) {
          throw new TuffHelperError('HELPER_RPC_ERROR', 'direct-catalog-failed')
        }
        return { totalItems: 1, affected: 1 }
      })
    })
    const runtime = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        createClient: () => fakeClient,
        registerBeforeQuit: () => () => {}
      })
    )

    expect(
      await runtime.mirrorFullSnapshot('file-provider', [
        {
          sourceId: 'file-provider',
          recordId: 'file:/docs/a.txt',
          stableKey: '/docs/a.txt',
          kind: 'file',
          title: 'a.txt',
          path: '/docs/a.txt'
        }
      ])
    ).toBe(true)
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(true)

    failDirectDelta = true
    const fileOutcome = await runtime.applyFileDeltaWithFallback(
      { upserts: [{ dir: '/docs', name: 'b.txt', isDir: false }] },
      () => makeFileIndexStats(2)
    )
    expect(fileOutcome.executor).toBe('fallback')
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(false)

    expect(
      await runtime.mirrorFullSnapshot('app-provider', [
        {
          sourceId: 'app-provider',
          recordId: 'app:finder',
          stableKey: '/System/Library/CoreServices/Finder.app',
          kind: 'app',
          title: 'Finder',
          path: '/System/Library/CoreServices/Finder.app'
        }
      ])
    ).toBe(true)
    expect(runtime.isSourceDelegationReady('app-provider')).toBe(true)

    failDirectCatalog = true
    const catalogOutcome = await runtime.upsertCatalogWithFallback(
      {
        items: [{ id: 'app:notes', source: 'app-provider', title: 'Notes' }]
      },
      () => ({ totalItems: 2, affected: 1 })
    )
    expect(catalogOutcome.executor).toBe('fallback')
    expect(runtime.isSourceDelegationReady('app-provider')).toBe(false)
  })

  it('prevents stale entry resurrection across concurrent clears, summary replacements, and failed clear recovery', async () => {
    const helperFiles = new Set<string>()
    const helperCatalog = new Map<string, string>()
    let fileUpsertGate: { entered: () => void; wait: Promise<void> } | null = null
    let catalogUpsertGate: { entered: () => void; wait: Promise<void> } | null = null
    let failNextFileRemoval = false

    const createGate = (): {
      enteredPromise: Promise<void>
      entered: () => void
      wait: Promise<void>
      release: () => void
    } => {
      let entered = (): void => {}
      let release = (): void => {}
      const enteredPromise = new Promise<void>((resolve) => {
        entered = resolve
      })
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      return { enteredPromise, entered, wait, release }
    }

    const fakeClient = createFakeClient({
      applyFileDelta: vi.fn(async (params) => {
        if (params.removedPaths && params.removedPaths.length > 0 && failNextFileRemoval) {
          failNextFileRemoval = false
          throw new TuffHelperError('HELPER_RPC_ERROR', 'transient-clear-error')
        }
        if (params.upserts && params.upserts.length > 0 && fileUpsertGate) {
          const gate = fileUpsertGate
          fileUpsertGate = null
          gate.entered()
          await gate.wait
        }
        for (const entry of params.upserts ?? []) {
          helperFiles.add(path.join(entry.dir, entry.name))
        }
        for (const removed of params.removedPaths ?? []) {
          helperFiles.delete(removed)
        }
        return makeFileIndexStats(helperFiles.size)
      }),
      upsertCatalog: vi.fn(async (params) => {
        if (catalogUpsertGate) {
          const gate = catalogUpsertGate
          catalogUpsertGate = null
          gate.entered()
          await gate.wait
        }
        for (const item of params.items) {
          helperCatalog.set(`${item.source}:${item.id}`, item.title)
        }
        return { totalItems: helperCatalog.size, affected: params.items.length }
      }),
      removeCatalog: vi.fn(async (params) => {
        let affected = 0
        for (const key of Array.from(helperCatalog.keys())) {
          if (params.source && key.startsWith(`${params.source}:`)) {
            helperCatalog.delete(key)
            affected += 1
          }
        }
        return { totalItems: helperCatalog.size, affected }
      })
    })

    const runtime = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        createClient: () => fakeClient,
        registerBeforeQuit: () => () => {}
      })
    )

    const oldRec: IndexedSourceRecord = {
      sourceId: 'file-provider',
      recordId: 'file:/old.txt',
      stableKey: '/old.txt',
      kind: 'file',
      title: 'old.txt',
      path: '/old.txt'
    }
    const newRec: IndexedSourceRecord = {
      sourceId: 'file-provider',
      recordId: 'file:/new.txt',
      stableKey: '/new.txt',
      kind: 'file',
      title: 'new.txt',
      path: '/new.txt'
    }

    // 1. Concurrent mirrorClearSource during an in-flight mirrorFullSnapshot must leave helper empty and not ready.
    const gate1 = createGate()
    fileUpsertGate = { entered: gate1.entered, wait: gate1.wait }
    const snapPromise = runtime.mirrorFullSnapshot('file-provider', [oldRec])
    await gate1.enteredPromise
    const clearPromise = runtime.mirrorClearSource('file-provider')
    gate1.release()
    expect(await snapPromise).toBe(false)
    expect(await clearPromise).toBe(true)
    expect(Array.from(helperFiles)).toEqual([])
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(false)

    // 2. Concurrent summary-only replacement during in-flight catalog snapshot must keep source invalidated.
    const gate2 = createGate()
    catalogUpsertGate = { entered: gate2.entered, wait: gate2.wait }
    const appSnapPromise = runtime.mirrorFullSnapshot('app-provider', [
      {
        sourceId: 'app-provider',
        recordId: 'app:old',
        stableKey: '/Applications/Old.app',
        kind: 'app',
        title: 'OldApp',
        path: '/Applications/Old.app'
      }
    ])
    await gate2.enteredPromise
    expect(await runtime.mirrorIndexedBatch(undefined, 'app-provider')).toBe(false)
    gate2.release()
    expect(await appSnapPromise).toBe(false)
    expect(runtime.isSourceDelegationReady('app-provider')).toBe(false)

    // 3. Failed clear retains tracked paths so the next snapshot purges /old.txt cleanly (no resurrection).
    expect(await runtime.mirrorFullSnapshot('file-provider', [oldRec])).toBe(true)
    expect(Array.from(helperFiles)).toEqual(['/old.txt'])
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(true)

    failNextFileRemoval = true
    expect(await runtime.mirrorClearSource('file-provider')).toBe(false)
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(false)
    expect(Array.from(helperFiles)).toEqual(['/old.txt'])

    expect(await runtime.mirrorFullSnapshot('file-provider', [newRec])).toBe(true)
    expect(Array.from(helperFiles)).toEqual(['/new.txt'])
    expect(runtime.isSourceDelegationReady('file-provider')).toBe(true)
  })

  it('reserves multi-source queue slots and watermarks synchronously so blocked primary sources cannot overwrite newer secondary snapshots', async () => {
    const catalogStore = new Map<string, string>()
    const executionOrder: string[] = []
    let releaseSourceA: (() => void) | null = null
    let sourceAEntered = (): void => {}
    const sourceAEnteredPromise = new Promise<void>((resolve) => {
      sourceAEntered = resolve
    })
    let holdFirstSourceAUpsert = true

    const fakeClient = createFakeClient({
      upsertCatalog: vi.fn(async (params: CatalogUpsertParams) => {
        const sources = params.items.map((i) => i.source).join('+')
        if (holdFirstSourceAUpsert && sources === 'source-a') {
          holdFirstSourceAUpsert = false
          sourceAEntered()
          await new Promise<void>((resolve) => {
            releaseSourceA = resolve
          })
        }
        executionOrder.push(`upsert:${sources}:${params.items.map((i) => i.title).join(',')}`)
        for (const item of params.items) {
          catalogStore.set(`${item.source}:${item.id}`, item.title)
        }
        return { totalItems: catalogStore.size, affected: params.items.length }
      }),
      removeCatalog: vi.fn(async (params: CatalogRemoveParams) => {
        executionOrder.push(`clear:${params.source ?? '*'}`)
        let affected = 0
        for (const key of Array.from(catalogStore.keys())) {
          if (params.source && key.startsWith(`${params.source}:`)) {
            catalogStore.delete(key)
            affected += 1
          }
        }
        return { totalItems: catalogStore.size, affected }
      })
    })

    const runtime = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        createClient: () => fakeClient,
        registerBeforeQuit: () => () => {}
      })
    )

    // Establish initial ready snapshot for source-b.
    expect(
      await runtime.mirrorFullSnapshot('source-b', [
        {
          sourceId: 'source-b',
          recordId: 'item-1',
          stableKey: 'item-1',
          kind: 'app',
          title: 'Initial-B'
        }
      ])
    ).toBe(true)
    expect(runtime.isSourceDelegationReady('source-b')).toBe(true)
    executionOrder.length = 0

    // 1. Block source-a with an in-flight batch.
    const blockingA = runtime.mirrorIndexedBatch({
      sourceId: 'source-a',
      done: true,
      records: [
        {
          sourceId: 'source-a',
          recordId: 'a-0',
          stableKey: 'a-0',
          kind: 'app',
          title: 'Blocking-A'
        }
      ]
    })
    await sourceAEnteredPromise

    // 2. Submit multi-source A+B upsert with stale B data -> MUST reserve source-b synchronously
    //    and drop source-b delegation readiness immediately.
    const multiUpsert = runtime.upsertCatalogWithFallback(
      {
        items: [
          { id: 'a-1', source: 'source-a', title: 'Multi-A' },
          { id: 'item-1', source: 'source-b', title: 'Stale-B' }
        ]
      },
      () => ({ totalItems: 0, affected: 0 })
    )
    expect(runtime.isSourceDelegationReady('source-b')).toBe(false)

    // 3. Submit a newer full snapshot for source-b while A is still blocked -> MUST queue BEHIND
    //    the A+B upsert on source-b.
    const newerBSnapshot = runtime.mirrorFullSnapshot('source-b', [
      {
        sourceId: 'source-b',
        recordId: 'item-1',
        stableKey: 'item-1',
        kind: 'app',
        title: 'Fresh-B'
      }
    ])
    expect(runtime.isSourceDelegationReady('source-b')).toBe(false)

    // 4. Release source-a -> A+B runs first, then source-b's newer snapshot clears Stale-B and
    //    publishes Fresh-B. Final state is strictly Fresh-B and ready.
    const release = releaseSourceA as (() => void) | null
    release?.()
    expect(await blockingA).toBe(true)
    const multiOutcome = await multiUpsert
    expect(multiOutcome.executor).toBe('tuff-helper')
    expect(await newerBSnapshot).toBe(true)

    expect(catalogStore.get('source-b:item-1')).toBe('Fresh-B')
    expect(runtime.isSourceDelegationReady('source-b')).toBe(true)
    expect(executionOrder).toEqual([
      'upsert:source-a:Blocking-A',
      'upsert:source-a+source-b:Multi-A,Stale-B',
      'clear:source-b',
      'upsert:source-b:Fresh-B'
    ])
  })

  it('falls back to provider.onSearch when hydrator returns null and forwards raw query.text string to hasSearchFilters', async () => {
    const fakeClient = createFakeClient({
      searchFiles: vi.fn(
        async (): Promise<FileSearchResult> => ({
          items: [
            {
              path: '/docs/a.txt',
              name: 'a.txt',
              extension: 'txt',
              isDir: false,
              mtimeSec: 100,
              mtimeMs: 100_000,
              score: 90,
              matchKind: 'substring',
              matchedRanges: [[0, 1] as [number, number]]
            }
          ],
          stalePaths: [],
          totalIndexed: 1,
          bitmapRejected: 0,
          evaluatedCandidates: 1,
          durationMs: 1
        })
      )
    })
    const runtime = trackRuntime(
      new TuffHelperRuntime({
        enabled: true,
        createClient: () => fakeClient,
        registerBeforeQuit: () => () => {}
      })
    )

    await runtime.mirrorFullSnapshot('file-provider', [
      {
        sourceId: 'file-provider',
        recordId: 'file:/docs/a.txt',
        stableKey: '/docs/a.txt',
        kind: 'file',
        title: 'a.txt',
        path: '/docs/a.txt'
      }
    ])

    const seenFilterInputs: unknown[] = []
    const { provider, onSearchSpy } = makeFakeProvider('file-provider', 'file', ['authoritative'], {
      hasSearchFilters: (rawText) => {
        seenFilterInputs.push(rawText)
        return rawText.split(/\s+/).includes('ext:pdf')
      },
      hydrateHelperFileCandidates: async () => null
    })

    const wrapped = runtime.wrapProvidersForDelegation([provider], { text: 'hello world' })
    expect(seenFilterInputs).toEqual(['hello world'])
    expect(wrapped[0]).not.toBe(provider)
    expect((wrapped[0] as unknown as { isFastReady(): boolean }).isFastReady()).toBe(true)

    const result = await wrapped[0].onSearch({ text: 'hello world' }, new AbortController().signal)
    expect(onSearchSpy).toHaveBeenCalledTimes(1)
    expect(result.items[0].render?.basic?.title).toBe('authoritative')
  })
})
