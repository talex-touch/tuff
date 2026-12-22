import type {
  LocalAiCliProviderId,
  LocalAiCliStartRequest,
  LocalAiCliTaskChunk
} from '@talex-touch/utils/transport/events/local-ai-cli'
import process from 'node:process'
import { randomUUID } from 'node:crypto'
import { markSchedulerProfileAuthority } from '../intelligence-invoke-purpose'
import type { PiRuntimeRunEvent, PiRuntimeStartPayload } from '../pi-agent-runtime-protocol'
import type { CliRuntimeKind } from './types'
import { CLI_DRIVER_REGISTRY, resolveCliRuntimeProviderForKind } from './driver-resolver'

const PROVIDER_TO_CLI_KIND: Readonly<Partial<Record<LocalAiCliProviderId, CliRuntimeKind>>> = {
  claude: 'claude',
  codex: 'codex',
  'oh-my-pi': 'omp',
  opencode: 'opencode',
  gemini: 'gemini',
  kiro: 'kiro',
  cursor: 'cursor'
}

export interface UnifiedCliRuntimeExecutor {
  execute: (
    payload: PiRuntimeStartPayload,
    workspace?: {
      conversationId: string
      workspaceRoot?: string
      permissionMode?: 'read-only' | 'review' | 'workspace-write' | 'full'
      providerId?: string
      model?: string
    }
  ) => Promise<{ output: string; runId?: string }>
  cancelRun?: (runId: string) => Promise<boolean> | boolean
}

export interface UnifiedCliTaskExecutionResult {
  runId: string
  provider: LocalAiCliProviderId
  kind: CliRuntimeKind
  profileId: string
  output: string
  chunks: LocalAiCliTaskChunk[]
}

/**
 * Cross-platform support predicate for the consolidated L011 execution plane:
 * supports macOS, Windows, and Linux through `CliAgentRuntimeHost` & `CLI_DRIVER_REGISTRY`.
 */
export function isUnifiedCliPlatformSupported(
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform === 'darwin' || platform === 'win32' || platform === 'linux'
}

/**
 * Maps a `LocalAiCliProviderId` to its canonical `CliRuntimeKind` in `CLI_DRIVER_REGISTRY`.
 * Returns `null` for built-in `pi` (which runs on `PiAgentRuntimeHost`, not external CLI).
 */
export function resolveUnifiedCliKindForLocalProvider(
  provider: LocalAiCliProviderId
): CliRuntimeKind | null {
  return PROVIDER_TO_CLI_KIND[provider] ?? null
}

/**
 * Thin facade unifying OmniPanel / `LocalAiCliModule` external CLI task execution onto
 * `CliAgentRuntimeHost` and `CLI_DRIVER_REGISTRY` (L011: 5->1 consolidation).
 *
 * Guarantees:
 * - Zero parallel binary spawn or argv drift outside `CLI_DRIVER_REGISTRY`
 * - Enforces `AGENTS.md` scheduler-decides-executor via Main-only `markSchedulerProfileAuthority`
 * - Projects `PiRuntimeRunEvent` stream events cleanly into `LocalAiCliTaskChunk` frames
 */
export class UnifiedCliExecutionFacade {
  constructor(private readonly runtimeHost: UnifiedCliRuntimeExecutor) {}

  canHandle(provider: LocalAiCliProviderId): boolean {
    return resolveUnifiedCliKindForLocalProvider(provider) !== null
  }

  async runLocalCliTask(
    request: LocalAiCliStartRequest & { cwd: string; conversationId?: string },
    emitChunk?: (chunk: LocalAiCliTaskChunk) => void
  ): Promise<UnifiedCliTaskExecutionResult> {
    const kind = resolveUnifiedCliKindForLocalProvider(request.provider)
    if (!kind) {
      throw new Error(
        `UNIFIED_CLI_PROVIDER_UNSUPPORTED: Provider '${request.provider}' is not an external CLI driver`
      )
    }
    const descriptor = CLI_DRIVER_REGISTRY[kind]
    const runId = `local_cli_${randomUUID()}`
    const conversationId = request.conversationId?.trim() || `local_cli_conv_${runId}`
    const permissionMode =
      request.access === 'answer-only'
        ? 'read-only'
        : request.access === 'workspace-write'
          ? 'workspace-write'
          : 'review'
    const contextText =
      request.context.length > 0
        ? request.context.map((item) => `[${item.kind}]\n${item.text}`).join('\n\n')
        : undefined

    const invokeOptions = markSchedulerProfileAuthority(
      {
        metadata: {
          profileId: descriptor.profileId,
          surface: 'local-ai-cli',
          provider: resolveCliRuntimeProviderForKind(kind)
        }
      },
      descriptor.profileId
    )

    const payload = {
      run: {
        id: runId,
        objective: request.prompt,
        status: 'running',
        createdAt: Date.now(),
        updatedAt: Date.now()
      },
      profile: {
        id: descriptor.profileId,
        name: descriptor.displayName,
        modelPreference: []
      },
      request: {
        objective: request.prompt,
        input: contextText ? { contextText } : undefined,
        metadata: {
          profileId: descriptor.profileId,
          provider: descriptor.providerId,
          invokeOptions
        }
      }
    } as unknown as PiRuntimeStartPayload

    const chunks: LocalAiCliTaskChunk[] = []
    const pushChunk = (chunk: LocalAiCliTaskChunk): void => {
      chunks.push(chunk)
      emitChunk?.(chunk)
    }

    const result = await this.runtimeHost.execute(payload, {
      conversationId,
      workspaceRoot: request.cwd,
      permissionMode,
      providerId: descriptor.providerId
    })

    const callId = result.runId ?? runId
    if (result.output) {
      pushChunk({
        type: 'text-delta',
        callId,
        text: result.output
      })
    }
    pushChunk({
      type: 'complete',
      callId,
      text: result.output
    })

    return {
      runId: callId,
      provider: request.provider,
      kind,
      profileId: descriptor.profileId,
      output: result.output,
      chunks
    }
  }

  async cancelRun(runId: string): Promise<boolean> {
    if (!this.runtimeHost.cancelRun) return false
    return Boolean(await this.runtimeHost.cancelRun(runId))
  }

  static projectRuntimeEventToChunk(
    event: PiRuntimeRunEvent,
    callId = 'local_cli_call'
  ): LocalAiCliTaskChunk | null {
    const raw = event as unknown as Record<string, unknown>
    const resolvedCallId = typeof raw.runId === 'string' && raw.runId ? raw.runId : callId
    if (raw.type === 'delta' && typeof raw.delta === 'string') {
      return { type: 'text-delta', callId: resolvedCallId, text: raw.delta }
    }
    if (raw.type === 'completed' || raw.type === 'done') {
      return {
        type: 'complete',
        callId: resolvedCallId,
        text: typeof raw.output === 'string' ? raw.output : ''
      }
    }
    if (raw.type === 'failed' || raw.type === 'error') {
      return {
        type: 'failed',
        callId: resolvedCallId,
        code: 'INTERNAL_ERROR',
        recoverable: true
      }
    }
    return null
  }
}
