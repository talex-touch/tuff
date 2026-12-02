import type { DataMosaicRamp } from './palettes'
import type { DataMosaicSample, DataMosaicSampler } from './sources'
import type { DataMosaicDigits, DataMosaicLayout } from './types'
import { hasDocument } from '@talex-touch/tuffex-core'
import { DARK_INK, LIGHT_INK, RAMP_STEPS, swatch, swatchDarkInk, swatchFill } from './palettes'
import { clamp01, hash2, smoothstep } from './sources'

/** Most marker tiles a mosaic draws. */
export const MAX_ACCENTS = 8
/** Smallest tile side that carries digits, CSS px. */
export const MIN_DIGIT_SIDE = 14
/** Value range above the threshold over which a tile fades in. */
const FADE = 0.12
/** Adaptive layout: a 2×2 run merges when its values sit within this of each other. */
const MERGE_SPREAD = 0.07
/** Adaptive layout: a cell splits into quarters when a neighbour differs from it by more than this. */
const SPLIT_STEP = 0.2
/** Adaptive layout: smallest quarter tile worth splitting into, CSS px. */
const MIN_QUARTER = 5
/** Digits show once a tile has grown, or shrunk, to at least this share of its full side. */
const DIGIT_SCALE = 0.86
/** Digit size as a share of the tile side; 100 is set at `HUNDRED_SCALE` of that to fit. */
const DIGIT_FONT = 0.52
const HUNDRED_SCALE = 0.8
const ATLAS_COLUMNS = 11
/** Cell value behind the divider, kept apart from empty (-1) so it never reads as an edge. */
const BEHIND = -2
const GROW_S = 1.8
const SHRINK_S = 1.1
const GONE_S = 0.4

/** One frame's settings. Lengths are CSS px. */
export interface DataMosaicFrame {
  width: number
  height: number
  /** Device pixels per CSS px. */
  dpr: number
  /** Field time, s. */
  time: number
  /** Intro and cycle progress, 0–1: tiles grow in from the centre as it rises. */
  reveal: number
  cell: number
  gap: number
  tileRadius: number
  digits: DataMosaicDigits
  layout: DataMosaicLayout
  shrink: number
  threshold: number
  accents: number
  /** Divider position, 0–1; negative for none. */
  split: number
  ramp: DataMosaicRamp
  /** Colour each tile with its sample's own colour, where it has one. */
  sourceColours: boolean
  accentFill: string
  accentDarkInk: boolean
  inkFill: string
  inkDarkInk: boolean
  fontFamily: string
}

interface DigitAtlas {
  canvas: HTMLCanvasElement
  /** Square slot per number, device px. */
  slot: number
}

interface FieldPreview {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D
  image: ImageData
}

/** Buffers reused from frame to frame; a frame allocates nothing once the grid size settles. */
export interface DataMosaicRuntime {
  cols: number
  rows: number
  pitch: number
  originX: number
  originY: number
  value: Float32Array
  tone: Float32Array
  rgb: Int32Array
  /** Reveal progress per cell, 0–1. */
  grow: Float32Array
  /** Marker index per cell, -1 for none. */
  accent: Int8Array
  merged: Uint8Array
  anchors: Float32Array
  sample: DataMosaicSample
  atlases: Map<string, DigitAtlas | null>
  atlasFamily: string
  preview: FieldPreview | null
}

export function createDataMosaicRuntime(): DataMosaicRuntime {
  return {
    cols: 0,
    rows: 0,
    pitch: 0,
    originX: 0,
    originY: 0,
    value: new Float32Array(0),
    tone: new Float32Array(0),
    rgb: new Int32Array(0),
    grow: new Float32Array(0),
    accent: new Int8Array(0),
    merged: new Uint8Array(0),
    anchors: new Float32Array(MAX_ACCENTS * 2),
    sample: { value: 0, tone: 0, rgb: -1 },
    atlases: new Map(),
    atlasFamily: '',
    preview: null,
  }
}

