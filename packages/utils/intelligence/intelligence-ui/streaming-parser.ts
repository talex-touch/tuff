import type { PartialSandboxUiState, SandboxUiMode } from './types'
import {
  SANDBOX_UI_DEFAULT_HEIGHT,
  SANDBOX_UI_MAX_EXPANDED_HEIGHT,
  SANDBOX_UI_MAX_INLINE_HEIGHT,
  SANDBOX_UI_MAX_JS_EXPRESSIONS,
  SANDBOX_UI_MAX_PLACEHOLDERS,
  SANDBOX_UI_MIN_HEIGHT,
} from './types'

const MAX_TAG_STACK_DEPTH = 64
const VIEWPORT_HEIGHT_FALLBACK_PX = 600

const HTML_VOID_ELEMENTS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
])

const HEX_4_RE = /^[0-9a-fA-F]{4}$/
const COMPLETE_FORBIDDEN_TAG_RE = /<(script|style|head)\b[^>]*>[\s\S]*?<\/\1\s*>/gi
const INCOMPLETE_TRAILING_FORBIDDEN_TAG_RE = /<(script|style|head)\b[\s\S]*$/i
const COMPLETE_BODY_RE = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i
const PARTIAL_BODY_RE = /<body\b[^>]*>([\s\S]*)$/i
const DOCTYPE_RE = /<!doctype\b[^>]*>/gi
const HTML_SHELL_TAG_RE = /<\/?html\b[^>]*>/gi
const INCOMPLETE_ENTITY_RE = /&[a-zA-Z0-9#]*$/
const STYLE_CLOSE_RE = /<\/style/gi
const SCRIPT_CLOSE_RE = /<\/script/gi
const ROOT_COMPOUND_RE = /^(?:html|body|:root)(?:[:.[#].*)?$/i

function clampInitialHeightForMode(value: number, mode: SandboxUiMode): number {
  if (!Number.isFinite(value)) return SANDBOX_UI_DEFAULT_HEIGHT
  const maxHeight = mode === 'canvas' ? SANDBOX_UI_MAX_EXPANDED_HEIGHT : SANDBOX_UI_MAX_INLINE_HEIGHT
  return Math.min(maxHeight, Math.max(SANDBOX_UI_MIN_HEIGHT, Math.round(value)))
}

/**
 * Single-pass O(n) quote-aware scanner that removes a genuinely incomplete trailing HTML
 * comment (`<!-- ...`) or incomplete trailing HTML tag (`<div ...`, `</div`, `<!...`),
 * while leaving literal `<` comparisons (e.g. `x < y`) untouched in linear time.
 */
function stripIncompleteTrailingTagOrComment(html: string): string {
  const len = html.length
  let i = 0
  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1) return html

    if (html.startsWith('<!--', lt)) {
      const close = html.indexOf('-->', lt + 4)
      if (close === -1) {
        return html.slice(0, lt)
      }
      i = close + 3
      continue
    }

    const next = html[lt + 1]
    if (next === undefined) {
      return html.slice(0, lt)
    }

    const nextCode = html.charCodeAt(lt + 1)
    const isTagLikeStart =
      (nextCode >= 65 && nextCode <= 90)
      || (nextCode >= 97 && nextCode <= 122)
      || next === '/'
      || next === '!'
      || next === '?'

    if (!isTagLikeStart) {
      i = lt + 1
      continue
    }

    let j = lt + 2
    let quote: string | null = null
    let gt = -1
    while (j < len) {
      const ch = html[j]!
      if (quote) {
        if (ch === quote) quote = null
      }
      else if (ch === '"' || ch === '\'') {
        quote = ch
      }
      else if (ch === '>') {
        gt = j
        break
      }
      j++
    }

    if (gt === -1) {
      return html.slice(0, lt)
    }
    i = gt + 1
  }
  return html
}

function skipWs(src: string, index: number): number {
  const len = src.length
  let i = index
  while (i < len) {
    const code = src.charCodeAt(i)
    if (code === 32 || code === 9 || code === 10 || code === 13) {
      i++
    }
    else {
      break
    }
  }
  return i
}

interface StringReadResult {
  value: string
  complete: boolean
  nextIndex: number
}

function readJsonString(src: string, startQuoteIndex: number): StringReadResult {
  const len = src.length
  let i = startQuoteIndex + 1
  let chunkStart = i
  let out = ''

  while (i < len) {
    const ch = src.charCodeAt(i)
    if (ch === 34 /* " */) {
      if (i > chunkStart) out += src.slice(chunkStart, i)
      return { value: out, complete: true, nextIndex: i + 1 }
    }
    if (ch === 92 /* \ */) {
      if (i > chunkStart) out += src.slice(chunkStart, i)
      if (i + 1 >= len) {
        return { value: out, complete: false, nextIndex: len }
      }
      const esc = src[i + 1]!
      if (esc === 'u') {
        if (i + 6 > len) {
          return { value: out, complete: false, nextIndex: len }
        }
        const hex = src.slice(i + 2, i + 6)
        if (HEX_4_RE.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16))
          i += 6
          chunkStart = i
          continue
        }
        out += `\\${esc}`
        i += 2
        chunkStart = i
        continue
      }
      switch (esc) {
        case '"':
        case '\\':
        case '/':
          out += esc
          break
        case 'b':
          out += '\b'
          break
        case 'f':
          out += '\f'
          break
        case 'n':
          out += '\n'
          break
        case 'r':
          out += '\r'
          break
        case 't':
          out += '\t'
          break
        default:
          out += esc
          break
      }
      i += 2
      chunkStart = i
      continue
    }
    i++
  }

  if (i > chunkStart) out += src.slice(chunkStart, i)
  return { value: out, complete: false, nextIndex: len }
}

