import { SANDBOX_UI_RESULT_PREFIX } from '@talex-touch/utils/intelligence/intelligence-ui'
import {
  CHART_RESULT_PREFIX,
  FORM_RESULT_PREFIX,
  UI_RESULT_PREFIX,
  WIDGET_RESULT_PREFIX
} from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'vitest'
import {
  IM_CHANNEL_CHAR_LIMITS,
  ImApprovalCardRouter,
  ImChannelSovereigntyRouter,
  ImMultimodalAndOutboxCoordinator,
  IntelligentUiImDigestRenderer,
  type ApprovalCardChannel
} from '../im-channel-router'
import { TufferMikoErrorCode } from '../types'

describe('L059: Unified multi-channel IM sovereignty, pairing & Lead routing', () => {
  it('blocks dual-gateway ownership conflicts, deduplicates events, silences unmentioned observe groups, and tiers guest vs admin', async () => {
    const leadMessages: string[] = []
    const guestMessages: string[] = []
    const leadCommands: string[] = []

    const router = new ImChannelSovereigntyRouter({
      onLeadMessage: ({ text, projectId }) => {
        leadMessages.push(`${projectId ?? 'none'}:${text}`)
      },
      onGuestMessage: ({ text }) => {
        guestMessages.push(text)
      },
      onLeadCommand: ({ command }) => {
        leadCommands.push(command.kind)
      }
    })

    // Exclusive channel sovereignty
    router.claimChannelOwnership('feishu', 'bot-1', 'tuffer')
    expect(() => router.claimChannelOwnership('feishu', 'bot-1', 'mikobot')).toThrowError(
      /CHANNEL_OWNERSHIP_CONFLICT/
    )

    // Conflicting gateway ingress rejected
    const conflictRes = await router.ingest({
      protocolVersion: '1.0.0',
      correlationId: '',
      origin: 'mikobot',
      channelType: 'feishu',
      accountId: 'bot-1',
      eventId: 'ev-conflict',
      conversationId: 'conv-1',
      senderId: 'user-1',
      isGroup: false,
      isMentioned: true,
      text: 'hello',
      receivedAt: Date.now()
    })
    expect(conflictRes.accepted).toBe(false)
    expect(conflictRes.reason).toBe('ownership_conflict')

    // Unmentioned group observe message silenced
    const obsRes = await router.ingest({
      protocolVersion: '1.0.0',
      correlationId: '',
      origin: 'tuffer',
      channelType: 'feishu',
      accountId: 'bot-1',
      eventId: 'ev-group-noise',
      conversationId: 'group-1',
      senderId: 'user-2',
      isGroup: true,
      isMentioned: false,
      groupPolicy: 'observe',
      text: 'lunch anyone?',
      receivedAt: Date.now()
    })
    expect(obsRes.accepted).toBe(false)
    expect(obsRes.reason).toBe('group_observe_silenced')

    // Unpaired guest isolated in tool-less sandbox
    const guestRes = await router.ingest({
      protocolVersion: '1.0.0',
      correlationId: '',
      origin: 'tuffer',
      channelType: 'feishu',
      accountId: 'bot-1',
      eventId: 'ev-guest-1',
      conversationId: 'conv-guest',
      senderId: 'guest-99',
      isGroup: false,
      isMentioned: true,
      text: '/cancel task-1',
      receivedAt: Date.now()
    })
    expect(guestRes.accepted).toBe(true)
    expect(guestRes.targetRuntime).toBe('tuff-guest-sandbox')
    expect(leadCommands).toHaveLength(0)

    // Duplicate eventId ignored
    const dupRes = await router.ingest({
      protocolVersion: '1.0.0',
      correlationId: '',
      origin: 'tuffer',
      channelType: 'feishu',
      accountId: 'bot-1',
      eventId: 'ev-guest-1',
      conversationId: 'conv-guest',
      senderId: 'guest-99',
      isGroup: false,
      isMentioned: true,
      text: '/cancel task-1',
      receivedAt: Date.now()
    })
    expect(dupRes.accepted).toBe(false)
    expect(dupRes.reason).toBe('duplicate_event')

    // Pair admin with 6-digit code then route /project, /steer, and natural language to Tuff Lead
    const { code } = router.issuePairingCode({ format: '6-digit', defaultProjectId: 'talex-touch' })
    const pairRes = await router.ingest({
      protocolVersion: '1.0.0',
      correlationId: '',
      origin: 'tuffer',
      channelType: 'feishu',
      accountId: 'bot-1',
      eventId: 'ev-pair',
      conversationId: 'conv-admin',
      senderId: 'owner-1',
      isGroup: false,
      isMentioned: true,
      text: `/pair ${code}`,
      receivedAt: Date.now()
    })
    expect(pairRes.accepted).toBe(true)
    expect(pairRes.reason).toBe('pair_succeeded')
    expect(pairRes.actorTier).toBe('admin')

    await router.ingest({
      protocolVersion: '1.0.0',
      correlationId: '',
      origin: 'tuffer',
      channelType: 'feishu',
      accountId: 'bot-1',
      eventId: 'ev-steer',
      conversationId: 'conv-admin',
      senderId: 'owner-1',
      isGroup: false,
      isMentioned: true,
      text: '/steer @worker-1 run vitest first',
      receivedAt: Date.now()
    })
    await router.ingest({
      protocolVersion: '1.0.0',
      correlationId: '',
      origin: 'tuffer',
      channelType: 'feishu',
      accountId: 'bot-1',
      eventId: 'ev-lead',
      conversationId: 'conv-admin',
      senderId: 'owner-1',
      isGroup: false,
      isMentioned: true,
      text: 'Fix login tests and ask Codex to review',
      receivedAt: Date.now()
    })

    expect(leadCommands).toEqual(['steer'])
    expect(leadMessages).toEqual(['talex-touch:Fix login tests and ask Codex to review'])
    expect(guestMessages).toHaveLength(1)
  })
})

