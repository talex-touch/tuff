import type { CSSProperties, HTMLAttributes, KeyboardEvent } from 'react'
import { writeClipboardText } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'

export type TerminalData = string | Uint8Array

export interface TerminalSize {
  cols: number
  rows: number
}

export interface TerminalPixelSize {
  width: number
  height: number
}

export interface TerminalLabels {
  ariaLabel: string
  inputLabel: string
  copyLabel: string
  copiedLabel: string
  clearLabel: string
}

export const TERMINAL_DEFAULT_LABELS: Readonly<TerminalLabels> = {
  ariaLabel: 'Terminal',
  inputLabel: 'Terminal command input',
  copyLabel: 'Copy',
  copiedLabel: 'Copied',
  clearLabel: 'Clear',
}

export const NERD_FONT_FALLBACK_STACK
  = '"JetBrainsMono Nerd Font", "MesloLGS NF", "FiraCode Nerd Font", "Hack Nerd Font", "Symbols Nerd Font Mono"'

export const DEFAULT_TERMINAL_FONT_FAMILY
  = `ui-monospace, "SF Mono", Menlo, Monaco, Consolas, ${NERD_FONT_FALLBACK_STACK}, monospace`

export function resolveTerminalFontFamily(custom?: string): string {
  if (!custom || !custom.trim())
    return DEFAULT_TERMINAL_FONT_FAMILY
  return `${custom.trim()}, ${DEFAULT_TERMINAL_FONT_FAMILY}`
}

export interface TerminalInstance {
  write: (data: TerminalData) => Promise<void>
  writeln: (data: TerminalData) => Promise<void>
  clear: () => void
  reset: () => void
  focus: () => void
  fit: () => TerminalSize | null
  getSize: () => TerminalSize | null
  getCellSizePixels?: () => TerminalPixelSize | null
}

export interface TxTerminalProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onResize'> {
  readOnly?: boolean
  autoFocus?: boolean
  autoScroll?: boolean
  lines?: readonly TerminalData[]
  cols?: number
  rows?: number
  fontSize?: number
  fontFamily?: string
  prompt?: string
  maxScrollback?: number
  showControls?: boolean
  screenReaderMode?: boolean
  labels?: Partial<TerminalLabels>
  onData?: (data: string) => void
  onCommand?: (command: string) => void
  onResize?: (size: TerminalSize) => void
  onReady?: (instance: TerminalInstance) => void
}

interface AnsiSpan {
  text: string
  style: CSSProperties
  classes: string[]
}

const ANSI_FG_TOKENS: Record<number, string> = {
  30: 'var(--tx-terminal-black, #1f2328)',
  31: 'var(--tx-terminal-red, #f56c6c)',
  32: 'var(--tx-terminal-green, #67c23a)',
  33: 'var(--tx-terminal-yellow, #e6a23c)',
  34: 'var(--tx-terminal-blue, #409eff)',
  35: 'var(--tx-terminal-magenta, #a970ff)',
  36: 'var(--tx-terminal-cyan, #36cfc9)',
  37: 'var(--tx-terminal-white, #e5e7eb)',
  90: 'var(--tx-terminal-bright-black, #6b7280)',
  91: 'var(--tx-terminal-bright-red, #ff8585)',
  92: 'var(--tx-terminal-bright-green, #95d475)',
  93: 'var(--tx-terminal-bright-yellow, #f3c669)',
  94: 'var(--tx-terminal-bright-blue, #79bbff)',
  95: 'var(--tx-terminal-bright-magenta, #c89dff)',
  96: 'var(--tx-terminal-bright-cyan, #6ee7e2)',
  97: 'var(--tx-terminal-bright-white, #ffffff)',
}