interface NumberReadResult {
  value: number | null
  complete: boolean
  nextIndex: number
}

function isDigit(code: number): boolean {
  return code >= 48 && code <= 57
}

function readJsonNumber(src: string, startIndex: number, allowEofTermination: boolean): NumberReadResult {
  const len = src.length
  let i = startIndex
  if (i < len && src.charCodeAt(i) === 45 /* - */) i++
  while (i < len && isDigit(src.charCodeAt(i))) i++
  if (i < len && src.charCodeAt(i) === 46 /* . */) {
    i++
    while (i < len && isDigit(src.charCodeAt(i))) i++
  }
  if (i < len && (src.charCodeAt(i) === 101 /* e */ || src.charCodeAt(i) === 69 /* E */)) {
    i++
    if (i < len && (src.charCodeAt(i) === 43 /* + */ || src.charCodeAt(i) === 45 /* - */)) i++
    while (i < len && isDigit(src.charCodeAt(i))) i++
  }
  if (i >= len && !allowEofTermination) {
    return { value: null, complete: false, nextIndex: len }
  }
  const rawNum = src.slice(startIndex, i)
  const parsed = Number(rawNum)
  if (!rawNum || !Number.isFinite(parsed)) {
    return { value: null, complete: false, nextIndex: i }
  }
  return { value: parsed, complete: true, nextIndex: i }
}

interface SkipResult {
  complete: boolean
  nextIndex: number
}

function skipJsonLiteral(src: string, startIndex: number, literal: string): SkipResult {
  const end = startIndex + literal.length
  if (end > src.length) {
    return { complete: false, nextIndex: src.length }
  }
  if (src.slice(startIndex, end) !== literal) {
    return { complete: false, nextIndex: startIndex }
  }
  return { complete: true, nextIndex: end }
}

function skipJsonValue(src: string, startIndex: number, allowEofNumber: boolean): SkipResult {
  const len = src.length
  let i = skipWs(src, startIndex)
  if (i >= len) return { complete: false, nextIndex: len }

  const ch = src[i]!
  if (ch === '"') {
    const str = readJsonString(src, i)
    return { complete: str.complete, nextIndex: str.nextIndex }
  }
  if (ch === '{' || ch === '[') {
    const stack: string[] = [ch === '{' ? '}' : ']']
    i++
    while (i < len && stack.length > 0) {
      const c = src[i]!
      if (c === '"') {
        const str = readJsonString(src, i)
        if (!str.complete) return { complete: false, nextIndex: len }
        i = str.nextIndex
        continue
      }
      if (c === '{') {
        stack.push('}')
      }
      else if (c === '[') {
        stack.push(']')
      }
      else if (c === '}' || c === ']') {
        if (stack[stack.length - 1] !== c) {
          return { complete: false, nextIndex: i }
        }
        stack.pop()
      }
      i++
    }
    return { complete: stack.length === 0, nextIndex: i }
  }
  if (ch === 't') return skipJsonLiteral(src, i, 'true')
  if (ch === 'f') return skipJsonLiteral(src, i, 'false')
  if (ch === 'n') return skipJsonLiteral(src, i, 'null')
  if (ch === '-' || isDigit(ch.charCodeAt(0))) {
    const num = readJsonNumber(src, i, allowEofNumber)
    return { complete: num.complete, nextIndex: num.nextIndex }
  }
  return { complete: false, nextIndex: i }
}

interface StringArrayReadResult {
  items: string[]
  complete: boolean
  nextIndex: number
}

