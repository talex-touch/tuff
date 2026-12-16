import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { IProviderActivate, TuffItem, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import type {
  SearchCallerIdentity,
  SearchExecution,
  SearchRequestContext,
  SearchSink
} from '../search-engine/search-session'

/** Opt-in environment flag enabling the experimental macOS native CoreBox thin-shell bridge. */
export const NATIVE_COREBOX_SHELL_ENV_FLAG = 'TUFF_NATIVE_COREBOX_SHELL'
export const NATIVE_COREBOX_SHELL_PROTOCOL_VERSION = 1
export const NATIVE_COREBOX_SHELL_MAX_FRAME_BYTES = 256 * 1024
export const NATIVE_COREBOX_SHELL_DEFAULT_AUTH_TIMEOUT_MS = 5_000
export const NATIVE_COREBOX_SHELL_DEFAULT_MAX_CONNECTIONS = 8
export const NATIVE_COREBOX_SHELL_DEFAULT_RESULT_LIMIT = 50
export const NATIVE_COREBOX_SHELL_MAX_RESULT_LIMIT = 200
/** macOS/BSD `sockaddr_un.sun_path` limit is 104 bytes including NUL terminator. */
export const NATIVE_COREBOX_SHELL_MAX_SOCKET_PATH_BYTES = 100

const TOKEN_MIN_BYTES = 32
const MAX_CACHED_ITEMS_PER_CONNECTION = 256
const MAX_HIGHLIGHT_RANGES_PER_ITEM = 16
const MAX_TEXT_FIELD_CHARS = 512

export type NativeShellErrorCode =
  | 'UNAUTHORIZED'
  | 'BAD_REQUEST'
  | 'UNSUPPORTED_VERSION'
  | 'FRAME_TOO_LARGE'
  | 'METHOD_NOT_FOUND'
  | 'ITEM_NOT_FOUND'
  | 'SEARCH_FAILED'
  | 'EXECUTE_FAILED'
  | 'AUTH_TIMEOUT'
  | 'TOO_MANY_CONNECTIONS'
  | 'INTERNAL_ERROR'

export interface NativeShellHighlightRange {
  start: number
  end: number
}

export interface NativeShellItem {
  id: string
  sourceId: string
  sourceType: string
  kind?: string
  title: string
  subtitle?: string
  category?: string
  badge?: string
  score?: number
  highlights?: Array<[number, number]>
}

export interface NativeShellExecuteOutcome {
  executed?: boolean
  shouldHide?: boolean
  activatedProviders?: string[]
}

export interface NativeShellExecuteRequest {
  item: TuffItem
  searchResult?: TuffSearchResult
  actionId?: string
  eventId: string
}

export interface NativeShellSearchAdapter {
  startSearch(query: TuffQuery, context: SearchRequestContext): SearchExecution
  cancelSearch?(searchId: string, caller?: SearchCallerIdentity): boolean
  executeItem(
    request: NativeShellExecuteRequest
  ): Promise<NativeShellExecuteOutcome | void> | NativeShellExecuteOutcome | void
}

export interface NativeShellVisibilityHandler {
  setVisible?(
    visible: boolean,
    meta: { connectionId: string; reason?: string }
  ): void | Promise<void>
  isVisible?(): boolean
}

export interface NativeCoreBoxShellBridgeOptions {
  /** Search adapter backed by SearchEngineCore or an injected test double. */
  searchAdapter: NativeShellSearchAdapter
  /** Optional visibility controller invoked on `show`/`hide` RPCs. */
  visibilityHandler?: NativeShellVisibilityHandler
  /** Explicit override for the opt-in gate; defaults to `isNativeCoreBoxShellEnabled(env)`. */
  enabled?: boolean
  /** Environment object inspected when `enabled` is not explicitly provided. */
  env?: NodeJS.ProcessEnv
  /** Custom Unix domain socket path (must fit in `sun_path`, `<100` UTF-8 bytes). */
  socketPath?: string
  /** Optional pre-generated bearer token (>= 32 bytes). Defaults to 256-bit random hex. */
  authToken?: string
  /** Maximum NDJSON frame size in bytes (default and upper cap: 256 KiB). */
  maxFrameBytes?: number
  /** Authentication handshake deadline in milliseconds (default: 5000 ms). */
  authTimeoutMs?: number
  /** Maximum concurrent socket connections (default: 8). */
  maxConnections?: number
  /** Optional structured logger hook (silent by default to avoid console noise). */
  onLog?: (
    level: 'debug' | 'info' | 'warn' | 'error',
    message: string,
    meta?: Record<string, unknown>
  ) => void
}

export type NativeCoreBoxShellStartResult =
  | {
      started: true
      socketPath: string
      authToken: string
      protocolVersion: number
      maxFrameBytes: number
    }
  | {
      started: false
      reason: 'disabled' | 'unsupported-platform'
    }

interface RpcRequestFrame {
  v?: unknown
  id?: unknown
  type?: unknown
  method?: unknown
  params?: unknown
}

interface RpcResponseFrame {
  v: number
  id: string | number | null
  type: 'res'
  ok: boolean
  result?: unknown
  error?: {
    code: NativeShellErrorCode
    message: string
  }
}

interface RpcEventFrame {
  v: number
  type: 'event'
  event: string
  payload: unknown
}

interface ConnectionState {
  id: string
  socket: net.Socket
  authenticated: boolean
  closed: boolean
  authTimer: NodeJS.Timeout | null
  chunks: Buffer[]
  bufferedBytes: number
  frameQueue: Promise<void>
  searchGeneration: number
  activeSearch: {
    generation: number
    searchId: string
    execution: SearchExecution
  } | null
  lastSearchResult?: TuffSearchResult
  itemsById: Map<string, TuffItem>
  caller: SearchCallerIdentity
}

/**
 * Strictly opt-in gate: returns `true` ONLY when `TUFF_NATIVE_COREBOX_SHELL=1`.
 * Default is OFF so Electron CoreBox behavior is completely unchanged unless opted in.
 */
export function isNativeCoreBoxShellEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[NATIVE_COREBOX_SHELL_ENV_FLAG]?.trim() === '1'
}

