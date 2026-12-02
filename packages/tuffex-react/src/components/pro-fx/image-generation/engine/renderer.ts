import type { EnginePresetMode, PresetMode } from '../presets'
import type { RevealState } from './reveal'
import { hasWindow } from '@talex-touch/tuffex-core'
import { parseCssColor } from '../presets'

export interface CreateInstanceOptions {
  canvas: HTMLCanvasElement
  cssWidth: number
  cssHeight: number
  preset: PresetMode | EnginePresetMode
  strength?: number
  speed?: number
  cardBg?: string | null
  pixelScale?: number
}

export interface Instance {
  canvas: HTMLCanvasElement
  ctx: CanvasRenderingContext2D | null
  cssWidth: number
  cssHeight: number
  dpr: number
  canvasDpr: number
  preset: PresetMode
  cardBgOverride: string | null
  colorsOverride: Array<string | null | undefined> | null
  strength: number
  speed: number
  pixelScale: number
  paused: boolean
  visible: boolean
  accumulatedTime: number
  reveal: RevealState | null
  dirty: boolean
}

let frameRate = 12
let maxDpr = 1.5
let sharedFragmentShader: string | null = null
const activeInstances = new Set<Instance>()
let rafId: number | null = null
let lastTickMs = 0

export const IMAGE_FRAGMENT_SHADER = '/* Native Canvas 2D procedural mosaic shader */'

export function getFrameRate(): number {
  return frameRate
}

export function setFrameRate(fps: number): void {
  if (Number.isFinite(fps) && fps > 0)
    frameRate = Math.max(1, Math.min(60, fps))
}

export function getMaxDpr(): number {
  return maxDpr
}

export function setMaxDpr(dpr: number): void {
  if (Number.isFinite(dpr) && dpr > 0)
    maxDpr = Math.max(1, Math.min(3, dpr))
}

export function setSharedFragmentShader(src: string | null): void {
  sharedFragmentShader = src
  for (const inst of activeInstances)
    inst.dirty = true
}

export function getSharedFragmentShader(): string | null {
  return sharedFragmentShader
}

export function effectiveCardBg(inst: Pick<Instance, 'cardBgOverride' | 'preset'>): string {
  return inst.cardBgOverride ?? inst.preset.cardBg
}

function resolveDpr(): number {
  if (!hasWindow())
    return 1
  return Math.min(window.devicePixelRatio || 1, maxDpr)
}

function resolvePaletteRgb(inst: Instance): Array<[number, number, number]> {
  const baseColors = inst.preset.colors
  const overrides = inst.colorsOverride
  const out: Array<[number, number, number]> = []
  for (let i = 0; i < baseColors.length; i++) {
    const raw = overrides?.[i] ?? baseColors[i] ?? '#409eff'
    const parsed = parseCssColor(raw)
    if (parsed)
      out.push([Math.round(parsed[0] * 255), Math.round(parsed[1] * 255), Math.round(parsed[2] * 255)])
    else
      out.push([64, 158, 255])
  }
  return out
}

function hash2d(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123
  return s - Math.floor(s)
}

function sampleField(nx: number, ny: number, t: number, preset: PresetMode): number {
  const rad = (preset.direction * Math.PI) / 180
  const dx = Math.cos(rad)
  const dy = Math.sin(rad)
  const scale = Math.max(0.4, preset.scale || 1)
  const drift = t * (preset.speed || 0.5)

  // sweep-gradient preset (effectIndex === 2) sweeps a diagonal band across the field
  if (preset.effectIndex === 2) {
    const proj = (nx * dx + ny * dy) * 1.4 - (drift * 0.45) % 2.4 + 0.7
    const wave = 0.5 + 0.5 * Math.sin(proj * Math.PI * 2 + Math.sin(ny * 3.1 + drift) * 0.45)
    return Math.max(0, Math.min(1, wave))
  }

  const a = Math.sin((nx * scale * 3.2 + drift * dx * 1.1) + Math.cos(ny * scale * 2.4 - drift * dy))
  const b = Math.cos((ny * scale * 3.6 - drift * dy * 0.9) + Math.sin(nx * scale * 2.1 + drift * 0.7))
  const c = Math.sin((nx + ny) * scale * 2.2 + drift * 0.65)
  return Math.max(0, Math.min(1, (a * 0.42 + b * 0.36 + c * 0.22) * 0.5 + 0.5))
}

