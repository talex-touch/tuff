<script lang="ts" name="HomeOrchestrationRail" setup>
import type { StatusTone } from '@talex-touch/tuffex/status-badge'
import type {
  OrchestrationBoardItem,
  OrchestrationBoardStatus,
  OrchestrationOrganizeAction,
  OrchestrationReadArtifactResult,
  OrchestrationSessionRole,
  OrchestrationSessionState,
  OrchestrationSessionSummary,
  OrchestrationTaskRecord
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxEmptyState } from '@talex-touch/tuffex/empty-state'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxRowSkeleton, TxSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { canLaunchProfileInHerdr, isExternalCliProfile } from '../workspace/scheduler'
import HomeWorktreeBadge from './HomeWorktreeBadge.vue'

/**
 * Collapsible Session & Board Rail showing orchestrated sub-sessions (5-state badges, executor
 * kind, worktree branch, 1-click Steer / Handoff to Herdr PTY / Cancel / Merge Back actions),
 * collaboration whiteboard cards with branch claims, and a slide-over Artifact preview drawer.
 */
const props = withDefaults(
  defineProps<{
    open: boolean
    sessions: readonly OrchestrationSessionSummary[]
    tasks?: readonly OrchestrationTaskRecord[]
    boardItems: readonly OrchestrationBoardItem[]
    activeConversationId?: string | null
    pendingInboxCount?: number
    loading?: boolean
    showSkeleton?: boolean
    error?: string | null
    readArtifact?: (artifactId: string) => Promise<OrchestrationReadArtifactResult>
    submitSteer?: (payload: { sessionId: string; message: string }) => Promise<boolean>
  }>(),
  {
    tasks: () => [],
    activeConversationId: null,
    pendingInboxCount: 0,
    loading: false,
    showSkeleton: undefined,
    error: null,
    readArtifact: undefined,
    submitSteer: undefined
  }
)

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'refresh'): void
  (event: 'open-inbox'): void
  (event: 'open-session', sessionId: string): void
  (event: 'view-diff', sessionId: string): void
  (event: 'steer', payload: { sessionId: string; message: string }): void
  (event: 'handoff-terminal', session: OrchestrationSessionSummary): void
  (event: 'cancel-task', payload: { taskId: string; sessionId: string }): void
  (event: 'merge-back', payload: { sourceSessionId: string; targetSessionId?: string }): void
  (event: 'interrupt-session', sessionId: string): void
  (
    event: 'organize-session',
    payload: { sessionId: string; action: OrchestrationOrganizeAction }
  ): void
  (event: 'worktree-merge', sessionId: string): void
  (
    event: 'update-board',
    payload: {
      scopeId: string
      key: string
      status: OrchestrationBoardStatus
      summary: string
      claimRepoBranch?: string | null
    }
  ): void
}>()

const { t } = useI18n()

const activeTab = ref<'sessions' | 'board'>('sessions')
const steeringSessionId = ref<string | null>(null)
const steerDraft = ref('')
const steerSubmitting = ref(false)

const artifactDrawerOpen = ref(false)
const artifactLoading = ref(false)
const artifactError = ref<string | null>(null)
const activeArtifactId = ref<string | null>(null)
const activeArtifact = ref<OrchestrationReadArtifactResult | null>(null)
let artifactRequestGeneration = 0

const localDeferredSkeleton = useDeferredLoading(
  computed(() => props.loading && props.sessions.length === 0 && props.boardItems.length === 0)
)
const isShowingSkeleton = computed(() =>
  props.showSkeleton !== undefined ? props.showSkeleton : localDeferredSkeleton.value
)

const tasksBySessionId = computed(() => {
  const map = new Map<string, OrchestrationTaskRecord[]>()
  for (const task of props.tasks) {
    if (!task.childSessionId) continue
    const existing = map.get(task.childSessionId)
    if (existing) existing.push(task)
    else map.set(task.childSessionId, [task])
  }
  return map
})

