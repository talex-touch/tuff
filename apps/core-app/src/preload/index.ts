import type { AppLocale } from '@talex-touch/utils/i18n/locale'
import type { LoadingEvent, LoadingMode, StartupContext } from '@talex-touch/utils/preload'
import type { StartupInfo } from '../shared/types/startup-info'
/**
 * Installs the IPC bridge `@sentry/electron/renderer` looks for on `window.__SENTRY_IPC__` (#1718).
 *
 * Imported for the side effect, which is the whole module. Without it the renderer SDK takes a
 * documented fallback -- `fetch('sentry-ipc://envelope/…')` per envelope, plus a
 * `window.__SENTRY_RENDERER_ID__` global -- and announces the switch through a `debug.log` nobody
 * reads. The fallback works here (`preInitBeforeReady()` runs at `main/index.ts:252`, ahead of
 * `app.whenReady()` at 257, so the SDK's `registerSchemesAsPrivileged` lands in time), so this is
 * not a rescue. It is picking the intended path deliberately instead of arriving at the other one
 * by omission.
 *
 * `preload-sentry-bridge.test.ts` asserts this import, because losing it is silent: the SDK falls
 * back rather than failing, and the call site cannot tell the difference.
 */
import '@sentry/electron/preload'
import { getBooleanEnv, hasWindow, resolveRuntimePlatform } from '@talex-touch/utils/env'
import { DEFAULT_APP_LOCALE } from '@talex-touch/utils/i18n/locale'
import { PRELOAD_LOADING_CHANNEL } from '@talex-touch/utils/preload'
import { isCoreBox, isMainWindow } from '@talex-touch/utils/renderer/hooks/arg-mapper'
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
import appLogoSvgRaw from '../../public/logo.svg?raw'
import { contextBridge, ipcRenderer } from 'electron'
import { RAW_MAIN_PROCESS_CHANNEL, RAW_PLUGIN_PROCESS_CHANNEL } from '../shared/ipc/raw-channel'
import { resolvePreloadTargetOrigin } from './preload-target-origin'
import { isTrustedPreloadMessage } from './trusted-preload-message'

interface StartupHandshakePayload {
  rendererStartTime: number
}

