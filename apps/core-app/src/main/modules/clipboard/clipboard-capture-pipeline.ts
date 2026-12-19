import type { ClipboardCaptureSource } from '@talex-touch/utils/transport/events/types'
import type { ITuffTransportMain } from '@talex-touch/utils/transport/main'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import type { NativeImage } from 'electron'
import type * as schema from '../../db/schema'
import type { LogOptions } from '../../utils/logger'
import type { ClipboardFreshnessState } from './clipboard-freshness'
import type { ClipboardImagePersistence } from './clipboard-image-persistence'
import type { ClipboardMetaEntry, ClipboardMetaPersistence } from './clipboard-meta-persistence'
import type { IClipboardItem } from './clipboard-history-persistence'
import type { ClipboardReader } from './clipboard-reader'
import { performance } from 'node:perf_hooks'
import { CoreBoxEvents } from '@talex-touch/utils/transport/events'
import { clipboard } from 'electron'
import sharp from 'sharp'
import { dbWriteScheduler } from '../../db/db-write-scheduler'
import { clipboardHistory } from '../../db/schema'
import { enterPerfContext } from '../../utils/perf-context'
import { perfMonitor } from '../../utils/perf-monitor'
import { getClipboardTagSearchTerms } from '../clipboard-tagging'
import { getClipboardPorts } from './clipboard-ports'
import type { ClipboardRetentionClass } from '@talex-touch/utils/clipboard'
import { classifyClipboardContent } from '@talex-touch/utils/clipboard'
import type { ClipboardClassificationSettings } from './clipboard-classification-settings'
import { DEFAULT_CLIPBOARD_CLASSIFICATION_SETTINGS } from './clipboard-classification-settings'
import {
  CLIPBOARD_HTML_FORMATS,
  CLIPBOARD_TEXT_FORMATS,
  ClipboardHelper,
  hasClipboardImageFormat,
  hasConcealedOrTransientClipboardFormat,
  includesAnyClipboardFormat
} from './clipboard-capture-freshness'
import {
  buildPhaseDiagnostics,
  summarizePhaseDurations,
  toPerfSeverity,
  trackPhase,
  trackPhaseAsync,
  type ClipboardPhaseDurations
} from './clipboard-phase-diagnostics'
import { createClipboardFreshnessState } from './clipboard-freshness'
import { isClipboardCaptureSuppressed } from './clipboard-capture-suppression'
import { parsePngDimensions } from './clipboard-reader'

async function buildClipboardThumbnailDataUrl(
  image: NativeImage,
  encodedPng: Buffer | null | undefined,
  width: number
): Promise<string> {
  if (encodedPng && parsePngDimensions(encodedPng)) {
    try {
      const thumbBuffer = await sharp(encodedPng)
        .resize({ width, withoutEnlargement: true })
        .png()
        .toBuffer()
      return `data:image/png;base64,${thumbBuffer.toString('base64')}`
    } catch {
      // Fall back to NativeImage resize when libvips rejects malformed PNG data.
    }
  }
  return image.resize({ width }).toDataURL()
}

const CLIPBOARD_META_QUEUE_LIMIT = 6
const CLIPBOARD_SLOW_THRESHOLD_MS = 200
const CLIPBOARD_COOLDOWN_TRIGGER_MS = 500
const CLIPBOARD_COOLDOWN_BASE_MS = 800
const CLIPBOARD_COOLDOWN_MAX_MS = 3000
const CLIPBOARD_POLL_TASK_ID = 'clipboard.monitor'

