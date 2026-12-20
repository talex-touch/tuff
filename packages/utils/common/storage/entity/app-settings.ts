import type {
  BuiltinLauncherWidgetType,
  CoreBoxWidgetsSetting,
  LauncherWidgetCardConfig,
} from '../../../core-box/launcher-widgets'
import type { ReasoningEffortSetting } from '../../../intelligence/reasoning-effort'
import type { AppRegionBucket, UserPersonaId } from '../../../search/app-catalog/types'
import type { LocalAiCliProviderId } from '../../../transport/events/local-ai-cli'
import type { LayoutAtomConfig, LayoutCanvasConfig } from './layout-atom-types'
import {
  DEFAULT_CORE_BOX_WIDGETS_SETTING,
  normalizeCoreBoxWidgetsSetting,
} from '../../../core-box/launcher-widgets'
import { DEFAULT_REASONING_EFFORT_SETTING } from '../../../intelligence/reasoning-effort'
import { APP_REGION_BUCKETS, USER_PERSONA_IDS } from '../../../search/app-catalog/types'

export type {
  BuiltinLauncherWidgetType,
  CoreBoxWidgetsSetting,
  LauncherWidgetCardConfig,
}
export {
  DEFAULT_CORE_BOX_WIDGETS_SETTING,
  normalizeCoreBoxWidgetsSetting,
}

export const VOICE_POLISH_STRENGTHS = ['natural', 'structured', 'deep'] as const
export type VoicePolishStrength = typeof VOICE_POLISH_STRENGTHS[number]
export const DEFAULT_VOICE_POLISH_STRENGTH: VoicePolishStrength = 'deep'

export const BROWSER_DARK_MODES = ['off', 'auto', 'force'] as const
export type BrowserDarkMode = typeof BROWSER_DARK_MODES[number]
export const DEFAULT_BROWSER_DARK_MODE: BrowserDarkMode = 'auto'

export const MAX_BROWSER_HOST_LIST_ENTRIES = 500
export const MAX_BROWSER_ADBLOCK_CUSTOM_RULES = 500
export const MAX_BROWSER_ADBLOCK_RULE_LENGTH = 512

export interface BrowserAdblockSettings {
  enabled: boolean
  disabledHosts: string[]
  customRules: string[]
}

export interface BrowserDarkModeSettings {
  mode: BrowserDarkMode
  excludedHosts: string[]
}

export interface BrowserWorkspaceSettings {
  adblock: BrowserAdblockSettings
  darkMode: BrowserDarkModeSettings
}

export const DEFAULT_BROWSER_WORKSPACE_SETTINGS: {
  readonly adblock: Readonly<{
    enabled: boolean
    disabledHosts: readonly string[]
    customRules: readonly string[]
  }>
  readonly darkMode: Readonly<{
    mode: BrowserDarkMode
    excludedHosts: readonly string[]
  }>
} = Object.freeze({
  adblock: Object.freeze({
    enabled: true,
    disabledHosts: Object.freeze([] as string[]),
    customRules: Object.freeze([] as string[]),
  }),
  darkMode: Object.freeze({
    mode: DEFAULT_BROWSER_DARK_MODE,
    excludedHosts: Object.freeze([] as string[]),
  }),
})

export function normalizeBrowserDarkMode(value: unknown): BrowserDarkMode {
  return value === 'off' || value === 'auto' || value === 'force'
    ? value
    : DEFAULT_BROWSER_DARK_MODE
}

function hasControlOrWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x20 || code === 0x7F)
      return true
  }
  return false
}

export function normalizeBrowserHost(value: unknown): string | null {
  if (typeof value !== 'string')
    return null
  const trimmed = value.trim()
  if (!trimmed)
    return null

  const hasScheme = trimmed.includes('://')
  if (hasScheme) {
    if (!/^https?:\/\//i.test(trimmed))
      return null
    // Extract only the scheme + authority slice so valid long URL paths/queries (e.g. > 2048 chars
    // up to policy.ts's 8192-char guest URL limit) still resolve their hostname cleanly.
    const schemeEnd = trimmed.indexOf('://')
    const authorityStart = schemeEnd + 3
    let authorityEnd = trimmed.length
    for (let i = authorityStart; i < trimmed.length; i++) {
      const ch = trimmed.charCodeAt(i)
      if (ch === 47 || ch === 63 || ch === 35) { // '/', '?', '#'
        authorityEnd = i
        break
      }
    }
    const originSlice = trimmed.slice(0, authorityEnd)
    if (originSlice.length > 2048 || hasControlOrWhitespace(originSlice))
      return null
    try {
      const parsed = new URL(originSlice)
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
        return null
      if (parsed.username || parsed.password)
        return null
      const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
      if (!host || host.length > 253)
        return null
      return host
    }
    catch {
      return null
    }
  }

  if (trimmed.length > 2048 || hasControlOrWhitespace(trimmed))
    return null
  if (trimmed.includes('/') || trimmed.includes('?') || trimmed.includes('#') || trimmed.includes('@'))
    return null

  try {
    const parsed = new URL(`https://${trimmed}`)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
      return null
    if (parsed.username || parsed.password)
      return null
    if (parsed.pathname !== '/' || parsed.search !== '' || parsed.hash !== '')
      return null
    const host = parsed.hostname.toLowerCase().replace(/\.+$/, '')
    if (!host || host.length > 253)
      return null
    return host
  }
  catch {
    return null
  }
}

export function normalizeBrowserHostList(
  value: unknown,
  maxEntries: number = MAX_BROWSER_HOST_LIST_ENTRIES,
): string[] {
  if (!Array.isArray(value) || maxEntries <= 0)
    return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    const host = normalizeBrowserHost(item)
    if (!host || seen.has(host))
      continue
    seen.add(host)
    result.push(host)
    if (result.length >= maxEntries)
      break
  }
  return result
}

export function normalizeBrowserAdblockCustomRules(
  value: unknown,
  maxRules: number = MAX_BROWSER_ADBLOCK_CUSTOM_RULES,
): string[] {
  if (!Array.isArray(value) || maxRules <= 0)
    return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string')
      continue
    const rule = item.replace(/[\r\n]+/g, '').trim()
    if (!rule || rule.length > MAX_BROWSER_ADBLOCK_RULE_LENGTH || seen.has(rule))
      continue
    seen.add(rule)
    result.push(rule)
    if (result.length >= maxRules)
      break
  }
  return result
}

