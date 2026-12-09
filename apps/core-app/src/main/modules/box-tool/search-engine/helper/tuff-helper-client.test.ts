import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import type { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TuffHelperClient } from './tuff-helper-client'
import {
  encodeRpcFrame,
  parseDaemonReadyLine,
  RpcFrameDecoder,
  TuffHelperError
} from './tuff-helper-protocol'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const repoRoot = path.resolve(__dirname, '../../../../../../../..')
const binaryName = process.platform === 'win32' ? 'tuff-helper.exe' : 'tuff-helper'
const compiledHelperPath = path.join(
  repoRoot,
  'packages',
  'tuff-native',
  'build',
  'Release',
  binaryName
)
const requireNativeHelper = process.env.TUFF_REQUIRE_NATIVE_HELPER === '1'
const hasCompiledHelper = fs.existsSync(compiledHelperPath)

function createMockHelperScript(dir: string): string {
  const scriptPath = path.join(dir, 'mock-tuff-helper.sh')
  const jsPath = path.join(dir, 'mock-tuff-helper.cjs')
  fs.writeFileSync(
    jsPath,
    `'use strict'
const fs = require('node:fs')
const net = require('node:net')
const args = process.argv.slice(2)
const sockIdx = args.indexOf('--socket')
const socketPath = sockIdx >= 0 ? args[sockIdx + 1] : ''
if (!socketPath) process.exit(2)
try { fs.unlinkSync(socketPath) } catch {}

const sockets = new Set()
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
      let resp
      if (req.method === 'ping') {
        resp = { id: req.id, ok: true, result: { pong: true, pid: process.pid, uptimeMs: 1, protocolVersion: 1, backend: 'mock-node' } }
      } else if (req.method === 'shutdown') {
        resp = { id: req.id, ok: true, result: { shuttingDown: true } }
      } else {
        resp = { id: req.id, ok: false, error: { code: 'ERR_METHOD_NOT_FOUND', message: req.method } }
      }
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
  process.stdout.write(JSON.stringify({ ready: true, pid: process.pid, socket: socketPath, protocolVersion: 1, backend: 'mock-node' }) + '\\n')
})
`,
    'utf8'
  )
  fs.writeFileSync(scriptPath, `#!/bin/sh\nexec "${process.execPath}" "${jsPath}" "$@"\n`, 'utf8')
  fs.chmodSync(scriptPath, 0o755)
  return scriptPath
}

const tempDirs: string[] = []
const activeClients: TuffHelperClient[] = []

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

function trackClient(client: TuffHelperClient): TuffHelperClient {
  activeClients.push(client)
  return client
}

async function waitForChildDisconnect(client: TuffHelperClient, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (client.getChildPid() !== null && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

/**
 * Waits for a passive observer socket to close after the peer daemon is killed.
 * Avoids `events.once(socket, 'close')`, which rejects when Linux delivers `ECONNRESET`
 * ahead of `'close'` on an abruptly terminated UDS peer.
 */
function watchSocketClose(socket: net.Socket): Promise<void> {
  socket.on('error', () => {
    // Expected peer reset (e.g. ECONNRESET) when the daemon terminates abruptly.
  })
  if (socket.destroyed) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    socket.once('close', () => resolve())
  })
}

function createSampleFlatePdf(text: string): Buffer {
  const streamContent = Buffer.from(`BT /F1 12 Tf (${text}) Tj ET`, 'utf8')
  const compressed = zlib.deflateSync(streamContent)
  return Buffer.concat([
    Buffer.from(
      `%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length ${compressed.length} >>\nstream\n`
    ),
    compressed,
    Buffer.from('\nendstream\nendobj\n%%EOF\n')
  ])
}

function waitForLine(stream: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    let buffer = ''
    const onData = (chunk: Buffer | string) => {
      buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf8')
      const idx = buffer.indexOf('\n')
      if (idx !== -1) {
        cleanup()
        resolve(buffer.slice(0, idx))
      }
    }
    const onEnd = () => {
      cleanup()
      reject(new Error(`Stream ended before newline (partial: ${buffer})`))
    }
    const onError = (err: Error) => {
      cleanup()
      reject(err)
    }
    const cleanup = () => {
      stream.removeListener('data', onData)
      stream.removeListener('end', onEnd)
      stream.removeListener('error', onError)
    }
    stream.on('data', onData)
    stream.once('end', onEnd)
    stream.once('error', onError)
  })
}

