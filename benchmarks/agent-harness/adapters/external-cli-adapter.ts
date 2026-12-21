import type {
  HarnessAdapter,
  HarnessAvailability,
  HarnessRunResult,
  HarnessTrialInput,
  TranscriptEvent,
} from '../types'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'

/**
 * Pluggable headless adapter for external coding-agent CLIs:
 *
 * - `claude`: `claude -p --output-format stream-json --verbose --include-partial-messages --dangerously-skip-permissions`
 * - `codex`:  `codex exec --json --ephemeral --dangerously-bypass-approvals-and-sandbox --skip-git-repo-check -C <repo>`
 * - `pi`:     `pi --print --mode json --no-session --no-extensions --no-skills --no-context-files`
 * - `omp`:    `omp --print --mode json --no-session --no-extensions --no-skills --no-rules`
 *
 * Token accounting deliberately mirrors Tuff's real CLI stream parsers so metrics are apples-to-apples
 * across harnesses:
 * - Claude (`apps/core-app/src/main/modules/ai/providers/cli/claude-stream-json.ts`):
 *   Anthropic's 3 prompt buckets are additive: `input_tokens + cache_creation_input_tokens + cache_read_input_tokens`.
 *   `total_cost_usd` on the `result` event is authoritative when present.
 * - Codex (`apps/core-app/src/main/modules/ai/providers/cli/codex-exec-json.ts`):
 *   OpenAI's `input_tokens` already includes `cached_input_tokens` (reported alongside, not added).
 * - Pi / OMP (`apps/core-app/src/main/modules/ai/providers/pi-cli-runtime.ts`):
 *   Per-assistant-message `message_end.message.usage` carries `input`, `output`, `cacheRead`, `cacheWrite`,
 *   `cost.total`. Note that Pi reports uncached `input` separately from `cacheRead` and `cacheWrite`,
 *   so total prompt tokens = `input + cacheRead + cacheWrite` (same additive semantics as Anthropic/pi-ai).
 *
 * Privacy: parsers extract ONLY structural counts, tool names, byte lengths, and token/cost numbers.
 * Prompt text, assistant text, tool arguments, tool output text, and local paths are NEVER stored.
 */

export type ExternalCliKind = 'claude' | 'codex' | 'pi' | 'omp'

const CHILD_TERM_GRACE_MS = 250
const CHILD_KILL_WAIT_MS = 1_000

interface CliCommandConfig {
  readonly label: string
  readonly defaultBin: string
  readonly fallbackBins?: readonly string[]
  readonly envOverride: string
}

export const EXTERNAL_CLI_CONFIGS: Readonly<Record<ExternalCliKind, CliCommandConfig>> = {
  claude: {
    label: 'Claude Code CLI',
    defaultBin: 'claude',
    envOverride: 'TUFF_CLAUDE_CLI_PATH',
  },
  codex: {
    label: 'Codex CLI',
    defaultBin: 'codex',
    envOverride: 'TUFF_CODEX_CLI_PATH',
  },
  pi: {
    label: 'Pi CLI',
    defaultBin: 'pi',
    fallbackBins: ['pie'],
    envOverride: 'TUFF_PI_CLI_PATH',
  },
  omp: {
    label: 'OMP CLI',
    defaultBin: 'omp',
    envOverride: 'TUFF_OMP_CLI_PATH',
  },
}

type JsonRecord = Record<string, unknown>

function asRecord(value: unknown): JsonRecord | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : null
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function readCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0
}

function readOptionalNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/** Strips paths/whitespace from tool names so nothing resembling a user path enters transcripts. */
function sanitizeToolName(name: string | undefined): string {
  if (!name)
    return 'tool'
  const clean = name.replace(/[^\w.:-]/g, '')
  return clean ? clean.slice(0, 64) : 'tool'
}

// ---------------------------------------------------------------------------------------------
// Stream metric accumulators (pure & unit-testable)
// ---------------------------------------------------------------------------------------------

