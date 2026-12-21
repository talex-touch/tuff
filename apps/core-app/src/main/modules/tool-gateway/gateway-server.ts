import type { IncomingMessage, Server } from 'node:http'
import type { AgentToolOrigin } from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import type { StableToolErrorCode, StableToolErrorProjection } from '../ai/tool-error-projection'
import type { ToolCallPlan, ToolDefinition, ToolResult, ToolRisk } from './tool-registry'
import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:http'
import {
  describeToolFailure,
  projectToolError,
  projectToolErrorCode
} from '../ai/tool-error-projection'
import { isRememberable } from './tool-registry'
import { createLogger } from '../../utils/logger'

const gatewayLog = createLogger('agent-tools')

/**
 * Bodies larger than this are refused outright rather than buffered.
 * Covers a worst-case JSON-escaped 512 KiB `tuff_render_sandbox_ui` spec
 * (~1.05 MiB escaped string + JSON envelope overhead) while keeping a hard DoS
 * ceiling on loopback invocations.
 */
const MAX_BODY_BYTES = 1536 * 1024
/** Upper bound on distinct conversation approval buckets kept in memory (LRU evicted). */
const DEFAULT_MAX_CONVERSATION_APPROVAL_BUCKETS = 256
/** Upper bound on remembered approval keys stored within a single bucket. */
const DEFAULT_MAX_APPROVALS_PER_BUCKET = 512

export interface ConfirmationRequest {
  callId: string
  tool: string
  risk: ToolDefinition['risk']
  summary: string
  input: string
  origin?: AgentToolOrigin
}

export interface ConfirmationDecision {
  approved: boolean
  remember: boolean
}

/**
 * Thrown when there is nobody to ask. Distinct from a denial on purpose: a
 * caller that reports "the user said no" when no prompt was ever shown is
 * lying to its model, and the two cases need different words.
 */
export class ToolConfirmationUnavailableError extends Error {
  constructor(message = 'No confirmation surface is on screen') {
    super(message)
    this.name = 'ToolConfirmationUnavailableError'
  }
}

type AgentToolAuditBase = {
  schema: 'agent-tool-audit/v1'
  callId: string
  toolId: string
  risk: ToolRisk | 'unknown'
}

export type AgentToolAuditEvent =
  | (AgentToolAuditBase & { phase: 'call' })
  | (AgentToolAuditBase & {
      phase: 'decision'
      decision: 'approved' | 'denied' | 'remembered' | 'failed' | 'not-required'
    })
  | (AgentToolAuditBase & {
      phase: 'result'
      status: 'success' | 'error'
      durationMs: number
      code: StableToolErrorCode | 'TOOL_OK'
    })

export interface ToolGatewayOptions {
  tools: Map<string, ToolDefinition>
  /** Asks the user; resolving `approved: false` denies the call. */
  confirm: (request: ConfirmationRequest, signal: AbortSignal) => Promise<ConfirmationDecision>
  /** Fixed diagnostics only; raw args, summaries and native errors are forbidden. */
  onLog?: (message: string) => void
  /** Receives only the versioned, strict audit projection. Sink failures are ignored. */
  onAudit?: (event: AgentToolAuditEvent) => void
  /** Optional bounded LRU capacity for per-conversation approval buckets (default 256). */
  maxConversationApprovalBuckets?: number
  /** Optional per-bucket remembered-approval cap (default 512). */
  maxApprovalsPerBucket?: number
}

export interface ToolGatewayScopeRuntime {
  token: string
  release: () => void
}

interface ActiveGatewayScope {
  token: string
  origin: AgentToolOrigin
  active: Set<AbortController>
}

export interface ToolGatewayHandle {
  url: string
  token: string
  /** Revocation refuses new calls and cancels this turn's pending confirmation waits. */
  scope: (origin: AgentToolOrigin) => ToolGatewayScopeRuntime
  /** Clears remembered approvals — call when a new conversation starts. */
  resetSessionApprovals: () => void
  /** Evicts remembered approvals for a single conversation on teardown. */
  evictConversationApprovals?: (conversationId: string) => void
  close: () => Promise<void>
}

