// Ported from border-beam/src/types.ts
// (https://github.com/Jakubantalik/Libraries.dev). MIT License © 2026 Jakub Antalik.
// React-specific members (children/className/style/event callbacks) are dropped:
// Vue covers them through the default slot, attribute fallthrough and emits.

/**
 * Size/type preset for the border beam effect
 *
 * Rotate family (traveling/spinning beam):
 * - 'sm': Small button-sized with compact glow
 * - 'md': Medium card-sized with full border glow
 * - 'line': Bottom-only traveling glow with breathe and spike animations
 *
 * Pulse family (breathing glow, no rotation):
 * - 'pulse-outside': Glow blooms OUTWARD beyond the element (uncropped halo)
 * - 'pulse-inner': Glow breathes contained within the element's border
 */
export type BorderBeamSize = 'sm' | 'md' | 'line' | 'pulse-outside' | 'pulse-inner'

/**
 * How the beam is drawn
 * - 'glow': soft CSS gradients (default)
 * - 'dither': a canvas of small square pixels, each type with its own tuned
 *   dither (sm the comet on a pill, md edge lenses, line the sweep, the pulses
 *   an exhale), with dust where the light has been and a pointer magnet
 */
export type BorderBeamLook = 'glow' | 'dither'

/**
 * The mood the beam answers to, with `look="dither"`: calm (its own look),
 * confused (calmer, less dense) or frustrated (calmer still, sparser, its
 * colours muted). Pass a mood, or a reading object `{ mood, reaction }` where
 * `reaction` (0..1) sets how far the mood look goes. `'lost'` reads as
 * confused; `'away'` and `null` read as calm.
 */
export type BorderBeamMood
  = | 'calm'
    | 'confused'
    | 'frustrated'
    | 'lost'
    | 'away'
    | null
    | { mood: string | null, reaction?: number }

/**
 * Controller returned by a `success` plugin when `look="dither"` completes.
 */
export interface BorderBeamSuccessController {
  start?: () => void
  frame?: (dt: number) => void
  drop?: (pixels: Array<number | string>, specks: Array<number | string>) => void
  resume?: () => void
  destroy?: () => void
}

/**
 * Optional success animation plugin factory for `done` with `look="dither"`.
 */
export type BorderBeamSuccess = (
  beam: unknown,
  info: { size: BorderBeamSize },
) => BorderBeamSuccessController

/**
 * Theme mode for adapting beam colors to background
 */
export type BorderBeamTheme = 'dark' | 'light' | 'auto'

/**
 * Color variant for the beam effect
 * - 'colorful': Full rainbow spectrum (default)
 * - 'mono': Monochromatic grayscale
 * - 'ocean': Blue and purple tones
 * - 'sunset': Warm orange, yellow, and red tones
 * - 'forest': Green and teal tones
 * - 'candy': Pink and magenta tones
 * - 'ice': Cyan and pale blue tones
 * - 'gold': Amber and yellow tones
 */
export type BorderBeamColorVariant
  = | 'colorful'
    | 'mono'
    | 'ocean'
    | 'sunset'
    | 'forest'
    | 'candy'
    | 'ice'
    | 'gold'

/**
 * Configuration for a size preset
 */
export interface SizeConfig {
  borderRadius: number
  borderWidth: number
  width?: number
  height?: number
}

/**
 * Theme color configuration
 */
export interface ThemeColors {
  strokeOpacity: number
  innerOpacity: number
  bloomOpacity: number
  innerShadow: string
  saturation: number
  /** Optional per-type default brightness (used by pulse types). Falls back to 1.3. */
  brightness?: number
  /**
   * Optional opacity of the 1px hairline border that frames the element.
   * Used by 'pulse-outside' so the colored stroke rides a subtle outline.
   * Falls back to 0 (no hairline).
   */
  hairlineOpacity?: number
}

/**
 * Props for the TxBorderBeam component
 */
export interface BorderBeamProps {
  /**
   * Size/type preset
   * Rotate family: 'sm' (compact), 'md' (full border, default), 'line' (bottom traveling).
   * Pulse family: 'pulse-outside' (outward bloom), 'pulse-inner' (contained breathe).
   * @default 'md'
   */
  size?: BorderBeamSize

  /**
   * How the beam is drawn: 'glow' (CSS gradients) or 'dither' (canvas square pixels
   * with dust and pointer magnet).
   * @default 'glow'
   */
  look?: BorderBeamLook

  /**
   * With `look="dither"`, the mood the beam adapts to ('calm', 'confused',
   * 'frustrated', or a `{ mood, reaction }` reading). Ignored by the glow look.
   */
  mood?: BorderBeamMood

  /**
   * Marks the represented task as finished. With `look="dither"` it plays the
   * completion fade (or custom `success` plugin); with `look="glow"` it fades out.
   * @default false
   */
  done?: boolean

  /**
   * Optional completion effect plugin for `done` when `look="dither"`.
   */
  success?: BorderBeamSuccess | null

  /**
   * Color variant for the beam effect
   * @default 'colorful'
   */
  colorVariant?: BorderBeamColorVariant

  /**
   * Theme mode - adapts beam/glow colors for dark or light backgrounds.
   * 'auto' detects system preference via prefers-color-scheme.
   * @default 'dark'
   */
  theme?: BorderBeamTheme

  /**
   * Disable the hue-shift animation for static colors (e.g., monochrome)
   * @default false
   */
  staticColors?: boolean

  /**
   * Rotation/travel duration in seconds
   * @default 1.96 for border, 3.1 for line, 2.3 for pulse
   */
  duration?: number

  /**
   * Whether the animation is active
   * @default true
   */
  active?: boolean

  /**
   * Custom border radius in pixels. When omitted, the component
   * auto-detects the border-radius of the first slot element.
   * Falls back to the size preset default if detection fails.
   */
  borderRadius?: number

  /**
   * Brightness multiplier for the glow effect.
   * Falls back to the type's preset default (1.3 for most types).
   */
  brightness?: number

  /**
   * Saturation multiplier for the glow effect
   * @default 1.2 for dark, varies for light
   */
  saturation?: number

  /**
   * Multiplies the blur radius of every glow layer (`glow` look).
   * @default 1
   */
  glowSize?: number

  /**
   * Hue rotation range in degrees for the hue-shift animation
   * @default 30
   */
  hueRange?: number

  /**
   * Overall strength/opacity of the effect (0-1).
   * Only affects the beam, glow, and bloom layers — not the slot content.
   * @default 1
   */
  strength?: number

  /**
   * Extra CSS appended after the generated per-instance stylesheet.
   * Any `{id}` placeholder is replaced with the instance id.
   */
  css?: string
}
