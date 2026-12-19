import {
  CATALOG_CLIENT_SDKAPI,
  CATALOG_CONTRACT_VERSION,
  CATALOG_ERROR_CODES,
  CATALOG_ROLLBACK_REASONS,
  CatalogContractError,
  DomainLexiconRegistry,
  normalizeAppPriorCatalogWirePack,
  normalizeCatalogManifest,
  normalizeDomainLexiconCatalogPack,
  normalizeVoiceProviderPack,
  parseAppPriorCatalogPackBytes,
  selectEffectiveAppPriorPack,
  serializeAppPriorCatalogPack,
  VoiceProviderRegistry,
  type AppLocale,
  type CatalogPackRef,
  type CatalogPackSource,
  type CatalogPackStatus,
  type CatalogPackType,
  type CatalogRollbackReason,
  type CatalogSignatureStatus,
  type DomainLexiconCatalogEntryV1,
  type DomainLexiconEntry,
  type VoiceProviderDescriptorV1,
  type VoiceProviderPackV1
} from '@talex-touch/utils/i18n'
import {
  AppPriorCatalogRegistry,
  normalizeAppPriorCatalogPack as normalizeSearchAppPriorCatalogPack,
  type AppPriorCatalogPackV1 as SearchAppPriorCatalogPackV1
} from '@talex-touch/utils/search'
import { and, asc, desc, eq } from 'drizzle-orm'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import { createHash } from 'node:crypto'
import { scheduleDbWrite } from '../../db/db-write'
import {
  appPriorCatalogPacks,
  catalogDomainLexiconEntries,
  catalogPacks,
  catalogState,
  voiceProviderEntries
} from '../../db/schema'
import * as schema from '../../db/schema'
import { withSqliteRetry } from '../../db/sqlite-retry'
import type {
  VerifiedAppPriorCatalogPack,
  VerifiedDomainLexiconPack,
  VerifiedVoiceProviderPack
} from './catalog-verifier'

const ENTRY_INSERT_BATCH_SIZE = 200
type DomainLexiconPersistedType = Exclude<CatalogPackType, 'app-prior-catalog'>

export type CatalogDatabase = LibSQLDatabase<typeof schema>
type CatalogPackRow = typeof catalogPacks.$inferSelect

export interface CatalogPackMetadata extends CatalogPackRef {
  schemaVersion: 1
  createdAt: string
  minSdkapi: number
  locales: readonly AppLocale[]
  entryCount: number
  payloadBytes: number
  payloadSha256: string
}

export interface BuiltinCatalogPack {
  readonly manifest: CatalogPackMetadata
  readonly source: 'builtin'
  readonly signatureStatus: 'builtin'
  readonly entries: readonly DomainLexiconEntry[]
  readonly registry: DomainLexiconRegistry
}

export interface CatalogStoredPack extends CatalogPackMetadata {
  source: CatalogPackSource
  signatureStatus: CatalogSignatureStatus
  status: CatalogPackStatus
  importedAt: number
  activatedAt: number | null
}

export interface CatalogRepositoryStatus {
  active: CatalogStoredPack | null
  previous: CatalogStoredPack | null
  lastCheckedAt: number | null
  lastUpdatedAt: number | null
  rollbackReason: CatalogRollbackReason | null
}

export interface CatalogRepositorySnapshot extends CatalogRepositoryStatus {
  active: CatalogStoredPack
  registry: DomainLexiconRegistry
}

export interface CatalogRepository {
  initializeBaseline(pack: BuiltinCatalogPack): Promise<CatalogRepositorySnapshot>
  importVerifiedPack(pack: VerifiedDomainLexiconPack): Promise<CatalogStoredPack>
  activatePack(ref: CatalogPackRef): Promise<CatalogRepositorySnapshot>
  rollback(type: CatalogPackType, reason: CatalogRollbackReason): Promise<CatalogRepositorySnapshot>
  getStatus(type: CatalogPackType): Promise<CatalogRepositoryStatus>
}

export interface SqliteCatalogRepositoryOptions {
  now?: () => number
}

interface PreparedPack {
  metadata: CatalogPackMetadata
  source: CatalogPackSource
  signatureStatus: CatalogSignatureStatus
  entries: readonly DomainLexiconEntry[]
  entryRows: Array<typeof catalogDomainLexiconEntries.$inferInsert>
  registry: DomainLexiconRegistry
}

interface StoredCandidate {
  stored: CatalogStoredPack
  registry: DomainLexiconRegistry
}

export interface VoiceProviderCatalogSnapshot extends CatalogRepositoryStatus {
  active: CatalogStoredPack
  registry: VoiceProviderRegistry
  pack: VoiceProviderPackV1
}

/**
 * Typed persistence for `voice-provider` packs. Kept separate from {@link CatalogRepository} so the
 * domain-lexicon contract (and its registry type) is untouched; one SQLite instance implements both.
 */
export interface VoiceProviderCatalogRepository {
  importVoiceProviderPack(pack: VerifiedVoiceProviderPack): Promise<CatalogStoredPack>
  activateVoiceProviderPack(ref: CatalogPackRef): Promise<VoiceProviderCatalogSnapshot>
  rollbackVoiceProvider(reason: CatalogRollbackReason): Promise<VoiceProviderCatalogSnapshot>
  getVoiceProviderStatus(): Promise<CatalogRepositoryStatus>
  /** Rebuilds the active voice registry from SQLite; null when no voice pack is active. */
  loadVoiceProviderSnapshot(): Promise<VoiceProviderCatalogSnapshot | null>
}

export interface AppPriorCatalogSnapshot extends CatalogRepositoryStatus {
  active: CatalogStoredPack
  pack: SearchAppPriorCatalogPackV1
  registry: AppPriorCatalogRegistry
  etag: string | null
}

/**
 * Typed persistence for `app-prior-catalog` packs. Every activation, startup load, and rollback
 * rebuilds the active pack and registry strictly from SQLite (`catalog_app_prior_packs`).
 */
export interface AppPriorCatalogRepository {
  initializeAppPriorBaseline(
    baselinePack: SearchAppPriorCatalogPackV1
  ): Promise<AppPriorCatalogSnapshot>
  importVerifiedAppPriorPack(
    verifiedPack: VerifiedAppPriorCatalogPack,
    etag?: string | null
  ): Promise<CatalogStoredPack>
  activateAppPriorPack(ref: CatalogPackRef): Promise<AppPriorCatalogSnapshot>
  rollbackAppPriorPack(reason: CatalogRollbackReason): Promise<AppPriorCatalogSnapshot>
  getAppPriorSnapshot(): Promise<AppPriorCatalogSnapshot | null>
  updateAppPriorCheckMeta(checkedAt: number, etag?: string | null): Promise<void>
}

interface PackInsertSource {
  metadata: CatalogPackMetadata
  source: CatalogPackSource
  signatureStatus: CatalogSignatureStatus
}

interface PreparedVoiceProviderPack extends PackInsertSource {
  pack: VoiceProviderPackV1
  providerRows: Array<typeof voiceProviderEntries.$inferInsert>
}

interface VoiceProviderCandidate {
  stored: CatalogStoredPack
  pack: VoiceProviderPackV1
  registry: VoiceProviderRegistry
}

interface PreparedAppPriorCatalogPack extends PackInsertSource {
  pack: SearchAppPriorCatalogPackV1
  appPriorRow: typeof appPriorCatalogPacks.$inferInsert
}

interface AppPriorCatalogCandidate {
  stored: CatalogStoredPack
  pack: SearchAppPriorCatalogPackV1
  registry: AppPriorCatalogRegistry
  etag: string | null
}

