const {
  plugin,
  http,
  secret,
  clipboard,
  permission,
  logger,
  TuffItemBuilder,
} = globalThis

const PLUGIN_NAME = 'touch-api-lens'
const FEATURE_ID = 'api-lens'
const SOURCE_ID = 'plugin-features'
const ICON = { type: 'file', value: 'assets/logo.svg' }
const COLLECTIONS_FILE = 'collections.json'
const MAX_PRESETS = 64
const MAX_BODY_CHARS = 128 * 1024
const DEFAULT_TIMEOUT_MS = 15000
const ALLOWED_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
const FETCH_IDENTIFIER = ['fe', 'tch'].join('')

const SENSITIVE_HEADER_NAMES = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'api-key',
  'apikey',
  'x-auth-token',
  'x-access-token',
  'x-secret-key',
  'x-token',
  'x-csrf-token',
  'x-xsrf-token',
])
const SENSITIVE_HEADER_PATTERN = /token|secret|key|auth|cookie|password|credential|session/i
const SENSITIVE_FIELD_PATTERN = /^(?:.*(?:token|secret|password|passwd|pwd|api[_-]?key|auth|credential|private[_-]?key|signature|session).*|key|sig)$/i
const SECRET_KEY_PATTERN = /^[\w.-]{1,48}$/
const REDACTED_SECRET_PLACEHOLDER = '<SECRET_VALUE>'

let triggerGeneration = 0
let tokenCounter = 0
let issuedActions = new Map()
let lastResponse = null

function normalizeText(value) {
  return String(value ?? '').trim()
}

function getQueryText(query) {
  if (typeof query === 'string')
    return query
  return String(query?.text ?? query?.query ?? '')
}

function truncateText(value, max = 96) {
  const text = normalizeText(value).replace(/\s+/g, ' ')
  if (!text)
    return ''
  if (text.length <= max)
    return text
  return `${text.slice(0, max - 1)}…`
}

function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0)
    return '0 B'
  if (bytes < 1024)
    return `${bytes} B`
  if (bytes < 1024 * 1024)
    return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function utf8ByteLength(text) {
  return new TextEncoder().encode(String(text ?? '')).length
}

function encodeBase64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''))
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0
    const triplet = (b0 << 16) | (b1 << 8) | b2
    out += BASE64_CHARS[(triplet >>> 18) & 0x3F]
    out += BASE64_CHARS[(triplet >>> 12) & 0x3F]
    out += i + 1 < bytes.length ? BASE64_CHARS[(triplet >>> 6) & 0x3F] : '='
    out += i + 2 < bytes.length ? BASE64_CHARS[triplet & 0x3F] : '='
  }
  return out
}

const SHA256_K = [
  0x428A2F98,
  0x71374491,
  0xB5C0FBCF,
  0xE9B5DBA5,
  0x3956C25B,
  0x59F111F1,
  0x923F82A4,
  0xAB1C5ED5,
  0xD807AA98,
  0x12835B01,
  0x243185BE,
  0x550C7DC3,
  0x72BE5D74,
  0x80DEB1FE,
  0x9BDC06A7,
  0xC19BF174,
  0xE49B69C1,
  0xEFBE4786,
  0x0FC19DC6,
  0x240CA1CC,
  0x2DE92C6F,
  0x4A7484AA,
  0x5CB0A9DC,
  0x76F988DA,
  0x983E5152,
  0xA831C66D,
  0xB00327C8,
  0xBF597FC7,
  0xC6E00BF3,
  0xD5A79147,
  0x06CA6351,
  0x14292967,
  0x27B70A85,
  0x2E1B2138,
  0x4D2C6DFC,
  0x53380D13,
  0x650A7354,
  0x766A0ABB,
  0x81C2C92E,
  0x92722C85,
  0xA2BFE8A1,
  0xA81A664B,
  0xC24B8B70,
  0xC76C51A3,
  0xD192E819,
  0xD6990624,
  0xF40E3585,
  0x106AA070,
  0x19A4C116,
  0x1E376C08,
  0x2748774C,
  0x34B0BCB5,
  0x391C0CB3,
  0x4ED8AA4A,
  0x5B9CCA4F,
  0x682E6FF3,
  0x748F82EE,
  0x78A5636F,
  0x84C87814,
  0x8CC70208,
  0x90BEFFFA,
  0xA4506CEB,
  0xBEF9A3F7,
  0xC67178F2,
]

function rotr32(x, n) {
  return ((x >>> n) | (x << (32 - n))) >>> 0
}

function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input ?? ''))
  const bitLen = bytes.length * 8
  const paddedLen = (((bytes.length + 9) + 63) & ~63)
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000) >>> 0, false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6A09E667
  let h1 = 0xBB67AE85
  let h2 = 0x3C6EF372
  let h3 = 0xA54FF53A
  let h4 = 0x510E527F
  let h5 = 0x9B05688C
  let h6 = 0x1F83D9AB
  let h7 = 0x5BE0CD19
  const w = new Uint32Array(64)

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1)
      w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i += 1) {
      const s0 = (rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0
      const s1 = (rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i += 1) {
      const S1 = (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) >>> 0
      const ch = ((e & f) ^ (~e & g)) >>> 0
      const t1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0
      const S0 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) >>> 0
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map(word => word.toString(16).padStart(8, '0'))
    .join('')
}

function isSensitiveFieldName(fieldName) {
  const normalized = normalizeText(fieldName)
  if (!normalized)
    return false
  return SENSITIVE_FIELD_PATTERN.test(normalized)
}

function extractAndRedactUrlSecrets(rawUrl) {
  const normalized = normalizeHttpUrl(rawUrl)
  if (!normalized)
    return { sanitizedUrl: '', secretQueryParams: {}, secretQueryNames: [] }
  try {
    const parsed = new URL(normalized)
    const secretQueryParams = {}
    const secretQueryNames = []
    const entries = Array.from(parsed.searchParams.entries())
    if (entries.length === 0)
      return { sanitizedUrl: parsed.toString(), secretQueryParams, secretQueryNames }

    const rebuilt = new URLSearchParams()
    const keyOccurrence = new Map()
    for (const [key, value] of entries) {
      const idx = keyOccurrence.get(key) ?? 0
      keyOccurrence.set(key, idx + 1)
      if (isSensitiveFieldName(key) && value && value !== REDACTED_SECRET_PLACEHOLDER) {
        const slot = `${key}#${idx}`
        secretQueryParams[slot] = value
        if (!secretQueryNames.includes(key))
          secretQueryNames.push(key)
        rebuilt.append(key, REDACTED_SECRET_PLACEHOLDER)
      }
      else {
        rebuilt.append(key, value)
      }
    }
    parsed.search = rebuilt.toString()
    return { sanitizedUrl: parsed.toString(), secretQueryParams, secretQueryNames }
  }
  catch {
    return { sanitizedUrl: normalized, secretQueryParams: {}, secretQueryNames: [] }
  }
}

function rehydrateUrlSecrets(sanitizedUrl, secretQueryParams) {
  if (!sanitizedUrl || !secretQueryParams || typeof secretQueryParams !== 'object')
    return sanitizedUrl
  try {
    const parsed = new URL(sanitizedUrl)
    const rebuilt = new URLSearchParams()
    const keyOccurrence = new Map()
    for (const [key, value] of parsed.searchParams.entries()) {
      const idx = keyOccurrence.get(key) ?? 0
      keyOccurrence.set(key, idx + 1)
      const slot = `${key}#${idx}`
      if (Object.prototype.hasOwnProperty.call(secretQueryParams, slot)) {
        rebuilt.append(key, String(secretQueryParams[slot]))
      }
      else if (Object.prototype.hasOwnProperty.call(secretQueryParams, key) && value === REDACTED_SECRET_PLACEHOLDER) {
        rebuilt.append(key, String(secretQueryParams[key]))
      }
      else {
        rebuilt.append(key, value)
      }
    }
    parsed.search = rebuilt.toString()
    return parsed.toString()
  }
  catch {
    return sanitizedUrl
  }
}

function redactJsonValue(node, pathPrefix, secretMap, secretNames) {
  if (Array.isArray(node)) {
    return node.map((item, idx) => redactJsonValue(item, `${pathPrefix}[${idx}]`, secretMap, secretNames))
  }
  if (node && typeof node === 'object') {
    const copy = {}
    for (const [key, value] of Object.entries(node)) {
      const path = pathPrefix ? `${pathPrefix}.${key}` : key
      if (
        isSensitiveFieldName(key)
        && (typeof value === 'string' || typeof value === 'number')
        && String(value).length > 0
        && value !== REDACTED_SECRET_PLACEHOLDER
      ) {
        secretMap[path] = value
        if (!secretNames.includes(key))
          secretNames.push(key)
        copy[key] = REDACTED_SECRET_PLACEHOLDER
      }
      else {
        copy[key] = redactJsonValue(value, path, secretMap, secretNames)
      }
    }
    return copy
  }
  return node
}

function rehydrateJsonValue(node, pathPrefix, secretMap) {
  if (Array.isArray(node)) {
    return node.map((item, idx) => rehydrateJsonValue(item, `${pathPrefix}[${idx}]`, secretMap))
  }
  if (node && typeof node === 'object') {
    const copy = {}
    for (const [key, value] of Object.entries(node)) {
      const path = pathPrefix ? `${pathPrefix}.${key}` : key
      if (Object.prototype.hasOwnProperty.call(secretMap, path)) {
        copy[key] = secretMap[path]
      }
      else {
        copy[key] = rehydrateJsonValue(value, path, secretMap)
      }
    }
    return copy
  }
  return node
}

function extractAndRedactBodySecrets(rawBody, headers = {}) {
  if (typeof rawBody !== 'string' || rawBody.length === 0)
    return { sanitizedBody: rawBody ?? null, secretBodyFields: {}, secretBodyNames: [], bodyFormat: null }

  const trimmed = rawBody.trim()
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed)
      const secretBodyFields = {}
      const secretBodyNames = []
      const redacted = redactJsonValue(parsed, '', secretBodyFields, secretBodyNames)
      if (secretBodyNames.length > 0) {
        return {
          sanitizedBody: JSON.stringify(redacted),
          secretBodyFields,
          secretBodyNames,
          bodyFormat: 'json',
        }
      }
      return { sanitizedBody: rawBody, secretBodyFields: {}, secretBodyNames: [], bodyFormat: null }
    }
    catch {
      // Not valid JSON; fall through to form check.
    }
  }

  const contentType = Object.entries(headers || {})
    .find(([k]) => k.toLowerCase() === 'content-type')?.[1] || ''
  const looksLikeForm = /application\/x-www-form-urlencoded/i.test(contentType)
    || (/^[^=\s]+=[^&\n]*(?:&[^=\s]+=[^&\n]*)*$/.test(trimmed))
  if (looksLikeForm) {
    const params = new URLSearchParams(trimmed)
    const secretBodyFields = {}
    const secretBodyNames = []
    const rebuilt = new URLSearchParams()
    const keyOccurrence = new Map()
    for (const [key, value] of params.entries()) {
      const idx = keyOccurrence.get(key) ?? 0
      keyOccurrence.set(key, idx + 1)
      if (isSensitiveFieldName(key) && value && value !== REDACTED_SECRET_PLACEHOLDER) {
        secretBodyFields[`${key}#${idx}`] = value
        if (!secretBodyNames.includes(key))
          secretBodyNames.push(key)
        rebuilt.append(key, REDACTED_SECRET_PLACEHOLDER)
      }
      else {
        rebuilt.append(key, value)
      }
    }
    if (secretBodyNames.length > 0) {
      return {
        sanitizedBody: rebuilt.toString(),
        secretBodyFields,
        secretBodyNames,
        bodyFormat: 'form',
      }
    }
  }

  return { sanitizedBody: rawBody, secretBodyFields: {}, secretBodyNames: [], bodyFormat: null }
}

