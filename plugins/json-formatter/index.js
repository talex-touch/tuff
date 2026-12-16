/**
 * Declarative-First Prelude for json-formatter.
 *
 * Renders formatting, JSON tree inspection, minification, key sorting, YAML/XML conversion,
 * object flattening, string escape/unescape, safe path querying, and structural JSON diff
 * natively inside CoreBox using Declarative `TuffView` IR (`render.detail.codeBlock`,
 * `actionBar`, `metadata`, `feature.setLayout`, `feature.showForm`, `feature.setEmptyState`).
 *
 * Zero `WebContentsView` spawns, zero `eval`/`new Function`, fail-closed permission gates.
 */

const PLUGIN_NAME = 'json-formatter'
const SOURCE_ID = 'plugin-features'
const FEATURE_ID = 'json-formatter-format'
const FORM_ID_INPUT = 'json-formatter-input'
const FORM_ID_DIFF = 'json-formatter-diff'
const MAX_CODE_BYTES = 48 * 1024
const MAX_PARSE_DEPTH = 64

const COMMAND_PREFIXES = [
  'json-formatter-format',
  'json格式化',
  '格式化',
  'format',
  'json',
]

const FORBIDDEN_KEYS = new Set([
  '__proto__',
  'prototype',
  'constructor',
  '__defineGetter__',
  '__defineSetter__',
  '__lookupGetter__',
  '__lookupSetter__',
])

const DANGEROUS_PATTERNS = [
  /\bfunction\s*\(/,
  /\b(eval|setTimeout|setInterval|Function)\s*\(/,
  /\bimport\s*\(/,
  /\brequire\s*\(/,
  /\bfetch\s*\(/,
  /\bXMLHttpRequest\b/,
  /\bwindow\./,
  /\bdocument\./,
  /\bglobalThis\./,
  /=>/,
]

const copyPayloadByKey = new Map()
let lastInputSourceText = ''

function getRuntime() {
  const g = /** @type {any} */ (globalThis)
  return {
    plugin: g.plugin,
    clipboard: g.clipboard,
    logger: g.logger,
  }
}

function classifyPermissionError(error) {
  const code = typeof error?.code === 'string' ? String(error.code).toUpperCase() : ''
  const message = error instanceof Error ? error.message.toLowerCase() : String(error ?? '').toLowerCase()

  if (
    code.includes('PERMISSION_DENIED')
    || message.includes('permission-denied')
    || message.includes('permission denied')
    || message.includes('not granted')
  ) {
    return 'permission-denied'
  }
  if (
    code.includes('PERMISSION_UNAVAILABLE')
    || code.includes('PERMISSION_SDK_UNAVAILABLE')
    || message.includes('permission-unavailable')
    || message.includes('permission-sdk-unavailable')
    || message.includes('capability-unavailable')
    || message.includes('service unavailable')
  ) {
    return 'permission-sdk-unavailable'
  }
  return 'failed'
}

function utf8Bytes(text) {
  const value = String(text ?? '')
  let bytes = 0
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x7F) {
      bytes += 1
    }
    else if (code <= 0x7FF) {
      bytes += 2
    }
    else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xDC00 && next <= 0xDFFF) {
        bytes += 4
        i += 1
      }
      else {
        bytes += 3
      }
    }
    else {
      bytes += 3
    }
  }
  return bytes
}

function formatByteSize(bytes) {
  if (bytes < 1024)
    return `${bytes} B`
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function stripControlChars(text, allowNewlines = false) {
  const value = String(text ?? '')
  return allowNewlines
    // eslint-disable-next-line no-control-regex
    ? value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    // eslint-disable-next-line no-control-regex
    : value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim()
}

function clipUtf8(text, maxBytes, suffix = '') {
  const value = String(text ?? '')
  if (utf8Bytes(value) <= maxBytes)
    return value
  const suffixBytes = utf8Bytes(suffix)
  const budget = Math.max(0, maxBytes - suffixBytes)
  let bytes = 0
  let end = 0
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    let charBytes = 3
    let step = 1
    if (code <= 0x7F) {
      charBytes = 1
    }
    else if (code <= 0x7FF) {
      charBytes = 2
    }
    else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xDC00 && next <= 0xDFFF) {
        charBytes = 4
        step = 2
      }
    }
    if (bytes + charBytes > budget)
      break
    bytes += charBytes
    end = i + step
    if (step === 2)
      i += 1
  }
  return `${value.slice(0, end)}${suffix}`
}

function clipCode(text) {
  const clean = stripControlChars(text, true)
  const totalBytes = utf8Bytes(clean)
  if (totalBytes <= MAX_CODE_BYTES)
    return clean
  return clipUtf8(clean, MAX_CODE_BYTES, `\n/* … truncated (${totalBytes} bytes) */`)
}

function stripCommandPrefix(rawText) {
  const trimmed = String(rawText ?? '').trim()
  if (!trimmed)
    return ''
  const lower = trimmed.toLowerCase()
  for (const prefix of COMMAND_PREFIXES) {
    if (lower === prefix)
      return ''
    if (lower.startsWith(`${prefix} `))
      return trimmed.slice(prefix.length).trim()
    if (lower.startsWith(`${prefix}:`))
      return trimmed.slice(prefix.length + 1).trim()
  }
  return trimmed
}

function resolveRawQuery(query) {
  if (typeof query === 'string')
    return stripCommandPrefix(query)
  const text = stripCommandPrefix(query?.text ?? '')
  if (text)
    return text
  if (Array.isArray(query?.inputs)) {
    for (const input of query.inputs) {
      if (input?.type === 'text' && typeof input.content === 'string' && input.content.trim()) {
        return input.content.trim()
      }
    }
  }
  return ''
}

// ==================== Safe Recursive-Descent JS/JSON5 Parser ====================

function isIdentStart(ch) {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_' || ch === '$'
}

function isIdentPart(ch) {
  return isIdentStart(ch) || (ch >= '0' && ch <= '9')
}

function isDigit(ch) {
  return ch >= '0' && ch <= '9'
}

function isHexDigit(ch) {
  return isDigit(ch) || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')
}