describe('L060: Human Inbox & worker_ask interactive IM approval cards', () => {
  it('renders native cards across 4 channels + Weixin OTP, enforces HMAC/admin/idempotency/desktop-invalidation, and forbids secret plaintext in chat', async () => {
    const resolvedPermissions: Array<{ id: string; approved: boolean }> = []
    const answeredQuestions: Array<{ id: string; answer: string }> = []
    const extendedBudgets: Array<{ id: string; approved: boolean }> = []

    const cardRouter = new ImApprovalCardRouter({
      isAdmin: (_ch, _acc, sender) => sender === 'admin-1',
      inboxBridge: {
        resolvePermissionApproval: (id, approved) => {
          resolvedPermissions.push({ id, approved })
        },
        answerQuestion: (id, answer) => {
          answeredQuestions.push({ id, answer })
        },
        extendBudget: (id, approved) => {
          extendedBudgets.push({ id, approved })
        }
      }
    })

    // 1. Feishu permission_approval card + redaction + non-admin rejection + idempotent double click
    const feishuCard = cardRouter.renderApprovalCard({
      itemId: 'inbox-perm-1',
      kind: 'permission_approval',
      channel: 'feishu',
      title: 'Run git push',
      summary: 'Tool requested write with Bearer sk-ant-secretkey1234567890123456'
    })
    expect(feishuCard.summary).not.toContain('sk-ant-secretkey1234567890123456')
    expect(feishuCard.platformPayload.msg_type).toBe('interactive')

    const approveAction = feishuCard.actions.find((a) => a.actionId === 'approve')!

    // Non-admin click -> forbidden_non_admin
    const nonAdminRes = await cardRouter.handleCallback({
      channel: 'feishu',
      accountId: 'acc-1',
      senderId: 'guest-2',
      itemId: 'inbox-perm-1',
      actionId: 'approve',
      token: approveAction.token
    })
    expect(nonAdminRes.status).toBe('forbidden_non_admin')

    // Tampered token -> invalid_signature
    const badSig = await cardRouter.handleCallback({
      channel: 'feishu',
      accountId: 'acc-1',
      senderId: 'admin-1',
      itemId: 'inbox-perm-1',
      actionId: 'approve',
      token: `${approveAction.token.slice(0, -4)}0000`
    })
    expect(badSig.status).toBe('invalid_signature')

    // Valid admin approval -> settled once
    const okRes = await cardRouter.handleCallback({
      channel: 'feishu',
      accountId: 'acc-1',
      senderId: 'admin-1',
      itemId: 'inbox-perm-1',
      actionId: 'approve',
      token: approveAction.token
    })
    expect(okRes.accepted).toBe(true)
    expect(okRes.decision).toBe('approve')

    // Duplicate click -> idempotent already_settled
    const dupClick = await cardRouter.handleCallback({
      channel: 'feishu',
      accountId: 'acc-1',
      senderId: 'admin-1',
      itemId: 'inbox-perm-1',
      actionId: 'approve',
      token: approveAction.token
    })
    expect(dupClick.status).toBe('already_settled')
    expect(resolvedPermissions).toEqual([{ id: 'inbox-perm-1', approved: true }])

    // 2. Weixin 4-digit OTP worker_ask fallback
    const wxCard = cardRouter.renderApprovalCard({
      itemId: 'inbox-q-1',
      kind: 'human_question',
      channel: 'weixin',
      title: 'Choose deploy target',
      summary: 'Worker asks which environment to target',
      questionOptions: ['Staging', 'Production']
    })
    const otp = wxCard.actions[0]!.otpCode!
    expect(otp).toMatch(/^\d{4}$/)
    const wxOk = await cardRouter.handleCallback({
      channel: 'weixin',
      accountId: 'wx-1',
      senderId: 'admin-1',
      itemId: 'inbox-q-1',
      textReply: `1 ${otp}`
    })
    expect(wxOk.accepted).toBe(true)
    expect(wxOk.answerText).toBe('Staging')
    expect(answeredQuestions).toEqual([{ id: 'inbox-q-1', answer: 'Staging' }])

    // 3. Desktop-first settlement invalidates Slack card
    const slackCard = cardRouter.renderApprovalCard({
      itemId: 'inbox-budget-1',
      kind: 'budget_escalation',
      channel: 'slack',
      title: 'Extend token budget',
      summary: 'Session reached 80k tokens'
    })
    expect(Array.isArray(slackCard.platformPayload.blocks)).toBe(true)
    expect(cardRouter.markSettledFromDesktop('inbox-budget-1')).toBe(true)
    const lateClick = await cardRouter.handleCallback({
      channel: 'slack',
      accountId: 'sl-1',
      senderId: 'admin-1',
      itemId: 'inbox-budget-1',
      actionId: 'extend_budget',
      token: slackCard.actions[0]!.token
    })
    expect(lateClick.status).toBe('already_settled')
    expect(extendedBudgets).toHaveLength(0)

    // 4. secret_input_required MUST NEVER accept or solicit plaintext in IM
    const secretCard = cardRouter.renderApprovalCard({
      itemId: 'secret-req-1',
      kind: 'secret_input_required',
      channel: 'telegram',
      title: 'GitHub PAT required',
      summary: 'Need vault credential gh_deploy'
    })
    expect(secretCard.plaintextInChatForbidden).toBe(true)
    expect(secretCard.actions).toHaveLength(0)
    const secretAttempt = await cardRouter.handleCallback({
      channel: 'telegram',
      accountId: 'tg-1',
      senderId: 'admin-1',
      itemId: 'secret-req-1',
      secretValueAttempt: 'ghp_12345678901234567890123456'
    })
    expect(secretAttempt.status).toBe('secret_in_chat_forbidden')
  })
})

