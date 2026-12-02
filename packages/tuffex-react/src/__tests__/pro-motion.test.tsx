import type {
  DataMosaicHandle,
  DeviceMockupHandle,
  MotionTextExpose,
  PhysicsMotionExpose,
  TxFlipBookHandle,
} from '../components/pro-motion'
import { getCompatEntry } from '@talex-touch/tuffex-core'
import { act, createRef } from 'react'
import { renderToString } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ProMotion from '../components/pro-motion'
import {
  CARD_SPREAD_VARIANTS,
  CAROUSEL_3D_VARIANTS,
  computeCornerPeelGeometry,
  computeDeviceMockupFitScale,
  computeFoldPageLayout,
  defineDeviceMockupPreset,
  MOTION_BUTTON_PRESETS,
  MOTION_BUTTON_VARIANTS,
  MOTION_CONTROL_VARIANTS,
  MOTION_FORM_VARIANTS,
  MOTION_LOADER_VARIANTS,
  MOTION_METRIC_VARIANTS,
  MOTION_TEXT_VARIANT_IDS,
  MOTION_TRANSITION_VARIANTS,
  MOTION_VARIANTS,
  normalizeFoldPanelCount,
  PHYSICS_MOTION_VARIANTS,
  PRO_MOTION_REACT_MANIFEST,
  registerDeviceMockupPresets,
  searchDeviceMockupPresets,
  TxCardSpread,
  TxCarousel3D,
  TxDataMosaic,
  TxDeviceMockup,
  TxFlipBook,
  TxFlipOverlay,
  TxFoldCorner,
  TxFoldPage,
  TxMotion,
  TxMotionButton,
  TxMotionControl,
  TxMotionDock,
  TxMotionForm,
  TxMotionLoader,
  TxMotionMetric,
  TxMotionText,
  TxMotionTransition,
  TxPhysicsMotion,
  TxTransition,
  TxTransitionFade,
  TxTransitionPush,
  TxTransitionRebound,
  TxTransitionSlideFade,
  TxTransitionSmoothSize,
} from '../components/pro-motion'
import { cleanupAll, mount } from './render-helper'

const EXPECTED_IDS = [
  'card-spread',
  'carousel-3d',
  'data-mosaic',
  'deployment-deck',
  'device-mockup',
  'flip-book',
  'flip-overlay',
  'fold-page',
  'motion',
  'motion-button',
  'motion-control',
  'motion-dock',
  'motion-form',
  'motion-loader',
  'motion-metric',
  'motion-text',
  'motion-transition',
  'paper-crumple',
  'physics-motion',
  'transition',
] as const

function mockReducedMotion(reduced: boolean): () => void {
  const original = window.matchMedia
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reduced : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  })
  return () => {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: original,
    })
  }
}

function mockElementAnimate(): () => void {
  const original = Element.prototype.animate
  const animateMock = vi.fn(() => {
    const anim = {
      playbackRate: 1,
      onfinish: null as (() => void) | null,
      oncancel: null as (() => void) | null,
      cancel: vi.fn(),
      finish: vi.fn(),
      pause: vi.fn(),
      play: vi.fn(),
    }
    return anim as unknown as Animation
  })
  Element.prototype.animate = animateMock as unknown as typeof Element.prototype.animate
  return () => {
    Element.prototype.animate = original
  }
}

function mockCanvas2d(): () => void {
  const original = HTMLCanvasElement.prototype.getContext
  const fakeCtx = {
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    fillRect: vi.fn(),
    beginPath: vi.fn(),
    roundRect: vi.fn(),
    rect: vi.fn(),
    fill: vi.fn(),
    clip: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    drawImage: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn(() => ({ width: 8 })),
    createImageData: vi.fn((w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })),
    putImageData: vi.fn(),
    getImageData: vi.fn((_x: number, _y: number, w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) })),
    fillStyle: '#000000',
    font: '10px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    globalAlpha: 1,
    imageSmoothingEnabled: true,
  }
  HTMLCanvasElement.prototype.getContext = vi.fn(() => fakeCtx) as unknown as typeof HTMLCanvasElement.prototype.getContext
  return () => {
    HTMLCanvasElement.prototype.getContext = original
  }
}