export function normalizeBrowserWorkspaceSettings(value: unknown): BrowserWorkspaceSettings {
  const source = isSettingRecord(value) ? value : {}
  const adblock = isSettingRecord(source.adblock) ? source.adblock : {}
  const darkMode = isSettingRecord(source.darkMode) ? source.darkMode : {}

  return {
    adblock: {
      enabled: typeof adblock.enabled === 'boolean'
        ? adblock.enabled
        : DEFAULT_BROWSER_WORKSPACE_SETTINGS.adblock.enabled,
      disabledHosts: normalizeBrowserHostList(adblock.disabledHosts),
      customRules: normalizeBrowserAdblockCustomRules(adblock.customRules),
    },
    darkMode: {
      mode: normalizeBrowserDarkMode(darkMode.mode),
      excludedHosts: normalizeBrowserHostList(darkMode.excludedHosts),
    },
  }
}

export function normalizeVoicePolishStrength(value: unknown): VoicePolishStrength {
  return value === 'natural' || value === 'structured' || value === 'deep'
    ? value
    : DEFAULT_VOICE_POLISH_STRENGTH
}

/**
 * Where dictation takes its transcript from.
 *
 * The three states order the channels the Intelligence page already binds; none of them invents a
 * route. `cloud` and `local` keep only their own kind of channel, and `hybrid` prefers an
 * on-device one and falls back to the cloud when none can run.
 */
export const VOICE_ASR_SOURCES = ['cloud', 'local', 'hybrid'] as const
export type VoiceAsrSource = typeof VOICE_ASR_SOURCES[number]
/**
 * Hybrid by default: it is the only state that cannot leave an existing setup unroutable. A
 * profile whose channels are all cloud, or all on-device, behaves exactly as it did before the
 * preference existed.
 */
export const DEFAULT_VOICE_ASR_SOURCE: VoiceAsrSource = 'hybrid'

export function normalizeVoiceAsrSource(value: unknown): VoiceAsrSource {
  return value === 'cloud' || value === 'local' || value === 'hybrid'
    ? value
    : DEFAULT_VOICE_ASR_SOURCE
}

/**
 * Whether recognitions are kept as records (source audio and transcript).
 *
 * On by default, so a profile that never touched the switch keeps them. A stored value that is not
 * a boolean reads as off: keeping audio nobody agreed to is the failure that matters here.
 */
export function normalizeVoiceHistoryEnabled(value: unknown): boolean {
  return value === undefined || value === true
}

/**
 * How long local recognition history rows and their retained WAV recordings are kept before
 * automatic expiration cleanup purges them.
 *
 * Defaults to `30d` (one month). `off` disables local history/audio retention alongside
 * `historyEnabled: false`.
 */
export const VOICE_HISTORY_RETENTION_OPTIONS = ['7d', '30d', 'off'] as const
export type VoiceHistoryRetention = typeof VOICE_HISTORY_RETENTION_OPTIONS[number]
export const DEFAULT_VOICE_HISTORY_RETENTION: VoiceHistoryRetention = '30d'

const DAY_MS = 24 * 60 * 60 * 1000

export const VOICE_HISTORY_RETENTION_MS: Readonly<Record<VoiceHistoryRetention, number | null>> = Object.freeze({
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
  off: null,
})

export function normalizeVoiceHistoryRetention(value: unknown): VoiceHistoryRetention {
  return value === '7d' || value === '30d' || value === 'off'
    ? value
    : DEFAULT_VOICE_HISTORY_RETENTION
}

export function resolveVoiceHistoryRetentionMs(value: unknown): number | null {
  return VOICE_HISTORY_RETENTION_MS[normalizeVoiceHistoryRetention(value)]
}

/**
 * Effective local retention gate combining the boolean toggle and the retention window selector.
 *
 * Turning either `historyEnabled` off or `historyRetention` to `'off'` stops writing new local
 * transcripts and audio files.
 */
export function isVoiceHistoryRetentionActive(
  voiceInput: { historyEnabled?: unknown, historyRetention?: unknown } | undefined,
): boolean {
  if (!normalizeVoiceHistoryEnabled(voiceInput?.historyEnabled))
    return false
  return normalizeVoiceHistoryRetention(voiceInput?.historyRetention) !== 'off'
}

export const VOICE_DICTIONARY_SOURCES = ['manual', 'auto'] as const
export type VoiceDictionarySource = typeof VOICE_DICTIONARY_SOURCES[number]

export interface VoiceDictionaryEntry {
  term: string
  source: VoiceDictionarySource
  createdAt: number
}

const MAX_VOICE_DICTIONARY_ENTRIES = 200
const MAX_VOICE_DICTIONARY_TERM_LENGTH = 64

export function normalizeVoiceDictionaryEntries(
  entries: unknown,
  legacyCustomWords?: unknown,
): VoiceDictionaryEntry[] {
  const seen = new Set<string>()
  const normalized: VoiceDictionaryEntry[] = []

  const append = (rawTerm: unknown, source: VoiceDictionarySource, createdAt: unknown): void => {
    if (normalized.length >= MAX_VOICE_DICTIONARY_ENTRIES || typeof rawTerm !== 'string')
      return
    const term = rawTerm.trim().slice(0, MAX_VOICE_DICTIONARY_TERM_LENGTH)
    if (!term || seen.has(term))
      return
    seen.add(term)
    const timestamp = typeof createdAt === 'number' && Number.isFinite(createdAt) && createdAt >= 0
      ? Math.floor(createdAt)
      : 0
    normalized.push({ term, source, createdAt: timestamp })
  }

  if (Array.isArray(entries)) {
    for (const item of entries) {
      if (!item || typeof item !== 'object' || Array.isArray(item))
        continue
      const record = item as Record<string, unknown>
      const source: VoiceDictionarySource = record.source === 'auto' ? 'auto' : 'manual'
      append(record.term, source, record.createdAt)
    }
  }

  if (Array.isArray(legacyCustomWords)) {
    for (const word of legacyCustomWords) {
      append(word, 'manual', 0)
    }
  }

  return normalized
}

