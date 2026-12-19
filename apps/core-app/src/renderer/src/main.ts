import '~/modules/channel/channel-core'
import { setRuntimeEnv } from '@talex-touch/utils/env'
import {
  getStartupContextSnapshot,
  preloadDebugStep,
  preloadLog,
  preloadState
} from '@talex-touch/utils/preload'
import { initializeRendererStorage } from '@talex-touch/utils/renderer'
import { isAssistantWindow, isCoreBox } from '@talex-touch/utils/renderer/hooks/arg-mapper'
import { appSettings } from '@talex-touch/utils/renderer/storage'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { AppEvents } from '@talex-touch/utils/transport/events'

import { createPinia } from 'pinia'
import type { RouteLocationRaw, Router } from 'vue-router'
import { createApp } from 'vue'
import { flushTxForms, provideTxFormHost } from '@talex-touch/tuffex/form'
import { TX_ICON_CONFIG_KEY } from '@talex-touch/tuffex/icon'
import { registerTuffexFxSurface } from '@talex-touch/tuffex-fx/surface-provider'
import { registerDefaultCustomRenderers } from '~/modules/box/custom-render'
import type { I18nInstance } from '~/modules/lang/i18n'
import { resolveLoadedMessageText } from '~/modules/lang/i18n'
import { readLanguagePreference, setupI18n, setupLanguageFollow } from '~/modules/lang'
import { registerNotificationHub } from '~/modules/notification/notification-hub'
import { registerAccessibilitySupport } from '~/modules/platform/accessibility-support'
import { installCompositorFreeze } from '~/modules/platform/compositor-freeze'
import { registerLazyWidgetRegistry } from '~/modules/plugin/widget-registry-loader'
import { waitForHydrationSoftTimeout } from '~/modules/startup/hydration-timeout'
import { announceRendererReadyAfterRouter } from '~/modules/startup/renderer-ready'
import { createCoreAppFormHost } from '~/modules/tuffex/form-host'
import { createCoreAppIconConfig } from '~/modules/tuffex/icon-config'

import { createRendererLogger } from '~/utils/renderer-log'

import App from './App.vue'

import './assets/main.css'
import '@talex-touch/tuffex/base.css'
// Math rendering. Imported by the main app entry rather than by TxStreamMarkdown so this
// bundler emits KaTeX's font files; a library build inlines the URLs and drops the fonts,
// leaving every formula in a fallback face (kept out of `styles/index.scss` so `corebox.html`
// shares the same base stylesheet without shipping KaTeX fonts/CSS).
import 'katex/dist/katex.min.css'
import '~/styles/index.scss'
// Must load after tuffex base.css so the `html.contrast` overrides win on source order.
import '~/styles/shell-tokens.scss'

import '~/styles/accessibility.scss'
import 'vue-sonner/style.css'
import 'uno.css'

if (import.meta.env.DEV) {
  // @ts-expect-error virtual module injected by unocss/vite in DEV
  void import('virtual:unocss-devtools')
}

setRuntimeEnv(import.meta.env as Record<string, string | undefined>)
registerTuffexFxSurface()

const transport = useTuffTransport()
const mainLog = createRendererLogger('RendererMain')

/**
 * Vue's default handler prints an uncaught component error and stops there. It
 * does not say where the reader was, and a component that throws leaves its
 * subtree unrendered — a settings panel that simply goes blank, with a console
 * line that names a component but not the page it was on.
 *
 * The route is the part that makes a blank panel reportable: a user can say
 * which page went empty, and this is what lets that be matched to a stack.
 * Reported rather than swallowed — Vue still runs its own recovery, and the
 * console still receives the error for devtools break-on-exception.
 */
function installComponentErrorHandler(app: ReturnType<typeof createApp>): void {
  app.config.errorHandler = (error, _instance, info) => {
    const route = window.location.hash || window.location.pathname
    mainLog.error('Uncaught component error', { route, lifecycle: info, error })
    // Forwarded for the same reason the CSP reporter above forwards: the renderer
    // logger reaches a devtools console nobody has open during real use.
    //
    // Guarded on both edges. A rejection is caught because a dropped report must
    // not disturb the view that produced it; a synchronous throw is caught
    // because it would escape the error handler itself, and an error handler
    // that throws is the one component of this the reader can never recover
    // from.
    try {
      void transport
        .send(AppEvents.security.reportComponentError, {
          route,
          lifecycle: info,
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined
        })
        .catch(() => {})
    } catch {
      // The console line above is already written; nothing further to try.
    }
  }
}
const rendererBootstrapStartedAt = performance.now()
const isLightweightWindow = isCoreBox() || isAssistantWindow()

let router: Router | null = null
let routerEventsRegistered = false
let lifecycleEventsRegistered = false

