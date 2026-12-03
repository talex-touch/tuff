import type { ComponentType, CSSProperties, HTMLAttributes, MouseEvent } from 'react'
import type { TxImagePreviewItem } from '../base-b/media'
import type { TxEdgeFadeMaskHandle } from '../pro/edge-fade-mask'
import type { TxStreamRevealPreset } from '../stream-pacer'
import type { CodeRunPayload, StreamBlock } from './stream-markdown-utils'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useSignal } from '../../hooks/useReactivity'
import { cn, mergeRefs } from '../../utils/cn'
import { sanitizeHtmlForSsr, ssrDropRawHtmlExtension } from '../../utils/ssr-markdown-sanitize'
import { TxImagePreview } from '../base-b/media'
import { TxEdgeFadeMask } from '../pro/edge-fade-mask'
import { createReactiveStreamPacer, segmentWords, streamRevealDuration } from '../stream-pacer'
import { TxStreamCaret } from '../TxStreamText'
import { copyTextToClipboard, InternalCopyButton, useAutoTheme, useReducedMotion } from './_internal'
import {
  allowRemoteImageOnce,
  allowRemoteImagesForSession,
  cjkEmphasisExtension,
  completeInlineMarkup,
  completeTable,
  createBlockStream,
  createFreshChunks,
  getRemoteImagePolicyVersion,
  hardenHtmlExtension,
  isRunnableShellLanguage,
  mathExtension,
  subscribeRemoteImagePolicy,
  tableToCsv,
  trimIncompleteBlockMarker,
} from './stream-markdown-utils'

export interface StreamMarkdownBlockContext {
  lang: string
  code: string
  closed: boolean
  streaming: boolean
  theme: 'light' | 'dark'
}

export type StreamMarkdownBlockRenderer = ComponentType<StreamMarkdownBlockContext & Record<string, unknown>>

export interface StreamMarkdownCodePreview {
  lang: string
  code: string
  srcdoc: string
}

// ============================================================================
// TxCodeBlock
// ============================================================================

export interface TxCodeBlockProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onCopy'> {
  lang?: string
  code?: string
  closed?: boolean
  streaming?: boolean
  theme?: 'light' | 'dark'
  previewable?: boolean
  inlinePreview?: boolean
  previewLabel?: string
  codeLabel?: string
  frameLabelFormatter?: (lang: string) => string
  copyLabel?: string
  copiedLabel?: string
  runnable?: boolean
  runLabel?: string
  ranLabel?: string
  runTitle?: string
  highlight?: (code: string, lang: string, theme: 'light' | 'dark') => string | null | Promise<string | null>
  onPreview?: (preview: StreamMarkdownCodePreview) => void
  onRun?: (payload: CodeRunPayload) => void
  onCopy?: (code: string) => void
}

const CODE_BLOCK_PREVIEWABLE = new Set(['html', 'svg', 'xml'])
const CODE_BLOCK_PREVIEW_CSP = 'default-src \'none\'; frame-src about:; style-src \'unsafe-inline\'; img-src data: blob:; font-src data:; script-src \'none\''
const CODE_BLOCK_RUN_FEEDBACK_MS = 1400
const CODE_BLOCK_HIGHLIGHT_INTERVAL_MS = 120

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

