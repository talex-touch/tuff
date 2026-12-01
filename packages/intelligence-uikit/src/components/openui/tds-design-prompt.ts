/**
 * Compact TDS Visual Craft Prompt, Directed Design Prompt Builder, and Static Anti-Slop Auditor
 * for standalone HTML/SVG design artifacts.
 *
 * - Default `buildTdsDesignArtifactPrompt()` stays strictly under 1200 UTF-8 bytes and is cached
 *   once per process so baseline AI visual turns never regress token budget.
 * - Opt-in `buildTdsDirectedDesignPrompt(...)` layers a chosen deterministic visual direction
 *   and/or scenario-matched Taste card cleanly within `<= 2600` UTF-8 bytes (`2.6 KB`).
 * - `auditDesignAntiPatterns(code)` flags common AI-slop defects without DOM or Node dependencies.
 */

import type { TdsDesignDirection } from './tds-direction-dealer'
import type { TdsTasteScenario } from './tds-taste-rules'
import { formatDirectionPromptBlock, getDesignDirectionById } from './tds-direction-dealer'
import { selectTasteRules, utf8ByteLength } from './tds-taste-rules'

/** Hard UTF-8 byte budget for the compact default TDS design artifact prompt. */
export const TDS_DESIGN_PROMPT_MAX_BYTES = 1200

/** Hard UTF-8 byte budget for the opt-in directed TDS design prompt (<= 2.6 KB). */
export const TDS_DIRECTED_DESIGN_PROMPT_MAX_BYTES = 2600

export interface TdsDirectedDesignPromptOptions {
  /** Direction ID from `TDS_DESIGN_DIRECTIONS`. */
  directionId?: string
  /** Explicit visual direction object (takes precedence over `directionId`). */
  direction?: TdsDesignDirection
  /** Explicit UI scenario (or supported alias) for Taste rule selection. */
  scenario?: TdsTasteScenario | string
  /** User prompt (EN/ZH) used for automatic Taste scenario matching when `scenario` is omitted. */
  prompt?: string
  /**
   * Whether to include matched Taste rules.
   * Defaults to `true` when `scenario` or a non-empty `prompt` is supplied; pass `true` to
   * include universal anti-slop guardrails explicitly, or `false` to disable Taste rules.
   */
  includeTasteRules?: boolean
  /** Hard UTF-8 byte cap for the assembled prompt (default: `2600`). */
  maxBytes?: number
}

export type TdsAntiPatternRuleId =
  | 'purple-slop-gradient'
  | 'gradient-clip-text'
  | 'pure-black-canvas'
  | 'viewport-unit-canvas'
  | 'remote-asset-url'
  | 'heavy-glow-or-thick-border'
  | 'missing-semantic-tokens'
  | 'excessive-inline-hex'
  | 'placeholder-slop'
  | 'emoji-ui-icon'

export type TdsAntiPatternSeverity = 'error' | 'warning' | 'info'

export interface TdsAntiPatternFinding {
  readonly ruleId: TdsAntiPatternRuleId
  readonly severity: TdsAntiPatternSeverity
  readonly message: string
  readonly fixHint: string
  readonly line?: number
  readonly snippet?: string
}

export interface TdsAntiPatternAuditCounts {
  readonly total: number
  readonly errors: number
  readonly warnings: number
  readonly infos: number
}

export interface TdsAntiPatternAuditReport {
  readonly passed: boolean
  readonly score: number
  readonly findings: readonly TdsAntiPatternFinding[]
  readonly counts: TdsAntiPatternAuditCounts
}

export interface AuditDesignAntiPatternsOptions {
  /** Maximum un-tokenized raw inline hex colors before flagging (default: `6`). */
  maxInlineHexColors?: number
  /** Flag `100vh`/`100vw`/`h-screen`/`w-screen` in fixed canvas frames (default: `true`). */
  fixedFrame?: boolean
}

