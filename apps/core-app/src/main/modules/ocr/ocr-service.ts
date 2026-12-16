import type {
  IntelligenceInvokeResult,
  IntelligenceVisionOcrPayload,
  IntelligenceVisionOcrResult
} from '@talex-touch/tuff-intelligence'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import type * as schema from '../../db/schema'
import type { IClipboardItem } from '../clipboard'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { pollingService } from '@talex-touch/utils/common/utils/polling'
import { resolveLocalFilePath, toTfileUrl } from '@talex-touch/utils/network'
import { getTuffTransportMain } from '@talex-touch/utils/transport/main'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import { and, desc, eq, gt, inArray, isNull, lte, lt, or, sql } from 'drizzle-orm'
import type { ScheduleOptions } from '../../db/db-write-scheduler'
import { dbWriteScheduler } from '../../db/db-write-scheduler'
import { scheduleAuxWrite } from '../../db/db-write'
import {
  clipboardHistory,
  clipboardHistoryMeta,
  config,
  ocrJobs,
  ocrResults
} from '../../db/schema'
import { getLocale, t } from '../../utils/i18n-helper'
import {
  INTERNAL_SYSTEM_OCR_PROVIDER_ID,
  ensureIntelligenceConfigLoaded,
  getCapabilityOptions,
  getCapabilityPrompt
} from '../ai/intelligence-config'
import * as intelligenceSdk from '../ai/intelligence-sdk'
import { tuffIntelligence } from '../ai/intelligence-sdk'
import { readUsageLimitInfo, USAGE_LIMIT_REACHED_CODE } from '../ai/usage-ledger/usage-limits'
import { windowManager } from '../box-tool/core-box/window'
import { detectClipboardTags, getClipboardTagSearchTerms } from '../clipboard-tagging'
import { databaseModule } from '../database'
import { notificationModule } from '../notification'
import { getPermissionModule } from '../permission'
import { idleBudgetCoordinator, isStatePausedFor } from '../../service/idle-budget-coordinator'
import { tempFileService } from '../../service/temp-file.service'
import {
  computeOcrConfigPersistSignature,
  getOcrConfigWriteLabel,
  resolveOcrConfigPersistOptions,
  shouldSkipOcrConfigPersist,
  type OcrConfigPersistOptions
} from './ocr-config-policy'
import { WARM_RUST_OCR_HELPER_SLOTS, type OcrRecognitionQuality } from './ocr-runtime'

export interface ClipboardOcrPayload {
  clipboardId: number
  item: IClipboardItem
  formats: string[]
  languageHint?: string
  /** Priority > 0 marks interactive/user-initiated OCR, bypassing background 10s/5s pacing. */
  priority?: number
  quality?: OcrRecognitionQuality
}

interface AgentJobPayload {
  jobId: number
  clipboardId: number | null
  payloadHash: string | null
  source: {
    type: 'data-url' | 'file' | 'clipboard'
    dataUrl?: string
    filePath?: string
    tfileUrl?: string
    managedTempFile?: boolean
  }
  options: {
    language?: string
    tesseditPagesegMode?: number
    config?: Record<string, string | number | boolean>
    prompt?: string
    quality?: OcrRecognitionQuality
  }
}

const PROCESS_INTERVAL_SECONDS = 5
const MAX_ATTEMPTS = 3
const coreBoxClipboardMetaUpdatedEvent = defineRawEvent<
  {
    clipboardId: number
    patch: Record<string, unknown>
  },
  void
>('core-box:clipboard-meta-updated')

function resolveClipboardOcrLanguageHint(languageHint: string | undefined): string | undefined {
  if (!languageHint) return undefined
  if (/^zh(?:[-_]|$)/i.test(languageHint)) return 'zh-Hans'
  if (/^en(?:[-_]|$)/i.test(languageHint)) return 'en-US'
  return undefined
}
const ocrDashboardEvent = defineRawEvent<
  { limit?: number },
  {
    ok: boolean
    snapshot?: unknown
    error?: string
  }
>('ocr:dashboard')
const WORKER_CONCURRENCY = 1
const INTERACTIVE_WORKER_CONCURRENCY = WARM_RUST_OCR_HELPER_SLOTS
const INTERACTIVE_OCR_PRIORITY = 10
const OCR_MIN_START_INTERVAL_MS = 10_000
const OCR_COMPLETION_COOLDOWN_MS = 5_000
const OCR_TEMP_NAMESPACE = 'ocr-queue'
const OCR_TEMP_RETENTION_MS = 24 * 60 * 60 * 1000
// Spill data URLs larger than 4 KiB into managed temp files so SQLite `ocr_jobs.meta` never
// embeds multi-MB base64 strings while tiny fixtures remain inline when temp storage is unavailable.
const INLINE_DATA_URL_SPILL_THRESHOLD_BYTES = 4096
// Cold macOS Vision warmup under startup contention routinely approaches 30s; give the
// background clipboard queue a 45s ceiling so warmup finishes once instead of killing at 30s.
const OCR_BACKGROUND_INVOKE_TIMEOUT_MS = 45_000

const MAX_OCR_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_OCR_RESULT_RAW_CHARS = 2000
const MAX_OCR_META_TEXT_CHARS = 8000
const MAX_OCR_BLOCKS = 120
const MAX_OCR_TEXT_CHARS = 200_000
const MAX_EMBEDDING_INPUT_CHARS = 8000
/** Stable usage-ledger callers (audit rebuild design §1.4). */
const OCR_CLIPBOARD_CALLER = 'core.ocr.clipboard'
const OCR_EMBEDDING_CALLER = 'core.ocr.embedding'
const OCR_FAILURE_THRESHOLD = 5
const OCR_FAILURE_WINDOW_MS = 10 * 60 * 1000
const OCR_QUEUE_DISABLE_BASE_MS = 30 * 60 * 1000
const OCR_QUEUE_DISABLE_MAX_MS = 12 * 60 * 60 * 1000
const OCR_QUEUE_DISABLE_ESCALATE_WINDOW_MS = 24 * 60 * 60 * 1000

// 重试延迟配置(秒)
const RETRY_DELAYS: Record<string, number> = {
  'No enabled providers available': 3600, // 1小时
  'Provider factory missing': 1800, // 30分钟
  'Native OCR module unavailable': 3600, // 1小时
  'OCR provider network failure': 300, // 5分钟
  'OCR process timed out': 30,
  'OCR process exited': 30,
  default: 120 // 默认2分钟
}
const getRetryDelaySeconds = (lastError: string | null | undefined): number => {
  if (!lastError) return RETRY_DELAYS.default
  const delay = RETRY_DELAYS[lastError]
  return typeof delay === 'number' ? delay : RETRY_DELAYS.default
}

const MAX_ATTEMPTS_REASON_PREFIX = 'Max attempts reached: '

// The failures this service names itself, as the pause notice words them. The names stay as they
// are because the retry delays and the stored jobs key on them.
const QUEUE_PAUSE_REASON_KEYS: Record<string, string> = {
  'No enabled providers available': 'noProvider',
  'Provider factory missing': 'providerNotLoaded',
  'Native OCR module unavailable': 'systemOcrUnavailable',
  'OCR provider network failure': 'serviceUnreachable',
  'Missing job metadata': 'jobDataInvalid',
  'Invalid job metadata JSON': 'jobDataInvalid'
}

/**
 * Why the queue paused, in the interface language. A provider's or the system's own error text is
 * shown as it is, less a closing full stop - the notice puts its own after the reason.
 */
function describeQueuePauseReason(reason: string): string {
  const failure = reason.startsWith(MAX_ATTEMPTS_REASON_PREFIX)
    ? reason.slice(MAX_ATTEMPTS_REASON_PREFIX.length)
    : reason
  const key = QUEUE_PAUSE_REASON_KEYS[failure]
  return key
    ? t(`notifications.ocr.queuePausedReasons.${key}`)
    : reason.trim().replace(/[.。]$/, '')
}

