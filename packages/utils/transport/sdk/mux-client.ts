/**
 * @fileoverview Client-side unified persistent multiplexed MessagePort connection
 * @module @talex-touch/utils/transport/sdk/mux-client
 */

import type {
  TransportBatchRequest,
  TransportBatchResponse,
} from '../events/types/transport'
import type { ClientMuxStreamBridge } from './stream/client-runtime'
import type {
  MuxBatchRequestFrame,
  MuxFrame,
  MuxNotifyFrame,
  MuxRequestFrame,
  MuxStreamCancelFrame,
  MuxStreamStartFrame,
  MuxStreamStopFrame,
} from './mux-protocol'
import { DEFAULT_TIMEOUT } from './constants'
import {
  collectTransferableBuffers,
  isMuxFrame,
  MUX_FRAME_VERSION,
  MuxChannelTable,
  postMuxFrame,
} from './mux-protocol'
import { normalizePortStreamMessage } from './stream/protocol'

export interface MuxClientStreamHandlers {
  onData: (chunk: unknown) => void
  onError: (error: { message: string, code?: string }) => void
  onEnd: () => void
  onDisconnect: () => void
}

export interface MuxPortClientOptions {
  portId: string
  port: MessagePort
  onNotify: (eventName: string, payload: unknown) => void
  onClose?: (reason: string) => void
}

interface PendingMuxRpc {
  eventName: string
  resolve: (value: unknown) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout>
}

interface PendingMuxBatch {
  eventName: string
  resolve: (response: TransportBatchResponse) => void
  reject: (error: Error) => void
  timeout: ReturnType<typeof setTimeout>
}

export class MuxPortClient {
  readonly portId: string
  private readonly port: MessagePort
  private readonly onNotify: (eventName: string, payload: unknown) => void
  private readonly onClose?: (reason: string) => void
  private readonly channelTable = new MuxChannelTable()
  private readonly pendingRequests = new Map<number, PendingMuxRpc>()
  private readonly pendingBatches = new Map<number, PendingMuxBatch>()
  private readonly activeStreams = new Map<string, MuxClientStreamHandlers>()
  private cleanupListeners: (() => void) | null = null
  private nextRequestId = 1
  private closed = false

  constructor(options: MuxPortClientOptions) {
    this.portId = options.portId
    this.port = options.port
    this.onNotify = options.onNotify
    this.onClose = options.onClose
    this.attach()
  }

  get isAlive(): boolean {
    return !this.closed
  }

  private attach(): void {
    const onMessage = (event: MessageEvent): void => {
      if (this.closed) return
      const data = event?.data
      if (isMuxFrame(data)) {
        this.handleMuxFrame(data)
        return
      }
      // Fallback compatibility if a server sends a standard TransportPortEnvelope on this port.
      const streamMsg = normalizePortStreamMessage(data)
      if (streamMsg) {
        const handlers = this.activeStreams.get(streamMsg.streamId)
        if (!handlers) return
        if (streamMsg.type === 'data' && streamMsg.chunk !== undefined) {
          handlers.onData(streamMsg.chunk)
        }
        else if (streamMsg.type === 'error') {
          this.activeStreams.delete(streamMsg.streamId)
          handlers.onError(streamMsg.error ?? { message: 'Stream error' })
        }
        else if (streamMsg.type === 'end') {
          this.activeStreams.delete(streamMsg.streamId)
          handlers.onEnd()
        }
      }
    }

    const onPortClosed = (): void => {
      this.close('port_closed')
    }

    const onMessageError = (): void => {
      this.close('message_error')
    }

    if (typeof this.port.addEventListener === 'function') {
      this.port.addEventListener('message', onMessage)
      this.port.addEventListener('close', onPortClosed)
      this.port.addEventListener('messageerror', onMessageError)
      this.port.start?.()
      this.cleanupListeners = () => {
        this.port.removeEventListener('message', onMessage)
        this.port.removeEventListener('close', onPortClosed)
        this.port.removeEventListener('messageerror', onMessageError)
      }
    }
    else {
      this.port.onmessage = onMessage as never
      this.cleanupListeners = () => {
        this.port.onmessage = null
      }
    }
  }

