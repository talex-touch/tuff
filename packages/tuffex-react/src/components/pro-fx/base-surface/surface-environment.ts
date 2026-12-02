import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { useEffect, useSyncExternalStore } from 'react'

export type TxBaseSurfaceMode = 'pure' | 'mask' | 'blur' | 'glass' | 'refraction' | 'acrylic' | 'mica' | 'flat' | 'plain'
export type SurfaceFrameTier = 'ok' | 'reduced' | 'minimal'
export type SurfacePerformanceMode = 'default' | 'max'

export const SURFACE_POINTER_SPEED_THRESHOLD = 1.2
export const SURFACE_MOTION_SETTLE_MS = 140
export const SURFACE_LOW_BATTERY_LEVEL = 0.2

const POINTER_SPEED_WINDOW_MS = 16

export interface SurfaceMotionGuardOptions {
  settleMs?: number
}

export interface SurfaceMotionGuard {
  onMotionStart: () => void
  onMotionEnd: () => void
  dispose: () => void
}

export function createSurfaceMotionGuard(
  emitFallback: (isFallback: boolean) => void,
  options: SurfaceMotionGuardOptions = {},
): SurfaceMotionGuard {
  const settleMs = Math.max(0, options.settleMs ?? SURFACE_MOTION_SETTLE_MS)
  let active = false
  let settleTimer: ReturnType<typeof setTimeout> | null = null

  function clearSettle(): void {
    if (settleTimer != null) {
      clearTimeout(settleTimer)
      settleTimer = null
    }
  }

  function onMotionStart(): void {
    clearSettle()
    if (!active) {
      active = true
      emitFallback(true)
    }
  }

  function onMotionEnd(): void {
    if (!active || settleTimer != null)
      return
    if (settleMs === 0) {
      active = false
      emitFallback(false)
      return
    }
    settleTimer = setTimeout(() => {
      settleTimer = null
      active = false
      emitFallback(false)
    }, settleMs)
  }

  return { onMotionStart, onMotionEnd, dispose: clearSettle }
}

export interface SurfaceEnvironmentSnapshot {
  pointerMoving: boolean
  windowMoving: boolean
  powerSaving: boolean
  frameTier: SurfaceFrameTier
  performanceMode: SurfacePerformanceMode
}

let pointerMoving = false
let windowMoving = false
const batteryLow = false
let powerSavingOverride: boolean | null = null
const frameTier: SurfaceFrameTier = 'ok'
let performanceMode: SurfacePerformanceMode = 'default'
let snapshot: SurfaceEnvironmentSnapshot = {
  pointerMoving: false,
  windowMoving: false,
  powerSaving: false,
  frameTier: 'ok',
  performanceMode: 'default',
}

const listeners = new Set<() => void>()

function emitChange(): void {
  const nextPowerSaving = powerSavingOverride ?? batteryLow
  if (
    snapshot.pointerMoving === pointerMoving
    && snapshot.windowMoving === windowMoving
    && snapshot.powerSaving === nextPowerSaving
    && snapshot.frameTier === frameTier
    && snapshot.performanceMode === performanceMode
  ) {
    return
  }
  snapshot = {
    pointerMoving,
    windowMoving,
    powerSaving: nextPowerSaving,
    frameTier,
    performanceMode,
  }
  for (const listener of listeners)
    listener()
}

const pointerGuard = createSurfaceMotionGuard((value) => {
  pointerMoving = value
  emitChange()
})

const windowGuard = createSurfaceMotionGuard((value) => {
  windowMoving = value
  emitChange()
})

function pulse(guard: SurfaceMotionGuard): void {
  guard.onMotionStart()
  guard.onMotionEnd()
}

export function notifySurfaceWindowMotion(): void {
  pulse(windowGuard)
}

export function setSurfacePowerSaving(value: boolean | null): void {
  powerSavingOverride = value
  emitChange()
}

