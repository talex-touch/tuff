<script setup lang="ts">
// DockPanel template: faithful recreation of the "Release to dock" floating /
// docked / side-by-side file project panel choreography.
//
// Mechanics:
// 1. Float -> Drag past right edge -> Release to dock:
//    Grab either the floating panel's right edge (ew-resize) or its header and
//    pull past the right edge of the workspace. Once across the threshold, the
//    chat column smoothly narrows to make room and a translucent docked ghost
//    slides into the right column underneath the elevated floating card.
//    Pulling back collapses the preview; releasing runs a spring flight from
//    the floating card's live rect straight into the docked right column.
// 2. Float <-> Dock via button (or `d` key on the template root):
//    Docking springs the floating card into the right column; undocking slides
//    the docked column away to the right while the floating card pops free.
// 3. Sit next to an open file:
//    Clicking any output row (or inline chat artifact) unfolds a middle preview
//    column between the chat and the docked panel (3-column split).
//
// Playback starts once from @enter and cancels immediately on reader input.
// Reduced motion skips timers and renders the docked + open-file showcase.
import type { IconChipTone } from '@talex-touch/tuffex/icon-chip'
import type { EdgeFusionController, FusionCardRect, FusionThemeColors } from './dock-gravity-shader'
import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { computed, defineComponent, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createEdgeFusionShader, parseCssRgb } from './dock-gravity-shader'
import TemplateFrame from './TemplateFrame.vue'

type PanelMode = 'floating' | 'docked' | 'hidden'
type DragSource = 'edge' | 'header' | 'dock-edge'
type ProjectId = 'billing' | 'board' | 'pr4821'
type OutputKind = 'doc' | 'sheet' | 'deck' | 'code'

interface Bi {
  zh: string
  en: string
}

interface OutputItem {
  id: string
  kind: OutputKind
  title: Bi
  age: Bi
  tone: IconChipTone
  icon: string
  coverTheme: 'amber' | 'emerald' | 'indigo' | 'slate'
  subtitle: Bi
  summary: Bi
  metrics: Array<{ label: Bi, pct: number, value: string }>
  notes: Bi[]
}

interface SourceItem {
  id: string
  name: Bi
  detail: Bi
  icon: string
  live?: boolean
}

interface ChatBlock {
  id: string
  role: 'user' | 'assistant'
  text: Bi
  bullets?: Bi[]
  artifactId?: string
}

interface ProjectSeed {
  id: ProjectId
  tabLabel: Bi
  topic: Bi
  tabTone: IconChipTone
  markIcon: string
  needsYou: number
  needsItems: Bi[]
  activeCount: number
  outputsTotal: number
  sourcesTotal: number
  outputs: OutputItem[]
  sources: SourceItem[]
  messages: ChatBlock[]
}

interface RectBox {
  x: number
  y: number
  w: number
  h: number
}

// Relay TemplateFrame's measured stage dimensions into script refs.
const StageSize = defineComponent({
  name: 'StageSize',
  props: {
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
  },
  emits: { resize: (_width: number, _height: number) => true },
  setup(props, { emit }) {
    watch(() => [props.width, props.height] as const, ([w, h]) => emit('resize', w, h), { immediate: true })
    return () => null
  },
})

const { locale } = useI18n()
const zh = computed(() => locale.value.startsWith('zh'))

function L(text: Bi): string {
  return zh.value ? text.zh : text.en
}

const MEMBERS = [
  { id: 'am', name: 'Arthur Monnet', bg: 'var(--tx-chart-categorical-1, #4290f0)' },
  { id: 'lq', name: 'Lin Qiao', bg: 'var(--tx-chart-categorical-3, #e8649d)' },
  { id: 'ac', name: 'Ava Chen', bg: 'var(--tx-chart-categorical-6, #d37536)' },
  { id: 'mc', name: 'Maya Cruz', bg: 'var(--tx-chart-categorical-5, #50c3b6)' },
  { id: 'tr', name: 'Tom Reed', bg: 'var(--tx-chart-categorical-4, #8d58ee)' },
] as const

const COVER_GRADIENTS: Record<OutputItem['coverTheme'], string> = {
  amber: 'radial-gradient(circle at 76% 18%, color-mix(in srgb, var(--tx-color-white) 48%, transparent), transparent 52%), linear-gradient(128deg, var(--tx-color-warning) 0%, color-mix(in srgb, var(--tx-color-warning) 82%, var(--tx-color-white)) 44%, var(--tx-status-chip-warning) 80%, color-mix(in srgb, var(--tx-status-chip-warning) 76%, var(--tx-color-black)) 100%)',
  emerald: 'radial-gradient(circle at 80% 20%, color-mix(in srgb, var(--tx-color-white) 42%, transparent), transparent 52%), linear-gradient(132deg, color-mix(in srgb, var(--tx-status-chip-success) 82%, var(--tx-color-black)) 0%, var(--tx-status-chip-success) 48%, color-mix(in srgb, var(--tx-status-chip-success) 62%, var(--tx-color-black)) 100%)',
  indigo: 'radial-gradient(circle at 78% 22%, color-mix(in srgb, var(--tx-color-white) 42%, transparent), transparent 54%), linear-gradient(132deg, var(--tx-status-chip-info) 0%, var(--tx-color-primary) 52%, color-mix(in srgb, var(--tx-status-chip-info) 62%, var(--tx-color-black)) 100%)',
  slate: 'radial-gradient(circle at 78% 20%, color-mix(in srgb, var(--tx-color-white) 30%, transparent), transparent 54%), linear-gradient(132deg, color-mix(in srgb, var(--tx-status-chip-muted) 56%, var(--tx-color-black)) 0%, color-mix(in srgb, var(--tx-status-chip-muted) 78%, var(--tx-color-black)) 54%, color-mix(in srgb, var(--tx-status-chip-muted) 40%, var(--tx-color-black)) 100%)',
}

const PROJECTS: ProjectSeed[] = [
  {
    id: 'billing',
    tabLabel: { zh: '年度计费方案', en: 'Annual billing' },
    topic: { zh: '竞品定价拆解', en: 'Competitor pricing' },
    tabTone: 'accent',
    markIcon: 'i-carbon-cube',
    needsYou: 3,
    needsItems: [
      { zh: '确认年度折扣档位（17% vs 20%）', en: 'Approve annual discount tier (17% vs 20%)' },
      { zh: '复核企业版席位阶梯文案', en: 'Review enterprise seat-tier copy' },
      { zh: '签署 Stripe 切换窗口', en: 'Sign off Stripe migration window' },
    ],
    activeCount: 5,
    outputsTotal: 22,
    sourcesTotal: 16,
    outputs: [
      {
        id: 'pricing',
        kind: 'doc',
        title: { zh: '定价拆解报告', en: 'Pricing teardown' },
        age: { zh: '1 分钟前', en: '1m' },
        tone: 'accent',
        icon: 'i-carbon-document',
        coverTheme: 'amber',
        subtitle: { zh: '年度计费 · 示例数据', en: 'Annual billing · sample data' },
        summary: {
          zh: '对比 4 家同类工具的年付折扣、席位起订门槛与免费试用转化率，建议主推 20% 年付省额并将团队版起订设为 5 席。',
          en: 'Benchmarks annual discounts, seat minimums and trial-to-paid conversion across four peers. Recommends a 20% annual savings anchor and a 5-seat team floor.',
        },
        metrics: [
          { label: { zh: '年付转化提升', en: 'Annual uplift' }, pct: 78, value: '+18.4%' },
          { label: { zh: '团队席位留存', en: 'Team retention' }, pct: 86, value: '94.2%' },
          { label: { zh: '客单价净增', en: 'Net ARPA lift' }, pct: 64, value: '+$142' },
          { label: { zh: '试用首周付费', en: 'Week-1 conversion' }, pct: 52, value: '27.6%' },
        ],
        notes: [
          { zh: '月付切年付弹窗放在第 2 次续费前 5 天触发，退订摩擦最低。', en: 'Prompting monthly-to-annual upgrades 5 days before renewal #2 showed the lowest churn.' },
          { zh: '自助开票与采购单编号需要放进结算页折叠区，避免阻断中小团队。', en: 'Keep PO numbers and invoice fields in a collapsible checkout row so self-serve teams stay fast.' },
        ],
      },
      {
        id: 'arr',
        kind: 'sheet',
        title: { zh: 'ARR 敏感度模型', en: 'ARR sensitivity' },
        age: { zh: '12 分钟前', en: '12m' },
        tone: 'green',
        icon: 'i-carbon-data-table',
        coverTheme: 'emerald',
        subtitle: { zh: '财务测算 · 示例数据', en: 'Finance model · sample data' },
        summary: {
          zh: '按 15% / 20% / 25% 三档年付折扣测算未来 4 个季度现金流与净留存影响。',
          en: 'Models cash collection and net revenue retention across 15%, 20% and 25% annual discount bands over four quarters.',
        },
        metrics: [
          { label: { zh: '15% 折扣 · 净现值', en: '15% off · NPV' }, pct: 68, value: '$1.84M' },
          { label: { zh: '20% 折扣 · 净现值', en: '20% off · NPV' }, pct: 91, value: '$2.26M' },
          { label: { zh: '25% 折扣 · 净现值', en: '25% off · NPV' }, pct: 73, value: '$1.98M' },
        ],
        notes: [
          { zh: '20% 档位在现金回笼速度与毛利率之间取得最优平衡。', en: 'The 20% band maximizes cash acceleration without eroding gross margin.' },
        ],
      },
      {
        id: 'deck',
        kind: 'deck',
        title: { zh: '定价评审幻灯片', en: 'Pricing review deck' },
        age: { zh: '2 小时前', en: '2h' },
        tone: 'orange',
        icon: 'i-carbon-presentation-file',
        coverTheme: 'indigo',
        subtitle: { zh: '12 页 · 评审稿', en: '12 slides · draft' },
        summary: {
          zh: '提炼给管理层的三页核心结论：年付激励结构、灰度节奏与老客户平滑过渡策略。',
          en: 'Distills the rollout into three executive slides: annual incentive structure, phased launch and legacy customer grandfathering.',
        },
        metrics: [
          { label: { zh: '老客户保护期', en: 'Legacy grace' }, pct: 80, value: '12 mo' },
          { label: { zh: '灰度首期流量', en: 'Initial rollout' }, pct: 35, value: '25%' },
          { label: { zh: '结算页改动量', en: 'Checkout scope' }, pct: 48, value: '4 views' },
        ],
        notes: [
          { zh: '已附上常见问答与客服迁移话术模板。', en: 'Includes FAQ copy and support handoff macros for billing migrations.' },
        ],
      },
    ],
    sources: [
      { id: 'slack', name: { zh: '#billing-launch', en: '#billing-launch' }, detail: { zh: '14 条最新讨论', en: '14 recent threads' }, icon: 'i-carbon-logo-slack' },
      { id: 'web', name: { zh: '竞品定价页监控', en: 'Competitor pricing feed' }, detail: { zh: '每小时同步', en: 'Hourly sync' }, icon: 'i-carbon-earth-filled', live: true },
    ],
    messages: [
      {
        id: 'm1',
        role: 'user',
        text: {
          zh: '把四家竞品的年度计费折扣和席位门槛整理成拆解报告，并测算 20% 年付折扣对 Q3 现金流的影响。',
          en: 'Compare annual billing discounts and seat floors across our four closest peers, and model how a 20% annual discount shifts Q3 cash flow.',
        },
      },
      {
        id: 'm2',
        role: 'assistant',
        text: {
          zh: '已同步最新的公开定价页与内部续费样本，生成了定价拆解报告和敏感度测算。三个关键结论：',
          en: 'Synced the latest public pricing pages with internal renewal cohorts and drafted the teardown and sensitivity sheet. Three takeaways:',
        },
        bullets: [
          { zh: '头部团队工具普遍以「省 2 个月（约 17%–20%）」作为年付默认开关。', en: 'Leading workspace tools default the toggle to annual with a “2 months free” (17–20%) anchor.' },
          { zh: '20% 折扣档位预计拉动首季预收现金流 +18.4%，且 12 个月留存高于月付 11 个百分点。', en: 'The 20% tier lifts upfront cash by ~18.4% while holding 12-month retention 11 pts above monthly.' },
          { zh: '建议先对新建团队放量 25%，老客户维持原价 12 个月过渡期。', en: 'Roll out to 25% of new workspaces first and grandfather existing accounts for 12 months.' },
        ],
        artifactId: 'pricing',
      },
      {
        id: 'm3',
        role: 'assistant',
        text: {
          zh: '敏感度模型也已更新到 Outputs，右侧面板里可直接点开并排核对。',
          en: 'The sensitivity workbook is ready under Outputs — open it from the project panel to inspect side by side.',
        },
        artifactId: 'arr',
      },
    ],
  },
  {
    id: 'board',
    tabLabel: { zh: 'Q4 董事会汇报', en: 'Q4 board deck' },
    topic: { zh: '增长与留存复盘', en: 'Growth & retention' },
    tabTone: 'orange',
    markIcon: 'i-carbon-grid',
    needsYou: 2,
    needsItems: [
      { zh: '核对 Q4 净留存率口径注释', en: 'Verify Q4 NRR footnote definition' },
      { zh: '补充亚太区渠道增长图表', en: 'Add APAC channel breakdown slide' },
    ],
    activeCount: 4,
    outputsTotal: 14,
    sourcesTotal: 9,
    outputs: [
      {
        id: 'q4-memo',
        kind: 'doc',
        title: { zh: '董事会执行摘要', en: 'Board memo' },
        age: { zh: '4 分钟前', en: '4m' },
        tone: 'accent',
        icon: 'i-carbon-document',
        coverTheme: 'indigo',
        subtitle: { zh: 'Q4 汇报 · 示例数据', en: 'Q4 board · sample data' },
        summary: {
          zh: '汇总季度 ARR 增速、研发人效与企业版 pipeline 转化，重点说明下季度 AI 工作流投入配比。',
          en: 'Summarizes quarterly ARR velocity, R&D efficiency and enterprise pipeline conversion ahead of next quarter’s AI workflow allocation.',
        },
        metrics: [
          { label: { zh: '净收入留存 NRR', en: 'Net retention (NRR)' }, pct: 88, value: '124%' },
          { label: { zh: '企业版占比', en: 'Enterprise mix' }, pct: 62, value: '41%' },
          { label: { zh: '毛利率', en: 'Gross margin' }, pct: 81, value: '81.5%' },
        ],
        notes: [
          { zh: '所有指标已标注为示例口径，附带同比拆解表。', en: 'All figures are sample data with YoY variance notes attached.' },
        ],
      },
      {
        id: 'q4-slides',
        kind: 'deck',
        title: { zh: 'Q4 核心指标演示稿', en: 'Q4 KPI slides' },
        age: { zh: '28 分钟前', en: '28m' },
        tone: 'orange',
        icon: 'i-carbon-presentation-file',
        coverTheme: 'amber',
        subtitle: { zh: '18 页 · 待定稿', en: '18 slides · in review' },
        summary: {
          zh: '包含季度瀑布图、留存分群矩阵与 2027 路线图里程碑。',
          en: 'Covers ARR waterfall, cohort retention matrix and 2027 roadmap milestones.',
        },
        metrics: [
          { label: { zh: '活跃工作区周增', en: 'Weekly active teams' }, pct: 74, value: '+14%' },
          { label: { zh: '线索赢单周期', en: 'Sales cycle' }, pct: 58, value: '26d' },
        ],
        notes: [
          { zh: '财务团队已复核第 4–9 页数据。', en: 'Finance signed off on slides 4 through 9.' },
        ],
      },
    ],
    sources: [
      { id: 'board-slack', name: { zh: '#exec-q4-prep', en: '#exec-q4-prep' }, detail: { zh: '9 条评审意见', en: '9 review notes' }, icon: 'i-carbon-logo-slack' },
      { id: 'board-bi', name: { zh: '财务指标仓', en: 'Metrics warehouse' }, detail: { zh: '实时同步', en: 'Live sync' }, icon: 'i-carbon-earth-filled', live: true },
    ],
    messages: [
      {
        id: 'b1',
        role: 'user',
        text: {
          zh: '帮我把 Q4 留存分群和企业版增速压成一页执行摘要，方便董事会开场前 5 分钟快速通读。',
          en: 'Distill Q4 cohort retention and enterprise growth into a one-page executive memo for the opening five minutes of the board review.',
        },
      },
      {
        id: 'b2',
        role: 'assistant',
        text: {
          zh: '执行摘要已整理完成，净收入留存维持在 124%（示例数据），企业版新签占比连续三个季度上行。',
          en: 'Drafted the executive memo: NRR holds at 124% (sample data) with enterprise share climbing for the third straight quarter.',
        },
        artifactId: 'q4-memo',
      },
    ],
  },
  {
    id: 'pr4821',
    tabLabel: { zh: 'PR #4821', en: 'PR #4821' },
    topic: { zh: '停靠面板手势重构', en: 'Dock gesture refactor' },
    tabTone: 'neutral',
    markIcon: 'i-carbon-branch',
    needsYou: 1,
    needsItems: [
      { zh: '审阅窄容器下的回退断点', en: 'Review narrow-container fallback breakpoint' },
    ],
    activeCount: 3,
    outputsTotal: 8,
    sourcesTotal: 6,
    outputs: [
      {
        id: 'pr-diff',
        kind: 'code',
        title: { zh: '弹簧停靠状态机 diff', en: 'Spring dock state diff' },
        age: { zh: '6 分钟前', en: '6m' },
        tone: 'ink',
        icon: 'i-carbon-code',
        coverTheme: 'slate',
        subtitle: { zh: '+248 / -94 · 3 个文件', en: '+248 / -94 · 3 files' },
        summary: {
          zh: '统一右边缘拖拽停靠与点击切换的弹簧积分器，支持飞行途中打断与 reduced-motion 瞬时切换。',
          en: 'Unifies edge-drag docking and button transitions onto one spring integrator with mid-flight interruption and instant reduced-motion fallback.',
        },
        metrics: [
          { label: { zh: '主线程帧预算命中', en: '60fps frame hit rate' }, pct: 97, value: '99.2%' },
          { label: { zh: '状态机单测覆盖', en: 'State tests passing' }, pct: 100, value: '24/24' },
        ],
        notes: [
          { zh: '通过 setPointerCapture 保证指针越过视口右边界后仍能稳定捕获释放事件。', en: 'Uses setPointerCapture so drags crossing outside the viewport edge still settle reliably.' },
        ],
      },
    ],
    sources: [
      { id: 'gh', name: { zh: 'talex-touch/tuffex', en: 'talex-touch/tuffex' }, detail: { zh: 'CI 全绿', en: 'Checks passing' }, icon: 'i-carbon-logo-github', live: true },
    ],
    messages: [
      {
        id: 'p1',
        role: 'user',
        text: {
          zh: '检查一下越界拖拽停靠的滞回区间，防止指针在边界附近轻微抖动时幽灵列反复闪烁。',
          en: 'Audit the hysteresis band on the edge-dock gesture so tiny pointer jitters near the border never flicker the ghost column.',
        },
      },
      {
        id: 'p2',
        role: 'assistant',
        text: {
          zh: '已把触发线和退出线拆成 28px 滞回带，并在指针捕获丢失时回退到最近稳定态。完整 diff 已放进 Outputs。',
          en: 'Split enter and exit thresholds into a 28px hysteresis band and added pointercancel recovery. Full diff is in Outputs.',
        },
        artifactId: 'pr-diff',
      },
    ],
  },
]

