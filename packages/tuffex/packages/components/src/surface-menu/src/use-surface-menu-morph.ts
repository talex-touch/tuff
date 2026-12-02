import type {
  SurfaceMenuMorphAlign,
  SurfaceMenuMorphSide,
  SurfaceSubmenuMorphSide,
} from '@talex-touch/tuffex-core'
import {
  computeSurfaceMenuMorphFrame,
  computeSurfaceSubmenuMorphFrame,
  stepSpring,
} from '@talex-touch/tuffex-core'
import { hasDocument, hasWindow } from '../../../../utils/env'

type SpringSpec = Parameters<typeof stepSpring>[3]

const VIEWPORT_MARGIN = 8
const SUBMENU_GAP = 6

export interface MorphGeometry {
  triggerWidth: number
  triggerHeight: number
  triggerRadius: number
  panelWidth: number
  panelHeight: number
  anchorLocalX: number
  anchorLocalY: number
  side: SurfaceMenuMorphSide
}

export interface SubmenuGeometry {
  panelWidth: number
  panelHeight: number
  side: SurfaceSubmenuMorphSide
  originYRatio: number
}

export interface RootMorphDomRefs {
  card: HTMLElement | null
  surface: HTMLElement | null
  panel: HTMLElement | null
  trigger: HTMLElement | null
  glyph: HTMLElement | null
}

export interface SubmenuMorphDomRefs {
  card: HTMLElement | null
  surface: HTMLElement | null
  panel: HTMLElement | null
}

export interface MorphSpringDriver {
  getPos: () => number
  isClosing: () => boolean
  reset: () => void
  stop: () => void
  runTo: (target: number, closing: boolean, immediate: boolean) => void
}

function readElementTheme(el: Element | null): 'dark' | 'light' | null {
  if (!el)
    return null
  const attr = el.getAttribute('data-theme')
  if (attr === 'dark' || attr === 'light')
    return attr
  if (el.classList.contains('dark'))
    return 'dark'
  if (el.classList.contains('light'))
    return 'light'
  return null
}

export function resolveInheritedDark(anchor: Element | null): boolean {
  let cursor: Element | null = anchor
  while (cursor) {
    const theme = readElementTheme(cursor)
    if (theme)
      return theme === 'dark'
    cursor = cursor.parentElement
  }
  if (hasDocument()) {
    const htmlTheme = readElementTheme(document.documentElement)
    if (htmlTheme)
      return htmlTheme === 'dark'
    const bodyTheme = readElementTheme(document.body)
    if (bodyTheme)
      return bodyTheme === 'dark'
  }
  if (hasWindow() && typeof window.matchMedia === 'function')
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  return false
}

export function resolveTriggerAnchorEl(wrap: HTMLElement | null): HTMLElement | null {
  if (!wrap)
    return null
  const frame = wrap.querySelector<HTMLElement>('.tx-surface-icon__frame')
  if (frame)
    return frame
  return (wrap.firstElementChild as HTMLElement | null) ?? wrap
}

function resolveTriggerRadius(anchorEl: HTMLElement, width: number, height: number): number {
  const cap = Math.min(width, height) / 2
  if (!hasWindow())
    return Math.min(cap, Math.round(Math.min(width, height) * 0.25))
  const surfaceEl = anchorEl.querySelector<HTMLElement>('.tx-surface-icon__surface') ?? anchorEl
  const raw = window.getComputedStyle(surfaceEl).borderTopLeftRadius
  if (raw.endsWith('%')) {
    const pct = Number.parseFloat(raw)
    if (Number.isFinite(pct))
      return Math.min(cap, (pct / 100) * Math.min(width, height))
  }
  const px = Number.parseFloat(raw)
  if (Number.isFinite(px) && px > 0)
    return Math.min(cap, px)
  return Math.min(cap, Math.round(Math.min(width, height) * 0.25))
}

