// @vitest-environment jsdom
import type { ITuffTransport } from '@talex-touch/utils/transport'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import { describe, expect, it, vi } from 'vitest'
import { registerLazyWidgetRegistry } from './widget-registry-loader'

describe('registerLazyWidgetRegistry', () => {
  it('queues concurrent widget events while loading, disposes stubs only after load, and flushes in FIFO order', async () => {
    const handlers = new Map<string, Set<(payload: unknown) => void>>()
    const transport = {
      on: vi.fn(
        (event: { toEventName?: () => string } | string, handler: (payload: unknown) => void) => {
          const key = typeof event === 'string' ? event : event.toEventName?.() || String(event)
          const set = handlers.get(key) ?? new Set()
          set.add(handler)
          handlers.set(key, set)
          return () => {
            handlers.get(key)?.delete(handler)
          }
        }
      )
    } as unknown as ITuffTransport

    const emit = (event: { toEventName?: () => string }, payload: unknown) => {
      const key = event.toEventName?.() || String(event)
      for (const fn of [...(handlers.get(key) ?? [])]) {
        fn(payload)
      }
    }

    const calls: string[] = []
    let resolveLoad!: (mod: unknown) => void
    const loadPromise = new Promise((resolve) => {
      resolveLoad = resolve
    })
    const loadRegistry = vi.fn(
      () =>
        loadPromise as ReturnType<
          typeof import('./widget-registry-loader').ensureWidgetRegistryLoaded
        >
    )

    const dispose = registerLazyWidgetRegistry(transport, loadRegistry)
    try {
      // Emit 3 concurrent events while the dynamic import is still pending
      emit(PluginEvents.widget.register, { widgetId: 'w-1' })
      emit(PluginEvents.widget.update, { widgetId: 'w-1', rev: 2 })
      emit(PluginEvents.widget.unregister, { widgetId: 'w-2' })

      expect(loadRegistry).toHaveBeenCalledTimes(1)
      // Stubs remain attached until the real registry has resolved and bound its listeners
      expect(handlers.get(PluginEvents.widget.register.toEventName())?.size).toBe(1)

      const fakeRegistry = {
        handleWidgetRegister: vi.fn((payload: { widgetId: string }) => {
          calls.push(`register:${payload.widgetId}`)
        }),
        handleWidgetUpdate: vi.fn((payload: { widgetId: string; rev: number }) => {
          calls.push(`update:${payload.widgetId}:${payload.rev}`)
        }),
        handleWidgetFailed: vi.fn(),
        handleWidgetUnregister: vi.fn((payload: { widgetId: string }) => {
          calls.push(`unregister:${payload.widgetId}`)
        })
      }

      // Simulate real registry binding its own listeners on module evaluation
      transport.on(PluginEvents.widget.register, (p) =>
        fakeRegistry.handleWidgetRegister(p as { widgetId: string })
      )
      resolveLoad(fakeRegistry)
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(calls).toEqual(['register:w-1', 'update:w-1:2', 'unregister:w-2'])
      // Stubs were disposed; only the real registry's listener remains
      expect(handlers.get(PluginEvents.widget.register.toEventName())?.size).toBe(1)
      expect(handlers.get(PluginEvents.widget.update.toEventName())?.size).toBe(0)

      // Subsequent event fires ONLY through the real listener (no duplicate stub delivery)
      emit(PluginEvents.widget.register, { widgetId: 'w-3' })
      expect(calls).toEqual(['register:w-1', 'update:w-1:2', 'unregister:w-2', 'register:w-3'])
    } finally {
      dispose()
    }
  })
})
