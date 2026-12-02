import type {
  TxBaseAnchorHandle,
  TxDistortionWaveHandle,
  TxIconMorphHandle,
  TxImageGenerationHandle,
  TxNeonTextHandle,
  TxPixelFieldHandle,
} from '../components/pro-fx'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { COMPAT_MAP } from '@talex-touch/tuffex-core'
import { act, createRef } from 'react'
import { renderToString } from 'react-dom/server'
import * as sass from 'sass'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as ProFx from '../components/pro-fx'
import {
  fusionSurfacePath,
  PRISM_GLOW_CONES,
  setSurfacePerformanceMode,
  TxBaseAnchor,
  TxBaseSurface,
  TxBorderBeam,
  TxDistortionWave,
  TxFusionSurface,
  TxGlassSurface,
  TxGradualBlur,
  TxIconMorph,
  TxImageGeneration,
  TxLiquid,
  TxLiquidItem,
  TxMetalBadge,
  TxMetalFx,
  TxMetalText,
  TxNeonText,
  TxPixelField,
  TxPrismGlow,
  TxTouchSurface,
} from '../components/pro-fx'
import { PRO_FX_REACT_MANIFEST } from '../components/pro-fx/manifest'
import { cleanupAll, mount } from './render-helper'

function setReducedMotion(matches: boolean): () => void {
  const original = window.matchMedia
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? matches : false,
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
    Object.defineProperty(window, 'matchMedia', { writable: true, value: original })
  }
}

afterEach(() => {
  cleanupAll()
  setSurfacePerformanceMode('default')
  vi.useRealTimers()
})

describe('pRO_FX_REACT_MANIFEST', () => {
  const expectedIds = [
    'base-anchor',
    'base-surface',
    'border-beam',
    'crystalized-ball',
    'distortion-wave',
    'fusion-surface',
    'glass-surface',
    'gradient-ascii',
    'gradual-blur',
    'icon-morph',
    'image-generation',
    'liquid',
    'metal-fx',
    'micro-slats',
    'neon-text',
    'pixel-field',
    'prism-glow',
    'touch-surface',
  ]

  it('registers all 18 modules with matching compat tiers and live exports', () => {
    expect(Object.keys(PRO_FX_REACT_MANIFEST).sort()).toEqual(expectedIds)

    for (const id of expectedIds) {
      const entry = PRO_FX_REACT_MANIFEST[id]
      expect(entry).toBeDefined()
      expect(entry!.id).toBe(id)
      expect(entry!.status).toBe('ready')
      expect(entry!.sampleTsx.length).toBeGreaterThan(10)

      const compat = COMPAT_MAP.get(id)
      expect(compat).toBeDefined()
      expect(entry!.tier).toBe(compat!.tier)

      for (const symbol of entry!.exports)
        expect((ProFx as Record<string, unknown>)[symbol]).toBeDefined()
    }
  })
})

