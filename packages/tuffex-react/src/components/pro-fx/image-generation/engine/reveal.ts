import type { Instance } from './renderer'
import { hasWindow } from '@talex-touch/tuffex-core'
import { ease } from './tween'

export interface CreateRevealOptions {
  canvas: HTMLCanvasElement
  cssWidth: number
  cssHeight: number
  shaderCanvas: HTMLCanvasElement
}

export interface RevealStartOptions {
  image: HTMLImageElement
  cssWidth: number
  cssHeight: number
  onRevealComplete?: () => void
}

export interface RevealState {
  readonly canvas: HTMLCanvasElement
  startReveal: (opts: RevealStartOptions) => void
  startHide: (fadeOutMs: number) => void
  startBoil: () => void
  clear: () => void
  resize: (cssWidth: number, cssHeight: number) => void
  tick: (dt: number, inst: Instance) => void
  dispose: () => void
}

const IMAGE_CACHE = new Map<string, Promise<HTMLImageElement>>()

export function loadImage(src: string): Promise<HTMLImageElement> {
  const cached = IMAGE_CACHE.get(src)
  if (cached)
    return cached
  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = (err) => {
      IMAGE_CACHE.delete(src)
      reject(err)
    }
    img.src = src
    if (typeof img.decode === 'function')
      img.decode().then(() => resolve(img), () => {})
  })
  IMAGE_CACHE.set(src, promise)
  return promise
}

export function pickRandomImage(images: string[], lastIdx: number): { src: string, idx: number } | null {
  if (images.length === 0)
    return null
  if (images.length === 1)
    return { src: images[0]!, idx: 0 }
  let idx = Math.floor(Math.random() * images.length)
  if (idx === lastIdx)
    idx = (idx + 1) % images.length
  return { src: images[idx]!, idx }
}

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  w: number,
  h: number,
): void {
  const imgW = img.naturalWidth || img.width || w
  const imgH = img.naturalHeight || img.height || h
  if (imgW <= 0 || imgH <= 0)
    return
  const targetAspect = w / Math.max(1, h)
  const imgAspect = imgW / Math.max(1, imgH)
  let sx = 0
  let sy = 0
  let sw = imgW
  let sh = imgH
  if (imgAspect > targetAspect) {
    sw = imgH * targetAspect
    sx = (imgW - sw) / 2
  }
  else {
    sh = imgW / targetAspect
    sy = (imgH - sh) / 2
  }
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h)
}

export function createReveal(opts: CreateRevealOptions): RevealState {
  const { canvas } = opts
  let ctx: CanvasRenderingContext2D | null = null
  try {
    ctx = canvas.getContext('2d')
  }
  catch {
    ctx = null
  }

  let cssWidth = Math.max(1, Math.round(opts.cssWidth))
  let cssHeight = Math.max(1, Math.round(opts.cssHeight))
  let currentImage: HTMLImageElement | null = null
  let mode: 'idle' | 'revealing' | 'visible' | 'hiding' | 'boiling' = 'idle'
  let elapsed = 0
  let durationSec = 0.7
  let boilTime = 0
  let onComplete: (() => void) | undefined
  let revealTimer: ReturnType<typeof setTimeout> | null = null

  function syncBackingSize(): void {
    const dpr = hasWindow() ? Math.min(window.devicePixelRatio || 1, 2) : 1
    canvas.width = Math.max(1, Math.round(cssWidth * dpr))
    canvas.height = Math.max(1, Math.round(cssHeight * dpr))
  }

  syncBackingSize()
  canvas.style.opacity = '0'

  function clearRevealTimer(): void {
    if (revealTimer != null) {
      clearTimeout(revealTimer)
      revealTimer = null
    }
  }

  function paint(alpha: number): void {
    if (!ctx || !currentImage)
      return
    ctx.clearRect(0, 0, canvas.width, canvas.height)
    ctx.save()
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha))
    drawCoverImage(ctx, currentImage, canvas.width, canvas.height)
    ctx.restore()
    canvas.style.opacity = String(Math.max(0, Math.min(1, alpha)))
  }

  function paintBoil(t: number): void {
    if (!ctx || !currentImage)
      return
    const w = canvas.width
    const h = canvas.height
    ctx.clearRect(0, 0, w, h)
    ctx.save()
    drawCoverImage(ctx, currentImage, w, h)
    // Punch churning pixel cells so the shader shows through
    const cols = 14
    const cw = w / cols
    const rows = Math.max(4, Math.round(h / Math.max(6, cw)))
    const ch = h / rows
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const wave = Math.sin(t * 4.5 + c * 1.3 + r * 0.9)
        if (wave > 0.1)
          ctx.clearRect(c * cw, r * ch, cw, ch)
      }
    }
    ctx.restore()
    canvas.style.opacity = '0.85'
  }

  return {
    canvas,
    startReveal(startOpts) {
      clearRevealTimer()
      currentImage = startOpts.image
      cssWidth = Math.max(1, Math.round(startOpts.cssWidth || cssWidth))
      cssHeight = Math.max(1, Math.round(startOpts.cssHeight || cssHeight))
      syncBackingSize()
      mode = 'revealing'
      elapsed = 0
      durationSec = 0.65
      onComplete = startOpts.onRevealComplete
      paint(0.15)
      // Fallback timer in case rAF is paused or running in jsdom
      revealTimer = setTimeout(() => {
        revealTimer = null
        if (mode === 'revealing') {
          mode = 'visible'
          paint(1)
          const cb = onComplete
          onComplete = undefined
          cb?.()
        }
      }, Math.round(durationSec * 1000) + 40)
    },
    startHide(fadeOutMs) {
      clearRevealTimer()
      mode = 'hiding'
      elapsed = 0
      durationSec = Math.max(0.05, fadeOutMs / 1000)
      canvas.style.transition = `opacity ${fadeOutMs}ms ease-out`
      canvas.style.opacity = '0'
      revealTimer = setTimeout(() => {
        revealTimer = null
        if (mode === 'hiding') {
          mode = 'idle'
          currentImage = null
          ctx?.clearRect(0, 0, canvas.width, canvas.height)
          canvas.style.transition = ''
        }
      }, fadeOutMs + 20)
    },
    startBoil() {
      clearRevealTimer()
      mode = 'boiling'
      boilTime = 0
      paintBoil(0)
    },
    clear() {
      clearRevealTimer()
      mode = 'idle'
      currentImage = null
      onComplete = undefined
      ctx?.clearRect(0, 0, canvas.width, canvas.height)
      canvas.style.opacity = '0'
      canvas.style.transition = ''
    },
    resize(nextW, nextH) {
      cssWidth = Math.max(1, Math.round(nextW))
      cssHeight = Math.max(1, Math.round(nextH))
      syncBackingSize()
      if (mode === 'visible')
        paint(1)
    },
    tick(dt, inst) {
      if (mode === 'revealing') {
        elapsed += dt
        const dur = Math.max(0.1, inst.preset.revealConfig.duration || durationSec)
        const p = Math.min(1, elapsed / dur)
        const eased = ease(inst.preset.revealConfig.easing, p)
        paint(eased)
        if (p >= 1) {
          clearRevealTimer()
          mode = 'visible'
          const cb = onComplete
          onComplete = undefined
          cb?.()
        }
      }
      else if (mode === 'boiling') {
        boilTime += dt
        paintBoil(boilTime)
      }
    },
    dispose() {
      clearRevealTimer()
      mode = 'idle'
      currentImage = null
      onComplete = undefined
    },
  }
}
