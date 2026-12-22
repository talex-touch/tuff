export interface PaginationMeta {
  page: number
  limit: number
  total: number
  totalPages: number
}

export interface AdminBootstrapStatus {
  enabled: boolean
  required: boolean
  adminExists?: boolean
  canPromote: boolean
  isFirstUser: boolean
}

export interface AuthUser {
  id: string
  email: string
  name: string | null
  image: string | null
  role: 'admin' | 'user' | string
  locale: 'en' | 'zh' | null
  emailVerified: boolean
  emailState: string
  isRestricted: boolean
  passkeyCount: number
  adminBootstrap?: AdminBootstrapStatus
}

export interface DeviceAuthInfoResponse {
  status: 'pending' | 'approved' | 'cancelled' | 'rejected' | 'expired' | string
  grantType?: 'short' | 'long'
  deviceName?: string | null
  devicePlatform?: string | null
  expiresAt?: string | number
  longTermAllowed?: boolean
  longTermReason?: string | null
  longTermSessionFresh?: boolean
  longTermSessionWindowSeconds?: number
  ipMismatch?: boolean
  ipMismatchWarning?: boolean
  allowCliIpMismatch?: boolean
  rejectReason?: string | null
  rejectMessage?: string | null
  requestIp?: string | null
  currentIp?: string | null
}

export interface LocalizedText {
  en: string
  zh: string
}

export interface ApiKeyItem {
  id: string
  name: string
  prefix?: string
  keyPrefix?: string
  scopes: string[]
  lastUsedAt?: string | null
  expiresAt?: string | null
  createdAt: string
  secretKey?: string
  secret?: string
  key?: string
}

export interface PrivacySettings {
  analytics: boolean
  crashReports: boolean
  usageData: boolean
  personalization: boolean
}

export interface SecuritySettings {
  allowCliIpMismatch: boolean
}

export interface ConnectedDevice {
  id: string
  deviceId?: string
  name?: string | null
  deviceName?: string | null
  platform?: string | null
  trusted?: boolean
  revokedAt?: string | null
  lastSeenAt?: string | null
  createdAt?: string | null
  ip?: string | null
  lastSyncedAt?: string | null
  lastPushAt?: string | null
  lastPullAt?: string | null
  syncCursor?: number | null
  syncStatus?: 'healthy' | 'stale' | 'error' | 'evicted' | 'never' | string | null
  syncErrorCode?: string | null
  quotaUsedBytes?: number | null
  quotaLimitBytes?: number | null
  quotaSharePercent?: number | null
  evictionReason?: string | null
}

export interface AdminAuditItem {
  id: string
  adminUserId: string
  adminName: string | null
  adminEmail: string | null
  action: string
  targetType: string | null
  targetId: string | null
  targetLabel: string | null
  metadata: Record<string, unknown> | null
  ip: string | null
  userAgent: string | null
  createdAt: string
}

export interface AdminAuditsListResponse {
  audits: AdminAuditItem[]
  pagination: PaginationMeta
}

export interface AdminAuditHashChainedEntry extends AdminAuditItem {
  chainIndex: number
  prevHash: string
  entryHash: string
}

export interface AdminAuditExportJsonResponse {
  schema: string
  algorithm: 'SHA-256'
  genesisHash: string
  headHash: string
  exportedAt: string
  total: number
  entries: AdminAuditHashChainedEntry[]
}

export interface PluginVersionItem {
  id: string
  version: string
  channel: 'RELEASE' | 'BETA' | 'SNAPSHOT' | string
  status: string
  changelog?: string | null
  createdAt?: string | null
}

export interface DashboardPluginItem {
  id: string
  slug: string
  name: string
  summary: string
  category: string
  artifactType?: string
  status: 'draft' | 'pending' | 'approved' | 'rejected' | string
  homepage?: string | null
  iconUrl?: string | null
  isOfficial?: boolean
  badges?: string[]
  ownerName?: string | null
  author?: { name?: string | null }
  latestVersion?: PluginVersionItem | null
  versions?: PluginVersionItem[]
  updatedAt?: string | null
  createdAt?: string | null
}

