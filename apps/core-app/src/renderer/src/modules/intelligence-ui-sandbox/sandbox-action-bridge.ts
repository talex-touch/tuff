import type { SandboxUiActionRisk, SandboxUiDeclaredAction } from '@talex-touch/intelligence-uikit'

export interface SandboxActionInvokeRequest {
  requestId: string
  actionId: string
  args?: Record<string, unknown>
  userActivated: boolean
}

export interface SandboxActionInvokeResult {
  ok: boolean
  requestId: string
  actionId: string
  data?: unknown
  error?: string
  errorCode?:
    | 'NOT_DECLARED'
    | 'NOT_USER_ACTIVATED'
    | 'CONCURRENT_IN_FLIGHT'
    | 'CONFIRMATION_REQUIRED'
    | 'USER_DENIED'
    | 'INVALID_ARGS'
    | 'EXECUTOR_UNAVAILABLE'
    | 'EXECUTION_FAILED'
    | 'TIMED_OUT'
}

export interface SandboxToolAuditEvent {
  schema: 'agent-tool-audit/v1'
  timestamp: string
  source: 'intelligence-ui-sandbox'
  cardTitle: string
  actionId: string
  capability: string
  risk: SandboxUiActionRisk
  decision: 'allowed' | 'denied' | 'blocked'
  reason?: string
  durationMs: number
}

export interface SandboxActionConfirmationRequest {
  action: SandboxUiDeclaredAction
  args: Record<string, unknown>
  cardTitle: string
  /** Always false for `write` and `execute` risks (L032: never allow remember for mutating actions). */
  allowRemember: boolean
}

export interface SandboxActionConfirmationDecision {
  approved: boolean
  remember?: boolean
  reason?: string
}

export interface SandboxActionBridgeOptions {
  cardTitle: string
  declaredActions: readonly SandboxUiDeclaredAction[]
  confirmAction?: (
    req: SandboxActionConfirmationRequest
  ) => Promise<SandboxActionConfirmationDecision> | SandboxActionConfirmationDecision
  executeAction?: (
    action: SandboxUiDeclaredAction,
    args: Record<string, unknown>
  ) => Promise<unknown> | unknown
  onAuditEvent?: (event: SandboxToolAuditEvent) => void
  timeoutMs?: number
}

const DEFAULT_ACTION_TIMEOUT_MS = 15_000
const MAX_RESULT_JSON_BYTES = 64 * 1024
const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

function sanitizeArgs(raw: unknown): Record<string, unknown> | null {
  if (raw === undefined || raw === null) return {}
  if (typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(k)) return null
    out[k] = v
  }
  return out
}

function clampResultPayload(data: unknown): unknown {
  if (data === undefined) return null
  try {
    const serialized = JSON.stringify(data)
    if (typeof serialized !== 'string') return null
    if (serialized.length <= MAX_RESULT_JSON_BYTES) {
      return JSON.parse(serialized)
    }
    return {
      truncated: true,
      preview: serialized.slice(0, 2048),
      originalBytes: serialized.length
    }
  } catch {
    return { truncated: true, preview: String(data).slice(0, 1024) }
  }
}

/**
 * Capability-gated bidirectional action RPC bridge (`window.tuffUI.invokeAction`)
 * enforcing:
 * 1. Explicit spec allowlist (`declaredActions`) validation.
 * 2. Strict `userActivated === true` gate.
 * 3. Risk classification (`read` allows session-remembered consent; `write`/`execute` ALWAYS
 *    require fresh explicit confirmation with `allowRemember: false`).
 * 4. Single-flight concurrency guard + bounded timeout + `agent-tool-audit/v1` logging.
 */
export class SandboxActionBridge {
  private readonly actionMap = new Map<string, SandboxUiDeclaredAction>()
  private readonly rememberedReadActions = new Set<string>()
  private readonly auditLog: SandboxToolAuditEvent[] = []
  private inFlight = false
  private readonly timeoutMs: number

