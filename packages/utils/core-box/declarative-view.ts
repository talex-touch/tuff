import type { ITuffIcon, TuffSwatchShape } from '../types/icon'
import type {
  TuffDeclarativeActionBar,
  TuffDeclarativeCodeBlock,
  TuffDeclarativeSplitDetail,
  TuffDeclarativeTabFilter,
} from '../plugin/sdk/declarative-ui/primitives'
import type {
  TuffAction,
  TuffActionConfirm,
  TuffActionGroup,
  TuffActionType,
  TuffItem,
  TuffItemKind,
  TuffMeta,
  TuffScoring,
  TuffTag,
} from './tuff/tuff-dsl'
import {
  sanitizeActionBar,
  sanitizeCodeBlock,
  sanitizeExtendedItemDetailFields,
  sanitizeSplitDetail,
  sanitizeTabFilter,
} from '../plugin/sdk/declarative-ui/primitives'

export * from '../plugin/sdk/declarative-ui/primitives'

/**
 * Declarative Middle-Layer UI (`TuffView` JSON IR) contracts, security sanitizers,
 * and ergonomic zero-dependency Prelude helpers.
 *
 * Every DTO defined here is 100% pure JSON serializable so it can safely cross
 * the V2 isolated utility-process boundary without arbitrary renderer JS execution.
 */

// ==================== Constants ====================

/** Maximum UTF-8 byte size for plugin-supplied inline SVG markup (16 KB). */
export const PLUGIN_SVG_MAX_BYTES = 16 * 1024

export const ALLOWED_SVG_ELEMENTS = new Set<string>([
  'svg',
  'path',
  'circle',
  'rect',
  'line',
  'polyline',
  'polygon',
  'ellipse',
  'g',
  'defs',
  'linearGradient',
  'radialGradient',
  'stop',
  'clipPath',
  'title',
])

export const ALLOWED_SVG_ATTRIBUTES = new Set<string>([
  'viewBox',
  'width',
  'height',
  'd',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'points',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'fill-rule',
  'clip-rule',
  'clip-path',
  'transform',
  'offset',
  'stop-color',
  'stop-opacity',
  'id',
  'gradientUnits',
  'xmlns',
])

export const TUFF_FORM_FIELD_TYPES = [
  'text',
  'secret',
  'textarea',
  'boolean',
  'select',
  'number',
] as const

export type TuffFormFieldType = (typeof TUFF_FORM_FIELD_TYPES)[number]

export const TUFF_DECLARATIVE_GRID_COLUMNS = [3, 4, 5, 6] as const
export type TuffDeclarativeGridColumns = (typeof TUFF_DECLARATIVE_GRID_COLUMNS)[number]

export const TUFF_DECLARATIVE_ASPECT_RATIOS = ['1:1', '4:3', '16:9'] as const
export type TuffDeclarativeAspectRatio = (typeof TUFF_DECLARATIVE_ASPECT_RATIOS)[number]

export const TUFF_DECLARATIVE_IMAGE_FITS = ['contain', 'cover'] as const
export type TuffDeclarativeImageFit = (typeof TUFF_DECLARATIVE_IMAGE_FITS)[number]

export const TUFF_HOST_TICKER_KINDS = ['countdown', 'elapsed', 'totp-period'] as const
export type TuffHostTickerKind = (typeof TUFF_HOST_TICKER_KINDS)[number]

export const TUFF_HOST_TICKER_FORMATS = ['mm:ss', 'hh:mm:ss', 'seconds'] as const
export type TuffHostTickerFormat = (typeof TUFF_HOST_TICKER_FORMATS)[number]

export const TUFF_EMPTY_STATE_KINDS = ['empty', 'permission', 'setup', 'error'] as const
export type TuffEmptyStateKind = (typeof TUFF_EMPTY_STATE_KINDS)[number]

export const FORM_REDACTED_PLACEHOLDER = '[REDACTED]'

const SVG_NAMESPACE = 'http://www.w3.org/2000/svg'
const SVG_MAX_DEPTH = 32
const SVG_MAX_ELEMENTS = 512
const SVG_MAX_TITLE_CHARS = 256
const MAX_FORM_FIELDS = 32
const MAX_DETAIL_TEXT_CHARS = 32 * 1024
const MAX_DETAIL_METADATA_ROWS = 32
const MAX_DATA_IMAGE_BYTES = 256 * 1024

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'prototype', 'constructor'])
const FORM_KEY_RE = /^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

function stripAsciiControlsAndSpaces(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code > 0x20 && code !== 0x7F)
      out += value[i]
  }
  return out
}
const SAFE_SVG_ID_RE = /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/
const LOCAL_URL_REF_RE = /^url\(#([a-zA-Z_][a-zA-Z0-9_-]{0,63})\)$/
const SAFE_COLOR_KEYWORD_RE = /^[a-zA-Z]{3,20}$/
const SVG_NUMBER_TOKEN = '[-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?'
const SVG_LENGTH_RE = new RegExp(`^\\s*${SVG_NUMBER_TOKEN}(?:%|px|em|rem)?\\s*$`)
const SVG_VIEWBOX_RE = new RegExp(`^\\s*${SVG_NUMBER_TOKEN}(?:[\\s,]+${SVG_NUMBER_TOKEN}){3}\\s*$`)
const SVG_POINTS_RE = new RegExp(`^\\s*${SVG_NUMBER_TOKEN}(?:[\\s,]+${SVG_NUMBER_TOKEN})+\\s*$`)
const SVG_PATH_D_RE = /^[MmZzLlHhVvCcSsQqTtAa0-9eE.,+\-\s]+$/
const SVG_TRANSFORM_RE = new RegExp(
  `^(?:\\s*(?:translate|scale|rotate|skewX|skewY|matrix)\\(\\s*${SVG_NUMBER_TOKEN}(?:[\\s,]+${SVG_NUMBER_TOKEN})*\\s*\\)\\s*)+$`,
)
const DANGEROUS_SCHEME_RE = /(?:javascript|vbscript|data|file|https?)\s*:|\/\/|@import|expression\s*\(/i

const ALLOWED_STROKE_LINECAPS = new Set(['butt', 'round', 'square'])
const ALLOWED_STROKE_LINEJOINS = new Set(['miter', 'round', 'bevel', 'arcs', 'miter-clip'])
const ALLOWED_FILL_RULES = new Set(['nonzero', 'evenodd'])
const ALLOWED_GRADIENT_UNITS = new Set(['userSpaceOnUse', 'objectBoundingBox'])
const ALLOWED_SWATCH_SHAPES = new Set<TuffSwatchShape>(['circle', 'rounded', 'split'])
const ALLOWED_FORM_FIELD_TYPE_SET = new Set<string>(TUFF_FORM_FIELD_TYPES)
const ALLOWED_ACTION_GROUPS = new Set<string>(['primary', 'secondary', 'danger'])
const ALLOWED_ACTION_TYPES = new Set<string>([
  'execute',
  'open',
  'navigate',
  'copy',
  'preview',
  'edit',
  'delete',
  'share',
  'custom',
])
const SVG_LENGTH_ATTRS = new Set([
  'width',
  'height',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'stroke-width',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'stop-opacity',
  'offset',
])

// ==================== DTO Interfaces ====================

export type SanitizePluginSvgResult
  = | { ok: true, svg: string, dataUri: string }
    | { ok: false, reason: string }

export type SwatchColorValidationResult
  = | { ok: true, color: string }
    | { ok: false, reason: string }

export interface TuffItemDetailCode {
  content: string
  language?: string
}

export interface TuffItemDetailMetadataItem {
  label: string
  value: string
  /** Validated CSS swatch/accent color */
  color?: string
  /** Enables click-to-copy in host Detail pane */
  copyable?: boolean
}

export interface TuffItemDetailSwatch {
  /** Primary CSS color validated by `validateSwatchColor` */
  color: string
  /** Optional contrast readout (e.g. "7.4:1 AAA") */
  contrast?: string
  /** Optional swatch label */
  label?: string
  /** Optional secondary color validated by `validateSwatchColor` */
  secondary?: string
}

/**
 * Pure JSON declarative detail pane specification rendered natively by CoreBox's
 * 60%-width right split pane.
 */
export interface TuffItemDetail {
  title?: string
  subtitle?: string
  markdown?: string
  code?: TuffItemDetailCode
  /** Extended Wave-2 code block & syntax-free JSON tree viewer */
  codeBlock?: TuffDeclarativeCodeBlock
  /** Extended Wave-2 keyboard-navigable filter/category tab bar */
  tabFilter?: TuffDeclarativeTabFilter
  /** Extended Wave-2 semantic action toolbar */
  actionBar?: TuffDeclarativeActionBar
  /** Extended Wave-2 master list + detail split composition */
  splitDetail?: TuffDeclarativeSplitDetail
  metadata?: TuffItemDetailMetadataItem[]
  swatch?: TuffItemDetailSwatch
  /** Sanitized inline SVG markup */
  svg?: string
  /** Safe image reference (`data:image/*`, `tfile://`, `https://`, or plugin-relative path) */
  image?: string
}

/**
 * Tier-2 host-ticked reactive timer/countdown primitive rendered at 60fps
 * directly by CoreBox without IPC polling loops.
 */
export interface TuffHostTicker {
  kind: TuffHostTickerKind
  /** Target epoch timestamp in ms (required for `'countdown'`) */
  targetEpochMs?: number
  /** Start epoch timestamp in ms (required for `'elapsed'`) */
  startedAtMs?: number
  /** Repeating period in seconds (required for `'totp-period'`, e.g. 30) */
  periodSec?: number
  /** Display format */
  format?: TuffHostTickerFormat
  /** Optional prefix label */
  label?: string
  /** Optional label displayed once a countdown completes */
  completedLabel?: string
}

/**
 * Declarative section header grouping metadata attached to CoreBox items.
 */
export interface TuffItemSection {
  id: string
  title: string
  subtitle?: string
  priority?: number
}

/**
 * Declarative container layout specification for CoreBox list or grid views.
 */
export interface TuffDeclarativeLayout {
  mode: 'list' | 'grid'
  columns?: TuffDeclarativeGridColumns
  aspectRatio?: TuffDeclarativeAspectRatio
  fit?: TuffDeclarativeImageFit
  showDetail?: boolean
}

export interface TuffFormOption {
  label: string
  value: string
  description?: string
}

export interface TuffFormField {
  key: string
  type: TuffFormFieldType
  title: string
  description?: string
  placeholder?: string
  label?: string
  required?: boolean
  /** Default value for non-secret fields (non-empty defaults forbidden on `type: 'secret'`) */
  default?: string | number | boolean
  options?: TuffFormOption[]
  min?: number
  max?: number
  step?: number
  maxLength?: number
}

/**
 * Pure JSON native CoreBox form specification (Tier 1).
 */
export interface TuffFormSpec {
  kind: 'form'
  id: string
  title: string
  subtitle?: string
  submitLabel?: string
  cancelLabel?: string
  fields: TuffFormField[]
  /** Initial values for non-secret fields only */
  initialValues?: Record<string, string | number | boolean>
}

export interface TuffFormValidationResult {
  valid: boolean
  errors: string[]
  spec?: TuffFormSpec
}

/**
 * Native CoreBox empty, permission, setup, or error state card specification.
 */
export interface TuffEmptyStateSpec {
  kind: TuffEmptyStateKind
  title: string
  description?: string
  permissionId?: string
  openPreferences?: boolean
  actionId?: string
  actionLabel?: string
}

/**
 * Tier-2 declarative tray / menu-bar status item specification.
 */
export interface TuffMenuBarSpec {
  visible: boolean
  title?: string
  icon?: ITuffIcon
  tooltip?: string
  ticker?: TuffHostTicker
}

export interface TuffDeclarativeListView {
  kind: 'list'
  layout: TuffDeclarativeLayout & { mode: 'list' }
  items: TuffItem[]
  emptyState?: TuffEmptyStateSpec
}

export interface TuffDeclarativeGridView {
  kind: 'grid'
  layout: TuffDeclarativeLayout & { mode: 'grid' }
  items: TuffItem[]
  emptyState?: TuffEmptyStateSpec
}

export type TuffDeclarativeView
  = | TuffDeclarativeListView
    | TuffDeclarativeGridView
    | TuffFormSpec

// ==================== Internal Helpers ====================

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function utf8ByteLength(value: string): number {
  return new TextEncoder().encode(value).byteLength
}

function readBoundedString(
  value: unknown,
  maxLength: number,
  options: { allowEmpty?: boolean, allowNewlines?: boolean } = {},
): string | undefined {
  if (typeof value !== 'string')
    return undefined
  if (value.includes('\u0000'))
    return undefined
  if (!options.allowNewlines && hasControlChar(value))
    return undefined
  const normalized = options.allowNewlines ? value : value.trim()
  if (!options.allowEmpty && normalized.trim().length === 0)
    return undefined
  if (normalized.length > maxLength)
    return undefined
  return normalized
}

function isSafeRelativeAssetPath(value: string): boolean {
  if (!value || value.length > 1024 || hasControlChar(value))
    return false
  if (
    value.startsWith('/')
    || value.startsWith('\\')
    || value.startsWith('//')
    || /^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)
    || /^[A-Za-z]:[\\/]/.test(value)
  ) {
    return false
  }
  const segments = value.split(/[\\/]+/)
  return !segments.includes('..') && !segments.includes('.')
}

// ==================== Color Swatch Validator ====================

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const NUM_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)$/
const PCT_RE = /^[-+]?(?:\d+\.?\d*|\.\d+)%$/
const ANGLE_RE = /^([-+]?(?:\d+\.?\d*|\.\d+))(deg|rad|grad|turn)?$/i

