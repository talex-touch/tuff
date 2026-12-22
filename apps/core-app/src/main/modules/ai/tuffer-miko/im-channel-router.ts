/**
 * L059, L060, L061, L062:
 * - Unified multi-channel IM ingress router (Tuffer 11 adapters × MikoBot 18+ channels)
 *   with exclusive channel sovereignty registry, event dedupe, /pair, and Lead routing.
 * - Human Inbox & `worker_ask` interactive IM approval card router (Feishu, Slack, Discord,
 *   Telegram, Weixin 4-digit OTP fallback) with HMAC-SHA256 signing, admin-only checks,
 *   idempotency, desktop-first invalidation, and `secret-input-required` plaintext ban.
 * - IntelligentUI / OIU IM Digest Renderer (UI/Chart/Form/Widget/SandboxUi -> platform-bounded
 *   Markdown + optional static chart attachment + form action callbacks + deep links).
 * - Multimodal IM attachment ingress (MIME+size allowlist + audio transcription) & crash-safe
 *   `DeliveryOutbox` with progressive paragraph streaming and `unknown` reconciliation.
 */

import type { OrchestrationInboxItem } from '@talex-touch/utils/types/session-orchestration'
import {
  SANDBOX_UI_RESULT_PREFIX,
  type SandboxUiSpec
} from '@talex-touch/utils/intelligence/intelligence-ui'
import {
  CHART_RESULT_PREFIX,
  FORM_RESULT_PREFIX,
  UI_RESULT_PREFIX,
  WIDGET_RESULT_PREFIX
} from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import { Buffer } from 'node:buffer'
import {
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  randomUUID,
  timingSafeEqual
} from 'node:crypto'
import {
  createCorrelationId,
  sanitizeOutboundText,
  TufferMikoError,
  TufferMikoErrorCode,
  type ChannelActorTier,
  type ChannelAttachmentDescriptor,
  type ChannelEventEnvelope,
  type ChannelGatewayOrigin,
  type ImChannelKind,
  type TufferDeliveryState
} from './types'

/* -------------------------------------------------------------------------- */
/* L059: Unified Multi-Channel IM Sovereignty & Lead Ingress Router           */
/* -------------------------------------------------------------------------- */

export interface ChannelOwnershipEntry {
  channelType: ImChannelKind
  accountId: string
  owner: ChannelGatewayOrigin
  registeredAt: number
}

export interface PairedAdminRecord {
  channelType: ImChannelKind
  accountId: string
  senderId: string
  pairedAt: number
  defaultProjectId?: string
}

export type ImCommandAction =
  | { kind: 'pair'; code: string }
  | { kind: 'project'; projectId: string }
  | { kind: 'status' }
  | { kind: 'cancel'; taskId?: string }
  | { kind: 'steer'; targetSessionId?: string; instruction: string }
  | { kind: 'message'; text: string }

export interface RoutedImIngressResult {
  accepted: boolean
  reason?:
    | 'duplicate_event'
    | 'ownership_conflict'
    | 'group_observe_silenced'
    | 'channel_disabled'
    | 'pair_succeeded'
    | 'pair_failed'
    | 'command_executed'
    | 'routed_to_lead'
    | 'routed_to_guest_sandbox'
  correlationId: string
  actorTier: ChannelActorTier
  projectId?: string
  command?: ImCommandAction
  targetRuntime?: 'tuff-lead' | 'tuff-guest-sandbox'
  replyText?: string
}

export interface LeadIngressHooks {
  onLeadMessage?: (input: {
    envelope: ChannelEventEnvelope
    projectId?: string
    text: string
  }) => Promise<void> | void
  onGuestMessage?: (input: { envelope: ChannelEventEnvelope; text: string }) => Promise<void> | void
  onLeadCommand?: (input: {
    envelope: ChannelEventEnvelope
    projectId?: string
    command: Exclude<ImCommandAction, { kind: 'pair' | 'message' }>
  }) => Promise<string | void> | string | void
}

export function parseImCommand(rawText: string): ImCommandAction {
  const trimmed = rawText.trim()
  const pairMatch = /^\/pair\s+([A-Za-z0-9-]{6,12})$/i.exec(trimmed)
  if (pairMatch) {
    return { kind: 'pair', code: pairMatch[1]!.toUpperCase() }
  }
  const projectMatch = /^\/project\s+([A-Za-z0-9._:/-]{1,80})$/i.exec(trimmed)
  if (projectMatch) {
    return { kind: 'project', projectId: projectMatch[1]! }
  }
  if (/^\/status(?:\s|$)/i.test(trimmed)) {
    return { kind: 'status' }
  }
  const cancelMatch = /^\/cancel(?:\s+([A-Za-z0-9._:-]+))?$/i.exec(trimmed)
  if (cancelMatch) {
    return { kind: 'cancel', taskId: cancelMatch[1] }
  }
  const steerMatch = /^\/steer(?:\s+@([A-Za-z0-9._:-]+))?\s+([\s\S]+)$/i.exec(trimmed)
  if (steerMatch) {
    return {
      kind: 'steer',
      targetSessionId: steerMatch[1],
      instruction: steerMatch[2]!.trim()
    }
  }
  return { kind: 'message', text: trimmed }
}

export class ImChannelSovereigntyRouter {
  private readonly owners = new Map<string, ChannelOwnershipEntry>()
  private readonly seenEvents = new Map<string, number>()
  private readonly pairedAdmins = new Map<string, PairedAdminRecord>()
  private readonly threadProjects = new Map<string, string>()
  private readonly activePairCodes = new Map<
    string,
    { codeHash: Buffer; expiresAt: number; defaultProjectId?: string }
  >()
  private readonly now: () => number

  constructor(
    private readonly hooks: LeadIngressHooks = {},
    options: { now?: () => number } = {}
  ) {
    this.now = options.now ?? (() => Date.now())
  }

  private ownerKey(channelType: ImChannelKind, accountId: string): string {
    return `${channelType}:${accountId}`
  }

  private adminKey(channelType: ImChannelKind, accountId: string, senderId: string): string {
    return `${channelType}:${accountId}:${senderId}`
  }

