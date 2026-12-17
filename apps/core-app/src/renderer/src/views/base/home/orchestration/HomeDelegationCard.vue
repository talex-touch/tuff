<script lang="ts" name="HomeDelegationCard" setup>
import type { StatusTone } from '@talex-touch/tuffex/status-badge'
import type {
  OrchestrationSessionState,
  OrchestrationSessionSummary,
  OrchestrationTaskRecord
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import HomeWorktreeBadge from './HomeWorktreeBadge.vue'

export interface HomeDelegationEntry {
  key: string
  taskId: string | null
  sessionId: string | null
  title: string
  executorLabel: string
  state: OrchestrationSessionState
  summary: string | null
  worktreeId: string | null
  worktreeBranch: string | null
  worktreePath: string | null
  canCancel: boolean
}

const props = withDefaults(
  defineProps<{
    tasks: readonly OrchestrationTaskRecord[]
    sessions: readonly OrchestrationSessionSummary[]
    pendingInboxCount?: number
  }>(),
  {
    pendingInboxCount: 0
  }
)

const emit = defineEmits<{
  (event: 'open-session', sessionId: string): void
  (event: 'view-diff', sessionId: string): void
  (event: 'cancel-task', payload: { taskId: string; sessionId?: string | null }): void
  (event: 'open-inbox'): void
}>()

const { t } = useI18n()
const expanded = ref(true)

function mapTaskStatusToState(
  task: OrchestrationTaskRecord,
  session?: OrchestrationSessionSummary
): OrchestrationSessionState {
  if (session?.state === 'handed_off') return 'handed_off'
  switch (task.status) {
    case 'dispatched':
    case 'ready':
    case 'pending':
      return 'working'
    case 'waiting_human':
      return 'waiting_human'
    case 'completed':
      return 'completed'
    case 'failed':
      return 'failed'
    case 'cancelled':
      return 'cancelled'
  }
}

const entries = computed<HomeDelegationEntry[]>(() => {
  const sessionsById = new Map(props.sessions.map((session) => [session.sessionId, session]))
  const consumedSessionIds = new Set<string>()
  const list: HomeDelegationEntry[] = []

  for (const task of props.tasks) {
    const childSession = task.childSessionId ? sessionsById.get(task.childSessionId) : undefined
    if (childSession) consumedSessionIds.add(childSession.sessionId)
    const state = mapTaskStatusToState(task, childSession)
    const canCancel =
      task.status === 'pending' ||
      task.status === 'ready' ||
      task.status === 'dispatched' ||
      task.status === 'waiting_human'
    list.push({
      key: `task:${task.id}`,
      taskId: task.id,
      sessionId: task.childSessionId,
      title: childSession?.title || task.objective,
      executorLabel: childSession?.executorKind || task.executorProfileId,
      state,
      summary: task.summary,
      worktreeId: childSession?.worktreeId ?? null,
      worktreeBranch: childSession?.worktreeBranch ?? null,
      worktreePath: childSession?.worktreePath ?? null,
      canCancel
    })
  }

  for (const session of props.sessions) {
    if (consumedSessionIds.has(session.sessionId)) continue
    list.push({
      key: `session:${session.sessionId}`,
      taskId: session.activeTaskId,
      sessionId: session.sessionId,
      title: session.title,
      executorLabel: session.executorKind || session.executorProfileId,
      state: session.state,
      summary: null,
      worktreeId: session.worktreeId,
      worktreeBranch: session.worktreeBranch,
      worktreePath: session.worktreePath,
      canCancel: Boolean(
        session.activeTaskId &&
        (session.state === 'working' ||
          session.state === 'waiting_human' ||
          session.state === 'idle')
      )
    })
  }

  return list
})

const activeCount = computed(
  () =>
    entries.value.filter(
      (entry) =>
        entry.state === 'working' || entry.state === 'waiting_human' || entry.state === 'handed_off'
    ).length
)

const completedCount = computed(
  () => entries.value.filter((entry) => entry.state === 'completed').length
)

function stateMeta(state: OrchestrationSessionState): {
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
</script>

<template>
  <section
    v-if="entries.length > 0"
    class="HomeDelegationCard"
    data-testid="home-delegation-card"
    :aria-label="t('home.orchestration.delegationCard.title')"
  >
    <header class="HomeDelegationCard-Header">
      <button
        class="HomeDelegationCard-Toggle"
        type="button"
        data-testid="delegation-card-toggle"
        :aria-expanded="expanded"
        @click="expanded = !expanded"
      >
        <span
          class="HomeDelegationCard-Chevron"
          :class="expanded ? 'i-ri-arrow-down-s-line' : 'i-ri-arrow-right-s-line'"
          aria-hidden="true"
        />
        <span class="HomeDelegationCard-Title">
          {{ t('home.orchestration.delegationCard.title') }}
        </span>
        <span class="HomeDelegationCard-Summary">
          {{
            t('home.orchestration.delegationCard.counts', {
              total: entries.length,
              active: activeCount,
              completed: completedCount
            })
          }}
        </span>
      </button>

      <div class="HomeDelegationCard-HeaderActions">
        <TxButton
          v-if="pendingInboxCount > 0"
          size="sm"
          variant="warning"
          icon="i-ri-inbox-2-line"
          data-testid="delegation-card-inbox-btn"
          @click="emit('open-inbox')"
        >
          {{ t('home.orchestration.delegationCard.pendingConfirm', { count: pendingInboxCount }) }}
        </TxButton>
      </div>
    </header>

    <ul v-show="expanded" class="HomeDelegationCard-List" data-testid="delegation-card-list">
      <li
        v-for="entry in entries"
        :key="entry.key"
        class="HomeDelegationCard-Row"
        :data-testid="`delegation-row-${entry.taskId || entry.sessionId}`"
      >
        <div class="HomeDelegationCard-RowMain">
          <div class="HomeDelegationCard-RowTop">
            <button
              v-if="entry.sessionId"
              class="HomeDelegationCard-RowTitleBtn"
              type="button"
              :data-testid="`delegation-open-${entry.sessionId}`"
              @click="emit('open-session', entry.sessionId)"
            >
              <span class="HomeDelegationCard-RowTitle">{{ entry.title }}</span>
            </button>
            <span v-else class="HomeDelegationCard-RowTitle">{{ entry.title }}</span>

            <span class="HomeDelegationCard-Executor">{{ entry.executorLabel }}</span>

            <TxStatusBadge
              size="sm"
              :status="stateMeta(entry.state).tone"
              :icon="stateMeta(entry.state).icon"
              :text="stateMeta(entry.state).label"
            />
          </div>

          <p v-if="entry.summary" class="HomeDelegationCard-RowSummary">
            {{ entry.summary }}
          </p>

          <div v-if="entry.worktreeBranch || entry.worktreePath" class="HomeDelegationCard-RowMeta">
            <HomeWorktreeBadge
              :branch="entry.worktreeBranch"
              :worktree-path="entry.worktreePath"
              :worktree-id="entry.worktreeId"
              compact
            />
          </div>
        </div>

        <div class="HomeDelegationCard-RowActions">
          <TxButton
            v-if="entry.sessionId && entry.worktreeId"
            size="sm"
            variant="ghost"
            icon="i-ri-file-diff-line"
            :data-testid="`delegation-diff-${entry.sessionId}`"
            @click="emit('view-diff', entry.sessionId)"
          >
            {{ t('home.orchestration.delegationCard.viewDiff') }}
          </TxButton>

          <TxButton
            v-if="entry.sessionId"
            size="sm"
            variant="ghost"
            icon="i-ri-arrow-right-up-line"
            @click="emit('open-session', entry.sessionId)"
          >
            {{ t('home.orchestration.delegationCard.openThread') }}
          </TxButton>

          <TxButton
            v-if="entry.canCancel && entry.taskId"
            size="sm"
            variant="danger"
            icon="i-ri-stop-circle-line"
            :data-testid="`delegation-cancel-${entry.taskId}`"
            @click="emit('cancel-task', { taskId: entry.taskId, sessionId: entry.sessionId })"
          >
            {{ t('home.orchestration.rail.actions.cancelTask') }}
          </TxButton>
        </div>
      </li>
    </ul>
  </section>
</template>

<style lang="scss" scoped>
.HomeDelegationCard {
  width: var(--home-chat-lane-width, 100%);
  max-width: 100%;
  min-width: 0;
  border-radius: 12px;
  background: var(--tx-bg-color-overlay);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  box-sizing: border-box;
  overflow: hidden;
}

.HomeDelegationCard-Header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
}

.HomeDelegationCard-Toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 2px 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--tx-text-color-primary);
  cursor: pointer;

  &:hover {
    background: var(--tx-fill-color-light);
  }
}

