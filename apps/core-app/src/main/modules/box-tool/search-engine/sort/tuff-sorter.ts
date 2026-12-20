import type { TuffQuery } from '@talex-touch/utils/core-box'
import type { ISortMiddleware, TuffItem } from '../types'
import {
  APP_DESTINATION_ITEM_IDS,
  APP_DESTINATION_PROVIDER_ID,
  resolveAppDestinationQuery
} from '../../../../../shared/app-destinations'
import { calculateSearchBehaviorScore } from '../usage-utils'

const DEFAULT_KIND_BIAS: Record<string, number> = {
  app: 12,
  feature: 12,
  command: 11,
  plugin: 8,
  file: 6,
  url: 4,
  text: 4,
  preview: 10000
}

const MATCH_SCORE_MULTIPLIER = 20_000
const FREQUENCY_SCORE_MULTIPLIER = 120_000
const RECENCY_SCORE_MULTIPLIER = 500
const KIND_SCORE_MULTIPLIER = 300
const APP_TITLE_PREFIX_INTENT_BONUS = 480_000
const APP_TITLE_SUBSTRING_INTENT_BONUS = 180_000
const APP_EXACT_TOKEN_INTENT_BONUS = 6_200_000
const APP_PREFIX_TOKEN_INTENT_BONUS = 5_700_000
// When query matches a host-owned destination alias, boost it to the top.
const APP_DESTINATION_INTENT_BONUS = 6_500_000
/**
 * Upper bound for the Stage-1 app prior bonus (`PRD §6.3`).
 *
 * Strictly below the smallest app intent tier (`APP_TITLE_SUBSTRING_INTENT_BONUS = 180_000`) and
 * below a single real execution (`~266_000`), so static priors break cold-start ties cleanly
 * without ever overriding real user habits or stronger match tiers.
 */
export const APP_PRIOR_SCORE_MAX = 140_000
const APP_PRIOR_DECAY_FLOOR = 0.25
const APP_PRIOR_DECAY_SPAN = 0.75
const APP_PRIOR_DECAY_SCALE = 15
const APP_PRIOR_FUZZY_CONFIDENCE_FACTOR = 0.25
/**
 * Ceiling for the plugin-supplied `feature.priority` from a manifest.
 *
 * The value was previously unbounded, so a feature declaring `"priority": 100000` scored
 * 100000 * KIND_SCORE_MULTIPLIER = 3e7 and outranked an exact app title match (6_200_000)
 * on every query it recalled on -- contradicting the "soft bias" it is documented to be.
 *
 * 500 puts the ceiling (500 * 300 = 150_000) below the smallest app intent bonus
 * (APP_TITLE_SUBSTRING_INTENT_BONUS = 180_000), while leaving headroom above the largest
 * value any shipped manifest declares: touch-intelligence's 200. Clamping to the range the
 * audit suggested (0..100) would have collapsed that plugin's 200/195/194/193/192 ladder
 * into a single value and destroyed its intended ordering.
 */
const MAX_META_PRIORITY = 500

const LOW_CONFIDENCE_APP_FUZZY_MATCH_CAP = 160
const LOW_CONFIDENCE_FEATURE_FREQUENCY_CAP = 18
const LOW_CONFIDENCE_FEATURE_RECENCY_CAP = 1

/**
 * Match scores for file rows, on their own ladder below app / feature title matches.
 *
 * The index recalls a file for its extension keyword ("md", "pdf", "ts"), and the generic title
 * path splits the title on "." — so README.md scored "md" as a word-prefix hit (500), the same
 * as an app whose name starts with the query, and fifty such files per query buried every app
 * that only matched as a substring, alias or typo. Files therefore match on their stem (the name
 * without its extension): a stem equal to the query sits between an app title prefix (500 +
 * APP_TITLE_PREFIX_INTENT_BONUS) and an app title substring (300 + APP_TITLE_SUBSTRING_INTENT_BONUS),
 * a stem prefix stays under that substring but above a typo-tolerant app hit
 * (LOW_CONFIDENCE_APP_FUZZY_MATCH_CAP), and an extension-only hit is a type-browse signal that
 * ranks under every visible name match. Typing the full file name is still an exact title match.
 */