export interface CliStreamAccumulator {
  ingest: (line: string, tMs: number) => void
  finalize: (wallClockMs: number, exitCode: number | null, aborted: boolean) => HarnessRunResult
}

interface SharedAccumulatorState {
  ttftMs: number | null
  stepGapsMs: number[]
  lastStepEndMs: number | null
  modelSteps: number
  toolCalls: number
  toolErrors: number
  promptTokens: number
  completionTokens: number
  cacheReadTokens: number
  costUsd: number | null
  contextPeakBytes: number | null
  transcript: TranscriptEvent[]
  provider?: string
  model?: string
  failed: boolean
  errorCode?: string
}

function createSharedState(provider: string): SharedAccumulatorState {
  return {
    ttftMs: null,
    stepGapsMs: [],
    lastStepEndMs: null,
    modelSteps: 0,
    toolCalls: 0,
    toolErrors: 0,
    promptTokens: 0,
    completionTokens: 0,
    cacheReadTokens: 0,
    costUsd: null,
    contextPeakBytes: null,
    transcript: [],
    provider,
    failed: false,
  }
}

function finalizeState(
  state: SharedAccumulatorState,
  wallClockMs: number,
  exitCode: number | null,
  aborted: boolean,
): HarnessRunResult {
  const nonZero = exitCode !== null && exitCode !== 0
  const status = aborted ? 'cancelled' : state.failed || nonZero ? 'failed' : 'completed'
  const errorCode
    = status === 'failed' ? (state.errorCode ?? (nonZero ? `EXIT_${exitCode}` : 'CLI_FAILED')) : undefined
  state.transcript.push({ tMs: wallClockMs, kind: status === 'completed' ? 'final' : 'error' })
  return {
    status,
    ...(errorCode ? { errorCode } : {}),
    wallClockMs,
    ttftMs: state.ttftMs,
    stepGapsMs: state.stepGapsMs,
    modelSteps: state.modelSteps,
    toolCalls: state.toolCalls,
    toolErrors: state.toolErrors,
    promptTokens: state.promptTokens,
    completionTokens: state.completionTokens,
    cacheReadTokens: state.cacheReadTokens,
    costUsd: state.costUsd,
    contextPeakBytes: state.contextPeakBytes,
    transcript: state.transcript,
    ...(state.provider ? { provider: state.provider } : {}),
    ...(state.model ? { model: state.model } : {}),
  }
}

/**
 * Parses `claude -p --output-format stream-json --verbose --include-partial-messages`.
 * Matches `claude-stream-json.ts`: additive 3-bucket prompt tokens (`input_tokens +
 * cache_creation_input_tokens + cache_read_input_tokens`) and `total_cost_usd`.
 */
