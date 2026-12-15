export type TxV1CodeTokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'tag'

export interface TxV1CodeToken {
  readonly kind: TxV1CodeTokenKind
  readonly text: string
}

const CODE_KEYWORDS = new Set([
  'async',
  'await',
  'boolean',
  'break',
  'case',
  'catch',
  'class',
  'const',
  'continue',
  'default',
  'else',
  'enum',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'if',
  'import',
  'in',
  'interface',
  'let',
  'new',
  'null',
  'number',
  'of',
  'readonly',
  'return',
  'string',
  'switch',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'var',
  'void',
  'while',
])

const HASH_COMMENT_LANGS = new Set(['bash', 'sh', 'shell', 'zsh', 'yaml', 'yml', 'python', 'py'])

export function tokenizeCodeLine(line: string, language = 'text'): readonly TxV1CodeToken[] {
  if (line.length === 0)
    return [{ kind: 'plain', text: '' }]

  const lang = language.toLowerCase()
  const tokens: TxV1CodeToken[] = []
  let i = 0

  const pushToken = (kind: TxV1CodeTokenKind, text: string) => {
    if (!text)
      return
    const prev = tokens[tokens.length - 1]
    if (prev && prev.kind === kind) {
      tokens[tokens.length - 1] = { kind, text: prev.text + text }
      return
    }
    tokens.push({ kind, text })
  }

  while (i < line.length) {
    const ch = line[i]!
    const rest = line.slice(i)

    // Line comments
    if (rest.startsWith('//') || (HASH_COMMENT_LANGS.has(lang) && ch === '#')) {
      pushToken('comment', rest)
      break
    }

    // Strings
    if (ch === '\'' || ch === '"' || ch === '`') {
      const quote = ch
      let end = i + 1
      while (end < line.length) {
        if (line[end] === '\\' && end + 1 < line.length) {
          end += 2
          continue
        }
        if (line[end] === quote) {
          end += 1
          break
        }
        end += 1
      }
      pushToken('string', line.slice(i, end))
      i = end
      continue
    }

    // HTML / Vue / JSX tags
    if (ch === '<') {
      const tagMatch = rest.match(/^<\/?[a-z][a-z0-9-]*/i)
      if (tagMatch) {
        pushToken('tag', tagMatch[0])
        i += tagMatch[0].length
        continue
      }
    }

    // Numbers
    if (ch >= '0' && ch <= '9') {
      const numMatch = rest.match(/^\d+(?:\.\d+)?/)
      if (numMatch) {
        pushToken('number', numMatch[0])
        i += numMatch[0].length
        continue
      }
    }

    // Identifiers / keywords
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$') {
      const wordMatch = rest.match(/^[a-z_$][\w$]*/i)
      if (wordMatch) {
        const word = wordMatch[0]
        pushToken(CODE_KEYWORDS.has(word) ? 'keyword' : 'plain', word)
        i += word.length
        continue
      }
    }

    pushToken('plain', ch)
    i += 1
  }

  return tokens
}

// ---------------------------------------------------------------------------
// XSS-safe Markdown AST Parser & URL Sanitizer
// ---------------------------------------------------------------------------

export type TxV1MarkdownInlineNode
  = | { readonly type: 'text', readonly value: string }
    | { readonly type: 'code', readonly value: string }
    | { readonly type: 'strong', readonly value: string }
    | { readonly type: 'em', readonly value: string }
    | { readonly type: 'link', readonly label: string, readonly href: string | null, readonly rawHref: string }

export type TxV1MarkdownBlockNode
  = | { readonly type: 'heading', readonly level: 1 | 2 | 3 | 4 | 5 | 6, readonly children: readonly TxV1MarkdownInlineNode[] }
    | { readonly type: 'paragraph', readonly children: readonly TxV1MarkdownInlineNode[] }
    | { readonly type: 'list', readonly ordered: boolean, readonly items: readonly (readonly TxV1MarkdownInlineNode[])[] }
    | { readonly type: 'blockquote', readonly children: readonly TxV1MarkdownInlineNode[] }
    | { readonly type: 'code', readonly language: string, readonly code: string }
    | { readonly type: 'hr' }