function decodeEscape(source, index) {
  if (index >= source.length)
    throw new SyntaxError('Unterminated escape sequence')
  const ch = source[index]
  switch (ch) {
    case 'n': return { value: '\n', nextIndex: index + 1 }
    case 'r': return { value: '\r', nextIndex: index + 1 }
    case 't': return { value: '\t', nextIndex: index + 1 }
    case 'b': return { value: '\b', nextIndex: index + 1 }
    case 'f': return { value: '\f', nextIndex: index + 1 }
    case 'v': return { value: '\v', nextIndex: index + 1 }
    case '0': return { value: '\0', nextIndex: index + 1 }
    case '\\': return { value: '\\', nextIndex: index + 1 }
    case '\'': return { value: '\'', nextIndex: index + 1 }
    case '"': return { value: '"', nextIndex: index + 1 }
    case 'u': {
      const hex = source.slice(index + 1, index + 5)
      if (hex.length !== 4 || ![...hex].every(isHexDigit))
        throw new SyntaxError('Invalid unicode escape')
      return { value: String.fromCharCode(Number.parseInt(hex, 16)), nextIndex: index + 5 }
    }
    default:
      return { value: ch, nextIndex: index + 1 }
  }
}

function readQuotedString(source, start, quote) {
  let i = start + 1
  let out = ''
  while (i < source.length) {
    const ch = source[i]
    if (ch === quote)
      return { value: out, nextIndex: i + 1 }
    if (ch === '\\') {
      const decoded = decodeEscape(source, i + 1)
      out += decoded.value
      i = decoded.nextIndex
      continue
    }
    if (ch === '\n' || ch === '\r')
      throw new SyntaxError('Unterminated string literal')
    out += ch
    i += 1
  }
  throw new SyntaxError('Unterminated string literal')
}

function readNumber(source, start) {
  let i = start
  if (source[i] === '0' && (source[i + 1] === 'x' || source[i + 1] === 'X')) {
    i += 2
    const hexStart = i
    while (i < source.length && isHexDigit(source[i])) i += 1
    const rawHex = source.slice(hexStart, i)
    if (!rawHex)
      throw new SyntaxError('Invalid hex literal')
    return { value: Number.parseInt(rawHex, 16), nextIndex: i }
  }
  while (i < source.length && isDigit(source[i])) i += 1
  if (source[i] === '.') {
    i += 1
    while (i < source.length && isDigit(source[i])) i += 1
  }
  if (source[i] === 'e' || source[i] === 'E') {
    i += 1
    if (source[i] === '+' || source[i] === '-')
      i += 1
    const expStart = i
    while (i < source.length && isDigit(source[i])) i += 1
    if (i === expStart)
      throw new SyntaxError('Invalid number exponent')
  }
  const num = Number(source.slice(start, i))
  if (Number.isNaN(num))
    throw new SyntaxError('Invalid number literal')
  return { value: num, nextIndex: i }
}

function parseObjectLiteral(source) {
  let pos = 0

  function skipIgnored() {
    while (pos < source.length) {
      const ch = source[pos]
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\uFEFF') {
        pos += 1
        continue
      }
      if (ch === '/' && source[pos + 1] === '/') {
        pos += 2
        while (pos < source.length && source[pos] !== '\n' && source[pos] !== '\r') pos += 1
        continue
      }
      if (ch === '/' && source[pos + 1] === '*') {
        const end = source.indexOf('*/', pos + 2)
        if (end === -1)
          throw new SyntaxError('Unterminated block comment')
        pos = end + 2
        continue
      }
      break
    }
  }

  function readIdent() {
    const start = pos
    if (pos >= source.length || !isIdentStart(source[pos]))
      throw new SyntaxError(`Expected identifier at position ${pos}`)
    pos += 1
    while (pos < source.length && isIdentPart(source[pos])) pos += 1
    return source.slice(start, pos)
  }

  function parseValue(depth) {
    if (depth > MAX_PARSE_DEPTH)
      throw new SyntaxError('Maximum nesting depth exceeded')
    skipIgnored()
    if (pos >= source.length)
      throw new SyntaxError('Unexpected end of input')
    const ch = source[pos]
    if (ch === '{')
      return parseObject(depth + 1)
    if (ch === '[')
      return parseArray(depth + 1)
    if (ch === '\'' || ch === '"') {
      const str = readQuotedString(source, pos, ch)
      pos = str.nextIndex
      return str.value
    }
    if (ch === '-' || ch === '+') {
      const sign = ch === '-' ? -1 : 1
      pos += 1
      skipIgnored()
      const num = readNumber(source, pos)
      pos = num.nextIndex
      return sign * num.value
    }
    if (isDigit(ch) || (ch === '.' && isDigit(source[pos + 1] || ''))) {
      const num = readNumber(source, pos)
      pos = num.nextIndex
      return num.value
    }
    if (isIdentStart(ch)) {
      const ident = readIdent()
      if (ident === 'true')
        return true
      if (ident === 'false')
        return false
      if (ident === 'null')
        return null
      if (ident === 'undefined')
        return undefined
      throw new SyntaxError(`Unexpected identifier "${ident}"`)
    }
    throw new SyntaxError(`Unexpected token "${ch}" at position ${pos}`)
  }

  function parseArray(depth) {
    pos += 1
    const arr = []
    while (true) {
      skipIgnored()
      if (pos >= source.length)
        throw new SyntaxError('Unterminated array')
      if (source[pos] === ']') {
        pos += 1
        return arr
      }
      arr.push(parseValue(depth))
      skipIgnored()
      if (source[pos] === ',') {
        pos += 1
        continue
      }
      if (source[pos] === ']') {
        pos += 1
        return arr
      }
      throw new SyntaxError(`Expected "," or "]" at position ${pos}`)
    }
  }

  function parseObject(depth) {
    pos += 1
    const obj = {}
    while (true) {
      skipIgnored()
      if (pos >= source.length)
        throw new SyntaxError('Unterminated object')
      if (source[pos] === '}') {
        pos += 1
        return obj
      }
      let key
      const ch = source[pos]
      if (ch === '\'' || ch === '"') {
        const parsed = readQuotedString(source, pos, ch)
        key = parsed.value
        pos = parsed.nextIndex
      }
      else if (isDigit(ch)) {
        const parsed = readNumber(source, pos)
        key = String(parsed.value)
        pos = parsed.nextIndex
      }
      else if (isIdentStart(ch)) {
        key = readIdent()
      }
      else {
        throw new SyntaxError(`Expected property name at position ${pos}`)
      }
      if (FORBIDDEN_KEYS.has(key))
        throw new SyntaxError(`Disallowed property "${key}"`)
      skipIgnored()
      if (source[pos] !== ':')
        throw new SyntaxError(`Expected ":" after "${key}"`)
      pos += 1
      obj[key] = parseValue(depth)
      skipIgnored()
      if (source[pos] === ',') {
        pos += 1
        continue
      }
      if (source[pos] === '}') {
        pos += 1
        return obj
      }
      throw new SyntaxError(`Expected "," or "}" at position ${pos}`)
    }
  }

  const value = parseValue(0)
  skipIgnored()
  if (pos < source.length)
    throw new SyntaxError(`Unexpected trailing token "${source[pos]}"`)
  return value
}

