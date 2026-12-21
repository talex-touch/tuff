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
export const DEFAULT_HANDOFF_CONTRACT_MAX_BYTES = 2 * 1024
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
  'textSignature',
  'text_signature'
])

const OPAQUE_TAG_NAMES = new Set<string>([
  'redacted_thinking',
  'thinking_signature',
  'thought_signature'
])

const OPAQUE_JSON_PROP_PATTERN =
  /"(?:encrypted_content|encryptedContent|thinkingSignature|thinking_signature|thoughtSignature|thought_signature|redacted_thinking|redactedThinking|reasoning_signature|reasoningSignature|reasoning_details|reasoningDetails|textSignature|text_signature)"\s*:\s*/g

function isAsciiWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f'
}

function isTagNameChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 45
  )
}

function findClosingOpaqueTagEnd(lowerText: string, tagName: string, fromIdx: number): number {
  const needle = `</${tagName}`
  let searchPos = fromIdx
  while (searchPos < lowerText.length) {
    const hit = lowerText.indexOf(needle, searchPos)
    if (hit === -1) return -1
    let afterName = hit + needle.length
    while (afterName < lowerText.length && isAsciiWhitespace(lowerText[afterName]!)) {
      afterName += 1
    }
    if (lowerText[afterName] === '>') {
      return afterName + 1
    }
    searchPos = hit + needle.length
  }
  return -1
}

/**
 * Single-pass linear O(n) scanner stripping opaque vendor reasoning/signature XML-like tags
 * (`<redacted_thinking>`, `<thinking_signature>`, `<thought_signature>`). Strips complete blocks
 * and fails closed on unmatched trailing openings without polynomial regex backtracking.
 */
function stripOpaqueVendorTags(text: string): string {
  if (!text.includes('<')) return text
  let lowerText: string | null = null
  let result = ''
  let cursor = 0
  let i = 0

  while (i < text.length) {
    const openPos = text.indexOf('<', i)
    if (openPos === -1) break

    let nameEnd = openPos + 1
    while (nameEnd < text.length && isTagNameChar(text.charCodeAt(nameEnd))) {
      nameEnd += 1
    }
    if (nameEnd === openPos + 1) {
      i = openPos + 1
      continue
    }

    const boundaryCh = text[nameEnd]
    if (
      boundaryCh !== '>' &&
      boundaryCh !== '/' &&
      (boundaryCh === undefined || !isAsciiWhitespace(boundaryCh))
    ) {
      i = openPos + 1
      continue
    }

    const tagName = text.slice(openPos + 1, nameEnd).toLowerCase()
    if (!OPAQUE_TAG_NAMES.has(tagName)) {
      i = nameEnd
      continue
    }

    let openEnd = -1
    let nextLt = -1
    for (let j = nameEnd; j < text.length; j += 1) {
      const ch = text[j]!
      if (ch === '>') {
        openEnd = j
        break
      }
      if (ch === '<') {
        nextLt = j
        break
      }
    }

    if (openEnd === -1) {
      if (nextLt !== -1) {
        i = nextLt
        continue
      }
      // Unterminated trailing opaque opening `<tag ...` with no '>': strip fail-closed.
      result += text.slice(cursor, openPos)
      cursor = text.length
      break
    }

    // Self-closing opaque tag `<tag .../>`.
    let beforeGt = openEnd - 1
    while (beforeGt >= nameEnd && isAsciiWhitespace(text[beforeGt]!)) beforeGt -= 1
    if (text[beforeGt] === '/') {
      result += text.slice(cursor, openPos)
      cursor = openEnd + 1
      i = cursor
      continue
    }

    if (lowerText === null) {
      lowerText = text.toLowerCase()
    }
    const closeEnd = findClosingOpaqueTagEnd(lowerText, tagName, openEnd + 1)
    if (closeEnd === -1) {
      // Unmatched trailing opaque opening: strip fail-closed through end of string in O(n).
      result += text.slice(cursor, openPos)
      cursor = text.length
      break
    }

    result += text.slice(cursor, openPos)
    cursor = closeEnd
    i = closeEnd
  }

  if (cursor === 0) return text
  result += text.slice(cursor)
  return result
}

function trimPrecedingDanglingComma(before: string): string {
  let idx = before.length - 1
  while (idx >= 0 && isAsciiWhitespace(before[idx]!)) idx -= 1
  if (idx >= 0 && before[idx] === ',') {
    return before.slice(0, idx)
  }
  return before
}

/**
 * Single-pass linear scanner stripping serialized JSON properties for vendor-private opaque
 * reasoning/signature keys (string values and arbitrarily nested object/array values), removing
 * dangling JSON separators ONLY at properties actually deleted so visible text like `"a,]"`
 * elsewhere in the message is never altered.
 */
