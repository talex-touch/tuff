/**
 * Scenario-Matched Curated Taste Library & Anti-Slop Guardrails for TDS.
 *
 * Pure TypeScript with zero Vue, DOM, or Node-only dependencies so it runs safely in
 * Electron main, renderer, SSR, and Vitest.
 *
 * Keeps every injected Taste card ultra-concise and strictly bounded by UTF-8 byte budget.
 */

export type TdsTasteScenario =
  | 'landing'
  | 'dashboard'
  | 'mobile-app'
  | 'editorial'
  | 'creative-portfolio'
  | 'ecommerce'
  | 'settings-tool'

export const TDS_TASTE_SCENARIOS: readonly TdsTasteScenario[] = Object.freeze([
  'landing',
  'dashboard',
  'mobile-app',
  'editorial',
  'creative-portfolio',
  'ecommerce',
  'settings-tool',
])

/** Default hard UTF-8 byte budget for a compact Taste rules prompt block. */
export const TDS_TASTE_DEFAULT_MAX_BYTES = 900

export interface TdsTasteRuleCard {
  readonly scenario: TdsTasteScenario
  readonly title: string
  readonly summary: string
  readonly rules: readonly string[]
  readonly antiPatterns: readonly string[]
}

export interface SelectTasteRulesOptions {
  /** User prompt in English or Chinese used for automatic scenario matching. */
  prompt?: string
  /** Explicit scenario (takes precedence over `prompt` detection). */
  scenario?: TdsTasteScenario | string
  /** Strict UTF-8 byte cap for the rendered prompt block (default: 900). */
  maxBytes?: number
  /** Whether to include universal anti-slop guardrails (default: true). */
  includeUniversal?: boolean
}

export interface TdsTasteSelectionResult {
  readonly scenario: TdsTasteScenario | null
  readonly matchedBy: 'explicit' | 'prompt' | 'universal-only'
  readonly card: TdsTasteRuleCard | null
  readonly universalRules: readonly string[]
  readonly prompt: string
  readonly byteLength: number
  readonly truncated: boolean
}

/** Universal TDS anti-slop guardrails injected across all UI scenarios. */
export const TDS_UNIVERSAL_TASTE_GUARDRAILS: readonly string[] = Object.freeze([
  'No purple/indigo-to-pink default AI gradients or background-clip: text; anchor palette to --shell-* tokens.',
  'Clear 3-tier hierarchy (focal title, 13-14px body, muted caption; no 700 bold prose; tabular-nums on figures).',
  'Use 4px/8px spacing rhythm (--shell-space-1 to --shell-space-6) and whitespace grouping; never nest Card-in-Card.',
  'WCAG AA >= 4.5:1 text & >= 3.0:1 UI contrast in opaque + 0.85 Refraction glass; never status by color alone.',
  'Max 1 primary CTA per viewport; real domain copy only (no placeholder metrics or emoji UI icons).',
])