const copy = computed(() => zh.value
  ? {
      frameTitle: 'DockPanel 悬浮停靠面板',
      assistant: '助手',
      replay: '重放演示',
      hintFloat: '拖右边缘越界停靠',
      hintArmed: '松手即停靠右栏',
      hintDocked: '已停靠 · 点输出并排预览',
      togglePanel: '切换项目面板',
      openFiles: '打开最近输出',
      searchOutputs: '筛选输出与来源',
      searchPlaceholder: '搜索输出或来源…',
      dockPanel: '停靠到右侧栏',
      floatPanel: '恢复为悬浮面板',
      needsYou: '待你确认',
      activeTasks: '正在推进',
      members: '协作成员',
      outputs: '输出产物',
      sources: '数据源',
      live: '实时',
      openPreview: '并排预览',
      closeFile: '关闭预览',
      share: '分享链接',
      download: '导出文档',
      more: '更多操作',
      sharedToast: (name: string) => `已复制「${name}」预览链接`,
      exportedToast: (name: string) => `已导出「${name}」（示例数据）`,
      dockedAnnounce: '项目面板已停靠到右侧栏',
      floatedAnnounce: '项目面板已恢复为悬浮状态',
      openedAnnounce: (name: string) => `已并排打开「${name}」`,
      closedAnnounce: '已关闭并排预览',
      promptPlaceholder: '向助手继续追问，或输入 / 引用输出…',
      send: '发送',
      sampleReply: '已把你的追问记录到当前项目线程，相关指标会在下一次同步更新。',
      dragEdgeAria: '向右拖过窗口边缘以停靠面板',
      dockEdgeAria: '向左拖出以恢复悬浮面板',
      releaseToDock: '松手停靠',
      noMatches: '没有匹配的输出或来源',
      pendingCleared: '全部待办已确认',
    }
  : {
      frameTitle: 'Dock Panel',
      assistant: 'Assistant',
      replay: 'Replay',
      hintFloat: 'Drag right edge past border to dock',
      hintArmed: 'Release to dock',
      hintDocked: 'Docked · click an output to split',
      togglePanel: 'Toggle project panel',
      openFiles: 'Open latest output',
      searchOutputs: 'Filter outputs and sources',
      searchPlaceholder: 'Filter outputs or sources…',
      dockPanel: 'Dock to right column',
      floatPanel: 'Float panel',
      needsYou: 'Needs you',
      activeTasks: 'Running',
      members: 'Collaborators',
      outputs: 'Outputs',
      sources: 'Sources',
      live: 'Live',
      openPreview: 'Open side by side',
      closeFile: 'Close preview',
      share: 'Copy link',
      download: 'Export file',
      more: 'More actions',
      sharedToast: (name: string) => `Copied preview link for “${name}”`,
      exportedToast: (name: string) => `Exported “${name}” (sample data)`,
      dockedAnnounce: 'Project panel docked to the right column.',
      floatedAnnounce: 'Project panel floating.',
      openedAnnounce: (name: string) => `Opened “${name}” side by side.`,
      closedAnnounce: 'Closed file preview.',
      promptPlaceholder: 'Ask a follow-up or press / to reference an output…',
      send: 'Send',
      sampleReply: 'Logged your follow-up in this project thread — metrics will refresh on the next sync.',
      dragEdgeAria: 'Drag right past the window edge to dock the panel',
      dockEdgeAria: 'Drag inward to undock the panel',
      releaseToDock: 'Release to dock',
      noMatches: 'No matching outputs or sources',
      pendingCleared: 'All items reviewed',
    })

// ── State ────────────────────────────────────────────────────────────────────

const stageWidth = ref(782)
const stageHeight = ref(600)
const activeProjectId = ref<ProjectId>('billing')
const panelMode = ref<PanelMode>('floating')
const openFileId = ref<string | null>(null)
const searchOpen = ref(false)
const searchQuery = ref('')
const needsExpanded = ref(false)
const resolvedNeeds = reactive<Record<string, boolean>>({})
const draft = ref('')
const extraMessages = reactive<Record<ProjectId, ChatBlock[]>>({
  billing: [],
  board: [],
  pr4821: [],
})

const workspaceRef = ref<HTMLElement | null>(null)
const floatCardRef = ref<HTMLElement | null>(null)
const dockSlotRef = ref<HTMLElement | null>(null)
const wellCanvasRef = ref<HTMLCanvasElement | null>(null)
const themeProbeRef = ref<HTMLElement | null>(null)
const liveText = ref('')

const toast = reactive({ open: false, text: '' })
const toastHover = ref(false)
const toastFocus = ref(false)
let toastTimer: ReturnType<typeof setTimeout> | undefined

// Drag & spring flight state
const isDragging = ref(false)
const dragSource = ref<DragSource | null>(null)
const dockPreviewArmed = ref(false)
const dragOffset = reactive({ x: 0, y: 0 })
/** Resting user-adjusted floating offset (when dragged freely via header). */
const floatRestOffset = reactive({ x: 0, y: 0 })

// Dynamic Island SDF liquid fusion state: when the dragged panel comes within
// FUSION_RADIUS of the right wall, the floating surface seamlessly hands off to
// the unified WebGL SDF metaball bridge and gains elastic jelly recoil.
const FUSION_RADIUS = 132
const BRIDGE_SNAP_GAP = 54
const fusionStrength = ref(0)
const fusionSurfaceActive = ref(false)
const fusionShaderReady = ref(false)
const bridgeConnected = ref(false)
const jelly = reactive({ sx: 1, sy: 1, skewY: 0 })

// Flight overlay: when settling from floating -> docked, we animate the exact
// floating card geometry smoothly into the docked column rect using a spring.
const settlingToDock = ref(false)
const flightStyle = reactive({
  x: 0,
  y: 0,
  w: 280,
  h: 390,
  radius: 14,
  shadow: 1,
})

// Undock animation beat: lets the floating card pop smoothly out while the
// docked column slides away rightward.
const undockEntering = ref(false)
const dockClosingSnapshot = ref(false)

