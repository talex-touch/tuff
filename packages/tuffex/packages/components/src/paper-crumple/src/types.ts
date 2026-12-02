export type PaperCrumpleReleaseMode = 'restore' | 'creased' | 'crumpled'

export type PaperCrumpleImageFit = 'contain' | 'cover'

export interface PaperCrumpleProps {
  /** Optional image URL drawn onto the front face of the paper sheet. */
  src?: string
  /** Accessible alt / aria-label describing the paper sheet. @default 'Interactive crumple paper sheet' */
  alt?: string
  /** What happens when the pointer or key is released. @default 'restore' */
  releaseMode?: PaperCrumpleReleaseMode
  /** Target crumple intensity while held (0..1). @default 0.85 */
  crumpleAmount?: number
  /** Duration in seconds to crumple while holding. @default 0.55 */
  holdDuration?: number
  /** Duration in seconds to relax on release. @default 0.42 */
  releaseDuration?: number
  /** Residual crease level kept after release when `releaseMode="creased"` (0..0.6). @default 0.22 */
  creaseStrength?: number
  /** Crease mesh density controlling facet count (3..12). @default 6 */
  foldDensity?: number
  /** Sharpness of faceted ridge creases (0..1). @default 0.62 */
  foldSharpness?: number
  /** Depth displacement amplitude of wrinkles (0..1.2). @default 0.65 */
  wrinkleDepth?: number
  /** Subtle surface paper fiber grain (0..0.3). @default 0.08 */
  paperGrain?: number
  /** Matte surface roughness (0.3..1). @default 0.9 */
  roughness?: number
  /** Hex color of the paper underside / back face. @default '#f4f0e8' */
  paperBack?: string
  /** Directional light intensity for facet shading (0.4..2.6). @default 1.75 */
  lightStrength?: number
  /** Directional light azimuth angle in degrees. @default -35 */
  lightAngle?: number
  /** Render ground drop shadow beneath the sheet. @default true */
  shadows?: boolean
  /** Opacity of the ground drop shadow (0..0.5). @default 0.18 */
  shadowOpacity?: number
  /** Allow dragging the sheet while holding. @default true */
  draggable?: boolean
  /** Maximum tilt angle in degrees during drag. @default 10 */
  dragTilt?: number
  /** Maximum drag offset radius in CSS pixels. @default 140 */
  dropRadius?: number
  /** Return sheet to center on release. @default true */
  returnToCenter?: boolean
  /** How `src` image fits on the sheet. @default 'contain' */
  imageFit?: PaperCrumpleImageFit
  /** Sheet width in CSS pixels. @default 320 */
  width?: number
  /** Sheet height in CSS pixels. @default 260 */
  height?: number
  /** Resting rotation in degrees. @default 0 */
  rotation?: number
  /** Deterministic seed for crease facet topology. @default 7 */
  foldSeed?: number
  /** Disable pointer and keyboard interaction. @default false */
  disabled?: boolean
}
