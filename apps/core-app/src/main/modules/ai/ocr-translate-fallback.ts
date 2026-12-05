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
import { isUsageLimitError } from './usage-ledger/usage-limits'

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
}

export interface OcrTranslateFallbackOptions {
  caller?: string
  preferredOcrProviderId?: string
  preferredTranslateProviderId?: string
  allowConfiguredFallback?: boolean
  signal?: AbortSignal
  metadata?: Record<string, unknown>
  sdk?: OcrTranslateFallbackInvoker
  isLocalOcrAvailable?: () => boolean
  isLocalTranslationAvailable?: () => boolean
  listEnabledProvidersForCapability?: (capabilityId: 'vision.ocr' | 'text.translate') => string[]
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
    return Boolean(getNativeOcrSupport()?.supported)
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
  const explicitLocalOcr = options.isLocalOcrAvailable?.()
  const localOcrReady =
    explicitLocalOcr ??
    (enabledOcrProviders.length > 0
      ? enabledOcrProviders.includes(LOCAL_SYSTEM_OCR_PROVIDER_ID)
      : defaultIsLocalOcrAvailable())

  const enabledTranslateProviders = options.listEnabledProvidersForCapability
    ? options.listEnabledProvidersForCapability('text.translate')
    : await defaultListEnabledProviders('text.translate')
  const explicitLocalTranslation = options.isLocalTranslationAvailable?.()
  const localTranslationReady =
    explicitLocalTranslation ??
    (enabledTranslateProviders.length > 0
      ? enabledTranslateProviders.includes(LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID)
      : defaultIsLocalTranslationAvailable())

  await enforceStageQuota(invoker, caller, 0, 'ocr', signal)

  const ocrPayload: IntelligenceVisionOcrPayload = {
    source: payload.source,
    ...(payload.languageHints ? { languageHints: payload.languageHints } : {}),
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

  let ocrResult: IntelligenceInvokeResult<IntelligenceVisionOcrResult>
  try {
    if (options.preferredOcrProviderId) {
      ocrResult = await invokeOcrStage({ preferredProviderId: options.preferredOcrProviderId })
    } else if (localOcrReady) {
      try {
        ocrResult = await invokeOcrStage({ preferredProviderId: LOCAL_SYSTEM_OCR_PROVIDER_ID })
      } catch (localOcrError) {
        rethrowNonRecoverableStageError(localOcrError, 'ocr', signal)
        if (!allowConfiguredFallback) {
          throw localOcrError
        }
        const configuredOcrProviders = enabledOcrProviders.filter(
          (id) => id !== LOCAL_SYSTEM_OCR_PROVIDER_ID
        )
        if (enabledOcrProviders.length > 0 && configuredOcrProviders.length === 0) {
          throw localOcrError
        }
        ocrResult = await invokeOcrStage(
          configuredOcrProviders.length > 0 ? { allowedProviderIds: configuredOcrProviders } : {}
        )
      }
    } else {
      ocrResult = await invokeOcrStage({})
    }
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

  let translateResult: IntelligenceInvokeResult<string>
  try {
    if (options.preferredTranslateProviderId) {
      translateResult = await invokeTranslateStage({
        preferredProviderId: options.preferredTranslateProviderId
      })
    } else if (localTranslationReady) {
      try {
        translateResult = await invokeTranslateStage({
          preferredProviderId: LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID
        })
      } catch (localTranslateError) {
        rethrowNonRecoverableStageError(localTranslateError, 'translate', signal)
        if (!allowConfiguredFallback) {
          throw localTranslateError
        }
        const configuredTranslateProviders = enabledTranslateProviders.filter(
          (id) => id !== LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID
        )
        if (enabledTranslateProviders.length > 0 && configuredTranslateProviders.length === 0) {
          throw localTranslateError
        }
        translateResult = await invokeTranslateStage(
          configuredTranslateProviders.length > 0
            ? { allowedProviderIds: configuredTranslateProviders }
            : {}
        )
      }
    } else {
      translateResult = await invokeTranslateStage({})
    }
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

  throwIfAborted(signal)

  if (typeof translateResult.result !== 'string' || !translateResult.result.trim()) {
    throw new OcrTranslateFallbackError(
      'TRANSLATION_FAILED',
      'Translation provider returned empty text',
      'translate'
    )
  }

  return {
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
      usedLocalSystemOcr: ocrResult.provider === LOCAL_SYSTEM_OCR_PROVIDER_ID,
      usedLocalSystemTranslation: translateResult.provider === LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID
    }
  }
}
