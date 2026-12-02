/**
 * Continuous liquid-droplet morph kinematics for `TxSurfaceMenu` and its nested submenus.
 *
 * Driven by a single spring scalar `progress` in `[0, 1]` (via `stepSpring`):
 *   - `0.00 → 0.08`: seamless handoff from the trigger tile to the morphing glass body
 *   - `0.00 → 0.40`: anticipation squeeze ("收缩") — contracts inward into a tilted teardrop bead
 *   - `0.27 → 1.00`: liquid bloom ("展开") — expands smoothly into the full menu panel with
 *     a continuous Hermite corner-radius transition (`0.38 → 0.92`, zero late-frame corner snap)
 *   - `1.00 → 0.00`: responsive spring retract (`280 / 24.5`) — content clears early and the
 *     glass panel compresses smoothly back into the droplet and snaps into the trigger button
 */

export type SurfaceMenuMorphAlign = 'start' | 'end' | 'center'
export type SurfaceMenuMorphSide = 'bottom' | 'top'
export type SurfaceSubmenuMorphSide = 'right' | 'left'

export interface SurfaceMenuMorphSpringConfig {
  stiffness: number
  damping: number
  mass?: number
}

/** Crisp iOS-calibrated spring for opening (`0 → 1`): distinct squeeze + fluid bloom without tail stall. */
export const SURFACE_MENU_OPEN_SPRING: SurfaceMenuMorphSpringConfig = {
  stiffness: 560,
  damping: 42,
}

/** Responsive retract spring for closing (`1 → 0`): starts immediately on frame 1 and snaps cleanly at zero-crossing. */
export const SURFACE_MENU_CLOSE_SPRING: SurfaceMenuMorphSpringConfig = {
  stiffness: 280,
  damping: 24.5,
}

/** Crisp spring for Level-2 nested submenu bloom and retract. */
export const SURFACE_SUBMENU_OPEN_SPRING: SurfaceMenuMorphSpringConfig = {
  stiffness: 620,
  damping: 44,
}

export const SURFACE_SUBMENU_CLOSE_SPRING: SurfaceMenuMorphSpringConfig = {
  stiffness: 340,
  damping: 28,
}

export interface SurfaceMenuMorphInput {
  /** Current spring position (nominally `0` closed → `1` settled open). */
  progress: number
  /** True while retracting back into the trigger button. */
  closing: boolean
  /** Trigger visual tile width in px. */
  triggerWidth: number
  /** Trigger visual tile height in px. */
  triggerHeight: number
  /** Trigger resting corner radius in px. */
  triggerRadius: number
  /** Full menu panel width in px. */
  panelWidth: number
  /** Full menu panel height in px. */
  panelHeight: number
  /** Final settled menu corner radius in px. */
  panelRadius: number
  /** Trigger left edge in the menu card's local coordinate space. */
  anchorLocalX: number
  /** Trigger top edge in the menu card's local coordinate space. */
  anchorLocalY: number
  /** Horizontal alignment relative to the trigger. */
  align: SurfaceMenuMorphAlign
  /** Vertical expansion direction. */
  side: SurfaceMenuMorphSide
}

export interface SurfaceMenuMorphFrame {
  /** Clamped progress in `[0, 1]`. */
  progress: number
  /** True when fully settled open (inline morph overrides can be cleared). */
  settled: boolean
  /** True when fully collapsed back into the trigger. */
  collapsed: boolean
  /** True while actively between collapsed and settled. */
  morphing: boolean
  /** Landing blend in `[0, 1]` (`0` during droplet flight, `1` once settled into final corners). */
  landed: number

  /** Live droplet geometry in card-local pixels. */
  x: number
  y: number
  width: number
  height: number
  tiltDeg: number

  /** Opacity applied to the real trigger element (`1` at rest, `0` once handed off). */
  triggerOpacity: number
  /** Opacity applied to the morphing glass surface (`0 → 1` during handoff). */
  surfaceOpacity: number
  /** CSS `transform` for the morphing glass surface layer. */
  surfaceTransform: string
  /** CSS `border-radius` (elliptical teardrop while morphing, final radius on settle). */
  surfaceBorderRadius: string

  /** Opacity of the cloned trigger glyph riding inside the morphing droplet. */
  glyphOpacity: number
  /** CSS `transform` placing the glyph centered inside the droplet. */
  glyphTransform: string
  /** CSS `filter` blur applied to the fading trigger glyph. */
  glyphFilter: string