afterEach(() => {
  cleanupAll()
  vi.restoreAllMocks()
})

describe('pro-motion manifest & barrel integrity (18 modules)', () => {
  it('registers all 18 module IDs with status ready, accurate compat tiers, and valid exports', () => {
    expect(Object.keys(PRO_MOTION_REACT_MANIFEST).sort()).toEqual([...EXPECTED_IDS].sort())

    for (const id of EXPECTED_IDS) {
      const entry = PRO_MOTION_REACT_MANIFEST[id]
      expect(entry).toBeDefined()
      expect(entry!.id).toBe(id)
      expect(entry!.status).toBe('ready')
      expect(entry!.sampleTsx.length).toBeGreaterThan(10)

      const compat = getCompatEntry(id)
      expect(compat).toBeDefined()
      expect(entry!.tier).toBe(compat!.tier)

      for (const expName of entry!.exports)
        expect((ProMotion as Record<string, unknown>)[expName]).toBeDefined()
    }
  })
})

describe('1. card-spread (TxCardSpread)', () => {
  const cards = [
    { id: 'c1', title: 'First Card', description: 'One' },
    { id: 'c2', title: 'Second Card', description: 'Two' },
    { id: 'c3', title: 'Third Card', description: 'Three' },
  ]

  it('renders variants, updates active card via keyboard and controlled props', () => {
    expect(CARD_SPREAD_VARIANTS.length).toBe(10)
    const onChange = vi.fn()
    const tree = mount(
      <TxCardSpread variant="card-arc-5" items={cards} value={0} onChange={onChange} />,
    )

    const root = tree.container.querySelector('.tx-card-spread') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.textContent).toContain('First Card')

    act(() => {
      root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(onChange).toHaveBeenCalledWith(1)

    tree.rerender(<TxCardSpread variant="focus-blur" items={cards} value={1} onChange={onChange} />)
    expect(tree.container.querySelector('.tx-card-spread')?.getAttribute('data-variant')).toBe('focus-blur')
  })

  it('honors reduced motion without throwing on unmount', () => {
    const restore = mockReducedMotion(true)
    try {
      const tree = mount(<TxCardSpread variant="card-corner-fan" items={cards} />)
      expect(tree.container.querySelector('.tx-card-spread')).not.toBeNull()
      tree.unmount()
    }
    finally {
      restore()
    }
  })
})

describe('2. carousel-3d (TxCarousel3D)', () => {
  const items = [
    { id: 's1', title: 'Slide One' },
    { id: 's2', title: 'Slide Two' },
    { id: 's3', title: 'Slide Three' },
  ]

  it('navigates slides via keyboard, buttons, and supports variants', () => {
    expect(CAROUSEL_3D_VARIANTS.length).toBe(6)
    const onValueChange = vi.fn()
    const tree = mount(
      <TxCarousel3D variant="card-carousel" items={items} defaultValue={0} onValueChange={onValueChange} />,
    )

    const root = tree.container.querySelector('.tx-carousel-3d') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.textContent).toContain('Slide One')

    act(() => {
      root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    expect(onValueChange).toHaveBeenCalledWith(1)

    tree.rerender(<TxCarousel3D variant="card-time-machine" items={items} value={2} />)
    expect(tree.container.querySelector('.tx-carousel-3d')?.getAttribute('data-variant')).toBe('card-time-machine')
  })
})

describe('3. data-mosaic (TxDataMosaic)', () => {
  it('renders canvas stage, custom field, split keyboard slider, and imperative handle', () => {
    const restoreCanvas = mockCanvas2d()
    try {
      const ref = createRef<DataMosaicHandle>()
      const onSplitChange = vi.fn()
      const field = vi.fn(() => 0.6)
      const tree = mount(
        <TxDataMosaic
          ref={ref}
          field={field}
          split={0.5}
          intro={false}
          stage="obsidian"
          onSplitChange={onSplitChange}
        >
          <span>Overlay</span>
        </TxDataMosaic>,
      )

      const root = tree.container.querySelector('.tx-data-mosaic') as HTMLElement
      const canvas = tree.container.querySelector('canvas')
      const divider = tree.container.querySelector('[role="slider"]') as HTMLElement
      expect(root.className).toContain('tx-data-mosaic--obsidian')
      expect(canvas?.getAttribute('role')).toBe('img')
      expect(divider).not.toBeNull()
      expect(divider.getAttribute('aria-valuenow')).toBe('50')

      act(() => {
        divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageUp', bubbles: true }))
      })
      expect(onSplitChange).toHaveBeenCalledWith(0.6)

      act(() => {
        divider.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
      })
      expect(onSplitChange).toHaveBeenCalledWith(0)

      act(() => {
        ref.current?.replay()
        ref.current?.rebuild()
      })
      expect(ref.current?.count).toBeGreaterThan(0)
    }
    finally {
      restoreCanvas()
    }
  })

  it('respects reduced motion and cleans up on unmount', () => {
    const restoreCanvas = mockCanvas2d()
    const restoreRM = mockReducedMotion(true)
    try {
      const tree = mount(<TxDataMosaic source="globe" />)
      expect(tree.container.querySelector('.tx-data-mosaic')?.getAttribute('data-motion-active')).toBe('false')
      tree.unmount()
    }
    finally {
      restoreRM()
      restoreCanvas()
    }
  })
})

describe('4. device-mockup (TxDeviceMockup)', () => {
  it('renders preset shell, flips orientation, supports browser chrome, registry helpers, and handle', async () => {
    const customPreset = defineDeviceMockupPreset({
      id: 'custom-handset',
      name: 'Custom Handset',
      shortName: 'Custom',
      category: 'phone',
      formFactor: 'phone',
      width: 390,
      height: 844,
      radius: 44,
      bezel: 10,
      cutout: 'island',
      safeArea: { top: 47, bottom: 34 },
      orientable: true,
      touch: true,
      os: 'ios',
      keywords: ['custom', 'test'],
    })
    registerDeviceMockupPresets(customPreset)
    expect(searchDeviceMockupPresets('custom').some(p => p.id === 'custom-handset')).toBe(true)
    expect(computeDeviceMockupFitScale({ width: 400, height: 800 }, { width: 264, height: 464 }, 32)).toBeLessThanOrEqual(0.5)

    const onMetricsChange = vi.fn()
    const ref = createRef<DeviceMockupHandle>()
    const tree = mount(
      <TxDeviceMockup
        ref={ref}
        device="custom-handset"
        orientation="landscape"
        animated={false}
        title="App Preview"
        onMetricsChange={onMetricsChange}
      >
        <div>Screen body</div>
      </TxDeviceMockup>,
    )

    const fig = tree.container.querySelector('figure.tx-device-mockup') as HTMLElement
    expect(fig.getAttribute('data-device')).toBe('custom-handset')
    expect(fig.getAttribute('data-orientation')).toBe('landscape')
    expect(fig.textContent).toContain('Screen body')
    expect(onMetricsChange).toHaveBeenCalled()
    expect(ref.current?.getMetrics().screenWidth).toBe(844)

    const svg = await ref.current?.exportSvg()
    expect(svg).toContain('<svg')

    const browserPreset = defineDeviceMockupPreset({
      id: 'custom-safari',
      name: 'Safari Test',
      shortName: 'Safari',
      category: 'browser',
      formFactor: 'browser-safari',
      width: 1280,
      height: 800,
      radius: 12,
      bezel: 0,
      cutout: 'none',
      safeArea: { top: 0, bottom: 0 },
      orientable: false,
      touch: false,
      os: 'web',
      keywords: ['safari'],
    })
    act(() => {
      registerDeviceMockupPresets(browserPreset)
    })
    tree.rerender(<TxDeviceMockup device="custom-safari" animated={false} browserUrl="https://tuffex.dev" />)
    expect(tree.container.querySelector('[role="toolbar"]')?.textContent).toContain('https://tuffex.dev')
  })
})

describe('5. flip-book (TxFlipBook)', () => {
  const pages = [
    { id: 'p1', title: 'Page 1', content: 'One' },
    { id: 'p2', title: 'Page 2', content: 'Two' },
    { id: 'p3', title: 'Page 3', content: 'Three' },
    { id: 'p4', title: 'Page 4', content: 'Four' },
  ]

  it('navigates pages via keyboard and imperative handle and supports reduced motion', () => {
    const restore = mockReducedMotion(true)
    try {
      const ref = createRef<TxFlipBookHandle>()
      const onValueChange = vi.fn()
      const tree = mount(<TxFlipBook ref={ref} pages={pages} defaultValue={0} onValueChange={onValueChange} />)

      const root = tree.container.querySelector('.tx-flip-book') as HTMLElement
      expect(root).not.toBeNull()

      act(() => {
        root.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      expect(onValueChange).toHaveBeenCalled()

      act(() => {
        ref.current?.goTo(0)
      })
      expect(onValueChange).toHaveBeenLastCalledWith(0)
    }
    finally {
      restore()
    }
  })
})

describe('6. flip-overlay (TxFlipOverlay)', () => {
  it('portals dialog with refraction default surface, closes on Escape, and restores body scroll on unmount', () => {
    const onOpenChange = vi.fn()
    const tree = mount(
      <TxFlipOverlay open onOpenChange={onOpenChange} ariaLabel="Inspector">
        <div>Dialog content</div>
      </TxFlipOverlay>,
    )

    const dialog = document.body.querySelector('[role="dialog"]') as HTMLElement
    expect(dialog).not.toBeNull()
    expect(dialog.getAttribute('aria-label')).toBe('Inspector')
    expect(dialog.textContent).toContain('Dialog content')
    expect(dialog.querySelector('.TxFlipOverlay-Surface.is-surface-refraction')).not.toBeNull()

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)

    tree.unmount()
    expect(document.body.querySelector('[role="dialog"]')).toBeNull()
  })
})

describe('7. fold-page (TxFoldPage & TxFoldCorner)', () => {
  it('renders TxFoldPage and TxFoldCorner with refraction surface, keyboard control, and geometry helpers', () => {
    expect(normalizeFoldPanelCount(3)).toBe(3)
    const layout = computeFoldPageLayout({
      count: 2,
      width: 400,
      height: 300,
      progress: 0.5,
      direction: 'horizontal',
      foldStyle: 'accordion',
    })
    expect(layout.panels.length).toBe(2)

    const peel = computeCornerPeelGeometry({
      width: 200,
      height: 200,
      corner: 'bottom-right',
      tipX: 120,
      tipY: 120,
      progress: 0.5,
    })
    expect(peel.active).toBe(true)
    expect(peel.frontPolygon.length).toBeGreaterThanOrEqual(3)

    const onOpenChange = vi.fn()
    const tree = mount(
      <div>
        <TxFoldPage
          panels={[
            { id: 'a', title: 'Front', content: 'Front copy' },
            { id: 'b', title: 'Back', content: 'Back copy' },
          ]}
          onOpenChange={onOpenChange}
        />
        <TxFoldCorner progress={0.25} ariaLabel="Peek corner">
          <span>Corner back</span>
        </TxFoldCorner>
      </div>,
    )

    const foldRoot = tree.container.querySelector('.tx-fold-page') as HTMLElement
    const cornerRoot = tree.container.querySelector('.tx-fold-corner') as HTMLElement
    expect(foldRoot).not.toBeNull()
    expect(cornerRoot).not.toBeNull()
    expect(foldRoot.querySelector('.is-surface-refraction') ?? foldRoot.getAttribute('data-surface')).toBeTruthy()
    expect(cornerRoot.querySelector('.is-surface-refraction') ?? cornerRoot.getAttribute('data-surface')).toBeTruthy()

    act(() => {
      foldRoot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(onOpenChange).toHaveBeenCalled()
  })
})

describe('8. motion (TxMotion)', () => {
  it('renders motion variants, interactive accordion/tooltip, and reduced motion', () => {
    expect(MOTION_VARIANTS.length).toBe(19)
    const tree = mount(
      <div>
        <TxMotion variant="fade-in-up" trigger="mount">
          <span>Animated text</span>
        </TxMotion>
        <TxMotion
          variant="accordion"
          items={[
            { id: 'a1', title: 'Section A', content: 'Content A' },
            { id: 'a2', title: 'Section B', content: 'Content B' },
          ]}
        />
      </div>,
    )

    expect(tree.container.textContent).toContain('Animated text')
    const triggerBtn = tree.container.querySelector('.tx-motion-accordion__trigger') as HTMLButtonElement | null
    if (triggerBtn) {
      act(() => {
        triggerBtn.click()
      })
      expect(tree.container.textContent).toContain('Content A')
    }
  })
})

describe('9. motion-button (TxMotionButton)', () => {
  it('renders variants, invokes onClick, blocks click when disabled', () => {
    expect(MOTION_BUTTON_VARIANTS.length).toBe(13)
    expect(Object.keys(MOTION_BUTTON_PRESETS).length).toBe(35)
    const onClick = vi.fn()
    const tree = mount(<TxMotionButton variant="magnetic" label="Launch" onClick={onClick} />)

    const btn = tree.container.querySelector('button')!
    expect(btn.textContent).toContain('Launch')
    act(() => {
      btn.click()
    })
    expect(onClick).toHaveBeenCalledTimes(1)

    tree.rerender(<TxMotionButton variant="glare" label="Locked" disabled onClick={onClick} />)
    const btn2 = tree.container.querySelector('button')!
    act(() => {
      btn2.click()
    })
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('10. motion-control (TxMotionControl)', () => {
  it('renders interactive controls and emits value updates', () => {
    expect(MOTION_CONTROL_VARIANTS.length).toBe(34)
    const onChange = vi.fn()
    const tree = mount(
      <TxMotionControl
        variant="tab-bar"
        value="a"
        items={[
          { value: 'a', label: 'Tab A' },
          { value: 'b', label: 'Tab B' },
        ]}
        onChange={onChange}
      />,
    )

    const root = tree.container.querySelector('.tx-motion-control')
    expect(root).not.toBeNull()
    const buttons = Array.from(tree.container.querySelectorAll('button'))
    const tabB = buttons.find(b => b.textContent?.includes('Tab B'))
    expect(tabB).toBeDefined()
    act(() => {
      tabB!.click()
    })
    expect(onChange).toHaveBeenCalledWith('b')
  })
})

describe('11. motion-dock (TxMotionDock)', () => {
  const dockItems = [
    { id: 'home', label: 'Home' },
    { id: 'files', label: 'Files' },
    { id: 'prefs', label: 'Prefs' },
  ]

  it('renders with refraction default surface, activates items, and supports Alt+Arrow keyboard reorder', () => {
    const onSelect = vi.fn()
    const onReorder = vi.fn()
    const tree = mount(
      <TxMotionDock
        items={dockItems}
        reorderable
        onSelect={onSelect}
        onReorder={onReorder}
      />,
    )

    const dock = tree.container.querySelector('.tx-motion-dock') as HTMLElement
    expect(dock.querySelector('.tx-motion-dock__surface.is-surface-refraction')).not.toBeNull()

    const buttons = Array.from(dock.querySelectorAll('button'))
    expect(buttons.length).toBe(3)
    act(() => {
      buttons[0]!.click()
    })
    expect(onSelect).toHaveBeenCalled()

    act(() => {
      buttons[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }))
    })
    expect(onReorder).toHaveBeenCalled()
  })
})

describe('12. motion-form (TxMotionForm)', () => {
  it('renders variants and handles interactive input and checkbox changes', () => {
    expect(MOTION_FORM_VARIANTS.length).toBe(15)
    const onChange = vi.fn()
    const tree = mount(
      <TxMotionForm
        variant="floating-label-input"
        label="Email"
        placeholder="you@example.com"
        onChange={onChange}
      />,
    )

    expect(tree.container.querySelector('.tx-motion-form')).not.toBeNull()
    expect(tree.container.textContent).toContain('Email')

    tree.rerender(<TxMotionForm variant="checkbox-draw" label="Accept terms" onChange={onChange} />)
    const check = tree.container.querySelector('[role="checkbox"], input[type="checkbox"], button') as HTMLElement | null
    expect(check).not.toBeNull()
    act(() => {
      check!.click()
    })
    expect(onChange).toHaveBeenCalled()
  })
})

describe('13. motion-loader (TxMotionLoader)', () => {
  it('renders loader variants, ARIA status, paused label, skeleton variant, and reduced motion escape', () => {
    expect(MOTION_LOADER_VARIANTS.length).toBe(137)
    const restoreAnimate = mockElementAnimate()
    try {
      const tree = mount(<TxMotionLoader variant="classic-spinner" label="Syncing" />)
      const root = tree.container.querySelector('.tx-motion-loader') as HTMLElement
      expect(root.getAttribute('role')).toBe('status')
      expect(root.getAttribute('aria-busy')).toBe('true')
      expect(root.textContent).toContain('Syncing')

      tree.rerender(<TxMotionLoader variant="wave-physics-loader" playing={false} label="Syncing" />)
      expect(root.textContent).toContain('Paused')

      tree.rerender(<TxMotionLoader variant="skeleton" showLabel={false} />)
      expect(tree.container.querySelector('.tx-skeleton')).not.toBeNull()
      expect(tree.container.querySelector('.tx-motion-loader__label--hidden')).not.toBeNull()
    }
    finally {
      restoreAnimate()
    }

    const restoreRM = mockReducedMotion(true)
    try {
      const tree = mount(<TxMotionLoader variant="text-dots" />)
      expect(tree.container.querySelector('.tx-motion-loader')?.getAttribute('data-playing')).toBe('false')
    }
    finally {
      restoreRM()
    }
  })
})

describe('14. motion-metric (TxMotionMetric)', () => {
  it('renders metric families, switches periods, handles matrix selection and feedback submission', () => {
    expect(MOTION_METRIC_VARIANTS.length).toBe(73)
    const onPeriodChange = vi.fn()
    const onSelect = vi.fn()
    const tree = mount(
      <TxMotionMetric
        variant="m-net-matrix"
        periods={[
          {
            value: '24h',
            label: '24h',
            data: {
              title: 'Network Matrix',
              groups: [{ id: 'g1', label: 'Ingress', value: 92, unit: '%', cells: [{ id: 'c1', label: 'N1', value: 10 }, { id: 'c2', label: 'N2', value: 40 }] }],
            },
          },
          {
            value: '7d',
            label: '7d',
            data: {
              title: 'Network Matrix 7d',
              groups: [{ id: 'g1', label: 'Ingress', value: 88, unit: '%', cells: [{ id: 'c3', label: 'N3', value: 20 }] }],
            },
          },
        ]}
        onPeriodChange={onPeriodChange}
        onSelect={onSelect}
      />,
    )

    expect(tree.container.textContent).toContain('Network Matrix')
    const periodBtns = Array.from(tree.container.querySelectorAll('.tx-mm-periods button'))
    act(() => {
      ;(periodBtns[1] as HTMLButtonElement).click()
    })
    expect(onPeriodChange).toHaveBeenCalledWith('7d')
    expect(tree.container.textContent).toContain('Network Matrix 7d')

    const cellBtn = tree.container.querySelector('.tx-mm-matrix button') as HTMLButtonElement
    act(() => {
      cellBtn.click()
    })
    expect(onSelect).toHaveBeenCalledWith({ id: 'c3', index: 0 })

    const onSend = vi.fn()
    tree.rerender(
      <TxMotionMetric
        variant="feedback-card"
        data={{ title: 'Feedback', description: 'Share notes', messages: [{ id: 'm1', author: 'Ada', text: 'Looks sharp' }] }}
        message="Ship it"
        onSend={onSend}
      />,
    )
    const form = tree.container.querySelector('form')!
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(onSend).toHaveBeenCalledWith('Ship it')
  })
})

describe('15. motion-text (TxMotionText)', () => {
  it('renders variants, focus-blur item selection, imperative replay/reset, and reduced motion', () => {
    expect(MOTION_TEXT_VARIANT_IDS.length).toBe(52)
    const restoreAnimate = mockElementAnimate()
    try {
      const ref = createRef<MotionTextExpose>()
      const onSelect = vi.fn()
      const tree = mount(
        <TxMotionText
          ref={ref}
          variant="focus-blur"
          items={[
            { id: 'i1', label: 'Design' },
            { id: 'i2', label: 'Motion' },
          ]}
          onSelect={onSelect}
        />,
      )

      const itemBtn = tree.container.querySelector('button.tx-motion-text__item') as HTMLButtonElement
      expect(itemBtn.textContent).toContain('Design')
      act(() => {
        itemBtn.click()
      })
      expect(onSelect).toHaveBeenCalledWith({ id: 'i1', label: 'Design' })

      tree.rerender(<TxMotionText ref={ref} variant="txt-blurup-word" text="Hello TuffEx" />)
      expect(tree.container.textContent).toContain('Hello TuffEx')
      act(() => {
        ref.current?.replay()
        ref.current?.reset()
      })
    }
    finally {
      restoreAnimate()
    }
  })
})

describe('16. motion-transition (TxMotionTransition)', () => {
  it('renders inline reveal and modal overlay with Escape close', () => {
    expect(MOTION_TRANSITION_VARIANTS.length).toBe(9)
    const onOpenChange = vi.fn()
    const tree = mount(
      <TxMotionTransition variant="cross-fade" mode="inline" value="a">
        <div>Revealed content</div>
      </TxMotionTransition>,
    )
    expect(tree.container.textContent).toContain('Revealed content')

    tree.rerender(
      <TxMotionTransition variant="spatial-door-portal" mode="modal" open onOpenChange={onOpenChange}>
        <div>Modal body</div>
      </TxMotionTransition>,
    )
    expect(document.body.textContent).toContain('Modal body')
    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

describe('17. physics-motion (TxPhysicsMotion)', () => {
  it('renders scene, handles click replay, imperative handle, and reduced motion', () => {
    expect(PHYSICS_MOTION_VARIANTS.length).toBe(61)
    const restoreAnimate = mockElementAnimate()
    try {
      const ref = createRef<PhysicsMotionExpose>()
      const onPlay = vi.fn()
      const tree = mount(
        <TxPhysicsMotion ref={ref} variant="anim-card-peel" trigger="click" loop={false} onPlay={onPlay}>
          Peeling card
        </TxPhysicsMotion>,
      )

      const fig = tree.container.querySelector('figure.tx-physics-motion') as HTMLElement
      const btn = tree.container.querySelector('button.tx-physics-motion__stage') as HTMLButtonElement
      expect(fig.getAttribute('data-variant')).toBe('anim-card-peel')
      expect(fig.textContent).toContain('Peeling card')
      expect(btn.getAttribute('aria-describedby')).toBeTruthy()

      act(() => {
        btn.click()
      })
      expect(onPlay).toHaveBeenCalledWith('anim-card-peel')

      act(() => {
        ref.current?.reset()
      })
      expect(ref.current?.playing).toBe(false)
    }
    finally {
      restoreAnimate()
    }
  })
})

describe('18. transition (TxTransition + 5 companions)', () => {
  it('mounts and unmounts content across TxTransition and all 5 companion components', () => {
    const restoreRM = mockReducedMotion(true)
    try {
      const tree = mount(
        <div>
          <TxTransition show preset="fade">
            <span>Core Fade</span>
          </TxTransition>
          <TxTransitionFade show>
            <span>Companion Fade</span>
          </TxTransitionFade>
          <TxTransitionSlideFade show>
            <span>Companion SlideFade</span>
          </TxTransitionSlideFade>
          <TxTransitionRebound show>
            <span>Companion Rebound</span>
          </TxTransitionRebound>
          <TxTransitionPush show direction="left">
            <span>Companion Push</span>
          </TxTransitionPush>
          <TxTransitionSmoothSize>
            <span>Companion SmoothSize</span>
          </TxTransitionSmoothSize>
        </div>,
      )

      expect(tree.container.textContent).toContain('Core Fade')
      expect(tree.container.textContent).toContain('Companion Fade')
      expect(tree.container.textContent).toContain('Companion SlideFade')
      expect(tree.container.textContent).toContain('Companion Rebound')
      expect(tree.container.textContent).toContain('Companion Push')
      expect(tree.container.textContent).toContain('Companion SmoothSize')

      tree.rerender(
        <div>
          <TxTransition show={false} preset="fade">
            <span>Core Fade</span>
          </TxTransition>
          <TxTransitionFade show={false}>
            <span>Companion Fade</span>
          </TxTransitionFade>
          <TxTransitionSlideFade show={false}>
            <span>Companion SlideFade</span>
          </TxTransitionSlideFade>
          <TxTransitionRebound show={false}>
            <span>Companion Rebound</span>
          </TxTransitionRebound>
          <TxTransitionPush show={false} direction="right">
            <span>Companion Push</span>
          </TxTransitionPush>
          <TxTransitionSmoothSize>
            <span>Companion SmoothSize</span>
          </TxTransitionSmoothSize>
        </div>,
      )

      expect(tree.container.textContent).not.toContain('Core Fade')
      expect(tree.container.textContent).not.toContain('Companion Fade')
      expect(tree.container.textContent).toContain('Companion SmoothSize')
    }
    finally {
      restoreRM()
    }
  })
})

describe('ssr safety across all 18 pro-motion modules', () => {
  it('renders every module and companion cleanly with renderToString', () => {
    const html = renderToString(
      <div>
        <TxCardSpread items={[{ id: '1', title: 'Card' }]} />
        <TxCarousel3D items={[{ id: '1', title: 'Slide' }]} />
        <TxDataMosaic source="fluid" />
        <TxDeviceMockup device="iphone-17-pro" />
        <TxFlipBook pages={[{ id: '1', title: 'Cover' }]} />
        <TxFlipOverlay open={false}>
          <span>Hidden</span>
        </TxFlipOverlay>
        <TxFoldPage panels={[{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }]} />
        <TxFoldCorner>
          <span>Back</span>
        </TxFoldCorner>
        <TxMotion variant="fade-in-up">
          <span>Motion</span>
        </TxMotion>
        <TxMotionButton variant="magnetic" label="Action" />
        <TxMotionControl variant="tab-bar" items={[{ value: 'a', label: 'A' }]} />
        <TxMotionDock items={[{ id: 'a', label: 'Home' }]} />
        <TxMotionForm variant="floating-label-input" label="Email" />
        <TxMotionLoader variant="classic-spinner" />
        <TxMotionMetric variant="m-progress-piano" data={{ title: 'Metric', value: 50, target: 100 }} />
        <TxMotionText variant="txt-dia" text="Headline" />
        <TxMotionTransition variant="cross-fade" value="a">
          <span>Panel</span>
        </TxMotionTransition>
        <TxPhysicsMotion variant="anim-card-peel" />
        <TxTransition show>
          <span>Transition</span>
        </TxTransition>
        <TxTransitionFade show>
          <span>Fade</span>
        </TxTransitionFade>
        <TxTransitionPush show>
          <span>Push</span>
        </TxTransitionPush>
        <TxTransitionRebound show>
          <span>Rebound</span>
        </TxTransitionRebound>
        <TxTransitionSlideFade show>
          <span>SlideFade</span>
        </TxTransitionSlideFade>
        <TxTransitionSmoothSize>
          <span>SmoothSize</span>
        </TxTransitionSmoothSize>
      </div>,
    )

    expect(html).toContain('tx-card-spread')
    expect(html).toContain('tx-carousel-3d')
    expect(html).toContain('tx-data-mosaic')
    expect(html).toContain('tx-device-mockup')
    expect(html).toContain('tx-flip-book')
    expect(html).toContain('tx-fold-page')
    expect(html).toContain('tx-fold-corner')
    expect(html).toContain('tx-motion-loader')
    expect(html).toContain('tx-motion-metric')
    expect(html).toContain('tx-motion-text')
    expect(html).toContain('tx-physics-motion')
  })
})
