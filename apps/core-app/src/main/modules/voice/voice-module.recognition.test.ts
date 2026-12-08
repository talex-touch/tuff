import type { ModuleInitContext } from '@talex-touch/utils'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { voiceApiEvents } from '@talex-touch/utils/transport/sdk/domains/voice'
import { StartupLazyGuard, type StartupLazyAppSettingsLike } from '../startup-lazy-guard'

interface StreamTestContext {
  plugin?: unknown
  signal: AbortSignal
  isCancelled: () => boolean
  emit: (event: unknown) => void
  end: () => void
  error: (error: Error) => void
}

type VoiceStreamHandler = (payload: unknown, context: StreamTestContext) => unknown

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, VoiceStreamHandler>(),
  handlerOptions: new Map<string, Record<string, unknown>>(),
  on: vi.fn(),
  onStream: vi.fn(),
  transcribeFile: vi.fn(),
  retryRecord: vi.fn(),
  deleteRecord: vi.fn(),
  updateTranscript: vi.fn(),
  purgeExpired: vi.fn(async () => ({ deletedRecords: 0, deletedFiles: 0 })),
  dispose: vi.fn(),
  register: vi.fn(),
  unregister: vi.fn(),
  getRecognitionStatus: vi.fn(),
  captureUnavailableCode: vi.fn<() => string | null>(),
  getSpeechModelProgress: vi.fn(),
  installSpeechModel: vi.fn(),
  projectSpeechCatalogApiError: vi.fn(),
  // A machine with nothing installed: the module's route adoption then has nothing to do, which is
  // what this suite is not about.
  installedSpeechModels: vi.fn<() => Promise<Array<{ id: string }>>>(async () => []),
  speechModelCatalogView: vi.fn(),
  uninstallSpeechModel: vi.fn(),
  ensureLocalAsrRoute: vi.fn(),
  ensureNexusAsrRoute: vi.fn(),
  appSettings: {
    voiceInput: { enabled: false },
    betaFeatures: { voiceDictation: false, voiceQuickEdit: false },
    dev: { advancedSettings: false }
  } as Record<string, unknown>,
  settingsSubscribers: [] as Array<(next: unknown) => void>
}))

vi.mock('../storage', () => ({
  getMainConfig: vi.fn(() => mocks.appSettings),
  subscribeMainConfig: vi.fn((_key: unknown, listener: (next: unknown) => void) => {
    mocks.settingsSubscribers.push(listener)
    return () => {
      const idx = mocks.settingsSubscribers.indexOf(listener)
      if (idx >= 0) mocks.settingsSubscribers.splice(idx, 1)
    }
  })
}))

vi.mock('../ai/intelligence-config', () => ({
  ensureLocalAsrRoute: mocks.ensureLocalAsrRoute,
  ensureNexusAsrRoute: mocks.ensureNexusAsrRoute
}))

