import type { ChildProcess } from 'node:child_process'
import type {
  ScriptOutputChunk,
  ScriptOutputStream,
  ScriptRunnerCancelResponse,
  ScriptRunnerStartRequest,
  ScriptRunnerStartResponse,
  ScriptRunSnapshot,
  ScriptRunStatus
} from '../../../shared/events/script-runner'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { StringDecoder } from 'node:string_decoder'

export const SCRIPT_RUNNER_MAX_CONCURRENT = 4
export const SCRIPT_RUNNER_MAX_OUTPUT_BYTES = 512 * 1024
export const SCRIPT_RUNNER_MAX_CHUNKS = 2_000
export const SCRIPT_RUNNER_MAX_HISTORY = 20
export const SCRIPT_RUNNER_DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
export const SCRIPT_RUNNER_MAX_TIMEOUT_MS = 30 * 60 * 1000
export const SCRIPT_RUNNER_KILL_GRACE_MS = 3_000

const MAX_ARGS_COUNT = 128
const MAX_ARG_LENGTH = 8_192
const SAFE_ENV_KEYS = [
  'APPDATA',
  'COLORTERM',
  'FORCE_COLOR',
  'HOME',
  'LANG',
  'LC_ALL',
  'LOCALAPPDATA',
  'NODE_ENV',
  'PATH',
  'SystemRoot',
  'TEMP',
  'TERM',
  'TMP',
  'TMPDIR',
  'USERPROFILE',
  'WINDIR'
] as const

const PERCENT_PROGRESS_RE = /\b(100|[1-9]?\d)%/
const FRACTION_PROGRESS_RE = /\[(\d{1,4})\/(\d{1,4})\]/

export type ScriptProcessSpawner = (
  executable: string,
  args: readonly string[],
  options: {
    cwd: string
    env: Record<string, string>
    shell: false
    stdio: ['ignore', 'pipe', 'pipe']
    windowsHide: true
  }
) => ChildProcess

export interface ScriptStreamControllerOptions {
  spawnProcess?: ScriptProcessSpawner
  maxConcurrentRuns?: number
  maxOutputBytes?: number
  maxChunks?: number
  killGraceMs?: number
  defaultTimeoutMs?: number
  now?: () => number
  onChunk?: (chunk: ScriptOutputChunk) => void
  onStateChange?: (snapshot: ScriptRunSnapshot) => void
}

interface InternalRunRecord {
  readonly runId: string
  readonly title: string
  readonly workspaceName?: string
  status: ScriptRunStatus
  readonly startedAt: number
  endedAt: number | null
  exitCode: number | null
  signal: string | null
  progressPercent: number | null
  truncated: boolean
  totalBytes: number
  bufferedBytes: number
  nextSeq: number
  chunks: ScriptOutputChunk[]
  child: ChildProcess | null
  timeoutTimer: ReturnType<typeof setTimeout> | null
  killTimer: ReturnType<typeof setTimeout> | null
  cancelRequested: boolean
  timedOut: boolean
}

function buildSafeEnv(baseEnv: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of SAFE_ENV_KEYS) {
    const value = baseEnv[key]
    if (typeof value === 'string' && value.length <= 8_192 && !/[\0\r\n]/.test(value)) {
      out[key] = value
    }
  }
  if (!out.FORCE_COLOR) {
    out.FORCE_COLOR = '1'
  }
  if (!out.TERM) {
    out.TERM = 'xterm-256color'
  }
  return out
}

export function extractProgressHint(text: string): number | null {
  const pct = PERCENT_PROGRESS_RE.exec(text)
  if (pct?.[1]) {
    const parsed = Number.parseInt(pct[1], 10)
    if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 100) {
      return parsed
    }
  }
  const frac = FRACTION_PROGRESS_RE.exec(text)
  if (frac?.[1] && frac[2]) {
    const current = Number.parseInt(frac[1], 10)
    const total = Number.parseInt(frac[2], 10)
    if (Number.isFinite(current) && Number.isFinite(total) && total > 0 && current <= total) {
      return Math.min(100, Math.max(0, Math.round((current / total) * 100)))
    }
  }
  return null
}

