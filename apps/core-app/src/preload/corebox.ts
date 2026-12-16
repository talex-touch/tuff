import type { LoadingEvent, StartupContext } from '@talex-touch/utils/preload'
import type { StartupInfo } from '../shared/types/startup-info'
import { getBooleanEnv, hasWindow, resolveRuntimePlatform } from '@talex-touch/utils/env'
import {
  parseWindowArgs,
  parseWindowLocale,
  resolveRendererWindowMode
} from '@talex-touch/utils/renderer/window-role'
import { installTransportPortHandoff } from '@talex-touch/utils/transport/port-handoff'
import {
  APP_STARTUP_EVENT,
  UNIFIED_RPC_INVOKE_CHANNEL
} from '@talex-touch/utils/transport/sdk/constants'
import { contextBridge, ipcRenderer } from 'electron'
import { RAW_MAIN_PROCESS_CHANNEL, RAW_PLUGIN_PROCESS_CHANNEL } from '../shared/ipc/raw-channel'

/**
 * Ultra-lean preload for the dedicated CoreBox / DivisionBox / MetaOverlay surfaces.
 *
 * Deliberately excludes splash overlay DOM/CSS/SVG, Sentry preload hooks, Vue runtime,
 * and eager WebGL capability probes so CoreBox boots with minimal script parse cost
 * while preserving the exact narrow contextBridge security boundary of `index.ts`.
 */
interface CoreBoxPreloadAPI {
  sendPreloadEvent: (event: LoadingEvent) => void
  getStartupContext: () => Promise<StartupContext | null>
  getStartupContextSnapshot: () => StartupContext | null
  getVisibleEvidenceConfig: () => {
    authLoginTimeoutMs?: number
  }
  getProcessInfo: () => {
    arch: string
    platform: string
    versions: Partial<NodeJS.ProcessVersions>
  }
  captureIpcStacks?: boolean
}

const disposeTransportPortHandoff = installTransportPortHandoff(ipcRenderer, window)
window.addEventListener('pagehide', disposeTransportPortHandoff, { once: true })

function resolveStartupContext(startupInfo: StartupInfo | null): StartupContext {
  const role = parseWindowArgs(process.argv)
  const hash = hasWindow() ? window.location.hash : ''
  const metaOverlay =
    hash === '#/meta-overlay' || hash === '#meta-overlay' || role.metaOverlay === true
  const resolvedRole = { ...role, metaOverlay }
  return {
    startupInfo,
    metaOverlay,
    role: resolvedRole,
    windowMode: resolveRendererWindowMode(resolvedRole),
    locale: parseWindowLocale(process.argv)
  }
}

let startupContextSnapshot: StartupContext | null = hasWindow() ? resolveStartupContext(null) : null
let startupContextPromise: Promise<StartupContext | null> | null = null

async function requestStartupInfoLazy(): Promise<StartupInfo | null> {
  try {
    const response = await ipcRenderer.invoke(UNIFIED_RPC_INVOKE_CHANNEL, {
      event: APP_STARTUP_EVENT,
      payload: { rendererStartTime: performance.timeOrigin }
    })
    if (response) {
      const startupInfo = response as StartupInfo
      if (typeof startupInfo.appUpdate === 'undefined') {
        startupInfo.appUpdate = false
      }
      return startupInfo
    }
  } catch {
    // CoreBox does not depend on MainWindow startup metadata to render or search.
  }
  return null
}

const api: CoreBoxPreloadAPI = {
  sendPreloadEvent(_event: LoadingEvent) {
    // CoreBox has no preload splash overlay.
  },
  async getStartupContext() {
    if (!startupContextPromise) {
      startupContextPromise = requestStartupInfoLazy().then((startupInfo) => {
        const context = resolveStartupContext(startupInfo)
        startupContextSnapshot = context
        return context
      })
    }
    return await startupContextPromise
  },
  getStartupContextSnapshot() {
    return startupContextSnapshot
  },
  getVisibleEvidenceConfig() {
    return {}
  },
  getProcessInfo() {
    return {
      arch: process.arch,
      platform: process.platform,
      versions: { ...process.versions }
    }
  },
  ...(getBooleanEnv('TUFF_IPC_CAPTURE_STACKS') ? { captureIpcStacks: true } : {})
} satisfies CoreBoxPreloadAPI

