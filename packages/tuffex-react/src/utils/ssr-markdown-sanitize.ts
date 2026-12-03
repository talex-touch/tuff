import type { MarkedExtension } from 'marked'

const DROP_CONTENT_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'svg',
  'math',
  'template',
  'noscript',
  'textarea',
  'title',
  'xmp',
  'noembed',
  'noframes',
])

const VOID_TAGS = new Set([
  'br',
  'hr',
  'img',
  'input',
  'wbr',
])

const ALLOWED_TAGS = new Set([
  'a',
  'abbr',
  'b',
  'blockquote',
  'br',
  'button',
  'caption',
  'code',
  'dd',
  'del',
  'details',
  'div',
  'dl',
  'dt',
  'em',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'hr',
  'i',
  'img',
  'input',
  'ins',
  'kbd',
  'li',
  'mark',
  'ol',
  'p',
  'pre',
  'q',
  's',
  'samp',
  'small',
  'span',
  'strong',
  'sub',
  'summary',
  'sup',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'u',
  'ul',
  'var',
  'wbr',
])

const GLOBAL_ALLOWED_ATTRS = new Set([
  'aria-hidden',
  'aria-label',
  'class',
  'data-tx-blocked-image',
  'data-tx-image-action',
  'data-tx-table-copy',
  'dir',
  'lang',
  'role',
  'title',
])

const TAG_ALLOWED_ATTRS: Readonly<Record<string, ReadonlySet<string>>> = {
  a: new Set(['href', 'rel', 'target']),
  button: new Set(['disabled', 'type']),
  details: new Set(['open']),
  img: new Set(['alt', 'decoding', 'height', 'loading', 'referrerpolicy', 'src', 'width']),
  input: new Set(['checked', 'disabled', 'type']),
  ol: new Set(['start', 'type']),
  td: new Set(['align', 'colspan', 'rowspan']),
  th: new Set(['align', 'colspan', 'rowspan', 'scope']),
}

const SAFE_URL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:'])

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  apos: '\'',
  colon: ':',
  gt: '>',
  lt: '<',
  newline: '\n',
  quot: '"',
  tab: '\t',
}

function decodeHtmlEntities(value: string): string {
  return value.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));?/gi, (match, dec, hex, named) => {
    if (dec) {
      const code = Number.parseInt(dec, 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : ''
    }
    if (hex) {
      const code = Number.parseInt(hex, 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : ''
    }
    if (named) {
      return NAMED_HTML_ENTITIES[String(named).toLowerCase()] ?? match
    }
    return match
  })
}

function escapeHtmlAttr(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
}

/**
 * Validates URLs for `href` and `src` attributes during SSR sanitization.
 * Decodes HTML entities and strips ASCII control characters / whitespace before
 * checking the URI scheme so obfuscated `javascript:` / `vbscript:` / `data:` URLs are rejected.
 */
export function isSafeSsrUrl(rawValue: string): boolean {
  const decoded = decodeHtmlEntities(rawValue)
  // Strip ASCII control characters (0x00-0x1F, 0x7F) and whitespace before inspecting scheme.
  // eslint-disable-next-line no-control-regex
  const normalized = decoded.replace(/[\u0000-\u0020\u007F]+/g, '')
  if (!normalized)
    return false
  if (normalized.startsWith('//'))
    return false

  const schemeMatch = /^([a-z][a-z0-9+.-]*:)/i.exec(normalized)
  if (!schemeMatch) {
    // No scheme prefix before path/fragment/query (e.g. `/docs`, `./img.png`, `#section`, `x`)
    return true
  }

  return SAFE_URL_SCHEMES.has(schemeMatch[1]!.toLowerCase())
}

interface ParsedAttr {
  name: string
  value: string
  hasValue: boolean
}