function sessionStateMeta(state: OrchestrationSessionState): {
  label: string
  tone: StatusTone
  icon: string
} {
  switch (state) {
    case 'working':
      return {
        label: t('home.orchestration.states.working'),
        tone: 'info',
        icon: 'i-ri-loader-4-line'
      }
    case 'waiting_human':
      return {
        label: t('home.orchestration.states.waiting_human'),
        tone: 'warning',
        icon: 'i-ri-time-line'
      }
    case 'handed_off':
      return {
        label: t('home.orchestration.states.handed_off'),
        tone: 'info',
        icon: 'i-ri-terminal-box-line'
      }
    case 'completed':
      return {
        label: t('home.orchestration.states.completed'),
        tone: 'success',
        icon: 'i-ri-checkbox-circle-line'
      }
    case 'failed':
      return {
        label: t('home.orchestration.states.failed'),
        tone: 'danger',
        icon: 'i-ri-error-warning-line'
      }
    case 'cancelled':
      return {
        label: t('home.orchestration.states.cancelled'),
        tone: 'muted',
        icon: 'i-ri-close-circle-line'
      }
    default:
      return {
        label: t('home.orchestration.states.idle'),
        tone: 'muted',
        icon: 'i-ri-pause-circle-line'
      }
  }
}

function roleLabel(role: OrchestrationSessionRole): string {
  switch (role) {
    case 'lead':
      return t('home.orchestration.roles.lead')
    case 'worker':
      return t('home.orchestration.roles.worker')
    default:
      return t('home.orchestration.roles.peer')
  }
}

function boardStatusMeta(status: OrchestrationBoardStatus): {
  label: string
  tone: StatusTone
  icon: string
} {
  switch (status) {
    case 'in_progress':
      return {
        label: t('home.orchestration.boardStatus.in_progress'),
        tone: 'info',
        icon: 'i-ri-play-circle-line'
      }
    case 'blocked':
      return {
        label: t('home.orchestration.boardStatus.blocked'),
        tone: 'warning',
        icon: 'i-ri-alert-line'
      }
    case 'completed':
      return {
        label: t('home.orchestration.boardStatus.completed'),
        tone: 'success',
        icon: 'i-ri-checkbox-circle-line'
      }
    case 'cancelled':
      return {
        label: t('home.orchestration.boardStatus.cancelled'),
        tone: 'muted',
        icon: 'i-ri-close-circle-line'
      }
    default:
      return {
        label: t('home.orchestration.boardStatus.open'),
        tone: 'muted',
        icon: 'i-ri-radio-button-line'
      }
  }
}

function sessionArtifactIds(session: OrchestrationSessionSummary): string[] {
  const relatedTasks = tasksBySessionId.value.get(session.sessionId) ?? []
  const ids = new Set<string>()
  for (const task of relatedTasks) {
    for (const id of task.artifactIds) {
      if (id) ids.add(id)
    }
  }
  return [...ids]
}

function canHandoffSession(session: OrchestrationSessionSummary): boolean {
  return (
    isExternalCliProfile(session.executorProfileId) &&
    canLaunchProfileInHerdr(session.executorProfileId)
  )
}

function resolveCancelTaskId(session: OrchestrationSessionSummary): string | null {
  if (session.activeTaskId) return session.activeTaskId
  const relatedTasks = tasksBySessionId.value.get(session.sessionId) ?? []
  const active = relatedTasks.find(
    (task) =>
      task.status === 'dispatched' ||
      task.status === 'waiting_human' ||
      task.status === 'ready' ||
      task.status === 'pending'
  )
  return active?.id ?? null
}

function canCancelSession(session: OrchestrationSessionSummary): boolean {
  const cancelTaskId = resolveCancelTaskId(session)
  return (
    Boolean(cancelTaskId) &&
    (session.state === 'working' ||
      session.state === 'waiting_human' ||
      session.state === 'handed_off' ||
      session.state === 'idle')
  )
}