const ANSI_BG_TOKENS: Record<number, string> = {
  40: 'var(--tx-terminal-black, #1f2328)',
  41: 'var(--tx-terminal-red, #f56c6c)',
  42: 'var(--tx-terminal-green, #67c23a)',
  43: 'var(--tx-terminal-yellow, #e6a23c)',
  44: 'var(--tx-terminal-blue, #409eff)',
  45: 'var(--tx-terminal-magenta, #a970ff)',
  46: 'var(--tx-terminal-cyan, #36cfc9)',
  47: 'var(--tx-terminal-white, #e5e7eb)',
  100: 'var(--tx-terminal-bright-black, #6b7280)',
  101: 'var(--tx-terminal-bright-red, #ff8585)',
  102: 'var(--tx-terminal-bright-green, #95d475)',
  103: 'var(--tx-terminal-bright-yellow, #f3c669)',
  104: 'var(--tx-terminal-bright-blue, #79bbff)',
  105: 'var(--tx-terminal-bright-magenta, #c89dff)',
  106: 'var(--tx-terminal-bright-cyan, #6ee7e2)',
  107: 'var(--tx-terminal-bright-white, #ffffff)',
}

function ansi256ToCss(n: number): string {
  const c = Math.max(0, Math.min(255, Math.trunc(n)))
  if (c < 8)
    return ANSI_FG_TOKENS[30 + c]!
  if (c < 16)
    return ANSI_FG_TOKENS[90 + (c - 8)]!
  if (c < 232) {
    const idx = c - 16
    const r = Math.floor(idx / 36)
    const g = Math.floor((idx % 36) / 6)
    const b = idx % 6
    const ch = (v: number) => (v === 0 ? 0 : 55 + v * 40)
    return `rgb(${ch(r)}, ${ch(g)}, ${ch(b)})`
  }
  const gray = 8 + (c - 232) * 10
  return `rgb(${gray}, ${gray}, ${gray})`
}

function decodeData(data: TerminalData): string {
  if (typeof data === 'string')
    return data
  if (typeof TextDecoder !== 'undefined')
    return new TextDecoder().decode(data)
  return Array.from(data, b => String.fromCharCode(b)).join('')
}

function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1B\[[0-9;]*[a-z]/gi, '')
}