function smartParse(rawText) {
  const text = String(rawText ?? '').trim()
  if (!text)
    throw new Error('输入为空')
  try {
    return { data: JSON.parse(text), isJsObject: false }
  }
  catch (jsonError) {
    if (!text.startsWith('{') && !text.startsWith('['))
      throw jsonError
    for (const pattern of DANGEROUS_PATTERNS) {
      if (pattern.test(text))
        throw new Error('检测到不安全的脚本语法，已拒绝解析')
    }
    const reserved = new Set(['true', 'false', 'null', 'undefined', 'nan', 'infinity'])
    const normalized = text
      .replace(/:\s*([A-Z_]\w*)\s*([,}\]])/gi, (match, ident, ending) =>
        reserved.has(ident.toLowerCase()) ? match : `: "${ident}"${ending}`)
      .replace(/:\s*([A-Z_]\w*)\s*$/gim, (match, ident) =>
        reserved.has(ident.toLowerCase()) ? match : `: "${ident}"`)
    const data = parseObjectLiteral(normalized)
    if (data === null || typeof data !== 'object')
      throw new Error('无法解析为有效的 JSON 对象或数组')
    return { data, isJsObject: true }
  }
}

// ==================== Transformations ====================

function sortObjectKeys(value) {
  if (Array.isArray(value))
    return value.map(sortObjectKeys)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) {
      if (!FORBIDDEN_KEYS.has(key))
        out[key] = sortObjectKeys(value[key])
    }
    return out
  }
  return value
}

function flattenObject(obj, prefix = '') {
  const out = {}
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj))
    return out
  for (const key of Object.keys(obj)) {
    if (FORBIDDEN_KEYS.has(key))
      continue
    const nextKey = prefix ? `${prefix}.${key}` : key
    const val = obj[key]
    if (val !== null && typeof val === 'object' && !Array.isArray(val) && Object.keys(val).length > 0) {
      Object.assign(out, flattenObject(val, nextKey))
    }
    else {
      out[nextKey] = val
    }
  }
  return out
}

function sanitizeXmlTagName(rawName) {
  const trimmed = String(rawName ?? '').trim()
  if (!trimmed)
    return 'item'
  let sanitized = trimmed.replace(/[^\w.-]/g, '_')
  if (!/^[A-Z_]/i.test(sanitized))
    sanitized = `_${sanitized}`
  if (/^xml/i.test(sanitized))
    sanitized = `_${sanitized}`
  return sanitized
}

function escapeXmlText(value) {
  return String(value).replace(/[<>&'"]/g, ch => ({
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    '\'': '&apos;',
    '"': '&quot;',
  })[ch] || ch)
}

function jsonToXml(value, rootName = 'root') {
  function convert(node, name) {
    const safeName = sanitizeXmlTagName(name)
    if (node === null || node === undefined)
      return `<${safeName}/>`
    if (typeof node !== 'object')
      return `<${safeName}>${escapeXmlText(node)}</${safeName}>`
    if (Array.isArray(node)) {
      if (node.length === 0)
        return `<${safeName}/>`
      const children = node
        .map(item => `  ${convert(item, 'item').split('\n').join('\n  ')}`)
        .join('\n')
      return `<${safeName}>\n${children}\n</${safeName}>`
    }
    const entries = Object.entries(node).filter(([k]) => !FORBIDDEN_KEYS.has(k))
    if (entries.length === 0)
      return `<${safeName}/>`
    const body = entries
      .map(([k, v]) => `  ${convert(v, k).split('\n').join('\n  ')}`)
      .join('\n')
    return `<${safeName}>\n${body}\n</${safeName}>`
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n${convert(value, rootName)}`
}

function formatYamlScalar(value) {
  if (value === null || value === undefined)
    return 'null'
  if (typeof value === 'boolean' || typeof value === 'number')
    return String(value)
  const str = String(value)
  if (
    str === ''
    || /^[\s-]|\s$|[:#{}[\],&*?|>!%@`"'\n\r]/.test(str)
    || /^(?:true|false|null|~|yes|no|on|off|[-+]?(?:\d+\.?\d*|\.\d+))$/i.test(str)
  ) {
    return JSON.stringify(str)
  }
  return str
}

function jsonToYaml(value, indent = 0) {
  const pad = '  '.repeat(indent)
  if (value === null || value === undefined || typeof value !== 'object')
    return formatYamlScalar(value)
  if (Array.isArray(value)) {
    if (value.length === 0)
      return '[]'
    return value.map((item) => {
      if (item !== null && typeof item === 'object') {
        if (Array.isArray(item) && item.length === 0)
          return `${pad}- []`
        if (!Array.isArray(item) && Object.keys(item).length === 0)
          return `${pad}- {}`
        const nested = jsonToYaml(item, indent + 1)
        const trimmedNested = nested.slice(pad.length + 2)
        return `${pad}- ${trimmedNested}`
      }
      return `${pad}- ${formatYamlScalar(item)}`
    }).join('\n')
  }
  const entries = Object.entries(value).filter(([k]) => !FORBIDDEN_KEYS.has(k))
  if (entries.length === 0)
    return '{}'
  return entries.map(([key, val]) => {
    const safeKey = /^[a-zA-Z0-9_.-]+$/.test(key) ? key : JSON.stringify(key)
    if (val !== null && typeof val === 'object') {
      if (Array.isArray(val) && val.length === 0)
        return `${pad}${safeKey}: []`
      if (!Array.isArray(val) && Object.keys(val).length === 0)
        return `${pad}${safeKey}: {}`
      return `${pad}${safeKey}:\n${jsonToYaml(val, indent + 1)}`
    }
    return `${pad}${safeKey}: ${formatYamlScalar(val)}`
  }).join('\n')
}

function diffObjects(left, right, prefix = '') {
  const diffs = []
  const leftObj = left && typeof left === 'object' ? left : {}
  const rightObj = right && typeof right === 'object' ? right : {}
  const allKeys = new Set([...Object.keys(leftObj), ...Object.keys(rightObj)])
  for (const key of allKeys) {
    if (FORBIDDEN_KEYS.has(key))
      continue
    const currentPath = prefix ? `${prefix}.${key}` : key
    const hasLeft = Object.prototype.hasOwnProperty.call(leftObj, key)
    const hasRight = Object.prototype.hasOwnProperty.call(rightObj, key)
    const v1 = leftObj[key]
    const v2 = rightObj[key]
    if (!hasLeft) {
      diffs.push({ path: currentPath, type: 'added', newValue: v2 })
    }
    else if (!hasRight) {
      diffs.push({ path: currentPath, type: 'removed', oldValue: v1 })
    }
    else if (v1 !== null && v2 !== null && typeof v1 === 'object' && typeof v2 === 'object' && Array.isArray(v1) === Array.isArray(v2)) {
      diffs.push(...diffObjects(v1, v2, currentPath))
    }
    else if (v1 !== v2) {
      diffs.push({ path: currentPath, type: 'changed', oldValue: v1, newValue: v2 })
    }
  }
  return diffs
}

