import type {
  IntelligenceMessage,
  IntelligencePartEvent,
  IntelligenceProviderConfig,
  IntelligenceReasoningLevel,
  IntelligenceUsageInfo
} from '@talex-touch/tuff-intelligence'
import type {
  ReasoningEffortPlan,
  ReasoningEffortWire
} from '@talex-touch/utils/intelligence/reasoning-effort'
import type {
  CliExecutableForm,
  CliExecutableLookup,
  ResolvedCliExecutable
} from './cli/cli-executable'
import {
  getResolvedCliExecutable,
  resetCliExecutableCache,
  resolveCliExecutable
} from './cli/cli-executable'
import { sandboxUiPrompt } from '@talex-touch/intelligence-uikit/openui-prompt'
import { PI_CLI_PROVIDER_ID } from '@talex-touch/utils/types/intelligence'
import { isFailedStopReason } from './cli/cli-process-runtime'

export { isFailedStopReason }

export { PI_CLI_PROVIDER_ID }
export const PI_CLI_ORIGIN = 'pi-cli'

export const OMP_CLI_PROVIDER_ID = 'omp-cli'
export const OMP_CLI_ORIGIN = 'omp-cli'
export const OMP_CLI_PROFILE_ID = 'profile:cli:omp'

export const CODEX_CLI_PROVIDER_ID = 'codex-cli'
export const CODEX_CLI_ORIGIN = 'codex-cli'
export const CODEX_CLI_PROFILE_ID = 'profile:cli:codex'

export const CLAUDE_CLI_PROVIDER_ID = 'claude-cli'
export const CLAUDE_CLI_ORIGIN = 'claude-cli'
export const CLAUDE_CLI_PROFILE_ID = 'profile:cli:claude'

export const ANTIGRAVITY_CLI_PROVIDER_ID = 'antigravity-cli'
export const ANTIGRAVITY_CLI_ORIGIN = 'antigravity-cli'
export const ANTIGRAVITY_CLI_PROFILE_ID = 'profile:cli:antigravity'

export const OPENCODE_CLI_PROVIDER_ID = 'opencode-cli'
export const OPENCODE_CLI_ORIGIN = 'opencode-cli'
export const OPENCODE_CLI_PROFILE_ID = 'profile:cli:opencode'

export const GEMINI_CLI_PROVIDER_ID = 'gemini-cli'
export const GEMINI_CLI_ORIGIN = 'gemini-cli'
export const GEMINI_CLI_PROFILE_ID = 'profile:cli:gemini'

export const KIRO_CLI_PROVIDER_ID = 'kiro-cli'
export const KIRO_CLI_ORIGIN = 'kiro-cli'
export const KIRO_CLI_PROFILE_ID = 'profile:cli:kiro'

export const CURSOR_CLI_PROVIDER_ID = 'cursor-cli'
export const CURSOR_CLI_ORIGIN = 'cursor-cli'
export const CURSOR_CLI_PROFILE_ID = 'profile:cli:cursor'

const EXTERNAL_CLI_PROVIDER_IDS = new Set<string>([
  OMP_CLI_PROVIDER_ID,
  CODEX_CLI_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  ANTIGRAVITY_CLI_PROVIDER_ID,
  OPENCODE_CLI_PROVIDER_ID,
  GEMINI_CLI_PROVIDER_ID,
  KIRO_CLI_PROVIDER_ID,
  CURSOR_CLI_PROVIDER_ID
])

const EXTERNAL_CLI_ORIGINS = new Set<string>([
  OMP_CLI_ORIGIN,
  CODEX_CLI_ORIGIN,
  CLAUDE_CLI_ORIGIN,
  ANTIGRAVITY_CLI_ORIGIN,
  OPENCODE_CLI_ORIGIN,
  GEMINI_CLI_ORIGIN,
  KIRO_CLI_ORIGIN,
  CURSOR_CLI_ORIGIN
])

/**
 * `pi` ships its own credentials, so the provider has no key to fall back on. When the binary is
 * missing there is nothing to degrade to — the caller has to be told to install it or pick another
 * provider, which is why this is a distinct message rather than a generic spawn failure.
 */
export const PI_CLI_NOT_FOUND = 'PI_CLI_NOT_FOUND'

/**
 * Raised when a cancelled or failed run's child survived both SIGTERM and SIGKILL. Stable in both
 * `error.code` and `error.message`: a live child can keep using tools and billing, so callers
 * match on it rather than on prose.
 */
export const PI_CLI_TERMINATION_FAILED = 'PI_CLI_TERMINATION_FAILED'

export function isPiCliProviderConfig(config: IntelligenceProviderConfig): boolean {
  return config.id === PI_CLI_PROVIDER_ID || config.metadata?.origin === PI_CLI_ORIGIN
}

export function isCliAgentProviderConfig(config: IntelligenceProviderConfig): boolean {
  if (isPiCliProviderConfig(config)) return true
  if (EXTERNAL_CLI_PROVIDER_IDS.has(config.id)) return true
  const origin = config.metadata?.origin
  return typeof origin === 'string' && EXTERNAL_CLI_ORIGINS.has(origin)
}

// ============================================================================
// Executable discovery
// ============================================================================

/**
 * The user's 「选择程序」 pick for the CLI behind `lookup`
 * (`localAiCli.providers[id].executableOverride`), or `undefined`.
 *
 * Installed by the module that owns the app settings (`setCliSettingsOverrideReader`) rather than
 * read from storage here: this file is imported by every CLI provider and its tests, and the
 * storage module would come along with it. With no reader installed, every lookup runs without a
 * settings override.
 */
export type CliSettingsOverrideReader = (lookup: CliExecutableLookup) => string | undefined

let settingsOverrideReader: CliSettingsOverrideReader | null = null

export function setCliSettingsOverrideReader(reader: CliSettingsOverrideReader | null): void {
  settingsOverrideReader = reader
}

function settingsOverrideFor(lookup: CliExecutableLookup): string | undefined {
  try {
    return settingsOverrideReader?.(lookup)?.trim() || undefined
  } catch {
    // Settings not readable yet: look the CLI up the way a profile without a pick would.
    return undefined
  }
}

/**
 * Resolves with the current settings override. The chat providers and the local agent read the
 * same pick, so one CLI never answers as two different programs.
 */