vi.mock('electron', () => ({ shell: { openExternal: vi.fn() } }))
vi.mock('../../core/runtime-accessor', () => ({
  resolveMainRuntime: vi.fn(() => ({
    transport: {
      on: mocks.on,
      onStream: mocks.onStream
    }
  }))
}))
vi.mock('../../utils/logger', () => {
  // `child` too: the module's usage-limit projection loads the usage-limit gate, whose own logger
  // is a child of the Intelligence one.
  const logger = { info: vi.fn(), success: vi.fn(), warn: vi.fn(), error: vi.fn() }
  return { createLogger: vi.fn(() => ({ ...logger, child: () => logger })) }
})
vi.mock('../abstract-base-module', () => ({
  BaseModule: class {
    constructor(_key: symbol) {}
  }
}))
vi.mock('../permission/channel-guard', () => ({
  withPermission: vi.fn(
    (_options: unknown, callback: (payload: unknown, context: unknown) => unknown) => callback
  )
}))
vi.mock('../../utils/safe-handler', () => ({
  withPermissionSafeApi: vi.fn(
    (
      _options: Record<string, unknown>,
      callback: (payload: unknown, context: unknown) => unknown,
      safeOptions?: Record<string, unknown>
    ) => {
      ;(callback as unknown as { __safeOptions?: Record<string, unknown> }).__safeOptions =
        safeOptions
      return callback
    }
  )
}))
vi.mock('./global-dictation', () => ({
  globalDictationController: { register: mocks.register, unregister: mocks.unregister }
}))
vi.mock('./voice-service', () => ({
  captureUnavailableCode: mocks.captureUnavailableCode,
  voiceService: {
    dictate: vi.fn(),
    transcribeUpload: vi.fn(),
    transcribeFile: mocks.transcribeFile,
    retryRecord: mocks.retryRecord,
    dispose: mocks.dispose,
    discardRecovery: vi.fn(),
    getRecoveryStatus: vi.fn(),
    retryLastFailure: vi.fn(),
    speak: vi.fn(),
    streamDictation: vi.fn()
  }
}))
vi.mock('./voice-recognition-store', () => ({
  subscribeVoiceRecognitionRecordMutations: vi.fn(() => () => {}),
  voiceRecognitionStore: {
    initialize: vi.fn(),
    list: vi.fn(async () => []),
    clear: vi.fn(async () => undefined),
    delete: mocks.deleteRecord,
    updateTranscript: mocks.updateTranscript,
    purgeExpired: mocks.purgeExpired
  }
}))
vi.mock('./voice-provider-runtime', () => ({
  getRecognitionStatus: mocks.getRecognitionStatus,
  getVoiceRecognitionLocation: vi.fn(() => 'cloud')
}))
vi.mock('./speech-model-service', () => ({
  getSpeechModelProgress: mocks.getSpeechModelProgress,
  installSpeechModel: mocks.installSpeechModel,
  installedSpeechModels: mocks.installedSpeechModels,
  projectSpeechCatalogApiError: mocks.projectSpeechCatalogApiError,
  speechModelCatalogView: mocks.speechModelCatalogView,
  uninstallSpeechModel: mocks.uninstallSpeechModel
}))
vi.mock('./voice-insights-store', () => ({
  voiceInsightsStore: { getInsights: vi.fn(), clearInsights: vi.fn() }
}))
vi.mock('../assistant/module', () => ({
  assistantModule: { handleVoiceCommandGesture: vi.fn(), isVoiceCommandActive: vi.fn() }
}))
vi.mock('./command-gesture', () => ({
  CommandVoiceGestureController: class {
    register = mocks.register
    unregister = mocks.unregister
  },
  registerPlatformVoiceGesture: vi.fn()
}))
vi.mock('./voice-input-sign-in', () => ({
  registerVoiceInputSignInDefault: vi.fn(() => () => {})
}))

import { VoiceModule } from './voice-module'

function registerModule(): VoiceModule {
  mocks.on.mockImplementation(
    (event: { toEventName: () => string }, handler: VoiceStreamHandler) => {
      mocks.handlers.set(event.toEventName(), handler)
      return vi.fn()
    }
  )
  mocks.onStream.mockImplementation(
    (event: { toEventName: () => string }, handler: VoiceStreamHandler) => {
      mocks.handlers.set(event.toEventName(), handler)
      return vi.fn()
    }
  )
  const module = new VoiceModule()
  void module.onInit({} as ModuleInitContext<TalexEvents>)
  return module
}

async function eventually(assertion: () => void): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      assertion()
      return
    } catch (error) {
      if (attempt === 19) throw error
      await Promise.resolve()
    }
  }
}