describe('txBaseSurface', () => {
  it('defaults to refraction mode per design rules and supports mode switching', () => {
    const tree = mount(<TxBaseSurface radius={14}>Hello Surface</TxBaseSurface>)
    const root = tree.container.querySelector('.tx-base-surface') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.classList.contains('tx-base-surface--refraction')).toBe(true)
    expect(root.classList.contains('tx-base-surface--own-radius')).toBe(true)
    expect(root.querySelector('.tx-base-surface__layer--filter')).not.toBeNull()
    expect(root.querySelector('.tx-base-surface__layer--refraction-edge')).not.toBeNull()
    expect(root.textContent).toContain('Hello Surface')

    tree.rerender(<TxBaseSurface mode="refraction" refractionRenderer="svg" flowLight="rim">SVG</TxBaseSurface>)
    expect(root.querySelector('.tx-base-surface__layer--glass')).not.toBeNull()
    expect(root.querySelector('.tx-flow-light--rim')).not.toBeNull()

    tree.rerender(<TxBaseSurface mode="refraction" moving>Moving</TxBaseSurface>)
    expect(root.classList.contains('tx-base-surface--refraction-motion')).toBe(true)
    expect(root.querySelector('.tx-base-surface__layer--motion-cover')).not.toBeNull()

    tree.rerender(<TxBaseSurface mode="acrylic" opacity={0.8}>Acrylic</TxBaseSurface>)
    expect(root.classList.contains('tx-base-surface--acrylic')).toBe(true)
    expect(root.querySelector('.tx-base-surface__layer--mask')).not.toBeNull()

    tree.rerender(<TxBaseSurface mode="mica">Mica</TxBaseSurface>)
    expect(root.classList.contains('tx-base-surface--mica')).toBe(true)
    expect(root.querySelector('.tx-base-surface__layer--mask')).toBeNull()
  })

  it('respects global max performance mode and systemBackdrop', () => {
    const tree = mount(<TxBaseSurface mode="refraction">Content</TxBaseSurface>)
    const root = tree.container.querySelector('.tx-base-surface') as HTMLElement
    expect(root.classList.contains('tx-base-surface--refraction')).toBe(true)

    act(() => {
      setSurfacePerformanceMode('max')
    })
    expect(root.classList.contains('tx-base-surface--flat')).toBe(true)

    tree.rerender(<TxBaseSurface mode="refraction" systemBackdrop>System</TxBaseSurface>)
    expect(root.classList.contains('tx-base-surface--refraction')).toBe(true)
    expect(root.classList.contains('tx-base-surface--system-backdrop')).toBe(true)
  })
})

describe('txBorderBeam', () => {
  it('renders beam container, bloom, inline styles, and transitions active -> fading -> inactive', () => {
    const onDeactivate = vi.fn()
    const tree = mount(
      <TxBorderBeam size="md" colorVariant="ocean" theme="dark" borderRadius={16} onDeactivate={onDeactivate}>
        <div className="card">Beam card</div>
      </TxBorderBeam>,
    )
    const root = tree.container.querySelector('[data-beam]') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.hasAttribute('data-active')).toBe(true)
    expect(root.querySelector('[data-beam-bloom]')).not.toBeNull()
    expect(root.querySelector('style')?.textContent).toContain(root.getAttribute('data-beam')!)

    tree.rerender(
      <TxBorderBeam active={false} size="md" colorVariant="ocean" theme="dark" borderRadius={16} onDeactivate={onDeactivate}>
        <div className="card">Beam card</div>
      </TxBorderBeam>,
    )
    expect(root.hasAttribute('data-fading')).toBe(true)

    const animEvent = new Event('animationend', { bubbles: true })
    Object.defineProperty(animEvent, 'animationName', { value: 'beam-fade-out-test' })
    act(() => {
      root.dispatchEvent(animEvent)
    })
    expect(onDeactivate).toHaveBeenCalledTimes(1)
    expect(root.hasAttribute('data-active')).toBe(false)
    expect(root.hasAttribute('data-fading')).toBe(false)
  })

  it('pauses motion under prefers-reduced-motion and supports pulse sizes', () => {
    const restore = setReducedMotion(true)
    try {
      const tree = mount(
        <TxBorderBeam size="pulse-outside" theme="light">
          <span>Pulse</span>
        </TxBorderBeam>,
      )
      const root = tree.container.querySelector('[data-beam]') as HTMLElement
      expect(root.hasAttribute('data-paused')).toBe(true)
    }
    finally {
      restore()
    }
  })
})

