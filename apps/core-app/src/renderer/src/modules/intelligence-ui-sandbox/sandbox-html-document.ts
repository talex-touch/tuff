import type { SandboxUiDeclaredAction, SandboxUiLibraryId } from '@talex-touch/intelligence-uikit'
import type {
  PartialSandboxUiState,
  SandboxUiSpec,
  SandboxUiThemeSnapshot
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { createOfflineVizBlobUrls, revokeOfflineVizBlobUrls } from '@talex-touch/intelligence-uikit'
import {
  assembleStandaloneSandboxHtml,
  escapeStyleClose,
  neutralizeViewportHeightCss
} from '@talex-touch/utils/intelligence/intelligence-ui'
import {
  buildSandboxGuestBootstrapScript,
  buildSandboxUserCodeScript
} from './sandbox-guest-bootstrap'
import { buildFramelessBaseStylesheet } from './sandbox-theme-bridge'

/**
 * Enforcing CSP for finalized interactive sandbox documents.
 * Intersects with CoreApp's parent CSP (`script-src 'self' 'unsafe-eval' blob:`) to permit
 * ONLY host-created `blob:` scripts: zero inline scripts, zero `'unsafe-eval'`, zero network.
 */
export const SANDBOX_UI_FINAL_CSP = [
  "default-src 'none'",
  'script-src blob:',
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'"
].join('; ')

/**
 * Strict script-free CSP for progressive streaming preview documents.
 */
export const SANDBOX_UI_STREAMING_CSP = [
  "default-src 'none'",
  "script-src 'none'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'"
].join('; ')

const BODY_INNER_RE = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i
const COMPLETE_SCRIPT_TAG_RE = /<script\b[^>]*>[\s\S]*?<\/script\s*>/gi
const STRAY_SCRIPT_TAG_RE = /<\/?script\b[^>]*>/gi
const DOCTYPE_RE = /<!doctype\b[^>]*>/gi
const HTML_SHELL_TAG_RE = /<\/?html\b[^>]*>/gi
const COMPLETE_HEAD_TAG_RE = /<head\b[^>]*>[\s\S]*?<\/head\s*>/gi
const SAFE_BLOB_URL_RE = /^blob:[^\s"'<>]+$/i
const DECLARED_FN_RE = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g
const WINDOW_FN_ASSIGN_RE = /\bwindow\.([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function\b/g
const SIMPLE_CALL_RE = /^\s*([A-Za-z_$][\w$]*)\s*\(([^()]*)\)\s*;?\s*$/
const FORBIDDEN_FN_NAMES = new Set(['__proto__', 'constructor', 'prototype', 'eval', 'Function'])

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function escapeHtmlAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function assertSafeBlobScriptUrl(url: string, label: string): string {
  const trimmed = url.trim()
  if (!SAFE_BLOB_URL_RE.test(trimmed)) {
    throw new Error(`[IntelligenceUiSandbox] ${label} must be a valid blob: URL`)
  }
  return trimmed
}

function stripScriptTags(html: string): string {
  if (!html) return ''
  return html.replace(COMPLETE_SCRIPT_TAG_RE, '').replace(STRAY_SCRIPT_TAG_RE, '')
}

function extractBodyFragment(html: string): string {
  if (!html) return ''
  const bodyMatch = BODY_INNER_RE.exec(html)
  if (bodyMatch) return bodyMatch[1] ?? ''
  return html
    .replace(DOCTYPE_RE, '')
    .replace(COMPLETE_HEAD_TAG_RE, '')
    .replace(HTML_SHELL_TAG_RE, '')
}

/**
 * Strips single-line comments, block comments, and string/template literal contents from JS
 * source so static function-declaration extraction cannot be spoofed by commented or quoted text.
 */
function stripJsCommentsAndStrings(code: string): string {
  let out = ''
  let i = 0
  const len = code.length

  while (i < len) {
    const ch = code[i]!
    const next = code[i + 1]

    // Single-line comment `// ...`
    if (ch === '/' && next === '/') {
      out += '  '
      i += 2
      while (i < len && code[i] !== '\n') {
        out += ' '
        i++
      }
      continue
    }

    // Block comment `/* ... */`
    if (ch === '/' && next === '*') {
      out += '  '
      i += 2
      while (i < len) {
        if (code[i] === '*' && code[i + 1] === '/') {
          out += '  '
          i += 2
          break
        }
        out += code[i] === '\n' ? '\n' : ' '
        i++
      }
      continue
    }

    // String or template literal `'...'`, `"..."`, `` `...` ``
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch
      out += '""'
      i++
      while (i < len) {
        const c = code[i]!
        if (c === '\\') {
          i += 2
          continue
        }
        if (c === quote) {
          i++
          break
        }
        i++
      }
      continue
    }

    out += ch
    i++
  }

  return out
}

/** Extracts top-level function identifiers declared in `spec.jsFunctions` (outside comments/strings). */
export function extractDeclaredFunctionNames(jsFunctions: string | undefined): string[] {
  if (!jsFunctions) return []
  const cleaned = stripJsCommentsAndStrings(jsFunctions)
  const names = new Set<string>()
  for (const regex of [DECLARED_FN_RE, WINDOW_FN_ASSIGN_RE]) {
    regex.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = regex.exec(cleaned)) !== null) {
      const name = match[1]
      if (name && !FORBIDDEN_FN_NAMES.has(name)) {
        names.add(name)
      }
    }
  }
  return [...names]
}

function parseSafeCallArguments(rawArgs: string): unknown[] | null {
  const trimmed = rawArgs.trim()
  if (!trimmed) return []

  const args: unknown[] = []
  let i = 0
  const len = trimmed.length

  while (i < len) {
    while (i < len && /\s/.test(trimmed[i]!)) i++
    if (i >= len) break

    const ch = trimmed[i]!
    if (ch === "'" || ch === '"') {
      const quote = ch
      i++
      let str = ''
      let closed = false
      while (i < len) {
        const c = trimmed[i]!
        if (c === '\\' && i + 1 < len) {
          const esc = trimmed[i + 1]!
          if (esc === 'n') str += '\n'
          else if (esc === 'r') str += '\r'
          else if (esc === 't') str += '\t'
          else str += esc
          i += 2
          continue
        }
        if (c === quote) {
          i++
          closed = true
          break
        }
        str += c
        i++
      }
      if (!closed) return null
      args.push(str)
    } else {
      let end = i
      while (end < len && trimmed[end] !== ',') end++
      const token = trimmed.slice(i, end).trim()
      i = end
      if (token === 'true') args.push(true)
      else if (token === 'false') args.push(false)
      else if (token === 'null') args.push(null)
      else if (token === 'this') args.push({ __tuffRef: 'this' })
      else if (token === 'event') args.push({ __tuffRef: 'event' })
      else if (/^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(token)) args.push(Number(token))
      else return null
    }

    while (i < len && /\s/.test(trimmed[i]!)) i++
    if (i < len) {
      if (trimmed[i] !== ',') return null
      i++
    }
  }

  return args
}

const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'textarea', 'title', 'xmp'])

