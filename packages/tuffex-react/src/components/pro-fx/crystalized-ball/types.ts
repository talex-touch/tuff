export type CrystalizedBallPreset
  = | 'plasma'
    | 'aurora'
    | 'nebula'
    | 'ember'
    | 'frost'
    | 'solar'
    | 'eclipse'
    | 'abyss'

export type CrystalizedBallMotion = 'rise' | 'fall' | 'drift' | 'orbit'

export type CrystalizedBallParticleShape = 'square' | 'circle' | 'spark'

export type CrystalizedBallTheme = 'dark' | 'light' | 'auto'

export interface CrystalizedBallProps {
  /** Starting visual preset (color + rim/dust tuning). Explicit props override preset defaults. @default 'plasma' */
  preset?: CrystalizedBallPreset
  /** Primary hex color override from which rim glow, flares, sparks, and dust tones derive. */
  color?: string
  /** Surface theme rendering mode. @default 'dark' */
  theme?: CrystalizedBallTheme
  /** Diameter of the orb as a fraction of the container's smaller edge (0.25..0.95). @default 0.72 */
  size?: number
  /** Number of electric plasma strands braided along the rim (1..8). */
  strands?: number
  /** Jitter/crackle amplitude of the electric rim strands (0..1.5). */
  crackle?: number
  /** Outward travelling flare intensity along the rim (0..1.5). */
  flares?: number
  /** Outer halo strength (0..1.5). */
  glow?: number
  /** Soft internal atmospheric haze (0..1.2). */
  haze?: number
  /** Frequency of inner rim discharge arcs (0..1). */
  sparks?: number
  /** Dust particle density count (200..15000; internally capped cleanly for 60fps). */
  particleCount?: number
  /** Vertical dust fill fraction (0.1..1; lower values pool dust at the bottom hemisphere). */
  fill?: number
  /** Dust particle motion trajectory. */
  motion?: CrystalizedBallMotion
  /** Visual shape of dust particles. */
  particleShape?: CrystalizedBallParticleShape
  /** 3D depth parallax spread (0..1). */
  depth?: number
  /** Twinkle modulation strength (0..1). */
  twinkle?: number
  /** Rim electric animation speed multiplier. @default 1 */
  speed?: number
  /** Dust motion speed multiplier. @default 1 */
  dustSpeed?: number
  /** Lateral harmonic sway amplitude (0..1.5). */
  sway?: number
  /** Enable pointer hover swirl inside the orb. @default true */
  interactive?: boolean
  /** Pointer swirl force strength (0..1.5). @default 0.75 */
  hoverStrength?: number
  /** Pause the animation loop. @default false */
  paused?: boolean
}
