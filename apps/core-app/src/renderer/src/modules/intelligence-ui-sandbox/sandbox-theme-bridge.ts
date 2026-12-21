import type { SandboxUiThemeSnapshot } from '@talex-touch/utils/intelligence/intelligence-ui'
import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { escapeStyleClose } from '@talex-touch/utils/intelligence/intelligence-ui'

const CSS_CUSTOM_PROP_RE = /^--[a-zA-Z0-9_-]+$/
const UNSAFE_CSS_VALUE_RE = /[{};<>\r\n]/g

interface ThemeFallbackPalette {
  background: string
  foreground: string
  card: string
  cardForeground: string
  popover: string
  popoverForeground: string
  muted: string
  mutedForeground: string
  secondary: string
  secondaryForeground: string
  border: string
  borderSubtle: string
  ring: string
  primary: string
  primaryForeground: string
  accent: string
  accentForeground: string
  accentSurface: string
  destructive: string
  destructiveForeground: string
  destructiveSurface: string
  warning: string
  warningForeground: string
  warningSurface: string
  success: string
  successForeground: string
  successSurface: string
  info: string
  infoForeground: string
  infoSurface: string
  codeBackground: string
  chart1: string
  chart2: string
  chart3: string
  chart4: string
  chart5: string
  chart6: string
  radius: string
  fontSans: string
  fontMono: string
}

const LIGHT_FALLBACK: ThemeFallbackPalette = {
  background: '#ffffff',
  foreground: '#1d1d1f',
  card: '#f7f7f8',
  cardForeground: '#1d1d1f',
  popover: '#ffffff',
  popoverForeground: '#1d1d1f',
  muted: '#f1f3f5',
  mutedForeground: '#6e6e73',
  secondary: '#efeff1',
  secondaryForeground: '#1d1d1f',
  border: '#e5e5e5',
  borderSubtle: '#eef0f3',
  ring: '#2b7fd9',
  primary: '#2b7fd9',
  primaryForeground: '#ffffff',
  accent: '#2b7fd9',
  accentForeground: '#1d1d1f',
  accentSurface: '#2b7fd91a',
  destructive: '#c4342b',
  destructiveForeground: '#ffffff',
  destructiveSurface: '#c4342b14',
  warning: '#946210',
  warningForeground: '#ffffff',
  warningSurface: '#94621014',
  success: '#26794e',
  successForeground: '#ffffff',
  successSurface: '#26794e14',
  info: '#6e6e73',
  infoForeground: '#ffffff',
  infoSurface: '#6e6e7314',
  codeBackground: '#f3f4f6',
  chart1: '#2563eb',
  chart2: '#059669',
  chart3: '#d97706',
  chart4: '#db2777',
  chart5: '#7c3aed',
  chart6: '#e11d48',
  radius: '10px',
  fontSans:
    '"Inter", "PingFang SC", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  fontMono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
}

const DARK_FALLBACK: ThemeFallbackPalette = {
  background: '#141414',
  foreground: '#f5f5f7',
  card: '#1c1c1e',
  cardForeground: '#f5f5f7',
  popover: '#1e1e22',
  popoverForeground: '#f5f5f7',
  muted: '#26262b',
  mutedForeground: '#aeaeb2',
  secondary: '#2c2c2e',
  secondaryForeground: '#f5f5f7',
  border: '#333335',
  borderSubtle: '#26262a',
  ring: '#4e9ae6',
  primary: '#4e9ae6',
  primaryForeground: '#0a2540',
  accent: '#4e9ae6',
  accentForeground: '#f5f5f7',
  accentSurface: '#4e9ae626',
  destructive: '#e0655c',
  destructiveForeground: '#ffffff',
  destructiveSurface: '#e0655c26',
  warning: '#d9a441',
  warningForeground: '#141414',
  warningSurface: '#d9a44126',
  success: '#46b57c',
  successForeground: '#141414',
  successSurface: '#46b57c26',
  info: '#98989d',
  infoForeground: '#141414',
  infoSurface: '#98989d26',
  codeBackground: '#1a1a1f',
  chart1: '#60a5fa',
  chart2: '#34d399',
  chart3: '#fbbf24',
  chart4: '#f472b6',
  chart5: '#a78bfa',
  chart6: '#fb7185',
  radius: '10px',
  fontSans:
    '"Inter", "PingFang SC", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  fontMono: '"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace'
}

