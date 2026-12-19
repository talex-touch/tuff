import type {
  AiSessionHistoryMessage,
  AiSessionHistoryToolSummary
} from '@talex-touch/utils/types/ai-orchestrator'
import type { CliRuntimeKind } from './types'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import process from 'node:process'
import { promisify } from 'node:util'
import { redactOrchestrationText } from '../../session-orchestration/errors'
import { CLI_DRIVER_REGISTRY, cliProviderIdForKind } from './driver-resolver'

const execFileAsync = promisify(execFile)

export const DEFAULT_PORTABLE_HANDOFF_MAX_BYTES = 24 * 1024
export const DEFAULT_DELTA_HANDOFF_MAX_BYTES = 16 * 1024
export const DEFAULT_DELTA_OVERHEAD_RESERVE_BYTES = 4608
export const UNSYNCED_HANDOFF_WATERMARK_SEQ = -1
export const DEFAULT_HANDOFF_OBJECTIVE_MAX_BYTES = 2 * 1024
export const DEFAULT_HANDOFF_GIT_DIGEST_MAX_BYTES = 4 * 1024
export const DEFAULT_PORTABLE_TOOL_SUMMARY_MAX_BYTES = 4 * 1024
export const DEFAULT_DELTA_TOOL_SUMMARY_MAX_BYTES = 3 * 1024
export const DEFAULT_SINGLE_TOOL_SUMMARY_MAX_BYTES = 320
export const DEFAULT_GIT_PROBE_TIMEOUT_MS = 2_000
export const DEFAULT_GIT_STATUS_MAX_LINES = 50
export const DEFAULT_GIT_MAX_BUFFER = 512 * 1024

const TRUNCATION_SUFFIX = '\n…[truncated]'
const TAIL_TRUNCATION_PREFIX = '…[earlier content truncated]\n'

const GIT_REPO_OVERRIDE_ENV_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_COMMON_DIR',
  'GIT_INDEX_FILE',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_NAMESPACE',
  'GIT_SUPER_PREFIX',
  'GIT_PREFIX'
] as const

export const OPAQUE_VENDOR_REASONING_KEYS = new Set<string>([
  'encrypted_content',
  'encryptedContent',
  'thinkingSignature',
  'thinking_signature',
  'thoughtSignature',
  'thought_signature',
  'redacted_thinking',
  'redactedThinking',
  'reasoning_signature',
  'reasoningSignature',
  'reasoning_details',
  'reasoningDetails',
  'textSignature'
])

/**
 * Patterns stripping serialized vendor-private encrypted reasoning & signature fragments if any
 * ever appeared inside raw message or tool-summary text.
 */
const OPAQUE_TEXT_PATTERNS: readonly RegExp[] = [
  /<redacted_thinking\b[^>]*>[\s\S]*?<\/redacted_thinking>/gi,
  /<thinking_signature\b[^>]*>[\s\S]*?<\/thinking_signature>/gi,
  /<thought_signature\b[^>]*>[\s\S]*?<\/thought_signature>/gi,
  /"(?:encrypted_content|encryptedContent|thinkingSignature|thinking_signature|thoughtSignature|thought_signature|redacted_thinking|redactedThinking|reasoning_signature|reasoningSignature)"\s*:\s*"(?:\\.|[^"\\])*"\s*,?/g
]

const BALANCED_OPAQUE_JSON_PROP_PATTERN = /"(?:reasoning_details|reasoningDetails)"\s*:\s*/g

/**
 * Strips JSON properties whose values are arbitrarily nested objects/arrays (e.g.
 * `"reasoning_details": [{"type": "...", "nested": [1, 2]}]`) using a balanced scanner that
 * respects quoted strings and escapes.
 */
