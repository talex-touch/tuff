import type { AutoResizeRounding } from '@talex-touch/tuffex-core'
import type { CSSProperties, ElementType, HTMLAttributes } from 'react'
import { createFlipController, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { cn } from '../../utils/cn'

export type TxAutoSizerWatchKey = 'rect' | 'box' | 'scroll' | 'class' | 'style' | 'attrs'

export type TxAutoSizerActionTarget = 'inner' | 'outer'

export type TxAutoSizerObserveTarget = 'inner' | 'outer' | 'both'

export type TxAutoSizerRounding = AutoResizeRounding

export interface TxAutoSizerSize {
  width: number
  height: number
}

export interface TxAutoSizerSnapshot {
  rect: { width: number, height: number }
  box: { clientWidth: number, clientHeight: number, offsetWidth: number, offsetHeight: number }
  scroll: { scrollWidth: number, scrollHeight: number }
  className: string
  style: string | null
  attrs: Record<string, string | null>
}

export type TxAutoSizerDetect = (before: TxAutoSizerSnapshot, after: TxAutoSizerSnapshot) => any

export interface TxAutoSizerActionResult {
  changedKeys: string[]
  before: TxAutoSizerSnapshot
  after: TxAutoSizerSnapshot
}

export interface TxAutoSizerActionOptions {
  watch?: TxAutoSizerWatchKey[]
  detect?: TxAutoSizerDetect
  target?: TxAutoSizerActionTarget
}

/**
 * What `action` resolves to. `before`/`after` are missing when there was no element to act on or
 * a newer `flip`/`action` took over; a custom `detect` that returns an object adds its fields.
 */
export interface TxAutoSizerActionOutcome {
  changedKeys: string[]
  before?: TxAutoSizerSnapshot
  after?: TxAutoSizerSnapshot
  /** What a custom `detect` returned, when that was not a plain object. */
  result?: unknown
  [key: string]: unknown
}

/** What the ref exposes, as the Vue component's `defineExpose` does. */
export interface TxAutoSizerHandle {
  /** Re-measures on the next frame and tweens to the new size. */
  refresh: () => Promise<void>
  /** Runs `action` and tweens the outer box from its old size to the one the action left. */
  flip: (action: () => void | Promise<void>) => Promise<void>
  /** `flip`, handing `fn` the element and reporting what changed on it. */
  action: (
    fn: (el: HTMLElement) => void | Promise<void>,
    optionsOrDetect?: TxAutoSizerActionOptions | TxAutoSizerDetect,
  ) => Promise<TxAutoSizerActionOutcome>
  /** The last measured size, or `null` before the first measure. */
  readonly size: TxAutoSizerSize | null
  focus: () => void
  readonly outerEl: HTMLElement | null
}

export interface TxAutoSizerProps extends HTMLAttributes<HTMLElement> {
  /** Outer element, the one that is sized. */
  as?: ElementType
  /** Inner element, the one that is measured. */
  innerAs?: ElementType
  /** Follow the content's width. */
  width?: boolean
  /** Follow the content's height. */
  height?: boolean
  /** Lay the box out inline-block; defaults to on when only `width` is followed. */
  inline?: boolean
  durationMs?: number
  easing?: string
  outerClass?: string
  innerClass?: string
  rounding?: TxAutoSizerRounding
  /** Measure once on mount, before anything resizes. */
  immediate?: boolean
  /** Coalesce resize notifications into one measure. */
  rafBatch?: boolean
  observeTarget?: TxAutoSizerObserveTarget
}

interface AutoSizerOptions {
  width: boolean
  height: boolean
  durationMs: number
  easing: string
  rounding: TxAutoSizerRounding
  immediate: boolean
  rafBatch: boolean
  observeTarget: TxAutoSizerObserveTarget
}

interface AutoSizerEnv {
  outer: () => HTMLElement | null
  inner: () => HTMLElement | null
  /** The committed props, read at each use as Vue's getters are (#366). */
  options: () => AutoSizerOptions
}

interface Deferred {
  promise: Promise<void>
  resolve: () => void
}

const ALL_WATCH_KEYS: TxAutoSizerWatchKey[] = ['rect', 'box', 'scroll', 'class', 'style', 'attrs']

const INNER_STYLE: CSSProperties = { display: 'flow-root' }

// Measures before paint on the client, as the Vue component's mount does. The server gets the
// no-op `useEffect`, so React 18 does not warn about a layout effect during SSR.
const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

function deferred(): Deferred {
  let resolve: () => void = () => {}
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function snapshot(el: HTMLElement, watch?: TxAutoSizerWatchKey[]): TxAutoSizerSnapshot {
  const keys = new Set(watch ?? ALL_WATCH_KEYS)

  const rect = keys.has('rect')
    ? { width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }
    : { width: 0, height: 0 }

  const box = keys.has('box')
    ? {
        clientWidth: el.clientWidth,
        clientHeight: el.clientHeight,
        offsetWidth: el.offsetWidth,
        offsetHeight: el.offsetHeight,
      }
    : { clientWidth: 0, clientHeight: 0, offsetWidth: 0, offsetHeight: 0 }

  const scroll = keys.has('scroll')
    ? { scrollWidth: el.scrollWidth, scrollHeight: el.scrollHeight }
    : { scrollWidth: 0, scrollHeight: 0 }

  const className = keys.has('class') ? el.className : ''
  const style = keys.has('style') ? el.getAttribute('style') : null

  const attrs: Record<string, string | null> = {}
  if (keys.has('attrs')) {
    for (const name of el.getAttributeNames()) {
      if (name === 'style' || name === 'class')
        continue
      attrs[name] = el.getAttribute(name)
    }
  }

  return { rect, box, scroll, className, style, attrs }
}

function defaultDetect(before: TxAutoSizerSnapshot, after: TxAutoSizerSnapshot): TxAutoSizerActionResult {
  const changedKeys: string[] = []

  if (before.rect.width !== after.rect.width || before.rect.height !== after.rect.height)
    changedKeys.push('rect')

  if (
    before.box.clientWidth !== after.box.clientWidth
    || before.box.clientHeight !== after.box.clientHeight
    || before.box.offsetWidth !== after.box.offsetWidth
    || before.box.offsetHeight !== after.box.offsetHeight
  ) {
    changedKeys.push('box')
  }

  if (before.scroll.scrollWidth !== after.scroll.scrollWidth || before.scroll.scrollHeight !== after.scroll.scrollHeight)
    changedKeys.push('scroll')

  if (before.className !== after.className)
    changedKeys.push('class')

  if (before.style !== after.style)
    changedKeys.push('style')

  const beforeKeys = Object.keys(before.attrs)
  if (beforeKeys.length !== Object.keys(after.attrs).length)
    changedKeys.push('attrs')
  else if (beforeKeys.some(key => before.attrs[key] !== after.attrs[key]))
    changedKeys.push('attrs')

  return { changedKeys, before, after }
}

function resolveOptions(optionsOrDetect?: TxAutoSizerActionOptions | TxAutoSizerDetect): TxAutoSizerActionOptions {
  if (typeof optionsOrDetect === 'function')
    return { detect: optionsOrDetect }
  return {
    watch: optionsOrDetect?.watch,
    detect: optionsOrDetect?.detect,
    target: optionsOrDetect?.target,
  }
}

function measureBox(el: HTMLElement): TxAutoSizerSize {
  const rect = el.getBoundingClientRect()
  const ow = el.offsetWidth
  const oh = el.offsetHeight
  // When an ancestor CSS transform (such as a popover open scale animation) is active,
  // getBoundingClientRect() returns the transformed box while offsetWidth/offsetHeight reflects
  // the untransformed layout size. Keep rect when unscaled so subpixel rounding stays exact.
  const width = ow > 0 && Math.abs(rect.width - ow) > 1 ? ow : rect.width
  const height = oh > 0 && Math.abs(rect.height - oh) > 1 ? oh : rect.height
  return { width, height }
}

/**
 * tuffex's `useAutoResize`, fixed to the options TxAutoSizer gives it: the outer element is sized,
 * a change tweens with WAAPI where the element has it and a CSS transition otherwise, and the
 * inline size is cleared once the tween ends.
 */
function createAutoResize(env: AutoSizerEnv) {
  let size: TxAutoSizerSize | null = null
  let enabled = true
  let observer: ResizeObserver | null = null
  let observed: HTMLElement[] = []
  let frameId: number | null = null
  let frame: Deferred | null = null
  let microtask: Deferred | null = null
  let activeApplyCleanup: ((resume?: boolean) => void) | null = null

  function round(value: number): number {
    switch (env.options().rounding) {
      case 'none':
        return value
      case 'round':
        return Math.round(value)
      case 'floor':
        return Math.floor(value)
      case 'ceil':
      default:
        return Math.ceil(value)
    }
  }

  function computeMeasuredSize(inner: HTMLElement, styleEl: HTMLElement): TxAutoSizerSize {
    const box = measureBox(inner)
    let extraWidth = 0
    let extraHeight = 0
    if (styleEl !== inner) {
      const computed = getComputedStyle(styleEl)
      if (computed.boxSizing === 'border-box') {
        const px = Number.parseFloat(computed.paddingLeft) + Number.parseFloat(computed.paddingRight)
        const py = Number.parseFloat(computed.paddingTop) + Number.parseFloat(computed.paddingBottom)
        const bx = Number.parseFloat(computed.borderLeftWidth) + Number.parseFloat(computed.borderRightWidth)
        const by = Number.parseFloat(computed.borderTopWidth) + Number.parseFloat(computed.borderBottomWidth)
        extraWidth = (Number.isFinite(px) ? px : 0) + (Number.isFinite(bx) ? bx : 0)
        extraHeight = (Number.isFinite(py) ? py : 0) + (Number.isFinite(by) ? by : 0)
      }
    }
    return { width: round(box.width + extraWidth), height: round(box.height + extraHeight) }
  }

  function targets(): HTMLElement[] {
    const outer = env.outer()
    const inner = env.inner()
    const list: HTMLElement[] = []
    const observeTarget = env.options().observeTarget
    if (observeTarget === 'inner') {
      if (inner)
        list.push(inner)
    }
    else if (observeTarget === 'outer') {
      if (outer)
        list.push(outer)
    }
    else {
      if (inner)
        list.push(inner)
      if (outer && outer !== inner)
        list.push(outer)
    }
    return list
  }

  function pauseObserver() {
    observer?.disconnect()
    observer = null
    observed = []
  }

  function start() {
    if (observer)
      return
    const list = targets()
    if (list.length === 0 || typeof ResizeObserver === 'undefined')
      return
    const next = new ResizeObserver(() => {
      void schedule(false)
    })
    for (const target of list)
      next.observe(target)
    observer = next
    observed = list
  }

  function resumeObserver() {
    if (enabled)
      start()
  }

  /** Re-observes after a new `as`/`innerAs` replaced an element or `observeTarget` changed. */
  function sync() {
    if (!observer)
      return
    const list = targets()
    if (list.length === observed.length && list.every((target, index) => target === observed[index]))
      return
    pauseObserver()
    start()
  }

  function apply(prev: TxAutoSizerSize | null, next: TxAutoSizerSize, styleEl: HTMLElement) {
    const options = env.options()

    let interruptedFrom: TxAutoSizerSize | null = null
    if (activeApplyCleanup) {
      const liveBox = measureBox(styleEl)
      if (liveBox.width > 0 || liveBox.height > 0)
        interruptedFrom = { width: round(liveBox.width), height: round(liveBox.height) }
      const cleanup = activeApplyCleanup
      activeApplyCleanup = null
      cleanup(false)
    }

    // The first measure only records the size; there is nothing to tween from yet.
    const from = interruptedFrom ?? prev
    if (!from) {
      resumeObserver()
      return
    }

    const sizeWidth = options.width && from.width !== next.width
    const sizeHeight = options.height && from.height !== next.height
    if (!sizeWidth && !sizeHeight) {
      resumeObserver()
      return
    }

    // Pause the observer only while the outer element is being written and tweened.
    pauseObserver()

    if (typeof styleEl.animate === 'function') {
      if (sizeWidth)
        styleEl.style.width = `${from.width}px`
      if (sizeHeight)
        styleEl.style.height = `${from.height}px`

      const frames: Keyframe[] = [
        {
          ...(sizeWidth ? { width: `${from.width}px` } : {}),
          ...(sizeHeight ? { height: `${from.height}px` } : {}),
        },
        {
          ...(sizeWidth ? { width: `${next.width}px` } : {}),
          ...(sizeHeight ? { height: `${next.height}px` } : {}),
        },
      ]
      const animation = styleEl.animate(frames, {
        duration: options.durationMs,
        easing: options.easing,
        fill: 'forwards',
      })

      let finished = false
      const done = () => {
        if (finished)
          return
        finished = true
        if (sizeWidth)
          styleEl.style.width = ''
        if (sizeHeight)
          styleEl.style.height = ''
      }

      const cleanup = (resume = true) => {
        animation.removeEventListener('finish', onFinish)
        animation.removeEventListener('cancel', onCancel)
        done()
        animation.cancel()
        if (activeApplyCleanup === cleanup)
          activeApplyCleanup = null
        if (resume)
          resumeObserver()
      }

      function onFinish() {
        animation.removeEventListener('cancel', onCancel)
        done()
        // Release fill: 'forwards' once the inline size is cleared, so a later content change is
        // never pinned to the finished keyframe.
        animation.cancel()
        if (activeApplyCleanup === cleanup)
          activeApplyCleanup = null
        resumeObserver()
      }

      function onCancel() {
        animation.removeEventListener('finish', onFinish)
        done()
        if (activeApplyCleanup === cleanup)
          activeApplyCleanup = null
        resumeObserver()
      }

      animation.addEventListener('finish', onFinish, { once: true })
      animation.addEventListener('cancel', onCancel, { once: true })
      activeApplyCleanup = cleanup
      return
    }

    const props: string[] = []
    if (sizeWidth)
      props.push('width')
    if (sizeHeight)
      props.push('height')

    const prevTransitionProperty = styleEl.style.transitionProperty
    const prevTransitionDuration = styleEl.style.transitionDuration
    const prevTransitionTimingFunction = styleEl.style.transitionTimingFunction

    styleEl.style.transitionProperty = props.join(',')
    styleEl.style.transitionDuration = '0ms'
    styleEl.style.transitionTimingFunction = options.easing
    if (sizeWidth)
      styleEl.style.width = `${from.width}px`
    if (sizeHeight)
      styleEl.style.height = `${from.height}px`

    // Commit the start size before the transition is switched on.
    void styleEl.offsetWidth

    styleEl.style.transitionDuration = `${options.durationMs}ms`
    if (sizeWidth)
      styleEl.style.width = `${next.width}px`
    if (sizeHeight)
      styleEl.style.height = `${next.height}px`

    let finished = false
    const remaining = new Set(props)
    let timeoutId: ReturnType<typeof setTimeout> | null = null

    const done = () => {
      if (finished)
        return
      finished = true
      styleEl.style.transitionProperty = prevTransitionProperty
      styleEl.style.transitionDuration = prevTransitionDuration
      styleEl.style.transitionTimingFunction = prevTransitionTimingFunction
      if (sizeWidth)
        styleEl.style.width = ''
      if (sizeHeight)
        styleEl.style.height = ''
    }

    const cleanup = (resume = true) => {
      styleEl.removeEventListener('transitionend', onEnd)
      if (timeoutId != null)
        clearTimeout(timeoutId)
      done()
      if (activeApplyCleanup === cleanup)
        activeApplyCleanup = null
      if (resume)
        resumeObserver()
    }

    function onEnd(event: TransitionEvent) {
      if (event.target !== styleEl || !props.includes(event.propertyName))
        return
      remaining.delete(event.propertyName)
      if (remaining.size > 0)
        return
      styleEl.removeEventListener('transitionend', onEnd)
      if (timeoutId != null)
        clearTimeout(timeoutId)
      done()
      if (activeApplyCleanup === cleanup)
        activeApplyCleanup = null
      resumeObserver()
    }

    styleEl.addEventListener('transitionend', onEnd)
    timeoutId = setTimeout(() => {
      styleEl.removeEventListener('transitionend', onEnd)
      done()
      if (activeApplyCleanup === cleanup)
        activeApplyCleanup = null
      resumeObserver()
    }, options.durationMs + 34)

    activeApplyCleanup = cleanup
  }

  async function measureAndSync(): Promise<void> {
    await Promise.resolve()
    const inner = env.inner()
    const styleEl = env.outer()
    if (!inner || !styleEl || !enabled)
      return
    const next = computeMeasuredSize(inner, styleEl)
    const prev = size
    size = next
    apply(prev, next, styleEl)
  }

  async function measure(): Promise<TxAutoSizerSize | null> {
    await Promise.resolve()
    const inner = env.inner()
    const styleEl = env.outer()
    if (!inner || !styleEl || !enabled)
      return null
    const next = computeMeasuredSize(inner, styleEl)
    size = next
    return next
  }

  function cancelFrame() {
    if (frameId != null && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(frameId)
    frameId = null
    frame?.resolve()
    frame = null
  }

  function schedule(manual: boolean): Promise<void> {
    if (!enabled)
      return Promise.resolve()
    if (!env.options().rafBatch)
      return measureAndSync()

    // A resize notification measures in a microtask, superseding a pending manual refresh.
    if (!manual) {
      if (frameId != null)
        cancelFrame()
      if (microtask)
        return microtask.promise
      const pending = deferred()
      microtask = pending
      const queue = typeof queueMicrotask === 'function'
        ? queueMicrotask
        : (task: () => void) => {
            void Promise.resolve().then(task)
          }
      queue(() => {
        void measureAndSync().finally(() => {
          pending.resolve()
          if (microtask === pending)
            microtask = null
        })
      })
      return pending.promise
    }

    // A manual refresh waits a frame, so the layout it measures includes what the caller just did.
    if (typeof requestAnimationFrame !== 'function')
      return measureAndSync()
    if (frameId != null)
      return frame?.promise ?? Promise.resolve()
    const pending = deferred()
    frame = pending
    frameId = requestAnimationFrame(() => {
      frameId = null
      void measureAndSync().finally(() => {
        pending.resolve()
        if (frame === pending)
          frame = null
      })
    })
    return pending.promise
  }

  function stop() {
    pauseObserver()
    cancelFrame()
    microtask?.resolve()
    microtask = null
    const cleanup = activeApplyCleanup
    activeApplyCleanup = null
    cleanup?.(false)
  }

  function setEnabled(value: boolean) {
    enabled = value
    if (!value)
      stop()
    else
      start()
  }

  async function refresh(): Promise<void> {
    await schedule(true)
  }

  function mount() {
    if (!enabled)
      return
    start()
    if (env.options().immediate)
      void measureAndSync()
  }

  return {
    get size() {
      return size
    },
    mount,
    stop,
    sync,
    setEnabled,
    refresh,
    measure,
  }
}

function createAutoSizerEngine(env: AutoSizerEnv) {
  const resize = createAutoResize(env)
  const { flip: rawFlip, kill } = createFlipController(env.outer, {
    mode: 'size',
    includeScale: false,
    duration: () => env.options().durationMs,
    easing: () => env.options().easing,
    size: {
      width: () => env.options().width,
      height: () => env.options().height,
    },
  })

  let opSeq = 0
  let commits = 0
  const commitWaiters = new Set<() => void>()

  /**
   * Vue's `nextTick` after an action: resolves once React has committed what the action changed.
   * A commit since `mark` (a click handler's update flushes before the action's continuation)
   * resolves at once; otherwise the next commit of this component does, with a macrotask as the
   * backstop for a change that never re-renders it, such as a direct DOM write.
   */
  function committedSince(mark: number): Promise<void> {
    if (commits !== mark)
      return Promise.resolve()
    return new Promise<void>((resolve) => {
      const timer = setTimeout(release, 0)
      function release() {
        clearTimeout(timer)
        commitWaiters.delete(release)
        resolve()
      }
      commitWaiters.add(release)
    })
  }

  function releaseWaiters() {
    for (const release of Array.from(commitWaiters))
      release()
  }

  function afterCommit() {
    commits += 1
    releaseWaiters()
    resize.sync()
  }

  async function flip(action: () => void | Promise<void>): Promise<void> {
    const seq = ++opSeq
    resize.setEnabled(false)
    let failure: { error: unknown } | null = null
    try {
      // Superseded by a newer flip/action or by unmount, the run writes no tween.
      await rawFlip(async () => {
        const mark = commits
        await action()
        await committedSince(mark)
      }, () => seq === opSeq)
    }
    catch (error) {
      failure = { error }
    }
    // A newer flip/action owns the observer now; this one leaves it alone, though its caller
    // still learns that its own callback failed.
    if (seq !== opSeq) {
      if (failure)
        throw failure.error
      return
    }
    resize.setEnabled(true)
    await resize.measure()
    if (failure)
      throw failure.error
  }

  async function action(
    fn: (el: HTMLElement) => void | Promise<void>,
    optionsOrDetect?: TxAutoSizerActionOptions | TxAutoSizerDetect,
  ): Promise<TxAutoSizerActionOutcome> {
    const seq = ++opSeq
    const { watch, detect, target } = resolveOptions(optionsOrDetect)
    const el = target === 'outer' ? (env.outer() ?? env.inner()) : (env.inner() ?? env.outer())
    if (!el)
      return { changedKeys: [] }

    const before = snapshot(el, watch)
    const captured: { after: TxAutoSizerSnapshot | null } = { after: null }

    resize.setEnabled(false)
    let failure: { error: unknown } | null = null
    try {
      await rawFlip(async () => {
        const mark = commits
        await fn(el)
        await committedSince(mark)
        captured.after = snapshot(el, watch)
      }, () => seq === opSeq)
    }
    catch (error) {
      failure = { error }
    }
    if (seq !== opSeq) {
      if (failure)
        throw failure.error
      return { changedKeys: [] }
    }
    resize.setEnabled(true)
    await resize.measure()
    if (failure)
      throw failure.error

    const after = captured.after ?? snapshot(el, watch)
    const raw: unknown = (detect ?? defaultDetect)(before, after)
    if (raw && typeof raw === 'object' && !Array.isArray(raw))
      return { changedKeys: [], before, after, ...(raw as Record<string, unknown>) }
    return { changedKeys: [], before, after, result: raw }
  }

  function mount() {
    resize.mount()
  }

  function unmount() {
    // Pending flips and actions are superseded, so none writes a tween onto the unmounted box.
    opSeq += 1
    resize.stop()
    kill()
    releaseWaiters()
  }

  return {
    get size() {
      return resize.size
    },
    refresh: resize.refresh,
    flip,
    action,
    afterCommit,
    mount,
    unmount,
  }
}

/** Tweens its box to whatever size its content takes. */
export const TxAutoSizer = forwardRef<TxAutoSizerHandle, TxAutoSizerProps>((
  {
    as: Outer = 'div',
    innerAs: Inner = 'div',
    width = true,
    height = true,
    inline,
    durationMs = 200,
    easing = 'ease',
    outerClass = 'overflow-hidden',
    innerClass,
    rounding = 'ceil',
    immediate = true,
    rafBatch = true,
    observeTarget = 'inner',
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const outerRef = useRef<HTMLElement | null>(null)
  const innerRef = useRef<HTMLElement | null>(null)
  const optionsRef = useRef<AutoSizerOptions>({ width, height, durationMs, easing, rounding, immediate, rafBatch, observeTarget })

  const [engine] = useState(() => createAutoSizerEngine({
    outer: () => outerRef.current,
    inner: () => innerRef.current,
    options: () => optionsRef.current,
  }))

  // Every commit hands the engine this render's props, releases an action waiting on the commit,
  // and moves the observer to an element a new `as` / `innerAs` replaced.
  useIsomorphicLayoutEffect(() => {
    optionsRef.current = { width, height, durationMs, easing, rounding, immediate, rafBatch, observeTarget }
    engine.afterCommit()
  })

  useIsomorphicLayoutEffect(() => {
    engine.mount()
    return () => engine.unmount()
  }, [engine])

  useImperativeHandle(ref, () => ({
    refresh: engine.refresh,
    flip: engine.flip,
    action: engine.action,
    get size() {
      return engine.size
    },
    focus: () => {
      outerRef.current?.focus()
    },
    get outerEl() {
      return outerRef.current
    },
  }), [engine])

  const isInline = typeof inline === 'boolean' ? inline : width && !height
  const outerStyle: CSSProperties = {
    boxSizing: 'border-box',
    display: isInline ? 'inline-block' : undefined,
    width: isInline ? 'fit-content' : undefined,
    maxWidth: isInline ? '100%' : undefined,
    flex: isInline ? '0 0 auto' : undefined,
    ...style,
  }

  return (
    <Outer {...rest} ref={outerRef} className={cn(outerClass, className) || undefined} style={outerStyle}>
      <Inner ref={innerRef} className={innerClass || undefined} style={INNER_STYLE}>
        {children}
      </Inner>
    </Outer>
  )
})

TxAutoSizer.displayName = 'TxAutoSizer'