export function createClaudeStreamAccumulator(): CliStreamAccumulator {
  const state = createSharedState('claude')
  let sawResultUsage = false
  let inStep = false
  let stepPromptSum = 0
  let stepCompletionSum = 0
  let stepCacheReadSum = 0

  return {
    ingest(line: string, tMs: number) {
      const trimmed = line.trim()
      if (!trimmed)
        return
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      }
      catch {
        return
      }
      const record = asRecord(parsed)
      const type = record ? readString(record.type) : undefined
      if (!record || !type)
        return

      if (type === 'stream_event') {
        const event = asRecord(record.event)
        const eventType = event ? readString(event.type) : undefined
        if (!event || !eventType)
          return
        if (eventType === 'message_start') {
          if (state.lastStepEndMs !== null)
            state.stepGapsMs.push(Math.max(0, tMs - state.lastStepEndMs))
          state.modelSteps += 1
          inStep = true
          const msg = asRecord(event.message)
          const model = msg ? readString(msg.model) : undefined
          if (model)
            state.model = model
          state.transcript.push({ tMs, kind: 'model_request', step: state.modelSteps })
        }
        else if (eventType === 'content_block_delta' && state.ttftMs === null) {
          state.ttftMs = tMs
          state.transcript.push({ tMs, kind: 'first_token', step: state.modelSteps || 1 })
        }
        return
      }

      if (type === 'assistant') {
        const message = asRecord(record.message)
        if (!message)
          return
        const model = readString(message.model)
        if (model)
          state.model = model
        // If stream_event/message_start wasn't emitted (non-partial mode), count each assistant message as a step.
        if (!inStep) {
          if (state.lastStepEndMs !== null)
            state.stepGapsMs.push(Math.max(0, tMs - state.lastStepEndMs))
          state.modelSteps += 1
        }
        inStep = false
        if (state.ttftMs === null)
          state.ttftMs = tMs
        const usage = asRecord(message.usage)
        const stepPrompt = usage
          ? readCount(usage.input_tokens)
          + readCount(usage.cache_creation_input_tokens)
          + readCount(usage.cache_read_input_tokens)
          : 0
        const stepCompletion = usage ? readCount(usage.output_tokens) : 0
        const stepCacheRead = usage ? readCount(usage.cache_read_input_tokens) : 0
        stepPromptSum += stepPrompt
        stepCompletionSum += stepCompletion
        stepCacheReadSum += stepCacheRead
        if (stepPrompt > 0) {
          state.contextPeakBytes = Math.max(state.contextPeakBytes ?? 0, stepPrompt * 4)
        }
        state.transcript.push({
          tMs,
          kind: 'model_response',
          step: state.modelSteps,
          ...(stepPrompt || stepCompletion
            ? { promptTokens: stepPrompt, completionTokens: stepCompletion, cacheReadTokens: stepCacheRead }
            : {}),
        })
        const content = Array.isArray(message.content) ? message.content : []
        let hasToolUse = false
        for (const item of content) {
          const block = asRecord(item)
          if (block && readString(block.type) === 'tool_use') {
            hasToolUse = true
            state.toolCalls += 1
            state.transcript.push({
              tMs,
              kind: 'tool_call',
              step: state.modelSteps,
              tool: sanitizeToolName(readString(block.name)),
            })
          }
        }
        if (!hasToolUse)
          state.lastStepEndMs = tMs
        return
      }

      if (type === 'user') {
        const message = asRecord(record.message)
        const content = message && Array.isArray(message.content) ? message.content : []
        for (const item of content) {
          const block = asRecord(item)
          if (block && readString(block.type) === 'tool_result') {
            const isError = block.is_error === true
            if (isError)
              state.toolErrors += 1
            const rawContent = block.content
            const bytes
              = typeof rawContent === 'string'
                ? Buffer.byteLength(rawContent)
                : rawContent !== undefined
                  ? Buffer.byteLength(JSON.stringify(rawContent))
                  : 0
            state.transcript.push({ tMs, kind: 'tool_result', step: state.modelSteps, isError, bytes })
            state.lastStepEndMs = tMs
          }
        }
        return
      }

      if (type === 'result') {
        const model = readString(record.model)
        if (model)
          state.model = model
        const usage = asRecord(record.usage)
        if (usage) {
          sawResultUsage = true
          state.promptTokens
            = readCount(usage.input_tokens)
              + readCount(usage.cache_creation_input_tokens)
              + readCount(usage.cache_read_input_tokens)
          state.completionTokens = readCount(usage.output_tokens)
          state.cacheReadTokens = readCount(usage.cache_read_input_tokens)
        }
        const cost = readOptionalNumber(record.total_cost_usd)
        if (cost !== null)
          state.costUsd = cost
        const numTurns = readCount(record.num_turns)
        if (numTurns > state.modelSteps)
          state.modelSteps = numTurns
        if (record.is_error === true) {
          state.failed = true
          state.errorCode = sanitizeToolName(readString(record.subtype) ?? 'CLAUDE_ERROR').toUpperCase()
        }
      }
    },
    finalize(wallClockMs, exitCode, aborted) {
      if (!sawResultUsage) {
        state.promptTokens = stepPromptSum
        state.completionTokens = stepCompletionSum
        state.cacheReadTokens = stepCacheReadSum
      }
      return finalizeState(state, wallClockMs, exitCode, aborted)
    },
  }
}

