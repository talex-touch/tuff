import type { MarkedExtension, Token, Tokens, TokensList } from 'marked'
import type { HTMLAttributes } from 'react'
import type { TxAiChainStep } from './shared-types'
import { hasWindow } from '@talex-touch/tuffex-core'
import DOMPurify from 'dompurify'
import { Marked } from 'marked'
import { forwardRef, useEffect, useId, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxIcon } from '../base-a/primitives'
import { TxSpinner } from '../TxSpinner'
import { useReducedMotion } from './hooks'
import { TxThinkingOrb } from './thinking-orb/TxThinkingOrb'

export interface TxChainOfThoughtProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onToggle'> {
  steps: TxAiChainStep[]
  streaming?: boolean
  defaultOpen?: boolean
  label?: string
  /** Controlled user open override surviving host remounts. */
  userOpen?: boolean
  /** Hold open after active thinking settles before auto-collapsing (ms). @default 2000 */
  collapseDelayMs?: number
  /** Whether to show step bullets. Defaults to `steps.length > 1`. */
  bullets?: boolean
  onToggle?: (open: boolean) => void
}

const CJK_CHAR_RE = /[\u2E80-\u2EFF\u2F00-\u2FDF\u3040-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F]/
const PUNCT_RE = /[\p{P}\p{S}]/u
const WHITESPACE_RE = /\s/
const OPEN_ASTERISKS_RE = /^(\*+)(?=[^\s*])/
const LIST_PREFIX_RE = /^ {0,3}(?:[*+-]|\d+[.)])(?:[ \t]+|$)/

function cjkEmphasisExtension(): MarkedExtension {
  const isWsOrEmpty = (c: string) => !c || WHITESPACE_RE.test(c)
  const isPunct = (c: string) => Boolean(c) && PUNCT_RE.test(c)
  const isCjk = (c: string) => Boolean(c) && CJK_CHAR_RE.test(c)

  const canOpen = (prev: string, next: string) => {
    if (!next || WHITESPACE_RE.test(next))
      return { valid: false, cjkRelaxed: false }
    if (!isPunct(next))
      return { valid: true, cjkRelaxed: false }
    if (isWsOrEmpty(prev) || isPunct(prev))
      return { valid: true, cjkRelaxed: false }
    if (isCjk(prev))
      return { valid: true, cjkRelaxed: true }
    return { valid: false, cjkRelaxed: false }
  }

  const canClose = (prev: string, next: string) => {
    if (!prev || WHITESPACE_RE.test(prev))
      return { valid: false, cjkRelaxed: false }
    if (!isPunct(prev))
      return { valid: true, cjkRelaxed: false }
    if (isWsOrEmpty(next) || isPunct(next))
      return { valid: true, cjkRelaxed: false }
    if (isCjk(next))
      return { valid: true, cjkRelaxed: true }
    return { valid: false, cjkRelaxed: false }
  }

  return {
    tokenizer: {
      emStrong(src: string, maskedSrc: string, prevChar = ''): Tokens.Em | Tokens.Strong | false | undefined {
        const openMatch = OPEN_ASTERISKS_RE.exec(src)
        const openRun = openMatch?.[1]
        if (!openRun)
          return false
        const openLen = openRun.length
        const afterOpen = src[openLen] ?? ''
        const openCheck = canOpen(prevChar, afterOpen)
        if (!openCheck.valid)
          return false

        const maskedTail = maskedSrc.slice(maskedSrc.length - src.length)
        let needed = openLen
        let index = openLen

        while (index < maskedTail.length) {
          if (maskedTail[index] !== '*') {
            index += 1
            continue
          }
          let runEnd = index
          while (runEnd < maskedTail.length && maskedTail[runEnd] === '*')
            runEnd += 1
          const runLen = runEnd - index
          const beforeClose = src[index - 1] ?? ''
          const afterClose = src[runEnd] ?? ''

          const closeCheck = canClose(beforeClose, afterClose)
          const innerOpenCheck = canOpen(beforeClose, afterClose)

          if (closeCheck.valid) {
            if (
              innerOpenCheck.valid
              && (openLen + runLen) % 3 === 0
              && (openLen % 3 !== 0 || runLen % 3 !== 0)
            ) {
              index = runEnd
              continue
            }

            if (runLen >= needed) {
              if (!openCheck.cjkRelaxed && !closeCheck.cjkRelaxed)
                return false
              const matchedLen = Math.min(openLen, runLen)
              const take = matchedLen % 2 === 1 ? 1 : 2
              const rawEnd = index + needed
              const raw = src.slice(0, rawEnd)
              const inner = raw.slice(take, raw.length - take)
              if (!inner)
                return false
              if (take === 1) {
                return {
                  type: 'em',
                  raw,
                  text: inner,
                  tokens: this.lexer.inlineTokens(inner),
                }
              }
              return {
                type: 'strong',
                raw,
                text: inner,
                tokens: this.lexer.inlineTokens(inner),
              }
            }
            needed -= runLen
          }
          else if (innerOpenCheck.valid) {
            needed += runLen
          }

          index = runEnd
        }

        return false
      },
    },
  }
}

