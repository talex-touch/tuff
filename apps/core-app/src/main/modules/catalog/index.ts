import type {
  MaybePromise,
  ModuleDestroyContext,
  ModuleInitContext,
  ModuleKey
} from '@talex-touch/utils'
import { StorageList } from '@talex-touch/utils'
import { normalizeAppSearchRankingSettings } from '@talex-touch/utils/common/storage/entity/app-settings'
import type {
  CatalogAppPriorCheckResponse,
  CatalogAppPriorRollbackRequest,
  CatalogAppPriorRollbackResponse,
  CatalogAppPriorStatusResponse,
  CatalogAppPriorSyncResponse,
  CatalogVoiceProviderCheckResponse,
  CatalogVoiceProviderPackSummary,
  CatalogVoiceProviderRollbackRequest,
  CatalogVoiceProviderRollbackResponse,
  CatalogVoiceProviderStatusResponse,
  CatalogVoiceProviderSyncResponse
} from '@talex-touch/utils/transport/events/types/catalog'
import type { HandlerContext, ITuffTransportMain } from '@talex-touch/utils/transport/main'
import { CatalogEvents } from '@talex-touch/utils/transport/events'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import {
  CATALOG_CLIENT_SDKAPI,
  CATALOG_ERROR_CODES,
  CatalogContractError,
  DomainLexiconRegistry,
  serializeDomainLexiconCatalogPack,
  type CatalogManifestV1,
  type CatalogPackRef,
  type CatalogPackType,
  type CatalogRollbackReason,
  type DomainLexiconCatalogEntryV1,
  type DomainLexiconEntry,
  type VoiceProviderRegistry
} from '@talex-touch/utils/i18n'
import {
  AppPriorCatalogRegistry,
  createBuiltinAppPriorCatalogPack,
  replaceActiveAppPriorCatalogRegistry,
  type AppPriorCatalogPackV1 as SearchAppPriorCatalogPackV1
} from '@talex-touch/utils/search'
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { createLogger } from '../../utils/logger'
import {
  getSanitizedAuthSessionState,
  performNexusRequestWithAuth,
  subscribeAuthState
} from '../auth'
import { TUFF_NEXUS_PROVIDER_ID } from '@talex-touch/utils/intelligence/nexus-provider'
import { databaseModule } from '../database'
import { getNetworkService } from '../network'
import { getRuntimeNexusBaseUrl } from '../nexus/runtime-base'
import { BaseModule } from '../abstract-base-module'
import { registerSearchRankingCatalogStateProvider } from '../box-tool/search-engine/search-ranking-catalog-state-bridge'
import {
  SqliteCatalogRepository,
  type AppPriorCatalogRepository,
  type BuiltinCatalogPack,
  type CatalogDatabase,
  type CatalogRepository,
  type CatalogRepositorySnapshot,
  type CatalogRepositoryStatus,
  type CatalogStoredPack,
  type VoiceProviderCatalogRepository
} from './catalog-repository'
import {
  NexusCatalogRemote,
  type CatalogRemote,
  type CatalogStreamClient,
  type VoiceProviderCatalogRemote
} from './catalog-remote'
import {
  PublicCdnCatalogRemote,
  type AppPriorCatalogRemote,
  type PublicCdnManifestResult
} from './public-cdn-catalog-remote'
import {
  DefaultCatalogService,
  type CatalogLogContext,
  type CatalogService,
  type CatalogServiceLogger
} from './catalog-service'
import {
  PinnedCatalogVerifier,
  type AppPriorCatalogVerifier,
  type CatalogVerifier,
  type VerifiedAppPriorCatalogPack,
  type VerifiedDomainLexiconPack,
  type VerifiedVoiceProviderPack,
  type VoiceProviderCatalogVerifier
} from './catalog-verifier'
import {
  replaceOfficialDomainLexiconRegistryForHost,
  UNIT_LEXICON_ENTRIES,
  UNIT_LEXICON_VERSION
} from '@talex-touch/utils/i18n/unit-lexicon'

const catalogLog = createLogger('CatalogModule')
const BUILTIN_CATALOG_PACK_ID = 'builtin.domain-lexicon'
const BUILTIN_CATALOG_CREATED_AT = '1970-01-01T00:00:00.000Z'
const TRUST_ROOT_FILE = path.join('resources', 'keys', 'release-signing-public.pem')
const DEFAULT_APP_PRIOR_BACKGROUND_DELAY_MS = 60_000
const DEFAULT_APP_PRIOR_BACKGROUND_COOLDOWN_MS = 24 * 60 * 60 * 1000
const resolveKeyManager = (channel: unknown): unknown =>
  (channel as { keyManager?: unknown } | null | undefined)?.keyManager ?? channel

export interface AppPriorCatalogChangedEvent {
  readonly pack: SearchAppPriorCatalogPackV1
  readonly registry: AppPriorCatalogRegistry
  readonly source: 'builtin' | 'remote'
}

export type AppPriorCatalogChangedListener = (event: AppPriorCatalogChangedEvent) => void

export interface CatalogTrustRootEnvironment {
  appPath: string
  resourcesPath?: string
  cwd: string
}

type CatalogAuthState = {
  readonly isLoaded: boolean
  readonly isSignedIn: boolean
  readonly user: { readonly id: string } | null
}

