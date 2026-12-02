import type { DataMosaicPalette, DataMosaicRampName, DataMosaicSampling } from './types'
import { hasDocument } from '@talex-touch/tuffex-core'

/** Steps in every ramp's lookup table. */
export const RAMP_STEPS = 64
/** Relative luminance above which digits switch to dark ink: where white and dark ink tie, nudged toward white. */
export const INK_SWITCH = 0.25
export const DARK_INK = 'rgba(17, 17, 26, 0.86)'
export const LIGHT_INK = 'rgba(255, 255, 255, 0.95)'

/** Stops as position (0–1) and colour. */
type RampStops = ReadonlyArray<readonly [number, string]>

/** Ramps for dark stages: `obsidian`, or `adaptive` under a dark theme. Low values sink into the stage. */
const DARK_RAMPS: Readonly<Record<DataMosaicRampName, RampStops>> = Object.freeze({
  aurora: [[0, '#141a4d'], [0.14, '#2a2f9e'], [0.27, '#4b5ff0'], [0.4, '#8a5cf2'], [0.52, '#c04ee8'], [0.62, '#e05fd6'], [0.72, '#ee8fd8'], [0.8, '#d8a8f4'], [0.88, '#f3a39a'], [0.95, '#f6c27a'], [1, '#d3dc72']],
  iris: [[0, '#1d2150'], [0.3, '#2c3aa8'], [0.55, '#4d63ea'], [0.75, '#8d9ef5'], [1, '#dce2ff']],
  violet: [[0, '#24222e'], [0.29, '#2c2a38'], [0.31, '#3b2f73'], [0.55, '#5b45b5'], [0.585, '#8a62f0'], [1, '#b9a0ff']],
  amber: [[0, '#2a1a0a'], [0.35, '#7a420f'], [0.6, '#d9822b'], [0.8, '#f4b860'], [1, '#fde9c2']],
})

/** Ramps for light stages. Low values fade toward the stage. */
const LIGHT_RAMPS: Readonly<Record<DataMosaicRampName, RampStops>> = Object.freeze({
  aurora: [[0, '#e3e6fd'], [0.18, '#c3c8fa'], [0.32, '#8d97f4'], [0.45, '#6f5cf0'], [0.57, '#9b46e6'], [0.68, '#c63fd2'], [0.78, '#e0489f'], [0.88, '#ef6b6b'], [0.95, '#f2994a'], [1, '#d9a514']],
  iris: [[0, '#dfe3fa'], [0.25, '#c3cbf5'], [0.45, '#8f9ff0'], [0.65, '#4a5fe0'], [0.82, '#2c3fbf'], [1, '#1a2580']],
  violet: [[0, '#e6e6ea'], [0.29, '#dcdce4'], [0.31, '#cfc3f7'], [0.55, '#b9a6f5'], [0.585, '#8a62f0'], [1, '#6c3fe8']],
  amber: [[0, '#f7ecd9'], [0.3, '#f2cf96'], [0.55, '#e9a04a'], [0.75, '#c96f1c'], [1, '#7a3b0c']],
})

export interface DataMosaicRamp {
  /** CSS fill per step, low to high. */
  readonly fills: readonly string[]
  /** The same colours packed as 0xRRGGBB. */
  readonly rgb: Int32Array
  /** 1 where digits on that step read better in dark ink. */
  readonly darkInk: Uint8Array
}

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value
}

function pack(r: number, g: number, b: number): number {
  const byte = (channel: number) => Math.max(0, Math.min(255, Math.round(channel)))
  return (byte(r) << 16) | (byte(g) << 8) | byte(b)
}

function cssRgb(rgb: number): string {
  return `rgb(${(rgb >> 16) & 255}, ${(rgb >> 8) & 255}, ${rgb & 255})`
}

