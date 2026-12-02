export const BROWSER_CAPTURE_MAX_BYTES = 8 * 1024

export interface BrowserPageCaptureContent {
  url?: string | null
  title?: string | null
  selectedText?: string | null
  visibleText?: string | null
  html?: string | null
}

export interface BrowserPageCapturePayload {
  url: string
  title: string
  favicon: string | null
  selectedText?: string
  excerpt?: string
  truncated: boolean
  byteLength: number
  /** True when page body text was unavailable (e.g. cross-origin / WebContentsView boundary). */
  metadataOnly: boolean
  /** True when captured while the page was still loading. */
  loading: boolean
  /** Ready-to-attach markdown context string bounded to <= 8 KB. */
  formattedContext: string
  capturedAt: number
}

const NON_CAPTURABLE_PROTOCOLS = ['about:', 'javascript:', 'data:', 'chrome:', 'devtools:', 'blob:']

const textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null

function utf8ByteLength(text: string): number {
  if (textEncoder) return textEncoder.encode(text).length
  let bytes = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4
  }
  return bytes
}

export function isCapturableBrowserUrl(url: string | null | undefined): boolean {
  const trimmed = typeof url === 'string' ? url.trim() : ''
  if (!trimmed) return false
  const lower = trimmed.toLowerCase()
  if (NON_CAPTURABLE_PROTOCOLS.some((protocol) => lower.startsWith(protocol))) {
    return false
  }
  return lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('file://')
}

const HTML_ENTITY_MAP: Readonly<Record<string, string>> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  '#39': "'",
  '#x27': "'"
}

const SKIPPED_HTML_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'SVG'])
const BLOCK_HTML_TAGS = new Set([
  'P',
  'DIV',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'MAIN',
  'ASIDE',
  'LI',
  'TR',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'BLOCKQUOTE',
  'PRE',
  'TABLE',
  'UL',
  'OL'
])

function decodeHtmlEntitiesSinglePass(text: string): string {
  return text.replace(/&(nbsp|amp|lt|gt|quot|#39|#x27);/gi, (match, name: string) => {
    return HTML_ENTITY_MAP[name.toLowerCase()] ?? match
  })
}

export function normalizeExtractedText(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function pushLineBreak(chunks: string[]): void {
  const last = chunks.at(-1)
  if (last && !last.endsWith('\n')) {
    chunks.push('\n')
  }
}

function collectDomNodeText(node: Node, chunks: string[]): void {
  if (node.nodeType === 3) {
    chunks.push(node.nodeValue ?? '')
    return
  }
  if (node.nodeType !== 1) return

  const tag = (node as Element).tagName.toUpperCase()
  if (SKIPPED_HTML_TAGS.has(tag)) return
  if (tag === 'BR') {
    chunks.push('\n')
    return
  }

  const isBlock = BLOCK_HTML_TAGS.has(tag)
  if (isBlock) pushLineBreak(chunks)
  for (const child of Array.from(node.childNodes)) {
    collectDomNodeText(child, chunks)
  }
  if (isBlock) pushLineBreak(chunks)
}

/**
 * Iterative, non-reconstructing fallback sanitizer used only when `DOMParser` is unavailable.
 * Loops until fixed point so nested script/style tag tricks, unclosed tags, or closing tags
 * with trailing whitespace cannot survive or reconstruct new tags, then decodes HTML entities
 * in a single pass to prevent double-unescaping.
 */
export function stripUnsafeHtmlFallback(input: string): string {
  if (!input) return ''
  let text = input

  // Pass 1: strip comments and dangerous executable/style blocks until fixed point.
  let previous = ''
  let iterations = 0
  while (text !== previous && iterations < 10) {
    previous = text
    iterations++
    text = text
      .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
      .replace(/<(script|style|noscript|template|svg)\b[^>]*>[\s\S]*?(?:<\/\1\b[^>]*>|$)/gi, '')
  }

  // Pass 2: replace block boundaries with newlines and strip remaining tags until fixed point.
  previous = ''
  iterations = 0
  while (text !== previous && iterations < 10) {
    previous = text
    iterations++
    text = text
      .replace(/<\s*br\s*\/?>/gi, '\n')
      .replace(
        /<\/\s*(?:p|div|section|article|header|footer|main|aside|li|tr|h[1-6]|blockquote|pre)\b[^>]*>/gi,
        '\n'
      )
      .replace(/<[^>]*>/g, ' ')
  }

  // Drop any stray unclosed `<` fragment left from malformed tags before single-pass entity decode.
  text = text.replace(/<[a-z!/][^>\n]*/gi, ' ')
  return normalizeExtractedText(decodeHtmlEntitiesSinglePass(text))
}

export function stripUnsafeHtmlToText(input: string): string {
  if (!input) return ''
  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(input, 'text/html')
      doc
        .querySelectorAll('script, style, noscript, template, svg')
        .forEach((node) => node.remove())
      const chunks: string[] = []
      if (doc.body) {
        collectDomNodeText(doc.body, chunks)
      }
      return normalizeExtractedText(chunks.join(''))
    } catch {
      // Fall through to iterative fallback if DOMParser rejects malformed input.
    }
  }
  return stripUnsafeHtmlFallback(input)
}