export const TxCodeBlock = forwardRef<HTMLDivElement, TxCodeBlockProps>((
  {
    lang = '',
    code = '',
    closed = true,
    streaming = false,
    theme = 'light',
    previewable = true,
    inlinePreview = true,
    previewLabel = 'Preview',
    codeLabel = 'Code',
    frameLabelFormatter = (l: string) => `${l} preview`,
    copyLabel = 'Copy',
    copiedLabel = 'Copied',
    runnable = false,
    runLabel = 'Run',
    ranLabel = 'Ran',
    runTitle,
    highlight,
    onPreview,
    onRun,
    onCopy,
    className,
    ...rest
  },
  ref,
) => {
  void streaming
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const tokenRef = useRef(0)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const clear = () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
    if (!lang || !highlight) {
      clear()
      tokenRef.current += 1
      setHighlighted(null)
      return
    }
    const execute = () => {
      const token = ++tokenRef.current
      void Promise.resolve(highlight(code, lang, theme)).then((html) => {
        if (token === tokenRef.current)
          setHighlighted(html)
      })
    }
    if (closed) {
      clear()
      execute()
      return clear
    }
    if (timerRef.current === null) {
      timerRef.current = setTimeout(() => {
        timerRef.current = null
        execute()
      }, CODE_BLOCK_HIGHLIGHT_INTERVAL_MS)
    }
    return clear
  }, [code, closed, theme, lang, highlight])

  const bodyRef = useRef<HTMLElement | null>(null)
  const maskRef = useRef<TxEdgeFadeMaskHandle | null>(null)
  const detachedRef = useRef(false)

  const onBodyScroll = useCallback(() => {
    const el = bodyRef.current
    if (el && !closed)
      detachedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight > 4
  }, [closed])

  useEffect(() => {
    detachedRef.current = false
    if (closed && bodyRef.current)
      bodyRef.current.scrollTop = 0
    maskRef.current?.refresh()
  }, [closed])

  useEffect(() => {
    if (!closed && bodyRef.current && !detachedRef.current)
      bodyRef.current.scrollTop = bodyRef.current.scrollHeight
    maskRef.current?.refresh()
  }, [code, highlighted, closed])

  const canPreview = previewable && closed && CODE_BLOCK_PREVIEWABLE.has(lang.toLowerCase()) && Boolean(code.trim())
  const [showPreview, setShowPreview] = useState(false)

  useEffect(() => {
    if (!canPreview || !inlinePreview)
      setShowPreview(false)
  }, [canPreview, inlinePreview])

  const previewDocument = useMemo(() => {
    const lower = lang.toLowerCase()
    const inner = lower === 'svg' || lower === 'xml'
      ? `<!doctype html><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center">${code}</body>`
      : code
    return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CODE_BLOCK_PREVIEW_CSP}"><style>html,body{margin:0;height:100%;background:transparent}iframe{display:block;width:100%;height:100%;border:0}</style><iframe sandbox="" srcdoc="${escapeAttr(inner)}"></iframe>`
  }, [lang, code])

  const togglePreview = useCallback(() => {
    if (!inlinePreview) {
      onPreview?.({ lang, code, srcdoc: previewDocument })
      return
    }
    setShowPreview(prev => !prev)
  }, [inlinePreview, onPreview, lang, code, previewDocument])

  const canRun = runnable && closed && isRunnableShellLanguage(lang) && Boolean(code.trim())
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
      }, CODE_BLOCK_RUN_FEEDBACK_MS)
    }
  }, [canRun, onRun, lang, code])

  return (
    <div
      ref={ref}
      className={cn('tx-code-block', theme, className)}
      data-lang={lang || undefined}
      {...rest}
    >
      <div className="tx-code-block__header">
        <span className="tx-code-block__lang">{lang || 'text'}</span>
        <div className="tx-code-block__actions">
          {canPreview && (
            <button
              type="button"
              className="tx-code-block__toggle"
              aria-pressed={inlinePreview ? showPreview : undefined}
              onClick={togglePreview}
            >
              {showPreview ? codeLabel : previewLabel}
            </button>
          )}
          {canRun && (
            <button
              type="button"
              className={cn('tx-code-block__run', { 'is-ran': ran })}
              title={runTitle || runLabel}
              aria-label={ran ? ranLabel : (runTitle || runLabel)}
              onClick={handleRun}
            >
              <span className="tx-code-block__run-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="12" height="12">
                  {ran
                    ? <path d="M4 12l5 5L20 6" />
                    : <polygon points="6 4 20 12 6 20 6 4" />}
                </svg>
              </span>
              <span className="tx-code-block__run-label">{ran ? ranLabel : runLabel}</span>
            </button>
          )}
          <InternalCopyButton
            className="tx-code-block__copy"
            text={code}
            copyLabel={copyLabel}
            copiedLabel={copiedLabel}
            onCopy={onCopy}
          />
        </div>
      </div>

      {canPreview && showPreview
        ? (
            <iframe
              className="tx-code-block__preview"
              sandbox=""
              title={frameLabelFormatter(lang)}
              srcDoc={previewDocument}
            />
          )
        : highlighted
          ? (
              <TxEdgeFadeMask ref={maskRef} className="tx-code-block__scroller" axis="vertical" size={18}>
                <div
                  ref={(el) => { bodyRef.current = el }}
                  className="tx-code-block__body"
                  onScroll={onBodyScroll}
                  dangerouslySetInnerHTML={{ __html: highlighted }}
                />
              </TxEdgeFadeMask>
            )
          : (
              <TxEdgeFadeMask ref={maskRef} className="tx-code-block__scroller" axis="vertical" size={18}>
                <pre
                  ref={(el) => { bodyRef.current = el }}
                  className="tx-code-block__body tx-code-block__plain"
                  onScroll={onBodyScroll}
                >
                  <code>{code}</code>
                </pre>
              </TxEdgeFadeMask>
            )}
    </div>
  )
})