describe('VoiceModule file transcription streams', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
  })

  it('keeps cancellation scoped to its sender and suppresses only that sender’s late result', async () => {
    const firstGate = Promise.withResolvers<void>()
    const secondGate = Promise.withResolvers<void>()
    mocks.transcribeFile
      .mockImplementationOnce(async function* () {
        yield { type: 'selected', name: 'first.m4a' }
        await firstGate.promise
        yield { type: 'result', text: 'first late result' }
      })
      .mockImplementationOnce(async function* () {
        yield { type: 'selected', name: 'second.m4a' }
        await secondGate.promise
        yield { type: 'result', text: 'second result' }
      })
    const module = registerModule()
    const handler = mocks.handlers.get(voiceApiEvents.transcribeFile.toEventName())
    if (!handler) throw new Error('Missing file transcription stream handler')

    let firstCancelled = false
    const first = {
      signal: new AbortController().signal,
      isCancelled: () => firstCancelled,
      emit: vi.fn(),
      end: vi.fn(),
      error: vi.fn()
    }
    const second = {
      signal: new AbortController().signal,
      isCancelled: () => false,
      emit: vi.fn(),
      end: vi.fn(),
      error: vi.fn()
    }
    const firstTask = handler(undefined, first)
    const secondTask = handler(undefined, second)

    await eventually(() => {
      expect(first.emit).toHaveBeenCalledWith({ type: 'selected', name: 'first.m4a' })
      expect(second.emit).toHaveBeenCalledWith({ type: 'selected', name: 'second.m4a' })
    })
    firstCancelled = true
    firstGate.resolve()
    secondGate.resolve()
    await Promise.all([firstTask, secondTask])

    expect(first.emit).toHaveBeenCalledTimes(1)
    expect(second.emit).toHaveBeenCalledWith({ type: 'result', text: 'second result' })
    expect(second.end).toHaveBeenCalledOnce()
    await module.onDestroy()
  })

  it('rejects plugin file transcription before invoking the main-owned file picker', async () => {
    const module = registerModule()
    const handler = mocks.handlers.get(voiceApiEvents.transcribeFile.toEventName())
    if (!handler) throw new Error('Missing file transcription stream handler')
    const context = {
      plugin: { name: 'untrusted-plugin' },
      signal: new AbortController().signal,
      isCancelled: () => false,
      emit: vi.fn(),
      end: vi.fn(),
      error: vi.fn()
    }

    await handler(undefined, context)

    expect(mocks.transcribeFile).not.toHaveBeenCalled()
    expect(context.error).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'VOICE_RECOGNITION_HOST_ONLY' })
    )
    await module.onDestroy()
  })
})

/** A transport context for a main-owned (non-plugin) caller, the shape these handlers receive. */
function hostContext(): StreamTestContext {
  return {
    signal: new AbortController().signal,
    isCancelled: () => false,
    emit: vi.fn(),
    end: vi.fn(),
    error: vi.fn()
  }
}

describe('VoiceModule speech model route adoption', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
  })

  /** Registers the module and waits out the launch adoption, so a case reads only its own calls. */
  async function registerModuleAfterAdoption(): Promise<VoiceModule> {
    const module = registerModule()
    await eventually(() => {
      expect(mocks.ensureLocalAsrRoute).toHaveBeenCalled()
    })
    mocks.ensureLocalAsrRoute.mockClear()
    return module
  }

  it('re-adopts the route with the downloaded model once the install resolves', async () => {
    const installGate = Promise.withResolvers<{
      id: string
      version: string
      bytes: number
      reused: number
      downloaded: number
    }>()
    mocks.installSpeechModel.mockReturnValue(installGate.promise)
    mocks.installedSpeechModels.mockImplementation(async () => [{ id: 'sense-voice-small' }])

    const module = await registerModuleAfterAdoption()
    const handler = mocks.handlers.get(voiceApiEvents.installSpeechModel.toEventName())
    if (!handler) throw new Error('Missing speech model install handler')

    const installTask = handler({ id: 'sense-voice-small', version: '1.0.0' }, hostContext())
    await eventually(() => {
      expect(mocks.installSpeechModel).toHaveBeenCalledWith('sense-voice-small', '1.0.0')
    })
    // The store has not changed yet, so there is nothing new to route.
    expect(mocks.ensureLocalAsrRoute).not.toHaveBeenCalled()

    installGate.resolve({
      id: 'sense-voice-small',
      version: '1.0.0',
      bytes: 1,
      reused: 0,
      downloaded: 1
    })
    await installTask

    expect(mocks.ensureLocalAsrRoute).toHaveBeenCalledWith(['sense-voice-small'])
    await module.onDestroy()
  })

  it('re-adopts the route once the removal resolves so the gone model is unbound', async () => {
    const removalGate = Promise.withResolvers<boolean>()
    mocks.uninstallSpeechModel.mockReturnValue(removalGate.promise)
    mocks.installedSpeechModels.mockImplementation(async () => [])

    const module = await registerModuleAfterAdoption()
    const handler = mocks.handlers.get(voiceApiEvents.uninstallSpeechModel.toEventName())
    if (!handler) throw new Error('Missing speech model removal handler')

    const removalTask = handler({ id: 'sense-voice-small', version: '1.0.0' }, hostContext())
    await eventually(() => {
      expect(mocks.uninstallSpeechModel).toHaveBeenCalledWith('sense-voice-small', '1.0.0')
    })
    expect(mocks.ensureLocalAsrRoute).not.toHaveBeenCalled()

    removalGate.resolve(true)
    await removalTask

    expect(mocks.ensureLocalAsrRoute).toHaveBeenCalledWith([])
    await module.onDestroy()
  })
})