function stripControlChars(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code > 31 && code !== 127)
      out += value[i]
  }
  return out
}

/**
 * Allows only safe link protocols (`https:`, `http:`, `mailto:`) or relative paths.
 * Neutralizes `javascript:`, `vbscript:`, `data:`, and control-character obfuscation.
 */
export function sanitizeMarkdownUrl(rawHref: string): string | null {
  const cleaned = stripControlChars(rawHref).trim()
  if (!cleaned)
    return null

  // Allow fragment, query, and relative paths (disallow protocol-relative `//`)
  if (
    cleaned.startsWith('#')
    || cleaned.startsWith('?')
    || cleaned.startsWith('./')
    || cleaned.startsWith('../')
    || (cleaned.startsWith('/') && !cleaned.startsWith('//'))
  ) {
    return cleaned
  }

  const normalized = cleaned.replace(/\s+/g, '').toLowerCase()
  const schemeMatch = normalized.match(/^([a-z][a-z0-9+.-]*):/)
  if (!schemeMatch) {
    // Plain relative segment without colon (e.g. "docs/button")
    if (cleaned.startsWith('//'))
      return null
    return cleaned
  }

  const scheme = schemeMatch[1]!
  if (scheme === 'https' || scheme === 'http' || scheme === 'mailto')
    return cleaned

  return null
}

export function parseInlineMarkdown(input: string): readonly TxV1MarkdownInlineNode[] {
  const nodes: TxV1MarkdownInlineNode[] = []
  let i = 0

  const pushText = (text: string) => {
    if (!text)
      return
    const prev = nodes[nodes.length - 1]
    if (prev && prev.type === 'text') {
      nodes[nodes.length - 1] = { type: 'text', value: prev.value + text }
      return
    }
    nodes.push({ type: 'text', value: text })
  }

  while (i < input.length) {
    const rest = input.slice(i)

    // Inline code: `...`
    if (rest.startsWith('`')) {
      const close = input.indexOf('`', i + 1)
      if (close > i + 1) {
        nodes.push({ type: 'code', value: input.slice(i + 1, close) })
        i = close + 1
        continue
      }
    }

    // Link: [label](href)
    if (rest.startsWith('[')) {
      const linkMatch = rest.match(/^\[([^\]]+)\]\(([^)]+)\)/)
      if (linkMatch) {
        const label = linkMatch[1]!
        const rawHref = linkMatch[2]!.trim()
        nodes.push({
          type: 'link',
          label,
          href: sanitizeMarkdownUrl(rawHref),
          rawHref,
        })
        i += linkMatch[0].length
        continue
      }
    }

    // Bold: **...**
    if (rest.startsWith('**')) {
      const close = input.indexOf('**', i + 2)
      if (close > i + 2) {
        nodes.push({ type: 'strong', value: input.slice(i + 2, close) })
        i = close + 2
        continue
      }
    }

    // Italic: *...*
    if (rest.startsWith('*') && !rest.startsWith('**')) {
      const close = input.indexOf('*', i + 1)
      if (close > i + 1) {
        nodes.push({ type: 'em', value: input.slice(i + 1, close) })
        i = close + 1
        continue
      }
    }

    pushText(input[i]!)
    i += 1
  }

  return nodes
}