export function constantTimeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  // `timingSafeEqual` throws on length mismatch, which is itself a leak-free
  // signal — the lengths are fixed for our own tokens.
  return left.length === right.length && timingSafeEqual(left, right)
}

class RequestBodyTooLargeError extends Error {
  constructor() {
    super('Request body too large')
    this.name = 'RequestBodyTooLargeError'
  }
}

async function readBody(request: IncomingMessage): Promise<string> {
  const declaredLength = Number(request.headers['content-length'])
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    throw new RequestBodyTooLargeError()
  }

  return await new Promise<string>((resolveBody, rejectBody) => {
    const chunks: Buffer[] = []
    let size = 0
    let settled = false

    const cleanup = (): void => {
      request.removeListener('data', onData)
      request.removeListener('end', onEnd)
      request.removeListener('error', onError)
      request.removeListener('aborted', onAborted)
    }

    const onData = (chunk: Buffer | string): void => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      if (size > MAX_BODY_BYTES) {
        settled = true
        cleanup()
        request.pause()
        rejectBody(new RequestBodyTooLargeError())
        return
      }
      chunks.push(buf)
    }

    const onEnd = (): void => {
      if (settled) return
      settled = true
      cleanup()
      resolveBody(Buffer.concat(chunks, size).toString('utf8'))
    }

    const onError = (error: Error): void => {
      if (settled) return
      settled = true
      cleanup()
      rejectBody(error)
    }

    const onAborted = (): void => {
      if (settled) return
      settled = true
      cleanup()
      rejectBody(new Error('Request aborted'))
    }

    request.on('data', onData)
    request.once('end', onEnd)
    request.once('error', onError)
    request.once('aborted', onAborted)
  })
}

export const PI_TOOL_CALL_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/

const MAX_AUDIT_DURATION_MS = 24 * 60 * 60 * 1000

function normalizeCallId(value: unknown): string {
  return typeof value === 'string' && PI_TOOL_CALL_ID_PATTERN.test(value) ? value : randomUUID()
}

function normalizeStaticToolId(value: unknown): string {
  return typeof value === 'string' && PI_TOOL_CALL_ID_PATTERN.test(value) ? value : 'unknown'
}

function boundDurationMs(startedAt: number): number {
  const duration = Date.now() - startedAt
  if (!Number.isFinite(duration) || duration <= 0) return 0
  return Math.min(Math.floor(duration), MAX_AUDIT_DURATION_MS)
}

function safeLog(options: ToolGatewayOptions, message: string): void {
  try {
    options.onLog?.(message)
  } catch {
    // Diagnostics are fail-soft and never change the tool result.
  }
}

function emitAudit(options: ToolGatewayOptions, event: AgentToolAuditEvent): void {
  try {
    options.onAudit?.(event)
  } catch {
    safeLog(options, 'Agent tool audit sink failed')
  }
}

function projectedFailure(projection: StableToolErrorProjection): ToolResult {
  return { output: projection.message, isError: true, code: projection.code }
}

const CALL_ABORTED = Symbol('agent-tool-call-aborted')