  /**
   * Registers exclusive ownership for `(channelType, accountId)`. Rejects dual registration
   * across Tuffer and MikoBot fail-closed to prevent double-reply storms.
   */
  claimChannelOwnership(
    channelType: ImChannelKind,
    accountId: string,
    owner: ChannelGatewayOrigin
  ): ChannelOwnershipEntry {
    const key = this.ownerKey(channelType, accountId)
    const existing = this.owners.get(key)
    if (existing && existing.owner !== owner) {
      throw new TufferMikoError(
        TufferMikoErrorCode.CHANNEL_OWNERSHIP_CONFLICT,
        `Channel ${key} is already owned by ${existing.owner}; refusing secondary claim by ${owner}`
      )
    }
    const entry: ChannelOwnershipEntry = {
      channelType,
      accountId,
      owner,
      registeredAt: existing?.registeredAt ?? this.now()
    }
    this.owners.set(key, entry)
    return entry
  }

  releaseChannelOwnership(
    channelType: ImChannelKind,
    accountId: string,
    owner: ChannelGatewayOrigin
  ): boolean {
    const key = this.ownerKey(channelType, accountId)
    const existing = this.owners.get(key)
    if (!existing || existing.owner !== owner) return false
    this.owners.delete(key)
    return true
  }

  listOwnedChannels(): ChannelOwnershipEntry[] {
    return [...this.owners.values()]
  }

  /**
   * Issues a 6-digit numeric or 8-char alphanumeric pairing code stored as SHA-256 digest.
   */
  issuePairingCode(
    options: {
      format?: '6-digit' | '8-char'
      ttlMs?: number
      defaultProjectId?: string
    } = {}
  ): { code: string; expiresAt: number } {
    const format = options.format ?? '6-digit'
    const code =
      format === '6-digit'
        ? String(randomInt(100_000, 1_000_000))
        : randomBytes(5).toString('hex').slice(0, 8).toUpperCase()
    const expiresAt = this.now() + (options.ttlMs ?? 10 * 60 * 1000)
    const codeHash = createHash('sha256').update(code.toUpperCase(), 'utf8').digest()
    const id = randomUUID()
    this.activePairCodes.set(id, {
      codeHash,
      expiresAt,
      defaultProjectId: options.defaultProjectId
    })
    return { code, expiresAt }
  }

  isPairedAdmin(channelType: ImChannelKind, accountId: string, senderId: string): boolean {
    return this.pairedAdmins.has(this.adminKey(channelType, accountId, senderId))
  }

  registerPairedAdmin(record: PairedAdminRecord): void {
    this.pairedAdmins.set(
      this.adminKey(record.channelType, record.accountId, record.senderId),
      record
    )
  }

  bindConversationProject(conversationId: string, projectId: string): void {
    this.threadProjects.set(conversationId, projectId)
  }

  private verifyAndConsumePairCode(presentedCode: string): {
    matched: boolean
    defaultProjectId?: string
  } {
    const nowMs = this.now()
    const presentedDigest = createHash('sha256')
      .update(presentedCode.trim().toUpperCase(), 'utf8')
      .digest()
    let matchedId: string | null = null
    let defaultProjectId: string | undefined

    // Scan all codes with timingSafeEqual without early return to avoid timing leaks.
    for (const [id, entry] of this.activePairCodes.entries()) {
      const equal = timingSafeEqual(presentedDigest, entry.codeHash)
      if (equal && entry.expiresAt > nowMs && matchedId === null) {
        matchedId = id
        defaultProjectId = entry.defaultProjectId
      }
      if (entry.expiresAt <= nowMs) {
        this.activePairCodes.delete(id)
      }
    }

    if (!matchedId) return { matched: false }
    this.activePairCodes.delete(matchedId)
    return { matched: true, defaultProjectId }
  }

  async ingest(rawEnvelope: ChannelEventEnvelope): Promise<RoutedImIngressResult> {
    const correlationId = rawEnvelope.correlationId || createCorrelationId()
    const envelope: ChannelEventEnvelope = { ...rawEnvelope, correlationId }

    // 1. Exclusive sovereignty check
    const ownerEntry = this.owners.get(this.ownerKey(envelope.channelType, envelope.accountId))
    if (ownerEntry && ownerEntry.owner !== envelope.origin) {
      return {
        accepted: false,
        reason: 'ownership_conflict',
        correlationId,
        actorTier: 'guest'
      }
    }

    // 2. Deduplication by (channelType, accountId, eventId)
    const dedupeKey = `${envelope.channelType}:${envelope.accountId}:${envelope.eventId}`
    if (this.seenEvents.has(dedupeKey)) {
      return {
        accepted: false,
        reason: 'duplicate_event',
        correlationId,
        actorTier: this.isPairedAdmin(envelope.channelType, envelope.accountId, envelope.senderId)
          ? 'admin'
          : 'guest'
      }
    }
    this.seenEvents.set(dedupeKey, this.now())
    if (this.seenEvents.size > 4096) {
      const oldest = this.seenEvents.keys().next().value
      if (oldest) this.seenEvents.delete(oldest)
    }

    // 3. Group quiet / observe policy
    if (envelope.groupPolicy === 'disabled') {
      return { accepted: false, reason: 'channel_disabled', correlationId, actorTier: 'guest' }
    }
    if (
      envelope.isGroup &&
      !envelope.isMentioned &&
      (envelope.groupPolicy ?? 'observe') === 'observe'
    ) {
      return {
        accepted: false,
        reason: 'group_observe_silenced',
        correlationId,
        actorTier: 'guest'
      }
    }

    const command = parseImCommand(envelope.text)

    // 4. Unified /pair verification
    if (command.kind === 'pair') {
      const verified = this.verifyAndConsumePairCode(command.code)
      if (!verified.matched) {
        return {
          accepted: false,
          reason: 'pair_failed',
          correlationId,
          actorTier: 'guest',
          command,
          replyText: 'Invalid or expired pairing code.'
        }
      }
      this.registerPairedAdmin({
        channelType: envelope.channelType,
        accountId: envelope.accountId,
        senderId: envelope.senderId,
        pairedAt: this.now(),
        defaultProjectId: verified.defaultProjectId
      })
      if (verified.defaultProjectId) {
        this.threadProjects.set(envelope.conversationId, verified.defaultProjectId)
      }
      return {
        accepted: true,
        reason: 'pair_succeeded',
        correlationId,
        actorTier: 'admin',
        projectId: verified.defaultProjectId,
        command,
        replyText: 'Paired as administrator.'
      }
    }

    const isAdmin = this.isPairedAdmin(envelope.channelType, envelope.accountId, envelope.senderId)
    const adminRec = this.pairedAdmins.get(
      this.adminKey(envelope.channelType, envelope.accountId, envelope.senderId)
    )
    const projectId = this.threadProjects.get(envelope.conversationId) ?? adminRec?.defaultProjectId

    // 5. Non-admin guest isolation: commands & tool execution strictly blocked
    if (!isAdmin) {
      await this.hooks.onGuestMessage?.({
        envelope,
        text: command.kind === 'message' ? command.text : envelope.text
      })
      return {
        accepted: true,
        reason: 'routed_to_guest_sandbox',
        correlationId,
        actorTier: 'guest',
        targetRuntime: 'tuff-guest-sandbox'
      }
    }

    // 6. Paired admin commands -> SessionBus / Lead
    if (command.kind === 'project') {
      this.threadProjects.set(envelope.conversationId, command.projectId)
      const reply = await this.hooks.onLeadCommand?.({
        envelope,
        projectId: command.projectId,
        command
      })
      return {
        accepted: true,
        reason: 'command_executed',
        correlationId,
        actorTier: 'admin',
        projectId: command.projectId,
        command,
        targetRuntime: 'tuff-lead',
        replyText: reply ?? `Bound thread to project ${command.projectId}.`
      }
    }

    if (command.kind === 'status' || command.kind === 'cancel' || command.kind === 'steer') {
      const reply = await this.hooks.onLeadCommand?.({ envelope, projectId, command })
      return {
        accepted: true,
        reason: 'command_executed',
        correlationId,
        actorTier: 'admin',
        projectId,
        command,
        targetRuntime: 'tuff-lead',
        replyText: reply ?? `Executed /${command.kind}.`
      }
    }

    // 7. Paired admin natural language -> Tuff Lead
    await this.hooks.onLeadMessage?.({ envelope, projectId, text: command.text })
    return {
      accepted: true,
      reason: 'routed_to_lead',
      correlationId,
      actorTier: 'admin',
      projectId,
      command,
      targetRuntime: 'tuff-lead'
    }
  }
}