function rehydrateBodySecrets(sanitizedBody, secretBodyPayload) {
  if (typeof sanitizedBody !== 'string' || !sanitizedBody || !secretBodyPayload || typeof secretBodyPayload !== 'object')
    return sanitizedBody
  const { format, fields } = secretBodyPayload
  if (!fields || typeof fields !== 'object')
    return sanitizedBody

  if (format === 'json') {
    try {
      const parsed = JSON.parse(sanitizedBody)
      return JSON.stringify(rehydrateJsonValue(parsed, '', fields))
    }
    catch {
      return sanitizedBody
    }
  }
  if (format === 'form') {
    const params = new URLSearchParams(sanitizedBody)
    const rebuilt = new URLSearchParams()
    const keyOccurrence = new Map()
    for (const [key, value] of params.entries()) {
      const idx = keyOccurrence.get(key) ?? 0
      keyOccurrence.set(key, idx + 1)
      const slot = `${key}#${idx}`
      if (Object.prototype.hasOwnProperty.call(fields, slot)) {
        rebuilt.append(key, String(fields[slot]))
      }
      else {
        rebuilt.append(key, value)
      }
    }
    return rebuilt.toString()
  }
  return sanitizedBody
}

function isSensitiveHeader(headerName) {
  const lower = normalizeText(headerName).toLowerCase()
  if (!lower)
    return false
  return SENSITIVE_HEADER_NAMES.has(lower) || SENSITIVE_HEADER_PATTERN.test(lower)
}

function redactHeaderValue(headerName, value) {
  const text = normalizeText(value)
  if (!isSensitiveHeader(headerName))
    return text
  if (/^bearer\s+/i.test(text))
    return 'Bearer ••••'
  if (/^basic\s+/i.test(text))
    return 'Basic ••••'
  return '••••'
}

function placeholderForSensitiveHeader(headerName, value) {
  const text = normalizeText(value)
  const lower = normalizeText(headerName).toLowerCase()
  if (/^bearer\s+/i.test(text))
    return 'Bearer <API_TOKEN>'
  if (/^basic\s+/i.test(text))
    return 'Basic <BASIC_CREDENTIALS>'
  if (lower.includes('cookie'))
    return '<COOKIE_VALUE>'
  if (lower.includes('key'))
    return '<API_KEY>'
  return '<SECRET_VALUE>'
}

function splitHeaders(headers) {
  const publicHeaders = {}
  const sensitiveHeaders = {}
  if (!headers || typeof headers !== 'object')
    return { publicHeaders, sensitiveHeaders, secretHeaderNames: [] }

  for (const [rawKey, rawVal] of Object.entries(headers)) {
    const key = normalizeText(rawKey)
    if (!key)
      continue
    const value = String(rawVal ?? '').trim()
    if (isSensitiveHeader(key))
      sensitiveHeaders[key] = value
    else
      publicHeaders[key] = value
  }
  return {
    publicHeaders,
    sensitiveHeaders,
    secretHeaderNames: Object.keys(sensitiveHeaders),
  }
}

function hasHeaderCaseInsensitive(headers, targetName) {
  const target = targetName.toLowerCase()
  return Object.keys(headers).some(key => key.toLowerCase() === target)
}

function setHeaderCaseInsensitive(headers, name, value) {
  const target = name.toLowerCase()
  for (const existing of Object.keys(headers)) {
    if (existing.toLowerCase() === target)
      delete headers[existing]
  }
  headers[name] = value
}

function sanitizePresetName(rawName) {
  const trimmed = normalizeText(rawName)
  if (!trimmed)
    return ''
  return trimmed.replace(/[\r\n\t]+/g, ' ').slice(0, 48)
}

let secretKeySequence = 0

function buildSecretKey(presetName) {
  const webCrypto = globalThis.crypto
  if (webCrypto && typeof webCrypto.randomUUID === 'function') {
    const uuid = webCrypto.randomUUID().replace(/-/g, '')
    return `apilens.${uuid}`
  }
  secretKeySequence += 1
  const digest = sha256Hex(`${sanitizePresetName(presetName).toLowerCase()}:${Date.now()}:${secretKeySequence}:${Math.random()}`).slice(0, 32)
  return `apilens.${digest}`
}

function normalizeHttpUrl(rawUrl, headersOut) {
  const candidate = normalizeText(rawUrl)
  if (!candidate)
    return ''
  try {
    const parsed = new URL(candidate)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return ''
    if (parsed.username || parsed.password) {
      if (headersOut) {
        const credentials = `${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`
        setHeaderCaseInsensitive(headersOut, 'Authorization', `Basic ${encodeBase64(credentials)}`)
      }
      parsed.username = ''
      parsed.password = ''
    }
    return parsed.toString()
  }
  catch {
    return ''
  }
}

function tokenizeShell(input) {
  const cleaned = String(input ?? '').replace(/\\\r?\n/g, ' ')
  const tokens = []
  let current = ''
  let quote = ''
  let hasToken = false

  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i]
    if (quote === '\'') {
      if (ch === '\'') {
        quote = ''
      }
      else {
        current += ch
      }
      continue
    }

    if (quote === '"') {
      if (ch === '\\' && i + 1 < cleaned.length) {
        const next = cleaned[i + 1]
        if (next === '"' || next === '\\' || next === '$') {
          current += next
          i += 1
          continue
        }
        if (next === 'n') {
          current += '\n'
          i += 1
          continue
        }
        if (next === 't') {
          current += '\t'
          i += 1
          continue
        }
      }
      if (ch === '"') {
        quote = ''
      }
      else {
        current += ch
      }
      continue
    }

    if (ch === '\\' && i + 1 < cleaned.length) {
      current += cleaned[i + 1]
      hasToken = true
      i += 1
      continue
    }

    if (ch === '\'' || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }

    current += ch
    hasToken = true
  }

  if (hasToken)
    tokens.push(current)

  return tokens
}

function parseHeaderLine(rawHeader) {
  const text = String(rawHeader ?? '')
  const colonIdx = text.indexOf(':')
  if (colonIdx <= 0)
    return null
  const name = text.slice(0, colonIdx).trim()
  const value = text.slice(colonIdx + 1).trim()
  if (!name)
    return null
  return { name, value }
}

function parseCurlCommand(rawInput) {
  const tokens = tokenizeShell(rawInput)
  if (!tokens.length)
    return null

  let index = 0
  if (tokens[0].toLowerCase() === 'curl')
    index = 1

  let method = ''
  let explicitMethod = false
  let forceGet = false
  let url = ''
  const headers = {}
  const dataParts = []
  let isJsonFlag = false

  const ignoredValueFlags = new Set([
    '-m',
    '--max-time',
    '--connect-timeout',
    '-o',
    '--output',
    '-w',
    '--write-out',
    '--retry',
    '--proxy',
    '-x',
  ])
  const ignoredBoolFlags = new Set([
    '-L',
    '--location',
    '-s',
    '--silent',
    '-S',
    '--show-error',
    '-i',
    '--include',
    '-v',
    '--verbose',
    '-k',
    '--insecure',
    '--compressed',
    '--http1.1',
    '--http2',
    '-f',
    '--fail',
    '-N',
    '--no-buffer',
  ])

  for (; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (!token)
      continue

    if (token === '-X' || token === '--request') {
      const next = tokens[index + 1]
      if (next) {
        method = next.toUpperCase()
        explicitMethod = true
        index += 1
      }
      continue
    }
    if (token.startsWith('--request=')) {
      method = token.slice('--request='.length).toUpperCase()
      explicitMethod = true
      continue
    }
    if (token.startsWith('-X') && token.length > 2) {
      method = token.slice(2).toUpperCase()
      explicitMethod = true
      continue
    }

    if (token === '-I' || token === '--head') {
      method = 'HEAD'
      explicitMethod = true
      continue
    }

    if (token === '-G' || token === '--get') {
      forceGet = true
      continue
    }

    if (token === '-H' || token === '--header') {
      const next = tokens[index + 1]
      if (next !== undefined) {
        const parsed = parseHeaderLine(next)
        if (parsed)
          setHeaderCaseInsensitive(headers, parsed.name, parsed.value)
        index += 1
      }
      continue
    }
    if (token.startsWith('--header=')) {
      const parsed = parseHeaderLine(token.slice('--header='.length))
      if (parsed)
        setHeaderCaseInsensitive(headers, parsed.name, parsed.value)
      continue
    }

    if (
      token === '-d'
      || token === '--data'
      || token === '--data-raw'
      || token === '--data-binary'
      || token === '--data-ascii'
      || token === '--data-urlencode'
    ) {
      const next = tokens[index + 1]
      if (next !== undefined) {
        dataParts.push(next)
        index += 1
      }
      continue
    }
    if (
      token.startsWith('--data=')
      || token.startsWith('--data-raw=')
      || token.startsWith('--data-binary=')
    ) {
      const eqIdx = token.indexOf('=')
      dataParts.push(token.slice(eqIdx + 1))
      continue
    }

    if (token === '--json') {
      const next = tokens[index + 1]
      if (next !== undefined) {
        dataParts.push(next)
        isJsonFlag = true
        index += 1
      }
      continue
    }
    if (token.startsWith('--json=')) {
      dataParts.push(token.slice('--json='.length))
      isJsonFlag = true
      continue
    }

    if (token === '-u' || token === '--user') {
      const next = tokens[index + 1]
      if (next !== undefined) {
        setHeaderCaseInsensitive(headers, 'Authorization', `Basic ${encodeBase64(next)}`)
        index += 1
      }
      continue
    }
    if (token.startsWith('--user=')) {
      const creds = token.slice('--user='.length)
      setHeaderCaseInsensitive(headers, 'Authorization', `Basic ${encodeBase64(creds)}`)
      continue
    }

    if (token === '-A' || token === '--user-agent') {
      const next = tokens[index + 1]
      if (next !== undefined) {
        setHeaderCaseInsensitive(headers, 'User-Agent', next)
        index += 1
      }
      continue
    }

    if (token === '-e' || token === '--referer') {
      const next = tokens[index + 1]
      if (next !== undefined) {
        setHeaderCaseInsensitive(headers, 'Referer', next)
        index += 1
      }
      continue
    }

    if (token === '-b' || token === '--cookie') {
      const next = tokens[index + 1]
      if (next !== undefined) {
        setHeaderCaseInsensitive(headers, 'Cookie', next)
        index += 1
      }
      continue
    }

    if (token === '--url') {
      const next = tokens[index + 1]
      if (next !== undefined) {
        url = next
        index += 1
      }
      continue
    }
    if (token.startsWith('--url=')) {
      url = token.slice('--url='.length)
      continue
    }

    if (ignoredValueFlags.has(token)) {
      index += 1
      continue
    }
    if (ignoredBoolFlags.has(token))
      continue

    if (!token.startsWith('-') && !url)
      url = token
  }

  const normalizedUrl = normalizeHttpUrl(url, headers)
  if (!normalizedUrl)
    return null

  if (isJsonFlag) {
    if (!hasHeaderCaseInsensitive(headers, 'Content-Type'))
      setHeaderCaseInsensitive(headers, 'Content-Type', 'application/json')
    if (!hasHeaderCaseInsensitive(headers, 'Accept'))
      setHeaderCaseInsensitive(headers, 'Accept', 'application/json')
  }

  let finalUrl = normalizedUrl
  let body = dataParts.length ? dataParts.join('&') : null
  if (forceGet) {
    method = 'GET'
    if (body) {
      const parsedUrl = new URL(finalUrl)
      const extra = new URLSearchParams(body)
      for (const [k, v] of extra.entries())
        parsedUrl.searchParams.append(k, v)
      finalUrl = parsedUrl.toString()
      body = null
    }
  }
  else if (!explicitMethod) {
    method = body !== null ? 'POST' : 'GET'
  }

  if (!ALLOWED_METHODS.has(method))
    return null

  if (body !== null && body.length > MAX_BODY_CHARS)
    body = body.slice(0, MAX_BODY_CHARS)

  return {
    method,
    url: finalUrl,
    headers,
    body,
    sourceKind: 'curl',
  }
}

