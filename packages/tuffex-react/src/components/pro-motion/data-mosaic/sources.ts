import type { DataMosaicField, DataMosaicSource } from './types'
import { hasDocument } from '@talex-touch/tuffex-core'
import { landCoverage } from './land-mask'

/** One frame's sampling context: stage size and cell pitch in CSS px, field time in seconds. */
export interface DataMosaicSampleFrame {
  width: number
  height: number
  cell: number
  time: number
}

/**
 * One sample. `value` (0–1) is the tile's number and sets its size; negative or NaN leaves the
 * cell empty. `tone` (0–1) picks the ramp colour. `rgb` is the sample's own colour as 0xRRGGBB,
 * or -1 when it has none.
 */
export interface DataMosaicSample {
  value: number
  tone: number
  rgb: number
}

export interface DataMosaicSampler {
  /** Set up for a frame, before any `sample` or `anchors` call. */
  begin: (frame: DataMosaicSampleFrame) => void
  /** Sample at a point on the stage, in CSS px. */
  sample: (x: number, y: number, out: DataMosaicSample) => void
  /** Write tracked points as x, y pairs in CSS px, NaN while hidden; return how many were written. */
  anchors: (out: Float32Array) => number
  /** Draw the source itself across the stage, for the left of the divider; false when it cannot. */
  paint?: (ctx: CanvasRenderingContext2D, width: number, height: number) => boolean
}

export interface DataMosaicMediaSampler extends DataMosaicSampler {
  /** Point it at an image or a live source (re-read every frame); null clears it. */
  setSource: (source: CanvasImageSource | null, live: boolean) => void
}

const DEG = Math.PI / 180

export function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value
}

export function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0))
  return t * t * (3 - 2 * t)
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10)
}

/** A fixed shuffle of 0–255, twice over, so every run draws the same field. */
const PERM = (() => {
  const base = Array.from({ length: 256 }, (_, i) => i)
  let seed = 0x2F6B1D35
  for (let i = 255; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    const j = seed % (i + 1)
    const swap = base[i]!
    base[i] = base[j]!
    base[j] = swap
  }
  return Uint8Array.from({ length: 512 }, (_, i) => base[i & 255]!)
})()

function corner(hash: number, x: number, y: number): number {
  switch (hash & 7) {
    case 0: return x + y
    case 1: return y - x
    case 2: return x - y
    case 3: return -x - y
    case 4: return x
    case 5: return -x
    case 6: return y
    default: return -y
  }
}

/** Gradient noise, roughly -1 to 1. */
export function noise2(x: number, y: number): number {
  const xf = Math.floor(x)
  const yf = Math.floor(y)
  const dx = x - xf
  const dy = y - yf
  const xi = xf & 255
  const yi = yf & 255
  const a = PERM[xi]! + yi
  const b = PERM[xi + 1]! + yi
  const u = fade(dx)
  const top = lerp(corner(PERM[a]!, dx, dy), corner(PERM[b]!, dx - 1, dy), u)
  const bottom = lerp(corner(PERM[a + 1]!, dx, dy - 1), corner(PERM[b + 1]!, dx - 1, dy - 1), u)
  return lerp(top, bottom, fade(dy))
}

/** How far fbm spreads around 0.5: layered noise rarely strays past ±0.35, so this fills about 0–1. */
const FBM_SPREAD = 1.45

/** Layered gradient noise centred on 0.5, clamped to 0–1. */
export function fbm(x: number, y: number, octaves = 4): number {
  let sum = 0
  let amp = 1
  let norm = 0
  for (let o = 0; o < octaves; o++) {
    sum += noise2(x, y) * amp
    norm += amp
    amp *= 0.5
    x = x * 2.03 + 19.19
    y = y * 2.03 - 7.73
  }
  return clamp01(0.5 + (sum / norm) * FBM_SPREAD)
}

