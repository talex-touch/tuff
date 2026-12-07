import type { IClipboardItem } from './clipboard-history-persistence'
import {
  buildColorPreviewCardMeta,
  extractColorLiteralsFromText,
  parseColorLiteral,
  type ColorPreviewCardMeta,
  type ParsedColorValue
} from '../box-tool/addon/preview/color-engine'

const MAX_COLOR_SCAN_CHARS = 16_384
const MAX_EXTRACTED_COLORS = 12

export interface ClipboardColorTokenEntry {
  raw: string
  sourceFormat: ParsedColorValue['sourceFormat']
  hex: string
  rgb: string
  hsl: string
  oklch: string
  cssColor: string
  inSrgbGamut: boolean
  gamut: ParsedColorValue['gamut']
}

export interface ClipboardColorDetectionResult {
  /** True when the entire clipboard text is a single color literal. */
  isStandaloneColor: boolean
  primary: ColorPreviewCardMeta
  tokens: ClipboardColorTokenEntry[]
  /** Ready-to-merge metadata patch for clipboard_history_meta. */
  metaPatch: {
    color: string
    palette: string[]
    color_preview: ColorPreviewCardMeta
    color_tokens: ClipboardColorTokenEntry[]
    color_is_standalone: boolean
  }
}

function toTokenEntry(parsed: ParsedColorValue): ClipboardColorTokenEntry {
  return {
    raw: parsed.input,
    sourceFormat: parsed.sourceFormat,
    hex: parsed.formats.hex,
    rgb: parsed.formats.rgb,
    hsl: parsed.formats.hsl,
    oklch: parsed.formats.oklch,
    cssColor: parsed.cssColor,
    inSrgbGamut: parsed.inSrgbGamut,
    gamut: parsed.gamut
  }
}

/**
 * Detects color literals (`#RGB`, `#RGBA`, `#RRGGBB`, `#RRGGBBAA`, `rgb(...)`, `rgba(...)`,
 * `hsl(...)`, `hsla(...)`, `oklch(...)`) in clipboard text items and produces normalized
 * bidirectional HEX/RGB/HSL/OKLCH conversions with gamut and WCAG contrast metadata.
 */
export function detectClipboardColorsFromText(
  text: string | null | undefined,
  maxTokens = MAX_EXTRACTED_COLORS
): ClipboardColorDetectionResult | null {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed || trimmed.length > MAX_COLOR_SCAN_CHARS) return null

  const standalone = parseColorLiteral(trimmed, { allowNamed: false })
  if (standalone) {
    const primary = buildColorPreviewCardMeta(standalone)
    const token = toTokenEntry(standalone)
    return {
      isStandaloneColor: true,
      primary,
      tokens: [token],
      metaPatch: {
        color: primary.hex,
        palette: [primary.hex],
        color_preview: primary,
        color_tokens: [token],
        color_is_standalone: true
      }
    }
  }

  const extracted = extractColorLiteralsFromText(trimmed, Math.max(1, Math.min(24, maxTokens)))
  if (extracted.length === 0) return null

  const primary = buildColorPreviewCardMeta(extracted[0])
  const tokens = extracted.map(toTokenEntry)
  const palette = Array.from(new Set(tokens.map((entry) => entry.hex)))

  return {
    isStandaloneColor: false,
    primary,
    tokens,
    metaPatch: {
      color: primary.hex,
      palette,
      color_preview: primary,
      color_tokens: tokens,
      color_is_standalone: false
    }
  }
}

/**
 * Inspects a clipboard history item for color literals. Only scans plain visible `content`
 * of `text` items (never raw HTML markup, never retention-protected secrets).
 */
export function detectClipboardItemColor(
  item: Pick<IClipboardItem, 'type' | 'content' | 'retentionProtected'> | null | undefined
): ClipboardColorDetectionResult | null {
  if (!item || item.type !== 'text' || item.retentionProtected === true) {
    return null
  }
  return detectClipboardColorsFromText(item.content)
}