/**
 * Evaluates a safe read-only JSON path expression (`$.users[0].name`, `this.items.length`,
 * `users.*.name`, `Object.keys(this)`). Never uses `eval` or `new Function`.
 */
function evaluateSafePathQuery(expression, rootData) {
  const expr = String(expression ?? '').trim()
  if (!expr)
    return rootData

  if (expr === 'Object.keys(this)' || expr === 'keys') {
    return rootData && typeof rootData === 'object' ? Object.keys(rootData) : []
  }
  if (expr === 'Object.values(this)' || expr === 'values') {
    return rootData && typeof rootData === 'object' ? Object.values(rootData) : []
  }
  if (expr === 'Object.entries(this)' || expr === 'entries') {
    return rootData && typeof rootData === 'object' ? Object.entries(rootData) : []
  }

  let normalized = expr
  if (normalized.startsWith('$.'))
    normalized = normalized.slice(2)
  else if (normalized.startsWith('$'))
    normalized = normalized.slice(1)
  else if (normalized.startsWith('this.'))
    normalized = normalized.slice(5)
  else if (normalized === 'this')
    return rootData

  const segments = []
  let i = 0
  while (i < normalized.length) {
    const ch = normalized[i]
    if (ch === '.') {
      i += 1
      continue
    }
    if (ch === '[') {
      const close = normalized.indexOf(']', i + 1)
      if (close === -1)
        throw new Error('未闭合的索引括号 "["')
      const inner = normalized.slice(i + 1, close).trim()
      if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith('\'') && inner.endsWith('\''))) {
        segments.push(inner.slice(1, -1))
      }
      else {
        segments.push(inner)
      }
      i = close + 1
      continue
    }
    let end = i
    while (end < normalized.length && normalized[end] !== '.' && normalized[end] !== '[') end += 1
    segments.push(normalized.slice(i, end).trim())
    i = end
  }

  function step(current, segIndex) {
    if (segIndex >= segments.length)
      return current
    if (current === null || current === undefined)
      return undefined
    const seg = segments[segIndex]
    if (FORBIDDEN_KEYS.has(seg))
      throw new Error(`不允许访问受保护属性 "${seg}"`)
    if (seg === '*') {
      if (Array.isArray(current))
        return current.map(item => step(item, segIndex + 1))
      if (typeof current === 'object')
        return Object.values(current).map(item => step(item, segIndex + 1))
      return undefined
    }
    if (seg === 'length' && (Array.isArray(current) || typeof current === 'string')) {
      return step(current.length, segIndex + 1)
    }
    if (Array.isArray(current) && /^\d+$/.test(seg)) {
      return step(current[Number(seg)], segIndex + 1)
    }
    if (typeof current === 'object' && Object.prototype.hasOwnProperty.call(current, seg)) {
      return step(current[seg], segIndex + 1)
    }
    return undefined
  }

  return step(rootData, 0)
}

function measureJsonStats(value, depth = 0) {
  if (depth > MAX_PARSE_DEPTH || value === null || typeof value !== 'object') {
    return { maxDepth: depth, nodeCount: 1 }
  }
  let maxDepth = depth
  let nodeCount = 1
  const children = Array.isArray(value) ? value : Object.values(value)
  for (const child of children) {
    const childStats = measureJsonStats(child, depth + 1)
    if (childStats.maxDepth > maxDepth)
      maxDepth = childStats.maxDepth
    nodeCount += childStats.nodeCount
    if (nodeCount > 50_000)
      break
  }
  return { maxDepth, nodeCount }
}

function describeRootShape(value) {
  if (value === null)
    return 'null'
  if (Array.isArray(value))
    return `Array (${value.length} 项)`
  if (typeof value === 'object')
    return `Object (${Object.keys(value).length} 键)`
  return typeof value
}

function splitInlinePipeOrDiff(text) {
  // Check top-level `===` separator for quick inline diff: `{"a":1} === {"a":2}`
  let depth = 0
  let quote = null
  let escaped = false
  let pipePos = -1
  let diffPos = -1

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quote) {
      if (escaped) {
        escaped = false
      }
      else if (ch === '\\') {
        escaped = true
      }
      else if (ch === quote) {
        quote = null
      }
      continue
    }
    if (ch === '"' || ch === '\'') {
      quote = ch
      continue
    }
    if (ch === '{' || ch === '[') {
      depth += 1
      continue
    }
    if (ch === '}' || ch === ']') {
      depth = Math.max(0, depth - 1)
      continue
    }
    if (depth === 0) {
      if (diffPos === -1 && text.startsWith('===', i)) {
        diffPos = i
      }
      if (pipePos === -1 && ch === '|') {
        pipePos = i
      }
    }
  }

  if (diffPos > 0) {
    return {
      mode: 'diff',
      leftText: text.slice(0, diffPos).trim(),
      rightText: text.slice(diffPos + 3).trim(),
    }
  }
  if (pipePos > 0) {
    return {
      mode: 'query',
      jsonText: text.slice(0, pipePos).trim(),
      queryExpr: text.slice(pipePos + 1).trim(),
    }
  }
  return { mode: 'format', jsonText: text }
}

function registerCopyValue(key, text) {
  copyPayloadByKey.set(key, text)
  return key
}

function buildItem({ id, title, subtitle, icon, section, detail, actions, defaultAction }) {
  const safeTitle = clipUtf8(stripControlChars(title, false) || id, 512)
  const safeSubtitle = subtitle ? clipUtf8(stripControlChars(subtitle, false), 1024) : undefined
  return {
    id,
    source: {
      type: 'plugin',
      id: SOURCE_ID,
      name: 'JSON Formatter',
    },
    section,
    render: {
      mode: 'default',
      basic: {
        title: safeTitle,
        ...(safeSubtitle ? { subtitle: safeSubtitle } : {}),
        icon: { type: 'class', value: icon },
      },
      detail,
    },
    actions,
    meta: {
      pluginName: PLUGIN_NAME,
      featureId: FEATURE_ID,
      defaultAction,
    },
  }
}

