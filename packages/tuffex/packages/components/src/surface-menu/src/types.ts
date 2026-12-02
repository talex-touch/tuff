import type { BadgeVariant } from '../../badge/src/types'
import type { BaseAnchorAnimationOptions, BaseAnchorClassValue, BaseAnchorPanelCardProps } from '../../base-anchor/src/types'
import type { BaseSurfaceMode } from '../../base-surface/src/types'
import type { FlowLightVariant } from '../../flow-light/src/types'
import type { TxIconSource } from '../../icon/src/types'
import type { PopoverPlacement } from '../../popover/src/types'
import type {
  SurfaceIconBadgePlacement,
  SurfaceIconLabelPlacement,
  SurfaceIconSize,
  SurfaceIconSurface,
  SurfaceIconTone,
  SurfaceIconTouchOptions,
} from '../../surface-icon/src/types'

export type SurfaceMenuAlign = 'start' | 'end' | 'center'

export type SurfaceMenuPanelBackground = 'refraction' | 'glass' | 'blur' | 'pure'

export interface SurfaceMenuItem {
  /** Optional stable identifier used as list key. */
  id?: string
  /** Visible action label rendered inside the menu row. */
  label: string
  /** Optional leading icon class name, built-in `TxIcon` name, or structured `TxIconSource`. */
  icon?: TxIconSource | string
  /** Optional trailing keyboard shortcut hint (e.g. `⌘D`). */
  shortcut?: string
  /** Highlights the action with semantic danger ink and soft red hover wash. @default false */
  destructive?: boolean
  /** Prevents pointer/keyboard activation and skips the row during roving focus. @default false */
  disabled?: boolean
  /** Optional nested submenu entries; renders a trailing chevron and opens a linked child liquid-glass menu. */
  children?: SurfaceMenuEntry[]
  /** Optional callback invoked when the item is selected. */
  onSelect?: () => void
}

export type SurfaceMenuEntry = SurfaceMenuItem | 'separator'

export interface SurfaceMenuProps {
  /** Controlled open state (`v-model`); omit for uncontrolled toggle behavior. */
  modelValue?: boolean
  /** Data-driven menu entries; pass `'separator'` for a hairline horizontal divider. */
  items?: SurfaceMenuEntry[]
  /** Disables opening the menu and dims the trigger. @default false */
  disabled?: boolean
  /** Automatically closes the menu after selecting an item. @default true */
  closeOnSelect?: boolean
  /** Trigger interaction mode. @default 'click' */
  trigger?: 'click' | 'hover' | 'manual'
  /** Focus target when opening the menu. @default 'first-item' */
  initialFocus?: 'first-item' | 'none'

  /** Structured icon source for the default `TxSurfaceIcon` trigger. */
  icon?: TxIconSource | null
  /** Icon class or built-in `TxIcon` name for the trigger (defaults to inline 3-dot ellipsis SVG). */
  name?: string
  /** Explicit trigger icon glyph size in px. */
  iconSize?: number
  /** Preserves original SVG colors on the trigger icon. @default false */
  colorful?: boolean
  /** Trigger surface material forwarded to `TxSurfaceIcon`. @default 'glass' */
  surface?: SurfaceIconSurface
  /** `TxBaseSurface` mode when `surface="base"`. @default 'refraction' */
  surfaceMode?: BaseSurfaceMode
  /** Enables built-in `TxTouchSurface` liquid physics on the trigger. @default true */
  touch?: boolean
  /** Optional spring/physics overrides forwarded to the trigger's built-in `TxTouchSurface`. */
  touchProps?: SurfaceIconTouchOptions
  /** Optional `TxFlowLight` variant forwarded to the trigger surface. @default false */
  flowLight?: FlowLightVariant | false
  /** Extra props forwarded to the trigger's underlying surface component. */
  surfaceProps?: Record<string, unknown>
  /** Trigger tile size (`sm`: 36px, `md`: 48px, `lg`: 60px, or custom numeric px). @default 'sm' */
  size?: SurfaceIconSize
  /** Trigger corner radius; numeric values convert to `px`. */
  radius?: number | string
  /** Semantic color tone for the trigger surface and glow halo. @default 'neutral' */
  tone?: SurfaceIconTone
  /** Corner badge value forwarded to `TxSurfaceIcon`. */
  badge?: boolean | number | string
  /** Forces dot indicator mode for the trigger corner badge. @default false */
  badgeDot?: boolean
  /** Semantic variant forwarded to the trigger `TxBadge`. @default 'default' */
  badgeVariant?: BadgeVariant
  /** Custom background/dot color forwarded to the trigger `TxBadge`. */
  badgeColor?: string
  /** Corner of the trigger surface box where the badge anchors. @default 'top-right' */
  badgePlacement?: SurfaceIconBadgePlacement
  /** Fine offset `[x, y]` or uniform px nudge for the trigger badge. @default 0 */
  badgeOffset?: number | [number, number]
  /** Optional visible label on the `TxSurfaceIcon` trigger. */
  label?: string
  /** Label placement relative to the trigger surface box. @default 'bottom' */
  labelPlacement?: SurfaceIconLabelPlacement
  /** Enables pointer-tracking radial glow and click pulse on the trigger. @default true */
  glow?: boolean
  /** Custom glow halo color overriding `tone` on the trigger. */
  glowColor?: string
  /** Accessible name for the default icon-only trigger button. */
  ariaLabel?: string
  /** Optional accessible label applied to the `role="menu"` panel. */
  menuAriaLabel?: string

  /** Horizontal alignment relative to the trigger (`end` aligns right edges, `start` aligns left edges). @default 'end' */
  align?: SurfaceMenuAlign
  /** Explicit placement overriding `align` (e.g. `'top-end'`, `'bottom-start'`). */
  placement?: PopoverPlacement
  /** Optional vertical offset shifting the settled panel from the trigger edge in px (`0` morphs directly over the trigger). @default 0 */
  offset?: number
  /** Fixed panel width in px (`0` sizes to content bounded by `minWidth` / `maxWidth`). @default 0 */
  width?: number
  /** Minimum menu panel width in px. @default 196 */
  minWidth?: number
  /** Maximum menu panel width in px. @default 320 */
  maxWidth?: number
  /** Maximum menu panel height in px before scrolling. @default 360 */
  maxHeight?: number
  /** Optional animation override (pass `{ type: 'none' }` to disable spring morphing). */
  animation?: BaseAnchorAnimationOptions
  /** Panel surface material. @default 'refraction' */
  panelBackground?: SurfaceMenuPanelBackground
  /** Panel border style. @default 'solid' */
  panelVariant?: 'solid' | 'dashed' | 'plain'
  /** Panel elevation shadow. @default 'soft' */
  panelShadow?: 'none' | 'soft' | 'medium'
  /** Panel outer corner radius in px (inner items stay concentric). @default 20 */
  panelRadius?: number
  /** Panel inner padding in px (`panelRadius - panelPadding` drives concentric item corners). @default 6 */
  panelPadding?: number
  /** Extra card props forwarded to the settled panel surface. */
  panelCard?: BaseAnchorPanelCardProps
  /** Extra class(es) forwarded to the trigger anchor wrapper. */
  referenceClass?: BaseAnchorClassValue
  /** Closes the menu when clicking outside the trigger and panel. @default true */
  closeOnClickOutside?: boolean
  /** Closes the menu and restores focus to the trigger when pressing Escape. @default true */
  closeOnEsc?: boolean
}

export interface SurfaceMenuEmits {
  'update:modelValue': [value: boolean]
  'open': []
  'close': []
  'select': [item: SurfaceMenuItem]
}