async function resolveWithSettings(
  lookup: CliExecutableLookup
): Promise<ResolvedCliExecutable | null> {
  return await resolveCliExecutable(lookup, { settingsOverride: settingsOverrideFor(lookup) })
}

function getResolvedWithSettings(
  lookup: CliExecutableLookup
): ResolvedCliExecutable | null | undefined {
  return getResolvedCliExecutable(lookup.command, settingsOverrideFor(lookup))
}

/**
 * `pie` (`@talex-touch/touch-pie`) is pi's installer-shaped alias: it finds `pi` and passes every
 * argument through, intercepting only `update` / `version` / `about`. Same protocol, same
 * catalogue under `~/.pi/agent` — so it is the fallback form of the pi provider, searched only
 * once every location for `pi` itself has come up empty.
 */
export const PI_CLI_LOOKUP: CliExecutableLookup = {
  command: 'pi',
  fallbackCommands: ['pie'],
  envOverride: 'TUFF_PI_CLI_PATH'
}

/**
 * Resolves the `pi` binary: an explicit override, the settings pick, then PATH, then the
 * version-manager and fixed roots. The result is cached because a miss walks several directories
 * and the answer only changes when the user installs or removes the CLI.
 */
export async function resolvePiExecutable(): Promise<string | null> {
  return (await resolveWithSettings(PI_CLI_LOOKUP))?.path ?? null
}

/** Test seam and install-time refresh: drops the memoised lookup so the next resolve re-scans. */
export function resetPiExecutableCache(): void {
  resetCliExecutableCache(PI_CLI_LOOKUP.command)
}

/**
 * Synchronous read of the memoised lookup, for callers that cannot await.
 *
 * `undefined` means "not probed yet" and is deliberately distinct from `null` ("probed, absent") —
 * config assembly runs on every invoke and must not treat an unprobed machine as one without the
 * CLI. Call {@link probePiCliAvailability} once at startup to settle it.
 */
