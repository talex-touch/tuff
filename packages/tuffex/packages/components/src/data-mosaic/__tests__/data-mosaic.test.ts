import type { MockInstance } from 'vitest'
import type { DataMosaicFrame } from '../src/engine'
import type { DataMosaicSampler } from '../src/sources'
import { mount } from '@vue/test-utils'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { h, nextTick } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { DATA_MOSAIC_DEFAULT_LABELS, TxDataMosaic } from '../index'
import { createDataMosaicRuntime, dataMosaicReveal, layoutDataMosaicGrid, renderDataMosaicFrame } from '../src/engine'
import { LAND_COLUMNS, LAND_ROWS, landCells, landCoverage } from '../src/land-mask'
import { defaultRampName, parseColor, prefersDarkInk, resolveDataMosaicRamp } from '../src/palettes'
import { createFieldSampler, createMediaSampler, createSourceSampler, fbm, hash2, noise2 } from '../src/sources'

const originalGetContext = HTMLCanvasElement.prototype.getContext
let getContext: MockInstance<HTMLCanvasElement['getContext']>

beforeAll(() => {
  getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => null)
})

afterAll(() => {
  HTMLCanvasElement.prototype.getContext = originalGetContext
  vi.restoreAllMocks()
})

interface Fill { x: number, y: number, side: number, fill: string, alpha: number }

/** A 2D context that records every filled square instead of drawing it. */
function recorder() {
  const fills: Fill[] = []
  let path: Array<[number, number, number]> = []
  const ctx = {
    globalAlpha: 1,
    fillStyle: '',
    imageSmoothingEnabled: true,
    setTransform: () => {},
    clearRect: () => {},
    save: () => {},
    restore: () => {},
    clip: () => {},
    drawImage: vi.fn(),
    beginPath: () => {
      path = []
    },
    rect: (x: number, y: number, w: number) => {
      path.push([x, y, w])
    },
    roundRect: (x: number, y: number, w: number) => {
      path.push([x, y, w])
    },
    fill: () => {
      for (const [x, y, side] of path)
        fills.push({ x, y, side, fill: String(ctx.fillStyle), alpha: ctx.globalAlpha })
    },
  }
  return { ctx: ctx as unknown as CanvasRenderingContext2D, fills }
}

/** A sampler over a function of stage pixels, with optional marker anchors. */
function sampler(value: (x: number, y: number) => number, anchors: number[] = []): DataMosaicSampler {
  return {
    begin: () => {},
    sample(x, y, out) {
      out.value = value(x, y)
      out.tone = Math.max(0, out.value)
      out.rgb = -1
    },
    anchors(out) {
      anchors.forEach((v, i) => {
        out[i] = v
      })
      return anchors.length / 2
    },
  }
}

function frame(overrides: Partial<DataMosaicFrame> = {}): DataMosaicFrame {
  return {
    width: 100,
    height: 60,
    dpr: 1,
    time: 0,
    reveal: 1,
    cell: 20,
    gap: 2,
    tileRadius: 0,
    digits: 'none',
    layout: 'grid',
    shrink: 0,
    threshold: 0.1,
    accents: 0,
    split: -1,
    ramp: resolveDataMosaicRamp('aurora', true, 'aurora'),
    sourceColours: false,
    accentFill: 'rgb(230, 162, 60)',
    accentDarkInk: true,
    inkFill: 'rgb(48, 49, 51)',
    inkDarkInk: false,
    fontFamily: 'sans-serif',
    ...overrides,
  }
}

function render(f: DataMosaicFrame, s: DataMosaicSampler) {
  const { ctx, fills } = recorder()
  const drawn = renderDataMosaicFrame(ctx, createDataMosaicRuntime(), s, f)
  return { drawn, fills }
}