export interface ClipboardCapturePipelineOptions {
  getDatabase: () => LibSQLDatabase<typeof schema> | undefined
  getClipboardHelper: () => ClipboardHelper | undefined
  /**
   * Resolves the reader for a capture. A native reader reads off the main
   * thread; when it is unavailable an Electron (synchronous) reader is returned.
   * Called once per capture so every read within it uses one consistent source.
   */
  getReader: () => ClipboardReader
  getLastSuccessfulScanAt: () => number | null
  getLastImagePersistAt: () => number
  getTransport: () => ITuffTransportMain | null
  imagePersistence: ClipboardImagePersistence
  metaPersistence: ClipboardMetaPersistence
  rememberFreshness: (item: IClipboardItem, freshness: ClipboardFreshnessState) => void
  updateMemoryCache: (item: IClipboardItem) => void
  notifyTransportChange: () => void
  enqueueStageB: (job: { clipboardId: number; item: IClipboardItem; formats: string[] }) => void
  shouldLogMetaQueuePressure: (now: number) => boolean
  setLastSuccessfulScanAt: (value: number) => void
  setLastImagePersistAt: (value: number) => void
  setCooldownUntil: (value: number) => void
  setTaskMeta: (meta: Record<string, unknown>) => void
  /** 剪贴板分类与保留的用户设置。由持有 storage 的模块注入——这两条路径都在热路径上，
   * 而 storage 那个桶会把整个 transport（连同 `ipcMain`）一起拖进来。 */
  getClassificationSettings?: () => ClipboardClassificationSettings
  checkPluginPermission?: (pluginId: string, apiName: string, sdkapi?: number) => boolean
  logInfo: (message: string, data?: LogOptions) => void
  logWarn: (message: string, data?: LogOptions) => void
}

/**
 * 从剪贴板读到的内容本身。保留字段不在其中：它们是落库时由分类结果推导的，
 * 不是读出来的。
 */
type PendingClipboardItem = Omit<
  IClipboardItem,
  'timestamp' | 'id' | 'metadata' | 'meta' | 'retentionProtected' | 'retentionExpiresAt'
>

export class ClipboardCapturePipeline {
  constructor(private readonly options: ClipboardCapturePipelineOptions) {}

  /**
   * `options.observedAt` is given when a deferred capture runs: the change was noticed then, not
   * now, so the freshness base, the `observed_at` meta and the history `timestamp` carry it. The
   * scan itself is still dated by the clock.
   */
  public async process(
    source: ClipboardCaptureSource,
    options?: { observedAt?: number; hasLiveChangeSignal?: boolean }
  ): Promise<void> {
    // The app writes to the clipboard itself during selection capture. Those writes are not user
    // copies and must not reach the history (#769).
    if (isClipboardCaptureSuppressed()) {
      return
    }

    const helper = this.options.getClipboardHelper()
    // Database readiness gate only; the persist itself resolves its write
    // handle at enqueue time through metaPersistence.withDbWrite.
    if (!helper || !this.options.getDatabase()) {
      return
    }

    const dispose = enterPerfContext('Clipboard.check', { task: 'poll' })
    const startAt = performance.now()
    const phaseDurations: ClipboardPhaseDurations = {}
    const scanStartedAt = Date.now()
    const replayedAt =
      typeof options?.observedAt === 'number' && Number.isFinite(options.observedAt)
        ? Math.min(options.observedAt, scanStartedAt)
        : undefined
    const observedAt = replayedAt ?? scanStartedAt
    const previousScanAt = this.options.getLastSuccessfulScanAt()
    try {
      await this.captureAndPersist({
        helper,
        source,
        observedAt,
        replayed: replayedAt !== undefined,
        hasLiveChangeSignal: options?.hasLiveChangeSignal === true,
        previousScanAt,
        phaseDurations
      })
    } finally {
      this.options.setLastSuccessfulScanAt(scanStartedAt)
      this.recordCompletionDiagnostics({
        startAt,
        phaseDurations
      })
      dispose()
    }
  }

