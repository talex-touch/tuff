import type {
  CrystalizedBallMotion,
  CrystalizedBallParticleShape,
  CrystalizedBallPreset,
} from './types'

export interface BallRgb {
  r: number
  g: number
  b: number
}

export interface CrystalizedBallPresetConfig {
  color: string
  strands: number
  crackle: number
  flares: number
  glow: number
  haze: number
  sparks: number
  particleCount: number
  fill: number
  motion: CrystalizedBallMotion
  particleShape: CrystalizedBallParticleShape
  depth: number
  twinkle: number
  sway: number
}

export const CRYSTALIZED_BALL_PRESETS: Record<CrystalizedBallPreset, CrystalizedBallPresetConfig> = {
  plasma: {
    color: '#f25bd0',
    strands: 6,
    crackle: 0.85,
    flares: 0.65,
    glow: 0.9,
    haze: 0.7,
    sparks: 0.6,
    particleCount: 2800,
    fill: 0.52,
    motion: 'rise',
    particleShape: 'square',
    depth: 0.6,
    twinkle: 0.55,
    sway: 0.5,
  },
  aurora: {
    color: '#34d399',
    strands: 5,
    crackle: 0.55,
    flares: 0.7,
    glow: 0.85,
    haze: 0.75,
    sparks: 0.35,
    particleCount: 2400,
    fill: 0.68,
    motion: 'drift',
    particleShape: 'circle',
    depth: 0.7,
    twinkle: 0.6,
    sway: 0.75,
  },
  nebula: {
    color: '#a855f7',
    strands: 7,
    crackle: 0.75,
    flares: 0.8,
    glow: 1,
    haze: 0.85,
    sparks: 0.55,
    particleCount: 3200,
    fill: 0.62,
    motion: 'orbit',
    particleShape: 'square',
    depth: 0.75,
    twinkle: 0.65,
    sway: 0.6,
  },
  ember: {
    color: '#fb923c',
    strands: 5,
    crackle: 0.95,
    flares: 0.85,
    glow: 0.95,
    haze: 0.6,
    sparks: 0.75,
    particleCount: 2600,
    fill: 0.45,
    motion: 'rise',
    particleShape: 'spark',
    depth: 0.55,
    twinkle: 0.7,
    sway: 0.65,
  },
  frost: {
    color: '#38bdf8',
    strands: 4,
    crackle: 0.45,
    flares: 0.5,
    glow: 0.8,
    haze: 0.65,
    sparks: 0.4,
    particleCount: 2200,
    fill: 0.72,
    motion: 'fall',
    particleShape: 'circle',
    depth: 0.65,
    twinkle: 0.5,
    sway: 0.45,
  },
  solar: {
    color: '#facc15',
    strands: 6,
    crackle: 0.9,
    flares: 1,
    glow: 1.05,
    haze: 0.7,
    sparks: 0.8,
    particleCount: 3000,
    fill: 0.55,
    motion: 'rise',
    particleShape: 'spark',
    depth: 0.6,
    twinkle: 0.65,
    sway: 0.55,
  },
  eclipse: {
    color: '#e4e4e7',
    strands: 4,
    crackle: 0.6,
    flares: 0.6,
    glow: 0.75,
    haze: 0.5,
    sparks: 0.45,
    particleCount: 2000,
    fill: 0.4,
    motion: 'orbit',
    particleShape: 'square',
    depth: 0.7,
    twinkle: 0.45,
    sway: 0.35,
  },
  abyss: {
    color: '#3b82f6',
    strands: 5,
    crackle: 0.65,
    flares: 0.55,
    glow: 0.85,
    haze: 0.8,
    sparks: 0.5,
    particleCount: 2600,
    fill: 0.58,
    motion: 'drift',
    particleShape: 'circle',
    depth: 0.8,
    twinkle: 0.55,
    sway: 0.6,
  },
}

export interface DustPool {
  count: number
  /** Normalized position within unit disc (-1..1) */
  x: Float32Array
  y: Float32Array
  /** Depth layer in [-1, 1] */
  z: Float32Array
  /** Velocity impulse from pointer swirl */
  vx: Float32Array
  vy: Float32Array
  /** Per-particle phase & size seed */
  phase: Float32Array
  size: Float32Array
}

