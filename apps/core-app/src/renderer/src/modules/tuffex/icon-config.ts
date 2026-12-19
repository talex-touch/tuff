import type { TxIconConfig, TxIconGlyph } from '@talex-touch/tuffex/icon'
import type { IconGlyphPayload } from '@talex-touch/utils/transport/events/types/app'
import { hasDocument } from '@talex-touch/utils/env'
import { toTfileUrl } from '@talex-touch/utils/network'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { AppEvents } from '@talex-touch/utils/transport/events'
import { shallowReactive } from 'vue'

const ICONIFY_CLASS_RE = /^(?:i-)?(ri|carbon|simple-icons)-([a-z0-9-]+)$/
const GLOBAL_ICON_SELECTOR_RE = /^\.(i-(?:ri|carbon|simple-icons)-[a-z0-9-]+)$/
const SVG_DATA_URI_RE = /url\(\s*["']?data:image\/svg\+xml/i
const MAX_BATCH_SIZE = 64
const MAX_GLYPH_CACHE_ENTRIES = 512
const MAX_TRANSPORT_RETRIES = 3
const RETRY_BASE_DELAY_MS = 150

/**
 * Global manifest populated by Vite's `injectCompiledIconClassesPlugin` (appended on a trailing
 * line before any `//# sourceMappingURL=` comment so source-map column offsets are never shifted).
 *
 * Packaged Electron windows load `file://` HTML with `webSecurity: true`, which gives the document
 * an opaque origin so `document.styleSheets[i].cssRules` throws `SecurityError`. Using a build-time
 * compiled manifest keeps every built-in icon on the O(1) zero-IPC Frame-0 CSS fast path.
 */
declare global {
  var __TUFF_COMPILED_ICON_CLASSES__: string | undefined
}

function parseCompiledIconClasses(raw: string | undefined): string[] {
  if (!raw) return []
  return raw.split(' ').filter(Boolean)
}

let compiledIconManifestLoaded = false
const compiledIconClassSet = new Set<string>()

function ensureCompiledIconClassSetLoaded(): void {
  if (compiledIconManifestLoaded) return
  compiledIconManifestLoaded = true
  for (const cls of parseCompiledIconClasses(globalThis.__TUFF_COMPILED_ICON_CLASSES__)) {
    compiledIconClassSet.add(cls)
  }
}

const glyphCache = shallowReactive(new Map<string, TxIconGlyph | null>())
const failedAttempts = new Map<string, number>()
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>()
const inFlightClasses = new Set<string>()
const pendingBatch = new Set<string>()
let batchScheduled = false

let cachedCssIconSet = new Set<string>()
let cachedStyleSheetSignature = ''

function normalizeIconSource(source: string): string {
  const raw = source.trim()
  if (raw.startsWith('i-/api/')) return raw.slice(2)
  return raw
}

function isWindowsAbsolutePath(source: string): boolean {
  return /^[a-z]:[\\/]/i.test(source)
}

function isLocalFileSource(source: string): boolean {
  if (!source) return false
  if (source.startsWith('file:') || source.startsWith('tfile:')) return true
  if (source.startsWith('\\\\')) return true
  if (isWindowsAbsolutePath(source)) return true
  return source.startsWith('/') && !source.startsWith('/api/')
}

export function resolveCoreAppIconUrl(source: string, type: 'url' | 'file'): string {
  const normalized = normalizeIconSource(source)
  if (!normalized) return ''
  if (type === 'file') {
    return toTfileUrl(normalized)
  }
  if (isLocalFileSource(normalized)) {
    return toTfileUrl(normalized)
  }
  return normalized
}

export async function fetchCoreAppSvgContent(url: string): Promise<string> {
  const { useSvgContent } = await import('~/modules/hooks/useSvgContent')
  const { content, error, fetchSvgContent, setUrl } = useSvgContent('', false)
  setUrl(url)
  await fetchSvgContent()
  if (error.value) {
    throw error.value
  }
  return content.value ?? ''
}

function isGlyphStyleRule(rule: CSSStyleRule): boolean {
  const unIcon = rule.style?.getPropertyValue?.('--un-icon')?.trim()
  if (unIcon) return true
  const cssText = rule.cssText ?? ''
  return cssText.includes('--un-icon') || SVG_DATA_URI_RE.test(cssText)
}

function isLayerBlockRule(rule: CSSRule): boolean {
  const ctorName = rule.constructor?.name
  if (ctorName === 'CSSLayerBlockRule') return true
  if (ctorName === 'CSSScopeRule') return false
  return /^\s*@layer\b/i.test(rule.cssText ?? '')
}

function collectCssRules(rules: CSSRuleList, out: Set<string>): void {
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i]
    if (!rule) continue
    if ('selectorText' in rule && typeof rule.selectorText === 'string') {
      const styleRule = rule as CSSStyleRule
      const selectorText = styleRule.selectorText
      if (selectorText.includes('.i-') && isGlyphStyleRule(styleRule)) {
        for (const rawSelector of selectorText.split(',')) {
          const match = GLOBAL_ICON_SELECTOR_RE.exec(rawSelector.trim())
          if (match) {
            out.add(match[1]!)
          }
        }
      }
      continue
    }
    if ('cssRules' in rule && rule.cssRules && isLayerBlockRule(rule)) {
      collectCssRules(rule.cssRules as CSSRuleList, out)
    }
  }
}

