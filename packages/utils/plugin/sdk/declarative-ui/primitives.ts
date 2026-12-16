import type { ITuffIcon } from '../../../types/icon'

/**
 * Wave-2 Extended Declarative `TuffView` IR Primitives.
 *
 * Pure-JSON, schema-validated, XSS-safe declarative UI contracts designed for native
 * host-rendered Vue 3 components inside CoreBox (zero `WebContentsView` spawns,
 * zero arbitrary plugin renderer JS execution, zero `v-html`).
 *
 * Primitives:
 * - `codeBlock`: Formatted code viewer & interactive syntax-free JSON tree viewer
 * - `tabFilter`: Keyboard-navigable filter/category tab bar
 * - `actionBar`: Semantic toolbar with copy / open / format / execute / toggle / danger actions
 * - `splitDetail`: Master list + detail preview composition
 */

// ==================== Constants ====================

export const DECLARATIVE_CODE_BLOCK_MAX_CHARS = 64 * 1024
export const DECLARATIVE_CODE_BLOCK_MAX_LINES = 500
export const DECLARATIVE_TAB_FILTER_MAX_TABS = 16
export const DECLARATIVE_ACTION_BAR_MAX_ACTIONS = 12
export const DECLARATIVE_SPLIT_DETAIL_MAX_ITEMS = 100
export const DECLARATIVE_SPLIT_METADATA_MAX_ROWS = 24
export const DECLARATIVE_JSON_TREE_MAX_DEPTH = 12
export const DECLARATIVE_JSON_TREE_MAX_NODES = 1000
export const DECLARATIVE_DATA_IMAGE_MAX_BYTES = 256 * 1024

export const DECLARATIVE_CODE_FORMAT_MODES = ['pretty', 'minified', 'tree', 'raw'] as const
export type TuffDeclarativeCodeFormatMode = (typeof DECLARATIVE_CODE_FORMAT_MODES)[number]

export const DECLARATIVE_ACTION_KINDS = [
  'copy',
  'open',
  'format',
  'execute',
  'toggle',
  'danger',
] as const
export type TuffDeclarativeBarActionKind = (typeof DECLARATIVE_ACTION_KINDS)[number]

export const DECLARATIVE_ACTION_BAR_ALIGNS = ['start', 'end', 'between'] as const
export type TuffDeclarativeActionBarAlign = (typeof DECLARATIVE_ACTION_BAR_ALIGNS)[number]

export const DECLARATIVE_SPLIT_RATIOS = ['35-65', '40-60', '50-50'] as const
export type TuffDeclarativeSplitRatio = (typeof DECLARATIVE_SPLIT_RATIOS)[number]