/* -------------------------------------------------------------------------- */
/* L060: Human Inbox & worker_ask Interactive IM Approval Card Router         */
/* -------------------------------------------------------------------------- */

export type ApprovalCardChannel = 'feishu' | 'slack' | 'discord' | 'telegram' | 'weixin'

export interface ImApprovalActionDescriptor {
  actionId: string
  label: string
  style: 'primary' | 'danger' | 'default'
  token: string
  otpCode?: string
}

export interface RenderedImApprovalCard {
  itemId: string
  kind: OrchestrationInboxItem['kind'] | 'secret_input_required'
  channel: ApprovalCardChannel
  plaintextInChatForbidden: boolean
  summary: string
  actions: ImApprovalActionDescriptor[]
  platformPayload: Record<string, unknown>
  expiresAt: number
}

export interface ImApprovalCallbackInput {
  channel: ApprovalCardChannel
  accountId: string
  senderId: string
  itemId: string
  actionId?: string
  token?: string
  textReply?: string
  secretValueAttempt?: string
}

export interface ImApprovalCallbackResult {
  accepted: boolean
  status:
    | 'settled'
    | 'already_settled'
    | 'forbidden_non_admin'
    | 'invalid_signature'
    | 'expired'
    | 'secret_in_chat_forbidden'
    | 'unknown_item'
  decision?: 'approve' | 'deny' | 'answer' | 'extend_budget'
  answerText?: string
  updatedCardSummary?: string
}

export interface HumanInboxResolutionBridge {
  resolvePermissionApproval(itemId: string, approved: boolean): Promise<void> | void
  answerQuestion(itemId: string, answer: string): Promise<void> | void
  extendBudget(itemId: string, approved: boolean): Promise<void> | void
}

interface TrackedApprovalCard {
  itemId: string
  kind: OrchestrationInboxItem['kind'] | 'secret_input_required'
  channel: ApprovalCardChannel
  expiresAt: number
  settled: boolean
  settledBy?: 'im' | 'desktop'
  settledLabel?: string
  actionsById: Map<string, { label: string; token: string; otpCode?: string }>
  optionsByIndex: Map<number, string>
  otpCode?: string
}

export class ImApprovalCardRouter {
  private readonly hmacSecret: Buffer
  private readonly cards = new Map<string, TrackedApprovalCard>()
  private readonly now: () => number

  constructor(
    private readonly options: {
      hmacSecret?: Buffer
      isAdmin: (channel: ApprovalCardChannel, accountId: string, senderId: string) => boolean
      inboxBridge: HumanInboxResolutionBridge
      cardTtlMs?: number
      now?: () => number
    }
  ) {
    this.hmacSecret = options.hmacSecret ?? randomBytes(32)
    this.now = options.now ?? (() => Date.now())
  }

  private signAction(itemId: string, actionId: string, expiresAt: number): string {
    const payload = `${itemId}|${actionId}|${expiresAt}`
    const sig = createHmac('sha256', this.hmacSecret).update(payload, 'utf8').digest('hex')
    return `${expiresAt}.${sig}`
  }

  private verifyActionToken(
    itemId: string,
    actionId: string,
    token: string
  ): 'ok' | 'expired' | 'invalid' {
    const parts = token.split('.')
    if (parts.length !== 2) return 'invalid'
    const expiresAt = Number(parts[0])
    const presentedSig = parts[1]!
    if (!Number.isFinite(expiresAt) || !/^[a-f0-9]{64}$/.test(presentedSig)) return 'invalid'
    const expectedSig = createHmac('sha256', this.hmacSecret)
      .update(`${itemId}|${actionId}|${expiresAt}`, 'utf8')
      .digest('hex')
    const equal = timingSafeEqual(Buffer.from(presentedSig, 'hex'), Buffer.from(expectedSig, 'hex'))
    if (!equal) return 'invalid'
    if (expiresAt <= this.now()) return 'expired'
    return 'ok'
  }

