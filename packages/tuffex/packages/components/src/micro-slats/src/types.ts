export type MicroSlatsPreset = 'swell' | 'tide' | 'storm' | 'signal'

export interface MicroSlatsProps {
  /** Starting wave preset. Explicit wave props override preset values. @default 'swell' */
  preset?: MicroSlatsPreset
  /** Base hex color of the slats. @default '#a855f7' */
  color?: string
  /** Highlight hex color caught on wave crests and cursor wake. @default '#ffffff' */
  glintColor?: string
  /** Background CSS color behind the slats (pass 'transparent' to show host background). @default '#120f17' */
  backgroundColor?: string
  /** Width of one slat in CSS pixels. @default 10 */
  slatWidth?: number
  /** Full height of one slat in CSS pixels. @default 24 */
  slatHeight?: number
  /** Spacing between slats in CSS pixels. @default 3 */
  gap?: number
  /** Corner roundness from square (0) to full pill (1). @default 0.75 */
  roundness?: number
  /** Wavelength scale (larger gives longer, calmer swells). */
  scale?: number
  /** Wave speed multiplier (0 freezes the sea while pointer wake still works). */
  speed?: number
  /** Heading angle of the swell in degrees (270 rolls toward the viewer). */
  direction?: number
  /** Sharpens crests and flattens troughs (0..1). */
  chop?: number
  /** How much each slat stretches/shrinks with wave height (0..1). */
  stretch?: number
  /** Strength of crest specular glints (0..1.2). */
  glint?: number
  /** Contrast spread between dark troughs and bright crests (0.4..2.5). */
  contrast?: number
  /** Horizon perspective depth amount (0 = flat wall, 1 = deep tilted sea). */
  perspective?: number
  /** Distance fog dimming upper rows into the background (0..1). */
  fog?: number
  /** Enable interactive pointer wake & glow trail. @default true */
  interactive?: boolean
  /** Pointer wake intensity (0..2). @default 1 */
  cursorStrength?: number
  /** Pointer wake radius in CSS pixels. @default 54 */
  cursorSize?: number
  /** Trail decay duration in seconds. @default 1.4 */
  trail?: number
  /** Pause the animation loop. @default false */
  paused?: boolean
}
