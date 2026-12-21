import { createHash } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'

export interface CompanionWebSocket {
  readonly readyState: 0 | 1 | 2 | 3
  onMessage(listener: (data: Uint8Array) => void): void
  onClose(listener: () => void): void
  sendText(value: string): void
  close(code?: number, reason?: string): void
}

export const COMPANION_WS_MAX_FRAME_BYTES = 256 * 1024
export const COMPANION_WS_MAX_BUFFER_BYTES = COMPANION_WS_MAX_FRAME_BYTES + 64 * 1024

const OPEN = 1
const CLOSING = 2
const CLOSED = 3
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

function frameText(value: string): Buffer {
  const payload = Buffer.from(value, 'utf8')
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x81, payload.length]), payload])
  if (payload.length <= 0xffff) {
    const header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(payload.length, 2)
    return Buffer.concat([header, payload])
  }
  const header = Buffer.alloc(10)
  header[0] = 0x81
  header[1] = 127
  header.writeBigUInt64BE(BigInt(payload.length), 2)
  return Buffer.concat([header, payload])
}

function frameControl(opcode: number, payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload])
}

class NodeCompanionWebSocket implements CompanionWebSocket {
  private state: 0 | 1 | 2 | 3 = OPEN
  private buffer = Buffer.alloc(0)
  private fragmentChunks: Buffer[] | null = null
  private fragmentBytes = 0
  private readonly messageListeners = new Set<(data: Uint8Array) => void>()
  private readonly closeListeners = new Set<() => void>()

  constructor(private readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => this.consume(chunk))
    socket.on('close', () => this.markClosed())
    socket.on('error', () => this.markClosed())
  }

  get readyState(): 0 | 1 | 2 | 3 {
    return this.state
  }

  onMessage(listener: (data: Uint8Array) => void): void {
    this.messageListeners.add(listener)
  }

  onClose(listener: () => void): void {
    this.closeListeners.add(listener)
  }

  sendText(value: string): void {
    if (this.state !== OPEN) return
    this.socket.write(frameText(value))
  }

  close(code = 1000, reason = ''): void {
    if (this.state === CLOSED || this.state === CLOSING) return
    this.state = CLOSING
    this.fragmentChunks = null
    this.fragmentBytes = 0
    const body = Buffer.concat([
      Buffer.from([code >> 8, code & 0xff]),
      Buffer.from(reason).subarray(0, 123)
    ])
    this.socket.write(frameControl(0x8, body), () => this.socket.end())
  }

  feed(chunk: Buffer): void {
    this.consume(chunk)
  }

  private consume(chunk: Buffer): void {
    if (this.state !== OPEN) return
    if (this.buffer.length + chunk.length > COMPANION_WS_MAX_BUFFER_BYTES) {
      this.buffer = Buffer.alloc(0)
      this.close(1009, 'frame buffer limit exceeded')
      return
    }
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length >= 2) {
      const first = this.buffer[0]
      const second = this.buffer[1]
      const fin = (first & 0x80) !== 0
      const opcode = first & 0x0f
      const masked = (second & 0x80) !== 0
      let offset = 2
      let length = second & 0x7f
      if (length === 126) {
        if (this.buffer.length < 4) return
        length = this.buffer.readUInt16BE(2)
        offset = 4
      } else if (length === 127) {
        if (this.buffer.length < 10) return
        const large = this.buffer.readBigUInt64BE(2)
        if (large > BigInt(COMPANION_WS_MAX_FRAME_BYTES)) {
          this.buffer = Buffer.alloc(0)
          this.close(1009, 'frame too large')
          return
        }
        length = Number(large)
        offset = 10
      }
      if (length > COMPANION_WS_MAX_FRAME_BYTES) {
        this.buffer = Buffer.alloc(0)
        this.close(1009, 'frame too large')
        return
      }
      const maskOffset = masked ? 4 : 0
      const total = offset + maskOffset + length
      if (this.buffer.length < total) return
      if (!masked) {
        this.close(1002, 'masked frame required')
        return
      }
      const mask = this.buffer.subarray(offset, offset + 4)
      const payload = Buffer.from(this.buffer.subarray(offset + 4, total))
      for (let index = 0; index < payload.length; index += 1) payload[index] ^= mask[index % 4]
      this.buffer = this.buffer.subarray(total)

      // Control frames (Close 0x8, Ping 0x9, Pong 0xa) must not be fragmented and may interleave data fragments.
      if (opcode >= 0x8) {
        if (!fin || payload.length > 125) {
          this.close(1002, 'invalid control frame')
          return
        }
        if (opcode === 0x8) {
          this.close(1000)
          return
        }
        if (opcode === 0x9) {
          if (this.state === OPEN) this.socket.write(frameControl(0xa, payload))
          continue
        }
        if (opcode === 0xa) {
          continue
        }
        this.close(1002, 'unsupported control opcode')
        return
      }

      // Data frames: support RFC 6455 fragmented frames (FIN=0 + opcode=0x0 continuation) within 256 KiB cap (L077).
      if (opcode === 0x0) {
        if (!this.fragmentChunks) {
          this.close(1002, 'unexpected continuation frame')
          return
        }
        this.fragmentBytes += payload.length
        if (this.fragmentBytes > COMPANION_WS_MAX_FRAME_BYTES) {
          this.fragmentChunks = null
          this.fragmentBytes = 0
          this.close(1009, 'frame too large')
          return
        }
        this.fragmentChunks.push(payload)
        if (!fin) continue
        const assembled = Buffer.concat(this.fragmentChunks, this.fragmentBytes)
        this.fragmentChunks = null
        this.fragmentBytes = 0
        for (const listener of this.messageListeners) listener(new Uint8Array(assembled))
        continue
      }

      if (opcode !== 0x1 && opcode !== 0x2) {
        this.close(1002, 'unsupported opcode')
        return
      }

      if (this.fragmentChunks) {
        this.close(1002, 'interleaved data frame during fragmentation')
        return
      }

      if (!fin) {
        if (payload.length > COMPANION_WS_MAX_FRAME_BYTES) {
          this.close(1009, 'frame too large')
          return
        }
        this.fragmentChunks = [payload]
        this.fragmentBytes = payload.length
        continue
      }

      if (payload.length > COMPANION_WS_MAX_FRAME_BYTES) {
        this.close(1009, 'frame too large')
        return
      }
      for (const listener of this.messageListeners) listener(new Uint8Array(payload))
    }
  }

  private markClosed(): void {
    if (this.state === CLOSED) return
    this.state = CLOSED
    this.fragmentChunks = null
    this.fragmentBytes = 0
    for (const listener of this.closeListeners) listener()
  }
}

export function upgradeCompanionWebSocket(
  request: IncomingMessage,
  socket: Socket,
  head: Buffer
): CompanionWebSocket {
  const key = request.headers['sec-websocket-key']
  if (typeof key !== 'string') {
    socket.destroy()
    throw new Error('COMPANION_WEBSOCKET_KEY_MISSING')
  }
  const accept = createHash('sha1').update(`${key}${GUID}`).digest('base64')
  socket.write(
    [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n'
    ].join('\r\n')
  )
  const connection = new NodeCompanionWebSocket(socket)
  if (head.length > 0) connection.feed(head)
  return connection
}
