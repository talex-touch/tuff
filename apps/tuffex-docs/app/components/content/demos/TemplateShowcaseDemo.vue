<script setup lang="ts">
// Showcase: the "What's new" page of a made-up release, Tuff 2.6. It sells
// nothing — no price, checkout or download — and every figure on it is sample
// data, labelled as such. Three bands tell the update: a headline revealed
// line by line under a fixed flow light, six features on a 3D deck lit by a
// prism glow, and three metric cards that roll from 2.5's figures to 2.6's.
// The deltas beside them are TxMotionMetric's own arithmetic on `previous`, so
// they cannot disagree with the figures they sit next to.
//
// The page is dark in both site themes, by the spec's recipe: the root carries
// `data-theme="dark"` (the attribute, so UnoCSS `dark:` variants stay with the
// site) and `color-scheme: dark`, and redeclares the five tokens `:root`
// derives with `var()`. Nothing teleports out of it: the changelog is a sheet
// inside the stage.
//
// Playback starts on `@enter`: the headline reveals, the lead and actions fade
// in, the metrics roll and the deck turns every 4 s. The deck holds while the
// pointer is on it, while the changelog is open, off screen and in a hidden
// tab. Focus entering the deck, or any press or key inside the page, ends the
// tour for good — except on the deck's own pause button, which comes first in
// the tab order and can start it again. The prism light unmounts off screen.
// Reduced motion renders the final state and starts no timer.
import type { MotionCardItem } from '@talex-touch/tuffex-fx/card-spread'
import type { MotionMetricData } from '@talex-touch/tuffex-charts/motion-metric'
import type { TxMotionTextInstance } from '@talex-touch/tuffex-fx/motion-text'
import type { ComponentPublicInstance } from 'vue'
import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import TemplateFrame from './TemplateFrame.vue'

type Layout = 'narrow' | 'column' | 'wide'
type MetricId = 'launch' | 'search' | 'plugins'
type LogKind = 'new' | 'improved' | 'fixed'
type Format = (value: number | string, unit?: string) => string

interface Bi {
  zh: string
  en: string
}

interface Feature {
  id: string
  /** Carbon icon class, written out in full so UnoCSS extracts it. */
  icon: string
  /** The card's gradient, top left to bottom right. */
  tint: [string, string]
  /** White marks on a 120 × 120 canvas, drawn over the gradient. */
  motif: string
  title: Bi
  /** The one-line description the caption shows under the deck. */
  line: Bi
}

interface MetricPart {
  label: Bi
  before: number
  after: number
}

interface Metric {
  title: Bi
  /** Empty for a count. */
  unit: string
  digits: number
  /** Tuff 2.5's figure: where the roll starts, and `previous` once it lands. */
  before: number
  /** Tuff 2.6's figure. */
  after: number
  /** Two parts that average (timings) or add up (counts) to the figure, in both releases. */
  parts: MetricPart[]
}

interface MetricState {
  value: number
  /** Landed on 2.6: the delta shows, and the parts switch releases with it. */
  settled: boolean
}

interface LogGroup {
  kind: LogKind
  icon: string
  entries: Bi[]
}

const { locale } = useI18n()
const zh = computed(() => locale.value.startsWith('zh'))
const localeTag = computed(() => (zh.value ? 'zh-CN' : 'en-US'))

function pick(text: Bi): string {
  return zh.value ? text.zh : text.en
}

const COPY = {
  zh: {
    frameTitle: '版本亮点',
    eyebrow: 'Tuff 2.6 · 版本亮点（示例）',
    headline: '更快的 CoreBox，\n更懂你的剪贴板',
    lead: '唤起更快、搜索先出首屏结果，剪贴板记得图片与文件，截图框选即可翻译。',
    openLog: '查看更新日志',
    replay: '重看演示',
    deckLabel: '版本亮点',
    itemLabel: '亮点',
    pause: '暂停自动轮播',
    play: '开始自动轮播',
    announce: (title: string, line: string) => `${title}：${line}`,
    metricsLabel: '版本指标（示例数据，对比 Tuff 2.5）',
    sampleTag: '示例 · 对比 2.5',
    logTitle: 'Tuff 2.6 更新日志',
    logSub: '相较 2.5 的变化',
    close: '关闭更新日志',
    logNote: '示例更新日志，不对应任何真实版本。',
    kinds: { new: '新功能', improved: '改进', fixed: '修复' } satisfies Record<LogKind, string>,
  },
  en: {
    frameTitle: 'Showcase',
    eyebrow: "Tuff 2.6 · What's new (sample)",
    headline: 'A faster CoreBox.\nA smarter clipboard.',
    lead: 'Opens faster, shows results sooner, remembers images and files, and translates whatever you frame.',
    openLog: 'View changelog',
    replay: 'Replay tour',
    deckLabel: 'Highlights',
    itemLabel: 'Highlight',
    pause: 'Pause autoplay',
    play: 'Start autoplay',
    announce: (title: string, line: string) => `${title}: ${line}`,
    metricsLabel: 'Release figures (sample data, compared with Tuff 2.5)',
    sampleTag: 'Sample · vs 2.5',
    logTitle: 'Tuff 2.6 changelog',
    logSub: 'Changes since 2.5',
    close: 'Close changelog',
    logNote: 'A sample changelog; it matches no real release.',
    kinds: { new: 'New', improved: 'Improved', fixed: 'Fixed' } satisfies Record<LogKind, string>,
  },
}

const copy = computed(() => (zh.value ? COPY.zh : COPY.en))

// ── Release content (sample data) ────────────────────────────────────────────