/** Fit whole cells into the stage, centred. Buffers are reallocated only when the cell count changes. */
export function layoutDataMosaicGrid(rt: DataMosaicRuntime, width: number, height: number, cell: number): void {
  const cols = Math.max(1, Math.floor(width / cell))
  const rows = Math.max(1, Math.floor(height / cell))
  rt.pitch = cell
  rt.originX = (width - cols * cell) / 2
  rt.originY = (height - rows * cell) / 2
  const size = cols * rows
  if (size !== rt.value.length) {
    rt.value = new Float32Array(size)
    rt.tone = new Float32Array(size)
    rt.rgb = new Int32Array(size)
    rt.grow = new Float32Array(size)
    rt.accent = new Int8Array(size)
    rt.merged = new Uint8Array(size)
  }
  rt.cols = cols
  rt.rows = rows
}

/** Reveal progress `elapsed` seconds in: grow, hold, and with a cycle, shrink away and grow again. */
export function dataMosaicReveal(elapsed: number, intro: boolean, cycle: number): number {
  if (!(cycle > 0))
    return intro ? clamp01(elapsed / GROW_S) : 1
  const period = Math.max(cycle, GROW_S + SHRINK_S + GONE_S + 0.5)
  let t = elapsed % period
  if (!intro && elapsed < period)
    t = Math.max(t, GROW_S)
  if (t < GROW_S)
    return t / GROW_S
  const shrinkAt = period - SHRINK_S - GONE_S
  if (t < shrinkAt)
    return 1
  return t < shrinkAt + SHRINK_S ? 1 - (t - shrinkAt) / SHRINK_S : 0
}

function sampleCells(rt: DataMosaicRuntime, sampler: DataMosaicSampler, f: DataMosaicFrame, splitX: number): void {
  const { cols, rows, pitch, originX, originY, value, tone, rgb, grow, accent } = rt
  const s = rt.sample
  const midX = f.width / 2
  const midY = f.height / 2
  const reach = Math.hypot(midX, midY) || 1
  // Overshoot so the last cells finish growing before the reveal does.
  const reveal = clamp01(f.reveal) * 1.12
  for (let r = 0; r < rows; r++) {
    const y = originY + (r + 0.5) * pitch
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      const x = originX + (c + 0.5) * pitch
      accent[i] = -1
      if (x < splitX) {
        value[i] = BEHIND
        continue
      }
      sampler.sample(x, y, s)
      value[i] = s.value >= 0 ? Math.min(1, s.value) : -1
      tone[i] = s.tone
      rgb[i] = s.rgb
      if (reveal >= 1.12) {
        grow[i] = 1
      }
      else {
        // Cells start from the centre outward, loosened by a per-cell offset.
        const start = 0.12 + 0.88 * (0.6 * Math.hypot(x - midX, y - midY) / reach + 0.4 * hash2(c, r))
        grow[i] = smoothstep(start - 0.12, start, reveal)
      }
    }
  }
}

function markAccents(rt: DataMosaicRuntime, sampler: DataMosaicSampler, f: DataMosaicFrame): void {
  const wanted = Math.min(MAX_ACCENTS, Math.floor(f.accents))
  if (wanted <= 0)
    return
  const n = Math.min(wanted, sampler.anchors(rt.anchors))
  for (let k = 0; k < n; k++) {
    const x = rt.anchors[k * 2]!
    const y = rt.anchors[k * 2 + 1]!
    if (!Number.isFinite(x) || !Number.isFinite(y))
      continue
    const c = Math.floor((x - rt.originX) / rt.pitch)
    const r = Math.floor((y - rt.originY) / rt.pitch)
    if (c < 0 || r < 0 || c >= rt.cols || r >= rt.rows)
      continue
    const i = r * rt.cols + c
    if (rt.value[i]! >= f.threshold && rt.accent[i]! < 0)
      rt.accent[i] = k
  }
}

function coloursClose(a: number, b: number, c: number, d: number): boolean {
  for (let shift = 0; shift <= 16; shift += 8) {
    const w = (a >> shift) & 255
    const x = (b >> shift) & 255
    const y = (c >> shift) & 255
    const z = (d >> shift) & 255
    if (Math.max(w, x, y, z) - Math.min(w, x, y, z) > 48)
      return false
  }
  return true
}

function averageRgb(a: number, b: number, c: number, d: number): number {
  if (a < 0 || b < 0 || c < 0 || d < 0)
    return -1
  const mean = (shift: number) => Math.round((((a >> shift) & 255) + ((b >> shift) & 255) + ((c >> shift) & 255) + ((d >> shift) & 255)) / 4)
  return (mean(16) << 16) | (mean(8) << 8) | mean(0)
}

