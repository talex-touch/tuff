// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes, MouseEvent, ReactNode } from 'react'
import { forwardRef, useCallback, useId, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxIcon } from '../base-a/primitives'
import { TxSpinner } from '../TxSpinner'
import { useMorphWindow } from './_internal'

export type AgentTraceVariant = 'steps' | 'reasoning' | 'search' | 'coding'

export type AgentTraceRowStatus = 'pending' | 'active' | 'done' | 'error'

export interface AgentTraceRow {
  id: string
  primary: string
  secondary?: string
  mono?: boolean
  added?: number
  removed?: number
  href?: string
  status?: AgentTraceRowStatus
}

export interface TxAgentTraceProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onToggle' | 'onSelect'> {
  variant?: AgentTraceVariant
  rows: AgentTraceRow[]
  query?: string
  working?: boolean
  activeLabel?: string
  doneLabel?: string
  moreLabel?: string
  defaultOpen?: boolean
  userOpen?: boolean
  selectedId?: string | null
  renderIcon?: (props: { working: boolean }) => ReactNode
  renderLabel?: (props: { working: boolean }) => ReactNode
  renderRow?: (props: { row: AgentTraceRow, index: number }) => ReactNode
  onToggle?: (open: boolean) => void
  onOpen?: (row: AgentTraceRow) => void
  onSelect?: (id: string | null) => void
}

export type AgentTraceProps = TxAgentTraceProps

const VARIANT_LABELS: Record<AgentTraceVariant, { active: string, done: string }> = {
  steps: { active: 'Thinking', done: 'Thought' },
  reasoning: { active: 'Thinking', done: 'Thought' },
  search: { active: 'Searching the web', done: 'Searched the web' },
  coding: { active: 'Running tools', done: 'Ran tools' },
}