interface CoreAppPreloadAPI {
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
// `pagehide`, not `beforeunload`: a page can cancel the unload - a form with unsaved changes asks
// first - and must keep receiving ports when it stays.
window.addEventListener('pagehide', disposeTransportPortHandoff, { once: true })

/**
 * Request startup information from the main process before the renderer runs.
 */
async function requestStartupInfo(): Promise<StartupInfo | null> {
  try {
    const payload = {
      rendererStartTime: performance.timeOrigin
    } satisfies StartupHandshakePayload
    const response = await ipcRenderer.invoke(UNIFIED_RPC_INVOKE_CHANNEL, {
      event: APP_STARTUP_EVENT,
      payload
    })

    if (response) {
      const startupInfo = response as StartupInfo
      if (typeof startupInfo.appUpdate === 'undefined') {
        startupInfo.appUpdate = false
      }
      return startupInfo
    }
  } catch (error) {
    console.warn('[preload] Failed to request startup info', error)
  }

  return null
}

function resolvePreloadStartupContext(startupInfo: StartupInfo | null): StartupContext {
  const role = parseWindowArgs(process.argv)
  const isMetaOverlayByHash =
    window.location.hash === '#/meta-overlay' || window.location.hash === '#meta-overlay'
  const isMetaOverlayByArgs = role.metaOverlay === true
  const metaOverlay = isMetaOverlayByHash || isMetaOverlayByArgs

  return {
    startupInfo,
    metaOverlay,
    // The composed `metaOverlay` above also folds in the hash check, so it is the authoritative
    // one; carrying the raw argv value alongside it would give the renderer two answers to the
    // same question. Callers read `metaOverlay` from the role, so it gets the composed value.
    role: { ...role, metaOverlay },
    windowMode: resolveRendererWindowMode({
      ...role,
      metaOverlay
    }),
    locale: parseWindowLocale(process.argv)
  }
}

const appLogoSrc = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(appLogoSvgRaw)}`
// const appIcon = resolveAssetSource(appIconAsset)
let startupContextSnapshot = hasWindow() ? resolvePreloadStartupContext(null) : null
const startupContextPromise = requestStartupInfo().then((startupInfo) => {
  const context = resolvePreloadStartupContext(startupInfo)
  startupContextSnapshot = context
  return context
})

const isDebugMode = Boolean(process.env.DEBUG) || location.search.includes('debug-preload')

/**
 * What the overlay says until the renderer takes over. The renderer's catalogs are ~370 KB each and
 * this script runs in every window, so these two lines live here instead; keep them in step with
 * the `startup.overlay` captions there.
 */
const PRELOAD_CAPTIONS: Record<AppLocale, { initial: string; domReady: string }> = {
  'zh-CN': { initial: '正在启动 Tuff…', domReady: '正在初始化渲染模块…' },
  'en-US': { initial: 'Initializing Tuff...', domReady: 'Renderer initializing modules...' }
}
const preloadCaptions = PRELOAD_CAPTIONS[parseWindowLocale(process.argv) ?? DEFAULT_APP_LOCALE]

function parsePositiveIntegerEnv(name: string): number | undefined {
  const raw = process.env[name]?.trim()
  if (!raw) return undefined
  const value = Number(raw)
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined
}

function isVisibleAuthEvidenceEnabled(): boolean {
  return getBooleanEnv('TUFF_VISIBLE_EVIDENCE_AUTH') && getBooleanEnv('TUFF_STARTUP_BENCHMARK_ONCE')
}

const api: CoreAppPreloadAPI = {
  /**
   * Update loading overlay from renderer when needed.
   */
  sendPreloadEvent(event: LoadingEvent) {
    const targetOrigin = resolvePreloadTargetOrigin(window.location)
    if (!targetOrigin) {
      console.warn('[preload] Skipped a loading event: the page origin could not be determined')
      return
    }
    window.postMessage({ channel: PRELOAD_LOADING_CHANNEL, data: event }, targetOrigin)
  },
  async getStartupContext() {
    return await startupContextPromise
  },
  getStartupContextSnapshot() {
    return startupContextSnapshot
  },
  getVisibleEvidenceConfig() {
    if (!isVisibleAuthEvidenceEnabled()) {
      return {}
    }
    return {
      authLoginTimeoutMs: parsePositiveIntegerEnv('TUFF_VISIBLE_EVIDENCE_AUTH_LOGIN_TIMEOUT_MS')
    }
  },
  getProcessInfo() {
    return {
      arch: process.arch,
      platform: process.platform,
      versions: { ...process.versions }
    }
  },
  ...(getBooleanEnv('TUFF_IPC_CAPTURE_STACKS') ? { captureIpcStacks: true } : {})
} satisfies CoreAppPreloadAPI

/**
 * The only IPC channels the renderer world is allowed to touch.
 *
 * Both are the raw transport envelopes; everything the app does travels inside them and is
 * routed by the channel system, which is where authorisation belongs.
 */
const BRIDGED_IPC_CHANNELS = new Set<string>([RAW_MAIN_PROCESS_CHANNEL, RAW_PLUGIN_PROCESS_CHANNEL])

function assertBridgedChannel(channel: string): void {
  if (!BRIDGED_IPC_CHANNELS.has(channel))
    throw new Error(`Channel "${channel}" is not exposed to the renderer.`)
}

/**
 * A narrow replacement for @electron-toolkit/preload's electronAPI.
 *
 * That helper bridges send/on/once/invoke/sendSync/removeAllListeners for *any* channel name,
 * so contextIsolation stayed on while the thing behind it was the whole IPC primitive — any
 * script in the renderer world could address any handler by name, and preload had nowhere to
 * enforce an allowlist (#693).
 *
 * Only `send` and `on` are here because only those are used: channel-core.ts is the single
 * consumer, and it talks to one channel. `invoke` and `sendSync` are deliberately absent
 * rather than allowlisted — nothing calls them, and adding them back should be a decision
 * rather than an inheritance.
 *
 * The shape matches the toolkit's, including `on` returning its own remover, so the renderer
 * needs no change.
 */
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

function domReady(condition: DocumentReadyState[] = ['complete', 'interactive']): Promise<boolean> {
  return new Promise((resolve) => {
    if (condition.includes(document.readyState)) {
      resolve(true)
    } else {
      document.addEventListener('readystatechange', () => {
        if (condition.includes(document.readyState)) {
          resolve(true)
        }
      })
    }
  })
}

const safeDOM = {
  append(parent: HTMLElement, child: HTMLElement) {
    if (!Array.from(parent.children).find((e) => e === child)) {
      parent.appendChild(child)
    }
  },
  remove(parent: HTMLElement, child: HTMLElement) {
    if (Array.from(parent.children).find((e) => e === child)) {
      parent.removeChild(child)
    }
  }
}

interface LoadingOptions {
  mode: LoadingMode
}

interface DebugInfo {
  message: string
  timestamp: number
}

const FINALIZE_PROGRESS_VALUE = 1
const FINALIZE_PROGRESS_HOLD_MS = 360
const FADE_OUT_DURATION_MS = 420

type CleanupHandle = () => void

function useLoading(options: LoadingOptions) {
  const className = `AppLoading`

  const styleContent = `