export function truncateUtf8Text(
  input: string,
  maxBytes: number
): { text: string; truncated: boolean; byteLength: number } {
  const budget = Math.max(0, Math.floor(maxBytes))
  if (!input || budget === 0) {
    return { text: '', truncated: Boolean(input), byteLength: 0 }
  }
  const fullBytes = utf8ByteLength(input)
  if (fullBytes <= budget) {
    return { text: input, truncated: false, byteLength: fullBytes }
  }

  const ellipsis = '…'
  const ellipsisBytes = utf8ByteLength(ellipsis)
  const contentBudget = Math.max(0, budget - ellipsisBytes)

  let out = ''
  let used = 0
  for (const ch of input) {
    const chBytes = utf8ByteLength(ch)
    if (used + chBytes > contentBudget) break
    out += ch
    used += chBytes
  }

  const trimmed = out.trimEnd()
  const finalText = budget >= ellipsisBytes ? `${trimmed}${ellipsis}` : trimmed
  return {
    text: finalText,
    truncated: true,
    byteLength: utf8ByteLength(finalText)
  }
}

export function buildBrowserPageCapturePayload(input: {
  url: string
  title?: string | null
  favicon?: string | null
  loading?: boolean
  selectedText?: string | null
  visibleText?: string | null
  html?: string | null
  metadataOnly?: boolean
  maxBytes?: number
  capturedAt?: number
}): BrowserPageCapturePayload {
  const maxBytes = Math.max(256, Math.floor(input.maxBytes ?? BROWSER_CAPTURE_MAX_BYTES))
  const url = input.url.trim()
  const title = (input.title ?? '').trim() || url
  const favicon = input.favicon ?? null
  const loading = Boolean(input.loading)
  const capturedAt = input.capturedAt ?? Date.now()

  const header = `[${title}](${url})`
  const headerBytes = utf8ByteLength(header)
  let remainingBudget = Math.max(0, maxBytes - headerBytes)

  const rawSelected = input.selectedText ? normalizeExtractedText(input.selectedText) : ''
  const normalizedVisible = input.visibleText ? normalizeExtractedText(input.visibleText) : ''
  const rawExcerpt = normalizedVisible || (input.html ? stripUnsafeHtmlToText(input.html) : '')

  let truncated = false
  let selectedText: string | undefined
  let excerpt: string | undefined

  if (rawSelected && remainingBudget > 16) {
    const selectedBudget = rawExcerpt
      ? Math.min(Math.floor(remainingBudget * 0.45), remainingBudget - 4)
      : remainingBudget - 4
    const sliced = truncateUtf8Text(rawSelected, Math.max(0, selectedBudget))
    if (sliced.text) {
      selectedText = sliced.text
      if (sliced.truncated) truncated = true
      const quotedBlock = selectedText
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
      remainingBudget = Math.max(0, remainingBudget - utf8ByteLength(`\n\n${quotedBlock}`))
    }
  }

  if (rawExcerpt && remainingBudget > 16) {
    const sliced = truncateUtf8Text(rawExcerpt, Math.max(0, remainingBudget - 2))
    if (sliced.text) {
      excerpt = sliced.text
      if (sliced.truncated) truncated = true
    }
  } else if (rawExcerpt && remainingBudget <= 16) {
    truncated = true
  }

  const parts: string[] = [header]
  if (selectedText) {
    const quoted = selectedText
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n')
    parts.push(quoted)
  }
  if (excerpt) {
    parts.push(excerpt)
  }

  const formattedCandidate = parts.join('\n\n')
  const finalFormatted = truncateUtf8Text(formattedCandidate, maxBytes)
  if (finalFormatted.truncated) truncated = true

  return {
    url,
    title,
    favicon,
    ...(selectedText ? { selectedText } : {}),
    ...(excerpt ? { excerpt } : {}),
    truncated,
    byteLength: finalFormatted.byteLength,
    metadataOnly: Boolean(input.metadataOnly) || (!selectedText && !excerpt),
    loading,
    formattedContext: finalFormatted.text,
    capturedAt
  }
}
