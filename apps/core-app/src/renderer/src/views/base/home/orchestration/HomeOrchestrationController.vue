<script lang="ts" name="HomeOrchestrationController" setup>
import type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationBoardStatus,
  OrchestrationCancelTaskRequest,
  OrchestrationExtendBudgetRequest,
  OrchestrationGetWorktreeDiffResult,
  OrchestrationReadArtifactResult,
  OrchestrationResolvePermissionApprovalRequest,
  OrchestrationSessionSummary,
  OrchestrationWithdrawInboxQuestionRequest
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxEmptyState } from '@talex-touch/tuffex/empty-state'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { TxTag } from '@talex-touch/tuffex/tag'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { createAgentWorkspaceSdk } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { useHumanInbox } from '~/modules/orchestration/useHumanInbox'
import { useSessionOrchestration } from '~/modules/orchestration/useSessionOrchestration'
import { isExternalCliProfile } from '../workspace/scheduler'
import HomeDelegationCard from './HomeDelegationCard.vue'
import HomeHumanInboxDrawer from './HomeHumanInboxDrawer.vue'
import HomeLeadStatusStrip from './HomeLeadStatusStrip.vue'
import HomeOrchestrationRail from './HomeOrchestrationRail.vue'

/**
 * Lazily mounted controller for Lead Tuffer orchestration surfaces (`HomeLeadStatusStrip`,
 * `HomeOrchestrationRail`, `HomeHumanInboxDrawer`). Mounted only when
 * `betaFeatures.sessionOrchestration` is true, keeping cold-start and single-session cost zero
 * when the flag is off.
 */
const props = withDefaults(
  defineProps<{
    projectId?: string | null
    conversationId?: string | null
    workspaceMode?: 'chat' | 'agent'
    activeProfileId?: string | null
    isDirectExecutor?: boolean
    executorLabel?: string
    launchExternalCliInHerdr?: (profileId: string) => Promise<void>
  }>(),
  {
    projectId: null,
    conversationId: null,
    workspaceMode: undefined,
    activeProfileId: null,
    isDirectExecutor: false,
    executorLabel: '',
    launchExternalCliInHerdr: undefined
  }
)

const { t } = useI18n()
const router = useRouter()
const workspaceSdk = createAgentWorkspaceSdk(useTuffTransport())

const railOpen = ref(false)
const inboxOpen = ref(false)
const diffDrawerOpen = ref(false)
const diffLoading = ref(false)
const diffError = ref<string | null>(null)
const activeDiff = ref<OrchestrationGetWorktreeDiffResult | null>(null)
let diffRequestGeneration = 0

const orchestration = useSessionOrchestration({
  enabled: true,
  projectId: () => props.projectId ?? undefined
})

const inbox = useHumanInbox({
  enabled: true
})

const effectiveIsDirectExecutor = computed(() => {
  if (props.workspaceMode === 'chat') return true
  const profileId = props.activeProfileId?.trim()
  if (profileId) {
    if (!isExternalCliProfile(profileId)) return false
    const matched = orchestration.capabilities.value?.executors.find(
      (executor) => executor.profileId === profileId
    )
    if (matched) {
      if (matched.supportsHttpMcp === true || matched.readinessStage === 'http_mcp_ready') {
        return false
      }
      if (matched.supportsHttpMcp === false || !matched.available) {
        return true
      }
    }
  }
  return props.isDirectExecutor
})

const parentSessionForActive = computed<{ sessionId: string; title: string } | null>(() => {
  const activeId = props.conversationId
  if (!activeId) return null
  const current = orchestration.sessions.value.find((s) => s.sessionId === activeId)
  if (!current?.parentSessionId) return null
  const parent = orchestration.sessions.value.find((s) => s.sessionId === current.parentSessionId)
  return {
    sessionId: current.parentSessionId,
    title: parent?.title || t('home.orchestration.lead.parentFallback')
  }
})

