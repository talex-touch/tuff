// Ported from border-beam/src/dither/index.ts
// (https://github.com/Jakubantalik/Libraries.dev). MIT License © 2026 Jakub Antalik.

import type { BorderBeamColorVariant, BorderBeamSize, BorderBeamSuccess } from '../types'
import type { DitherMood, DitherOptions } from './presets'
import { beamDither, DEFAULTS, LAYOUT_KEYS } from './engine'
import { DITHER_PRESETS } from './presets'

/** What a dither beam is drawn from: its type and the props that carry over from the glow. */
export interface DitherConfig {
  size: BorderBeamSize
  theme: 'dark' | 'light'
  colorVariant: BorderBeamColorVariant
  /** The beam's strength prop, 0..1: the whole effect's opacity. */
  strength: number
  /** Seconds per turn, sweep or breath; the type's tuned value when omitted. */
  duration?: number
  /** Done: the light goes out (or the success plugin plays its moment). */
  done?: boolean
  /** Optional success plugin playing the done moment. */
  success?: BorderBeamSuccess | null
}

/** How far each mood's look is in, 0..1 each (calm is the rest). */
export interface MoodWeights {
  confused: number
  frustrated: number
}

interface Instance {
  o: DitherOptions
  set: (options: DitherOptions) => void
  setPaused: (paused: boolean) => void
  setSuccess: (plugin: BorderBeamSuccess | null, info: { size: BorderBeamSize }) => void
  complete: () => void
  resume: () => void
  destroy: () => void
}

const MOODS: DitherMood[] = ['calm', 'confused', 'frustrated']
const EASE_S = 0.4

function looksFor(c: DitherConfig): Record<DitherMood, DitherOptions> {
  const preset = DITHER_PRESETS[c.size] ?? DITHER_PRESETS.md
  const own = (o: DitherOptions): DitherOptions => {
    const out: DitherOptions = { ...o, theme: c.theme, palette: c.colorVariant }
    out.opacity = (typeof o.opacity === 'number' ? o.opacity : 1) * Math.max(0, Math.min(1, c.strength))
    if (c.duration != null)
      out.duration = c.duration
    return out
  }
  const calm = { ...(DEFAULTS as unknown as DitherOptions), ...preset.calm }
  return {
    calm: own(calm),
    confused: own({ ...calm, ...preset.moods.confused }),
    frustrated: own({ ...calm, ...preset.moods.frustrated }),
  }
}

function mix(looks: Record<DitherMood, DitherOptions>, w: MoodWeights): DitherOptions {
  let wc = w.confused
  let wf = w.frustrated
  const sum = wc + wf
  if (sum > 1) {
    wc /= sum
    wf /= sum
  }
  const { calm, confused, frustrated } = looks
  const keys = new Set([...Object.keys(calm), ...Object.keys(confused), ...Object.keys(frustrated)])
  const out: DitherOptions = {}
  keys.forEach((k) => {
    const a = calm[k]
    const b = confused[k] ?? a
    const c = frustrated[k] ?? a
    if (typeof a === 'number' && typeof b === 'number' && typeof c === 'number' && !LAYOUT_KEYS.includes(k)) {
      out[k] = a + (b - a) * wc + (c - a) * wf
    }
    else {
      const picked = wf >= 0.5 ? c : wc >= 0.5 ? b : a
      if (picked !== undefined)
        out[k] = picked
    }
  })
  for (const k of ['depth', 'edgeWidth', 'track']) {
    out[`${k}Max`] = Math.max(Number(calm[k]) || 0, Number(confused[k]) || 0, Number(frustrated[k]) || 0)
  }
  return out
}

/**
 * A dither beam on an element: the engine, and the easing between its moods.
 */
export function createDither(
  host: HTMLElement,
  config: DitherConfig,
  mood: MoodWeights = { confused: 0, frustrated: 0 },
  paused = false,
) {
  let looks = looksFor(config)
  const w: MoodWeights = { ...mood }
  let target: MoodWeights = { ...mood }
  let applied = mix(looks, w)
  const inst = beamDither(host, applied) as unknown as Instance
  let raf = 0
  let last = 0
  let isPaused = paused
  let success = config.success ?? null
  inst.setSuccess(success, { size: config.size })
  inst.setPaused(paused)
  let done = Boolean(config.done)
  if (done)
    inst.complete()

  const apply = () => {
    const next = mix(looks, w)
    const patch: DitherOptions = {}
    let any = false
    for (const k of Object.keys(next)) {
      const val = next[k]
      if (val !== undefined && val !== applied[k]) {
        patch[k] = val
        any = true
      }
    }
    applied = next
    if (any)
      inst.set(patch)
  }

  const tick = (now: number) => {
    raf = 0
    if (isPaused)
      return
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60
    last = now
    const k = 1 - Math.exp(-dt / EASE_S)
    let moving = false
    for (const m of ['confused', 'frustrated'] as const) {
      const d = target[m] - w[m]
      if (Math.abs(d) > 0.002) {
        w[m] += d * k
        moving = true
      }
      else {
        w[m] = target[m]
      }
    }
    apply()
    if (moving && typeof requestAnimationFrame !== 'undefined')
      raf = requestAnimationFrame(tick)
    else
      last = 0
  }

  return {
    update(next: DitherConfig) {
      const sizeChanged = next.size !== config.size
      config = next
      looks = looksFor(config)
      apply()
      if ((next.success ?? null) !== success || sizeChanged) {
        success = next.success ?? null
        inst.setSuccess(success, { size: config.size })
      }
      if (Boolean(next.done) !== done) {
        done = Boolean(next.done)
        if (done)
          inst.complete()
        else
          inst.resume()
      }
    },
    setMood(next: MoodWeights) {
      target = { ...next }
      if (isPaused) {
        w.confused = target.confused
        w.frustrated = target.frustrated
        apply()
        return
      }
      if (!raf && typeof requestAnimationFrame !== 'undefined')
        raf = requestAnimationFrame(tick)
    },
    setPaused(nextPaused: boolean) {
      isPaused = nextPaused
      if (nextPaused && raf) {
        cancelAnimationFrame(raf)
        raf = 0
        last = 0
      }
      inst.setPaused(nextPaused)
    },
    destroy() {
      if (raf)
        cancelAnimationFrame(raf)
      raf = 0
      inst.destroy()
    },
  }
}

export type DitherController = ReturnType<typeof createDither>
export { MOODS }