export interface SigningKeyItem {
  id?: string
  keyId: string
  algorithm?: string
  fingerprintSha256?: string
  fingerprint?: string
  publicKeyPem?: string
  status?: 'active' | 'overlap' | 'revoked' | string
  validFrom?: string | null
  validUntil?: string | null
  createdAt?: string | null
}

export interface AdminUsageResponse {
  days: number
  since?: string
  generatedAt?: string
  activeUsers: {
    dau: number
    wau: number
    mau: number
    activeDevices: number
    totalRegisteredUsers?: number
    dailySeries?: Array<{ date: string, dau: number, launches?: number, errors?: number }>
  }
  distribution?: {
    versions: Array<{
      version: string
      channel?: string
      count: number
      uniqueClients?: number
    }>
    platforms: Array<{
      platform: string
      arch?: string
      count: number
      uniqueClients?: number
    }>
  }
  regions: Array<{
    countryCode: string
    count: number
    uniqueClients?: number
  }>
  topFeatures: Array<{
    feature: string
    count: number
    uniqueClients?: number
  }>
  ecosystem: {
    topPlugins: Array<{ pluginId: string, name?: string, installs: number, actions?: number }>
    aiGateway: {
      totalRequests: number
      successCount?: number
      errorCount?: number
      successRate: number
      avgLatencyMs: number
      totalTokens: number
    }
  }
  stability?: {
    totalErrors: number
    totalLaunches: number
    errorRate: number
    byVersion: Array<{
      version: string
      errors: number
      launches?: number
      errorRate: number
    }>
  }
}

export interface AdminUserItem {
  id: string
  email: string
  name: string | null
  image: string | null
  role: 'admin' | 'user' | string
  status: 'active' | 'disabled' | 'merged' | 'deletion_pending' | string
  emailState: string
  locale: string | null
  disabledAt?: string | null
  createdAt: string
}

export interface AdminUserDeletionResponse {
  user: AdminUserItem & {
    deletionRequestedAt?: string | null
    deletionScheduledAt?: string | null
  }
  revokedDevices: number
  deletedApiKeys: number
}

export interface AdminStoreReviewItem {
  id: string
  pluginId: string
  userId: string
  rating: number
  title?: string | null
  content?: string | null
  comment?: string | null
  status: string
  createdAt: string
  author?: { name?: string | null, avatarUrl?: string | null } | null
  plugin?: { id: string, slug: string, name: string } | null
}

export type PluginScanWaiverRuleId
  = | 'PLUGIN_SCAN_PRODUCTION_DEV_SOURCE'
    | 'PLUGIN_SCAN_DYNAMIC_EXECUTION'
    | 'PLUGIN_SCAN_NATIVE_BINARY'
    | 'PLUGIN_SCAN_PERMISSION_MISMATCH'
    | 'PLUGIN_SCAN_FILE_LIMIT_EXCEEDED'

export interface AdminPluginScanWaiverItem {
  id: string
  artifactSha256: string
  ruleId: PluginScanWaiverRuleId | string
  ownerId: string
  reason: string
  ticket?: string | null
  createdAt: string
  expiresAt: string
  revokedAt?: string | null
}

export interface ReleaseItem {
  id: string
  tag: string
  name?: string | null
  version?: string | null
  channel: 'RELEASE' | 'BETA' | 'SNAPSHOT' | string
  status: 'draft' | 'published' | 'archived' | string
  rollbackFromVersion?: string | null
  rollbackCompatible?: boolean
  notes?: string | LocalizedText | null
  publishedAt?: string | null
  createdAt?: string | null
  assets?: Array<{ id: string, platform: string, arch: string, filename?: string }>
}

export interface UpdateAnnouncementItem {
  id: string
  title: string | LocalizedText
  summary?: string | LocalizedText | null
  type?: 'news' | 'release' | 'announcement' | 'config' | 'data' | string
  scope?: 'web' | 'system' | 'both' | string
  channels?: string[]
  channel?: string | null
  releaseTag?: string | null
  tags?: string[]
  link?: string | null
  timestamp?: string | null
  publishedAt?: string | null
  createdAt?: string | null
  updatedAt?: string | null
}

