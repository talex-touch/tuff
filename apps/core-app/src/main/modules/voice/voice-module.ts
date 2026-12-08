import { shell } from 'electron'
import type { ModuleInitContext, ModuleKey } from '@talex-touch/utils'
import { StorageList } from '@talex-touch/utils'
import { resolveVoiceHistoryRetentionMs } from '@talex-touch/utils/common/storage/entity/app-settings'
import { PollingService } from '@talex-touch/utils/common/utils/polling'
import type { getTuffTransportMain, HandlerContext } from '@talex-touch/utils/transport/main'
import type { StreamContext } from '@talex-touch/utils/transport/types'
import type {
  VoiceAsrStreamEvent,
  VoiceAsrStreamPayload,
  VoiceFileTranscriptionEvent,
  VoiceSpeechModelInstallPayload
} from '@talex-touch/utils/transport/sdk/domains/voice'
import {
  VOICE_SPEECH_CATALOG_ERROR_CODES,
  voiceApiEvents
} from '@talex-touch/utils/transport/sdk/domains/voice'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import {
  getStartupDegradeWindowRemainingMs,
  isInStartupDegradeWindow
} from '../../db/runtime-flags'
import { createLogger } from '../../utils/logger'
import {
  getSpeechModelProgress,
  installSpeechModel,
  installedSpeechModels,
  isExpectedSpeechCatalogAuthError,
  projectSpeechCatalogApiError,
  speechModelCatalogView,
  uninstallSpeechModel
} from './speech-model-service'
import { ensureLocalAsrRoute } from '../ai/intelligence-config'
import {
  projectUsageLimitFailure,
  toUsageLimitStreamFailure
} from '../ai/intelligence-error-normalizer'
import { withPermissionSafeApi } from '../../utils/safe-handler'
import { withPermission } from '../permission/channel-guard'
import { BaseModule } from '../abstract-base-module'
import {
  shouldAllowOptionalModuleBackgroundWork,
  type StartupLazyAppSettingsLike
} from '../startup-lazy-guard'
import { getMainConfig, subscribeMainConfig } from '../storage'
import { globalDictationController } from './global-dictation'
import { captureUnavailableCode, voiceService } from './voice-service'
import { getRecognitionStatus } from './voice-provider-runtime'
import { voiceInsightsStore } from './voice-insights-store'
import { voiceKeptRecordings } from './voice-kept-recordings'
import {
  subscribeVoiceRecognitionRecordMutations,
  voiceRecognitionStore
} from './voice-recognition-store'
import { getVoiceSurfacePort } from './voice-ports'
import { CommandVoiceGestureController, registerPlatformVoiceGesture } from './command-gesture'
import { registerVoiceInputSignInDefault } from './voice-input-sign-in'

const voiceLog = createLogger('Voice')

/**
 * Where each platform keeps the microphone permission pane.
 *
 * Constants, never renderer input: these schemes are deliberately absent from the external-URL
 * allowlist, so the only safe way to reach them is for main to hold the whole string. Linux has
 * no equivalent that works across desktops, so it is absent and the caller is told so rather
 * than being handed a button that does nothing.
 */
const MICROPHONE_SETTINGS_URL: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  win32: 'ms-settings:privacy-microphone'
}
const VOICE_PERMISSION = 'voice.dictation'
const VOICE_HISTORY_RETENTION_TASK_ID = 'voice-records.retention-cleanup'
const VOICE_HISTORY_RETENTION_INTERVAL_MS = 6 * 60 * 60 * 1000
const VOICE_HISTORY_RETENTION_TIMEOUT_MS = 60_000
const VOICE_RECORD_PUBLIC_ERROR_CODES = new Set([
  'VOICE_RECOGNITION_RECORDS_HOST_ONLY',
  'VOICE_RECORD_ID_INVALID',
  'VOICE_RECORD_NOT_FOUND',
  'VOICE_RECORD_AUDIO_MISSING',
  'VOICE_RECORD_AUDIO_PATH_INVALID'
])

/**
 * The usage limit set in Audit refuses the recognition and speech these channels run. That refusal
 * is the one failure they answer with its code: the app's own renderer gets which limit and when
 * it resets (VoicePanel and the Home dictation notice say so), a plugin the code alone. Every other
 * failure keeps the public sentence it had (`undefined`).
 */