function stripBalancedOpaqueJsonProperties(text: string): string {
  if (!text.includes('reasoning_details') && !text.includes('reasoningDetails')) return text
  BALANCED_OPAQUE_JSON_PROP_PATTERN.lastIndex = 0
  let result = ''
  let cursor = 0
  let match: RegExpExecArray | null
  while ((match = BALANCED_OPAQUE_JSON_PROP_PATTERN.exec(text)) !== null) {
    const start = match.index
    if (start < cursor) continue
    let valueIdx = start + match[0].length
    const openChar = text[valueIdx]
    if (openChar !== '[' && openChar !== '{') {
      continue
    }
    const closeChar = openChar === '[' ? ']' : '}'
    let depth = 0
    let inString = false
    let escaped = false
    let endIdx = -1
    for (let i = valueIdx; i < text.length; i += 1) {
      const ch = text[i]!
      if (inString) {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === '"') {
          inString = false
        }
        continue
      }
      if (ch === '"') {
        inString = true
      } else if (ch === openChar) {
        depth += 1
      } else if (ch === closeChar) {
        depth -= 1
        if (depth === 0) {
          endIdx = i + 1
          break
        }
      }
    }
    if (endIdx === -1) {
      // Unterminated container: strip through end of string fail-closed so no opaque payload leaks.
      result += text.slice(cursor, start)
      cursor = text.length
      break
    }
    while (endIdx < text.length && /\s/.test(text[endIdx]!)) endIdx += 1
    if (text[endIdx] === ',') endIdx += 1
    result += text.slice(cursor, start)
    cursor = endIdx
    BALANCED_OPAQUE_JSON_PROP_PATTERN.lastIndex = cursor
  }
  result += text.slice(cursor)
  return result
}

export type CliHandoffMode = 'none' | 'portable' | 'delta'

export interface CliHandoffWindow {
  mode: CliHandoffMode
  entries: AiSessionHistoryMessage[]
  baselineSeq: number | null
  latestHistorySeq: number | null
  unsyncedCount: number
  /** True when a warm session missed more content than fits in the delta budget and should rotate to a fresh portable handoff. */
  deltaExceedsBudget: boolean
}

export interface BuildCliHandoffPromptInput {
  mode: Exclude<CliHandoffMode, 'none'>
  /** Full conversation history (used to preserve the original objective in portable mode). */
  allHistory: readonly AiSessionHistoryMessage[]
  /** Relevant history entries (`allHistory` for portable; unsynced subset for delta). */
  entries: readonly AiSessionHistoryMessage[]
  targetKind: CliRuntimeKind
  targetLabel?: string
  previousLabel?: string
  /** True when re-hydrating a cold session for the SAME CLI runtime (not a cross-CLI switch). */
  isSameRuntimeRecovery?: boolean
  gitStateDigest?: string | null
  dynamicSecrets?: readonly string[]
  maxBytes?: number
}

export interface BuildCliHandoffPromptResult {
  text: string
  byteLength: number
  mode: Exclude<CliHandoffMode, 'none'>
  includedMessages: number
  omittedMessages: number
  includedToolSummaries: number
  redacted: boolean
  truncated: boolean
}

export interface IndexedHistoryMessage {
  entry: AiSessionHistoryMessage
  effectiveSeq: number
}

export function boundedUtf8Head(
  value: string,
  maxBytes: number,
  suffix: string = TRUNCATION_SUFFIX
): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value
  const suffixBytes = Buffer.byteLength(suffix, 'utf8')
  if (suffixBytes >= maxBytes) {
    let end = 0
    let bytes = 0
    while (end < suffix.length) {
      const point = suffix.codePointAt(end)!
      const width = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4
      if (bytes + width > maxBytes) break
      bytes += width
      end += point > 0xffff ? 2 : 1
    }
    return suffix.slice(0, end)
  }
  const budget = maxBytes - suffixBytes
  let end = 0
  let bytes = 0
  while (end < value.length) {
    const point = value.codePointAt(end)!
    const width = point <= 0x7f ? 1 : point <= 0x7ff ? 2 : point <= 0xffff ? 3 : 4
    if (bytes + width > budget) break
    bytes += width
    end += point > 0xffff ? 2 : 1
  }
  return value.slice(0, end) + suffix
}