/** Only ever an origin for `URL` to resolve a route against; nothing is fetched from it. */
const DESTINATION_ROUTE_BASE = 'http://tuff.local'

installCompositorFreeze()
registerNotificationHub(transport)
registerAccessibilitySupport(transport)
registerLazyWidgetRegistry(transport)
registerMainWindowSideEffects()
registerLifecycleEvents()
reportContentSecurityPolicyViolations()

/**
 * Forwards Content-Security-Policy violations to the main-process log (#689).
 *
 * The hardened policy is enforced both via `main/core/renderer-csp.ts` response headers and the
 * fallback `<meta>` in `renderer/index.html`. Forwarding violation events ensures any unexpected
 * block in real use reaches the persistent main log rather than disappearing into a closed
 * DevTools console.
 */
function reportContentSecurityPolicyViolations(): void {
  document.addEventListener('securitypolicyviolation', (event) => {
    // Forwarded to main rather than logged here: createRendererLogger writes to the renderer
    // console and nowhere else, so violations would otherwise go unnoticed during real use (#689).
    transport
      .send(AppEvents.security.reportCspViolation, {
        effectiveDirective: event.effectiveDirective,
        blockedURI: event.blockedURI,
        documentURI: event.documentURI,
        sourceFile: event.sourceFile,
        lineNumber: event.lineNumber
      })
      // A dropped report must not disturb the page that produced it.
      .catch(() => {})
  })
}

/**
 * A destination arrives as one route string, and this turns it into the location object `force`
 * needs.
 *
 * The object form does not parse a query out of `path`, so a route carrying one — the applications
 * page names the entry it must select that way — would lose it. A throwaway origin is enough to
 * let `URL` do the splitting the router does for a string.
 */
function toForcedRouteLocation(route: string): RouteLocationRaw {
  const { pathname, search, hash } = new URL(route, DESTINATION_ROUTE_BASE)
  return {
    path: pathname,
    query: Object.fromEntries(new URLSearchParams(search)),
    hash,
    force: true
  }
}

function registerRouterEvents(instance: Router): void {
  if (routerEventsRegistered) {
    return
  }
  routerEventsRegistered = true

  transport.on(AppEvents.window.navigate, (payload) => {
    const target = typeof payload?.path === 'string' ? payload.path : ''
    const normalized = target === '/clipboard' ? '/details' : target
    if (normalized) {
      // `force`: a destination is an instruction, not a state. Without it, asking for the route
      // already on screen is dropped as a duplicated navigation, so the surface never learns the
      // request arrived — an application the user was sent to twice would stay wherever they had
      // scrolled or deselected it in the meantime.
      instance.push(toForcedRouteLocation(normalized)).catch(() => {})
    }
  })

  transport.on(AppEvents.window.openDownloadCenter, () => {
    instance.push('/downloads').catch(() => {})
  })

  // Listeners register here, before the router is installed, because a navigation arriving
  // during boot must not be missed. Readiness itself is announced only after the root has
  // mounted and the initial navigation has resolved (see announceRendererReadyAfterRouter):
  // pushing a route into a router that is still doing its first navigation loses it.
}

function registerLifecycleEvents(): void {
  if (lifecycleEventsRegistered) {
    return
  }
  lifecycleEventsRegistered = true

  transport.on(AppEvents.lifecycle.beforeQuit, async () => {
    try {
      // The forms' pending drafts first: a draft store may write through the transport.
      await flushTxForms()
      await transport.flush()
    } catch {
      // ignore flush failures during shutdown
    } finally {
      transport.destroy()
    }
  })
}

async function ensureRouter(): Promise<Router> {
  if (router) {
    return router
  }

  const [routerModule, sharedElementModule] = await Promise.all([
    import('./base/router'),
    import('v-shared-element')
  ])
  router = routerModule.default
  const { SharedElementRouteGuard } = sharedElementModule
  router.beforeEach(SharedElementRouteGuard)
  registerRouterEvents(router)
  return router
}

preloadState('start')
preloadLog(bootCaption('startup.overlay.bootstrap'))

const APP_SETTINGS_HYDRATION_SOFT_TIMEOUT_MS = 600

registerDefaultCustomRenderers()

/**
 * Orchestrate renderer initialization and mount the Vue root.
 */
