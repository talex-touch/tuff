import { lookup } from 'node:dns/promises'
import path from 'node:path'
import process from 'node:process'
import type { IPluginManager, ITouchPlugin } from '@talex-touch/utils/plugin'
import { spawnSafe } from '@talex-touch/utils/common/utils/safe-shell'
import type {
  ITuffTransportMain,
  PluginActivationIdentity
} from '@talex-touch/utils/transport/main'
import type { VoiceAsrStreamEvent } from '@talex-touch/utils/transport/sdk/domains/voice'
import type { FlowDispatchOptions, FlowPayload } from '@talex-touch/utils/types/flow'
import { app, BrowserWindow, dialog, shell } from 'electron'
import fse from 'fs-extra'
import type { ModuleInitContext } from '@talex-touch/utils'
import { TalexEvents, touchEventBus } from '../../../core/eventbus/touch-event'
import { discoverNativeBrowsers } from '../../../utils/browser-inventory'
import { openValidatedExternalUrl } from '../../../utils/external-url-policy'
import { onLocaleChange, t } from '../../../utils/i18n-helper'
import { getAppDestinationNavigationService } from '../../app-destination/app-destination-navigation'
import { getPluginRecommendationApi } from '../../box-tool/search-engine/recommendation/plugin-recommendation-api'
import { getClipboardHostService } from '../../clipboard/clipboard-host-service'
import { flowBus } from '../../flow-bus/flow-bus'
import { getNetworkService } from '../../network'
import { getPermissionModule } from '../../permission'
import {
  createFixedPluginAiSessionsService,
  createPluginAiSessionsCapabilities,
  type TrustedPluginAiSessionsService
} from '../host/plugin-ai-sessions-capabilities'
import {
  createFixedPluginBrowserDataService,
  createPluginBrowserDataCapabilities,
  createPluginBrowserDataSqliteQuery,
  type PluginBrowserDataSourceId
} from '../host/plugin-browser-data-capabilities'
import {
  createFixedPluginBrowserOpenService,
  createPluginBrowserOpenCapabilities,
  createPluginBrowserOpenProcess
} from '../host/plugin-browser-open-capabilities'
import {
  createPluginBusinessCapabilities,
  type PluginBusinessCapabilities,
  type PluginBusinessClipboardHostService,
  type PluginBusinessNetworkService
} from '../host/plugin-business-capabilities'
import type { PluginHostCapabilityDefinition } from '../host/plugin-host-capabilities'
import { createPluginLanguageCapabilities } from '../host/plugin-host-language-capabilities'
import { createPluginRecommendationCapabilities } from '../host/plugin-host-recommend-capabilities'
import {
  createPluginHostNexusService,
  createPluginRequestReplyCapabilities
} from '../host/plugin-host-request-reply'
import {
  createFixedPluginHostsService,
  createPluginHostsCapabilities,
  type TrustedPluginHostsService
} from '../host/plugin-hosts-capabilities'
import { createPluginImageToolsCapabilities } from '../host/plugin-image-tools-capabilities'
import { createWorkerPluginImageToolsRenderer } from '../host/plugin-image-tools-worker-client'
import { createPluginIntelligenceCapabilities } from '../host/plugin-intelligence-capabilities'
import { createPluginIntelligenceContextCapabilities } from '../host/plugin-intelligence-context-capabilities'
import { createPluginIntelligenceContextHostService } from '../host/plugin-intelligence-context-host-service'
import { createPluginIntelligenceContextStreamCapabilities } from '../host/plugin-intelligence-context-stream-capabilities'
import { createPluginIntelligenceContextStreamHostService } from '../host/plugin-intelligence-context-stream-host-service'
import { createPluginIntelligenceHostService } from '../host/plugin-intelligence-host-service'
import {
  createDefaultPluginOrcaService,
  createPluginOrcaCapabilities,
  type TrustedPluginOrcaService
} from '../host/plugin-orca-capabilities'
import {
  createFixedPluginSnipasteDiscovery,
  createFixedPluginSnipasteExecutor,
  createPluginSnipasteProcess,
  createPluginSnipasteProcessCapability
} from '../host/plugin-process-capabilities'
import type { PluginRuntimeService } from '../host/plugin-runtime-service'
import {
  createFixedPluginSystemActionConfirmation,
  createFixedPluginSystemActionExecutor,
  createPluginSystemActionCapabilities,
  createPluginSystemActionProcess
} from '../host/plugin-system-capabilities'
import {
  createPluginVoiceCapabilities,
  type PluginVoiceHostService,
  type PluginVoiceStreamEvent
} from '../host/plugin-voice-capabilities'
import {
  createFixedPluginVscodeProjectsService,
  createPluginVscodeProjectsCapabilities
} from '../host/plugin-vscode-projects-capabilities'
import {
  createFixedPluginWindowManagerService,
  createPluginWindowManagerCapabilities,
  createPluginWindowManagerProcess
} from '../host/plugin-window-manager-capabilities'
import {
  createFixedPluginWindowPresetExecutor,
  createPluginWindowPresetCapabilities,
  createPluginWindowPresetProcess
} from '../host/plugin-window-preset-capabilities'
import {
  createFixedPluginWorkspaceScriptHost,
  createPluginWorkspaceScriptCapabilities,
  createPluginWorkspaceScriptProcess,
  resolvePluginWorkspacePackageManagerPath
} from '../host/plugin-workspace-script-capabilities'
import { TouchPlugin } from '../plugin'
import { getHostLocale } from '../plugin-localization-channels'
import {
  getPluginCloudAuthPort,
  getPluginIntelligenceContextPort,
  getPluginVoicePort
} from '../plugin-ports'
import type { PluginPreferencesAndUiBundle } from '../plugin-preferences'
import type { TouchPluginRuntimeCapabilities } from '../plugin-runtime-capabilities'
import type { PluginSqliteResourceOwnerRegistry } from '../runtime/plugin-sqlite-resource-owner'
import {
  createPluginAiSessionsMetadataLister,
  createPluginHostsDialogConfirm,
  createPluginHostsFileReplacer,
  createPluginImageToolsHostAdapters,
  createPluginVscodeProjectOpener,
  createPluginWorkspaceScriptDialogs
} from './plugin-elevated-host-adapters'
import {
  hasDeclaredPluginPermission,
  invokeQuickOpsHostOperation,
  isRecord
} from './plugin-host-support-service'