describe('data mosaic engine', () => {
  it('fits whole cells into the stage, centred', () => {
    const rt = createDataMosaicRuntime()
    layoutDataMosaicGrid(rt, 105, 65, 20)
    expect([rt.cols, rt.rows, rt.originX, rt.originY]).toEqual([5, 3, 2.5, 2.5])
    layoutDataMosaicGrid(rt, 10, 10, 20)
    expect([rt.cols, rt.rows]).toEqual([1, 1])
  })

  it('draws one tile per cell at or above the threshold', () => {
    const { drawn, fills } = render(frame(), sampler(x => (x < 50 ? 0.8 : 0.05)))
    expect(drawn).toBe(6)
    expect(fills).toHaveLength(6)
    expect(fills[0]).toMatchObject({ x: 1, y: 1, side: 18, alpha: 1 })
  })

  it('fades tiles in just above the threshold and shrinks low values when asked', () => {
    const faded = render(frame(), sampler(() => 0.16)).fills[0]!
    expect(faded.alpha).toBeCloseTo(0.5, 5)
    const low = render(frame({ shrink: 1 }), sampler(() => 0.3)).fills[0]!
    const high = render(frame({ shrink: 1 }), sampler(() => 1)).fills[0]!
    expect(low.side).toBeLessThan(high.side)
    expect(high.side).toBe(18)
  })

  it('treats negative and NaN samples as empty cells', () => {
    expect(render(frame(), sampler(x => (x < 50 ? -1 : Number.NaN))).drawn).toBe(0)
  })

  it('merges flat 2×2 runs and splits steep cells into quarters in the adaptive layout', () => {
    const flat = render(frame({ layout: 'adaptive' }), sampler(() => 0.6))
    // Two merged blocks over rows 0–1, then the odd column and the last row one by one.
    expect(flat.drawn).toBe(9)
    expect(flat.fills.filter(f => f.side === 38)).toHaveLength(2)

    const step = render(frame({ layout: 'adaptive' }), sampler(x => (x < 50 ? 0.9 : 0.3)))
    expect(step.fills.some(f => f.side === 8)).toBe(true)
    expect(render(frame(), sampler(x => (x < 50 ? 0.9 : 0.3))).fills.every(f => f.side === 18)).toBe(true)
  })

  it('pins markers to anchor cells, keeps them whole and out of merges', () => {
    const { fills } = render(
      frame({ layout: 'adaptive', accents: 2, shrink: 1 }),
      sampler(() => 0.6, [30, 30, 70, 30, 10, 50]),
    )
    const accent = fills.filter(f => f.fill === 'rgb(230, 162, 60)')
    const ink = fills.filter(f => f.fill === 'rgb(48, 49, 51)')
    expect(accent).toEqual([expect.objectContaining({ x: 21, y: 21, side: 18, alpha: 1 })])
    expect(ink).toEqual([expect.objectContaining({ x: 61, y: 21, side: 18 })])
    // The block holding the accent is drawn cell by cell rather than merged.
    expect(fills.some(f => f.side === 38 && f.x < 40 && f.y < 40)).toBe(false)
  })

  it('skips markers whose anchor is off the grid, empty or not a number', () => {
    const { ctx, fills } = recorder()
    const rt = createDataMosaicRuntime()
    renderDataMosaicFrame(ctx, rt, sampler(x => (x < 50 ? 0.6 : 0), [Number.NaN, 0, 90, 30, 500, 30]), frame({ accents: 3 }))
    expect(fills.some(f => f.fill === 'rgb(230, 162, 60)' || f.fill === 'rgb(48, 49, 51)')).toBe(false)
    // Drawing already passes over empty cells, so check that none was given a marker either.
    expect(rt.accent.every(marker => marker < 0)).toBe(true)
  })

  it('leaves the cells behind the divider to the source painter', () => {
    const paint = vi.fn(() => true)
    const s = { ...sampler(() => 0.8), paint }
    const { drawn, fills } = render(frame({ split: 0.5 }), s)
    expect(paint).toHaveBeenCalledWith(expect.anything(), 100, 60)
    expect(drawn).toBe(9)
    expect(fills.every(f => f.x >= 40)).toBe(true)
  })

  it('grows tiles in from the centre as the reveal rises', () => {
    const f = (reveal: number) => frame({ width: 200, height: 200, reveal })
    const s = sampler(() => 0.7)
    const meanDistance = (fills: Fill[]) =>
      fills.reduce((sum, t) => sum + Math.hypot(t.x + t.side / 2 - 100, t.y + t.side / 2 - 100), 0) / fills.length
    expect(render(f(0), s).drawn).toBe(0)
    const early = render(f(0.4), s)
    const full = render(f(1), s)
    expect(full.drawn).toBe(100)
    expect(early.drawn).toBeGreaterThan(0)
    expect(early.drawn).toBeLessThan(100)
    expect(meanDistance(early.fills)).toBeLessThan(meanDistance(full.fills))
  })

  it('times the reveal: intro, hold, and a cycle that shrinks away and grows again', () => {
    expect(dataMosaicReveal(0, false, 0)).toBe(1)
    expect(dataMosaicReveal(0, true, 0)).toBe(0)
    expect(dataMosaicReveal(0.9, true, 0)).toBeCloseTo(0.5, 5)
    expect(dataMosaicReveal(5, true, 0)).toBe(1)

    expect(dataMosaicReveal(0, true, 8)).toBe(0)
    expect(dataMosaicReveal(3, true, 8)).toBe(1)
    expect(dataMosaicReveal(7.05, true, 8)).toBeCloseTo(0.5, 5)
    expect(dataMosaicReveal(7.8, true, 8)).toBe(0)
    expect(dataMosaicReveal(8.9, true, 8)).toBeCloseTo(0.5, 5)
    // Without the intro the first cycle starts grown.
    expect(dataMosaicReveal(0, false, 8)).toBe(1)
    // A cycle too short to fit the phases is stretched rather than skipping them.
    expect(dataMosaicReveal(1.8, true, 1)).toBe(1)
  })
})

