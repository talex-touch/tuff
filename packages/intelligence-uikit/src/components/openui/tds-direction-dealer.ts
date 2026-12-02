/**
 * Deterministic Anti-Monotony Design Direction Dealer for TDS & intelligence-uikit.
 *
 * Pure TypeScript with zero Vue, DOM, or Node-only dependencies so it runs safely in
 * Electron main, renderer, SSR, and Vitest.
 *
 * Anchored to Tuff's 4 built-in TDS Theme Packs (`tds-apple-neutral`, `tds-obsidian-cobalt`,
 * `tds-paper-ink`, `tds-graphite-emerald`), canonical `--shell-*` semantic roles, and
 * `0.85` Refraction WCAG 2.1 AA contrast rules.
 */

export type TdsThemePackId =
  | 'tds-apple-neutral'
  | 'tds-obsidian-cobalt'
  | 'tds-paper-ink'
  | 'tds-graphite-emerald'

export type TdsDesignDirectionId =
  | 'editorial-swiss'
  | 'tactile-craft'
  | 'warm-paper-studio'
  | 'neo-brutalist-utility'
  | 'nordic-minimal'
  | 'obsidian-instrument'
  | 'botanical-organic'
  | 'kinetic-poster'
  | 'high-contrast-mono'
  | 'soft-bento-consumer'
  | 'technical-blueprint'
  | 'atmospheric-glass'

export type TdsLayoutArchetype =
  | 'editorial-grid'
  | 'workbench-deck'
  | 'reading-folio'
  | 'modular-matrix'
  | 'airy-canvas'
  | 'bento-spatial'

export type TdsSurfaceStyle =
  | 'hairline-paper'
  | 'tactile-matte'
  | 'flat-structural'
  | 'refraction-glass'
  | 'organic-tinted'
  | 'blueprint-contrast'

export interface TdsTypographyPairing {
  readonly display: string
  readonly body: string
  readonly mono: string
}

export interface TdsPaletteHint {
  readonly themePack: TdsThemePackId
  readonly canvasRole: string
  readonly surfaceRole: string
  readonly accentRole: string
  readonly contrastNote: string
}

export interface TdsDesignDirection {
  readonly id: TdsDesignDirectionId
  readonly name: string
  readonly tagline: string
  readonly industries: readonly string[]
  readonly keywords: readonly string[]
  readonly layoutArchetype: TdsLayoutArchetype
  readonly surfaceStyle: TdsSurfaceStyle
  readonly typographyPairing: TdsTypographyPairing
  readonly paletteHint: TdsPaletteHint
  readonly motionTone: string
  readonly antiPatterns: readonly string[]
}

export interface DealDesignDirectionsOptions {
  /** User prompt or design brief (supports English and Chinese). */
  prompt?: string
  /** Optional explicit industry/domain tag (e.g. 'fintech', 'ecommerce', 'devtools'). */
  industry?: string
  /** Number of directions to deal (default: 3). */
  count?: number
  /** Previously dealt direction IDs to exclude for anti-repetition across rounds. */
  excludeIds?: readonly string[]
  /** Deterministic seed for reproducible deals across tests and sessions. */
  seed?: string | number
}

export interface FormatDirectionProposalOptions {
  locale?: 'en' | 'zh'
  title?: string
  instruction?: string
}

export interface TdsDirectionProposalOption {
  readonly choice: number
  readonly id: TdsDesignDirectionId
  readonly name: string
  readonly tagline: string
  readonly layoutArchetype: TdsLayoutArchetype
  readonly surfaceStyle: TdsSurfaceStyle
  readonly recommendedThemePack: TdsThemePackId
  readonly typographyPairing: TdsTypographyPairing
  readonly paletteHint: TdsPaletteHint
  readonly motionTone: string
  readonly antiPatterns: readonly string[]
}

export interface TdsDirectionProposalData {
  readonly kind: 'tds-direction-proposal'
  readonly optionCount: number
  readonly options: readonly TdsDirectionProposalOption[]
}

export interface TdsDirectionProposal {
  readonly title: string
  readonly instruction: string
  readonly options: readonly TdsDirectionProposalOption[]
  /** JSON/OpenUI-friendly structured proposal payload. */
  readonly data: TdsDirectionProposalData
  /** Compact markdown summary for presenting 1-of-N direction choices to the user. */
  readonly markdown: string
}

/**
 * 12 curated visual directions cross-paired across 6 layout archetypes and 6 surface styles
 * so no two directions share both `(layoutArchetype, surfaceStyle)`.
 */