function isAsciiWs(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f'
}

function isTagNameStart(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122)
}

function isTagNameChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    ch === '-' ||
    ch === ':'
  )
}

const SAFE_INLINE_EVENT_ATTRS: Record<string, { fnAttr: string; argsAttr: string }> = {
  onclick: { fnAttr: 'data-tuff-click-fn', argsAttr: 'data-tuff-click-args' },
  oninput: { fnAttr: 'data-tuff-input-fn', argsAttr: 'data-tuff-input-args' },
  onchange: { fnAttr: 'data-tuff-change-fn', argsAttr: 'data-tuff-change-args' },
  onsubmit: { fnAttr: 'data-tuff-submit-fn', argsAttr: 'data-tuff-submit-args' }
}

/**
 * Tag- and attribute-aware HTML scanner that rewrites ONLY genuine declarative inline event
 * attributes (`onclick`, `oninput`, `onchange`, `onsubmit`) invoking declared `jsFunctions`
 * into safe `data-tuff-*-fn` / `data-tuff-*-args` delegation attributes.
 *
 * Preserves HTML comments, raw-text elements (`style`, `textarea`, `title`, `script`, `xmp`),
 * text nodes (e.g. `<code>onclick="run()"</code>`), and other quoted attribute values verbatim so
 * attribute breakout and text corruption are impossible.
 */
