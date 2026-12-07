/**
 * Pure bidirectional color parser and converter supporting HEX (#RGB/#RGBA/#RRGGBB/#RRGGBBAA),
 * RGB/RGBA (legacy comma & CSS Color 4 space/slash), HSL/HSLA, OKLCH, and named CSS colors.
 *
 * Includes sRGB / Display-P3 gamut detection with chroma-preserving gamut mapping and WCAG 2.1
 * contrast ratios against pure white and pure black.
 */

export type ColorFormatKind = 'hex' | 'rgb' | 'hsl' | 'oklch' | 'named'

export type ColorGamutStatus = 'srgb' | 'display-p3' | 'out-of-gamut'

export type ContrastGrade = 'AAA' | 'AA' | 'AA Large' | 'Fail'

export interface ContrastReadout {
  ratio: number
  grade: ContrastGrade
}

export interface RgbColor {
  r: number
  g: number
  b: number
  alpha: number
}

export interface HslColor {
  h: number
  s: number
  l: number
  alpha: number
}

export interface OklchColor {
  l: number
  c: number
  h: number
  alpha: number
}

export interface FormattedColorSet {
  hex: string
  rgb: string
  hsl: string
  oklch: string
}

export interface ParsedColorValue {
  input: string
  sourceFormat: ColorFormatKind
  rgb: RgbColor
  hsl: HslColor
  oklch: OklchColor
  formats: FormattedColorSet
  cssColor: string
  inSrgbGamut: boolean
  inP3Gamut: boolean
  gamut: ColorGamutStatus
  relativeLuminance: number
  contrast: {
    onWhite: ContrastReadout
    onBlack: ContrastReadout
  }
  recommendedForeground: '#111111' | '#FFFFFF'
}

export interface ColorPreviewCardMeta {
  cssColor: string
  sourceFormat: ColorFormatKind
  hex: string
  rgb: string
  hsl: string
  oklch: string
  alpha: number
  inSrgbGamut: boolean
  inP3Gamut: boolean
  gamut: ColorGamutStatus
  relativeLuminance: number
  recommendedForeground: '#111111' | '#FFFFFF'
  contrast: {
    onWhite: ContrastReadout
    onBlack: ContrastReadout
  }
  formats: Array<{
    id: 'hex' | 'rgb' | 'hsl' | 'oklch'
    label: string
    value: string
  }>
}

const NAMED_COLORS: Readonly<Record<string, string>> = Object.freeze({
  aliceblue: '#f0f8ff',
  aqua: '#00ffff',
  beige: '#f5f5dc',
  black: '#000000',
  blue: '#0000ff',
  brown: '#a52a2a',
  coral: '#ff7f50',
  crimson: '#dc143c',
  cyan: '#00ffff',
  darkblue: '#00008b',
  darkgreen: '#006400',
  darkred: '#8b0000',
  fuchsia: '#ff00ff',
  gold: '#ffd700',
  gray: '#808080',
  green: '#008000',
  grey: '#808080',
  hotpink: '#ff69b4',
  indigo: '#4b0082',
  ivory: '#fffff0',
  khaki: '#f0e68c',
  lavender: '#e6e6fa',
  lime: '#00ff00',
  magenta: '#ff00ff',
  maroon: '#800000',
  navy: '#000080',
  olive: '#808000',
  orange: '#ffa500',
  orangered: '#ff4500',
  orchid: '#da70d6',
  pink: '#ffc0cb',
  plum: '#dda0dd',
  purple: '#800080',
  rebeccapurple: '#663399',
  red: '#ff0000',
  salmon: '#fa8072',
  silver: '#c0c0c0',
  skyblue: '#87ceeb',
  slateblue: '#6a5acd',
  slategray: '#708090',
  teal: '#008080',
  tomato: '#ff6347',
  turquoise: '#40e0d0',
  violet: '#ee82ee',
  white: '#ffffff',
  yellow: '#ffff00'
})

const GAMUT_EPSILON = 1e-4

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function clamp01(value: number): number {
  return clamp(value, 0, 1)
}

function clampChannel(value: number): number {
  return Math.round(clamp(value, 0, 255))
}

function normalizeHue(deg: number): number {
  const mod = deg % 360
  return mod < 0 ? mod + 360 : mod
}

function formatAlpha(alpha: number): string {
  return Number(clamp01(alpha).toFixed(3)).toString()
}