const TDS_DESIGN_ARTIFACT_PROMPT_LINES = [
  '[TDS Visual Artifact Contract]',
  'When generating standalone HTML/SVG UI mockups, prototypes, or visual previews:',
  '1. Tokens: Use `--shell-bg`, `--shell-surface`, `--shell-border`, `--shell-text-primary`, `--shell-text-secondary`, `--shell-primary` (with fallbacks). Dark neutral canvas is `#141414` (never `#000000`); light canvas is `#ffffff`.',
  '2. Offline-safe: Zero external URLs (`http://`, `https://`, CDN fonts/icons/images). Use inline `<svg>` and system font stacks only.',
  '3. Layout & contrast: Never use `100vh`/`100vw`/`h-screen` in fixed canvas frames; size with `100%`, flex, or grid. Enforce WCAG AA >= 4.5:1 text contrast, 13-14px body text, and `font-variant-numeric: tabular-nums` for numbers.',
  '4. Anti-slop craft: No neon/rainbow gradients, `background-clip: text`, heavy blur/glow shadows, thick borders (`border-width >= 3px`; use 1px hairlines), nested Card-in-Card, emoji icons, or fake placeholder metrics. Never convey status by color alone.',
] as const

let cachedTdsDesignArtifactPrompt: string | null = null

function getCachedBaseTdsDesignPrompt(): string {
  if (cachedTdsDesignArtifactPrompt === null) {
    cachedTdsDesignArtifactPrompt = TDS_DESIGN_ARTIFACT_PROMPT_LINES.join('\n')
  }
  return cachedTdsDesignArtifactPrompt
}

function hasDirectedOptions(options?: TdsDirectedDesignPromptOptions): boolean {
  if (!options)
    return false
  return Boolean(
    options.direction
    || (typeof options.directionId === 'string' && options.directionId.trim().length > 0)
    || (typeof options.scenario === 'string' && options.scenario.trim().length > 0)
    || (typeof options.prompt === 'string' && options.prompt.trim().length > 0)
    || options.includeTasteRules === true
    || options.maxBytes !== undefined,
  )
}

function fitBlockWithinBytes(block: string, maxBytes: number): string {
  if (maxBytes <= 0)
    return ''
  if (utf8ByteLength(block) <= maxBytes)
    return block

  const lines = block.split('\n')
  const kept: string[] = []
  let used = 0
  for (const line of lines) {
    const sep = kept.length > 0 ? 1 : 0
    const len = utf8ByteLength(line)
    if (used + sep + len <= maxBytes) {
      kept.push(line)
      used += sep + len
    }
    else {
      break
    }
  }
  if (kept.length > 0)
    return kept.join('\n')

  // Single-line fallback on safe Unicode code-point boundaries.
  let out = ''
  let bytes = 0
  for (const ch of block) {
    const chBytes = utf8ByteLength(ch)
    if (bytes + chBytes > maxBytes)
      break
    out += ch
    bytes += chBytes
  }
  return out.trimEnd()
}

/**
 * Returns the cached, compact (< 1200 bytes) TDS Visual Craft Prompt when called with no
 * direction/scenario options. When opt-in direction/scenario/taste options are passed,
 * delegates to `buildTdsDirectedDesignPrompt(options)` while remaining strictly `<= 2.6 KB`.
 */
export function buildTdsDesignArtifactPrompt(options?: TdsDirectedDesignPromptOptions): string {
  if (!hasDirectedOptions(options)) {
    return getCachedBaseTdsDesignPrompt()
  }
  return buildTdsDirectedDesignPrompt(options)
}

/** Alias for `buildTdsDesignArtifactPrompt` preserving default compact `< 1.2 KB` behavior. */
export const buildTdsDesignPrompt = buildTdsDesignArtifactPrompt

/**
 * Layers a chosen visual direction and/or scenario-matched Taste card on top of the compact
 * TDS Visual Artifact Contract, strictly bounded to `<= maxBytes` (default `2600` UTF-8 bytes).
 */
