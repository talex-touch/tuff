// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import type { TxEdgeFadeMaskHandle } from '../pro/edge-fade-mask'
import type { TxStreamRevealPreset, TxStreamState } from '../stream-pacer'
import type { CodeRunPayload, FreshChunks } from './stream-markdown-utils'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useSignal } from '../../hooks/useReactivity'
import { cn } from '../../utils/cn'
import { TxEdgeFadeMask } from '../pro/edge-fade-mask'
import { createReactiveStreamPacer, streamRevealDuration } from '../stream-pacer'
import { TxStreamCaret } from '../TxStreamText'
import { InternalCopyButton, useAutoTheme, useReducedMotion } from './_internal'
import { createFreshChunks, isRunnableShellLanguage } from './stream-markdown-utils'

export type { CodeRunPayload }

export type CodeDiffKind = 'context' | 'added' | 'removed'

export interface CodeDiffRow {
  content: string
  kind?: CodeDiffKind
  number?: number
}

export interface TxCodeStreamHandle {
  readonly state: TxStreamState
  replay: () => void
  skip: () => void
}

export interface TxCodeStreamProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onCopy'> {
  code: string
  lang?: string
  filename?: string
  langLabel?: string
  diff?: CodeDiffRow[]
  diffToggle?: boolean
  defaultView?: 'code' | 'diff'
  diffLabel?: string
  revealedLines?: number
  streaming?: boolean
  reveal?: TxStreamRevealPreset
  wordMs?: number
  maxLagMs?: number
  drainMs?: number
  pauseMs?: number
  reserve?: boolean
  paced?: boolean
  appear?: boolean
  caret?: boolean
  lineNumbers?: boolean
  theme?: 'light' | 'dark' | 'auto'
  copyable?: boolean
  copyLabel?: string
  copiedLabel?: string
  runnable?: boolean
  runLabel?: string
  ranLabel?: string
  runTitle?: string
  previewable?: boolean
  autoPreview?: boolean
  previewScripts?: boolean
  previewLabel?: string
  codeLabel?: string
  frameLabelFormatter?: (lang: string) => string
  minHeight?: number | string
  /** Optional host syntax highlighter returning per-line safe HTML or full `<pre><code>` HTML. */
  highlight?: (code: string, lang: string, theme: 'light' | 'dark') => string | null | Promise<string | null>
  /** Replaces the filename / label header pair. */
  header?: ReactNode
  /** Extra chrome beside the copy button. */
  actions?: ReactNode
  /** Replaces the stream caret while streaming mode is live. */
  renderCaret?: (state: TxStreamState) => ReactNode
  onCopy?: (code: string) => void
  onRun?: (payload: CodeRunPayload) => void
  onComplete?: () => void
  onStateChange?: (state: TxStreamState) => void
  onDone?: () => void
}

export type CodeStreamProps = TxCodeStreamProps

const WORD = /\s*\S+|\s+$/g

/**
 * Where each word of `code` ends. A word carries leading whitespace so newlines
 * and indentation arrive with the first word of the line.
 */
export function codeWordEnds(code: string): number[] {
  const ends: number[] = []
  for (const match of code.matchAll(WORD))
    ends.push((match.index ?? 0) + match[0].length)
  return ends
}

const PREVIEWABLE = new Set(['html', 'svg', 'xml'])
const RUN_FEEDBACK_MS = 1400
const STREAM_HIGHLIGHT_INTERVAL_MS = 120
const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\'': '&#39;' }

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, char => HTML_ESCAPES[char]!)
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

function splitHighlightedLines(html: string, expected: number): string[] | null {
  if (typeof DOMParser === 'undefined')
    return null
  const parsed = new DOMParser().parseFromString(html, 'text/html')
  const lines = parsed.querySelectorAll('code > .line')
  if (lines.length !== expected)
    return null
  return Array.from(lines, line => line.innerHTML)
}

function truncateHtml(html: string, length: number): string | null {
  if (!hasDocument())
    return null
  const template = document.createElement('template')
  template.innerHTML = html
  const walker = document.createTreeWalker(template.content, NodeFilter.SHOW_TEXT)
  const past: Text[] = []
  let remaining = length
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (remaining <= 0) {
      past.push(node)
    }
    else if (node.data.length > remaining) {
      node.data = node.data.slice(0, remaining)
      remaining = 0
    }
    else {
      remaining -= node.data.length
    }
  }
  for (const node of past)
    node.remove()
  return template.innerHTML
}