function parseBoundedNumber(token: string, min: number, max: number): boolean {
  if (!NUM_RE.test(token))
    return false
  const value = Number(token)
  return Number.isFinite(value) && value >= min && value <= max
}

function parseBoundedPercent(token: string, min = 0, max = 100): boolean {
  if (!PCT_RE.test(token))
    return false
  const value = Number(token.slice(0, -1))
  return Number.isFinite(value) && value >= min && value <= max
}

function parseAlpha(token: string): boolean {
  return parseBoundedNumber(token, 0, 1) || parseBoundedPercent(token, 0, 100)
}

function parseHue(token: string): boolean {
  const match = ANGLE_RE.exec(token)
  if (!match)
    return false
  return Number.isFinite(Number(match[1]))
}

function parseRgbChannel(token: string): boolean {
  return parseBoundedNumber(token, 0, 255) || parseBoundedPercent(token, 0, 100)
}

function splitModernSlash(body: string): { channels: string[], alpha?: string } | null {
  const slashParts = body.split('/')
  if (slashParts.length > 2)
    return null
  const left = slashParts[0]!.trim()
  if (!left)
    return null
  const channels = left.split(/\s+/)
  if (slashParts.length === 1)
    return { channels }
  const alpha = slashParts[1]!.trim()
  if (!alpha || /\s/.test(alpha))
    return null
  return { channels, alpha }
}

/**
 * Strictly validates CSS color swatch strings with zero CSS-injection surface.
 *
 * Supported formats:
 * - Hex: `#rgb`, `#rrggbb`, `#rrggbbaa`
 * - `rgb(...)` / `rgba(...)` (comma or CSS Color 4 space/slash syntax)
 * - `hsl(...)` / `hsla(...)` (comma or CSS Color 4 space/slash syntax)
 * - `oklch(...)` (CSS Color 4 space/slash syntax)
 */