/**
 * The status read is the only place a renderer can learn that this build cannot capture at all,
 * and it has to learn it in the same answer as the recogniser half — a build whose recogniser is
 * configured and whose microphone can never open is what #322 was, and a status that reported
 * only the first half left the UI offering an entry point that could only fail.
 */
describe('VoiceModule recognition status capture readiness', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
  })

  /** The recogniser half, which the projection has to carry through beside the capture half. */
  const recogniserStatus = { asr: { ready: true }, stt: { ready: true } }

  it.each([
    {
      // `null` is what the mapper reads out of a probe that reports a loaded component.
      name: 'a host whose capture component is present',
      captureCode: null,
      capture: { ready: true }
    },
    {
      // The code an absent addon is mapped to; that mapping is pinned reason-by-reason in
      // voice-service.stream-provider.test.ts.
      name: 'a build shipped without its capture addon',
      captureCode: 'VOICE_ASR_CAPTURE_COMPONENT_MISSING',
      capture: { ready: false, reason: 'VOICE_ASR_CAPTURE_COMPONENT_MISSING' }
    }
  ])(
    'answers $name with its capture readiness beside the recogniser status',
    async ({ captureCode, capture }) => {
      // `captureCode` drives the mapper stub; `capture` is this test's own expectation of what the
      // handler must project from it, written out rather than derived so a reshaped projection
      // (a dropped `reason`, a `ready: true` beside one) fails instead of tracking the source.
      mocks.captureUnavailableCode.mockReturnValue(captureCode)
      mocks.getRecognitionStatus.mockReturnValue(recogniserStatus)
      const module = registerModule()
      const handler = mocks.handlers.get(voiceApiEvents.getRecognitionStatus.toEventName())
      if (!handler) throw new Error('Missing recognition status handler')

      const status = handler(undefined, hostContext())

      expect(status).toEqual({ ...recogniserStatus, capture })
      await module.onDestroy()
    }
  )
})