function lattice(x: number, y: number, z: number): number {
  let h = Math.imul(x, 0x8DA6B343) ^ Math.imul(y, 0xD8163841) ^ Math.imul(z, 0xCB1AB31F)
  h = Math.imul(h ^ (h >>> 15), 0x2C1B3C6D)
  h = Math.imul(h ^ (h >>> 12), 0x297A2D39)
  return ((h ^ (h >>> 15)) >>> 0) / 4294967296
}

/** A stable number in [0, 1) for a pair of integers. */
export function hash2(x: number, y: number): number {
  return lattice(x | 0, y | 0, 0x2F)
}

/** Value noise in 0–1 over 3D space, so a sphere reads it without seams. */
function noise3(x: number, y: number, z: number): number {
  const xi = Math.floor(x)
  const yi = Math.floor(y)
  const zi = Math.floor(z)
  const u = fade(x - xi)
  const v = fade(y - yi)
  const w = fade(z - zi)
  const near = lerp(
    lerp(lattice(xi, yi, zi), lattice(xi + 1, yi, zi), u),
    lerp(lattice(xi, yi + 1, zi), lattice(xi + 1, yi + 1, zi), u),
    v,
  )
  const far = lerp(
    lerp(lattice(xi, yi, zi + 1), lattice(xi + 1, yi, zi + 1), u),
    lerp(lattice(xi, yi + 1, zi + 1), lattice(xi + 1, yi + 1, zi + 1), u),
    v,
  )
  return lerp(near, far, w)
}

function empty(out: DataMosaicSample): void {
  out.value = -1
  out.tone = 0
  out.rgb = -1
}

/** Shared stage geometry: the centre, and half the shorter side as the unit length. */
interface Stage {
  cx: number
  cy: number
  unit: number
}

function measure(stage: Stage, frame: DataMosaicSampleFrame): void {
  stage.cx = frame.width / 2
  stage.cy = frame.height / 2
  stage.unit = Math.max(1, Math.min(frame.width, frame.height) / 2)
}

// --- fluid: a cloud off the left edge whose rim arcs across the stage -----------------------

const FLUID_CENTRE_X = -1
const FLUID_RADIUS = 1.9
/** Marker spots inside the cloud, as offsets from its centre in stage units. */
const FLUID_MARKERS: ReadonlyArray<readonly [number, number]> = [[0.95, -0.35], [0.7, 0.6], [1.3, 0.2], [0.45, -0.95]]

function createFluid(): DataMosaicSampler {
  const stage: Stage = { cx: 0, cy: 0, unit: 1 }
  let t = 0
  let mx = 0
  let my = 0
  return {
    begin(frame) {
      measure(stage, frame)
      t = frame.time
      mx = FLUID_CENTRE_X + 0.08 * Math.sin(t * 0.13)
      my = 0.05 + 0.06 * Math.cos(t * 0.11)
    },
    sample(x, y, out) {
      const u = (x - stage.cx) / stage.unit
      const v = (y - stage.cy) / stage.unit
      const dx = u - mx
      const dy = v - my
      const r = Math.hypot(dx, dy) || 1e-6
      // The rim wobbles with noise read around a circle, so it has no seam.
      const rim = FLUID_RADIUS * (0.9 + 0.2 * (fbm((dx / r) * 1.4 + t * 0.05, (dy / r) * 1.4 - t * 0.04, 3) - 0.5))
      const body = smoothstep(-0.02, 0.3, 1 - r / rim)
      if (body <= 0) {
        empty(out)
        return
      }
      const wu = u + 0.4 * (fbm(u * 1.5 + t * 0.06, v * 1.5, 3) - 0.5)
      const wv = v + 0.4 * (fbm(u * 1.5 + 5.2, v * 1.5 - t * 0.05, 3) - 0.5)
      const hue = fbm(wu * 1.3 + 9.1, wv * 1.3 - t * 0.04)
      const grain = fbm(wu * 3.1, wv * 3.1 + t * 0.07, 3)
      out.tone = clamp01(0.1 + body * (0.22 + 0.68 * hue))
      out.value = clamp01(body * (0.5 + 0.38 * hue + 0.14 * (grain - 0.5)))
      out.rgb = -1
    },
    anchors(out) {
      const n = Math.min(FLUID_MARKERS.length, out.length >> 1)
      for (let k = 0; k < n; k++) {
        const [ox, oy] = FLUID_MARKERS[k]!
        out[k * 2] = stage.cx + (mx + ox) * stage.unit
        out[k * 2 + 1] = stage.cy + (my + oy) * stage.unit
      }
      return n
    },
  }
}