export function setSurfacePerformanceMode(mode: SurfacePerformanceMode): void {
  performanceMode = mode === 'max' ? 'max' : 'default'
  emitChange()
}

export function getSurfacePerformanceMode(): SurfacePerformanceMode {
  return performanceMode
}

export function applySurfacePerformance(
  mode: TxBaseSurfaceMode,
  performance: SurfacePerformanceMode,
): TxBaseSurfaceMode {
  if (performance !== 'max')
    return mode
  const costly = mode === 'refraction' || mode === 'glass' || mode === 'acrylic' || mode === 'blur' || mode === 'mica'
  return costly ? 'flat' : mode
}

export function degradeSurfaceMode(
  mode: TxBaseSurfaceMode,
  tier: SurfaceFrameTier,
  saving: boolean,
): TxBaseSurfaceMode {
  const samplesBackdrop = mode === 'refraction' || mode === 'glass' || mode === 'acrylic' || mode === 'blur'
  if (tier === 'minimal' && samplesBackdrop)
    return 'flat'
  if ((tier === 'reduced' || saving) && samplesBackdrop && mode !== 'blur')
    return 'blur'
  return mode
}

export function getSurfaceEnvironment(): SurfaceEnvironmentSnapshot {
  return snapshot
}

const pointerAnchors = new Map<number, { x: number, y: number, t: number }>()
let subscribers = 0

function onPointerDown(event: PointerEvent): void {
  pointerAnchors.set(event.pointerId, { x: event.clientX, y: event.clientY, t: event.timeStamp })
}

function onPointerMove(event: PointerEvent): void {
  const anchor = pointerAnchors.get(event.pointerId)
  if (!anchor)
    return
  const dt = event.timeStamp - anchor.t
  if (dt < POINTER_SPEED_WINDOW_MS)
    return
  const speed = Math.hypot(event.clientX - anchor.x, event.clientY - anchor.y) / dt
  pointerAnchors.set(event.pointerId, { x: event.clientX, y: event.clientY, t: event.timeStamp })
  if (speed > SURFACE_POINTER_SPEED_THRESHOLD)
    pulse(pointerGuard)
}

function onPointerEnd(event: PointerEvent): void {
  pointerAnchors.delete(event.pointerId)
}

function onWindowBlur(): void {
  pointerAnchors.clear()
}

function onResize(): void {
  pulse(windowGuard)
}

const listenerOptions = { capture: true, passive: true } as const

function attachWindowListeners(): void {
  if (!hasWindow() || !hasDocument())
    return
  window.addEventListener('pointerdown', onPointerDown, listenerOptions)
  window.addEventListener('pointermove', onPointerMove, listenerOptions)
  window.addEventListener('pointerup', onPointerEnd, listenerOptions)
  window.addEventListener('pointercancel', onPointerEnd, listenerOptions)
  window.addEventListener('blur', onWindowBlur)
  window.addEventListener('resize', onResize, { passive: true })
}

function detachWindowListeners(): void {
  if (!hasWindow())
    return
  window.removeEventListener('pointerdown', onPointerDown, listenerOptions)
  window.removeEventListener('pointermove', onPointerMove, listenerOptions)
  window.removeEventListener('pointerup', onPointerEnd, listenerOptions)
  window.removeEventListener('pointercancel', onPointerEnd, listenerOptions)
  window.removeEventListener('blur', onWindowBlur)
  window.removeEventListener('resize', onResize)
  pointerAnchors.clear()
}

function subscribeStore(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useSurfaceEnvironment(enabled: boolean): SurfaceEnvironmentSnapshot {
  const env = useSyncExternalStore(subscribeStore, getSurfaceEnvironment, getSurfaceEnvironment)

  useEffect(() => {
    if (!enabled || !hasWindow())
      return
    subscribers += 1
    if (subscribers === 1)
      attachWindowListeners()
    return () => {
      subscribers = Math.max(0, subscribers - 1)
      if (subscribers === 0)
        detachWindowListeners()
    }
  }, [enabled])

  return env
}
