import type { NeonCue, NeonWord } from '../src/engine'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mount } from '@vue/test-utils'
import * as sass from 'sass'
import { describe, expect, it, vi } from 'vitest'
import { h, nextTick } from 'vue'
import { renderToString } from 'vue/server-renderer'
import {
  approach,
  createRng,
  faultCue,
  faultyTubes,
  ignitionPlan,
  proximity,
  shutdownCue,
  signWords,
} from '../src/engine'
import TxNeonText from '../src/TxNeonText.vue'

const SFC = resolve(dirname(fileURLToPath(import.meta.url)), '../src/TxNeonText.vue')
const MOTION = '@media (prefers-reduced-motion: no-preference)'
const require = createRequire(import.meta.url)
const TUFFEX_MIXINS_URL = new URL(pathToFileURL(require.resolve('@talex-touch/tuffex/mixins.scss')).href)
const SASS_IMPORTERS: sass.FileImporter<'sync'>[] = [
  {
    findFileUrl(url) {
      return url === '@talex-touch/tuffex/mixins.scss' ? TUFFEX_MIXINS_URL : null
    },
  },
]

/** Opacity over time (ms from the cue's start), as straight segments between its keyframes. */
function samples(cue: NeonCue): Array<[number, number]> {
  return cue.keyframes.map(frame => [cue.delay + frame.offset * cue.duration, frame.opacity])
}

/** WCAG 2.3.1 flashes: pairs of opposing swings of at least 0.1 whose darker end is below 0.8. */
function flashesWithinOneSecond(cue: NeonCue): number {
  const points = samples(cue)
  const turns: number[] = []
  let anchor = points[0]?.[1] ?? 0
  let direction = 0
  for (const [time, opacity] of points) {
    const delta = opacity - anchor
    if (Math.abs(delta) < 0.1)
      continue
    const next = Math.sign(delta)
    if (next !== direction && Math.min(opacity, anchor) < 0.8)
      turns.push(time)
    direction = next
    anchor = opacity
  }
  let most = 0
  for (const start of turns)
    most = Math.max(most, turns.filter(time => time >= start && time < start + 1000).length)
  return Math.floor(most / 2)
}