export function sanitizeCssVarValue(raw: string): string {
  return escapeStyleClose(raw.replace(UNSAFE_CSS_VALUE_RE, '').trim())
}

function readFirstComputedVar(
  computed: CSSStyleDeclaration | null,
  names: readonly string[],
  fallback: string
): string {
  if (computed) {
    for (const name of names) {
      const value = sanitizeCssVarValue(computed.getPropertyValue(name))
      if (value) return value
    }
  }
  return fallback
}

function detectAppearance(root: HTMLElement | null): 'dark' | 'light' {
  if (!root) return 'light'
  const dataTheme = root.getAttribute('data-theme')?.trim().toLowerCase()
  if (dataTheme === 'dark') return 'dark'
  if (dataTheme === 'light') return 'light'
  if (root.classList.contains('dark')) return 'dark'
  return 'light'
}

function detectReducedMotion(root: HTMLElement | null, win: Window | null): boolean {
  if (root) {
    if (root.getAttribute('data-reduced-motion') === 'true') return true
    if (root.classList.contains('reduce-motion')) return true
  }
  if (win && typeof win.matchMedia === 'function') {
    try {
      return win.matchMedia('(prefers-reduced-motion: reduce)').matches
    } catch {
      return false
    }
  }
  return false
}

/**
 * Reads active TuffEx `--tx-*` and shell `--shell-*` computed CSS variables from
 * `document.documentElement` and maps them onto T3's semantic `:root` token vocabulary,
 * OIU's `--color-*` / `--border-radius-*` tokens, and pass-through `--tx-*` aliases.
 */
