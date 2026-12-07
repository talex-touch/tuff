export interface SnippetFrontmatter {
  title: string
  keyword?: string
  tags: string[]
  pinned: boolean
}

export interface ParsedMarkdownSnippet extends SnippetFrontmatter {
  content: string
  hasFrontmatter: boolean
}

const MAX_TITLE_LENGTH = 160
const MAX_KEYWORD_LENGTH = 48
const MAX_TAGS = 24
const MAX_TAG_LENGTH = 48

function normalizeLineEndings(value: string): string {
  return value.replace(/\r\n?/g, '\n')
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return trimmed
      .slice(1, -1)
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\r')
      .replace(/\\t/g, '\t')
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, '\\')
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'")
  }
  return trimmed
}

function quoteYamlScalar(value: string): string {
  const safe = value.replace(/[\0\r\n]/g, ' ').trim()
  const needsQuotes =
    safe.length === 0 ||
    /^[-?:,[\]{}#&*!|>'"%@`]/.test(safe) ||
    /[:#]/.test(safe) ||
    /^(?:true|false|yes|no|null|~)$/i.test(safe) ||
    /^\d+(?:\.\d+)?$/.test(safe)
  if (!needsQuotes) {
    return safe
  }
  const escaped = safe.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  return `"${escaped}"`
}

function parseInlineYamlList(raw: string): string[] {
  const inner = raw.slice(1, -1).trim()
  if (!inner) return []

  const items: string[] = []
  let current = ''
  let quote: '"' | "'" | null = null
  let escaped = false

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i]!
    if (quote) {
      current += ch
      if (escaped) {
        escaped = false
      } else if (quote === '"' && ch === '\\') {
        escaped = true
      } else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      current += ch
      continue
    }
    if (ch === ',') {
      const value = unquoteYamlScalar(current).trim()
      if (value) items.push(value)
      current = ''
      continue
    }
    current += ch
  }

  const tail = unquoteYamlScalar(current).trim()
  if (tail) items.push(tail)
  return items
}

export function normalizeTags(tags: readonly string[] | undefined): string[] {
  if (!Array.isArray(tags)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const tag of tags) {
    if (typeof tag !== 'string') continue
    const clean = tag
      .replace(/[\0\r\n]/g, ' ')
      .trim()
      .slice(0, MAX_TAG_LENGTH)
    if (!clean) continue
    const key = clean.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(clean)
    if (out.length >= MAX_TAGS) break
  }
  return out
}

export function normalizeKeyword(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const clean = value
    .replace(/[\0\r\n]/g, '')
    .trim()
    .slice(0, MAX_KEYWORD_LENGTH)
  return clean.length > 0 ? clean : undefined
}

function deriveTitleFromBody(body: string, fallbackTitle: string): string {
  for (const line of body.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const headingMatch = /^#{1,6}\s+(.+?)\s*#*$/.exec(trimmed)
    if (headingMatch?.[1]) {
      return headingMatch[1].trim().slice(0, MAX_TITLE_LENGTH)
    }
    break
  }
  const fallback = fallbackTitle.replace(/[\0\r\n]/g, ' ').trim()
  return (fallback || 'Untitled Snippet').slice(0, MAX_TITLE_LENGTH)
}

/**
 * Parses a plain Markdown snippet file with optional YAML frontmatter (`title`, `keyword`, `tags`, `pinned`).
 * Never uses `eval` or unsafe regexes; malformed frontmatter degrades cleanly to plain Markdown.
 */