const FILE_STEM_EXACT_MATCH_SCORE = 420
const FILE_STEM_PREFIX_MATCH_SCORE = 250
const FILE_STEM_SUBSTRING_MATCH_SCORE = 150
const FILE_EXTENSION_ONLY_MATCH_SCORE = 40
// Semantic similarity shares the file match ladder, below exact stem/full-name intent.
const FILE_SEMANTIC_MATCH_SCORE_CAP = 400

/**
 * Path actions — open this folder in a terminal, reveal it in the file manager — outrank ordinary
 * unpinned rows within the same arriving search batch.
 *
 * Only the built-in system provider can claim this band. Plugin metadata alone must not
 * outrank normal file and application results.
 *
 * The band sits far above the largest real score (an exact app-token match is 6.2e6, and the whole
 * ladder stays under 3e7) while still ordering the rows among themselves by the action's own ordinal:
 * default terminal, then the other terminals, then the file manager. Emitting it as a real
 * `scoring.final` preserves that order within each arriving batch. Ordinary late unpinned rows
 * append; semantic rows may insert by score only before the user selects a result. This band
 * cannot guarantee global first-row placement. Pin remains a partition above all scores.
 */
const PATH_ACTION_SCORE_BASE = 1_000_000_000
const PATH_ACTION_MAX_ORDINAL = 99
const PATH_ACTION_ORDINAL_STEP = 1_000

/**
 * The ordinal the emitting provider assigned to this path action, or null when the item is not one.
 *
 * Read from meta rather than the id so a rebuilt item re-ranks exactly as it did when searched.
 */
function getPathActionScore(item: TuffItem): number | null {
  if (item.source?.type !== 'system' || item.source.id !== 'system-actions-provider') return null
  const pathAction = item.meta?.extension?.pathAction as { ordinal?: unknown } | undefined
  const ordinal = Number(pathAction?.ordinal)
  if (!Number.isFinite(ordinal)) return null

  const clamped = Math.min(Math.max(Math.trunc(ordinal), 0), PATH_ACTION_MAX_ORDINAL)
  return PATH_ACTION_SCORE_BASE + (PATH_ACTION_MAX_ORDINAL - clamped) * PATH_ACTION_ORDINAL_STEP
}

function isFileItem(item: TuffItem): boolean {
  return item.kind === 'file' || item.kind === 'folder' || item.source?.type === 'file'
}

function getFileExtension(item: TuffItem, titleLower: string): string {
  const declared = item.meta?.file?.extension
  if (typeof declared === 'string' && declared.trim()) {
    return declared.trim().replace(/^\./, '').toLowerCase()
  }
  const dotIndex = titleLower.lastIndexOf('.')
  if (dotIndex <= 0 || dotIndex === titleLower.length - 1) return ''
  return titleLower.slice(dotIndex + 1)
}

const WORD_DELIMITER_CHAR_REGEX = /[\s._/\\()[\]{}:+-]/

interface SortQueryContext {
  rawKey: string | undefined
  normalizedKey: string
  extensionKey: string
  keyDotIndex: number
  keyAfterDot: string
  keyBeforeDot: string
  keyHasWordDelimiter: boolean
  destinationItemId: string | null
}

interface SearchTokenScan {
  hasExact: boolean
  hasPrefix: boolean
  hasAnyMatch: boolean
  firstMatchScore: number
}

function createSortQueryContext(searchKey?: string): SortQueryContext {
  const normalizedKey = searchKey?.trim().toLowerCase() || ''
  const keyDotIndex = normalizedKey.lastIndexOf('.')
  const destination = searchKey ? resolveAppDestinationQuery(searchKey) : null
  return {
    rawKey: searchKey,
    normalizedKey,
    extensionKey: normalizedKey.startsWith('.') ? normalizedKey.slice(1) : normalizedKey,
    keyDotIndex,
    keyAfterDot: keyDotIndex > 0 ? normalizedKey.slice(keyDotIndex + 1) : '',
    keyBeforeDot: keyDotIndex > 0 ? normalizedKey.slice(0, keyDotIndex) : '',
    keyHasWordDelimiter: normalizedKey.length >= 2 && WORD_DELIMITER_CHAR_REGEX.test(normalizedKey),
    destinationItemId: destination?.searchable ? APP_DESTINATION_ITEM_IDS[destination.id] : null
  }
}