export function captureHostThemeSnapshot(
  doc: Document | null = hasDocument() ? document : null,
  win: Window | null = hasWindow() ? window : null
): SandboxUiThemeSnapshot {
  const root = doc?.documentElement ?? null
  const appearance = detectAppearance(root)
  const reducedMotion = detectReducedMotion(root, win)
  const palette = appearance === 'dark' ? DARK_FALLBACK : LIGHT_FALLBACK

  let computed: CSSStyleDeclaration | null = null
  if (root && win && typeof win.getComputedStyle === 'function') {
    try {
      computed = win.getComputedStyle(root)
    } catch {
      computed = null
    }
  }

  const background = readFirstComputedVar(
    computed,
    ['--tx-bg-color-page', '--shell-bg', '--tx-bg-color'],
    palette.background
  )
  const foreground = readFirstComputedVar(
    computed,
    ['--tx-text-color-primary', '--shell-text-primary'],
    palette.foreground
  )
  const card = readFirstComputedVar(
    computed,
    ['--tx-bg-color', '--shell-surface', '--tx-fill-color-blank'],
    palette.card
  )
  const popover = readFirstComputedVar(
    computed,
    ['--tx-bg-color-overlay', '--tx-bg-color', '--shell-surface'],
    palette.popover
  )
  const muted = readFirstComputedVar(
    computed,
    ['--tx-fill-color-light', '--tx-fill-color-lighter', '--shell-surface-2'],
    palette.muted
  )
  const mutedForeground = readFirstComputedVar(
    computed,
    ['--tx-text-color-secondary', '--shell-text-secondary'],
    palette.mutedForeground
  )
  const tertiaryForeground = readFirstComputedVar(
    computed,
    ['--tx-text-color-placeholder', '--shell-text-muted', '--tx-text-color-secondary'],
    mutedForeground
  )
  const secondary = readFirstComputedVar(
    computed,
    ['--tx-fill-color', '--shell-surface-2'],
    palette.secondary
  )
  const border = readFirstComputedVar(
    computed,
    ['--tx-border-color', '--shell-border'],
    palette.border
  )
  const borderSubtle = readFirstComputedVar(
    computed,
    ['--tx-border-color-light', '--tx-border-color-lighter', '--shell-border'],
    palette.borderSubtle
  )
  const primary = readFirstComputedVar(
    computed,
    ['--tx-color-primary', '--shell-primary'],
    palette.primary
  )
  const ring = readFirstComputedVar(
    computed,
    ['--tx-focus-ring-color', '--shell-focus-ring', '--tx-color-primary', '--shell-primary'],
    primary
  )
  const primaryForeground = readFirstComputedVar(
    computed,
    ['--shell-on-primary', '--tx-color-white'],
    palette.primaryForeground
  )
  const accent = readFirstComputedVar(
    computed,
    ['--tx-color-primary', '--shell-primary'],
    palette.accent
  )
  const accentSurface = readFirstComputedVar(
    computed,
    ['--tx-color-primary-light-9', '--shell-primary-soft'],
    palette.accentSurface
  )
  const destructive = readFirstComputedVar(
    computed,
    ['--tx-color-danger', '--shell-danger'],
    palette.destructive
  )
  const destructiveSurface = readFirstComputedVar(
    computed,
    ['--tx-color-danger-light-9', '--shell-danger-soft'],
    palette.destructiveSurface
  )
  const warning = readFirstComputedVar(
    computed,
    ['--tx-color-warning', '--shell-warning'],
    palette.warning
  )
  const warningSurface = readFirstComputedVar(
    computed,
    ['--tx-color-warning-light-9', '--shell-warning-soft'],
    palette.warningSurface
  )
  const success = readFirstComputedVar(
    computed,
    ['--tx-color-success', '--shell-success'],
    palette.success
  )
  const successSurface = readFirstComputedVar(
    computed,
    ['--tx-color-success-light-9', '--shell-success-soft'],
    palette.successSurface
  )
  const info = readFirstComputedVar(computed, ['--tx-color-info', '--shell-info'], palette.info)
  const infoSurface = readFirstComputedVar(
    computed,
    ['--tx-color-info-light-9', '--shell-info-soft'],
    palette.infoSurface
  )
  const codeBackground = readFirstComputedVar(
    computed,
    ['--tx-fill-color-darker', '--tx-fill-color-light', '--shell-surface-2'],
    palette.codeBackground
  )
  const radius = readFirstComputedVar(
    computed,
    ['--tx-border-radius-base', '--shell-radius-md'],
    palette.radius
  )
  const fontSans = readFirstComputedVar(
    computed,
    ['--tx-font-family', '--shell-font-sans'],
    palette.fontSans
  )
  const fontMono = readFirstComputedVar(
    computed,
    ['--tx-font-mono', '--tx-font-family-mono', '--shell-font-mono'],
    palette.fontMono
  )

  const chart1 = readFirstComputedVar(computed, ['--tx-chart-1', '--chart-1'], palette.chart1)
  const chart2 = readFirstComputedVar(computed, ['--tx-chart-2', '--chart-2'], palette.chart2)
  const chart3 = readFirstComputedVar(computed, ['--tx-chart-3', '--chart-3'], palette.chart3)
  const chart4 = readFirstComputedVar(computed, ['--tx-chart-4', '--chart-4'], palette.chart4)
  const chart5 = readFirstComputedVar(computed, ['--tx-chart-5', '--chart-5'], palette.chart5)
  const chart6 = readFirstComputedVar(computed, ['--tx-chart-6', '--chart-6'], palette.chart6)

  const vars: Record<string, string> = {
    // T3 semantic token vocabulary
    '--background': background,
    '--foreground': foreground,
    '--card': card,
    '--card-foreground': foreground,
    '--popover': popover,
    '--popover-foreground': foreground,
    '--muted': muted,
    '--muted-foreground': mutedForeground,
    '--secondary': secondary,
    '--secondary-foreground': foreground,
    '--border': border,
    '--ring': ring,
    '--primary': primary,
    '--primary-foreground': primaryForeground,
    '--accent': accent,
    '--accent-foreground': foreground,
    '--accent-surface': accentSurface,
    '--destructive': destructive,
    '--destructive-foreground': palette.destructiveForeground,
    '--destructive-surface': destructiveSurface,
    '--warning': warning,
    '--warning-foreground': palette.warningForeground,
    '--warning-surface': warningSurface,
    '--success': success,
    '--success-foreground': palette.successForeground,
    '--info': info,
    '--info-foreground': palette.infoForeground,
    '--code-background': codeBackground,
    '--chart-1': chart1,
    '--chart-2': chart2,
    '--chart-3': chart3,
    '--chart-4': chart4,
    '--chart-5': chart5,
    '--chart-6': chart6,
    '--radius': radius,
    '--font-sans': fontSans,
    '--font-mono': fontMono,

    // OIU compatibility token vocabulary
    '--color-background-primary': background,
    '--color-background-secondary': card,
    '--color-background-tertiary': muted,
    '--color-background-info': infoSurface,
    '--color-background-danger': destructiveSurface,
    '--color-background-success': successSurface,
    '--color-background-warning': warningSurface,
    '--color-text-primary': foreground,
    '--color-text-secondary': mutedForeground,
    '--color-text-tertiary': tertiaryForeground,
    '--color-text-info': info,
    '--color-text-danger': destructive,
    '--color-text-success': success,
    '--color-text-warning': warning,
    '--color-border-primary': border,
    '--color-border-secondary': borderSubtle,
    '--color-border-tertiary': borderSubtle,
    '--border-radius-md': '8px',
    '--border-radius-lg': radius,
    '--border-radius-xl': '14px',

    // Core TuffEx pass-through tokens
    '--tx-bg-color': card,
    '--tx-bg-color-page': background,
    '--tx-bg-color-overlay': popover,
    '--tx-fill-color': secondary,
    '--tx-fill-color-light': muted,
    '--tx-text-color-primary': foreground,
    '--tx-text-color-secondary': mutedForeground,
    '--tx-border-color': border,
    '--tx-border-color-light': borderSubtle,
    '--tx-color-primary': primary,
    '--tx-color-success': success,
    '--tx-color-warning': warning,
    '--tx-color-danger': destructive,
    '--tx-color-info': info,
    '--tx-font-family': fontSans,
    '--tx-font-mono': fontMono
  }

  return {
    appearance,
    reducedMotion,
    vars
  }
}