// --- globe: land turning inside a still ring --------------------------------------------------

/** Outer edge of the ring, in stage units. */
const GLOBE_RADIUS = 0.82
/** How far the north pole leans toward the viewer (about 20°). */
const GLOBE_TILT = 0.35
/** Spin in radians per second of field time. */
const GLOBE_SPIN = 0.32
/** Inland points the markers ride on, as latitude and longitude in degrees; the first faces front at t = 0. */
const GLOBE_MARKERS: ReadonlyArray<readonly [number, number]> = [
  [48, 10],
  [35, 105],
  [39, -98],
  [8, 22],
  [-12, -55],
  [22, 79],
  [-25, 134],
  [60, 95],
]

function createGlobe(): DataMosaicSampler {
  const stage: Stage = { cx: 0, cy: 0, unit: 1 }
  const cosTilt = Math.cos(GLOBE_TILT)
  const sinTilt = Math.sin(GLOBE_TILT)
  let ringInner = 0
  let sphere = 1
  let cosSpin = 1
  let sinSpin = 0
  return {
    begin(frame) {
      measure(stage, frame)
      const pitch = frame.cell / stage.unit
      // About two tiles of ring, never more than a third of the radius, so large tiles still leave a globe.
      ringInner = GLOBE_RADIUS - Math.min(2.2 * pitch, GLOBE_RADIUS / 3)
      sphere = ringInner - Math.min(0.6 * pitch, 0.08)
      const spin = GLOBE_SPIN * frame.time - GLOBE_MARKERS[0]![1] * DEG
      cosSpin = Math.cos(spin)
      sinSpin = Math.sin(spin)
    },
    sample(x, y, out) {
      const u = (x - stage.cx) / stage.unit
      const v = (y - stage.cy) / stage.unit
      const r = Math.hypot(u, v)
      out.rgb = -1
      if (r > GLOBE_RADIUS || (r >= sphere && r < ringInner)) {
        empty(out)
        return
      }
      if (r >= ringInner) {
        // The ring stands still while the globe turns inside it.
        const du = u / r
        const dv = v / r
        if (fbm(du * 2.2 + 31.7, dv * 2.2 - 4.1, 2) < 0.16) {
          empty(out)
          return
        }
        out.value = clamp01(0.08 + 0.9 * fbm(du * 3.4 + (r - ringInner) * 4, dv * 3.4, 3))
        out.tone = out.value
        return
      }
      // Lift the point onto the sphere, then undo the tilt and the spin to find the ground under it.
      const px = u / sphere
      const py = -v / sphere
      const pz = Math.sqrt(Math.max(0, 1 - px * px - py * py))
      const sy = py * cosTilt + pz * sinTilt
      const sz = pz * cosTilt - py * sinTilt
      const wx = px * cosSpin - sz * sinSpin
      const wz = sz * cosSpin + px * sinSpin
      const lat = Math.asin(Math.max(-1, Math.min(1, sy))) / DEG
      const lon = Math.atan2(wx, wz) / DEG
      const land = landCoverage(lat, lon)
      if (land > 0.45) {
        const relief = 0.65 * noise3(wx * 2.6 + 5, sy * 2.6, wz * 2.6) + 0.35 * noise3(wx * 6.5, sy * 6.5 + 3, wz * 6.5)
        const coast = 0.75 + 0.25 * smoothstep(0.45, 1, land)
        out.value = clamp01((0.16 + 0.83 * clamp01(0.5 + (relief - 0.5) * 2.2)) * coast)
        out.tone = out.value
        return
      }
      const cellX = Math.floor(lon / 4)
      const cellY = Math.floor(lat / 4)
      if (hash2(cellX, cellY) > 0.86) {
        out.value = 0.05 + 0.18 * hash2(cellX + 101, cellY)
        out.tone = out.value
        return
      }
      empty(out)
    },
    anchors(out) {
      const n = Math.min(GLOBE_MARKERS.length, out.length >> 1)
      for (let k = 0; k < n; k++) {
        const [lat, lon] = GLOBE_MARKERS[k]!
        const wx = Math.cos(lat * DEG) * Math.sin(lon * DEG)
        const wy = Math.sin(lat * DEG)
        const wz = Math.cos(lat * DEG) * Math.cos(lon * DEG)
        const sx = wx * cosSpin + wz * sinSpin
        const sz = wz * cosSpin - wx * sinSpin
        const screenY = wy * cosTilt - sz * sinTilt
        const depth = wy * sinTilt + sz * cosTilt
        const visible = depth > 0.25
        out[k * 2] = visible ? stage.cx + sx * sphere * stage.unit : Number.NaN
        out[k * 2 + 1] = visible ? stage.cy - screenY * sphere * stage.unit : Number.NaN
      }
      return n
    },
  }
}

