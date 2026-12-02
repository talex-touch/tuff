import type { GradientAsciiClickEffect, GradientAsciiPreset, GradientAsciiShape } from './types'

export interface RgbColor {
  r: number
  g: number
  b: number
}

export interface AsciiRipple {
  x: number
  y: number
  age: number
  duration: number
  mode: Exclude<GradientAsciiClickEffect, 'none'>
}

export interface GradientAsciiFrameOptions {
  colors: RgbColor[]
  shape: GradientAsciiShape
  characters: string
  cellSize: number
  density: number
  glyphOpacity: number
  gradientOpacity: number
  glow: number
  flicker: number
  softness: number
  scale: number
  flow: number
  grain: number
  scrambleRadius: number
  pointer: { x: number, y: number, active: boolean }
  ripples: AsciiRipple[]
  timeSec: number
  isDark: boolean
  reducedMotion: boolean
}

export const GRADIENT_ASCII_PRESETS: Record<GradientAsciiPreset, string[]> = {
  atmosphere: ['#1e3fd8', '#38bdf8', '#a5d8ff', '#f6f8ff'],
  aurora: ['#0f766e', '#10b981', '#6ee7b7', '#ecfdf5'],
  ember: ['#9a3412', '#ea580c', '#fb923c', '#ffedd5'],
  violet: ['#4c1d95', '#7c3aed', '#c084fc', '#faf5ff'],
  mono: ['#27272a', '#71717a', '#d4d4d8', '#fafafa'],
}