export interface FramelessBaseStylesheetOptions {
  /** Disables all pointer events and selection while streaming read-only preview HTML. */
  streamingPreview?: boolean
}

const OIU_SVG_COLOR_RAMPS_CSS = `
/* OIU SVG semantic color ramps (light) */
.c-purple { --c-fill: #f3e8ff; --c-stroke: #7c3aed; --c-title: #4c1d95; --c-subtitle: #6d28d9; }
.c-teal   { --c-fill: #ccfbf1; --c-stroke: #0d9488; --c-title: #134e4a; --c-subtitle: #0f766e; }
.c-coral  { --c-fill: #ffedd5; --c-stroke: #ea580c; --c-title: #7c2d12; --c-subtitle: #c2410c; }
.c-pink   { --c-fill: #fce7f3; --c-stroke: #db2777; --c-title: #831843; --c-subtitle: #be185d; }
.c-gray   { --c-fill: #f3f4f6; --c-stroke: #6b7280; --c-title: #1f2937; --c-subtitle: #4b5563; }
.c-blue   { --c-fill: #dbeafe; --c-stroke: #2563eb; --c-title: #1e3a8a; --c-subtitle: #1d4ed8; }
.c-green  { --c-fill: #dcfce7; --c-stroke: #16a34a; --c-title: #14532d; --c-subtitle: #15803d; }
.c-amber  { --c-fill: #fef3c7; --c-stroke: #d97706; --c-title: #78350f; --c-subtitle: #b45309; }
.c-red    { --c-fill: #fee2e2; --c-stroke: #dc2626; --c-title: #7f1d1d; --c-subtitle: #b91c1c; }

/* OIU SVG semantic color ramps (dark) */
html[data-theme="dark"] .c-purple { --c-fill: #2e1065; --c-stroke: #a78bfa; --c-title: #ede9fe; --c-subtitle: #c4b5fd; }
html[data-theme="dark"] .c-teal   { --c-fill: #042f2e; --c-stroke: #2dd4bf; --c-title: #ccfbf1; --c-subtitle: #5eead4; }
html[data-theme="dark"] .c-coral  { --c-fill: #431407; --c-stroke: #fb923c; --c-title: #ffedd5; --c-subtitle: #fdba74; }
html[data-theme="dark"] .c-pink   { --c-fill: #500724; --c-stroke: #f472b6; --c-title: #fce7f3; --c-subtitle: #f9a8d4; }
html[data-theme="dark"] .c-gray   { --c-fill: #1f2937; --c-stroke: #9ca3af; --c-title: #f3f4f6; --c-subtitle: #d1d5db; }
html[data-theme="dark"] .c-blue   { --c-fill: #172554; --c-stroke: #60a5fa; --c-title: #dbeafe; --c-subtitle: #93c5fd; }
html[data-theme="dark"] .c-green  { --c-fill: #052e16; --c-stroke: #4ade80; --c-title: #dcfce7; --c-subtitle: #86efac; }
html[data-theme="dark"] .c-amber  { --c-fill: #451a03; --c-stroke: #fbbf24; --c-title: #fef3c7; --c-subtitle: #fcd34d; }
html[data-theme="dark"] .c-red    { --c-fill: #450a0a; --c-stroke: #f87171; --c-title: #fee2e2; --c-subtitle: #fca5a5; }

.c-purple, .c-teal, .c-coral, .c-pink, .c-gray, .c-blue, .c-green, .c-amber, .c-red {
  color: var(--c-title);
}
svg .c-purple > rect, svg .c-purple > circle, svg .c-purple > ellipse, svg .c-purple > polygon, svg .c-purple > path,
svg .c-teal > rect,   svg .c-teal > circle,   svg .c-teal > ellipse,   svg .c-teal > polygon,   svg .c-teal > path,
svg .c-coral > rect,  svg .c-coral > circle,  svg .c-coral > ellipse,  svg .c-coral > polygon,  svg .c-coral > path,
svg .c-pink > rect,   svg .c-pink > circle,   svg .c-pink > ellipse,   svg .c-pink > polygon,   svg .c-pink > path,
svg .c-gray > rect,   svg .c-gray > circle,   svg .c-gray > ellipse,   svg .c-gray > polygon,   svg .c-gray > path,
svg .c-blue > rect,   svg .c-blue > circle,   svg .c-blue > ellipse,   svg .c-blue > polygon,   svg .c-blue > path,
svg .c-green > rect,  svg .c-green > circle,  svg .c-green > ellipse,  svg .c-green > polygon,  svg .c-green > path,
svg .c-amber > rect,  svg .c-amber > circle,  svg .c-amber > ellipse,  svg .c-amber > polygon,  svg .c-amber > path,
svg .c-red > rect,    svg .c-red > circle,    svg .c-red > ellipse,    svg .c-red > polygon,    svg .c-red > path {
  fill: var(--c-fill);
  stroke: var(--c-stroke);
}
svg [class*="c-"] text.th { fill: var(--c-title); font-weight: 600; }
svg [class*="c-"] text.ts { fill: var(--c-subtitle); }
`.trim()

