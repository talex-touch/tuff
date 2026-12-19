import { setRuntimeEnv } from '@talex-touch/utils/env'
import { useArgMapper } from '@talex-touch/utils/renderer'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { TX_ICON_CONFIG_KEY } from '@talex-touch/tuffex/icon'
import { configureZIndex } from '@talex-touch/tuffex/utils'
import { registerTuffexFxSurface } from '@talex-touch/tuffex-fx/surface-provider'
import { createApp } from 'vue'
import { installCompositorFreeze } from '~/modules/platform/compositor-freeze'
import { appSettingStore } from '~/modules/storage/app-storage'
import { createCoreAppIconConfig } from '~/modules/tuffex/icon-config'
import { createRendererLogger } from '~/utils/renderer-log'
import CoreBoxShell from '~/views/box/CoreBoxShell.vue'
import { setupCoreBoxI18n } from './corebox-i18n'
import { makeEvent } from './shims/event-factory'

import '@talex-touch/tuffex/base.css'
import '~/styles/index.scss'
// Must load after tuffex base.css so the `html.contrast` overrides win on source order.
import '~/styles/shell-tokens.scss'
import '~/styles/accessibility.scss'
import './corebox.scss'
import 'uno.css'

const reportCspViolationEvent = /*#__PURE__*/ makeEvent<Record<string, unknown>, void>(
  'app:security:report-csp-violation'
)
const reportComponentErrorEvent = /*#__PURE__*/ makeEvent<Record<string, unknown>, void>(
  'app:security:report-component-error'
)
const beforeQuitEvent = /*#__PURE__*/ makeEvent<void, void>('app:lifecycle:before-quit')

setRuntimeEnv(import.meta.env as Record<string, string | undefined>)
registerTuffexFxSurface()
configureZIndex({ seed: 10000 })

const transport = useTuffTransport()
const coreBoxLog = createRendererLogger('CoreBoxEntry')

installCompositorFreeze()

document.addEventListener('securitypolicyviolation', (event) => {
  transport
    .send(reportCspViolationEvent, {
      effectiveDirective: event.effectiveDirective,
      blockedURI: event.blockedURI,
      documentURI: event.documentURI,
      sourceFile: event.sourceFile,
      lineNumber: event.lineNumber
    })
    .catch(() => {})
})

transport.on(beforeQuitEvent, async () => {
  try {
    await transport.flush()
  } catch {
    // ignore flush failures during shutdown
  } finally {
    transport.destroy()
  }
})

const COREBOX_SETTINGS_HYDRATION_TIMEOUT_MS = 250

async function bootstrapCoreBox(): Promise<void> {
  const startedAt = performance.now()

  const hydratePromise = appSettingStore.isHydrated()
    ? Promise.resolve()
    : Promise.race([
        appSettingStore.whenHydrated(),
        new Promise<void>((resolve) =>
          window.setTimeout(resolve, COREBOX_SETTINGS_HYDRATION_TIMEOUT_MS)
        )
      ])

  const [, i18n] = await Promise.all([hydratePromise, setupCoreBoxI18n()])

  const argMapper = useArgMapper()
  const isMetaOverlaySurface =
    argMapper.metaOverlay === 'true' || window.location.hash.startsWith('#/meta-overlay')

  const RootComponent = isMetaOverlaySurface
    ? (await import('~/views/meta/MetaOverlay.vue')).default
    : CoreBoxShell

  const app = createApp(RootComponent)
  app.provide(TX_ICON_CONFIG_KEY, createCoreAppIconConfig())
  app.config.errorHandler = (error, _instance, info) => {
    coreBoxLog.error('Uncaught CoreBox component error', { lifecycle: info, error })
    try {
      void transport
        .send(reportComponentErrorEvent, {
          route: window.location.hash || '/corebox',
          lifecycle: info,
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined
        })
        .catch(() => {})
    } catch {
      // ignore error reporter failures
    }
  }
  app.use(i18n)
  app.mount('#app')

  // Register secondary accessibility & plugin widget listeners right after frame-1 paint.
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      void import('~/modules/platform/accessibility-support')
        .then((m) => m.registerAccessibilitySupport(transport))
        .catch(() => {})
      void import('~/modules/plugin/widget-registry-loader')
        .then((m) => m.registerLazyWidgetRegistry(transport))
        .catch(() => {})
    })
  }

  coreBoxLog.debug('CoreBox Vue 3 entry mounted', {
    mountMs: Math.round(performance.now() - startedAt)
  })
}

bootstrapCoreBox().catch((error) => {
  coreBoxLog.error('CoreBox entry bootstrap failed', error)
})
