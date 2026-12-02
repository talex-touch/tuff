import { stepSpring } from '@talex-touch/tuffex/utils'
import { rewriteInlineScriptsToBlobs } from '../../modules/widget-sandbox/inline-script-blobs'
import {
  getDevicePresetById,
  isResponsivePreset,
  resolveDeviceDimensions
} from '../preview/tds-devices'
import {
  buildInspectBridgeInnerScript,
  buildInspectBridgeOuterRelayScript
} from './element-selection'
import type {
  ArrangeFramesOptions,
  FrameSnapResult,
  SnapAnchorKind,
  SnapGuide,
  TdsCanvasFrame,
  TdsCanvasFrameKind,
  TdsCanvasNote,
  TdsCanvasPoint,
  TdsCanvasRect,
  TdsCanvasSendNotesPayload,
  TdsCanvasSize,
  TdsCanvasViewport
} from './types'

export const CANVAS_MIN_ZOOM = 0.05
export const CANVAS_MAX_ZOOM = 4.0
export const CANVAS_MAX_LABEL_SCALE = 8
export const DEFAULT_SNAP_THRESHOLD_PX = 8
export const DEFAULT_GRID_GAP_X = 64
export const DEFAULT_GRID_GAP_Y = 88
export const FRAME_HEADER_ALLOWANCE_PX = 36

export const DEFAULT_RESPONSIVE_FRAME_SIZE: Readonly<TdsCanvasSize> = {
  width: 1024,
  height: 720
}

/**
 * Strict zero-network Content-Security-Policy mirroring `WorkspaceFileViewer`:
 * opaque origin (no `allow-same-origin`) and `default-src 'none'` prevent all
 * external fetches, remote fonts, or data exfiltration from rendered frames.
 * Uses `script-src blob:` so rewritten inline scripts execute under CoreApp's
 * inherited parent CSP (`script-src 'self' 'unsafe-eval' blob:`, no `'unsafe-inline'`).
 */
export const TDS_CANVAS_FRAME_CSP =
  "default-src 'none'; form-action 'none'; frame-src about:; img-src data: blob:; media-src data: blob:; font-src data:; style-src 'unsafe-inline'; script-src blob:"

/**
 * Critically-damped viewport spring (`response = 0.28s`, `dampingRatio = 1`)
 * stepped via TuffEx's `@talex-touch/tuffex/utils` `stepSpring` integrator.
 */
const VIEWPORT_SPRING_OMEGA = (2 * Math.PI) / 0.28
export const CANVAS_VIEWPORT_SPRING = {
  stiffness: VIEWPORT_SPRING_OMEGA * VIEWPORT_SPRING_OMEGA,
  damping: 2 * VIEWPORT_SPRING_OMEGA
} as const

export function clampCanvasZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1
  return Math.max(CANVAS_MIN_ZOOM, Math.min(CANVAS_MAX_ZOOM, zoom))
}

/**
 * Cursor-anchored viewport rescale matching `packages/tuffex/packages/utils/pan-zoom.ts`
 * `PanZoomView` / `scaleAbout`, keeping the world point under `point` pinned in place.
 */
export function scaleAbout(
  view: TdsCanvasViewport,
  nextZoom: number,
  point: TdsCanvasPoint
): TdsCanvasViewport {
  const safeCurrentK = clampCanvasZoom(view.k)
  const k = clampCanvasZoom(nextZoom)
  const ratio = k / safeCurrentK
  return {
    k,
    tx: point.x - (point.x - view.tx) * ratio,
    ty: point.y - (point.y - view.ty) * ratio
  }
}

export function panViewportBy(view: TdsCanvasViewport, dx: number, dy: number): TdsCanvasViewport {
  return {
    k: view.k,
    tx: view.tx + dx,
    ty: view.ty + dy
  }
}

export function screenToWorld(point: TdsCanvasPoint, view: TdsCanvasViewport): TdsCanvasPoint {
  const k = clampCanvasZoom(view.k)
  return {
    x: (point.x - view.tx) / k,
    y: (point.y - view.ty) / k
  }
}

export function worldToScreen(point: TdsCanvasPoint, view: TdsCanvasViewport): TdsCanvasPoint {
  const k = clampCanvasZoom(view.k)
  return {
    x: point.x * k + view.tx,
    y: point.y * k + view.ty
  }
}

/**
 * Exponential wheel zoom factor matching `packages/tuffex/packages/utils/gesture.ts`:
 * a 100px mouse wheel notch scales by sqrt(2), and equal in/out deltas cancel cleanly.
 */
export function wheelDeltaToZoomFactor(deltaPixels: number): number {
  const clamped = Math.max(-100, Math.min(100, Number.isFinite(deltaPixels) ? deltaPixels : 0))
  return 2 ** (-clamped / 200)
}

/**
 * Steps a viewport transition toward `target` using TuffEx's `stepSpring`.
 */