export function rewriteSafeInlineEventHandlers(
  html: string,
  declaredFunctions: ReadonlySet<string>
): string {
  if (
    !html ||
    declaredFunctions.size === 0 ||
    !/\bon(?:click|input|change|submit)\s*=/i.test(html)
  ) {
    return html
  }

  let out = ''
  let i = 0
  const len = html.length

  while (i < len) {
    const lt = html.indexOf('<', i)
    if (lt === -1) {
      out += html.slice(i)
      break
    }

    // Copy text node verbatim before `<`.
    if (lt > i) {
      out += html.slice(i, lt)
      i = lt
    }

    // 1. Preserve HTML comments `<!-- ... -->` verbatim.
    if (html.startsWith('<!--', i)) {
      const end = html.indexOf('-->', i + 4)
      if (end === -1) {
        out += html.slice(i)
        break
      }
      out += html.slice(i, end + 3)
      i = end + 3
      continue
    }

    // 2. Preserve declarations `<!...>` and processing instructions `<?...>` verbatim.
    const nextChar = html[i + 1]
    if (!nextChar || nextChar === '!' || nextChar === '?' || nextChar === '/') {
      const gt = html.indexOf('>', i + 1)
      if (gt === -1) {
        out += html.slice(i)
        break
      }
      out += html.slice(i, gt + 1)
      i = gt + 1
      continue
    }

    if (!isTagNameStart(nextChar)) {
      out += '<'
      i++
      continue
    }

    // 3. Parse open tag name.
    let nameEnd = i + 2
    while (nameEnd < len && isTagNameChar(html[nameEnd]!)) {
      nameEnd++
    }
    const tagLower = html.slice(i + 1, nameEnd).toLowerCase()

    // 4. Preserve raw-text elements (`style`, `textarea`, `title`, `script`, `xmp`) verbatim.
    if (RAW_TEXT_ELEMENTS.has(tagLower)) {
      // Find end of start tag respecting quoted attributes first.
      let cursor = nameEnd
      let quote: string | null = null
      while (cursor < len) {
        const c = html[cursor]!
        if (quote) {
          if (c === quote) quote = null
        } else if (c === '"' || c === "'") {
          quote = c
        } else if (c === '>') {
          cursor++
          break
        }
        cursor++
      }
      const closeRe = new RegExp(`</${tagLower}\\s*>`, 'i')
      const closeMatch = closeRe.exec(html.slice(cursor))
      if (!closeMatch) {
        out += html.slice(i)
        break
      }
      const endPos = cursor + closeMatch.index + closeMatch[0].length
      out += html.slice(i, endPos)
      i = endPos
      continue
    }

    // 5. Scan genuine attributes on this open tag until unquoted `>` or `/>`.
    let tagOut = html.slice(i, nameEnd)
    let cursor = nameEnd
    let tagClosed = false

    while (cursor < len) {
      const wsStart = cursor
      while (cursor < len && isAsciiWs(html[cursor]!)) cursor++
      const leadingWs = html.slice(wsStart, cursor)

      if (cursor >= len) {
        tagOut += leadingWs
        break
      }

      if (html[cursor] === '>') {
        tagOut += leadingWs + '>'
        cursor++
        tagClosed = true
        break
      }

      if (html[cursor] === '/' && html[cursor + 1] === '>') {
        tagOut += leadingWs + '/>'
        cursor += 2
        tagClosed = true
        break
      }

      // Read attribute name.
      const attrStart = cursor
      while (
        cursor < len &&
        !isAsciiWs(html[cursor]!) &&
        html[cursor] !== '=' &&
        html[cursor] !== '>' &&
        html[cursor] !== '/'
      ) {
        cursor++
      }
      const attrNameEnd = cursor
      const attrName = html.slice(attrStart, attrNameEnd)
      if (!attrName) {
        tagOut += leadingWs + html[cursor]!
        cursor++
        continue
      }

      // Optional `= value`.
      let afterName = cursor
      while (afterName < len && isAsciiWs(html[afterName]!)) afterName++

      let rawValue: string | null = null
      let attrEnd = attrNameEnd

      if (afterName < len && html[afterName] === '=') {
        let valStart = afterName + 1
        while (valStart < len && isAsciiWs(html[valStart]!)) valStart++
        if (valStart < len && (html[valStart] === '"' || html[valStart] === "'")) {
          const quote = html[valStart]!
          const closeQuote = html.indexOf(quote, valStart + 1)
          if (closeQuote === -1) {
            // Unclosed attribute quote — copy remainder of HTML untouched to avoid corruption.
            tagOut += leadingWs + html.slice(attrStart)
            cursor = len
            break
          }
          rawValue = html.slice(valStart + 1, closeQuote)
          attrEnd = closeQuote + 1
        } else {
          let unquotedEnd = valStart
          while (unquotedEnd < len && !isAsciiWs(html[unquotedEnd]!) && html[unquotedEnd] !== '>') {
            unquotedEnd++
          }
          rawValue = html.slice(valStart, unquotedEnd)
          attrEnd = unquotedEnd
        }
      }

      const rawAttrSlice = html.slice(attrStart, attrEnd)
      cursor = attrEnd

      const mappedEvent = SAFE_INLINE_EVENT_ATTRS[attrName.toLowerCase()]
      if (mappedEvent && rawValue !== null) {
        const decodedValue = decodeHtmlAttributeEntities(rawValue).trim()
        const callMatch = SIMPLE_CALL_RE.exec(decodedValue)
        if (callMatch) {
          const fnName = callMatch[1]!
          if (declaredFunctions.has(fnName) && !FORBIDDEN_FN_NAMES.has(fnName)) {
            const parsedArgs = parseSafeCallArguments(callMatch[2] ?? '')
            if (parsedArgs !== null) {
              const encodedArgs = escapeHtmlAttribute(JSON.stringify(parsedArgs))
              const sep = leadingWs || ' '
              tagOut += `${sep}${mappedEvent.fnAttr}="${escapeHtmlAttribute(fnName)}" ${mappedEvent.argsAttr}="${encodedArgs}"`
              continue
            }
          }
        }
      }

      tagOut += leadingWs + rawAttrSlice
    }

    out += tagOut
    i = tagClosed ? cursor : len
  }

  return out
}

