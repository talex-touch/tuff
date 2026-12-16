import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import type {
  IntelligenceInvokeOptions,
  IntelligenceInvokeResult,
  IntelligenceTranslatePayload,
  IntelligenceUsageInfo,
  IntelligenceVisionImageSource,
  IntelligenceVisionOcrBlock,
  IntelligenceVisionOcrPayload,
  IntelligenceVisionOcrResult
} from '@talex-touch/tuff-intelligence'
import { getNativeOcrSupport } from '@talex-touch/tuff-native'
import { isSystemTranslationAvailable } from '@talex-touch/tuff-native/translation'
import { getCoreNativeOcrSupport } from '../ocr/linux-tesseract-ocr'
import { isUsageLimitError } from './usage-ledger/usage-limits'

const OCR_TRANSLATE_LRU_MAX_ENTRIES = 64
const OCR_TRANSLATE_LRU_TTL_MS = 5 * 60 * 1000

interface CachedOcrTranslateEntry {
  readonly result: OcrTranslateFallbackResult
  readonly cachedAt: number
}

// Scoped by invoker + provider-manager identity so production shares a persistent bounded LRU
// cache while tests with fresh managers/invokers never leak cache entries across test cases.
let cacheEpoch = 0
const scopedOcrTranslateCaches = new WeakMap<
  object,
  { epoch: number; entries: Map<string, CachedOcrTranslateEntry> }
>()

export function clearOcrTranslateFallbackCache(): void {
  cacheEpoch += 1
}

async function resolveCacheScopeObject(invoker: OcrTranslateFallbackInvoker): Promise<object> {
  try {
    const sdkModule = await import('./intelligence-sdk')
    if (invoker === sdkModule.tuffIntelligence) {
      return sdkModule.getIntelligenceProviderManager() as object
    }
  } catch {
    // Fall back to invoker identity when provider manager is unavailable.
  }
  return invoker as object
}

function getScopedLruMap(scope: object): Map<string, CachedOcrTranslateEntry> {
  const existing = scopedOcrTranslateCaches.get(scope)
  if (existing && existing.epoch === cacheEpoch) {
    return existing.entries
  }
  const fresh = new Map<string, CachedOcrTranslateEntry>()
  scopedOcrTranslateCaches.set(scope, { epoch: cacheEpoch, entries: fresh })
  return fresh
}

async function computeImageSourceHash(
  source: IntelligenceVisionImageSource
): Promise<string | null> {
  if (source.type === 'data-url' && typeof source.dataUrl === 'string') {
    return createHash('sha256').update('data-url:').update(source.dataUrl).digest('hex')
  }
  if (source.type === 'base64' && typeof source.base64 === 'string') {
    return createHash('sha256').update('base64:').update(source.base64).digest('hex')
  }
  if (source.type === 'file' && typeof source.filePath === 'string') {
    try {
      const st = await stat(source.filePath, { bigint: true })
      return createHash('sha256')
        .update(
          `file:${source.filePath}:${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`
        )
        .digest('hex')
    } catch {
      return null
    }
  }
  return null
}

function buildOcrTranslateCacheKey(params: {
  imageHash: string
  targetLang: string
  sourceLang?: string
  languageHints?: string[]
  includeLayout?: boolean
  prompt?: string
  preferredOcrProviderId?: string
  preferredTranslateProviderId?: string
  allowConfiguredFallback: boolean
  localOcrReady: boolean
  localTranslationReady: boolean
  enabledOcrProviders: string[]
  boundOcrProviders: string[]
  enabledTranslateProviders: string[]
  boundTranslateProviders: string[]
}): string {
  return JSON.stringify([
    params.imageHash,
    params.targetLang,
    params.sourceLang ?? '',
    params.languageHints ?? [],
    Boolean(params.includeLayout),
    params.prompt ?? '',
    params.preferredOcrProviderId ?? '',
    params.preferredTranslateProviderId ?? '',
    params.allowConfiguredFallback,
    params.localOcrReady,
    params.localTranslationReady,
    params.enabledOcrProviders,
    params.boundOcrProviders,
    params.enabledTranslateProviders,
    params.boundTranslateProviders
  ])
}

function getCachedTranslation(
  cache: Map<string, CachedOcrTranslateEntry>,
  key: string
): OcrTranslateFallbackResult | null {
  const entry = cache.get(key)
  if (!entry) return null
  if (Date.now() - entry.cachedAt > OCR_TRANSLATE_LRU_TTL_MS) {
    cache.delete(key)
    return null
  }
  // Refresh LRU recency
  cache.delete(key)
  cache.set(key, entry)
  return entry.result
}