export function stepViewportSpring(
  current: TdsCanvasViewport,
  velocity: TdsCanvasViewport,
  target: TdsCanvasViewport,
  dtSeconds: number
): { view: TdsCanvasViewport; velocity: TdsCanvasViewport; settled: boolean } {
  const [nextK, nextVk] = stepSpring(
    current.k,
    velocity.k,
    target.k,
    CANVAS_VIEWPORT_SPRING,
    dtSeconds
  )
  const [nextTx, nextVtx] = stepSpring(
    current.tx,
    velocity.tx,
    target.tx,
    CANVAS_VIEWPORT_SPRING,
    dtSeconds
  )
  const [nextTy, nextVty] = stepSpring(
    current.ty,
    velocity.ty,
    target.ty,
    CANVAS_VIEWPORT_SPRING,
    dtSeconds
  )

  const kSettled = Math.abs(target.k - nextK) < 1e-4 && Math.abs(nextVk) < 1e-3
  const txSettled = Math.abs(target.tx - nextTx) < 0.25 && Math.abs(nextVtx) < 4
  const tySettled = Math.abs(target.ty - nextTy) < 0.25 && Math.abs(nextVty) < 4
  const settled = kSettled && txSettled && tySettled

  if (settled) {
    return {
      view: { ...target },
      velocity: { k: 0, tx: 0, ty: 0 },
      settled: true
    }
  }

  return {
    view: { k: clampCanvasZoom(nextK), tx: nextTx, ty: nextTy },
    velocity: { k: nextVk, tx: nextVtx, ty: nextVty },
    settled: false
  }
}

/**
 * Constant-screen-size scale factor for frame titles, selection rings, and pin notes:
 * `Math.min(1 / Math.max(zoom, 0.05), 8)`.
 */
export function inverseLabelScale(zoom: number): number {
  const safeZoom = Number.isFinite(zoom) ? zoom : 1
  return Math.min(1 / Math.max(safeZoom, CANVAS_MIN_ZOOM), CANVAS_MAX_LABEL_SCALE)
}

export function resolveFrameLogicalSize(
  frame: Pick<TdsCanvasFrame, 'deviceId' | 'orientation' | 'width' | 'height'>
): TdsCanvasSize {
  const preset = getDevicePresetById(frame.deviceId)
  if (isResponsivePreset(preset)) {
    const width =
      frame.width && Number.isFinite(frame.width) && frame.width > 0
        ? frame.width
        : DEFAULT_RESPONSIVE_FRAME_SIZE.width
    const height =
      frame.height && Number.isFinite(frame.height) && frame.height > 0
        ? frame.height
        : DEFAULT_RESPONSIVE_FRAME_SIZE.height
    return { width, height }
  }
  const resolved = resolveDeviceDimensions(preset, frame.orientation ?? 'portrait')
  return { width: resolved.width, height: resolved.height }
}

/**
 * Resolves the hardware bezel inset (`px`) around the logical screen inside `TdsDeviceFrame`.
 */
export function resolveFrameBezelInset(
  frame: Pick<TdsCanvasFrame, 'deviceId' | 'showShell'>
): number {
  const preset = getDevicePresetById(frame.deviceId)
  return !isResponsivePreset(preset) && frame.showShell !== false ? preset.bezel : 0
}

/**
 * Computes the outer pixel footprint of a frame including `TdsDeviceFrame` hardware bezel.
 */
export function resolveFrameOuterSize(
  frame: Pick<TdsCanvasFrame, 'deviceId' | 'orientation' | 'showShell' | 'width' | 'height'>
): TdsCanvasSize {
  const logical = resolveFrameLogicalSize(frame)
  const bezel = resolveFrameBezelInset(frame)
  return {
    width: logical.width + bezel * 2,
    height: logical.height + bezel * 2
  }
}

export function getFrameWorldRect(frame: TdsCanvasFrame): TdsCanvasRect {
  const size = resolveFrameOuterSize(frame)
  return {
    x: frame.x,
    y: frame.y,
    width: size.width,
    height: size.height
  }
}

/**
 * Computes the inner logical screen rect of a frame in canvas world coordinates,
 * accounting for artboard world position and device frame hardware bezel chrome.
 */
export function getFrameScreenWorldRect(frame: TdsCanvasFrame): TdsCanvasRect {
  const logical = resolveFrameLogicalSize(frame)
  const bezel = resolveFrameBezelInset(frame)
  return {
    x: frame.x + bezel,
    y: frame.y + bezel,
    width: logical.width,
    height: logical.height
  }
}

/**
 * Maps an iframe-local element bounding rect into `.TdsDesignCanvas-FrameBody` coordinates
 * (accounting for device bezel chrome and optionally clamping to the logical screen bounds).
 */
export function iframeLocalRectToFrameBodyRect(
  localRect: TdsCanvasRect,
  frame: Pick<TdsCanvasFrame, 'deviceId' | 'orientation' | 'showShell' | 'width' | 'height'>,
  options: { clampToScreen?: boolean } = {}
): TdsCanvasRect {
  const logical = resolveFrameLogicalSize(frame)
  const bezel = resolveFrameBezelInset(frame)
  const rawX = Number.isFinite(localRect.x) ? localRect.x : 0
  const rawY = Number.isFinite(localRect.y) ? localRect.y : 0
  const rawW = Number.isFinite(localRect.width) && localRect.width > 0 ? localRect.width : 0
  const rawH = Number.isFinite(localRect.height) && localRect.height > 0 ? localRect.height : 0

  if (options.clampToScreen === false) {
    return {
      x: bezel + rawX,
      y: bezel + rawY,
      width: rawW,
      height: rawH
    }
  }

  const x1 = Math.max(0, Math.min(logical.width, rawX))
  const y1 = Math.max(0, Math.min(logical.height, rawY))
  const x2 = Math.max(x1, Math.min(logical.width, rawX + rawW))
  const y2 = Math.max(y1, Math.min(logical.height, rawY + rawH))

  return {
    x: bezel + x1,
    y: bezel + y1,
    width: x2 - x1,
    height: y2 - y1
  }
}

