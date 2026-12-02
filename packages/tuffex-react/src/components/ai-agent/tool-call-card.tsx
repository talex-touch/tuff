import type { HTMLAttributes, ReactNode } from 'react'
import type { TxEdgeFadeMaskHandle } from '../pro/edge-fade-mask'
import type { AiToolCallPart } from './ai-elements'
import { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { TxIcon } from '../base-a/primitives'
import { TxEdgeFadeMask } from '../pro/edge-fade-mask'
import { TxButton } from '../TxButton'
import { TxSpinner } from '../TxSpinner'

export interface TxToolCallCardProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onToggle'> {
  toolCall: AiToolCallPart
  defaultExpanded?: boolean
  userOpen?: boolean
  autoExpandDelayMs?: number
  retryLabel?: string
  pendingLabel?: string
  runningLabel?: string
  doneLabel?: string
  errorLabel?: string
  inputLabel?: string
  emptyResultLabel?: string
  showRetry?: boolean
  linesToggleFormatter?: (hiddenCount: number, expanded: boolean) => string
  renderSummary?: (props: { toolCall: AiToolCallPart }) => ReactNode
  renderResult?: (props: { toolCall: AiToolCallPart }) => ReactNode
  renderIcon?: (props: { status: AiToolCallPart['status'] }) => ReactNode
  onRetry?: (id: string) => void
  onToggle?: (expanded: boolean) => void
}

const INPUT_PREVIEW_LINES = 4
const AUTO_OPEN_MIN_DWELL_MS = 400

function isInFlightStatus(status: AiToolCallPart['status'] | undefined): boolean {
  return status === 'pending' || status === 'running'
}

