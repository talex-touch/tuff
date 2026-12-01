// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import { writeClipboardText } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { BuiltinIcon } from '../../utils/icons'
import { useMorphWindow } from './shared'

export type DiffChangeKind = 'unchanged' | 'added' | 'removed' | 'modified'
export type DiffTablePlay = 'auto' | 'manual' | 'settled'
export type DiffTableAlign = 'left' | 'center' | 'right'
export type DiffTableViewMode = 'table' | 'unified' | 'split'

export interface DiffTableColumn<T = any> {
  key: string
  title: string
  dataIndex?: string
  width?: string | number
  align?: DiffTableAlign
  strikeOnRemove?: boolean
  tintText?: boolean
  format?: (value: any, row: T, index: number) => string
}

export interface DiffTableRow<T = any> {
  key: string | number
  data: T
  change?: DiffChangeKind
}

export interface DiffTableCounts {
  added: number
  removed: number
  modified: number
  total: number
}

export interface DiffHunkLine {
  type: 'context' | 'added' | 'removed'
  oldLine?: number
  newLine?: number
  content: string
}

export interface DiffHunk {
  id: string
  header: string
  lines: DiffHunkLine[]
}

export interface TxDiffTableHandle {
  play: () => void
  reset: () => void
  settle: () => void
  readonly stage: number
}

export interface TxDiffTableProps<T = any> extends Omit<HTMLAttributes<HTMLDivElement>, 'title' | 'onToggle'> {
  columns?: DiffTableColumn<T>[]
  rows?: DiffTableRow<T>[]
  /** Optional text-diff input: renders unified/split line diff with collapsible hunks. */
  oldText?: string
  newText?: string
  /** Optional precomputed hunks for unified/split text diff mode. */
  hunks?: DiffHunk[]
  /** View mode when using text diff (`unified` | `split`) or structured `table`. */
  viewMode?: DiffTableViewMode
  defaultViewMode?: DiffTableViewMode
  /** Show copy button in header bar. @default false */
  copyable?: boolean
  title?: string
  titleSlot?: ReactNode
  play?: DiffTablePlay
  stageDelays?: [number, number, number]
  duration?: number
  selectable?: boolean
  modelValue?: Array<string | number>
  acceptedKeys?: Array<string | number>
  footer?: boolean
  hint?: string
  hintSlot?: ReactNode
  summaryFormatter?: (counts: DiffTableCounts) => string
  applyLabelFormatter?: (count: number) => string
  rowToggleLabelFormatter?: (accepted: boolean, change: DiffChangeKind) => string
  renderCell?: (context: { row: DiffTableRow<T>, column: DiffTableColumn<T>, value: any, change: DiffChangeKind, index: number }) => ReactNode
  renderFooter?: (context: { counts: DiffTableCounts, accepted: Array<string | number> }) => ReactNode
  onStageChange?: (stage: number) => void
  onSettled?: () => void
  onAcceptedChange?: (keys: Array<string | number>) => void
  onToggle?: (payload: { key: string | number, accepted: boolean }) => void
  onApply?: (keys: Array<string | number>) => void
}

const TINT_STAGE = 2
const EXPAND_STAGE = 3
const SELECT_TRACK = '44px'

function computeLineDiffHunks(oldText: string, newText: string): DiffHunk[] {
  const a = oldText.split('\n')
  const b = newText.split('\n')
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array.from({ length: n + 1 }, () => 0))

  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (a[i] === b[j])
        dp[i]![j] = 1 + dp[i + 1]![j + 1]!
      else
        dp[i]![j] = Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!)
    }
  }

  const lines: DiffHunkLine[] = []
  let i = 0
  let j = 0
  let oldLine = 1
  let newLine = 1
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ type: 'context', oldLine, newLine, content: a[i]! })
      i += 1
      j += 1
      oldLine += 1
      newLine += 1
    }
    else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      lines.push({ type: 'removed', oldLine, content: a[i]! })
      i += 1
      oldLine += 1
    }
    else {
      lines.push({ type: 'added', newLine, content: b[j]! })
      j += 1
      newLine += 1
    }
  }
  while (i < m) {
    lines.push({ type: 'removed', oldLine, content: a[i]! })
    i += 1
    oldLine += 1
  }
  while (j < n) {
    lines.push({ type: 'added', newLine, content: b[j]! })
    j += 1
    newLine += 1
  }

  // Group into hunks separated by >= 4 consecutive context lines
  const hunks: DiffHunk[] = []
  let current: DiffHunkLine[] = []
  let ctxRun = 0
  const flush = () => {
    if (current.length === 0)
      return
    const firstOld = current.find(l => l.oldLine !== undefined)?.oldLine ?? 1
    const firstNew = current.find(l => l.newLine !== undefined)?.newLine ?? 1
    const oldCount = current.filter(l => l.type !== 'added').length
    const newCount = current.filter(l => l.type !== 'removed').length
    hunks.push({
      id: `hunk-${hunks.length}`,
      header: `@@ -${firstOld},${oldCount} +${firstNew},${newCount} @@`,
      lines: current,
    })
    current = []
  }

  for (const line of lines) {
    if (line.type === 'context') {
      ctxRun += 1
      if (ctxRun > 4 && current.some(l => l.type !== 'context')) {
        flush()
        continue
      }
    }
    else {
      ctxRun = 0
    }
    current.push(line)
  }
  flush()
  return hunks
}

