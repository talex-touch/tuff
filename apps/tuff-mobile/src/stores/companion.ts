import type { AppLocale } from '@/i18n'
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
import type { CompanionTransportClient } from '@/services/companion-client'
import type { ThemeMode } from '@/theme/tokens'
import { create } from 'zustand'
import { detectDefaultLocale, translate } from '@/i18n'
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
  DemoCompanionClient,
  LiveCompanionClient,
} from '@/services/companion-client'

const HOSTS_STORAGE_KEY = 'tuff_mobile_paired_hosts_v1'
const PREFS_STORAGE_KEY = 'tuff_mobile_prefs_v1'

interface PersistedPrefs {
  transportPreference: CompanionTransportPreference
  hapticsEnabled: boolean
  themeMode: ThemeMode
  locale: AppLocale
  activeHostId?: string | null
}

export type ToastVariant = 'default' | 'success' | 'info' | 'warning' | 'danger'

export interface ToastNotice {
  id: number
  title: string
  variant: ToastVariant
}

export interface CompanionStoreState {
  // Connection & host
  connectionState: CompanionConnectionState
  transportMode: CompanionTransportMode | null
  transportPreference: CompanionTransportPreference
  latencyMs: number | null
  lastError: string | null
  hapticsEnabled: boolean
  themeMode: ThemeMode
  locale: AppLocale

  activeHost: CompanionHostInfo | null
  pairedHosts: PairedHostRecord[]

  // Sessions & messages
  sessions: CompanionSession[]
  activeSessionId: string
  messagesBySession: Record<string, CompanionMessage[]>
  loadingSession: boolean

  // Human inbox & quick capture
  inboxItems: HumanInboxItem[]
  quickNotes: QuickCaptureNote[]
  lastSeq: number

  // UI feedback
  toast: ToastNotice | null

  // Actions
  showToast: (title: string, variant?: ToastVariant) => void
  dismissToast: () => void
  hydratePersistedState: () => Promise<void>
  setTransportPreference: (next: CompanionTransportPreference) => void
  setHapticsEnabled: (enabled: boolean) => void
  setThemeMode: (mode: ThemeMode) => void
  setLocale: (locale: AppLocale) => void
  connectDemo: (silentToast?: boolean) => Promise<string>
  connectLive: (payload: PairingPayload, opts?: { silentToast?: boolean }) => Promise<string>
  connectByUri: (rawUri: string) => Promise<string>
  refreshWorkspace: () => Promise<void>
  selectSession: (sessionId: string) => Promise<void>
  resumeForeground: () => Promise<void>
  sendMessage: (
    content: string,
    mode?: SendMessageMode,
    extras?: { attachments?: MessageAttachment[], voiceClip?: MessageVoiceClip },
  ) => Promise<void>
  cancelGeneration: () => Promise<void>
  createSession: (opts: {
    title?: string
    executor: SessionExecutor
    branch?: string
    prompt?: string
  }) => Promise<CompanionSession | null>
  resolveInboxItem: (params: InboxResolveParams) => Promise<HumanInboxItem>
  captureQuickNote: (text: string, tags?: string[], linkActiveSession?: boolean) => Promise<QuickCaptureNote | null>
  disconnectAndUnpair: (hostId?: string) => void
  applyStreamEvent: (event: CompanionStreamEvent) => void
  resetForTesting: () => void
}

let activeClient: CompanionTransportClient | null = null
let unsubEvents: (() => void) | null = null
let unsubStatus: (() => void) | null = null
let toastTimer: ReturnType<typeof setTimeout> | null = null
let toastSeq = 0
const activeStreamMsgIdBySession = new Map<string, string>()

function cleanupClient(): void {
  unsubEvents?.()
  unsubEvents = null
  unsubStatus?.()
  unsubStatus = null
  activeClient?.disconnect()
  activeClient = null
  activeStreamMsgIdBySession.clear()
}

