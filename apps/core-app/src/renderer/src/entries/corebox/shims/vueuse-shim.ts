import type { MaybeRefOrGetter, Ref } from 'vue'
import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { getCurrentScope, onScopeDispose, ref, toValue, watch } from 'vue'

type ElementTarget = MaybeRefOrGetter<HTMLElement | { $el?: HTMLElement } | null | undefined>

function resolveEl(target: ElementTarget): HTMLElement | null {
  const raw = toValue(target)
  if (!raw) return null
  if (raw instanceof HTMLElement) return raw
  return raw.$el instanceof HTMLElement ? raw.$el : null
}

function tryDispose(fn: () => void): void {
  if (getCurrentScope()) {
    onScopeDispose(fn)
  }
}

export function useResizeObserver(
  target: ElementTarget,
  callback: ResizeObserverCallback
): { stop: () => void } {
  let observer: ResizeObserver | null = null
  const cleanup = () => {
    observer?.disconnect()
    observer = null
  }
  const stopWatch = watch(
    () => resolveEl(target),
    (el) => {
      cleanup()
      if (el && typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(callback)
        observer.observe(el)
      }
    },
    { immediate: true, flush: 'post' }
  )
  const stop = () => {
    stopWatch()
    cleanup()
  }
  tryDispose(stop)
  return { stop }
}

export function useElementSize(
  target: ElementTarget,
  initialSize = { width: 0, height: 0 }
): { width: Ref<number>; height: Ref<number>; stop: () => void } {
  const width = ref(initialSize.width)
  const height = ref(initialSize.height)
  const { stop } = useResizeObserver(target, (entries) => {
    const entry = entries[0]
    if (!entry) return
    width.value = entry.contentRect.width
    height.value = entry.contentRect.height
  })
  return { width, height, stop }
}

export function useDebounceFn<T extends (...args: never[]) => unknown>(
  fn: T,
  ms: MaybeRefOrGetter<number> = 200
): ((...args: Parameters<T>) => void) & { cancel: () => void } {
  let timer: ReturnType<typeof setTimeout> | null = null
  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }
  const debounced = ((...args: Parameters<T>) => {
    cancel()
    const delay = Math.max(0, Number(toValue(ms)) || 0)
    timer = setTimeout(() => {
      timer = null
      fn(...args)
    }, delay)
  }) as ((...args: Parameters<T>) => void) & { cancel: () => void }
  debounced.cancel = cancel
  tryDispose(cancel)
  return debounced
}

export function useDebounce<T>(value: Ref<T>, ms: MaybeRefOrGetter<number> = 200): Ref<T> {
  const debounced = ref(value.value) as Ref<T>
  const update = useDebounceFn((next: T) => {
    debounced.value = next
  }, ms)
  watch(value, (next) => {
    update(next)
  })
  return debounced
}

export function useDocumentVisibility(): Ref<DocumentVisibilityState> {
  const visibility = ref<DocumentVisibilityState>(
    hasDocument() ? document.visibilityState : 'visible'
  )
  if (hasDocument()) {
    const onChange = () => {
      visibility.value = document.visibilityState
    }
    document.addEventListener('visibilitychange', onChange)
    tryDispose(() => {
      document.removeEventListener('visibilitychange', onChange)
    })
  }
  return visibility
}

export function usePreferredReducedMotion(): Ref<'reduce' | 'no-preference'> {
  const query =
    hasWindow() && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)')
      : null
  const state = ref<'reduce' | 'no-preference'>(query?.matches ? 'reduce' : 'no-preference')
  if (query) {
    const onChange = (event: MediaQueryListEvent) => {
      state.value = event.matches ? 'reduce' : 'no-preference'
    }
    query.addEventListener?.('change', onChange)
    tryDispose(() => {
      query.removeEventListener?.('change', onChange)
    })
  }
  return state
}

export function usePreferredDark(): Ref<boolean> {
  const query =
    hasWindow() && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null
  const isDark = ref(Boolean(query?.matches))
  if (query) {
    const onChange = (event: MediaQueryListEvent) => {
      isDark.value = event.matches
    }
    query.addEventListener?.('change', onChange)
    tryDispose(() => {
      query.removeEventListener?.('change', onChange)
    })
  }
  return isDark
}

export function useDark(): Ref<boolean> {
  const dark = ref(hasDocument() ? document.documentElement.classList.contains('dark') : false)
  watch(
    dark,
    (val) => {
      if (hasDocument()) {
        document.documentElement.classList.toggle('dark', Boolean(val))
      }
    },
    { immediate: true }
  )
  return dark
}