function dataUrlToHash(dataUrl: string): string {
  return createHash('sha256').update(dataUrl).digest('hex')
}

function fileHashKey(filePath: string): string {
  return createHash('sha256').update(filePath).digest('hex')
}

function isDataUrl(value: string): boolean {
  return /^data:[^,]+,/.test(value)
}

function decodeDataUrlToBuffer(dataUrl: string): { buffer: Buffer; ext: string } | null {
  const match = /^data:([^;,]+)?(?:;charset=[^;,]+)?(;base64)?,(.*)$/s.exec(dataUrl)
  if (!match) return null
  const mime = (match[1] ?? 'image/png').toLowerCase()
  const isBase64 = Boolean(match[2])
  const rawPayload = match[3] ?? ''
  const extByMime: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/bmp': 'bmp',
    'image/gif': 'gif',
    'image/tiff': 'tiff',
    'image/heic': 'heic'
  }
  const ext = extByMime[mime] ?? 'png'
  try {
    const buffer = isBase64
      ? Buffer.from(rawPayload, 'base64')
      : Buffer.from(decodeURIComponent(rawPayload), 'utf8')
    return buffer.byteLength > 0 ? { buffer, ext } : null
  } catch {
    return null
  }
}

function estimateDataUrlBytes(dataUrl: string): number {
  const prefixIndex = dataUrl.indexOf(',')
  if (prefixIndex === -1) {
    return Buffer.byteLength(dataUrl)
  }
  const prefix = dataUrl.slice(0, prefixIndex)
  const payload = dataUrl.slice(prefixIndex + 1)
  if (prefix.includes(';base64')) {
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
    return Math.max(0, Math.floor((payload.length * 3) / 4) - padding)
  }
  return Buffer.byteLength(payload)
}

function safeJsonStringify(value: unknown, maxChars: number): string {
  try {
    const seen = new WeakSet<object>()
    const raw = JSON.stringify(value, (_key, val) => {
      if (typeof val === 'object' && val !== null) {
        if (seen.has(val)) {
          return '[Circular]'
        }
        seen.add(val)
      }
      return val
    })
    if (typeof raw !== 'string') {
      return ''
    }
    return raw.length > maxChars ? `${raw.slice(0, Math.max(0, maxChars - 3))}...` : raw
  } catch {
    const fallback = String(value)
    return fallback.length > maxChars
      ? `${fallback.slice(0, Math.max(0, maxChars - 3))}...`
      : fallback
  }
}

class OcrService {
  private initialized = false
  private db: LibSQLDatabase<typeof schema> | null = null
  private pollTaskId = 'ocr-service:dispatcher'
  private processing = false
  private activeJobs = new Map<number, Promise<void>>()
  private pendingEmbeddings = new Set<Promise<void>>()
  private tempNamespaceRegistered = false
  private nextDispatchAt = 0
  private queueDisabledUntil: number | null = null
  private queueDisableReason: string | null = null
  private queueDisableStrike = 0
  private lastQueueDisabledAt: number | null = null
  private consecutiveFailureCount = 0
  private recentFailureTimestamps: number[] = []
  private configLastPersistAt = new Map<string, number>()
  private configLastPersistSignature = new Map<string, string>()
  private clipboardMetaListener:
    | ((clipboardId: number, patch: Record<string, unknown>) => void)
    | null = null

  private channelRegistered = false
  private transportChannel: unknown = null
  private idleBudgetUnsubscribe: (() => void) | null = null
  private staleRecoveryScheduled = false

  private async recoverStaleProcessingJobs(): Promise<void> {
    if (!this.db) return
    const now = new Date()
    await this.withDbWrite(
      'ocr.jobs.recover-stale',
      async (db) => {
        await db
          .update(ocrJobs)
          .set({
            status: 'failed',
            lastError: 'Interrupted while processing in previous session',
            nextRetryAt: null,
            finishedAt: now
          })
          .where(and(eq(ocrJobs.status, 'processing'), sql`${ocrJobs.attempts} >= ${MAX_ATTEMPTS}`))
        await db
          .update(ocrJobs)
          .set({
            status: 'pending',
            lastError: 'Interrupted while processing in previous session',
            nextRetryAt: null
          })
          .where(and(eq(ocrJobs.status, 'processing'), lt(ocrJobs.attempts, MAX_ATTEMPTS)))
      },
      { priority: 'critical', dropPolicy: 'none' }
    )
  }

  private registerDispatcherTask(): void {
    if (pollingService.isRegistered(this.pollTaskId)) return
    pollingService.register(this.pollTaskId, () => this.processQueue().catch(() => {}), {
      interval: PROCESS_INTERVAL_SECONDS,
      unit: 'seconds',
      initialDelayMs: 3_000,
      lane: 'maintenance',
      backpressure: 'latest_wins',
      dedupeKey: this.pollTaskId,
      maxInFlight: 1,
      timeoutMs: 8_000,
      jitterMs: 250
    })
  }

  private unregisterDispatcherTask(): void {
    pollingService.unregister(this.pollTaskId)
  }

  private ensureInitialized(): void {
    if (this.initialized) return

    this.db = databaseModule.getAuxDb()

    this.registerChannels()
    if (this.isIntelligenceReady()) {
      ensureIntelligenceConfigLoaded()
    }

    if (!this.idleBudgetUnsubscribe) {
      this.idleBudgetUnsubscribe = idleBudgetCoordinator.subscribe((snapshot) => {
        if (!this.initialized) return
        if (isStatePausedFor(snapshot.state, 'background-hidden')) {
          this.unregisterDispatcherTask()
          return
        }
        this.registerDispatcherTask()
      })
    }

    if (!this.staleRecoveryScheduled) {
      this.staleRecoveryScheduled = true
      void this.recoverStaleProcessingJobs().catch(() => {})
    }

    if (!idleBudgetCoordinator.isPausedFor('background-hidden')) {
      this.registerDispatcherTask()
    }

    this.initialized = true
  }

  public stop(): void {
    this.initialized = false
    this.idleBudgetUnsubscribe?.()
    this.idleBudgetUnsubscribe = null
    this.unregisterDispatcherTask()
  }

  /**
   * OCR write entry: schedules through the aux write path with enqueue-time
   * resolution (R3 stale-capture fix) and refreshes the service's own capture
   * so the poll-loop reads stay coherent with the write target.
   */
  private async withDbWrite<T>(
    label: string,
    operation: (db: LibSQLDatabase<typeof schema>) => Promise<T>,
    options?: ScheduleOptions
  ): Promise<T> {
    return scheduleAuxWrite(label, operation, {
      ...options,
      resolveDb: () => {
        const db = databaseModule.getAuxDb()
        this.db = db
        return { db, isAux: databaseModule.isAuxReady() }
      }
    })
  }

  private registerChannels(): void {
    if (this.channelRegistered) {
      return
    }

    const channel = this.transportChannel
    if (!channel) {
      return
    }
    const keyManager =
      (channel as { keyManager?: unknown } | null | undefined)?.keyManager ?? channel
    const transport = getTuffTransportMain(channel, keyManager)

    transport.on(ocrDashboardEvent, async (payload) => {
      try {
        const rawLimit =
          typeof payload?.limit === 'number' && Number.isFinite(payload.limit)
            ? Math.floor(payload.limit)
            : 50
        const limit = Math.min(Math.max(rawLimit, 1), 200)
        const snapshot = await this.getDashboardSnapshot(limit)
        return {
          ok: true,
          snapshot
        }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        }
      }
    })

