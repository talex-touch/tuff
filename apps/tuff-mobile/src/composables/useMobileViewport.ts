import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { subscribeNativeAppResume, subscribeNativeKeyboard } from '@/platform/native-bridge'

export interface MobileViewportOptions {
  onForegroundResume?: () => void
}

const keyboardHeight = ref(0)
const viewportHeight = ref(0)

let subscriberCount = 0
let teardownListeners: (() => void) | null = null
const resumeCallbacks = new Set<() => void>()

export function computeKeyboardHeight(innerHeight: number, visualHeight: number, offsetTop = 0): number {
  const raw = Math.round(innerHeight - visualHeight - offsetTop)
  // Filter out tiny URL-bar / rubber-band jitter (< 60px) so bottom chrome stays rock-solid.
  return raw >= 60 ? raw : 0
}

export function applyKeyboardHeightCssVar(heightPx: number): void {
  const clamped = Math.max(0, Math.round(heightPx))
  keyboardHeight.value = clamped
  if (hasDocument()) {
    document.documentElement.style.setProperty('--tx-kb-height', `${clamped}px`)
    document.documentElement.dataset.keyboardOpen = clamped > 0 ? 'true' : 'false'
  }
}

function syncVisualViewport(): void {
  if (!hasWindow())
    return
  const vv = window.visualViewport
  if (vv) {
    viewportHeight.value = Math.round(vv.height)
    applyKeyboardHeightCssVar(computeKeyboardHeight(window.innerHeight, vv.height, vv.offsetTop))
  }
  else {
    viewportHeight.value = window.innerHeight
    applyKeyboardHeightCssVar(0)
  }
}

function notifyForegroundResume(): void {
  syncVisualViewport()
  for (const cb of resumeCallbacks)
    cb()
}

function attachSingletonListeners(): () => void {
  const removers: Array<() => void> = []

  if (hasDocument()) {
    const root = document.documentElement
    if (!root.style.getPropertyValue('--tx-kb-height'))
      root.style.setProperty('--tx-kb-height', '0px')
  }

  syncVisualViewport()

  if (hasWindow()) {
    const vv = window.visualViewport
    if (vv) {
      vv.addEventListener('resize', syncVisualViewport)
      vv.addEventListener('scroll', syncVisualViewport)
      removers.push(() => {
        vv.removeEventListener('resize', syncVisualViewport)
        vv.removeEventListener('scroll', syncVisualViewport)
      })
    }
    window.addEventListener('resize', syncVisualViewport)
    removers.push(() => window.removeEventListener('resize', syncVisualViewport))
  }

  if (hasDocument()) {
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible')
        notifyForegroundResume()
    }
    document.addEventListener('visibilitychange', handleVisibilityChange)
    removers.push(() => document.removeEventListener('visibilitychange', handleVisibilityChange))
  }

  removers.push(subscribeNativeKeyboard((nativeKbHeight) => {
    applyKeyboardHeightCssVar(nativeKbHeight)
  }))

  removers.push(subscribeNativeAppResume(() => {
    notifyForegroundResume()
  }))

  return () => {
    for (const remove of removers)
      remove()
    removers.length = 0
  }
}

export function useMobileViewport(options: MobileViewportOptions = {}) {
  const isKeyboardOpen = computed(() => keyboardHeight.value > 0)

  onMounted(() => {
    if (options.onForegroundResume)
      resumeCallbacks.add(options.onForegroundResume)

    subscriberCount += 1
    if (subscriberCount === 1)
      teardownListeners = attachSingletonListeners()
    else
      syncVisualViewport()
  })

  onBeforeUnmount(() => {
    if (options.onForegroundResume)
      resumeCallbacks.delete(options.onForegroundResume)

    subscriberCount = Math.max(0, subscriberCount - 1)
    if (subscriberCount === 0 && teardownListeners) {
      teardownListeners()
      teardownListeners = null
    }
  })

  return {
    keyboardHeight,
    viewportHeight,
    isKeyboardOpen,
    syncVisualViewport,
  }
}