function isWordDelimiterAt(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  if (code <= 127) {
    return (
      code === 32 ||
      code === 45 ||
      code === 46 ||
      code === 95 ||
      code === 47 ||
      code === 92 ||
      code === 40 ||
      code === 41 ||
      code === 91 ||
      code === 93 ||
      code === 123 ||
      code === 125 ||
      code === 58 ||
      code === 43 ||
      code === 9 ||
      code === 10 ||
      code === 11 ||
      code === 12 ||
      code === 13
    )
  }
  return WORD_DELIMITER_CHAR_REGEX.test(text[index])
}

function calculateFileMatchScore(
  item: TuffItem,
  titleLower: string,
  ctx: SortQueryContext
): number {
  if (!titleLower) return 0

  const extension = getFileExtension(item, titleLower)
  const stem =
    extension && titleLower.endsWith(`.${extension}`)
      ? titleLower.slice(0, -(extension.length + 1))
      : titleLower

  // "notes.md" typed against notes-2024.md: the extension belongs to the query, so the stems match.
  const useStemPrefix = ctx.keyDotIndex > 0 && Boolean(extension) && ctx.keyAfterDot === extension
  const stemKey = useStemPrefix ? ctx.keyBeforeDot : ctx.normalizedKey

  if (stem === stemKey) return FILE_STEM_EXACT_MATCH_SCORE
  if (stem.includes(stemKey)) {
    const stemKeyHasDelimiter = useStemPrefix
      ? stemKey.length >= 2 && WORD_DELIMITER_CHAR_REGEX.test(stemKey)
      : ctx.keyHasWordDelimiter
    if (stem.startsWith(stemKey) || hasTitleWordPrefixMatch(stem, stemKey, stemKeyHasDelimiter)) {
      return FILE_STEM_PREFIX_MATCH_SCORE
    }
    return FILE_STEM_SUBSTRING_MATCH_SCORE
  }

  if (extension && ctx.extensionKey && extension.startsWith(ctx.extensionKey)) {
    return FILE_EXTENSION_ONLY_MATCH_SCORE
  }

  return 0
}

function clampUnitInterval(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(Math.max(value, 0), 1)
}

/**
 * Preserve rich provider ranking signals for files — Rust `NativeFileArena` (`pinyin`,
 * `multi_token`, `path`, `fuzzy`, `typo`, `prefix`, `substring`) and SQLite FTS5 content/title
 * BM25 (`ftsScore`) — on the file score ladder strictly below app title substring hits
 * (`300 + APP_TITLE_SUBSTRING_INTENT_BONUS`) so apps remain protected while non-literal file hits
 * (pinyin, subsequence, path, multi-term, content FTS5) keep their relevance ordering instead of
 * collapsing to 0.
 *
 * Extension-only literal hits (`baseFileScore === FILE_EXTENSION_ONLY_MATCH_SCORE`) stay clamped
 * at `40` unless backed by a genuine non-extension signal (`pinyin`, `path`, `multi_token`, or
 * content `ftsScore`).
 */
function calculateFileProviderMatchScore(item: TuffItem, baseFileScore: number): number {
  const searchMeta = item.meta?.extension?.search as
    | {
        matchKind?: unknown
        fuzzyScore?: unknown
        ftsScore?: unknown
      }
    | undefined
  if (!searchMeta || typeof searchMeta !== 'object') return 0

  const isExtensionOnlyHit = baseFileScore === FILE_EXTENSION_ONLY_MATCH_SCORE
  const matchKind =
    typeof searchMeta.matchKind === 'string' ? searchMeta.matchKind.trim().toLowerCase() : ''
  const fuzzyScore = clampUnitInterval(searchMeta.fuzzyScore)
  const ftsScore = clampUnitInterval(searchMeta.ftsScore)

  let bestScore = 0

  if (ftsScore > 0) {
    // Content / FTS5 BM25 hits rank in [120..260], preserving FTS5 order while staying below app
    // substring matches.
    bestScore = Math.max(bestScore, 120 + ftsScore * 140)
  }

  switch (matchKind) {
    case 'exact':
      if (!isExtensionOnlyHit) {
        bestScore = Math.max(bestScore, FILE_STEM_EXACT_MATCH_SCORE)
      }
      break
    case 'prefix':
    case 'word-prefix':
    case 'word_prefix':
      if (!isExtensionOnlyHit) {
        bestScore = Math.max(bestScore, 200 + fuzzyScore * 60)
      }
      break
    case 'pinyin':
      bestScore = Math.max(bestScore, 200 + fuzzyScore * 90)
      break
    case 'pinyin-initial':
    case 'pinyin_initial':
      bestScore = Math.max(bestScore, 170 + fuzzyScore * 70)
      break
    case 'multi_token':
    case 'multi-token':
    case 'multi-term':
      bestScore = Math.max(bestScore, 180 + fuzzyScore * 90)
      break
    case 'path':
      bestScore = Math.max(bestScore, 140 + fuzzyScore * 80)
      break
    case 'substring':
      if (!isExtensionOnlyHit) {
        bestScore = Math.max(bestScore, 130 + fuzzyScore * 60)
      }
      break
    case 'fuzzy':
      if (!isExtensionOnlyHit) {
        bestScore = Math.max(bestScore, 90 + fuzzyScore * 110)
      }
      break
    case 'typo':
      if (!isExtensionOnlyHit) {
        bestScore = Math.max(bestScore, 75 + fuzzyScore * 85)
      }
      break
    case 'filter':
      bestScore = Math.max(bestScore, FILE_EXTENSION_ONLY_MATCH_SCORE)
      break
    default:
      if (!isExtensionOnlyHit && fuzzyScore > 0) {
        bestScore = Math.max(bestScore, 80 + fuzzyScore * 100)
      }
      break
  }

  return bestScore
}