export class SqliteCatalogRepository
  implements CatalogRepository, VoiceProviderCatalogRepository, AppPriorCatalogRepository
{
  private readonly now: () => number

  constructor(
    private readonly db: CatalogDatabase,
    options: SqliteCatalogRepositoryOptions = {}
  ) {
    this.now = options.now ?? Date.now
  }

  async initializeBaseline(pack: BuiltinCatalogPack): Promise<CatalogRepositorySnapshot> {
    const prepared = preparePack(pack)
    try {
      await scheduleDbWrite('catalog.initialize', async () => {
        const now = this.now()
        await this.db.transaction(async (tx) => {
          const [existingPack] = await tx
            .select()
            .from(catalogPacks)
            .where(packIdentity(prepared.metadata))
            .limit(1)
          if (existingPack && existingPack.payloadSha256 !== prepared.metadata.payloadSha256) {
            throw catalogError(
              CATALOG_ERROR_CODES.versionConflict,
              'Catalog pack version conflicts with stored content'
            )
          }

          const [existingState] = await tx
            .select()
            .from(catalogState)
            .where(eq(catalogState.type, requirePersistedType(prepared.metadata.type)))
            .limit(1)

          if (!existingPack) {
            await tx
              .insert(catalogPacks)
              .values(
                packInsertValues(
                  prepared,
                  existingState ? 'ready' : 'active',
                  now,
                  existingState ? null : now
                )
              )
            await insertEntryRows(tx, prepared.entryRows)
          }

          if (!existingState) {
            await tx
              .update(catalogPacks)
              .set({ status: 'active', activatedAt: now })
              .where(packIdentity(prepared.metadata))
            await tx.insert(catalogState).values({
              type: requirePersistedType(prepared.metadata.type),
              activePackId: prepared.metadata.packId,
              activePackVersion: prepared.metadata.version,
              previousPackId: null,
              previousPackVersion: null,
              lastCheckedAt: null,
              lastUpdatedAt: now,
              rollbackReason: null,
              updatedAt: now
            })
          }
        })
      })
      return await this.loadSnapshot(pack.manifest.type)
    } catch (error) {
      rethrowRepositoryError(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'Catalog database initialization failed'
      )
    }
  }

  async importVerifiedPack(pack: VerifiedDomainLexiconPack): Promise<CatalogStoredPack> {
    const prepared = preparePack(pack)
    try {
      return await scheduleDbWrite('catalog.import', async () => {
        const now = this.now()
        const row = await this.db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(catalogPacks)
            .where(packIdentity(prepared.metadata))
            .limit(1)
          if (existing) {
            if (existing.payloadSha256 !== prepared.metadata.payloadSha256) {
              throw catalogError(
                CATALOG_ERROR_CODES.versionConflict,
                'Catalog pack version conflicts with stored content'
              )
            }
            return existing
          }

          const values = packInsertValues(prepared, 'ready', now, null)
          await tx.insert(catalogPacks).values(values)
          await insertEntryRows(tx, prepared.entryRows)
          return values as CatalogPackRow
        })
        return toStoredPack(row)
      })
    } catch (error) {
      rethrowRepositoryError(error, CATALOG_ERROR_CODES.importFailed, 'Catalog import failed')
    }
  }

  async activatePack(ref: CatalogPackRef): Promise<CatalogRepositorySnapshot> {
    try {
      return await scheduleDbWrite('catalog.activate', async () => {
        const persistedRef = toPersistedRef(ref)
        const candidate = await this.loadCandidate(persistedRef)
        const current = await this.getStatusInternal(persistedRef.type)
        if (samePack(current.active, ref)) {
          return { ...current, active: candidate.stored, registry: candidate.registry }
        }

        const now = this.now()
        await this.db.transaction(async (tx) => {
          if (current.previous) {
            await tx
              .update(catalogPacks)
              .set({ status: 'ready' })
              .where(packIdentity(current.previous))
          }
          if (current.active) {
            await tx
              .update(catalogPacks)
              .set({ status: 'previous' })
              .where(packIdentity(current.active))
          }
          await tx
            .update(catalogPacks)
            .set({ status: 'active', activatedAt: now })
            .where(packIdentity(persistedRef))

          if (current.active) {
            await tx
              .update(catalogState)
              .set({
                activePackId: persistedRef.packId,
                activePackVersion: persistedRef.version,
                previousPackId: current.active.packId,
                previousPackVersion: current.active.version,
                lastUpdatedAt: now,
                rollbackReason: null,
                updatedAt: now
              })
              .where(eq(catalogState.type, requirePersistedType(ref.type)))
          } else {
            await tx.insert(catalogState).values({
              type: persistedRef.type,
              activePackId: persistedRef.packId,
              activePackVersion: persistedRef.version,
              previousPackId: null,
              previousPackVersion: null,
              lastCheckedAt: null,
              lastUpdatedAt: now,
              rollbackReason: null,
              updatedAt: now
            })
          }
        })

        return {
          active: { ...candidate.stored, status: 'active', activatedAt: now },
          previous: current.active ? { ...current.active, status: 'previous' } : null,
          lastCheckedAt: current.lastCheckedAt,
          lastUpdatedAt: now,
          rollbackReason: null,
          registry: candidate.registry
        }
      })
    } catch (error) {
      rethrowRepositoryError(
        error,
        CATALOG_ERROR_CODES.activationFailed,
        'Catalog activation failed'
      )
    }
  }

  async rollback(
    type: CatalogPackType,
    reason: CatalogRollbackReason
  ): Promise<CatalogRepositorySnapshot> {
    if (!(CATALOG_ROLLBACK_REASONS as readonly string[]).includes(reason)) {
      throw catalogError(CATALOG_ERROR_CODES.rollbackFailed, 'Catalog rollback reason is invalid')
    }

    try {
      return await scheduleDbWrite('catalog.rollback', async () => {
        const persistedType = requirePersistedType(type)
        const current = await this.getStatusInternal(persistedType)
        if (!current.active || !current.previous) {
          throw catalogError(CATALOG_ERROR_CODES.noPrevious, 'Catalog has no previous pack')
        }
        const candidate = await this.loadCandidate(current.previous)
        const now = this.now()

        await this.db.transaction(async (tx) => {
          await tx
            .update(catalogPacks)
            .set({ status: 'previous' })
            .where(packIdentity(current.active!))
          await tx
            .update(catalogPacks)
            .set({ status: 'active', activatedAt: now })
            .where(packIdentity(current.previous!))
          await tx
            .update(catalogState)
            .set({
              activePackId: current.previous!.packId,
              activePackVersion: current.previous!.version,
              previousPackId: current.active!.packId,
              previousPackVersion: current.active!.version,
              lastUpdatedAt: now,
              rollbackReason: reason,
              updatedAt: now
            })
            .where(eq(catalogState.type, persistedType))
        })

        return {
          active: { ...candidate.stored, status: 'active', activatedAt: now },
          previous: { ...current.active, status: 'previous' },
          lastCheckedAt: current.lastCheckedAt,
          lastUpdatedAt: now,
          rollbackReason: reason,
          registry: candidate.registry
        }
      })
    } catch (error) {
      rethrowRepositoryError(error, CATALOG_ERROR_CODES.rollbackFailed, 'Catalog rollback failed')
    }
  }

  async importVoiceProviderPack(pack: VerifiedVoiceProviderPack): Promise<CatalogStoredPack> {
    const prepared = prepareVoiceProviderPack(pack)
    try {
      return await scheduleDbWrite('catalog.import.voice-provider', async () => {
        const now = this.now()
        const row = await this.db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(catalogPacks)
            .where(packIdentity(prepared.metadata))
            .limit(1)
          if (existing) {
            if (existing.payloadSha256 !== prepared.metadata.payloadSha256) {
              throw catalogError(
                CATALOG_ERROR_CODES.versionConflict,
                'Catalog pack version conflicts with stored content'
              )
            }
            return existing
          }

          const values = packInsertValues(prepared, 'ready', now, null)
          await tx.insert(catalogPacks).values(values)
          await insertVoiceProviderRows(tx, prepared.providerRows)
          return values as CatalogPackRow
        })
        return toStoredPack(row)
      })
    } catch (error) {
      rethrowRepositoryError(error, CATALOG_ERROR_CODES.importFailed, 'Catalog import failed')
    }
  }

  async activateVoiceProviderPack(ref: CatalogPackRef): Promise<VoiceProviderCatalogSnapshot> {
    if (ref.type !== 'voice-provider') {
      throw catalogError(
        CATALOG_ERROR_CODES.typeUnsupported,
        'Catalog pack is not a voice provider pack'
      )
    }
    try {
      return await scheduleDbWrite('catalog.activate.voice-provider', async () => {
        const candidate = await this.loadVoiceProviderCandidate(ref)
        const current = await this.getStatusInternal(requirePersistedType(ref.type))
        if (samePack(current.active, ref)) {
          return {
            ...current,
            active: candidate.stored,
            registry: candidate.registry,
            pack: candidate.pack
          }
        }
        if (
          current.active &&
          current.active.packId === ref.packId &&
          compareVoiceProviderVersion(ref.version, current.active.version) <= 0
        ) {
          throw catalogError(
            CATALOG_ERROR_CODES.versionConflict,
            'Catalog voice provider version is not newer than the active pack'
          )
        }

        const now = this.now()
        await this.db.transaction(async (tx) => {
          if (current.previous) {
            await tx
              .update(catalogPacks)
              .set({ status: 'ready' })
              .where(packIdentity(current.previous))
          }
          if (current.active) {
            await tx
              .update(catalogPacks)
              .set({ status: 'previous' })
              .where(packIdentity(current.active))
          }
          await tx
            .update(catalogPacks)
            .set({ status: 'active', activatedAt: now })
            .where(packIdentity(toPersistedRef(ref)))

          if (current.active) {
            await tx
              .update(catalogState)
              .set({
                activePackId: ref.packId,
                activePackVersion: ref.version,
                previousPackId: current.active.packId,
                previousPackVersion: current.active.version,
                lastUpdatedAt: now,
                rollbackReason: null,
                updatedAt: now
              })
              .where(eq(catalogState.type, requirePersistedType(ref.type)))
          } else {
            await tx.insert(catalogState).values({
              type: requirePersistedType(ref.type),
              activePackId: ref.packId,
              activePackVersion: ref.version,
              previousPackId: null,
              previousPackVersion: null,
              lastCheckedAt: null,
              lastUpdatedAt: now,
              rollbackReason: null,
              updatedAt: now
            })
          }
        })

        return {
          active: { ...candidate.stored, status: 'active', activatedAt: now },
          previous: current.active ? { ...current.active, status: 'previous' } : null,
          lastCheckedAt: current.lastCheckedAt,
          lastUpdatedAt: now,
          rollbackReason: null,
          registry: candidate.registry,
          pack: candidate.pack
        }
      })
    } catch (error) {
      rethrowRepositoryError(
        error,
        CATALOG_ERROR_CODES.activationFailed,
        'Catalog activation failed'
      )
    }
  }

  async rollbackVoiceProvider(
    reason: CatalogRollbackReason
  ): Promise<VoiceProviderCatalogSnapshot> {
    if (!(CATALOG_ROLLBACK_REASONS as readonly string[]).includes(reason)) {
      throw catalogError(CATALOG_ERROR_CODES.rollbackFailed, 'Catalog rollback reason is invalid')
    }
    const type: CatalogPackType = 'voice-provider'

    try {
      return await scheduleDbWrite('catalog.rollback.voice-provider', async () => {
        const current = await this.getStatusInternal(type)
        if (!current.active || !current.previous) {
          throw catalogError(CATALOG_ERROR_CODES.noPrevious, 'Catalog has no previous pack')
        }
        const candidate = await this.loadVoiceProviderCandidate(current.previous)
        const now = this.now()

        await this.db.transaction(async (tx) => {
          await tx
            .update(catalogPacks)
            .set({ status: 'previous' })
            .where(packIdentity(current.active!))
          await tx
            .update(catalogPacks)
            .set({ status: 'active', activatedAt: now })
            .where(packIdentity(current.previous!))
          await tx
            .update(catalogState)
            .set({
              activePackId: current.previous!.packId,
              activePackVersion: current.previous!.version,
              previousPackId: current.active!.packId,
              previousPackVersion: current.active!.version,
              lastUpdatedAt: now,
              rollbackReason: reason,
              updatedAt: now
            })
            .where(eq(catalogState.type, type))
        })

        return {
          active: { ...candidate.stored, status: 'active', activatedAt: now },
          previous: { ...current.active, status: 'previous' },
          lastCheckedAt: current.lastCheckedAt,
          lastUpdatedAt: now,
          rollbackReason: reason,
          registry: candidate.registry,
          pack: candidate.pack
        }
      })
    } catch (error) {
      rethrowRepositoryError(error, CATALOG_ERROR_CODES.rollbackFailed, 'Catalog rollback failed')
    }
  }

  async getVoiceProviderStatus(): Promise<CatalogRepositoryStatus> {
    try {
      return await withSqliteRetry(() => this.getStatusInternal('voice-provider'), {
        label: 'catalog.status.voice-provider'
      })
    } catch (error) {
      rethrowRepositoryError(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'Catalog status is unavailable'
      )
    }
  }

  async loadVoiceProviderSnapshot(): Promise<VoiceProviderCatalogSnapshot | null> {
    try {
      return await withSqliteRetry(
        async () => {
          const status = await this.getStatusInternal('voice-provider')
          if (!status.active) return null
          const candidate = await this.loadVoiceProviderCandidate(status.active)
          return {
            ...status,
            active: candidate.stored,
            registry: candidate.registry,
            pack: candidate.pack
          }
        },
        { label: 'catalog.snapshot.voice-provider' }
      )
    } catch (error) {
      rethrowRepositoryError(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'Catalog voice provider snapshot is unavailable'
      )
    }
  }

  async getStatus(type: CatalogPackType): Promise<CatalogRepositoryStatus> {
    try {
      return await withSqliteRetry(() => this.getStatusInternal(type), {
        label: 'catalog.status'
      })
    } catch (error) {
      rethrowRepositoryError(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'Catalog status is unavailable'
      )
    }
  }

  async initializeAppPriorBaseline(
    baselinePack: SearchAppPriorCatalogPackV1
  ): Promise<AppPriorCatalogSnapshot> {
    const prepared = prepareBuiltinAppPriorPack(baselinePack)
    try {
      await scheduleDbWrite('catalog.initialize.app-prior', async () => {
        const now = this.now()
        await this.db.transaction(async (tx) => {
          const [existingPack] = await tx
            .select()
            .from(catalogPacks)
            .where(packIdentity(prepared.metadata))
            .limit(1)
          if (existingPack && existingPack.payloadSha256 !== prepared.metadata.payloadSha256) {
            throw catalogError(
              CATALOG_ERROR_CODES.versionConflict,
              'Catalog pack version conflicts with stored content'
            )
          }

          const [existingState] = await tx
            .select()
            .from(catalogState)
            .where(eq(catalogState.type, 'app-prior-catalog'))
            .limit(1)

          if (!existingPack) {
            await tx
              .insert(catalogPacks)
              .values(
                packInsertValues(
                  prepared,
                  existingState ? 'ready' : 'active',
                  now,
                  existingState ? null : now
                )
              )
            await tx.insert(appPriorCatalogPacks).values(prepared.appPriorRow)
          } else {
            const [existingPayload] = await tx
              .select({ packId: appPriorCatalogPacks.packId })
              .from(appPriorCatalogPacks)
              .where(appPriorPackIdentity(prepared.metadata))
              .limit(1)
            if (!existingPayload) {
              await tx.insert(appPriorCatalogPacks).values(prepared.appPriorRow)
            }
          }

          if (!existingState) {
            await tx
              .update(catalogPacks)
              .set({ status: 'active', activatedAt: now })
              .where(packIdentity(prepared.metadata))
            await tx.insert(catalogState).values({
              type: 'app-prior-catalog',
              activePackId: prepared.metadata.packId,
              activePackVersion: prepared.metadata.version,
              previousPackId: null,
              previousPackVersion: null,
              lastCheckedAt: null,
              lastUpdatedAt: now,
              rollbackReason: null,
              updatedAt: now
            })
            return
          }

          if (
            existingState.activePackId === prepared.metadata.packId &&
            existingState.activePackVersion === prepared.metadata.version
          ) {
            return
          }

          const activeRef: CatalogPackRef = {
            type: 'app-prior-catalog',
            packId: existingState.activePackId,
            version: existingState.activePackVersion
          }
          const [activePackRow] = await tx
            .select()
            .from(catalogPacks)
            .where(packIdentity(activeRef))
            .limit(1)
          const [activeAppPriorRow] = await tx
            .select()
            .from(appPriorCatalogPacks)
            .where(appPriorPackIdentity(activeRef))
            .limit(1)

          const storedCandidate =
            activePackRow && activeAppPriorRow && activePackRow.status === 'active'
              ? {
                  catalogVersion: activeAppPriorRow.catalogVersion,
                  schemaVersion: activePackRow.schemaVersion as 1
                }
              : null
          const baselineCandidate = {
            catalogVersion: prepared.pack.catalogVersion,
            schemaVersion: prepared.pack.schemaVersion
          }
          const effective = selectEffectiveAppPriorPack(baselineCandidate, storedCandidate)

          // Preserve stored remote pack only when schema matches and its catalogVersion is newer.
          if (storedCandidate !== null && effective === storedCandidate) {
            return
          }

          // Anti-downgrade guard: built-in baseline supersedes older or schema-mismatched active pack.
          if (existingState.previousPackId && existingState.previousPackVersion) {
            await tx
              .update(catalogPacks)
              .set({ status: 'ready' })
              .where(
                packIdentity({
                  type: 'app-prior-catalog',
                  packId: existingState.previousPackId,
                  version: existingState.previousPackVersion
                })
              )
          }
          if (activePackRow) {
            await tx.update(catalogPacks).set({ status: 'ready' }).where(packIdentity(activeRef))
          }
          await tx
            .update(catalogPacks)
            .set({ status: 'active', activatedAt: now })
            .where(packIdentity(prepared.metadata))
          await tx
            .update(catalogState)
            .set({
              activePackId: prepared.metadata.packId,
              activePackVersion: prepared.metadata.version,
              previousPackId: null,
              previousPackVersion: null,
              lastUpdatedAt: now,
              rollbackReason: null,
              updatedAt: now
            })
            .where(eq(catalogState.type, 'app-prior-catalog'))
        })
      })

      const snapshot = await this.loadAppPriorSnapshotInternal()
      if (!snapshot) {
        throw catalogError(
          CATALOG_ERROR_CODES.activePackInvalid,
          'App prior catalog active pack is unavailable'
        )
      }
      return snapshot
    } catch (error) {
      rethrowRepositoryError(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'App prior catalog initialization failed'
      )
    }
  }

  async importVerifiedAppPriorPack(
    verifiedPack: VerifiedAppPriorCatalogPack,
    etag?: string | null
  ): Promise<CatalogStoredPack> {
    const prepared = prepareVerifiedAppPriorPack(verifiedPack, etag)
    try {
      return await scheduleDbWrite('catalog.import.app-prior', async () => {
        const now = this.now()
        const row = await this.db.transaction(async (tx) => {
          const [existing] = await tx
            .select()
            .from(catalogPacks)
            .where(packIdentity(prepared.metadata))
            .limit(1)
          if (existing) {
            if (existing.payloadSha256 !== prepared.metadata.payloadSha256) {
              throw catalogError(
                CATALOG_ERROR_CODES.versionConflict,
                'Catalog pack version conflicts with stored content'
              )
            }
            if (etag !== undefined) {
              await tx
                .update(appPriorCatalogPacks)
                .set({ etag: etag ?? null })
                .where(appPriorPackIdentity(prepared.metadata))
            }
            return existing
          }

          const values = packInsertValues(prepared, 'ready', now, null)
          await tx.insert(catalogPacks).values(values)
          await tx.insert(appPriorCatalogPacks).values(prepared.appPriorRow)
          return values as CatalogPackRow
        })
        return toStoredPack(row)
      })
    } catch (error) {
      rethrowRepositoryError(error, CATALOG_ERROR_CODES.importFailed, 'Catalog import failed')
    }
  }

  async activateAppPriorPack(ref: CatalogPackRef): Promise<AppPriorCatalogSnapshot> {
    if (ref.type !== 'app-prior-catalog') {
      throw catalogError(
        CATALOG_ERROR_CODES.typeUnsupported,
        'Catalog pack is not an app prior catalog pack'
      )
    }
    try {
      return await scheduleDbWrite('catalog.activate.app-prior', async () => {
        const candidate = await this.loadAppPriorCandidate(ref)
        const current = await this.getStatusInternal('app-prior-catalog')
        if (samePack(current.active, ref)) {
          return {
            ...current,
            active: candidate.stored,
            pack: candidate.pack,
            registry: candidate.registry,
            etag: candidate.etag
          }
        }
        if (current.active) {
          const [activeRow] = await this.db
            .select({ catalogVersion: appPriorCatalogPacks.catalogVersion })
            .from(appPriorCatalogPacks)
            .where(appPriorPackIdentity(current.active))
            .limit(1)
          if (
            activeRow &&
            candidate.stored.source === 'remote' &&
            candidate.stored.schemaVersion === current.active.schemaVersion &&
            candidate.pack.catalogVersion <= activeRow.catalogVersion
          ) {
            throw catalogError(
              CATALOG_ERROR_CODES.versionConflict,
              'Catalog app prior version is not newer than the active pack'
            )
          }
        }

        const now = this.now()
        await this.db.transaction(async (tx) => {
          if (current.previous) {
            await tx
              .update(catalogPacks)
              .set({ status: 'ready' })
              .where(packIdentity(current.previous))
          }
          if (current.active) {
            await tx
              .update(catalogPacks)
              .set({ status: 'previous' })
              .where(packIdentity(current.active))
          }
          await tx
            .update(catalogPacks)
            .set({ status: 'active', activatedAt: now })
            .where(packIdentity(ref))

          if (current.active) {
            await tx
              .update(catalogState)
              .set({
                activePackId: ref.packId,
                activePackVersion: ref.version,
                previousPackId: current.active.packId,
                previousPackVersion: current.active.version,
                lastUpdatedAt: now,
                rollbackReason: null,
                updatedAt: now
              })
              .where(eq(catalogState.type, 'app-prior-catalog'))
          } else {
            await tx.insert(catalogState).values({
              type: 'app-prior-catalog',
              activePackId: ref.packId,
              activePackVersion: ref.version,
              previousPackId: null,
              previousPackVersion: null,
              lastCheckedAt: null,
              lastUpdatedAt: now,
              rollbackReason: null,
              updatedAt: now
            })
          }
        })

        return {
          active: { ...candidate.stored, status: 'active', activatedAt: now },
          previous: current.active ? { ...current.active, status: 'previous' } : null,
          lastCheckedAt: current.lastCheckedAt,
          lastUpdatedAt: now,
          rollbackReason: null,
          pack: candidate.pack,
          registry: candidate.registry,
          etag: candidate.etag
        }
      })
    } catch (error) {
      rethrowRepositoryError(
        error,
        CATALOG_ERROR_CODES.activationFailed,
        'Catalog activation failed'
      )
    }
  }

  async rollbackAppPriorPack(reason: CatalogRollbackReason): Promise<AppPriorCatalogSnapshot> {
    if (!(CATALOG_ROLLBACK_REASONS as readonly string[]).includes(reason)) {
      throw catalogError(CATALOG_ERROR_CODES.rollbackFailed, 'Catalog rollback reason is invalid')
    }

    try {
      return await scheduleDbWrite('catalog.rollback.app-prior', async () => {
        const current = await this.getStatusInternal('app-prior-catalog')
        if (!current.active) {
          throw catalogError(CATALOG_ERROR_CODES.noPrevious, 'Catalog has no previous pack')
        }

        let target: CatalogStoredPack | null = current.previous
        if (!target && current.active.source === 'remote') {
          const [builtinRow] = await this.db
            .select({ pack: catalogPacks })
            .from(catalogPacks)
            .innerJoin(
              appPriorCatalogPacks,
              and(
                eq(appPriorCatalogPacks.packType, catalogPacks.type),
                eq(appPriorCatalogPacks.packId, catalogPacks.packId),
                eq(appPriorCatalogPacks.packVersion, catalogPacks.version)
              )
            )
            .where(
              and(eq(catalogPacks.type, 'app-prior-catalog'), eq(catalogPacks.source, 'builtin'))
            )
            .orderBy(desc(appPriorCatalogPacks.catalogVersion))
            .limit(1)
          if (builtinRow) {
            target = toStoredPack(builtinRow.pack)
          }
        }

        if (!target || samePack(current.active, target)) {
          throw catalogError(CATALOG_ERROR_CODES.noPrevious, 'Catalog has no previous pack')
        }

        const candidate = await this.loadAppPriorCandidate(target)
        const now = this.now()

        await this.db.transaction(async (tx) => {
          if (current.previous && !samePack(current.previous, target)) {
            await tx
              .update(catalogPacks)
              .set({ status: 'ready' })
              .where(packIdentity(current.previous))
          }
          await tx
            .update(catalogPacks)
            .set({ status: 'previous' })
            .where(packIdentity(current.active!))
          await tx
            .update(catalogPacks)
            .set({ status: 'active', activatedAt: now })
            .where(packIdentity(target))
          await tx
            .update(catalogState)
            .set({
              activePackId: target.packId,
              activePackVersion: target.version,
              previousPackId: current.active!.packId,
              previousPackVersion: current.active!.version,
              lastUpdatedAt: now,
              rollbackReason: reason,
              updatedAt: now
            })
            .where(eq(catalogState.type, 'app-prior-catalog'))
        })

        return {
          active: { ...candidate.stored, status: 'active', activatedAt: now },
          previous: { ...current.active, status: 'previous' },
          lastCheckedAt: current.lastCheckedAt,
          lastUpdatedAt: now,
          rollbackReason: reason,
          pack: candidate.pack,
          registry: candidate.registry,
          etag: candidate.etag
        }
      })
    } catch (error) {
      rethrowRepositoryError(error, CATALOG_ERROR_CODES.rollbackFailed, 'Catalog rollback failed')
    }
  }

  async getAppPriorSnapshot(): Promise<AppPriorCatalogSnapshot | null> {
    try {
      return await withSqliteRetry(() => this.loadAppPriorSnapshotInternal(), {
        label: 'catalog.snapshot.app-prior'
      })
    } catch (error) {
      rethrowRepositoryError(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'App prior catalog snapshot is unavailable'
      )
    }
  }

  async updateAppPriorCheckMeta(checkedAt: number, etag?: string | null): Promise<void> {
    try {
      await scheduleDbWrite('catalog.check-meta.app-prior', async () => {
        const normalizedCheckedAt = normalizeInteger(checkedAt)
        await this.db.transaction(async (tx) => {
          const [state] = await tx
            .select()
            .from(catalogState)
            .where(eq(catalogState.type, 'app-prior-catalog'))
            .limit(1)
          if (!state) return
          await tx
            .update(catalogState)
            .set({
              lastCheckedAt: normalizedCheckedAt,
              updatedAt: normalizedCheckedAt
            })
            .where(eq(catalogState.type, 'app-prior-catalog'))
          if (etag !== undefined) {
            await tx
              .update(appPriorCatalogPacks)
              .set({ etag: etag ?? null })
              .where(
                appPriorPackIdentity({
                  type: 'app-prior-catalog',
                  packId: state.activePackId,
                  version: state.activePackVersion
                })
              )
          }
        })
      })
    } catch (error) {
      rethrowRepositoryError(
        error,
        CATALOG_ERROR_CODES.databaseUnavailable,
        'App prior catalog check metadata update failed'
      )
    }
  }

  private async loadAppPriorSnapshotInternal(): Promise<AppPriorCatalogSnapshot | null> {
    const status = await this.getStatusInternal('app-prior-catalog')
    if (!status.active) return null
    const candidate = await this.loadAppPriorCandidate(status.active)
    return {
      ...status,
      active: candidate.stored,
      pack: candidate.pack,
      registry: candidate.registry,
      etag: candidate.etag
    }
  }

  private async loadAppPriorCandidate(ref: CatalogPackRef): Promise<AppPriorCatalogCandidate> {
    const stored = await this.loadStoredPack(ref)
    if (!stored) {
      throw catalogError(CATALOG_ERROR_CODES.packNotFound, 'Catalog pack is unavailable')
    }

    try {
      const [row] = await this.db
        .select()
        .from(appPriorCatalogPacks)
        .where(appPriorPackIdentity(ref))
        .limit(1)
      if (!row) {
        throw new Error('Catalog app prior payload row is missing')
      }

      const wirePack = parseAppPriorCatalogPackBytes(new TextEncoder().encode(row.payloadJson))
      const pack = normalizeSearchAppPriorCatalogPack(wirePack)
      if (!pack || pack.entries.length !== wirePack.entries.length) {
        throw new Error('Catalog app prior payload failed domain validation')
      }
      if (
        pack.packId !== stored.packId ||
        pack.version !== stored.version ||
        pack.schemaVersion !== stored.schemaVersion ||
        pack.catalogVersion !== row.catalogVersion ||
        pack.entries.length !== stored.entryCount
      ) {
        throw new Error('Catalog app prior payload metadata mismatch')
      }

      return {
        stored,
        pack,
        registry: new AppPriorCatalogRegistry(pack),
        etag: row.etag ?? null
      }
    } catch {
      throw catalogError(
        CATALOG_ERROR_CODES.activePackInvalid,
        'Catalog stored app prior pack is invalid'
      )
    }
  }

  private async loadSnapshot(type: CatalogPackType): Promise<CatalogRepositorySnapshot> {
    const status = await this.getStatusInternal(requirePersistedType(type))
    if (!status.active) {
      throw catalogError(
        CATALOG_ERROR_CODES.activePackInvalid,
        'Catalog active pack is unavailable'
      )
    }
    const candidate = await this.loadCandidate(status.active)
    return { ...status, active: candidate.stored, registry: candidate.registry }
  }

  private async getStatusInternal(type: CatalogPackType): Promise<CatalogRepositoryStatus> {
    const [state] = await this.db
      .select()
      .from(catalogState)
      .where(eq(catalogState.type, type))
      .limit(1)
    if (!state) {
      return {
        active: null,
        previous: null,
        lastCheckedAt: null,
        lastUpdatedAt: null,
        rollbackReason: null
      }
    }

    if ((state.previousPackId === null) !== (state.previousPackVersion === null)) {
      throw catalogError(
        CATALOG_ERROR_CODES.activePackInvalid,
        'Catalog previous pointer is incomplete'
      )
    }

    const active = await this.loadStoredPack({
      type,
      packId: state.activePackId,
      version: state.activePackVersion
    })
    if (!active || active.status !== 'active') {
      throw catalogError(CATALOG_ERROR_CODES.activePackInvalid, 'Catalog active pointer is invalid')
    }

    let previous: CatalogStoredPack | null = null
    if (state.previousPackId && state.previousPackVersion) {
      previous = await this.loadStoredPack({
        type,
        packId: state.previousPackId,
        version: state.previousPackVersion
      })
      if (!previous || previous.status !== 'previous') {
        throw catalogError(
          CATALOG_ERROR_CODES.activePackInvalid,
          'Catalog previous pointer is invalid'
        )
      }
    }

    const rollbackReason = normalizeRollbackReason(state.rollbackReason)
    return {
      active,
      previous,
      lastCheckedAt: normalizeNullableInteger(state.lastCheckedAt),
      lastUpdatedAt: normalizeNullableInteger(state.lastUpdatedAt),
      rollbackReason
    }
  }

  private async loadStoredPack(ref: CatalogPackRef): Promise<CatalogStoredPack | null> {
    const [row] = await this.db.select().from(catalogPacks).where(packIdentity(ref)).limit(1)
    return row ? toStoredPack(row) : null
  }

  private async loadCandidate(ref: CatalogPackRef): Promise<StoredCandidate> {
    const persistedRef = toPersistedRef(ref)
    const stored = await this.loadStoredPack(persistedRef)
    if (!stored) {
      throw catalogError(CATALOG_ERROR_CODES.packNotFound, 'Catalog pack is unavailable')
    }

    try {
      const rows = await this.db
        .select()
        .from(catalogDomainLexiconEntries)
        .where(
          and(
            eq(catalogDomainLexiconEntries.packType, persistedRef.type),
            eq(catalogDomainLexiconEntries.packId, ref.packId),
            eq(catalogDomainLexiconEntries.packVersion, ref.version)
          )
        )
        .orderBy(asc(catalogDomainLexiconEntries.entryId))
      if (rows.length !== stored.entryCount) {
        throw new Error('Catalog entry count mismatch')
      }

      const pack = normalizeDomainLexiconCatalogPack({
        contractVersion: CATALOG_CONTRACT_VERSION,
        type: stored.type,
        packId: stored.packId,
        version: stored.version,
        schemaVersion: stored.schemaVersion,
        createdAt: stored.createdAt,
        locales: stored.locales,
        entries: rows.map(rowToCatalogEntry)
      })
      const source: DomainLexiconEntry['source'] =
        stored.source === 'builtin' ? 'builtin' : `catalog:${stored.packId}@${stored.version}`
      const entries = Object.freeze(
        pack.entries.map((entry) => Object.freeze({ ...entry, source, version: stored.version }))
      )
      return {
        stored,
        registry: new DomainLexiconRegistry(entries)
      }
    } catch {
      throw catalogError(
        CATALOG_ERROR_CODES.activePackInvalid,
        'Catalog stored entries are invalid'
      )
    }
  }

  private async loadVoiceProviderCandidate(ref: CatalogPackRef): Promise<VoiceProviderCandidate> {
    const stored = await this.loadStoredPack(ref)
    if (!stored) {
      throw catalogError(CATALOG_ERROR_CODES.packNotFound, 'Catalog pack is unavailable')
    }

    try {
      const rows = await this.db
        .select()
        .from(voiceProviderEntries)
        .where(
          and(
            eq(voiceProviderEntries.packType, 'voice-provider'),
            eq(voiceProviderEntries.packId, ref.packId),
            eq(voiceProviderEntries.packVersion, ref.version)
          )
        )
        .orderBy(asc(voiceProviderEntries.providerId))
      if (rows.length !== stored.entryCount) {
        throw new Error('Catalog provider count mismatch')
      }

      const expiryAt = rows[0]?.expiryAt ?? null
      const result = normalizeVoiceProviderPack({
        contractVersion: CATALOG_CONTRACT_VERSION,
        type: 'voice-provider',
        packId: stored.packId,
        version: stored.version,
        schemaVersion: stored.schemaVersion,
        createdAt: stored.createdAt,
        minSdkApi: stored.minSdkapi,
        ...(expiryAt === null ? {} : { expiry: new Date(expiryAt).toISOString() }),
        providers: rows.map(rowToVoiceProviderDescriptor)
      })
      if (!result.ok) {
        throw new Error(result.message)
      }
      return {
        stored,
        pack: result.pack,
        registry: new VoiceProviderRegistry(result.pack)
      }
    } catch {
      throw catalogError(
        CATALOG_ERROR_CODES.activePackInvalid,
        'Catalog stored voice providers are invalid'
      )
    }
  }
}

