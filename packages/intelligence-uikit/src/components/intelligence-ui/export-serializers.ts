import type {
  SandboxUiSpec,
  SandboxUiThemeSnapshot,
} from '@talex-touch/utils/intelligence/intelligence-ui'
import type { TxAiToolChartSpec } from '../../types'
import type { SandboxUiLibraryId } from './schema-version'
import { neutralizeViewportHeightCss } from '@talex-touch/utils/intelligence/intelligence-ui'
import { resolveOfflineVizRuntimes } from './offline-viz-registry'

export type SandboxUiExportFormat = 'html' | 'png' | 'pdf' | 'csv'

export interface SandboxUiExportArtifact {
  format: SandboxUiExportFormat
  filename: string
  mimeType: string
  content: string
  specTitle: string
  themeTokenCount: number
  cspScriptHashes: string[]
  libraries: SandboxUiLibraryId[]
  createdAt: number
}

export interface BuildHardenedStandaloneHtmlOptions {
  libraries?: readonly SandboxUiLibraryId[]
  inlineOfflineLibraries?: boolean
}

// ============================================================================
// Pure synchronous SHA-256 (FIPS 180-4) for deterministic CSP script hashes
// in both Node and browser environments without external dependencies.
// ============================================================================

const SHA256_K = new Uint32Array([
  0x428A2F98, 0x71374491, 0xB5C0FBCF, 0xE9B5DBA5, 0x3956C25B, 0x59F111F1, 0x923F82A4, 0xAB1C5ED5,
  0xD807AA98, 0x12835B01, 0x243185BE, 0x550C7DC3, 0x72BE5D74, 0x80DEB1FE, 0x9BDC06A7, 0xC19BF174,
  0xE49B69C1, 0xEFBE4786, 0x0FC19DC6, 0x240CA1CC, 0x2DE92C6F, 0x4A7484AA, 0x5CB0A9DC, 0x76F988DA,
  0x983E5152, 0xA831C66D, 0xB00327C8, 0xBF597FC7, 0xC6E00BF3, 0xD5A79147, 0x06CA6351, 0x14292967,
  0x27B70A85, 0x2E1B2138, 0x4D2C6DFC, 0x53380D13, 0x650A7354, 0x766A0ABB, 0x81C2C92E, 0x92722C85,
  0xA2BFE8A1, 0xA81A664B, 0xC24B8B70, 0xC76C51A3, 0xD192E819, 0xD6990624, 0xF40E3585, 0x106AA070,
  0x19A4C116, 0x1E376C08, 0x2748774C, 0x34B0BCB5, 0x391C0CB3, 0x4ED8AA4A, 0x5B9CCA4F, 0x682E6FF3,
  0x748F82EE, 0x78A5636F, 0x84C87814, 0x8CC70208, 0x90BEFFFA, 0xA4506CEB, 0xBEF9A3F7, 0xC67178F2,
])

function rotr(value: number, shift: number): number {
  return (value >>> shift) | (value << (32 - shift))
}

function encodeUtf8(input: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(input)
  }
  const bytes: number[] = []
  for (let i = 0; i < input.length; i += 1) {
    let code = input.charCodeAt(i)
    if (code < 0x80) {
      bytes.push(code)
    }
    else if (code < 0x800) {
      bytes.push(0xC0 | (code >> 6), 0x80 | (code & 0x3F))
    }
    else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1)
      if (next >= 0xDC00 && next <= 0xDFFF) {
        code = ((code - 0xD800) << 10) + (next - 0xDC00) + 0x10000
        i += 1
        bytes.push(
          0xF0 | (code >> 18),
          0x80 | ((code >> 12) & 0x3F),
          0x80 | ((code >> 6) & 0x3F),
          0x80 | (code & 0x3F),
        )
        continue
      }
      bytes.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F))
    }
    else {
      bytes.push(0xE0 | (code >> 12), 0x80 | ((code >> 6) & 0x3F), 0x80 | (code & 0x3F))
    }
  }
  return new Uint8Array(bytes)
}