export function getResolvedPiExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(PI_CLI_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

/**
 * Which name answered the probe: `primary` for `pi`, `fallback` for `pie`. The display name
 * hangs off this ("Pi · Touch Pie"); `undefined` while unprobed or when neither exists.
 */
export function getResolvedPiForm(): CliExecutableForm | undefined {
  return getResolvedWithSettings(PI_CLI_LOOKUP)?.form
}

export async function probePiCliAvailability(): Promise<boolean> {
  return Boolean(await resolvePiExecutable())
}

export const OMP_CLI_LOOKUP: CliExecutableLookup = {
  command: 'omp',
  envOverride: 'TUFF_OMP_CLI_PATH'
}

export async function resolveOmpExecutable(): Promise<string | null> {
  return (await resolveWithSettings(OMP_CLI_LOOKUP))?.path ?? null
}

export function getResolvedOmpExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(OMP_CLI_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

export async function probeOmpCliAvailability(): Promise<boolean> {
  return Boolean(await resolveOmpExecutable())
}

export const CODEX_CLI_LOOKUP: CliExecutableLookup = {
  command: 'codex',
  envOverride: 'TUFF_CODEX_CLI_PATH'
}

export async function resolveCodexExecutable(): Promise<string | null> {
  return (await resolveWithSettings(CODEX_CLI_LOOKUP))?.path ?? null
}

export function getResolvedCodexExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(CODEX_CLI_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

export async function probeCodexCliAvailability(): Promise<boolean> {
  return Boolean(await resolveCodexExecutable())
}

export const CLAUDE_CLI_LOOKUP: CliExecutableLookup = {
  command: 'claude',
  envOverride: 'TUFF_CLAUDE_CLI_PATH'
}

export async function resolveClaudeExecutable(): Promise<string | null> {
  return (await resolveWithSettings(CLAUDE_CLI_LOOKUP))?.path ?? null
}

export function getResolvedClaudeExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(CLAUDE_CLI_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

export async function probeClaudeCliAvailability(): Promise<boolean> {
  return Boolean(await resolveClaudeExecutable())
}

export const CODEX_ACP_LOOKUP: CliExecutableLookup = {
  command: 'codex-acp',
  envOverride: 'TUFF_CODEX_ACP_PATH'
}

export async function resolveCodexAcpExecutable(): Promise<string | null> {
  return (await resolveWithSettings(CODEX_ACP_LOOKUP))?.path ?? null
}

export function getResolvedCodexAcpExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(CODEX_ACP_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

export const CLAUDE_ACP_LOOKUP: CliExecutableLookup = {
  command: 'claude-agent-acp',
  fallbackCommands: ['claude-code-acp'],
  envOverride: 'TUFF_CLAUDE_ACP_PATH'
}

export async function resolveClaudeAcpExecutable(): Promise<string | null> {
  return (await resolveWithSettings(CLAUDE_ACP_LOOKUP))?.path ?? null
}

export function getResolvedClaudeAcpExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(CLAUDE_ACP_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

export const ANTIGRAVITY_CLI_LOOKUP: CliExecutableLookup = {
  command: 'agy',
  envOverride: 'TUFF_ANTIGRAVITY_CLI_PATH'
}

export async function resolveAntigravityExecutable(): Promise<string | null> {
  return (await resolveWithSettings(ANTIGRAVITY_CLI_LOOKUP))?.path ?? null
}

export function getResolvedAntigravityExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(ANTIGRAVITY_CLI_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

export async function probeAntigravityCliAvailability(): Promise<boolean> {
  return Boolean(await resolveAntigravityExecutable())
}

export const OPENCODE_CLI_LOOKUP: CliExecutableLookup = {
  command: 'opencode',
  envOverride: 'TUFF_OPENCODE_CLI_PATH'
}

export async function resolveOpencodeExecutable(): Promise<string | null> {
  return (await resolveWithSettings(OPENCODE_CLI_LOOKUP))?.path ?? null
}

export function getResolvedOpencodeExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(OPENCODE_CLI_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

export async function probeOpencodeCliAvailability(): Promise<boolean> {
  return Boolean(await resolveOpencodeExecutable())
}

export const GEMINI_CLI_LOOKUP: CliExecutableLookup = {
  command: 'gemini',
  envOverride: 'TUFF_GEMINI_CLI_PATH'
}

export async function resolveGeminiExecutable(): Promise<string | null> {
  return (await resolveWithSettings(GEMINI_CLI_LOOKUP))?.path ?? null
}

export function getResolvedGeminiExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(GEMINI_CLI_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

export async function probeGeminiCliAvailability(): Promise<boolean> {
  return Boolean(await resolveGeminiExecutable())
}

export const KIRO_CLI_LOOKUP: CliExecutableLookup = {
  command: 'kiro-cli',
  fallbackCommands: ['kiro'],
  envOverride: 'TUFF_KIRO_CLI_PATH'
}

export async function resolveKiroExecutable(): Promise<string | null> {
  return (await resolveWithSettings(KIRO_CLI_LOOKUP))?.path ?? null
}

export function getResolvedKiroExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(KIRO_CLI_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

export async function probeKiroCliAvailability(): Promise<boolean> {
  return Boolean(await resolveKiroExecutable())
}

export const CURSOR_CLI_LOOKUP: CliExecutableLookup = {
  command: 'cursor-agent',
  fallbackCommands: ['agent'],
  envOverride: 'TUFF_CURSOR_CLI_PATH'
}

export async function resolveCursorExecutable(): Promise<string | null> {
  return (await resolveWithSettings(CURSOR_CLI_LOOKUP))?.path ?? null
}

export function getResolvedCursorExecutable(): string | null | undefined {
  const resolved = getResolvedWithSettings(CURSOR_CLI_LOOKUP)
  return resolved === undefined ? undefined : (resolved?.path ?? null)
}

export async function probeCursorCliAvailability(): Promise<boolean> {
  return Boolean(await resolveCursorExecutable())
}

const ALL_CLI_LOOKUPS: readonly CliExecutableLookup[] = [
  PI_CLI_LOOKUP,
  OMP_CLI_LOOKUP,
  CODEX_CLI_LOOKUP,
  CLAUDE_CLI_LOOKUP,
  CODEX_ACP_LOOKUP,
  CLAUDE_ACP_LOOKUP,
  ANTIGRAVITY_CLI_LOOKUP,
  OPENCODE_CLI_LOOKUP,
  GEMINI_CLI_LOOKUP,
  KIRO_CLI_LOOKUP,
  CURSOR_CLI_LOOKUP
]

export function resetAllCliExecutableCaches(): void {
  for (const lookup of ALL_CLI_LOOKUPS) {
    resetCliExecutableCache(lookup.command)
  }
}

/**
 * What the probe found, by name only: the resolved form for pi, the CLI's name for the others, or
 * `absent`. Paths stay out — they carry the user's name, and whether the CLI is there is the only
 * fact anyone can act on.
 */
export interface CliExecutablesSummary {
  pi: CliExecutableForm | 'absent' | 'unprobed'
  omp: 'omp' | 'absent'
  codex: 'codex' | 'absent'
  claude: 'claude' | 'absent'
  antigravity: 'agy' | 'absent'
  opencode: 'opencode' | 'absent'
  gemini: 'gemini' | 'absent'
  kiro: 'kiro-cli' | 'kiro' | 'absent'
  cursor: 'cursor-agent' | 'agent' | 'absent'
}

export function describeResolvedCliExecutables(): CliExecutablesSummary {
  const kiroCmd = getResolvedWithSettings(KIRO_CLI_LOOKUP)?.command
  const cursorCmd = getResolvedWithSettings(CURSOR_CLI_LOOKUP)?.command
  return {
    pi: getResolvedPiExecutable() === undefined ? 'unprobed' : (getResolvedPiForm() ?? 'absent'),
    omp: getResolvedOmpExecutable() ? 'omp' : 'absent',
    codex: getResolvedCodexExecutable() ? 'codex' : 'absent',
    claude: getResolvedClaudeExecutable() ? 'claude' : 'absent',
    antigravity: getResolvedAntigravityExecutable() ? 'agy' : 'absent',
    opencode: getResolvedOpencodeExecutable() ? 'opencode' : 'absent',
    gemini: getResolvedGeminiExecutable() ? 'gemini' : 'absent',
    kiro: kiroCmd === 'kiro-cli' || kiroCmd === 'kiro' ? kiroCmd : 'absent',
    cursor: cursorCmd === 'cursor-agent' || cursorCmd === 'agent' ? cursorCmd : 'absent'
  }
}

/**
 * Resolves all local CLIs with the current settings overrides, so config assembly — which reads the
 * memo synchronously on every invoke — sees each one as present or absent rather than unprobed.
 * A CLI that fails to resolve is just absent: most machines do not have every CLI installed.
 */
export async function probeAllCliExecutables(): Promise<CliExecutablesSummary> {
  await Promise.allSettled([
    probeOmpCliAvailability(),
    probePiCliAvailability(),
    probeCodexCliAvailability(),
    probeClaudeCliAvailability(),
    probeAntigravityCliAvailability(),
    probeOpencodeCliAvailability(),
    probeGeminiCliAvailability(),
    probeKiroCliAvailability(),
    probeCursorCliAvailability()
  ])
  return describeResolvedCliExecutables()
}

// ============================================================================
// Prompt construction
// ============================================================================

/**
 * `pi` defaults to a coding-assistant system prompt aimed at editing a repository. The home surface
 * replaces it either way; which variant applies depends on whether this spawn granted tools —
 * telling a model "you have no tools" while the allowlist hands it ten is how it politely writes
 * text substitutes instead of ever calling one.
 */
const PI_CLI_BASE_SYSTEM_PROMPT =
  'You are a helpful assistant embedded in the Talex Touch desktop app. ' +
  'Answer concisely and directly.'

export const PI_CLI_DEFAULT_SYSTEM_PROMPT = `${PI_CLI_BASE_SYSTEM_PROMPT} You have no tools available in this conversation.`

const PI_CLI_SANDBOX_UI_PROMPT = sandboxUiPrompt()

export const PI_CLI_TOOLS_SYSTEM_PROMPT =
  `${PI_CLI_BASE_SYSTEM_PROMPT} ` +
  'You have Tuff desktop tools available in this conversation. ' +
  'When the user asks for an interactive UI, chart, form, or visual card, prefer Intelligence UI ' +
  '(tuff_render_ui, tuff_render_form, or tuff_render_chart) instead of writing a plain text substitute. ' +
  'For bespoke interactive tools, calculators, simulations, or custom SVG/Canvas visualizers that ' +
  'native Intelligence UI cannot express, use tuff_render_sandbox_ui. ' +
  'Only invoke tuff_render_widget as a legacy fallback when explicitly required. ' +
  'Announce it first: before invoking a render tool, write one short sentence in the ' +
  "user's language saying what you are about to generate, then call the tool. " +
  'After a render tool succeeds the widget is already on screen — do not repeat its ' +
  'contents as text; at most add one short follow-up sentence. ' +
  'When following up on short continuation prompts (e.g. "goon", "继续"), strictly continue the direct topic of the preceding message (e.g. refining the sequence diagram or addressing edge cases); never arbitrarily invent a new project or dump unrequested boilerplate Vue code. ' +
  'Do not hallucinate fictional component names: Tuff UI primitives are in @talex-touch/tuffex with Tx* prefix (TxButton, TxInput, TxCard, TxForm); never use obsolete or fake names like TButton or TCard.' +
  `\n\n${PI_CLI_SANDBOX_UI_PROMPT}`
const ROLE_LABELS: Record<IntelligenceMessage['role'], string> = {
  system: 'System',
  user: 'User',
  assistant: 'Assistant',
  tool: 'Tool'
}

/**
 * The model has no way to know the wall clock, and an unanchored guess ("today
 * is 2025-02-14") reads as a broken product. Lives on the base system prompt —
 * not in the Auto Context injection, which the user can switch off.
 */
function currentDateLine(now: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(now)
  const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const offsetMinutes = -now.getTimezoneOffset()
  const sign = offsetMinutes >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMinutes)
  return (
    `Current date: ${weekday} ${date}, timezone ${timeZone} ` +
    `(UTC${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}). ` +
    'Trust this over any internal assumption about the date.'
  )
}

/**
 * Cap on a legacy or cross-device transcript seeded into a new native session
 * (≈24k tokens at the 4-chars/token heuristic). Native continuation sends only
 * the newest user turn and lets Pi's own compaction govern the stored context.
 * Oldest bootstrap turns drop wholesale; the newest always survives, even
 * alone over budget.
 */
export const PI_CLI_TRANSCRIPT_CHAR_BUDGET = 96_000

/**
 * Once over budget, the cut advances in fixed chunks rather than per turn.
 * A cut anchored to the newest edge slides one turn forward on every send,
 * rewriting the transcript's head each time — and the provider's prompt
 * cache is a byte-exact prefix match, so that costs the whole cache on
 * every turn of a long thread. Quantizing the cut freezes the kept window
 * until ~a chunk of new turns has accumulated: one cache miss per chunk
 * instead of one per send.
 */
export const PI_CLI_TRANSCRIPT_DROP_CHUNK = 24_000

export interface PiCliPrompt {
  systemPrompt: string
  prompt: string
}

/**
 * Builds either a one-time legacy/bootstrap prompt or the newest turn for an
 * already-bound native Pi session. Positional arguments record as user messages,
 * so native continuation must never flatten assistant turns back into the next
 * user prompt.
 */
export function buildPiPrompt(
  messages: IntelligenceMessage[],
  options?: { toolsGranted?: boolean; now?: Date; nativeContinuation?: boolean }
): PiCliPrompt {
  const systemParts: string[] = []
  const turns: IntelligenceMessage[] = []

  for (const message of messages) {
    const content = message.content?.trim()
    if (!content) continue
    if (message.role === 'system') {
      systemParts.push(content)
      continue
    }
    turns.push({ ...message, content })
  }

  const base = options?.toolsGranted ? PI_CLI_TOOLS_SYSTEM_PROMPT : PI_CLI_DEFAULT_SYSTEM_PROMPT
  const stable = systemParts.length ? `${base}\n\n${systemParts.join('\n\n')}` : base
  // The one line that ever changes rides LAST: the provider's prompt cache is
  // a prefix match, so a day flip then invalidates only the system prompt's
  // tail — never the base prompt and imported rules the whole install shares.
  const systemPrompt = `${stable}\n\n${currentDateLine(options?.now ?? new Date())}`

  const latest = turns[turns.length - 1]
  if (options?.nativeContinuation) {
    return { systemPrompt, prompt: latest?.content ?? '' }
  }
  // A single user turn needs no transcript framing; sending the bare text keeps the common case
  // identical to what the user typed.
  if (turns.length <= 1) {
    return { systemPrompt, prompt: latest?.content ?? '' }
  }

  // Chunk-quantized cut (see PI_CLI_TRANSCRIPT_DROP_CHUNK): the dropped
  // prefix is a pure function of turn sizes and the quantized excess, so it
  // is byte-identical across sends until the next chunk boundary. The guard
  // on `turns.length - 1` keeps the latest turn even alone over budget.
  const totalChars = turns.reduce((sum, turn) => sum + turn.content.length, 0)
  let dropped = 0
  if (totalChars > PI_CLI_TRANSCRIPT_CHAR_BUDGET) {
    const excess = totalChars - PI_CLI_TRANSCRIPT_CHAR_BUDGET
    const cutChars = Math.ceil(excess / PI_CLI_TRANSCRIPT_DROP_CHUNK) * PI_CLI_TRANSCRIPT_DROP_CHUNK
    let cut = 0
    while (dropped < turns.length - 1 && cut < cutChars) {
      cut += turns[dropped]!.content.length
      dropped += 1
    }
  }

  const kept = turns.slice(dropped, -1)
  const lines = kept.map((message) => `${ROLE_LABELS[message.role]}: ${message.content}`)
  if (dropped > 0) {
    // The model must know the thread is longer than what it sees — silence
    // here reads as "the conversation started at this point". No live count:
    // a number that ticked up per send would rewrite this line — and with it
    // the cached prefix of everything below.
    lines.unshift('[Earlier context omitted to fit the context window.]')
  }

  return {
    systemPrompt,
    prompt: `Conversation so far:\n\n${lines.join('\n\n')}\n\n---\n\nUser: ${latest?.content ?? ''}`
  }
}

export interface PiCliToolOptions {
  /**
   * Explicit tool allowlist. The application decides what the agent may
   * touch — this is never derived from pi's own defaults, and an empty or
   * missing list keeps the historical `--no-tools` behaviour.
   */
  tools?: string[]
  /**
   * Path to Tuff's own pi extension, loaded per spawn via `-e`. Explicit
   * loading is what lets `--no-extensions` stay unconditional: the user's
   * globally installed extensions never ride into the app's headless runs,
   * while the app's forwarder still registers (verified: `-e` loads even
   * under `--no-extensions` on pi 0.84).
   */
  extensionPath?: string
  /** Native Pi session selector. Absence keeps non-conversation calls ephemeral. */
  session?: { id: string; create: boolean }
}

/**
 * Prevents untrusted prompt text from matching `pi`/`omp`'s positional `@file` attachment syntax.
 * Only triggers when the prompt starts with `@` (even after leading whitespace), leaving ordinary
 * prompts byte-identical.
 */
export function neutralizePiPositionalPrompt(text: string): string {
  return /^\s*@/.test(text) ? `User: ${text}` : text
}

/**
 * Builds the argument vector for one run.
 *
 * `attachmentPaths` are files already written to disk by the caller; they become `pi`'s `@file`
 * positional arguments, which the CLI reads before the message that follows them
 * (`pi [options] -- [@files...] [messages...]`).
 *
 * `thinking` is the level main planned for this run (`--thinking`, pi 0.84.3 `--help`: off,
 * minimal, low, medium, high, xhigh, max); pi clamps it to what the model offers. Absent — the
 * composer's auto — the flag is left out and pi keeps the user's own `defaultThinkingLevel`.
 */
export function buildPiArgs(
  prompt: PiCliPrompt,
  model?: string,
  toolOptions?: PiCliToolOptions,
  attachmentPaths: string[] = [],
  thinking?: IntelligenceReasoningLevel
): string[] {
  const allowedTools = toolOptions?.tools?.filter((tool) => tool.trim()) ?? []
  const args = [
    '--print',
    '--mode',
    'json',
    // Without an explicit allowlist the home surface grants no tool permissions:
    // the agent must not be able to read, write or run anything on the user's
    // machine. With one, only the named tools are enabled — never pi's defaults.
    ...(allowedTools.length > 0 ? ['--tools', allowedTools.join(',')] : ['--no-tools']),
    ...(toolOptions?.session
      ? [toolOptions.session.create ? '--session-id' : '--session', toolOptions.session.id]
      : ['--no-session']),
    // Unconditional: the user's globally installed extensions must never ride
    // into the app's headless runs. Tuff's own tool forwarder is loaded
    // explicitly below — `-e` still honours the path under `--no-extensions`.
    '--no-extensions',
    ...(allowedTools.length > 0 && toolOptions?.extensionPath
      ? ['-e', toolOptions.extensionPath]
      : []),
    '--no-skills',
    // Without this, `pi` pulls AGENTS.md / CLAUDE.md from the working directory into a chat that has
    // nothing to do with the repository the app happens to be launched from.
    '--no-context-files',
    '--system-prompt',
    prompt.systemPrompt
  ]

  if (model) args.push('--model', model)
  if (thinking) args.push('--thinking', thinking)
  args.push('--')
  for (const path of attachmentPaths) args.push(`@${path}`)
  args.push(neutralizePiPositionalPrompt(prompt.prompt))
  return args
}

/**
 * Builds the argument vector for one `omp` run.
 *
 * `omp` is a `pi` fork with its own isolation vocabulary: pi's `--no-context-files` is not a flag it
 * knows (it calls it `--no-rules`), and neither `--session` nor `--session-id` exists — only
 * `-c/--continue` and `-r/--resume` — so a run is always ephemeral and answer-only. The stream it
 * writes under `--mode json` is pi's NDJSON event for event, so `parsePiCliLine` reads it unchanged.
 *
 * `thinking` replaces the long-standing `off` only when main planned a level: auto keeps sending
 * `--thinking off`, exactly as before this setting existed.
 */
export function buildOmpArgs(
  prompt: PiCliPrompt,
  model?: string,
  attachmentPaths: string[] = [],
  thinking?: IntelligenceReasoningLevel,
  configOverlayPath?: string
): string[] {
  const args = [
    '--print',
    '--mode',
    'json',
    '--no-tools',
    // Applied last by omp, so it wins over the shared config.yml for this run only.
    ...(configOverlayPath ? ['--config', configOverlayPath] : []),
    '--no-extensions',
    '--no-skills',
    '--no-rules',
    '--no-session',
    '--thinking',
    thinking ?? 'off',
    '--system-prompt',
    prompt.systemPrompt
  ]

  if (model) args.push('--model', model)
  args.push('--')
  for (const path of attachmentPaths) args.push(`@${path}`)
  args.push(neutralizePiPositionalPrompt(prompt.prompt))
  return args
}

/**
 * The level a CLI run is sent, if main planned one on that CLI's wire. Any other wire — or none —
 * leaves the argv exactly as it was.
 */
export function cliReasoningLevel(
  plan: ReasoningEffortPlan | undefined,
  wire: Extract<ReasoningEffortWire, 'cli-thinking' | 'codex-config' | 'claude-effort'>
): IntelligenceReasoningLevel | undefined {
  return plan?.wire === wire ? (plan.decision.applied ?? undefined) : undefined
}

// ============================================================================
// NDJSON event parsing
// ============================================================================

interface PiJsonRecord {
  [key: string]: unknown
}

export interface PiCliEvent {
  delta?: string
  usage?: IntelligenceUsageInfo
  provider?: string
  model?: string
  done?: boolean
  /** Structured reasoning/tool event extracted from the agent loop. */
  partEvent?: IntelligencePartEvent
  /** One wire line can settle a whole tool call — start and input together. */
  partEvents?: IntelligencePartEvent[]
  /** How the assistant message that just ended settled: `stop`, `error`, `aborted`, … */
  stopReason?: string
  /** Why the run failed, in `pi`'s own words. Set by a failed message or a spent retry budget. */
  failure?: string
  /** Set on `auto_retry_start`, for the log line that records how often this happens. */
  retry?: { attempt: number; maxAttempts: number; delayMs: number }
}

/**
 * The settled tool call a `toolcall_end` update carries at its top level.
 *
 * This is the ONLY place on the JSON wire that names a tool call before its
 * result: the stdout protocol strips `partial` from every `message_update`
 * (`WithoutPartial` in pi's json-event layer), so `toolcall_start`/`_delta`
 * arrive as bare content indexes — an earlier reader that dug through
 * `partial.content[contentIndex]` returned null on every event and silently
 * dropped the whole tool lifecycle.
 */
export interface PiCliStreamParserState {
  /** Active streaming tool calls keyed by `assistantMessageEvent.contentIndex`. */
  readonly toolCallsByContentIndex: Map<number, { callId: string; name: string }>
  /** Tool calls that have already emitted `tool-start` in the current assistant message. */
  readonly startedCallIds: Set<string>
}

export function createPiCliLineParserState(): PiCliStreamParserState {
  return {
    toolCallsByContentIndex: new Map(),
    startedCallIds: new Set()
  }
}

/**
 * Stateful per-stream NDJSON line parser that correlates `toolcall_start` and `toolcall_delta`
 * events via `contentIndex -> { callId, name }` while preserving `toolcall_end` fallback when
 * earlier events omit call metadata.
 */
export function createPiCliStreamLineParser(): (line: string) => PiCliEvent | null {
  const state = createPiCliLineParserState()
  return (line: string) => parsePiCliLine(line, state)
}

function readContentIndex(record: PiJsonRecord): number | undefined {
  const value = record.contentIndex
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
}

function readToolCallFromBlock(block: unknown): { callId: string; name: string } | null {
  const record = asRecord(block)
  if (!record) return null
  const blockType = readString(record.type)
  if (blockType && blockType !== 'toolCall') return null
  const callId = readString(record.id) ?? readString(record.toolCallId)
  const name = readString(record.name) ?? readString(record.toolName)
  if (!callId || !name) return null
  return { callId, name }
}

function readToolCallFromContentArray(
  content: unknown,
  contentIndex: number | undefined
): { callId: string; name: string } | null {
  if (!Array.isArray(content)) return null
  if (contentIndex !== undefined) {
    const indexed = readToolCallFromBlock(content[contentIndex])
    if (indexed) return indexed
  }
  if (content.length === 1) {
    return readToolCallFromBlock(content[0])
  }
  return null
}

function readToolCallIdentity(
  record: PiJsonRecord,
  event: PiJsonRecord
): { callId: string; name: string; contentIndex?: number } | null {
  const contentIndex = readContentIndex(event)
  const fromToolCall = readToolCallFromBlock(event.toolCall)
  if (fromToolCall) {
    return { ...fromToolCall, ...(contentIndex !== undefined ? { contentIndex } : {}) }
  }

  const directCallId = readString(event.id) ?? readString(event.toolCallId)
  const directName = readString(event.name) ?? readString(event.toolName)
  if (directCallId && directName) {
    return {
      callId: directCallId,
      name: directName,
      ...(contentIndex !== undefined ? { contentIndex } : {})
    }
  }

  const partial = asRecord(event.partial)
  const fromPartial = readToolCallFromContentArray(partial?.content, contentIndex)
  if (fromPartial) {
    return { ...fromPartial, ...(contentIndex !== undefined ? { contentIndex } : {}) }
  }

  const message = asRecord(record.message)
  const fromMessage = readToolCallFromContentArray(message?.content, contentIndex)
  if (fromMessage) {
    return { ...fromMessage, ...(contentIndex !== undefined ? { contentIndex } : {}) }
  }

  return null
}

function readToolCallEnd(
  record: PiJsonRecord
): { id: string; name: string; args?: unknown } | null {
  const toolCall = asRecord(record.toolCall)
  if (!toolCall) return null
  const id = readString(toolCall.id)
  const name = readString(toolCall.name)
  if (!id || !name) return null
  return { id, name, args: toolCall.arguments }
}

function asRecord(value: unknown): PiJsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as PiJsonRecord)
    : null
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

function readCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function parseUsage(value: unknown): IntelligenceUsageInfo | undefined {
  const usage = asRecord(value)
  if (!usage) return undefined

  const promptTokens = readCount(usage.input)
  const completionTokens = readCount(usage.output)
  const totalTokens = readCount(usage.totalTokens) || promptTokens + completionTokens
  // A settled turn always reports non-zero totals; an all-zero usage block means the run failed
  // before billing, and forwarding it would overwrite a real reading from an earlier event.
  if (!promptTokens && !completionTokens && !totalTokens) return undefined

  const cost = asRecord(usage.cost)
  const totalCost = cost?.total
  const reportedCost =
    typeof totalCost === 'number' && Number.isFinite(totalCost) && totalCost >= 0
      ? totalCost
      : undefined

  const cacheReadTokens = readCount(usage.cacheRead)
  return {
    promptTokens,
    completionTokens,
    totalTokens,
    ...(cacheReadTokens > 0 ? { cacheReadTokens } : {}),
    ...(reportedCost !== undefined ? { cost: reportedCost } : {})
  }
}

/**
 * The `session` protocol version this parser was written against.
 *
 * `pi` is not a declared dependency -- it is an external CLI with no version constraint anywhere
 * in the repo -- and the shapes below were read off a live 0.83.0 run. So nothing tells us when
 * an upgrade changes the contract: the fixtures keep passing against a stream that no longer
 * matches production, and the first symptom is a user-visible parsing failure (#970).
 *
 * The release version would be the wrong thing to pin: it moves on every upgrade, most of which
 * change nothing here. `pi` already emits `{"type":"session","version":N,…}` as its first line,
 * and that number moves when the protocol does -- which is the question actually being asked.
 */
export const PI_SESSION_PROTOCOL_VERSION = 3

export interface PiSessionInfo {
  id: string
  version: number
}

/** Exact native identity and protocol revision from a Pi `session` line. */
export function readPiSessionInfo(line: string): PiSessionInfo | null {
  const trimmed = line.trim()
  if (!trimmed) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return null
  }
  const record = asRecord(parsed)
  if (!record || readString(record.type) !== 'session') return null
  const id = readString(record.id)
  const version = record.version
  return id && typeof version === 'number' && Number.isFinite(version) ? { id, version } : null
}

export function readPiSessionProtocolVersion(line: string): number | null {
  return readPiSessionInfo(line)?.version ?? null
}

/**
 * Maps one NDJSON line onto the fields this provider forwards. Returns `null` for the many event
 * types the chat surface has no use for (`session`, `turn_start`, tool traffic, …) so the caller can
 * skip them without knowing the full `pi` event vocabulary.
 *
 * Passing a per-stream {@link PiCliStreamParserState} enables stateful correlation between
 * `toolcall_start` and subsequent `toolcall_delta` lines via `contentIndex -> { callId, name }`.
 */
export function parsePiCliLine(line: string, state?: PiCliStreamParserState): PiCliEvent | null {
  const trimmed = line.trim()
  if (!trimmed) return null

  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    // `pi` writes diagnostics to stderr, so a non-JSON line on stdout is noise rather than a signal
    // worth failing the whole turn over.
    return null
  }

  const record = asRecord(parsed)
  const type = record ? readString(record.type) : undefined
  if (!record || !type) return null

  if (type === 'message_update') {
    const event = asRecord(record.assistantMessageEvent)
    if (!event) return null
    const eventType = readString(event.type)

    if (eventType === 'text_delta') {
      const delta = readString(event.delta)
      return delta ? { delta } : null
    }

    if (eventType === 'thinking_start') return { partEvent: { kind: 'reasoning-start' } }
    if (eventType === 'thinking_delta') {
      const delta = readString(event.delta)
      return delta ? { partEvent: { kind: 'reasoning-delta', delta } } : null
    }
    if (eventType === 'thinking_end') return { partEvent: { kind: 'reasoning-end' } }

    if (eventType === 'toolcall_start') {
      const identity = readToolCallIdentity(record, event)
      if (!identity) return null
      if (state) {
        if (identity.contentIndex !== undefined) {
          state.toolCallsByContentIndex.set(identity.contentIndex, {
            callId: identity.callId,
            name: identity.name
          })
        }
        if (state.startedCallIds.has(identity.callId)) return null
        state.startedCallIds.add(identity.callId)
      }
      return {
        partEvent: {
          kind: 'tool-start',
          callId: identity.callId,
          name: identity.name
        }
      }
    }

    if (eventType === 'toolcall_delta') {
      const delta = readString(event.delta)
      if (!delta) return null
      const contentIndex = readContentIndex(event)
      const tracked =
        contentIndex !== undefined ? state?.toolCallsByContentIndex.get(contentIndex) : undefined
      const resolved = tracked ?? readToolCallIdentity(record, event)
      if (!resolved) return null
      if (state) {
        if (contentIndex !== undefined && !tracked) {
          state.toolCallsByContentIndex.set(contentIndex, {
            callId: resolved.callId,
            name: resolved.name
          })
        }
        if (!state.startedCallIds.has(resolved.callId)) {
          state.startedCallIds.add(resolved.callId)
          return {
            partEvents: [
              { kind: 'tool-start', callId: resolved.callId, name: resolved.name },
              { kind: 'tool-input-delta', callId: resolved.callId, delta }
            ]
          }
        }
      }
      return {
        partEvent: {
          kind: 'tool-input-delta',
          callId: resolved.callId,
          delta
        }
      }
    }

    if (eventType === 'toolcall_end') {
      const piece = readToolCallEnd(event)
      if (!piece) return null
      const contentIndex = readContentIndex(event)
      if (state) {
        if (contentIndex !== undefined) {
          state.toolCallsByContentIndex.delete(contentIndex)
        }
        if (state.startedCallIds.has(piece.id)) {
          state.startedCallIds.delete(piece.id)
          return {
            partEvent: { kind: 'tool-input-end', callId: piece.id, input: piece.args }
          }
        }
      }
      return {
        partEvents: [
          { kind: 'tool-start', callId: piece.id, name: piece.name },
          { kind: 'tool-input-end', callId: piece.id, input: piece.args }
        ]
      }
    }

    return null
  }

  // Session-level events ride the same stdout stream as message updates.
  // Auto-compaction is on by default in pi; dropping these left the user
  // blind to their context being squeezed mid-turn.
  if (type === 'compaction_start') {
    const reason = readString(record.reason)
    return { partEvent: { kind: 'compaction-start', ...(reason ? { reason } : {}) } }
  }
  if (type === 'compaction_end') {
    return { partEvent: { kind: 'compaction-end' } }
  }

  // Tool results arrive as their own message role; checked before the
  // assistant-metadata branch below, which ignores every other role.
  if (type === 'message_end') {
    const message = asRecord(record.message)
    if (message && readString(message.role) === 'toolResult') {
      const callId = readString(message.toolCallId)
      const name = readString(message.toolName)
      if (!callId || !name) return null
      const content = Array.isArray(message.content) ? message.content : []
      const output = content
        .map((piece) => {
          const text = asRecord(piece)
          return text && readString(text.type) === 'text' ? (readString(text.text) ?? '') : ''
        })
        .join('')
      return {
        partEvent: {
          kind: 'tool-result',
          callId,
          name,
          output,
          isError: message.isError === true
        }
      }
    }
  }

  if (type === 'message_start' || type === 'message_end' || type === 'turn_end') {
    const message = asRecord(record.message)
    if (!message || readString(message.role) !== 'assistant') return null
    if (state && (type === 'message_start' || type === 'message_end')) {
      state.toolCallsByContentIndex.clear()
      state.startedCallIds.clear()
    }
    const event: PiCliEvent = {}
    const provider = readString(message.provider)
    const model = readString(message.model)
    const usage = parseUsage(message.usage)
    if (provider) event.provider = provider
    if (model) event.model = model
    if (usage) event.usage = usage

    // Only `message_end` settles a message. `message_start` carries a `stopReason` too — `pending`
    // while the text streams, `aborted` on a run that already failed — and `turn_end` repeats the
    // one `message_end` just reported, so reading either would commit text mid-flight or count the
    // same failure twice.
    const stopReason = type === 'message_end' ? readString(message.stopReason) : undefined
    if (stopReason) {
      event.stopReason = stopReason
      if (isFailedStopReason(stopReason)) {
        const errorMessage = readString(message.errorMessage)
        if (errorMessage) event.failure = errorMessage
      } else {
        // `pi` kept this message, so the text streamed since the last commit is final. A tool loop
        // commits several times per turn, once per assistant message it settles.
        event.partEvent = { kind: 'message-commit' }
      }
    }

    return Object.keys(event).length ? event : null
  }

  // `pi` retries a failed turn inside the same process: it drops the abandoned assistant message
  // from its agent state and runs the prompt again, but the deltas it already wrote to stdout
  // cannot be recalled. Without this signal the next attempt's answer lands on top of the one pi
  // just threw away, and the user reads the same paragraph N times.
  if (type === 'auto_retry_start') {
    if (state) {
      state.toolCallsByContentIndex.clear()
      state.startedCallIds.clear()
    }
    return {
      partEvent: { kind: 'text-reset' },
      retry: {
        attempt: readCount(record.attempt),
        maxAttempts: readCount(record.maxAttempts),
        delayMs: readCount(record.delayMs)
      }
    }
  }

  // The retry budget is spent. In `--mode json` this is the only place the reason surfaces: that
  // mode exits 0 whatever happened, so the exit code cannot stand in for it.
  if (type === 'auto_retry_end' && record.success !== true) {
    return { failure: readString(record.finalError) ?? 'pi exhausted its automatic retries' }
  }

  if (type === 'agent_settled') return { done: true }

  return null
}

export interface CliAgentProfileSpec {
  id: string
  name: string
  description: string
  providerId: string
  systemPrompt: string
  getExecutable: () => string | null | undefined
}

export const LOCAL_CLI_PROFILE_SPECS: CliAgentProfileSpec[] = [
  {
    id: 'default-pi',
    name: 'Tuff Pi Coordinator',
    description: 'Host-managed Pi coordinator with explicit tool approval.',
    providerId: PI_CLI_PROVIDER_ID,
    systemPrompt:
      'You are Tuff Coordinator, the central intelligence and coordinator of Tuff Touch. You have access to host tools including real-time web search (browser.search, browser.extract), local shell / terminal command execution (system.exec / bash), local file management (file.read, file.write, file.search), desktop context, and MCP tools. When the user asks you to inspect directories, run commands, search, or edit files, proactively use these tools to fulfill the request accurately and assist the user effectively.',
    getExecutable: getResolvedPiExecutable
  },
  {
    id: CLAUDE_CLI_PROFILE_ID,
    name: 'Claude Code',
    description: 'Local Claude Code CLI agent with host tools.',
    providerId: CLAUDE_CLI_PROVIDER_ID,
    systemPrompt:
      'You are Claude Code, operating as a local workspace agent. Use host tools to inspect files, execute tasks, and coordinate with the user.',
    getExecutable: getResolvedClaudeExecutable
  },
  {
    id: CODEX_CLI_PROFILE_ID,
    name: 'Codex',
    description: 'Local Codex CLI agent with host tools.',
    providerId: CODEX_CLI_PROVIDER_ID,
    systemPrompt:
      'You are Codex, operating as a local workspace agent. Use host tools to inspect files, execute tasks, and coordinate with the user.',
    getExecutable: getResolvedCodexExecutable
  },
  {
    id: OMP_CLI_PROFILE_ID,
    name: 'OMP',
    description: 'Local OMP CLI agent with host tools.',
    providerId: OMP_CLI_PROVIDER_ID,
    systemPrompt:
      'You are OMP, operating as a local workspace agent. Use host tools to inspect files, execute tasks, and coordinate with the user.',
    getExecutable: getResolvedOmpExecutable
  },
  {
    id: ANTIGRAVITY_CLI_PROFILE_ID,
    name: 'Antigravity',
    description: 'Local Antigravity CLI agent (ACP) with host tools.',
    providerId: ANTIGRAVITY_CLI_PROVIDER_ID,
    systemPrompt:
      'You are Antigravity, operating as a local workspace agent. Use host tools to inspect files, execute tasks, and coordinate with the user.',
    getExecutable: getResolvedAntigravityExecutable
  },
  {
    id: OPENCODE_CLI_PROFILE_ID,
    name: 'OpenCode',
    description: 'Local OpenCode CLI agent (ACP) with host tools.',
    providerId: OPENCODE_CLI_PROVIDER_ID,
    systemPrompt:
      'You are OpenCode, operating as a local workspace agent. Use host tools to inspect files, execute tasks, and coordinate with the user.',
    getExecutable: getResolvedOpencodeExecutable
  },
  {
    id: GEMINI_CLI_PROFILE_ID,
    name: 'Gemini CLI',
    description: 'Local Gemini CLI agent (ACP) with host tools.',
    providerId: GEMINI_CLI_PROVIDER_ID,
    systemPrompt:
      'You are Gemini CLI, operating as a local workspace agent. Use host tools to inspect files, execute tasks, and coordinate with the user.',
    getExecutable: getResolvedGeminiExecutable
  },
  {
    id: KIRO_CLI_PROFILE_ID,
    name: 'Kiro',
    description: 'Local Kiro CLI agent (ACP) with host tools.',
    providerId: KIRO_CLI_PROVIDER_ID,
    systemPrompt:
      'You are Kiro, operating as a local workspace agent. Use host tools to inspect files, execute tasks, and coordinate with the user.',
    getExecutable: getResolvedKiroExecutable
  },
  {
    id: CURSOR_CLI_PROFILE_ID,
    name: 'Cursor',
    description: 'Local Cursor Agent CLI (ACP) with host tools.',
    providerId: CURSOR_CLI_PROVIDER_ID,
    systemPrompt:
      'You are Cursor Agent, operating as a local workspace agent. Use host tools to inspect files, execute tasks, and coordinate with the user.',
    getExecutable: getResolvedCursorExecutable
  }
]

export const CLI_PROFILE_PROVIDER_MAP: Readonly<Record<string, string>> = Object.freeze({
  'default-pi': PI_CLI_PROVIDER_ID,
  [CLAUDE_CLI_PROFILE_ID]: CLAUDE_CLI_PROVIDER_ID,
  [CODEX_CLI_PROFILE_ID]: CODEX_CLI_PROVIDER_ID,
  [OMP_CLI_PROFILE_ID]: OMP_CLI_PROVIDER_ID,
  [ANTIGRAVITY_CLI_PROFILE_ID]: ANTIGRAVITY_CLI_PROVIDER_ID,
  [OPENCODE_CLI_PROFILE_ID]: OPENCODE_CLI_PROVIDER_ID,
  [GEMINI_CLI_PROFILE_ID]: GEMINI_CLI_PROVIDER_ID,
  [KIRO_CLI_PROFILE_ID]: KIRO_CLI_PROVIDER_ID,
  [CURSOR_CLI_PROFILE_ID]: CURSOR_CLI_PROVIDER_ID
})