TxCodeBlock.displayName = 'TxCodeBlock'

// ============================================================================
// TxMermaidBlock
// ============================================================================

export interface TxMermaidBlockProps extends HTMLAttributes<HTMLDivElement> {
  lang?: string
  code?: string
  closed?: boolean
  streaming?: boolean
  theme?: 'light' | 'dark'
  zoomLabel?: string
  previewLabel?: string
  closeLabel?: string
  errorText?: string
  copyLabel?: string
  copiedLabel?: string
  downloadLabel?: string
  copyFailedText?: string
  maxHeight?: number
  /** Optional host diagram renderer returning sanitized SVG markup for Mermaid source. */
  renderDiagram?: (code: string, theme: 'light' | 'dark') => string | Promise<string>
}

export const TxMermaidBlock = forwardRef<HTMLDivElement, TxMermaidBlockProps>((
  {
    lang = 'mermaid',
    code = '',
    closed = false,
    streaming = false,
    theme = 'light',
    zoomLabel = 'Zoom diagram',
    previewLabel = 'Diagram preview',
    closeLabel = 'Close preview',
    errorText = 'Diagram failed to render — showing source.',
    copyLabel = 'Copy',
    copiedLabel = 'Copied',
    downloadLabel = 'Download',
    copyFailedText = 'Could not copy',
    maxHeight = 480,
    renderDiagram,
    className,
    ...rest
  },
  ref,
) => {
  void lang
  void streaming
  const [svg, setSvg] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [svgSize, setSvgSize] = useState({ width: 800, height: 600 })
  const figureRef = useRef<HTMLButtonElement | null>(null)
  const maskRef = useRef<TxEdgeFadeMaskHandle | null>(null)
  const tokenRef = useRef(0)

  useEffect(() => {
    const token = ++tokenRef.current
    if (!closed) {
      setSvg(null)
      setFailed(false)
      return
    }
    if (!hasDocument())
      return
    if (!renderDiagram) {
      setSvg(null)
      setFailed(true)
      return
    }
    setFailed(false)
    void Promise.resolve(renderDiagram(code, theme))
      .then((rawSvg) => {
        if (token !== tokenRef.current)
          return
        const safeSvg = hasWindow() && typeof DOMPurify?.sanitize === 'function'
          ? DOMPurify.sanitize(rawSvg, { USE_PROFILES: { svg: true, svgFilters: true } })
          : rawSvg
        setSvg(safeSvg)
        if (typeof DOMParser !== 'undefined') {
          const diagram = new DOMParser().parseFromString(safeSvg, 'image/svg+xml').documentElement
          const viewBox = diagram.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number)
          const widthAttr = diagram.getAttribute('width') ?? ''
          const heightAttr = diagram.getAttribute('height') ?? ''
          const width = viewBox?.[2] || (widthAttr.endsWith('%') ? 0 : Number.parseFloat(widthAttr))
          const height = viewBox?.[3] || (heightAttr.endsWith('%') ? 0 : Number.parseFloat(heightAttr))
          setSvgSize({
            width: Number.isFinite(width) && width > 0 ? width : 800,
            height: Number.isFinite(height) && height > 0 ? height : 600,
          })
        }
      })
      .catch(() => {
        if (token !== tokenRef.current)
          return
        setSvg(null)
        setFailed(true)
      })
  }, [code, closed, theme, renderDiagram])

  const previewItems = useMemo<TxImagePreviewItem[]>(() => (
    svg
      ? [{ type: 'custom', name: 'diagram', ...svgSize }]
      : []
  ), [svg, svgSize])

  return (
    <div ref={ref} className={cn('tx-mermaid-block', theme, className)} {...rest}>
      {svg
        ? (
            <button
              ref={figureRef}
              type="button"
              className="tx-mermaid-block__figure"
              aria-label={zoomLabel}
              style={{ '--tx-mermaid-max-height': `${maxHeight}px` } as CSSProperties}
              onClick={(event) => {
                event.currentTarget.focus()
                setZoomOpen(true)
              }}
            >
              <TxEdgeFadeMask ref={maskRef} className="tx-mermaid-block__scroller" axis="vertical" size={20}>
                <div className="tx-mermaid-block__svg" dangerouslySetInnerHTML={{ __html: svg }} />
              </TxEdgeFadeMask>
            </button>
          )
        : failed
          ? (
              <div className="tx-mermaid-block__fallback">
                {renderDiagram && (
                  <p className="tx-mermaid-block__error" role="alert">
                    {errorText}
                  </p>
                )}
                <TxCodeBlock
                  lang="mermaid"
                  code={code}
                  closed
                  theme={theme}
                  copyLabel={copyLabel}
                  copiedLabel={copiedLabel}
                />
              </div>
            )
          : (
              <div className="tx-mermaid-block__skeleton" aria-hidden="true">
                <div className="tx-mermaid-block__shimmer" />
                <pre className="tx-mermaid-block__draft"><code>{code}</code></pre>
              </div>
            )}

      {svg && (
        <TxImagePreview
          open={zoomOpen}
          onOpenChange={setZoomOpen}
          items={previewItems}
          label={previewLabel}
          closeLabel={closeLabel}
          actions={['rotate', 'copy', 'download']}
          copyLabel={copyLabel}
          downloadLabel={downloadLabel}
          failedText={copyFailedText}
          renderItem={() => (
            <div className={cn('tx-mermaid-block__zoomed', theme)} dangerouslySetInnerHTML={{ __html: svg }} />
          )}
        />
      )}
    </div>
  )
})