/**
 * Generates a cryptographically strong 256-bit session bearer token (64 lowercase hex characters).
 */
export function generateNativeShellAuthToken(): string {
  return crypto.randomBytes(32).toString('hex')
}

function constantTimeTokenEquals(expected: string, actual: string): boolean {
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest()
  const actualDigest = crypto.createHash('sha256').update(actual, 'utf8').digest()
  return crypto.timingSafeEqual(expectedDigest, actualDigest)
}

function clampString(value: unknown, maxChars = MAX_TEXT_FIELD_CHARS): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  if (!trimmed) return undefined
  if (trimmed.length <= maxChars) return trimmed
  return trimmed.slice(0, maxChars)
}

function extractHighlights(item: TuffItem, title: string): Array<[number, number]> | undefined {
  const extensionMatch = item.meta?.extension?.matchResult
  const candidateRanges = Array.isArray(extensionMatch)
    ? extensionMatch
    : item.meta?.deepMatch?.highlightRanges

  const projected: Array<[number, number]> = []
  if (Array.isArray(candidateRanges)) {
    for (const entry of candidateRanges) {
      if (projected.length >= MAX_HIGHLIGHT_RANGES_PER_ITEM) break
      if (
        entry &&
        typeof entry === 'object' &&
        typeof (entry as { start?: unknown }).start === 'number' &&
        typeof (entry as { end?: unknown }).end === 'number'
      ) {
        const start = (entry as { start: number }).start
        const end = (entry as { end: number }).end
        if (Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start) {
          projected.push([Math.trunc(start), Math.trunc(end)])
        }
      }
    }
  }

  if (projected.length === 0) {
    const terms = item.scoring?.match_details?.highlights
    if (Array.isArray(terms) && title.length > 0) {
      const lowerTitle = title.toLowerCase()
      for (const term of terms) {
        if (projected.length >= MAX_HIGHLIGHT_RANGES_PER_ITEM) break
        if (typeof term !== 'string' || term.length === 0) continue
        const idx = lowerTitle.indexOf(term.toLowerCase())
        if (idx !== -1) {
          projected.push([idx, idx + term.length])
        }
      }
    }
  }

  return projected.length > 0 ? projected : undefined
}

/**
 * Projects a full `TuffItem` into a compact, plain-text wire record safe for the native shell.
 * Strips HTML, rich render payloads, data-URL icons, and oversized extension blobs.
 */
