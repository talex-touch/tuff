import type { TuffItem } from '@talex-touch/utils'
import type { UseBoxItemsReturn } from '~/modules/box/item-sdk/types'
import { computed, effectScope, onMounted, onUnmounted, readonly, shallowRef, watch } from 'vue'

/**
 * Lightweight CoreBox-entry proxy for `useBoxItems()`.
 * Keeps `BoxItemEvents` and IPC sync handlers out of frame-1 entry JS by initializing
 * the real `useBoxItems` lazily on the first animation frame after mount.
 */
export function useBoxItems(): UseBoxItemsReturn {
  const items = shallowRef<TuffItem[]>([])
  let delegate: UseBoxItemsReturn | null = null
  let delegateScope: ReturnType<typeof effectScope> | null = null
  let disposed = false

  const loadDelegate = (): Promise<UseBoxItemsReturn | null> => {
    if (delegate) return Promise.resolve(delegate)
    return import('~/modules/box/item-sdk/useBoxItems')
      .then(({ useBoxItems: createRealBoxItems }) => {
        if (disposed) return null
        delegateScope = effectScope(true)
        const real = delegateScope.run(() => {
          const instance = createRealBoxItems()
          watch(
            instance.items,
            (next) => {
              items.value = [...next]
            },
            { immediate: true }
          )
          return instance
        })!
        delegate = real
        return real
      })
      .catch(() => null)
  }

  onMounted(() => {
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (!disposed) void loadDelegate()
      })
    } else {
      void loadDelegate()
    }
  })

  onUnmounted(() => {
    disposed = true
    delegateScope?.stop()
    delegateScope = null
    delegate = null
  })

  const callDelegate = <K extends keyof UseBoxItemsReturn>(method: K, ...args: unknown[]): void => {
    if (delegate) {
      ;(delegate[method] as (...a: unknown[]) => unknown)(...args)
      return
    }
    void loadDelegate().then((real) => {
      if (real) {
        ;(real[method] as (...a: unknown[]) => unknown)(...args)
      }
    })
  }

  return {
    items: readonly(items) as unknown as UseBoxItemsReturn['items'],
    count: computed(() => items.value.length),
    create: (item) => callDelegate('create', item),
    update: (id, updates) => callDelegate('update', id, updates),
    upsert: (item) => callDelegate('upsert', item),
    remove: (id) => callDelegate('remove', id),
    batchUpsert: (list) => callDelegate('batchUpsert', list),
    batchDelete: (ids) => callDelegate('batchDelete', ids),
    clear: (source) => callDelegate('clear', source),
    sync: () => callDelegate('sync'),
    getById: (id) => delegate?.getById(id) ?? items.value.find((entry) => entry.id === id)
  }
}
