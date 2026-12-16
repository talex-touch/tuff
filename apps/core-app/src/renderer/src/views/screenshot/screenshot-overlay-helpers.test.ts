import { describe, expect, it } from 'vitest'
import { AnnotationDocument } from './annotation'
import {
  computeLoupePosition,
  computeLoupeSampleProjection,
  computeToolbarLayout,
  constrainAnnotationEndpoint,
  isEditableEventTarget,
  isMeaningfulAnnotation,
  nextCornerRadiusPreset,
  resolveAnnotationToolShortcut,
  resolveEditSurfaceGeometry,
  sampleRgbFromPixelBuffer,
  shouldDockBadgeInside
} from './screenshot-overlay-helpers'

describe('screenshot-overlay-helpers', () => {
  it('sizes inline annotation surface in local DIP while preserving Retina backing scale', () => {
    const display = { x: -1440, y: 0, width: 1440, height: 900 }
    const editBounds = { x: -1240, y: 120, width: 400, height: 300 }

    const surface = resolveEditSurfaceGeometry(editBounds, display, 800, 600)
    expect(surface).toEqual({
      localBounds: { x: 200, y: 120, width: 400, height: 300 },
      scaleX: 2,
      scaleY: 2,
      scale: 2
    })
  })

  it('clamps loupe position inside safe areas on all four edges', () => {
    const display = { x: 0, y: 0, width: 1440, height: 900 }
    const safe = { top: 38, right: 0, bottom: 64, left: 0 }

    // Near bottom-right: flips up-left and clamps above the 64px bottom Dock safe area (maxY = 678).
    expect(computeLoupePosition({ x: 1420, y: 880 }, display, safe)).toEqual({
      left: 1266,
      top: 678
    })

    // Near top-left notch/menubar: stays below safe top and inside left margin.
    expect(computeLoupePosition({ x: 2, y: 4 }, display, safe)).toEqual({
      left: 18,
      top: 50
    })
  })

  it('keeps loupe center pixel aligned when sampling at (0, 0) and bottom-right corner', () => {
    const topLeft = computeLoupeSampleProjection(0, 0, 1440, 900, 2880, 1800, 16, 12, 160, 120)!
    // Center cell is at index (8, 6); sampling at (0, 0) leaves left 8 cells & top 6 cells empty.
    expect(topLeft.sx).toBe(0)
    expect(topLeft.sy).toBe(0)
    expect(topLeft.dx).toBe(80)
    expect(topLeft.dy).toBe(60)
    expect(topLeft.centerCellX).toBe(80)
    expect(topLeft.centerCellY).toBe(60)

    const bottomRight = computeLoupeSampleProjection(
      1439,
      899,
      1440,
      900,
      2880,
      1800,
      16,
      12,
      160,
      120
    )!
    expect(bottomRight.sx + bottomRight.sw).toBe(2880)
    expect(bottomRight.sy + bottomRight.sh).toBe(1800)
    expect(bottomRight.dx).toBe(0)
    expect(bottomRight.dy).toBe(0)
    // Width covers indices 0..8 inclusive = 9 cells -> 90px
    expect(bottomRight.dw).toBeCloseTo(90)
    expect(bottomRight.dh).toBeCloseTo(70)
  })

  it('flips style capsule below the toolbar when the toolbar sits near the top safe edge', () => {
    const display = { x: 0, y: 0, width: 1440, height: 900 }
    const safe = { top: 38, right: 0, bottom: 0, left: 0 }

    // Selection near bottom pushes toolbar above selection; when selection starts at y=96,
    // toolbar flips above to y=48 (within safe top=38+8=46), leaving no room for a 44px style capsule above it.
    const nearTop = computeToolbarLayout(
      { x: 100, y: 96, width: 400, height: 796 },
      display,
      safe,
      { width: 520, height: 38 }
    )
    expect(nearTop.top).toBe(48)
    expect(nearTop.styleCapsulePlacement).toBe('below')

    // Selection in the middle places toolbar below with ample room above for the style capsule.
    const middle = computeToolbarLayout(
      { x: 200, y: 200, width: 400, height: 300 },
      display,
      safe,
      { width: 520, height: 38 }
    )
    expect(middle.top).toBe(510)
    expect(middle.styleCapsulePlacement).toBe('above')
  })

  it('docks badges inside when selection or candidate touches the top safe area', () => {
    expect(shouldDockBadgeInside({ x: 10, y: 12, width: 200, height: 100 }, 24)).toBe(true)
    expect(shouldDockBadgeInside({ x: 10, y: 60, width: 200, height: 100 }, 24)).toBe(false)
  })

  it('guards editable controls and maps all advertised annotation tool shortcuts', () => {
    expect(isEditableEventTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true)
    expect(isEditableEventTarget({ tagName: 'SELECT' } as unknown as EventTarget)).toBe(true)
    expect(isEditableEventTarget({ tagName: 'TEXTAREA' } as unknown as EventTarget)).toBe(true)
    expect(
      isEditableEventTarget({ tagName: 'DIV', isContentEditable: true } as unknown as EventTarget)
    ).toBe(true)
    expect(isEditableEventTarget({ tagName: 'MAIN' } as unknown as EventTarget)).toBe(false)

    expect(resolveAnnotationToolShortcut('v')).toBe('select')
    expect(resolveAnnotationToolShortcut('R')).toBe('rectangle')
    expect(resolveAnnotationToolShortcut('o')).toBe('ellipse')
    expect(resolveAnnotationToolShortcut('a')).toBe('arrow')
    expect(resolveAnnotationToolShortcut('l')).toBe('line')
    expect(resolveAnnotationToolShortcut('p')).toBe('brush')
    expect(resolveAnnotationToolShortcut('t')).toBe('text')
    expect(resolveAnnotationToolShortcut('m')).toBe('pixelate')
    expect(resolveAnnotationToolShortcut('Enter')).toBeNull()
  })

  it('constrains Shift-dragged shapes to 1:1 and snaps Shift-dragged arrows to 15 degrees', () => {
    expect(
      constrainAnnotationEndpoint('rectangle', { x: 10, y: 20 }, { x: 60, y: 40 }, true)
    ).toEqual({ x: 60, y: 70 })

    expect(
      constrainAnnotationEndpoint('ellipse', { x: 100, y: 100 }, { x: 70, y: 40 }, true)
    ).toEqual({ x: 40, y: 40 })

    // Nearly horizontal arrow (angle ~3°) snaps cleanly to 0° horizontal.
    const snapped = constrainAnnotationEndpoint('arrow', { x: 0, y: 0 }, { x: 100, y: 5 }, true)
    expect(snapped.y).toBe(0)
    expect(snapped.x).toBeGreaterThan(95)
  })

  it('filters zero-span clicks and cycles corner radius presets cleanly', () => {
    expect(
      isMeaningfulAnnotation({
        id: '1',
        kind: 'rectangle',
        x: 0,
        y: 0,
        width: 1,
        height: 1,
        color: '#fff',
        strokeWidth: 2,
        filled: false
      })
    ).toBe(false)
    expect(
      isMeaningfulAnnotation({
        id: '2',
        kind: 'line',
        start: { x: 10, y: 10 },
        end: { x: 25, y: 10 },
        color: '#fff',
        strokeWidth: 2
      })
    ).toBe(true)

    expect(nextCornerRadiusPreset(0)).toBe(8)
    expect(nextCornerRadiusPreset(8)).toBe(16)
    expect(nextCornerRadiusPreset(16)).toBe(0)
  })

  it('records one undo entry for a completed object move instead of spamming per pixel', () => {
    const doc = new AnnotationDocument()
    doc.add({
      id: 'rect-1',
      kind: 'rectangle',
      x: 10,
      y: 20,
      width: 100,
      height: 50,
      color: '#ff3b30',
      strokeWidth: 4,
      filled: false
    })
    const initial = doc.objects[0]!
    const moved = AnnotationDocument.translate(initial, 40, 30)
    doc.replace(0, moved)

    expect(doc.canUndo).toBe(true)
    expect(doc.objects[0]).toMatchObject({ x: 50, y: 50 })

    // One undo returns straight back to the pre-drag coordinates.
    expect(doc.undo()).toBe(true)
    expect(doc.objects[0]).toMatchObject({ x: 10, y: 20 })
    expect(doc.canRedo).toBe(true)
  })

  it('samples RGBA and BGRA pixels directly from in-memory frame buffers without GPU readbacks', () => {
    const rgbaPixels = new Uint8ClampedArray([
      255,
      0,
      128,
      255, // (0,0) #FF0080
      10,
      20,
      30,
      255, // (1,0) #0A141E
      0,
      122,
      255,
      255, // (0,1) #007AFF
      1,
      2,
      3,
      255 // (1,1) #010203
    ])
    const rgba = sampleRgbFromPixelBuffer(
      { data: rgbaPixels, width: 2, height: 2, stride: 8, format: 'rgba' },
      0,
      1,
      2,
      2
    )
    expect(rgba).toEqual({ r: 0, g: 122, b: 255, hex: '#007AFF', rgb: '0, 122, 255' })

    const bgraPixels = new Uint8Array([
      255,
      122,
      0,
      255, // (0,0) BGRA -> RGB (0, 122, 255)
      30,
      20,
      10,
      255 // (1,0) BGRA -> RGB (10, 20, 30)
    ])
    const bgra = sampleRgbFromPixelBuffer(
      { data: bgraPixels, width: 2, height: 1, stride: 8, format: 'bgra' },
      1,
      0,
      2,
      1
    )
    expect(bgra).toEqual({ r: 10, g: 20, b: 30, hex: '#0A141E', rgb: '10, 20, 30' })
    expect(sampleRgbFromPixelBuffer(null, 0, 0, 2, 2)).toBeNull()
  })
})
