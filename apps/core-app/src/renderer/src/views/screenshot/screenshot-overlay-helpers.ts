import type { ScreenshotGeometryPoint, ScreenshotGeometryRect } from '@talex-touch/utils/renderer'
import { projectScreenshotSelection } from '@talex-touch/utils/renderer'
import {
  snapVector15deg,
  type AnnotationPoint,
  type AnnotationObject,
  type AnnotationTool
} from './annotation'

export interface InMemoryPixelBuffer {
  readonly data: Uint8ClampedArray | Uint8Array
  readonly width: number
  readonly height: number
  /** Optional row byte stride; defaults to `width * 4`. */
  readonly stride?: number
  /** Defaults to `'rgba'`; `'bgra'` reads channels in B,G,R,A order without swizzling the frame. */
  readonly format?: 'rgba' | 'bgra'
}

export interface SampledPixelColor {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly hex: string
  readonly rgb: string
}

/**
 * Samples the RGB color at a local display DIP coordinate directly from an in-memory pixel buffer
 * in O(1) without issuing a synchronous GPU `ctx.getImageData` readback on `pointermove`.
 */
export function sampleRgbFromPixelBuffer(
  buffer: InMemoryPixelBuffer | null | undefined,
  localX: number,
  localY: number,
  displayWidth: number,
  displayHeight: number
): SampledPixelColor | null {
  if (
    !buffer ||
    buffer.width <= 0 ||
    buffer.height <= 0 ||
    displayWidth <= 0 ||
    displayHeight <= 0
  ) {
    return null
  }
  const stride = buffer.stride ?? buffer.width * 4
  if (
    stride < buffer.width * 4 ||
    buffer.data.length < stride * (buffer.height - 1) + buffer.width * 4
  ) {
    return null
  }
  const scaleX = buffer.width / displayWidth
  const scaleY = buffer.height / displayHeight
  const pixelX = Math.min(
    buffer.width - 1,
    Math.max(0, Math.floor((Math.floor(localX) + 0.5) * scaleX))
  )
  const pixelY = Math.min(
    buffer.height - 1,
    Math.max(0, Math.floor((Math.floor(localY) + 0.5) * scaleY))
  )
  const offset = pixelY * stride + pixelX * 4
  const isBgra = buffer.format === 'bgra'
  const r = buffer.data[isBgra ? offset + 2 : offset] ?? 0
  const g = buffer.data[offset + 1] ?? 0
  const b = buffer.data[isBgra ? offset : offset + 2] ?? 0
  const hex = `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1).toUpperCase()}`
  return {
    r,
    g,
    b,
    hex,
    rgb: `${r}, ${g}, ${b}`
  }
}

export interface SafeAreaInsets {
  top: number
  right: number
  bottom: number
  left: number
}

export interface EditSurfaceGeometry {
  localBounds: ScreenshotGeometryRect
  scaleX: number
  scaleY: number
  scale: number
}

export interface LoupeSampleProjection {
  sx: number
  sy: number
  sw: number
  sh: number
  dx: number
  dy: number
  dw: number
  dh: number
  centerCellX: number
  centerCellY: number
  cellW: number
  cellH: number
}

export interface ToolbarLayoutResult {
  left: number
  top: number
  styleCapsulePlacement: 'above' | 'below'
}

export const CORNER_RADIUS_PRESETS = [0, 8, 16] as const

const TOOL_SHORTCUT_MAP: Record<string, AnnotationTool> = {
  v: 'select',
  r: 'rectangle',
  o: 'ellipse',
  a: 'arrow',
  l: 'line',
  p: 'brush',
  t: 'text',
  m: 'pixelate'
}

/**
 * Projects the active inline-edit bounds into local display CSS pixels while tracking the ratio
 * between the full-resolution backing canvas (`backingWidth x backingHeight`) and the CSS box.
 * On Retina/HiDPI screens (`scaleFactor = 2`), keeping the container sized in DIP prevents the
 * edit canvas from blowing up to 2x visual size while preserving native pixel fidelity.
 */