function stripOpaqueJsonProperties(text: string): string {
  if (!text.includes('"')) return text
  OPAQUE_JSON_PROP_PATTERN.lastIndex = 0
  let result = ''
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = OPAQUE_JSON_PROP_PATTERN.exec(text)) !== null) {
    const start = match.index
    if (start < cursor) continue
    const valueIdx = start + match[0].length
    const openChar = text[valueIdx]
    let endIdx = -1

    if (openChar === '"') {
      let escaped = false
      for (let i = valueIdx + 1; i < text.length; i += 1) {
        const ch = text[i]!
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === '"') {
          endIdx = i + 1
          break
        }
      }
    } else if (openChar === '[' || openChar === '{') {
      const closeChar = openChar === '[' ? ']' : '}'
      let depth = 0
      let inString = false
      let escaped = false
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
    } else {
      continue
    }

    if (endIdx === -1) {
      // Unterminated opaque string/container: strip through end of string fail-closed.
      result = trimPrecedingDanglingComma(result + text.slice(cursor, start))
      cursor = text.length
      break
    }

    let afterWs = endIdx
    while (afterWs < text.length && isAsciiWhitespace(text[afterWs]!)) afterWs += 1
    if (text[afterWs] === ',') {
      result += text.slice(cursor, start)
      cursor = afterWs + 1
    } else {
      let before = result + text.slice(cursor, start)
      if (text[afterWs] === '}' || text[afterWs] === ']') {
        before = trimPrecedingDanglingComma(before)
      }
      result = before
      cursor = endIdx
    }
    OPAQUE_JSON_PROP_PATTERN.lastIndex = cursor
  }

  if (cursor === 0) return text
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

/**
 * Priority-preserved structured execution contract carried across mid-session provider handoffs (L015).
 * Allocated a dedicated 2 KiB redact-before-truncate section BEFORE transcript/tool trimming so
 * output schema requirements, linked artifacts, active board claims, and plan steps survive switches.
 */