/**
 * Maps an iframe-local element bounding rect into canvas world coordinates,
 * accounting for artboard world `(x, y)` offset and device frame chrome bezel.
 */
export function iframeLocalRectToWorldRect(
  localRect: TdsCanvasRect,
  frame: TdsCanvasFrame,
  options: { clampToScreen?: boolean } = {}
): TdsCanvasRect {
  const bodyRect = iframeLocalRectToFrameBodyRect(localRect, frame, options)
  const originX = Number.isFinite(frame.x) ? frame.x : 0
  const originY = Number.isFinite(frame.y) ? frame.y : 0
  return {
    x: originX + bodyRect.x,
    y: originY + bodyRect.y,
    width: bodyRect.width,
    height: bodyRect.height
  }
}

/**
 * Maps a canvas world rect into canvas viewport screen coordinates (accounting for zoom and pan).
 */
export function worldRectToScreenRect(
  worldRect: TdsCanvasRect,
  view: TdsCanvasViewport
): TdsCanvasRect {
  const k = clampCanvasZoom(view.k)
  const origin = worldToScreen(
    {
      x: Number.isFinite(worldRect.x) ? worldRect.x : 0,
      y: Number.isFinite(worldRect.y) ? worldRect.y : 0
    },
    view
  )
  const width = Number.isFinite(worldRect.width) && worldRect.width > 0 ? worldRect.width * k : 0
  const height =
    Number.isFinite(worldRect.height) && worldRect.height > 0 ? worldRect.height * k : 0
  return {
    x: origin.x,
    y: origin.y,
    width,
    height
  }
}

/**
 * Maps an iframe-local element bounding rect directly into canvas viewport screen coordinates
 * (accounting for artboard offset, device frame chrome, canvas zoom, and pan).
 */
export function iframeLocalRectToScreenRect(
  localRect: TdsCanvasRect,
  frame: TdsCanvasFrame,
  view: TdsCanvasViewport,
  options: { clampToScreen?: boolean } = {}
): TdsCanvasRect {
  return worldRectToScreenRect(iframeLocalRectToWorldRect(localRect, frame, options), view)
}

interface AxisAnchor {
  kind: SnapAnchorKind
  value: number
}

function getRectAxisAnchors(
  rect: TdsCanvasRect,
  axis: 'x' | 'y'
): [AxisAnchor, AxisAnchor, AxisAnchor] {
  if (axis === 'x') {
    return [
      { kind: 'start', value: rect.x },
      { kind: 'center', value: rect.x + rect.width / 2 },
      { kind: 'end', value: rect.x + rect.width }
    ]
  }
  return [
    { kind: 'start', value: rect.y },
    { kind: 'center', value: rect.y + rect.height / 2 },
    { kind: 'end', value: rect.y + rect.height }
  ]
}

/**
 * 6-anchor alignment solver (X: left/center/right; Y: top/middle/bottom) returning
 * snapped `{ x, y }` coordinates and visual alignment guide lines (`SnapGuide[]`).
 */
export function solveFrameSnap(
  movingRect: TdsCanvasRect,
  others: readonly TdsCanvasRect[],
  thresholdWorldPx = DEFAULT_SNAP_THRESHOLD_PX
): FrameSnapResult {
  if (others.length === 0 || !Number.isFinite(thresholdWorldPx) || thresholdWorldPx <= 0) {
    return {
      x: movingRect.x,
      y: movingRect.y,
      snappedX: false,
      snappedY: false,
      guides: []
    }
  }

  const EPSILON = 1e-3

  const findAxisBestDelta = (axis: 'x' | 'y'): { snapped: boolean; delta: number } => {
    const movingAnchors = getRectAxisAnchors(movingRect, axis)
    let bestDelta = 0
    let bestAbs = thresholdWorldPx + EPSILON
    let snapped = false

    for (const other of others) {
      const targetAnchors = getRectAxisAnchors(other, axis)
      for (const m of movingAnchors) {
        for (const t of targetAnchors) {
          const delta = t.value - m.value
          const abs = Math.abs(delta)
          if (abs <= thresholdWorldPx && abs < bestAbs - EPSILON) {
            bestAbs = abs
            bestDelta = delta
            snapped = true
          }
        }
      }
    }

    return { snapped, delta: snapped ? bestDelta : 0 }
  }

  const bestX = findAxisBestDelta('x')
  const bestY = findAxisBestDelta('y')

  const snappedRect: TdsCanvasRect = {
    x: movingRect.x + bestX.delta,
    y: movingRect.y + bestY.delta,
    width: movingRect.width,
    height: movingRect.height
  }

  const guides: SnapGuide[] = []

  const collectAxisGuides = (axis: 'x' | 'y'): void => {
    const snappedAnchors = getRectAxisAnchors(snappedRect, axis)
    const byPosition = new Map<string, SnapGuide>()

    for (const other of others) {
      const targetAnchors = getRectAxisAnchors(other, axis)
      for (const m of snappedAnchors) {
        for (const t of targetAnchors) {
          if (Math.abs(t.value - m.value) <= EPSILON) {
            const perpStart =
              axis === 'x' ? Math.min(snappedRect.y, other.y) : Math.min(snappedRect.x, other.x)
            const perpEnd =
              axis === 'x'
                ? Math.max(snappedRect.y + snappedRect.height, other.y + other.height)
                : Math.max(snappedRect.x + snappedRect.width, other.x + other.width)
            const key = `${axis}:${Math.round(t.value * 100)}`
            const existing = byPosition.get(key)
            if (existing) {
              existing.start = Math.min(existing.start, perpStart)
              existing.end = Math.max(existing.end, perpEnd)
            } else {
              byPosition.set(key, {
                axis,
                position: t.value,
                start: perpStart,
                end: perpEnd,
                anchor: m.kind
              })
            }
          }
        }
      }
    }

    for (const guide of byPosition.values()) {
      guides.push(guide)
    }
  }

  if (bestX.snapped) collectAxisGuides('x')
  if (bestY.snapped) collectAxisGuides('y')

  return {
    x: snappedRect.x,
    y: snappedRect.y,
    snappedX: bestX.snapped,
    snappedY: bestY.snapped,
    guides
  }
}

