import type { CSSProperties, RefObject } from 'react'
import {
  createFrameLoop,
  hasDocument,
  hasWindow,
  resolveCssEase,
  stepSpring,
} from '@talex-touch/tuffex-core'
import {
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from 'react'

export interface MotionSpringConfig {
  stiffness?: number
  damping?: number
  mass?: number
}

export type MotionSpringPreset = 'snappy' | 'smooth' | 'bouncy'

export type MotionTransitionSpec
  = | MotionSpringPreset
    | MotionSpringConfig
    | { duration: number, ease?: string }

export interface ResolvedMotionTransition {
  /** ms */
  duration: number
  /** CSS timing function */
  easing: string
}

export const MOTION_SPRING_PRESETS: Record<MotionSpringPreset, Required<MotionSpringConfig>> = {
  snappy: { stiffness: 480, damping: 34, mass: 1 },
  smooth: { stiffness: 190, damping: 26, mass: 1 },
  bouncy: { stiffness: 320, damping: 17, mass: 1 },
}

const SIM_DT = 1 / 240

function springOf(config: MotionSpringPreset | MotionSpringConfig): Required<MotionSpringConfig> {
  if (typeof config === 'string')
    return MOTION_SPRING_PRESETS[config] ?? MOTION_SPRING_PRESETS.smooth
  const field = (value: unknown, fallback: number): number =>
    typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
  return {
    stiffness: field(config?.stiffness, 300),
    damping: field(config?.damping, 24),
    mass: field(config?.mass, 1),
  }
}

export function springSteps(
  position: number,
  velocity: number,
  target: number,
  config: MotionSpringPreset | MotionSpringConfig,
  dt: number,
): [number, number] {
  return stepSpring(position, velocity, target, springOf(config), dt)
}

function simulateSpring(c: Required<MotionSpringConfig>): { duration: number, values: number[], overshoots: boolean } {
  let x = 0
  let v = 0
  let t = 0
  let settledAt = -1
  let max = 0
  const xs: number[] = [0]
  while (t < 10) {
    const a = (-c.stiffness * (x - 1) - c.damping * v) / c.mass
    v += a * SIM_DT
    x += v * SIM_DT
    t += SIM_DT
    xs.push(x)
    if (x > max)
      max = x
    if (Math.abs(x - 1) < 0.001 && Math.abs(v) < 0.02) {
      if (settledAt < 0)
        settledAt = t
      if (t - settledAt >= 0.064)
        break
    }
    else {
      settledAt = -1
    }
  }
  const duration = settledAt > 0 ? settledAt : t
  const n = Math.round(Math.min(120, Math.max(24, duration * 90)))
  const lastIdx = Math.min(xs.length - 1, duration / SIM_DT)
  const values: number[] = []
  for (let i = 0; i <= n; i++) {
    const idx = Math.min(xs.length - 1, Math.round((i / n) * lastIdx))
    values.push(Math.round((xs[idx] ?? 1) * 1e4) / 1e4)
  }
  values[values.length - 1] = 1
  return { duration, values, overshoots: max > 1.001 }
}

let linearSupportCache: boolean | null = null
function supportsLinearEasing(): boolean {
  if (linearSupportCache === null) {
    linearSupportCache = typeof CSS !== 'undefined'
      && typeof CSS.supports === 'function'
      && CSS.supports('transition-timing-function', 'linear(0, 1)')
  }
  return linearSupportCache
}

const resolvedTransitionCache = new Map<string, ResolvedMotionTransition>()

export function resolveMotionTransition(
  spec: MotionTransitionSpec | undefined,
  reducedMotion = false,
): ResolvedMotionTransition {
  if (reducedMotion)
    return { duration: 0, easing: 'linear' }
  const cfg = spec ?? 'smooth'
  if (typeof cfg === 'object' && 'duration' in cfg) {
    return {
      duration: Math.max(0, cfg.duration),
      easing: cfg.ease ?? 'cubic-bezier(0.22, 1, 0.36, 1)',
    }
  }
  const spring = springOf(cfg)
  const key = `${spring.stiffness}/${spring.damping}/${spring.mass}/${supportsLinearEasing()}`
  let resolved = resolvedTransitionCache.get(key)
  if (!resolved) {
    const sim = simulateSpring(spring)
    resolved = {
      duration: Math.round(sim.duration * 1000),
      easing: supportsLinearEasing()
        ? `linear(${sim.values.join(', ')})`
        : sim.overshoots
          ? 'cubic-bezier(0.34, 1.56, 0.64, 1)'
          : 'cubic-bezier(0.22, 1, 0.36, 1)',
    }
    resolvedTransitionCache.set(key, resolved)
  }
  return resolved
}

/**
 * Evaluates either a CSS easing string or common GSAP-style easing names
 * (`back.out(1.25)`, `back.in(1)`, `power2.out`, `power3.out`).
 */
export function resolveFlexibleEase(spec: string | undefined | null): (t: number) => number {
  if (!spec)
    return resolveCssEase('ease-out')
  const trimmed = spec.trim()
  const backOutMatch = /^back\.out(?:\(([\d.]+)\))?$/i.exec(trimmed)
  if (backOutMatch) {
    const s = backOutMatch[1] ? Number.parseFloat(backOutMatch[1]) : 1.70158
    const c1 = Number.isFinite(s) ? s : 1.70158
    const c3 = c1 + 1
    return (t: number) => {
      const x = Math.max(0, Math.min(1, t))
      return 1 + c3 * ((x - 1) ** 3) + c1 * ((x - 1) ** 2)
    }
  }
  const backInMatch = /^back\.in(?:\(([\d.]+)\))?$/i.exec(trimmed)
  if (backInMatch) {
    const s = backInMatch[1] ? Number.parseFloat(backInMatch[1]) : 1.70158
    const c1 = Number.isFinite(s) ? s : 1.70158
    const c3 = c1 + 1
    return (t: number) => {
      const x = Math.max(0, Math.min(1, t))
      return c3 * (x ** 3) - c1 * (x ** 2)
    }
  }
  if (/^power2\.out$/i.test(trimmed))
    return (t: number) => 1 - (1 - Math.max(0, Math.min(1, t))) ** 2
  if (/^power3\.out$/i.test(trimmed))
    return (t: number) => 1 - (1 - Math.max(0, Math.min(1, t))) ** 3
  return resolveCssEase(trimmed)
}

function noop(): void {}
function subscribeNothing(): () => void {
  return noop
}
function clientSnapshot(): boolean {
  return true
}
function serverSnapshot(): boolean {
  return false
}

export function useIsClient(): boolean {
  return useSyncExternalStore(subscribeNothing, clientSnapshot, serverSnapshot)
}

export const useIsoLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

export function prefersReducedMotionNow(): boolean {
  return hasWindow()
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotionNow())
  useIsoLayoutEffect(() => {
    if (!hasWindow() || typeof window.matchMedia !== 'function')
      return
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    const sync = (): void => setReduced(query.matches)
    sync()
    query.addEventListener('change', sync)
    return () => query.removeEventListener('change', sync)
  }, [])
  return reduced
}

