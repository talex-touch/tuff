import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { TuffItem, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SearchExecution, SearchRequestContext } from '../search-engine/search-session'
import {
  createOptInNativeCoreBoxShellBridge,
  generateNativeShellAuthToken,
  isNativeCoreBoxShellEnabled,
  NATIVE_COREBOX_SHELL_MAX_FRAME_BYTES,
  NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
  NativeCoreBoxShellBridge,
  projectNativeShellItem,
  type NativeShellExecuteRequest,
  type NativeShellSearchAdapter
} from './native-shell-bridge'

interface WireFrame {
  v: number
  id?: string | number | null
  type: 'res' | 'event'
  ok?: boolean
  result?: Record<string, unknown>
  error?: { code: string; message: string }
  event?: string
  payload?: Record<string, unknown>
}

class UnixRpcTestClient {
  readonly socket: net.Socket
  private readonly received: WireFrame[] = []
  private readonly waiters: Array<{
    predicate: (frame: WireFrame) => boolean
    resolve: (frame: WireFrame) => void
    reject: (error: Error) => void
    timer: NodeJS.Timeout
  }> = []
  private buffer = ''
  private closed = false
  private closeResolve!: () => void
  readonly closedPromise: Promise<void>

  private constructor(socket: net.Socket) {
    this.socket = socket
    this.closedPromise = new Promise<void>((resolve) => {
      this.closeResolve = resolve
    })
    socket.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8')
      let idx = this.buffer.indexOf('\n')
      while (idx !== -1) {
        const line = this.buffer.slice(0, idx).replace(/\r$/, '')
        this.buffer = this.buffer.slice(idx + 1)
        if (line.length > 0) {
          const parsed = JSON.parse(line) as WireFrame
          this.dispatchFrame(parsed)
        }
        idx = this.buffer.indexOf('\n')
      }
    })
    socket.on('close', () => {
      this.closed = true
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer)
        waiter.reject(new Error('Socket closed before expected frame arrived'))
      }
      this.closeResolve()
    })
  }

  static async connect(socketPath: string): Promise<UnixRpcTestClient> {
    const socket = net.createConnection({ path: socketPath })
    await new Promise<void>((resolve, reject) => {
      socket.once('connect', () => resolve())
      socket.once('error', (error) => reject(error))
    })
    return new UnixRpcTestClient(socket)
  }

  private dispatchFrame(frame: WireFrame): void {
    const waiterIdx = this.waiters.findIndex((waiter) => waiter.predicate(frame))
    if (waiterIdx !== -1) {
      const [waiter] = this.waiters.splice(waiterIdx, 1)
      clearTimeout(waiter.timer)
      waiter.resolve(frame)
      return
    }
    this.received.push(frame)
  }

  send(frame: Record<string, unknown>): void {
    this.socket.write(`${JSON.stringify(frame)}\n`)
  }

  sendRaw(data: string | Buffer): void {
    this.socket.write(data)
  }

  async nextFrame(
    predicate: (frame: WireFrame) => boolean = () => true,
    timeoutMs = 2_000
  ): Promise<WireFrame> {
    const existingIdx = this.received.findIndex(predicate)
    if (existingIdx !== -1) {
      return this.received.splice(existingIdx, 1)[0]!
    }
    if (this.closed) {
      throw new Error('Socket is already closed')
    }
    return await new Promise<WireFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.resolve === resolve)
        if (idx !== -1) this.waiters.splice(idx, 1)
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for RPC frame`))
      }, timeoutMs)
      this.waiters.push({ predicate, resolve, reject, timer })
    })
  }

  async request(
    id: string,
    method: string,
    params: Record<string, unknown> = {}
  ): Promise<WireFrame> {
    this.send({
      v: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
      id,
      type: 'req',
      method,
      params
    })
    return await this.nextFrame((frame) => frame.type === 'res' && frame.id === id)
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.socket.end()
    }
    await this.closedPromise
  }
}

function makeTestItem(overrides: {
  id: string
  title: string
  subtitle?: string
  sourceId?: string
  score?: number
  highlights?: Array<{ start: number; end: number }>
}): TuffItem {
  return {
    id: overrides.id,
    kind: 'app',
    source: {
      id: overrides.sourceId ?? 'app-provider',
      type: 'application',
      name: 'Applications'
    },
    render: {
      mode: 'default',
      basic: {
        title: overrides.title,
        subtitle: overrides.subtitle
      }
    },
    scoring: {
      final: overrides.score ?? 92.5,
      match_details: overrides.highlights
        ? {
            type: 'exact',
            query: overrides.title.slice(0, 3)
          }
        : undefined
    },
    meta: overrides.highlights
      ? {
          extension: {
            matchResult: overrides.highlights
          }
        }
      : undefined
  }
}

function makeTempSocketPath(prefix = 'tcb'): string {
  const suffix = crypto.randomBytes(4).toString('hex')
  const candidate = path.join('/tmp', `${prefix}-${process.pid}-${suffix}.sock`)
  return candidate
}

const cleanupBridges: NativeCoreBoxShellBridge[] = []
const cleanupPaths: string[] = []

afterEach(async () => {
  while (cleanupBridges.length > 0) {
    const bridge = cleanupBridges.pop()!
    await bridge.stop()
  }
  while (cleanupPaths.length > 0) {
    const target = cleanupPaths.pop()!
    await fs.rm(target, { recursive: true, force: true }).catch(() => {})
  }
})

describe('NativeCoreBoxShellBridge', () => {
  it('stays strictly opt-in and disabled by default', async () => {
    expect(isNativeCoreBoxShellEnabled({})).toBe(false)
    expect(isNativeCoreBoxShellEnabled({ TUFF_NATIVE_COREBOX_SHELL: '0' })).toBe(false)
    expect(isNativeCoreBoxShellEnabled({ TUFF_NATIVE_COREBOX_SHELL: 'true' })).toBe(false)
    expect(isNativeCoreBoxShellEnabled({ TUFF_NATIVE_COREBOX_SHELL: '1' })).toBe(true)
    expect(isNativeCoreBoxShellEnabled({ TUFF_NATIVE_COREBOX_SHELL: ' 1 ' })).toBe(true)

    const adapter: NativeShellSearchAdapter = {
      startSearch: vi.fn(),
      executeItem: vi.fn()
    }

    expect(createOptInNativeCoreBoxShellBridge({ searchAdapter: adapter, env: {} })).toBeNull()

    const socketPath = makeTempSocketPath('disabled')
    const bridge = new NativeCoreBoxShellBridge({
      searchAdapter: adapter,
      env: {},
      socketPath
    })
    cleanupBridges.push(bridge)

    const started = await bridge.start()
    expect(started).toEqual({ started: false, reason: 'disabled' })
    expect(bridge.isRunning).toBe(false)
    await expect(fs.lstat(socketPath)).rejects.toThrow()
  })

  it('enforces 0600 permissions, 256-bit random token, fail-closed path guards, and clean unlink', async () => {
    const adapter: NativeShellSearchAdapter = {
      startSearch: vi.fn(),
      executeItem: vi.fn()
    }

    // Refuse overwriting a non-socket regular file.
    const regularFile = path.join(
      os.tmpdir(),
      `tuff-cb-regular-${crypto.randomBytes(4).toString('hex')}`
    )
    await fs.writeFile(regularFile, 'do-not-clobber', 'utf8')
    cleanupPaths.push(regularFile)

    const conflictBridge = new NativeCoreBoxShellBridge({
      searchAdapter: adapter,
      enabled: true,
      socketPath: regularFile
    })
    await expect(conflictBridge.start()).rejects.toThrow(/non-socket/)
    expect(await fs.readFile(regularFile, 'utf8')).toBe('do-not-clobber')

    // Refuse socket paths longer than sun_path safety limit.
    const tooLongBridge = new NativeCoreBoxShellBridge({
      searchAdapter: adapter,
      enabled: true,
      socketPath: `/tmp/${'a'.repeat(110)}.sock`
    })
    await expect(tooLongBridge.start()).rejects.toThrow(/exceeds/)

    // Real 0600 socket bind & clean unlink.
    const socketPath = makeTempSocketPath('perm')
    const bridge = new NativeCoreBoxShellBridge({
      searchAdapter: adapter,
      enabled: true,
      socketPath
    })
    cleanupBridges.push(bridge)

    const startResult = await bridge.start()
    expect(startResult.started).toBe(true)
    if (!startResult.started) throw new Error('expected started')

    expect(startResult.socketPath).toBe(socketPath)
    expect(startResult.authToken).toMatch(/^[0-9a-f]{64}$/)
    expect(generateNativeShellAuthToken()).toMatch(/^[0-9a-f]{64}$/)

    const stat = await fs.lstat(socketPath)
    expect(stat.isSocket()).toBe(true)
    expect(stat.mode & 0o777).toBe(0o600)

    await bridge.stop()
    expect(bridge.isRunning).toBe(false)
    await expect(fs.lstat(socketPath)).rejects.toThrow()
  })

  it('runs full authenticated Unix-socket E2E: hello -> health -> search stream -> execute -> show/hide', async () => {
    const executedRequests: NativeShellExecuteRequest[] = []
    const visibilityChanges: Array<{ visible: boolean; reason?: string }> = []
    let searchSeq = 0

    const safariItem = makeTestItem({
      id: 'app:safari',
      title: 'Safari',
      subtitle: '/Applications/Safari.app',
      score: 99.1234,
      highlights: [{ start: 0, end: 3 }]
    })
    const settingsItem = makeTestItem({
      id: 'app:settings',
      title: 'System Settings',
      subtitle: '/System/Applications/System Settings.app',
      score: 75.5
    })

    const adapter: NativeShellSearchAdapter = {
      startSearch(query: TuffQuery, context: SearchRequestContext): SearchExecution {
        const sessionId = `sess-${++searchSeq}`
        let cancelled = false
        let resolveCompleted!: () => void
        const completed = new Promise<void>((resolve) => {
          resolveCompleted = resolve
        })

        const initialResult: TuffSearchResult = {
          items: [safariItem],
          query,
          duration: 2,
          sources: [],
          sessionId
        }

        const result = new Promise<TuffSearchResult>((resolve) => {
          queueMicrotask(() => {
            if (cancelled) return
            context.sink?.start?.(sessionId)
            context.sink?.snapshot?.(initialResult)
            resolve(initialResult)
            setTimeout(() => {
              if (cancelled) return
              context.sink?.update?.({ searchId: sessionId, items: [settingsItem] })
              context.sink?.complete?.({ searchId: sessionId, sources: [] })
              resolveCompleted()
            }, 15)
          })
        })

        return {
          sessionId,
          result,
          completed,
          cancel: () => {
            if (cancelled) return false
            cancelled = true
            context.sink?.complete?.({ searchId: sessionId, cancelled: true, sources: [] })
            resolveCompleted()
            return true
          }
        }
      },
      executeItem(request) {
        executedRequests.push(request)
        return { executed: true, shouldHide: true, activatedProviders: [] }
      }
    }

    const socketPath = makeTempSocketPath('e2e')
    const bridge = new NativeCoreBoxShellBridge({
      searchAdapter: adapter,
      visibilityHandler: {
        setVisible: (visible, meta) => {
          visibilityChanges.push({ visible, reason: meta.reason })
        }
      },
      enabled: true,
      socketPath
    })
    cleanupBridges.push(bridge)

    const started = await bridge.start()
    expect(started.started).toBe(true)
    if (!started.started) throw new Error('expected started')

    const client = await UnixRpcTestClient.connect(socketPath)
    const peer = await UnixRpcTestClient.connect(socketPath)

    // Authenticate both clients.
    const helloRes = await client.request('r1', 'hello', {
      token: started.authToken,
      client: 'tuff-native-corebox-shell',
      clientVersion: '0.1.0'
    })
    expect(helloRes.ok).toBe(true)
    expect(helloRes.result?.protocolVersion).toBe(NATIVE_COREBOX_SHELL_PROTOCOL_VERSION)
    expect(helloRes.result?.maxFrameBytes).toBe(NATIVE_COREBOX_SHELL_MAX_FRAME_BYTES)

    const peerHello = await peer.request('p1', 'hello', { token: started.authToken })
    expect(peerHello.ok).toBe(true)

    // Ping / health.
    const pingRes = await client.request('r2', 'ping')
    expect(pingRes.ok).toBe(true)
    expect(pingRes.result?.status).toBe('ok')
    expect(pingRes.result?.activeConnections).toBe(2)

    const healthRes = await client.request('r3', 'health')
    expect(healthRes.ok).toBe(true)
    expect(healthRes.result?.status).toBe('ok')

    // Streaming search.
    const searchRes = await client.request('r4', 'search', { query: 'saf', limit: 20 })
    expect(searchRes.ok).toBe(true)
    expect(searchRes.result?.searchId).toBe('sess-1')
    expect(searchRes.result?.cancelledPrevious).toBe(false)

    const snapshot = await client.nextFrame(
      (f) => f.type === 'event' && f.event === 'search.snapshot'
    )
    expect(snapshot.payload?.searchId).toBe('sess-1')
    expect(snapshot.payload?.query).toBe('saf')
    expect(snapshot.payload?.items).toEqual([projectNativeShellItem(safariItem)])

    const update = await client.nextFrame((f) => f.type === 'event' && f.event === 'search.update')
    expect(update.payload?.searchId).toBe('sess-1')
    expect((update.payload?.items as Array<{ id: string }>)[0]?.id).toBe('app:settings')

    const complete = await client.nextFrame(
      (f) => f.type === 'event' && f.event === 'search.complete'
    )
    expect(complete.payload?.searchId).toBe('sess-1')
    expect(complete.payload?.cancelled).toBe(false)
    expect(complete.payload?.totalCount).toBe(2)

    // Execute projected item by id.
    const execRes = await client.request('r5', 'execute', {
      itemId: 'app:safari',
      actionId: 'open',
      eventId: 'evt-1'
    })
    expect(execRes.ok).toBe(true)
    expect(execRes.result?.executed).toBe(true)
    expect(execRes.result?.shouldHide).toBe(true)
    expect(executedRequests).toHaveLength(1)
    expect(executedRequests[0]?.item.id).toBe('app:safari')
    expect(executedRequests[0]?.actionId).toBe('open')
    expect(executedRequests[0]?.eventId).toBe('evt-1')

    // Unknown item fails cleanly without disconnecting.
    const missingExec = await client.request('r6', 'execute', { itemId: 'does-not-exist' })
    expect(missingExec.ok).toBe(false)
    expect(missingExec.error?.code).toBe('ITEM_NOT_FOUND')

    // Show / hide and peer broadcast.
    const showRes = await client.request('r7', 'show', { reason: 'shortcut' })
    expect(showRes.ok).toBe(true)
    expect(showRes.result?.visible).toBe(true)
    const peerShowEvent = await peer.nextFrame(
      (f) => f.type === 'event' && f.event === 'panel.visibility'
    )
    expect(peerShowEvent.payload).toEqual({ visible: true, reason: 'shortcut' })

    const hideRes = await client.request('r8', 'hide', { reason: 'escape' })
    expect(hideRes.ok).toBe(true)
    expect(hideRes.result?.visible).toBe(false)
    const peerHideEvent = await peer.nextFrame(
      (f) => f.type === 'event' && f.event === 'panel.visibility'
    )
    expect(peerHideEvent.payload).toEqual({ visible: false, reason: 'escape' })
    expect(visibilityChanges).toEqual([
      { visible: true, reason: 'shortcut' },
      { visible: false, reason: 'escape' }
    ])

    // Host-initiated broadcast reaches authenticated clients.
    bridge.broadcastVisibility(true, 'global-shortcut')
    const hostEvent = await client.nextFrame(
      (f) => f.type === 'event' && f.event === 'panel.visibility'
    )
    expect(hostEvent.payload).toEqual({ visible: true, reason: 'global-shortcut' })

    await client.close()
    await peer.close()
  })

  it('cooperatively cancels superseded search queries and supports explicit cancel RPC', async () => {
    const cancelledIds: string[] = []
    let seq = 0

    const adapter: NativeShellSearchAdapter = {
      startSearch(query: TuffQuery, context: SearchRequestContext): SearchExecution {
        const sessionId = `q-${++seq}`
        let cancelled = false
        let timer: NodeJS.Timeout | null = null
        let resolveDone!: () => void
        const completed = new Promise<void>((resolve) => {
          resolveDone = resolve
        })

        const result = new Promise<TuffSearchResult>((resolve) => {
          const delayMs = query.text === 'slow' ? 200 : 10
          timer = setTimeout(() => {
            if (cancelled) return
            const item = makeTestItem({ id: `item:${query.text}`, title: query.text })
            const snapshotResult: TuffSearchResult = {
              items: [item],
              query,
              duration: delayMs,
              sources: [],
              sessionId
            }
            context.sink?.snapshot?.(snapshotResult)
            context.sink?.complete?.({ searchId: sessionId, sources: [] })
            resolve(snapshotResult)
            resolveDone()
          }, delayMs)
        })

        return {
          sessionId,
          result,
          completed,
          cancel: () => {
            if (cancelled) return false
            cancelled = true
            if (timer) clearTimeout(timer)
            cancelledIds.push(sessionId)
            context.sink?.complete?.({ searchId: sessionId, cancelled: true, sources: [] })
            resolveDone()
            return true
          }
        }
      },
      executeItem: vi.fn()
    }

    const socketPath = makeTempSocketPath('cancel')
    const bridge = new NativeCoreBoxShellBridge({
      searchAdapter: adapter,
      enabled: true,
      socketPath
    })
    cleanupBridges.push(bridge)

    const started = await bridge.start()
    if (!started.started) throw new Error('expected started')

    const client = await UnixRpcTestClient.connect(socketPath)
    await client.request('h1', 'hello', { token: started.authToken })

    // Start slow search #1, then immediately supersede with fast search #2.
    const slowRes = await client.request('s1', 'search', { query: 'slow' })
    expect(slowRes.ok).toBe(true)
    expect(slowRes.result?.searchId).toBe('q-1')

    const fastRes = await client.request('s2', 'search', { query: 'fast' })
    expect(fastRes.ok).toBe(true)
    expect(fastRes.result?.searchId).toBe('q-2')
    expect(fastRes.result?.cancelledPrevious).toBe(true)
    expect(cancelledIds).toEqual(['q-1'])

    const fastSnap = await client.nextFrame(
      (f) => f.type === 'event' && f.event === 'search.snapshot' && f.payload?.searchId === 'q-2'
    )
    expect((fastSnap.payload?.items as Array<{ id: string }>)[0]?.id).toBe('item:fast')

    const fastDone = await client.nextFrame(
      (f) => f.type === 'event' && f.event === 'search.complete' && f.payload?.searchId === 'q-2'
    )
    expect(fastDone.payload?.cancelled).toBe(false)

    // Explicit cancel RPC on another slow search.
    const slow2 = await client.request('s3', 'search', { query: 'slow' })
    expect(slow2.result?.searchId).toBe('q-3')

    const cancelRes = await client.request('c1', 'cancel', { searchId: 'q-3' })
    expect(cancelRes.ok).toBe(true)
    expect(cancelRes.result?.cancelled).toBe(true)
    expect(cancelledIds).toEqual(['q-1', 'q-3'])

    const cancelledEvent = await client.nextFrame(
      (f) => f.type === 'event' && f.event === 'search.complete' && f.payload?.searchId === 'q-3'
    )
    expect(cancelledEvent.payload?.cancelled).toBe(true)

    await client.close()
  })

  it('fails closed on unauthorized commands, wrong tokens, auth timeout, and oversized frames', async () => {
    const adapter: NativeShellSearchAdapter = {
      startSearch: vi.fn(),
      executeItem: vi.fn()
    }

    const socketPath = makeTempSocketPath('sec')
    const bridge = new NativeCoreBoxShellBridge({
      searchAdapter: adapter,
      enabled: true,
      socketPath,
      authTimeoutMs: 120
    })
    cleanupBridges.push(bridge)

    const started = await bridge.start()
    if (!started.started) throw new Error('expected started')

    // 1. Command before hello -> UNAUTHORIZED + disconnect.
    const unauth = await UnixRpcTestClient.connect(socketPath)
    const unauthRes = await unauth.request('u1', 'search', { query: 'secret' })
    expect(unauthRes.ok).toBe(false)
    expect(unauthRes.error?.code).toBe('UNAUTHORIZED')
    await unauth.closedPromise
    expect(adapter.startSearch).not.toHaveBeenCalled()

    // 2. Wrong token -> UNAUTHORIZED + disconnect.
    const badToken = await UnixRpcTestClient.connect(socketPath)
    const badRes = await badToken.request('b1', 'hello', { token: '0'.repeat(64) })
    expect(badRes.ok).toBe(false)
    expect(badRes.error?.code).toBe('UNAUTHORIZED')
    await badToken.closedPromise

    // 3. Unsupported protocol version -> UNSUPPORTED_VERSION + disconnect.
    const badVersion = await UnixRpcTestClient.connect(socketPath)
    badVersion.send({
      v: 99,
      id: 'v1',
      type: 'req',
      method: 'hello',
      params: { token: started.authToken }
    })
    const badVerRes = await badVersion.nextFrame()
    expect(badVerRes.ok).toBe(false)
    expect(badVerRes.error?.code).toBe('UNSUPPORTED_VERSION')
    await badVersion.closedPromise

    // 4. Auth timeout -> AUTH_TIMEOUT + disconnect.
    const idleClient = await UnixRpcTestClient.connect(socketPath)
    const timeoutRes = await idleClient.nextFrame()
    expect(timeoutRes.ok).toBe(false)
    expect(timeoutRes.error?.code).toBe('AUTH_TIMEOUT')
    await idleClient.closedPromise

    // 5. Oversized frame (> 256 KiB) -> FRAME_TOO_LARGE + immediate disconnect.
    const oversizedClient = await UnixRpcTestClient.connect(socketPath)
    await oversizedClient.request('ok1', 'hello', { token: started.authToken })
    const hugePayload = JSON.stringify({
      v: 1,
      id: 'big1',
      type: 'req',
      method: 'search',
      params: { query: 'x'.repeat(NATIVE_COREBOX_SHELL_MAX_FRAME_BYTES + 1024) }
    })
    oversizedClient.sendRaw(`${hugePayload}\n`)
    const tooLargeRes = await oversizedClient.nextFrame()
    expect(tooLargeRes.ok).toBe(false)
    expect(tooLargeRes.error?.code).toBe('FRAME_TOO_LARGE')
    await oversizedClient.closedPromise
  })

  it('bounds outbound snapshot frames to maxFrameBytes without crashing or dropping synchronous cache hits', async () => {
    const manyItems = Array.from({ length: 80 }, (_, idx) =>
      makeTestItem({
        id: `item-${idx}`,
        title: `Result ${idx} ${'A'.repeat(120)}`,
        subtitle: `/Users/demo/Projects/workspace-${idx}/${'segment/'.repeat(12)}file.ts`
      })
    )

    const adapter: NativeShellSearchAdapter = {
      startSearch(query: TuffQuery, context: SearchRequestContext): SearchExecution {
        const sessionId = 'sync-cache-1'
        const snapshotResult: TuffSearchResult = {
          items: manyItems,
          query,
          duration: 0,
          sources: [],
          sessionId
        }
        // Emit synchronously before returning SearchExecution to verify zero dropped snapshots!
        context.sink?.start?.(sessionId)
        context.sink?.snapshot?.(snapshotResult)
        context.sink?.complete?.({ searchId: sessionId, sources: [] })
        return {
          sessionId,
          result: Promise.resolve(snapshotResult),
          completed: Promise.resolve(),
          cancel: () => false
        }
      },
      executeItem: vi.fn()
    }

    const socketPath = makeTempSocketPath('bound')
    const maxFrameBytes = 4096
    const bridge = new NativeCoreBoxShellBridge({
      searchAdapter: adapter,
      enabled: true,
      socketPath,
      maxFrameBytes
    })
    cleanupBridges.push(bridge)

    const started = await bridge.start()
    if (!started.started) throw new Error('expected started')

    const client = await UnixRpcTestClient.connect(socketPath)
    await client.request('h1', 'hello', { token: started.authToken })

    const res = await client.request('s1', 'search', { query: 'res', limit: 80 })
    expect(res.ok).toBe(true)

    const snapshot = await client.nextFrame(
      (f) => f.type === 'event' && f.event === 'search.snapshot'
    )
    const serializedBytes = Buffer.byteLength(`${JSON.stringify(snapshot)}\n`, 'utf8')
    expect(serializedBytes).toBeLessThanOrEqual(maxFrameBytes)
    expect(snapshot.payload?.truncated).toBe(true)
    expect((snapshot.payload?.items as unknown[]).length).toBeGreaterThan(0)
    expect((snapshot.payload?.items as unknown[]).length).toBeLessThan(80)

    const complete = await client.nextFrame(
      (f) => f.type === 'event' && f.event === 'search.complete'
    )
    expect(complete.payload?.searchId).toBe('sync-cache-1')
    expect(complete.payload?.cancelled).toBe(false)

    await client.close()
  })
})