describe('txGradualBlur', () => {
  it('renders progressive blur layers, presets, hover intensity, and page target', () => {
    const tree = mount(
      <TxGradualBlur preset="intense" hoverIntensity={1.5}>
        <span>Overlay text</span>
      </TxGradualBlur>,
    )
    const root = tree.container.querySelector('.tx-gradual-blur') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.classList.contains('tx-gradual-blur--parent')).toBe(true)
    expect(root.querySelectorAll('.tx-gradual-blur__layer')).toHaveLength(8)
    expect(root.querySelector('.tx-gradual-blur__slot')?.textContent).toBe('Overlay text')

    const beforeBlur = (root.querySelector('.tx-gradual-blur__layer') as HTMLElement).style.backdropFilter
    act(() => {
      root.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
    })
    const afterBlur = (root.querySelector('.tx-gradual-blur__layer') as HTMLElement).style.backdropFilter
    expect(afterBlur).not.toBe(beforeBlur)

    tree.rerender(<TxGradualBlur preset="page-header" />)
    expect(root.classList.contains('tx-gradual-blur--page')).toBe(true)
    expect(root.style.position).toBe('fixed')
  })
})

describe('txNeonText', () => {
  it('renders accessible label, glyph tubes, backlight, and supports power toggle + replay', () => {
    const onExtinguished = vi.fn()
    const onIgnited = vi.fn()
    const ref = createRef<TxNeonTextHandle>()

    const tree = mount(
      <TxNeonText
        ref={ref}
        text="Open Late"
        ignition="instant"
        theme="dark"
        color="#ff3d8b"
        onIgnited={onIgnited}
        onExtinguished={onExtinguished}
      />,
    )
    const root = tree.container.querySelector('.tx-neon-text') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.classList.contains('tx-neon-text--dark')).toBe(true)
    expect(root.classList.contains('is-lit')).toBe(true)
    expect(root.querySelector('.tx-neon-text__label')?.textContent).toBe('Open Late')
    expect(root.querySelector('.tx-neon-text__backlight')).not.toBeNull()
    expect(root.querySelectorAll('.tx-neon-text__glyph')).toHaveLength(8)

    tree.rerender(
      <TxNeonText
        ref={ref}
        text="Open Late"
        powered={false}
        ignition="instant"
        theme="dark"
        onIgnited={onIgnited}
        onExtinguished={onExtinguished}
      />,
    )
    expect(root.classList.contains('is-lit')).toBe(false)
    expect(onExtinguished).toHaveBeenCalledTimes(1)

    tree.rerender(
      <TxNeonText
        ref={ref}
        text="Open Late"
        powered
        ignition="instant"
        theme="dark"
        onIgnited={onIgnited}
        onExtinguished={onExtinguished}
      />,
    )
    act(() => {
      ref.current?.replay()
    })
    expect(root.classList.contains('is-lit')).toBe(true)
  })
})

describe('txPrismGlow', () => {
  it('renders 6 cones, respects palette/placement, and retracts cleanly on deactivate', () => {
    const restore = setReducedMotion(true)
    try {
      const tree = mount(
        <TxPrismGlow palette="accent" placement="top" intensity={0.8} duration={4}>
          <span>Generating</span>
        </TxPrismGlow>,
      )
      const root = tree.container.querySelector('.tx-prism-glow') as HTMLElement
      expect(root).not.toBeNull()
      expect(root.classList.contains('tx-prism-glow--accent')).toBe(true)
      expect(root.classList.contains('tx-prism-glow--top')).toBe(true)
      expect(root.querySelectorAll('.tx-prism-glow__cone')).toHaveLength(PRISM_GLOW_CONES.length)

      tree.rerender(
        <TxPrismGlow active={false} palette="accent" placement="top">
          <span>Done</span>
        </TxPrismGlow>,
      )
      expect(root.querySelector('.tx-prism-glow__field')).toBeNull()
      expect(root.textContent).toContain('Done')
    }
    finally {
      restore()
    }
  })
})

describe('txGlassSurface', () => {
  it('renders classic SVG displacement filter and lens engine modes', () => {
    const tree = mount(
      <TxGlassSurface width={280} height={120} borderRadius={18} backgroundOpacity={0.1}>
        <span>Glass body</span>
      </TxGlassSurface>,
    )
    const root = tree.container.querySelector('.tx-glass-surface') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.style.width).toBe('280px')
    expect(root.style.borderRadius).toBe('18px')
    expect(root.querySelector('.tx-glass-surface__svg')).not.toBeNull()
    expect(root.querySelector('feDisplacementMap')).not.toBeNull()
    expect(root.textContent).toContain('Glass body')

    tree.rerender(
      <TxGlassSurface engine="lens" width={200} height={140} frost={6} dispersion={0.2}>
        <span>Lens body</span>
      </TxGlassSurface>,
    )
    expect(root.classList.contains('tx-glass-surface--lens')).toBe(true)
    expect(root.style.getPropertyValue('--tx-glass-frost')).toBe('6px')
  })
})