/**
 * Deterministic grid auto-layout preserving frame ordering.
 */
export function arrangeFramesGrid(
  frames: readonly TdsCanvasFrame[],
  options: ArrangeFramesOptions = {}
): TdsCanvasFrame[] {
  if (frames.length === 0) return []

  const gapX =
    options.gapX !== undefined && Number.isFinite(options.gapX) && options.gapX >= 0
      ? options.gapX
      : DEFAULT_GRID_GAP_X
  const gapY =
    options.gapY !== undefined && Number.isFinite(options.gapY) && options.gapY >= 0
      ? options.gapY
      : DEFAULT_GRID_GAP_Y
  const originX =
    options.originX !== undefined && Number.isFinite(options.originX) ? options.originX : 0
  const originY =
    options.originY !== undefined && Number.isFinite(options.originY) ? options.originY : 0

  const columns =
    options.columns !== undefined && Number.isFinite(options.columns) && options.columns >= 1
      ? Math.floor(options.columns)
      : frames.length <= 3
        ? frames.length
        : Math.min(4, Math.ceil(Math.sqrt(frames.length)))

  const result: TdsCanvasFrame[] = []
  let cursorX = originX
  let cursorY = originY
  let rowMaxHeight = 0

  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i]!
    const colIndex = i % columns
    if (colIndex === 0 && i > 0) {
      cursorX = originX
      cursorY += rowMaxHeight + gapY
      rowMaxHeight = 0
    }

    const size = resolveFrameOuterSize(frame)
    result.push({
      ...frame,
      x: Math.round(cursorX),
      y: Math.round(cursorY)
    })

    cursorX += size.width + gapX
    rowMaxHeight = Math.max(rowMaxHeight, size.height)
  }

  return result
}

/**
 * Computes a centered pan/zoom viewport that fits all frames inside `containerSize`
 * with symmetric `padding` without upscaling past 1:1.
 */
export function computeViewportFit(
  frames: readonly TdsCanvasFrame[],
  containerSize: TdsCanvasSize,
  padding = 48
): TdsCanvasViewport {
  if (
    frames.length === 0 ||
    !Number.isFinite(containerSize.width) ||
    !Number.isFinite(containerSize.height) ||
    containerSize.width <= 0 ||
    containerSize.height <= 0
  ) {
    return { k: 1, tx: 0, ty: 0 }
  }

  let minX = Number.POSITIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY

  for (const frame of frames) {
    const rect = getFrameWorldRect(frame)
    minX = Math.min(minX, rect.x)
    minY = Math.min(minY, rect.y - FRAME_HEADER_ALLOWANCE_PX)
    maxX = Math.max(maxX, rect.x + rect.width)
    maxY = Math.max(maxY, rect.y + rect.height)
  }

  const contentW = Math.max(1, maxX - minX)
  const contentH = Math.max(1, maxY - minY)
  const safePadding = Math.max(0, Number.isFinite(padding) ? padding : 0)
  const availW = Math.max(1, containerSize.width - safePadding * 2)
  const availH = Math.max(1, containerSize.height - safePadding * 2)

  const rawScale = Math.min(availW / contentW, availH / contentH, 1)
  const k = clampCanvasZoom(Math.floor(rawScale * 10000) / 10000)
  const tx = (containerSize.width - contentW * k) / 2 - minX * k
  const ty = (containerSize.height - contentH * k) / 2 - minY * k

  return { k, tx, ty }
}

function escapeHtmlAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

/**
 * Sanitizes an embedded CSS string before placing it inside a `<style>` tag so
 * untrusted/theme CSS can never close the `<style>` element or open HTML comments/tags.
 */
export function sanitizeEmbeddedStyleCss(css: string): string {
  if (!css || typeof css !== 'string') return ''
  const trimmed = css.trim()
  if (!trimmed) return ''
  return trimmed
    .replace(/<\/(\s*style)/gi, '<\\/$1')
    .replace(/<!--/g, '<\\!--')
    .replace(/-->/g, '--\\>')
    .replace(/<(\s*script)/gi, '<\\$1')
}