export interface MotionActivityState {
  active: boolean
  visible: boolean
  reduced: boolean
  present: boolean
}

export function useMotionActivity(
  targetRef: RefObject<Element | null>,
  enabled = true,
): MotionActivityState {
  const reduced = useReducedMotion()
  const [present, setPresent] = useState(false)
  const [inViewport, setInViewport] = useState(true)
  const [pageVisible, setPageVisible] = useState(
    () => !hasDocument() || document.visibilityState === 'visible',
  )

  useEffect(() => {
    setPresent(true)
    if (!hasDocument())
      return
    const syncVisibility = () => setPageVisible(document.visibilityState === 'visible')
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => {
      document.removeEventListener('visibilitychange', syncVisibility)
    }
  }, [])

  useEffect(() => {
    const el = targetRef.current
    if (!el || !hasWindow() || typeof IntersectionObserver === 'undefined') {
      setInViewport(true)
      return
    }
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[0]
      if (entry)
        setInViewport(entry.isIntersecting)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [targetRef, present])

  const visible = present && inViewport && pageVisible
  const active = Boolean(enabled) && visible && !reduced
  return { active, visible, reduced, present }
}

/**
 * Springs `outerRef`'s width/height to follow `innerRef`'s layout size using
 * `stepSpring` and `createFrameLoop` from `@talex-touch/tuffex-core`.
 */
export function useSpringMorphBox(
  outerRef: RefObject<HTMLElement | null>,
  innerRef: RefObject<HTMLElement | null>,
  options: {
    width?: boolean
    height?: boolean
    spring: { stiffness: number, damping: number, mass?: number }
    enabled: boolean
  },
): void {
  const reduced = useReducedMotion()
  const shouldRun = options.enabled && !reduced && (Boolean(options.width) || Boolean(options.height))

  useIsoLayoutEffect(() => {
    const outer = outerRef.current
    const inner = innerRef.current
    if (!outer || !inner || !hasWindow())
      return
    if (!shouldRun) {
      outer.style.width = ''
      outer.style.height = ''
      return
    }

    const measure = () => ({
      width: inner.offsetWidth,
      height: inner.offsetHeight,
    })

    let current = measure()
    let target = { ...current }
    const velocity = { width: 0, height: 0 }

    const applySize = () => {
      if (options.width)
        outer.style.width = `${Math.max(0, current.width)}px`
      if (options.height)
        outer.style.height = `${Math.max(0, current.height)}px`
    }

    const clearSize = () => {
      outer.style.width = ''
      outer.style.height = ''
    }

    const loop = createFrameLoop((dt) => {
      let moving = false
      if (options.width) {
        const [p, v] = stepSpring(current.width, velocity.width, target.width, options.spring, dt)
        current.width = p
        velocity.width = v
        if (Math.abs(target.width - p) > 0.25 || Math.abs(v) > 8)
          moving = true
        else
          current.width = target.width
      }
      if (options.height) {
        const [p, v] = stepSpring(current.height, velocity.height, target.height, options.spring, dt)
        current.height = p
        velocity.height = v
        if (Math.abs(target.height - p) > 0.25 || Math.abs(v) > 8)
          moving = true
        else
          current.height = target.height
      }
      if (moving) {
        applySize()
        return true
      }
      clearSize()
      return false
    })

    const syncTarget = () => {
      const next = measure()
      const changed = (options.width && Math.abs(next.width - target.width) >= 0.5)
        || (options.height && Math.abs(next.height - target.height) >= 0.5)
      if (!changed)
        return
      if (!loop.running())
        current = { ...target }
      target = next
      applySize()
      loop.start()
    }

    let observer: ResizeObserver | null = null
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncTarget)
      observer.observe(inner)
    }

    return () => {
      loop.stop()
      observer?.disconnect()
      clearSize()
    }
  }, [outerRef, innerRef, shouldRun, options.width, options.height, options.spring.stiffness, options.spring.damping, options.spring.mass])
}

/**
 * Utility to merge CSS variable records with `CSSProperties` cleanly under strict TypeScript.
 */
export function cssVars(vars: Record<string, string | number | undefined>, extra?: CSSProperties): CSSProperties {
  return { ...(vars as CSSProperties), ...extra }
}

/** Deterministic PRNG for visual fields and wave delays (zero render-time Math.random). */
export function hashSeed(input: string): number {
  let seed = 2166136261
  for (let i = 0; i < input.length; i++)
    seed = Math.imul(seed ^ input.charCodeAt(i), 16777619)
  return seed >>> 0
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value))
    return min
  return Math.min(max, Math.max(min, value))
}