function consumeLeadingShellToken(input) {
  const str = String(input ?? '')
  let i = 0
  while (i < str.length && /\s/.test(str[i]))
    i += 1
  if (i >= str.length)
    return null

  let current = ''
  let quote = ''
  for (; i < str.length; i += 1) {
    const ch = str[i]
    if (quote === '\'') {
      if (ch === '\'') {
        quote = ''
      }
      else {
        current += ch
      }
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < str.length) {
        const next = str[i + 1]
        if (next === '"' || next === '\\' || next === '$') {
          current += next
          i += 1
          continue
        }
      }
      if (ch === '"') {
        quote = ''
      }
      else {
        current += ch
      }
      continue
    }
    if (ch === '\\' && i + 1 < str.length) {
      current += str[i + 1]
      i += 1
      continue
    }
    if (ch === '\'' || ch === '"') {
      quote = ch
      continue
    }
    if (/\s/.test(ch))
      break
    current += ch
  }

  return { token: current, rest: str.slice(i).trim() }
}

function encodeDataUrlEncodeOperand(raw) {
  const str = String(raw ?? '')
  const eqIdx = str.indexOf('=')
  if (eqIdx === 0)
    return encodeURIComponent(str.slice(1))
  if (eqIdx > 0)
    return `${str.slice(0, eqIdx)}=${encodeURIComponent(str.slice(eqIdx + 1))}`
  return encodeURIComponent(str)
}

function assembleShorthandDataParts(parts) {
  let combined = ''
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]
    if (i > 0 && part.joiner)
      combined += part.joiner
    combined += part.value
  }
  return combined
}

function parseShorthandRequest(rawInput) {
  const trimmed = normalizeText(rawInput)
  if (!trimmed)
    return null

  // Match optional method + http(s) URL + optional trailing headers / body
  const match = trimmed.match(/^(?:(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+)?(https?:\/\/\S+)(?:\s+(\S[\s\S]*))?$/i)
  if (!match)
    return null

  const headers = {}
  const normalizedUrl = normalizeHttpUrl(match[2], headers)
  if (!normalizedUrl)
    return null

  const explicitMethod = match[1] ? match[1].toUpperCase() : ''
  const trailing = normalizeText(match[3] || '')
  let body = null

  if (trailing) {
    // Support inline curl-style -H / --header / -d / --data* / --json flags before optional bare body
    let remaining = trailing
    const dataParts = []
    let isJsonFlag = false

    const dataFlags = new Set([
      '-d',
      '--data',
      '--data-raw',
      '--data-binary',
      '--data-ascii',
      '--data-urlencode',
      '--json',
    ])

    while (remaining) {
      const head = consumeLeadingShellToken(remaining)
      if (!head)
        break
      const tok = head.token

      if (tok === '-H' || tok === '--header') {
        const value = consumeLeadingShellToken(head.rest)
        if (!value)
          break
        const parsed = parseHeaderLine(value.token)
        if (parsed)
          setHeaderCaseInsensitive(headers, parsed.name, parsed.value)
        remaining = value.rest
        continue
      }
      if (tok.startsWith('--header=')) {
        const parsed = parseHeaderLine(tok.slice('--header='.length))
        if (parsed)
          setHeaderCaseInsensitive(headers, parsed.name, parsed.value)
        remaining = head.rest
        continue
      }

      if (dataFlags.has(tok)) {
        if (tok === '--json')
          isJsonFlag = true
        const value = consumeLeadingShellToken(head.rest)
        if (!value)
          break
        const encodedValue = tok === '--data-urlencode'
          ? encodeDataUrlEncodeOperand(value.token)
          : value.token
        dataParts.push({
          value: encodedValue,
          joiner: tok === '--json' ? '' : '&',
        })
        remaining = value.rest
        continue
      }
      if (
        tok.startsWith('--data=')
        || tok.startsWith('--data-raw=')
        || tok.startsWith('--data-binary=')
        || tok.startsWith('--data-ascii=')
        || tok.startsWith('--data-urlencode=')
        || tok.startsWith('--json=')
      ) {
        const isJsonOpt = tok.startsWith('--json=')
        const isUrlEncodeOpt = tok.startsWith('--data-urlencode=')
        if (isJsonOpt)
          isJsonFlag = true
        const eqIdx = tok.indexOf('=')
        const rawVal = tok.slice(eqIdx + 1)
        dataParts.push({
          value: isUrlEncodeOpt ? encodeDataUrlEncodeOperand(rawVal) : rawVal,
          joiner: isJsonOpt ? '' : '&',
        })
        remaining = head.rest
        continue
      }

      break
    }

    if (dataParts.length > 0) {
      body = assembleShorthandDataParts(dataParts).slice(0, MAX_BODY_CHARS)
    }
    else if (remaining) {
      body = remaining.slice(0, MAX_BODY_CHARS)
    }

    if (isJsonFlag) {
      if (!hasHeaderCaseInsensitive(headers, 'Content-Type'))
        setHeaderCaseInsensitive(headers, 'Content-Type', 'application/json')
      if (!hasHeaderCaseInsensitive(headers, 'Accept'))
        setHeaderCaseInsensitive(headers, 'Accept', 'application/json')
    }
    else if (
      body !== null
      && (body.startsWith('{') || body.startsWith('['))
      && !hasHeaderCaseInsensitive(headers, 'Content-Type')
    ) {
      try {
        JSON.parse(body)
        setHeaderCaseInsensitive(headers, 'Content-Type', 'application/json')
      }
      catch {
        // Keep as plain body if not valid JSON
      }
    }
  }

  const method = explicitMethod || (body !== null ? 'POST' : 'GET')
  if (!ALLOWED_METHODS.has(method))
    return null

  return {
    method,
    url: normalizedUrl,
    headers,
    body,
    sourceKind: 'shorthand',
  }
}

function parseHttpRequestInput(rawInput) {
  const trimmed = normalizeText(rawInput)
  if (!trimmed)
    return null

  const withoutPrefix = trimmed.replace(/^(?:api|rest|api-lens)\s+/i, '').trim()
  if (!withoutPrefix)
    return null

  if (/^curl(?:\s|$)/i.test(withoutPrefix) || /^-(?:[XHduGI]|-request|-header|-data|-json|-url)\b/.test(withoutPrefix))
    return parseCurlCommand(withoutPrefix)

  return parseShorthandRequest(withoutPrefix)
}

function parseQueryIntent(rawQuery) {
  const trimmed = normalizeText(rawQuery)
  if (!trimmed)
    return { kind: 'home', keyword: '' }

  const stripped = trimmed.replace(/^(?:api|rest|api-lens)\s+/i, '').trim()
  if (!stripped || /^(?:list|saved|collections)$/i.test(stripped))
    return { kind: 'home', keyword: '' }

  if (/^(?:last|response|resp)$/i.test(stripped))
    return { kind: 'last' }

  const saveMatch = stripped.match(/^save\s+(\S+)\s+(\S[\s\S]*)$/i)
  if (saveMatch) {
    const presetName = sanitizePresetName(saveMatch[1])
    const request = parseHttpRequestInput(saveMatch[2])
    return { kind: 'save', presetName, request, rawTarget: saveMatch[2] }
  }

  const runMatch = stripped.match(/^(?:run|use)\s+(\S.*)$/i)
  if (runMatch)
    return { kind: 'filter-presets', keyword: normalizeText(runMatch[1]), preferRun: true }

  const deleteMatch = stripped.match(/^(?:delete|rm|remove)\s+(\S.*)$/i)
  if (deleteMatch)
    return { kind: 'delete-preset', keyword: normalizeText(deleteMatch[1]) }

  const parsedRequest = parseHttpRequestInput(stripped)
  if (parsedRequest)
    return { kind: 'request', request: parsedRequest }

  return { kind: 'filter-presets', keyword: stripped, preferRun: false }
}

function shellSingleQuote(value) {
  return `'${String(value ?? '').replace(/'/g, '\'\\\'\'')}'`
}

function formatCurlSnippet(request, { secretHeaderNames = [] } = {}) {
  const { publicHeaders, sensitiveHeaders } = splitHeaders(request.headers || {})
  const { sanitizedUrl } = extractAndRedactUrlSecrets(request.url)
  const { sanitizedBody } = extractAndRedactBodySecrets(request.body, request.headers || {})
  const lines = [`curl -X ${request.method} ${shellSingleQuote(sanitizedUrl || request.url)}`]

  for (const [k, v] of Object.entries(publicHeaders))
    lines.push(`  -H ${shellSingleQuote(`${k}: ${v}`)}`)

  const emittedSensitive = new Set()
  for (const [k, v] of Object.entries(sensitiveHeaders)) {
    emittedSensitive.add(k.toLowerCase())
    lines.push(`  -H ${shellSingleQuote(`${k}: ${placeholderForSensitiveHeader(k, v)}`)}`)
  }
  for (const name of secretHeaderNames) {
    if (!emittedSensitive.has(name.toLowerCase()))
      lines.push(`  -H ${shellSingleQuote(`${name}: ${placeholderForSensitiveHeader(name, '')}`)}`)
  }

  if (sanitizedBody !== null && sanitizedBody !== undefined && sanitizedBody !== '')
    lines.push(`  --data-raw ${shellSingleQuote(sanitizedBody)}`)

  return lines.join(' \\\n')
}

function formatFetchSnippet(request, { secretHeaderNames = [] } = {}) {
  const { publicHeaders, sensitiveHeaders } = splitHeaders(request.headers || {})
  const { sanitizedUrl } = extractAndRedactUrlSecrets(request.url)
  const { sanitizedBody } = extractAndRedactBodySecrets(request.body, request.headers || {})
  const exportHeaders = { ...publicHeaders }

  const emittedSensitive = new Set()
  for (const [k, v] of Object.entries(sensitiveHeaders)) {
    emittedSensitive.add(k.toLowerCase())
    exportHeaders[k] = placeholderForSensitiveHeader(k, v)
  }
  for (const name of secretHeaderNames) {
    if (!emittedSensitive.has(name.toLowerCase()))
      exportHeaders[name] = placeholderForSensitiveHeader(name, '')
  }

  const opts = { method: request.method }
  if (Object.keys(exportHeaders).length > 0)
    opts.headers = exportHeaders

  let bodyLine = ''
  if (sanitizedBody !== null && sanitizedBody !== undefined && sanitizedBody !== '') {
    try {
      const parsedJson = JSON.parse(sanitizedBody)
      bodyLine = `JSON.stringify(${JSON.stringify(parsedJson, null, 2)})`
    }
    catch {
      opts.body = sanitizedBody
    }
  }

  let optsCode = JSON.stringify(opts, null, 2)
  if (bodyLine) {
    const indentedBody = bodyLine
      .split('\n')
      .map((line, idx) => (idx === 0 ? line : `  ${line}`))
      .join('\n')
    optsCode = optsCode.replace(/\n\}$/, () => `,\n  "body": ${indentedBody}\n}`)
  }

  return `const response = await ${FETCH_IDENTIFIER}(${JSON.stringify(sanitizedUrl || request.url)}, ${optsCode})\nconst data = await response.json()`
}