  private handleMuxFrame(frame: MuxFrame): void {
    switch (frame.t) {
      case 'res': {
        const pending = this.pendingRequests.get(frame.id)
        if (!pending) return
        this.pendingRequests.delete(frame.id)
        clearTimeout(pending.timeout)
        if (frame.ok) {
          pending.resolve(frame.p)
        }
        else {
          const message = frame.err?.message || `Mux request "${pending.eventName}" failed`
          const err = Object.assign(new Error(message), frame.err?.code ? { code: frame.err.code } : {})
          pending.reject(err)
        }
        return
      }
      case 'batch-res': {
        const pending = this.pendingBatches.get(frame.id)
        if (!pending) return
        this.pendingBatches.delete(frame.id)
        clearTimeout(pending.timeout)
        pending.resolve({
          event: pending.eventName,
          results: Array.isArray(frame.results) ? frame.results : [],
        })
        return
      }
      case 'notify': {
        const channel = this.channelTable.decode(frame.cid, frame.ch)
        if (!channel) return
        this.onNotify(channel, frame.p)
        return
      }
      case 's-data': {
        if (frame.ch !== undefined) {
          this.channelTable.decode(frame.cid, frame.ch)
        }
        const handlers = this.activeStreams.get(frame.sid)
        if (!handlers) return
        handlers.onData(frame.p)
        return
      }
      case 's-end': {
        const handlers = this.activeStreams.get(frame.sid)
        if (!handlers) return
        this.activeStreams.delete(frame.sid)
        handlers.onEnd()
        return
      }
      case 's-err': {
        const handlers = this.activeStreams.get(frame.sid)
        if (!handlers) return
        this.activeStreams.delete(frame.sid)
        handlers.onError(frame.err ?? { message: 'Stream error' })
        return
      }
      case 'bye': {
        this.close(typeof frame.reason === 'string' && frame.reason ? frame.reason : 'remote_closed')
      }
    }
  }

