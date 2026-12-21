export type CompanionPlatform = 'macos' | 'windows' | 'linux' | 'ios' | 'android' | 'web' | (string & {})

export type CompanionTransportMode = 'lan' | 'relay'

export type CompanionTransportPreference = 'auto' | 'lan' | 'relay'

export type CompanionConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error'

export interface PairingPayload {
  v: 1
  hostId: string
  hostName: string
  platform: CompanionPlatform
  lanUrl?: string
  relayUrl?: string
  relayToken?: string
  roomId: string
  hostPublicKeyB64: string
  pairingCode: string
  expiresAt: number
}

export interface E2EEFrame {
  v: 1
  iv: string
  ct: string
  seq: number
  sender: 'host' | 'mobile'
}

export type CompanionRpcMethod =
  | 'host.info'
  | 'host.capabilities'
  | 'host.themeSync'
  | 'projects.list'
  | 'sessions.list'
  | 'sessions.search'
  | 'sessions.dag'
  | 'sessions.read'
  | 'sessions.subscribe'
  | 'sessions.send'
  | 'sessions.create'
  | 'sessions.configure'
  | 'sessions.queue'
  | 'sessions.cancel'
  | 'sessions.cancelTree'
  | 'worktree.status'
  | 'worktree.diffFile'
  | 'worktree.mergeBack'
  | 'attachments.prepare'
  | 'attachments.chunk'
  | 'attachments.commit'
  | 'ui.dispatchAction'
  | 'ui.syncState'
  | 'preview.list'
  | 'preview.snapshot'
  | 'preview.annotateSteer'
  | 'push.register'
  | 'push.unregister'
  | 'voice.transcribeChunk'
  | 'voice.finish'
  | 'inbox.list'
  | 'inbox.resolve'
  | 'notes.quickCapture'

export interface CompanionRpcRequest<TParams = Record<string, unknown>> {
  kind?: 'rpc_request'
  id: string
  method: CompanionRpcMethod
  params?: TParams
}

export interface CompanionRpcError {
  code: string
  message: string
}

export interface CompanionRpcResponse<TResult = unknown> {
  kind?: 'rpc_response'
  id: string
  ok: boolean
  result?: TResult
  error?: CompanionRpcError
}

export type CompanionStreamEventType =
  | 'message_delta'
  | 'message_complete'
  | 'thinking_delta'
  | 'tool_call'
  | 'tool_result'
  | 'diff_summary'
  | 'status_change'
  | 'inbox_created'
  | 'inbox_resolved'
  | 'delegation_updated'
  | 'queue_updated'
  | 'ui_card_delta'
  | 'ui_card_ready'
  | 'ui_state_updated'
  | 'relay_token_renewed'
  | 'host_theme_changed'
  | 'host_key_rotated'
  | 'preview_updated'
  | 'live_activity_update'
  | 'error'

export interface CompanionStreamEvent<TPayload = Record<string, unknown>> {
  seq: number
  sessionId: string
  timestamp: number
  type: CompanionStreamEventType
  payload: TPayload
}

export interface CompanionThemeSyncState {
  mode: 'system' | 'light' | 'dark'
  highContrast: boolean
  updatedAt: number
}

export interface CompanionHostInfo {
  hostId: string
  hostName: string
  platform: CompanionPlatform
  appVersion: string
  protocolVersion: 1
  transportMode: CompanionTransportMode
  keyFingerprint: string
  deviceId?: string
  lanUrl?: string
  relayUrl?: string
  roomId: string
  latencyMs?: number
  theme?: CompanionThemeSyncState
  connectedAt: number
}

export type SessionRole = 'lead' | 'worker' | 'recent'

export type SessionStatus = 'idle' | 'running' | 'streaming' | 'waiting_input' | 'completed' | 'error'

export type SessionExecutor = 'Pi · Lead' | 'Claude Code' | 'Codex' | 'Pi' | (string & {})

export interface CompanionSession {
  id: string
  title: string
  role: SessionRole
  executor: SessionExecutor
  executorProfileId?: string
  model?: string
  reasoningEffort?: string
  branch?: string
  worktree?: string
  worktreeId?: string
  worktreeDirty?: boolean
  projectId?: string
  status: SessionStatus
  parentSessionId?: string
  taskId?: string
  runGroupId?: string
  dependsOn?: string[]
  hopDepth?: number
  summary?: string
  updatedAt: number
  unreadCount?: number
  pendingInboxCount?: number
  blockedReason?: string
}

export interface CompanionDagNode {
  sessionId: string
  title: string
  role: 'lead' | 'worker' | 'peer'
  status: SessionStatus
  executor: SessionExecutor
  executorProfileId: string
  parentSessionId?: string
  taskId?: string
  runGroupId?: string
  dependsOn: string[]
  hopDepth: number
  pendingInboxCount: number
  worktreeBranch?: string
  blockedReason?: string
}

export interface CompanionQueueItem {
  id: string
  sessionId: string
  text: string
  createdAt: number
  order: number
  attachmentCount?: number
  status: 'queued' | 'dispatched' | 'cancelled'
}

export interface CompanionExecutorModelOption {
  id: string
  label: string
  provider?: string
  reasoningEfforts?: string[]
}

export interface CompanionExecutorCapability {
  profileId: string
  kind: string
  label: string
  available: boolean
  unavailableReason?: string
  defaultModel?: string
  models: CompanionExecutorModelOption[]
  supportsWorktree?: boolean
}