export const TDS_DESIGN_DIRECTIONS: readonly TdsDesignDirection[] = Object.freeze([
  Object.freeze({
    id: 'editorial-swiss',
    name: 'Editorial Swiss',
    tagline: 'Strict typographic grid, hairline rules, and high-signal editorial cadence.',
    industries: Object.freeze([
      'publishing',
      'media',
      'enterprise',
      'finance',
      'saas',
      'docs',
      'research',
      'journalism',
    ]),
    keywords: Object.freeze([
      'swiss',
      'grid',
      'magazine',
      'report',
      'pricing',
      'corporate',
      '瑞士',
      '网格',
      '出版',
      '企业',
      '财经',
      '官网',
      '排版',
    ]),
    layoutArchetype: 'editorial-grid',
    surfaceStyle: 'hairline-paper',
    typographyPairing: Object.freeze({
      display: 'system-ui, "Helvetica Neue", "PingFang SC", sans-serif (600, -0.02em tracking)',
      body: 'var(--shell-font-sans), 14px/1.6 neutral sans',
      mono: 'var(--shell-font-mono), tabular-nums for index codes and figures',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-apple-neutral',
      canvasRole: '--shell-bg (#ffffff light / #141414 dark)',
      surfaceRole: '--shell-surface separated by 1px --shell-border rules',
      accentRole: '--shell-primary reserved for index markers and single primary CTA',
      contrastNote: 'WCAG AA >= 4.5:1 opaque and 0.85 Refraction; stark ink over neutral ground',
    }),
    motionTone: 'crisp-measured (150ms --shell-ease-out, zero bounce, 0ms hover color)',
    antiPatterns: Object.freeze([
      'decorative purple-pink gradients',
      'centered marketing fluff',
      'soft glowing blobs',
      'ornamental resting shadows',
    ]),
  }),
  Object.freeze({
    id: 'tactile-craft',
    name: 'Tactile Craft',
    tagline: 'Hardware-inspired physical surfaces, precision bevel hairlines, and calm depth.',
    industries: Object.freeze([
      'audio',
      'hardware',
      'maker',
      'creative-tools',
      'desktop-app',
      'productivity',
      'design-tool',
    ]),
    keywords: Object.freeze([
      'workbench',
      'studio',
      'synth',
      'podcast',
      'music',
      'tool',
      'utility',
      'settings',
      '工作台',
      '硬件',
      '音频',
      '播客',
      '工具',
      '桌面',
      '设置',
      '质感',
    ]),
    layoutArchetype: 'workbench-deck',
    surfaceStyle: 'tactile-matte',
    typographyPairing: Object.freeze({
      display: 'var(--shell-font-sans), compact geometric 600 weight',
      body: 'var(--shell-font-sans), 13px/1.5 precision tool legibility',
      mono: 'var(--shell-font-mono), tabular-nums for readouts, timers, and controls',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-apple-neutral',
      canvasRole: '--shell-bg matte frame with recessed --shell-surface wells',
      surfaceRole: '--shell-surface-2 stepped decks framed by 1px --shell-border-strong hairlines',
      accentRole: '--shell-primary and --shell-warning for active detents with explicit labels',
      contrastNote: 'Verified >= 4.5:1 across stepped surfaces and 0.85 Refraction overlays',
    }),
    motionTone: 'spring-detent (150ms tactile press settle, zero floaty drift)',
    antiPatterns: Object.freeze([
      'nested Card-in-Card stacks',
      'neon glow rings',
      'heavy skeuomorphic bevels',
      'unlabeled icon-only switches',
    ]),
  }),
  Object.freeze({
    id: 'warm-paper-studio',
    name: 'Warm Paper Studio',
    tagline: 'Editorial warmth, parchment-toned surfaces, vermilion emphasis, and unhurried reading rhythm.',
    industries: Object.freeze([
      'editorial',
      'writing',
      'notes',
      'blog',
      'education',
      'culture',
      'hospitality',
      'artisan',
    ]),
    keywords: Object.freeze([
      'paper',
      'journal',
      'book',
      'newsletter',
      'essay',
      'reading',
      'coffee',
      'craft',
      '阅读',
      '博客',
      '笔记',
      '写作',
      '纸张',
      '专栏',
      '教育',
      '人文',
    ]),
    layoutArchetype: 'reading-folio',
    surfaceStyle: 'hairline-paper',
    typographyPairing: Object.freeze({
      display: 'Georgia, "Songti SC", "Noto Serif CJK SC", serif (600, balanced wrap)',
      body: 'var(--shell-font-sans), 14px/1.65 comfortable 60-72ch reading measure',
      mono: 'var(--shell-font-mono), quiet marginalia, timestamps, and citations',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-paper-ink',
      canvasRole: '--shell-bg warm parchment (#faf8f4) / warm ink (#181715)',
      surfaceRole: '--shell-surface pure paper matte with hairline --shell-border',
      accentRole: '--shell-primary vermilion (#b94326 / #eb7b5a) sparingly for focus and 1 CTA',
      contrastNote: 'Verified >= 5.0:1 primary/bg and >= 14.6:1 ink/surface in pure and 0.85 Refraction',
    }),
    motionTone: 'quiet-editorial (200ms subtle fade/settle, reduced-motion first)',
    antiPatterns: Object.freeze([
      'cold #000000 pure-black canvas',
      'generic SaaS indigo-purple gradients',
      'dense KPI ticker walls',
      'heavy blur over long-form prose',
    ]),
  }),
  Object.freeze({
    id: 'neo-brutalist-utility',
    name: 'Neo-Brutalist Utility',
    tagline: 'Unapologetic structural clarity, crisp exposed rules, zero ornament, immediate scannability.',
    industries: Object.freeze([
      'devtools',
      'open-source',
      'cli',
      'hackathon',
      'logistics',
      'catalog',
      'directory',
      'utility',
    ]),
    keywords: Object.freeze([
      'brutalist',
      'developer',
      'terminal',
      'api',
      'index',
      'registry',
      'marketplace',
      '开源',
      '开发者',
      '命令行',
      '目录',
      '工具箱',
      '粗野',
      '实用',
    ]),
    layoutArchetype: 'modular-matrix',
    surfaceStyle: 'flat-structural',
    typographyPairing: Object.freeze({
      display: 'var(--shell-font-sans), assertive 600 display scale (>=22px, tight tracking)',
      body: 'var(--shell-font-sans), 13-14px direct neutral body copy',
      mono: 'var(--shell-font-mono), uppercase 11px metadata stamps and tabular specs',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-paper-ink',
      canvasRole: '--shell-bg crisp high-legibility flat canvas',
      surfaceRole: '--shell-surface blocks framed with 1px-2px --shell-border-strong (never >=3px)',
      accentRole: '--shell-primary and --shell-warning solid semantic pills with text labels',
      contrastNote: 'High-contrast ink (>= 9:1 body) with strict <= 2px border discipline per TDS',
    }),
    motionTone: 'instant-snap (0ms hover color, 120ms sharp state transitions, zero blur)',
    antiPatterns: Object.freeze([
      'cartoon borders (border-width >= 3px)',
      'garish neon magenta or lime fills',
      'blurry drop shadows',
      'emoji decorations instead of inline SVG',
    ]),
  }),
  Object.freeze({
    id: 'nordic-minimal',
    name: 'Nordic Minimal',
    tagline: 'Generous breathing room, calm neutral hierarchy, and effortless visual quiet.',
    industries: Object.freeze([
      'consumer',
      'wellness',
      'lifestyle',
      'ecommerce',
      'travel',
      'furniture',
      'personal-finance',
      'mobile',
    ]),
    keywords: Object.freeze([
      'minimal',
      'clean',
      'calm',
      'store',
      'shop',
      'product',
      'checkout',
      'booking',
      '极简',
      '北欧',
      '电商',
      '商品',
      '生活',
      '旅行',
      '简洁',
      '留白',
    ]),
    layoutArchetype: 'airy-canvas',
    surfaceStyle: 'tactile-matte',
    typographyPairing: Object.freeze({
      display: 'var(--shell-font-sans), calm 500-600 headings with open vertical rhythm',
      body: 'var(--shell-font-sans), 14px/1.6 understated secondary copy',
      mono: 'var(--shell-font-mono), quiet tabular pricing and specification lines',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-apple-neutral',
      canvasRole: '--shell-bg generous open neutral canvas (#ffffff / #141414)',
      surfaceRole: '--shell-surface whisper-quiet groups separated by whitespace over boxes',
      accentRole: '--shell-primary single calm focal CTA per viewport',
      contrastNote: 'Secondary text stays >= 4.5:1 AA on bg and 0.85 Refraction surfaces',
    }),
    motionTone: 'gentle-ease-out (220ms --shell-ease-out, restrained micro-elevation)',
    antiPatterns: Object.freeze([
      'borders around every small element',
      'competing multi-hue promo badges',
      'cluttered above-the-fold grids',
      'fake urgency countdowns',
    ]),
  }),
  Object.freeze({
    id: 'obsidian-instrument',
    name: 'Obsidian Instrument',
    tagline: 'Precision dark-first cockpit, cobalt instrumentation, and razor-sharp telemetry density.',
    industries: Object.freeze([
      'dashboard',
      'analytics',
      'observability',
      'ai',
      'fintech',
      'trading',
      'security',
      'cloud',
      'saas',
    ]),
    keywords: Object.freeze([
      'dark',
      'metrics',
      'telemetry',
      'monitoring',
      'console',
      'ops',
      'admin',
      'kpi',
      '仪表盘',
      '看板',
      '数据',
      '监控',
      '暗黑',
      '金融',
      '控制台',
      '后台',
    ]),
    layoutArchetype: 'workbench-deck',
    surfaceStyle: 'refraction-glass',
    typographyPairing: Object.freeze({
      display: 'var(--shell-font-sans), tight 600 weight panel titles',
      body: 'var(--shell-font-sans), 13px compact operational labels',
      mono: 'var(--shell-font-mono), tabular-nums for all KPIs, deltas, and logs',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-obsidian-cobalt',
      canvasRole: '--shell-bg deep carbon (#12141a dark / #f8fafc light, never #000000)',
      surfaceRole: '--shell-surface and --shell-surface-2 layered with 0.85 Refraction and 1px --shell-border',
      accentRole: '--shell-primary cobalt (#6ea2ff / #2452d6) + labeled semantic status tokens',
      contrastNote: 'Verified >= 6.1:1 primary contrast and >= 11:1 ink in opaque + 0.85 Refraction',
    }),
    motionTone: 'crisp-telemetry (150ms deterministic state switches, zero ambient pulsing)',
    antiPatterns: Object.freeze([
      'purple-cyan cyberpunk neon glow',
      'pure #000000 void backgrounds',
      'fake placeholder KPI metrics',
      'color-only status dots without labels',
    ]),
  }),
  Object.freeze({
    id: 'botanical-organic',
    name: 'Botanical Organic',
    tagline: 'Natural graphite-emerald calm, soft concentric corners, and restorative human warmth.',
    industries: Object.freeze([
      'health',
      'climate',
      'sustainability',
      'food',
      'botanical',
      'wellness',
      'community',
      'ecommerce',
    ]),
    keywords: Object.freeze([
      'organic',
      'nature',
      'green',
      'eco',
      'nutrition',
      'medical',
      'mindfulness',
      'skincare',
      '健康',
      '环保',
      '自然',
      '植物',
      '绿色',
      '社区',
      '医疗',
      '温和',
    ]),
    layoutArchetype: 'airy-canvas',
    surfaceStyle: 'organic-tinted',
    typographyPairing: Object.freeze({
      display: 'Georgia, "PingFang SC", serif or soft system sans (500-600 weight)',
      body: 'var(--shell-font-sans), 14px/1.6 readable human cadence',
      mono: 'var(--shell-font-mono), clean tabular metrics for impact and schedules',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-graphite-emerald',
      canvasRole: '--shell-bg mineral neutral (#f6f8f7 light / #131716 dark)',
      surfaceRole: '--shell-surface concentric rounded surfaces (--shell-radius-lg) with --shell-border',
      accentRole: '--shell-primary calibrated emerald (#0e7a53 / #3ec995) + --shell-primary-soft chips',
      contrastNote: 'Verified >= 5.0:1 emerald accent and >= 8.6:1 text across opaque + 0.85 Refraction',
    }),
    motionTone: 'organic-settle (240ms --shell-ease-out, immediate hover color without lag)',
    antiPatterns: Object.freeze([
      'harsh neon lime greens',
      'rainbow category pills',
      'leaf or sparkle emojis as UI icons',
      'cramped spreadsheet tables',
    ]),
  }),
  Object.freeze({
    id: 'kinetic-poster',
    name: 'Kinetic Poster',
    tagline: 'Bold typographic focal point, asymmetric editorial framing, and confident launch presence.',
    industries: Object.freeze([
      'launch',
      'marketing',
      'event',
      'conference',
      'music',
      'studio',
      'portfolio',
      'creative',
    ]),
    keywords: Object.freeze([
      'landing',
      'hero',
      'campaign',
      'brand',
      'agency',
      'showcase',
      'poster',
      '落地页',
      '着陆页',
      '发布会',
      '海报',
      '活动',
      '品牌',
      '作品集',
      '创意',
    ]),
    layoutArchetype: 'editorial-grid',
    surfaceStyle: 'blueprint-contrast',
    typographyPairing: Object.freeze({
      display: 'system-ui, "Helvetica Neue", "PingFang SC", sans-serif (30px+ display, -0.02em, balance)',
      body: 'var(--shell-font-sans), 14px crisp supporting copy',
      mono: 'var(--shell-font-mono), edition markers, dates, and schedule coordinates',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-paper-ink',
      canvasRole: '--shell-bg crisp neutral stage alternating with --shell-surface bands',
      surfaceRole: 'Full-width editorial bands separated by 1px --shell-border rules over boxed cards',
      accentRole: '--shell-primary bold single-hue highlight for focal headline rule and 1 CTA',
      contrastNote: 'Body >= 4.5:1 and display >= 3.0:1 AA; never use background-clip: text gradients',
    }),
    motionTone: 'choreographed-reveal (240ms clean section rhythm, reduced-motion safe)',
    antiPatterns: Object.freeze([
      'background-clip: text rainbow gradients',
      'competing multi-button hero stacks',
      'floating 3D aurora blobs',
      'low-contrast text over noisy backdrops',
    ]),
  }),
  Object.freeze({
    id: 'high-contrast-mono',
    name: 'High-Contrast Mono',
    tagline: 'Monochrome ink discipline, specification precision, and zero chromatic distraction.',
    industries: Object.freeze([
      'documentation',
      'legal',
      'research',
      'developer-docs',
      'changelog',
      'cli',
      'portfolio',
      'writing',
    ]),
    keywords: Object.freeze([
      'docs',
      'spec',
      'manual',
      'mono',
      'monochrome',
      'reference',
      'wiki',
      'readme',
      '文档',
      '规范',
      '手册',
      '黑白',
      '单色',
      '更新日志',
      '研发',
    ]),
    layoutArchetype: 'reading-folio',
    surfaceStyle: 'flat-structural',
    typographyPairing: Object.freeze({
      display: 'var(--shell-font-mono), disciplined 600 weight numbered headings',
      body: 'var(--shell-font-sans), 14px/1.6 high-legibility ink prose',
      mono: 'var(--shell-font-mono), primary navigation rails, badges, and tabular diffs',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-graphite-emerald',
      canvasRole: '--shell-bg monochrome neutral ground (#f6f8f7 / #131716)',
      surfaceRole: '--shell-surface flat ink-framed callouts with 1px --shell-border-strong',
      accentRole: '--shell-primary reserved strictly for active cursor, links, and single CTA',
      contrastNote: 'Targets WCAG AAA (>= 7.0:1) primary prose and >= 4.5:1 interactive chips',
    }),
    motionTone: 'zero-fluff-crisp (120ms focus/selection snap, reduced-motion native)',
    antiPatterns: Object.freeze([
      'pastel multi-hue tag clouds',
      'decorative illustrations',
      'blurred glow buttons',
      'positive letter-spacing on body paragraphs',
    ]),
  }),
  Object.freeze({
    id: 'soft-bento-consumer',
    name: 'Soft Bento Consumer',
    tagline: 'Friendly modular bento tiles, concentric squircle corners, and approachable consumer clarity.',
    industries: Object.freeze([
      'mobile-app',
      'consumer-app',
      'saas',
      'ecommerce',
      'fintech-consumer',
      'smart-home',
      'productivity',
      'onboarding',
    ]),
    keywords: Object.freeze([
      'bento',
      'app',
      'ios',
      'android',
      'wallet',
      'profile',
      'home',
      'mobile',
      '移动端',
      '手机',
      '小程序',
      '便当格',
      '消费者',
      '个人主页',
      '引导页',
      '首页',
    ]),
    layoutArchetype: 'bento-spatial',
    surfaceStyle: 'organic-tinted',
    typographyPairing: Object.freeze({
      display: 'var(--shell-font-sans), friendly 600 tile headers with crisp numeral contrast',
      body: 'var(--shell-font-sans), 13-14px scannable single-sentence summaries',
      mono: 'var(--shell-font-mono), tabular-nums for balances, counts, and progress',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-apple-neutral',
      canvasRole: '--shell-bg clean neutral stage',
      surfaceRole: '--shell-surface concentric tiles (--shell-radius-lg outer, --shell-radius-md inner) + 1px --shell-border',
      accentRole: '--shell-primary and --shell-primary-soft highlight tile for primary action/metric',
      contrastNote: 'Concentric radii (`outer = inner + padding`), >= 4.5:1 ink opaque and 0.85 Refraction',
    }),
    motionTone: 'tactile-bento (180ms --shell-ease-out micro-response, no heavy resting shadow)',
    antiPatterns: Object.freeze([
      'nested Card-in-Card inside bento tiles',
      'mismatched corner radii',
      'oversaturated rainbow tile fills',
      'multi-paragraph walls inside compact tiles',
    ]),
  }),
  Object.freeze({
    id: 'technical-blueprint',
    name: 'Technical Blueprint',
    tagline: 'Engineering schematic rigor, hairline coordinate grids, and annotated system clarity.',
    industries: Object.freeze([
      'architecture',
      'infrastructure',
      'api',
      'robotics',
      'engineering',
      'cloud',
      'diagram',
      'hardware',
    ]),
    keywords: Object.freeze([
      'blueprint',
      'schematic',
      'flowchart',
      'system',
      'network',
      'pipeline',
      'svg',
      'topology',
      '架构图',
      '流程图',
      '蓝图',
      '拓扑',
      '基础设施',
      '工程',
      '系统图',
      '原理图',
    ]),
    layoutArchetype: 'modular-matrix',
    surfaceStyle: 'blueprint-contrast',
    typographyPairing: Object.freeze({
      display: 'var(--shell-font-sans), structured 600 module headers',
      body: 'var(--shell-font-sans), 13px concise technical annotations',
      mono: 'var(--shell-font-mono), coordinates, latency budgets, port IDs, and tabular specs',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-obsidian-cobalt',
      canvasRole: '--shell-bg slate/carbon canvas with restrained 1px hairline coordinate rhythm',
      surfaceRole: '--shell-surface schematic frames with --shell-border and --shell-primary-border callouts',
      accentRole: '--shell-primary cobalt trace lines + labeled --shell-success/warning/danger states',
      contrastNote: 'Inline SVG schematic strokes >= 3.0:1 UI contrast; annotations >= 4.5:1 AA',
    }),
    motionTone: 'mechanical-precision (150ms deterministic state cues, zero ornamental bounce)',
    antiPatterns: Object.freeze([
      'fuzzy neon circuit glows',
      'unlabeled connector arrows or fake telemetry',
      '100vh/100vw locked canvas frames',
      'external icon or font URLs',
    ]),
  }),
  Object.freeze({
    id: 'atmospheric-glass',
    name: 'Atmospheric Glass',
    tagline: 'Calibrated TDS 0.85 Refraction layers, quiet depth separation, and serene spatial focus.',
    industries: Object.freeze([
      'spatial',
      'desktop-shell',
      'ai-assistant',
      'media-player',
      'creative',
      'os-ui',
      'showcase',
      'saas',
    ]),
    keywords: Object.freeze([
      'glass',
      'refraction',
      'macos',
      'launcher',
      'assistant',
      'chat',
      'overlay',
      'spatial',
      '玻璃',
      '折射',
      '空间',
      '助手',
      '桌面端',
      '毛玻璃',
      '播放器',
      '悬浮',
    ]),
    layoutArchetype: 'bento-spatial',
    surfaceStyle: 'refraction-glass',
    typographyPairing: Object.freeze({
      display: 'var(--shell-font-sans), refined 500-600 spatial titles',
      body: 'var(--shell-font-sans), 13-14px crisp legible copy over translucent panes',
      mono: 'var(--shell-font-mono), compact status chips and numeric readouts',
    }),
    paletteHint: Object.freeze({
      themePack: 'tds-apple-neutral',
      canvasRole: '--shell-bg quiet tonal backdrop (#ffffff / #141414)',
      surfaceRole: '0.85 Refraction translucent panes (--shell-surface) with 1px --shell-border edge',
      accentRole: '--shell-primary crisp focal pill and --shell-focus-ring keyboard highlight',
      contrastNote: 'Calibrated for TDS 0.85 Refraction compositing (#e8e8ec light / #0b0b0d dark) >= 4.5:1 AA',
    }),
    motionTone: 'fluid-spatial (240ms --shell-ease-out with graceful reduced-motion blur/flat fallback)',
    antiPatterns: Object.freeze([
      'unreadable glass over noisy rainbow gradients',
      'purple-pink AI aurora backdrops',
      'heavy >24px neon glow shadows',
      'stacking 3+ translucent overlays',
    ]),
  }),
])