function formatDuration(ms: number): string {
  const seconds = ms / 1000
  if (seconds < 10)
    return `${Math.max(0.1, seconds).toFixed(1)}s`
  if (seconds < 60)
    return `${Math.round(seconds)}s`
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 60)}m${whole % 60}s`
}

export const TxToolCallCard = forwardRef<HTMLDivElement, TxToolCallCardProps>((
  {
    toolCall,
    defaultExpanded = false,
    userOpen,
    autoExpandDelayMs = 500,
    retryLabel = 'Retry',
    pendingLabel = 'Queued',
    runningLabel = 'Running',
    doneLabel = 'Done',
    errorLabel = 'Failed',
    inputLabel = 'Input',
    emptyResultLabel = 'No output',
    showRetry,
    linesToggleFormatter,
    renderSummary,
    renderResult,
    renderIcon,
    onRetry,
    onToggle,
    className,
    ...rest
  },
  ref,
) => {
  const canRetry = showRetry !== undefined ? showRetry : Boolean(onRetry)
  const bodyId = useId()
  const cardRef = useRef<HTMLDivElement | null>(null)
  const [userOverride, setUserOverride] = useState<boolean | null>(null)
  const [inFlightAutoOpen, setInFlightAutoOpen] = useState(false)

  const autoExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const autoCollapseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const autoOpenedAtRef = useRef(0)
  const inFlightAutoOpenRef = useRef(false)
  inFlightAutoOpenRef.current = inFlightAutoOpen
  const prevStatusRef = useRef<AiToolCallPart['status'] | undefined>(undefined)
  const currentStatusRef = useRef<AiToolCallPart['status']>(toolCall.status)
  currentStatusRef.current = toolCall.status

  const clearAutoExpandTimers = useCallback(() => {
    if (autoExpandTimerRef.current !== null) {
      clearTimeout(autoExpandTimerRef.current)
      autoExpandTimerRef.current = null
    }
    if (autoCollapseTimerRef.current !== null) {
      clearTimeout(autoCollapseTimerRef.current)
      autoCollapseTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    const status = toolCall.status
    const previous = prevStatusRef.current
    prevStatusRef.current = status

    if (isInFlightStatus(status)) {
      if (autoCollapseTimerRef.current !== null) {
        clearTimeout(autoCollapseTimerRef.current)
        autoCollapseTimerRef.current = null
      }
      const continuing = isInFlightStatus(previous) && (inFlightAutoOpenRef.current || autoExpandTimerRef.current !== null)
      if (continuing)
        return

      const delay = Math.max(0, autoExpandDelayMs ?? 500)
      if (delay === 0) {
        clearAutoExpandTimers()
        setInFlightAutoOpen(true)
        autoOpenedAtRef.current = Date.now()
        return
      }

      clearAutoExpandTimers()
      setInFlightAutoOpen(false)
      autoExpandTimerRef.current = setTimeout(() => {
        autoExpandTimerRef.current = null
        if (isInFlightStatus(currentStatusRef.current)) {
          setInFlightAutoOpen(true)
          autoOpenedAtRef.current = Date.now()
        }
      }, delay)
      return
    }

    if (autoExpandTimerRef.current !== null) {
      clearTimeout(autoExpandTimerRef.current)
      autoExpandTimerRef.current = null
    }

    if (status === 'error') {
      if (autoCollapseTimerRef.current !== null) {
        clearTimeout(autoCollapseTimerRef.current)
        autoCollapseTimerRef.current = null
      }
      setInFlightAutoOpen(false)
      return
    }

    if (!inFlightAutoOpenRef.current)
      return

    const delay = Math.max(0, autoExpandDelayMs ?? 500)
    const minDwell = delay > 0 ? AUTO_OPEN_MIN_DWELL_MS : 0
    const remaining = Math.max(0, minDwell - (Date.now() - autoOpenedAtRef.current))
    if (remaining === 0) {
      setInFlightAutoOpen(false)
      return
    }

    if (autoCollapseTimerRef.current !== null)
      clearTimeout(autoCollapseTimerRef.current)
    autoCollapseTimerRef.current = setTimeout(() => {
      autoCollapseTimerRef.current = null
      setInFlightAutoOpen(false)
    }, remaining)
  }, [toolCall.status, autoExpandDelayMs, clearAutoExpandTimers])

  useEffect(() => clearAutoExpandTimers, [clearAutoExpandTimers])

  const autoOpen = toolCall.status === 'error'
    ? true
    : inFlightAutoOpen
      ? true
      : defaultExpanded

  const expanded = userOpen !== undefined
    ? userOpen
    : userOverride !== null
      ? userOverride
      : autoOpen

  const userCollapsed = userOpen === false || userOverride === false

  const toggle = useCallback(() => {
    const next = !expanded
    clearAutoExpandTimers()
    setInFlightAutoOpen(false)
    setUserOverride(next)
    onToggle?.(next)
  }, [expanded, clearAutoExpandTimers, onToggle])

  const statusLabel = toolCall.status === 'pending'
    ? pendingLabel
    : toolCall.status === 'running'
      ? runningLabel
      : toolCall.status === 'error'
        ? errorLabel
        : doneLabel

  const [inputExpanded, setInputExpanded] = useState(false)
  const inputLines = useMemo(() => toolCall.input?.split('\n') ?? [], [toolCall.input])
  const hiddenInputLines = Math.max(0, inputLines.length - INPUT_PREVIEW_LINES)
  const visibleInput = inputExpanded || hiddenInputLines === 0
    ? toolCall.input
    : inputLines.slice(0, INPUT_PREVIEW_LINES).join('\n')

  const linesToggleLabel = linesToggleFormatter
    ? linesToggleFormatter(hiddenInputLines, inputExpanded)
    : inputExpanded ? 'Show less' : `${hiddenInputLines} more lines`

  const headerArgs = useMemo(() => {
    if (toolCall.summary !== undefined)
      return toolCall.summary
    if (!toolCall.input)
      return ''
    const first = toolCall.input.split('\n')[0] ?? ''
    return /^\s*[{[]/.test(first) ? '' : first
  }, [toolCall.summary, toolCall.input])

  const inFlight = isInFlightStatus(toolCall.status)

  const tailText = useMemo(() => {
    if (!inFlight)
      return ''
    return toolCall.logs ? toolCall.logs.trimEnd().split('\n').slice(-2).join('\n') : ''
  }, [inFlight, toolCall.logs])

  const durationText = toolCall.durationMs === undefined || inFlight
    ? ''
    : formatDuration(toolCall.durationMs)

  // Live elapsed wall-clock timer (paused when off-screen)
  const [elapsedMs, setElapsedMs] = useState(0)
  const clockStartedAtRef = useRef(0)
  const clockTimerRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const clockInFlightRef = useRef(false)
  const clockOnScreenRef = useRef(true)

  const stopClock = useCallback(() => {
    if (clockTimerRef.current !== null) {
      clearInterval(clockTimerRef.current)
      clockTimerRef.current = null
    }
  }, [])

  const runClock = useCallback(() => {
    if (!clockInFlightRef.current || !clockOnScreenRef.current) {
      stopClock()
      return
    }
    if (clockTimerRef.current !== null)
      return
    setElapsedMs(Date.now() - clockStartedAtRef.current)
    clockTimerRef.current = setInterval(() => {
      setElapsedMs(Date.now() - clockStartedAtRef.current)
    }, 100)
  }, [stopClock])

  useEffect(() => {
    if (typeof IntersectionObserver !== 'function' || !cardRef.current)
      return
    // disconnect() does not drop entries the observer has already queued, so a
    // late entry must not restart the clock once this effect is cleaned up.
    let disposed = false
    const observer = new IntersectionObserver((entries) => {
      const latest = entries[entries.length - 1]
      if (latest && !disposed) {
        clockOnScreenRef.current = latest.isIntersecting
        runClock()
      }
    })
    observer.observe(cardRef.current)
    return () => {
      disposed = true
      observer.disconnect()
    }
  }, [runClock])

  useEffect(() => {
    if (!inFlight) {
      clockInFlightRef.current = false
      stopClock()
      return
    }
    if (!clockInFlightRef.current) {
      stopClock()
      clockStartedAtRef.current = Date.now()
      setElapsedMs(0)
    }
    clockInFlightRef.current = true
    runClock()
  }, [inFlight, runClock, stopClock])

  useEffect(() => stopClock, [stopClock])

  const elapsedLabel = (elapsedMs / 1000).toFixed(1)

  // Pin logs/result/peek and viewport to tail while running
  const logsRef = useRef<HTMLPreElement | null>(null)
  const resultRef = useRef<HTMLDivElement | null>(null)
  const peekRef = useRef<HTMLPreElement | null>(null)
  const maskRef = useRef<TxEdgeFadeMaskHandle | null>(null)
  const detachedRef = useRef(false)

  const followFrame = useCallback(() => {
    const viewport = maskRef.current?.viewport
    if (viewport && expanded && !detachedRef.current)
      viewport.scrollTop = viewport.scrollHeight
    maskRef.current?.refresh()
  }, [expanded])

  useEffect(() => {
    if (expanded)
      detachedRef.current = false
  }, [expanded])

  useEffect(() => {
    if (logsRef.current)
      logsRef.current.scrollTop = logsRef.current.scrollHeight
    if (resultRef.current)
      resultRef.current.scrollTop = resultRef.current.scrollHeight
    if (peekRef.current)
      peekRef.current.scrollTop = peekRef.current.scrollHeight
    followFrame()
  }, [toolCall.logs, toolCall.output, toolCall.error, expanded, followFrame])

  useEffect(() => {
    const viewport = maskRef.current?.viewport
    if (!viewport)
      return
    const onScroll = () => {
      if (expanded)
        detachedRef.current = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 4
    }
    viewport.addEventListener('scroll', onScroll, { passive: true })

    let resizeObserver: ResizeObserver | null = null
    const frame = viewport.firstElementChild
    if (frame && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => followFrame())
      resizeObserver.observe(frame)
    }

    return () => {
      viewport.removeEventListener('scroll', onScroll)
      resizeObserver?.disconnect()
    }
  }, [expanded, followFrame])

  const defaultIcon = toolCall.status === 'pending'
    ? (
        <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      )
    : toolCall.status === 'running'
      ? <TxSpinner className="tx-tool-call-card__spin" size={14} strokeWidth={1.5} />
      : toolCall.status === 'done'
        ? <TxIcon name="check-circle" size={14} />
        : <TxIcon name="x-circle" size={14} />

  return (
    <div
      ref={mergeRefs(ref, cardRef)}
      className={cn('tx-tool-call-card', className)}
      data-status={toolCall.status}
      {...rest}
    >
      <button
        type="button"
        className="tx-tool-call-card__header"
        aria-expanded={expanded}
        aria-controls={bodyId}
        onClick={toggle}
      >
        <span className="tx-tool-call-card__icon" aria-hidden="true">
          {renderIcon ? renderIcon({ status: toolCall.status }) : defaultIcon}
        </span>

        {inFlight && (
          <span className="tx-tool-call-card__clock" aria-hidden="true">
            (
            {elapsedLabel}
            )
          </span>
        )}
        <span className="tx-tool-call-card__name">{toolCall.name}</span>

        <span className="tx-tool-call-card__summary">
          {renderSummary ? renderSummary({ toolCall }) : headerArgs}
        </span>

        {durationText && <span className="tx-tool-call-card__time">{durationText}</span>}

        <span className={cn('tx-tool-call-card__chevron', { 'is-open': expanded })} aria-hidden="true">
          <TxIcon name="chevron-down" size={13} />
        </span>
      </button>

      {!expanded && userCollapsed && tailText && (
        <pre ref={peekRef} className="tx-tool-call-card__peek">{tailText}</pre>
      )}

      <div
        id={bodyId}
        className={cn('tx-tool-call-card__collapse', { 'is-open': expanded })}
        inert={expanded ? undefined : true}
      >
        <div className="tx-tool-call-card__body">
          <TxEdgeFadeMask
            ref={maskRef}
            className="tx-tool-call-card__scroller"
            axis="vertical"
            size={20}
          >
            <div className="tx-tool-call-card__frame">
              {toolCall.input && (
                <div className="tx-tool-call-card__section" role="group" aria-label={inputLabel}>
                  <pre className="tx-tool-call-card__pre">{visibleInput}</pre>
                  {hiddenInputLines > 0 && (
                    <button
                      type="button"
                      className="tx-tool-call-card__lines"
                      aria-expanded={inputExpanded}
                      onClick={() => setInputExpanded(prev => !prev)}
                    >
                      <span>{linesToggleLabel}</span>
                      <TxIcon
                        className={cn('tx-tool-call-card__lines-chevron', { 'is-open': inputExpanded })}
                        name="chevron-down"
                        size={11}
                      />
                    </button>
                  )}
                </div>
              )}

              {toolCall.status === 'running' && toolCall.logs
                ? <pre ref={logsRef} className="tx-tool-call-card__logs">{toolCall.logs}</pre>
                : toolCall.status === 'running' && !toolCall.input
                  ? (
                      <div className="tx-tool-call-card__running-hint">
                        {runningLabel}
                        …
                      </div>
                    )
                  : null}

              {toolCall.status === 'done' && (
                <div ref={resultRef} className="tx-tool-call-card__result">
                  {renderResult
                    ? renderResult({ toolCall })
                    : toolCall.output
                      ? <pre className="tx-tool-call-card__pre">{toolCall.output}</pre>
                      : <div className="tx-tool-call-card__empty-result">{emptyResultLabel}</div>}
                </div>
              )}

              {toolCall.status === 'error' && (
                <div className="tx-tool-call-card__error" role="alert">
                  <span className="tx-tool-call-card__error-icon" aria-hidden="true">
                    <TxIcon name="x-circle" size={13} />
                  </span>
                  <span className="tx-tool-call-card__error-text">{toolCall.error || errorLabel}</span>
                  {canRetry && (
                    <TxButton
                      className="tx-tool-call-card__retry"
                      size="sm"
                      variant="danger"
                      plain
                      onClick={() => onRetry?.(toolCall.id)}
                    >
                      <span>{retryLabel}</span>
                    </TxButton>
                  )}
                </div>
              )}

              <div className="tx-tool-call-card__footer">
                <span className="tx-tool-call-card__status">
                  {toolCall.status === 'done' && <TxIcon name="check" size={12} />}
                  {statusLabel}
                </span>
              </div>
            </div>
          </TxEdgeFadeMask>
        </div>
      </div>
    </div>
  )
})

TxToolCallCard.displayName = 'TxToolCallCard'