export const TDS_TASTE_RULE_CARDS: Readonly<Record<TdsTasteScenario, TdsTasteRuleCard>> = Object.freeze({
  'landing': Object.freeze({
    scenario: 'landing',
    title: 'Landing / Marketing',
    summary: 'Single hero focal point, real product proof, alternating open bands.',
    rules: Object.freeze([
      'Above the fold: 1 headline, 1 value line, 1 primary CTA, 1 concrete product visual.',
      'Alternate open whitespace bands with 1px --shell-border rules instead of repetitive card grids.',
      'Back claims with concrete workflows or verified specs; keep copy crisp and scannable.',
    ]),
    antiPatterns: Object.freeze([
      'purple aurora hero blurs',
      'multi-button hero CTA clutter',
      'fake customer logos or inflated counters',
    ]),
  }),
  'dashboard': Object.freeze({
    scenario: 'dashboard',
    title: 'SaaS Dashboard',
    summary: 'Calm chrome, tabular telemetry density, explicit semantic states.',
    rules: Object.freeze([
      'Lead with a compact KPI strip (tabular-nums, units, labeled deltas) above 1 primary chart/table.',
      'Keep navigation chrome restrained (<=260px rail, 1px --shell-border) so data carries visual weight.',
      'Pair every status badge/dot with text or icon; limit chart series to 2-4 harmonious hues.',
    ]),
    antiPatterns: Object.freeze([
      'rainbow chart palettes',
      'nested Card-in-Card KPI widgets',
      'synthetic placeholder metrics',
    ]),
  }),
  'mobile-app': Object.freeze({
    scenario: 'mobile-app',
    title: 'Mobile App',
    summary: 'Thumb-zone ergonomics, single-task flow, safe-area discipline.',
    rules: Object.freeze([
      'Respect safe-area insets (--tds-safe-top/--tds-safe-bottom), >=44px tap targets, thumb-zone primary CTA.',
      'One focused task per screen in single-column flow; fold secondary filters into sheets or tabs.',
      'Keep primary body text >=13px with generous row padding; no hover-only affordances.',
    ]),
    antiPatterns: Object.freeze([
      'dense multi-column desktop tables on narrow screens',
      'tiny <12px body text',
      'stacked floating action buttons',
    ]),
  }),
  'editorial': Object.freeze({
    scenario: 'editorial',
    title: 'Editorial / Docs',
    summary: 'Comfortable reading measure, clear typographic cadence, calm margins.',
    rules: Object.freeze([
      'Constrain prose to 60-72ch with ~1.6 line-height, text-wrap: balance headings, and clear TOC anchors.',
      'Structure sections with typography, whitespace, and hairline dividers rather than boxed cards.',
      'Use --shell-font-mono for code, metadata, and references; keep dark canvas #141414 (never #000000).',
    ]),
    antiPatterns: Object.freeze([
      'heavy cards wrapping long articles',
      'frosted glass behind body paragraphs',
      'letter-spacing on body prose',
    ]),
  }),
  'creative-portfolio': Object.freeze({
    scenario: 'creative-portfolio',
    title: 'Creative / Portfolio',
    summary: 'Signature focal work, intentional grid rhythm, disciplined restraint.',
    rules: Object.freeze([
      'Let 1 signature project or typographic statement anchor the viewport with generous negative space.',
      'Use an intentional asymmetric split or numbered index grid with concise role/year metadata.',
      'Keep interactive affordances crisp and accessible without hijacking scroll or cursor physics.',
    ]),
    antiPatterns: Object.freeze([
      'floating 3D neon blobs',
      'generic skill-percentage progress bars',
      'gradient text headlines',
    ]),
  }),
  'ecommerce': Object.freeze({
    scenario: 'ecommerce',
    title: 'E-Commerce',
    summary: 'Immediate purchase clarity, calm neutral framing, honest merchandising.',
    rules: Object.freeze([
      'Keep title, price (tabular-nums), availability, variant picker, and 1 Buy/Cart CTA visible cleanly.',
      'Frame product imagery on clean neutral surfaces; separate specs, reviews, and shipping cleanly.',
      'Maintain >=4.5:1 contrast on prices, discounts, and stock labels across light/dark modes.',
    ]),
    antiPatterns: Object.freeze([
      'fake urgency countdowns',
      'stacked promotional sticker clutter',
      'low-contrast strikethrough pricing',
    ]),
  }),
  'settings-tool': Object.freeze({
    scenario: 'settings-tool',
    title: 'Settings / Utility Tool',
    summary: 'Task-grouped controls, native semantics, unmistakable focus and feedback.',
    rules: Object.freeze([
      'Group controls by intent with short headings, aligned labels, and single-line inline constraints.',
      'Use native semantic controls with --shell-focus-ring and clear unsaved/saved state feedback.',
      'Isolate destructive actions at the bottom with --shell-danger and explicit confirmation copy.',
    ]),
    antiPatterns: Object.freeze([
      'explanatory paragraphs beneath every input',
      'div/span fake toggles without focus states',
      'burying primary preferences inside deep nested tabs',
    ]),
  }),
})