.${className} {
  position: fixed;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: clamp(28px, 5vw, 44px);
  width: 100vw;
  height: 100vh;
  --app-loading-background: radial-gradient(circle at top, #2c2c34 0%, #18181c 55%, #101014 100%);
  --app-loading-foreground: #f5f5f5;
  background: var(--app-loading-background);
  color: var(--app-loading-foreground);
  z-index: 2147483000;
  font-family: 'Inter', 'SF Pro Display', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
  transition: opacity 0.42s ease, visibility 0.42s ease;
}
.${className}[data-status='active'],
.${className}[data-status='ready'],
.${className}[data-status='completing'] {
  opacity: 1;
  visibility: visible;
  pointer-events: auto;
}
.${className}[data-status='hidden'] {
  opacity: 0;
  visibility: hidden;
  pointer-events: none;
}
.${className}[data-theme='light'] {
  --app-loading-background: radial-gradient(circle at top, #f5f7ff 0%, #e2e5f2 55%, #d5d8e3 100%);
  --app-loading-foreground: #13151a;
}
.${className}__brand {
  position: relative;
  display: grid;
  place-items: center;
  width: clamp(168px, 23vw, 220px);
  height: clamp(168px, 23vw, 220px);
}
.${className}__brand-logo {
  display: grid;
  place-items: center;
  width: 100%;
  height: 100%;
  filter: drop-shadow(0 0 30px rgba(117, 245, 255, 0.22));
  animation: ${className}__brand-logo__animation 2.8s infinite cubic-bezier(0.22, 1, 0.36, 1);
}
.${className}__brand-logo > img {
  display: block;
  width: 100%;
  height: 100%;
}
.${className}__progress {
  width: min(320px, 80vw);
  height: 4px;
  border-radius: 999px;
  position: relative;
  overflow: hidden;
  background: rgba(255, 255, 255, 0.18);
}
.${className}__progress::before {
  content: '';
  position: absolute;
  inset: 0;
  transform-origin: left center;
  background: rgba(255, 255, 255, 0.72);
  transition: transform 0.6s cubic-bezier(0.22, 1, 0.36, 1);
  transform: scaleX(var(--app-loading-progress, 0.08));
}
.${className}[data-theme='light'] .${className}__progress {
  background: rgba(19, 21, 26, 0.2);
}
.${className}[data-theme='light'] .${className}__progress::before {
  background: rgba(19, 21, 26, 0.48);
}
.${className}__bar {
  width: min(320px, 80vw);
  height: 4px;
  border-radius: 999px;
  overflow: hidden;
  position: relative;
  background: rgba(255, 255, 255, 0.18);
}
.${className}[data-theme='light'] .${className}__bar {
  background: rgba(19, 21, 26, 0.2);
}
.${className}__bar::before {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: inherit;
  background: linear-gradient(90deg, rgba(255,255,255,0) 0%, rgba(255,255,255,0.5) 50%, rgba(255,255,255,0) 100%);
  transform: translateX(-100%);
  animation: ${className}__bar__animation 1.2s infinite;
}
.${className}[data-theme='light'] .${className}__bar::before {
  background: linear-gradient(90deg, rgba(19,21,26,0) 0%, rgba(19,21,26,0.22) 50%, rgba(19,21,26,0) 100%);
}
.${className}__debug {
  width: min(360px, 86vw);
  max-height: 160px;
  padding: 16px 18px;
  background: rgba(24, 28, 32, 0.82);
  border: 1px solid rgba(140, 102, 255, 0.25);
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.45);
  border-radius: 14px;
  backdrop-filter: blur(18px);
  font-size: 12px;
  line-height: 1.45;
  display: flex;
  flex-direction: column;
  gap: 8px;
  overflow: hidden;
}
.${className}__debug-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  color: rgba(255, 255, 255, 0.64);
  font-size: 11px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
}
.${className}__debug-body {
  color: rgba(255, 255, 255, 0.82);
  overflow: auto;
  scrollbar-width: thin;
  scrollbar-color: rgba(117, 245, 255, 0.35) rgba(255, 255, 255, 0.1);
}
.${className}__debug-body::-webkit-scrollbar {
  width: 6px;
}
.${className}__debug-body::-webkit-scrollbar-thumb {
  background: rgba(117, 245, 255, 0.35);
  border-radius: 999px;
}
.${className}__message {
  font-size: 13px;
  color: rgba(255, 255, 255, 0.76);
  letter-spacing: 0.02em;
}
.${className}[data-theme='light'] .${className}__message {
  color: rgba(19, 21, 26, 0.72);
}