const LEARNED_TERM_TOKEN_PATTERN = /[A-Za-z][A-Za-z0-9._+-]{1,39}|[\p{Script=Han}]{2,12}/gu
const LEARNED_TERM_STOPWORDS = new Set([
  'the',
  'and',
  'for',
  'that',
  'this',
  'with',
  'from',
  'have',
  'will',
  'just',
  'not',
  'are',
  'was',
  'were',
  'been',
  'into',
  'about',
  'also',
  'then',
  'than',
  'when',
  'what',
  'which',
  'where',
  'there',
  'their',
  'they',
  'them',
  'your',
  'ours',
])

/**
 * Extracts newly introduced terms from a manual transcript edit so they can be auto-added to the
 * local voice dictionary with `source: 'auto'`.
 */
export function extractLearnedVoiceTerms(beforeText: string, afterText: string, maxTerms = 5): string[] {
  const before = beforeText.trim()
  const after = afterText.trim()
  if (!after || before === after)
    return []

  const existingLower = new Set(
    (before.match(LEARNED_TERM_TOKEN_PATTERN) ?? []).map(token => token.toLowerCase()),
  )
  const learned: string[] = []
  const seen = new Set<string>()
  const limit = Math.max(1, Math.min(20, Math.floor(maxTerms)))

  for (const token of after.match(LEARNED_TERM_TOKEN_PATTERN) ?? []) {
    const trimmed = token.trim()
    const lower = trimmed.toLowerCase()
    if (!trimmed || trimmed.length < 2 || trimmed.length > 40)
      continue
    if (existingLower.has(lower) || seen.has(trimmed))
      continue
    if (LEARNED_TERM_STOPWORDS.has(lower))
      continue
    // Prefer newly introduced specialized Latin/mixed tokens or short CJK terms absent from raw text.
    if (/^[a-z]+$/.test(trimmed) && trimmed.length < 4)
      continue
    seen.add(trimmed)
    learned.push(trimmed)
    if (learned.length >= limit)
      break
  }

  return learned
}

/**
 * Who last set `voiceInput.enabled`: the Settings switch, or the sign-in that turned it on.
 *
 * Absent means nobody has — the profile is still on its default.
 */
export type VoiceInputEnabledSource = 'user' | 'sign-in'

/**
 * What CoreBox's ⌘1–⌘0 does with the numbered result.
 *
 * `execute` runs it; `locate` only moves the selection onto it. Both are reasonable, so it is a
 * preference rather than a fixed rule, and the default is `execute`: the digits name a single
 * result, and a gesture that names one thing reads as "this one", not "highlight this one".
 */
export const CORE_BOX_QUICK_SELECT_ACTIONS = ['execute', 'locate'] as const
export type CoreBoxQuickSelectAction = typeof CORE_BOX_QUICK_SELECT_ACTIONS[number]
export const DEFAULT_CORE_BOX_QUICK_SELECT_ACTION: CoreBoxQuickSelectAction = 'execute'

export function normalizeCoreBoxQuickSelectAction(value: unknown): CoreBoxQuickSelectAction {
  return value === 'execute' || value === 'locate' ? value : DEFAULT_CORE_BOX_QUICK_SELECT_ACTION
}

/**
 * Whether interrupted conversations, background agent runs, automations, and crashed windows
 * automatically recover on startup.
 *
 * Enabled by default so profiles saved before this key existed recover automatically; only an
 * explicit `false` disables startup recovery.
 */
export function normalizeAutoResumeOnStartup(value: unknown): boolean {
  return value !== false
}

export const MAX_APP_SEARCH_RANKING_PERSONAS = 2

export type AppSearchRankingRegion = 'auto' | AppRegionBucket

export interface AppSearchRankingSettings {
  priorEnabled: boolean
  region: AppSearchRankingRegion
  personas: UserPersonaId[]
  catalogAutoUpdate: boolean
}

export interface AppSearchSettings {
  ranking: AppSearchRankingSettings
}

export const DEFAULT_APP_SEARCH_RANKING_SETTINGS: Readonly<{
  priorEnabled: boolean
  region: AppSearchRankingRegion
  personas: readonly UserPersonaId[]
  catalogAutoUpdate: boolean
}> = Object.freeze({
  priorEnabled: true,
  region: 'auto',
  personas: Object.freeze([] as UserPersonaId[]),
  catalogAutoUpdate: true,
})

const VALID_APP_SEARCH_REGION_SET: ReadonlySet<string> = new Set(APP_REGION_BUCKETS)
const VALID_APP_SEARCH_PERSONA_SET: ReadonlySet<string> = new Set(USER_PERSONA_IDS)

export function normalizeAppSearchRankingRegion(value: unknown): AppSearchRankingRegion {
  if (value === 'auto')
    return 'auto'
  if (typeof value === 'string' && VALID_APP_SEARCH_REGION_SET.has(value))
    return value as AppRegionBucket
  return DEFAULT_APP_SEARCH_RANKING_SETTINGS.region
}

export function normalizeAppSearchRankingPersonas(
  value: unknown,
  maxPersonas: number = MAX_APP_SEARCH_RANKING_PERSONAS,
): UserPersonaId[] {
  if (!Array.isArray(value) || maxPersonas <= 0)
    return []
  const seen = new Set<UserPersonaId>()
  const result: UserPersonaId[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !VALID_APP_SEARCH_PERSONA_SET.has(item))
      continue
    const persona = item as UserPersonaId
    if (seen.has(persona))
      continue
    seen.add(persona)
    result.push(persona)
    if (result.length >= maxPersonas)
      break
  }
  return result
}

export function normalizeAppSearchRankingSettings(value: unknown): AppSearchRankingSettings {
  const source = isSettingRecord(value) ? value : {}
  return {
    priorEnabled: typeof source.priorEnabled === 'boolean'
      ? source.priorEnabled
      : DEFAULT_APP_SEARCH_RANKING_SETTINGS.priorEnabled,
    region: normalizeAppSearchRankingRegion(source.region),
    personas: normalizeAppSearchRankingPersonas(source.personas),
    catalogAutoUpdate: typeof source.catalogAutoUpdate === 'boolean'
      ? source.catalogAutoUpdate
      : DEFAULT_APP_SEARCH_RANKING_SETTINGS.catalogAutoUpdate,
  }
}

/** Default layout atom for 'simple' preset */
const defaultLayoutAtomSimple: LayoutAtomConfig = {
  preset: 'simple',
  header: { border: 'solid', height: 26, blur: false },
  aside: { position: 'left', width: 68, border: 'solid', collapsed: false },
  view: { radius: [0, 0, 0, 0], shadow: 'none', padding: 0, background: 'transparent' },
  nav: { style: 'icon', activeIndicator: 'dot' },
}

