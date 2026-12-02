import type { HTMLAttributes, ReactNode } from 'react'
import type { MotionTransitionSpec } from './_shared'
import { hasDocument, hasWindow, isTopmostModalDialog, resolveCssEase } from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react'
import { createPortal } from 'react-dom'
import { allocateZIndex, trapFocusInContainer, useFocusReturn } from '../../hooks/useDismissableLayer'
import { cn, mergeRefs } from '../../utils/cn'
import {
  clamp,
  cssVars,
  hashSeed,
  resolveMotionTransition,
  useMotionActivity,
} from './_shared'

export const MOTION_TRANSITION_VARIANTS = [
  'spatial-door-portal',
  'french-doors-3d',
  'obsidian-liquid-wave',
  'radial-iris-mask',
  'perspective-flip-stage',
  'staggered-glass-curtain',
  'double-stairs',
  'liquid-wave',
  'cross-fade',
] as const

export type MotionTransitionVariant = typeof MOTION_TRANSITION_VARIANTS[number]
export type MotionTransitionMode = 'inline' | 'card' | 'modal' | 'overlay'
export type MotionTransitionKey = string | number
export type MotionTransitionPhase = 'idle' | 'leave' | 'enter'
export type MotionTransitionStatus = 'finished' | 'interrupted' | 'reduced' | 'inactive' | 'closed'
export type MotionTransitionReason = 'change' | 'replay' | 'open'

export interface MotionTransitionCompletion {
  from: MotionTransitionKey
  to: MotionTransitionKey
  variant: MotionTransitionVariant
  reason: MotionTransitionReason
  status: MotionTransitionStatus
}

export interface MotionTransitionSlotProps {
  key: MotionTransitionKey
  phase: MotionTransitionPhase
  running: boolean
  close: () => void
  replay: () => void
}

export interface TxMotionTransitionHandle {
  replay: () => void
  finish: () => void
  close: () => void
}

export interface TxMotionTransitionProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'title'> {
  /** Content identity, not dialog visibility. Alias for `modelValue`. */
  value?: MotionTransitionKey
  /** Vue-compatible alias for `value`. */
  modelValue?: MotionTransitionKey
  variant?: MotionTransitionVariant
  mode?: MotionTransitionMode
  /** Controlled visibility for modal and overlay modes. */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  transition?: MotionTransitionSpec
  /** Total leave + enter time in ms; undefined uses the shared spring's duration. */
  duration?: number
  /** Playback rate; 2 takes half the time. */
  speed?: number
  replayKey?: MotionTransitionKey
  disabled?: boolean
  title?: string
  ariaLabel?: string
  closeLabel?: string
  closable?: boolean
  maskClosable?: boolean
  escapeClosable?: boolean
  width?: string
  size?: 'xs' | 'sm' | 'md' | 'lg'
  onStart?: (detail: Omit<MotionTransitionCompletion, 'status'>) => void
  onCompleted?: (detail: MotionTransitionCompletion) => void
  onInterrupted?: (detail: MotionTransitionCompletion) => void
  onClose?: (reason: 'button' | 'escape' | 'mask' | 'api') => void
  header?: ReactNode | ((slotProps: MotionTransitionSlotProps) => ReactNode)
  footer?: ReactNode | ((slotProps: MotionTransitionSlotProps) => ReactNode)
  children?: ReactNode | ((slotProps: MotionTransitionSlotProps) => ReactNode)
}

function waveDelays(id: string, points: number): number[][] {
  const seed = hashSeed(id)
  return Array.from({ length: 3 }, (_, layer) =>
    Array.from({ length: points }, (_, point) => {
      const noise = (Math.imul(seed ^ (point + 1), 1103515245) >>> 0) / 4294967295
      return layer * 0.08 + noise * 0.15
    }))
}

