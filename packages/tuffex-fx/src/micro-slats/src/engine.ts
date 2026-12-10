import type { MicroSlatsPreset } from './types'

export interface SlatRgb {
  r: number
  g: number
  b: number
}

export interface MicroSlatsPresetConfig {
  scale: number
  speed: number
  direction: number
  chop: number
  stretch: number
  glint: number
  contrast: number
  perspective: number
  fog: number
}

export const MICRO_SLATS_PRESETS: Record<MicroSlatsPreset, MicroSlatsPresetConfig> = {
  swell: {
    scale: 1.5,
    speed: 0.6,
    direction: 250,
    chop: 0.55,
    stretch: 0.08,
    glint: 0.7,
    contrast: 1.25,
    perspective: 0.55,
    fog: 0.55,
  },
  tide: {
    scale: 2.15,
    speed: 0.42,
    direction: 270,
    chop: 0.28,
    stretch: 0.12,
    glint: 0.52,
    contrast: 1.05,
    perspective: 0.45,
    fog: 0.42,
  },
  storm: {
    scale: 1.05,
    speed: 1.15,
    direction: 232,
    chop: 0.85,
    stretch: 0.34,
    glint: 0.92,
    contrast: 1.55,
    perspective: 0.65,
    fog: 0.58,
  },
  signal: {
    scale: 1.35,
    speed: 0.85,
    direction: 180,
    chop: 0.45,
    stretch: 0.62,
    glint: 0.65,
    contrast: 1.35,
    perspective: 0,
    fog: 0,
  },
}

export interface SlatTrailPoint {
  x: number
  y: number
  age: number
  ttl: number
}

export interface MicroSlatsFrameConfig {
  color: SlatRgb
  glintColor: SlatRgb
  slatWidth: number
  slatHeight: number
  gap: number
  roundness: number
  scale: number
  direction: number
  chop: number
  stretch: number
  glint: number
  contrast: number
  perspective: number
  fog: number
  cursorStrength: number
  cursorSize: number
  trailPoints: SlatTrailPoint[]
  reducedMotion: boolean
}