function formatFixedTrimmed(value: number, digits: number): string {
  const fixed = value.toFixed(digits)
  return fixed.replace(/\.?0+$/, '') || '0'
}

function toHexByte(value: number): string {
  return clampChannel(value).toString(16).padStart(2, '0')
}

export function srgbChannelToLinear(channel: number): number {
  const normalized = channel / 255
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
}

function linearToSrgbNormalized(linear: number): number {
  const sign = linear < 0 ? -1 : 1
  const abs = Math.abs(linear)
  const companded = abs <= 0.0031308 ? 12.92 * abs : 1.055 * abs ** (1 / 2.4) - 0.055
  return sign * companded
}

function linearSrgbToOklch(r: number, g: number, b: number, alpha: number): OklchColor {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)

  const lightness = clamp01(0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s)
  const aAxis = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bAxis = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s

  const chroma = Math.hypot(aAxis, bAxis)
  const hue = chroma < 1e-6 ? 0 : normalizeHue((Math.atan2(bAxis, aAxis) * 180) / Math.PI)

  return {
    l: lightness,
    c: chroma < 1e-6 ? 0 : chroma,
    h: hue,
    alpha: clamp01(alpha)
  }
}

function oklchToLinearSrgb(l: number, c: number, h: number): [number, number, number] {
  const hRad = (h * Math.PI) / 180
  const aAxis = c * Math.cos(hRad)
  const bAxis = c * Math.sin(hRad)

  const lPrime = l + 0.3963377774 * aAxis + 0.2158037573 * bAxis
  const mPrime = l - 0.1055613458 * aAxis - 0.0638541728 * bAxis
  const sPrime = l - 0.0894841775 * aAxis - 1.291485548 * bAxis

  const lCubed = lPrime * lPrime * lPrime
  const mCubed = mPrime * mPrime * mPrime
  const sCubed = sPrime * sPrime * sPrime

  const r = 4.0767416621 * lCubed - 3.3077115913 * mCubed + 0.2309699292 * sCubed
  const g = -1.2684380046 * lCubed + 2.6097574011 * mCubed - 0.3413193965 * sCubed
  const b = -0.0041960863 * lCubed - 0.7034186147 * mCubed + 1.707614701 * sCubed

  return [r, g, b]
}

function isLinearInUnitGamut(r: number, g: number, b: number): boolean {
  return (
    r >= -GAMUT_EPSILON &&
    r <= 1 + GAMUT_EPSILON &&
    g >= -GAMUT_EPSILON &&
    g <= 1 + GAMUT_EPSILON &&
    b >= -GAMUT_EPSILON &&
    b <= 1 + GAMUT_EPSILON
  )
}

function isLinearSrgbInP3Gamut(r: number, g: number, b: number): boolean {
  const p3r = 0.8224621 * r + 0.177538 * g
  const p3g = 0.0331942 * r + 0.9668058 * g
  const p3b = 0.0170826 * r + 0.0723974 * g + 0.9105199 * b
  return isLinearInUnitGamut(p3r, p3g, p3b)
}

function mapOklchToSrgb(oklch: OklchColor): {
  rgb: RgbColor
  inSrgbGamut: boolean
  inP3Gamut: boolean
} {
  const [rawR, rawG, rawB] = oklchToLinearSrgb(oklch.l, oklch.c, oklch.h)
  const inSrgbGamut = isLinearInUnitGamut(rawR, rawG, rawB)
  const inP3Gamut = inSrgbGamut || isLinearSrgbInP3Gamut(rawR, rawG, rawB)

  let finalLinear: [number, number, number] = [rawR, rawG, rawB]
  if (!inSrgbGamut) {
    if (oklch.l <= 0) {
      finalLinear = [0, 0, 0]
    } else if (oklch.l >= 1) {
      finalLinear = [1, 1, 1]
    } else {
      let low = 0
      let high = oklch.c
      for (let i = 0; i < 24; i += 1) {
        const mid = (low + high) / 2
        const candidate = oklchToLinearSrgb(oklch.l, mid, oklch.h)
        if (isLinearInUnitGamut(candidate[0], candidate[1], candidate[2])) {
          low = mid
          finalLinear = candidate
        } else {
          high = mid
        }
      }
    }
  }

  return {
    rgb: {
      r: clampChannel(linearToSrgbNormalized(clamp01(finalLinear[0])) * 255),
      g: clampChannel(linearToSrgbNormalized(clamp01(finalLinear[1])) * 255),
      b: clampChannel(linearToSrgbNormalized(clamp01(finalLinear[2])) * 255),
      alpha: clamp01(oklch.alpha)
    },
    inSrgbGamut,
    inP3Gamut
  }
}