function wavePath(
  progress: number,
  phase: Exclude<MotionTransitionPhase, 'idle'>,
  delays: readonly number[],
  ease: (value: number) => number,
): string {
  const step = 100 / Math.max(1, delays.length - 1)
  const edge = (index: number): number => {
    const p = clamp(ease(clamp((progress - (delays[index] ?? 0)) / 0.69, 0, 1)), 0, 1)
    return 100 - p * 112
  }
  let path = phase === 'leave' ? `M 0 100 V ${edge(0)}` : `M 0 -12 V ${edge(0)}`
  for (let i = 0; i < delays.length - 1; i++) {
    const nextX = (i + 1) * step
    const controlX = i * step + step / 2
    path += ` C ${controlX} ${edge(i)} ${controlX} ${edge(i + 1)} ${nextX} ${edge(i + 1)}`
  }
  return `${path} V ${phase === 'leave' ? 100 : -12} H 0 Z`
}

interface ActiveRun {
  from: MotionTransitionKey
  to: MotionTransitionKey
  variant: MotionTransitionVariant
  reason: MotionTransitionReason
  duration: number
  ease: (value: number) => number
  start: number
  leg: 'leave' | 'enter'
}

export const TxMotionTransition = forwardRef<TxMotionTransitionHandle, TxMotionTransitionProps>(
  (
    {
      value,
      modelValue,
      variant = 'spatial-door-portal',
      mode = 'inline',
      open = false,
      onOpenChange,
      transition = 'smooth',
      duration,
      speed = 1,
      replayKey,
      disabled = false,
      title = '',
      ariaLabel = 'Content transition',
      closeLabel = 'Close',
      closable = true,
      maskClosable = true,
      escapeClosable = true,
      width = '640px',
      size = 'md',
      onStart,
      onCompleted,
      onInterrupted,
      onClose,
      header,
      footer,
      children,
      className,
      style,
      ...rest
    },
    ref,
  ) => {
    const contentKey: MotionTransitionKey = value ?? modelValue ?? ''
    const isOverlay = mode === 'modal' || mode === 'overlay'
    const visible = !isOverlay || open

    const reactId = useId()
    const titleId = `${reactId}-title`
    const stageId = `${reactId}-stage`

    const dialogRef = useRef<HTMLDivElement | null>(null)
    const stageRef = useRef<HTMLDivElement | null>(null)
    const viewRef = useRef<HTMLDivElement | null>(null)
    const effectRef = useRef<HTMLDivElement | null>(null)
    const waveRef = useRef<SVGSVGElement | null>(null)

    const activity = useMotionActivity(stageRef, visible && !disabled)
    const [phase, setPhase] = useState<MotionTransitionPhase>('idle')
    const [displayKey, setDisplayKey] = useState<MotionTransitionKey>(contentKey)
    const [renderVariant, setRenderVariant] = useState<MotionTransitionVariant>(variant)
    const [zIndex, setZIndex] = useState<number>(() => allocateZIndex())

    const runRef = useRef<ActiveRun | undefined>(undefined)
    const rafRef = useRef<number | undefined>(undefined)
    const frozenSnapshotRef = useRef<ReactNode>(null)
    const delaysRef = useRef<number[][]>([])
    const mountedRef = useRef(false)
    const prevTriggerRef = useRef<{ key: MotionTransitionKey, replayKey: MotionTransitionKey | undefined, variant: MotionTransitionVariant }>({
      key: contentKey,
      replayKey,
      variant,
    })

    const callbacksRef = useRef({ onStart, onCompleted, onInterrupted, onClose, onOpenChange })
    callbacksRef.current = { onStart, onCompleted, onInterrupted, onClose, onOpenChange }

    const running = phase !== 'idle'
    const isWave = renderVariant === 'obsidian-liquid-wave' || renderVariant === 'liquid-wave'
    const isDoors = renderVariant === 'spatial-door-portal' || renderVariant === 'french-doors-3d'

    useFocusReturn(isOverlay && open, dialogRef)

    const stopFrame = useCallback(() => {
      if (rafRef.current !== undefined && hasWindow()) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = undefined
      }
    }, [])

    const finish = useCallback((status: MotionTransitionStatus = 'finished') => {
      const current = runRef.current
      if (!current)
        return
      stopFrame()
      runRef.current = undefined
      setDisplayKey(current.to)
      setPhase('idle')
      viewRef.current?.removeAttribute('style')
      const detail: MotionTransitionCompletion = {
        from: current.from,
        to: current.to,
        variant: current.variant,
        reason: current.reason,
        status,
      }
      if (status === 'interrupted')
        callbacksRef.current.onInterrupted?.(detail)
      callbacksRef.current.onCompleted?.(detail)
    }, [stopFrame])

    const paint = useCallback((progress: number) => {
      const current = runRef.current
      if (!current)
        return
      const p = clamp(progress, 0, 1)
      const eased = current.ease(p)
      const cover = current.leg === 'leave' ? eased : 1 - eased
      const effectEl = effectRef.current
      const viewEl = viewRef.current

      if (current.variant === 'spatial-door-portal' || current.variant === 'french-doors-3d') {
        const french = current.variant === 'french-doors-3d'
        const panes = effectEl ? Array.from(effectEl.children) as HTMLElement[] : []
        panes.forEach((pane, index) => {
          const sign = index === 0 ? -1 : 1
          const angle = (1 - cover) * (french ? -90 : 85) * sign
          pane.style.transform = `translateX(${french ? 0 : sign * (1 - cover) * 10}%) rotateY(${angle}deg)`
          pane.style.opacity = String(french ? clamp(cover, 0, 1) : 1)
        })
      }
      else if (current.variant === 'radial-iris-mask') {
        if (effectEl)
          effectEl.style.clipPath = `circle(${Math.max(0, cover) * 150}% at 50% 50%)`
      }
      else if (current.variant === 'perspective-flip-stage') {
        if (viewEl) {
          const angle = current.leg === 'leave' ? -90 * eased : 90 * (1 - eased)
          const shown = current.leg === 'leave' ? 1 - eased : eased
          viewEl.style.transform = `rotateX(${angle}deg) scale(${0.85 + 0.15 * shown})`
          viewEl.style.opacity = String(clamp(shown, 0, 1))
        }
      }
      else if (current.variant === 'staggered-glass-curtain' || current.variant === 'double-stairs') {
        const panes = effectEl ? Array.from(effectEl.children) as HTMLElement[] : []
        panes.forEach((pane, index) => {
          const column = current.ease(clamp((p - index * 0.05) / 0.8, 0, 1))
          const stairs = current.variant === 'double-stairs'
          const direction = stairs && index % 2 === 1 ? 1 : -1
          const y = current.leg === 'leave' ? direction * (1 - column) * 105 : -direction * column * 105
          pane.style.transform = `translateY(${y}%)`
        })
      }
      else if (current.variant === 'obsidian-liquid-wave' || current.variant === 'liquid-wave') {
        const paths = waveRef.current ? Array.from(waveRef.current.querySelectorAll('path')) : []
        paths.forEach((path, index) => {
          path.setAttribute('d', wavePath(p, current.leg, delaysRef.current[index] ?? [], current.ease))
        })
      }
      else if (current.variant === 'cross-fade' && viewEl) {
        viewEl.style.opacity = String(clamp(current.leg === 'leave' ? 1 - eased : eased, 0, 1))
      }
    }, [])

    const stepFrame = useCallback((now: number) => {
      rafRef.current = undefined
      const current = runRef.current
      if (!current)
        return
      const halfDuration = Math.max(1, current.duration / 2)
      const progress = clamp((now - current.start) / halfDuration, 0, 1)
      paint(progress)
      if (progress < 1) {
        rafRef.current = window.requestAnimationFrame(stepFrame)
        return
      }
      if (current.leg === 'enter') {
        finish('finished')
        return
      }
      current.leg = 'enter'
      current.start = typeof performance !== 'undefined' ? performance.now() : Date.now()
      setDisplayKey(current.to)
      setPhase('enter')
      rafRef.current = window.requestAnimationFrame(stepFrame)
    }, [paint, finish])

    const startTransition = useCallback((reason: MotionTransitionReason, targetKey: MotionTransitionKey, targetVariant: MotionTransitionVariant) => {
      if (runRef.current)
        finish('interrupted')
      const resolved = resolveMotionTransition(transition, activity.reduced)
      const totalMs = Math.max(0, duration ?? resolved.duration) / Math.max(0.01, speed)
      const activeRun: ActiveRun = {
        from: displayKey,
        to: targetKey,
        variant: targetVariant,
        reason,
        duration: totalMs,
        ease: resolveCssEase(resolved.easing),
        start: typeof performance !== 'undefined' ? performance.now() : Date.now(),
        leg: 'leave',
      }
      runRef.current = activeRun
      setRenderVariant(targetVariant)
      setPhase('leave')
      callbacksRef.current.onStart?.({
        from: activeRun.from,
        to: activeRun.to,
        variant: activeRun.variant,
        reason,
      })

      if (!visible) {
        finish('closed')
        return
      }
      if (activity.reduced) {
        finish('reduced')
        return
      }
      if (disabled || totalMs <= 0 || !hasWindow() || typeof window.requestAnimationFrame !== 'function') {
        finish('inactive')
        return
      }
      delaysRef.current = waveDelays(reactId, targetVariant === 'obsidian-liquid-wave' ? 14 : 12)
      rafRef.current = window.requestAnimationFrame((ts) => {
        if (runRef.current !== activeRun)
          return
        activeRun.start = ts
        paint(0)
        rafRef.current = window.requestAnimationFrame(stepFrame)
      })
    }, [activity.reduced, disabled, displayKey, duration, finish, paint, reactId, speed, stepFrame, transition, visible])

    const requestClose = useCallback((reason: 'button' | 'escape' | 'mask' | 'api') => {
      if (!isOverlay || !open)
        return
      finish('closed')
      callbacksRef.current.onOpenChange?.(false)
      callbacksRef.current.onClose?.(reason)
    }, [finish, isOverlay, open])

    const replay = useCallback(() => {
      startTransition('replay', contentKey, variant)
    }, [contentKey, startTransition, variant])

    useImperativeHandle(ref, () => ({
      replay,
      finish: () => finish('finished'),
      close: () => requestClose('api'),
    }), [finish, replay, requestClose])

    useEffect(() => {
      mountedRef.current = true
      return () => {
        mountedRef.current = false
        stopFrame()
        runRef.current = undefined
      }
    }, [stopFrame])

    useEffect(() => {
      const prev = prevTriggerRef.current
      if (prev.key === contentKey && prev.replayKey === replayKey && prev.variant === variant)
        return
      const reason: MotionTransitionReason = prev.key !== contentKey ? 'change' : 'replay'
      prevTriggerRef.current = { key: contentKey, replayKey, variant }
      startTransition(reason, contentKey, variant)
    }, [contentKey, replayKey, variant, startTransition])

    useEffect(() => {
      if (isOverlay && open) {
        setZIndex(allocateZIndex())
        startTransition('open', contentKey, variant)
      }
      else if (isOverlay && !open) {
        finish('closed')
      }
    }, [isOverlay, open, contentKey, variant, startTransition, finish])

    useEffect(() => {
      if (!isOverlay || !open || !hasDocument())
        return
      const onKeyDown = (event: KeyboardEvent) => {
        const root = dialogRef.current
        if (!root || event.defaultPrevented || !isTopmostModalDialog(root))
          return
        if (event.key === 'Escape' && escapeClosable) {
          event.preventDefault()
          event.stopPropagation()
          requestClose('escape')
        }
        else if (event.key === 'Tab') {
          trapFocusInContainer(event, root)
        }
      }
      document.addEventListener('keydown', onKeyDown)
      return () => document.removeEventListener('keydown', onKeyDown)
    }, [escapeClosable, isOverlay, open, requestClose])

    const slotProps = useMemo<MotionTransitionSlotProps>(() => ({
      key: displayKey,
      phase,
      running,
      close: () => requestClose('api'),
      replay,
    }), [displayKey, phase, running, requestClose, replay])

    const renderedBody = useMemo(() => {
      if (phase === 'leave' && frozenSnapshotRef.current !== null)
        return frozenSnapshotRef.current
      const next = typeof children === 'function' ? children(slotProps) : children
      frozenSnapshotRef.current = next
      return next
    }, [children, phase, slotProps])

    if (!visible)
      return null

    const headerNode = typeof header === 'function' ? header(slotProps) : header
    const footerNode = typeof footer === 'function' ? footer(slotProps) : footer
    const showHeader = Boolean(title || headerNode || (isOverlay && closable))

    const content = (
      <div
        {...rest}
        ref={mergeRefs(dialogRef)}
        className={cn(
          'tx-motion-transition',
          `tx-motion-transition--${mode}`,
          `tx-motion-transition--${size}`,
          className,
        )}
        style={isOverlay ? cssVars({ zIndex, '--tx-motion-transition-width': width }, style) : style}
        role={isOverlay ? 'dialog' : rest.role}
        aria-modal={isOverlay ? true : undefined}
        aria-labelledby={isOverlay && title && !headerNode ? titleId : undefined}
        aria-label={isOverlay && (!title || headerNode) ? ariaLabel : undefined}
        tabIndex={isOverlay ? -1 : rest.tabIndex}
        onClick={(event) => {
          rest.onClick?.(event)
          if (isOverlay && maskClosable && event.target === event.currentTarget)
            requestClose('mask')
        }}
      >
        <div className="tx-motion-transition__panel">
          {showHeader && (
            <header className="tx-motion-transition__header">
              {headerNode ?? (title ? <h3 id={titleId}>{title}</h3> : null)}
              {isOverlay && closable && (
                <button
                  type="button"
                  className="tx-motion-transition__close"
                  aria-label={closeLabel}
                  onClick={() => requestClose('button')}
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                    <path d="m6 6 12 12M18 6 6 18" />
                  </svg>
                </button>
              )}
            </header>
          )}
          <div
            id={stageId}
            ref={stageRef}
            className={cn('tx-motion-transition__stage', `tx-motion-transition__stage--${renderVariant}`)}
            aria-busy={running}
            tabIndex={-1}
            data-phase={phase}
            data-content-key={String(displayKey)}
          >
            <div ref={viewRef} className="tx-motion-transition__view">
              {renderedBody}
            </div>
            {running && (
              isWave
                ? (
                    <svg ref={waveRef} className="tx-motion-transition__wave" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                      {[1, 2, 3].map(layer => (
                        <path
                          key={layer}
                          className={`tx-motion-transition__wave-layer--${layer}`}
                          d="M 0 100 V 100 H 100 Z"
                        />
                      ))}
                    </svg>
                  )
                : isDoors
                  ? (
                      <div
                        ref={effectRef}
                        className={cn('tx-motion-transition__effect tx-motion-transition__doors', {
                          'tx-motion-transition__doors--french': renderVariant === 'french-doors-3d',
                        })}
                        aria-hidden="true"
                      >
                        {[1, 2].map(side => (
                          <div key={side} className="tx-motion-transition__door">
                            {renderVariant === 'french-doors-3d' && <span className="tx-motion-transition__door-pane" />}
                          </div>
                        ))}
                      </div>
                    )
                  : (renderVariant === 'staggered-glass-curtain' || renderVariant === 'double-stairs')
                      ? (
                          <div
                            ref={effectRef}
                            className={cn('tx-motion-transition__effect tx-motion-transition__columns', {
                              'tx-motion-transition__columns--glass': renderVariant === 'staggered-glass-curtain',
                            })}
                            aria-hidden="true"
                          >
                            {[1, 2, 3, 4, 5].map(col => (
                              <div key={col} className="tx-motion-transition__column" />
                            ))}
                          </div>
                        )
                      : renderVariant === 'radial-iris-mask'
                        ? (
                            <div ref={effectRef} className="tx-motion-transition__effect tx-motion-transition__iris" aria-hidden="true" />
                          )
                        : null
            )}
          </div>
          {footerNode != null && (
            <footer className="tx-motion-transition__footer">
              {footerNode}
            </footer>
          )}
        </div>
      </div>
    )

    if (isOverlay && hasDocument())
      return createPortal(content, document.body)
    return content
  },
)