function defaultSpawnProcess(
  executable: string,
  args: readonly string[],
  options: {
    cwd: string
    env: Record<string, string>
    shell: false
    stdio: ['ignore', 'pipe', 'pipe']
    windowsHide: true
  }
): ChildProcess {
  return spawn(executable, [...args], options)
}

/**
 * Bounded main-process streaming script execution controller.
 *
 * Security & lifecycle invariants:
 * - Always spawns with `shell: false` (argv array only, zero shell interpolation).
 * - Enforces concurrency cap, bounded output ring buffer, and stateful UTF-8 decoding.
 * - Cancels runs with bounded `SIGTERM` -> `SIGKILL` escalation and clears every timer on exit.
 */
function sliceUtf8Tail(text: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  const buf = Buffer.from(text, 'utf8')
  if (buf.length <= maxBytes) return text
  let start = buf.length - maxBytes
  // Advance past UTF-8 continuation bytes (10xxxxxx) so we never cut inside a multi-byte code point.
  while (start < buf.length && (buf[start]! & 0xc0) === 0x80) {
    start += 1
  }
  return buf.subarray(start).toString('utf8')
}

export class ScriptStreamController {
  private readonly spawnProcess: ScriptProcessSpawner
  private readonly maxConcurrentRuns: number
  private readonly maxOutputBytes: number
  private readonly maxChunks: number
  private readonly killGraceMs: number
  private readonly defaultTimeoutMs: number
  private readonly now: () => number
  private readonly onChunk?: (chunk: ScriptOutputChunk) => void
  private readonly onStateChange?: (snapshot: ScriptRunSnapshot) => void

  private readonly runs = new Map<string, InternalRunRecord>()
  private readonly activeRunIds = new Set<string>()
  private latestRunId: string | null = null

  constructor(options: ScriptStreamControllerOptions = {}) {
    this.spawnProcess = options.spawnProcess ?? defaultSpawnProcess
    this.maxConcurrentRuns = options.maxConcurrentRuns ?? SCRIPT_RUNNER_MAX_CONCURRENT
    this.maxOutputBytes = options.maxOutputBytes ?? SCRIPT_RUNNER_MAX_OUTPUT_BYTES
    this.maxChunks = options.maxChunks ?? SCRIPT_RUNNER_MAX_CHUNKS
    this.killGraceMs = options.killGraceMs ?? SCRIPT_RUNNER_KILL_GRACE_MS
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? SCRIPT_RUNNER_DEFAULT_TIMEOUT_MS
    this.now = options.now ?? (() => Date.now())
    this.onChunk = options.onChunk
    this.onStateChange = options.onStateChange
  }

  private toSnapshot(record: InternalRunRecord): ScriptRunSnapshot {
    const end = record.endedAt ?? this.now()
    return {
      runId: record.runId,
      title: record.title,
      ...(record.workspaceName ? { workspaceName: record.workspaceName } : {}),
      status: record.status,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      elapsedMs: Math.max(0, end - record.startedAt),
      exitCode: record.exitCode,
      signal: record.signal,
      progressPercent: record.progressPercent,
      truncated: record.truncated,
      totalBytes: record.totalBytes,
      chunks: [...record.chunks]
    }
  }

  getRun(runId?: string): ScriptRunSnapshot | null {
    const targetId = runId ?? this.latestRunId
    if (!targetId) return null
    const record = this.runs.get(targetId)
    return record ? this.toSnapshot(record) : null
  }

  listRuns(): ScriptRunSnapshot[] {
    return [...this.runs.values()]
      .sort((left, right) => right.startedAt - left.startedAt)
      .map((record) => this.toSnapshot(record))
  }

  getActiveRunCount(): number {
    return this.activeRunIds.size
  }

  private trimHistory(): void {
    if (this.runs.size <= SCRIPT_RUNNER_MAX_HISTORY) return
    const finished = [...this.runs.values()]
      .filter((record) => !this.activeRunIds.has(record.runId))
      .sort((left, right) => left.startedAt - right.startedAt)
    while (this.runs.size > SCRIPT_RUNNER_MAX_HISTORY && finished.length > 0) {
      const oldest = finished.shift()
      if (oldest) {
        this.runs.delete(oldest.runId)
      }
    }
  }