const FEATURES: Feature[] = [
  {
    id: 'corebox',
    icon: 'i-carbon-flash',
    tint: ['#3b82f6', '#8b5cf6'],
    motif: [
      '<g fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">',
      '<rect x="22" y="48" width="80" height="24" rx="12" fill="#fff" fill-opacity=".2"/>',
      '<circle cx="36" cy="60" r="5"/><path d="M40 64l4 4M54 54v12"/>',
      '<path d="M6 52h10M2 60h14M8 68h8" stroke-opacity=".65"/>',
      '</g>',
    ].join(''),
    title: { zh: '秒开 CoreBox', en: 'Instant CoreBox' },
    line: { zh: '常驻预热，按下 ⌥Space 就能输入', en: 'Kept warm, so ⌥Space is ready to type' },
  },
  {
    id: 'clipboard',
    icon: 'i-carbon-paste',
    tint: ['#10b981', '#0ea5e9'],
    motif: [
      '<rect x="34" y="26" width="58" height="44" rx="7" fill="#fff" fill-opacity=".35"/>',
      '<rect x="28" y="34" width="58" height="44" rx="7" fill="#fff" fill-opacity=".55"/>',
      '<rect x="22" y="42" width="58" height="44" rx="7" fill="#fff" fill-opacity=".92"/>',
      '<circle cx="36" cy="56" r="5" fill="#10b981"/>',
      '<path d="M26 82l16-16 10 10 8-6 16 12z" fill="#0ea5e9"/>',
    ].join(''),
    title: { zh: '剪贴板历史', en: 'Clipboard history' },
    line: { zh: '图片、文件和富文本都能找回', en: 'Images, files and rich text, all kept' },
  },
  {
    id: 'translate',
    icon: 'i-carbon-translate',
    tint: ['#f59e0b', '#ef4444'],
    motif: [
      '<g fill="none" stroke="#fff" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">',
      '<rect x="14" y="30" width="56" height="40" rx="6" stroke-dasharray="5 4"/>',
      '<path d="M22 44h40M22 56h28"/><path d="M72 44q16 0 16 18M83 57l5 5 5-5"/>',
      '</g>',
      '<rect x="60" y="66" width="48" height="30" rx="7" fill="#fff" fill-opacity=".92"/>',
      '<path d="M68 77h30M68 86h20" stroke="#ef4444" stroke-width="3" stroke-linecap="round"/>',
    ].join(''),
    title: { zh: '截图翻译', en: 'Screenshot translate' },
    line: { zh: '框选即识别，译文直接写回剪贴板', en: 'Frame any text; the translation lands on your clipboard' },
  },
  {
    id: 'ranking',
    icon: 'i-carbon-search',
    tint: ['#6366f1', '#ec4899'],
    motif: [
      '<rect x="18" y="26" width="84" height="16" rx="8" fill="#fff" fill-opacity=".95"/>',
      '<rect x="18" y="50" width="84" height="16" rx="8" fill="#fff" fill-opacity=".45"/>',
      '<rect x="18" y="74" width="84" height="16" rx="8" fill="#fff" fill-opacity=".3"/>',
      '<circle cx="28" cy="34" r="4" fill="#6366f1"/>',
      '<path d="M38 34h30" stroke="#6366f1" stroke-width="3" stroke-linecap="round"/>',
      '<path d="M90 28.5l1.5 3.9 4.2.3-3.2 2.6 1 4.1-3.5-2.3-3.5 2.3 1-4.1-3.2-2.6 4.2-.3z" fill="#f59e0b"/>',
    ].join(''),
    title: { zh: '更懂你的排序', en: 'Smarter ranking' },
    line: { zh: '常用的应用和命令排在前面', en: 'What you use most ranks first' },
  },
  {
    id: 'reload',
    icon: 'i-carbon-renew',
    tint: ['#14b8a6', '#84cc16'],
    motif: [
      '<g fill="none" stroke="#fff" stroke-linecap="round" stroke-linejoin="round">',
      '<path d="M88 60a28 28 0 1 1-8.2-19.8M84 26v16H68" stroke-width="7"/>',
      '<path d="M54 52l-6 8 6 8M66 52l6 8-6 8" stroke-width="4"/>',
      '</g>',
    ].join(''),
    title: { zh: '插件热重载', en: 'Plugin hot reload' },
    line: { zh: '保存 manifest.json 或 index.js 即生效', en: 'Save manifest.json or index.js to reload' },
  },
  {
    id: 'permission',
    icon: 'i-carbon-locked',
    tint: ['#a855f7', '#6366f1'],
    motif: [
      '<path d="M44 54V44a16 16 0 0 1 32 0v10" fill="none" stroke="#fff" stroke-width="6" stroke-linecap="round"/>',
      '<rect x="34" y="52" width="52" height="40" rx="9" fill="#fff" fill-opacity=".94"/>',
      '<path d="M50 72l7 7 14-14" fill="none" stroke="#a855f7" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>',
    ].join(''),
    title: { zh: '按需授权', en: 'Permissions on demand' },
    line: { zh: '插件首次调用时才询问，随时可撤销', en: 'Asked on first use, revocable any time' },
  },
]

/** Gradient, motif and a scrim under the title, as one `background` value: no image request. */
function artOf(feature: Feature): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120">${feature.motif}</svg>`
  const [from, to] = feature.tint
  return [
    'linear-gradient(to top, rgb(6 8 18 / 50%), transparent 50%)',
    `url("data:image/svg+xml,${encodeURIComponent(svg)}") center 38% / 58% no-repeat`,
    `linear-gradient(135deg, ${from}, ${to})`,
  ].join(', ')
}

const ART = FEATURES.map(artOf)

const METRIC_IDS: MetricId[] = ['launch', 'search', 'plugins']

const METRICS: Record<MetricId, Metric> = {
  launch: {
    title: { zh: '冷启动', en: 'Cold start' },
    unit: 's',
    digits: 1,
    before: 2.1,
    after: 1.3,
    parts: [
      { label: { zh: 'macOS', en: 'macOS' }, before: 1.9, after: 1.2 },
      { label: { zh: 'Windows', en: 'Windows' }, before: 2.3, after: 1.4 },
    ],
  },
  search: {
    title: { zh: '搜索首帧', en: 'First results' },
    unit: 'ms',
    digits: 0,
    before: 58,
    after: 42,
    parts: [
      { label: { zh: '应用', en: 'Apps' }, before: 51, after: 36 },
      { label: { zh: '文件', en: 'Files' }, before: 65, after: 48 },
    ],
  },
  plugins: {
    title: { zh: '可用插件', en: 'Plugins' },
    unit: '',
    digits: 0,
    before: 96,
    after: 120,
    parts: [
      { label: { zh: '官方', en: 'Official' }, before: 20, after: 24 },
      { label: { zh: '社区', en: 'Community' }, before: 76, after: 96 },
    ],
  },
}