export function rgbToHex(rgb: RgbColor): string {
  const base = `#${toHexByte(rgb.r)}${toHexByte(rgb.g)}${toHexByte(rgb.b)}`
  if (rgb.alpha < 1) {
    return `${base}${toHexByte(Math.round(clamp01(rgb.alpha) * 255))}`.toUpperCase()
  }
  return base.toUpperCase()
}

export function rgbToHsl(rgb: RgbColor): HslColor {
  const r = clamp(rgb.r, 0, 255) / 255
  const g = clamp(rgb.g, 0, 255) / 255
  const b = clamp(rgb.b, 0, 255) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const delta = max - min

  let h = 0
  const l = (max + min) / 2
  const s = delta === 0 ? 0 : delta / (1 - Math.abs(2 * l - 1))

  if (delta !== 0) {
    if (max === r) {
      h = ((g - b) / delta) % 6
    } else if (max === g) {
      h = (b - r) / delta + 2
    } else {
      h = (r - g) / delta + 4
    }
    h = normalizeHue(h * 60)
  }

  return {
    h: Math.round(h) % 360,
    s: Math.round(s * 100),
    l: Math.round(l * 100),
    alpha: clamp01(rgb.alpha)
  }
}

export function hslToRgb(hsl: HslColor): RgbColor {
  const h = normalizeHue(hsl.h)
  const s = clamp(hsl.s, 0, 100) / 100
  const l = clamp(hsl.l, 0, 100) / 100
  const c = (1 - Math.abs(2 * l - 1)) * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = l - c / 2

  let r = 0
  let g = 0
  let b = 0

  if (h < 60) {
    r = c
    g = x
  } else if (h < 120) {
    r = x
    g = c
  } else if (h < 180) {
    g = c
    b = x
  } else if (h < 240) {
    g = x
    b = c
  } else if (h < 300) {
    r = x
    b = c
  } else {
    r = c
    b = x
  }

  return {
    r: clampChannel((r + m) * 255),
    g: clampChannel((g + m) * 255),
    b: clampChannel((b + m) * 255),
    alpha: clamp01(hsl.alpha)
  }
}

export function rgbToOklch(rgb: RgbColor): OklchColor {
  return linearSrgbToOklch(
    srgbChannelToLinear(rgb.r),
    srgbChannelToLinear(rgb.g),
    srgbChannelToLinear(rgb.b),
    rgb.alpha
  )
}

export function formatRgb(rgb: RgbColor): string {
  const r = clampChannel(rgb.r)
  const g = clampChannel(rgb.g)
  const b = clampChannel(rgb.b)
  return rgb.alpha < 1
    ? `rgba(${r}, ${g}, ${b}, ${formatAlpha(rgb.alpha)})`
    : `rgb(${r}, ${g}, ${b})`
}

export function formatHsl(hsl: HslColor): string {
  const h = Math.round(normalizeHue(hsl.h)) % 360
  const s = Math.round(clamp(hsl.s, 0, 100))
  const l = Math.round(clamp(hsl.l, 0, 100))
  return hsl.alpha < 1
    ? `hsla(${h}, ${s}%, ${l}%, ${formatAlpha(hsl.alpha)})`
    : `hsl(${h}, ${s}%, ${l}%)`
}

export function formatOklch(oklch: OklchColor): string {
  const lStr = formatFixedTrimmed(clamp01(oklch.l), 4)
  const cStr = formatFixedTrimmed(Math.max(0, oklch.c), 4)
  const hStr = oklch.c < 1e-4 ? '0' : formatFixedTrimmed(normalizeHue(oklch.h), 2)
  return oklch.alpha < 1
    ? `oklch(${lStr} ${cStr} ${hStr} / ${formatAlpha(oklch.alpha)})`
    : `oklch(${lStr} ${cStr} ${hStr})`
}

export function computeRelativeLuminance(rgb: RgbColor): number {
  return (
    0.2126 * srgbChannelToLinear(rgb.r) +
    0.7152 * srgbChannelToLinear(rgb.g) +
    0.0722 * srgbChannelToLinear(rgb.b)
  )
}

