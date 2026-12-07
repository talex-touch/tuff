import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'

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

export const scriptRunnerStartEvent = defineRawEvent<
  ScriptRunnerStartRequest,
  ScriptRunnerStartResponse
>('script-runner:start')

export const scriptRunnerCancelEvent = defineRawEvent<
  { runId: string },
  ScriptRunnerCancelResponse
>('script-runner:cancel')

export const scriptRunnerGetRunEvent = defineRawEvent<
  { runId?: string } | undefined,
  ScriptRunSnapshot | null
>('script-runner:get-run')

export const scriptRunnerListRunsEvent = defineRawEvent<void, ScriptRunSnapshot[]>(
  'script-runner:list-runs'
)

export const scriptRunnerOpenWindowEvent = defineRawEvent<{ runId?: string } | undefined, void>(
  'script-runner:window:open'
)

export const scriptRunnerCloseWindowEvent = defineRawEvent<void, void>('script-runner:window:close')

export const scriptRunnerChunkEvent = defineRawEvent<ScriptOutputChunk, void>('script-runner:chunk')

export const scriptRunnerStateEvent = defineRawEvent<ScriptRunSnapshot, void>('script-runner:state')