export interface CatalogModuleDependencies {
  repository?: CatalogRepository
  remote?: CatalogRemote
  verifier?: CatalogVerifier
  voiceRepository?: VoiceProviderCatalogRepository
  voiceVerifier?: VoiceProviderCatalogVerifier
  voiceRemote?: VoiceProviderCatalogRemote
  appPriorRepository?: AppPriorCatalogRepository
  appPriorVerifier?: AppPriorCatalogVerifier
  appPriorRemote?: AppPriorCatalogRemote
  appPriorBaseline?: SearchAppPriorCatalogPackV1
  baseline?: BuiltinCatalogPack
  getDatabase?: () => CatalogDatabase
  getNetwork?: () => CatalogStreamClient
  resolveBaseUrl?: () => string
  loadTrustRoot?: () => Promise<string | Buffer>
  publishRegistry?: (registry: DomainLexiconRegistry) => void
  publishAppPriorRegistry?: (
    registry: AppPriorCatalogRegistry,
    source: 'builtin' | 'remote'
  ) => void
  onAppPriorCatalogChanged?: AppPriorCatalogChangedListener
  appPriorBackgroundDelayMs?: number
  appPriorBackgroundCooldownMs?: number
  isAppPriorAutoUpdateEnabled?: () => boolean
  clock?: () => number
  logger?: CatalogServiceLogger
  subscribeAuth?: (listener: (state: CatalogAuthState) => void) => () => void
  getAuthState?: () => CatalogAuthState
  getTransport?: (ctx: ModuleInitContext<TalexEvents>) => ITuffTransportMain | null
}

class PublishingCatalogService implements CatalogService {
  constructor(
    private readonly delegate: CatalogService,
    private readonly publish: (registry: DomainLexiconRegistry) => void,
    private readonly publishAppPrior: (
      pack: SearchAppPriorCatalogPackV1,
      source: 'builtin' | 'remote'
    ) => void
  ) {}

  async initialize() {
    const status = await this.delegate.initialize()
    this.publish(this.delegate.getActiveRegistry())
    this.publishAppPrior(this.delegate.getActiveAppPriorPack(), this.activeAppPriorSource())
    return status
  }

  getActiveRegistry() {
    return this.delegate.getActiveRegistry()
  }

  getStatus() {
    return this.delegate.getStatus()
  }

  checkUpdates(type?: CatalogPackType) {
    return this.delegate.checkUpdates(type)
  }

  downloadPack(manifest: CatalogManifestV1) {
    return this.delegate.downloadPack(manifest)
  }

  importPack(pack: VerifiedDomainLexiconPack) {
    return this.delegate.importPack(pack)
  }

  async activatePack(ref: CatalogPackRef) {
    const status = await this.delegate.activatePack(ref)
    this.publish(this.delegate.getActiveRegistry())
    return status
  }

  async rollback(type: CatalogPackType, reason: CatalogRollbackReason) {
    const status = await this.delegate.rollback(type, reason)
    if (type === 'app-prior-catalog') {
      this.publishAppPrior(this.delegate.getActiveAppPriorPack(), this.activeAppPriorSource())
    } else if (type === 'domain-lexicon') {
      this.publish(this.delegate.getActiveRegistry())
    }
    return status
  }

  getVoiceProviderRegistry() {
    return this.delegate.getVoiceProviderRegistry()
  }

  getVoiceProviderStatus() {
    return this.delegate.getVoiceProviderStatus()
  }

  getVoiceProviderPack() {
    return this.delegate.getVoiceProviderPack()
  }

  downloadVoiceProviderPack(manifest: CatalogManifestV1) {
    return this.delegate.downloadVoiceProviderPack(manifest)
  }

  importVoiceProviderPack(pack: VerifiedVoiceProviderPack) {
    return this.delegate.importVoiceProviderPack(pack)
  }

  activateVoiceProviderPack(ref: CatalogPackRef) {
    return this.delegate.activateVoiceProviderPack(ref)
  }

  rollbackVoiceProvider(reason: CatalogRollbackReason) {
    return this.delegate.rollbackVoiceProvider(reason)
  }

  getAppPriorStatus() {
    return this.delegate.getAppPriorStatus()
  }

  getActiveAppPriorPack() {
    return this.delegate.getActiveAppPriorPack()
  }

  getActiveAppPriorRegistry() {
    return this.delegate.getActiveAppPriorRegistry()
  }

  checkAppPriorUpdates() {
    return this.delegate.checkAppPriorUpdates()
  }

  downloadAppPriorPack(manifest: CatalogManifestV1) {
    return this.delegate.downloadAppPriorPack(manifest)
  }

  importAppPriorPack(pack: VerifiedAppPriorCatalogPack, etag?: string | null) {
    return this.delegate.importAppPriorPack(pack, etag)
  }

  async activateAppPriorPack(ref: CatalogPackRef) {
    const status = await this.delegate.activateAppPriorPack(ref)
    this.publishAppPrior(this.delegate.getActiveAppPriorPack(), this.activeAppPriorSource())
    return status
  }

  async rollbackAppPrior(reason: CatalogRollbackReason) {
    const status = await this.delegate.rollbackAppPrior(reason)
    this.publishAppPrior(this.delegate.getActiveAppPriorPack(), this.activeAppPriorSource())
    return status
  }

  private activeAppPriorSource(): 'builtin' | 'remote' {
    return this.delegate.getAppPriorStatus().active?.source === 'remote' ? 'remote' : 'builtin'
  }
}

export class CatalogModule extends BaseModule {
  static key: ModuleKey = Symbol.for('CatalogModule')
  name: ModuleKey = CatalogModule.key