function canMergeBackSession(session: OrchestrationSessionSummary): boolean {
  return session.role !== 'lead' || Boolean(session.parentSessionId)
}

function toggleSteerComposer(sessionId: string): void {
  if (steeringSessionId.value === sessionId) {
    steeringSessionId.value = null
    steerDraft.value = ''
    return
  }
  steeringSessionId.value = sessionId
  steerDraft.value = ''
}

async function submitSteer(sessionId: string): Promise<void> {
  const message = steerDraft.value.trim()
  if (!message || steerSubmitting.value) return
  if (props.submitSteer) {
    steerSubmitting.value = true
    try {
      const ok = await props.submitSteer({ sessionId, message })
      if (ok && steeringSessionId.value === sessionId && steerDraft.value.trim() === message) {
        steeringSessionId.value = null
        steerDraft.value = ''
      }
    } finally {
      steerSubmitting.value = false
    }
    return
  }
  emit('steer', { sessionId, message })
  steeringSessionId.value = null
  steerDraft.value = ''
}

function handleMergeBack(session: OrchestrationSessionSummary): void {
  const targetSessionId = session.parentSessionId ?? props.activeConversationId ?? undefined
  emit('merge-back', {
    sourceSessionId: session.sessionId,
    ...(targetSessionId && targetSessionId !== session.sessionId ? { targetSessionId } : {})
  })
}

function handleMarkBoardDone(item: OrchestrationBoardItem): void {
  emit('update-board', {
    scopeId: item.scopeId,
    key: item.key,
    status: 'completed',
    summary: item.summary,
    claimRepoBranch: null
  })
}

async function openArtifactPreview(artifactId: string): Promise<void> {
  activeArtifactId.value = artifactId
  artifactDrawerOpen.value = true
  artifactError.value = null
  activeArtifact.value = null
  if (!props.readArtifact) {
    artifactError.value = t('home.orchestration.rail.artifactLoadError')
    return
  }
  const generation = ++artifactRequestGeneration
  artifactLoading.value = true
  try {
    const result = await props.readArtifact(artifactId)
    if (generation !== artifactRequestGeneration) return
    activeArtifact.value = result
  } catch (err) {
    if (generation !== artifactRequestGeneration) return
    artifactError.value =
      err instanceof Error && err.message.trim()
        ? err.message.trim()
        : t('home.orchestration.rail.artifactLoadError')
  } finally {
    if (generation === artifactRequestGeneration) {
      artifactLoading.value = false
    }
  }
}