function readJsonStringArray(
  src: string,
  openBracketIndex: number,
  maxItems: number,
  allowEofNumber: boolean,
): StringArrayReadResult {
  const len = src.length
  const items: string[] = []
  let i = openBracketIndex + 1

  while (i < len) {
    i = skipWs(src, i)
    if (i >= len) return { items, complete: false, nextIndex: len }
    const ch = src[i]!
    if (ch === ']') {
      return { items, complete: true, nextIndex: i + 1 }
    }
    if (ch === ',') {
      i++
      continue
    }
    if (ch === '"') {
      const str = readJsonString(src, i)
      if (!str.complete) {
        return { items, complete: false, nextIndex: len }
      }
      if (items.length < maxItems) {
        items.push(str.value)
      }
      i = str.nextIndex
    }
    else {
      const skipped = skipJsonValue(src, i, allowEofNumber)
      if (!skipped.complete) {
        return { items, complete: false, nextIndex: skipped.nextIndex }
      }
      i = skipped.nextIndex
    }
    i = skipWs(src, i)
    if (i >= len) return { items, complete: false, nextIndex: len }
    if (src[i] === ',') {
      i++
    }
    else if (src[i] === ']') {
      return { items, complete: true, nextIndex: i + 1 }
    }
    else {
      return { items, complete: false, nextIndex: i }
    }
  }

  return { items, complete: false, nextIndex: len }
}

function autoCloseHtmlTags(html: string): string {
  const stack: Array<{ lower: string; raw: string }> = []
  const len = html.length
  let i = 0

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1) break

    // Skip HTML comments <!-- ... -->
    if (html.startsWith('<!--', lt)) {
      const endComment = html.indexOf('-->', lt + 4)
      if (endComment === -1) break
      i = endComment + 3
      continue
    }

    // Skip declarations <! ... > and processing instructions <? ... ?>
    const next = html[lt + 1]
    if (!next || next === '!' || next === '?') {
      const gt = html.indexOf('>', lt + 1)
      if (gt === -1) break
      i = gt + 1
      continue
    }

    const isClosing = next === '/'
    const nameStart = isClosing ? lt + 2 : lt + 1

    let nameEnd = nameStart
    while (nameEnd < len) {
      const c = html.charCodeAt(nameEnd)
      const isAlphaNum =
        (c >= 65 && c <= 90)
        || (c >= 97 && c <= 122)
        || (c >= 48 && c <= 57)
        || c === 45 // -
        || c === 58 // :
      if (nameEnd === nameStart && !((c >= 65 && c <= 90) || (c >= 97 && c <= 122))) {
        break
      }
      if (!isAlphaNum) break
      nameEnd++
    }

    if (nameEnd === nameStart) {
      i = lt + 1
      continue
    }

    const rawTag = html.slice(nameStart, nameEnd)
    const lowerTag = rawTag.toLowerCase()

    // Scan to closing '>' while respecting quoted attribute values
    let j = nameEnd
    let quote: string | null = null
    let gt = -1
    while (j < len) {
      const ch = html[j]!
      if (quote) {
        if (ch === quote) quote = null
      }
      else if (ch === '"' || ch === '\'') {
        quote = ch
      }
      else if (ch === '>') {
        gt = j
        break
      }
      j++
    }

    if (gt === -1) break

    let k = gt - 1
    while (k > nameEnd && (html[k] === ' ' || html[k] === '\t' || html[k] === '\n' || html[k] === '\r')) {
      k--
    }
    const isSelfClosing = !isClosing && html[k] === '/'

    if (isClosing) {
      for (let s = stack.length - 1; s >= 0; s--) {
        if (stack[s]!.lower === lowerTag) {
          stack.length = s
          break
        }
      }
    }
    else if (!isSelfClosing && !HTML_VOID_ELEMENTS.has(lowerTag)) {
      if (stack.length < MAX_TAG_STACK_DEPTH) {
        stack.push({ lower: lowerTag, raw: rawTag })
      }
    }

    i = gt + 1
  }

  if (stack.length === 0) return html
  let closing = ''
  for (let s = stack.length - 1; s >= 0; s--) {
    closing += `</${stack[s]!.raw}>`
  }
  return html + closing
}

/**
 * Sanitizes a streaming partial HTML fragment for progressive preview:
 * removes complete and trailing `<style>`/`<script>`/`<head>` blocks, extracts
 * `<body>` content if present, trims truncated trailing tags/comments/entities,
 * and auto-closes unclosed non-void tags in LIFO order.
 */
export function processPartialHtml(raw: string): string {
  if (!raw) return ''

  let out = raw.replace(COMPLETE_FORBIDDEN_TAG_RE, '')
  out = out.replace(INCOMPLETE_TRAILING_FORBIDDEN_TAG_RE, '')

  const completeBody = COMPLETE_BODY_RE.exec(out)
  if (completeBody) {
    out = completeBody[1] ?? ''
  }
  else {
    const partialBody = PARTIAL_BODY_RE.exec(out)
    if (partialBody) {
      out = partialBody[1] ?? ''
    }
    else {
      out = out.replace(DOCTYPE_RE, '').replace(HTML_SHELL_TAG_RE, '')
    }
  }

  out = stripIncompleteTrailingTagOrComment(out)
  out = out.replace(INCOMPLETE_ENTITY_RE, '')

  return autoCloseHtmlTags(out)
}