export function parseColorList(colors: string[] | undefined, preset: GradientAsciiPreset): RgbColor[] {
  const source = colors && colors.length >= 2 ? colors : GRADIENT_ASCII_PRESETS[preset]
  const parsed: RgbColor[] = []
  for (const hex of source) {
    const clean = hex.trim().replace(/^#/, '')
    if (!/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(clean))
      continue
    const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean
    const n = Number.parseInt(full, 16)
    parsed.push({ r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 })
  }
  if (parsed.length >= 2)
    return parsed
  return [
    { r: 30, g: 63, b: 216 },
    { r: 56, g: 189, b: 248 },
    { r: 246, g: 248, b: 255 },
  ]
}

export function sampleRamp(colors: RgbColor[], t: number): RgbColor {
  const clamped = Math.max(0, Math.min(1, t))
  const last = colors.length - 1
  if (last <= 0)
    return colors[0] ?? { r: 255, g: 255, b: 255 }
  const scaled = clamped * last
  const idx = Math.min(last - 1, Math.floor(scaled))
  const frac = scaled - idx
  const a = colors[idx]!
  const b = colors[idx + 1]!
  return {
    r: Math.round(a.r + (b.r - a.r) * frac),
    g: Math.round(a.g + (b.g - a.g) * frac),
    b: Math.round(a.b + (b.b - a.b) * frac),
  }
}

export function hash2d(x: number, y: number, seed = 0): number {
  let h = Math.imul(x + 374761393, 668265263) ^ Math.imul(y + 1274126177, 2246822519) ^ Math.imul(seed + 1, 3266489917)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  h ^= h >>> 16
  return (h >>> 0) / 0xFFFFFFFF
}

/**
 * Evaluates the normalized atmospheric light field in [0, 1] at UV coordinates (u, v) in [0, 1].
 */
export function sampleAsciiField(
  u: number,
  v: number,
  shape: GradientAsciiShape,
  timeSec: number,
  scale: number,
  softness: number,
  flow: number,
): number {
  const s = Math.max(0.4, Math.min(2.5, scale))
  const soft = 0.14 + Math.max(0, Math.min(1, softness)) * 0.42
  const drift = Math.max(0, Math.min(2, flow))
  const cx = (u - 0.5) / s
  const cy = (v - 0.5) / s

  const waveA = Math.sin(u * 4.2 + timeSec * 0.72 + Math.cos(v * 3.1 - timeSec * 0.44)) * 0.08 * drift
  const waveB = Math.cos(u * 6.5 - timeSec * 0.55 + v * 2.4) * 0.045 * drift
  const wav = waveA + waveB

  let value = 0
  if (shape === 'horizon') {
    // Luminous arc rising above a dark curved planetary horizon near the lower third
    const curveY = 0.68 + cx * cx * 0.58 + wav * 0.7
    const dist = v - curveY
    if (dist > 0.04) {
      value = Math.exp(-((dist - 0.04) * (dist - 0.04)) / (soft * soft * 0.14)) * 0.32
    }
    else {
      const above = Math.max(0, -dist)
      value = Math.exp(-(above * above) / (soft * soft * 0.92)) * (0.85 + 0.15 * Math.cos(cx * 2.6))
    }
  }
  else if (shape === 'pinch') {
    // Band of light pinched tightly near the center and flaring toward both horizontal edges
    const bandHalf = 0.07 + Math.abs(cx) * 0.34
    const dy = Math.abs((v - 0.5) + wav * 0.85)
    value = Math.exp(-(dy * dy) / (bandHalf * bandHalf * (0.65 + soft * 1.6)))
  }
  else if (shape === 'rise') {
    // Soft upward radiance billowing from the bottom edge
    const depth = 1 - v + wav * 0.65
    const lateral = 0.78 + 0.22 * Math.cos((cx + wav * 0.4) * 3.2)
    value = Math.exp(-(depth * depth) / (soft * soft * 1.45)) * lateral
  }
  else {
    // Eclipse: luminous corona hugging a dark inner disc
    const r = Math.hypot(cx * 1.15, cy * 1.15)
    const ringRadius = 0.26 + wav * 0.22
    const delta = r - ringRadius
    if (delta < 0) {
      value = Math.exp(-(delta * delta) / (soft * soft * 0.05)) * 0.38
    }
    else {
      value = Math.exp(-(delta * delta) / (soft * soft * 0.38)) * (0.9 + 0.1 * Math.sin(Math.atan2(cy, cx) * 3 + timeSec))
    }
  }

  return Math.max(0, Math.min(1, value))
}

export function renderGradientAscii(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  opts: GradientAsciiFrameOptions,
): void {
  if (width <= 0 || height <= 0)
    return

  ctx.clearRect(0, 0, width, height)

  const anchor = opts.colors[0] ?? { r: 30, g: 63, b: 216 }
  if (opts.isDark) {
    const bg = ctx.createLinearGradient(0, 0, 0, height)
    bg.addColorStop(0, `rgb(${Math.round(4 + anchor.r * 0.05)}, ${Math.round(6 + anchor.g * 0.05)}, ${Math.round(13 + anchor.b * 0.07)})`)
    bg.addColorStop(1, `rgb(${Math.round(6 + anchor.r * 0.07)}, ${Math.round(8 + anchor.g * 0.07)}, ${Math.round(16 + anchor.b * 0.1)})`)
    ctx.fillStyle = bg
    ctx.fillRect(0, 0, width, height)
  }
  else {
    ctx.fillStyle = `rgb(${Math.round(244 + anchor.r * 0.03)}, ${Math.round(246 + anchor.g * 0.03)}, ${Math.round(250 + anchor.b * 0.02)})`
    ctx.fillRect(0, 0, width, height)
  }

  const cellH = Math.max(10, Math.min(40, Math.round(opts.cellSize)))
  const cellW = Math.max(7, Math.round(cellH * 0.64))
  const cols = Math.max(4, Math.ceil(width / cellW))
  const rows = Math.max(4, Math.ceil(height / cellH))
  const chars = opts.characters.length > 0 ? opts.characters : ' .:-=+xX0S8#@'
  const t = opts.reducedMotion ? 0 : opts.timeSec
  const scrambleR = Math.max(0.01, opts.scrambleRadius)
  const minDim = Math.max(1, Math.min(width, height))

  // Pass 1: Smooth radial atmospheric wash behind the ASCII glyph grid (zero boxy seams)
  if (opts.gradientOpacity > 0.01) {
    const gCols = Math.max(6, Math.min(20, Math.round(width / 46)))
    const gRows = Math.max(4, Math.min(12, Math.round(height / 36)))
    const stepX = width / gCols
    const stepY = height / gRows
    const puffR = Math.hypot(stepX, stepY) * 1.15
    for (let gr = 0; gr < gRows; gr++) {
      const cy = (gr + 0.5) * stepY
      const v = cy / height
      for (let gc = 0; gc < gCols; gc++) {
        const cx = (gc + 0.5) * stepX
        const u = cx / width
        const lum = sampleAsciiField(u, v, opts.shape, t, opts.scale, opts.softness, opts.flow)
        if (lum < 0.04)
          continue
        const rgb = sampleRamp(opts.colors, opts.isDark ? lum : Math.max(0, 0.72 - lum * 0.52))
        const alpha = Math.min(0.85, lum * opts.gradientOpacity * (opts.isDark ? 0.44 : 0.24))
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, puffR)
        grad.addColorStop(0, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha.toFixed(3)})`)
        grad.addColorStop(1, `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0)`)
        ctx.fillStyle = grad
        ctx.fillRect(cx - puffR, cy - puffR, puffR * 2, puffR * 2)
      }
    }
  }

  // Pass 2: Crisp monospace ASCII glyphs + hover scramble + click ripples
  ctx.font = `500 ${Math.round(cellH * 0.84)}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'

  const flickerStep = Math.floor(t * 7)
  const scrambleStep = Math.floor(t * 18)
  const useGlow = opts.glow > 0.02 && !opts.reducedMotion

  for (let r = 0; r < rows; r++) {
    const cy = (r + 0.5) * cellH
    const v = cy / height
    for (let c = 0; c < cols; c++) {
      const cx = (c + 0.5) * cellW
      const u = cx / width

      let lum = sampleAsciiField(u, v, opts.shape, t, opts.scale, opts.softness, opts.flow)

      // Click wave / burst boost
      let scrambleBoost = 0
      for (const rip of opts.ripples) {
        const dist = Math.hypot(cx - rip.x, cy - rip.y) / minDim
        const progress = rip.age / rip.duration
        if (rip.mode === 'wave') {
          const ringDist = Math.abs(dist - progress * 0.95)
          if (ringDist < 0.1) {
            const k = (1 - ringDist / 0.1) * (1 - progress)
            lum = Math.min(1, lum + k * 0.48)
            scrambleBoost = Math.max(scrambleBoost, k)
          }
        }
        else {
          const reach = 0.08 + progress * 0.42
          if (dist < reach) {
            const k = (1 - dist / reach) * (1 - progress)
            lum = Math.min(1, lum + k * 0.6)
            scrambleBoost = Math.max(scrambleBoost, k)
          }
        }
      }

      // Pointer scramble zone
      if (opts.pointer.active) {
        const pDist = Math.hypot(cx - opts.pointer.x, cy - opts.pointer.y) / minDim
        if (pDist < scrambleR) {
          const proximity = 1 - pDist / scrambleR
          lum = Math.min(1, lum + proximity * 0.36)
          scrambleBoost = Math.max(scrambleBoost, proximity)
        }
      }

      // Film grain micro-variation
      if (opts.grain > 0.005) {
        const gNoise = (hash2d(c, r, flickerStep) - 0.5) * opts.grain * 1.8
        lum = Math.max(0, Math.min(1, lum + gNoise))
      }

      // Density gate: brighter areas populate first
      const cellRank = hash2d(c, r, 11)
      const threshold = 1 - Math.max(0, Math.min(1, opts.density))
      if (lum < 0.05 || (lum + (1 - cellRank) * 0.35) < threshold * 0.95)
        continue

      // Pick glyph index along brightness ramp (+ subtle flicker / cursor scramble)
      let charIdx = Math.floor(lum * (chars.length - 1))
      if (opts.flicker > 0.01 && !opts.reducedMotion) {
        const fRoll = hash2d(c, r, flickerStep + 97)
        if (fRoll < opts.flicker * 0.35) {
          charIdx += fRoll < opts.flicker * 0.175 ? 1 : -1
        }
      }
      if (scrambleBoost > 0.08) {
        const sRoll = hash2d(c, r, scrambleStep + 313)
        charIdx = Math.floor(sRoll * (chars.length - 1)) + 1
      }
      charIdx = Math.max(0, Math.min(chars.length - 1, charIdx))
      const glyph = chars[charIdx] ?? ' '
      if (glyph === ' ')
        continue

      const rgb = sampleRamp(opts.colors, opts.isDark ? Math.min(1, lum + scrambleBoost * 0.25) : Math.max(0, 0.72 - lum * 0.58))
      const alpha = Math.min(1, (0.28 + lum * 0.72) * opts.glyphOpacity)
      if (!opts.isDark) {
        const rr = Math.round(rgb.r * 0.58)
        const gg = Math.round(rgb.g * 0.58)
        const bb = Math.round(rgb.b * 0.58)
        ctx.fillStyle = `rgba(${rr}, ${gg}, ${bb}, ${alpha.toFixed(3)})`
      }
      else {
        ctx.fillStyle = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${alpha.toFixed(3)})`
      }

      if (useGlow && lum > 0.55) {
        ctx.shadowColor = `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${(opts.glow * 0.55).toFixed(2)})`
        ctx.shadowBlur = Math.round(8 * opts.glow)
      }
      else if (ctx.shadowBlur !== 0) {
        ctx.shadowBlur = 0
      }

      ctx.fillText(glyph, cx, cy)
    }
  }

  ctx.shadowBlur = 0
}
