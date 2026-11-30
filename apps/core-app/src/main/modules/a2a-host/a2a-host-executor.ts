/**
 * A2A task executor bridging incoming A2A tasks onto Tuff's shared
 * confirmation gate (`toolGatewayModule.requestConfirmation`) and local tools.
 *
 * Security invariants:
 * - Never silently auto-approves when confirmation is denied or unavailable.
 * - `ToolConfirmationUnavailableError` transitions the task to `input-required`
 *   (fail-closed, zero execution) so callers know the user must open Tuff.
 * - User denial transitions the task to `failed` (distinct from unavailable).
 * - Only `read`-risk skills may use session-scoped exact-argument remembered
 *   approvals; `write` and `execute` re-ask every single time.
 * - Secret references (`secretRef`) never ask for plaintext over A2A; they
 *   transition to `input-required` directing the user to Tuff's local vault.
 */

import { createHash } from 'node:crypto'
import type { A2AMessage, A2ATaskExecutor } from '@talex-touch/tuff-intelligence'
import { isTerminalTaskState } from '@talex-touch/tuff-intelligence'
import type { ConfirmationDecision, ConfirmationRequest } from '../tool-gateway/gateway-server'
import { ToolConfirmationUnavailableError } from '../tool-gateway/gateway-server'
import type { ToolDefinition } from '../tool-gateway/tool-registry'
import { truncateForModel } from '../tool-gateway/tool-registry'
import type { A2AHostSkillSpec } from './a2a-host-card'

const MAX_PENDING_INTENTS = 256
const SECRET_KEY_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/

export interface A2AHostExecutorDeps {
  resolveSkillSpec: (skillId: string) => A2AHostSkillSpec | null
  isSkillEnabled: (spec: A2AHostSkillSpec) => boolean
  resolveTool: (spec: A2AHostSkillSpec) => ToolDefinition | null
  requestConfirmation: (
    request: Omit<ConfirmationRequest, 'callId'>,
    signal: AbortSignal
  ) => Promise<ConfirmationDecision>
  /**
   * Host-owned secret readiness check. Defaults to fail-closed `false` so
   * untrusted callers can never bypass the local vault `input-required` gate.
   */
  isSecretAvailable?: (keyName: string) => Promise<boolean> | boolean
  rememberedReadApprovals: Set<string>
  onLog?: (message: string) => void
}

interface ParsedTaskIntent {
  skill?: string
  arguments: Record<string, unknown>
  secretRef?: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    )
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null) ?? 'null'
}

function extractIntentFromMessage(message: A2AMessage): ParsedTaskIntent {
  let skill: string | undefined
  let args: Record<string, unknown> = {}
  let secretRef: string | undefined

  for (const part of message.parts) {
    if (part.type !== 'data') continue
    const data = part.data
    if (typeof data.skill === 'string' && data.skill.trim()) {
      skill = data.skill.trim()
    }
    if (isPlainObject(data.arguments)) {
      args = { ...args, ...data.arguments }
    }
    if (isPlainObject(data.input)) {
      args = { ...args, ...data.input }
    }
    if (typeof data.secretRef === 'string' && data.secretRef.trim()) {
      secretRef = data.secretRef.trim()
    }
  }

  return {
    ...(skill ? { skill } : {}),
    arguments: args,
    ...(secretRef ? { secretRef } : {})
  }
}

function agentMessage(text: string, data?: Record<string, unknown>): A2AMessage {
  return {
    role: 'agent',
    parts: data
      ? [
          { type: 'text', text },
          { type: 'data', data }
        ]
      : [{ type: 'text', text }]
  }
}

function missingRequiredArgs(spec: A2AHostSkillSpec, args: Record<string, unknown>): string[] {
  const missing: string[] = []
  for (const field of spec.requiredArgs) {
    const value = args[field]
    if (value === undefined || value === null) {
      missing.push(field)
      continue
    }
    if (typeof value === 'string' && !value.trim()) {
      missing.push(field)
    }
  }
  return missing
}