function sha256Bytes(input: string): Uint8Array {
  const data = encodeUtf8(input)
  const bitLenHi = Math.floor((data.length * 8) / 0x100000000)
  const bitLenLo = (data.length * 8) >>> 0
  const paddedLength = (((data.length + 9 + 63) >> 6) << 6)
  const padded = new Uint8Array(paddedLength)
  padded.set(data)
  padded[data.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(paddedLength - 8, bitLenHi, false)
  view.setUint32(paddedLength - 4, bitLenLo, false)

  let h0 = 0x6A09E667
  let h1 = 0xBB67AE85
  let h2 = 0x3C6EF372
  let h3 = 0xA54FF53A
  let h4 = 0x510E527F
  let h5 = 0x9B05688C
  let h6 = 0x1F83D9AB
  let h7 = 0x5BE0CD19

  const w = new Uint32Array(64)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false)
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3)
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7

    for (let i = 0; i < 64; i += 1) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (s0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  const digest = new Uint8Array(32)
  const out = new DataView(digest.buffer)
  out.setUint32(0, h0, false)
  out.setUint32(4, h1, false)
  out.setUint32(8, h2, false)
  out.setUint32(12, h3, false)
  out.setUint32(16, h4, false)
  out.setUint32(20, h5, false)
  out.setUint32(24, h6, false)
  out.setUint32(28, h7, false)
  return digest
}

function bytesToBase64(bytes: Uint8Array): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!
    const b1 = i + 1 < bytes.length ? bytes[i + 1]! : 0
    const b2 = i + 2 < bytes.length ? bytes[i + 2]! : 0
    const triple = (b0 << 16) | (b1 << 8) | b2
    out += alphabet[(triple >> 18) & 0x3F]
    out += alphabet[(triple >> 12) & 0x3F]
    out += i + 1 < bytes.length ? alphabet[(triple >> 6) & 0x3F] : '='
    out += i + 2 < bytes.length ? alphabet[triple & 0x3F] : '='
  }
  return out
}

export function sha256Hex(input: string): string {
  return Array.from(sha256Bytes(input), byte => byte.toString(16).padStart(2, '0')).join('')
}

/** Computes a CSP Level 3 SHA-256 script/style integrity source expression (`'sha256-...'`). */
export function computeSha256CspHash(content: string): string {
  return `'sha256-${bytesToBase64(sha256Bytes(content))}'`
}

// ============================================================================
// Live host theme token extraction (eliminates empty `vars: {}` on export)
// ============================================================================

const EXPORTABLE_HOST_TOKENS = [
  '--tx-bg-color',
  '--tx-bg-color-page',
  '--tx-bg-color-overlay',
  '--tx-fill-color',
  '--tx-fill-color-light',
  '--tx-fill-color-lighter',
  '--tx-border-color',
  '--tx-border-color-light',
  '--tx-border-color-lighter',
  '--tx-text-color-primary',
  '--tx-text-color-regular',
  '--tx-text-color-secondary',
  '--tx-text-color-placeholder',
  '--tx-color-primary',
  '--tx-color-primary-light-9',
  '--tx-color-success',
  '--tx-color-warning',
  '--tx-color-danger',
  '--tx-border-radius-base',
  '--tx-border-radius-large',
  '--tx-font-family',
  '--tx-font-mono',
  '--background',
  '--foreground',
  '--card',
  '--card-foreground',
  '--muted',
  '--muted-foreground',
  '--border',
  '--primary',
  '--primary-foreground',
  '--accent',
  '--accent-foreground',
  '--destructive',
  '--radius',
  '--chart-1',
  '--chart-2',
  '--chart-3',
  '--chart-4',
  '--chart-5',
  '--chart-6',
  '--shell-bg',
  '--shell-surface',
  '--shell-surface-2',
  '--shell-border',
  '--shell-text-primary',
  '--shell-text-secondary',
  '--shell-primary',
] as const

const DEFAULT_LIGHT_EXPORT_VARS: Record<string, string> = {
  '--background': '#ffffff',
  '--foreground': '#1f2329',
  '--card': '#f7f8fb',
  '--card-foreground': '#1f2329',
  '--muted': '#f1f3f7',
  '--muted-foreground': '#6b7280',
  '--border': '#e5e7eb',
  '--primary': '#2563eb',
  '--primary-foreground': '#ffffff',
  '--accent': '#eff6ff',
  '--accent-foreground': '#1e40af',
  '--destructive': '#dc2626',
  '--radius': '10px',
  '--chart-1': '#2563eb',
  '--chart-2': '#059669',
  '--chart-3': '#d97706',
  '--chart-4': '#dc2626',
  '--chart-5': '#7c3aed',
  '--chart-6': '#0891b2',
}

