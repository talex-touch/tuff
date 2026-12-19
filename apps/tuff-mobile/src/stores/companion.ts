import type {
  CompanionConnectionState,
  CompanionHostInfo,
  CompanionMessage,
  CompanionSession,
  CompanionStreamEvent,
  CompanionTransportMode,
  CompanionTransportPreference,
  DiffSummaryPayload,
  HumanInboxItem,
  InboxResolveParams,
  MessageAttachment,
  MessageToolCall,
  MessageVoiceClip,
  PairedHostRecord,
  PairingPayload,
  QuickCaptureNote,
  SendMessageMode,
  SessionExecutor,
} from '@/protocol/types'
import { toast } from '@talex-touch/tuffex/utils'
import { hasWindow } from '@talex-touch/utils/env'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { i18n } from '@/i18n'
import {
  NATIVE_SECURE_STORAGE_UNAVAILABLE,
  NativeSecureStorageError,
  secureStorageGet,
  secureStorageSet,
  triggerHapticImpact,
  triggerHapticNotification,
} from '@/platform/native-bridge'
import {
  formatHostKeyFingerprint,
  isPairingExpired,
  parsePairingUri,
} from '@/protocol/pairing'
import { CompanionProtocolError } from '@/protocol/types'
import {
  buildManualLanPairingPayload,
  DemoCompanionClient,
  LiveCompanionClient,
  type CompanionTransportClient,
} from '@/services/companion-client'

const HOSTS_STORAGE_KEY = 'tuff-mobile-paired-hosts-v1'
const PREFS_STORAGE_KEY = 'tuff-mobile-prefs-v1'

interface PersistedPrefs {
  transportPreference: CompanionTransportPreference
  hapticsEnabled: boolean
  activeHostId?: string | null
}

