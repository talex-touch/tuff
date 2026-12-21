import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from './http'
import type {
  AdminAiAdapterProtocol,
  AdminAiModelsDiscoveryResponse,
  AdminAiProvider,
  AdminAiProviderTestResult,
  AdminAiScene,
  AdminAiSceneBinding,
  AdminAiUsageResponse,
  AdminAuditExportJsonResponse,
  AdminAuditsListResponse,
  AdminBootstrapStatus,
  AdminExchangeHistoryResponse,
  AdminPluginScanWaiverItem,
  AdminStoreReviewItem,
  AdminUsageResponse,
  AdminUserDeletionResponse,
  AdminUserItem,
  ApiKeyItem,
  AuthUser,
  ConnectedDevice,
  DashboardPluginItem,
  DeviceAuthInfoResponse,
  ExchangeLatestResponse,
  PaginationMeta,
  PluginScanWaiverRuleId,
  PrivacySettings,
  ReleaseItem,
  SecuritySettings,
  SigningKeyItem,
  UpdateAnnouncementItem,
} from './types'

/**
 * Single source of truth for every same-origin /api/* endpoint consumed by apps/nexus-console.
 * Strictly aligned with the slimmed apps/nexus-api route surface.
 */
export const API_ROUTES = {
  auth: {
    csrf: '/api/auth/csrf',
    me: '/api/auth/me',
    profile: '/api/auth/profile',
    verify: '/api/auth/verify',
    bindEmail: '/api/auth/bind-email',
    signInToken: '/api/auth/sign-in-token',
    oauthGitHub: '/api/auth/signin/github',
    oauthLinuxDo: '/api/auth/signin/linuxdo',
    emailSignIn: '/api/auth/signin/email',
    credentialsSignIn: '/api/auth/signin/credentials',
    signOut: '/api/auth/signout',
    adminBootstrapStatus: '/api/auth/admin-bootstrap/status',
    adminBootstrapPromote: '/api/auth/admin-bootstrap/promote',
  },
  passkeys: {
    options: '/api/passkeys/options',
    verify: '/api/passkeys/verify',
    registerOptions: '/api/passkeys/register-options',
    registerVerify: '/api/passkeys/register-verify',
  },
  deviceAuth: {
    info: '/api/app-auth/device/info',
    approve: '/api/app-auth/device/approve',
    cancel: '/api/app-auth/device/cancel',
    presence: '/api/app-auth/device/presence',
  },
  account: {
    exportData: '/api/user/me/export',
    deleteMe: '/api/user/me',
    privacySettings: '/api/dashboard/privacy-settings',
    securitySettings: '/api/dashboard/security-settings',
    apiKeys: '/api/dashboard/api-keys',
    apiKeyById: (id: string) => `/api/dashboard/api-keys/${encodeURIComponent(id)}`,
  },
  devices: {
    list: '/api/devices',
    rename: '/api/devices/rename',
    trust: '/api/devices/trust',
    revoke: '/api/devices/revoke',
  },
  plugins: {
    list: '/api/dashboard/plugins',
    create: '/api/dashboard/plugins',
    byId: (id: string) => `/api/dashboard/plugins/${encodeURIComponent(id)}`,
    status: (id: string) => `/api/dashboard/plugins/${encodeURIComponent(id)}/status`,
    versions: (id: string) => `/api/dashboard/plugins/${encodeURIComponent(id)}/versions`,
    versionById: (id: string, versionId: string) =>
      `/api/dashboard/plugins/${encodeURIComponent(id)}/versions/${encodeURIComponent(versionId)}`,
    signingKeys: '/api/dashboard/plugin-signing-keys',
    signingKeyById: (keyId: string) => `/api/dashboard/plugin-signing-keys/${encodeURIComponent(keyId)}`,
  },
  admin: {
    usage: '/api/admin/usage',
    users: '/api/admin/users',
    userRole: (id: string) => `/api/admin/users/${encodeURIComponent(id)}/role`,
    userStatus: (id: string) => `/api/admin/users/${encodeURIComponent(id)}/status`,
    userDeletion: (id: string) => `/api/admin/users/${encodeURIComponent(id)}/deletion`,
    pendingPlugins: '/api/admin/plugins/pending',
    storePlugins: '/api/admin/store/plugins',
    storePluginStatus: (id: string) => `/api/admin/store/plugins/${encodeURIComponent(id)}/status`,
    pendingReviews: '/api/admin/store/reviews/pending',
    reviewStatus: (id: string) => `/api/admin/store/reviews/${encodeURIComponent(id)}/status`,
    pluginScanWaivers: '/api/admin/plugin-scan-waivers',
    pluginScanWaiverById: (id: string) => `/api/admin/plugin-scan-waivers/${encodeURIComponent(id)}`,
    releases: '/api/releases',
    releaseByTag: (tag: string) => `/api/releases/${encodeURIComponent(tag)}`,
    publishRelease: (tag: string) => `/api/releases/${encodeURIComponent(tag)}/publish`,
    updates: '/api/updates',
    updateById: (id: string) => `/api/updates/${encodeURIComponent(id)}`,
    exchangeLatest: '/api/exchange/latest',
    exchangeRefresh: '/api/admin/exchange/refresh',
    exchangeHistory: '/api/admin/exchange/history',
    maintenanceRetention: '/api/admin/maintenance/retention',
    audits: '/api/admin/audits',
    auditsExport: '/api/admin/audits/export',
    aiProviders: '/api/admin/ai/providers',
    aiProviderModels: '/api/admin/ai/providers/models',
    aiProviderTest: '/api/admin/ai/providers/test',
    aiProviderById: (id: string) => `/api/admin/ai/providers/${encodeURIComponent(id)}`,
    aiProviderCheck: (id: string) => `/api/admin/ai/providers/${encodeURIComponent(id)}/check`,
    aiProviderModelsById: (id: string) => `/api/admin/ai/providers/${encodeURIComponent(id)}/models`,
    aiScenes: '/api/admin/ai/scenes',
    aiSceneById: (id: string) => `/api/admin/ai/scenes/${encodeURIComponent(id)}`,
    aiUsage: '/api/admin/ai/usage',
  },
} as const