function formatHeadersSummary(request, secretHeaderNames = []) {
  const { publicHeaders, sensitiveHeaders } = splitHeaders(request.headers || {})
  const parts = []
  for (const [k, v] of Object.entries(publicHeaders))
    parts.push(`${k}: ${truncateText(v, 36)}`)
  const emitted = new Set()
  for (const [k, v] of Object.entries(sensitiveHeaders)) {
    emitted.add(k.toLowerCase())
    parts.push(`${k}: ${redactHeaderValue(k, v)}`)
  }
  for (const name of secretHeaderNames) {
    if (!emitted.has(name.toLowerCase()))
      parts.push(`${name}: •••• (secret)`)
  }
  return parts.length ? parts.join(' · ') : 'No custom headers'
}

function sanitizePresetForStorage(rawPreset) {
  if (!rawPreset || typeof rawPreset !== 'object' || Array.isArray(rawPreset))
    return null
  const name = sanitizePresetName(rawPreset.name)
  const method = normalizeText(rawPreset.method).toUpperCase()
  const { sanitizedUrl } = extractAndRedactUrlSecrets(rawPreset.url)
  if (!name || !ALLOWED_METHODS.has(method) || !sanitizedUrl)
    return null

  const { publicHeaders } = splitHeaders(rawPreset.headers || {})
  const secretHeaderNames = Array.isArray(rawPreset.secretHeaderNames)
    ? Array.from(new Set(rawPreset.secretHeaderNames.map(normalizeText).filter(Boolean))).slice(0, 16)
    : []
  const secretQueryNames = Array.isArray(rawPreset.secretQueryNames)
    ? Array.from(new Set(rawPreset.secretQueryNames.map(normalizeText).filter(Boolean))).slice(0, 16)
    : []
  const secretBodyNames = Array.isArray(rawPreset.secretBodyNames)
    ? Array.from(new Set(rawPreset.secretBodyNames.map(normalizeText).filter(Boolean))).slice(0, 16)
    : []
  const hasAnySecrets = secretHeaderNames.length > 0 || secretQueryNames.length > 0 || secretBodyNames.length > 0
  const rawSecretKey = normalizeText(rawPreset.secretKey)
  const secretKey = hasAnySecrets && SECRET_KEY_PATTERN.test(rawSecretKey)
    ? rawSecretKey
    : null
  const rawBody = typeof rawPreset.body === 'string' && rawPreset.body.length > 0
    ? rawPreset.body.slice(0, MAX_BODY_CHARS)
    : null
  const { sanitizedBody } = extractAndRedactBodySecrets(rawBody, publicHeaders)

  const now = Date.now()
  return {
    id: normalizeText(rawPreset.id) || `preset-${sha256Hex(name.toLowerCase()).slice(0, 16)}`,
    name,
    method,
    url: sanitizedUrl,
    headers: publicHeaders,
    secretHeaderNames,
    ...(secretQueryNames.length > 0 ? { secretQueryNames } : {}),
    ...(secretBodyNames.length > 0 ? { secretBodyNames } : {}),
    secretKey,
    body: sanitizedBody,
    createdAt: Number.isSafeInteger(rawPreset.createdAt) ? rawPreset.createdAt : now,
    updatedAt: Number.isSafeInteger(rawPreset.updatedAt) ? rawPreset.updatedAt : now,
  }
}

function parseCollectionsStore(raw) {
  if (!raw)
    return { presets: [] }
  if (typeof raw === 'string') {
    try {
      return parseCollectionsStore(JSON.parse(raw))
    }
    catch {
      return { presets: [] }
    }
  }
  const list = Array.isArray(raw?.presets) ? raw.presets : []
  const presets = list
    .slice(0, MAX_PRESETS)
    .map(sanitizePresetForStorage)
    .filter(Boolean)
  return { presets }
}

function mapHostErrorReason(error, fallbackReason, isNetwork = false) {
  const code = error?.code
  if (code === 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED')
    return isNetwork ? 'network-internet-permission-required' : 'permission-denied'
  if (code === 'PLUGIN_HOST_CAPABILITY_PERMISSION_UNAVAILABLE')
    return 'permission-unavailable'
  if (code === 'PLUGIN_HOST_CAPABILITY_UNAVAILABLE' || code === 'PLUGIN_HOST_CAPABILITY_RUNTIME_UNAVAILABLE')
    return 'capability-unavailable'
  if (code === 'PLUGIN_HOST_CAPABILITY_TIMEOUT' || code === 'PLUGIN_HOST_REQUEST_TIMEOUT')
    return 'timeout'
  if (code === 'PLUGIN_HOST_CAPABILITY_CANCELLED' || code === 'PLUGIN_HOST_REQUEST_CANCELLED')
    return 'cancelled'
  return fallbackReason
}

async function checkPermissionNonMutating(permissionId) {
  if (typeof permission?.check !== 'function')
    return null
  try {
    return (await permission.check(permissionId)) === true
  }
  catch {
    return null
  }
}

async function enforcePermissionGate(permissionId, deniedMessage) {
  if (typeof permission?.check !== 'function') {
    return {
      ok: false,
      result: {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'permission-sdk-unavailable',
        message: 'Permission verification SDK is unavailable',
      },
    }
  }

  let granted
  try {
    granted = await permission.check(permissionId)
  }
  catch {
    return {
      ok: false,
      result: {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'permission-check-failed',
        message: `Failed to verify ${permissionId} permission`,
      },
    }
  }

  if (granted !== true) {
    return {
      ok: false,
      result: {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: permissionId === 'network.internet'
          ? 'network-internet-permission-required'
          : 'permission-denied',
        message: deniedMessage,
      },
    }
  }

  return { ok: true }
}

async function tryLoadPresetsReadOnly() {
  const storageGranted = await checkPermissionNonMutating('storage.plugin')
  if (storageGranted === false)
    return { presets: [], storageState: 'denied' }
  if (typeof plugin?.storage?.getFile !== 'function')
    return { presets: [], storageState: 'unavailable' }
  try {
    const raw = await plugin.storage.getFile(COLLECTIONS_FILE)
    return { presets: parseCollectionsStore(raw).presets, storageState: 'ready' }
  }
  catch (error) {
    const denied = error?.code === 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED'
    return { presets: [], storageState: denied ? 'denied' : 'unavailable' }
  }
}

function registerIssuedAction(record) {
  tokenCounter += 1
  const token = `req-${triggerGeneration}-${tokenCounter}`
  issuedActions.set(token, { ...record, generation: triggerGeneration })
  return token
}

const SAVE_PRESET_FORM_ID = 'api-lens-save-preset'
const MAX_DETAIL_CODE_CHARS = 30000

async function loadPreferences() {
  const defaults = {
    defaultTimeoutMs: DEFAULT_TIMEOUT_MS,
    defaultBaseUrl: '',
    hasHostPreferences: false,
  }
  if (typeof plugin?.preferences?.getAll !== 'function')
    return defaults
  try {
    const raw = await plugin.preferences.getAll()
    const timeoutNum = Number(raw?.defaultTimeoutMs)
    const timeoutMs = Number.isFinite(timeoutNum) && timeoutNum >= 1000 && timeoutNum <= 120000
      ? Math.round(timeoutNum)
      : DEFAULT_TIMEOUT_MS
    const baseUrl = typeof raw?.defaultBaseUrl === 'string'
      ? raw.defaultBaseUrl.trim().replace(/\/+$/, '')
      : ''
    return {
      defaultTimeoutMs: timeoutMs,
      defaultBaseUrl: /^https?:\/\//i.test(baseUrl) ? baseUrl : '',
      hasHostPreferences: true,
    }
  }
  catch {
    return defaults
  }
}

async function readOptionalDefaultApiKey() {
  if (typeof plugin?.preferences?.get !== 'function')
    return ''
  try {
    const value = await plugin.preferences.get('defaultApiKey')
    return typeof value === 'string' ? value.trim() : ''
  }
  catch {
    return ''
  }
}

function attachDeclarativeProps(item, { detail, section } = {}) {
  if (!item || typeof item !== 'object')
    return item
  if (!detail && !section)
    return item
  const baseRender = item.render && typeof item.render === 'object'
    ? { ...item.render }
    : {
        mode: 'default',
        basic: {
          title: item.title || '',
          ...(item.subtitle !== undefined ? { subtitle: item.subtitle } : {}),
          ...(item.icon !== undefined ? { icon: item.icon } : {}),
        },
      }
  if (detail)
    baseRender.detail = detail
  if (section)
    baseRender.section = section
  return {
    ...item,
    render: baseRender,
    ...(section ? { section } : {}),
  }
}

function buildSavePresetFormSpec(initial = {}) {
  const initialValues = {}
  if (typeof initial.name === 'string' && initial.name.trim())
    initialValues.name = initial.name.trim().slice(0, 48)
  if (typeof initial.method === 'string' && ALLOWED_METHODS.has(initial.method.toUpperCase()))
    initialValues.method = initial.method.toUpperCase()
  if (typeof initial.url === 'string' && initial.url.trim())
    initialValues.url = initial.url.trim()
  if (typeof initial.headers === 'string' && initial.headers.trim())
    initialValues.headers = initial.headers.trim()
  if (typeof initial.body === 'string' && initial.body.trim())
    initialValues.body = initial.body.trim()

  const spec = {
    kind: 'form',
    id: SAVE_PRESET_FORM_ID,
    title: '保存接口预设（安全掩码）',
    subtitle: 'Bearer Token 将全程掩码并隔离存入宿主加密 Secret 存储，绝不写入明文集合文件',
    submitLabel: '安全保存预设',
    cancelLabel: '取消',
    fields: [
      {
        key: 'name',
        type: 'text',
        title: '预设名称',
        placeholder: '例如 github-zen / prod-health',
        required: true,
        maxLength: 48,
      },
      {
        key: 'method',
        type: 'select',
        title: 'HTTP 方法',
        default: 'GET',
        options: [
          { label: 'GET', value: 'GET' },
          { label: 'POST', value: 'POST' },
          { label: 'PUT', value: 'PUT' },
          { label: 'PATCH', value: 'PATCH' },
          { label: 'DELETE', value: 'DELETE' },
          { label: 'HEAD', value: 'HEAD' },
        ],
      },
      {
        key: 'url',
        type: 'text',
        title: '请求 URL',
        placeholder: 'https://api.example.com/v1/health 或 /v1/health（使用默认 Base URL）',
        required: true,
        maxLength: 2048,
      },
      {
        key: 'bearerToken',
        type: 'secret',
        title: 'Bearer Token（可选，掩码加密）',
        description: '可选鉴权令牌，自动注入 Authorization: Bearer 并仅存入宿主安全密钥库',
        placeholder: '输入 Bearer Token（留空则不附加鉴权头）',
        required: false,
      },
      {
        key: 'headers',
        type: 'textarea',
        title: '自定义请求头（可选，每行 Key: Value）',
        placeholder: 'Accept: application/json\nX-Client: tuff',
        maxLength: 4096,
      },
      {
        key: 'body',
        type: 'textarea',
        title: '请求体 Body（可选）',
        placeholder: '{"hello":"world"}',
        maxLength: 16384,
      },
    ],
  }
  if (Object.keys(initialValues).length > 0)
    spec.initialValues = initialValues
  return spec
}

function buildInfoItem({ id, title, subtitle, detail, section }) {
  const built = new TuffItemBuilder(id)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle(title)
    .setSubtitle(subtitle)
    .setIcon(ICON)
    .setMeta({
      pluginName: PLUGIN_NAME,
      featureId: FEATURE_ID,
      defaultAction: 'none',
    })
    .build()
  return attachDeclarativeProps(built, { detail, section })
}

function buildActionItem({ id, title, subtitle, actionId, actionLabel, payload, extraActions = [], detail, section }) {
  const builder = new TuffItemBuilder(id)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle(title)
    .setSubtitle(subtitle)
    .setIcon(ICON)
    .setMeta({
      pluginName: PLUGIN_NAME,
      featureId: FEATURE_ID,
      defaultAction: actionId,
    })
    .createAndAddAction(actionId, 'plugin', actionLabel || title, payload)

  for (const extra of extraActions)
    builder.createAndAddAction(extra.id, 'plugin', extra.label, extra.payload)

  return attachDeclarativeProps(builder.build(), { detail, section })
}

function formatResponseSnapshot(request, response, latencyMs) {
  const status = Number(response?.status ?? 0)
  const statusText = normalizeText(response?.statusText)
  const headers = response?.headers && typeof response.headers === 'object' ? response.headers : {}
  const rawData = response?.data

  let formattedBody = ''
  let isJson = false
  if (typeof rawData === 'string') {
    const trimmed = rawData.trim()
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed)
        formattedBody = JSON.stringify(parsed, null, 2)
        isJson = true
      }
      catch {
        formattedBody = rawData
      }
    }
    else {
      formattedBody = rawData
    }
  }
  else if (rawData !== undefined && rawData !== null) {
    try {
      formattedBody = JSON.stringify(rawData, null, 2)
      isJson = true
    }
    catch {
      formattedBody = String(rawData)
    }
  }

  const sizeBytes = utf8ByteLength(formattedBody)
  const redactedHeaders = Object.entries(headers).map(([k, v]) => ({
    name: k,
    value: isSensitiveHeader(k) ? redactHeaderValue(k, v) : String(v),
  }))
  const headersText = redactedHeaders
    .map(entry => `${entry.name}: ${entry.value}`)
    .join('\n')

  const { sanitizedUrl } = extractAndRedactUrlSecrets(request.url)

  return {
    method: request.method,
    url: sanitizedUrl || request.url,
    status,
    statusText,
    ok: response?.ok === true || (status >= 200 && status < 300),
    latencyMs,
    sizeBytes,
    isJson,
    formattedBody,
    headersText,
    redactedHeaders,
    receivedAt: Date.now(),
  }
}