function preparePack(pack: BuiltinCatalogPack | VerifiedDomainLexiconPack): PreparedPack {
  try {
    const metadata = normalizePackMetadata(pack.manifest)
    const expectedSource: DomainLexiconEntry['source'] =
      pack.source === 'builtin' ? 'builtin' : `catalog:${metadata.packId}@${metadata.version}`
    if (
      pack.entries.length !== metadata.entryCount ||
      pack.entries.some(
        (entry) => entry.source !== expectedSource || entry.version !== metadata.version
      )
    ) {
      throw new Error('Catalog pack provenance mismatch')
    }

    const normalized = normalizeDomainLexiconCatalogPack({
      contractVersion: CATALOG_CONTRACT_VERSION,
      type: metadata.type,
      packId: metadata.packId,
      version: metadata.version,
      schemaVersion: metadata.schemaVersion,
      createdAt: metadata.createdAt,
      locales: metadata.locales,
      entries: pack.entries.map(stripEntryProvenance)
    })
    const entries = Object.freeze(
      normalized.entries.map((entry) =>
        Object.freeze({
          ...entry,
          source: expectedSource,
          version: metadata.version
        })
      )
    )
    const registry = new DomainLexiconRegistry(entries)

    return {
      metadata,
      source: pack.source,
      signatureStatus: pack.signatureStatus,
      entries,
      entryRows: entries.map((entry) => ({
        packType: requirePersistedType(metadata.type),
        packId: metadata.packId,
        packVersion: metadata.version,
        entryId: entry.id,
        domain: entry.domain,
        labelsJson: JSON.stringify(entry.labels),
        aliasesJson: JSON.stringify(entry.aliases),
        searchBoostJson: entry.searchBoost === undefined ? null : JSON.stringify(entry.searchBoost),
        deprecated: entry.deprecated ?? false,
        replacedBy: entry.replacedBy ?? null,
        metadataJson: entry.metadata === undefined ? null : JSON.stringify(entry.metadata)
      })),
      registry
    }
  } catch (error) {
    if (error instanceof CatalogContractError) throw error
    throw catalogError(CATALOG_ERROR_CODES.packInvalid, 'Catalog pack input is invalid')
  }
}