describe('neon text engine', () => {
  it('strikes the same way for the same seed, and differently for another', () => {
    expect(ignitionPlan(6, 42, 'stutter')).toEqual(ignitionPlan(6, 42, 'stutter'))
    expect(ignitionPlan(6, 42, 'stutter')).not.toEqual(ignitionPlan(6, 43, 'stutter'))
  })

  it('ends every strike lit, with keyframe offsets in order', () => {
    for (const style of ['stutter', 'fade'] as const) {
      const plan = ignitionPlan(12, 7, style)
      expect(plan.glyphs).toHaveLength(12)
      for (const cue of [...plan.glyphs, plan.backlight]) {
        const offsets = cue.keyframes.map(frame => frame.offset)
        expect(offsets).toEqual([...offsets].sort((a, b) => a - b))
        expect(offsets[0]).toBe(0)
        expect(offsets.at(-1)).toBe(1)
        expect(cue.keyframes.at(-1)?.opacity).toBe(1)
      }
    }
  })

  it('picks up from the levels a turned-round switch left behind', () => {
    const plan = ignitionPlan(3, 1, 'fade', [0.4, 0.2, 0], 0.5)
    expect(plan.glyphs.map(cue => cue.keyframes[0]?.opacity)).toEqual([0.4, 0.2, 0])
    expect(plan.backlight.keyframes[0]?.opacity).toBe(0.5)
  })

  it('keeps every tube under three flashes a second, through a strike and a fault', () => {
    // Positive control: a strobe the counter must catch.
    const strobe: NeonCue = { delay: 0, duration: 800, keyframes: [0, 1, 0, 1, 0, 1, 0, 1, 0].map((opacity, i) => ({ offset: i / 8, opacity })) }
    expect(flashesWithinOneSecond(strobe)).toBe(4)
    // Struck from dark, and switched back on while the tubes still glow, where the drop to dark is a swing too.
    const glowing = [1, 0.8, 0.5, 0.32, 0.2, 0.1, 0.05, 0]
    for (let seed = 0; seed < 200; seed++) {
      for (const from of [[], glowing]) {
        for (const cue of ignitionPlan(8, seed, 'stutter', from).glyphs)
          expect(flashesWithinOneSecond(cue)).toBeLessThanOrEqual(2)
      }
      expect(flashesWithinOneSecond(faultCue(createRng(seed)))).toBeLessThanOrEqual(2)
    }
  })

  it('fades out to dark from wherever it was', () => {
    const cue = shutdownCue(0.8)
    expect(cue.keyframes[0]?.opacity).toBe(0.8)
    expect(cue.keyframes.at(-1)?.opacity).toBe(0)
  })

  it('keeps only faulty tubes that exist, or picks one', () => {
    expect(faultyTubes(4, 1, [3, 3, 9, -1, 1.5, 0])).toEqual([3, 0])
    const [picked, ...rest] = faultyTubes(4, 1)
    expect(rest).toEqual([])
    expect(picked).toBeGreaterThanOrEqual(0)
    expect(picked).toBeLessThan(4)
    expect(faultyTubes(0, 1)).toEqual([])
  })

  it('lights fully at the tube, not at all past the reach, and settles exactly', () => {
    expect(proximity(0, 40)).toBe(1)
    expect(proximity(40, 40)).toBe(0)
    expect(proximity(20, 40)).toBeCloseTo(0.5)
    expect(proximity(10, 0)).toBe(0)
    let value = 0
    for (let i = 0; i < 60; i++)
      value = approach(value, 1, 1 / 60)
    expect(value).toBe(1)
    // Quick to brighten, slower to let go.
    expect(0.5 - approach(0.5, 0, 0.016)).toBeLessThan(approach(0.5, 1, 0.016) - 0.5)
  })

  it('makes one tube per grapheme and keeps whitespace between words', () => {
    const words = signWords('  Open 👨‍👩‍👧 late\nnow ')
    expect(words.map(word => word.glyphs.map(glyph => glyph.char).join(''))).toEqual(['Open', '👨‍👩‍👧', 'late', 'now'])
    expect(words.map(word => word.ws)).toEqual([' ', ' ', '\n', ''])
    expect(words.flatMap(word => word.glyphs.map(glyph => glyph.index))).toEqual([...Array.from({ length: 12 }).keys()])
  })

  it('keeps marks and emoji in one tube without Intl.Segmenter, as with it', async () => {
    const text = 'Cafe\u0301 👍🏽 👩🏽\u200D💻 🇯🇵 1\uFE0F\u20E3'
    const tubes = (words: NeonWord[]): string[][] => words.map(word => word.glyphs.map(glyph => glyph.char))
    const segmented = tubes(signWords(text))
    expect(segmented).toEqual([['C', 'a', 'f', 'e\u0301'], ['👍🏽'], ['👩🏽\u200D💻'], ['🇯🇵'], ['1\uFE0F\u20E3']])
    // The segmenters are picked when the engine is first used, so load it afresh without one.
    vi.stubGlobal('Intl', Object.assign(Object.create(Intl), { Segmenter: undefined }))
    vi.resetModules()
    try {
      const engine = await import('../src/engine')
      expect(tubes(engine.signWords(text))).toEqual(segmented)
    }
    finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('txNeonText', () => {
  it('names itself once for assistive tech and hides the tubes', () => {
    const wrapper = mount(TxNeonText, { props: { text: 'OPEN', ariaLabel: 'Open now' } })
    expect(wrapper.find('.tx-neon-text__label').text()).toBe('Open now')
    expect(wrapper.find('.tx-neon-text__sign').attributes('aria-hidden')).toBe('true')
    expect(wrapper.findAll('.tx-neon-text__glyph')).toHaveLength(4)
    wrapper.unmount()
  })

  it('lights at once where it cannot animate, and says so', async () => {
    const wrapper = mount(TxNeonText, { props: { text: 'Hi' } })
    await nextTick()
    await nextTick()
    expect(wrapper.classes()).toContain('is-lit')
    expect(wrapper.emitted('ignited')).toHaveLength(1)

    await wrapper.setProps({ powered: false })
    await nextTick()
    expect(wrapper.classes()).not.toContain('is-lit')
    expect(wrapper.emitted('extinguished')).toHaveLength(1)
    wrapper.unmount()
  })

  it('stops a dropout under way once the sign is no longer faulty', async () => {
    vi.useFakeTimers()
    const wrapper = mount(TxNeonText, { props: { text: 'OPEN', flicker: 'faulty' } })
    try {
      await nextTick()
      await nextTick()
      expect(wrapper.classes()).toContain('is-lit')
      // jsdom has no Web Animations: give the tubes just enough of it for a dropout to start.
      const cancel = vi.fn()
      const animate = vi.fn(() => ({ finished: new Promise<Animation>(() => {}), cancel }))
      for (const light of wrapper.findAll('.tx-neon-text__light'))
        Object.assign(light.element, { animate })
      vi.advanceTimersByTime(8000)
      expect(animate).toHaveBeenCalledTimes(1)

      await wrapper.setProps({ flicker: 'hum' })
      expect(cancel).toHaveBeenCalledTimes(1)
    }
    finally {
      wrapper.unmount()
      vi.useRealTimers()
    }
  })

  it('sets the tube colour only when one is given', () => {
    const plain = mount(TxNeonText, { props: { text: 'a', glow: 2 } })
    expect(plain.attributes('style')).not.toContain('--tx-neon-tube')
    expect(plain.attributes('style')).toContain('--tx-neon-glow: 1')
    const tinted = mount(TxNeonText, { props: { text: 'a', color: '#ff2d95', theme: 'dark' } })
    expect(tinted.attributes('style')).toContain('--tx-neon-tube: #ff2d95')
    expect(tinted.classes()).toContain('tx-neon-text--dark')
    plain.unmount()
    tinted.unmount()
  })

  it('renders an instant sign lit on the server and the others dark until they strike', async () => {
    const dark = await renderToString(h(TxNeonText, { text: 'OPEN' }))
    const instant = await renderToString(h(TxNeonText, { text: 'OPEN', ignition: 'instant' }))
    expect(dark).not.toContain('is-lit')
    expect(instant).toContain('is-lit')
  })
})

describe('txNeonText style contract', () => {
  const source = readFileSync(SFC, 'utf8')
  const css = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)]
    .map(match => sass.compileString(match[1] ?? '', { url: pathToFileURL(SFC), syntax: 'scss', importers: SASS_IMPORTERS }).css)
    .join('\n')

  /** Each declaration with the at-rules it sits in, outermost first. */
  function declarations(): Array<{ property: string, value: string, atRules: string[] }> {
    const out: Array<{ property: string, value: string, atRules: string[] }> = []
    const stack: string[] = []
    let prelude = ''
    for (let i = 0; i < css.length; i++) {
      const char = css[i]
      if (char === '{') {
        stack.push(prelude.trim())
        prelude = ''
      }
      else if (char === '}') {
        stack.pop()
        prelude = ''
      }
      else if (char === ';') {
        const colon = prelude.indexOf(':')
        if (colon > 0)
          out.push({ property: prelude.slice(0, colon).trim(), value: prelude.slice(colon + 1).trim(), atRules: stack.filter(head => head.startsWith('@')) })
        prelude = ''
      }
      else {
        prelude += char
      }
    }
    return out
  }

  it('positive control: the compile produced the hum and its keyframes', () => {
    expect(css).toContain('.tx-neon-text.is-hum .tx-neon-text__light')
    expect(css).toContain('@keyframes tx-neon-text-hum')
  })

  it('declares every animation only for people who have not asked for less motion', () => {
    const animated = declarations().filter(item => item.property.startsWith('animation') || item.property.startsWith('transition'))
    expect(animated.length).toBeGreaterThan(0)
    for (const item of animated)
      expect(item.atRules, `${item.property}: ${item.value}`).toContain(MOTION)
  })

  it('animates nothing but opacity', () => {
    const framed = declarations().filter(item => item.atRules.some(head => head.startsWith('@keyframes')))
    expect(framed.length).toBeGreaterThan(0)
    expect(new Set(framed.map(item => item.property))).toEqual(new Set(['opacity']))
  })
})
