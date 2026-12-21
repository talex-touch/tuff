/**
 * Framework-agnostic TuffEx surface contract.
 *
 * Default surface across TuffEx is `'refraction'`, with clean core CSS `'solid'`
 * fallback (`fallbackMode: 'solid'`) when no optical renderer from
 * `@talex-touch/tuffex-fx` is registered. Hosts can register the FX renderer
 * (or override locally / via `<TxSurfaceProvider mode="solid">`) without
 * static Layer 1 -> Layer 2 coupling.
 */

export const TX_CORE_SURFACE_MODES = ['solid', 'elevated', 'recessed', 'plain', 'mask'] as const
export type TxCoreSurfaceMode = (typeof TX_CORE_SURFACE_MODES)[number]

export const TX_FX_SURFACE_MODES = ['refraction', 'glass', 'blur', 'acrylic', 'mica'] as const
export type TxFxSurfaceMode = (typeof TX_FX_SURFACE_MODES)[number]

export const TX_SURFACE_MODES = [...TX_CORE_SURFACE_MODES, ...TX_FX_SURFACE_MODES] as const
export type TxSurfaceMode = (typeof TX_SURFACE_MODES)[number]

/** Legacy aliases mapped to `'solid'` at runtime. */
export type TxLegacySurfaceMode = 'pure' | 'flat'
export type TxSurfaceModeInput = TxSurfaceMode | TxLegacySurfaceMode

/** Locked architectural default surface mode across TuffEx. */
export const TX_DEFAULT_SURFACE_MODE: TxSurfaceMode = 'refraction'

export const TX_SURFACE_PRESETS = ['default', 'card', 'dialog', 'drawer', 'modal', 'overlay', 'section', 'panel'] as const
export type TxSurfacePreset = (typeof TX_SURFACE_PRESETS)[number]

export type TxSurfaceFxIntensity = 'mist' | 'balanced' | 'vivid'
export type TxSurfaceFxProfile = 'soft' | 'filmic' | 'cinematic'
export type TxSurfaceFxRenderer = 'css' | 'svg'

export interface TxSurfaceFxOptions {
  /** Refraction/glass visual preset intensity. */
  tone?: TxSurfaceFxIntensity
  /** Refraction strength (0-100). */
  strength?: number
  /** Refraction rendering profile. */
  profile?: TxSurfaceFxProfile
  /** Refraction renderer backend (`'css'` or `'svg'`). */
  renderer?: TxSurfaceFxRenderer
  /** Backdrop blur amount in px. */
  blur?: number
  /** Base or mask opacity (0-1). */
  opacity?: number
  /** Optional flow-light accent variant or `false` to disable. */
  flowLight?: string | false
  /** Flow-light intensity multiplier. */
  flowLightIntensity?: number
  /** Whether the surface sits over a native OS vibrancy/Mica backdrop. */
  systemBackdrop?: boolean
}

export interface TxSurfaceConfig {
  /** Active default surface mode for descendant containers. Defaults to `'refraction'`. */
  mode: TxSurfaceMode
  /** Optional preset hint for descendant containers. */
  preset?: TxSurfacePreset
  /** Optional FX options when an FX surface mode is active. */
  fx?: TxSurfaceFxIntensity | TxSurfaceFxOptions
  /** Core fallback mode when an FX mode is requested without a registered renderer. Defaults to `'solid'`. */
  fallbackMode?: TxCoreSurfaceMode
}

export interface TxSurfaceRendererSpec<TComponent = unknown> {
  /** Unique renderer identifier (e.g., `'tuffex-fx-base-surface'`). */
  id: string
  /** Surface modes handled by this renderer (e.g., `['refraction', 'glass', 'blur', 'acrylic', 'mica']`). */
  modes: readonly TxSurfaceMode[]
  /** Framework-specific surface component (e.g., Vue `TxBaseSurface`). */
  component: TComponent
  /** Optional accent overlay component (e.g., Vue `TxFlowLight`). */
  flowLightComponent?: TComponent
  /** Priority when multiple renderers claim the same mode (higher wins). Defaults to `0`. */
  priority?: number
}

export const TX_DEFAULT_SURFACE_CONFIG: Readonly<TxSurfaceConfig> = Object.freeze({
  mode: TX_DEFAULT_SURFACE_MODE,
  fallbackMode: 'solid',
})

const CORE_MODE_SET: ReadonlySet<string> = new Set(TX_CORE_SURFACE_MODES)
const FX_MODE_SET: ReadonlySet<string> = new Set(TX_FX_SURFACE_MODES)
const ALL_MODE_SET: ReadonlySet<string> = new Set(TX_SURFACE_MODES)

