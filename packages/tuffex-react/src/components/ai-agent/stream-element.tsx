import type { Token, Tokens } from 'marked'
import type { ComponentType, CSSProperties, HTMLAttributes, ReactNode } from 'react'
import type { StreamModel, TxStreamInline, TxStreamMark, TxStreamRevealPreset, TxStreamSourceItem, TxStreamState } from '../stream-pacer'
import type { AiSourceItem } from './ai-elements'
import type { TxStreamMarkdownProps } from './stream-markdown'
import type { CodeRunPayload } from './stream-markdown-utils'
import { Marked } from 'marked'
import { createElement, forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useSignal } from '../../hooks/useReactivity'
import { cn } from '../../utils/cn'
import { buildStreamModel, createReactiveStreamPacer, streamRevealDuration } from '../stream-pacer'
import { TxStreamCaret, TxStreamText } from '../TxStreamText'
import { sliceStreamContent, useReducedMotion } from './_internal'
import { codeWordEnds, TxCodeStream } from './code-stream'
import { TxStreamMarkdown } from './stream-markdown'
import { cjkEmphasisExtension, completeInlineMarkup, mathExtension } from './stream-markdown-utils'

export interface StreamListItem {
  checked?: boolean
  parts: StreamPart[]
}

export type StreamPart
  = | { type: 'heading', depth: 1 | 2 | 3 | 4 | 5 | 6, inlines: TxStreamInline[] }
    | { type: 'paragraph', inlines: TxStreamInline[], tight?: boolean }
    | { type: 'list', ordered: boolean, start?: number, items: StreamListItem[] }
    | { type: 'quote', parts: StreamPart[] }
    | { type: 'rule' }
    | { type: 'code', lang?: string, code: string, filename?: string }
    | { type: 'markdown', raw: string }
    | { type: 'custom', name: string, props?: Record<string, unknown> }

export interface StreamElementParseOptions {
  streaming?: boolean
  sources?: readonly AiSourceItem[]
}

// ============================================================================
// Markdown -> StreamPart parser
// ============================================================================

const markdownLexer = new Marked({ gfm: true }).use(cjkEmphasisExtension()).use(mathExtension())
const DELEGATED_INLINE = new Set(['image', 'mathInline', 'html'])
const CITATION_RE = /\[(\d+)\]/g

function hasDelegatedInline(tokens: Token[] | undefined): boolean {
  return Boolean(tokens?.some(token =>
    DELEGATED_INLINE.has(token.type)
    || ('tokens' in token && hasDelegatedInline((token as { tokens?: Token[] }).tokens)),
  ))
}

function withMark(marks: TxStreamMark[], mark: TxStreamMark): TxStreamMark[] {
  return marks.includes(mark) ? marks : [...marks, mark]
}

function textInlines(
  text: string,
  marks: TxStreamMark[],
  href: string | undefined,
  sources: readonly AiSourceItem[],
): TxStreamInline[] {
  if (!text)
    return []
  const style = { ...(marks.length > 0 ? { marks } : {}), ...(href ? { href } : {}) }
  if (sources.length === 0)
    return [{ type: 'text', text, ...style }]
  const out: TxStreamInline[] = []
  let last = 0
  for (const match of text.matchAll(CITATION_RE)) {
    const index = Number(match[1])
    const source = index >= 1 ? sources[index - 1] : undefined
    if (!source)
      continue
    const at = match.index ?? 0
    if (at > last)
      out.push({ type: 'text', text: text.slice(last, at), ...style })
    out.push({ type: 'citation', source: source as unknown as TxStreamSourceItem, index })
    last = at + match[0].length
  }
  if (last < text.length)
    out.push({ type: 'text', text: text.slice(last), ...style })
  return out
}

