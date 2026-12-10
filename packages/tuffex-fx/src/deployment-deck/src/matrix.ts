import type { DeploymentDeckStageStatus, DeploymentDeckTone } from './types'

export interface MatrixRgb {
  r: number
  g: number
  b: number
}

export interface MatrixRenderOptions {
  status: DeploymentDeckStageStatus
  tone: DeploymentDeckTone
  accent?: string
  progress?: number
  rows: number
  timeSec: number
  isDark: boolean
  reducedMotion: boolean
}

const TONE_PALETTE_DARK: Record<DeploymentDeckTone, MatrixRgb> = {
  primary: { r: 129, g: 140, b: 248 },
  info: { r: 56, g: 189, b: 248 },
  warning: { r: 251, g: 191, b: 36 },
  success: { r: 52, g: 211, b: 153 },
  danger: { r: 248, g: 113, b: 113 },
  neutral: { r: 161, g: 161, b: 170 },
}

const TONE_PALETTE_LIGHT: Record<DeploymentDeckTone, MatrixRgb> = {
  primary: { r: 79, g: 70, b: 229 },
  info: { r: 2, g: 132, b: 199 },
  warning: { r: 217, g: 119, b: 6 },
  success: { r: 5, g: 150, b: 105 },
  danger: { r: 220, g: 38, b: 38 },
  neutral: { r: 82, g: 82, b: 91 },
}

export function parseHexRgb(hex: string | undefined): MatrixRgb | null {
  if (!hex)
    return null
  const clean = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(clean))
    return null
  const full = clean.length === 3
    ? clean.split('').map(c => c + c).join('')
    : clean
  const num = Number.parseInt(full, 16)
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  }
}

export function resolveStageTone(status: DeploymentDeckStageStatus, tone?: DeploymentDeckTone): DeploymentDeckTone {
  if (status === 'error')
    return 'danger'
  if (status === 'success')
    return tone ?? 'success'
  if (tone)
    return tone
  if (status === 'pending')
    return 'neutral'
  return 'info'
}

export function resolveMatrixColor(tone: DeploymentDeckTone, isDark: boolean, accent?: string): MatrixRgb {
  const custom = parseHexRgb(accent)
  if (custom)
    return custom
  return isDark ? TONE_PALETTE_DARK[tone] : TONE_PALETTE_LIGHT[tone]
}

/** Deterministic pseudo-noise in [0, 1] per grid cell for crisp telemetry shimmer. */
export function cellHash(col: number, row: number): number {
  let h = Math.imul(col + 17, 0x27D4EB2D) ^ Math.imul(row + 31, 0x165667B1)
  h = Math.imul(h ^ (h >>> 15), 0x85EBCA6B)
  h ^= h >>> 13
  return (h >>> 0) / 0xFFFFFFFF
}

/**
 * Pure per-cell intensity computation in [0, 1] for the LED dot matrix.
 * Exported separately so unit tests can assert deterministic waveform invariants.
 */