export function boundedUtf8Tail(
  value: string,
  maxBytes: number,
  prefix: string = TAIL_TRUNCATION_PREFIX
): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value
  const prefixBytes = Buffer.byteLength(prefix, 'utf8')
  const budget = Math.max(0, maxBytes - prefixBytes)
  if (budget === 0) return boundedUtf8Head(prefix, maxBytes, '')
  const chars = Array.from(value)
  let start = chars.length
  let bytes = 0
  while (start > 0) {
    const ch = chars[start - 1]!
    const width = Buffer.byteLength(ch, 'utf8')
    if (bytes + width > budget) break
    bytes += width
    start -= 1
  }
  return prefix + chars.slice(start).join('')
}

/**
 * Strips vendor-private opaque reasoning / encrypted signature fragments from text.
 */
export function stripOpaqueVendorReasoningText(text: string): string {
  if (!text) return ''
  let cleaned = stripBalancedOpaqueJsonProperties(text)
  for (const pattern of OPAQUE_TEXT_PATTERNS) {
    pattern.lastIndex = 0
    cleaned = cleaned.replace(pattern, '')
  }
  // Tidy trailing commas left if an inline JSON property was removed.
  return cleaned.replace(/,\s*([}\]])/g, '$1').trim()
}

/**
 * Recursively strips opaque vendor reasoning / signature keys from structured objects.
 */
export function stripOpaqueVendorReasoningFields<T>(value: T, depth = 0): T {
  if (depth > 10 || value === null || value === undefined || typeof value !== 'object') {
    return value
  }
  if (Array.isArray(value)) {
    return value
      .filter((entry) => {
        if (!entry || typeof entry !== 'object') return true
        const type = String((entry as { type?: unknown }).type ?? '').toLowerCase()
        return type !== 'redacted_thinking'
      })
      .map((entry) => stripOpaqueVendorReasoningFields(entry, depth + 1)) as unknown as T
  }
  const source = value as Record<string, unknown>
  const next: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(source)) {
    if (OPAQUE_VENDOR_REASONING_KEYS.has(key)) continue
    next[key] = stripOpaqueVendorReasoningFields(entry, depth + 1)
  }
  return next as T
}

/**
 * Sanitizes text for cross-CLI handoff: strips vendor-private signatures FIRST, then applies
 * `StreamSecretRedactor` + inline credential detectors BEFORE any caller truncates to budget.
 */
export function sanitizeHandoffText(
  raw: string,
  dynamicSecrets: readonly string[] = []
): { text: string; redacted: boolean } {
  if (!raw) return { text: '', redacted: false }
  const stripped = stripOpaqueVendorReasoningText(raw)
  if (!stripped) return { text: '', redacted: false }
  const result = redactOrchestrationText(stripped, dynamicSecrets)
  return { text: result.text, redacted: result.redacted }
}

function buildSafeGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C'
  }
  for (const key of GIT_REPO_OVERRIDE_ENV_VARS) {
    delete env[key]
  }
  return env
}

async function execReadOnlyGit(
  cwd: string,
  args: readonly string[],
  timeoutMs: number
): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', [...args], {
      cwd,
      env: buildSafeGitEnv(),
      timeout: timeoutMs,
      maxBuffer: DEFAULT_GIT_MAX_BUFFER,
      windowsHide: true
    })
    return typeof stdout === 'string' ? stdout : String(stdout ?? '')
  } catch {
    return null
  }
}

/**
 * Captures a compact, read-only git workspace digest (branch, short status, diff stat) for
 * Portable & Delta Handoffs. Fails open (`null`) for non-git directories or unavailable `git`.
 */