async function bootstrap() {
  initializeRendererStorage(transport)
  await waitForInitialAppSettingsHydration()
  const router = isLightweightWindow ? null : await ensureRouter()
  const initialLanguage = resolveInitialLanguage()
  const i18n = await runBootStep(bootCaption('startup.overlay.loadingLocale'), 0.05, () =>
    setupI18n({ locale: initialLanguage })
  )
  // Every window, not only the main one: a locale switched in settings must reach CoreBox too.
  setupLanguageFollow()

  const app = await runBootStep(bootCaption('startup.overlay.createApp'), 0.05, () =>
    createApp(App)
  )
  app.provide(TX_ICON_CONFIG_KEY, createCoreAppIconConfig())
  provideTxFormHost(createCoreAppFormHost(i18n), app)
  installComponentErrorHandler(app)

  await runBootStep(bootCaption('startup.overlay.registerPlugins'), 0.05, () => {
    return registerCorePlugins(app, i18n, router)
  })

  if (router) {
    await runBootStep(bootCaption('startup.overlay.registerMainWindow'), 0.05, async () => {
      const { registerPluginInstallListener } =
        await import('~/modules/plugin/plugin-install-listener')
      registerPluginInstallListener(transport, router)
      window.__VUE_ROUTER__ = router
    })
  }

  await runBootStep(bootCaption('startup.overlay.mount'), 0.05, () => {
    app.mount('#app')
  })

  const mountBeforeMs = Math.round(performance.now() - rendererBootstrapStartedAt)
  mainLog.info('Renderer shell mounted', { mountBeforeMs })
  schedulePluginStoreInitialization()

  if (router) {
    // Exactly once, after the root has mounted and `app.use(router)`'s initial navigation has
    // resolved. Only then may it release the destination that main queued. A readiness rejection
    // propagates without announcing, and bootstrap's terminal catch reports the failure.
    await announceRendererReadyAfterRouter(transport, router)
  }

  preloadDebugStep(bootCaption('startup.overlay.mounted'), 0.02)
}

async function waitForInitialAppSettingsHydration(): Promise<void> {
  await waitForHydrationSoftTimeout(appSettings, {
    timeoutMs: APP_SETTINGS_HYDRATION_SOFT_TIMEOUT_MS,
    setTimeoutFn: window.setTimeout.bind(window),
    clearTimeoutFn: window.clearTimeout.bind(window),
    onTimeout: () => {
      mainLog.warn('App settings hydration soft timeout before renderer mount', {
        timeoutMs: APP_SETTINGS_HYDRATION_SOFT_TIMEOUT_MS
      })
    }
  })
}

/**
 * Resolve the initial locale using persisted settings or sensible defaults.
 */
function resolveInitialLanguage() {
  return readLanguagePreference().locale
}

/**
 * Register shared renderer plugins and global modules.
 */
function registerCorePlugins(
  app: ReturnType<typeof createApp>,
  i18n: I18nInstance,
  router: Router | null
) {
  app.use(createPinia()).use(i18n)
  if (!router) {
    return
  }

  return Promise.all([import('v-wave'), import('v-shared-element')]).then(
    ([vWaveModule, sharedElementModule]) => {
      app
        .use(router)
        .use(vWaveModule.default, {})
        .use(sharedElementModule.createSharedElementDirective())
    }
  )
}

/**
 * Register main-window-only side-effect modules.
 */
function registerMainWindowSideEffects(): void {
  if (isLightweightWindow) {
    return
  }

  void import('~/modules/auth/account-channel').catch((error) => {
    mainLog.error('Failed to register account channel', error)
  })

  void import('~/modules/build-verification/register-build-verification')
    .then(({ registerBuildVerificationListener }) => {
      registerBuildVerificationListener(transport)
    })
    .catch((error) => {
      mainLog.error('Failed to register build verification listener', error)
    })
}

/**
 * Initialize the plugin store unless CoreBox mode is active.
 */
async function maybeInitializePluginStore() {
  if (isLightweightWindow) {
    return
  }
  const { usePluginStore } = await import('~/stores/plugin')
  const pluginStore = usePluginStore()
  await pluginStore.initialize()
}

function schedulePluginStoreInitialization() {
  window.setTimeout(() => {
    const startedAt = performance.now()
    void maybeInitializePluginStore()
      .then(() => {
        mainLog.info('Plugin store initialized in background', {
          durationMs: Math.round(performance.now() - startedAt)
        })
      })
      .catch((error) => {
        mainLog.error('Background plugin store initialization failed', error)
      })
  }, 0)
}

/**
 * A startup overlay caption. The first ones are written before vue-i18n exists, so they read the
 * bundles directly, in the language main opened this window in until i18n names its own.
 */
function bootCaption(key: string): string {
  return resolveLoadedMessageText(key, undefined, getStartupContextSnapshot()?.locale) ?? key
}

/**
 * Wrap a boot task and report its progress to the preload overlay.
 */
async function runBootStep<T>(message: string, progress: number, task: () => T | Promise<T>) {
  preloadDebugStep(message, progress)
  return await task()
}

bootstrap().catch((error) => {
  mainLog.error('Bootstrap process failed', error)
})