function calculateFileSemanticMatchScore(item: TuffItem): number {
  if (item.scoring?.match_details?.type !== 'semantic') return 0

  const search = item.meta?.extension?.search as { semanticScore?: unknown } | undefined
  const semanticScore = search?.semanticScore
  const confidence = item.scoring.match_details.confidence
  const similarity =
    typeof semanticScore === 'number' && Number.isFinite(semanticScore) ? semanticScore : confidence
  if (typeof similarity !== 'number' || !Number.isFinite(similarity)) return 0

  return Math.min(Math.max(similarity, 0), 1) * FILE_SEMANTIC_MATCH_SCORE_CAP
}

function getKindBias(item: TuffItem): number {
  const kind = item.kind || 'unknown'
  const baseBias = DEFAULT_KIND_BIAS[kind] || 0

  // Feature manifest priority remains effective, but only as a soft bias: it is
  // plugin-supplied, so it is clamped rather than trusted.
  const rawPriority = Number(item.meta?.priority) || 0
  const metaPriority = Math.min(Math.max(rawPriority, 0), MAX_META_PRIORITY)
  return baseBias + metaPriority
}

function getFrequencyWeightFactor(item: TuffItem): number {
  if (item.kind === 'feature') {
    return 1.35
  }

  if (item.kind === 'command') {
    return 1.2
  }

  return 1
}

/**
 * Completion boost from historical "query prefix → executed item" learning.
 *
 * QueryCompletionService.injectCompletionWeights writes the completion stats to
 * `item.meta.completion`. This is the single place the ranker consumes it: the
 * boost is applied as a bounded multiplier on the match contribution (mirroring
 * the service's original `1 + min(count * 0.1, 0.5)` intent, i.e. up to +50%),
 * so a previously-executed result edges out an otherwise equally-scored one
 * without overpowering a genuine exact title match.
 */
function getCompletionBoostFactor(item: TuffItem): number {
  const count = Number(item.meta?.completion?.count) || 0
  if (count <= 0) return 1
  return 1 + Math.min(count * 0.1, 0.5)
}

function getMatchSource(item: TuffItem): string | null {
  const source = item.meta?.extension?.source
  return typeof source === 'string' && source ? source : null
}

function getAppPriorScore(item: TuffItem): number {
  if (item.kind !== 'app') return 0
  const raw = item.meta?.extension?.priorScore
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0
  return Math.min(raw, 100)
}

function calculateAppPriorBonus(
  item: TuffItem,
  matchScore: number,
  frequency: number,
  matchSource: string | null
): number {
  if (item.kind !== 'app' || matchScore <= 0) return 0
  const priorScore = getAppPriorScore(item)
  if (priorScore <= 0) return 0

  const normalizedFrequency = Number.isFinite(frequency) ? Math.max(0, frequency) : 0
  const decay =
    APP_PRIOR_DECAY_FLOOR +
    APP_PRIOR_DECAY_SPAN * Math.exp(-normalizedFrequency / APP_PRIOR_DECAY_SCALE)
  const matchConfidenceFactor = matchSource === 'name-fuzzy' ? APP_PRIOR_FUZZY_CONFIDENCE_FACTOR : 1

  return (priorScore / 100) * APP_PRIOR_SCORE_MAX * decay * matchConfidenceFactor
}