/**
 * Parses `codex exec --json`.
 * Matches `codex-exec-json.ts`: OpenAI's `input_tokens` already includes `cached_input_tokens`.
 */
export function createCodexStreamAccumulator(): CliStreamAccumulator {
  const state = createSharedState('codex')
  return {
    ingest(line: string, tMs: number) {
      const trimmed = line.trim()
      if (!trimmed)
        return
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      }
      catch {
        return
      }
      const record = asRecord(parsed)
      const type = record ? readString(record.type) : undefined
      if (!record || !type)
        return

      if (type === 'turn.started') {
        if (state.lastStepEndMs !== null)
          state.stepGapsMs.push(Math.max(0, tMs - state.lastStepEndMs))
        state.modelSteps += 1
        state.transcript.push({ tMs, kind: 'model_request', step: state.modelSteps })
        return
      }

      if (type === 'item.started') {
        const item = asRecord(record.item)
        const itemType = item ? readString(item.type) : undefined
        if (itemType && itemType !== 'agent_message' && itemType !== 'reasoning') {
          state.toolCalls += 1
          state.transcript.push({
            tMs,
            kind: 'tool_call',
            step: state.modelSteps || 1,
            tool: sanitizeToolName(itemType),
          })
        }
        return
      }

      if (type === 'item.completed') {
        const item = asRecord(record.item)
        const itemType = item ? readString(item.type) : undefined
        if (!item || !itemType)
          return
        if (itemType === 'agent_message') {
          if (state.ttftMs === null)
            state.ttftMs = tMs
          const text = readString(item.text)
          state.transcript.push({
            tMs,
            kind: 'model_response',
            step: state.modelSteps || 1,
            ...(text ? { bytes: Buffer.byteLength(text) } : {}),
          })
          state.lastStepEndMs = tMs
        }
        else if (itemType === 'command_execution' || itemType === 'mcp_tool_call' || itemType === 'file_change') {
          const exitCode = typeof item.exit_code === 'number' ? item.exit_code : 0
          const isError = item.status === 'failed' || exitCode !== 0
          if (isError)
            state.toolErrors += 1
          const out = readString(item.aggregated_output)
          state.transcript.push({
            tMs,
            kind: 'tool_result',
            step: state.modelSteps || 1,
            tool: sanitizeToolName(itemType),
            isError,
            ...(out ? { bytes: Buffer.byteLength(out) } : {}),
          })
          state.lastStepEndMs = tMs
        }
        return
      }

      if (type === 'turn.completed') {
        if (state.modelSteps === 0)
          state.modelSteps = 1
        const usage = asRecord(record.usage)
        if (usage) {
          const prompt = readCount(usage.input_tokens)
          const completion = readCount(usage.output_tokens)
          const cached = readCount(usage.cached_input_tokens)
          state.promptTokens += prompt
          state.completionTokens += completion
          state.cacheReadTokens += Math.min(cached, prompt)
          if (prompt > 0)
            state.contextPeakBytes = Math.max(state.contextPeakBytes ?? 0, prompt * 4)
        }
        state.lastStepEndMs = tMs
        return
      }

      if (type === 'turn.failed') {
        state.failed = true
        state.errorCode = 'CODEX_TURN_FAILED'
      }
    },
    finalize(wallClockMs, exitCode, aborted) {
      return finalizeState(state, wallClockMs, exitCode, aborted)
    },
  }
}

/**
 * Parses `pi --print --mode json` and `omp --print --mode json` NDJSON streams.
 * Matches `pi-cli-runtime.ts#parsePiCliLine`: reads `message_start`, `message_update` (`text_delta`,
 * `toolcall_end`), `message_end` (both `assistant` usage/cost/stopReason and `toolResult`), and
 * `auto_retry_end`.
 */
