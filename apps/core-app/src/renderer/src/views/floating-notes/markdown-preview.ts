export type MarkdownInlineToken =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'strong'; readonly text: string }
  | { readonly kind: 'em'; readonly text: string }
  | { readonly kind: 'code'; readonly text: string }
  | { readonly kind: 'link'; readonly text: string; readonly href: string }

export type MarkdownBlockToken =
  | {
      readonly kind: 'heading'
      readonly level: 1 | 2 | 3
      readonly inlines: readonly MarkdownInlineToken[]
    }
  | { readonly kind: 'paragraph'; readonly inlines: readonly MarkdownInlineToken[] }
  | {
      readonly kind: 'list-item'
      readonly ordered: boolean
      readonly inlines: readonly MarkdownInlineToken[]
    }
  | { readonly kind: 'blockquote'; readonly inlines: readonly MarkdownInlineToken[] }
  | { readonly kind: 'code-block'; readonly language: string; readonly code: string }
  | { readonly kind: 'hr' }

const INLINE_PATTERN_RE = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[([^\]\n]+)\]\(([^)\s]+)\))/g

function isSafeExternalHref(href: string): boolean {
  try {
    const parsed = new URL(href)
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password
    )
  } catch {
    return false
  }
}

export function parseSafeInlineTokens(line: string): MarkdownInlineToken[] {
  const tokens: MarkdownInlineToken[] = []
  let cursor = 0
  INLINE_PATTERN_RE.lastIndex = 0

  for (const match of line.matchAll(INLINE_PATTERN_RE)) {
    const start = match.index ?? 0
    if (start > cursor) {
      tokens.push({ kind: 'text', text: line.slice(cursor, start) })
    }

    const full = match[0]
    if (full.startsWith('`') && full.endsWith('`')) {
      tokens.push({ kind: 'code', text: full.slice(1, -1) })
    } else if (full.startsWith('**') && full.endsWith('**')) {
      tokens.push({ kind: 'strong', text: full.slice(2, -2) })
    } else if (full.startsWith('*') && full.endsWith('*')) {
      tokens.push({ kind: 'em', text: full.slice(1, -1) })
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const label = match[2]
      const href = match[3]
      if (isSafeExternalHref(href)) {
        tokens.push({ kind: 'link', text: label, href })
      } else {
        // Reject javascript:, data:, file:, embedded credentials, etc. — render safely as plain text.
        tokens.push({ kind: 'text', text: label })
      }
    }

    cursor = start + full.length
  }

  if (cursor < line.length) {
    tokens.push({ kind: 'text', text: line.slice(cursor) })
  }
  return tokens.length > 0 ? tokens : [{ kind: 'text', text: '' }]
}

/**
 * Parses plain Markdown into a structured AST rendered purely via Vue templates (zero `v-html`).
 */
export function parseSafeMarkdownBlocks(source: string): MarkdownBlockToken[] {
  const lines = String(source ?? '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
  const blocks: MarkdownBlockToken[] = []

  let inFence = false
  let fenceLang = ''
  let fenceLines: string[] = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    if (trimmed.startsWith('```')) {
      if (inFence) {
        blocks.push({
          kind: 'code-block',
          language: fenceLang,
          code: fenceLines.join('\n')
        })
        inFence = false
        fenceLang = ''
        fenceLines = []
      } else {
        inFence = true
        fenceLang = trimmed.slice(3).trim().slice(0, 32)
        fenceLines = []
      }
      continue
    }

    if (inFence) {
      fenceLines.push(rawLine)
      continue
    }

    if (!trimmed) continue

    if (/^(?:---+|\*\*\*+|___+)$/.test(trimmed)) {
      blocks.push({ kind: 'hr' })
      continue
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (headingMatch?.[1] && headingMatch[2]) {
      const level = Math.min(3, headingMatch[1].length) as 1 | 2 | 3
      blocks.push({
        kind: 'heading',
        level,
        inlines: parseSafeInlineTokens(headingMatch[2])
      })
      continue
    }

    const quoteMatch = /^>\s?(.*)$/.exec(trimmed)
    if (quoteMatch) {
      blocks.push({
        kind: 'blockquote',
        inlines: parseSafeInlineTokens(quoteMatch[1] ?? '')
      })
      continue
    }

    const unorderedMatch = /^[-*+]\s+(.+)$/.exec(trimmed)
    if (unorderedMatch?.[1]) {
      blocks.push({
        kind: 'list-item',
        ordered: false,
        inlines: parseSafeInlineTokens(unorderedMatch[1])
      })
      continue
    }

    const orderedMatch = /^\d+\.\s+(.+)$/.exec(trimmed)
    if (orderedMatch?.[1]) {
      blocks.push({
        kind: 'list-item',
        ordered: true,
        inlines: parseSafeInlineTokens(orderedMatch[1])
      })
      continue
    }

    blocks.push({
      kind: 'paragraph',
      inlines: parseSafeInlineTokens(rawLine)
    })
  }

  if (inFence) {
    blocks.push({
      kind: 'code-block',
      language: fenceLang,
      code: fenceLines.join('\n')
    })
  }

  return blocks
}