function scanSearchTokens(
  item: TuffItem,
  normalizedKey: string,
  stopOnFirstMatch: boolean
): SearchTokenScan {
  const rawTokens = item.meta?.extension?.searchTokens
  if (!Array.isArray(rawTokens) || rawTokens.length === 0) {
    return { hasExact: false, hasPrefix: false, hasAnyMatch: false, firstMatchScore: 0 }
  }

  let hasExact = false
  let hasPrefix = false
  let hasAnyMatch = false
  let firstMatchScore = 0

  for (let index = 0; index < rawTokens.length; index += 1) {
    const token = rawTokens[index]
    let rawValue = ''
    if (typeof token === 'string') {
      rawValue = token
    } else if (token && typeof token === 'object') {
      const value = (token as { value?: unknown }).value
      if (typeof value === 'string') rawValue = value
    }
    if (!rawValue) continue

    const lowerToken = rawValue.trim().toLowerCase()
    if (!lowerToken) continue

    if (lowerToken === normalizedKey) {
      hasExact = true
      hasAnyMatch = true
      if (firstMatchScore === 0) firstMatchScore = 260
      if (stopOnFirstMatch) break
    } else if (lowerToken.startsWith(normalizedKey)) {
      hasPrefix = true
      hasAnyMatch = true
      if (firstMatchScore === 0) firstMatchScore = 240
      if (stopOnFirstMatch) break
    } else if (lowerToken.includes(normalizedKey)) {
      hasAnyMatch = true
      if (firstMatchScore === 0) firstMatchScore = 180
      if (stopOnFirstMatch) break
    }
  }

  return { hasExact, hasPrefix, hasAnyMatch, firstMatchScore }
}

function hasTitleWordPrefixMatch(
  titleLower: string,
  normalizedKey: string,
  keyHasWordDelimiter: boolean
): boolean {
  if (normalizedKey.length < 2 || keyHasWordDelimiter) return false

  let pos = titleLower.indexOf(normalizedKey)
  while (pos !== -1) {
    if (pos === 0 || isWordDelimiterAt(titleLower, pos - 1)) {
      return true
    }
    pos = titleLower.indexOf(normalizedKey, pos + 1)
  }
  return false
}

