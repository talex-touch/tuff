/**
 * Lightweight loopback-first A2A HTTP/JSON-RPC 2.0 + SSE server.
 *
 * Serves:
 * - `GET /.well-known/agent-card.json` (canonical A2A v0.3+/1.0 discovery)
 * - `GET /.well-known/agent.json` (legacy discovery alias)
 * - `POST /a2a` (JSON-RPC 2.0 `tasks/send`, `tasks/get`, `tasks/cancel`, and SSE `tasks/sendSubscribe`)
 *
 * Security invariants match `mcp-host-server.ts` and `gateway-server.ts`:
 * - Binds `127.0.0.1` by default.
 * - Constant-time Bearer authentication before reading request bodies.
 * - Strict 256 KiB payload ceiling (`413`) with up-front Content-Length check
 *   and connection teardown on refused uploads.
 * - Fail-closed task state machine and bounded in-memory task store.
 */

import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import type {
  A2AAgentCard,
  A2AArtifact,
  A2AJsonRpcId,
  A2AJsonRpcResponse,
  A2AMessage,
  A2AStreamEvent,
  A2ATask,
  A2ATaskCancelParams,
  A2ATaskGetParams,
  A2ATaskSendParams,
  A2ATaskState,
  A2ATaskStatus,
} from './types'
import {
  A2A_DEFAULT_BIND_ADDRESS,
  A2A_DEFAULT_RPC_PATH,
  A2A_JSON_RPC_ERRORS,
  A2A_LEGACY_AGENT_CARD_PATH,
  A2A_MAX_BODY_BYTES,
  A2A_WELL_KNOWN_AGENT_CARD_PATH,
} from './types'
import {
  A2AProtocolError,
  assertTaskStateTransition,
  createJsonRpcErrorResponse,
  dispatchA2ARequest,
  formatSseDataEvent,
  isTerminalTaskState,
  parseA2AJsonRpcRequest,
  validateA2AAgentCard,
  validateA2AArtifact,
  validateA2AMessage,
  validateTaskSendParams,
  verifyBearerAuth,
} from './protocol'

const DEFAULT_MAX_TASKS = 500

export interface A2ATaskExecutionContext {
  readonly task: A2ATask
  readonly message: A2AMessage
  readonly isResume: boolean
  readonly signal: AbortSignal
  updateStatus: (
    state: A2ATaskState,
    message?: A2AMessage,
    options?: { final?: boolean, metadata?: Record<string, unknown> },
  ) => A2ATask
  addArtifact: (
    artifact: A2AArtifact,
    options?: { final?: boolean, metadata?: Record<string, unknown> },
  ) => A2ATask
}

export type A2ATaskExecutor = (context: A2ATaskExecutionContext) => Promise<void> | void

export interface A2AServerCardContext {
  origin: string
  url: string
  port: number
}

export interface A2AServerOptions {
  /** Listening port (default: `0` for ephemeral port assignment). */
  port?: number
  /** Listening interface (default: `127.0.0.1`). */
  host?: string
  /** JSON-RPC pathname (default: `/a2a`). */
  rpcPath?: string
  /** Required non-empty Bearer token for `POST <rpcPath>`. */
  token: string
  /** Optional dynamic token getter enabling live rotation/revocation without restarting the socket. */
  getToken?: () => string
  /** Static Agent Card or dynamic factory invoked with the bound address. */
  agentCard: A2AAgentCard | ((ctx: A2AServerCardContext) => A2AAgentCard)
  /** Task executor invoked for new tasks and `input-required` continuations. */
  executor: A2ATaskExecutor
  /** Optional auth gate on well-known discovery endpoints (default: `false`). */
  requireAuthForAgentCard?: boolean
  /** Hard payload cap in bytes (default: 256 KiB). */
  maxBodyBytes?: number
  /** Maximum number of tasks retained in memory (default: 500). */
  maxTasks?: number
  /** Optional diagnostic logger (never receives secrets). */
  onLog?: (message: string) => void
}

export interface A2AServerHandle {
  origin: string
  url: string
  agentCardUrl: string
  port: number
  close: () => Promise<void>
}

interface StoredTaskRecord {
  task: A2ATask
  activeController: AbortController | null
  subscribers: Set<(event: A2AStreamEvent) => void>
}

class PayloadTooLargeError extends Error {
  constructor() {
    super('Request body too large')
    this.name = 'PayloadTooLargeError'
  }
}

