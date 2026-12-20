/**
 * Home conversation persistence.
 *
 * Host-only: these channels read and write the user's whole chat history, which no plugin has a
 * reason to reach. `assertHostOwned` is the same guard the intelligence control plane uses.
 */

import type { MaybePromise, ModuleInitContext } from '@talex-touch/utils'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type { SessionPermissionLevel } from '@talex-touch/utils/types/session-orchestration'
import type { CliRuntimeKind } from '../ai/cli-runtime'
import type {
  WorkspaceExternalCliMetadataInput,
  WorkspaceStartupRecoveryResult
} from './workspace-runner'
import { StorageList } from '@talex-touch/utils/common/storage/constants'
import { ConversationEvents } from '@talex-touch/utils/transport/sdk/domains/conversation'
import { AgentWorkspaceEvents } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { ConversationReviewEvents } from '@talex-touch/utils/transport/sdk/domains/conversation-review'
import { WorkspaceGitEvents } from '@talex-touch/utils/transport/sdk/domains/workspace-git'
import { TalexEvents, touchEventBus } from '../../core/eventbus/touch-event'
import { fileReviewService, setFileReviewGatewayProvider } from './file-review-service'
import {
  openWorkspaceFileExternal,
  pickWorkspaceFile,
  readWorkspaceFile,
  writeWorkspaceFile
} from './workspace-file-service'
import {
  checkoutWorkspaceGitBranch,
  commitWorkspaceGitChanges,
  deleteWorkspaceGitBranch,
  discardWorkspaceGitFile,
  fetchWorkspaceGit,
  initWorkspaceGitRepo,
  listWorkspaceGitBranches,
  openWorkspaceInEditor,
  pullWorkspaceGit,
  pushWorkspaceGit,
  readWorkspaceContextSnapshot,
  readWorkspaceGitCommitFiles,
  readWorkspaceGitDiff,
  readWorkspaceGitLog,
  readWorkspaceGitStatus,
  removeWorkspaceGitRemote,
  renameWorkspaceGitBranch,
  saveWorkspaceGitRemote,
  setWorkspaceGitBranchUpstream,
  stageWorkspaceGitFiles,
  unstageWorkspaceGitFiles
} from './workspace-git-service'
import {
  captureWorkspaceGitTurnSnapshot,
  diffWorkspaceGitTurnSnapshot,
  revertWorkspaceGitTurnFile
} from './workspace-git-turn-review'
import { toolGatewayModule } from '../tool-gateway'
import { getMainConfig } from '../storage'
import { ConversationWorkspaceRunner } from './workspace-runner'
import { getLogger } from '@talex-touch/utils/common/logger'
import { resolveMainRuntime } from '../../core/runtime-accessor'
import { BaseModule } from '../abstract-base-module'
import {
  deleteConversation,
  getConversation,
  listConversations,
  renameConversation,
  saveConversation,
  registerConversationMutationFence,
  subscribeConversationMutations
} from './conversation-store'

export * from './conversation-store'

const conversationLog = getLogger('conversation')

export interface ProductionExternalCliMetadataDeps {
  getAppSetting?: () => Record<string, unknown> | null | undefined
  getSessionPermissionCeiling?: (
    conversationId: string
  ) => Promise<SessionPermissionLevel | null> | SessionPermissionLevel | null
}

function readPlainRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function normalizePermissionModeValue(
  value: unknown
): 'read-only' | 'review' | 'workspace-write' | 'full' | undefined {
  if (
    value === 'read-only' ||
    value === 'review' ||
    value === 'workspace-write' ||
    value === 'full'
  ) {
    return value
  }
  return undefined
}

const SESSION_PERMISSION_RANK: Readonly<
  Record<'read-only' | 'review' | 'workspace-write' | 'full', number>
> = Object.freeze({
  'read-only': 0,
  review: 1,
  'workspace-write': 2,
  full: 3
})

const CLAUDE_MODE_RANK: Readonly<
  Record<'plan' | 'manual' | 'acceptEdits' | 'dontAsk' | 'auto', number>
> = Object.freeze({
  plan: 0,
  manual: 1,
  acceptEdits: 2,
  dontAsk: 3,
  auto: 4
})