export interface CompanionProjectSummary {
  id: string
  name: string
  rootPath: string
  defaultBranch?: string
  activeSessionCount?: number
}

export interface DiffLine {
  type: 'context' | 'add' | 'del' | 'hunk'
  content: string
  oldLine?: number
  newLine?: number
}

export interface DiffFileSummary {
  path: string
  additions: number
  deletions: number
  status: 'modified' | 'added' | 'deleted'
  lines: DiffLine[]
  truncated?: boolean
}

export interface DiffSummaryPayload {
  id: string
  title: string
  branch?: string
  additions: number
  deletions: number
  files: DiffFileSummary[]
}

export interface DelegationLink {
  sessionId: string
  executor: SessionExecutor
  title: string
  branch?: string
  status: SessionStatus
  pendingInboxCount?: number
  blockedReason?: string
}

export interface MessageToolCall {
  id: string
  name: string
  status: 'pending' | 'running' | 'done' | 'error'
  summary?: string
  input?: string
  output?: string
  error?: string
  durationMs?: number
}

export interface OiuCardPayload {
  id: string
  kind: 'sandbox-ui' | 'openui' | 'chart' | 'form' | 'table'
  title?: string
  streaming?: boolean
  spec: Record<string, unknown>
  state?: Record<string, unknown>
}

export interface MessageAttachment {
  id: string
  attachmentId?: string
  name: string
  mimeType: string
  previewUrl?: string
  sizeBytes?: number
  sha256?: string
  uploadProgress?: number
  uploadStatus?: 'local' | 'uploading' | 'uploaded' | 'error'
  file?: File
}

export interface MessageVoiceClip {
  src?: string
  durationMs: number
  peaks: number[]
  transcript?: string
}

export interface CompanionMessage {
  id: string
  sessionId: string
  role: 'user' | 'assistant' | 'system'
  authorName?: string
  executor?: SessionExecutor
  content: string
  reasoning?: string
  reasoningDurationMs?: number
  streaming?: boolean
  steered?: boolean
  steerDirective?: string
  deliveryStatus?: 'pending' | 'synced' | 'failed'
  clientRequestId?: string
  toolCalls?: MessageToolCall[]
  diff?: DiffSummaryPayload
  uiCards?: OiuCardPayload[]
  delegations?: DelegationLink[]
  attachments?: MessageAttachment[]
  voiceClip?: MessageVoiceClip
  createdAt: number
}

export type SendMessageMode = 'send' | 'steer' | 'queue' | 'restart'

export type InboxItemKind =
  | 'permission_approval'
  | 'worker_ask'
  | 'budget_extension'
  | 'secret_vault_handoff'

export type InboxDecision = 'approve' | 'deny' | 'answer' | 'extend_budget'

export interface InboxChoiceOption {
  id: string
  label: string
  description?: string
}

export interface HumanInboxItem {
  id: string
  sessionId: string
  sessionTitle: string
  executor: SessionExecutor
  branch?: string
  kind: InboxItemKind
  status: 'pending' | 'resolved'
  title: string
  summary: string
  createdAt: number
  resolvedAt?: number
  expiresAt?: number
  /** For `permission_approval` */
  toolName?: string
  commandInput?: string
  cwd?: string
  risk?: 'read' | 'write' | 'execute'
  /** For `worker_ask` & `budget_extension` */
  question?: string
  options?: InboxChoiceOption[]
  multiple?: boolean
  allowCustom?: boolean
  /** For `secret_vault_handoff` — ALWAYS desktop-only */
  vaultKeyName?: string
  desktopOnlyReason?: string
  /** Resolution metadata */
  resolution?: {
    decision: InboxDecision
    selectedOptions?: string[]
    text?: string
    remember?: boolean
    additionalAutoTurns?: number
    resolvedBy: 'mobile' | 'desktop'
  }
}

export interface InboxResolveParams {
  itemId: string
  kind?: InboxItemKind
  decision: InboxDecision
  selectedOptions?: string[]
  text?: string
  remember?: boolean
  additionalAutoTurns?: number
  biometricVerifiedAt?: number
}

export interface QuickCaptureNote {
  id: string
  text: string
  tags: string[]
  sessionId?: string
  attachmentIds?: string[]
  createdAt: number
  synced: boolean
  clientRequestId?: string
}

export interface CompanionPreviewItem {
  id: string
  sessionId: string
  kind: 'browser' | 'html' | 'image' | 'device'
  title: string
  url?: string
  consoleErrorCount: number
  updatedAt: number
}

export interface CompanionPreviewSnapshot {
  previewId: string
  sessionId: string
  title: string
  mimeType: string
  width: number
  height: number
  imageBase64: string
  consoleErrors: string[]
  capturedAt: number
}

export interface PairedHostRecord {
  hostId: string
  hostName: string
  platform: CompanionPlatform
  deviceId?: string
  identityFingerprint?: string
  lanUrl?: string
  relayUrl?: string
  relayToken?: string
  relayExpiresAt?: number
  roomId: string
  hostPublicKeyB64: string
  /** Ephemeral pairing code — stripped after persistent device trust is established (L075/L078). */
  pairingCode?: string
  keyFingerprint: string
  mode: CompanionTransportMode
  pairedAt: number
  lastConnectedAt?: number
  latencyMs?: number
}

export class CompanionProtocolError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'CompanionProtocolError'
    this.code = code
  }
}
