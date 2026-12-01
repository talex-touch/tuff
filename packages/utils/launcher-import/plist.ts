export type PlistValue =
  | string
  | number
  | boolean
  | null
  | PlistValue[]
  | { [key: string]: PlistValue }

export type PlistParseResult =
  | { ok: true; value: PlistValue }
  | {
      ok: false
      reason: 'unsupported-binary-plist' | 'malformed-config'
      message: string
    }

const MAX_PLIST_DEPTH = 64
const MAX_PLIST_NODES = 50_000

function decodeXmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&'
      case 'lt':
        return '<'
      case 'gt':
        return '>'
      case 'quot':
        return '"'
      case 'apos':
        return '\''
      default: {
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          const code = Number.parseInt(entity.slice(2), 16)
          return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : ''
        }
        if (entity.startsWith('#')) {
          const code = Number.parseInt(entity.slice(1), 10)
          return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : ''
        }
        return ''
      }
    }
  })
}

export function isBinaryPlistBytes(bytes: Uint8Array | undefined): boolean {
  if (!bytes || bytes.length < 6) return false
  return (
    bytes[0] === 0x62 && // b
    bytes[1] === 0x70 && // p
    bytes[2] === 0x6c && // l
    bytes[3] === 0x69 && // i
    bytes[4] === 0x73 && // s
    bytes[5] === 0x74 // t
  )
}

export function isBinaryPlistText(text: string): boolean {
  return text.startsWith('bplist0') || text.startsWith('bplist1')
}

interface ContainerFrame {
  kind: 'plist' | 'dict' | 'array'
  value: PlistValue[] | Record<string, PlistValue>
  pendingKey: string | null
}

/**
 * Pure JavaScript iterative XML Property List parser (zero native/external dependencies).
 * Rejects binary plists explicitly with `unsupported-binary-plist` and guards against
 * malformed XML or deeply nested DoS payloads.
 */