function normalizePackMetadata(
  value: CatalogPackMetadata | VerifiedDomainLexiconPack['manifest']
): CatalogPackMetadata {
  const manifest = normalizeCatalogManifest({
    contractVersion: CATALOG_CONTRACT_VERSION,
    ...value,
    signatureAlgorithm: 'rsa-sha256',
    keyId: 'release-v1',
    signature: 'AA=='
  })
  return Object.freeze({
    type: manifest.type,
    packId: manifest.packId,
    version: manifest.version,
    schemaVersion: manifest.schemaVersion,
    createdAt: manifest.createdAt,
    minSdkapi: manifest.minSdkapi,
    locales: manifest.locales,
    entryCount: manifest.entryCount,
    payloadBytes: manifest.payloadBytes,
    payloadSha256: manifest.payloadSha256
  })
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

function rowToCatalogEntry(
  row: typeof catalogDomainLexiconEntries.$inferSelect
): DomainLexiconCatalogEntryV1 {
  const value: DomainLexiconCatalogEntryV1 = {
    id: row.entryId,
    domain: row.domain as DomainLexiconCatalogEntryV1['domain'],
    labels: parseJson(row.labelsJson) as DomainLexiconCatalogEntryV1['labels'],
    aliases: parseJson(row.aliasesJson) as DomainLexiconCatalogEntryV1['aliases']
  }
  if (row.searchBoostJson !== null) {
    value.searchBoost = parseJson(row.searchBoostJson) as DomainLexiconCatalogEntryV1['searchBoost']
  }
  if (row.deprecated) value.deprecated = true
  if (row.replacedBy !== null) value.replacedBy = row.replacedBy
  if (row.metadataJson !== null) {
    value.metadata = parseJson(row.metadataJson) as DomainLexiconCatalogEntryV1['metadata']
  }
  return value
}

function toStoredPack(row: CatalogPackRow): CatalogStoredPack {
  try {
    if (
      !isPackSource(row.source) ||
      !isSignatureStatus(row.signatureStatus) ||
      !isPackStatus(row.status) ||
      (row.source === 'builtin') !== (row.signatureStatus === 'builtin')
    ) {
      throw new Error('Catalog pack status fields are invalid')
    }
    const metadata = normalizePackMetadata({
      type: row.type,
      packId: row.packId,
      version: row.version,
      schemaVersion: row.schemaVersion as 1,
      createdAt: new Date(row.createdAt).toISOString(),
      minSdkapi: row.minSdkapi,
      locales: parseJson(row.localesJson) as AppLocale[],
      entryCount: row.entryCount,
      payloadBytes: row.payloadBytes,
      payloadSha256: row.payloadSha256
    })
    return Object.freeze({
      ...metadata,
      source: row.source,
      signatureStatus: row.signatureStatus,
      status: row.status,
      importedAt: normalizeInteger(row.importedAt),
      activatedAt: normalizeNullableInteger(row.activatedAt)
    })
  } catch {
    throw catalogError(
      CATALOG_ERROR_CODES.activePackInvalid,
      'Catalog stored pack metadata is invalid'
    )
  }
}

function packInsertValues(
  prepared: PackInsertSource,
  status: CatalogPackStatus,
  importedAt: number,
  activatedAt: number | null
): typeof catalogPacks.$inferInsert {
  return {
    type: prepared.metadata.type,
    packId: prepared.metadata.packId,
    version: prepared.metadata.version,
    schemaVersion: prepared.metadata.schemaVersion,
    payloadSha256: prepared.metadata.payloadSha256,
    payloadBytes: prepared.metadata.payloadBytes,
    entryCount: prepared.metadata.entryCount,
    localesJson: JSON.stringify(prepared.metadata.locales),
    minSdkapi: prepared.metadata.minSdkapi,
    source: prepared.source,
    signatureStatus: prepared.signatureStatus,
    status,
    createdAt: Date.parse(prepared.metadata.createdAt),
    importedAt,
    activatedAt
  }
}

async function insertEntryRows(
  tx: Parameters<Parameters<CatalogDatabase['transaction']>[0]>[0],
  rows: PreparedPack['entryRows']
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += ENTRY_INSERT_BATCH_SIZE) {
    await tx
      .insert(catalogDomainLexiconEntries)
      .values(rows.slice(offset, offset + ENTRY_INSERT_BATCH_SIZE))
  }
}