.HomeDelegationCard-Chevron {
  display: inline-flex;
  flex: none;
  font-size: 14px;
  color: var(--tx-text-color-secondary);
}

.HomeDelegationCard-Title {
  font-size: 13px;
  font-weight: 600;
  white-space: nowrap;
}

.HomeDelegationCard-Summary {
  font-size: 12px;
  color: var(--tx-text-color-secondary);
  white-space: nowrap;
}

.HomeDelegationCard-HeaderActions {
  display: inline-flex;
  flex: none;
  align-items: center;
  gap: 6px;
}

.HomeDelegationCard-List {
  list-style: none;
  margin: 0;
  padding: 0 10px 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.HomeDelegationCard-Row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 6px 10px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--tx-fill-color-lighter);
}

.HomeDelegationCard-RowMain {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex: 1 1 240px;
  min-width: 0;
}

.HomeDelegationCard-RowTop {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.HomeDelegationCard-RowTitleBtn {
  padding: 0;
  border: none;
  background: transparent;
  color: var(--tx-text-color-primary);
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  min-width: 0;
  max-width: 100%;

  &:hover {
    color: var(--tx-color-primary);
  }
}

.HomeDelegationCard-RowTitle {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 13px;
  font-weight: 500;
  color: inherit;
}

.HomeDelegationCard-Executor {
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-secondary);
  font-size: 11px;
  line-height: 1.4;
  white-space: nowrap;
}

.HomeDelegationCard-RowSummary {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--tx-text-color-secondary);
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}

.HomeDelegationCard-RowMeta {
  display: flex;
  align-items: center;
  gap: 6px;
}

.HomeDelegationCard-RowActions {
  display: inline-flex;
  flex: none;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}
</style>