describe('txTouchSurface', () => {
  it('wraps TxBaseSurface by default, supports glass surface, and handles pointer events', () => {
    const tree = mount(
      <TxTouchSurface radius={16}>
        <span>Touch me</span>
      </TxTouchSurface>,
    )
    const root = tree.container.querySelector('.tx-touch-surface') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.classList.contains('tx-base-surface--refraction')).toBe(true)

    act(() => {
      root.dispatchEvent(new MouseEvent('pointerenter', { bubbles: true }))
      root.dispatchEvent(new MouseEvent('pointerleave', { bubbles: true }))
    })

    tree.rerender(
      <TxTouchSurface surface="glass" width={180} height={120} disabled>
        <span>Disabled glass</span>
      </TxTouchSurface>,
    )
    const glassRoot = tree.container.querySelector('.tx-touch-surface') as HTMLElement
    expect(glassRoot.classList.contains('tx-glass-surface')).toBe(true)
    expect(glassRoot.classList.contains('is-disabled')).toBe(true)
  })

  it('disallows text selection by default and opts back in via selectable', () => {
    const scssPath = resolve(dirname(fileURLToPath(import.meta.url)), '../styles/pro-fx/_touch-surface.scss')
    const css = sass.compile(scssPath).css
    expect(css).toMatch(/\.tx-touch-surface\s*\{[^}]*user-select:\s*none;[^}]*-webkit-user-select:\s*none;/)
    expect(css).toMatch(/\.tx-touch-surface\.is-selectable\s*\{[^}]*user-select:\s*auto;[^}]*-webkit-user-select:\s*auto;/)

    const styleEl = document.createElement('style')
    styleEl.textContent = css
    document.head.appendChild(styleEl)

    try {
      const tree = mount(
        <TxTouchSurface radius={16}>
          <span>Touch me</span>
        </TxTouchSurface>,
      )
      const root = tree.container.querySelector('.tx-touch-surface') as HTMLElement
      expect(root.classList.contains('is-selectable')).toBe(false)
      expect(root.hasAttribute('selectable')).toBe(false)
      expect(getComputedStyle(root).userSelect).toBe('none')

      tree.rerender(
        <TxTouchSurface radius={16} selectable>
          <span>Selectable text</span>
        </TxTouchSurface>,
      )
      expect(root.classList.contains('is-selectable')).toBe(true)
      expect(root.hasAttribute('selectable')).toBe(false)
      expect(getComputedStyle(root).userSelect).toBe('auto')

      tree.rerender(
        <TxTouchSurface radius={16} selectable={false}>
          <span>Non-selectable again</span>
        </TxTouchSurface>,
      )
      expect(root.classList.contains('is-selectable')).toBe(false)
      expect(getComputedStyle(root).userSelect).toBe('none')
    }
    finally {
      styleEl.remove()
    }
  })
})

describe('txFusionSurface', () => {
  it('renders silhouette path and buds with inert gating for closed buds', () => {
    const geom = fusionSurfacePath({
      width: 220,
      height: 120,
      radius: 16,
      buds: [{ id: 'top', edge: 'top', width: 64, height: 24 }],
    })
    expect(geom.d.startsWith('M')).toBe(true)
    expect(geom.rects).toHaveLength(1)

    const tree = mount(
      <TxFusionSurface
        radius={18}
        fillet={12}
        stroke="#dcdfe6"
        buds={[
          { id: 'top', edge: 'top', width: 64, height: 24, open: true },
          { id: 'closed', edge: 'bottom', width: 48, height: 20, open: false },
        ]}
        renderBud={bud => <span>{bud.id}</span>}
      >
        <div style={{ width: 220, height: 120 }}>Body</div>
      </TxFusionSurface>,
    )

    const root = tree.container.querySelector('.tx-fusion-surface') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.querySelector('.tx-fusion-surface__shape')).not.toBeNull()
    const openBud = root.querySelector('[data-bud="top"]') as HTMLElement
    const closedBud = root.querySelector('[data-bud="closed"]') as HTMLElement
    expect(openBud.hasAttribute('inert')).toBe(false)
    expect(closedBud.hasAttribute('inert')).toBe(true)
  })
})

