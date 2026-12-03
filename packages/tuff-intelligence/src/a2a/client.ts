/**
 * Standards-compliant A2A (Agent2Agent) HTTP + JSON-RPC 2.0 + SSE client.
 *
 * Uses `@talex-touch/utils/network` (or an injected `NetworkClient`-compatible
 * transport) — zero direct `fetch()` calls — and enforces HTTPS/loopback URL
 * validation on both the configured base URL and the discovered Agent Card URL.
 */

import type { NetworkClient } from '@talex-touch/utils/network'
import {
  isTimeoutLikeError,
  networkClient,
  NetworkHttpStatusError,
  NetworkTimeoutError,
  parseHttpStatusCode,
} from '@talex-touch/utils/network'
import type {
  A2AAgentCard,
  A2AJsonRpcError,
  A2AJsonRpcResponse,
  A2AStreamEvent,
  A2ATask,
  A2ATaskCancelParams,
  A2ATaskGetParams,
  A2ATaskSendParams,
} from './types'
import {
  A2A_DEFAULT_RPC_PATH,
  A2A_JSON_RPC_ERRORS,
  A2A_LEGACY_AGENT_CARD_PATH,
  A2A_MAX_BODY_BYTES,
  A2A_WELL_KNOWN_AGENT_CARD_PATH,
} from './types'
import {
  A2AProtocolError,
  assertValidA2AUrl,
  isLoopbackHostname,
  SseEventParser,
  validateA2AAgentCard,
  validateA2AStreamEvent,
  validateA2ATask,
  validateTaskCancelParams,
  validateTaskGetParams,
  validateTaskSendParams,
} from './protocol'

const DEFAULT_CLIENT_TIMEOUT_MS = 30_000

export class A2AHttpError extends Error {
  readonly status: number
  readonly url: string
  readonly responseData?: unknown

  constructor(status: number, message: string, url: string, responseData?: unknown) {
    super(message)
    this.name = 'A2AHttpError'
    this.status = status
    this.url = url
    this.responseData = responseData
  }
}

export interface A2ACallOptions {
  signal?: AbortSignal
  timeoutMs?: number
  headers?: Record<string, string>
}

export interface A2AClientOptions {
  /** Base origin/URL of the target A2A agent (HTTPS or loopback HTTP only). */
  baseUrl: string
  /** Optional explicit JSON-RPC endpoint URL; overrides Agent Card discovery URL. */
  rpcUrl?: string
  /** Optional Bearer credential sent via `Authorization: Bearer <token>`. */
  token?: string
  /** Static extra headers attached to every request. */
  headers?: Record<string, string>
  /** Default request timeout in milliseconds (default: 30_000). */
  timeoutMs?: number
  /** Allow `http://` only for loopback hosts (`127.0.0.1`, `localhost`, `::1`). Defaults to true. */
  allowHttpLoopback?: boolean
  /** Injectable network client; defaults to `@talex-touch/utils/network` `networkClient`. */
  network?: Pick<NetworkClient, 'request'>
}

interface CombinedSignalHandle {
  signal: AbortSignal
  cleanup: () => void
  didTimeout: () => boolean
}

function createCombinedSignal(
  callerSignal?: AbortSignal,
  timeoutMs?: number,
): CombinedSignalHandle {
  const controller = new AbortController()
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined

  const onCallerAbort = (): void => {
    controller.abort(callerSignal?.reason ?? new Error('A2A request aborted'))
  }

  if (callerSignal) {
    if (callerSignal.aborted) {
      onCallerAbort()
    }
    else {
      callerSignal.addEventListener('abort', onCallerAbort, { once: true })
    }
  }

  if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true
      controller.abort(new NetworkTimeoutError(timeoutMs))
    }, timeoutMs)
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (callerSignal) {
        callerSignal.removeEventListener('abort', onCallerAbort)
      }
    },
  }
}

