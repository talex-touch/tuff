export const PLUGIN_SVG_MAX_BYTES = 16 * 1024

export const ALLOWED_SVG_ELEMENTS = new Set<string>([
  'svg',
  'path',
  'circle',
  'rect',
  'line',
  'polyline',
  'polygon',
  'ellipse',
  'g',
  'defs',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'title',
])

export const ALLOWED_SVG_ATTRIBUTES = new Set<string>([
  'viewBox',
  'width',
  'height',
  'd',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'points',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'fill-rule',
  'clip-rule',
  'clip-path',
  'transform',
  'offset',
  'stop-color',
  'stop-opacity',
  'id',
  'gradientUnits',
  'xmlns',
])

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const SVG_MAX_DEPTH = 32
const SVG_MAX_ELEMENTS = 512
const SVG_MAX_TITLE_CHARS = 256

const SAFE_SVG_ID_RE = /^[a-z_][\w-]{0,63}$/i
const LOCAL_URL_REF_RE = /^url\(#[a-z_][\w-]{0,63}\)$/i
const SAFE_COLOR_KEYWORD_RE = /^[a-z]{3,20}$/i
const SVG_NUMBER_TOKEN = '[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:e[-+]?\\d+)?'
const SVG_LENGTH_RE = new RegExp(`^\\s*${SVG_NUMBER_TOKEN}(?:%|px|em|rem)?\\s*$`, 'i')
const SVG_VIEWBOX_RE = new RegExp(`^\\s*${SVG_NUMBER_TOKEN}(?:[\\s,]+${SVG_NUMBER_TOKEN}){3}\\s*$`, 'i')
const SVG_POINTS_RE = new RegExp(`^\\s*${SVG_NUMBER_TOKEN}(?:[\\s,]+${SVG_NUMBER_TOKEN})+\\s*$`, 'i')
const SVG_PATH_D_RE = /^[mzlhvcsqta0-9e.,+\-\s]+$/i
const SVG_TRANSFORM_FN = `(?:translate|scale|rotate|skewX|skewY|matrix)\\(\\s*${SVG_NUMBER_TOKEN}(?:[\\s,]+${SVG_NUMBER_TOKEN})*\\s*\\)`
const SVG_TRANSFORM_RE = new RegExp(`^\\s*${SVG_TRANSFORM_FN}(?:\\s*${SVG_TRANSFORM_FN})*\\s*$`, 'i')
const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data|file|https?)\s*:|\/\/|@import|expression\s*\(/i

const ALLOWED_STROKE_LINECAPS = new Set(['butt', 'round', 'square'])
const ALLOWED_STROKE_LINEJOINS = new Set(['miter', 'round', 'bevel', 'arcs', 'miter-clip'])
const ALLOWED_FILL_RULES = new Set(['nonzero', 'evenodd'])
const ALLOWED_GRADIENT_UNITS = new Set(['userSpaceOnUse', 'objectBoundingBox'])
const SVG_LENGTH_ATTRS = new Set([
  'width',
  'height',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'stroke-width',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'stop-opacity',
  'offset',
])

export type SanitizePluginSvgResult
  = | { ok: true, svg: string, dataUri: string }
    | { ok: false, reason: string }

export type SwatchColorValidationResult
  = | { ok: true, color: string }
    | { ok: false, reason: string }

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

function stripAsciiControlsAndSpaces(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code > 0x20 && code !== 0x7F)
      out += value[i]
  }
  return out
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const NUM_RE = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)$/
const PCT_RE = /^[-+]?(?:\d+(?:\.\d*)?|\.\d+)%$/
const ANGLE_RE = /^([-+]?(?:\d+(?:\.\d*)?|\.\d+))(?:deg|rad|grad|turn)?$/i

function parseBoundedNumber(token: string, min: number, max: number): boolean {
  if (!NUM_RE.test(token))
    return false
  const value = Number(token)
  return Number.isFinite(value) && value >= min && value <= max
}

