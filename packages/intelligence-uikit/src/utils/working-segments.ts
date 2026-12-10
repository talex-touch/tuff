import type { AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'
import type { TxAiSegment, TxAiWorkingLabels } from '../types'

/**
 * Character threshold below which a single plain-prose paragraph trailing after
 * work steps during active streaming is held inside the Working panel as a
 * provisional preamble (preventing flicker when models emit a 1-sentence plan
 * right before invoking the next tool).
 */
export const WORKING_PREAMBLE_BUFFER_CHARS = 120

const BLOCK_STRUCTURE_RE = /^#{1,6}\s|^\s*[-*+]\s|^\s*\d+\.\s|```|^\|/m

/**
 * Whether a trailing text string during streaming still looks like a brief
 * inter-tool preamble ("I'll check the directory structure next...") rather
 * than the beginning of the final structured answer.
 */
export function isProvisionalPreamble(text: string): boolean {
  const trimmed = text.trim()
  if (!trimmed) return true
  if (trimmed.length >= WORKING_PREAMBLE_BUFFER_CHARS) return false
  if (/\n\s*\n/.test(trimmed)) return false
  if (BLOCK_STRUCTURE_RE.test(trimmed)) return false
  return true
}

export interface PartitionedAssistantSegments {
  /** Intermediate thinking, tool calls, steers, and preamble prose collapsed under Working. */
  workSegments: TxAiSegment[]
  /** Final answer prose and interactive tool faces (chart / form / widget) shown directly. */
  externalSegments: TxAiSegment[]
  /** True while any step inside `workSegments` is still running, pending, or actively thinking. */
  hasActiveWork: boolean
}

export interface PartitionSegmentsOptions {
  segments: readonly TxAiSegment[]
  streaming: boolean
  isExternalTool?: (part: AiToolCallPart) => boolean
}

/**
 * Splits an assistant turn's ordered segments into the collapsible Working
 * process region and the directly-rendered external surface (final summary +
 * interactive chart/form/widget faces).
 *
 * Rules:
 * 1. Turns with zero process steps (no reasoning, no non-face tools, no steer)
 *    bypass the Working container completely.
 * 2. Interactive faces (charts, forms, sandbox widgets, host-slotted tools)
 *    always penetrate outside Working so user interactions are never buried.
 * 3. Everything up to and including the last process step (except external
 *    faces) belongs to `workSegments`, folding repeated inter-tool preambles
 *    out of the main answer flow.
 * 4. Trailing text after the last process step streams directly outside Working
 *    once it exceeds the short preamble buffer (or has block structure) — and
 *    always renders outside once `streaming` ends, regardless of length.
 */
export function partitionAssistantSegments(
  options: PartitionSegmentsOptions,
): PartitionedAssistantSegments {
  const { segments, streaming, isExternalTool = () => false } = options
  if (segments.length === 0) {
    return { workSegments: [], externalSegments: [], hasActiveWork: false }
  }

  const isWorkItem = (segment: TxAiSegment): boolean => {
    if (segment.kind === 'reasoning' || segment.kind === 'steer') return true
    if (segment.kind === 'tool') return !isExternalTool(segment.part)
    return false
  }

  let lastWorkIndex = -1
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    if (isWorkItem(segments[i]!)) {
      lastWorkIndex = i
      break
    }
  }

  if (lastWorkIndex < 0) {
    return { workSegments: [], externalSegments: [...segments], hasActiveWork: false }
  }

  const workSegments: TxAiSegment[] = []
  const externalSegments: TxAiSegment[] = []

  for (let i = 0; i <= lastWorkIndex; i += 1) {
    const segment = segments[i]!
    if (segment.kind === 'tool' && isExternalTool(segment.part)) {
      externalSegments.push(segment)
    } else {
      workSegments.push(segment)
    }
  }

  const trailing = segments.slice(lastWorkIndex + 1)
  if (trailing.length > 0) {
    const trailingAllText = trailing.every((segment) => segment.kind === 'text')
    const combinedTrailingText = trailingAllText
      ? trailing.map((segment) => (segment.kind === 'text' ? segment.text : '')).join('\n')
      : ''

    if (streaming && trailingAllText && isProvisionalPreamble(combinedTrailingText)) {
      workSegments.push(...trailing)
    } else {
      externalSegments.push(...trailing)
    }
  }

  const hasActiveWork = workSegments.some((segment) => {
    if (segment.kind === 'reasoning') return segment.step.status === 'active'
    if (segment.kind === 'tool') {
      return segment.part.status === 'running' || segment.part.status === 'pending'
    }
    return false
  })

  return { workSegments, externalSegments, hasActiveWork }
}

const MAX_HEADLINE_LEN = 96

function compactLine(value: string): string {
  const firstLine = value.split('\n').find((line) => line.trim().length > 0) ?? value
  const cleaned = firstLine.replace(/\s+/g, ' ').trim()
  return cleaned.length > MAX_HEADLINE_LEN ? `${cleaned.slice(0, MAX_HEADLINE_LEN - 1)}…` : cleaned
}