const defaultLayoutCanvasConfig: LayoutCanvasConfig = {
  enabled: false,
  preset: 'simple',
  columns: 12,
  rowHeight: 24,
  gap: 8,
  items: [
    { id: 'header', area: 'header', x: 0, y: 0, w: 12, h: 2, minW: 6, minH: 1 },
    { id: 'aside', area: 'aside', x: 0, y: 2, w: 2, h: 10, minW: 1, minH: 4 },
    { id: 'view', area: 'view', x: 2, y: 2, w: 10, h: 10, minW: 4, minH: 4 },
  ],
}

/**
 * Default configuration object for application settings
 */
const _appSettingOriginData = {
  autoStart: false,
  defaultApp: 0,
  plugin: {
    sync: 0,
    syncLatest: false,
    dataSync: false,
  },
  sync: {
    /**
     * Whether sync is currently enabled.
     * Login flow will auto-enable this unless the user has overridden it.
     */
    enabled: false,
    /**
     * Whether user manually changed sync preference.
     * Once true, login auto-enable will no longer override this choice.
     */
    userOverridden: false,
    /**
     * Timestamp when sync was auto-enabled by login flow.
     */
    autoEnabledAt: '',
    /**
     * Timestamp of latest successful sync-related activity.
     * Used for user-facing status display (best-effort, client-side).
     */
    lastActivityAt: '',
    /**
     * Timestamp of latest successful push activity.
     */
    lastPushAt: '',
    /**
     * Timestamp of latest successful pull activity.
     */
    lastPullAt: '',
    /**
     * Runtime sync status for UI visibility.
     */
    status: 'idle' as 'idle' | 'syncing' | 'paused' | 'error',
    /**
     * Timestamp of latest successful sync task (pull or push).
     */
    lastSuccessAt: '',
    /**
     * Timestamp of latest sync error.
     */
    lastErrorAt: '',
    /**
     * Latest sync error code.
     */
    lastErrorCode: '',
    /**
     * Latest sync error message.
     */
    lastErrorMessage: '',
    /**
     * Consecutive sync failure counter.
     */
    consecutiveFailures: 0,
    /**
     * Pending sync queue depth (best-effort).
     */
    queueDepth: 0,
    /**
     * Next scheduled pull timestamp.
     */
    nextPullAt: '',
    /**
     * Latest pulled cursor for incremental sync.
     */
    cursor: 0,
    /**
     * Local op sequence for push ordering.
     */
    opSeq: 0,
    /**
     * Timestamp of latest conflict observed during push.
     */
    lastConflictAt: '',
    /**
     * Count of latest conflicts observed during push.
     */
    lastConflictCount: 0,
    /**
     * If sync is blocked by a policy/error class.
     */
    blockedReason: '' as '' | 'quota' | 'device' | 'auth',
  },
  auth: {
    deviceId: '',
    deviceName: '',
    devicePlatform: '',
    /**
     * User-chosen Nexus base URL. Empty follows the Nexus runtime server mode; only an explicit
     * build-time `TUFF_NEXUS_BASE_URL` outranks it. Changing it drops the stored account
     * credential, because a token issued by one Nexus origin is not valid at another.
     */
    nexusBaseUrl: '',
  },
  dev: {
    autoCloseDev: true,
    runtimeServer: 'production' as 'production' | 'local',
    developerMode: false,
    advancedSettings: false,
  },
  lang: {
    followSystem: true,
    locale: 'zh-CN',
  },
  keyBind: {
    summon: 'CTRL + E',
    home: 0,
    plugins: 0,
    settings: 0,
  },
  betaFeatures: {
    screenshot: false,
    voiceDictation: false,
    voiceQuickEdit: false,
    omniPanel: false,
    browserWorkspace: true,
    herdrRuntime: true,
    secretVault: false,
    sessionOrchestration: false,
    coreBoxWidgets: false,
  },
  browserWorkspace: {
    adblock: {
      enabled: true,
      disabledHosts: [] as string[],
      customRules: [] as string[],
    },
    darkMode: {
      mode: DEFAULT_BROWSER_DARK_MODE as BrowserDarkMode,
      excludedHosts: [] as string[],
    },
  },
  omniPanel: {
    enableShortcut: false,
    enableMouseLongPress: false,
    mouseLongPressDurationMs: 600,
    autoMountFirstFeatureOnPluginInstall: true,
    featureHub: {
      items: [] as Array<Record<string, unknown>>,
    },
  },
  localAiCli: {
    enabled: false,
    defaultProvider: null as null | LocalAiCliProviderId,
    terminalFontFamily: '',
    providers: {
      'pi': { enabled: false, executableOverride: '' },
      'codex': { enabled: false, executableOverride: '' },
      'claude': { enabled: false, executableOverride: '' },
      'oh-my-pi': { enabled: false, executableOverride: '' },
      'antigravity': { enabled: false, executableOverride: '' },
      'opencode': { enabled: false, executableOverride: '' },
      'gemini': { enabled: false, executableOverride: '' },
      'kiro': { enabled: false, executableOverride: '' },
      'cursor': { enabled: false, executableOverride: '' },
    },
  } as LocalAiCliSetting,
  herdrCore: {
    autoStart: true,
    socketPath: '',
    session: 'default',
    binaryPath: '',
  },
  sessionOrchestration: {
    defaultLeadExecutorProfileId: 'default-pi',
    maxConcurrentChildren: 4,
    maxAutoTurnsWithoutHuman: 12,
  },
  voiceWake: {
    enabled: false,
    wakeWords: ['阿洛', 'aler'],
    language: 'zh-CN',
    continuous: true,
    cooldownMs: 2200,
    openPanelOnWake: true,
  },
  voiceInput: {
    enabled: false,
    language: 'zh',
    polishEnabled: true,
    polishStrength: DEFAULT_VOICE_POLISH_STRENGTH as VoicePolishStrength,

    /**
     * 采集时是否运行 RNNoise 谱降噪。
     *
     * 默认关闭：云端识别模型本身就是在带噪语音上训练的，降噪引入的频谱失真有可能比它
     * 去掉的噪声更伤准确率。这个取舍能测，所以做成带默认值的偏好，而不是写死在链路里。
     *
     * 与它无关的是采集链路里常开的高通与抗混叠滤波——那两个是缺陷修复，不是偏好。
     */
    noiseSuppression: false,

    /** 保留识别记录（源音频与转录）。默认开启，用户可在设置里关闭；读取统一走 `normalizeVoiceHistoryEnabled`。 */
    historyEnabled: true,

    /** 识别记录与本地源音频保留期限（默认 30 天 / 1 个月）。 */
    historyRetention: DEFAULT_VOICE_HISTORY_RETENTION as VoiceHistoryRetention,

    /**
     * 识别来源偏好：云端 / 本地 / 混合。
     *
     * 它不接管「智能」页的渠道绑定，只在绑定已经给出的候选里按类别排序，所以默认值必须
     * 是唯一不会让既有配置失去路由的那个。
     */
    source: DEFAULT_VOICE_ASR_SOURCE as VoiceAsrSource,
  } as {
    enabled: boolean
    language: string
    polishEnabled: boolean
    polishStrength: VoicePolishStrength
    noiseSuppression: boolean
    historyEnabled: boolean
    historyRetention?: VoiceHistoryRetention
    source: VoiceAsrSource
    enabledSource?: VoiceInputEnabledSource
    customWords?: string[]
    dictionaryEntries?: VoiceDictionaryEntry[]
  },
  clipboard: {
    /**
     * 剪贴板内容分类与按类保留。
     *
     * 放在这里而不是隐私策略的类别表里：那张表同时也是数据域清单，每一项都要有自己的
     * data owner（inspect / export / preview / delete）。而「剪贴板里的验证码」不是
     * 独立数据域——它和普通剪贴板记录同表、同 owner、删除路径一样，为三个开关造两个
     * 假数据域，代价和语义都不对。
     */

    /**
     * 验证码的保留时长，毫秒。一次性码被粘贴的那一刻就作废了，留满类别的 90 天等于让
     * 一个还能用的凭据在明文表里躺三个月。
     */
    verificationCodeRetentionMs: 60 * 60 * 1000,

    /**
     * 密钥类记录是否永不被自动清理。
     *
     * 关掉它，API key、私钥、连接串就和普通文本一样按类别策略过期——这是「我不想让
     * 密钥永久留在库里」的合理选择，所以留了开关，但默认开着。
     */
    protectSecrets: true,

    /**
     * 额外的密钥前缀，用于自建网关下发的 key。
     *
     * 内置的通用规则只认「小写字母前缀 + 高熵体」的形状；自建网关（sub2api 之类）的
     * 前缀是每个部署自己配的值，硬编码任何一个都既会漏又会误报。填进来的前缀会跳过
     * 熵检查直接命中。
     */
    customKeyPrefixes: [] as string[],
  },
  beginner: {
    init: false,
  },
  security: {
    /**
     * 最近一次已上报的 machine_code_hash（用于避免重复上报）。
     * 注意：这是 hash（摘要），不含原始硬件信息。
     */
    machineCodeHash: '',
    /**
     * 最近一次上报时间（ISO 字符串，可选，仅用于调试/排查）。
     */
    machineCodeAttestedAt: '',
  },
  tools: {
    /**
     * Lets the model pull web, file, clipboard and related context on demand instead of making
     * the user pick tools per message.
     *
     * Lives here rather than on the composer because the composer switch and the settings row are
     * the same preference: a local `ref` in the composer would reset on every navigation and would
     * have nothing for 「设置 · 插件与工具」 to manage.
     */
    autoContext: true,
    /**
     * Whether a blank Home conversation shows personal-assistant recommendations: the opening
     * greeting line under the header and the suggestion cards under the composer (the guide or
     * 「为你准备」). Off by default (Beta): users must explicitly opt in. Only an explicit `true`
     * turns it on — a config saved before the key existed reads as off.
     */
    homeRecommendations: false,
    /**
     * Whether a blank Home conversation opens with a line the model writes from recent titles and
     * project names. Off by default: it is a model call on the composer's route every time Home is
     * blank, paid from the user's quota without them asking. Off means the local template. Only an
     * explicit `true` turns it on — a config saved before the key existed reads as off.
     */
    homeAiOpening: false,
    /**
     * Whether the assistant may run tools (search, read, open) at all.
     *
     * Off by default and deliberately separate from `autoContext`: pulling
     * context in is passive, whereas a tool call reaches out and touches the
     * user's machine — that has to be something they turned on.
     *
     * Kept in step with `agentToolsMode` (`agentTools = mode !== 'off'`) so a
     * build that predates modes still reads the user's intent.
     */
    agentTools: false,
    /**
     * How the composer's permission pill answers tool calls: `off` closes the
     * gateway, `review` confirms every call, `full` auto-approves at the gate.
     *
     * Settings stored before this field exists hydrate without it (top-level
     * `Object.assign` replaces `tools` wholesale), so readers must treat
     * `undefined` + `agentTools: true` as `review` — the migration path.
     */
    agentToolsMode: 'off' as 'off' | 'review' | 'full',
    autoPaste: {
      enable: true,
      time: 5,
    },
    autoHide: true,
    autoClear: 300,
    clipboardPolling: {
      interval: 5,
      lowBatteryPolicy: {
        enable: true,
        interval: 10,
      },
    },
  },
  conversation: {
    /**
     * The model pinned in the home model pill, or `null` for Tuff auto-routing.
     *
     * An object, not a `providerId:model` string: local model ids carry their own colon
     * (`qwen2.5:3b`). Readers resolve it against the currently loaded options and fall back to
     * auto when it does not resolve, but never clear it — a provider that is temporarily
     * unavailable (the pi CLI not running) must not cost the user their choice.
     */
    model: null as null | { providerId: string, model: string },
    /** Starred rows of the home model menu, in the order they were starred. */
    favoriteModels: [] as Array<{ providerId: string, model: string }>,
    /**
     * The reasoning effort the composer asks for, for every model — one global choice, like the
     * pinned model. `auto` sends nothing, so each route keeps its own default. Switching to a model
     * that cannot take the stored level never rewrites it: the level simply is not sent there.
     */
    reasoningEffort: DEFAULT_REASONING_EFFORT_SETTING as ReasoningEffortSetting,
    /**
     * Whether to show turn execution metrics (latency, token speed, model, coordinator)
     * at the bottom of assistant message bubbles.
     */
    showTurnMetrics: true,
    /**
     * Whether interrupted conversations, background agent runs, automations, and crashed windows
     * automatically recover on startup.
     */
    autoResumeOnStartup: true,
  },
  dashboard: {
    enable: false,
  },
  search: {
    ranking: {
      priorEnabled: DEFAULT_APP_SEARCH_RANKING_SETTINGS.priorEnabled,
      region: DEFAULT_APP_SEARCH_RANKING_SETTINGS.region as AppSearchRankingRegion,
      personas: [] as UserPersonaId[],
      catalogAutoUpdate: DEFAULT_APP_SEARCH_RANKING_SETTINGS.catalogAutoUpdate,
    } as AppSearchRankingSettings,
  },
  searchEngine: {
    logsEnabled: false,
  },
  quickOps: {
    enabled: true,
    showRunningSessionsInCoreBox: true,
    allowStatefulTools: true,
    allowNetworkTools: true,
    allowFileTools: true,
    allowSystemTools: true,
    allowDeveloperTools: true,
    allowHighRiskTools: false,
    defaultKeepAwakeDurationMinutes: 60,
    defaultSystemAwakeDurationMinutes: 60,
    defaultTimerDurationMinutes: 25,
    defaultTimerExtendMinutes: 5,
    defaultPomodoroFocusMinutes: 25,
    defaultPomodoroBreakMinutes: 5,
    pomodoroTemplates: {
      classic: true,
      long: true,
      custom: [] as Array<{
        name: string
        aliases: string[]
        focusMinutes: number
        breakMinutes: number
        enabled: boolean
      }>,
    },
    defaultScreenCleanDurationSeconds: 60,
    defaultScreenCleanMode: 'black' as 'black' | 'white',
    allowPublicIpLookup: false,
  },
  diagnostics: {
    verboseLogs: false,
  },
  network: {
    timeout: 15000,
    retry: {
      maxRetries: 2,
      baseDelayMs: 400,
      maxDelayMs: 5000,
      backoffFactor: 2,
      retryOnNetworkError: true,
      retryOnTimeout: true,
      retryableStatusCodes: [408, 425, 429, 500, 502, 503, 504],
    },
    cooldown: {
      failureThreshold: 1,
      cooldownMs: 3000,
      autoResetOnSuccess: true,
    },
    proxy: {
      mode: 'system' as 'direct' | 'system' | 'custom',
      custom: {
        httpProxy: '',
        httpsProxy: '',
        socksProxy: '',
        pacUrl: '',
        bypass: [] as string[],
      },
      authRef: '',
    },
  },
  recommendation: {
    enabled: true,
    maxItems: 10,
    showReason: true,
    semantic: {
      localVectorEnabled: true,
      aiRerankEnabled: false,
      aiEmbeddingEnabled: false,
    },
    contextSources: {
      time: true,
      foregroundApp: true,
      clipboard: true,
      selection: true,
      network: true,
      focus: true,
      power: true,
      location: true,
    },
  },
  downloadCenter: {
    viewMode: 'detailed' as 'detailed' | 'compact',
  },
  animation: {
    listItemStagger: false,
    resultTransition: false,
    coreBoxResize: true,
    autoDisableOnLowBattery: true,
  },
  viewCache: {
    maxCachedViews: 4,
    hotCacheDurationMs: 120000,
  },
  background: {
    /** 背景图来源: 'auto' | 'none' | 'bing' | 'custom' | 'folder' | 'desktop' */
    source: 'none' as 'auto' | 'none' | 'bing' | 'custom' | 'folder' | 'desktop',
    /** 自定义背景图路径 */
    customPath: '',
    /** 文件夹路径 */
    folderPath: '',
    /** 文件夹轮播间隔（分钟） */
    folderIntervalMinutes: 30,
    /** 文件夹轮播是否随机 */
    folderRandom: true,
    /** 背景图模糊度 0-20 */
    blur: 0,
    /** 背景图透明度 10-100 */
    opacity: 100,
    /** 背景图滤镜 */
    filter: {
      brightness: 100,
      contrast: 100,
      saturate: 100,
    },
    /** 桌面壁纸路径 */
    desktopPath: '',
    /** 壁纸库信息 */
    library: {
      enabled: false,
      folderStoredPath: '',
      fileStoredPath: '',
    },
    /** 云同步配置 */
    sync: {
      enabled: false,
    },
  },
  coreBox: {
    /** 自定义 placeholder 文本，空则使用默认 */
    customPlaceholder: '',
    /**
     * ⌘1–⌘0 的行为：执行对应结果，或只把选中项移过去。读的地方要过
     * {@link normalizeCoreBoxQuickSelectAction}：旧配置没有这个键，手改的配置也可能是别的值。
     */
    quickSelectAction: DEFAULT_CORE_BOX_QUICK_SELECT_ACTION as CoreBoxQuickSelectAction,
    /**
     * CoreBox 空查询态顶栏小组件行配置。读的地方统一走 {@link normalizeCoreBoxWidgetsSetting}，
     * 保证缺失字段、非法 span、超限卡片与跨版本未知 widgetType 均安全归一化。
     */
    widgets: {
      hidden: false,
      maskTitles: false,
      cards: [] as LauncherWidgetCardConfig[],
    } as CoreBoxWidgetsSetting,
  },
  window: {
    closeToTray: true,
    startMinimized: false,
    startSilent: true,
  },
  shell: {
    /**
     * Sidebar width in px while expanded. Clamped on read — a hand-edited config or a
     * cross-version rollback can carry a value outside the range the UI allows.
     */
    sidebarWidth: 260,
    /** Whether the sidebar is collapsed to the icon-only rail. */
    sidebarCollapsed: false,
    /**
     * Projects whose folder is open in the sidebar. A rendering preference only: configs written
     * before it existed lack it (read as "none open"), and ids of projects that no longer exist
     * are pruned when the project list loads.
     */
    expandedProjectIds: [] as string[],
    /** Browser-only plugin shortcuts. null uses first-use defaults; [] explicitly pins none. */
    browserPluginPins: null as string[] | null,
    /**
     * Whether the user has acknowledged the temporary-space restart-cleanup warning in the
     * sidebar. Once true, the icon switches to muted info styling and stays hidden until hover.
     */
    temporaryNoticeRead: false,
  },
  setup: {
    fileAccess: false,
    fileAccessRootKey: '',
    accessibility: false,
    notifications: false,
    microphone: false,
    autoStart: false,
    showTray: true,
    adminPrivileges: false,
    hideDock: true,
    runAsAdmin: false,
    customDesktop: false,
    lastPermissionAudit: {
      at: 0,
      version: '',
      appUpdate: false,
      missing: [] as string[],
    },
  },
  layout: 'simple',
  layoutAtomConfig: defaultLayoutAtomSimple,
  layoutCanvasConfig: defaultLayoutCanvasConfig,
  presetState: {
    lastRemotePresetId: '',
    lastRemotePresetName: '',
    lastRemotePresetChannel: 'beta' as 'stable' | 'beta',
    lastRemotePresetAppliedAt: '',
    rollbackSnapshot: null as null | {
      layout: string
      layoutAtomConfig: LayoutAtomConfig
      layoutCanvasConfig: LayoutCanvasConfig
      themeStyle?: Record<string, unknown>
    },
  },
}