const FORBIDDEN_KEYS = new Set<string>(['__proto__', 'prototype', 'constructor'])
const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/
const SAFE_LANG_RE = /^[a-zA-Z0-9_+.#-]{1,48}$/
const SAFE_ICON_CLASS_RE = /^[a-zA-Z0-9_\s:-]{1,128}$/
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/
const ALLOWED_CODE_FORMAT_MODE_SET = new Set<string>(DECLARATIVE_CODE_FORMAT_MODES)
const ALLOWED_ACTION_KIND_SET = new Set<string>(DECLARATIVE_ACTION_KINDS)
const ALLOWED_ALIGN_SET = new Set<string>(DECLARATIVE_ACTION_BAR_ALIGNS)
const ALLOWED_RATIO_SET = new Set<string>(DECLARATIVE_SPLIT_RATIOS)

// ==================== DTO Interfaces ====================

export interface TuffDeclarativeCodeBlock {
  content: string
  language?: string
  title?: string
  lineNumbers?: boolean
  wrap?: boolean
  maxLines?: number
  copyable?: boolean
  /** Enables interactive collapsible JSON tree viewer when content is valid JSON */
  jsonTree?: boolean
  formatMode?: TuffDeclarativeCodeFormatMode
}

export interface TuffDeclarativeTabOption {
  id: string
  label: string
  icon?: ITuffIcon
  count?: number
  badge?: string
  actionId?: string
}

export interface TuffDeclarativeTabFilter {
  id: string
  tabs: TuffDeclarativeTabOption[]
  activeTabId?: string
  ariaLabel?: string
  keyboardCycle?: boolean
}

export interface TuffDeclarativeBarAction {
  id: string
  label: string
  kind: TuffDeclarativeBarActionKind
  icon?: ITuffIcon
  shortcut?: string
  primary?: boolean
  active?: boolean
  disabled?: boolean
  /** Routes execution through host `onItemAction` / permission-gated plugin handler */
  actionId?: string
  /** Optional display copy value (host-side non-plugin previews only; plugin copies should use `actionId`) */
  value?: string
  /** Safe external `http(s)://` URL (no credentials, no `javascript:` / `file:` / `data:`) */
  url?: string
}

export interface TuffDeclarativeActionBar {
  id?: string
  align?: TuffDeclarativeActionBarAlign
  actions: TuffDeclarativeBarAction[]
}

export interface TuffDeclarativeSplitMetadataRow {
  label: string
  value: string
  color?: string
  copyable?: boolean
}

export interface TuffDeclarativeSplitSwatch {
  color: string
  secondary?: string
  contrast?: string
  label?: string
}

export interface TuffDeclarativeSplitItemDetail {
  title?: string
  subtitle?: string
  summary?: string
  codeBlock?: TuffDeclarativeCodeBlock
  metadata?: TuffDeclarativeSplitMetadataRow[]
  swatch?: TuffDeclarativeSplitSwatch
  image?: string
  actionBar?: TuffDeclarativeActionBar
}

export interface TuffDeclarativeSplitItem {
  id: string
  title: string
  subtitle?: string
  badge?: string
  section?: string
  tabId?: string
  icon?: ITuffIcon
  actionId?: string
  detail?: TuffDeclarativeSplitItemDetail
}

export interface TuffDeclarativeSplitDetail {
  id?: string
  title?: string
  subtitle?: string
  ratio?: TuffDeclarativeSplitRatio
  tabFilter?: TuffDeclarativeTabFilter
  items: TuffDeclarativeSplitItem[]
  selectedId?: string
  emptyMessage?: string
  actionBar?: TuffDeclarativeActionBar
}

export interface TuffItemDetailExtensions {
  codeBlock?: TuffDeclarativeCodeBlock
  tabFilter?: TuffDeclarativeTabFilter
  actionBar?: TuffDeclarativeActionBar
  splitDetail?: TuffDeclarativeSplitDetail
}

export interface DeclarativeSanitizerHooks {
  sanitizeIcon?: (raw: unknown) => ITuffIcon | null
  validateColor?: (raw: unknown) => { ok: true, color: string } | { ok: false, reason: string }
}

// ==================== Safe JSON Tree IR ====================

export type SafeJsonValueKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null'

export interface SafeJsonTreeNode {
  path: string
  key?: string
  kind: SafeJsonValueKind
  preview: string
  /** Number of own keys (object) or elements (array) */
  size?: number
  /** Leaf stringified value for copy */
  rawValue?: string
  children?: SafeJsonTreeNode[]
  truncated?: boolean
}

export interface SafeJsonTreeResult {
  ok: true
  root: SafeJsonTreeNode
  nodeCount: number
  truncated: boolean
  maxDepthReached: number
}

export interface SafeJsonTreeError {
  ok: false
  reason: string
}

export type ParseSafeJsonTreeResult = SafeJsonTreeResult | SafeJsonTreeError

// ==================== Internal Guards ====================

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1F || code === 0x7F)
      return true
  }
  return false
}

function hasDisallowedMultilineControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code === 0x7F || (code < 0x20 && code !== 0x09 && code !== 0x0A && code !== 0x0D))
      return true
  }
  return false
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
  if (options.allowNewlines ? hasDisallowedMultilineControlChar(value) : hasControlChar(value))
    return undefined
  const normalized = options.allowNewlines ? value : value.trim()
  if (!options.allowEmpty && normalized.trim().length === 0)
    return undefined
  if (normalized.length > maxLength)
    return undefined
  return normalized
}

function readSafeId(value: unknown): string | undefined {
  const str = readBoundedString(value, 128)
  if (!str || FORBIDDEN_KEYS.has(str) || !SAFE_ID_RE.test(str))
    return undefined
  return str
}

