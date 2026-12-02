import type { HTMLAttributes } from 'react'
import { forwardRef, useEffect, useId, useRef } from 'react'
import { useControllableState } from '../../hooks/useControllableState'
import { cn } from '../../utils/cn'
import { TxThinkingOrb } from './thinking-orb/TxThinkingOrb'

export interface TxReasoningDisclosureProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onToggle'> {
  text?: string
  streaming?: boolean
  durationMs?: number
  open?: boolean
  defaultOpen?: boolean
  /** Header label once settled. @default 'Reasoning' */
  label?: string
  /** Header label while streaming. @default 'Thinking…' */
  thinkingLabel?: string
  /** Formats the settled duration. @default (ms) => `Thought for X.Xs` */
  durationFormatter?: (ms: number) => string
  onToggle?: (open: boolean) => void
}

export const TxReasoningDisclosure = forwardRef<HTMLDivElement, TxReasoningDisclosureProps>((
  {
    text = '',
    streaming = false,
    durationMs,
    open,
    defaultOpen = false,
    label = 'Reasoning',
    thinkingLabel = 'Thinking…',
    durationFormatter,
    onToggle,
    className,
    ...rest
  },
  ref,
) => {
  const [isOpen, setIsOpen] = useControllableState({
    value: open,
    defaultValue: defaultOpen,
    onChange: onToggle,
  })
  const bodyId = useId()
  const textRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!streaming)
      return
    const el = textRef.current
    if (el)
      el.scrollTop = el.scrollHeight
  }, [text, streaming])

  const headerLabel = streaming ? thinkingLabel : label
  const durationText = !streaming && durationMs !== undefined
    ? (durationFormatter ?? ((ms: number) => `Thought for ${(ms / 1000).toFixed(1)}s`))(durationMs)
    : ''

  return (
    <div
      ref={ref}
      className={cn('tx-reasoning-disclosure', { 'is-streaming': streaming }, className)}
      {...rest}
    >
      <button
        type="button"
        className="tx-reasoning-disclosure__header"
        aria-expanded={isOpen}
        aria-controls={bodyId}
        onClick={() => setIsOpen(!isOpen)}
      >
        <span className="tx-reasoning-disclosure__icon" aria-hidden="true">
          {streaming
            ? <TxThinkingOrb size={20} displaySize={14} />
            : (
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 3a6 6 0 0 1 6 6c0 2.2-1.2 3.6-2.4 4.8-.7.7-1.1 1.4-1.3 2.2h-4.6c-.2-.8-.6-1.5-1.3-2.2C7.2 12.6 6 11.2 6 9a6 6 0 0 1 6-6Z" />
                  <path d="M9.5 19.5h5M10.5 22h3" />
                </svg>
              )}
        </span>
        <span className="tx-reasoning-disclosure__label">{headerLabel}</span>
        {durationText && <span className="tx-reasoning-disclosure__duration">{durationText}</span>}
        <span className={cn('tx-reasoning-disclosure__chevron', { 'is-open': isOpen })} aria-hidden="true">
          <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2">
            <path d="m6 9 6 6 6-6" />
          </svg>
        </span>
      </button>

      <div
        id={bodyId}
        className={cn('tx-reasoning-disclosure__collapse', { 'is-open': isOpen })}
        inert={isOpen ? undefined : true}
      >
        <div className="tx-reasoning-disclosure__body">
          <div ref={textRef} className="tx-reasoning-disclosure__text">
            {text}
          </div>
        </div>
      </div>
    </div>
  )
})

TxReasoningDisclosure.displayName = 'TxReasoningDisclosure'