const DIRECTION_BY_ID: ReadonlyMap<string, TdsDesignDirection> = new Map(
  TDS_DESIGN_DIRECTIONS.map(direction => [direction.id, direction]),
)

/** Returns all canonical direction IDs in catalog order. */
export function listDesignDirectionIds(): readonly TdsDesignDirectionId[] {
  return TDS_DESIGN_DIRECTIONS.map(direction => direction.id)
}

/** Looks up a direction by ID (case-insensitive, trimmed). */
export function getDesignDirectionById(id: string): TdsDesignDirection | undefined {
  if (typeof id !== 'string')
    return undefined
  return DIRECTION_BY_ID.get(id.trim().toLowerCase())
}

/** FNV-1a 32-bit string hash for deterministic seeding. */
function hashString32(input: string): number {
  let hash = 0x811C9DC5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Mulberry32 deterministic PRNG returning floats in `[0, 1)`. */
function createSeededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function normalizeSeed(options: DealDesignDirectionsOptions, excludeSet: ReadonlySet<string>): number {
  if (options.seed !== undefined && options.seed !== null) {
    if (typeof options.seed === 'number' && Number.isFinite(options.seed)) {
      return hashString32(`num:${options.seed}`)
    }
    return hashString32(`str:${String(options.seed)}`)
  }
  const normalizedPrompt = (options.prompt ?? '').trim().toLowerCase()
  const normalizedIndustry = (options.industry ?? '').trim().toLowerCase()
  const sortedExcludes = [...excludeSet].sort().join(',')
  return hashString32(`auto:${normalizedPrompt}|${normalizedIndustry}|${sortedExcludes}`)
}

function tokenizeLatin(text: string): Set<string> {
  const matches = text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? []
  const tokens = new Set<string>()
  for (const token of matches) {
    tokens.add(token)
    if (token.includes('-')) {
      for (const part of token.split('-')) {
        if (part.length >= 2)
          tokens.add(part)
      }
    }
  }
  return tokens
}

function hasCjkChars(text: string): boolean {
  return /[\u3400-\u9FFF]/.test(text)
}

function scoreDirectionRelevance(
  direction: TdsDesignDirection,
  promptLower: string,
  promptTokens: ReadonlySet<string>,
  industryLower: string,
  industryTokens: ReadonlySet<string>,
): number {
  let score = 0

  if (industryLower) {
    for (const tag of direction.industries) {
      if (tag === industryLower) {
        score += 7
      }
      else if (
        industryTokens.has(tag)
        || tag.split('-').some(part => part.length >= 3 && industryTokens.has(part))
      ) {
        score += 4
      }
    }
    for (const kw of direction.keywords) {
      if (hasCjkChars(kw)) {
        if (industryLower.includes(kw))
          score += 4
      }
      else if (industryTokens.has(kw)) {
        score += 3
      }
    }
  }

  if (promptLower) {
    if (promptLower.includes(direction.id) || promptLower.includes(direction.name.toLowerCase())) {
      score += 8
    }
    let industryHits = 0
    for (const tag of direction.industries) {
      const matched = tag.includes('-')
        ? promptLower.includes(tag) || promptLower.includes(tag.replace(/-/g, ' '))
        : promptTokens.has(tag)
      if (matched) {
        score += 3
        industryHits += 1
        if (industryHits >= 3)
          break
      }
    }
    let keywordHits = 0
    for (const kw of direction.keywords) {
      const matched = hasCjkChars(kw) ? promptLower.includes(kw) : promptTokens.has(kw)
      if (matched) {
        score += 2.2
        keywordHits += 1
        if (keywordHits >= 3)
          break
      }
    }
  }

  return score
}

interface ScoredCandidate {
  direction: TdsDesignDirection
  relevance: number
  sortScore: number
}

/**
 * Finds the highest-scoring tuple of `targetCount` candidates with mutually distinct
 * `layoutArchetype` AND mutually distinct `surfaceStyle`.
 */
function pickMutuallyDistinctDirections(
  ranked: readonly ScoredCandidate[],
  targetCount: number,
): TdsDesignDirection[] | null {
  if (targetCount <= 0)
    return []
  if (ranked.length < targetCount)
    return null

  const usedArchetypes = new Set<TdsLayoutArchetype>()
  const usedSurfaces = new Set<TdsSurfaceStyle>()
  const current: TdsDesignDirection[] = []
  let bestCombo: TdsDesignDirection[] | null = null
  let bestScore = -Infinity

  function backtrack(startIdx: number, runningScore: number): void {
    const remainingNeeded = targetCount - current.length
    if (remainingNeeded === 0) {
      if (runningScore > bestScore) {
        bestScore = runningScore
        bestCombo = [...current]
      }
      return
    }
    if (startIdx + remainingNeeded > ranked.length)
      return

    // Upper bound: current score plus top `remainingNeeded` scores starting at `startIdx`.
    let optimistic = runningScore
    for (let k = 0; k < remainingNeeded; k += 1) {
      optimistic += ranked[startIdx + k]!.sortScore
    }
    if (optimistic <= bestScore)
      return

    for (let i = startIdx; i <= ranked.length - remainingNeeded; i += 1) {
      const candidate = ranked[i]!
      const { layoutArchetype, surfaceStyle } = candidate.direction
      if (usedArchetypes.has(layoutArchetype) || usedSurfaces.has(surfaceStyle))
        continue

      usedArchetypes.add(layoutArchetype)
      usedSurfaces.add(surfaceStyle)
      current.push(candidate.direction)

      backtrack(i + 1, runningScore + candidate.sortScore)

      current.pop()
      usedArchetypes.delete(layoutArchetype)
      usedSurfaces.delete(surfaceStyle)
    }
  }

  backtrack(0, 0)
  return bestCombo
}

/**
 * Deterministically deals `count` (default 3) visually distinct design directions.
 *
 * - Scores relevance against `prompt` and `industry` (EN + ZH).
 * - Strictly excludes direction IDs listed in `excludeIds`.
 * - Guarantees mutually distinct `layoutArchetype` AND `surfaceStyle` across all returned
 *   directions whenever feasible (always true for default `count = 3` with <= 6 excluded IDs).
 * - 100% deterministic when given a `seed` (and never uses `Math.random()`).
 */
export function dealDesignDirections(
  options: DealDesignDirectionsOptions = {},
): TdsDesignDirection[] {
  const rawCount = options.count ?? 3
  const count = Number.isFinite(rawCount)
    ? Math.max(0, Math.min(Math.floor(rawCount), TDS_DESIGN_DIRECTIONS.length))
    : 3
  if (count === 0)
    return []

  const excludeSet = new Set<string>(
    (options.excludeIds ?? [])
      .filter((id): id is string => typeof id === 'string')
      .map(id => id.trim().toLowerCase())
      .filter(Boolean),
  )

  const eligible = TDS_DESIGN_DIRECTIONS.filter(direction => !excludeSet.has(direction.id))
  if (eligible.length === 0)
    return []

  const targetCount = Math.min(count, eligible.length)
  const promptLower = (options.prompt ?? '').trim().toLowerCase()
  const industryLower = (options.industry ?? '').trim().toLowerCase()
  const promptTokens = promptLower ? tokenizeLatin(promptLower) : new Set<string>()
  const industryTokens = industryLower ? tokenizeLatin(industryLower) : new Set<string>()
  const hasContext = Boolean(promptLower || industryLower)

  const rand = createSeededRandom(normalizeSeed(options, excludeSet))
  // Bounded deterministic jitter ensures different seeds deal distinct hands while preserving
  // strong relevance preference when prompt/industry cues are present.
  const jitterAmplitude = hasContext ? 2.25 : 10

  const ranked: ScoredCandidate[] = eligible
    .map((direction) => {
      const relevance = hasContext
        ? scoreDirectionRelevance(direction, promptLower, promptTokens, industryLower, industryTokens)
        : 0
      const jitter = rand() * jitterAmplitude
      return {
        direction,
        relevance,
        sortScore: relevance + jitter,
      }
    })
    .sort((a, b) => {
      if (b.sortScore !== a.sortScore)
        return b.sortScore - a.sortScore
      return a.direction.id.localeCompare(b.direction.id)
    })

  // Fast path: find optimal tuple with mutually distinct layoutArchetype AND surfaceStyle.
  const strictDistinct = pickMutuallyDistinctDirections(ranked, targetCount)
  if (strictDistinct)
    return strictDistinct

  // Graceful fallback when `count` exceeds max distinct archetype/surface capacity (e.g. count > 6)
  // or heavy `excludeIds` leave fewer than `count` distinct pairs.
  const picked: TdsDesignDirection[] = []
  const pickedIds = new Set<TdsDesignDirectionId>()
  const usedArchetypes = new Set<TdsLayoutArchetype>()
  const usedSurfaces = new Set<TdsSurfaceStyle>()

  // Pass 1: maximize strictly distinct pairs first.
  for (let k = Math.min(targetCount - 1, 6); k >= 1; k -= 1) {
    const sub = pickMutuallyDistinctDirections(ranked, k)
    if (sub) {
      for (const item of sub) {
        picked.push(item)
        pickedIds.add(item.id)
        usedArchetypes.add(item.layoutArchetype)
        usedSurfaces.add(item.surfaceStyle)
      }
      break
    }
  }

  // Pass 2: prefer unseen layoutArchetype.
  for (const { direction } of ranked) {
    if (picked.length >= targetCount)
      break
    if (pickedIds.has(direction.id) || usedArchetypes.has(direction.layoutArchetype))
      continue
    picked.push(direction)
    pickedIds.add(direction.id)
    usedArchetypes.add(direction.layoutArchetype)
    usedSurfaces.add(direction.surfaceStyle)
  }

  // Pass 3: prefer unseen surfaceStyle.
  for (const { direction } of ranked) {
    if (picked.length >= targetCount)
      break
    if (pickedIds.has(direction.id) || usedSurfaces.has(direction.surfaceStyle))
      continue
    picked.push(direction)
    pickedIds.add(direction.id)
    usedSurfaces.add(direction.surfaceStyle)
  }

  // Pass 4: fill any remaining slots in ranked order.
  for (const { direction } of ranked) {
    if (picked.length >= targetCount)
      break
    if (pickedIds.has(direction.id))
      continue
    picked.push(direction)
    pickedIds.add(direction.id)
  }

  return picked
}

/**
 * Formats a dealt set of directions into both a structured JSON/OpenUI-friendly proposal
 * and a compact Markdown summary so an agent can ask the user to choose 1 of N directions
 * before generating UI screens.
 */
export function formatDirectionProposal(
  directions: readonly TdsDesignDirection[],
  options: FormatDirectionProposalOptions = {},
): TdsDirectionProposal {
  const locale = options.locale === 'zh' ? 'zh' : 'en'
  const count = directions.length

  const title = options.title ?? (
    locale === 'zh'
      ? `请选择一个视觉方向（共 ${count} 项）`
      : `Choose 1 of ${count} Visual Directions`
  )

  const instruction = options.instruction ?? (
    locale === 'zh'
      ? count > 0
        ? `请回复编号（1-${count}）或方向 ID，确认后再开始生成界面。`
        : '当前没有可选视觉方向，请重置排除历史后重试。'
      : count > 0
        ? `Reply with option 1-${count} (or a direction id) to lock the aesthetic before generating screens.`
        : 'No directions available; clear excludeIds to deal a fresh set.'
  )

  const proposalOptions: TdsDirectionProposalOption[] = directions.map((direction, index) => ({
    choice: index + 1,
    id: direction.id,
    name: direction.name,
    tagline: direction.tagline,
    layoutArchetype: direction.layoutArchetype,
    surfaceStyle: direction.surfaceStyle,
    recommendedThemePack: direction.paletteHint.themePack,
    typographyPairing: direction.typographyPairing,
    paletteHint: direction.paletteHint,
    motionTone: direction.motionTone,
    antiPatterns: direction.antiPatterns,
  }))

  const lines: string[] = [`### ${title}`]
  if (proposalOptions.length > 0) {
    lines.push('')
    for (const opt of proposalOptions) {
      lines.push(
        `${opt.choice}. **${opt.name}** (\`${opt.id}\`) — ${opt.tagline}`,
        `   - Layout: \`${opt.layoutArchetype}\` | Surface: \`${opt.surfaceStyle}\` | Theme Pack: \`${opt.recommendedThemePack}\``,
        `   - Type: ${opt.typographyPairing.display} / ${opt.typographyPairing.body}`,
        `   - Palette: ${opt.paletteHint.canvasRole}; ${opt.paletteHint.accentRole}`,
        `   - Motion: ${opt.motionTone}`,
        `   - Avoid: ${opt.antiPatterns.join('; ')}`,
      )
    }
  }
  lines.push('', instruction)

  return {
    title,
    instruction,
    options: proposalOptions,
    data: {
      kind: 'tds-direction-proposal',
      optionCount: proposalOptions.length,
      options: proposalOptions,
    },
    markdown: lines.join('\n'),
  }
}

/**
 * Renders a single chosen direction into a compact, token-frugal prompt directive block
 * suitable for layering on top of the base TDS design artifact contract.
 */
export function formatDirectionPromptBlock(direction: TdsDesignDirection): string {
  return [
    `[TDS Visual Direction: ${direction.name} (${direction.id})]`,
    `- Voice: ${direction.tagline}`,
    `- Archetype & Surface: ${direction.layoutArchetype} / ${direction.surfaceStyle} (Theme Pack: ${direction.paletteHint.themePack})`,
    `- Typography: Display=${direction.typographyPairing.display}; Body=${direction.typographyPairing.body}; Mono=${direction.typographyPairing.mono}`,
    `- Palette & Contrast: ${direction.paletteHint.canvasRole}; ${direction.paletteHint.surfaceRole}; ${direction.paletteHint.accentRole}. ${direction.paletteHint.contrastNote}.`,
    `- Motion: ${direction.motionTone}`,
    `- Avoid: ${direction.antiPatterns.join('; ')}.`,
  ].join('\n')
}