function injectStyleBlockIntoHtml(source: string, styleBlock: string): string {
  if (!styleBlock) return source
  if (/<\/head>/i.test(source)) {
    return source.replace(/<\/head>/i, (match) => `${styleBlock}${match}`)
  }
  if (/<head\b[^>]*>/i.test(source)) {
    return source.replace(/<head\b[^>]*>/i, (match) => `${match}${styleBlock}`)
  }
  if (/<!doctype[^>]*>/i.test(source)) {
    return source.replace(/<!doctype[^>]*>/i, (match) => `${match}${styleBlock}`)
  }
  return `${styleBlock}${source}`
}

function findLastClosingTagOutsideComments(source: string, tagName: 'body' | 'html'): number {
  const lower = source.toLowerCase()
  const target = `</${tagName}`
  let lastIndex = -1
  let i = 0
  while (i < lower.length) {
    if (lower.startsWith('<!--', i)) {
      const endComment = lower.indexOf('-->', i + 4)
      if (endComment < 0) break
      i = endComment + 3
      continue
    }
    if (lower.startsWith('<script', i)) {
      const endScript = lower.indexOf('</script', i + 7)
      if (endScript < 0) break
      const gt = lower.indexOf('>', endScript + 8)
      i = gt >= 0 ? gt + 1 : lower.length
      continue
    }
    if (lower.startsWith('<style', i)) {
      const endStyle = lower.indexOf('</style', i + 6)
      if (endStyle < 0) break
      const gt = lower.indexOf('>', endStyle + 7)
      i = gt >= 0 ? gt + 1 : lower.length
      continue
    }
    if (lower.startsWith(target, i)) {
      const after = lower.slice(i + target.length)
      if (/^\s*>/.test(after)) {
        lastIndex = i
      }
    }
    i += 1
  }
  return lastIndex
}

function injectScriptTagIntoHtml(source: string, scriptTag: string): string {
  if (!scriptTag) return source
  const bodyIdx = findLastClosingTagOutsideComments(source, 'body')
  if (bodyIdx >= 0) {
    return `${source.slice(0, bodyIdx)}${scriptTag}${source.slice(bodyIdx)}`
  }
  const htmlIdx = findLastClosingTagOutsideComments(source, 'html')
  if (htmlIdx >= 0) {
    return `${source.slice(0, htmlIdx)}${scriptTag}${source.slice(htmlIdx)}`
  }
  return `${source}${scriptTag}`
}

const SVG_FORBIDDEN_TAGS = new Set([
  'script',
  'iframe',
  'object',
  'embed',
  'applet',
  'base',
  'meta',
  'link'
])

const SVG_SMIL_TAGS = new Set(['set', 'animate', 'animatetransform', 'animatemotion'])
const SVG_URI_ATTRS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction'])
const VALID_SVG_TAG_NAME_RE = /^[a-zA-Z_][a-zA-Z0-9:._-]*$/

function decodeNumericHtmlEntities(value: string): string {
  return value.replace(/&#(x?[0-9a-f]+);?/gi, (_match, raw: string) => {
    const code =
      raw.startsWith('x') || raw.startsWith('X')
        ? Number.parseInt(raw.slice(1), 16)
        : Number.parseInt(raw, 10)
    if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return ''
    try {
      return String.fromCodePoint(code)
    } catch {
      return ''
    }
  })
}

function isDangerousUriValue(rawValue: string): boolean {
  const decoded = decodeNumericHtmlEntities(rawValue)
  let normalized = ''
  for (let i = 0; i < decoded.length; i += 1) {
    const code = decoded.charCodeAt(i)
    if (code > 0x20 && code !== 0x7f) {
      normalized += decoded[i]!.toLowerCase()
    }
  }
  return (
    normalized.startsWith('javascript:') ||
    normalized.startsWith('vbscript:') ||
    normalized.startsWith('data:text/html') ||
    normalized.startsWith('data:text/javascript') ||
    normalized.startsWith('data:application/javascript')
  )
}

function isDangerousSvgAttrName(attrName: string): boolean {
  const lower = attrName.trim().toLowerCase()
  const local = lower.includes(':') ? lower.slice(lower.indexOf(':') + 1) : lower
  return lower.startsWith('on') || local.startsWith('on')
}