describe('txLiquid & TxLiquidItem', () => {
  it('renders gooey silhouette filter and both mirrored and observed liquid items', () => {
    const tree = mount(
      <TxLiquid blur={8} contrast={20} fill="#409eff" shadow="0 4px 12px rgba(0,0,0,0.12)">
        <TxLiquidItem x={12} y={4} scale={1.05}>
          <button type="button">Mirrored</button>
        </TxLiquidItem>
        <TxLiquidItem effect="move">
          <button type="button">Observed</button>
        </TxLiquidItem>
      </TxLiquid>,
    )

    const root = tree.container.querySelector('.tx-liquid') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.querySelector('[data-gooey-svg] filter')).not.toBeNull()
    expect(root.querySelector('[data-gooey-overlay] mask')).not.toBeNull()
    expect(root.querySelector('.tx-liquid-item')).not.toBeNull()
    expect(root.querySelector('.tx-liquid-item--observed')).not.toBeNull()
    expect(root.textContent).toContain('Mirrored')
    expect(root.textContent).toContain('Observed')
  })
})

describe('txIconMorph', () => {
  it('renders builtin icon path, interpolates controlled progress, and exposes imperative handle', () => {
    const ref = createRef<TxIconMorphHandle>()
    const tree = mount(
      <TxIconMorph ref={ref} from="play" to="pause" progress={0.5} size={32} label="Playback" />,
    )

    const svg = tree.container.querySelector('svg.tx-icon-morph') as SVGSVGElement
    expect(svg).not.toBeNull()
    expect(svg.getAttribute('role')).toBe('img')
    expect(svg.querySelector('title')?.textContent).toBe('Playback')
    const path = svg.querySelector('path') as SVGPathElement
    expect(path.getAttribute('d')).toBeTruthy()

    act(() => {
      ref.current?.set('menu')
    })
    expect(path.getAttribute('d')).toBeTruthy()

    tree.rerender(<TxIconMorph ref={ref} icon="close" size={48} strokeWidth={2} absoluteStrokeWidth />)
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    expect(svg.getAttribute('stroke-width')).toBe('1')
  })
})

describe('txPixelField', () => {
  it('builds particle lattice, renders accessible canvas, and emits pulse on click', () => {
    const onPulse = vi.fn()
    const ref = createRef<TxPixelFieldHandle>()
    const tree = mount(
      <TxPixelField
        ref={ref}
        preset="leaf"
        palette="emerald"
        stage="obsidian"
        animated={false}
        ariaLabel="Emerald leaf particles"
        onPulse={onPulse}
      >
        <span>Overlay</span>
      </TxPixelField>,
    )

    const root = tree.container.querySelector('.tx-pixel-field') as HTMLElement
    const canvas = root.querySelector('canvas.tx-pixel-field__canvas') as HTMLCanvasElement
    expect(root.classList.contains('tx-pixel-field--obsidian')).toBe(true)
    expect(canvas.getAttribute('role')).toBe('img')
    expect(canvas.getAttribute('aria-label')).toBe('Emerald leaf particles')
    expect(ref.current?.count).toBeGreaterThan(0)

    act(() => {
      ref.current?.pulse(0.3, 0.7)
    })
    expect(onPulse).toHaveBeenCalledWith({ nx: 0.3, ny: 0.7 })
  })
})

