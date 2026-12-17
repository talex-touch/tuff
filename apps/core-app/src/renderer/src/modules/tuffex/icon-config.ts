import type { TxIconConfig, TxIconGlyph } from '@talex-touch/tuffex/icon'
import type { IconGlyphPayload } from '@talex-touch/utils/transport/events/types/app'
import { hasDocument } from '@talex-touch/utils/env'
import { toTfileUrl } from '@talex-touch/utils/network'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { AppEvents } from '@talex-touch/utils/transport/events'
import { shallowReactive } from 'vue'

const ICONIFY_CLASS_RE = /^(?:i-)?(ri|carbon|simple-icons)-([a-z0-9-]+)$/
const STYLESHEET_ICON_SELECTOR_RE = /\.(i-(?:ri|carbon|simple-icons)-[a-z0-9-]+)(?=[,:{.\s]|$)/g
const MAX_BATCH_SIZE = 64

const PENDING_GLYPH: TxIconGlyph = Object.freeze({ d: '' })
const glyphCache = shallowReactive(new Map<string, TxIconGlyph | null>())
const inFlightClasses = new Set<string>()
const pendingBatch = new Set<string>()
let batchScheduled = false

let cachedCssIconSet = new Set<string>()
let cachedStyleSheetCount = -1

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

function collectCssRules(rules: CSSRuleList, out: Set<string>): void {
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i]
    if (!rule) continue
    if ('selectorText' in rule && typeof rule.selectorText === 'string') {
      const selectorText = rule.selectorText
      if (selectorText.includes('.i-')) {
        STYLESHEET_ICON_SELECTOR_RE.lastIndex = 0
        let match: RegExpExecArray | null
        while ((match = STYLESHEET_ICON_SELECTOR_RE.exec(selectorText)) !== null) {
          out.add(match[1]!)
        }
      }
    }
    if ('cssRules' in rule && rule.cssRules) {
      collectCssRules(rule.cssRules as CSSRuleList, out)
    }
  }
}

function isIconClassDefinedInStylesheets(className: string): boolean {
  if (!hasDocument() || !document.styleSheets) return false
  const sheetCount = document.styleSheets.length
  if (sheetCount !== cachedStyleSheetCount) {
    const nextSet = new Set<string>()
    for (let i = 0; i < sheetCount; i += 1) {
      const sheet = document.styleSheets[i]
      if (!sheet) continue
      try {
        if (sheet.cssRules) {
          collectCssRules(sheet.cssRules, nextSet)
        }
      } catch {
        // Ignore cross-origin or unreadable stylesheets.
      }
    }
    cachedCssIconSet = nextSet
    cachedStyleSheetCount = sheetCount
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
      inFlightClasses.delete(cls)
      glyphCache.set(cls, null)
    }
    return
  }

  for (let offset = 0; offset < allClasses.length; offset += MAX_BATCH_SIZE) {
    const slice = allClasses.slice(offset, offset + MAX_BATCH_SIZE)
    try {
      const response = await transport.send(AppEvents.icon.resolveGlyph, { classes: slice })
      const resolvedMap = response?.glyphs ?? {}
      for (const cls of slice) {
        const entry = resolvedMap[cls]
        if (entry && typeof entry.body === 'string' && entry.body.length > 0) {
          glyphCache.set(cls, Object.freeze({ maskUrl: encodeIconGlyphMaskUrl(entry) }))
        } else {
          glyphCache.set(cls, null)
        }
        inFlightClasses.delete(cls)
      }
    } catch {
      for (const cls of slice) {
        inFlightClasses.delete(cls)
        glyphCache.set(cls, null)
      }
    }
  }
}

/**
 * Runtime `TxIconConfig.classGlyph` resolver backed by the main-process Brotli Icon Atlas.
 *
 * - Frame-0 fast path: returns `null` immediately when the class is already defined in loaded CSS
 *   stylesheets (zero IPC, synchronous CSS rendering).
 * - Runtime atlas path: coalesces unseen dynamic/plugin `i-(ri|carbon|simple-icons)-*` classes in
 *   the same render pass into a single microtask-batched IPC request and caches the encoded SVG
 *   mask URL reactively for the rest of the process lifetime.
 */
export function resolveCoreAppClassGlyph(className: string): TxIconGlyph | null {
  const normalized = normalizeIconifyClassName(className)
  if (!normalized) return null

  if (isIconClassDefinedInStylesheets(normalized)) {
    return null
  }

  if (glyphCache.has(normalized)) {
    return glyphCache.get(normalized) ?? null
  }

  if (!inFlightClasses.has(normalized)) {
    inFlightClasses.add(normalized)
    pendingBatch.add(normalized)
    if (!batchScheduled) {
      batchScheduled = true
      queueMicrotask(() => {
        void flushPendingGlyphBatch()
      })
    }
  }

  return PENDING_GLYPH
}

export function resetCoreAppClassGlyphCacheForTesting(): void {
  glyphCache.clear()
  inFlightClasses.clear()
  pendingBatch.clear()
  batchScheduled = false
  cachedCssIconSet = new Set<string>()
  cachedStyleSheetCount = -1
}

export function createCoreAppIconConfig(): TxIconConfig {
  return {
    fileProtocol: 'tfile://',
    urlResolver: resolveCoreAppIconUrl,
    svgFetcher: fetchCoreAppSvgContent,
    classGlyph: resolveCoreAppClassGlyph
  }
}