/**
 * Builds the T3 Frameless Base Stylesheet:
 * - Transparent outer `html`/`body` (no double card border)
 * - Overridable `8px` `html` gutter so focus rings/shadows aren't clipped
 * - Forced `html, body { height: auto !important; min-height: 0 !important; }` anti-shake rule
 * - Crisp default form controls & OIU `.c-*` SVG semantic color ramps (light & dark)
 */
export function buildFramelessBaseStylesheet(
  theme: SandboxUiThemeSnapshot,
  options: FramelessBaseStylesheetOptions = {}
): string {
  const varLines: string[] = []
  for (const [key, rawValue] of Object.entries(theme.vars)) {
    if (!CSS_CUSTOM_PROP_RE.test(key) || typeof rawValue !== 'string') continue
    const safeValue = sanitizeCssVarValue(rawValue)
    if (!safeValue) continue
    varLines.push(`  ${key}: ${safeValue};`)
  }

  return [
    ':root {',
    `  color-scheme: ${theme.appearance};`,
    ...varLines,
    '}',
    '*, *::before, *::after { box-sizing: border-box; }',
    'html {',
    '  padding: 8px;',
    '  margin: 0;',
    '  background: transparent;',
    '  color: var(--foreground);',
    '  font-family: var(--font-sans);',
    '  font-size: 14px;',
    '  line-height: 1.5;',
    '  -webkit-font-smoothing: antialiased;',
    '}',
    'body {',
    '  margin: 0;',
    '  padding: 0;',
    '  background: transparent;',
    '  color: var(--foreground);',
    '  font-family: var(--font-sans);',
    '  overflow-x: hidden;',
    '}',
    'html, body { height: auto !important; min-height: 0 !important; }',
    'a { color: var(--primary); text-decoration: underline; text-underline-offset: 2px; }',
    'hr { border: 0; border-top: 1px solid var(--border); margin: 12px 0; }',
    'code, pre { font-family: var(--font-mono); background: var(--code-background); border-radius: 6px; }',
    'code { padding: 1px 5px; font-size: 0.9em; }',
    'pre { padding: 10px 12px; overflow-x: auto; margin: 0; }',
    'pre code { padding: 0; background: transparent; }',
    'table { border-collapse: collapse; width: 100%; font-size: 13px; }',
    'th, td { padding: 8px 10px; text-align: left; border-bottom: 1px solid var(--border); }',
    'th { font-weight: 600; color: var(--muted-foreground); }',
    'button, input, select, textarea { font: inherit; color: inherit; }',
    'button {',
    '  display: inline-flex; align-items: center; justify-content: center; gap: 6px;',
    '  cursor: pointer; border-radius: var(--border-radius-md, 8px);',
    '  border: 1px solid var(--border); background: var(--card); color: var(--card-foreground);',
    '  padding: 6px 12px; line-height: 1.4;',
    '}',
    'button:hover:not(:disabled) { background: var(--secondary); }',
    'button:disabled { opacity: 0.55; cursor: not-allowed; }',
    'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]), select, textarea {',
    '  border-radius: var(--border-radius-md, 8px); border: 1px solid var(--border);',
    '  background: var(--card); color: var(--card-foreground); padding: 6px 10px; line-height: 1.4;',
    '}',
    'input[type="range"] { accent-color: var(--primary); cursor: pointer; }',
    'input[type="checkbox"], input[type="radio"] { accent-color: var(--primary); width: 15px; height: 15px; cursor: pointer; vertical-align: middle; }',
    'button:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible, a:focus-visible {',
    '  outline: 2px solid var(--ring); outline-offset: 2px;',
    '}',
    'img, svg, canvas { max-width: 100%; }',
    OIU_SVG_COLOR_RAMPS_CSS,
    '@media (prefers-reduced-motion: reduce) {',
    '  *, *::before, *::after { animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important; }',
    '}',
    'html[data-reduced-motion="true"] *, html[data-reduced-motion="true"] *::before, html[data-reduced-motion="true"] *::after {',
    '  animation-duration: 0.01ms !important; animation-iteration-count: 1 !important; transition-duration: 0.01ms !important; scroll-behavior: auto !important;',
    '}',
    ...(options.streamingPreview
      ? ['body { pointer-events: none !important; user-select: none !important; }']
      : [])
  ].join('\n')
}

