/**
 * Shared contracts, error codes, protocol semver constants, and redaction helpers
 * for Tuffer × Miko integration (Domain 3: L051–L074).
 *
 * Security invariants:
 * - Zero OS Keychain / `safeStorage` usage; secrets stay in `local-secret` AES-256-GCM.
 * - Strict Local-Only classification for Tuffer session links, outbox, and artifacts.
 * - Scheduler decides executor (`AGENTS.md`): never infer third-party CLI execution from model IDs.
 * - Zero plaintext secrets in logs, errors, IM cards, or diagnostics exports.
 */

import type { SessionPermissionLevel } from '@talex-touch/utils/types/session-orchestration'
import { randomUUID } from 'node:crypto'
import { containsCredentialLikeText, containsLocalPathLikeText } from '../sensitive-text'
import {
  redactOrchestrationText,
  redactOrchestrationValue
} from '../../session-orchestration/errors'

export const TUFFER_MIKO_PROTOCOL_VERSIONS = Object.freeze({
  a2a: '1.0.0',
  orchestratorMcp: '1.0.0',
  channelEnvelope: '1.0.0',
  memorySync: '1.0.0',
  persona: '1.0.0',
  tufferLinkRpc: '1.0.0',
  mikobotGateway: '1.0.0'
})

export type TufferMikoContractDomain = keyof typeof TUFFER_MIKO_PROTOCOL_VERSIONS

export const TUFFER_MIKO_MAX_ARTIFACT_READ_BYTES = 64 * 1024
export const TUFFER_MIKO_MAX_REQUEST_BYTES = 256 * 1024

export const TufferMikoErrorCode = {
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  UNAUTHORIZED: 'UNAUTHORIZED',
  HOST_ONLY_CAPABILITY: 'HOST_ONLY_CAPABILITY',
  PERMISSION_ESCALATION_FORBIDDEN: 'PERMISSION_ESCALATION_FORBIDDEN',
  HUMAN_APPROVAL_REQUIRED: 'HUMAN_APPROVAL_REQUIRED',
  SCHEDULER_INVARIANT_VIOLATION: 'SCHEDULER_INVARIANT_VIOLATION',
  CHANNEL_OWNERSHIP_CONFLICT: 'CHANNEL_OWNERSHIP_CONFLICT',
  SECRET_IN_CHAT_FORBIDDEN: 'SECRET_IN_CHAT_FORBIDDEN',
  CREDENTIAL_POLICY_BLOCKED: 'CREDENTIAL_POLICY_BLOCKED',
  TOMBSTONE_RESURRECTION_BLOCKED: 'TOMBSTONE_RESURRECTION_BLOCKED',
  SCOPE_ISOLATION_VIOLATION: 'SCOPE_ISOLATION_VIOLATION',
  PLUGIN_REVISION_DRIFT: 'PLUGIN_REVISION_DRIFT',
  CERTIFICATE_REVOKED: 'CERTIFICATE_REVOKED',
  PROTOCOL_VERSION_INCOMPATIBLE: 'PROTOCOL_VERSION_INCOMPATIBLE',
  ATTACHMENT_REJECTED: 'ATTACHMENT_REJECTED',
  PAIRING_RECEIPT_INVALID: 'PAIRING_RECEIPT_INVALID',
  PAIRING_RECEIPT_EXPIRED: 'PAIRING_RECEIPT_EXPIRED',
  SIGNATURE_INVALID: 'SIGNATURE_INVALID',
  SIGNATURE_EXPIRED: 'SIGNATURE_EXPIRED',
  TRANSPORT_UNAVAILABLE: 'TRANSPORT_UNAVAILABLE',
  RECONCILIATION_REQUIRED: 'RECONCILIATION_REQUIRED',
  DELIVERY_UNKNOWN_NO_AUTORESEND: 'DELIVERY_UNKNOWN_NO_AUTORESEND'
} as const

export type TufferMikoErrorCodeValue =
  (typeof TufferMikoErrorCode)[keyof typeof TufferMikoErrorCode]

export class TufferMikoError extends Error {
  readonly code: TufferMikoErrorCodeValue
  readonly details?: Record<string, unknown>

  constructor(code: TufferMikoErrorCodeValue, message: string, details?: Record<string, unknown>) {
    const safeMessage = redactOrchestrationText(message).text
    super(safeMessage.includes(code) ? safeMessage : `${code}: ${safeMessage}`)
    this.name = 'TufferMikoError'
    this.code = code
    if (details !== undefined) {
      this.details = redactOrchestrationValue(details) as Record<string, unknown>
    }
  }
}

export function isTufferMikoError(error: unknown): error is TufferMikoError {
  return error instanceof TufferMikoError
}