function setCachedTranslation(
  cache: Map<string, CachedOcrTranslateEntry>,
  key: string,
  result: OcrTranslateFallbackResult
): void {
  if (cache.has(key)) {
    cache.delete(key)
  }
  cache.set(key, { result, cachedAt: Date.now() })
  while (cache.size > OCR_TRANSLATE_LRU_MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
}

/** Mirrors `INTERNAL_SYSTEM_OCR_PROVIDER_ID` without importing `intelligence-config` directly. */
export const LOCAL_SYSTEM_OCR_PROVIDER_ID = 'local-system-ocr'
export const LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID = 'local-system-translation'
export const OCR_TRANSLATE_FALLBACK_MODE = 'ocr-text-fallback' as const
export const OCR_TRANSLATE_CAPABILITY_ROUTE = 'vision.ocr->text.translate' as const

export type OcrTranslateFallbackStage = 'input' | 'quota' | 'abort' | 'ocr' | 'translate'

export type OcrTranslateFallbackErrorCode =
  | 'OCR_UNAVAILABLE'
  | 'EMPTY_OCR_TEXT'
  | 'TRANSLATION_FAILED'
  | 'INTELLIGENCE_OPERATION_CANCELLED'
  | 'QUOTA_EXCEEDED'

export class OcrTranslateFallbackError extends Error {
  readonly code: OcrTranslateFallbackErrorCode
  readonly stage: OcrTranslateFallbackStage

  constructor(
    code: OcrTranslateFallbackErrorCode,
    message: string,
    stage: OcrTranslateFallbackStage,
    cause?: unknown
  ) {
    super(message, cause !== undefined ? { cause } : undefined)
    this.name = 'OcrTranslateFallbackError'
    this.code = code
    this.stage = stage
  }
}

export interface OcrTranslateFallbackPayload {
  source: IntelligenceVisionImageSource
  targetLang: string
  sourceLang?: string
  languageHints?: string[]
  includeLayout?: boolean
  prompt?: string
  metadata?: Record<string, unknown>
}

export interface OcrTranslateFallbackInvoker {
  invoke<T = unknown>(
    capabilityId: 'vision.ocr' | 'text.translate',
    payload: IntelligenceVisionOcrPayload | IntelligenceTranslatePayload,
    options?: IntelligenceInvokeOptions & { readonly signal?: AbortSignal }
  ): Promise<IntelligenceInvokeResult<T>>
  checkQuota?(
    caller?: string,
    estimatedTokens?: number,
    signal?: AbortSignal
  ): Promise<{ allowed: boolean; reason?: string }>
  getBoundProviderIds?(capabilityId: 'vision.ocr' | 'text.translate'): string[]
}

export interface OcrTranslateFallbackOptions {
  caller?: string
  preferredOcrProviderId?: string
  preferredTranslateProviderId?: string
  /**
   * Controls automatic fallback to configured/cloud providers across BOTH local-unavailable and
   * local-failure branches for both OCR and translation.
   *
   * When `false`, configured/cloud fallback is blocked in both branches unless an explicit
   * `preferredOcrProviderId` / `preferredTranslateProviderId` is provided. Defaults to `true`.
   */
  allowConfiguredFallback?: boolean
  signal?: AbortSignal
  metadata?: Record<string, unknown>
  sdk?: OcrTranslateFallbackInvoker
  isLocalOcrAvailable?: () => boolean
  isLocalTranslationAvailable?: () => boolean
  listEnabledProvidersForCapability?: (capabilityId: 'vision.ocr' | 'text.translate') => string[]
  /**
   * Optional priority-ordered list of enabled provider bindings on the capability (`vision.ocr` /
   * `text.translate`). When non-empty, automatic fallback is restricted to these bound providers.
   */
  listBoundProvidersForCapability?: (capabilityId: 'vision.ocr' | 'text.translate') => string[]
}

export interface OcrTranslateFallbackResult {
  sourceText: string
  translatedText: string
  blocks?: IntelligenceVisionOcrBlock[]
  language?: string
  ocrProvider: string
  ocrModel: string
  translateProvider: string
  translateModel: string
  ocrTraceId: string
  translateTraceId: string
  usage: IntelligenceUsageInfo
  latency: number
  metadata: {
    translationMode: typeof OCR_TRANSLATE_FALLBACK_MODE
    layoutPreserved: false
    capabilityRoute: typeof OCR_TRANSLATE_CAPABILITY_ROUTE
    caller?: string
    usedLocalSystemOcr: boolean
    usedLocalSystemTranslation: boolean
    [key: string]: unknown
  }
}

function defaultIsLocalOcrAvailable(): boolean {
  if (process.env.TUFF_DISABLE_NATIVE_OCR === '1') {
    return false
  }
  try {
    return Boolean(getCoreNativeOcrSupport({ getNativeSupport: getNativeOcrSupport })?.supported)
  } catch {
    return false
  }
}

function defaultIsLocalTranslationAvailable(): boolean {
  try {
    return isSystemTranslationAvailable()
  } catch {
    return false
  }
}

function readErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return ''
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : ''
}

function readErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true
  if (!error || typeof error !== 'object') return false
  const code = readErrorCode(error)
  const name = (error as { name?: unknown }).name
  return (
    code === 'INTELLIGENCE_OPERATION_CANCELLED' ||
    name === 'IntelligenceOperationCancelledError' ||
    name === 'AbortError' ||
    readErrorMessage(error).includes('INTELLIGENCE_OPERATION_CANCELLED')
  )
}

function isQuotaError(error: unknown): boolean {
  if (isUsageLimitError(error)) return true
  const code = readErrorCode(error)
  if (
    code === 'QUOTA_EXCEEDED' ||
    code === 'INTELLIGENCE_USAGE_LIMIT_EXCEEDED' ||
    code === 'QUOTA_CHECK_UNAVAILABLE'
  ) {
    return true
  }
  const message = readErrorMessage(error)
  return /quota exceeded|usage limit/i.test(message)
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new OcrTranslateFallbackError(
      'INTELLIGENCE_OPERATION_CANCELLED',
      'INTELLIGENCE_OPERATION_CANCELLED',
      'abort'
    )
  }
}

function rethrowNonRecoverableStageError(
  error: unknown,
  stage: 'ocr' | 'translate',
  signal?: AbortSignal
): void {
  if (isAbortError(error, signal)) {
    throw new OcrTranslateFallbackError(
      'INTELLIGENCE_OPERATION_CANCELLED',
      'INTELLIGENCE_OPERATION_CANCELLED',
      'abort',
      error
    )
  }
  if (isQuotaError(error)) {
    throw new OcrTranslateFallbackError(
      'QUOTA_EXCEEDED',
      readErrorMessage(error) || 'Quota exceeded',
      stage,
      error
    )
  }
}

async function resolveDefaultInvoker(
  provided?: OcrTranslateFallbackInvoker
): Promise<OcrTranslateFallbackInvoker> {
  if (provided) return provided
  const sdkModule = await import('./intelligence-sdk')
  return sdkModule.tuffIntelligence
}

async function defaultListEnabledProviders(
  capabilityId: 'vision.ocr' | 'text.translate'
): Promise<string[]> {
  try {
    const sdkModule = await import('./intelligence-sdk')
    const manager = sdkModule.getIntelligenceProviderManager()
    return manager
      .getEnabled()
      .filter((provider) => {
        const config = provider.getConfig()
        return (
          config.enabled &&
          (!config.capabilities ||
            config.capabilities.length === 0 ||
            config.capabilities.includes(capabilityId))
        )
      })
      .map((provider) => provider.getConfig().id)
  } catch {
    return []
  }
}

async function defaultListBoundProviders(
  invoker: OcrTranslateFallbackInvoker,
  capabilityId: 'vision.ocr' | 'text.translate'
): Promise<string[]> {
  if (typeof invoker.getBoundProviderIds === 'function') {
    try {
      return invoker.getBoundProviderIds(capabilityId)
    } catch {
      return []
    }
  }
  try {
    const sdkModule = await import('./intelligence-sdk')
    return sdkModule.tuffIntelligence.getBoundProviderIds(capabilityId)
  } catch {
    return []
  }
}

function resolvePrimaryLanguageHint(hints: string[] | undefined): string | undefined {
  if (!Array.isArray(hints)) return undefined
  for (const hint of hints) {
    if (typeof hint === 'string') {
      const trimmed = hint.trim()
      if (trimmed) return trimmed
    }
  }
  return undefined
}