export const appSettingOriginData = Object.freeze(_appSettingOriginData)

/**
 * Type definition for application settings.
 *
 * Combines the default configuration with support for dynamic additional properties.
 */
export type AppSetting = typeof _appSettingOriginData & {
  [key: string]: any
}

/**
 * Current reconciliation version for `localAiCli.providers` provenance.
 *
 * Pre-version configs persisted `enabled: false` for every untouched provider alongside
 * `localAiCli.enabled: true`. Once reconciled (or when newly opted in), `providerPreferenceVersion`
 * is stamped so legacy default-false healing runs at most once and never overrides a subsequent
 * explicit user disable.
 */
export const LOCAL_AI_CLI_PROVIDER_PREFERENCE_VERSION = 1

/**
 * Who last set `localAiCli.providers[id].enabled`.
 *
 * `'user'` means the user explicitly toggled that provider (in Settings or the Home scheduler).
 * Absent means the entry is still on its schema default (`false`) and must not disable an
 * installed external CLI profile during startup sync.
 */
export type LocalAiCliProviderEnabledSource = 'user'

export interface LocalAiCliProviderSetting {
  enabled: boolean
  executableOverride: string
  enabledSource?: LocalAiCliProviderEnabledSource
}

export interface LocalAiCliSetting {
  enabled: boolean
  defaultProvider: LocalAiCliProviderId | null
  terminalFontFamily: string
  providerPreferenceVersion?: number
  providers: Record<LocalAiCliProviderId, LocalAiCliProviderSetting>
}