export async function collectWorkspaceGitStateDigest(
  cwd: string,
  options?: { timeoutMs?: number; maxLines?: number }
): Promise<string | null> {
  const normalizedCwd = cwd.trim()
  if (!normalizedCwd) return null
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GIT_PROBE_TIMEOUT_MS
  const maxLines = options?.maxLines ?? DEFAULT_GIT_STATUS_MAX_LINES

  const rawBranch = await execReadOnlyGit(
    normalizedCwd,
    ['rev-parse', '--abbrev-ref', 'HEAD'],
    timeoutMs
  )
  if (rawBranch === null) return null

  let branch = rawBranch.trim()
  if (!branch || branch === 'HEAD') {
    const shortSha = await execReadOnlyGit(
      normalizedCwd,
      ['rev-parse', '--short', 'HEAD'],
      timeoutMs
    )
    branch = shortSha?.trim() ? `detached@${shortSha.trim()}` : 'detached'
  }

  const [rawStatus, rawDiffStat] = await Promise.all([
    execReadOnlyGit(normalizedCwd, ['status', '--short', '--untracked-files=normal'], timeoutMs),
    execReadOnlyGit(normalizedCwd, ['diff', '--stat', '--no-color'], timeoutMs)
  ])

  const statusLines = (rawStatus ?? '')
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0)

  const lines: string[] = [`Branch: ${branch}`]
  if (statusLines.length === 0) {
    lines.push('Status: (clean working tree)')
  } else {
    const shown = statusLines.slice(0, maxLines)
    lines.push('Status:')
    lines.push(...shown)
    if (statusLines.length > maxLines) {
      lines.push(`(+${statusLines.length - maxLines} more status entries)`)
    }
  }

  const diffStat = (rawDiffStat ?? '').trim()
  if (diffStat) {
    lines.push('Modified files diff stat:')
    lines.push(diffStat)
  }

  return lines.join('\n')
}

const PROVIDER_DISPLAY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  'claude-cli': 'Claude Code',
  claude: 'Claude Code',
  'claude-config': 'Claude',
  'codex-cli': 'Codex',
  codex: 'Codex',
  'codex-config': 'Codex',
  'omp-cli': 'OMP',
  omp: 'OMP',
  'oh-my-pi': 'OMP',
  'omp-config': 'OMP',
  'gemini-cli': 'Gemini CLI',
  gemini: 'Gemini CLI',
  'opencode-cli': 'OpenCode',
  opencode: 'OpenCode',
  'kiro-cli': 'Kiro',
  kiro: 'Kiro',
  'cursor-cli': 'Cursor',
  cursor: 'Cursor',
  'antigravity-cli': 'Antigravity',
  antigravity: 'Antigravity',
  'default-pi': 'Tuff Pi',
  'pi-cli': 'Pi',
  pi: 'Pi',
  anthropic: 'Anthropic',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  siliconflow: 'SiliconFlow',
  local: 'Local',
  nexus: 'Nexus'
})

export function formatExecutorDisplayLabel(params: {
  kind?: CliRuntimeKind | null
  profileId?: string
  provider?: string
  model?: string
}): string {
  if (params.kind && params.kind in CLI_DRIVER_REGISTRY) {
    return CLI_DRIVER_REGISTRY[params.kind].displayName
  }
  const profileId = params.profileId?.trim() || ''
  if (profileId.startsWith('profile:cli:')) {
    const kindKey = profileId.slice('profile:cli:'.length) as CliRuntimeKind
    if (kindKey in CLI_DRIVER_REGISTRY) {
      return CLI_DRIVER_REGISTRY[kindKey].displayName
    }
  }
  const provider = params.provider?.trim() || ''
  if (provider && provider in PROVIDER_DISPLAY_LABELS) {
    const providerLabel = PROVIDER_DISPLAY_LABELS[provider]!
    if (profileId === 'default-pi' && provider !== 'default-pi') {
      return `Tuff Pi (${providerLabel})`
    }
    return providerLabel
  }
  if (profileId === 'default-pi') {
    return params.model?.trim() ? `Tuff Pi (${params.model.trim()})` : 'Tuff Pi'
  }
  if (provider) return provider
  if (profileId) return profileId
  return 'Previous Runtime'
}

export function indexHistoryWithSeq(
  history: readonly AiSessionHistoryMessage[]
): IndexedHistoryMessage[] {
  let cursor = -1
  return history.map((entry, index) => {
    const seq =
      typeof entry.seq === 'number' && Number.isInteger(entry.seq) && entry.seq >= 0
        ? entry.seq
        : Math.max(index, cursor + 1)
    cursor = Math.max(cursor, seq)
    return { entry, effectiveSeq: seq }
  })
}