  private clearTimers(record: InternalRunRecord): void {
    if (record.timeoutTimer !== null) {
      clearTimeout(record.timeoutTimer)
      record.timeoutTimer = null
    }
    if (record.killTimer !== null) {
      clearTimeout(record.killTimer)
      record.killTimer = null
    }
  }

  private appendChunk(record: InternalRunRecord, stream: ScriptOutputStream, text: string): void {
    if (!text) return
    const rawBytes = Buffer.byteLength(text, 'utf8')
    record.totalBytes += rawBytes

    const progress = extractProgressHint(text)
    if (progress !== null) {
      record.progressPercent = progress
    }

    let boundedText = text
    let bytes = rawBytes
    if (rawBytes > this.maxOutputBytes) {
      boundedText = sliceUtf8Tail(text, this.maxOutputBytes)
      bytes = Buffer.byteLength(boundedText, 'utf8')
      record.truncated = true
    }
    if (!boundedText) return

    record.bufferedBytes += bytes

    const chunk: ScriptOutputChunk = {
      runId: record.runId,
      seq: record.nextSeq,
      stream,
      text: boundedText,
      timestamp: this.now()
    }
    record.nextSeq += 1
    record.chunks.push(chunk)

    while (
      record.chunks.length > this.maxChunks ||
      (record.bufferedBytes > this.maxOutputBytes && record.chunks.length > 1)
    ) {
      const evicted = record.chunks.shift()
      if (!evicted) break
      record.bufferedBytes = Math.max(
        0,
        record.bufferedBytes - Buffer.byteLength(evicted.text, 'utf8')
      )
      record.truncated = true
    }

    this.onChunk?.(chunk)
  }

  private terminateProcess(record: InternalRunRecord): void {
    const child = record.child
    if (!child || record.endedAt !== null) return

    try {
      child.kill('SIGTERM')
    } catch {
      // Process may have already exited.
    }

    if (record.killTimer === null) {
      record.killTimer = setTimeout(() => {
        record.killTimer = null
        if (record.endedAt !== null || !record.child) return
        try {
          record.child.kill('SIGKILL')
        } catch {
          // Ignore escalation errors on already-exited processes.
        }
      }, this.killGraceMs)
      record.killTimer.unref?.()
    }
  }

  private finalizeRun(
    record: InternalRunRecord,
    status: ScriptRunStatus,
    exitCode: number | null,
    signal: string | null
  ): void {
    if (record.endedAt !== null) return
    this.clearTimers(record)
    record.endedAt = this.now()
    record.status = status
    record.exitCode = exitCode
    record.signal = signal
    record.child = null
    if (status === 'succeeded') {
      record.progressPercent = 100
    }
    this.activeRunIds.delete(record.runId)
    this.onStateChange?.(this.toSnapshot(record))
    this.trimHistory()
  }

  async start(request: ScriptRunnerStartRequest): Promise<ScriptRunnerStartResponse> {
    const title =
      typeof request.title === 'string' ? request.title.replace(/[\0\r\n]/g, ' ').trim() : ''
    const executable = typeof request.executable === 'string' ? request.executable.trim() : ''
    if (!title || !executable || /[\0\r\n]/.test(executable)) {
      return { ok: false, reason: 'invalid-request' }
    }
    if (
      !Array.isArray(request.args) ||
      request.args.length > MAX_ARGS_COUNT ||
      request.args.some(
        (arg) => typeof arg !== 'string' || arg.length > MAX_ARG_LENGTH || arg.includes('\0')
      )
    ) {
      return { ok: false, reason: 'invalid-request' }
    }

    const rawCwd = typeof request.cwd === 'string' ? request.cwd.trim() : ''
    if (!rawCwd || /[\0\r\n]/.test(rawCwd)) {
      return { ok: false, reason: 'invalid-cwd' }
    }

    let canonicalCwd: string
    try {
      const resolved = path.resolve(rawCwd)
      const stat = await fs.lstat(resolved)
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        return { ok: false, reason: 'invalid-cwd' }
      }
      canonicalCwd = await fs.realpath(resolved)
    } catch {
      return { ok: false, reason: 'invalid-cwd' }
    }