/** Backward-compatible alias preserving `rewriteSafeInlineClickHandlers` export. */
export const rewriteSafeInlineClickHandlers = rewriteSafeInlineEventHandlers

const META_CSP_TAG_RE = /<meta\s+http-equiv="Content-Security-Policy"\s+content="[^"]*">/i

/**
 * Builds standalone HTML for CoreApp's Side Canvas (`HomeSideCanvasPane` / `TdsDesignCanvas`),
 * enforcing `SANDBOX_UI_FINAL_CSP` (`script-src blob:`, zero `'unsafe-inline'`, zero network)
 * so `TdsDesignCanvas`'s `rewriteInlineScripts: true` blob scripts execute cleanly without
 * conflicting with the standalone export's `'unsafe-inline'` meta CSP.
 */
function decodeHtmlAttributeEntities(raw: string): string {
  if (!raw || !raw.includes('&')) return raw
  return raw.replace(
    /&(#x[0-9a-fA-F]+|#[0-9]+|quot|apos|amp|lt|gt);/gi,
    (match, entity: string) => {
      const lower = entity.toLowerCase()
      if (lower === 'quot') return '"'
      if (lower === 'apos') return "'"
      if (lower === 'amp') return '&'
      if (lower === 'lt') return '<'
      if (lower === 'gt') return '>'
      if (lower.startsWith('#x')) {
        const code = Number.parseInt(lower.slice(2), 16)
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match
      }
      if (lower.startsWith('#')) {
        const code = Number.parseInt(lower.slice(1), 10)
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match
      }
      return match
    }
  )
}

function buildSideCanvasClickDelegationScript(declaredFunctions: readonly string[]): string {
  const safeList = declaredFunctions.filter((name) => name && !FORBIDDEN_FN_NAMES.has(name))
  if (safeList.length === 0) return ''
  return [
    '(function () {',
    `  var ALLOWED = ${JSON.stringify(safeList)};`,
    '  var MAP = Object.create(null);',
    '  for (var i = 0; i < ALLOWED.length; i++) MAP[ALLOWED[i]] = true;',
    '  document.addEventListener("click", function (event) {',
    '    var target = event && event.target;',
    '    if (!target || typeof target.closest !== "function") return;',
    '    var el = target.closest("[data-tuff-click-fn]");',
    '    if (!el) return;',
    '    var fnName = el.getAttribute("data-tuff-click-fn") || "";',
    '    if (!fnName || !MAP[fnName]) return;',
    '    var fn = window[fnName];',
    '    if (typeof fn !== "function") return;',
    '    var args = [];',
    '    var rawArgs = el.getAttribute("data-tuff-click-args");',
    '    if (rawArgs) {',
    '      try {',
    '        var parsed = JSON.parse(rawArgs);',
    '        if (Array.isArray(parsed)) {',
    '          for (var j = 0; j < parsed.length; j++) {',
    '            var item = parsed[j];',
    '            if (item && typeof item === "object" && item.__tuffRef === "this") args.push(el);',
    '            else if (item && typeof item === "object" && item.__tuffRef === "event") args.push(event);',
    '            else args.push(item);',
    '          }',
    '        }',
    '      } catch (parseErr) { void parseErr; }',
    '    }',
    '    fn.apply(el, args);',
    '  }, true);',
    '})();'
  ].join('\n')
}

export function buildSideCanvasSandboxHtml(
  spec: SandboxUiSpec,
  theme: SandboxUiThemeSnapshot
): string {
  const declaredFunctions = extractDeclaredFunctionNames(spec.jsFunctions)
  const declaredSet = new Set(declaredFunctions)
  const rewrittenHtml = rewriteSafeInlineClickHandlers(spec.html, declaredSet)
  const delegationJs = buildSideCanvasClickDelegationScript(declaredFunctions)
  const rewrittenSpec: SandboxUiSpec = {
    ...spec,
    html: rewrittenHtml,
    ...(delegationJs
      ? { jsFunctions: spec.jsFunctions ? `${spec.jsFunctions}\n\n${delegationJs}` : delegationJs }
      : {})
  }
  const standalone = assembleStandaloneSandboxHtml(rewrittenSpec, theme)
  const canvasMeta = `<meta http-equiv="Content-Security-Policy" content="${SANDBOX_UI_FINAL_CSP}">`
  if (META_CSP_TAG_RE.test(standalone)) {
    return standalone.replace(META_CSP_TAG_RE, canvasMeta)
  }
  return standalone.replace(/<head\b[^>]*>/i, (match) => `${match}\n  ${canvasMeta}`)
}

/**
 * Builds the zero-script, read-only `srcdoc` used during progressive HTML streaming.
 * Contains ZERO `<script>` tags and enforces `script-src 'none'`.
 */
export function buildStreamingPreviewSrcdoc(
  state: PartialSandboxUiState,
  theme: SandboxUiThemeSnapshot
): string {
  const title = escapeHtmlText(state.title?.trim() || 'Tuff Intelligence UI')
  const baseCss = escapeStyleClose(buildFramelessBaseStylesheet(theme, { streamingPreview: true }))
  const userCss = state.css ? escapeStyleClose(neutralizeViewportHeightCss(state.css).css) : ''
  const previewBody = stripScriptTags(state.previewHtml)

  return [
    '<!doctype html>',
    `<html lang="en" data-theme="${theme.appearance}" data-reduced-motion="${theme.reducedMotion ? 'true' : 'false'}">`,
    '<head>',
    `  <meta http-equiv="Content-Security-Policy" content="${SANDBOX_UI_STREAMING_CSP}">`,
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${title}</title>`,
    `  <style data-tuff-base>\n${baseCss}\n  </style>`,
    ...(userCss ? [`  <style data-tuff-widget>\n${userCss}\n  </style>`] : []),
    '</head>',
    '<body>',
    previewBody,
    '</body>',
    '</html>'
  ].join('\n')
}

/**
 * Builds the finalized interactive sandbox `srcdoc`.
 * Loads all JS exclusively via host-created `blob:` `<script src="blob:...">` tags
 * (zero inline `<script>`, zero `'unsafe-eval'`, strict `<meta>` CSP first in `<head>`).
 */
export function buildFinalSandboxSrcdoc(
  spec: SandboxUiSpec,
  theme: SandboxUiThemeSnapshot,
  bootstrapBlobUrl: string,
  userCodeBlobUrl?: string | null,
  libraryBlobUrls?: readonly string[]
): string {
  const safeBootstrapUrl = assertSafeBlobScriptUrl(bootstrapBlobUrl, 'bootstrapBlobUrl')
  const safeLibraryUrls = (libraryBlobUrls ?? []).map((url, idx) =>
    assertSafeBlobScriptUrl(url, `libraryBlobUrls[${idx}]`)
  )
  const safeUserCodeUrl = userCodeBlobUrl
    ? assertSafeBlobScriptUrl(userCodeBlobUrl, 'userCodeBlobUrl')
    : null

  const title = escapeHtmlText(spec.title?.trim() || 'Tuff Intelligence UI')
  const baseCss = escapeStyleClose(buildFramelessBaseStylesheet(theme, { streamingPreview: false }))
  const userCss = spec.css ? escapeStyleClose(neutralizeViewportHeightCss(spec.css).css) : ''

  const declaredFns = new Set(extractDeclaredFunctionNames(spec.jsFunctions))
  const sanitizedBody = rewriteSafeInlineEventHandlers(
    stripScriptTags(extractBodyFragment(spec.html)),
    declaredFns
  )

  const scriptTags = [
    `  <script src="${escapeHtmlAttribute(safeBootstrapUrl)}"></script>`,
    ...safeLibraryUrls.map((url) => `  <script src="${escapeHtmlAttribute(url)}"></script>`),
    ...(safeUserCodeUrl
      ? [`  <script src="${escapeHtmlAttribute(safeUserCodeUrl)}"></script>`]
      : [])
  ]

  return [
    '<!doctype html>',
    `<html lang="en" data-theme="${theme.appearance}" data-reduced-motion="${theme.reducedMotion ? 'true' : 'false'}">`,
    '<head>',
    `  <meta http-equiv="Content-Security-Policy" content="${SANDBOX_UI_FINAL_CSP}">`,
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <title>${title}</title>`,
    `  <style data-tuff-base>\n${baseCss}\n  </style>`,
    ...(userCss ? [`  <style data-tuff-widget>\n${userCss}\n  </style>`] : []),
    '</head>',
    '<body>',
    sanitizedBody,
    ...scriptTags,
    '</body>',
    '</html>'
  ].join('\n')
}

export interface CreatedSandboxDocument {
  srcdoc: string
  bootstrapBlobUrl: string
  libraryBlobUrls: string[]
  userCodeBlobUrl: string | null
  revoke: () => void
}

/**
 * Creates host-owned `blob:` script URLs for the guest bootstrapper, optional allowlisted
 * offline visualization libraries (L030), and optional user code, builds the CSP-hardened
 * `srcdoc`, and returns an idempotent `revoke()` disposer.
 */
export function createFinalSandboxDocument(options: {
  spec: SandboxUiSpec & {
    libraries?: readonly SandboxUiLibraryId[]
    actions?: readonly SandboxUiDeclaredAction[]
  }
  theme: SandboxUiThemeSnapshot
  nonce: string
  initialState?: Record<string, unknown>
  libraries?: readonly SandboxUiLibraryId[]
  enforceUserActivation?: boolean
}): CreatedSandboxDocument {
  const declaredClickFunctions = extractDeclaredFunctionNames(options.spec.jsFunctions)
  const declaredActionIds = (options.spec.actions ?? []).map((act) => act.id)
  const requestedLibraries = options.libraries ?? options.spec.libraries
  const userCodeSource = buildSandboxUserCodeScript(options.spec, options.nonce)
  const bootstrapSource = buildSandboxGuestBootstrapScript({
    nonce: options.nonce,
    initialTheme: options.theme,
    hasUserScript: userCodeSource !== null,
    declaredClickFunctions,
    declaredActionIds,
    enforceUserActivation: options.enforceUserActivation,
    initialState: options.initialState
  })

  const bootstrapBlobUrl = URL.createObjectURL(
    new Blob([bootstrapSource], { type: 'text/javascript' })
  )

  let libraryBlobUrls: string[] = []
  let userCodeBlobUrl: string | null = null
  try {
    if (requestedLibraries && requestedLibraries.length > 0) {
      const createdLibs = createOfflineVizBlobUrls(requestedLibraries)
      if (!createdLibs.ok) {
        throw new Error(createdLibs.error)
      }
      libraryBlobUrls = createdLibs.handles.map((handle) => handle.blobUrl)
    }

    if (userCodeSource !== null) {
      userCodeBlobUrl = URL.createObjectURL(new Blob([userCodeSource], { type: 'text/javascript' }))
    }

    const srcdoc = buildFinalSandboxSrcdoc(
      options.spec,
      options.theme,
      bootstrapBlobUrl,
      userCodeBlobUrl,
      libraryBlobUrls
    )

    let revoked = false
    const revoke = (): void => {
      if (revoked) return
      revoked = true
      try {
        URL.revokeObjectURL(bootstrapBlobUrl)
      } catch (revokeErr) {
        void revokeErr
      }
      if (libraryBlobUrls.length > 0) {
        revokeOfflineVizBlobUrls(libraryBlobUrls)
      }
      if (userCodeBlobUrl) {
        try {
          URL.revokeObjectURL(userCodeBlobUrl)
        } catch (revokeErr) {
          void revokeErr
        }
      }
    }

    return {
      srcdoc,
      bootstrapBlobUrl,
      libraryBlobUrls,
      userCodeBlobUrl,
      revoke
    }
  } catch (error) {
    try {
      URL.revokeObjectURL(bootstrapBlobUrl)
    } catch (cleanupErr) {
      void cleanupErr
    }
    if (libraryBlobUrls.length > 0) {
      revokeOfflineVizBlobUrls(libraryBlobUrls)
    }
    if (userCodeBlobUrl) {
      try {
        URL.revokeObjectURL(userCodeBlobUrl)
      } catch (cleanupErr) {
        void cleanupErr
      }
    }
    throw error
  }
}