function normalizeClaudeModeValue(
  value: unknown
): 'plan' | 'manual' | 'acceptEdits' | 'dontAsk' | 'auto' | undefined {
  if (
    value === 'plan' ||
    value === 'manual' ||
    value === 'acceptEdits' ||
    value === 'dontAsk' ||
    value === 'auto'
  ) {
    return value
  }
  return undefined
}

/**
 * Production resolver wired into `ConversationWorkspaceRunner.resolveExternalCliMetadata`.
 * - Reads host-level `appSetting.externalCli` defaults while respecting per-conversation opt-outs.
 * - Enforces stricter session-orchestration `permissionCeiling` bounds monotonically
 *   (`read-only < review < workspace-write < full`) without ever widening an explicit narrower choice.
 * - Fails closed (`null`) when no host override applies so Zero-Interference defaults stay intact.
 */
export async function resolveProductionExternalCliMetadata(
  context: {
    conversationId: string
    projectId: string | null
    profileId: string
    kind: CliRuntimeKind
    settings: unknown
  },
  deps: ProductionExternalCliMetadataDeps = {}
): Promise<WorkspaceExternalCliMetadataInput | null> {
  const settingsRecord = readPlainRecord(context.settings)
  const nestedSettings = readPlainRecord(settingsRecord?.externalCli)

  let appSetting: Record<string, unknown> | null = null
  try {
    const raw = deps.getAppSetting
      ? deps.getAppSetting()
      : (getMainConfig(StorageList.APP_SETTING) as Record<string, unknown> | null | undefined)
    appSetting = readPlainRecord(raw)
  } catch {
    appSetting = null
  }

  const hostDefaults = readPlainRecord(appSetting?.externalCli)
  const override: WorkspaceExternalCliMetadataInput = {}

  const explicitConversationBridge =
    settingsRecord?.bridgeTuffMcp !== undefined
      ? settingsRecord.bridgeTuffMcp
      : nestedSettings?.bridgeTuffMcp
  if (explicitConversationBridge === undefined && hostDefaults?.bridgeTuffMcp === true) {
    override.bridgeTuffMcp = true
  }

  const explicitConversationWorktree =
    settingsRecord?.worktree !== undefined ? settingsRecord.worktree : nestedSettings?.worktree
  if (explicitConversationWorktree === undefined && hostDefaults?.worktree !== undefined) {
    override.worktree = hostDefaults.worktree
  }

  const explicitConversationPermission =
    settingsRecord?.permissionMode !== undefined
      ? settingsRecord.permissionMode
      : nestedSettings?.permissionMode
  if (explicitConversationPermission === undefined && hostDefaults?.permissionMode !== undefined) {
    override.permissionMode = hostDefaults.permissionMode
  }

  const explicitConversationClaudeMode =
    settingsRecord?.claudePermissionMode !== undefined
      ? settingsRecord.claudePermissionMode
      : nestedSettings?.claudePermissionMode
  if (
    context.kind === 'claude' &&
    explicitConversationClaudeMode === undefined &&
    hostDefaults?.claudePermissionMode !== undefined
  ) {
    override.claudePermissionMode = hostDefaults.claudePermissionMode
  }

  let sessionCeiling: SessionPermissionLevel | null = null
  try {
    if (deps.getSessionPermissionCeiling) {
      sessionCeiling = await deps.getSessionPermissionCeiling(context.conversationId)
    } else {
      const { sessionOrchestrationModule } = await import('../session-orchestration')
      if (sessionOrchestrationModule.isEnabled()) {
        const record = await sessionOrchestrationModule.store.getSessionRecord(
          context.conversationId
        )
        sessionCeiling = record?.permissionCeiling ?? null
      }
    }
  } catch {
    sessionCeiling = null
  }

  if (sessionCeiling) {
    const selectedPermission = normalizePermissionModeValue(
      explicitConversationPermission !== undefined
        ? explicitConversationPermission
        : override.permissionMode
    )
    if (sessionCeiling === 'read-only') {
      override.permissionMode = 'read-only'
      if (context.kind === 'claude') {
        override.claudePermissionMode = 'plan'
      }
    } else if (sessionCeiling === 'review') {
      override.permissionMode =
        selectedPermission &&
        SESSION_PERMISSION_RANK[selectedPermission] < SESSION_PERMISSION_RANK.review
          ? selectedPermission
          : 'review'
      if (context.kind === 'claude') {
        const selectedClaude = normalizeClaudeModeValue(
          explicitConversationClaudeMode !== undefined
            ? explicitConversationClaudeMode
            : override.claudePermissionMode
        )
        if (selectedClaude && CLAUDE_MODE_RANK[selectedClaude] > CLAUDE_MODE_RANK.manual) {
          override.claudePermissionMode = 'manual'
        }
      }
    } else if (sessionCeiling === 'workspace-write') {
      if (selectedPermission === 'full') {
        override.permissionMode = 'workspace-write'
      }
      if (context.kind === 'claude') {
        const selectedClaude = normalizeClaudeModeValue(
          explicitConversationClaudeMode !== undefined
            ? explicitConversationClaudeMode
            : override.claudePermissionMode
        )
        if (selectedClaude && CLAUDE_MODE_RANK[selectedClaude] > CLAUDE_MODE_RANK.acceptEdits) {
          override.claudePermissionMode = 'acceptEdits'
        }
      }
    }
  }

  return Object.keys(override).length > 0 ? override : null
}