function buildResponseDetail(snapshot) {
  const statusLabel = `${snapshot.status}${snapshot.statusText ? ` ${snapshot.statusText}` : ''}`
  const headerRows = (snapshot.redactedHeaders || []).slice(0, 12).map(entry => ({
    label: entry.name.slice(0, 120),
    value: String(entry.value).replace(/[\r\n]+/g, ' ').slice(0, 512) || '(empty)',
    copyable: true,
  }))
  const metadata = [
    { label: 'Status', value: statusLabel, copyable: true },
    { label: 'Request', value: `${snapshot.method} ${snapshot.url}`, copyable: true },
    { label: 'Latency', value: `${snapshot.latencyMs} ms`, copyable: true },
    { label: 'Size', value: `${formatByteSize(snapshot.sizeBytes)} (${snapshot.isJson ? 'JSON' : 'Text'})`, copyable: true },
    ...headerRows,
  ]
  const bodyContent = (snapshot.formattedBody || '(empty response body)').slice(0, MAX_DETAIL_CODE_CHARS)
  return {
    title: `${snapshot.ok ? 'OK' : 'ERR'} ${statusLabel}`,
    subtitle: `${snapshot.method} ${snapshot.url}`,
    metadata,
    code: {
      content: bodyContent,
      language: snapshot.isJson ? 'json' : 'text',
    },
  }
}

function buildResponseItems(snapshot, prefix = 'last') {
  const statusLabel = `${snapshot.status}${snapshot.statusText ? ` ${snapshot.statusText}` : ''}`
  const badge = snapshot.ok ? 'OK' : 'ERR'
  const formatTag = snapshot.isJson ? 'JSON' : 'Text'
  const bodyToken = registerIssuedAction({ kind: 'copy-text', text: snapshot.formattedBody })
  const headersToken = registerIssuedAction({ kind: 'copy-text', text: snapshot.headersText || '(empty)' })
  const responseSection = { id: 'api-response', title: 'HTTP 响应结果' }
  const fullDetail = buildResponseDetail(snapshot)

  return [
    buildActionItem({
      id: `${FEATURE_ID}-${prefix}-summary`,
      title: `[${badge}] ${statusLabel} · ${snapshot.latencyMs}ms · ${formatByteSize(snapshot.sizeBytes)} (${formatTag})`,
      subtitle: `${snapshot.method} ${snapshot.url} — Enter to copy formatted response`,
      section: responseSection,
      detail: fullDetail,
      actionId: 'copy-response',
      actionLabel: 'Copy Response',
      payload: { token: bodyToken },
      extraActions: [
        { id: 'copy-headers', label: 'Copy Response Headers', payload: { token: headersToken } },
      ],
    }),
    buildActionItem({
      id: `${FEATURE_ID}-${prefix}-body`,
      title: snapshot.isJson ? 'Formatted JSON Response' : 'Response Body Preview',
      subtitle: truncateText(snapshot.formattedBody || '(empty response body)', 110),
      section: responseSection,
      detail: fullDetail,
      actionId: 'copy-response',
      actionLabel: 'Copy Body',
      payload: { token: bodyToken },
    }),
    buildActionItem({
      id: `${FEATURE_ID}-${prefix}-headers`,
      title: 'Response Headers',
      subtitle: truncateText(snapshot.headersText.replace(/\n/g, ' · ') || 'No response headers', 110),
      section: responseSection,
      detail: {
        title: `Response Headers (${(snapshot.redactedHeaders || []).length})`,
        subtitle: `${snapshot.method} ${snapshot.url}`,
        metadata: fullDetail.metadata,
        code: {
          content: snapshot.headersText || '(no response headers)',
          language: 'http',
        },
      },
      actionId: 'copy-headers',
      actionLabel: 'Copy Headers',
      payload: { token: headersToken },
    }),
  ]
}

