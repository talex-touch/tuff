import { describe, expect, it } from 'vitest'
import {
  computeSurfaceMenuMorphFrame,
  computeSurfaceSubmenuMorphFrame,
  stepSpring,
  SURFACE_MENU_CLOSE_SPRING,
  SURFACE_MENU_OPEN_SPRING,
  SURFACE_SUBMENU_CLOSE_SPRING,
  SURFACE_SUBMENU_OPEN_SPRING,
} from '../src/index'

const BASE_INPUT = {
  closing: false,
  triggerWidth: 48,
  triggerHeight: 48,
  triggerRadius: 24,
  panelWidth: 212,
  panelHeight: 224,
  panelRadius: 20,
  anchorLocalX: 212 - 48,
  anchorLocalY: 0,
  align: 'end' as const,
  side: 'bottom' as const,
}

describe('surfaceMenuMorph kinematics', () => {
  it('starts collapsed directly over the trigger and settles cleanly to full panel bounds', () => {
    const start = computeSurfaceMenuMorphFrame({ ...BASE_INPUT, progress: 0 })
    expect(start.collapsed).toBe(true)
    expect(start.morphing).toBe(false)
    expect(start.width).toBeCloseTo(48, 2)
    expect(start.height).toBeCloseTo(48, 2)
    expect(start.x).toBeCloseTo(212 - 48, 2)
    expect(start.y).toBeCloseTo(0, 2)
    expect(start.triggerOpacity).toBe(1)
    expect(start.surfaceOpacity).toBe(0)
    expect(start.glyphOpacity).toBe(1)
    expect(start.contentOpacity).toBe(0)

    const end = computeSurfaceMenuMorphFrame({ ...BASE_INPUT, progress: 1 })
    expect(end.settled).toBe(true)
    expect(end.morphing).toBe(false)
    expect(end.landed).toBe(1)
    expect(end.width).toBeCloseTo(212, 2)
    expect(end.height).toBeCloseTo(224, 2)
    expect(end.x).toBeCloseTo(0, 2)
    expect(end.y).toBeCloseTo(0, 2)
    expect(end.triggerOpacity).toBe(0)
    expect(end.surfaceOpacity).toBe(1)
    expect(end.glyphOpacity).toBe(0)
    expect(end.contentOpacity).toBe(1)
    expect(end.surfaceTransform).toBe('')
    expect(end.contentClipPath).toBe('')
    expect(end.contentFilter).toBe('')
  })

  it('contracts inward during the anticipation squeeze phase and smoothly approaches panel radius without late pop', () => {
    const squeezed = computeSurfaceMenuMorphFrame({ ...BASE_INPUT, progress: 0.2 })
    expect(squeezed.morphing).toBe(true)
    expect(squeezed.width).toBeLessThan(BASE_INPUT.triggerWidth * 0.78)
    expect(squeezed.height).toBeGreaterThan(squeezed.width)
    expect(squeezed.tiltDeg).toBeGreaterThan(5)
    expect(squeezed.surfaceBorderRadius).toContain('/')

    // By l = 0.88 corners are already smoothly near panelRadius (20px) so l = 0.88 -> 1.0 never pops.
    const lateBloom = computeSurfaceMenuMorphFrame({ ...BASE_INPUT, progress: 0.88 })
    const lateRx = Number.parseFloat(lateBloom.surfaceBorderRadius)
    expect(lateRx).toBeGreaterThanOrEqual(19.5)
    expect(lateRx).toBeLessThan(24)
    expect(lateBloom.contentFilter).toBe('')
  })

  it('clears menu content earlier on close than on open so rows never crush inside the droplet', () => {
    const openMid = computeSurfaceMenuMorphFrame({ ...BASE_INPUT, progress: 0.5, closing: false })
    const closeMid = computeSurfaceMenuMorphFrame({ ...BASE_INPUT, progress: 0.5, closing: true })
    expect(openMid.contentOpacity).toBeGreaterThan(0.4)
    expect(closeMid.contentOpacity).toBe(0)
  })

  it('supports start/center alignments and top-side upward expansion symmetrically', () => {
    const startAlign = computeSurfaceMenuMorphFrame({
      ...BASE_INPUT,
      align: 'start',
      anchorLocalX: 0,
      progress: 0.25,
    })
    expect(startAlign.tiltDeg).toBeLessThan(-5)
    expect(startAlign.x).toBeGreaterThan(0)

    const centerAlign = computeSurfaceMenuMorphFrame({
      ...BASE_INPUT,
      align: 'center',
      anchorLocalX: (212 - 48) / 2,
      progress: 0.25,
    })
    expect(centerAlign.tiltDeg).toBe(0)
    expect(centerAlign.x + centerAlign.width / 2).toBeCloseTo(212 / 2, 1)

    const topSide = computeSurfaceMenuMorphFrame({
      ...BASE_INPUT,
      side: 'top',
      anchorLocalY: 224 - 48,
      progress: 0.25,
    })
    expect(topSide.tiltDeg).toBeLessThan(-5)
    expect(topSide.y).toBeLessThan(224 - 48)
  })

  it('computes Level-2 submenu bloom & retract kinematics for right and left sides', () => {
    const start = computeSurfaceSubmenuMorphFrame({
      progress: 0,
      closing: false,
      panelWidth: 196,
      panelHeight: 168,
      panelRadius: 20,
      side: 'right',
      originYRatio: 0.2,
    })
    expect(start.collapsed).toBe(true)
    expect(start.width).toBeLessThan(45)
    expect(start.contentOpacity).toBe(0)

    const mid = computeSurfaceSubmenuMorphFrame({
      progress: 0.55,
      closing: false,
      panelWidth: 196,
      panelHeight: 168,
      panelRadius: 20,
      side: 'left',
      originYRatio: 0.35,
    })
    expect(mid.morphing).toBe(true)
    expect(mid.width).toBeGreaterThan(80)
    expect(mid.width).toBeLessThan(196)
    expect(mid.contentClipPath).toContain('inset(')

    const end = computeSurfaceSubmenuMorphFrame({
      progress: 1,
      closing: false,
      panelWidth: 196,
      panelHeight: 168,
      panelRadius: 20,
      side: 'right',
      originYRatio: 0.2,
    })
    expect(end.settled).toBe(true)
    expect(end.surfaceTransform).toBe('')
    expect(end.contentClipPath).toBe('')
    expect(end.contentFilter).toBe('')
  })

  it('reaches settled open and decisive zero-crossing close cleanly with default springs', () => {
    let p = 0
    let v = 0
    for (let i = 0; i < 36; i++)
      [p, v] = stepSpring(p, v, 1, SURFACE_MENU_OPEN_SPRING, 1 / 60)
    expect(p).toBeGreaterThan(0.99)

    let cp = 1
    let cv = 0
    let crossedZero = false
    for (let i = 0; i < 24; i++) {
      ;[cp, cv] = stepSpring(cp, cv, 0, SURFACE_MENU_CLOSE_SPRING, 1 / 60)
      if (cp <= 0) {
        crossedZero = true
        break
      }
    }
    expect(crossedZero).toBe(true)

    let sp = 0
    let sv = 0
    for (let i = 0; i < 30; i++)
      [sp, sv] = stepSpring(sp, sv, 1, SURFACE_SUBMENU_OPEN_SPRING, 1 / 60)
    expect(sp).toBeGreaterThan(0.99)

    let scp = 1
    let scv = 0
    let subCrossed = false
    for (let i = 0; i < 22; i++) {
      ;[scp, scv] = stepSpring(scp, scv, 0, SURFACE_SUBMENU_CLOSE_SPRING, 1 / 60)
      if (scp <= 0) {
        subCrossed = true
        break
      }
    }
    expect(subCrossed).toBe(true)
  })
})