const DEFAULT_DARK_EXPORT_VARS: Record<string, string> = {
  '--background': '#111318',
  '--foreground': '#f3f4f6',
  '--card': '#181b22',
  '--card-foreground': '#f3f4f6',
  '--muted': '#222631',
  '--muted-foreground': '#9ca3af',
  '--border': '#2d3340',
  '--primary': '#60a5fa',
  '--primary-foreground': '#0b1020',
  '--accent': '#1e293b',
  '--accent-foreground': '#bfdbfe',
  '--destructive': '#f87171',
  '--radius': '10px',
  '--chart-1': '#60a5fa',
  '--chart-2': '#34d399',
  '--chart-3': '#fbbf24',
  '--chart-4': '#f87171',
  '--chart-5': '#a78bfa',
  '--chart-6': '#22d3ee',
}

const SAFE_CSS_VAR_NAME_RE = /^--[a-zA-Z0-9_-]{1,64}$/

function sanitizeCssVarValue(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > 256) return null
  if (/[;{}<>\\]/.test(trimmed) || /url\s*\(/i.test(trimmed)) return null
  return trimmed
}

/**
 * Captures the live host theme snapshot including non-empty computed CSS tokens
 * (TuffEx `--tx-*`, T3 semantic tokens, and `--chart-1..6`) so standalone exports
 * match the host theme faithfully.
 */
export function captureLiveHostThemeSnapshot(
  override?: SandboxUiThemeSnapshot | null,
): SandboxUiThemeSnapshot {
  if (typeof document === 'undefined') {
    const appearance = override?.appearance ?? 'light'
    const defaults = appearance === 'dark' ? DEFAULT_DARK_EXPORT_VARS : DEFAULT_LIGHT_EXPORT_VARS
    return {
      appearance,
      reducedMotion: override?.reducedMotion ?? false,
      vars: { ...defaults, ...(override?.vars ?? {}) },
    }
  }

  const root = document.documentElement
  const isDark = override?.appearance
    ? override.appearance === 'dark'
    : (root.classList.contains('dark') || root.dataset.theme === 'dark')
  const appearance = isDark ? 'dark' : 'light'
  const reducedMotion = override?.reducedMotion ?? (
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  )

  const defaults = isDark ? DEFAULT_DARK_EXPORT_VARS : DEFAULT_LIGHT_EXPORT_VARS
  const vars: Record<string, string> = { ...defaults }

  try {
    const computed = getComputedStyle(root)
    for (const token of EXPORTABLE_HOST_TOKENS) {
      const val = sanitizeCssVarValue(computed.getPropertyValue(token))
      if (val) {
        vars[token] = val
      }
    }
    // Bridge `--tx-*` into semantic tokens when `--background`/`--primary` are not directly set
    if (!computed.getPropertyValue('--background').trim() && vars['--tx-bg-color']) {
      vars['--background'] = vars['--tx-bg-color']
    }
    if (!computed.getPropertyValue('--foreground').trim() && vars['--tx-text-color-primary']) {
      vars['--foreground'] = vars['--tx-text-color-primary']
    }
    if (!computed.getPropertyValue('--card').trim() && vars['--tx-bg-color-overlay']) {
      vars['--card'] = vars['--tx-bg-color-overlay']
    }
    if (!computed.getPropertyValue('--border').trim() && vars['--tx-border-color-light']) {
      vars['--border'] = vars['--tx-border-color-light']
    }
    if (!computed.getPropertyValue('--primary').trim() && vars['--tx-color-primary']) {
      vars['--primary'] = vars['--tx-color-primary']
    }
    if (!computed.getPropertyValue('--muted-foreground').trim() && vars['--tx-text-color-secondary']) {
      vars['--muted-foreground'] = vars['--tx-text-color-secondary']
    }
  }
  catch (error) {
    void error
  }

  if (override?.vars) {
    for (const [key, value] of Object.entries(override.vars)) {
      if (!SAFE_CSS_VAR_NAME_RE.test(key)) continue
      const safeValue = sanitizeCssVarValue(value)
      if (safeValue) vars[key] = safeValue
    }
  }

  return { appearance, reducedMotion, vars }
}

function escapeHtmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function escapeCspAttribute(value: string): string {
  return value.replace(/"/g, '&quot;')
}

function neutralizeClosingTag(content: string, tagName: 'script' | 'style'): string {
  const re = new RegExp(`</${tagName}`, 'gi')
  return content.replace(re, `<\\/${tagName}`)
}

function buildStandaloneThemeCss(theme: SandboxUiThemeSnapshot): string {
  const declarations = Object.entries(theme.vars)
    .filter(([key]) => SAFE_CSS_VAR_NAME_RE.test(key))
    .map(([key, value]) => {
      const safe = sanitizeCssVarValue(value)
      return safe ? `  ${key}: ${safe};` : null
    })
    .filter((line): line is string => line !== null)
  return [
    ':root {',
    `  color-scheme: ${theme.appearance};`,
    ...declarations,
    '}',
    'html, body {',
    '  margin: 0;',
    '  padding: 16px;',
    '  background: var(--background);',
    '  color: var(--foreground);',
    '  font-family: var(--tx-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);',
    '  box-sizing: border-box;',
    '}',
    '*, *::before, *::after { box-sizing: border-box; }',
  ].join('\n')
}

function buildStandaloneBridgeScript(theme: SandboxUiThemeSnapshot): string {
  const serializedTheme = JSON.stringify({
    appearance: theme.appearance,
    reducedMotion: theme.reducedMotion,
    vars: theme.vars,
  }).replace(/</g, '\\u003c')
  return [
    '(function(){',
    '  var state = Object.create(null);',
    `  var theme = ${serializedTheme};`,
    '  window.tuffUI = Object.freeze({',
    '    getTheme: function(){ return theme; },',
    '    onThemeChange: function(){ return function(){}; },',
    '    getState: function(key){ return Object.prototype.hasOwnProperty.call(state, key) ? state[key] : undefined; },',
    '    setState: function(key, value){ if (typeof key === "string") state[key] = value; },',
    '    sendPrompt: function(){ return Promise.reject(new Error("Standalone export runs offline without a host chat session.")); },',
    '    invokeAction: function(){ return Promise.reject(new Error("Standalone export runs offline without host tool access.")); },',
    '    openLink: function(payload){ var url = typeof payload === "string" ? payload : (payload && payload.url); if (typeof url === "string" && /^https?:\\/\\//i.test(url)) window.open(url, "_blank", "noopener,noreferrer"); },',
    '    copy: function(text){ if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(String(text || "")); return Promise.resolve(); }',
    '  });',
    '})();',
  ].join('\n')
}

/**
 * Builds a hardened standalone HTML export document for a `SandboxUiSpec`:
 * - Zero `script-src 'unsafe-inline'`: every `<script>` block is authorized strictly by exact SHA-256 CSP hash!
 * - Zero network egress (`connect-src 'none'`, `default-src 'none'`).
 * - Complete host theme CSS variables preserved in `:root`.
 * - Optional allowlisted offline visualization libraries inlined and hashed cleanly.
 */
export function buildHardenedStandaloneHtml(
  spec: SandboxUiSpec,
  themeInput?: SandboxUiThemeSnapshot | null,
  options: BuildHardenedStandaloneHtmlOptions = {},
): { html: string; csp: string; scriptHashes: string[]; themeTokenCount: number; libraries: SandboxUiLibraryId[] } {
  const theme = captureLiveHostThemeSnapshot(themeInput)
  const specLibraries = (spec as { libraries?: readonly SandboxUiLibraryId[] }).libraries
  const requestedLibraries = options.libraries ?? specLibraries ?? []
  const resolvedLibs = resolveOfflineVizRuntimes(requestedLibraries)
  const libEntries = resolvedLibs.ok ? resolvedLibs.entries : []

  const scripts: string[] = [buildStandaloneBridgeScript(theme)]
  if (options.inlineOfflineLibraries !== false) {
    for (const entry of libEntries) {
      scripts.push(neutralizeClosingTag(entry.source, 'script'))
    }
  }

  const userScriptParts: string[] = []
  if (spec.jsFunctions?.trim()) {
    userScriptParts.push(spec.jsFunctions.trim())
  }
  if (spec.jsExpressions && spec.jsExpressions.length > 0) {
    const body = spec.jsExpressions.map(expr => expr.trim()).filter(Boolean).join('\n')
    if (body) userScriptParts.push(body)
  }
  if (userScriptParts.length > 0) {
    scripts.push(neutralizeClosingTag(userScriptParts.join('\n\n'), 'script'))
  }

  const scriptHashes = scripts.map(content => computeSha256CspHash(content))
  const csp = [
    "default-src 'none'",
    `script-src ${scriptHashes.join(' ')}`,
    "style-src 'unsafe-inline'",
    'img-src data: blob:',
    'font-src data:',
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ')

  const title = escapeHtmlText(spec.title?.trim() || 'Tuff Interactive View')
  const themeCss = neutralizeClosingTag(buildStandaloneThemeCss(theme), 'style')
  const userCss = neutralizeClosingTag(neutralizeViewportHeightCss(spec.css ?? '').css, 'style')
  const bodyHtml = spec.html ?? ''
  const libraryMeta = libEntries.length > 0
    ? `  <meta name="tuff-offline-libraries" content="${escapeCspAttribute(libEntries.map(e => `${e.id}@${e.version}`).join(','))}">\n`
    : ''

  const scriptTags = scripts.map(content => `  <script>${content}</script>`).join('\n')
  const html = [
    '<!DOCTYPE html>',
    `<html lang="en" class="${theme.appearance === 'dark' ? 'dark' : 'light'}" data-theme="${theme.appearance}">`,
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    `  <meta http-equiv="Content-Security-Policy" content="${escapeCspAttribute(csp)}">`,
    `${libraryMeta}  <title>${title}</title>`,
    `  <style>\n${themeCss}\n  </style>`,
    userCss ? `  <style>\n${userCss}\n  </style>` : '',
    '</head>',
    '<body>',
    bodyHtml,
    scriptTags,
    '</body>',
    '</html>',
  ].filter(Boolean).join('\n')

  return {
    html,
    csp,
    scriptHashes,
    themeTokenCount: Object.keys(theme.vars).length,
    libraries: libEntries.map(entry => entry.id),
  }
}

// ============================================================================
// Chart CSV serializer & structured artifact payload builder
// ============================================================================

function escapeCsvCell(raw: string | number): string {
  let text = String(raw)
  // Neutralize spreadsheet formula injection when exporting string labels
  if (typeof raw === 'string' && /^[=+\-@\t\r]/.test(text)) {
    text = `'${text}`
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`
  }
  return text
}

export function serializeChartToCsv(spec: TxAiToolChartSpec): string {
  const header = [
    spec.xLabel?.trim() || 'Label',
    ...spec.series.map((entry, idx) => entry.name?.trim() || `Series ${idx + 1}`),
  ]
  const lines: string[] = [header.map(cell => escapeCsvCell(cell)).join(',')]
  for (let row = 0; row < spec.labels.length; row += 1) {
    const label = spec.labels[row] ?? ''
    const cells: Array<string | number> = [label]
    for (const entry of spec.series) {
      const value = entry.values[row]
      cells.push(typeof value === 'number' && Number.isFinite(value) ? value : 0)
    }
    lines.push(cells.map(cell => escapeCsvCell(cell)).join(','))
  }
  return `${lines.join('\n')}\n`
}

function slugifyFilename(title: string, fallback: string): string {
  const cleaned = title
    .toLowerCase()
    .replace(/[^a-z0-9\u4E00-\u9FA5_-]+/gi, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  return cleaned || fallback
}

export function buildExportArtifactPayload(options: {
  format: SandboxUiExportFormat
  spec?: SandboxUiSpec | null
  chartSpec?: TxAiToolChartSpec | null
  theme?: SandboxUiThemeSnapshot | null
  binaryBase64?: string
  title?: string
}): SandboxUiExportArtifact {
  const specTitle = options.title?.trim()
    || options.spec?.title?.trim()
    || options.chartSpec?.title?.trim()
    || 'interactive-view'
  const slug = slugifyFilename(specTitle, 'tuff-artifact')

  if (options.format === 'csv' && options.chartSpec) {
    return {
      format: 'csv',
      filename: `${slug}.csv`,
      mimeType: 'text/csv;charset=utf-8',
      content: serializeChartToCsv(options.chartSpec),
      specTitle,
      themeTokenCount: 0,
      cspScriptHashes: [],
      libraries: [],
      createdAt: Date.now(),
    }
  }

  if (options.format === 'png' || options.format === 'pdf') {
    const htmlBuild = options.spec ? buildHardenedStandaloneHtml(options.spec, options.theme) : null
    return {
      format: options.format,
      filename: `${slug}.${options.format}`,
      mimeType: options.format === 'png' ? 'image/png' : 'application/pdf',
      content: options.binaryBase64 ?? htmlBuild?.html ?? '',
      specTitle,
      themeTokenCount: htmlBuild?.themeTokenCount ?? 0,
      cspScriptHashes: htmlBuild?.scriptHashes ?? [],
      libraries: htmlBuild?.libraries ?? [],
      createdAt: Date.now(),
    }
  }

  const built = options.spec
    ? buildHardenedStandaloneHtml(options.spec, options.theme)
    : { html: '', scriptHashes: [], themeTokenCount: 0, libraries: [] as SandboxUiLibraryId[] }
  return {
    format: 'html',
    filename: `${slug}.html`,
    mimeType: 'text/html;charset=utf-8',
    content: built.html,
    specTitle,
    themeTokenCount: built.themeTokenCount,
    cspScriptHashes: built.scriptHashes,
    libraries: built.libraries,
    createdAt: Date.now(),
  }
}
