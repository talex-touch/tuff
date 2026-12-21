import type {
  TxSize,
  TxSizeInput,
  TxSurfaceFxIntensity,
  TxSurfaceFxOptions,
  TxSurfaceFxProfile,
  TxSurfaceFxRenderer,
  TxSurfaceModeInput,
} from '@talex-touch/tuffex-core'
import type { TxFlowLightVariant } from '../../../../utils/surface-provider'
import { defineTxVariants } from '@talex-touch/tuffex-core'

export type TxCardVariant = 'solid' | 'dashed' | 'plain'

/**
 * Canonical card surface options (`'solid' | 'elevated' | 'recessed' | 'refraction'`)
 * plus legacy/extended `TxSurfaceModeInput` modes for backward compatibility.
 */
export type TxCardSurface = 'solid' | 'elevated' | 'recessed' | 'refraction'

export type TxCardBackground = TxSurfaceModeInput

export type TxCardShadow = 'none' | 'soft' | 'medium'

/** Canonical card size scale (`xs | sm | md | lg`). Legacy `small | medium | large` accepted at runtime via `TxSizeInput`. */
export type TxCardSize = TxSize

export type TxCardRefractionTone = TxSurfaceFxIntensity

export interface TxCardFxOptions extends TxSurfaceFxOptions {
  /** Enable backdrop blur in glass/refraction modes. */
  glassBlur?: boolean
  /** Backdrop blur radius in px for glass/refraction modes. */
  glassBlurAmount?: number
  /** Enable translucent tint overlay in glass/refraction modes. */
  glassOverlay?: boolean
  /** Translucent tint overlay opacity (0-1). */
  glassOverlayOpacity?: number
  /** Refraction spectral dispersion angle in degrees. */
  angle?: number
  /** Opacity of SVG displacement layer under `renderer: 'svg'` (0-1). */
  glassOpacity?: number
  /** Whether refraction highlight tracks pointer movement. */
  lightFollowMouse?: boolean
  /** Pointer tracking influence (0-1). */
  lightFollowIntensity?: number
  /** Smooth pointer tracking with a spring. */
  lightSpring?: boolean
  /** Pointer tracking spring stiffness. */
  lightSpringStiffness?: number
  /** Pointer tracking spring damping. */
  lightSpringDamping?: number
  /** Optional flow-light accent variant or `false` to disable. */
  flowLight?: TxFlowLightVariant | false
  /** Flow-light intensity multiplier. */
  flowLightIntensity?: number
}

export type TxCardFx = TxSurfaceFxIntensity | TxCardFxOptions

export const TX_CARD_VARIANT_SPEC = defineTxVariants(
  {
    variant: {
      solid: { classes: 'is-solid', description: 'Solid hairline inset ring container.' },
      dashed: { classes: 'is-dashed', description: 'Dashed outline container.' },
      plain: { classes: 'is-plain', description: 'Borderless plain container.' },
    },
    surface: {
      solid: { classes: 'is-bg-solid', description: 'Semantic solid surface with 1px inset ring (also core fallback when FX is unregistered).' },
      elevated: { classes: 'is-bg-elevated', description: 'Elevated semantic surface.' },
      recessed: { classes: 'is-bg-recessed', description: 'Recessed secondary semantic surface.' },
      refraction: { classes: 'is-bg-refraction', description: 'Default optical refraction surface via @talex-touch/tuffex-fx (degrades cleanly to solid when unregistered).' },
    },
    shadow: {
      none: { classes: 'is-shadow-none', description: 'No outer drop shadow.' },
      soft: { classes: 'is-shadow-soft', description: 'Soft elevation shadow.' },
      medium: { classes: 'is-shadow-medium', description: 'Medium elevation shadow.' },
    },
    size: {
      xs: { classes: 'is-xs', description: 'Extra compact padding (8px).' },
      sm: { classes: 'is-sm', description: 'Compact padding (10px).' },
      md: { classes: 'is-md', description: 'Default padding (12px).' },
      lg: { classes: 'is-lg', description: 'Spacious padding (16px).' },
    },
  },
  {
    variant: 'solid',
    surface: 'refraction',
    shadow: 'none',
    size: 'md',
  },
)