function cloneTaskSnapshot(task: A2ATask, historyLength?: number): A2ATask {
  const cloned = structuredClone(task)
  if (historyLength !== undefined && cloned.history) {
    cloned.history = historyLength === 0 ? [] : cloned.history.slice(-historyLength)
  }
  return cloned
}

function readBoundedBody(request: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const declared = Number(request.headers['content-length'])
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(new PayloadTooLargeError())
      return
    }

    const chunks: Buffer[] = []
    let size = 0
    let settled = false

    request.on('data', (chunk: Buffer) => {
      if (settled) return
      size += chunk.length
      if (size > maxBytes) {
        settled = true
        reject(new PayloadTooLargeError())
        return
      }
      chunks.push(chunk)
    })

    request.on('end', () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })

    request.on('error', (error) => {
      if (settled) return
      settled = true
      reject(error)
    })
  })
}

export class A2ATaskStore {
  private readonly records = new Map<string, StoredTaskRecord>()
  private readonly maxTasks: number

  constructor(maxTasks: number = DEFAULT_MAX_TASKS) {
    this.maxTasks = Math.max(1, maxTasks)
  }

  get(params: A2ATaskGetParams): A2ATask {
    const record = this.records.get(params.id)
    if (!record) {
      throw new A2AProtocolError(
        A2A_JSON_RPC_ERRORS.TASK_NOT_FOUND,
        `Task not found: ${params.id}`,
      )
    }
    return cloneTaskSnapshot(record.task, params.historyLength)
  }

  prepareSend(params: A2ATaskSendParams): { record: StoredTaskRecord, isResume: boolean } {
    const requestedId = params.id ?? randomUUID()
    const existing = this.records.get(requestedId)

    if (existing) {
      if (isTerminalTaskState(existing.task.status.state)) {
        throw new A2AProtocolError(
          A2A_JSON_RPC_ERRORS.INVALID_STATE_TRANSITION,
          `Cannot send message to terminal task ${requestedId} (${existing.task.status.state})`,
          { from: existing.task.status.state, to: 'working' },
        )
      }
      if (existing.activeController !== null || existing.task.status.state !== 'input-required') {
        throw new A2AProtocolError(
          A2A_JSON_RPC_ERRORS.INVALID_STATE_TRANSITION,
          `Task ${requestedId} cannot accept continuation in state ${existing.task.status.state}`,
          { from: existing.task.status.state, to: 'working' },
        )
      }

      const nextMessage = validateA2AMessage(params.message)
      existing.task.history = [...(existing.task.history ?? []), nextMessage]
      if (params.metadata) {
        existing.task.metadata = { ...(existing.task.metadata ?? {}), ...params.metadata }
      }
      return { record: existing, isResume: true }
    }

    this.evictIfNeeded()
    const now = new Date().toISOString()
    const initialStatus: A2ATaskStatus = { state: 'submitted', timestamp: now }
    const initialMessage = validateA2AMessage(params.message)

    const task: A2ATask = {
      id: requestedId,
      ...(params.sessionId !== undefined ? { sessionId: params.sessionId } : {}),
      ...(params.contextId !== undefined ? { contextId: params.contextId } : {}),
      status: initialStatus,
      history: [initialMessage],
      artifacts: [],
      statusHistory: [structuredClone(initialStatus)],
      ...(params.metadata ? { metadata: { ...params.metadata } } : {}),
    }

    const record: StoredTaskRecord = {
      task,
      activeController: null,
      subscribers: new Set(),
    }
    this.records.set(requestedId, record)
    return { record, isResume: false }
  }

  updateStatus(
    record: StoredTaskRecord,
    nextState: A2ATaskState,
    message?: A2AMessage,
    options: { final?: boolean, metadata?: Record<string, unknown> } = {},
  ): A2ATask {
    assertTaskStateTransition(record.task.status.state, nextState)
    const validatedMessage = message === undefined ? undefined : validateA2AMessage(message)
    const status: A2ATaskStatus = {
      state: nextState,
      timestamp: new Date().toISOString(),
      ...(validatedMessage ? { message: validatedMessage } : {}),
    }
    record.task.status = status
    record.task.statusHistory = [...(record.task.statusHistory ?? []), structuredClone(status)]
    if (validatedMessage) {
      record.task.history = [...(record.task.history ?? []), validatedMessage]
    }

    const isFinal = options.final ?? (isTerminalTaskState(nextState) || nextState === 'input-required')
    const event: A2AStreamEvent = {
      kind: 'status-update',
      id: record.task.id,
      status: structuredClone(status),
      final: isFinal,
      ...(options.metadata ? { metadata: { ...options.metadata } } : {}),
    }
    this.notifySubscribers(record, event)
    return cloneTaskSnapshot(record.task)
  }