export function buildTdsDirectedDesignPrompt(
  options: TdsDirectedDesignPromptOptions = {},
): string {
  const rawMaxBytes = options.maxBytes ?? TDS_DIRECTED_DESIGN_PROMPT_MAX_BYTES
  const maxBytes = Number.isFinite(rawMaxBytes)
    ? Math.max(0, Math.floor(rawMaxBytes))
    : TDS_DIRECTED_DESIGN_PROMPT_MAX_BYTES

  if (maxBytes === 0)
    return ''

  const base = getCachedBaseTdsDesignPrompt()
  if (utf8ByteLength(base) > maxBytes) {
    return fitBlockWithinBytes(base, maxBytes)
  }

  const sections: string[] = [base]
  let currentBytes = utf8ByteLength(base)

  const resolvedDirection = options.direction
    ?? (options.directionId ? getDesignDirectionById(options.directionId) : undefined)

  const wantsTaste = options.includeTasteRules === true
    || (
      options.includeTasteRules !== false
      && Boolean(
        (typeof options.scenario === 'string' && options.scenario.trim().length > 0)
        || (typeof options.prompt === 'string' && options.prompt.trim().length > 0),
      )
    )

  if (resolvedDirection) {
    const remainingForDirection = maxBytes - currentBytes - 2
    if (remainingForDirection > 24) {
      const directionBlock = fitBlockWithinBytes(
        formatDirectionPromptBlock(resolvedDirection),
        remainingForDirection,
      )
      if (directionBlock) {
        sections.push(directionBlock)
        currentBytes += 2 + utf8ByteLength(directionBlock)
      }
    }
  }

  if (wantsTaste) {
    const remainingForTaste = maxBytes - currentBytes - 2
    if (remainingForTaste > 24) {
      const taste = selectTasteRules({
        prompt: options.prompt,
        scenario: options.scenario,
        maxBytes: remainingForTaste,
      })
      if (taste.prompt) {
        sections.push(taste.prompt)
        currentBytes += 2 + taste.byteLength
      }
    }
  }

  const assembled = sections.join('\n\n')
  return utf8ByteLength(assembled) <= maxBytes ? assembled : fitBlockWithinBytes(assembled, maxBytes)
}

/** Process-cached compact TDS visual artifact prompt string. */
export const tdsDesignArtifactPrompt: string = buildTdsDesignArtifactPrompt()

const INTENT_SAMPLE_MAX_CHARS = 4000
const INTENT_EDGE_SLICE_CHARS = 2000

const STRONG_EN_DESIGN_ARTIFACT_RE = new RegExp(
  [
    '\\b(?:ui|ux|web|app|page|screen|mobile|desktop)\\s*(?:mockup|mock-?up|wireframe|prototype|design\\s+draft|visual\\s+preview|ui\\s+preview)\\b',
    '\\b(?:mockup|mock-?up|wireframe|design\\s+draft|landing\\s+page|pricing\\s+page|portfolio\\s+page|hero\\s+section|tds\\s+visual\\s+lint)\\b',
    '\\b(?:standalone|interactive|responsive|single-file)\\s+(?:html|svg)\\b',
    '\\b(?:html|svg)\\s+(?:mockup|mock-?up|prototype|preview|page|webpage|dashboard|card|banner|poster|diagram|flowchart|chart|icon|logo|illustration|template|artifact|draft|layout|ui)\\b',
    '\\b(?:dashboard|login|signup|sign-up|settings|profile|checkout|onboarding)\\s+(?:ui|page|screen|mockup|mock-?up|prototype|wireframe|preview|layout)\\b',
  ].join('|'),
  'i',
)

const STRONG_ZH_DESIGN_ARTIFACT_RE =
  /(?:高保真原型|界面原型|交互原型|产品原型|网页原型|原型图|设计稿|视觉稿|线框图|页面草图|落地页|着陆页|引导页|登录页|注册页|定价页|官网首页|个人主页|数据看板|页面预览|网页预览|前端原型|单页原型|UI\s*设计|界面设计|网页设计|TDS\s*视觉检查)/i

const EN_CREATE_VERB_RE =
  /\b(?:build|create|make|design|draw|draft|generate|render|craft|sketch|redesign|compose|prototype|code|write)\b/gi

const EN_VISUAL_TARGET_RE =
  /\b(?:html|svg|webpage|web\s+page|ui|user\s+interface|dashboard|prototype|mockup|mock-?up|wireframe|infographic|diagram|flowchart|illustration|poster|banner|logo|icon|landing\s+page|card\s+layout|pricing\s+card|settings\s+screen|mobile\s+screen|app\s+screen)\b/i

const EN_NON_VISUAL_INTERVENING_RE =
  /\b(?:parse|parsing|parser|scrape|scraping|scraper|strip|stripping|escape|escaping|sanitize|sanitizing|extract|extracting|decode|encode|tokenize|serialize|regex|regexp|test|tests|spec|unit|vitest|jest|playwright|api|endpoint|query|sql|schema|migration|script|cli|python|bash|shell)\b/i