function prepareVoiceProviderPack(pack: VerifiedVoiceProviderPack): PreparedVoiceProviderPack {
  try {
    if (pack.manifest.type !== 'voice-provider') {
      throw new Error('Catalog pack is not a voice provider pack')
    }
    const metadata = normalizePackMetadata(pack.manifest)
    const result = normalizeVoiceProviderPack(pack.pack)
    if (!result.ok) {
      throw new Error(result.message)
    }
    if (result.pack.providers.length !== metadata.entryCount) {
      throw new Error('Catalog voice provider provenance mismatch')
    }
    const expiryAt = result.pack.expiry === undefined ? null : Date.parse(result.pack.expiry)

    return {
      metadata,
      source: pack.source,
      signatureStatus: pack.signatureStatus,
      pack: result.pack,
      providerRows: result.pack.providers.map((provider) =>
        voiceProviderRowValues(metadata, provider, expiryAt)
      )
    }
  } catch (error) {
    if (error instanceof CatalogContractError) throw error
    throw catalogError(CATALOG_ERROR_CODES.packInvalid, 'Voice provider pack input is invalid')
  }
}

function voiceProviderRowValues(
  metadata: CatalogPackMetadata,
  provider: VoiceProviderDescriptorV1,
  expiryAt: number | null
): typeof voiceProviderEntries.$inferInsert {
  return {
    packType: 'voice-provider',
    packId: metadata.packId,
    packVersion: metadata.version,
    providerId: provider.id,
    protocol: provider.protocol,
    transport: provider.transport,
    displayNameJson: JSON.stringify(provider.displayName),
    baseUrl: provider.endpoint.baseUrl,
    submitPath: provider.endpoint.submitPath,
    pollPath: provider.endpoint.pollPath ?? null,
    authMode: provider.auth.mode,
    authRef: provider.auth.ref ?? null,
    requestBody: provider.request.body,
    contentTypePolicy: provider.request.contentTypePolicy,
    headersJson:
      provider.request.headers === undefined ? null : JSON.stringify(provider.request.headers),
    idempotencyHeader: provider.request.idempotencyHeader ?? null,
    modelsJson: JSON.stringify(provider.models),
    limitsJson: JSON.stringify(provider.limits),
    expiryAt
  }
}