  private readonly dependencies: CatalogModuleDependencies
  private readonly baseline: BuiltinCatalogPack
  private readonly appPriorBaseline: SearchAppPriorCatalogPackV1
  private service: CatalogService | null = null
  private appPriorRepository: AppPriorCatalogRepository | null = null
  private transport: ITuffTransportMain | null = null
  private readonly disposers: Array<() => void> = []
  private readonly appPriorChangeListeners = new Set<AppPriorCatalogChangedListener>()
  private syncedAccountId: string | null = null
  private loginSyncInFlight: Promise<unknown> | null = null
  private pendingLoginSyncAccountId: string | null = null
  private voiceSyncInFlight: Promise<CatalogVoiceProviderSyncResponse> | null = null
  private voiceMutationQueue: Promise<void> = Promise.resolve()
  private appPriorSyncInFlight: Promise<CatalogAppPriorSyncResponse> | null = null
  private appPriorMutationQueue: Promise<void> = Promise.resolve()
  private appPriorBackgroundTimer: ReturnType<typeof setTimeout> | null = null
  private appSettingStorageReader: {
    isMainStorageReady: () => boolean
    getMainConfig: (key: StorageList.APP_SETTING) => { search?: { ranking?: unknown } } | undefined
  } | null = null

  constructor(dependencies: CatalogModuleDependencies = {}) {
    super(CatalogModule.key)
    this.dependencies = dependencies
    this.baseline = dependencies.baseline ?? createBuiltinCatalogPack()
    this.appPriorBaseline = dependencies.appPriorBaseline ?? createBuiltinAppPriorCatalogPack()
    if (dependencies.onAppPriorCatalogChanged) {
      this.appPriorChangeListeners.add(dependencies.onAppPriorCatalogChanged)
    }
  }

  onAppPriorCatalogChanged(listener: AppPriorCatalogChangedListener): () => void {
    this.appPriorChangeListeners.add(listener)
    return () => {
      this.appPriorChangeListeners.delete(listener)
    }
  }

  async onInit(_ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    const repository = this.resolveRepository()
    const remote = this.resolveRemote()
    const verifier = await this.resolveVerifier()
    const logger = this.dependencies.logger ?? defaultServiceLogger
    const voiceRepository =
      this.dependencies.voiceRepository ??
      (repository instanceof SqliteCatalogRepository ? repository : undefined)
    const voiceVerifier =
      this.dependencies.voiceVerifier ??
      (verifier instanceof PinnedCatalogVerifier ? verifier : undefined)
    const voiceRemote =
      this.dependencies.voiceRemote ?? (remote instanceof NexusCatalogRemote ? remote : undefined)
    const appPriorRepository =
      this.dependencies.appPriorRepository ??
      (repository instanceof SqliteCatalogRepository ? repository : undefined)
    const appPriorVerifier =
      this.dependencies.appPriorVerifier ??
      (verifier instanceof PinnedCatalogVerifier ? verifier : undefined)
    const appPriorRemote = this.resolveAppPriorRemote()
    this.appPriorRepository = appPriorRepository ?? null

    const coreService = new DefaultCatalogService({
      repository,
      remote,
      verifier,
      baseline: this.baseline,
      voiceRepository,
      voiceVerifier,
      voiceRemote,
      appPriorBaseline: this.appPriorBaseline,
      appPriorRepository,
      appPriorVerifier,
      appPriorRemote,
      clock: this.dependencies.clock,
      logger
    })
    const service = new PublishingCatalogService(
      coreService,
      (registry) => this.publishRegistry(registry),
      (pack, source) => this.publishAppPriorRegistry(pack, source)
    )
    this.service = service
    this.transport = this.resolveTransport(_ctx)

    try {
      await service.initialize()
    } catch {
      // DefaultCatalogService already degrades initialization; this is a final lifecycle guard.
      this.publishRegistry(this.baseline.registry)
      this.publishAppPriorRegistry(this.appPriorBaseline, 'builtin')
    }

    this.registerTransportHandlers()
    this.disposers.push(
      registerSearchRankingCatalogStateProvider(() => ({
        status: service.getAppPriorStatus(),
        pack: service.getActiveAppPriorPack()
      }))
    )
    this.registerLoginSync()
    await this.hydrateAppSettingStorageReader()
    this.scheduleAppPriorBackgroundCheck()
  }