interface FallbackStageOutcome<TResult> {
  result: IntelligenceInvokeResult<TResult>
  selectedChannel: string
  usedLocalSystem: boolean
}

async function runFallbackStage<TResult>(params: {
  stage: 'ocr' | 'translate'
  localProviderId: string
  preferredProviderId?: string
  localReady: boolean
  enabledProviders: string[]
  boundProviders: string[]
  allowConfiguredFallback: boolean
  unavailableCode: 'OCR_UNAVAILABLE' | 'TRANSLATION_FAILED'
  unavailableMessage: string
  signal?: AbortSignal
  invokeStage: (
    extraOptions: Partial<IntelligenceInvokeOptions>
  ) => Promise<IntelligenceInvokeResult<TResult>>
}): Promise<FallbackStageOutcome<TResult>> {
  const {
    stage,
    localProviderId,
    preferredProviderId,
    localReady,
    enabledProviders,
    boundProviders,
    allowConfiguredFallback,
    unavailableCode,
    unavailableMessage,
    signal,
    invokeStage
  } = params

  if (preferredProviderId) {
    const result = await invokeStage({ preferredProviderId })
    return {
      result,
      selectedChannel: preferredProviderId,
      usedLocalSystem: preferredProviderId === localProviderId
    }
  }

  const hasExplicitBindings = boundProviders.length > 0
  const boundEnabledProviders = hasExplicitBindings
    ? boundProviders.filter((id) => enabledProviders.length === 0 || enabledProviders.includes(id))
    : enabledProviders
  const fallbackProviders = boundEnabledProviders.filter((id) => id !== localProviderId)

  const invokeConfiguredFallback = async (
    priorError?: unknown
  ): Promise<FallbackStageOutcome<TResult>> => {
    if (!allowConfiguredFallback) {
      if (priorError !== undefined) throw priorError
      throw new OcrTranslateFallbackError(unavailableCode, unavailableMessage, stage)
    }
    if (hasExplicitBindings || enabledProviders.length > 0) {
      if (fallbackProviders.length === 0) {
        if (priorError !== undefined) throw priorError
        throw new OcrTranslateFallbackError(unavailableCode, unavailableMessage, stage)
      }
      const result = await invokeStage({ allowedProviderIds: fallbackProviders })
      return {
        result,
        selectedChannel: fallbackProviders.length === 1 ? fallbackProviders[0]! : result.provider,
        usedLocalSystem: false
      }
    }
    const result = await invokeStage({})
    return {
      result,
      selectedChannel: result.provider,
      usedLocalSystem: false
    }
  }

  if (localReady) {
    try {
      const result = await invokeStage({ preferredProviderId: localProviderId })
      return {
        result,
        selectedChannel: localProviderId,
        usedLocalSystem: true
      }
    } catch (localError) {
      rethrowNonRecoverableStageError(localError, stage, signal)
      return await invokeConfiguredFallback(localError)
    }
  }

  return await invokeConfiguredFallback()
}

function resolveCaller(
  payload: OcrTranslateFallbackPayload,
  options: OcrTranslateFallbackOptions
): string | undefined {
  const candidates = [options.caller, options.metadata?.caller, payload.metadata?.caller]
  for (const candidate of candidates) {
    if (typeof candidate === 'string') {
      const trimmed = candidate.trim()
      if (trimmed) return trimmed
    }
  }
  return undefined
}

function buildStageMetadata(
  baseMetadata: Record<string, unknown>,
  caller: string | undefined,
  stage: 'ocr' | 'translate'
): Record<string, unknown> {
  return {
    ...baseMetadata,
    ...(caller ? { caller } : {}),
    translationMode: OCR_TRANSLATE_FALLBACK_MODE,
    layoutPreserved: false,
    capabilityRoute: OCR_TRANSLATE_CAPABILITY_ROUTE,
    fallbackStage: stage
  }
}

function extractOcrText(result: IntelligenceVisionOcrResult | undefined): string {
  if (!result || typeof result !== 'object') return ''
  if (typeof result.text === 'string' && result.text.trim()) {
    return result.text.trim()
  }
  if (Array.isArray(result.blocks)) {
    return result.blocks
      .map((block) => (typeof block?.text === 'string' ? block.text.trim() : ''))
      .filter(Boolean)
      .join('\n')
      .trim()
  }
  return ''
}

function estimateTextTokens(text: string): number {
  const normalized = text.trim()
  if (!normalized) return 0
  return Math.max(1, Math.ceil(normalized.length / 4))
}