  /**
   * Renders a Human Inbox item (or `secret_input_required`) into a redacted, HMAC-signed
   * native interactive card for Feishu/Slack/Discord/Telegram or Weixin 4-digit OTP fallback.
   */
  renderApprovalCard(input: {
    itemId: string
    kind: OrchestrationInboxItem['kind'] | 'secret_input_required'
    channel: ApprovalCardChannel
    title: string
    summary: string
    riskLevel?: 'read' | 'write' | 'execute'
    questionOptions?: readonly string[]
    extraSecrets?: readonly string[]
  }): RenderedImApprovalCard {
    const expiresAt = this.now() + (this.options.cardTtlMs ?? 15 * 60 * 1000)
    const safeTitle = sanitizeOutboundText(input.title, input.extraSecrets, true).text
    const safeSummary = sanitizeOutboundText(input.summary, input.extraSecrets, true).text

    // Hard security invariant: secret-input-required MUST NEVER solicit plaintext in IM chat.
    if (input.kind === 'secret_input_required') {
      const cardText = `[Desktop Vault Required] ${safeTitle}\n${safeSummary}\nPlease open Tuff Desktop Vault to authorize this secret. Never paste secrets in chat.`
      const tracked: TrackedApprovalCard = {
        itemId: input.itemId,
        kind: 'secret_input_required',
        channel: input.channel,
        expiresAt,
        settled: false,
        actionsById: new Map(),
        optionsByIndex: new Map()
      }
      this.cards.set(input.itemId, tracked)
      return {
        itemId: input.itemId,
        kind: 'secret_input_required',
        channel: input.channel,
        plaintextInChatForbidden: true,
        summary: cardText,
        actions: [],
        platformPayload: this.buildPlatformPayload(input.channel, safeTitle, cardText, []),
        expiresAt
      }
    }

    const actions: ImApprovalActionDescriptor[] = []
    const optionsByIndex = new Map<number, string>()
    const weixinOtp = input.channel === 'weixin' ? String(randomInt(1000, 10_000)) : undefined

    if (input.kind === 'permission_approval' || input.kind === 'budget_escalation') {
      const approveId = input.kind === 'permission_approval' ? 'approve' : 'extend_budget'
      actions.push(
        {
          actionId: approveId,
          label: input.kind === 'permission_approval' ? 'Approve' : 'Approve Budget',
          style: 'primary',
          token: this.signAction(input.itemId, approveId, expiresAt),
          otpCode: weixinOtp
        },
        {
          actionId: 'deny',
          label: 'Deny',
          style: 'danger',
          token: this.signAction(input.itemId, 'deny', expiresAt),
          otpCode: weixinOtp
        }
      )
      optionsByIndex.set(1, approveId)
      optionsByIndex.set(2, 'deny')
    } else {
      const opts = input.questionOptions?.length ? input.questionOptions : ['Confirm', 'Skip']
      opts.slice(0, 6).forEach((opt, idx) => {
        const cleanOpt = sanitizeOutboundText(opt, input.extraSecrets).text
        const actionId = `opt_${idx + 1}`
        actions.push({
          actionId,
          label: cleanOpt,
          style: idx === 0 ? 'primary' : 'default',
          token: this.signAction(input.itemId, actionId, expiresAt),
          otpCode: weixinOtp
        })
        optionsByIndex.set(idx + 1, actionId)
      })
    }

    const tracked: TrackedApprovalCard = {
      itemId: input.itemId,
      kind: input.kind,
      channel: input.channel,
      expiresAt,
      settled: false,
      actionsById: new Map(
        actions.map((a) => [a.actionId, { label: a.label, token: a.token, otpCode: a.otpCode }])
      ),
      optionsByIndex,
      otpCode: weixinOtp
    }
    this.cards.set(input.itemId, tracked)

    const bodyText =
      input.channel === 'weixin'
        ? `${safeTitle}\n${safeSummary}\n${actions
            .map((a, i) => `${i + 1}. ${a.label}`)
            .join('\n')}\nReply "<number> ${weixinOtp}" to confirm.`
        : `${safeTitle}\n${safeSummary}`

    return {
      itemId: input.itemId,
      kind: input.kind,
      channel: input.channel,
      plaintextInChatForbidden: false,
      summary: bodyText,
      actions,
      platformPayload: this.buildPlatformPayload(input.channel, safeTitle, bodyText, actions),
      expiresAt
    }
  }

  private buildPlatformPayload(
    channel: ApprovalCardChannel,
    title: string,
    body: string,
    actions: ImApprovalActionDescriptor[]
  ): Record<string, unknown> {
    if (channel === 'feishu') {
      return {
        msg_type: 'interactive',
        card: {
          header: { title: { tag: 'plain_text', content: title } },
          elements: [
            { tag: 'markdown', content: body },
            ...(actions.length
              ? [
                  {
                    tag: 'action',
                    actions: actions.map((a) => ({
                      tag: 'button',
                      text: { tag: 'plain_text', content: a.label },
                      type:
                        a.style === 'danger'
                          ? 'danger'
                          : a.style === 'primary'
                            ? 'primary'
                            : 'default',
                      value: { actionId: a.actionId, token: a.token }
                    }))
                  }
                ]
              : [])
          ]
        }
      }
    }
    if (channel === 'slack') {
      return {
        blocks: [
          { type: 'header', text: { type: 'plain_text', text: title.slice(0, 150) } },
          { type: 'section', text: { type: 'mrkdwn', text: body } },
          ...(actions.length
            ? [
                {
                  type: 'actions',
                  elements: actions.map((a) => ({
                    type: 'button',
                    text: { type: 'plain_text', text: a.label },
                    style: a.style === 'default' ? undefined : a.style,
                    action_id: a.actionId,
                    value: a.token
                  }))
                }
              ]
            : [])
        ]
      }
    }
    if (channel === 'discord') {
      return {
        content: `**${title}**\n${body}`,
        components: actions.length
          ? [
              {
                type: 1,
                components: actions.map((a) => ({
                  type: 2,
                  label: a.label,
                  style: a.style === 'danger' ? 4 : a.style === 'primary' ? 1 : 2,
                  custom_id: `${a.actionId}:${a.token.slice(0, 80)}`
                }))
              }
            ]
          : []
      }
    }
    if (channel === 'telegram') {
      return {
        text: `*${title}*\n${body}`,
        parse_mode: 'Markdown',
        reply_markup: actions.length
          ? {
              inline_keyboard: [
                actions.map((a) => ({
                  text: a.label,
                  callback_data: `${a.actionId}:${a.token.slice(0, 48)}`
                }))
              ]
            }
          : undefined
      }
    }
    // Weixin plain-text OTP fallback
    return {
      msgtype: 'text',
      text: { content: body }
    }
  }

