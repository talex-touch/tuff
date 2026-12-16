import type {
  IntelligenceInvokeOptions,
  IntelligenceInvokeResult,
  IntelligenceProviderAdapter,
  IntelligenceProviderConfig,
  IntelligenceProviderManagerAdapter,
  IntelligenceTranslatePayload,
  IntelligenceVisionOcrPayload,
  IntelligenceVisionOcrResult
} from '@talex-touch/tuff-intelligence'
import {
  IntelligenceCapabilityType,
  IntelligenceProviderType
} from '@talex-touch/tuff-intelligence'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { intelligenceAuditLogger } from './intelligence-audit-logger'
import { intelligenceCapabilityRegistry } from './intelligence-capability-registry'
import { intelligenceQuotaManager } from './intelligence-quota-manager'
import {
  getIntelligenceProviderManager,
  setIntelligenceProviderManager,
  TuffIntelligenceSDK
} from './intelligence-sdk'
import {
  clearOcrTranslateFallbackCache,
  LOCAL_SYSTEM_OCR_PROVIDER_ID,
  LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID,
  OCR_TRANSLATE_FALLBACK_MODE,
  OcrTranslateFallbackError,
  translateImageWithOcrFallback
} from './ocr-translate-fallback'

const { appMock } = vi.hoisted(() => ({
  appMock: {
    commandLine: { appendSwitch: vi.fn() },
    getAppPath: vi.fn(() => '/tmp/app'),
    getPath: vi.fn(() => '/tmp'),
    on: vi.fn(),
    once: vi.fn(),
    setAppLogsPath: vi.fn(),
    setPath: vi.fn(),
    whenReady: vi.fn().mockResolvedValue(undefined),
    quit: vi.fn(),
    isPackaged: false
  }
}))

vi.mock('electron', () => {
  const electronMock = {
    __esModule: true as const,
    app: appMock,
    BrowserWindow: class BrowserWindow {},
    crashReporter: { start: vi.fn() },
    Tray: class Tray {},
    MessageChannelMain: class MessageChannelMain {
      port1 = { on: vi.fn(), postMessage: vi.fn(), start: vi.fn(), close: vi.fn() }
      port2 = { on: vi.fn(), postMessage: vi.fn(), start: vi.fn(), close: vi.fn() }
    },
    Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
    nativeImage: { createFromPath: vi.fn() },
    ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() }
  }
  return { ...electronMock, default: electronMock }
})

vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  WIN10: false,
  MicaBrowserWindow: class MicaBrowserWindow {},
  useMicaElectron: vi.fn()
}))

vi.mock('@sentry/electron/main', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
  setTag: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  withScope: vi.fn((fn: (scope: unknown) => void) =>
    fn({ setTag: vi.fn(), setContext: vi.fn(), setExtra: vi.fn() })
  ),
  getCurrentScope: vi.fn(() => ({ setTag: vi.fn(), setContext: vi.fn(), setUser: vi.fn() })),
  flush: vi.fn(async () => true)
}))

vi.mock('./agents', () => ({
  agentManager: {
    isInitialized: vi.fn(() => false),
    executeTaskImmediate: vi.fn()
  }
}))

function createFakeManager(
  providers: IntelligenceProviderAdapter[]
): IntelligenceProviderManagerAdapter {
  const map = new Map(providers.map((provider) => [provider.getConfig().id, provider]))
  return {
    clear: () => map.clear(),
    registerFromConfig: () => {
      throw new Error('not needed')
    },
    getEnabled: () => Array.from(map.values()).filter((provider) => provider.isEnabled()),
    get: (id: string) => map.get(id),
    createProviderInstance: (config: IntelligenceProviderConfig) => {
      const provider = map.get(config.id)
      if (!provider) throw new Error(`provider not found: ${config.id}`)
      return provider
    }
  }
}