function rowToVoiceProviderDescriptor(
  row: typeof voiceProviderEntries.$inferSelect
): VoiceProviderDescriptorV1 {
  const descriptor = {
    id: row.providerId,
    displayName: parseJson(row.displayNameJson),
    protocol: row.protocol,
    transport: row.transport,
    endpoint: {
      baseUrl: row.baseUrl,
      submitPath: row.submitPath,
      ...(row.pollPath === null ? {} : { pollPath: row.pollPath })
    },
    auth: {
      mode: row.authMode,
      ...(row.authRef === null ? {} : { ref: row.authRef })
    },
    request: {
      body: row.requestBody,
      contentTypePolicy: row.contentTypePolicy,
      ...(row.headersJson === null ? {} : { headers: parseJson(row.headersJson) }),
      ...(row.idempotencyHeader === null ? {} : { idempotencyHeader: row.idempotencyHeader })
    },
    models: parseJson(row.modelsJson),
    limits: parseJson(row.limitsJson)
  }
  return descriptor as VoiceProviderDescriptorV1
}

async function insertVoiceProviderRows(
  tx: Parameters<Parameters<CatalogDatabase['transaction']>[0]>[0],
  rows: PreparedVoiceProviderPack['providerRows']
): Promise<void> {
  for (let offset = 0; offset < rows.length; offset += ENTRY_INSERT_BATCH_SIZE) {
    await tx
      .insert(voiceProviderEntries)
      .values(rows.slice(offset, offset + ENTRY_INSERT_BATCH_SIZE))
  }
}