/**
 * Incrementally parses arbitrarily truncated JSON arguments for `tuff_render_sandbox_ui`.
 * Zero external dependencies; handles mid-key/mid-string/mid-escape/mid-array truncation
 * and LLM key reordering while gating `hasPreview` on `cssComplete` to avoid FOUC.
 */
export function parsePartialSandboxUiArgs(
  raw: string,
  opts?: { generating?: boolean },
): PartialSandboxUiState {
  const generating = opts?.generating ?? true
  const state: PartialSandboxUiState = {
    initialHeight: SANDBOX_UI_DEFAULT_HEIGHT,
    placeholderMessages: [],
    css: '',
    cssComplete: false,
    html: '',
    previewHtml: '',
    htmlComplete: false,
    jsFunctions: '',
    jsFunctionsComplete: false,
    jsExpressions: [],
    jsExpressionsComplete: false,
    mode: 'inline',
    generating,
    hasPreview: false,
  }

  if (!raw || typeof raw !== 'string') {
    return state
  }

  const len = raw.length
  let i = skipWs(raw, 0)
  if (i >= len || raw[i] !== '{') {
    return state
  }
  i++

  let objectClosed = false
  let cssSeen = false
  let jsFunctionsSeen = false
  let jsExpressionsSeen = false
  let parsedInitialHeight: number | null = null
  const allowEofNumber = !generating

  while (i < len) {
    i = skipWs(raw, i)
    if (i >= len) break
    if (raw[i] === '}') {
      objectClosed = true
      break
    }
    if (raw[i] === ',') {
      i++
      continue
    }
    if (raw[i] !== '"') break

    const key = readJsonString(raw, i)
    if (!key.complete) break
    i = skipWs(raw, key.nextIndex)
    if (i >= len || raw[i] !== ':') break
    i = skipWs(raw, i + 1)
    if (i >= len) break

    const ch = raw[i]!
    let valueComplete = false

    switch (key.value) {
      case 'title': {
        if (ch === '"') {
          const str = readJsonString(raw, i)
          valueComplete = str.complete
          i = str.nextIndex
          if (str.complete) state.title = str.value
        }
        else {
          const skipped = skipJsonValue(raw, i, allowEofNumber)
          valueComplete = skipped.complete
          i = skipped.nextIndex
        }
        break
      }
      case 'mode': {
        if (ch === '"') {
          const str = readJsonString(raw, i)
          valueComplete = str.complete
          i = str.nextIndex
          if (str.complete && (str.value === 'inline' || str.value === 'canvas')) {
            state.mode = str.value as SandboxUiMode
          }
        }
        else {
          const skipped = skipJsonValue(raw, i, allowEofNumber)
          valueComplete = skipped.complete
          i = skipped.nextIndex
        }
        break
      }
      case 'initialHeight': {
        if (ch === '-' || isDigit(ch.charCodeAt(0))) {
          const num = readJsonNumber(raw, i, allowEofNumber)
          valueComplete = num.complete
          i = num.nextIndex
          if (num.complete && num.value !== null) {
            parsedInitialHeight = num.value
          }
        }
        else {
          const skipped = skipJsonValue(raw, i, allowEofNumber)
          valueComplete = skipped.complete
          i = skipped.nextIndex
        }
        break
      }
      case 'placeholderMessages': {
        if (ch === '[') {
          const arr = readJsonStringArray(raw, i, SANDBOX_UI_MAX_PLACEHOLDERS, allowEofNumber)
          state.placeholderMessages = arr.items
          valueComplete = arr.complete
          i = arr.nextIndex
        }
        else {
          const skipped = skipJsonValue(raw, i, allowEofNumber)
          valueComplete = skipped.complete
          i = skipped.nextIndex
        }
        break
      }
      case 'css': {
        cssSeen = true
        if (ch === '"') {
          const str = readJsonString(raw, i)
          valueComplete = str.complete
          i = str.nextIndex
          if (str.complete) {
            state.css = str.value
            state.cssComplete = true
          }
        }
        else if (ch === 'n') {
          const skipped = skipJsonLiteral(raw, i, 'null')
          valueComplete = skipped.complete
          i = skipped.nextIndex
          if (skipped.complete) {
            state.css = ''
            state.cssComplete = true
          }
        }
        else {
          const skipped = skipJsonValue(raw, i, allowEofNumber)
          valueComplete = skipped.complete
          i = skipped.nextIndex
        }
        break
      }
      case 'html': {
        if (ch === '"') {
          const str = readJsonString(raw, i)
          state.html = str.value
          state.htmlComplete = str.complete
          valueComplete = str.complete
          i = str.nextIndex
        }
        else {
          const skipped = skipJsonValue(raw, i, allowEofNumber)
          valueComplete = skipped.complete
          i = skipped.nextIndex
        }
        break
      }
      case 'jsFunctions': {
        jsFunctionsSeen = true
        if (ch === '"') {
          const str = readJsonString(raw, i)
          valueComplete = str.complete
          i = str.nextIndex
          if (str.complete) {
            state.jsFunctions = str.value
            state.jsFunctionsComplete = true
          }
        }
        else if (ch === 'n') {
          const skipped = skipJsonLiteral(raw, i, 'null')
          valueComplete = skipped.complete
          i = skipped.nextIndex
          if (skipped.complete) {
            state.jsFunctions = ''
            state.jsFunctionsComplete = true
          }
        }
        else {
          const skipped = skipJsonValue(raw, i, allowEofNumber)
          valueComplete = skipped.complete
          i = skipped.nextIndex
        }
        break
      }
      case 'jsExpressions': {
        jsExpressionsSeen = true
        if (ch === '[') {
          const arr = readJsonStringArray(raw, i, SANDBOX_UI_MAX_JS_EXPRESSIONS, allowEofNumber)
          state.jsExpressions = arr.items
          valueComplete = arr.complete
          state.jsExpressionsComplete = arr.complete
          i = arr.nextIndex
        }
        else if (ch === 'n') {
          const skipped = skipJsonLiteral(raw, i, 'null')
          valueComplete = skipped.complete
          i = skipped.nextIndex
          if (skipped.complete) {
            state.jsExpressions = []
            state.jsExpressionsComplete = true
          }
        }
        else {
          const skipped = skipJsonValue(raw, i, allowEofNumber)
          valueComplete = skipped.complete
          i = skipped.nextIndex
        }
        break
      }
      default: {
        const skipped = skipJsonValue(raw, i, allowEofNumber)
        valueComplete = skipped.complete
        i = skipped.nextIndex
        break
      }
    }

    if (!valueComplete) break

    i = skipWs(raw, i)
    if (i >= len) break
    if (raw[i] === ',') {
      i++
    }
    else if (raw[i] === '}') {
      objectClosed = true
      break
    }
    else {
      break
    }
  }

  if (parsedInitialHeight !== null) {
    state.initialHeight = clampInitialHeightForMode(parsedInitialHeight, state.mode)
  }

  if (objectClosed) {
    if (!cssSeen) state.cssComplete = true
    if (!jsFunctionsSeen) state.jsFunctionsComplete = true
    if (!jsExpressionsSeen) state.jsExpressionsComplete = true
  }

  state.previewHtml = processPartialHtml(state.html)
  state.hasPreview = state.cssComplete && state.previewHtml.trim().length > 0
  return state
}