function makeProvider(
  config: IntelligenceProviderConfig,
  handlers: {
    visionOcr?: (
      payload: IntelligenceVisionOcrPayload,
      options: IntelligenceInvokeOptions
    ) => Promise<IntelligenceInvokeResult<IntelligenceVisionOcrResult>>
    translate?: (
      payload: IntelligenceTranslatePayload,
      options: IntelligenceInvokeOptions
    ) => Promise<IntelligenceInvokeResult<string>>
  }
): IntelligenceProviderAdapter {
  const unsupported = async () => {
    throw new Error('unsupported')
  }
  return {
    type: config.type,
    getConfig: () => config,
    updateConfig: vi.fn(),
    isEnabled: () => config.enabled,
    chat: unsupported as never,
    chatStream: unsupported as never,
    embedding: unsupported as never,
    translate: (handlers.translate ?? unsupported) as never,
    summarize: unsupported as never,
    rewrite: unsupported as never,
    grammarCheck: unsupported as never,
    classification: unsupported as never,
    codeGenerate: unsupported as never,
    codeExplain: unsupported as never,
    codeReview: unsupported as never,
    codeRefactor: unsupported as never,
    intentDetect: unsupported as never,
    sentimentAnalyze: unsupported as never,
    contentExtract: unsupported as never,
    keywordsExtract: unsupported as never,
    visionOcr: (handlers.visionOcr ?? unsupported) as never,
    imageCaption: unsupported as never,
    imageAnalyze: unsupported as never,
    imageGenerate: unsupported as never,
    tts: unsupported as never,
    stt: unsupported as never,
    ragQuery: unsupported as never,
    semanticSearch: unsupported as never,
    rerank: unsupported as never
  }
}

const IMAGE_SOURCE = {
  type: 'data-url' as const,
  dataUrl: 'data:image/png;base64,aGVsbG8='
}