const LEGACY_SURFACE_MODE_MAP: Readonly<Record<string, TxSurfaceMode>> = {
  pure: 'solid',
  flat: 'solid',
}

const warnedSurfaceKeys = new Set<string>()

function isDevEnvironment(): boolean {
  const proc = Reflect.get(globalThis, 'process') as { env?: { NODE_ENV?: string } } | undefined
  if (typeof proc?.env?.NODE_ENV === 'string')
    return proc.env.NODE_ENV !== 'production'

  const devFlag = Reflect.get(globalThis, '__DEV__')
  if (typeof devFlag === 'boolean')
    return devFlag

  const metaEnv = Reflect.get(import.meta, 'env') as { DEV?: boolean, PROD?: boolean, MODE?: string } | undefined
  if (metaEnv?.PROD === true || metaEnv?.MODE === 'production')
    return false
  if (typeof metaEnv?.DEV === 'boolean')
    return metaEnv.DEV
  return false
}

function warnSurfaceOnce(value: string, resolved: TxSurfaceMode, componentName?: string, unknownValue = false): void {
  if (!isDevEnvironment())
    return
  const owner = componentName || 'TuffEx'
  const key = `${owner}:${value}`
  if (warnedSurfaceKeys.has(key))
    return
  warnedSurfaceKeys.add(key)

  if (unknownValue) {
    console.warn(`[${owner}] Unknown surface mode "${value}"; falling back to "${resolved}".`)
    return
  }
  console.warn(`[${owner}] Legacy surface mode "${value}" is deprecated; use "${resolved}" instead.`)
}

/**
 * Clears the deduplicated surface warning cache. Intended for unit tests.
 */
export function resetTxSurfaceWarnings(): void {
  warnedSurfaceKeys.clear()
}

export function isTxCoreSurfaceMode(value: unknown): value is TxCoreSurfaceMode {
  return typeof value === 'string' && CORE_MODE_SET.has(value)
}

export function isTxFxSurfaceMode(value: unknown): value is TxFxSurfaceMode {
  return typeof value === 'string' && FX_MODE_SET.has(value)
}

export function isTxSurfaceMode(value: unknown): value is TxSurfaceMode {
  return typeof value === 'string' && ALL_MODE_SET.has(value)
}

/**
 * Normalizes canonical and legacy surface mode values (`'pure' | 'flat' -> 'solid'`).
 */
export function normalizeTxSurfaceMode(
  value: TxSurfaceModeInput | string | null | undefined,
  componentName?: string,
  fallback: TxSurfaceMode = TX_DEFAULT_SURFACE_MODE,
): TxSurfaceMode {
  if (value === undefined || value === null || value === '')
    return fallback
  if (isTxSurfaceMode(value))
    return value
  const mapped = LEGACY_SURFACE_MODE_MAP[value]
  if (mapped) {
    warnSurfaceOnce(value, mapped, componentName)
    return mapped
  }
  warnSurfaceOnce(value, fallback, componentName, true)
  return fallback
}

/**
 * Merges a parent surface provider config with local overrides, defaulting to `'refraction'`
 * (with `'solid'` core fallback when no FX renderer is registered).
 */
export function resolveTxSurfaceConfig(
  override?: Partial<TxSurfaceConfig>,
  parent?: Partial<TxSurfaceConfig>,
): TxSurfaceConfig {
  const mode = override?.mode ?? parent?.mode ?? TX_DEFAULT_SURFACE_MODE
  const fallbackMode = override?.fallbackMode ?? parent?.fallbackMode ?? 'solid'
  const preset = override?.preset ?? parent?.preset
  const fx = override?.fx ?? parent?.fx

  return {
    mode,
    fallbackMode,
    ...(preset !== undefined ? { preset } : {}),
    ...(fx !== undefined ? { fx } : {}),
  }
}

export interface TxEffectiveSurfaceResult {
  mode: TxSurfaceMode
  degraded: boolean
}

/**
 * Resolves the effective runtime surface mode given whether an FX renderer is registered.
 * When an FX mode is requested without a registered renderer, degrades cleanly to `fallbackMode` (`'solid'`).
 */
export function resolveEffectiveTxSurfaceMode(
  requestedMode: TxSurfaceMode,
  hasRenderer: boolean,
  fallbackMode: TxCoreSurfaceMode = 'solid',
): TxEffectiveSurfaceResult {
  if (isTxFxSurfaceMode(requestedMode) && !hasRenderer) {
    return {
      mode: fallbackMode,
      degraded: true,
    }
  }
  return {
    mode: requestedMode,
    degraded: false,
  }
}