function projectVoiceUsageLimit(error: unknown, context: HandlerContext) {
  return projectUsageLimitFailure(error, { host: !context?.plugin })
}

function projectVoiceRecordError(error: unknown, context: HandlerContext) {
  const usageLimit = projectVoiceUsageLimit(error, context)
  if (usageLimit) return usageLimit
  const code =
    typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
      ? error.code
      : error instanceof Error && VOICE_RECORD_PUBLIC_ERROR_CODES.has(error.message)
        ? error.message
        : undefined
  if (!code || !VOICE_RECORD_PUBLIC_ERROR_CODES.has(code)) return undefined
  const retryable =
    typeof error === 'object' && error !== null && 'retryable' in error
      ? Boolean(error.retryable)
      : false
  return { error: code, code, retryable }
}

function resolveConfiguredHistoryRetentionMs(): number | null {
  try {
    const setting = getMainConfig(StorageList.APP_SETTING) as
      | { voiceInput?: { historyRetention?: unknown } }
      | undefined
    return resolveVoiceHistoryRetentionMs(setting?.voiceInput?.historyRetention)
  } catch {
    return resolveVoiceHistoryRetentionMs(undefined)
  }
}

/**
 * Voice module — infrastructure for speech capture + dictation sessions.
 *
 * Registers the one-shot `voice.dictate` handler and the live `voice.asrStream`
 * streaming handler (both permission-gated on `voice.dictation`), backed by
 * {@link voiceService}. TTS / true streaming-provider swaps live behind the same
 * transport contract.
 */
export class VoiceModule extends BaseModule<TalexEvents> {
  static readonly key: symbol = Symbol.for('Voice')
  name: ModuleKey = VoiceModule.key

  private transport: ReturnType<typeof getTuffTransportMain> | null = null
  private cleanups: Array<() => void> = []
  private commandGestureController: CommandVoiceGestureController | null = null
  private retentionStartupTimer: ReturnType<typeof setTimeout> | null = null
  private historyRetentionActive = false
  private destroyed = false

  constructor() {
    super(VoiceModule.key)
  }

  async onInit(ctx: ModuleInitContext<TalexEvents>): Promise<void> {
    this.destroyed = false
    const runtime = resolveMainRuntime(ctx, 'VoiceModule.onInit')
    this.transport = runtime.transport

    voiceLog.info('Initializing Voice module')
    voiceRecognitionStore.initialize()
    void voiceKeptRecordings.initialize()
    const mainWindow = runtime.window?.window
    this.cleanups.push(
      subscribeVoiceRecognitionRecordMutations((mutation) => {
        if (!mainWindow || mainWindow.isDestroyed()) return
        runtime.transport.broadcastToWindow(
          mainWindow.id,
          voiceApiEvents.recognitionRecordsChanged,
          mutation
        )
      })
    )
    this.registerChannels()
    await this.adoptInstalledSpeechModel()
    if (this.destroyed) {
      return
    }
    try {
      const disposeSettings = subscribeMainConfig(StorageList.APP_SETTING, (next) => {
        this.syncHistoryRetentionCleanup(next as StartupLazyAppSettingsLike)
      })
      if (typeof disposeSettings === 'function') {
        this.cleanups.push(disposeSettings)
      }
    } catch (error) {
      voiceLog.warn('Voice retention settings subscription skipped', { error })
    }
    this.cleanups.push(registerVoiceInputSignInDefault())
    this.syncHistoryRetentionCleanup()
    globalDictationController.register()
    this.commandGestureController = new CommandVoiceGestureController(
      (payload) => getVoiceSurfacePort().handleVoiceCommandGesture(payload),
      () => getVoiceSurfacePort().isVoiceCommandActive(),
      registerPlatformVoiceGesture
    )
    this.commandGestureController.register()
    voiceLog.success('Voice module initialized')
  }

  private readAppSettings(): StartupLazyAppSettingsLike | undefined {
    try {
      return getMainConfig(StorageList.APP_SETTING) as StartupLazyAppSettingsLike | undefined
    } catch {
      return undefined
    }
  }

  private syncHistoryRetentionCleanup(appSettings?: StartupLazyAppSettingsLike | null): void {
    if (this.destroyed) {
      this.stopHistoryRetentionCleanup()
      return
    }

    const settings = appSettings !== undefined ? appSettings : this.readAppSettings()
    const allowed = shouldAllowOptionalModuleBackgroundWork('voiceDictation', {
      appSettings: settings
    })
    if (!allowed) {
      this.stopHistoryRetentionCleanup()
      return
    }

    if (this.historyRetentionActive) {
      return
    }

    this.scheduleHistoryRetentionCleanup()
  }