function canMerge(rt: DataMosaicRuntime, f: DataMosaicFrame, a: number, b: number, c: number, d: number): boolean {
  const { value, tone, rgb, accent } = rt
  const lo = Math.min(value[a]!, value[b]!, value[c]!, value[d]!)
  if (lo < f.threshold || Math.max(value[a]!, value[b]!, value[c]!, value[d]!) - lo > MERGE_SPREAD)
    return false
  if (accent[a]! >= 0 || accent[b]! >= 0 || accent[c]! >= 0 || accent[d]! >= 0)
    return false
  if (Math.max(tone[a]!, tone[b]!, tone[c]!, tone[d]!) - Math.min(tone[a]!, tone[b]!, tone[c]!, tone[d]!) > MERGE_SPREAD * 1.5)
    return false
  return !f.sourceColours || rgb[a]! < 0 || coloursClose(rgb[a]!, rgb[b]!, rgb[c]!, rgb[d]!)
}

/** A neighbour that differs by more than a step; empty counts as 0, behind the divider not at all. */
function isSteep(rt: DataMosaicRuntime, c: number, r: number): boolean {
  const i = r * rt.cols + c
  const v = rt.value[i]!
  const differs = (j: number) => {
    const n = rt.value[j]!
    return n !== BEHIND && Math.abs(v - Math.max(0, n)) > SPLIT_STEP
  }
  return (c > 0 && differs(i - 1))
    || (c + 1 < rt.cols && differs(i + 1))
    || (r > 0 && differs(i - rt.cols))
    || (r + 1 < rt.rows && differs(i + rt.cols))
}

function buildDigitAtlas(fontPx: number, ink: string, vertical: boolean, family: string): DigitAtlas | null {
  if (!hasDocument())
    return null
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return null
  const font = (px: number) => `600 ${px}px ${family}`
  const hundredPx = Math.max(5, Math.round(fontPx * HUNDRED_SCALE))
  ctx.font = font(fontPx)
  const pair = ctx.measureText('88')
  const ascent = pair.actualBoundingBoxAscent || fontPx * 0.72
  const descent = pair.actualBoundingBoxDescent || 0
  ctx.font = font(hundredPx)
  const slot = Math.ceil(Math.max(pair.width, ctx.measureText('100').width, ascent + descent) + 2)
  // Resizing clears the context, so the drawing state is set after it.
  canvas.width = ATLAS_COLUMNS * slot
  canvas.height = Math.ceil(101 / ATLAS_COLUMNS) * slot
  ctx.fillStyle = ink
  ctx.textAlign = 'center'
  ctx.textBaseline = 'alphabetic'
  for (let n = 0; n <= 100; n++) {
    const px = n === 100 ? hundredPx : fontPx
    ctx.font = font(px)
    ctx.save()
    ctx.translate((n % ATLAS_COLUMNS) * slot + slot / 2, Math.floor(n / ATLAS_COLUMNS) * slot + slot / 2)
    if (vertical)
      ctx.rotate(Math.PI / 2)
    // Figures have no descenders: centre their own box rather than the em box.
    ctx.fillText(String(n), 0, ((ascent - descent) / 2) * (px / fontPx))
    ctx.restore()
  }
  return { canvas, slot }
}

function digitAtlas(rt: DataMosaicRuntime, f: DataMosaicFrame, full: number, darkInk: boolean): DigitAtlas | null {
  if (rt.atlasFamily !== f.fontFamily) {
    rt.atlases.clear()
    rt.atlasFamily = f.fontFamily
  }
  const fontPx = Math.max(6, Math.round(full * DIGIT_FONT * f.dpr))
  const vertical = f.digits === 'vertical'
  const key = `${fontPx}|${darkInk ? 1 : 0}|${vertical ? 1 : 0}`
  let atlas = rt.atlases.get(key)
  if (atlas === undefined) {
    if (rt.atlases.size >= 12)
      rt.atlases.clear()
    atlas = buildDigitAtlas(fontPx, darkInk ? DARK_INK : LIGHT_INK, vertical, f.fontFamily)
    rt.atlases.set(key, atlas)
  }
  return atlas
}

