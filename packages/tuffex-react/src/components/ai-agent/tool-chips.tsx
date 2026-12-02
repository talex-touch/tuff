// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes, MouseEvent, ReactNode, SyntheticEvent } from 'react'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useControllableState } from '../../hooks/useControllableState'
import { cn, mergeRefs } from '../../utils/cn'

export type ToolChipIcon = 'think' | 'write' | 'run' | 'read'

export interface ToolChipDetailLine {
  text: string
  tone?: 'add' | 'del'
}

export interface ToolChipRow {
  id: string
  label: string
  chip?: string
  icon?: ToolChipIcon | (string & {})
  mono?: boolean
  detailMono?: boolean
  detail?: ToolChipDetailLine[]
}

export interface ToolChipDiffLine {
  text: string
  kind?: 'context' | 'add' | 'del'
}

export interface ToolChipDiff {
  file: string
  add: number
  del: number
  lines?: ToolChipDiffLine[]
}

export interface TxDiffChipsProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  diffs: ToolChipDiff[]
  moreCount?: number
  moreLabelFormatter?: (count: number) => string
  staggerStep?: number
  preview?: boolean
  renderChip?: (props: { diff: ToolChipDiff }) => ReactNode
  onSelect?: (diff: ToolChipDiff) => void
  onMore?: () => void
}

export type DiffChipsProps = TxDiffChipsProps

function lineMarker(line: ToolChipDiffLine): string {
  if (line.kind === 'add')
    return '+'
  if (line.kind === 'del')
    return '−'
  return ' '
}

export const TxDiffChips = forwardRef<HTMLDivElement, TxDiffChipsProps>((
  {
    diffs,
    moreCount = 0,
    moreLabelFormatter = (count: number) => `+${count} more`,
    staggerStep = 80,
    preview = true,
    renderChip,
    onSelect,
    onMore,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const [hoveredFile, setHoveredFile] = useState<string | null>(null)
  const [pinnedFile, setPinnedFile] = useState<string | null>(null)
  const [popoverPos, setPopoverPos] = useState<{ top: number, left: number }>({ top: 0, left: 0 })
  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const activeFile = pinnedFile ?? hoveredFile
  const activeDiff = useMemo<ToolChipDiff | null>(() => {
    if (!preview || !activeFile)
      return null
    const found = diffs.find(item => item.file === activeFile)
    return found && found.lines && found.lines.length > 0 ? found : null
  }, [preview, activeFile, diffs])

  const hasLines = useCallback((diff: ToolChipDiff) => Boolean(preview && diff.lines && diff.lines.length > 0), [preview])

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  const positionFromElement = useCallback((el: HTMLElement) => {
    if (!hasWindow())
      return
    const rect = el.getBoundingClientRect()
    const maxWidth = Math.min(340, Math.max(220, window.innerWidth - 24))
    const left = Math.max(12, Math.min(rect.left, window.innerWidth - maxWidth - 12))
    const estimatedHeight = 180
    const placeAbove = rect.bottom + 8 + estimatedHeight > window.innerHeight && rect.top > estimatedHeight + 16
    const top = placeAbove ? Math.max(12, rect.top - estimatedHeight - 8) : rect.bottom + 8
    setPopoverPos({ top, left })
  }, [])

  useEffect(() => {
    if (!activeDiff || !hasDocument())
      return
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setPinnedFile(null)
        setHoveredFile(null)
      }
    }
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target)
        return
      if (rootRef.current?.contains(target) || popoverRef.current?.contains(target))
        return
      setPinnedFile(null)
      setHoveredFile(null)
    }
    document.addEventListener('keydown', onKeydown)
    document.addEventListener('pointerdown', onPointerDown)
    return () => {
      document.removeEventListener('keydown', onKeydown)
      document.removeEventListener('pointerdown', onPointerDown)
    }
  }, [activeDiff])

  useEffect(() => clearCloseTimer, [clearCloseTimer])

  const onChipEnter = useCallback((diff: ToolChipDiff, event: SyntheticEvent<HTMLButtonElement>) => {
    if (!hasLines(diff))
      return
    clearCloseTimer()
    setHoveredFile(diff.file)
    positionFromElement(event.currentTarget)
  }, [hasLines, clearCloseTimer, positionFromElement])

  const scheduleClose = useCallback(() => {
    clearCloseTimer()
    if (pinnedFile)
      return
    closeTimerRef.current = setTimeout(() => {
      closeTimerRef.current = null
      setHoveredFile(null)
    }, 110)
  }, [clearCloseTimer, pinnedFile])

  const onChipClick = useCallback((diff: ToolChipDiff, event: MouseEvent<HTMLButtonElement>) => {
    onSelect?.(diff)
    if (!hasLines(diff))
      return
    clearCloseTimer()
    if (pinnedFile === diff.file) {
      setPinnedFile(null)
      setHoveredFile(null)
      return
    }
    setPinnedFile(diff.file)
    setHoveredFile(diff.file)
    positionFromElement(event.currentTarget)
  }, [onSelect, hasLines, clearCloseTimer, pinnedFile, positionFromElement])

  const rootStyle = {
    '--tx-bui-diff-chips-step': `${staggerStep}ms`,
    ...style,
  } as CSSProperties

  return (
    <div
      ref={mergeRefs(ref, rootRef)}
      className={cn('tx-bui-diff-chips', className)}
      style={rootStyle}
      {...rest}
    >
      {diffs.map((diff, index) => {
        const previewable = hasLines(diff)
        const isOpen = activeDiff?.file === diff.file
        return (
          <button
            key={diff.file}
            type="button"
            className={cn('tx-bui-diff-chips__chip', {
              'has-preview': previewable,
              'is-preview-open': isOpen,
            })}
            aria-expanded={previewable ? isOpen : undefined}
            style={{ '--tx-bui-diff-chips-index': index } as CSSProperties}
            onMouseEnter={e => onChipEnter(diff, e)}
            onFocus={e => onChipEnter(diff, e)}
            onMouseLeave={scheduleClose}
            onBlur={scheduleClose}
            onClick={e => onChipClick(diff, e)}
          >
            {renderChip
              ? renderChip({ diff })
              : (
                  <>
                    <span className="tx-bui-diff-chips__file">{diff.file}</span>
                    <span className="tx-bui-diff-chips__add">
                      +
                      {diff.add}
                    </span>
                    {diff.del > 0 && (
                      <span className="tx-bui-diff-chips__del">
                        &#8722;
                        {diff.del}
                      </span>
                    )}
                  </>
                )}
          </button>
        )
      })}

      {moreCount > 0 && (
        <button
          type="button"
          className="tx-bui-diff-chips__more"
          style={{ '--tx-bui-diff-chips-index': diffs.length } as CSSProperties}
          onClick={onMore}
        >
          {moreLabelFormatter(moreCount)}
        </button>
      )}

      {activeDiff && hasDocument() && createPortal(
        <div
          ref={popoverRef}
          className="tx-bui-diff-chips__popover"
          role="region"
          aria-label={activeDiff.file}
          style={{ top: `${popoverPos.top}px`, left: `${popoverPos.left}px` }}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClose}
        >
          <div className="tx-bui-diff-chips__popover-head">
            <span className="tx-bui-diff-chips__popover-file">{activeDiff.file}</span>
            <span className="tx-bui-diff-chips__popover-counts">
              <span className="tx-bui-diff-chips__add">
                +
                {activeDiff.add}
              </span>
              {activeDiff.del > 0 && (
                <span className="tx-bui-diff-chips__del">
                  &#8722;
                  {activeDiff.del}
                </span>
              )}
            </span>
          </div>
          <div className="tx-bui-diff-chips__popover-code">
            {activeDiff.lines?.map((line, lineIdx) => (
              <div
                key={lineIdx}
                className={cn(
                  'tx-bui-diff-chips__popover-line',
                  line.kind && line.kind !== 'context' ? `is-${line.kind}` : undefined,
                )}
              >
                <span className="tx-bui-diff-chips__popover-sign" aria-hidden="true">{lineMarker(line)}</span>
                <span className="tx-bui-diff-chips__popover-text">{line.text}</span>
              </div>
            ))}
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
})