  private async captureAndPersist({
    helper,
    source,
    observedAt,
    replayed,
    hasLiveChangeSignal,
    previousScanAt,
    phaseDurations
  }: {
    helper: ClipboardHelper
    source: ClipboardCaptureSource
    observedAt: number
    /** `observedAt` is the time a deferred change was noticed, so the history row is stamped with it. */
    replayed: boolean
    /** True when a live OS `native-watch` signal merged into a concurrent baseline check. */
    hasLiveChangeSignal: boolean
    previousScanAt: number | null
    phaseDurations: ClipboardPhaseDurations
  }): Promise<void> {
    // One reader per capture keeps the single-reader invariant (no two readers
    // disagreeing) while the reads run off the main thread when native — so a
    // large clipboard image no longer freezes the main-process event loop.
    const reader = this.options.getReader()
    await trackPhaseAsync(phaseDurations, 'helper.bootstrap', () => helper.bootstrapAsync(reader))

    const formats = trackPhase(phaseDurations, 'clipboard.availableFormats', () => {
      return clipboard.availableFormats()
    })
    if (formats.length === 0) {
      return
    }
    if (hasConcealedOrTransientClipboardFormat(formats)) {
      return
    }

    const sortedFormats = trackPhase(phaseDurations, 'signature.sortFormats', () => {
      return [...formats].sort()
    })
    const formatsKey = trackPhase(phaseDurations, 'signature.formatsKey', () => {
      return sortedFormats.join(',')
    })
    const hasFileFormats = helper.hasFileFormats(formats)
    const hasImageFormats = hasClipboardImageFormat(formats)
    const hasTextFormats = includesAnyClipboardFormat(formats, CLIPBOARD_TEXT_FORMATS)
    const hasHtmlFormats = includesAnyClipboardFormat(formats, CLIPBOARD_HTML_FORMATS)
    let prefetchedText: string | undefined
    let prefetchedHtml: string | undefined
    let prefetchedFiles: string[] | undefined
    let prefetchedImage: NativeImage | null | undefined
    let prefetchedPng: Buffer | null = null

    const readPrefetchedText = async (): Promise<string> => {
      if (prefetchedText !== undefined) return prefetchedText
      prefetchedText = await trackPhaseAsync(phaseDurations, 'clipboard.readText', () =>
        reader.readText()
      )
      return prefetchedText
    }

    const readPrefetchedHtml = async (): Promise<string> => {
      if (prefetchedHtml !== undefined) return prefetchedHtml
      prefetchedHtml = await trackPhaseAsync(phaseDurations, 'clipboard.readHTML', () =>
        reader.readHtml()
      )
      return prefetchedHtml
    }

    const readPrefetchedFiles = async (): Promise<string[]> => {
      if (prefetchedFiles !== undefined) return prefetchedFiles
      prefetchedFiles = await trackPhaseAsync(phaseDurations, 'clipboard.readFiles', () =>
        reader.readFiles()
      )
      return prefetchedFiles
    }

    const readPrefetchedImage = async (): Promise<NativeImage | null> => {
      if (prefetchedImage !== undefined) return prefetchedImage
      if (!hasImageFormats) {
        prefetchedImage = null
        return prefetchedImage
      }
      prefetchedImage = await trackPhaseAsync(phaseDurations, 'clipboard.readImage', async () => {
        if (!reader.readImageWithEncoded) return await reader.readImage()
        const read = await reader.readImageWithEncoded()
        prefetchedPng = read?.png ?? null
        return read?.image ?? null
      })
      return prefetchedImage
    }

    const quickTextSignature = hasTextFormats
      ? await trackPhaseAsync(phaseDurations, 'signature.textQuick', async () =>
          helper.getTextQuickSignature(await readPrefetchedText())
        )
      : '0:0'
    const quickFilesSignature = hasFileFormats
      ? await trackPhaseAsync(phaseDurations, 'signature.filesQuick', async () =>
          helper.getFilesQuickSignature(await readPrefetchedFiles())
        )
      : '0:0'
    const quickImageSignature = hasImageFormats
      ? await trackPhaseAsync(phaseDurations, 'signature.imageQuick', async () =>
          helper.getImageQuickSignature(await readPrefetchedImage(), prefetchedPng)
        )
      : ''
    const quickHash = trackPhase(phaseDurations, 'signature.hashBuild', () => {
      return `${formatsKey}|t:${quickTextSignature}|f:${quickFilesSignature}|i:${quickImageSignature}`
    })

    const shouldCaptureCoreBoxBaselineImage =
      source === 'corebox-show-baseline' &&
      this.options.getLastImagePersistAt() === 0 &&
      hasImageFormats &&
      (await readPrefetchedImage()) !== null
    const sameFormats = helper.lastFormats.length > 0 && helper.lastFormatsKey === formatsKey
    const isUnchangedSignature = sameFormats && helper.lastChangeHash === quickHash
    if (isUnchangedSignature && !shouldCaptureCoreBoxBaselineImage) {
      return
    }

    helper.lastFormats = sortedFormats
    helper.lastFormatsKey = formatsKey
    helper.lastChangeHash = quickHash

    const metaEntries: ClipboardMetaEntry[] = [
      { key: 'formats', value: formats },
      { key: 'capture_source', value: source },
      { key: 'observed_at', value: observedAt }
    ]
    let item: PendingClipboardItem | null = null
    let imageChanged = false
    let cachedImage: NativeImage | null = hasImageFormats ? await readPrefetchedImage() : null

    if (hasFileFormats) {
      const files = await readPrefetchedFiles()
      item = await this.tryBuildFilesItem({
        helper,
        files,
        cachedImage,
        encodedPng: prefetchedPng,
        phaseDurations,
        metaEntries
      })
    }

    if (!item && cachedImage) {
      const imageItem = await this.tryBuildImageItem({
        helper,
        image: cachedImage,
        encodedPng: prefetchedPng,
        force: shouldCaptureCoreBoxBaselineImage,
        phaseDurations,
        metaEntries
      })
      cachedImage = imageItem.cachedImage
      item = imageItem.item
      imageChanged = imageItem.changed
    }

    if (!item && hasTextFormats) {
      item = await this.tryBuildTextItem({
        helper,
        hasHtmlFormats,
        readPrefetchedText,
        readPrefetchedHtml,
        phaseDurations,
        metaEntries
      })
    }

    if (!item) {
      return
    }

    const { metaObject, retentionClass } = this.buildMetaObject({
      item,
      metaEntries,
      source,
      observedAt,
      previousScanAt,
      phaseDurations
    })
    const usedUnchangedBaselineImageFallback =
      isUnchangedSignature || (item.type === 'image' && !imageChanged)
    const freshness = createClipboardFreshnessState({
      source,
      observedAt,
      previousScanAt,
      hasLiveChangeSignal: hasLiveChangeSignal && !usedUnchangedBaselineImageFallback
    })
    metaObject.auto_paste_eligible = freshness.eligible
    metaEntries.push({ key: 'auto_paste_eligible', value: freshness.eligible })

    const metadataPayload = trackPhase(phaseDurations, 'meta.stringify', () => {
      return Object.keys(metaObject).length > 0 ? JSON.stringify(metaObject) : null
    })
    const settings =
      this.options.getClassificationSettings?.() ?? DEFAULT_CLIPBOARD_CLASSIFICATION_SETTINGS
    const record = {
      ...item,
      metadata: metadataPayload,
      timestamp: replayed ? new Date(observedAt) : new Date(),
      // 保留策略清理侧早就写着 `COALESCE(retention_protected, 0) = 0`，列和索引也都建好了，
      // 但在这之前没有任何代码写过它——密钥和普通文本一样会在 90 天后被清掉。
      retentionProtected: settings.protectSecrets && retentionClass === 'secret',
      // 验证码一被粘贴就作废了，留满类别的 90 天等于让一个还能用的凭据在明文表里躺三个月。
      retentionExpiresAt:
        retentionClass === 'verification-code'
          ? new Date(Date.now() + settings.verificationCodeRetentionMs)
          : null
    }

    await this.yieldBeforePersist(phaseDurations)

    const persisted = await this.persistRecord({
      item,
      record,
      phaseDurations
    })
    if (!persisted) {
      return
    }

    persisted.meta = metaObject
    this.options.rememberFreshness(persisted, freshness)
    if (persisted.type === 'image') {
      this.options.setLastImagePersistAt(Date.now())
    }

    if (persisted.id) {
      this.persistMetaAndEnqueueStageB({
        persisted,
        metaObject,
        metaEntries,
        formats
      })
    }

    this.options.updateMemoryCache(persisted)
    this.options.notifyTransportChange()
    this.forwardClipboardChangeToPlugin(persisted)
  }

