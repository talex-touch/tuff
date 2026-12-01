import type { HTMLAttributes, ReactNode } from 'react'
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useControllableState } from '../../hooks/useControllableState'
import { cn } from '../../utils/cn'
import { TxAutoSizer } from '../pro/auto-sizer'
import { TxPopover } from '../TxPopover'
import { useMorphWindow } from './shared'

export type TxVersionChannelTone = 'stable' | 'preview' | 'nightly' | 'neutral'
export type TxVersionCapsulePanel = 'download' | 'history' | null

export interface TxVersionCapsulePanelSlotProps {
  close: () => void
  openHistory: () => void
  openDownload: () => void
}

export interface TxVersionCapsuleHandle {
  close: () => void
  openDownload: () => void
  openHistory: () => void
}

export interface TxVersionCapsuleProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  version: string
  channel?: string
  tone?: TxVersionChannelTone
  historyLabel?: string
  showHistoryLabel?: boolean
  downloadLabel?: string
  viewMoreLabel?: string
  backLabel?: string
  showViewMore?: boolean
  panel?: TxVersionCapsulePanel
  defaultPanel?: TxVersionCapsulePanel
  disabled?: boolean
  closeOnClickOutside?: boolean
  closeOnEsc?: boolean
  downloadPanel?: ReactNode | ((slot: TxVersionCapsulePanelSlotProps) => ReactNode)
  historyPanel?: ReactNode | ((slot: TxVersionCapsulePanelSlotProps) => ReactNode)
  onPanelChange?: (panel: TxVersionCapsulePanel) => void
  onDownload?: () => void
  onHistory?: () => void
}