describe('data mosaic sources', () => {
  it('draws the same field for the same time, with lit and empty cells', () => {
    for (const source of ['fluid', 'globe', 'bloom'] as const) {
      const sample = (t: number) => {
        const s = createSourceSampler(source)
        s.begin({ width: 360, height: 450, cell: 16, time: t })
        const out = { value: 0, tone: 0, rgb: 0 }
        const values: number[] = []
        for (let y = 8; y < 450; y += 16) {
          for (let x = 8; x < 360; x += 16) {
            s.sample(x, y, out)
            values.push(out.value)
          }
        }
        return values
      }
      const a = sample(3)
      expect(sample(3), source).toEqual(a)
      expect(sample(6), source).not.toEqual(a)
      const lit = a.filter(v => v >= 0.04).length
      expect(lit, source).toBeGreaterThan(a.length * 0.1)
      expect(lit, source).toBeLessThan(a.length * 0.95)
    }
  })

  it('hides globe markers on the far side', () => {
    const globe = createSourceSampler('globe')
    const anchors = new Float32Array(16)
    let hidden = 0
    for (let t = 0; t < 20; t += 1) {
      globe.begin({ width: 300, height: 300, cell: 16, time: t })
      const n = globe.anchors(anchors)
      expect(n).toBe(8)
      for (let k = 0; k < n; k++)
        hidden += Number.isNaN(anchors[k * 2]!) ? 1 : 0
    }
    expect(hidden).toBeGreaterThan(0)
    expect(hidden).toBeLessThan(160)
  })

  it('keeps a turning globe inside the ring even with tiles too large for the stage', () => {
    const globe = createSourceSampler('globe')
    const out = { value: 0, tone: 0, rgb: 0 }
    const ground = new Set<number>()
    const ring = new Set<number>()
    for (let t = 0; t < 20; t++) {
      globe.begin({ width: 200, height: 200, cell: 40, time: t })
      // 0.3 and 0.7 stage units from the centre: the ground turns under the first, the ring stands still at the second.
      globe.sample(130, 100, out)
      ground.add(out.value)
      globe.sample(170, 100, out)
      ring.add(out.value)
    }
    expect(ground.size).toBeGreaterThan(1)
    expect(ring.size).toBe(1)
  })

  it('hands a field normalised coordinates and field time', () => {
    const field = vi.fn(() => 0.25)
    const s = createFieldSampler(field)
    s.begin({ width: 200, height: 100, cell: 10, time: 4 })
    const out = { value: 0, tone: 0, rgb: 0 }
    s.sample(50, 25, out)
    expect(field).toHaveBeenCalledWith(0.25, 0.25, 4)
    expect(out).toEqual({ value: 0.25, tone: 0.25, rgb: -1 })
    createFieldSampler(() => Number.NaN).sample(1, 1, out)
    expect(out.tone).toBe(0)
  })

  it('reports a tainted media source once, and retries one that is not ready', () => {
    const onUnreadable = vi.fn()
    const tainted = {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      getImageData: vi.fn(() => {
        throw new DOMException('tainted', 'SecurityError')
      }),
    }
    getContext.mockImplementationOnce(() => tainted as never)
    const media = createMediaSampler(onUnreadable)
    media.setSource({ width: 40, height: 20 } as unknown as CanvasImageSource, false)
    media.begin({ width: 100, height: 50, cell: 10, time: 0 })
    media.begin({ width: 100, height: 50, cell: 10, time: 0 })
    expect(onUnreadable).toHaveBeenCalledTimes(1)
    expect(tainted.getImageData).toHaveBeenCalledTimes(1)

    let ready = false
    const late = {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => {
        if (!ready)
          throw new Error('not decoded yet')
        return { data: new Uint8ClampedArray(w * h * 4).fill(255) }
      }),
    }
    getContext.mockImplementationOnce(() => late as never)
    const retry = createMediaSampler(onUnreadable)
    retry.setSource({ width: 40, height: 20 } as unknown as CanvasImageSource, false)
    const out = { value: 0, tone: 0, rgb: 0 }
    retry.begin({ width: 100, height: 50, cell: 10, time: 0 })
    retry.sample(50, 25, out)
    expect(out.value).toBe(-1)
    ready = true
    retry.begin({ width: 100, height: 50, cell: 10, time: 0 })
    retry.sample(50, 25, out)
    expect(out.value).toBeCloseTo(1, 6)
    expect(out.rgb).toBe(0xFFFFFF)
    expect(onUnreadable).toHaveBeenCalledTimes(1)
  })

  it('paints the source behind the divider, or declines so the field preview draws', () => {
    const media = createMediaSampler(() => {})
    const ctx = { drawImage: vi.fn() }
    expect(media.paint!(ctx as never, 100, 50)).toBe(false)
    media.setSource({ width: 40, height: 20 } as unknown as CanvasImageSource, true)
    expect(media.paint!(ctx as never, 100, 50)).toBe(true)
    expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 40, 20, 0, 0, 100, 50)
    ctx.drawImage.mockImplementation(() => {
      throw new Error('broken')
    })
    expect(media.paint!(ctx as never, 100, 50)).toBe(false)
  })

  it('draws deterministic noise in range', () => {
    expect(noise2(1.3, 2.7)).toBe(noise2(1.3, 2.7))
    expect(fbm(0.4, 9.1)).toBe(fbm(0.4, 9.1))
    for (let i = 0; i < 200; i++) {
      const f = fbm(i * 0.37, i * 0.21)
      const n = hash2(i, i * 7)
      expect(f).toBeGreaterThanOrEqual(0)
      expect(f).toBeLessThanOrEqual(1)
      expect(n).toBeGreaterThanOrEqual(0)
      expect(n).toBeLessThan(1)
    }
  })
})