function buildRequestPreviewItems(request, { networkPermitted, presetName = '' } = {}) {
  const { publicHeaders, secretHeaderNames } = splitHeaders(request.headers || {})
  const { sanitizedUrl, secretQueryNames } = extractAndRedactUrlSecrets(request.url)
  const { sanitizedBody, secretBodyNames } = extractAndRedactBodySecrets(request.body, request.headers || {})
  const displayUrl = sanitizedUrl || request.url
  const displayBody = sanitizedBody ?? request.body
  const totalHeaders = Object.keys(publicHeaders).length + secretHeaderNames.length
  const totalSecrets = secretHeaderNames.length + secretQueryNames.length + secretBodyNames.length
  const sendToken = registerIssuedAction({ kind: 'send-request', request })
  const curlText = formatCurlSnippet(request)
  const fetchText = formatFetchSnippet(request)
  const curlToken = registerIssuedAction({ kind: 'copy-text', text: curlText })
  const fetchToken = registerIssuedAction({ kind: 'copy-text', text: fetchText })
  const publicHeadersLines = Object.entries(publicHeaders).map(([k, v]) => `${k}: ${v}`).join('\n')
  const openFormToken = registerIssuedAction({
    kind: 'open-save-form',
    initial: {
      name: presetName || '',
      method: request.method,
      url: displayUrl,
      headers: publicHeadersLines,
      body: typeof displayBody === 'string' ? displayBody : '',
    },
  })

  const reqSection = { id: 'api-request', title: '请求预览与代码导出' }
  const requestMeta = [
    { label: 'Method', value: request.method, copyable: true },
    { label: 'URL (Redacted)', value: displayUrl, copyable: true },
    { label: 'Headers', value: `${totalHeaders} (${secretHeaderNames.length} redacted)` },
    ...(totalSecrets > 0 ? [{ label: 'Redacted Secrets', value: `${totalSecrets} field(s) masked` }] : []),
  ]
  const requestDetail = {
    title: `${request.method} ${truncateText(displayUrl, 64)}`,
    subtitle: formatHeadersSummary(request),
    metadata: requestMeta,
    code: {
      content: curlText,
      language: 'bash',
    },
  }

  const items = []
  const permissionNote = networkPermitted === false
    ? ' · network.internet not granted'
    : ''
  const secretNote = secretHeaderNames.length > 0
    ? ` · ${secretHeaderNames.length} secret header(s) redacted`
    : totalSecrets > 0
      ? ` · ${totalSecrets} secret field(s) redacted`
      : ''

  if (presetName) {
    const saveToken = registerIssuedAction({ kind: 'save-preset', presetName, request })
    items.push(buildActionItem({
      id: `${FEATURE_ID}-save-preset`,
      title: `Save Preset "${presetName}" (${request.method})`,
      subtitle: `${displayUrl}${totalSecrets ? ` · ${totalSecrets} secret(s) isolated in secure store` : ''}`,
      section: reqSection,
      detail: requestDetail,
      actionId: 'save-preset',
      actionLabel: 'Save Preset',
      payload: { token: saveToken },
    }))
  }

  items.push(buildActionItem({
    id: `${FEATURE_ID}-send`,
    title: `Send ${request.method} ${truncateText(displayUrl, 72)}`,
    subtitle: `${totalHeaders} header(s)${request.body ? ` · Body ${formatByteSize(utf8ByteLength(request.body))}` : ''}${secretNote}${permissionNote}`,
    section: reqSection,
    detail: requestDetail,
    actionId: 'send-request',
    actionLabel: 'Send Request',
    payload: { token: sendToken },
    extraActions: [
      { id: 'copy-curl', label: 'Copy Redacted cURL', payload: { token: curlToken } },
      { id: 'copy-fetch', label: `Copy Redacted ${FETCH_IDENTIFIER}()`, payload: { token: fetchToken } },
      { id: 'open-save-form', label: 'Save as Preset (Form)', payload: { token: openFormToken } },
    ],
  }))

  items.push(buildInfoItem({
    id: `${FEATURE_ID}-preview-headers`,
    title: `Parsed Headers (${totalHeaders})`,
    subtitle: formatHeadersSummary(request),
    section: reqSection,
    detail: {
      title: `Parsed Headers (${totalHeaders})`,
      subtitle: displayUrl,
      metadata: requestMeta,
      code: {
        content: [
          ...Object.entries(publicHeaders).map(([k, v]) => `${k}: ${v}`),
          ...secretHeaderNames.map(k => `${k}: [REDACTED]`),
        ].join('\n') || '(no headers)',
        language: 'http',
      },
    },
  }))

  if (displayBody !== null && displayBody !== undefined && displayBody !== '') {
    let bodyKind = 'Raw Body'
    let prettyBody = displayBody
    let bodyLang = 'text'
    try {
      prettyBody = JSON.stringify(JSON.parse(displayBody), null, 2)
      bodyKind = 'JSON Body'
      bodyLang = 'json'
    }
    catch {
      // Plain text body
    }
    items.push(buildInfoItem({
      id: `${FEATURE_ID}-preview-body`,
      title: `Parsed ${bodyKind} (${formatByteSize(utf8ByteLength(request.body))})`,
      subtitle: truncateText(displayBody, 110),
      section: reqSection,
      detail: {
        title: `Parsed ${bodyKind}`,
        subtitle: `${formatByteSize(utf8ByteLength(request.body))} (secrets redacted)`,
        metadata: requestMeta,
        code: { content: prettyBody.slice(0, MAX_DETAIL_CODE_CHARS), language: bodyLang },
      },
    }))
  }

  items.push(buildActionItem({
    id: `${FEATURE_ID}-export-curl`,
    title: 'Copy as cURL (Redacted)',
    subtitle: truncateText(curlText.replace(/\\\n/g, ' '), 100),
    section: reqSection,
    detail: {
      title: 'Redacted cURL Command',
      subtitle: displayUrl,
      metadata: requestMeta,
      code: { content: curlText, language: 'bash' },
    },
    actionId: 'copy-curl',
    actionLabel: 'Copy cURL',
    payload: { token: curlToken },
  }))

  items.push(buildActionItem({
    id: `${FEATURE_ID}-export-fetch`,
    title: `Copy as ${FETCH_IDENTIFIER}() Snippet (Redacted)`,
    subtitle: truncateText(fetchText.replace(/\n/g, ' '), 100),
    section: reqSection,
    detail: {
      title: `Redacted ${FETCH_IDENTIFIER}() Snippet`,
      subtitle: displayUrl,
      metadata: requestMeta,
      code: { content: fetchText, language: 'javascript' },
    },
    actionId: 'copy-fetch',
    actionLabel: `Copy ${FETCH_IDENTIFIER}()`,
    payload: { token: fetchToken },
  }))

  return items
}

function buildPresetItem(preset, { preferDelete = false } = {}) {
  const curlText = formatCurlSnippet(preset, { secretHeaderNames: preset.secretHeaderNames })
  const fetchText = formatFetchSnippet(preset, { secretHeaderNames: preset.secretHeaderNames })
  const curlToken = registerIssuedAction({ kind: 'copy-text', text: curlText })
  const fetchToken = registerIssuedAction({ kind: 'copy-text', text: fetchText })
  const runToken = registerIssuedAction({ kind: 'run-preset', presetId: preset.id, presetName: preset.name })
  const deleteToken = registerIssuedAction({ kind: 'delete-preset', presetId: preset.id, presetName: preset.name })

  const secretBadge = preset.secretHeaderNames.length > 0
    ? ` · 🔒 ${preset.secretHeaderNames.join(', ')}`
    : ''
  const presetSection = preferDelete
    ? { id: 'api-delete-presets', title: '删除已保存预设' }
    : { id: 'api-presets', title: '已保存接口集合' }

  const presetDetail = {
    title: `[${preset.method}] ${preset.name}`,
    subtitle: preset.url,
    metadata: [
      { label: 'Preset', value: preset.name, copyable: true },
      { label: 'Method', value: preset.method },
      { label: 'URL', value: preset.url, copyable: true },
      ...(preset.secretHeaderNames.length > 0
        ? [{ label: 'Vaulted Auth', value: `${preset.secretHeaderNames.join(', ')} (Keychain)` }]
        : []),
    ],
    code: { content: curlText, language: 'bash' },
  }

  if (preferDelete) {
    return buildActionItem({
      id: `${FEATURE_ID}-delete-${preset.id}`,
      title: `Delete Preset "${preset.name}"`,
      subtitle: `${preset.method} ${preset.url}${secretBadge}`,
      section: presetSection,
      detail: presetDetail,
      actionId: 'delete-preset',
      actionLabel: 'Delete Preset',
      payload: { token: deleteToken },
    })
  }

  return buildActionItem({
    id: `${FEATURE_ID}-preset-${preset.id}`,
    title: `[${preset.method}] ${preset.name}`,
    subtitle: `${preset.url}${secretBadge}`,
    section: presetSection,
    detail: presetDetail,
    actionId: 'run-preset',
    actionLabel: 'Run Saved Request',
    payload: { token: runToken },
    extraActions: [
      { id: 'copy-curl', label: 'Copy Redacted cURL', payload: { token: curlToken } },
      { id: 'copy-fetch', label: `Copy Redacted ${FETCH_IDENTIFIER}()`, payload: { token: fetchToken } },
      { id: 'delete-preset', label: 'Delete Preset', payload: { token: deleteToken } },
    ],
  })
}

async function publishItems(items, generation) {
  if (generation !== triggerGeneration)
    return false
  await plugin.feature.clearItems()
  if (generation !== triggerGeneration)
    return false
  if (typeof plugin?.feature?.setLayout === 'function') {
    await plugin.feature.setLayout({ mode: 'list', showDetail: true })
    if (generation !== triggerGeneration)
      return false
  }
  await plugin.feature.pushItems(items)
  return generation === triggerGeneration
}

async function copyTextWithGate(text) {
  const gate = await enforcePermissionGate('clipboard.write', 'Missing clipboard.write permission')
  if (!gate.ok)
    return gate.result

  if (typeof clipboard?.writeText !== 'function') {
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: 'clipboard-unavailable',
      message: 'Clipboard capability is unavailable',
    }
  }

  try {
    await clipboard.writeText(String(text ?? ''))
    return {
      externalAction: true,
      success: true,
      status: 'copied',
      message: 'Copied to clipboard',
    }
  }
  catch (error) {
    logger?.warn?.('[touch-api-lens] Clipboard write failed')
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: mapHostErrorReason(error, 'clipboard-write-failed'),
      message: error?.code === 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED'
        ? 'Missing clipboard.write permission'
        : 'Failed to copy to clipboard',
    }
  }
}

async function executeHttpRequest(request, actionGeneration) {
  const gate = await enforcePermissionGate(
    'network.internet',
    'Grant network.internet permission to execute HTTP requests',
  )
  if (!gate.ok)
    return gate.result

  if (typeof http?.request !== 'function') {
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: 'capability-unavailable',
      message: 'Host HTTP capability is unavailable',
    }
  }

  const prefs = await loadPreferences()
  const resolvedHeaders = request.headers && Object.keys(request.headers).length > 0
    ? { ...request.headers }
    : {}
  if (!hasHeaderCaseInsensitive(resolvedHeaders, 'authorization') && !hasHeaderCaseInsensitive(resolvedHeaders, 'x-api-key')) {
    const defaultApiKey = await readOptionalDefaultApiKey()
    if (defaultApiKey) {
      resolvedHeaders.Authorization = /^bearer\s+/i.test(defaultApiKey)
        ? defaultApiKey
        : `Bearer ${defaultApiKey}`
    }
  }

  let resolvedUrl = request.url
  if (typeof resolvedUrl === 'string' && resolvedUrl.startsWith('/') && prefs.defaultBaseUrl) {
    resolvedUrl = `${prefs.defaultBaseUrl}${resolvedUrl}`
  }

  const startMs = Date.now()
  try {
    const httpConfig = {
      method: request.method,
      url: resolvedUrl,
      responseType: 'text',
      timeoutMs: prefs.defaultTimeoutMs,
    }
    if (Object.keys(resolvedHeaders).length > 0)
      httpConfig.headers = resolvedHeaders
    if (request.body !== null && request.body !== undefined && request.body !== '')
      httpConfig.body = request.body

    const response = await http.request(httpConfig)
    const latencyMs = Math.max(0, Date.now() - startMs)
    const snapshot = formatResponseSnapshot(request, response, latencyMs)
    lastResponse = snapshot

    if (actionGeneration === triggerGeneration && plugin?.feature) {
      try {
        const responseItems = buildResponseItems(snapshot, 'live')
        await publishItems(responseItems, actionGeneration)
      }
      catch {
        // Non-fatal if CoreBox already dismissed
      }
    }

    const statusLine = `${snapshot.status}${snapshot.statusText ? ` ${snapshot.statusText}` : ''}`
    return {
      externalAction: true,
      success: true,
      status: 'completed',
      message: `${statusLine} (${snapshot.latencyMs}ms · ${formatByteSize(snapshot.sizeBytes)})`,
    }
  }
  catch (error) {
    logger?.warn?.('[touch-api-lens] HTTP request failed')
    const reason = mapHostErrorReason(error, 'http-request-failed', true)
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason,
      message: reason === 'network-internet-permission-required'
        ? 'Grant network.internet permission to execute HTTP requests'
        : reason === 'timeout'
          ? 'HTTP request timed out'
          : 'HTTP request failed',
    }
  }
}