TxMermaidBlock.displayName = 'TxMermaidBlock'

// ============================================================================
// TxStreamMarkdown
// ============================================================================

export interface TxStreamMarkdownProps extends HTMLAttributes<HTMLDivElement> {
  content: string
  streaming?: boolean
  reveal?: TxStreamRevealPreset
  paced?: boolean
  wordMs?: number
  maxLagMs?: number
  drainMs?: number
  pauseMs?: number
  locale?: string
  caret?: boolean
  sanitize?: boolean
  theme?: 'light' | 'dark' | 'auto'
  renderers?: Record<string, StreamMarkdownBlockRenderer>
  blockRemoteImages?: boolean
  blockedImageText?: string
  loadImageOnceText?: string
  allowSessionImagesText?: string
  copyTableText?: string
  copiedTableText?: string
  codePreviewText?: string
  codeSourceText?: string
  inlineCodePreview?: boolean
  codeFrameLabelFormatter?: (lang: string) => string
  copyCodeText?: string
  copiedCodeText?: string
  runnableCode?: boolean
  runCodeText?: string
  ranCodeText?: string
  runCodeTitle?: string
  diagramZoomLabel?: string
  diagramPreviewLabel?: string
  diagramCloseLabel?: string
  diagramErrorText?: string
  diagramDownloadLabel?: string
  diagramCopyFailedText?: string
  renderMath?: (tex: string, displayMode: boolean) => string
  highlightCode?: (code: string, lang: string, theme: 'light' | 'dark') => string | null | Promise<string | null>
  renderDiagram?: (code: string, theme: 'light' | 'dark') => string | Promise<string>
  onCodePreview?: (preview: StreamMarkdownCodePreview) => void
  onCodeRun?: (payload: CodeRunPayload) => void
}

export type StreamMarkdownProps = TxStreamMarkdownProps

const MD_SYNTAX_PREFIX_RE = /^[\s#>*+\-`_~[\]|()]+$/
const INLINE_CURSOR_RE = /<\/(?:p|h[1-6]|blockquote|ul|ol)>\s*$/
const INLINE_BLOCK = /^(?:P|H[1-6]|BLOCKQUOTE|UL|OL)$/

function prepareStreamingContent(content: string): string {
  return completeInlineMarkup(completeTable(trimIncompleteBlockMarker(content)))
}

function isSuppressedFence(block: StreamBlock): boolean {
  return block.type === 'code' && !block.lang && !block.code.trim()
}

function deepestLastListItem(container: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = container
  let lastLi: HTMLElement | null = null
  while (current) {
    const child = [...current.children].reverse().find(
      el => el.tagName === 'LI' || el.tagName === 'UL' || el.tagName === 'OL',
    ) as HTMLElement | undefined
    if (!child)
      break
    if (child.tagName === 'LI')
      lastLi = child
    current = child
  }
  return lastLi
}

function lastCharacterRect(el: HTMLElement): DOMRect | null {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let last: Text | null = null
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.data.trim())
      last = node
  }
  if (!last)
    return null
  const end = last.data.trimEnd().length
  const start = end >= 2 && /[\uDC00-\uDFFF]/.test(last.data[end - 1]!) ? end - 2 : end - 1
  const range = el.ownerDocument.createRange()
  range.setStart(last, start)
  range.setEnd(last, end)
  const rects = range.getClientRects()
  return rects.length > 0 ? rects[rects.length - 1]! : null
}