function parseInlines(
  tokens: Token[] | undefined,
  sources: readonly AiSourceItem[],
  marks: TxStreamMark[] = [],
  href?: string,
  cite = true,
): TxStreamInline[] {
  const out: TxStreamInline[] = []
  for (const token of tokens ?? []) {
    switch (token.type) {
      case 'text': {
        const text = token as Tokens.Text
        if (text.tokens?.length)
          out.push(...parseInlines(text.tokens, sources, marks, href, cite))
        else
          out.push(...textInlines(text.text, marks, href, cite ? sources : []))
        break
      }
      case 'strong':
      case 'em':
      case 'del':
        out.push(...parseInlines((token as Tokens.Strong).tokens, sources, withMark(marks, token.type), href, cite))
        break
      case 'codespan':
        out.push(...textInlines((token as Tokens.Codespan).text, withMark(marks, 'code'), href, []))
        break
      case 'link': {
        const link = token as Tokens.Link
        out.push(...parseInlines(link.tokens, sources, marks, link.href, false))
        break
      }
      case 'br':
        out.push(...textInlines(' ', marks, href, []))
        break
      case 'escape':
        out.push(...textInlines((token as Tokens.Escape).text, marks, href, []))
        break
      default:
        out.push(...textInlines(token.raw, marks, href, []))
    }
  }
  return out
}

function parseBlockParts(tokens: Token[] | undefined, sources: readonly AiSourceItem[], tight: boolean): StreamPart[] {
  const parts: StreamPart[] = []
  let delegated: string[] = []
  const flush = () => {
    if (delegated.length > 0)
      parts.push({ type: 'markdown', raw: delegated.join('') })
    delegated = []
  }

  for (const token of tokens ?? []) {
    if (token.type === 'space') {
      if (delegated.length > 0)
        delegated.push(token.raw)
      continue
    }
    if (token.type === 'def' || token.type === 'checkbox')
      continue

    let part: StreamPart | null = null
    switch (token.type) {
      case 'heading': {
        const heading = token as Tokens.Heading
        if (!hasDelegatedInline(heading.tokens)) {
          const depth = Math.min(6, Math.max(1, heading.depth)) as 1 | 2 | 3 | 4 | 5 | 6
          part = { type: 'heading', depth, inlines: parseInlines(heading.tokens, sources) }
        }
        break
      }
      case 'paragraph':
      case 'text': {
        const block = token as Tokens.Paragraph | Tokens.Text
        if (!hasDelegatedInline(block.tokens)) {
          const content = block.tokens?.length
            ? parseInlines(block.tokens, sources)
            : textInlines(block.text, [], undefined, sources)
          part = token.type === 'text' && tight
            ? { type: 'paragraph', inlines: content, tight: true }
            : { type: 'paragraph', inlines: content }
        }
        break
      }
      case 'list': {
        const list = token as Tokens.List
        const start = typeof list.start === 'number' ? list.start : undefined
        part = {
          type: 'list',
          ordered: list.ordered,
          ...(list.ordered && start !== undefined ? { start } : {}),
          items: list.items.map(item => ({
            ...(item.task ? { checked: Boolean(item.checked) } : {}),
            parts: parseBlockParts(item.tokens, sources, true),
          })),
        }
        break
      }
      case 'blockquote':
        part = { type: 'quote', parts: parseBlockParts((token as Tokens.Blockquote).tokens, sources, false) }
        break
      case 'hr':
        part = { type: 'rule' }
        break
      case 'code': {
        const code = token as Tokens.Code
        const lang = code.lang?.trim().split(/\s+/)[0]?.toLowerCase() || undefined
        if (lang !== 'mermaid')
          part = { type: 'code', ...(lang ? { lang } : {}), code: code.text }
        break
      }
    }

    if (part) {
      flush()
      parts.push(part)
    }
    else {
      delegated.push(token.raw)
    }
  }
  flush()
  return parts
}

export function parseStreamMarkdown(content: string, options: StreamElementParseOptions = {}): StreamPart[] {
  const source = options.streaming ? completeInlineMarkup(content) : content
  return parseBlockParts(markdownLexer.lexer(source), options.sources ?? [], false)
}

// ============================================================================
// Single-clock stream planner
// ============================================================================

type TextPart = Extract<StreamPart, { type: 'heading' | 'paragraph' }>

interface PlanBase {
  key: string
  start: number
  units: number
}