export function renderInstanceOnce(inst: Instance): void {
  const ctx = inst.ctx
  if (!ctx)
    return

  const w = Math.max(1, inst.canvas.width)
  const h = Math.max(1, inst.canvas.height)
  const preset = inst.preset
  const bg = effectiveCardBg(inst)
  const palette = resolvePaletteRgb(inst)
  const alphas = preset.alphas
  const mosaic = preset.pixelConfig
  const baseCols = Math.max(4, Math.min(48, Math.round((6 + mosaic.cellSize * 28) / Math.max(0.25, inst.pixelScale))))
  const cellW = w / baseCols
  const rows = Math.max(2, Math.round(h / Math.max(4, cellW)))
  const cellH = h / rows
  const gapPx = Math.min(cellW * 0.35, Math.max(0, mosaic.gap * Math.min(cellW, cellH) * 0.45))
  const boost = inst.strength > 1 ? 1 + (inst.strength - 1) * 0.65 : 1
  const t = inst.accumulatedTime

  ctx.clearRect(0, 0, w, h)
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, w, h)

  for (let row = 0; row < rows; row++) {
    const ny = (row + 0.5) / rows
    for (let col = 0; col < baseCols; col++) {
      const nx = (col + 0.5) / baseCols
      const v = sampleField(nx, ny, t, preset)
      const jitter = (hash2d(col, row) - 0.5) * (preset.flicker ?? 0.14) * Math.sin(t * 2.4 + col * 0.7 + row * 1.1)
      const idxFloat = Math.max(0, Math.min(0.999, v + jitter)) * palette.length
      const idx = Math.min(palette.length - 1, Math.floor(idxFloat))
      const rgb = palette[idx] ?? [64, 158, 255]
      const baseAlpha = (alphas[idx] ?? 0.8) * (preset.shaderOpacity ?? 1) * boost

      // Soft edge fade
      const edgeDist = Math.min(nx, 1 - nx, ny, 1 - ny)
      const fadeBand = Math.max(0.04, Math.min(0.35, mosaic.edgeFade / Math.max(40, Math.min(inst.cssWidth, inst.cssHeight))))
      const edgeFactor = edgeDist < fadeBand
        ? 1 - (1 - edgeDist / fadeBand) * Math.max(0, Math.min(1, mosaic.fadeStr))
        : 1

      const alpha = Math.max(0, Math.min(1, baseAlpha * edgeFactor))
      if (alpha < 0.01)
        continue

      ctx.fillStyle = `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${alpha.toFixed(3)})`
      const x = col * cellW + gapPx * 0.5
      const y = row * cellH + gapPx * 0.5
      const rw = Math.max(1, cellW - gapPx)
      const rh = Math.max(1, cellH - gapPx)
      ctx.fillRect(x, y, rw, rh)
    }
  }

  inst.dirty = false
}

function tickLoop(now: number): void {
  rafId = null
  let anyActive = false
  for (const inst of activeInstances) {
    if (inst.visible && !inst.paused) {
      anyActive = true
      break
    }
  }
  if (!anyActive)
    return

  rafId = requestAnimationFrame(tickLoop)
  const interval = 1000 / frameRate
  if (lastTickMs > 0 && now - lastTickMs < interval)
    return
  const dt = lastTickMs > 0 ? Math.min(0.25, (now - lastTickMs) / 1000) : interval / 1000
  lastTickMs = now

  for (const inst of activeInstances) {
    if (!inst.visible || inst.paused)
      continue
    inst.accumulatedTime += dt * Math.max(0.05, inst.speed)
    renderInstanceOnce(inst)
    inst.reveal?.tick(dt, inst)
  }
}