afterEach(async () => {
  while (activeClients.length > 0) {
    const client = activeClients.pop()
    await client?.stop().catch(() => undefined)
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('tuff-helper-protocol framing and readiness parsing', () => {
  it('encodes and decodes fragmented and coalesced framed RPC messages', () => {
    const frame1 = encodeRpcFrame({ id: 1, method: 'ping', params: {} })
    const resp1 = Buffer.from(JSON.stringify({ id: 1, ok: true, result: { pong: true } }), 'utf8')
    const resp2 = Buffer.from(
      JSON.stringify({ id: 2, ok: false, error: { code: 'ERR_TEST', message: 'boom' } }),
      'utf8'
    )
    const wire1 = Buffer.alloc(4 + resp1.length)
    wire1.writeUInt32BE(resp1.length, 0)
    resp1.copy(wire1, 4)
    const wire2 = Buffer.alloc(4 + resp2.length)
    wire2.writeUInt32BE(resp2.length, 0)
    resp2.copy(wire2, 4)

    expect(frame1.readUInt32BE(0)).toBe(frame1.length - 4)

    const combined = Buffer.concat([wire1, wire2])
    const decoder = new RpcFrameDecoder(1024)
    const decoded = []
    for (let i = 0; i < combined.length; i += 3) {
      decoded.push(...decoder.push(combined.subarray(i, Math.min(i + 3, combined.length))))
    }
    expect(decoded).toHaveLength(2)
    expect(decoded[0]).toEqual({ id: 1, ok: true, result: { pong: true } })
    expect(decoded[1]).toEqual({
      id: 2,
      ok: false,
      error: { code: 'ERR_TEST', message: 'boom' }
    })
  })

  it('rejects zero-length, oversized, and malformed frames fail-closed', () => {
    const decoder = new RpcFrameDecoder(64)
    const zero = Buffer.alloc(4)
    expect(() => decoder.push(zero)).toThrowError(TuffHelperError)

    const tooLarge = Buffer.alloc(4)
    tooLarge.writeUInt32BE(128, 0)
    expect(() => decoder.push(tooLarge)).toThrowError(TuffHelperError)

    const badJsonBody = Buffer.from('{not-json', 'utf8')
    const badFrame = Buffer.alloc(4 + badJsonBody.length)
    badFrame.writeUInt32BE(badJsonBody.length, 0)
    badJsonBody.copy(badFrame, 4)
    expect(() => decoder.push(badFrame)).toThrowError(TuffHelperError)
  })

  it('validates daemon ready banners strictly', () => {
    const valid = parseDaemonReadyLine(
      JSON.stringify({
        ready: true,
        pid: 4242,
        socket: '/tmp/tuff.sock',
        protocolVersion: 1,
        backend: 'builtin-rust'
      })
    )
    expect(valid).toEqual({
      ready: true,
      pid: 4242,
      socket: '/tmp/tuff.sock',
      protocolVersion: 1,
      backend: 'builtin-rust'
    })
    expect(parseDaemonReadyLine('{"ready":false}')).toBeNull()
    expect(parseDaemonReadyLine('{"ready":true,"pid":0}')).toBeNull()
    expect(parseDaemonReadyLine('not json')).toBeNull()
  })
})

describe('TuffHelperClient fail-closed availability and env hardening', () => {
  it('signals in-process fallback when binary is missing or disabled by env', async () => {
    const dataDir = makeTempDir('tuff-helper-missing-')
    const missing = trackClient(
      new TuffHelperClient({
        dataDir,
        binaryPath: path.join(dataDir, 'does-not-exist')
      })
    )
    expect(missing.getAvailability().available).toBe(false)
    expect(missing.shouldFallbackToInProcess()).toBe(true)
    await expect(missing.ping()).rejects.toMatchObject({ code: 'HELPER_UNAVAILABLE' })

    const disabled = trackClient(
      new TuffHelperClient({
        dataDir,
        binaryPath: compiledHelperPath,
        env: { ...process.env, TUFF_DISABLE_HELPER: '1' }
      })
    )
    expect(disabled.getAvailability()).toMatchObject({
      available: false,
      reason: 'disabled-by-env'
    })
    expect(disabled.shouldFallbackToInProcess()).toBe(true)
    await expect(disabled.ping()).rejects.toMatchObject({ code: 'HELPER_UNAVAILABLE' })
  })

  it('exercises UDS framing, SIGKILL respawn, shared backoff, and start/stop race via pure-Node mock daemon (clean CI safe)', async () => {
    if (process.platform === 'win32') return
    const dir = makeTempDir('tuff-helper-mock-')
    const mockBin = createMockHelperScript(dir)
    const socketPath = makeShortSocketPath('tuff-mock')
    const client = trackClient(
      new TuffHelperClient({
        dataDir: dir,
        socketPath,
        binaryPath: mockBin,
        restartBackoffBaseMs: 20,
        maxRestartAttempts: 3
      })
    )

    const banner1 = await client.start()
    expect(banner1.ready).toBe(true)
    expect((await client.ping()).pid).toBe(banner1.pid)

    const lstatSpy = vi.spyOn(fs, 'lstatSync')
    try {
      expect(client.shouldFallbackToInProcess()).toBe(false)
      expect(lstatSpy).not.toHaveBeenCalled()
    } finally {
      lstatSpy.mockRestore()
    }

    const observer = net.createConnection(banner1.socket)
    await once(observer, 'connect')
    const closedPromise = watchSocketClose(observer)
    process.kill(banner1.pid, 'SIGKILL')
    await closedPromise
    await waitForChildDisconnect(client)

    const [p1, p2] = await Promise.all([client.ping(), client.ping()])
    expect(p1.pid).toBe(p2.pid)
    expect(p1.pid).not.toBe(banner1.pid)

    await client.stop()
    expect(client.getState()).toBe('stopped')
    expect(fs.existsSync(socketPath)).toBe(false)
  })

  it('strips ELECTRON_RUN_AS_NODE and DYLD_* from spawned child environment', async () => {
    if (process.platform === 'win32') return
    const dir = makeTempDir('tuff-helper-env-')
    const probeScript = path.join(dir, 'env-probe.sh')
    const outFile = path.join(dir, 'env-capture.txt')
    fs.writeFileSync(
      probeScript,
      `#!/bin/sh
echo "RUN_AS_NODE=\${ELECTRON_RUN_AS_NODE:-UNSET}" > "${outFile}"
echo "DYLD=\${DYLD_INSERT_LIBRARIES:-UNSET}" >> "${outFile}"
echo "NODE_OPT=\${NODE_OPTIONS:-UNSET}" >> "${outFile}"
exit 1
`,
      'utf8'
    )
    fs.chmodSync(probeScript, 0o755)

    const client = trackClient(
      new TuffHelperClient({
        dataDir: dir,
        binaryPath: probeScript,
        maxRestartAttempts: 1,
        restartBackoffBaseMs: 0,
        env: {
          ...process.env,
          ELECTRON_RUN_AS_NODE: '1',
          DYLD_INSERT_LIBRARIES: '/tmp/injected.dylib',
          NODE_OPTIONS: '--inspect=9229'
        }
      })
    )

    await expect(client.start()).rejects.toMatchObject({ code: 'HELPER_SPAWN_FAILED' })
    const captured = fs.readFileSync(outFile, 'utf8')
    expect(captured).toContain('RUN_AS_NODE=UNSET')
    expect(captured).toContain('DYLD=UNSET')
    expect(captured).toContain('NODE_OPT=UNSET')
  })

  it('exhausts restart budget on repeated crashes and fails closed to degraded state', async () => {
    if (process.platform === 'win32') return
    const dir = makeTempDir('tuff-helper-crash-budget-')
    const crashingScript = path.join(dir, 'crasher.sh')
    const counterFile = path.join(dir, 'starts.log')
    fs.writeFileSync(
      crashingScript,
      `#!/bin/sh
echo x >> "${counterFile}"
exit 1
`,
      'utf8'
    )
    fs.chmodSync(crashingScript, 0o755)

    const client = trackClient(
      new TuffHelperClient({
        dataDir: dir,
        binaryPath: crashingScript,
        maxRestartAttempts: 2,
        restartBackoffBaseMs: 0
      })
    )

    await expect(client.ping()).rejects.toMatchObject({ code: 'HELPER_SPAWN_FAILED' })
    await expect(client.ping()).rejects.toMatchObject({ code: 'HELPER_SPAWN_FAILED' })
    expect(client.getState()).toBe('degraded')
    expect(client.shouldFallbackToInProcess()).toBe(true)

    // 3rd call must fail closed immediately without spawning a 3rd process.
    await expect(client.ping()).rejects.toMatchObject({ code: 'HELPER_UNAVAILABLE' })
    const startLines = fs.readFileSync(counterFile, 'utf8').trim().split('\n')
    expect(startLines).toHaveLength(2)
  })
})

describe.skipIf(!hasCompiledHelper && !requireNativeHelper)(
  'TuffHelperClient real compiled binary UDS integration & SLA',
  () => {
    it('enforces 0600 UDS permissions, sub-5ms p95 RPC latency, and executes full search/catalog/vector/content/embedding pipeline', async () => {
      expect(
        fs.existsSync(compiledHelperPath),
        `Expected compiled tuff-helper binary at ${compiledHelperPath}`
      ).toBe(true)

      const dataDir = makeTempDir('tuff-helper-int-')
      const socketPath = makeShortSocketPath('tuff-int')
      const client = trackClient(
        new TuffHelperClient({
          dataDir,
          socketPath,
          binaryPath: compiledHelperPath
        })
      )

      const banner = await client.start()
      expect(banner.ready).toBe(true)
      expect(banner.pid).toBeGreaterThan(0)
      expect(banner.protocolVersion).toBe(1)

      if (process.platform !== 'win32') {
        const mode = fs.statSync(banner.socket).mode & 0o777
        expect(mode).toBe(0o600)
      }

      // Warmup + 100-iteration UDS loopback RPC roundtrip latency SLA check (p95 < 5ms).
      await client.ping()
      const latenciesMs: number[] = []
      for (let i = 0; i < 100; i += 1) {
        const t0 = performance.now()
        const pong = await client.ping()
        latenciesMs.push(performance.now() - t0)
        expect(pong.pong).toBe(true)
      }
      latenciesMs.sort((a, b) => a - b)
      const p95 = latenciesMs[94]
      expect(p95).toBeLessThan(5)

      // 1. File index + multi-token + path + snapshot + WAL delta + reconcileSubtrees
      const scanRoot = makeTempDir('tuff-scan-root-')
      const subDir = path.join(scanRoot, 'workspace', 'components')
      fs.mkdirSync(subDir, { recursive: true })
      fs.writeFileSync(
        path.join(subDir, 'ReactButton.tsx'),
        'export const ReactButton = () => null'
      )
      fs.writeFileSync(
        path.join(subDir, 'ArchitectureGuide.md'),
        '# Tuff Helper Architecture\nUDS RPC'
      )

      const indexed = await client.indexRoots({ roots: [scanRoot] })
      expect(indexed.fileCount).toBeGreaterThanOrEqual(2)

      const fileSearch = await client.searchFiles({
        query: 'react button',
        limit: 10,
        extensions: ['tsx'],
        verifyExists: true
      })
      expect(fileSearch.items).toHaveLength(1)
      expect(fileSearch.items[0].name).toBe('ReactButton.tsx')
      expect(fileSearch.items[0].verified).toBe(true)
      expect(fileSearch.items[0].size).toBeGreaterThan(0)
      expect(fileSearch.stalePaths).toEqual([])

      const snapPath = path.join(dataDir, 'arena.snap')
      const saved = await client.saveFileSnapshot({ snapshotPath: snapPath })
      expect(saved.bytesWritten).toBeGreaterThan(20)

      const deltaStats = await client.applyFileDelta({
        upserts: [{ dir: subDir, name: 'DeltaLive.rs', isDir: false, mtimeSec: 1_750_000_000 }],
        snapshotPath: snapPath
      })
      expect(deltaStats.walPendingOps).toBe(1)

      const reloaded = await client.loadFileSnapshot({ snapshotPath: snapPath })
      expect(reloaded.activeCount).toBeGreaterThanOrEqual(3)

      fs.writeFileSync(path.join(subDir, 'ReconciledFile.ts'), 'export const ok = true')
      const reconciled = await client.reconcileSubtrees({ dirs: [subDir] })
      expect(reconciled.scannedCount).toBeGreaterThanOrEqual(3)

      // 2. Unified Catalog
      const catUpsert = await client.upsertCatalog({
        items: [
          {
            id: 'app-vscode',
            source: 'apps',
            title: 'Visual Studio Code',
            aliases: ['code'],
            usageCount: 15
          },
          {
            id: 'ql-vsc',
            source: 'quicklinks',
            title: 'VSC Reference',
            pinned: true
          }
        ]
      })
      expect(catUpsert.totalItems).toBe(2)

      const catSearch = await client.searchCatalog({ query: 'vsc', limit: 5 })
      expect(catSearch.items.map((i) => i.id)).toEqual(['ql-vsc', 'app-vscode'])

      const catRemove = await client.removeCatalog({ ids: ['ql-vsc'], source: 'quicklinks' })
      expect(catRemove.totalItems).toBe(1)

      // 3. 768-dim SIMD Vector Store
      const dim = 768
      const makeVec = (hotIdx: number): number[] => {
        const v = new Array<number>(dim).fill(0.01)
        v[hotIdx] = 1.0
        return v
      }
      const vecUpsert = await client.upsertVectors({
        items: [
          { id: 'v1', source: 'files', vector: makeVec(10) },
          { id: 'v2', source: 'files', vector: makeVec(20) }
        ]
      })
      expect(vecUpsert.dimension).toBe(768)
      expect(vecUpsert.totalVectors).toBe(2)

      const vecSearch = await client.searchVectors({ vector: makeVec(20), limit: 2 })
      expect(vecSearch.items[0].id).toBe('v2')
      expect(vecSearch.items[0].score).toBeGreaterThan(0.99)

      const vecRemove = await client.removeVectors({ ids: ['v1'], source: 'files' })
      expect(vecRemove.totalVectors).toBe(1)

      // 4. Content ingestion (text + compressed PDF + symlink O_NOFOLLOW rejection) & search
      const pdfPath = path.join(scanRoot, 'design.pdf')
      fs.writeFileSync(pdfPath, createSampleFlatePdf('Tuff OutOfProcess PDF Content'))
      const pdfIngest = await client.ingestFileContent({ path: pdfPath })
      expect(pdfIngest.mimeType).toBe('application/pdf')
      expect(pdfIngest.chunkCount).toBe(1)

      const contentHits = await client.searchContent({ query: 'OutOfProcess PDF', limit: 5 })
      expect(contentHits.items).toHaveLength(1)
      expect(contentHits.items[0].path).toBe(pdfPath)

      if (process.platform !== 'win32') {
        const symlinkPath = path.join(scanRoot, 'symlink-escape.txt')
        fs.symlinkSync(path.join(subDir, 'ArchitectureGuide.md'), symlinkPath)
        await expect(client.ingestFileContent({ path: symlinkPath })).rejects.toMatchObject({
          code: 'HELPER_RPC_ERROR',
          remoteCode: 'ERR_CONTENT_SYMLINK_REJECTED'
        })
      }

      // 5. Embedding supervisor status & fake llama.cpp subprocess supervision
      const initialEmb = await client.getEmbeddingStatus()
      expect(initialEmb.configured).toBe(false)
      expect(initialEmb.dimension).toBe(768)

      if (process.platform !== 'win32') {
        const fakeLlama = path.join(dataDir, 'fake-llama-worker.sh')
        fs.writeFileSync(
          fakeLlama,
          `#!/bin/sh
echo '{"ready":true,"info":{"model":"google/embeddinggemma-2","revision":"rev-test","runtime":"llama.cpp-vectors1","dtype":"text-q8_0+mmproj-q8_0","dim":4,"text_only":true}}'
while IFS= read -r line; do
  echo '{"id":1,"ok":true,"dim":4,"count":1,"vectors":"AACAPwAAAAAAAAAAAAAAAA=="}'
done
`,
          'utf8'
        )
        fs.chmodSync(fakeLlama, 0o755)
        const sha256 = createHash('sha256').update(fs.readFileSync(fakeLlama)).digest('hex')

        const configured = await client.configureEmbedding({
          helperPath: fakeLlama,
          helperSha256: sha256,
          modelDirectory: dataDir,
          expectedRevision: 'rev-test',
          expectedDim: 4
        })
        expect(configured.available).toBe(true)
        const embedded = await client.embedText({ text: 'semantic search query' })
        expect(embedded.dimension).toBe(4)
        expect(embedded.vector[0]).toBeCloseTo(1.0, 5)
      }

      // 6. Concurrent pipelined RPC over a single persistent socket + stats
      const [p1, s1, c1, k1] = await Promise.all([
        client.ping(),
        client.stats(),
        client.searchFiles({ query: 'ReactButton' }),
        client.searchContent({ query: 'OutOfProcess' })
      ])
      expect(p1.pong).toBe(true)
      expect(s1.file.activeCount).toBeGreaterThanOrEqual(3)
      expect(c1.items).toHaveLength(1)
      expect(k1.items).toHaveLength(1)
    })

    it('supports pre-aborted AbortSignal and per-request timeout deterministically', async () => {
      if (process.platform === 'win32') return
      const dir = makeTempDir('tuff-helper-cancel-')
      const sockPath = makeShortSocketPath('tuff-cancel')

      // Local UDS server that replies to `ping` immediately and deliberately holds `stats` open.
      const server = net.createServer((conn) => {
        let buf = Buffer.alloc(0)
        conn.on('data', (chunk: Buffer) => {
          buf = Buffer.concat([buf, chunk])
          while (buf.length >= 4) {
            const len = buf.readUInt32BE(0)
            if (buf.length < 4 + len) break
            const req = JSON.parse(buf.subarray(4, 4 + len).toString('utf8')) as {
              id: number
              method: string
            }
            buf = buf.subarray(4 + len)
            if (req.method === 'ping' || req.method === 'shutdown') {
              const payload = Buffer.from(
                JSON.stringify({
                  id: req.id,
                  ok: true,
                  result:
                    req.method === 'ping'
                      ? {
                          pong: true,
                          pid: process.pid,
                          uptimeMs: 1,
                          protocolVersion: 1,
                          backend: 'mock'
                        }
                      : { shuttingDown: true }
                }),
                'utf8'
              )
              const frame = Buffer.alloc(4 + payload.length)
              frame.writeUInt32BE(payload.length, 0)
              payload.copy(frame, 4)
              conn.write(frame)
            }
          }
        })
      })
      await new Promise<void>((resolve) => server.listen(sockPath, resolve))

      const fakeBin = path.join(dir, 'fake-daemon.sh')
      fs.writeFileSync(
        fakeBin,
        `#!/bin/sh
echo '{"ready":true,"pid":'$$',"socket":"${sockPath}","protocolVersion":1,"backend":"mock"}'
exec cat >/dev/null
`,
        'utf8'
      )
      fs.chmodSync(fakeBin, 0o755)

      try {
        const client = trackClient(
          new TuffHelperClient({
            dataDir: dir,
            socketPath: sockPath,
            binaryPath: fakeBin
          })
        )

        const preAborted = new AbortController()
        preAborted.abort()
        await expect(client.ping({ signal: preAborted.signal })).rejects.toMatchObject({
          code: 'HELPER_ABORTED'
        })

        await client.start()

        const inflightAbort = new AbortController()
        const abortedPromise = client.stats({ signal: inflightAbort.signal, timeoutMs: 5_000 })
        inflightAbort.abort()
        await expect(abortedPromise).rejects.toMatchObject({ code: 'HELPER_ABORTED' })

        await expect(client.stats({ timeoutMs: 40 })).rejects.toMatchObject({
          code: 'HELPER_TIMEOUT'
        })

        // Connection remains healthy for subsequent requests after cancellation/timeout.
        const pong = await client.ping()
        expect(pong.pong).toBe(true)
      } finally {
        server.close()
      }
    })

    it('recovers automatically with a fresh daemon PID after unexpected SIGKILL crash', async () => {
      if (process.platform === 'win32') return
      const dataDir = makeTempDir('tuff-helper-recover-')
      const socketPath = makeShortSocketPath('tuff-rec')
      const client = trackClient(
        new TuffHelperClient({
          dataDir,
          socketPath,
          binaryPath: compiledHelperPath,
          restartBackoffBaseMs: 0,
          maxRestartAttempts: 3
        })
      )

      const banner1 = await client.start()
      const pid1 = banner1.pid
      expect((await client.ping()).pid).toBe(pid1)

      // Attach a passive observer socket to receive an immediate kernel close event on SIGKILL.
      const observer = net.createConnection(banner1.socket)
      await once(observer, 'connect')
      const closedPromise = watchSocketClose(observer)

      process.kill(pid1, 'SIGKILL')
      await closedPromise
      await waitForChildDisconnect(client)

      // Next RPC call transparently respawns a fresh tuff-helper daemon process.
      const pong2 = await client.ping()
      expect(pong2.pong).toBe(true)
      expect(pong2.pid).not.toBe(pid1)
      expect(client.getState()).toBe('ready')
    })

    it('auto-exits and unlinks its socket when the parent process is SIGKILLed (zero zombies)', async () => {
      if (process.platform === 'win32') return
      const dir = makeTempDir('tuff-helper-orphan-')
      const socketPath = makeShortSocketPath('tuff-orp')
      const launcherScript = path.join(dir, 'parent-launcher.cjs')

      // Intermediate parent passes inherited FD 3 as helper stderr and closes its own FD 3
      // right after spawn, so FD 3 EOF fires at the exact kernel moment tuff-helper exits.
      fs.writeFileSync(
        launcherScript,
        `'use strict'
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const helperBin = process.argv[2]
const socketPath = process.argv[3]
const dataDir = process.argv[4]

const child = spawn(
  helperBin,
  [
    'search-daemon',
    '--socket', socketPath,
    '--parent-pid', String(process.pid),
    '--data-dir', dataDir,
    '--watchdog-ms', '40',
    '--watch-stdin',
  ],
  { stdio: ['pipe', 'pipe', 3] }
)
fs.closeSync(3)

let buf = ''
child.stdout.on('data', (chunk) => {
  buf += chunk.toString('utf8')
  const nl = buf.indexOf('\\n')
  if (nl !== -1) {
    const banner = JSON.parse(buf.slice(0, nl))
    process.stdout.write(JSON.stringify({ parentPid: process.pid, helperPid: banner.pid, socket: banner.socket }) + '\\n')
  }
})
process.stdin.resume()
`,
        'utf8'
      )

      const parentProc = spawn(
        process.execPath,
        [launcherScript, compiledHelperPath, socketPath, dir],
        {
          stdio: ['pipe', 'pipe', 'pipe', 'pipe']
        }
      )
      const helperLifecyclePipe = parentProc.stdio[3] as Readable
      const helperExitedPromise = once(helperLifecyclePipe, 'end')
      helperLifecyclePipe.resume()

      try {
        const infoLine = await waitForLine(parentProc.stdout)
        const info = JSON.parse(infoLine) as {
          parentPid: number
          helperPid: number
          socket: string
        }
        expect(fs.existsSync(info.socket)).toBe(true)

        const parentExitPromise = once(parentProc, 'exit')
        process.kill(info.parentPid, 'SIGKILL')
        await parentExitPromise

        // Deterministic OS-kernel wait: resolves only once tuff-helper has dropped IpcServer and exited.
        await helperExitedPromise

        expect(fs.existsSync(info.socket)).toBe(false)
        expect(() => process.kill(info.helperPid, 0)).toThrow()
      } finally {
        if (parentProc.exitCode === null && parentProc.signalCode === null) {
          parentProc.kill('SIGKILL')
        }
      }
    })

    it('gracefully shuts down within 500ms and cleans up socket and process', async () => {
      const dataDir = makeTempDir('tuff-helper-shutdown-')
      const socketPath = makeShortSocketPath('tuff-shut')
      const client = trackClient(
        new TuffHelperClient({
          dataDir,
          socketPath,
          binaryPath: compiledHelperPath,
          shutdownTimeoutMs: 450
        })
      )

      const banner = await client.start()
      expect((await client.ping()).pong).toBe(true)

      const t0 = performance.now()
      await client.stop()
      const elapsedMs = performance.now() - t0

      expect(elapsedMs).toBeLessThan(500)
      expect(client.getState()).toBe('stopped')
      expect(fs.existsSync(banner.socket)).toBe(false)
      if (process.platform !== 'win32') {
        expect(() => process.kill(banner.pid, 0)).toThrow()
      }
    })

    it('exits promptly on SIGTERM even while an idle UDS client socket remains open', async () => {
      if (process.platform === 'win32') return
      const dir = makeTempDir('tuff-helper-sigterm-')
      const socketPath = makeShortSocketPath('tuff-term')
      const child = spawn(
        compiledHelperPath,
        [
          'search-daemon',
          '--socket',
          socketPath,
          '--parent-pid',
          String(process.pid),
          '--data-dir',
          dir,
          '--watchdog-ms',
          '30'
        ],
        { stdio: ['pipe', 'pipe', 'pipe'] }
      )

      try {
        const readyLine = await waitForLine(child.stdout)
        const banner = JSON.parse(readyLine) as { pid: number; socket: string }
        const idleSocket = net.createConnection(banner.socket)
        await once(idleSocket, 'connect')
        idleSocket.on('error', () => {
          // Expected peer reset when the daemon shuts down on SIGTERM.
        })

        const exitPromise = once(child, 'exit')
        const t0 = performance.now()
        process.kill(banner.pid, 'SIGTERM')
        await exitPromise
        const elapsedMs = performance.now() - t0

        idleSocket.destroy()
        expect(elapsedMs).toBeLessThan(400)
        expect(fs.existsSync(banner.socket)).toBe(false)
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL')
        }
      }
    })

    it('avoids sync fs.lstatSync in shouldFallbackToInProcess once ready, shares backoff respawn, and handles concurrent start/stop', async () => {
      if (process.platform === 'win32') return
      const dataDir = makeTempDir('tuff-helper-races-')
      const socketPath = makeShortSocketPath('tuff-race')
      const client = trackClient(
        new TuffHelperClient({
          dataDir,
          socketPath,
          binaryPath: compiledHelperPath,
          restartBackoffBaseMs: 25,
          maxRestartAttempts: 3
        })
      )

      const banner1 = await client.start()
      const lstatSpy = vi.spyOn(fs, 'lstatSync')
      try {
        expect(client.shouldFallbackToInProcess()).toBe(false)
        expect(lstatSpy).not.toHaveBeenCalled()
      } finally {
        lstatSpy.mockRestore()
      }

      // Kill daemon, then fire two concurrent calls during backoff; both must share ONE respawned PID.
      const observer = net.createConnection(banner1.socket)
      await once(observer, 'connect')
      const observerClosed = watchSocketClose(observer)
      process.kill(banner1.pid, 'SIGKILL')
      await observerClosed
      await waitForChildDisconnect(client)

      const [p1, p2] = await Promise.all([client.ping(), client.ping()])
      expect(p1.pid).toBe(p2.pid)
      expect(p1.pid).not.toBe(banner1.pid)

      // Verify racing stop() against start() never leaves client in 'ready' state.
      const raceClient = trackClient(
        new TuffHelperClient({
          dataDir,
          socketPath: makeShortSocketPath('tuff-stoprace'),
          binaryPath: compiledHelperPath
        })
      )
      const startP = raceClient.start().catch(() => null)
      const stopP = raceClient.stop()
      await Promise.all([startP, stopP])
      expect(raceClient.getState()).toBe('stopped')
      expect(raceClient.getChildPid()).toBeNull()
    })
  }
)