export const TxVersionCapsule = forwardRef<TxVersionCapsuleHandle, TxVersionCapsuleProps>((
  {
    version,
    channel,
    tone = 'preview',
    historyLabel = 'History',
    showHistoryLabel = false,
    downloadLabel = 'Download this build',
    viewMoreLabel = 'View more',
    backLabel = 'Back',
    showViewMore = true,
    panel: controlledPanel,
    defaultPanel = null,
    disabled = false,
    closeOnClickOutside = true,
    closeOnEsc = true,
    downloadPanel,
    historyPanel,
    onPanelChange,
    onDownload,
    onHistory,
    className,
    ...rest
  },
  ref,
) => {
  const downloadRef = useRef<HTMLButtonElement | null>(null)
  const historyRef = useRef<HTMLButtonElement | null>(null)
  const [slideDir, setSlideDir] = useState<'none' | 'forward' | 'backward'>('none')

  const [activePanel, setActivePanel] = useControllableState<TxVersionCapsulePanel>({
    value: disabled ? null : controlledPanel,
    defaultValue: disabled ? null : defaultPanel,
    onChange: onPanelChange,
  })

  const morphing = useMorphWindow(activePanel, 200)
  const hasDownload = downloadPanel !== undefined && downloadPanel !== null
  const hasHistory = historyPanel !== undefined && historyPanel !== null
  const hasBoth = hasDownload && hasHistory

  const setPanel = (next: TxVersionCapsulePanel) => {
    if (disabled && next)
      return
    if (activePanel === 'download' && next === 'history')
      setSlideDir('forward')
    else if (activePanel === 'history' && next === 'download')
      setSlideDir('backward')
    else
      setSlideDir('none')
    setActivePanel(next)
  }

  const close = () => {
    const prev = activePanel
    setPanel(null)
    if (prev === 'download')
      downloadRef.current?.focus()
    else if (prev === 'history')
      historyRef.current?.focus()
  }

  const openDownload = () => {
    if (!disabled && hasDownload)
      setPanel('download')
  }

  const openHistory = () => {
    if (!disabled && hasHistory)
      setPanel('history')
  }

  useEffect(() => {
    if (disabled && activePanel !== null)
      setActivePanel(null)
  }, [disabled, activePanel, setActivePanel])

  useImperativeHandle(ref, () => ({
    close,
    openDownload,
    openHistory,
  }))

  const toggle = (target: 'download' | 'history') => {
    if (disabled)
      return
    const supported = target === 'download' ? hasDownload : hasHistory
    if (supported)
      setPanel(activePanel === target ? null : target)
    if (target === 'download')
      onDownload?.()
    else
      onHistory?.()
  }

  const popoverOpen = Boolean(
    activePanel === 'download' ? hasDownload : activePanel === 'history' ? hasHistory : false,
  )

  const slotApi: TxVersionCapsulePanelSlotProps = { close, openDownload, openHistory }

  const renderPanelContent = () => {
    if (!popoverOpen)
      return null
    return (
      <div className={cn('tx-vc-pop', { 'has-drilldown': hasBoth })} data-slide={slideDir}>
        <TxAutoSizer width={false} height durationMs={240} outerClass="tx-vc-vp">
          {activePanel === 'download' && (
            <div key="download" className="tx-vc-pn">
              {typeof downloadPanel === 'function' ? downloadPanel(slotApi) : downloadPanel}
              {hasBoth && showViewMore && (
                <div className="tx-vc-mw">
                  <button
                    type="button"
                    className="tx-version-capsule__more-btn tx-vc-mb"
                    onClick={openHistory}
                  >
                    <span>{viewMoreLabel}</span>
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m6 4 4 4-4 4" />
                    </svg>
                  </button>
                </div>
              )}
            </div>
          )}

          {activePanel === 'history' && (
            <div key="history" className="tx-vc-pn">
              {hasBoth && (
                <div className="tx-vc-nav">
                  <button
                    type="button"
                    className="tx-version-capsule__back-btn tx-vc-bb"
                    onClick={openDownload}
                  >
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="m10 4-4 4 4 4" />
                    </svg>
                    <span>{backLabel}</span>
                  </button>
                  <span className="tx-vc-nt">{historyLabel}</span>
                </div>
              )}
              {typeof historyPanel === 'function' ? historyPanel(slotApi) : historyPanel}
            </div>
          )}
        </TxAutoSizer>
      </div>
    )
  }

  return (
    <div
      className={cn(
        'tx-version-capsule',
        `tx-version-capsule--${tone}`,
        { 'is-disabled': disabled, 'is-morphing': morphing },
        className,
      )}
      {...rest}
    >
      <TxPopover
        open={popoverOpen}
        trigger="manual"
        placement="bottom"
        offset={8}
        minWidth={292}
        maxWidth={324}
        matchReferenceWidth={false}
        panelRadius={16}
        panelPadding={8}
        disabled={disabled}
        closeOnClickOutside={closeOnClickOutside}
        closeOnEsc={closeOnEsc}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && activePanel !== null)
            setPanel(null)
        }}
        reference={(
          <div className="tx-vc-bar">
            <button
              ref={downloadRef}
              type="button"
              className={cn('tx-vc-seg tx-version-capsule__segment--download', { 'is-open': activePanel === 'download' })}
              disabled={disabled}
              aria-label={downloadLabel}
              aria-expanded={activePanel === 'download'}
              aria-haspopup="dialog"
              onClick={() => toggle('download')}
            >
              {channel
                ? (
                    <span className="tx-vc-cb">
                      <span className="tx-vc-dot" aria-hidden="true" />
                      <span className="tx-version-capsule__channel tx-vc-ch-t">{channel}</span>
                    </span>
                  )
                : <span className="tx-vc-dot" aria-hidden="true" />}
              <span className="tx-version-capsule__version tx-vc-ver">{version}</span>
              <svg className="tx-vc-gl" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <path d="m7 10 5 5 5-5" />
                <path d="M12 15V3" />
              </svg>
            </button>

            <span className="tx-vc-div" aria-hidden="true" />

            <button
              ref={historyRef}
              type="button"
              className={cn('tx-vc-seg tx-vc-hs tx-version-capsule__segment--history', {
                'is-open': activePanel === 'history',
                'has-label': showHistoryLabel,
              })}
              disabled={disabled}
              aria-label={historyLabel}
              title={historyLabel}
              aria-expanded={activePanel === 'history'}
              aria-haspopup="dialog"
              onClick={() => toggle('history')}
            >
              {showHistoryLabel && <span className="tx-vc-hl">{historyLabel}</span>}
              <svg className="tx-vc-ch" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="m6 9 6 6 6-6" />
              </svg>
            </button>
          </div>
        )}
      >
        {renderPanelContent()}
      </TxPopover>
    </div>
  )
})
TxVersionCapsule.displayName = 'TxVersionCapsule'