function sanitizeHtml(html: string): string {
  if (hasWindow() && typeof DOMPurify?.sanitize === 'function')
    return DOMPurify.sanitize(html)
  return sanitizeHtmlForSsr(html)
}

export const TxStreamMarkdown = forwardRef<HTMLDivElement, TxStreamMarkdownProps>((
  {
    content,
    streaming = false,
    reveal = 'blur',
    paced = false,
    wordMs,
    maxLagMs,
    drainMs,
    pauseMs,
    locale = 'zh',
    caret = true,
    sanitize = true,
    theme = 'auto',
    renderers,
    blockRemoteImages = true,
    blockedImageText = 'Remote image blocked',
    loadImageOnceText = 'Load this image',
    allowSessionImagesText = 'Allow for this conversation',
    copyTableText = 'Copy CSV',
    copiedTableText = 'Copied',
    codePreviewText,
    codeSourceText,
    inlineCodePreview = true,
    codeFrameLabelFormatter,
    copyCodeText,
    copiedCodeText,
    runnableCode = false,
    runCodeText,
    ranCodeText,
    runCodeTitle,
    diagramZoomLabel,
    diagramPreviewLabel,
    diagramCloseLabel,
    diagramErrorText,
    diagramDownloadLabel,
    diagramCopyFailedText,
    renderMath,
    highlightCode,
    renderDiagram,
    onCodePreview,
    onCodeRun,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const caretRef = useRef<HTMLSpanElement | null>(null)

  const resolvedTheme = useAutoTheme(theme)
  const reduced = useReducedMotion()
  const isPacing = paced && !reduced
  const preset: TxStreamRevealPreset = reduced ? 'none' : reveal
  const revealDuration = streamRevealDuration(preset)

  const policyVersion = useSyncExternalStore(
    subscribeRemoteImagePolicy,
    getRemoteImagePolicyVersion,
    getRemoteImagePolicyVersion,
  )

  const labelsRef = useRef({
    blockRemoteImages,
    blockedImageText,
    loadImageOnceText,
    allowSessionImagesText,
    copyTableText,
  })
  labelsRef.current = {
    blockRemoteImages,
    blockedImageText,
    loadImageOnceText,
    allowSessionImagesText,
    copyTableText,
  }

  const sanitizeRef = useRef(sanitize)
  sanitizeRef.current = sanitize

  const markedInstance = useMemo(() => {
    return new Marked({ gfm: true, breaks: true })
      .use(cjkEmphasisExtension())
      .use(mathExtension(renderMath))
      .use(
        hardenHtmlExtension(() => ({
          blockRemoteImages: labelsRef.current.blockRemoteImages,
          labels: {
            blockedImage: labelsRef.current.blockedImageText,
            loadOnce: labelsRef.current.loadImageOnceText,
            allowSession: labelsRef.current.allowSessionImagesText,
            copyTable: labelsRef.current.copyTableText,
          },
        })),
      )
      .use(ssrDropRawHtmlExtension(() => !hasWindow() && sanitizeRef.current))
  }, [renderMath])

  // Word-level pacer when `paced` is enabled
  const pacedUnitEnds = useMemo<number[]>(() => {
    if (!isPacing || !content)
      return []
    const units = segmentWords(content, locale)
    const ends: number[] = []
    let offset = 0
    let heldSyntax = false
    for (let index = 0; index < units.length; index++) {
      const unit = units[index]!
      const prevEnd = offset
      offset += unit.text.length + unit.ws.length
      const isLineStart = prevEnd === 0 || content[prevEnd - 1] === '\n'
      const isOrderedMarker = isLineStart && /^\d+[.)]$/.test(unit.text)
      const isPureSyntax = MD_SYNTAX_PREFIX_RE.test(unit.text) || isOrderedMarker
      if (isPureSyntax && index < units.length - 1 && (heldSyntax || isLineStart || /[*_~`[\]]/.test(unit.text))) {
        heldSyntax = true
        continue
      }
      heldSyntax = false
      ends.push(offset)
    }
    if (ends.length === 0 && offset > 0)
      ends.push(offset)
    return ends
  }, [isPacing, content, locale])

  const pacerOptsRef = useRef({
    total: pacedUnitEnds.length,
    streaming,
    wordMs,
    maxLagMs,
    drainMs,
    pauseMs,
    paced: isPacing,
  })
  pacerOptsRef.current = {
    total: pacedUnitEnds.length,
    streaming,
    wordMs,
    maxLagMs,
    drainMs,
    pauseMs,
    paced: isPacing,
  }

  const pacerRef = useRef<ReturnType<typeof createReactiveStreamPacer> | null>(null)
  if (!pacerRef.current) {
    pacerRef.current = createReactiveStreamPacer({
      total: () => pacerOptsRef.current.total,
      streaming: () => pacerOptsRef.current.streaming,
      wordMs: () => pacerOptsRef.current.wordMs,
      maxLagMs: () => pacerOptsRef.current.maxLagMs,
      drainMs: () => pacerOptsRef.current.drainMs,
      pauseMs: () => pacerOptsRef.current.pauseMs,
      paced: () => pacerOptsRef.current.paced,
    })
  }
  const pacer = pacerRef.current

  const prevContentRef = useRef(content)
  if (isPacing && content !== prevContentRef.current) {
    const previous = prevContentRef.current
    prevContentRef.current = content
    if (!content.startsWith(previous)) {
      const limit = Math.min(previous.length, content.length)
      let common = 0
      while (common < limit && previous[common] === content[common])
        common += 1
      let keep = 0
      while (keep < pacedUnitEnds.length && pacedUnitEnds[keep]! <= common)
        keep += 1
      if (keep < pacer.revealed.value)
        pacer.rewind(keep)
    }
  }
  else {
    prevContentRef.current = content
  }

  useEffect(() => {
    pacer.sync()
  }, [pacer, pacedUnitEnds.length, streaming, isPacing])

  useEffect(() => {
    return () => pacer.stop()
  }, [pacer])

  const revealed = useSignal(pacer.revealed)
  const pacerState = useSignal(pacer.state)

  const renderedContent = useMemo(() => {
    if (!isPacing)
      return content
    if (revealed >= pacedUnitEnds.length)
      return content
    if (revealed <= 0)
      return ''
    return content.slice(0, pacedUnitEnds[revealed - 1] ?? 0)
  }, [isPacing, content, revealed, pacedUnitEnds])

  const effectiveStreaming = streaming || (isPacing && (pacerState === 'streaming' || pacerState === 'draining'))

  const blockStreamRef = useRef<{ marked: Marked, stream: ReturnType<typeof createBlockStream> } | null>(null)
  if (!blockStreamRef.current || blockStreamRef.current.marked !== markedInstance) {
    blockStreamRef.current = {
      marked: markedInstance,
      stream: createBlockStream({
        marked: markedInstance,
        sanitize: html => (sanitizeRef.current ? sanitizeHtml(html) : html),
      }),
    }
  }
  const blockStream = blockStreamRef.current.stream

  const cacheKeyRef = useRef({ sanitize, policyVersion, blockRemoteImages })
  const blocks = useMemo<StreamBlock[]>(() => {
    const prev = cacheKeyRef.current
    if (
      prev.sanitize !== sanitize
      || prev.policyVersion !== policyVersion
      || prev.blockRemoteImages !== blockRemoteImages
    ) {
      cacheKeyRef.current = { sanitize, policyVersion, blockRemoteImages }
      blockStream.reset()
    }
    const source = effectiveStreaming ? prepareStreamingContent(renderedContent) : renderedContent
    return blockStream.update(source)
  }, [blockStream, renderedContent, effectiveStreaming, sanitize, policyVersion, blockRemoteImages])

  const tailBlock = useMemo(() => {
    for (let index = blocks.length - 1; index >= 0; index--) {
      const block = blocks[index]!
      if (!isSuppressedFence(block))
        return block
    }
    return null
  }, [blocks])

  const tailMarkupId = tailBlock && tailBlock.type === 'markup' ? tailBlock.id : null
  const tailMarkupHtml = tailBlock && tailBlock.type === 'markup' ? tailBlock.html : ''

  // Fresh chunk reveal on growing tail markup block
  const freshRef = useRef(createFreshChunks({ durationMs: revealDuration }))
  useEffect(() => {
    if (rootRef.current)
      freshRef.current.finish(rootRef.current)
    freshRef.current = createFreshChunks({ durationMs: revealDuration })
  }, [revealDuration])

  useEffect(() => {
    const root = rootRef.current
    if (!root)
      return
    if (!effectiveStreaming || tailMarkupId == null || reduced) {
      freshRef.current.finish(root)
      return
    }
    const el = root.querySelector<HTMLElement>(`[data-stream-block="${tailMarkupId}"]`)
    if (el)
      freshRef.current.update(el, tailMarkupId)
  }, [tailMarkupId, tailMarkupHtml, effectiveStreaming, reduced])

  const inlineCursor = Boolean(tailBlock && tailBlock.type === 'markup' && INLINE_CURSOR_RE.test(tailBlock.html))
  const showBlockCursor = effectiveStreaming && tailBlock !== null && !inlineCursor
  const showCaret = caret && effectiveStreaming && tailBlock !== null

  const [caretPlaced, setCaretPlaced] = useState(false)
  const caretFrameRef = useRef(0)
  const caretPlacedFrameRef = useRef(0)

  const placeCaret = useCallback(() => {
    caretFrameRef.current = 0
    const root = rootRef.current
    const caretEl = caretRef.current
    if (!root || !caretEl)
      return
    let anchor: { x: number, y: number } | null = null
    if (inlineCursor) {
      const tail = root.querySelector<HTMLElement>('.tx-stream-md__markup--tail')
      if (tail) {
        const lastBlock = [...tail.children].reverse().find(child => INLINE_BLOCK.test(child.tagName)) as HTMLElement | undefined ?? tail
        const activeContainer = (lastBlock.tagName === 'UL' || lastBlock.tagName === 'OL')
          ? (deepestLastListItem(lastBlock) ?? lastBlock)
          : tail
        const end = lastCharacterRect(activeContainer)
        if (end) {
          anchor = { x: end.right, y: end.top + end.height / 2 }
        }
        else {
          const target = activeContainer === tail ? lastBlock : activeContainer
          const rect = target.getBoundingClientRect()
          const lineHeight = Number.parseFloat(getComputedStyle(target).lineHeight) || 0
          anchor = { x: rect.left, y: rect.top + lineHeight / 2 }
        }
      }
    }
    if (!anchor) {
      const line = root.querySelector<HTMLElement>('.tx-stream-md__cursor')
      if (line) {
        const rect = line.getBoundingClientRect()
        const lineHeight = Number.parseFloat(getComputedStyle(line).lineHeight) || 0
        anchor = { x: rect.left, y: rect.top + lineHeight / 2 }
      }
    }
    if (!anchor)
      return
    const origin = root.getBoundingClientRect()
    // Positioned via `translate`, never `transform`, so caret scale composes in place.
    caretEl.style.translate = `${(anchor.x - origin.left).toFixed(1)}px ${(anchor.y - origin.top).toFixed(1)}px`
    if (!caretPlacedFrameRef.current && typeof requestAnimationFrame !== 'undefined') {
      caretPlacedFrameRef.current = requestAnimationFrame(() => {
        caretPlacedFrameRef.current = 0
        setCaretPlaced(true)
      })
    }
  }, [inlineCursor])

  const schedulePlaceCaret = useCallback(() => {
    if (!showCaret || caretFrameRef.current || typeof requestAnimationFrame === 'undefined')
      return
    caretFrameRef.current = requestAnimationFrame(placeCaret)
  }, [showCaret, placeCaret])

  useEffect(() => {
    schedulePlaceCaret()
  }, [blocks, showCaret, inlineCursor, schedulePlaceCaret])

  useEffect(() => {
    if (!showCaret) {
      setCaretPlaced(false)
      if (caretPlacedFrameRef.current && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(caretPlacedFrameRef.current)
        caretPlacedFrameRef.current = 0
      }
      return
    }
    if (!rootRef.current || typeof ResizeObserver === 'undefined')
      return
    const observer = new ResizeObserver(schedulePlaceCaret)
    observer.observe(rootRef.current)
    return () => observer.disconnect()
  }, [showCaret, schedulePlaceCaret])

  useEffect(() => {
    return () => {
      if (caretFrameRef.current && typeof cancelAnimationFrame === 'function')
        cancelAnimationFrame(caretFrameRef.current)
      if (caretPlacedFrameRef.current && typeof cancelAnimationFrame === 'function')
        cancelAnimationFrame(caretPlacedFrameRef.current)
    }
  }, [])

  // Delegated click handler for table CSV copy & blocked remote images
  const onBodyClick = useCallback((event: MouseEvent<HTMLDivElement>) => {
    const target = event.target
    if (!(target instanceof HTMLElement))
      return

    const copyBtn = target.closest<HTMLElement>('[data-tx-table-copy]')
    if (copyBtn) {
      event.preventDefault()
      const table = copyBtn.closest<HTMLElement>('.tx-stream-md__table-wrap')?.querySelector('table')
      if (!table)
        return
      void copyTextToClipboard(tableToCsv(table)).then((ok) => {
        if (!ok)
          return
        const original = copyBtn.textContent
        copyBtn.textContent = copiedTableText
        if (hasWindow()) {
          window.setTimeout(() => {
            if (copyBtn.isConnected)
              copyBtn.textContent = original
          }, 1600)
        }
      })
      return
    }

    const action = target.closest<HTMLElement>('[data-tx-image-action]')
    if (!action)
      return
    const holder = action.closest<HTMLElement>('[data-tx-blocked-image]')
    const src = holder?.dataset.txBlockedImage
    if (!src)
      return
    event.preventDefault()
    if (action.dataset.txImageAction === 'session')
      allowRemoteImagesForSession()
    else
      allowRemoteImageOnce(src)
  }, [copiedTableText])

  const rootStyle: CSSProperties = {
    '--tx-stream-reveal-duration': `${revealDuration}ms`,
    ...style,
  } as CSSProperties

  return (
    <div
      ref={mergeRefs(ref, rootRef)}
      className={cn(
        'tx-md tx-stream-md',
        resolvedTheme,
        `is-reveal-${preset}`,
        { 'is-streaming': effectiveStreaming },
        className,
      )}
      style={rootStyle}
      data-theme={resolvedTheme}
      {...rest}
    >
      <div className="markdown-body" onClick={onBodyClick}>
        {blocks.map((block, index) => {
          const isLast = tailBlock?.id === block.id
          if (block.type === 'code') {
            if (isSuppressedFence(block))
              return null
            const closed = block.fenceClosed || index < blocks.length - 1 || !effectiveStreaming
            const CustomRenderer = renderers?.[block.lang]
            if (CustomRenderer) {
              return (
                <CustomRenderer
                  key={block.id}
                  className={cn('tx-stream-md__block tx-stream-md__fence', { 'tx-stream-md__block--last': isLast })}
                  lang={block.lang}
                  code={block.code}
                  closed={closed}
                  streaming={effectiveStreaming}
                  theme={resolvedTheme}
                />
              )
            }
            if (block.lang === 'mermaid') {
              return (
                <TxMermaidBlock
                  key={block.id}
                  className={cn('tx-stream-md__block tx-stream-md__fence', { 'tx-stream-md__block--last': isLast })}
                  lang={block.lang}
                  code={block.code}
                  closed={closed}
                  streaming={effectiveStreaming}
                  theme={resolvedTheme}
                  zoomLabel={diagramZoomLabel}
                  previewLabel={diagramPreviewLabel}
                  closeLabel={diagramCloseLabel}
                  errorText={diagramErrorText}
                  downloadLabel={diagramDownloadLabel}
                  copyFailedText={diagramCopyFailedText}
                  copyLabel={copyCodeText}
                  copiedLabel={copiedCodeText}
                  renderDiagram={renderDiagram}
                />
              )
            }
            return (
              <TxCodeBlock
                key={block.id}
                className={cn('tx-stream-md__block tx-stream-md__fence', { 'tx-stream-md__block--last': isLast })}
                lang={block.lang}
                code={block.code}
                closed={closed}
                streaming={effectiveStreaming}
                theme={resolvedTheme}
                previewLabel={codePreviewText}
                codeLabel={codeSourceText}
                frameLabelFormatter={codeFrameLabelFormatter}
                copyLabel={copyCodeText}
                copiedLabel={copiedCodeText}
                runnable={runnableCode}
                runLabel={runCodeText}
                ranLabel={ranCodeText}
                runTitle={runCodeTitle}
                inlinePreview={inlineCodePreview}
                highlight={highlightCode}
                onPreview={onCodePreview}
                onRun={onCodeRun}
              />
            )
          }

          return (
            <div
              key={block.id}
              className={cn('tx-stream-md__block tx-stream-md__markup', {
                'tx-stream-md__markup--tail': effectiveStreaming && inlineCursor && isLast,
                'tx-stream-md__block--last': isLast,
              })}
              data-stream-block={block.id}
              dangerouslySetInnerHTML={{ __html: block.html }}
            />
          )
        })}

        {showBlockCursor && <div className="tx-stream-md__cursor" aria-hidden="true" />}
      </div>

      {showCaret && (
        <span
          ref={caretRef}
          className={cn('tx-stream-md__caret', { 'is-placed': caretPlaced })}
          aria-hidden="true"
        >
          <TxStreamCaret state="streaming" />
        </span>
      )}
    </div>
  )
})

TxStreamMarkdown.displayName = 'TxStreamMarkdown'