describe('ocr-translate-fallback', () => {
  let previousManager: IntelligenceProviderManagerAdapter | undefined
  try {
    previousManager = getIntelligenceProviderManager()
  } catch {
    previousManager = undefined
  }
  const originalOcrCapability = intelligenceCapabilityRegistry.get('vision.ocr')
  const originalTranslateCapability = intelligenceCapabilityRegistry.get('text.translate')

  afterEach(() => {
    if (previousManager) {
      setIntelligenceProviderManager(previousManager)
    } else {
      setIntelligenceProviderManager(createFakeManager([]))
    }
    if (originalOcrCapability) intelligenceCapabilityRegistry.register(originalOcrCapability)
    if (originalTranslateCapability) {
      intelligenceCapabilityRegistry.register(originalTranslateCapability)
    }
    vi.restoreAllMocks()
  })

  function registerCapabilities(): void {
    intelligenceCapabilityRegistry.register({
      id: 'vision.ocr',
      type: IntelligenceCapabilityType.VISION_OCR,
      name: 'OCR',
      description: 'OCR',
      supportedProviders: [IntelligenceProviderType.LOCAL, IntelligenceProviderType.CUSTOM]
    })
    intelligenceCapabilityRegistry.register({
      id: 'text.translate',
      type: IntelligenceCapabilityType.TRANSLATE,
      name: 'Translate',
      description: 'Translate',
      supportedProviders: [IntelligenceProviderType.LOCAL, IntelligenceProviderType.CUSTOM]
    })
  }

  it('prefers local-system-ocr and local-system-translation and labels ocr-text-fallback metadata', async () => {
    registerCapabilities()
    const checkQuota = vi.spyOn(intelligenceQuotaManager, 'checkQuota').mockResolvedValue({
      allowed: true
    })
    const auditLog = vi.spyOn(intelligenceAuditLogger, 'log').mockResolvedValue(undefined)

    const localOcrSpy = vi.fn().mockResolvedValue({
      result: {
        text: 'Hello macOS',
        language: 'ja-JP',
        blocks: [{ text: 'Hello macOS' }]
      },
      model: 'system-ocr',
      provider: IntelligenceProviderType.LOCAL,
      traceId: 'ocr-trace-1',
      usage: { promptTokens: 10, completionTokens: 2, totalTokens: 12, cost: 0 },
      latency: 8
    })
    const cloudOcrSpy = vi.fn()
    const localTranslateSpy = vi.fn().mockResolvedValue({
      result: '你好 macOS',
      model: 'system-translation',
      provider: IntelligenceProviderType.LOCAL,
      traceId: 'tr-trace-1',
      usage: { promptTokens: 4, completionTokens: 4, totalTokens: 8, cost: 0 },
      latency: 6
    })
    const cloudTranslateSpy = vi.fn()

    setIntelligenceProviderManager(
      createFakeManager([
        makeProvider(
          {
            id: 'cloud-ocr',
            type: IntelligenceProviderType.CUSTOM,
            name: 'Cloud OCR',
            enabled: true,
            apiKey: 'test-cloud-key',
            priority: 1,
            models: [{ id: 'cloud-vision' }],
            defaultModel: 'cloud-vision',
            capabilities: ['vision.ocr']
          },
          { visionOcr: cloudOcrSpy }
        ),
        makeProvider(
          {
            id: LOCAL_SYSTEM_OCR_PROVIDER_ID,
            type: IntelligenceProviderType.LOCAL,
            name: 'macOS OCR',
            enabled: true,
            priority: 10,
            models: [{ id: 'apple-vision' }],
            defaultModel: 'apple-vision',
            capabilities: ['vision.ocr']
          },
          { visionOcr: localOcrSpy }
        ),
        makeProvider(
          {
            id: 'cloud-translate',
            type: IntelligenceProviderType.CUSTOM,
            name: 'Cloud Translate',
            enabled: true,
            apiKey: 'test-cloud-key',
            priority: 1,
            models: [{ id: 'cloud-tr' }],
            defaultModel: 'cloud-tr',
            capabilities: ['text.translate']
          },
          { translate: cloudTranslateSpy }
        ),
        makeProvider(
          {
            id: LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID,
            type: IntelligenceProviderType.LOCAL,
            name: 'macOS Translation',
            enabled: true,
            priority: 10,
            models: [{ id: 'system-translation' }],
            defaultModel: 'system-translation',
            capabilities: ['text.translate']
          },
          { translate: localTranslateSpy }
        )
      ])
    )

    const sdk = new TuffIntelligenceSDK({
      enableAudit: true,
      enableQuota: true,
      enableCache: false
    })

    const result = await sdk.image.translateOcrFallback(
      {
        source: IMAGE_SOURCE,
        sourceLang: 'en',
        targetLang: 'zh-CN',
        languageHints: ['  ', 'ja-JP', 'en-US'],
        includeLayout: true,
        metadata: {
          capabilityId: 'image.translate.e2e',
          requestTag: 'screenshot-translate'
        }
      },
      {
        metadata: {
          caller: 'plugin:translator'
        }
      }
    )

    expect(localOcrSpy).toHaveBeenCalledTimes(1)
    expect(localOcrSpy.mock.calls[0]?.[0]).toMatchObject({
      source: IMAGE_SOURCE,
      language: 'ja-JP',
      includeLayout: true
    })
    expect(cloudOcrSpy).not.toHaveBeenCalled()
    expect(localTranslateSpy).toHaveBeenCalledTimes(1)
    expect(cloudTranslateSpy).not.toHaveBeenCalled()
    expect(result.sourceText).toBe('Hello macOS')
    expect(result.translatedText).toBe('你好 macOS')
    expect(result.ocrProvider).toBe(IntelligenceProviderType.LOCAL)
    expect(result.translateProvider).toBe(IntelligenceProviderType.LOCAL)
    expect(result.usage).toEqual({
      promptTokens: 14,
      completionTokens: 6,
      totalTokens: 20,
      cost: 0
    })
    expect(result.metadata).toMatchObject({
      translationMode: OCR_TRANSLATE_FALLBACK_MODE,
      layoutPreserved: false,
      capabilityRoute: 'vision.ocr->text.translate',
      caller: 'plugin:translator',
      usedLocalSystemOcr: true,
      usedLocalSystemTranslation: true,
      requestTag: 'screenshot-translate'
    })
    expect(result.metadata.capabilityId).toBeUndefined()
    expect(JSON.stringify(result)).not.toContain('image.translate.e2e')

    expect(checkQuota).toHaveBeenCalledWith('plugin:translator', 'plugin', 0)
    expect(checkQuota).toHaveBeenCalledWith('plugin:translator', 'plugin', 3)
    expect(auditLog).toHaveBeenCalledTimes(2)
    expect(auditLog).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        capabilityId: 'vision.ocr',
        caller: 'plugin:translator',
        provider: LOCAL_SYSTEM_OCR_PROVIDER_ID
      }),
      { detail: true }
    )
    expect(auditLog).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        capabilityId: 'text.translate',
        caller: 'plugin:translator',
        provider: LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID
      }),
      { detail: true }
    )
  })

  it('falls back to configured providers when local OCR and local translation fail', async () => {
    registerCapabilities()
    vi.spyOn(intelligenceQuotaManager, 'checkQuota').mockResolvedValue({ allowed: true })
    vi.spyOn(intelligenceAuditLogger, 'log').mockResolvedValue(undefined)

    const localOcrSpy = vi.fn().mockRejectedValue(new Error('Native OCR helper exited'))
    const configuredOcrSpy = vi.fn().mockResolvedValue({
      result: { text: 'Menu Item' },
      model: 'custom-ocr-v2',
      provider: 'configured-ocr',
      traceId: 'ocr-trace-cloud',
      usage: { promptTokens: 15, completionTokens: 3, totalTokens: 18, cost: 0.002 },
      latency: 20
    })
    const localTranslateSpy = vi
      .fn()
      .mockRejectedValue(new Error('Translation language pack missing'))
    const configuredTranslateSpy = vi.fn().mockResolvedValue({
      result: '菜单项',
      model: 'custom-tr-v2',
      provider: 'configured-translate',
      traceId: 'tr-trace-cloud',
      usage: { promptTokens: 5, completionTokens: 4, totalTokens: 9, cost: 0.001 },
      latency: 15
    })

    setIntelligenceProviderManager(
      createFakeManager([
        makeProvider(
          {
            id: LOCAL_SYSTEM_OCR_PROVIDER_ID,
            type: IntelligenceProviderType.LOCAL,
            name: 'macOS OCR',
            enabled: true,
            priority: 1,
            models: [{ id: 'apple-vision' }],
            defaultModel: 'apple-vision',
            capabilities: ['vision.ocr']
          },
          { visionOcr: localOcrSpy }
        ),
        makeProvider(
          {
            id: 'configured-ocr',
            type: IntelligenceProviderType.CUSTOM,
            name: 'Configured OCR',
            enabled: true,
            apiKey: 'ocr-key',
            priority: 2,
            models: [{ id: 'custom-ocr-v2' }],
            defaultModel: 'custom-ocr-v2',
            capabilities: ['vision.ocr']
          },
          { visionOcr: configuredOcrSpy }
        ),
        makeProvider(
          {
            id: LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID,
            type: IntelligenceProviderType.LOCAL,
            name: 'macOS Translation',
            enabled: true,
            priority: 1,
            models: [{ id: 'system-translation' }],
            defaultModel: 'system-translation',
            capabilities: ['text.translate']
          },
          { translate: localTranslateSpy }
        ),
        makeProvider(
          {
            id: 'configured-translate',
            type: IntelligenceProviderType.CUSTOM,
            name: 'Configured Translate',
            enabled: true,
            apiKey: 'tr-key',
            priority: 2,
            models: [{ id: 'custom-tr-v2' }],
            defaultModel: 'custom-tr-v2',
            capabilities: ['text.translate']
          },
          { translate: configuredTranslateSpy }
        )
      ])
    )

    const sdk = new TuffIntelligenceSDK({
      enableAudit: false,
      enableQuota: false,
      enableCache: false
    })

    const result = await sdk.image.translateOcrFallback(
      { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
      { caller: 'plugin:corebox-translate' }
    )

    expect(localOcrSpy).toHaveBeenCalledTimes(1)
    expect(configuredOcrSpy).toHaveBeenCalledTimes(1)
    expect(localTranslateSpy).toHaveBeenCalledTimes(1)
    expect(configuredTranslateSpy).toHaveBeenCalledTimes(1)
    expect(result.ocrProvider).toBe('configured-ocr')
    expect(result.translateProvider).toBe('configured-translate')
    expect(result.translatedText).toBe('菜单项')
    expect(result.metadata).toMatchObject({
      translationMode: 'ocr-text-fallback',
      layoutPreserved: false,
      caller: 'plugin:corebox-translate',
      usedLocalSystemOcr: false,
      usedLocalSystemTranslation: false
    })
  })

  it('enforces quota governance on both OCR and translate stages', async () => {
    const invoke = vi.fn().mockResolvedValue({
      result: { text: 'Extracted source sentence' },
      model: 'system-ocr',
      provider: IntelligenceProviderType.LOCAL,
      traceId: 't1',
      usage: { promptTokens: 5, completionTokens: 2, totalTokens: 7 },
      latency: 4
    })
    const checkQuota = vi
      .fn()
      .mockResolvedValueOnce({ allowed: true })
      .mockResolvedValueOnce({ allowed: false, reason: 'Daily token cap reached' })

    await expect(
      translateImageWithOcrFallback(
        { source: IMAGE_SOURCE, targetLang: 'ja' },
        {
          caller: 'plugin:quota-check',
          sdk: { invoke, checkQuota },
          isLocalOcrAvailable: () => true,
          isLocalTranslationAvailable: () => true,
          listEnabledProvidersForCapability: () => []
        }
      )
    ).rejects.toMatchObject({
      name: 'OcrTranslateFallbackError',
      code: 'QUOTA_EXCEEDED',
      stage: 'translate'
    })

    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('vision.ocr', expect.anything(), expect.anything())
    expect(checkQuota).toHaveBeenNthCalledWith(1, 'plugin:quota-check', 0, undefined)
    expect(checkQuota).toHaveBeenNthCalledWith(2, 'plugin:quota-check', 7, undefined)

    const denyStage1Quota = vi
      .fn()
      .mockResolvedValue({ allowed: false, reason: 'Request limit reached' })
    const denyInvoke = vi.fn()
    await expect(
      translateImageWithOcrFallback(
        { source: IMAGE_SOURCE, targetLang: 'ja' },
        {
          caller: 'plugin:quota-check',
          sdk: { invoke: denyInvoke, checkQuota: denyStage1Quota },
          isLocalOcrAvailable: () => false,
          isLocalTranslationAvailable: () => false,
          listEnabledProvidersForCapability: () => []
        }
      )
    ).rejects.toMatchObject({
      code: 'QUOTA_EXCEEDED',
      stage: 'ocr'
    })
    expect(denyInvoke).not.toHaveBeenCalled()
  })

  it('aborts cleanly across pre-abort and mid-flight text.translate cancellation without fallback', async () => {
    registerCapabilities()
    const preAborted = new AbortController()
    preAborted.abort()

    const preSdkInvoke = vi.fn()
    await expect(
      translateImageWithOcrFallback(
        { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
        {
          signal: preAborted.signal,
          sdk: { invoke: preSdkInvoke }
        }
      )
    ).rejects.toMatchObject({ code: 'INTELLIGENCE_OPERATION_CANCELLED' })
    expect(preSdkInvoke).not.toHaveBeenCalled()

    const translateStarted = Promise.withResolvers<void>()
    const localOcrSpy = vi.fn().mockResolvedValue({
      result: { text: 'Cancel during translation' },
      model: 'system-ocr',
      provider: IntelligenceProviderType.LOCAL,
      traceId: 'ocr-cancel',
      usage: { promptTokens: 2, completionTokens: 2, totalTokens: 4 },
      latency: 2
    })
    const localTranslateSpy = vi.fn(
      (
        _payload: IntelligenceTranslatePayload,
        opts: IntelligenceInvokeOptions & { signal?: AbortSignal }
      ) => {
        const pending = Promise.withResolvers<IntelligenceInvokeResult<string>>()
        opts.signal?.addEventListener(
          'abort',
          () => pending.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          { once: true }
        )
        translateStarted.resolve()
        return pending.promise
      }
    )
    const configuredTranslateSpy = vi.fn()

    setIntelligenceProviderManager(
      createFakeManager([
        makeProvider(
          {
            id: LOCAL_SYSTEM_OCR_PROVIDER_ID,
            type: IntelligenceProviderType.LOCAL,
            name: 'macOS OCR',
            enabled: true,
            priority: 1,
            models: [{ id: 'apple-vision' }],
            defaultModel: 'apple-vision',
            capabilities: ['vision.ocr']
          },
          { visionOcr: localOcrSpy }
        ),
        makeProvider(
          {
            id: LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID,
            type: IntelligenceProviderType.LOCAL,
            name: 'macOS Translation',
            enabled: true,
            priority: 1,
            models: [{ id: 'system-translation' }],
            defaultModel: 'system-translation',
            capabilities: ['text.translate']
          },
          { translate: localTranslateSpy }
        ),
        makeProvider(
          {
            id: 'configured-translate',
            type: IntelligenceProviderType.CUSTOM,
            name: 'Configured Translate',
            enabled: true,
            apiKey: 'tr-key',
            priority: 2,
            models: [{ id: 'custom-tr' }],
            defaultModel: 'custom-tr',
            capabilities: ['text.translate']
          },
          { translate: configuredTranslateSpy }
        )
      ])
    )

    const sdk = new TuffIntelligenceSDK({
      enableAudit: false,
      enableQuota: false,
      enableCache: false
    })
    const controller = new AbortController()
    const promise = sdk.image.translateOcrFallback(
      { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
      { signal: controller.signal, caller: 'plugin:abort-test' }
    )

    await translateStarted.promise
    controller.abort()

    await expect(promise).rejects.toMatchObject({
      code: 'INTELLIGENCE_OPERATION_CANCELLED'
    })
    expect(configuredTranslateSpy).not.toHaveBeenCalled()
  })

  it('returns stable error codes OCR_UNAVAILABLE, EMPTY_OCR_TEXT, and TRANSLATION_FAILED', async () => {
    registerCapabilities()
    setIntelligenceProviderManager(createFakeManager([]))
    const sdk = new TuffIntelligenceSDK({
      enableAudit: false,
      enableQuota: false,
      enableCache: false
    })

    await expect(
      sdk.image.translateOcrFallback({ source: IMAGE_SOURCE, targetLang: 'zh-CN' })
    ).rejects.toMatchObject({
      name: 'OcrTranslateFallbackError',
      code: 'OCR_UNAVAILABLE',
      stage: 'ocr'
    })

    const translateSpy = vi.fn()
    await expect(
      translateImageWithOcrFallback(
        { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
        {
          sdk: {
            invoke: async (cap) => {
              if (cap === 'vision.ocr') {
                return {
                  result: { text: '   \n\t  ', blocks: [] },
                  model: 'apple-vision',
                  provider: LOCAL_SYSTEM_OCR_PROVIDER_ID,
                  traceId: 't-empty',
                  usage: { promptTokens: 1, completionTokens: 0, totalTokens: 1 },
                  latency: 1
                } as never
              }
              return translateSpy() as never
            }
          },
          isLocalOcrAvailable: () => true,
          isLocalTranslationAvailable: () => true,
          listEnabledProvidersForCapability: () => [LOCAL_SYSTEM_OCR_PROVIDER_ID]
        }
      )
    ).rejects.toThrowError(OcrTranslateFallbackError)

    await expect(
      translateImageWithOcrFallback(
        { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
        {
          sdk: {
            invoke: async () =>
              ({
                result: { text: '   ' },
                model: 'apple-vision',
                provider: LOCAL_SYSTEM_OCR_PROVIDER_ID,
                traceId: 't-empty',
                usage: { promptTokens: 1, completionTokens: 0, totalTokens: 1 },
                latency: 1
              }) as never
          },
          isLocalOcrAvailable: () => true,
          listEnabledProvidersForCapability: () => [LOCAL_SYSTEM_OCR_PROVIDER_ID]
        }
      )
    ).rejects.toMatchObject({ code: 'EMPTY_OCR_TEXT', stage: 'ocr' })
    expect(translateSpy).not.toHaveBeenCalled()

    await expect(
      translateImageWithOcrFallback(
        { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
        {
          sdk: {
            invoke: async (cap) => {
              if (cap === 'vision.ocr') {
                return {
                  result: { text: 'Non-empty' },
                  model: 'apple-vision',
                  provider: LOCAL_SYSTEM_OCR_PROVIDER_ID,
                  traceId: 't-ok',
                  usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
                  latency: 1
                } as never
              }
              throw new Error('Upstream translation down')
            }
          },
          isLocalOcrAvailable: () => true,
          isLocalTranslationAvailable: () => false,
          listEnabledProvidersForCapability: (cap) =>
            cap === 'vision.ocr' ? [LOCAL_SYSTEM_OCR_PROVIDER_ID] : ['configured-tr']
        }
      )
    ).rejects.toMatchObject({ code: 'TRANSLATION_FAILED', stage: 'translate' })
  })

  it('restricts automatic fallback to enabled capability bindings when bindings exist', async () => {
    registerCapabilities()
    vi.spyOn(intelligenceQuotaManager, 'checkQuota').mockResolvedValue({ allowed: true })
    vi.spyOn(intelligenceAuditLogger, 'log').mockResolvedValue(undefined)

    const localOcrSpy = vi.fn().mockRejectedValue(new Error('local ocr unavailable'))
    const boundOcrSpy = vi.fn().mockResolvedValue({
      result: { text: 'Bound OCR Text' },
      model: 'bound-ocr-model',
      provider: 'custom',
      traceId: 'ocr-bound-trace',
      usage: { promptTokens: 4, completionTokens: 2, totalTokens: 6 },
      latency: 5
    })
    const unboundOcrSpy = vi.fn()

    const localTranslateSpy = vi.fn().mockRejectedValue(new Error('local translate failed'))
    const unboundTranslateSpy = vi.fn().mockResolvedValue({
      result: 'should never run',
      model: 'unbound-tr-model',
      provider: 'custom',
      traceId: 'tr-unbound',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      latency: 1
    })

    setIntelligenceProviderManager(
      createFakeManager([
        makeProvider(
          {
            id: LOCAL_SYSTEM_OCR_PROVIDER_ID,
            type: IntelligenceProviderType.LOCAL,
            name: 'macOS OCR',
            enabled: true,
            priority: 1,
            models: [{ id: 'system-ocr' }],
            defaultModel: 'system-ocr',
            capabilities: ['vision.ocr']
          },
          { visionOcr: localOcrSpy }
        ),
        makeProvider(
          {
            id: 'unbound-ocr',
            type: IntelligenceProviderType.CUSTOM,
            name: 'Unbound OCR',
            enabled: true,
            apiKey: 'unbound-ocr-key',
            priority: 1,
            models: [{ id: 'unbound-ocr-model' }],
            defaultModel: 'unbound-ocr-model',
            capabilities: ['vision.ocr']
          },
          { visionOcr: unboundOcrSpy }
        ),
        makeProvider(
          {
            id: 'bound-ocr',
            type: IntelligenceProviderType.CUSTOM,
            name: 'Bound OCR',
            enabled: true,
            apiKey: 'bound-ocr-key',
            priority: 5,
            models: [{ id: 'bound-ocr-model' }],
            defaultModel: 'bound-ocr-model',
            capabilities: ['vision.ocr']
          },
          { visionOcr: boundOcrSpy }
        ),
        makeProvider(
          {
            id: LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID,
            type: IntelligenceProviderType.LOCAL,
            name: 'macOS Translation',
            enabled: true,
            priority: 1,
            models: [{ id: 'system-translation' }],
            defaultModel: 'system-translation',
            capabilities: ['text.translate']
          },
          { translate: localTranslateSpy }
        ),
        makeProvider(
          {
            id: 'unbound-translate',
            type: IntelligenceProviderType.CUSTOM,
            name: 'Unbound Translate',
            enabled: true,
            apiKey: 'unbound-tr-key',
            priority: 1,
            models: [{ id: 'unbound-tr-model' }],
            defaultModel: 'unbound-tr-model',
            capabilities: ['text.translate']
          },
          { translate: unboundTranslateSpy }
        )
      ])
    )

    const sdk = new TuffIntelligenceSDK({
      enableAudit: false,
      enableQuota: false,
      enableCache: false,
      capabilities: {
        'vision.ocr': {
          providers: [
            { providerId: LOCAL_SYSTEM_OCR_PROVIDER_ID, enabled: true, priority: 1 },
            { providerId: 'bound-ocr', enabled: true, priority: 2 }
          ]
        },
        'text.translate': {
          providers: [
            { providerId: LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID, enabled: true, priority: 1 }
          ]
        }
      }
    })

    // Since text.translate only binds local-system-translation, failing locally must NOT
    // spill over to globally enabled `unbound-translate`, while vision.ocr must pick `bound-ocr`
    // and never call `unbound-ocr`.
    await expect(
      sdk.image.translateOcrFallback({ source: IMAGE_SOURCE, targetLang: 'zh-CN' })
    ).rejects.toMatchObject({ code: 'TRANSLATION_FAILED', stage: 'translate' })

    expect(localOcrSpy).toHaveBeenCalledTimes(1)
    expect(boundOcrSpy).toHaveBeenCalledTimes(1)
    expect(unboundOcrSpy).not.toHaveBeenCalled()
    expect(localTranslateSpy).toHaveBeenCalledTimes(1)
    expect(unboundTranslateSpy).not.toHaveBeenCalled()
  })

  it('blocks configured/cloud fallback on both local-unavailable and local-failure branches when allowConfiguredFallback is false', async () => {
    const invoke = vi.fn(async (cap: string) => {
      if (cap === 'vision.ocr') {
        return {
          result: { text: 'Ok source' },
          model: 'system-ocr',
          provider: IntelligenceProviderType.LOCAL,
          traceId: 'ocr-ok',
          usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
          latency: 1
        } as never
      }
      throw new Error('local translate failed')
    })

    // Local OCR unavailable + allowConfiguredFallback: false -> must NOT invoke configured OCR
    await expect(
      translateImageWithOcrFallback(
        { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
        {
          allowConfiguredFallback: false,
          sdk: { invoke },
          isLocalOcrAvailable: () => false,
          isLocalTranslationAvailable: () => true,
          listEnabledProvidersForCapability: (cap) =>
            cap === 'vision.ocr' ? ['cloud-ocr'] : [LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID]
        }
      )
    ).rejects.toMatchObject({ code: 'OCR_UNAVAILABLE', stage: 'ocr' })
    expect(invoke).not.toHaveBeenCalled()

    // Local OCR succeeds, local translation unavailable + allowConfiguredFallback: false -> blocks cloud translate
    await expect(
      translateImageWithOcrFallback(
        { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
        {
          allowConfiguredFallback: false,
          sdk: { invoke },
          isLocalOcrAvailable: () => true,
          isLocalTranslationAvailable: () => false,
          listEnabledProvidersForCapability: (cap) =>
            cap === 'vision.ocr' ? [LOCAL_SYSTEM_OCR_PROVIDER_ID] : ['cloud-translate']
        }
      )
    ).rejects.toMatchObject({ code: 'TRANSLATION_FAILED', stage: 'translate' })
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(invoke).toHaveBeenCalledWith('vision.ocr', expect.anything(), expect.anything())

    invoke.mockClear()

    // Local OCR succeeds, local translation fails + allowConfiguredFallback: false -> blocks cloud translate
    await expect(
      translateImageWithOcrFallback(
        { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
        {
          allowConfiguredFallback: false,
          sdk: { invoke },
          isLocalOcrAvailable: () => true,
          isLocalTranslationAvailable: () => true,
          listEnabledProvidersForCapability: (cap) =>
            cap === 'vision.ocr'
              ? [LOCAL_SYSTEM_OCR_PROVIDER_ID]
              : [LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID, 'cloud-translate']
        }
      )
    ).rejects.toMatchObject({ code: 'TRANSLATION_FAILED', stage: 'translate' })
    expect(invoke).toHaveBeenCalledTimes(2)
    expect(invoke).toHaveBeenNthCalledWith(
      2,
      'text.translate',
      expect.anything(),
      expect.objectContaining({ preferredProviderId: LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID })
    )
  })

  it('caches repeated (imageHash, targetLang) OCR-translate lookups in a bounded LRU cache', async () => {
    clearOcrTranslateFallbackCache()
    const invoke = vi.fn(
      async (capabilityId: 'vision.ocr' | 'text.translate', payload: unknown) => {
        if (capabilityId === 'vision.ocr') {
          return {
            result: { text: 'Cached text' },
            model: 'system-ocr',
            provider: IntelligenceProviderType.LOCAL,
            traceId: 'ocr-cache-1',
            usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            latency: 5
          }
        }
        const targetLang = (payload as IntelligenceTranslatePayload).targetLang
        return {
          result: `translated:${targetLang}`,
          model: 'system-translation',
          provider: IntelligenceProviderType.LOCAL,
          traceId: `tr-cache-${targetLang}`,
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          latency: 4
        }
      }
    )
    const sdk = { invoke } as unknown as {
      invoke: <T = unknown>(
        capabilityId: 'vision.ocr' | 'text.translate',
        payload: IntelligenceVisionOcrPayload | IntelligenceTranslatePayload
      ) => Promise<IntelligenceInvokeResult<T>>
    }
    const commonOpts = {
      sdk,
      isLocalOcrAvailable: () => true,
      isLocalTranslationAvailable: () => true,
      listEnabledProvidersForCapability: (cap: 'vision.ocr' | 'text.translate') =>
        cap === 'vision.ocr'
          ? [LOCAL_SYSTEM_OCR_PROVIDER_ID]
          : [LOCAL_SYSTEM_TRANSLATION_PROVIDER_ID]
    }

    const first = await translateImageWithOcrFallback(
      { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
      commonOpts
    )
    expect(first.translatedText).toBe('translated:zh-CN')
    expect(first.metadata.cacheHit).toBeUndefined()
    expect(invoke).toHaveBeenCalledTimes(2)

    // Identical (imageHash, targetLang) hits LRU cache with zero OCR or translate calls.
    const second = await translateImageWithOcrFallback(
      { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
      commonOpts
    )
    expect(second.translatedText).toBe('translated:zh-CN')
    expect(second.metadata.cacheHit).toBe(true)
    expect(invoke).toHaveBeenCalledTimes(2)

    // Different targetLang misses the cache and runs fresh translation.
    const third = await translateImageWithOcrFallback(
      { source: IMAGE_SOURCE, targetLang: 'ja-JP' },
      commonOpts
    )
    expect(third.translatedText).toBe('translated:ja-JP')
    expect(third.metadata.cacheHit).toBeUndefined()
    expect(invoke).toHaveBeenCalledTimes(4)

    // Explicit clear invalidates cached entries.
    clearOcrTranslateFallbackCache()
    const fourth = await translateImageWithOcrFallback(
      { source: IMAGE_SOURCE, targetLang: 'zh-CN' },
      commonOpts
    )
    expect(fourth.metadata.cacheHit).toBeUndefined()
    expect(invoke).toHaveBeenCalledTimes(6)
  })
})