  onDestroy(_ctx: ModuleDestroyContext<TalexEvents>): MaybePromise<void> {
    if (this.appPriorBackgroundTimer !== null) {
      clearTimeout(this.appPriorBackgroundTimer)
      this.appPriorBackgroundTimer = null
    }
    for (const dispose of this.disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // Ignore listener cleanup failures during shutdown.
      }
    }
    this.transport = null
    this.loginSyncInFlight = null
    this.voiceSyncInFlight = null
    this.voiceMutationQueue = Promise.resolve()
    this.appPriorSyncInFlight = null
    this.appPriorMutationQueue = Promise.resolve()
    this.syncedAccountId = null
    this.pendingLoginSyncAccountId = null
    this.appPriorRepository = null
    this.appSettingStorageReader = null
    this.publishRegistry(this.baseline.registry)
    this.publishAppPriorRegistry(this.appPriorBaseline, 'builtin')
    this.service = null
  }

  getService(): CatalogService {
    if (!this.service) {
      throw new CatalogContractError(
        CATALOG_ERROR_CODES.databaseUnavailable,
        'Catalog module is not initialized'
      )
    }
    return this.service
  }

  private resolveRepository(): CatalogRepository {
    if (this.dependencies.repository) return this.dependencies.repository
    try {
      const db = (this.dependencies.getDatabase ?? (() => databaseModule.getDb()))()
      return new SqliteCatalogRepository(db, { now: this.dependencies.clock })
    } catch {
      return new UnavailableCatalogRepository()
    }
  }

  private resolveRemote(): CatalogRemote {
    if (this.dependencies.remote) return this.dependencies.remote
    try {
      const network = (this.dependencies.getNetwork ?? getNetworkService)()
      const resolveBaseUrl = this.dependencies.resolveBaseUrl ?? getRuntimeNexusBaseUrl
      return new NexusCatalogRemote({
        network,
        resolveBaseUrl,
        requestWithAuth: (path) =>
          performNexusRequestWithAuth(
            { method: 'GET', path, context: 'catalog.voice-provider.payload-key' },
            {
              trustedBaseUrl: resolveBaseUrl(),
              rejectRedirects: true,
              timeoutMs: 10_000
            }
          )
      })
    } catch {
      return new UnavailableCatalogRemote()
    }
  }

  private resolveAppPriorRemote(): AppPriorCatalogRemote {
    if (this.dependencies.appPriorRemote) return this.dependencies.appPriorRemote
    try {
      const network = (this.dependencies.getNetwork ?? getNetworkService)()
      if (!network) return new UnavailableAppPriorCatalogRemote()
      return new PublicCdnCatalogRemote({ network })
    } catch {
      return new UnavailableAppPriorCatalogRemote()
    }
  }

  private async resolveVerifier(): Promise<CatalogVerifier> {
    if (this.dependencies.verifier) return this.dependencies.verifier
    try {
      const publicKeyPem = await (this.dependencies.loadTrustRoot ?? loadCatalogTrustRoot)()
      return new PinnedCatalogVerifier({ publicKeyPem })
    } catch {
      return new UnavailableCatalogVerifier()
    }
  }

  private resolveTransport(ctx: ModuleInitContext<TalexEvents>): ITuffTransportMain | null {
    if (this.dependencies.getTransport) return this.dependencies.getTransport(ctx)
    const channel = ctx.runtime?.channel
    return channel ? getTuffTransportMain(channel, resolveKeyManager(channel)) : null
  }

  private registerLoginSync(): void {
    const subscribe = this.dependencies.subscribeAuth ?? subscribeAuthState
    this.disposers.push(subscribe((state) => this.onAuthStateChanged(state)))
    const current = (this.dependencies.getAuthState ?? getSanitizedAuthSessionState)()
    this.onAuthStateChanged(current)
  }

  private onAuthStateChanged(state: CatalogAuthState): void {
    if (!state.isSignedIn) {
      this.syncedAccountId = null
      this.pendingLoginSyncAccountId = null
      return
    }
    const accountId = state.user?.id?.trim()
    if (!accountId || this.syncedAccountId === accountId) return
    this.syncedAccountId = accountId
    if (this.loginSyncInFlight) {
      this.pendingLoginSyncAccountId = accountId
      return
    }
    this.runLoginVoiceProviderSync(accountId)
  }

  /**
   * Binds the active signed voice route to `audio.asr`, wherever the pack becomes usable.
   *
   * A login sync that finds the pack already active and a fresh activation leave the same gap: a
   * signed descriptor with no channel bound to it, so the cloud recognition source has nothing to
   * select. The model list comes from the verified registry rather than the manifest, because a
   * binding naming a model the pack does not carry is a route the runtime refuses to resolve.
   */
  private bindActiveVoiceRoute(): void {
    let models: string[] = []
    try {
      const descriptor = this.service?.getVoiceProviderRegistry()?.get(TUFF_NEXUS_PROVIDER_ID)
      models = (descriptor?.models ?? [])
        .map((model) => model.id)
        .filter((id) => typeof id === 'string' && id.length > 0)
    } catch {
      catalogLog.warn('Voice route binding skipped', { meta: { operation: 'bind-asr-route' } })
      return
    }
    if (models.length === 0) return
    // Loaded here rather than at module scope: binding a route is a side effect of a sync that has
    // already finished, and this module's import graph is deliberately narrow — a static edge to the
    // AI config drags the Sentry service and Electron's main app into every consumer of the catalog
    // module, for no behavioural gain.
    void import('../ai/intelligence-config')
      .then(({ ensureNexusAsrRoute }) => ensureNexusAsrRoute(models))
      .catch(() => {
        catalogLog.warn('Voice route binding skipped', { meta: { operation: 'bind-asr-route' } })
      })
  }

  private runLoginVoiceProviderSync(accountId: string): void {
    this.loginSyncInFlight = this.syncVoiceProviderCatalog()
      .catch(() => undefined)
      .finally(() => {
        this.loginSyncInFlight = null
        const current = (this.dependencies.getAuthState ?? getSanitizedAuthSessionState)()
        if (current.isSignedIn && current.user?.id === accountId) {
          const code = this.service?.getVoiceProviderStatus().lastErrorCode ?? null
          if (code) {
            catalogLog.warn('Voice provider catalog login sync failed', {
              meta: { operation: 'login-sync', code }
            })
          }
          // Signed in as the account this sync ran for, so whatever the verified registry holds is
          // this user's route — whether this pass activated it or found it already active.
          this.bindActiveVoiceRoute()
        }
        const pending = this.pendingLoginSyncAccountId
        this.pendingLoginSyncAccountId = null
        if (pending && current.isSignedIn && current.user?.id === pending) {
          this.runLoginVoiceProviderSync(pending)
        }
      })
  }

  private registerTransportHandlers(): void {
    if (!this.transport) return
    this.disposers.push(
      this.transport.on(CatalogEvents.voiceProvider.getStatus, (_payload, context) => {
        this.assertHostOnly(context, 'catalog.voice-provider.status')
        return this.voiceProviderSnapshot()
      }),
      this.transport.on(CatalogEvents.voiceProvider.checkUpdates, (_payload, context) => {
        this.assertHostOnly(context, 'catalog.voice-provider.check-updates')
        return this.checkVoiceProviderUpdates()
      }),
      this.transport.on(CatalogEvents.voiceProvider.sync, (_payload, context) => {
        this.assertHostOnly(context, 'catalog.voice-provider.sync')
        return this.syncVoiceProviderCatalog()
      }),
      this.transport.on(CatalogEvents.voiceProvider.rollback, (payload, context) => {
        this.assertHostOnly(context, 'catalog.voice-provider.rollback')
        return this.rollbackVoiceProviderCatalog(payload)
      }),
      this.transport.on(CatalogEvents.appPrior.status, (_payload, context) => {
        this.assertHostOnly(context, 'catalog.app-prior.status')
        return this.appPriorSnapshot()
      }),
      this.transport.on(CatalogEvents.appPrior.check, (_payload, context) => {
        this.assertHostOnly(context, 'catalog.app-prior.check')
        return this.checkAppPriorUpdates()
      }),
      this.transport.on(CatalogEvents.appPrior.sync, (_payload, context) => {
        this.assertHostOnly(context, 'catalog.app-prior.sync')
        return this.syncAppPriorCatalog()
      }),
      this.transport.on(CatalogEvents.appPrior.rollback, (payload, context) => {
        this.assertHostOnly(context, 'catalog.app-prior.rollback')
        return this.rollbackAppPriorCatalog(payload ?? {})
      })
    )
  }

  private assertHostOnly(context: HandlerContext | undefined, eventName: string): void {
    if (!context?.plugin) return
    catalogLog.warn('Blocked plugin caller from host catalog control', {
      meta: { operation: eventName, code: CATALOG_ERROR_CODES.typeUnsupported }
    })
    throw new CatalogContractError(
      CATALOG_ERROR_CODES.typeUnsupported,
      'Catalog control is available only to the host renderer'
    )
  }

  private hasCloudControlSession(): boolean {
    const state = (this.dependencies.getAuthState ?? getSanitizedAuthSessionState)()
    return state.isLoaded && state.isSignedIn && Boolean(state.user?.id?.trim())
  }

  private voiceProviderSnapshot(): CatalogVoiceProviderStatusResponse {
    const service = this.getService()
    return {
      status: service.getVoiceProviderStatus(),
      pack: summarizeVoiceProviderPack(
        service.getVoiceProviderPack(),
        service.getVoiceProviderRegistry()
      ),
      syncing: this.voiceSyncInFlight !== null
    }
  }

  /**
   * Lets the settings page follow a sync it did not start.
   *
   * The one sign-in runs is the case that needs it: the page reads the status the moment the
   * account appears, while that sync is still on the network, and without a push it stays on
   * "not downloaded" until someone reopens it.
   */
  private publishVoiceProviderStatus(): void {
    if (!this.transport || !this.service) return
    try {
      this.transport.broadcast(
        CatalogEvents.voiceProvider.statusChanged,
        this.voiceProviderSnapshot()
      )
    } catch {
      // An undeliverable notice must not fail the sync it reports; the page reads the status again
      // whenever it mounts or the account changes.
    }
  }

  private async checkVoiceProviderUpdates(): Promise<CatalogVoiceProviderCheckResponse> {
    const service = this.getService()
    if (!this.hasCloudControlSession()) {
      return {
        outcome: 'failed',
        status: service.getVoiceProviderStatus(),
        candidate: null,
        errorCode: CATALOG_ERROR_CODES.authenticationRequired
      }
    }
    try {
      const checked = await service.checkUpdates('voice-provider')
      return {
        outcome: checked.status,
        status: service.getVoiceProviderStatus(),
        candidate:
          checked.status === 'update-available' ? manifestDiagnostic(checked.manifest) : null,
        errorCode: null
      }
    } catch {
      const status = service.getVoiceProviderStatus()
      return { outcome: 'failed', status, candidate: null, errorCode: status.lastErrorCode }
    }
  }

  private enqueueVoiceMutation<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.voiceMutationQueue.then(operation, operation)
    this.voiceMutationQueue = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  private syncVoiceProviderCatalog(): Promise<CatalogVoiceProviderSyncResponse> {
    if (!this.hasCloudControlSession()) {
      return Promise.resolve({
        outcome: 'failed',
        status: this.getService().getVoiceProviderStatus(),
        activated: null,
        errorCode: CATALOG_ERROR_CODES.authenticationRequired
      })
    }
    if (this.voiceSyncInFlight) return this.voiceSyncInFlight
    const task = this.enqueueVoiceMutation(() => this.performVoiceProviderCatalogSync())
    this.voiceSyncInFlight = task
    this.publishVoiceProviderStatus()
    const settle = (): void => {
      if (this.voiceSyncInFlight === task) this.voiceSyncInFlight = null
      this.publishVoiceProviderStatus()
    }
    void task.then(settle, settle)
    return task
  }

  private async performVoiceProviderCatalogSync(): Promise<CatalogVoiceProviderSyncResponse> {
    const service = this.getService()
    if (!this.hasCloudControlSession()) {
      return {
        outcome: 'failed',
        status: service.getVoiceProviderStatus(),
        activated: null,
        errorCode: CATALOG_ERROR_CODES.authenticationRequired
      }
    }
    try {
      const checked = await service.checkUpdates('voice-provider')
      if (checked.status === 'no-update') {
        return {
          outcome: 'no-update',
          status: service.getVoiceProviderStatus(),
          activated: null,
          errorCode: null
        }
      }
      const verified = await service.downloadVoiceProviderPack(checked.manifest)
      const stored = await service.importVoiceProviderPack(verified)
      const status = await service.activateVoiceProviderPack(stored)
      // Immediately, not on the next launch: a pack that just activated is a route the user is
      // about to try, and the channel it needs would otherwise stay unbound until a restart.
      this.bindActiveVoiceRoute()
      return { outcome: 'activated', status, activated: status.active, errorCode: null }
    } catch {
      const status = service.getVoiceProviderStatus()
      return { outcome: 'failed', status, activated: null, errorCode: status.lastErrorCode }
    }
  }

  private rollbackVoiceProviderCatalog(
    request: CatalogVoiceProviderRollbackRequest
  ): Promise<CatalogVoiceProviderRollbackResponse> {
    const task = this.enqueueVoiceMutation<CatalogVoiceProviderRollbackResponse>(async () => {
      const service = this.getService()
      try {
        const status = await service.rollbackVoiceProvider(request.reason ?? 'manual')
        return { outcome: 'rolled-back', status, errorCode: null }
      } catch {
        const status = service.getVoiceProviderStatus()
        return { outcome: 'failed', status, errorCode: status.lastErrorCode }
      }
    })
    const settle = (): void => this.publishVoiceProviderStatus()
    void task.then(settle, settle)
    return task
  }

  private async hydrateAppSettingStorageReader(): Promise<void> {
    if (this.dependencies.isAppPriorAutoUpdateEnabled || this.appSettingStorageReader) return
    try {
      // Loaded lazily to keep CatalogModule's static import graph narrow and decoupled
      // from storage -> app-task-gate -> perf-context during isolated module tests.
      const storageMod = await import('../storage')
      if (
        typeof storageMod.isMainStorageReady === 'function' &&
        typeof storageMod.getMainConfig === 'function'
      ) {
        this.appSettingStorageReader = {
          isMainStorageReady: storageMod.isMainStorageReady,
          getMainConfig: (key) =>
            storageMod.getMainConfig(key) as { search?: { ranking?: unknown } } | undefined
        }
      }
    } catch {
      // Fall back to default-enabled auto-update if storage module is unavailable.
    }
  }

  private isAppPriorAutoUpdateEnabled(): boolean {
    if (this.dependencies.isAppPriorAutoUpdateEnabled) {
      try {
        return this.dependencies.isAppPriorAutoUpdateEnabled()
      } catch {
        return true
      }
    }
    try {
      const storageReader = this.appSettingStorageReader
      if (!storageReader || !storageReader.isMainStorageReady()) {
        return true
      }
      const appSetting = storageReader.getMainConfig(StorageList.APP_SETTING)
      return normalizeAppSearchRankingSettings(appSetting?.search?.ranking).catalogAutoUpdate
    } catch {
      return true
    }
  }

  private scheduleAppPriorBackgroundCheck(): void {
    if (this.appPriorBackgroundTimer !== null) {
      clearTimeout(this.appPriorBackgroundTimer)
      this.appPriorBackgroundTimer = null
    }
    const delayMs =
      this.dependencies.appPriorBackgroundDelayMs ?? DEFAULT_APP_PRIOR_BACKGROUND_DELAY_MS
    if (delayMs < 0) return

    this.appPriorBackgroundTimer = setTimeout(() => {
      this.appPriorBackgroundTimer = null
      void this.runSilentAppPriorBackgroundUpdate()
    }, delayMs)
    this.appPriorBackgroundTimer.unref?.()
  }

  private async runSilentAppPriorBackgroundUpdate(): Promise<void> {
    if (!this.service) return
    await this.hydrateAppSettingStorageReader()
    if (!this.isAppPriorAutoUpdateEnabled()) return
    const cooldownMs =
      this.dependencies.appPriorBackgroundCooldownMs ?? DEFAULT_APP_PRIOR_BACKGROUND_COOLDOWN_MS
    const lastCheckedAt = this.service.getAppPriorStatus().lastCheckedAt
    const now = (this.dependencies.clock ?? Date.now)()
    if (lastCheckedAt !== null && now - lastCheckedAt < cooldownMs) {
      return
    }
    try {
      const result = await this.syncAppPriorCatalog()
      if (result.outcome === 'failed' && result.errorCode) {
        catalogLog.warn('App prior catalog background sync failed', {
          meta: { operation: 'app-prior-background-sync', code: result.errorCode }
        })
      }
    } catch {
      catalogLog.warn('App prior catalog background sync failed', {
        meta: {
          operation: 'app-prior-background-sync',
          code: CATALOG_ERROR_CODES.remoteUnavailable
        }
      })
    }
  }

  private appPriorSnapshot(): CatalogAppPriorStatusResponse {
    const service = this.getService()
    const activePack = service.getActiveAppPriorPack()
    return {
      status: service.getAppPriorStatus(),
      activeCatalogVersion: activePack?.catalogVersion ?? null,
      activeEntryCount: activePack?.entries.length ?? 0,
      syncing: this.appPriorSyncInFlight !== null,
      autoUpdateEnabled: this.isAppPriorAutoUpdateEnabled()
    }
  }

  private async checkAppPriorUpdates(): Promise<CatalogAppPriorCheckResponse> {
    const service = this.getService()
    try {
      const checked = await service.checkAppPriorUpdates()
      if (checked.status === 'no-update') {
        return {
          outcome: checked.notModified ? 'not-modified' : 'no-update',
          status: service.getAppPriorStatus(),
          candidate: null,
          errorCode: null
        }
      }
      return {
        outcome: 'update-available',
        status: service.getAppPriorStatus(),
        candidate: manifestDiagnostic(checked.manifest),
        errorCode: null
      }
    } catch {
      const status = service.getAppPriorStatus()
      return { outcome: 'failed', status, candidate: null, errorCode: status.lastErrorCode }
    }
  }

  private enqueueAppPriorMutation<T>(operation: () => Promise<T>): Promise<T> {
    const task = this.appPriorMutationQueue.then(operation, operation)
    this.appPriorMutationQueue = task.then(
      () => undefined,
      () => undefined
    )
    return task
  }

  private syncAppPriorCatalog(): Promise<CatalogAppPriorSyncResponse> {
    if (this.appPriorSyncInFlight) return this.appPriorSyncInFlight
    const task = this.enqueueAppPriorMutation(() => this.performAppPriorCatalogSync())
    this.appPriorSyncInFlight = task
    const settle = (): void => {
      if (this.appPriorSyncInFlight === task) this.appPriorSyncInFlight = null
    }
    void task.then(settle, settle)
    return task
  }

  private async performAppPriorCatalogSync(): Promise<CatalogAppPriorSyncResponse> {
    const service = this.getService()
    try {
      const checked = await service.checkAppPriorUpdates()
      if (checked.status === 'no-update') {
        return {
          outcome: checked.notModified ? 'not-modified' : 'no-update',
          status: service.getAppPriorStatus(),
          activated: null,
          errorCode: null
        }
      }
      const verified = await service.downloadAppPriorPack(checked.manifest)
      const activePack = service.getActiveAppPriorPack()
      if (
        verified.pack.schemaVersion === activePack.schemaVersion &&
        verified.pack.catalogVersion <= activePack.catalogVersion
      ) {
        if (this.appPriorRepository) {
          const checkedAt =
            service.getAppPriorStatus().lastCheckedAt ?? (this.dependencies.clock ?? Date.now)()
          await this.appPriorRepository
            .updateAppPriorCheckMeta(checkedAt, checked.etag)
            .catch(() => undefined)
        }
        return {
          outcome: 'no-update',
          status: service.getAppPriorStatus(),
          activated: null,
          errorCode: null
        }
      }
      const stored = await service.importAppPriorPack(verified, checked.etag)
      const status = await service.activateAppPriorPack(stored)
      return { outcome: 'activated', status, activated: status.active, errorCode: null }
    } catch {
      const status = service.getAppPriorStatus()
      return { outcome: 'failed', status, activated: null, errorCode: status.lastErrorCode }
    }
  }

  private rollbackAppPriorCatalog(
    request: CatalogAppPriorRollbackRequest
  ): Promise<CatalogAppPriorRollbackResponse> {
    return this.enqueueAppPriorMutation<CatalogAppPriorRollbackResponse>(async () => {
      const service = this.getService()
      try {
        const status = await service.rollbackAppPrior(request.reason ?? 'manual')
        return { outcome: 'rolled-back', status, errorCode: null }
      } catch {
        const status = service.getAppPriorStatus()
        return { outcome: 'failed', status, errorCode: status.lastErrorCode }
      }
    })
  }

  private publishAppPriorRegistry(
    pack: SearchAppPriorCatalogPackV1,
    source: 'builtin' | 'remote'
  ): void {
    try {
      const registry = new AppPriorCatalogRegistry(pack)
      const publish =
        this.dependencies.publishAppPriorRegistry ??
        ((next: AppPriorCatalogRegistry, src: 'builtin' | 'remote') => {
          replaceActiveAppPriorCatalogRegistry(next, src)
        })
      publish(registry, source)
      const event: AppPriorCatalogChangedEvent = Object.freeze({ pack, registry, source })
      for (const listener of [...this.appPriorChangeListeners]) {
        try {
          listener(event)
        } catch {
          // Isolate subscriber errors so hot-swap remains atomic across consumers.
        }
      }
    } catch {
      catalogLog.warn('App prior catalog registry publication failed', {
        meta: { operation: 'publish-app-prior', code: CATALOG_ERROR_CODES.activationFailed }
      })
    }
  }

  private publishRegistry(registry: DomainLexiconRegistry): void {
    try {
      const publish =
        this.dependencies.publishRegistry ?? replaceOfficialDomainLexiconRegistryForHost
      publish(registry)
    } catch {
      catalogLog.warn('Catalog registry publication failed', {
        meta: { operation: 'publish', code: CATALOG_ERROR_CODES.activationFailed }
      })
    }
  }
}