    if (this.activeRunIds.size >= this.maxConcurrentRuns) {
      return { ok: false, reason: 'concurrency-limit' }
    }

    const runId = `wsr_${randomBytes(12).toString('base64url')}`
    const workspaceName =
      typeof request.workspaceName === 'string' && request.workspaceName.trim()
        ? request.workspaceName
            .replace(/[\0\r\n]/g, ' ')
            .trim()
            .slice(0, 96)
        : undefined
    const timeoutMs =
      typeof request.timeoutMs === 'number' &&
      Number.isFinite(request.timeoutMs) &&
      request.timeoutMs > 0
        ? Math.min(SCRIPT_RUNNER_MAX_TIMEOUT_MS, Math.round(request.timeoutMs))
        : this.defaultTimeoutMs

    const record: InternalRunRecord = {
      runId,
      title: title.slice(0, 120),
      workspaceName,
      status: 'running',
      startedAt: this.now(),
      endedAt: null,
      exitCode: null,
      signal: null,
      progressPercent: null,
      truncated: false,
      totalBytes: 0,
      bufferedBytes: 0,
      nextSeq: 1,
      chunks: [],
      child: null,
      timeoutTimer: null,
      killTimer: null,
      cancelRequested: false,
      timedOut: false
    }

    let child: ChildProcess
    try {
      child = this.spawnProcess(executable, [...request.args], {
        cwd: canonicalCwd,
        env: buildSafeEnv(process.env),
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true
      })
    } catch {
      return { ok: false, reason: 'spawn-failed' }
    }

    record.child = child
    this.runs.set(runId, record)
    this.activeRunIds.add(runId)
    this.latestRunId = runId

    const stdoutDecoder = new StringDecoder('utf8')
    const stderrDecoder = new StringDecoder('utf8')

    child.stdout?.on('data', (data: Buffer | string) => {
      const text = typeof data === 'string' ? data : stdoutDecoder.write(data)
      this.appendChunk(record, 'stdout', text)
    })
    child.stderr?.on('data', (data: Buffer | string) => {
      const text = typeof data === 'string' ? data : stderrDecoder.write(data)
      this.appendChunk(record, 'stderr', text)
    })

    child.once('error', () => {
      this.appendChunk(record, 'stderr', stdoutDecoder.end())
      this.appendChunk(record, 'stderr', stderrDecoder.end())
      this.finalizeRun(record, 'failed', null, null)
    })

    child.once('close', (code: number | null, signal: NodeJS.Signals | null) => {
      this.appendChunk(record, 'stdout', stdoutDecoder.end())
      this.appendChunk(record, 'stderr', stderrDecoder.end())

      let status: ScriptRunStatus
      if (record.timedOut) {
        status = 'timed_out'
      } else if (record.cancelRequested) {
        status = 'cancelled'
      } else if (code === 0) {
        status = 'succeeded'
      } else {
        status = 'failed'
      }
      this.finalizeRun(record, status, code, signal)
    })

    record.timeoutTimer = setTimeout(() => {
      record.timeoutTimer = null
      if (record.endedAt !== null) return
      record.timedOut = true
      this.terminateProcess(record)
    }, timeoutMs)
    record.timeoutTimer.unref?.()

    const initialSnapshot = this.toSnapshot(record)
    this.onStateChange?.(initialSnapshot)
    return { ok: true, run: initialSnapshot }
  }

  cancel(runId: string): ScriptRunnerCancelResponse {
    const record = this.runs.get(runId)
    if (!record) {
      return { ok: false, reason: 'not-found' }
    }
    if (record.endedAt !== null) {
      return { ok: false, status: record.status, reason: 'already-finished' }
    }
    record.cancelRequested = true
    this.terminateProcess(record)
    return { ok: true, status: record.status }
  }

  disposeAll(): void {
    for (const runId of [...this.activeRunIds]) {
      const record = this.runs.get(runId)
      if (!record) continue
      record.cancelRequested = true
      this.terminateProcess(record)
    }
  }
}
