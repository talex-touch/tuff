import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { onScopeDispose, readonly, ref, type DeepReadonly, type Ref } from 'vue'

export interface HostClockState {
  now: DeepReadonly<Ref<number>>
  reducedMotion: DeepReadonly<Ref<boolean>>
}

const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)'
const REDUCED_MOTION_TICK_MS = 1000

const sharedNow = ref<number>(Date.now())
const sharedReducedMotion = ref<boolean>(false)

let subscriberCount = 0
let rafId: number | null = null
let intervalId: ReturnType<typeof setInterval> | null = null
let mediaQuery: MediaQueryList | null = null
let listening = false

function readReducedMotion(): boolean {
  if (!hasWindow() || typeof window.matchMedia !== 'function') {
    return false
  }
  return window.matchMedia(REDUCED_MOTION_QUERY).matches
}

function isDocumentHidden(): boolean {
  return hasDocument() && document.hidden === true
}

function stopDriver(): void {
  if (rafId !== null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  if (intervalId !== null) {
    clearInterval(intervalId)
    intervalId = null
  }
}

function tickRaf(): void {
  rafId = null
  if (subscriberCount <= 0 || isDocumentHidden() || sharedReducedMotion.value) {
    return
  }
  sharedNow.value = Date.now()
  rafId = requestAnimationFrame(tickRaf)
}

function startDriver(): void {
  stopDriver()
  if (subscriberCount <= 0 || isDocumentHidden()) {
    return
  }
  sharedNow.value = Date.now()

  if (!sharedReducedMotion.value && typeof requestAnimationFrame === 'function') {
    rafId = requestAnimationFrame(tickRaf)
    return
  }

  intervalId = setInterval(() => {
    if (subscriberCount <= 0 || isDocumentHidden()) {
      stopDriver()
      return
    }
    sharedNow.value = Date.now()
  }, REDUCED_MOTION_TICK_MS)
}

function handleVisibilityChange(): void {
  if (isDocumentHidden()) {
    stopDriver()
    return
  }
  startDriver()
}

function handleReducedMotionChange(event: MediaQueryListEvent): void {
  sharedReducedMotion.value = event.matches
  startDriver()
}

function attachListeners(): void {
  if (listening) return
  listening = true
  sharedReducedMotion.value = readReducedMotion()

  if (hasDocument()) {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }

  if (hasWindow() && typeof window.matchMedia === 'function') {
    mediaQuery = window.matchMedia(REDUCED_MOTION_QUERY)
    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleReducedMotionChange)
    }
  }
}

function detachListeners(): void {
  if (!listening) return
  listening = false

  if (hasDocument()) {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }

  if (mediaQuery && typeof mediaQuery.removeEventListener === 'function') {
    mediaQuery.removeEventListener('change', handleReducedMotionChange)
  }
  mediaQuery = null
}

/**
 * Single shared host clock driving all mounted `PluginHostTicker` instances.
 *
 * - Runs ONE `requestAnimationFrame` loop across all visible tickers (zero 1Hz plugin IPC).
 * - Steps down to a 1Hz interval when `prefers-reduced-motion: reduce` is active.
 * - Pauses completely while `document.hidden` is true and rebuilds its baseline on resume.
 * - Tears down all timers and listeners when the last subscriber unmounts.
 */
export function useHostClock(): HostClockState {
  subscriberCount += 1
  if (subscriberCount === 1) {
    attachListeners()
    startDriver()
  }

  let disposed = false
  const dispose = (): void => {
    if (disposed) return
    disposed = true
    subscriberCount = Math.max(0, subscriberCount - 1)
    if (subscriberCount === 0) {
      stopDriver()
      detachListeners()
    }
  }

  onScopeDispose(dispose)

  return {
    now: readonly(sharedNow),
    reducedMotion: readonly(sharedReducedMotion)
  }
}

export function getHostClockSubscriberCount(): number {
  return subscriberCount
}

export function resetHostClockForTests(): void {
  subscriberCount = 0
  stopDriver()
  detachListeners()
  sharedReducedMotion.value = false
  sharedNow.value = Date.now()
}