describe('L061: IntelligentUI / OIU IM digest renderer across 5 envelopes × 5 channels', () => {
  it('renders UI/Chart/Form/Widget/SandboxUi cleanly with zero raw protocol leakage and strict platform char caps', () => {
    const renderer = new IntelligentUiImDigestRenderer()
    const channels: ApprovalCardChannel[] = ['feishu', 'weixin', 'slack', 'discord', 'telegram']

    const payloads = [
      `${UI_RESULT_PREFIX}${JSON.stringify({ title: 'Release KPI', kpis: [{ label: 'Pass Rate', value: '100%' }], rows: [{ domain: 'tuffer-miko', loops: 24 }] })}`,
      `${CHART_RESULT_PREFIX}${JSON.stringify({
        title: 'Latency P95',
        data: [
          { label: 'Ingress', value: 45 },
          { label: 'Bridge', value: 110 }
        ]
      })}`,
      `${FORM_RESULT_PREFIX}${JSON.stringify({ title: 'Deploy Config', fields: [{ name: 'env', label: 'Environment' }], submitLabel: 'Deploy Now' })}`,
      `${WIDGET_RESULT_PREFIX}${JSON.stringify({ title: 'Queue Status', summary: 'All 4 workers healthy' })}`,
      `${SANDBOX_UI_RESULT_PREFIX}${JSON.stringify({ title: 'Interactive Diff', html: '<div><h1>Summary</h1><p>24 loops verified</p></div>' })}`
    ]

    for (const channel of channels) {
      const limit = IM_CHANNEL_CHAR_LIMITS[channel]
      for (const rawPayload of payloads) {
        const digest = renderer.render({ rawPayload, channel, artifactId: 'art-ui-1' })
        expect(digest.chunks.length).toBeGreaterThan(0)
        for (const chunk of digest.chunks) {
          expect(chunk.length).toBeLessThanOrEqual(limit)
          expect(chunk).not.toContain(UI_RESULT_PREFIX)
          expect(chunk).not.toContain(CHART_RESULT_PREFIX)
          expect(chunk).not.toContain(FORM_RESULT_PREFIX)
          expect(chunk).not.toContain(WIDGET_RESULT_PREFIX)
          expect(chunk).not.toContain(SANDBOX_UI_RESULT_PREFIX)
        }
        if (digest.envelopeKind === 'chart') {
          expect(digest.staticChartAttachment?.mimeType).toBe('image/svg+xml')
        }
        if (digest.envelopeKind === 'form') {
          expect(digest.formActions.length).toBeGreaterThanOrEqual(2)
        }
      }
    }
  })
})