// Scripted demo playback & decorative ghost pointer
const entered = ref(false)
const playbackActive = ref(false)
const ghostCursor = reactive({
  visible: false,
  x: 0,
  y: 0,
  kind: 'pointer' as 'pointer' | 'resize' | 'press',
})

let timers: Array<ReturnType<typeof setTimeout>> = []
let springRaf: number | null = null
let jellyRaf: number | null = null
let jellyVel = { vx: 0, vy: 0, lastTs: 0 }
let fusionShader: EdgeFusionController | null = null
let themeObserver: MutationObserver | null = null
let dragPointerId: number | null = null
let dragStart = { x: 0, y: 0, restX: 0, restY: 0, lastX: 0, lastY: 0, lastT: 0, vx: 0, vy: 0 }
let dragCaptureEl: HTMLElement | null = null

const project = computed(() => PROJECTS.find(p => p.id === activeProjectId.value) ?? PROJECTS[0]!)

const isNarrow = computed(() => stageWidth.value > 0 && stageWidth.value < 640)
const isWide = computed(() => stageWidth.value >= 960)

/** Width of the docked right column, scaled smoothly to the stage band. */
const dockColumnWidth = computed(() => {
  if (isNarrow.value)
    return Math.min(228, Math.max(196, Math.round(stageWidth.value * 0.46)))
  if (isWide.value)
    return 296
  return 252
})

/** Width of the floating card. */
const floatCardWidth = computed(() => {
  if (isNarrow.value)
    return Math.min(264, Math.max(216, stageWidth.value - 28))
  if (isWide.value)
    return 288
  return 264
})

/** Width of the open file preview column when sitting beside chat/panel. */
const fileColumnWidth = computed(() => {
  if (isNarrow.value)
    return 0 // overlays chat on narrow stages
  if (isWide.value)
    return 372
  return 268
})

const dockSlotOpen = computed(() =>
  panelMode.value === 'docked'
  || (panelMode.value === 'floating' && dockPreviewArmed.value)
  || settlingToDock.value,
)

const activeFile = computed<OutputItem | null>(() => {
  if (!openFileId.value)
    return null
  return project.value.outputs.find(o => o.id === openFileId.value) ?? null
})

const filteredOutputs = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q)
    return project.value.outputs
  return project.value.outputs.filter(item =>
    item.title.zh.toLowerCase().includes(q)
    || item.title.en.toLowerCase().includes(q),
  )
})

const filteredSources = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q)
    return project.value.sources
  return project.value.sources.filter(item =>
    item.name.zh.toLowerCase().includes(q)
    || item.name.en.toLowerCase().includes(q),
  )
})

const remainingNeeds = computed(() => {
  const p = project.value
  const doneCount = p.needsItems.filter((_, idx) => resolvedNeeds[`${p.id}:${idx}`]).length
  return Math.max(0, p.needsYou - doneCount)
})

const allMessages = computed(() => [
  ...project.value.messages,
  ...extraMessages[project.value.id],
])

const statusHintText = computed(() => {
  if (dockPreviewArmed.value)
    return copy.value.hintArmed
  if (panelMode.value === 'docked')
    return copy.value.hintDocked
  return copy.value.hintFloat
})

// ── Motion helpers ───────────────────────────────────────────────────────────

