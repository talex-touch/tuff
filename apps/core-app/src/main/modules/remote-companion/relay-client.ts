export interface CompanionRelayClientOptions {
  endpoint: string
  roomId: string
  token: string
  role: 'host' | 'mobile'
  onFrame: (frame: string) => void
  onStateChange?: (state: 'connecting' | 'connected' | 'disconnected' | 'failed') => void
}

export class CompanionRelayClient {
  private socket: WebSocket | null = null
  private closed = false
  private retryTimer: ReturnType<typeof setTimeout> | null = null
  private attempt = 0

  constructor(private readonly options: CompanionRelayClientOptions) {}

  connect(): void {
    this.closed = false
    this.open()
  }

  send(frame: string): boolean {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false
    this.socket.send(frame)
    return true
  }

  close(): void {
    this.closed = true
    if (this.retryTimer) clearTimeout(this.retryTimer)
    this.retryTimer = null
    this.socket?.close(1000, 'relay client closed')
    this.socket = null
  }

  private open(): void {
    if (this.closed) return
    this.options.onStateChange?.('connecting')
    const url = new URL(this.options.endpoint)
    url.searchParams.set('roomId', this.options.roomId)
    url.searchParams.set('token', this.options.token)
    url.searchParams.set('role', this.options.role)
    const socket = new WebSocket(url)
    this.socket = socket
    socket.addEventListener('open', () => {
      this.attempt = 0
      this.options.onStateChange?.('connected')
    })
    socket.addEventListener('message', (event) => {
      if (typeof event.data === 'string') this.options.onFrame(event.data)
      else if (event.data instanceof ArrayBuffer)
        this.options.onFrame(new TextDecoder().decode(event.data))
      else this.options.onFrame(String(event.data))
    })
    socket.addEventListener('error', () => {
      this.options.onStateChange?.('failed')
    })
    socket.addEventListener('close', () => {
      if (this.socket === socket) this.socket = null
      this.options.onStateChange?.('disconnected')
      this.scheduleReconnect()
    })
  }

  private scheduleReconnect(): void {
    if (this.closed || this.retryTimer) return
    const delay = Math.min(30_000, 500 * 2 ** Math.min(this.attempt, 6))
    this.attempt += 1
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null
      this.open()
    }, delay)
  }
}