/** Forget the cached digit sprites, e.g. once web fonts finish loading. */
export function resetDataMosaicDigits(rt: DataMosaicRuntime): void {
  rt.atlases.clear()
}

/** Draw one tile in the square slot at (x, y); true when it drew anything. */
function drawTile(
  ctx: CanvasRenderingContext2D,
  rt: DataMosaicRuntime,
  f: DataMosaicFrame,
  x: number,
  y: number,
  slot: number,
  value: number,
  tone: number,
  rgb: number,
  grow: number,
  marker: number,
): boolean {
  const full = slot - f.gap
  const alpha = marker >= 0 ? 1 : clamp01((value - f.threshold) / FADE)
  const scale = (marker >= 0 ? 1 : 1 - f.shrink * (1 - smoothstep(f.threshold, f.threshold + 0.45, value))) * grow
  const side = full * scale
  if (side < 0.75 || alpha * grow <= 0.02)
    return false
  let fill: string
  let darkInk: boolean
  if (marker === 0) {
    fill = f.accentFill
    darkInk = f.accentDarkInk
  }
  else if (marker > 0) {
    fill = f.inkFill
    darkInk = f.inkDarkInk
  }
  else if (f.sourceColours && rgb >= 0) {
    const key = swatch(rgb)
    fill = swatchFill(key)
    darkInk = swatchDarkInk(key)
  }
  else {
    const step = Math.round(clamp01(tone) * (RAMP_STEPS - 1))
    fill = f.ramp.fills[step]!
    darkInk = f.ramp.darkInk[step] === 1
  }
  const cx = x + slot / 2
  const cy = y + slot / 2
  const half = side / 2
  const radius = Math.min(f.tileRadius, half)
  ctx.globalAlpha = alpha * clamp01(grow * 2)
  ctx.fillStyle = fill
  ctx.beginPath()
  if (radius > 0.25 && typeof ctx.roundRect === 'function')
    ctx.roundRect(cx - half, cy - half, side, side, radius)
  else
    ctx.rect(cx - half, cy - half, side, side)
  ctx.fill()
  if (f.digits === 'none' || scale < DIGIT_SCALE || full < MIN_DIGIT_SIDE)
    return true
  const atlas = digitAtlas(rt, f, full, darkInk)
  if (!atlas)
    return true
  const n = marker > 0 ? 100 : Math.round(clamp01(value) * 100)
  const size = (atlas.slot / f.dpr) * scale
  // Snap the sprite to device pixels so the figures stay crisp.
  const dx = Math.round((cx - size / 2) * f.dpr) / f.dpr
  const dy = Math.round((cy - size / 2) * f.dpr) / f.dpr
  ctx.drawImage(atlas.canvas, (n % ATLAS_COLUMNS) * atlas.slot, Math.floor(n / ATLAS_COLUMNS) * atlas.slot, atlas.slot, atlas.slot, dx, dy, size, size)
  return true
}

function drawQuarters(
  ctx: CanvasRenderingContext2D,
  rt: DataMosaicRuntime,
  sampler: DataMosaicSampler,
  f: DataMosaicFrame,
  x: number,
  y: number,
  grow: number,
  splitX: number,
): number {
  const half = rt.pitch / 2
  const s = rt.sample
  let drawn = 0
  for (let q = 0; q < 4; q++) {
    const qx = x + (q & 1) * half
    const qy = y + (q >> 1) * half
    if (qx + half / 2 < splitX)
      continue
    sampler.sample(qx + half / 2, qy + half / 2, s)
    if (s.value >= f.threshold && drawTile(ctx, rt, f, qx, qy, half, Math.min(1, s.value), s.tone, s.rgb, grow, -1))
      drawn++
  }
  return drawn
}

