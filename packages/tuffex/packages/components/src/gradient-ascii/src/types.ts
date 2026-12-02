export type GradientAsciiShape = 'horizon' | 'pinch' | 'rise' | 'eclipse'

export type GradientAsciiPreset = 'atmosphere' | 'aurora' | 'ember' | 'violet' | 'mono'

export type GradientAsciiClickEffect = 'wave' | 'burst' | 'none'

export type GradientAsciiTheme = 'dark' | 'light' | 'auto'

export interface GradientAsciiProps {
  /** Named color palette preset. Custom `colors` overrides the preset palette. @default 'atmosphere' */
  preset?: GradientAsciiPreset
  /** Two to eight hex colors from shadow edge to brightest highlight. */
  colors?: string[]
  /** Geometric light field silhouette. @default 'horizon' */
  shape?: GradientAsciiShape
  /** Characters ordered from dimmest to brightest. @default ' .:-=+xX0S8#@' */
  characters?: string
  /** Height of each character cell in CSS pixels. @default 16 */
  cellSize?: number
  /** Fraction of lit cells displaying a glyph (0..1). @default 0.82 */
  density?: number
  /** Opacity of the ASCII glyphs (0..1). @default 0.88 */
  glyphOpacity?: number
  /** Opacity of the underlying gradient wash (0..1). @default 0.85 */
  gradientOpacity?: number
  /** Soft halo strength behind bright glyphs (0..1.5). @default 0.28 */
  glow?: number
  /** Probability/rate of glyph neighbor shimmer (0..1). @default 0.22 */
  flicker?: number
  /** Edge softness of the light field (0..1). @default 0.52 */
  softness?: number
  /** Scale multiplier of the field shape (0.4..2.5). @default 1 */
  scale?: number
  /** Organic drift amplitude (0..2). @default 0.55 */
  flow?: number
  /** Drift speed multiplier (0 freezes motion). @default 1 */
  speed?: number
  /** Subtle tactile film grain strength (0..0.4). @default 0.08 */
  grain?: number
  /** Normalized radius (0..0.5) around the pointer where glyphs scramble. @default 0.14 */
  scrambleRadius?: number
  /** Reaction dispatched on pointer click. @default 'wave' */
  clickEffect?: GradientAsciiClickEffect
  /** Enable pointer hover scrambling and click waves. @default true */
  interactive?: boolean
  /** Theme rendering mode. @default 'dark' */
  theme?: GradientAsciiTheme
  /** Pause the animation loop. @default false */
  paused?: boolean
}