/**
 * Whether a provider setting represents an explicit user choice (`enabled: true`, or an explicit
 * toggle marked with `enabledSource: 'user'`) rather than an untouched default `false`.
 */
export function isExplicitLocalAiCliProviderPreference(
  provider: Pick<LocalAiCliProviderSetting, 'enabled' | 'enabledSource'> | undefined,
): boolean {
  if (!provider)
    return false
  return provider.enabled === true || provider.enabledSource === 'user'
}

export function normalizeLocalAiCliSetting(
  value: unknown,
  fallback: LocalAiCliSetting = _appSettingOriginData.localAiCli,
): LocalAiCliSetting {
  const source = isSettingRecord(value) ? value : {}
  const sourceProviders = isSettingRecord(source.providers) ? source.providers : {}
  const providerIds = Object.keys(fallback.providers) as LocalAiCliProviderId[]
  const providers = Object.fromEntries(
    providerIds.map((providerId) => {
      const candidate = isSettingRecord(sourceProviders[providerId])
        ? sourceProviders[providerId]
        : {}
      const providerFallback = fallback.providers[providerId]
      const enabledSource: LocalAiCliProviderEnabledSource | undefined =
        candidate.enabledSource === 'user'
          ? 'user'
          : candidate.enabledSource === undefined && providerFallback.enabledSource === 'user'
            ? 'user'
            : undefined
      return [
        providerId,
        {
          enabled:
            typeof candidate.enabled === 'boolean'
              ? candidate.enabled
              : providerFallback.enabled,
          executableOverride:
            typeof candidate.executableOverride === 'string'
              ? candidate.executableOverride.trim()
              : providerFallback.executableOverride,
          ...(enabledSource ? { enabledSource } : {}),
        },
      ]
    }),
  ) as Record<LocalAiCliProviderId, LocalAiCliProviderSetting>

  const defaultProvider =
    typeof source.defaultProvider === 'string'
    && providerIds.includes(source.defaultProvider as LocalAiCliProviderId)
      ? (source.defaultProvider as LocalAiCliProviderId)
      : fallback.defaultProvider

  const providerPreferenceVersion =
    typeof source.providerPreferenceVersion === 'number'
    && Number.isInteger(source.providerPreferenceVersion)
    && source.providerPreferenceVersion >= 1
      ? source.providerPreferenceVersion
      : fallback.providerPreferenceVersion

  return {
    enabled: typeof source.enabled === 'boolean' ? source.enabled : fallback.enabled,
    defaultProvider,
    terminalFontFamily:
      typeof source.terminalFontFamily === 'string'
        ? source.terminalFontFamily
        : fallback.terminalFontFamily,
    ...(providerPreferenceVersion !== undefined ? { providerPreferenceVersion } : {}),
    providers,
  }
}