  private stopHistoryRetentionCleanup(): void {
    this.historyRetentionActive = false
    if (this.retentionStartupTimer) {
      clearTimeout(this.retentionStartupTimer)
      this.retentionStartupTimer = null
    }
    try {
      PollingService.getInstance().unregister(VOICE_HISTORY_RETENTION_TASK_ID)
    } catch {
      // Polling may not have been registered in isolated unit tests.
    }
  }

  private scheduleHistoryRetentionCleanup(): void {
    if (
      this.destroyed ||
      this.historyRetentionActive ||
      typeof voiceRecognitionStore.purgeExpired !== 'function'
    ) {
      return
    }
    this.historyRetentionActive = true
    const runCleanup = async (): Promise<void> => {
      if (this.destroyed || !this.historyRetentionActive || isInStartupDegradeWindow()) return
      try {
        const retentionMs = resolveConfiguredHistoryRetentionMs()
        if (retentionMs === null) return
        const result = await voiceRecognitionStore.purgeExpired(retentionMs)
        if (result.deletedRecords > 0 || result.deletedFiles > 0) {
          voiceLog.info('Voice recognition retention cleanup completed', {
            meta: {
              deletedRecords: result.deletedRecords,
              deletedFiles: result.deletedFiles
            }
          })
        }
      } catch (error) {
        voiceLog.warn('Voice recognition retention cleanup failed', { error })
      }
    }

    const delayMs = isInStartupDegradeWindow()
      ? Math.max(1_000, getStartupDegradeWindowRemainingMs() + 1_000)
      : 5_000
    this.retentionStartupTimer = setTimeout(() => {
      this.retentionStartupTimer = null
      void runCleanup()
    }, delayMs)
    this.retentionStartupTimer.unref?.()

    try {
      const polling = PollingService.getInstance()
      if (!polling.isRegistered(VOICE_HISTORY_RETENTION_TASK_ID)) {
        polling.register(VOICE_HISTORY_RETENTION_TASK_ID, runCleanup, {
          lane: 'maintenance',
          backpressure: 'latest_wins',
          dedupeKey: VOICE_HISTORY_RETENTION_TASK_ID,
          interval: VOICE_HISTORY_RETENTION_INTERVAL_MS,
          unit: 'milliseconds',
          timeoutMs: VOICE_HISTORY_RETENTION_TIMEOUT_MS
        })
      }
    } catch (error) {
      voiceLog.warn('Voice retention polling registration failed', { error })
    }
  }

  /**
   * Gives a machine that already holds on-device weights a route to use them.
   *
   * Installing the model is the intent; needing a second, unrelated trip to the channels page to
   * make it audible is not something a user can be expected to discover. Weight listing is a local
   * directory read, so this costs nothing when there is nothing installed — and a failure must not
   * take the module down with it, because dictation is only one of the things this module owns.
   */
  private async adoptInstalledSpeechModel(): Promise<void> {
    try {
      const installed = await installedSpeechModels()
      ensureLocalAsrRoute(installed.map((model) => model.id))
    } catch (error) {
      voiceLog.warn('On-device speech route adoption failed', { error })
    }
  }

  async onDestroy(): Promise<void> {
    this.destroyed = true
    this.stopHistoryRetentionCleanup()
    this.commandGestureController?.unregister()
    this.commandGestureController = null
    voiceService.dispose()
    await voiceKeptRecordings.discardAll()
    globalDictationController.unregister()
    for (const cleanup of this.cleanups.splice(0)) {
      try {
        cleanup()
      } catch (error) {
        voiceLog.warn('Voice channel cleanup failed', { error })
      }
    }
    this.transport = null
  }

  private registerChannels(): void {
    const transport = this.transport
    if (!transport) return

    // One-shot dictation.
    this.cleanups.push(
      transport.on(
        voiceApiEvents.dictate,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          (payload, context) => voiceService.dictate(payload, context),
          {
            onError: (error) => voiceLog.error('Voice dictate failed:', { error }),
            projectError: (error, _payload, context) => projectVoiceUsageLimit(error, context)
          }
        )
      )
    )

