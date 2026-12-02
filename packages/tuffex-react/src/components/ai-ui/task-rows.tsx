// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import { forwardRef, useId, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxTag } from '../TxTag'

export type TaskRowStatus = 'pending' | 'running' | 'done' | 'error'

export type TaskRowsVariant = 'capsules' | 'list'

export interface TaskRowDetail {
  label: string
  /** Rendered mono and tabular — counts, ratios, file totals. */
  meta?: string
}

export interface TaskRowItem {
  id: string
  label: string
  status: TaskRowStatus
  /** Right-aligned quantity, e.g. `12 suppliers`. */
  amount?: string
  /** Number shown inside the progress ring while pending or running. */
  index?: number
  /** Overrides the pill text for this row. */
  statusText?: string
  details?: TaskRowDetail[]
  /** Shows the turning retry glyph beside a failed row's pill. @default true */
  retryable?: boolean
}

export interface TaskRowsProps {
  rows: TaskRowItem[]
  /** @default 'capsules' */
  variant?: TaskRowsVariant
  /** Ids open before any interaction. Ignored while `openIds` is bound. */
  defaultOpenIds?: string[]
  /** Controlled open ids. */
  openIds?: string[]
  /** @default 'Completed' */
  doneText?: string
  /** @default 'Failed' */
  errorText?: string
  runningText?: string
  pendingText?: string
}

export interface TxTaskRowsProps
  extends TaskRowsProps,
  Omit<HTMLAttributes<HTMLUListElement>, keyof TaskRowsProps | 'children' | 'onToggle'> {
  onToggle?: (id: string, open: boolean) => void
  onOpenIdsChange?: (ids: string[]) => void
  renderBadge?: (ctx: { row: TaskRowItem }) => ReactNode
  renderDetail?: (ctx: { row: TaskRowItem, detail: TaskRowDetail, index: number }) => ReactNode
  renderTrailing?: (ctx: { row: TaskRowItem }) => ReactNode
}

const RING_RADIUS = 11
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS
const RING_DASH = `${RING_CIRCUMFERENCE * 0.28} ${RING_CIRCUMFERENCE * 0.72}`