export const consoleApi = {
  // ─── Auth & Passkeys ──────────────────────────────────────────────────────
  getMe: () => apiGet<AuthUser | null>(API_ROUTES.auth.me),
  updateProfile: (payload: { name?: string | null, image?: string | null, locale?: 'en' | 'zh' | null }) =>
    apiPatch<AuthUser>(API_ROUTES.auth.profile, payload, undefined, { withCsrf: true }),
  verifyEmail: (payload: { email: string, token: string }) =>
    apiPost<{ success: boolean }>(API_ROUTES.auth.verify, payload),
  bindEmail: (payload: { email?: string, skip?: boolean }) =>
    apiPost<{ success?: boolean, ok?: boolean, email?: string, skipped?: boolean }>(
      API_ROUTES.auth.bindEmail,
      payload,
      undefined,
      { withCsrf: true },
    ),
  requestEmailSignIn: (payload: { email: string, callbackUrl?: string }) =>
    apiPost<{ ok?: boolean, url?: string }>(
      API_ROUTES.auth.emailSignIn,
      payload,
      undefined,
      { withCsrf: true },
    ),
  signInWithLoginToken: (payload: { loginToken: string, callbackUrl?: string }) =>
    apiPost<{ ok?: boolean, url?: string, user?: AuthUser }>(
      API_ROUTES.auth.credentialsSignIn,
      payload,
      undefined,
      { withCsrf: true },
    ),
  signOut: () => apiPost<{ ok?: boolean }>(API_ROUTES.auth.signOut, {}, undefined, { withCsrf: true }),
  getAdminBootstrapStatus: () =>
    apiGet<AdminBootstrapStatus>(API_ROUTES.auth.adminBootstrapStatus),
  promoteAdminBootstrap: (payload: { secret: string }) =>
    apiPost<{ success: boolean, user: { id: string, email: string, role: string } }>(
      API_ROUTES.auth.adminBootstrapPromote,
      payload,
      undefined,
      { withCsrf: true },
    ),
  getPasskeyOptions: (email?: string) =>
    apiGet<Record<string, unknown>>(API_ROUTES.passkeys.options, email ? { email } : undefined),
  verifyPasskey: (credential: Record<string, unknown>) =>
    apiPost<{ token: string, userVerified?: boolean }>(API_ROUTES.passkeys.verify, { credential }),
  getPasskeyRegisterOptions: () =>
    apiPost<Record<string, unknown>>(API_ROUTES.passkeys.registerOptions, {}),
  verifyPasskeyRegistration: (credential: Record<string, unknown>) =>
    apiPost<{ success: boolean }>(API_ROUTES.passkeys.registerVerify, { credential }),

  // ─── Device Auth ──────────────────────────────────────────────────────────
  getDeviceAuthInfo: (code: string) =>
    apiGet<DeviceAuthInfoResponse>(API_ROUTES.deviceAuth.info, { code }),
  approveDeviceAuth: (payload: { code: string, grantType?: 'short' | 'long' }) =>
    apiPost<{ ok: boolean }>(API_ROUTES.deviceAuth.approve, payload),
  cancelDeviceAuth: (payload: { code: string }) =>
    apiPost<{ ok: boolean }>(API_ROUTES.deviceAuth.cancel, payload),
  sendDeviceAuthPresence: (payload: { code: string, state: 'opened' | 'heartbeat' | 'closed' }) =>
    apiPost<{ ok: boolean, status?: string }>(API_ROUTES.deviceAuth.presence, payload),

  // ─── Account, Security, Privacy, PATs ─────────────────────────────────────
  exportMyData: () => apiGet<Record<string, unknown>>(API_ROUTES.account.exportData),
  deleteMyAccount: (payload: { confirm: string }) =>
    apiDelete<{ deleted?: boolean, success?: boolean }>(API_ROUTES.account.deleteMe, payload),
  getPrivacySettings: () => apiGet<{ settings: PrivacySettings }>(API_ROUTES.account.privacySettings),
  updatePrivacySettings: (settings: PrivacySettings) =>
    apiPatch<{ settings: PrivacySettings }>(API_ROUTES.account.privacySettings, settings),
  getSecuritySettings: () => apiGet<{ settings: SecuritySettings }>(API_ROUTES.account.securitySettings),
  updateSecuritySettings: (settings: Partial<SecuritySettings>) =>
    apiPatch<{ settings: SecuritySettings }>(API_ROUTES.account.securitySettings, settings),
  listApiKeys: () => apiGet<{ keys: ApiKeyItem[] }>(API_ROUTES.account.apiKeys),
  createApiKey: (payload: { name: string, scopes: string[], expiresInDays?: number }) =>
    apiPost<{ key: ApiKeyItem, message?: string }>(API_ROUTES.account.apiKeys, payload),
  deleteApiKey: (id: string) =>
    apiDelete<{ success?: boolean }>(API_ROUTES.account.apiKeyById(id)),

  // ─── Devices ──────────────────────────────────────────────────────────────
  listDevices: () => apiGet<ConnectedDevice[] | { devices: ConnectedDevice[] }>(API_ROUTES.devices.list),
  renameDevice: (payload: { deviceId: string, name: string }) =>
    apiPost<{ success?: boolean }>(API_ROUTES.devices.rename, payload),
  trustDevice: (payload: { deviceId: string, trusted: boolean }) =>
    apiPost<{ success?: boolean }>(API_ROUTES.devices.trust, payload),
  revokeDevice: (payload: { deviceId: string }) =>
    apiPost<{ success?: boolean }>(API_ROUTES.devices.revoke, payload),

  // ─── Plugins & Signing Keys ───────────────────────────────────────────────
  listMyPlugins: (params?: { status?: string }) =>
    apiGet<{ plugins: DashboardPluginItem[], total?: number }>(API_ROUTES.plugins.list, params),
  createPlugin: (formData: FormData) =>
    apiPost<{ plugin: DashboardPluginItem }>(API_ROUTES.plugins.create, formData),
  updatePlugin: (id: string, formData: FormData) =>
    apiPatch<{ plugin: DashboardPluginItem }>(API_ROUTES.plugins.byId(id), formData),
  deletePlugin: (id: string) =>
    apiDelete<{ success?: boolean }>(API_ROUTES.plugins.byId(id)),
  setPluginStatus: (id: string, payload: { status: string, reason?: string }) =>
    apiPatch<{ plugin: DashboardPluginItem }>(API_ROUTES.plugins.status(id), payload),
  publishPluginVersion: (id: string, formData: FormData) =>
    apiPost<{ version: unknown }>(API_ROUTES.plugins.versions(id), formData),
  deletePluginVersion: (id: string, versionId: string) =>
    apiDelete<{ success?: boolean }>(API_ROUTES.plugins.versionById(id, versionId)),
  listSigningKeys: () =>
    apiGet<{ keys?: SigningKeyItem[], items?: SigningKeyItem[] }>(API_ROUTES.plugins.signingKeys),
  registerSigningKey: (payload: { keyId: string, publicKeyPem: string, validFrom: string, validUntil?: string }) =>
    apiPost<{ key?: SigningKeyItem }>(API_ROUTES.plugins.signingKeys, payload),
  revokeSigningKey: (keyId: string) =>
    apiDelete<{ key?: SigningKeyItem }>(API_ROUTES.plugins.signingKeyById(keyId)),

  // ─── Admin: Usage Analytics (6 dimensions) ────────────────────────────────
  getAdminUsage: (days = 30) => apiGet<AdminUsageResponse>(API_ROUTES.admin.usage, { days }),

  // ─── Admin: Audit Logs & Compliance Export ────────────────────────────────
  listAdminAudits: (params?: {
    page?: number
    limit?: number
    action?: string
    targetType?: string
    adminUserId?: string
    search?: string
    from?: string
    to?: string
  }) => apiGet<AdminAuditsListResponse>(API_ROUTES.admin.audits, params),
  exportAdminAudits: (params: {
    format: 'json' | 'csv'
    action?: string
    targetType?: string
    adminUserId?: string
    search?: string
    from?: string
    to?: string
    limit?: number
  }) =>
    params.format === 'csv'
      ? apiGet<string>(API_ROUTES.admin.auditsExport, params, { Accept: 'text/csv' })
      : apiGet<AdminAuditExportJsonResponse>(API_ROUTES.admin.auditsExport, params),

  // ─── Admin: Users ─────────────────────────────────────────────────────────
  listAdminUsers: (params: { page?: number, limit?: number, q?: string, role?: string, status?: string }) =>
    apiGet<{ users: AdminUserItem[], pagination: PaginationMeta }>(API_ROUTES.admin.users, params),
  updateAdminUserRole: (id: string, role: 'admin' | 'user') =>
    apiPatch<{ user: AdminUserItem }>(API_ROUTES.admin.userRole(id), { role }),
  updateAdminUserStatus: (id: string, status: 'active' | 'disabled') =>
    apiPatch<{ user: AdminUserItem }>(API_ROUTES.admin.userStatus(id), { status }),
  requestAdminUserDeletion: (id: string, confirmEmail: string) =>
    apiPost<AdminUserDeletionResponse>(API_ROUTES.admin.userDeletion(id), { confirmEmail }),

  // ─── Admin: Store & Plugin Review ─────────────────────────────────────────
  listPendingPlugins: () =>
    apiGet<{ pendingPlugins: DashboardPluginItem[], pluginsWithPendingVersions: DashboardPluginItem[] }>(
      API_ROUTES.admin.pendingPlugins,
    ),
  listAdminStorePlugins: (params?: { page?: number, limit?: number, q?: string, status?: string }) =>
    apiGet<{ plugins: DashboardPluginItem[], pagination: PaginationMeta }>(API_ROUTES.admin.storePlugins, params),
  updateAdminStorePluginStatus: (id: string, payload: { status: string, reason?: string }) =>
    apiPatch<{ plugin: DashboardPluginItem }>(API_ROUTES.admin.storePluginStatus(id), payload),
  listPendingStoreReviews: (params?: { limit?: number, offset?: number }) =>
    apiGet<{ reviews: AdminStoreReviewItem[], total: number, limit: number, offset: number }>(
      API_ROUTES.admin.pendingReviews,
      params,
    ),
  updateStoreReviewStatus: (id: string, status: 'approved' | 'rejected') =>
    apiPatch<{ review: AdminStoreReviewItem }>(API_ROUTES.admin.reviewStatus(id), { status }),
  listPluginScanWaivers: (params?: { artifactSha256?: string }) =>
    apiGet<{ waivers: AdminPluginScanWaiverItem[] }>(API_ROUTES.admin.pluginScanWaivers, params),
  createPluginScanWaiver: (payload: {
    artifactSha256: string
    ruleId: PluginScanWaiverRuleId
    reason: string
    expiresAt: string
    ticket?: string
  }) => apiPost<{ waiver: AdminPluginScanWaiverItem }>(API_ROUTES.admin.pluginScanWaivers, payload),
  revokePluginScanWaiver: (id: string) =>
    apiDelete<{ waiver: AdminPluginScanWaiverItem }>(API_ROUTES.admin.pluginScanWaiverById(id)),

  // ─── Admin: Releases, Updates & Exchange ──────────────────────────────────
  listReleases: (params?: { channel?: string, status?: string, limit?: number, assets?: string }) =>
    apiGet<{ releases: ReleaseItem[], pageInfo?: { hasMore: boolean, nextCursor: string | null } }>(
      API_ROUTES.admin.releases,
      params,
    ),
  createRelease: (payload: {
    tag: string
    name: string
    version: string
    channel: string
    rollbackFromVersion: string
    rollbackCompatible: boolean
    notes: { en: string, zh: string }
  }) => apiPost<{ release: ReleaseItem }>(API_ROUTES.admin.releases, payload),
  updateRelease: (tag: string, payload: {
    name?: string
    channel?: string
    notes?: { en: string, zh: string }
    status?: string
  }) => apiPatch<{ release: ReleaseItem }>(API_ROUTES.admin.releaseByTag(tag), payload),
  publishRelease: (tag: string) =>
    apiPost<{ release: ReleaseItem, message?: string }>(API_ROUTES.admin.publishRelease(tag), {}),
  deleteRelease: (tag: string) =>
    apiDelete<{ success?: boolean }>(API_ROUTES.admin.releaseByTag(tag)),
  listUpdates: (params?: { scope?: string, channel?: string }) =>
    apiGet<{ updates: UpdateAnnouncementItem[] }>(API_ROUTES.admin.updates, params),
  createUpdate: (payload: {
    type: 'news' | 'announcement'
    scope: 'web' | 'system' | 'both'
    channels: string[]
    releaseTag: string | null
    title: { en: string, zh: string }
    summary: { en: string, zh: string }
    timestamp: string
    link: string
    tags: string[]
  }) => apiPost<{ update: UpdateAnnouncementItem }>(API_ROUTES.admin.updates, payload),
  updateAnnouncement: (id: string, payload: {
    type?: 'news' | 'announcement'
    scope?: 'web' | 'system' | 'both'
    channels?: string[]
    title?: { en: string, zh: string }
    summary?: { en: string, zh: string }
    timestamp?: string
    link?: string
    tags?: string[]
  }) => apiPatch<{ update: UpdateAnnouncementItem }>(API_ROUTES.admin.updateById(id), payload),
  deleteAnnouncement: (id: string) =>
    apiDelete<{ success?: boolean }>(API_ROUTES.admin.updateById(id)),
  getExchangeLatest: () => apiGet<ExchangeLatestResponse>(API_ROUTES.admin.exchangeLatest),
  refreshExchangeRates: () => apiPost<{ ok: boolean, source?: string, snapshot?: Record<string, unknown> }>(
    API_ROUTES.admin.exchangeRefresh,
    {},
  ),
  listAdminExchangeHistory: (params?: { limit?: number, offset?: number, target?: string }) =>
    apiGet<AdminExchangeHistoryResponse>(API_ROUTES.admin.exchangeHistory, params),

  // ─── Admin: Unified AI Gateway ────────────────────────────────────────────
  listAiProviders: (params?: { vendor?: string, status?: string, ownerScope?: string }) =>
    apiGet<{ providers: AdminAiProvider[], adapters?: AdminAiAdapterProtocol[] }>(API_ROUTES.admin.aiProviders, params),
  createAiProvider: (payload: {
    name: string
    displayName?: string
    vendor: string
    endpoint?: string | null
    region?: string | null
    authType?: string
    status?: 'enabled' | 'disabled'
    capabilities: Array<{ capability: string }>
    metadata?: Record<string, unknown>
    quota?: Record<string, unknown> | null
    credentials?: Record<string, unknown>
  }) => apiPost<{ provider: AdminAiProvider }>(API_ROUTES.admin.aiProviders, payload),
  updateAiProvider: (id: string, payload: {
    name?: string
    displayName?: string
    vendor?: string
    endpoint?: string | null
    region?: string | null
    authType?: string
    status?: 'enabled' | 'disabled'
    capabilities?: Array<{ capability: string }>
    metadata?: Record<string, unknown>
    quota?: Record<string, unknown> | null
    credentials?: Record<string, unknown>
  }) => apiPatch<{ provider: AdminAiProvider }>(API_ROUTES.admin.aiProviderById(id), payload),
  deleteAiProvider: (id: string) =>
    apiDelete<{ success?: boolean }>(API_ROUTES.admin.aiProviderById(id)),
  checkAiProvider: (id: string, payload?: { capability?: string, model?: string, prompt?: string }) =>
    apiPost<AdminAiProviderTestResult>(
      API_ROUTES.admin.aiProviderCheck(id),
      payload ?? {},
    ),
  fetchAiProviderModels: (payload: {
    providerId?: string
    adapterKey?: string
    vendor?: string
    endpoint?: string
    apiKey?: string
  }) => apiPost<AdminAiModelsDiscoveryResponse>(API_ROUTES.admin.aiProviderModels, payload),
  testAiProvider: (payload: {
    providerId?: string
    adapterKey?: string
    vendor?: string
    authType?: string
    endpoint?: string
    apiKey?: string
    credentials?: Record<string, unknown>
    model?: string
    defaultModel?: string
    models?: string[]
    prompt?: string
    resolvedProtocol?: string | null
  }) => apiPost<AdminAiProviderTestResult>(API_ROUTES.admin.aiProviderTest, payload),
  listAiScenes: () => apiGet<{ scenes: AdminAiScene[] }>(API_ROUTES.admin.aiScenes),
  upsertAiScene: (payload: {
    id: string
    displayName?: string
    owner?: string
    ownerScope?: string
    status: 'enabled' | 'disabled'
    requiredCapabilities: string[]
    fallback?: 'enabled' | 'disabled'
    bindings: AdminAiSceneBinding[]
  }) => apiPut<{ scene: AdminAiScene }>(API_ROUTES.admin.aiScenes, payload),
  deleteAiScene: (id: string) =>
    apiDelete<{ success?: boolean }>(API_ROUTES.admin.aiSceneById(id)),
  getAiUsage: (params?: { days?: number, providerId?: string }) =>
    apiGet<AdminAiUsageResponse>(API_ROUTES.admin.aiUsage, params),
}