  sendRequest<TRes>(
    eventName: string,
    payload: unknown,
    options?: {
      timeoutMs?: number
      transfer?: Transferable[]
      autoTransfer?: boolean
    },
  ): Promise<TRes> {
    if (this.closed) {
      return Promise.reject(new Error(`[TuffTransport] Multiplexed port is closed for "${eventName}"`))
    }

    const id = this.nextRequestId++
    const { cid, ch } = this.channelTable.encode(eventName)
    const timeoutMs
      = typeof options?.timeoutMs === 'number' && Number.isFinite(options.timeoutMs)
        ? Math.max(1, options.timeoutMs)
        : DEFAULT_TIMEOUT

    const transferables = collectTransferableBuffers(payload, {
      autoTransferArrayBuffers: true,
      autoTransferOwnedViews: options?.autoTransfer === true,
      explicit: options?.transfer,
    })

    return new Promise<TRes>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!this.pendingRequests.delete(id)) return
        reject(
          Object.assign(
            new Error(`Channel request "${eventName}" timed out after ${timeoutMs}ms`),
            { code: 'channel_timeout' },
          ),
        )
      }, timeoutMs)

      this.pendingRequests.set(id, {
        eventName,
        resolve: resolve as (value: unknown) => void,
        reject,
        timeout,
      })

      const frame: MuxRequestFrame = {
        v: MUX_FRAME_VERSION,
        t: 'req',
        id,
        cid,
      }
      if (ch !== undefined) {
        frame.ch = ch
      }
      if (payload !== undefined) {
        frame.p = payload
      }
      const posted = postMuxFrame(this.port, frame, transferables)

      if (!posted) {
        this.pendingRequests.delete(id)
        clearTimeout(timeout)
        this.close('post_failed')
        reject(new Error(`[TuffTransport] Failed to post mux request "${eventName}"`))
      }
    })
  }

  sendNotify(
    eventName: string,
    payload: unknown,
    options?: {
      transfer?: Transferable[]
      autoTransfer?: boolean
    },
  ): boolean {
    if (this.closed) return false
    const { cid, ch } = this.channelTable.encode(eventName)
    const transferables = collectTransferableBuffers(payload, {
      autoTransferArrayBuffers: true,
      autoTransferOwnedViews: options?.autoTransfer === true,
      explicit: options?.transfer,
    })
    const frame: MuxNotifyFrame = {
      v: MUX_FRAME_VERSION,
      t: 'notify',
      cid,
    }
    if (ch !== undefined) {
      frame.ch = ch
    }
    if (payload !== undefined) {
      frame.p = payload
    }
    const posted = postMuxFrame(this.port, frame, transferables)
    if (!posted) {
      this.close('post_failed')
    }
    return posted
  }

  sendBatch(
    request: TransportBatchRequest,
    timeoutMs: number = DEFAULT_TIMEOUT,
  ): Promise<TransportBatchResponse> {
    if (this.closed) {
      return Promise.reject(new Error(`[TuffTransport] Multiplexed port is closed for batch "${request.event}"`))
    }

    const id = this.nextRequestId++
    const { cid, ch } = this.channelTable.encode(request.event)
    const strat = request.mergeStrategy ?? 'queue'
    const items = request.requests.map(item => ({
      id: item.id,
      ...(item.payload !== undefined ? { p: item.payload } : {}),
    }))
    const transferables = collectTransferableBuffers(items, {
      autoTransferArrayBuffers: true,
    })

    return new Promise<TransportBatchResponse>((resolve, reject) => {
      const timeout = setTimeout(() => {
        if (!this.pendingBatches.delete(id)) return
        reject(
          Object.assign(
            new Error(`Batch request "${request.event}" timed out after ${timeoutMs}ms`),
            { code: 'channel_timeout' },
          ),
        )
      }, Math.max(1, timeoutMs))

      this.pendingBatches.set(id, {
        eventName: request.event,
        resolve,
        reject,
        timeout,
      })

      const frame: MuxBatchRequestFrame = {
        v: MUX_FRAME_VERSION,
        t: 'batch-req',
        id,
        cid,
        strat,
        items,
      }
      if (ch !== undefined) {
        frame.ch = ch
      }
      const posted = postMuxFrame(this.port, frame, transferables)

      if (!posted) {
        this.pendingBatches.delete(id)
        clearTimeout(timeout)
        this.close('post_failed')
        reject(new Error(`[TuffTransport] Failed to post mux batch "${request.event}"`))
      }
    })
  }

  asStreamBridge(): ClientMuxStreamBridge {
    return {
      portId: this.portId,
      registerStream: (streamId, handlers) => {
        if (this.closed) {
          return () => {}
        }
        this.activeStreams.set(streamId, handlers)
        return () => {
          this.activeStreams.delete(streamId)
        }
      },
      sendStart: (eventName, streamId, payload) => {
        if (this.closed) return false
        const { cid, ch } = this.channelTable.encode(eventName)
        const transferables = collectTransferableBuffers(payload, {
          autoTransferArrayBuffers: true,
        })
        const frame: MuxStreamStartFrame = {
          v: MUX_FRAME_VERSION,
          t: 's-start',
          sid: streamId,
          cid,
        }
        if (ch !== undefined) {
          frame.ch = ch
        }
        if (payload !== undefined) {
          frame.p = payload
        }
        const posted = postMuxFrame(this.port, frame, transferables)
        if (!posted) {
          this.close('post_failed')
        }
        return posted
      },
      sendCancel: (eventName, streamId) => {
        if (this.closed) return false
        const { cid, ch } = this.channelTable.encode(eventName)
        const frame: MuxStreamCancelFrame = {
          v: MUX_FRAME_VERSION,
          t: 's-cancel',
          sid: streamId,
          cid,
        }
        if (ch !== undefined) {
          frame.ch = ch
        }
        return postMuxFrame(this.port, frame)
      },
      sendStop: (eventName, streamId) => {
        if (this.closed) return false
        const { cid, ch } = this.channelTable.encode(eventName)
        const frame: MuxStreamStopFrame = {
          v: MUX_FRAME_VERSION,
          t: 's-stop',
          sid: streamId,
          cid,
        }
        if (ch !== undefined) {
          frame.ch = ch
        }
        return postMuxFrame(this.port, frame)
      },
    }
  }

  close(reason = 'closed'): void {
    if (this.closed) return
    this.closed = true
    this.cleanupListeners?.()
    this.cleanupListeners = null

    try {
      this.port.close()
    }
    catch {}

    for (const pending of this.pendingRequests.values()) {
      clearTimeout(pending.timeout)
      pending.reject(new Error(`[TuffTransport] Multiplexed port closed (${reason})`))
    }
    this.pendingRequests.clear()

    for (const pending of this.pendingBatches.values()) {
      clearTimeout(pending.timeout)
      pending.reject(new Error(`[TuffTransport] Multiplexed port closed (${reason})`))
    }
    this.pendingBatches.clear()

    for (const handlers of [...this.activeStreams.values()]) {
      try {
        handlers.onDisconnect()
      }
      catch {}
    }
    this.activeStreams.clear()
    this.channelTable.clear()

    this.onClose?.(reason)
  }
}