/**
 * TxMotionMetric formats everything through one callback: the figure and each
 * part arrive with their `unit` (empty for a count), and the delta it derives
 * from `previous` arrives without one. So a missing unit means a delta, which
 * gets a sign and the metric's own unit. The percentage beside it is the
 * component's, with a hyphen-minus, which the sign here matches.
 */
function formatterOf(metric: Metric): Format {
  return (value, unit) => {
    if (typeof value === 'string')
      return value
    if (unit === undefined) {
      const sign = value > 0 ? '+' : value < 0 ? '-' : ''
      return `${sign}${Math.abs(value).toFixed(metric.digits)}${metric.unit ? ` ${metric.unit}` : ''}`
    }
    return `${value.toFixed(metric.digits)}${unit ? ` ${unit}` : ''}`
  }
}

const FORMAT: Record<MetricId, Format> = {
  launch: formatterOf(METRICS.launch),
  search: formatterOf(METRICS.search),
  plugins: formatterOf(METRICS.plugins),
}

const LOG: LogGroup[] = [
  {
    kind: 'new',
    icon: 'i-carbon-add',
    entries: [
      { zh: 'CoreBox 常驻预热，按下 ⌥Space 就能输入', en: 'CoreBox stays warm, so ⌥Space is ready to type' },
      { zh: '剪贴板历史收录图片、文件与富文本', en: 'Clipboard history keeps images, files and rich text' },
      { zh: '截图翻译：原生 OCR 没把握时交给 AI 重读', en: 'Screenshot translate: low-confidence OCR gets a second read by AI' },
    ],
  },
  {
    kind: 'improved',
    icon: 'i-carbon-upgrade',
    entries: [
      { zh: '搜索先出首屏结果，其余随后补齐', en: 'Search shows the first screen of results before the rest' },
      { zh: '常用的应用与命令排得更靠前', en: 'Apps and commands you use most rank higher' },
      { zh: '保存 manifest.json 或 index.js 后插件自动重载', en: 'Plugins reload when manifest.json or index.js is saved' },
      { zh: '插件权限在首次调用时询问，可随时撤销', en: 'Plugin permissions are asked on first use and can be revoked' },
    ],
  },
  {
    kind: 'fixed',
    icon: 'i-carbon-debug',
    entries: [
      { zh: '多显示器下 CoreBox 偶尔出现在上一块屏幕', en: 'CoreBox sometimes opened on the previous display' },
      { zh: '复制大图后短暂卡顿', en: 'A brief stall after copying a large image' },
      { zh: '输入法组字时误触发搜索', en: 'Searches fired while an input method was still composing' },
    ],
  },
]

// ── State ────────────────────────────────────────────────────────────────────

/** One card's turn on the deck. */
const AUTOPLAY_MS = 4000
/** The lead and then the actions follow the headline's first line. */
const LEAD_AT = 320
const ACTIONS_AT = 560
/**
 * The headline shows when its reveal starts, which waits for the headline itself
 * to be on screen. If the reveal cannot run at all, it shows plainly by this time.
 */
const HEADLINE_FALLBACK_AT = 1200
/** The first metric starts rolling here; each next one a stagger later. */
const METRICS_AT = 600
const METRIC_STAGGER = 160
/** A roll is this many evenly spaced values, the last being 2.6's figure. */
const ROLL_STEPS = 4
const ROLL_MS = 260
/** Keys that only move focus or modify a press: tabbing through the page is not using it. */
const PASSIVE_KEYS = new Set(['Tab', 'Shift', 'Control', 'Alt', 'Meta'])

/**
 * TxCarousel3D at `lg`, its largest size: the band the cards move in, which the
 * wide deck zooms; what keeps its size under it — the deck's padding, the
 * caption at its wide min-height and the dots; and the width that shows the
 * front card with both neighbours whole.
 */
const DECK_BAND = 288
const DECK_CHROME = 10 + 50 + 28
const DECK_SPAN = 540
/** Past this the cards outgrow the type around them. */
const DECK_ZOOM_MAX = 2
/**
 * The wide band's fixed parts, as the stylesheet sets them: `--sc-pad`,
 * `--sc-gap`, and the split's column gap and deck share. Then the metrics row
 * and the hero above the deck, which are measured; these stand in for them
 * until they are, and the hero's also decides between the two arrangements,
 * which must not hang on a height only one of them has.
 */
const WIDE = { pad: 22, gap: 14, columnGap: 24, deckShare: 0.6, metrics: 116, hero: 260 }

function seedMetrics(settled: boolean): Record<MetricId, MetricState> {
  const seed = (id: MetricId): MetricState => ({ value: settled ? METRICS[id].after : METRICS[id].before, settled })
  return { launch: seed('launch'), search: seed('search'), plugins: seed('plugins') }
}

const rootRef = ref<HTMLElement | null>(null)
const heroRef = ref<HTMLElement | null>(null)
const metricsRef = ref<HTMLElement | null>(null)
const logRef = ref<HTMLElement | null>(null)
const headlineRef = ref<TxMotionTextInstance | null>(null)
const logTrigger = ref<ComponentPublicInstance | null>(null)

const entered = ref(false)
const reduced = ref(false)
/** Off screen or in a hidden tab. */
const hidden = ref(false)
/** Bumped to play the headline's reveal; it never plays by itself. */
const headlineKey = ref(0)
/**
 * Stays on once shown. A replay hides the lines itself: the reveal starts each
 * one below its mask, in the same frame the static text gives way to it.
 */
const headlineShown = ref(false)
const leadShown = ref(false)
/** Stays on once shown: a replay should not pull the button it was started from. */
const actionsShown = ref(false)
const current = ref(0)
/** The tour: on from `@enter` until the reader does anything, or presses pause. */
const autoplay = ref(false)
const deckHover = ref(false)
/** Restarts the progress ring with every armed turn. */
const slideTick = ref(0)
/** What the deck's own live line says; written only for the reader's own moves. */
const announcement = ref('')
const logOpen = ref(false)
const metricState = reactive(seedMetrics(false))
/**
 * The hero's and the metrics' heights: the wide deck zooms into what they
 * leave. Neither changes with the zoom. The deck's own box would, since its
 * row grows with the cards, and a zoom read from it could only ever grow.
 */