function defaultValidateColor(raw: unknown): { ok: true, color: string } | { ok: false, reason: string } {
  if (typeof raw !== 'string')
    return { ok: false, reason: 'color-not-string' }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 128 || hasControlChar(trimmed) || /[;{}'"\\]/.test(trimmed) || trimmed.includes('/*'))
    return { ok: false, reason: 'color-invalid' }
  if (HEX_COLOR_RE.test(trimmed))
    return { ok: true, color: trimmed }
  const fnMatch = /^(rgba?|hsla?|oklch)\(([^()]+)\)$/i.exec(trimmed)
  if (!fnMatch)
    return { ok: false, reason: 'color-unsupported' }
  const body = fnMatch[2]!.trim()
  if (!body || !/^(?:[-+]?(?:\d+\.?\d*|\.\d+)(?:%|deg|rad|grad|turn)?[\s,/]+){2}[-+]?(?:\d+\.?\d*|\.\d+)(?:%|deg|rad|grad|turn)?(?:\s*[,/]\s*[-+]?(?:\d+\.?\d*|\.\d+)%?)?$/i.test(body))
    return { ok: false, reason: 'color-unsupported' }
  return { ok: true, color: trimmed }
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

function defaultSanitizeIcon(raw: unknown): ITuffIcon | null {
  if (!isPlainRecord(raw))
    return null
  const type = raw.type
  if (type === 'class' || type === 'emoji' || type === 'file' || type === 'builtin') {
    const val = readBoundedString(raw.value, 512)
    if (!val)
      return null
    if (type === 'class' && !SAFE_ICON_CLASS_RE.test(val))
      return null
    if (type === 'file' && !isSafeRelativeAssetPath(val))
      return null
    const icon: ITuffIcon = { type, value: val }
    if (raw.color !== undefined) {
      const colorRes = defaultValidateColor(raw.color)
      if (!colorRes.ok)
        return null
      icon.color = colorRes.color
    }
    return icon
  }
  if (type === 'swatch') {
    const colorRes = defaultValidateColor(raw.value)
    if (!colorRes.ok)
      return null
    return { type: 'swatch', value: colorRes.color }
  }
  // Inline raw SVG requires the full XML allowlist sanitizer hook; fail closed by default.
  return null
}

function sanitizeSafeHttpUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 2048 || hasControlChar(trimmed))
    return undefined
  if (!/^https?:\/\//i.test(trimmed))
    return undefined
  try {
    const parsed = new URL(trimmed)
    if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password || !parsed.hostname)
      return undefined
    return parsed.toString()
  }
  catch {
    return undefined
  }
}

function sanitizeSafeImageRef(raw: unknown): string | undefined {
  if (typeof raw !== 'string')
    return undefined
  const trimmed = raw.trim()
  if (!trimmed || hasControlChar(trimmed))
    return undefined
  if (trimmed.startsWith('data:')) {
    const bytes = new TextEncoder().encode(trimmed).byteLength
    if (bytes > DECLARATIVE_DATA_IMAGE_MAX_BYTES)
      return undefined
    if (/^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed))
      return trimmed
    return undefined
  }
  if (trimmed.startsWith('tfile://')) {
    if (trimmed.length > 2048 || trimmed.includes('..'))
      return undefined
    return trimmed
  }
  if (trimmed.startsWith('https://')) {
    return sanitizeSafeHttpUrl(trimmed)
  }
  if (isSafeRelativeAssetPath(trimmed))
    return trimmed
  return undefined
}

// ==================== Primitive Sanitizers ====================

/**
 * Strictly validates and sanitizes a `TuffDeclarativeCodeBlock` DTO.
 * Rejects non-string/empty/oversized content and invalid format modes.
 */
export function sanitizeCodeBlock(raw: unknown): TuffDeclarativeCodeBlock | null {
  if (!isPlainRecord(raw))
    return null
  const content = readBoundedString(raw.content, DECLARATIVE_CODE_BLOCK_MAX_CHARS, {
    allowEmpty: false,
    allowNewlines: true,
  })
  if (!content)
    return null

  const out: TuffDeclarativeCodeBlock = { content }

  if (raw.language !== undefined) {
    const language = readBoundedString(raw.language, 48)
    if (language && SAFE_LANG_RE.test(language)) {
      out.language = language.toLowerCase()
    }
  }
  if (raw.title !== undefined) {
    const title = readBoundedString(raw.title, 256)
    if (title)
      out.title = title
  }
  if (typeof raw.lineNumbers === 'boolean')
    out.lineNumbers = raw.lineNumbers
  if (typeof raw.wrap === 'boolean')
    out.wrap = raw.wrap
  if (typeof raw.copyable === 'boolean')
    out.copyable = raw.copyable
  if (typeof raw.jsonTree === 'boolean')
    out.jsonTree = raw.jsonTree
  if (typeof raw.maxLines === 'number' && Number.isInteger(raw.maxLines)) {
    out.maxLines = Math.min(DECLARATIVE_CODE_BLOCK_MAX_LINES, Math.max(4, raw.maxLines))
  }
  if (typeof raw.formatMode === 'string' && ALLOWED_CODE_FORMAT_MODE_SET.has(raw.formatMode)) {
    out.formatMode = raw.formatMode as TuffDeclarativeCodeFormatMode
  }

  return out
}

/**
 * Strictly validates and sanitizes a `TuffDeclarativeTabFilter` DTO.
 * Enforces unique safe tab ids, bounded tab count (<= 16), and valid activeTabId.
 */
export function sanitizeTabFilter(
  raw: unknown,
  hooks: DeclarativeSanitizerHooks = {},
): TuffDeclarativeTabFilter | null {
  if (!isPlainRecord(raw))
    return null
  const id = readSafeId(raw.id)
  if (!id || !Array.isArray(raw.tabs) || raw.tabs.length === 0)
    return null

  const sanitizeIcon = hooks.sanitizeIcon ?? defaultSanitizeIcon
  const seenIds = new Set<string>()
  const tabs: TuffDeclarativeTabOption[] = []

  for (const entry of raw.tabs.slice(0, DECLARATIVE_TAB_FILTER_MAX_TABS)) {
    if (!isPlainRecord(entry))
      continue
    const tabId = readSafeId(entry.id)
    const label = readBoundedString(entry.label, 64)
    if (!tabId || !label || seenIds.has(tabId))
      continue
    seenIds.add(tabId)

    const cleanTab: TuffDeclarativeTabOption = { id: tabId, label }
    if (entry.icon !== undefined) {
      const icon = sanitizeIcon(entry.icon)
      if (icon)
        cleanTab.icon = icon
    }
    if (typeof entry.count === 'number' && Number.isFinite(entry.count) && entry.count >= 0) {
      cleanTab.count = Math.floor(entry.count)
    }
    if (entry.badge !== undefined) {
      const badge = readBoundedString(entry.badge, 32)
      if (badge)
        cleanTab.badge = badge
    }
    if (entry.actionId !== undefined) {
      const actionId = readSafeId(entry.actionId)
      if (actionId)
        cleanTab.actionId = actionId
    }
    tabs.push(cleanTab)
  }

  if (tabs.length === 0)
    return null

  const out: TuffDeclarativeTabFilter = { id, tabs }

  if (typeof raw.activeTabId === 'string' && seenIds.has(raw.activeTabId)) {
    out.activeTabId = raw.activeTabId
  }
  else {
    out.activeTabId = tabs[0]!.id
  }
  if (raw.ariaLabel !== undefined) {
    const ariaLabel = readBoundedString(raw.ariaLabel, 128)
    if (ariaLabel)
      out.ariaLabel = ariaLabel
  }
  if (typeof raw.keyboardCycle === 'boolean')
    out.keyboardCycle = raw.keyboardCycle

  return out
}

/**
 * Strictly validates and sanitizes a `TuffDeclarativeActionBar` DTO.
 * Rejects dangerous URL schemes (`javascript:`, `data:`, `file:`) and unknown action kinds.
 */
export function sanitizeActionBar(
  raw: unknown,
  hooks: DeclarativeSanitizerHooks = {},
): TuffDeclarativeActionBar | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.actions) || raw.actions.length === 0)
    return null

  const sanitizeIcon = hooks.sanitizeIcon ?? defaultSanitizeIcon
  const seenIds = new Set<string>()
  const actions: TuffDeclarativeBarAction[] = []

  for (const entry of raw.actions.slice(0, DECLARATIVE_ACTION_BAR_MAX_ACTIONS)) {
    if (!isPlainRecord(entry))
      continue
    const id = readSafeId(entry.id)
    const label = readBoundedString(entry.label, 64)
    const kind = typeof entry.kind === 'string' && ALLOWED_ACTION_KIND_SET.has(entry.kind)
      ? (entry.kind as TuffDeclarativeBarActionKind)
      : null
    if (!id || !label || !kind || seenIds.has(id))
      continue

    const clean: TuffDeclarativeBarAction = { id, label, kind }

    if (entry.icon !== undefined) {
      const icon = sanitizeIcon(entry.icon)
      if (icon)
        clean.icon = icon
    }
    if (entry.shortcut !== undefined) {
      const shortcut = readBoundedString(entry.shortcut, 32)
      if (shortcut)
        clean.shortcut = shortcut
    }
    if (typeof entry.primary === 'boolean')
      clean.primary = entry.primary
    if (typeof entry.active === 'boolean')
      clean.active = entry.active
    if (typeof entry.disabled === 'boolean')
      clean.disabled = entry.disabled
    if (entry.actionId !== undefined) {
      const actionId = readSafeId(entry.actionId)
      if (actionId)
        clean.actionId = actionId
    }
    if (entry.value !== undefined) {
      const value = readBoundedString(entry.value, DECLARATIVE_CODE_BLOCK_MAX_CHARS, {
        allowEmpty: false,
        allowNewlines: true,
      })
      if (value)
        clean.value = value
    }
    if (entry.url !== undefined) {
      const safeUrl = sanitizeSafeHttpUrl(entry.url)
      if (!safeUrl) {
        // Fail closed on actions with an explicit unsafe URL (e.g. javascript:, file:, data:)
        continue
      }
      clean.url = safeUrl
    }

    seenIds.add(id)
    actions.push(clean)
  }

  if (actions.length === 0)
    return null

  const out: TuffDeclarativeActionBar = { actions }
  if (raw.id !== undefined) {
    const id = readSafeId(raw.id)
    if (id)
      out.id = id
  }
  if (typeof raw.align === 'string' && ALLOWED_ALIGN_SET.has(raw.align)) {
    out.align = raw.align as TuffDeclarativeActionBarAlign
  }
  return out
}