function isIconClassDefinedInStylesheets(className: string): boolean {
  if (!hasDocument() || !document.styleSheets) return false
  const sheetCount = document.styleSheets.length
  const parts: string[] = [String(sheetCount)]
  const readableSheets: CSSStyleSheet[] = []
  for (let i = 0; i < sheetCount; i += 1) {
    const sheet = document.styleSheets[i]
    if (!sheet) continue
    try {
      const rules = sheet.cssRules
      if (rules) {
        parts.push(String(rules.length))
        readableSheets.push(sheet)
      } else {
        parts.push('0')
      }
    } catch {
      parts.push('x')
    }
  }
  const signature = parts.join(':')
  if (signature !== cachedStyleSheetSignature) {
    const nextSet = new Set<string>()
    for (const sheet of readableSheets) {
      try {
        if (sheet.cssRules) {
          collectCssRules(sheet.cssRules, nextSet)
        }
      } catch {
        // Ignore cross-origin or unreadable stylesheets.
      }
    }
    cachedCssIconSet = nextSet
    cachedStyleSheetSignature = signature
  }
  return cachedCssIconSet.has(className)
}

export function encodeIconGlyphMaskUrl(glyph: IconGlyphPayload): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${glyph.w} ${glyph.h}">${glyph.body}</svg>`
  const encoded = encodeURIComponent(svg)
    .replace(/'/g, '%27')
    .replace(/%20/g, ' ')
    .replace(/%3D/g, '=')
    .replace(/%3A/g, ':')
    .replace(/%2F/g, '/')
  return `data:image/svg+xml;utf8,${encoded}`
}

function normalizeIconifyClassName(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes(' ')) return null
  const match = ICONIFY_CLASS_RE.exec(trimmed)
  if (!match) return null
  return `i-${match[1]}-${match[2]}`
}

function setGlyphCacheEntry(cls: string, value: TxIconGlyph | null): void {
  if (!glyphCache.has(cls) && glyphCache.size >= MAX_GLYPH_CACHE_ENTRIES) {
    const oldestKey = glyphCache.keys().next().value
    if (oldestKey !== undefined) {
      glyphCache.delete(oldestKey)
    }
  }
  glyphCache.set(cls, value)
}

function clearRetryTimer(cls: string): void {
  const timer = retryTimers.get(cls)
  if (timer !== undefined) {
    clearTimeout(timer)
    retryTimers.delete(cls)
  }
}

function enqueueGlyphLookup(cls: string): void {
  if (inFlightClasses.has(cls)) return
  inFlightClasses.add(cls)
  pendingBatch.add(cls)
  if (!batchScheduled) {
    batchScheduled = true
    queueMicrotask(() => {
      void flushPendingGlyphBatch()
    })
  }
}

function recordTransientFailure(cls: string): void {
  inFlightClasses.delete(cls)
  if (!failedAttempts.has(cls) && failedAttempts.size >= MAX_GLYPH_CACHE_ENTRIES) {
    const oldestKey = failedAttempts.keys().next().value
    if (oldestKey !== undefined) {
      failedAttempts.delete(oldestKey)
      clearRetryTimer(oldestKey)
    }
  }
  const attempts = (failedAttempts.get(cls) ?? 0) + 1
  failedAttempts.set(cls, attempts)
  if (attempts < MAX_TRANSPORT_RETRIES && !retryTimers.has(cls)) {
    const delayMs = RETRY_BASE_DELAY_MS * 2 ** (attempts - 1)
    const timer = setTimeout(() => {
      retryTimers.delete(cls)
      if (glyphCache.has(cls) || inFlightClasses.has(cls)) return
      enqueueGlyphLookup(cls)
    }, delayMs)
    retryTimers.set(cls, timer)
  }
}

