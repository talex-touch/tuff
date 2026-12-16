/**
 * Lightweight, fail-closed swatch color validation and inline plugin SVG sanitization
 * for CoreBox result items (avoids pulling the full declarative form/detail schema bundle).
 */

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
const MAX_PLUGIN_SVG_BYTES = 32 * 1024

const FORBIDDEN_SVG_TAGS = new Set([
  'script',
  'foreignobject',
  'iframe',
  'object',
  'embed',
  'applet',
  'audio',
  'video',
  'link',
  'meta',
  'base',
  'style',
  'animate',
  'animatemotion',
  'animatetransform',
  'set'
])

export function validateSwatchColor(
  raw: unknown
): { ok: true; color: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'color-not-string' }
  }
  const color = raw.trim()
  if (!color || color.length > 128) {
    return { ok: false, reason: 'color-empty-or-too-long' }
  }
  const hasControlChar = Array.from(color).some((ch) => {
    const code = ch.charCodeAt(0)
    return code <= 0x1f || code === 0x7f
  })
  if (hasControlChar || /[;{}'"\\]/.test(color) || color.includes('/*')) {
    return { ok: false, reason: 'color-disallowed-characters' }
  }
  if (HEX_COLOR_RE.test(color)) {
    return { ok: true, color }
  }
  if (/^(rgba?|hsla?|oklch)\([^()]{1,100}\)$/i.test(color)) {
    return { ok: true, color }
  }
  return { ok: false, reason: 'color-unsupported-format' }
}

export function sanitizePluginSvg(
  raw: unknown
): { ok: true; dataUri: string; svg: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'svg-not-string' }
  }
  if (raw.includes('\u0000')) {
    return { ok: false, reason: 'svg-null-byte' }
  }
  if (raw.length > MAX_PLUGIN_SVG_BYTES) {
    return { ok: false, reason: 'svg-exceeds-max-bytes' }
  }
  const input = raw.trim()
  if (!input || !/^<svg\b/i.test(input) || !/<\/svg>\s*$/i.test(input)) {
    return { ok: false, reason: 'svg-invalid-root' }
  }

  // Strip XML comments & reject dangerous constructs fail-closed
  const cleaned = input.replace(/<!--[\s\S]*?-->/g, '')
  if (/<!(?:doctype|entity)/i.test(cleaned)) {
    return { ok: false, reason: 'svg-doctype-disallowed' }
  }

  const tagPattern = /<\/?\s*([a-zA-Z][\w:-]*)([^>]*)>/g
  let match: RegExpExecArray | null
  while ((match = tagPattern.exec(cleaned)) !== null) {
    const tagName = (match[1] ?? '').toLowerCase()
    const attrs = match[2] ?? ''
    if (FORBIDDEN_SVG_TAGS.has(tagName)) {
      return { ok: false, reason: `svg-forbidden-tag:${tagName}` }
    }
    if (/\bon[a-z]+\s*=/i.test(attrs)) {
      return { ok: false, reason: 'svg-event-handler-disallowed' }
    }
    if (/(?:javascript|vbscript|data)\s*:/i.test(attrs)) {
      return { ok: false, reason: 'svg-unsafe-uri' }
    }
    if (/\b(?:href|xlink:href)\s*=\s*["']\s*(?!#)/i.test(attrs)) {
      return { ok: false, reason: 'svg-external-href-disallowed' }
    }
  }

  return {
    ok: true,
    svg: cleaned,
    dataUri: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(cleaned)}`
  }
}