describe('VoiceModule recognition record retry/delete/edit transport & retention cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
  })

  it('rejects plugin callers and forwards host callers for retry, delete, and transcript edit', async () => {
    mocks.retryRecord.mockResolvedValue({
      status: 'success',
      record: { id: 'rec-1', capturedAt: 1, source: 'dictate', status: 'success', text: 'ok' }
    })
    mocks.deleteRecord.mockResolvedValue(true)
    mocks.updateTranscript.mockResolvedValue({
      id: 'rec-1',
      capturedAt: 1,
      source: 'dictate',
      status: 'success',
      text: 'edited'
    })

    const module = registerModule()
    const retryHandler = mocks.handlers.get(voiceApiEvents.retryRecognitionRecord.toEventName())
    const deleteHandler = mocks.handlers.get(voiceApiEvents.deleteRecognitionRecord.toEventName())
    const updateHandler = mocks.handlers.get(
      voiceApiEvents.updateRecognitionRecordText.toEventName()
    )
    expect(retryHandler).toBeDefined()
    expect(deleteHandler).toBeDefined()
    expect(updateHandler).toBeDefined()

    const pluginCtx = { ...hostContext(), plugin: { name: 'untrusted-plugin' } }
    await expect(retryHandler!({ recordId: 'rec-1' }, pluginCtx)).rejects.toThrow(
      'VOICE_RECOGNITION_RECORDS_HOST_ONLY'
    )
    await expect(deleteHandler!({ recordId: 'rec-1' }, pluginCtx)).rejects.toThrow(
      'VOICE_RECOGNITION_RECORDS_HOST_ONLY'
    )
    await expect(updateHandler!({ recordId: 'rec-1', text: 'edited' }, pluginCtx)).rejects.toThrow(
      'VOICE_RECOGNITION_RECORDS_HOST_ONLY'
    )

    // Host calls succeed and forward cleanly
    await expect(retryHandler!({ recordId: 'rec-1' }, hostContext())).resolves.toMatchObject({
      status: 'success'
    })
    expect(mocks.retryRecord).toHaveBeenCalledWith({ recordId: 'rec-1' })

    await expect(deleteHandler!({ recordId: 'rec-1' }, hostContext())).resolves.toEqual({
      deleted: true
    })
    expect(mocks.deleteRecord).toHaveBeenCalledWith('rec-1')

    await expect(
      updateHandler!({ recordId: 'rec-1', text: 'edited' }, hostContext())
    ).resolves.toMatchObject({ id: 'rec-1', text: 'edited' })
    expect(mocks.updateTranscript).toHaveBeenCalledWith('rec-1', 'edited')

    // Invalid recordId is rejected
    await expect(retryHandler!({ recordId: '   ' }, hostContext())).rejects.toThrow(
      'VOICE_RECORD_ID_INVALID'
    )

    // Safe API error projection exposes coded record errors cleanly
    const safeOptions = (
      retryHandler as unknown as {
        __safeOptions?: {
          projectError?: (
            error: unknown,
            payload: unknown,
            ctx: unknown
          ) => { code?: string; retryable?: boolean } | null
        }
      }
    ).__safeOptions
    const projected = safeOptions?.projectError?.(
      Object.assign(new Error('VOICE_RECORD_AUDIO_PATH_INVALID'), {
        code: 'VOICE_RECORD_AUDIO_PATH_INVALID',
        retryable: false
      }),
      undefined,
      hostContext()
    )
    expect(projected).toMatchObject({
      code: 'VOICE_RECORD_AUDIO_PATH_INVALID',
      retryable: false
    })

    await module.onDestroy()
  })
})