export function measureRootMorphGeometry(options: {
  triggerWrap: HTMLElement | null
  card: HTMLElement | null
  offset: number
  prefersTopSide: boolean
  alignment: SurfaceMenuMorphAlign
  preserveSide: boolean
  previousSide: SurfaceMenuMorphSide | null
}): { geo: MorphGeometry, left: number, top: number } | null {
  const anchorEl = resolveTriggerAnchorEl(options.triggerWrap)
  const cardEl = options.card
  if (!anchorEl || !cardEl || !hasWindow())
    return null

  const triggerRect = anchorEl.getBoundingClientRect()
  const panelW = Math.max(cardEl.offsetWidth, triggerRect.width)
  const panelH = Math.max(cardEl.offsetHeight, triggerRect.height)
  if (triggerRect.width <= 0 || triggerRect.height <= 0 || panelW <= 0 || panelH <= 0)
    return null

  const vw = window.innerWidth || 1280
  const vh = window.innerHeight || 720
  const gap = Math.max(0, options.offset)

  let side: SurfaceMenuMorphSide
  if (options.preserveSide && options.previousSide) {
    side = options.previousSide
  }
  else if (options.prefersTopSide) {
    side = 'top'
  }
  else {
    const spaceBelow = vh - triggerRect.top - gap - VIEWPORT_MARGIN
    const spaceAbove = triggerRect.bottom - gap - VIEWPORT_MARGIN
    side = spaceBelow < panelH && spaceAbove > spaceBelow ? 'top' : 'bottom'
  }

  let rawLeft: number
  if (options.alignment === 'start')
    rawLeft = triggerRect.left
  else if (options.alignment === 'center')
    rawLeft = triggerRect.left + (triggerRect.width - panelW) / 2
  else
    rawLeft = triggerRect.right - panelW

  const left = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(vw - panelW - VIEWPORT_MARGIN, rawLeft)))
  const rawTop = side === 'top' ? triggerRect.bottom - panelH - gap : triggerRect.top + gap
  const top = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(vh - panelH - VIEWPORT_MARGIN, rawTop)))

  return {
    left,
    top,
    geo: {
      triggerWidth: triggerRect.width,
      triggerHeight: triggerRect.height,
      triggerRadius: resolveTriggerRadius(anchorEl, triggerRect.width, triggerRect.height),
      panelWidth: panelW,
      panelHeight: panelH,
      anchorLocalX: triggerRect.left - left,
      anchorLocalY: triggerRect.top - top,
      side,
    },
  }
}

export function clearRootMorphDom(refs: RootMorphDomRefs): void {
  if (refs.trigger) {
    refs.trigger.style.opacity = ''
    refs.trigger.style.pointerEvents = ''
  }
  if (refs.card) {
    refs.card.removeAttribute('data-morphing')
    refs.card.removeAttribute('data-landed')
    refs.card.style.removeProperty('--tx-sm-landed')
  }
  if (refs.surface) {
    refs.surface.style.width = ''
    refs.surface.style.height = ''
    refs.surface.style.transform = ''
    refs.surface.style.borderRadius = ''
    refs.surface.style.opacity = ''
  }
  if (refs.glyph) {
    refs.glyph.style.width = ''
    refs.glyph.style.height = ''
    refs.glyph.style.opacity = ''
    refs.glyph.style.transform = ''
    refs.glyph.style.filter = ''
  }
  if (refs.panel) {
    refs.panel.style.opacity = ''
    refs.panel.style.transform = ''
    refs.panel.style.filter = ''
    refs.panel.style.clipPath = ''
  }
}