export function getLatestHistorySeq(history: readonly AiSessionHistoryMessage[]): number | null {
  if (history.length === 0) return null
  const indexed = indexHistoryWithSeq(history)
  return indexed.at(-1)?.effectiveSeq ?? null
}

function estimateRawDeltaBytes(
  entries: readonly AiSessionHistoryMessage[],
  gitStateDigest: string | null | undefined,
  dynamicSecrets: readonly string[]
): number {
  // When pre-checking before collecting git state (`gitStateDigest === undefined`), reserve
  // ~4.5 KiB for the git digest cap (4 KiB) + envelope/headings so 12-15.5 KiB deltas promote
  // cleanly to a fresh Portable Handoff instead of silently truncating.
  let total =
    gitStateDigest === undefined
      ? DEFAULT_DELTA_OVERHEAD_RESERVE_BYTES
      : (gitStateDigest
          ? Buffer.byteLength(sanitizeHandoffText(gitStateDigest, dynamicSecrets).text, 'utf8')
          : 0) + 512
  for (const entry of entries) {
    total += Buffer.byteLength(sanitizeHandoffText(entry.text, dynamicSecrets).text, 'utf8') + 24
    for (const tool of entry.toolSummaries ?? []) {
      total +=
        Buffer.byteLength(tool.name, 'utf8') +
        Buffer.byteLength(tool.status, 'utf8') +
        (tool.summary
          ? Buffer.byteLength(sanitizeHandoffText(tool.summary, dynamicSecrets).text, 'utf8')
          : 0) +
        16
    }
  }
  return total
}

/**
 * Resolves whether an external CLI turn needs `'none'`, `'delta'`, or `'portable'` handoff,
 * eliminating `A -> B -> A` amnesia while keeping same-CLI consecutive turns zero-overhead.
 */
export function resolveCliHandoffWindow(params: {
  history: readonly AiSessionHistoryMessage[]
  hasNativeSession: boolean
  targetKind: CliRuntimeKind
  syncedThroughMessageSeq?: number | null
  freshContext?: boolean
  deltaMaxBytes?: number
  gitStateDigest?: string | null
  dynamicSecrets?: readonly string[]
}): CliHandoffWindow {
  const indexed = indexHistoryWithSeq(params.history)
  const latestHistorySeq = indexed.at(-1)?.effectiveSeq ?? null

  if (params.freshContext === true || indexed.length === 0) {
    return {
      mode: 'none',
      entries: [],
      baselineSeq:
        typeof params.syncedThroughMessageSeq === 'number' ? params.syncedThroughMessageSeq : null,
      latestHistorySeq,
      unsyncedCount: 0,
      deltaExceedsBudget: false
    }
  }

  if (
    !params.hasNativeSession ||
    params.syncedThroughMessageSeq === UNSYNCED_HANDOFF_WATERMARK_SEQ
  ) {
    return {
      mode: 'portable',
      entries: indexed.map((item) => item.entry),
      baselineSeq: null,
      latestHistorySeq,
      unsyncedCount: indexed.length,
      deltaExceedsBudget: false
    }
  }

  const targetProviderId = cliProviderIdForKind(params.targetKind)
  const targetProfileId = CLI_DRIVER_REGISTRY[params.targetKind].profileId

  let effectiveBaseline: number
  if (
    typeof params.syncedThroughMessageSeq === 'number' &&
    Number.isInteger(params.syncedThroughMessageSeq) &&
    params.syncedThroughMessageSeq >= 0
  ) {
    effectiveBaseline = params.syncedThroughMessageSeq
  } else {
    // Upgrade-safe fallback for legacy pre-0061 rows with NULL watermark: infer from the latest
    // assistant message produced by this same CLI provider so same-CLI threads don't re-inject
    // history while switched A -> B -> A threads still recover foreign-provider turns.
    let inferred = -1
    for (const item of indexed) {
      if (
        item.entry.role === 'assistant' &&
        (item.entry.provider === targetProviderId || item.entry.profileId === targetProfileId)
      ) {
        inferred = item.effectiveSeq
      }
    }
    effectiveBaseline = inferred
  }

  const unsynced = indexed
    .filter((item) => item.effectiveSeq > effectiveBaseline)
    .map((item) => item.entry)

  if (unsynced.length === 0) {
    return {
      mode: 'none',
      entries: [],
      baselineSeq: effectiveBaseline >= 0 ? effectiveBaseline : null,
      latestHistorySeq,
      unsyncedCount: 0,
      deltaExceedsBudget: false
    }
  }

  const deltaMaxBytes = params.deltaMaxBytes ?? DEFAULT_DELTA_HANDOFF_MAX_BYTES
  const estimatedBytes = estimateRawDeltaBytes(
    unsynced,
    params.gitStateDigest,
    params.dynamicSecrets ?? []
  )
  const deltaExceedsBudget = estimatedBytes > deltaMaxBytes

  return {
    mode: 'delta',
    entries: unsynced,
    baselineSeq: effectiveBaseline >= 0 ? effectiveBaseline : null,
    latestHistorySeq,
    unsyncedCount: unsynced.length,
    deltaExceedsBudget
  }
}