export function parseMarkdownSnippet(raw: string, fallbackTitle: string): ParsedMarkdownSnippet {
  const normalized = normalizeLineEndings(raw)
  const lines = normalized.split('\n')

  if (lines[0]?.trim() !== '---') {
    const content = normalized.replace(/^\n+/, '')
    return {
      title: deriveTitleFromBody(content, fallbackTitle),
      tags: [],
      pinned: false,
      content,
      hasFrontmatter: false
    }
  }

  let closingIndex = -1
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim()
    if (trimmed === '---' || trimmed === '...') {
      closingIndex = i
      break
    }
  }

  if (closingIndex < 0) {
    const content = normalized.replace(/^\n+/, '')
    return {
      title: deriveTitleFromBody(content, fallbackTitle),
      tags: [],
      pinned: false,
      content,
      hasFrontmatter: false
    }
  }

  const frontmatterLines = lines.slice(1, closingIndex)
  const body = lines
    .slice(closingIndex + 1)
    .join('\n')
    .replace(/^\n/, '')
    .replace(/\n$/, '')

  let title = ''
  let keyword: string | undefined
  let pinned = false
  const rawTags: string[] = []
  let inTagsBlock = false

  for (const line of frontmatterLines) {
    const trimmedLine = line.trim()
    if (inTagsBlock) {
      if (trimmedLine.startsWith('-')) {
        const value = unquoteYamlScalar(trimmedLine.slice(1)).trim()
        if (value) rawTags.push(value)
        continue
      }
      if (trimmedLine === '') {
        continue
      }
      inTagsBlock = false
    }

    const colonIdx = line.indexOf(':')
    if (colonIdx <= 0) continue
    const rawKey = line.slice(0, colonIdx).trim()
    if (!/^[\w-]+$/.test(rawKey)) continue

    const key = rawKey.toLowerCase()
    const rawValue = line.slice(colonIdx + 1).trim()

    if (key === 'title') {
      title = unquoteYamlScalar(rawValue)
        .replace(/[\0\r\n]/g, ' ')
        .trim()
        .slice(0, MAX_TITLE_LENGTH)
    } else if (key === 'keyword') {
      keyword = normalizeKeyword(unquoteYamlScalar(rawValue))
    } else if (key === 'pinned') {
      const lowered = unquoteYamlScalar(rawValue).toLowerCase()
      pinned = lowered === 'true' || lowered === 'yes' || lowered === '1'
    } else if (key === 'tags') {
      if (rawValue === '') {
        inTagsBlock = true
      } else if (rawValue.startsWith('[') && rawValue.endsWith(']')) {
        rawTags.push(...parseInlineYamlList(rawValue))
      } else {
        const single = unquoteYamlScalar(rawValue).trim()
        if (single) {
          rawTags.push(
            ...single
              .split(',')
              .map((item) => item.trim())
              .filter(Boolean)
          )
        }
      }
    }
  }

  return {
    title: title || deriveTitleFromBody(body, fallbackTitle),
    ...(keyword ? { keyword } : {}),
    tags: normalizeTags(rawTags),
    pinned,
    content: body,
    hasFrontmatter: true
  }
}

/**
 * Serializes a snippet into a human-readable plain Markdown file with clean YAML frontmatter.
 */
export function serializeMarkdownSnippet(input: {
  title: string
  keyword?: string
  tags?: readonly string[]
  pinned?: boolean
  content: string
}): string {
  const title =
    input.title
      .replace(/[\0\r\n]/g, ' ')
      .trim()
      .slice(0, MAX_TITLE_LENGTH) || 'Untitled Snippet'
  const keyword = normalizeKeyword(input.keyword)
  const tags = normalizeTags(input.tags)
  const pinned = input.pinned === true
  const content = normalizeLineEndings(input.content)

  const headerLines: string[] = ['---', `title: ${quoteYamlScalar(title)}`]
  if (keyword) {
    headerLines.push(`keyword: ${quoteYamlScalar(keyword)}`)
  }
  if (tags.length > 0) {
    headerLines.push(`tags: [${tags.map(quoteYamlScalar).join(', ')}]`)
  }
  if (pinned) {
    headerLines.push('pinned: true')
  }
  headerLines.push('---')

  const body = content.endsWith('\n') ? content : `${content}\n`
  return `${headerLines.join('\n')}\n${body}`
}