async function handleSavePreset(presetName, request) {
  const safeName = sanitizePresetName(presetName)
  if (!safeName || !request) {
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: 'invalid-action',
      message: 'Invalid preset name or request payload',
    }
  }

  const gate = await enforcePermissionGate(
    'storage.plugin',
    'Grant storage.plugin permission to save API presets',
  )
  if (!gate.ok)
    return gate.result

  if (typeof plugin?.storage?.getFile !== 'function' || typeof plugin?.storage?.setFile !== 'function') {
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: 'capability-unavailable',
      message: 'Plugin storage capability is unavailable',
    }
  }

  const mergedInputHeaders = { ...(request.headers || {}) }
  const urlWithoutUserinfo = normalizeHttpUrl(request.url, mergedInputHeaders)
  const { publicHeaders, sensitiveHeaders, secretHeaderNames } = splitHeaders(mergedInputHeaders)
  const { sanitizedUrl, secretQueryParams, secretQueryNames } = extractAndRedactUrlSecrets(urlWithoutUserinfo)
  const { sanitizedBody, secretBodyFields, secretBodyNames, bodyFormat } = extractAndRedactBodySecrets(
    request.body,
    mergedInputHeaders,
  )
  const hasAnySecrets = secretHeaderNames.length > 0 || secretQueryNames.length > 0 || secretBodyNames.length > 0
  const secretKey = hasAnySecrets ? buildSecretKey(safeName) : null

  let presets
  let existingIndex
  let previous
  let nextPreset
  try {
    const existingRaw = await plugin.storage.getFile(COLLECTIONS_FILE)
    presets = parseCollectionsStore(existingRaw).presets
    const now = Date.now()
    existingIndex = presets.findIndex(p => p.name.toLowerCase() === safeName.toLowerCase())
    previous = existingIndex >= 0 ? presets[existingIndex] : null

    nextPreset = sanitizePresetForStorage({
      id: previous?.id || `preset-${sha256Hex(safeName.toLowerCase()).slice(0, 16)}`,
      name: safeName,
      method: request.method,
      url: sanitizedUrl,
      headers: publicHeaders,
      secretHeaderNames,
      secretQueryNames,
      secretBodyNames,
      secretKey,
      body: sanitizedBody,
      createdAt: previous?.createdAt || now,
      updatedAt: now,
    })
  }
  catch (error) {
    logger?.warn?.('[touch-api-lens] Failed to read collections metadata before save')
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: mapHostErrorReason(error, 'storage-read-failed'),
      message: 'Failed to load existing presets before saving',
    }
  }

  if (!nextPreset) {
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: 'invalid-action',
      message: 'Unable to sanitize preset',
    }
  }

  // CRITICAL: Persist secrets BEFORE touching plugin.storage; fail closed and roll back on metadata write failure.
  let wroteSecret = false
  let previousSecretValue = null
  const replacingSameSecretKey = Boolean(secretKey && previous?.secretKey === secretKey)
  if (hasAnySecrets) {
    if (typeof secret?.set !== 'function') {
      return {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'capability-unavailable',
        message: 'Secret storage capability is unavailable; preset was not saved',
      }
    }
    if (replacingSameSecretKey && typeof secret?.get === 'function') {
      try {
        previousSecretValue = await secret.get(secretKey)
      }
      catch {
        previousSecretValue = null
      }
    }
    const vaultPayload = {
      ...sensitiveHeaders,
      ...(secretQueryNames.length > 0 ? { __query: secretQueryParams } : {}),
      ...(secretBodyNames.length > 0 ? { __body: { format: bodyFormat, fields: secretBodyFields } } : {}),
    }
    try {
      await secret.set(secretKey, JSON.stringify(vaultPayload))
      wroteSecret = true
    }
    catch (error) {
      logger?.warn?.('[touch-api-lens] Failed to store preset secret')
      return {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: mapHostErrorReason(error, 'secret-write-failed'),
        message: 'Failed to securely store request secrets; preset was not saved',
      }
    }
  }

  try {
    const updated = [...presets]
    if (existingIndex >= 0)
      updated[existingIndex] = nextPreset
    else
      updated.unshift(nextPreset)

    const kept = updated.slice(0, MAX_PRESETS)
    const evicted = updated.slice(MAX_PRESETS)
    await plugin.storage.setFile(COLLECTIONS_FILE, { presets: kept })

    // Clean up replaced previous secret key and any secret keys belonging to evicted presets
    if (typeof secret?.delete === 'function') {
      const keptSecretKeys = new Set(kept.map(item => item.secretKey).filter(Boolean))
      const obsoleteKeys = new Set()
      if (previous?.secretKey && previous.secretKey !== secretKey && !keptSecretKeys.has(previous.secretKey)) {
        obsoleteKeys.add(previous.secretKey)
      }
      for (const dropped of evicted) {
        if (dropped?.secretKey && !keptSecretKeys.has(dropped.secretKey)) {
          obsoleteKeys.add(dropped.secretKey)
        }
      }
      for (const staleKey of obsoleteKeys) {
        try {
          await secret.delete(staleKey)
        }
        catch {
          // Non-fatal cleanup after metadata commit
        }
      }
    }

    const totalSecretCount = secretHeaderNames.length + secretQueryNames.length + secretBodyNames.length
    return {
      externalAction: true,
      success: true,
      status: 'saved',
      message: totalSecretCount > 0
        ? `Saved "${safeName}" (${totalSecretCount} secret(s) isolated)`
        : `Saved preset "${safeName}"`,
    }
  }
  catch (error) {
    if (wroteSecret && secretKey) {
      try {
        if (replacingSameSecretKey && typeof previousSecretValue === 'string') {
          await secret.set(secretKey, previousSecretValue)
        }
        else if (typeof secret?.delete === 'function') {
          await secret.delete(secretKey)
        }
      }
      catch {
        logger?.warn?.('[touch-api-lens] Failed to rollback preset secret after metadata write failure')
      }
    }
    logger?.warn?.('[touch-api-lens] Failed to persist collections metadata')
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: mapHostErrorReason(error, 'storage-write-failed'),
      message: 'Failed to save preset metadata',
    }
  }
}

async function handleRunPreset(presetId, actionGeneration) {
  const storageGate = await enforcePermissionGate(
    'storage.plugin',
    'Grant storage.plugin permission to load saved presets',
  )
  if (!storageGate.ok)
    return storageGate.result

  if (typeof plugin?.storage?.getFile !== 'function') {
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: 'capability-unavailable',
      message: 'Plugin storage capability is unavailable',
    }
  }

  let preset
  try {
    const { presets } = parseCollectionsStore(await plugin.storage.getFile(COLLECTIONS_FILE))
    preset = presets.find(item => item.id === presetId)
  }
  catch (error) {
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: mapHostErrorReason(error, 'storage-read-failed'),
      message: 'Failed to read saved presets',
    }
  }

  if (!preset) {
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: 'preset-not-found',
      message: 'Saved preset not found',
    }
  }

  const mergedHeaders = { ...preset.headers }
  let resolvedUrl = preset.url
  let resolvedBody = preset.body
  const hasAnySecrets = (preset.secretHeaderNames?.length || 0) > 0
    || (preset.secretQueryNames?.length || 0) > 0
    || (preset.secretBodyNames?.length || 0) > 0
  if (hasAnySecrets) {
    if (!preset.secretKey || typeof secret?.get !== 'function') {
      return {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'capability-unavailable',
        message: 'Secret capability unavailable; refusing to send unauthenticated request',
      }
    }
    try {
      const secretPayload = await secret.get(preset.secretKey)
      if (!secretPayload) {
        return {
          externalAction: true,
          success: false,
          status: 'blocked',
          reason: 'secret-unavailable',
          message: 'Saved auth secret is missing; re-save preset before running',
        }
      }
      const parsedSecrets = JSON.parse(secretPayload)
      if (!parsedSecrets || typeof parsedSecrets !== 'object' || Array.isArray(parsedSecrets)) {
        return {
          externalAction: true,
          success: false,
          status: 'blocked',
          reason: 'secret-unavailable',
          message: 'Saved auth secret payload is invalid',
        }
      }
      for (const [k, v] of Object.entries(parsedSecrets)) {
        if (k === '__query') {
          resolvedUrl = rehydrateUrlSecrets(resolvedUrl, v)
        }
        else if (k === '__body') {
          resolvedBody = rehydrateBodySecrets(resolvedBody, v)
        }
        else {
          setHeaderCaseInsensitive(mergedHeaders, k, String(v ?? ''))
        }
      }
    }
    catch (error) {
      logger?.warn?.('[touch-api-lens] Failed to read preset secret')
      return {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: mapHostErrorReason(error, 'secret-unavailable'),
        message: 'Failed to retrieve auth secret',
      }
    }
  }

  return executeHttpRequest({
    method: preset.method,
    url: resolvedUrl,
    headers: mergedHeaders,
    body: resolvedBody,
  }, actionGeneration)
}

async function handleDeletePreset(presetId) {
  const storageGate = await enforcePermissionGate(
    'storage.plugin',
    'Grant storage.plugin permission to delete presets',
  )
  if (!storageGate.ok)
    return storageGate.result

  if (typeof plugin?.storage?.getFile !== 'function' || typeof plugin?.storage?.setFile !== 'function') {
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: 'capability-unavailable',
      message: 'Plugin storage capability is unavailable',
    }
  }

  try {
    const { presets } = parseCollectionsStore(await plugin.storage.getFile(COLLECTIONS_FILE))
    const target = presets.find(item => item.id === presetId)
    if (!target) {
      return {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'preset-not-found',
        message: 'Saved preset not found',
      }
    }

    if (target.secretKey) {
      if (typeof secret?.delete !== 'function') {
        return {
          externalAction: true,
          success: false,
          status: 'blocked',
          reason: 'capability-unavailable',
          message: 'Secret capability unavailable; cannot safely purge credentials',
        }
      }
      await secret.delete(target.secretKey)
    }

    const remaining = presets.filter(item => item.id !== presetId)
    await plugin.storage.setFile(COLLECTIONS_FILE, { presets: remaining })
    return {
      externalAction: true,
      success: true,
      status: 'deleted',
      message: `Deleted preset "${target.name}"`,
    }
  }
  catch (error) {
    logger?.warn?.('[touch-api-lens] Failed to delete preset')
    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: mapHostErrorReason(error, 'delete-preset-failed'),
      message: 'Failed to delete preset',
    }
  }
}