const SCENARIO_ALIASES: Readonly<Record<string, TdsTasteScenario>> = Object.freeze({
  'landing': 'landing',
  'marketing': 'landing',
  'homepage': 'landing',
  'pricing': 'landing',
  'dashboard': 'dashboard',
  'saas': 'dashboard',
  'analytics': 'dashboard',
  'admin': 'dashboard',
  'mobile': 'mobile-app',
  'mobile-app': 'mobile-app',
  'app': 'mobile-app',
  'ios': 'mobile-app',
  'android': 'mobile-app',
  'editorial': 'editorial',
  'docs': 'editorial',
  'documentation': 'editorial',
  'blog': 'editorial',
  'article': 'editorial',
  'creative': 'creative-portfolio',
  'portfolio': 'creative-portfolio',
  'creative-portfolio': 'creative-portfolio',
  'showcase': 'creative-portfolio',
  'ecommerce': 'ecommerce',
  'e-commerce': 'ecommerce',
  'store': 'ecommerce',
  'shop': 'ecommerce',
  'checkout': 'ecommerce',
  'settings': 'settings-tool',
  'settings-tool': 'settings-tool',
  'preferences': 'settings-tool',
  'tool': 'settings-tool',
  'utility': 'settings-tool',
})

interface ScenarioMatcher {
  readonly scenario: TdsTasteScenario
  readonly strongEn: RegExp
  readonly softEn: RegExp
  readonly strongZh: RegExp
  readonly softZh: RegExp
}