function sanitizeSplitItemDetail(
  raw: unknown,
  hooks: DeclarativeSanitizerHooks,
): TuffDeclarativeSplitItemDetail | undefined {
  if (!isPlainRecord(raw))
    return undefined

  const validateColor = hooks.validateColor ?? defaultValidateColor
  const out: TuffDeclarativeSplitItemDetail = {}
  let hasContent = false

  const title = readBoundedString(raw.title, 256)
  if (title) {
    out.title = title
    hasContent = true
  }
  const subtitle = readBoundedString(raw.subtitle, 512)
  if (subtitle) {
    out.subtitle = subtitle
    hasContent = true
  }
  const summary = readBoundedString(raw.summary, 4096, { allowNewlines: true })
  if (summary) {
    out.summary = summary
    hasContent = true
  }
  if (raw.codeBlock !== undefined) {
    const codeBlock = sanitizeCodeBlock(raw.codeBlock)
    if (codeBlock) {
      out.codeBlock = codeBlock
      hasContent = true
    }
  }
  if (Array.isArray(raw.metadata)) {
    const rows: TuffDeclarativeSplitMetadataRow[] = []
    for (const row of raw.metadata.slice(0, DECLARATIVE_SPLIT_METADATA_MAX_ROWS)) {
      if (!isPlainRecord(row))
        continue
      const label = readBoundedString(row.label, 128)
      const value = readBoundedString(row.value, 1024)
      if (!label || !value)
        continue
      const cleanRow: TuffDeclarativeSplitMetadataRow = { label, value }
      if (row.color !== undefined) {
        const colorRes = validateColor(row.color)
        if (colorRes.ok)
          cleanRow.color = colorRes.color
      }
      if (typeof row.copyable === 'boolean')
        cleanRow.copyable = row.copyable
      rows.push(cleanRow)
    }
    if (rows.length > 0) {
      out.metadata = rows
      hasContent = true
    }
  }
  if (isPlainRecord(raw.swatch)) {
    const primary = validateColor(raw.swatch.color)
    if (primary.ok) {
      const swatch: TuffDeclarativeSplitSwatch = { color: primary.color }
      if (raw.swatch.secondary !== undefined) {
        const sec = validateColor(raw.swatch.secondary)
        if (sec.ok)
          swatch.secondary = sec.color
      }
      const contrast = readBoundedString(raw.swatch.contrast, 128)
      if (contrast)
        swatch.contrast = contrast
      const label = readBoundedString(raw.swatch.label, 128)
      if (label)
        swatch.label = label
      out.swatch = swatch
      hasContent = true
    }
  }
  if (typeof raw.image === 'string') {
    const safeImage = sanitizeSafeImageRef(raw.image)
    if (safeImage) {
      out.image = safeImage
      hasContent = true
    }
  }
  if (raw.actionBar !== undefined) {
    const actionBar = sanitizeActionBar(raw.actionBar, hooks)
    if (actionBar) {
      out.actionBar = actionBar
      hasContent = true
    }
  }

  return hasContent ? out : undefined
}