export const TxTaskRows = forwardRef<HTMLUListElement, TxTaskRowsProps>((
  {
    rows,
    variant = 'capsules',
    defaultOpenIds,
    openIds,
    doneText = 'Completed',
    errorText = 'Failed',
    runningText,
    pendingText,
    onToggle,
    onOpenIdsChange,
    renderBadge,
    renderDetail,
    renderTrailing,
    className,
    ...rest
  },
  ref,
) => {
  const baseId = useId()
  const [internalOpen, setInternalOpen] = useState<Set<string>>(() => new Set(defaultOpenIds ?? []))
  const openSet = openIds ? new Set(openIds) : internalOpen

  const isOpen = (id: string): boolean => openSet.has(id)

  const toggle = (id: string): void => {
    const next = !isOpen(id)
    const ids = new Set(openSet)
    if (next)
      ids.add(id)
    else
      ids.delete(id)

    if (openIds === undefined)
      setInternalOpen(ids)

    onToggle?.(id, next)
    onOpenIdsChange?.([...ids])
  }

  const pillText = (row: TaskRowItem): string | undefined => {
    if (row.statusText)
      return row.statusText
    switch (row.status) {
      case 'done':
        return doneText
      case 'error':
        return errorText
      case 'running':
        return runningText
      default:
        return pendingText
    }
  }

  return (
    <ul
      ref={ref}
      className={cn('tx-bui-task-rows', `is-${variant}`, className)}
      role="list"
      {...rest}
    >
      {rows.map((row, index) => {
        const opened = isOpen(row.id)
        const pill = pillText(row)
        return (
          <li
            key={row.id}
            className={cn('tx-bui-task-rows__row', { 'is-open': opened })}
            data-status={row.status}
            style={{ '--tx-bui-task-rows-index': index } as CSSProperties}
          >
            <div className="tx-bui-task-rows__header">
              <button
                type="button"
                className="tx-bui-task-rows__toggle"
                aria-expanded={opened}
                aria-controls={`${baseId}-${index}`}
                onClick={() => toggle(row.id)}
              >
                <span className="tx-bui-task-rows__badge">
                  {renderBadge
                    ? renderBadge({ row })
                    : (row.status === 'done' || row.status === 'error'
                        ? (
                            <span
                              key={row.status}
                              className={cn('tx-bui-task-rows__mark', row.status === 'done' ? 'is-done' : 'is-error')}
                              aria-hidden="true"
                            >
                              {row.status === 'done'
                                ? (
                                    <svg
                                      width="13"
                                      height="13"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="3.5"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    >
                                      <path d="M20 6L9 17l-5-5" />
                                    </svg>
                                  )
                                : (
                                    <svg
                                      width="12"
                                      height="12"
                                      viewBox="0 0 24 24"
                                      fill="none"
                                      stroke="currentColor"
                                      strokeWidth="3.5"
                                      strokeLinecap="round"
                                    >
                                      <path d="M18 6L6 18M6 6l12 12" />
                                    </svg>
                                  )}
                            </span>
                          )
                        : (
                            <span
                              key={row.status}
                              className={cn('tx-bui-task-rows__ring', { 'is-active': row.status === 'running' })}
                            >
                              <svg
                                className="tx-bui-task-rows__ring-track"
                                width="24"
                                height="24"
                                viewBox="0 0 24 24"
                                aria-hidden="true"
                              >
                                <circle
                                  cx="12"
                                  cy="12"
                                  r={RING_RADIUS}
                                  fill="none"
                                  stroke="var(--tx-bui-line, #ecedef)"
                                  strokeWidth="2"
                                />
                                {row.status === 'running' && (
                                  <circle
                                    cx="12"
                                    cy="12"
                                    r={RING_RADIUS}
                                    fill="none"
                                    stroke="var(--tx-bui-ink-3, #9a9da3)"
                                    strokeWidth="2"
                                    strokeLinecap="round"
                                    strokeDasharray={RING_DASH}
                                  />
                                )}
                              </svg>
                              {row.index !== undefined && (
                                <span className="tx-bui-task-rows__ring-index">{row.index}</span>
                              )}
                            </span>
                          ))}
                </span>

                <span className="tx-bui-task-rows__label">{row.label}</span>

                {row.amount && <span className="tx-bui-task-rows__amount">{row.amount}</span>}

                {pill && (
                  <TxTag
                    key={row.status}
                    className="tx-bui-task-rows__pill"
                    size="sm"
                    variant={row.status === 'done' || row.status === 'error' ? 'soft' : 'plain'}
                    color={
                      row.status === 'done'
                        ? 'var(--tx-color-success)'
                        : row.status === 'error'
                          ? 'var(--tx-color-danger)'
                          : undefined
                    }
                    pill
                  >
                    {pill}
                    {row.status === 'error' && row.retryable !== false && (
                      <span className="tx-bui-task-rows__retry" aria-hidden="true">
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="3"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
                        </svg>
                      </span>
                    )}
                  </TxTag>
                )}

                <span className={cn('tx-bui-task-rows__chevron', { 'is-open': opened })} aria-hidden="true">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M6 9l6 6 6-6" />
                  </svg>
                </span>
              </button>

              {renderTrailing?.({ row })}
            </div>

            <div
              id={`${baseId}-${index}`}
              className={cn('tx-bui-task-rows__collapse', { 'is-open': opened })}
              inert={opened ? undefined : true}
            >
              <div>
                {row.details && row.details.length > 0 && (
                  <div className="tx-bui-task-rows__details">
                    <span className="tx-bui-task-rows__rail" aria-hidden="true" />
                    <div className="tx-bui-task-rows__detail-list">
                      {row.details.map((detail, detailIndex) => (
                        <div
                          key={detail.label}
                          className="tx-bui-task-rows__detail"
                          style={{ '--tx-bui-task-rows-detail-index': detailIndex } as CSSProperties}
                        >
                          {renderDetail
                            ? renderDetail({ row, detail, index: detailIndex })
                            : (
                                <>
                                  <span className="tx-bui-task-rows__detail-label">{detail.label}</span>
                                  {detail.meta && (
                                    <span className="tx-bui-task-rows__detail-meta">{detail.meta}</span>
                                  )}
                                </>
                              )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </li>
        )
      })}
    </ul>
  )
})

TxTaskRows.displayName = 'TxTaskRows'