const SCENARIO_MATCHERS: readonly ScenarioMatcher[] = [
  {
    scenario: 'dashboard',
    strongEn: /\b(?:dashboard|analytics|telemetry|observability|kpi|admin\s+panel|monitoring|metrics\s+console|saas\s+console|data\s+table)\b/i,
    softEn: /\b(?:metrics|charts?|reporting|usage|billing\s+overview|ops|workspace\s+overview)\b/i,
    strongZh: /(?:数据看板|仪表盘|监控面板|管理后台|分析看板|统计看板|控制台|指标看板)/i,
    softZh: /(?:看板|图表|报表|监控|数据概览|运营后台|统计页)/i,
  },
  {
    scenario: 'ecommerce',
    strongEn: /\b(?:e-?commerce|product\s+page|product\s+detail|shopping\s+cart|checkout|storefront|online\s+store|catalog\s+page|add\s+to\s+cart)\b/i,
    softEn: /\b(?:shop|store|merch|sku|order\s+summary|cart|marketplace|wishlist)\b/i,
    strongZh: /(?:电商|商品详情|购物车|结算页|收银台|商城|下单页|店铺首页)/i,
    softZh: /(?:商品页|商品卡片|买单|订单确认|零售|选品)/i,
  },
  {
    scenario: 'mobile-app',
    strongEn: /\b(?:mobile\s+(?:app|ui|screen|mockup|prototype|view)|ios\s+app|android\s+app|phone\s+screen|bottom\s+tab\s+bar|onboarding\s+screen)\b/i,
    softEn: /\b(?:mobile|ios|android|smartphone|handheld|podcast\s+player|wallet\s+app|fitness\s+app)\b/i,
    strongZh: /(?:移动端|手机端|手机\s*app|小程序|ios\s*界面|android\s*界面|底部导航|手机原型)/i,
    softZh: /(?:手机页面|移动应用|手势|触屏|App\s*首页|App\s*界面)/i,
  },
  {
    scenario: 'editorial',
    strongEn: /\b(?:documentation|docs\s+page|api\s+docs|editorial|blog\s+post|article\s+page|knowledge\s+base|changelog|reading\s+view|newsletter|wiki)\b/i,
    softEn: /\b(?:docs|blog|article|essay|guide|handbook|manual|journal|magazine|prose)\b/i,
    strongZh: /(?:技术文档|文档站|文档页|博客文章|阅读页|专栏页|知识库|更新日志|使用手册)/i,
    softZh: /(?:文档|博客|文章|阅读|指南|笔记|排版|杂志)/i,
  },
  {
    scenario: 'creative-portfolio',
    strongEn: /\b(?:portfolio|creative\s+studio|agency\s+site|case\s+study|personal\s+site|designer\s+home|exhibition|poster\s+page)\b/i,
    softEn: /\b(?:showcase|gallery|studio|creative|artist|photographer|brand\s+book)\b/i,
    strongZh: /(?:作品集|个人主页|工作室官网|案例展示|创意展示|设计作品|展览页)/i,
    softZh: /(?:画廊|创意|工作室|海报|摄影|艺术家)/i,
  },
  {
    scenario: 'settings-tool',
    strongEn: /\b(?:settings\s+(?:page|screen|panel|ui)|preferences|account\s+settings|configuration\s+panel|profile\s+settings|shortcuts?\s+panel|form\s+builder|utility\s+tool|workbench)\b/i,
    softEn: /\b(?:settings|config|configure|preferences|profile|permissions|billing\s+settings|keybindings|inspector)\b/i,
    strongZh: /(?:设置页|偏好设置|账号设置|配置面板|快捷键设置|系统设置|表单配置|工具面板)/i,
    softZh: /(?:设置|配置|选项|权限管理|工作台|表单|工具栏)/i,
  },
  {
    scenario: 'landing',
    strongEn: /\b(?:landing\s+page|hero\s+section|pricing\s+page|marketing\s+page|product\s+launch|waitlist|homepage|home\s+page|sign-?up\s+page)\b/i,
    softEn: /\b(?:landing|marketing|launch|pricing|cta|features\s+section|campaign|promo|saas\s+website)\b/i,
    strongZh: /(?:落地页|着陆页|官网首页|产品官网|定价页|发布会页|推广页|营销页|引导页)/i,
    softZh: /(?:官网|首屏|宣传页|套餐价格|拉新|注册页)/i,
  },
]

const textEncoder = new TextEncoder()

/** Computes exact UTF-8 byte length without Node-only `Buffer` dependency. */
export function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).length
}

/**
 * Truncates `text` to stay strictly within `maxBytes` UTF-8 bytes without splitting
 * multi-byte code points or surrogate pairs.
 */
function truncateUtf8Safe(text: string, maxBytes: number): string {
  if (maxBytes <= 0)
    return ''
  if (utf8ByteLength(text) <= maxBytes)
    return text

  const ellipsis = '...'
  const ellipsisBytes = maxBytes >= 6 ? 3 : 0
  const limit = maxBytes - ellipsisBytes

  let out = ''
  let bytes = 0
  for (const ch of text) {
    const chBytes = utf8ByteLength(ch)
    if (bytes + chBytes > limit)
      break
    out += ch
    bytes += chBytes
  }
  const trimmed = out.trimEnd()
  return ellipsisBytes > 0 && trimmed.length > 0 ? `${trimmed}${ellipsis}` : trimmed
}

/** Normalizes an explicit scenario name or alias to a canonical `TdsTasteScenario`. */
export function normalizeTasteScenario(value: string | undefined): TdsTasteScenario | null {
  if (typeof value !== 'string')
    return null
  const key = value.trim().toLowerCase()
  if (!key)
    return null
  return Object.prototype.hasOwnProperty.call(SCENARIO_ALIASES, key)
    ? SCENARIO_ALIASES[key]!
    : null
}

/**
 * Matches a UI scenario automatically from an English or Chinese user prompt.
 * Returns `null` when no scenario signal is detected.
 */