export function paintRootMorphFrame(
  geo: MorphGeometry,
  refs: RootMorphDomRefs,
  options: { progress: number, closing: boolean, panelRadius: number, alignment: SurfaceMenuMorphAlign },
): void {
  if (!refs.card || !refs.surface || !refs.panel)
    return

  const frame = computeSurfaceMenuMorphFrame({
    progress: options.progress,
    closing: options.closing,
    triggerWidth: geo.triggerWidth,
    triggerHeight: geo.triggerHeight,
    triggerRadius: geo.triggerRadius,
    panelWidth: geo.panelWidth,
    panelHeight: geo.panelHeight,
    panelRadius: options.panelRadius,
    anchorLocalX: geo.anchorLocalX,
    anchorLocalY: geo.anchorLocalY,
    align: options.alignment,
    side: geo.side,
  })

  refs.card.toggleAttribute('data-morphing', frame.morphing)
  if (frame.settled)
    refs.card.setAttribute('data-landed', 'true')
  else
    refs.card.removeAttribute('data-landed')
  refs.card.style.setProperty('--tx-sm-landed', String(frame.landed))

  if (frame.settled) {
    refs.surface.style.width = ''
    refs.surface.style.height = ''
    refs.surface.style.transform = ''
    refs.surface.style.borderRadius = ''
    refs.surface.style.opacity = '1'
  }
  else {
    refs.surface.style.width = `${frame.width}px`
    refs.surface.style.height = `${frame.height}px`
    refs.surface.style.transform = frame.surfaceTransform
    refs.surface.style.borderRadius = frame.surfaceBorderRadius
    refs.surface.style.opacity = String(frame.surfaceOpacity)
  }

  if (refs.trigger) {
    refs.trigger.style.opacity = frame.collapsed ? '' : String(frame.triggerOpacity)
    refs.trigger.style.pointerEvents = frame.collapsed || options.closing ? '' : 'none'
  }

  if (refs.glyph) {
    refs.glyph.style.width = `${geo.triggerWidth}px`
    refs.glyph.style.height = `${geo.triggerHeight}px`
    refs.glyph.style.opacity = String(frame.glyphOpacity)
    refs.glyph.style.transform = frame.glyphTransform
    refs.glyph.style.filter = frame.glyphFilter
  }

  refs.panel.style.opacity = frame.settled ? '' : String(frame.contentOpacity)
  refs.panel.style.transform = frame.contentTransform
  refs.panel.style.filter = frame.contentFilter
  refs.panel.style.clipPath = frame.contentClipPath
}

export function measureSubmenuGeometry(options: {
  anchorRow: HTMLElement | null
  parentCard: HTMLElement | null
  subCard: HTMLElement | null
  panelPadding: number
}): { geo: SubmenuGeometry, left: number, top: number } | null {
  if (!options.anchorRow || !options.parentCard || !options.subCard || !hasWindow())
    return null

  const rowRect = options.anchorRow.getBoundingClientRect()
  const parentRect = options.parentCard.getBoundingClientRect()
  const panelW = options.subCard.offsetWidth
  const panelH = options.subCard.offsetHeight
  if (rowRect.width <= 0 || rowRect.height <= 0 || panelW <= 0 || panelH <= 0)
    return null

  const vw = window.innerWidth || 1280
  const vh = window.innerHeight || 720
  const rightCandidate = parentRect.right + SUBMENU_GAP
  const leftCandidate = parentRect.left - SUBMENU_GAP - panelW
  const fitsRight = rightCandidate + panelW + VIEWPORT_MARGIN <= vw
  const fitsLeft = leftCandidate >= VIEWPORT_MARGIN
  const side: SurfaceSubmenuMorphSide = fitsRight || !fitsLeft ? 'right' : 'left'

  const rawLeft = side === 'right' ? rightCandidate : leftCandidate
  const left = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(vw - panelW - VIEWPORT_MARGIN, rawLeft)))
  const rawTop = rowRect.top - options.panelPadding
  const top = Math.round(Math.max(VIEWPORT_MARGIN, Math.min(vh - panelH - VIEWPORT_MARGIN, rawTop)))
  const originYRatio = panelH > 0
    ? Math.max(0, Math.min(1, (rowRect.top + rowRect.height / 2 - top) / panelH))
    : 0.15

  return {
    left,
    top,
    geo: { panelWidth: panelW, panelHeight: panelH, side, originYRatio },
  }
}

export function clearSubmenuMorphDom(refs: SubmenuMorphDomRefs): void {
  if (refs.card) {
    refs.card.removeAttribute('data-morphing')
    refs.card.removeAttribute('data-landed')
    refs.card.style.removeProperty('--tx-sm-landed')
  }
  if (refs.surface) {
    refs.surface.style.width = ''
    refs.surface.style.height = ''
    refs.surface.style.transform = ''
    refs.surface.style.borderRadius = ''
    refs.surface.style.opacity = ''
  }
  if (refs.panel) {
    refs.panel.style.opacity = ''
    refs.panel.style.transform = ''
    refs.panel.style.filter = ''
    refs.panel.style.clipPath = ''
  }
}