function buildInputFormSpec(initialJson = '') {
  return {
    kind: 'form',
    id: FORM_ID_INPUT,
    title: '输入或查询 JSON',
    subtitle: '支持标准 JSON 与 JS/JSON5 对象字面量；可选填路径表达式（如 $.users[0].name）',
    submitLabel: '格式化并预览',
    cancelLabel: '取消',
    fields: [
      {
        key: 'json',
        type: 'textarea',
        title: 'JSON 文本',
        placeholder: '{"hello": "tuff", "items": [1, 2, 3]}',
        required: true,
        maxLength: 60_000,
      },
      {
        key: 'query',
        type: 'text',
        title: '查询路径（可选）',
        placeholder: '$.items[0] 或 Object.keys(this)',
        required: false,
        maxLength: 256,
      },
    ],
    ...(initialJson ? { initialValues: { json: initialJson.slice(0, 60_000) } } : {}),
  }
}

function buildDiffFormSpec(initialLeft = '') {
  return {
    kind: 'form',
    id: FORM_ID_DIFF,
    title: 'JSON 差异对比',
    subtitle: '输入左右两段 JSON，计算深层结构新增（+）、删除（-）与修改（~）',
    submitLabel: '开始对比',
    cancelLabel: '取消',
    fields: [
      {
        key: 'left',
        type: 'textarea',
        title: '左侧 JSON（基准）',
        placeholder: '{"a": 1, "b": 2}',
        required: true,
        maxLength: 30_000,
      },
      {
        key: 'right',
        type: 'textarea',
        title: '右侧 JSON（目标）',
        placeholder: '{"a": 1, "b": 3, "c": 4}',
        required: true,
        maxLength: 30_000,
      },
    ],
    ...(initialLeft ? { initialValues: { left: initialLeft.slice(0, 30_000) } } : {}),
  }
}

function buildDiffItems(leftText, rightText) {
  const { data: leftData } = smartParse(leftText)
  const { data: rightData } = smartParse(rightText)
  const diffs = diffObjects(leftData, rightData)

  const added = diffs.filter(d => d.type === 'added').length
  const removed = diffs.filter(d => d.type === 'removed').length
  const changed = diffs.filter(d => d.type === 'changed').length

  const diffReport = diffs.length === 0
    ? '// 两个 JSON 结构完全一致（0 处差异）'
    : [
        `// 差异对比结果（共 ${diffs.length} 处：+${added} / -${removed} / ~${changed}）`,
        '',
        ...diffs.map((d) => {
          if (d.type === 'added')
            return `+ ${d.path}: ${JSON.stringify(d.newValue)}`
          if (d.type === 'removed')
            return `- ${d.path}: ${JSON.stringify(d.oldValue)}`
          return `~ ${d.path}: ${JSON.stringify(d.oldValue)} -> ${JSON.stringify(d.newValue)}`
        }),
      ].join('\n')

  const copyKey = registerCopyValue('diff-report', diffReport)
  const section = { id: 'diff', title: 'JSON 差异对比' }

  return [
    buildItem({
      id: 'json-diff-result',
      title: diffs.length === 0 ? 'JSON 完全一致' : `发现 ${diffs.length} 处差异`,
      subtitle: `+${added} 新增 · -${removed} 删除 · ~${changed} 修改 · 回车复制报告`,
      icon: 'i-ri-git-branch-line',
      section,
      defaultAction: 'copy-diff',
      actions: [
        { id: 'copy-diff', type: 'plugin', label: '复制差异报告', payload: { copyKey } },
        { id: 'open-diff-form', type: 'plugin', label: '重新对比', payload: {} },
      ],
      detail: {
        title: '结构差异对比结果',
        subtitle: diffs.length === 0 ? '左右两侧 JSON 键值完全相等' : `共检测到 ${diffs.length} 处变化`,
        codeBlock: {
          title: 'Diff Output',
          language: 'diff',
          content: clipCode(diffReport),
          lineNumbers: true,
        },
        metadata: [
          { label: '差异总数', value: String(diffs.length) },
          { label: '新增 (+)', value: String(added) },
          { label: '删除 (-)', value: String(removed) },
          { label: '修改 (~)', value: String(changed) },
        ],
        actionBar: {
          actions: [
            { id: 'copy-diff', label: '复制差异报告', kind: 'copy', actionId: 'copy-diff', primary: true, shortcut: '↵' },
            { id: 'open-diff-form', label: '编辑对比 JSON', kind: 'format', actionId: 'open-diff-form' },
          ],
        },
      },
    }),
  ]
}