export function parseSlatHex(hex: string | undefined, fallback: SlatRgb): SlatRgb {
  if (!hex)
    return fallback
  const clean = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(clean))
    return fallback
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean
  const n = Number.parseInt(full, 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

/**
 * Evaluates normalized wave height in [0, 1] at world coordinates (wx, wy).
 */
export function sampleSlatWave(
  wx: number,
  wy: number,
  timeSec: number,
  directionDeg: number,
  scale: number,
  chop: number,
): number {
  const rad = (directionDeg * Math.PI) / 180
  const dx = Math.cos(rad)
  const dy = Math.sin(rad)
  const invScale = 1 / Math.max(0.35, scale)

  const p1 = (wx * dx + wy * dy) * 3.8 * invScale - timeSec * 2.1
  const p2 = (wx * (dx * 0.72 - dy * 0.69) + wy * (dy * 0.72 + dx * 0.69)) * 6.4 * invScale - timeSec * 1.45
  const p3 = (wx * -dy + wy * dx) * 2.4 * invScale + timeSec * 0.85

  const raw = 0.52 * Math.sin(p1) + 0.31 * Math.sin(p2 + 0.7 * Math.cos(p3)) + 0.17 * Math.cos(p3 * 1.4 - timeSec)
  const norm = Math.max(0, Math.min(1, raw * 0.5 + 0.5))

  // Chop sharpens crests and widens troughs
  const exp = 1 + Math.max(0, Math.min(1, chop)) * 1.75
  return norm ** exp
}

export function renderMicroSlats(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  cfg: MicroSlatsFrameConfig,
  timeSec: number,
): void {
  if (width <= 0 || height <= 0)
    return

  ctx.clearRect(0, 0, width, height)

  const sw = Math.max(3, Math.min(40, cfg.slatWidth))
  const sh = Math.max(6, Math.min(80, cfg.slatHeight))
  const gap = Math.max(1, Math.min(24, cfg.gap))
  const pitchX = sw + gap
  const pitchY = sh + gap
  const cols = Math.max(2, Math.floor((width + gap) / pitchX))
  const rows = Math.max(2, Math.floor((height + gap) / pitchY))
  const offsetX = (width - (cols * pitchX - gap)) * 0.5
  const offsetY = (height - (rows * pitchY - gap)) * 0.5

  const t = cfg.reducedMotion ? 0.5 : timeSec
  const persp = Math.max(0, Math.min(1, cfg.perspective))
  const fogAmp = Math.max(0, Math.min(1, cfg.fog))
  const stretchAmp = Math.max(0, Math.min(1, cfg.stretch))
  const glintAmp = Math.max(0, Math.min(1.4, cfg.glint))
  const contrast = Math.max(0.4, Math.min(2.5, cfg.contrast))
  const roundness = Math.max(0, Math.min(1, cfg.roundness))
  const wakeR = Math.max(12, cfg.cursorSize)
  const wakeRSq = wakeR * wakeR
  const hasWake = cfg.cursorStrength > 0.01 && cfg.trailPoints.length > 0

  const base = cfg.color
  const glint = cfg.glintColor

  for (let row = 0; row < rows; row++) {
    const rowFrac = rows > 1 ? row / (rows - 1) : 1 // 0 at top/horizon, 1 at bottom/foreground
    // Depth mapping in world space: rows near top compress further into distance when perspective > 0
    const depthFactor = 1 - persp * 0.72 * (1 - rowFrac)
    const worldY = (rowFrac - 0.5) * (1 + persp * 1.45 / Math.max(0.28, depthFactor))
    const fogFactor = 1 - fogAmp * (1 - rowFrac) ** 1.35 * 0.82
    const yBase = offsetY + row * pitchY

    for (let col = 0; col < cols; col++) {
      const colFrac = cols > 1 ? col / (cols - 1) : 0.5
      const worldX = (colFrac - 0.5) * (width / Math.max(1, height)) / Math.max(0.32, depthFactor)
      const xBase = offsetX + col * pitchX
      const cx = xBase + sw * 0.5
      const cy = yBase + sh * 0.5

      let wave = sampleSlatWave(worldX, worldY, t, cfg.direction, cfg.scale, cfg.chop)

      // Cursor wake & glowing trail boost
      let wakeEnergy = 0
      if (hasWake) {
        for (let i = 0; i < cfg.trailPoints.length; i++) {
          const pt = cfg.trailPoints[i]!
          const dx = cx - pt.x
          const dy = cy - pt.y
          const dSq = dx * dx + dy * dy
          if (dSq < wakeRSq * 2.25) {
            const falloff = Math.exp(-dSq / (wakeRSq * 0.65))
            const life = Math.max(0, 1 - pt.age / Math.max(0.1, pt.ttl))
            wakeEnergy = Math.max(wakeEnergy, falloff * life * cfg.cursorStrength)
          }
        }
      }

      wave = Math.max(0, Math.min(1, wave + wakeEnergy * 0.55))
      const contrasted = Math.max(0, Math.min(1, (wave - 0.5) * contrast + 0.5))
      const luminance = (0.14 + contrasted * 0.86) * fogFactor

      // Glint highlight on wave crests & cursor wake
      const crestGlint = Math.max(0, Math.min(1, Math.max(0, (contrasted - 0.58) / 0.42) * glintAmp + wakeEnergy * 0.75))

      const rr = Math.round(base.r + (glint.r - base.r) * crestGlint)
      const gg = Math.round(base.g + (glint.g - base.g) * crestGlint)
      const bb = Math.round(base.b + (glint.b - base.b) * crestGlint)
      const alpha = Math.max(0.08, Math.min(1, luminance))

      const drawH = sh * (1 - stretchAmp * 0.68 * (1 - wave))
      const drawW = sw * (0.86 + 0.14 * depthFactor)
      const drawX = cx - drawW * 0.5
      const drawY = cy - drawH * 0.5
      const rPx = Math.min(drawW, drawH) * 0.5 * roundness

      ctx.fillStyle = `rgba(${rr}, ${gg}, ${bb}, ${alpha.toFixed(3)})`
      ctx.beginPath()
      if (rPx > 0.25 && typeof ctx.roundRect === 'function') {
        ctx.roundRect(drawX, drawY, drawW, drawH, rPx)
      }
      else {
        ctx.rect(drawX, drawY, drawW, drawH)
      }
      ctx.fill()
    }
  }
}