const childTasksForActiveParent = computed(() => {
  const activeId = props.conversationId
  if (!activeId) return []
  return orchestration.tasks.value.filter((task) => task.parentSessionId === activeId)
})

const childSessionsForActiveParent = computed(() => {
  const activeId = props.conversationId
  if (!activeId) return []
  return orchestration.sessions.value.filter((session) => session.parentSessionId === activeId)
})

async function handleViewDiff(sessionId: string): Promise<void> {
  diffDrawerOpen.value = true
  diffLoading.value = true
  diffError.value = null
  activeDiff.value = null
  const generation = ++diffRequestGeneration
  try {
    const result = await orchestration.getWorktreeDiff({ sessionId })
    if (generation !== diffRequestGeneration) return
    activeDiff.value = result
  } catch (error) {
    if (generation !== diffRequestGeneration) return
    diffError.value = error instanceof Error ? error.message : String(error ?? '')
  } finally {
    if (generation === diffRequestGeneration) {
      diffLoading.value = false
    }
  }
}

function openSession(sessionId: string): void {
  inboxOpen.value = false
  void router.push(`/home/c/${encodeURIComponent(sessionId)}`)
}

async function handleSteer(payload: { sessionId: string; message: string }): Promise<boolean> {
  try {
    // Use 'auto' so Main steers live when the executor supports steering and is working,
    // queues cleanly when working without live steer support (e.g. cli-claude-stream /
    // un-negotiated ACP CLIs), and dispatches normally when idle.
    await orchestration.sendSession({
      sessionId: payload.sessionId,
      message: payload.message,
      mode: 'auto'
    })
    toast.success(t('home.orchestration.rail.steerSent'))
    return true
  } catch (error) {
    toast.error(t('home.orchestration.rail.actionFailed'), {
      description: error instanceof Error ? error.message : String(error ?? '')
    })
    return false
  }
}

async function handleHandoffTerminal(session: OrchestrationSessionSummary): Promise<void> {
  try {
    const result = await workspaceSdk.handoffToTerminal({ conversationId: session.sessionId })
    if (result?.address) {
      await router.push(`/home/herdr/${encodeURIComponent(result.address)}`)
      return
    }
    if (props.launchExternalCliInHerdr) {
      await props.launchExternalCliInHerdr(session.executorProfileId)
    }
  } catch (error) {
    toast.error(t('home.externalCli.handoffFailed'), {
      description: error instanceof Error ? error.message : String(error ?? '')
    })
  }
}

async function handleCancelTask(payload: { taskId: string }): Promise<void> {
  try {
    await orchestration.cancelTask({ taskId: payload.taskId })
    toast.success(t('home.orchestration.rail.taskCancelled'))
  } catch (error) {
    toast.error(t('home.orchestration.rail.actionFailed'), {
      description: error instanceof Error ? error.message : String(error ?? '')
    })
  }
}

async function handleMergeBack(payload: {
  sourceSessionId: string
  targetSessionId?: string
}): Promise<void> {
  try {
    const result = await orchestration.transferSession({
      action: 'merge_back',
      sourceSessionId: payload.sourceSessionId,
      ...(payload.targetSessionId ? { targetSessionId: payload.targetSessionId } : {})
    })
    const changedCount = result.worktreeDiff?.changedFileCount ?? 0
    if (changedCount > 0 && result.worktreeDiff?.branch) {
      toast.success(t('home.orchestration.rail.mergedBack'), {
        description: t('home.orchestration.rail.mergedBackWithFiles', {
          count: changedCount,
          branch: result.worktreeDiff.branch
        })
      })
    } else {
      toast.success(t('home.orchestration.rail.mergedBack'))
    }
  } catch (error) {
    toast.error(t('home.orchestration.rail.actionFailed'), {
      description: error instanceof Error ? error.message : String(error ?? '')
    })
  }
}