function buildFormatItems(rawText, sourceLabel, queryExpr = '') {
  const { data, isJsObject } = smartParse(rawText)
  const pretty = JSON.stringify(data, null, 2)
  const minified = JSON.stringify(data)
  const sorted = JSON.stringify(sortObjectKeys(data), null, 2)
  const yaml = jsonToYaml(data)
  const xml = jsonToXml(data)
  const escaped = JSON.stringify(rawText)
  const stats = measureJsonStats(data)
  const prettyBytes = utf8Bytes(pretty)
  const minifiedBytes = utf8Bytes(minified)
  const savingsPct = prettyBytes > 0 ? Math.max(0, Math.round(((prettyBytes - minifiedBytes) / prettyBytes) * 100)) : 0

  const prettyKey = registerCopyValue('pretty', pretty)
  const minifiedKey = registerCopyValue('minified', minified)
  const sortedKey = registerCopyValue('sorted', sorted)
  const yamlKey = registerCopyValue('yaml', yaml)
  const xmlKey = registerCopyValue('xml', xml)
  const escapedKey = registerCopyValue('escaped', escaped)

  const items = []
  const formatSection = { id: 'format', title: '格式化与校验' }
  const convertSection = { id: 'convert', title: '结构转换' }
  const toolSection = { id: 'tools', title: '高级工具' }

  if (queryExpr) {
    let queryTitle = `查询结果 · ${queryExpr}`
    let queryOutput = ''
    let queryError = ''
    try {
      const queried = evaluateSafePathQuery(queryExpr, data)
      queryOutput = queried === undefined ? 'undefined' : JSON.stringify(queried, null, 2)
    }
    catch (err) {
      queryError = err instanceof Error ? err.message : String(err)
      queryTitle = `查询失败 · ${queryExpr}`
      queryOutput = `// ${queryError}`
    }
    const queryKey = registerCopyValue('query', queryOutput)
    items.push(buildItem({
      id: 'json-query-result',
      title: queryTitle,
      subtitle: queryError ? queryError : `${queryOutput.split('\n').length} 行 · 回车复制查询结果`,
      icon: 'i-ri-search-eye-line',
      section: formatSection,
      defaultAction: 'copy-query',
      actions: [
        { id: 'copy-query', type: 'plugin', label: '复制查询结果', payload: { copyKey: queryKey } },
      ],
      detail: {
        title: clipUtf8(`查询：${stripControlChars(queryExpr, false)}`, 256),
        subtitle: clipUtf8(stripControlChars(queryError || '安全只读路径求值（无 eval）', false), 512),
        codeBlock: {
          title: 'Query Result',
          language: 'json',
          content: clipCode(queryOutput),
          jsonTree: !queryError,
          lineNumbers: true,
        },
        actionBar: {
          actions: [
            { id: 'copy-query', label: '复制查询结果', kind: 'copy', actionId: 'copy-query', primary: true, shortcut: '↵' },
          ],
        },
      },
    }))
  }

  // 1. Formatted Pretty JSON + Interactive JSON Tree
  items.push(buildItem({
    id: 'json-format-pretty',
    title: isJsObject ? '格式化 JSON（已从 JS 对象转换）' : '格式化 JSON（树形视图 / Pretty）',
    subtitle: `${describeRootShape(data)} · ${formatByteSize(prettyBytes)} · 深度 ${stats.maxDepth} · 来源：${sourceLabel}`,
    icon: 'i-ri-braces-line',
    section: formatSection,
    defaultAction: 'copy-pretty',
    actions: [
      { id: 'copy-pretty', type: 'plugin', label: '复制格式化 JSON', payload: { copyKey: prettyKey } },
      { id: 'copy-minified', type: 'plugin', label: '复制压缩 JSON', payload: { copyKey: minifiedKey } },
      { id: 'open-input-form', type: 'plugin', label: '编辑多行 JSON / 查询', payload: {} },
      { id: 'open-diff-form', type: 'plugin', label: 'JSON 差异对比', payload: {} },
    ],
    detail: {
      title: 'Formatted JSON',
      subtitle: isJsObject ? '已安全解析 JS/JSON5 对象字面量并标准化为 JSON' : '有效 JSON · 支持树形展开 / Pretty / Raw 切换',
      codeBlock: {
        title: 'JSON Output',
        language: 'json',
        content: clipCode(pretty),
        jsonTree: true,
        lineNumbers: true,
        formatMode: 'tree',
      },
      metadata: [
        { label: '根类型', value: describeRootShape(data) },
        { label: '节点数 / 深度', value: `${stats.nodeCount} 节点 · 深度 ${stats.maxDepth}` },
        { label: '体积（格式化）', value: formatByteSize(prettyBytes) },
        { label: '输入来源', value: isJsObject ? `${sourceLabel} (JS Object)` : sourceLabel },
      ],
      actionBar: {
        actions: [
          { id: 'copy-pretty', label: '复制格式化', kind: 'copy', actionId: 'copy-pretty', primary: true, shortcut: '↵' },
          { id: 'copy-minified', label: '复制压缩', kind: 'copy', actionId: 'copy-minified' },
          { id: 'open-input-form', label: '多行编辑/查询', kind: 'format', actionId: 'open-input-form' },
          { id: 'open-diff-form', label: '对比 Diff', kind: 'execute', actionId: 'open-diff-form' },
        ],
      },
    },
  }))

  // 2. Minified JSON
  items.push(buildItem({
    id: 'json-minify',
    title: '压缩 JSON（Minify）',
    subtitle: `${formatByteSize(minifiedBytes)}（节省 ${savingsPct}%）· 回车复制`,
    icon: 'i-ri-contract-left-right-line',
    section: formatSection,
    defaultAction: 'copy-minified',
    actions: [
      { id: 'copy-minified', type: 'plugin', label: '复制压缩 JSON', payload: { copyKey: minifiedKey } },
    ],
    detail: {
      title: 'Minified JSON',
      subtitle: `${formatByteSize(prettyBytes)} → ${formatByteSize(minifiedBytes)} (-${savingsPct}%)`,
      codeBlock: {
        title: 'Minified',
        language: 'json',
        content: clipCode(minified),
        wrap: true,
        formatMode: 'raw',
      },
      actionBar: {
        actions: [
          { id: 'copy-minified', label: '复制压缩结果', kind: 'copy', actionId: 'copy-minified', primary: true, shortcut: '↵' },
        ],
      },
    },
  }))

  // 3. Sorted Keys JSON
  items.push(buildItem({
    id: 'json-sort-keys',
    title: '键名排序 JSON（Sort Keys A→Z）',
    subtitle: '递归按字母顺序排列所有对象键名 · 回车复制',
    icon: 'i-ri-sort-asc',
    section: formatSection,
    defaultAction: 'copy-sorted',
    actions: [
      { id: 'copy-sorted', type: 'plugin', label: '复制排序 JSON', payload: { copyKey: sortedKey } },
    ],
    detail: {
      title: 'Sorted Keys JSON',
      codeBlock: {
        title: 'Sorted JSON',
        language: 'json',
        content: clipCode(sorted),
        jsonTree: true,
        lineNumbers: true,
        formatMode: 'pretty',
      },
      actionBar: {
        actions: [
          { id: 'copy-sorted', label: '复制排序结果', kind: 'copy', actionId: 'copy-sorted', primary: true, shortcut: '↵' },
        ],
      },
    },
  }))

  // 4. YAML Conversion
  items.push(buildItem({
    id: 'json-to-yaml',
    title: '转换为 YAML',
    subtitle: `${yaml.split('\n').length} 行 YAML · 回车复制`,
    icon: 'i-ri-file-code-line',
    section: convertSection,
    defaultAction: 'copy-yaml',
    actions: [
      { id: 'copy-yaml', type: 'plugin', label: '复制 YAML', payload: { copyKey: yamlKey } },
    ],
    detail: {
      title: 'YAML 输出',
      codeBlock: {
        title: 'YAML',
        language: 'yaml',
        content: clipCode(yaml),
        lineNumbers: true,
      },
      actionBar: {
        actions: [
          { id: 'copy-yaml', label: '复制 YAML', kind: 'copy', actionId: 'copy-yaml', primary: true, shortcut: '↵' },
        ],
      },
    },
  }))

  // 5. XML Conversion
  items.push(buildItem({
    id: 'json-to-xml',
    title: '转换为 XML',
    subtitle: `${xml.split('\n').length} 行 XML（安全标签名消毒）· 回车复制`,
    icon: 'i-ri-code-s-slash-line',
    section: convertSection,
    defaultAction: 'copy-xml',
    actions: [
      { id: 'copy-xml', type: 'plugin', label: '复制 XML', payload: { copyKey: xmlKey } },
    ],
    detail: {
      title: 'XML 输出',
      codeBlock: {
        title: 'XML',
        language: 'xml',
        content: clipCode(xml),
        lineNumbers: true,
      },
      actionBar: {
        actions: [
          { id: 'copy-xml', label: '复制 XML', kind: 'copy', actionId: 'copy-xml', primary: true, shortcut: '↵' },
        ],
      },
    },
  }))

  // 6. Flatten Object (only when plain object)
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    const flattened = JSON.stringify(flattenObject(data), null, 2)
    const flattenedKey = registerCopyValue('flattened', flattened)
    items.push(buildItem({
      id: 'json-flatten',
      title: '对象扁平化（Flatten）',
      subtitle: `${Object.keys(flattenObject(data)).length} 个扁平键 · 回车复制`,
      icon: 'i-ri-node-tree',
      section: convertSection,
      defaultAction: 'copy-flattened',
      actions: [
        { id: 'copy-flattened', type: 'plugin', label: '复制扁平化 JSON', payload: { copyKey: flattenedKey } },
      ],
      detail: {
        title: 'Flattened Object',
        codeBlock: {
          title: 'Flattened JSON',
          language: 'json',
          content: clipCode(flattened),
          lineNumbers: true,
        },
        actionBar: {
          actions: [
            { id: 'copy-flattened', label: '复制扁平化结果', kind: 'copy', actionId: 'copy-flattened', primary: true, shortcut: '↵' },
          ],
        },
      },
    }))
  }

  // 7. Escape / Unescape JSON string
  if (typeof data === 'string') {
    const unescapedKey = registerCopyValue('unescaped', data)
    items.push(buildItem({
      id: 'json-unescape',
      title: '反转义 JSON 字符串（Unescape）',
      subtitle: `${data.length} 字符 · 回车复制原文`,
      icon: 'i-ri-double-quotes-l',
      section: convertSection,
      defaultAction: 'copy-unescaped',
      actions: [
        { id: 'copy-unescaped', type: 'plugin', label: '复制反转义文本', payload: { copyKey: unescapedKey } },
      ],
      detail: {
        title: '反转义结果',
        codeBlock: {
          title: 'Unescaped',
          language: 'text',
          content: clipCode(data),
          wrap: true,
        },
        actionBar: {
          actions: [
            { id: 'copy-unescaped', label: '复制反转义文本', kind: 'copy', actionId: 'copy-unescaped', primary: true, shortcut: '↵' },
          ],
        },
      },
    }))
  }

  items.push(buildItem({
    id: 'json-escape',
    title: '转义为 JSON 字符串（Escape）',
    subtitle: `${escaped.length} 字符 · 回车复制`,
    icon: 'i-ri-double-quotes-r',
    section: convertSection,
    defaultAction: 'copy-escaped',
    actions: [
      { id: 'copy-escaped', type: 'plugin', label: '复制转义字符串', payload: { copyKey: escapedKey } },
    ],
    detail: {
      title: '转义字符串',
      codeBlock: {
        title: 'Escaped JSON String',
        language: 'json',
        content: clipCode(escaped),
        wrap: true,
      },
      actionBar: {
        actions: [
          { id: 'copy-escaped', label: '复制转义结果', kind: 'copy', actionId: 'copy-escaped', primary: true, shortcut: '↵' },
        ],
      },
    },
  }))

  // 8. Native Form Actions (Multi-line input/query & Diff)
  items.push(buildItem({
    id: 'json-open-diff',
    title: 'JSON 差异对比（Diff）',
    subtitle: '打开原生对比表单，或在输入中使用 `JSON_A === JSON_B` 直接对比',
    icon: 'i-ri-git-compare-line',
    section: toolSection,
    defaultAction: 'open-diff-form',
    actions: [
      { id: 'open-diff-form', type: 'plugin', label: '打开对比表单', payload: {} },
    ],
    detail: {
      title: 'JSON 差异对比',
      subtitle: '在 CoreBox 原生表单中输入左右两段 JSON，零 WebView 延迟计算深层差异',
      actionBar: {
        actions: [
          { id: 'open-diff-form', label: '打开对比表单', kind: 'execute', actionId: 'open-diff-form', primary: true, shortcut: '↵' },
          { id: 'open-input-form', label: '多行编辑与查询', kind: 'format', actionId: 'open-input-form' },
        ],
      },
    },
  }))

  return items
}