function compositeOver(fg: RgbColor, bg: RgbColor): RgbColor {
  const a = clamp01(fg.alpha)
  if (a >= 1) return fg
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    alpha: 1
  }
}

export function computeContrastRatio(a: RgbColor, b: RgbColor): number {
  const lumA = computeRelativeLuminance(a)
  const lumB = computeRelativeLuminance(b)
  const lighter = Math.max(lumA, lumB)
  const darker = Math.min(lumA, lumB)
  return (lighter + 0.05) / (darker + 0.05)
}

export function gradeContrast(ratio: number): ContrastGrade {
  if (ratio >= 7) return 'AAA'
  if (ratio >= 4.5) return 'AA'
  if (ratio >= 3) return 'AA Large'
  return 'Fail'
}

const PURE_WHITE: RgbColor = Object.freeze({ r: 255, g: 255, b: 255, alpha: 1 })
const PURE_BLACK: RgbColor = Object.freeze({ r: 0, g: 0, b: 0, alpha: 1 })

function parseAngleDegrees(raw: string): number | null {
  const trimmed = raw.trim().toLowerCase()
  if (trimmed === 'none') return 0
  const match = /^([-+]?(?:\d+(?:\.\d+)?|\.\d+))(deg|rad|grad|turn)?$/i.exec(trimmed)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value)) return null
  const unit = match[2]?.toLowerCase() ?? 'deg'
  if (unit === 'rad') return (value * 180) / Math.PI
  if (unit === 'grad') return value * 0.9
  if (unit === 'turn') return value * 360
  return value
}

function parseAlphaToken(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1))
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null
    return clamp01(pct / 100)
  }
  const num = Number(trimmed)
  if (!Number.isFinite(num) || num < 0 || num > 1) return null
  return clamp01(num)
}

function parseHexColor(raw: string): RgbColor | null {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(raw.trim())
  if (!match) return null
  let hex = match[1]
  if (hex.length === 3 || hex.length === 4) {
    hex = hex
      .split('')
      .map((ch) => ch + ch)
      .join('')
  }
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  const alpha = hex.length === 8 ? Number.parseInt(hex.slice(6, 8), 16) / 255 : 1
  return { r, g, b, alpha }
}

function splitCssFunctionArgs(inner: string): { args: string[]; alphaRaw?: string } | null {
  const trimmed = inner.trim()
  if (!trimmed) return null

  if (trimmed.includes(',')) {
    if (trimmed.includes('/')) return null
    const parts = trimmed.split(',').map((part) => part.trim())
    if (parts.some((part) => part.length === 0)) return null
    if (parts.length === 3) return { args: parts }
    if (parts.length === 4) return { args: parts.slice(0, 3), alphaRaw: parts[3] }
    return null
  }

  const slashParts = trimmed.split('/')
  if (slashParts.length > 2) return null
  const mainParts = slashParts[0].trim().split(/\s+/).filter(Boolean)
  if (mainParts.length !== 3) return null
  const alphaRaw = slashParts[1]?.trim()
  if (slashParts.length === 2 && !alphaRaw) return null
  return { args: mainParts, alphaRaw }
}

function parseRgbFunction(raw: string): RgbColor | null {
  const match = /^rgba?\(([^)]+)\)$/i.exec(raw.trim())
  if (!match) return null
  const parsed = splitCssFunctionArgs(match[1])
  if (!parsed) return null

  const channels: number[] = []
  for (const token of parsed.args) {
    if (token.endsWith('%')) {
      const pct = Number(token.slice(0, -1))
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null
      channels.push((pct / 100) * 255)
    } else {
      const num = Number(token)
      if (!Number.isFinite(num) || num < 0 || num > 255) return null
      channels.push(num)
    }
  }

  let alpha = 1
  if (parsed.alphaRaw !== undefined) {
    const parsedAlpha = parseAlphaToken(parsed.alphaRaw)
    if (parsedAlpha === null) return null
    alpha = parsedAlpha
  }

  return {
    r: clampChannel(channels[0]),
    g: clampChannel(channels[1]),
    b: clampChannel(channels[2]),
    alpha
  }
}