function isRpcResponseRecord(value: unknown): value is A2AJsonRpcResponse {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function unwrapJsonRpcResult(payload: unknown): unknown {
  if (!isRpcResponseRecord(payload) || payload.jsonrpc !== '2.0') {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_REQUEST,
      'Invalid JSON-RPC 2.0 response envelope',
    )
  }
  if ('error' in payload && payload.error) {
    const err = payload.error as A2AJsonRpcError
    throw new A2AProtocolError(
      typeof err.code === 'number' ? err.code : A2A_JSON_RPC_ERRORS.INTERNAL_ERROR,
      typeof err.message === 'string' ? err.message : 'A2A JSON-RPC error',
      err.data,
    )
  }
  if (!('result' in payload)) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_REQUEST,
      'JSON-RPC 2.0 response missing result',
    )
  }
  return payload.result
}

function resolveOriginUrl(baseUrl: URL, pathname: string): string {
  return new URL(pathname, `${baseUrl.origin}/`).toString()
}

export class A2AClient {
  private readonly baseUrl: URL
  private readonly explicitRpcUrl?: string
  private discoveredRpcUrl?: string
  private readonly token?: string
  private readonly defaultHeaders: Record<string, string>
  private readonly defaultTimeoutMs: number
  private readonly allowHttpLoopback: boolean
  private readonly network: Pick<NetworkClient, 'request'>
  private nextRequestId = 1

  constructor(options: A2AClientOptions) {
    const requestedAllowHttpLoopback = options.allowHttpLoopback !== false
    this.baseUrl = assertValidA2AUrl(options.baseUrl, {
      allowHttpLoopback: requestedAllowHttpLoopback,
    })
    // Never permit loopback redirects/pivots when the configured baseUrl is non-loopback.
    this.allowHttpLoopback = requestedAllowHttpLoopback && isLoopbackHostname(this.baseUrl.hostname)
    if (options.rpcUrl !== undefined) {
      this.explicitRpcUrl = assertValidA2AUrl(options.rpcUrl, {
        allowHttpLoopback: this.allowHttpLoopback,
      }).toString()
    }
    this.token = options.token
    this.defaultHeaders = { ...(options.headers ?? {}) }
    this.defaultTimeoutMs = options.timeoutMs ?? DEFAULT_CLIENT_TIMEOUT_MS
    this.network = options.network ?? networkClient
  }

  /**
   * Discovers the remote Agent Card via `/.well-known/agent-card.json` and
   * automatically falls back to legacy `/.well-known/agent.json` on 404/405.
   */
  async discoverAgentCard(options: A2ACallOptions = {}): Promise<A2AAgentCard> {
    const primaryUrl = resolveOriginUrl(this.baseUrl, A2A_WELL_KNOWN_AGENT_CARD_PATH)
    try {
      const card = await this.fetchAgentCard(primaryUrl, options)
      this.discoveredRpcUrl = this.assertSameOriginDiscoveredRpcUrl(card.url)
      return card
    }
    catch (error) {
      const status = error instanceof A2AHttpError ? error.status : parseHttpStatusCode(error)
      if (status !== 404 && status !== 405) {
        throw error
      }
    }

    const legacyUrl = resolveOriginUrl(this.baseUrl, A2A_LEGACY_AGENT_CARD_PATH)
    const card = await this.fetchAgentCard(legacyUrl, options)
    this.discoveredRpcUrl = this.assertSameOriginDiscoveredRpcUrl(card.url)
    return card
  }

  async sendTask(params: A2ATaskSendParams, options: A2ACallOptions = {}): Promise<A2ATask> {
    const validated = validateTaskSendParams(params)
    const result = await this.callJsonRpc('tasks/send', validated, options)
    return validateA2ATask(result)
  }

  async getTask(params: A2ATaskGetParams, options: A2ACallOptions = {}): Promise<A2ATask> {
    const validated = validateTaskGetParams(params)
    const result = await this.callJsonRpc('tasks/get', validated, options)
    return validateA2ATask(result)
  }

  async cancelTask(params: A2ATaskCancelParams, options: A2ACallOptions = {}): Promise<A2ATask> {
    const validated = validateTaskCancelParams(params)
    const result = await this.callJsonRpc('tasks/cancel', validated, options)
    return validateA2ATask(result)
  }