export const useCompanionStore = defineStore('companion', () => {
  const connectionState = ref<CompanionConnectionState>('disconnected')
  const transportMode = ref<CompanionTransportMode | null>(null)
  const transportPreference = ref<CompanionTransportPreference>('auto')
  const latencyMs = ref<number | null>(null)
  const lastError = ref<string | null>(null)
  const hapticsEnabled = ref(true)

  const activeHost = ref<CompanionHostInfo | null>(null)
  const pairedHosts = ref<PairedHostRecord[]>([])

  const sessions = ref<CompanionSession[]>([])
  const activeSessionId = ref<string>('')
  const messagesBySession = ref<Record<string, CompanionMessage[]>>({})
  const loadingSession = ref(false)

  const inboxItems = ref<HumanInboxItem[]>([])
  const quickNotes = ref<QuickCaptureNote[]>([])
  const lastSeq = ref(0)

  // Global mobile overlays owned by the app shell
  const drawerOpen = ref(false)
  const quickCaptureOpen = ref(false)
  const settingsOpen = ref(false)
  const newSessionOpen = ref(false)

  let client: CompanionTransportClient | null = null
  let unsubEvents: (() => void) | null = null
  let unsubStatus: (() => void) | null = null
  const activeStreamMsgIdBySession = new Map<string, string>()

  const isConnected = computed(() => connectionState.value === 'connected' && activeHost.value !== null)
  const isPaired = computed(() => activeHost.value !== null)

  const leadSessions = computed(() => sessions.value.filter(s => s.role === 'lead'))
  const workerSessions = computed(() => sessions.value.filter(s => s.role === 'worker'))
  const recentSessions = computed(() => sessions.value.filter(s => s.role === 'recent'))

  const activeSession = computed<CompanionSession | null>(() => {
    return sessions.value.find(s => s.id === activeSessionId.value) ?? sessions.value[0] ?? null
  })

  const activeMessages = computed<CompanionMessage[]>(() => {
    const id = activeSession.value?.id
    if (!id)
      return []
    return messagesBySession.value[id] ?? []
  })

  const isActiveSessionStreaming = computed(() => {
    const sess = activeSession.value
    if (!sess)
      return false
    if (sess.status === 'streaming')
      return true
    return activeMessages.value.some(m => m.streaming)
  })

  const pendingInboxItems = computed(() => inboxItems.value.filter(i => i.status === 'pending'))
  const resolvedInboxItems = computed(() => inboxItems.value.filter(i => i.status === 'resolved'))
  const pendingInboxCount = computed(() => pendingInboxItems.value.length)

  const activeSessionPendingInboxCount = computed(() => {
    const id = activeSession.value?.id
    if (!id)
      return 0
    return pendingInboxItems.value.filter(i => i.sessionId === id).length
  })

  async function hydratePersistedState(): Promise<void> {
    try {
      const rawPrefs = await secureStorageGet(PREFS_STORAGE_KEY)
      if (rawPrefs) {
        const parsed = JSON.parse(rawPrefs) as Partial<PersistedPrefs>
        if (parsed.transportPreference === 'auto' || parsed.transportPreference === 'lan' || parsed.transportPreference === 'relay')
          transportPreference.value = parsed.transportPreference
        if (typeof parsed.hapticsEnabled === 'boolean')
          hapticsEnabled.value = parsed.hapticsEnabled
      }
      const rawHosts = await secureStorageGet(HOSTS_STORAGE_KEY)
      if (rawHosts) {
        const list = JSON.parse(rawHosts) as PairedHostRecord[]
        if (Array.isArray(list))
          pairedHosts.value = list
      }
    }
    catch (error) {
      if (error instanceof NativeSecureStorageError) {
        lastError.value = NATIVE_SECURE_STORAGE_UNAVAILABLE
        throw error
      }
      // Ignore corrupt persisted storage in web/PWA mode.
    }
  }

  async function persistPrefs(): Promise<void> {
    const payload: PersistedPrefs = {
      transportPreference: transportPreference.value,
      hapticsEnabled: hapticsEnabled.value,
      activeHostId: activeHost.value?.hostId ?? null,
    }
    try {
      await secureStorageSet(PREFS_STORAGE_KEY, JSON.stringify(payload))
    }
    catch (error) {
      if (error instanceof NativeSecureStorageError) {
        lastError.value = NATIVE_SECURE_STORAGE_UNAVAILABLE
        return
      }
      throw error
    }
  }

  async function persistHosts(): Promise<void> {
    try {
      await secureStorageSet(HOSTS_STORAGE_KEY, JSON.stringify(pairedHosts.value))
    }
    catch (error) {
      if (error instanceof NativeSecureStorageError) {
        lastError.value = NATIVE_SECURE_STORAGE_UNAVAILABLE
        return
      }
      throw error
    }
  }

  function setTransportPreference(next: CompanionTransportPreference): void {
    transportPreference.value = next
    void persistPrefs()
  }

  function setHapticsEnabled(enabled: boolean): void {
    hapticsEnabled.value = enabled
    void persistPrefs()
  }

  function cleanupClient(): void {
    unsubEvents?.()
    unsubEvents = null
    unsubStatus?.()
    unsubStatus = null
    client?.disconnect()
    client = null
  }

  function attachClient(nextClient: CompanionTransportClient): void {
    cleanupClient()
    client = nextClient
    unsubStatus = nextClient.onStatusChange((status) => {
      connectionState.value = status.state
      transportMode.value = status.transportMode
      latencyMs.value = status.latencyMs
      lastError.value = status.error ?? null
    })
    unsubEvents = nextClient.onEvent((event) => {
      applyStreamEvent(event)
    })
  }

  async function bootstrapConnectedHost(hostInfo: CompanionHostInfo, payload?: PairingPayload): Promise<string> {
    activeHost.value = hostInfo
    transportMode.value = hostInfo.transportMode
    latencyMs.value = hostInfo.latencyMs ?? null
    connectionState.value = 'connected'
    lastError.value = null

    upsertPairedHost({
      hostId: hostInfo.hostId,
      hostName: hostInfo.hostName,
      platform: hostInfo.platform,
      lanUrl: payload?.lanUrl ?? hostInfo.lanUrl,
      relayUrl: payload?.relayUrl ?? hostInfo.relayUrl,
      relayToken: payload?.relayToken,
      roomId: payload?.roomId ?? hostInfo.roomId,
      hostPublicKeyB64: payload?.hostPublicKeyB64 ?? 'demo-key',
      pairingCode: payload?.pairingCode ?? '000000',
      keyFingerprint: hostInfo.keyFingerprint,
      mode: hostInfo.transportMode,
      pairedAt: Date.now(),
      lastConnectedAt: Date.now(),
      latencyMs: hostInfo.latencyMs,
    })

    await refreshWorkspace()
    const targetSessionId = leadSessions.value[0]?.id ?? sessions.value[0]?.id ?? ''
    if (targetSessionId)
      await selectSession(targetSessionId)
    return targetSessionId
  }

  function upsertPairedHost(record: PairedHostRecord): void {
    const idx = pairedHosts.value.findIndex(h => h.hostId === record.hostId)
    if (idx === -1)
      pairedHosts.value.unshift(record)
    else
      pairedHosts.value[idx] = { ...pairedHosts.value[idx], ...record }
    void persistHosts()
  }

  async function connectDemo(silentToast = false): Promise<string> {
    const demoClient = new DemoCompanionClient()
    attachClient(demoClient)
    const info = await demoClient.connect()
    const notesSnapshot = demoClient.getQuickNotesSnapshot?.()
    if (Array.isArray(notesSnapshot))
      quickNotes.value = notesSnapshot as QuickCaptureNote[]

    const sessionId = await bootstrapConnectedHost(info)
    if (!silentToast) {
      toast({
        title: i18n.global.t('toast.connectedDemo'),
        variant: 'success',
      })
    }
    return sessionId
  }

  async function connectLive(
    payload: PairingPayload,
    opts: { silentToast?: boolean } = {},
  ): Promise<string> {
    const liveClient = new LiveCompanionClient({
      payload,
      transportPreference: transportPreference.value,
    })
    attachClient(liveClient)
    try {
      const info = await liveClient.connect()
      if (!info.keyFingerprint)
        info.keyFingerprint = formatHostKeyFingerprint(payload.hostPublicKeyB64)
      const sessionId = await bootstrapConnectedHost(info, payload)
      if (!opts.silentToast) {
        const modeLabel = i18n.global.t(`transport.${info.transportMode}`)
        toast({
          title: i18n.global.t('toast.connectedLive', { mode: modeLabel, host: info.hostName }),
          variant: 'success',
        })
      }
      return sessionId
    }
    catch (error) {
      cleanupClient()
      connectionState.value = 'error'
      lastError.value = error instanceof Error ? error.message : String(error)
      throw error
    }
  }

  async function connectFromUrlQuery(): Promise<string | null> {
    if (!hasWindow())
      return null
    const params = new URLSearchParams(window.location.search)
    if (params.get('demo') === '1' || params.get('demo') === 'true')
      return connectDemo(true)

    const autoConnect = params.get('autoConnect') === '1' || params.get('autoConnect') === 'true'
    const pairUri = params.get('pairUri')?.trim()
    if (pairUri && autoConnect) {
      const payload = parsePairingUri(pairUri)
      if (isPairingExpired(payload)) {
        throw new CompanionProtocolError(
          'PAIRING_PAYLOAD_EXPIRED',
          'Pairing URI has expired. Generate a fresh QR code on desktop.',
        )
      }
      return connectLive(payload, { silentToast: true })
    }

    const hostUrl = params.get('host')?.trim()
    const code = params.get('code')?.trim() ?? ''
    const hostPub = params.get('pub')?.trim() || ''
    const roomId = params.get('room')?.trim() || undefined

    if (hostUrl && hostPub && autoConnect) {
      const payload = buildManualLanPairingPayload(hostUrl, code, hostPub, roomId)
      return connectLive(payload, { silentToast: true })
    }
    return null
  }

  async function refreshWorkspace(): Promise<void> {
    if (!client)
      return
    const [sessRes, inboxRes] = await Promise.all([
      client.request<{ sessions: CompanionSession[], lastSeq?: number }>('sessions.list'),
      client.request<{ items: HumanInboxItem[] }>('inbox.list', { status: 'all' }),
    ])
    sessions.value = sessRes.sessions ?? []
    if (typeof sessRes.lastSeq === 'number' && sessRes.lastSeq > lastSeq.value)
      lastSeq.value = sessRes.lastSeq
    inboxItems.value = inboxRes.items ?? []
  }

  async function selectSession(sessionId: string): Promise<void> {
    if (!client || !sessionId)
      return
    activeSessionId.value = sessionId
    loadingSession.value = true
    try {
      const res = await client.request<{
        session?: CompanionSession
        messages?: CompanionMessage[]
        lastSeq?: number
      }>('sessions.read', { sessionId })

      if (res.session) {
        const idx = sessions.value.findIndex(s => s.id === res.session!.id)
        if (idx !== -1)
          sessions.value[idx] = res.session
        else
          sessions.value.unshift(res.session)
      }
      messagesBySession.value = {
        ...messagesBySession.value,
        [sessionId]: res.messages ?? [],
      }
      if (typeof res.lastSeq === 'number' && res.lastSeq > lastSeq.value)
        lastSeq.value = res.lastSeq
    }
    finally {
      loadingSession.value = false
    }
  }

  async function resumeForeground(): Promise<void> {
    if (!client || !activeHost.value)
      return
    try {
      const res = await client.resumeForeground(lastSeq.value)
      if (res.events.length > 0) {
        for (const evt of res.events)
          applyStreamEvent(evt)
        toast({
          title: i18n.global.t('toast.replayedEvents', { count: res.events.length }),
          variant: 'info',
        })
      }
    }
    catch {
      // Reconnect scheduler handles transient offline wakes.
    }
  }

  async function sendMessage(
    content: string,
    mode: SendMessageMode = 'send',
    extras: { attachments?: MessageAttachment[], voiceClip?: MessageVoiceClip } = {},
  ): Promise<void> {
    const session = activeSession.value
    if (!client || !session)
      return

    await triggerHapticImpact(mode === 'steer' ? 'medium' : 'light', hapticsEnabled.value)

    const res = await client.request<{ userMessage?: CompanionMessage }>('sessions.send', {
      sessionId: session.id,
      message: content || extras.voiceClip?.transcript || '[Attachment]',
      content,
      mode,
      attachments: extras.attachments,
      voiceClip: extras.voiceClip,
    })

    const userMsg: CompanionMessage = res.userMessage ?? {
      id: `msg-user-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      sessionId: session.id,
      role: 'user',
      content: content || extras.voiceClip?.transcript || '[Voice Note]',
      steered: mode === 'steer',
      attachments: extras.attachments,
      voiceClip: extras.voiceClip,
      createdAt: Date.now(),
    }
    const existing = messagesBySession.value[session.id] ?? []
    if (!existing.some(m => m.id === userMsg.id)) {
      messagesBySession.value = {
        ...messagesBySession.value,
        [session.id]: [...existing, userMsg],
      }
    }

    if (mode === 'steer') {
      toast({
        title: i18n.global.t('toast.steered'),
        variant: 'info',
      })
    }
  }

  async function cancelGeneration(): Promise<void> {
    const session = activeSession.value
    if (!client || !session)
      return
    await triggerHapticImpact('medium', hapticsEnabled.value)
    await client.request('sessions.cancel', { sessionId: session.id })
    toast({
      title: i18n.global.t('toast.stopped'),
      variant: 'default',
    })
  }

  async function createSession(opts: {
    title?: string
    executor: SessionExecutor
    branch?: string
    prompt?: string
  }): Promise<CompanionSession | null> {
    if (!client)
      return null
    const res = await client.request<{ session: CompanionSession }>('sessions.create', opts)
    if (res.session) {
      sessions.value = [res.session, ...sessions.value.filter(s => s.id !== res.session.id)]
      await selectSession(res.session.id)
      toast({
        title: i18n.global.t('toast.sessionCreated', { title: res.session.title }),
        variant: 'success',
      })
      return res.session
    }
    return null
  }

  async function resolveInboxItem(params: InboxResolveParams): Promise<HumanInboxItem> {
    if (!client)
      throw new CompanionProtocolError('NOT_CONNECTED', 'Not connected to any host.')

    const target = inboxItems.value.find(i => i.id === params.itemId)
    if (target?.kind === 'secret_vault_handoff' || params.kind === 'secret_vault_handoff') {
      await triggerHapticNotification('error', hapticsEnabled.value)
      toast({
        title: i18n.global.t('inbox.toastVaultBlocked'),
        variant: 'danger',
      })
      throw new CompanionProtocolError(
        'DESKTOP_ONLY_SECRET_VAULT',
        'DESKTOP_ONLY_SECRET_VAULT: Secret Vault handoffs are desktop-only and cannot be resolved on mobile.',
      )
    }

    // Optimistic state update for snappy mobile responsiveness
    const previousSnapshot: HumanInboxItem | null = target
      ? (JSON.parse(JSON.stringify(target)) as HumanInboxItem)
      : null
    if (target) {
      target.status = 'resolved'
      target.resolvedAt = Date.now()
      target.resolution = {
        decision: params.decision,
        selectedOptions: params.selectedOptions,
        text: params.text,
        remember: params.remember,
        resolvedBy: 'mobile',
      }
    }

    try {
      const res = await client.request<{ item: HumanInboxItem }>('inbox.resolve', {
        ...params,
        kind: target?.kind ?? params.kind,
      })
      if (res.item)
        upsertInboxItem(res.item)
      await triggerHapticNotification(params.decision === 'deny' ? 'warning' : 'success', hapticsEnabled.value)

      if (params.decision === 'approve') {
        toast({ title: i18n.global.t('inbox.toastApproved'), variant: 'success' })
      }
      else if (params.decision === 'deny') {
        toast({ title: i18n.global.t('inbox.toastDenied'), variant: 'warning' })
      }
      else {
        toast({
          title: i18n.global.t('inbox.toastAnswered', { executor: target?.executor || 'Agent' }),
          variant: 'success',
        })
      }

      return res.item
    }
    catch (error) {
      if (previousSnapshot)
        upsertInboxItem(previousSnapshot)
      await triggerHapticNotification('error', hapticsEnabled.value)
      throw error
    }
  }

  async function captureQuickNote(text: string, tags: string[] = [], linkActiveSession = true): Promise<QuickCaptureNote | null> {
    if (!client)
      return null
    const clean = text.trim()
    if (!clean)
      return null

    const res = await client.request<{ note: QuickCaptureNote, notes?: QuickCaptureNote[] }>('notes.quickCapture', {
      content: clean,
      text: clean,
      tags,
      sessionId: linkActiveSession ? activeSession.value?.id : undefined,
    })

    if (res.notes) {
      quickNotes.value = res.notes
    }
    else if (res.note) {
      quickNotes.value = [res.note, ...quickNotes.value]
    }
    await triggerHapticNotification('success', hapticsEnabled.value)
    toast({
      title: i18n.global.t('capture.toastSaved'),
      variant: 'success',
    })
    return res.note ?? null
  }

  function disconnectAndUnpair(hostId?: string): void {
    const targetId = hostId ?? activeHost.value?.hostId
    if (targetId) {
      pairedHosts.value = pairedHosts.value.filter(h => h.hostId !== targetId)
      void persistHosts()
    }
    if (!hostId || hostId === activeHost.value?.hostId) {
      cleanupClient()
      activeHost.value = null
      sessions.value = []
      activeSessionId.value = ''
      messagesBySession.value = {}
      inboxItems.value = []
      lastSeq.value = 0
      connectionState.value = 'disconnected'
      transportMode.value = null
      latencyMs.value = null
      toast({
        title: i18n.global.t('settings.toastUnpaired'),
        variant: 'default',
      })
    }
  }

  function upsertInboxItem(item: HumanInboxItem): void {
    const idx = inboxItems.value.findIndex(i => i.id === item.id)
    if (idx === -1)
      inboxItems.value = [item, ...inboxItems.value]
    else
      inboxItems.value = inboxItems.value.map((existing, i) => (i === idx ? item : existing))
    recalculateSessionBadges()
  }

  function recalculateSessionBadges(): void {
    sessions.value = sessions.value.map(s => ({
      ...s,
      pendingInboxCount: inboxItems.value.filter(i => i.sessionId === s.id && i.status === 'pending').length,
    }))
  }

  function ensureAssistantMessage(sessionId: string, messageId: string, payload: Record<string, unknown>): CompanionMessage {
    const list = messagesBySession.value[sessionId] ?? []
    let msg = list.find(m => m.id === messageId)
    if (!msg) {
      msg = {
        id: messageId,
        sessionId,
        role: 'assistant',
        authorName: typeof payload.authorName === 'string' ? payload.authorName : undefined,
        executor: typeof payload.executor === 'string' ? payload.executor : undefined,
        content: '',
        reasoning: '',
        streaming: true,
        createdAt: Date.now(),
      }
      messagesBySession.value = {
        ...messagesBySession.value,
        [sessionId]: [...list, msg],
      }
    }
    return msg
  }

  function mutateMessage(sessionId: string, messageId: string, updater: (msg: CompanionMessage) => CompanionMessage, payload: Record<string, unknown> = {}): void {
    ensureAssistantMessage(sessionId, messageId, payload)
    const list = messagesBySession.value[sessionId] ?? []
    messagesBySession.value = {
      ...messagesBySession.value,
      [sessionId]: list.map(m => (m.id === messageId ? updater(m) : m)),
    }
  }

  function resolveStreamMessageId(sessionId: string, payload: Record<string, unknown>, finalize = false): string {
    const explicit = typeof payload.messageId === 'string' && payload.messageId.trim()
      ? payload.messageId.trim()
      : ''
    if (explicit) {
      if (finalize)
        activeStreamMsgIdBySession.delete(sessionId)
      else
        activeStreamMsgIdBySession.set(sessionId, explicit)
      return explicit
    }
    const existing = activeStreamMsgIdBySession.get(sessionId)
    if (existing) {
      if (finalize)
        activeStreamMsgIdBySession.delete(sessionId)
      return existing
    }
    const generated = `msg-stream-${sessionId}-${Date.now()}`
    if (!finalize)
      activeStreamMsgIdBySession.set(sessionId, generated)
    return generated
  }

  function applyStreamEvent(event: CompanionStreamEvent): void {
    if (event.seq > 0 && event.seq <= lastSeq.value)
      return
    if (event.seq > lastSeq.value)
      lastSeq.value = event.seq

    const { sessionId, type, payload } = event

    switch (type) {
      case 'thinking_delta': {
        const messageId = resolveStreamMessageId(sessionId, payload)
        const delta = String(payload.delta ?? payload.text ?? '')
        mutateMessage(sessionId, messageId, m => ({
          ...m,
          reasoning: `${m.reasoning ?? ''}${delta}`,
          streaming: true,
        }), payload)
        break
      }

      case 'message_delta': {
        const messageId = resolveStreamMessageId(sessionId, payload)
        const delta = String(payload.delta ?? payload.text ?? '')
        mutateMessage(sessionId, messageId, m => ({
          ...m,
          content: `${m.content}${delta}`,
          streaming: true,
        }), payload)
        break
      }

      case 'message_complete': {
        const messageId = resolveStreamMessageId(sessionId, payload, true)
        const finalContent = typeof payload.content === 'string'
          ? payload.content
          : typeof payload.text === 'string'
            ? payload.text
            : undefined
        mutateMessage(sessionId, messageId, m => ({
          ...m,
          content: finalContent !== undefined ? finalContent : m.content,
          streaming: false,
          steered: typeof payload.steered === 'boolean' ? payload.steered : m.steered,
          steerDirective: typeof payload.steerDirective === 'string' ? payload.steerDirective : m.steerDirective,
          reasoningDurationMs: typeof payload.reasoningDurationMs === 'number' ? payload.reasoningDurationMs : m.reasoningDurationMs,
        }), payload)
        break
      }

      case 'tool_call': {
        const messageId = String(payload.messageId || '')
        const toolCall = payload.toolCall as MessageToolCall | undefined
        if (!messageId || !toolCall)
          return
        mutateMessage(sessionId, messageId, (m) => {
          const prev = m.toolCalls ?? []
          const exists = prev.some(t => t.id === toolCall.id)
          return {
            ...m,
            toolCalls: exists
              ? prev.map(t => (t.id === toolCall.id ? { ...t, ...toolCall } : t))
              : [...prev, toolCall],
          }
        }, payload)
        break
      }

      case 'tool_result': {
        const messageId = String(payload.messageId || '')
        const toolCallId = String(payload.toolCallId || '')
        if (!messageId || !toolCallId)
          return
        mutateMessage(sessionId, messageId, m => ({
          ...m,
          toolCalls: (m.toolCalls ?? []).map(t => (t.id === toolCallId
            ? {
                ...t,
                status: (payload.status as MessageToolCall['status']) ?? 'done',
                output: typeof payload.output === 'string' ? payload.output : t.output,
                error: typeof payload.error === 'string' ? payload.error : t.error,
                durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : t.durationMs,
              }
            : t)),
        }), payload)
        break
      }

      case 'diff_summary': {
        const messageId = String(payload.messageId || '')
        const diff = payload.diff as DiffSummaryPayload | undefined
        if (!messageId || !diff)
          return
        mutateMessage(sessionId, messageId, m => ({
          ...m,
          diff,
        }), payload)
        break
      }

      case 'status_change': {
        sessions.value = sessions.value.map(s => (s.id === sessionId
          ? {
              ...s,
              status: (payload.status as CompanionSession['status']) ?? s.status,
              summary: typeof payload.summary === 'string' ? payload.summary : s.summary,
              updatedAt: event.timestamp,
            }
          : s))
        break
      }

      case 'inbox_created':
      case 'inbox_resolved': {
        const item = payload.item as HumanInboxItem | undefined
        if (item) {
          upsertInboxItem(item)
        }
        else if (type === 'inbox_resolved' && typeof payload.inboxItemId === 'string') {
          const target = inboxItems.value.find(i => i.id === payload.inboxItemId)
          if (target) {
            upsertInboxItem({
              ...target,
              status: 'resolved',
              resolvedAt: event.timestamp,
            })
          }
        }
        break
      }

      case 'error': {
        const msg = typeof payload.message === 'string' ? payload.message : 'Host stream error'
        lastError.value = msg
        toast({ title: msg, variant: 'danger' })
        break
      }
    }
  }

  return {
    // State
    connectionState,
    transportMode,
    transportPreference,
    latencyMs,
    lastError,
    hapticsEnabled,
    activeHost,
    pairedHosts,
    sessions,
    activeSessionId,
    messagesBySession,
    loadingSession,
    inboxItems,
    quickNotes,
    lastSeq,
    drawerOpen,
    quickCaptureOpen,
    settingsOpen,
    newSessionOpen,

    // Getters
    isConnected,
    isPaired,
    leadSessions,
    workerSessions,
    recentSessions,
    activeSession,
    activeMessages,
    isActiveSessionStreaming,
    pendingInboxItems,
    resolvedInboxItems,
    pendingInboxCount,
    activeSessionPendingInboxCount,

    // Actions
    hydratePersistedState,
    setTransportPreference,
    setHapticsEnabled,
    connectDemo,
    connectLive,
    connectFromUrlQuery,
    refreshWorkspace,
    selectSession,
    resumeForeground,
    sendMessage,
    cancelGeneration,
    createSession,
    resolveInboxItem,
    captureQuickNote,
    disconnectAndUnpair,
    applyStreamEvent,
  }
})