export type PlanNode
  = | (PlanBase & { kind: 'text', part: TextPart, model: StreamModel, full: TxStreamInline[] })
    | (PlanBase & { kind: 'code', part: Extract<StreamPart, { type: 'code' }>, ends: number[] })
    | (PlanBase & { kind: 'markdown', part: Extract<StreamPart, { type: 'markdown' }>, ends: number[] })
    | (PlanBase & { kind: 'atom', part: Extract<StreamPart, { type: 'rule' | 'custom' }> })
    | (PlanBase & { kind: 'list', part: Extract<StreamPart, { type: 'list' }>, items: PlanItem[] })
    | (PlanBase & { kind: 'quote', part: Extract<StreamPart, { type: 'quote' }>, children: PlanNode[] })

export interface PlanItem extends PlanBase {
  checked?: boolean
  children: PlanNode[]
}

export type PlanCache = Map<string, { model: StreamModel, full: TxStreamInline[] }>

export interface StreamPlan {
  nodes: PlanNode[]
  total: number
  cache: PlanCache
}

export function lineEnds(raw: string): number[] {
  const ends: number[] = []
  let from = 0
  for (let at = raw.indexOf('\n'); at >= 0; at = raw.indexOf('\n', from)) {
    ends.push(at + 1)
    from = at + 1
  }
  if (from < raw.length)
    ends.push(raw.length)
  return ends
}

export function planParts(parts: readonly StreamPart[], locale?: string, previous?: PlanCache): StreamPlan {
  const cache: PlanCache = new Map()
  let cursor = 0

  const buildText = (part: TextPart, key: string): PlanNode => {
    const id = JSON.stringify(part.inlines)
    const known = cache.get(id) ?? previous?.get(id)
    const entry = known ?? { model: buildStreamModel(part.inlines, locale), full: part.inlines }
    cache.set(id, entry)
    const node: PlanNode = {
      kind: 'text',
      key,
      start: cursor,
      units: entry.model.units.length,
      part,
      model: entry.model,
      full: entry.full,
    }
    cursor += node.units
    return node
  }

  const buildNodes = (list: readonly StreamPart[], path: string): PlanNode[] => list.map((part, index) => {
    const key = `${path}${index}:${part.type}`
    switch (part.type) {
      case 'heading':
      case 'paragraph':
        return buildText(part, key)
      case 'code': {
        const ends = codeWordEnds(part.code)
        const node: PlanNode = { kind: 'code', key, start: cursor, units: ends.length, part, ends }
        cursor += node.units
        return node
      }
      case 'markdown': {
        const ends = lineEnds(part.raw)
        const node: PlanNode = { kind: 'markdown', key, start: cursor, units: ends.length, part, ends }
        cursor += node.units
        return node
      }
      case 'list': {
        const start = cursor
        const items = part.items.map((item, itemIndex): PlanItem => {
          const itemStart = cursor
          const children = buildNodes(item.parts, `${key}/${itemIndex}/`)
          return {
            key: `${key}/${itemIndex}`,
            start: itemStart,
            units: cursor - itemStart,
            ...(item.checked !== undefined ? { checked: item.checked } : {}),
            children,
          }
        })
        return { kind: 'list', key, start, units: cursor - start, part, items }
      }
      case 'quote': {
        const start = cursor
        const children = buildNodes(part.parts, `${key}/`)
        return { kind: 'quote', key, start, units: cursor - start, part, children }
      }
      default: {
        const node: PlanNode = { kind: 'atom', key, start: cursor, units: 1, part }
        cursor += 1
        return node
      }
    }
  })

  const nodes = buildNodes(parts, '')
  return { nodes, total: cursor, cache }
}

// ============================================================================
// TxStreamElement component
// ============================================================================

export interface TxStreamElementHandle {
  readonly state: TxStreamState
  replay: () => void
  skip: () => void
}