  addArtifact(
    record: StoredTaskRecord,
    artifact: A2AArtifact,
    options: { final?: boolean, metadata?: Record<string, unknown> } = {},
  ): A2ATask {
    if (isTerminalTaskState(record.task.status.state)) {
      throw new A2AProtocolError(
        A2A_JSON_RPC_ERRORS.INVALID_STATE_TRANSITION,
        `Cannot add artifact to terminal task ${record.task.id} (${record.task.status.state})`,
        { from: record.task.status.state, to: record.task.status.state },
      )
    }
    const validated = validateA2AArtifact(artifact)
    const index = validated.index ?? (record.task.artifacts?.length ?? 0)
    const normalized: A2AArtifact = { ...validated, index }
    record.task.artifacts = [...(record.task.artifacts ?? []), normalized]

    const event: A2AStreamEvent = {
      kind: 'artifact-update',
      id: record.task.id,
      artifact: structuredClone(normalized),
      ...(options.final !== undefined ? { final: options.final } : {}),
      ...(options.metadata ? { metadata: { ...options.metadata } } : {}),
    }
    this.notifySubscribers(record, event)
    return cloneTaskSnapshot(record.task)
  }

  cancel(params: A2ATaskCancelParams): A2ATask {
    const record = this.records.get(params.id)
    if (!record) {
      throw new A2AProtocolError(
        A2A_JSON_RPC_ERRORS.TASK_NOT_FOUND,
        `Task not found: ${params.id}`,
      )
    }
    if (isTerminalTaskState(record.task.status.state)) {
      throw new A2AProtocolError(
        A2A_JSON_RPC_ERRORS.TASK_NOT_CANCELABLE,
        `Task ${params.id} is already ${record.task.status.state} and cannot be canceled`,
      )
    }

    record.activeController?.abort(new Error('Task canceled'))
    return this.updateStatus(
      record,
      'canceled',
      { role: 'agent', parts: [{ type: 'text', text: 'Task canceled by caller.' }] },
      { final: true },
    )
  }

  abortAll(): void {
    for (const record of this.records.values()) {
      record.activeController?.abort(new Error('A2A server shutting down'))
      record.subscribers.clear()
    }
  }

  private notifySubscribers(record: StoredTaskRecord, event: A2AStreamEvent): void {
    for (const listener of [...record.subscribers]) {
      try {
        listener(event)
      }
      catch {
        // Subscriber write failures are isolated from task state transitions.
      }
    }
  }

  private evictIfNeeded(): void {
    if (this.records.size < this.maxTasks) return
    for (const [id, record] of this.records) {
      if (isTerminalTaskState(record.task.status.state) && record.activeController === null) {
        this.records.delete(id)
        if (this.records.size < this.maxTasks) return
      }
    }
    const oldest = this.records.keys().next()
    if (!oldest.done) {
      this.records.delete(oldest.value)
    }
  }
}

