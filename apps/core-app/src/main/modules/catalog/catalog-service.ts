import {
  CATALOG_ERROR_CODES,
  CatalogContractError,
  serializeAppPriorCatalogPack,
  type CatalogErrorCode,
  type CatalogManifestV1,
  type CatalogPackDiagnostic,
  type CatalogPackRef,
  type CatalogPackType,
  type CatalogRollbackReason,
  type CatalogStatus,
  type DomainLexiconRegistry,
  type VoiceProviderRegistry
} from '@talex-touch/utils/i18n'
import {
  AppPriorCatalogRegistry,
  createBuiltinAppPriorCatalogPack,
  type AppPriorCatalogPackV1 as SearchAppPriorCatalogPackV1
} from '@talex-touch/utils/search'
import { createHash } from 'node:crypto'
import type {
  AppPriorCatalogRepository,
  AppPriorCatalogSnapshot,
  BuiltinCatalogPack,
  CatalogRepository,
  CatalogRepositorySnapshot,
  CatalogStoredPack,
  VoiceProviderCatalogRepository,
  VoiceProviderCatalogSnapshot
} from './catalog-repository'
import type { CatalogRemote, VoiceProviderCatalogRemote } from './catalog-remote'
import type { AppPriorCatalogRemote } from './public-cdn-catalog-remote'
import type {
  AppPriorCatalogVerifier,
  CatalogVerifier,
  VerifiedAppPriorCatalogPack,
  VerifiedDomainLexiconPack,
  VerifiedVoiceProviderPack,
  VoiceProviderCatalogVerifier
} from './catalog-verifier'

export type CatalogUpdateCheckResult =
  | { status: 'no-update'; type: CatalogPackType }
  | { status: 'update-available'; manifest: CatalogManifestV1 }

export type AppPriorCatalogUpdateCheckResult =
  | {
      status: 'no-update'
      type: 'app-prior-catalog'
      notModified?: boolean
      etag?: string | null
    }
  | {
      status: 'update-available'
      type: 'app-prior-catalog'
      manifest: CatalogManifestV1
      etag: string | null
    }

export interface CatalogService {
  initialize(): Promise<CatalogStatus>
  getActiveRegistry(): DomainLexiconRegistry
  getStatus(): CatalogStatus
  checkUpdates(type?: CatalogPackType): Promise<CatalogUpdateCheckResult>
  downloadPack(manifest: CatalogManifestV1): Promise<VerifiedDomainLexiconPack>
  importPack(pack: VerifiedDomainLexiconPack): Promise<CatalogStoredPack>
  activatePack(ref: CatalogPackRef): Promise<CatalogStatus>
  rollback(type: CatalogPackType, reason: CatalogRollbackReason): Promise<CatalogStatus>
  /** Read-only active voice-provider facade; null until a voice pack activates. */
  getVoiceProviderRegistry(): VoiceProviderRegistry | null
  getVoiceProviderStatus(): CatalogStatus
  /** Stored metadata of the active voice pack (size, import time); null until one activates. */
  getVoiceProviderPack(): CatalogStoredPack | null
  downloadVoiceProviderPack(manifest: CatalogManifestV1): Promise<VerifiedVoiceProviderPack>
  importVoiceProviderPack(pack: VerifiedVoiceProviderPack): Promise<CatalogStoredPack>
  activateVoiceProviderPack(ref: CatalogPackRef): Promise<CatalogStatus>
  rollbackVoiceProvider(reason: CatalogRollbackReason): Promise<CatalogStatus>
  /** Lifecycle and read accessors for the public signed `app-prior-catalog` pack. */
  getAppPriorStatus(): CatalogStatus
  getActiveAppPriorPack(): SearchAppPriorCatalogPackV1
  getActiveAppPriorRegistry(): AppPriorCatalogRegistry
  checkAppPriorUpdates(): Promise<AppPriorCatalogUpdateCheckResult>
  downloadAppPriorPack(manifest: CatalogManifestV1): Promise<VerifiedAppPriorCatalogPack>
  importAppPriorPack(
    pack: VerifiedAppPriorCatalogPack,
    etag?: string | null
  ): Promise<CatalogStoredPack>
  activateAppPriorPack(ref: CatalogPackRef): Promise<CatalogStatus>
  rollbackAppPrior(reason: CatalogRollbackReason): Promise<CatalogStatus>
}