export interface HandoffContractEnvelope {
  activeOutputSchema?: Record<string, unknown> | null
  linkedArtifactIds?: readonly string[]
  activeBoardClaims?: ReadonlyArray<{
    key: string
    status: string
    claimRepoBranch?: string | null
  }>
  acpPlanEntries?: ReadonlyArray<{
    content: string
    status?: string
  }>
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
  contractEnvelope?: HandoffContractEnvelope | null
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
  /** True when conversation messages or tool outcome summaries were omitted or clipped for budget. */
  contentTruncated: boolean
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
  const withoutTags = stripOpaqueVendorTags(text)
  return stripOpaqueJsonProperties(withoutTags).trim()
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
  options?: {
    timeoutMs?: number
    maxLines?: number
    runGit?: (cwd: string, args: readonly string[], timeoutMs: number) => Promise<string | null>
  }
): Promise<string | null> {
  const normalizedCwd = cwd.trim()
  if (!normalizedCwd) return null
  const timeoutMs = options?.timeoutMs ?? DEFAULT_GIT_PROBE_TIMEOUT_MS
  const maxLines = options?.maxLines ?? DEFAULT_GIT_STATUS_MAX_LINES
  const runGit = options?.runGit ?? execReadOnlyGit

  const rawBranch = await runGit(normalizedCwd, ['rev-parse', '--abbrev-ref', 'HEAD'], timeoutMs)
  if (rawBranch === null) return null

  let branch = rawBranch.trim()
  if (!branch || branch === 'HEAD') {
    const shortSha = await runGit(normalizedCwd, ['rev-parse', '--short', 'HEAD'], timeoutMs)
    branch = shortSha?.trim() ? `detached@${shortSha.trim()}` : 'detached'
  }

  const [rawStatus, rawDiffStat] = await Promise.all([
    runGit(normalizedCwd, ['status', '--short', '--untracked-files=normal'], timeoutMs),
    runGit(normalizedCwd, ['diff', '--stat', '--no-color'], timeoutMs)
  ])

  const lines: string[] = [`Branch: ${branch}`]
  if (rawStatus === null) {
    lines.push('Status: (unavailable)')
  } else {
    const statusLines = rawStatus
      .split(/\r?\n/u)
      .map((line) => line.trimEnd())
      .filter((line) => line.length > 0)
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

export function hasStableHistorySeqs(history: readonly AiSessionHistoryMessage[]): boolean {
  if (history.length === 0) return false
  let prev = -1
  for (const entry of history) {
    if (typeof entry.seq !== 'number' || !Number.isInteger(entry.seq) || entry.seq < 0) {
      return false
    }
    if (entry.seq < prev) {
      return false
    }
    prev = entry.seq
  }
  return true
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
  if (!hasStableHistorySeqs(history)) return null
  return history.at(-1)?.seq ?? null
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

const TOOL_SECTION_HEADER = 'Key tool calls & outcomes:\n'

function doesDeltaExceedBudget(
  entries: readonly AiSessionHistoryMessage[],
  deltaMaxBytes: number,
  gitStateDigest: string | null | undefined,
  dynamicSecrets: readonly string[]
): boolean {
  const deltaToolBudget = Math.min(
    DEFAULT_DELTA_TOOL_SUMMARY_MAX_BYTES,
    Math.floor(deltaMaxBytes * 0.25)
  )
  let toolCount = 0
  let toolSectionBytes = 0
  for (const entry of entries) {
    for (const tool of entry.toolSummaries ?? []) {
      const { line } = formatToolSummaryLine(tool, dynamicSecrets)
      toolSectionBytes += Buffer.byteLength(line, 'utf8') + (toolCount > 0 ? 1 : 0)
      toolCount += 1
    }
  }
  if (toolCount > 0) {
    toolSectionBytes += Buffer.byteLength(TOOL_SECTION_HEADER, 'utf8')
    if (toolSectionBytes > deltaToolBudget) {
      return true
    }
  }

  let formattedCount = 0
  let transcriptBytes = 0
  for (const entry of entries) {
    const { line } = formatTranscriptEntry(entry, dynamicSecrets)
    if (!line) continue
    transcriptBytes += Buffer.byteLength(line, 'utf8') + (formattedCount > 0 ? 1 : 0)
    formattedCount += 1
  }

  // When pre-checking before collecting git state (`gitStateDigest === undefined`), reserve
  // ~4.5 KiB for the git digest cap (4 KiB) + envelope/headings so 12-15.5 KiB deltas promote
  // cleanly to a fresh Portable Handoff instead of silently truncating.
  const gitBudget = Math.min(DEFAULT_HANDOFF_GIT_DIGEST_MAX_BYTES, Math.floor(deltaMaxBytes * 0.25))
  const overheadBytes =
    gitStateDigest === undefined
      ? DEFAULT_DELTA_OVERHEAD_RESERVE_BYTES
      : (gitStateDigest
          ? Math.min(
              Buffer.byteLength(sanitizeHandoffText(gitStateDigest, dynamicSecrets).text, 'utf8'),
              gitBudget
            ) + Buffer.byteLength('Workspace git state:\n\n\n', 'utf8')
          : 0) + 512

  const totalEstimated =
    overheadBytes +
    (toolCount > 0 ? toolSectionBytes + 2 : 0) +
    transcriptBytes +
    (formattedCount > 1 ? 64 : 0)

  return totalEstimated > deltaMaxBytes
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
  const stableSeqs = hasStableHistorySeqs(params.history)
  const latestHistorySeq = stableSeqs ? (params.history.at(-1)?.seq ?? null) : null

  if (params.freshContext === true || params.history.length === 0) {
    return {
      mode: 'none',
      entries: [],
      baselineSeq:
        stableSeqs && typeof params.syncedThroughMessageSeq === 'number'
          ? params.syncedThroughMessageSeq
          : null,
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
      entries: [...params.history],
      baselineSeq: null,
      latestHistorySeq,
      unsyncedCount: params.history.length,
      deltaExceedsBudget: false
    }
  }

  const targetProviderId = cliProviderIdForKind(params.targetKind)
  const targetProfileId = CLI_DRIVER_REGISTRY[params.targetKind].profileId
  const deltaMaxBytes = params.deltaMaxBytes ?? DEFAULT_DELTA_HANDOFF_MAX_BYTES
  const dynamicSecrets = params.dynamicSecrets ?? []

  // Standalone runs (e.g. `listSessionHistory` rolling 50-message window) lack stable monotonic
  // `seq` IDs: NEVER compare a numeric watermark against rebased 0..49 array indices. Use
  // provenance when present or fall back safely to Portable Handoff without skipping turns.
  if (!stableSeqs) {
    let lastOwnIdx = -1
    for (let i = 0; i < params.history.length; i += 1) {
      const entry = params.history[i]!
      if (
        entry.role === 'assistant' &&
        (entry.provider === targetProviderId || entry.profileId === targetProfileId)
      ) {
        lastOwnIdx = i
      }
    }
    if (lastOwnIdx === params.history.length - 1) {
      return {
        mode: 'none',
        entries: [],
        baselineSeq: null,
        latestHistorySeq: null,
        unsyncedCount: 0,
        deltaExceedsBudget: false
      }
    }
    if (lastOwnIdx >= 0) {
      const unsynced = params.history.slice(lastOwnIdx + 1)
      const deltaExceedsBudget = doesDeltaExceedBudget(
        unsynced,
        deltaMaxBytes,
        params.gitStateDigest,
        dynamicSecrets
      )
      return {
        mode: 'delta',
        entries: unsynced,
        baselineSeq: null,
        latestHistorySeq: null,
        unsyncedCount: unsynced.length,
        deltaExceedsBudget
      }
    }
    return {
      mode: 'portable',
      entries: [...params.history],
      baselineSeq: null,
      latestHistorySeq: null,
      unsyncedCount: params.history.length,
      deltaExceedsBudget: false
    }
  }

  const indexed = indexHistoryWithSeq(params.history)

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

  const deltaExceedsBudget = doesDeltaExceedBudget(
    unsynced,
    deltaMaxBytes,
    params.gitStateDigest,
    dynamicSecrets
  )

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
  let contentTruncated = false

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

  // 1.5. Priority-preserved Active Execution Contract Envelope (L015, 2 KiB redact-before-truncate).
  if (input.contractEnvelope) {
    const contractParts: string[] = []
    if (input.contractEnvelope.activeOutputSchema) {
      const safeSchema = sanitizeHandoffText(
        JSON.stringify(input.contractEnvelope.activeOutputSchema),
        dynamicSecrets
      )
      if (safeSchema.redacted) anyRedacted = true
      if (safeSchema.text) {
        contractParts.push(
          `Required outputSchema (submit via tuff_session_submit_output): ${safeSchema.text}`
        )
      }
    }
    if (
      Array.isArray(input.contractEnvelope.linkedArtifactIds) &&
      input.contractEnvelope.linkedArtifactIds.length > 0
    ) {
      const safeIds = input.contractEnvelope.linkedArtifactIds
        .map((id) => sanitizeHandoffText(id, dynamicSecrets))
        .map((res) => {
          if (res.redacted) anyRedacted = true
          return res.text
        })
        .filter(Boolean)
      if (safeIds.length > 0) {
        contractParts.push(`Linked artifactIds: ${safeIds.join(', ')}`)
      }
    }
    if (
      Array.isArray(input.contractEnvelope.activeBoardClaims) &&
      input.contractEnvelope.activeBoardClaims.length > 0
    ) {
      const claimLines = input.contractEnvelope.activeBoardClaims.map((claim) => {
        const raw = `${claim.key} [${claim.status}]${claim.claimRepoBranch ? ` claim=${claim.claimRepoBranch}` : ''}`
        const safe = sanitizeHandoffText(raw, dynamicSecrets)
        if (safe.redacted) anyRedacted = true
        return safe.text
      })
      contractParts.push(`Active board claims: ${claimLines.join('; ')}`)
    }
    if (
      Array.isArray(input.contractEnvelope.acpPlanEntries) &&
      input.contractEnvelope.acpPlanEntries.length > 0
    ) {
      const planLines = input.contractEnvelope.acpPlanEntries.map((entry) => {
        const raw = `[${entry.status || 'pending'}] ${entry.content}`
        const safe = sanitizeHandoffText(raw, dynamicSecrets)
        if (safe.redacted) anyRedacted = true
        return safe.text
      })
      contractParts.push(`Active plan:\n${planLines.join('\n')}`)
    }
    if (contractParts.length > 0) {
      const contractBudget = Math.min(
        DEFAULT_HANDOFF_CONTRACT_MAX_BYTES,
        Math.floor(maxBytes * 0.25)
      )
      const joined = contractParts.join('\n')
      const bounded = boundedUtf8Head(joined, contractBudget)
      if (bounded !== joined) anyTruncated = true
      sections.push(`Active orchestration contract:\n${bounded}`)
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
        contentTruncated = true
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
        contentTruncated = true
        break
      } else {
        anyTruncated = true
        contentTruncated = true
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
    contentTruncated = true
  }

  let combined = sections.join('\n\n')
  if (Buffer.byteLength(combined, 'utf8') > maxBytes) {
    combined = boundedUtf8Head(combined, maxBytes)
    anyTruncated = true
    contentTruncated = true
  }

  return {
    text: combined,
    byteLength: Buffer.byteLength(combined, 'utf8'),
    mode: input.mode,
    includedMessages,
    omittedMessages,
    includedToolSummaries,
    redacted: anyRedacted,
    truncated: anyTruncated,
    contentTruncated
  }
}
