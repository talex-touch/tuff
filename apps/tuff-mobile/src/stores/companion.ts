import type {
  CompanionConnectionState,
  CompanionDagNode,
  CompanionExecutorCapability,
  CompanionHostInfo,
  CompanionMessage,
  CompanionPreviewItem,
  CompanionPreviewSnapshot,
  CompanionProjectSummary,
  CompanionQueueItem,
  CompanionSession,
  CompanionStreamEvent,
  CompanionThemeSyncState,
  CompanionTransportMode,
  CompanionTransportPreference,
  DelegationLink,
  DiffFileSummary,
  DiffSummaryPayload,
  HumanInboxItem,
  InboxResolveParams,
  MessageAttachment,
  MessageToolCall,
  MessageVoiceClip,
  OiuCardPayload,
  PairedHostRecord,
  PairingPayload,
  QuickCaptureNote,
  SendMessageMode,
  SessionExecutor,
} from '@/protocol/types'
import type { OutboxEntry } from '@/services/offline-outbox'
import { toast } from '@talex-touch/tuffex/utils'
import { hasWindow } from '@talex-touch/utils/env'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { applyDesktopThemeSync } from '@/composables/useMobileTheme'
import { i18n } from '@/i18n'
import {
  authenticateBiometric,
  consumeNativeShareItems,
  discoverNativeLanHosts,
  endNativeLiveActivity,
  NATIVE_SECURE_STORAGE_UNAVAILABLE,
  NativeSecureStorageError,
  registerNativePushNotifications,
  secureStorageGet,
  secureStorageSet,
  syncNativeWidgetSnapshot,
  triggerHapticImpact,
  triggerHapticNotification,
  updateNativeLiveActivity,
} from '@/platform/native-bridge'
import {
  extractPairingUriFromUrl,
  formatHostKeyFingerprint,
  isPairingExpired,
  parsePairingUri,
} from '@/protocol/pairing'
import { CompanionProtocolError } from '@/protocol/types'
import { uploadEncryptedAttachment } from '@/services/attachment-uploader'
import {
  buildManualLanPairingPayload,
  LiveCompanionClient,
  normalizeSessionStatus,
  type CompanionTransportClient,
} from '@/services/companion-client'
import { formatIdentityKeyFingerprint, getOrCreateDeviceIdentity } from '@/services/e2ee'
import { mobileTelemetry } from '@/services/mobile-telemetry'
import { CompanionOfflineOutbox, createClientRequestId } from '@/services/offline-outbox'
import { credentialStorageGet, credentialStorageSet } from '@/services/pwa-credential-store'

const HOSTS_STORAGE_KEY = 'tuff-mobile-paired-hosts-v1'
const PREFS_STORAGE_KEY = 'tuff-mobile-prefs-v1'

interface PersistedPrefs {
  transportPreference: CompanionTransportPreference
  hapticsEnabled: boolean
  followDesktopTheme?: boolean
  activeHostId?: string | null
}