  constructor(private readonly options: SandboxActionBridgeOptions) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS
    for (const action of options.declaredActions) {
      this.actionMap.set(action.id, action)
    }
  }

  getAuditEvents(): readonly SandboxToolAuditEvent[] {
    return this.auditLog
  }

  private recordAudit(
    event: Omit<SandboxToolAuditEvent, 'schema' | 'timestamp' | 'source' | 'cardTitle'>
  ): void {
    const full: SandboxToolAuditEvent = {
      schema: 'agent-tool-audit/v1',
      timestamp: new Date().toISOString(),
      source: 'intelligence-ui-sandbox',
      cardTitle: this.options.cardTitle,
      ...event
    }
    this.auditLog.push(full)
    this.options.onAuditEvent?.(full)
  }

  async invoke(request: SandboxActionInvokeRequest): Promise<SandboxActionInvokeResult> {
    const startedAt = Date.now()
    const action = this.actionMap.get(request.actionId)

    if (!action) {
      this.recordAudit({
        actionId: request.actionId,
        capability: 'undeclared',
        risk: 'execute',
        decision: 'blocked',
        reason: 'Action is not declared in SandboxUiSpec allowlist.',
        durationMs: Date.now() - startedAt
      })
      return {
        ok: false,
        requestId: request.requestId,
        actionId: request.actionId,
        errorCode: 'NOT_DECLARED',
        error: `Action "${request.actionId}" is not declared in this card's action allowlist.`
      }
    }

    if (!request.userActivated) {
      this.recordAudit({
        actionId: action.id,
        capability: action.capability,
        risk: action.risk,
        decision: 'blocked',
        reason: 'Missing transient user activation.',
        durationMs: Date.now() - startedAt
      })
      return {
        ok: false,
        requestId: request.requestId,
        actionId: action.id,
        errorCode: 'NOT_USER_ACTIVATED',
        error: 'invokeAction requires an explicit user gesture (userActivation).'
      }
    }

    const args = sanitizeArgs(request.args)
    if (args === null) {
      this.recordAudit({
        actionId: action.id,
        capability: action.capability,
        risk: action.risk,
        decision: 'blocked',
        reason: 'Invalid or forbidden argument keys.',
        durationMs: Date.now() - startedAt
      })
      return {
        ok: false,
        requestId: request.requestId,
        actionId: action.id,
        errorCode: 'INVALID_ARGS',
        error: 'Action arguments must be a plain JSON object without prototype keys.'
      }
    }

    if (this.inFlight) {
      return {
        ok: false,
        requestId: request.requestId,
        actionId: action.id,
        errorCode: 'CONCURRENT_IN_FLIGHT',
        error: 'Another sandbox action is already in flight.'
      }
    }

    if (!this.options.executeAction) {
      return {
        ok: false,
        requestId: request.requestId,
        actionId: action.id,
        errorCode: 'EXECUTOR_UNAVAILABLE',
        error: 'Host ToolGateway action executor is unavailable.'
      }
    }

    this.inFlight = true
    try {
      const isMutating = action.risk === 'write' || action.risk === 'execute'
      const alreadyRemembered = !isMutating && this.rememberedReadActions.has(action.id)

      if (!alreadyRemembered) {
        if (!this.options.confirmAction) {
          this.recordAudit({
            actionId: action.id,
            capability: action.capability,
            risk: action.risk,
            decision: 'denied',
            reason: 'Confirmation handler is required for gated actions.',
            durationMs: Date.now() - startedAt
          })
          return {
            ok: false,
            requestId: request.requestId,
            actionId: action.id,
            errorCode: 'CONFIRMATION_REQUIRED',
            error: `Host confirmation is required before running ${action.risk} action "${action.id}".`
          }
        }

        const decision = await this.options.confirmAction({
          action,
          args,
          cardTitle: this.options.cardTitle,
          // Strictly forbid remembering consent for write/execute actions (L032 DoD)
          allowRemember: !isMutating
        })

        if (!decision.approved) {
          this.recordAudit({
            actionId: action.id,
            capability: action.capability,
            risk: action.risk,
            decision: 'denied',
            reason: decision.reason ?? 'User denied action confirmation.',
            durationMs: Date.now() - startedAt
          })
          return {
            ok: false,
            requestId: request.requestId,
            actionId: action.id,
            errorCode: 'USER_DENIED',
            error: decision.reason ?? 'User denied action execution.'
          }
        }

        if (!isMutating && decision.remember) {
          this.rememberedReadActions.add(action.id)
        }
      }

      let timeoutHandle: ReturnType<typeof setTimeout> | undefined
      const executionPromise = Promise.resolve().then(() =>
        this.options.executeAction!(action, args)
      )
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          reject(new Error('TIMED_OUT'))
        }, this.timeoutMs)
      })

      try {
        const rawData = await Promise.race([executionPromise, timeoutPromise])
        const data = clampResultPayload(rawData)
        this.recordAudit({
          actionId: action.id,
          capability: action.capability,
          risk: action.risk,
          decision: 'allowed',
          durationMs: Date.now() - startedAt
        })
        return {
          ok: true,
          requestId: request.requestId,
          actionId: action.id,
          data
        }
      } catch (err) {
        const isTimeout = err instanceof Error && err.message === 'TIMED_OUT'
        const message = err instanceof Error ? err.message : String(err)
        this.recordAudit({
          actionId: action.id,
          capability: action.capability,
          risk: action.risk,
          decision: 'blocked',
          reason: isTimeout ? 'Execution timed out.' : message,
          durationMs: Date.now() - startedAt
        })
        return {
          ok: false,
          requestId: request.requestId,
          actionId: action.id,
          errorCode: isTimeout ? 'TIMED_OUT' : 'EXECUTION_FAILED',
          error: isTimeout ? `Action "${action.id}" timed out after ${this.timeoutMs}ms.` : message
        }
      } finally {
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle)
        }
      }
    } finally {
      this.inFlight = false
    }
  }
}