// --- bloom: a flowering branch, swaying -------------------------------------------------------

/** Stems as cubic Béziers, base first, in composition units (the drawing spans about ±0.85 × ±1.4). */
const BLOOM_STEMS: ReadonlyArray<readonly number[]> = [
  [0.18, 1.45, 0.12, 0.9, -0.15, 0.2, -0.05, -0.55],
  [-0.02, 0.05, 0.2, -0.15, 0.38, -0.55, 0.5, -0.9],
  [0, 0.55, -0.2, 0.5, -0.45, 0.35, -0.55, 0.05],
  [0.1, 0.95, 0.22, 0.85, 0.35, 0.75, 0.45, 0.6],
  [0.12, 1.15, -0.05, 1.1, -0.3, 1.05, -0.45, 0.95],
]
/** Flower heads: centre x, centre y, radius, petal rotation. */
const BLOOM_HEADS: ReadonlyArray<readonly [number, number, number, number]> = [
  [-0.05, -0.78, 0.45, 0.3],
  [0.52, -1.05, 0.3, 1.1],
  [-0.58, -0.08, 0.32, 2],
  [0.47, 0.5, 0.17, 0.7],
  [-0.5, 0.88, 0.14, 0.2],
]
const STEM_STEPS = 16

/** Every stem flattened to line segments: x0, y0, x1, y1 per segment. */
const BLOOM_SEGMENTS = (() => {
  const out = new Float32Array(BLOOM_STEMS.length * STEM_STEPS * 4)
  let o = 0
  for (const s of BLOOM_STEMS) {
    const at = (t: number, i: number) => {
      const m = 1 - t
      return m * m * m * s[i]! + 3 * m * m * t * s[i + 2]! + 3 * m * t * t * s[i + 4]! + t * t * t * s[i + 6]!
    }
    for (let k = 0; k < STEM_STEPS; k++) {
      out[o++] = at(k / STEM_STEPS, 0)
      out[o++] = at(k / STEM_STEPS, 1)
      out[o++] = at((k + 1) / STEM_STEPS, 0)
      out[o++] = at((k + 1) / STEM_STEPS, 1)
    }
  }
  return out
})()

function stemDistance(u: number, v: number): number {
  let best = Infinity
  for (let i = 0; i < BLOOM_SEGMENTS.length; i += 4) {
    const ax = BLOOM_SEGMENTS[i]!
    const ay = BLOOM_SEGMENTS[i + 1]!
    const bx = BLOOM_SEGMENTS[i + 2]! - ax
    const by = BLOOM_SEGMENTS[i + 3]! - ay
    const t = clamp01(((u - ax) * bx + (v - ay) * by) / (bx * bx + by * by || 1))
    const d = Math.hypot(u - ax - bx * t, v - ay - by * t)
    if (d < best)
      best = d
  }
  return best
}