function parseHslFunction(raw: string): HslColor | null {
  const match = /^hsla?\(([^)]+)\)$/i.exec(raw.trim())
  if (!match) return null
  const parsed = splitCssFunctionArgs(match[1])
  if (!parsed) return null

  const hue = parseAngleDegrees(parsed.args[0])
  if (hue === null) return null

  const sToken = parsed.args[1]
  const lToken = parsed.args[2]
  if (!sToken.endsWith('%') || !lToken.endsWith('%')) return null
  const s = Number(sToken.slice(0, -1))
  const l = Number(lToken.slice(0, -1))
  if (!Number.isFinite(s) || !Number.isFinite(l) || s < 0 || s > 100 || l < 0 || l > 100) {
    return null
  }

  let alpha = 1
  if (parsed.alphaRaw !== undefined) {
    const parsedAlpha = parseAlphaToken(parsed.alphaRaw)
    if (parsedAlpha === null) return null
    alpha = parsedAlpha
  }

  return {
    h: normalizeHue(hue),
    s,
    l,
    alpha
  }
}

function parseOklchFunction(raw: string): OklchColor | null {
  const match = /^oklch\(([^)]+)\)$/i.exec(raw.trim())
  if (!match) return null
  const inner = match[1].trim()
  if (!inner || inner.includes(',')) return null

  const slashParts = inner.split('/')
  if (slashParts.length > 2) return null
  const mainParts = slashParts[0].trim().split(/\s+/).filter(Boolean)
  if (mainParts.length !== 3) return null
  const alphaRaw = slashParts[1]?.trim()
  if (slashParts.length === 2 && !alphaRaw) return null

  const lToken = mainParts[0]
  let l: number
  if (lToken.endsWith('%')) {
    const pct = Number(lToken.slice(0, -1))
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null
    l = pct / 100
  } else {
    const num = Number(lToken)
    if (!Number.isFinite(num) || num < 0 || num > 1) return null
    l = num
  }

  const cToken = mainParts[1]
  let c: number
  if (cToken.endsWith('%')) {
    const pct = Number(cToken.slice(0, -1))
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) return null
    c = (pct / 100) * 0.4
  } else {
    const num = Number(cToken)
    if (!Number.isFinite(num) || num < 0 || num > 0.6) return null
    c = num
  }

  const hue = parseAngleDegrees(mainParts[2])
  if (hue === null) return null

  let alpha = 1
  if (alphaRaw !== undefined) {
    const parsedAlpha = parseAlphaToken(alphaRaw)
    if (parsedAlpha === null) return null
    alpha = parsedAlpha
  }

  return {
    l,
    c,
    h: normalizeHue(hue),
    alpha
  }
}

function finalizeParsedColor(params: {
  input: string
  sourceFormat: ColorFormatKind
  rgb: RgbColor
  hsl: HslColor
  oklch: OklchColor
  inSrgbGamut: boolean
  inP3Gamut: boolean
}): ParsedColorValue {
  const { input, sourceFormat, rgb, hsl, oklch, inSrgbGamut, inP3Gamut } = params
  const hex = rgbToHex(rgb)
  const rgbString = formatRgb(rgb)
  const hslString = formatHsl(hsl)
  const oklchString = formatOklch(oklch)

  const overWhite = compositeOver(rgb, PURE_WHITE)
  const overBlack = compositeOver(rgb, PURE_BLACK)
  const ratioWhite = computeContrastRatio(overWhite, PURE_WHITE)
  const ratioBlack = computeContrastRatio(overBlack, PURE_BLACK)
  const luminance = computeRelativeLuminance(overWhite)

  const gamut: ColorGamutStatus = inSrgbGamut ? 'srgb' : inP3Gamut ? 'display-p3' : 'out-of-gamut'

  return {
    input,
    sourceFormat,
    rgb,
    hsl,
    oklch,
    formats: {
      hex,
      rgb: rgbString,
      hsl: hslString,
      oklch: oklchString
    },
    cssColor: rgbString,
    inSrgbGamut,
    inP3Gamut,
    gamut,
    relativeLuminance: Number(luminance.toFixed(4)),
    contrast: {
      onWhite: {
        ratio: Number(ratioWhite.toFixed(2)),
        grade: gradeContrast(ratioWhite)
      },
      onBlack: {
        ratio: Number(ratioBlack.toFixed(2)),
        grade: gradeContrast(ratioBlack)
      }
    },
    recommendedForeground: ratioBlack >= ratioWhite ? '#111111' : '#FFFFFF'
  }
}