function parseAnsiLine(raw: string): AnsiSpan[] {
  // eslint-disable-next-line no-control-regex
  const pattern = /\x1B\[([0-9;]*)m/g
  const spans: AnsiSpan[] = []
  let fg: string | undefined
  let bg: string | undefined
  let bold = false
  let dim = false
  let italic = false
  let underline = false
  let inverse = false

  const pushChunk = (text: string) => {
    if (!text)
      return
    const style: CSSProperties = {}
    const classes: string[] = []
    if (inverse) {
      style.color = bg ?? 'var(--tx-terminal-bg, #111317)'
      style.backgroundColor = fg ?? 'var(--tx-terminal-fg, #e6edf3)'
    }
    else {
      if (fg)
        style.color = fg
      if (bg)
        style.backgroundColor = bg
    }
    if (bold)
      classes.push('is-bold')
    if (dim)
      classes.push('is-dim')
    if (italic)
      classes.push('is-italic')
    if (underline)
      classes.push('is-underline')
    spans.push({ text, style, classes })
  }

  let lastIndex = 0
  for (let match = pattern.exec(raw); match !== null; match = pattern.exec(raw)) {
    if (match.index > lastIndex)
      pushChunk(raw.slice(lastIndex, match.index))

    const codes = (match[1] ? match[1].split(';').map(Number) : [0])
    for (let i = 0; i < codes.length; i += 1) {
      const code = codes[i] ?? 0
      if (code === 0) {
        fg = undefined
        bg = undefined
        bold = false
        dim = false
        italic = false
        underline = false
        inverse = false
      }
      else if (code === 1) {
        bold = true
      }
      else if (code === 2) {
        dim = true
      }
      else if (code === 3) {
        italic = true
      }
      else if (code === 4) {
        underline = true
      }
      else if (code === 7) {
        inverse = true
      }
      else if (code === 22) {
        bold = false
        dim = false
      }
      else if (code === 23) {
        italic = false
      }
      else if (code === 24) {
        underline = false
      }
      else if (code === 27) {
        inverse = false
      }
      else if (code === 39) {
        fg = undefined
      }
      else if (code === 49) {
        bg = undefined
      }
      else if (ANSI_FG_TOKENS[code]) {
        fg = ANSI_FG_TOKENS[code]
      }
      else if (ANSI_BG_TOKENS[code]) {
        bg = ANSI_BG_TOKENS[code]
      }
      else if ((code === 38 || code === 48) && codes[i + 1] === 5 && codes[i + 2] !== undefined) {
        const css = ansi256ToCss(codes[i + 2]!)
        if (code === 38)
          fg = css
        else
          bg = css
        i += 2
      }
      else if ((code === 38 || code === 48) && codes[i + 1] === 2 && codes[i + 4] !== undefined) {
        const css = `rgb(${codes[i + 2]}, ${codes[i + 3]}, ${codes[i + 4]})`
        if (code === 38)
          fg = css
        else
          bg = css
        i += 4
      }
    }

    lastIndex = pattern.lastIndex
  }

  if (lastIndex < raw.length)
    pushChunk(raw.slice(lastIndex))

  if (spans.length === 0)
    spans.push({ text: '', style: {}, classes: [] })

  return spans
}

export const TxTerminal = forwardRef<TerminalInstance, TxTerminalProps>((
  {
    readOnly = false,
    autoFocus = false,
    autoScroll = true,
    lines,
    cols,
    rows,
    fontSize = 13,
    fontFamily,
    prompt = '$',
    maxScrollback = 1000,
    showControls = true,
    labels,
    onData,
    onCommand,
    onResize,
    onReady,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const mergedLabels = useMemo(() => ({ ...TERMINAL_DEFAULT_LABELS, ...labels }), [labels])
  const hostRef = useRef<HTMLDivElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const [buffer, setBuffer] = useState<string[]>(() => (lines ? lines.map(decodeData) : []))
  const [input, setInput] = useState('')
  const [history, setHistory] = useState<string[]>([])
  const [historyCursor, setHistoryCursor] = useState(-1)
  const [copied, setCopied] = useState(false)
  const sizeRef = useRef<TerminalSize>({ cols: cols ?? 80, rows: rows ?? 24 })

  useEffect(() => {
    if (lines !== undefined)
      setBuffer(lines.map(decodeData).slice(-maxScrollback))
  }, [lines, maxScrollback])

  useEffect(() => {
    if (autoScroll && viewportRef.current)
      viewportRef.current.scrollTop = viewportRef.current.scrollHeight
  }, [buffer, autoScroll])

  useEffect(() => {
    if (autoFocus && !readOnly)
      inputRef.current?.focus()
  }, [autoFocus, readOnly])

  const measureSize = useCallback((): TerminalSize | null => {
    const el = viewportRef.current ?? hostRef.current
    if (!el)
      return sizeRef.current
    const rect = el.getBoundingClientRect()
    const cellW = fontSize * 0.6
    const cellH = fontSize * 1.45
    const next: TerminalSize = {
      cols: cols ?? Math.max(20, Math.floor((rect.width > 0 ? rect.width : 640) / cellW)),
      rows: rows ?? Math.max(4, Math.floor((rect.height > 0 ? rect.height : 320) / cellH)),
    }
    if (next.cols !== sizeRef.current.cols || next.rows !== sizeRef.current.rows) {
      sizeRef.current = next
      onResize?.(next)
    }
    return next
  }, [cols, rows, fontSize, onResize])

  useEffect(() => {
    measureSize()
    const el = viewportRef.current ?? hostRef.current
    if (!el || typeof ResizeObserver === 'undefined')
      return
    const observer = new ResizeObserver(() => {
      measureSize()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [measureSize])

  const appendText = useCallback((raw: TerminalData, newline: boolean) => {
    const decoded = decodeData(raw)
    setBuffer((prev) => {
      const next = [...prev]
      const parts = decoded.replace(/\r\n/g, '\n').split('\n')
      if (!newline && next.length > 0 && parts.length === 1) {
        next[next.length - 1] = `${next[next.length - 1]}${parts[0]}`
      }
      else {
        for (const p of parts)
          next.push(p)
      }
      return next.slice(-maxScrollback)
    })
    return Promise.resolve()
  }, [maxScrollback])

  const clear = useCallback(() => {
    setBuffer([])
  }, [])

  const reset = useCallback(() => {
    setBuffer([])
    setInput('')
    setHistory([])
    setHistoryCursor(-1)
  }, [])

  const focus = useCallback(() => {
    if (readOnly)
      viewportRef.current?.focus()
    else
      inputRef.current?.focus()
  }, [readOnly])

  const instanceRef = useRef<TerminalInstance | null>(null)
  instanceRef.current = {
    write: data => appendText(data, false),
    writeln: data => appendText(data, true),
    clear,
    reset,
    focus,
    fit: measureSize,
    getSize: () => sizeRef.current,
    getCellSizePixels: () => ({
      width: Math.round(fontSize * 0.6),
      height: Math.round(fontSize * 1.45),
    }),
  }

  useImperativeHandle(ref, () => instanceRef.current!, [])

  const readyFiredRef = useRef(false)
  useEffect(() => {
    if (!readyFiredRef.current && instanceRef.current) {
      readyFiredRef.current = true
      onReady?.(instanceRef.current)
    }
  }, [onReady])

  const handleCopy = async () => {
    const plain = buffer.map(stripAnsi).join('\n')
    try {
      await writeClipboardText(plain)
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    }
    catch {
      // clipboard unavailable
    }
  }

  const submitCommand = () => {
    const cmd = input
    if (cmd.trim())
      setHistory(prev => [...prev.slice(-99), cmd])
    setHistoryCursor(-1)
    setInput('')
    setBuffer(prev => [...prev, `${prompt} ${cmd}`].slice(-maxScrollback))
    onCommand?.(cmd)
    onData?.(`${cmd}\r`)
  }

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault()
      submitCommand()
    }
    else if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (history.length === 0)
        return
      const nextCursor = historyCursor === -1 ? history.length - 1 : Math.max(0, historyCursor - 1)
      setHistoryCursor(nextCursor)
      setInput(history[nextCursor] ?? '')
    }
    else if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (historyCursor === -1)
        return
      const nextCursor = historyCursor + 1
      if (nextCursor >= history.length) {
        setHistoryCursor(-1)
        setInput('')
      }
      else {
        setHistoryCursor(nextCursor)
        setInput(history[nextCursor] ?? '')
      }
    }
    else if (event.ctrlKey && event.key.toLowerCase() === 'l') {
      event.preventDefault()
      clear()
    }
  }

  const termStyle = {
    '--tx-terminal-font-size': `${fontSize}px`,
    '--tx-terminal-font-family': resolveTerminalFontFamily(fontFamily),
    ...style,
  } as CSSProperties

  return (
    <div
      ref={mergeRefs(hostRef)}
      className={cn('tx-terminal', { 'is-readonly': readOnly }, className)}
      style={termStyle}
      {...rest}
    >
      {showControls && (
        <div className="tx-terminal__bar">
          <span className="tx-terminal__title">{mergedLabels.ariaLabel}</span>
          <div className="tx-terminal__controls">
            <button type="button" className="tx-terminal__btn" onClick={() => { void handleCopy() }}>
              {copied ? mergedLabels.copiedLabel : mergedLabels.copyLabel}
            </button>
            <button type="button" className="tx-terminal__btn" onClick={clear}>
              {mergedLabels.clearLabel}
            </button>
          </div>
        </div>
      )}

      <div
        ref={viewportRef}
        className="tx-terminal__viewport"
        role="log"
        aria-label={mergedLabels.ariaLabel}
        aria-live="polite"
        tabIndex={readOnly ? 0 : -1}
        onClick={() => {
          if (!readOnly)
            inputRef.current?.focus()
        }}
      >
        {buffer.map((line, lIdx) => (
          <div key={lIdx} className="tx-terminal__line">
            {parseAnsiLine(line).map((span, sIdx) => (
              <span key={sIdx} className={cn('tx-terminal__span', ...span.classes)} style={span.style}>
                {span.text}
              </span>
            ))}
          </div>
        ))}

        {!readOnly && (
          <div className="tx-terminal__prompt-row">
            <span className="tx-terminal__prompt" aria-hidden="true">{prompt}</span>
            <input
              ref={inputRef}
              type="text"
              className="tx-terminal__input"
              value={input}
              aria-label={mergedLabels.inputLabel}
              spellCheck={false}
              autoComplete="off"
              onChange={e => setInput(e.target.value)}
              onKeyDown={handleInputKeyDown}
            />
          </div>
        )}
      </div>
    </div>
  )
})

TxTerminal.displayName = 'TxTerminal'