async function handleUpdateBoard(payload: {
  scopeId: string
  key: string
  status: OrchestrationBoardStatus
  summary: string
  claimRepoBranch?: string | null
}): Promise<void> {
  try {
    await orchestration.updateBoard(payload)
  } catch (error) {
    toast.error(t('home.orchestration.rail.actionFailed'), {
      description: error instanceof Error ? error.message : String(error ?? '')
    })
  }
}

async function handleReadArtifact(artifactId: string): Promise<OrchestrationReadArtifactResult> {
  return await orchestration.readArtifact({ artifactId })
}

async function handleAnswerQuestion(
  request: OrchestrationAnswerInboxQuestionRequest
): Promise<void> {
  try {
    await inbox.answerQuestion(request)
  } catch (error) {
    toast.error(t('home.orchestration.rail.actionFailed'), {
      description: error instanceof Error ? error.message : String(error ?? '')
    })
  }
}

async function handleWithdrawQuestion(
  request: OrchestrationWithdrawInboxQuestionRequest
): Promise<void> {
  try {
    await inbox.withdrawQuestion(request)
  } catch (error) {
    toast.error(t('home.orchestration.rail.actionFailed'), {
      description: error instanceof Error ? error.message : String(error ?? '')
    })
  }
}

async function handleResolvePermission(
  request: OrchestrationResolvePermissionApprovalRequest
): Promise<void> {
  try {
    const result = await inbox.resolvePermissionApproval(request)
    if (!result.liveConfirmationSettled) {
      toast.warning(t('home.orchestration.inbox.permissions.expiredNotice'))
    }
  } catch (error) {
    toast.error(t('home.orchestration.rail.actionFailed'), {
      description: error instanceof Error ? error.message : String(error ?? '')
    })
  }
}

async function handleExtendBudget(request: OrchestrationExtendBudgetRequest): Promise<void> {
  try {
    await inbox.extendBudget(request)
  } catch (error) {
    toast.error(t('home.orchestration.rail.actionFailed'), {
      description: error instanceof Error ? error.message : String(error ?? '')
    })
  }
}

async function handleInboxCancelTask(request: OrchestrationCancelTaskRequest): Promise<void> {
  try {
    await inbox.cancelTask(request)
    toast.success(t('home.orchestration.rail.taskCancelled'))
  } catch (error) {
    toast.error(t('home.orchestration.rail.actionFailed'), {
      description: error instanceof Error ? error.message : String(error ?? '')
    })
  }
}
</script>