function manifestDiagnostic(manifest: CatalogManifestV1) {
  return Object.freeze({
    type: manifest.type,
    packId: manifest.packId,
    version: manifest.version,
    payloadSha256: manifest.payloadSha256,
    source: 'remote' as const,
    signatureStatus: 'verified' as const
  })
}

function summarizeVoiceProviderPack(
  pack: CatalogStoredPack | null,
  registry: VoiceProviderRegistry | null
): CatalogVoiceProviderPackSummary | null {
  if (!pack || !registry) return null
  return {
    payloadBytes: pack.payloadBytes,
    importedAt: pack.importedAt,
    expiresAt: registry.expiry ?? null,
    providers: registry.list().map((provider) => ({
      id: provider.id,
      displayName: provider.displayName
    }))
  }
}

export function createBuiltinCatalogPack(): BuiltinCatalogPack {
  const entries = Object.freeze(UNIT_LEXICON_ENTRIES.map((entry) => Object.freeze({ ...entry })))
  const pack = {
    contractVersion: 1 as const,
    type: 'domain-lexicon' as const,
    packId: BUILTIN_CATALOG_PACK_ID,
    version: UNIT_LEXICON_VERSION,
    schemaVersion: 1 as const,
    createdAt: BUILTIN_CATALOG_CREATED_AT,
    locales: ['zh-CN', 'en-US'] as const,
    entries: entries.map(stripEntryProvenance)
  }
  const payloadBytes = serializeDomainLexiconCatalogPack(pack)

  return Object.freeze({
    manifest: Object.freeze({
      type: pack.type,
      packId: pack.packId,
      version: pack.version,
      schemaVersion: pack.schemaVersion,
      createdAt: pack.createdAt,
      minSdkapi: CATALOG_CLIENT_SDKAPI,
      locales: pack.locales,
      entryCount: pack.entries.length,
      payloadBytes: payloadBytes.byteLength,
      payloadSha256: createHash('sha256').update(payloadBytes).digest('hex')
    }),
    source: 'builtin' as const,
    signatureStatus: 'builtin' as const,
    entries,
    registry: new DomainLexiconRegistry(entries)
  })
}