function mergeUsage(
  first: IntelligenceUsageInfo | undefined,
  second: IntelligenceUsageInfo | undefined
): IntelligenceUsageInfo {
  const promptTokens = (first?.promptTokens ?? 0) + (second?.promptTokens ?? 0)
  const completionTokens = (first?.completionTokens ?? 0) + (second?.completionTokens ?? 0)
  const totalTokens =
    (first?.totalTokens ?? 0) + (second?.totalTokens ?? 0) || promptTokens + completionTokens
  const cost =
    first?.cost !== undefined || second?.cost !== undefined
      ? (first?.cost ?? 0) + (second?.cost ?? 0)
      : undefined
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    ...(cost !== undefined ? { cost } : {})
  }
}

function isNonEmptyImageSource(source: IntelligenceVisionImageSource | undefined): boolean {
  if (!source || typeof source !== 'object') return false
  if (source.type === 'data-url')
    return typeof source.dataUrl === 'string' && source.dataUrl.trim().length > 0
  if (source.type === 'file')
    return typeof source.filePath === 'string' && source.filePath.trim().length > 0
  if (source.type === 'base64')
    return typeof source.base64 === 'string' && source.base64.trim().length > 0
  return false
}

async function enforceStageQuota(
  invoker: OcrTranslateFallbackInvoker,
  caller: string | undefined,
  estimatedTokens: number,
  stage: 'ocr' | 'translate',
  signal?: AbortSignal
): Promise<void> {
  if (!caller || typeof invoker.checkQuota !== 'function') {
    return
  }
  try {
    const decision = await invoker.checkQuota(caller, estimatedTokens, signal)
    throwIfAborted(signal)
    if (!decision.allowed) {
      throw new OcrTranslateFallbackError(
        'QUOTA_EXCEEDED',
        decision.reason || 'Quota exceeded',
        stage
      )
    }
  } catch (error) {
    if (error instanceof OcrTranslateFallbackError) throw error
    rethrowNonRecoverableStageError(error, stage, signal)
    throw new OcrTranslateFallbackError(
      'QUOTA_EXCEEDED',
      readErrorMessage(error) || 'Quota check failed',
      'quota',
      error
    )
  }
}

/**
 * Degraded image text translation chain composing `vision.ocr` -> `text.translate`.
 * Prefers local system providers (`local-system-ocr` -> `local-system-translation`) and
 * falls back to configured providers when local execution is unavailable or fails.
 * Always marks results with `translationMode: 'ocr-text-fallback'` and never claims
 * layout-preserving `image.translate.e2e`.
 */