  /**
   * Invalidates an active IM card when the user already resolved the item on Tuff Desktop.
   */
  markSettledFromDesktop(itemId: string, label = 'Settled on desktop'): boolean {
    const tracked = this.cards.get(itemId)
    if (!tracked || tracked.settled) return false
    tracked.settled = true
    tracked.settledBy = 'desktop'
    tracked.settledLabel = label
    return true
  }

  async handleCallback(input: ImApprovalCallbackInput): Promise<ImApprovalCallbackResult> {
    const tracked = this.cards.get(input.itemId)
    if (!tracked) {
      return { accepted: false, status: 'unknown_item' }
    }
    if (tracked.kind === 'secret_input_required' || input.secretValueAttempt) {
      return { accepted: false, status: 'secret_in_chat_forbidden' }
    }
    if (!this.options.isAdmin(input.channel, input.accountId, input.senderId)) {
      return { accepted: false, status: 'forbidden_non_admin' }
    }
    if (tracked.settled) {
      return {
        accepted: false,
        status: 'already_settled',
        updatedCardSummary: `Already settled (${tracked.settledLabel ?? tracked.settledBy ?? 'resolved'}).`
      }
    }
    if (tracked.expiresAt <= this.now()) {
      return { accepted: false, status: 'expired' }
    }

    let resolvedActionId = input.actionId
    if (input.channel === 'weixin' && input.textReply) {
      const m = /^\s*(\d+)\s+(\d{4})\s*$/.exec(input.textReply)
      if (!m || !tracked.otpCode) {
        return { accepted: false, status: 'invalid_signature' }
      }
      const otpMatches = timingSafeEqual(
        Buffer.from(m[2]!, 'utf8'),
        Buffer.from(tracked.otpCode, 'utf8')
      )
      if (!otpMatches) {
        return { accepted: false, status: 'invalid_signature' }
      }
      resolvedActionId = tracked.optionsByIndex.get(Number(m[1]))
      if (!resolvedActionId) {
        return { accepted: false, status: 'invalid_signature' }
      }
    } else {
      if (!resolvedActionId || !input.token) {
        return { accepted: false, status: 'invalid_signature' }
      }
      const verified = this.verifyActionToken(input.itemId, resolvedActionId, input.token)
      if (verified === 'expired') return { accepted: false, status: 'expired' }
      if (verified === 'invalid') return { accepted: false, status: 'invalid_signature' }
    }

    const actionMeta = tracked.actionsById.get(resolvedActionId)
    if (!actionMeta) {
      return { accepted: false, status: 'invalid_signature' }
    }

    tracked.settled = true
    tracked.settledBy = 'im'
    tracked.settledLabel = actionMeta.label

    if (tracked.kind === 'permission_approval') {
      const approved = resolvedActionId === 'approve'
      await this.options.inboxBridge.resolvePermissionApproval(input.itemId, approved)
      return {
        accepted: true,
        status: 'settled',
        decision: approved ? 'approve' : 'deny',
        updatedCardSummary: `Permission ${approved ? 'approved' : 'denied'} via ${input.channel}.`
      }
    }

    if (tracked.kind === 'budget_escalation') {
      const approved = resolvedActionId === 'extend_budget'
      await this.options.inboxBridge.extendBudget(input.itemId, approved)
      return {
        accepted: true,
        status: 'settled',
        decision: approved ? 'extend_budget' : 'deny',
        updatedCardSummary: `Budget escalation ${approved ? 'approved' : 'denied'} via ${input.channel}.`
      }
    }

    await this.options.inboxBridge.answerQuestion(input.itemId, actionMeta.label)
    return {
      accepted: true,
      status: 'settled',
      decision: 'answer',
      answerText: actionMeta.label,
      updatedCardSummary: `Answered "${actionMeta.label}" via ${input.channel}.`
    }
  }
}

/* -------------------------------------------------------------------------- */
/* L061: IntelligentUI / OIU -> IM Channel-Aware Digest Renderer              */
/* -------------------------------------------------------------------------- */

export const IM_CHANNEL_CHAR_LIMITS: Readonly<Record<ApprovalCardChannel, number>> = Object.freeze({
  weixin: 1800,
  discord: 1900,
  slack: 2800,
  telegram: 3800,
  feishu: 4000
})

export interface RenderedImDigest {
  envelopeKind: 'ui' | 'chart' | 'form' | 'widget' | 'sandbox-ui' | 'plain'
  channel: ApprovalCardChannel
  chunks: string[]
  formActions: Array<{ index: number; callbackId: string; label: string }>
  staticChartAttachment?: {
    fileName: string
    mimeType: 'image/svg+xml' | 'image/png'
    content: Buffer
  }
  deepLink?: string
}

const KNOWN_UI_PREFIXES = [
  { prefix: SANDBOX_UI_RESULT_PREFIX, kind: 'sandbox-ui' as const },
  { prefix: UI_RESULT_PREFIX, kind: 'ui' as const },
  { prefix: CHART_RESULT_PREFIX, kind: 'chart' as const },
  { prefix: FORM_RESULT_PREFIX, kind: 'form' as const },
  { prefix: WIDGET_RESULT_PREFIX, kind: 'widget' as const }
]