function prefersReducedMotion(): boolean {
  return hasWindow() && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function rubberBand(delta: number, limit: number): number {
  const sign = delta < 0 ? -1 : 1
  const abs = Math.abs(delta)
  return sign * (limit * abs) / (abs + limit)
}

function clearTimers() {
  for (const id of timers)
    clearTimeout(id)
  timers = []
}

function schedule(fn: () => void, ms: number) {
  timers.push(setTimeout(fn, ms))
}

function stopSpring() {
  if (springRaf !== null) {
    cancelAnimationFrame(springRaf)
    springRaf = null
  }
}

function stopJelly() {
  if (jellyRaf !== null) {
    cancelAnimationFrame(jellyRaf)
    jellyRaf = null
  }
}

function resetJelly() {
  stopJelly()
  jelly.sx = 1
  jelly.sy = 1
  jelly.skewY = 0
  jellyVel = { vx: 0, vy: 0, lastTs: 0 }
}

/** Underdamped Dynamic Island jelly spring for snap-on / snap-off tactile recoil. */
function kickJelly(dvx: number, dvy: number) {
  if (prefersReducedMotion())
    return
  jellyVel.vx += dvx
  jellyVel.vy += dvy
  if (jellyRaf !== null)
    return
  jellyVel.lastTs = performance.now()
  const step = (now: number) => {
    const dt = Math.min(0.032, Math.max(0.004, (now - jellyVel.lastTs) / 1000))
    jellyVel.lastTs = now
    const stiffness = 460
    const damping = 21
    const ax = (1 - jelly.sx) * stiffness - jellyVel.vx * damping
    const ay = (1 - jelly.sy) * stiffness - jellyVel.vy * damping
    jellyVel.vx += ax * dt
    jellyVel.vy += ay * dt
    jelly.sx += jellyVel.vx * dt
    jelly.sy += jellyVel.vy * dt
    jelly.skewY *= Math.exp(-14 * dt)

    if (
      Math.abs(1 - jelly.sx) < 0.0008
      && Math.abs(1 - jelly.sy) < 0.0008
      && Math.abs(jellyVel.vx) < 0.01
      && Math.abs(jellyVel.vy) < 0.01
      && Math.abs(jelly.skewY) < 0.02
    ) {
      jelly.sx = 1
      jelly.sy = 1
      jelly.skewY = 0
      jellyRaf = null
      return
    }
    jellyRaf = requestAnimationFrame(step)
  }
  jellyRaf = requestAnimationFrame(step)
}

function readFusionTheme(): FusionThemeColors {
  if (!hasDocument() || !hasWindow()) {
    return {
      dark: false,
      surface: [1, 1, 1],
      border: [0.89, 0.91, 0.93],
      wall: [1, 1, 1],
    }
  }
  const root = document.documentElement
  const dark = root.classList.contains('dark') || root.getAttribute('data-theme') === 'dark'
  const probe = themeProbeRef.value
  const cs = probe ? getComputedStyle(probe) : null
  const fallbackSurf: [number, number, number] = dark ? [0.114, 0.118, 0.122] : [1, 1, 1]
  const fallbackBorder: [number, number, number] = dark ? [0.255, 0.259, 0.267] : [0.894, 0.906, 0.929]
  const fallbackWall: [number, number, number] = dark ? [0.078, 0.078, 0.078] : [1, 1, 1]
  return {
    dark,
    surface: cs ? parseCssRgb(cs.backgroundColor, fallbackSurf) : fallbackSurf,
    border: cs ? parseCssRgb(cs.borderTopColor, fallbackBorder) : fallbackBorder,
    wall: cs ? parseCssRgb(cs.color, fallbackWall) : fallbackWall,
  }
}

function syncShaderSize() {
  if (!fusionShader)
    return
  const ws = getWorkspaceRect()
  fusionShader.resize(Math.max(240, Math.round(ws.w)), Math.max(240, Math.round(ws.h)))
}

function measureCardRect(radius = 14): FusionCardRect {
  const ws = getWorkspaceRect()
  const cardEl = floatCardRef.value
  if (cardEl) {
    const cr = cardEl.getBoundingClientRect()
    return {
      x: cr.left - ws.x,
      y: cr.top - ws.y,
      w: cr.width,
      h: cr.height,
      radius,
    }
  }
  const rest = getRestingFloatRect()
  return {
    x: rest.x + dragOffset.x,
    y: rest.y + dragOffset.y,
    w: rest.w,
    h: rest.h,
    radius,
  }
}

function hideFusion(immediate = true) {
  fusionStrength.value = 0
  fusionSurfaceActive.value = false
  bridgeConnected.value = false
  fusionShader?.hide(immediate)
}

function syncFusionFrame(customCard?: FusionCardRect, customGap?: number, forceArmed?: boolean) {
  const ws = getWorkspaceRect()
  const card = customCard ?? measureCardRect(14)
  const gap = typeof customGap === 'number' ? customGap : ws.w - (card.x + card.w)
  const armed = forceArmed ?? dockPreviewArmed.value
  const withinZone = armed || gap < FUSION_RADIUS

  if (!withinZone || prefersReducedMotion()) {
    if (bridgeConnected.value) {
      bridgeConnected.value = false
      kickJelly(-0.32, 0.22)
    }
    fusionStrength.value = 0
    fusionSurfaceActive.value = false
    fusionShader?.hide(true)
    return
  }

  const prox = Math.max(0, Math.min(1, 1 - Math.max(0, gap) / FUSION_RADIUS))
  fusionStrength.value = armed ? 1 : prox

  // Dynamic Island snap-on / snap-off jelly impulse across the liquid bridge contact line
  const nowConnected = armed || gap <= BRIDGE_SNAP_GAP
  if (nowConnected !== bridgeConnected.value) {
    bridgeConnected.value = nowConnected
    if (nowConnected)
      kickJelly(0.28, -0.18)
    else
      kickJelly(-0.34, 0.22)
    fusionShader?.triggerSnapRecoil()
  }

  if (fusionShader && fusionShaderReady.value) {
    fusionSurfaceActive.value = true
    fusionShader.update({
      active: true,
      card,
      gap,
      armed,
      strength: fusionStrength.value,
      theme: readFusionTheme(),
    })
  }
}

function syncShaderTheme() {
  if (!fusionShader || !fusionSurfaceActive.value)
    return
  syncFusionFrame()
}

function cancelPlayback() {
  if (!playbackActive.value)
    return
  playbackActive.value = false
  clearTimers()
  ghostCursor.visible = false
  if (!isDragging.value) {
    hideFusion(true)
    resetJelly()
  }
}

function onStageResize(w: number, h: number) {
  if (w > 0)
    stageWidth.value = w
  if (h > 0)
    stageHeight.value = h
  nextTick(syncShaderSize)
}

function getWorkspaceRect(): RectBox {
  const el = workspaceRef.value
  if (!el)
    return { x: 0, y: 0, w: Math.max(320, stageWidth.value), h: Math.max(360, stageHeight.value - 44) }
  const r = el.getBoundingClientRect()
  return { x: r.left, y: r.top, w: r.width, h: r.height }
}

/** Natural resting rect of the floating card relative to `.dp-workspace`. */
function getRestingFloatRect(): RectBox {
  const ws = getWorkspaceRect()
  const w = floatCardWidth.value
  const cardEl = floatCardRef.value
  const h = cardEl ? cardEl.offsetHeight : Math.min(392, ws.h - 72)
  const baseRight = 14
  const baseTop = 52
  const maxShiftLeft = Math.max(0, ws.w - w - baseRight - 14)
  const clampedX = Math.max(-maxShiftLeft, Math.min(28, floatRestOffset.x))
  const maxShiftDown = Math.max(0, ws.h - h - baseTop - 12)
  const clampedY = Math.max(-16, Math.min(maxShiftDown, floatRestOffset.y))
  return {
    x: ws.w - baseRight - w + clampedX,
    y: baseTop + clampedY,
    w,
    h,
  }
}

/** Computed transform style for the floating panel during rest, drag, or dock flight. */
const floatingCardStyle = computed(() => {
  if (settlingToDock.value) {
    return {
      left: `${flightStyle.x}px`,
      top: `${flightStyle.y}px`,
      width: `${flightStyle.w}px`,
      height: `${flightStyle.h}px`,
      borderRadius: `${flightStyle.radius}px`,
      '--dp-shadow-strength': flightStyle.shadow.toFixed(3),
      transform: 'translate3d(0, 0, 0)',
    }
  }
  const tx = floatRestOffset.x + dragOffset.x
  const ty = floatRestOffset.y + dragOffset.y
  const pull = fusionStrength.value
  const sx = jelly.sx + pull * 0.014
  const sy = jelly.sy - pull * 0.008
  const hasElastic = Math.abs(1 - sx) > 0.001 || Math.abs(1 - sy) > 0.001 || Math.abs(jelly.skewY) > 0.02
  const elasticPart = hasElastic
    ? ` scale3d(${sx.toFixed(4)}, ${sy.toFixed(4)}, 1) skewY(${jelly.skewY.toFixed(3)}deg)`
    : ''
  // In non-WebGL fallback mode, gently soften right corners as it approaches the edge
  const rightRadius = !fusionSurfaceActive.value && pull > 0.25
    ? `${Math.max(4, Math.round(14 - (pull - 0.25) * 13))}px`
    : '14px'
  return {
    width: `${floatCardWidth.value}px`,
    borderTopRightRadius: rightRadius,
    borderBottomRightRadius: rightRadius,
    transform: `translate3d(${tx}px, ${ty}px, 0)${elasticPart}`,
  }
})

// ── Spring flights ───────────────────────────────────────────────────────────

/**
 * Animates the floating card cleanly into the right docked column rect using a
 * lightly-damped spring (no wobble, snappy tactile settle). Preserves horizontal
 * release velocity so flicks feel immediate.
 */
function commitDockWithSpring(initialVx = 0) {
  stopSpring()
  resetJelly()
  if (prefersReducedMotion()) {
    hideFusion(true)
    dockPreviewArmed.value = false
    settlingToDock.value = false
    dragOffset.x = 0
    dragOffset.y = 0
    floatRestOffset.x = 0
    floatRestOffset.y = 0
    panelMode.value = 'docked'
    liveText.value = copy.value.dockedAnnounce
    return
  }

  const ws = getWorkspaceRect()
  const cardEl = floatCardRef.value
  let start: RectBox
  if (cardEl) {
    const cr = cardEl.getBoundingClientRect()
    start = {
      x: cr.left - ws.x,
      y: cr.top - ws.y,
      w: cr.width,
      h: cr.height,
    }
  }
  else {
    start = getRestingFloatRect()
  }

  const targetW = dockColumnWidth.value
  const target: RectBox = {
    x: ws.w - targetW,
    y: 0,
    w: targetW,
    h: ws.h,
  }

  // Hand off from CSS transform positioning to explicit rect flight
  flightStyle.x = start.x
  flightStyle.y = start.y
  flightStyle.w = start.w
  flightStyle.h = start.h
  flightStyle.radius = 14
  flightStyle.shadow = 1
  settlingToDock.value = true
  dockPreviewArmed.value = true
  dragOffset.x = 0
  dragOffset.y = 0
  floatRestOffset.x = 0
  floatRestOffset.y = 0

  // Spring parameters tuned to match the crisp ~290ms settle of @Obvious
  const stiffness = 480
  const damping = 40
  const state = {
    x: start.x,
    y: start.y,
    w: start.w,
    h: start.h,
    p: 0,
    vx: Math.max(-420, Math.min(720, initialVx)),
    vy: 0,
    vw: 0,
    vh: 0,
    vp: 0,
  }

  const startTs = performance.now()
  let lastTs = startTs

  const step = (now: number) => {
    const dt = Math.min(0.032, Math.max(0.004, (now - lastTs) / 1000))
    lastTs = now

    const integrate = (cur: number, dst: number, vel: number) => {
      const acc = (dst - cur) * stiffness - vel * damping
      const nextVel = vel + acc * dt
      const nextCur = cur + nextVel * dt
      return [nextCur, nextVel] as const
    }

    ;[state.x, state.vx] = integrate(state.x, target.x, state.vx)
    ;[state.y, state.vy] = integrate(state.y, target.y, state.vy)
    ;[state.w, state.vw] = integrate(state.w, target.w, state.vw)
    ;[state.h, state.vh] = integrate(state.h, target.h, state.vh)
    ;[state.p, state.vp] = integrate(state.p, 1, state.vp)

    const pClamped = Math.max(0, Math.min(1, state.p))
    flightStyle.x = state.x
    flightStyle.y = state.y
    flightStyle.w = Math.max(160, state.w)
    flightStyle.h = Math.max(160, state.h)
    flightStyle.radius = Math.max(0, 14 * (1 - pClamped))
    flightStyle.shadow = Math.max(0, 1 - pClamped * 1.15)

    // Keep the Dynamic Island SDF surface seamlessly fusing during the settle flight
    if (fusionShader && fusionShaderReady.value) {
      syncFusionFrame(
        {
          x: flightStyle.x,
          y: flightStyle.y,
          w: flightStyle.w,
          h: flightStyle.h,
          radius: flightStyle.radius,
        },
        Math.max(0, ws.w - (flightStyle.x + flightStyle.w)),
        true,
      )
    }

    const done = (now - startTs) >= 420
      || (Math.abs(state.x - target.x) < 0.8
        && Math.abs(state.y - target.y) < 0.8
        && Math.abs(state.w - target.w) < 0.8
        && Math.abs(state.h - target.h) < 0.8
        && Math.abs(state.vx) < 12
        && Math.abs(state.vy) < 12)

    if (done) {
      springRaf = null
      settlingToDock.value = false
      dockPreviewArmed.value = false
      hideFusion(true)
      panelMode.value = 'docked'
      liveText.value = copy.value.dockedAnnounce
      return
    }
    springRaf = requestAnimationFrame(step)
  }

  springRaf = requestAnimationFrame(step)
}

/** Springs the floating card cleanly back when a drag is released without docking. */
function snapBackDrag(toZeroRest = false) {
  stopSpring()
  dockPreviewArmed.value = false

  if (prefersReducedMotion()) {
    dragOffset.x = 0
    dragOffset.y = 0
    if (toZeroRest) {
      floatRestOffset.x = 0
      floatRestOffset.y = 0
    }
    return
  }

  const targetRestX = toZeroRest ? 0 : floatRestOffset.x
  const targetRestY = toZeroRest ? 0 : floatRestOffset.y
  const curX = floatRestOffset.x + dragOffset.x
  const curY = floatRestOffset.y + dragOffset.y
  floatRestOffset.x = targetRestX
  floatRestOffset.y = targetRestY
  dragOffset.x = curX - targetRestX
  dragOffset.y = curY - targetRestY

  const stiffness = 380
  const damping = 32
  let vx = 0
  let vy = 0
  let lastTs = performance.now()

  const step = (now: number) => {
    const dt = Math.min(0.032, Math.max(0.004, (now - lastTs) / 1000))
    lastTs = now
    const ax = -dragOffset.x * stiffness - vx * damping
    const ay = -dragOffset.y * stiffness - vy * damping
    vx += ax * dt
    vy += ay * dt
    dragOffset.x += vx * dt
    dragOffset.y += vy * dt

    if (Math.abs(dragOffset.x) < 0.3 && Math.abs(dragOffset.y) < 0.3 && Math.abs(vx) < 2 && Math.abs(vy) < 2) {
      dragOffset.x = 0
      dragOffset.y = 0
      springRaf = null
      return
    }
    springRaf = requestAnimationFrame(step)
  }

  springRaf = requestAnimationFrame(step)
}

/** Transitions docked -> floating: docked column retracts right while card pops free. */
function undockToFloat(initialShiftX = 0) {
  stopSpring()
  settlingToDock.value = false
  dockPreviewArmed.value = false
  floatRestOffset.x = initialShiftX
  floatRestOffset.y = 0
  dragOffset.x = 0
  dragOffset.y = 0

  if (prefersReducedMotion()) {
    panelMode.value = 'floating'
    liveText.value = copy.value.floatedAnnounce
    return
  }

  dockClosingSnapshot.value = true
  undockEntering.value = true
  panelMode.value = 'floating'
  liveText.value = copy.value.floatedAnnounce

  schedule(() => {
    undockEntering.value = false
  }, 360)
  schedule(() => {
    dockClosingSnapshot.value = false
  }, 360)
}

function toggleDockMode() {
  cancelPlayback()
  if (panelMode.value === 'docked') {
    undockToFloat()
  }
  else {
    if (panelMode.value === 'hidden')
      panelMode.value = 'floating'
    nextTick(() => commitDockWithSpring(180))
  }
}

function togglePanelVisible() {
  cancelPlayback()
  stopSpring()
  settlingToDock.value = false
  dockPreviewArmed.value = false
  if (panelMode.value === 'hidden') {
    floatRestOffset.x = 0
    floatRestOffset.y = 0
    dragOffset.x = 0
    dragOffset.y = 0
    undockEntering.value = !prefersReducedMotion()
    panelMode.value = 'floating'
    liveText.value = copy.value.floatedAnnounce
    if (undockEntering.value) {
      schedule(() => {
        undockEntering.value = false
      }, 340)
    }
  }
  else if (panelMode.value === 'docked') {
    dockClosingSnapshot.value = !prefersReducedMotion()
    panelMode.value = 'hidden'
    if (dockClosingSnapshot.value) {
      schedule(() => {
        dockClosingSnapshot.value = false
      }, 360)
    }
  }
  else {
    panelMode.value = 'hidden'
  }
}

// ── Pointer Drag Handlers ────────────────────────────────────────────────────

function onFloatingDragStart(event: PointerEvent, source: 'edge' | 'header') {
  if (event.button !== 0)
    return
  // Don't hijack clicks on buttons or inputs inside the header
  if (source === 'header' && (event.target as HTMLElement | null)?.closest('button, input, a'))
    return

  cancelPlayback()
  stopSpring()
  settlingToDock.value = false

  isDragging.value = true
  dragSource.value = source
  dragPointerId = event.pointerId
  dragStart = {
    x: event.clientX,
    y: event.clientY,
    restX: floatRestOffset.x,
    restY: floatRestOffset.y,
    lastX: event.clientX,
    lastY: event.clientY,
    lastT: performance.now(),
    vx: 0,
    vy: 0,
  }

  const target = event.currentTarget as HTMLElement | null
  dragCaptureEl = target
  try {
    target?.setPointerCapture(event.pointerId)
  }
  catch {
    // Synthetic events or unsupported environments fall back to window listeners
  }

  if (source === 'edge')
    nextTick(() => syncFusionFrame())

  window.addEventListener('pointermove', onFloatingDragMove)
  window.addEventListener('pointerup', onFloatingDragEnd)
  window.addEventListener('pointercancel', onFloatingDragCancel)
}

function onFloatingDragMove(event: PointerEvent) {
  if (!isDragging.value || (dragPointerId !== null && event.pointerId !== dragPointerId))
    return

  const now = performance.now()
  const dt = Math.max(0.008, (now - dragStart.lastT) / 1000)
  const instVx = (event.clientX - dragStart.lastX) / dt
  const instVy = (event.clientY - dragStart.lastY) / dt
  dragStart.vx = dragStart.vx * 0.6 + instVx * 0.4
  dragStart.vy = dragStart.vy * 0.6 + instVy * 0.4
  dragStart.lastX = event.clientX
  dragStart.lastY = event.clientY
  dragStart.lastT = now

  const dx = event.clientX - dragStart.x
  const dy = event.clientY - dragStart.y
  const ws = getWorkspaceRect()
  const pointerPastRight = event.clientX - ws.x - ws.w

  if (dragSource.value === 'edge') {
    const armThreshold = 20
    const disarmThreshold = 2

    if (!dockPreviewArmed.value && (dx >= armThreshold || pointerPastRight >= -18)) {
      dockPreviewArmed.value = true
      kickJelly(0.24, -0.15)
    }
    else if (dockPreviewArmed.value && dx < disarmThreshold && pointerPastRight < -38) {
      dockPreviewArmed.value = false
    }

    if (dx >= 0) {
      dragOffset.x = rubberBand(dx, 20)
    }
    else {
      dragOffset.x = rubberBand(dx, 32)
    }
    dragOffset.y = rubberBand(dy, 14)

    nextTick(() => syncFusionFrame())
  }
  else {
    const cardW = floatCardWidth.value
    const baseRight = 14
    const minX = -(ws.w - cardW - baseRight - 14)
    const rawTotalX = dragStart.restX + dx
    const rawTotalY = dragStart.restY + dy

    const overflowRight = rawTotalX - 6
    const shouldArm = overflowRight >= 18 || pointerPastRight >= -22
    const shouldDisarm = overflowRight < -10 && pointerPastRight < -56

    if (!dockPreviewArmed.value && shouldArm) {
      dockPreviewArmed.value = true
      kickJelly(0.24, -0.15)
    }
    else if (dockPreviewArmed.value && shouldDisarm) {
      dockPreviewArmed.value = false
    }

    const clampedX = rawTotalX > 6
      ? 6 + rubberBand(rawTotalX - 6, 20)
      : Math.max(minX, rawTotalX)
    const maxY = Math.max(24, ws.h - 360)
    const clampedY = Math.max(-24, Math.min(maxY, rawTotalY))

    dragOffset.x = clampedX - floatRestOffset.x
    dragOffset.y = clampedY - floatRestOffset.y

    // Subtle vertical liquid shear while stretched in the bridge zone
    if (bridgeConnected.value && !prefersReducedMotion()) {
      jelly.skewY = Math.max(-0.65, Math.min(0.65, dragStart.vy * 0.00055))
    }

    nextTick(() => syncFusionFrame())
  }
}

function cleanupDragListeners() {
  window.removeEventListener('pointermove', onFloatingDragMove)
  window.removeEventListener('pointerup', onFloatingDragEnd)
  window.removeEventListener('pointercancel', onFloatingDragCancel)
  if (dragCaptureEl && dragPointerId !== null) {
    try {
      if (dragCaptureEl.hasPointerCapture(dragPointerId))
        dragCaptureEl.releasePointerCapture(dragPointerId)
    }
    catch {
      // ignore
    }
  }
  dragCaptureEl = null
  dragPointerId = null
  isDragging.value = false
}

function onFloatingDragEnd() {
  if (!isDragging.value)
    return
  const source = dragSource.value
  const armed = dockPreviewArmed.value
  const releaseVx = dragStart.vx
  cleanupDragListeners()
  dragSource.value = null

  if (armed) {
    commitDockWithSpring(releaseVx)
    return
  }

  hideFusion(true)
  kickJelly(-0.14, 0.1)
  if (source === 'header') {
    // Keep the user's chosen floating spot when dragged freely inside workspace
    floatRestOffset.x += dragOffset.x
    floatRestOffset.y += dragOffset.y
    dragOffset.x = 0
    dragOffset.y = 0
  }
  else {
    snapBackDrag(false)
  }
}

function onFloatingDragCancel() {
  if (!isDragging.value)
    return
  cleanupDragListeners()
  dragSource.value = null
  hideFusion(true)
  resetJelly()
  snapBackDrag(false)
}

/** Dragging the docked panel's header or left seam leftward undocks it cleanly. */
function onDockedDragStart(event: PointerEvent) {
  if (event.button !== 0)
    return
  if ((event.target as HTMLElement | null)?.closest('button, input, a'))
    return

  cancelPlayback()
  const startX = event.clientX
  const pointerId = event.pointerId
  const el = event.currentTarget as HTMLElement | null
  try {
    el?.setPointerCapture(pointerId)
  }
  catch {
    // ignore
  }

  const onMove = (moveEvent: PointerEvent) => {
    if (moveEvent.pointerId !== pointerId)
      return
    const dx = moveEvent.clientX - startX
    if (dx <= -36) {
      cleanup()
      undockToFloat(Math.max(-90, dx * 0.45))
    }
  }
  const cleanup = () => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', cleanup)
    window.removeEventListener('pointercancel', cleanup)
    try {
      if (el?.hasPointerCapture(pointerId))
        el.releasePointerCapture(pointerId)
    }
    catch {
      // ignore
    }
  }
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', cleanup)
  window.addEventListener('pointercancel', cleanup)
}