export async function translateImageWithOcrFallback(
  payload: OcrTranslateFallbackPayload,
  options: OcrTranslateFallbackOptions = {}
): Promise<OcrTranslateFallbackResult> {
  const startTime = Date.now()
  const signal = options.signal
  throwIfAborted(signal)

  if (!isNonEmptyImageSource(payload?.source)) {
    throw new OcrTranslateFallbackError(
      'OCR_UNAVAILABLE',
      'Image source is required for OCR translation fallback',
      'input'
    )
  }

  const targetLang = typeof payload?.targetLang === 'string' ? payload.targetLang.trim() : ''
  if (!targetLang) {
    throw new OcrTranslateFallbackError(
      'TRANSLATION_FAILED',
      'Target language is required for OCR translation fallback',
      'input'
    )
  }

  const invoker = await resolveDefaultInvoker(options.sdk)
  const caller = resolveCaller(payload, options)
  const allowConfiguredFallback = options.allowConfiguredFallback !== false
  const mergedMetadata: Record<string, unknown> = {
    ...(payload.metadata ?? {}),
    ...(options.metadata ?? {})
  }
  delete mergedMetadata.translationMode
  delete mergedMetadata.layoutPreserved
  delete mergedMetadata.capabilityRoute
  delete mergedMetadata.fallbackStage
  if (mergedMetadata.capabilityId === 'image.translate.e2e') {
    delete mergedMetadata.capabilityId
  }

  const enabledOcrProviders = options.listEnabledProvidersForCapability
    ? options.listEnabledProvidersForCapability('vision.ocr')
    : await defaultListEnabledProviders('vision.ocr')
  const boundOcrProviders = options.listBoundProvidersForCapability
    ? options.listBoundProvidersForCapability('vision.ocr')
    : await defaultListBoundProviders(invoker, 'vision.ocr')
  const eligibleOcrProviders =
    boundOcrProviders.length > 0
      ? boundOcrProviders.filter(
          (id) => enabledOcrProviders.length === 0 || enabledOcrProviders.includes(id)
        )
      : enabledOcrProviders
  const explicitLocalOcr = options.isLocalOcrAvailable?.()
  const localOcrReady =
    explicitLocalOcr ??
    (boundOcrProviders.length > 0 || enabledOcrProviders.length > 0
      ? eligibleOcrProviders.includes(LOCAL_SYSTEM_OCR_PROVIDER_ID)
      : defaultIsLocalOcrAvailable())

  const enabledTranslateProviders = options.listEnabledProvidersForCapability
    ? options.listEnabledProvidersForCapability('text.translate')
    : await defaultListEnabledProviders('text.translate')
  const boundTranslateProviders = options.listBoundProvidersForCapability
    ? options.listBoundProvidersForCapability('text.translate')
    : await defaultListBoundProviders(invoker, 'text.translate')
  const eligibleTranslateProviders =
    boundTranslateProviders.length > 0
      ? boundTranslateProviders.filter(
          (id) => enabledTranslateProviders.length === 0 || enabledTranslateProviders.includes(id)
        )
      : enabledTranslateProviders
  const explicitLocalTranslation = options.isLocalTranslationAvailable?.()
  const localTranslationReady =
    explicitLocalTranslation ??
    (boundTranslateProviders.length > 0 || enabledTranslateProviders.length > 0
      ? eligibleTranslateProviders.includes(LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID)
      : defaultIsLocalTranslationAvailable())

  await enforceStageQuota(invoker, caller, 0, 'ocr', signal)

  const imageHash = await computeImageSourceHash(payload.source)
  const cacheScope = imageHash ? await resolveCacheScopeObject(invoker) : null
  const cacheMap = cacheScope ? getScopedLruMap(cacheScope) : null
  const cacheKey =
    imageHash && cacheMap
      ? buildOcrTranslateCacheKey({
          imageHash,
          targetLang,
          sourceLang: payload.sourceLang,
          languageHints: payload.languageHints,
          includeLayout: payload.includeLayout,
          prompt: payload.prompt,
          preferredOcrProviderId: options.preferredOcrProviderId,
          preferredTranslateProviderId: options.preferredTranslateProviderId,
          allowConfiguredFallback,
          localOcrReady,
          localTranslationReady,
          enabledOcrProviders,
          boundOcrProviders,
          enabledTranslateProviders,
          boundTranslateProviders
        })
      : null

  if (cacheMap && cacheKey) {
    const cached = getCachedTranslation(cacheMap, cacheKey)
    if (cached) {
      throwIfAborted(signal)
      return {
        ...cached,
        latency: Date.now() - startTime,
        metadata: {
          ...cached.metadata,
          ...mergedMetadata,
          ...(caller ? { caller } : {}),
          translationMode: OCR_TRANSLATE_FALLBACK_MODE,
          layoutPreserved: false,
          capabilityRoute: OCR_TRANSLATE_CAPABILITY_ROUTE,
          cacheHit: true
        }
      }
    }
  }

  const primaryLanguageHint = resolvePrimaryLanguageHint(payload.languageHints)
  const ocrPayload: IntelligenceVisionOcrPayload = {
    source: payload.source,
    ...(primaryLanguageHint ? { language: primaryLanguageHint } : {}),
    ...(payload.includeLayout !== undefined ? { includeLayout: payload.includeLayout } : {}),
    ...(payload.prompt ? { prompt: payload.prompt } : {})
  }

  const invokeOcrStage = async (
    extraOptions: Partial<IntelligenceInvokeOptions>
  ): Promise<IntelligenceInvokeResult<IntelligenceVisionOcrResult>> => {
    throwIfAborted(signal)
    return await invoker.invoke<IntelligenceVisionOcrResult>('vision.ocr', ocrPayload, {
      ...extraOptions,
      ...(signal ? { signal } : {}),
      metadata: buildStageMetadata(mergedMetadata, caller, 'ocr')
    })
  }

  let ocrOutcome: FallbackStageOutcome<IntelligenceVisionOcrResult>
  try {
    ocrOutcome = await runFallbackStage<IntelligenceVisionOcrResult>({
      stage: 'ocr',
      localProviderId: LOCAL_SYSTEM_OCR_PROVIDER_ID,
      preferredProviderId: options.preferredOcrProviderId,
      localReady: localOcrReady,
      enabledProviders: enabledOcrProviders,
      boundProviders: boundOcrProviders,
      allowConfiguredFallback,
      unavailableCode: 'OCR_UNAVAILABLE',
      unavailableMessage: 'Local OCR is unavailable and configured fallback is disabled',
      signal,
      invokeStage: invokeOcrStage
    })
  } catch (error) {
    if (error instanceof OcrTranslateFallbackError) throw error
    rethrowNonRecoverableStageError(error, 'ocr', signal)
    throw new OcrTranslateFallbackError(
      'OCR_UNAVAILABLE',
      readErrorMessage(error) || 'Vision OCR is unavailable',
      'ocr',
      error
    )
  }
  const ocrResult = ocrOutcome.result

  throwIfAborted(signal)

  const sourceText = extractOcrText(ocrResult.result)
  if (!sourceText) {
    throw new OcrTranslateFallbackError(
      'EMPTY_OCR_TEXT',
      'OCR did not extract any translatable text',
      'ocr'
    )
  }

  const estimatedTranslateTokens = estimateTextTokens(sourceText)
  await enforceStageQuota(invoker, caller, estimatedTranslateTokens, 'translate', signal)

  const translatePayload: IntelligenceTranslatePayload = {
    text: sourceText,
    targetLang,
    ...(payload.sourceLang ? { sourceLang: payload.sourceLang } : {})
  }

  const invokeTranslateStage = async (
    extraOptions: Partial<IntelligenceInvokeOptions>
  ): Promise<IntelligenceInvokeResult<string>> => {
    throwIfAborted(signal)
    return await invoker.invoke<string>('text.translate', translatePayload, {
      ...extraOptions,
      ...(signal ? { signal } : {}),
      metadata: buildStageMetadata(mergedMetadata, caller, 'translate')
    })
  }

  let translateOutcome: FallbackStageOutcome<string>
  try {
    translateOutcome = await runFallbackStage<string>({
      stage: 'translate',
      localProviderId: LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID,
      preferredProviderId: options.preferredTranslateProviderId,
      localReady: localTranslationReady,
      enabledProviders: enabledTranslateProviders,
      boundProviders: boundTranslateProviders,
      allowConfiguredFallback,
      unavailableCode: 'TRANSLATION_FAILED',
      unavailableMessage: 'Local translation is unavailable and configured fallback is disabled',
      signal,
      invokeStage: invokeTranslateStage
    })
  } catch (error) {
    if (error instanceof OcrTranslateFallbackError) throw error
    rethrowNonRecoverableStageError(error, 'translate', signal)
    throw new OcrTranslateFallbackError(
      'TRANSLATION_FAILED',
      readErrorMessage(error) || 'Text translation failed',
      'translate',
      error
    )
  }
  const translateResult = translateOutcome.result

  throwIfAborted(signal)

  if (typeof translateResult.result !== 'string' || !translateResult.result.trim()) {
    throw new OcrTranslateFallbackError(
      'TRANSLATION_FAILED',
      'Translation provider returned empty text',
      'translate'
    )
  }

  const finalResult: OcrTranslateFallbackResult = {
    sourceText,
    translatedText: translateResult.result,
    ...(ocrResult.result.blocks ? { blocks: ocrResult.result.blocks } : {}),
    ...(ocrResult.result.language ? { language: ocrResult.result.language } : {}),
    ocrProvider: ocrResult.provider,
    ocrModel: ocrResult.model,
    translateProvider: translateResult.provider,
    translateModel: translateResult.model,
    ocrTraceId: ocrResult.traceId,
    translateTraceId: translateResult.traceId,
    usage: mergeUsage(ocrResult.usage, translateResult.usage),
    latency: Date.now() - startTime,
    metadata: {
      ...mergedMetadata,
      ...(caller ? { caller } : {}),
      translationMode: OCR_TRANSLATE_FALLBACK_MODE,
      layoutPreserved: false,
      capabilityRoute: OCR_TRANSLATE_CAPABILITY_ROUTE,
      usedLocalSystemOcr: ocrOutcome.usedLocalSystem,
      usedLocalSystemTranslation: translateOutcome.usedLocalSystem
    }
  }

  if (cacheMap && cacheKey) {
    setCachedTranslation(cacheMap, cacheKey, finalResult)
  }

  return finalResult
}
