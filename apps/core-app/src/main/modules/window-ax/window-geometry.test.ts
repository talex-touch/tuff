import { describe, expect, it } from 'vitest'
import {
  axRectToCocoaRect,
  cocoaRectToAxRect,
  computeWindowCommandFrame,
  findDisplayForRect,
  searchWindowCommands,
  WINDOW_GEOMETRY_CATALOG,
  WINDOW_GEOMETRY_COMMAND_IDS,
  WindowFrameHistory,
  type DisplayBounds
} from './index'

const PRIMARY_DISPLAY: DisplayBounds = Object.freeze({
  id: 'cg-1',
  index: 0,
  isPrimary: true,
  frame: { x: 0, y: 0, width: 1920, height: 1080 },
  visibleFrame: { x: 0, y: 25, width: 1920, height: 1005 }
})

const SECONDARY_RIGHT_DISPLAY: DisplayBounds = Object.freeze({
  id: 'cg-2',
  index: 1,
  isPrimary: false,
  frame: { x: 1920, y: 0, width: 2560, height: 1440 },
  visibleFrame: { x: 1920, y: 25, width: 2560, height: 1415 }
})

const SECONDARY_LEFT_DISPLAY: DisplayBounds = Object.freeze({
  id: 'cg-3',
  index: 2,
  isPrimary: false,
  frame: { x: -1440, y: 180, width: 1440, height: 900 },
  visibleFrame: { x: -1440, y: 205, width: 1440, height: 875 }
})