<template>
  <div class="HomeOrchestrationController">
    <div class="HomeOrchestrationController-StripBand">
      <HomeLeadStatusStrip
        :is-direct-executor="effectiveIsDirectExecutor"
        :executor-label="executorLabel"
        :parent-session="parentSessionForActive"
        :working-count="orchestration.workingCount.value"
        :waiting-human-count="orchestration.waitingHumanCount.value"
        :total-session-count="orchestration.sessions.value.length"
        :pending-inbox-count="inbox.pendingCount.value"
        :rail-open="railOpen"
        :inbox-open="inboxOpen"
        @toggle-rail="railOpen = !railOpen"
        @open-inbox="inboxOpen = !inboxOpen"
        @open-parent="openSession"
      />

      <HomeDelegationCard
        v-if="childTasksForActiveParent.length > 0 || childSessionsForActiveParent.length > 0"
        :tasks="childTasksForActiveParent"
        :sessions="childSessionsForActiveParent"
        :pending-inbox-count="inbox.pendingCount.value"
        @open-session="openSession"
        @view-diff="handleViewDiff"
        @cancel-task="handleCancelTask"
        @open-inbox="inboxOpen = true"
      />
    </div>

    <div v-show="railOpen" class="HomeOrchestrationController-RailSlot">
      <HomeOrchestrationRail
        :open="railOpen"
        :sessions="orchestration.sessions.value"
        :tasks="orchestration.tasks.value"
        :board-items="orchestration.boardItems.value"
        :active-conversation-id="conversationId"
        :pending-inbox-count="inbox.pendingCount.value"
        :loading="orchestration.loading.value"
        :show-skeleton="orchestration.showSkeleton.value"
        :error="orchestration.error.value"
        :read-artifact="handleReadArtifact"
        :submit-steer="handleSteer"
        @close="railOpen = false"
        @refresh="orchestration.refresh()"
        @open-inbox="inboxOpen = true"
        @open-session="openSession"
        @view-diff="handleViewDiff"
        @steer="handleSteer"
        @handoff-terminal="handleHandoffTerminal"
        @cancel-task="handleCancelTask"
        @merge-back="handleMergeBack"
        @update-board="handleUpdateBoard"
      />
    </div>

    <TxDrawer
      v-model:visible="diffDrawerOpen"
      :title="
        activeDiff
          ? t('home.orchestration.diffDrawer.titleWithBranch', { branch: activeDiff.branch })
          : t('home.orchestration.diffDrawer.title')
      "
      width="560px"
    >
      <div class="HomeOrchestrationController-DiffBody" data-testid="worktree-diff-drawer">
        <div v-if="diffLoading" class="HomeOrchestrationController-DiffLoading">
          <TxSkeleton width="48%" :height="14" :radius="6" />
          <TxSkeleton width="100%" :height="140" :radius="8" />
        </div>
        <TxEmptyState
          v-else-if="diffError"
          preset="error"
          size="sm"
          :title="t('home.orchestration.diffDrawer.loadError')"
          :description="diffError"
        />
        <template v-else-if="activeDiff">
          <div
            v-if="activeDiff.changedFiles.length > 0"
            class="HomeOrchestrationController-DiffFiles"
            data-testid="worktree-diff-files"
          >
            <TxTag
              v-for="file in activeDiff.changedFiles"
              :key="file.path"
              size="sm"
              variant="outline"
              :label="`${file.status} ${file.path}`"
            />
          </div>
          <TxEmptyState
            v-if="!activeDiff.patch.trim()"
            preset="empty"
            size="sm"
            :title="t('home.orchestration.diffDrawer.cleanTitle')"
            :description="t('home.orchestration.diffDrawer.cleanDesc')"
          />
          <pre
            v-else
            class="HomeOrchestrationController-DiffPatch"
            data-testid="worktree-diff-patch"
            >{{ activeDiff.patch }}</pre
          >
        </template>
      </div>
    </TxDrawer>

    <HomeHumanInboxDrawer
      v-model:visible="inboxOpen"
      :permission-approvals="inbox.permissionApprovals.value"
      :human-questions="inbox.humanQuestions.value"
      :budget-escalations="inbox.budgetEscalations.value"
      :loading="inbox.loading.value"
      :show-skeleton="inbox.showSkeleton.value"
      :has-more="inbox.hasMore.value"
      :loading-more="inbox.loadingMore.value"
      :error="inbox.error.value"
      :submitting-ids="inbox.submittingIds.value"
      @refresh="inbox.refresh()"
      @load-more="inbox.loadMore()"
      @open-session="openSession"
      @answer-question="handleAnswerQuestion"
      @withdraw-question="handleWithdrawQuestion"
      @resolve-permission="handleResolvePermission"
      @extend-budget="handleExtendBudget"
      @cancel-task="handleInboxCancelTask"
    />
  </div>
</template>

<style lang="scss" scoped>
.HomeOrchestrationController {
  display: contents;
}

.HomeOrchestrationController-StripBand {
  grid-column: 1;
  grid-row: 2;
  position: relative;
  z-index: var(--home-z-topbar, 6);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 4px 16px 6px;
  box-sizing: border-box;
}

.HomeOrchestrationController-DiffBody {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.HomeOrchestrationController-DiffLoading {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.HomeOrchestrationController-DiffFiles {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.HomeOrchestrationController-DiffPatch {
  margin: 0;
  padding: 12px;
  border-radius: 8px;
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-x: auto;
}

.HomeOrchestrationController-RailSlot {
  grid-column: 3;
  grid-row: 1 / 4;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}
</style>