export function findPreviousExecutorLabel(
  history: readonly AiSessionHistoryMessage[],
  fallback?: { profileId?: string; provider?: string; model?: string }
): string {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const entry = history[i]!
    if (entry.role === 'assistant' && (entry.profileId || entry.provider || entry.model)) {
      return formatExecutorDisplayLabel({
        profileId: entry.profileId,
        provider: entry.provider,
        model: entry.model
      })
    }
  }
  if (fallback && (fallback.profileId || fallback.provider || fallback.model)) {
    return formatExecutorDisplayLabel(fallback)
  }
  return 'Previous Runtime'
}

function formatToolSummaryLine(
  tool: AiSessionHistoryToolSummary,
  dynamicSecrets: readonly string[]
): { line: string; redacted: boolean } {
  const safeName = sanitizeHandoffText(tool.name || 'tool', dynamicSecrets)
  const safeStatus = sanitizeHandoffText(tool.status || 'done', dynamicSecrets)
  const safeSummary = tool.summary ? sanitizeHandoffText(tool.summary, dynamicSecrets) : null
  const detail = safeSummary?.text
    ? `: ${boundedUtf8Head(safeSummary.text.replace(/\s+/g, ' ').trim(), DEFAULT_SINGLE_TOOL_SUMMARY_MAX_BYTES, '…')}`
    : ''
  return {
    line: `- ${safeName.text || 'tool'} (${safeStatus.text || 'done'})${detail}`,
    redacted: safeName.redacted || safeStatus.redacted || Boolean(safeSummary?.redacted)
  }
}

function formatTranscriptEntry(
  entry: AiSessionHistoryMessage,
  dynamicSecrets: readonly string[]
): { line: string; redacted: boolean } {
  const safeText = sanitizeHandoffText(entry.text, dynamicSecrets)
  if (!safeText.text) return { line: '', redacted: safeText.redacted }
  let roleTag: string = entry.role
  let labelRedacted = false
  if (entry.role === 'assistant' && (entry.provider || entry.profileId)) {
    const rawLabel = formatExecutorDisplayLabel({
      profileId: entry.profileId,
      provider: entry.provider,
      model: entry.model
    })
    const safeLabel = sanitizeHandoffText(rawLabel, dynamicSecrets)
    labelRedacted = safeLabel.redacted
    roleTag = `assistant (${safeLabel.text || 'assistant'})`
  }
  return {
    line: `${roleTag}: ${safeText.text}`,
    redacted: safeText.redacted || labelRedacted
  }
}

/**
 * Builds a strictly budgeted, redact-before-truncate Portable Handoff (cold switch) or Delta
 * Handoff (warm A -> B -> A return) envelope for external CLI prompts.
 */