function lineMarkup(text: string, from: string | undefined, html: string | undefined): string {
  if (from === undefined || html === undefined)
    return escapeHtml(text)
  if (from === text)
    return html
  if (from.startsWith(text))
    return truncateHtml(html, text.length) ?? escapeHtml(text)
  if (text.startsWith(from))
    return html + escapeHtml(text.slice(from.length))
  return escapeHtml(text)
}

export const TxCodeStream = forwardRef<TxCodeStreamHandle, TxCodeStreamProps>((
  {
    code,
    lang = '',
    filename,
    langLabel,
    diff,
    diffToggle = false,
    defaultView = 'diff',
    diffLabel = 'Diff',
    revealedLines,
    streaming,
    reveal = 'blur',
    wordMs,
    maxLagMs,
    drainMs,
    pauseMs,
    reserve = false,
    paced = true,
    appear = false,
    caret = true,
    lineNumbers = true,
    theme = 'auto',
    copyable = true,
    copyLabel = 'Copy',
    copiedLabel = 'Copied',
    runnable = false,
    runLabel = 'Run',
    ranLabel = 'Ran',
    runTitle,
    previewable = true,
    autoPreview = false,
    previewScripts = false,
    previewLabel = 'Preview',
    codeLabel = 'Code',
    frameLabelFormatter = (l: string) => `${l} preview`,
    minHeight,
    highlight,
    header,
    actions,
    renderCaret,
    onCopy,
    onRun,
    onComplete,
    onStateChange,
    onDone,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const resolvedTheme = useAutoTheme(theme)
  const reduced = useReducedMotion()

  const diffRows = useMemo(() => diff ?? [], [diff])
  const hasDiffData = diffRows.length > 0
  const [viewMode, setViewMode] = useState<'code' | 'diff'>(defaultView)
  useEffect(() => {
    setViewMode(defaultView)
  }, [defaultView])

  const canToggleDiff = diffToggle && hasDiffData && Boolean(code.trim())
  const isDiff = hasDiffData && (!canToggleDiff || viewMode === 'diff')
  const live = streaming !== undefined && revealedLines === undefined && !isDiff

  const plainLines = useMemo(
    () => (isDiff ? diffRows.map(row => row.content) : code.split('\n')),
    [isDiff, diffRows, code],
  )
  const totalLines = plainLines.length

  const highlightSource = useMemo(
    () => (isDiff ? plainLines.join('\n') : code),
    [isDiff, plainLines, code],
  )

  const diffTally = useMemo(() => {
    let added = 0
    let removed = 0
    for (const row of diffRows) {
      if (row.kind === 'added')
        added += 1
      else if (row.kind === 'removed')
        removed += 1
    }
    return { added, removed }
  }, [diffRows])

  // Optional async syntax highlighting
  const [highlighted, setHighlighted] = useState<string[] | null>(null)
  const [highlightedFrom, setHighlightedFrom] = useState<string | null>(null)
  const highlightTokenRef = useRef(0)
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const clearTimer = () => {
      if (highlightTimerRef.current !== null) {
        clearTimeout(highlightTimerRef.current)
        highlightTimerRef.current = null
      }
    }

    if (!lang || !highlight) {
      clearTimer()
      highlightTokenRef.current += 1
      setHighlighted(null)
      setHighlightedFrom(null)
      return
    }

    const execute = () => {
      const expected = live ? highlightSource.split('\n').length : totalLines
      const token = ++highlightTokenRef.current
      void Promise.resolve(highlight(highlightSource, lang, resolvedTheme)).then((html) => {
        if (token !== highlightTokenRef.current)
          return
        const lines = html ? splitHighlightedLines(html, expected) : null
        setHighlighted(lines)
        setHighlightedFrom(lines ? highlightSource : null)
      })
    }

    if (live && streaming === true && hasWindow()) {
      if (highlightTimerRef.current === null) {
        highlightTimerRef.current = setTimeout(() => {
          highlightTimerRef.current = null
          execute()
        }, STREAM_HIGHLIGHT_INTERVAL_MS)
      }
      return clearTimer
    }

    clearTimer()
    execute()
    return clearTimer
  }, [highlightSource, lang, resolvedTheme, live, streaming, totalLines, highlight])

  // revealedLines mode
  const revealCount = useMemo(() => {
    if (revealedLines === undefined || revealedLines < 0)
      return totalLines
    return Math.min(Math.max(0, Math.trunc(revealedLines)), totalLines)
  }, [revealedLines, totalLines])

  const revealing = revealCount > 0 && revealCount < totalLines
  const showCaret = caret && revealing

  const prevRevealCountRef = useRef(revealCount)
  useEffect(() => {
    if (!live && revealCount >= totalLines && prevRevealCountRef.current < totalLines)
      onComplete?.()
    prevRevealCountRef.current = revealCount
  }, [live, revealCount, totalLines, onComplete])

  // Streaming mode pacer
  const wordEnds = useMemo(() => (live ? codeWordEnds(code) : []), [live, code])
  const preset: TxStreamRevealPreset = reduced ? 'none' : reveal
  const revealDuration = streamRevealDuration(preset)

  const latestRef = useRef({
    total: wordEnds.length,
    streaming: live && streaming === true,
    wordMs,
    maxLagMs,
    drainMs,
    pauseMs,
    paced: paced && !reduced,
    onStateChange,
    onDone,
  })
  latestRef.current = {
    total: wordEnds.length,
    streaming: live && streaming === true,
    wordMs,
    maxLagMs,
    drainMs,
    pauseMs,
    paced: paced && !reduced,
    onStateChange,
    onDone,
  }

  const pacerRef = useRef<ReturnType<typeof createReactiveStreamPacer> | null>(null)
  if (!pacerRef.current) {
    pacerRef.current = createReactiveStreamPacer({
      total: () => latestRef.current.total,
      streaming: () => latestRef.current.streaming,
      wordMs: () => latestRef.current.wordMs,
      maxLagMs: () => latestRef.current.maxLagMs,
      drainMs: () => latestRef.current.drainMs,
      pauseMs: () => latestRef.current.pauseMs,
      paced: () => latestRef.current.paced,
      appear,
      onState: (next) => {
        latestRef.current.onStateChange?.(next)
        if (next === 'done')
          latestRef.current.onDone?.()
      },
    })
  }
  const pacer = pacerRef.current

  // Rewind on rewrite
  const prevCodeRef = useRef(code)
  if (live && code !== prevCodeRef.current) {
    const previous = prevCodeRef.current
    prevCodeRef.current = code
    if (!code.startsWith(previous)) {
      let common = 0
      const limit = Math.min(code.length, previous.length)
      while (common < limit && code.charCodeAt(common) === previous.charCodeAt(common))
        common += 1
      let keep = 0
      while (keep < wordEnds.length && wordEnds[keep]! <= common)
        keep += 1
      if (keep < pacer.revealed.value)
        pacer.rewind(keep)
    }
  }
  else {
    prevCodeRef.current = code
  }

  useEffect(() => {
    pacer.sync()
  }, [pacer, wordEnds.length, live, streaming, paced, reduced])

  useEffect(() => {
    return () => pacer.stop()
  }, [pacer])

  const revealed = useSignal(pacer.revealed)
  const streamState = useSignal(pacer.state)

  const streamLive = live && (streamState === 'streaming' || streamState === 'paused' || streamState === 'draining')
  const showStreamCaret = caret && streamLive

  const shownCode = useMemo(() => {
    const count = Math.min(revealed, wordEnds.length)
    return count > 0 ? code.slice(0, wordEnds[count - 1]) : ''
  }, [revealed, wordEnds, code])

  const highlightedFromLines = useMemo(() => highlightedFrom?.split('\n') ?? null, [highlightedFrom])

  const streamLines = useMemo<string[]>(() => {
    if (!live)
      return []
    if (!shownCode && !streamLive)
      return []
    return shownCode.split('\n').map((text, index) =>
      lineMarkup(text, highlightedFromLines?.[index], highlighted?.[index]),
    )
  }, [live, shownCode, streamLive, highlightedFromLines, highlighted])

  const settledStreamLines = useMemo(() => streamLines.slice(0, -1), [streamLines])
  const tailStreamLine = streamLines[streamLines.length - 1]

  // Fresh-chunk entrance wrapping per line
  const settledCodeElsRef = useRef<Array<HTMLElement | null>>([])
  const tailCodeElRef = useRef<HTMLElement | null>(null)
  const trackersRef = useRef<Map<number, FreshChunks>>(new Map())
  const trackedLinesRef = useRef<Map<number, { el: HTMLElement, html: string }>>(new Map())
  const adoptNextRef = useRef(!appear)
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const syncFresh = useCallback((adopt = false) => {
    const adopting = adopt || adoptNextRef.current
    adoptNextRef.current = false
    if (preset === 'none') {
      trackersRef.current.clear()
      trackedLinesRef.current.clear()
      return
    }
    for (let index = 0; index < streamLines.length; index++) {
      const el = index === streamLines.length - 1
        ? tailCodeElRef.current
        : settledCodeElsRef.current[index] ?? null
      if (!el)
        continue
      const html = streamLines[index]!
      const last = trackedLinesRef.current.get(index)
      if (!adopting && last && last.el === el && last.html === html)
        continue
      trackedLinesRef.current.set(index, { el, html })
      let tracker = trackersRef.current.get(index)
      if (!tracker) {
        tracker = createFreshChunks({ className: 'tx-bui-code-stream__fresh', durationMs: revealDuration })
        trackersRef.current.set(index, tracker)
      }
      if (adopting)
        tracker.seed(el, index)
      else
        tracker.update(el, index)
    }
    for (const index of Array.from(trackersRef.current.keys())) {
      if (index >= streamLines.length) {
        trackersRef.current.delete(index)
        trackedLinesRef.current.delete(index)
      }
    }
  }, [preset, streamLines, revealDuration])

  useEffect(() => {
    if (live)
      syncFresh()
  }, [live, streamLines, syncFresh])

  useEffect(() => {
    if (settleTimerRef.current !== null) {
      clearTimeout(settleTimerRef.current)
      settleTimerRef.current = null
    }
    if (live && streamState === 'done' && hasWindow()) {
      settleTimerRef.current = setTimeout(() => {
        settleTimerRef.current = null
        syncFresh(true)
      }, revealDuration)
    }
    return () => {
      if (settleTimerRef.current !== null) {
        clearTimeout(settleTimerRef.current)
        settleTimerRef.current = null
      }
    }
  }, [live, streamState, revealDuration, syncFresh])

  const replay = useCallback(() => {
    trackersRef.current.clear()
    trackedLinesRef.current.clear()
    adoptNextRef.current = false
    pacer.replay()
  }, [pacer])

  const skip = useCallback(() => {
    adoptNextRef.current = true
    pacer.skip()
    syncFresh(true)
  }, [pacer, syncFresh])

  useImperativeHandle(
    ref,
    () => ({
      get state() {
        return live ? pacer.state.value : 'idle'
      },
      replay,
      skip,
    }),
    [live, pacer, replay, skip],
  )

  // Scroll follow inside capped body
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const maskRef = useRef<TxEdgeFadeMaskHandle | null>(null)
  const detachedRef = useRef(false)

  const onBodyScroll = useCallback(() => {
    const el = bodyRef.current
    if (el && !detachedRef.current && streaming) {
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 4
      detachedRef.current = !atBottom
    }
  }, [streaming])

  useEffect(() => {
    const el = bodyRef.current
    if (!streaming) {
      detachedRef.current = false
      if (el)
        el.scrollTop = 0
      return
    }
    if (el && !detachedRef.current) {
      el.scrollTop = el.scrollHeight
      maskRef.current?.refresh()
    }
  }, [code, streaming, streamLines.length])

  // HTML/SVG/XML sandboxed preview
  const canPreview = previewable
    && !isDiff
    && streaming !== true
    && !streamLive
    && PREVIEWABLE.has(lang.toLowerCase())
    && Boolean(code.trim())

  const [showPreview, setShowPreview] = useState(false)
  const prevCanPreviewRef = useRef(false)
  useEffect(() => {
    if (!canPreview)
      setShowPreview(false)
    else if (autoPreview && !prevCanPreviewRef.current)
      setShowPreview(true)
    prevCanPreviewRef.current = canPreview
  }, [canPreview, autoPreview])

  const previewSandbox = previewScripts ? 'allow-scripts' : ''
  const previewDocument = useMemo(() => {
    const scriptPolicy = previewScripts ? ' \'unsafe-inline\'' : ' \'none\''
    const csp = `default-src 'none'; frame-src about:; img-src data: blob:; media-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src${scriptPolicy}`
    const lower = lang.toLowerCase()
    const inner = lower === 'svg' || lower === 'xml'
      ? `<!doctype html><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center">${code}</body>`
      : code
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><style>html,body{margin:0;height:100%;background:var(--tx-bui-surface, #fff)}iframe{display:block;width:100%;height:100%;border:0}</style><iframe sandbox="${previewSandbox}" srcdoc="${escapeAttribute(inner)}"></iframe>`
  }, [code, lang, previewScripts, previewSandbox])

  // Runnable shell command
  const canRun = runnable
    && !isDiff
    && streaming !== true
    && !streamLive
    && isRunnableShellLanguage(lang)
    && Boolean(code.trim())

  const [ran, setRan] = useState(false)
  const runResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    setRan(false)
    if (runResetTimerRef.current !== null) {
      clearTimeout(runResetTimerRef.current)
      runResetTimerRef.current = null
    }
  }, [code, lang, canRun])

  useEffect(() => {
    return () => {
      if (runResetTimerRef.current !== null)
        clearTimeout(runResetTimerRef.current)
    }
  }, [])

  const handleRun = useCallback(() => {
    if (!canRun)
      return
    onRun?.({ lang: lang.trim().toLowerCase(), code })
    setRan(true)
    if (runResetTimerRef.current !== null)
      clearTimeout(runResetTimerRef.current)
    if (hasWindow()) {
      runResetTimerRef.current = setTimeout(() => {
        runResetTimerRef.current = null
        setRan(false)
      }, RUN_FEEDBACK_MS)
    }
  }, [canRun, onRun, lang, code])

  const hasHeader = Boolean(
    filename || langLabel || copyable || isDiff || canToggleDiff || canPreview || canRun || header || actions,
  )

  const reserving = live && reserve && !streaming
  const reservedLineCount = live && !reserving ? streamLines.length : totalLines
  const bodyStyle: CSSProperties = {
    '--tx-bui-code-stream-lines': String(reservedLineCount),
    ...(minHeight !== undefined
      ? { '--tx-bui-code-stream-min-height': typeof minHeight === 'number' ? `${minHeight}px` : minHeight }
      : {}),
  } as CSSProperties

  const rootStyle: CSSProperties | undefined = live
    ? ({ '--tx-stream-reveal-duration': `${revealDuration}ms`, ...style } as CSSProperties)
    : style

  return (
    <div
      className={cn(
        'tx-bui-code-stream',
        live ? `is-live is-reveal-${preset}` : undefined,
        className,
      )}
      style={rootStyle}
      aria-busy={streamLive ? 'true' : undefined}
      {...rest}
    >
      {hasHeader && (
        <div className="tx-bui-code-stream__header">
          {header ?? (
            <span className="tx-bui-code-stream__title">
              {filename && <span className="tx-bui-code-stream__filename">{filename}</span>}
              {langLabel && <span className="tx-bui-code-stream__lang">{langLabel}</span>}
            </span>
          )}

          <span className="tx-bui-code-stream__actions">
            {isDiff && (
              <span className="tx-bui-code-stream__tally">
                {diffTally.added > 0 && (
                  <span className="tx-bui-code-stream__added">
                    +
                    {diffTally.added}
                  </span>
                )}
                {diffTally.removed > 0 && (
                  <span className="tx-bui-code-stream__removed">
                    &#8722;
                    {diffTally.removed}
                  </span>
                )}
              </span>
            )}
            {canToggleDiff && (
              <span className="tx-bui-code-stream__mode-switch" role="group">
                <button
                  type="button"
                  className={cn('tx-bui-code-stream__mode-btn', { 'is-active': viewMode === 'code' })}
                  aria-pressed={viewMode === 'code'}
                  onClick={() => setViewMode('code')}
                >
                  {codeLabel}
                </button>
                <button
                  type="button"
                  className={cn('tx-bui-code-stream__mode-btn', { 'is-active': viewMode === 'diff' })}
                  aria-pressed={viewMode === 'diff'}
                  onClick={() => setViewMode('diff')}
                >
                  {diffLabel}
                </button>
              </span>
            )}
            {actions}
            {canPreview && (
              <button
                type="button"
                className="tx-bui-code-stream__toggle"
                aria-pressed={showPreview}
                onClick={() => setShowPreview(prev => !prev)}
              >
                {showPreview ? codeLabel : previewLabel}
              </button>
            )}
            {canRun && (
              <button
                type="button"
                className={cn('tx-bui-code-stream__run', { 'is-ran': ran })}
                title={runTitle || runLabel}
                aria-label={ran ? ranLabel : (runTitle || runLabel)}
                onClick={handleRun}
              >
                <span className="tx-bui-code-stream__run-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="10" height="10">
                    {ran
                      ? <path d="M4 12l5 5L20 6" />
                      : <polygon points="6 4 20 12 6 20 6 4" />}
                  </svg>
                </span>
                <span className="tx-bui-code-stream__run-label">{ran ? ranLabel : runLabel}</span>
              </button>
            )}
            {copyable && (
              <InternalCopyButton
                className="tx-bui-code-stream__copy"
                text={code}
                copyLabel={copyLabel}
                copiedLabel={copiedLabel}
                onCopy={onCopy}
              />
            )}
          </span>
        </div>
      )}

      {canPreview && showPreview
        ? (
            <iframe
              className="tx-bui-code-stream__preview"
              sandbox={previewSandbox}
              title={frameLabelFormatter(lang)}
              srcDoc={previewDocument}
            />
          )
        : (
            <TxEdgeFadeMask
              ref={maskRef}
              className="tx-bui-code-stream__scroller"
              axis="vertical"
              size={18}
            >
              <div
                ref={bodyRef}
                className="tx-bui-code-stream__body"
                style={bodyStyle}
                onScroll={onBodyScroll}
              >
                {live
                  ? (
                      <>
                        {settledStreamLines.map((markup, index) => (
                          <div key={index} className="tx-bui-code-stream__line">
                            {lineNumbers && (
                              <span className="tx-bui-code-stream__lineno" aria-hidden="true">{index + 1}</span>
                            )}
                            <span className="tx-bui-code-stream__content">
                              <code
                                ref={(el) => { settledCodeElsRef.current[index] = el }}
                                className="tx-bui-code-stream__code"
                                dangerouslySetInnerHTML={{ __html: markup }}
                              />
                            </span>
                          </div>
                        ))}
                        {tailStreamLine !== undefined && (
                          <div className="tx-bui-code-stream__line">
                            {lineNumbers && (
                              <span className="tx-bui-code-stream__lineno" aria-hidden="true">{streamLines.length}</span>
                            )}
                            <span className="tx-bui-code-stream__content">
                              <code
                                ref={tailCodeElRef}
                                className="tx-bui-code-stream__code"
                                dangerouslySetInnerHTML={{ __html: tailStreamLine }}
                              />
                              {showStreamCaret && (
                                <span className="tx-bui-code-stream__stream-caret" aria-hidden="true">
                                  {renderCaret ? renderCaret(streamState) : <TxStreamCaret state={streamState} />}
                                </span>
                              )}
                            </span>
                          </div>
                        )}
                      </>
                    )
                  : (
                      Array.from({ length: revealCount }, (_, idx) => {
                        const lineIndex = idx + 1
                        const rowKind = isDiff ? `is-${diffRows[idx]?.kind ?? 'context'}` : undefined
                        const gutter = isDiff ? (diffRows[idx]?.number ?? '') : lineIndex
                        return (
                          <div key={lineIndex} className={cn('tx-bui-code-stream__line', rowKind)}>
                            {lineNumbers && (
                              <span className="tx-bui-code-stream__lineno" aria-hidden="true">{gutter}</span>
                            )}
                            <span className="tx-bui-code-stream__content">
                              {highlighted
                                ? (
                                    <code
                                      className="tx-bui-code-stream__code"
                                      dangerouslySetInnerHTML={{ __html: highlighted[idx] ?? '' }}
                                    />
                                  )
                                : (
                                    <code className="tx-bui-code-stream__code">{plainLines[idx]}</code>
                                  )}
                              {showCaret && lineIndex === revealCount && (
                                <span className="tx-bui-code-stream__caret" aria-hidden="true" />
                              )}
                            </span>
                          </div>
                        )
                      })
                    )}
              </div>
            </TxEdgeFadeMask>
          )}
    </div>
  )
})

TxCodeStream.displayName = 'TxCodeStream'

export { TxCodeStream as TxStreamCode }