export function createPiStreamAccumulator(provider: 'pi' | 'omp' = 'pi'): CliStreamAccumulator {
  const state = createSharedState(provider)
  let costSum = 0
  let sawAnyCost = false
  let costComplete = true

  return {
    ingest(line: string, tMs: number) {
      const trimmed = line.trim()
      if (!trimmed)
        return
      let parsed: unknown
      try {
        parsed = JSON.parse(trimmed)
      }
      catch {
        return
      }
      const record = asRecord(parsed)
      const type = record ? readString(record.type) : undefined
      if (!record || !type)
        return

      if (type === 'message_start') {
        const msg = asRecord(record.message)
        if (msg && readString(msg.role) === 'assistant') {
          if (state.lastStepEndMs !== null)
            state.stepGapsMs.push(Math.max(0, tMs - state.lastStepEndMs))
          state.modelSteps += 1
          const model = readString(msg.model)
          const prov = readString(msg.provider)
          if (model)
            state.model = model
          if (prov)
            state.provider = prov
          state.transcript.push({ tMs, kind: 'model_request', step: state.modelSteps })
        }
        return
      }

      if (type === 'message_update') {
        const event = asRecord(record.assistantMessageEvent)
        const eventType = event ? readString(event.type) : undefined
        if (!event || !eventType)
          return
        if ((eventType === 'text_delta' || eventType === 'thinking_delta') && state.ttftMs === null) {
          state.ttftMs = tMs
          state.transcript.push({ tMs, kind: 'first_token', step: state.modelSteps || 1 })
        }
        else if (eventType === 'toolcall_end') {
          const toolCall = asRecord(event.toolCall)
          state.toolCalls += 1
          state.transcript.push({
            tMs,
            kind: 'tool_call',
            step: state.modelSteps || 1,
            tool: sanitizeToolName(readString(toolCall?.name)),
          })
        }
        return
      }

      if (type === 'message_end') {
        const msg = asRecord(record.message)
        const role = msg ? readString(msg.role) : undefined
        if (!msg || !role)
          return
        if (role === 'toolResult') {
          const isError = msg.isError === true
          if (isError)
            state.toolErrors += 1
          const content = Array.isArray(msg.content) ? msg.content : []
          let bytes = 0
          for (const piece of content) {
            const p = asRecord(piece)
            const text = p ? readString(p.text) : undefined
            if (text)
              bytes += Buffer.byteLength(text)
          }
          state.transcript.push({
            tMs,
            kind: 'tool_result',
            step: state.modelSteps || 1,
            tool: sanitizeToolName(readString(msg.toolName)),
            isError,
            bytes,
          })
          state.lastStepEndMs = tMs
          return
        }
        if (role === 'assistant') {
          const model = readString(msg.model)
          const prov = readString(msg.provider)
          if (model)
            state.model = model
          if (prov)
            state.provider = prov
          const usage = asRecord(msg.usage)
          if (usage) {
            const uncached = readCount(usage.input)
            const cacheRead = readCount(usage.cacheRead)
            const cacheWrite = readCount(usage.cacheWrite)
            const prompt = uncached + cacheRead + cacheWrite
            const completion = readCount(usage.output)
            state.promptTokens += prompt
            state.completionTokens += completion
            state.cacheReadTokens += cacheRead
            if (prompt > 0)
              state.contextPeakBytes = Math.max(state.contextPeakBytes ?? 0, prompt * 4)
            const costObj = asRecord(usage.cost)
            const totalCost = readOptionalNumber(costObj?.total)
            if (totalCost !== null) {
              sawAnyCost = true
              costSum += totalCost
            }
            else if (prompt > 0 || completion > 0) {
              costComplete = false
            }
            state.transcript.push({
              tMs,
              kind: 'model_response',
              step: state.modelSteps || 1,
              promptTokens: prompt,
              completionTokens: completion,
              cacheReadTokens: cacheRead,
            })
          }
          const stopReason = readString(msg.stopReason)
          if (stopReason === 'error' || stopReason === 'aborted') {
            state.failed = true
            state.errorCode = `PI_${stopReason.toUpperCase()}`
          }
          else if (stopReason !== 'toolUse') {
            state.lastStepEndMs = tMs
          }
        }
        return
      }

      if (type === 'auto_retry_end' && record.success !== true) {
        state.failed = true
        state.errorCode = 'PI_RETRY_EXHAUSTED'
      }
    },
    finalize(wallClockMs, exitCode, aborted) {
      if (sawAnyCost && costComplete)
        state.costUsd = costSum
      return finalizeState(state, wallClockMs, exitCode, aborted)
    },
  }
}