  private async tryBuildFilesItem({
    helper,
    files,
    cachedImage,
    encodedPng,
    phaseDurations,
    metaEntries
  }: {
    helper: ClipboardHelper
    files: string[]
    cachedImage: NativeImage | null
    encodedPng?: Buffer | null
    phaseDurations: ClipboardPhaseDurations
    metaEntries: ClipboardMetaEntry[]
  }): Promise<PendingClipboardItem | null> {
    if (!trackPhase(phaseDurations, 'diff.files', () => helper.didFilesChange(files))) {
      return null
    }

    const serialized = trackPhase(phaseDurations, 'files.serialize', () => JSON.stringify(files))
    let thumbnail: string | undefined
    let imageSize: { width: number; height: number } | undefined

    if (cachedImage) {
      const currentImage = cachedImage
      trackPhase(phaseDurations, 'image.prime', () => {
        helper.primeImage(currentImage, encodedPng)
      })
      imageSize = trackPhase(phaseDurations, 'image.size', () => currentImage.getSize())
      thumbnail = await trackPhaseAsync(phaseDurations, 'image.thumbnail', () =>
        buildClipboardThumbnailDataUrl(currentImage, encodedPng, 128)
      )
      this.options.logInfo('File with thumbnail detected', {
        meta: { width: imageSize.width, height: imageSize.height }
      })
    } else {
      trackPhase(phaseDurations, 'image.prime', () => {
        helper.primeImage(null)
      })
    }

    trackPhase(phaseDurations, 'text.markEmpty', () => {
      helper.markText('')
    })
    metaEntries.push({ key: 'file_count', value: files.length })
    metaEntries.push({ key: 'has_sidecar_image', value: Boolean(thumbnail) })
    if (imageSize) {
      metaEntries.push({ key: 'image_size', value: imageSize })
    }
    return {
      type: 'files',
      content: serialized,
      thumbnail
    }
  }