const artifactDrawerTitle = computed(
  () => activeArtifact.value?.artifact.title || t('home.orchestration.rail.artifactPreviewTitle')
)

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`
}
</script>

<template>
  <aside
    v-show="open"
    class="HomeOrchestrationRail"
    data-testid="home-orchestration-rail"
    :aria-label="t('home.orchestration.rail.title')"
  >
    <header class="HomeOrchestrationRail-Header">
      <div class="HomeOrchestrationRail-Heading">
        <span class="i-ri-node-tree HomeOrchestrationRail-HeadingIcon" aria-hidden="true" />
        <h2 class="HomeOrchestrationRail-Title">{{ t('home.orchestration.rail.title') }}</h2>
      </div>
      <div class="HomeOrchestrationRail-HeaderActions">
        <button
          v-if="pendingInboxCount > 0"
          class="HomeOrchestrationRail-InboxChip"
          type="button"
          data-testid="rail-open-inbox-btn"
          @click="emit('open-inbox')"
        >
          <span class="i-ri-inbox-2-line" aria-hidden="true" />
          <span>{{ t('home.orchestration.rail.pendingInbox', { count: pendingInboxCount }) }}</span>
        </button>
        <button
          class="HomeOrchestrationRail-IconBtn"
          type="button"
          data-testid="rail-refresh-btn"
          :aria-label="t('home.orchestration.rail.refresh')"
          :title="t('home.orchestration.rail.refresh')"
          @click="emit('refresh')"
        >
          <span class="i-ri-refresh-line" aria-hidden="true" />
        </button>
        <button
          class="HomeOrchestrationRail-IconBtn"
          type="button"
          data-testid="rail-close-btn"
          :aria-label="t('home.orchestration.rail.close')"
          :title="t('home.orchestration.rail.close')"
          @click="emit('close')"
        >
          <span class="i-ri-close-line" aria-hidden="true" />
        </button>
      </div>
    </header>

    <div
      class="HomeOrchestrationRail-Tabs"
      role="tablist"
      :aria-label="t('home.orchestration.rail.title')"
    >
      <button
        class="HomeOrchestrationRail-Tab"
        :class="{ 'is-active': activeTab === 'sessions' }"
        type="button"
        role="tab"
        data-testid="rail-tab-sessions"
        :aria-selected="activeTab === 'sessions'"
        @click="activeTab = 'sessions'"
      >
        <span>{{ t('home.orchestration.rail.tabs.sessions') }}</span>
        <span class="HomeOrchestrationRail-TabCount">{{ sessions.length }}</span>
      </button>
      <button
        v-if="boardItems.length > 0"
        class="HomeOrchestrationRail-Tab"
        :class="{ 'is-active': activeTab === 'board' }"
        type="button"
        role="tab"
        data-testid="rail-tab-board"
        :aria-selected="activeTab === 'board'"
        @click="activeTab = 'board'"
      >
        <span>{{ t('home.orchestration.rail.tabs.board') }}</span>
        <span class="HomeOrchestrationRail-TabCount">{{ boardItems.length }}</span>
      </button>
    </div>

    <div class="HomeOrchestrationRail-Body">
      <div
        v-if="error"
        class="HomeOrchestrationRail-Error"
        role="alert"
        data-testid="rail-error-banner"
      >
        <span class="i-ri-error-warning-line HomeOrchestrationRail-ErrorIcon" aria-hidden="true" />
        <div class="HomeOrchestrationRail-ErrorCopy">
          <p class="HomeOrchestrationRail-ErrorTitle">
            {{ t('home.orchestration.rail.loadErrorTitle') }}
          </p>
          <p class="HomeOrchestrationRail-ErrorDetail">{{ error }}</p>
        </div>
        <TxButton size="sm" variant="ghost" @click="emit('refresh')">
          {{ t('home.orchestration.rail.retry') }}
        </TxButton>
      </div>

      <div
        v-if="isShowingSkeleton"
        class="HomeOrchestrationRail-Skeleton"
        data-testid="rail-loading-skeleton"
        aria-hidden="true"
      >
        <TxRowSkeleton :rows="3" leading description trailing separated />
        <div class="HomeOrchestrationRail-SkeletonBar">
          <TxSkeleton width="72%" :height="12" :radius="6" />
        </div>
      </div>

      <template v-else-if="activeTab === 'sessions'">
        <TxEmptyState
          v-if="sessions.length === 0"
          preset="empty"
          size="sm"
          data-testid="rail-empty-sessions"
          :title="t('home.orchestration.rail.emptySessionsTitle')"
          :description="t('home.orchestration.rail.emptySessionsDesc')"
        />

        <ul v-else class="HomeOrchestrationRail-List" data-testid="rail-sessions-list">
          <li
            v-for="session in sessions"
            :key="session.sessionId"
            class="HomeOrchestrationRail-Item"
            :class="{ 'is-current': session.sessionId === activeConversationId }"
            :data-testid="`rail-session-card-${session.sessionId}`"
          >
            <div class="HomeOrchestrationRail-ItemHead">
              <button
                class="HomeOrchestrationRail-SessionTitleBtn"
                type="button"
                @click="emit('open-session', session.sessionId)"
              >
                <span class="HomeOrchestrationRail-SessionTitle">{{ session.title }}</span>
              </button>
              <TxStatusBadge
                size="sm"
                :data-testid="`session-state-badge-${session.sessionId}`"
                :status="sessionStateMeta(session.state).tone"
                :icon="sessionStateMeta(session.state).icon"
                :text="sessionStateMeta(session.state).label"
              />
            </div>

            <div class="HomeOrchestrationRail-MetaRow">
              <TxTag size="sm" variant="plain" :label="roleLabel(session.role)" />
              <TxTag
                size="sm"
                variant="outline"
                color="var(--tx-color-primary)"
                :label="session.executorKind || session.executorProfileId"
              />
              <TxTag
                v-if="session.interactionMode === 'plan'"
                size="sm"
                variant="plain"
                color="var(--tx-color-warning)"
                :label="t('home.orchestration.badges.planMode')"
              />
              <TxTag
                v-if="session.pinned"
                size="sm"
                variant="plain"
                :label="t('home.orchestration.badges.pinned')"
              />
              <TxTag
                v-if="session.settled"
                size="sm"
                variant="plain"
                color="var(--tx-color-success)"
                :label="t('home.orchestration.badges.settled')"
              />
              <HomeWorktreeBadge
                v-if="session.worktreeBranch || session.worktreePath"
                :branch="session.worktreeBranch"
                :worktree-path="session.worktreePath"
                :worktree-id="session.worktreeId"
                compact
              />
            </div>

            <div
              v-if="sessionArtifactIds(session).length > 0"
              class="HomeOrchestrationRail-Artifacts"
            >
              <span class="HomeOrchestrationRail-SubLabel">
                {{ t('home.orchestration.rail.artifactsHeading') }}
              </span>
              <div class="HomeOrchestrationRail-ArtifactChips">
                <button
                  v-for="artifactId in sessionArtifactIds(session)"
                  :key="artifactId"
                  class="HomeOrchestrationRail-ArtifactBtn"
                  type="button"
                  :data-testid="`rail-artifact-btn-${artifactId}`"
                  @click="openArtifactPreview(artifactId)"
                >
                  <span class="i-ri-file-code-line" aria-hidden="true" />
                  <span>{{ artifactId }}</span>
                </button>
              </div>
            </div>

            <div class="HomeOrchestrationRail-Actions">
              <TxButton
                size="sm"
                variant="ghost"
                icon="i-ri-direction-line"
                :data-testid="`rail-steer-toggle-${session.sessionId}`"
                @click="toggleSteerComposer(session.sessionId)"
              >
                {{ t('home.orchestration.rail.actions.steer') }}
              </TxButton>

              <TxButton
                v-if="canHandoffSession(session)"
                size="sm"
                variant="ghost"
                icon="i-ri-terminal-box-line"
                :data-testid="`rail-handoff-btn-${session.sessionId}`"
                @click="emit('handoff-terminal', session)"
              >
                {{ t('home.orchestration.rail.actions.handoff') }}
              </TxButton>

              <TxButton
                v-if="session.worktreeId"
                size="sm"
                variant="ghost"
                icon="i-ri-file-diff-line"
                :data-testid="`rail-diff-btn-${session.sessionId}`"
                @click="emit('view-diff', session.sessionId)"
              >
                {{ t('home.orchestration.delegationCard.viewDiff') }}
              </TxButton>

              <TxButton
                v-if="canCancelSession(session) && resolveCancelTaskId(session)"
                size="sm"
                variant="danger"
                icon="i-ri-stop-circle-line"
                :data-testid="`rail-cancel-btn-${session.sessionId}`"
                @click="
                  emit('cancel-task', {
                    taskId: resolveCancelTaskId(session)!,
                    sessionId: session.sessionId
                  })
                "
              >
                {{ t('home.orchestration.rail.actions.cancelTask') }}
              </TxButton>

              <TxButton
                v-if="canMergeBackSession(session)"
                size="sm"
                variant="ghost"
                icon="i-ri-git-merge-line"
                :data-testid="`rail-merge-back-btn-${session.sessionId}`"
                @click="handleMergeBack(session)"
              >
                {{ t('home.orchestration.rail.actions.mergeBack') }}
              </TxButton>
            </div>

            <form
              v-if="steeringSessionId === session.sessionId"
              class="HomeOrchestrationRail-SteerForm"
              :data-testid="`rail-steer-form-${session.sessionId}`"
              @submit.prevent="submitSteer(session.sessionId)"
            >
              <TxInput
                v-model="steerDraft"
                :placeholder="t('home.orchestration.rail.actions.steerPlaceholder')"
                clearable
              />
              <div class="HomeOrchestrationRail-SteerActions">
                <TxButton
                  size="sm"
                  variant="ghost"
                  native-type="button"
                  @click="toggleSteerComposer(session.sessionId)"
                >
                  {{ t('home.orchestration.rail.actions.cancelSteer') }}
                </TxButton>
                <TxButton
                  size="sm"
                  variant="primary"
                  native-type="submit"
                  :loading="steerSubmitting"
                  :disabled="!steerDraft.trim() || steerSubmitting"
                  :data-testid="`rail-steer-submit-${session.sessionId}`"
                >
                  {{ t('home.orchestration.rail.actions.sendSteer') }}
                </TxButton>
              </div>
            </form>
          </li>
        </ul>
      </template>

      <template v-else>
        <TxEmptyState
          v-if="boardItems.length === 0"
          preset="empty"
          size="sm"
          data-testid="rail-empty-board"
          :title="t('home.orchestration.rail.emptyBoardTitle')"
          :description="t('home.orchestration.rail.emptyBoardDesc')"
        />

        <ul v-else class="HomeOrchestrationRail-List" data-testid="rail-board-list">
          <li
            v-for="item in boardItems"
            :key="`${item.scopeId}::${item.key}`"
            class="HomeOrchestrationRail-Item"
            :data-testid="`rail-board-card-${item.key}`"
          >
            <div class="HomeOrchestrationRail-ItemHead">
              <span class="HomeOrchestrationRail-BoardKey">{{ item.key }}</span>
              <TxStatusBadge
                size="sm"
                :status="boardStatusMeta(item.status).tone"
                :icon="boardStatusMeta(item.status).icon"
                :text="boardStatusMeta(item.status).label"
              />
            </div>

            <p class="HomeOrchestrationRail-BoardSummary">{{ item.summary }}</p>

            <div class="HomeOrchestrationRail-MetaRow">
              <HomeWorktreeBadge v-if="item.claimRepoBranch" :branch="item.claimRepoBranch" />
              <span v-if="item.ownerSessionId" class="HomeOrchestrationRail-Owner">
                {{ t('home.orchestration.rail.ownerLabel') }}: {{ item.ownerSessionId }}
              </span>
            </div>

            <div v-if="item.unblocks.length > 0" class="HomeOrchestrationRail-MetaRow">
              <span class="HomeOrchestrationRail-SubLabel">
                {{ t('home.orchestration.rail.unblocksLabel') }}
              </span>
              <TxTag
                v-for="target in item.unblocks"
                :key="target"
                size="sm"
                variant="plain"
                :label="target"
              />
            </div>

            <div v-if="item.artifactIds.length > 0" class="HomeOrchestrationRail-Artifacts">
              <div class="HomeOrchestrationRail-ArtifactChips">
                <button
                  v-for="artifactId in item.artifactIds"
                  :key="artifactId"
                  class="HomeOrchestrationRail-ArtifactBtn"
                  type="button"
                  :data-testid="`rail-board-artifact-btn-${artifactId}`"
                  @click="openArtifactPreview(artifactId)"
                >
                  <span class="i-ri-file-code-line" aria-hidden="true" />
                  <span>{{ artifactId }}</span>
                </button>
              </div>
            </div>

            <div
              v-if="item.status !== 'completed' && item.status !== 'cancelled'"
              class="HomeOrchestrationRail-Actions"
            >
              <TxButton
                size="sm"
                variant="ghost"
                icon="i-ri-check-line"
                :data-testid="`rail-board-complete-btn-${item.key}`"
                @click="handleMarkBoardDone(item)"
              >
                {{ t('home.orchestration.rail.actions.markCompleted') }}
              </TxButton>
            </div>
          </li>
        </ul>
      </template>
    </div>

    <TxDrawer
      v-model:visible="artifactDrawerOpen"
      direction="right"
      size="460px"
      :title="artifactDrawerTitle"
      :show-footer="false"
      data-testid="rail-artifact-drawer"
    >
      <div class="HomeOrchestrationRail-ArtifactDrawer">
        <div
          v-if="artifactLoading"
          class="HomeOrchestrationRail-ArtifactSkeleton"
          aria-hidden="true"
        >
          <TxSkeleton width="45%" :height="14" :radius="6" />
          <TxSkeleton :lines="6" :height="12" :radius="5" />
        </div>

        <div
          v-else-if="artifactError"
          class="HomeOrchestrationRail-Error"
          role="alert"
          data-testid="rail-artifact-error"
        >
          <span
            class="i-ri-error-warning-line HomeOrchestrationRail-ErrorIcon"
            aria-hidden="true"
          />
          <p class="HomeOrchestrationRail-ErrorDetail">{{ artifactError }}</p>
        </div>

        <template v-else-if="activeArtifact">
          <div class="HomeOrchestrationRail-ArtifactMeta">
            <TxTag size="sm" variant="soft" :label="activeArtifact.artifact.kind" />
            <span class="HomeOrchestrationRail-ArtifactMetaText">
              {{ formatByteSize(activeArtifact.artifact.byteSize) }}
            </span>
            <span class="HomeOrchestrationRail-ArtifactMetaText">
              {{ activeArtifactId }}
            </span>
          </div>

          <p v-if="activeArtifact.truncated" class="HomeOrchestrationRail-TruncatedNote">
            {{
              t('home.orchestration.rail.artifactTruncated', {
                shown: activeArtifact.content.length,
                total: activeArtifact.totalChars
              })
            }}
          </p>

          <pre
            class="HomeOrchestrationRail-ArtifactCode"
            data-testid="rail-artifact-content"
          ><code>{{ activeArtifact.content }}</code></pre>
        </template>
      </div>
    </TxDrawer>
  </aside>
</template>

<style lang="scss" scoped>
.HomeOrchestrationRail {
  display: flex;
  flex-direction: column;
  width: 344px;
  min-width: 280px;
  height: 100%;
  min-height: 0;
  border-left: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-bg-color-overlay);
  color: var(--tx-text-color-primary);
  box-sizing: border-box;
}

.HomeOrchestrationRail-Header {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
}

.HomeOrchestrationRail-Heading {
  display: inline-flex;
  gap: 8px;
  align-items: center;
  min-width: 0;
}

.HomeOrchestrationRail-HeadingIcon {
  display: inline-flex;
  flex: none;
  color: var(--tx-color-primary);
  font-size: 16px;
}

.HomeOrchestrationRail-Title {
  margin: 0;
  overflow: hidden;
  color: var(--tx-text-color-primary);
  font-size: 14px;
  font-weight: 600;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeOrchestrationRail-HeaderActions {
  display: inline-flex;
  flex: none;
  gap: 4px;
  align-items: center;
}

.HomeOrchestrationRail-InboxChip {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  border: 0;
  border-radius: 999px;
  background: var(--tx-color-warning-light-9);
  color: color-mix(in srgb, var(--tx-color-warning) 45%, var(--tx-text-color-primary));
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 1px;
  }
}

.HomeOrchestrationRail-IconBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--tx-text-color-regular);
  font-size: 15px;
  cursor: pointer;

  &:hover {
    background: var(--tx-fill-color-light);
    color: var(--tx-text-color-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: -2px;
  }
}

.HomeOrchestrationRail-Tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
}

.HomeOrchestrationRail-Tab {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  justify-content: center;
  height: 30px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--tx-text-color-regular);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;

  &:hover {
    background: var(--tx-fill-color-light);
    color: var(--tx-text-color-primary);
  }

  &.is-active {
    background: var(--tx-fill-color);
    color: var(--tx-text-color-primary);
    box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: -2px;
  }
}

.HomeOrchestrationRail-TabCount {
  padding: 0 5px;
  border-radius: 999px;
  background: var(--tx-fill-color-darker);
  color: var(--tx-text-color-secondary);
  font-size: 11px;
  line-height: 1.5;
}

.HomeOrchestrationRail-Body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  padding: 12px;
  overflow-y: auto;
}

.HomeOrchestrationRail-Skeleton {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.HomeOrchestrationRail-SkeletonBar {
  padding: 0 16px;
}

.HomeOrchestrationRail-Error {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--tx-color-danger-light-9);
  color: color-mix(in srgb, var(--tx-color-danger) 55%, var(--tx-text-color-primary));
}

.HomeOrchestrationRail-ErrorIcon {
  display: inline-flex;
  flex: none;
  margin-top: 2px;
  font-size: 15px;
}

.HomeOrchestrationRail-ErrorCopy {
  flex: 1 1 auto;
  min-width: 0;
}

.HomeOrchestrationRail-ErrorTitle {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.HomeOrchestrationRail-ErrorDetail {
  margin: 2px 0 0;
  color: var(--tx-text-color-regular);
  font-size: 12px;
  word-break: break-word;
}

.HomeOrchestrationRail-List {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.HomeOrchestrationRail-Item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--tx-bg-color);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);

  &.is-current {
    box-shadow: inset 0 0 0 1.5px var(--tx-color-primary);
  }
}

.HomeOrchestrationRail-ItemHead {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
}

.HomeOrchestrationRail-SessionTitleBtn {
  flex: 1 1 auto;
  min-width: 0;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--tx-text-color-primary);
  text-align: left;
  font-family: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;

  &:hover {
    color: var(--tx-color-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 2px;
    border-radius: 4px;
  }
}

.HomeOrchestrationRail-SessionTitle {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeOrchestrationRail-MetaRow {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-width: 0;
}

.HomeOrchestrationRail-BoardKey {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeOrchestrationRail-BoardSummary {
  margin: 0;
  color: var(--tx-text-color-regular);
  font-size: 13px;
  line-height: 1.45;
  text-wrap: pretty;
}

.HomeOrchestrationRail-Owner,
.HomeOrchestrationRail-SubLabel {
  color: var(--tx-text-color-secondary);
  font-size: 12px;
}

.HomeOrchestrationRail-Artifacts {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.HomeOrchestrationRail-ArtifactChips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}

.HomeOrchestrationRail-ArtifactBtn {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  max-width: 100%;
  height: 22px;
  padding: 0 7px;
  border: 0;
  border-radius: 6px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-regular);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  cursor: pointer;

  &:hover {
    background: var(--tx-fill-color);
    color: var(--tx-color-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 1px;
  }
}

.HomeOrchestrationRail-Actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.HomeOrchestrationRail-SteerForm {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--tx-border-color-lighter);
}

.HomeOrchestrationRail-SteerActions {
  display: flex;
  gap: 6px;
  justify-content: flex-end;
}

.HomeOrchestrationRail-ArtifactDrawer {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.HomeOrchestrationRail-ArtifactSkeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.HomeOrchestrationRail-ArtifactMeta {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.HomeOrchestrationRail-ArtifactMetaText {
  color: var(--tx-text-color-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
}

.HomeOrchestrationRail-TruncatedNote {
  margin: 0;
  padding: 6px 10px;
  border-radius: 8px;
  background: var(--tx-color-warning-light-9);
  color: color-mix(in srgb, var(--tx-color-warning) 45%, var(--tx-text-color-primary));
  font-size: 12px;
}

.HomeOrchestrationRail-ArtifactCode {
  margin: 0;
  padding: 12px;
  overflow: auto;
  border-radius: 10px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-primary);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
