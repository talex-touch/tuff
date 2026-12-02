import type { BadgeVariant } from '../../badge/src/types'
import type { BaseSurfaceMode } from '../../base-surface/src/types'
import type { FlowLightVariant } from '../../flow-light/src/types'
import type { TxIconSource } from '../../icon/src/types'
import type { TouchSurfaceProps } from '../../touch-surface/src/types'

export type SurfaceIconPresetSize = 'sm' | 'md' | 'lg'
export type SurfaceIconSize = SurfaceIconPresetSize | number

export type SurfaceIconSurface = 'none' | 'solid' | 'tinted' | 'blur' | 'glass' | 'refraction' | 'base'

export type SurfaceIconTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info'

export type SurfaceIconTouchOptions = Omit<TouchSurfaceProps, 'surface' | 'disabled'>

export type SurfaceIconLabelPlacement
  = | 'bottom'
    | 'top'
    | 'start'
    | 'end'
    | 'inside-end'
    | 'inside-start'
    | 'inside-bottom'

export type SurfaceIconBadgePlacement
  = | 'top-right'
    | 'bottom-right'
    | 'top-left'
    | 'bottom-left'

export interface SurfaceIconProps {
  /** Structured icon source passed through to `TxIcon`. */
  icon?: TxIconSource | null
  /** Icon class name (e.g. `i-carbon-settings`) or built-in `TxIcon` name. */
  name?: string
  /** Accessible description for the icon (and fallback accessible label when no visible label is set). */
  alt?: string
  /** Explicit icon glyph size in px; derived from the tile size when omitted. */
  iconSize?: number
  /** Preserve original SVG colors when rendering addressable SVG icons. @default false */
  colorful?: boolean
  /** Fallback image URL passed through to `TxIcon` when no icon resolves. */
  empty?: string
  /** Tile dimension preset (`sm`: 36px, `md`: 48px, `lg`: 60px) or custom numeric px size. @default 'md' */
  size?: SurfaceIconSize
  /** Continuous G2 squircle corner radius; defaults to 25% of size (`9/12/15px`). Numeric values convert to `px`; `50%`/`999px` stay round. */
  radius?: number | string
  /** Semantic color tone for tinted surfaces and subtle specular tinting. @default 'neutral' */
  tone?: SurfaceIconTone
  /** Switchable surface material backing the icon tile (always rides inside built-in `TxTouchSurface`). @default 'solid' */
  surface?: SurfaceIconSurface
  /** `TxBaseSurface` mode when `surface="base"`. @default 'refraction' */
  surfaceMode?: BaseSurfaceMode
  /** Optional `TxFlowLight` variant forwarded to `TxBaseSurface` (`surface="base"` or `surface="blur"`). @default false */
  flowLight?: FlowLightVariant | false
  /** Extra props forwarded to the underlying `TxBaseSurface` or `TxGlassSurface`. */
  surfaceProps?: Record<string, unknown>
  /** Enables built-in `TxTouchSurface` liquid physics (hover lift, magnetic lean, velocity stretch, press swell). @default true */
  touch?: boolean
  /** Optional spring/physics overrides forwarded to the built-in `TxTouchSurface`. */
  touchProps?: SurfaceIconTouchOptions
  /** Corner status badge: `true` renders a dot, positive numbers render a morphing counter, non-empty strings render a pill. */
  badge?: boolean | number | string
  /** Forces dot indicator mode for the corner badge. @default false */
  badgeDot?: boolean
  /** Semantic variant forwarded to `TxBadge`. @default 'default' */
  badgeVariant?: BadgeVariant
  /** Custom background/dot color forwarded to `TxBadge`. */
  badgeColor?: string
  /** Corner of the icon surface box where the badge anchors. @default 'top-right' */
  badgePlacement?: SurfaceIconBadgePlacement
  /** Fine offset `[x, y]` (or uniform px number) nudging the corner badge. @default 0 */
  badgeOffset?: number | [number, number]
  /** Optional text label rendered outside or inside the surface depending on `labelPlacement`. */
  label?: string
  /** Where the label sits relative to the icon surface box. @default 'bottom' */
  labelPlacement?: SurfaceIconLabelPlacement
  /** Enables interactive `<button>` semantics, built-in `TxTouchSurface` physics, and specular hover light. @default true */
  interactive?: boolean
  /** Disables interaction and dims the tile. @default false */
  disabled?: boolean
  /** Overrides the root HTML element tag (`'button'` when interactive, `'div'` otherwise). */
  tag?: string
  /** Enables pointer-tracking specular grazing wash and directional bevel catch-light. @default true */
  glow?: boolean
  /** Custom specular light color overriding the active `tone`. */
  glowColor?: string
  /** Explicit accessible label when no visible label is rendered. */
  ariaLabel?: string
}

export interface SurfaceIconEmits {
  click: [event: MouseEvent]
}