/**
 * Generates an immutable cross-stack correlation ID (`corr_<uuid>`) linking
 * IM ingress -> tuffer-link -> A2A/MCP -> Tuff orchestration -> delivery.
 */
export function createCorrelationId(): string {
  return `corr_${randomUUID()}`
}

export function isCorrelationId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^corr_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
  )
}

export type ImChannelKind =
  | 'feishu'
  | 'weixin'
  | 'wecom'
  | 'qq'
  | 'onebot'
  | 'dingtalk'
  | 'slack'
  | 'discord'
  | 'telegram'
  | 'webhook'
  | 'local'
  | 'email'
  | 'whatsapp'
  | 'matrix'
  | 'signal'
  | 'mattermost'
  | 'msteams'
  | 'linear'

export type ChannelGatewayOrigin = 'tuffer' | 'mikobot'

export type ChannelActorTier = 'guest' | 'admin' | 'member'

export interface ChannelAttachmentDescriptor {
  id: string
  fileName: string
  mimeType: string
  sizeBytes: number
  sha256?: string
  localPath?: string
  artifactId?: string
  transcript?: string
}

export interface ChannelEventEnvelope {
  protocolVersion: string
  correlationId: string
  origin: ChannelGatewayOrigin
  channelType: ImChannelKind
  accountId: string
  eventId: string
  conversationId: string
  threadId?: string
  senderId: string
  senderDisplayName?: string
  isGroup: boolean
  isMentioned: boolean
  groupPolicy?: 'respond' | 'observe' | 'disabled'
  text: string
  attachments?: readonly ChannelAttachmentDescriptor[]
  receivedAt: number
  metadata?: Readonly<Record<string, unknown>>
}

export type TufferTaskState =
  | 'queued'
  | 'leased'
  | 'lease_revoked'
  | 'reconciliation_required'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export type TufferDeliveryState =
  | 'pending'
  | 'sending'
  | 'sent'
  | 'failed'
  | 'unknown'
  | 'suppressed'
  | 'expired'

export interface TufferSessionLinkRecord {
  readonly syncClass: 'local-only'
  readonly tufferConversationId: string
  readonly tuffSessionId: string
  readonly tuffTaskId?: string
  readonly activeRunId?: string
  readonly policyVersion: number
  readonly capability: 'tuff.chat' | 'tuff.lead'
  readonly permissionCeiling: SessionPermissionLevel
  readonly createdAt: number
  readonly updatedAt: number
}

export interface ReconciliationItem {
  id: string
  kind: 'task_reconciliation_required' | 'delivery_unknown'
  tufferConversationId: string
  tuffSessionId?: string
  correlationId?: string
  summary: string
  detectedAt: number
  resolvedAt?: number
  resolution?: 'mark_succeeded' | 'mark_failed' | 'mark_cancelled' | 'mark_sent' | 'suppress'
}

export interface MikoTelemetrySnapshot {
  workingCount: number
  waitingHumanCount: number
  pendingInboxCount: number
  errorCount: number
  reconciliationCount: number
  recentImPulseAt: number
  lastWaveCompletedAt: number
  tufferConnected: boolean
  tufferPaused: boolean
  mikobotConnected: boolean
  activeWorkerNames: readonly string[]
}

export interface ProactiveNudgeEvent {
  id: string
  source: 'cron' | 'heartbeat' | 'local_trigger'
  sourceKey: string
  projectId?: string
  title: string
  summary: string
  severity: 'info' | 'warning' | 'alert'
  actionable: boolean
  correlationId?: string
  createdAt: number
  deepLink?: string
}

export interface SanitizeResult {
  text: string
  hadSecret: boolean
  hadLocalPath: boolean
}

export function sanitizeOutboundText(
  text: string,
  extraSecrets: readonly string[] = [],
  stripLocalPaths = false
): SanitizeResult {
  const hadSecretBefore = containsCredentialLikeText(text)
  const redacted = redactOrchestrationText(text, extraSecrets)
  let output = redacted.text
  const hadLocalPath = containsLocalPathLikeText(output)
  if (stripLocalPaths && hadLocalPath) {
    output = output
      .replace(/file:\/\/[^\s"'`<>]+/gi, '[local-path]')
      .replace(
        /(?<![A-Za-z0-9_])(?:~\/|\.\.?\/|\/(?:Users|home|root|var|tmp|etc|opt)\/)[^\s"'`<>]+/g,
        '[local-path]'
      )
      .replace(/(?<![A-Za-z0-9_])[A-Za-z]:\\[^\s"'`<>]+/g, '[local-path]')
  }
  return {
    text: output,
    hadSecret: hadSecretBefore || redacted.redacted,
    hadLocalPath
  }
}