function createBloom(): DataMosaicSampler {
  let cx = 0
  let cy = 0
  let unit = 1
  let cell = 1
  let t = 0
  /** How far the branch leans at height `v`: the tips sway, the base holds. */
  const sway = (v: number) => 0.035 * Math.sin(t * 0.7 + v * 1.3) * clamp01((1.45 - v) / 2.9)
  return {
    begin(frame) {
      cx = frame.width / 2
      cy = frame.height / 2
      unit = Math.max(1, Math.min(frame.width / 1.8, frame.height / 2.9))
      cell = frame.cell
      t = frame.time
    },
    sample(x, y, out) {
      const v = (y - cy) / unit
      const u = (x - cx) / unit - sway(v)
      let value = -1
      if (stemDistance(u, v) < (0.55 * cell) / unit)
        value = 0.28 + 0.2 * fbm(u * 8, v * 8, 2)
      let near = false
      for (let k = 0; k < BLOOM_HEADS.length; k++) {
        const [hx, hy, radius, turn] = BLOOM_HEADS[k]!
        const dx = u - hx
        const dy = v - hy
        const d = Math.hypot(dx, dy)
        const breath = radius * (1 + 0.035 * Math.sin(t * 0.9 + k * 1.7))
        if (d > breath * 1.4)
          continue
        near = true
        const reach = breath * (0.62 + 0.38 * Math.abs(Math.cos(2.5 * (Math.atan2(dy, dx) - turn))))
        if (d >= reach)
          continue
        let petal = (1 - d / reach) ** 0.5 * (0.8 + 0.4 * (fbm(u * 4 + k * 7.3, v * 4, 3) - 0.5))
        if (fbm(u * 6.5 - k * 3.1, v * 6.5 + 2, 2) < 0.3)
          petal *= 0.35
        value = Math.max(value, petal)
      }
      if (value < 0 && near) {
        // Loose pollen around the heads, pinned to the cell grid so it does not shimmer.
        const seed = hash2(Math.floor(x / cell), Math.floor(y / cell))
        if (seed > 0.8)
          value = 0.06 + 0.6 * (seed - 0.8)
      }
      if (value < 0) {
        empty(out)
        return
      }
      out.value = clamp01(value)
      out.tone = out.value
      out.rgb = -1
    },
    anchors(out) {
      const n = Math.min(BLOOM_HEADS.length, out.length >> 1)
      for (let k = 0; k < n; k++) {
        const [hx, hy] = BLOOM_HEADS[k]!
        out[k * 2] = cx + (hx + sway(hy)) * unit
        out[k * 2 + 1] = cy + hy * unit
      }
      return n
    },
  }
}

/** A built-in field. Each call returns a fresh sampler. */
export function createSourceSampler(source: DataMosaicSource): DataMosaicSampler {
  return source === 'globe' ? createGlobe() : source === 'bloom' ? createBloom() : createFluid()
}

/** A sampler over a `field` function. */
export function createFieldSampler(field: DataMosaicField): DataMosaicSampler {
  let width = 1
  let height = 1
  let t = 0
  return {
    begin(frame) {
      width = Math.max(1, frame.width)
      height = Math.max(1, frame.height)
      t = frame.time
    },
    sample(x, y, out) {
      const value = Number(field(x / width, y / height, t))
      out.value = value
      out.tone = value > 0 ? Math.min(1, value) : 0
      out.rgb = -1
    },
    anchors: () => 0,
  }
}

function intrinsicSize(source: CanvasImageSource): { width: number, height: number } | null {
  const s = source as unknown as Record<string, unknown>
  const pick = (width: unknown, height: unknown) =>
    typeof width === 'number' && typeof height === 'number' && width > 0 && height > 0 ? { width, height } : null
  if ('videoWidth' in s)
    return pick(s.videoWidth, s.videoHeight)
  if ('naturalWidth' in s)
    return pick(s.naturalWidth, s.naturalHeight)
  if ('displayWidth' in s)
    return pick(s.displayWidth, s.displayHeight)
  return pick(s.width, s.height)
}