function calculateMatchScoreWithPrepared(
  item: TuffItem,
  ctx: SortQueryContext,
  titleLower: string,
  hasDirectTitleMatch: boolean,
  titleStartsWithKey: boolean,
  matchSource: string | null,
  getTokenScan: () => SearchTokenScan
): number {
  const { normalizedKey } = ctx
  if (!normalizedKey) return 0

  // A preview card answers the query instead of matching it, and its title is usually the query
  // itself. Scoring that as an exact title match would lift the card over apps and files the user
  // may be typing, so it ranks by its kind bias alone.
  if (item.kind === 'preview') return 0

  // Visible title matches should beat hidden token/source matches. This keeps
  // application searches from being displaced by plugin feature aliases.
  if (titleLower === normalizedKey) return 1000

  if (isFileItem(item)) {
    const baseFileScore = calculateFileMatchScore(item, titleLower, ctx)
    return Math.max(
      baseFileScore,
      calculateFileProviderMatchScore(item, baseFileScore),
      calculateFileSemanticMatchScore(item)
    )
  }

  const titleLength = titleLower.length
  const isTokenBackedMatch = matchSource === 'token' || matchSource === 'fuzzy-token'
  const matchRanges = item.meta?.extension?.matchResult as
    | { start: number; end: number }[]
    | undefined
  if (titleLength > 0 && matchRanges && matchRanges.length > 0 && !isTokenBackedMatch) {
    // Using the first match range to calculate the score
    const { start, end } = matchRanges[0]
    const matchLength = end - start

    let score = matchSource === 'name-fuzzy' ? 120 : 400

    // 1. Match length reward
    score += (matchLength / titleLength) * 100 // Match length reward

    // 2. Beginning match reward
    const isDestinationItem =
      item.source?.type === 'system' && item.source?.id === APP_DESTINATION_PROVIDER_ID
    const isTuffPrefixedDestination =
      isDestinationItem && titleLower.startsWith('tuff ') && start === 5

    if (start === 0 || isTuffPrefixedDestination) {
      const isInitialsMatch = matchSource === 'initials'
      if (
        titleStartsWithKey ||
        (isTuffPrefixedDestination && titleLower.startsWith(normalizedKey, 5))
      ) {
        score += 300 // 标题真实开头匹配，大幅加分
      } else if (isInitialsMatch || isDestinationItem) {
        score += 140 // 缩写或目标别名命中给适度奖励，避免被别名伪高亮压制
      }
    }

    // 3. Continuity/relevance reward (compared to search term length)
    if (hasDirectTitleMatch && matchLength === normalizedKey.length) {
      score += 200
    }

    // Non-title sources and typo-tolerant title matches may use synthetic ranges.
    // Keep them as recall signals so unrelated fuzzy apps do not outrank intent tokens.
    if (matchSource === 'name-fuzzy') {
      return Math.min(Math.round(score), LOW_CONFIDENCE_APP_FUZZY_MATCH_CAP)
    }

    if (
      !hasDirectTitleMatch &&
      (matchSource === 'tag' || matchSource === 'path' || matchSource === 'description')
    ) {
      return Math.min(Math.round(score), 280)
    }

    return Math.round(score)
  }

  if (hasDirectTitleMatch) {
    if (titleStartsWithKey) return 500
    if (hasTitleWordPrefixMatch(titleLower, normalizedKey, ctx.keyHasWordDelimiter)) return 500
    return 300
  }

  // Token match (keywords/pinyin/initials generated at registration). Tokens
  // are recall signals, so they stay below visible title matches.
  const tokenScan = getTokenScan()
  if (tokenScan.firstMatchScore > 0) {
    return tokenScan.firstMatchScore
  }

  // Check source.id match for features as a low-confidence fallback.
  if (item.kind === 'feature' && item.source?.id) {
    const sourceIdLower = item.source.id.toLowerCase()

    if (sourceIdLower === normalizedKey) {
      return 250
    }

    if (sourceIdLower.includes(normalizedKey)) {
      if (sourceIdLower.startsWith(normalizedKey)) {
        return 230
      }
      return 170
    }
  }

  return 0
}