export function parseColorLiteral(
  input: string,
  options?: { allowNamed?: boolean }
): ParsedColorValue | null {
  const trimmed = input.trim()
  if (!trimmed || trimmed.length > 120) return null
  const lower = trimmed.toLowerCase()

  if (options?.allowNamed !== false && Object.hasOwn(NAMED_COLORS, lower)) {
    const rgb = parseHexColor(NAMED_COLORS[lower])
    if (!rgb) return null
    return finalizeParsedColor({
      input: trimmed,
      sourceFormat: 'named',
      rgb,
      hsl: rgbToHsl(rgb),
      oklch: rgbToOklch(rgb),
      inSrgbGamut: true,
      inP3Gamut: true
    })
  }

  if (trimmed.startsWith('#')) {
    const rgb = parseHexColor(trimmed)
    if (!rgb) return null
    return finalizeParsedColor({
      input: trimmed,
      sourceFormat: 'hex',
      rgb,
      hsl: rgbToHsl(rgb),
      oklch: rgbToOklch(rgb),
      inSrgbGamut: true,
      inP3Gamut: true
    })
  }

  if (/^rgba?\(/i.test(trimmed)) {
    const rgb = parseRgbFunction(trimmed)
    if (!rgb) return null
    return finalizeParsedColor({
      input: trimmed,
      sourceFormat: 'rgb',
      rgb,
      hsl: rgbToHsl(rgb),
      oklch: rgbToOklch(rgb),
      inSrgbGamut: true,
      inP3Gamut: true
    })
  }

  if (/^hsla?\(/i.test(trimmed)) {
    const hsl = parseHslFunction(trimmed)
    if (!hsl) return null
    const rgb = hslToRgb(hsl)
    return finalizeParsedColor({
      input: trimmed,
      sourceFormat: 'hsl',
      rgb,
      hsl,
      oklch: rgbToOklch(rgb),
      inSrgbGamut: true,
      inP3Gamut: true
    })
  }

  if (/^oklch\(/i.test(trimmed)) {
    const oklch = parseOklchFunction(trimmed)
    if (!oklch) return null
    const mapped = mapOklchToSrgb(oklch)
    return finalizeParsedColor({
      input: trimmed,
      sourceFormat: 'oklch',
      rgb: mapped.rgb,
      hsl: rgbToHsl(mapped.rgb),
      oklch,
      inSrgbGamut: mapped.inSrgbGamut,
      inP3Gamut: mapped.inP3Gamut
    })
  }

  return null
}

const EMBEDDED_COLOR_PATTERN =
  /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![0-9a-f])|\b(?:rgba?|hsla?|oklch)\([^)\r\n]{3,80}\)/gi

export function extractColorLiteralsFromText(text: string, maxCount = 12): ParsedColorValue[] {
  if (!text) return []
  const results: ParsedColorValue[] = []
  const seen = new Set<string>()
  const matches = text.match(EMBEDDED_COLOR_PATTERN) ?? []

  for (const raw of matches) {
    const parsed = parseColorLiteral(raw, { allowNamed: false })
    if (!parsed) continue
    const dedupeKey = `${parsed.formats.hex}|${parsed.formats.oklch}`
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    results.push(parsed)
    if (results.length >= maxCount) break
  }

  return results
}

export function buildColorPreviewCardMeta(parsed: ParsedColorValue): ColorPreviewCardMeta {
  return {
    cssColor: parsed.cssColor,
    sourceFormat: parsed.sourceFormat,
    hex: parsed.formats.hex,
    rgb: parsed.formats.rgb,
    hsl: parsed.formats.hsl,
    oklch: parsed.formats.oklch,
    alpha: parsed.rgb.alpha,
    inSrgbGamut: parsed.inSrgbGamut,
    inP3Gamut: parsed.inP3Gamut,
    gamut: parsed.gamut,
    relativeLuminance: parsed.relativeLuminance,
    recommendedForeground: parsed.recommendedForeground,
    contrast: parsed.contrast,
    formats: [
      { id: 'hex', label: 'HEX', value: parsed.formats.hex },
      { id: 'rgb', label: 'RGB', value: parsed.formats.rgb },
      { id: 'hsl', label: 'HSL', value: parsed.formats.hsl },
      { id: 'oklch', label: 'OKLCH', value: parsed.formats.oklch }
    ]
  }
}