function sanitizeSvgDomSubtree(root: Element): void {
  const walk = (parent: Element): void => {
    const children = Array.from(parent.children)
    for (const child of children) {
      const localName = (child.localName || child.tagName || '').toLowerCase()
      if (!VALID_SVG_TAG_NAME_RE.test(localName) || SVG_FORBIDDEN_TAGS.has(localName)) {
        child.remove()
        continue
      }

      if (SVG_SMIL_TAGS.has(localName)) {
        const targetAttr = (child.getAttribute('attributeName') ?? '').trim().toLowerCase()
        const targetLocal = targetAttr.includes(':')
          ? targetAttr.slice(targetAttr.indexOf(':') + 1)
          : targetAttr
        if (
          targetAttr.startsWith('on') ||
          targetLocal.startsWith('on') ||
          SVG_URI_ATTRS.has(targetAttr) ||
          SVG_URI_ATTRS.has(targetLocal)
        ) {
          child.remove()
          continue
        }
      }

      for (const attr of Array.from(child.attributes)) {
        const attrName = attr.name.toLowerCase()
        const localAttr = (attr.localName || attrName).toLowerCase()
        if (isDangerousSvgAttrName(attrName)) {
          child.removeAttribute(attr.name)
          continue
        }
        if (
          (SVG_URI_ATTRS.has(attrName) || SVG_URI_ATTRS.has(localAttr)) &&
          isDangerousUriValue(attr.value)
        ) {
          child.removeAttribute(attr.name)
          continue
        }
        if (
          SVG_SMIL_TAGS.has(localName) &&
          (localAttr === 'to' || localAttr === 'from' || localAttr === 'values') &&
          isDangerousUriValue(attr.value)
        ) {
          child.removeAttribute(attr.name)
        }
      }

      walk(child)
    }
  }

  for (const attr of Array.from(root.attributes)) {
    const attrName = attr.name.toLowerCase()
    const localAttr = (attr.localName || attrName).toLowerCase()
    if (
      isDangerousSvgAttrName(attrName) ||
      ((SVG_URI_ATTRS.has(attrName) || SVG_URI_ATTRS.has(localAttr)) &&
        isDangerousUriValue(attr.value))
    ) {
      root.removeAttribute(attr.name)
    }
  }
  walk(root)
}

function readTagAttributes(
  rawAttrs: string
): Array<{ name: string; value: string; quoted: string }> {
  const attrs: Array<{ name: string; value: string; quoted: string }> = []
  let i = 0
  const len = rawAttrs.length
  while (i < len) {
    while (i < len && /\s/.test(rawAttrs[i]!)) i += 1
    if (i >= len || rawAttrs[i] === '/') break
    const nameStart = i
    while (i < len && !/[\s=/>]/.test(rawAttrs[i]!)) i += 1
    const name = rawAttrs.slice(nameStart, i)
    if (!name) {
      i += 1
      continue
    }
    while (i < len && /\s/.test(rawAttrs[i]!)) i += 1
    let value = ''
    let quoted = ''
    if (i < len && rawAttrs[i] === '=') {
      i += 1
      while (i < len && /\s/.test(rawAttrs[i]!)) i += 1
      if (i < len && (rawAttrs[i] === '"' || rawAttrs[i] === "'")) {
        const quote = rawAttrs[i]!
        i += 1
        const valStart = i
        while (i < len && rawAttrs[i] !== quote) i += 1
        value = rawAttrs.slice(valStart, i)
        if (i < len && rawAttrs[i] === quote) i += 1
        quoted = `${quote}${value}${quote}`
      } else {
        const valStart = i
        while (i < len && !/[\s>]/.test(rawAttrs[i]!)) i += 1
        value = rawAttrs.slice(valStart, i)
        quoted = `"${value.replace(/"/g, '&quot;')}"`
      }
    }
    attrs.push({ name, value, quoted })
  }
  return attrs
}

/**
 * Character-level state-machine SVG sanitizer fallback used only when `DOMParser` is unavailable.
 * Avoids regex tag filtering so nested/self-closing/malformed tags cannot survive.
 */