async function flushPendingGlyphBatch(): Promise<void> {
  batchScheduled = false
  if (pendingBatch.size === 0) return

  const allClasses = [...pendingBatch]
  pendingBatch.clear()

  let transport: ReturnType<typeof useTuffTransport>
  try {
    transport = useTuffTransport()
  } catch {
    for (const cls of allClasses) {
      recordTransientFailure(cls)
    }
    return
  }

  for (let offset = 0; offset < allClasses.length; offset += MAX_BATCH_SIZE) {
    const slice = allClasses.slice(offset, offset + MAX_BATCH_SIZE)
    try {
      const response = await transport.send(AppEvents.icon.resolveGlyph, { classes: slice })
      const resolvedMap = response?.glyphs ?? {}
      for (const cls of slice) {
        failedAttempts.delete(cls)
        clearRetryTimer(cls)
        const entry = Object.hasOwn(resolvedMap, cls) ? resolvedMap[cls] : null
        if (entry && typeof entry.body === 'string' && entry.body.length > 0) {
          setGlyphCacheEntry(cls, Object.freeze({ maskUrl: encodeIconGlyphMaskUrl(entry) }))
        } else {
          setGlyphCacheEntry(cls, null)
        }
        inFlightClasses.delete(cls)
      }
    } catch {
      for (const cls of slice) {
        recordTransientFailure(cls)
      }
    }
  }
}

/**
 * Runtime `TxIconConfig.classGlyph` resolver backed by the main-process Brotli Icon Atlas.
 *
 * - Frame-0 fast path: returns `null` immediately when the exact rendered class is present in the
 *   build-time UnoCSS icon manifest (safe under packaged `file://` + `webSecurity: true`) or in
 *   readable loaded CSS stylesheets (zero IPC, synchronous CSS rendering).
 * - Runtime atlas path: coalesces unseen dynamic/plugin `i-(ri|carbon|simple-icons)-*` classes in
 *   the same render pass into a single microtask-batched IPC request and caches the encoded SVG
 *   mask URL reactively in a bounded cache. While in-flight it returns `null` so any CSS-styled
 *   icon renders immediately without being blanked by an empty `<svg>`, and upgrades reactively
 *   when the atlas payload resolves.
 */
export function resolveCoreAppClassGlyph(className: string): TxIconGlyph | null {
  const trimmed = className.trim()
  const normalized = normalizeIconifyClassName(trimmed)
  if (!normalized) return null

  ensureCompiledIconClassSetLoaded()
  if (
    trimmed === normalized &&
    (compiledIconClassSet.has(normalized) || isIconClassDefinedInStylesheets(normalized))
  ) {
    return null
  }

  // Always read `glyphCache.get(normalized)` so Vue tracks reactive updates for this key.
  const cached = glyphCache.get(normalized)
  if (cached !== undefined) {
    return cached
  }

  if ((failedAttempts.get(normalized) ?? 0) >= MAX_TRANSPORT_RETRIES) {
    return null
  }

  if (!inFlightClasses.has(normalized) && !retryTimers.has(normalized)) {
    enqueueGlyphLookup(normalized)
  }

  return null
}

export function setCompiledIconClassesForTesting(classes: readonly string[]): void {
  compiledIconManifestLoaded = true
  compiledIconClassSet.clear()
  for (const cls of classes) {
    if (cls) compiledIconClassSet.add(cls)
  }
}

export function resetCoreAppClassGlyphCacheForTesting(): void {
  for (const timer of retryTimers.values()) {
    clearTimeout(timer)
  }
  retryTimers.clear()
  glyphCache.clear()
  failedAttempts.clear()
  inFlightClasses.clear()
  pendingBatch.clear()
  batchScheduled = false
  cachedCssIconSet = new Set<string>()
  cachedStyleSheetSignature = ''
  compiledIconManifestLoaded = false
  compiledIconClassSet.clear()
}

export function createCoreAppIconConfig(): TxIconConfig {
  return {
    fileProtocol: 'tfile://',
    urlResolver: resolveCoreAppIconUrl,
    svgFetcher: fetchCoreAppSvgContent,
    classGlyph: resolveCoreAppClassGlyph
  }
}