export function parseSafeMarkdown(source: string): readonly TxV1MarkdownBlockNode[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n')
  const blocks: TxV1MarkdownBlockNode[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    // Fenced code block
    const fenceMatch = trimmed.match(/^```([\w-]*)/)
    if (fenceMatch) {
      const language = fenceMatch[1] || 'text'
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!)
        i += 1
      }
      if (i < lines.length)
        i += 1
      blocks.push({ type: 'code', language, code: codeLines.join('\n') })
      continue
    }

    // Horizontal rule
    if (/^(?:---|\*\*\*|___)$/.test(trimmed)) {
      blocks.push({ type: 'hr' })
      i += 1
      continue
    }

    // Heading (# .. ######)
    const headingMatch = trimmed.match(/^(#{1,6})\s+(\S.*)$/)
    if (headingMatch) {
      const level = headingMatch[1]!.length as 1 | 2 | 3 | 4 | 5 | 6
      blocks.push({
        type: 'heading',
        level,
        children: parseInlineMarkdown(headingMatch[2]!.trim()),
      })
      i += 1
      continue
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = []
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        quoteLines.push(lines[i]!.trim().replace(/^>\s?/, ''))
        i += 1
      }
      blocks.push({
        type: 'blockquote',
        children: parseInlineMarkdown(quoteLines.join(' ')),
      })
      continue
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: Array<readonly TxV1MarkdownInlineNode[]> = []
      while (i < lines.length && /^[-*+]\s+/.test(lines[i]!.trim())) {
        items.push(parseInlineMarkdown(lines[i]!.trim().replace(/^[-*+]\s+/, '')))
        i += 1
      }
      blocks.push({ type: 'list', ordered: false, items })
      continue
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: Array<readonly TxV1MarkdownInlineNode[]> = []
      while (i < lines.length && /^\d+\.\s+/.test(lines[i]!.trim())) {
        items.push(parseInlineMarkdown(lines[i]!.trim().replace(/^\d+\.\s+/, '')))
        i += 1
      }
      blocks.push({ type: 'list', ordered: true, items })
      continue
    }

    // Paragraph (consume contiguous plain lines)
    const paraLines: string[] = []
    while (i < lines.length) {
      const cur = lines[i]!.trim()
      if (
        !cur
        || cur.startsWith('```')
        || cur.startsWith('>')
        || /^(?:#{1,6}\s+|[-*+]\s+|\d+\.\s+|---|___|\*\*\*)/.test(cur)
      ) {
        break
      }
      paraLines.push(cur)
      i += 1
    }
    blocks.push({
      type: 'paragraph',
      children: parseInlineMarkdown(paraLines.join(' ')),
    })
  }

  return blocks
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function renderInlineHtml(nodes: readonly TxV1MarkdownInlineNode[]): string {
  return nodes
    .map((node) => {
      switch (node.type) {
        case 'text':
          return escapeHtml(node.value)
        case 'code':
          return `<code>${escapeHtml(node.value)}</code>`
        case 'strong':
          return `<strong>${escapeHtml(node.value)}</strong>`
        case 'em':
          return `<em>${escapeHtml(node.value)}</em>`
        case 'link':
          if (!node.href)
            return `<span data-sanitized-href="true">${escapeHtml(node.label)}</span>`
          return `<a href="${escapeHtml(node.href)}" rel="noopener noreferrer">${escapeHtml(node.label)}</a>`
        default:
          return ''
      }
    })
    .join('')
}

export function renderSafeMarkdownHtml(source: string): string {
  const blocks = parseSafeMarkdown(source)
  return blocks
    .map((block) => {
      switch (block.type) {
        case 'heading':
          return `<h${block.level}>${renderInlineHtml(block.children)}</h${block.level}>`
        case 'paragraph':
          return `<p>${renderInlineHtml(block.children)}</p>`
        case 'blockquote':
          return `<blockquote>${renderInlineHtml(block.children)}</blockquote>`
        case 'hr':
          return '<hr>'
        case 'code':
          return `<pre data-language="${escapeHtml(block.language)}"><code>${escapeHtml(block.code)}</code></pre>`
        case 'list': {
          const tag = block.ordered ? 'ol' : 'ul'
          const items = block.items.map(item => `<li>${renderInlineHtml(item)}</li>`).join('')
          return `<${tag}>${items}</${tag}>`
        }
        default:
          return ''
      }
    })
    .join('\n')
}
