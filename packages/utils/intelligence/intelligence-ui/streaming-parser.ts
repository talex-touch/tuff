import type { PartialSandboxUiState, SandboxUiMode } from './types'
import {
  SANDBOX_UI_DEFAULT_HEIGHT,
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
const INCOMPLETE_COMMENT_RE = /<!--(?![\s\S]*-->)[\s\S]*$/
const INCOMPLETE_TAG_RE = /<[^>]*$/
const INCOMPLETE_ENTITY_RE = /&[a-zA-Z0-9#]*$/
const STYLE_CLOSE_RE = /<\/style/gi
const SCRIPT_CLOSE_RE = /<\/script/gi
const HTML_COMMENT_OPEN_RE = /<!--/g
const ROOT_SELECTOR_RE = /^(?:(?:html|:root)[\s>+~]+)?(?:html|body|:root)(?:[:.[#].*)?$/i

function clampInlineHeight(value: number): number {
  if (!Number.isFinite(value)) return SANDBOX_UI_DEFAULT_HEIGHT
  return Math.min(SANDBOX_UI_MAX_INLINE_HEIGHT, Math.max(SANDBOX_UI_MIN_HEIGHT, Math.round(value)))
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
    let nameStart = isClosing ? lt + 2 : lt + 1
    while (nameStart < len && (html[nameStart] === ' ' || html[nameStart] === '\t')) {
      nameStart++
    }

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

  out = out.replace(INCOMPLETE_COMMENT_RE, '')
  out = out.replace(INCOMPLETE_TAG_RE, '')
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
            state.initialHeight = clampInlineHeight(num.value)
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

/** Neutralizes `</script` (case-insensitive) and `<!--` inside inline `<script>` blocks. */
export function escapeScriptClose(js: string): string {
  if (!js) return ''
  return js.replace(SCRIPT_CLOSE_RE, '<\\/script').replace(HTML_COMMENT_OPEN_RE, '<\\!--')
}

function selectorTargetsRootDocument(selectorList: string): boolean {
  const cleaned = selectorList.replace(/\/\*[\s\S]*?\*\//g, '')
  const selectors = cleaned.split(',')
  for (const rawSel of selectors) {
    const sel = rawSel.trim()
    if (!sel) continue
    if (ROOT_SELECTOR_RE.test(sel)) {
      return true
    }
  }
  return false
}

/**
 * Neutralizes viewport-height units (`vh`, `dvh`, `svh`, `lvh`) and `html`/`body`
 * `height: 100%` / `min-height: 100%` rules that cause iframe ResizeObserver shake loops.
 */
export function neutralizeViewportHeightCss(css: string): { css: string; warnings: string[] } {
  if (!css) return { css: '', warnings: [] }

  const warningSet = new Set<string>()
  let result = css

  // 1. Neutralize `height: 100vh` / `min-height: 100dvh` / `max-height: 100svh` etc.
  result = result.replace(
    /(?<![a-z0-9-])(max-height|min-height|height)\s*:\s*100(?:\.0+)?\s*(?:d|s|l)?vh\b(\s*!important)?/gi,
    (_match, prop: string, important: string | undefined) => {
      const replacement = prop.toLowerCase() === 'max-height' ? 'none' : 'auto'
      warningSet.add(`Neutralized viewport-height unit (100vh/dvh/svh/lvh) to ${replacement} to prevent resize oscillation.`)
      return `${prop}: ${replacement}${important ?? ''}`
    },
  )

  // 2. Neutralize any remaining `<num>(d|s|l)?vh` values (e.g. inside calc() or partial heights)
  result = result.replace(
    /(\d+(?:\.\d+)?)\s*(?:d|s|l)?vh\b/gi,
    (_match, numStr: string) => {
      warningSet.add('Neutralized viewport-height unit (vh/dvh/svh/lvh) to static pixels to prevent resize oscillation.')
      const num = Number.parseFloat(numStr)
      const px = Number.isFinite(num) ? Math.max(0, Math.round((num / 100) * VIEWPORT_HEIGHT_FALLBACK_PX)) : VIEWPORT_HEIGHT_FALLBACK_PX
      return `${px}px`
    },
  )

  // 3. Neutralize `height: 100%` / `min-height: 100%` on `html`, `body`, or `:root` blocks
  result = result.replace(
    /([^{}@;]+)\{([^{}]*)\}/g,
    (fullMatch, selectorPart: string, bodyPart: string) => {
      if (!selectorTargetsRootDocument(selectorPart)) {
        return fullMatch
      }
      let touched = false
      const nextBody = bodyPart.replace(
        /(?<![a-z0-9-])(min-height|height)\s*:\s*100(?:\.0+)?%(\s*!important)?/gi,
        (_decl, prop: string, important: string | undefined) => {
          touched = true
          return `${prop}: auto${important ?? ''}`
        },
      )
      if (touched) {
        warningSet.add('Neutralized html/body height: 100% to auto to prevent resize oscillation.')
        return `${selectorPart}{${nextBody}}`
      }
      return fullMatch
    },
  )

  return {
    css: result,
    warnings: [...warningSet],
  }
}