function calculateSortScoreWithContext(item: TuffItem, ctx: SortQueryContext): number {
  // A path action carries its own ordinal and leads everything else; see PATH_ACTION_SCORE_BASE.
  const pathActionScore = getPathActionScore(item)
  if (pathActionScore !== null) return pathActionScore

  const { normalizedKey } = ctx
  const titleLower = item.render.basic?.title?.toLowerCase() || ''
  const hasDirectTitleMatch =
    normalizedKey.length > 0 && titleLower.length > 0 && titleLower.includes(normalizedKey)
  const titleStartsWithKey = hasDirectTitleMatch && titleLower.startsWith(normalizedKey)
  const matchSource = getMatchSource(item)

  let cachedTokenScan: SearchTokenScan | null = null
  const getTokenScan = (): SearchTokenScan => {
    if (!cachedTokenScan) {
      const needsFullTokenScan = item.kind === 'app' && normalizedKey.length >= 2
      cachedTokenScan = scanSearchTokens(item, normalizedKey, !needsFullTokenScan)
    }
    return cachedTokenScan
  }

  const matchScore = calculateMatchScoreWithPrepared(
    item,
    ctx,
    titleLower,
    hasDirectTitleMatch,
    titleStartsWithKey,
    matchSource,
    getTokenScan
  )
  const kindBias = getKindBias(item)

  let appTitleIntentBonus = 0
  let appAliasIntentBonus = 0
  if (item.kind === 'app' && normalizedKey.length >= 2) {
    if (hasDirectTitleMatch) {
      appTitleIntentBonus =
        titleStartsWithKey ||
        hasTitleWordPrefixMatch(titleLower, normalizedKey, ctx.keyHasWordDelimiter)
          ? APP_TITLE_PREFIX_INTENT_BONUS
          : APP_TITLE_SUBSTRING_INTENT_BONUS
    }

    const tokenScan = getTokenScan()
    if (tokenScan.hasExact) {
      appAliasIntentBonus = APP_EXACT_TOKEN_INTENT_BONUS
    } else if (!hasDirectTitleMatch && tokenScan.hasPrefix) {
      appAliasIntentBonus = APP_PREFIX_TOKEN_INTENT_BONUS
    }
  }

  let recency = item.scoring?.recency || 0

  // 使用增强的频率计算（从 meta.usageStats 读取）
  let frequency = item.scoring?.frequency || 0

  // 行为分来自真实执行事实：曝光量与取消不再加成，时间衰减由日期构成 (#R3)。
  if (item.meta?.usageStats) {
    frequency = calculateSearchBehaviorScore(item.meta.usageStats)
  }

  if (item.kind === 'feature' && normalizedKey.length > 0 && !hasDirectTitleMatch) {
    const isLowConfidence =
      matchSource === 'token' ||
      matchSource === 'fuzzy-token' ||
      getTokenScan().hasAnyMatch ||
      Boolean(item.source?.id?.toLowerCase().includes(normalizedKey))
    if (isLowConfidence) {
      frequency = Math.min(frequency, LOW_CONFIDENCE_FEATURE_FREQUENCY_CAP)
      recency = Math.min(recency, LOW_CONFIDENCE_FEATURE_RECENCY_CAP)
    }
  }

  const appDestinationIntentBonus =
    ctx.destinationItemId !== null &&
    item.source?.type === 'system' &&
    item.source.id === APP_DESTINATION_PROVIDER_ID &&
    item.id === ctx.destinationItemId
      ? APP_DESTINATION_INTENT_BONUS
      : 0

  // Scoring formula:
  // 1) matchScore 主导排序，避免按 kind 强制置顶；
  // 2) frequency/recency 作为行为学习信号；
  // 3) kindBias 与 manifest priority 仅作为软偏置；
  // 4) feature/command 频次权重略高，提升常用功能的自学习效果；
  // 5) 频次使用 log 增长，避免超高历史次数压过明显更高的匹配分；
  // 6) 补全学习（meta.completion）作为 match 项的有界乘子，让"该前缀历史执行过"的结果在同分时前置；
  // 7) Stage-1 应用先验（appPriorBonus）严格有界且随行为分衰减，仅作冷启动与同档破冰。
  const appPriorBonus = calculateAppPriorBonus(item, matchScore, frequency, matchSource)
  const completionBoost = getCompletionBoostFactor(item)
  const frequencyWeighted = Math.log1p(Math.max(0, frequency)) * getFrequencyWeightFactor(item)
  return (
    matchScore * MATCH_SCORE_MULTIPLIER * completionBoost +
    frequencyWeighted * FREQUENCY_SCORE_MULTIPLIER +
    recency * RECENCY_SCORE_MULTIPLIER +
    kindBias * KIND_SCORE_MULTIPLIER +
    appTitleIntentBonus +
    appAliasIntentBonus +
    appDestinationIntentBonus +
    appPriorBonus
  )
}

export function calculateSortScore(item: TuffItem, searchKey?: string): number {
  return calculateSortScoreWithContext(item, createSortQueryContext(searchKey))
}

export const tuffSorter: ISortMiddleware = {
  name: 'tuff-sorter',
  sort: (items: TuffItem[], query: TuffQuery) => {
    const queryContext = createSortQueryContext(query.text)

    // Use the Schwartzian transform (decorate-sort-undecorate) for performance.
    // Decorate: Calculate the sort score for each item once with shared normalized query context.
    const decoratedItems = items.map((item) => ({
      item,
      score: calculateSortScoreWithContext(item, queryContext),
      pinned: Boolean(item.meta?.pinned?.isPinned)
    }))

    // Sort: The comparison function is now a simple number comparison.
    decoratedItems.sort((a, b) => {
      if (a.pinned && !b.pinned) return -1
      if (!a.pinned && b.pinned) return 1
      return b.score - a.score
    })

    // Undecorate: publish the rank score and the pin partition on the item. The
    // renderer orders each arriving batch by this score. Late semantic rows may
    // insert before weaker rows only while no result is selected; other late
    // rows append, and existing rows keep their relative order. The completion
    // cache reads it too. Items are shallow-copied because providers reuse the
    // objects they hand in across queries.
    return decoratedItems.map((decorated) => ({
      ...decorated.item,
      scoring: {
        ...decorated.item.scoring,
        final: decorated.score,
        pinned: decorated.pinned
      }
    }))
  }
}