function parseAttributes(rawAttrs: string): ParsedAttr[] {
  const attrs: ParsedAttr[] = []
  let i = 0
  const len = rawAttrs.length

  while (i < len) {
    while (i < len && /[\s/]/.test(rawAttrs[i]!))
      i += 1
    if (i >= len)
      break

    const nameStart = i
    while (i < len && !/[\s=/>]/.test(rawAttrs[i]!))
      i += 1
    const name = rawAttrs.slice(nameStart, i).toLowerCase()
    if (!name) {
      i += 1
      continue
    }

    while (i < len && /\s/.test(rawAttrs[i]!))
      i += 1

    if (i < len && rawAttrs[i] === '=') {
      i += 1
      while (i < len && /\s/.test(rawAttrs[i]!))
        i += 1

      let value = ''
      if (i < len && (rawAttrs[i] === '"' || rawAttrs[i] === '\'')) {
        const quote = rawAttrs[i]!
        i += 1
        const valStart = i
        while (i < len && rawAttrs[i] !== quote)
          i += 1
        value = rawAttrs.slice(valStart, i)
        if (i < len && rawAttrs[i] === quote)
          i += 1
      }
      else {
        const valStart = i
        while (i < len && !/[\s>]/.test(rawAttrs[i]!))
          i += 1
        value = rawAttrs.slice(valStart, i)
      }
      attrs.push({ name, value, hasValue: true })
    }
    else {
      attrs.push({ name, value: '', hasValue: false })
    }
  }

  return attrs
}

function findTagEnd(html: string, start: number): number {
  let quote: '"' | '\'' | null = null
  for (let i = start; i < html.length; i += 1) {
    const ch = html[i]!
    if (quote) {
      if (ch === quote)
        quote = null
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      continue
    }
    if (ch === '>')
      return i
  }
  return -1
}

function serializeAllowedTag(tag: string, rawAttrs: string): string {
  const parsed = parseAttributes(rawAttrs)
  const tagAllowlist = TAG_ALLOWED_ATTRS[tag]

  if (tag === 'input') {
    const typeAttr = parsed.find(attr => attr.name === 'type')
    if (!typeAttr || typeAttr.value.trim().toLowerCase() !== 'checkbox')
      return ''
    const isChecked = parsed.some(attr => attr.name === 'checked')
    return isChecked
      ? '<input type="checkbox" disabled="" checked="">'
      : '<input type="checkbox" disabled="">'
  }

  const kept: string[] = []
  const seen = new Set<string>()
  let hasTargetBlank = false
  let hasRel = false

  for (const attr of parsed) {
    const { name } = attr
    if (seen.has(name))
      continue
    if (name.startsWith('on') || name === 'style' || name === 'srcdoc' || name === 'formaction')
      continue
    if (!GLOBAL_ALLOWED_ATTRS.has(name) && !tagAllowlist?.has(name))
      continue

    if (name === 'href' || name === 'src') {
      if (!isSafeSsrUrl(attr.value))
        continue
      seen.add(name)
      kept.push(`${name}="${escapeHtmlAttr(decodeHtmlEntities(attr.value))}"`)
      continue
    }

    if (tag === 'button' && name === 'type') {
      seen.add(name)
      kept.push('type="button"')
      continue
    }

    if (tag === 'a' && name === 'target') {
      const normalized = attr.value.trim().toLowerCase()
      if (normalized !== '_blank' && normalized !== '_self')
        continue
      if (normalized === '_blank')
        hasTargetBlank = true
      seen.add(name)
      kept.push(`target="${normalized}"`)
      continue
    }

    if (tag === 'a' && name === 'rel') {
      hasRel = true
    }

    seen.add(name)
    if (attr.hasValue) {
      kept.push(`${name}="${escapeHtmlAttr(decodeHtmlEntities(attr.value))}"`)
    }
    else {
      kept.push(`${name}=""`)
    }
  }

  if (tag === 'a' && hasTargetBlank && !hasRel) {
    kept.push('rel="noopener noreferrer"')
  }

  const attrPart = kept.length > 0 ? ` ${kept.join(' ')}` : ''
  return `<${tag}${attrPart}>`
}

