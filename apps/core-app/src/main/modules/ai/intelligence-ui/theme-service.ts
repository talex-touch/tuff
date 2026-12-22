/**
 * Main-process authoritative TDS Theme registry and Agent programmable theme service (`L045`).
 *
 * Aligns with upstream T3 `t3_theme_read` and `t3_theme_set` while enforcing Tuff's
 * WCAG 2.1 AA + Refraction 0.85 contrast gates (`validateTdsThemePack`), strict custom CSS
 * sanitization (<= 100 KB), rollback history, and live broadcast notifications.
 */

import type {
  TdsThemeColorTokenKey,
  TdsThemeContrastReport,
  TdsThemePack,
  TdsThemeTokenOverrides
} from '@talex-touch/utils/tds-theme'
import { Buffer } from 'node:buffer'
import {
  cloneThemePack,
  exportThemePackAsCss,
  getBuiltInThemePack,
  TDS_DEFAULT_THEME_PACK,
  TDS_DEFAULT_THEME_PACK_ID,
  TDS_THEME_PACK_SCHEMA_VERSION,
  TDS_THEME_PACKS,
  TDS_THEME_TOKEN_CSS_VAR_MAP,
  validateTdsThemePack
} from '@talex-touch/utils/tds-theme'

export const THEME_MAX_CUSTOM_CSS_BYTES = 100_000
export const THEME_MAX_CUSTOM_THEMES = 24
export const THEME_MAX_ROLLBACK_DEPTH = 20

export type ThemeAppearanceMode = 'light' | 'dark' | 'system'

export interface T3ThemeDefinitionInput {
  name: string
  appearance: 'light' | 'dark'
  accent?: string
  canvas?: string
  colors?: Record<string, unknown>
  variants?: {
    light?: Record<string, unknown>
    dark?: Record<string, unknown>
  }
  css?: string
  version?: number
}

export interface ThemeReadRequest {
  themeId?: string
}

export interface ThemeSetRequest {
  themeId?: string
  appearance?: ThemeAppearanceMode
  theme?: T3ThemeDefinitionInput
}

export interface StoredThemeRecord {
  id: string
  builtIn: boolean
  pack: TdsThemePack
  customCss?: string
  updatedAt: number
}

export interface ThemeSummary {
  id: string
  name: string
  description: string
  version: string
  author: string
  builtIn: boolean
  hasCustomCss: boolean
  active: boolean
}

export interface ThemeRestyleGuide {
  colorRoles: Readonly<Record<string, { tdsToken: string; cssVar: string; role: string }>>
  cssSelectors: readonly string[]
  contrastRules: readonly string[]
  limits: {
    maxCustomCssBytes: number
    maxCustomThemes: number
  }
}

export interface ThemeReadResult {
  ok: boolean
  activeThemeId: string
  appearance: ThemeAppearanceMode
  revision: number
  canRollback: boolean
  activeCss: string
  themes: ThemeSummary[]
  requestedTheme?: {
    id: string
    builtIn: boolean
    pack: TdsThemePack
    customCss?: string
    exportedCss: string
  }
  guide: ThemeRestyleGuide
  error?: string
}

export interface ThemeChangedEvent {
  revision: number
  activeThemeId: string
  appearance: ThemeAppearanceMode
  pack: TdsThemePack
  customCss?: string
  exportedCss: string
  reason: 'set' | 'rollback'
}

export interface ThemeSetResult {
  ok: boolean
  activeThemeId?: string
  appearance?: ThemeAppearanceMode
  revision?: number
  exportedCss?: string
  contrastReport?: TdsThemeContrastReport
  errorCode?: string
  errors?: string[]
  error?: string
}

export interface ThemeCssSanitizationResult {
  ok: boolean
  css?: string
  errors: string[]
}

