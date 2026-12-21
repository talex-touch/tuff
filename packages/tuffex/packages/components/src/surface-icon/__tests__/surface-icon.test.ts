import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import * as sass from 'sass'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import {
  registerTxFxComponent,
  resetTxFxComponents,
  resetTxSurfaceRenderers,
  resetTxSurfaceWarnings,
  TxSurfaceLayer,
} from '../../../../utils/surface-provider'
import TxBadge from '../../badge/src/TxBadge.vue'
import TxIcon from '../../icon/src/TxIcon.vue'
import { SurfaceIcon, TxSurfaceIcon } from '../index'

const MockGlassSurface = defineComponent({
  name: 'MockGlassSurface',
  props: [
    'engine', 'width', 'height', 'borderRadius', 'bezel', 'thickness',
    'ior', 'refraction', 'zoom', 'dispersion', 'rimLight', 'rimSaturation',
    'saturation', 'frost', 'backgroundOpacity',
  ],
  setup(_props, { slots }) {
    return () => h('div', { class: 'mock-glass-surface' }, slots.default?.())
  },
})

const here = dirname(fileURLToPath(import.meta.url))
const styleFile = resolve(here, '../style/index.scss')

function stripCssFunctions(input: string): string {
  let out = ''
  let depth = 0
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!
    if (ch === '(') {
      depth += 1
      continue
    }
    if (ch === ')') {
      if (depth > 0)
        depth -= 1
      continue
    }
    if (depth === 0)
      out += ch
  }
  return out
}

function compiledSurfaceIconCss(): string {
  const source = readFileSync(styleFile, 'utf8')
  return sass.compileString(source, { url: pathToFileURL(styleFile), syntax: 'scss' }).css
}

function createPointerEvent(type: string, extra: Record<string, unknown> = {}): Event {
  return Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    button: 0,
    buttons: 0,
    clientX: 0,
    clientY: 0,
    pointerId: 1,
    pointerType: 'mouse',
    isPrimary: true,
    ctrlKey: false,
  }, extra)
}

enableAutoUnmount(afterEach)