TxDiffChips.displayName = 'TxDiffChips'

export interface TxToolChipsHandle {
  expand: (id: string) => void
  collapse: (id: string) => void
  expandAll: () => void
  collapseAll: () => void
}

export interface TxToolChipsProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onToggle'> {
  rows: ToolChipRow[]
  diffs?: ToolChipDiff[]
  summary?: string
  summaryFormatter?: (rowCount: number) => string
  open?: boolean
  defaultOpen?: boolean
  expandedRows?: string[]
  defaultExpandedRows?: string[]
  moreCount?: number
  moreLabelFormatter?: (count: number) => string
  renderRowIcon?: (props: { row: ToolChipRow }) => ReactNode
  renderChip?: (props: { row: ToolChipRow }) => ReactNode
  renderDetail?: (props: { row: ToolChipRow }) => ReactNode
  renderDiffs?: (props: { diffs: ToolChipDiff[] }) => ReactNode
  onOpenChange?: (open: boolean) => void
  onExpandedRowsChange?: (ids: string[]) => void
  onToggle?: (id: string, expanded: boolean) => void
  onRowClick?: (row: ToolChipRow) => void
  onDiffClick?: (diff: ToolChipDiff) => void
  onMore?: () => void
}

export type ToolChipsProps = TxToolChipsProps

function BuiltinRowIcon({ icon }: { icon?: string }) {
  if (icon === 'think') {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" />
      </svg>
    )
  }
  if (icon === 'write') {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z" />
      </svg>
    )
  }
  if (icon === 'run') {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M4 17l6-5-6-5M12 19h8" />
      </svg>
    )
  }
  if (icon === 'read') {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6" />
      </svg>
    )
  }
  return null
}