export interface TxStreamElementProps extends Omit<HTMLAttributes<HTMLDivElement>, 'content'> {
  content?: string
  parts?: StreamPart[]
  streaming?: boolean
  sources?: AiSourceItem[]
  wordMs?: number
  maxLagMs?: number
  drainMs?: number
  pauseMs?: number
  reveal?: TxStreamRevealPreset
  caret?: boolean
  reserve?: boolean
  renderers?: Record<string, ComponentType<Record<string, unknown>>>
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
  codeFrameLabelFormatter?: (lang: string) => string
  markdownProps?: Partial<TxStreamMarkdownProps>
  locale?: string
  renderCaret?: (props: { state: TxStreamState }) => ReactNode
  renderCitation?: (props: { source: AiSourceItem, label?: string, index?: number }) => ReactNode
  renderInline?: (props: { name: string, props?: Record<string, unknown> }) => ReactNode
  renderCode?: (props: { part: Extract<StreamPart, { type: 'code' }>, code: string, streaming: boolean }) => ReactNode
  renderPart?: (props: { part: Extract<StreamPart, { type: 'custom' }>, state: TxStreamState }) => ReactNode
  renderFooter?: (props: { state: TxStreamState, done: boolean }) => ReactNode
  onStateChange?: (state: TxStreamState) => void
  onDone?: () => void
  onCite?: (source: AiSourceItem) => void
  onCodeRun?: (payload: CodeRunPayload) => void
}

export type StreamElementProps = TxStreamElementProps

const EMPTY_INLINES: TxStreamInline[] = []