const NEXUS_SUCCESS_STATUSES = Object.freeze(
  Array.from({ length: 100 }, (_value, index) => index + 200)
)

/**
 * Keeps the plugin voice stream to the events its contract declares.
 * Drops non-contract frames such as `level` instead of widening the published surface.
 */
export async function* narrowVoiceStreamForPlugins(
  source: AsyncIterable<VoiceAsrStreamEvent>
): AsyncIterable<PluginVoiceStreamEvent> {
  for await (const event of source) {
    if (event.type === 'partial' || event.type === 'final' || event.type === 'end') {
      yield event
    }
  }
}

export interface PluginHostCapabilityBundleDeps {
  app: ModuleInitContext<TalexEvents>['app']
  transport: ITuffTransportMain
  mainWindowId: number
  secureStoreRootPath: string
  hostsBackupDirectory: string
  pluginSqliteResources: PluginSqliteResourceOwnerRegistry
  preferencesAndUi: PluginPreferencesAndUiBundle
  getPluginManager: () => IPluginManager | undefined
  getRuntimeService: () => PluginRuntimeService | null
}

export interface PluginHostCapabilityBundle {
  readonly pluginBusinessCapabilities: PluginBusinessCapabilities
  readonly runtimeCapabilityDefinitions: readonly PluginHostCapabilityDefinition[]
  readonly touchPluginCapabilityFactories: Omit<TouchPluginRuntimeCapabilities, 'runtimeService'>
  readonly authorizePluginCapability: (pluginName: string, permissionId: string) => boolean
  readonly watchPluginPermissionRevoked: (
    pluginName: string,
    permissionId: string,
    onRevoke: () => void
  ) => () => void
  readonly hostsService: TrustedPluginHostsService
  readonly orcaService: TrustedPluginOrcaService
  readonly aiSessionsService: TrustedPluginAiSessionsService
}