export function buildCliHandoffPrompt(
  input: BuildCliHandoffPromptInput
): BuildCliHandoffPromptResult {
  const dynamicSecrets = input.dynamicSecrets ?? []
  const maxBytes =
    input.maxBytes ??
    (input.mode === 'portable'
      ? DEFAULT_PORTABLE_HANDOFF_MAX_BYTES
      : DEFAULT_DELTA_HANDOFF_MAX_BYTES)
  const rawTargetLabel = input.targetLabel || formatExecutorDisplayLabel({ kind: input.targetKind })
  const rawPreviousLabel =
    input.previousLabel ||
    findPreviousExecutorLabel(input.entries.length ? input.entries : input.allHistory)
  const safeTarget = sanitizeHandoffText(rawTargetLabel, dynamicSecrets)
  const safePrevious = sanitizeHandoffText(rawPreviousLabel, dynamicSecrets)
  const targetLabel = safeTarget.text || formatExecutorDisplayLabel({ kind: input.targetKind })
  const previousLabel = safePrevious.text || 'Previous Runtime'

  let anyRedacted = safeTarget.redacted || safePrevious.redacted
  let anyTruncated = false

  const headerLine =
    input.mode === 'portable'
      ? input.isSameRuntimeRecovery
        ? `[Tuff Portable Handoff — Resuming ${targetLabel} context]`
        : `[Tuff Portable Handoff — Switched from ${previousLabel} -> ${targetLabel}]`
      : `[Tuff Delta Handoff — Syncing ${input.entries.length} missed message(s) from ${previousLabel} -> ${targetLabel}]`

  const guidanceLine =
    input.mode === 'portable'
      ? 'Continue seamlessly from this conversation handoff. Rely on the visible transcript, tool outcomes, and current workspace git state below without redoing completed work.'
      : 'While this native session was paused, another runtime handled the turns below. Sync your context with these missed turns and the current workspace git state before answering the next request.'

  const sections: string[] = [`${headerLine}\n${guidanceLine}`]

  // 1. Original Objective (always preserved in portable mode even when middle turns are trimmed).
  if (input.mode === 'portable') {
    const firstUser = input.allHistory.find(
      (entry) => entry.role === 'user' && entry.text.trim().length > 0
    )
    if (firstUser) {
      const safeObj = sanitizeHandoffText(firstUser.text, dynamicSecrets)
      if (safeObj.redacted) anyRedacted = true
      if (safeObj.text) {
        const objectiveBudget = Math.min(
          DEFAULT_HANDOFF_OBJECTIVE_MAX_BYTES,
          Math.floor(maxBytes * 0.25)
        )
        const boundedObj = boundedUtf8Head(safeObj.text, objectiveBudget)
        if (boundedObj !== safeObj.text) anyTruncated = true
        sections.push(`Original objective:\n${boundedObj}`)
      }
    }
  }

  // 2. Workspace Git State Digest (redacted before truncation).
  if (input.gitStateDigest && input.gitStateDigest.trim()) {
    const safeGit = sanitizeHandoffText(input.gitStateDigest, dynamicSecrets)
    if (safeGit.redacted) anyRedacted = true
    if (safeGit.text) {
      const gitBudget = Math.min(DEFAULT_HANDOFF_GIT_DIGEST_MAX_BYTES, Math.floor(maxBytes * 0.25))
      const boundedGit = boundedUtf8Head(safeGit.text, gitBudget)
      if (boundedGit !== safeGit.text) anyTruncated = true
      sections.push(`Workspace git state:\n${boundedGit}`)
    }
  }

  // 3. Key Tool Calls & Outcome Summaries (tail-biased, newest calls preserved).
  const rawTools: AiSessionHistoryToolSummary[] = []
  for (const entry of input.entries) {
    if (Array.isArray(entry.toolSummaries) && entry.toolSummaries.length > 0) {
      rawTools.push(...entry.toolSummaries)
    }
  }
  let includedToolSummaries = 0
  if (rawTools.length > 0) {
    const toolBudget = Math.min(
      input.mode === 'portable'
        ? DEFAULT_PORTABLE_TOOL_SUMMARY_MAX_BYTES
        : DEFAULT_DELTA_TOOL_SUMMARY_MAX_BYTES,
      Math.floor(maxBytes * 0.25)
    )
    const toolHeader = 'Key tool calls & outcomes:\n'
    const headerBytes = Buffer.byteLength(toolHeader, 'utf8')
    const keptToolLines: string[] = []
    let usedToolBytes = headerBytes

    for (let i = rawTools.length - 1; i >= 0; i -= 1) {
      const formatted = formatToolSummaryLine(rawTools[i]!, dynamicSecrets)
      if (formatted.redacted) anyRedacted = true
      const lineBytes =
        Buffer.byteLength(formatted.line, 'utf8') + (keptToolLines.length > 0 ? 1 : 0)
      if (usedToolBytes + lineBytes > toolBudget) {
        anyTruncated = true
        break
      }
      keptToolLines.unshift(formatted.line)
      usedToolBytes += lineBytes
      includedToolSummaries += 1
    }

    if (keptToolLines.length > 0) {
      const omittedTools = rawTools.length - includedToolSummaries
      const omitNote =
        omittedTools > 0 ? `[... ${omittedTools} earlier tool call(s) omitted ...]\n` : ''
      sections.push(`${toolHeader}${omitNote}${keptToolLines.join('\n')}`)
    }
  }

  // 4. Budgeted Visible Transcript (tail-biased newest-first within remaining budget).
  const transcriptHeading =
    input.mode === 'portable'
      ? 'Visible conversation transcript:\n'
      : 'Missed conversation turns:\n'
  const prefixUsedBytes =
    Buffer.byteLength(sections.join('\n\n'), 'utf8') +
    Buffer.byteLength('\n\n', 'utf8') +
    Buffer.byteLength(transcriptHeading, 'utf8')
  const remainingTranscriptBudget = Math.max(0, maxBytes - prefixUsedBytes)

  const formattedEntries: string[] = []
  for (const entry of input.entries) {
    const formatted = formatTranscriptEntry(entry, dynamicSecrets)
    if (formatted.redacted) anyRedacted = true
    if (formatted.line) formattedEntries.push(formatted.line)
  }

  let includedMessages = 0
  let omittedMessages = 0
  if (formattedEntries.length > 0 && remainingTranscriptBudget > 64) {
    const kept: string[] = []
    let used = 0
    // Reserve space for a single omission marker in case older messages are trimmed.
    const omitReserveBytes = 64

    for (let i = formattedEntries.length - 1; i >= 0; i -= 1) {
      const line = formattedEntries[i]!
      const sepBytes = kept.length > 0 ? 1 : 0
      const lineBytes = Buffer.byteLength(line, 'utf8')
      const available = remainingTranscriptBudget - used - sepBytes - (i > 0 ? omitReserveBytes : 0)

      if (lineBytes <= available) {
        kept.unshift(line)
        used += lineBytes + sepBytes
        includedMessages += 1
      } else if (kept.length === 0 && available > 32) {
        // Ensure at least the newest message fits (tail-bounded after redaction).
        const clipped = boundedUtf8Tail(line, available)
        kept.unshift(clipped)
        used += Buffer.byteLength(clipped, 'utf8')
        includedMessages += 1
        anyTruncated = true
        break
      } else {
        anyTruncated = true
        break
      }
    }

    omittedMessages = Math.max(0, formattedEntries.length - includedMessages)
    if (kept.length > 0) {
      const omitMarker =
        omittedMessages > 0
          ? `[... ${omittedMessages} earlier message(s) omitted for budget ...]\n`
          : ''
      sections.push(`${transcriptHeading}${omitMarker}${kept.join('\n')}`)
    }
  } else if (formattedEntries.length > 0) {
    omittedMessages = formattedEntries.length
    anyTruncated = true
  }

  let combined = sections.join('\n\n')
  if (Buffer.byteLength(combined, 'utf8') > maxBytes) {
    combined = boundedUtf8Head(combined, maxBytes)
    anyTruncated = true
  }

  return {
    text: combined,
    byteLength: Buffer.byteLength(combined, 'utf8'),
    mode: input.mode,
    includedMessages,
    omittedMessages,
    includedToolSummaries,
    redacted: anyRedacted,
    truncated: anyTruncated
  }
}