describe('VoiceModule StartupLazyGuard & retention cleanup lifecycle', () => {
  const RETENTION_TASK_ID = 'voice-records.retention-cleanup'
  const disabledSettings: StartupLazyAppSettingsLike = {
    voiceInput: { enabled: false },
    betaFeatures: { voiceDictation: false, voiceQuickEdit: false },
    dev: { advancedSettings: false }
  }
  const enabledVoiceInputSettings: StartupLazyAppSettingsLike = {
    voiceInput: { enabled: true },
    betaFeatures: { voiceDictation: false, voiceQuickEdit: false },
    dev: { advancedSettings: false }
  }
  const enabledBetaDictationSettings: StartupLazyAppSettingsLike = {
    voiceInput: { enabled: false },
    betaFeatures: { voiceDictation: true, voiceQuickEdit: false },
    dev: { advancedSettings: true }
  }

  function setAppSettings(next: StartupLazyAppSettingsLike): void {
    mocks.appSettings = next as Record<string, unknown>
  }

  function emitAppSettings(next: StartupLazyAppSettingsLike): void {
    setAppSettings(next)
    for (const listener of [...mocks.settingsSubscribers]) {
      listener(next)
    }
  }

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.handlers.clear()
    mocks.settingsSubscribers.length = 0
    setAppSettings(disabledSettings)
    PollingService.getInstance().unregister(RETENTION_TASK_ID)
    mocks.on.mockImplementation(() => vi.fn())
    mocks.onStream.mockImplementation(() => vi.fn())
  })

  afterEach(() => {
    vi.useRealTimers()
    PollingService.getInstance().unregister(RETENTION_TASK_ID)
  })

  it('allocates zero timers or polling tasks when voiceDictation is disabled and passes StartupLazyGuard', async () => {
    vi.useFakeTimers()
    const polling = PollingService.getInstance()
    const registerSpy = vi.spyOn(polling, 'register')
    const module = new VoiceModule()

    await module.onInit({} as ModuleInitContext<TalexEvents>)

    try {
      expect(polling.isRegistered(RETENTION_TASK_ID)).toBe(false)
      expect(registerSpy).not.toHaveBeenCalled()
      expect(vi.getTimerCount()).toBe(0)

      const report = new StartupLazyGuard().auditAfterBootstrap({
        appSettings: disabledSettings
      })
      expect(report.passed).toBe(true)
      expect(report.violations).toEqual([])
      expect(report.disabledFeatures).toContain('voiceDictation')
    } finally {
      registerSpy.mockRestore()
      await module.onDestroy()
    }
  })

  it('registers retention cleanup lazily when toggled on and unregisters cleanly when toggled off', async () => {
    vi.useFakeTimers()
    const polling = PollingService.getInstance()
    const registerSpy = vi.spyOn(polling, 'register')
    const module = new VoiceModule()

    await module.onInit({} as ModuleInitContext<TalexEvents>)

    try {
      expect(polling.isRegistered(RETENTION_TASK_ID)).toBe(false)
      expect(vi.getTimerCount()).toBe(0)

      // Toggle voice input ON -> registers polling + startup cleanup timer once.
      emitAppSettings(enabledVoiceInputSettings)
      expect(polling.isRegistered(RETENTION_TASK_ID)).toBe(true)
      expect(registerSpy).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)

      // Duplicate enabled update is idempotent (no double registration or extra timer).
      emitAppSettings({ ...enabledVoiceInputSettings })
      expect(registerSpy).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(1)

      // Initial startup retention timer fires purgeExpired once outside startup degrade window.
      await vi.advanceTimersByTimeAsync(125_000)
      expect(mocks.purgeExpired).toHaveBeenCalledTimes(1)

      // Toggle voice input OFF -> clears timers, unregisters polling, passes StartupLazyGuard again.
      emitAppSettings(disabledSettings)
      expect(polling.isRegistered(RETENTION_TASK_ID)).toBe(false)
      expect(vi.getTimerCount()).toBe(0)

      // Toggle ON then OFF before the deferred timer fires -> timer must be cancelled cleanly.
      emitAppSettings(enabledVoiceInputSettings)
      expect(polling.isRegistered(RETENTION_TASK_ID)).toBe(true)
      expect(vi.getTimerCount()).toBe(1)
      emitAppSettings(disabledSettings)
      expect(polling.isRegistered(RETENTION_TASK_ID)).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
      await vi.advanceTimersByTimeAsync(130_000)
      expect(mocks.purgeExpired).toHaveBeenCalledTimes(1)

      const report = new StartupLazyGuard().auditAfterBootstrap({
        appSettings: disabledSettings
      })
      expect(report.passed).toBe(true)
      expect(report.violations).toEqual([])
    } finally {
      registerSpy.mockRestore()
      await module.onDestroy()
    }
  })

  it('registers retention cleanup at init when enabled and cleans up completely on destroy', async () => {
    vi.useFakeTimers()
    const polling = PollingService.getInstance()
    setAppSettings(enabledBetaDictationSettings)
    const module = new VoiceModule()

    await module.onInit({} as ModuleInitContext<TalexEvents>)
    expect(polling.isRegistered(RETENTION_TASK_ID)).toBe(true)
    expect(vi.getTimerCount()).toBe(1)

    await module.onDestroy()
    expect(polling.isRegistered(RETENTION_TASK_ID)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    // Subsequent settings updates after destroy must not re-arm retention polling.
    emitAppSettings(enabledVoiceInputSettings)
    expect(polling.isRegistered(RETENTION_TASK_ID)).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })
})