export function detectTasteScenario(prompt: string): TdsTasteScenario | null {
  if (typeof prompt !== 'string')
    return null
  const trimmed = prompt.trim()
  if (!trimmed)
    return null

  let bestScenario: TdsTasteScenario | null = null
  let bestScore = 0

  for (const matcher of SCENARIO_MATCHERS) {
    let score = 0
    if (matcher.strongEn.test(trimmed))
      score += 5
    if (matcher.strongZh.test(trimmed))
      score += 5
    if (matcher.softEn.test(trimmed))
      score += 2
    if (matcher.softZh.test(trimmed))
      score += 2

    if (score > bestScore) {
      bestScore = score
      bestScenario = matcher.scenario
    }
  }

  return bestScore > 0 ? bestScenario : null
}

/**
 * Selects scenario-matched curated Taste rules + universal anti-slop guardrails and formats
 * a compact prompt block guaranteed to stay strictly within `maxBytes` UTF-8 bytes.
 */
export function selectTasteRules(options: SelectTasteRulesOptions = {}): TdsTasteSelectionResult {
  const includeUniversal = options.includeUniversal !== false
  const rawMaxBytes = options.maxBytes ?? TDS_TASTE_DEFAULT_MAX_BYTES
  const maxBytes = Number.isFinite(rawMaxBytes) ? Math.max(0, Math.floor(rawMaxBytes)) : TDS_TASTE_DEFAULT_MAX_BYTES

  const explicitScenario = normalizeTasteScenario(options.scenario)
  const detectedScenario = explicitScenario ?? (options.prompt ? detectTasteScenario(options.prompt) : null)
  const matchedBy: TdsTasteSelectionResult['matchedBy'] = explicitScenario
    ? 'explicit'
    : detectedScenario
      ? 'prompt'
      : 'universal-only'

  const card = detectedScenario ? TDS_TASTE_RULE_CARDS[detectedScenario] : null
  const universalRules = includeUniversal ? TDS_UNIVERSAL_TASTE_GUARDRAILS : []

  if (maxBytes === 0 || (!card && universalRules.length === 0)) {
    return {
      scenario: detectedScenario,
      matchedBy,
      card,
      universalRules,
      prompt: '',
      byteLength: 0,
      truncated: maxBytes === 0 && Boolean(card || universalRules.length > 0),
    }
  }

  // Ordered candidate lines by highest signal-to-byte priority so tight budgets drop
  // lower-priority extras before ever truncating mid-line.
  const candidateLines: string[] = []
  if (card) {
    candidateLines.push(`[TDS Taste Guide: ${card.title}]`)
    for (const rule of card.rules) {
      candidateLines.push(`- ${rule}`)
    }
    candidateLines.push(`- Avoid: ${card.antiPatterns.join('; ')}.`)
  }
  else {
    candidateLines.push('[TDS Taste Guardrails]')
  }

  if (includeUniversal) {
    for (const guardrail of universalRules) {
      candidateLines.push(`- ${guardrail}`)
    }
  }

  const keptLines: string[] = []
  let currentBytes = 0
  let truncated = false

  for (const line of candidateLines) {
    const separatorBytes = keptLines.length > 0 ? 1 : 0
    const lineBytes = utf8ByteLength(line)
    if (currentBytes + separatorBytes + lineBytes <= maxBytes) {
      keptLines.push(line)
      currentBytes += separatorBytes + lineBytes
    }
    else {
      truncated = true
      if (keptLines.length === 0) {
        const fitted = truncateUtf8Safe(line, maxBytes)
        if (fitted) {
          keptLines.push(fitted)
          currentBytes = utf8ByteLength(fitted)
        }
        break
      }
    }
  }

  const prompt = keptLines.join('\n')
  return {
    scenario: detectedScenario,
    matchedBy,
    card,
    universalRules,
    prompt,
    byteLength: utf8ByteLength(prompt),
    truncated,
  }
}