function compareVoiceProviderVersion(left: string, right: string): number {
  return Number(left) - Number(right)
}

function prepareBuiltinAppPriorPack(
  baselinePack: SearchAppPriorCatalogPackV1
): PreparedAppPriorCatalogPack {
  try {
    const wirePack = normalizeAppPriorCatalogWirePack(baselinePack)
    const pack = normalizeSearchAppPriorCatalogPack(wirePack)
    if (!pack || pack.entries.length !== wirePack.entries.length) {
      throw new Error('Built-in app prior catalog pack failed domain validation')
    }
    const payloadBytes = serializeAppPriorCatalogPack(wirePack)
    const payloadJson = new TextDecoder().decode(payloadBytes)
    const metadata = normalizePackMetadata({
      type: 'app-prior-catalog',
      packId: pack.packId,
      version: pack.version,
      schemaVersion: pack.schemaVersion,
      createdAt: pack.createdAt,
      minSdkapi: CATALOG_CLIENT_SDKAPI,
      locales: ['zh-CN', 'en-US'],
      entryCount: pack.entries.length,
      payloadBytes: payloadBytes.byteLength,
      payloadSha256: createHash('sha256').update(payloadBytes).digest('hex')
    })

    return {
      metadata,
      source: 'builtin',
      signatureStatus: 'builtin',
      pack,
      appPriorRow: {
        packType: 'app-prior-catalog',
        packId: metadata.packId,
        packVersion: metadata.version,
        catalogVersion: pack.catalogVersion,
        revision: pack.revision,
        lastReviewedAt: pack.lastReviewedAt,
        reviewCycleDays: pack.reviewCycleDays,
        nextReviewedDueAt: pack.nextReviewDueAt,
        etag: null,
        payloadJson
      }
    }
  } catch (error) {
    if (error instanceof CatalogContractError) throw error
    throw catalogError(CATALOG_ERROR_CODES.packInvalid, 'App prior catalog pack input is invalid')
  }
}