describe('txDistortionWave', () => {
  it('mounts primary, revealed, and overlay layers and exposes imperative handle', async () => {
    const ref = createRef<TxDistortionWaveHandle>()
    const tree = mount(
      <TxDistortionWave
        ref={ref}
        type="vertical"
        reducedMotion="always"
        revealedContent={<div className="second">After</div>}
        overlay={<button type="button">Toggle</button>}
      >
        <div className="first">Before</div>
      </TxDistortionWave>,
    )

    const root = tree.container.querySelector('.tx-distortion-wave') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.querySelector('[data-dw-layer="content"]')?.textContent).toBe('Before')
    expect(root.querySelector('[data-dw-layer="revealed"]')?.textContent).toBe('After')
    expect(root.querySelector('[data-dw-layer="overlay"]')?.textContent).toBe('Toggle')
    expect(ref.current?.element).toBe(root)
    expect(ref.current?.controller).not.toBeNull()

    await act(async () => {
      await ref.current?.prepare()
      ref.current?.play()
      ref.current?.reset()
    })
  })
})

describe('txImageGeneration', () => {
  it('renders native shader/overlay canvases with presets and imperative handle without Three.js', () => {
    const ref = createRef<TxImageGenerationHandle>()
    const tree = mount(
      <TxImageGeneration ref={ref} preset="sweep-gradient" theme="dark" strength={0.9} paused>
        <div style={{ width: 200, height: 200 }}>Generating card</div>
      </TxImageGeneration>,
    )

    const root = tree.container.querySelector('.image-gen-root') as HTMLElement
    expect(root).not.toBeNull()
    expect(root.getAttribute('data-preset')).toBe('sweep-gradient')
    expect(root.getAttribute('data-theme')).toBe('dark')
    expect(root.getAttribute('data-paused')).toBe('true')
    expect(root.querySelector('canvas.image-gen-shader')).not.toBeNull()
    expect(root.querySelector('canvas.image-gen-overlay')).not.toBeNull()
    expect(ref.current?.element).toBe(root)
    expect(ref.current?.isImageActive()).toBe(false)

    act(() => {
      ref.current?.triggerHide()
      ref.current?.triggerRegenerate()
    })
  })
})

describe('txMetalFx, TxMetalBadge & TxMetalText', () => {
  it('renders TxMetalFx gracefully when WebGL2 is unavailable plus TxMetalBadge and TxMetalText', () => {
    const tree = mount(
      <div>
        <TxMetalFx variant="button" preset="gold" theme="dark">
          <button type="button">Upgrade</button>
        </TxMetalFx>
        <TxMetalBadge>Beta</TxMetalBadge>
        <TxMetalText font="600 24px/1 Inter, sans-serif" color="#303133">
          Pro Plan
        </TxMetalText>
      </div>,
    )

    const fx = tree.container.querySelector('.tx-metal-fx') as HTMLElement
    expect(fx).not.toBeNull()
    expect(fx.getAttribute('data-preset')).toBe('gold')
    expect(fx.getAttribute('data-theme')).toBe('dark')
    expect(fx.textContent).toContain('Upgrade')

    const badge = tree.container.querySelector('.tx-metal-badge') as HTMLElement
    expect(badge).not.toBeNull()
    expect(badge.querySelector('[aria-label="Beta"]')?.textContent).toBe('Beta')

    const text = tree.container.querySelector('.tx-metal-text') as HTMLElement
    expect(text).not.toBeNull()
    expect(text.querySelector('[aria-label="Pro Plan"]')?.textContent).toBe('Pro Plan')
  })
})