function recalcSessionBadges(
  sessions: CompanionSession[],
  inboxItems: HumanInboxItem[],
): CompanionSession[] {
  return sessions.map(s => ({
    ...s,
    pendingInboxCount: inboxItems.filter(i => i.sessionId === s.id && i.status === 'pending').length,
  }))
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

function mutateMessageMap(
  messagesBySession: Record<string, CompanionMessage[]>,
  sessionId: string,
  messageId: string,
  updater: (msg: CompanionMessage) => CompanionMessage,
  payload: Record<string, unknown> = {},
): Record<string, CompanionMessage[]> {
  const existingList = messagesBySession[sessionId] ?? []
  const exists = existingList.some(m => m.id === messageId)
  const baseList: CompanionMessage[] = exists
    ? existingList
    : [
        ...existingList,
        {
          id: messageId,
          sessionId,
          role: 'assistant',
          authorName: typeof payload.authorName === 'string' ? payload.authorName : undefined,
          executor: typeof payload.executor === 'string' ? payload.executor : undefined,
          content: '',
          reasoning: '',
          streaming: true,
          createdAt: Date.now(),
        },
      ]
  return {
    ...messagesBySession,
    [sessionId]: baseList.map(m => (m.id === messageId ? updater(m) : m)),
  }
}

function createInitialData() {
  return {
    connectionState: 'disconnected' as CompanionConnectionState,
    transportMode: null as CompanionTransportMode | null,
    transportPreference: 'auto' as CompanionTransportPreference,
    latencyMs: null as number | null,
    lastError: null as string | null,
    hapticsEnabled: true,
    themeMode: 'dark' as ThemeMode,
    locale: detectDefaultLocale(),
    activeHost: null as CompanionHostInfo | null,
    pairedHosts: [] as PairedHostRecord[],
    sessions: [] as CompanionSession[],
    activeSessionId: '',
    messagesBySession: {} as Record<string, CompanionMessage[]>,
    loadingSession: false,
    inboxItems: [] as HumanInboxItem[],
    quickNotes: [] as QuickCaptureNote[],
    lastSeq: 0,
    toast: null as ToastNotice | null,
  }
}

export const useCompanionStore = create<CompanionStoreState>((set, get) => {
  const t = (key: string, params?: Record<string, string | number>) =>
    translate(get().locale, key, params)

  const persistPrefs = async () => {
    const s = get()
    const payload: PersistedPrefs = {
      transportPreference: s.transportPreference,
      hapticsEnabled: s.hapticsEnabled,
      themeMode: s.themeMode,
      locale: s.locale,
      activeHostId: s.activeHost?.hostId ?? null,
    }
    try {
      await secureStorageSet(PREFS_STORAGE_KEY, JSON.stringify(payload))
    }
    catch (error) {
      if (error instanceof NativeSecureStorageError) {
        set({ lastError: NATIVE_SECURE_STORAGE_UNAVAILABLE })
        return
      }
      throw error
    }
  }

  const persistHosts = async () => {
    try {
      // Keep last 4 hosts so Keychain/Keystore entry stays well below 2 KiB limits.
      const trimmed = get().pairedHosts.slice(0, 4)
      await secureStorageSet(HOSTS_STORAGE_KEY, JSON.stringify(trimmed))
    }
    catch (error) {
      if (error instanceof NativeSecureStorageError) {
        set({ lastError: NATIVE_SECURE_STORAGE_UNAVAILABLE })
        return
      }
      throw error
    }
  }

  const attachClient = (nextClient: CompanionTransportClient) => {
    cleanupClient()
    activeClient = nextClient
    unsubStatus = nextClient.onStatusChange((status) => {
      const prevMode = get().transportMode
      set((state) => ({
        connectionState: status.state,
        transportMode: status.transportMode,
        latencyMs: status.latencyMs,
        lastError: status.error ?? null,
        activeHost: state.activeHost && status.transportMode
          ? { ...state.activeHost, transportMode: status.transportMode, latencyMs: status.latencyMs ?? state.activeHost.latencyMs }
          : state.activeHost,
      }))
      if (prevMode === 'relay' && status.transportMode === 'lan' && status.state === 'connected') {
        get().showToast(
          t('toast.upgradedLan', { ms: status.latencyMs ?? 1 }),
          'success',
        )
      }
    })
    unsubEvents = nextClient.onEvent((event) => {
      get().applyStreamEvent(event)
    })
  }

  const upsertInboxItem = (item: HumanInboxItem) => {
    set((state) => {
      const idx = state.inboxItems.findIndex(i => i.id === item.id)
      const nextInbox = idx === -1
        ? [item, ...state.inboxItems]
        : state.inboxItems.map((existing, i) => (i === idx ? item : existing))
      return {
        inboxItems: nextInbox,
        sessions: recalcSessionBadges(state.sessions, nextInbox),
      }
    })
  }

  const bootstrapConnectedHost = async (
    hostInfo: CompanionHostInfo,
    payload?: PairingPayload,
  ): Promise<string> => {
    const record: PairedHostRecord = {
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
    }

    set((state) => {
      const idx = state.pairedHosts.findIndex(h => h.hostId === record.hostId)
      const nextHosts = idx === -1
        ? [record, ...state.pairedHosts]
        : state.pairedHosts.map((h, i) => (i === idx ? { ...h, ...record } : h))
      return {
        activeHost: hostInfo,
        transportMode: hostInfo.transportMode,
        latencyMs: hostInfo.latencyMs ?? null,
        connectionState: 'connected',
        lastError: null,
        pairedHosts: nextHosts,
      }
    })
    void persistHosts()

    await get().refreshWorkspace()
    const { sessions } = get()
    const lead = sessions.find(s => s.role === 'lead')
    const targetSessionId = lead?.id ?? sessions[0]?.id ?? ''
    if (targetSessionId)
      await get().selectSession(targetSessionId)
    return targetSessionId
  }

  return {
    ...createInitialData(),

    showToast(title, variant = 'default') {
      if (toastTimer) {
        clearTimeout(toastTimer)
        toastTimer = null
      }
      const id = ++toastSeq
      set({ toast: { id, title, variant } })
      toastTimer = setTimeout(() => {
        if (get().toast?.id === id)
          set({ toast: null })
      }, 2800)
    },

    dismissToast() {
      if (toastTimer) {
        clearTimeout(toastTimer)
        toastTimer = null
      }
      set({ toast: null })
    },

    async hydratePersistedState() {
      try {
        const rawPrefs = await secureStorageGet(PREFS_STORAGE_KEY)
        if (rawPrefs) {
          const parsed = JSON.parse(rawPrefs) as Partial<PersistedPrefs>
          set((state) => ({
            transportPreference:
              parsed.transportPreference === 'auto'
              || parsed.transportPreference === 'lan'
              || parsed.transportPreference === 'relay'
                ? parsed.transportPreference
                : state.transportPreference,
            hapticsEnabled:
              typeof parsed.hapticsEnabled === 'boolean'
                ? parsed.hapticsEnabled
                : state.hapticsEnabled,
            themeMode:
              parsed.themeMode === 'system'
              || parsed.themeMode === 'light'
              || parsed.themeMode === 'dark'
                ? parsed.themeMode
                : state.themeMode,
            locale:
              parsed.locale === 'zh-CN' || parsed.locale === 'en-US'
                ? parsed.locale
                : state.locale,
          }))
        }
        const rawHosts = await secureStorageGet(HOSTS_STORAGE_KEY)
        if (rawHosts) {
          const list = JSON.parse(rawHosts) as PairedHostRecord[]
          if (Array.isArray(list))
            set({ pairedHosts: list })
        }
      }
      catch (error) {
        if (error instanceof NativeSecureStorageError) {
          set({ lastError: NATIVE_SECURE_STORAGE_UNAVAILABLE })
          throw error
        }
        // Ignore corrupt JSON entries safely.
      }
    },

    setTransportPreference(next) {
      set({ transportPreference: next })
      void persistPrefs()
    },

    setHapticsEnabled(enabled) {
      set({ hapticsEnabled: enabled })
      void persistPrefs()
    },

    setThemeMode(mode) {
      set({ themeMode: mode })
      void persistPrefs()
      get().showToast(t('settings.toastThemeChanged'), 'default')
    },

    setLocale(locale) {
      set({ locale })
      void persistPrefs()
      get().showToast(translate(locale, 'settings.toastLangChanged'), 'default')
    },

    async connectDemo(silentToast = false) {
      const demoClient = new DemoCompanionClient()
      attachClient(demoClient)
      const info = await demoClient.connect()
      const notesSnapshot = demoClient.getQuickNotesSnapshot?.()
      if (Array.isArray(notesSnapshot))
        set({ quickNotes: notesSnapshot as QuickCaptureNote[] })

      const sessionId = await bootstrapConnectedHost(info)
      if (!silentToast)
        get().showToast(t('toast.connectedDemo'), 'success')
      return sessionId
    },

    async connectLive(payload, opts = {}) {
      const liveClient = new LiveCompanionClient({
        payload,
        transportPreference: get().transportPreference,
      })
      attachClient(liveClient)
      try {
        const info = await liveClient.connect()
        if (!info.keyFingerprint)
          info.keyFingerprint = formatHostKeyFingerprint(payload.hostPublicKeyB64)
        const sessionId = await bootstrapConnectedHost(info, payload)
        if (!opts.silentToast) {
          const modeLabel = t(`transport.${info.transportMode}`)
          get().showToast(
            t('toast.connectedLive', { mode: modeLabel, host: info.hostName }),
            'success',
          )
        }
        return sessionId
      }
      catch (error) {
        cleanupClient()
        set({
          connectionState: 'error',
          lastError: error instanceof Error ? error.message : String(error),
        })
        throw error
      }
    },

    async connectByUri(rawUri) {
      const payload = parsePairingUri(rawUri)
      if (isPairingExpired(payload)) {
        throw new CompanionProtocolError(
          'PAIRING_PAYLOAD_EXPIRED',
          t('pairing.previewExpired'),
        )
      }
      return get().connectLive(payload)
    },

    async refreshWorkspace() {
      if (!activeClient)
        return
      const [sessRes, inboxRes] = await Promise.all([
        activeClient.request<{ sessions: CompanionSession[], lastSeq?: number }>('sessions.list'),
        activeClient.request<{ items: HumanInboxItem[] }>('inbox.list', { status: 'all' }),
      ])
      const nextInbox = inboxRes.items ?? []
      const nextSessions = recalcSessionBadges(sessRes.sessions ?? [], nextInbox)
      set((state) => ({
        sessions: nextSessions,
        inboxItems: nextInbox,
        lastSeq: typeof sessRes.lastSeq === 'number' && sessRes.lastSeq > state.lastSeq
          ? sessRes.lastSeq
          : state.lastSeq,
      }))
    },

    async selectSession(sessionId) {
      if (!activeClient || !sessionId)
        return
      set({ activeSessionId: sessionId, loadingSession: true })
      try {
        const res = await activeClient.request<{
          session?: CompanionSession
          messages?: CompanionMessage[]
          lastSeq?: number
        }>('sessions.read', { sessionId })

        set((state) => {
          let nextSessions = state.sessions
          if (res.session) {
            const idx = state.sessions.findIndex(s => s.id === res.session!.id)
            nextSessions = idx !== -1
              ? state.sessions.map((s, i) => (i === idx ? res.session! : s))
              : [res.session, ...state.sessions]
          }
          return {
            sessions: recalcSessionBadges(nextSessions, state.inboxItems),
            messagesBySession: {
              ...state.messagesBySession,
              [sessionId]: res.messages ?? [],
            },
            lastSeq: typeof res.lastSeq === 'number' && res.lastSeq > state.lastSeq
              ? res.lastSeq
              : state.lastSeq,
          }
        })
      }
      finally {
        set({ loadingSession: false })
      }
    },

    async resumeForeground() {
      const { activeHost, lastSeq } = get()
      if (!activeClient || !activeHost)
        return
      try {
        const res = await activeClient.resumeForeground(lastSeq)
        if (res.events.length > 0) {
          for (const evt of res.events)
            get().applyStreamEvent(evt)
          get().showToast(
            t('toast.replayedEvents', { count: res.events.length }),
            'info',
          )
        }
      }
      catch {
        // Reconnect scheduler handles transient offline wakes.
      }
    },

    async sendMessage(content, mode = 'send', extras = {}) {
      const state = get()
      const session = state.sessions.find(s => s.id === state.activeSessionId) ?? state.sessions[0]
      if (!activeClient || !session)
        return

      await triggerHapticImpact(mode === 'steer' ? 'medium' : 'light', state.hapticsEnabled)

      const res = await activeClient.request<{ userMessage?: CompanionMessage }>('sessions.send', {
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

      set((prev) => {
        const existing = prev.messagesBySession[session.id] ?? []
        if (existing.some(m => m.id === userMsg.id))
          return prev
        return {
          messagesBySession: {
            ...prev.messagesBySession,
            [session.id]: [...existing, userMsg],
          },
        }
      })

      if (mode === 'steer')
        get().showToast(t('toast.steered'), 'info')
    },

    async cancelGeneration() {
      const state = get()
      const session = state.sessions.find(s => s.id === state.activeSessionId) ?? state.sessions[0]
      if (!activeClient || !session)
        return
      await triggerHapticImpact('medium', state.hapticsEnabled)
      await activeClient.request('sessions.cancel', { sessionId: session.id })
      get().showToast(t('toast.stopped'), 'default')
    },

    async createSession(opts) {
      if (!activeClient)
        return null
      const res = await activeClient.request<{ session: CompanionSession }>('sessions.create', opts)
      if (res.session) {
        set((state) => ({
          sessions: [res.session, ...state.sessions.filter(s => s.id !== res.session.id)],
        }))
        await get().selectSession(res.session.id)
        get().showToast(t('toast.sessionCreated', { title: res.session.title }), 'success')
        return res.session
      }
      return null
    },

    async resolveInboxItem(params) {
      if (!activeClient)
        throw new CompanionProtocolError('NOT_CONNECTED', 'Not connected to any host.')

      const state = get()
      const target = state.inboxItems.find(i => i.id === params.itemId)
      if (target?.kind === 'secret_vault_handoff' || params.kind === 'secret_vault_handoff') {
        await triggerHapticNotification('error', state.hapticsEnabled)
        get().showToast(t('inbox.toastVaultBlocked'), 'danger')
        throw new CompanionProtocolError(
          'DESKTOP_ONLY_SECRET_VAULT',
          'DESKTOP_ONLY_SECRET_VAULT: Secret Vault handoffs are desktop-only and cannot be resolved on mobile.',
        )
      }

      const previousSnapshot: HumanInboxItem | null = target
        ? (JSON.parse(JSON.stringify(target)) as HumanInboxItem)
        : null

      if (target) {
        upsertInboxItem({
          ...target,
          status: 'resolved',
          resolvedAt: Date.now(),
          resolution: {
            decision: params.decision,
            selectedOptions: params.selectedOptions,
            text: params.text,
            remember: params.remember,
            resolvedBy: 'mobile',
          },
        })
      }

      try {
        const res = await activeClient.request<{ item: HumanInboxItem }>('inbox.resolve', {
          ...params,
          kind: target?.kind ?? params.kind,
        })
        if (res.item)
          upsertInboxItem(res.item)
        await triggerHapticNotification(
          params.decision === 'deny' ? 'warning' : 'success',
          get().hapticsEnabled,
        )

        if (params.decision === 'approve')
          get().showToast(t('inbox.toastApproved'), 'success')
        else if (params.decision === 'deny')
          get().showToast(t('inbox.toastDenied'), 'warning')
        else
          get().showToast(t('inbox.toastAnswered', { executor: target?.executor || 'Agent' }), 'success')

        return res.item
      }
      catch (error) {
        if (previousSnapshot)
          upsertInboxItem(previousSnapshot)
        await triggerHapticNotification('error', get().hapticsEnabled)
        throw error
      }
    },

    async captureQuickNote(text, tags = [], linkActiveSession = true) {
      if (!activeClient)
        return null
      const clean = text.trim()
      if (!clean)
        return null
      const state = get()
      const activeSession = state.sessions.find(s => s.id === state.activeSessionId) ?? state.sessions[0]
      const res = await activeClient.request<{ note: QuickCaptureNote, notes?: QuickCaptureNote[] }>(
        'notes.quickCapture',
        {
          content: clean,
          text: clean,
          tags,
          sessionId: linkActiveSession ? activeSession?.id : undefined,
        },
      )
      if (res.notes)
        set({ quickNotes: res.notes })
      else if (res.note)
        set(prev => ({ quickNotes: [res.note, ...prev.quickNotes] }))

      await triggerHapticNotification('success', get().hapticsEnabled)
      get().showToast(t('capture.toastSaved'), 'success')
      return res.note ?? null
    },

    disconnectAndUnpair(hostId) {
      const state = get()
      const targetId = hostId ?? state.activeHost?.hostId
      if (targetId) {
        set(prev => ({ pairedHosts: prev.pairedHosts.filter(h => h.hostId !== targetId) }))
        void persistHosts()
      }
      if (!hostId || hostId === state.activeHost?.hostId) {
        cleanupClient()
        set({
          activeHost: null,
          sessions: [],
          activeSessionId: '',
          messagesBySession: {},
          inboxItems: [],
          lastSeq: 0,
          connectionState: 'disconnected',
          transportMode: null,
          latencyMs: null,
        })
        get().showToast(t('settings.toastUnpaired'), 'default')
      }
    },

    applyStreamEvent(event) {
      const currentLastSeq = get().lastSeq
      if (event.seq > 0 && event.seq <= currentLastSeq)
        return
      if (event.seq > currentLastSeq)
        set({ lastSeq: event.seq })

      const { sessionId, type, payload } = event

      switch (type) {
        case 'thinking_delta': {
          const messageId = resolveStreamMessageId(sessionId, payload)
          const delta = String(payload.delta ?? payload.text ?? '')
          set(state => ({
            messagesBySession: mutateMessageMap(
              state.messagesBySession,
              sessionId,
              messageId,
              m => ({ ...m, reasoning: `${m.reasoning ?? ''}${delta}`, streaming: true }),
              payload,
            ),
          }))
          break
        }

        case 'message_delta': {
          const messageId = resolveStreamMessageId(sessionId, payload)
          const delta = String(payload.delta ?? payload.text ?? '')
          set(state => ({
            messagesBySession: mutateMessageMap(
              state.messagesBySession,
              sessionId,
              messageId,
              m => ({ ...m, content: `${m.content}${delta}`, streaming: true }),
              payload,
            ),
          }))
          break
        }

        case 'message_complete': {
          const messageId = resolveStreamMessageId(sessionId, payload, true)
          const finalContent = typeof payload.content === 'string'
            ? payload.content
            : typeof payload.text === 'string'
              ? payload.text
              : undefined
          set(state => ({
            messagesBySession: mutateMessageMap(
              state.messagesBySession,
              sessionId,
              messageId,
              m => ({
                ...m,
                content: finalContent !== undefined ? finalContent : m.content,
                streaming: false,
                steered: typeof payload.steered === 'boolean' ? payload.steered : m.steered,
                steerDirective: typeof payload.steerDirective === 'string' ? payload.steerDirective : m.steerDirective,
                reasoningDurationMs: typeof payload.reasoningDurationMs === 'number'
                  ? payload.reasoningDurationMs
                  : m.reasoningDurationMs,
              }),
              payload,
            ),
          }))
          break
        }

        case 'tool_call': {
          const messageId = String(payload.messageId || '')
          const toolCall = payload.toolCall as MessageToolCall | undefined
          if (!messageId || !toolCall)
            return
          set(state => ({
            messagesBySession: mutateMessageMap(
              state.messagesBySession,
              sessionId,
              messageId,
              (m) => {
                const prev = m.toolCalls ?? []
                const exists = prev.some(tc => tc.id === toolCall.id)
                return {
                  ...m,
                  toolCalls: exists
                    ? prev.map(tc => (tc.id === toolCall.id ? { ...tc, ...toolCall } : tc))
                    : [...prev, toolCall],
                }
              },
              payload,
            ),
          }))
          break
        }

        case 'tool_result': {
          const messageId = String(payload.messageId || '')
          const toolCallId = String(payload.toolCallId || '')
          if (!messageId || !toolCallId)
            return
          set(state => ({
            messagesBySession: mutateMessageMap(
              state.messagesBySession,
              sessionId,
              messageId,
              m => ({
                ...m,
                toolCalls: (m.toolCalls ?? []).map(tc => (tc.id === toolCallId
                  ? {
                      ...tc,
                      status: (payload.status as MessageToolCall['status']) ?? 'done',
                      output: typeof payload.output === 'string' ? payload.output : tc.output,
                      error: typeof payload.error === 'string' ? payload.error : tc.error,
                      durationMs: typeof payload.durationMs === 'number' ? payload.durationMs : tc.durationMs,
                    }
                  : tc)),
              }),
              payload,
            ),
          }))
          break
        }

        case 'diff_summary': {
          const messageId = String(payload.messageId || '')
          const diff = payload.diff as DiffSummaryPayload | undefined
          if (!messageId || !diff)
            return
          set(state => ({
            messagesBySession: mutateMessageMap(
              state.messagesBySession,
              sessionId,
              messageId,
              m => ({ ...m, diff }),
              payload,
            ),
          }))
          break
        }

        case 'status_change': {
          set(state => ({
            sessions: state.sessions.map(s => (s.id === sessionId
              ? {
                  ...s,
                  status: (payload.status as CompanionSession['status']) ?? s.status,
                  summary: typeof payload.summary === 'string' ? payload.summary : s.summary,
                  updatedAt: event.timestamp,
                }
              : s)),
          }))
          break
        }

        case 'inbox_created':
        case 'inbox_resolved': {
          const item = payload.item as HumanInboxItem | undefined
          if (item) {
            upsertInboxItem(item)
          }
          else if (type === 'inbox_resolved' && typeof payload.inboxItemId === 'string') {
            const target = get().inboxItems.find(i => i.id === payload.inboxItemId)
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
          set({ lastError: msg })
          get().showToast(msg, 'danger')
          break
        }
      }
    },

    resetForTesting() {
      cleanupClient()
      if (toastTimer) {
        clearTimeout(toastTimer)
        toastTimer = null
      }
      set(createInitialData())
    },
  }
})