export function createPluginHostCapabilityBundle(
  deps: PluginHostCapabilityBundleDeps
): PluginHostCapabilityBundle {
  const resolveTouchPlugin = (pluginName: string): TouchPlugin | undefined => {
    const plugin = deps.getPluginManager()?.getPluginByName(pluginName)
    return plugin instanceof TouchPlugin ? plugin : undefined
  }
  const resolveCurrentActivation = (pluginName: string) =>
    deps.transport.keyManager?.resolveCurrentIdentity?.(pluginName)
  const resolveHostGeneration = (activation: PluginActivationIdentity) =>
    deps.getRuntimeService()?.resolveHostGeneration(activation)
  const resolveOwnerHostGeneration = (activation: PluginActivationIdentity) =>
    deps.getRuntimeService()?.resolve(activation)?.owner.hostGeneration

  const authorizePluginCapability = (pluginName: string, permissionId: string): boolean => {
    try {
      const permissionModule = getPermissionModule()
      const store = permissionModule?.getStore()
      const plugin = deps.getPluginManager()?.getPluginByName(pluginName) as
        | ITouchPlugin
        | undefined
      if (
        !store ||
        !plugin ||
        typeof plugin.sdkapi !== 'number' ||
        !hasDeclaredPluginPermission(plugin, permissionId)
      ) {
        return false
      }
      return store.hasPermission(pluginName, permissionId, plugin.sdkapi) === true
    } catch {
      return false
    }
  }

  const watchPluginPermissionRevoked = (
    pluginName: string,
    permissionId: string,
    onRevoke: () => void
  ): (() => void) => {
    const listener = (event: unknown): void => {
      if (!isRecord(event) || event.pluginId !== pluginName) return
      const permissionIds = Array.isArray(event.permissionIds)
        ? event.permissionIds.filter((value): value is string => typeof value === 'string')
        : []
      if (event.all === true || permissionIds.includes(permissionId)) onRevoke()
    }
    touchEventBus.on(TalexEvents.PERMISSION_REVOKED, listener)
    return () => touchEventBus.off(TalexEvents.PERMISSION_REVOKED, listener)
  }

  const pluginBusinessCapabilities = createPluginBusinessCapabilities({
    resolvePlugin: resolveTouchPlugin,
    resolveHostGeneration,
    hasPermission: (pluginName, permissionId, sdkapi) => {
      try {
        const plugin = deps.getPluginManager()?.getPluginByName(pluginName)
        if (!plugin || !hasDeclaredPluginPermission(plugin, permissionId)) return false
        return (
          getPermissionModule()?.getStore().hasPermission(pluginName, permissionId, sdkapi) === true
        )
      } catch {
        return false
      }
    },
    sqliteOwners: deps.pluginSqliteResources,
    secureStoreRootPath: deps.secureStoreRootPath,
    secureStore: deps.preferencesAndUi.secureStore,
    ...deps.preferencesAndUi.capabilities,
    clipboard: Object.freeze<PluginBusinessClipboardHostService>({
      read: async (request, context, signal) => {
        const service = getClipboardHostService()
        if (!service) throw new Error('PLUGIN_BUSINESS_CLIPBOARD_UNAVAILABLE')
        return await service.read(request, context, signal)
      },
      write: async (request, context, signal) => {
        const service = getClipboardHostService()
        if (!service) throw new Error('PLUGIN_BUSINESS_CLIPBOARD_UNAVAILABLE')
        await service.write(request, context, signal)
      },
      copyAndPaste: async (request, context, signal) => {
        const service = getClipboardHostService()
        if (!service) throw new Error('PLUGIN_BUSINESS_CLIPBOARD_UNAVAILABLE')
        return await service.copyAndPaste(request, context, signal)
      }
    }),
    openUrl: async (url) =>
      await openValidatedExternalUrl(url, {
        opener: async (target) => await shell.openExternal(target)
      }),
    network: Object.freeze<PluginBusinessNetworkService>({
      requestPinned: async (options, policy) =>
        await getNetworkService().requestPinnedNoRedirect(options, policy),
      resolveAddresses: async (hostname) =>
        (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address)
    })
  })

  const nexusService = createPluginHostNexusService({
    getBaseUrl: () => getPluginCloudAuthPort().getRuntimeNexusBaseUrl(),
    getCredential: () => getPluginCloudAuthPort().getAuthToken(),
    resolveAddresses: async (hostname) =>
      (await lookup(hostname, { all: true, verbatim: true })).map((entry) => entry.address),
    requestPinned: async (request) =>
      await getNetworkService().requestPinnedNoRedirect(
        {
          method: request.method,
          url: request.url,
          headers: { ...request.headers },
          ...(Object.hasOwn(request, 'body') ? { body: request.body } : {}),
          responseType: 'json',
          timeoutMs: 30_000,
          retryPolicy: { maxRetries: 0 },
          validateStatus: [...NEXUS_SUCCESS_STATUSES],
          signal: request.signal
        },
        {
          resolvedAddresses: request.resolvedAddresses,
          maxResponseBytes: request.maxResponseBytes
        }
      )
  })

  const requestReplyCapabilities = createPluginRequestReplyCapabilities({
    resolveCurrentActivation,
    resolveHostGeneration: resolveOwnerHostGeneration,
    authorizeCapability: authorizePluginCapability,
    watchPermissionRevoked: watchPluginPermissionRevoked,
    authState: () => getPluginCloudAuthPort().getSanitizedAuthSessionState(),
    nexus: nexusService,
    quickOps: Object.freeze({
      invoke: async (operation, payload, signal) =>
        await invokeQuickOpsHostOperation(deps.transport, operation, payload, signal)
    }),
    flow: Object.freeze({
      dispatch: async (senderId, payload, options, signal) =>
        await flowBus.dispatch(
          senderId,
          payload as FlowPayload,
          options as FlowDispatchOptions,
          signal
        )
    }),
    preferences: deps.preferencesAndUi.requestReplyPreferences
  })

  const voiceCapabilities = createPluginVoiceCapabilities({
    resolveCurrentActivation,
    resolveHostGeneration: resolveOwnerHostGeneration,
    service: Object.freeze<PluginVoiceHostService>({
      dictate: async (payload, signal, caller) => {
        if (signal.aborted) throw new Error('PLUGIN_VOICE_CANCELLED')
        const result = await getPluginVoicePort().dictate(payload, undefined, signal, caller)
        if (signal.aborted) throw new Error('PLUGIN_VOICE_CANCELLED')
        return result
      },
      speak: async (payload, signal, caller) => {
        if (signal.aborted) throw new Error('PLUGIN_VOICE_CANCELLED')
        const result = await getPluginVoicePort().speak(payload, signal, caller)
        if (signal.aborted) throw new Error('PLUGIN_VOICE_CANCELLED')
        return result
      },
      stream: (payload, signal, caller) => {
        if (signal.aborted) throw new Error('PLUGIN_VOICE_CANCELLED')
        return narrowVoiceStreamForPlugins(
          getPluginVoicePort().streamDictation(
            {
              ...(payload.language ? { language: payload.language } : {})
            },
            signal,
            { caller }
          )
        )
      }
    })
  })

  const recommendationCapabilities = createPluginRecommendationCapabilities({
    resolveCurrentActivation,
    resolveHostGeneration,
    api: {
      registerPluginProvider: (pluginName, provider) => {
        const engine = getPluginRecommendationApi()
        if (!engine) {
          throw new Error('RecommendationEngine is not available')
        }
        return engine.registerPluginProvider(pluginName, provider)
      },
      unregisterPluginProvider: (pluginName, providerId) =>
        getPluginRecommendationApi()?.unregisterPluginProvider(pluginName, providerId) ?? false
    }
  })

  const languageCapabilities = createPluginLanguageCapabilities({
    resolveCurrentActivation,
    resolveHostGeneration,
    resolveSdkApi: (pluginName) =>
      (deps.getPluginManager()?.getPluginByName(pluginName) as ITouchPlugin | undefined)?.sdkapi,
    service: { getLanguage: getHostLocale, onLanguageChange: onLocaleChange }
  })

  const intelligenceHostService = createPluginIntelligenceHostService()
  const intelligenceContextHostService = createPluginIntelligenceContextHostService({
    invoke: (request, actor, hostOptions) =>
      getPluginIntelligenceContextPort().invoke(request, actor, hostOptions)
  })
  const intelligenceContextStreamHostService = createPluginIntelligenceContextStreamHostService({
    stream: (request, actor, hostOptions) =>
      getPluginIntelligenceContextPort().stream(request, actor, hostOptions)
  })

  const snipasteDiscovery = createFixedPluginSnipasteDiscovery({
    platform: process.platform,
    homeDirectory: app.getPath('home'),
    fileSystem: Object.freeze({
      async kind(target: string) {
        try {
          const stats = await fse.lstat(target)
          if (stats.isSymbolicLink()) return 'symlink' as const
          if (stats.isFile()) return 'file' as const
          if (stats.isDirectory()) return 'directory' as const
          return 'other' as const
        } catch {
          return 'missing' as const
        }
      },
      realpath: (target: string) => fse.realpath(target)
    })
  })
  const snipasteExecutor = createFixedPluginSnipasteExecutor({
    platform: process.platform,
    environment: process.env,
    spawn: (executable, args, options) =>
      createPluginSnipasteProcess(
        spawnSafe(executable, [...args], {
          cwd: options.cwd,
          detached: options.detached,
          env: { ...options.env },
          shell: options.shell,
          stdio: options.stdio,
          windowsHide: options.windowsHide
        })
      )
  })

  const systemActionExecutor = createFixedPluginSystemActionExecutor({
    platform: process.platform,
    spawn: (executable, args, options) =>
      createPluginSystemActionProcess(
        spawnSafe(executable, [...args], {
          windowsHide: options.windowsHide,
          stdio: options.stdio
        })
      )
  })
  const systemActionConfirmation = createFixedPluginSystemActionConfirmation({
    translate: t,
    showMessageBox: async (options) => {
      const parentWindow = BrowserWindow.fromId(deps.mainWindowId)
      if (!parentWindow || parentWindow.isDestroyed()) return { response: 0 }
      const result = await dialog.showMessageBox(parentWindow, {
        type: options.type,
        title: options.title,
        message: options.message,
        detail: options.detail,
        buttons: [...options.buttons],
        defaultId: options.defaultId,
        cancelId: options.cancelId,
        noLink: options.noLink,
        signal: options.signal
      })
      if (parentWindow.isDestroyed()) return { response: 0 }
      return { response: result.response }
    }
  })
  const systemActionWindow = Object.freeze({
    showMainWindow: async (
      activation: PluginActivationIdentity,
      hostGeneration: number,
      signal: AbortSignal
    ): Promise<void> => {
      const assertCurrent = (): void => {
        if (signal.aborted) throw new Error('PLUGIN_HOST_CAPABILITY_CANCELLED')
        const current = resolveCurrentActivation(activation.name)
        if (
          !current ||
          current.name !== activation.name ||
          current.pluginInstanceId !== activation.pluginInstanceId ||
          current.activationGeneration !== activation.activationGeneration ||
          current.key !== activation.key ||
          resolveOwnerHostGeneration(activation) !== hostGeneration
        ) {
          throw new Error('PLUGIN_SYSTEM_ACTION_STALE')
        }
      }
      assertCurrent()
      const result = getAppDestinationNavigationService(deps.app).open('main-window', {
        beforeEffect: assertCurrent
      })
      if (result.status === 'unavailable') {
        throw new Error('PLUGIN_SYSTEM_ACTION_MAIN_WINDOW_UNAVAILABLE')
      }
      assertCurrent()
    }
  })

  const browserDataService = createFixedPluginBrowserDataService({
    platform: process.platform,
    homeDirectory: app.getPath('home'),
    appDataDirectory:
      process.platform === 'win32'
        ? (process.env.LOCALAPPDATA ?? path.join(app.getPath('home'), 'AppData', 'Local'))
        : app.getPath('appData'),
    tempDirectory: path.join(app.getPath('temp'), 'talex-touch', 'plugin-browser-data'),
    query: createPluginBrowserDataSqliteQuery()
  })

  const browserOpenService = createFixedPluginBrowserOpenService({
    platform: process.platform,
    homeDirectory: app.getPath('home'),
    windowsDirectory:
      process.platform === 'win32'
        ? (process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows')
        : '/Windows',
    environment: process.env,
    ...(process.platform === 'darwin' || process.platform === 'win32'
      ? {
          discoverBrowsers: (signal: AbortSignal) =>
            discoverNativeBrowsers({ platform: process.platform, environment: process.env }).then(
              (candidates) => (signal.aborted ? Object.freeze([]) : candidates)
            )
        }
      : {}),
    inspect: async (candidatePath, kind, signal) => {
      if (signal.aborted) return null
      try {
        const before = await fse.lstat(candidatePath)
        if (before.isSymbolicLink()) return null
        if (kind === 'file' ? !before.isFile() : !before.isDirectory()) return null
        const canonicalPath = path.normalize(await fse.realpath(candidatePath))
        if (canonicalPath !== path.normalize(candidatePath)) return null
        const after = await fse.stat(canonicalPath)
        if (signal.aborted) return null
        if (kind === 'file' ? !after.isFile() : !after.isDirectory()) return null
        if (before.dev !== after.dev || before.ino !== after.ino) return null
        return {
          canonicalPath,
          kind,
          dev: String(after.dev),
          ino: String(after.ino)
        }
      } catch {
        return null
      }
    },
    spawn: (executable, args, options) =>
      createPluginBrowserOpenProcess(
        spawnSafe(executable, [...args], {
          cwd: options.cwd,
          detached: options.detached,
          env: { ...options.env },
          shell: options.shell,
          stdio: [...options.stdio],
          windowsHide: options.windowsHide
        })
      )
  })

  const windowManagerService = createFixedPluginWindowManagerService({
    platform: process.platform,
    windowsDirectory: process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows',
    spawn: (executable, args, options) =>
      createPluginWindowManagerProcess(
        spawnSafe(executable, [...args], {
          cwd: options.cwd,
          env: { ...options.env },
          shell: options.shell,
          stdio: [...options.stdio],
          windowsHide: options.windowsHide
        })
      )
  })

  const windowPresetExecutor = createFixedPluginWindowPresetExecutor({
    platform: process.platform,
    windowsDirectory: process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows',
    spawn: (executable, args, options) =>
      createPluginWindowPresetProcess(
        spawnSafe(executable, [...args], {
          cwd: options.cwd,
          env: { ...options.env },
          shell: options.shell,
          stdio: [...options.stdio],
          windowsHide: options.windowsHide
        })
      )
  })

  const workspaceScriptDialogs = createPluginWorkspaceScriptDialogs(deps.mainWindowId)
  const workspaceScriptHost = createFixedPluginWorkspaceScriptHost({
    platform: process.platform,
    environment: process.env,
    resolvePackageManager: resolvePluginWorkspacePackageManagerPath,
    selectWorkspace: workspaceScriptDialogs.selectWorkspace,
    confirmRun: workspaceScriptDialogs.confirmRun,
    spawn: (executable, args, options) =>
      createPluginWorkspaceScriptProcess(
        spawnSafe(executable, [...args], {
          cwd: options.cwd,
          detached: options.detached,
          env: { ...options.env },
          shell: options.shell,
          stdio: [...options.stdio],
          windowsHide: options.windowsHide,
          windowsVerbatimArguments: options.windowsVerbatimArguments
        })
      )
  })

  const hostsService = createFixedPluginHostsService({
    platform: process.platform,
    ...(process.platform === 'win32'
      ? { windowsDirectory: process.env.SystemRoot ?? process.env.WINDIR ?? 'C:\\Windows' }
      : {}),
    backupDirectory: deps.hostsBackupDirectory,
    confirmMutation: createPluginHostsDialogConfirm(deps.mainWindowId),
    replaceFile: createPluginHostsFileReplacer(deps.hostsBackupDirectory)
  })

  const openVscodePath = createPluginVscodeProjectOpener(authorizePluginCapability)
  const orcaService = createDefaultPluginOrcaService(process.platform)
  const aiSessionsService = createFixedPluginAiSessionsService({
    listMetadata: createPluginAiSessionsMetadataLister(app.getPath('home'))
  })

  const { filesystem: imageToolsFilesystem, nativeSaveDialog: imageToolsNativeSaveDialog } =
    createPluginImageToolsHostAdapters(deps.mainWindowId)
  const imageToolsRenderer = createWorkerPluginImageToolsRenderer()

  const touchPluginCapabilityFactories: Omit<TouchPluginRuntimeCapabilities, 'runtimeService'> = {
    snipasteProcess: (activation) =>
      createPluginSnipasteProcessCapability({
        activation,
        platform: process.platform,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        authorizeShell: (pluginName) => authorizePluginCapability(pluginName, 'system.shell'),
        watchShellPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'system.shell', onRevoke),
        discovery: snipasteDiscovery,
        executor: snipasteExecutor
      }),
    systemAction: (activation, allowedTiers) =>
      createPluginSystemActionCapabilities({
        activation,
        platform: process.platform,
        allowedTiers,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        authorizeShell: (pluginName) => authorizePluginCapability(pluginName, 'system.shell'),
        authorizeTier: (pluginName, tier) =>
          authorizePluginCapability(
            pluginName,
            tier === 'advanced' ? 'system.actions.advanced' : 'system.actions.basic'
          ),
        watchShellPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'system.shell', onRevoke),
        executor: systemActionExecutor,
        confirmation: systemActionConfirmation,
        window: systemActionWindow
      }),
    browserOpen: (activation) =>
      createPluginBrowserOpenCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration,
        authorizeShell: (pluginName) => authorizePluginCapability(pluginName, 'system.shell'),
        authorizeNetwork: (pluginName) => authorizePluginCapability(pluginName, 'network.internet'),
        watchShellPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'system.shell', onRevoke),
        watchNetworkPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'network.internet', onRevoke),
        service: browserOpenService
      }),
    browserData: (activation) =>
      createPluginBrowserDataCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        resolveEnabledSources: (pluginName) => {
          const plugin = deps.getPluginManager()?.getPluginByName(pluginName)
          if (!(plugin instanceof TouchPlugin)) return Object.freeze([])
          const providers: readonly [PluginBrowserDataSourceId, string][] = [
            ['bookmarks', 'touch-browser-data.browser-bookmarks'],
            ['history', 'touch-browser-data.browser-history']
          ]
          return Object.freeze(
            providers
              .filter(([, providerId]) => plugin.isSearchProviderEnabledForHost(providerId))
              .map(([source]) => source)
          )
        },
        authorizeRead: (pluginName) => authorizePluginCapability(pluginName, 'fs.read'),
        authorizeIndex: (pluginName) => authorizePluginCapability(pluginName, 'fs.index'),
        watchReadPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'fs.read', onRevoke),
        watchIndexPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'fs.index', onRevoke),
        service: browserDataService
      }),
    intelligence: (activation) =>
      createPluginIntelligenceCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        service: intelligenceHostService
      }),
    intelligenceContext: (activation) => {
      const invokeCapabilities = createPluginIntelligenceContextCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        service: intelligenceContextHostService
      })
      const streamCapabilities = createPluginIntelligenceContextStreamCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        service: intelligenceContextStreamHostService
      })
      return Object.freeze({
        definitions: Object.freeze([
          ...invokeCapabilities.definitions,
          ...streamCapabilities.definitions
        ])
      })
    },
    windowManager: (activation) =>
      createPluginWindowManagerCapabilities({
        activation,
        platform: process.platform,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        authorizeShell: (pluginName) => authorizePluginCapability(pluginName, 'system.shell'),
        watchShellPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'system.shell', onRevoke),
        service: windowManagerService
      }),
    windowPreset: (activation) =>
      createPluginWindowPresetCapabilities({
        activation,
        platform: process.platform,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        authorizeShell: (pluginName) => authorizePluginCapability(pluginName, 'system.shell'),
        watchShellPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'system.shell', onRevoke),
        executor: windowPresetExecutor
      }),
    workspaceScript: (activation) =>
      createPluginWorkspaceScriptCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        authorizeRead: (pluginName) => authorizePluginCapability(pluginName, 'fs.read'),
        authorizeShell: (pluginName) => authorizePluginCapability(pluginName, 'system.shell'),
        watchReadPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'fs.read', onRevoke),
        watchShellPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'system.shell', onRevoke),
        host: workspaceScriptHost
      }),
    hosts: (activation) =>
      createPluginHostsCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        authorizeRead: (pluginName) => authorizePluginCapability(pluginName, 'fs.read'),
        authorizeWrite: (pluginName) => authorizePluginCapability(pluginName, 'fs.write'),
        authorizeShell: (pluginName) => authorizePluginCapability(pluginName, 'system.shell'),
        watchReadPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'fs.read', onRevoke),
        watchWritePermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'fs.write', onRevoke),
        watchShellPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'system.shell', onRevoke),
        service: hostsService
      }),
    vscodeProjects: (activation) => {
      const service = createFixedPluginVscodeProjectsService({
        platform: process.platform,
        homeDirectory: app.getPath('home'),
        appDataDirectory: process.platform === 'win32' ? app.getPath('appData') : undefined,
        environment: process.env,
        openPath: openVscodePath
      })
      return createPluginVscodeProjectsCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        authorizeRead: (pluginName) => authorizePluginCapability(pluginName, 'fs.read'),
        authorizeIndex: (pluginName) => authorizePluginCapability(pluginName, 'fs.index'),
        authorizeShell: (pluginName) => authorizePluginCapability(pluginName, 'system.shell'),
        watchReadPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'fs.read', onRevoke),
        watchIndexPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'fs.index', onRevoke),
        watchShellPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'system.shell', onRevoke),
        service
      })
    },
    orca: (activation) =>
      createPluginOrcaCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        authorizeApplications: (pluginName) =>
          authorizePluginCapability(pluginName, 'system.applications'),
        watchApplicationsPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'system.applications', onRevoke),
        service: orcaService
      }),
    aiSessions: (activation) =>
      createPluginAiSessionsCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        authorizeIntelligence: (pluginName) =>
          authorizePluginCapability(pluginName, 'intelligence.basic'),
        authorizeRead: (pluginName) => authorizePluginCapability(pluginName, 'fs.read'),
        watchIntelligencePermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'intelligence.basic', onRevoke),
        watchReadPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'fs.read', onRevoke),
        service: aiSessionsService
      }),
    imageTools: (activation) =>
      createPluginImageToolsCapabilities({
        activation,
        resolveCurrentActivation,
        resolveHostGeneration: resolveOwnerHostGeneration,
        authorizeRead: (pluginName) => authorizePluginCapability(pluginName, 'fs.read'),
        authorizeWrite: (pluginName) => authorizePluginCapability(pluginName, 'fs.write'),
        watchReadPermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'fs.read', onRevoke),
        watchWritePermissionRevoked: (pluginName, onRevoke) =>
          watchPluginPermissionRevoked(pluginName, 'fs.write', onRevoke),
        filesystem: imageToolsFilesystem,
        nativeSaveDialog: imageToolsNativeSaveDialog,
        imageRenderer: imageToolsRenderer
      })
  }

  const runtimeCapabilityDefinitions = Object.freeze([
    ...pluginBusinessCapabilities.definitions,
    ...requestReplyCapabilities.definitions,
    ...voiceCapabilities.definitions,
    ...recommendationCapabilities.definitions,
    ...languageCapabilities.definitions
  ])

  return {
    pluginBusinessCapabilities,
    runtimeCapabilityDefinitions,
    touchPluginCapabilityFactories,
    authorizePluginCapability,
    watchPluginPermissionRevoked,
    hostsService,
    orcaService,
    aiSessionsService
  }
}
