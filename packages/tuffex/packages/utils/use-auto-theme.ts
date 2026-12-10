import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { hasDocument } from './env'

/**
 * Resolves `'auto'` against the document root (`data-theme` attribute first, then
 * `dark` class on `<html>`/`<body>`) using a single MutationObserver.
 */
export function useAutoTheme(theme: () => 'light' | 'dark' | 'auto') {
  const autoTheme = ref<'light' | 'dark'>('light')
  let observer: MutationObserver | null = null

  function detect(): 'light' | 'dark' {
    if (!hasDocument())
      return 'light'

    const root = document.documentElement
    const body = document.body
    const dataTheme = root.getAttribute('data-theme') || body?.getAttribute('data-theme')

    if (dataTheme === 'dark')
      return 'dark'
    if (dataTheme === 'light')
      return 'light'
    if (root.classList.contains('dark') || body?.classList.contains('dark'))
      return 'dark'

    return 'light'
  }

  function observe(): void {
    if (!hasDocument() || typeof MutationObserver === 'undefined')
      return

    observer?.disconnect()
    observer = new MutationObserver(() => {
      autoTheme.value = detect()
    })
    const observerInit: MutationObserverInit = {
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    }
    observer.observe(document.documentElement, observerInit)
    if (document.body)
      observer.observe(document.body, observerInit)
  }

  function disconnect(): void {
    observer?.disconnect()
    observer = null
  }

  watch(
    theme,
    (next) => {
      if (next === 'auto') {
        autoTheme.value = detect()
        observe()
        return
      }
      disconnect()
    },
    { immediate: true },
  )

  onBeforeUnmount(disconnect)

  return computed<'light' | 'dark'>(() => {
    const preference = theme()
    return preference === 'auto' ? autoTheme.value : preference
  })
}