  /** Opacity of the menu items container. */
  contentOpacity: number
  /** CSS `transform` aligning the menu items inside the morphing droplet. */
  contentTransform: string
  /** CSS `filter` soft defocus while the panel blooms. */
  contentFilter: string
  /** CSS `clip-path` cropping menu items to the live droplet silhouette. */
  contentClipPath: string
}

export interface SurfaceSubmenuMorphInput {
  /** Current spring progress in `[0, 1]`. */
  progress: number
  /** True while retracting back into the parent row. */
  closing: boolean
  /** Submenu natural width in px. */
  panelWidth: number
  /** Submenu natural height in px. */
  panelHeight: number
  /** Settled submenu corner radius in px. */
  panelRadius: number
  /** Expansion side relative to the parent item (`right` or `left`). */
  side: SurfaceSubmenuMorphSide
  /** Vertical origin anchor ratio inside the submenu (`0..1`, aligned to the triggering row). */
  originYRatio: number
}

export interface SurfaceSubmenuMorphFrame {
  progress: number
  settled: boolean
  collapsed: boolean
  morphing: boolean
  landed: number
  width: number
  height: number
  surfaceOpacity: number
  surfaceTransform: string
  surfaceBorderRadius: string
  contentOpacity: number
  contentTransform: string
  contentFilter: string
  contentClipPath: string
}

// Normalized lookup curves sampled over l ∈ [0, 1].
// Vertical drop excursion peaking gracefully mid-bloom and returning to 0 before settle.
const DROP_CURVE = [0, 0.02, 0.07, 0.14, 0.23, 0.34, 0.45, 0.56, 0.67, 0.77, 0.86, 0.93, 0.98, 1, 0.96, 0.86, 0.68, 0.44, 0.2, 0.05, 0]
// Subtle horizontal inward pull during the anticipation squeeze.
const PULL_CURVE = [0, 0.07, 0.24, 0.46, 0.69, 0.88, 1, 0.98, 0.89, 0.8, 0.72, 0.64, 0.57, 0.52, 0.42, 0.31, 0.21, 0.1, 0, 0, 0]
// Organic teardrop tilt (in degrees) peaking around l ≈ 0.25 and returning to 0 by l ≈ 0.65.
const TILT_CURVE = [0, 0.4, 0.8, 4.5, 9.5, 11.1, 10.1, 8.4, 6.8, 4.9, 2.9, 1.9, 1.1, 0.2, 0, 0, 0, 0, 0, 0, 0]
const TILT_PEAK = 11.1