export function createA2AHostExecutor(deps: A2AHostExecutorDeps): A2ATaskExecutor {
  const pendingIntents = new Map<string, ParsedTaskIntent>()
  const log = deps.onLog ?? ((): void => {})

  const rememberIntent = (taskId: string, intent: ParsedTaskIntent): void => {
    if (!pendingIntents.has(taskId) && pendingIntents.size >= MAX_PENDING_INTENTS) {
      const oldest = pendingIntents.keys().next()
      if (!oldest.done) pendingIntents.delete(oldest.value)
    }
    pendingIntents.set(taskId, intent)
  }

  return async (context): Promise<void> => {
    const taskId = context.task.id
    const incoming = extractIntentFromMessage(context.message)
    const previous = context.isResume ? pendingIntents.get(taskId) : undefined

    const intent: ParsedTaskIntent = {
      skill: incoming.skill ?? previous?.skill,
      arguments: {
        ...(previous?.arguments ?? {}),
        ...incoming.arguments
      },
      secretRef: incoming.secretRef ?? previous?.secretRef
    }

    context.updateStatus('working', agentMessage('Processing A2A task in Tuff host.'), {
      final: false
    })

    if (!intent.skill) {
      rememberIntent(taskId, intent)
      context.updateStatus(
        'input-required',
        agentMessage(
          'Specify a skill identifier in a structured data part (e.g. {"skill":"tuff.search.files","arguments":{"query":"..."}}).',
          {
            reason: 'skill-required',
            requiresUserAction: false
          }
        ),
        { final: true }
      )
      return
    }

    const spec = deps.resolveSkillSpec(intent.skill)
    if (!spec) {
      pendingIntents.delete(taskId)
      context.updateStatus(
        'failed',
        agentMessage(`Unknown A2A skill: ${intent.skill}`, {
          reason: 'unknown-skill',
          skill: intent.skill
        }),
        { final: true }
      )
      return
    }

    if (!deps.isSkillEnabled(spec)) {
      pendingIntents.delete(taskId)
      context.updateStatus(
        'failed',
        agentMessage(`Skill ${spec.id} is disabled in Tuff settings.`, {
          reason: 'skill-disabled',
          skill: spec.id,
          risk: spec.risk
        }),
        { final: true }
      )
      return
    }

    const tool = deps.resolveTool(spec)
    if (!tool) {
      pendingIntents.delete(taskId)
      context.updateStatus(
        'failed',
        agentMessage(`Backing capability for ${spec.id} is currently unavailable.`, {
          reason: 'skill-unavailable',
          skill: spec.id
        }),
        { final: true }
      )
      return
    }

    if (intent.secretRef) {
      if (!SECRET_KEY_PATTERN.test(intent.secretRef)) {
        pendingIntents.delete(taskId)
        context.updateStatus(
          'failed',
          agentMessage('Invalid secretRef key format.', {
            reason: 'invalid-secret-ref',
            skill: spec.id
          }),
          { final: true }
        )
        return
      }
      let secretReady = false
      try {
        secretReady = (await deps.isSecretAvailable?.(intent.secretRef)) === true
      } catch {
        secretReady = false
      }
      if (context.signal.aborted || isTerminalTaskState(context.task.status.state)) {
        pendingIntents.delete(taskId)
        return
      }
      if (!secretReady) {
        rememberIntent(taskId, intent)
        context.updateStatus(
          'input-required',
          agentMessage(
            `Credential ${intent.secretRef} must be provided locally inside Tuff; never send plaintext secrets over A2A chat.`,
            {
              reason: 'secret-input-required',
              skill: spec.id,
              keyName: intent.secretRef,
              handoff: 'tuff-local-vault',
              plaintextInChatForbidden: true
            }
          ),
          { final: true }
        )
        return
      }
    }

    const missing = missingRequiredArgs(spec, intent.arguments)
    if (missing.length > 0) {
      rememberIntent(taskId, intent)
      context.updateStatus(
        'input-required',
        agentMessage(`Missing required input field(s) for ${spec.id}: ${missing.join(', ')}.`, {
          reason: 'missing-input',
          skill: spec.id,
          missingFields: missing
        }),
        { final: true }
      )
      return
    }

    const rememberKey = `${spec.id}:${createHash('sha256')
      .update(stableStringify(intent.arguments))
      .digest('hex')}`

    const alreadyRemembered = spec.risk === 'read' && deps.rememberedReadApprovals.has(rememberKey)

    if (!alreadyRemembered) {
      let decision: ConfirmationDecision
      try {
        decision = await deps.requestConfirmation(
          {
            tool: tool.name,
            risk: spec.risk,
            summary: tool.summarize(intent.arguments),
            input: JSON.stringify(intent.arguments, null, 2)
          },
          context.signal
        )
      } catch (error) {
        if (error instanceof ToolConfirmationUnavailableError) {
          // Fail closed: confirmation surface is unavailable — pause in input-required
          // so the calling agent can ask the user to open Tuff and resume later.
          rememberIntent(taskId, intent)
          context.updateStatus(
            'input-required',
            agentMessage(
              `Tuff confirmation surface is currently unavailable for ${spec.id}. Open Tuff to approve and resume this task.`,
              {
                reason: 'confirmation-unavailable',
                skill: spec.id,
                risk: spec.risk,
                requiresUserAction: true,
                retryable: true
              }
            ),
            { final: true }
          )
          return
        }

        // Fail closed on any unexpected confirmation gate error.
        pendingIntents.delete(taskId)
        log(`A2A confirmation gate failed for skill=${spec.id}`)
        context.updateStatus(
          'failed',
          agentMessage(`Unable to obtain user confirmation for ${spec.id}.`, {
            reason: 'confirmation-error',
            skill: spec.id,
            risk: spec.risk
          }),
          { final: true }
        )
        return
      }

      if (context.signal.aborted || isTerminalTaskState(context.task.status.state)) {
        pendingIntents.delete(taskId)
        if (!isTerminalTaskState(context.task.status.state)) {
          context.updateStatus('canceled', agentMessage('Task canceled before execution.'), {
            final: true
          })
        }
        return
      }

      if (!decision.approved) {
        pendingIntents.delete(taskId)
        context.updateStatus(
          'failed',
          agentMessage(`The user denied ${spec.id}.`, {
            reason: 'confirmation-denied',
            skill: spec.id,
            risk: spec.risk
          }),
          { final: true }
        )
        return
      }

      // Only read-risk approvals may be remembered for the exact argument digest.
      if (decision.remember && spec.risk === 'read') {
        deps.rememberedReadApprovals.add(rememberKey)
      }
    }

    if (context.signal.aborted || isTerminalTaskState(context.task.status.state)) {
      pendingIntents.delete(taskId)
      if (!isTerminalTaskState(context.task.status.state)) {
        context.updateStatus('canceled', agentMessage('Task canceled before execution.'), {
          final: true
        })
      }
      return
    }

    pendingIntents.delete(taskId)

    try {
      const outcome = await tool.execute(intent.arguments)
      if (context.signal.aborted || isTerminalTaskState(context.task.status.state)) {
        return
      }
      const safeOutput = truncateForModel(outcome.output)
      if (outcome.isError) {
        context.updateStatus(
          'failed',
          agentMessage(safeOutput || `${spec.id} failed to execute.`, {
            reason: 'execution-failed',
            skill: spec.id,
            ...(outcome.code ? { code: outcome.code } : {})
          }),
          { final: true }
        )
        return
      }

      context.addArtifact(
        {
          name: spec.id,
          parts: [{ type: 'text', text: safeOutput }],
          metadata: {
            skill: spec.id,
            risk: spec.risk
          }
        },
        { final: true }
      )
      context.updateStatus(
        'completed',
        agentMessage(`Completed ${spec.id}.`, {
          skill: spec.id,
          risk: spec.risk
        }),
        { final: true }
      )
    } catch {
      if (context.signal.aborted || isTerminalTaskState(context.task.status.state)) {
        return
      }
      log(`A2A skill execution threw for skill=${spec.id}`)
      context.updateStatus(
        'failed',
        agentMessage(`${spec.id} failed to run.`, {
          reason: 'execution-error',
          skill: spec.id
        }),
        { final: true }
      )
    }
  }
}