const BRIDGED_IPC_CHANNELS = new Set<string>([RAW_MAIN_PROCESS_CHANNEL, RAW_PLUGIN_PROCESS_CHANNEL])

function assertBridgedChannel(channel: string): void {
  if (!BRIDGED_IPC_CHANNELS.has(channel)) {
    throw new Error(`Channel "${channel}" is not exposed to the renderer.`)
  }
}

const bridgedListeners = new WeakMap<
  (...args: unknown[]) => void,
  Map<string, Set<(...args: unknown[]) => void>>
>()

const bridgedElectronAPI = {
  ipcRenderer: {
    send(channel: string, ...args: unknown[]): void {
      assertBridgedChannel(channel)
      ipcRenderer.send(channel, ...args)
    },
    on(channel: string, listener: (event: unknown, ...args: unknown[]) => void): () => void {
      assertBridgedChannel(channel)
      const wrapped = (_event: unknown, ...args: unknown[]): void => listener(undefined, ...args)
      let channelMap = bridgedListeners.get(listener)
      if (!channelMap) {
        channelMap = new Map()
        bridgedListeners.set(listener, channelMap)
      }
      let wrappers = channelMap.get(channel)
      if (!wrappers) {
        wrappers = new Set()
        channelMap.set(channel, wrappers)
      }
      wrappers.add(wrapped)
      ipcRenderer.on(channel, wrapped as never)
      return () => {
        ipcRenderer.removeListener(channel, wrapped as never)
        const currentChannelMap = bridgedListeners.get(listener)
        const currentWrappers = currentChannelMap?.get(channel)
        if (currentWrappers) {
          currentWrappers.delete(wrapped)
          if (currentWrappers.size === 0) {
            currentChannelMap?.delete(channel)
          }
          if (currentChannelMap && currentChannelMap.size === 0) {
            bridgedListeners.delete(listener)
          }
        }
      }
    },
    removeListener(channel: string, listener: (...args: unknown[]) => void): void {
      assertBridgedChannel(channel)
      const channelMap = bridgedListeners.get(listener)
      const wrappers = channelMap?.get(channel)
      if (wrappers && wrappers.size > 0) {
        for (const wrapped of wrappers) {
          ipcRenderer.removeListener(channel, wrapped as never)
        }
        channelMap?.delete(channel)
        if (channelMap && channelMap.size === 0) {
          bridgedListeners.delete(listener)
        }
        return
      }
      ipcRenderer.removeListener(channel, listener as never)
    }
  },
  process: {
    versions: { ...process.versions },
    platform: process.platform
  }
}

if (process.contextIsolated) {
  try {
    contextBridge.exposeInMainWorld('electron', bridgedElectronAPI)
    contextBridge.exposeInMainWorld('api', api)
  } catch (error) {
    console.error(error)
  }
} else {
  // @ts-ignore (define in dts)
  window.electron = bridgedElectronAPI
  // @ts-ignore (define in dts)
  window.api = api
}

function applyCoreBoxBodyClasses(): void {
  if (!document.body) return
  const context = startupContextSnapshot ?? resolveStartupContext(null)
  if (context.role.touchType === 'core-box' || !context.role.touchType) {
    document.body.classList.add('core-box')
  }
  if (context.metaOverlay) {
    document.body.classList.add('meta-overlay')
  }
  const platform = resolveRuntimePlatform({
    electronPlatform: process.platform,
    navigatorPlatform: typeof navigator !== 'undefined' ? navigator.platform : null,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null
  })
  document.body.classList.add(platform)
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'complete' || document.readyState === 'interactive') {
    applyCoreBoxBodyClasses()
  } else {
    document.addEventListener('DOMContentLoaded', applyCoreBoxBodyClasses, { once: true })
  }
}