export function sanitizeSvgSourceFallback(source: string): string {
  const sanitizeOnce = (input: string): string => {
    let out = ''
    let i = 0
    const len = input.length
    let skipUntilCloseTag: string | null = null

    while (i < len) {
      const lt = input.indexOf('<', i)
      if (lt === -1) {
        if (!skipUntilCloseTag) out += input.slice(i)
        break
      }
      if (!skipUntilCloseTag && lt > i) {
        out += input.slice(i, lt)
      }

      // Comments `<!-- ... -->`
      if (input.startsWith('<!--', lt)) {
        const endComment = input.indexOf('-->', lt + 4)
        if (endComment === -1) break
        i = endComment + 3
        continue
      }

      // Processing instructions / declarations `<?...?>` or `<!...>`
      if (input[lt + 1] === '?' || input[lt + 1] === '!') {
        const endDecl = input.indexOf('>', lt + 2)
        if (endDecl === -1) break
        i = endDecl + 1
        continue
      }

      // Find end of tag respecting quoted attribute values
      let j = lt + 1
      let quote: string | null = null
      while (j < len) {
        const ch = input[j]!
        if (quote) {
          if (ch === quote) quote = null
        } else if (ch === '"' || ch === "'") {
          quote = ch
        } else if (ch === '>') {
          break
        } else if (ch === '<') {
          // Nested `<` inside unclosed tag (e.g. `<scr<script>ipt>`) — drop malformed prefix
          break
        }
        j += 1
      }

      if (j >= len) break
      if (input[j] === '<') {
        i = j
        continue
      }

      const rawTagInner = input.slice(lt + 1, j).trim()
      i = j + 1
      if (!rawTagInner) continue

      const isClosing = rawTagInner.startsWith('/')
      const body = isClosing ? rawTagInner.slice(1).trim() : rawTagInner
      const isSelfClosing = !isClosing && body.endsWith('/')
      const cleanBody = isSelfClosing ? body.slice(0, -1).trim() : body

      let nameEnd = 0
      while (nameEnd < cleanBody.length && !/[\s/]/.test(cleanBody[nameEnd]!)) {
        nameEnd += 1
      }
      const tagName = cleanBody.slice(0, nameEnd)
      const lowerTag = tagName.toLowerCase()
      const localTag = lowerTag.includes(':') ? lowerTag.slice(lowerTag.indexOf(':') + 1) : lowerTag

      if (skipUntilCloseTag) {
        if (isClosing && localTag === skipUntilCloseTag) {
          skipUntilCloseTag = null
        }
        continue
      }

      if (!VALID_SVG_TAG_NAME_RE.test(tagName) || SVG_FORBIDDEN_TAGS.has(localTag)) {
        if (!isClosing && !isSelfClosing && SVG_FORBIDDEN_TAGS.has(localTag)) {
          skipUntilCloseTag = localTag
        }
        continue
      }

      if (isClosing) {
        out += `</${tagName}>`
        continue
      }

      const attrs = readTagAttributes(cleanBody.slice(nameEnd))
      if (SVG_SMIL_TAGS.has(localTag)) {
        const targetAttr = attrs.find((a) => a.name.toLowerCase() === 'attributename')
        if (targetAttr) {
          const tLower = targetAttr.value.trim().toLowerCase()
          const tLocal = tLower.includes(':') ? tLower.slice(tLower.indexOf(':') + 1) : tLower
          if (
            tLower.startsWith('on') ||
            tLocal.startsWith('on') ||
            SVG_URI_ATTRS.has(tLower) ||
            SVG_URI_ATTRS.has(tLocal)
          ) {
            if (!isSelfClosing) skipUntilCloseTag = localTag
            continue
          }
        }
      }

      const safeAttrs: string[] = []
      for (const attr of attrs) {
        const aLower = attr.name.toLowerCase()
        const aLocal = aLower.includes(':') ? aLower.slice(aLower.indexOf(':') + 1) : aLower
        if (isDangerousSvgAttrName(aLower)) continue
        if (
          (SVG_URI_ATTRS.has(aLower) || SVG_URI_ATTRS.has(aLocal)) &&
          isDangerousUriValue(attr.value)
        ) {
          continue
        }
        if (
          SVG_SMIL_TAGS.has(localTag) &&
          (aLocal === 'to' || aLocal === 'from' || aLocal === 'values') &&
          isDangerousUriValue(attr.value)
        ) {
          continue
        }
        safeAttrs.push(attr.quoted ? `${attr.name}=${attr.quoted}` : attr.name)
      }

      const attrStr = safeAttrs.length > 0 ? ` ${safeAttrs.join(' ')}` : ''
      out += isSelfClosing ? `<${tagName}${attrStr}/>` : `<${tagName}${attrStr}>`
    }

    return out
  }

  let current = source
  for (let pass = 0; pass < 4; pass += 1) {
    const next = sanitizeOnce(current)
    if (next === current) break
    current = next
  }
  return current
}

/**
 * Sanitizes untrusted SVG markup before temporarily enabling `sandbox="allow-scripts"` for the
 * host-owned inspect bridge: strips `<script>` (including self-closing / nested / trailing-junk
 * forms), active embedding elements, `on*` event handler attributes, dangerous SMIL animations,
 * and `javascript:`/`vbscript:`/`data:text/html` URIs.
 */
export function sanitizeSvgSourceForInspect(source: string): string {
  if (!source) return ''

  if (typeof DOMParser !== 'undefined' && typeof XMLSerializer !== 'undefined') {
    try {
      const parser = new DOMParser()
      const xmlDoc = parser.parseFromString(source, 'image/svg+xml')
      const hasParseError = xmlDoc.getElementsByTagName('parsererror').length > 0
      const rootEl = xmlDoc.documentElement

      if (!hasParseError && rootEl && rootEl.localName.toLowerCase() === 'svg') {
        sanitizeSvgDomSubtree(rootEl)
        return new XMLSerializer().serializeToString(rootEl)
      }

      const htmlDoc = parser.parseFromString(source, 'text/html')
      if (htmlDoc.body) {
        sanitizeSvgDomSubtree(htmlDoc.body)
        return htmlDoc.body.innerHTML
      }
    } catch {
      // Fall through to deterministic tokenizer fallback.
    }
  }

  return sanitizeSvgSourceFallback(source)
}

function createBridgeScriptTag(code: string, options?: BuildSandboxedFrameSrcdocOptions): string {
  let blobUrl: string | null = null
  if (options?.createScriptBlobUrl) {
    blobUrl = options.createScriptBlobUrl(code)
  } else if (
    options?.rewriteInlineScripts &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function'
  ) {
    blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }))
  }
  if (blobUrl) {
    options?.onBlobUrl?.(blobUrl)
    return `<script data-tds-inspect-bridge src="${escapeHtmlAttribute(blobUrl)}"></script>`
  }
  return `<script data-tds-inspect-bridge>${code}</script>`
}

export function getFrameIframeSandbox(
  kind: TdsCanvasFrameKind,
  options?: { inspect?: boolean }
): string {
  if (kind === 'html') return 'allow-scripts allow-forms allow-modals'
  return options?.inspect ? 'allow-scripts' : ''
}

export interface BuildSandboxedFrameSrcdocInspectBridge {
  artboardId: string
  token: string
}