export const TxStreamElement = forwardRef<TxStreamElementHandle, TxStreamElementProps>((
  {
    content = '',
    parts: partsProp,
    streaming = false,
    sources,
    wordMs,
    maxLagMs,
    drainMs,
    pauseMs,
    reveal = 'blur',
    caret = true,
    reserve = false,
    renderers,
    copyLabel,
    copiedLabel,
    runnable = false,
    runLabel,
    ranLabel,
    runTitle,
    previewable = true,
    autoPreview = false,
    previewScripts = false,
    previewLabel,
    codeLabel,
    codeFrameLabelFormatter,
    markdownProps,
    locale = 'zh',
    renderCaret,
    renderCitation,
    renderInline,
    renderCode,
    renderPart,
    renderFooter,
    onStateChange,
    onDone,
    onCite,
    onCodeRun,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const parts = useMemo<readonly StreamPart[]>(
    () => partsProp ?? parseStreamMarkdown(content, { streaming, sources }),
    [partsProp, content, streaming, sources],
  )

  const planCacheRef = useRef<PlanCache | undefined>(undefined)
  const plan = useMemo(() => {
    const result = planParts(parts, locale, planCacheRef.current)
    planCacheRef.current = result.cache
    return result
  }, [parts, locale])

  const reduced = useReducedMotion()
  const preset: TxStreamRevealPreset = reduced ? 'none' : reveal
  const revealDuration = streamRevealDuration(preset)

  const optsRef = useRef({
    total: plan.total,
    streaming,
    wordMs,
    maxLagMs,
    drainMs,
    pauseMs,
    paced: !reduced,
    onStateChange,
    onDone,
  })
  optsRef.current = {
    total: plan.total,
    streaming,
    wordMs,
    maxLagMs,
    drainMs,
    pauseMs,
    paced: !reduced,
    onStateChange,
    onDone,
  }

  const pacerRef = useRef<ReturnType<typeof createReactiveStreamPacer> | null>(null)
  if (!pacerRef.current) {
    pacerRef.current = createReactiveStreamPacer({
      total: () => optsRef.current.total,
      streaming: () => optsRef.current.streaming,
      wordMs: () => optsRef.current.wordMs,
      maxLagMs: () => optsRef.current.maxLagMs,
      drainMs: () => optsRef.current.drainMs,
      pauseMs: () => optsRef.current.pauseMs,
      paced: () => optsRef.current.paced,
      onState: (next) => {
        optsRef.current.onStateChange?.(next)
        if (next === 'done')
          optsRef.current.onDone?.()
      },
    })
  }
  const pacer = pacerRef.current

  useEffect(() => {
    pacer.sync()
  }, [pacer, plan.total, streaming, reduced])

  useEffect(() => {
    return () => pacer.stop()
  }, [pacer])

  const revealed = useSignal(pacer.revealed)
  const state = useSignal(pacer.state)

  const live = state === 'streaming' || state === 'paused' || state === 'draining'
  const reserving = reserve && !streaming && revealed < plan.total

  const [generation, setGeneration] = useState(0)
  const appearingRef = useRef(false)
  useEffect(() => {
    appearingRef.current = true
  }, [])

  const liveRef = useRef<HTMLDivElement | null>(null)
  const [heldHeight, setHeldHeight] = useState(0)
  useEffect(() => {
    if (!reserving)
      setHeldHeight(0)
  }, [reserving])

  const replay = useCallback(() => {
    const height = reserve && !streaming ? (liveRef.current?.getBoundingClientRect().height ?? 0) : 0
    setGeneration(g => g + 1)
    pacer.replay()
    setHeldHeight(reserve && !streaming && plan.total > 0 ? height : 0)
  }, [reserve, streaming, pacer, plan.total])

  const skip = useCallback(() => {
    appearingRef.current = false
    setGeneration(g => g + 1)
    pacer.skip()
    queueMicrotask(() => {
      appearingRef.current = true
    })
  }, [pacer])

  useImperativeHandle(
    ref,
    () => ({
      get state() {
        return pacer.state.value
      },
      replay,
      skip,
    }),
    [pacer, replay, skip],
  )

  const renderPlanNodes = (
    nodes: readonly PlanNode[],
    ctx: { revealed: number, live: boolean, still: boolean, keyPrefix: string },
  ): ReactNode[] => {
    const out: ReactNode[] = []
    for (const node of nodes) {
      if (node.start >= ctx.revealed && node.units > 0)
        break
      const key = `${ctx.keyPrefix}${node.key}`

      if (node.kind === 'quote') {
        out.push(
          <blockquote key={key} className="tx-stream-element__quote">
            {renderPlanNodes(node.children, ctx)}
          </blockquote>,
        )
        continue
      }

      if (node.kind === 'list') {
        const listItems: ReactNode[] = []
        for (const item of node.items) {
          if (item.start >= ctx.revealed && item.units > 0)
            break
          listItems.push(
            <li key={`${ctx.keyPrefix}${item.key}`} className={item.checked !== undefined ? 'is-task' : undefined}>
              {item.checked !== undefined && (
                <input
                  className="tx-stream-element__task"
                  type="checkbox"
                  checked={item.checked}
                  disabled
                  tabIndex={-1}
                  readOnly
                />
              )}
              {renderPlanNodes(item.children, ctx)}
            </li>,
          )
        }
        out.push(
          node.part.ordered
            ? (
                <ol
                  key={key}
                  className="tx-stream-element__list"
                  start={node.part.start !== undefined && node.part.start !== 1 ? node.part.start : undefined}
                >
                  {listItems}
                </ol>
              )
            : (
                <ul key={key} className="tx-stream-element__list">
                  {listItems}
                </ul>
              ),
        )
        continue
      }

      const count = Math.min(Math.max(0, ctx.revealed - node.start), node.units)
      const last = count > 0 && ctx.revealed <= node.start + node.units
      const head = ctx.live && last
      const partReveal: TxStreamRevealPreset = ctx.still ? 'none' : reveal
      const partCaret = caret && !ctx.still && last

      if (node.kind === 'text') {
        const tag = node.part.type === 'heading' ? `h${node.part.depth}` : node.part.tight ? 'div' : 'p'
        const prefixContent = count >= node.units
          ? node.full
          : count <= 0
            ? EMPTY_INLINES
            : sliceStreamContent(node.model, count)
        out.push(
          createElement(
            tag,
            {
              key,
              className: cn('tx-stream-element__text', {
                'is-tight': node.part.type === 'paragraph' && node.part.tight,
                'is-live': head,
              }),
            },
            <TxStreamText
              content={prefixContent}
              paced={false}
              appear={!ctx.still && appearingRef.current && !reduced}
              streaming={head}
              reveal={partReveal}
              caret={partCaret}
              locale={locale}
              renderCaret={renderCaret ? s => renderCaret({ state: s }) : undefined}
              renderCitation={renderCitation
                ? ({ source, label, index }) => renderCitation({ source: source as unknown as AiSourceItem, label, index })
                : undefined}
              renderInline={renderInline}
              onCite={source => onCite?.(source as unknown as AiSourceItem)}
            />,
          ),
        )
        continue
      }

      if (node.kind === 'code') {
        const shown = count >= node.units ? node.part.code : node.part.code.slice(0, node.ends[count - 1] ?? 0)
        if (renderCode) {
          out.push(
            <div key={key} className="tx-stream-element__code">
              {renderCode({ part: node.part, code: shown, streaming: head })}
            </div>,
          )
        }
        else {
          out.push(
            <TxCodeStream
              key={key}
              className="tx-stream-element__code"
              code={shown}
              streaming={head}
              paced={false}
              appear={!ctx.still && appearingRef.current && !reduced}
              reveal={partReveal}
              caret={partCaret}
              lang={node.part.lang}
              langLabel={node.part.lang}
              filename={node.part.filename}
              copyLabel={copyLabel}
              copiedLabel={copiedLabel}
              runnable={runnable}
              runLabel={runLabel}
              ranLabel={ranLabel}
              runTitle={runTitle}
              onRun={onCodeRun}
              previewable={previewable}
              autoPreview={autoPreview}
              previewScripts={previewScripts}
              previewLabel={previewLabel}
              codeLabel={codeLabel}
              frameLabelFormatter={codeFrameLabelFormatter}
              renderCaret={renderCaret ? s => renderCaret({ state: s }) : undefined}
            />,
          )
        }
        continue
      }

      if (node.kind === 'markdown') {
        const shown = count >= node.units ? node.part.raw : node.part.raw.slice(0, node.ends[count - 1] ?? 0)
        out.push(
          <TxStreamMarkdown
            key={key}
            {...markdownProps}
            className={cn('tx-stream-element__markdown', markdownProps?.className)}
            content={shown}
            paced={false}
            streaming={head}
            reveal={partReveal}
            caret={partCaret}
          />,
        )
        continue
      }

      // atom: rule | custom
      if (count < 1)
        continue
      if (node.part.type === 'rule') {
        out.push(
          <hr key={key} className={cn('tx-stream-element__rule', !ctx.still && 'tx-stream-element__block')} />,
        )
        continue
      }
      const CustomComp = renderers?.[node.part.name]
      const rendered = renderPart
        ? renderPart({ part: node.part, state })
        : CustomComp
          ? <CustomComp {...(node.part.props ?? {})} />
          : null
      out.push(
        <div key={key} className={cn('tx-stream-element__custom', !ctx.still && 'tx-stream-element__block')}>
          {rendered}
        </div>,
      )
    }

    if (!ctx.still && ctx.live && ctx.revealed === 0 && caret) {
      out.push(
        <p key="lead" className="tx-stream-element__lead">
          <span className="tx-stream-element__caret" aria-hidden="true">
            {renderCaret ? renderCaret({ state }) : <TxStreamCaret state={state} />}
          </span>
        </p>,
      )
    }

    return out
  }

  const rootStyle: CSSProperties = {
    '--tx-stream-reveal-duration': `${revealDuration}ms`,
    ...style,
  } as CSSProperties

  return (
    <div
      className={cn('tx-stream-element', `is-reveal-${preset}`, { 'is-reserving': reserving }, className)}
      style={rootStyle}
      aria-busy={live ? 'true' : undefined}
      {...rest}
    >
      {reserving && (
        <div className="tx-stream-element__reserve" aria-hidden="true" inert>
          {renderPlanNodes(plan.nodes, { revealed: plan.total, live: false, still: true, keyPrefix: 'r:' })}
        </div>
      )}
      <div
        ref={liveRef}
        className="tx-stream-element__live"
        style={heldHeight > 0 ? { minHeight: `${heldHeight}px` } : undefined}
      >
        {renderPlanNodes(plan.nodes, { revealed, live, still: false, keyPrefix: `${generation}:` })}
      </div>
      {renderFooter?.({ state, done: state === 'done' })}
    </div>
  )
})

TxStreamElement.displayName = 'TxStreamElement'