export const TX_CARD_VARIANTS = TX_CARD_VARIANT_SPEC.variants
export const TX_CARD_DEFAULTS = TX_CARD_VARIANT_SPEC.defaults

export interface TxCardProps {
  /** Visual container outline style. @default 'solid' */
  variant?: TxCardVariant
  /**
   * Canonical surface mode (`'refraction' | 'solid' | 'elevated' | 'recessed'` or legacy surface mode).
   * When omitted, inherits `<TxSurfaceProvider>` mode (defaults to `'refraction'`, degrading cleanly to `'solid'` when FX is unregistered).
   */
  surface?: TxCardSurface | TxCardBackground
  /**
   * @deprecated Prefer `surface` (or root `<TxSurfaceProvider>`).
   * Defaults to inheriting `<TxSurfaceProvider>` (`'refraction'` when no provider is mounted).
   */
  background?: TxCardBackground
  /**
   * Optical FX configuration (`'mist' | 'balanced' | 'vivid'` or detailed `TxCardFxOptions`).
   * Consolidates legacy `refraction*`, `glass*`, and `flowLight*` top-level props.
   */
  fx?: TxCardFx
  /** Elevation shadow level. @default 'none' */
  shadow?: TxCardShadow
  /** Card density size (`'xs' | 'sm' | 'md' | 'lg'`; legacy `'small' | 'medium' | 'large'` normalized at runtime). @default 'md' */
  size?: TxSizeInput
  radius?: number
  padding?: number
  maskOpacity?: number
  fallbackMaskOpacity?: number
  surfaceMoving?: boolean
  clickable?: boolean
  /**
   * A faint light that follows the pointer over the card and glints along its border, drawn in
   * dark themes only. Follows `clickable` when absent.
   */
  specular?: boolean
  loading?: boolean
  loadingSpinnerSize?: number
  disabled?: boolean
  inertial?: boolean
  inertialMaxOffset?: number
  inertialRebound?: number

  /** @deprecated Use `fx: { glassBlur }` instead. */
  glassBlur?: boolean
  /** @deprecated Use `fx: { glassBlurAmount }` instead. */
  glassBlurAmount?: number
  /** @deprecated Use `fx: { glassOverlay }` instead. */
  glassOverlay?: boolean
  /** @deprecated Use `fx: { glassOverlayOpacity }` instead. */
  glassOverlayOpacity?: number
  /** @deprecated Use `fx: { strength }` instead. */
  refractionStrength?: number
  /** @deprecated Use `fx: { profile }` instead. */
  refractionProfile?: TxSurfaceFxProfile
  /** @deprecated Use `fx: 'mist' | 'balanced' | 'vivid'` or `fx: { tone }` instead. */
  refractionTone?: TxCardRefractionTone
  /** @deprecated Use `fx: { angle }` instead. */
  refractionAngle?: number
  /** @deprecated Use `fx: { renderer }` instead. */
  refractionRenderer?: TxSurfaceFxRenderer
  /** @deprecated Use `fx: { glassOpacity }` instead. */
  refractionGlassOpacity?: number
  /** @deprecated Use `fx: { lightFollowMouse }` instead. */
  refractionLightFollowMouse?: boolean
  /** @deprecated Use `fx: { lightFollowIntensity }` instead. */
  refractionLightFollowIntensity?: number
  /** @deprecated Use `fx: { lightSpring }` instead. */
  refractionLightSpring?: boolean
  /** @deprecated Use `fx: { lightSpringStiffness }` instead. */
  refractionLightSpringStiffness?: number
  /** @deprecated Use `fx: { lightSpringDamping }` instead. */
  refractionLightSpringDamping?: number
  /** @deprecated Use `fx: { flowLight }` instead. */
  flowLight?: TxFlowLightVariant | false
  /** @deprecated Use `fx: { flowLightIntensity }` instead. */
  flowLightIntensity?: number
}
