export const TX_SIZES = ['xs', 'sm', 'md', 'lg'] as const
export type TxSize = (typeof TX_SIZES)[number]

export const TX_TONES = ['neutral', 'primary', 'success', 'warning', 'danger', 'info'] as const
export type TxTone = (typeof TX_TONES)[number]

export const TX_VARIANTS = ['solid', 'soft', 'outline', 'ghost'] as const
export type TxVariant = (typeof TX_VARIANTS)[number]

export const TX_VALIDATION_STATES = ['default', 'error', 'warning', 'success'] as const
export type TxValidationState = (typeof TX_VALIDATION_STATES)[number]

export const TX_SURFACES = ['solid', 'elevated', 'recessed', 'plain', 'refraction'] as const
export type TxSurface = (typeof TX_SURFACES)[number]

export const TX_SPACES = ['none', 'xs', 'sm', 'md', 'lg', 'xl'] as const
export type TxSpace = (typeof TX_SPACES)[number]

export const TX_FIELD_LAYOUTS = ['stacked', 'horizontal', 'control-first', 'setting-row'] as const
export type TxFieldLayout = (typeof TX_FIELD_LAYOUTS)[number]

export type TxSurfaceRole = 'chrome' | 'content'
export type TxSurfaceMode = 'solid' | 'refraction'
export type TxSurfaceScope = 'chrome' | 'all'

export interface TxSurfaceProviderConfig {
  readonly mode: TxSurfaceMode
  readonly scope: TxSurfaceScope
}

export const DEFAULT_SURFACE_CONFIG: Readonly<TxSurfaceProviderConfig> = Object.freeze({
  mode: 'refraction',
  scope: 'all',
})

/**
 * Resolves the effective surface for a component.
 *
 * Surface resolution rules:
 * - Default surface config is `{ mode: 'refraction', scope: 'all' }`, so both floating chrome
 *   and content containers default to `'refraction'`.
 * - When a provider opts into `scope: 'chrome'`, ONLY floating chrome (`role === 'chrome'`,
 *   e.g. Dialog panel, Select popover) adopts `'refraction'`; content containers (`role === 'content'`,
 *   e.g. Card) fall back to their opaque fallback (`'solid'`).
 * - When a provider sets `mode: 'solid'`, components resolve to `fallback` (`'solid'` or `'elevated'`).
 * - An explicit per-component `localSurface` always wins.
 */
export function resolveSurface(
  localSurface: TxSurface | undefined,
  role: TxSurfaceRole,
  providerConfig: Partial<TxSurfaceProviderConfig> | undefined,
  fallback: TxSurface = 'solid',
): TxSurface {
  if (localSurface !== undefined)
    return localSurface

  const mode = providerConfig?.mode ?? DEFAULT_SURFACE_CONFIG.mode
  const scope = providerConfig?.scope ?? DEFAULT_SURFACE_CONFIG.scope

  if (mode === 'refraction') {
    if (scope === 'all')
      return 'refraction'
    if (scope === 'chrome' && role === 'chrome')
      return 'refraction'
  }

  return fallback
}
