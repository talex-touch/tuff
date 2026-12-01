import type { Attributes, CSSProperties, ElementType, HTMLAttributes, ReactElement, ReactNode, Ref } from 'react'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import {
  Children,
  cloneElement,
  forwardRef,
  Fragment,
  isValidElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'
import { cn } from '../../utils/cn'

/** Timing function of the enter and leave transitions. */
export type TxStaggerEasing = 'ease' | 'ease-in' | 'ease-out' | 'ease-in-out' | 'linear'

export interface TxStaggerProps extends HTMLAttributes<HTMLElement> {
  /** Element the list renders as. @default 'div' */
  tag?: ElementType
  /** Run the enter transition on the items present at mount. @default true */
  appear?: boolean
  /** Prefix of the transition classes (`<name>-enter-from`, `<name>-leave-to`, …). @default 'tx-stagger' */
  name?: string
  /** Transition duration of each item, ms. @default 180 */
  duration?: number
  /** Delay added per item index, ms. @default 24 */
  delayStep?: number
  /** Delay before the first item, ms. @default 0 */
  delayBase?: number
  /** @default 'ease-out' */
  easing?: TxStaggerEasing
  /** An item is about to enter (appear included); its enter classes go on next. */
  onBeforeEnter?: (el: Element) => void
  /** An item's enter transition finished. */
  onAfterEnter?: (el: Element) => void
  /** An item started leaving before its enter transition finished. */
  onEnterCancelled?: (el: Element) => void
  /** An item is about to leave; its leave classes go on next. */
  onBeforeLeave?: (el: Element) => void
  /** An item finished leaving and is out of the DOM. */
  onAfterLeave?: (el: Element) => void
}

// ---------------------------------------------------------------------------
// The CSS-class protocol of Vue's <Transition>: the same classes, on the same
// frames, ended by the same transitionend / animationend bookkeeping.
// ---------------------------------------------------------------------------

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

/**
 * `false` on the server and in the hydrating render, `true` on every other client render. Enter
 * classes rendered into the markup are gated on it, so hydration sees what the server sent.
 */
function useIsClient(): boolean {
  return useSyncExternalStore(subscribeNothing, clientSnapshot, serverSnapshot)
}

const useIsoLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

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

/** The longest duration + delay; a shorter delay list repeats, as in CSS. */
function longestTimeout(delays: string[], durations: string[]): number {
  let longest = 0
  durations.forEach((duration, index) => {
    const delay = delays.length ? delays[index % delays.length] ?? '' : ''
    longest = Math.max(longest, toMs(duration) + toMs(delay))
  })
  return longest
}

interface TransitionInfo {
  type: 'transition' | 'animation' | null
  timeout: number
  propCount: number
}

function readTransitionInfo(el: Element): TransitionInfo {
  const styles = window.getComputedStyle(el)
  const list = (value: string | undefined): string[] => (value || '').split(', ')
  const transitionDurations = list(styles.transitionDuration)
  const transitionTimeout = longestTimeout(list(styles.transitionDelay), transitionDurations)
  const animationDurations = list(styles.animationDuration)
  const animationTimeout = longestTimeout(list(styles.animationDelay), animationDurations)
  const timeout = Math.max(transitionTimeout, animationTimeout)
  if (timeout <= 0)
    return { type: null, timeout: 0, propCount: 0 }
  return transitionTimeout > animationTimeout
    ? { type: 'transition', timeout, propCount: transitionDurations.length }
    : { type: 'animation', timeout, propCount: animationDurations.length }
}

/**
 * Resolve once the element's transition (or animation) has run: on its last end event, or on a
 * timer one millisecond past the longest duration + delay, whichever comes first. Without a
 * transition it resolves at once. Returns a detach that drops the listener and the timer.
 */
function whenTransitionEnds(el: Element, resolve: () => void): () => void {
  const { type, timeout, propCount } = readTransitionInfo(el)
  if (!type) {
    resolve()
    return noop
  }
  const endEvent = `${type}end`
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

type TransitionPhase = 'enter' | 'leave' | 'left' | null

interface TransitionRecord {
  el: Element
  /** The transition classes the element should carry; put back after React rewrites `className`. */
  classes: Set<string>
  phase: TransitionPhase
  /** Bumped by every halt, so a frame or an end listener of an earlier run does nothing. */
  token: number
  cancelFrame: () => void
  cancelEnd: () => void
}

interface TransitionHooks {
  onBeforeEnter?: (el: Element) => void
  onAfterEnter?: (el: Element) => void
  onEnterCancelled?: (el: Element) => void
  onBeforeLeave?: (el: Element) => void
  onAfterLeave?: (el: Element) => void
}

function createRecord(el: Element): TransitionRecord {
  return { el, classes: new Set(), phase: null, token: 0, cancelFrame: noop, cancelEnd: noop }
}

function addClass(record: TransitionRecord, name: string): void {
  record.classes.add(name)
  record.el.classList.add(name)
}

function removeClass(record: TransitionRecord, name: string): void {
  record.classes.delete(name)
  record.el.classList.remove(name)
}

function haltRecord(record: TransitionRecord): void {
  record.token += 1
  record.cancelFrame()
  record.cancelEnd()
  record.cancelFrame = noop
  record.cancelEnd = noop
}

function clearClasses(record: TransitionRecord): void {
  for (const name of record.classes)
    record.el.classList.remove(name)
  record.classes.clear()
}

function restoreClasses(record: TransitionRecord): void {
  for (const name of record.classes)
    record.el.classList.add(name)
}

function runEnter(record: TransitionRecord, name: string, hooks: () => TransitionHooks): void {
  haltRecord(record)
  const token = record.token
  record.phase = 'enter'
  hooks().onBeforeEnter?.(record.el)
  addClass(record, `${name}-enter-from`)
  addClass(record, `${name}-enter-active`)
  record.cancelFrame = nextFrame(() => {
    if (record.token !== token)
      return
    record.cancelFrame = noop
    removeClass(record, `${name}-enter-from`)
    addClass(record, `${name}-enter-to`)
    record.cancelEnd = whenTransitionEnds(record.el, () => {
      if (record.token !== token)
        return
      record.cancelEnd = noop
      removeClass(record, `${name}-enter-to`)
      removeClass(record, `${name}-enter-active`)
      record.phase = null
      hooks().onAfterEnter?.(record.el)
    })
  })
}

/** Stop an enter that is still running. Returns whether there was one. */
function cancelEnter(record: TransitionRecord, name: string, hooks: () => TransitionHooks): boolean {
  if (record.phase !== 'enter')
    return false
  haltRecord(record)
  removeClass(record, `${name}-enter-from`)
  removeClass(record, `${name}-enter-to`)
  removeClass(record, `${name}-enter-active`)
  record.phase = null
  hooks().onEnterCancelled?.(record.el)
  return true
}

function runLeave(record: TransitionRecord, name: string, hooks: () => TransitionHooks, onLeft: () => void): void {
  const enterCancelled = cancelEnter(record, name, hooks)
  haltRecord(record)
  const token = record.token
  record.phase = 'leave'
  hooks().onBeforeLeave?.(record.el)
  addClass(record, `${name}-leave-from`)
  if (enterCancelled) {
    // As Vue does for an interrupted enter: the leave transition is on before the reflow, so the
    // element eases out from wherever its enter left it.
    addClass(record, `${name}-leave-active`)
    forceReflow()
  }
  else {
    forceReflow()
    addClass(record, `${name}-leave-active`)
  }
  record.cancelFrame = nextFrame(() => {
    if (record.token !== token)
      return
    record.cancelFrame = noop
    removeClass(record, `${name}-leave-from`)
    addClass(record, `${name}-leave-to`)
    record.cancelEnd = whenTransitionEnds(record.el, () => {
      if (record.token !== token)
        return
      record.cancelEnd = noop
      // The leave classes stay on: the element keeps its `-leave-to` look until React removes it.
      record.phase = 'left'
      onLeft()
    })
  })
}

// ---------------------------------------------------------------------------
// TxStagger
// ---------------------------------------------------------------------------

interface StaggerSlot {
  key: string
  /** A keyed element is animated; anything else (text) is passed through as it is. */
  node: ReactNode
  /** `--tx-stagger-index`. A leaving item keeps the one it had. */
  index: number
  leaving: boolean
}

interface CachedSlotRef {
  source: Ref<unknown> | undefined
  callback: (node: unknown) => void
}

/**
 * The children in render order. Arrays are flat already; a fragment is opened the way Vue opens a
 * `v-for` fragment, so the index lands on its elements rather than on the fragment.
 */
function flattenChildren(children: ReactNode, prefix = '', into: StaggerSlot[] = []): StaggerSlot[] {
  for (const child of Children.toArray(children)) {
    if (isValidElement(child) && child.type === Fragment) {
      flattenChildren((child.props as { children?: ReactNode }).children, `${prefix}${String(child.key)}/`, into)
      continue
    }
    const key = isValidElement(child) ? `${prefix}${String(child.key)}` : `${prefix}#${into.length}`
    into.push({ key, node: child, index: into.length, leaving: false })
  }
  return into
}

/**
 * Keep what is leaving where it was: each leaving item stays just before the next item that is
 * still there, and items leaving after the last survivor stay at the end.
 */
function mergeSlots(previous: StaggerSlot[], next: StaggerSlot[]): StaggerSlot[] {
  const nextKeys = new Set(next.map(slot => slot.key))
  const leavingBefore = new Map<string, StaggerSlot[]>()
  let pending: StaggerSlot[] = []
  for (const slot of previous) {
    if (nextKeys.has(slot.key)) {
      if (pending.length) {
        leavingBefore.set(slot.key, pending)
        pending = []
      }
    }
    else if (isValidElement(slot.node)) {
      pending.push(slot.leaving ? slot : { ...slot, leaving: true })
    }
  }
  const merged: StaggerSlot[] = []
  for (const slot of next) {
    const before = leavingBefore.get(slot.key)
    if (before)
      merged.push(...before)
    merged.push(slot)
  }
  merged.push(...pending)
  return merged
}

/**
 * The ref the caller put on a child. React 19 keeps it in `props.ref`; React 18 keeps it on the
 * element and, in development, puts a warning getter on `props.ref`.
 */
function getElementRef(element: ReactElement): Ref<unknown> | undefined {
  const props = element.props as { ref?: Ref<unknown> }
  const getter = Object.getOwnPropertyDescriptor(props, 'ref')?.get as { isReactWarning?: boolean } | undefined
  if (!getter?.isReactWarning && 'ref' in props)
    return props.ref
  return (element as unknown as { ref?: Ref<unknown> | null }).ref ?? undefined
}

function assignRef(ref: Ref<unknown> | undefined, value: unknown): void {
  if (typeof ref === 'function')
    ref(value)
  else if (ref)
    (ref as { current: unknown }).current = value
}

/**
 * A list whose items enter one after another: each child gets `--tx-stagger-index`, and the CSS
 * delays its enter and leave transition by `delayBase + index * delayStep`. Items that are added
 * later enter the same way; removed items run the leave transition before they go.
 *
 * Children should be keyed elements that render a DOM node and forward their ref to it; anything
 * else is shown, but not animated.
 */
export const TxStagger = forwardRef<HTMLElement, TxStaggerProps>((
  {
    tag = 'div',
    appear = true,
    name = 'tx-stagger',
    duration = 180,
    delayStep = 24,
    delayBase = 0,
    easing = 'ease-out',
    onBeforeEnter,
    onAfterEnter,
    onEnterCancelled,
    onBeforeLeave,
    onAfterLeave,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const isClient = useIsClient()
  const [, setVersion] = useState(0)
  const [elements] = useState(() => new Map<string, Element>())
  const [records] = useState(() => new Map<string, TransitionRecord>())
  const [refCache] = useState(() => new Map<string, CachedSlotRef>())
  /** The slots of the last commit, leaving items included. */
  const committedRef = useRef<StaggerSlot[] | null>(null)
  const mountedRef = useRef(false)
  const hooksRef = useRef<TransitionHooks>({})

  const committed = committedRef.current
  const current = flattenChildren(children)
  const slots = committed ? mergeSlots(committed, current) : current
  const known = committed ? new Set(committed.map(slot => slot.key)) : null

  function slotRef(key: string, element: ReactElement): (node: unknown) => void {
    const source = getElementRef(element)
    const cached = refCache.get(key)
    if (cached && cached.source === source)
      return cached.callback
    const callback = (node: unknown): void => {
      if (node instanceof Element)
        elements.set(key, node)
      else
        elements.delete(key)
      assignRef(source, node)
    }
    refCache.set(key, { source, callback })
    return callback
  }

  function finishLeave(key: string): void {
    const latest = committedRef.current
    if (latest)
      committedRef.current = latest.filter(slot => slot.key !== key || !slot.leaving)
    setVersion(version => version + 1)
  }

  useIsoLayoutEffect(() => {
    hooksRef.current = { onBeforeEnter, onAfterEnter, onEnterCancelled, onBeforeLeave, onAfterLeave }
  })

  useIsoLayoutEffect(() => () => {
    for (const record of records.values()) {
      haltRecord(record)
      clearClasses(record)
    }
    records.clear()
    mountedRef.current = false
  }, [records])

  useIsoLayoutEffect(() => {
    const hooks = (): TransitionHooks => hooksRef.current
    const first = !mountedRef.current
    mountedRef.current = true
    committedRef.current = slots

    const live = new Set<string>()
    const dropped = new Set<string>()
    const left: Element[] = []

    for (const slot of slots) {
      if (!isValidElement(slot.node))
        continue
      const key = slot.key
      live.add(key)
      const el = elements.get(key)
      let record = records.get(key)
      if (record && record.el !== el) {
        haltRecord(record)
        records.delete(key)
        record = undefined
      }
      if (!el) {
        // Nothing in the DOM to animate (a component that keeps its ref): it leaves at once.
        if (slot.leaving)
          dropped.add(key)
        continue
      }
      if (slot.leaving) {
        if (!record || record.phase === 'left') {
          dropped.add(key)
          continue
        }
        if (record.phase !== 'leave')
          runLeave(record, name, hooks, () => finishLeave(key))
      }
      else if (!record) {
        record = createRecord(el)
        records.set(key, record)
        if (!first || appear)
          runEnter(record, name, hooks)
      }
      else if (record.phase === 'leave' || record.phase === 'left') {
        // Back before it was gone. Vue removes the leaving node early and enters a new one; React
        // keeps the keyed node, so its leave ends here and it enters again.
        haltRecord(record)
        clearClasses(record)
        record.phase = null
        hooks().onAfterLeave?.(el)
        runEnter(record, name, hooks)
      }
      restoreClasses(record)
    }

    for (const [key, record] of records) {
      if (live.has(key))
        continue
      haltRecord(record)
      records.delete(key)
      if (record.phase === 'left')
        left.push(record.el)
    }
    for (const key of refCache.keys()) {
      if (!live.has(key))
        refCache.delete(key)
    }
    if (dropped.size) {
      committedRef.current = slots.filter(slot => !dropped.has(slot.key))
      setVersion(version => version + 1)
    }
    for (const el of left)
      hooks().onAfterLeave?.(el)
  })

  const enterClasses = [`${name}-enter-from`, `${name}-enter-active`]

  function renderSlot(slot: StaggerSlot): ReactNode {
    if (!isValidElement(slot.node))
      return <Fragment key={slot.key}>{slot.node}</Fragment>
    const element = slot.node as ReactElement<{ className?: string, style?: CSSProperties }>
    const overrides: Record<string, unknown> = {
      key: slot.key,
      ref: slotRef(slot.key, element),
      style: { ...element.props.style, '--tx-stagger-index': slot.index },
    }
    // A new item is inserted with its enter classes already on, so it never paints un-entered.
    // Only on the client: the server and the hydrating render send the items as they rest.
    const entering = isClient && !slot.leaving && (known ? !known.has(slot.key) : appear)
    if (entering)
      overrides.className = cn(element.props.className, ...enterClasses)
    return cloneElement(element, overrides as Partial<unknown> & Attributes)
  }

  const RootTag = tag
  const rootStyle = {
    '--tx-stagger-duration': `${duration}ms`,
    '--tx-stagger-delay-step': `${delayStep}ms`,
    '--tx-stagger-delay-base': `${delayBase}ms`,
    '--tx-stagger-easing': easing,
    ...style,
  } as CSSProperties

  return (
    <RootTag ref={ref} {...rest} className={cn('tx-stagger', className)} style={rootStyle}>
      {slots.map(renderSlot)}
    </RootTag>
  )
})
TxStagger.displayName = 'TxStagger'