/**
 * Marked extension that suppresses raw HTML tokens during SSR when sanitization
 * is active, preventing untrusted raw HTML blocks/tags from leaking when DOMPurify
 * is unavailable on the server while keeping standard Markdown rendering intact.
 */
export function ssrDropRawHtmlExtension(shouldDrop: () => boolean): MarkedExtension {
  return {
    renderer: {
      html() {
        return shouldDrop() ? '' : false
      },
    },
  }
}

/**
 * Strict allowlist HTML sanitizer for Node/SSR environments where DOMPurify has no `window`.
 * Strips executable/embedded elements and their inner contents, drops non-allowlisted tags and
 * all event/style/dangerous attributes, and validates URL schemes against an explicit allowlist.
 */
export function sanitizeHtmlForSsr(html: string): string {
  if (!html)
    return ''

  const out: string[] = []
  const dropStack: string[] = []
  let i = 0
  const len = html.length

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      if (dropStack.length === 0)
        out.push(html.slice(i))
      break
    }

    if (lt > i && dropStack.length === 0) {
      out.push(html.slice(i, lt))
    }

    // HTML comments
    if (html.startsWith('<!--', lt)) {
      const commentEnd = html.indexOf('-->', lt + 4)
      i = commentEnd === -1 ? len : commentEnd + 3
      continue
    }

    // Declarations / processing instructions (<!DOCTYPE ...>, <?xml ...?>)
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const declEnd = html.indexOf('>', lt + 2)
      i = declEnd === -1 ? len : declEnd + 1
      continue
    }

    // Closing tags
    if (html[lt + 1] === '/') {
      const tagEnd = html.indexOf('>', lt + 2)
      if (tagEnd === -1)
        break
      const rawClose = html.slice(lt + 2, tagEnd).trim()
      const closeMatch = /^([a-z][a-z0-9-]*)/i.exec(rawClose)
      if (closeMatch) {
        const tag = closeMatch[1]!.toLowerCase()
        if (dropStack.length > 0) {
          if (dropStack[dropStack.length - 1] === tag)
            dropStack.pop()
        }
        else if (ALLOWED_TAGS.has(tag) && !VOID_TAGS.has(tag)) {
          out.push(`</${tag}>`)
        }
      }
      i = tagEnd + 1
      continue
    }

    // Opening tag must begin with ASCII letter; otherwise treat `<` as literal text
    const nextChar = html[lt + 1]
    if (!nextChar || !/[a-z]/i.test(nextChar)) {
      if (dropStack.length === 0)
        out.push('&lt;')
      i = lt + 1
      continue
    }

    const tagEnd = findTagEnd(html, lt + 1)
    if (tagEnd === -1) {
      // Unclosed tag at EOF: drop rather than emitting raw angle bracket
      break
    }

    const inside = html.slice(lt + 1, tagEnd)
    const nameMatch = /^([a-z][a-z0-9-]*)/i.exec(inside)
    if (!nameMatch) {
      i = tagEnd + 1
      continue
    }

    const tag = nameMatch[1]!.toLowerCase()
    const rest = inside.slice(nameMatch[0].length)
    const selfClosing = /\/\s*$/.test(rest)
    const rawAttrs = selfClosing ? rest.replace(/\/\s*$/, '') : rest

    if (DROP_CONTENT_TAGS.has(tag)) {
      if (!selfClosing && !VOID_TAGS.has(tag))
        dropStack.push(tag)
      i = tagEnd + 1
      continue
    }

    if (dropStack.length === 0 && ALLOWED_TAGS.has(tag)) {
      const serialized = serializeAllowedTag(tag, rawAttrs)
      if (serialized)
        out.push(serialized)
    }

    i = tagEnd + 1
  }

  return out.join('')
}