export interface BuildSandboxedFrameSrcdocOptions {
  /** Rewrite inline `<script>` tags to host `blob:` URLs so they run under CoreApp's parent CSP. */
  rewriteInlineScripts?: boolean
  createScriptBlobUrl?: (code: string) => string | null
  onBlobUrl?: (url: string) => void
  /** Optional host-authenticated element-inspection bridge injected only while inspect mode is active. */
  inspectBridge?: BuildSandboxedFrameSrcdocInspectBridge
}

/**
 * Outer-CSP double-sandboxed `srcdoc` builder mirroring `WorkspaceFileViewer`:
 * enforces `default-src 'none'` with zero network exfiltration and opaque origin.
 * Optionally injects a sanitized `<style data-tds-theme-pack>` block inside the
 * sandboxed frame so TDS Theme Pack tokens cascade into HTML and SVG screens,
 * and an authenticated element-inspection bridge when `options.inspectBridge` is set.
 */
export function buildSandboxedFrameSrcdoc(
  source: string,
  kind: TdsCanvasFrameKind,
  extraStyleCss?: string,
  options?: BuildSandboxedFrameSrcdocOptions
): string {
  if (!source) return ''
  const inspectBridge =
    options?.inspectBridge && options.inspectBridge.artboardId && options.inspectBridge.token
      ? options.inspectBridge
      : null
  const safeCss = extraStyleCss ? sanitizeEmbeddedStyleCss(extraStyleCss) : ''
  const styleBlock = safeCss ? `<style data-tds-theme-pack>${safeCss}</style>` : ''
  const sanitizedSvgSource =
    kind === 'svg' && inspectBridge ? sanitizeSvgSourceForInspect(source) : source
  let inner =
    kind === 'svg'
      ? `<!doctype html><meta charset="utf-8">${styleBlock}<body style="margin:0;width:100%;height:100%;display:grid;place-items:center;background:white">${sanitizedSvgSource}</body>`
      : injectStyleBlockIntoHtml(source, styleBlock)
  if (kind === 'html' && options?.rewriteInlineScripts) {
    const rewritten = rewriteInlineScriptsToBlobs(inner, options.createScriptBlobUrl)
    inner = rewritten.html
    if (options.onBlobUrl) {
      for (const url of rewritten.blobUrls) {
        options.onBlobUrl(url)
      }
    }
  }
  let outerRelayTag = ''
  if (inspectBridge) {
    const innerBridgeTag = createBridgeScriptTag(
      buildInspectBridgeInnerScript(inspectBridge.artboardId, inspectBridge.token),
      options
    )
    inner = injectScriptTagIntoHtml(inner, innerBridgeTag)
    outerRelayTag = createBridgeScriptTag(
      buildInspectBridgeOuterRelayScript(inspectBridge.artboardId, inspectBridge.token),
      options
    )
  }
  const innerSandbox = getFrameIframeSandbox(kind, { inspect: Boolean(inspectBridge) })
  return `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${TDS_CANVAS_FRAME_CSP}"><style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:white}iframe{display:block;width:100%;height:100%;border:0}</style><iframe sandbox="${innerSandbox}" srcdoc="${escapeHtmlAttribute(inner)}"></iframe>${outerRelayTag}`
}

/**
 * Formats pending (unresolved) pin notes into a crisp structured prompt referencing
 * each frame's title, device preset, dimensions, and pin coordinates.
 */
export function formatNotesForAiPrompt(
  notes: readonly TdsCanvasNote[],
  frames: readonly TdsCanvasFrame[]
): TdsCanvasSendNotesPayload {
  const frameById = new Map<string, TdsCanvasFrame>(frames.map((frame) => [frame.id, frame]))
  const pending = notes.filter((note) => !note.resolved && note.text.trim().length > 0)
  if (pending.length === 0) {
    return { prompt: '', noteIds: [] }
  }

  const lines: string[] = [
    'Please update the design canvas frames based on these pinned review notes:',
    ''
  ]
  const noteIds: string[] = []

  pending.forEach((note, index) => {
    noteIds.push(note.id)
    const frame = frameById.get(note.frameId)
    const clampedX = Math.max(0, Math.min(1, Number.isFinite(note.xRatio) ? note.xRatio : 0))
    const clampedY = Math.max(0, Math.min(1, Number.isFinite(note.yRatio) ? note.yRatio : 0))
    const pctX = Math.round(clampedX * 100)
    const pctY = Math.round(clampedY * 100)

    if (frame) {
      const preset = getDevicePresetById(frame.deviceId)
      const logical = resolveFrameLogicalSize(frame)
      const pxX = Math.round(clampedX * logical.width)
      const pxY = Math.round(clampedY * logical.height)
      const deviceName = isResponsivePreset(preset) ? 'Responsive' : preset.name
      lines.push(
        `${index + 1}. [${frame.title} — ${deviceName} ${logical.width}×${logical.height} @ (${pctX}%, ${pctY}%) / (${pxX}px, ${pxY}px)] ${note.text.trim()}`
      )
    } else {
      lines.push(`${index + 1}. [Frame ${note.frameId} @ (${pctX}%, ${pctY}%)] ${note.text.trim()}`)
    }
  })

  return {
    prompt: lines.join('\n'),
    noteIds
  }
}