function linear(channel: number): number {
  const s = channel / 255
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

/** WCAG relative luminance of a packed 0xRRGGBB colour. */
export function relativeLuminance(rgb: number): number {
  return 0.2126 * linear((rgb >> 16) & 255) + 0.7152 * linear((rgb >> 8) & 255) + 0.0722 * linear(rgb & 255)
}

/** Whether digits on this colour read better in dark ink than in white. */
export function prefersDarkInk(rgb: number): boolean {
  return relativeLuminance(rgb) > INK_SWITCH
}

function parseLiteral(value: string): number {
  const hex = /^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.exec(value)
  if (hex) {
    const digits = hex[1]!
    if (digits.length <= 4) {
      const nibble = (i: number) => Number.parseInt(digits[i]! + digits[i]!, 16)
      return pack(nibble(0), nibble(1), nibble(2))
    }
    return Number.parseInt(digits.slice(0, 6), 16)
  }
  const fn = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(value)
  if (fn)
    return pack(Number(fn[1]), Number(fn[2]), Number(fn[3]))
  return -1
}

let probe: CanvasRenderingContext2D | null | undefined

/** Lets the browser read any CSS colour by assigning it to a canvas fill. */
function parseWithCanvas(value: string): number {
  if (probe === undefined)
    probe = !hasDocument() ? null : document.createElement('canvas').getContext('2d')
  if (!probe)
    return -1
  // An unreadable colour leaves the fill as it was; two different starting fills tell the cases apart.
  probe.fillStyle = '#010203'
  probe.fillStyle = value
  const first = String(probe.fillStyle)
  probe.fillStyle = '#040506'
  probe.fillStyle = value
  return first === String(probe.fillStyle) ? parseLiteral(first) : -1
}

/** A CSS colour packed as 0xRRGGBB, or -1 when it cannot be read. Alpha is ignored. */
export function parseColor(input: string): number {
  const value = input.trim()
  if (!value)
    return -1
  const literal = parseLiteral(value)
  return literal >= 0 ? literal : parseWithCanvas(value)
}

function buildRamp(stops: ReadonlyArray<readonly [number, number]>): DataMosaicRamp {
  const fills: string[] = []
  const rgb = new Int32Array(RAMP_STEPS)
  const darkInk = new Uint8Array(RAMP_STEPS)
  let k = 0
  for (let i = 0; i < RAMP_STEPS; i++) {
    const t = i / (RAMP_STEPS - 1)
    while (k < stops.length - 2 && t > stops[k + 1]![0])
      k++
    const [p0, c0] = stops[k]!
    const [p1, c1] = stops[Math.min(k + 1, stops.length - 1)]!
    const f = p1 > p0 ? clamp01((t - p0) / (p1 - p0)) : 0
    const mix = (shift: number) => ((c0 >> shift) & 255) + (((c1 >> shift) & 255) - ((c0 >> shift) & 255)) * f
    const packed = pack(mix(16), mix(8), mix(0))
    rgb[i] = packed
    fills.push(cssRgb(packed))
    darkInk[i] = prefersDarkInk(packed) ? 1 : 0
  }
  return { fills, rgb, darkInk }
}

/** The ramp a source falls back to when no palette is given. */
export function defaultRampName(sampling: DataMosaicSampling): DataMosaicRampName {
  return sampling === 'globe' ? 'violet' : sampling === 'bloom' ? 'iris' : 'aurora'
}

function isRampName(value: unknown): value is DataMosaicRampName {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(DARK_RAMPS, value)
}

const ramps = new Map<string, DataMosaicRamp>()

function remember(key: string, ramp: DataMosaicRamp): DataMosaicRamp {
  if (ramps.size >= 48)
    ramps.clear()
  ramps.set(key, ramp)
  return ramp
}

/**
 * The ramp a palette draws with on a light or dark stage. A colour list keeps the colours it can
 * read, evenly spaced, and reports the rest to `onInvalid`; with none readable, `fallback` draws.
 * `source` and unknown names draw with `fallback` as well.
 */
export function resolveDataMosaicRamp(
  palette: DataMosaicPalette | undefined,
  dark: boolean,
  fallback: DataMosaicRampName,
  onInvalid?: (color: string) => void,
): DataMosaicRamp {
  if (Array.isArray(palette)) {
    const key = `custom|${palette.join('|')}`
    const cached = ramps.get(key)
    if (cached)
      return cached
    const colours: number[] = []
    for (const color of palette) {
      const packed = typeof color === 'string' ? parseColor(color) : -1
      if (packed < 0)
        onInvalid?.(String(color))
      else
        colours.push(packed)
    }
    if (colours.length > 0) {
      const step = colours.length > 1 ? 1 / (colours.length - 1) : 0
      return remember(key, buildRamp(colours.map((c, i) => [i * step, c] as const)))
    }
  }
  const name = isRampName(palette) ? palette : fallback
  const key = `${name}|${dark ? 'dark' : 'light'}`
  const cached = ramps.get(key)
  if (cached)
    return cached
  const stops = (dark ? DARK_RAMPS : LIGHT_RAMPS)[name]
  return remember(key, buildRamp(stops.map(([at, hex]) => [at, parseLiteral(hex)] as const)))
}

const swatchFills: Array<string | undefined> = []
/** 0 unset, 1 white ink, 2 dark ink. */
const swatchInks = new Uint8Array(1 << 15)

/** Cache slot for an image colour, quantised to 5 bits a channel so its fill string is built once. */
export function swatch(rgb: number): number {
  const key = (((rgb >> 19) & 31) << 10) | (((rgb >> 11) & 31) << 5) | ((rgb >> 3) & 31)
  if (!swatchInks[key]) {
    const packed = pack(((key >> 10) & 31) * 8 + 4, ((key >> 5) & 31) * 8 + 4, (key & 31) * 8 + 4)
    swatchFills[key] = cssRgb(packed)
    swatchInks[key] = prefersDarkInk(packed) ? 2 : 1
  }
  return key
}

export function swatchFill(key: number): string {
  return swatchFills[key] ?? 'rgb(0, 0, 0)'
}

export function swatchDarkInk(key: number): boolean {
  return swatchInks[key] === 2
}