  private async tryBuildImageItem({
    helper,
    image,
    encodedPng,
    force,
    phaseDurations,
    metaEntries
  }: {
    helper: ClipboardHelper
    image: NativeImage
    /** PNG bytes the reader already had for `image`; skips the main-thread re-encode. */
    encodedPng?: Buffer | null
    force?: boolean
    phaseDurations: ClipboardPhaseDurations
    metaEntries: ClipboardMetaEntry[]
  }): Promise<{
    item: PendingClipboardItem | null
    cachedImage: NativeImage | null
    changed: boolean
  }> {
    const changed = trackPhase(phaseDurations, 'diff.image', () =>
      helper.didImageChange(image, encodedPng)
    )
    if (!force && !changed) {
      return { item: null, cachedImage: image, changed: false }
    }

    trackPhase(phaseDurations, 'text.markEmpty', () => {
      helper.markText('')
    })
    const size = trackPhase(phaseDurations, 'image.size', () => image.getSize())
    metaEntries.push({ key: 'image_size', value: size })

    const thumbnail = await trackPhaseAsync(phaseDurations, 'image.thumbnail', () =>
      buildClipboardThumbnailDataUrl(image, encodedPng, 128)
    )

    await trackPhaseAsync(
      phaseDurations,
      'eventLoop.yieldBeforeImageEncode',
      async () =>
        await new Promise<void>((resolve) => {
          setImmediate(resolve)
        })
    )

    const png = encodedPng
      ? trackPhase(phaseDurations, 'image.reusePng', () => encodedPng)
      : trackPhase(phaseDurations, 'image.encodePng', () => image.toPNG())
    const stored = await trackPhaseAsync(phaseDurations, 'image.persistTempFile', async () => {
      return await this.options.imagePersistence.createClipboardImageFile(png)
    })
    metaEntries.push({ key: 'image_file_path', value: stored.path })
    metaEntries.push({ key: 'image_file_size', value: stored.sizeBytes })
    return {
      cachedImage: null,
      changed,
      item: {
        type: 'image',
        content: stored.path,
        thumbnail
      }
    }
  }

  private async tryBuildTextItem({
    helper,
    hasHtmlFormats,
    readPrefetchedText,
    readPrefetchedHtml,
    phaseDurations,
    metaEntries
  }: {
    helper: ClipboardHelper
    hasHtmlFormats: boolean
    readPrefetchedText: () => Promise<string>
    readPrefetchedHtml: () => Promise<string>
    phaseDurations: ClipboardPhaseDurations
    metaEntries: ClipboardMetaEntry[]
  }): Promise<PendingClipboardItem | null> {
    const text = await readPrefetchedText()
    if (!trackPhase(phaseDurations, 'diff.text', () => helper.didTextChange(text))) {
      return null
    }

    const html = hasHtmlFormats ? await readPrefetchedHtml() : ''
    metaEntries.push({ key: 'text_length', value: text.length })
    if (html) {
      metaEntries.push({ key: 'html_length', value: html.length })
    }
    return {
      type: 'text',
      content: text,
      rawContent: html || null
    }
  }

