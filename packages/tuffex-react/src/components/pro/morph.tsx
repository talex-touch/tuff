import type { CSSProperties, ElementType, HTMLAttributes, ReactNode } from 'react'
import { createFrameLoop, hasDocument, hasWindow, stepSpring } from '@talex-touch/tuffex-core'
import {
  Component,
  forwardRef,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { cn, mergeRefs, toCssUnit } from '../../utils/cn'

/** A named spring: `snappy` (the default), `smooth` or `bouncy`. */
export type TxMorphSpringPreset = 'snappy' | 'smooth' | 'bouncy'

/** A spring of your own; a missing field, or one that is not a positive number, keeps the `snappy` value. */
export interface TxMorphSpringConfig {
  stiffness?: number
  damping?: number
  mass?: number
}

/** A preset name, or a spring of your own. */
export type TxMorphSpring = TxMorphSpringPreset | TxMorphSpringConfig

export interface TxMorphProps extends HTMLAttributes<HTMLElement> {
  /**
   * Changing it swaps the content: the old content leaves with a short blur, the new one enters a
   * beat later, and the shape springs to the new size. Content that changes without a new key
   * still resizes the shape.
   */
  morphKey?: string | number
  /** Corner radius of the shape, px or a CSS length. Eases with the size. */
  radius?: number | string
  /** Fill of the shape. Eases only across a change, so hover rules stay immediate. */
  fill?: string
  /**
   * Space between the shape's edge and its content, px or a CSS length. Inner corners stay
   * concentric with `calc(var(--tx-morph-radius) - var(--tx-morph-inset))`.
   */
  inset?: number | string
  /** The spring behind the size and the radius. @default 'snappy' */
  spring?: TxMorphSpring
  /**
   * Spring the width. Off, the shape is block-level, takes the width its layout gives it, and only
   * the height morphs. @default true
   */
  width?: boolean
  /** Spring the height. @default true */
  height?: boolean
  /** Element the shape renders as. @default 'div' */
  tag?: ElementType
  /** The size landed and the shape is `auto` again. */
  onSettle?: () => void
}

// ---------------------------------------------------------------------------
// Spring timing: liquid's presets and `resolveTransition`, compiled to CSS.
// ---------------------------------------------------------------------------

type FullSpring = Required<TxMorphSpringConfig>

const SPRING_PRESETS: Record<TxMorphSpringPreset, FullSpring> = {
  snappy: { stiffness: 480, damping: 34, mass: 1 },
  smooth: { stiffness: 190, damping: 26, mass: 1 },
  bouncy: { stiffness: 320, damping: 17, mass: 1 },
}

/** The step the CSS curve is sampled with, the same as the frame spring's substep. */
const CURVE_DT = 1 / 240

interface SpringCurve {
  duration: number
  values: number[]
  overshoots: boolean
}

function simulateSpring(c: FullSpring): SpringCurve {
  let x = 0
  let v = 0
  let t = 0
  let settledAt = -1
  let max = 0
  const xs: number[] = [0]
  while (t < 10) {
    const a = (-c.stiffness * (x - 1) - c.damping * v) / c.mass
    v += a * CURVE_DT
    x += v * CURVE_DT
    t += CURVE_DT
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
  const lastIdx = Math.min(xs.length - 1, duration / CURVE_DT)
  const values: number[] = []
  for (let i = 0; i <= n; i++) {
    const idx = Math.min(xs.length - 1, Math.round((i / n) * lastIdx))
    values.push(Math.round((xs[idx] ?? 1) * 1e4) / 1e4)
  }
  values[values.length - 1] = 1
  return { duration, values, overshoots: max > 1.001 }
}

interface MorphTiming {
  /** ms */
  duration: number
  /** CSS timing function */
  easing: string
}

const timingCache = new Map<string, MorphTiming>()

/**
 * The spring as a CSS transition: its settle time, and its curve as `linear()`, or a cubic-bezier
 * stand-in where `linear()` is not supported. Reduced motion has no duration at all.
 */
function resolveTiming(config: TxMorphSpringConfig, reduced: boolean, linear: boolean): MorphTiming {
  if (reduced)
    return { duration: 0, easing: 'linear' }
  const spring: FullSpring = { stiffness: 300, damping: 24, mass: 1, ...config }
  const key = `${spring.stiffness}/${spring.damping}/${spring.mass}/${linear}`
  let timing = timingCache.get(key)
  if (!timing) {
    const curve = simulateSpring(spring)
    let easing = `linear(${curve.values.join(', ')})`
    if (!linear)
      easing = curve.overshoots ? 'cubic-bezier(0.34, 1.56, 0.64, 1)' : 'cubic-bezier(0.22, 1, 0.36, 1)'
    timing = { duration: Math.round(curve.duration * 1000), easing }
    timingCache.set(key, timing)
  }
  return timing
}

function supportsLinearEasing(): boolean {
  return typeof CSS !== 'undefined'
    && typeof CSS.supports === 'function'
    && CSS.supports('transition-timing-function', 'linear(0, 1)')
}

/** A spring field it can settle with: zero, negative or non-numeric values keep the preset's. */
function settlingField(value: number | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/** One spring for both halves: the size integrates it frame by frame, the radius runs it as CSS. */
function springConfigOf(spring: TxMorphSpring): FullSpring {
  const snappy = SPRING_PRESETS.snappy
  if (typeof spring === 'string') {
    const preset = SPRING_PRESETS[spring] ?? snappy
    return { stiffness: preset.stiffness, damping: preset.damping, mass: preset.mass }
  }
  // Without stiffness the box never moves, without damping it never stops: either way the loop
  // would run forever with the old size pinned.
  return {
    stiffness: settlingField(spring.stiffness, snappy.stiffness),
    damping: settlingField(spring.damping, snappy.damping),
    mass: settlingField(spring.mass, snappy.mass),
  }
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

/** `false` on the server and in the hydrating render, `true` on every other client render. */
function useIsClient(): boolean {
  return useSyncExternalStore(subscribeNothing, clientSnapshot, serverSnapshot)
}

const useIsoLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

/** The reduced-motion preference, read once mounted and followed after that. */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false)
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

// ---------------------------------------------------------------------------
// The size half: a box that follows its content's natural size on a frame
// spring instead of jumping to it (the port of `useMorphBox`).
// ---------------------------------------------------------------------------

const SETTLE_DISTANCE = 0.25
const SETTLE_SPEED = 8
const MIN_CHANGE = 0.5

type Axis = 'width' | 'height'
const AXES: Axis[] = ['width', 'height']

interface Size {
  width: number
  height: number
}

/** The box's padding and border, and whether an inline size leaves them out. */
interface Chrome extends Size {
  contentBox: boolean
}

function chromeOf(el: HTMLElement): Chrome {
  const style = window.getComputedStyle(el)
  const px = (value: string): number => Number.parseFloat(value) || 0
  return {
    width: px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth),
    height: px(style.paddingTop) + px(style.paddingBottom) + px(style.borderTopWidth) + px(style.borderBottomWidth),
    contentBox: style.boxSizing !== 'border-box',
  }
}

/** Layout size, never the transformed one: a scaled ancestor must not leak into inline px. */
function measure(el: HTMLElement, entry?: ResizeObserverEntry): Size {
  const box = entry?.borderBoxSize?.[0]
  if (box)
    return { width: box.inlineSize, height: box.blockSize }
  return { width: el.offsetWidth, height: el.offsetHeight }
}

interface MorphBoxOptions {
  width: boolean
  height: boolean
  spring: FullSpring
  reduced: boolean
  onSettle?: () => void
}

interface MorphBox {
  subscribe: (listener: () => void) => () => void
  isMorphing: () => boolean
  /** Start over from rest and watch the content. */
  observe: () => void
  /** Land on the content's size now, dropping any motion. */
  land: () => void
  dispose: () => void
}

/**
 * The content holds what the box shows at its own natural size; the box is the shape around it. A
 * ResizeObserver on the content fires after layout and before paint, so the box is pinned at the
 * size it visibly had before the new one can show, then springs to the new one. A change
 * mid-flight only moves the target; position and velocity carry over. Once both axes settle the
 * inline size is cleared and the box is `auto` again.
 */
function createMorphBox(
  getBox: () => HTMLElement | null,
  getContent: () => HTMLElement | null,
  getOptions: () => MorphBoxOptions,
): MorphBox {
  const listeners = new Set<() => void>()
  let morphing = false
  let observer: ResizeObserver | null = null
  /** The content's size at the last observation; the box rests at this plus `chrome`. */
  let natural: Size | null = null
  let chrome: Chrome = { width: 0, height: 0, contentBox: false }
  const position: Size = { width: 0, height: 0 }
  const velocity: Size = { width: 0, height: 0 }
  const target: Size = { width: 0, height: 0 }

  function setMorphing(next: boolean): void {
    if (morphing === next)
      return
    morphing = next
    for (const listener of listeners)
      listener()
  }

  function animates(axis: Axis): boolean {
    const options = getOptions()
    return (axis === 'width' ? options.width : options.height) !== false
  }

  function write(): void {
    const el = getBox()
    if (!el)
      return
    // `position` is the border box; a content-box box takes its size without the chrome.
    for (const axis of AXES)
      el.style[axis] = animates(axis) ? `${position[axis] - (chrome.contentBox ? chrome[axis] : 0)}px` : ''
  }

  const loop = createFrameLoop(step, { firstStep: 1 / 60 })

  function land(): void {
    loop.stop()
    const el = getBox()
    if (el) {
      el.style.width = ''
      el.style.height = ''
    }
    velocity.width = 0
    velocity.height = 0
    if (morphing) {
      setMorphing(false)
      getOptions().onSettle?.()
    }
  }

  function step(dt: number): boolean {
    const spring = getOptions().spring
    let settled = true
    for (const axis of AXES) {
      if (!animates(axis))
        continue
      const [p, v] = stepSpring(position[axis], velocity[axis], target[axis], spring, dt)
      position[axis] = p
      velocity[axis] = v
      if (Math.abs(p - target[axis]) > SETTLE_DISTANCE || Math.abs(v) > SETTLE_SPEED)
        settled = false
    }
    if (settled) {
      land()
      return false
    }
    write()
    return true
  }

  function onResize(entry?: ResizeObserverEntry): void {
    const el = getBox()
    const inner = getContent()
    if (!el || !inner)
      return
    const next = measure(inner, entry)
    const previous = natural
    const restChrome = chrome
    natural = next
    chrome = chromeOf(el)
    // The first sighting has nothing to come from, and neither does content that had no size yet
    // (mounted hidden, or before its first layout): it must appear at its size, not grow out of
    // nothing. Reduced motion lets the box follow its content as plain layout would.
    if (!previous || (previous.width === 0 && previous.height === 0) || getOptions().reduced) {
      land()
      return
    }
    const changed = AXES.some(axis => animates(axis) && Math.abs(next[axis] - previous[axis]) >= MIN_CHANGE)
    if (!changed && !morphing)
      return

    target.width = next.width + chrome.width
    target.height = next.height + chrome.height
    if (!morphing) {
      // At rest the box sat exactly at its content's previous size inside the chrome it had then:
      // start there, and pin it before this frame paints.
      position.width = previous.width + restChrome.width
      position.height = previous.height + restChrome.height
      velocity.width = 0
      velocity.height = 0
      setMorphing(true)
      write()
    }
    if (hasWindow())
      loop.start()
  }

  return {
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    isMorphing: () => morphing,
    observe() {
      observer?.disconnect()
      observer = null
      natural = null
      land()
      const inner = getContent()
      if (!inner || typeof ResizeObserver === 'undefined')
        return
      observer = new ResizeObserver((entries) => {
        const entry = entries.find(item => item.target === getContent())
        if (entry)
          onResize(entry)
      })
      observer.observe(inner)
      onResize()
    },
    land,
    dispose() {
      observer?.disconnect()
      observer = null
      loop.stop()
    },
  }
}

// ---------------------------------------------------------------------------
// The swap: Vue's <Transition name="tx-morph-swap">, class for class.
// ---------------------------------------------------------------------------

const SWAP = 'tx-morph-swap'

/** Two frames on: the first paints the `*-from` classes, the second swaps them for `*-to`. */
function nextFrame(callback: () => void): () => void {
  if (!hasWindow() || typeof window.requestAnimationFrame !== 'function') {
    const timer = setTimeout(callback, 32)
    return () => clearTimeout(timer)
  }
  let cancelled = false
  let id = window.requestAnimationFrame(() => {
    if (!cancelled)
      id = window.requestAnimationFrame(callback)
  })
  return () => {
    cancelled = true
    window.cancelAnimationFrame(id)
  }
}

/** A computed duration or delay in ms. Browsers report seconds (`0.18s`); some engines echo `ms`. */
function toMs(value: string): number {
  const text = value.trim()
  if (!text || text === 'auto')
    return 0
  const amount = Number.parseFloat(text.replace(',', '.'))
  if (!Number.isFinite(amount))
    return 0
  return text.endsWith('ms') ? amount : amount * 1000
}

function longestTimeout(delays: string[], durations: string[]): number {
  let longest = 0
  durations.forEach((duration, index) => {
    const delay = delays.length ? delays[index % delays.length] ?? '' : ''
    longest = Math.max(longest, toMs(duration) + toMs(delay))
  })
  return longest
}

/**
 * Resolve once the element's transition (or animation) has run: on its last end event, or one
 * millisecond past the longest duration + delay. Without one it resolves at once. Returns a detach.
 */
function whenTransitionEnds(el: Element, resolve: () => void): () => void {
  const styles = window.getComputedStyle(el)
  const list = (value: string | undefined): string[] => (value || '').split(', ')
  const transitionDurations = list(styles.transitionDuration)
  const transitionTimeout = longestTimeout(list(styles.transitionDelay), transitionDurations)
  const animationDurations = list(styles.animationDuration)
  const animationTimeout = longestTimeout(list(styles.animationDelay), animationDurations)
  const timeout = Math.max(transitionTimeout, animationTimeout)
  if (timeout <= 0) {
    resolve()
    return noop
  }
  const isTransition = transitionTimeout > animationTimeout
  const endEvent = isTransition ? 'transitionend' : 'animationend'
  const propCount = isTransition ? transitionDurations.length : animationDurations.length
  let ended = 0
  let settled = false
  let timer: ReturnType<typeof setTimeout> | undefined

  function detach(): void {
    settled = true
    clearTimeout(timer)
    el.removeEventListener(endEvent, onEnd)
  }

  function finish(): void {
    if (settled)
      return
    detach()
    resolve()
  }

  function onEnd(event: Event): void {
    if (event.target === el && ++ended >= propCount)
      finish()
  }

  timer = setTimeout(() => {
    if (ended < propCount)
      finish()
  }, timeout + 1)
  el.addEventListener(endEvent, onEnd)
  return detach
}

/** Reading layout flushes styles, so a class added before it is in effect before one added after. */
function forceReflow(): number {
  return hasDocument() ? document.body?.offsetHeight ?? 0 : 0
}

interface SwapRecord {
  el: HTMLElement
  /** The swap classes the layer should carry; put back after React rewrites `className`. */
  classes: Set<string>
  phase: 'enter' | 'leave' | 'left' | null
  /** Bumped by every halt, so a frame or an end listener of an earlier run does nothing. */
  token: number
  cancelFrame: () => void
  cancelEnd: () => void
}

function createRecord(el: HTMLElement): SwapRecord {
  return { el, classes: new Set(), phase: null, token: 0, cancelFrame: noop, cancelEnd: noop }
}

function addClass(record: SwapRecord, name: string): void {
  record.classes.add(name)
  record.el.classList.add(name)
}

function removeClass(record: SwapRecord, name: string): void {
  record.classes.delete(name)
  record.el.classList.remove(name)
}

function haltRecord(record: SwapRecord): void {
  record.token += 1
  record.cancelFrame()
  record.cancelEnd()
  record.cancelFrame = noop
  record.cancelEnd = noop
}

function clearClasses(record: SwapRecord): void {
  for (const name of record.classes)
    record.el.classList.remove(name)
  record.classes.clear()
}

function restoreClasses(record: SwapRecord): void {
  for (const name of record.classes)
    record.el.classList.add(name)
}

function runEnter(record: SwapRecord): void {
  haltRecord(record)
  const token = record.token
  record.phase = 'enter'
  addClass(record, `${SWAP}-enter-from`)
  addClass(record, `${SWAP}-enter-active`)
  record.cancelFrame = nextFrame(() => {
    if (record.token !== token)
      return
    record.cancelFrame = noop
    removeClass(record, `${SWAP}-enter-from`)
    addClass(record, `${SWAP}-enter-to`)
    record.cancelEnd = whenTransitionEnds(record.el, () => {
      if (record.token !== token)
        return
      record.cancelEnd = noop
      removeClass(record, `${SWAP}-enter-to`)
      removeClass(record, `${SWAP}-enter-active`)
      record.phase = null
    })
  })
}

function runLeave(record: SwapRecord, onLeft: () => void): void {
  const enterCancelled = record.phase === 'enter'
  haltRecord(record)
  if (enterCancelled) {
    removeClass(record, `${SWAP}-enter-from`)
    removeClass(record, `${SWAP}-enter-to`)
    removeClass(record, `${SWAP}-enter-active`)
  }
  const token = record.token
  record.phase = 'leave'
  addClass(record, `${SWAP}-leave-from`)
  if (enterCancelled) {
    // As Vue does for an interrupted enter: the leave transition is on before the reflow.
    addClass(record, `${SWAP}-leave-active`)
    forceReflow()
  }
  else {
    forceReflow()
    addClass(record, `${SWAP}-leave-active`)
  }
  record.cancelFrame = nextFrame(() => {
    if (record.token !== token)
      return
    record.cancelFrame = noop
    removeClass(record, `${SWAP}-leave-from`)
    addClass(record, `${SWAP}-leave-to`)
    record.cancelEnd = whenTransitionEnds(record.el, () => {
      if (record.token !== token)
        return
      record.cancelEnd = noop
      // The leave classes stay on: the layer keeps its `-leave-to` look until React removes it.
      record.phase = 'left'
      onLeft()
    })
  })
}

/**
 * The leaving content keeps the size it had and steps out of flow, centred in the shape, so the
 * content box measures only what is arriving and the shape starts towards it in the same frame.
 * It is inert while it fades.
 */
function pinLeaving(el: HTMLElement, size: Size | undefined): void {
  const pinned = size ?? { width: el.offsetWidth, height: el.offsetHeight }
  el.style.width = `${pinned.width}px`
  el.style.height = `${pinned.height}px`
  el.setAttribute('inert', '')
  el.setAttribute('aria-hidden', 'true')
}

interface MorphLayer {
  id: number
  morphKey: string | number | undefined
  children: ReactNode
  leaving: boolean
}

/**
 * The layers to render. A new key sends the shown layer out with what it last showed and adds a
 * layer for the new content; a layer still leaving under the key that comes back goes at once, as
 * Vue drops a leaving node whose key returns.
 */
function deriveLayers(committed: MorphLayer[] | null, morphKey: string | number | undefined, children: ReactNode): MorphLayer[] {
  if (!committed)
    return [{ id: 0, morphKey, children, leaving: false }]
  const shown = committed.find(layer => !layer.leaving)
  if (shown && Object.is(shown.morphKey, morphKey))
    return committed.map(layer => (layer === shown ? { ...layer, children } : layer))
  const nextId = committed.reduce((max, layer) => Math.max(max, layer.id), -1) + 1
  const kept = committed
    .filter(layer => !(layer.leaving && Object.is(layer.morphKey, morphKey)))
    .map(layer => (layer === shown ? { ...layer, leaving: true } : layer))
  return [...kept, { id: nextId, morphKey, children, leaving: false }]
}

interface LeaveProbeProps {
  layers: MorphLayer[]
  elements: Map<number, HTMLElement>
  sizes: Map<number, Size>
}

/**
 * Measures each layer that starts leaving in this commit before React touches the DOM, while it is
 * still the only layer in flow: the size Vue's `onBeforeLeave` reads before the new layer goes in.
 */
class MorphLeaveProbe extends Component<LeaveProbeProps> {
  getSnapshotBeforeUpdate(previous: Readonly<LeaveProbeProps>): null {
    const wasLeaving = new Set(previous.layers.filter(layer => layer.leaving).map(layer => layer.id))
    for (const layer of this.props.layers) {
      if (!layer.leaving || wasLeaving.has(layer.id))
        continue
      const el = this.props.elements.get(layer.id)
      if (el)
        this.props.sizes.set(layer.id, { width: el.offsetWidth, height: el.offsetHeight })
    }
    return null
  }

  // Required next to getSnapshotBeforeUpdate; the sizes are read by TxMorph's own effect.
  componentDidUpdate(): void {}

  render(): null {
    return null
  }
}

const ENTER_CLASSES = `${SWAP}-enter-from ${SWAP}-enter-active`

/**
 * One shape, never cut: a box that springs to its content's size while the content cross-fades
 * on a new `morphKey`, and whose radius and fill ease on the same spring.
 */
export const TxMorph = forwardRef<HTMLElement, TxMorphProps>((
  {
    morphKey,
    radius,
    fill,
    inset,
    spring = 'snappy',
    width = true,
    height = true,
    tag = 'div',
    onSettle,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const isClient = useIsClient()
  const reduced = useReducedMotion()
  const boxRef = useRef<HTMLElement | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const mergedRef = useMemo(() => mergeRefs<HTMLElement>(ref, boxRef), [ref])

  const springConfig = springConfigOf(spring)
  const timing = resolveTiming(springConfig, reduced, isClient && supportsLinearEasing())

  const optionsRef = useRef<MorphBoxOptions>({ width, height, spring: springConfig, reduced, onSettle })
  const [box] = useState(() => createMorphBox(() => boxRef.current, () => contentRef.current, () => optionsRef.current))
  const morphing = useSyncExternalStore(box.subscribe, box.isMorphing, serverSnapshot)

  useIsoLayoutEffect(() => {
    optionsRef.current = { width, height, spring: springConfig, reduced, onSettle }
  })

  useIsoLayoutEffect(() => {
    box.observe()
    return () => box.dispose()
  }, [box])

  useIsoLayoutEffect(() => {
    if (reduced)
      box.land()
  }, [box, reduced])

  // Radius and fill ease only across a change: the class opens the window in the same commit as
  // the new values, and a timer closes it once the curve has run, so hover rules stay instant.
  const [shape, setShape] = useState(() => ({ radius, fill, morphKey, epoch: 0 }))
  if (!Object.is(shape.radius, radius) || !Object.is(shape.fill, fill) || !Object.is(shape.morphKey, morphKey))
    setShape({ radius, fill, morphKey, epoch: shape.epoch + 1 })
  const [closedEpoch, setClosedEpoch] = useState(0)
  const changing = shape.epoch !== closedEpoch
  const changeWindow = timing.duration + 60

  useEffect(() => {
    const epoch = shape.epoch
    if (epoch === 0)
      return
    // Closing a window that is already closed is a no-op, so a new duration alone changes nothing.
    const timer = setTimeout(() => setClosedEpoch(epoch), changeWindow)
    return () => clearTimeout(timer)
  }, [shape.epoch, changeWindow])

  const [, setVersion] = useState(0)
  const [layerElements] = useState(() => new Map<number, HTMLElement>())
  const [layerRefs] = useState(() => new Map<number, (el: HTMLElement | null) => void>())
  const [records] = useState(() => new Map<number, SwapRecord>())
  const [leaveSizes] = useState(() => new Map<number, Size>())
  /** The layers of the last commit, leaving ones included. */
  const layersRef = useRef<MorphLayer[] | null>(null)
  const mountedRef = useRef(false)

  const committed = layersRef.current
  const layers = deriveLayers(committed, morphKey, children)
  const known = committed ? new Set(committed.map(layer => layer.id)) : null

  function layerRef(id: number): (el: HTMLElement | null) => void {
    let callback = layerRefs.get(id)
    if (!callback) {
      callback = (el: HTMLElement | null) => {
        if (el)
          layerElements.set(id, el)
        else
          layerElements.delete(id)
      }
      layerRefs.set(id, callback)
    }
    return callback
  }

  function finishLeave(id: number): void {
    const latest = layersRef.current
    if (latest)
      layersRef.current = latest.filter(layer => layer.id !== id)
    setVersion(version => version + 1)
  }

  useIsoLayoutEffect(() => () => {
    for (const record of records.values()) {
      haltRecord(record)
      clearClasses(record)
    }
    records.clear()
    mountedRef.current = false
  }, [records])

  useIsoLayoutEffect(() => {
    const first = !mountedRef.current
    mountedRef.current = true
    layersRef.current = layers

    const live = new Set<number>()
    const dropped = new Set<number>()
    for (const layer of layers) {
      live.add(layer.id)
      const el = layerElements.get(layer.id)
      let record = records.get(layer.id)
      if (record && record.el !== el) {
        haltRecord(record)
        records.delete(layer.id)
        record = undefined
      }
      if (!el) {
        if (layer.leaving)
          dropped.add(layer.id)
        continue
      }
      if (!record) {
        record = createRecord(el)
        records.set(layer.id, record)
        // The first content is shown as it is, like a <Transition> without `appear`.
        if (!layer.leaving && !first)
          runEnter(record)
      }
      if (layer.leaving) {
        if (record.phase === 'left') {
          dropped.add(layer.id)
          continue
        }
        if (record.phase !== 'leave') {
          const id = layer.id
          pinLeaving(el, leaveSizes.get(id))
          runLeave(record, () => finishLeave(id))
        }
      }
      restoreClasses(record)
    }

    for (const [id, record] of records) {
      if (live.has(id))
        continue
      haltRecord(record)
      records.delete(id)
    }
    for (const id of layerRefs.keys()) {
      if (!live.has(id))
        layerRefs.delete(id)
    }
    leaveSizes.clear()
    if (dropped.size) {
      layersRef.current = layers.filter(layer => !dropped.has(layer.id))
      setVersion(version => version + 1)
    }
  })

  const RootTag = tag
  const vars: Record<string, string> = {}
  const radiusValue = toCssUnit(radius)
  if (radiusValue)
    vars['--tx-morph-radius'] = radiusValue
  if (fill)
    vars['--tx-morph-fill'] = fill
  const insetValue = toCssUnit(inset)
  if (insetValue)
    vars['--tx-morph-inset'] = insetValue
  vars['--tx-morph-duration'] = `${timing.duration}ms`
  vars['--tx-morph-easing'] = timing.easing

  return (
    <RootTag
      ref={mergedRef}
      {...rest}
      className={cn('tx-morph', { 'is-morphing': morphing || changing, 'is-fluid': !width }, className)}
      style={{ ...vars, ...style } as CSSProperties}
    >
      <div ref={contentRef} className="tx-morph__content">
        {layers.map(layer => (
          <div
            key={layer.id}
            ref={layerRef(layer.id)}
            // New content goes in with its enter classes on, so it never paints un-entered.
            className={cn('tx-morph__layer', isClient && known !== null && !layer.leaving && !known.has(layer.id) && ENTER_CLASSES)}
          >
            {layer.children}
          </div>
        ))}
      </div>
      <MorphLeaveProbe layers={layers} elements={layerElements} sizes={leaveSizes} />
    </RootTag>
  )
})
TxMorph.displayName = 'TxMorph'