function drawTiles(ctx: CanvasRenderingContext2D, rt: DataMosaicRuntime, sampler: DataMosaicSampler, f: DataMosaicFrame, splitX: number): number {
  const { cols, rows, pitch, originX, originY, value, tone, rgb, grow, accent, merged } = rt
  const adaptive = f.layout === 'adaptive'
  let drawn = 0
  merged.fill(0)
  if (adaptive) {
    for (let r = 0; r + 1 < rows; r += 2) {
      for (let c = 0; c + 1 < cols; c += 2) {
        const a = r * cols + c
        const b = a + 1
        const d = a + cols
        const e = d + 1
        if (!canMerge(rt, f, a, b, d, e))
          continue
        merged[a] = merged[b] = merged[d] = merged[e] = 1
        const mean = (buffer: Float32Array) => (buffer[a]! + buffer[b]! + buffer[d]! + buffer[e]!) / 4
        if (drawTile(ctx, rt, f, originX + c * pitch, originY + r * pitch, pitch * 2, mean(value), mean(tone), averageRgb(rgb[a]!, rgb[b]!, rgb[d]!, rgb[e]!), mean(grow), -1))
          drawn++
      }
    }
  }
  const quarters = adaptive && pitch / 2 - f.gap >= MIN_QUARTER
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c
      const v = value[i]!
      if (merged[i] || v < f.threshold)
        continue
      const x = originX + c * pitch
      const y = originY + r * pitch
      if (quarters && accent[i]! < 0 && isSteep(rt, c, r))
        drawn += drawQuarters(ctx, rt, sampler, f, x, y, grow[i]!, splitX)
      else if (drawTile(ctx, rt, f, x, y, pitch, v, tone[i]!, rgb[i]!, grow[i]!, accent[i]!))
        drawn++
    }
  }
  return drawn
}

/** The field itself at half-cell resolution, smoothed up: what the tiles quantise. */
function paintField(ctx: CanvasRenderingContext2D, rt: DataMosaicRuntime, sampler: DataMosaicSampler, f: DataMosaicFrame, splitX: number): void {
  if (!hasDocument())
    return
  const step = rt.pitch / 2
  const w = Math.max(1, Math.ceil(splitX / step))
  const h = Math.max(1, Math.ceil(f.height / step))
  let preview = rt.preview
  if (!preview || preview.image.width !== w || preview.image.height !== h) {
    const canvas = preview?.canvas ?? document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const previewCtx = canvas.getContext('2d')
    if (!previewCtx)
      return
    preview = { canvas, ctx: previewCtx, image: previewCtx.createImageData(w, h) }
    rt.preview = preview
  }
  const data = preview.image.data
  const s = rt.sample
  for (let py = 0; py < h; py++) {
    for (let px = 0; px < w; px++) {
      sampler.sample((px + 0.5) * step, (py + 0.5) * step, s)
      const o = (py * w + px) * 4
      const colour = f.sourceColours && s.rgb >= 0 ? s.rgb : f.ramp.rgb[Math.round(clamp01(s.tone) * (RAMP_STEPS - 1))]!
      data[o] = (colour >> 16) & 255
      data[o + 1] = (colour >> 8) & 255
      data[o + 2] = colour & 255
      data[o + 3] = s.value >= f.threshold ? Math.round(clamp01((s.value - f.threshold) / FADE) * 255) : 0
    }
  }
  preview.ctx.putImageData(preview.image, 0, 0)
  ctx.imageSmoothingEnabled = true
  ctx.drawImage(preview.canvas, 0, 0, w, h, 0, 0, w * step, h * step)
}

/**
 * Sample the field over the grid and draw one frame; returns the tiles drawn. Left of the divider
 * it draws the source as it is: the image itself, or the field sampled finely.
 */
export function renderDataMosaicFrame(ctx: CanvasRenderingContext2D, rt: DataMosaicRuntime, sampler: DataMosaicSampler, f: DataMosaicFrame): number {
  layoutDataMosaicGrid(rt, f.width, f.height, f.cell)
  sampler.begin({ width: f.width, height: f.height, cell: rt.pitch, time: f.time })
  const splitX = f.split >= 0 ? clamp01(f.split) * f.width : -1
  sampleCells(rt, sampler, f, splitX)
  markAccents(rt, sampler, f)
  ctx.setTransform(f.dpr, 0, 0, f.dpr, 0, 0)
  ctx.globalAlpha = 1
  ctx.clearRect(0, 0, f.width, f.height)
  if (splitX > 0) {
    ctx.save()
    ctx.beginPath()
    ctx.rect(0, 0, splitX, f.height)
    ctx.clip()
    if (!sampler.paint?.(ctx, f.width, f.height))
      paintField(ctx, rt, sampler, f, splitX)
    ctx.restore()
  }
  const drawn = drawTiles(ctx, rt, sampler, f, splitX)
  ctx.globalAlpha = 1
  return drawn
}