function parseBoundedPercent(token: string, min = 0, max = 100): boolean {
  if (!PCT_RE.test(token))
    return false
  const value = Number(token.slice(0, -1))
  return Number.isFinite(value) && value >= min && value <= max
}

function parseAlpha(token: string): boolean {
  return parseBoundedNumber(token, 0, 1) || parseBoundedPercent(token, 0, 100)
}

function parseHue(token: string): boolean {
  const match = ANGLE_RE.exec(token)
  if (!match)
    return false
  return Number.isFinite(Number(match[1]))
}

function parseRgbChannel(token: string): boolean {
  return parseBoundedNumber(token, 0, 255) || parseBoundedPercent(token, 0, 100)
}

function splitModernSlash(body: string): { channels: string[], alpha?: string } | null {
  const slashParts = body.split('/')
  if (slashParts.length > 2)
    return null
  const left = slashParts[0]!.trim()
  if (!left)
    return null
  const channels = left.split(/\s+/)
  if (slashParts.length === 1)
    return { channels }
  const alpha = slashParts[1]!.trim()
  if (!alpha || /\s/.test(alpha))
    return null
  return { channels, alpha }
}

/**
 * Strictly validates CSS color swatch strings with zero CSS-injection surface.
 */
export function validateSwatchColor(raw: unknown): SwatchColorValidationResult {
  if (typeof raw !== 'string')
    return { ok: false, reason: 'color-not-string' }
  const color = raw.trim()
  if (!color || color.length > 128)
    return { ok: false, reason: 'color-empty-or-too-long' }
  if (hasControlChar(color) || /[;{}'"\\]/.test(color) || color.includes('/*'))
    return { ok: false, reason: 'color-disallowed-characters' }

  if (HEX_COLOR_RE.test(color))
    return { ok: true, color }

  const fnMatch = /^(rgba?|hsla?|oklch)\(([^()]+)\)$/i.exec(color)
  if (!fnMatch)
    return { ok: false, reason: 'color-unsupported-format' }

  const fn = fnMatch[1]!.toLowerCase()
  const body = fnMatch[2]!.trim()
  if (!body)
    return { ok: false, reason: 'color-empty-arguments' }

  if (fn === 'rgb' || fn === 'rgba') {
    if (body.includes(',')) {
      if (body.includes('/'))
        return { ok: false, reason: 'color-mixed-delimiters' }
      const parts = body.split(',').map(part => part.trim())
      if (parts.length !== 3 && parts.length !== 4)
        return { ok: false, reason: 'color-invalid-rgb-arity' }
      if (!parseRgbChannel(parts[0]!) || !parseRgbChannel(parts[1]!) || !parseRgbChannel(parts[2]!))
        return { ok: false, reason: 'color-invalid-rgb-channel' }
      if (parts.length === 4 && !parseAlpha(parts[3]!))
        return { ok: false, reason: 'color-invalid-alpha' }
      return { ok: true, color }
    }

    const modern = splitModernSlash(body)
    if (!modern || modern.channels.length !== 3)
      return { ok: false, reason: 'color-invalid-rgb-syntax' }
    if (!modern.channels.every(parseRgbChannel))
      return { ok: false, reason: 'color-invalid-rgb-channel' }
    if (modern.alpha !== undefined && !parseAlpha(modern.alpha))
      return { ok: false, reason: 'color-invalid-alpha' }
    return { ok: true, color }
  }

  if (fn === 'hsl' || fn === 'hsla') {
    if (body.includes(',')) {
      if (body.includes('/'))
        return { ok: false, reason: 'color-mixed-delimiters' }
      const parts = body.split(',').map(part => part.trim())
      if (parts.length !== 3 && parts.length !== 4)
        return { ok: false, reason: 'color-invalid-hsl-arity' }
      if (!parseHue(parts[0]!) || !parseBoundedPercent(parts[1]!) || !parseBoundedPercent(parts[2]!))
        return { ok: false, reason: 'color-invalid-hsl-channel' }
      if (parts.length === 4 && !parseAlpha(parts[3]!))
        return { ok: false, reason: 'color-invalid-alpha' }
      return { ok: true, color }
    }

    const modern = splitModernSlash(body)
    if (!modern || modern.channels.length !== 3)
      return { ok: false, reason: 'color-invalid-hsl-syntax' }
    if (!parseHue(modern.channels[0]!) || !parseBoundedPercent(modern.channels[1]!) || !parseBoundedPercent(modern.channels[2]!))
      return { ok: false, reason: 'color-invalid-hsl-channel' }
    if (modern.alpha !== undefined && !parseAlpha(modern.alpha))
      return { ok: false, reason: 'color-invalid-alpha' }
    return { ok: true, color }
  }

  if (body.includes(','))
    return { ok: false, reason: 'color-invalid-oklch-syntax' }
  const modern = splitModernSlash(body)
  if (!modern || modern.channels.length !== 3)
    return { ok: false, reason: 'color-invalid-oklch-arity' }
  const [l, c, h] = modern.channels
  const lValid = parseBoundedNumber(l!, 0, 1) || parseBoundedPercent(l!, 0, 100)
  const cValid = parseBoundedNumber(c!, 0, 1) || parseBoundedPercent(c!, 0, 100)
  const hValid = parseHue(h!)
  if (!lValid || !cValid || !hValid)
    return { ok: false, reason: 'color-invalid-oklch-channel' }
  if (modern.alpha !== undefined && !parseAlpha(modern.alpha))
    return { ok: false, reason: 'color-invalid-alpha' }
  return { ok: true, color }
}

export function isValidSwatchColor(raw: unknown): raw is string {
  return validateSwatchColor(raw).ok
}

interface SvgNode {
  tag: string
  attrs: Array<{ name: string, value: string }>
  children: SvgNode[]
  text?: string
}

function decodeXmlEntities(raw: string): { ok: true, value: string } | { ok: false, reason: string } {
  let out = ''
  let cursor = 0
  while (cursor < raw.length) {
    const amp = raw.indexOf('&', cursor)
    if (amp === -1) {
      out += raw.slice(cursor)
      break
    }
    out += raw.slice(cursor, amp)
    const semi = raw.indexOf(';', amp + 1)
    if (semi === -1 || semi - amp > 12)
      return { ok: false, reason: 'malformed-xml-entity' }
    const entity = raw.slice(amp + 1, semi)
    if (entity === 'lt') {
      out += '<'
    }
    else if (entity === 'gt') {
      out += '>'
    }
    else if (entity === 'amp') {
      out += '&'
    }
    else if (entity === 'quot') {
      out += '"'
    }
    else if (entity === 'apos') {
      out += '\''
    }
    else if (/^#\d{1,7}$/.test(entity)) {
      const code = Number.parseInt(entity.slice(1), 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF))
        return { ok: false, reason: 'invalid-numeric-entity' }
      out += String.fromCodePoint(code)
    }
    else if (/^#x[0-9a-fA-F]{1,6}$/.test(entity)) {
      const code = Number.parseInt(entity.slice(2), 16)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF))
        return { ok: false, reason: 'invalid-hex-entity' }
      out += String.fromCodePoint(code)
    }
    else {
      return { ok: false, reason: `disallowed-xml-entity:${entity}` }
    }
    cursor = semi + 1
  }
  return { ok: true, value: out }
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function validateSvgPaintValue(value: string, allowLocalUrl: boolean): boolean {
  const trimmed = value.trim()
  if (!trimmed)
    return false
  if (trimmed === 'none' || trimmed === 'currentColor' || trimmed === 'transparent')
    return true
  if (allowLocalUrl && LOCAL_URL_REF_RE.test(trimmed))
    return true
  if (validateSwatchColor(trimmed).ok)
    return true
  if (SAFE_COLOR_KEYWORD_RE.test(trimmed))
    return true
  return false
}

function validateSvgAttribute(tag: string, name: string, decodedValue: string): string | null {
  if (name.toLowerCase().startsWith('on'))
    return `disallowed-event-handler:${name}`
  if (!ALLOWED_SVG_ATTRIBUTES.has(name))
    return `disallowed-attribute:${name}`
  if (decodedValue.includes('\u0000'))
    return `disallowed-null-byte:${name}`

  const trimmed = decodedValue.trim()

  if (name === 'xmlns') {
    if (tag !== 'svg' || trimmed !== SVG_NAMESPACE)
      return 'invalid-xmlns'
    return null
  }

  const compact = stripAsciiControlsAndSpaces(trimmed)
  if (DANGEROUS_SCHEME_RE.test(compact) || DANGEROUS_SCHEME_RE.test(trimmed))
    return `disallowed-url-or-script:${name}`

  if (name === 'fill' || name === 'stroke')
    return validateSvgPaintValue(trimmed, true) ? null : `invalid-paint-value:${name}`
  if (name === 'stop-color')
    return validateSvgPaintValue(trimmed, false) ? null : 'invalid-stop-color'
  if (name === 'clip-path')
    return trimmed === 'none' || LOCAL_URL_REF_RE.test(trimmed) ? null : 'invalid-clip-path'
  if (name === 'viewBox')
    return SVG_VIEWBOX_RE.test(trimmed) ? null : 'invalid-viewBox'
  if (name === 'd')
    return trimmed.length > 0 && SVG_PATH_D_RE.test(trimmed) ? null : 'invalid-path-d'
  if (name === 'points')
    return SVG_POINTS_RE.test(trimmed) ? null : 'invalid-points'
  if (name === 'transform')
    return SVG_TRANSFORM_RE.test(trimmed) ? null : 'invalid-transform'
  if (name === 'id')
    return SAFE_SVG_ID_RE.test(trimmed) ? null : 'invalid-id'
  if (name === 'stroke-linecap')
    return ALLOWED_STROKE_LINECAPS.has(trimmed) ? null : 'invalid-stroke-linecap'
  if (name === 'stroke-linejoin')
    return ALLOWED_STROKE_LINEJOINS.has(trimmed) ? null : 'invalid-stroke-linejoin'
  if (name === 'fill-rule' || name === 'clip-rule')
    return ALLOWED_FILL_RULES.has(trimmed) ? null : `invalid-${name}`
  if (name === 'gradientUnits')
    return ALLOWED_GRADIENT_UNITS.has(trimmed) ? null : 'invalid-gradientUnits'
  if (SVG_LENGTH_ATTRS.has(name))
    return SVG_LENGTH_RE.test(trimmed) ? null : `invalid-numeric-attribute:${name}`

  return `disallowed-attribute:${name}`
}

function serializeSvgNode(node: SvgNode, isRoot: boolean): string {
  let attrs = node.attrs
  if (isRoot && !attrs.some(attr => attr.name === 'xmlns'))
    attrs = [{ name: 'xmlns', value: SVG_NAMESPACE }, ...attrs]
  const attrStr = attrs
    .map(attr => ` ${attr.name}="${escapeXmlAttr(attr.value.trim())}"`)
    .join('')

  if (node.tag === 'title')
    return `<title${attrStr}>${escapeXmlText(node.text ?? '')}</title>`
  if (node.children.length === 0)
    return `<${node.tag}${attrStr}/>`
  const childrenStr = node.children.map(child => serializeSvgNode(child, false)).join('')
  return `<${node.tag}${attrStr}>${childrenStr}</${node.tag}>`
}

/**
 * Strictly parses, validates, and canonically re-serializes plugin-supplied SVG markup.
 */
export function sanitizePluginSvg(raw: unknown): SanitizePluginSvgResult {
  if (typeof raw !== 'string')
    return { ok: false, reason: 'svg-not-string' }
  if (raw.includes('\u0000'))
    return { ok: false, reason: 'svg-null-byte' }
  if (utf8ByteLength(raw) > PLUGIN_SVG_MAX_BYTES)
    return { ok: false, reason: 'svg-exceeds-max-bytes' }

  const input = raw.trim()
  if (!input)
    return { ok: false, reason: 'svg-empty' }

  let pos = 0
  const len = input.length

  const skipWsAndComments = (): string | null => {
    while (pos < len) {
      while (pos < len && /\s/.test(input[pos]!)) pos += 1
      if (input.startsWith('<!--', pos)) {
        const end = input.indexOf('-->', pos + 4)
        if (end === -1)
          return 'unclosed-xml-comment'
        pos = end + 3
        continue
      }
      break
    }
    return null
  }

  const preErr = skipWsAndComments()
  if (preErr)
    return { ok: false, reason: preErr }

  if (input.startsWith('<?', pos)) {
    const end = input.indexOf('?>', pos + 2)
    if (end === -1)
      return { ok: false, reason: 'unclosed-processing-instruction' }
    const piBody = input.slice(pos + 2, end)
    if (!/^xml(?:\s|$)/i.test(piBody) || DANGEROUS_SCHEME_RE.test(piBody))
      return { ok: false, reason: 'disallowed-processing-instruction' }
    pos = end + 2
  }

  const postPiErr = skipWsAndComments()
  if (postPiErr)
    return { ok: false, reason: postPiErr }

  if (input.startsWith('<!', pos))
    return { ok: false, reason: 'disallowed-xml-construct' }

  const stack: SvgNode[] = []
  let root: SvgNode | null = null
  let elementCount = 0

  const isNameChar = (ch: string): boolean => /^[\w:.-]$/.test(ch)
  const isNameStart = (ch: string): boolean => /^[a-z_:]$/i.test(ch)

  while (pos < len) {
    const wsErr = skipWsAndComments()
    if (wsErr)
      return { ok: false, reason: wsErr }
    if (pos >= len)
      break

    if (input[pos] !== '<')
      return { ok: false, reason: 'unexpected-text-content' }

    if (input.startsWith('<!', pos))
      return { ok: false, reason: 'disallowed-xml-construct' }
    if (input.startsWith('<?', pos))
      return { ok: false, reason: 'disallowed-processing-instruction' }

    if (input.startsWith('</', pos)) {
      pos += 2
      const nameStart = pos
      while (pos < len && isNameChar(input[pos]!)) pos += 1
      const closeTag = input.slice(nameStart, pos)
      while (pos < len && /\s/.test(input[pos]!)) pos += 1
      if (input[pos] !== '>')
        return { ok: false, reason: 'malformed-closing-tag' }
      pos += 1
      const current = stack.pop()
      if (!current || current.tag !== closeTag)
        return { ok: false, reason: `mismatched-closing-tag:${closeTag}` }
      continue
    }

    pos += 1
    if (pos >= len || !isNameStart(input[pos]!))
      return { ok: false, reason: 'malformed-opening-tag' }
    const tagStart = pos
    while (pos < len && isNameChar(input[pos]!)) pos += 1
    const tag = input.slice(tagStart, pos)

    if (!ALLOWED_SVG_ELEMENTS.has(tag))
      return { ok: false, reason: `disallowed-element:${tag}` }
    if (!root && tag !== 'svg')
      return { ok: false, reason: 'root-must-be-svg' }
    if (root && stack.length === 0)
      return { ok: false, reason: 'unexpected-trailing-element' }

    elementCount += 1
    if (elementCount > SVG_MAX_ELEMENTS)
      return { ok: false, reason: 'svg-too-many-elements' }
    if (stack.length >= SVG_MAX_DEPTH)
      return { ok: false, reason: 'svg-max-depth-exceeded' }

    const attrs: Array<{ name: string, value: string }> = []
    const seenAttrs = new Set<string>()
    let selfClosing = false
    let closedTag = false

    while (pos < len) {
      const hadWhitespace = pos < len && /\s/.test(input[pos]!)
      while (pos < len && /\s/.test(input[pos]!)) pos += 1

      if (input.startsWith('/>', pos)) {
        selfClosing = true
        closedTag = true
        pos += 2
        break
      }
      if (input[pos] === '>') {
        closedTag = true
        pos += 1
        break
      }
      if (attrs.length > 0 && !hadWhitespace)
        return { ok: false, reason: 'malformed-attribute-spacing' }
      if (pos >= len || !isNameStart(input[pos]!))
        return { ok: false, reason: 'malformed-attribute-name' }
      const attrStart = pos
      while (pos < len && isNameChar(input[pos]!)) pos += 1
      const attrName = input.slice(attrStart, pos)
      if (seenAttrs.has(attrName))
        return { ok: false, reason: `duplicate-attribute:${attrName}` }
      seenAttrs.add(attrName)

      while (pos < len && /\s/.test(input[pos]!)) pos += 1
      if (input[pos] !== '=')
        return { ok: false, reason: `malformed-attribute:${attrName}` }
      pos += 1
      while (pos < len && /\s/.test(input[pos]!)) pos += 1

      const quote = input[pos]
      if (quote !== '"' && quote !== '\'')
        return { ok: false, reason: `unquoted-attribute:${attrName}` }
      pos += 1
      const valStart = pos
      const valEnd = input.indexOf(quote, pos)
      if (valEnd === -1)
        return { ok: false, reason: `unclosed-attribute:${attrName}` }
      const rawVal = input.slice(valStart, valEnd)
      if (rawVal.includes('<'))
        return { ok: false, reason: `disallowed-angle-in-attribute:${attrName}` }
      pos = valEnd + 1

      const decoded = decodeXmlEntities(rawVal)
      if (!decoded.ok)
        return { ok: false, reason: decoded.reason }
      const attrErr = validateSvgAttribute(tag, attrName, decoded.value)
      if (attrErr)
        return { ok: false, reason: attrErr }
      attrs.push({ name: attrName, value: decoded.value })
    }

    if (!closedTag)
      return { ok: false, reason: 'unclosed-opening-tag' }

    const node: SvgNode = { tag, attrs, children: [] }
    if (!root)
      root = node
    else
      stack[stack.length - 1]!.children.push(node)

    if (tag === 'title' && !selfClosing) {
      const closeIndex = input.indexOf('</title>', pos)
      if (closeIndex === -1)
        return { ok: false, reason: 'unclosed-title-element' }
      const rawTitle = input.slice(pos, closeIndex)
      if (rawTitle.includes('<'))
        return { ok: false, reason: 'nested-markup-in-title' }
      const decodedTitle = decodeXmlEntities(rawTitle)
      if (!decodedTitle.ok)
        return { ok: false, reason: decodedTitle.reason }
      const cleanedTitle = decodedTitle.value.trim()
      if (cleanedTitle.length > SVG_MAX_TITLE_CHARS || hasControlChar(cleanedTitle))
        return { ok: false, reason: 'invalid-title-content' }
      node.text = cleanedTitle
      pos = closeIndex + '</title>'.length
      continue
    }

    if (!selfClosing)
      stack.push(node)
  }

  if (!root)
    return { ok: false, reason: 'svg-missing-root' }
  if (stack.length > 0)
    return { ok: false, reason: `unclosed-element:${stack[stack.length - 1]!.tag}` }

  const canonicalSvg = serializeSvgNode(root, true)
  if (utf8ByteLength(canonicalSvg) > PLUGIN_SVG_MAX_BYTES)
    return { ok: false, reason: 'svg-exceeds-max-bytes' }

  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(canonicalSvg)}`
  return { ok: true, svg: canonicalSvg, dataUri }
}