export const TxToolChips = forwardRef<TxToolChipsHandle, TxToolChipsProps>((
  {
    rows,
    diffs = [],
    summary,
    summaryFormatter = (rowCount: number) => `${rowCount} tool call${rowCount === 1 ? '' : 's'}`,
    open,
    defaultOpen = true,
    expandedRows,
    defaultExpandedRows = [],
    moreCount = 0,
    moreLabelFormatter = (count: number) => `+${count} more`,
    renderRowIcon,
    renderChip,
    renderDetail,
    renderDiffs,
    onOpenChange,
    onExpandedRowsChange,
    onToggle,
    onRowClick,
    onDiffClick,
    onMore,
    className,
    ...rest
  },
  ref,
) => {
  const baseId = useId()
  const [isOpen, setIsOpen] = useControllableState<boolean>({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  })
  const [expanded, setExpanded] = useControllableState<string[]>({
    value: expandedRows,
    defaultValue: defaultExpandedRows,
    onChange: onExpandedRowsChange,
  })

  const expandedRef = useRef(expanded)
  expandedRef.current = expanded

  const summaryText = summary ?? summaryFormatter(rows.length)

  const toggleRow = useCallback((row: ToolChipRow) => {
    const currentlyOpen = expandedRef.current.includes(row.id)
    const next = currentlyOpen
      ? expandedRef.current.filter(id => id !== row.id)
      : [...expandedRef.current, row.id]
    setExpanded(next)
    onToggle?.(row.id, !currentlyOpen)
    onRowClick?.(row)
  }, [setExpanded, onToggle, onRowClick])

  useImperativeHandle(
    ref,
    () => ({
      expand(id: string) {
        if (expandedRef.current.includes(id))
          return
        const next = [...expandedRef.current, id]
        setExpanded(next)
        onToggle?.(id, true)
      },
      collapse(id: string) {
        if (!expandedRef.current.includes(id))
          return
        const next = expandedRef.current.filter(item => item !== id)
        setExpanded(next)
        onToggle?.(id, false)
      },
      expandAll() {
        setExpanded(rows.map(row => row.id))
      },
      collapseAll() {
        setExpanded([])
      },
    }),
    [rows, setExpanded, onToggle],
  )

  return (
    <div className={cn('tx-bui-tool-chips', className)} {...rest}>
      <button
        type="button"
        className="tx-bui-tool-chips__summary"
        aria-expanded={isOpen}
        aria-controls={baseId}
        onClick={() => setIsOpen(!isOpen)}
      >
        <svg
          className="tx-bui-tool-chips__summary-chevron"
          width="12"
          height="12"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
        <span className="tx-bui-tool-chips__summary-text">{summaryText}</span>
      </button>

      <div id={baseId} className={cn('tx-bui-tool-chips__collapse', { 'is-open': isOpen })}>
        <div className="tx-bui-tool-chips__clip">
          <ul className="tx-bui-tool-chips__rows">
            {rows.map((row, index) => {
              const rowOpen = expanded.includes(row.id)
              const rowBodyId = `${baseId}-row-${index}`
              return (
                <li key={row.id} className="tx-bui-tool-chips__row">
                  <button
                    type="button"
                    className={cn('tx-bui-tool-chips__row-button', { 'is-expanded': rowOpen })}
                    aria-expanded={rowOpen}
                    aria-controls={rowBodyId}
                    onClick={() => toggleRow(row)}
                  >
                    <span className="tx-bui-tool-chips__row-icon">
                      <span className="tx-bui-tool-chips__glyph" aria-hidden="true">
                        {renderRowIcon ? renderRowIcon({ row }) : <BuiltinRowIcon icon={row.icon} />}
                      </span>
                      <svg
                        className="tx-bui-tool-chips__row-chevron"
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </span>

                    <span className="tx-bui-tool-chips__row-label">{row.label}</span>

                    {(row.chip || renderChip) && (
                      <span className={cn('tx-bui-tool-chips__chip', { 'is-mono': row.mono })}>
                        {renderChip ? renderChip({ row }) : row.chip}
                      </span>
                    )}
                  </button>

                  <div
                    id={rowBodyId}
                    className={cn('tx-bui-tool-chips__detail-collapse', { 'is-open': rowOpen })}
                  >
                    <div className="tx-bui-tool-chips__detail-clip">
                      <div className={cn('tx-bui-tool-chips__detail', { 'is-mono': row.detailMono })}>
                        {renderDetail
                          ? renderDetail({ row })
                          : (row.detail ?? []).map((line, lineIdx) => (
                              <span
                                key={`${lineIdx}-${line.text}`}
                                className={cn('tx-bui-tool-chips__detail-line', line.tone ? `is-${line.tone}` : undefined)}
                              >
                                {line.text}
                              </span>
                            ))}
                      </div>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>

          {(diffs.length > 0 || renderDiffs) && (
            <div className="tx-bui-tool-chips__diffs">
              {renderDiffs
                ? renderDiffs({ diffs })
                : (
                    <TxDiffChips
                      diffs={diffs}
                      moreCount={moreCount}
                      moreLabelFormatter={moreLabelFormatter}
                      onSelect={onDiffClick}
                      onMore={onMore}
                    />
                  )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
})

TxToolChips.displayName = 'TxToolChips'