export interface CatalogLogContext {
  operation: string
  code?: CatalogErrorCode
  type?: CatalogPackType
  packId?: string
  version?: string
}

export interface CatalogServiceLogger {
  info(message: string, context: CatalogLogContext): void
  warn(message: string, context: CatalogLogContext): void
}

export interface CatalogServiceDependencies {
  repository: CatalogRepository
  remote: CatalogRemote
  verifier: CatalogVerifier
  baseline: BuiltinCatalogPack
  voiceRepository?: VoiceProviderCatalogRepository
  voiceVerifier?: VoiceProviderCatalogVerifier
  voiceRemote?: VoiceProviderCatalogRemote
  appPriorBaseline?: SearchAppPriorCatalogPackV1
  appPriorRepository?: AppPriorCatalogRepository
  appPriorVerifier?: AppPriorCatalogVerifier
  appPriorRemote?: AppPriorCatalogRemote
  clock?: () => number
  logger?: CatalogServiceLogger
}

const silentLogger: CatalogServiceLogger = {
  info: () => undefined,
  warn: () => undefined
}

export class DefaultCatalogService implements CatalogService {
  private readonly repository: CatalogRepository
  private readonly remote: CatalogRemote
  private readonly verifier: CatalogVerifier
  private readonly baseline: BuiltinCatalogPack
  private readonly voiceRepository: VoiceProviderCatalogRepository | null
  private readonly voiceVerifier: VoiceProviderCatalogVerifier | null
  private readonly voiceRemote: VoiceProviderCatalogRemote | null
  private readonly appPriorBaseline: SearchAppPriorCatalogPackV1
  private readonly appPriorRepository: AppPriorCatalogRepository | null
  private readonly appPriorVerifier: AppPriorCatalogVerifier | null
  private readonly appPriorRemote: AppPriorCatalogRemote | null
  private readonly clock: () => number
  private readonly logger: CatalogServiceLogger
  private activeRegistry: DomainLexiconRegistry
  private status: CatalogStatus
  private voiceRegistry: VoiceProviderRegistry | null = null
  private voicePack: CatalogStoredPack | null = null
  private voiceStatus: CatalogStatus
  private appPriorPack: SearchAppPriorCatalogPackV1
  private appPriorRegistry: AppPriorCatalogRegistry
  private appPriorEtag: string | null = null
  private appPriorStatus: CatalogStatus

  constructor(dependencies: CatalogServiceDependencies) {
    this.repository = dependencies.repository
    this.remote = dependencies.remote
    this.verifier = dependencies.verifier
    this.baseline = dependencies.baseline
    this.voiceRepository = dependencies.voiceRepository ?? null
    this.voiceVerifier = dependencies.voiceVerifier ?? null
    this.voiceRemote = dependencies.voiceRemote ?? null
    this.appPriorBaseline = dependencies.appPriorBaseline ?? createBuiltinAppPriorCatalogPack()
    this.appPriorRepository = dependencies.appPriorRepository ?? null
    this.appPriorVerifier = dependencies.appPriorVerifier ?? null
    this.appPriorRemote = dependencies.appPriorRemote ?? null
    this.clock = dependencies.clock ?? Date.now
    this.logger = dependencies.logger ?? silentLogger
    this.activeRegistry = dependencies.baseline.registry
    this.appPriorPack = this.appPriorBaseline
    this.appPriorRegistry = new AppPriorCatalogRegistry(this.appPriorBaseline)
    this.status = freezeStatus({
      databaseAvailable: false,
      registrySource: 'builtin-fallback',
      active: diagnosticFromBaseline(dependencies.baseline),
      previous: null,
      lastCheckedAt: null,
      lastUpdatedAt: null,
      rollbackReason: null,
      lastErrorCode: null
    })
    this.voiceStatus = freezeStatus({
      databaseAvailable: false,
      registrySource: 'builtin-fallback',
      active: null,
      previous: null,
      lastCheckedAt: null,
      lastUpdatedAt: null,
      rollbackReason: null,
      lastErrorCode: null
    })
    this.appPriorStatus = freezeStatus({
      databaseAvailable: false,
      registrySource: 'builtin-fallback',
      active: diagnosticFromAppPriorBaseline(this.appPriorBaseline),
      previous: null,
      lastCheckedAt: null,
      lastUpdatedAt: null,
      rollbackReason: null,
      lastErrorCode: null
    })
  }