/**
 * Strictly validates and sanitizes a `TuffDeclarativeSplitDetail` DTO.
 * Bounded to 100 items, unique safe ids, validated tabFilter/actionBar/detail sub-trees.
 */
export function sanitizeSplitDetail(
  raw: unknown,
  hooks: DeclarativeSanitizerHooks = {},
): TuffDeclarativeSplitDetail | null {
  if (!isPlainRecord(raw) || !Array.isArray(raw.items))
    return null

  const sanitizeIcon = hooks.sanitizeIcon ?? defaultSanitizeIcon
  const seenIds = new Set<string>()
  const items: TuffDeclarativeSplitItem[] = []

  for (const entry of raw.items.slice(0, DECLARATIVE_SPLIT_DETAIL_MAX_ITEMS)) {
    if (!isPlainRecord(entry))
      continue
    const id = readSafeId(entry.id)
    const title = readBoundedString(entry.title, 256)
    if (!id || !title || seenIds.has(id))
      continue
    seenIds.add(id)

    const cleanItem: TuffDeclarativeSplitItem = { id, title }
    const subtitle = readBoundedString(entry.subtitle, 512)
    if (subtitle)
      cleanItem.subtitle = subtitle
    const badge = readBoundedString(entry.badge, 48)
    if (badge)
      cleanItem.badge = badge
    const section = readBoundedString(entry.section, 128)
    if (section)
      cleanItem.section = section
    if (entry.tabId !== undefined) {
      const tabId = readSafeId(entry.tabId)
      if (tabId)
        cleanItem.tabId = tabId
    }
    if (entry.icon !== undefined) {
      const icon = sanitizeIcon(entry.icon)
      if (icon)
        cleanItem.icon = icon
    }
    if (entry.actionId !== undefined) {
      const actionId = readSafeId(entry.actionId)
      if (actionId)
        cleanItem.actionId = actionId
    }
    if (entry.detail !== undefined) {
      const detail = sanitizeSplitItemDetail(entry.detail, hooks)
      if (detail)
        cleanItem.detail = detail
    }
    items.push(cleanItem)
  }

  const out: TuffDeclarativeSplitDetail = { items }

  if (raw.id !== undefined) {
    const id = readSafeId(raw.id)
    if (id)
      out.id = id
  }
  const title = readBoundedString(raw.title, 256)
  if (title)
    out.title = title
  const subtitle = readBoundedString(raw.subtitle, 512)
  if (subtitle)
    out.subtitle = subtitle
  if (typeof raw.ratio === 'string' && ALLOWED_RATIO_SET.has(raw.ratio)) {
    out.ratio = raw.ratio as TuffDeclarativeSplitRatio
  }
  if (raw.tabFilter !== undefined) {
    const tabFilter = sanitizeTabFilter(raw.tabFilter, hooks)
    if (tabFilter)
      out.tabFilter = tabFilter
  }
  if (typeof raw.selectedId === 'string' && seenIds.has(raw.selectedId)) {
    out.selectedId = raw.selectedId
  }
  else if (items.length > 0) {
    out.selectedId = items[0]!.id
  }
  const emptyMessage = readBoundedString(raw.emptyMessage, 256)
  if (emptyMessage)
    out.emptyMessage = emptyMessage
  if (raw.actionBar !== undefined) {
    const actionBar = sanitizeActionBar(raw.actionBar, hooks)
    if (actionBar)
      out.actionBar = actionBar
  }

  // Must carry at least one item or an explicit empty state message
  if (items.length === 0 && !out.emptyMessage)
    return null

  return out
}