const CUSTOM_CSS_FORBIDDEN_PATTERNS: ReadonlyArray<{ label: string; pattern: RegExp }> = [
  { label: '@import rule', pattern: /@\s*import\b/i },
  { label: 'expression() call', pattern: /expression\s*\(/i },
  { label: 'javascript: URI', pattern: /javascript\s*:/i },
  { label: 'vbscript: URI', pattern: /vbscript\s*:/i },
  { label: 'closing </style tag', pattern: /<\s*\/\s*style\b/i },
  { label: '<script tag', pattern: /<\s*script\b/i },
  { label: 'HTML tag delimiter', pattern: /<[a-z!/]/i },
  { label: 'IE behavior property', pattern: /\bbehavior\s*:/i },
  { label: '-moz-binding property', pattern: /-moz-binding\s*:/i },
  {
    label: 'external network url()',
    pattern: /\burl\(\s*['"]?\s*(?:https?:|\/\/|file:|data\s*:\s*text\/html)/i
  }
]

/**
 * Strips CSS comments and normalizes CSS hex escapes so obfuscated payloads like
 * `@\69mport` or `java\73cript:` cannot slip past static pattern checks.
 */
function normalizeCssForInspection(rawCss: string): string {
  const withoutComments = rawCss.replace(/\/\*[\s\S]*?\*\//g, '')
  const hexDecoded = withoutComments.replace(/\\([0-9a-fA-F]{1,6})\s?/g, (_m, hex: string) => {
    const code = Number.parseInt(hex, 16)
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ''
    try {
      return String.fromCodePoint(code)
    } catch {
      return ''
    }
  })
  // CSS Level 3 non-hex escape sequences (e.g. `@\import`, `u\rl(https://...)`)
  return hexDecoded.replace(/\\([^\da-fA-F\r\n])/g, '$1')
}

/**
 * Validates and sanitizes optional custom CSS attached to a published theme (`<= 100 KB`).
 * Rejects `@import`, `expression()`, `javascript:`, `</style`, external `url()`, and control chars.
 */
export function sanitizeCustomThemeCss(rawCss: string): ThemeCssSanitizationResult {
  const errors: string[] = []
  if (typeof rawCss !== 'string') {
    return { ok: false, errors: ['Custom CSS must be a string.'] }
  }

  const byteLength = Buffer.byteLength(rawCss, 'utf8')
  if (rawCss.length > THEME_MAX_CUSTOM_CSS_BYTES || byteLength > THEME_MAX_CUSTOM_CSS_BYTES) {
    return {
      ok: false,
      errors: [
        `Custom CSS size (${Math.max(rawCss.length, byteLength)} bytes) exceeds maximum of ${THEME_MAX_CUSTOM_CSS_BYTES} bytes.`
      ]
    }
  }

  for (let i = 0; i < rawCss.length; i += 1) {
    const code = rawCss.charCodeAt(i)
    if (code === 0 || (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d)) {
      errors.push('Custom CSS contains forbidden control characters.')
      break
    }
  }

  const inspected = normalizeCssForInspection(rawCss)
  for (const rule of CUSTOM_CSS_FORBIDDEN_PATTERNS) {
    if (rule.pattern.test(rawCss) || rule.pattern.test(inspected)) {
      errors.push(`Custom CSS rejected: forbidden ${rule.label}.`)
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors }
  }

  return { ok: true, css: rawCss.trim(), errors: [] }
}

const SEMANTIC_ROLE_TO_TDS_TOKEN: Readonly<Record<string, TdsThemeColorTokenKey>> = {
  bg: 'bg',
  background: 'bg',
  canvas: 'bg',
  surface: 'surface',
  card: 'surface',
  popover: 'surface',
  surface2: 'surface2',
  secondary: 'surface2',
  muted: 'surface2',
  border: 'border',
  borderstrong: 'borderStrong',
  textprimary: 'textPrimary',
  foreground: 'textPrimary',
  cardforeground: 'textPrimary',
  textregular: 'textRegular',
  mutedforeground: 'textRegular',
  textsecondary: 'textSecondary',
  textmuted: 'textMuted',
  primary: 'primary',
  accent: 'primary',
  ring: 'primary',
  primarysoft: 'primarySoft',
  accentsurface: 'primarySoft',
  primaryborder: 'primaryBorder',
  onprimary: 'onPrimary',
  primaryforeground: 'onPrimary',
  success: 'success',
  warning: 'warning',
  danger: 'danger',
  destructive: 'danger',
  info: 'info'
}

const THEME_RESTYLE_GUIDE: ThemeRestyleGuide = Object.freeze({
  colorRoles: Object.freeze({
    background: { tdsToken: 'bg', cssVar: '--shell-bg', role: 'Opaque app window & page canvas' },
    surface: { tdsToken: 'surface', cssVar: '--shell-surface', role: 'Primary elevated card/pane' },
    surface2: {
      tdsToken: 'surface2',
      cssVar: '--shell-surface-2',
      role: 'Secondary inset surface & muted fills'
    },
    border: { tdsToken: 'border', cssVar: '--shell-border', role: '1px hairline border' },
    borderStrong: {
      tdsToken: 'borderStrong',
      cssVar: '--shell-border-strong',
      role: 'Hover/active hairline border'
    },
    foreground: {
      tdsToken: 'textPrimary',
      cssVar: '--shell-text-primary',
      role: 'Primary body & heading ink (>= 4.5:1 on bg/surface)'
    },
    textRegular: {
      tdsToken: 'textRegular',
      cssVar: '--shell-text-regular',
      role: 'Standard UI copy ink (>= 4.5:1 on bg/surface)'
    },
    mutedForeground: {
      tdsToken: 'textSecondary',
      cssVar: '--shell-text-secondary',
      role: 'Secondary labels & metadata'
    },
    primary: {
      tdsToken: 'primary',
      cssVar: '--shell-primary',
      role: 'Brand accent & focus ring (>= 3.0:1 on bg)'
    },
    primaryForeground: {
      tdsToken: 'onPrimary',
      cssVar: '--shell-on-primary',
      role: 'Ink placed on primary fill (>= 4.5:1 on primary)'
    },
    success: { tdsToken: 'success', cssVar: '--shell-success', role: 'Positive status ink' },
    warning: { tdsToken: 'warning', cssVar: '--shell-warning', role: 'Warning status ink' },
    destructive: { tdsToken: 'danger', cssVar: '--shell-danger', role: 'Destructive/error ink' },
    info: { tdsToken: 'info', cssVar: '--shell-info', role: 'Informational status ink' }
  }),
  cssSelectors: Object.freeze([
    ':root:not(.contrast)',
    '.dark:not(.contrast)',
    '[data-surface="home"]',
    '[data-surface="side-panel"]',
    '[data-surface="corebox"]'
  ]),
  contrastRules: Object.freeze([
    'All color tokens must be valid #rgb, #rrggbb, or #rrggbbaa hex values; bg must be opaque.',
    'textPrimary and textRegular must meet WCAG 2.1 AA >= 4.5:1 on both bg and surface (opaque + Refraction 0.85 glass).',
    'onPrimary must meet WCAG 2.1 AA >= 4.5:1 on primary; primary must meet >= 3.0:1 on bg.',
    'High-contrast accessibility modes (html.contrast / html.dark.contrast) always retain precedence.'
  ]),
  limits: {
    maxCustomCssBytes: THEME_MAX_CUSTOM_CSS_BYTES,
    maxCustomThemes: THEME_MAX_CUSTOM_THEMES
  }
})

function slugifyThemeId(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, '')
    .slice(0, 60)
  return slug.length >= 2 ? slug : `custom-${slug || 'theme'}`
}

function mapColorsToTokenOverrides(
  rawColors: Record<string, unknown> | undefined,
  base: TdsThemeTokenOverrides
): { overrides: TdsThemeTokenOverrides; unknownKeys: string[]; invalidTypeKeys: string[] } {
  const overrides: TdsThemeTokenOverrides = { ...base }
  const unknownKeys: string[] = []
  const invalidTypeKeys: string[] = []
  if (!rawColors) return { overrides, unknownKeys, invalidTypeKeys }

  for (const [rawKey, value] of Object.entries(rawColors)) {
    const normalizedKey = rawKey
      .replace(/^--(?:shell-|tx-)?/, '')
      .replace(/[^a-zA-Z0-9]/g, '')
      .toLowerCase()
    if (
      normalizedKey === 'radiussm' ||
      normalizedKey === 'radiusmd' ||
      normalizedKey === 'radiuslg' ||
      normalizedKey === 'radius'
    ) {
      if (typeof value !== 'string') {
        invalidTypeKeys.push(rawKey)
        continue
      }
      const targetKey =
        normalizedKey === 'radiussm'
          ? 'radiusSm'
          : normalizedKey === 'radiuslg'
            ? 'radiusLg'
            : 'radiusMd'
      overrides[targetKey] = value
      continue
    }

    const mapped = SEMANTIC_ROLE_TO_TDS_TOKEN[normalizedKey]
    if (!mapped) {
      unknownKeys.push(rawKey)
      continue
    }
    if (typeof value !== 'string') {
      invalidTypeKeys.push(rawKey)
      continue
    }
    overrides[mapped] = value
  }

  return { overrides, unknownKeys, invalidTypeKeys }
}

function buildPackFromT3ThemeInput(
  themeId: string,
  input: T3ThemeDefinitionInput
): { pack: TdsThemePack; mappingErrors: string[] } {
  const mappingErrors: string[] = []
  const baseLight: TdsThemeTokenOverrides = { ...TDS_DEFAULT_THEME_PACK.tokens.light }
  const baseDark: TdsThemeTokenOverrides = { ...TDS_DEFAULT_THEME_PACK.tokens.dark }

  const commonColors: Record<string, unknown> = { ...(input.colors ?? {}) }
  if (typeof input.accent === 'string' && input.accent.trim()) {
    commonColors.accent = input.accent.trim()
  }
  if (typeof input.canvas === 'string' && input.canvas.trim()) {
    commonColors.canvas = input.canvas.trim()
  }

  // Apply top-level colors to the declared primary appearance, and explicit variants to each ramp
  const lightSource =
    input.appearance === 'light'
      ? { ...commonColors, ...(input.variants?.light ?? {}) }
      : { ...(input.variants?.light ?? {}) }
  const darkSource =
    input.appearance === 'dark'
      ? { ...commonColors, ...(input.variants?.dark ?? {}) }
      : { ...(input.variants?.dark ?? {}) }

  const lightMapped = mapColorsToTokenOverrides(lightSource, baseLight)
  const darkMapped = mapColorsToTokenOverrides(darkSource, baseDark)

  for (const key of [...lightMapped.invalidTypeKeys, ...darkMapped.invalidTypeKeys]) {
    mappingErrors.push(`Theme color token "${key}" must be a string.`)
  }
  for (const key of [...lightMapped.unknownKeys, ...darkMapped.unknownKeys]) {
    mappingErrors.push(`Unknown theme color role "${key}".`)
  }

  const versionStr =
    typeof input.version === 'number' && Number.isFinite(input.version)
      ? `${Math.max(1, Math.floor(input.version))}.0.0`
      : '1.0.0'

  const pack: TdsThemePack = {
    schemaVersion: TDS_THEME_PACK_SCHEMA_VERSION,
    meta: {
      id: themeId,
      name: input.name.trim(),
      description: `Custom ${input.appearance} theme published via IntelligentUI theme service.`,
      version: versionStr,
      author: 'User / Agent',
      builtIn: false
    },
    tokens: {
      light: lightMapped.overrides,
      dark: darkMapped.overrides
    }
  }

  return { pack, mappingErrors }
}

interface RollbackSnapshot {
  activeThemeId: string
  appearance: ThemeAppearanceMode
  customThemes: Array<{ id: string; pack: TdsThemePack; customCss?: string; updatedAt: number }>
}

export interface IntelligenceUiThemeServiceOptions {
  initialThemeId?: string
  initialAppearance?: ThemeAppearanceMode
  now?: () => number
  checkRefraction?: boolean
}

export class IntelligenceUiThemeService {
  private readonly builtIns = new Map<string, StoredThemeRecord>()
  private readonly customThemes = new Map<string, StoredThemeRecord>()
  private readonly rollbackStack: RollbackSnapshot[] = []
  private readonly listeners = new Set<(event: ThemeChangedEvent) => void>()
  private readonly now: () => number
  private readonly checkRefraction: boolean

  private activeThemeId: string
  private appearance: ThemeAppearanceMode
  private revision = 1

  constructor(options: IntelligenceUiThemeServiceOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.checkRefraction = options.checkRefraction !== false

    for (const pack of TDS_THEME_PACKS) {
      this.builtIns.set(pack.meta.id, {
        id: pack.meta.id,
        builtIn: true,
        pack: cloneThemePack(pack),
        updatedAt: 0
      })
    }

    const initialId = options.initialThemeId ?? TDS_DEFAULT_THEME_PACK_ID
    this.activeThemeId = this.builtIns.has(initialId) ? initialId : TDS_DEFAULT_THEME_PACK_ID
    this.appearance = options.initialAppearance ?? 'system'
  }

  onThemeChanged(listener: (event: ThemeChangedEvent) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getActiveState(): {
    activeThemeId: string
    appearance: ThemeAppearanceMode
    revision: number
    pack: TdsThemePack
    customCss?: string
    exportedCss: string
  } {
    const record =
      this.findRecord(this.activeThemeId) ?? this.builtIns.get(TDS_DEFAULT_THEME_PACK_ID)!
    return {
      activeThemeId: record.id,
      appearance: this.appearance,
      revision: this.revision,
      pack: cloneThemePack(record.pack),
      ...(record.customCss ? { customCss: record.customCss } : {}),
      exportedCss: this.buildCombinedCss(record)
    }
  }

  readTheme(request: ThemeReadRequest = {}): ThemeReadResult {
    const active = this.getActiveState()
    const themes: ThemeSummary[] = []

    for (const rec of this.builtIns.values()) {
      themes.push(this.toSummary(rec))
    }
    for (const rec of this.customThemes.values()) {
      themes.push(this.toSummary(rec))
    }

    let requestedTheme: ThemeReadResult['requestedTheme']
    if (request.themeId !== undefined) {
      const requestedId = request.themeId.trim()
      const found = this.findRecord(requestedId)
      if (!found) {
        return {
          ok: false,
          activeThemeId: active.activeThemeId,
          appearance: active.appearance,
          revision: active.revision,
          canRollback: this.rollbackStack.length > 0,
          activeCss: active.exportedCss,
          themes,
          guide: THEME_RESTYLE_GUIDE,
          error: `THEME_NOT_FOUND: theme "${requestedId}" does not exist.`
        }
      }
      requestedTheme = {
        id: found.id,
        builtIn: found.builtIn,
        pack: cloneThemePack(found.pack),
        ...(found.customCss ? { customCss: found.customCss } : {}),
        exportedCss: this.buildCombinedCss(found)
      }
    }

    return {
      ok: true,
      activeThemeId: active.activeThemeId,
      appearance: active.appearance,
      revision: active.revision,
      canRollback: this.rollbackStack.length > 0,
      activeCss: active.exportedCss,
      themes,
      ...(requestedTheme ? { requestedTheme } : {}),
      guide: THEME_RESTYLE_GUIDE
    }
  }

  setTheme(request: ThemeSetRequest): ThemeSetResult {
    if (
      !request ||
      (request.themeId === undefined &&
        request.appearance === undefined &&
        request.theme === undefined)
    ) {
      return {
        ok: false,
        errorCode: 'THEME_INPUT_INVALID',
        error: 'THEME_INPUT_INVALID: specify at least one of themeId, appearance, or theme.'
      }
    }

    if (
      request.appearance !== undefined &&
      request.appearance !== 'light' &&
      request.appearance !== 'dark' &&
      request.appearance !== 'system'
    ) {
      return {
        ok: false,
        errorCode: 'THEME_INVALID_APPEARANCE',
        error: 'THEME_INVALID_APPEARANCE: appearance must be "light", "dark", or "system".'
      }
    }

    const nextAppearance = request.appearance ?? this.appearance

    // Case 1: Publish/update a custom theme and activate it
    if (request.theme !== undefined) {
      const themeInput = request.theme
      if (!themeInput || typeof themeInput.name !== 'string' || !themeInput.name.trim()) {
        return {
          ok: false,
          errorCode: 'THEME_INVALID_INPUT',
          error: 'THEME_INVALID_INPUT: theme.name is required.'
        }
      }
      if (themeInput.appearance !== 'light' && themeInput.appearance !== 'dark') {
        return {
          ok: false,
          errorCode: 'THEME_INVALID_INPUT',
          error: 'THEME_INVALID_INPUT: theme.appearance must be "light" or "dark".'
        }
      }

      const targetId =
        typeof request.themeId === 'string' && request.themeId.trim().length > 0
          ? request.themeId.trim()
          : slugifyThemeId(themeInput.name)

      if (getBuiltInThemePack(targetId)) {
        return {
          ok: false,
          errorCode: 'THEME_BUILTIN_IMMUTABLE',
          error: `THEME_BUILTIN_IMMUTABLE: built-in theme "${targetId}" cannot be overwritten.`
        }
      }

      if (!this.customThemes.has(targetId) && this.customThemes.size >= THEME_MAX_CUSTOM_THEMES) {
        return {
          ok: false,
          errorCode: 'THEME_LIMIT_REACHED',
          error: `THEME_LIMIT_REACHED: maximum of ${THEME_MAX_CUSTOM_THEMES} custom themes reached.`
        }
      }

      let sanitizedCss: string | undefined
      if (themeInput.css !== undefined) {
        const cssResult = sanitizeCustomThemeCss(themeInput.css)
        if (!cssResult.ok) {
          return {
            ok: false,
            errorCode: 'THEME_CSS_REJECTED',
            errors: cssResult.errors,
            error: `THEME_CSS_REJECTED: ${cssResult.errors.join(' ')}`
          }
        }
        sanitizedCss = cssResult.css || undefined
      }

      const { pack, mappingErrors } = buildPackFromT3ThemeInput(targetId, themeInput)
      if (mappingErrors.length > 0) {
        return {
          ok: false,
          errorCode: 'THEME_VALIDATION_FAILED',
          errors: mappingErrors,
          error: `THEME_VALIDATION_FAILED: ${mappingErrors.join(' ')}`
        }
      }

      const validation = validateTdsThemePack(pack, { checkRefraction: this.checkRefraction })
      if (!validation.valid || !validation.pack) {
        return {
          ok: false,
          errorCode: 'THEME_VALIDATION_FAILED',
          errors: validation.errors,
          contrastReport: validation.contrastReport,
          error: `THEME_VALIDATION_FAILED: ${validation.errors.join(' ')}`
        }
      }

      this.pushRollbackSnapshot()

      const record: StoredThemeRecord = {
        id: targetId,
        builtIn: false,
        pack: cloneThemePack(validation.pack),
        ...(sanitizedCss ? { customCss: sanitizedCss } : {}),
        updatedAt: this.now()
      }
      this.customThemes.set(targetId, record)
      this.activeThemeId = targetId
      this.appearance = request.appearance ?? themeInput.appearance
      this.revision += 1

      const exportedCss = this.buildCombinedCss(record)
      this.emitChanged(record, exportedCss, 'set')

      return {
        ok: true,
        activeThemeId: this.activeThemeId,
        appearance: this.appearance,
        revision: this.revision,
        exportedCss,
        contrastReport: validation.contrastReport
      }
    }

    // Case 2: Switch to an existing themeId and/or change appearance
    let nextThemeId = this.activeThemeId
    if (request.themeId !== undefined) {
      const requestedId = request.themeId.trim()
      if (!this.findRecord(requestedId)) {
        return {
          ok: false,
          errorCode: 'THEME_NOT_FOUND',
          error: `THEME_NOT_FOUND: theme "${requestedId}" does not exist.`
        }
      }
      nextThemeId = requestedId
    }

    this.pushRollbackSnapshot()
    this.activeThemeId = nextThemeId
    this.appearance = nextAppearance
    this.revision += 1

    const record = this.findRecord(this.activeThemeId)!
    const exportedCss = this.buildCombinedCss(record)
    this.emitChanged(record, exportedCss, 'set')

    return {
      ok: true,
      activeThemeId: this.activeThemeId,
      appearance: this.appearance,
      revision: this.revision,
      exportedCss
    }
  }

  rollbackTheme(): ThemeSetResult {
    const previous = this.rollbackStack.pop()
    if (!previous) {
      return {
        ok: false,
        errorCode: 'THEME_ROLLBACK_EMPTY',
        error: 'THEME_ROLLBACK_EMPTY: no previous theme state available to restore.'
      }
    }

    this.customThemes.clear()
    for (const item of previous.customThemes) {
      this.customThemes.set(item.id, {
        id: item.id,
        builtIn: false,
        pack: cloneThemePack(item.pack),
        ...(item.customCss ? { customCss: item.customCss } : {}),
        updatedAt: item.updatedAt
      })
    }

    this.activeThemeId = previous.activeThemeId
    this.appearance = previous.appearance
    this.revision += 1

    const record =
      this.findRecord(this.activeThemeId) ?? this.builtIns.get(TDS_DEFAULT_THEME_PACK_ID)!
    const exportedCss = this.buildCombinedCss(record)
    this.emitChanged(record, exportedCss, 'rollback')

    return {
      ok: true,
      activeThemeId: this.activeThemeId,
      appearance: this.appearance,
      revision: this.revision,
      exportedCss
    }
  }

  getTokenCssVarMap(): Readonly<Record<string, string>> {
    return TDS_THEME_TOKEN_CSS_VAR_MAP
  }

  private findRecord(id: string): StoredThemeRecord | undefined {
    return this.builtIns.get(id) ?? this.customThemes.get(id)
  }

  private toSummary(record: StoredThemeRecord): ThemeSummary {
    return {
      id: record.id,
      name: record.pack.meta.name,
      description: record.pack.meta.description,
      version: record.pack.meta.version,
      author: record.pack.meta.author,
      builtIn: record.builtIn,
      hasCustomCss: Boolean(record.customCss),
      active: record.id === this.activeThemeId
    }
  }

  private buildCombinedCss(record: StoredThemeRecord): string {
    const baseCss = exportThemePackAsCss(record.pack, { checkRefraction: this.checkRefraction })
    if (!record.customCss) return baseCss
    return `${baseCss}\n\n/* Custom Theme CSS: ${record.id} */\n${record.customCss}`
  }

  private pushRollbackSnapshot(): void {
    this.rollbackStack.push({
      activeThemeId: this.activeThemeId,
      appearance: this.appearance,
      customThemes: Array.from(this.customThemes.values()).map((entry) => ({
        id: entry.id,
        pack: cloneThemePack(entry.pack),
        ...(entry.customCss ? { customCss: entry.customCss } : {}),
        updatedAt: entry.updatedAt
      }))
    })
    if (this.rollbackStack.length > THEME_MAX_ROLLBACK_DEPTH) {
      this.rollbackStack.shift()
    }
  }

  private emitChanged(
    record: StoredThemeRecord,
    exportedCss: string,
    reason: 'set' | 'rollback'
  ): void {
    const event: ThemeChangedEvent = {
      revision: this.revision,
      activeThemeId: record.id,
      appearance: this.appearance,
      pack: cloneThemePack(record.pack),
      ...(record.customCss ? { customCss: record.customCss } : {}),
      exportedCss,
      reason
    }
    for (const listener of this.listeners) {
      try {
        listener(event)
      } catch {
        // Isolate subscriber errors so theme updates continue delivering to other listeners.
      }
    }
  }
}