describe('txBaseAnchor', () => {
  it('toggles refraction-backed portal panel on reference click, closes on Escape, and respects disabled', () => {
    const onOpen = vi.fn()
    const onClose = vi.fn()
    const ref = createRef<TxBaseAnchorHandle>()

    const tree = mount(
      <TxBaseAnchor
        ref={ref}
        placement="bottom-start"
        showArrow
        onOpen={onOpen}
        onClose={onClose}
        reference={<button type="button" className="anchor-trigger">Open</button>}
      >
        <div className="anchor-panel-body">Anchored content</div>
      </TxBaseAnchor>,
    )

    const trigger = tree.container.querySelector('.anchor-trigger') as HTMLButtonElement
    expect(document.body.querySelector('.tx-base-anchor')).toBeNull()

    act(() => {
      trigger.click()
    })
    expect(onOpen).toHaveBeenCalledTimes(1)
    const floating = document.body.querySelector('.tx-base-anchor') as HTMLElement
    expect(floating).not.toBeNull()
    expect(floating.classList.contains('is-open')).toBe(true)
    expect(floating.querySelector('.tx-card.is-bg-refraction')).not.toBeNull()
    expect(floating.querySelector('.tx-base-anchor__arrow')).not.toBeNull()
    expect(floating.textContent).toContain('Anchored content')
    expect(ref.current?.getSide()).toBe('bottom')

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(onClose).toHaveBeenCalledTimes(1)

    tree.rerender(
      <TxBaseAnchor
        ref={ref}
        disabled
        reference={<button type="button" className="anchor-trigger">Disabled</button>}
      >
        <div>Blocked</div>
      </TxBaseAnchor>,
    )
    act(() => {
      (tree.container.querySelector('.anchor-trigger') as HTMLButtonElement).click()
    })
    expect(onOpen).toHaveBeenCalledTimes(1)
  })

  it('supports liquid drip animation stage', () => {
    mount(
      <TxBaseAnchor
        defaultOpen
        animation={{ type: 'drip' }}
        reference={<button type="button">Liquid trigger</button>}
      >
        <div data-liquid-item="">Row 1</div>
      </TxBaseAnchor>,
    )
    const floating = document.body.querySelector('.tx-base-anchor') as HTMLElement
    expect(floating).not.toBeNull()
    expect(floating.classList.contains('is-liquid')).toBe(true)
    expect(floating.querySelector('.tx-base-anchor__liquid-goo')).not.toBeNull()
  })
})

describe('sSR safety (renderToString)', () => {
  it('renders all 18 exported Pro FX components without DOM globals throwing', () => {
    const html = renderToString(
      <div>
        <TxBaseAnchor reference={<button type="button">Trigger</button>}>Panel</TxBaseAnchor>
        <TxBaseSurface>Surface</TxBaseSurface>
        <TxBorderBeam>Beam</TxBorderBeam>
        <TxDistortionWave revealedContent={<span>B</span>}>A</TxDistortionWave>
        <TxFusionSurface buds={[{ id: 'b1', width: 40, height: 20 }]}>Fusion</TxFusionSurface>
        <TxGlassSurface>Glass</TxGlassSurface>
        <TxGradualBlur />
        <TxIconMorph icon="menu" label="Menu" />
        <TxImageGeneration>Img</TxImageGeneration>
        <TxLiquid>
          <TxLiquidItem>Drop</TxLiquidItem>
        </TxLiquid>
        <TxMetalFx>Metal</TxMetalFx>
        <TxMetalBadge>New</TxMetalBadge>
        <TxMetalText font="600 16px Inter" color="#111">Pro</TxMetalText>
        <TxNeonText text="Neon" ignition="instant" />
        <TxPixelField preset="orb" />
        <TxPrismGlow>Glow</TxPrismGlow>
        <TxTouchSurface>Touch</TxTouchSurface>
      </div>,
    )

    expect(html).toContain('tx-base-surface--refraction')
    expect(html).toContain('tx-gradual-blur')
    expect(html).toContain('tx-icon-morph')
    expect(html).toContain('tx-neon-text')
    expect(html).toContain('tx-prism-glow')
    expect(html).toContain('tx-pixel-field')
    expect(html).toContain('tx-touch-surface')
    expect(html).toContain('tx-liquid')
    expect(html).toContain('tx-fusion-surface')
    expect(html).toContain('tx-distortion-wave')
    expect(html).toContain('image-gen-root')
  })
})
