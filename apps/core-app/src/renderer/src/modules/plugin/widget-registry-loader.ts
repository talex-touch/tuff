import type { WidgetFailurePayload } from '@talex-touch/utils/plugin/widget'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import type { ITuffTransport } from '@talex-touch/utils/transport'

type WidgetRegistryModule = typeof import('./widget-registry')

let registryPromise: Promise<WidgetRegistryModule> | null = null
let lazyListenersInstalled = false

/**
 * Loads the full `widget-registry` chunk (including `@talex-touch/tuffex` and
 * `@talex-touch/tuffex-ai` widget host globals) strictly on demand the first time
 * a plugin widget registers or renders.
 */
export function ensureWidgetRegistryLoaded(): Promise<WidgetRegistryModule> {
  if (!registryPromise) {
    registryPromise = import('./widget-registry')
  }
  return registryPromise
}

/**
 * Registers lightweight IPC stubs for plugin widget lifecycle events without
 * eagerly pulling `widget-registry.ts` (and its full TuffEx/AI-elements graph)
 * into initial renderer bundles.
 */
export function registerLazyWidgetRegistry(transport: ITuffTransport): () => void {
  if (lazyListenersInstalled) return () => {}
  lazyListenersInstalled = true

  let disposed = false
  const disposers: Array<() => void> = []

  const disposeStubs = (): void => {
    if (disposed) return
    disposed = true
    for (const dispose of disposers.splice(0)) {
      try {
        dispose()
      } catch {
        // ignore listener cleanup errors
      }
    }
  }

  const forward = <T>(
    eventHandler: (mod: WidgetRegistryModule, payload: T) => void | Promise<void>
  ) => {
    return (payload: T) => {
      disposeStubs()
      void ensureWidgetRegistryLoaded()
        .then((mod) => eventHandler(mod, payload))
        .catch(() => {
          // Errors are logged inside widget-registry itself.
        })
    }
  }

  disposers.push(
    transport.on(
      PluginEvents.widget.register,
      forward((mod, payload) =>
        mod.handleWidgetRegister(payload as Parameters<typeof mod.handleWidgetRegister>[0], {
          requireProvenance: true
        })
      )
    ),
    transport.on(
      PluginEvents.widget.update,
      forward((mod, payload) =>
        mod.handleWidgetUpdate(payload as Parameters<typeof mod.handleWidgetUpdate>[0], {
          requireProvenance: true
        })
      )
    ),
    transport.on(
      PluginEvents.widget.failed,
      forward((mod, payload) => mod.handleWidgetFailed(payload as WidgetFailurePayload))
    ),
    transport.on(
      PluginEvents.widget.unregister,
      forward((mod, payload) => mod.handleWidgetUnregister(payload as { widgetId: string }))
    )
  )

  return () => {
    disposeStubs()
    lazyListenersInstalled = false
  }
}