function completeInlineMarkup(content: string): string {
  if (!content)
    return content
  const lines = content.split('\n')
  let inFence = false
  let fenceMarker = ''
  let backtickRun = 0
  let backtickAfter = -1
  const runs: Array<{ char: string, length: number, after: number }> = []
  let openBracket = false
  let openParen = false
  let lineOffset = 0

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex] ?? ''
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      const marker = fence[1] ?? ''
      if (!inFence) {
        inFence = true
        fenceMarker = marker
      }
      else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length) {
        inFence = false
        fenceMarker = ''
      }
      lineOffset += line.length + 1
      continue
    }
    if (inFence) {
      lineOffset += line.length + 1
      continue
    }

    const listPrefix = backtickRun === 0 ? LIST_PREFIX_RE.exec(line) : null
    const startIndex = listPrefix ? listPrefix[0].length : 0

    for (let index = startIndex; index < line.length; index++) {
      const char = line[index] ?? ''
      if (char === '\\') {
        index += 1
        continue
      }
      if (char === '`') {
        let length = 1
        while (line[index + length] === '`')
          length += 1
        if (backtickRun === 0) {
          backtickRun = length
          backtickAfter = lineOffset + index + length
        }
        else if (backtickRun === length) {
          backtickRun = 0
          backtickAfter = -1
        }
        index += length - 1
        continue
      }
      if (backtickRun > 0)
        continue
      if (char === '*' || char === '_' || char === '~') {
        let length = 1
        while (line[index + length] === char)
          length += 1
        index += length - 1
        if (length > 3)
          continue
        const last = runs[runs.length - 1]
        if (last && last.char === char && last.length === length)
          runs.pop()
        else
          runs.push({ char, length, after: lineOffset + index + 1 })
        continue
      }
      if (char === '[') {
        openBracket = true
        continue
      }
      if (char === ']') {
        openBracket = false
        if (line[index + 1] === '(') {
          openParen = true
          index += 1
        }
        continue
      }
      if (char === ')' && openParen) {
        openParen = false
      }
    }

    if (line.trim() === '' && lineIndex < lines.length - 1) {
      backtickRun = 0
      backtickAfter = -1
      runs.length = 0
      openBracket = false
      openParen = false
    }
    lineOffset += line.length + 1
  }

  if (inFence)
    return content

  let completed = content
  if (backtickRun > 0 && backtickAfter === completed.length) {
    completed = completed.slice(0, completed.length - backtickRun)
    backtickRun = 0
  }
  while (runs.length > 0 && runs[runs.length - 1]!.after === completed.length) {
    const emptyRun = runs.pop()!
    completed = completed.slice(0, completed.length - emptyRun.length)
  }

  if (openParen)
    completed += ')'
  else if (openBracket)
    completed += ']'
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i]!
    completed += run.char.repeat(run.length)
  }
  if (backtickRun > 0)
    completed += '`'.repeat(backtickRun)

  return completed
}