/**
 * Extracts a concise single-line argument preview for compact Working rows
 * (e.g. the `command` of a `bash` call, or `path` / `query` / `url` of other tools).
 */
export function formatToolCallHeadline(part: AiToolCallPart): string {
  if (part.summary?.trim()) return compactLine(part.summary)
  const raw = part.input?.trim()
  if (!raw) return ''
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        for (const key of ['command', 'cmd', 'path', 'filePath', 'file', 'query', 'pattern', 'url', 'skillId']) {
          const candidate = parsed[key]
          if (typeof candidate === 'string' && candidate.trim()) {
            return compactLine(candidate)
          }
        }
      }
    } catch {
      // Partial or non-JSON input falls through to plain first-line preview.
    }
    return ''
  }
  const firstLine = raw.split('\n')[0] ?? ''
  return /^\s*[{[]/.test(firstLine) ? '' : compactLine(firstLine)
}

/**
 * Turns structured shell execution JSON (`{ command, cwd, stdout, stderr, exitCode }`)
 * into clean terminal output while passing arbitrary tool output through unchanged.
 */
export function formatToolCallOutput(_name: string, output: string | undefined): string {
  if (!output) return ''
  const trimmed = output.trimStart()
  if (!trimmed.startsWith('{')) return output
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      ('stdout' in parsed || 'stderr' in parsed)
    ) {
      const stdout = typeof parsed.stdout === 'string' ? parsed.stdout.replace(/\n+$/, '') : ''
      const stderr = typeof parsed.stderr === 'string' ? parsed.stderr.replace(/\n+$/, '') : ''
      const exitCode = typeof parsed.exitCode === 'number' ? parsed.exitCode : undefined
      const chunks: string[] = []
      if (stdout) chunks.push(stdout)
      if (stderr) chunks.push(stdout ? `[stderr]\n${stderr}` : stderr)
      if (exitCode !== undefined && exitCode !== 0) {
        chunks.push(`[exit ${exitCode}]`)
      }
      return chunks.join('\n')
    }
  } catch {
    // Non-JSON or truncated JSON stays verbatim.
  }
  return output
}

/** Extracts the last `maxLines` non-empty lines for live running-tool tail preview. */
export function formatLiveLogTail(logs: string | undefined, maxLines = 2): string {
  if (!logs) return ''
  const lines = logs
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0)
  if (lines.length === 0) return ''
  return lines.slice(-maxLines).join('\n')
}

/** Formats total elapsed duration for the Working header (`0.4s`, `36s`, `1m 25s`). */
export function formatWorkingDuration(ms: number): string {
  const safeMs = Number.isFinite(ms) && ms > 0 ? ms : 0
  const seconds = safeMs / 1000
  if (seconds < 10) return `${Math.max(0.1, seconds).toFixed(1)}s`
  const whole = Math.round(seconds)
  if (whole < 60) return `${whole}s`
  const mins = Math.floor(whole / 60)
  const rem = whole % 60
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`
}

const COMMAND_TOOL_RE = /^(?:bash|sh|shell|terminal|system\.exec|commandexecution|exec)$/i
const FILE_TOOL_RE = /(?:^file\.|read|write|edit|grep|search|find|glob|list|ls|workspace)/i

/**
 * Builds the concise one-line collapsed action summary shown under the
 * collapsed Working header (e.g. "Ran 4 commands · 2 file lookups").
 */
export function summarizeWorkingSegments(
  workSegments: readonly TxAiSegment[],
  labels: TxAiWorkingLabels = {},
): string {
  let commands = 0
  let files = 0
  let otherTools = 0
  let thoughts = 0

  for (const segment of workSegments) {
    if (segment.kind === 'reasoning') {
      thoughts += 1
      continue
    }
    if (segment.kind !== 'tool') continue
    const name = segment.part.name
    if (COMMAND_TOOL_RE.test(name)) commands += 1
    else if (FILE_TOOL_RE.test(name)) files += 1
    else otherTools += 1
  }

  const pieces: string[] = []
  if (commands > 0) {
    pieces.push(
      labels.summaryCommands
        ? labels.summaryCommands(commands)
        : commands === 1
          ? 'Ran 1 command'
          : `Ran ${commands} commands`,
    )
  }
  if (files > 0) {
    pieces.push(
      labels.summaryFiles
        ? labels.summaryFiles(files)
        : files === 1
          ? 'Explored 1 file'
          : `Explored ${files} files`,
    )
  }
  if (otherTools > 0) {
    pieces.push(
      labels.summaryTools
        ? labels.summaryTools(otherTools)
        : otherTools === 1
          ? 'Used 1 tool'
          : `Used ${otherTools} tools`,
    )
  }
  if (thoughts > 0 && pieces.length === 0) {
    pieces.push(
      labels.summaryThoughts
        ? labels.summaryThoughts(thoughts)
        : thoughts === 1
          ? 'Thought through 1 step'
          : `Thought through ${thoughts} steps`,
    )
  }

  return pieces.join(' · ')
}