/** Case-insensitively escapes `</style` so CSS cannot break out of a `<style>` tag. */
export function escapeStyleClose(css: string): string {
  if (!css) return ''
  return css.replace(STYLE_CLOSE_RE, '<\\/style')
}

/**
 * Neutralizes `</script` (case-insensitive) and `<!--` inside inline `<script>` blocks
 * without corrupting valid JavaScript syntax (including Unicode regex literals like `/<!--/gu`).
 */
export function escapeScriptClose(js: string): string {
  if (!js) return ''
  const scriptSafe = js.replace(SCRIPT_CLOSE_RE, '<\\/script')
  if (!scriptSafe.includes('<!--')) return scriptSafe

  const len = scriptSafe.length
  let out = ''
  let i = 0
  let prevNonWs = ''
  let prevWord = ''

  const canStartRegex = (): boolean => {
    if (!prevNonWs) return true
    if ('([{:;,=!?&|+-*%^~<>'.includes(prevNonWs)) return true
    return prevWord === 'return' || prevWord === 'throw' || prevWord === 'case' || prevWord === 'typeof' || prevWord === 'void' || prevWord === 'delete' || prevWord === 'in' || prevWord === 'of' || prevWord === 'new' || prevWord === 'yield' || prevWord === 'await'
  }

  while (i < len) {
    const ch = scriptSafe[i]!

    // Line comment `// ...`
    if (ch === '/' && scriptSafe[i + 1] === '/') {
      let end = scriptSafe.indexOf('\n', i + 2)
      if (end === -1) end = len
      out += scriptSafe.slice(i, end).replace(/<!--/g, '< !--')
      i = end
      continue
    }

    // Block comment `/* ... */`
    if (ch === '/' && scriptSafe[i + 1] === '*') {
      const close = scriptSafe.indexOf('*/', i + 2)
      const end = close === -1 ? len : close + 2
      out += scriptSafe.slice(i, end).replace(/<!--/g, '< !--')
      i = end
      continue
    }

    // Quoted string or template literal
    if (ch === '"' || ch === '\'' || ch === '`') {
      const quote = ch
      let j = i + 1
      let buf = quote
      while (j < len) {
        const cur = scriptSafe[j]!
        if (cur === '\\' && j + 1 < len) {
          buf += cur + scriptSafe[j + 1]!
          j += 2
          continue
        }
        if (cur === quote) {
          buf += cur
          j++
          break
        }
        if (scriptSafe.startsWith('<!--', j)) {
          buf += '\\u003c!--'
          j += 4
          continue
        }
        buf += cur
        j++
      }
      out += buf
      prevNonWs = quote
      prevWord = ''
      i = j
      continue
    }

    // Regex literal `/.../`
    if (ch === '/' && canStartRegex()) {
      let j = i + 1
      let inClass = false
      let buf = '/'
      while (j < len) {
        const cur = scriptSafe[j]!
        if (cur === '\\' && j + 1 < len) {
          buf += cur + scriptSafe[j + 1]!
          j += 2
          continue
        }
        if (cur === '[') {
          inClass = true
        }
        else if (cur === ']') {
          inClass = false
        }
        else if (cur === '/' && !inClass) {
          buf += '/'
          j++
          break
        }
        else if (cur === '\n' || cur === '\r') {
          buf += cur
          j++
          break
        }
        if (scriptSafe.startsWith('<!--', j)) {
          buf += '\\u003c!--'
          j += 4
          continue
        }
        buf += cur
        j++
      }
      out += buf
      prevNonWs = '/'
      prevWord = ''
      i = j
      continue
    }

    // Bare Annex-B HTML-like comment opener outside strings/regexes
    if (scriptSafe.startsWith('<!--', i)) {
      let end = scriptSafe.indexOf('\n', i + 4)
      if (end === -1) end = len
      out += `// ${  scriptSafe.slice(i + 4, end).replace(/<!--/g, '< !--')}`
      i = end
      continue
    }

    out += ch
    if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
      const code = scriptSafe.charCodeAt(i)
      const isIdent =
        (code >= 65 && code <= 90)
        || (code >= 97 && code <= 122)
        || (code >= 48 && code <= 57)
        || code === 95
        || code === 36
      if (isIdent) {
        prevWord = (prevNonWs && /[a-zA-Z0-9_$]/.test(prevNonWs)) ? prevWord + ch : ch
      }
      else {
        prevWord = ''
      }
      prevNonWs = ch
    }
    i++
  }

  return out
}

