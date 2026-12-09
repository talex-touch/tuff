/** Built-in animated fields: a drifting cloud, a turning globe, a swaying flowering branch. */
export type DataMosaicSource = 'fluid' | 'globe' | 'bloom'
/** Built-in colour ramps. */
export type DataMosaicRampName = 'aurora' | 'iris' | 'violet' | 'amber'
/** A ramp name, `source` to keep each tile's own image colour, or two or more CSS colours from low to high. */
export type DataMosaicPalette = DataMosaicRampName | 'source' | string[]
export type DataMosaicStage = 'adaptive' | 'obsidian'
/** Value labels upright, turned a quarter clockwise, or hidden. */
export type DataMosaicDigits = 'horizontal' | 'vertical' | 'none'
/** `grid` keeps one tile size; `adaptive` merges flat 2×2 runs and splits steep cells into quarters. */
export type DataMosaicLayout = 'grid' | 'adaptive'
/** What the mosaic is sampling: a built-in source, an image or live media, or a `field` function. */
export type DataMosaicSampling = DataMosaicSource | 'image' | 'field'

/**
 * A custom field. `x` and `y` run from 0 to 1 across the stage and `t` is field time in seconds.
 * Return a value from 0 to 1; a negative number or NaN leaves the cell empty.
 */
export type DataMosaicField = (x: number, y: number, t: number) => number

export interface DataMosaicLabels {
  /** Fallback accessible description of the canvas. */
  stage: string
  /** Accessible name of the comparison divider. */
  split: string
}

export const DATA_MOSAIC_DEFAULT_LABELS: Readonly<DataMosaicLabels> = Object.freeze({
  stage: 'Animated data mosaic',
  split: 'Comparison divider',
})

export interface DataMosaicProps {
  /** Built-in field to sample when no `media`, `src` or `field` is given. */
  source?: DataMosaicSource
  /** Image URL sampled once it loads. Cross-origin images need CORS headers. */
  src?: string
  /** A live canvas, video or image, sampled again every frame. Takes priority over `src`. */
  media?: CanvasImageSource | null
  /** Custom field sampled at every tile. Takes priority over `source`. */
  field?: DataMosaicField
  /** Colour ramp; defaults to the source's own (`aurora`, `violet`, `iris`, or `source` for images). */
  palette?: DataMosaicPalette
  /** `adaptive` follows the host's light or dark theme; `obsidian` keeps a near-black stage. */
  stage?: DataMosaicStage
  /** Distance between tile centres in CSS px (8–96). */
  cell?: number
  /** Gap between tiles in CSS px (up to a third of `cell`). */
  gap?: number
  /** Tile corner radius in CSS px. */
  tileRadius?: number
  /** Value labels: upright, turned a quarter clockwise, or hidden. Shown on tiles 14 px and larger. */
  digits?: DataMosaicDigits
  /** Tile layout: one size, or merged flat areas and split steep edges. */
  layout?: DataMosaicLayout
  /** How far low-value tiles shrink toward a dot (0–1). */
  shrink?: number
  /** Values below this leave the cell empty (0–1). */
  threshold?: number
  /**
   * Marker tiles pinned to points a built-in source tracks (up to 8): the first takes the accent
   * colour and shows its own value, the rest take the ink colour and show 100.
   */
  accents?: number
  /**
   * Comparison divider position (0–1). Left of it shows the source unquantised; unset hides the
   * divider. Use `v-model:split` to follow drags.
   */
  split?: number
  /** Grow the tiles in from the centre the first time the mosaic is on screen. */
  intro?: boolean
  /** Seconds per grow, hold and shrink cycle; 0 holds the mosaic once grown. */
  cycle?: number
  /** Field motion speed multiplier (0–4). */
  speed?: number
  /** Animate the field (still respects prefers-reduced-motion). */
  animated?: boolean
  /** Hold the current frame. */
  paused?: boolean
  /** Redraws per second, at most (8–60). */
  fps?: number
  /** Optional CSS aspect-ratio for the stage. */
  aspectRatio?: string | number
  /** Stage corner radius in CSS px or a CSS length. */
  radius?: number | string
  /** Accessible label override for the canvas. */
  ariaLabel?: string
  /** Custom accessible labels. */
  labels?: Partial<DataMosaicLabels>
}

export interface DataMosaicEmits {
  /** The divider moved, by drag or keyboard (0–1). */
  'update:split': [value: number]
}

export interface DataMosaicHandle {
  /** Restart the clock, so the intro plays again. */
  replay: () => void
  /** Measure the stage again, re-read the image and redraw. */
  rebuild: () => void
  /** Tiles drawn in the latest frame. */
  readonly count: number
}