const ZH_CREATE_VERB_RE =
  /(?:做|画|写|生成|设计|创建|构建|制作|搭建|重绘|改版|输出|渲染|预览)/g

const ZH_VISUAL_TARGET_RE =
  /(?:HTML|SVG|网页|页面|前端页面|界面|看板|仪表盘|原型|草图|流程图|架构图|时序图|信息图|海报|Banner|卡片|弹窗|侧边栏|导航栏|图标|UI)/i

const ZH_NON_VISUAL_INTERVENING_RE =
  /(?:解析|抓取|爬取|转义|清洗|提取|正则|单元测试|测试用例|接口|数据库|脚本|后端|函数|算法)/

function sliceIntentSample(text: string): string {
  const trimmed = text.trim()
  if (trimmed.length <= INTENT_SAMPLE_MAX_CHARS)
    return trimmed
  return `${trimmed.slice(0, INTENT_EDGE_SLICE_CHARS)}\n${trimmed.slice(-INTENT_EDGE_SLICE_CHARS)}`
}

function hasVerbTargetPair(
  text: string,
  verbRe: RegExp,
  targetRe: RegExp,
  excludedBetweenRe: RegExp,
  clauseBoundaryRe: RegExp,
  maxWindowChars: number,
): boolean {
  verbRe.lastIndex = 0
  let verbMatch = verbRe.exec(text)
  while (verbMatch !== null) {
    const start = verbMatch.index + verbMatch[0].length
    const rawWindow = text.slice(start, start + maxWindowChars)
    const boundary = clauseBoundaryRe.exec(rawWindow)
    const clause = boundary ? rawWindow.slice(0, boundary.index) : rawWindow
    const targetMatch = targetRe.exec(clause)
    if (targetMatch) {
      const between = clause.slice(0, targetMatch.index)
      if (!excludedBetweenRe.test(between))
        return true
    }
    verbMatch = verbRe.exec(text)
  }
  return false
}

/**
 * Lightweight English + Chinese intent detector for standalone HTML/SVG UI/design artifact asks.
 *
 * Returns `false` for normal chat, git, math, and general coding turns so non-design turns pay
 * zero extra system-prompt tokens.
 */
export function shouldInjectTdsDesignPrompt(userText: string): boolean {
  if (typeof userText !== 'string')
    return false
  const sample = sliceIntentSample(userText)
  if (!sample)
    return false

  if (STRONG_EN_DESIGN_ARTIFACT_RE.test(sample) || STRONG_ZH_DESIGN_ARTIFACT_RE.test(sample))
    return true

  if (
    hasVerbTargetPair(
      sample,
      EN_CREATE_VERB_RE,
      EN_VISUAL_TARGET_RE,
      EN_NON_VISUAL_INTERVENING_RE,
      /[.?!;\n]/,
      56,
    )
  ) {
    return true
  }

  if (
    hasVerbTargetPair(
      sample,
      ZH_CREATE_VERB_RE,
      ZH_VISUAL_TARGET_RE,
      ZH_NON_VISUAL_INTERVENING_RE,
      /[。！？；\n]/,
      28,
    )
  ) {
    return true
  }

  return false
}

function offsetToLine(source: string, offset: number): number {
  let line = 1
  const end = Math.min(offset, source.length)
  for (let i = 0; i < end; i += 1) {
    if (source.charCodeAt(i) === 10)
      line += 1
  }
  return line
}