export function validateSwatchColor(raw: unknown): SwatchColorValidationResult {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'color-not-string' }
  }
  const color = raw.trim()
  if (!color || color.length > 128) {
    return { ok: false, reason: 'color-empty-or-too-long' }
  }
  if (hasControlChar(color) || /[;{}'"\\]/.test(color) || color.includes('/*')) {
    return { ok: false, reason: 'color-disallowed-characters' }
  }

  if (HEX_COLOR_RE.test(color)) {
    return { ok: true, color }
  }

  const fnMatch = /^(rgba?|hsla?|oklch)\(([^()]+)\)$/i.exec(color)
  if (!fnMatch) {
    return { ok: false, reason: 'color-unsupported-format' }
  }

  const fn = fnMatch[1]!.toLowerCase()
  const body = fnMatch[2]!.trim()
  if (!body) {
    return { ok: false, reason: 'color-empty-arguments' }
  }

  if (fn === 'rgb' || fn === 'rgba') {
    if (body.includes(',')) {
      if (body.includes('/'))
        return { ok: false, reason: 'color-mixed-delimiters' }
      const parts = body.split(',').map(part => part.trim())
      if (parts.length !== 3 && parts.length !== 4)
        return { ok: false, reason: 'color-invalid-rgb-arity' }
      if (!parseRgbChannel(parts[0]!) || !parseRgbChannel(parts[1]!) || !parseRgbChannel(parts[2]!))
        return { ok: false, reason: 'color-invalid-rgb-channel' }
      if (parts.length === 4 && !parseAlpha(parts[3]!))
        return { ok: false, reason: 'color-invalid-alpha' }
      return { ok: true, color }
    }

    const modern = splitModernSlash(body)
    if (!modern || modern.channels.length !== 3)
      return { ok: false, reason: 'color-invalid-rgb-syntax' }
    if (!modern.channels.every(parseRgbChannel))
      return { ok: false, reason: 'color-invalid-rgb-channel' }
    if (modern.alpha !== undefined && !parseAlpha(modern.alpha))
      return { ok: false, reason: 'color-invalid-alpha' }
    return { ok: true, color }
  }

  if (fn === 'hsl' || fn === 'hsla') {
    if (body.includes(',')) {
      if (body.includes('/'))
        return { ok: false, reason: 'color-mixed-delimiters' }
      const parts = body.split(',').map(part => part.trim())
      if (parts.length !== 3 && parts.length !== 4)
        return { ok: false, reason: 'color-invalid-hsl-arity' }
      if (!parseHue(parts[0]!) || !parseBoundedPercent(parts[1]!) || !parseBoundedPercent(parts[2]!))
        return { ok: false, reason: 'color-invalid-hsl-channel' }
      if (parts.length === 4 && !parseAlpha(parts[3]!))
        return { ok: false, reason: 'color-invalid-alpha' }
      return { ok: true, color }
    }

    const modern = splitModernSlash(body)
    if (!modern || modern.channels.length !== 3)
      return { ok: false, reason: 'color-invalid-hsl-syntax' }
    if (!parseHue(modern.channels[0]!) || !parseBoundedPercent(modern.channels[1]!) || !parseBoundedPercent(modern.channels[2]!))
      return { ok: false, reason: 'color-invalid-hsl-channel' }
    if (modern.alpha !== undefined && !parseAlpha(modern.alpha))
      return { ok: false, reason: 'color-invalid-alpha' }
    return { ok: true, color }
  }

  // oklch(L C H [/ A])
  if (body.includes(','))
    return { ok: false, reason: 'color-invalid-oklch-syntax' }
  const modern = splitModernSlash(body)
  if (!modern || modern.channels.length !== 3)
    return { ok: false, reason: 'color-invalid-oklch-arity' }
  const [l, c, h] = modern.channels
  const lValid = parseBoundedNumber(l!, 0, 1) || parseBoundedPercent(l!, 0, 100)
  const cValid = parseBoundedNumber(c!, 0, 1) || parseBoundedPercent(c!, 0, 100)
  const hValid = parseHue(h!)
  if (!lValid || !cValid || !hValid)
    return { ok: false, reason: 'color-invalid-oklch-channel' }
  if (modern.alpha !== undefined && !parseAlpha(modern.alpha))
    return { ok: false, reason: 'color-invalid-alpha' }
  return { ok: true, color }
}

/**
 * Type guard returning true when `raw` is a validated CSS swatch color.
 */
export function isValidSwatchColor(raw: unknown): raw is string {
  return validateSwatchColor(raw).ok
}

// ==================== Strict SVG Sanitizer ====================

interface SvgNode {
  tag: string
  attrs: Array<{ name: string, value: string }>
  children: SvgNode[]
  text?: string
}

function decodeXmlEntities(raw: string): { ok: true, value: string } | { ok: false, reason: string } {
  let out = ''
  let cursor = 0
  while (cursor < raw.length) {
    const amp = raw.indexOf('&', cursor)
    if (amp === -1) {
      out += raw.slice(cursor)
      break
    }
    out += raw.slice(cursor, amp)
    const semi = raw.indexOf(';', amp + 1)
    if (semi === -1 || semi - amp > 12) {
      return { ok: false, reason: 'malformed-xml-entity' }
    }
    const entity = raw.slice(amp + 1, semi)
    if (entity === 'lt') {
      out += '<'
    }
    else if (entity === 'gt') {
      out += '>'
    }
    else if (entity === 'amp') {
      out += '&'
    }
    else if (entity === 'quot') {
      out += '"'
    }
    else if (entity === 'apos') {
      out += '\''
    }
    else if (/^#[0-9]{1,7}$/.test(entity)) {
      const code = Number.parseInt(entity.slice(1), 10)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)) {
        return { ok: false, reason: 'invalid-numeric-entity' }
      }
      out += String.fromCodePoint(code)
    }
    else if (/^#x[0-9a-fA-F]{1,6}$/.test(entity)) {
      const code = Number.parseInt(entity.slice(2), 16)
      if (!Number.isFinite(code) || code <= 0 || code > 0x10FFFF || (code >= 0xD800 && code <= 0xDFFF)) {
        return { ok: false, reason: 'invalid-hex-entity' }
      }
      out += String.fromCodePoint(code)
    }
    else {
      return { ok: false, reason: `disallowed-xml-entity:${entity}` }
    }
    cursor = semi + 1
  }
  return { ok: true, value: out }
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function validateSvgPaintValue(value: string, allowLocalUrl: boolean): boolean {
  const trimmed = value.trim()
  if (!trimmed)
    return false
  if (trimmed === 'none' || trimmed === 'currentColor' || trimmed === 'transparent')
    return true
  if (allowLocalUrl && LOCAL_URL_REF_RE.test(trimmed))
    return true
  if (validateSwatchColor(trimmed).ok)
    return true
  if (SAFE_COLOR_KEYWORD_RE.test(trimmed))
    return true
  return false
}

function validateSvgAttribute(tag: string, name: string, decodedValue: string): string | null {
  if (name.toLowerCase().startsWith('on')) {
    return `disallowed-event-handler:${name}`
  }
  if (!ALLOWED_SVG_ATTRIBUTES.has(name)) {
    return `disallowed-attribute:${name}`
  }
  if (decodedValue.includes('\u0000')) {
    return `disallowed-null-byte:${name}`
  }

  const trimmed = decodedValue.trim()

  if (name === 'xmlns') {
    if (tag !== 'svg' || trimmed !== SVG_NAMESPACE) {
      return 'invalid-xmlns'
    }
    return null
  }

  // Strip control characters and whitespace before scheme inspection to stop obfuscation
  const compact = stripAsciiControlsAndSpaces(trimmed)
  if (DANGEROUS_SCHEME_RE.test(compact) || DANGEROUS_SCHEME_RE.test(trimmed)) {
    return `disallowed-url-or-script:${name}`
  }

  if (name === 'fill' || name === 'stroke') {
    return validateSvgPaintValue(trimmed, true) ? null : `invalid-paint-value:${name}`
  }
  if (name === 'stop-color') {
    return validateSvgPaintValue(trimmed, false) ? null : 'invalid-stop-color'
  }
  if (name === 'clip-path') {
    return trimmed === 'none' || LOCAL_URL_REF_RE.test(trimmed) ? null : 'invalid-clip-path'
  }
  if (name === 'viewBox') {
    return SVG_VIEWBOX_RE.test(trimmed) ? null : 'invalid-viewBox'
  }
  if (name === 'd') {
    return trimmed.length > 0 && SVG_PATH_D_RE.test(trimmed) ? null : 'invalid-path-d'
  }
  if (name === 'points') {
    return SVG_POINTS_RE.test(trimmed) ? null : 'invalid-points'
  }
  if (name === 'transform') {
    return SVG_TRANSFORM_RE.test(trimmed) ? null : 'invalid-transform'
  }
  if (name === 'id') {
    return SAFE_SVG_ID_RE.test(trimmed) ? null : 'invalid-id'
  }
  if (name === 'stroke-linecap') {
    return ALLOWED_STROKE_LINECAPS.has(trimmed) ? null : 'invalid-stroke-linecap'
  }
  if (name === 'stroke-linejoin') {
    return ALLOWED_STROKE_LINEJOINS.has(trimmed) ? null : 'invalid-stroke-linejoin'
  }
  if (name === 'fill-rule' || name === 'clip-rule') {
    return ALLOWED_FILL_RULES.has(trimmed) ? null : `invalid-${name}`
  }
  if (name === 'gradientUnits') {
    return ALLOWED_GRADIENT_UNITS.has(trimmed) ? null : 'invalid-gradientUnits'
  }
  if (SVG_LENGTH_ATTRS.has(name)) {
    return SVG_LENGTH_RE.test(trimmed) ? null : `invalid-numeric-attribute:${name}`
  }

  return `disallowed-attribute:${name}`
}

function serializeSvgNode(node: SvgNode, isRoot: boolean): string {
  let attrs = node.attrs
  if (isRoot && !attrs.some(attr => attr.name === 'xmlns')) {
    attrs = [{ name: 'xmlns', value: SVG_NAMESPACE }, ...attrs]
  }
  const attrStr = attrs
    .map(attr => ` ${attr.name}="${escapeXmlAttr(attr.value.trim())}"`)
    .join('')

  if (node.tag === 'title') {
    return `<title${attrStr}>${escapeXmlText(node.text ?? '')}</title>`
  }
  if (node.children.length === 0) {
    return `<${node.tag}${attrStr}/>`
  }
  const childrenStr = node.children.map(child => serializeSvgNode(child, false)).join('')
  return `<${node.tag}${attrStr}>${childrenStr}</${node.tag}>`
}

/**
 * Strictly parses, validates, and canonically re-serializes plugin-supplied SVG markup.
 *
 * Security invariants:
 * - Enforces 16 KB UTF-8 byte ceiling before parsing
 * - Only allows safe geometric/gradient elements and presentation attributes
 * - Hard-rejects `<script>`, `<foreignObject>`, `<style>`, `<iframe>`, `<image>`, `<use>`,
 *   `<!DOCTYPE>`, `<!ENTITY>`, `<![CDATA[`, `<?xml-stylesheet?>`, `on*` event handlers,
 *   entity-obfuscated `javascript:`/`vbscript:`/`data:`/`http(s):` URLs, and malformed XML
 */
export function sanitizePluginSvg(raw: unknown): SanitizePluginSvgResult {
  if (typeof raw !== 'string') {
    return { ok: false, reason: 'svg-not-string' }
  }
  if (raw.includes('\u0000')) {
    return { ok: false, reason: 'svg-null-byte' }
  }
  if (utf8ByteLength(raw) > PLUGIN_SVG_MAX_BYTES) {
    return { ok: false, reason: 'svg-exceeds-max-bytes' }
  }

  const input = raw.trim()
  if (!input) {
    return { ok: false, reason: 'svg-empty' }
  }

  let pos = 0
  const len = input.length

  const skipWsAndComments = (): string | null => {
    while (pos < len) {
      while (pos < len && /\s/.test(input[pos]!)) pos += 1
      if (input.startsWith('<!--', pos)) {
        const end = input.indexOf('-->', pos + 4)
        if (end === -1)
          return 'unclosed-xml-comment'
        pos = end + 3
        continue
      }
      break
    }
    return null
  }

  // Optional leading benign XML declaration (e.g. `<?xml version="1.0" encoding="UTF-8"?>`)
  const preErr = skipWsAndComments()
  if (preErr)
    return { ok: false, reason: preErr }

  if (input.startsWith('<?', pos)) {
    const end = input.indexOf('?>', pos + 2)
    if (end === -1)
      return { ok: false, reason: 'unclosed-processing-instruction' }
    const piBody = input.slice(pos + 2, end)
    if (!/^xml(?:\s|$)/i.test(piBody) || DANGEROUS_SCHEME_RE.test(piBody)) {
      return { ok: false, reason: 'disallowed-processing-instruction' }
    }
    pos = end + 2
  }

  const postPiErr = skipWsAndComments()
  if (postPiErr)
    return { ok: false, reason: postPiErr }

  if (input.startsWith('<!', pos)) {
    return { ok: false, reason: 'disallowed-xml-construct' }
  }

  const stack: SvgNode[] = []
  let root: SvgNode | null = null
  let elementCount = 0

  const isNameChar = (ch: string): boolean => /[A-Za-z0-9:._-]/.test(ch)
  const isNameStart = (ch: string): boolean => /[A-Za-z_:]/.test(ch)

  while (pos < len) {
    const wsErr = skipWsAndComments()
    if (wsErr)
      return { ok: false, reason: wsErr }
    if (pos >= len)
      break

    if (input[pos] !== '<') {
      return { ok: false, reason: 'unexpected-text-content' }
    }

    if (input.startsWith('<!', pos)) {
      return { ok: false, reason: 'disallowed-xml-construct' }
    }
    if (input.startsWith('<?', pos)) {
      return { ok: false, reason: 'disallowed-processing-instruction' }
    }

    // Closing tag `</tag>`
    if (input.startsWith('</', pos)) {
      pos += 2
      const nameStart = pos
      while (pos < len && isNameChar(input[pos]!)) pos += 1
      const closeTag = input.slice(nameStart, pos)
      while (pos < len && /\s/.test(input[pos]!)) pos += 1
      if (input[pos] !== '>') {
        return { ok: false, reason: 'malformed-closing-tag' }
      }
      pos += 1
      const current = stack.pop()
      if (!current || current.tag !== closeTag) {
        return { ok: false, reason: `mismatched-closing-tag:${closeTag}` }
      }
      continue
    }

    // Opening tag `<tag ...>`
    pos += 1
    if (pos >= len || !isNameStart(input[pos]!)) {
      return { ok: false, reason: 'malformed-opening-tag' }
    }
    const tagStart = pos
    while (pos < len && isNameChar(input[pos]!)) pos += 1
    const tag = input.slice(tagStart, pos)

    if (!ALLOWED_SVG_ELEMENTS.has(tag)) {
      return { ok: false, reason: `disallowed-element:${tag}` }
    }
    if (!root && tag !== 'svg') {
      return { ok: false, reason: 'root-must-be-svg' }
    }
    if (root && stack.length === 0) {
      return { ok: false, reason: 'unexpected-trailing-element' }
    }

    elementCount += 1
    if (elementCount > SVG_MAX_ELEMENTS) {
      return { ok: false, reason: 'svg-too-many-elements' }
    }
    if (stack.length >= SVG_MAX_DEPTH) {
      return { ok: false, reason: 'svg-max-depth-exceeded' }
    }

    const attrs: Array<{ name: string, value: string }> = []
    const seenAttrs = new Set<string>()
    let selfClosing = false
    let closedTag = false

    while (pos < len) {
      const hadWhitespace = pos < len && /\s/.test(input[pos]!)
      while (pos < len && /\s/.test(input[pos]!)) pos += 1

      if (input.startsWith('/>', pos)) {
        selfClosing = true
        closedTag = true
        pos += 2
        break
      }
      if (input[pos] === '>') {
        closedTag = true
        pos += 1
        break
      }
      if (attrs.length > 0 && !hadWhitespace) {
        return { ok: false, reason: 'malformed-attribute-spacing' }
      }
      if (pos >= len || !isNameStart(input[pos]!)) {
        return { ok: false, reason: 'malformed-attribute-name' }
      }
      const attrStart = pos
      while (pos < len && isNameChar(input[pos]!)) pos += 1
      const attrName = input.slice(attrStart, pos)
      if (seenAttrs.has(attrName)) {
        return { ok: false, reason: `duplicate-attribute:${attrName}` }
      }
      seenAttrs.add(attrName)

      while (pos < len && /\s/.test(input[pos]!)) pos += 1
      if (input[pos] !== '=') {
        return { ok: false, reason: `malformed-attribute:${attrName}` }
      }
      pos += 1
      while (pos < len && /\s/.test(input[pos]!)) pos += 1

      const quote = input[pos]
      if (quote !== '"' && quote !== '\'') {
        return { ok: false, reason: `unquoted-attribute:${attrName}` }
      }
      pos += 1
      const valStart = pos
      const valEnd = input.indexOf(quote, pos)
      if (valEnd === -1) {
        return { ok: false, reason: `unclosed-attribute:${attrName}` }
      }
      const rawVal = input.slice(valStart, valEnd)
      if (rawVal.includes('<')) {
        return { ok: false, reason: `disallowed-angle-in-attribute:${attrName}` }
      }
      pos = valEnd + 1

      const decoded = decodeXmlEntities(rawVal)
      if (!decoded.ok) {
        return { ok: false, reason: decoded.reason }
      }
      const attrErr = validateSvgAttribute(tag, attrName, decoded.value)
      if (attrErr) {
        return { ok: false, reason: attrErr }
      }
      attrs.push({ name: attrName, value: decoded.value })
    }

    if (!closedTag) {
      return { ok: false, reason: 'unclosed-opening-tag' }
    }

    const node: SvgNode = { tag, attrs, children: [] }
    if (!root) {
      root = node
    }
    else {
      stack[stack.length - 1]!.children.push(node)
    }

    if (tag === 'title' && !selfClosing) {
      const closeIndex = input.indexOf('</title>', pos)
      if (closeIndex === -1) {
        return { ok: false, reason: 'unclosed-title-element' }
      }
      const rawTitle = input.slice(pos, closeIndex)
      if (rawTitle.includes('<')) {
        return { ok: false, reason: 'nested-markup-in-title' }
      }
      const decodedTitle = decodeXmlEntities(rawTitle)
      if (!decodedTitle.ok) {
        return { ok: false, reason: decodedTitle.reason }
      }
      const cleanedTitle = decodedTitle.value.trim()
      if (cleanedTitle.length > SVG_MAX_TITLE_CHARS || hasControlChar(cleanedTitle)) {
        return { ok: false, reason: 'invalid-title-content' }
      }
      node.text = cleanedTitle
      pos = closeIndex + '</title>'.length
      continue
    }

    if (!selfClosing) {
      stack.push(node)
    }
  }

  if (!root) {
    return { ok: false, reason: 'svg-missing-root' }
  }
  if (stack.length > 0) {
    return { ok: false, reason: `unclosed-element:${stack[stack.length - 1]!.tag}` }
  }

  const canonicalSvg = serializeSvgNode(root, true)
  if (utf8ByteLength(canonicalSvg) > PLUGIN_SVG_MAX_BYTES) {
    return { ok: false, reason: 'svg-exceeds-max-bytes' }
  }

  const dataUri = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(canonicalSvg)}`
  return { ok: true, svg: canonicalSvg, dataUri }
}

// ==================== Boundary Sanitizers ====================

function sanitizeDetailImage(raw: unknown): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const trimmed = raw.trim()
  if (!trimmed || hasControlChar(trimmed))
    return undefined

  if (trimmed.startsWith('data:')) {
    if (utf8ByteLength(trimmed) > MAX_DATA_IMAGE_BYTES)
      return undefined
    if (/^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
      return trimmed
    }
    const svgDataMatch = /^data:image\/svg\+xml(?:;charset=utf-8)?,(.*)$/i.exec(trimmed)
    if (svgDataMatch) {
      try {
        const decoded = decodeURIComponent(svgDataMatch[1]!)
        const sanitized = sanitizePluginSvg(decoded)
        return sanitized.ok ? sanitized.dataUri : undefined
      }
      catch {
        return undefined
      }
    }
    return undefined
  }

  if (trimmed.startsWith('tfile://')) {
    if (trimmed.length > 2048 || trimmed.includes('..'))
      return undefined
    return trimmed
  }

  if (trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
        return undefined
      return parsed.toString()
    }
    catch {
      return undefined
    }
  }

  if (isSafeRelativeAssetPath(trimmed)) {
    return trimmed
  }

  return undefined
}

/**
 * Strictly sanitizes a declarative `ITuffIcon` crossing the plugin IPC boundary.
 * Supports `'class'`, `'emoji'`, `'file'`, `'builtin'`, `'svg'`, and `'swatch'`.
 */
export function sanitizeDeclarativeIcon(raw: unknown): ITuffIcon | null {
  if (!isPlainRecord(raw))
    return null
  const type = raw.type
  if (typeof type !== 'string')
    return null

  if (type === 'svg') {
    const svgResult = sanitizePluginSvg(raw.value)
    if (!svgResult.ok)
      return null
    const icon: ITuffIcon = { type: 'svg', value: svgResult.svg }
    if (raw.color !== undefined) {
      const color = validateSwatchColor(raw.color)
      if (!color.ok)
        return null
      icon.color = color.color
    }
    if (typeof raw.colorful === 'boolean')
      icon.colorful = raw.colorful
    return icon
  }

  if (type === 'swatch') {
    const primary = validateSwatchColor(raw.value)
    if (!primary.ok)
      return null
    const icon: ITuffIcon = { type: 'swatch', value: primary.color }
    if (raw.secondary !== undefined) {
      const secondary = validateSwatchColor(raw.secondary)
      if (!secondary.ok)
        return null
      icon.secondary = secondary.color
    }
    if (raw.shape !== undefined) {
      if (typeof raw.shape !== 'string' || !ALLOWED_SWATCH_SHAPES.has(raw.shape as TuffSwatchShape))
        return null
      icon.shape = raw.shape as TuffSwatchShape
    }
    return icon
  }

  if (type === 'class' || type === 'emoji' || type === 'file' || type === 'builtin') {
    const val = readBoundedString(raw.value, 1024)
    if (!val)
      return null
    if (type === 'file' && !isSafeRelativeAssetPath(val))
      return null
    if (type === 'class' && !/^[a-zA-Z0-9_\s:-]+$/.test(val))
      return null
    const icon: ITuffIcon = { type, value: val }
    if (raw.color !== undefined) {
      const color = validateSwatchColor(raw.color)
      if (!color.ok)
        return null
      icon.color = color.color
    }
    if (typeof raw.colorful === 'boolean')
      icon.colorful = raw.colorful
    return icon
  }

  return null
}

/**
 * Strictly sanitizes a `TuffItemDetail` DTO for the right split-pane renderer.
 * Invalid optional fields (e.g. XSS SVG or CSS-injection color) are dropped; returns `null`
 * if the input is malformed or no valid detail content remains.
 */
export function sanitizeItemDetail(raw: unknown): TuffItemDetail | null {
  if (!isPlainRecord(raw))
    return null

  const out: TuffItemDetail = {}
  let hasContent = false

  const title = readBoundedString(raw.title, 512)
  if (title) {
    out.title = title
    hasContent = true
  }

  const subtitle = readBoundedString(raw.subtitle, 1024)
  if (subtitle) {
    out.subtitle = subtitle
    hasContent = true
  }

  const markdown = readBoundedString(raw.markdown, MAX_DETAIL_TEXT_CHARS, { allowNewlines: true })
  if (markdown) {
    out.markdown = markdown
    hasContent = true
  }

  if (isPlainRecord(raw.code)) {
    const content = readBoundedString(raw.code.content, MAX_DETAIL_TEXT_CHARS, { allowNewlines: true })
    if (content) {
      const language = readBoundedString(raw.code.language, 64)
      out.code = language && /^[a-zA-Z0-9_+.#-]+$/.test(language) ? { content, language } : { content }
      hasContent = true
    }
  }

  if (Array.isArray(raw.metadata)) {
    const rows: TuffItemDetailMetadataItem[] = []
    for (const entry of raw.metadata.slice(0, MAX_DETAIL_METADATA_ROWS)) {
      if (!isPlainRecord(entry))
        continue
      const label = readBoundedString(entry.label, 128)
      const value = readBoundedString(entry.value, 1024)
      if (!label || !value)
        continue
      const row: TuffItemDetailMetadataItem = { label, value }
      if (entry.color !== undefined) {
        const colorRes = validateSwatchColor(entry.color)
        if (colorRes.ok)
          row.color = colorRes.color
      }
      if (typeof entry.copyable === 'boolean')
        row.copyable = entry.copyable
      rows.push(row)
    }
    if (rows.length > 0) {
      out.metadata = rows
      hasContent = true
    }
  }

  if (isPlainRecord(raw.swatch)) {
    const primary = validateSwatchColor(raw.swatch.color)
    if (primary.ok) {
      const swatch: TuffItemDetailSwatch = { color: primary.color }
      const contrast = readBoundedString(raw.swatch.contrast, 128)
      if (contrast)
        swatch.contrast = contrast
      const label = readBoundedString(raw.swatch.label, 128)
      if (label)
        swatch.label = label
      if (raw.swatch.secondary !== undefined) {
        const secondary = validateSwatchColor(raw.swatch.secondary)
        if (secondary.ok)
          swatch.secondary = secondary.color
      }
      out.swatch = swatch
      hasContent = true
    }
  }

  if (typeof raw.svg === 'string') {
    const sanitizedSvg = sanitizePluginSvg(raw.svg)
    if (sanitizedSvg.ok) {
      out.svg = sanitizedSvg.svg
      hasContent = true
    }
  }

  if (typeof raw.image === 'string') {
    const safeImage = sanitizeDetailImage(raw.image)
    if (safeImage) {
      out.image = safeImage
      hasContent = true
    }
  }

  const extended = sanitizeExtendedItemDetailFields(raw, {
    sanitizeIcon: sanitizeDeclarativeIcon,
    validateColor: validateSwatchColor,
  })
  if (extended.codeBlock) {
    out.codeBlock = extended.codeBlock
    hasContent = true
  }
  if (extended.tabFilter) {
    out.tabFilter = extended.tabFilter
    hasContent = true
  }
  if (extended.actionBar) {
    out.actionBar = extended.actionBar
    hasContent = true
  }
  if (extended.splitDetail) {
    out.splitDetail = extended.splitDetail
    hasContent = true
  }

  return hasContent ? out : null
}

/**
 * Strictly validates and sanitizes a `TuffHostTicker` DTO.
 */
export function sanitizeHostTicker(raw: unknown): TuffHostTicker | null {
  if (!isPlainRecord(raw))
    return null

  const kind = raw.kind
  if (kind !== 'countdown' && kind !== 'elapsed' && kind !== 'totp-period')
    return null

  const out: TuffHostTicker = { kind }

  if (kind === 'countdown') {
    if (typeof raw.targetEpochMs !== 'number' || !Number.isFinite(raw.targetEpochMs) || raw.targetEpochMs < 0)
      return null
    out.targetEpochMs = raw.targetEpochMs
  }
  else if (kind === 'elapsed') {
    if (typeof raw.startedAtMs !== 'number' || !Number.isFinite(raw.startedAtMs) || raw.startedAtMs < 0)
      return null
    out.startedAtMs = raw.startedAtMs
  }
  else {
    if (typeof raw.periodSec !== 'number' || !Number.isFinite(raw.periodSec) || raw.periodSec <= 0 || raw.periodSec > 86400)
      return null
    out.periodSec = raw.periodSec
  }

  if (raw.format !== undefined) {
    if (raw.format !== 'mm:ss' && raw.format !== 'hh:mm:ss' && raw.format !== 'seconds')
      return null
    out.format = raw.format
  }

  if (raw.label !== undefined) {
    const label = readBoundedString(raw.label, 128)
    if (!label)
      return null
    out.label = label
  }

  if (raw.completedLabel !== undefined) {
    const completedLabel = readBoundedString(raw.completedLabel, 128)
    if (!completedLabel)
      return null
    out.completedLabel = completedLabel
  }

  return out
}

/**
 * Strictly validates and sanitizes a `TuffDeclarativeLayout` DTO.
 */
export function sanitizeDeclarativeLayout(raw: unknown): TuffDeclarativeLayout | null {
  if (!isPlainRecord(raw))
    return null
  const mode = raw.mode
  if (mode !== 'list' && mode !== 'grid')
    return null

  const out: TuffDeclarativeLayout = { mode }

  if (raw.columns !== undefined) {
    if (raw.columns !== 3 && raw.columns !== 4 && raw.columns !== 5 && raw.columns !== 6)
      return null
    out.columns = raw.columns
  }

  if (raw.aspectRatio !== undefined) {
    if (raw.aspectRatio !== '1:1' && raw.aspectRatio !== '4:3' && raw.aspectRatio !== '16:9')
      return null
    out.aspectRatio = raw.aspectRatio
  }

  if (raw.fit !== undefined) {
    if (raw.fit !== 'contain' && raw.fit !== 'cover')
      return null
    out.fit = raw.fit
  }

  if (raw.showDetail !== undefined) {
    if (typeof raw.showDetail !== 'boolean')
      return null
    out.showDetail = raw.showDetail
  }

  return out
}

/**
 * Strictly validates and sanitizes a `TuffItemSection` DTO.
 */
export function sanitizeItemSection(raw: unknown): TuffItemSection | null {
  if (!isPlainRecord(raw))
    return null
  const id = readBoundedString(raw.id, 128)
  const title = readBoundedString(raw.title, 256)
  if (!id || !title)
    return null

  const out: TuffItemSection = { id, title }
  if (raw.subtitle !== undefined) {
    const subtitle = readBoundedString(raw.subtitle, 512)
    if (!subtitle)
      return null
    out.subtitle = subtitle
  }
  if (raw.priority !== undefined) {
    if (typeof raw.priority !== 'number' || !Number.isFinite(raw.priority))
      return null
    out.priority = raw.priority
  }
  return out
}

/**
 * Strictly validates and sanitizes a `TuffEmptyStateSpec` DTO.
 */
export function sanitizeEmptyStateSpec(raw: unknown): TuffEmptyStateSpec | null {
  if (!isPlainRecord(raw))
    return null
  const kind = raw.kind
  if (kind !== 'empty' && kind !== 'permission' && kind !== 'setup' && kind !== 'error')
    return null
  const title = readBoundedString(raw.title, 256)
  if (!title)
    return null

  const out: TuffEmptyStateSpec = { kind, title }
  if (raw.description !== undefined) {
    const description = readBoundedString(raw.description, 1024, { allowNewlines: true })
    if (!description)
      return null
    out.description = description
  }
  if (raw.permissionId !== undefined) {
    const permissionId = readBoundedString(raw.permissionId, 128)
    if (!permissionId)
      return null
    out.permissionId = permissionId
  }
  if (raw.openPreferences !== undefined) {
    if (typeof raw.openPreferences !== 'boolean')
      return null
    out.openPreferences = raw.openPreferences
  }
  if (raw.actionId !== undefined) {
    const actionId = readBoundedString(raw.actionId, 128)
    if (!actionId)
      return null
    out.actionId = actionId
  }
  if (raw.actionLabel !== undefined) {
    const actionLabel = readBoundedString(raw.actionLabel, 128)
    if (!actionLabel)
      return null
    out.actionLabel = actionLabel
  }
  return out
}

/**
 * Strictly validates and sanitizes a `TuffMenuBarSpec` DTO.
 */
export function sanitizeMenuBarSpec(raw: unknown): TuffMenuBarSpec | null {
  if (!isPlainRecord(raw) || typeof raw.visible !== 'boolean')
    return null

  const out: TuffMenuBarSpec = { visible: raw.visible }
  if (raw.title !== undefined) {
    const title = readBoundedString(raw.title, 128, { allowEmpty: true })
    if (title === undefined)
      return null
    out.title = title
  }
  if (raw.tooltip !== undefined) {
    const tooltip = readBoundedString(raw.tooltip, 256)
    if (!tooltip)
      return null
    out.tooltip = tooltip
  }
  if (raw.icon !== undefined) {
    const icon = sanitizeDeclarativeIcon(raw.icon)
    if (!icon)
      return null
    out.icon = icon
  }
  if (raw.ticker !== undefined) {
    const ticker = sanitizeHostTicker(raw.ticker)
    if (!ticker)
      return null
    out.ticker = ticker
  }
  return out
}

/**
 * Strictly sanitizes a declarative `TuffAction` DTO (including `group`, `confirm`, `shortcut`).
 */
export function sanitizeDeclarativeAction(raw: unknown): TuffAction | null {
  if (!isPlainRecord(raw))
    return null
  const id = readBoundedString(raw.id, 128)
  const type = raw.type
  if (!id || typeof type !== 'string' || !ALLOWED_ACTION_TYPES.has(type))
    return null

  const out: TuffAction = {
    id,
    type: type as TuffActionType,
  }

  if (raw.label !== undefined) {
    const label = readBoundedString(raw.label, 256)
    if (!label)
      return null
    out.label = label
  }
  if (raw.description !== undefined) {
    const description = readBoundedString(raw.description, 512)
    if (!description)
      return null
    out.description = description
  }
  if (raw.icon !== undefined) {
    const icon = sanitizeDeclarativeIcon(raw.icon)
    if (!icon)
      return null
    out.icon = icon
  }
  if (raw.shortcut !== undefined) {
    const shortcut = readBoundedString(raw.shortcut, 64)
    if (!shortcut)
      return null
    out.shortcut = shortcut
  }
  if (raw.group !== undefined) {
    if (typeof raw.group !== 'string' || !ALLOWED_ACTION_GROUPS.has(raw.group))
      return null
    out.group = raw.group as TuffActionGroup
  }
  if (raw.primary !== undefined) {
    if (typeof raw.primary !== 'boolean')
      return null
    out.primary = raw.primary
  }
  if (raw.confirm !== undefined) {
    if (!isPlainRecord(raw.confirm))
      return null
    const title = readBoundedString(raw.confirm.title, 256)
    if (!title)
      return null
    const confirm: TuffActionConfirm = { title }
    if (raw.confirm.message !== undefined) {
      const message = readBoundedString(raw.confirm.message, 1024, { allowNewlines: true })
      if (!message)
        return null
      confirm.message = message
    }
    if (raw.confirm.confirmLabel !== undefined) {
      const confirmLabel = readBoundedString(raw.confirm.confirmLabel, 128)
      if (!confirmLabel)
        return null
      confirm.confirmLabel = confirmLabel
    }
    if (raw.confirm.destructive !== undefined) {
      if (typeof raw.confirm.destructive !== 'boolean')
        return null
      confirm.destructive = raw.confirm.destructive
    }
    else if (raw.confirm.danger !== undefined) {
      if (typeof raw.confirm.danger !== 'boolean')
        return null
      confirm.destructive = raw.confirm.danger
      confirm.danger = raw.confirm.danger
    }
    out.confirm = confirm
  }
  if (raw.payload !== undefined) {
    if (!isPlainRecord(raw.payload))
      return null
    out.payload = { ...raw.payload }
  }

  return out
}

// ==================== Form Spec Validator & Log Redactor ====================

/**
 * Validates a declarative `TuffFormSpec` DTO and returns a clean JSON clone on success.
 * Hard-rejects pre-populated non-empty `default` or `initialValues` on `type: 'secret'` fields.
 */
export function validateFormSpec(raw: unknown): TuffFormValidationResult {
  const errors: string[] = []
  if (!isPlainRecord(raw)) {
    return { valid: false, errors: ['Form spec must be a plain object.'] }
  }

  if (raw.kind !== 'form') {
    errors.push('Form spec kind must be "form".')
  }
  const id = readBoundedString(raw.id, 128)
  if (!id) {
    errors.push('Form spec id must be a non-empty string (<= 128 chars).')
  }
  const title = readBoundedString(raw.title, 256)
  if (!title) {
    errors.push('Form spec title must be a non-empty string (<= 256 chars).')
  }

  const subtitle = raw.subtitle === undefined ? undefined : readBoundedString(raw.subtitle, 512)
  if (raw.subtitle !== undefined && !subtitle)
    errors.push('Form spec subtitle must be a non-empty string (<= 512 chars).')

  const submitLabel = raw.submitLabel === undefined ? undefined : readBoundedString(raw.submitLabel, 64)
  if (raw.submitLabel !== undefined && !submitLabel)
    errors.push('Form spec submitLabel must be a non-empty string (<= 64 chars).')

  const cancelLabel = raw.cancelLabel === undefined ? undefined : readBoundedString(raw.cancelLabel, 64)
  if (raw.cancelLabel !== undefined && !cancelLabel)
    errors.push('Form spec cancelLabel must be a non-empty string (<= 64 chars).')

  if (!Array.isArray(raw.fields) || raw.fields.length === 0) {
    errors.push('Form spec must define at least one field.')
    return { valid: false, errors }
  }
  if (raw.fields.length > MAX_FORM_FIELDS) {
    errors.push(`Form spec exceeds maximum of ${MAX_FORM_FIELDS} fields.`)
  }

  const cleanFields: TuffFormField[] = []
  const fieldByKey = new Map<string, TuffFormField>()

  for (let index = 0; index < raw.fields.length; index += 1) {
    const rawField = raw.fields[index]
    if (!isPlainRecord(rawField)) {
      errors.push(`Form field at index ${index} must be a plain object.`)
      continue
    }

    const key = typeof rawField.key === 'string' ? rawField.key : ''
    if (!FORM_KEY_RE.test(key) || FORBIDDEN_KEYS.has(key)) {
      errors.push(`Form field at index ${index} has invalid key "${key}".`)
      continue
    }
    if (fieldByKey.has(key)) {
      errors.push(`Duplicate form field key "${key}".`)
      continue
    }

    const type = typeof rawField.type === 'string' ? rawField.type : ''
    if (!ALLOWED_FORM_FIELD_TYPE_SET.has(type)) {
      errors.push(`Form field "${key}" has unsupported type "${type}".`)
      continue
    }

    const fieldTitle = readBoundedString(rawField.title, 256)
    if (!fieldTitle) {
      errors.push(`Form field "${key}" must define a non-empty title.`)
      continue
    }

    const field: TuffFormField = {
      key,
      type: type as TuffFormFieldType,
      title: fieldTitle,
    }

    if (rawField.description !== undefined) {
      const desc = readBoundedString(rawField.description, 512)
      if (!desc)
        errors.push(`Form field "${key}" has invalid description.`)
      else
        field.description = desc
    }
    if (rawField.placeholder !== undefined) {
      const placeholder = readBoundedString(rawField.placeholder, 256)
      if (!placeholder)
        errors.push(`Form field "${key}" has invalid placeholder.`)
      else
        field.placeholder = placeholder
    }
    if (rawField.label !== undefined) {
      const label = readBoundedString(rawField.label, 256)
      if (!label)
        errors.push(`Form field "${key}" has invalid label.`)
      else
        field.label = label
    }
    if (rawField.required !== undefined) {
      if (typeof rawField.required !== 'boolean')
        errors.push(`Form field "${key}" required flag must be a boolean.`)
      else
        field.required = rawField.required
    }

    if (field.type === 'secret') {
      if (rawField.default !== undefined && rawField.default !== null && rawField.default !== '') {
        errors.push(`Secret form field "${key}" must not define a non-empty default value.`)
      }
    }
    else if (field.type === 'select') {
      if (!Array.isArray(rawField.options) || rawField.options.length === 0) {
        errors.push(`Select form field "${key}" must define a non-empty options array.`)
      }
      else {
        const optionValues = new Set<string>()
        const cleanOptions: TuffFormOption[] = []
        for (const opt of rawField.options) {
          if (!isPlainRecord(opt)) {
            errors.push(`Select form field "${key}" contains an invalid option.`)
            continue
          }
          const optValue = readBoundedString(opt.value, 256)
          const optLabel = readBoundedString(opt.label, 256)
          if (!optValue || !optLabel) {
            errors.push(`Select form field "${key}" option must have non-empty value and label.`)
            continue
          }
          if (optionValues.has(optValue)) {
            errors.push(`Select form field "${key}" has duplicate option value "${optValue}".`)
            continue
          }
          optionValues.add(optValue)
          const cleanOpt: TuffFormOption = { label: optLabel, value: optValue }
          if (opt.description !== undefined) {
            const optDesc = readBoundedString(opt.description, 512)
            if (optDesc)
              cleanOpt.description = optDesc
          }
          cleanOptions.push(cleanOpt)
        }
        field.options = cleanOptions
        if (rawField.default !== undefined) {
          if (typeof rawField.default !== 'string' || !optionValues.has(rawField.default)) {
            errors.push(`Select form field "${key}" default must match one of its option values.`)
          }
          else {
            field.default = rawField.default
          }
        }
      }
    }
    else if (field.type === 'number') {
      if (rawField.min !== undefined) {
        if (typeof rawField.min !== 'number' || !Number.isFinite(rawField.min))
          errors.push(`Number form field "${key}" min must be a finite number.`)
        else
          field.min = rawField.min
      }
      if (rawField.max !== undefined) {
        if (typeof rawField.max !== 'number' || !Number.isFinite(rawField.max))
          errors.push(`Number form field "${key}" max must be a finite number.`)
        else
          field.max = rawField.max
      }
      if (rawField.step !== undefined) {
        if (typeof rawField.step !== 'number' || !Number.isFinite(rawField.step) || rawField.step <= 0)
          errors.push(`Number form field "${key}" step must be a positive finite number.`)
        else
          field.step = rawField.step
      }
      if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
        errors.push(`Number form field "${key}" min cannot exceed max.`)
      }
      if (rawField.default !== undefined) {
        if (typeof rawField.default !== 'number' || !Number.isFinite(rawField.default)) {
          errors.push(`Number form field "${key}" default must be a finite number.`)
        }
        else if ((field.min !== undefined && rawField.default < field.min) || (field.max !== undefined && rawField.default > field.max)) {
          errors.push(`Number form field "${key}" default is out of range.`)
        }
        else {
          field.default = rawField.default
        }
      }
    }
    else if (field.type === 'boolean') {
      if (rawField.default !== undefined) {
        if (typeof rawField.default !== 'boolean')
          errors.push(`Boolean form field "${key}" default must be a boolean.`)
        else
          field.default = rawField.default
      }
    }
    else {
      if (rawField.maxLength !== undefined) {
        if (typeof rawField.maxLength !== 'number' || !Number.isInteger(rawField.maxLength) || rawField.maxLength <= 0)
          errors.push(`Form field "${key}" maxLength must be a positive integer.`)
        else
          field.maxLength = rawField.maxLength
      }
      if (rawField.default !== undefined) {
        if (typeof rawField.default !== 'string') {
          errors.push(`Form field "${key}" default must be a string.`)
        }
        else if (field.maxLength !== undefined && rawField.default.length > field.maxLength) {
          errors.push(`Form field "${key}" default exceeds maxLength.`)
        }
        else {
          field.default = rawField.default
        }
      }
    }

    cleanFields.push(field)
    fieldByKey.set(key, field)
  }

  let cleanInitialValues: Record<string, string | number | boolean> | undefined
  if (raw.initialValues !== undefined) {
    if (!isPlainRecord(raw.initialValues)) {
      errors.push('Form spec initialValues must be a plain object.')
    }
    else {
      cleanInitialValues = {}
      for (const [key, val] of Object.entries(raw.initialValues)) {
        if (FORBIDDEN_KEYS.has(key))
          continue
        const field = fieldByKey.get(key)
        if (!field) {
          errors.push(`Form initialValues references unknown field "${key}".`)
          continue
        }
        if (field.type === 'secret') {
          if (val !== undefined && val !== null && val !== '') {
            errors.push(`Form initialValues must not pre-populate secret field "${key}".`)
          }
          continue
        }
        if (field.type === 'boolean') {
          if (typeof val !== 'boolean')
            errors.push(`Form initialValues["${key}"] must be a boolean.`)
          else
            cleanInitialValues[key] = val
        }
        else if (field.type === 'number') {
          if (typeof val !== 'number' || !Number.isFinite(val))
            errors.push(`Form initialValues["${key}"] must be a finite number.`)
          else
            cleanInitialValues[key] = val
        }
        else if (field.type === 'select') {
          if (typeof val !== 'string' || !field.options?.some(opt => opt.value === val))
            errors.push(`Form initialValues["${key}"] must match a valid option value.`)
          else
            cleanInitialValues[key] = val
        }
        else {
          if (typeof val !== 'string')
            errors.push(`Form initialValues["${key}"] must be a string.`)
          else
            cleanInitialValues[key] = val
        }
      }
    }
  }

  if (errors.length > 0 || !id || !title) {
    return { valid: false, errors }
  }

  const spec: TuffFormSpec = {
    kind: 'form',
    id,
    title,
    fields: cleanFields,
  }
  if (subtitle)
    spec.subtitle = subtitle
  if (submitLabel)
    spec.submitLabel = submitLabel
  if (cancelLabel)
    spec.cancelLabel = cancelLabel
  if (cleanInitialValues && Object.keys(cleanInitialValues).length > 0)
    spec.initialValues = cleanInitialValues

  return { valid: true, errors: [], spec }
}

/**
 * Produces a log-safe shallow copy of form submission values by replacing every
 * `type: 'secret'` field declared in `spec` with `'[REDACTED]'`.
 */
export function redactFormValuesForLog(
  spec: TuffFormSpec | readonly TuffFormField[],
  values: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const redacted: Record<string, unknown> = {}
  if (!isPlainRecord(values))
    return redacted

  const fields: readonly TuffFormField[] = Array.isArray(spec) ? spec : (spec as TuffFormSpec).fields
  const secretKeys = new Set<string>()
  for (const field of fields) {
    if (field?.type === 'secret' && typeof field.key === 'string') {
      secretKeys.add(field.key)
    }
  }

  for (const key of Object.keys(values)) {
    if (FORBIDDEN_KEYS.has(key))
      continue
    const value = values[key]
    if (secretKeys.has(key)) {
      if (value !== undefined) {
        redacted[key] = FORM_REDACTED_PLACEHOLDER
      }
      continue
    }
    redacted[key] = value
  }

  return redacted
}

// ==================== Ergonomic Zero-Dep Prelude UI Helpers ====================

export interface DeclarativeUiHelperDefaults {
  sourceId?: string
  sourceName?: string
  pluginName?: string
  featureId?: string
}

export interface DeclarativeItemInput {
  id: string
  title: string
  subtitle?: string
  description?: string
  icon?: ITuffIcon
  tags?: TuffTag[]
  accessory?: string
  kind?: TuffItemKind
  detail?: TuffItemDetail
  ticker?: TuffHostTicker
  section?: TuffItemSection
  actions?: TuffAction[]
  scoring?: TuffScoring
  meta?: TuffMeta
  sourceId?: string
  sourceName?: string
}

export interface DeclarativeUiHelpers {
  item: (input: DeclarativeItemInput) => TuffItem
  list: (
    items: TuffItem[],
    options?: Omit<TuffDeclarativeLayout, 'mode'> & { emptyState?: TuffEmptyStateSpec },
  ) => TuffDeclarativeListView
  grid: (
    items: TuffItem[],
    options?: Omit<TuffDeclarativeLayout, 'mode'> & { emptyState?: TuffEmptyStateSpec },
  ) => TuffDeclarativeGridView
  detail: (input: TuffItemDetail) => TuffItemDetail
  codeBlock: (input: TuffDeclarativeCodeBlock) => TuffDeclarativeCodeBlock
  tabFilter: (input: TuffDeclarativeTabFilter) => TuffDeclarativeTabFilter
  actionBar: (input: TuffDeclarativeActionBar) => TuffDeclarativeActionBar
  splitDetail: (input: TuffDeclarativeSplitDetail) => TuffDeclarativeSplitDetail
  swatch: (color: string, options?: { secondary?: string, shape?: TuffSwatchShape }) => ITuffIcon
  svgIcon: (rawSvg: string, options?: { color?: string, colorful?: boolean }) => ITuffIcon
  ticker: (input: TuffHostTicker) => TuffHostTicker
  countdown: (targetEpochMs: number, options?: Omit<TuffHostTicker, 'kind' | 'targetEpochMs'>) => TuffHostTicker
  elapsed: (startedAtMs: number, options?: Omit<TuffHostTicker, 'kind' | 'startedAtMs'>) => TuffHostTicker
  totpTicker: (periodSec?: number, options?: Omit<TuffHostTicker, 'kind' | 'periodSec'>) => TuffHostTicker
  section: (input: TuffItemSection) => TuffItemSection
  action: (input: TuffAction) => TuffAction
  form: (input: Omit<TuffFormSpec, 'kind'>) => TuffFormSpec
  emptyState: (input: TuffEmptyStateSpec) => TuffEmptyStateSpec
  menuBar: (input: TuffMenuBarSpec) => TuffMenuBarSpec
}

/**
 * Creates ergonomic, zero-dependency pure JSON UI builders for Prelude (`index.js`)
 * and TypeScript plugins targeting Tier 1 / Tier 2 host-rendered CoreBox views.
 */
export function createDeclarativeUiHelpers(
  defaults: DeclarativeUiHelperDefaults = {},
): DeclarativeUiHelpers {
  const defaultSourceId = defaults.sourceId ?? defaults.pluginName ?? 'plugin'

  const swatch: DeclarativeUiHelpers['swatch'] = (color, options) => {
    const primary = validateSwatchColor(color)
    if (!primary.ok)
      throw new TypeError(`Invalid swatch color "${color}": ${primary.reason}`)
    const icon: ITuffIcon = { type: 'swatch', value: primary.color }
    if (options?.secondary !== undefined) {
      const secondary = validateSwatchColor(options.secondary)
      if (!secondary.ok)
        throw new TypeError(`Invalid secondary swatch color "${options.secondary}": ${secondary.reason}`)
      icon.secondary = secondary.color
    }
    if (options?.shape !== undefined) {
      if (!ALLOWED_SWATCH_SHAPES.has(options.shape))
        throw new TypeError(`Invalid swatch shape "${String(options.shape)}"`)
      icon.shape = options.shape
    }
    return icon
  }

  const svgIcon: DeclarativeUiHelpers['svgIcon'] = (rawSvg, options) => {
    const sanitized = sanitizePluginSvg(rawSvg)
    if (!sanitized.ok)
      throw new TypeError(`Invalid SVG icon: ${sanitized.reason}`)
    const icon: ITuffIcon = { type: 'svg', value: sanitized.svg }
    if (options?.color !== undefined) {
      const color = validateSwatchColor(options.color)
      if (!color.ok)
        throw new TypeError(`Invalid SVG icon color "${options.color}": ${color.reason}`)
      icon.color = color.color
    }
    if (options?.colorful !== undefined)
      icon.colorful = options.colorful
    return icon
  }

  const detail: DeclarativeUiHelpers['detail'] = (input) => {
    const sanitized = sanitizeItemDetail(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffItemDetail specification')
    return sanitized
  }

  const codeBlock: DeclarativeUiHelpers['codeBlock'] = (input) => {
    const sanitized = sanitizeCodeBlock(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffDeclarativeCodeBlock specification')
    return sanitized
  }

  const tabFilter: DeclarativeUiHelpers['tabFilter'] = (input) => {
    const sanitized = sanitizeTabFilter(input, {
      sanitizeIcon: sanitizeDeclarativeIcon,
      validateColor: validateSwatchColor,
    })
    if (!sanitized)
      throw new TypeError('Invalid TuffDeclarativeTabFilter specification')
    return sanitized
  }

  const actionBar: DeclarativeUiHelpers['actionBar'] = (input) => {
    const sanitized = sanitizeActionBar(input, {
      sanitizeIcon: sanitizeDeclarativeIcon,
      validateColor: validateSwatchColor,
    })
    if (!sanitized)
      throw new TypeError('Invalid TuffDeclarativeActionBar specification')
    return sanitized
  }

  const splitDetail: DeclarativeUiHelpers['splitDetail'] = (input) => {
    const sanitized = sanitizeSplitDetail(input, {
      sanitizeIcon: sanitizeDeclarativeIcon,
      validateColor: validateSwatchColor,
    })
    if (!sanitized)
      throw new TypeError('Invalid TuffDeclarativeSplitDetail specification')
    return sanitized
  }

  const ticker: DeclarativeUiHelpers['ticker'] = (input) => {
    const sanitized = sanitizeHostTicker(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffHostTicker specification')
    return sanitized
  }

  const section: DeclarativeUiHelpers['section'] = (input) => {
    const sanitized = sanitizeItemSection(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffItemSection specification')
    return sanitized
  }

  const action: DeclarativeUiHelpers['action'] = (input) => {
    const sanitized = sanitizeDeclarativeAction(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffAction specification')
    return sanitized
  }

  const form: DeclarativeUiHelpers['form'] = (input) => {
    const result = validateFormSpec({ ...input, kind: 'form' })
    if (!result.valid || !result.spec)
      throw new TypeError(`Invalid TuffFormSpec: ${result.errors.join('; ')}`)
    return result.spec
  }

  const emptyState: DeclarativeUiHelpers['emptyState'] = (input) => {
    const sanitized = sanitizeEmptyStateSpec(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffEmptyStateSpec specification')
    return sanitized
  }

  const menuBar: DeclarativeUiHelpers['menuBar'] = (input) => {
    const sanitized = sanitizeMenuBarSpec(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffMenuBarSpec specification')
    return sanitized
  }

  const item: DeclarativeUiHelpers['item'] = (input) => {
    const basic: NonNullable<TuffItem['render']['basic']> = {
      title: input.title,
    }
    if (input.subtitle !== undefined)
      basic.subtitle = input.subtitle
    if (input.description !== undefined)
      basic.description = input.description
    if (input.icon !== undefined)
      basic.icon = input.icon
    if (input.tags !== undefined)
      basic.tags = input.tags.map(tag => ({ ...tag }))
    if (input.accessory !== undefined)
      basic.accessory = input.accessory

    const render: TuffItem['render'] = {
      mode: 'default',
      basic,
    }

    const cleanDetail = input.detail !== undefined ? detail(input.detail) : undefined
    const cleanTicker = input.ticker !== undefined ? ticker(input.ticker) : undefined
    const cleanSection = input.section !== undefined ? section(input.section) : undefined

    if (cleanDetail)
      render.detail = cleanDetail
    if (cleanTicker)
      render.ticker = cleanTicker
    if (cleanSection)
      render.section = cleanSection

    const result: TuffItem = {
      id: input.id,
      source: {
        type: 'plugin',
        id: input.sourceId ?? defaultSourceId,
        ...(input.sourceName ?? defaults.sourceName ? { name: input.sourceName ?? defaults.sourceName } : {}),
      },
      render,
    }

    if (input.kind !== undefined)
      result.kind = input.kind
    if (input.actions !== undefined)
      result.actions = input.actions.map(entry => action(entry))
    if (input.scoring !== undefined)
      result.scoring = { ...input.scoring }
    if (cleanSection)
      result.section = cleanSection

    if (input.meta !== undefined || defaults.pluginName || defaults.featureId) {
      result.meta = {
        ...(defaults.pluginName ? { pluginName: defaults.pluginName } : {}),
        ...(defaults.featureId ? { featureId: defaults.featureId } : {}),
        ...(input.meta ?? {}),
      }
    }

    return result
  }

  const list: DeclarativeUiHelpers['list'] = (items, options) => {
    const layout = sanitizeDeclarativeLayout({
      mode: 'list',
      ...(options?.showDetail !== undefined ? { showDetail: options.showDetail } : {}),
    })
    if (!layout || layout.mode !== 'list')
      throw new TypeError('Invalid list layout options')

    const view: TuffDeclarativeListView = {
      kind: 'list',
      layout: layout as TuffDeclarativeLayout & { mode: 'list' },
      items: [...items],
    }
    if (options?.emptyState !== undefined) {
      view.emptyState = emptyState(options.emptyState)
    }
    return view
  }

  const grid: DeclarativeUiHelpers['grid'] = (items, options) => {
    const layout = sanitizeDeclarativeLayout({
      mode: 'grid',
      ...(options?.columns !== undefined ? { columns: options.columns } : { columns: 4 }),
      ...(options?.aspectRatio !== undefined ? { aspectRatio: options.aspectRatio } : {}),
      ...(options?.fit !== undefined ? { fit: options.fit } : {}),
      ...(options?.showDetail !== undefined ? { showDetail: options.showDetail } : {}),
    })
    if (!layout || layout.mode !== 'grid')
      throw new TypeError('Invalid grid layout options')

    const view: TuffDeclarativeGridView = {
      kind: 'grid',
      layout: layout as TuffDeclarativeLayout & { mode: 'grid' },
      items: [...items],
    }
    if (options?.emptyState !== undefined) {
      view.emptyState = emptyState(options.emptyState)
    }
    return view
  }

  return {
    item,
    list,
    grid,
    detail,
    codeBlock,
    tabFilter,
    actionBar,
    splitDetail,
    swatch,
    svgIcon,
    ticker,
    countdown: (targetEpochMs, options) => ticker({ kind: 'countdown', targetEpochMs, ...options }),
    elapsed: (startedAtMs, options) => ticker({ kind: 'elapsed', startedAtMs, ...options }),
    totpTicker: (periodSec = 30, options) => ticker({ kind: 'totp-period', periodSec, ...options }),
    section,
    action,
    form,
    emptyState,
    menuBar,
  }
}

/**
 * Default zero-dependency declarative UI helper singleton.
 */
export const ui: DeclarativeUiHelpers = createDeclarativeUiHelpers()