export function createCliStreamAccumulator(kind: ExternalCliKind): CliStreamAccumulator {
  switch (kind) {
    case 'claude':
      return createClaudeStreamAccumulator()
    case 'codex':
      return createCodexStreamAccumulator()
    case 'pi':
      return createPiStreamAccumulator('pi')
    case 'omp':
      return createPiStreamAccumulator('omp')
  }
}

// ---------------------------------------------------------------------------------------------
// Arg builders & executable resolution
// ---------------------------------------------------------------------------------------------

export function buildExternalCliArgs(
  kind: ExternalCliKind,
  params: { prompt: string, repoDir: string, model?: string },
): string[] {
  switch (kind) {
    case 'claude':
      return [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--no-session-persistence',
        '--dangerously-skip-permissions',
        ...(params.model ? ['--model', params.model] : []),
        '--',
        params.prompt,
      ]
    case 'codex':
      return [
        'exec',
        '--json',
        '--ephemeral',
        '--dangerously-bypass-approvals-and-sandbox',
        '--skip-git-repo-check',
        '-C',
        params.repoDir,
        '--color',
        'never',
        '-c',
        'mcp_servers={}',
        ...(params.model ? ['-m', params.model] : []),
        '--',
        params.prompt,
      ]
    case 'pi':
      return [
        '--print',
        '--mode',
        'json',
        '--no-session',
        '--no-extensions',
        '--no-skills',
        '--no-context-files',
        ...(params.model ? ['--model', params.model] : []),
        '--',
        params.prompt,
      ]
    case 'omp':
      return [
        '--print',
        '--mode',
        'json',
        '--no-session',
        '--no-extensions',
        '--no-skills',
        '--no-rules',
        ...(params.model ? ['--model', params.model] : []),
        '--',
        params.prompt,
      ]
  }
}

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await access(filePath, 0o1)
    return true
  }
  catch {
    return false
  }
}

export async function resolveCliBinary(kind: ExternalCliKind, explicitPath?: string): Promise<string | null> {
  const cfg = EXTERNAL_CLI_CONFIGS[kind]
  const override = explicitPath || process.env[cfg.envOverride]?.trim()
  if (override) {
    if (isAbsolute(override))
      return (await isExecutable(override)) ? override : null
  }
  const names = [override || cfg.defaultBin, ...(cfg.fallbackBins ?? [])]
  const pathDirs = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  for (const name of names) {
    for (const dir of pathDirs) {
      const candidate = join(dir, name)
      if (await isExecutable(candidate))
        return candidate
    }
  }
  return null
}

// ---------------------------------------------------------------------------------------------
// Adapter
// ---------------------------------------------------------------------------------------------

export interface ExternalCliAdapterOptions {
  model?: string
  executable?: string
  /** Optional argv builder override (primarily for tests using a local node stub). */
  buildArgs?: (params: { prompt: string, repoDir: string, model?: string }) => string[]
  env?: Readonly<Record<string, string>>
}

export class ExternalCliAdapter implements HarnessAdapter {
  readonly id: string
  readonly label: string
  readonly kind = 'external-cli' as const
  private readonly cliKind: ExternalCliKind
  private readonly options: ExternalCliAdapterOptions