function segmentUnitEnds(text: string): number[] {
  const ends: number[] = []
  const tokenRe = /\S+\s*|\s+/g
  let match: RegExpExecArray | null = tokenRe.exec(text)
  while (match !== null) {
    ends.push(match.index + match[0].length)
    match = tokenRe.exec(text)
  }
  return ends
}

function fingerprintLinks(links: TokensList['links']): string {
  const keys = Object.keys(links)
  if (keys.length === 0)
    return ''
  keys.sort()
  return JSON.stringify(keys.map(key => [key, links[key]?.href ?? '', links[key]?.title ?? '']))
}

interface ThinkingBlockEntry {
  id: number
  raw: string
  html: string | null
}

function TxThinkingBody({ text, streaming }: { text: string, streaming: boolean }) {
  const reduced = useReducedMotion()
  const rootRef = useRef<HTMLDivElement | null>(null)
  const markedRef = useRef<Marked | null>(null)
  if (!markedRef.current)
    markedRef.current = new Marked({ gfm: true, breaks: true }).use(cjkEmphasisExtension())

  const ends = useMemo(() => segmentUnitEnds(text), [text])
  const [revealed, setRevealed] = useState<number>(() => (streaming && !reduced ? 0 : ends.length))

  useEffect(() => {
    if (!streaming || reduced) {
      setRevealed(ends.length)
      return
    }
    if (revealed >= ends.length)
      return

    let rafId = 0
    const step = (): void => {
      setRevealed((curr) => {
        if (curr >= ends.length)
          return curr
        const backlog = ends.length - curr
        const batch = backlog > 24 ? Math.ceil(backlog / 6) : backlog > 8 ? 2 : 1
        return Math.min(ends.length, curr + batch)
      })
      rafId = requestAnimationFrame(step)
    }

    rafId = requestAnimationFrame(step)
    return () => cancelAnimationFrame(rafId)
  }, [ends.length, streaming, reduced, revealed >= ends.length])

  const visibleLength = revealed <= 0 ? 0 : (ends[Math.min(revealed, ends.length) - 1] ?? 0)
  const shown = visibleLength >= text.length ? text : text.slice(0, visibleLength)
  const pending = revealed < ends.length

  const cacheRef = useRef<{ entries: ThinkingBlockEntry[], linksSalt: string, seq: number }>({
    entries: [],
    linksSalt: '',
    seq: 0,
  })

  const blocks = useMemo(() => {
    const parser = markedRef.current!
    const source = pending || streaming ? completeInlineMarkup(shown) : shown
    if (!source) {
      cacheRef.current.entries = []
      cacheRef.current.linksSalt = ''
      return [] as Array<{ id: number, html: string }>
    }

    const renderToken = (token: Token, links: TokensList['links']): string | null => {
      if (token.type === 'space')
        return null
      if (!hasWindow() || typeof DOMPurify?.sanitize !== 'function')
        return ''
      const list = Object.assign([token], { links }) as TokensList
      return DOMPurify.sanitize(parser.parser(list))
    }

    const tokens = parser.lexer(source)
    const salt = fingerprintLinks(tokens.links)
    const saltChanged = salt !== cacheRef.current.linksSalt
    cacheRef.current.linksSalt = salt

    const next: ThinkingBlockEntry[] = []
    let mismatched = false

    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!
      const prev = cacheRef.current.entries[i]
      if (!mismatched && prev && prev.raw === token.raw) {
        next.push(
          saltChanged
            ? { id: prev.id, raw: prev.raw, html: renderToken(token, tokens.links) }
            : prev,
        )
        continue
      }
      const id = !mismatched && prev ? prev.id : ++cacheRef.current.seq
      mismatched = true
      next.push({ id, raw: token.raw, html: renderToken(token, tokens.links) })
    }

    cacheRef.current.entries = next
    const rendered: Array<{ id: number, html: string }> = []
    for (const entry of next) {
      if (entry.html)
        rendered.push({ id: entry.id, html: entry.html })
    }
    return rendered
  }, [shown, pending, streaming])

  useEffect(() => {
    const scroller = rootRef.current?.closest<HTMLElement>('.tx-chain-of-thought__body')
    if (scroller && scroller.scrollHeight > scroller.clientHeight) {
      const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 48
      if (nearBottom)
        scroller.scrollTop = scroller.scrollHeight
    }
  }, [shown])

  return (
    <div ref={rootRef} className="tx-chain-of-thought__md">
      {blocks.map(block => (
        <div
          key={block.id}
          className="tx-chain-of-thought__block"
          dangerouslySetInnerHTML={{ __html: block.html }}
        />
      ))}
    </div>
  )
}