// ── File preview, tabs, search, toast ────────────────────────────────────────

function openOutput(id: string) {
  cancelPlayback()
  openFileId.value = openFileId.value === id ? null : id
  const item = project.value.outputs.find(o => o.id === openFileId.value)
  liveText.value = item ? copy.value.openedAnnounce(L(item.title)) : copy.value.closedAnnounce
}

function closeOutput() {
  cancelPlayback()
  if (!openFileId.value)
    return
  openFileId.value = null
  liveText.value = copy.value.closedAnnounce
}

function openLatestOutput() {
  cancelPlayback()
  const first = project.value.outputs[0]
  if (!first)
    return
  if (openFileId.value === first.id) {
    closeOutput()
  }
  else {
    openFileId.value = first.id
    liveText.value = copy.value.openedAnnounce(L(first.title))
  }
}

function selectProject(id: ProjectId) {
  cancelPlayback()
  if (activeProjectId.value === id)
    return
  activeProjectId.value = id
  openFileId.value = null
  searchQuery.value = ''
  searchOpen.value = false
  needsExpanded.value = false
}

function toggleNeedResolved(idx: number) {
  cancelPlayback()
  const key = `${project.value.id}:${idx}`
  resolvedNeeds[key] = !resolvedNeeds[key]
}

function showToast(text: string) {
  clearTimeout(toastTimer)
  toast.text = text
  toast.open = true
  armToast(3600)
}

function armToast(ms: number) {
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    if (!toastHover.value && !toastFocus.value)
      toast.open = false
  }, ms)
}

function onToastPointerEnter() {
  toastHover.value = true
  clearTimeout(toastTimer)
}

function onToastPointerLeave() {
  toastHover.value = false
  if (!toastFocus.value && toast.open)
    armToast(2000)
}

function onToastFocusIn() {
  toastFocus.value = true
  clearTimeout(toastTimer)
}

function onToastFocusOut() {
  toastFocus.value = false
  if (!toastHover.value && toast.open)
    armToast(2000)
}

function sendPrompt() {
  cancelPlayback()
  const text = draft.value.trim()
  if (!text)
    return
  const pid = project.value.id
  extraMessages[pid].push({
    id: `u-${Date.now()}`,
    role: 'user',
    text: { zh: text, en: text },
  })
  draft.value = ''
  schedule(() => {
    extraMessages[pid].push({
      id: `a-${Date.now()}`,
      role: 'assistant',
      text: {
        zh: '已把你的追问记录到当前项目线程，相关指标会在下一次同步更新。',
        en: 'Logged your follow-up in this project thread — metrics will refresh on the next sync.',
      },
    })
  }, 260)
}

function onRootKeydown(event: KeyboardEvent) {
  const target = event.target as HTMLElement | null
  const inInput = Boolean(target?.closest('input, textarea, [contenteditable="true"]'))

  if (event.key === 'Escape') {
    if (searchOpen.value) {
      event.preventDefault()
      searchOpen.value = false
      searchQuery.value = ''
      return
    }
    if (openFileId.value) {
      event.preventDefault()
      closeOutput()
      return
    }
    if (isDragging.value) {
      event.preventDefault()
      onFloatingDragCancel()
    }
    return
  }

  if (!inInput && !event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'd') {
    event.preventDefault()
    toggleDockMode()
  }
}

// ── Scripted Playback (on @enter) ────────────────────────────────────────────

function runPlayback() {
  clearTimers()
  stopSpring()
  cleanupDragListeners()
  hideFusion(true)
  resetJelly()
  settlingToDock.value = false
  dockPreviewArmed.value = false
  dragOffset.x = 0
  dragOffset.y = 0
  floatRestOffset.x = 0
  floatRestOffset.y = 0
  openFileId.value = null
  activeProjectId.value = 'billing'
  searchOpen.value = false
  searchQuery.value = ''
  needsExpanded.value = false

  if (prefersReducedMotion()) {
    ghostCursor.visible = false
    panelMode.value = 'docked'
    openFileId.value = 'pricing'
    return
  }

  panelMode.value = 'floating'
  playbackActive.value = true

  const ws = getWorkspaceRect()
  const startShiftX = isNarrow.value ? -28 : -88
  floatRestOffset.x = startShiftX
  const cardRightStart = ws.w - 14 + startShiftX
  const headerY = 74
  const midY = Math.min(248, ws.h * 0.44)

  // Step 1: decorative pointer glides onto the floating panel header
  schedule(() => {
    if (!playbackActive.value)
      return
    ghostCursor.visible = true
    ghostCursor.kind = 'pointer'
    ghostCursor.x = cardRightStart - floatCardWidth.value * 0.45
    ghostCursor.y = headerY + 20
  }, 480)

  schedule(() => {
    if (!playbackActive.value)
      return
    ghostCursor.kind = 'press'
    ghostCursor.x = cardRightStart - floatCardWidth.value * 0.42
    ghostCursor.y = headerY
  }, 840)

  // Step 2: drag smoothly rightward so Dynamic Island liquid bridge snaps open & fuses with wall
  schedule(() => {
    if (!playbackActive.value)
      return
    const travel = Math.abs(startShiftX) + 14
    const cursorStartX = cardRightStart - floatCardWidth.value * 0.42
    ghostCursor.kind = 'resize'
    const startTs = performance.now()
    const glide = (now: number) => {
      if (!playbackActive.value || settlingToDock.value)
        return
      const p = Math.min(1, (now - startTs) / 860)
      const eased = 1 - (1 - p) ** 3
      const curDx = travel * eased
      dragOffset.x = curDx
      ghostCursor.x = Math.min(ws.w - 6, cursorStartX + curDx)
      ghostCursor.y = headerY + (midY - headerY) * eased * 0.35

      if (p >= 0.72 && !dockPreviewArmed.value)
        dockPreviewArmed.value = true

      nextTick(() => syncFusionFrame())

      if (p < 1)
        springRaf = requestAnimationFrame(glide)
    }
    stopSpring()
    springRaf = requestAnimationFrame(glide)
  }, 1060)

  // Step 3: hold briefly so the reader clearly feels the edge wave & ghost slot, then release!
  schedule(() => {
    if (!playbackActive.value)
      return
    ghostCursor.kind = 'pointer'
    commitDockWithSpring(280)
  }, 2560)

  // Step 4: click "Pricing teardown" inside the docked column -> open file sits next to it
  schedule(() => {
    if (!playbackActive.value)
      return
    const wNow = getWorkspaceRect().w
    ghostCursor.x = wNow - dockColumnWidth.value + 96
    ghostCursor.y = 228
  }, 3250)

  schedule(() => {
    if (!playbackActive.value)
      return
    ghostCursor.kind = 'press'
    openFileId.value = 'pricing'
  }, 3680)

  schedule(() => {
    if (!playbackActive.value)
      return
    ghostCursor.kind = 'pointer'
  }, 3920)

  // Step 5: glide to the Float button, undock back to floating so the stage
  // ends inviting the reader to try dragging the edge themselves!
  schedule(() => {
    if (!playbackActive.value)
      return
    const wNow = getWorkspaceRect().w
    ghostCursor.x = wNow - 24
    ghostCursor.y = 22
  }, 5100)

  schedule(() => {
    if (!playbackActive.value)
      return
    ghostCursor.kind = 'press'
    openFileId.value = null
    undockToFloat()
  }, 5560)

  schedule(() => {
    ghostCursor.visible = false
    playbackActive.value = false
  }, 6060)
}

function onEnter() {
  if (entered.value)
    return
  entered.value = true
  nextTick(() => runPlayback())
}

function resetDemo() {
  extraMessages.billing.splice(0)
  extraMessages.board.splice(0)
  extraMessages.pr4821.splice(0)
  for (const k of Object.keys(resolvedNeeds))
    delete resolvedNeeds[k]
  toast.open = false
  clearTimeout(toastTimer)
  runPlayback()
}

watch(locale, () => {
  if (entered.value)
    resetDemo()
})

onMounted(() => {
  const canvas = wellCanvasRef.value
  if (canvas) {
    fusionShader = createEdgeFusionShader(canvas, {
      maxDpr: 2,
      reducedMotion: prefersReducedMotion,
    })
    fusionShaderReady.value = Boolean(fusionShader)
    if (fusionShader)
      syncShaderSize()
  }

  if (hasDocument() && 'MutationObserver' in window) {
    themeObserver = new MutationObserver(() => syncShaderTheme())
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme'],
    })
  }
})

onBeforeUnmount(() => {
  clearTimers()
  stopSpring()
  stopJelly()
  fusionShader?.destroy()
  fusionShader = null
  themeObserver?.disconnect()
  themeObserver = null
  cleanupDragListeners()
  clearTimeout(toastTimer)
})

defineExpose({ resetDemo })
</script>