export interface ExchangeLatestResponse {
  base: string
  asOf?: string | null
  fetchedAt?: string | null
  providerUpdatedAt?: string | null
  source?: string
  rates: Record<string, number>
}

export interface AdminExchangeSnapshotItem {
  id: string
  baseCurrency: string
  fetchedAt: number
  providerUpdatedAt?: number | null
  providerNextUpdateAt?: number | null
}

export interface AdminExchangeHistoryResponse {
  base: string
  target?: string
  items: AdminExchangeSnapshotItem[]
  limit: number
  offset: number
}

export interface AdminAiAdapterProtocol {
  key: string
  label: string
  vendor: string
  authType: 'api_key' | 'secret_pair' | 'oauth' | 'none' | string
  capabilities: readonly string[]
  supportsStreaming: boolean
}

export interface AdminAiProviderCapability {
  id?: string
  capability: string
}

export interface AdminAiProviderProtocolAttempt {
  protocol: string
  endpoint: string
  ok: boolean
  status?: number
  latencyMs: number
  error?: string
}

export interface AdminAiProviderTestResult {
  success?: boolean
  ok?: boolean
  providerId?: string
  adapterKey?: string
  protocol?: string | null
  model?: string
  endpoint?: string
  latency?: number
  latencyMs?: number
  output?: string
  traceId?: string
  attempts?: AdminAiProviderProtocolAttempt[]
  message?: string
  error?: { code?: string, message?: string, status?: number } | string
}

export interface AdminAiModelsDiscoveryResponse {
  models: string[]
  endpoint?: string
  detectedAuthStyle?: 'bearer' | 'anthropic'
  detectedProtocolHint?: string | null
}

export interface AdminAiProvider {
  id: string
  name: string
  displayName?: string
  vendor?: string
  endpoint?: string | null
  region?: string | null
  description?: string | null
  authType?: 'api_key' | 'secret_pair' | 'oauth' | 'none' | string
  ownerScope?: 'system' | 'user' | 'workspace' | string
  status?: 'enabled' | 'disabled' | 'degraded' | string
  metadata?: {
    adapterKey?: string
    resolvedProtocol?: string
    transport?: string
    models?: string[]
    defaultModel?: string
    quota?: Record<string, unknown>
    [key: string]: unknown
  } | null
  capabilities: Array<string | AdminAiProviderCapability>
  hasCredential?: boolean
  credentialConfigured?: boolean
  quota?: {
    requestsPerMinute?: number | null
    requestsPerDay?: number | null
    tokensPerDay?: number | null
    [key: string]: unknown
  } | null
  latestHealth?: {
    success?: boolean
    latency?: number
    checkedAt?: string
  } | null
  updatedAt?: string | null
}

export interface AdminAiSceneBinding {
  providerId: string
  capability: string
  model?: string | null
  priority: number
  status: 'enabled' | 'disabled'
}

export interface AdminAiSceneReadiness {
  status: 'ready' | 'degraded' | 'disabled' | string
  missingCapabilities?: string[]
}

export interface AdminAiScene {
  id: string
  displayName?: string
  name?: string
  owner?: string
  ownerScope?: string
  status?: 'enabled' | 'disabled' | string
  requiredCapabilities?: string[]
  strategyMode?: string
  fallback?: 'enabled' | 'disabled' | string
  readiness?: AdminAiSceneReadiness | 'ready' | 'degraded' | 'disabled' | string
  bindings: AdminAiSceneBinding[]
  updatedAt?: string | null
}

export interface AdminAiUsageRow {
  providerId?: string
  providerName?: string
  model?: string
  requests: number
  successRate?: number
  avgLatencyMs: number
  totalTokens: number
}

export interface AdminAiUsageResponse {
  window?: { days: number, since: string, until: string }
  summary: {
    totalRequests?: number
    requests?: number
    successCount?: number
    failureCount?: number
    successRate: number
    avgLatencyMs: number
    totalTokens: number
  }
  byProvider?: AdminAiUsageRow[]
  byModel?: AdminAiUsageRow[]
  rows?: AdminAiUsageRow[]
}