function stripCssComments(src: string): string {
  let out = ''
  let i = 0
  const len = src.length
  while (i < len) {
    if (src[i] === '/' && src[i + 1] === '*') {
      const close = src.indexOf('*/', i + 2)
      if (close === -1) break
      i = close + 2
      continue
    }
    out += src[i]!
    i++
  }
  return out
}

function extractRightmostCompoundSelector(selector: string): string {
  const len = selector.length
  let bracketDepth = 0
  let parenDepth = 0
  let quote: string | null = null
  let lastCombinatorEnd = 0

  for (let i = 0; i < len; i++) {
    const ch = selector[i]!
    if (quote) {
      if (ch === '\\' && i + 1 < len) {
        i++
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
    if (ch === '[') {
      bracketDepth++
      continue
    }
    if (ch === ']' && bracketDepth > 0) {
      bracketDepth--
      continue
    }
    if (ch === '(') {
      parenDepth++
      continue
    }
    if (ch === ')' && parenDepth > 0) {
      parenDepth--
      continue
    }
    if (bracketDepth === 0 && parenDepth === 0) {
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '>' || ch === '+' || ch === '~') {
        lastCombinatorEnd = i + 1
      }
    }
  }

  return selector.slice(lastCombinatorEnd).trim()
}

function selectorTargetsRootDocument(selectorList: string): boolean {
  const cleaned = stripCssComments(selectorList)
  const selectors = cleaned.split(',')
  for (const rawSel of selectors) {
    const sel = rawSel.trim()
    if (!sel) continue
    const subject = extractRightmostCompoundSelector(sel)
    if (subject && ROOT_COMPOUND_RE.test(subject)) {
      return true
    }
  }
  return false
}

function isCssIdentChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || (code >= 48 && code <= 57)
    || code === 45 // -
    || code === 95 // _
  )
}