describe('data mosaic land mask', () => {
  it('decodes a 144 × 72 grid with about a third of it land', () => {
    const cells = landCells()
    expect(cells).toHaveLength(LAND_COLUMNS * LAND_ROWS)
    expect(LAND_COLUMNS * LAND_ROWS).toBe(144 * 72)
    const share = cells.reduce((sum, c) => sum + c, 0) / cells.length
    expect(share).toBeGreaterThan(0.25)
    expect(share).toBeLessThan(0.4)
  })

  it('knows land from sea', () => {
    expect(landCoverage(23, 13)).toBeGreaterThan(0.9) // Sahara
    expect(landCoverage(72, -40)).toBeGreaterThan(0.9) // Greenland
    expect(landCoverage(-85, 0)).toBeGreaterThan(0.9) // Antarctica
    expect(landCoverage(0, -140)).toBeLessThan(0.1) // Pacific
    expect(landCoverage(-30, -20)).toBeLessThan(0.1) // South Atlantic
    // Longitude wraps across the date line.
    expect(landCoverage(65, 180)).toBe(landCoverage(65, -180))
  })
})

describe('data mosaic palettes', () => {
  it('builds 64-step ramps between the named stops', () => {
    const dark = resolveDataMosaicRamp('aurora', true, 'iris')
    expect(dark.fills).toHaveLength(64)
    expect(dark.rgb[0]).toBe(0x141A4D)
    expect(dark.rgb[63]).toBe(0xD3DC72)
    expect(dark.fills[0]).toBe('rgb(20, 26, 77)')
    expect(resolveDataMosaicRamp('aurora', false, 'iris').rgb[0]).not.toBe(dark.rgb[0])
  })

  it('picks a default ramp per source', () => {
    expect(defaultRampName('fluid')).toBe('aurora')
    expect(defaultRampName('globe')).toBe('violet')
    expect(defaultRampName('bloom')).toBe('iris')
    expect(defaultRampName('image')).toBe('aurora')
    expect(defaultRampName('field')).toBe('aurora')
  })

  it('reads CSS colours, and spreads a custom list evenly', () => {
    expect(parseColor('#abc')).toBe(0xAABBCC)
    expect(parseColor(' #A1B2C3 ')).toBe(0xA1B2C3)
    expect(parseColor('#a1b2c380')).toBe(0xA1B2C3)
    expect(parseColor('rgb(1, 2, 3)')).toBe(0x010203)
    expect(parseColor('rgba(1 2 3 / 0.5)')).toBe(0x010203)
    expect(parseColor('')).toBe(-1)
    const ramp = resolveDataMosaicRamp(['#000000', '#ffffff'], false, 'iris')
    expect(ramp.rgb[0]).toBe(0)
    expect(ramp.rgb[63]).toBe(0xFFFFFF)
    expect((ramp.rgb[32]! >> 16) & 255).toBeGreaterThan(120)
  })

  it('skips unreadable colours, and falls back when none can be read', () => {
    const onInvalid = vi.fn()
    const ramp = resolveDataMosaicRamp(['#000000', 'not-a-colour', 'rgb(255, 0, 0)'], true, 'iris', onInvalid)
    expect(onInvalid).toHaveBeenCalledWith('not-a-colour')
    expect(ramp.rgb[63]).toBe(0xFF0000)
    const fallback = resolveDataMosaicRamp(['nope', 'nada'], false, 'iris')
    expect(fallback).toBe(resolveDataMosaicRamp('iris', false, 'aurora'))
    expect(resolveDataMosaicRamp('source', false, 'violet')).toBe(resolveDataMosaicRamp('violet', false, 'aurora'))
  })

  it('switches digits to dark ink on light tiles', () => {
    expect(prefersDarkInk(0xFFFFFF)).toBe(true)
    expect(prefersDarkInk(0x000000)).toBe(false)
    expect(prefersDarkInk(0xC04EE8)).toBe(false)
    expect(prefersDarkInk(0xE05FD6)).toBe(true)
  })
})