export function resolveEditSurfaceGeometry(
  editBounds: ScreenshotGeometryRect,
  displayBounds: ScreenshotGeometryRect,
  backingWidth: number,
  backingHeight: number
): EditSurfaceGeometry | null {
  const localBounds = projectScreenshotSelection(editBounds, displayBounds)
  if (!localBounds || localBounds.width <= 0 || localBounds.height <= 0) return null
  const scaleX =
    Number.isFinite(backingWidth) && backingWidth > 0 ? backingWidth / localBounds.width : 1
  const scaleY =
    Number.isFinite(backingHeight) && backingHeight > 0 ? backingHeight / localBounds.height : 1
  return {
    localBounds,
    scaleX,
    scaleY,
    scale: Math.max(1, Math.max(scaleX, scaleY))
  }
}

/**
 * Positions the pixel magnifier loupe beside the cursor, flipping horizontally/vertically near
 * edges and clamping cleanly inside the display safe area.
 */
export function computeLoupePosition(
  pointer: ScreenshotGeometryPoint,
  display: ScreenshotGeometryRect,
  safe: SafeAreaInsets,
  cardSize: { width: number; height: number } = { width: 138, height: 146 },
  gap = 16,
  margin = 12
): { left: number; top: number } {
  const minX = safe.left + margin
  const maxX = Math.max(minX, display.width - safe.right - cardSize.width - margin)
  const minY = safe.top + margin
  const maxY = Math.max(minY, display.height - safe.bottom - cardSize.height - margin)

  let left = pointer.x + gap
  let top = pointer.y + gap

  if (left > maxX) {
    left = pointer.x - cardSize.width - gap
  }
  if (top > maxY) {
    top = pointer.y - cardSize.height - gap
  }

  return {
    left: Math.round(Math.max(minX, Math.min(left, maxX))),
    top: Math.round(Math.max(minY, Math.min(top, maxY)))
  }
}

/**
 * Computes clipped source/destination rects for the pixel magnifier canvas so that sampling near
 * display edges (`localX < dipSampleW / 2`, etc.) leaves out-of-bounds pixels dark without
 * shifting the cursor pixel out from under the center crosshair cell.
 */
export function computeLoupeSampleProjection(
  localX: number,
  localY: number,
  displayWidth: number,
  displayHeight: number,
  naturalWidth: number,
  naturalHeight: number,
  dipSampleW: number,
  dipSampleH: number,
  canvasWidth: number,
  canvasHeight: number
): LoupeSampleProjection | null {
  if (
    displayWidth <= 0 ||
    displayHeight <= 0 ||
    naturalWidth <= 0 ||
    naturalHeight <= 0 ||
    dipSampleW <= 0 ||
    dipSampleH <= 0
  ) {
    return null
  }
  const scaleX = naturalWidth / displayWidth
  const scaleY = naturalHeight / displayHeight
  const cellW = canvasWidth / dipSampleW
  const cellH = canvasHeight / dipSampleH
  const centerIndexX = Math.floor(dipSampleW / 2)
  const centerIndexY = Math.floor(dipSampleH / 2)

  // Align the center crosshair cell directly on the integer DIP pixel under the pointer.
  const startDipX = Math.floor(localX) - centerIndexX
  const startDipY = Math.floor(localY) - centerIndexY
  const rawSx = startDipX * scaleX
  const rawSy = startDipY * scaleY
  const rawSw = dipSampleW * scaleX
  const rawSh = dipSampleH * scaleY

  const sx = Math.max(0, rawSx)
  const sy = Math.max(0, rawSy)
  const sxEnd = Math.min(naturalWidth, rawSx + rawSw)
  const syEnd = Math.min(naturalHeight, rawSy + rawSh)
  const sw = Math.max(0, sxEnd - sx)
  const sh = Math.max(0, syEnd - sy)

  const dx = ((sx - rawSx) / rawSw) * canvasWidth
  const dy = ((sy - rawSy) / rawSh) * canvasHeight
  const dw = (sw / rawSw) * canvasWidth
  const dh = (sh / rawSh) * canvasHeight

  return {
    sx,
    sy,
    sw,
    sh,
    dx,
    dy,
    dw,
    dh,
    centerCellX: centerIndexX * cellW,
    centerCellY: centerIndexY * cellH,
    cellW,
    cellH
  }
}

/**
 * Anchors the floating toolbar to the selection box within the display safe area, flipping above
 * when near the bottom, docking inside bottom for full-screen captures, and deciding whether the
 * edit style capsule should open above or below the toolbar.
 */