/**
 * Sanitizes all Wave-2 extended declarative fields on a `TuffItemDetail` record.
 */
export function sanitizeExtendedItemDetailFields(
  raw: Record<string, unknown>,
  hooks: DeclarativeSanitizerHooks = {},
): TuffItemDetailExtensions {
  const out: TuffItemDetailExtensions = {}

  if (raw.codeBlock !== undefined) {
    const codeBlock = sanitizeCodeBlock(raw.codeBlock)
    if (codeBlock)
      out.codeBlock = codeBlock
  }
  if (raw.tabFilter !== undefined) {
    const tabFilter = sanitizeTabFilter(raw.tabFilter, hooks)
    if (tabFilter)
      out.tabFilter = tabFilter
  }
  if (raw.actionBar !== undefined) {
    const actionBar = sanitizeActionBar(raw.actionBar, hooks)
    if (actionBar)
      out.actionBar = actionBar
  }
  if (raw.splitDetail !== undefined) {
    const splitDetail = sanitizeSplitDetail(raw.splitDetail, hooks)
    if (splitDetail)
      out.splitDetail = splitDetail
  }

  return out
}

// ==================== Syntax-Free Bounded JSON Tree Builder ====================

function formatJsonPrimitivePreview(value: unknown): string {
  if (value === null)
    return 'null'
  if (typeof value === 'string') {
    const clipped = value.length > 160 ? `${value.slice(0, 159)}…` : value
    return JSON.stringify(clipped)
  }
  return String(value)
}