/* ─── TxVersionDownloadPanel ───────────────────────────────────────────────── */

export interface TxVersionBuild {
  id: string
  name: string
  meta?: string
  href?: string
  recommended?: boolean
  icon?: string
}

export interface TxVersionNotice {
  tone?: 'warning' | 'success'
  title: string
  description?: string
  points?: string[]
}

export interface TxVersionDownloadPanelProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  notice?: TxVersionNotice
  builds?: TxVersionBuild[]
  buildsLabel?: string
  downloadLabel?: string
  emptyText?: string
  footer?: ReactNode
  onSelect?: (id: string) => void
}

export const TxVersionDownloadPanel = forwardRef<HTMLDivElement, TxVersionDownloadPanelProps>((
  {
    notice,
    builds = [],
    buildsLabel = 'Choose a build',
    downloadLabel = 'Download',
    emptyText = 'No builds published yet.',
    footer,
    onSelect,
    className,
    ...rest
  },
  ref,
) => {
  const noticeTone = notice?.tone ?? 'warning'
  const highlightedId = builds.find(b => b.recommended)?.id

  return (
    <div ref={ref} className={cn('tx-version-download-panel tx-vp', className)} {...rest}>
      {notice && (
        <div className={cn('tx-vd-n', `tx-version-download-panel__notice--${noticeTone}`)}>
          <div className="tx-vd-nh">
            <span className="tx-vd-ni" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                {noticeTone === 'success'
                  ? (
                      <>
                        <path d="M3.85 8.62a4 4 0 0 1 4.78-4.77 4 4 0 0 1 6.74 0 4 4 0 0 1 4.78 4.78 4 4 0 0 1 0 6.74 4 4 0 0 1-4.77 4.78 4 4 0 0 1-6.75 0 4 4 0 0 1-4.78-4.77 4 4 0 0 1 0-6.76Z" />
                        <path d="m9 12 2 2 4-4" />
                      </>
                    )
                  : (
                      <>
                        <path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" />
                        <path d="M12 9v4" />
                        <path d="M12 17h.01" />
                      </>
                    )}
              </svg>
            </span>
            <span className="tx-version-download-panel__notice-title tx-vd-nt">{notice.title}</span>
          </div>
          {notice.description && <p className="tx-vd-nd">{notice.description}</p>}
          {notice.points && notice.points.length > 0 && (
            <ul className="tx-version-download-panel__points tx-vd-pts">
              {notice.points.map(pt => <li key={pt}>{pt}</li>)}
            </ul>
          )}
        </div>
      )}

      <div className="tx-vd-bs">
        {buildsLabel && <p className="tx-vd-bl">{buildsLabel}</p>}
        {builds.length === 0 && <p className="tx-version-download-panel__empty tx-vd-em">{emptyText}</p>}

        {builds.map((build) => {
          const isRec = build.id === highlightedId
          const inner = (
            <>
              <span className="tx-vd-bm">
                {build.icon && <span className={cn('tx-vd-bi', build.icon)} aria-hidden="true" />}
                <span className="tx-vd-bt">
                  <span className="tx-version-download-panel__build-name tx-vd-bn">{build.name}</span>
                  {build.meta && <span className="tx-vd-bme">{build.meta}</span>}
                </span>
              </span>
              {isRec
                ? (
                    <span className="tx-version-download-panel__cta tx-vd-cta">
                      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <path d="m7 10 5 5 5-5" />
                        <path d="M12 15V3" />
                      </svg>
                      {downloadLabel}
                    </span>
                  )
                : (
                    <svg className="tx-vd-bg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <path d="m7 10 5 5 5-5" />
                      <path d="M12 15V3" />
                    </svg>
                  )}
            </>
          )

          if (build.href) {
            return (
              <a
                key={build.id}
                className={cn('tx-version-download-panel__build tx-vd-b', { 'is-recommended': isRec })}
                href={build.href}
                download
                onClick={() => onSelect?.(build.id)}
              >
                {inner}
              </a>
            )
          }
          return (
            <button
              key={build.id}
              type="button"
              className={cn('tx-version-download-panel__build tx-vd-b', { 'is-recommended': isRec })}
              onClick={() => onSelect?.(build.id)}
            >
              {inner}
            </button>
          )
        })}
      </div>

      {footer && <div className="tx-vp-ft">{footer}</div>}
    </div>
  )
})
TxVersionDownloadPanel.displayName = 'TxVersionDownloadPanel'