function serializeThemeSnapshot(snapshot: SandboxUiThemeSnapshot): string {
  return JSON.stringify(snapshot)
}

/**
 * Observes `document.documentElement` (`class`, `style`, `data-theme`, `data-reduced-motion`)
 * and `prefers-reduced-motion` media query changes, invoking `onChange` only when the resolved
 * theme snapshot actually changes.
 */
export function observeHostThemeChanges(
  onChange: (snapshot: SandboxUiThemeSnapshot) => void,
  doc: Document | null = hasDocument() ? document : null,
  win: Window | null = hasWindow() ? window : null
): () => void {
  if (!doc?.documentElement) {
    return () => {}
  }

  let lastSerialized = serializeThemeSnapshot(captureHostThemeSnapshot(doc, win))

  const notifyIfChanged = (): void => {
    const next = captureHostThemeSnapshot(doc, win)
    const serialized = serializeThemeSnapshot(next)
    if (serialized === lastSerialized) return
    lastSerialized = serialized
    onChange(next)
  }

  let observer: MutationObserver | null = null
  if (typeof MutationObserver !== 'undefined') {
    observer = new MutationObserver(() => {
      notifyIfChanged()
    })
    observer.observe(doc.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme', 'data-reduced-motion']
    })
  }

  let reducedMotionQuery: MediaQueryList | null = null
  const onMotionChange = (): void => {
    notifyIfChanged()
  }

  if (win && typeof win.matchMedia === 'function') {
    try {
      reducedMotionQuery = win.matchMedia('(prefers-reduced-motion: reduce)')
      if (typeof reducedMotionQuery.addEventListener === 'function') {
        reducedMotionQuery.addEventListener('change', onMotionChange)
      } else if (typeof reducedMotionQuery.addListener === 'function') {
        reducedMotionQuery.addListener(onMotionChange)
      }
    } catch {
      reducedMotionQuery = null
    }
  }

  return () => {
    observer?.disconnect()
    observer = null
    if (reducedMotionQuery) {
      if (typeof reducedMotionQuery.removeEventListener === 'function') {
        reducedMotionQuery.removeEventListener('change', onMotionChange)
      } else if (typeof reducedMotionQuery.removeListener === 'function') {
        reducedMotionQuery.removeListener(onMotionChange)
      }
      reducedMotionQuery = null
    }
  }
}