describe('txDataMosaic component', () => {
  it('renders a labelled canvas and reports what it samples', async () => {
    const wrapper = mount(TxDataMosaic)
    const canvas = wrapper.find('canvas')
    expect(canvas.attributes('role')).toBe('img')
    expect(canvas.attributes('aria-label')).toBe(DATA_MOSAIC_DEFAULT_LABELS.stage)
    expect(wrapper.attributes('data-source')).toBe('fluid')
    expect(wrapper.attributes('data-stage')).toBe('adaptive')
    expect(wrapper.attributes('data-layout')).toBe('grid')

    await wrapper.setProps({ source: 'globe', stage: 'obsidian', layout: 'adaptive', labels: { stage: 'Globe mosaic' } })
    expect(wrapper.attributes('data-source')).toBe('globe')
    expect(wrapper.classes()).toContain('tx-data-mosaic--obsidian')
    expect(canvas.attributes('aria-label')).toBe('Globe mosaic')
    await wrapper.setProps({ ariaLabel: 'Sales by region' })
    expect(canvas.attributes('aria-label')).toBe('Sales by region')

    await wrapper.setProps({ field: () => 0.5 })
    expect(wrapper.attributes('data-source')).toBe('field')
    await wrapper.setProps({ src: '/mosaic.png' })
    expect(wrapper.attributes('data-source')).toBe('image')
    wrapper.unmount()
  })

  it('shows the divider only with a split, and moves it from the keyboard', async () => {
    const plain = mount(TxDataMosaic)
    expect(plain.find('[role="slider"]').exists()).toBe(false)
    plain.unmount()

    const wrapper = mount(TxDataMosaic, { props: { split: 0.5 } })
    const divider = wrapper.find('[role="slider"]')
    expect(divider.attributes()).toMatchObject({
      'aria-label': DATA_MOSAIC_DEFAULT_LABELS.split,
      'aria-valuemin': '0',
      'aria-valuemax': '100',
      'aria-valuenow': '50',
      'aria-valuetext': '50%',
      'tabindex': '0',
    })
    expect(divider.attributes('style')).toContain('left: 50%')

    await divider.trigger('keydown', { key: 'ArrowRight' })
    await divider.trigger('keydown', { key: 'End' })
    await divider.trigger('keydown', { key: 'PageDown' })
    await divider.trigger('keydown', { key: 'Home' })
    await divider.trigger('keydown', { key: 'ArrowLeft' })
    await divider.trigger('keydown', { key: 'a' })
    expect(wrapper.emitted('update:split')).toEqual([[0.51], [1], [0.9], [0]])
    expect(divider.attributes('aria-valuenow')).toBe('0')

    await wrapper.setProps({ split: 0.25 })
    expect(divider.attributes('aria-valuenow')).toBe('25')
    wrapper.unmount()
  })

  it('exposes replay, rebuild and the tile count', () => {
    const wrapper = mount(TxDataMosaic)
    expect(typeof wrapper.vm.replay).toBe('function')
    expect(typeof wrapper.vm.rebuild).toBe('function')
    wrapper.vm.replay()
    wrapper.vm.rebuild()
    // No 2D context under jsdom, so nothing is drawn.
    expect(wrapper.vm.count).toBe(0)
    wrapper.unmount()
  })

  it('warns once about a palette colour it cannot read', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const wrapper = mount(TxDataMosaic, { props: { palette: ['#123456', 'unreadable-colour', 'also-unreadable'] } })
    await nextTick()
    const calls = warn.mock.calls.filter(call => String(call[0]).startsWith('[TxDataMosaic]'))
    expect(calls).toHaveLength(1)
    expect(String(calls[0]![0])).toContain('unreadable-colour')
    wrapper.unmount()
    warn.mockRestore()
  })

  it('renders on the server without touching the browser', async () => {
    const html = await renderToString(h(TxDataMosaic, { source: 'bloom' }))
    expect(html).toContain('tx-data-mosaic--adaptive')
    expect(html).toContain('role="img"')
    expect(html).toContain('data-source="bloom"')
    expect(html).not.toContain('role="slider"')
    const split = await renderToString(h(TxDataMosaic, { split: 0.3 }))
    expect(split).toContain('role="slider"')
    expect(split).toContain('aria-valuenow="30"')
  })
})