  private buildMetaObject({
    item,
    metaEntries,
    phaseDurations
  }: {
    item: PendingClipboardItem
    metaEntries: ClipboardMetaEntry[]
    source: ClipboardCaptureSource
    observedAt: number
    previousScanAt: number | null
    phaseDurations: ClipboardPhaseDurations
  }): { metaObject: Record<string, unknown>; retentionClass: ClipboardRetentionClass } {
    // 一次判定同时给出标签和保留档位。分两次调用会让「界面上标着 API 密钥」和
    // 「这一行被标成永不删除」有机会说不一样的话。
    //
    // `sourceApp` 此刻还没有——它由 stage-B 补齐——所以验证码的第三条判据
    // （来自短信 / 邮件应用的裸数字）在这里不成立，只有带前缀和带关键词的能命中。
    const settings =
      this.options.getClassificationSettings?.() ?? DEFAULT_CLIPBOARD_CLASSIFICATION_SETTINGS
    const classification = trackPhase(phaseDurations, 'tags.detect', () =>
      classifyClipboardContent({
        type: item.type,
        content: item.content,
        rawContent: item.rawContent ?? null,
        customKeyPrefixes: settings.customKeyPrefixes
      })
    )
    const tags = classification.tags
    if (tags.length > 0) {
      metaEntries.push({ key: 'tags', value: tags })
      metaEntries.push({ key: 'tag_search_terms', value: getClipboardTagSearchTerms(tags) })
      for (const tag of tags) {
        metaEntries.push({ key: 'tag', value: tag })
      }
    }

    const metaObject: Record<string, unknown> = {}
    for (const { key, value } of metaEntries) {
      if (value === undefined) continue
      if (key === 'tag') continue
      metaObject[key] = value
    }
    return { metaObject, retentionClass: classification.retentionClass }
  }

  private async yieldBeforePersist(phaseDurations: ClipboardPhaseDurations): Promise<void> {
    await trackPhaseAsync(
      phaseDurations,
      'eventLoop.yieldBeforePersist',
      async () =>
        await new Promise<void>((resolve) => {
          setImmediate(resolve)
        })
    )
  }

  private async persistRecord({
    item,
    record,
    phaseDurations
  }: {
    item: PendingClipboardItem
    record: PendingClipboardItem & { metadata: string | null; timestamp: Date }
    phaseDurations: ClipboardPhaseDurations
  }): Promise<IClipboardItem | null> {
    const persistContext = enterPerfContext('Clipboard.persist', { type: item.type })
    const persistStart = performance.now()
    let inserted: IClipboardItem[] = []
    try {
      const queueStats = dbWriteScheduler.getStats()
      inserted = await trackPhaseAsync(phaseDurations, 'db.persistInsert', async () => {
        return await this.options.metaPersistence.withDbWrite('clipboard.persist', (db) =>
          db.insert(clipboardHistory).values(record).returning()
        )
      })
      const persistDuration = performance.now() - persistStart
      if (persistDuration > 200) {
        const contentLength = typeof item.content === 'string' ? item.content.length : 0
        const thumbnailLength = typeof item.thumbnail === 'string' ? item.thumbnail.length : 0
        this.options.logWarn('Clipboard persist slow', {
          meta: {
            durationMs: Math.round(persistDuration),
            type: item.type,
            queued: queueStats.queued,
            processing: queueStats.processing,
            currentTaskLabel: queueStats.currentTaskLabel,
            contentLength,
            thumbnailLength
          }
        })
      }
    } finally {
      persistContext()
    }
    return inserted.length > 0 ? (inserted[0] as IClipboardItem) : null
  }

