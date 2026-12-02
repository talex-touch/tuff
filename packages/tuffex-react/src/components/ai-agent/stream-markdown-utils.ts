import type { Marked, MarkedExtension, Token, TokenizerAndRendererExtension, Tokens, TokensList } from 'marked'

// ============================================================================
// Runnable shell languages
// ============================================================================

export interface CodeRunPayload {
  /** Normalized lowercase language identifier (e.g. `bash`, `sh`, `zsh`). */
  lang: string
  /** Raw source text of the code block. */
  code: string
}

export const RUNNABLE_SHELL_LANGUAGES = new Set([
  'bash',
  'sh',
  'shell',
  'zsh',
  'fish',
  'ksh',
  'csh',
  'dash',
  'console',
  'terminal',
  'shellsession',
  'shell-session',
  'cmd',
  'bat',
  'batch',
  'powershell',
  'pwsh',
  'ps1',
])

export function isRunnableShellLanguage(lang?: string): boolean {
  if (!lang)
    return false
  return RUNNABLE_SHELL_LANGUAGES.has(lang.trim().toLowerCase())
}

// ============================================================================
// Remote image consent policy (module-level, subscribable from React)
// ============================================================================

const allowedSources = new Set<string>()
let sessionAllowed = false
let policyVersion = 0
const policyListeners = new Set<() => void>()

function notifyPolicy(): void {
  policyVersion += 1
  for (const listener of policyListeners)
    listener()
}

const REMOTE_SCHEME = /^(?:https?:)?\/\//i

export function isRemoteImage(src: string): boolean {
  return REMOTE_SCHEME.test(src.trim())
}

export function isRemoteImageAllowed(src: string): boolean {
  return sessionAllowed || allowedSources.has(src)
}

export function allowRemoteImageOnce(src: string): void {
  if (allowedSources.has(src))
    return
  allowedSources.add(src)
  notifyPolicy()
}

export function allowRemoteImagesForSession(): void {
  if (sessionAllowed)
    return
  sessionAllowed = true
  notifyPolicy()
}

export function resetRemoteImagePolicy(): void {
  if (!sessionAllowed && allowedSources.size === 0)
    return
  allowedSources.clear()
  sessionAllowed = false
  notifyPolicy()
}

export function subscribeRemoteImagePolicy(listener: () => void): () => void {
  policyListeners.add(listener)
  return () => policyListeners.delete(listener)
}

export function getRemoteImagePolicyVersion(): number {
  return policyVersion
}

// ============================================================================
// Speculative inline / table / block-marker completion for live streaming
// ============================================================================

const MAX_RUN = 3

interface OpenRun {
  char: string
  length: number
  after: number
}

const LIST_PREFIX_RE = /^ {0,3}(?:[*+-]|\d+[.)])(?:[ \t]+|$)/
const BARE_LIST_MARKER_RE = /^ {0,3}(?:[-*+]|\d+[.)])$/
const BARE_HEADING_MARKER_RE = /^ {0,3}#{1,6}$/

export function trimIncompleteBlockMarker(content: string): string {
  if (!content)
    return content

  const lines = content.split('\n')
  let inFence = false
  let fenceMarker = ''
  for (let i = 0; i < lines.length - 1; i++) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(lines[i]!)
    if (!fence)
      continue
    const marker = fence[1]!
    if (!inFence) {
      inFence = true
      fenceMarker = marker
    }
    else if (marker[0] === fenceMarker[0] && marker.length >= fenceMarker.length) {
      inFence = false
      fenceMarker = ''
    }
  }
  if (inFence)
    return content

  const last = lines[lines.length - 1]!
  const prev = lines.length >= 2 ? lines[lines.length - 2]! : ''
  const afterBoundary = lines.length === 1 || prev.trim() === '' || LIST_PREFIX_RE.test(prev)

  if (BARE_HEADING_MARKER_RE.test(last) || (afterBoundary && BARE_LIST_MARKER_RE.test(last)))
    return lines.slice(0, -1).join('\n')

  return content
}