@keyframes ${className}__brand-logo__animation {
  0%, 100% {
    filter: hue-rotate(0deg) drop-shadow(0 0 24px rgba(117, 245, 255, 0.25));
    transform: scale(1);
  }
  50% {
    filter: hue-rotate(-25deg) drop-shadow(0 0 36px rgba(92, 141, 255, 0.35));
    transform: scale(1.06) rotate(3deg);
  }
}

@keyframes ${className}__bar__animation {
  0% {
    transform: translateX(-100%);
  }
  50% {
    transform: translateX(0%);
  }
  100% {
    transform: translateX(100%);
  }
}
    `

  const oStyle = document.createElement('style')
  oStyle.id = `${className}__styles`
  oStyle.textContent = styleContent

  const container = document.createElement('div')
  container.className = className

  const brand = document.createElement('div')
  brand.className = `${className}__brand`
  brand.setAttribute('aria-hidden', 'true')

  const brandLogo = document.createElement('div')
  brandLogo.className = `${className}__brand-logo`
  brandLogo.setAttribute('aria-hidden', 'true')

  const brandLogoImage = document.createElement('img')
  brandLogoImage.src = appLogoSrc
  brandLogoImage.alt = ''
  brandLogoImage.draggable = false
  brandLogo.appendChild(brandLogoImage)
  brand.appendChild(brandLogo)

  const progressBar = document.createElement('div')
  progressBar.className = `${className}__progress`
  progressBar.setAttribute('role', 'progressbar')

  const messageEl = document.createElement('div')
  messageEl.className = `${className}__message`
  messageEl.textContent = preloadCaptions.initial

  container.append(brand, progressBar, messageEl)

  let currentMode: LoadingMode = options.mode

  let progressValue = 0.06
  let rafId: number | null = null
  let progressLoop = true
  let debugList: DebugInfo[] = []
  let removalRequested = false
  let rendererFinished = false
  let windowLoaded = document.readyState === 'complete'
  let isRemoving = false
  let removalCompleted = false
  let finalizeTimer: number | null = null
  let fadeTimer: number | null = null
  let transitionCleanup: CleanupHandle | null = null
  let removeColorSchemeListener: CleanupHandle | null = null

  const updateProgress = (value: number, force = false) => {
    const upperBound = force ? 1 : 0.97
    progressValue = Math.max(0.05, Math.min(value, upperBound))
    progressBar?.style.setProperty('--app-loading-progress', progressValue.toFixed(3))
  }

  const simulateProgress = () => {
    if (!progressLoop) return
    const delta = Math.random() * 0.035 + 0.01
    updateProgress(progressValue + delta)
    rafId = window.setTimeout(simulateProgress, 700 + Math.random() * 900)
  }

  const startSimulation = () => {
    stopSimulation()
    progressLoop = true
    simulateProgress()
  }

  const stopSimulation = () => {
    progressLoop = false
    if (rafId) {
      window.clearTimeout(rafId)
      rafId = null
    }
  }

  const clearFinalizeTimer = () => {
    if (finalizeTimer) {
      window.clearTimeout(finalizeTimer)
      finalizeTimer = null
    }
  }

  const clearFadeTimer = () => {
    if (fadeTimer) {
      window.clearTimeout(fadeTimer)
      fadeTimer = null
    }
  }

  const clearTransitionCleanup = () => {
    if (transitionCleanup) {
      transitionCleanup()
      transitionCleanup = null
    }
  }

  const clearColorSchemeListener = () => {
    if (removeColorSchemeListener) {
      removeColorSchemeListener()
      removeColorSchemeListener = null
    }
  }

  const setupColorSchemeWatcher = () => {
    clearColorSchemeListener()
    if (!hasWindow() || !window.matchMedia) {
      container.dataset.theme = 'dark'
      return
    }
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = (matches: boolean) => {
      container.dataset.theme = matches ? 'dark' : 'light'
    }
    applyTheme(query.matches)
    const handleChange = (event: MediaQueryListEvent) => {
      applyTheme(event.matches)
    }
    query.addEventListener('change', handleChange)
    removeColorSchemeListener = () => query.removeEventListener('change', handleChange)
  }

  const cleanupOverlay = () => {
    if (removalCompleted) return
    removalCompleted = true
    clearFinalizeTimer()
    clearFadeTimer()
    clearTransitionCleanup()
    clearColorSchemeListener()
    window.removeEventListener('message', messageListener)
    safeDOM.remove(document.head, oStyle)
    safeDOM.remove(document.body, container)
  }

  const scheduleFadeOut = () => {
    clearTransitionCleanup()
    container.dataset.status = 'hidden'

    const handleTransitionEnd = (event: TransitionEvent) => {
      if (event.target !== container || event.propertyName !== 'opacity') return
      container.removeEventListener('transitionend', handleTransitionEnd)
      transitionCleanup = null
      cleanupOverlay()
    }

    transitionCleanup = () => container.removeEventListener('transitionend', handleTransitionEnd)
    container.addEventListener('transitionend', handleTransitionEnd)

    clearFadeTimer()
    fadeTimer = window.setTimeout(() => {
      cleanupOverlay()
    }, FADE_OUT_DURATION_MS + 80)
  }

  const startRemovalSequence = () => {
    if (isRemoving || removalCompleted) return

    isRemoving = true
    container.dataset.status = 'completing'
    stopSimulation()
    window.removeEventListener('message', messageListener)
    updateProgress(FINALIZE_PROGRESS_VALUE, true)

    clearFinalizeTimer()
    finalizeTimer = window.setTimeout(() => {
      scheduleFadeOut()
    }, FINALIZE_PROGRESS_HOLD_MS)
  }

  const attemptFinalize = () => {
    if (isRemoving || removalCompleted) return
    if (!removalRequested || !windowLoaded || !rendererFinished) return
    startRemovalSequence()
  }

  const ensureDebugPanel = () => {
    const existing = container.querySelector(`.${className}__debug`)
    if (existing) return existing

    const wrapper = document.createElement('div')
    wrapper.className = `${className}__debug`

    const header = document.createElement('div')
    header.className = `${className}__debug-header`

    const title = document.createElement('span')
    title.textContent = 'Debug Startup Logs'

    const createdAt = document.createElement('span')
    createdAt.textContent = new Date().toLocaleTimeString()

    const body = document.createElement('div')
    body.className = `${className}__debug-body`
    body.setAttribute('aria-live', 'polite')

    header.append(title, createdAt)
    wrapper.append(header, body)

    container.appendChild(wrapper)
    return wrapper
  }

  const renderDebugMessages = () => {
    const debugWrapper = ensureDebugPanel()
    const body = debugWrapper.querySelector(`.${className}__debug-body`)
    if (!body) return

    body.replaceChildren()
    for (const item of debugList.slice(-12)) {
      const row = document.createElement('div')
      row.textContent = `[${new Date(item.timestamp).toLocaleTimeString()}] ${item.message}`
      body.appendChild(row)
    }
    body.scrollTop = body.scrollHeight
  }

  const handleEvent = (event: LoadingEvent) => {
    switch (event.type) {
      case 'mode':
        currentMode = event.mode
        container.dataset.mode = event.mode
        if (event.mode === 'progress') {
          progressBar.className = `${className}__progress`
        } else {
          progressBar.className = `${className}__bar`
        }
        if (event.mode === 'debug') {
          ensureDebugPanel()
        }
        break
      case 'message':
        messageEl.textContent = event.message
        if (currentMode === 'debug') {
          handleDebugMessage(event.message)
        }
        break
      case 'progress':
        if (typeof event.delta === 'number') {
          updateProgress(progressValue + event.delta)
        } else if (event.reset) {
          updateProgress(0.05)
        }
        break
      case 'state':
        if (event.state === 'start') {
          startSimulation()
          container.dataset.status = 'active'
        }
        if (event.state === 'finish') {
          rendererFinished = true
          container.dataset.status = 'ready'
          stopSimulation()
          updateProgress(FINALIZE_PROGRESS_VALUE, true)
          attemptFinalize()
        }
        break
    }
  }

  const handleDebugMessage = (message: string) => {
    debugList = [...debugList, { message, timestamp: Date.now() }]
    renderDebugMessages()
  }

  const messageListener = (ev: MessageEvent) => {
    if (!isTrustedPreloadMessage(ev, window)) return
    if (ev.data?.channel !== PRELOAD_LOADING_CHANNEL) return
    const payload = ev.data.data as LoadingEvent | undefined
    if (!payload) return

    handleEvent(payload)
  }

  return {
    appendLoading() {
      setupColorSchemeWatcher()
      safeDOM.append(document.head, oStyle)
      safeDOM.append(document.body, container)
      container.dataset.mode = options.mode
      container.dataset.status = 'active'
      currentMode = options.mode

      if (options.mode === 'debug') {
        ensureDebugPanel()
      }

      if (!isRemoving && !removalCompleted) {
        startSimulation()
        window.addEventListener('message', messageListener)
      }

      if (windowLoaded && removalRequested && rendererFinished) {
        attemptFinalize()
      }
    },
    removeLoading() {
      if (removalCompleted) return
      removalRequested = true

      if (!rendererFinished) {
        rendererFinished = true
        stopSimulation()
        updateProgress(FINALIZE_PROGRESS_VALUE, true)
      }

      attemptFinalize()
    },
    showDebugMessage(message: string) {
      handleDebugMessage(message)
    },
    setMode(mode: LoadingMode) {
      currentMode = mode
      container.dataset.mode = mode
      if (mode === 'debug') {
        ensureDebugPanel()
      }
    },
    handleEvent,
    updateMessage(message: string) {
      messageEl.textContent = message
    },
    markWindowLoaded() {
      windowLoaded = true
      if (!removalRequested) {
        removalRequested = true
      }
      if (!rendererFinished) {
        rendererFinished = true
      }
      if (!isRemoving && !removalCompleted) {
        container.dataset.status = 'ready'
        updateProgress(FINALIZE_PROGRESS_VALUE, true)
      }
      attemptFinalize()
    }
  }
}

const detectedMode: LoadingMode = isDebugMode ? 'debug' : 'progress'
const shouldShowLoadingOverlay = hasWindow() && isMainWindow()
const loadingController = shouldShowLoadingOverlay ? useLoading({ mode: detectedMode }) : null

domReady().then(() => {
  const platform = resolveRuntimePlatform({
    electronPlatform: process.platform,
    navigatorPlatform: typeof navigator !== 'undefined' ? navigator.platform : null,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : null
  })
  const startupContext = startupContextSnapshot ?? resolvePreloadStartupContext(null)

  if (loadingController) {
    loadingController.appendLoading()
  } else if (isCoreBox()) {
    document.body.classList.add('core-box')
  }

  if (startupContext.metaOverlay) {
    document.body.classList.add('meta-overlay')
  }

  document.body.classList.add(platform)
})

if (loadingController) {
  // addEventListener rather than `window.onmessage =`: the assignment form replaces whatever the
  // page had registered, which is not this preload's call to make (#797).
  window.addEventListener('message', (ev) => {
    if (!isTrustedPreloadMessage(ev, window)) return
    if (!ev.data) return
    if (ev.data.payload === 'removeLoading') {
      loadingController.removeLoading()
      return
    }
    if (ev.data.channel === PRELOAD_LOADING_CHANNEL) {
      loadingController.handleEvent(ev.data.data as LoadingEvent)
    }
  })

  window.addEventListener('DOMContentLoaded', () => {
    loadingController.updateMessage(preloadCaptions.domReady)
  })

  window.addEventListener('load', () => {
    loadingController.markWindowLoaded()
  })
}