  private persistMetaAndEnqueueStageB({
    persisted,
    metaObject,
    metaEntries,
    formats
  }: {
    persisted: IClipboardItem
    metaObject: Record<string, unknown>
    metaEntries: ClipboardMetaEntry[]
    formats: string[]
  }): void {
    if (!persisted.id) return

    const queueStats = dbWriteScheduler.getStats()
    if (queueStats.queued >= CLIPBOARD_META_QUEUE_LIMIT) {
      const now = Date.now()
      if (this.options.shouldLogMetaQueuePressure(now)) {
        this.options.logWarn('Clipboard meta skipped (queue pressure)', {
          meta: { queued: queueStats.queued }
        })
      }
    } else {
      this.options.metaPersistence.persistMetaEntriesSafely(persisted.id, metaObject, metaEntries, {
        dropPolicy: 'drop',
        maxQueueWaitMs: 10_000
      })
    }
    this.options.enqueueStageB({
      clipboardId: persisted.id,
      item: persisted,
      formats
    })
  }

  private forwardClipboardChangeToPlugin(persisted: IClipboardItem): void {
    const ports = getClipboardPorts()
    const coreBoxPort = ports.coreBox
    const activePlugin = coreBoxPort.getAttachedPlugin()
    if (
      !activePlugin?._uniqueChannelKey ||
      !coreBoxPort.shouldForwardClipboardChange(persisted.type)
    ) {
      return
    }

    const sdkapi = ports.plugin.getPluginSdkApi(activePlugin.name)
    if (!this.options.checkPluginPermission?.(activePlugin.name, 'clipboard:read', sdkapi)) {
      return
    }

    this.options
      .getTransport()
      ?.sendToPlugin(activePlugin.name, CoreBoxEvents.clipboard.change, { item: persisted })
      .catch((error) => {
        this.options.logWarn('Failed to notify plugin UI view about clipboard change', { error })
      })
  }

  private recordCompletionDiagnostics({
    startAt,
    phaseDurations
  }: {
    startAt: number
    phaseDurations: ClipboardPhaseDurations
  }): void {
    const duration = performance.now() - startAt
    const roundedDurationMs = Math.round(duration)
    const phaseSummaryMap = summarizePhaseDurations(phaseDurations)
    const phaseDiagnostics = buildPhaseDiagnostics(phaseDurations, roundedDurationMs)
    let cooldownMs = 0
    if (duration > CLIPBOARD_COOLDOWN_TRIGGER_MS) {
      cooldownMs = Math.min(
        CLIPBOARD_COOLDOWN_MAX_MS,
        Math.max(CLIPBOARD_COOLDOWN_BASE_MS, Math.round(duration))
      )
      this.options.setCooldownUntil(Date.now() + cooldownMs)
    } else {
      this.options.setCooldownUntil(0)
    }

    this.options.setTaskMeta({
      durationMs: roundedDurationMs,
      cooldownMs,
      slowestPhase: phaseDiagnostics.slowestPhase ?? 'none',
      slowestPhaseMs: phaseDiagnostics.slowestPhaseMs,
      phaseAlertLevel: phaseDiagnostics.phaseAlertLevel,
      phaseAlertCode: phaseDiagnostics.phaseAlertCode,
      phaseDurations: phaseSummaryMap
    })

    if (duration > CLIPBOARD_SLOW_THRESHOLD_MS) {
      const severity = toPerfSeverity(phaseDiagnostics.phaseAlertLevel)
      if (severity) {
        perfMonitor.recordMainReport({
          kind: 'clipboard.check.slow',
          eventName: phaseDiagnostics.phaseAlertCode,
          durationMs: roundedDurationMs,
          level: severity,
          meta: {
            cooldownMs,
            phaseAlertLevel: phaseDiagnostics.phaseAlertLevel,
            slowestPhase: phaseDiagnostics.slowestPhase ?? 'none',
            slowestPhaseMs: phaseDiagnostics.slowestPhaseMs
          }
        })
      }
      this.options.logWarn('Clipboard check slow', {
        meta: {
          durationMs: roundedDurationMs,
          cooldownMs,
          ...phaseDiagnostics
        }
      })
    }
  }
}

export { CLIPBOARD_POLL_TASK_ID }