const bandHeights = reactive({ hero: 0, metrics: 0 })

const logId = `sc-log-${useId().replace(/[^\w-]/g, '')}`

const turning = computed(() => autoplay.value && !deckHover.value && !logOpen.value && !hidden.value)
/** Behind the changelog's scrim the deck is not on show, so the glow rests too. */
const glowOn = computed(() => entered.value && !hidden.value && !logOpen.value)

const cards = computed<MotionCardItem[]>(() => FEATURES.map(feature => ({
  id: feature.id,
  title: pick(feature.title),
  description: pick(feature.line),
})))

function metricData(id: MetricId): MotionMetricData {
  const metric = METRICS[id]
  const state = metricState[id]
  return {
    title: pick(metric.title),
    value: state.value,
    unit: metric.unit,
    // Mid-roll values belong to neither release: the delta waits for the landing.
    previous: state.settled ? metric.before : undefined,
    metrics: metric.parts.map((part, index) => ({
      id: `${id}-${index}`,
      label: pick(part.label),
      value: state.settled ? part.after : part.before,
      unit: metric.unit,
    })),
  }
}

// A computed rather than a call in the template: a fresh object per render would
// re-render all three cards every time the deck turns.
const metricCards = computed(() => METRIC_IDS.map(id => ({ id, data: metricData(id) })))

// ── Timers and visibility ────────────────────────────────────────────────────

let timers: ReturnType<typeof setTimeout>[] = []
let slideTimer: ReturnType<typeof setTimeout> | undefined
let visibilityObserver: IntersectionObserver | null = null
let bandObserver: ResizeObserver | null = null
let offScreen = false
/** A replay starts a tick late; it must not arm timers for a page already gone. */
let disposed = false

function later(ms: number, run: () => void): void {
  const id = setTimeout(() => {
    timers = timers.filter(timer => timer !== id)
    run()
  }, ms)
  timers.push(id)
}

function clearSlide(): void {
  if (slideTimer !== undefined)
    clearTimeout(slideTimer)
  slideTimer = undefined
}

function clearTimers(): void {
  for (const id of timers)
    clearTimeout(id)
  timers = []
  clearSlide()
}

function prefersReducedMotion(): boolean {
  return hasWindow()
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function syncHidden(): void {
  hidden.value = offScreen || (hasDocument() && document.visibilityState === 'hidden')
}

/** Mirrors the `@container template` breakpoints; width 0 is the unmeasured first frame. */
function layoutOf(width: number): Layout {
  if (width === 0)
    return 'column'
  return width < 640 ? 'narrow' : width < 960 ? 'column' : 'wide'
}

/** How far the `lg` deck can zoom in a box this size. */
function zoomIn(width: number, height: number): number {
  return Math.min(width / DECK_SPAN, (height - DECK_CHROME) / DECK_BAND)
}

/**
 * The wide band puts the hero beside the deck or above it, whichever leaves the
 * deck more room — beside on a short, wide stage, above on a tall one — and the
 * deck zooms to fill what it got. The stage's height is a number the container
 * query cannot read, hence the class and the custom property.
 */
function stageState(width: number, height: number): { layout: Layout, split: boolean, zoom: number } {
  const layout = layoutOf(width)
  let split = false
  let zoom = 1
  if (layout === 'wide' && height > 0) {
    const inner = width - WIDE.pad * 2
    // The row over the metrics, which the hero shares with the deck or sits atop.
    const row = height - WIDE.pad * 2 - (bandHeights.metrics || WIDE.metrics) - WIDE.gap
    const beside = zoomIn((inner - WIDE.columnGap) * WIDE.deckShare, row)
    split = beside >= zoomIn(inner, row - WIDE.hero - WIDE.gap)
    const fit = split ? beside : zoomIn(inner, row - (bandHeights.hero || WIDE.hero) - WIDE.gap)
    zoom = Math.min(DECK_ZOOM_MAX, Math.max(1, fit))
  }
  return { layout, split, zoom }
}

function titleFontSize(layout: Layout, split: boolean): string {
  if (layout === 'narrow')
    return 'clamp(20px, 6.4cqi, 26px)'
  if (layout === 'wide')
    return split ? 'clamp(30px, 3.3cqi, 46px)' : 'clamp(34px, 3.9cqi, 56px)'
  return 'clamp(22px, 3.6cqi, 28px)'
}

const STAGE_BG = 'radial-gradient(110% 70% at 100% 0%, color-mix(in srgb, var(--tx-color-primary) 16%, transparent) 0%, transparent 60%), radial-gradient(90% 60% at 0% 100%, color-mix(in srgb, var(--tx-color-info) 14%, transparent) 0%, transparent 60%), var(--tx-bg-color-page)'
const SPARK_BG = 'linear-gradient(135deg, var(--tx-color-primary), var(--tx-color-danger) 50%, var(--tx-color-warning))'
const GLOW_BG = 'radial-gradient(90% 70% at 50% 0%, color-mix(in srgb, var(--tx-color-primary) 10%, transparent), transparent 70%)'
const METRIC_BG = 'linear-gradient(180deg, color-mix(in srgb, var(--tx-text-color-primary) 5%, transparent), color-mix(in srgb, var(--tx-text-color-primary) 2%, transparent))'

// ── Deck ─────────────────────────────────────────────────────────────────────

/**
 * Arms one turn. Every hold clears it and every release arms a full turn again,
 * so a card the reader paused on is never swapped out a moment after they leave.
 */
function scheduleSlide(): void {
  clearSlide()
  if (!turning.value)
    return
  slideTick.value++
  slideTimer = setTimeout(() => {
    slideTimer = undefined
    current.value = (current.value + 1) % FEATURES.length
    scheduleSlide()
  }, AUTOPLAY_MS)
}

watch(turning, scheduleSlide)

/**
 * TxCarousel3D emits `change` only from its own selection — a key, a click, a
 * drag, a dot — never when autoplay moves `v-model`. That makes it the one
 * signal that the reader moved the deck, which is when the live line speaks.
 */
function onDeckChange(_item: MotionCardItem, index: number): void {
  const feature = FEATURES[index]
  if (feature)
    announcement.value = copy.value.announce(pick(feature.title), pick(feature.line))
}

/** Any press or key inside the page ends the tour, except on the pause button and plain focus moves. */
function onReaderInput(event: PointerEvent | KeyboardEvent): void {
  if (!autoplay.value)
    return
  if ('key' in event && PASSIVE_KEYS.has(event.key))
    return
  if (event.target instanceof Element && event.target.closest('[data-autoplay-toggle]'))
    return
  autoplay.value = false
}

// ── Changelog ────────────────────────────────────────────────────────────────

function openLog(): void {
  if (logOpen.value)
    return
  logOpen.value = true
  // Only ever from a click on the trigger; nothing on a timer moves focus.
  void nextTick(() => logRef.value?.focus({ preventScroll: true }))
}

/**
 * The sheet's own ways out — the close button, the scrim, Escape — hand focus
 * back to the trigger. A click on the scrim leaves it on <body>, or on the
 * expanded overlay's panel, so it is not enough to look inside the sheet. A
 * reset only rescues focus from inside. The trigger sits in the page, which is
 * inert until this close renders; TxMotionButton's root is the <button>.
 */
function closeLog(fromSheet: boolean): void {
  if (!logOpen.value)
    return
  const focused = hasDocument() ? document.activeElement : null
  const inside = !!focused && !!logRef.value?.contains(focused)
  logOpen.value = false
  if (fromSheet || inside)
    void nextTick(() => (logTrigger.value?.$el as HTMLElement | undefined)?.focus({ preventScroll: true }))
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !logOpen.value || event.defaultPrevented)
    return
  // Consumed, so an expanded TemplateFrame stays open behind the sheet.
  event.preventDefault()
  closeLog(true)
}