export function parseXmlPlist(
  input: string,
  rawBytes?: Uint8Array,
): PlistParseResult {
  if (isBinaryPlistBytes(rawBytes) || isBinaryPlistText(input)) {
    return {
      ok: false,
      reason: 'unsupported-binary-plist',
      message: 'Binary property list (bplist) cannot be parsed without XML export',
    }
  }

  const trimmed = input.trim()
  if (!trimmed || !trimmed.includes('<plist')) {
    return {
      ok: false,
      reason: 'malformed-config',
      message: 'Input is not a valid XML plist document',
    }
  }

  const stack: ContainerFrame[] = []
  let rootValue: PlistValue | undefined
  let nodeCount = 0
  let pos = 0
  const len = trimmed.length

  const pushValue = (val: PlistValue): string | null => {
    nodeCount += 1
    if (nodeCount > MAX_PLIST_NODES) {
      return 'Plist exceeds maximum node count'
    }
    const top = stack[stack.length - 1]
    if (!top) {
      return 'Unexpected value outside <plist>'
    }
    if (top.kind === 'plist') {
      if (rootValue !== undefined) {
        return 'Multiple root values in <plist>'
      }
      rootValue = val
      return null
    }
    if (top.kind === 'array') {
      ;(top.value as PlistValue[]).push(val)
      return null
    }
    // dict
    if (top.pendingKey === null) {
      return 'Dictionary value encountered without preceding <key>'
    }
    ;(top.value as Record<string, PlistValue>)[top.pendingKey] = val
    top.pendingKey = null
    return null
  }

  while (pos < len) {
    const nextLt = trimmed.indexOf('<', pos)
    if (nextLt === -1) break
    pos = nextLt

    // Processing instruction <?xml ... ?>
    if (trimmed.startsWith('<?', pos)) {
      const end = trimmed.indexOf('?>', pos + 2)
      if (end === -1) {
        return { ok: false, reason: 'malformed-config', message: 'Unterminated XML processing instruction' }
      }
      pos = end + 2
      continue
    }

    // Comment <!-- ... -->
    if (trimmed.startsWith('<!--', pos)) {
      const end = trimmed.indexOf('-->', pos + 4)
      if (end === -1) {
        return { ok: false, reason: 'malformed-config', message: 'Unterminated XML comment' }
      }
      pos = end + 3
      continue
    }

    // DOCTYPE <!DOCTYPE ...>
    if (trimmed.startsWith('<!DOCTYPE', pos) || trimmed.startsWith('<!doctype', pos)) {
      const end = trimmed.indexOf('>', pos + 9)
      if (end === -1) {
        return { ok: false, reason: 'malformed-config', message: 'Unterminated XML DOCTYPE' }
      }
      pos = end + 1
      continue
    }

    const closeGt = trimmed.indexOf('>', pos + 1)
    if (closeGt === -1) {
      return { ok: false, reason: 'malformed-config', message: 'Unterminated XML tag' }
    }

    const rawTag = trimmed.slice(pos + 1, closeGt).trim()
    pos = closeGt + 1

    if (!rawTag) {
      return { ok: false, reason: 'malformed-config', message: 'Empty XML tag' }
    }

    const isClosing = rawTag.startsWith('/')
    const isSelfClosing = !isClosing && rawTag.endsWith('/')
    const tagBody = isClosing
      ? rawTag.slice(1).trim()
      : isSelfClosing
        ? rawTag.slice(0, -1).trim()
        : rawTag
    const tagName = (tagBody.split(/\s+/)[0] || '').toLowerCase()

    if (isClosing) {
      const top = stack.pop()
      if (!top || top.kind !== tagName) {
        return {
          ok: false,
          reason: 'malformed-config',
          message: `Mismatched closing tag </${tagName}>`,
        }
      }
      if (top.kind === 'dict' && top.pendingKey !== null) {
        return {
          ok: false,
          reason: 'malformed-config',
          message: `Dangling <key> without value before </dict>`,
        }
      }
      continue
    }

    if (tagName === 'plist') {
      if (isSelfClosing) {
        rootValue = null
        continue
      }
      if (stack.length > 0) {
        return { ok: false, reason: 'malformed-config', message: 'Nested <plist> is not allowed' }
      }
      stack.push({ kind: 'plist', value: [], pendingKey: null })
      continue
    }

    if (tagName === 'dict') {
      const obj: Record<string, PlistValue> = {}
      const err = pushValue(obj)
      if (err) return { ok: false, reason: 'malformed-config', message: err }
      if (!isSelfClosing) {
        if (stack.length >= MAX_PLIST_DEPTH) {
          return { ok: false, reason: 'malformed-config', message: 'Plist nesting exceeds maximum depth' }
        }
        stack.push({ kind: 'dict', value: obj, pendingKey: null })
      }
      continue
    }

    if (tagName === 'array') {
      const arr: PlistValue[] = []
      const err = pushValue(arr)
      if (err) return { ok: false, reason: 'malformed-config', message: err }
      if (!isSelfClosing) {
        if (stack.length >= MAX_PLIST_DEPTH) {
          return { ok: false, reason: 'malformed-config', message: 'Plist nesting exceeds maximum depth' }
        }
        stack.push({ kind: 'array', value: arr, pendingKey: null })
      }
      continue
    }

    if (tagName === 'true') {
      const err = pushValue(true)
      if (err) return { ok: false, reason: 'malformed-config', message: err }
      if (!isSelfClosing) {
        const endTag = trimmed.indexOf('</true>', pos)
        if (endTag === -1) {
          return { ok: false, reason: 'malformed-config', message: 'Unterminated <true> tag' }
        }
        pos = endTag + '</true>'.length
      }
      continue
    }

    if (tagName === 'false') {
      const err = pushValue(false)
      if (err) return { ok: false, reason: 'malformed-config', message: err }
      if (!isSelfClosing) {
        const endTag = trimmed.indexOf('</false>', pos)
        if (endTag === -1) {
          return { ok: false, reason: 'malformed-config', message: 'Unterminated <false> tag' }
        }
        pos = endTag + '</false>'.length
      }
      continue
    }

    if (
      tagName === 'key' ||
      tagName === 'string' ||
      tagName === 'integer' ||
      tagName === 'real' ||
      tagName === 'date' ||
      tagName === 'data'
    ) {
      let textContent = ''
      if (!isSelfClosing) {
        const closeToken = `</${tagName}>`
        if (trimmed.startsWith('<![CDATA[', pos)) {
          const cdataEnd = trimmed.indexOf(']]>', pos + 9)
          if (cdataEnd === -1) {
            return { ok: false, reason: 'malformed-config', message: 'Unterminated CDATA section' }
          }
          textContent = trimmed.slice(pos + 9, cdataEnd)
          const closeIdx = trimmed.indexOf(closeToken, cdataEnd + 3)
          if (closeIdx === -1) {
            return { ok: false, reason: 'malformed-config', message: `Unterminated <${tagName}>` }
          }
          pos = closeIdx + closeToken.length
        }
        else {
          const closeIdx = trimmed.indexOf(closeToken, pos)
          if (closeIdx === -1) {
            return { ok: false, reason: 'malformed-config', message: `Unterminated <${tagName}>` }
          }
          textContent = decodeXmlEntities(trimmed.slice(pos, closeIdx))
          pos = closeIdx + closeToken.length
        }
      }

      if (tagName === 'key') {
        const top = stack[stack.length - 1]
        if (!top || top.kind !== 'dict') {
          return { ok: false, reason: 'malformed-config', message: '<key> is only valid inside <dict>' }
        }
        top.pendingKey = textContent
        continue
      }

      let parsedVal: PlistValue
      if (tagName === 'integer') {
        const num = Number.parseInt(textContent.trim(), 10)
        parsedVal = Number.isFinite(num) ? num : 0
      }
      else if (tagName === 'real') {
        const num = Number.parseFloat(textContent.trim())
        parsedVal = Number.isFinite(num) ? num : 0
      }
      else if (tagName === 'data') {
        parsedVal = textContent.replace(/\s+/g, '')
      }
      else {
        parsedVal = textContent
      }

      const err = pushValue(parsedVal)
      if (err) return { ok: false, reason: 'malformed-config', message: err }
      continue
    }

    return {
      ok: false,
      reason: 'malformed-config',
      message: `Unsupported plist XML tag <${tagName}>`,
    }
  }

  if (stack.length > 0) {
    return {
      ok: false,
      reason: 'malformed-config',
      message: `Unclosed <${stack[stack.length - 1]!.kind}> tag`,
    }
  }

  if (rootValue === undefined) {
    return {
      ok: false,
      reason: 'malformed-config',
      message: 'XML plist contains no root value',
    }
  }

  return { ok: true, value: rootValue }
}