export const TxAgentTrace = forwardRef<HTMLDivElement, TxAgentTraceProps>((
  {
    variant = 'steps',
    rows,
    query,
    working = false,
    activeLabel,
    doneLabel,
    moreLabel,
    defaultOpen,
    userOpen,
    selectedId,
    renderIcon,
    renderLabel,
    renderRow,
    onToggle,
    onOpen,
    onSelect,
    className,
    ...rest
  },
  ref,
) => {
  const bodyId = useId()
  const [userOverride, setUserOverride] = useState<boolean | null>(null)
  const [internalSelected, setInternalSelected] = useState<string | null>(null)

  const open = userOpen ?? userOverride ?? defaultOpen ?? working
  const selection = selectedId !== undefined ? selectedId : internalSelected
  const morphing = useMorphWindow(selection, 150)

  const fallbackLabels = VARIANT_LABELS[variant] ?? VARIANT_LABELS.steps
  const headerLabel = working
    ? (activeLabel ?? fallbackLabels.active)
    : (doneLabel ?? fallbackLabels.done)

  const isSelectable = variant === 'coding'

  const toggle = useCallback(() => {
    const next = !open
    setUserOverride(next)
    onToggle?.(next)
  }, [open, onToggle])

  const onRowClick = useCallback((event: MouseEvent, row: AgentTraceRow) => {
    if (variant === 'search' && row.href) {
      event.preventDefault()
      onOpen?.(row)
      return
    }
    if (isSelectable) {
      const next = selection === row.id ? null : row.id
      if (selectedId === undefined)
        setInternalSelected(next)
      onSelect?.(next)
    }
  }, [variant, isSelectable, selection, selectedId, onOpen, onSelect])

  const stepGlyph = (row: AgentTraceRow, index: number): 'spinner' | 'error' | 'check' => {
    if (row.status === 'active')
      return 'spinner'
    if (row.status === 'error')
      return 'error'
    if (row.status)
      return 'check'
    return working && index === rows.length - 1 ? 'spinner' : 'check'
  }

  return (
    <div
      ref={ref}
      className={cn('tx-bui-agent-trace', { 'is-morphing': morphing }, className)}
      data-variant={variant}
      {...rest}
    >
      <button
        type="button"
        className="tx-bui-agent-trace__header"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={toggle}
      >
        <span className={cn('tx-bui-agent-trace__icon', { 'is-working': working })} aria-hidden="true">
          {renderIcon
            ? renderIcon({ working })
            : (
                <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" />
                </svg>
              )}
        </span>

        <span
          key={working ? 'working' : 'settled'}
          className={cn('tx-bui-agent-trace__label', { 'is-working': working })}
        >
          {renderLabel ? renderLabel({ working }) : headerLabel}
        </span>

        <span className={cn('tx-bui-agent-trace__chevron', { 'is-open': open })} aria-hidden="true">
          <TxIcon name="chevron-down" size={14} />
        </span>
      </button>

      <div
        id={bodyId}
        className={cn('tx-bui-agent-trace__collapse', { 'is-open': open })}
        inert={open ? undefined : true}
      >
        <div>
          <div className="tx-bui-agent-trace__trace">
            <div className="tx-bui-agent-trace__body">
              {query && (
                <div className="tx-bui-agent-trace__query">
                  <TxIcon className="tx-bui-agent-trace__query-icon" name="search" size={14} />
                  <span>{query}</span>
                </div>
              )}

              {rows.length > 0 && (
                <ul className="tx-bui-agent-trace__rows">
                  {rows.map((row, index) => {
                    const isLink = variant === 'search' && Boolean(row.href)
                    const rowClass = cn('tx-bui-agent-trace__row', {
                      'is-selected': isSelectable && selection === row.id,
                    })

                    const content = renderRow
                      ? renderRow({ row, index })
                      : (
                          <>
                            {variant === 'search' && (
                              <span className="tx-bui-agent-trace__dot" aria-hidden="true">
                                <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                                  <circle cx="12" cy="12" r="9" />
                                  <path d="M3.5 12h17M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
                                </svg>
                              </span>
                            )}

                            {variant === 'steps' && (
                              stepGlyph(row, index) === 'spinner'
                                ? <TxSpinner className="tx-bui-agent-trace__spinner" size={12} strokeWidth={1.5} />
                                : stepGlyph(row, index) === 'error'
                                  ? <TxIcon className="tx-bui-agent-trace__glyph is-error" name="close" size={14} />
                                  : <TxIcon className="tx-bui-agent-trace__glyph" name="check" size={14} />
                            )}

                            <span className="tx-bui-agent-trace__primary">{row.primary}</span>

                            {row.secondary && (
                              <span className={cn('tx-bui-agent-trace__secondary', { 'is-mono': row.mono })}>
                                {row.secondary}
                              </span>
                            )}

                            {(row.added !== undefined || row.removed !== undefined) && (
                              <span className="tx-bui-agent-trace__diff">
                                {row.added !== undefined && (
                                  <span className="tx-bui-agent-trace__added">
                                    +
                                    {row.added}
                                  </span>
                                )}
                                {row.removed !== undefined && (
                                  <span className="tx-bui-agent-trace__removed">
                                    &#8722;
                                    {row.removed}
                                  </span>
                                )}
                              </span>
                            )}
                          </>
                        )

                    return (
                      <li
                        key={row.id}
                        className="tx-bui-agent-trace__item"
                        style={{ '--tx-bui-agent-trace-index': index } as CSSProperties}
                      >
                        {isLink
                          ? (
                              <a
                                href={row.href}
                                className={rowClass}
                                onClick={event => onRowClick(event, row)}
                              >
                                {content}
                              </a>
                            )
                          : isSelectable
                            ? (
                                <button
                                  type="button"
                                  className={rowClass}
                                  aria-pressed={selection === row.id}
                                  onClick={event => onRowClick(event, row)}
                                >
                                  {content}
                                </button>
                              )
                            : (
                                <div className={rowClass} onClick={event => onRowClick(event, row)}>
                                  {content}
                                </div>
                              )}
                      </li>
                    )
                  })}
                </ul>
              )}

              {moreLabel && <span className="tx-bui-agent-trace__more">{moreLabel}</span>}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
})

TxAgentTrace.displayName = 'TxAgentTrace'