function assertHostOwned(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId) {
    throw new Error(`[Conversation] Plugin '${pluginId}' cannot access conversation history`)
  }
}

export class ConversationModule extends BaseModule<TalexEvents> {
  static key: symbol = Symbol.for('Conversation')

  private disposers: Array<() => void> = []
  private runner: ConversationWorkspaceRunner | undefined

  constructor() {
    super(ConversationModule.key, { create: false })
  }

  onInit(ctx: ModuleInitContext<TalexEvents>): MaybePromise<void> {
    const runtime = resolveMainRuntime(ctx, 'ConversationModule.onInit')
    const transport = runtime.transport
    const runner = new ConversationWorkspaceRunner({
      onChanged: (state) => transport.broadcast(AgentWorkspaceEvents.changed, state),
      onMessageUpdate: (update) => transport.broadcast(AgentWorkspaceEvents.messageUpdate, update),
      resolveExternalCliMetadata: (context) => resolveProductionExternalCliMetadata(context)
    })
    this.runner = runner
    const handleBeforeModulesUnload = (): void => {
      this.beginShutdown()
    }
    touchEventBus.on(TalexEvents.BEFORE_MODULES_UNLOAD, handleBeforeModulesUnload)
    this.disposers.push(() => {
      touchEventBus.off(TalexEvents.BEFORE_MODULES_UNLOAD, handleBeforeModulesUnload)
    })
    this.disposers.push(
      registerConversationMutationFence({
        write: (id, operation) => runner.writeFence(id, operation),
        remove: (id, operation) => runner.deleteFence(id, operation)
      })
    )
    this.disposers.push(
      fileReviewService.initialize({
        authorizeRollback: (authority) => runner.authorizeRollback(authority),
        onChanged: (notification) =>
          transport.broadcast(ConversationReviewEvents.changed, notification)
      })
    )
    setFileReviewGatewayProvider(toolGatewayModule)
    this.disposers.push(() => setFileReviewGatewayProvider(null))

    this.disposers.push(
      transport.on(AgentWorkspaceEvents.get, (payload, context) => {
        assertHostOwned(context)
        return runner.service.get(payload.conversationId)
      }),
      transport.on(AgentWorkspaceEvents.configure, (payload, context) => {
        assertHostOwned(context)
        return runner.service.configure(payload.conversationId, payload.settings)
      }),
      transport.on(AgentWorkspaceEvents.submit, (payload, context) => {
        assertHostOwned(context)
        return runner.submit(payload)
      }),
      transport.on(AgentWorkspaceEvents.pause, (payload, context) => {
        assertHostOwned(context)
        return runner.pause(payload.conversationId)
      }),
      transport.on(AgentWorkspaceEvents.resume, (payload, context) => {
        assertHostOwned(context)
        return runner.resume(payload.conversationId)
      }),
      transport.on(AgentWorkspaceEvents.removeQueued, (payload, context) => {
        assertHostOwned(context)
        return runner.removeQueued(payload.conversationId, payload.queueId)
      }),
      transport.on(AgentWorkspaceEvents.reorderQueued, (payload, context) => {
        assertHostOwned(context)
        return runner.reorderQueued(payload.conversationId, payload.queueId, payload.direction)
      }),
      transport.on(AgentWorkspaceEvents.promoteQueued, (payload, context) => {
        assertHostOwned(context)
        return runner.promoteQueued(payload.conversationId, payload.queueId)
      }),
      transport.on(AgentWorkspaceEvents.updateQueued, (payload, context) => {
        assertHostOwned(context)
        return runner.updateQueued(payload)
      }),
      transport.on(AgentWorkspaceEvents.fork, (payload, context) => {
        assertHostOwned(context)
        return runner.service.fork(payload)
      }),
      transport.on(AgentWorkspaceEvents.approveRun, (payload, context) => {
        assertHostOwned(context)
        return runner.decideRun(payload, true)
      }),
      transport.on(AgentWorkspaceEvents.rejectRun, (payload, context) => {
        assertHostOwned(context)
        return runner.decideRun(payload, false)
      }),
      transport.on(AgentWorkspaceEvents.readFile, (payload, context) => {
        assertHostOwned(context)
        return readWorkspaceFile(payload)
      }),
      transport.on(AgentWorkspaceEvents.writeFile, (payload, context) => {
        assertHostOwned(context)
        return writeWorkspaceFile(payload)
      }),
      transport.on(AgentWorkspaceEvents.pickFile, (payload, context) => {
        assertHostOwned(context)
        return pickWorkspaceFile(payload)
      }),
      transport.on(AgentWorkspaceEvents.openFileExternal, (payload, context) => {
        assertHostOwned(context)
        return openWorkspaceFileExternal(payload)
      }),
      transport.on(AgentWorkspaceEvents.handoffToTerminal, (payload, context) => {
        assertHostOwned(context)
        return runner.handoffToTerminal(payload)
      }),
      transport.on(AgentWorkspaceEvents.getExternalCliState, (payload, context) => {
        assertHostOwned(context)
        return runner.getExternalCliState(payload.conversationId)
      }),
      transport.on(AgentWorkspaceEvents.setExternalCliConfigOption, (payload, context) => {
        assertHostOwned(context)
        return runner.setExternalCliConfigOption(payload)
      }),
      transport.on(AgentWorkspaceEvents.setExternalCliMode, (payload, context) => {
        assertHostOwned(context)
        return runner.setExternalCliMode(payload)
      }),
      transport.on(WorkspaceGitEvents.status, (payload, context) => {
        assertHostOwned(context)
        return readWorkspaceGitStatus(payload)
      }),
      transport.on(WorkspaceGitEvents.diff, (payload, context) => {
        assertHostOwned(context)
        return readWorkspaceGitDiff(payload)
      }),
      transport.on(WorkspaceGitEvents.branches, (payload, context) => {
        assertHostOwned(context)
        return listWorkspaceGitBranches(payload)
      }),
      transport.on(WorkspaceGitEvents.log, (payload, context) => {
        assertHostOwned(context)
        return readWorkspaceGitLog(payload)
      }),
      transport.on(WorkspaceGitEvents.commitFiles, (payload, context) => {
        assertHostOwned(context)
        return readWorkspaceGitCommitFiles(payload)
      }),
      transport.on(WorkspaceGitEvents.stage, (payload, context) => {
        assertHostOwned(context)
        return stageWorkspaceGitFiles(payload)
      }),
      transport.on(WorkspaceGitEvents.unstage, (payload, context) => {
        assertHostOwned(context)
        return unstageWorkspaceGitFiles(payload)
      }),
      transport.on(WorkspaceGitEvents.discard, (payload, context) => {
        assertHostOwned(context)
        return discardWorkspaceGitFile(payload)
      }),
      transport.on(WorkspaceGitEvents.commit, (payload, context) => {
        assertHostOwned(context)
        return commitWorkspaceGitChanges(payload)
      }),
      transport.on(WorkspaceGitEvents.checkout, (payload, context) => {
        assertHostOwned(context)
        return checkoutWorkspaceGitBranch(payload)
      }),
      transport.on(WorkspaceGitEvents.renameBranch, (payload, context) => {
        assertHostOwned(context)
        return renameWorkspaceGitBranch(payload)
      }),
      transport.on(WorkspaceGitEvents.deleteBranch, (payload, context) => {
        assertHostOwned(context)
        return deleteWorkspaceGitBranch(payload)
      }),
      transport.on(WorkspaceGitEvents.setUpstream, (payload, context) => {
        assertHostOwned(context)
        return setWorkspaceGitBranchUpstream(payload)
      }),
      transport.on(WorkspaceGitEvents.saveRemote, (payload, context) => {
        assertHostOwned(context)
        return saveWorkspaceGitRemote(payload)
      }),
      transport.on(WorkspaceGitEvents.removeRemote, (payload, context) => {
        assertHostOwned(context)
        return removeWorkspaceGitRemote(payload)
      }),
      transport.on(WorkspaceGitEvents.fetch, (payload, context) => {
        assertHostOwned(context)
        return fetchWorkspaceGit(payload)
      }),
      transport.on(WorkspaceGitEvents.pull, (payload, context) => {
        assertHostOwned(context)
        return pullWorkspaceGit(payload)
      }),
      transport.on(WorkspaceGitEvents.push, (payload, context) => {
        assertHostOwned(context)
        return pushWorkspaceGit(payload)
      }),
      transport.on(WorkspaceGitEvents.captureTurnSnapshot, (payload, context) => {
        assertHostOwned(context)
        return captureWorkspaceGitTurnSnapshot(payload)
      }),
      transport.on(WorkspaceGitEvents.diffTurnSnapshot, (payload, context) => {
        assertHostOwned(context)
        return diffWorkspaceGitTurnSnapshot(payload)
      }),
      transport.on(WorkspaceGitEvents.revertTurnFile, (payload, context) => {
        assertHostOwned(context)
        return revertWorkspaceGitTurnFile(payload)
      }),
      transport.on(WorkspaceGitEvents.init, (payload, context) => {
        assertHostOwned(context)
        return initWorkspaceGitRepo(payload)
      }),
      transport.on(WorkspaceGitEvents.workspaceContext, (payload, context) => {
        assertHostOwned(context)
        return readWorkspaceContextSnapshot(payload)
      }),
      transport.on(WorkspaceGitEvents.openInEditor, (payload, context) => {
        assertHostOwned(context)
        return openWorkspaceInEditor(payload)
      }),
      transport.on(ConversationReviewEvents.list, (payload, context) => {
        assertHostOwned(context)
        return fileReviewService.list(payload.conversationId)
      }),
      transport.on(ConversationReviewEvents.get, (payload, context) => {
        assertHostOwned(context)
        return fileReviewService.get(payload.conversationId, payload.reviewId)
      }),
      transport.on(ConversationReviewEvents.rollback, (payload, context) => {
        assertHostOwned(context)
        return runner.rollback(payload.conversationId, payload.reviewId)
      })
    )

    this.disposers.push(
      subscribeConversationMutations((mutation) => {
        transport.broadcast(ConversationEvents.changed, mutation)
      })
    )
    this.disposers.push(
      transport.on(ConversationEvents.list, async (payload, context) => {
        assertHostOwned(context)
        return listConversations(payload?.limit)
      }),
      transport.on(ConversationEvents.get, async (payload, context) => {
        assertHostOwned(context)
        return getConversation(payload.id)
      }),
      transport.on(ConversationEvents.save, async (payload, context) => {
        assertHostOwned(context)
        return saveConversation(payload)
      }),
      transport.on(ConversationEvents.remove, async (payload, context) => {
        assertHostOwned(context)
        return deleteConversation(payload.id)
      }),
      transport.on(ConversationEvents.rename, async (payload, context) => {
        assertHostOwned(context)
        return renameConversation(payload.id, payload.title)
      })
    )

    conversationLog.info('Conversation channels registered')
  }

  beginShutdown(): void {
    this.runner?.beginShutdown()
  }

  getWorkspaceRunner(): ConversationWorkspaceRunner | null {
    return this.runner ?? null
  }

  async recoverOnStartup(): Promise<WorkspaceStartupRecoveryResult | null> {
    if (!this.runner) return null
    return this.runner.recoverOnStartup()
  }

  async onDestroy(): Promise<void> {
    this.runner?.beginShutdown()
    await this.runner?.close()
    this.runner = undefined
    for (const dispose of this.disposers) dispose()
    this.disposers = []
  }
}

export const conversationModule = new ConversationModule()