async function readClipboardFallback() {
  const { clipboard } = getRuntime()
  if (!clipboard || typeof clipboard.readText !== 'function') {
    return { ok: false, reason: 'permission-sdk-unavailable', text: '' }
  }
  try {
    const text = await clipboard.readText()
    return { ok: true, reason: null, text: typeof text === 'string' ? text.trim() : '' }
  }
  catch (error) {
    return { ok: false, reason: classifyPermissionError(error), text: '' }
  }
}

async function publishDeclarativeResult(items, emptyState = null) {
  const { plugin } = getRuntime()
  if (!plugin?.feature)
    return
  // Clear previous items FIRST because V2 host `feature.items.clear` also resets declarative UI state.
  if (typeof plugin.feature.clearItems === 'function') {
    await plugin.feature.clearItems()
  }
  if (typeof plugin.feature.setLayout === 'function') {
    await plugin.feature.setLayout({ mode: 'list', showDetail: true }, FEATURE_ID)
  }
  if (typeof plugin.feature.setEmptyState === 'function') {
    await plugin.feature.setEmptyState(emptyState, FEATURE_ID)
  }
  if (items.length > 0 && typeof plugin.feature.pushItems === 'function') {
    await plugin.feature.pushItems(items)
  }
}

const pluginLifecycle = {
  async onFeatureTriggered(featureId, query) {
    if (featureId !== FEATURE_ID)
      return false

    copyPayloadByKey.clear()
    let rawText = resolveRawQuery(query)
    let sourceLabel = '输入'

    if (!rawText) {
      const clip = await readClipboardFallback()
      if (!clip.ok) {
        if (clip.reason === 'permission-denied') {
          await publishDeclarativeResult([], {
            kind: 'permission',
            title: '需要剪贴板读取权限',
            description: '未授予 clipboard.read 权限。授权后可自动读取剪贴板中的 JSON，或直接输入 JSON 文本。',
            permissionId: 'clipboard.read',
          })
          return true
        }
        await publishDeclarativeResult([
          buildItem({
            id: 'json-open-input-fallback',
            title: '粘贴或输入多行 JSON',
            subtitle: '剪贴板服务暂不可用，可点击打开原生输入表单或直接输入 JSON',
            icon: 'i-ri-edit-box-line',
            section: { id: 'input', title: '开始使用' },
            defaultAction: 'open-input-form',
            actions: [{ id: 'open-input-form', type: 'plugin', label: '打开输入表单', payload: {} }],
            detail: {
              title: 'JSON 格式化工具',
              subtitle: '支持格式化、树形查看、压缩、排序、YAML/XML 转换、路径查询与结构对比',
              actionBar: {
                actions: [
                  { id: 'open-input-form', label: '输入多行 JSON', kind: 'format', actionId: 'open-input-form', primary: true },
                  { id: 'open-diff-form', label: 'JSON 差异对比', kind: 'execute', actionId: 'open-diff-form' },
                ],
              },
            },
          }),
        ])
        return true
      }

      if (!clip.text) {
        await publishDeclarativeResult([
          buildItem({
            id: 'json-open-input-empty',
            title: '输入多行 JSON 文本',
            subtitle: '当前剪贴板为空，回车打开原生表单，或直接在搜索框输入 JSON',
            icon: 'i-ri-edit-box-line',
            section: { id: 'input', title: '开始使用' },
            defaultAction: 'open-input-form',
            actions: [{ id: 'open-input-form', type: 'plugin', label: '打开输入表单', payload: {} }],
            detail: {
              title: '等待 JSON 输入',
              subtitle: '支持标准 JSON、JS/JSON5 对象、管道查询（JSON | $.path）与对比（A === B）',
              actionBar: {
                actions: [
                  { id: 'open-input-form', label: '打开输入表单', kind: 'format', actionId: 'open-input-form', primary: true },
                  { id: 'open-diff-form', label: 'JSON 对比', kind: 'execute', actionId: 'open-diff-form' },
                ],
              },
            },
          }),
        ])
        return true
      }

      rawText = clip.text
      sourceLabel = '剪贴板'
    }

    lastInputSourceText = rawText
    const parsed = splitInlinePipeOrDiff(rawText)

    try {
      if (parsed.mode === 'diff') {
        const items = buildDiffItems(parsed.leftText, parsed.rightText)
        await publishDeclarativeResult(items, null)
        return true
      }
      const items = buildFormatItems(
        parsed.jsonText,
        sourceLabel,
        parsed.mode === 'query' ? parsed.queryExpr : '',
      )
      await publishDeclarativeResult(items, null)
      return true
    }
    catch (error) {
      const reason = clipUtf8(stripControlChars(error instanceof Error ? error.message : String(error), false) || 'Syntax error', 512)
      const escapedKey = registerCopyValue('escaped-raw', JSON.stringify(rawText))
      await publishDeclarativeResult([
        buildItem({
          id: 'json-parse-error',
          title: 'JSON 解析失败',
          subtitle: reason,
          icon: 'i-ri-error-warning-line',
          section: { id: 'error', title: '语法校验' },
          defaultAction: 'open-input-form',
          actions: [
            { id: 'open-input-form', type: 'plugin', label: '在表单中编辑修复', payload: {} },
            { id: 'copy-escaped', type: 'plugin', label: '转义为 JSON 字符串', payload: { copyKey: escapedKey } },
          ],
          detail: {
            title: 'JSON 语法校验未通过',
            subtitle: reason,
            codeBlock: {
              title: '原始输入',
              language: 'text',
              content: clipCode(rawText),
              lineNumbers: true,
              wrap: true,
            },
            actionBar: {
              actions: [
                { id: 'open-input-form', label: '编辑修复 JSON', kind: 'format', actionId: 'open-input-form', primary: true },
                { id: 'copy-escaped', label: '复制为转义字符串', kind: 'copy', actionId: 'copy-escaped' },
              ],
            },
          },
        }),
      ])
      return true
    }
  },

  async onItemAction(item, context = {}) {
    const actionId = String(context?.actionId || item?.meta?.defaultAction || '').trim()
    const { plugin, clipboard, logger } = getRuntime()

    if (actionId === 'open-input-form') {
      if (typeof plugin?.feature?.showForm !== 'function') {
        return { externalAction: true, success: false, status: 'blocked', reason: 'form-unavailable' }
      }
      await plugin.feature.showForm(buildInputFormSpec(lastInputSourceText), FEATURE_ID)
      return { externalAction: false, success: true, status: 'completed' }
    }

    if (actionId === 'open-diff-form') {
      if (typeof plugin?.feature?.showForm !== 'function') {
        return { externalAction: true, success: false, status: 'blocked', reason: 'form-unavailable' }
      }
      await plugin.feature.showForm(buildDiffFormSpec(lastInputSourceText), FEATURE_ID)
      return { externalAction: false, success: true, status: 'completed' }
    }

    const matchedAction = Array.isArray(item?.actions)
      ? item.actions.find(a => a?.id === actionId)
      : null
    const copyKey = matchedAction?.payload?.copyKey
    const textToCopy = typeof copyKey === 'string' ? copyPayloadByKey.get(copyKey) : undefined

    if (typeof textToCopy !== 'string') {
      return { externalAction: true, success: false, status: 'blocked', reason: 'invalid-action' }
    }

    if (!clipboard || typeof clipboard.writeText !== 'function') {
      return {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'permission-sdk-unavailable',
        message: '剪贴板权限服务暂不可用，无法复制结果',
      }
    }

    try {
      await clipboard.writeText(textToCopy)
      return {
        externalAction: true,
        success: true,
        status: 'completed',
        message: '已复制到剪贴板',
      }
    }
    catch (error) {
      const reason = classifyPermissionError(error)
      logger?.warn?.(`[json-formatter] copy failed: ${reason}`)
      const message = reason === 'permission-denied'
        ? '未授予写入剪贴板权限（clipboard.write）'
        : reason === 'permission-sdk-unavailable'
          ? '剪贴板权限服务暂不可用，无法复制结果'
          : '复制失败，请稍后重试'
      return {
        externalAction: true,
        success: false,
        status: reason === 'failed' ? 'failed' : 'blocked',
        reason,
        message,
      }
    }
  },

  async onFormSubmit(formId, values) {
    const { plugin } = getRuntime()
    copyPayloadByKey.clear()

    try {
      if (formId === FORM_ID_INPUT) {
        const jsonText = String(values?.json ?? '').trim()
        const queryExpr = String(values?.query ?? '').trim()
        lastInputSourceText = jsonText
        const items = buildFormatItems(jsonText, '表单输入', queryExpr)
        await publishDeclarativeResult(items, null)
        if (typeof plugin?.feature?.showForm === 'function')
          await plugin.feature.showForm(null, FEATURE_ID)
        return { ok: true }
      }

      if (formId === FORM_ID_DIFF) {
        const leftText = String(values?.left ?? '').trim()
        const rightText = String(values?.right ?? '').trim()
        const items = buildDiffItems(leftText, rightText)
        await publishDeclarativeResult(items, null)
        if (typeof plugin?.feature?.showForm === 'function')
          await plugin.feature.showForm(null, FEATURE_ID)
        return { ok: true }
      }

      return { ok: false, error: '未知表单类型' }
    }
    catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      return { ok: false, error: `JSON 解析失败：${reason}` }
    }
  },

  async onDestroy() {
    copyPayloadByKey.clear()
    lastInputSourceText = ''
  },
}

module.exports = pluginLifecycle