function ensureLoop(): void {
  if (rafId != null || typeof requestAnimationFrame !== 'function')
    return
  let anyActive = false
  for (const inst of activeInstances) {
    if (inst.visible && !inst.paused) {
      anyActive = true
      break
    }
  }
  if (anyActive) {
    lastTickMs = 0
    rafId = requestAnimationFrame(tickLoop)
  }
}

function stopLoopIfIdle(): void {
  for (const inst of activeInstances) {
    if (inst.visible && !inst.paused)
      return
  }
  if (rafId != null && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(rafId)
    rafId = null
  }
  lastTickMs = 0
}

export function createInstance(opts: CreateInstanceOptions): Instance {
  const dpr = resolveDpr()
  const cssWidth = Math.max(1, Math.round(opts.cssWidth))
  const cssHeight = Math.max(1, Math.round(opts.cssHeight))
  opts.canvas.width = Math.max(1, Math.round(cssWidth * dpr))
  opts.canvas.height = Math.max(1, Math.round(cssHeight * dpr))

  let ctx: CanvasRenderingContext2D | null = null
  try {
    ctx = opts.canvas.getContext('2d')
  }
  catch {
    ctx = null
  }

  const inst: Instance = {
    canvas: opts.canvas,
    ctx,
    cssWidth,
    cssHeight,
    dpr,
    canvasDpr: dpr,
    preset: opts.preset as PresetMode,
    cardBgOverride: opts.cardBg ?? null,
    colorsOverride: null,
    strength: opts.strength ?? 1,
    speed: opts.speed ?? 1,
    pixelScale: opts.pixelScale ?? 1,
    paused: false,
    visible: true,
    accumulatedTime: 0,
    reveal: null,
    dirty: true,
  }

  activeInstances.add(inst)
  renderInstanceOnce(inst)
  ensureLoop()
  return inst
}

export function destroyInstance(inst: Instance): void {
  activeInstances.delete(inst)
  stopLoopIfIdle()
}

export function updateInstanceSize(inst: Instance, cssWidth: number, cssHeight: number): void {
  const dpr = resolveDpr()
  inst.cssWidth = Math.max(1, Math.round(cssWidth))
  inst.cssHeight = Math.max(1, Math.round(cssHeight))
  inst.dpr = dpr
  inst.canvasDpr = dpr
  inst.canvas.width = Math.max(1, Math.round(inst.cssWidth * dpr))
  inst.canvas.height = Math.max(1, Math.round(inst.cssHeight * dpr))
  inst.reveal?.resize(inst.cssWidth, inst.cssHeight)
  renderInstanceOnce(inst)
}

export function setInstancePreset(inst: Instance, preset: PresetMode | EnginePresetMode): void {
  inst.preset = preset as PresetMode
  inst.dirty = true
}

export function setInstanceCardBg(inst: Instance, cardBg: string | null): void {
  inst.cardBgOverride = cardBg
  inst.dirty = true
}

export function setInstanceColors(inst: Instance, colors: Array<string | null | undefined> | null): void {
  inst.colorsOverride = colors
  inst.dirty = true
}

export function setInstanceStrength(inst: Instance, strength: number): void {
  inst.strength = Math.max(0, Math.min(2, strength))
  inst.dirty = true
}

export function setInstanceSpeed(inst: Instance, speed: number): void {
  inst.speed = Math.max(0.05, speed)
}

export function setInstancePixelScale(inst: Instance, pixelScale: number): void {
  inst.pixelScale = Math.max(0.25, pixelScale)
  inst.dirty = true
}

export function setInstancePaused(inst: Instance, paused: boolean): void {
  inst.paused = paused
  if (paused)
    stopLoopIfIdle()
  else
    ensureLoop()
}

export function setInstanceVisible(inst: Instance, visible: boolean): void {
  inst.visible = visible
  if (visible)
    ensureLoop()
  else
    stopLoopIfIdle()
}