function neutralizeDeclarationBlock(
  body: string,
  targetsRoot: boolean,
  warningSet: Set<string>,
): string {
  const len = body.length
  let out = ''
  let i = 0
  let currentProp = ''
  let inValue = false
  let parenDepth = 0

  while (i < len) {
    const ch = body[i]!

    // Preserve CSS comments verbatim
    if (ch === '/' && body[i + 1] === '*') {
      const close = body.indexOf('*/', i + 2)
      const end = close === -1 ? len : close + 2
      out += body.slice(i, end)
      i = end
      continue
    }

    // Preserve quoted strings verbatim (never rewrite `content: "100vh"`)
    if (ch === '"' || ch === '\'') {
      const quote = ch
      let j = i + 1
      while (j < len) {
        if (body[j] === '\\' && j + 1 < len) {
          j += 2
          continue
        }
        if (body[j] === quote) {
          j++
          break
        }
        j++
      }
      out += body.slice(i, j)
      i = j
      continue
    }

    // Preserve url(...) payloads verbatim
    if (
      inValue
      && (ch === 'u' || ch === 'U')
      && body.slice(i, i + 4).toLowerCase() === 'url('
      && (i === 0 || !isCssIdentChar(body.charCodeAt(i - 1)))
    ) {
      let j = i + 4
      let urlQuote: string | null = null
      while (j < len) {
        const cur = body[j]!
        if (urlQuote) {
          if (cur === '\\' && j + 1 < len) {
            j += 2
            continue
          }
          if (cur === urlQuote) urlQuote = null
        }
        else if (cur === '"' || cur === '\'') {
          urlQuote = cur
        }
        else if (cur === ')') {
          j++
          break
        }
        j++
      }
      out += body.slice(i, j)
      i = j
      continue
    }

    if (ch === ';') {
      currentProp = ''
      inValue = false
      parenDepth = 0
      out += ch
      i++
      continue
    }

    if (ch === ':' && !inValue) {
      inValue = true
      parenDepth = 0
      out += ch
      i++
      continue
    }

    if (inValue && ch === '(') {
      parenDepth++
      out += ch
      i++
      continue
    }

    if (inValue && ch === ')') {
      if (parenDepth > 0) parenDepth--
      out += ch
      i++
      continue
    }

    if (!inValue) {
      if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
        currentProp += ch.toLowerCase()
      }
      out += ch
      i++
      continue
    }

    // Inside declaration value: check for signed or unsigned numeric dimension tokens
    // (`100vh`, `-50vh`, `.5vh`, `0.5dvh`, `100%`)
    const code = body.charCodeAt(i)
    const hasSign = (ch === '-' || ch === '+') && i + 1 < len
    const numStart = hasSign ? i + 1 : i
    const numStartCode = numStart < len ? body.charCodeAt(numStart) : -1
    const startsNumber =
      (numStartCode >= 48 && numStartCode <= 57)
      || (body[numStart] === '.' && numStart + 1 < len && body.charCodeAt(numStart + 1) >= 48 && body.charCodeAt(numStart + 1) <= 57)
    const prevNotIdent = i === 0 || !isCssIdentChar(body.charCodeAt(i - 1))

    if (startsNumber && prevNotIdent) {
      let numEnd = numStart
      let seenDot = false
      while (numEnd < len) {
        const c = body.charCodeAt(numEnd)
        if (c >= 48 && c <= 57) {
          numEnd++
        }
        else if (c === 46 /* . */ && !seenDot) {
          seenDot = true
          numEnd++
        }
        else {
          break
        }
      }
      const numStr = body.slice(i, numEnd)
      const numVal = Number.parseFloat(numStr)

      // Check unit immediately after number (optional whitespace tolerated for legacy spacing)
      let unitStart = numEnd
      while (unitStart < len && (body[unitStart] === ' ' || body[unitStart] === '\t')) {
        unitStart++
      }

      // Check `(d|s|l)?vh` unit
      let vhLen = 0
      const u0 = body[unitStart]?.toLowerCase()
      const u1 = body[unitStart + 1]?.toLowerCase()
      const u2 = body[unitStart + 2]?.toLowerCase()
      if (u0 === 'v' && u1 === 'h') {
        vhLen = 2
      }
      else if ((u0 === 'd' || u0 === 's' || u0 === 'l') && u1 === 'v' && u2 === 'h') {
        vhLen = 3
      }
      const afterVhIndex = unitStart + vhLen
      const afterVhNotIdent = afterVhIndex >= len || !isCssIdentChar(body.charCodeAt(afterVhIndex))

      if (vhLen > 0 && afterVhNotIdent && Number.isFinite(numVal)) {
        const isHeightProp = currentProp === 'height' || currentProp === 'min-height' || currentProp === 'max-height'
        if (isHeightProp && parenDepth === 0 && numVal === 100) {
          const replacement = currentProp === 'max-height' ? 'none' : 'auto'
          warningSet.add(`Neutralized viewport-height unit (100vh/dvh/svh/lvh) to ${replacement} to prevent resize oscillation.`)
          out += replacement
        }
        else {
          warningSet.add('Neutralized viewport-height unit (vh/dvh/svh/lvh) to static pixels to prevent resize oscillation.')
          const px = Math.round((numVal / 100) * VIEWPORT_HEIGHT_FALLBACK_PX)
          out += `${px}px`
        }
        i = afterVhIndex
        continue
      }

      // Check `100%` on root `height` / `min-height`
      if (
        targetsRoot
        && parenDepth === 0
        && (currentProp === 'height' || currentProp === 'min-height')
        && numVal === 100
        && body[numEnd] === '%'
      ) {
        warningSet.add('Neutralized html/body height: 100% to auto to prevent resize oscillation.')
        out += 'auto'
        i = numEnd + 1
        continue
      }

      out += numStr
      i = numEnd
      continue
    }

    // Avoid unused variable warning on `code`
    void code

    out += ch
    i++
  }

  return out
}

