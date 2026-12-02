import type { SliderThumbVariant } from '../../slider/src/types'

export interface SegmentedSliderSegment {
  value: number | string
  label?: string
}

export interface SegmentedSliderProps {
  modelValue?: number | string | null
  segments?: SegmentedSliderSegment[]
  disabled?: boolean
  showLabels?: boolean
  vertical?: boolean
  /**
   * 4-tier thumb surface material aligned with `TxBaseSurface` & `TxSlider`:
   * - `'solid'`: opaque white thumb capsule only (zero blur/glass/lens layer).
   * - `'blur'`: opaque white capsule at rest/hover; crossfades on press/drag/flight into a swollen frosted blur bead (no SVG filter).
   * - `'glass'`: opaque white capsule at rest/hover; crossfades on press/drag/flight into a lightweight crystal CSS glass bead (no SVG filter).
   * - `'refraction'` (default): opaque white capsule at rest/hover; crossfades on press/drag/flight into a `<TxGlassSurface engine="lens">` optical SVG displacement lens.
   */
  thumbVariant?: SliderThumbVariant
}

export interface SegmentedSliderEmits {
  'update:modelValue': [value: number | string]
  'change': [value: number | string]
}
