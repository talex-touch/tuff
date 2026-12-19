import { createClient, type Client } from '@libsql/client'
import type { ModuleDestroyContext, ModuleInitContext } from '@talex-touch/utils'
import {
  APP_PRIOR_CATALOG_MAX_MANIFEST_BYTES,
  APP_PRIOR_CATALOG_MAX_PACK_BYTES,
  CATALOG_CLIENT_SDKAPI,
  CATALOG_ERROR_CODES,
  CatalogContractError,
  createCatalogManifestSigningPayload,
  serializeAppPriorCatalogPack,
  type CatalogErrorCode,
  type CatalogManifestV1
} from '@talex-touch/utils/i18n'
import {
  createBuiltinAppPriorCatalogPack,
  getActiveAppPriorCatalogRegistry,
  resetActiveAppPriorCatalogRegistry,
  subscribeAppPriorCatalogChanges,
  type AppPriorCatalogEntry,
  type AppPriorCatalogPackV1
} from '@talex-touch/utils/search'
import { CatalogEvents } from '@talex-touch/utils/transport/events'
import type {
  CatalogAppPriorCheckResponse,
  CatalogAppPriorRollbackResponse,
  CatalogAppPriorStatusResponse,
  CatalogAppPriorSyncResponse,
  CatalogVoiceProviderCheckResponse,
  CatalogVoiceProviderSyncResponse
} from '@talex-touch/utils/transport/events/types/catalog'
import type { HandlerContext, ITuffTransportMain } from '@talex-touch/utils/transport/main'
import { execFile } from 'node:child_process'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { getTableColumns } from 'drizzle-orm'
import { drizzle, type LibSQLDatabase } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { dbWriteScheduler } from '../../db/db-write-scheduler'
import * as schema from '../../db/schema'
import { appPriorCatalogPacks } from '../../db/schema'
import type { CatalogRemote, VoiceProviderCatalogRemote } from './catalog-remote'
import { SqliteCatalogRepository } from './catalog-repository'
import { DefaultCatalogService } from './catalog-service'
import { PinnedCatalogVerifier } from './catalog-verifier'
import {
  PublicCdnCatalogRemote,
  type PublicCdnCatalogNetwork,
  type PublicCdnCatalogStreamResponse
} from './public-cdn-catalog-remote'

vi.mock('electron', () => ({
  app: { getAppPath: () => process.cwd() }
}))

vi.mock('../database', () => ({
  databaseModule: { getDb: vi.fn() }
}))

vi.mock('../network', () => ({
  getNetworkService: vi.fn()
}))

vi.mock('../nexus/runtime-base', () => ({
  getRuntimeNexusBaseUrl: () => 'https://nexus.example.test'
}))

vi.mock('@talex-touch/utils/transport/main', () => ({
  getTuffTransportMain: vi.fn()
}))

vi.mock('../auth', () => ({
  subscribeAuthState: vi.fn(() => () => {}),
  getSanitizedAuthSessionState: vi.fn(() => ({
    isLoaded: true,
    isSignedIn: false,
    user: null
  })),
  performNexusRequestWithAuth: vi.fn()
}))

vi.mock('../../utils/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn()
  })
}))

const mockStorageState = vi.hoisted(() => ({
  ready: false,
  appSetting: {} as Record<string, unknown>
}))

vi.mock('../storage', () => ({
  isMainStorageReady: () => mockStorageState.ready,
  getMainConfig: () => mockStorageState.appSetting
}))

import { CatalogModule, createBuiltinCatalogPack } from './index'

const execFileAsync = promisify(execFile)
const testDir = dirname(fileURLToPath(import.meta.url))
const migrationsFolder = resolve(testDir, '../../../../resources/db/migrations')
const repoRoot = resolve(testDir, '../../../../../..')
const exportFromCoreScript = resolve(
  repoRoot,
  'tooling/tuff-app-catalog-repo/scripts/export-from-core.mjs'
)
const buildAndSignScript = resolve(
  repoRoot,
  'tooling/tuff-app-catalog-repo/scripts/build-and-sign.mjs'
)
const validateCatalogScript = resolve(
  repoRoot,
  'tooling/tuff-app-catalog-repo/scripts/validate-catalog.mjs'
)

const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const otherKeys = generateKeyPairSync('rsa', { modulusLength: 2048 })
const primaryPublicPem = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString()
const primaryPrivatePem = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
const encoder = new TextEncoder()

const initContext = {} as ModuleInitContext<TalexEvents>
const destroyContext = {} as ModuleDestroyContext<TalexEvents>
const signedOutState = { isLoaded: true, isSignedIn: false, user: null }

const MIRRORS = [
  'https://mirror1.example.test/catalog/app-prior/v1',
  'https://mirror2.example.test/catalog/app-prior/v1',
  'https://mirror3.example.test/catalog/app-prior/v1'
] as const

type TransportHandler = (payload: unknown, context: HandlerContext) => unknown
type CatalogEvent = { toEventName: () => string }

function streamResponse(
  status: number,
  body: Uint8Array | string = '',
  headers: Record<string, string> = {},
  url = 'https://mirror.example.test'
): PublicCdnCatalogStreamResponse {
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : Buffer.from(body)
  return {
    status,
    statusText: status === 200 ? 'OK' : status === 304 ? 'Not Modified' : `HTTP ${status}`,
    headers,
    url,
    stream: Readable.from(bytes.byteLength > 0 ? [bytes] : [])
  }
}

function sampleEntry(
  id: string,
  canonicalName: string,
  overrides: Partial<AppPriorCatalogEntry> = {}
): AppPriorCatalogEntry {
  const slug = id.split('.').at(-1) ?? 'sample'
  return {
    id,
    canonicalName,
    categories: ['dev.ide'],
    identifiers: {
      darwin: { bundleIds: [`com.tuff.test.${slug}`], appNames: [canonicalName] },
      win32: { executables: [`${slug}.exe`] },
      linux: { desktopIds: [`${slug}.desktop`], binaries: [slug] },
      commonNeedles: [`${slug}-needle`]
    },
    aliases: {
      common: [slug, canonicalName.toLowerCase()],
      zh: [`测试${canonicalName}`]
    },
    weights: {
      globalBase: 85,
      platforms: { darwin: 90, win32: 80, linux: 75 },
      regions: { GLOBAL: 80, CN: 88 },
      personas: { general: 70, developer: 95 }
    },
    contextTags: ['ide'],
    ...overrides
  }
}

function makePack(
  catalogVersion: number,
  options: {
    packId?: string
    version?: string
    revision?: string
    entries?: readonly AppPriorCatalogEntry[]
  } = {}
): AppPriorCatalogPackV1 {
  const revision = options.revision ?? '2026-12'
  return {
    contractVersion: 1,
    type: 'app-prior-catalog',
    packId: options.packId ?? 'official.app-prior',
    version: options.version ?? `${revision}.${catalogVersion}`,
    catalogVersion,
    schemaVersion: 1,
    revision,
    lastReviewedAt: '2026-12-19',
    reviewCycleDays: 30,
    nextReviewDueAt: '2027-01-18',
    createdAt: '2026-12-19T12:00:00.000Z',
    entries: options.entries ?? [
      sampleEntry('app.dev.tuff_smoke_ide', 'Tuff Smoke IDE'),
      sampleEntry('app.im.tuff_chat', 'Tuff Chat', { categories: ['im'] })
    ]
  }
}