export const useCompanionStore = defineStore('companion', () => {
  const connectionState = ref<CompanionConnectionState>('disconnected')
  const transportMode = ref<CompanionTransportMode | null>(null)
  const transportPreference = ref<CompanionTransportPreference>('auto')
  const latencyMs = ref<number | null>(null)
  const lastError = ref<string | null>(null)
  const hapticsEnabled = ref(true)
  const followDesktopTheme = ref(false)
  const pushRegistered = ref(false)

  const activeHost = ref<CompanionHostInfo | null>(null)
  const pairedHosts = ref<PairedHostRecord[]>([])

  const sessions = ref<CompanionSession[]>([])
  const dagNodes = ref<CompanionDagNode[]>([])
  const projects = ref<CompanionProjectSummary[]>([])
  const capabilities = ref<CompanionExecutorCapability[]>([])
  const activeSessionId = ref<string>('')
  const messagesBySession = ref<Record<string, CompanionMessage[]>>({})
  const hasMoreHistoryBySession = ref<Record<string, boolean>>({})
  const nextHistoryCursorBySession = ref<Record<string, string | undefined>>({})
  const queuedItemsBySession = ref<Record<string, CompanionQueueItem[]>>({})
  const previews = ref<CompanionPreviewItem[]>([])
  const activePreviewSnapshot = ref<CompanionPreviewSnapshot | null>(null)
  const loadingSession = ref(false)
  const loadingOlderHistory = ref(false)
  const searchQuery = ref('')
  const selectedProjectId = ref<string>('')

  const inboxItems = ref<HumanInboxItem[]>([])
  const quickNotes = ref<QuickCaptureNote[]>([])
  const outboxItems = ref<OutboxEntry[]>([])
  const lastSeq = ref(0)

  // Global mobile overlays owned by the app shell
  const drawerOpen = ref(false)
  const quickCaptureOpen = ref(false)
  const settingsOpen = ref(false)
  const newSessionOpen = ref(false)
  const modelConfigOpen = ref(false)
  const previewSheetOpen = ref(false)
  const pulseSheetOpen = ref(false)

  const offlineOutbox = new CompanionOfflineOutbox()
  let client: CompanionTransportClient | null = null
  let unsubEvents: (() => void) | null = null
  let unsubStatus: (() => void) | null = null
  let disposePush: (() => void) | null = null
  const activeStreamMsgIdBySession = new Map<string, string>()

  const isConnected = computed(() => connectionState.value === 'connected' && activeHost.value !== null)
  const isPaired = computed(() => activeHost.value !== null)

  const leadSessions = computed(() => sessions.value.filter(s => s.role === 'lead'))
  const workerSessions = computed(() => sessions.value.filter(s => s.role === 'worker'))
  const recentSessions = computed(() => sessions.value.filter(s => s.role === 'recent'))

  const filteredSessions = computed(() => {
    const q = searchQuery.value.trim().toLowerCase()
    const proj = selectedProjectId.value.trim()
    return sessions.value.filter((s) => {
      if (proj && s.projectId !== proj && s.worktree !== proj)
        return false
      if (!q)
        return true
      return s.title.toLowerCase().includes(q)
        || (s.branch?.toLowerCase().includes(q) ?? false)
        || s.executor.toLowerCase().includes(q)
    })
  })

  const activeSession = computed<CompanionSession | null>(() => {
    return sessions.value.find(s => s.id === activeSessionId.value) ?? sessions.value[0] ?? null
  })

  const activeMessages = computed<CompanionMessage[]>(() => {
    const id = activeSession.value?.id
    if (!id)
      return []
    return messagesBySession.value[id] ?? []
  })

  const activeQueuedItems = computed<CompanionQueueItem[]>(() => {
    const id = activeSession.value?.id
    if (!id)
      return []
    return queuedItemsBySession.value[id] ?? []
  })

  const activeSessionHasMoreHistory = computed(() => {
    const id = activeSession.value?.id
    return id ? Boolean(hasMoreHistoryBySession.value[id]) : false
  })

  const isActiveSessionStreaming = computed(() => {
    const sess = activeSession.value
    if (!sess)
      return false
    if (sess.status === 'streaming')
      return true
    return activeMessages.value.some(m => m.streaming)
  })

  const activeWorkerCount = computed(() =>
    sessions.value.filter(s => s.status === 'running' || s.status === 'streaming').length,
  )

  const pendingInboxItems = computed(() => inboxItems.value.filter(i => i.status === 'pending'))
  const resolvedInboxItems = computed(() => inboxItems.value.filter(i => i.status === 'resolved'))
  const pendingInboxCount = computed(() => pendingInboxItems.value.length)
  const pendingOutboxCount = computed(() => outboxItems.value.length)

  const activeSessionPendingInboxCount = computed(() => {
    const id = activeSession.value?.id
    if (!id)
      return 0
    return pendingInboxItems.value.filter(i => i.sessionId === id).length
  })

  const mikoPresenceState = computed<'idle' | 'working' | 'thinking' | 'alert' | 'error' | 'celebrating' | 'sleeping'>(() => {
    if (connectionState.value === 'error')
      return 'error'
    if (pendingInboxCount.value > 0)
      return 'alert'
    if (isActiveSessionStreaming.value) {
      const streamingMsg = activeMessages.value.find(m => m.streaming)
      if (streamingMsg?.reasoning && !streamingMsg.content)
        return 'thinking'
      return 'working'
    }
    if (activeWorkerCount.value > 0)
      return 'working'
    if (sessions.value.some(s => s.status === 'completed'))
      return 'idle'
    return 'sleeping'
  })

  function syncNativeAmbientSurfaces(): void {
    const hostName = activeHost.value?.hostName || 'Tuff Desktop'
    const workers = activeWorkerCount.value
    const pending = pendingInboxCount.value
    const phaseTag = pending > 0
      ? 'waiting_approval'
      : workers > 0
        ? (mikoPresenceState.value === 'thinking' ? 'thinking' : 'working')
        : 'idle'

    void syncNativeWidgetSnapshot({
      hostName,
      connected: isConnected.value,
      pendingInboxCount: pending,
      activeWorkerCount: workers,
      recentSessions: sessions.value.slice(0, 3).map(s => ({
        id: s.id,
        title: s.title,
        status: s.status,
      })),
      updatedAt: Date.now(),
    })

    if (workers > 0 || pending > 0) {
      void updateNativeLiveActivity({
        hostName,
        activeWorkerCount: workers,
        pendingInboxCount: pending,
        phaseTag,
        startedAt: Date.now(),
      })
    }
    else {
      void endNativeLiveActivity()
    }
  }

  async function hydratePersistedState(): Promise<void> {
    try {
      const rawPrefs = await secureStorageGet(PREFS_STORAGE_KEY)
      if (rawPrefs) {
        const parsed = JSON.parse(rawPrefs) as Partial<PersistedPrefs>
        if (parsed.transportPreference === 'auto' || parsed.transportPreference === 'lan' || parsed.transportPreference === 'relay')
          transportPreference.value = parsed.transportPreference
        if (typeof parsed.hapticsEnabled === 'boolean')
          hapticsEnabled.value = parsed.hapticsEnabled
        if (typeof parsed.followDesktopTheme === 'boolean')
          followDesktopTheme.value = parsed.followDesktopTheme
      }
      const rawHosts = await credentialStorageGet(HOSTS_STORAGE_KEY)
      if (rawHosts) {
        const list = JSON.parse(rawHosts) as PairedHostRecord[]
        if (Array.isArray(list)) {
          pairedHosts.value = list.filter(
            host => host && (host.mode === 'lan' || host.mode === 'relay') && Boolean(host.hostPublicKeyB64),
          )
        }
      }
      outboxItems.value = await offlineOutbox.hydrate()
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
      followDesktopTheme: followDesktopTheme.value,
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
      // Never persist ephemeral pairingCode once persistent deviceId trust is established (L075/L078).
      const sanitized = pairedHosts.value.map(host => ({
        ...host,
        ...(host.deviceId ? { pairingCode: undefined } : {}),
      }))
      await credentialStorageSet(HOSTS_STORAGE_KEY, JSON.stringify(sanitized))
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

  function setFollowDesktopTheme(enabled: boolean): void {
    followDesktopTheme.value = enabled
    void persistPrefs()
    if (enabled && activeHost.value?.theme) {
      applyDesktopThemeSync(activeHost.value.theme.mode, activeHost.value.theme.highContrast)
    }
  }

  function cleanupClient(): void {
    unsubEvents?.()
    unsubEvents = null
    unsubStatus?.()
    unsubStatus = null
    disposePush?.()
    disposePush = null
    client?.disconnect()
    client = null
  }

  function attachClient(nextClient: CompanionTransportClient): void {
    cleanupClient()
    client = nextClient
    unsubStatus = nextClient.onStatusChange((status) => {
      const wasDisconnected = connectionState.value !== 'connected'
      connectionState.value = status.state
      transportMode.value = status.transportMode
      latencyMs.value = status.latencyMs
      lastError.value = status.error ?? null
      if (status.state === 'connected' && wasDisconnected && activeHost.value) {
        void flushOfflineOutbox()
      }
      if (status.state === 'error' && status.error) {
        mobileTelemetry.record({
          eventType: 'connect_error',
          errorCode: status.error,
          transportMode: status.transportMode ?? 'none',
          hostId: activeHost.value?.hostId,
        })
      }
    })
    unsubEvents = nextClient.onEvent((event) => {
      applyStreamEvent(event)
    })
  }

  async function registerPushChannel(): Promise<void> {
    if (!client)
      return
    disposePush?.()
    disposePush = await registerNativePushNotifications({
      onToken: (token, platform) => {
        if (!client)
          return
        void client.request('push.register', { platform, pushToken: token }).then(() => {
          pushRegistered.value = true
          mobileTelemetry.record({
            eventType: 'push_registered',
            hostId: activeHost.value?.hostId,
          })
        }).catch((error) => {
          console.warn('[companion] push token registration failed', error)
        })
      },
    })
  }

  async function bootstrapConnectedHost(
    hostInfo: CompanionHostInfo,
    payload: PairingPayload,
    identityFingerprint?: string,
  ): Promise<string> {
    activeHost.value = hostInfo
    transportMode.value = hostInfo.transportMode
    latencyMs.value = hostInfo.latencyMs ?? null
    connectionState.value = 'connected'
    lastError.value = null

    mobileTelemetry.record({
      eventType: 'connect_success',
      transportMode: hostInfo.transportMode,
      latencyMs: hostInfo.latencyMs,
      hostId: hostInfo.hostId,
    })

    if (followDesktopTheme.value && hostInfo.theme) {
      applyDesktopThemeSync(hostInfo.theme.mode, hostInfo.theme.highContrast)
    }

    upsertPairedHost({
      hostId: hostInfo.hostId,
      hostName: hostInfo.hostName,
      platform: hostInfo.platform,
      deviceId: hostInfo.deviceId,
      identityFingerprint,
      lanUrl: payload.lanUrl ?? hostInfo.lanUrl,
      relayUrl: payload.relayUrl ?? hostInfo.relayUrl,
      relayToken: payload.relayToken,
      roomId: payload.roomId ?? hostInfo.roomId,
      hostPublicKeyB64: payload.hostPublicKeyB64,
      pairingCode: hostInfo.deviceId ? undefined : payload.pairingCode,
      keyFingerprint: hostInfo.keyFingerprint,
      mode: hostInfo.transportMode,
      pairedAt: Date.now(),
      lastConnectedAt: Date.now(),
      latencyMs: hostInfo.latencyMs,
    })

    await refreshWorkspace()
    void refreshCapabilities()
    void refreshProjects()
    void refreshDag()
    void registerPushChannel()
    void flushOfflineOutbox()
    void consumePendingShares()

    const targetSessionId = leadSessions.value[0]?.id ?? sessions.value[0]?.id ?? ''
    if (targetSessionId)
      await selectSession(targetSessionId)
    syncNativeAmbientSurfaces()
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

  async function connectLive(
    payload: PairingPayload,
    opts: { silentToast?: boolean, deviceId?: string, authMode?: 'pairing' | 'device_identity' } = {},
  ): Promise<string> {
    let deviceIdentity
    let identityFingerprint: string | undefined
    try {
      deviceIdentity = await getOrCreateDeviceIdentity()
      identityFingerprint = formatIdentityKeyFingerprint(deviceIdentity.publicKeyB64)
    }
    catch {
      // Allow environments without ECDSA subtle crypto to fall back to pairing-only handshake.
    }

    const existingHost = pairedHosts.value.find(h => h.hostId === payload.hostId)
    const effectiveDeviceId = opts.deviceId || existingHost?.deviceId
    const effectiveAuthMode = opts.authMode
      ?? (effectiveDeviceId && deviceIdentity && !payload.pairingCode ? 'device_identity' : 'pairing')

    const liveClient = new LiveCompanionClient({
      payload,
      transportPreference: transportPreference.value,
      deviceId: effectiveDeviceId,
      deviceIdentity,
      authMode: effectiveAuthMode,
    })
    attachClient(liveClient)
    try {
      const info = await liveClient.connect()
      if (!info.keyFingerprint)
        info.keyFingerprint = formatHostKeyFingerprint(payload.hostPublicKeyB64)
      if (!info.deviceId && liveClient.getDeviceId())
        info.deviceId = liveClient.getDeviceId()
      const sessionId = await bootstrapConnectedHost(info, payload, identityFingerprint)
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
      mobileTelemetry.record({
        eventType: 'connect_error',
        errorCode: lastError.value,
        hostId: payload.hostId,
      })
      throw error
    }
  }

  /**
   * Reconnects cleanly to a previously paired desktop host using persistent ECDSA device identity
   * (no expired 5-min QR pairing code required) and tries Bonjour mDNS LAN rediscovery if LAN IP drifted (L075).
   */
  async function reconnectPairedHost(host: PairedHostRecord): Promise<string> {
    let lanUrl = host.lanUrl
    try {
      const discovered = await discoverNativeLanHosts()
      const match = discovered.find(d => d.hostId === host.hostId)
      if (match?.lanUrl)
        lanUrl = match.lanUrl
    }
    catch {
      // Keep stored LAN URL when mDNS plugin is unavailable.
    }
    return await connectLive(
      {
        v: 1,
        hostId: host.hostId,
        hostName: host.hostName,
        platform: host.platform,
        lanUrl,
        relayUrl: host.relayUrl,
        relayToken: host.relayToken,
        roomId: host.roomId,
        hostPublicKeyB64: host.hostPublicKeyB64,
        pairingCode: host.pairingCode ?? '',
        expiresAt: Date.now() + 3_600_000,
      },
      {
        deviceId: host.deviceId,
        authMode: host.deviceId ? 'device_identity' : 'pairing',
      },
    )
  }

  async function connectFromDeepLink(
    rawUrl: string,
    opts: { silentToast?: boolean } = {},
  ): Promise<string | null> {
    const extracted = extractPairingUriFromUrl(rawUrl)
    if (!extracted || !extracted.autoConnect)
      return null

    const payload = parsePairingUri(extracted.uri)
    if (isPairingExpired(payload)) {
      const error = new CompanionProtocolError(
        'PAIRING_PAYLOAD_EXPIRED',
        'Pairing URI has expired. Generate a fresh QR code on desktop.',
      )
      lastError.value = error.message
      throw error
    }
    return connectLive(payload, opts)
  }

  async function connectFromUrlQuery(): Promise<string | null> {
    if (!hasWindow())
      return null

    const fromPairingQuery = await connectFromDeepLink(window.location.href, { silentToast: true })
    if (fromPairingQuery !== null)
      return fromPairingQuery

    const params = new URLSearchParams(window.location.search)
    const autoConnect = params.get('autoConnect') === '1' || params.get('autoConnect') === 'true'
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
    syncNativeAmbientSurfaces()
  }

  async function refreshDag(rootSessionId?: string): Promise<void> {
    if (!client)
      return
    try {
      const res = await client.request<{ nodes?: Array<Record<string, unknown>> }>('sessions.dag', {
        ...(rootSessionId ? { rootSessionId } : {}),
      })
      dagNodes.value = (res?.nodes ?? []).map(node => ({
        sessionId: String(node.sessionId ?? ''),
        title: String(node.title ?? 'Session'),
        role: (node.role === 'lead' || node.role === 'worker' ? node.role : 'peer') as CompanionDagNode['role'],
        status: normalizeSessionStatus(node.status),
        executor: String(node.executorKind || node.executorProfileId || 'Pi'),
        executorProfileId: String(node.executorProfileId ?? 'default-pi'),
        ...(typeof node.parentSessionId === 'string' ? { parentSessionId: node.parentSessionId } : {}),
        ...(typeof node.taskId === 'string' ? { taskId: node.taskId } : {}),
        ...(typeof node.runGroupId === 'string' ? { runGroupId: node.runGroupId } : {}),
        dependsOn: Array.isArray(node.dependsOn) ? node.dependsOn.map(String) : [],
        hopDepth: typeof node.hopDepth === 'number' ? node.hopDepth : 0,
        pendingInboxCount: typeof node.pendingInboxCount === 'number' ? node.pendingInboxCount : 0,
        ...(typeof node.worktreeBranch === 'string' ? { worktreeBranch: node.worktreeBranch } : {}),
        ...(typeof node.blockedReason === 'string' ? { blockedReason: node.blockedReason } : {}),
      }))
    }
    catch {
      // Optional on older hosts.
    }
  }

  async function refreshCapabilities(): Promise<void> {
    if (!client)
      return
    try {
      const res = await client.request<{ executors?: CompanionExecutorCapability[] }>('host.capabilities')
      if (Array.isArray(res?.executors) && res.executors.length > 0)
        capabilities.value = res.executors
    }
    catch {
      // Optional on older hosts.
    }
  }

  async function refreshProjects(): Promise<void> {
    if (!client)
      return
    try {
      const res = await client.request<{ projects?: CompanionProjectSummary[] }>('projects.list')
      if (Array.isArray(res?.projects))
        projects.value = res.projects
    }
    catch {
      // Optional on older hosts.
    }
  }

  async function refreshQueue(sessionId = activeSession.value?.id): Promise<void> {
    if (!client || !sessionId)
      return
    try {
      const res = await client.request<{ items?: CompanionQueueItem[] }>('sessions.queue', {
        sessionId,
        action: 'list',
      })
      queuedItemsBySession.value = {
        ...queuedItemsBySession.value,
        [sessionId]: res?.items ?? [],
      }
    }
    catch {
      // Optional on older hosts.
    }
  }

  async function manageQueue(
    action: 'edit' | 'cancel' | 'reorder' | 'promote_to_steer',
    params: { queuedRunId: string, text?: string, beforeRunId?: string | null },
    sessionId = activeSession.value?.id,
  ): Promise<void> {
    if (!client || !sessionId)
      return
    await triggerHapticImpact(action === 'promote_to_steer' ? 'medium' : 'light', hapticsEnabled.value)
    const res = await client.request<{ items?: CompanionQueueItem[] }>('sessions.queue', {
      sessionId,
      action,
      ...params,
    })
    queuedItemsBySession.value = {
      ...queuedItemsBySession.value,
      [sessionId]: res?.items ?? [],
    }
    if (action === 'promote_to_steer') {
      toast({ title: i18n.global.t('toast.steered'), variant: 'info' })
    }
  }

  async function configureActiveSession(opts: {
    executorProfileId?: string
    model?: string
    reasoningEffort?: string
  }): Promise<void> {
    const session = activeSession.value
    if (!client || !session)
      return
    await client.request('sessions.configure', {
      sessionId: session.id,
      ...opts,
    })
    sessions.value = sessions.value.map(s => (s.id === session.id
      ? {
          ...s,
          ...(opts.executorProfileId ? { executorProfileId: opts.executorProfileId } : {}),
          ...(opts.model ? { model: opts.model } : {}),
          ...(opts.reasoningEffort ? { reasoningEffort: opts.reasoningEffort } : {}),
        }
      : s))
    toast({ title: i18n.global.t('toast.modelUpdated'), variant: 'success' })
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
        hasMore?: boolean
        nextCursor?: string
        lastSeq?: number
      }>('sessions.read', { sessionId, format: 'structured', limit: 30 })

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
      hasMoreHistoryBySession.value = {
        ...hasMoreHistoryBySession.value,
        [sessionId]: Boolean(res.hasMore),
      }
      nextHistoryCursorBySession.value = {
        ...nextHistoryCursorBySession.value,
        [sessionId]: res.nextCursor,
      }
      if (typeof res.lastSeq === 'number' && res.lastSeq > lastSeq.value)
        lastSeq.value = res.lastSeq
      void refreshQueue(sessionId)
    }
    finally {
      loadingSession.value = false
    }
  }

  async function loadOlderMessages(sessionId = activeSession.value?.id): Promise<number> {
    if (!client || !sessionId || loadingOlderHistory.value)
      return 0
    const cursor = nextHistoryCursorBySession.value[sessionId]
    if (!cursor)
      return 0
    loadingOlderHistory.value = true
    try {
      const res = await client.request<{
        messages?: CompanionMessage[]
        hasMore?: boolean
        nextCursor?: string
      }>('sessions.read', { sessionId, format: 'structured', cursor, limit: 30 })
      const older = res.messages ?? []
      const current = messagesBySession.value[sessionId] ?? []
      const existingIds = new Set(current.map(m => m.id))
      const dedupedOlder = older.filter(m => !existingIds.has(m.id))
      messagesBySession.value = {
        ...messagesBySession.value,
        [sessionId]: [...dedupedOlder, ...current],
      }
      hasMoreHistoryBySession.value = {
        ...hasMoreHistoryBySession.value,
        [sessionId]: Boolean(res.hasMore),
      }
      nextHistoryCursorBySession.value = {
        ...nextHistoryCursorBySession.value,
        [sessionId]: res.nextCursor,
      }
      return dedupedOlder.length
    }
    finally {
      loadingOlderHistory.value = false
    }
  }

  /**
   * Resumes foreground subscription and performs automatic transactional snapshot recovery
   * whenever `COMPANION_CURSOR_EXPIRED` occurs (L077).
   */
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
      await flushOfflineOutbox()
      void consumePendingShares()
    }
    catch (error) {
      const code = error instanceof CompanionProtocolError ? error.code : (error instanceof Error ? error.message : '')
      if (code.includes('COMPANION_CURSOR_EXPIRED') || code.includes('CURSOR_EXPIRED')) {
        mobileTelemetry.record({
          eventType: 'cursor_resync',
          errorCode: 'COMPANION_CURSOR_EXPIRED',
          hostId: activeHost.value.hostId,
        })
        await refreshWorkspace()
        if (activeSession.value?.id)
          await selectSession(activeSession.value.id)
        toast({
          title: i18n.global.t('toast.snapshotResynced'),
          variant: 'info',
        })
      }
    }
  }

  async function flushOfflineOutbox(): Promise<{ delivered: number, failed: number }> {
    if (!client || !activeHost.value || connectionState.value !== 'connected')
      return { delivered: 0, failed: 0 }
    const res = await offlineOutbox.flush(activeHost.value.hostId, async (entry) => {
      if (entry.kind === 'sessions.send' && entry.sessionId) {
        await client!.request('sessions.send', {
          sessionId: entry.sessionId,
          message: entry.content,
          content: entry.content,
          mode: entry.mode ?? 'send',
          attachmentIds: entry.attachmentIds,
          clientRequestId: entry.clientRequestId,
        })
        // Mark optimistic message as synced.
        const list = messagesBySession.value[entry.sessionId] ?? []
        messagesBySession.value = {
          ...messagesBySession.value,
          [entry.sessionId]: list.map(m =>
            m.clientRequestId === entry.clientRequestId ? { ...m, deliveryStatus: 'synced' } : m,
          ),
        }
      }
      else if (entry.kind === 'notes.quickCapture') {
        await client!.request('notes.quickCapture', {
          content: entry.content,
          tags: entry.tags ?? [],
          sessionId: entry.sessionId,
          attachmentIds: entry.attachmentIds,
          clientRequestId: entry.clientRequestId,
        })
        quickNotes.value = quickNotes.value.map(n =>
          n.clientRequestId === entry.clientRequestId ? { ...n, synced: true } : n,
        )
      }
    })
    outboxItems.value = offlineOutbox.list(activeHost.value.hostId)
    if (res.delivered > 0) {
      toast({
        title: i18n.global.t('toast.outboxFlushed', { count: res.delivered }),
        variant: 'success',
      })
    }
    return res
  }

  async function sendMessage(
    content: string,
    mode: SendMessageMode = 'send',
    extras: { attachments?: MessageAttachment[], voiceClip?: MessageVoiceClip } = {},
  ): Promise<void> {
    const session = activeSession.value
    if (!session || !activeHost.value)
      return

    await triggerHapticImpact(mode === 'steer' ? 'medium' : 'light', hapticsEnabled.value)
    const clientRequestId = createClientRequestId('send')

    // Upload real binary attachment chunks over E2EE before dispatching sessions.send (L092).
    const uploadedAttachmentIds: string[] = []
    const normalizedAttachments: MessageAttachment[] = []
    if (extras.attachments?.length) {
      for (const att of extras.attachments) {
        if (att.attachmentId) {
          uploadedAttachmentIds.push(att.attachmentId)
          normalizedAttachments.push({ ...att, uploadStatus: 'uploaded', uploadProgress: 1 })
        }
        else if (att.file && client && isConnected.value) {
          const receipt = await uploadEncryptedAttachment(client, att.file, {
            name: att.name,
            mimeType: att.mimeType,
          })
          uploadedAttachmentIds.push(receipt.attachmentId)
          normalizedAttachments.push({
            id: att.id,
            attachmentId: receipt.attachmentId,
            name: receipt.name,
            mimeType: receipt.mimeType,
            sizeBytes: receipt.sizeBytes,
            sha256: receipt.sha256,
            uploadStatus: 'uploaded',
            uploadProgress: 1,
          })
        }
        else {
          normalizedAttachments.push({ ...att })
        }
      }
    }

    // Queue in persistent encrypted offline outbox when temporarily disconnected (L077).
    if (!client || !isConnected.value) {
      const text = content || extras.voiceClip?.transcript || '[Attachment]'
      await offlineOutbox.enqueue({
        clientRequestId,
        hostId: activeHost.value.hostId,
        kind: 'sessions.send',
        sessionId: session.id,
        content: text,
        mode,
        attachmentIds: uploadedAttachmentIds.length > 0 ? uploadedAttachmentIds : undefined,
      })
      outboxItems.value = offlineOutbox.list(activeHost.value.hostId)
      const pendingMsg: CompanionMessage = {
        id: `msg-outbox-${clientRequestId}`,
        sessionId: session.id,
        role: 'user',
        content: text,
        steered: mode === 'steer',
        deliveryStatus: 'pending',
        clientRequestId,
        attachments: normalizedAttachments.length > 0 ? normalizedAttachments : undefined,
        voiceClip: extras.voiceClip,
        createdAt: Date.now(),
      }
      messagesBySession.value = {
        ...messagesBySession.value,
        [session.id]: [...(messagesBySession.value[session.id] ?? []), pendingMsg],
      }
      toast({ title: i18n.global.t('toast.queuedOffline'), variant: 'info' })
      return
    }

    const res = await client.request<{ userMessage?: CompanionMessage }>('sessions.send', {
      sessionId: session.id,
      message: content || extras.voiceClip?.transcript || '[Attachment]',
      content,
      mode,
      attachmentIds: uploadedAttachmentIds.length > 0 ? uploadedAttachmentIds : undefined,
      attachments: normalizedAttachments.length > 0 ? normalizedAttachments : undefined,
      voiceClip: extras.voiceClip,
      clientRequestId,
    })

    const userMsg: CompanionMessage = res.userMessage ?? {
      id: `msg-user-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`,
      sessionId: session.id,
      role: 'user',
      content: content || extras.voiceClip?.transcript || '[Voice Note]',
      steered: mode === 'steer',
      deliveryStatus: 'synced',
      clientRequestId,
      attachments: normalizedAttachments.length > 0 ? normalizedAttachments : undefined,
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

  /**
   * Emergency cascade Kill-Switch stopping a Lead session and all spawned Worker descendants (L080).
   */
  async function cancelSessionTree(sessionId = activeSession.value?.id): Promise<void> {
    if (!client || !sessionId)
      return
    await triggerHapticNotification('warning', hapticsEnabled.value)
    const res = await client.request<{ cancelledSessionIds?: string[] }>('sessions.cancelTree', {
      sessionId,
      reason: 'Emergency Kill-Switch triggered on mobile',
    })
    const count = res?.cancelledSessionIds?.length ?? 1
    toast({
      title: i18n.global.t('toast.killSwitchDone', { count }),
      variant: 'warning',
    })
    void refreshWorkspace()
    void refreshDag()
  }

  async function createSession(opts: {
    title?: string
    executor: SessionExecutor
    executorProfileId?: string
    model?: string
    reasoningEffort?: string
    projectId?: string
    workspaceStrategy?: 'reuse' | 'new_worktree'
    branch?: string
    prompt?: string
  }): Promise<CompanionSession | null> {
    if (!client)
      return null
    const res = await client.request<{ session: CompanionSession }>('sessions.create', opts)
    if (res.session) {
      sessions.value = [res.session, ...sessions.value.filter(s => s.id !== res.session.id)]
      await selectSession(res.session.id)
      void refreshDag()
      toast({
        title: i18n.global.t('toast.sessionCreated', { title: res.session.title }),
        variant: 'success',
      })
      return res.session
    }
    return null
  }

  async function loadWorktreeDiffFile(sessionId: string, filePath?: string): Promise<DiffFileSummary[]> {
    if (!client)
      return []
    const res = await client.request<{ files?: DiffFileSummary[] }>('worktree.diffFile', {
      sessionId,
      ...(filePath ? { filePath } : {}),
    })
    return res?.files ?? []
  }

  async function mergeWorktreeBack(
    sessionId: string,
    action: 'merge_back' | 'discard' = 'merge_back',
  ): Promise<{ ok: boolean, message: string, conflicts?: string[] }> {
    if (!client)
      throw new CompanionProtocolError('NOT_CONNECTED', 'Not connected to host.')
    const auth = await authenticateBiometric(
      action === 'merge_back' ? 'Confirm merging worktree changes back to desktop branch' : 'Confirm discarding worktree changes',
      { allowWebFallbackConfirm: true },
    )
    if (!auth.verified) {
      await triggerHapticNotification('warning', hapticsEnabled.value)
      return { ok: false, message: 'Biometric confirmation cancelled.' }
    }
    const res = await client.request<{ ok: boolean, message: string, conflicts?: string[] }>('worktree.mergeBack', {
      sessionId,
      action,
      biometricVerifiedAt: auth.verifiedAt ?? Date.now(),
    })
    await triggerHapticNotification(res.ok ? 'success' : 'error', hapticsEnabled.value)
    toast({ title: res.message, variant: res.ok ? 'success' : 'warning' })
    return res
  }

  async function dispatchOiuAction(
    cardId: string,
    action: string,
    payload: Record<string, unknown> = {},
    sideEffect = false,
  ): Promise<void> {
    const session = activeSession.value
    if (!client || !session)
      return
    await triggerHapticImpact('light', hapticsEnabled.value)
    const res = await client.request<{ routedToInbox?: boolean, message?: string }>('ui.dispatchAction', {
      sessionId: session.id,
      cardId,
      action,
      payload,
      sideEffect,
    })
    if (res?.routedToInbox) {
      toast({ title: res.message || i18n.global.t('toast.actionRoutedInbox'), variant: 'info' })
    }
  }

  async function syncOiuState(cardId: string, state: Record<string, unknown>): Promise<void> {
    const session = activeSession.value
    if (!client || !session)
      return
    await client.request('ui.syncState', {
      sessionId: session.id,
      cardId,
      state,
    })
  }

  async function refreshPreviews(sessionId = activeSession.value?.id): Promise<void> {
    if (!client)
      return
    try {
      const res = await client.request<{ previews?: CompanionPreviewItem[] }>('preview.list', {
        ...(sessionId ? { sessionId } : {}),
      })
      previews.value = res?.previews ?? []
    }
    catch {
      previews.value = []
    }
  }

  async function capturePreviewSnapshot(previewId?: string): Promise<CompanionPreviewSnapshot | null> {
    const session = activeSession.value
    if (!client || !session)
      return null
    const snap = await client.request<CompanionPreviewSnapshot>('preview.snapshot', {
      sessionId: session.id,
      ...(previewId ? { previewId } : {}),
      maxWidth: 780,
    })
    activePreviewSnapshot.value = snap
    return snap
  }

  async function annotatePreviewAndSteer(previewId: string, xRatio: number, yRatio: number, note: string): Promise<void> {
    const session = activeSession.value
    if (!client || !session || !note.trim())
      return
    await triggerHapticImpact('medium', hapticsEnabled.value)
    await client.request('preview.annotateSteer', {
      sessionId: session.id,
      previewId,
      xRatio,
      yRatio,
      note: note.trim(),
    })
    toast({ title: i18n.global.t('toast.previewSteered'), variant: 'success' })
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

    // High-risk ToolGateway execution & budget escalations require biometric confirmation gate (L085).
    const requiresBiometric =
      (target?.kind === 'permission_approval' && target.risk === 'execute' && params.decision === 'approve')
      || (target?.kind === 'budget_extension' && params.decision === 'extend_budget')

    let biometricVerifiedAt = params.biometricVerifiedAt
    if (requiresBiometric && !biometricVerifiedAt) {
      const auth = await authenticateBiometric(
        target?.toolName ? `Approve high-risk ${target.toolName}` : 'Approve high-risk desktop action',
        { allowWebFallbackConfirm: true },
      )
      mobileTelemetry.record({
        eventType: 'biometric_gate',
        errorCode: auth.verified ? 'VERIFIED' : 'CANCELLED',
        hostId: activeHost.value?.hostId,
      })
      if (!auth.verified) {
        await triggerHapticNotification('warning', hapticsEnabled.value)
        throw new CompanionProtocolError('BIOMETRIC_CANCELLED', 'Biometric verification was cancelled.')
      }
      biometricVerifiedAt = auth.verifiedAt ?? Date.now()
    }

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
        additionalAutoTurns: params.additionalAutoTurns,
        resolvedBy: 'mobile',
      }
    }

    try {
      const res = await client.request<{ item: HumanInboxItem }>('inbox.resolve', {
        ...params,
        kind: target?.kind ?? params.kind,
        ...(biometricVerifiedAt ? { biometricVerifiedAt } : {}),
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
      else if (params.decision === 'extend_budget') {
        toast({ title: i18n.global.t('inbox.resolvedExtend'), variant: 'success' })
      }
      else {
        toast({
          title: i18n.global.t('inbox.toastAnswered', { executor: target?.executor || 'Agent' }),
          variant: 'success',
        })
      }

      syncNativeAmbientSurfaces()
      return res.item
    }
    catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error)
      // Gracefully reconcile when desktop already resolved/expired this item before mobile submitted (L087).
      if (errMsg.includes('INBOX_ITEM_ALREADY_RESOLVED') || errMsg.includes('EXPIRED')) {
        await refreshWorkspace()
        toast({ title: i18n.global.t('inbox.toastAlreadyResolvedDesktop'), variant: 'info' })
        const reconciled = inboxItems.value.find(i => i.id === params.itemId)
        if (reconciled)
          return reconciled
      }
      if (previousSnapshot)
        upsertInboxItem(previousSnapshot)
      await triggerHapticNotification('error', hapticsEnabled.value)
      throw error
    }
  }

  async function captureQuickNote(
    text: string,
    tags: string[] = [],
    linkActiveSession = true,
    attachmentIds?: string[],
  ): Promise<QuickCaptureNote | null> {
    const clean = text.trim()
    if (!clean)
      return null

    const clientRequestId = createClientRequestId('note')
    if (!client || !isConnected.value) {
      if (!activeHost.value)
        return null
      await offlineOutbox.enqueue({
        clientRequestId,
        hostId: activeHost.value.hostId,
        kind: 'notes.quickCapture',
        sessionId: linkActiveSession ? activeSession.value?.id : undefined,
        content: clean,
        tags,
        attachmentIds,
      })
      outboxItems.value = offlineOutbox.list(activeHost.value.hostId)
      const localNote: QuickCaptureNote = {
        id: `note-local-${clientRequestId}`,
        text: clean,
        tags,
        sessionId: linkActiveSession ? activeSession.value?.id : undefined,
        attachmentIds,
        createdAt: Date.now(),
        synced: false,
        clientRequestId,
      }
      quickNotes.value = [localNote, ...quickNotes.value]
      toast({ title: i18n.global.t('toast.queuedOffline'), variant: 'info' })
      return localNote
    }

    const res = await client.request<{ note: QuickCaptureNote, notes?: QuickCaptureNote[] }>('notes.quickCapture', {
      content: clean,
      text: clean,
      tags,
      sessionId: linkActiveSession ? activeSession.value?.id : undefined,
      attachmentIds,
      clientRequestId,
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

  async function consumePendingShares(): Promise<void> {
    const items = await consumeNativeShareItems()
    if (!items.length || !isPaired.value)
      return
    for (const item of items) {
      const body = [item.text, item.url].filter(Boolean).join('\n').trim()
      if (body)
        await captureQuickNote(body, ['shared'], true)
    }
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
      dagNodes.value = []
      activeSessionId.value = ''
      messagesBySession.value = {}
      queuedItemsBySession.value = {}
      inboxItems.value = []
      lastSeq.value = 0
      connectionState.value = 'disconnected'
      transportMode.value = null
      latencyMs.value = null
      pushRegistered.value = false
      void endNativeLiveActivity()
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

      case 'delegation_updated': {
        const delegation = payload.delegation as DelegationLink | undefined
        if (!delegation?.sessionId)
          return
        const list = messagesBySession.value[sessionId] ?? []
        const latest = [...list].reverse().find(m => m.role === 'assistant')
        if (latest) {
          mutateMessage(sessionId, latest.id, (m) => {
            const prev = m.delegations ?? []
            const exists = prev.some(d => d.sessionId === delegation.sessionId)
            return {
              ...m,
              delegations: exists
                ? prev.map(d => (d.sessionId === delegation.sessionId ? { ...d, ...delegation } : d))
                : [...prev, delegation],
            }
          })
        }
        void refreshDag()
        break
      }

      case 'queue_updated': {
        if (Array.isArray(payload.items)) {
          queuedItemsBySession.value = {
            ...queuedItemsBySession.value,
            [sessionId]: payload.items as CompanionQueueItem[],
          }
        }
        break
      }

      case 'ui_card_delta':
      case 'ui_card_ready': {
        const messageId = String(payload.messageId || resolveStreamMessageId(sessionId, payload))
        const card = payload.card as OiuCardPayload | undefined
        if (!card?.id)
          return
        mutateMessage(sessionId, messageId, (m) => {
          const prev = m.uiCards ?? []
          const exists = prev.some(c => c.id === card.id)
          const nextCard: OiuCardPayload = {
            ...card,
            streaming: type === 'ui_card_delta',
          }
          return {
            ...m,
            uiCards: exists
              ? prev.map(c => (c.id === card.id ? { ...c, ...nextCard } : c))
              : [...prev, nextCard],
          }
        }, payload)
        break
      }

      case 'ui_state_updated': {
        const cardId = typeof payload.cardId === 'string' ? payload.cardId : ''
        const nextState = payload.state as Record<string, unknown> | undefined
        if (!cardId || !nextState)
          return
        const list = messagesBySession.value[sessionId] ?? []
        messagesBySession.value = {
          ...messagesBySession.value,
          [sessionId]: list.map(m => (m.uiCards?.some(c => c.id === cardId)
            ? {
                ...m,
                uiCards: m.uiCards.map(c => (c.id === cardId ? { ...c, state: nextState } : c)),
              }
            : m)),
        }
        break
      }

      case 'relay_token_renewed': {
        if (activeHost.value && typeof payload.relayToken === 'string') {
          const idx = pairedHosts.value.findIndex(h => h.hostId === activeHost.value!.hostId)
          if (idx !== -1) {
            pairedHosts.value[idx] = {
              ...pairedHosts.value[idx]!,
              relayToken: payload.relayToken,
              ...(typeof payload.relayUrl === 'string' ? { relayUrl: payload.relayUrl } : {}),
              ...(typeof payload.expiresAt === 'number' ? { relayExpiresAt: payload.expiresAt } : {}),
            }
            void persistHosts()
          }
        }
        break
      }

      case 'host_theme_changed': {
        const mode = payload.mode as CompanionThemeSyncState['mode'] | undefined
        if (followDesktopTheme.value && (mode === 'system' || mode === 'light' || mode === 'dark')) {
          applyDesktopThemeSync(mode, payload.highContrast === true)
        }
        break
      }

      case 'host_key_rotated': {
        toast({ title: i18n.global.t('toast.hostKeyRotated'), variant: 'warning' })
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
        syncNativeAmbientSurfaces()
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
        syncNativeAmbientSurfaces()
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

  function getRemoteAsrBridge() {
    if (!client || !isConnected.value)
      return null
    const activeClient = client
    return {
      transcribeChunk: (input: { streamId: string, locale: string, pcmBase64: string }) =>
        activeClient.request<{ transcript?: string }>('voice.transcribeChunk', input),
      finish: (input: { streamId: string, locale: string }) =>
        activeClient.request<{ transcript?: string }>('voice.finish', input),
    }
  }

  return {
    getRemoteAsrBridge,
    connectionState,
    transportMode,
    transportPreference,
    latencyMs,
    lastError,
    hapticsEnabled,
    followDesktopTheme,
    pushRegistered,
    activeHost,
    pairedHosts,
    sessions,
    dagNodes,
    projects,
    capabilities,
    filteredSessions,
    activeSessionId,
    messagesBySession,
    queuedItemsBySession,
    previews,
    activePreviewSnapshot,
    loadingSession,
    loadingOlderHistory,
    searchQuery,
    selectedProjectId,
    inboxItems,
    quickNotes,
    outboxItems,
    lastSeq,
    drawerOpen,
    quickCaptureOpen,
    settingsOpen,
    newSessionOpen,
    modelConfigOpen,
    previewSheetOpen,
    pulseSheetOpen,
    isConnected,
    isPaired,
    leadSessions,
    workerSessions,
    recentSessions,
    activeSession,
    activeMessages,
    activeQueuedItems,
    activeSessionHasMoreHistory,
    isActiveSessionStreaming,
    activeWorkerCount,
    pendingInboxItems,
    resolvedInboxItems,
    pendingInboxCount,
    pendingOutboxCount,
    activeSessionPendingInboxCount,
    mikoPresenceState,
    hydratePersistedState,
    setTransportPreference,
    setHapticsEnabled,
    setFollowDesktopTheme,
    connectLive,
    reconnectPairedHost,
    connectFromDeepLink,
    connectFromUrlQuery,
    refreshWorkspace,
    refreshDag,
    refreshCapabilities,
    refreshProjects,
    refreshQueue,
    manageQueue,
    configureActiveSession,
    selectSession,
    loadOlderMessages,
    resumeForeground,
    flushOfflineOutbox,
    sendMessage,
    cancelGeneration,
    cancelSessionTree,
    createSession,
    loadWorktreeDiffFile,
    mergeWorktreeBack,
    dispatchOiuAction,
    syncOiuState,
    refreshPreviews,
    capturePreviewSnapshot,
    annotatePreviewAndSteer,
    resolveInboxItem,
    captureQuickNote,
    consumePendingShares,
    disconnectAndUnpair,
    applyStreamEvent,
  }
})