export function catalogTrustRootCandidates(environment: CatalogTrustRootEnvironment): string[] {
  const candidates = [
    path.join(environment.appPath, TRUST_ROOT_FILE),
    ...(environment.resourcesPath
      ? [
          path.join(environment.resourcesPath, 'app', TRUST_ROOT_FILE),
          path.join(environment.resourcesPath, TRUST_ROOT_FILE)
        ]
      : []),
    path.join(environment.cwd, TRUST_ROOT_FILE)
  ]
  return [...new Set(candidates)]
}

export function resolveCatalogTrustRootPath(
  environment: CatalogTrustRootEnvironment,
  pathExists: (candidate: string) => boolean = existsSync
): string {
  const resolved = catalogTrustRootCandidates(environment).find(pathExists)
  if (!resolved) {
    throw new CatalogContractError(
      CATALOG_ERROR_CODES.trustRootUnavailable,
      'Catalog trust root is unavailable'
    )
  }
  return resolved
}

export async function loadCatalogTrustRoot(): Promise<Buffer> {
  const trustRootPath = resolveCatalogTrustRootPath({
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath || undefined,
    cwd: process.cwd()
  })
  return await readFile(trustRootPath)
}

function stripEntryProvenance(entry: DomainLexiconEntry): DomainLexiconCatalogEntryV1 {
  return {
    id: entry.id,
    domain: entry.domain,
    labels: entry.labels,
    aliases: entry.aliases,
    ...(entry.searchBoost === undefined ? {} : { searchBoost: entry.searchBoost }),
    ...(entry.deprecated === undefined ? {} : { deprecated: entry.deprecated }),
    ...(entry.replacedBy === undefined ? {} : { replacedBy: entry.replacedBy }),
    ...(entry.metadata === undefined ? {} : { metadata: entry.metadata })
  }
}