describe('window-ax geometry engine (43 built-in commands)', () => {
  it('exposes at least 36 unique window commands with complete catalog metadata', () => {
    expect(WINDOW_GEOMETRY_COMMAND_IDS.length).toBeGreaterThanOrEqual(36)
    expect(WINDOW_GEOMETRY_COMMAND_IDS.length).toBe(43)
    expect(WINDOW_GEOMETRY_CATALOG.length).toBe(WINDOW_GEOMETRY_COMMAND_IDS.length)
    expect(new Set(WINDOW_GEOMETRY_CATALOG.map((c) => c.id)).size).toBe(
      WINDOW_GEOMETRY_COMMAND_IDS.length
    )
    for (const cmd of WINDOW_GEOMETRY_CATALOG) {
      expect(cmd.title.length).toBeGreaterThan(0)
      expect(cmd.titleZh.length).toBeGreaterThan(0)
      expect(cmd.keywords.length).toBeGreaterThan(0)
    }
  })

  it('converts macOS AppKit Cocoa coordinates to AX top-left coordinates accurately', () => {
    // Primary 1920x1080 with 25px menu bar at top and 50px Dock at bottom:
    // Cocoa visibleFrame has origin.y = 50, height = 1005 -> AX y = 1080 - (50 + 1005) = 25
    const axVisible = cocoaRectToAxRect({ x: 0, y: 50, width: 1920, height: 1005 }, 1080)
    expect(axVisible).toEqual({ x: 0, y: 25, width: 1920, height: 1005 })
    expect(axRectToCocoaRect(axVisible, 1080)).toEqual({ x: 0, y: 50, width: 1920, height: 1005 })

    // Secondary screen stacked above primary (Cocoa origin.y = 1080, height = 900 -> AX y = -900)
    const axAbove = cocoaRectToAxRect({ x: 0, y: 1080, width: 1440, height: 900 }, 1080)
    expect(axAbove).toEqual({ x: 0, y: -900, width: 1440, height: 900 })
  })

  it('computes exact frames for halves, thirds, quarters, and sixths', () => {
    const start = { x: 200, y: 100, width: 800, height: 600 }
    const displays = [PRIMARY_DISPLAY]

    // Halves
    expect(computeWindowCommandFrame('left-half', start, displays)).toEqual({
      x: 0,
      y: 25,
      width: 960,
      height: 1005
    })
    expect(computeWindowCommandFrame('right-half', start, displays)).toEqual({
      x: 960,
      y: 25,
      width: 960,
      height: 1005
    })
    expect(computeWindowCommandFrame('top-half', start, displays)).toEqual({
      x: 0,
      y: 25,
      width: 1920,
      height: 503
    })
    expect(computeWindowCommandFrame('bottom-half', start, displays)).toEqual({
      x: 0,
      y: 528,
      width: 1920,
      height: 502
    })

    // Thirds
    expect(computeWindowCommandFrame('first-third', start, displays)).toEqual({
      x: 0,
      y: 25,
      width: 640,
      height: 1005
    })
    expect(computeWindowCommandFrame('center-third', start, displays)).toEqual({
      x: 640,
      y: 25,
      width: 640,
      height: 1005
    })
    expect(computeWindowCommandFrame('last-third', start, displays)).toEqual({
      x: 1280,
      y: 25,
      width: 640,
      height: 1005
    })
    expect(computeWindowCommandFrame('first-two-thirds', start, displays)).toEqual({
      x: 0,
      y: 25,
      width: 1280,
      height: 1005
    })
    expect(computeWindowCommandFrame('last-two-thirds', start, displays)).toEqual({
      x: 640,
      y: 25,
      width: 1280,
      height: 1005
    })

    // Quarters
    expect(computeWindowCommandFrame('top-left-quarter', start, displays)).toEqual({
      x: 0,
      y: 25,
      width: 960,
      height: 503
    })
    expect(computeWindowCommandFrame('top-right-quarter', start, displays)).toEqual({
      x: 960,
      y: 25,
      width: 960,
      height: 503
    })
    expect(computeWindowCommandFrame('bottom-left-quarter', start, displays)).toEqual({
      x: 0,
      y: 528,
      width: 960,
      height: 502
    })
    expect(computeWindowCommandFrame('bottom-right-quarter', start, displays)).toEqual({
      x: 960,
      y: 528,
      width: 960,
      height: 502
    })

    // Sixths cover full visible frame with zero gaps
    const sixths = [
      'top-left-sixth',
      'top-center-sixth',
      'top-right-sixth',
      'bottom-left-sixth',
      'bottom-center-sixth',
      'bottom-right-sixth'
    ] as const
    const sixthFrames = sixths.map((cmd) => computeWindowCommandFrame(cmd, start, displays)!)
    const totalArea = sixthFrames.reduce((acc, f) => acc + f.width * f.height, 0)
    expect(totalArea).toBe(PRIMARY_DISPLAY.visibleFrame.width * PRIMARY_DISPLAY.visibleFrame.height)
    expect(sixthFrames[0]).toEqual({ x: 0, y: 25, width: 640, height: 503 })
    expect(sixthFrames[5]).toEqual({ x: 1280, y: 528, width: 640, height: 502 })
  })

  it('computes sizing, centering, resize, nudge, and edge snap commands with clamping', () => {
    const start = { x: 200, y: 150, width: 800, height: 600 }
    const displays = [PRIMARY_DISPLAY]

    expect(computeWindowCommandFrame('center', start, displays)).toEqual({
      x: 560,
      y: 228,
      width: 800,
      height: 600
    })
    expect(computeWindowCommandFrame('maximize', start, displays)).toEqual(
      PRIMARY_DISPLAY.visibleFrame
    )
    const almost = computeWindowCommandFrame('almost-maximize', start, displays)!
    expect(almost.width).toBe(Math.round(1920 * 0.9))
    expect(almost.height).toBe(Math.round(1005 * 0.9))

    const reasonable = computeWindowCommandFrame('reasonable-size', start, displays)!
    expect(reasonable.width).toBe(1280)
    expect(reasonable.height).toBe(Math.round(1005 * 0.84))

    expect(computeWindowCommandFrame('maximize-height', start, displays)).toEqual({
      x: 200,
      y: 25,
      width: 800,
      height: 1005
    })
    expect(computeWindowCommandFrame('maximize-width', start, displays)).toEqual({
      x: 0,
      y: 150,
      width: 1920,
      height: 600
    })

    const larger = computeWindowCommandFrame('make-larger', start, displays)!
    expect(larger.width).toBeGreaterThan(start.width)
    expect(larger.height).toBeGreaterThan(start.height)

    const smaller = computeWindowCommandFrame('make-smaller', start, displays)!
    expect(smaller.width).toBeLessThan(start.width)
    expect(smaller.height).toBeLessThan(start.height)

    // Min-size clamping prevents collapsing a tiny window
    const tiny = { x: 100, y: 100, width: 320, height: 240 }
    const shrunkTiny = computeWindowCommandFrame('make-smaller', tiny, displays)!
    expect(shrunkTiny.width).toBe(320)
    expect(shrunkTiny.height).toBe(240)

    expect(computeWindowCommandFrame('make-wider', start, displays)!.width).toBeGreaterThan(800)
    expect(computeWindowCommandFrame('make-narrower', start, displays)!.width).toBeLessThan(800)

    // Nudge + clamping at display boundary
    expect(
      computeWindowCommandFrame('nudge-up', { x: 10, y: 40, width: 500, height: 400 }, displays)!.y
    ).toBe(25)
    expect(computeWindowCommandFrame('nudge-down', start, displays)!.y).toBe(198)
    expect(computeWindowCommandFrame('nudge-left', start, displays)!.x).toBe(152)
    expect(computeWindowCommandFrame('nudge-right', start, displays)!.x).toBe(248)

    // Snap edges
    expect(computeWindowCommandFrame('snap-top-edge', start, displays)).toEqual({
      x: 200,
      y: 25,
      width: 800,
      height: 600
    })
    expect(computeWindowCommandFrame('snap-bottom-edge', start, displays)).toEqual({
      x: 200,
      y: 430,
      width: 800,
      height: 600
    })
    expect(computeWindowCommandFrame('snap-left-edge', start, displays)).toEqual({
      x: 0,
      y: 150,
      width: 800,
      height: 600
    })
    expect(computeWindowCommandFrame('snap-right-edge', start, displays)).toEqual({
      x: 1120,
      y: 150,
      width: 800,
      height: 600
    })
  })

  it('moves windows cleanly across ordered multi-display layouts preserving relative bounds', () => {
    const displays = [PRIMARY_DISPLAY, SECONDARY_RIGHT_DISPLAY, SECONDARY_LEFT_DISPLAY]
    // Left half of PRIMARY (0..960, 25..1030)
    const leftHalfPrimary = { x: 0, y: 25, width: 960, height: 1005 }
    expect(findDisplayForRect(leftHalfPrimary, displays).id).toBe('cg-1')

    // Ordered left-to-right: LEFT (-1440), PRIMARY (0), RIGHT (1920)
    const movedNext = computeWindowCommandFrame('next-display', leftHalfPrimary, displays)!
    expect(movedNext.x).toBe(1920)
    expect(movedNext.y).toBe(25)
    expect(movedNext.width).toBe(1280) // 50% of 2560
    expect(movedNext.height).toBe(1415) // 100% of 1415

    const movedPrev = computeWindowCommandFrame('previous-display', leftHalfPrimary, displays)!
    expect(movedPrev.x).toBe(-1440)
    expect(movedPrev.y).toBe(205)
    expect(movedPrev.width).toBe(720) // 50% of 1440
    expect(movedPrev.height).toBe(875) // 100% of 875
  })

  it('maintains bounded LRU previous-frame history per stable window ID', () => {
    const history = new WindowFrameHistory(2, 2)
    history.record('42:id:1', { x: 10, y: 20, width: 500, height: 400 })
    history.record('42:id:1', { x: 10, y: 20, width: 500, height: 400 }) // deduped
    history.record('42:id:1', { x: 30, y: 40, width: 600, height: 500 })
    history.record('42:id:1', { x: 50, y: 60, width: 700, height: 600 }) // trims depth to 2
    history.record('42:id:2', { x: 0, y: 0, width: 800, height: 600 })
    history.record('42:id:3', { x: 100, y: 100, width: 900, height: 700 }) // evicts 42:id:1

    expect(history.size).toBe(2)
    expect(history.pop('42:id:1')).toBeNull()
    expect(history.pop('42:id:3')).toEqual({ x: 100, y: 100, width: 900, height: 700 })
    expect(history.pop('42:id:3')).toBeNull()
  })

  it('searches commands across English, Chinese, and filters macOS-only space commands on win32', () => {
    const macAll = searchWindowCommands('', 'darwin')
    const winAll = searchWindowCommands('', 'win32')
    expect(macAll.length).toBe(43)
    expect(winAll.length).toBe(41)
    expect(winAll.some((c) => c.id === 'next-space')).toBe(false)

    expect(searchWindowCommands('left half', 'darwin')[0]?.id).toBe('left-half')
    expect(searchWindowCommands('六宫格', 'darwin')).toHaveLength(6)
    expect(searchWindowCommands('下一显示器', 'darwin')[0]?.id).toBe('next-display')
  })
})