/* ─── TxVersionHistoryPanel ────────────────────────────────────────────────── */

export interface TxVersionHistoryEntry {
  id: string
  tag: string
  channel?: string
  tone?: TxVersionChannelTone
  date?: string
  note?: string
  href?: string
}

export interface TxVersionChannelFilter {
  value: string
  label: string
  match?: (entry: TxVersionHistoryEntry) => boolean
}

export interface TxVersionHistoryPanelProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  title?: string
  latest?: TxVersionHistoryEntry
  entries?: TxVersionHistoryEntry[]
  latestLabel?: string
  countLabel?: string
  notesLabel?: string
  emptyText?: string
  filters?: TxVersionChannelFilter[]
  filter?: string
  defaultFilter?: string
  filterable?: boolean
  allFilterLabel?: string
  footer?: ReactNode
  onSelect?: (entry: TxVersionHistoryEntry) => void
  onFilterChange?: (value: string) => void
}

export const TxVersionHistoryPanel = forwardRef<HTMLDivElement, TxVersionHistoryPanelProps>((
  {
    title = 'Version history',
    latest,
    entries = [],
    latestLabel = 'LATEST',
    countLabel,
    notesLabel = 'What\'s new',
    emptyText = 'No releases published yet.',
    filters,
    filter: controlledFilter,
    defaultFilter,
    filterable = true,
    allFilterLabel = 'All',
    footer,
    onSelect,
    onFilterChange,
    className,
    ...rest
  },
  ref,
) => {
  const resolvedFilters = useMemo<TxVersionChannelFilter[]>(() => {
    if (!filterable)
      return []
    if (filters?.length)
      return filters
    const all: TxVersionHistoryEntry[] = [...(latest ? [latest] : []), ...entries]
    const seen = new Map<string, string>()
    for (const entry of all) {
      const raw = entry.channel?.trim()
      if (!raw)
        continue
      const key = raw.toLowerCase()
      if (!seen.has(key))
        seen.set(key, raw)
    }
    if (seen.size < 2)
      return []
    return [
      { value: 'all', label: allFilterLabel },
      ...Array.from(seen.entries()).map(([val, lbl]) => ({
        value: val,
        label: lbl.length <= 4 ? lbl : `${lbl.charAt(0).toUpperCase()}${lbl.slice(1).toLowerCase()}`,
      })),
    ]
  }, [filterable, filters, latest, entries, allFilterLabel])

  const [activeFilter, setActiveFilter] = useControllableState<string>({
    value: controlledFilter,
    defaultValue: defaultFilter ?? resolvedFilters[0]?.value ?? 'all',
    onChange: onFilterChange,
  })

  const matchesEntry = (entry: TxVersionHistoryEntry): boolean => {
    if (!controlledFilter && resolvedFilters.length === 0)
      return true
    if (!activeFilter || activeFilter === 'all')
      return true
    const spec = (filters ?? resolvedFilters).find(item => item.value === activeFilter)
    if (spec?.match)
      return spec.match(entry)
    const target = activeFilter.toLowerCase()
    return entry.channel?.trim().toLowerCase() === target || entry.tone?.toLowerCase() === target
  }

  const filteredLatest = latest && matchesEntry(latest) ? latest : undefined
  const filteredEntries = entries.filter(matchesEntry)
  const isEmpty = !filteredLatest && filteredEntries.length === 0

  return (
    <div ref={ref} className={cn('tx-version-history-panel tx-vp', className)} {...rest}>
      <header className="tx-vh-hd">
        <span className="tx-vh-ti">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
            <path d="M3 3v5h5" />
            <path d="M12 7v5l4 2" />
          </svg>
          {title}
        </span>
        {countLabel && <span className="tx-version-history-panel__count tx-vh-dt">{countLabel}</span>}
      </header>

      {resolvedFilters.length > 0 && (
        <div className="tx-vh-fs" role="tablist" aria-label="Filter releases by channel">
          {resolvedFilters.map(item => (
            <button
              key={item.value}
              type="button"
              role="tab"
              className={cn('tx-version-history-panel__filter tx-vh-f', { 'is-active': activeFilter === item.value })}
              aria-selected={activeFilter === item.value}
              onClick={() => setActiveFilter(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
      )}

      <div className="tx-vh-b">
        {isEmpty && <p className="tx-version-history-panel__empty tx-vh-em">{emptyText}</p>}

        {filteredLatest && (() => {
          const latestInner = (
            <>
              <div className="tx-vh-lt">
                <span className="tx-vh-li">
                  {filteredLatest.channel && <span className="tx-vh-ch">{filteredLatest.channel}</span>}
                  <span className="tx-version-history-panel__latest-tag tx-vh-ltag">{filteredLatest.tag}</span>
                </span>
                <span className="tx-vh-lb">{latestLabel}</span>
              </div>
              {filteredLatest.note && <p className="tx-version-history-panel__latest-note tx-vh-ln">{filteredLatest.note}</p>}
              <div className="tx-vh-lf">
                {filteredLatest.date && <span className="tx-vh-dt">{filteredLatest.date}</span>}
                <span className="tx-vh-nc">
                  {notesLabel}
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M5 12h14" />
                    <path d="m12 5 7 7-7 7" />
                  </svg>
                </span>
              </div>
            </>
          )
          const cls = cn('tx-version-history-panel__latest tx-vh-l', `tx-version-history-panel--${filteredLatest.tone ?? 'preview'}`)
          return filteredLatest.href
            ? <a className={cls} href={filteredLatest.href} onClick={() => onSelect?.(filteredLatest)}>{latestInner}</a>
            : <button type="button" className={cls} onClick={() => onSelect?.(filteredLatest)}>{latestInner}</button>
        })()}

        {filteredEntries.map((entry) => {
          const rowInner = (
            <>
              <span className="tx-vh-rm">
                <span className="tx-vh-rd" aria-hidden="true" />
                <span className="tx-version-history-panel__row-tag tx-vh-rt">{entry.tag}</span>
              </span>
              <span className="tx-vh-rme">
                {entry.channel && <span className="tx-vh-rc">{entry.channel}</span>}
                {entry.date && <span className="tx-vh-dt">{entry.date}</span>}
              </span>
            </>
          )
          const cls = cn('tx-version-history-panel__row tx-vh-r', `tx-version-history-panel--${entry.tone ?? 'preview'}`)
          return entry.href
            ? <a key={entry.id} className={cls} href={entry.href} onClick={() => onSelect?.(entry)}>{rowInner}</a>
            : <button key={entry.id} type="button" className={cls} onClick={() => onSelect?.(entry)}>{rowInner}</button>
        })}
      </div>

      {footer && <div className="tx-vp-ft">{footer}</div>}
    </div>
  )
})
TxVersionHistoryPanel.displayName = 'TxVersionHistoryPanel'