describe('L062: Multimodal attachment ingress & crash-safe DeliveryOutbox', () => {
  it('validates image/PDF/audio ingress with transcription, rejects unsafe MIME, and prevents duplicate sends after crash recovery', async () => {
    const sentParagraphs: string[] = []
    let failOnParagraph1Ambiguously = false

    const outbox = new ImMultimodalAndOutboxCoordinator({
      transcribeAudio: async () => 'Please run the integration suite',
      sendToChannel: async (rec) => {
        if (failOnParagraph1Ambiguously && rec.paragraphIndex === 1) {
          const err = Object.assign(new Error('socket reset mid-write'), {
            ambiguousDispatch: true
          })
          throw err
        }
        sentParagraphs.push(rec.text)
      }
    })

    // Valid image, PDF, audio
    const img = await outbox.acceptInboundAttachment({
      fileName: 'shot.png',
      mimeType: 'image/png',
      bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47])
    })
    expect(img.sha256).toHaveLength(64)

    const pdf = await outbox.acceptInboundAttachment({
      fileName: 'spec.pdf',
      mimeType: 'application/pdf',
      bytes: Buffer.from('%PDF-1.7')
    })
    expect(pdf.mimeType).toBe('application/pdf')

    const audio = await outbox.acceptInboundAttachment({
      fileName: 'voice.ogg',
      mimeType: 'audio/ogg',
      bytes: Buffer.from('OggS')
    })
    expect(audio.transcript).toBe('Please run the integration suite')

    // Reject dangerous executable / HTML MIME fail-closed
    await expect(
      outbox.acceptInboundAttachment({
        fileName: 'evil.html',
        mimeType: 'text/html',
        bytes: Buffer.from('<script>alert(1)</script>')
      })
    ).rejects.toMatchObject({ code: TufferMikoErrorCode.ATTACHMENT_REJECTED })

    // Progressive paragraph streaming + mid-flight crash -> unknown state (NEVER auto-resent)
    const records = outbox.enqueueParagraphs({
      conversationId: 'conv-stream-1',
      channel: 'feishu',
      correlationId: 'corr_test',
      paragraphs: ['Paragraph 1 summary', 'Paragraph 2 details']
    })
    expect(records).toHaveLength(2)

    const p0 = await outbox.dispatchDelivery(records[0]!.deliveryId)
    expect(p0.state).toBe('sent')

    // Paragraph 2 crashes ambiguously -> transitions to `unknown`
    failOnParagraph1Ambiguously = true
    const p1 = await outbox.dispatchDelivery(records[1]!.deliveryId)
    expect(p1.state).toBe('unknown')

    // Refuses automatic resend on `unknown`
    await expect(outbox.dispatchDelivery(records[1]!.deliveryId)).rejects.toMatchObject({
      code: TufferMikoErrorCode.DELIVERY_UNKNOWN_NO_AUTORESEND
    })

    // Re-enqueuing Paragraph 1 does NOT duplicate already-sent paragraph
    const retryEnqueue = outbox.enqueueParagraphs({
      conversationId: 'conv-stream-1',
      channel: 'feishu',
      correlationId: 'corr_test',
      paragraphs: ['Paragraph 1 summary']
    })
    expect(retryEnqueue).toHaveLength(0)
    expect(sentParagraphs).toEqual(['Paragraph 1 summary'])

    // Manual resolution of unknown delivery
    const resolved = outbox.resolveUnknownDelivery(records[1]!.deliveryId, 'mark_sent')
    expect(resolved.state).toBe('sent')
  })
})