  async initialize(): Promise<CatalogStatus> {
    try {
      const snapshot = await this.repository.initializeBaseline(this.baseline)
      this.publishSnapshot(snapshot)
      this.logger.info('Catalog initialized', {
        operation: 'initialize',
        type: snapshot.active.type,
        packId: snapshot.active.packId,
        version: snapshot.active.version
      })
      await this.initializeVoiceProvider()
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'Catalog database initialization failed'
      )
      this.activeRegistry = this.baseline.registry
      this.status = freezeStatus({
        databaseAvailable: false,
        registrySource: 'builtin-fallback',
        active: diagnosticFromBaseline(this.baseline),
        previous: null,
        lastCheckedAt: this.status.lastCheckedAt,
        lastUpdatedAt: null,
        rollbackReason: null,
        lastErrorCode: failure.code
      })
      this.logFailure('initialize', failure)
    }
    await this.initializeAppPrior()
    return this.status
  }

  getActiveRegistry(): DomainLexiconRegistry {
    return this.activeRegistry
  }

  getStatus(): CatalogStatus {
    return this.status
  }

  async checkUpdates(type: CatalogPackType = 'domain-lexicon'): Promise<CatalogUpdateCheckResult> {
    if (type === 'app-prior-catalog') {
      return await this.checkAppPriorUpdates()
    }
    this.markChecked(type)
    try {
      const manifestBytes = await this.remote.fetchLatestManifest(type)
      if (manifestBytes === null) {
        this.clearErrorFor(type)
        return { status: 'no-update', type }
      }

      const manifest = this.verifier.verifyManifest(manifestBytes)
      if (manifest.type !== type) {
        throw new CatalogContractError(
          CATALOG_ERROR_CODES.typeUnsupported,
          'Catalog manifest type does not match the requested catalog'
        )
      }
      if (type === 'voice-provider' && !manifest.payloadEncryption) {
        throw new CatalogContractError(
          CATALOG_ERROR_CODES.payloadEncryptionRequired,
          'Voice provider catalog payload must be encrypted'
        )
      }
      const active = this.activeDiagnosticFor(type)
      if (
        active &&
        active.type === manifest.type &&
        active.packId === manifest.packId &&
        active.version === manifest.version
      ) {
        if (active.payloadSha256 !== manifest.payloadSha256) {
          throw new CatalogContractError(
            CATALOG_ERROR_CODES.versionConflict,
            'Catalog version conflicts with active content'
          )
        }
        this.clearErrorFor(type)
        return { status: 'no-update', type }
      }

      this.clearErrorFor(type)
      return { status: 'update-available', manifest }
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.remoteUnavailable,
        'Catalog update check failed'
      )
      this.recordFailureFor(type, 'check-updates', failure, { type })
      throw failure
    }
  }

  async downloadPack(manifest: CatalogManifestV1): Promise<VerifiedDomainLexiconPack> {
    try {
      const payloadBytes = await this.remote.fetchPack(manifest)
      const verified = this.verifier.verifyPack(manifest, payloadBytes)
      this.clearError()
      return verified
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.remoteUnavailable,
        'Catalog download failed'
      )
      this.recordFailure('download', failure, manifest)
      throw failure
    }
  }

  async importPack(pack: VerifiedDomainLexiconPack): Promise<CatalogStoredPack> {
    try {
      const stored = await this.repository.importVerifiedPack(pack)
      this.status = freezeStatus({
        ...this.status,
        databaseAvailable: true,
        lastErrorCode: null
      })
      return stored
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.importFailed,
        'Catalog import failed'
      )
      this.recordFailure('import', failure, pack.manifest)
      throw failure
    }
  }

  async activatePack(ref: CatalogPackRef): Promise<CatalogStatus> {
    try {
      const snapshot = await this.repository.activatePack(ref)
      this.publishSnapshot(snapshot)
      return this.status
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.activationFailed,
        'Catalog activation failed'
      )
      this.recordFailure('activate', failure, ref)
      throw failure
    }
  }

  async rollback(type: CatalogPackType, reason: CatalogRollbackReason): Promise<CatalogStatus> {
    if (type === 'app-prior-catalog') {
      return await this.rollbackAppPrior(reason)
    }
    try {
      const snapshot = await this.repository.rollback(type, reason)
      this.publishSnapshot(snapshot)
      return this.status
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.rollbackFailed,
        'Catalog rollback failed'
      )
      this.recordFailure('rollback', failure, { type })
      throw failure
    }
  }

  getVoiceProviderRegistry(): VoiceProviderRegistry | null {
    return this.voiceRegistry
  }

  getVoiceProviderStatus(): CatalogStatus {
    return this.voiceStatus
  }

  getVoiceProviderPack(): CatalogStoredPack | null {
    return this.voicePack
  }

  async downloadVoiceProviderPack(manifest: CatalogManifestV1): Promise<VerifiedVoiceProviderPack> {
    let keyBytes: Uint8Array | null = null
    try {
      const verifier = this.requireVoiceVerifier()
      const voiceRemote = this.requireVoiceRemote()
      const payloadBytes = await this.remote.fetchPack(manifest)
      const keyMaterial = await voiceRemote.fetchVoiceProviderPayloadKey(manifest)
      if (keyMaterial.keyId !== manifest.payloadEncryption?.keyId) {
        keyMaterial.keyBytes.fill(0)
        throw new CatalogContractError(
          CATALOG_ERROR_CODES.payloadKeyUnavailable,
          'Catalog payload key identity does not match the manifest'
        )
      }
      keyBytes = keyMaterial.keyBytes
      const verified = verifier.verifyVoiceProviderPack(manifest, payloadBytes, keyBytes)
      this.clearVoiceError()
      return verified
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.remoteUnavailable,
        'Catalog download failed'
      )
      this.recordVoiceFailure('download', failure, manifest)
      throw failure
    } finally {
      keyBytes?.fill(0)
    }
  }

  async importVoiceProviderPack(pack: VerifiedVoiceProviderPack): Promise<CatalogStoredPack> {
    const repository = this.requireVoiceRepository()
    try {
      const stored = await repository.importVoiceProviderPack(pack)
      this.voiceStatus = freezeStatus({
        ...this.voiceStatus,
        databaseAvailable: true,
        lastErrorCode: null
      })
      return stored
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.importFailed,
        'Catalog import failed'
      )
      this.recordVoiceFailure('import', failure, pack.manifest)
      throw failure
    }
  }

  async activateVoiceProviderPack(ref: CatalogPackRef): Promise<CatalogStatus> {
    const repository = this.requireVoiceRepository()
    try {
      const snapshot = await repository.activateVoiceProviderPack(ref)
      this.publishVoiceSnapshot(snapshot)
      return this.voiceStatus
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.activationFailed,
        'Catalog activation failed'
      )
      this.recordVoiceFailure('activate', failure, ref)
      throw failure
    }
  }

  async rollbackVoiceProvider(reason: CatalogRollbackReason): Promise<CatalogStatus> {
    const repository = this.requireVoiceRepository()
    try {
      const snapshot = await repository.rollbackVoiceProvider(reason)
      this.publishVoiceSnapshot(snapshot)
      return this.voiceStatus
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.rollbackFailed,
        'Catalog rollback failed'
      )
      this.recordVoiceFailure('rollback', failure, { type: 'voice-provider' })
      throw failure
    }
  }

  getAppPriorStatus(): CatalogStatus {
    return this.appPriorStatus
  }

  getActiveAppPriorPack(): SearchAppPriorCatalogPackV1 {
    return this.appPriorPack
  }

  getActiveAppPriorRegistry(): AppPriorCatalogRegistry {
    return this.appPriorRegistry
  }

  async checkAppPriorUpdates(): Promise<AppPriorCatalogUpdateCheckResult> {
    const checkedAt = this.clock()
    this.markChecked('app-prior-catalog', checkedAt)
    try {
      const appPriorRemote = this.requireAppPriorRemote()
      const response = await appPriorRemote.fetchLatestManifest(this.appPriorEtag ?? undefined)
      if (response.status === 'not-modified') {
        const nextEtag = response.etag ?? this.appPriorEtag
        this.appPriorEtag = nextEtag
        await this.persistAppPriorCheckMeta(checkedAt, nextEtag)
        this.clearAppPriorError()
        return {
          status: 'no-update',
          type: 'app-prior-catalog',
          notModified: true,
          etag: nextEtag
        }
      }

      const manifest = this.verifier.verifyManifest(response.bytes)
      if (manifest.type !== 'app-prior-catalog') {
        throw new CatalogContractError(
          CATALOG_ERROR_CODES.typeUnsupported,
          'Catalog manifest type does not match the requested catalog'
        )
      }
      if (manifest.payloadEncryption) {
        throw new CatalogContractError(
          CATALOG_ERROR_CODES.manifestInvalid,
          'App prior catalog payload must be public'
        )
      }

      const active = this.appPriorStatus.active
      if (
        active &&
        active.type === manifest.type &&
        active.packId === manifest.packId &&
        active.version === manifest.version
      ) {
        if (active.payloadSha256 !== manifest.payloadSha256) {
          throw new CatalogContractError(
            CATALOG_ERROR_CODES.versionConflict,
            'Catalog version conflicts with active content'
          )
        }
        this.appPriorEtag = response.etag
        await this.persistAppPriorCheckMeta(checkedAt, response.etag)
        this.clearAppPriorError()
        return {
          status: 'no-update',
          type: 'app-prior-catalog',
          notModified: false,
          etag: response.etag
        }
      }

      if (active && active.payloadSha256 === manifest.payloadSha256) {
        this.appPriorEtag = response.etag
        await this.persistAppPriorCheckMeta(checkedAt, response.etag)
        this.clearAppPriorError()
        return {
          status: 'no-update',
          type: 'app-prior-catalog',
          notModified: false,
          etag: response.etag
        }
      }

      const versionCompare = compareAppPriorManifestVersion(
        manifest.version,
        this.appPriorPack.version,
        this.appPriorPack.catalogVersion
      )
      if (versionCompare !== null && versionCompare <= 0) {
        this.appPriorEtag = response.etag
        await this.persistAppPriorCheckMeta(checkedAt, response.etag)
        this.clearAppPriorError()
        return {
          status: 'no-update',
          type: 'app-prior-catalog',
          notModified: false,
          etag: response.etag
        }
      }

      await this.persistAppPriorCheckMeta(checkedAt)
      this.clearAppPriorError()
      return {
        status: 'update-available',
        type: 'app-prior-catalog',
        manifest,
        etag: response.etag
      }
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.remoteUnavailable,
        'Catalog update check failed'
      )
      this.recordAppPriorFailure('check-updates', failure, { type: 'app-prior-catalog' })
      throw failure
    }
  }

  async downloadAppPriorPack(manifest: CatalogManifestV1): Promise<VerifiedAppPriorCatalogPack> {
    try {
      const verifier = this.requireAppPriorVerifier()
      const appPriorRemote = this.requireAppPriorRemote()
      const payloadBytes = await appPriorRemote.fetchPack(manifest)
      const verified = verifier.verifyAppPriorCatalogPack(manifest, payloadBytes)
      this.clearAppPriorError()
      return verified
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.remoteUnavailable,
        'Catalog download failed'
      )
      this.recordAppPriorFailure('download', failure, manifest)
      throw failure
    }
  }

  async importAppPriorPack(
    pack: VerifiedAppPriorCatalogPack,
    etag?: string | null
  ): Promise<CatalogStoredPack> {
    const repository = this.requireAppPriorRepository()
    try {
      const stored = await repository.importVerifiedAppPriorPack(pack, etag)
      this.appPriorStatus = freezeStatus({
        ...this.appPriorStatus,
        databaseAvailable: true,
        lastErrorCode: null
      })
      return stored
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.importFailed,
        'Catalog import failed'
      )
      this.recordAppPriorFailure('import', failure, pack.manifest)
      throw failure
    }
  }

  async activateAppPriorPack(ref: CatalogPackRef): Promise<CatalogStatus> {
    const repository = this.requireAppPriorRepository()
    try {
      const snapshot = await repository.activateAppPriorPack(ref)
      this.publishAppPriorSnapshot(snapshot)
      return this.appPriorStatus
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.activationFailed,
        'Catalog activation failed'
      )
      this.recordAppPriorFailure('activate', failure, ref)
      throw failure
    }
  }

  async rollbackAppPrior(reason: CatalogRollbackReason): Promise<CatalogStatus> {
    const repository = this.requireAppPriorRepository()
    try {
      const snapshot = await repository.rollbackAppPriorPack(reason)
      this.publishAppPriorSnapshot(snapshot)
      return this.appPriorStatus
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.rollbackFailed,
        'Catalog rollback failed'
      )
      this.recordAppPriorFailure('rollback', failure, { type: 'app-prior-catalog' })
      throw failure
    }
  }

  private async initializeAppPrior(): Promise<void> {
    if (!this.appPriorRepository) return
    try {
      const snapshot = await this.appPriorRepository.initializeAppPriorBaseline(
        this.appPriorBaseline
      )
      this.publishAppPriorSnapshot(snapshot)
      this.logger.info('App prior catalog initialized', {
        operation: 'initialize',
        type: snapshot.active.type,
        packId: snapshot.active.packId,
        version: snapshot.active.version
      })
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'App prior catalog initialization failed'
      )
      this.appPriorPack = this.appPriorBaseline
      this.appPriorRegistry = new AppPriorCatalogRegistry(this.appPriorBaseline)
      this.appPriorEtag = null
      this.appPriorStatus = freezeStatus({
        databaseAvailable: false,
        registrySource: 'builtin-fallback',
        active: diagnosticFromAppPriorBaseline(this.appPriorBaseline),
        previous: null,
        lastCheckedAt: this.appPriorStatus.lastCheckedAt,
        lastUpdatedAt: null,
        rollbackReason: null,
        lastErrorCode: failure.code
      })
      this.logFailure('initialize', failure, { type: 'app-prior-catalog' })
    }
  }

  private async persistAppPriorCheckMeta(checkedAt: number, etag?: string | null): Promise<void> {
    if (!this.appPriorRepository) return
    try {
      await this.appPriorRepository.updateAppPriorCheckMeta(checkedAt, etag)
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'App prior catalog check metadata update failed'
      )
      this.logFailure('check-meta', failure, { type: 'app-prior-catalog' })
    }
  }

  private requireAppPriorRepository(): AppPriorCatalogRepository {
    if (!this.appPriorRepository) {
      throw new CatalogContractError(
        CATALOG_ERROR_CODES.databaseUnavailable,
        'App prior catalog repository is unavailable'
      )
    }
    return this.appPriorRepository
  }

  private requireAppPriorVerifier(): AppPriorCatalogVerifier {
    if (!this.appPriorVerifier) {
      throw new CatalogContractError(
        CATALOG_ERROR_CODES.trustRootUnavailable,
        'App prior catalog verifier is unavailable'
      )
    }
    return this.appPriorVerifier
  }

  private requireAppPriorRemote(): AppPriorCatalogRemote {
    if (!this.appPriorRemote) {
      throw new CatalogContractError(
        CATALOG_ERROR_CODES.remoteUnavailable,
        'App prior catalog remote is unavailable'
      )
    }
    return this.appPriorRemote
  }

  private async initializeVoiceProvider(): Promise<void> {
    if (!this.voiceRepository) return
    try {
      const snapshot = await this.voiceRepository.loadVoiceProviderSnapshot()
      if (!snapshot) return
      this.publishVoiceSnapshot(snapshot)
    } catch (error) {
      const failure = normalizeFailure(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'Catalog voice provider initialization failed'
      )
      this.voiceStatus = freezeStatus({ ...this.voiceStatus, lastErrorCode: failure.code })
      this.logFailure('initialize', failure, { type: 'voice-provider' })
    }
  }

  private requireVoiceRepository(): VoiceProviderCatalogRepository {
    if (!this.voiceRepository) {
      throw new CatalogContractError(
        CATALOG_ERROR_CODES.databaseUnavailable,
        'Catalog voice provider repository is unavailable'
      )
    }
    return this.voiceRepository
  }

  private requireVoiceVerifier(): VoiceProviderCatalogVerifier {
    if (!this.voiceVerifier) {
      throw new CatalogContractError(
        CATALOG_ERROR_CODES.trustRootUnavailable,
        'Catalog voice provider verifier is unavailable'
      )
    }
    return this.voiceVerifier
  }

  private requireVoiceRemote(): VoiceProviderCatalogRemote {
    if (!this.voiceRemote) {
      throw new CatalogContractError(
        CATALOG_ERROR_CODES.payloadKeyUnavailable,
        'Catalog voice provider payload key remote is unavailable'
      )
    }
    return this.voiceRemote
  }

  private activeDiagnosticFor(type: CatalogPackType): CatalogPackDiagnostic | null {
    if (type === 'domain-lexicon') return this.status.active
    if (type === 'voice-provider') return this.voiceStatus.active
    return this.appPriorStatus.active
  }

  private markChecked(type: CatalogPackType, checkedAt: number = this.clock()): void {
    if (type === 'domain-lexicon') {
      this.status = freezeStatus({ ...this.status, lastCheckedAt: checkedAt })
      return
    }
    if (type === 'voice-provider') {
      this.voiceStatus = freezeStatus({ ...this.voiceStatus, lastCheckedAt: checkedAt })
      return
    }
    this.appPriorStatus = freezeStatus({ ...this.appPriorStatus, lastCheckedAt: checkedAt })
  }

  private clearErrorFor(type: CatalogPackType): void {
    if (type === 'domain-lexicon') {
      this.clearError()
      return
    }
    if (type === 'voice-provider') {
      this.clearVoiceError()
      return
    }
    this.clearAppPriorError()
  }

  private recordFailureFor(
    type: CatalogPackType,
    operation: string,
    failure: CatalogContractError,
    identity: Partial<CatalogPackRef>
  ): void {
    if (type === 'domain-lexicon') {
      this.recordFailure(operation, failure, identity)
      return
    }
    if (type === 'voice-provider') {
      this.recordVoiceFailure(operation, failure, identity)
      return
    }
    this.recordAppPriorFailure(operation, failure, identity)
  }

  private clearAppPriorError(): void {
    if (this.appPriorStatus.lastErrorCode === null) return
    this.appPriorStatus = freezeStatus({ ...this.appPriorStatus, lastErrorCode: null })
  }

  private recordAppPriorFailure(
    operation: string,
    failure: CatalogContractError,
    identity: Partial<CatalogPackRef>
  ): void {
    this.appPriorStatus = freezeStatus({ ...this.appPriorStatus, lastErrorCode: failure.code })
    this.logFailure(operation, failure, identity)
  }

  private publishAppPriorSnapshot(snapshot: AppPriorCatalogSnapshot): void {
    this.appPriorPack = snapshot.pack
    this.appPriorRegistry = snapshot.registry
    this.appPriorEtag = snapshot.etag
    this.appPriorStatus = freezeStatus({
      databaseAvailable: true,
      registrySource: 'sqlite',
      active: diagnosticFromStored(snapshot.active),
      previous: snapshot.previous ? diagnosticFromStored(snapshot.previous) : null,
      lastCheckedAt: this.appPriorStatus.lastCheckedAt ?? snapshot.lastCheckedAt,
      lastUpdatedAt: snapshot.lastUpdatedAt,
      rollbackReason: snapshot.rollbackReason,
      lastErrorCode: null
    })
  }

  private clearVoiceError(): void {
    if (this.voiceStatus.lastErrorCode === null) return
    this.voiceStatus = freezeStatus({ ...this.voiceStatus, lastErrorCode: null })
  }

  private recordVoiceFailure(
    operation: string,
    failure: CatalogContractError,
    identity: Partial<CatalogPackRef>
  ): void {
    this.voiceStatus = freezeStatus({ ...this.voiceStatus, lastErrorCode: failure.code })
    this.logFailure(operation, failure, identity)
  }

  private publishVoiceSnapshot(snapshot: VoiceProviderCatalogSnapshot): void {
    this.voiceRegistry = snapshot.registry
    this.voicePack = snapshot.active
    this.voiceStatus = freezeStatus({
      databaseAvailable: true,
      registrySource: 'sqlite',
      active: diagnosticFromStored(snapshot.active),
      previous: snapshot.previous ? diagnosticFromStored(snapshot.previous) : null,
      lastCheckedAt: this.voiceStatus.lastCheckedAt ?? snapshot.lastCheckedAt,
      lastUpdatedAt: snapshot.lastUpdatedAt,
      rollbackReason: snapshot.rollbackReason,
      lastErrorCode: null
    })
  }

  private publishSnapshot(snapshot: CatalogRepositorySnapshot): void {
    this.activeRegistry = snapshot.registry
    this.status = freezeStatus({
      databaseAvailable: true,
      registrySource: 'sqlite',
      active: diagnosticFromStored(snapshot.active),
      previous: snapshot.previous ? diagnosticFromStored(snapshot.previous) : null,
      lastCheckedAt: this.status.lastCheckedAt ?? snapshot.lastCheckedAt,
      lastUpdatedAt: snapshot.lastUpdatedAt,
      rollbackReason: snapshot.rollbackReason,
      lastErrorCode: null
    })
  }

  private clearError(): void {
    if (this.status.lastErrorCode === null) return
    this.status = freezeStatus({ ...this.status, lastErrorCode: null })
  }

  private recordFailure(
    operation: string,
    failure: CatalogContractError,
    identity: Partial<CatalogPackRef>
  ): void {
    this.status = freezeStatus({ ...this.status, lastErrorCode: failure.code })
    this.logFailure(operation, failure, identity)
  }

  private logFailure(
    operation: string,
    failure: CatalogContractError,
    identity: Partial<CatalogPackRef> = {}
  ): void {
    this.logger.warn('Catalog operation failed', {
      operation,
      code: failure.code,
      type: identity.type,
      packId: identity.packId,
      version: identity.version
    })
  }
}