function clamp01(value: number): number {
  if (value <= 0)
    return 0
  if (value >= 1)
    return 1
  return value
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function sampleCurve(table: readonly number[], t: number): number {
  const scaled = clamp01(t) * (table.length - 1)
  const index = Math.min(table.length - 2, Math.floor(scaled))
  const frac = scaled - index
  return table[index]! + (table[index + 1]! - table[index]!) * frac
}

function fmt(value: number): string {
  return Number(value.toFixed(2)).toString()
}

export function computeSurfaceMenuMorphFrame(input: SurfaceMenuMorphInput): SurfaceMenuMorphFrame {
  const l = clamp01(input.progress)
  const settled = l >= 0.998 && !input.closing
  const collapsed = l <= 0.001
  const morphing = !settled && !collapsed

  const tw = Math.max(1, input.triggerWidth)
  const th = Math.max(1, input.triggerHeight)
  const pw = Math.max(tw, input.panelWidth)
  const ph = Math.max(th, input.panelHeight)
  const finalR = Math.max(0, Math.min(input.panelRadius, pw / 2, ph / 2))
  const startR = Math.max(0, Math.min(input.triggerRadius, tw / 2, th / 2))

  // Phase 1: anticipation squeeze bell peaking at l = 0.20 (zero past l = 0.40).
  const squeeze = l < 0.4 ? Math.sin((Math.PI * l) / 0.4) ** 2 : 0
  // Phase 2: liquid bloom curve starting at l = 0.26.
  const grow = clamp01((l - 0.26) / 0.74) ** 1.38

  const width = tw * (1 - 0.32 * squeeze) + (pw - tw) * grow
  const maxDrop = Math.min(1.6 * th, 0.24 * Math.max(0, ph - th))
  const dropH = maxDrop * sampleCurve(DROP_CURVE, l)
  const elongation = Math.min(
    width * (1 + 0.42 * clamp01(l / 0.18) * clamp01((0.86 - l) / 0.4)),
    Math.max(1, ph - dropH),
  )
  const height = Math.max(th * (1 - 0.2 * squeeze) + (ph - th) * grow, elongation)

  const isTop = input.side === 'top'
  const pullPx = 0.38 * tw * sampleCurve(PULL_CURVE, l)

  let x: number
  if (input.align === 'end') {
    const baseRight = (input.anchorLocalX + tw) + (pw - (input.anchorLocalX + tw)) * grow
    x = baseRight - width - pullPx
  }
  else if (input.align === 'start') {
    const baseLeft = input.anchorLocalX * (1 - grow)
    x = baseLeft + pullPx
  }
  else {
    const startCenter = input.anchorLocalX + tw / 2
    const center = startCenter + (pw / 2 - startCenter) * grow
    x = center - width / 2
  }

  let y: number
  if (isTop) {
    const baseBottom = (input.anchorLocalY + th) + (ph - (input.anchorLocalY + th)) * grow
    y = baseBottom - dropH - height
  }
  else {
    const baseTop = input.anchorLocalY * (1 - grow)
    y = baseTop + dropH
  }

  const tiltSample = sampleCurve(TILT_CURVE, l)
  const tiltSign = input.align === 'center'
    ? 0
    : (input.align === 'end' ? 1 : -1) * (isTop ? -1 : 1)
  const tiltDeg = tiltSign * tiltSample

  // Continuous Hermite corner radius: trigger radius -> droplet pill -> final panel radius
  // across l ∈ [0.38, 0.92] so corners NEVER pop or snap at the end of expansion or start of retract.
  const pillR = Math.min(width, height) / 2
  const dropletEntry = smoothstep(0, 0.16, l)
  const cornerLanded = smoothstep(0.38, 0.92, l)
  const landed = smoothstep(0.68, 0.96, l)
  const midR = startR + (pillR - startR) * dropletEntry
  const rx = midR + (finalR - midR) * cornerLanded

  const teardropWeight = (tiltSample / TILT_PEAK) * (1 - cornerLanded)
  const ryTop = rx + ((isTop ? 0.38 : 0.62) * height - rx) * teardropWeight
  const ryBottom = rx + ((isTop ? 0.62 : 0.38) * height - rx) * teardropWeight

  const formatRadius = (scale: number): string => {
    const s = Math.max(0.01, scale)
    return `${fmt(rx / s)}px / ${fmt(ryTop / s)}px ${fmt(ryTop / s)}px ${fmt(ryBottom / s)}px ${fmt(ryBottom / s)}px`
  }

  const cx = x + width / 2
  const cy = y + height / 2

  const handoff = clamp01(l / 0.08)
  const triggerOpacity = collapsed ? 1 : 1 - handoff
  const surfaceOpacity = handoff

  const glyphOpacity = 1 - clamp01((l - 0.06) / 0.16)
  const glyphScale = width / tw
  const glyphTransform = `translate3d(${fmt(cx - tw / 2)}px, ${fmt(cy - th / 2)}px, 0) rotate(${fmt(tiltDeg)}deg) scale(${fmt(glyphScale)})`
  const glyphFilter = collapsed ? '' : `blur(${fmt(5 * clamp01(l / 0.2))}px)`

  const contentScale = pw > 0 ? Math.min(1, (1.3 * width) / pw) : 1
  const ix = x + (width - pw * contentScale) / 2
  const iy = isTop ? y + height - ph * contentScale : y
  const clipRemY = Math.max(0, ph - height / contentScale)
  const clipLeft = Math.max(0, (x - ix) / contentScale)
  const clipRight = Math.max(0, pw - (x + width - ix) / contentScale)
  const clipTop = isTop ? clipRemY : 0
  const clipBottom = isTop ? 0 : clipRemY

  const contentOpacity = clamp01(input.closing ? (l - 0.5) / 0.42 : (l - 0.28) / 0.38)
  const blurPx = settled || l < 0.28 ? 0 : Math.max(0, 5.5 * (1 - smoothstep(0.28, 0.88, l)))
  const contentTransform = settled
    ? ''
    : `translate3d(${fmt(cx)}px, ${fmt(cy)}px, 0) rotate(${fmt(tiltDeg)}deg) translate3d(${fmt(ix - cx)}px, ${fmt(iy - cy)}px, 0) scale(${fmt(contentScale)})`
  const contentFilter = blurPx <= 0.05 ? '' : `blur(${fmt(blurPx)}px)`
  const contentClipPath = settled
    ? ''
    : `inset(${fmt(clipTop)}px ${fmt(clipRight)}px ${fmt(clipBottom)}px ${fmt(clipLeft)}px round ${formatRadius(contentScale)})`

  return {
    progress: l,
    settled,
    collapsed,
    morphing,
    landed: settled ? 1 : landed,
    x,
    y,
    width,
    height,
    tiltDeg,
    triggerOpacity,
    surfaceOpacity,
    surfaceTransform: settled ? '' : `translate3d(${fmt(x)}px, ${fmt(y)}px, 0) rotate(${fmt(tiltDeg)}deg)`,
    surfaceBorderRadius: settled ? '' : formatRadius(1),
    glyphOpacity,
    glyphTransform,
    glyphFilter,
    contentOpacity,
    contentTransform,
    contentFilter,
    contentClipPath,
  }
}

export function computeSurfaceSubmenuMorphFrame(input: SurfaceSubmenuMorphInput): SurfaceSubmenuMorphFrame {
  const l = clamp01(input.progress)
  const settled = l >= 0.998 && !input.closing
  const collapsed = l <= 0.001
  const morphing = !settled && !collapsed

  const pw = Math.max(1, input.panelWidth)
  const ph = Math.max(1, input.panelHeight)
  const finalR = Math.max(0, Math.min(input.panelRadius, pw / 2, ph / 2))
  const originY = clamp01(input.originYRatio)

  // Bloom out horizontally & vertically from the parent row's anchored edge.
  const ease = smoothstep(0, 1, l)
  const seedW = Math.min(pw, 38)
  const seedH = Math.min(ph, 34)
  const width = seedW + (pw - seedW) * ease
  const height = seedH + (ph - seedH) * (ease ** 0.92)

  const isLeft = input.side === 'left'
  const slideX = (isLeft ? 8 : -8) * (1 - ease)
  const x = (isLeft ? pw - width : 0) + slideX
  const anchorY = originY * (ph - seedH)
  const y = anchorY * (1 - ease)

  const pillR = Math.min(width, height) / 2
  const r = pillR + (finalR - pillR) * smoothstep(0.25, 0.88, l)
  const radiusStr = `${fmt(r)}px`

  const scale = pw > 0 ? Math.min(1, 0.88 + 0.12 * ease) : 1
  const ix = isLeft ? x + width - pw * scale : x
  const iy = y
  const clipLeft = Math.max(0, (x - ix) / scale)
  const clipRight = Math.max(0, pw - (x + width - ix) / scale)
  const clipTop = 0
  const clipBottom = Math.max(0, ph - height / scale)

  const surfaceOpacity = smoothstep(0, 0.18, l)
  const contentOpacity = clamp01(input.closing ? (l - 0.45) / 0.45 : (l - 0.22) / 0.42)
  const blurPx = settled ? 0 : Math.max(0, 4 * (1 - smoothstep(0.22, 0.84, l)))

  return {
    progress: l,
    settled,
    collapsed,
    morphing,
    landed: settled ? 1 : smoothstep(0.6, 0.94, l),
    width,
    height,
    surfaceOpacity,
    surfaceTransform: settled ? '' : `translate3d(${fmt(x)}px, ${fmt(y)}px, 0)`,
    surfaceBorderRadius: settled ? '' : radiusStr,
    contentOpacity,
    contentTransform: settled ? '' : `translate3d(${fmt(ix)}px, ${fmt(iy)}px, 0) scale(${fmt(scale)})`,
    contentFilter: blurPx <= 0.05 ? '' : `blur(${fmt(blurPx)}px)`,
    contentClipPath: settled
      ? ''
      : `inset(${fmt(clipTop)}px ${fmt(clipRight)}px ${fmt(clipBottom)}px ${fmt(clipLeft)}px round ${fmt(r / scale)}px)`,
  }
}