// ── Timeline ─────────────────────────────────────────────────────────────────

function rollMetric(id: MetricId, startAt: number): void {
  const metric = METRICS[id]
  for (let step = 1; step <= ROLL_STEPS; step++) {
    later(startAt + (step - 1) * ROLL_MS, () => {
      const value = metric.before + (metric.after - metric.before) * step / ROLL_STEPS
      metricState[id].value = Number(value.toFixed(metric.digits))
      metricState[id].settled = step === ROLL_STEPS
    })
  }
}

/** The final frame, which reduced motion shows from the start. */
function settle(): void {
  headlineShown.value = true
  leadShown.value = true
  actionsShown.value = true
  Object.assign(metricState, seedMetrics(true))
}

function start(): void {
  if (disposed)
    return
  clearTimers()
  if (reduced.value) {
    settle()
    return
  }
  headlineKey.value++
  later(LEAD_AT, () => {
    leadShown.value = true
  })
  later(ACTIONS_AT, () => {
    actionsShown.value = true
  })
  later(HEADLINE_FALLBACK_AT, () => {
    headlineShown.value = true
  })
  METRIC_IDS.forEach((id, index) => rollMetric(id, METRICS_AT + index * METRIC_STAGGER))
  // The first turn is armed by the `turning` watcher.
  autoplay.value = true
}

function onEnter(): void {
  entered.value = true
  reduced.value = prefersReducedMotion()
  start()
}

function resetDemo(): void {
  clearTimers()
  autoplay.value = false
  current.value = 0
  leadShown.value = false
  announcement.value = ''
  Object.assign(metricState, seedMetrics(false))
  closeLog(false)
  reduced.value = prefersReducedMotion()
  if (reduced.value)
    settle()
  // A tick later, so the deck has rewound and the old run is gone before the new one starts.
  else if (entered.value)
    void nextTick(start)
}

watch(locale, resetDemo)

onMounted(() => {
  reduced.value = prefersReducedMotion()
  if (reduced.value)
    settle()
  if (!hasWindow())
    return
  document.addEventListener('visibilitychange', syncHidden)
  syncHidden()
  if (rootRef.value && 'IntersectionObserver' in window) {
    visibilityObserver = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1]
      if (!entry)
        return
      offScreen = !entry.isIntersecting || entry.intersectionRatio < 0.1
      syncHidden()
    }, { threshold: [0, 0.1] })
    visibilityObserver.observe(rootRef.value)
  }
  if (heroRef.value && metricsRef.value && 'ResizeObserver' in window) {
    const hero = heroRef.value
    const metrics = metricsRef.value
    bandObserver = new ResizeObserver(() => {
      bandHeights.hero = hero.offsetHeight
      bandHeights.metrics = metrics.offsetHeight
    })
    bandObserver.observe(hero)
    bandObserver.observe(metrics)
  }
})

onBeforeUnmount(() => {
  disposed = true
  clearTimers()
  if (hasDocument())
    document.removeEventListener('visibilitychange', syncHidden)
  visibilityObserver?.disconnect()
  visibilityObserver = null
  bandObserver?.disconnect()
  bandObserver = null
})

defineExpose({ resetDemo })
</script>