function signAppPriorFixture(
  pack: AppPriorCatalogPackV1,
  options: {
    privateKey?: typeof keys.privateKey
    manifestOverrides?: Partial<CatalogManifestV1>
    payloadBytes?: Uint8Array
  } = {}
): {
  pack: AppPriorCatalogPackV1
  manifest: CatalogManifestV1
  manifestBytes: Uint8Array
  payloadBytes: Uint8Array
} {
  const payloadBytes = options.payloadBytes ?? serializeAppPriorCatalogPack(pack)
  const unsigned: CatalogManifestV1 = {
    contractVersion: 1,
    type: 'app-prior-catalog',
    packId: pack.packId,
    version: pack.version,
    schemaVersion: 1,
    createdAt: pack.createdAt,
    minSdkapi: CATALOG_CLIENT_SDKAPI,
    locales: ['zh-CN', 'en-US'],
    entryCount: pack.entries.length,
    payloadBytes: payloadBytes.byteLength,
    payloadSha256: createHash('sha256').update(payloadBytes).digest('hex'),
    signatureAlgorithm: 'rsa-sha256',
    keyId: 'release-v1',
    signature: 'AA==',
    ...options.manifestOverrides
  }
  const signature = sign(
    'RSA-SHA256',
    createCatalogManifestSigningPayload(unsigned),
    options.privateKey ?? keys.privateKey
  ).toString('base64')
  const manifest: CatalogManifestV1 = { ...unsigned, signature }
  return {
    pack,
    manifest,
    manifestBytes: encoder.encode(JSON.stringify(manifest)),
    payloadBytes
  }
}

async function expectCode(promise: Promise<unknown>, code: CatalogErrorCode): Promise<void> {
  try {
    await promise
    throw new Error(`Expected ${code}`)
  } catch (error) {
    expect(error).toBeInstanceOf(CatalogContractError)
    expect((error as CatalogContractError).code).toBe(code)
  }
}

function expectSyncCode(action: () => unknown, code: CatalogErrorCode): void {
  try {
    action()
    throw new Error(`Expected ${code}`)
  } catch (error) {
    expect(error).toBeInstanceOf(CatalogContractError)
    expect((error as CatalogContractError).code).toBe(code)
  }
}

function createMockTransport() {
  const handlers = new Map<string, TransportHandler>()
  const transport = {
    on: vi.fn((event: CatalogEvent, handler: TransportHandler) => {
      const key = event.toEventName()
      handlers.set(key, handler)
      return () => handlers.delete(key)
    }),
    broadcast: vi.fn()
  } as unknown as ITuffTransportMain

  const invoke = async <T = unknown>(
    event: CatalogEvent,
    payload: unknown = {},
    context: HandlerContext = {} as HandlerContext
  ): Promise<T> => {
    const handler = handlers.get(event.toEventName())
    if (!handler) throw new Error(`Missing handler for ${event.toEventName()}`)
    return (await handler(payload, context)) as T
  }

  return { transport, handlers, invoke }
}

async function applyCatalogMigrations(client: Client): Promise<void> {
  for (const file of [
    '0026_catalog_service.sql',
    '0046_voice_provider_entries.sql',
    '0061_app_prior_catalog_packs.sql'
  ]) {
    const sql = await readFile(join(migrationsFolder, file), 'utf8')
    for (const statement of sql.split('--> statement-breakpoint')) {
      if (statement.trim()) await client.execute(statement)
    }
  }
}