export interface CrystalizedBallFrameConfig {
  color: BallRgb
  isDark: boolean
  size: number
  strands: number
  crackle: number
  flares: number
  glow: number
  haze: number
  sparks: number
  fill: number
  motion: CrystalizedBallMotion
  particleShape: CrystalizedBallParticleShape
  depth: number
  twinkle: number
  speed: number
  dustSpeed: number
  sway: number
  hoverStrength: number
  pointer: { nx: number, ny: number, vx: number, vy: number, active: boolean }
  reducedMotion: boolean
}

export function parseBallHex(hex: string | undefined, fallback: string): BallRgb {
  const raw = (hex || fallback).trim().replace(/^#/, '')
  const clean = /^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(raw) ? raw : fallback.replace(/^#/, '')
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean
  const n = Number.parseInt(full, 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

function seededRand(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

export function createDustPool(requestedCount: number, fill: number): DustPool {
  // Cap at 4200 rendered particles so Canvas 2D holds 60fps across retina displays
  const count = Math.max(120, Math.min(4200, Math.round(requestedCount)))
  const x = new Float32Array(count)
  const y = new Float32Array(count)
  const z = new Float32Array(count)
  const vx = new Float32Array(count)
  const vy = new Float32Array(count)
  const phase = new Float32Array(count)
  const size = new Float32Array(count)
  const rand = seededRand(0x51A7C0DE + count)
  const clampedFill = Math.max(0.12, Math.min(1, fill))

  for (let i = 0; i < count; i++) {
    // Pool dust toward the lower hemisphere when fill is small; full sphere as fill -> 1
    const angle = rand() * Math.PI * 2
    const radius = Math.sqrt(rand()) * 0.96
    let px = Math.cos(angle) * radius
    let py = Math.sin(angle) * radius

    // Bias vertical distribution downward proportional to (1 - fill)
    const poolBias = 1 - clampedFill
    if (poolBias > 0.02) {
      const biasPower = 1 + poolBias * 2.2
      const u = rand() ** biasPower
      py = 1 - u * (0.42 + clampedFill * 1.56)
      const maxX = Math.sqrt(Math.max(0.01, 0.94 - py * py))
      px = (rand() * 2 - 1) * maxX * (0.45 + 0.55 * Math.sqrt(rand()))
    }

    x[i] = px
    y[i] = py
    z[i] = rand() * 2 - 1
    vx[i] = 0
    vy[i] = 0
    phase[i] = rand() * Math.PI * 2
    size[i] = 0.65 + rand() * 1.35
  }

  return { count, x, y, z, vx, vy, phase, size }
}

export function stepDustPool(pool: DustPool, dt: number, cfg: CrystalizedBallFrameConfig, timeSec: number): void {
  if (dt <= 0 || cfg.reducedMotion)
    return
  const speed = cfg.dustSpeed * 0.16
  const sway = cfg.sway * 0.14
  const fill = Math.max(0.12, Math.min(1, cfg.fill))
  const topBound = 1 - (0.46 + fill * 1.48)
  const hover = cfg.hoverStrength
  const pointerActive = cfg.pointer.active && hover > 0.01
  const pxTarget = cfg.pointer.nx
  const pyTarget = cfg.pointer.ny
  const pvx = cfg.pointer.vx
  const pvy = cfg.pointer.vy
  const damping = Math.exp(-dt * 3.8)

  for (let i = 0; i < pool.count; i++) {
    let x = pool.x[i]!
    let y = pool.y[i]!
    const z = pool.z[i]!
    let vx = pool.vx[i]!
    let vy = pool.vy[i]!
    const ph = pool.phase[i]!
    const depthScale = 0.65 + (z * 0.5 + 0.5) * (0.35 + cfg.depth * 0.45)

    if (cfg.motion === 'rise') {
      y -= dt * speed * depthScale
      x += Math.sin(timeSec * 1.15 + ph + y * 3.2) * dt * sway
      if (y < topBound) {
        y = 0.94 - (i % 13) * 0.015
        const maxX = Math.sqrt(Math.max(0.02, 0.92 - y * y))
        x = Math.sin(ph * 17.3 + timeSec) * maxX * 0.85
      }
    }
    else if (cfg.motion === 'fall') {
      y += dt * speed * depthScale
      x += Math.cos(timeSec * 0.95 + ph + y * 2.8) * dt * sway
      if (y > 0.95) {
        y = Math.max(-0.92, topBound)
        const maxX = Math.sqrt(Math.max(0.02, 0.92 - y * y))
        x = Math.cos(ph * 13.7 + timeSec) * maxX * 0.85
      }
    }
    else if (cfg.motion === 'orbit') {
      const ang = dt * speed * 1.8 * depthScale
      const ca = Math.cos(ang)
      const sa = Math.sin(ang)
      const nx = x * ca - y * sa
      const ny = x * sa + y * ca
      x = nx
      y = ny
    }
    else {
      // drift
      x += Math.sin(timeSec * 0.9 + ph + y * 2.4) * dt * speed * 1.4
      y += Math.cos(timeSec * 0.85 + ph * 1.3 + x * 2.4) * dt * speed * 1.4
    }

    if (pointerActive) {
      const dx = x - pxTarget
      const dy = y - pyTarget
      const distSq = dx * dx + dy * dy
      const radiusSq = 0.46 * 0.46
      if (distSq < radiusSq && distSq > 0.0001) {
        const dist = Math.sqrt(distSq)
        const falloff = (1 - dist / 0.46) * hover
        // Tangential vortex swirl + slight radial wake
        const tx = -dy / dist
        const ty = dx / dist
        vx += (tx * 0.95 + pvx * 0.45 + (dx / dist) * 0.28) * falloff * dt * 2.8
        vy += (ty * 0.95 + pvy * 0.45 + (dy / dist) * 0.28) * falloff * dt * 2.8
      }
    }

    x += vx * dt
    y += vy * dt
    vx *= damping
    vy *= damping

    // Keep inside glass sphere wall with soft bounce
    const rSq = x * x + y * y
    if (rSq > 0.94 * 0.94) {
      const r = Math.sqrt(rSq)
      const scaleBack = 0.935 / r
      x *= scaleBack
      y *= scaleBack
      vx *= -0.35
      vy *= -0.35
    }

    pool.x[i] = x
    pool.y[i] = y
    pool.vx[i] = vx
    pool.vy[i] = vy
  }
}

export function renderCrystalizedBall(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  pool: DustPool,
  cfg: CrystalizedBallFrameConfig,
  timeSec: number,
): void {
  if (width <= 0 || height <= 0)
    return

  ctx.clearRect(0, 0, width, height)

  const cx = width * 0.5
  const cy = height * 0.5
  const minSide = Math.min(width, height)
  const radius = Math.max(24, minSide * Math.max(0.25, Math.min(0.92, cfg.size)) * 0.5)
  const { r, g, b } = cfg.color
  const t = cfg.reducedMotion ? 0.6 : timeSec * cfg.speed

  // 1. Outer atmospheric rim halo + travelling flares
  const glowStrength = Math.max(0, Math.min(1.5, cfg.glow))
  if (glowStrength > 0.02) {
    const outerR = radius * (1.28 + glowStrength * 0.14)
    const halo = ctx.createRadialGradient(cx, cy, radius * 0.72, cx, cy, outerR)
    halo.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0)`)
    halo.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, ${(0.24 * glowStrength * (cfg.isDark ? 1 : 0.62)).toFixed(3)})`)
    halo.addColorStop(0.76, `rgba(${r}, ${g}, ${b}, ${(0.12 * glowStrength * (cfg.isDark ? 1 : 0.45)).toFixed(3)})`)
    halo.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)
    ctx.fillStyle = halo
    ctx.beginPath()
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2)
    ctx.fill()
  }

  // Travelling solar flares around the perimeter
  if (cfg.flares > 0.02) {
    const flareCount = 4
    ctx.save()
    ctx.globalCompositeOperation = cfg.isDark ? 'lighter' : 'source-over'
    for (let f = 0; f < flareCount; f++) {
      const a = t * (0.42 + f * 0.11) * (f % 2 === 0 ? 1 : -1) + f * 1.57
      const fx = cx + Math.cos(a) * radius * 0.99
      const fy = cy + Math.sin(a) * radius * 0.99
      const fr = radius * (0.22 + cfg.flares * 0.14)
      const grad = ctx.createRadialGradient(fx, fy, 0, fx, fy, fr)
      grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${(0.28 * cfg.flares * (cfg.isDark ? 1 : 0.55)).toFixed(3)})`)
      grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)
      ctx.fillStyle = grad
      ctx.beginPath()
      ctx.arc(fx, fy, fr, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  // 2. Interior sphere clip: haze + glowing dust cloud
  ctx.save()
  ctx.beginPath()
  ctx.arc(cx, cy, radius * 0.985, 0, Math.PI * 2)
  ctx.clip()

  // Internal glass sphere body & bottom haze pool
  if (cfg.haze > 0.01) {
    const hazeGrad = ctx.createRadialGradient(
      cx,
      cy + radius * (0.65 - cfg.fill * 0.35),
      radius * 0.08,
      cx,
      cy,
      radius * 1.05,
    )
    const hazeAlpha = Math.min(0.45, cfg.haze * (cfg.isDark ? 0.32 : 0.22))
    hazeGrad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${hazeAlpha.toFixed(3)})`)
    hazeGrad.addColorStop(0.62, `rgba(${r}, ${g}, ${b}, ${(hazeAlpha * 0.28).toFixed(3)})`)
    hazeGrad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`)
    ctx.fillStyle = hazeGrad
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2)
  }

  // Dust particles
  ctx.globalCompositeOperation = cfg.isDark ? 'lighter' : 'source-over'
  const twinkleAmp = Math.max(0, Math.min(1, cfg.twinkle))
  const depthAmp = Math.max(0, Math.min(1, cfg.depth))
  const hotR = Math.min(255, Math.round(r + (255 - r) * 0.62))
  const hotG = Math.min(255, Math.round(g + (255 - g) * 0.62))
  const hotB = Math.min(255, Math.round(b + (255 - b) * 0.62))
  const darkR = Math.round(r * 0.58)
  const darkG = Math.round(g * 0.58)
  const darkB = Math.round(b * 0.58)

  for (let i = 0; i < pool.count; i++) {
    const px = cx + pool.x[i]! * radius
    const py = cy + pool.y[i]! * radius
    const zNorm = pool.z[i]! * 0.5 + 0.5
    const ph = pool.phase[i]!
    const tw = 1 - twinkleAmp * 0.55 + twinkleAmp * 0.55 * Math.sin(t * 3.8 + ph * 4)
    const depthFade = 1 - depthAmp * 0.55 * (1 - zNorm)
    const alpha = Math.max(0.08, Math.min(0.95, tw * depthFade * (cfg.isDark ? 0.86 : 0.78)))
    const pSize = Math.max(0.9, pool.size[i]! * (0.72 + zNorm * 0.58) * (radius / 145))

    const isHot = zNorm > 0.72 && tw > 0.75
    if (cfg.isDark) {
      ctx.fillStyle = isHot
        ? `rgba(${hotR}, ${hotG}, ${hotB}, ${alpha.toFixed(2)})`
        : `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`
    }
    else {
      ctx.fillStyle = isHot
        ? `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(2)})`
        : `rgba(${darkR}, ${darkG}, ${darkB}, ${alpha.toFixed(2)})`
    }

    if (cfg.particleShape === 'circle') {
      ctx.beginPath()
      ctx.arc(px, py, pSize * 0.6, 0, Math.PI * 2)
      ctx.fill()
    }
    else if (cfg.particleShape === 'spark') {
      ctx.fillRect(px - pSize * 0.9, py - pSize * 0.35, pSize * 1.8, pSize * 0.7)
    }
    else {
      ctx.fillRect(px - pSize * 0.5, py - pSize * 0.5, pSize, pSize)
    }
  }

  // Inner electric discharge sparks along the inside rim
  if (cfg.sparks > 0.04) {
    const sparkCount = Math.max(1, Math.round(cfg.sparks * 5))
    ctx.lineCap = 'round'
    for (let s = 0; s < sparkCount; s++) {
      const cycle = (t * 1.4 + s * 1.37) % 2.4
      if (cycle > 0.55)
        continue
      const sparkAlpha = Math.sin((cycle / 0.55) * Math.PI) * cfg.sparks * (cfg.isDark ? 0.85 : 0.65)
      const baseAngle = Math.floor((t * 1.4 + s * 1.37) / 2.4) * 2.31 + s * 1.7
      const span = 0.28 + (s % 3) * 0.08
      ctx.beginPath()
      const segs = 7
      for (let k = 0; k <= segs; k++) {
        const frac = k / segs
        const ang = baseAngle + frac * span
        const dip = Math.sin(frac * Math.PI) * radius * (0.08 + 0.05 * Math.sin(k * 9.1 + s))
        const rr = radius * 0.97 - dip
        const sx = cx + Math.cos(ang) * rr
        const sy = cy + Math.sin(ang) * rr
        if (k === 0)
          ctx.moveTo(sx, sy)
        else
          ctx.lineTo(sx, sy)
      }
      ctx.strokeStyle = cfg.isDark
        ? `rgba(${hotR}, ${hotG}, ${hotB}, ${sparkAlpha.toFixed(3)})`
        : `rgba(${darkR}, ${darkG}, ${darkB}, ${sparkAlpha.toFixed(3)})`
      ctx.lineWidth = 1.15
      ctx.stroke()
    }
  }

  // Subtle curved glass specular crescent at top-left
  const spec = ctx.createRadialGradient(
    cx - radius * 0.36,
    cy - radius * 0.38,
    radius * 0.04,
    cx - radius * 0.25,
    cy - radius * 0.25,
    radius * 0.72,
  )
  spec.addColorStop(0, cfg.isDark ? 'rgba(255, 255, 255, 0.11)' : 'rgba(255, 255, 255, 0.34)')
  spec.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.globalCompositeOperation = 'source-over'
  ctx.fillStyle = spec
  ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2)
  ctx.restore()

  // 3. Braided electric plasma rim strands
  const strandCount = Math.max(1, Math.min(8, Math.round(cfg.strands)))
  const crackleAmp = Math.max(0, Math.min(1.5, cfg.crackle)) * radius * 0.032
  const steps = 96

  ctx.save()
  ctx.lineJoin = 'round'
  ctx.globalCompositeOperation = cfg.isDark ? 'lighter' : 'source-over'

  for (let s = 0; s < strandCount; s++) {
    const phase = (s / strandCount) * Math.PI * 2
    const freqA = 5 + (s % 4) * 2
    const freqB = 11 + (s % 3) * 3
    const speedDir = s % 2 === 0 ? 1 : -1

    ctx.beginPath()
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2
      const jitter = (
        Math.sin(a * freqA + t * 2.4 * speedDir + phase) * 0.55
        + Math.cos(a * freqB - t * 3.8 * speedDir + phase * 1.7) * 0.32
        + Math.sin(a * 19 + t * 5.2 + s * 3.1) * 0.13
      ) * crackleAmp
      const rr = radius + jitter
      const px = cx + Math.cos(a) * rr
      const py = cy + Math.sin(a) * rr
      if (i === 0)
        ctx.moveTo(px, py)
      else
        ctx.lineTo(px, py)
    }
    ctx.closePath()

    // Outer plasma glow stroke
    ctx.strokeStyle = cfg.isDark
      ? `rgba(${r}, ${g}, ${b}, ${(0.28 + 0.18 * glowStrength).toFixed(3)})`
      : `rgba(${darkR}, ${darkG}, ${darkB}, 0.42)`
    ctx.lineWidth = Math.max(2.2, radius * 0.024)
    ctx.stroke()

    // Inner white-hot filament core
    ctx.strokeStyle = cfg.isDark
      ? `rgba(${hotR}, ${hotG}, ${hotB}, ${(0.45 + 0.25 / strandCount).toFixed(3)})`
      : `rgba(255, 255, 255, 0.72)`
    ctx.lineWidth = Math.max(0.9, radius * 0.008)
    ctx.stroke()
  }

  ctx.restore()
}