function prepareVerifiedAppPriorPack(
  verifiedPack: VerifiedAppPriorCatalogPack,
  etag?: string | null
): PreparedAppPriorCatalogPack {
  try {
    if (verifiedPack.manifest.type !== 'app-prior-catalog') {
      throw new Error('Catalog pack is not an app prior catalog pack')
    }
    const metadata = normalizePackMetadata(verifiedPack.manifest)
    const wirePack = normalizeAppPriorCatalogWirePack(verifiedPack.pack)
    const pack = normalizeSearchAppPriorCatalogPack(wirePack)
    if (!pack || pack.entries.length !== wirePack.entries.length) {
      throw new Error('App prior catalog pack failed domain validation')
    }
    if (
      pack.packId !== metadata.packId ||
      pack.version !== metadata.version ||
      pack.schemaVersion !== metadata.schemaVersion ||
      pack.entries.length !== metadata.entryCount
    ) {
      throw new Error('App prior catalog pack provenance mismatch')
    }
    const payloadJson = new TextDecoder().decode(serializeAppPriorCatalogPack(wirePack))

    return {
      metadata,
      source: verifiedPack.source,
      signatureStatus: verifiedPack.signatureStatus,
      pack,
      appPriorRow: {
        packType: 'app-prior-catalog',
        packId: metadata.packId,
        packVersion: metadata.version,
        catalogVersion: pack.catalogVersion,
        revision: pack.revision,
        lastReviewedAt: pack.lastReviewedAt,
        reviewCycleDays: pack.reviewCycleDays,
        nextReviewedDueAt: pack.nextReviewDueAt,
        etag: etag ?? null,
        payloadJson
      }
    }
  } catch (error) {
    if (error instanceof CatalogContractError) throw error
    throw catalogError(CATALOG_ERROR_CODES.packInvalid, 'App prior catalog pack input is invalid')
  }
}

function appPriorPackIdentity(ref: CatalogPackRef) {
  return and(
    eq(appPriorCatalogPacks.packType, 'app-prior-catalog'),
    eq(appPriorCatalogPacks.packId, ref.packId),
    eq(appPriorCatalogPacks.packVersion, ref.version)
  )
}

function packIdentity(ref: CatalogPackRef) {
  return and(
    eq(catalogPacks.type, ref.type),
    eq(catalogPacks.packId, ref.packId),
    eq(catalogPacks.version, ref.version)
  )
}

function requirePersistedType(type: CatalogPackType): DomainLexiconPersistedType {
  if (type === 'app-prior-catalog') {
    throw catalogError(
      CATALOG_ERROR_CODES.typeUnsupported,
      'App prior catalog uses its dedicated repository path'
    )
  }
  return type
}

function toPersistedRef(
  ref: CatalogPackRef
): CatalogPackRef & { type: DomainLexiconPersistedType } {
  return { ...ref, type: requirePersistedType(ref.type) }
}

function samePack(stored: CatalogStoredPack | null, ref: CatalogPackRef): boolean {
  return Boolean(
    stored &&
    stored.type === ref.type &&
    stored.packId === ref.packId &&
    stored.version === ref.version
  )
}

function normalizeRollbackReason(value: string | null): CatalogRollbackReason | null {
  if (value === null) return null
  if ((CATALOG_ROLLBACK_REASONS as readonly string[]).includes(value)) {
    return value as CatalogRollbackReason
  }
  throw catalogError(CATALOG_ERROR_CODES.activePackInvalid, 'Catalog rollback reason is invalid')
}

function normalizeInteger(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error('Catalog integer field is invalid')
  }
  return value
}

function normalizeNullableInteger(value: number | null): number | null {
  return value === null ? null : normalizeInteger(value)
}

function isPackSource(value: string): value is CatalogPackSource {
  return value === 'builtin' || value === 'remote'
}

function isSignatureStatus(value: string): value is CatalogSignatureStatus {
  return value === 'builtin' || value === 'verified'
}

function isPackStatus(value: string): value is CatalogPackStatus {
  return value === 'ready' || value === 'active' || value === 'previous'
}

function parseJson(value: string): unknown {
  return JSON.parse(value)
}

function catalogError(
  code: (typeof CATALOG_ERROR_CODES)[keyof typeof CATALOG_ERROR_CODES],
  message: string
): CatalogContractError {
  return new CatalogContractError(code, message)
}

function rethrowRepositoryError(
  error: unknown,
  fallbackCode: (typeof CATALOG_ERROR_CODES)[keyof typeof CATALOG_ERROR_CODES],
  fallbackMessage: string
): never {
  if (error instanceof CatalogContractError) throw error
  throw catalogError(fallbackCode, fallbackMessage)
}