export function computeToolbarLayout(
  selection: ScreenshotGeometryRect,
  display: ScreenshotGeometryRect,
  safe: SafeAreaInsets,
  toolbarSize: { width: number; height: number },
  styleCapsuleHeight = 44,
  gap = 10,
  margin = 8
): ToolbarLayoutResult {
  const minX = safe.left + margin
  const maxX = Math.max(minX, display.width - safe.right - toolbarSize.width - margin)
  const minY = safe.top + margin
  const maxY = Math.max(minY, display.height - safe.bottom - toolbarSize.height - margin)

  let left = selection.x + selection.width - toolbarSize.width
  if (selection.width < toolbarSize.width) {
    left = selection.x + (selection.width - toolbarSize.width) / 2
  }
  left = Math.max(minX, Math.min(left, maxX))

  let top = selection.y + selection.height + gap
  if (top > maxY) {
    const above = selection.y - toolbarSize.height - gap
    if (above >= minY) {
      top = above
    } else {
      top = Math.max(
        minY,
        Math.min(selection.y + selection.height - toolbarSize.height - gap, maxY)
      )
    }
  }

  const roundedTop = Math.round(top)
  const styleCapsulePlacement = roundedTop - styleCapsuleHeight - 10 < minY ? 'below' : 'above'

  return {
    left: Math.round(left),
    top: roundedTop,
    styleCapsulePlacement
  }
}

/**
 * Docks selection size / candidate tags inside the box when there is not enough clearance above
 * the top edge of the box (relative to the display safe area).
 */
export function shouldDockBadgeInside(
  rect: ScreenshotGeometryRect | null,
  safeAreaTop: number,
  clearance = 28
): boolean {
  if (!rect) return false
  return rect.y < safeAreaTop + clearance
}

/**
 * Prevents global overlay keyboard shortcuts from hijacking typing inside form controls or inline
 * text annotation inputs.
 */
export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const element = target as { tagName?: unknown; isContentEditable?: unknown }
  if (element.isContentEditable === true) return true
  if (typeof element.tagName !== 'string') return false
  const tag = element.tagName.toUpperCase()
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

export function resolveAnnotationToolShortcut(key: string): AnnotationTool | null {
  if (key.length !== 1) return null
  return TOOL_SHORTCUT_MAP[key.toLowerCase()] ?? null
}

/**
 * Constrains annotation geometry when Shift is held:
 * - `line` / `arrow`: 15° directional snapping (via Satty's `snapVector15deg`)
 * - `rectangle` / `ellipse`: 1:1 square / circle preserving the drag quadrant
 */
export function constrainAnnotationEndpoint(
  kind: 'rectangle' | 'ellipse' | 'arrow' | 'line' | 'pixelate',
  start: AnnotationPoint,
  current: AnnotationPoint,
  shiftKey: boolean
): AnnotationPoint {
  if (!shiftKey) return current
  if (kind === 'line' || kind === 'arrow') {
    const snapped = snapVector15deg({ x: current.x - start.x, y: current.y - start.y })
    return { x: start.x + snapped.x, y: start.y + snapped.y }
  }
  if (kind === 'rectangle' || kind === 'ellipse') {
    const dx = current.x - start.x
    const dy = current.y - start.y
    const size = Math.max(Math.abs(dx), Math.abs(dy))
    return {
      x: start.x + (dx < 0 ? -size : size),
      y: start.y + (dy < 0 ? -size : size)
    }
  }
  return current
}

/**
 * Filters accidental clicks / sub-pixel drags before committing to the annotation undo stack.
 */
export function isMeaningfulAnnotation(object: AnnotationObject, minSpan = 2): boolean {
  switch (object.kind) {
    case 'rectangle':
    case 'ellipse':
    case 'pixelate':
      return object.width >= minSpan || object.height >= minSpan
    case 'line':
    case 'arrow':
      return Math.hypot(object.end.x - object.start.x, object.end.y - object.start.y) >= minSpan
    case 'brush':
      return object.points.length >= 2
    case 'text':
      return object.text.trim().length > 0
  }
}

export function nextCornerRadiusPreset(current: number | undefined): number {
  const value = typeof current === 'number' && Number.isFinite(current) ? current : 0
  const index = CORNER_RADIUS_PRESETS.findIndex((preset) => preset > value)
  return index === -1 ? CORNER_RADIUS_PRESETS[0] : CORNER_RADIUS_PRESETS[index]!
}