  /**
   * Streams task updates over Server-Sent Events (`tasks/sendSubscribe`) with
   * strict `AbortSignal` and timeout handling.
   */
  async *sendTaskSubscribe(
    params: A2ATaskSendParams,
    options: A2ACallOptions = {},
  ): AsyncGenerator<A2AStreamEvent, void, void> {
    const validated = validateTaskSendParams(params)
    const rpcUrl = this.resolveRpcUrl()
    const requestId = this.allocateRequestId()
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs
    const combined = createCombinedSignal(options.signal, timeoutMs)

    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
    try {
      const response = await this.network.request<ReadableStream<Uint8Array> | null>({
        method: 'POST',
        url: rpcUrl,
        headers: this.buildHeaders(
          rpcUrl,
          {
            'content-type': 'application/json',
            accept: 'text/event-stream, application/json',
          },
          options.headers,
        ),
        body: {
          jsonrpc: '2.0',
          id: requestId,
          method: 'tasks/sendSubscribe',
          params: validated,
        },
        responseType: 'stream',
        signal: combined.signal,
        captureErrorResponseData: true,
      })

      const stream = response.data
      if (!stream) {
        throw new A2AProtocolError(
          A2A_JSON_RPC_ERRORS.INTERNAL_ERROR,
          'SSE response did not include a readable body stream',
        )
      }

      const contentType = (response.headers['content-type'] ?? '').toLowerCase()
      reader = stream.getReader()
      const decoder = new TextDecoder('utf-8')

      // If server returned an immediate JSON-RPC error instead of SSE, decode & raise it
      // while capping buffered bytes at A2A_MAX_BODY_BYTES to prevent unbounded memory reads.
      if (contentType.includes('application/json') && !contentType.includes('text/event-stream')) {
        let rawJson = ''
        let totalBytes = 0
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (value) {
            totalBytes += value.byteLength
            if (totalBytes > A2A_MAX_BODY_BYTES) {
              throw new A2AProtocolError(
                A2A_JSON_RPC_ERRORS.INVALID_REQUEST,
                `Non-SSE response body exceeds maximum size of ${A2A_MAX_BODY_BYTES} bytes`,
              )
            }
            rawJson += decoder.decode(value, { stream: true })
          }
        }
        rawJson += decoder.decode()
        const parsed = JSON.parse(rawJson) as unknown
        unwrapJsonRpcResult(parsed)
        throw new A2AProtocolError(
          A2A_JSON_RPC_ERRORS.CONTENT_TYPE_NOT_SUPPORTED,
          'Expected text/event-stream response for tasks/sendSubscribe',
        )
      }

      const parser = new SseEventParser()
      while (true) {
        if (combined.signal.aborted) {
          if (combined.didTimeout()) throw new NetworkTimeoutError(timeoutMs)
          throw combined.signal.reason instanceof Error
            ? combined.signal.reason
            : new Error('A2A stream aborted')
        }

        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue

        const frames = parser.feed(decoder.decode(value, { stream: true }))
        for (const frame of frames) {
          const event = this.parseStreamFrame(frame)
          yield event
          if (event.kind === 'status-update' && event.final) {
            return
          }
        }
      }

      const trailingText = decoder.decode()
      const remaining = [...parser.feed(trailingText), ...parser.flush()]
      for (const frame of remaining) {
        const event = this.parseStreamFrame(frame)
        yield event
      }
    }
    catch (error) {
      throw this.normalizeTransportError(error, rpcUrl, timeoutMs, combined.didTimeout())
    }
    finally {
      if (reader) {
        await reader.cancel().catch(() => undefined)
        reader.releaseLock()
      }
      combined.cleanup()
    }
  }

  private async fetchAgentCard(url: string, options: A2ACallOptions): Promise<A2AAgentCard> {
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs
    const combined = createCombinedSignal(options.signal, timeoutMs)
    try {
      const response = await this.network.request<unknown>({
        method: 'GET',
        url,
        headers: this.buildHeaders(url, { accept: 'application/json' }, options.headers),
        responseType: 'json',
        signal: combined.signal,
        captureErrorResponseData: true,
      })
      return validateA2AAgentCard(response.data, {
        allowHttpLoopback: this.allowHttpLoopback,
      })
    }
    catch (error) {
      throw this.normalizeTransportError(error, url, timeoutMs, combined.didTimeout())
    }
    finally {
      combined.cleanup()
    }
  }

  private async callJsonRpc(
    method: string,
    params: unknown,
    options: A2ACallOptions,
  ): Promise<unknown> {
    const rpcUrl = this.resolveRpcUrl()
    const requestId = this.allocateRequestId()
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs
    const combined = createCombinedSignal(options.signal, timeoutMs)

    try {
      const response = await this.network.request<unknown>({
        method: 'POST',
        url: rpcUrl,
        headers: this.buildHeaders(
          rpcUrl,
          {
            'content-type': 'application/json',
            accept: 'application/json',
          },
          options.headers,
        ),
        body: {
          jsonrpc: '2.0',
          id: requestId,
          method,
          params,
        },
        responseType: 'json',
        signal: combined.signal,
        captureErrorResponseData: true,
      })
      return unwrapJsonRpcResult(response.data)
    }
    catch (error) {
      throw this.normalizeTransportError(error, rpcUrl, timeoutMs, combined.didTimeout())
    }
    finally {
      combined.cleanup()
    }
  }

  private parseStreamFrame(rawFrame: string): A2AStreamEvent {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawFrame)
    }
    catch {
      throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.PARSE_ERROR, 'Malformed JSON in SSE frame')
    }
    const result = unwrapJsonRpcResult(parsed)
    return validateA2AStreamEvent(result)
  }

  private assertSameOriginDiscoveredRpcUrl(cardUrl: string): string {
    const parsed = assertValidA2AUrl(cardUrl, {
      allowHttpLoopback: this.allowHttpLoopback,
    })
    if (parsed.origin !== this.baseUrl.origin) {
      throw new A2AProtocolError(
        A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
        `Agent Card RPC URL origin (${parsed.origin}) does not match client baseUrl origin (${this.baseUrl.origin})`,
      )
    }
    return parsed.toString()
  }

  private resolveRpcUrl(): string {
    if (this.explicitRpcUrl) return this.explicitRpcUrl
    if (this.discoveredRpcUrl) return this.discoveredRpcUrl
    if (this.baseUrl.pathname && this.baseUrl.pathname !== '/') {
      return this.baseUrl.toString()
    }
    return resolveOriginUrl(this.baseUrl, A2A_DEFAULT_RPC_PATH)
  }

  private buildHeaders(
    targetUrl: string,
    base: Record<string, string>,
    override?: Record<string, string>,
  ): Record<string, string> {
    let sameOrigin = false
    try {
      sameOrigin = new URL(targetUrl).origin === this.baseUrl.origin
    }
    catch {
      sameOrigin = false
    }
    return {
      ...this.defaultHeaders,
      ...base,
      ...(this.token && sameOrigin ? { authorization: `Bearer ${this.token}` } : {}),
      ...(override ?? {}),
    }
  }

  private allocateRequestId(): number {
    const id = this.nextRequestId
    this.nextRequestId += 1
    return id
  }

  private normalizeTransportError(
    error: unknown,
    url: string,
    timeoutMs: number,
    didTimeout: boolean,
  ): Error {
    if (error instanceof A2AProtocolError || error instanceof A2AHttpError) {
      return error
    }
    if (didTimeout || isTimeoutLikeError(error)) {
      return new NetworkTimeoutError(timeoutMs)
    }
    if (error instanceof NetworkHttpStatusError) {
      return new A2AHttpError(
        error.status,
        `A2A HTTP ${error.status} ${error.statusText}`.trim(),
        error.url || url,
        error.responseData,
      )
    }
    return error instanceof Error ? error : new Error(String(error))
  }
}