function waitForActiveCall<T>(
  operation: Promise<T>,
  signal: AbortSignal
): Promise<T | typeof CALL_ABORTED> {
  return new Promise((resolve, reject) => {
    let settled = false

    const cleanup = (): void => signal.removeEventListener('abort', onAbort)
    const settle = (result: T | typeof CALL_ABORTED): void => {
      if (settled) return
      settled = true
      cleanup()
      resolve(result)
    }
    const fail = (error: unknown): void => {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    const onAbort = (): void => settle(CALL_ABORTED)

    signal.addEventListener('abort', onAbort, { once: true })
    void operation.then(settle, fail)
    // Adding a listener to an already-aborted signal does not dispatch it.
    if (signal.aborted) onAbort()
  })
}

/**
 * A loopback HTTP endpoint the `pi` extension calls to run Tuff-owned tools.
 *
 * Tools execute in *this* process, never in the agent's: the extension is a
 * thin forwarder, so every call passes through the confirmation gate below and
 * the agent never holds the capability itself. The listener binds 127.0.0.1
 * and a per-session bearer token, so nothing off-machine — and no other local
 * process without the token — can drive it.
 */
export async function startToolGateway(options: ToolGatewayOptions): Promise<ToolGatewayHandle> {
  const token = randomBytes(32).toString('hex')
  const maxConversationBuckets =
    typeof options.maxConversationApprovalBuckets === 'number' &&
    Number.isInteger(options.maxConversationApprovalBuckets) &&
    options.maxConversationApprovalBuckets > 0
      ? options.maxConversationApprovalBuckets
      : DEFAULT_MAX_CONVERSATION_APPROVAL_BUCKETS
  const maxApprovalsPerBucket =
    typeof options.maxApprovalsPerBucket === 'number' &&
    Number.isInteger(options.maxApprovalsPerBucket) &&
    options.maxApprovalsPerBucket > 0
      ? options.maxApprovalsPerBucket
      : DEFAULT_MAX_APPROVALS_PER_BUCKET
  /** Tools the user chose to stop being asked about, for this session only. */
  const remembered = new Set<string>()
  const conversationApprovals = new Map<string, Set<string>>()
  const conversationActiveScopes = new Map<string, number>()
  const scopes = new Map<string, ActiveGatewayScope>()
  const activeCalls = new Set<AbortController>()
  let closing = false
  let closePromise: Promise<void> | null = null

  const touchConversationBucket = (conversationId: string): Set<string> => {
    const existing = conversationApprovals.get(conversationId)
    if (existing) {
      conversationApprovals.delete(conversationId)
      conversationApprovals.set(conversationId, existing)
      return existing
    }
    const created = new Set<string>()
    conversationApprovals.set(conversationId, created)
    while (conversationApprovals.size > maxConversationBuckets) {
      let evicted = false
      for (const candidateId of conversationApprovals.keys()) {
        if (candidateId === conversationId) continue
        if ((conversationActiveScopes.get(candidateId) ?? 0) === 0) {
          conversationApprovals.delete(candidateId)
          evicted = true
          break
        }
      }
      if (!evicted) {
        const oldest = conversationApprovals.keys().next().value
        if (oldest === undefined || oldest === conversationId) break
        conversationApprovals.delete(oldest)
      }
    }
    return created
  }

  const recordApproval = (bucket: Set<string>, key: string): void => {
    if (bucket.has(key)) {
      bucket.delete(key)
    }
    bucket.add(key)
    while (bucket.size > maxApprovalsPerBucket) {
      const oldest = bucket.values().next().value
      if (oldest === undefined) break
      bucket.delete(oldest)
    }
  }

  const server: Server = createServer((request, response) => {
    const clientAbortController = new AbortController()
    activeCalls.add(clientAbortController)
    const abortClientCall = (): void => clientAbortController.abort()
    let scope: ActiveGatewayScope | undefined
    const abortOnPrematureResponseClose = (): void => {
      if (!response.writableEnded) abortClientCall()
    }

    request.once('aborted', abortClientCall)
    response.once('close', abortOnPrematureResponseClose)
    if (closing) abortClientCall()

    void (async () => {
      let closeConnection = false
      const reply = (status: number, body: unknown): void => {
        if (response.destroyed || response.writableEnded) return
        const payload = JSON.stringify(body)
        response.writeHead(status, {
          'content-type': 'application/json',
          'content-length': Buffer.byteLength(payload),
          ...(closing || closeConnection ? { connection: 'close' } : {})
        })
        response.end(payload)
      }

      if (request.method !== 'POST' || request.url !== '/invoke') {
        reply(404, { error: 'Not found' })
        return
      }

      const authorization = request.headers.authorization ?? ''
      const presented = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
      scope = scopes.get(presented)
      if (!constantTimeEquals(presented, scope?.token ?? token)) {
        reply(401, { error: 'Unauthorized' })
        return
      }
      scope?.active.add(clientAbortController)

      const startedAt = Date.now()
      let callId: string = randomUUID()
      const auditCorrelationId = randomUUID()
      let toolId = 'unknown'
      let risk: ToolRisk | 'unknown' = 'unknown'
      let callAudited = false
      let decisionAudited = false

      const auditCall = (): void => {
        if (callAudited) return
        callAudited = true
        emitAudit(options, {
          schema: 'agent-tool-audit/v1',
          phase: 'call',
          callId: auditCorrelationId,
          toolId,
          risk
        })
      }

      const auditDecision = (
        decision: Extract<AgentToolAuditEvent, { phase: 'decision' }>['decision']
      ): void => {
        if (decisionAudited) return
        auditCall()
        decisionAudited = true
        emitAudit(options, {
          schema: 'agent-tool-audit/v1',
          phase: 'decision',
          callId: auditCorrelationId,
          toolId,
          risk,
          decision
        })
      }

      const finish = (result: ToolResult): void => {
        auditCall()
        if (!decisionAudited) auditDecision('failed')
        const safeResult = result.isError
          ? projectedFailure(projectToolErrorCode(result.code))
          : { output: result.output, isError: false }
        if (safeResult.isError) {
          gatewayLog.warn(`Agent tool call failed: tool=${toolId} code=${safeResult.code}`)
        }
        emitAudit(options, {
          schema: 'agent-tool-audit/v1',
          phase: 'result',
          callId: auditCorrelationId,
          toolId,
          risk,
          status: safeResult.isError ? 'error' : 'success',
          durationMs: boundDurationMs(startedAt),
          code: safeResult.isError ? (safeResult.code ?? 'TOOL_EXECUTION_FAILED') : 'TOOL_OK'
        })
        reply(200, safeResult)
      }

      const finishCancelled = (): void => {
        auditDecision('failed')
        finish(projectedFailure(projectToolErrorCode('TOOL_EXECUTION_ABORTED')))
      }

      let body: { tool?: unknown; callId?: unknown; args?: unknown }
      try {
        const bodyText = await waitForActiveCall(readBody(request), clientAbortController.signal)
        if (bodyText === CALL_ABORTED || closing) {
          finishCancelled()
          return
        }
        const parsedBody: unknown = JSON.parse(bodyText)
        if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody))
          throw new Error()
        body = parsedBody as typeof body
      } catch (error) {
        if (error instanceof RequestBodyTooLargeError) {
          closeConnection = true
        }
        auditDecision('failed')
        finish(projectedFailure(projectToolErrorCode('TOOL_INPUT_INVALID')))
        return
      }

      callId = normalizeCallId(body.callId)
      const requestedTool = typeof body.tool === 'string' ? body.tool : ''
      const tool = requestedTool ? options.tools.get(requestedTool) : undefined
      if (!tool) {
        auditDecision('not-required')
        finish(projectedFailure(projectToolErrorCode('TOOL_NOT_FOUND')))
        return
      }

      toolId = normalizeStaticToolId(tool.name)
      const args =
        body.args && typeof body.args === 'object' && !Array.isArray(body.args)
          ? (body.args as Record<string, unknown>)
          : {}

      if (clientAbortController.signal.aborted || closing) {
        finishCancelled()
        return
      }

      let plan: ToolCallPlan
      try {
        // A forwarding tool decides its own risk per call; the rest are what
        // they declare, remembered under their own name.
        if (tool.classify) {
          const classification = await waitForActiveCall(
            tool.classify(args),
            clientAbortController.signal
          )
          if (classification === CALL_ABORTED || closing) {
            finishCancelled()
            return
          }
          plan = classification
        } else {
          plan = { risk: tool.risk, summary: tool.summarize(args), rememberKey: tool.name }
        }
      } catch (error) {
        risk = tool.risk
        auditDecision('failed')
        gatewayLog.warn(
          `Agent tool classify failed: tool=${tool.name} | ${describeToolFailure(error)}`
        )
        finish(projectedFailure(projectToolError(error)))
        return
      }

      risk = plan.risk
      if (clientAbortController.signal.aborted || closing) {
        finishCancelled()
        return
      }
      auditCall()
      const currentApprovals = scope
        ? conversationApprovals.get(scope.origin.conversationId)
        : remembered
      if (currentApprovals?.has(plan.rememberKey)) {
        if (scope) {
          touchConversationBucket(scope.origin.conversationId)
        }
        auditDecision('remembered')
      } else {
        let decision: ConfirmationDecision | typeof CALL_ABORTED
        try {
          decision = await waitForActiveCall(
            options.confirm(
              {
                callId,
                tool: tool.name,
                risk: plan.risk,
                summary: plan.summary,
                input: JSON.stringify(args, null, 2),
                ...(scope ? { origin: { ...scope.origin, toolCallId: callId } } : {})
              },
              clientAbortController.signal
            ),
            clientAbortController.signal
          )
        } catch (error) {
          auditDecision('failed')
          gatewayLog.warn(
            `Agent tool confirmation failed: tool=${tool.name} | ${describeToolFailure(error)}`
          )
          finish(projectedFailure(projectToolError(error)))
          return
        }

        if (decision === CALL_ABORTED || clientAbortController.signal.aborted || closing) {
          finishCancelled()
          return
        }

        auditDecision(decision.approved ? 'approved' : 'denied')
        if (clientAbortController.signal.aborted || closing) {
          finishCancelled()
          return
        }
        if (!decision.approved) {
          finish(projectedFailure(projectToolErrorCode('TOOL_APPROVAL_DENIED')))
          return
        }
        // Write/execute tools re-ask every time no matter what the user
        // ticked — a single yes must not become a standing grant.
        if (decision.remember && isRememberable(plan.risk)) {
          const targetBucket = scope
            ? touchConversationBucket(scope.origin.conversationId)
            : remembered
          recordApproval(targetBucket, plan.rememberKey)
        }
      }

      if (clientAbortController.signal.aborted || closing) {
        finishCancelled()
        return
      }

      try {
        finish(await tool.execute(args))
      } catch (error) {
        gatewayLog.warn(
          `Agent tool execution threw: tool=${tool.name} | ${describeToolFailure(error)}`
        )
        finish(projectedFailure(projectToolError(error)))
      }
    })().finally(() => {
      activeCalls.delete(clientAbortController)
      scope?.active.delete(clientAbortController)
      request.removeListener('aborted', abortClientCall)
      response.removeListener('close', abortOnPrematureResponseClose)
      if (closing && activeCalls.size === 0) {
        server.closeIdleConnections?.()
      }
    })
  })

  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolveListen()
    })
  })

  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0

  return {
    url: `http://127.0.0.1:${port}/invoke`,
    token,
    scope: (origin) => {
      if (closing) throw new Error('TOOL_GATEWAY_CLOSED')
      const scopedToken = randomBytes(32).toString('hex')
      const conversationId = origin.conversationId
      conversationActiveScopes.set(
        conversationId,
        (conversationActiveScopes.get(conversationId) ?? 0) + 1
      )
      const record = {
        token: scopedToken,
        origin: { ...origin },
        active: new Set<AbortController>()
      }
      scopes.set(scopedToken, record)
      return {
        token: scopedToken,
        release: () => {
          if (!scopes.delete(scopedToken)) return
          for (const controller of record.active) controller.abort()
          const remaining = (conversationActiveScopes.get(conversationId) ?? 1) - 1
          if (remaining <= 0) {
            conversationActiveScopes.delete(conversationId)
            const bucket = conversationApprovals.get(conversationId)
            if (bucket && bucket.size === 0) {
              conversationApprovals.delete(conversationId)
            }
          } else {
            conversationActiveScopes.set(conversationId, remaining)
          }
        }
      }
    },
    resetSessionApprovals: () => {
      remembered.clear()
      conversationApprovals.clear()
    },
    evictConversationApprovals: (conversationId: string) => {
      conversationApprovals.delete(conversationId)
    },
    close: () => {
      if (closePromise) return closePromise

      closing = true
      scopes.clear()
      conversationApprovals.clear()
      conversationActiveScopes.clear()
      let resolveClose!: () => void
      let forceCloseTimer: ReturnType<typeof setTimeout> | undefined
      closePromise = new Promise<void>((resolve) => {
        resolveClose = () => {
          if (forceCloseTimer) clearTimeout(forceCloseTimer)
          resolve()
        }
      })
      for (const controller of activeCalls) controller.abort()
      server.close(resolveClose)
      server.closeIdleConnections?.()
      if (activeCalls.size === 0) {
        server.closeAllConnections?.()
      } else {
        forceCloseTimer = setTimeout(() => {
          server.closeAllConnections?.()
        }, 250)
        forceCloseTimer.unref?.()
      }
      return closePromise
    }
  }
}