export function paintSubmenuMorphFrame(
  geo: SubmenuGeometry,
  refs: SubmenuMorphDomRefs,
  options: { progress: number, closing: boolean, panelRadius: number },
): void {
  if (!refs.card || !refs.surface || !refs.panel)
    return

  const frame = computeSurfaceSubmenuMorphFrame({
    progress: options.progress,
    closing: options.closing,
    panelWidth: geo.panelWidth,
    panelHeight: geo.panelHeight,
    panelRadius: options.panelRadius,
    side: geo.side,
    originYRatio: geo.originYRatio,
  })

  refs.card.toggleAttribute('data-morphing', frame.morphing)
  if (frame.settled)
    refs.card.setAttribute('data-landed', 'true')
  else
    refs.card.removeAttribute('data-landed')
  refs.card.style.setProperty('--tx-sm-landed', String(frame.landed))

  if (frame.settled) {
    refs.surface.style.width = ''
    refs.surface.style.height = ''
    refs.surface.style.transform = ''
    refs.surface.style.borderRadius = ''
    refs.surface.style.opacity = '1'
  }
  else {
    refs.surface.style.width = `${frame.width}px`
    refs.surface.style.height = `${frame.height}px`
    refs.surface.style.transform = frame.surfaceTransform
    refs.surface.style.borderRadius = frame.surfaceBorderRadius
    refs.surface.style.opacity = String(frame.surfaceOpacity)
  }

  refs.panel.style.opacity = frame.settled ? '' : String(frame.contentOpacity)
  refs.panel.style.transform = frame.contentTransform
  refs.panel.style.filter = frame.contentFilter
  refs.panel.style.clipPath = frame.contentClipPath
}

export function createMorphSpringDriver(options: {
  openSpring: SpringSpec
  closeSpring: SpringSpec
  paint: (progress: number, closing: boolean) => void
  onCollapsed: () => void
  onShown: () => void
}): MorphSpringDriver {
  let pos = 0
  let vel = 0
  let target = 0
  let closing = false
  let rafId = 0
  let lastTs = 0

  const stop = () => {
    if (rafId && hasWindow())
      window.cancelAnimationFrame(rafId)
    rafId = 0
    lastTs = 0
  }

  const reset = () => {
    stop()
    pos = 0
    vel = 0
    target = 0
    closing = false
  }

  const tick = (ts: number) => {
    rafId = 0
    const dt = lastTs > 0 ? Math.min(0.05, Math.max(0.001, (ts - lastTs) / 1000)) : 1 / 60
    lastTs = ts

    const spring = closing ? options.closeSpring : options.openSpring
    ;[pos, vel] = stepSpring(pos, vel, target, spring, dt)

    if (closing && (pos <= 0 || (pos <= 0.002 && Math.abs(vel) < 0.02))) {
      reset()
      options.onCollapsed()
      return
    }

    if (!closing && Math.abs(target - pos) < 0.002 && Math.abs(vel) < 0.02) {
      pos = 1
      vel = 0
      options.paint(1, false)
      lastTs = 0
      return
    }

    options.paint(pos, closing)
    if (hasWindow())
      rafId = window.requestAnimationFrame(tick)
  }

  const runTo = (nextTarget: number, nextClosing: boolean, immediate: boolean) => {
    target = nextTarget
    closing = nextClosing

    if (immediate || !hasWindow()) {
      stop()
      if (nextClosing) {
        reset()
        options.onCollapsed()
      }
      else {
        pos = 1
        vel = 0
        options.onShown()
        options.paint(1, false)
      }
      return
    }

    options.paint(pos, nextClosing)
    options.onShown()
    if (!rafId) {
      lastTs = 0
      rafId = window.requestAnimationFrame(tick)
    }
  }

  return {
    getPos: () => pos,
    isClosing: () => closing,
    reset,
    stop,
    runTo,
  }
}
