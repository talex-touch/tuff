import { segmentWords } from '../../stream-text/src/segment'

/** One opacity stop; `offset` runs 0–1 across its cue. */
export interface NeonKeyframe {
  offset: number
  opacity: number
}

/** One element's part in a switch: when it starts (ms), how long it runs (ms), and its curve. */
export interface NeonCue {
  delay: number
  duration: number
  keyframes: NeonKeyframe[]
}

/** A whole switch: a cue per tube, in text order, and one for the wall light behind them. */
export interface NeonPlan {
  glyphs: NeonCue[]
  backlight: NeonCue
}

export interface NeonWord {
  glyphs: { char: string, index: number }[]
  /** Whitespace after the word, kept outside the tubes so lines can break there. */
  ws: string
}

type Point = [time: number, opacity: number]

/** mulberry32: small, fast, and the same sequence for the same seed everywhere. */
export function createRng(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** FNV-1a, so a sign without a seed still strikes the same way on every load. */
export function hashText(text: string): number {
  let hash = 0x811C9DC5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

let graphemeSegmenter: Intl.Segmenter | null | undefined

// Where Intl.Segmenter is missing: a flag (two regional indicators) or any one character, then what
// attaches to it: extending marks (variation selectors, keycaps, emoji tags), spacing marks, skin
// tones, Thai and Lao AM, and each zero-width joiner with the character it joins on. Marks and emoji
// come out as Intl.Segmenter has them; conjoining jamo and Indic conjuncts still come apart.
const GRAPHEME = /(?:\p{Regional_Indicator}{2}|[\s\S])(?:[\p{Grapheme_Extend}\p{Mc}\p{Emoji_Modifier}\u0E33\u0EB3]|\u200D[^\s\p{Grapheme_Extend}\p{Mc}\p{Emoji_Modifier}\u0E33\u0EB3\u200D]?)*/gu

function graphemes(text: string): string[] {
  if (graphemeSegmenter === undefined) {
    graphemeSegmenter = typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
      ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
      : null
  }
  return graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(text), part => part.segment)
    : text.match(GRAPHEME) ?? []
}

/** Words of tubes, one tube per grapheme, numbered across the whole text. */
export function signWords(text: string): NeonWord[] {
  let index = 0
  return segmentWords(text.trim()).map(unit => ({
    glyphs: graphemes(unit.text).map(char => ({ char, index: index++ })),
    ws: unit.ws,
  }))
}

function between(rng: () => number, min: number, max: number): number {
  return min + rng() * (max - min)
}

function toCue(delay: number, points: Point[]): NeonCue {
  const last = points[points.length - 1]
  const duration = Math.max(1, last ? last[0] : 0)
  return {
    delay,
    duration,
    keyframes: points.map(([time, opacity]) => ({ offset: Math.min(1, time / duration), opacity })),
  }
}

/**
 * A stuttering strike: the tube drops to dark, blinks once or twice, then catches and holds. A tube
 * still glowing when it strikes blinks once only: its drop to dark is already a swing, and a second
 * blink would make it three flashes within the second.
 */
function stutterCue(rng: () => number, delay: number, from: number): NeonCue {
  const points: Point[] = [[0, from], [30, 0]]
  let time = 30
  // Drawn either way, so a strike from dark keeps the schedule it had.
  const blips = rng() < 0.55 || from > 0 ? 1 : 2
  for (let i = 0; i < blips; i++) {
    time += between(rng, 40, 140)
    const level = between(rng, 0.35, 0.95)
    points.push([time, 0], [time + 14, level])
    time += 14 + between(rng, 35, 80)
    points.push([time, level], [time + 22, 0])
    time += 22
  }
  time += between(rng, 70, 190)
  points.push([time, 0], [time + 45, 1])
  return toCue(delay, points)
}

function fadeCue(delay: number, from: number): NeonCue {
  // Piecewise ease-out, so the curve needs no per-keyframe easing.
  return toCue(delay, [[0, from], [110, from + (1 - from) * 0.62], [320, 1]])
}

/** Opacity of the wall light as the tubes come on: it climbs a step as each one catches. */
function backlightRise(glyphs: NeonCue[], from: number): NeonCue {
  const strikes = glyphs.map(cue => cue.delay + cue.duration).sort((a, b) => a - b)
  const points: Point[] = [[0, from]]
  strikes.forEach((time, i) => points.push([time, from + (1 - from) * (i + 1) / strikes.length]))
  return toCue(0, points)
}

/**
 * How each tube comes on. `from` holds the tubes' current opacities, so a sign switched back on
 * while its afterglow is still fading picks up where it is.
 */
export function ignitionPlan(
  count: number,
  seed: number,
  style: 'stutter' | 'fade',
  from: readonly number[] = [],
  backlightFrom = 0,
): NeonPlan {
  const rng = createRng(seed)
  // Tubes catch roughly left to right, a few out of turn, within about 0.8s however long the text.
  const step = count > 1 ? Math.min(style === 'fade' ? 30 : 85, (style === 'fade' ? 300 : 760) / (count - 1)) : 0
  const glyphs: NeonCue[] = []
  for (let i = 0; i < count; i++) {
    const level = from[i] ?? 0
    if (style === 'fade') {
      glyphs.push(fadeCue(i * step, level))
      continue
    }
    const delay = Math.max(0, (i + (rng() - 0.5) * 1.6) * step) + rng() * 60
    glyphs.push(stutterCue(rng, delay, level))
  }
  return { glyphs, backlight: backlightRise(glyphs, backlightFrom) }
}

/** Cut power: a fast drop, then a short afterglow. */
export function shutdownCue(from: number): NeonCue {
  return toCue(0, [[0, from], [40, from * 0.32], [160, from * 0.1], [460, 0]])
}

/** A failing tube: it drops out once or twice, then comes back. Never more than two per second. */
export function faultCue(rng: () => number): NeonCue {
  const points: Point[] = []
  let time = 0
  const dips = rng() < 0.35 ? 1 : 2
  for (let i = 0; i < dips; i++) {
    if (i > 0)
      time += between(rng, 220, 420)
    const low = between(rng, 0, 0.25)
    points.push([time, 1], [time + 10, low])
    time += 10 + between(rng, 30, 90)
    points.push([time, low], [time + 12, 1])
    time += 12
  }
  return toCue(0, points)
}

/** The tubes that drop out under `flicker="faulty"`: the requested ones that exist, or one seeded pick. */
export function faultyTubes(count: number, seed: number, requested?: readonly number[]): number[] {
  if (requested)
    return [...new Set(requested)].filter(i => Number.isInteger(i) && i >= 0 && i < count)
  return count > 0 ? [Math.floor(createRng(seed ^ 0x9E3779B9)() * count)] : []
}

/** Pointer proximity, 0–1: full at the tube, nothing past `radius`, smoothstepped between. */
export function proximity(distance: number, radius: number): number {
  if (!(radius > 0))
    return 0
  const x = Math.min(1, Math.max(0, 1 - distance / radius))
  return x * x * (3 - 2 * x)
}

/**
 * Eases `current` toward `target` over `dt` seconds: quick to brighten, slower to let go.
 * Lands exactly on `target` once within reach of it, so callers can tell when to stop.
 */
export function approach(current: number, target: number, dt: number, rise = 0.07, fall = 0.28): number {
  const next = current + (target - current) * (1 - Math.exp(-dt / (target > current ? rise : fall)))
  return Math.abs(target - next) < 0.004 ? target : next
}