function diagnosticFromAppPriorBaseline(pack: SearchAppPriorCatalogPackV1): CatalogPackDiagnostic {
  let payloadSha256 = '0'.repeat(64)
  try {
    const bytes = serializeAppPriorCatalogPack(pack)
    payloadSha256 = createHash('sha256').update(bytes).digest('hex')
  } catch {
    // Keep deterministic placeholder hash if fallback baseline serialization ever fails.
  }
  return Object.freeze({
    type: 'app-prior-catalog',
    packId: pack.packId,
    version: pack.version,
    payloadSha256,
    source: 'builtin',
    signatureStatus: 'builtin'
  })
}

const REVISION_VERSION_PATTERN = /^(\d{4})-(\d{2})(?:\.(\d+))?$/

function compareAppPriorManifestVersion(
  manifestVersion: string,
  activeVersion: string,
  activeCatalogVersion: number
): number | null {
  if (/^\d+$/.test(manifestVersion)) {
    return Number(manifestVersion) - activeCatalogVersion
  }
  const manifestMatch = REVISION_VERSION_PATTERN.exec(manifestVersion)
  const activeMatch = REVISION_VERSION_PATTERN.exec(activeVersion)
  if (!manifestMatch || !activeMatch) return null

  const manifestYear = Number(manifestMatch[1])
  const activeYear = Number(activeMatch[1])
  if (manifestYear !== activeYear) return manifestYear - activeYear

  const manifestMonth = Number(manifestMatch[2])
  const activeMonth = Number(activeMatch[2])
  if (manifestMonth !== activeMonth) return manifestMonth - activeMonth

  if (manifestMatch[3] !== undefined && activeMatch[3] !== undefined) {
    return Number(manifestMatch[3]) - Number(activeMatch[3])
  }
  return null
}

function diagnosticFromBaseline(pack: BuiltinCatalogPack): CatalogPackDiagnostic {
  return Object.freeze({
    type: pack.manifest.type,
    packId: pack.manifest.packId,
    version: pack.manifest.version,
    payloadSha256: pack.manifest.payloadSha256,
    source: pack.source,
    signatureStatus: pack.signatureStatus
  })
}

function diagnosticFromStored(pack: CatalogStoredPack): CatalogPackDiagnostic {
  return Object.freeze({
    type: pack.type,
    packId: pack.packId,
    version: pack.version,
    payloadSha256: pack.payloadSha256,
    source: pack.source,
    signatureStatus: pack.signatureStatus
  })
}

function freezeStatus(status: CatalogStatus): CatalogStatus {
  return Object.freeze({ ...status })
}

function normalizeFailure(
  error: unknown,
  fallbackCode: CatalogErrorCode,
  message: string
): CatalogContractError {
  if (error instanceof CatalogContractError) return error
  return new CatalogContractError(fallbackCode, message)
}