<template>
  <TemplateFrame :title="copy.frameTitle" :height="600" @enter="onEnter">
    <template #default="{ width: frameW, height: frameH }">
      <StageSize :width="frameW" :height="frameH" @resize="onStageResize" />
      <div
        class="relative flex h-full min-h-0 select-none flex-col overflow-hidden bg-tx-canvas text-[13px] leading-[1.45] text-tx-primary"
        :class="isDragging && 'cursor-grabbing'"
        @keydown="onRootKeydown"
      >
        <!-- Top workspace tab chrome -->
        <header class="flex h-10 shrink-0 items-center gap-2 px-2.5 pb-0 pt-1.5">
          <div v-if="isWide" class="inline-flex items-center gap-1.5 pb-1.5 pl-0.5 pr-1 pt-0" aria-hidden="true">
            <span class="h-[9px] w-[9px] rounded-full bg-[var(--tx-border-color)]" />
            <span class="h-[9px] w-[9px] rounded-full bg-[var(--tx-border-color)]" />
            <span class="h-[9px] w-[9px] rounded-full bg-[var(--tx-border-color)]" />
          </div>

          <div v-if="isWide" class="inline-flex items-center gap-2 pb-1.5 text-xs text-tx-subtle" aria-hidden="true">
            <span class="i-carbon-side-panel-open" />
            <span class="inline-flex items-center gap-[5px] rounded-md px-2 py-[3px] font-medium text-tx-regular">
              <span class="i-carbon-bot" />
              {{ copy.assistant }}
            </span>
          </div>

          <div class="flex min-w-0 flex-1 items-end gap-1 overflow-hidden" role="tablist" :aria-label="copy.frameTitle">
            <button
              v-for="tab in PROJECTS"
              :key="tab.id"
              type="button"
              role="tab"
              class="inline-flex h-8 max-w-[172px] min-w-0 cursor-pointer items-center gap-[7px] whitespace-nowrap rounded-t-lg border-0 px-2.5 text-xs font-medium [font-family:inherit] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tx-color-primary)]"
              :class="activeProjectId === tab.id
                ? 'bg-tx-base text-tx-primary [box-shadow:0_-1px_0_0_var(--tx-border-color-lighter),-1px_0_0_0_var(--tx-border-color-lighter),1px_0_0_0_var(--tx-border-color-lighter)]'
                : 'bg-transparent text-tx-subtle hover:bg-[color-mix(in_srgb,var(--tx-fill-color-light)_75%,transparent)] hover:text-tx-regular'"
              :aria-selected="activeProjectId === tab.id"
              @click="selectProject(tab.id)"
            >
              <TxIconChip :size="14" :tone="tab.tabTone" :radius="4" />
              <span class="min-w-0 truncate">{{ L(tab.tabLabel) }}</span>
              <span v-if="activeProjectId === tab.id" class="i-carbon-close shrink-0 text-xs text-tx-muted" aria-hidden="true" />
            </button>
          </div>

          <div class="inline-flex shrink-0 items-center gap-1.5 pb-1.5">
            <span
              class="items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium"
              :class="[
                frameW > 0 && frameW < 640 ? 'hidden' : 'inline-flex',
                dockPreviewArmed
                  ? 'bg-tx-primary-soft text-[color-mix(in_srgb,var(--tx-color-primary)_55%,var(--tx-text-color-primary))]'
                  : 'bg-tx-tint text-tx-subtle',
              ]"
            >
              {{ statusHintText }}
            </span>
            <TxTooltip :content="copy.replay">
              <TxIconButton
                icon="i-carbon-reset"
                :label="copy.replay"
                size="xs"
                @click="resetDemo"
              />
            </TxTooltip>
          </div>
        </header>

        <!-- Main workspace surface: Chat | Open File | Docked Right Column + Floating Overlay -->
        <div
          ref="workspaceRef"
          class="relative mx-1.5 mb-1.5 mt-0 flex min-h-0 flex-1 overflow-hidden rounded-[10px] bg-tx-base [box-shadow:0_0_0_1px_var(--tx-border-color-lighter)]"
          :class="isDragging ? 'select-none' : 'select-text'"
        >
          <!-- Column 1: Chat / Thread -->
          <section class="flex min-h-0 min-w-0 flex-1 flex-col bg-tx-base">
            <div class="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-b-solid border-tx-subtle py-0 pl-3.5 pr-3">
              <div class="inline-flex min-w-0 items-center gap-1.5 text-[12.5px]">
                <span class="shrink-0 text-sm text-tx-brand" :class="project.markIcon" aria-hidden="true" />
                <span class="whitespace-nowrap font-semibold text-tx-primary">{{ L(project.tabLabel) }}</span>
                <span class="i-carbon-chevron-right shrink-0 text-xs text-tx-muted" aria-hidden="true" />
                <span class="min-w-0 truncate text-tx-subtle">{{ L(project.topic) }}</span>
              </div>

              <div class="inline-flex shrink-0 items-center gap-1.5">
                <TxAvatarGroup v-if="isWide" :max="3" :size="20" :overlap="6">
                  <TxAvatar
                    v-for="member in MEMBERS"
                    :key="member.id"
                    :name="member.name"
                    :size="20"
                    :background-color="member.bg"
                  />
                </TxAvatarGroup>

                <TxTooltip :content="copy.openFiles">
                  <TxIconButton
                    icon="i-carbon-folder"
                    :label="copy.openFiles"
                    size="xs"
                    :pressed="Boolean(openFileId)"
                    @click="openLatestOutput"
                  />
                </TxTooltip>

                <TxTooltip :content="copy.togglePanel">
                  <span class="relative inline-flex">
                    <TxIconButton
                      :icon="panelMode === 'docked' ? 'i-carbon-open-panel-filled-right' : 'i-carbon-open-panel-right'"
                      :label="copy.togglePanel"
                      size="xs"
                      :pressed="panelMode !== 'hidden'"
                      @click="togglePanelVisible"
                    />
                    <span
                      v-if="remainingNeeds > 0 && panelMode !== 'docked'"
                      class="pointer-events-none absolute right-0.5 top-0.5 h-1.5 w-1.5 rounded-full bg-tx-primary [box-shadow:0_0_0_1.5px_var(--tx-bg-color)]"
                      aria-hidden="true"
                    />
                  </span>
                </TxTooltip>
              </div>
            </div>

            <div class="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-5 py-[18px]">
              <article
                v-for="msg in allMessages"
                :key="msg.id"
                class="flex max-w-[560px] flex-col gap-2"
                :class="msg.role === 'user'
                  ? 'self-start rounded-xl bg-tx-tint px-[13px] py-2.5 text-tx-primary'
                  : 'text-tx-regular'"
              >
                <p class="m-0 text-pretty">
                  {{ L(msg.text) }}
                </p>
                <ul v-if="msg.bullets?.length" class="m-0 flex list-disc flex-col gap-1 pl-4 text-[12.5px] text-tx-regular">
                  <li v-for="(bullet, bIdx) in msg.bullets" :key="bIdx">
                    {{ L(bullet) }}
                  </li>
                </ul>
                <button
                  v-if="msg.artifactId"
                  type="button"
                  class="flex w-full max-w-[340px] cursor-pointer items-center gap-2.5 rounded-[10px] border-0 px-[11px] py-2 text-left text-[13px] leading-[1.45] text-inherit [font-family:inherit] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--tx-color-primary)]"
                  :class="openFileId === msg.artifactId
                    ? 'bg-tx-primary-soft [box-shadow:inset_0_0_0_1px_color-mix(in_srgb,var(--tx-color-primary)_36%,transparent)]'
                    : 'bg-tx-base [box-shadow:inset_0_0_0_1px_var(--tx-border-color-lighter)] hover:bg-tx-recessed hover:[box-shadow:inset_0_0_0_1px_var(--tx-border-color-light)]'"
                  @click="openOutput(msg.artifactId)"
                >
                  <template v-for="art in project.outputs.filter(o => o.id === msg.artifactId)" :key="art.id">
                    <TxIconChip :size="22" :tone="art.tone" variant="soft" :radius="6">
                      <span :class="art.icon" />
                    </TxIconChip>
                    <span class="flex min-w-0 flex-1 flex-col gap-px">
                      <span class="truncate text-[12.5px] font-medium text-tx-primary">{{ L(art.title) }}</span>
                      <span class="text-[11px] text-tx-subtle">{{ L(art.subtitle) }}</span>
                    </span>
                    <span class="shrink-0 text-[11px] font-medium text-tx-brand">{{ copy.openPreview }}</span>
                  </template>
                </button>
              </article>
            </div>

            <form
              class="mx-4 mb-3.5 mt-0 flex shrink-0 items-center gap-2 rounded-[11px] bg-tx-recessed py-1.5 pl-3 pr-2 [box-shadow:inset_0_0_0_1px_var(--tx-border-color-lighter)] focus-within:[box-shadow:inset_0_0_0_1.5px_var(--tx-color-primary)]"
              @submit.prevent="sendPrompt"
            >
              <input
                v-model="draft"
                type="text"
                class="min-w-0 flex-1 border-0 bg-transparent text-[13px] text-tx-primary outline-none [font-family:inherit] placeholder:text-tx-muted"
                :placeholder="copy.promptPlaceholder"
                :aria-label="copy.promptPlaceholder"
              >
              <TxIconButton
                icon="i-carbon-send-alt"
                :label="copy.send"
                size="xs"
                native-type="submit"
                :disabled="!draft.trim()"
              />
            </form>
          </section>

          <!-- Column 2: Open File Preview (sits smoothly between chat and docked panel) -->
          <div
            class="h-full shrink-0 overflow-hidden transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            :class="isNarrow && activeFile
              ? 'absolute inset-0 z-[12] w-full bg-tx-base'
              : activeFile
                ? 'relative border-l border-l-solid border-tx-subtle'
                : 'relative'"
            :style="!isNarrow ? { width: activeFile ? `${fileColumnWidth}px` : '0px' } : undefined"
          >
            <Transition
              enter-active-class="transition-all duration-[260ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none motion-reduce:duration-0"
              enter-from-class="opacity-0 translate-x-3"
              enter-to-class="opacity-100 translate-x-0"
            >
              <section
                v-if="activeFile"
                class="flex h-full min-h-0 flex-col bg-tx-base"
                :style="!isNarrow ? { width: `${fileColumnWidth}px` } : undefined"
                :aria-label="L(activeFile.title)"
              >
                <div class="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-b-solid border-tx-subtle py-0 pl-3 pr-2.5">
                  <span class="inline-flex max-w-[75%] min-w-0 items-center gap-1.5 rounded-[7px] bg-tx-tint py-[3px] pl-2 pr-1.5 text-xs font-medium text-tx-primary">
                    <span class="shrink-0 text-[13px] text-tx-brand" :class="activeFile.icon" aria-hidden="true" />
                    <span class="min-w-0 truncate">{{ L(activeFile.title) }}</span>
                    <button
                      type="button"
                      class="inline-flex h-[18px] w-[18px] shrink-0 cursor-pointer items-center justify-center rounded border-0 bg-transparent p-0 text-tx-subtle hover:bg-[var(--tx-border-color-lighter)] hover:text-tx-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--tx-color-primary)]"
                      :aria-label="copy.closeFile"
                      @click="closeOutput"
                    >
                      <span class="i-carbon-close" aria-hidden="true" />
                    </button>
                  </span>

                  <div class="inline-flex shrink-0 items-center gap-1">
                    <TxTooltip :content="copy.share">
                      <TxIconButton
                        icon="i-carbon-share"
                        :label="copy.share"
                        size="xs"
                        @click="showToast(copy.sharedToast(L(activeFile.title)))"
                      />
                    </TxTooltip>
                    <TxTooltip :content="copy.download">
                      <TxIconButton
                        icon="i-carbon-download"
                        :label="copy.download"
                        size="xs"
                        @click="showToast(copy.exportedToast(L(activeFile.title)))"
                      />
                    </TxTooltip>
                  </div>
                </div>

                <div class="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-3.5">
                  <div
                    class="relative flex h-[152px] shrink-0 flex-col justify-between overflow-hidden rounded-[10px] px-3.5 pb-4 pt-3 text-[var(--tx-status-chip-on)]"
                    :style="{ backgroundImage: COVER_GRADIENTS[activeFile.coverTheme] }"
                  >
                    <span class="inline-flex items-center gap-[5px] self-start rounded-md bg-[color-mix(in_srgb,var(--tx-color-black)_22%,transparent)] px-2 py-[3px] text-[11px] font-medium">
                      <span :class="activeFile.icon" aria-hidden="true" />
                      {{ L(activeFile.title) }}
                    </span>
                    <div class="mb-3 flex flex-col items-center gap-[3px] text-center">
                      <span class="text-[11px] opacity-[0.88]">{{ L(activeFile.subtitle) }}</span>
                      <strong class="text-balance text-xl font-semibold tracking-[-0.01em]">{{ L(activeFile.title) }}</strong>
                    </div>
                  </div>

                  <p class="m-0 text-pretty text-[12.5px] text-tx-regular">
                    {{ L(activeFile.summary) }}
                  </p>

                  <div class="flex flex-col gap-[9px]">
                    <div v-for="(metric, mIdx) in activeFile.metrics" :key="mIdx" class="flex flex-col gap-1">
                      <div class="flex items-center justify-between gap-2 text-xs">
                        <span class="min-w-0 truncate text-tx-regular">{{ L(metric.label) }}</span>
                        <span class="shrink-0 font-medium tabular-nums text-tx-primary">{{ metric.value }}</span>
                      </div>
                      <div class="h-[5px] overflow-hidden rounded-full bg-tx-tint" aria-hidden="true">
                        <span class="block h-full rounded-full bg-tx-primary" :style="{ width: `${metric.pct}%` }" />
                      </div>
                    </div>
                  </div>

                  <ul class="mx-0 mb-0 mt-0.5 flex list-disc flex-col gap-1.5 pl-4 text-xs text-tx-subtle">
                    <li v-for="(note, nIdx) in activeFile.notes" :key="nIdx">
                      {{ L(note) }}
                    </li>
                  </ul>
                </div>
              </section>
            </Transition>
          </div>

          <!-- Column 3: Docked Right Column Slot (opens on edge-drag preview OR docked mode) -->
          <aside
            ref="dockSlotRef"
            class="relative h-full shrink-0 overflow-hidden bg-tx-base transition-[width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            :class="dockSlotOpen
              ? (panelMode === 'floating' && dockPreviewArmed
                ? 'border-l border-l-solid [border-left-color:color-mix(in_srgb,var(--tx-color-primary)_32%,var(--tx-border-color-lighter))]'
                : 'border-l border-l-solid border-tx-subtle')
              : ''"
            :style="{ width: dockSlotOpen ? `${dockColumnWidth}px` : '0px' }"
            :aria-hidden="!dockSlotOpen"
          >
            <!-- Translucent ghost preview shown beneath the floating card while dragging past edge -->
            <div
              v-if="panelMode === 'floating' && (dockPreviewArmed || settlingToDock)"
              class="pointer-events-none relative flex h-full min-h-0 flex-col bg-tx-base text-tx-primary transition-opacity duration-[220ms] ease-out motion-reduce:transition-none"
              :class="settlingToDock ? 'opacity-0' : 'opacity-[0.36]'"
              :style="{ width: `${dockColumnWidth}px` }"
              aria-hidden="true"
            >
              <div class="flex h-11 shrink-0 items-center justify-between gap-2 py-0 pl-[13px] pr-2.5">
                <div class="inline-flex min-w-0 items-center gap-[7px] text-[13px] font-semibold">
                  <span class="shrink-0 text-sm text-tx-brand" :class="project.markIcon" />
                  <span class="min-w-0 truncate">{{ L(project.tabLabel) }}</span>
                </div>
                <div class="inline-flex shrink-0 items-center gap-0.5">
                  <span class="inline-flex h-6 w-6 items-center justify-center text-sm text-tx-subtle">
                    <span class="i-carbon-search" />
                  </span>
                  <span class="inline-flex h-6 w-6 items-center justify-center text-sm text-tx-subtle">
                    <span class="i-carbon-popup" />
                  </span>
                </div>
              </div>

              <div class="flex flex-col gap-0.5 px-2 pb-2.5 pt-1.5">
                <div class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                  <span class="i-carbon-mail-all shrink-0 text-sm text-tx-subtle" />
                  <span class="min-w-0 flex-1 truncate">{{ copy.needsYou }}</span>
                  <span class="inline-flex shrink-0 items-center gap-[5px]">
                    <span class="h-1.5 w-1.5 rounded-full bg-tx-primary" />
                    <span class="text-xs font-medium tabular-nums text-tx-primary">{{ remainingNeeds }}</span>
                  </span>
                </div>
                <div class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                  <span class="i-carbon-in-progress shrink-0 text-sm text-tx-subtle" />
                  <span class="min-w-0 flex-1 truncate">{{ copy.activeTasks }}</span>
                  <span class="text-xs font-medium tabular-nums text-tx-primary">+{{ project.activeCount - 3 }}</span>
                </div>
                <div class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                  <span class="i-carbon-group shrink-0 text-sm text-tx-subtle" />
                  <span class="min-w-0 flex-1 truncate">{{ copy.members }}</span>
                </div>
              </div>

              <div class="flex flex-col gap-0.5 border-t border-t-solid border-tx-subtle px-2 py-2.5">
                <div class="flex items-center gap-[5px] px-1.5 pb-1 pt-0 text-[11px] font-medium text-tx-subtle">
                  {{ copy.outputs }} <span class="tabular-nums text-tx-muted">{{ project.outputsTotal }}</span>
                </div>
                <div v-for="item in project.outputs" :key="item.id" class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                  <TxIconChip :size="16" :tone="item.tone" variant="soft" :radius="4">
                    <span :class="item.icon" />
                  </TxIconChip>
                  <span class="min-w-0 flex-1 truncate">{{ L(item.title) }}</span>
                  <span class="shrink-0 text-[11px] tabular-nums text-tx-muted">{{ L(item.age) }}</span>
                </div>
              </div>

              <div class="flex flex-col gap-0.5 border-t border-t-solid border-tx-subtle px-2 py-2.5">
                <div class="flex items-center gap-[5px] px-1.5 pb-1 pt-0 text-[11px] font-medium text-tx-subtle">
                  {{ copy.sources }} <span class="tabular-nums text-tx-muted">{{ project.sourcesTotal }}</span>
                </div>
                <div v-for="src in project.sources" :key="src.id" class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                  <span class="shrink-0 text-sm text-tx-subtle" :class="src.icon" />
                  <span class="min-w-0 flex-1 truncate">{{ L(src.name) }}</span>
                  <span v-if="src.live" class="shrink-0 text-[11px] font-medium text-tx-subtle">{{ copy.live }}</span>
                </div>
              </div>
            </div>

            <!-- Live docked Project Panel (also stays mounted briefly during slide-out on undock) -->
            <div
              v-else-if="panelMode === 'docked' || dockClosingSnapshot"
              class="relative flex h-full min-h-0 flex-col bg-tx-base text-tx-primary"
              :class="dockClosingSnapshot && 'translate-x-[18px] opacity-[0.72] transition-[transform,opacity] duration-[320ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none'"
              :style="{ width: `${dockColumnWidth}px` }"
            >
              <!-- Drag seam on left edge of docked panel to pull back into float -->
              <div
                class="group absolute inset-y-0 left-0 z-[4] flex w-2 cursor-ew-resize items-center pl-px"
                :title="copy.dockEdgeAria"
                aria-hidden="true"
                @pointerdown="onDockedDragStart"
              >
                <span class="h-9 w-[3px] rounded-full bg-[var(--tx-border-color)] opacity-0 transition-opacity duration-150 group-hover:opacity-100 motion-reduce:transition-none" />
              </div>

              <div
                class="flex h-11 shrink-0 items-center justify-between gap-2 py-0 pl-[13px] pr-2.5"
                :class="isDragging ? 'cursor-grabbing' : 'cursor-grab'"
                @pointerdown="onDockedDragStart"
              >
                <div class="inline-flex min-w-0 items-center gap-[7px] text-[13px] font-semibold">
                  <span class="shrink-0 text-sm text-tx-brand" :class="project.markIcon" aria-hidden="true" />
                  <span class="min-w-0 truncate">{{ L(project.tabLabel) }}</span>
                </div>
                <div class="inline-flex shrink-0 items-center gap-0.5">
                  <TxTooltip :content="copy.searchOutputs">
                    <TxIconButton
                      icon="i-carbon-search"
                      :label="copy.searchOutputs"
                      size="xs"
                      :pressed="searchOpen"
                      @click="searchOpen = !searchOpen"
                    />
                  </TxTooltip>
                  <TxTooltip :content="copy.floatPanel">
                    <TxIconButton
                      icon="i-carbon-popup"
                      :label="copy.floatPanel"
                      size="xs"
                      @click="toggleDockMode"
                    />
                  </TxTooltip>
                </div>
              </div>

              <div v-if="searchOpen" class="shrink-0 px-2.5 pb-2 pt-0">
                <input
                  v-model="searchQuery"
                  type="search"
                  class="h-7 w-full rounded-[7px] border-0 bg-tx-tint px-[9px] text-xs text-tx-primary [box-shadow:inset_0_0_0_1px_var(--tx-border-color-lighter)] outline-none [font-family:inherit] focus:[box-shadow:inset_0_0_0_1.5px_var(--tx-color-primary)]"
                  :placeholder="copy.searchPlaceholder"
                  :aria-label="copy.searchPlaceholder"
                >
              </div>

              <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
                <div class="flex flex-col gap-0.5 px-2 pb-2.5 pt-1.5">
                  <button
                    type="button"
                    class="flex min-h-[30px] w-full cursor-pointer items-center gap-2 rounded-[7px] border-0 bg-transparent px-1.5 py-1 text-left text-[12.5px] text-tx-primary [font-family:inherit] hover:bg-tx-tint focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tx-color-primary)]"
                    :aria-expanded="needsExpanded"
                    @click="needsExpanded = !needsExpanded"
                  >
                    <span class="i-carbon-mail-all shrink-0 text-sm text-tx-subtle" aria-hidden="true" />
                    <span class="min-w-0 flex-1 truncate">{{ copy.needsYou }}</span>
                    <span class="inline-flex shrink-0 items-center gap-[5px]">
                      <span v-if="remainingNeeds > 0" class="h-1.5 w-1.5 rounded-full bg-tx-primary" aria-hidden="true" />
                      <span class="text-xs font-medium tabular-nums text-tx-primary">{{ remainingNeeds }}</span>
                    </span>
                  </button>

                  <div v-if="needsExpanded" class="flex flex-col gap-0.5 pb-1.5 pl-6 pr-1 pt-0.5">
                    <button
                      v-for="(need, nIdx) in project.needsItems"
                      :key="nIdx"
                      type="button"
                      class="flex w-full cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1.5 py-1 text-left text-[11.5px] [font-family:inherit] hover:bg-tx-tint focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tx-color-primary)]"
                      :class="resolvedNeeds[`${project.id}:${nIdx}`] ? 'text-tx-muted line-through' : 'text-tx-regular'"
                      @click="toggleNeedResolved(nIdx)"
                    >
                      <span
                        class="i-carbon-checkmark-outline shrink-0 text-[13px]"
                        :class="resolvedNeeds[`${project.id}:${nIdx}`] ? 'text-tx-success' : 'text-tx-brand'"
                        aria-hidden="true"
                      />
                      <span>{{ L(need) }}</span>
                    </button>
                  </div>

                  <div class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                    <span class="i-carbon-in-progress shrink-0 text-sm text-tx-subtle" aria-hidden="true" />
                    <span class="min-w-0 flex-1 truncate">{{ copy.activeTasks }}</span>
                    <TxAvatarGroup :max="3" :size="20" :overlap="5">
                      <TxAvatar
                        v-for="member in MEMBERS"
                        :key="member.id"
                        :name="member.name"
                        :size="20"
                        :background-color="member.bg"
                      />
                    </TxAvatarGroup>
                  </div>

                  <div class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                    <span class="i-carbon-group shrink-0 text-sm text-tx-subtle" aria-hidden="true" />
                    <span class="min-w-0 flex-1 truncate">{{ copy.members }}</span>
                    <TxAvatarGroup :max="3" :size="20" :overlap="5">
                      <TxAvatar
                        v-for="member in MEMBERS.slice(2)"
                        :key="member.id"
                        :name="member.name"
                        :size="20"
                        :background-color="member.bg"
                      />
                    </TxAvatarGroup>
                  </div>
                </div>

                <div class="flex flex-col gap-0.5 border-t border-t-solid border-tx-subtle px-2 py-2.5">
                  <div class="flex items-center gap-[5px] px-1.5 pb-1 pt-0 text-[11px] font-medium text-tx-subtle">
                    {{ copy.outputs }} <span class="tabular-nums text-tx-muted">{{ project.outputsTotal }}</span>
                  </div>
                  <button
                    v-for="item in filteredOutputs"
                    :key="item.id"
                    type="button"
                    class="flex min-h-[30px] w-full cursor-pointer items-center gap-2 rounded-[7px] border-0 px-1.5 py-1 text-left text-[12.5px] text-tx-primary [font-family:inherit] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tx-color-primary)]"
                    :class="openFileId === item.id ? 'bg-tx-primary-soft' : 'bg-transparent hover:bg-tx-tint'"
                    @click="openOutput(item.id)"
                  >
                    <TxIconChip :size="16" :tone="item.tone" variant="soft" :radius="4">
                      <span :class="item.icon" />
                    </TxIconChip>
                    <span class="min-w-0 flex-1 truncate">{{ L(item.title) }}</span>
                    <span class="shrink-0 text-[11px] tabular-nums text-tx-muted">{{ L(item.age) }}</span>
                  </button>
                  <p v-if="searchQuery && !filteredOutputs.length" class="mx-1.5 my-1 text-xs text-tx-muted">
                    {{ copy.noMatches }}
                  </p>
                </div>

                <div class="flex flex-col gap-0.5 border-t border-t-solid border-tx-subtle px-2 py-2.5">
                  <div class="flex items-center gap-[5px] px-1.5 pb-1 pt-0 text-[11px] font-medium text-tx-subtle">
                    {{ copy.sources }} <span class="tabular-nums text-tx-muted">{{ project.sourcesTotal }}</span>
                  </div>
                  <div v-for="src in filteredSources" :key="src.id" class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                    <span class="shrink-0 text-sm text-tx-subtle" :class="src.icon" aria-hidden="true" />
                    <span class="min-w-0 flex-1 truncate">{{ L(src.name) }}</span>
                    <span v-if="src.live" class="shrink-0 text-[11px] font-medium text-tx-subtle">{{ copy.live }}</span>
                    <span v-else class="shrink-0 text-[11px] tabular-nums text-tx-muted">{{ L(src.detail) }}</span>
                  </div>
                </div>
              </div>
            </div>
          </aside>

          <!-- Dynamic Island WebGL SDF liquid fusion layer (0% idle GPU; seamless card + wall bridge) -->
          <span
            ref="themeProbeRef"
            class="pointer-events-none invisible absolute h-0 w-0 border border-solid border-tx-line bg-tx-elevated [color:var(--tx-bg-color)]"
            aria-hidden="true"
          />
          <canvas
            ref="wellCanvasRef"
            class="pointer-events-none absolute inset-0 z-[19] h-full w-full"
            aria-hidden="true"
          />

          <!-- Floating Project Panel Overlay (and spring-flight surface during release-to-dock) -->
          <Transition
            :enter-active-class="undockEntering ? 'transition-[opacity,translate,scale] duration-[340ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none motion-reduce:duration-0' : ''"
            :enter-from-class="undockEntering ? 'opacity-0 [translate:26px_-8px] [scale:0.96]' : ''"
            :enter-to-class="undockEntering ? 'opacity-100 [translate:0_0] [scale:1]' : ''"
          >
            <div
              v-if="panelMode === 'floating' || settlingToDock"
              ref="floatCardRef"
              class="absolute top-[52px] z-20 overflow-hidden rounded-[14px] origin-right [will-change:transform,width,height,left,top]"
              :class="[
                fusionSurfaceActive
                  ? 'bg-transparent [box-shadow:none]'
                  : settlingToDock
                    ? 'bg-tx-elevated [box-shadow:0_0_0_1px_var(--tx-border-color-lighter),0_12px_30px_-6px_color-mix(in_srgb,var(--tx-color-black)_calc(var(--dp-shadow-strength,1)_*_14%),transparent)]'
                    : dockPreviewArmed
                      ? 'bg-tx-elevated [box-shadow:0_0_0_1px_var(--tx-border-color-light),0_16px_36px_-6px_color-mix(in_srgb,var(--tx-color-black)_16%,transparent),0_4px_12px_-2px_color-mix(in_srgb,var(--tx-color-black)_8%,transparent)]'
                      : 'bg-tx-elevated [box-shadow:0_0_0_1px_var(--tx-border-color-light),0_14px_36px_-6px_color-mix(in_srgb,var(--tx-color-black)_18%,transparent),0_4px_12px_-2px_color-mix(in_srgb,var(--tx-color-black)_10%,transparent)]',
                settlingToDock ? 'right-auto max-h-none' : 'right-3.5 max-h-[calc(100%-68px)]',
              ]"
              :style="floatingCardStyle"
              role="region"
              :aria-label="L(project.tabLabel)"
            >
              <!-- Right-edge grab handle: drag past the workspace right edge to dock -->
              <div
                v-if="!settlingToDock"
                class="group absolute inset-y-3 right-0 z-[6] flex w-3 cursor-ew-resize items-center justify-end pr-0.5"
                :title="copy.dragEdgeAria"
                :aria-label="copy.dragEdgeAria"
                @pointerdown="onFloatingDragStart($event, 'edge')"
              >
                <span
                  class="h-[30px] w-[3px] rounded-full transition-[opacity,transform] duration-[140ms] ease-out motion-reduce:transition-none"
                  :class="dockPreviewArmed && !settlingToDock
                    ? 'scale-y-125 bg-tx-primary opacity-100'
                    : isDragging
                      ? 'bg-[var(--tx-border-color)] opacity-100'
                      : 'bg-[var(--tx-border-color)] opacity-0 group-hover:opacity-100'"
                  aria-hidden="true"
                />
              </div>

              <div
                class="relative flex h-full min-h-0 flex-col text-tx-primary"
                :class="fusionSurfaceActive ? 'bg-transparent [box-shadow:none]' : 'bg-tx-elevated'"
              >
                <div
                  class="flex h-11 shrink-0 items-center justify-between gap-2 py-0 pl-[13px] pr-2.5"
                  :class="isDragging ? 'cursor-grabbing' : 'cursor-grab'"
                  @pointerdown="onFloatingDragStart($event, 'header')"
                >
                  <div class="inline-flex min-w-0 items-center gap-[7px] text-[13px] font-semibold">
                    <span class="shrink-0 text-sm text-tx-brand" :class="project.markIcon" aria-hidden="true" />
                    <span class="min-w-0 truncate">{{ L(project.tabLabel) }}</span>
                  </div>
                  <div class="inline-flex shrink-0 items-center gap-0.5">
                    <TxTooltip :content="copy.searchOutputs">
                      <TxIconButton
                        icon="i-carbon-search"
                        :label="copy.searchOutputs"
                        size="xs"
                        :pressed="searchOpen"
                        @click="searchOpen = !searchOpen"
                      />
                    </TxTooltip>
                    <TxTooltip :content="copy.dockPanel">
                      <TxIconButton
                        icon="i-carbon-open-panel-right"
                        :label="copy.dockPanel"
                        size="xs"
                        @click="toggleDockMode"
                      />
                    </TxTooltip>
                  </div>
                </div>

                <div v-if="searchOpen" class="shrink-0 px-2.5 pb-2 pt-0">
                  <input
                    v-model="searchQuery"
                    type="search"
                    class="h-7 w-full rounded-[7px] border-0 bg-tx-tint px-[9px] text-xs text-tx-primary [box-shadow:inset_0_0_0_1px_var(--tx-border-color-lighter)] outline-none [font-family:inherit] focus:[box-shadow:inset_0_0_0_1.5px_var(--tx-color-primary)]"
                    :placeholder="copy.searchPlaceholder"
                    :aria-label="copy.searchPlaceholder"
                  >
                </div>

                <div class="flex min-h-0 flex-1 flex-col overflow-y-auto">
                  <div class="flex flex-col gap-0.5 px-2 pb-2.5 pt-1.5">
                    <button
                      type="button"
                      class="flex min-h-[30px] w-full cursor-pointer items-center gap-2 rounded-[7px] border-0 bg-transparent px-1.5 py-1 text-left text-[12.5px] text-tx-primary [font-family:inherit] hover:bg-tx-tint focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tx-color-primary)]"
                      :aria-expanded="needsExpanded"
                      @click="needsExpanded = !needsExpanded"
                    >
                      <span class="i-carbon-mail-all shrink-0 text-sm text-tx-subtle" aria-hidden="true" />
                      <span class="min-w-0 flex-1 truncate">{{ copy.needsYou }}</span>
                      <span class="inline-flex shrink-0 items-center gap-[5px]">
                        <span v-if="remainingNeeds > 0" class="h-1.5 w-1.5 rounded-full bg-tx-primary" aria-hidden="true" />
                        <span class="text-xs font-medium tabular-nums text-tx-primary">{{ remainingNeeds }}</span>
                      </span>
                    </button>

                    <div v-if="needsExpanded" class="flex flex-col gap-0.5 pb-1.5 pl-6 pr-1 pt-0.5">
                      <button
                        v-for="(need, nIdx) in project.needsItems"
                        :key="nIdx"
                        type="button"
                        class="flex w-full cursor-pointer items-center gap-1.5 rounded-md border-0 bg-transparent px-1.5 py-1 text-left text-[11.5px] [font-family:inherit] hover:bg-tx-tint focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tx-color-primary)]"
                        :class="resolvedNeeds[`${project.id}:${nIdx}`] ? 'text-tx-muted line-through' : 'text-tx-regular'"
                        @click="toggleNeedResolved(nIdx)"
                      >
                        <span
                          class="i-carbon-checkmark-outline shrink-0 text-[13px]"
                          :class="resolvedNeeds[`${project.id}:${nIdx}`] ? 'text-tx-success' : 'text-tx-brand'"
                          aria-hidden="true"
                        />
                        <span>{{ L(need) }}</span>
                      </button>
                    </div>

                    <div class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                      <span class="i-carbon-in-progress shrink-0 text-sm text-tx-subtle" aria-hidden="true" />
                      <span class="min-w-0 flex-1 truncate">{{ copy.activeTasks }}</span>
                      <TxAvatarGroup :max="3" :size="20" :overlap="5">
                        <TxAvatar
                          v-for="member in MEMBERS"
                          :key="member.id"
                          :name="member.name"
                          :size="20"
                          :background-color="member.bg"
                        />
                      </TxAvatarGroup>
                    </div>

                    <div class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                      <span class="i-carbon-group shrink-0 text-sm text-tx-subtle" aria-hidden="true" />
                      <span class="min-w-0 flex-1 truncate">{{ copy.members }}</span>
                      <TxAvatarGroup :max="3" :size="20" :overlap="5">
                        <TxAvatar
                          v-for="member in MEMBERS.slice(2)"
                          :key="member.id"
                          :name="member.name"
                          :size="20"
                          :background-color="member.bg"
                        />
                      </TxAvatarGroup>
                    </div>
                  </div>

                  <div class="flex flex-col gap-0.5 border-t border-t-solid border-tx-subtle px-2 py-2.5">
                    <div class="flex items-center gap-[5px] px-1.5 pb-1 pt-0 text-[11px] font-medium text-tx-subtle">
                      {{ copy.outputs }} <span class="tabular-nums text-tx-muted">{{ project.outputsTotal }}</span>
                    </div>
                    <button
                      v-for="item in filteredOutputs"
                      :key="item.id"
                      type="button"
                      class="flex min-h-[30px] w-full cursor-pointer items-center gap-2 rounded-[7px] border-0 px-1.5 py-1 text-left text-[12.5px] text-tx-primary [font-family:inherit] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--tx-color-primary)]"
                      :class="openFileId === item.id ? 'bg-tx-primary-soft' : 'bg-transparent hover:bg-tx-tint'"
                      @click="openOutput(item.id)"
                    >
                      <TxIconChip :size="16" :tone="item.tone" variant="soft" :radius="4">
                        <span :class="item.icon" />
                      </TxIconChip>
                      <span class="min-w-0 flex-1 truncate">{{ L(item.title) }}</span>
                      <span class="shrink-0 text-[11px] tabular-nums text-tx-muted">{{ L(item.age) }}</span>
                    </button>
                    <p v-if="searchQuery && !filteredOutputs.length" class="mx-1.5 my-1 text-xs text-tx-muted">
                      {{ copy.noMatches }}
                    </p>
                  </div>

                  <div class="flex flex-col gap-0.5 border-t border-t-solid border-tx-subtle px-2 py-2.5">
                    <div class="flex items-center gap-[5px] px-1.5 pb-1 pt-0 text-[11px] font-medium text-tx-subtle">
                      {{ copy.sources }} <span class="tabular-nums text-tx-muted">{{ project.sourcesTotal }}</span>
                    </div>
                    <div v-for="src in filteredSources" :key="src.id" class="flex min-h-[30px] items-center gap-2 rounded-[7px] px-1.5 py-1 text-left text-[12.5px] text-tx-primary">
                      <span class="shrink-0 text-sm text-tx-subtle" :class="src.icon" aria-hidden="true" />
                      <span class="min-w-0 flex-1 truncate">{{ L(src.name) }}</span>
                      <span v-if="src.live" class="shrink-0 text-[11px] font-medium text-tx-subtle">{{ copy.live }}</span>
                      <span v-else class="shrink-0 text-[11px] tabular-nums text-tx-muted">{{ L(src.detail) }}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </Transition>

          <!-- Decorative playback pointer (only during scripted @enter demo) -->
          <div
            v-if="ghostCursor.visible"
            class="pointer-events-none absolute left-0 top-0 z-[35] transition-transform duration-[420ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
            :style="{ transform: `translate3d(${ghostCursor.x}px, ${ghostCursor.y}px, 0)` }"
            aria-hidden="true"
          >
            <span
              v-if="ghostCursor.kind === 'resize'"
              class="-ml-3 -mt-3 inline-flex h-6 w-6 items-center justify-center rounded-full bg-[var(--tx-text-color-primary)] text-[13px] [color:var(--tx-bg-color)] [box-shadow:0_0_0_2px_var(--tx-bg-color),0_4px_10px_color-mix(in_srgb,var(--tx-color-black)_22%,transparent)]"
            >
              <span class="i-carbon-arrows-horizontal" />
            </span>
            <span
              v-else
              class="-ml-2 -mt-2 block h-4 w-4 rounded-full bg-[color-mix(in_srgb,var(--tx-text-color-primary)_82%,transparent)] transition-transform duration-[120ms] ease-out [box-shadow:0_0_0_2px_var(--tx-bg-color),0_3px_8px_color-mix(in_srgb,var(--tx-color-black)_20%,transparent)] motion-reduce:transition-none"
              :class="ghostCursor.kind === 'press' && 'scale-[0.76]'"
            />
          </div>

          <!-- Stage-scoped feedback toast (inert while closed) -->
          <div
            class="absolute bottom-4 right-4 z-30"
            :inert="!toast.open"
            @pointerenter="onToastPointerEnter"
            @pointerleave="onToastPointerLeave"
            @focusin="onToastFocusIn"
            @focusout="onToastFocusOut"
          >
            <TxToastPanel :open="toast.open" side="above" :stack="0" :tether="false">
              <span class="text-[12.5px] text-tx-primary">{{ toast.text }}</span>
            </TxToastPanel>
          </div>
        </div>

        <span class="sr-only" role="status" aria-live="polite">{{ liveText }}</span>
      </div>
    </template>
  </TemplateFrame>
</template>