  constructor(cliKind: ExternalCliKind, options: ExternalCliAdapterOptions = {}) {
    this.cliKind = cliKind
    this.options = options
    this.id = cliKind
    this.label = EXTERNAL_CLI_CONFIGS[cliKind].label
  }

  async available(): Promise<HarnessAvailability> {
    const bin = await resolveCliBinary(this.cliKind, this.options.executable)
    return bin ? { ok: true } : { ok: false, reason: `${this.cliKind.toUpperCase()}_CLI_NOT_FOUND` }
  }

  async runTrial(input: HarnessTrialInput): Promise<HarnessRunResult> {
    const bin = await resolveCliBinary(this.cliKind, this.options.executable)
    if (!bin) {
      return {
        status: 'unavailable',
        errorCode: `${this.cliKind.toUpperCase()}_CLI_NOT_FOUND`,
        wallClockMs: 0,
        ttftMs: null,
        stepGapsMs: [],
        modelSteps: 0,
        toolCalls: 0,
        toolErrors: 0,
        promptTokens: 0,
        completionTokens: 0,
        cacheReadTokens: 0,
        costUsd: null,
        contextPeakBytes: null,
        transcript: [],
      }
    }

    const model = this.options.model ?? input.model
    const args = (this.options.buildArgs ?? (p => buildExternalCliArgs(this.cliKind, p)))({
      prompt: input.task.prompt,
      repoDir: input.sandbox.repoDir,
      model,
    })

    const started = performance.now()
    const accumulator = createCliStreamAccumulator(this.cliKind)
    const useGroup = process.platform !== 'win32'
    const child = spawn(bin, args, {
      cwd: input.sandbox.repoDir,
      env: { ...process.env, ...this.options.env },
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: useGroup,
      shell: false,
    })

    const hasExited = (): boolean => child.exitCode !== null || child.signalCode !== null
    const killGroup = (sig: NodeJS.Signals): void => {
      try {
        if (useGroup && child.pid)
          process.kill(-child.pid, sig)
        else child.kill(sig)
      }
      catch {
        // Already exited.
      }
    }
    const waitExit = (ms: number): Promise<boolean> => {
      if (hasExited())
        return Promise.resolve(true)
      return new Promise((resolveWait) => {
        let timer: ReturnType<typeof setTimeout>
        const done = (): void => {
          clearTimeout(timer)
          child.removeListener('exit', done)
          resolveWait(true)
        }
        timer = setTimeout(() => {
          child.removeListener('exit', done)
          resolveWait(hasExited())
        }, ms)
        child.once('exit', done)
      })
    }
    const terminate = async (): Promise<void> => {
      if (hasExited())
        return
      killGroup('SIGTERM')
      if (await waitExit(CHILD_TERM_GRACE_MS))
        return
      killGroup('SIGKILL')
      await waitExit(CHILD_KILL_WAIT_MS)
    }

    // Drain stderr so the child never blocks on a full pipe; never store raw stderr in reports.
    child.stderr.resume()
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    const exitPromise = new Promise<number | null>((resolveExit) => {
      child.on('error', () => resolveExit(null))
      child.once('close', code => resolveExit(code))
    })

    const onAbort = (): void => {
      void terminate()
      lines.close()
      child.stdout.destroy()
    }
    input.signal.addEventListener('abort', onAbort, { once: true })
    if (input.signal.aborted)
      onAbort()

    try {
      for await (const line of lines) {
        if (input.signal.aborted)
          break
        accumulator.ingest(line, performance.now() - started)
      }
      const exitCode = input.signal.aborted ? null : await exitPromise
      return accumulator.finalize(performance.now() - started, exitCode, input.signal.aborted)
    }
    finally {
      input.signal.removeEventListener('abort', onAbort)
      await terminate()
      lines.close()
      child.stdout.destroy()
      child.stderr.destroy()
    }
  }
}

export function createExternalCliAdapter(
  cliKind: ExternalCliKind,
  options: ExternalCliAdapterOptions = {},
): ExternalCliAdapter {
  return new ExternalCliAdapter(cliKind, options)
}