<template>
  <TemplateFrame :title="copy.frameTitle" :height="680" @enter="onEnter">
    <template #default="{ width, height }">
      <div
        ref="rootRef"
        class="relative h-full min-h-0 overflow-hidden text-[13px] text-tx-primary [color-scheme:dark] [--tx-chart-grid-line:color-mix(in_srgb,var(--tx-chart-text-primary)_20%,transparent)] [--tx-disabled-bg-color:var(--tx-fill-color-light)] [--tx-disabled-border-color:var(--tx-border-color-light)] [--tx-disabled-text-color:var(--tx-text-color-placeholder)] [--tx-skeleton-base-color:var(--tx-chart-semantic-skeleton)]"
        :style="{
          background: STAGE_BG,
          '--sc-deck-zoom': stageState(width, height).zoom.toFixed(3),
        }"
        data-theme="dark"
        @pointerdown.capture="onReaderInput"
        @keydown.capture="onReaderInput"
        @keydown="onKeydown"
      >
        <!-- Inert under the changelog, which is modal to the stage only. -->
        <div
          class="box-border grid h-full overflow-y-auto"
          :class="stageState(width, height).layout === 'narrow'
            ? 'grid-cols-[minmax(0,1fr)] grid-rows-none gap-2.5 p-3.5'
            : stageState(width, height).split
              ? 'grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)] grid-rows-[1fr_auto] gap-x-6 gap-y-3.5 p-[22px]'
              : stageState(width, height).layout === 'wide'
                ? 'grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] gap-3.5 p-[22px]'
                : 'grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] gap-2.5 p-3.5'"
          :inert="logOpen ? true : undefined"
        >
          <div
            ref="heroRef"
            class="relative grid content-center rounded-[18px]"
            :class="stageState(width, height).layout === 'narrow'
              ? 'grid-cols-[minmax(0,1fr)] gap-y-2 px-3 pb-3.5 pt-3'
              : stageState(width, height).split
                ? 'col-start-1 row-start-1 grid-cols-[minmax(0,1fr)] self-center gap-y-3 py-6 pl-4 pr-3'
                : stageState(width, height).layout === 'wide'
                  ? 'grid-cols-[minmax(0,1fr)_auto] gap-x-8 gap-y-2.5 px-[26px] pb-6 pt-[22px]'
                  : 'grid-cols-[minmax(0,1fr)_auto] gap-x-6 gap-y-1.5 px-[18px] pb-4 pt-3.5'"
          >
            <TxFlowLight variant="corners" />
            <p class="relative col-start-1 row-start-1 m-0 inline-flex items-center gap-[7px] justify-self-start rounded-full bg-[color-mix(in_srgb,var(--tx-text-color-primary)_6%,transparent)] py-[3px] pl-2 pr-2.5 text-[11.5px] font-medium leading-[1.5] text-tx-regular [box-shadow:inset_0_0_0_1px_color-mix(in_srgb,var(--tx-text-color-primary)_10%,transparent)]">
              <span
                class="h-1.5 w-1.5 rounded-full [box-shadow:0_0_8px_color-mix(in_srgb,var(--tx-color-primary)_60%,transparent)]"
                :style="{ background: SPARK_BG }"
                aria-hidden="true"
              />
              {{ copy.eyebrow }}
            </p>
            <!-- Hidden until its reveal starts. A replay requested off screen waits
                 for the headline to scroll in, and the static text must not show
                 for a frame first. A manual replay also stays requested after it
                 plays, and would run again each time the stage scrolls back in;
                 reset() clears the request. -->
            <TxMotionText
              ref="headlineRef"
              class="col-start-1 row-start-2 m-0 block font-semibold tracking-[-0.01em] text-tx-primary motion-reduce:opacity-100 [&_.tx-motion-text\_\_mask.is-line]:min-h-0"
              :class="headlineShown ? 'opacity-100' : 'opacity-0'"
              :style="{
                '--tx-motion-text-font-size': titleFontSize(stageState(width, height).layout, stageState(width, height).split),
                '--tx-motion-text-line-height': '1.2',
              }"
              tag="h2"
              variant="text-reveal"
              trigger="manual"
              :text="copy.headline"
              :locale="localeTag"
              :replay-key="headlineKey"
              @animation-start="headlineShown = true"
              @animation-complete="headlineRef?.reset()"
            />
            <p
              class="relative col-start-1 row-start-3 m-0 leading-[1.55] text-tx-subtle motion-reduce:translate-y-0 motion-reduce:opacity-100 motion-reduce:transition-none"
              :class="[
                stageState(width, height).split
                  ? 'max-w-[40ch] text-[15px]'
                  : stageState(width, height).layout === 'wide'
                    ? 'max-w-[60ch] text-[15px]'
                    : 'max-w-[52ch] text-[13.5px]',
                leadShown
                  ? 'translate-y-0 opacity-100 [transition:opacity_0.5s_ease,transform_0.6s_cubic-bezier(0.2,0.8,0.2,1)]'
                  : 'translate-y-1.5 opacity-0',
              ]"
            >
              {{ copy.lead }}
            </p>
            <div
              class="relative flex gap-2 motion-reduce:visible motion-reduce:translate-y-0 motion-reduce:opacity-100 motion-reduce:transition-none"
              :class="[
                stageState(width, height).layout === 'narrow'
                  ? 'mt-1 flex-row flex-wrap justify-self-start'
                  : stageState(width, height).split
                    ? 'mt-2 flex-row flex-wrap justify-self-start'
                    : 'col-start-2 row-span-3 row-start-1 flex-col items-stretch self-center',
                actionsShown
                  ? 'visible translate-y-0 opacity-100 [transition:opacity_0.5s_ease,transform_0.6s_cubic-bezier(0.2,0.8,0.2,1)]'
                  : 'invisible translate-y-1.5 opacity-0',
              ]"
            >
              <TxMotionButton
                ref="logTrigger"
                class="font-semibold shadow-none [--tx-fill-color-light:var(--tx-text-color-primary)] [--tx-text-color-regular:var(--tx-bg-color-page)]"
                variant="slide-arrow"
                active-icon="arrow-right"
                hover-background="var(--tx-text-color-primary)"
                :label="copy.openLog"
                aria-haspopup="dialog"
                :aria-expanded="logOpen"
                :aria-controls="logId"
                @click="openLog"
              >
                <template #icon>
                  <span class="i-carbon-catalog" />
                </template>
              </TxMotionButton>
              <TxMotionButton
                class="[--tx-fill-color-light:color-mix(in_srgb,var(--tx-text-color-primary)_8%,transparent)] [--tx-text-color-regular:var(--tx-text-color-primary)] [box-shadow:inset_0_0_0_1px_color-mix(in_srgb,var(--tx-text-color-primary)_10%,transparent)]"
                variant="rotate"
                icon="refresh"
                hover-background="color-mix(in srgb, var(--tx-text-color-primary) 14%, transparent)"
                :label="copy.replay"
                @click="resetDemo"
              />
            </div>
          </div>

          <div
            class="relative flex min-w-0 flex-col"
            :class="stageState(width, height).split ? 'col-start-2 row-start-1' : ''"
          >
            <!-- The light falls from the top edge onto the cards, away from the
                 caption. It grows with the stage on expand, which must not
                 retract it, hence collapse-on-grow off. -->
            <TxPrismGlow
              class="flex flex-1 flex-col justify-center rounded-[18px] [box-shadow:inset_0_0_0_1px_color-mix(in_srgb,var(--tx-text-color-primary)_6%,transparent)]"
              :style="{ background: GLOW_BG }"
              :active="glowOn"
              placement="top"
              :intensity="0.7"
              :duration="8"
              :collapse-on-grow="false"
            >
              <div>
                <!-- First in the tab order, as a carousel's rotation control should
                     be, and outside the hold area, so pointing at it does not pause
                     the very tour it starts. Its data flag exempts it from the
                     input capture on the root. It sits in the glow's corner, not
                     the stage's: on a tall deck the stage is centred well below it. -->
                <button
                  v-if="entered && !reduced"
                  type="button"
                  class="absolute right-2.5 top-2.5 z-[1] inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border-0 bg-[color-mix(in_srgb,var(--tx-text-color-primary)_8%,transparent)] p-0 text-xs text-tx-primary hover:bg-[color-mix(in_srgb,var(--tx-text-color-primary)_14%,transparent)] focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-2"
                  data-autoplay-toggle
                  :aria-label="autoplay ? copy.pause : copy.play"
                  @click="autoplay = !autoplay"
                >
                  <svg v-if="turning" :key="slideTick" class="pointer-events-none absolute inset-0 h-full w-full -rotate-90" viewBox="0 0 28 28" aria-hidden="true">
                    <circle
                      cx="14"
                      cy="14"
                      r="12"
                      pathLength="100"
                      fill="none"
                      stroke="currentColor"
                      stroke-opacity="0.7"
                      stroke-width="2"
                      stroke-dasharray="100"
                      stroke-dashoffset="100"
                    >
                      <animate attributeName="stroke-dashoffset" from="100" to="0" :dur="`${AUTOPLAY_MS}ms`" fill="freeze" />
                    </circle>
                  </svg>
                  <span :class="autoplay ? 'i-carbon-pause-filled' : 'i-carbon-play-filled-alt'" aria-hidden="true" />
                </button>
                <!-- The pointer holds the deck while it is over it. Focus arriving
                     on it ends the tour: a deck that turns under focus moves the
                     card the reader is on. -->
                <div
                  @pointerenter="deckHover = true"
                  @pointerleave="deckHover = false"
                  @focusin="autoplay = false"
                >
                  <TxCarousel3D
                    v-model="current"
                    class="bg-transparent pb-1.5 pt-1 text-inherit [&_.tx-carousel-3d\_\_caption]:grid [&_.tx-carousel-3d\_\_caption]:px-4 [&_.tx-carousel-3d\_\_caption]:pb-0 [&_.tx-carousel-3d\_\_caption]:pt-0.5 [&_.tx-carousel-3d\_\_caption]:font-normal [&_.tx-carousel-3d\_\_dot.is-active_span]:bg-[var(--tx-text-color-primary)] [&_.tx-carousel-3d\_\_slide]:rounded-[14px] [&_.tx-carousel-3d\_\_slide]:bg-tx-elevated [&_.tx-carousel-3d\_\_slide]:[box-shadow:0_12px_28px_rgb(0_0_0/45%)]"
                    :class="stageState(width, height).layout === 'narrow'
                      ? '[&_.tx-carousel-3d\_\_caption]:min-h-[56px]'
                      : stageState(width, height).layout === 'wide'
                        ? '[&_.tx-carousel-3d\_\_caption]:min-h-[48px] [&_.tx-carousel-3d\_\_spatial]:[zoom:var(--sc-deck-zoom,1)]'
                        : '[&_.tx-carousel-3d\_\_caption]:min-h-[40px]'"
                    variant="card-carousel"
                    :items="cards"
                    :size="layoutOf(width) === 'wide' ? 'lg' : 'md'"
                    loop
                    :controls="false"
                    :aria-label="copy.deckLabel"
                    :item-label="copy.itemLabel"
                    @change="onDeckChange"
                  >
                    <template #item="{ item, index, active }">
                      <!-- The slide is a button named by the title: only spans in here. -->
                      <span
                        class="relative box-border flex h-full flex-col items-start justify-between rounded-[inherit] text-left text-tx-on-primary after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:content-['']"
                        :class="[
                          layoutOf(width) === 'wide' ? 'p-[11px]' : 'p-[9px]',
                          active
                            ? 'after:[box-shadow:inset_0_0_0_2px_rgb(255_255_255/85%)]'
                            : 'after:[box-shadow:inset_0_0_0_1px_rgb(255_255_255/14%)]',
                        ]"
                        :style="{ background: ART[index] }"
                      >
                        <span class="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-[rgb(255_255_255/22%)] text-sm" aria-hidden="true">
                          <span :class="FEATURES[index]?.icon" />
                        </span>
                        <span
                          class="line-clamp-2 font-semibold leading-[1.25] [text-shadow:0_1px_2px_rgb(0_0_0/30%)]"
                          :class="layoutOf(width) === 'wide' ? 'text-[13px]' : 'text-xs'"
                        >{{ item.title }}</span>
                      </span>
                    </template>
                    <!-- The caption region is always aria-live, so a deck that turns
                         by itself would speak every 4 s. Its content is hidden from
                         assistive tech; the live line below speaks instead, and only
                         for the reader's own moves. -->
                    <template #caption="{ item }">
                      <Transition
                        enter-active-class="transition-[opacity,transform] duration-200 ease motion-reduce:transition-none"
                        leave-active-class="transition-[opacity,transform] duration-200 ease motion-reduce:transition-none"
                        enter-from-class="translate-y-1 opacity-0"
                        leave-to-class="-translate-y-1 opacity-0"
                      >
                        <span :key="item.id" class="col-start-1 row-start-1 flex min-w-0 flex-col items-center gap-0.5" aria-hidden="true">
                          <span class="font-semibold text-tx-primary" :class="layoutOf(width) === 'wide' ? 'text-base' : 'text-sm'">{{ item.title }}</span>
                          <span class="text-tx-subtle" :class="layoutOf(width) === 'wide' ? 'text-[13.5px]' : 'text-[12.5px]'">{{ item.description }}</span>
                        </span>
                      </Transition>
                    </template>
                  </TxCarousel3D>
                </div>
              </div>
            </TxPrismGlow>
            <p class="sr-only" aria-live="polite">
              {{ announcement }}
            </p>
          </div>

          <div
            ref="metricsRef"
            class="grid"
            :class="[
              stageState(width, height).layout === 'narrow'
                ? 'grid-cols-1 gap-2.5'
                : stageState(width, height).layout === 'wide'
                  ? 'grid-cols-3 gap-3.5'
                  : 'grid-cols-3 gap-2.5',
              stageState(width, height).split ? 'col-span-full row-start-2' : '',
            ]"
            role="group"
            :aria-label="copy.metricsLabel"
          >
            <TxMotionMetric
              v-for="card in metricCards"
              :key="card.id"
              class="rounded-[14px] border-[color-mix(in_srgb,var(--tx-text-color-primary)_8%,transparent)] text-tx-primary [--tx-mm-gap:8px] [--tx-mm-pad:12px_14px] [&_.tx-mm-header]:flex-wrap [&_.tx-mm-header]:items-center [&_.tx-mm-header]:gap-x-2 [&_.tx-mm-header]:gap-y-1 [&_.tx-mm-regions]:gap-1.5 [&_.tx-mm-regions]:text-[11.5px] [&_.tx-mm-regions]:text-tx-subtle [&_.tx-mm-regions_span]:bg-[color-mix(in_srgb,var(--tx-text-color-primary)_6%,transparent)] [&_.tx-mm-regions_span]:px-2 [&_.tx-mm-regions_span]:py-0.5 [&_.tx-mm-value_small]:text-xs [&_.tx-mm-value_small]:text-tx-success"
              :class="layoutOf(width) === 'wide' ? '[--tx-mm-number:26px]' : '[--tx-mm-number:22px]'"
              :style="{ background: METRIC_BG }"
              variant="mono-users"
              size="sm"
              :data="card.data"
              :format-value="FORMAT[card.id]"
            >
              <template #header>
                <span class="text-xs font-medium text-tx-regular">{{ card.data.title }}</span>
              </template>
              <template #avatar>
                <span class="shrink-0 whitespace-nowrap rounded-full px-[7px] py-px text-[10.5px] text-tx-muted [box-shadow:inset_0_0_0_1px_color-mix(in_srgb,var(--tx-text-color-primary)_10%,transparent)]">{{ copy.sampleTag }}</span>
              </template>
            </TxMotionMetric>
          </div>
        </div>

        <div
          class="absolute inset-0 z-[2] bg-[color-mix(in_srgb,var(--tx-bg-color-page)_60%,transparent)] transition-opacity duration-200 ease motion-reduce:transition-none"
          :class="logOpen ? 'pointer-events-auto opacity-100' : 'pointer-events-none opacity-0'"
          aria-hidden="true"
          @click="closeLog(true)"
        />
        <div
          :id="logId"
          ref="logRef"
          class="absolute z-[3] box-border flex flex-col overflow-hidden rounded-2xl bg-tx-elevated outline-none [box-shadow:0_0_0_1px_color-mix(in_srgb,var(--tx-text-color-primary)_9%,transparent),0_18px_48px_rgb(0_0_0/55%)] motion-reduce:transition-none"
          :class="[
            layoutOf(width) === 'narrow'
              ? 'inset-x-2 bottom-2 top-auto max-h-[82%] w-auto'
              : 'inset-y-2.5 right-2.5 w-[min(360px,calc(100%-20px))]',
            logOpen
              ? 'visible translate-x-0 translate-y-0 opacity-100 [transition:opacity_0.2s_ease,transform_0.26s_cubic-bezier(0.2,0.8,0.2,1),visibility_0s]'
              : layoutOf(width) === 'narrow'
                ? 'invisible translate-y-[18px] opacity-0 [transition:opacity_0.2s_ease,transform_0.26s_cubic-bezier(0.2,0.8,0.2,1),visibility_0s_linear_0.26s]'
                : 'invisible translate-x-[18px] opacity-0 [transition:opacity_0.2s_ease,transform_0.26s_cubic-bezier(0.2,0.8,0.2,1),visibility_0s_linear_0.26s]',
          ]"
          role="dialog"
          :aria-labelledby="`${logId}-title`"
          tabindex="-1"
          :inert="logOpen ? undefined : true"
        >
          <TxFlowLight variant="rim" />
          <header class="relative flex items-start gap-2.5 pb-2.5 pl-[18px] pr-3 pt-4">
            <div class="min-w-0 flex-1">
              <h3 :id="`${logId}-title`" class="m-0 text-[15px] font-semibold leading-[1.4] text-tx-primary">
                {{ copy.logTitle }}
              </h3>
              <p class="m-0 mt-0.5 text-xs text-tx-muted">
                {{ copy.logSub }}
              </p>
            </div>
            <button
              type="button"
              class="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border-0 bg-transparent p-0 text-[15px] text-tx-subtle hover:bg-[color-mix(in_srgb,var(--tx-text-color-primary)_8%,transparent)] hover:text-tx-primary focus-visible:[outline:2px_solid_var(--tx-color-primary)] focus-visible:outline-offset-1"
              :aria-label="copy.close"
              @click="closeLog(true)"
            >
              <span class="i-carbon-close" aria-hidden="true" />
            </button>
          </header>
          <div class="relative min-h-0 flex-1 overflow-y-auto px-[18px] pb-4 pt-1">
            <section v-for="group in LOG" :key="group.kind" class="mt-3.5 first:mt-0">
              <h4
                class="mb-1.5 mt-0 flex items-center gap-1.5 text-xs font-semibold tracking-[0.02em]"
                :class="group.kind === 'new' ? 'text-tx-info' : group.kind === 'improved' ? 'text-tx-brand' : 'text-tx-warning'"
              >
                <span :class="group.icon" aria-hidden="true" />
                {{ copy.kinds[group.kind] }}
              </h4>
              <ul class="m-0 grid gap-[5px] py-0 pl-[18px] pr-0 text-[12.5px] leading-[1.5] text-tx-regular [&_li::marker]:text-[color-mix(in_srgb,var(--tx-text-color-primary)_28%,transparent)]">
                <li v-for="entry in group.entries" :key="entry.en">
                  {{ pick(entry) }}
                </li>
              </ul>
            </section>
            <p class="mb-0 mt-4 text-[11.5px] text-tx-muted">
              {{ copy.logNote }}
            </p>
          </div>
        </div>
      </div>
    </template>
  </TemplateFrame>
</template>