function stripHtmlToSummaryText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function buildCompactSvgChart(
  title: string,
  series: Array<{ label: string; value: number }>
): Buffer {
  const safeTitle = title.replace(/[<>&"]/g, '')
  const maxVal = Math.max(1, ...series.map((s) => Math.abs(s.value)))
  const width = 480
  const rowH = 26
  const height = 56 + series.length * rowH
  const bars = series
    .slice(0, 12)
    .map((point, idx) => {
      const barW = Math.max(4, Math.round((Math.abs(point.value) / maxVal) * 280))
      const y = 44 + idx * rowH
      const safeLabel = point.label.replace(/[<>&"]/g, '').slice(0, 18)
      return `<text x="12" y="${y + 14}" font-size="12" fill="#334155">${safeLabel}</text><rect x="140" y="${y + 2}" width="${barW}" height="16" rx="4" fill="#6366f1"/><text x="${148 + barW}" y="${y + 14}" font-size="12" fill="#0f172a">${point.value}</text>`
    })
    .join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#ffffff"/><text x="12" y="24" font-size="14" font-weight="bold" fill="#0f172a">${safeTitle}</text>${bars}</svg>`
  return Buffer.from(svg, 'utf8')
}

/**
 * Splits Markdown into chunks respecting `maxChars` without breaking fenced code blocks
 * or individual table rows.
 */
export function splitMarkdownSafely(text: string, maxChars: number): string[] {
  if (text.length <= maxChars) return [text]
  const lines = text.split('\n')
  const chunks: string[] = []
  let current = ''
  let inCodeFence = false
  let fenceHeader = '```'

  for (const line of lines) {
    const trimmed = line.trim()
    const togglesFence = trimmed.startsWith('```')
    const addition = current ? `\n${line}` : line
    const closingBudget = inCodeFence ? 4 : 0

    if (current && current.length + addition.length + closingBudget > maxChars) {
      if (inCodeFence) {
        chunks.push(`${current}\n\`\`\``)
        current = `${fenceHeader}\n${line}`
      } else {
        chunks.push(current)
        current = line
      }
    } else {
      current += addition
    }

    if (togglesFence) {
      inCodeFence = !inCodeFence
      if (inCodeFence) fenceHeader = trimmed
    }

    // Handle single ultra-long line gracefully
    while (current.length > maxChars) {
      chunks.push(current.slice(0, maxChars))
      current = current.slice(maxChars)
    }
  }
  if (current) chunks.push(current)
  return chunks
}

export class IntelligentUiImDigestRenderer {
  render(input: {
    rawPayload: string
    channel: ApprovalCardChannel
    artifactId?: string
    extraSecrets?: readonly string[]
  }): RenderedImDigest {
    const trimmed = input.rawPayload.trim()
    const matched = KNOWN_UI_PREFIXES.find((p) => trimmed.startsWith(p.prefix))
    const maxChars = IM_CHANNEL_CHAR_LIMITS[input.channel]
    const deepLink = input.artifactId ? `tuff://artifact/${input.artifactId}` : undefined

    if (!matched) {
      const clean = sanitizeOutboundText(trimmed, input.extraSecrets).text
      return {
        envelopeKind: 'plain',
        channel: input.channel,
        chunks: splitMarkdownSafely(clean, maxChars),
        formActions: [],
        deepLink
      }
    }

    const jsonBody = trimmed.slice(matched.prefix.length).trim()
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(jsonBody) as Record<string, unknown>
    } catch {
      const fallback = sanitizeOutboundText(
        `[Structured UI summary unavailable; open in Tuff Desktop]${deepLink ? ` ${deepLink}` : ''}`,
        input.extraSecrets
      ).text
      return {
        envelopeKind: matched.kind,
        channel: input.channel,
        chunks: [fallback],
        formActions: [],
        deepLink
      }
    }

    const title = sanitizeOutboundText(
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title
        : 'Interactive Summary',
      input.extraSecrets
    ).text
    const lines: string[] = [`**${title}**`]
    const formActions: Array<{ index: number; callbackId: string; label: string }> = []
    let staticChartAttachment: RenderedImDigest['staticChartAttachment']

    if (matched.kind === 'chart') {
      const rawData = Array.isArray(parsed.data)
        ? parsed.data
        : Array.isArray(parsed.series)
          ? parsed.series
          : []
      const seriesPoints: Array<{ label: string; value: number }> = []
      lines.push('| Label | Value |', '| --- | ---: |')
      for (const item of rawData.slice(0, 12)) {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>
          const label = sanitizeOutboundText(
            String(rec.label ?? rec.name ?? rec.x ?? 'Item'),
            input.extraSecrets
          ).text
          const num = Number(rec.value ?? rec.y ?? 0)
          if (Number.isFinite(num)) {
            seriesPoints.push({ label, value: num })
            lines.push(`| ${label.replace(/\|/g, '/')} | ${num} |`)
          }
        }
      }
      if (seriesPoints.length > 0) {
        staticChartAttachment = {
          fileName: `chart-${randomUUID().slice(0, 8)}.svg`,
          mimeType: 'image/svg+xml',
          content: buildCompactSvgChart(title, seriesPoints)
        }
      }
    } else if (matched.kind === 'form') {
      const fields = Array.isArray(parsed.fields) ? parsed.fields : []
      if (typeof parsed.description === 'string') {
        lines.push(sanitizeOutboundText(parsed.description, input.extraSecrets).text)
      }
      fields.slice(0, 8).forEach((field, idx) => {
        if (field && typeof field === 'object') {
          const f = field as Record<string, unknown>
          const label = sanitizeOutboundText(
            String(f.label ?? f.name ?? `Field ${idx + 1}`),
            input.extraSecrets
          ).text
          const callbackId = `form_${String(f.name ?? idx + 1)}_${randomUUID().slice(0, 6)}`
          formActions.push({ index: idx + 1, callbackId, label })
          lines.push(`${idx + 1}. ${label}`)
        }
      })
      const submitLabel =
        typeof parsed.submitLabel === 'string' && parsed.submitLabel.trim()
          ? sanitizeOutboundText(parsed.submitLabel, input.extraSecrets).text
          : 'Submit'
      formActions.push({
        index: formActions.length + 1,
        callbackId: `form_submit_${randomUUID().slice(0, 6)}`,
        label: submitLabel
      })
    } else if (matched.kind === 'sandbox-ui') {
      const spec = parsed as Partial<SandboxUiSpec>
      if (spec.description) {
        lines.push(sanitizeOutboundText(spec.description, input.extraSecrets).text)
      }
      if (typeof spec.html === 'string' && spec.html.trim()) {
        const plain = sanitizeOutboundText(
          stripHtmlToSummaryText(spec.html),
          input.extraSecrets
        ).text
        if (plain) lines.push(plain.slice(0, 600))
      }
    } else {
      // 'ui' or 'widget'
      const kpis = Array.isArray(parsed.kpis)
        ? parsed.kpis
        : Array.isArray(parsed.metrics)
          ? parsed.metrics
          : []
      for (const kpi of kpis.slice(0, 8)) {
        if (kpi && typeof kpi === 'object') {
          const rec = kpi as Record<string, unknown>
          lines.push(
            `- **${sanitizeOutboundText(String(rec.label ?? 'Metric'), input.extraSecrets).text}**: ${sanitizeOutboundText(String(rec.value ?? ''), input.extraSecrets).text}`
          )
        }
      }
      const rows = Array.isArray(parsed.rows) ? parsed.rows : []
      if (rows.length > 0 && typeof rows[0] === 'object' && rows[0] !== null) {
        const cols = Object.keys(rows[0] as Record<string, unknown>).slice(0, 5)
        lines.push(`| ${cols.join(' | ')} |`, `| ${cols.map(() => '---').join(' | ')} |`)
        for (const r of rows.slice(0, 10)) {
          const rec = r as Record<string, unknown>
          lines.push(
            `| ${cols
              .map((c) =>
                sanitizeOutboundText(String(rec[c] ?? ''), input.extraSecrets).text.replace(
                  /\|/g,
                  '/'
                )
              )
              .join(' | ')} |`
          )
        }
      }
      if (typeof parsed.summary === 'string') {
        lines.push(sanitizeOutboundText(parsed.summary, input.extraSecrets).text)
      }
    }

    if (deepLink) {
      lines.push(`\nOpen interactive view: ${deepLink}`)
    }

    // Ensure ZERO raw protocol prefixes survive in any output chunk.
    let assembled = lines.join('\n')
    for (const p of KNOWN_UI_PREFIXES) {
      assembled = assembled.split(p.prefix).join('')
    }

    return {
      envelopeKind: matched.kind,
      channel: input.channel,
      chunks: splitMarkdownSafely(assembled, maxChars),
      formActions,
      staticChartAttachment,
      deepLink
    }
  }
}

/* -------------------------------------------------------------------------- */
/* L062: Multimodal Attachment Ingress & Crash-Safe DeliveryOutbox            */
/* -------------------------------------------------------------------------- */

const ALLOWED_MULTIMODAL_MIMES: Readonly<
  Record<string, { category: 'image' | 'document' | 'audio'; maxBytes: number }>
> = Object.freeze({
  'image/png': { category: 'image', maxBytes: 10 * 1024 * 1024 },
  'image/jpeg': { category: 'image', maxBytes: 10 * 1024 * 1024 },
  'image/webp': { category: 'image', maxBytes: 10 * 1024 * 1024 },
  'image/gif': { category: 'image', maxBytes: 10 * 1024 * 1024 },
  'application/pdf': { category: 'document', maxBytes: 15 * 1024 * 1024 },
  'text/plain': { category: 'document', maxBytes: 5 * 1024 * 1024 },
  'text/markdown': { category: 'document', maxBytes: 5 * 1024 * 1024 },
  'application/json': { category: 'document', maxBytes: 5 * 1024 * 1024 },
  'text/typescript': { category: 'document', maxBytes: 5 * 1024 * 1024 },
  'audio/ogg': { category: 'audio', maxBytes: 20 * 1024 * 1024 },
  'audio/opus': { category: 'audio', maxBytes: 20 * 1024 * 1024 },
  'audio/mpeg': { category: 'audio', maxBytes: 20 * 1024 * 1024 },
  'audio/wav': { category: 'audio', maxBytes: 20 * 1024 * 1024 },
  'audio/mp4': { category: 'audio', maxBytes: 20 * 1024 * 1024 },
  'audio/amr': { category: 'audio', maxBytes: 20 * 1024 * 1024 }
})

export interface MultimodalIngressAttachmentInput {
  fileName: string
  mimeType: string
  bytes: Buffer
}

export interface OutboxDeliveryRecord {
  deliveryId: string
  conversationId: string
  channel: ImChannelKind
  correlationId: string
  paragraphIndex: number
  contentHash: string
  text: string
  state: TufferDeliveryState
  attempts: number
  createdAt: number
  updatedAt: number
  expiresAt: number
  lastError?: string
}

export class ImMultimodalAndOutboxCoordinator {
  private readonly deliveries = new Map<string, OutboxDeliveryRecord>()
  private readonly sentHashesByConversation = new Map<string, Set<string>>()
  private readonly now: () => number

  constructor(
    private readonly options: {
      transcribeAudio?: (bytes: Buffer, mimeType: string) => Promise<string>
      sendToChannel: (record: OutboxDeliveryRecord) => Promise<void>
      ttlMs?: number
      now?: () => number
    }
  ) {
    this.now = options.now ?? (() => Date.now())
  }

  /**
   * Validates inbound image/PDF/audio attachments against strict MIME & size allowlists,
   * computes SHA-256 digest, and transcribes audio when a transcriber is supplied.
   */
  async acceptInboundAttachment(
    input: MultimodalIngressAttachmentInput
  ): Promise<ChannelAttachmentDescriptor> {
    const mime = input.mimeType.trim().toLowerCase().split(';')[0]!
    const rule = ALLOWED_MULTIMODAL_MIMES[mime]
    if (!rule) {
      throw new TufferMikoError(
        TufferMikoErrorCode.ATTACHMENT_REJECTED,
        `Unsupported or dangerous attachment MIME type: ${mime}`
      )
    }
    if (input.bytes.byteLength === 0 || input.bytes.byteLength > rule.maxBytes) {
      throw new TufferMikoError(
        TufferMikoErrorCode.ATTACHMENT_REJECTED,
        `Attachment size ${input.bytes.byteLength} outside allowed range (1..${rule.maxBytes})`
      )
    }
    const sha256 = createHash('sha256').update(input.bytes).digest('hex')
    let transcript: string | undefined
    if (rule.category === 'audio' && this.options.transcribeAudio) {
      transcript = sanitizeOutboundText(await this.options.transcribeAudio(input.bytes, mime)).text
    }
    return {
      id: `att_${randomUUID()}`,
      fileName: input.fileName.replace(/[\\/\0]/g, '_'),
      mimeType: mime,
      sizeBytes: input.bytes.byteLength,
      sha256,
      transcript
    }
  }

  /**
   * Enqueues progressive stream paragraphs into the outbox while deduplicating already-sent
   * paragraph hashes so retries/restarts NEVER resend earlier paragraphs.
   */
  enqueueParagraphs(input: {
    conversationId: string
    channel: ImChannelKind
    correlationId: string
    paragraphs: readonly string[]
  }): OutboxDeliveryRecord[] {
    const nowMs = this.now()
    const ttlMs = this.options.ttlMs ?? 60 * 60 * 1000
    let sentSet = this.sentHashesByConversation.get(input.conversationId)
    if (!sentSet) {
      sentSet = new Set()
      this.sentHashesByConversation.set(input.conversationId, sentSet)
    }

    const queued: OutboxDeliveryRecord[] = []
    input.paragraphs.forEach((rawText, idx) => {
      const text = sanitizeOutboundText(rawText).text.trim()
      if (!text) return
      const contentHash = createHash('sha256')
        .update(`${input.conversationId}:${idx}:${text}`, 'utf8')
        .digest('hex')
      if (sentSet!.has(contentHash)) return
      const alreadyQueued = [...this.deliveries.values()].some(
        (d) => d.conversationId === input.conversationId && d.contentHash === contentHash
      )
      if (alreadyQueued) return

      const rec: OutboxDeliveryRecord = {
        deliveryId: `del_${randomUUID()}`,
        conversationId: input.conversationId,
        channel: input.channel,
        correlationId: input.correlationId,
        paragraphIndex: idx,
        contentHash,
        text,
        state: 'pending',
        attempts: 0,
        createdAt: nowMs,
        updatedAt: nowMs,
        expiresAt: nowMs + ttlMs
      }
      this.deliveries.set(rec.deliveryId, rec)
      queued.push(rec)
    })
    return queued
  }

  /**
   * Dispatches a single delivery record.
   * - If `state === 'unknown'`, refuses automatic resend fail-closed (`DELIVERY_UNKNOWN_NO_AUTORESEND`).
   * - If transport throws with `ambiguousDispatch: true` (e.g. mid-flight socket drop/SIGKILL),
   *   transitions to `unknown` so no duplicate IM message is ever sent automatically.
   */
  async dispatchDelivery(deliveryId: string): Promise<OutboxDeliveryRecord> {
    const rec = this.deliveries.get(deliveryId)
    if (!rec) {
      throw new TufferMikoError(
        TufferMikoErrorCode.INVALID_ARGUMENT,
        `Unknown delivery ${deliveryId}`
      )
    }
    if (rec.state === 'unknown') {
      throw new TufferMikoError(
        TufferMikoErrorCode.DELIVERY_UNKNOWN_NO_AUTORESEND,
        `Delivery ${deliveryId} is in unknown state and must be reconciled manually`
      )
    }
    if (rec.state === 'sent' || rec.state === 'suppressed' || rec.state === 'expired') {
      return rec
    }
    if (rec.expiresAt <= this.now()) {
      rec.state = 'expired'
      rec.updatedAt = this.now()
      return rec
    }

    rec.state = 'sending'
    rec.attempts += 1
    rec.updatedAt = this.now()

    try {
      await this.options.sendToChannel(rec)
      rec.state = 'sent'
      rec.updatedAt = this.now()
      let sentSet = this.sentHashesByConversation.get(rec.conversationId)
      if (!sentSet) {
        sentSet = new Set()
        this.sentHashesByConversation.set(rec.conversationId, sentSet)
      }
      sentSet.add(rec.contentHash)
      return rec
    } catch (error) {
      rec.updatedAt = this.now()
      rec.lastError = sanitizeOutboundText(
        error instanceof Error ? error.message : String(error)
      ).text
      const isAmbiguous =
        typeof error === 'object' &&
        error !== null &&
        (error as { ambiguousDispatch?: boolean }).ambiguousDispatch === true
      rec.state = isAmbiguous ? 'unknown' : 'failed'
      return rec
    }
  }

  /**
   * Simulates/handles crash recovery after SIGKILL: any record still in `sending` transitions
   * strictly to `unknown` (never automatically retried), while `pending` remains deliverable.
   */
  recoverAfterCrash(): OutboxDeliveryRecord[] {
    const transitioned: OutboxDeliveryRecord[] = []
    for (const rec of this.deliveries.values()) {
      if (rec.state === 'sending') {
        rec.state = 'unknown'
        rec.updatedAt = this.now()
        rec.lastError =
          'Interrupted in-flight during process restart; manual reconciliation required'
        transitioned.push(rec)
      }
    }
    return transitioned
  }

  resolveUnknownDelivery(
    deliveryId: string,
    resolution: 'mark_sent' | 'suppress'
  ): OutboxDeliveryRecord {
    const rec = this.deliveries.get(deliveryId)
    if (!rec || rec.state !== 'unknown') {
      throw new TufferMikoError(
        TufferMikoErrorCode.INVALID_ARGUMENT,
        `Delivery ${deliveryId} is not in unknown state`
      )
    }
    rec.state = resolution === 'mark_sent' ? 'sent' : 'suppressed'
    rec.updatedAt = this.now()
    if (resolution === 'mark_sent') {
      let sentSet = this.sentHashesByConversation.get(rec.conversationId)
      if (!sentSet) {
        sentSet = new Set()
        this.sentHashesByConversation.set(rec.conversationId, sentSet)
      }
      sentSet.add(rec.contentHash)
    }
    return rec
  }

  listDeliveries(filterState?: TufferDeliveryState): OutboxDeliveryRecord[] {
    const all = [...this.deliveries.values()]
    return filterState ? all.filter((d) => d.state === filterState) : all
  }
}