export interface HerdrCoreSettings {
  autoStart: boolean
  socketPath: string
  session: string
  binaryPath: string
}

export interface SessionOrchestrationSettings {
  defaultLeadExecutorProfileId: string
  maxConcurrentChildren: number
  maxAutoTurnsWithoutHuman: number
}

export const DEFAULT_SESSION_ORCHESTRATION_SETTINGS: Readonly<SessionOrchestrationSettings> =
  Object.freeze({
    defaultLeadExecutorProfileId: 'default-pi',
    maxConcurrentChildren: 4,
    maxAutoTurnsWithoutHuman: 12,
  })

export function normalizeSessionOrchestrationSettings(
  value: unknown,
): SessionOrchestrationSettings {
  const source = isSettingRecord(value) ? value : {}
  const defaultLeadExecutorProfileId =
    typeof source.defaultLeadExecutorProfileId === 'string' &&
    source.defaultLeadExecutorProfileId.trim()
      ? source.defaultLeadExecutorProfileId.trim()
      : DEFAULT_SESSION_ORCHESTRATION_SETTINGS.defaultLeadExecutorProfileId
  const rawConcurrent = Number(source.maxConcurrentChildren)
  const maxConcurrentChildren = Number.isFinite(rawConcurrent)
    ? Math.min(8, Math.max(1, Math.floor(rawConcurrent)))
    : DEFAULT_SESSION_ORCHESTRATION_SETTINGS.maxConcurrentChildren
  const rawAutoTurns = Number(source.maxAutoTurnsWithoutHuman)
  const maxAutoTurnsWithoutHuman = Number.isFinite(rawAutoTurns)
    ? Math.min(64, Math.max(2, Math.floor(rawAutoTurns)))
    : DEFAULT_SESSION_ORCHESTRATION_SETTINGS.maxAutoTurnsWithoutHuman
  return {
    defaultLeadExecutorProfileId,
    maxConcurrentChildren,
    maxAutoTurnsWithoutHuman,
  }
}