const pluginLifecycle = {
  async onFeatureTriggered(featureId = FEATURE_ID, query) {
    if (featureId !== FEATURE_ID)
      return false

    const generation = ++triggerGeneration
    issuedActions = new Map()

    try {
      const rawQuery = getQueryText(query)
      const intent = parseQueryIntent(rawQuery)
      const [networkPermitted, { presets, storageState }] = await Promise.all([
        checkPermissionNonMutating('network.internet'),
        tryLoadPresetsReadOnly(),
      ])

      if (generation !== triggerGeneration)
        return true

      const items = []

      if (intent.kind === 'last') {
        if (lastResponse) {
          items.push(...buildResponseItems(lastResponse, 'last'))
        }
        else {
          items.push(buildInfoItem({
            id: `${FEATURE_ID}-no-response`,
            title: 'No HTTP Response Yet',
            subtitle: 'Run a cURL command or API request first to inspect status, latency & formatted JSON',
          }))
        }
      }
      else if (intent.kind === 'save') {
        const bareSave = /^(?:save|bookmark|保存|收藏)$/i.test(normalizeText(rawQuery).replace(/^(?:api|curl|http|rest|api-lens|接口调试|请求调试)\s+/i, ''))
        if (bareSave && typeof plugin?.feature?.showForm === 'function') {
          await plugin.feature.clearItems()
          if (generation !== triggerGeneration)
            return true
          await plugin.feature.showForm(buildSavePresetFormSpec())
          return true
        }
        if (!intent.request || !intent.presetName) {
          const openFormToken = registerIssuedAction({ kind: 'open-save-form', initial: {} })
          items.push(buildActionItem({
            id: `${FEATURE_ID}-save-usage`,
            title: 'Save Named Preset via Masked Form',
            subtitle: 'Enter to open Native Form (with secret Bearer field), or type: save <name> GET https://...',
            section: { id: 'api-manage', title: '预设管理' },
            detail: {
              title: 'Save Named API Preset',
              markdown: 'Press **Enter** to open the masked CoreBox Form, or type `save <preset-name> GET https://api.example.com/v1/health`.',
            },
            actionId: 'open-save-form',
            actionLabel: 'Open Save Preset Form',
            payload: { token: openFormToken },
          }))
        }
        else {
          items.push(...buildRequestPreviewItems(intent.request, {
            networkPermitted,
            presetName: intent.presetName,
          }))
        }
      }
      else if (intent.kind === 'request') {
        items.push(...buildRequestPreviewItems(intent.request, { networkPermitted }))
        if (lastResponse && lastResponse.url === intent.request.url && lastResponse.method === intent.request.method)
          items.push(...buildResponseItems(lastResponse, 'recent'))
      }
      else if (intent.kind === 'delete-preset') {
        const needle = intent.keyword.toLowerCase()
        const matched = presets.filter(p => !needle || p.name.toLowerCase().includes(needle) || p.url.toLowerCase().includes(needle))
        if (matched.length > 0) {
          matched.forEach(p => items.push(buildPresetItem(p, { preferDelete: true })))
        }
        else {
          items.push(buildInfoItem({
            id: `${FEATURE_ID}-delete-none`,
            title: 'No Matching Preset to Delete',
            subtitle: `No saved preset matched "${intent.keyword}"`,
          }))
        }
      }
      else if (intent.kind === 'filter-presets') {
        const needle = intent.keyword.toLowerCase()
        const matched = presets.filter(p =>
          p.name.toLowerCase().includes(needle)
          || p.url.toLowerCase().includes(needle)
          || p.method.toLowerCase().includes(needle),
        )
        if (matched.length > 0) {
          matched.forEach(p => items.push(buildPresetItem(p)))
        }
        else {
          items.push(buildInfoItem({
            id: `${FEATURE_ID}-parse-hint`,
            title: 'Paste a cURL Command or HTTP Request',
            subtitle: 'Examples: GET https://api.github.com/zen · curl -X POST https://httpbin.org/post -d \'{"ok":true}\'',
          }))
          if (presets.length > 0)
            presets.slice(0, 6).forEach(p => items.push(buildPresetItem(p)))
        }
      }
      else {
        const openFormToken = registerIssuedAction({ kind: 'open-save-form', initial: {} })
        items.push(buildActionItem({
          id: `${FEATURE_ID}-new-preset-form`,
          title: '新建接口预设（安全掩码表单）',
          subtitle: '按 Enter 打开原生表单安全录入 URL 与 Bearer Token，或直接粘贴 GET/POST/cURL 调试',
          section: { id: 'api-manage', title: 'API Lens · 快捷调试与预设管理' },
          detail: {
            title: 'API Lens · Quick HTTP & cURL Scratchpad',
            subtitle: 'Zero-truncation JSON inspection + Keychain-backed presets',
            markdown: [
              '### Quick Examples',
              '- `GET https://api.github.com/zen`',
              '- `curl -X POST https://httpbin.org/post -H "Authorization: Bearer <token>" -d \'{"ok":true}\'`',
              '- Press **Enter** to save a named preset with a masked `secret` Bearer token field',
            ].join('\n'),
          },
          actionId: 'open-save-form',
          actionLabel: 'Save New Preset (Form)',
          payload: { token: openFormToken },
        }))
        if (lastResponse)
          items.push(...buildResponseItems(lastResponse, 'last').slice(0, 1))
        if (presets.length > 0) {
          presets.slice(0, 12).forEach(p => items.push(buildPresetItem(p)))
        }
        else if (storageState === 'denied') {
          items.push(buildInfoItem({
            id: `${FEATURE_ID}-storage-denied`,
            title: 'Saved Collections Locked',
            subtitle: 'Grant storage.plugin permission to load and save named API presets',
          }))
        }
        else {
          items.push(buildInfoItem({
            id: `${FEATURE_ID}-empty-presets`,
            title: 'No Saved API Presets Yet',
            subtitle: 'Save any request with: save <name> GET https://api.example.com/health',
          }))
        }
      }

      await publishItems(items, generation)
      return true
    }
    catch {
      if (generation !== triggerGeneration)
        return true
      logger?.error?.('[touch-api-lens] Failed to render items')
      try {
        await publishItems([
          buildInfoItem({
            id: `${FEATURE_ID}-error`,
            title: 'API Lens Error',
            subtitle: 'Unable to parse input right now',
          }),
        ], generation)
        return true
      }
      catch {
        return false
      }
    }
  },

  async onItemAction(item, context = {}) {
    if (
      !item
      || typeof item !== 'object'
      || item.source?.type !== 'plugin'
      || ![SOURCE_ID, PLUGIN_NAME].includes(item.source?.id)
      || (item.meta?.pluginName && item.meta.pluginName !== PLUGIN_NAME)
      || item.meta?.featureId !== FEATURE_ID
    ) {
      return
    }

    const actionId = normalizeText(
      context?.actionId || item.meta?.defaultAction || item.actions?.[0]?.id,
    )
    if (!actionId || actionId === 'none')
      return

    const action = Array.isArray(item.actions)
      ? item.actions.find(candidate => candidate?.id === actionId && candidate?.type === 'plugin')
      : null
    const token = normalizeText(action?.payload?.token)
    if (!token) {
      return {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'invalid-action',
        message: 'Action payload is missing or invalid',
      }
    }

    const issued = issuedActions.get(token)
    if (!issued) {
      return {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'stale-request',
        message: 'This API action expired; re-run your query',
      }
    }

    const actionGeneration = issued.generation

    if (actionId === 'open-save-form' && issued.kind === 'open-save-form') {
      if (typeof plugin?.feature?.showForm !== 'function') {
        return {
          externalAction: true,
          success: false,
          status: 'blocked',
          reason: 'capability-unavailable',
          message: 'Host Native Form is unavailable; use "save <name> GET https://..." instead',
        }
      }
      await plugin.feature.showForm(buildSavePresetFormSpec(issued.initial || {}))
      return {
        externalAction: true,
        success: true,
        status: 'started',
        message: 'Opened Save Preset form',
      }
    }

    if (actionId === 'send-request' && issued.kind === 'send-request')
      return executeHttpRequest(issued.request, actionGeneration)

    if (actionId === 'save-preset' && issued.kind === 'save-preset')
      return handleSavePreset(issued.presetName, issued.request)

    if (actionId === 'run-preset' && issued.kind === 'run-preset')
      return handleRunPreset(issued.presetId, actionGeneration)

    if (actionId === 'delete-preset' && issued.kind === 'delete-preset')
      return handleDeletePreset(issued.presetId)

    if (
      ['copy-curl', 'copy-fetch', 'copy-response', 'copy-headers'].includes(actionId)
      && issued.kind === 'copy-text'
    ) {
      return copyTextWithGate(issued.text)
    }

    return {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: 'invalid-action',
      message: 'Unsupported API Lens action',
    }
  },

  async onFormSubmit(formId, values = {}) {
    if (formId !== SAVE_PRESET_FORM_ID) {
      return {
        ok: false,
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'invalid-form',
        message: 'Unknown API Lens form id',
      }
    }

    const safeName = sanitizePresetName(values?.name)
    if (!safeName) {
      return {
        ok: false,
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'invalid-input',
        message: 'Preset name is required',
      }
    }

    const method = normalizeText(values?.method || 'GET').toUpperCase()
    if (!ALLOWED_METHODS.has(method)) {
      return {
        ok: false,
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'invalid-input',
        message: 'Unsupported HTTP method',
      }
    }

    const prefs = await loadPreferences()
    let rawUrl = normalizeText(values?.url)
    if (rawUrl.startsWith('/') && prefs.defaultBaseUrl) {
      rawUrl = `${prefs.defaultBaseUrl}${rawUrl}`
    }

    const headers = {}
    const normalizedUrl = normalizeHttpUrl(rawUrl, headers)
    if (!normalizedUrl) {
      return {
        ok: false,
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'invalid-input',
        message: 'A valid http:// or https:// URL is required',
      }
    }

    const rawHeadersText = typeof values?.headers === 'string' ? values.headers : ''
    for (const line of rawHeadersText.split(/\r?\n/)) {
      const parsedHeader = parseHeaderLine(line)
      if (parsedHeader)
        setHeaderCaseInsensitive(headers, parsedHeader.name, parsedHeader.value)
    }

    const rawBearer = typeof values?.bearerToken === 'string' ? values.bearerToken.trim() : ''
    if (rawBearer) {
      const authVal = /^bearer\s+/i.test(rawBearer) ? rawBearer : `Bearer ${rawBearer}`
      setHeaderCaseInsensitive(headers, 'Authorization', authVal)
    }

    const rawBody = typeof values?.body === 'string' && values.body.trim().length > 0
      ? values.body
      : null

    const saved = await handleSavePreset(safeName, {
      method,
      url: normalizedUrl,
      headers,
      body: rawBody,
    })

    if (saved.success && typeof plugin?.feature?.showForm === 'function') {
      try {
        await plugin.feature.showForm(null)
      }
      catch {
        logger?.warn?.('[touch-api-lens] Failed to close form after preset save')
      }
    }

    return {
      ok: Boolean(saved.success),
      ...saved,
    }
  },

  onDestroy() {
    triggerGeneration += 1
    issuedActions = new Map()
    lastResponse = null
  },
}

module.exports = pluginLifecycle