describe('App Prior Catalog Runtime (SQLite, CDN, Verifier, Scheduler, IPC, E2E)', () => {
  let directory: string
  let client: Client | undefined
  let db: LibSQLDatabase<typeof schema>
  let repository: SqliteCatalogRepository
  let now: number
  const modulesToDestroy: CatalogModule[] = []

  beforeEach(async () => {
    resetActiveAppPriorCatalogRegistry()
    directory = await mkdtemp(join(tmpdir(), 'tuff-app-prior-catalog-'))
    client = createClient({ url: `file:${join(directory, 'catalog.sqlite')}` })
    await client.execute('PRAGMA foreign_keys = ON')
    await applyCatalogMigrations(client)
    db = drizzle(client, { schema })
    now = 1_787_702_400_000
    repository = new SqliteCatalogRepository(db, { now: () => now })
  })

  afterEach(async () => {
    vi.useRealTimers()
    mockStorageState.ready = false
    mockStorageState.appSetting = {}
    for (const mod of modulesToDestroy.splice(0)) {
      mod.onDestroy(destroyContext)
    }
    resetActiveAppPriorCatalogRegistry()
    await dbWriteScheduler.drain()
    client?.close()
    client = undefined
    await rm(directory, { recursive: true, force: true })
  })

  function trackModule(mod: CatalogModule): CatalogModule {
    modulesToDestroy.push(mod)
    return mod
  }

  function createCdnNetworkForFixture(
    getFixture: () => {
      manifestBytes: Uint8Array
      payloadBytes: Uint8Array
      etag?: string | null
      notModifiedWhenEtag?: string | null
    }
  ) {
    const manifestRequests: Array<{ url: string; headers?: Record<string, string> }> = []
    const packRequests: Array<{ url: string; headers?: Record<string, string> }> = []
    const network: PublicCdnCatalogNetwork = {
      requestStream: vi.fn(async (options) => {
        if (options.url.endsWith('/latest.json')) {
          manifestRequests.push({ url: options.url, headers: options.headers })
          const fx = getFixture()
          const ifNoneMatch = options.headers?.['If-None-Match']
          if (fx.notModifiedWhenEtag && ifNoneMatch === fx.notModifiedWhenEtag) {
            return streamResponse(304, '', { etag: fx.notModifiedWhenEtag }, options.url)
          }
          return streamResponse(
            200,
            fx.manifestBytes,
            fx.etag ? { etag: fx.etag } : {},
            options.url
          )
        }
        packRequests.push({ url: options.url, headers: options.headers })
        const fx = getFixture()
        return streamResponse(200, fx.payloadBytes, {}, options.url)
      })
    }
    return { network, manifestRequests, packRequests }
  }

  describe('SQLite schema & full-journal migration parity (0061_app_prior_catalog_packs)', () => {
    it('registers 0061 with strict journal max timestamp and applies the full chain cleanly with FK cascade', async () => {
      const journal = JSON.parse(
        await readFile(join(migrationsFolder, 'meta', '_journal.json'), 'utf8')
      ) as { entries: Array<{ idx: number; when: number; tag: string; breakpoints: boolean }> }

      const entry61 = journal.entries.find((entry) => entry.tag === '0061_app_prior_catalog_packs')
      expect(entry61).toBeDefined()
      expect(entry61!.idx).toBe(61)
      expect(entry61!.breakpoints).toBe(true)
      const maxPriorWhen = Math.max(
        ...journal.entries.filter((entry) => entry.idx < 61).map((entry) => entry.when)
      )
      expect(entry61!.when).toBeGreaterThan(maxPriorWhen)

      const fullClient = createClient({ url: `file:${join(directory, 'full-chain.sqlite')}` })
      try {
        const fullDb = drizzle(fullClient, { schema })
        await migrate(fullDb, { migrationsFolder })
        await expect(migrate(fullDb, { migrationsFolder })).resolves.toBeUndefined()
        await fullClient.execute('PRAGMA foreign_keys = ON')

        const colInfo = await fullClient.execute(
          'SELECT name, type, "notnull", pk FROM pragma_table_info(\'catalog_app_prior_packs\')'
        )
        const actualCols = (
          colInfo.rows as unknown as Array<{
            name: string
            type: string
            notnull: number
            pk: number
          }>
        ).map((row) => ({
          name: String(row.name),
          type: String(row.type).toLowerCase(),
          notnull: Number(row.notnull),
          pk: Number(row.pk)
        }))
        const declared = Object.values(getTableColumns(appPriorCatalogPacks))
        const sqliteTypeMap: Record<string, string> = {
          SQLiteText: 'text',
          SQLiteInteger: 'integer'
        }
        expect(actualCols.map((c) => c.name)).toEqual(declared.map((c) => c.name))
        expect(actualCols.map((c) => c.type)).toEqual(
          declared.map((c) => sqliteTypeMap[String(c.columnType)])
        )
        expect(actualCols.filter((c) => c.notnull === 1).map((c) => c.name)).toEqual(
          declared.filter((c) => c.notNull).map((c) => c.name)
        )
        expect(actualCols.filter((c) => c.pk > 0).map((c) => c.name)).toEqual([
          'pack_type',
          'pack_id',
          'pack_version'
        ])

        const indexList = await fullClient.execute(
          "SELECT name FROM pragma_index_list('catalog_app_prior_packs') WHERE name = 'idx_catalog_app_prior_packs_version'"
        )
        expect(indexList.rows).toHaveLength(1)

        // Verify cascading FK deletion from catalog_packs -> catalog_app_prior_packs.
        const fullRepo = new SqliteCatalogRepository(fullDb, { now: () => now })
        const baseline = createBuiltinAppPriorCatalogPack()
        const snap = await fullRepo.initializeAppPriorBaseline(baseline)
        expect(snap.pack.entries.length).toBe(baseline.entries.length)
        expect(snap.pack.entries.length).toBeGreaterThanOrEqual(500)

        await fullClient.execute("DELETE FROM catalog_packs WHERE type = 'app-prior-catalog'")
        const remaining = await fullClient.execute(
          'SELECT COUNT(*) AS count FROM catalog_app_prior_packs'
        )
        expect(Number(remaining.rows[0]?.count)).toBe(0)
      } finally {
        fullClient.close()
      }
    })
  })

  describe('3-mirror failover, ETag 304 short-circuit, and strict verifier bounds', () => {
    it('fails over across 3 public mirrors (timeout/500 -> 404 -> 200) without credentials', async () => {
      const fixture = signAppPriorFixture(makePack(2))
      const requestedUrls: string[] = []
      const requestedHeaders: Array<Record<string, string> | undefined> = []

      const network: PublicCdnCatalogNetwork = {
        requestStream: vi.fn(async (options) => {
          requestedUrls.push(options.url)
          requestedHeaders.push(options.headers)
          if (options.url.startsWith(MIRRORS[0])) {
            throw new Error('ETIMEDOUT')
          }
          if (options.url.startsWith(MIRRORS[1])) {
            return streamResponse(404, 'Not Found', {}, options.url)
          }
          if (options.url.endsWith('/latest.json')) {
            return streamResponse(200, fixture.manifestBytes, { ETag: '"mirror3-v2"' }, options.url)
          }
          return streamResponse(200, fixture.payloadBytes, {}, options.url)
        })
      }

      const remote = new PublicCdnCatalogRemote({ network, mirrors: MIRRORS })
      const manifestResult = await remote.fetchLatestManifest()
      expect(manifestResult.status).toBe('updated')
      if (manifestResult.status !== 'updated') throw new Error('Expected updated manifest')
      expect(manifestResult.mirror).toBe(MIRRORS[2])
      expect(manifestResult.etag).toBe('"mirror3-v2"')

      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })
      const manifest = verifier.verifyManifest(manifestResult.bytes)
      const payloadBytes = await remote.fetchPack(manifest)
      const verified = verifier.verifyAppPriorCatalogPack(manifest, payloadBytes)

      expect(verified.pack.catalogVersion).toBe(2)
      expect(requestedUrls).toEqual([
        `${MIRRORS[0]}/latest.json`,
        `${MIRRORS[1]}/latest.json`,
        `${MIRRORS[2]}/latest.json`,
        `${MIRRORS[0]}/packs/${encodeURIComponent(manifest.version)}/${manifest.payloadSha256}.json`,
        `${MIRRORS[1]}/packs/${encodeURIComponent(manifest.version)}/${manifest.payloadSha256}.json`,
        `${MIRRORS[2]}/packs/${encodeURIComponent(manifest.version)}/${manifest.payloadSha256}.json`
      ])
      for (const headers of requestedHeaders) {
        expect(headers?.Authorization).toBeUndefined()
        expect(headers?.authorization).toBeUndefined()
        expect(headers?.Cookie).toBeUndefined()
      }
    })

    it('rejects tampered RSA signature, SHA-256 hash mismatch, and oversized (>512 KiB) payloads', async () => {
      const fixture = signAppPriorFixture(makePack(2))
      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })

      // 1. Tampered RSA signature (wrong key + altered field)
      const wrongKeyFixture = signAppPriorFixture(makePack(2), { privateKey: otherKeys.privateKey })
      expectSyncCode(
        () => verifier.verifyManifest(wrongKeyFixture.manifestBytes),
        CATALOG_ERROR_CODES.signatureInvalid
      )
      const alteredManifest = { ...fixture.manifest, version: '2026-12.99' }
      expectSyncCode(
        () => verifier.verifyManifest(encoder.encode(JSON.stringify(alteredManifest))),
        CATALOG_ERROR_CODES.signatureInvalid
      )

      // 2. SHA-256 hash mismatch (single-bit flip & truncated payload)
      const tamperedBytes = fixture.payloadBytes.slice()
      tamperedBytes[tamperedBytes.byteLength - 2] ^= 0x01
      expectSyncCode(
        () => verifier.verifyAppPriorCatalogPack(fixture.manifest, tamperedBytes),
        CATALOG_ERROR_CODES.hashMismatch
      )
      expectSyncCode(
        () =>
          verifier.verifyAppPriorCatalogPack(fixture.manifest, fixture.payloadBytes.slice(0, -1)),
        CATALOG_ERROR_CODES.hashMismatch
      )

      // 3. Oversized pack (> 512 KiB) rejected with CATALOG_PAYLOAD_TOO_LARGE in both verifier and CDN remote
      const oversizedBytes = new Uint8Array(APP_PRIOR_CATALOG_MAX_PACK_BYTES + 1)
      expectSyncCode(
        () => verifier.verifyAppPriorCatalogPack(fixture.manifest, oversizedBytes),
        CATALOG_ERROR_CODES.payloadTooLarge
      )

      const oversizedPackRemote = new PublicCdnCatalogRemote({
        mirrors: [MIRRORS[0]],
        network: {
          requestStream: vi.fn(async (options) =>
            streamResponse(200, oversizedBytes, {}, options.url)
          )
        }
      })
      await expectCode(
        oversizedPackRemote.fetchPack(fixture.manifest),
        CATALOG_ERROR_CODES.payloadTooLarge
      )

      // 4. Oversized manifest (> 16 KiB) rejected with CATALOG_MANIFEST_TOO_LARGE
      const oversizedManifestBytes = new Uint8Array(APP_PRIOR_CATALOG_MAX_MANIFEST_BYTES + 1)
      const oversizedManifestRemote = new PublicCdnCatalogRemote({
        mirrors: [MIRRORS[0]],
        network: {
          requestStream: vi.fn(async (options) =>
            streamResponse(200, oversizedManifestBytes, {}, options.url)
          )
        }
      })
      await expectCode(
        oversizedManifestRemote.fetchLatestManifest(),
        CATALOG_ERROR_CODES.manifestTooLarge
      )
    })

    it('persists ETag and short-circuits subsequent checks on 304 Not Modified without downloading', async () => {
      const v2 = signAppPriorFixture(makePack(2))
      let fixtureState = {
        manifestBytes: v2.manifestBytes,
        payloadBytes: v2.payloadBytes,
        etag: '"etag-v2-abc"',
        notModifiedWhenEtag: '"etag-v2-abc"'
      }
      const { network, manifestRequests, packRequests } = createCdnNetworkForFixture(
        () => fixtureState
      )
      const remote = new PublicCdnCatalogRemote({ network, mirrors: [MIRRORS[0]] })
      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })

      const service = new DefaultCatalogService({
        repository,
        remote: { fetchLatestManifest: vi.fn(), fetchPack: vi.fn() } as CatalogRemote,
        verifier,
        baseline: createBuiltinCatalogPack(),
        appPriorBaseline: makePack(1, { packId: 'builtin-app-prior-catalog-v1' }),
        appPriorRepository: repository,
        appPriorVerifier: verifier,
        appPriorRemote: remote,
        clock: () => now
      })

      await service.initialize()
      const firstCheck = await service.checkAppPriorUpdates()
      expect(firstCheck.status).toBe('update-available')
      if (firstCheck.status !== 'update-available') throw new Error('Expected update')

      const verified = await service.downloadAppPriorPack(firstCheck.manifest)
      const stored = await service.importAppPriorPack(verified, firstCheck.etag)
      await service.activateAppPriorPack(stored)
      expect(packRequests).toHaveLength(1)

      // Second check sends If-None-Match and receives 304 Not Modified.
      now += 60_000
      const secondCheck = await service.checkAppPriorUpdates()
      expect(secondCheck).toMatchObject({
        status: 'no-update',
        type: 'app-prior-catalog',
        notModified: true,
        etag: '"etag-v2-abc"'
      })
      expect(manifestRequests[1]?.headers?.['If-None-Match']).toBe('"etag-v2-abc"')
      expect(packRequests).toHaveLength(1)
      expect(service.getAppPriorStatus().lastCheckedAt).toBe(now)

      // Restarting service against the same SQLite DB restores persisted ETag and lastCheckedAt.
      const restarted = new DefaultCatalogService({
        repository,
        remote: { fetchLatestManifest: vi.fn(), fetchPack: vi.fn() } as CatalogRemote,
        verifier,
        baseline: createBuiltinCatalogPack(),
        appPriorBaseline: makePack(1, { packId: 'builtin-app-prior-catalog-v1' }),
        appPriorRepository: repository,
        appPriorVerifier: verifier,
        appPriorRemote: remote,
        clock: () => now
      })
      await restarted.initialize()
      expect(restarted.getAppPriorStatus().lastCheckedAt).toBe(now)
      now += 60_000
      const thirdCheck = await restarted.checkAppPriorUpdates()
      expect(thirdCheck).toMatchObject({
        status: 'no-update',
        type: 'app-prior-catalog',
        notModified: true
      })
      expect(manifestRequests[2]?.headers?.['If-None-Match']).toBe('"etag-v2-abc"')
    })
  })

  describe('anti-downgrade guard & SQLite-backed reconstruction', () => {
    it('enforces anti-downgrade in both directions (builtin v2 > remote v1, remote v2 > builtin v1)', async () => {
      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })

      // 1. Seed builtin v1, then import & activate remote v2.
      const builtinV1 = makePack(1, {
        packId: 'builtin-app-prior-catalog-v1',
        entries: [sampleEntry('app.dev.builtin_v1', 'Builtin V1 App')]
      })
      const remoteV2 = signAppPriorFixture(
        makePack(2, {
          packId: 'official.app-prior',
          entries: [sampleEntry('app.dev.remote_v2', 'Remote V2 App')]
        })
      )
      await repository.initializeAppPriorBaseline(builtinV1)
      const verifiedV2 = verifier.verifyAppPriorCatalogPack(
        remoteV2.manifest,
        remoteV2.payloadBytes
      )
      const storedV2 = await repository.importVerifiedAppPriorPack(verifiedV2, '"v2"')
      await repository.activateAppPriorPack(storedV2)

      // Re-initializing with builtin v1 MUST preserve remote v2 (remote v2 > builtin v1).
      const keptRemote = await repository.initializeAppPriorBaseline(builtinV1)
      expect(keptRemote.active.source).toBe('remote')
      expect(keptRemote.pack.catalogVersion).toBe(2)
      expect(keptRemote.registry.getEntryById('app.dev.remote_v2')).toBeDefined()

      // Attempting to activate an older remote v1 MUST fail with CATALOG_VERSION_CONFLICT.
      const remoteV1 = signAppPriorFixture(
        makePack(1, {
          packId: 'official.app-prior',
          entries: [sampleEntry('app.dev.remote_v1', 'Remote V1 App')]
        })
      )
      const verifiedV1 = verifier.verifyAppPriorCatalogPack(
        remoteV1.manifest,
        remoteV1.payloadBytes
      )
      const storedV1 = await repository.importVerifiedAppPriorPack(verifiedV1)
      await expectCode(
        repository.activateAppPriorPack(storedV1),
        CATALOG_ERROR_CODES.versionConflict
      )

      // 2. App upgrade ships builtin v3 (> cached remote v2) -> builtin v3 MUST supersede remote v2!
      const builtinV3 = makePack(3, {
        packId: 'builtin-app-prior-catalog-v3',
        entries: [sampleEntry('app.dev.builtin_v3', 'Builtin V3 App')]
      })
      const upgraded = await repository.initializeAppPriorBaseline(builtinV3)
      expect(upgraded.active.source).toBe('builtin')
      expect(upgraded.pack.catalogVersion).toBe(3)
      expect(upgraded.previous).toBeNull()
      expect(upgraded.registry.getEntryById('app.dev.builtin_v3')).toBeDefined()
      expect(upgraded.registry.getEntryById('app.dev.remote_v2')).toBeUndefined()
    })

    it('reconstructs active registry strictly from SQLite rows on activate and rollback', async () => {
      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })
      const builtinV1 = makePack(1, {
        packId: 'builtin-app-prior-catalog-v1',
        entries: [sampleEntry('app.dev.builtin_only', 'Builtin Only')]
      })
      await repository.initializeAppPriorBaseline(builtinV1)

      const remoteV2 = signAppPriorFixture(
        makePack(2, {
          entries: [sampleEntry('app.dev.remote_only', 'Remote Only')]
        })
      )
      const verifiedV2 = verifier.verifyAppPriorCatalogPack(
        remoteV2.manifest,
        remoteV2.payloadBytes
      )
      const storedV2 = await repository.importVerifiedAppPriorPack(verifiedV2, '"v2"')

      // Corrupt SQLite payload_json before activation to prove activation rebuilds from SQLite rather
      // than reusing any in-memory verified pack object.
      await client!.execute({
        sql: "UPDATE catalog_app_prior_packs SET payload_json = '{broken' WHERE pack_id = ? AND pack_version = ?",
        args: [storedV2.packId, storedV2.version]
      })
      await expectCode(
        repository.activateAppPriorPack(storedV2),
        CATALOG_ERROR_CODES.activePackInvalid
      )

      // Restore valid SQLite payload_json and verify activation + rollback to builtin cleanly.
      await client!.execute({
        sql: 'UPDATE catalog_app_prior_packs SET payload_json = ? WHERE pack_id = ? AND pack_version = ?',
        args: [new TextDecoder().decode(remoteV2.payloadBytes), storedV2.packId, storedV2.version]
      })
      const activated = await repository.activateAppPriorPack(storedV2)
      expect(activated.pack.catalogVersion).toBe(2)
      expect(activated.registry.getEntryById('app.dev.remote_only')).toBeDefined()

      // Even if previous pointer is cleared while remote is active, rollback falls back to stored builtin!
      await client!.execute(
        "UPDATE catalog_state SET previous_pack_id = NULL, previous_pack_version = NULL WHERE type = 'app-prior-catalog'"
      )
      const rolledBack = await repository.rollbackAppPriorPack('manual')
      expect(rolledBack.active.source).toBe('builtin')
      expect(rolledBack.pack.catalogVersion).toBe(1)
      expect(rolledBack.rollbackReason).toBe('manual')
      expect(rolledBack.registry.getEntryById('app.dev.builtin_only')).toBeDefined()
    })

    it('rolls back parent catalog_packs insert atomically when child catalog_app_prior_packs insert fails', async () => {
      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })
      const builtinV1 = makePack(1, { packId: 'builtin-app-prior-catalog-v1' })
      await repository.initializeAppPriorBaseline(builtinV1)

      await client!.execute(`
        CREATE TRIGGER fail_app_prior_insert
        BEFORE INSERT ON catalog_app_prior_packs
        WHEN NEW.pack_id = 'official.app-prior'
        BEGIN
          SELECT RAISE(ABORT, 'forced app prior insert failure');
        END
      `)

      const remoteV2 = signAppPriorFixture(makePack(2))
      const verifiedV2 = verifier.verifyAppPriorCatalogPack(
        remoteV2.manifest,
        remoteV2.payloadBytes
      )
      await expectCode(
        repository.importVerifiedAppPriorPack(verifiedV2),
        CATALOG_ERROR_CODES.importFailed
      )

      const orphanCount = await client!.execute(
        "SELECT COUNT(*) AS count FROM catalog_packs WHERE type = 'app-prior-catalog' AND pack_id = 'official.app-prior'"
      )
      expect(Number(orphanCount.rows[0]?.count)).toBe(0)
      expect((await repository.getAppPriorSnapshot())?.active.packId).toBe(
        'builtin-app-prior-catalog-v1'
      )
    })

    it('returns no-update when remote catalogVersion is older or equal to active', async () => {
      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })
      const builtinV2 = makePack(2, {
        packId: 'builtin-app-prior-catalog-v2',
        version: '2026-12.2'
      })
      const remoteOlder = signAppPriorFixture(
        makePack(1, { packId: 'official.app-prior', version: '2026-12.1' })
      )
      const remoteSameRevisionUnnumbered = signAppPriorFixture(
        makePack(2, { packId: 'official.app-prior', version: '2026-12' })
      )

      let activeRemoteFixture = {
        manifestBytes: remoteOlder.manifestBytes,
        payloadBytes: remoteOlder.payloadBytes,
        etag: '"older-v1"',
        notModifiedWhenEtag: null as string | null
      }
      const { network, packRequests } = createCdnNetworkForFixture(() => activeRemoteFixture)
      const appPriorRemote = new PublicCdnCatalogRemote({ network, mirrors: [MIRRORS[0]] })
      const { transport, invoke } = createMockTransport()

      const mod = trackModule(
        new CatalogModule({
          repository,
          appPriorRepository: repository,
          appPriorBaseline: builtinV2,
          appPriorRemote,
          verifier,
          appPriorVerifier: verifier,
          publishRegistry: vi.fn(),
          getTransport: () => transport,
          getAuthState: () => signedOutState,
          subscribeAuth: () => () => {},
          appPriorBackgroundDelayMs: -1,
          clock: () => now
        })
      )
      await mod.onInit(initContext)

      // 1. Older dotted version short-circuits at manifest check without downloading payload.
      const checkOlder = await invoke<CatalogAppPriorCheckResponse>(CatalogEvents.appPrior.check)
      expect(checkOlder).toMatchObject({ outcome: 'no-update', candidate: null, errorCode: null })
      expect(packRequests).toHaveLength(0)

      // 2. Unnumbered revision string with equal catalogVersion=2 stops cleanly before import/activate.
      activeRemoteFixture = {
        manifestBytes: remoteSameRevisionUnnumbered.manifestBytes,
        payloadBytes: remoteSameRevisionUnnumbered.payloadBytes,
        etag: '"equal-v2"',
        notModifiedWhenEtag: null
      }
      const syncEqual = await invoke<CatalogAppPriorSyncResponse>(CatalogEvents.appPrior.sync)
      expect(syncEqual).toMatchObject({ outcome: 'no-update', activated: null, errorCode: null })
      expect(mod.getService().getActiveAppPriorPack().packId).toBe('builtin-app-prior-catalog-v2')
    })
  })

  describe('CatalogModule hot-swap, IPC boundaries, auth isolation, and silent background updater', () => {
    it('seeds 507 built-in entries, hot-swaps active registry on sync/rollback without login, while voice-provider keeps CATALOG_AUTH_REQUIRED', async () => {
      const builtin = createBuiltinAppPriorCatalogPack()
      expect(builtin.entries.length).toBeGreaterThanOrEqual(500)

      const remotePackV2 = makePack(builtin.catalogVersion + 1, {
        entries: [
          ...builtin.entries.slice(0, 5),
          sampleEntry('app.dev.tuff_hotswap_ide', 'Tuff HotSwap IDE')
        ]
      })
      const fixtureV2 = signAppPriorFixture(remotePackV2)
      let currentFixture = {
        manifestBytes: fixtureV2.manifestBytes,
        payloadBytes: fixtureV2.payloadBytes,
        etag: '"hotswap-v2"',
        notModifiedWhenEtag: '"hotswap-v2"'
      }
      const { network } = createCdnNetworkForFixture(() => currentFixture)
      const appPriorRemote = new PublicCdnCatalogRemote({ network, mirrors: [MIRRORS[0]] })
      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })
      const { transport, invoke } = createMockTransport()

      const nexusRemote: CatalogRemote & VoiceProviderCatalogRemote = {
        fetchLatestManifest: vi.fn(),
        fetchPack: vi.fn(),
        fetchVoiceProviderPayloadKey: vi.fn()
      }
      const globalChanges: Array<{ nextVersion: number; source: string }> = []
      const unsubGlobal = subscribeAppPriorCatalogChanges((ev) => {
        globalChanges.push({ nextVersion: ev.nextMeta.catalogVersion, source: ev.source })
      })
      const moduleChanges: Array<{ version: number; source: string }> = []

      const mod = trackModule(
        new CatalogModule({
          repository,
          voiceRepository: repository,
          appPriorRepository: repository,
          remote: nexusRemote,
          voiceRemote: nexusRemote,
          appPriorRemote,
          verifier,
          voiceVerifier: verifier,
          appPriorVerifier: verifier,
          publishRegistry: vi.fn(),
          getTransport: () => transport,
          getAuthState: () => signedOutState,
          subscribeAuth: () => () => {},
          appPriorBackgroundDelayMs: -1,
          clock: () => now
        })
      )
      const unsubModule = mod.onAppPriorCatalogChanged((ev) => {
        moduleChanges.push({ version: ev.pack.catalogVersion, source: ev.source })
      })

      try {
        await mod.onInit(initContext)

        // Builtin 507-entry baseline is live immediately with zero startup network calls.
        expect(network.requestStream).not.toHaveBeenCalled()
        expect(getActiveAppPriorCatalogRegistry().entries.length).toBe(builtin.entries.length)
        expect(getActiveAppPriorCatalogRegistry().getEntryById('app.design.adobe_xd')).toBeDefined()

        const initialStatus = await invoke<CatalogAppPriorStatusResponse>(
          CatalogEvents.appPrior.status
        )
        expect(initialStatus.activeCatalogVersion).toBe(builtin.catalogVersion)
        expect(initialStatus.activeEntryCount).toBe(builtin.entries.length)
        expect(initialStatus.autoUpdateEnabled).toBe(true)
        expect(initialStatus.syncing).toBe(false)

        // While signed out: voice-provider MUST still enforce CATALOG_AUTH_REQUIRED!
        const voiceCheck = await invoke<CatalogVoiceProviderCheckResponse>(
          CatalogEvents.voiceProvider.checkUpdates
        )
        const voiceSync = await invoke<CatalogVoiceProviderSyncResponse>(
          CatalogEvents.voiceProvider.sync
        )
        expect(voiceCheck).toMatchObject({
          outcome: 'failed',
          errorCode: CATALOG_ERROR_CODES.authenticationRequired
        })
        expect(voiceSync).toMatchObject({
          outcome: 'failed',
          errorCode: CATALOG_ERROR_CODES.authenticationRequired
        })
        expect(nexusRemote.fetchLatestManifest).not.toHaveBeenCalled()

        // While signed out: app-prior-catalog check + sync work cleanly without auth!
        const checkResp = await invoke<CatalogAppPriorCheckResponse>(CatalogEvents.appPrior.check)
        expect(checkResp).toMatchObject({
          outcome: 'update-available',
          errorCode: null,
          candidate: {
            type: 'app-prior-catalog',
            packId: 'official.app-prior',
            version: remotePackV2.version
          }
        })
        expect(JSON.stringify(checkResp)).not.toContain(fixtureV2.manifest.signature)

        const syncResp = await invoke<CatalogAppPriorSyncResponse>(CatalogEvents.appPrior.sync)
        expect(syncResp).toMatchObject({
          outcome: 'activated',
          errorCode: null,
          activated: {
            type: 'app-prior-catalog',
            packId: 'official.app-prior',
            version: remotePackV2.version,
            source: 'remote',
            signatureStatus: 'verified'
          }
        })
        expect(JSON.stringify(syncResp)).not.toContain(fixtureV2.manifest.signature)

        // Active registry hot-swapped atomically without restart!
        expect(getActiveAppPriorCatalogRegistry().meta.catalogVersion).toBe(
          remotePackV2.catalogVersion
        )
        expect(
          getActiveAppPriorCatalogRegistry().getEntryById('app.dev.tuff_hotswap_ide')
        ).toBeDefined()
        expect(moduleChanges.at(-1)).toEqual({
          version: remotePackV2.catalogVersion,
          source: 'remote'
        })
        expect(globalChanges.at(-1)).toEqual({
          nextVersion: remotePackV2.catalogVersion,
          source: 'remote'
        })

        // Subsequent check hits 304 Not Modified!
        const check304 = await invoke<CatalogAppPriorCheckResponse>(CatalogEvents.appPrior.check)
        expect(check304).toMatchObject({
          outcome: 'not-modified',
          candidate: null,
          errorCode: null
        })

        // Rollback restores built-in baseline and hot-swaps registry immediately!
        const rollbackResp = await invoke<CatalogAppPriorRollbackResponse>(
          CatalogEvents.appPrior.rollback,
          { reason: 'manual' }
        )
        expect(rollbackResp).toMatchObject({
          outcome: 'rolled-back',
          errorCode: null
        })
        expect(getActiveAppPriorCatalogRegistry().meta.catalogVersion).toBe(builtin.catalogVersion)
        expect(getActiveAppPriorCatalogRegistry().entries.length).toBe(builtin.entries.length)
        expect(
          getActiveAppPriorCatalogRegistry().getEntryById('app.dev.tuff_hotswap_ide')
        ).toBeUndefined()

        // Plugin callers are blocked fail-closed on all 4 app-prior IPC endpoints!
        const pluginContext = { plugin: { name: 'untrusted-plugin' } } as unknown as HandlerContext
        for (const event of [
          CatalogEvents.appPrior.status,
          CatalogEvents.appPrior.check,
          CatalogEvents.appPrior.sync,
          CatalogEvents.appPrior.rollback
        ]) {
          await expect(invoke(event, {}, pluginContext)).rejects.toMatchObject({
            code: CATALOG_ERROR_CODES.typeUnsupported
          })
        }
      } finally {
        unsubGlobal()
        unsubModule()
      }
    })

    it('runs silent background updater after 60s default delay respecting autoUpdateEnabled, 24h cooldown, error swallowing, and onDestroy cleanup', async () => {
      const waitMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

      const builtinV1 = makePack(1, {
        packId: 'builtin-app-prior-catalog-v1',
        entries: [sampleEntry('app.dev.bg_builtin', 'BG Builtin')]
      })
      const remoteV2 = signAppPriorFixture(
        makePack(2, {
          entries: [sampleEntry('app.dev.bg_remote_v2', 'BG Remote V2')]
        })
      )
      const { network } = createCdnNetworkForFixture(() => ({
        manifestBytes: remoteV2.manifestBytes,
        payloadBytes: remoteV2.payloadBytes,
        etag: '"bg-v2"',
        notModifiedWhenEtag: '"bg-v2"'
      }))
      const appPriorRemote = new PublicCdnCatalogRemote({ network, mirrors: [MIRRORS[0]] })
      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })

      // Case 0: Default delay schedules a 60_000ms timer and is cancelled cleanly onDestroy.
      const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout')
      const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')
      const modDefaultDelay = trackModule(
        new CatalogModule({
          repository,
          appPriorRepository: repository,
          appPriorBaseline: builtinV1,
          appPriorRemote,
          verifier,
          appPriorVerifier: verifier,
          publishRegistry: vi.fn(),
          getAuthState: () => signedOutState,
          subscribeAuth: () => () => {},
          clock: () => now
        })
      )
      await modDefaultDelay.onInit(initContext)
      expect(network.requestStream).not.toHaveBeenCalled()
      expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 60_000)
      modDefaultDelay.onDestroy(destroyContext)
      expect(clearTimeoutSpy).toHaveBeenCalled()
      setTimeoutSpy.mockRestore()
      clearTimeoutSpy.mockRestore()

      // Case 1: Configured delay fires silently without login and hot-swaps active registry.
      const swapDone = Promise.withResolvers<void>()
      const mod = trackModule(
        new CatalogModule({
          repository,
          appPriorRepository: repository,
          appPriorBaseline: builtinV1,
          appPriorRemote,
          verifier,
          appPriorVerifier: verifier,
          publishRegistry: vi.fn(),
          getAuthState: () => signedOutState,
          subscribeAuth: () => () => {},
          appPriorBackgroundDelayMs: 25,
          onAppPriorCatalogChanged: (ev) => {
            if (ev.pack.catalogVersion === 2) swapDone.resolve()
          },
          clock: () => now
        })
      )
      await mod.onInit(initContext)
      expect(network.requestStream).not.toHaveBeenCalled()

      await swapDone.promise
      expect(network.requestStream).toHaveBeenCalled()
      expect(getActiveAppPriorCatalogRegistry().meta.catalogVersion).toBe(2)
      expect(getActiveAppPriorCatalogRegistry().getEntryById('app.dev.bg_remote_v2')).toBeDefined()
      mod.onDestroy(destroyContext)

      // Case 2: 24h cooldown skips background check when restarted within 24h of lastCheckedAt.
      vi.mocked(network.requestStream).mockClear()
      now += 60 * 60 * 1000 // +1h (< 24h cooldown)
      const modCooldown = trackModule(
        new CatalogModule({
          repository,
          appPriorRepository: repository,
          appPriorBaseline: builtinV1,
          appPriorRemote,
          verifier,
          appPriorVerifier: verifier,
          publishRegistry: vi.fn(),
          getAuthState: () => signedOutState,
          subscribeAuth: () => () => {},
          appPriorBackgroundDelayMs: 15,
          clock: () => now
        })
      )
      await modCooldown.onInit(initContext)
      await waitMs(45)
      expect(network.requestStream).not.toHaveBeenCalled()
      modCooldown.onDestroy(destroyContext)

      // Case 3: autoUpdateEnabled = false skips background check even after 24h.
      now += 25 * 60 * 60 * 1000 // +25h (> 24h cooldown)
      const modDisabled = trackModule(
        new CatalogModule({
          repository,
          appPriorRepository: repository,
          appPriorBaseline: builtinV1,
          appPriorRemote,
          verifier,
          appPriorVerifier: verifier,
          publishRegistry: vi.fn(),
          getAuthState: () => signedOutState,
          subscribeAuth: () => () => {},
          appPriorBackgroundDelayMs: 15,
          isAppPriorAutoUpdateEnabled: () => false,
          clock: () => now
        })
      )
      await modDisabled.onInit(initContext)
      await waitMs(45)
      expect(network.requestStream).not.toHaveBeenCalled()
      modDisabled.onDestroy(destroyContext)

      // Case 4: onDestroy cancels pending timer before it fires.
      const modCancelled = trackModule(
        new CatalogModule({
          repository,
          appPriorRepository: repository,
          appPriorBaseline: builtinV1,
          appPriorRemote,
          verifier,
          appPriorVerifier: verifier,
          publishRegistry: vi.fn(),
          getAuthState: () => signedOutState,
          subscribeAuth: () => () => {},
          appPriorBackgroundDelayMs: 25,
          clock: () => now
        })
      )
      await modCancelled.onInit(initContext)
      modCancelled.onDestroy(destroyContext)
      await waitMs(55)
      expect(network.requestStream).not.toHaveBeenCalled()

      // Case 5: Network failure during background check is swallowed cleanly and keeps active pack intact.
      const failAttempted = Promise.withResolvers<void>()
      const failingRemote = new PublicCdnCatalogRemote({
        mirrors: [MIRRORS[0]],
        network: {
          requestStream: vi.fn(async () => {
            failAttempted.resolve()
            throw new Error('ECONNREFUSED')
          })
        }
      })
      const modFailing = trackModule(
        new CatalogModule({
          repository,
          appPriorRepository: repository,
          appPriorBaseline: builtinV1,
          appPriorRemote: failingRemote,
          verifier,
          appPriorVerifier: verifier,
          publishRegistry: vi.fn(),
          getAuthState: () => signedOutState,
          subscribeAuth: () => () => {},
          appPriorBackgroundDelayMs: 15,
          clock: () => now
        })
      )
      await modFailing.onInit(initContext)
      await failAttempted.promise
      await waitMs(30)
      expect(getActiveAppPriorCatalogRegistry().meta.catalogVersion).toBe(2)
      expect(modFailing.getService().getAppPriorStatus().lastErrorCode).toBe(
        CATALOG_ERROR_CODES.remoteUnavailable
      )
    })
  })

  describe('end-to-end build-and-sign.mjs + validate-catalog.mjs smoke', () => {
    it('builds and RSA-signs a pack from fixture shards and verifies it cleanly with PinnedCatalogVerifier', async () => {
      const fixtureRepo = join(directory, 'catalog-repo')
      const shardsDir = join(fixtureRepo, 'shards')
      await mkdir(shardsDir, { recursive: true })

      const shardEntries: AppPriorCatalogEntry[] = [
        sampleEntry('app.dev.jetbrains_idea', 'IntelliJ IDEA', {
          aliases: { common: ['idea', 'jetbrains'] }
        }),
        sampleEntry('app.dev.jetbrains_webstorm', 'WebStorm', {
          aliases: { common: ['webstorm', 'jetbrains'] }
        })
      ]
      await writeFile(
        join(shardsDir, 'dev-smoke.json'),
        JSON.stringify({ entries: shardEntries }, null, 2),
        'utf8'
      )

      // 1. validate-catalog.mjs accepts underscore IDs & shared aliases.common (e.g., "jetbrains").
      const validation = await execFileAsync(process.execPath, [validateCatalogScript], {
        env: { ...process.env, TUFF_CATALOG_ROOT: fixtureRepo }
      })
      expect(validation.stdout).toContain('validated 1 shards and 2 entries')

      // 2. build-and-sign.mjs produces dist/v1/latest.json + packs/<version>/<sha256>.json.
      const build = await execFileAsync(process.execPath, [buildAndSignScript], {
        env: {
          ...process.env,
          TUFF_CATALOG_ROOT: fixtureRepo,
          CATALOG_VERSION: '2026-12.9',
          CATALOG_VERSION_NUMBER: '9',
          CATALOG_REVISION: '2026-12',
          CATALOG_REVIEWED_AT: '2026-12-19',
          CATALOG_NEXT_REVIEW_DUE_AT: '2027-01-18',
          TUFF_CATALOG_SIGNING_PRIVATE_KEY: primaryPrivatePem
        }
      })
      expect(build.stdout).toContain('built 2026-12.9 ')

      const distV1 = join(fixtureRepo, 'dist', 'v1')
      const manifestBytes = await readFile(join(distV1, 'latest.json'))
      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })
      const manifest = verifier.verifyManifest(manifestBytes)
      expect(manifest.version).toBe('2026-12.9')
      expect(manifest.entryCount).toBe(2)

      const packBytes = await readFile(
        join(distV1, 'packs', manifest.version, `${manifest.payloadSha256}.json`)
      )
      const verified = verifier.verifyAppPriorCatalogPack(manifest, packBytes)
      expect(verified.pack.catalogVersion).toBe(9)
      expect(verified.pack.entries.map((e) => e.id)).toEqual([
        'app.dev.jetbrains_idea',
        'app.dev.jetbrains_webstorm'
      ])

      // Verify the signed artifact imports & activates cleanly in SQLite!
      await repository.initializeAppPriorBaseline(
        makePack(1, { packId: 'builtin-app-prior-catalog-v1' })
      )
      const stored = await repository.importVerifiedAppPriorPack(verified, '"e2e-signed-v9"')
      const activated = await repository.activateAppPriorPack(stored)
      expect(activated.pack.catalogVersion).toBe(9)
      expect(activated.registry.getEntryById('app.dev.jetbrains_idea')).toBeDefined()

      // 3. validate-catalog.mjs rejects a disallowed bare generic commonNeedle (e.g. "warp").
      await writeFile(
        join(shardsDir, 'bad-needle.json'),
        JSON.stringify(
          {
            entries: [
              sampleEntry('app.dev.bad_terminal', 'Bad Terminal', {
                identifiers: {
                  darwin: { bundleIds: ['com.tuff.bad'] },
                  commonNeedles: ['warp']
                }
              })
            ]
          },
          null,
          2
        ),
        'utf8'
      )
      await expect(
        execFileAsync(process.execPath, [validateCatalogScript], {
          env: { ...process.env, TUFF_CATALOG_ROOT: fixtureRepo }
        })
      ).rejects.toThrow(/disallowed bare generic commonNeedle/)

      // 4. JSON Schema has valid structure: weights/contextTags/status/replacedBy under entry.properties
      //    and id regex permits underscores.
      const schemaJson = JSON.parse(
        await readFile(
          resolve(
            repoRoot,
            'tooling/tuff-app-catalog-repo/schema/app-prior-catalog.v1.schema.json'
          ),
          'utf8'
        )
      ) as {
        $defs: {
          entry: {
            properties: Record<string, { pattern?: string; properties?: Record<string, unknown> }>
          }
        }
      }
      const entryProps = schemaJson.$defs.entry.properties
      expect(entryProps.weights).toBeDefined()
      expect(entryProps.contextTags).toBeDefined()
      expect(entryProps.status).toBeDefined()
      expect(entryProps.replacedBy).toBeDefined()
      expect(entryProps.aliases.properties?.weights).toBeUndefined()
      expect(new RegExp(entryProps.id.pattern!).test('app.dev.jetbrains_idea')).toBe(true)
    })

    it('exports all 507 real curated entries via export-from-core.mjs -> validate -> build-and-sign -> PinnedCatalogVerifier E2E', async () => {
      const exportRepo = join(directory, 'export-507-e2e')
      await mkdir(exportRepo, { recursive: true })

      const { stdout } = await execFileAsync(
        process.execPath,
        [exportFromCoreScript, '--out', exportRepo, '--sign'],
        {
          env: {
            ...process.env,
            CATALOG_VERSION_NUMBER: '2',
            CATALOG_VERSION: '2026-12.2',
            TUFF_CATALOG_SIGNING_PRIVATE_KEY: primaryPrivatePem
          }
        }
      )

      expect(stdout).toContain('exported 8 shards (507 entries)')
      expect(stdout).toContain('validated 8 shards and 507 entries')
      expect(stdout).toContain('built 2026-12.2 ')

      // Verify exported metadata and category vocabulary artifacts.
      const metaJson = JSON.parse(
        await readFile(join(exportRepo, 'catalog-meta.json'), 'utf8')
      ) as {
        schemaVersion: number
        catalogVersion: number
        revision: string
        lastReviewedAt: string
        reviewCycleDays: number
        nextReviewDueAt: string
      }
      expect(metaJson.schemaVersion).toBe(1)
      expect(metaJson.catalogVersion).toBe(1)
      expect(metaJson.reviewCycleDays).toBe(30)

      const vocabJson = JSON.parse(
        await readFile(join(exportRepo, 'vocabulary', 'categories.json'), 'utf8')
      ) as {
        schemaVersion: number
        locales: string[]
        categories: Record<string, string[]>
      }
      expect(vocabJson.schemaVersion).toBe(1)
      expect(vocabJson.locales).toEqual(['en', 'zh', 'ja', 'ko'])
      expect(Object.keys(vocabJson.categories).length).toBeGreaterThanOrEqual(30)

      // Verify signed manifest & 507-entry pack through PinnedCatalogVerifier + SQLite activation.
      const distV1 = join(exportRepo, 'dist', 'v1')
      const manifestBytes = await readFile(join(distV1, 'latest.json'))
      expect(manifestBytes.byteLength).toBeLessThanOrEqual(APP_PRIOR_CATALOG_MAX_MANIFEST_BYTES)

      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })
      const manifest = verifier.verifyManifest(manifestBytes)
      expect(manifest.type).toBe('app-prior-catalog')
      expect(manifest.version).toBe('2026-12.2')
      expect(manifest.entryCount).toBe(507)
      expect(manifest.payloadBytes).toBeLessThanOrEqual(APP_PRIOR_CATALOG_MAX_PACK_BYTES)

      const packBytes = await readFile(
        join(distV1, 'packs', manifest.version, `${manifest.payloadSha256}.json`)
      )
      const verified = verifier.verifyAppPriorCatalogPack(manifest, packBytes)
      expect(verified.pack.catalogVersion).toBe(2)
      expect(verified.pack.entries).toHaveLength(507)

      await repository.initializeAppPriorBaseline(createBuiltinAppPriorCatalogPack())
      const stored = await repository.importVerifiedAppPriorPack(verified, '"e2e-507-v2"')
      const activated = await repository.activateAppPriorPack(stored)
      expect(activated.pack.catalogVersion).toBe(2)
      expect(activated.pack.entries).toHaveLength(507)
      expect(activated.registry.getEntryById('app.im.wechat')).toBeDefined()
      expect(activated.registry.getEntryById('app.dev.vscode')).toBeDefined()
    })

    it('reads appSetting.search.ranking.catalogAutoUpdate to gate silent background checks', async () => {
      const waitMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
      const baseline = makePack(1, { packId: 'builtin-app-prior-catalog-v1' })
      const v2 = makePack(2, { version: '2026-12.2' })
      const signedV2 = signAppPriorFixture(v2)
      const fetchManifest = vi.fn(async () => ({
        status: 'updated' as const,
        bytes: signedV2.manifestBytes,
        etag: '"v2-auto"',
        mirror: MIRRORS[0]!
      }))
      const fetchPack = vi.fn(async () => signedV2.payloadBytes)

      mockStorageState.ready = true
      mockStorageState.appSetting = {
        search: {
          ranking: {
            priorEnabled: true,
            region: 'auto',
            personas: [],
            catalogAutoUpdate: false
          }
        }
      }

      const harnessDisabled = createMockTransport()
      const verifier = new PinnedCatalogVerifier({ publicKeyPem: primaryPublicPem })
      const modDisabled = trackModule(
        new CatalogModule({
          repository,
          verifier,
          appPriorBaseline: baseline,
          appPriorRepository: repository,
          appPriorVerifier: verifier,
          appPriorRemote: { fetchLatestManifest: fetchManifest, fetchPack },
          appPriorBackgroundDelayMs: 25,
          appPriorBackgroundCooldownMs: 24 * 60 * 60 * 1000,
          clock: () => 5_000_000,
          getTransport: () => harnessDisabled.transport,
          subscribeAuth: () => () => {},
          getAuthState: () => signedOutState
        })
      )
      await modDisabled.onInit(initContext)

      const statusDisabled = (await harnessDisabled.invoke(
        CatalogEvents.appPrior.status
      )) as CatalogAppPriorStatusResponse
      expect(statusDisabled.autoUpdateEnabled).toBe(false)

      // Wait past the 25ms background check window: disabled setting suppresses network check.
      await waitMs(70)
      expect(fetchManifest).not.toHaveBeenCalled()

      // Flipping appSetting.search.ranking.catalogAutoUpdate to true reflects immediately in status
      // and allows the silent background updater on next cycle to fetch and activate v2.
      mockStorageState.appSetting = {
        search: {
          ranking: {
            priorEnabled: true,
            region: 'auto',
            personas: [],
            catalogAutoUpdate: true
          }
        }
      }
      const statusEnabled = (await harnessDisabled.invoke(
        CatalogEvents.appPrior.status
      )) as CatalogAppPriorStatusResponse
      expect(statusEnabled.autoUpdateEnabled).toBe(true)

      const harnessEnabled = createMockTransport()
      const modEnabled = trackModule(
        new CatalogModule({
          repository,
          verifier,
          appPriorBaseline: baseline,
          appPriorRepository: repository,
          appPriorVerifier: verifier,
          appPriorRemote: { fetchLatestManifest: fetchManifest, fetchPack },
          appPriorBackgroundDelayMs: 25,
          appPriorBackgroundCooldownMs: 24 * 60 * 60 * 1000,
          clock: () => 5_000_000,
          getTransport: () => harnessEnabled.transport,
          subscribeAuth: () => () => {},
          getAuthState: () => signedOutState
        })
      )
      await modEnabled.onInit(initContext)
      await waitMs(120)
      expect(fetchManifest).toHaveBeenCalledTimes(1)
      expect(modEnabled.getService().getActiveAppPriorPack().catalogVersion).toBe(2)
    })
  })
})