describe('txSurfaceIcon', () => {
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      cb(16)
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
  })

  afterEach(() => {
    resetTxFxComponents()
    resetTxSurfaceRenderers()
    resetTxSurfaceWarnings()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    document.documentElement.className = ''
    document.documentElement.removeAttribute('data-theme')
    document.body.innerHTML = ''
  })

  it('exports component aliases and installs onto a Vue app', () => {
    const app = createApp({ render: () => null })
    app.use(TxSurfaceIcon)
    expect(app.component('TxSurfaceIcon')).toBe(TxSurfaceIcon)
    expect(SurfaceIcon).toBe(TxSurfaceIcon)
  })

  it('renders TxIcon by default and supports #icon / #default slot overrides', () => {
    const basic = mount(TxSurfaceIcon, {
      props: {
        name: 'star',
        size: 'md',
        colorful: true,
        alt: 'Favorite',
      },
    })
    const iconComp = basic.findComponent(TxIcon)
    expect(iconComp.exists()).toBe(true)
    expect(iconComp.props('name')).toBe('star')
    expect(iconComp.props('size')).toBe(24)
    expect(iconComp.props('colorful')).toBe(true)
    expect(basic.attributes('aria-label')).toBe('Favorite')

    const customDefault = mount(TxSurfaceIcon, {
      slots: { default: '<svg class="custom-default-glyph" />' },
    })
    expect(customDefault.find('.custom-default-glyph').exists()).toBe(true)
    expect(customDefault.findComponent(TxIcon).exists()).toBe(false)

    const customIcon = mount(TxSurfaceIcon, {
      slots: {
        icon: '<span class="custom-icon-slot">A</span>',
        default: '<span class="ignored-default">B</span>',
      },
    })
    expect(customIcon.find('.custom-icon-slot').exists()).toBe(true)
    expect(customIcon.find('.ignored-default').exists()).toBe(false)
  })

  it('applies preset sizes, custom numeric sizes, radius, and tones', () => {
    const sm = mount(TxSurfaceIcon, { props: { name: 'search', size: 'sm', tone: 'success' } })
    expect(sm.classes()).toContain('tx-surface-icon--sm')
    expect(sm.classes()).toContain('tx-surface-icon--tone-success')
    expect(sm.findComponent(TxIcon).props('size')).toBe(18)

    const lg = mount(TxSurfaceIcon, { props: { name: 'search', size: 'lg', tone: 'danger', radius: 18 } })
    expect(lg.classes()).toContain('tx-surface-icon--lg')
    expect(lg.classes()).toContain('tx-surface-icon--tone-danger')
    expect(lg.findComponent(TxIcon).props('size')).toBe(30)
    expect((lg.element as HTMLElement).style.getPropertyValue('--tx-si-radius')).toBe('18px')

    const custom = mount(TxSurfaceIcon, {
      props: { name: 'search', size: 72, iconSize: 34, radius: '50%', glowColor: 'rgb(120 80 255)' },
    })
    const el = custom.element as HTMLElement
    expect(el.style.getPropertyValue('--tx-si-size')).toBe('72px')
    expect(el.style.getPropertyValue('--tx-si-radius')).toBe('50%')
    expect(el.style.getPropertyValue('--tx-si-glow')).toBe('rgb(120 80 255)')
    expect(custom.classes()).toContain('tx-surface-icon--round')
    expect(custom.findComponent(TxIcon).props('size')).toBe(34)

    const customDefaultRadius = mount(TxSurfaceIcon, {
      props: { name: 'search', size: 72 },
    })
    expect((customDefaultRadius.element as HTMLElement).style.getPropertyValue('--tx-si-radius')).toBe('18px')
    expect(customDefaultRadius.classes()).not.toContain('tx-surface-icon--round')
  })

  it('supports all 7 switchable surface materials with native liquid touch and optional FX glass lens', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    registerTxFxComponent('glass-surface', MockGlassSurface)

    const none = mount(TxSurfaceIcon, { props: { name: 'star', surface: 'none' } })
    expect(none.find('.tx-surface-icon__surface--none').exists()).toBe(true)
    expect(none.classes()).toContain('tx-surface-icon--touch')

    const defaultRefraction = mount(TxSurfaceIcon, { props: { name: 'star' } })
    expect(defaultRefraction.find('.tx-surface-icon__surface--refraction').exists()).toBe(true)
    expect(defaultRefraction.classes()).toContain('tx-surface-icon--touch')

    const solid = mount(TxSurfaceIcon, { props: { name: 'star', surface: 'solid' } })
    expect(solid.find('.tx-surface-icon__surface--solid').exists()).toBe(true)
    expect(solid.classes()).toContain('tx-surface-icon--touch')

    const tinted = mount(TxSurfaceIcon, { props: { name: 'star', surface: 'tinted', tone: 'primary' } })
    expect(tinted.find('.tx-surface-icon__surface--tinted').exists()).toBe(true)

    const blur = mount(TxSurfaceIcon, {
      props: { name: 'star', surface: 'blur', flowLight: 'rim', radius: 14 },
    })
    const blurBase = blur.findComponent(TxSurfaceLayer)
    expect(blurBase.exists()).toBe(true)
    expect(blurBase.props('mode')).toBe('blur')
    expect(blurBase.props('flowLight')).toBe('rim')
    expect(blurBase.props('radius')).toBe('14px')

    const base = mount(TxSurfaceIcon, {
      props: {
        name: 'star',
        surface: 'base',
        surfaceMode: 'acrylic',
        flowLight: 'rim',
        radius: 16,
      },
    })
    const baseSurface = base.findComponent(TxSurfaceLayer)
    expect(baseSurface.exists()).toBe(true)
    expect(baseSurface.props('mode')).toBe('acrylic')
    expect(baseSurface.props('flowLight')).toBe('rim')
    expect(baseSurface.props('radius')).toBe('16px')

    const glass = mount(TxSurfaceIcon, {
      attachTo: document.body,
      props: {
        name: 'star',
        surface: 'glass',
        size: 'md',
        touchProps: { maxLean: 8, pressGrow: 0.14 },
      },
    })
    // Pure G2 crystal CSS glass: zero glass-surface SVG filter so native corner-shape superellipse stays active.
    expect(glass.find('.tx-surface-icon__surface--glass').exists()).toBe(true)
    expect(glass.findComponent(MockGlassSurface).exists()).toBe(false)
    expect(glass.classes()).toContain('tx-surface-icon--touch')

    const refraction = mount(TxSurfaceIcon, {
      attachTo: document.body,
      props: {
        name: 'star',
        surface: 'refraction',
        size: 'md',
      },
    })
    const glassSurface = refraction.findComponent(MockGlassSurface)
    expect(glassSurface.exists()).toBe(true)
    expect(glassSurface.props('engine')).toBe('lens')
    expect(glassSurface.props('width')).toBe(48)
    expect(glassSurface.props('height')).toBe(48)
    expect(glassSurface.props('ior')).toBe(1.52)
    expect(glassSurface.props('refraction')).toBe(1.35)
    expect(glassSurface.props('zoom')).toBe(1.08)
    expect(glassSurface.props('dispersion')).toBe(0.025)
    expect(glassSurface.props('rimSaturation')).toBe(1.15)
    expect(glassSurface.props('frost')).toBe(6)
    expect(glassSurface.props('backgroundOpacity')).toBe(0.24)
    expect(glassSurface.props('rimLight')).toBe(0.2)

    // Ancestor `.dark` mutation dynamically updates calibrated lens parameters.
    document.documentElement.classList.add('dark')
    await nextTick()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(refraction.classes()).toContain('is-dark')
    expect(glassSurface.props('rimLight')).toBe(0.24)
    expect(glassSurface.props('backgroundOpacity')).toBe(0.36)
    expect(glassSurface.props('saturation')).toBe(1.14)

    // Disabling built-in touch drops touch class without changing the active material.
    const noTouch = mount(TxSurfaceIcon, {
      props: { name: 'star', surface: 'glass', touch: false },
    })
    expect(noTouch.classes()).not.toContain('tx-surface-icon--touch')
  })

  it('anchors 2A status badges strictly on the surface frame across all 4 corners', () => {
    const count = mount(TxSurfaceIcon, {
      props: {
        name: 'star',
        label: 'Inbox',
        labelPlacement: 'bottom',
        badge: 9,
        badgeVariant: 'error',
        badgePlacement: 'top-right',
        badgeOffset: [2, -3],
      },
    })
    const frame = count.find('.tx-surface-icon__frame')
    const badgeHost = frame.find('.tx-surface-icon__badge')
    expect(badgeHost.exists()).toBe(true)
    expect(badgeHost.classes()).toContain('tx-surface-icon__badge--top-right')
    expect((badgeHost.element as HTMLElement).style.getPropertyValue('--tx-si-badge-ox')).toBe('2px')
    expect((badgeHost.element as HTMLElement).style.getPropertyValue('--tx-si-badge-oy')).toBe('-3px')
    const txBadge = badgeHost.findComponent(TxBadge)
    expect(txBadge.exists()).toBe(true)
    expect(txBadge.props('value')).toBe(9)
    expect(txBadge.props('variant')).toBe('error')
    // Outside label lives outside the frame, never pulling the corner badge away from the icon box.
    expect(frame.find('.tx-surface-icon__label--outside').exists()).toBe(false)
    expect(count.find('.tx-surface-icon__label--outside').text()).toBe('Inbox')

    const dot = mount(TxSurfaceIcon, {
      props: {
        name: 'star',
        badge: true,
        badgePlacement: 'bottom-left',
        badgeVariant: 'success',
        badgeOffset: 4,
      },
    })
    expect(dot.find('.tx-surface-icon__badge--bottom-left').classes()).toContain('is-dot')
    expect(dot.findComponent(TxBadge).props('dot')).toBe(true)
    expect((dot.find('.tx-surface-icon__badge').element as HTMLElement).style.getPropertyValue('--tx-si-badge-ox')).toBe('4px')

    const zeroHidden = mount(TxSurfaceIcon, { props: { name: 'star', badge: 0 } })
    expect(zeroHidden.find('.tx-surface-icon__badge').exists()).toBe(false)

    const customSlot = mount(TxSurfaceIcon, {
      props: { name: 'star', badgePlacement: 'top-left' },
      slots: { badge: '<span class="custom-badge">PRO</span>' },
    })
    expect(customSlot.find('.tx-surface-icon__badge--top-left .custom-badge').text()).toBe('PRO')
    expect(customSlot.findComponent(TxBadge).exists()).toBe(false)
  })

  it('places labels outside or inside the surface according to labelPlacement', () => {
    registerTxFxComponent('glass-surface', MockGlassSurface)
    const outsideEnd = mount(TxSurfaceIcon, {
      props: { name: 'star', label: 'Files', labelPlacement: 'end' },
    })
    expect(outsideEnd.classes()).toContain('tx-surface-icon--label-end')
    expect(outsideEnd.classes()).not.toContain('tx-surface-icon--inside-label')
    expect(outsideEnd.find('.tx-surface-icon__frame .tx-surface-icon__label').exists()).toBe(false)
    expect(outsideEnd.find('.tx-surface-icon__label--outside').text()).toBe('Files')

    const insideEnd = mount(TxSurfaceIcon, {
      props: { name: 'star', label: 'Explore', labelPlacement: 'inside-end', surface: 'refraction' },
    })
    expect(insideEnd.classes()).toContain('tx-surface-icon--label-inside-end')
    expect(insideEnd.classes()).toContain('tx-surface-icon--inside-label')
    expect(insideEnd.find('.tx-surface-icon__frame .tx-surface-icon__label--inside').text()).toBe('Explore')
    expect(insideEnd.findComponent(MockGlassSurface).props('width')).toBe('auto')

    const insideBottom = mount(TxSurfaceIcon, {
      props: { name: 'star', labelPlacement: 'inside-bottom' },
      slots: { label: '<strong class="slot-label">Dock</strong>' },
    })
    expect(insideBottom.find('.tx-surface-icon__frame .slot-label').text()).toBe('Dock')
  })

  it('tracks pointer specular light and press state with zero click ripple and respects interactive / disabled / tag', async () => {
    const wrapper = mount(TxSurfaceIcon, {
      attachTo: document.body,
      props: { name: 'star', label: 'Launch' },
    })
    const root = wrapper.element as HTMLElement
    expect(root.tagName).toBe('BUTTON')
    expect(root.getAttribute('type')).toBe('button')
    expect(wrapper.find('.tx-surface-icon__pulse').exists()).toBe(false)
    expect(wrapper.find('.tx-surface-icon__halo').exists()).toBe(false)

    const frame = wrapper.find('.tx-surface-icon__frame').element as HTMLElement
    vi.spyOn(frame, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 100,
      right: 148,
      bottom: 148,
      width: 48,
      height: 48,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    })

    root.dispatchEvent(createPointerEvent('pointerenter', { clientX: 124, clientY: 112 }))
    await nextTick()
    expect(wrapper.classes()).toContain('is-hovered')
    expect(frame.style.getPropertyValue('--tx-si-mx')).toBe('50.0%')
    expect(frame.style.getPropertyValue('--tx-si-my')).toBe('25.0%')

    root.dispatchEvent(createPointerEvent('pointerdown', { clientX: 136, clientY: 136, buttons: 1 }))
    await nextTick()
    expect(wrapper.classes()).toContain('is-pressed')

    window.dispatchEvent(createPointerEvent('pointerup', { pointerId: 1 }))
    await nextTick()
    expect(wrapper.classes()).not.toContain('is-pressed')

    await wrapper.trigger('click')
    expect(wrapper.emitted('click')).toHaveLength(1)
    expect(wrapper.find('.tx-surface-icon__pulse').exists()).toBe(false)

    root.dispatchEvent(createPointerEvent('pointerleave'))
    await nextTick()
    expect(wrapper.classes()).not.toContain('is-hovered')

    const staticTile = mount(TxSurfaceIcon, {
      props: { name: 'star', interactive: false },
    })
    expect(staticTile.element.tagName).toBe('DIV')
    expect(staticTile.classes()).not.toContain('tx-surface-icon--touch')
    await staticTile.trigger('click')
    expect(staticTile.emitted('click')).toBeUndefined()

    const disabledTile = mount(TxSurfaceIcon, {
      props: { name: 'star', disabled: true },
    })
    expect(disabledTile.attributes('aria-disabled')).toBe('true')
    expect(disabledTile.classes()).not.toContain('tx-surface-icon--touch')
    await disabledTile.trigger('click')
    expect(disabledTile.emitted('click')).toBeUndefined()

    const noGlow = mount(TxSurfaceIcon, {
      props: { name: 'star', glow: false },
    })
    expect(noGlow.find('.tx-surface-icon__glow').exists()).toBe(false)

    const customTag = mount(TxSurfaceIcon, {
      props: { name: 'star', tag: 'div', interactive: true },
    })
    expect(customTag.element.tagName).toBe('DIV')
    expect(customTag.attributes('role')).toBe('button')
    expect(customTag.attributes('tabindex')).toBe('0')
  })

  it('meets TuffEx stylesheet contracts: 1:2 shadows, immediate hover color, reduced-motion, G2 squircle, and zero pulse keyframes', () => {
    const css = compiledSurfaceIconCss()

    // Well under the 56 KiB per-component CSS budget.
    expect(Buffer.byteLength(css, 'utf8')).toBeLessThan(20 * 1024)

    // Reduced-motion escape and zero click ripple / pulse keyframes.
    expect(css).toContain('prefers-reduced-motion: reduce')
    expect(css).not.toContain('tx-surface-icon-pulse')
    expect(css).not.toContain('tx-surface-icon__pulse')

    // Apple G2 continuous superellipse curve via tx-squircle.
    expect(css).toContain('corner-shape: superellipse(')

    // Safari / Firefox lens fallback and diagonal specular crystal bevel.
    expect(css).toMatch(/tx-surface-icon__glass\.tx-glass-surface--lens:not\(\.is-refracting\)/)
    expect(css).toContain('backdrop-filter: blur(14px)')

    // Immediate hover color rule: no transition declaration eases color / background-color / border-color.
    const transitions = [...css.matchAll(/transition(?:-property)?\s*:\s*([^;}]+)/g)].map(m => m[1] ?? '')
    expect(transitions.length).toBeGreaterThan(0)
    for (const decl of transitions) {
      expect(decl).not.toMatch(/\b(?:color|background-color|border-color|all)\b/)
    }

    // 1:2 shadow light-source rule: never cast a non-inset drop shadow straight down (`0 <y>=2px`).
    const shadowDecls = [...css.matchAll(/(?:box-shadow|--[\w-]*shadow[\w-]*)\s*:\s*([^;}]+)/g)].map(m => m[1] ?? '')
    for (const value of shadowDecls) {
      const stripped = stripCssFunctions(value)
      for (const layer of stripped.split(',')) {
        const trimmed = layer.trim()
        if (!trimmed || trimmed.startsWith('inset'))
          continue
        const nums = [...trimmed.matchAll(/(?<![\w.-])-?(?:\d+\.\d+|\d+|\.\d+)(?:px)?(?![\w.%(])/g)].map(m => Number.parseFloat(m[0]))
        if (nums.length >= 2) {
          const [x, y] = nums
          expect(x === 0 && Math.abs(y!) >= 2, `straight-down shadow layer: ${trimmed}`).toBe(false)
        }
      }
    }
  })
})