class UnavailableCatalogRepository implements CatalogRepository {
  async initializeBaseline(_pack: BuiltinCatalogPack): Promise<CatalogRepositorySnapshot> {
    throw unavailable(CATALOG_ERROR_CODES.databaseUnavailable)
  }

  async importVerifiedPack(_pack: VerifiedDomainLexiconPack): Promise<CatalogStoredPack> {
    throw unavailable(CATALOG_ERROR_CODES.databaseUnavailable)
  }

  async activatePack(_ref: CatalogPackRef): Promise<CatalogRepositorySnapshot> {
    throw unavailable(CATALOG_ERROR_CODES.databaseUnavailable)
  }

  async rollback(
    _type: CatalogPackType,
    _reason: CatalogRollbackReason
  ): Promise<CatalogRepositorySnapshot> {
    throw unavailable(CATALOG_ERROR_CODES.databaseUnavailable)
  }

  async getStatus(_type: CatalogPackType): Promise<CatalogRepositoryStatus> {
    throw unavailable(CATALOG_ERROR_CODES.databaseUnavailable)
  }
}

class UnavailableCatalogRemote implements CatalogRemote {
  async fetchLatestManifest(_type: CatalogPackType): Promise<Uint8Array | null> {
    throw unavailable(CATALOG_ERROR_CODES.remoteUnavailable)
  }

