/**
 * Official UnoCSS semantic preset for TuffEx (`presetTuffex()`).
 *
 * Maps semantic surface, text, border, and inset-ring utility classes directly to
 * `--tx-*` CSS custom properties so product pages never hardcode hex colors or
 * redundant `dark:` overrides.
 *
 * Zero runtime dependency on `unocss` — returns a standard UnoCSS `Preset`-compatible object.
 */

export interface TuffexUnoRuleContext {
  readonly theme?: Record<string, unknown>
}

export type TuffexUnoCSSDeclarations = Readonly<Record<string, string>>
export type TuffexUnoStaticRule = readonly [string, TuffexUnoCSSDeclarations]
export type TuffexUnoDynamicRule = readonly [
  RegExp,
  (match: RegExpMatchArray, ctx?: TuffexUnoRuleContext) => TuffexUnoCSSDeclarations | undefined,
]
export type TuffexUnoRule = TuffexUnoStaticRule | TuffexUnoDynamicRule

export interface TuffexUnoPresetOptions {
  /**
   * Token class namespace prefix. Defaults to `'tx'` (producing `bg-tx-base`, `text-tx-primary`, etc.).
   */
  prefix?: string
}

export interface TuffexUnoPreset {
  readonly name: string
  readonly rules: readonly TuffexUnoStaticRule[]
  readonly theme: {
    readonly colors: Readonly<Record<string, Readonly<Record<string, string>>>>
  }
  readonly shortcuts: Readonly<Record<string, string>>
}

const SURFACE_TOKENS = {
  'canvas': 'var(--tx-bg-color-page)',
  'base': 'var(--tx-bg-color)',
  'elevated': 'var(--tx-bg-color-overlay)',
  'recessed': 'var(--tx-fill-color-lighter)',
  'tint': 'var(--tx-fill-color-light)',
  'raised': 'var(--tx-surface-raised)',
  'primary': 'var(--tx-color-primary)',
  'primary-soft': 'var(--tx-color-primary-light-9)',
  'success-soft': 'var(--tx-color-success-light-9)',
  'warning-soft': 'var(--tx-color-warning-light-9)',
  'danger-soft': 'var(--tx-color-danger-light-9)',
  'info-soft': 'var(--tx-color-info-light-9)',
} as const

const TEXT_TOKENS = {
  'primary': 'var(--tx-text-color-primary)',
  'regular': 'var(--tx-text-color-regular)',
  'subtle': 'var(--tx-text-color-secondary)',
  'muted': 'var(--tx-text-color-placeholder)',
  'disabled': 'var(--tx-text-color-disabled)',
  'brand': 'var(--tx-color-primary)',
  'on-primary': 'var(--tx-color-on-primary)',
  'danger': 'var(--tx-color-danger)',
  'success': 'var(--tx-color-success)',
  'warning': 'var(--tx-color-warning)',
  'info': 'var(--tx-color-info)',
} as const

const BORDER_TOKENS = {
  subtle: 'var(--tx-border-color-lighter)',
  line: 'var(--tx-border-color-light)',
  strong: 'var(--tx-border-color)',
  primary: 'var(--tx-color-primary)',
  danger: 'var(--tx-color-danger)',
  success: 'var(--tx-color-success)',
  warning: 'var(--tx-color-warning)',
  info: 'var(--tx-color-info)',
} as const

const RING_TOKENS = {
  line: 'inset 0 0 0 1px var(--tx-border-color-light)',
  strong: 'inset 0 0 0 1px var(--tx-border-color)',
  focus: 'inset 0 0 0 1.5px var(--tx-color-primary), var(--tx-focus-ring-shadow)',
  danger: 'inset 0 0 0 1px var(--tx-color-danger)',
  warning: 'inset 0 0 0 1px var(--tx-color-warning)',
  success: 'inset 0 0 0 1px var(--tx-color-success)',
} as const

/**
 * Semantic token groups exported for documentation, AI registries, and static audits.
 */
export const TX_UNOCSS_SEMANTIC_TOKENS = Object.freeze({
  surface: Object.freeze({ ...SURFACE_TOKENS }),
  text: Object.freeze({ ...TEXT_TOKENS }),
  border: Object.freeze({ ...BORDER_TOKENS }),
  ring: Object.freeze({ ...RING_TOKENS }),
})

/**
 * Builds the official UnoCSS semantic preset for TuffEx.
 */
export function presetTuffex(options: TuffexUnoPresetOptions = {}): TuffexUnoPreset {
  const prefix = options.prefix?.trim() || 'tx'
  const rules: TuffexUnoStaticRule[] = []

  for (const [key, value] of Object.entries(SURFACE_TOKENS))
    rules.push([`bg-${prefix}-${key}`, { 'background-color': value }])

  for (const [key, value] of Object.entries(TEXT_TOKENS))
    rules.push([`text-${prefix}-${key}`, { color: value }])

  for (const [key, value] of Object.entries(BORDER_TOKENS))
    rules.push([`border-${prefix}-${key}`, { 'border-color': value }])

  for (const [key, value] of Object.entries(RING_TOKENS))
    rules.push([`ring-${prefix}-${key}`, { 'box-shadow': value }])

  return {
    name: 'tuffex',
    rules,
    theme: {
      colors: {
        [prefix]: {
          canvas: SURFACE_TOKENS.canvas,
          base: SURFACE_TOKENS.base,
          elevated: SURFACE_TOKENS.elevated,
          recessed: SURFACE_TOKENS.recessed,
          tint: SURFACE_TOKENS.tint,
          primary: TEXT_TOKENS.primary,
          regular: TEXT_TOKENS.regular,
          subtle: TEXT_TOKENS.subtle,
          muted: TEXT_TOKENS.muted,
          danger: TEXT_TOKENS.danger,
          success: TEXT_TOKENS.success,
          warning: TEXT_TOKENS.warning,
          info: TEXT_TOKENS.info,
          line: BORDER_TOKENS.line,
          strong: BORDER_TOKENS.strong,
        },
      },
    },
    shortcuts: {
      [`${prefix}-surface-solid`]: `bg-${prefix}-base ring-${prefix}-line`,
      [`${prefix}-surface-elevated`]: `bg-${prefix}-elevated ring-${prefix}-line`,
      [`${prefix}-surface-recessed`]: `bg-${prefix}-recessed ring-${prefix}-line`,
    },
  }
}

export default presetTuffex