function defaultSummary(tally: DiffTableCounts): string {
  const parts: string[] = []
  if (tally.removed)
    parts.push(`${tally.removed} removal${tally.removed === 1 ? '' : 's'}`)
  if (tally.added)
    parts.push(`${tally.added} addition${tally.added === 1 ? '' : 's'}`)
  if (tally.modified)
    parts.push(`${tally.modified} change${tally.modified === 1 ? '' : 's'}`)
  return parts.join(' · ')
}

function trackOf<T>(column: DiffTableColumn<T>): string {
  if (column.width === undefined)
    return 'minmax(0, 1fr)'
  return typeof column.width === 'number' ? `${column.width}px` : column.width
}

export const TxDiffTable = forwardRef<TxDiffTableHandle, TxDiffTableProps>((
  {
    columns = [],
    rows = [],
    oldText,
    newText,
    hunks: explicitHunks,
    viewMode: controlledViewMode,
    defaultViewMode,
    copyable = false,
    title,
    titleSlot,
    play: playMode = 'auto',
    stageDelays = [800, 1000, 1000],
    duration = 400,
    selectable = false,
    modelValue,
    acceptedKeys: controlledAcceptedKeys,
    footer = false,
    hint = '',
    hintSlot,
    summaryFormatter,
    applyLabelFormatter,
    rowToggleLabelFormatter,
    renderCell,
    renderFooter,
    onStageChange,
    onSettled,
    onAcceptedChange,
    onToggle,
    onApply,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const isTextDiff = Boolean(explicitHunks?.length || oldText !== undefined || newText !== undefined)
  const [internalViewMode, setInternalViewMode] = useState<DiffTableViewMode>(
    defaultViewMode ?? (isTextDiff ? 'unified' : 'table'),
  )
  const activeViewMode = controlledViewMode ?? internalViewMode
  const [collapsedHunks, setCollapsedHunks] = useState<Record<string, boolean>>({})
  const [copied, setCopied] = useState(false)

  const computedHunks = useMemo(() => {
    if (explicitHunks?.length)
      return explicitHunks
    if (oldText !== undefined || newText !== undefined)
      return computeLineDiffHunks(oldText ?? '', newText ?? '')
    return []
  }, [explicitHunks, oldText, newText])

  // Stage state machine for structured table reveal
  const finalStage = stageDelays.length
  const [stage, setStage] = useState(() => (playMode === 'settled' ? finalStage : 0))
  const [easedTintChanges, setEasedTintChanges] = useState(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const stageRef = useRef(stage)
  stageRef.current = stage

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current)
      timerRef.current = null
    }
  }, [])

  const commitStage = useCallback((next: number, eased = false) => {
    if (next === stageRef.current)
      return
    const wasTinted = stageRef.current >= TINT_STAGE
    const willBeTinted = next >= TINT_STAGE
    stageRef.current = next
    setStage(next)
    if (eased && wasTinted !== willBeTinted)
      setEasedTintChanges(c => c + 1)
    onStageChange?.(next)
    if (next >= finalStage)
      onSettled?.()
  }, [finalStage, onStageChange, onSettled])

  const schedule = useCallback(() => {
    clearTimer()
    if (stageRef.current >= finalStage)
      return
    const delay = stageDelays[stageRef.current] ?? 0
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      commitStage(stageRef.current + 1, true)
      schedule()
    }, delay)
  }, [clearTimer, commitStage, finalStage, stageDelays])

  const play = useCallback(() => {
    schedule()
  }, [schedule])

  const reset = useCallback(() => {
    clearTimer()
    if (stageRef.current >= TINT_STAGE)
      setEasedTintChanges(c => c + 1)
    stageRef.current = 0
    setStage(0)
    onStageChange?.(0)
  }, [clearTimer, onStageChange])

  const settle = useCallback(() => {
    clearTimer()
    commitStage(finalStage)
  }, [clearTimer, commitStage, finalStage])

  useEffect(() => {
    if (playMode === 'settled')
      settle()
    else if (playMode === 'auto')
      play()
    else
      clearTimer()
    return clearTimer
  }, [playMode, play, settle, clearTimer])

  useImperativeHandle(ref, () => ({
    play,
    reset,
    settle,
    get stage() {
      return stageRef.current
    },
  }))

  const tinted = stage >= TINT_STAGE
  const expanded = stage >= EXPAND_STAGE
  const morphing = useMorphWindow(easedTintChanges, duration)

  // Accept / reject bookkeeping
  const controlledKeys = controlledAcceptedKeys ?? modelValue
  const [internalRejected, setInternalRejected] = useState<Set<string | number>>(() => new Set())
  const changedKeys = useMemo(
    () => rows.filter(r => (r.change ?? 'unchanged') !== 'unchanged').map(r => r.key),
    [rows],
  )
  const acceptedKeys = useMemo<Array<string | number>>(
    () => controlledKeys ?? changedKeys.filter(k => !internalRejected.has(k)),
    [controlledKeys, changedKeys, internalRejected],
  )
  const acceptedSet = useMemo(() => new Set(acceptedKeys), [acceptedKeys])

  const toggleRow = (row: DiffTableRow) => {
    const change = row.change ?? 'unchanged'
    if (!selectable || change === 'unchanged')
      return
    const key = row.key
    const accepted = !acceptedSet.has(key)
    const nextKeys = accepted
      ? changedKeys.filter(c => c === key || acceptedSet.has(c))
      : acceptedKeys.filter(c => c !== key)
    if (controlledKeys === undefined) {
      setInternalRejected((prev) => {
        const next = new Set(prev)
        if (accepted)
          next.delete(key)
        else
          next.add(key)
        return next
      })
    }
    onAcceptedChange?.(nextKeys)
    onToggle?.({ key, accepted })
  }

  const counts = useMemo<DiffTableCounts>(() => {
    if (isTextDiff && activeViewMode !== 'table') {
      let added = 0
      let removed = 0
      for (const h of computedHunks) {
        for (const l of h.lines) {
          if (l.type === 'added')
            added += 1
          else if (l.type === 'removed')
            removed += 1
        }
      }
      return { added, removed, modified: 0, total: added + removed }
    }
    let added = 0
    let removed = 0
    let modified = 0
    for (const row of rows) {
      if (!acceptedSet.has(row.key))
        continue
      const change = row.change ?? 'unchanged'
      if (change === 'added')
        added += 1
      else if (change === 'removed')
        removed += 1
      else if (change === 'modified')
        modified += 1
    }
    return { added, removed, modified, total: added + removed + modified }
  }, [isTextDiff, activeViewMode, computedHunks, rows, acceptedSet])

  const gridTemplateColumns = useMemo(() => {
    const tracks = columns.map(trackOf)
    if (!selectable)
      return tracks.join(' ')
    const share = `${SELECT_TRACK} / ${Math.max(1, tracks.length)}`
    const shrunk = tracks.map(track => (track.endsWith('%') ? `calc(${track} - ${share})` : track))
    return `${shrunk.join(' ')} ${SELECT_TRACK}`
  }, [columns, selectable])

  const columnSpan = columns.length + (selectable ? 1 : 0)

  const cellValue = (row: DiffTableRow, column: DiffTableColumn) => {
    const key = column.dataIndex ?? column.key
    return (row.data as Record<string, any> | undefined)?.[key]
  }

  const formatCell = (row: DiffTableRow, column: DiffTableColumn, index: number) => {
    const val = cellValue(row, column)
    if (column.format)
      return column.format(val, row.data, index)
    return val == null ? '' : String(val)
  }

  const toggleLabel = (accepted: boolean, change: DiffChangeKind) => {
    if (rowToggleLabelFormatter)
      return rowToggleLabelFormatter(accepted, change)
    return accepted ? 'Reject this change' : 'Accept this change'
  }

  const handleCopy = async () => {
    const payload = isTextDiff
      ? computedHunks.map(h => `${h.header}\n${h.lines.map(l => `${l.type === 'added' ? '+' : l.type === 'removed' ? '-' : ' '}${l.content}`).join('\n')}`).join('\n')
      : rows.map(r => columns.map((c, idx) => formatCell(r, c, idx)).join('\t')).join('\n')
    try {
      await writeClipboardText(payload)
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    }
    catch {
      // clipboard unavailable
    }
  }

  const summaryText = (summaryFormatter ?? defaultSummary)(counts)
  const applyLabel = applyLabelFormatter
    ? applyLabelFormatter(counts.total)
    : `Apply ${counts.total} change${counts.total === 1 ? '' : 's'}`

  const shellStyle = {
    '--tx-bui-diff-table-duration': `${duration}ms`,
    ...style,
  } as CSSProperties

  return (
    <div
      className={cn('tx-bui-diff-table', { 'is-morphing': morphing }, className)}
      style={shellStyle}
      {...rest}
    >
      <div className="tx-bui-diff-table__shell">
        {(title || titleSlot || hint || hintSlot || isTextDiff || copyable) && (
          <div className="tx-bui-diff-table__bar">
            <span className="tx-bui-diff-table__title">{titleSlot ?? title}</span>
            <div className="tx-bui-diff-table__bar-actions">
              {(hint || hintSlot) && <span className="tx-bui-diff-table__hint">{hintSlot ?? hint}</span>}
              {isTextDiff && (
                <div className="tx-bui-diff-table__modes" role="tablist" aria-label="Diff view mode">
                  <button
                    type="button"
                    role="tab"
                    className={cn('tx-bui-diff-table__mode', { 'is-active': activeViewMode === 'unified' })}
                    aria-selected={activeViewMode === 'unified'}
                    onClick={() => setInternalViewMode('unified')}
                  >
                    Unified
                  </button>
                  <button
                    type="button"
                    role="tab"
                    className={cn('tx-bui-diff-table__mode', { 'is-active': activeViewMode === 'split' })}
                    aria-selected={activeViewMode === 'split'}
                    onClick={() => setInternalViewMode('split')}
                  >
                    Split
                  </button>
                </div>
              )}
              {(copyable || isTextDiff) && (
                <button
                  type="button"
                  className="tx-bui-diff-table__copy"
                  onClick={() => { void handleCopy() }}
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              )}
            </div>
          </div>
        )}

        {isTextDiff && activeViewMode !== 'table'
          ? (
              <div className={cn('tx-bui-diff-table__hunks', `tx-bui-diff-table__hunks--${activeViewMode}`)}>
                {computedHunks.map((hunk) => {
                  const collapsed = Boolean(collapsedHunks[hunk.id])
                  return (
                    <div key={hunk.id} className="tx-bui-diff-table__hunk">
                      <button
                        type="button"
                        className="tx-bui-diff-table__hunk-header"
                        aria-expanded={!collapsed}
                        onClick={() => setCollapsedHunks(prev => ({ ...prev, [hunk.id]: !prev[hunk.id] }))}
                      >
                        <span aria-hidden="true">{collapsed ? '▸' : '▾'}</span>
                        <span>{hunk.header}</span>
                      </button>

                      {!collapsed && activeViewMode === 'unified' && (
                        <div className="tx-bui-diff-table__lines">
                          {hunk.lines.map((line, lIdx) => (
                            <div key={lIdx} className={cn('tx-bui-diff-table__line', `is-${line.type}`)}>
                              <span className="tx-bui-diff-table__ln">{line.oldLine ?? ''}</span>
                              <span className="tx-bui-diff-table__ln">{line.newLine ?? ''}</span>
                              <span className="tx-bui-diff-table__sigil" aria-hidden="true">
                                {line.type === 'added' ? '+' : line.type === 'removed' ? '-' : ' '}
                              </span>
                              <code className="tx-bui-diff-table__code">{line.content}</code>
                            </div>
                          ))}
                        </div>
                      )}

                      {!collapsed && activeViewMode === 'split' && (
                        <div className="tx-bui-diff-table__split">
                          {hunk.lines.map((line, lIdx) => (
                            <div key={lIdx} className="tx-bui-diff-table__split-row">
                              <div className={cn('tx-bui-diff-table__split-cell', line.type === 'removed' ? 'is-removed' : line.type === 'added' ? 'is-empty' : 'is-context')}>
                                <span className="tx-bui-diff-table__ln">{line.type !== 'added' ? (line.oldLine ?? '') : ''}</span>
                                <code className="tx-bui-diff-table__code">{line.type !== 'added' ? line.content : ''}</code>
                              </div>
                              <div className={cn('tx-bui-diff-table__split-cell', line.type === 'added' ? 'is-added' : line.type === 'removed' ? 'is-empty' : 'is-context')}>
                                <span className="tx-bui-diff-table__ln">{line.type !== 'removed' ? (line.newLine ?? '') : ''}</span>
                                <code className="tx-bui-diff-table__code">{line.type !== 'removed' ? line.content : ''}</code>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            )
          : (
              <table className="tx-bui-diff-table__table">
                <colgroup>
                  {columns.map(col => (
                    <col key={col.key} style={col.width === undefined ? undefined : { width: trackOf(col) }} />
                  ))}
                  {selectable && <col style={{ width: SELECT_TRACK }} />}
                </colgroup>
                <thead>
                  <tr>
                    {columns.map(col => (
                      <th key={col.key} scope="col" className={cn('tx-bui-diff-table__th', `is-align-${col.align ?? 'left'}`)}>
                        {col.title}
                      </th>
                    ))}
                    {selectable && (
                      <th scope="col" className="tx-bui-diff-table__th">
                        <span className="tx-bui-diff-table__sr">{toggleLabel(false, 'modified')}</span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((row, index) => {
                    const change: DiffChangeKind = row.change ?? 'unchanged'
                    const accepted = acceptedSet.has(row.key)
                    const marks = tinted && (change === 'removed' || change === 'modified')

                    if (change === 'added') {
                      return (
                        <tr key={row.key} className="tx-bui-diff-table__added">
                          <td colSpan={columnSpan} className="tx-bui-diff-table__added-cell">
                            <div className={cn('tx-bui-diff-table__reveal', { 'is-open': expanded })}>
                              <div className="tx-bui-diff-table__reveal-inner">
                                <div
                                  className="tx-bui-diff-table__added-grid"
                                  style={{ gridTemplateColumns }}
                                  aria-hidden={expanded ? undefined : true}
                                >
                                  {columns.map(col => (
                                    <span key={col.key} className={cn('tx-bui-diff-table__cell is-added', `is-align-${col.align ?? 'left'}`)}>
                                      {renderCell ? renderCell({ row, column: col, value: cellValue(row, col), change, index }) : formatCell(row, col, index)}
                                    </span>
                                  ))}
                                  {selectable && (
                                    <span className="tx-bui-diff-table__cell is-select">
                                      <button
                                        type="button"
                                        className={cn('tx-bui-diff-table__accept is-added', { 'is-on': accepted })}
                                        aria-pressed={accepted}
                                        aria-label={toggleLabel(accepted, change)}
                                        onClick={(e) => {
                                          e.stopPropagation()
                                          toggleRow(row)
                                        }}
                                      >
                                        <BuiltinIcon name="check" size={12} />
                                      </button>
                                    </span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                        </tr>
                      )
                    }

                    return (
                      <tr
                        key={row.key}
                        className={cn('tx-bui-diff-table__row', `is-${change}`, {
                          'is-tinted': tinted,
                          'is-toggleable': selectable && change !== 'unchanged',
                        })}
                        onClick={() => toggleRow(row)}
                      >
                        {columns.map(col => (
                          <td
                            key={col.key}
                            className={cn('tx-bui-diff-table__cell', `is-align-${col.align ?? 'left'}`, {
                              'is-tinted': marks && col.tintText !== false,
                              'is-struck': marks && change === 'removed' && Boolean(col.strikeOnRemove),
                            })}
                          >
                            {renderCell ? renderCell({ row, column: col, value: cellValue(row, col), change, index }) : formatCell(row, col, index)}
                          </td>
                        ))}
                        {selectable && (
                          <td className="tx-bui-diff-table__cell is-select">
                            {change !== 'unchanged' && (
                              <button
                                type="button"
                                className={cn('tx-bui-diff-table__accept', `is-${change}`, { 'is-on': accepted })}
                                aria-pressed={accepted}
                                aria-label={toggleLabel(accepted, change)}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  toggleRow(row)
                                }}
                              >
                                <BuiltinIcon name="check" size={12} />
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            )}

        {renderFooter
          ? renderFooter({ counts, accepted: acceptedKeys })
          : footer && (
            <div className="tx-bui-diff-table__foot">
              <span className="tx-bui-diff-table__summary">{summaryText}</span>
              <button
                type="button"
                className="tx-bui-diff-table__apply"
                disabled={counts.total === 0}
                onClick={() => onApply?.(acceptedKeys)}
              >
                {applyLabel}
              </button>
            </div>
          )}
      </div>
    </div>
  )
})

TxDiffTable.displayName = 'TxDiffTable'