  async fetchPack(_manifest: CatalogManifestV1): Promise<Uint8Array> {
    throw unavailable(CATALOG_ERROR_CODES.remoteUnavailable)
  }
}

class UnavailableAppPriorCatalogRemote implements AppPriorCatalogRemote {
  async fetchLatestManifest(_etag?: string): Promise<PublicCdnManifestResult> {
    throw unavailable(CATALOG_ERROR_CODES.remoteUnavailable)
  }

  async fetchPack(_manifest: CatalogManifestV1): Promise<Uint8Array> {
    throw unavailable(CATALOG_ERROR_CODES.remoteUnavailable)
  }
}

class UnavailableCatalogVerifier implements CatalogVerifier {
  verifyManifest(_manifestBytes: Uint8Array): CatalogManifestV1 {
    throw unavailable(CATALOG_ERROR_CODES.trustRootUnavailable)
  }

  verifyPack(_manifest: CatalogManifestV1, _payloadBytes: Uint8Array): VerifiedDomainLexiconPack {
    throw unavailable(CATALOG_ERROR_CODES.trustRootUnavailable)
  }
}

function unavailable(
  code: (typeof CATALOG_ERROR_CODES)[keyof typeof CATALOG_ERROR_CODES]
): CatalogContractError {
  return new CatalogContractError(code, 'Catalog dependency is unavailable')
}

function toCatalogLogMeta(context: CatalogLogContext): Record<string, string> {
  const meta: Record<string, string> = { operation: context.operation }
  if (context.code) meta.code = context.code
  if (context.type) meta.type = context.type
  if (context.packId) meta.packId = context.packId
  if (context.version) meta.version = context.version
  return meta
}

const defaultServiceLogger: CatalogServiceLogger = {
  info(message, context) {
    catalogLog.info(message, { meta: toCatalogLogMeta(context) })
  },
  warn(message, context) {
    catalogLog.warn(message, { meta: toCatalogLogMeta(context) })
  }
}

export const catalogModule = new CatalogModule()

export function getCatalogService(): CatalogService {
  return catalogModule.getService()
}