function formatStepDuration(ms: number): string {
  const seconds = ms / 1000
  return seconds >= 10 ? `${Math.round(seconds)}s` : `${Math.max(0.1, seconds).toFixed(1)}s`
}

function formatLiveElapsed(ms: number): string {
  const seconds = ms / 1000
  if (seconds < 10)
    return `${seconds.toFixed(1)}s`
  const whole = Math.round(seconds)
  return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}m${String(whole % 60).padStart(2, '0')}s`
}

export const TxChainOfThought = forwardRef<HTMLDivElement, TxChainOfThoughtProps>((
  {
    steps,
    streaming = false,
    defaultOpen = true,
    label = 'Chain of thought',
    userOpen,
    collapseDelayMs = 2000,
    bullets,
    onToggle,
    className,
    ...rest
  },
  ref,
) => {
  const bodyId = useId()
  const hasActive = steps.some(step => step.status === 'active')

  const [userOverride, setUserOverride] = useState<boolean | null>(null)
  const [settlingGrace, setSettlingGrace] = useState(false)
  const prevHasActiveRef = useRef(hasActive)
  const collapseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearCollapseTimer = (): void => {
    if (collapseTimerRef.current !== null) {
      clearTimeout(collapseTimerRef.current)
      collapseTimerRef.current = null
    }
  }

  useEffect(() => {
    const prev = prevHasActiveRef.current
    prevHasActiveRef.current = hasActive
    if (hasActive) {
      clearCollapseTimer()
      setSettlingGrace(false)
    }
    else if (prev && collapseDelayMs > 0) {
      setSettlingGrace(true)
      clearCollapseTimer()
      collapseTimerRef.current = setTimeout(() => {
        collapseTimerRef.current = null
        setSettlingGrace(false)
      }, collapseDelayMs)
    }
  }, [hasActive, collapseDelayMs])

  useEffect(() => clearCollapseTimer, [])

  const autoOpen = streaming
    ? hasActive || settlingGrace
    : (settlingGrace ? true : defaultOpen)

  const isOpen = userOpen ?? userOverride ?? autoOpen

  const toggle = (): void => {
    const next = !isOpen
    clearCollapseTimer()
    setSettlingGrace(false)
    setUserOverride(next)
    onToggle?.(next)
  }

  const [elapsedMs, setElapsedMs] = useState(0)
  const elapsedMsRef = useRef(0)
  elapsedMsRef.current = elapsedMs

  useEffect(() => {
    if (!hasActive)
      return
    const startedAt = performance.now() - elapsedMsRef.current
    const timer = setInterval(() => {
      setElapsedMs(performance.now() - startedAt)
    }, 100)
    return () => clearInterval(timer)
  }, [hasActive])

  const activeBodyRef = useRef<HTMLDivElement | null>(null)
  const bodyLengthsKey = steps.map(step => step.body?.length ?? 0).join(',')
  useEffect(() => {
    const el = activeBodyRef.current
    if (el)
      el.scrollTop = el.scrollHeight
  }, [bodyLengthsKey])

  const showStepTitles = steps.length > 1 || steps.some(step => step.title !== label)
  const showBullets = bullets ?? steps.length > 1

  return (
    <div
      ref={ref}
      className={cn('tx-chain-of-thought', { 'is-thinking': streaming && hasActive }, className)}
      {...rest}
    >
      <button
        type="button"
        className="tx-chain-of-thought__header"
        aria-expanded={isOpen}
        aria-controls={bodyId}
        onClick={toggle}
      >
        <span className="tx-chain-of-thought__icon" aria-hidden="true">
          {streaming && hasActive
            ? <TxThinkingOrb size={20} displaySize={14} />
            : (
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M12 3a6 6 0 0 1 6 6c0 2.2-1.2 3.6-2.4 4.8-.7.7-1.1 1.4-1.3 2.2h-4.6c-.2-.8-.6-1.5-1.3-2.2C7.2 12.6 6 11.2 6 9a6 6 0 0 1 6-6Z" />
                  <path d="M9.5 19.5h5M10.5 22h3" />
                </svg>
              )}
        </span>
        <span className="tx-chain-of-thought__label">{label}</span>
        {steps.length > 1 && <span className="tx-chain-of-thought__count">{steps.length}</span>}
        {streaming && hasActive && (
          <span className="tx-chain-of-thought__elapsed">{formatLiveElapsed(elapsedMs)}</span>
        )}
        <span className={cn('tx-chain-of-thought__chevron', { 'is-open': isOpen })} aria-hidden="true">
          <TxIcon name="chevron-down" size={12} />
        </span>
      </button>

      <div
        id={bodyId}
        className={cn('tx-chain-of-thought__collapse', { 'is-open': isOpen })}
        inert={isOpen ? undefined : true}
      >
        <ol className="tx-chain-of-thought__steps">
          {steps.map((step) => {
            const trackPlainBody = step.status === 'active' && step.kind !== 'thinking'
            return (
              <li
                key={step.id}
                className={cn('tx-chain-of-thought__step', { 'is-single': !showBullets })}
                data-status={step.status}
                data-kind={step.kind}
              >
                {showBullets && (
                  <span className="tx-chain-of-thought__bullet" aria-hidden="true">
                    {step.status === 'active'
                      ? <TxSpinner className="tx-chain-of-thought__spin" size={14} strokeWidth={1.5} />
                      : step.status === 'error'
                        ? <TxIcon name="x-circle" size={16} />
                        : step.kind === 'tool'
                          ? (
                              <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                                <path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" />
                              </svg>
                            )
                          : <TxIcon name="check-circle" size={16} />}
                  </span>
                )}
                <div className="tx-chain-of-thought__content">
                  {showStepTitles && (
                    <span className="tx-chain-of-thought__title">
                      {step.title}
                      {step.status === 'done' && step.durationMs
                        ? (
                            <span className="tx-chain-of-thought__duration">
                              ·
                              {' '}
                              {formatStepDuration(step.durationMs)}
                            </span>
                          )
                        : null}
                    </span>
                  )}
                  {step.body && (
                    <div
                      ref={(el) => {
                        if (trackPlainBody && el)
                          activeBodyRef.current = el
                      }}
                      className={cn('tx-chain-of-thought__body', { 'is-plain': step.kind !== 'thinking' })}
                    >
                      {step.kind === 'thinking'
                        ? <TxThinkingBody text={step.body} streaming={streaming && step.status === 'active'} />
                        : <span className="tx-chain-of-thought__raw">{step.body}</span>}
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      </div>
    </div>
  )
})

TxChainOfThought.displayName = 'TxChainOfThought'