const CSS_GRADIENT_RE = /(?:linear|radial|conic)-gradient\s*\(([^;{}]{6,320})\)/gi
const PURPLE_INDIGO_STOP_RE = /(?:#(?:6366f1|4f46e5|667eea|764ba2|7c3aed|8b5cf6|9333ea|a855f7|c084fc|6d28d9|5b21b6)\b|\b(?:indigo|violet|purple|rebeccapurple|blueviolet|mediumpurple)\b)/i
const PINK_CYAN_SLOP_STOP_RE = /(?:#(?:ec4899|db2777|d946ef|e879f9|f472b6|f43f5e|ff00ff|a855f7|8b5cf6|22d3ee|06b6d4)\b|\b(?:pink|hotpink|deeppink|fuchsia|magenta|violet|purple|cyan)\b)/i
const TAILWIND_PURPLE_SLOP_RE = /\bfrom-(?:indigo|violet|purple)-\d{2,3}\b[^"'`\n]{0,80}\bto-(?:pink|fuchsia|purple|violet|cyan|rose)-\d{2,3}\b/i

const GRADIENT_CLIP_TEXT_RE = /(?:-webkit-)?background-clip\s*:\s*text\b|\bbg-clip-text\b/i
const PURE_BLACK_CANVAS_RE = /background(?:-color)?\s*:\s*(?:#000(?:000)?(?![0-9a-f])|rgb\(\s*0\s*,\s*0\s*,\s*0\s*\)|black\b)|\bbg-(?:black|\[#000(?:000)?\])\b/i
const VIEWPORT_UNIT_RE = /\b(?:100(?:d|s|l)?v[hw]|h-screen|w-screen)\b/i
const REMOTE_ASSET_RE = /(?:<(?:script|img|iframe|audio|video|source)\b[^>]*\bsrc\s*=\s*["']https?:\/\/[^"'\s>]+["']|<link\b[^>]*\bhref\s*=\s*["']https?:\/\/[^"'\s>]+["']|@import\s+(?:url\s*\(\s*)?["']?https?:\/\/[^"')\s;]+|url\s*\(\s*["']?https?:\/\/[^"')\s]+["']?\s*\))/i
const THICK_BORDER_RE = /\bborder(?:-(?:top|right|bottom|left))?(?:-width)?\s*:\s*(?:[3-9]|\d{2,})(?:\.\d+)?px\b|\bborder-(?:4|8)\b/i
const HEAVY_GLOW_SHADOW_RE = /box-shadow\s*:[^;{}]*?(?:2[4-9]|[3-9]\d|\d{3,})px\b/i
const PLACEHOLDER_SLOP_RE = /\b(?:lorem\s+ipsum|dolor\s+sit\s+amet|consectetur\s+adipiscing|acme\s+corp|placeholder\s+text)\b/i
const UI_CHROME_EMOJI_RE = />[^<\n]{0,40}[\u{1F680}\u{2728}\u{1F525}\u{1F4A1}\u{26A1}\u{1F4CA}\u{1F389}\u{1F48E}\u{1F916}]/u
const SEMANTIC_TOKEN_REF_RE = /--(?:shell|tx)-[a-z0-9-]+/i
const STYLE_COLOR_SIGNAL_RE = /(?:color|background(?:-color)?|border(?:-color)?|fill|stroke)\s*[:=]\s*["']?(?:#[0-9a-f]{3,8}|rgba?\(|hsla?\()/gi
const CSS_VAR_DEF_RE = /--[a-z0-9-]+\s*:\s*#[0-9a-f]{3,8}\b/gi
const VAR_FALLBACK_HEX_RE = /var\(\s*--(?:shell|tx|tds)-[a-z0-9-]+\s*,\s*#[0-9a-f]{3,8}\s*\)/gi
const RAW_HEX_RE = /#[0-9a-f]{3,8}\b/gi

/**
 * Static, zero-dependency AI-slop and TDS hygiene auditor for standalone HTML/CSS/SVG code.
 *
 * Flags common visual anti-patterns (generic purple-to-pink gradients, `background-clip: text`,
 * `#000000` canvas, `100vh` frames, remote URLs, thick borders / heavy glow shadows, missing
 * `--shell-*` / `--tx-*` semantic tokens, excessive inline hex clutter, placeholder copy,
 * and UI-chrome emojis).
 */
export function auditDesignAntiPatterns(
  code: string,
  options: AuditDesignAntiPatternsOptions = {},
): TdsAntiPatternAuditReport {
  if (typeof code !== 'string' || !code.trim()) {
    return {
      passed: true,
      score: 100,
      findings: [],
      counts: { total: 0, errors: 0, warnings: 0, infos: 0 },
    }
  }

  const maxInlineHex = Number.isFinite(options.maxInlineHexColors)
    ? Math.max(0, Math.floor(options.maxInlineHexColors!))
    : 6
  const fixedFrame = options.fixedFrame !== false
  const findings: TdsAntiPatternFinding[] = []

  // 1. Generic purple/indigo-to-pink/cyan AI-slop gradients
  let purpleGradientMatch: { index: number, snippet: string } | null = null
  CSS_GRADIENT_RE.lastIndex = 0
  let gradExec = CSS_GRADIENT_RE.exec(code)
  while (gradExec !== null) {
    const args = gradExec[1] ?? ''
    if (PURPLE_INDIGO_STOP_RE.test(args) && PINK_CYAN_SLOP_STOP_RE.test(args)) {
      const distinctStops = args.match(/#[0-9a-f]{3,8}\b|\b(?:indigo|violet|purple|pink|hotpink|deeppink|fuchsia|magenta|cyan|rebeccapurple)\b/gi) ?? []
      if (distinctStops.length >= 2) {
        purpleGradientMatch = { index: gradExec.index, snippet: gradExec[0].slice(0, 96) }
        break
      }
    }
    gradExec = CSS_GRADIENT_RE.exec(code)
  }
  if (!purpleGradientMatch) {
    const twMatch = TAILWIND_PURPLE_SLOP_RE.exec(code)
    if (twMatch) {
      purpleGradientMatch = { index: twMatch.index, snippet: twMatch[0].slice(0, 96) }
    }
  }
  if (purpleGradientMatch) {
    findings.push({
      ruleId: 'purple-slop-gradient',
      severity: 'warning',
      message: 'Detected generic purple/indigo AI-slop gradient.',
      fixHint: 'Replace decorative purple-to-pink/cyan gradients with calibrated --shell-bg / --shell-surface neutrals and one --shell-primary accent.',
      line: offsetToLine(code, purpleGradientMatch.index),
      snippet: purpleGradientMatch.snippet,
    })
  }

  // 2. Gradient clip text
  const clipMatch = GRADIENT_CLIP_TEXT_RE.exec(code)
  if (clipMatch) {
    findings.push({
      ruleId: 'gradient-clip-text',
      severity: 'warning',
      message: 'Detected `background-clip: text` decorative gradient typography.',
      fixHint: 'Use crisp solid `--shell-text-primary` ink with intentional scale and weight hierarchy.',
      line: offsetToLine(code, clipMatch.index),
      snippet: clipMatch[0],
    })
  }

  // 3. Pure black canvas (#000 / #000000)
  const blackMatch = PURE_BLACK_CANVAS_RE.exec(code)
  if (blackMatch) {
    findings.push({
      ruleId: 'pure-black-canvas',
      severity: 'warning',
      message: 'Pure black (`#000000`) background violates the TDS dark neutral canvas.',
      fixHint: 'Use `var(--shell-bg, #141414)` for dark neutral canvas surfaces.',
      line: offsetToLine(code, blackMatch.index),
      snippet: blackMatch[0],
    })
  }

  // 4. Viewport units in fixed canvas frames
  if (fixedFrame) {
    const viewportMatch = VIEWPORT_UNIT_RE.exec(code)
    if (viewportMatch) {
      findings.push({
        ruleId: 'viewport-unit-canvas',
        severity: 'error',
        message: `Viewport unit \`${viewportMatch[0]}\` breaks sizing inside fixed canvas frames.`,
        fixHint: 'Size containers with `100%`, flex, or grid instead of `100vh`/`100vw`/`h-screen`.',
        line: offsetToLine(code, viewportMatch.index),
        snippet: viewportMatch[0],
      })
    }
  }

  // 5. External remote asset URLs (offline-safe check)
  const remoteMatch = REMOTE_ASSET_RE.exec(code)
  if (remoteMatch && !/w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml)/i.test(remoteMatch[0])) {
    findings.push({
      ruleId: 'remote-asset-url',
      severity: 'error',
      message: 'Detected external `http(s)://` asset reference in standalone visual code.',
      fixHint: 'Keep visual artifacts offline-safe with inline `<svg>` and system font stacks only.',
      line: offsetToLine(code, remoteMatch.index),
      snippet: remoteMatch[0].slice(0, 96),
    })
  }

  // 6. Thick borders (>= 3px) or heavy blur/glow shadows (>= 24px)
  const thickBorderMatch = THICK_BORDER_RE.exec(code)
  const heavyGlowMatch = HEAVY_GLOW_SHADOW_RE.exec(code)
  const borderOrGlow = thickBorderMatch ?? heavyGlowMatch
  if (borderOrGlow) {
    findings.push({
      ruleId: 'heavy-glow-or-thick-border',
      severity: 'warning',
      message: thickBorderMatch
        ? 'Detected thick border (`>= 3px`) instead of hairline structure.'
        : 'Detected heavy blur/glow box-shadow (`>= 24px`).',
      fixHint: 'Use crisp 1px `--shell-border` hairlines and subtle TDS elevation tokens.',
      line: offsetToLine(code, borderOrGlow.index),
      snippet: borderOrGlow[0].slice(0, 96),
    })
  }

  // 7. Missing semantic tokens (--shell-* / --tx-*) in styled code
  const colorSignals = code.match(STYLE_COLOR_SIGNAL_RE) ?? []
  if (colorSignals.length >= 2 && !SEMANTIC_TOKEN_REF_RE.test(code)) {
    findings.push({
      ruleId: 'missing-semantic-tokens',
      severity: 'warning',
      message: 'Styled visual code uses raw colors without any `--shell-*` or `--tx-*` semantic tokens.',
      fixHint: 'Bind canvas, surface, border, ink, and accent roles to `--shell-bg`, `--shell-surface`, `--shell-border`, `--shell-text-primary`, `--shell-text-secondary`, and `--shell-primary` with fallbacks.',
      line: 1,
    })
  }

  // 8. Excessive inline raw hex clutter (ignoring CSS var definitions and `var(--shell-*, #hex)` fallbacks)
  const scrubbedForHex = code
    .replace(VAR_FALLBACK_HEX_RE, 'var(--token)')
    .replace(CSS_VAR_DEF_RE, '--token: tokenized')
  const rawHexMatches = scrubbedForHex.match(RAW_HEX_RE) ?? []
  const uniqueRawHexes = [...new Set(rawHexMatches.map(hex => hex.toLowerCase()))]
  if (uniqueRawHexes.length > maxInlineHex) {
    const firstHexIdx = code.search(new RegExp(uniqueRawHexes[0]!, 'i'))
    findings.push({
      ruleId: 'excessive-inline-hex',
      severity: 'warning',
      message: `Found ${uniqueRawHexes.length} un-tokenized inline hex colors (limit: ${maxInlineHex}).`,
      fixHint: 'Consolidate repeated raw hex colors into `--shell-*` CSS custom properties with calibrated fallbacks.',
      line: firstHexIdx >= 0 ? offsetToLine(code, firstHexIdx) : 1,
      snippet: uniqueRawHexes.slice(0, 6).join(', '),
    })
  }

  // 9. Placeholder copy slop
  const placeholderMatch = PLACEHOLDER_SLOP_RE.exec(code)
  if (placeholderMatch) {
    findings.push({
      ruleId: 'placeholder-slop',
      severity: 'info',
      message: `Detected placeholder copy (\`${placeholderMatch[0]}\`).`,
      fixHint: 'Replace boilerplate filler with authentic, domain-specific copy and realistic labels.',
      line: offsetToLine(code, placeholderMatch.index),
      snippet: placeholderMatch[0],
    })
  }

  // 10. UI-chrome emojis in markup
  const emojiMatch = UI_CHROME_EMOJI_RE.exec(code)
  if (emojiMatch) {
    findings.push({
      ruleId: 'emoji-ui-icon',
      severity: 'info',
      message: 'Detected decorative UI emoji in markup.',
      fixHint: 'Replace UI-chrome emojis with crisp inline `<svg>` icons sized to the text scale.',
      line: offsetToLine(code, emojiMatch.index),
      snippet: emojiMatch[0].trim().slice(0, 48),
    })
  }

  let errors = 0
  let warnings = 0
  let infos = 0
  for (const finding of findings) {
    if (finding.severity === 'error')
      errors += 1
    else if (finding.severity === 'warning')
      warnings += 1
    else infos += 1
  }

  const score = Math.max(0, 100 - errors * 25 - warnings * 12 - infos * 5)
  return {
    passed: errors === 0 && warnings === 0,
    score,
    findings,
    counts: {
      total: findings.length,
      errors,
      warnings,
      infos,
    },
  }
}