    // Main-owned uploaded audio transcription.
    this.cleanups.push(
      transport.on(
        voiceApiEvents.transcribeUpload,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          (payload) => voiceService.transcribeUpload(payload),
          { onError: (error) => voiceLog.error('Voice upload transcription failed:', { error }) }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.getRecognitionStatus,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          (_payload, context) => {
            if (context?.plugin) throw new Error('VOICE_RECOGNITION_HOST_ONLY')
            // Capture readiness is composed here rather than inside the routing projection: it is a
            // fact about the native component, not about which recogniser is bound. The two are
            // answered together so a caller cannot read one and miss the other — the packaging bug
            // behind #322 was a build whose recogniser was configured and whose microphone could
            // never open, and the status only ever reported the first half.
            const captureCode = captureUnavailableCode()
            return {
              ...getRecognitionStatus(),
              capture: captureCode ? { ready: false, reason: captureCode } : { ready: true }
            }
          },
          { onError: (error) => voiceLog.error('Voice recognition status read failed:', { error }) }
        )
      )
    )

    this.cleanups.push(
      transport.onStream(voiceApiEvents.transcribeFile, async (_payload, context) => {
        const streamContext = context as unknown as StreamContext<VoiceFileTranscriptionEvent>
        try {
          await withPermission(
            { permissionId: VOICE_PERMISSION },
            async (_nextPayload, nextContext) => {
              if (nextContext.plugin) throw new Error('VOICE_RECOGNITION_HOST_ONLY')
              for await (const event of voiceService.transcribeFile(streamContext.signal)) {
                if (streamContext.isCancelled()) return
                streamContext.emit(event)
              }
              if (!streamContext.isCancelled()) streamContext.end()
            }
          )(_payload, context as unknown as HandlerContext)
        } catch (error) {
          if (!streamContext.isCancelled()) {
            voiceLog.error('Voice file transcription failed:', { error })
            context.error(error instanceof Error ? error : new Error(String(error)))
          }
        }
      })
    )

    // The settings button on a device failure. Nothing crosses the boundary but the intent.
    this.cleanups.push(
      transport.on(
        voiceApiEvents.openMicrophoneSettings,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async () => {
            const url = MICROPHONE_SETTINGS_URL[process.platform]
            if (!url) throw new Error('VOICE_MICROPHONE_SETTINGS_UNSUPPORTED')
            await shell.openExternal(url)
          },
          {
            onError: (error) => voiceLog.error('Opening microphone settings failed:', { error })
          }
        )
      )
    )

    // The HUD's undo/retry notice has left the screen, so the audio it could have spent has
    // nothing left pointing at it.
    this.cleanups.push(
      transport.on(
        voiceApiEvents.discardRecovery,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          () => voiceService.discardRecovery(),
          { onError: (error) => voiceLog.error('Voice discard recovery failed:', { error }) }
        )
      )
    )

    // Does a cancelled or failed recording still exist? Lets the dock offer recovery after
    // the pill has already collapsed, which is the only thing that makes the window reachable.
    this.cleanups.push(
      transport.on(
        voiceApiEvents.recoveryStatus,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          () => voiceService.getRecoveryStatus(),
          { onError: (error) => voiceLog.error('Voice recovery status failed:', { error }) }
        )
      )
    )

    // The composer's voice clip: recognize its kept audio again, or let it go. Host renderer only —
    // a plugin never receives `keepRecording` (see the asrStream handler), so it has no clip.
    this.cleanups.push(
      transport.on(
        voiceApiEvents.transcribeRecording,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          (payload, context) => {
            if (context?.plugin) throw new Error('VOICE_RECORDING_HOST_ONLY')
            return voiceService.transcribeRecording(payload)
          },
          {
            onError: (error) => voiceLog.error('Voice clip recognition failed:', { error }),
            projectError: (error, _payload, context) => projectVoiceUsageLimit(error, context)
          }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.discardRecording,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          (payload, context) => {
            if (context?.plugin) throw new Error('VOICE_RECORDING_HOST_ONLY')
            return voiceKeptRecordings.discard(payload.recordingId)
          },
          { onError: (error) => voiceLog.error('Voice clip discard failed:', { error }) }
        )
      )
    )

    // Retry the last failed streaming session against the audio it already captured.
    this.cleanups.push(
      transport.on(
        voiceApiEvents.retryLastFailure,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          (payload) => voiceService.retryLastFailure(payload),
          {
            onError: (error) => voiceLog.error('Voice retry failed:', { error }),
            projectError: (error, _payload, context) => projectVoiceUsageLimit(error, context)
          }
        )
      )
    )

    // Aggregate-only insights and deletion are host-renderer-only; plugins never receive these handlers.
    this.cleanups.push(
      transport.on(
        voiceApiEvents.getInsights,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          (_payload, context) => {
            if (context?.plugin) throw new Error('VOICE_INSIGHTS_HOST_ONLY')
            return voiceInsightsStore.getInsights()
          },
          { onError: (error) => voiceLog.error('Voice insights read failed:', { error }) }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.getRecognitionRecords,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          (_payload, context) => {
            if (context?.plugin) throw new Error('VOICE_RECOGNITION_RECORDS_HOST_ONLY')
            return voiceRecognitionStore.list()
          },
          {
            onError: (error) => voiceLog.error('Voice recognition records read failed:', { error })
          }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.clearRecognitionRecords,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async (_payload, context) => {
            if (context?.plugin) throw new Error('VOICE_RECOGNITION_RECORDS_HOST_ONLY')
            await voiceRecognitionStore.clear()
          },
          {
            onError: (error) => voiceLog.error('Voice recognition records clear failed:', { error })
          }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.retryRecognitionRecord,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async (payload, context) => {
            if (context?.plugin) throw new Error('VOICE_RECOGNITION_RECORDS_HOST_ONLY')
            const recordId = typeof payload?.recordId === 'string' ? payload.recordId.trim() : ''
            if (!recordId) {
              throw Object.assign(new Error('VOICE_RECORD_ID_INVALID'), {
                code: 'VOICE_RECORD_ID_INVALID',
                retryable: false
              })
            }
            return await voiceService.retryRecord({ ...payload, recordId })
          },
          {
            onError: (error) => voiceLog.error('Voice recognition record retry failed:', { error }),
            projectError: (error, _payload, context) => projectVoiceRecordError(error, context)
          }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.deleteRecognitionRecord,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async (payload, context) => {
            if (context?.plugin) throw new Error('VOICE_RECOGNITION_RECORDS_HOST_ONLY')
            const recordId = typeof payload?.recordId === 'string' ? payload.recordId.trim() : ''
            if (!recordId) {
              throw Object.assign(new Error('VOICE_RECORD_ID_INVALID'), {
                code: 'VOICE_RECORD_ID_INVALID',
                retryable: false
              })
            }
            const deleted = await voiceRecognitionStore.delete(recordId)
            return { deleted }
          },
          {
            onError: (error) =>
              voiceLog.error('Voice recognition record delete failed:', { error }),
            projectError: (error, _payload, context) => projectVoiceRecordError(error, context)
          }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.updateRecognitionRecordText,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async (payload, context) => {
            if (context?.plugin) throw new Error('VOICE_RECOGNITION_RECORDS_HOST_ONLY')
            const recordId = typeof payload?.recordId === 'string' ? payload.recordId.trim() : ''
            if (!recordId) {
              throw Object.assign(new Error('VOICE_RECORD_ID_INVALID'), {
                code: 'VOICE_RECORD_ID_INVALID',
                retryable: false
              })
            }
            return await voiceRecognitionStore.updateTranscript(recordId, payload.text)
          },
          {
            onError: (error) =>
              voiceLog.error('Voice recognition record update failed:', { error }),
            projectError: (error, _payload, context) => projectVoiceRecordError(error, context)
          }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.clearInsights,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async (_payload, context) => {
            if (context?.plugin) throw new Error('VOICE_INSIGHTS_HOST_ONLY')
            await voiceInsightsStore.clearInsights()
          },
          { onError: (error) => voiceLog.error('Voice insights clear failed:', { error }) }
        )
      )
    )

    /*
     * On-device model catalog and installs.
     *
     * Host-renderer only: these handlers read the cloud catalog (which carries digests and
     * download URLs) and write hundreds of megabytes into the user's model store. A plugin has
     * no reason to do either, so the context check is the same guard the insights handlers use.
     */
    this.cleanups.push(
      transport.on(
        voiceApiEvents.getSpeechModelCatalog,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async (_payload, context) => {
            if (context?.plugin) throw new Error('VOICE_SPEECH_MODELS_HOST_ONLY')
            return speechModelCatalogView()
          },
          {
            onError: (error) => {
              if (isExpectedSpeechCatalogAuthError(error)) {
                voiceLog.info('Speech model catalog unavailable: authentication required', {
                  meta: { code: VOICE_SPEECH_CATALOG_ERROR_CODES.authRequired }
                })
                return
              }
              voiceLog.error('Speech model catalog read failed:', { error })
            },
            projectError: projectSpeechCatalogApiError
          }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.listInstalledSpeechModels,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async (_payload, context) => {
            if (context?.plugin) throw new Error('VOICE_SPEECH_MODELS_HOST_ONLY')
            return installedSpeechModels()
          },
          { onError: (error) => voiceLog.error('Installed speech models read failed:', { error }) }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.installSpeechModel,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async (payload: VoiceSpeechModelInstallPayload, context) => {
            if (context?.plugin) throw new Error('VOICE_SPEECH_MODELS_HOST_ONLY')
            const result = await installSpeechModel(payload.id, payload.version)
            /*
             * The download is the user asking for dictation. Routing follows the store here rather
             * than at the next launch: a bundle that is on disk but bound to nothing leaves `本地`
             * reporting an unavailable route for weights the user just paid for.
             */
            await this.adoptInstalledSpeechModel()
            return result
          },
          {
            onError: (error) => {
              if (isExpectedSpeechCatalogAuthError(error)) {
                voiceLog.info('Speech model install requires authentication', {
                  meta: { code: VOICE_SPEECH_CATALOG_ERROR_CODES.authRequired }
                })
                return
              }
              voiceLog.error('Speech model install failed:', { error })
            },
            projectError: projectSpeechCatalogApiError
          }
        )
      )
    )
    this.cleanups.push(
      transport.on(
        voiceApiEvents.uninstallSpeechModel,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async (payload: VoiceSpeechModelInstallPayload, context) => {
            if (context?.plugin) throw new Error('VOICE_SPEECH_MODELS_HOST_ONLY')
            await uninstallSpeechModel(payload.id, payload.version)
            // Same rule in reverse: the route has to stop naming a model that is no longer here.
            await this.adoptInstalledSpeechModel()
          },
          { onError: (error) => voiceLog.error('Speech model removal failed:', { error }) }
        )
      )
    )

    this.cleanups.push(
      transport.on(
        voiceApiEvents.getSpeechModelProgress,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          async (_payload, context) => {
            if (context?.plugin) throw new Error('VOICE_SPEECH_MODELS_HOST_ONLY')
            return getSpeechModelProgress()
          },
          { onError: (error) => voiceLog.error('Speech model progress read failed:', { error }) }
        )
      )
    )

    // Text-to-speech.
    this.cleanups.push(
      transport.on(
        voiceApiEvents.speak,
        withPermissionSafeApi(
          { permissionId: VOICE_PERMISSION },
          (payload) => voiceService.speak(payload),
          {
            onError: (error) => voiceLog.error('Voice speak failed:', { error }),
            projectError: (error, _payload, context) => projectVoiceUsageLimit(error, context)
          }
        )
      )
    )

    // Streaming dictation (live partials → final → end).
    this.cleanups.push(
      transport.onStream(voiceApiEvents.asrStream, async (payload, context) => {
        try {
          await withPermission(
            { permissionId: VOICE_PERMISSION },
            async (nextPayload, nextContext) => {
              const streamContext = nextContext as unknown as StreamContext<VoiceAsrStreamEvent>
              // A kept clip is the host composer's: a plugin's session never leaves audio behind.
              const streamPayload = nextContext.plugin
                ? { ...(nextPayload as VoiceAsrStreamPayload), keepRecording: false }
                : (nextPayload as VoiceAsrStreamPayload)
              for await (const event of voiceService.streamDictation(
                streamPayload,
                streamContext.signal,
                { stopSignal: streamContext.stopSignal }
              )) {
                if (streamContext.isCancelled()) break
                streamContext.emit(event)
              }
              streamContext.end()
            }
          )(payload, context as unknown as HandlerContext)
        } catch (error) {
          voiceLog.error('Voice asrStream failed:', { error })
          // A refusal by the usage limit tells the app which limit and when it resets, a plugin the
          // code; any other failure goes out as it did.
          const failure = toUsageLimitStreamFailure(error, { host: !context.plugin })
          context.error(failure instanceof Error ? failure : new Error(String(failure)))
        }
      })
    )
  }
}

export const voiceModule = new VoiceModule()