export function startA2AServer(options: A2AServerOptions): Promise<A2AServerHandle> {
  if (!options.token || !options.token.trim()) {
    return Promise.reject(new Error('A2A server requires a non-empty bearer token'))
  }

  const host = options.host ?? A2A_DEFAULT_BIND_ADDRESS
  const rpcPath = options.rpcPath ?? A2A_DEFAULT_RPC_PATH
  const maxBodyBytes = options.maxBodyBytes ?? A2A_MAX_BODY_BYTES
  const requireAuthForAgentCard = options.requireAuthForAgentCard === true
  const log = options.onLog ?? ((): void => {})
  const store = new A2ATaskStore(options.maxTasks)
  const activeSseResponses = new Set<ServerResponse>()

  let boundContext: A2AServerCardContext = {
    origin: `http://${host}:${options.port ?? 0}`,
    url: `http://${host}:${options.port ?? 0}${rpcPath}`,
    port: options.port ?? 0,
  }
  let closing = false
  let closePromise: Promise<void> | null = null

  const resolveCard = (): A2AAgentCard => {
    const rawCard = typeof options.agentCard === 'function'
      ? options.agentCard(boundContext)
      : options.agentCard
    return validateA2AAgentCard(rawCard, { allowHttpLoopback: true })
  }

  const runExecutor = async (
    record: StoredTaskRecord,
    message: A2AMessage,
    isResume: boolean,
    signal: AbortSignal,
    historyLength?: number,
  ): Promise<A2ATask> => {
    const taskController = new AbortController()
    const onCallerAbort = (): void => taskController.abort(signal.reason)
    if (signal.aborted) {
      taskController.abort(signal.reason)
    }
    else {
      signal.addEventListener('abort', onCallerAbort, { once: true })
    }
    record.activeController = taskController

    const context: A2ATaskExecutionContext = {
      get task() {
        return cloneTaskSnapshot(record.task)
      },
      message,
      isResume,
      signal: taskController.signal,
      updateStatus: (state, msg, statusOptions) =>
        store.updateStatus(record, state, msg, statusOptions),
      addArtifact: (artifact, artifactOptions) =>
        store.addArtifact(record, artifact, artifactOptions),
    }

    try {
      await options.executor(context)
    }
    catch (error) {
      if (error instanceof A2AProtocolError) {
        throw error
      }
      if (!isTerminalTaskState(record.task.status.state)) {
        store.updateStatus(
          record,
          'failed',
          { role: 'agent', parts: [{ type: 'text', text: 'Task execution failed.' }] },
          { final: true },
        )
      }
    }
    finally {
      signal.removeEventListener('abort', onCallerAbort)
      if (record.activeController === taskController) {
        record.activeController = null
      }
    }

    return cloneTaskSnapshot(record.task, historyLength)
  }

  const writeJson = (
    response: ServerResponse,
    status: number,
    body: unknown,
    forceClose = false,
  ): void => {
    if (response.destroyed || response.writableEnded) return
    const payload = JSON.stringify(body)
    response.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'content-length': Buffer.byteLength(payload),
      ...(closing || forceClose ? { connection: 'close' } : {}),
    })
    response.end(payload)
  }

  const writeSseStream = async (
    requestId: A2AJsonRpcId,
    rawParams: unknown,
    response: ServerResponse,
    signal: AbortSignal,
  ): Promise<void> => {
    let params: A2ATaskSendParams
    let prepared: { record: StoredTaskRecord, isResume: boolean }
    try {
      params = validateTaskSendParams(rawParams)
      prepared = store.prepareSend(params)
    }
    catch (error) {
      if (error instanceof A2AProtocolError) {
        writeJson(response, 200, createJsonRpcErrorResponse(requestId, error.code, error.message, error.data))
        return
      }
      writeJson(
        response,
        200,
        createJsonRpcErrorResponse(requestId, A2A_JSON_RPC_ERRORS.INTERNAL_ERROR, 'Internal error'),
      )
      return
    }

    if (response.destroyed || response.writableEnded || signal.aborted) return

    response.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    activeSseResponses.add(response)

    const sendFrame = (payload: A2AJsonRpcResponse): void => {
      if (response.destroyed || response.writableEnded) return
      response.write(formatSseDataEvent(payload))
    }

    const listener = (event: A2AStreamEvent): void => {
      sendFrame({ jsonrpc: '2.0', id: requestId, result: event })
    }
    prepared.record.subscribers.add(listener)

    try {
      await runExecutor(
        prepared.record,
        params.message,
        prepared.isResume,
        signal,
        params.historyLength,
      )
    }
    catch (error) {
      if (error instanceof A2AProtocolError) {
        sendFrame(createJsonRpcErrorResponse(requestId, error.code, error.message, error.data))
      }
      else {
        sendFrame(
          createJsonRpcErrorResponse(
            requestId,
            A2A_JSON_RPC_ERRORS.INTERNAL_ERROR,
            'Internal error',
          ),
        )
      }
    }
    finally {
      prepared.record.subscribers.delete(listener)
      activeSseResponses.delete(response)
      if (!response.destroyed && !response.writableEnded) {
        response.end()
      }
    }
  }

  const resolveExpectedToken = (): string => {
    const candidate = options.getToken ? options.getToken() : options.token
    return typeof candidate === 'string' ? candidate : ''
  }

  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const pathname = (request.url ?? '').split('?')[0] ?? ''

    if (pathname === A2A_WELL_KNOWN_AGENT_CARD_PATH || pathname === A2A_LEGACY_AGENT_CARD_PATH) {
      if (request.method !== 'GET') {
        writeJson(
          response,
          405,
          createJsonRpcErrorResponse(null, A2A_JSON_RPC_ERRORS.SERVER_ERROR, 'Method not allowed'),
        )
        return
      }
      if (requireAuthForAgentCard && !verifyBearerAuth(request.headers.authorization, resolveExpectedToken())) {
        writeJson(
          response,
          401,
          createJsonRpcErrorResponse(null, A2A_JSON_RPC_ERRORS.SERVER_ERROR, 'Unauthorized'),
        )
        return
      }
      try {
        writeJson(response, 200, resolveCard())
      }
      catch {
        log('A2A agent card validation failed')
        writeJson(
          response,
          500,
          createJsonRpcErrorResponse(null, A2A_JSON_RPC_ERRORS.INTERNAL_ERROR, 'Internal error'),
        )
      }
      return
    }

    if (pathname !== rpcPath) {
      writeJson(
        response,
        404,
        createJsonRpcErrorResponse(null, A2A_JSON_RPC_ERRORS.SERVER_ERROR, 'Not found'),
      )
      return
    }

    if (request.method !== 'POST') {
      writeJson(
        response,
        405,
        createJsonRpcErrorResponse(null, A2A_JSON_RPC_ERRORS.SERVER_ERROR, 'Method not allowed'),
      )
      return
    }

    if (!verifyBearerAuth(request.headers.authorization, resolveExpectedToken())) {
      writeJson(
        response,
        401,
        createJsonRpcErrorResponse(null, A2A_JSON_RPC_ERRORS.SERVER_ERROR, 'Unauthorized'),
      )
      return
    }

    const controller = new AbortController()
    const abort = (): void => controller.abort()
    request.once('aborted', abort)
    response.once('close', () => {
      if (!response.writableEnded) abort()
    })

    void (async () => {
      let raw: string
      try {
        raw = await readBoundedBody(request, maxBodyBytes)
      }
      catch (error) {
        if (error instanceof PayloadTooLargeError) {
          writeJson(
            response,
            413,
            createJsonRpcErrorResponse(
              null,
              A2A_JSON_RPC_ERRORS.SERVER_ERROR,
              'Request body too large',
            ),
            true,
          )
          response.once('finish', () => request.destroy())
          return
        }
        writeJson(
          response,
          400,
          createJsonRpcErrorResponse(null, A2A_JSON_RPC_ERRORS.SERVER_ERROR, 'Bad request'),
        )
        return
      }

      const parsed = parseA2AJsonRpcRequest(raw, maxBodyBytes)
      if ('failure' in parsed) {
        writeJson(response, parsed.tooLarge ? 413 : 200, parsed.failure)
        return
      }

      if (parsed.request.method === 'tasks/sendSubscribe') {
        await writeSseStream(parsed.request.id, parsed.request.params, response, controller.signal)
        return
      }

      const rpcResponse = await dispatchA2ARequest(
        parsed.request,
        {
          sendTask: async (params, signal) => {
            const prepared = store.prepareSend(params)
            return await runExecutor(
              prepared.record,
              params.message,
              prepared.isResume,
              signal,
              params.historyLength,
            )
          },
          getTask: async params => store.get(params),
          cancelTask: async params => store.cancel(params),
        },
        controller.signal,
      )
      writeJson(response, 200, rpcResponse)
    })()
  })

  return new Promise<A2AServerHandle>((resolve, reject) => {
    const onError = (error: Error): void => reject(error)
    server.once('error', onError)
    server.listen(options.port ?? 0, host, () => {
      server.removeListener('error', onError)
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : (options.port ?? 0)
      const origin = `http://${host}:${port}`
      const url = `${origin}${rpcPath}`
      boundContext = { origin, url, port }

      try {
        resolveCard()
      }
      catch (error) {
        server.close()
        reject(error)
        return
      }

      log(`A2A server listening on ${host}:${port}`)
      resolve({
        origin,
        url,
        agentCardUrl: `${origin}${A2A_WELL_KNOWN_AGENT_CARD_PATH}`,
        port,
        close: () => {
          if (closePromise) return closePromise
          closing = true
          store.abortAll()
          for (const sseResponse of activeSseResponses) {
            if (!sseResponse.destroyed && !sseResponse.writableEnded) {
              sseResponse.end()
            }
          }
          activeSseResponses.clear()
          closePromise = new Promise<void>((resolveClose) => {
            server.close(() => resolveClose())
            server.closeAllConnections()
          })
          return closePromise
        },
      })
    })
  })
}
