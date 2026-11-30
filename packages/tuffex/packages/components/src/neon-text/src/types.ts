/** What a lit sign does between switches. */
export type NeonTextFlicker = 'none' | 'hum' | 'faulty'

/** How the tubes switch on; switching off follows suit. */
export type NeonTextIgnition = 'stutter' | 'fade' | 'instant'

/** Which wall the sign is lit for. */
export type NeonTextTheme = 'auto' | 'light' | 'dark'

export interface NeonTextProps {
  /** The text drawn as neon tubes. */
  text: string
  /** Tube colour, any CSS colour. Defaults to `--tx-color-primary`. */
  color?: string
  /**
   * Whether the sign is switched on.
   * @default true
   */
  powered?: boolean
  /**
   * How the tubes come on: each strikes after a stutter, all fade in, or all at once. Every
   * style but `instant` leaves a short afterglow when switched off.
   * @default 'stutter'
   */
  ignition?: NeonTextIgnition
  /**
   * What a lit sign does: hold steady, hum, or hum with tubes that drop out now and then.
   * @default 'hum'
   */
  flicker?: NeonTextFlicker
  /** Indices of the tubes that drop out under `flicker="faulty"`; one seeded pick when omitted. */
  faultyGlyphs?: number[]
  /**
   * Resting halo strength, 0–1. The pointer lifts it to full.
   * @default 0.45
   */
  glow?: number
  /**
   * Brighten the tubes near a mouse or pen pointer.
   * @default true
   */
  interactive?: boolean
  /**
   * How far the pointer reaches, in em.
   * @default 2.5
   */
  reach?: number
  /**
   * Spill light on the wall behind the text.
   * @default true
   */
  backlight?: boolean
  /**
   * Which wall the sign is lit for: `dark` draws white-hot cores, `light` keeps them coloured,
   * `auto` follows the page theme.
   * @default 'auto'
   */
  theme?: NeonTextTheme
  /** Seed for the stutter pattern; the same seed strikes the same way. Defaults to a hash of `text`. */
  seed?: number
  /**
   * Root element tag.
   * @default 'span'
   */
  tag?: string
  /** Accessible text; defaults to `text`. */
  ariaLabel?: string
}

export interface NeonTextEmits {
  /** Every tube has struck after the sign was switched on. */
  ignited: []
  /** The last afterglow has faded after the sign was switched off. */
  extinguished: []
}

export interface NeonTextExpose {
  /** Strikes the tubes again from dark; does nothing while `powered` is false. */
  replay: () => void
}