/**
 * Samples an image or a live source, scaled to cover the stage. The pixels are read through a
 * small canvas at twice the tile grid, once for an image and every frame for a live source.
 * `onUnreadable` hears when the browser refuses to hand the pixels over (a cross-origin source).
 */
export function createMediaSampler(onUnreadable: () => void): DataMosaicMediaSampler {
  let source: CanvasImageSource | null = null
  let live = false
  let stale = true
  let unreadable = false
  let canvas: HTMLCanvasElement | null = null
  let reader: CanvasRenderingContext2D | null = null
  let pixels: Uint8ClampedArray | null = null
  let gridW = 0
  let gridH = 0
  let width = 1
  let height = 1
  const crop = { x: 0, y: 0, w: 0, h: 0 }

  /** The part of the source that covers the stage, centred. */
  function fitCrop(): boolean {
    const size = source ? intrinsicSize(source) : null
    if (!size)
      return false
    const scale = Math.max(width / size.width, height / size.height)
    crop.w = width / scale
    crop.h = height / scale
    crop.x = (size.width - crop.w) / 2
    crop.y = (size.height - crop.h) / 2
    return true
  }

  function read(): void {
    pixels = null
    if (!source || unreadable || !fitCrop() || !hasDocument())
      return
    canvas ??= document.createElement('canvas')
    reader ??= canvas.getContext('2d', { willReadFrequently: true })
    if (!reader)
      return
    if (canvas.width !== gridW)
      canvas.width = gridW
    if (canvas.height !== gridH)
      canvas.height = gridH
    try {
      reader.clearRect(0, 0, gridW, gridH)
      reader.drawImage(source, crop.x, crop.y, crop.w, crop.h, 0, 0, gridW, gridH)
      pixels = reader.getImageData(0, 0, gridW, gridH).data
      stale = false
    }
    catch (error) {
      // A tainted canvas refuses for good; anything else (a source not ready yet) is tried next frame.
      if ((error as { name?: unknown } | null)?.name === 'SecurityError') {
        unreadable = true
        onUnreadable()
      }
    }
  }

  return {
    setSource(next, isLive) {
      source = next
      live = isLive
      stale = true
      unreadable = false
      pixels = null
    },
    begin(frame) {
      width = Math.max(1, frame.width)
      height = Math.max(1, frame.height)
      const w = Math.max(1, Math.ceil((width / frame.cell) * 2))
      const h = Math.max(1, Math.ceil((height / frame.cell) * 2))
      if (w !== gridW || h !== gridH) {
        gridW = w
        gridH = h
        stale = true
      }
      if (stale || live)
        read()
    },
    sample(x, y, out) {
      if (!pixels) {
        empty(out)
        return
      }
      // Average the 2×2 block around the point: the grid is twice the tile pitch.
      const gx = Math.max(0, Math.min(gridW - 2, Math.floor((x / width) * gridW - 0.5)))
      const gy = Math.max(0, Math.min(gridH - 2, Math.floor((y / height) * gridH - 0.5)))
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      for (let j = 0; j < 2; j++) {
        for (let i = 0; i < 2; i++) {
          const o = (Math.min(gridH - 1, gy + j) * gridW + Math.min(gridW - 1, gx + i)) * 4
          r += pixels[o]!
          g += pixels[o + 1]!
          b += pixels[o + 2]!
          a += pixels[o + 3]!
        }
      }
      r /= 4
      g /= 4
      b /= 4
      const value = ((0.2126 * r + 0.7152 * g + 0.0722 * b) / 255) * (a / 1020)
      out.value = value
      out.tone = value
      out.rgb = (Math.round(r) << 16) | (Math.round(g) << 8) | Math.round(b)
    },
    anchors: () => 0,
    paint(ctx, w, h) {
      width = Math.max(1, w)
      height = Math.max(1, h)
      if (!source || !fitCrop())
        return false
      try {
        ctx.drawImage(source, crop.x, crop.y, crop.w, crop.h, 0, 0, width, height)
        return true
      }
      catch {
        return false
      }
    },
  }
}