export function completeInlineMarkup(content: string): string {
  if (!content)
    return content

  const lines = content.split('\n')
  let inFence = false
  let fenceMarker = ''

  let backtickRun = 0
  let backtickAfter = -1
  const runs: OpenRun[] = []
  let openBracket = false
  let openParen = false
  let lineOffset = 0

  for (const [lineIndex, line] of lines.entries()) {
    const fence = /^ {0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      const marker = fence[1]!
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
      const char = line[index]!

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
        if (length > MAX_RUN)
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
        continue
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
  for (let index = runs.length - 1; index >= 0; index--) {
    const run = runs[index]!
    completed += run.char.repeat(run.length)
  }
  if (backtickRun > 0)
    completed += '`'.repeat(backtickRun)

  return completed
}

export function completeTable(content: string): string {
  const lines = content.split('\n')
  let start = lines.length
  while (start > 0 && /^\s*\|/.test(lines[start - 1] ?? ''))
    start -= 1
  if (start === lines.length)
    return content

  const run = lines.slice(start)
  const header = run[0]!
  if (run.length > 1 && /^[\s:|-]+$/.test(run[1]!) && run[1]!.includes('-'))
    return content

  const columns = header.split('|').filter((_, index, all) => index > 0 && index < all.length - 1).length
  if (columns === 0)
    return content

  const delimiter = `|${' --- |'.repeat(columns)}`
  if (run.length === 1)
    return `${content}\n${delimiter}`

  return [...lines.slice(0, start + 1), delimiter, ...lines.slice(start + 1)].join('\n')
}

// ============================================================================
// CJK emphasis Marked extension
// ============================================================================

const CJK_CHAR_RE = /[\u2E80-\u2EFF\u2F00-\u2FDF\u3040-\u30FF\u31F0-\u31FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F]/
const PUNCT_RE = /[\p{P}\p{S}]/u
const WHITESPACE_RE = /\s/
const OPEN_ASTERISKS_RE = /^(\*+)(?=[^\s*])/

function isWhitespaceOrEmpty(char: string): boolean {
  return !char || WHITESPACE_RE.test(char)
}

function isPunct(char: string): boolean {
  return Boolean(char) && PUNCT_RE.test(char)
}

function isCjk(char: string): boolean {
  return Boolean(char) && CJK_CHAR_RE.test(char)
}

function canOpenCjkAsterisk(prevChar: string, nextChar: string): { valid: boolean, cjkRelaxed: boolean } {
  if (!nextChar || WHITESPACE_RE.test(nextChar))
    return { valid: false, cjkRelaxed: false }
  if (!isPunct(nextChar))
    return { valid: true, cjkRelaxed: false }
  if (isWhitespaceOrEmpty(prevChar) || isPunct(prevChar))
    return { valid: true, cjkRelaxed: false }
  if (isCjk(prevChar))
    return { valid: true, cjkRelaxed: true }
  return { valid: false, cjkRelaxed: false }
}

function canCloseCjkAsterisk(prevChar: string, nextChar: string): { valid: boolean, cjkRelaxed: boolean } {
  if (!prevChar || WHITESPACE_RE.test(prevChar))
    return { valid: false, cjkRelaxed: false }
  if (!isPunct(prevChar))
    return { valid: true, cjkRelaxed: false }
  if (isWhitespaceOrEmpty(nextChar) || isPunct(nextChar))
    return { valid: true, cjkRelaxed: false }
  if (isCjk(nextChar))
    return { valid: true, cjkRelaxed: true }
  return { valid: false, cjkRelaxed: false }
}

export function cjkEmphasisExtension(): MarkedExtension {
  return {
    tokenizer: {
      emStrong(src: string, maskedSrc: string, prevChar = ''): Tokens.Em | Tokens.Strong | false | undefined {
        const openMatch = OPEN_ASTERISKS_RE.exec(src)
        const openRun = openMatch?.[1]
        if (!openRun)
          return false
        const openLen = openRun.length
        const afterOpen = src[openLen] ?? ''
        const openCheck = canOpenCjkAsterisk(prevChar, afterOpen)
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

          const closeCheck = canCloseCjkAsterisk(beforeClose, afterClose)
          const innerOpenCheck = canOpenCjkAsterisk(beforeClose, afterClose)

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

// ============================================================================
// Math syntax Marked extension (dependency-free with optional renderer hook)
// ============================================================================

export const MAX_TEX_LENGTH = 2000

export interface MathToken {
  type: 'mathInline' | 'mathBlock'
  raw: string
  text: string
}

export function looksLikeInlineMath(tex: string): boolean {
  if (!tex || tex.length > MAX_TEX_LENGTH)
    return false
  if (/^\s/.test(tex) || /\s$/.test(tex))
    return false
  if (tex.includes('\n'))
    return false
  if (/^\d+(?:[.,]\d+)?$/.test(tex))
    return false
  return true
}

const MATH_BLOCK_RULE = /^ {0,3}\$\$([\s\S]+?)\$\$(?:\n|$)/
const MATH_BLOCK_START = /\n {0,3}\$\$/
const MATH_INLINE_RULE = /^\$((?:\\.|[^$\\])+)\$/

function escapeHtmlText(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

export function createMathExtension(render: (token: MathToken, displayMode: boolean) => string): MarkedExtension {
  const mathBlock: TokenizerAndRendererExtension = {
    name: 'mathBlock',
    level: 'block',
    start(src: string) {
      const match = MATH_BLOCK_START.exec(src)
      return match ? match.index + 1 : undefined
    },
    tokenizer(src: string) {
      const match = MATH_BLOCK_RULE.exec(src)
      if (!match)
        return undefined
      const tex = match[1]!.trim()
      if (!tex || tex.length > MAX_TEX_LENGTH)
        return undefined
      return { type: 'mathBlock', raw: match[0], text: tex }
    },
    renderer(token) {
      return render(token as MathToken, true)
    },
  }

  const mathInline: TokenizerAndRendererExtension = {
    name: 'mathInline',
    level: 'inline',
    start(src: string) {
      return src.indexOf('$')
    },
    tokenizer(src: string) {
      const match = MATH_INLINE_RULE.exec(src)
      if (!match)
        return undefined
      const tex = match[1]!
      if (!looksLikeInlineMath(tex))
        return undefined
      return { type: 'mathInline', raw: match[0], text: tex }
    },
    renderer(token) {
      return render(token as MathToken, false)
    },
  }

  return { extensions: [mathBlock, mathInline] }
}

export function mathExtension(
  renderMath?: (tex: string, displayMode: boolean) => string,
): MarkedExtension {
  return createMathExtension((token, displayMode) => {
    const rendered = renderMath
      ? renderMath(token.text, displayMode)
      : displayMode
        ? `<pre class="tx-stream-md__math-tex">${escapeHtmlText(token.text)}</pre>`
        : `<code class="tx-stream-md__math-tex">${escapeHtmlText(token.text)}</code>`
    return displayMode
      ? `<div class="tx-stream-md__math-block">${rendered}</div>`
      : `<span class="tx-stream-md__math-inline">${rendered}</span>`
  })
}

// ============================================================================
// Hardened HTML extension (tables + copy CSV, noopener links, blocked images)
// ============================================================================

function escapeAttribute(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function escapeHref(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

export interface HardenHtmlLabels {
  blockedImage: string
  loadOnce: string
  allowSession: string
  copyTable: string
}

export interface HardenHtmlOptions {
  blockRemoteImages: boolean
  labels: HardenHtmlLabels
}

function blockedImagePlaceholder(src: string, alt: string, labels: HardenHtmlLabels): string {
  const safeSrc = escapeHref(src)
  return (
    `<span class="tx-stream-md__blocked-image" data-tx-blocked-image="${safeSrc}">`
    + `<span class="tx-stream-md__blocked-image-icon" aria-hidden="true">!</span>`
    + `<span class="tx-stream-md__blocked-image-body">`
    + `<span class="tx-stream-md__blocked-image-title">${escapeAttribute(labels.blockedImage)}</span>`
    + `${alt ? `<span class="tx-stream-md__blocked-image-alt">${alt}</span>` : ''}`
    + `<span class="tx-stream-md__blocked-image-src">${safeSrc}</span>`
    + `</span>`
    + `<span class="tx-stream-md__blocked-image-actions">`
    + `<button type="button" data-tx-image-action="once">${escapeAttribute(labels.loadOnce)}</button>`
    + `<button type="button" data-tx-image-action="session">${escapeAttribute(labels.allowSession)}</button>`
    + `</span>`
    + `</span>`
  )
}

export function hardenHtmlExtension(options: () => HardenHtmlOptions): MarkedExtension {
  return {
    renderer: {
      table(token: Tokens.Table): string {
        const renderCells = (cells: Tokens.TableCell[], tag: 'th' | 'td'): string =>
          cells.map(cell => `<${tag}>${this.parser.parseInline(cell.tokens)}</${tag}>`).join('')
        const header = `<tr>${renderCells(token.header, 'th')}</tr>`
        const bodyRows = token.rows.map(row => `<tr>${renderCells(row, 'td')}</tr>`).join('')
        const rows = bodyRows ? `<tbody>${bodyRows}</tbody>` : ''
        return (
          `<div class="tx-stream-md__table-wrap">`
          + `<div class="tx-stream-md__table-scroll">`
          + `<table><thead>${header}</thead>${rows}</table>`
          + `</div>`
          + `<button type="button" class="tx-stream-md__table-copy" data-tx-table-copy>`
          + `${escapeAttribute(options().labels.copyTable)}</button>`
          + `</div>`
        )
      },
      link(token: Tokens.Link): string {
        const { href, title } = token
        const text = this.parser.parseInline(token.tokens)
        const titleAttr = title ? ` title="${escapeAttribute(title)}"` : ''
        return `<a href="${escapeHref(href)}"${titleAttr} rel="noopener noreferrer">${text}</a>`
      },
      image(token: Tokens.Image): string {
        const { href, title, text } = token
        const { blockRemoteImages, labels } = options()
        const alt = escapeAttribute(text ?? '')
        if (blockRemoteImages && isRemoteImage(href) && !isRemoteImageAllowed(href))
          return blockedImagePlaceholder(href, alt, labels)

        const titleAttr = title ? ` title="${escapeAttribute(title)}"` : ''
        const altAttr = ` alt="${alt}"`
        return `<img src="${escapeHref(href)}"${altAttr}${titleAttr} loading="lazy" decoding="async" referrerpolicy="no-referrer">`
      },
    },
  }
}

// ============================================================================
// Table -> CSV serializer
// ============================================================================

export function escapeCsvField(value: string): string {
  const needsQuotes = /[",\n\r]/.test(value)
  if (!needsQuotes)
    return value
  return `"${value.replace(/"/g, '""')}"`
}

function cellText(cell: Element): string {
  return (cell.textContent ?? '').replace(/\s+/g, ' ').trim()
}

export function tableToCsv(table: HTMLTableElement): string {
  const rows: string[] = []
  for (const row of Array.from(table.rows)) {
    const cells = Array.from(row.cells).map(cell => escapeCsvField(cellText(cell)))
    rows.push(cells.join(','))
  }
  return rows.join('\r\n')
}

// ============================================================================
// Incremental block stream
// ============================================================================

export interface StreamBlock {
  id: number
  type: 'markup' | 'code'
  html: string
  raw: string
  lang: string
  code: string
  fenceClosed: boolean
}

export interface BlockStreamOptions {
  marked: Marked
  sanitize?: (html: string) => string
}

export interface BlockStream {
  update: (content: string) => StreamBlock[]
  reset: () => void
}

interface BlockEntry {
  id: number
  raw: string
  block: StreamBlock | null
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/

function isFenceClosed(raw: string): boolean {
  const open = FENCE_OPEN_RE.exec(raw)
  if (!open)
    return false
  const marker = open[1] ?? ''
  const close = new RegExp(`\\n {0,3}[${marker.charAt(0)}]{${marker.length},}[ \\t]*\\n?$`)
  return close.test(raw.slice(open[0].length))
}

function fingerprintLinks(links: TokensList['links']): string {
  const keys = Object.keys(links)
  if (keys.length === 0)
    return ''
  keys.sort()
  return JSON.stringify(keys.map(key => [key, links[key]?.href ?? '', links[key]?.title ?? '']))
}

export function createBlockStream(options: BlockStreamOptions): BlockStream {
  const { marked } = options
  const sanitize = options.sanitize ?? ((html: string) => html)

  let entries: BlockEntry[] = []
  let linksSalt = ''
  let seq = 0

  function renderToken(token: Token, id: number): StreamBlock | null {
    if (token.type === 'space')
      return null

    if (token.type === 'code') {
      const codeToken = token as Tokens.Code
      const rawLang = typeof codeToken.lang === 'string' ? codeToken.lang : ''
      return {
        id,
        type: 'code',
        html: '',
        raw: codeToken.raw,
        lang: rawLang.trim().split(/\s+/)[0]?.toLowerCase() ?? '',
        code: codeToken.text,
        fenceClosed: isFenceClosed(codeToken.raw),
      }
    }

    return {
      id,
      type: 'markup',
      html: sanitize(marked.parser([token])),
      raw: token.raw,
      lang: '',
      code: '',
      fenceClosed: true,
    }
  }

  function blocks(): StreamBlock[] {
    const result: StreamBlock[] = []
    for (const entry of entries) {
      if (entry.block)
        result.push(entry.block)
    }
    return result
  }

  function update(content: string): StreamBlock[] {
    const tokens = marked.lexer(content)
    const salt = fingerprintLinks(tokens.links)
    const saltChanged = salt !== linksSalt
    linksSalt = salt

    const next: BlockEntry[] = []
    let mismatched = false

    for (let index = 0; index < tokens.length; index++) {
      const token = tokens[index]!
      const prev = entries[index]

      if (!mismatched && prev && prev.raw === token.raw) {
        next.push(saltChanged ? { id: prev.id, raw: prev.raw, block: renderToken(token, prev.id) } : prev)
        continue
      }

      const id = !mismatched && prev ? prev.id : ++seq
      mismatched = true
      next.push({ id, raw: token.raw, block: renderToken(token, id) })
    }

    entries = next
    return blocks()
  }

  function reset(): void {
    entries = []
    linksSalt = ''
  }

  return { update, reset }
}

// ============================================================================
// Stateless fresh-chunk animation tracker for innerHTML-patched tail blocks
// ============================================================================

export interface FreshChunksOptions {
  durationMs?: number
  className?: string
  itemClassName?: string
  now?: () => number
}

interface FreshChunk {
  start: number
  end: number
  t0: number
}

interface ItemArrival {
  index: number
  t0: number
}

const STREAM_ITEM_SELECTOR = 'li, tbody > tr'

export interface FreshChunks {
  update: (el: HTMLElement, blockId: number | string) => void
  seed: (el: HTMLElement, blockId: number | string) => void
  finish: (root: ParentNode) => void
  reset: () => void
}

export function createFreshChunks(options: FreshChunksOptions = {}): FreshChunks {
  const duration = options.durationMs ?? 440
  const className = options.className ?? 'tx-stream-md__fresh'
  const itemClassName = options.itemClassName ?? 'tx-stream-md__fresh-item'
  const now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))

  let blockId: number | string | null = null
  let text = ''
  let chunks: FreshChunk[] = []
  let itemCount = 0
  let itemArrivals: ItemArrival[] = []

  function reset(): void {
    blockId = null
    text = ''
    chunks = []
    itemCount = 0
    itemArrivals = []
  }

  function unwrap(root: ParentNode): void {
    for (const span of Array.from(root.querySelectorAll(`.${className}`))) {
      const parent = span.parentNode
      if (!parent)
        continue
      while (span.firstChild)
        parent.insertBefore(span.firstChild, span)
      parent.removeChild(span)
      if (parent instanceof Element || parent instanceof Document || parent instanceof DocumentFragment)
        parent.normalize()
    }
    for (const item of Array.from(root.querySelectorAll<HTMLElement>(`.${itemClassName}`))) {
      item.classList.remove(itemClassName)
      item.style.removeProperty('animation-delay')
    }
  }

  function wrapChunk(el: HTMLElement, chunk: FreshChunk, t: number): void {
    const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    let offset = 0
    const targets: Array<{ node: Text, from: number, to: number }> = []
    for (
      let node = walker.nextNode() as Text | null;
      node;
      node = walker.nextNode() as Text | null
    ) {
      const nodeStart = offset
      const nodeEnd = offset + node.data.length
      offset = nodeEnd
      const from = Math.max(chunk.start, nodeStart)
      const to = Math.min(chunk.end, nodeEnd)
      if (from < to) {
        const localFrom = from - nodeStart
        const localTo = to - nodeStart
        if (node.data.slice(localFrom, localTo).trim())
          targets.push({ node, from: localFrom, to: localTo })
      }
      if (nodeEnd >= chunk.end)
        break
    }

    const delay = `${(-(t - chunk.t0)).toFixed(1)}ms`
    for (const { node, from, to } of targets) {
      const middle = from > 0 ? node.splitText(from) : node
      if (to - from < middle.data.length)
        middle.splitText(to - from)
      const span = el.ownerDocument.createElement('span')
      span.className = className
      span.style.animationDelay = delay
      middle.parentNode?.insertBefore(span, middle)
      span.appendChild(middle)
    }
  }

  function update(el: HTMLElement, id: number | string): void {
    const t = now()
    unwrap(el)
    const nextText = (el.textContent ?? '').trimEnd()
    const items = Array.from(el.querySelectorAll<HTMLElement>(STREAM_ITEM_SELECTOR))

    if (blockId !== id) {
      blockId = id
      text = nextText
      chunks = nextText ? [{ start: 0, end: nextText.length, t0: t }] : []
      itemCount = items.length
      itemArrivals = []
    }
    else if (nextText.length > text.length && nextText.startsWith(text)) {
      chunks.push({ start: text.length, end: nextText.length, t0: t })
      text = nextText
      if (items.length > itemCount) {
        for (let index = itemCount; index < items.length; index++)
          itemArrivals.push({ index, t0: t })
      }
      else if (items.length < itemCount) {
        itemArrivals = itemArrivals.filter(entry => entry.index < items.length)
      }
      itemCount = items.length
    }
    else if (nextText !== text) {
      text = nextText
      chunks = []
      itemCount = items.length
      itemArrivals = []
    }
    else if (items.length > itemCount) {
      for (let index = itemCount; index < items.length; index++)
        itemArrivals.push({ index, t0: t })
      itemCount = items.length
    }

    chunks = chunks.filter(chunk => t - chunk.t0 < duration)
    for (const chunk of chunks)
      wrapChunk(el, chunk, t)

    itemArrivals = itemArrivals.filter(entry => t - entry.t0 < duration && entry.index < items.length)
    for (const entry of itemArrivals) {
      const item = items[entry.index]
      if (!item)
        continue
      item.classList.add(itemClassName)
      item.style.animationDelay = `${(-(t - entry.t0)).toFixed(1)}ms`
    }
  }

  function finish(root: ParentNode): void {
    unwrap(root)
    reset()
  }

  function seed(el: HTMLElement, id: number | string): void {
    unwrap(el)
    blockId = id
    text = (el.textContent ?? '').trimEnd()
    chunks = []
    itemCount = el.querySelectorAll(STREAM_ITEM_SELECTOR).length
    itemArrivals = []
  }

  return { update, seed, finish, reset }
}