const MAX_CSS_NESTING_DEPTH = 16

function normalizeCssBlock(
  css: string,
  warningSet: Set<string>,
  nestingDepth: number,
  insideBlock: boolean,
  insideTargetsRoot: boolean,
): string {
  const len = css.length
  let out = ''
  let i = 0
  let preludeStart = 0

  while (i < len) {
    const ch = css[i]!

    // Skip CSS comments in O(n)
    if (ch === '/' && css[i + 1] === '*') {
      const close = css.indexOf('*/', i + 2)
      i = close === -1 ? len : close + 2
      continue
    }

    // Skip quoted strings in selector/at-rule preludes
    if (ch === '"' || ch === '\'') {
      const quote = ch
      i++
      while (i < len) {
        if (css[i] === '\\' && i + 1 < len) {
          i += 2
          continue
        }
        if (css[i] === quote) {
          i++
          break
        }
        i++
      }
      continue
    }

    if (ch === ';') {
      const stmt = css.slice(preludeStart, i + 1)
      const trimmedStmt = stripCssComments(stmt).trim()
      if (insideBlock && !trimmedStmt.startsWith('@')) {
        out += neutralizeDeclarationBlock(stmt, insideTargetsRoot, warningSet)
      }
      else {
        out += stmt
      }
      i++
      preludeStart = i
      continue
    }

    if (ch === '{') {
      const prelude = css.slice(preludeStart, i)
      const trimmedPrelude = stripCssComments(prelude).trim()

      // Find matching `}` respecting nested `{}` (for `@media`, `@supports`, `@layer`, CSS nesting),
      // comments, and strings in linear time.
      let depth = 1
      let j = i + 1
      let hasNestedBraces = false
      while (j < len && depth > 0) {
        const cur = css[j]!
        if (cur === '/' && css[j + 1] === '*') {
          const close = css.indexOf('*/', j + 2)
          j = close === -1 ? len : close + 2
          continue
        }
        if (cur === '"' || cur === '\'') {
          const q = cur
          j++
          while (j < len) {
            if (css[j] === '\\' && j + 1 < len) {
              j += 2
              continue
            }
            if (css[j] === q) {
              j++
              break
            }
            j++
          }
          continue
        }
        if (cur === '{') {
          depth++
          hasNestedBraces = true
        }
        else if (cur === '}') {
          depth--
          if (depth === 0) break
        }
        j++
      }

      const targetsRoot = !trimmedPrelude.startsWith('@') && selectorTargetsRootDocument(prelude)
      if (depth !== 0) {
        // Unclosed block: normalize trailing declarations linearly and finish
        out += `${prelude}{${neutralizeDeclarationBlock(css.slice(i + 1), targetsRoot, warningSet)}`
        return out
      }

      const inner = css.slice(i + 1, j)
      const isAtRuleContainer =
        trimmedPrelude.startsWith('@media')
        || trimmedPrelude.startsWith('@supports')
        || trimmedPrelude.startsWith('@layer')
        || trimmedPrelude.startsWith('@container')

      if ((hasNestedBraces || isAtRuleContainer) && nestingDepth < MAX_CSS_NESTING_DEPTH) {
        const nestedCss = normalizeCssBlock(
          inner,
          warningSet,
          nestingDepth + 1,
          !isAtRuleContainer,
          targetsRoot,
        )
        out += `${prelude}{${nestedCss}}`
      }
      else {
        out += `${prelude}{${neutralizeDeclarationBlock(inner, targetsRoot, warningSet)}}`
      }
      i = j + 1
      preludeStart = i
      continue
    }

    i++
  }

  if (preludeStart < len) {
    const tail = css.slice(preludeStart)
    const trimmedTail = stripCssComments(tail).trim()
    if (insideBlock && !trimmedTail.startsWith('@')) {
      out += neutralizeDeclarationBlock(tail, insideTargetsRoot, warningSet)
    }
    else {
      out += tail
    }
  }

  return out
}

/**
 * Single-pass O(n) CSS normalizer that neutralizes viewport-height units (`vh`, `dvh`, `svh`,
 * `lvh`) and `html`/`body`/`:root` `height: 100%` / `min-height: 100%` rules that cause iframe
 * ResizeObserver shake loops, while preserving comments, strings, URLs, and descendant rules.
 */
export function neutralizeViewportHeightCss(css: string): { css: string; warnings: string[] } {
  if (!css) return { css: '', warnings: [] }
  const warningSet = new Set<string>()
  const normalized = normalizeCssBlock(css, warningSet, 0, false, false)
  return {
    css: normalized,
    warnings: [...warningSet],
  }
}
