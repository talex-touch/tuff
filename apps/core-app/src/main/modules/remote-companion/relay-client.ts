import { buildCompanionRelayUrl } from '@talex-touch/utils/remote-companion'
import type { CompanionWebSocket } from './companion-websocket'

export interface RelayWebSocketLike {
  readonly readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void
}

export interface CompanionRelayClientOptions {
  endpoint: string
  roomId: string
  token: string
  role: 'host' | 'mobile'
  onFrame?: (frame: string) => void
  onSocketOpen?: (socket: CompanionWebSocket) => void
  onStateChange?: (state: 'connecting' | 'connected' | 'disconnected' | 'failed') => void
  reconnect?: boolean
  webSocketFactory?: (url: string) => RelayWebSocketLike
}

function decodeRelayData(data: unknown): string {
  if (typeof data === 'string') return data
  if (data instanceof ArrayBuffer) return new TextDecoder().decode(data)
  if (data instanceof Uint8Array) return new TextDecoder().decode(data)
  return String(data)
}

function wrapRelaySocket(socket: RelayWebSocketLike): {
  adapter: CompanionWebSocket
  dispatchMessage: (text: string) => void
  dispatchClose: () => void
} {
  const messageListeners = new Set<(data: Uint8Array) => void>()
  const closeListeners = new Set<() => void>()
  let closed = false

  const adapter: CompanionWebSocket = {
    get readyState(): 0 | 1 | 2 | 3 {
      const state = socket.readyState
      return state === 0 || state === 1 || state === 2 || state === 3 ? state : 3
    },
    onMessage(listener) {
      messageListeners.add(listener)
    },
    onClose(listener) {
      closeListeners.add(listener)
    },
    sendText(value: string) {
      if (socket.readyState !== 1) return
      socket.send(value)
    },
    close(code = 1000, reason = '') {
      if (closed) return
      closed = true
      socket.close(code, reason)
    }
  }

  return {
    adapter,
    dispatchMessage(text: string) {
      const bytes = new TextEncoder().encode(text)
      for (const listener of messageListeners) listener(bytes)
    },
    dispatchClose() {
      if (closed && closeListeners.size === 0) return
      closed = true
      for (const listener of closeListeners) listener()
      closeListeners.clear()
      messageListeners.clear()
    }
  }
}

export class CompanionRelayClient {
  private socket: RelayWebSocketLike | null = null
  private closed = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private pingTimer: ReturnType<typeof setInterval> | null = null
  private attempt = 0

  constructor(private readonly options: CompanionRelayClientOptions) {}

  connect(): void {
    this.closed = false
    this.open()
  }

  send(frame: string): boolean {
    if (!this.socket || this.socket.readyState !== 1) return false
    this.socket.send(frame)
    return true
  }

  close(): void {
    this.closed = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    if (this.pingTimer) clearInterval(this.pingTimer)
    this.pingTimer = null
    this.socket?.close(1000, 'relay client closed')
    this.socket = null
  }

  private open(): void {
    if (this.closed) return
    this.options.onStateChange?.('connecting')
    const url = buildCompanionRelayUrl(
      this.options.endpoint,
      this.options.roomId,
      this.options.role,
      this.options.token
    )
    const factory =
      this.options.webSocketFactory ??
      ((target) => new WebSocket(target) as unknown as RelayWebSocketLike)
    const socket = factory(url)
    this.socket = socket
    const wrapped = wrapRelaySocket(socket)

    socket.addEventListener('open', () => {
      this.attempt = 0
      if (this.pingTimer) clearInterval(this.pingTimer)
      this.pingTimer = setInterval(() => {
        if (this.socket === socket && socket.readyState === 1) {
          try {
            socket.send('{"kind":"ping"}')
          } catch {
            /* ignore */
          }
        }
      }, 25_000)
      this.pingTimer.unref?.()
      this.options.onStateChange?.('connected')
      this.options.onSocketOpen?.(wrapped.adapter)
    })
    socket.addEventListener('message', (event) => {
      const text = decodeRelayData(event.data)
      if (text.trim() === '{"kind":"pong"}') return
      this.options.onFrame?.(text)
      wrapped.dispatchMessage(text)
    })
    socket.addEventListener('error', () => {
      this.options.onStateChange?.('failed')
    })
    socket.addEventListener('close', () => {
      if (this.pingTimer) {
        clearInterval(this.pingTimer)
        this.pingTimer = null
      }
      if (this.socket === socket) this.socket = null
      wrapped.dispatchClose()
      this.options.onStateChange?.('disconnected')
      this.scheduleReconnect()
    })
  }

  private scheduleReconnect(): void {
    if (this.closed || this.options.reconnect === false || this.retryTimer) return
    const delay = Math.min(30_000, 500 * 2 ** Math.min(this.attempt, 6))
    this.attempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.open()
    }, delay)
  }
}