/**
 * Parses JSON text into a strictly bounded, prototype-safe, syntax-free tree IR
 * suitable for zero-`v-html` Vue 3 rendering in `<2 ms`.
 */
export function parseSafeJsonTree(
  rawText: string,
  options: { maxDepth?: number, maxNodes?: number } = {},
): ParseSafeJsonTreeResult {
  if (typeof rawText !== 'string' || !rawText.trim()) {
    return { ok: false, reason: 'json-empty' }
  }
  if (rawText.length > DECLARATIVE_CODE_BLOCK_MAX_CHARS) {
    return { ok: false, reason: 'json-exceeds-max-chars' }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  }
  catch {
    return { ok: false, reason: 'json-parse-failed' }
  }

  const rawMaxDepth = typeof options.maxDepth === 'number' && Number.isFinite(options.maxDepth)
    ? Math.trunc(options.maxDepth)
    : DECLARATIVE_JSON_TREE_MAX_DEPTH
  const rawMaxNodes = typeof options.maxNodes === 'number' && Number.isFinite(options.maxNodes)
    ? Math.trunc(options.maxNodes)
    : DECLARATIVE_JSON_TREE_MAX_NODES
  const maxDepth = Math.min(DECLARATIVE_JSON_TREE_MAX_DEPTH, Math.max(1, rawMaxDepth))
  const maxNodes = Math.min(DECLARATIVE_JSON_TREE_MAX_NODES, Math.max(16, rawMaxNodes))
  let nodeCount = 0
  let truncated = false
  let maxDepthReached = 0

  function buildNode(value: unknown, path: string, depth: number, key?: string): SafeJsonTreeNode {
    nodeCount += 1
    if (depth > maxDepthReached)
      maxDepthReached = depth

    if (value === null) {
      return { path, ...(key !== undefined ? { key } : {}), kind: 'null', preview: 'null', rawValue: 'null' }
    }

    if (typeof value === 'string') {
      return {
        path,
        ...(key !== undefined ? { key } : {}),
        kind: 'string',
        preview: formatJsonPrimitivePreview(value),
        rawValue: value,
      }
    }

    if (typeof value === 'number') {
      const text = String(value)
      return {
        path,
        ...(key !== undefined ? { key } : {}),
        kind: 'number',
        preview: text,
        rawValue: text,
      }
    }

    if (typeof value === 'boolean') {
      const text = String(value)
      return {
        path,
        ...(key !== undefined ? { key } : {}),
        kind: 'boolean',
        preview: text,
        rawValue: text,
      }
    }

    if (Array.isArray(value)) {
      const size = value.length
      if (depth >= maxDepth || nodeCount >= maxNodes) {
        if (size > 0)
          truncated = true
        return {
          path,
          ...(key !== undefined ? { key } : {}),
          kind: 'array',
          size,
          preview: `[${size} ${size === 1 ? 'item' : 'items'}]`,
          truncated: size > 0,
        }
      }
      const children: SafeJsonTreeNode[] = []
      let nodeTruncated = false
      for (let idx = 0; idx < size; idx += 1) {
        if (nodeCount >= maxNodes) {
          truncated = true
          nodeTruncated = true
          break
        }
        children.push(buildNode(value[idx], `${path}[${idx}]`, depth + 1, String(idx)))
      }
      return {
        path,
        ...(key !== undefined ? { key } : {}),
        kind: 'array',
        size,
        preview: `[${size} ${size === 1 ? 'item' : 'items'}]`,
        children,
        ...(nodeTruncated ? { truncated: true } : {}),
      }
    }

    const record = value as Record<string, unknown>
    const ownKeys = Object.keys(record).filter(k => !FORBIDDEN_KEYS.has(k))
    const size = ownKeys.length
    if (depth >= maxDepth || nodeCount >= maxNodes) {
      if (size > 0)
        truncated = true
      return {
        path,
        ...(key !== undefined ? { key } : {}),
        kind: 'object',
        size,
        preview: `{${size} ${size === 1 ? 'key' : 'keys'}}`,
        truncated: size > 0,
      }
    }
    const children: SafeJsonTreeNode[] = []
    let nodeTruncated = false
    for (const childKey of ownKeys) {
      if (nodeCount >= maxNodes) {
        truncated = true
        nodeTruncated = true
        break
      }
      const childPath = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(childKey)
        ? `${path}.${childKey}`
        : `${path}[${JSON.stringify(childKey)}]`
      children.push(buildNode(record[childKey], childPath, depth + 1, childKey))
    }
    return {
      path,
      ...(key !== undefined ? { key } : {}),
      kind: 'object',
      size,
      preview: `{${size} ${size === 1 ? 'key' : 'keys'}}`,
      children,
      ...(nodeTruncated ? { truncated: true } : {}),
    }
  }

  const root = buildNode(parsed, '$', 0)
  return {
    ok: true,
    root,
    nodeCount,
    truncated,
    maxDepthReached,
  }
}

// ==================== Ergonomic Pure-JSON Builders ====================

export const declarativePrimitives = Object.freeze({
  codeBlock(input: TuffDeclarativeCodeBlock): TuffDeclarativeCodeBlock {
    const sanitized = sanitizeCodeBlock(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffDeclarativeCodeBlock specification')
    return sanitized
  },
  tabFilter(input: TuffDeclarativeTabFilter): TuffDeclarativeTabFilter {
    const sanitized = sanitizeTabFilter(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffDeclarativeTabFilter specification')
    return sanitized
  },
  actionBar(input: TuffDeclarativeActionBar): TuffDeclarativeActionBar {
    const sanitized = sanitizeActionBar(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffDeclarativeActionBar specification')
    return sanitized
  },
  splitDetail(input: TuffDeclarativeSplitDetail): TuffDeclarativeSplitDetail {
    const sanitized = sanitizeSplitDetail(input)
    if (!sanitized)
      throw new TypeError('Invalid TuffDeclarativeSplitDetail specification')
    return sanitized
  },
})