    this.channelRegistered = true
  }

  public async getDashboardSnapshot(limit = 50) {
    this.ensureInitialized()
    const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), 200) : 50
    return this.buildDashboardSnapshot(safeLimit)
  }

  private async buildDashboardSnapshot(limit: number) {
    if (!this.db) {
      return {
        jobs: [],
        stats: {
          total: 0,
          byStatus: {},
          lastQueued: null,
          lastDispatch: null,
          lastSuccess: null,
          lastFailure: null
        },
        indexes: {
          fileSources: [],
          dataUrlSourceCount: 0,
          clipboardIds: [],
          payloadHashes: []
        }
      }
    }

    const jobs = await this.db.select().from(ocrJobs).orderBy(desc(ocrJobs.queuedAt)).limit(limit)

    const jobIds = jobs.map((job) => job.id).filter((id): id is number => typeof id === 'number')

    const resultsMap = new Map<number, typeof ocrResults.$inferSelect | null>()

    if (jobIds.length > 0) {
      const results = await this.db
        .select()
        .from(ocrResults)
        .where(inArray(ocrResults.jobId, jobIds))

      for (const result of results) {
        resultsMap.set(result.jobId, result)
      }
    }

    const statusCounts = await this.db
      .select({
        status: ocrJobs.status,
        count: sql<number>`COUNT(*)`
      })
      .from(ocrJobs)
      .groupBy(ocrJobs.status)

    const statusMap: Record<string, number> = {}
    let total = 0
    for (const row of statusCounts) {
      if (row.status) {
        statusMap[row.status] = Number(row.count ?? 0)
        total += Number(row.count ?? 0)
      }
    }

    const configKeys = [
      'ocr:last-queued',
      'ocr:last-dispatch',
      'ocr:last-success',
      'ocr:last-failure',
      'ocr:queue-disabled'
    ]

    const configRows = await this.db.select().from(config).where(inArray(config.key, configKeys))

    const configMap: Record<string, unknown> = {}
    for (const row of configRows) {
      if (!row.key) continue
      try {
        configMap[row.key] = row.value ? JSON.parse(row.value) : null
      } catch {
        configMap[row.key] = row.value
      }
    }

    const fileSources = new Set<string>()
    const payloadHashes = new Set<string>()
    const clipboardIds = new Set<number>()
    let dataUrlSourceCount = 0

    const toIsoString = (value: unknown): string | null => {
      if (!value) return null
      if (value instanceof Date) return value.toISOString()
      if (typeof value === 'number') {
        // drizzle timestamp mode returns seconds since epoch by default
        return new Date(value * 1000).toISOString()
      }
      return null
    }

    const enrichedJobs = jobs.map((job) => {
      let parsedMeta: Record<string, unknown> | null = null
      if (job.meta) {
        try {
          parsedMeta = JSON.parse(job.meta)
        } catch {
          parsedMeta = null
        }
      }

      const rawSource = parsedMeta?.source as Record<string, unknown> | undefined
      const options = parsedMeta?.options

      const source = (() => {
        if (!rawSource || typeof rawSource !== 'object') {
          return null
        }
        const type = typeof rawSource.type === 'string' ? rawSource.type : null
        if (type === 'file') {
          const filePath = typeof rawSource.filePath === 'string' ? rawSource.filePath : null
          return { type: 'file', filePath }
        }
        if (type === 'data-url') {
          const dataUrl = typeof rawSource.dataUrl === 'string' ? rawSource.dataUrl : ''
          return {
            type: 'data-url',
            dataUrlLength: dataUrl.length,
            dataUrlPreview: dataUrl.length > 0 ? `${dataUrl.slice(0, 64)}…` : null
          }
        }
        return null
      })()

      if (
        source?.type === 'file' &&
        typeof source.filePath === 'string' &&
        source.filePath.length > 0
      ) {
        fileSources.add(source.filePath)
      } else if (source?.type === 'data-url') {
        dataUrlSourceCount += 1
      }

      if (typeof job.payloadHash === 'string' && job.payloadHash.length > 0) {
        payloadHashes.add(job.payloadHash)
      }

      if (typeof job.clipboardId === 'number') {
        clipboardIds.add(job.clipboardId)
      }

      const result = job.id ? (resultsMap.get(job.id) ?? null) : null

      return {
        id: job.id,
        clipboardId: job.clipboardId,
        status: job.status,
        attempts: job.attempts,
        priority: job.priority,
        lastError: job.lastError,
        payloadHash: job.payloadHash,
        queuedAt: toIsoString(job.queuedAt),
        startedAt: toIsoString(job.startedAt),
        finishedAt: toIsoString(job.finishedAt),
        source,
        options,
        result: result
          ? {
              id: result.id,
              textSnippet: result.text?.slice(0, 280) ?? '',
              confidence: result.confidence,
              language: result.language,
              createdAt: toIsoString(result.createdAt)
            }
          : null
      }
    })

    return {
      jobs: enrichedJobs,
      stats: {
        total,
        byStatus: statusMap,
        lastQueued: configMap['ocr:last-queued'] ?? null,
        lastDispatch: configMap['ocr:last-dispatch'] ?? null,
        lastSuccess: configMap['ocr:last-success'] ?? null,
        lastFailure: configMap['ocr:last-failure'] ?? null,
        queueDisabled: configMap['ocr:queue-disabled'] ?? null
      },
      indexes: {
        fileSources: Array.from(fileSources),
        dataUrlSourceCount,
        clipboardIds: Array.from(clipboardIds),
        payloadHashes: Array.from(payloadHashes)
      }
    }
  }

  public isIntelligenceReady(): boolean {
    try {
      const check = (
        intelligenceSdk as { isIntelligenceProviderManagerInitialized?: () => boolean }
      ).isIntelligenceProviderManagerInitialized
      return typeof check === 'function' ? check() : true
    } catch {
      return true
    }
  }

  public onIntelligenceReady(listener: () => void): () => void {
    try {
      const subscribe = (
        intelligenceSdk as {
          onIntelligenceProviderManagerReady?: (cb: () => void) => () => void
        }
      ).onIntelligenceProviderManagerReady
      if (typeof subscribe === 'function') {
        return subscribe(listener)
      }
    } catch {
      // Partial test mocks of intelligence-sdk omit readiness hooks; treat as ready.
    }
    listener()
    return () => {}
  }

  async start(): Promise<void> {
    if (!this.isIntelligenceReady()) {
      return
    }
    this.ensureInitialized()
    await this.processQueue()
  }

  registerClipboardMetaListener(
    listener: (clipboardId: number, patch: Record<string, unknown>) => void
  ): void {
    this.clipboardMetaListener = listener
  }

  public async flushPendingEmbeddings(): Promise<void> {
    while (this.pendingEmbeddings.size > 0) {
      await Promise.allSettled(Array.from(this.pendingEmbeddings))
    }
  }

  private ensureTempNamespace(): void {
    if (this.tempNamespaceRegistered) return
    try {
      if (!tempFileService.getNamespaceConfig(OCR_TEMP_NAMESPACE)) {
        tempFileService.registerNamespace({
          namespace: OCR_TEMP_NAMESPACE,
          retentionMs: OCR_TEMP_RETENTION_MS,
          automaticCleanup: true
        })
      }
      tempFileService.startCleanup()
      this.tempNamespaceRegistered = true
    } catch {
      // Best-effort in isolated unit test harnesses without filesystem temp service.
    }
  }

  private async spillDataUrlToTempFile(
    dataUrl: string
  ): Promise<{ filePath: string; tfileUrl: string } | null> {
    const decoded = decodeDataUrlToBuffer(dataUrl)
    if (!decoded) return null
    try {
      this.ensureTempNamespace()
      const created = await tempFileService.createFile({
        namespace: OCR_TEMP_NAMESPACE,
        ext: decoded.ext,
        buffer: decoded.buffer,
        prefix: 'ocr-job'
      })
      return {
        filePath: created.path,
        tfileUrl: toTfileUrl(created.path)
      }
    } catch {
      return null
    }
  }

  private cleanupManagedTempSourceFromMeta(metaJson: string | null | undefined): void {
    if (!metaJson) return
    try {
      const parsed = JSON.parse(metaJson) as {
        source?: { type?: string; filePath?: string; managedTempFile?: boolean }
      }
      if (parsed?.source?.managedTempFile && typeof parsed.source.filePath === 'string') {
        void tempFileService
          .deleteFileFromNamespaces(parsed.source.filePath, [OCR_TEMP_NAMESPACE])
          .catch(() => false)
      }
    } catch {
      // ignore malformed metadata on cleanup
    }
  }

  async enqueueInteractive(payload: ClipboardOcrPayload): Promise<void> {
    await this.enqueueFromClipboard({
      ...payload,
      priority:
        typeof payload.priority === 'number' && payload.priority > 0
          ? payload.priority
          : INTERACTIVE_OCR_PRIORITY,
      quality: payload.quality ?? 'accurate'
    })
  }

  async enqueueFromClipboard(payload: ClipboardOcrPayload): Promise<void> {
    this.ensureInitialized()
    if (!this.db) return

    if (await this.isQueueDisabled()) {
      await this.updateClipboardMeta(payload.clipboardId, {
        ocr_status: 'paused',
        ocr_last_error: this.queueDisableReason ?? 'OCR queue auto-disabled',
        ocr_queue_disabled_until: this.queueDisabledUntil
          ? new Date(this.queueDisabledUntil).toISOString()
          : null
      })
      return
    }

    let jobInput: Awaited<ReturnType<typeof this.buildJobPayload>>
    try {
      jobInput = await this.buildJobPayload(payload)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      await this.updateClipboardMeta(payload.clipboardId, {
        ocr_status: 'failed',
        ocr_last_error: reason
      })
      return
    }
    if (!jobInput) {
      return
    }

    const { clipboardId, source, options, payloadHash } = jobInput

    const existing = await this.db
      .select()
      .from(ocrJobs)
      .where(eq(ocrJobs.clipboardId, clipboardId))
      .orderBy(desc(ocrJobs.id))
      .limit(1)

    if (existing.length > 0) {
      const job = existing[0]
      if (job.status === 'pending' || job.status === 'processing') {
        return
      }
      if (job.status === 'completed' && job.payloadHash === payloadHash) {
        return
      }
    }

    const priority =
      typeof payload.priority === 'number' && Number.isFinite(payload.priority)
        ? Math.max(0, Math.floor(payload.priority))
        : 0

    await this.withDbWrite('ocr.jobs.enqueue', (db) =>
      db.insert(ocrJobs).values({
        clipboardId,
        status: 'pending',
        priority,
        attempts: 0,
        payloadHash: payloadHash ?? null,
        meta: JSON.stringify({
          source,
          options
        })
      })
    )

    const initialMeta: Record<string, unknown> = {
      ocr_status: 'pending',
      ocr_source_type: source.type,
      ocr_payload_hash: payloadHash
    }

    if (source.type === 'file' && source.filePath) {
      initialMeta.ocr_source_file = source.filePath
    }
    if (source.type === 'file' && source.tfileUrl) {
      initialMeta.ocr_source_tfile = source.tfileUrl
    }

    await this.updateClipboardMeta(clipboardId, initialMeta)

    await this.upsertConfig('ocr:last-queued', {
      clipboardId,
      payloadHash,
      at: new Date().toISOString()
    })

    await this.processQueue()
  }

  private async buildJobPayload(payload: ClipboardOcrPayload): Promise<{
    clipboardId: number
    source: AgentJobPayload['source']
    options: AgentJobPayload['options']
    payloadHash: string | null
  } | null> {
    const { clipboardId, item } = payload

    if (!clipboardId) return null

    if (item.meta && typeof item.meta === 'object') {
      const status = (item.meta as Record<string, unknown>).ocr_status
      if (status === 'done') {
        return null
      }
    }

    if (item.type === 'text') {
      return null
    }

    if (item.type === 'image') {
      const content = typeof item.content === 'string' ? item.content.trim() : ''
      if (!content) return null

      if (isDataUrl(content)) {
        const estimatedBytes = estimateDataUrlBytes(content)
        if (estimatedBytes > MAX_OCR_IMAGE_BYTES) {
          throw new Error(
            `[OCR] Image payload too large: ${estimatedBytes} > ${MAX_OCR_IMAGE_BYTES}`
          )
        }
        const payloadHash = dataUrlToHash(content)
        const baseOptions: AgentJobPayload['options'] = {
          language: resolveClipboardOcrLanguageHint(payload.languageHint),
          ...(payload.quality ? { quality: payload.quality } : {})
        }
        if (estimatedBytes > INLINE_DATA_URL_SPILL_THRESHOLD_BYTES) {
          const spilled = await this.spillDataUrlToTempFile(content)
          if (spilled) {
            return {
              clipboardId,
              source: {
                type: 'file',
                filePath: spilled.filePath,
                tfileUrl: spilled.tfileUrl,
                managedTempFile: true
              },
              options: baseOptions,
              payloadHash
            }
          }
        }
        return {
          clipboardId,
          source: {
            type: 'data-url',
            dataUrl: content
          },
          options: baseOptions,
          payloadHash
        }
      }

      await this.ensureImageFileWithinBudget(
        content,
        '[OCR] Clipboard image source file does not exist'
      )

      return {
        clipboardId,
        source: {
          type: 'file',
          filePath: content,
          tfileUrl: toTfileUrl(content)
        },
        options: {
          language: resolveClipboardOcrLanguageHint(payload.languageHint),
          ...(payload.quality ? { quality: payload.quality } : {})
        },
        payloadHash: fileHashKey(content)
      }
    }

    if (item.type === 'files') {
      try {
        const files = JSON.parse(item.content) as string[]
        const imagePath = files.find((file) => this.isImageFile(file))
        if (!imagePath || !(await this.ensureImageFileWithinBudget(imagePath, null))) {
          return null
        }

        return {
          clipboardId,
          source: {
            type: 'file',
            filePath: imagePath
          },
          options: { language: resolveClipboardOcrLanguageHint(payload.languageHint) },
          payloadHash: fileHashKey(imagePath)
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('[OCR]')) {
          throw error
        }
        return null
      }
    }

    return null
  }

  private async ensureImageFileWithinBudget(
    filePath: string,
    missingError: string | null
  ): Promise<boolean> {
    let stats: Awaited<ReturnType<typeof lstat>>
    try {
      stats = await lstat(filePath)
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code
      if (code === 'ENOENT' || code === 'ENOTDIR') {
        if (missingError === null) return false
        throw new Error(missingError)
      }
      throw error
    }
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error('[OCR] Image source must be a regular file')
    }
    if (stats.size > MAX_OCR_IMAGE_BYTES) {
      throw new Error(`[OCR] Image file too large: ${stats.size} > ${MAX_OCR_IMAGE_BYTES}`)
    }
    return true
  }

  private isImageFile(filePath: string): boolean {
    const ext = path.extname(filePath).toLowerCase()
    return ['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.tiff', '.webp', '.heic'].includes(ext)
  }

  private async normalizeSourceForAgent(
    source: AgentJobPayload['source'],
    clipboardId: number | null
  ): Promise<IntelligenceVisionOcrPayload['source']> {
    if (source.type === 'data-url' && source.dataUrl) {
      const estimatedBytes = estimateDataUrlBytes(source.dataUrl)
      if (estimatedBytes > MAX_OCR_IMAGE_BYTES) {
        throw new Error(`[OCR] Image payload too large: ${estimatedBytes} > ${MAX_OCR_IMAGE_BYTES}`)
      }
      return { type: 'data-url', dataUrl: source.dataUrl }
    }

    if (source.type === 'clipboard') {
      if (!clipboardId) {
        throw new Error('[OCR] Missing clipboardId for clipboard source')
      }
      if (!this.db) {
        throw new Error('[OCR] Database not initialized')
      }

      const rows = await this.db
        .select({ type: clipboardHistory.type, content: clipboardHistory.content })
        .from(clipboardHistory)
        .where(eq(clipboardHistory.id, clipboardId))
        .limit(1)

      if (rows.length === 0) {
        throw new Error('[OCR] Clipboard record not found')
      }

      const record = rows[0]
      if (record.type === 'image') {
        const content = typeof record.content === 'string' ? record.content.trim() : ''
        if (!content) {
          throw new Error('[OCR] Clipboard image payload is empty')
        }
        if (isDataUrl(content)) {
          const estimatedBytes = estimateDataUrlBytes(content)
          if (estimatedBytes > MAX_OCR_IMAGE_BYTES) {
            throw new Error(
              `[OCR] Image payload too large: ${estimatedBytes} > ${MAX_OCR_IMAGE_BYTES}`
            )
          }
          return { type: 'data-url', dataUrl: content }
        }
        await this.ensureImageFileWithinBudget(
          content,
          '[OCR] Clipboard image source file does not exist'
        )
        return { type: 'file', filePath: content }
      }

      if (record.type === 'files') {
        let files: string[]
        try {
          files = JSON.parse(record.content) as string[]
        } catch {
          throw new Error('[OCR] Invalid clipboard file list payload')
        }
        const imagePath = files.find((file) => this.isImageFile(file))
        if (!imagePath) {
          throw new Error('[OCR] No image file found for clipboard payload')
        }
        await this.ensureImageFileWithinBudget(
          imagePath,
          '[OCR] No image file found for clipboard payload'
        )
        return { type: 'file', filePath: imagePath }
      }

      throw new Error('[OCR] Clipboard payload type not supported for OCR')
    }

    if (source.type === 'file') {
      const resolvedFilePath =
        source.filePath || (source.tfileUrl ? resolveLocalFilePath(source.tfileUrl) : '')
      if (resolvedFilePath) {
        await this.ensureImageFileWithinBudget(
          resolvedFilePath,
          '[OCR] Clipboard image source file does not exist'
        )
        return { type: 'file', filePath: resolvedFilePath }
      }
    }

    throw new Error('[OCR] Unsupported source payload for agent invocation')
  }

  private async processQueue(): Promise<void> {
    if (this.processing) return
    if (!this.db) return
    if (this.activeJobs.size >= INTERACTIVE_WORKER_CONCURRENCY) return

    // Claimed before the first await. isQueueDisabled() reads config, so two callers arriving
    // during it both used to pass the check above and both enter the loop, dispatching the same
    // pending jobs twice (#644). The check and the claim have to be in the same synchronous
    // step; the disabled check moves inside the try so the finally still releases the guard.
    this.processing = true
    try {
      if (await this.isQueueDisabled()) return

      while (this.activeJobs.size < INTERACTIVE_WORKER_CONCURRENCY) {
        const allowBackground =
          this.activeJobs.size < WORKER_CONCURRENCY && Date.now() >= this.nextDispatchAt
        if (await this.isQueueDisabled()) {
          break
        }

        const now = new Date()
        const baseConditions = [
          eq(ocrJobs.status, 'pending'),
          lt(ocrJobs.attempts, MAX_ATTEMPTS),
          or(isNull(ocrJobs.nextRetryAt), lte(ocrJobs.nextRetryAt, now))
        ]
        // Interactive OCR (priority > 0) bypasses artificial 10s/5s background pacing and uses
        // the 2-slot warm binary helper capacity; background clipboard jobs preserve rate limits.
        if (!allowBackground) {
          baseConditions.push(gt(ocrJobs.priority, 0))
        }

        const readyJobs = await this.db
          .select()
          .from(ocrJobs)
          .where(and(...baseConditions))
          .orderBy(desc(ocrJobs.priority), ocrJobs.queuedAt)
          .limit(1)

        if (readyJobs.length === 0) {
          break
        }

        const job = readyJobs[0]
        const isInteractive = (job.priority ?? 0) > 0
        const attemptCount = (job.attempts ?? 0) + 1

        // Never skipped, however deep the write queue is. This row is what bounds retries: if the
        // attempt is not persisted and the process dies before failJob() runs, the job comes back
        // as pending/attempts=0, MAX_ATTEMPTS is never reached, and an image that crashes the
        // native OCR child process is re-dispatched every poll, forever, across launches (#645).
        //
        // Marked critical and non-droppable rather than bypassing the scheduler, so it still
        // queues behind ordering rules instead of jumping them.
        await this.withDbWrite(
          'ocr.jobs.start',
          (db) =>
            db
              .update(ocrJobs)
              .set({
                status: 'processing',
                attempts: attemptCount,
                startedAt: new Date(),
                lastError: null,
                nextRetryAt: null
              })
              .where(eq(ocrJobs.id, job.id!)),
          { priority: 'critical', dropPolicy: 'none' }
        )

        job.attempts = attemptCount

        await this.upsertConfig('ocr:last-dispatch', {
          jobId: job.id,
          clipboardId: job.clipboardId,
          attempts: attemptCount,
          at: new Date().toISOString()
        })

        if (!isInteractive) {
          this.nextDispatchAt = Date.now() + OCR_MIN_START_INTERVAL_MS
        }
        const task = this.runAgentJob(job.id!, job)
          .catch(async (error) => {
            await this.failJob(
              job.id!,
              error instanceof Error ? error.message : String(error),
              error,
              job.attempts ?? 0
            ).catch(() => {})
          })
          .finally(() => {
            this.activeJobs.delete(job.id!)
            if (!isInteractive) {
              // The existing dispatcher poll resumes background jobs; no immediate drain or extra timer.
              this.nextDispatchAt = Math.max(
                this.nextDispatchAt,
                Date.now() + OCR_COMPLETION_COOLDOWN_MS
              )
            }
          })

        this.activeJobs.set(job.id!, task)
      }
    } finally {
      this.processing = false
    }
  }

  private async runAgentJob(jobId: number, job: typeof ocrJobs.$inferSelect): Promise<void> {
    if (!job.meta) {
      await this.failJob(jobId, 'Missing job metadata', undefined, job.attempts ?? 0)
      return
    }

    let parsed: { source: AgentJobPayload['source']; options: AgentJobPayload['options'] }
    try {
      parsed = JSON.parse(job.meta)
    } catch (error) {
      await this.failJob(jobId, 'Invalid job metadata JSON', error, job.attempts ?? 0)
      return
    }

    if (job.clipboardId) {
      await this.updateClipboardMeta(job.clipboardId, {
        ocr_status: 'processing'
      })
    }

    try {
      ensureIntelligenceConfigLoaded()

      const capabilityOptions = getCapabilityOptions('vision.ocr')
      const normalizedSource = await this.normalizeSourceForAgent(
        parsed.source,
        job.clipboardId ?? null
      )
      const payload: IntelligenceVisionOcrPayload = {
        source: normalizedSource,
        language: parsed.options?.language,
        prompt: this.buildAgentPrompt(parsed),
        includeLayout: true,
        includeKeywords: true,
        metadata: {
          jobId,
          clipboardId: job.clipboardId,
          payloadHash: job.payloadHash,
          ...(parsed.options?.quality ? { quality: parsed.options.quality } : {})
        }
      }

      const allowedProviderIds = [
        INTERNAL_SYSTEM_OCR_PROVIDER_ID,
        ...(capabilityOptions.allowedProviderIds ?? [])
      ].filter((id, index, all) => Boolean(id) && all.indexOf(id) === index)

      const modelPreference = ['system-ocr', ...(capabilityOptions.modelPreference ?? [])].filter(
        (model, index, all) => Boolean(model) && all.indexOf(model) === index
      )

      const invocation = await tuffIntelligence.invoke<IntelligenceVisionOcrResult>(
        'vision.ocr',
        payload,
        {
          modelPreference,
          allowedProviderIds,
          timeout: OCR_BACKGROUND_INVOKE_TIMEOUT_MS,
          metadata: { caller: OCR_CLIPBOARD_CALLER }
        }
      )
      await this.persistAgentSuccess(job, invocation)
    } catch (error) {
      // The user's global AI usage limit (usage-limits task C5): the job ends with that code and is
      // never retried — any retry before the reset is refused the same way. Not an OCR failure, so
      // it does not count toward disabling the queue either.
      if (readUsageLimitInfo(error)) {
        await this.endJobOnUsageLimit(job)
        return
      }
      const retryReason = this.classifyRetryableAgentError(error)
      if (retryReason) {
        await this.deferJob(job, retryReason)
        return
      }
      await this.failJob(
        jobId,
        error instanceof Error ? error.message : String(error),
        error,
        job.attempts ?? 0
      )
    }
  }

  /**
   * Ends an agent job the global AI usage limit refused: failed with `USAGE_LIMIT_REACHED`, no retry
   * scheduled, and the clipboard entry says why.
   */
  private async endJobOnUsageLimit(job: typeof ocrJobs.$inferSelect): Promise<void> {
    const jobId = job.id
    if (!this.db || !jobId) return

    await this.withDbWrite('ocr.jobs.fail', (db) =>
      db
        .update(ocrJobs)
        .set({
          status: 'failed',
          lastError: USAGE_LIMIT_REACHED_CODE,
          nextRetryAt: null,
          finishedAt: new Date()
        })
        .where(eq(ocrJobs.id, jobId))
    )

    if (job.clipboardId) {
      await this.updateClipboardMeta(job.clipboardId, {
        ocr_status: 'failed',
        ocr_last_error: USAGE_LIMIT_REACHED_CODE,
        ocr_job_id: jobId,
        ocr_retry_count: job.attempts ?? 0,
        ocr_retry_after_seconds: null,
        ocr_next_retry_at: null
      })
    }
    this.cleanupManagedTempSourceFromMeta(job.meta)
  }

  private classifyRetryableAgentError(error: unknown): string | null {
    const code = error && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
    const message = error instanceof Error ? error.message : String(error)
    if (message.includes('No enabled providers')) {
      return 'No enabled providers available'
    }
    if (message.includes('No provider factory')) {
      return 'Provider factory missing'
    }
    if (
      message.includes('native-module-not-loaded') ||
      message.includes('Native OCR unavailable')
    ) {
      return 'Native OCR module unavailable'
    }
    if (message.includes('fetch failed')) {
      return 'OCR provider network failure'
    }
    if (code === 'OCR_PROCESS_TIMEOUT' || message.includes('OCR process timed out')) {
      return 'OCR process timed out'
    }
    if (code === 'OCR_PROCESS_EXITED' || message.includes('OCR process exited')) {
      return 'OCR process exited'
    }
    return null
  }

  private async deferJob(job: typeof ocrJobs.$inferSelect, reason: string): Promise<void> {
    if (!this.db || !job.id) return

    const currentAttempts = job.attempts ?? 0

    // 检查是否已达到最大重试次数
    if (currentAttempts >= MAX_ATTEMPTS) {
      await this.failJob(
        job.id,
        `${MAX_ATTEMPTS_REASON_PREFIX}${reason}`,
        undefined,
        currentAttempts
      )
      return
    }

    const retryDelaySeconds = getRetryDelaySeconds(reason)
    const nextRetryAt = new Date(Date.now() + retryDelaySeconds * 1000)

    await this.withDbWrite('ocr.jobs.retry', (db) =>
      db
        .update(ocrJobs)
        .set({
          attempts: currentAttempts,
          status: 'pending',
          lastError: reason,
          nextRetryAt,
          finishedAt: null
        })
        .where(eq(ocrJobs.id, job.id!))
    )

    if (job.clipboardId) {
      await this.updateClipboardMeta(job.clipboardId, {
        ocr_status: 'pending',
        ocr_last_error: reason,
        ocr_retry_count: currentAttempts,
        ocr_retry_after_seconds: retryDelaySeconds,
        ocr_next_retry_at: nextRetryAt.toISOString()
      })
    }

    await this.recordJobFailure(reason)
  }

  private buildAgentPrompt(payload: { options?: AgentJobPayload['options'] }): string {
    const capabilityPrompt = getCapabilityPrompt('vision.ocr')
    if (payload.options?.config && typeof payload.options.config.prompt === 'string') {
      return payload.options.config.prompt
    }
    if (typeof payload.options?.prompt === 'string') {
      return payload.options.prompt
    }
    if (capabilityPrompt) {
      return capabilityPrompt
    }
    return [
      '你是一名多语言 OCR 专家：',
      '1. 识别图片中全部文字，保持原有换行。',
      '2. 输出 JSON，对象包含 text、language、confidence、keywords(数组)、blocks(可选)。',
      '3. keywords 限制 5 个以内，倾向于可搜索的词或短语。',
      '4. 如果检测到多种语言，需要在 text 中附上主要内容的中文翻译。'
    ].join('\n')
  }

  private async persistAgentSuccess(
    job: typeof ocrJobs.$inferSelect,
    invocation: IntelligenceInvokeResult<IntelligenceVisionOcrResult>
  ): Promise<void> {
    if (!this.db) return

    this.resetFailureTracker()

    const { result } = invocation
    const jobId = job.id!

    const textHash = createHash('sha256').update(result.text).digest('hex')
    const originalTextLength = result.text.length
    const trimmedTextForDb =
      result.text.length > MAX_OCR_TEXT_CHARS
        ? `${result.text.slice(0, Math.max(0, MAX_OCR_TEXT_CHARS - 3))}...`
        : result.text
    const textTruncated = trimmedTextForDb.length !== result.text.length

    const keywords = this.normalizeKeywords(result.keywords, result.text)
    const summary = this.buildSummary(trimmedTextForDb)
    const shouldGenerateEmbedding =
      trimmedTextForDb.length >= 8 &&
      Boolean(getCapabilityOptions('embedding.generate')?.allowedProviderIds?.length)

    const trimmedTextForMeta =
      result.text.length > MAX_OCR_META_TEXT_CHARS
        ? `${result.text.slice(0, Math.max(0, MAX_OCR_META_TEXT_CHARS - 3))}...`
        : result.text

    const blocks = Array.isArray(result.blocks)
      ? result.blocks.slice(0, MAX_OCR_BLOCKS).map((block) => {
          const raw =
            typeof block === 'object' && block ? (block as unknown as Record<string, unknown>) : {}
          const text = typeof raw?.text === 'string' ? raw.text : ''
          return {
            ...raw,
            text: text.length > 160 ? `${text.slice(0, 157)}...` : text,
            children: undefined
          }
        })
      : undefined

    let rawSnippet: string | undefined
    let rawHash: string | undefined
    if (result.raw != null) {
      rawSnippet = safeJsonStringify(result.raw, MAX_OCR_RESULT_RAW_CHARS)
      rawHash = createHash('sha256').update(rawSnippet).digest('hex')
    }

    const extra: Record<string, unknown> = {
      keywords,
      blocks,
      summary,
      suggestions: result.suggestions,
      textHash,
      originalTextLength,
      textTruncated,
      rawHash,
      rawSnippet,
      embedding: null,
      embeddingStatus: shouldGenerateEmbedding ? 'pending' : 'skipped',
      provider: invocation.provider,
      model: invocation.model,
      usage: invocation.usage
    }

    await this.withDbWrite('ocr.persist.success', async (db) =>
      db.transaction(async (tx) => {
        await tx.insert(ocrResults).values({
          jobId,
          text: trimmedTextForDb,
          confidence: result.confidence ?? null,
          language: result.language ?? null,
          checksum: job.payloadHash ?? null,
          extra: JSON.stringify(extra)
        })

        await tx
          .update(ocrJobs)
          .set({
            attempts: job.attempts ?? 0,
            status: 'completed',
            finishedAt: new Date(),
            lastError: null
          })
          .where(eq(ocrJobs.id, jobId))
      })
    )

    this.cleanupManagedTempSourceFromMeta(job.meta)

    if (job.clipboardId) {
      const tags = detectClipboardTags({ type: 'text', content: result.text })
      await this.updateClipboardMeta(job.clipboardId, {
        ocr_status: 'done',
        ocr_text: trimmedTextForMeta,
        ocr_confidence: result.confidence ?? null,
        ocr_language: result.language ?? null,
        ocr_checksum: job.payloadHash,
        ocr_job_id: jobId,
        ocr_excerpt: summary,
        ocr_keywords: keywords,
        ocr_provider: invocation.provider,
        ocr_model: invocation.model,
        ocr_usage_prompt: invocation.usage.promptTokens,
        ocr_usage_completion: invocation.usage.completionTokens,
        ocr_last_error: null,
        ocr_retry_count: job.attempts ?? 0,
        ocr_embedding_status: shouldGenerateEmbedding ? 'pending' : 'skipped',
        ...(tags.length > 0 ? { tags, tag_search_terms: getClipboardTagSearchTerms(tags) } : {})
      })

      await this.upsertConfig('ocr:last-success', {
        jobId,
        clipboardId: job.clipboardId,
        confidence: result.confidence,
        language: result.language,
        provider: invocation.provider,
        model: invocation.model,
        at: new Date().toISOString()
      })
    }

    // Decouple embedding inference asynchronously off the OCR commit critical path so recognized
    // text is immediately searchable and visible to the user without blocking on model inference.
    if (shouldGenerateEmbedding) {
      this.scheduleAsyncEmbedding(jobId, job.clipboardId ?? null, trimmedTextForDb, extra)
    }
  }

  private scheduleAsyncEmbedding(
    jobId: number,
    clipboardId: number | null,
    text: string,
    baseExtra: Record<string, unknown>
  ): void {
    const task = (async () => {
      const embedding = await this.generateEmbedding(text)
      const status = embedding ? 'generated' : 'skipped'
      if (!this.db) return

      if (embedding) {
        const updatedExtra = {
          ...baseExtra,
          embedding,
          embeddingStatus: status
        }
        await this.withDbWrite(
          'ocr.persist.embedding',
          (db) =>
            db
              .update(ocrResults)
              .set({ extra: JSON.stringify(updatedExtra) })
              .where(eq(ocrResults.jobId, jobId)),
          { dropPolicy: 'drop' }
        ).catch(() => {})
      }

      if (clipboardId) {
        await this.updateClipboardMeta(clipboardId, {
          ocr_embedding_status: status
        }).catch(() => {})
      }
    })()
      .catch(() => {})
      .finally(() => {
        this.pendingEmbeddings.delete(task)
      })

    this.pendingEmbeddings.add(task)
  }

  private buildSummary(text: string): string {
    if (!text) return ''
    const normalized = text.replace(/\s+/g, ' ').trim()
    return normalized.length > 280 ? `${normalized.slice(0, 277)}...` : normalized
  }

  private normalizeKeywords(keywords?: string[], fallback?: string): string[] {
    if (keywords && keywords.length > 0) {
      return Array.from(new Set(keywords.map((kw) => kw.trim()).filter(Boolean))).slice(0, 5)
    }

    if (!fallback) {
      return []
    }

    return Array.from(
      new Set(
        fallback
          .split(/[\s,.;，。；、]+/)
          .map((token) => token.trim())
          .filter((token) => token.length > 1)
      )
    ).slice(0, 5)
  }

  /**
   * Generate embedding vector for OCR text if embedding capability is configured
   */
  private async generateEmbedding(text: string): Promise<number[] | null> {
    if (!text || text.length < 8) {
      return null
    }

    const trimmedText =
      text.length > MAX_EMBEDDING_INPUT_CHARS ? text.slice(0, MAX_EMBEDDING_INPUT_CHARS) : text

    const capabilityOptions = getCapabilityOptions('embedding.generate')
    if (!capabilityOptions.allowedProviderIds?.length) {
      return null
    }

    try {
      const response = await tuffIntelligence.embedding.generate(
        { text: trimmedText },
        {
          modelPreference: capabilityOptions.modelPreference,
          allowedProviderIds: capabilityOptions.allowedProviderIds,
          metadata: { caller: OCR_EMBEDDING_CALLER }
        }
      )
      return response.result
    } catch (error) {
      void error
      return null
    }
  }

  private resetFailureTracker(): void {
    this.consecutiveFailureCount = 0
    this.recentFailureTimestamps = []
  }

  private async isQueueDisabled(): Promise<boolean> {
    if (!this.queueDisabledUntil) {
      return false
    }
    if (Date.now() < this.queueDisabledUntil) {
      return true
    }
    await this.clearQueueDisableState('cooldown-expired')
    return false
  }

  private async recordJobFailure(reason: string): Promise<void> {
    try {
      if (await this.isQueueDisabled()) {
        return
      }

      const now = Date.now()
      this.consecutiveFailureCount += 1
      this.recentFailureTimestamps.push(now)
      this.recentFailureTimestamps = this.recentFailureTimestamps.filter(
        (timestamp) => now - timestamp <= OCR_FAILURE_WINDOW_MS
      )

      const shouldDisableQueue =
        this.consecutiveFailureCount >= OCR_FAILURE_THRESHOLD ||
        this.recentFailureTimestamps.length >= OCR_FAILURE_THRESHOLD

      if (shouldDisableQueue) {
        await this.disableQueue(reason)
      }
    } catch {
      // ignore failure tracking errors
    }
  }

  private async disableQueue(reason: string): Promise<void> {
    const now = Date.now()
    if (this.queueDisabledUntil && now < this.queueDisabledUntil) {
      return
    }

    const shouldEscalate =
      this.lastQueueDisabledAt != null &&
      now - this.lastQueueDisabledAt <= OCR_QUEUE_DISABLE_ESCALATE_WINDOW_MS
    this.queueDisableStrike = shouldEscalate ? this.queueDisableStrike + 1 : 1
    this.lastQueueDisabledAt = now

    const cooldownMs = Math.min(
      OCR_QUEUE_DISABLE_MAX_MS,
      OCR_QUEUE_DISABLE_BASE_MS * 2 ** Math.max(0, this.queueDisableStrike - 1)
    )
    const disabledUntil = now + cooldownMs
    this.queueDisabledUntil = disabledUntil
    this.queueDisableReason = reason

    await this.upsertConfig('ocr:queue-disabled', {
      disabled: true,
      reason,
      disabledAt: new Date(now).toISOString(),
      disabledUntil: new Date(disabledUntil).toISOString(),
      cooldownMs,
      strike: this.queueDisableStrike,
      consecutiveFailureCount: this.consecutiveFailureCount,
      failureWindowCount: this.recentFailureTimestamps.length
    })

    const userHint = t(
      this.isLikelyConfigError(reason)
        ? 'notifications.ocr.queuePausedConfigHint'
        : 'notifications.ocr.queuePausedNetworkHint'
    )

    notificationModule.pushInboxEntry({
      title: t('notifications.ocr.queuePausedTitle'),
      message: t('notifications.ocr.queuePausedBody', {
        until: new Date(disabledUntil).toLocaleString(getLocale()),
        reason: describeQueuePauseReason(reason),
        hint: userHint
      }),
      level: 'warning',
      dedupeKey: 'ocr-queue-auto-disabled',
      payload: {
        reason,
        disabledUntil: new Date(disabledUntil).toISOString(),
        cooldownMs,
        strike: this.queueDisableStrike,
        consecutiveFailureCount: this.consecutiveFailureCount,
        failureWindowCount: this.recentFailureTimestamps.length
      }
    })
  }

  private async clearQueueDisableState(trigger: 'cooldown-expired' | 'manual'): Promise<void> {
    this.queueDisabledUntil = null
    this.queueDisableReason = null
    this.resetFailureTracker()

    await this.upsertConfig('ocr:queue-disabled', {
      disabled: false,
      trigger,
      resumedAt: new Date().toISOString()
    })
  }

  private isLikelyConfigError(reason: string): boolean {
    const message = reason.toLowerCase()
    return (
      message.includes('no enabled providers') ||
      message.includes('provider factory') ||
      message.includes('native ocr module') ||
      message.includes('native-module-not-loaded') ||
      message.includes('api key') ||
      message.includes('unauthorized') ||
      message.includes('401')
    )
  }

  private async failJob(
    jobId: number,
    reason: string,
    details?: unknown,
    attemptsOverride?: number
  ): Promise<void> {
    if (!this.db) return

    const jobs = await this.db.select().from(ocrJobs).where(eq(ocrJobs.id, jobId)).limit(1)

    if (jobs.length === 0) return

    const job = jobs[0]
    const attempts = attemptsOverride ?? job.attempts ?? 0
    const status = attempts >= MAX_ATTEMPTS ? 'failed' : 'pending'
    const retryDelaySeconds = status === 'pending' ? getRetryDelaySeconds(reason) : null
    const nextRetryAt = retryDelaySeconds ? new Date(Date.now() + retryDelaySeconds * 1000) : null

    await this.withDbWrite('ocr.jobs.fail', (db) =>
      db
        .update(ocrJobs)
        .set({
          attempts,
          status,
          lastError: reason,
          nextRetryAt,
          finishedAt: status === 'failed' ? new Date() : null
        })
        .where(eq(ocrJobs.id, jobId))
    )

    if (job.clipboardId) {
      await this.updateClipboardMeta(job.clipboardId, {
        ocr_status: status === 'failed' ? 'failed' : 'retrying',
        ocr_last_error: reason,
        ocr_job_id: jobId,
        ocr_retry_count: attempts,
        ocr_retry_after_seconds: retryDelaySeconds,
        ocr_next_retry_at: nextRetryAt ? nextRetryAt.toISOString() : null
      })

      if (status === 'failed' && job.status !== 'failed') {
        await this.upsertConfig('ocr:last-failure', {
          jobId,
          clipboardId: job.clipboardId,
          reason,
          at: new Date().toISOString()
        })
      }
    }

    await this.recordJobFailure(reason)

    if (status === 'failed') {
      this.cleanupManagedTempSourceFromMeta(job.meta)
      void details
    } else if (!nextRetryAt || nextRetryAt.getTime() <= Date.now()) {
      setImmediate(() => {
        this.processQueue().catch(() => {})
      })
    }
  }

  private async updateClipboardMeta(
    clipboardId: number,
    entries: Record<string, unknown>
  ): Promise<void> {
    if (!this.db) return

    const patch: Record<string, unknown> = { ...entries }
    if (!Object.prototype.hasOwnProperty.call(patch, 'ocr_updated_at')) {
      patch.ocr_updated_at = new Date().toISOString()
    }

    await this.withDbWrite('ocr.clipboard.meta', async (db) =>
      db.transaction(async (tx) => {
        const existing = await tx
          .select({ metadata: clipboardHistory.metadata })
          .from(clipboardHistory)
          .where(eq(clipboardHistory.id, clipboardId))
          .limit(1)

        if (existing.length === 0) return

        let base: Record<string, unknown> = {}
        if (existing[0].metadata) {
          try {
            base = JSON.parse(existing[0].metadata)
          } catch {
            base = {}
          }
        }

        for (const key of ['tags', 'tag_search_terms'] as const) {
          if (!Array.isArray(patch[key])) continue
          const existingValues = Array.isArray(base[key])
            ? base[key].filter((value): value is string => typeof value === 'string')
            : []
          patch[key] = [...new Set([...existingValues, ...patch[key]])]
        }
        const insertValues = Object.entries(patch).map(([key, value]) => ({
          clipboardId,
          key,
          value: JSON.stringify(value ?? null)
        }))

        // Same replace-not-append rule as clipboard-meta-persistence (#646). ocr_status walks
        // queued -> processing -> retrying -> completed, so appending leaves four rows for one
        // key and a stale 'processing' can win the read.
        await tx.delete(clipboardHistoryMeta).where(
          and(
            eq(clipboardHistoryMeta.clipboardId, clipboardId),
            inArray(
              clipboardHistoryMeta.key,
              insertValues.map((entry) => entry.key)
            )
          )
        )
        await tx.insert(clipboardHistoryMeta).values(insertValues)

        await tx
          .update(clipboardHistory)
          .set({ metadata: JSON.stringify({ ...base, ...patch }) })
          .where(eq(clipboardHistory.id, clipboardId))
      })
    )

    this.broadcastMetaUpdate(clipboardId, patch)
    this.clipboardMetaListener?.(clipboardId, patch)
  }

  /**
   * Broadcast clipboard metadata updates to interested parties
   * Note: CoreBox renderer doesn't need real-time OCR updates
   * Metadata is already persisted to DB and memory cache via handleMetaPatch callback
   */
  private broadcastMetaUpdate(clipboardId: number, patch: Record<string, unknown>): void {
    // Notify attached plugin UI view only if it holds clipboard:read permission
    const activePlugin = windowManager.getAttachedPlugin()
    if (!activePlugin?._uniqueChannelKey || !this.transportChannel) {
      return
    }
    const perm = getPermissionModule()
    if (
      !perm ||
      !perm.checkPermission(activePlugin.name, 'clipboard:read', activePlugin.sdkapi).allowed
    ) {
      return
    }
    const channel = this.transportChannel as {
      broadcastPlugin: (pluginName: string, eventName: string, arg?: unknown) => void
    }
    const transport = getTuffTransportMain(channel, channel)
    transport.broadcastPlugin(activePlugin.name, coreBoxClipboardMetaUpdatedEvent, {
      clipboardId,
      patch
    })
  }

  setTransportChannel(channel: unknown): void {
    this.transportChannel = channel
  }

  private async upsertConfig(
    key: string,
    value: unknown,
    options?: OcrConfigPersistOptions
  ): Promise<void> {
    if (!this.db) return
    const effectiveOptions = resolveOcrConfigPersistOptions(key, options)
    const persistSignature = computeOcrConfigPersistSignature(key, value)
    if (effectiveOptions?.skipIfUnchanged) {
      const lastSignature = this.configLastPersistSignature.get(key)
      if (lastSignature === persistSignature) {
        return
      }
    }
    if (
      shouldSkipOcrConfigPersist(effectiveOptions, {
        queued: dbWriteScheduler.getStats().queued,
        lastPersistAt: this.configLastPersistAt.get(key)
      })
    ) {
      return
    }

    const serialized = JSON.stringify(value ?? null)
    const writeLabel = getOcrConfigWriteLabel(key)
    await this.withDbWrite(
      writeLabel,
      (db) =>
        db
          .insert(config)
          .values({ key, value: serialized })
          .onConflictDoUpdate({
            target: config.key,
            set: { value: serialized }
          }),
      effectiveOptions
        ? {
            dropPolicy: effectiveOptions.dropPolicy,
            maxQueueWaitMs: effectiveOptions.maxQueueWaitMs,
            budgetKey: effectiveOptions.budgetKey
          }
        : undefined
    )
    this.configLastPersistAt.set(key, Date.now())
    this.configLastPersistSignature.set(key, persistSignature)
  }
}

export const ocrService = new OcrService()
