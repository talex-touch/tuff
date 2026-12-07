import { defineEvent } from '@talex-touch/utils/transport/event/builder'

export type ScriptRunStatus =
  | 'queued'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'timed_out'

export type ScriptOutputStream = 'stdout' | 'stderr'

export type ScriptOutputMode = 'window' | 'silent'

export interface ScriptOutputChunk {
  readonly runId: string
  readonly seq: number
  readonly stream: ScriptOutputStream
  readonly text: string
  readonly timestamp: number
}

export interface ScriptRunSnapshot {
  readonly runId: string
  readonly title: string
  readonly workspaceName?: string
  readonly status: ScriptRunStatus
  readonly startedAt: number
  readonly endedAt: number | null
  readonly elapsedMs: number
  readonly exitCode: number | null
  readonly signal: string | null
  readonly progressPercent: number | null
  readonly truncated: boolean
  readonly totalBytes: number
  readonly chunks: readonly ScriptOutputChunk[]
}

export interface ScriptRunnerStartRequest {
  title: string
  workspaceName?: string
  executable: string
  args: string[]
  cwd: string
  outputMode?: ScriptOutputMode
  timeoutMs?: number
}

export interface ScriptRunnerStartResponse {
  readonly ok: boolean
  readonly run?: ScriptRunSnapshot
  readonly reason?:
    | 'invalid-request'
    | 'invalid-cwd'
    | 'concurrency-limit'
    | 'spawn-failed'
    | 'permission-denied'
}

export interface ScriptRunnerCancelResponse {
  readonly ok: boolean
  readonly status?: ScriptRunStatus
  readonly reason?: 'not-found' | 'already-finished'
}

export const scriptRunnerStartEvent = defineEvent('script-runner')
  .module('run')
  .event('start')
  .define<ScriptRunnerStartRequest, ScriptRunnerStartResponse>()

export const scriptRunnerCancelEvent = defineEvent('script-runner')
  .module('run')
  .event('cancel')
  .define<{ runId: string }, ScriptRunnerCancelResponse>()

export const scriptRunnerGetRunEvent = defineEvent('script-runner')
  .module('run')
  .event('get')
  .define<{ runId?: string } | undefined, ScriptRunSnapshot | null>()

export const scriptRunnerListRunsEvent = defineEvent('script-runner')
  .module('run')
  .event('list')
  .define<void, ScriptRunSnapshot[]>()

export const scriptRunnerOpenWindowEvent = defineEvent('script-runner')
  .module('window')
  .event('open')
  .define<{ runId?: string } | undefined, void>()

export const scriptRunnerCloseWindowEvent = defineEvent('script-runner')
  .module('window')
  .event('close')
  .define<void, void>()

export const scriptRunnerChunkEvent = defineEvent('script-runner')
  .module('run')
  .event('chunk')
  .define<ScriptOutputChunk, void>()

export const scriptRunnerStateEvent = defineEvent('script-runner')
  .module('run')
  .event('state')
  .define<ScriptRunSnapshot, void>()