export const DEFAULT_HERDR_CORE_SETTINGS: Readonly<HerdrCoreSettings> = Object.freeze({
  autoStart: true,
  socketPath: '',
  session: 'default',
  binaryPath: '',
})

export function normalizeHerdrCoreSettings(value: unknown): HerdrCoreSettings {
  const source = isSettingRecord(value) ? value : {}
  const session = typeof source.session === 'string' && source.session.trim()
    ? source.session.trim()
    : DEFAULT_HERDR_CORE_SETTINGS.session
  return {
    autoStart: typeof source.autoStart === 'boolean'
      ? source.autoStart
      : DEFAULT_HERDR_CORE_SETTINGS.autoStart,
    socketPath: typeof source.socketPath === 'string'
      ? source.socketPath.trim()
      : DEFAULT_HERDR_CORE_SETTINGS.socketPath,
    session,
    binaryPath: typeof source.binaryPath === 'string'
      ? source.binaryPath.trim()
      : DEFAULT_HERDR_CORE_SETTINGS.binaryPath,
  }
}

export interface VoiceInputSetting {
  enabled: boolean
  language: string
  polishEnabled: boolean
  polishStrength: VoicePolishStrength
  source?: VoiceAsrSource
  historyEnabled?: boolean
  historyRetention?: VoiceHistoryRetention
  noiseSuppression?: boolean
  enabledSource?: VoiceInputEnabledSource
  /** User-defined specialized vocabulary or hotwords for speech recognition and polish biasing. */
  customWords?: string[]
  /** Structured dictionary entries carrying manual/auto provenance; synced with `customWords`. */
  dictionaryEntries?: VoiceDictionaryEntry[]
}

function isSettingRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Adds the dedicated dictation switch exactly once. Existing voiceInput data
 * always wins, including an explicit false; only a missing field derives the
 * prior combined voice gate.
 */
export function ensureVoiceInputSetting(setting: Record<string, unknown>): boolean {
  const hasVoiceInput = Object.prototype.hasOwnProperty.call(setting, 'voiceInput')
  const legacyAssistant = isSettingRecord(setting.assistant) ? setting.assistant : {}
  const legacyVoiceWake = isSettingRecord(setting.voiceWake) ? setting.voiceWake : {}

  if (!hasVoiceInput) {
    setting.voiceInput = {
      enabled: legacyAssistant.enabled === true && legacyVoiceWake.enabled === true,
      language:
        typeof legacyVoiceWake.language === 'string' && legacyVoiceWake.language.trim()
          ? legacyVoiceWake.language
          : 'zh-CN',
      polishEnabled: true,
      polishStrength: DEFAULT_VOICE_POLISH_STRENGTH,
      source: DEFAULT_VOICE_ASR_SOURCE,
    }
    return true
  }

  const source = isSettingRecord(setting.voiceInput) ? setting.voiceInput : {}
  const enabled = typeof source.enabled === 'boolean' ? source.enabled : false
  const language = typeof source.language === 'string' && source.language.trim() ? source.language : 'zh'
  const polishEnabled = source.polishEnabled !== false
  const polishStrength = normalizeVoicePolishStrength(source.polishStrength)
  const hasHistory = Object.prototype.hasOwnProperty.call(source, 'historyEnabled')
  const historyEnabled = normalizeVoiceHistoryEnabled(source.historyEnabled)
  const hasHistoryRetention = Object.prototype.hasOwnProperty.call(source, 'historyRetention')
  const historyRetention = normalizeVoiceHistoryRetention(source.historyRetention)
  const hasNoiseSuppression = Object.prototype.hasOwnProperty.call(source, 'noiseSuppression')
  // `=== true` rather than `!== false`: an unreadable value has to land on off. Turning
  // suppression on by accident changes what the recogniser hears, and the user never asked.
  const noiseSuppression = source.noiseSuppression === true
  const hasSource = Object.prototype.hasOwnProperty.call(source, 'source')
  const asrSource = normalizeVoiceAsrSource(source.source)
  if (
    isSettingRecord(setting.voiceInput)
    && source.enabled === enabled
    && source.language === language
    && source.polishEnabled === polishEnabled
    && source.polishStrength === polishStrength
    && (!hasHistory || source.historyEnabled === historyEnabled)
    && (!hasHistoryRetention || source.historyRetention === historyRetention)
    && (!hasNoiseSuppression || source.noiseSuppression === noiseSuppression)
    && (!hasSource || source.source === asrSource)
  ) {
    return false
  }

  setting.voiceInput = {
    ...source,
    enabled,
    language,
    polishEnabled,
    polishStrength,
    ...(hasHistory ? { historyEnabled } : {}),
    ...(hasHistoryRetention ? { historyRetention } : {}),
    ...(hasNoiseSuppression ? { noiseSuppression } : {}),
    ...(hasSource ? { source: asrSource } : {}),
  }
  return true
}

/**
 * Turns dictation on for a signed-in account whose owner has not chosen.
 *
 * Signing in is what makes the cloud route usable, so a profile still on its default gets dictation
 * without a second trip to Settings. The Settings switch records `user` every time it is flipped,
 * and that choice — an explicit off included — outlives every later sign-in; a switch turned on
 * here records `sign-in` and is not touched again.
 *
 * @returns whether `setting` changed and has to be saved.
 */
export function enableVoiceInputForSignIn(setting: Record<string, unknown>): boolean {
  const normalized = ensureVoiceInputSetting(setting)
  const voiceInput = setting.voiceInput as Record<string, unknown>
  if (voiceInput.enabled === true || voiceInput.enabledSource === 'user')
    return normalized
  voiceInput.enabled = true
  voiceInput.enabledSource = 'sign-in'
  return true
}