export function sampleMatrixIntensity(
  col: number,
  row: number,
  cols: number,
  rows: number,
  opts: Pick<MatrixRenderOptions, 'status' | 'progress' | 'timeSec' | 'reducedMotion'>,
): number {
  const nx = cols > 1 ? col / (cols - 1) : 0.5
  const ny = rows > 1 ? row / (rows - 1) : 0.5
  const yCenter = Math.abs(ny - 0.5) * 2
  const noise = cellHash(col, row)

  if (opts.status === 'pending') {
    return 0.08 + noise * 0.06
  }

  if (opts.status === 'error') {
    const band = Math.max(0, 1 - Math.abs(nx - 0.5) * 2.1)
    const diagonal = ((col + row) % 4 === 0) ? 0.35 : 0
    const pulse = opts.reducedMotion ? 0.85 : 0.72 + 0.28 * Math.sin(opts.timeSec * 3.2 - nx * 4)
    return Math.min(1, (0.18 + band * 0.55 + diagonal) * pulse)
  }

  if (opts.status === 'success') {
    const wave = opts.reducedMotion ? 0.9 : 0.78 + 0.22 * Math.sin(nx * 6 - opts.timeSec * 1.4 + row * 0.35)
    const core = Math.max(0.25, 1 - yCenter * 0.45)
    return Math.min(1, (0.35 + core * 0.55) * wave)
  }

  // Running state: progress-bounded or sweeping energy packet across the dot grid
  const t = opts.reducedMotion ? 0.45 : opts.timeSec
  const hasProgress = typeof opts.progress === 'number' && Number.isFinite(opts.progress)
  const clampedProgress = hasProgress ? Math.max(0, Math.min(1, opts.progress!)) : null

  const sweepHead = clampedProgress !== null
    ? clampedProgress
    : ((t * 0.36) % 1.35) - 0.175

  const dist = nx - sweepHead
  const trailWidth = clampedProgress !== null ? 0.26 : 0.28
  const headWidth = 0.09
  const envelope = dist <= 0
    ? Math.exp(-(dist * dist) / (2 * trailWidth * trailWidth))
    : Math.exp(-(dist * dist) / (2 * headWidth * headWidth))

  const harmonic = 0.5 + 0.5 * Math.sin(nx * 14 - t * 4.4 + ny * 3.2)
  const ripple = 0.5 + 0.5 * Math.cos(nx * 22 + t * 2.6 - yCenter * 2.8)
  const verticalBell = Math.max(0.18, 1 - yCenter * 0.68)

  let intensity = envelope * (0.45 + 0.38 * harmonic + 0.17 * ripple) * verticalBell
  if (clampedProgress !== null && nx <= clampedProgress) {
    intensity = Math.max(intensity, (0.28 + 0.22 * harmonic) * verticalBell)
  }
  const sparkle = noise > 0.76 ? 0.16 * envelope : 0
  return Math.max(0.06, Math.min(1, intensity + sparkle))
}

export function renderDeploymentMatrix(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  opts: MatrixRenderOptions,
): void {
  if (width <= 0 || height <= 0)
    return

  ctx.clearRect(0, 0, width, height)

  const rows = Math.max(3, Math.min(16, Math.round(opts.rows)))
  const padX = 8
  const padY = 6
  const innerW = Math.max(1, width - padX * 2)
  const innerH = Math.max(1, height - padY * 2)

  const pitch = innerH / rows
  const cols = Math.max(8, Math.floor(innerW / pitch))
  const stepX = innerW / cols
  const dotSize = Math.max(1.8, Math.min(3.4, pitch * 0.42))
  const radius = dotSize * 0.35

  const rgb = resolveMatrixColor(opts.tone, opts.isDark, opts.accent)
  const baseDotStyle = opts.isDark ? 'rgba(255, 255, 255, 0.075)' : 'rgba(15, 23, 42, 0.08)'

  for (let r = 0; r < rows; r++) {
    const cy = padY + (r + 0.5) * pitch
    for (let c = 0; c < cols; c++) {
      const cx = padX + (c + 0.5) * stepX
      const v = sampleMatrixIntensity(c, r, cols, rows, opts)
      const x = cx - dotSize / 2
      const y = cy - dotSize / 2

      if (v <= 0.12) {
        ctx.fillStyle = baseDotStyle
      }
      else {
        const hot = Math.max(0, (v - 0.72) / 0.28)
        const rr = Math.round(rgb.r + (255 - rgb.r) * hot * (opts.isDark ? 0.62 : 0.22))
        const gg = Math.round(rgb.g + (255 - rgb.g) * hot * (opts.isDark ? 0.62 : 0.22))
        const bb = Math.round(rgb.b + (255 - rgb.b) * hot * (opts.isDark ? 0.62 : 0.22))
        const alpha = Math.min(1, 0.14 + v * (opts.isDark ? 0.86 : 0.82))
        ctx.fillStyle = `rgba(${rr}, ${gg}, ${bb}, ${alpha.toFixed(3)})`
      }

      ctx.beginPath()
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(x, y, dotSize, dotSize, radius)
      }
      else {
        ctx.rect(x, y, dotSize, dotSize)
      }
      ctx.fill()
    }
  }
}

export function formatStageDuration(duration: number | string | undefined): string {
  if (duration === undefined || duration === null || duration === '')
    return ''
  if (typeof duration === 'string')
    return duration
  if (!Number.isFinite(duration))
    return ''
  if (duration < 10)
    return `${Number(duration.toFixed(1))}s`
  return `${Math.round(duration)}s`
}