export function projectNativeShellItem(item: TuffItem): NativeShellItem {
  const title = clampString(item.render?.basic?.title) ?? clampString(item.id) ?? '(untitled)'
  const subtitle =
    clampString(item.render?.basic?.subtitle) ??
    clampString(item.render?.basic?.description) ??
    clampString(item.meta?.file?.path) ??
    clampString(item.meta?.app?.path)
  const category = clampString(item.meta?.app?.category ?? item.kind)
  const badge = clampString(item.source?.name ?? item.source?.type)
  const score =
    typeof item.scoring?.final === 'number' && Number.isFinite(item.scoring.final)
      ? Math.round(item.scoring.final * 1000) / 1000
      : undefined
  const highlights = extractHighlights(item, title)

  return {
    id: item.id,
    sourceId: item.source?.id ?? 'unknown',
    sourceType: item.source?.type ?? 'system',
    ...(item.kind ? { kind: item.kind } : {}),
    title,
    ...(subtitle ? { subtitle } : {}),
    ...(category ? { category } : {}),
    ...(badge ? { badge } : {}),
    ...(score !== undefined ? { score } : {}),
    ...(highlights ? { highlights } : {})
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function resolveDefaultSocketPath(): string {
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0
  const suffix = crypto.randomBytes(4).toString('hex')
  const fileName = `tuff-cb-${uid}-${process.pid}-${suffix}.sock`
  const candidates = [os.tmpdir(), '/tmp']
  for (const dir of candidates) {
    const candidate = path.join(dir, fileName)
    if (Buffer.byteLength(candidate, 'utf8') <= NATIVE_COREBOX_SHELL_MAX_SOCKET_PATH_BYTES) {
      return candidate
    }
  }
  return path.join('/tmp', fileName)
}

function encodeBoundedEventFrame(
  event: string,
  payload: Record<string, unknown>,
  maxFrameBytes: number
): string {
  const baseFrame: RpcEventFrame = {
    v: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
    type: 'event',
    event,
    payload
  }
  const encoded = `${JSON.stringify(baseFrame)}\n`
  if (Buffer.byteLength(encoded, 'utf8') <= maxFrameBytes) {
    return encoded
  }

  // If an items array caused the frame to exceed `maxFrameBytes`, binary-search the largest prefix that fits.
  if (Array.isArray(payload.items)) {
    const items = payload.items as unknown[]
    let lo = 0
    let hi = items.length
    let best = `${JSON.stringify({ ...baseFrame, payload: { ...payload, items: [], truncated: true } })}\n`
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const attempt = `${JSON.stringify({
        ...baseFrame,
        payload: { ...payload, items: items.slice(0, mid), truncated: mid < items.length }
      })}\n`
      if (Buffer.byteLength(attempt, 'utf8') <= maxFrameBytes) {
        best = attempt
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    return best
  }

  return `${JSON.stringify({
    v: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
    type: 'event',
    event: 'search.error',
    payload: {
      searchId: typeof payload.searchId === 'string' ? payload.searchId : null,
      code: 'FRAME_TOO_LARGE',
      message: 'Outbound event exceeded protocol frame size budget'
    }
  })}\n`
}

/**
 * Factory helper that returns `null` when `TUFF_NATIVE_COREBOX_SHELL=1` is not enabled,
 * guaranteeing zero side effects when the experimental native thin shell is opted out.
 */
export function createOptInNativeCoreBoxShellBridge(
  options: Omit<NativeCoreBoxShellBridgeOptions, 'enabled'>
): NativeCoreBoxShellBridge | null {
  if (!isNativeCoreBoxShellEnabled(options.env)) {
    return null
  }
  return new NativeCoreBoxShellBridge({ ...options, enabled: true })
}

/**
 * Authenticated local Unix-domain-socket JSON-RPC v1 bridge exposing `SearchEngineCore`
 * to the optional macOS AppKit `NSPanel` thin shell.
 *
 * Security invariants:
 * - Strictly opt-in (`TUFF_NATIVE_COREBOX_SHELL=1`, default OFF).
 * - Unix domain socket permissions enforced to `0600` (`rw-------`).
 * - Random 256-bit per-session bearer token verified via constant-time comparison on `hello`.
 * - Fail-closed: any unauthenticated command, bad token, auth timeout, or >256 KiB frame closes the socket.
 * - Clean socket unlink and active search cancellation on `stop()`.
 */
export class NativeCoreBoxShellBridge {
  private readonly searchAdapter: NativeShellSearchAdapter
  private readonly visibilityHandler?: NativeShellVisibilityHandler
  private readonly enabled: boolean
  private readonly configuredSocketPath?: string
  private readonly authToken: string
  private readonly maxFrameBytes: number
  private readonly authTimeoutMs: number
  private readonly maxConnections: number
  private readonly onLog?: NativeCoreBoxShellBridgeOptions['onLog']

  private server: net.Server | null = null
  private activeSocketPath: string | null = null
  private ownedSocketDir: string | null = null
  private readonly connections = new Map<string, ConnectionState>()
  private startedAt = 0
  private visible = false
  private connectionSeq = 0
  private stopping: Promise<void> | null = null

  constructor(options: NativeCoreBoxShellBridgeOptions) {
    this.searchAdapter = options.searchAdapter
    this.visibilityHandler = options.visibilityHandler
    this.enabled =
      options.enabled !== undefined ? options.enabled : isNativeCoreBoxShellEnabled(options.env)
    this.configuredSocketPath = options.socketPath
    this.authToken = options.authToken ?? generateNativeShellAuthToken()
    if (Buffer.byteLength(this.authToken, 'utf8') < TOKEN_MIN_BYTES) {
      throw new Error(
        `NativeCoreBoxShellBridge authToken must be at least ${TOKEN_MIN_BYTES} bytes`
      )
    }

    const requestedMaxFrame = options.maxFrameBytes ?? NATIVE_COREBOX_SHELL_MAX_FRAME_BYTES
    if (
      !Number.isInteger(requestedMaxFrame) ||
      requestedMaxFrame < 1024 ||
      requestedMaxFrame > NATIVE_COREBOX_SHELL_MAX_FRAME_BYTES
    ) {
      throw new Error(
        `maxFrameBytes must be an integer between 1024 and ${NATIVE_COREBOX_SHELL_MAX_FRAME_BYTES}`
      )
    }
    this.maxFrameBytes = requestedMaxFrame
    this.authTimeoutMs = Math.max(
      50,
      options.authTimeoutMs ?? NATIVE_COREBOX_SHELL_DEFAULT_AUTH_TIMEOUT_MS
    )
    this.maxConnections = Math.max(
      1,
      options.maxConnections ?? NATIVE_COREBOX_SHELL_DEFAULT_MAX_CONNECTIONS
    )
    this.onLog = options.onLog
  }

  get isEnabled(): boolean {
    return this.enabled
  }

  get isRunning(): boolean {
    return this.server !== null && this.server.listening
  }

  get socketPath(): string | null {
    return this.activeSocketPath
  }

  get token(): string {
    return this.authToken
  }

  get isVisible(): boolean {
    return this.visibilityHandler?.isVisible ? this.visibilityHandler.isVisible() : this.visible
  }

  get activeConnectionCount(): number {
    return this.connections.size
  }

  async start(): Promise<NativeCoreBoxShellStartResult> {
    if (!this.enabled) {
      return { started: false, reason: 'disabled' }
    }

    if (process.platform === 'win32') {
      return { started: false, reason: 'unsupported-platform' }
    }

    if (this.server && this.server.listening && this.activeSocketPath) {
      return {
        started: true,
        socketPath: this.activeSocketPath,
        authToken: this.authToken,
        protocolVersion: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
        maxFrameBytes: this.maxFrameBytes
      }
    }

    const socketPath = this.configuredSocketPath ?? resolveDefaultSocketPath()
    if (Buffer.byteLength(socketPath, 'utf8') > NATIVE_COREBOX_SHELL_MAX_SOCKET_PATH_BYTES) {
      throw new Error(
        `Unix socket path exceeds ${NATIVE_COREBOX_SHELL_MAX_SOCKET_PATH_BYTES} bytes: ${socketPath}`
      )
    }

    await this.prepareSocketPath(socketPath)

    const server = net.createServer((socket) => this.handleConnection(socket))
    this.server = server

    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error): void => {
          server.off('listening', onListening)
          reject(error)
        }
        const onListening = (): void => {
          server.off('error', onError)
          resolve()
        }
        server.once('error', onError)
        server.once('listening', onListening)
        server.listen(socketPath)
      })

      await fs.chmod(socketPath, 0o600)
      const stat = await fs.lstat(socketPath)
      if (!stat.isSocket() || (stat.mode & 0o777) !== 0o600) {
        throw new Error(
          `Failed to enforce 0600 permissions on native shell socket (mode=${(stat.mode & 0o777).toString(8)})`
        )
      }

      this.activeSocketPath = socketPath
      this.startedAt = Date.now()
      this.onLog?.('info', 'Native CoreBox shell bridge listening', {
        socketPath,
        maxFrameBytes: this.maxFrameBytes
      })

      return {
        started: true,
        socketPath,
        authToken: this.authToken,
        protocolVersion: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
        maxFrameBytes: this.maxFrameBytes
      }
    } catch (error) {
      this.activeSocketPath = socketPath
      await this.stop()
      throw error
    }
  }

  /**
   * Broadcasts a panel visibility change (`show`/`hide`) to all authenticated shell clients.
   */
  broadcastVisibility(visible: boolean, reason = 'host', excludeConnectionId?: string): void {
    this.visible = visible
    const frame = encodeBoundedEventFrame(
      'panel.visibility',
      { visible, reason },
      this.maxFrameBytes
    )
    for (const conn of this.connections.values()) {
      if (conn.id === excludeConnectionId) continue
      if (conn.authenticated && !conn.closed) {
        this.writeRaw(conn, frame)
      }
    }
  }

  async stop(): Promise<void> {
    if (this.stopping) {
      return await this.stopping
    }

    const doStop = async (): Promise<void> => {
      for (const conn of this.connections.values()) {
        this.cleanupConnection(conn, true)
      }
      this.connections.clear()

      const server = this.server
      this.server = null
      if (server) {
        await new Promise<void>((resolve) => {
          try {
            server.close(() => resolve())
          } catch {
            resolve()
          }
        })
      }

      const socketPath = this.activeSocketPath
      this.activeSocketPath = null
      if (socketPath) {
        await this.unlinkIfSocket(socketPath)
      }

      const ownedDir = this.ownedSocketDir
      this.ownedSocketDir = null
      if (ownedDir) {
        await fs.rmdir(ownedDir).catch(() => {})
      }
    }

    this.stopping = doStop().finally(() => {
      this.stopping = null
    })
    await this.stopping
  }

  private async prepareSocketPath(socketPath: string): Promise<void> {
    const dir = path.dirname(socketPath)
    let dirExisted = true
    try {
      await fs.access(dir)
    } catch {
      dirExisted = false
    }

    if (!dirExisted) {
      await fs.mkdir(dir, { recursive: true, mode: 0o700 })
      await fs.chmod(dir, 0o700)
      this.ownedSocketDir = dir
    }

    try {
      const existing = await fs.lstat(socketPath)
      if (!existing.isSocket()) {
        throw new Error(`Refusing to overwrite non-socket file at ${socketPath}`)
      }
      await fs.unlink(socketPath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code !== 'ENOENT') {
        throw error
      }
    }
  }

  private async unlinkIfSocket(socketPath: string): Promise<void> {
    try {
      const stat = await fs.lstat(socketPath)
      if (stat.isSocket()) {
        await fs.unlink(socketPath)
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code
      if (code !== 'ENOENT') {
        this.onLog?.('warn', 'Failed to unlink native shell socket on shutdown', {
          socketPath,
          error: error instanceof Error ? error.message : String(error)
        })
      }
    }
  }

  private handleConnection(socket: net.Socket): void {
    if (this.connections.size >= this.maxConnections) {
      this.sendResponseAndClose(socket, null, 'TOO_MANY_CONNECTIONS', 'Connection limit exceeded')
      return
    }

    const id = `native-shell-${++this.connectionSeq}`
    const conn: ConnectionState = {
      id,
      socket,
      authenticated: false,
      closed: false,
      authTimer: null,
      chunks: [],
      bufferedBytes: 0,
      frameQueue: Promise.resolve(),
      searchGeneration: 0,
      activeSearch: null,
      itemsById: new Map(),
      caller: {
        kind: 'core-box',
        id: `core-box:native-shell:${id}`
      }
    }

    this.connections.set(id, conn)

    conn.authTimer = setTimeout(() => {
      if (!conn.authenticated && !conn.closed) {
        this.sendErrorResponse(conn, null, 'AUTH_TIMEOUT', 'Authentication handshake timed out')
        this.cleanupConnection(conn, true)
      }
    }, this.authTimeoutMs)
    conn.authTimer.unref?.()

    socket.on('data', (chunk: Buffer) => {
      this.onSocketData(conn, chunk)
    })

    socket.on('close', () => {
      this.cleanupConnection(conn, false)
    })

    socket.on('error', () => {
      this.cleanupConnection(conn, true)
    })
  }

  private onSocketData(conn: ConnectionState, chunk: Buffer): void {
    if (conn.closed) return

    let offset = 0
    while (offset < chunk.length && !conn.closed) {
      const newlineIndex = chunk.indexOf(0x0a, offset)
      if (newlineIndex === -1) {
        const remaining = chunk.subarray(offset)
        conn.bufferedBytes += remaining.length
        if (conn.bufferedBytes > this.maxFrameBytes) {
          this.rejectOversizedFrame(conn)
          return
        }
        conn.chunks.push(remaining)
        return
      }

      const slice = chunk.subarray(offset, newlineIndex)
      const frameLength = conn.bufferedBytes + slice.length + 1
      if (frameLength > this.maxFrameBytes) {
        this.rejectOversizedFrame(conn)
        return
      }

      const lineBuffer =
        conn.chunks.length === 0 ? slice : Buffer.concat([...conn.chunks, slice], frameLength - 1)
      conn.chunks = []
      conn.bufferedBytes = 0
      offset = newlineIndex + 1

      const trimmedEnd =
        lineBuffer.length > 0 && lineBuffer[lineBuffer.length - 1] === 0x0d
          ? lineBuffer.subarray(0, lineBuffer.length - 1)
          : lineBuffer

      if (trimmedEnd.length === 0) {
        continue
      }

      const rawLine = trimmedEnd.toString('utf8')
      conn.frameQueue = conn.frameQueue.then(
        () => this.handleFrame(conn, rawLine),
        () => this.handleFrame(conn, rawLine)
      )
    }
  }

  private rejectOversizedFrame(conn: ConnectionState): void {
    conn.chunks = []
    conn.bufferedBytes = 0
    this.sendErrorResponse(
      conn,
      null,
      'FRAME_TOO_LARGE',
      `Frame exceeds maximum allowed size of ${this.maxFrameBytes} bytes`
    )
    this.cleanupConnection(conn, true)
  }

  private async handleFrame(conn: ConnectionState, rawLine: string): Promise<void> {
    if (conn.closed) return

    let parsed: unknown
    try {
      parsed = JSON.parse(rawLine)
    } catch {
      this.sendErrorResponse(conn, null, 'BAD_REQUEST', 'Malformed JSON frame')
      if (!conn.authenticated) {
        this.cleanupConnection(conn, true)
      }
      return
    }

    if (!isPlainObject(parsed)) {
      this.sendErrorResponse(conn, null, 'BAD_REQUEST', 'Frame must be a JSON object')
      if (!conn.authenticated) {
        this.cleanupConnection(conn, true)
      }
      return
    }

    const frame = parsed as RpcRequestFrame
    const reqId = typeof frame.id === 'string' || typeof frame.id === 'number' ? frame.id : null

    if (frame.v !== NATIVE_COREBOX_SHELL_PROTOCOL_VERSION) {
      this.sendErrorResponse(
        conn,
        reqId,
        'UNSUPPORTED_VERSION',
        `Unsupported protocol version; expected ${NATIVE_COREBOX_SHELL_PROTOCOL_VERSION}`
      )
      if (!conn.authenticated) {
        this.cleanupConnection(conn, true)
      }
      return
    }

    if (frame.type !== 'req' || typeof frame.method !== 'string') {
      this.sendErrorResponse(
        conn,
        reqId,
        'BAD_REQUEST',
        'Expected request frame with string method'
      )
      if (!conn.authenticated) {
        this.cleanupConnection(conn, true)
      }
      return
    }

    const params = isPlainObject(frame.params) ? frame.params : {}

    if (!conn.authenticated) {
      if (frame.method !== 'hello') {
        this.sendErrorResponse(
          conn,
          reqId,
          'UNAUTHORIZED',
          'Client must authenticate with hello before invoking commands'
        )
        this.cleanupConnection(conn, true)
        return
      }

      const suppliedToken = typeof params.token === 'string' ? params.token : ''
      if (!suppliedToken || !constantTimeTokenEquals(this.authToken, suppliedToken)) {
        this.sendErrorResponse(conn, reqId, 'UNAUTHORIZED', 'Invalid authentication token')
        this.cleanupConnection(conn, true)
        return
      }

      conn.authenticated = true
      if (conn.authTimer) {
        clearTimeout(conn.authTimer)
        conn.authTimer = null
      }

      this.sendOkResponse(conn, reqId, {
        protocolVersion: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
        sessionId: conn.id,
        maxFrameBytes: this.maxFrameBytes,
        capabilities: [
          'search.stream',
          'search.cancel',
          'item.execute',
          'panel.visibility',
          'health'
        ]
      })
      return
    }

    try {
      switch (frame.method) {
        case 'hello':
          this.sendOkResponse(conn, reqId, {
            protocolVersion: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
            sessionId: conn.id,
            maxFrameBytes: this.maxFrameBytes
          })
          return

        case 'ping':
        case 'health':
          this.sendOkResponse(conn, reqId, {
            status: 'ok',
            protocolVersion: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
            uptimeMs: Math.max(0, Date.now() - this.startedAt),
            activeConnections: this.connections.size,
            hasActiveSearch: conn.activeSearch !== null,
            visible: this.isVisible,
            timestamp: Date.now()
          })
          return

        case 'search':
          this.handleSearchRequest(conn, reqId, params)
          return

        case 'cancel':
          this.handleCancelRequest(conn, reqId, params)
          return

        case 'execute':
          await this.handleExecuteRequest(conn, reqId, params)
          return

        case 'show':
          await this.handleVisibilityRequest(conn, reqId, true, params)
          return

        case 'hide':
          await this.handleVisibilityRequest(conn, reqId, false, params)
          return

        default:
          this.sendErrorResponse(
            conn,
            reqId,
            'METHOD_NOT_FOUND',
            `Unknown RPC method: ${frame.method}`
          )
      }
    } catch (error) {
      this.sendErrorResponse(
        conn,
        reqId,
        'INTERNAL_ERROR',
        error instanceof Error ? error.message : String(error)
      )
    }
  }

  private cancelActiveSearch(conn: ConnectionState): {
    cancelled: boolean
    searchId: string | null
  } {
    const active = conn.activeSearch
    if (!active) {
      return { cancelled: false, searchId: null }
    }
    conn.activeSearch = null
    let cancelled = false
    try {
      cancelled = active.execution.cancel()
    } catch {
      cancelled = false
    }
    if (!cancelled && this.searchAdapter.cancelSearch) {
      try {
        cancelled = this.searchAdapter.cancelSearch(active.searchId, conn.caller)
      } catch {
        cancelled = false
      }
    }
    return { cancelled, searchId: active.searchId }
  }

  private handleSearchRequest(
    conn: ConnectionState,
    reqId: string | number | null,
    params: Record<string, unknown>
  ): void {
    const queryText = typeof params.query === 'string' ? params.query : ''
    const rawLimit =
      typeof params.limit === 'number' && Number.isFinite(params.limit)
        ? Math.trunc(params.limit)
        : NATIVE_COREBOX_SHELL_DEFAULT_RESULT_LIMIT
    const limit = Math.max(1, Math.min(NATIVE_COREBOX_SHELL_MAX_RESULT_LIMIT, rawLimit))
    const activations = Array.isArray(params.activations)
      ? (params.activations as IProviderActivate[])
      : undefined

    // Cooperative cancellation: any in-flight search on this shell connection is cancelled immediately.
    const previous = this.cancelActiveSearch(conn)
    const generation = ++conn.searchGeneration

    const query: TuffQuery = { text: queryText }
    const startedAt = Date.now()
    let deliveredCount = 0
    let sessionIdRef = ''
    let snapshotEmitted = false
    let startCompleted = false
    let completedSynchronously = false
    const deferredEvents: Array<() => void> = []

    const isCurrentGeneration = (): boolean => !conn.closed && conn.searchGeneration === generation

    const dispatchOrDefer = (fn: () => void): void => {
      if (!startCompleted) {
        deferredEvents.push(fn)
      } else {
        fn()
      }
    }

    const rememberItems = (items: readonly TuffItem[], reset: boolean): void => {
      if (reset) {
        conn.itemsById.clear()
      }
      for (const item of items) {
        if (conn.itemsById.size >= MAX_CACHED_ITEMS_PER_CONNECTION) break
        conn.itemsById.set(item.id, item)
      }
    }

    const sink: SearchSink = {
      start: (sessionId) => {
        if (!sessionIdRef) {
          sessionIdRef = sessionId
        }
      },
      snapshot: (result) => {
        dispatchOrDefer(() => {
          if (!isCurrentGeneration()) return
          snapshotEmitted = true
          conn.lastSearchResult = result
          const sliced = result.items.slice(0, limit)
          rememberItems(sliced, true)
          deliveredCount = sliced.length
          this.sendEvent(conn, 'search.snapshot', {
            searchId: result.sessionId ?? sessionIdRef,
            query: queryText,
            durationMs:
              typeof result.duration === 'number' && Number.isFinite(result.duration)
                ? result.duration
                : Math.max(0, Date.now() - startedAt),
            items: sliced.map(projectNativeShellItem)
          })
        })
      },
      update: ({ searchId, items }) => {
        dispatchOrDefer(() => {
          if (!isCurrentGeneration()) return
          const remaining = Math.max(0, limit - deliveredCount)
          if (remaining === 0) return
          const sliced = items.slice(0, remaining)
          rememberItems(sliced, false)
          deliveredCount += sliced.length
          this.sendEvent(conn, 'search.update', {
            searchId: searchId || sessionIdRef,
            items: sliced.map(projectNativeShellItem)
          })
        })
      },
      noResults: (searchId) => {
        dispatchOrDefer(() => {
          if (!isCurrentGeneration()) return
          if (!snapshotEmitted) {
            snapshotEmitted = true
            rememberItems([], true)
            this.sendEvent(conn, 'search.snapshot', {
              searchId: searchId || sessionIdRef,
              query: queryText,
              durationMs: Math.max(0, Date.now() - startedAt),
              items: []
            })
          }
        })
      },
      complete: (payload) => {
        if (!startCompleted) {
          completedSynchronously = true
        }
        dispatchOrDefer(() => {
          const sid = payload.searchId || sessionIdRef
          if (conn.activeSearch?.generation === generation) {
            conn.activeSearch = null
          }
          if (conn.closed) return
          this.sendEvent(conn, 'search.complete', {
            searchId: sid,
            cancelled: payload.cancelled === true,
            totalCount: deliveredCount,
            durationMs: Math.max(0, Date.now() - startedAt)
          })
        })
      },
      error: (error) => {
        if (!startCompleted) {
          completedSynchronously = true
        }
        dispatchOrDefer(() => {
          const sid = sessionIdRef
          if (conn.activeSearch?.generation === generation) {
            conn.activeSearch = null
          }
          if (conn.closed) return
          this.sendEvent(conn, 'search.error', {
            searchId: sid,
            code: 'SEARCH_FAILED',
            message: error.message || 'Search failed'
          })
        })
      }
    }

    let execution: SearchExecution
    try {
      execution = this.searchAdapter.startSearch(query, {
        caller: conn.caller,
        activations,
        sink
      })
    } catch (error) {
      this.sendErrorResponse(
        conn,
        reqId,
        'SEARCH_FAILED',
        error instanceof Error ? error.message : String(error)
      )
      return
    }

    sessionIdRef = execution.sessionId
    if (!completedSynchronously) {
      conn.activeSearch = {
        generation,
        searchId: execution.sessionId,
        execution
      }
    }

    this.sendOkResponse(conn, reqId, {
      searchId: execution.sessionId,
      cancelledPrevious: previous.cancelled,
      ...(previous.searchId ? { previousSearchId: previous.searchId } : {})
    })

    startCompleted = true
    for (const emit of deferredEvents) {
      emit()
    }

    // Ensure promise rejections on the adapter never become unhandled rejections.
    void execution.result.catch((error: unknown) => {
      if (conn.closed) return
      if (conn.activeSearch?.generation === generation) {
        conn.activeSearch = null
      }
      this.sendEvent(conn, 'search.error', {
        searchId: execution.sessionId,
        code: 'SEARCH_FAILED',
        message: error instanceof Error ? error.message : String(error)
      })
    })
    void execution.completed.catch(() => {})
  }

  private handleCancelRequest(
    conn: ConnectionState,
    reqId: string | number | null,
    params: Record<string, unknown>
  ): void {
    const requestedId =
      typeof params.searchId === 'string' && params.searchId ? params.searchId : null
    if (!requestedId || conn.activeSearch?.searchId === requestedId) {
      const result = this.cancelActiveSearch(conn)
      this.sendOkResponse(conn, reqId, result)
      return
    }

    const cancelled = Boolean(this.searchAdapter.cancelSearch?.(requestedId, conn.caller))
    this.sendOkResponse(conn, reqId, { cancelled, searchId: requestedId })
  }

  private async handleExecuteRequest(
    conn: ConnectionState,
    reqId: string | number | null,
    params: Record<string, unknown>
  ): Promise<void> {
    const itemId = typeof params.itemId === 'string' ? params.itemId.trim() : ''
    if (!itemId) {
      this.sendErrorResponse(
        conn,
        reqId,
        'BAD_REQUEST',
        'execute requires a non-empty string itemId'
      )
      return
    }

    const item = conn.itemsById.get(itemId)
    if (!item) {
      this.sendErrorResponse(conn, reqId, 'ITEM_NOT_FOUND', `Unknown or expired itemId: ${itemId}`)
      return
    }

    const actionId =
      typeof params.actionId === 'string' && params.actionId ? params.actionId : undefined
    const eventId =
      typeof params.eventId === 'string' && params.eventId ? params.eventId : crypto.randomUUID()

    try {
      const outcome = await this.searchAdapter.executeItem({
        item,
        searchResult: conn.lastSearchResult,
        actionId,
        eventId
      })
      if (conn.closed) return
      this.sendOkResponse(conn, reqId, {
        executed: outcome?.executed ?? true,
        shouldHide: outcome?.shouldHide ?? true,
        itemId,
        eventId,
        ...(outcome?.activatedProviders ? { activatedProviders: outcome.activatedProviders } : {})
      })
    } catch (error) {
      if (conn.closed) return
      this.sendErrorResponse(
        conn,
        reqId,
        'EXECUTE_FAILED',
        error instanceof Error ? error.message : String(error)
      )
    }
  }

  private async handleVisibilityRequest(
    conn: ConnectionState,
    reqId: string | number | null,
    visible: boolean,
    params: Record<string, unknown>
  ): Promise<void> {
    const reason = typeof params.reason === 'string' ? params.reason : undefined
    this.visible = visible
    if (!visible && params.cancelSearch !== false) {
      this.cancelActiveSearch(conn)
    }
    await this.visibilityHandler?.setVisible?.(visible, {
      connectionId: conn.id,
      reason
    })
    if (conn.closed) return
    this.sendOkResponse(conn, reqId, { visible: this.isVisible })
    this.broadcastVisibility(this.isVisible, reason ?? 'client', conn.id)
  }

  private sendOkResponse(conn: ConnectionState, id: string | number | null, result: unknown): void {
    const frame: RpcResponseFrame = {
      v: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
      id,
      type: 'res',
      ok: true,
      result
    }
    this.writeRaw(conn, `${JSON.stringify(frame)}\n`)
  }

  private sendErrorResponse(
    conn: ConnectionState,
    id: string | number | null,
    code: NativeShellErrorCode,
    message: string
  ): void {
    const frame: RpcResponseFrame = {
      v: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
      id,
      type: 'res',
      ok: false,
      error: { code, message }
    }
    this.writeRaw(conn, `${JSON.stringify(frame)}\n`)
  }

  private sendResponseAndClose(
    socket: net.Socket,
    id: string | number | null,
    code: NativeShellErrorCode,
    message: string
  ): void {
    const frame: RpcResponseFrame = {
      v: NATIVE_COREBOX_SHELL_PROTOCOL_VERSION,
      id,
      type: 'res',
      ok: false,
      error: { code, message }
    }
    try {
      socket.end(`${JSON.stringify(frame)}\n`)
    } catch {
      socket.destroy()
    }
  }

  private sendEvent(conn: ConnectionState, event: string, payload: Record<string, unknown>): void {
    if (conn.closed || !conn.authenticated) return
    const encoded = encodeBoundedEventFrame(event, payload, this.maxFrameBytes)
    this.writeRaw(conn, encoded)
  }

  private writeRaw(conn: ConnectionState, payload: string): void {
    if (conn.closed || conn.socket.destroyed || !conn.socket.writable) return
    try {
      conn.socket.write(payload)
    } catch {
      this.cleanupConnection(conn, true)
    }
  }

  private cleanupConnection(conn: ConnectionState, closeSocket: boolean): void {
    if (conn.closed) return
    conn.closed = true
    if (conn.authTimer) {
      clearTimeout(conn.authTimer)
      conn.authTimer = null
    }
    this.cancelActiveSearch(conn)
    conn.chunks = []
    conn.bufferedBytes = 0
    conn.itemsById.clear()
    this.connections.delete(conn.id)

    if (closeSocket && !conn.socket.destroyed) {
      try {
        conn.socket.end()
      } catch {
        conn.socket.destroy()
      }
    }
  }
}
