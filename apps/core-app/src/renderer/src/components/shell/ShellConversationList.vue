<script lang="ts" name="ShellConversationList" setup>
import type {
  LocalAiCliProviderId,
  LocalAiCliSessionSummary
} from '@talex-touch/utils/transport/events/local-ai-cli'
import type { ProjectRecord } from '@talex-touch/utils/transport/sdk/domains/project'
import type { ConversationRecord } from '@talex-touch/utils/transport/sdk/domains/conversation'
import type {
  OrchestrationSessionState,
  OrchestrationSessionSummary
} from '@talex-touch/utils/types/session-orchestration'
import { TxEdgeFadeMask } from '@talex-touch/tuffex/edge-fade-mask'
import { TxPopover } from '@talex-touch/tuffex/popover'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { appSettingOriginData } from '@talex-touch/utils/common/storage/entity/app-settings'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { createAgentWorkspaceSdk } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { createLocalAiCliSdk } from '@talex-touch/utils/transport/sdk/domains/local-ai-cli'
import { createSessionOrchestrationSdk } from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import { useShellSidebar } from '~/modules/layout/useShellSidebar'
import { appSetting } from '~/modules/storage/app-storage'
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { isBetaFeatureEnabled } from '../../../../shared/beta-features'
import { omniPanelShowEvent } from '../../../../shared/events/omni-panel'
import { projectConversationGroups } from '~/modules/conversation/conversation-project-groups'
import { continueLocalAiSession } from '~/modules/conversation/local-ai-session-entry'
import { useConversationEntry } from '~/modules/conversation/useConversationEntry'
import { useConversationHistory } from '~/modules/conversation/useConversationHistory'
import { blankConversationOwner, useProjectFolders } from '~/modules/layout/useProjectFolders'
import { closeConversationTabEverywhere } from '~/modules/layout/useShellWorkspaceTabs'
import { vTdsLiveAnimation } from '~/modules/style/live-animation-clock'
import { useProjectStore } from '~/stores/projects'
import MetaHintBadge from './MetaHintBadge.vue'
import ShellHerdrSpace from './ShellHerdrSpace.vue'
import ShellProjectFolder from './ShellProjectFolder.vue'
import ShellTemporarySpace from './ShellTemporarySpace.vue'
import { useConversationActivity } from './useConversationActivity'
import { useConversationMru } from './useConversationMru'

const i18n = useI18n()
const { t, locale } = i18n
const {
  loadingConversationIds,
  runningConversationIds,
  runningCount,
  unreadIds,
  unreadCount,
  isConversationLoading,
  isConversationUnread,
  markConversationRead,
  markAllConversationsRead,
  pruneUnreadConversations,
  syncConversationLoadingSnapshot
} = useConversationActivity()
const conversationMru = useConversationMru()

function safeLabel(key: string, fallback: string, params?: Record<string, unknown>): string {
  if (typeof i18n.te === 'function' && i18n.te(key)) {
    return params ? t(key, params) : t(key)
  }
  return fallback
}
/**
 * The skeleton's folder-name bars, one per row. In pixels because a percentage has nothing to resolve
 * against in a content-sized box; at the narrowest sidebar the widest still stops short of the ⋯.
 */
const SKELETON_NAME_WIDTHS = [96, 72, 108] as const
const route = useRoute()
const router = useRouter()
const transport = useTuffTransport()
const history = useConversationHistory()
const projectStore = useProjectStore()
const workspaceSdk = createAgentWorkspaceSdk(transport)
const localAiCliSdk = createLocalAiCliSdk(transport)
const { enterConversation, enterPickedProjectConversation } = useConversationEntry()
const { projects, localAiSessions, activeProjectId } = storeToRefs(projectStore)
const folders = useProjectFolders({
  activeProjectId: () => projectStore.activeProjectId,
  projects: () => projectStore.projects
})
const { collapsed } = useShellSidebar()
const archivedOpen = ref(false)
const temporaryExpanded = ref(true)
const renamingProjectId = ref<string | null>(null)
const discoveringProjectId = ref<string | null>(null)
/**
 * Whether the first load has settled. Until it has, an empty list means "not known yet" rather than
 * "none", and the Projects section's empty state would flash in ahead of the real folders.
 */
const loaded = ref(false)

onMounted(() => {
  void Promise.all([history.refresh(), projectStore.initialize()]).finally(() => {
    loaded.value = true
  })
})

const sessionOrchestrationEnabled = computed(() =>
  isBetaFeatureEnabled(appSetting, 'sessionOrchestration')
)
const orchestrationSessions = ref<OrchestrationSessionSummary[]>([])
let disposeOrchestrationPush: (() => void) | null = null

function stopOrchestrationTreeSync(): void {
  if (disposeOrchestrationPush) {
    disposeOrchestrationPush()
    disposeOrchestrationPush = null
  }
  orchestrationSessions.value = []
}

watch(
  sessionOrchestrationEnabled,
  (enabled) => {
    stopOrchestrationTreeSync()
    if (!enabled) return
    const sdk = createSessionOrchestrationSdk(transport)
    disposeOrchestrationPush = sdk.onSessionUpdated((payload) => {
      const next = payload.session
      if (!next?.sessionId) return
      if (payload.reason === 'removed') {
        orchestrationSessions.value = orchestrationSessions.value.filter(
          (entry) => entry.sessionId !== next.sessionId
        )
        return
      }
      const idx = orchestrationSessions.value.findIndex(
        (entry) => entry.sessionId === next.sessionId
      )
      if (idx >= 0) {
        const copy = [...orchestrationSessions.value]
        copy.splice(idx, 1, next)
        orchestrationSessions.value = copy
      } else {
        orchestrationSessions.value = [next, ...orchestrationSessions.value]
      }
    })
    void sdk
      .listSessions()
      .then((res) => {
        if (!sessionOrchestrationEnabled.value) return
        orchestrationSessions.value = res.sessions ?? []
      })
      .catch(() => undefined)
  },
  { immediate: true }
)

onBeforeUnmount(stopOrchestrationTreeSync)

const groups = computed(() => {
  if (!sessionOrchestrationEnabled.value || orchestrationSessions.value.length === 0) {
    return projectConversationGroups(
      projects.value,
      history.conversations.value,
      localAiSessions.value
    )
  }
  const parentByConversationId = new Map<string, string>()
  const stateByConversationId = new Map<string, OrchestrationSessionState>()
  for (const session of orchestrationSessions.value) {
    if (session.parentSessionId) {
      parentByConversationId.set(session.sessionId, session.parentSessionId)
    }
    stateByConversationId.set(session.sessionId, session.state)
  }
  return projectConversationGroups(
    projects.value,
    history.conversations.value,
    localAiSessions.value,
    { parentByConversationId, stateByConversationId }
  )
})
/** Project names by id, so a row's info dialog can name its project instead of showing an id. */
const projectNames = computed(() => {
  const names: Record<string, string> = {}
  for (const project of projects.value) names[project.id] = project.name
  return names
})
const activeId = computed(() => (typeof route.params.id === 'string' ? route.params.id : null))
/** The folder row that is current: the one owning the blank conversation on screen, if any. */
const currentProjectId = computed(
  () => blankConversationOwner(route.path, activeProjectId.value) ?? null
)
const isTemporaryCurrent = computed(
  () => blankConversationOwner(route.path, activeProjectId.value) === null
)
const temporaryNoticeRead = computed(
  () =>
    (appSetting.shell as { temporaryNoticeRead?: unknown } | undefined)?.temporaryNoticeRead ===
    true
)
const herdrEnabled = computed(() => isBetaFeatureEnabled(appSetting, 'herdrRuntime'))
const showSkeleton = computed(
  () => !loaded.value && history.conversations.value.length === 0 && projects.value.length === 0
)

watch(
  activeId,
  (id) => {
    if (!id) return
    conversationMru.recordVisit(id)
    markConversationRead(id)
    if (
      groups.value.home.rows.some(
        (row) => row.kind === 'conversation' && row.conversation.id === id
      )
    ) {
      temporaryExpanded.value = true
    }
  },
  { immediate: true }
)

watch(
  loadingConversationIds,
  (next) => {
    syncConversationLoadingSnapshot(next, activeId.value)
  },
  { immediate: true }
)

watch([loaded, () => history.conversations.value], ([isLoaded, conversations]) => {
  if (!isLoaded) return
  const validIds = new Set(conversations.map((item) => item.id))
  conversationMru.prune(validIds)
  pruneUnreadConversations(validIds)
})

const conversationTitleById = computed(() => {
  const map = new Map<string, string>()
  for (const item of history.conversations.value) {
    map.set(item.id, item.title || t('shell.history.untitled'))
  }
  return map
})

const unreadItems = computed(() =>
  unreadIds.value.map((id) => ({
    id,
    title: conversationTitleById.value.get(id) ?? t('shell.history.untitled')
  }))
)

const hasActivitySummary = computed(() => runningCount.value > 0 || unreadCount.value > 0)

const runningLabel = computed(() =>
  safeLabel('shell.history.runningCount', `${runningCount.value} running`, {
    count: runningCount.value
  })
)

const unreadLabel = computed(() =>
  safeLabel('shell.history.unreadCount', `${unreadCount.value} unread`, {
    count: unreadCount.value
  })
)

const unreadStatusLabel = computed(() => safeLabel('shell.history.unread', 'Unread'))

const markAllReadLabel = computed(() => safeLabel('shell.history.markAllRead', 'Mark all read'))

function enterTemporarySpace(): void {
  temporaryExpanded.value = true
  enterConversation(null)
}

function markTemporaryNoticeRead(): void {
  if (!appSetting.shell || typeof appSetting.shell !== 'object') {
    appSetting.shell = { ...appSettingOriginData.shell, temporaryNoticeRead: true }
    return
  }
  appSetting.shell.temporaryNoticeRead = true
}

function openConversation(id: string): void {
  markConversationRead(id)
  if (activeId.value === id) return
  void router.push(`/home/c/${id}`)
}

function openNextRunningConversation(): void {
  const ids = runningConversationIds.value
  if (ids.length === 0) return
  const currentIndex = activeId.value ? ids.indexOf(activeId.value) : -1
  const nextId = currentIndex >= 0 ? ids[(currentIndex + 1) % ids.length] : ids[0]
  if (nextId) openConversation(nextId)
}

function openNextUnreadConversation(): void {
  const nextId = unreadIds.value[0]
  if (nextId) openConversation(nextId)
}

function markAllRead(): void {
  markAllConversationsRead()
}

async function removeConversation(id: string): Promise<void> {
  const wasActive = activeId.value === id
  try {
    await history.remove(id)
  } catch {
    return
  }
  conversationMru.remove(id)
  markConversationRead(id)
  closeConversationTabEverywhere(id)
  if (wasActive) await router.push('/home')
}

async function renameConversation(id: string, title: string): Promise<void> {
  try {
    await history.rename(id, title)
  } catch {
    toast.error(t('shell.history.renameFailed'))
  }
}

/**
 * A conversation's copy is a fork of the whole thread, not a duplicated row: Main clones the
 * messages, attachments and file-review evidence, and answers with the child's own state. Refused
 * while a turn is still running — Main's `WORKSPACE_FORK_BUSY` — so the copy cannot capture a
 * half-written reply.
 */
async function copyConversation(conversation: ConversationRecord): Promise<void> {
  if (isConversationLoading(conversation.id)) {
    toast.info(t('shell.history.copyBusy'))
    return
  }
  try {
    const child = await workspaceSdk.fork({ conversationId: conversation.id })
    await history.refresh()
    toast.success(
      t('shell.history.copied', { title: conversation.title || t('shell.history.untitled') }),
      { description: child.conversationId }
    )
  } catch (error) {
    const busy = error instanceof Error && error.message.includes('WORKSPACE_FORK_BUSY')
    toast.error(busy ? t('shell.history.copyBusy') : t('shell.history.copyFailed'))
  }
}

/**
 * Reveals the local agent's own session file for this conversation, when it has one. A thread
 * written by Tuff alone lives in SQLite and has no file on disk, so that case says so rather than
 * opening an unrelated folder.
 */
async function openConversationFile(conversation: ConversationRecord): Promise<void> {
  try {
    const pointer = await localAiCliSdk.session.revealFile(conversation.id)
    if (!pointer.revealed) toast.error(t('shell.history.openFileFailed'))
  } catch {
    toast.error(t('shell.history.openFileFailed'))
  }
}

/** Opens the project in the omni panel's local agent view with the agent the menu picked chosen. */
async function openProjectAgent(projectId: string, provider: LocalAiCliProviderId): Promise<void> {
  await transport.send(omniPanelShowEvent, {
    captureSelection: false,
    source: 'project-local-ai',
    localAi: { projectId, provider }
  })
}

/** Shared with Home's 「为你准备」 card, which resumes the same sessions from the blank state. */
async function continueSession(session: LocalAiCliSessionSummary): Promise<void> {
  await continueLocalAiSession(transport, session)
}

function beginRename(project: ProjectRecord): void {
  renamingProjectId.value = project.id
}

function cancelRename(): void {
  renamingProjectId.value = null
}

async function saveRename(project: ProjectRecord, name: string): Promise<void> {
  try {
    await projectStore.rename(project.id, name)
    cancelRename()
  } catch {
    toast.error(t('shell.projects.renameFailed'))
  }
}

async function togglePinned(project: ProjectRecord): Promise<void> {
  try {
    await projectStore.setPinned(project.id, !project.pinned)
  } catch {
    toast.error(t('shell.projects.actionFailed'))
  }
}

async function toggleArchived(project: ProjectRecord): Promise<void> {
  try {
    await projectStore.setArchived(project.id, !project.archived)
  } catch {
    toast.error(t('shell.projects.actionFailed'))
  }
}

async function discoverSessions(project: ProjectRecord): Promise<void> {
  if (discoveringProjectId.value) return
  discoveringProjectId.value = project.id
  try {
    const result = await projectStore.discoverSessions(project.id)
    if (result.incomplete) {
      toast.warning(t('shell.projects.discoveryPartial', { count: result.discovered }))
    } else if (result.discovered > 0) {
      toast.success(t('shell.projects.discoveryComplete', { count: result.discovered }))
    } else {
      toast.info(t('shell.projects.discoveryEmpty'))
    }
  } catch {
    toast.error(t('shell.projects.discoveryFailed'))
  } finally {
    discoveringProjectId.value = null
  }
}

async function forgetSession(sessionRef: string): Promise<void> {
  try {
    await projectStore.forgetSession(sessionRef)
  } catch (error) {
    const message =
      error instanceof Error && error.message.includes('NATIVE_SESSION_BUSY')
        ? t('shell.projects.sessionBusy')
        : t('shell.projects.actionFailed')
    toast.error(message)
  }
}
interface RailConversationRow {
  key: string
  kind: 'conversation' | 'session'
  id?: string
  title: string
  projectName?: string
  updatedAt: number
  session?: LocalAiCliSessionSummary
}

const railRows = computed<RailConversationRow[]>(() => {
  const list: RailConversationRow[] = []

  for (const group of groups.value.active) {
    for (const row of group.rows) {
      if (row.kind === 'conversation') {
        list.push({
          key: row.key,
          kind: 'conversation',
          id: row.conversation.id,
          title: row.conversation.title || t('shell.history.untitled'),
          projectName: group.project?.name,
          updatedAt: row.updatedAt
        })
      } else {
        list.push({
          key: row.key,
          kind: 'session',
          title: row.session.title || row.session.provider || t('shell.projects.untitledSession'),
          projectName: group.project?.name,
          updatedAt: row.updatedAt,
          session: row.session
        })
      }
    }
  }

  for (const row of groups.value.home.rows) {
    if (row.kind === 'conversation') {
      list.push({
        key: row.key,
        kind: 'conversation',
        id: row.conversation.id,
        title: row.conversation.title || t('shell.history.untitled'),
        updatedAt: row.updatedAt
      })
    } else {
      list.push({
        key: row.key,
        kind: 'session',
        title: row.session.title || row.session.provider || t('shell.projects.untitledSession'),
        updatedAt: row.updatedAt,
        session: row.session
      })
    }
  }

  return list.sort((a, b) => b.updatedAt - a.updatedAt)
})

function shortTitle(title: string): string {
  const trimmed = title.trim()
  if (!trimmed) return t('shell.projects.railUntitled')

  const emojiMatch = /^\p{Extended_Pictographic}/u.exec(trimmed)
  if (emojiMatch) return emojiMatch[0]

  const isCjk = /[\u4e00-\u9fa5\u3040-\u30ff\u3400-\u4dbf]/.test(trimmed)
  if (isCjk) {
    return trimmed.slice(0, 2)
  }

  return trimmed.slice(0, 3)
}

function formatRowTime(timestamp?: number): string {
  if (!timestamp) return ''
  const date = new Date(timestamp)
  const now = new Date()
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate()
  if (isToday) {
    return date.toLocaleTimeString(locale.value, { hour: '2-digit', minute: '2-digit' })
  }
  return date.toLocaleDateString(locale.value, { month: 'numeric', day: 'numeric' })
}

function onRailRowClick(row: RailConversationRow): void {
  if (row.kind === 'conversation' && row.id) {
    openConversation(row.id)
  } else if (row.kind === 'session' && row.session) {
    void continueSession(row.session)
  }
}
</script>

<template>
  <nav class="ShellConversationList" :aria-label="t('shell.history.label')">
    <TxEdgeFadeMask class="ShellConversationList-Fade" :size="24" :disabled="collapsed">
      <!--
        Built from the loaded Projects section's own boxes — its section, its header, rows on the shared
        row metrics with a square in the icon column and a bar in the name column, on a line of the
        name's type — so each placeholder sits where the real title and folders land and nothing moves
        when the data arrives.
      -->
      <div
        v-if="showSkeleton"
        class="ShellConversationList-Section ShellConversationList-Skeleton"
        aria-hidden="true"
      >
        <template v-if="collapsed">
          <TxSkeleton v-for="i in 3" :key="i" :width="38" :height="32" :radius="6" />
        </template>
        <template v-else>
          <div class="ShellConversationList-SectionHeader">
            <TxSkeleton :width="56" :height="9" :radius="3" />
          </div>
          <div
            v-for="width in SKELETON_NAME_WIDTHS"
            :key="width"
            class="ShellConversationList-SkeletonRow"
          >
            <TxSkeleton width="var(--shell-row-icon)" height="var(--shell-row-icon)" :radius="4" />
            <div class="ShellConversationList-SkeletonName">
              <TxSkeleton :width="width" :height="10" :radius="3" />
            </div>
          </div>
        </template>
      </div>

      <!-- Rail mode: compact buttons with hover popover -->
      <div v-else-if="collapsed" class="ShellConversationList-RailList">
        <div
          v-if="hasActivitySummary"
          class="ShellConversationList-RailActivity"
          data-testid="shell-rail-activity"
        >
          <button
            v-if="runningCount > 0"
            type="button"
            class="ShellConversationList-RailActivityBadge is-running"
            data-testid="shell-running-badge"
            :title="runningLabel"
            :aria-label="runningLabel"
            @click="openNextRunningConversation"
          >
            <span
              v-tds-live-animation="'breathe'"
              class="ShellConversationList-LiveDot"
              aria-hidden="true"
            />
            <span>{{ runningCount }}</span>
          </button>
          <button
            v-if="unreadCount > 0"
            type="button"
            class="ShellConversationList-RailActivityBadge is-unread"
            data-testid="shell-mark-all-read"
            :title="markAllReadLabel"
            :aria-label="markAllReadLabel"
            @click="markAllRead"
          >
            <span class="ShellConversationList-UnreadDot" aria-hidden="true" />
            <span>{{ unreadCount }}</span>
          </button>
        </div>
        <TxPopover
          v-for="row in railRows"
          :key="row.key"
          trigger="hover"
          placement="right"
          :offset="10"
          :open-delay="100"
          :close-delay="80"
          panel-shadow="soft"
        >
          <template #reference>
            <button
              class="ShellConversationList-RailItem"
              :class="{
                active: row.kind === 'conversation' && row.id === activeId,
                'is-loading': Boolean(row.id && isConversationLoading(row.id)),
                'is-unread': Boolean(
                  row.id && isConversationUnread(row.id) && !isConversationLoading(row.id)
                )
              }"
              type="button"
              :aria-label="row.title"
              @click="onRailRowClick(row)"
            >
              <span class="ShellConversationList-RailShortTitle">{{ shortTitle(row.title) }}</span>
              <Transition name="shell-rail-dot">
                <span
                  v-if="row.id && isConversationLoading(row.id)"
                  v-tds-live-animation="'breathe'"
                  class="ShellConversationList-RailLoadingDot"
                  aria-hidden="true"
                />
                <span
                  v-else-if="row.id && isConversationUnread(row.id)"
                  class="ShellConversationList-RailUnreadDot"
                  data-testid="shell-rail-unread-dot"
                  aria-hidden="true"
                />
              </Transition>
            </button>
          </template>

          <div class="ShellConversationList-RailPopover">
            <div class="ShellConversationList-RailPopoverHeader">
              <span class="ShellConversationList-RailPopoverTitle">{{ row.title }}</span>
              <span
                v-if="row.id && isConversationLoading(row.id)"
                class="ShellConversationList-RailPopoverLoading"
              >
                {{ t('shell.history.loading') }}
              </span>
              <span
                v-else-if="row.id && isConversationUnread(row.id)"
                class="ShellConversationList-RailPopoverUnread"
              >
                {{ unreadStatusLabel }}
              </span>
              <button
                v-if="row.kind === 'conversation' && row.id"
                class="ShellConversationList-RailPopoverDelete"
                :title="t('shell.history.delete')"
                :aria-label="t('shell.history.delete')"
                @click.stop="removeConversation(row.id)"
              >
                <span class="i-ri-delete-bin-6-line" />
              </button>
            </div>
            <div
              v-if="row.projectName || formatRowTime(row.updatedAt)"
              class="ShellConversationList-RailPopoverMeta"
            >
              <span v-if="row.projectName" class="ShellConversationList-RailPopoverProject">
                <i class="i-ri-folder-2-line" />
                {{ row.projectName }}
              </span>
              <span
                v-if="formatRowTime(row.updatedAt)"
                class="ShellConversationList-RailPopoverTime"
              >
                {{ formatRowTime(row.updatedAt) }}
              </span>
            </div>
          </div>
        </TxPopover>
        <ShellHerdrSpace v-if="herdrEnabled" />
      </div>

      <template v-else>
        <!-- Always present, even with no projects: + starts a chat, folder-add opens a space. -->
        <section class="ShellConversationList-Section ShellConversationList-Section--spaces">
          <div class="ShellConversationList-SectionHeader">
            <span class="ShellConversationList-SectionTitle">{{ t('shell.spaces.title') }}</span>
            <MetaHintBadge command="new-chat" />
            <button
              class="ShellConversationList-SectionAction ShellConversationList-SectionAction--reveal"
              type="button"
              :title="t('shell.newChat')"
              :aria-label="t('shell.newChat')"
              @click="enterTemporarySpace"
            >
              <span class="i-ri-add-line" />
            </button>
            <MetaHintBadge command="new-project" />
            <button
              class="ShellConversationList-SectionAction"
              type="button"
              :title="t('shell.newProject')"
              :aria-label="t('shell.newProject')"
              @click="enterPickedProjectConversation"
            >
              <span class="i-ri-folder-add-line" />
            </button>
          </div>

          <div
            v-if="hasActivitySummary"
            class="ShellConversationList-ActivityBar"
            data-testid="shell-activity-bar"
          >
            <div class="ShellConversationList-ActivitySummary">
              <button
                v-if="runningCount > 0"
                type="button"
                class="ShellConversationList-RunningBadge"
                data-testid="shell-running-badge"
                :title="runningLabel"
                :aria-label="runningLabel"
                @click="openNextRunningConversation"
              >
                <span
                  v-tds-live-animation="'breathe'"
                  class="ShellConversationList-LiveDot"
                  aria-hidden="true"
                />
                <span class="ShellConversationList-BadgeText">{{ runningLabel }}</span>
              </button>
              <button
                v-if="unreadCount > 0"
                type="button"
                class="ShellConversationList-UnreadBadge"
                data-testid="shell-unread-badge"
                :title="unreadLabel"
                :aria-label="unreadLabel"
                @click="openNextUnreadConversation"
              >
                <span class="ShellConversationList-UnreadDot" aria-hidden="true" />
                <span class="ShellConversationList-BadgeText">{{ unreadLabel }}</span>
              </button>
              <button
                v-if="unreadCount > 0"
                type="button"
                class="ShellConversationList-MarkAllRead"
                data-testid="shell-mark-all-read"
                :title="markAllReadLabel"
                :aria-label="markAllReadLabel"
                @click="markAllRead"
              >
                <span class="i-ri-check-double-line" aria-hidden="true" />
                <span>{{ markAllReadLabel }}</span>
              </button>
            </div>
            <div
              v-if="unreadItems.length > 0"
              class="ShellConversationList-UnreadList"
              data-testid="shell-unread-list"
            >
              <button
                v-for="item in unreadItems.slice(0, 3)"
                :key="item.id"
                type="button"
                class="ShellConversationList-UnreadRow"
                data-testid="shell-unread-row"
                :data-conversation-id="item.id"
                :title="item.title"
                @click="openConversation(item.id)"
              >
                <span class="ShellConversationList-UnreadDot" aria-hidden="true" />
                <span class="ShellConversationList-UnreadTitle">{{ item.title }}</span>
              </button>
            </div>
          </div>

          <template v-for="group in groups.active" :key="group.key">
            <ShellProjectFolder
              v-if="group.project"
              :project="group.project"
              :rows="group.rows"
              :active-id="activeId"
              :current="group.project.id === currentProjectId"
              :expanded="folders.isExpanded(group.project.id)"
              :renaming="renamingProjectId === group.project.id"
              :discovering-project-id="discoveringProjectId"
              :project-names="projectNames"
              @toggle="folders.toggle(group.project.id)"
              @enter="enterConversation(group.project.id)"
              @run-agent="openProjectAgent(group.project.id, $event)"
              @discover="discoverSessions(group.project)"
              @begin-rename="beginRename(group.project)"
              @rename="saveRename(group.project, $event)"
              @cancel-rename="cancelRename"
              @toggle-pinned="togglePinned(group.project)"
              @toggle-archived="toggleArchived(group.project)"
              @open-conversation="openConversation"
              @remove-conversation="removeConversation"
              @rename-conversation="renameConversation"
              @copy-conversation="copyConversation"
              @open-conversation-file="openConversationFile"
              @continue-session="continueSession"
              @forget-session="forgetSession"
            />
          </template>

          <!-- Only once the load has settled: before that, no folders means "not known yet". -->
          <button
            v-if="loaded && !groups.active.length"
            class="ShellConversationList-NewFromFolder"
            type="button"
            @click="enterPickedProjectConversation"
          >
            <span class="ShellConversationList-NewFromFolderIcon i-ri-folder-add-line" />
            <span class="ShellConversationList-NewFromFolderLabel">
              {{ t('shell.projects.newFromFolder') }}
            </span>
          </button>
          <ShellTemporarySpace
            v-if="groups.home.rows.length"
            :rows="groups.home.rows"
            :active-id="activeId"
            :current="isTemporaryCurrent"
            :expanded="temporaryExpanded"
            :notice-read="temporaryNoticeRead"
            :project-names="projectNames"
            @toggle="temporaryExpanded = !temporaryExpanded"
            @enter="enterTemporarySpace"
            @mark-notice-read="markTemporaryNoticeRead"
            @open-conversation="openConversation"
            @remove-conversation="removeConversation"
            @rename-conversation="renameConversation"
            @copy-conversation="copyConversation"
            @open-conversation-file="openConversationFile"
            @continue-session="continueSession"
            @forget-session="forgetSession"
          />
          <ShellHerdrSpace v-if="herdrEnabled" />
        </section>

        <section v-if="groups.archived.length" class="ShellConversationList-Archived">
          <button
            class="ShellConversationList-ArchivedToggle"
            type="button"
            :aria-expanded="archivedOpen"
            @click="archivedOpen = !archivedOpen"
          >
            <span :class="archivedOpen ? 'i-ri-arrow-down-s-line' : 'i-ri-arrow-right-s-line'" />
            {{ t('shell.projects.archived') }}
          </button>
          <div v-if="archivedOpen" class="ShellConversationList-ArchivedBody">
            <template v-for="group in groups.archived" :key="group.key">
              <ShellProjectFolder
                v-if="group.project"
                :project="group.project"
                :rows="group.rows"
                :active-id="activeId"
                :current="group.project.id === currentProjectId"
                archived
                :project-names="projectNames"
                @toggle-archived="toggleArchived(group.project)"
                @open-conversation="openConversation"
                @remove-conversation="removeConversation"
                @rename-conversation="renameConversation"
                @copy-conversation="copyConversation"
                @open-conversation-file="openConversationFile"
                @continue-session="continueSession"
                @forget-session="forgetSession"
              />
            </template>
          </div>
        </section>
      </template>
    </TxEdgeFadeMask>
  </nav>
</template>

<style lang="scss" scoped>
.ShellConversationList {
  display: flex;
  flex: 0 1 auto;
  flex-direction: column;
  gap: 12px;
  width: 100%;
  min-height: 0;
  box-sizing: border-box;

  .is-rail & {
    gap: 4px;
    align-items: center;
    padding-top: 2px;
  }
}

.ShellConversationList-Fade {
  width: 100%;
  height: 100%;
  min-height: 0;
  flex: 1 1 auto;

  :deep(.tx-edge-fade-mask__viewport) {
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: 100%;
    min-height: 0;
    padding-top: 6px;
    box-sizing: border-box;
    overflow-y: auto;
    scrollbar-width: thin;
    scrollbar-color: transparent transparent;

    &::-webkit-scrollbar {
      width: 4px;
    }

    &::-webkit-scrollbar-track {
      background: transparent;
    }

    &::-webkit-scrollbar-thumb {
      background: transparent;
      border-radius: 2px;
      transition: background-color 0.2s ease;
    }

    &:hover {
      scrollbar-color: var(--shell-border-strong) transparent;

      &::-webkit-scrollbar-thumb {
        background: var(--shell-border-strong);
      }
    }
  }

  .is-rail & :deep(.tx-edge-fade-mask__viewport) {
    gap: 4px;
    align-items: center;
    padding-top: 2px;
  }
}

.ShellConversationList-Section,
.ShellConversationList-ArchivedBody {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

/**
 * Shorter than a row and set in caption type, so it reads as a label over the rows rather than as
 * one of them. The title starts where a row's first column does (its 1px border plus the row
 * padding): under the nav icons, and level with the Chats rows' text.
 */
.ShellConversationList-SectionHeader {
  display: flex;
  gap: 6px;
  align-items: center;
  min-width: 0;
  min-height: 24px;
  padding-left: calc(var(--shell-row-pad-x) + 1px);
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-caption);
  letter-spacing: 0.4px;
}

.ShellConversationList-SectionTitle {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

/** Right edge on the folder rows' ⋯ column: their 1px border plus 3px margin. */
.ShellConversationList-SectionAction {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  margin-right: 4px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-md);
  cursor: pointer;
  -webkit-app-region: no-drag;

  &:hover {
    color: var(--shell-text-regular);
    background: var(--shell-surface-2);
  }
}

/**
 * The new-chat +, out of sight until it can be wanted: the pointer over the header, the button
 * focused from the keyboard, or the command key held, so its ⌘N badge has a button to label. It
 * keeps its box while hidden, so showing it moves nothing.
 */
.ShellConversationList-SectionAction--reveal {
  opacity: 0;
  transition: opacity 0.15s ease;

  .ShellConversationList-SectionHeader:hover &,
  .ShellConversationList-SectionHeader:has(.MetaHintBadge) &,
  &:focus-visible {
    opacity: 1;
  }
}

/**
 * A folder row's box, which is ShellNavItem's: its 1px transparent border and the shared row padding
 * and gap. Like those rows it declares no height: the icon square and the name column give it one, as
 * a nav row's icon and label give it its height. That puts the square in the icon column and the bar
 * in the name column, on the lines where the folder rows that replace them are drawn.
 */
.ShellConversationList-SkeletonRow {
  display: flex;
  gap: var(--shell-row-gap);
  align-items: center;
  padding: var(--shell-row-pad-y) var(--shell-row-pad-x);
  border: 1px solid transparent;
}

/**
 * One line of a folder name: the name's type, the line-height the column inherits, `1lh` tall. That
 * line, not the 16px icon, is the tallest thing in a loaded row — 19.5px of 13px type at the page's
 * 1.5, which makes rows 33.5px — so a placeholder row built on it is exactly as tall as the row it
 * stands in for, and neither number is written down here.
 */
.ShellConversationList-SkeletonName {
  display: flex;
  flex: 1 1 auto;
  align-items: center;
  min-width: 0;
  height: 1lh;
  font-size: var(--shell-fs-body);
}

/** Laid out as a nav row, in muted ink: an offer, not an item. */
.ShellConversationList-NewFromFolder {
  display: flex;
  gap: var(--shell-row-gap);
  align-items: center;
  width: 100%;
  padding: var(--shell-row-pad-y) var(--shell-row-pad-x);
  border: 1px solid transparent;
  border-radius: var(--shell-radius-md);
  background: transparent;
  color: var(--shell-text-muted);
  font-family: inherit;
  font-size: var(--shell-fs-body);
  text-align: left;
  cursor: pointer;
  -webkit-app-region: no-drag;

  &:hover {
    background: var(--shell-surface-2);
    color: var(--shell-text-regular);
  }
}

.ShellConversationList-NewFromFolderIcon {
  flex: 0 0 auto;
  width: var(--shell-row-icon);
  min-width: var(--shell-row-icon);
  height: var(--shell-row-icon);
  min-height: var(--shell-row-icon);
  font-size: var(--shell-row-icon);
}

.ShellConversationList-NewFromFolderLabel {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.ShellConversationList-ArchivedToggle {
  display: flex;
  gap: 4px;
  align-items: center;
  width: 100%;
  min-height: 24px;
  padding: 0 0 0 calc(var(--shell-row-pad-x) + 1px);
  border: none;
  background: transparent;
  color: var(--shell-text-muted);
  font: inherit;
  font-size: var(--shell-fs-caption);
  text-align: left;
  cursor: pointer;
  -webkit-app-region: no-drag;
}

.ShellConversationList-ArchivedBody {
  margin-top: 2px;
}

.ShellConversationList-RailList {
  display: flex;
  flex-direction: column;
  gap: 4px;
  align-items: center;
  width: 100%;
}

.ShellConversationList-RailItem {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  width: 38px;
  height: 32px;
  padding: 0 4px;
  border: 1px solid transparent;
  border-radius: var(--shell-radius-md);
  background: transparent;
  color: var(--shell-text-regular);
  font-family: inherit;
  font-size: 11.5px;
  font-weight: 500;
  line-height: 1;
  text-align: center;
  cursor: pointer;
  user-select: none;
  -webkit-app-region: no-drag;

  &:hover:not(.active) {
    background: var(--shell-surface-2);
  }

  &.active {
    border-color: transparent;
    background: var(--shell-primary-soft);
    color: var(--shell-primary);
  }

  &.is-loading.active {
    border-color: color-mix(in srgb, var(--shell-primary) 32%, transparent);
    animation: shell-rail-glow-pulse 2160ms steps(24, end) infinite;

    &::before {
      content: '';
      position: absolute;
      inset: -1px;
      border-radius: inherit;
      padding: 1px;
      background: conic-gradient(
        from var(--shell-rail-spin-angle, 0deg) in srgb,
        transparent 0deg,
        transparent 40deg,
        var(--shell-primary) 100deg,
        color-mix(
            in srgb,
            var(--shell-primary) 70%,
            var(--tx-color-primary-light-5, var(--shell-primary))
          )
          140deg,
        transparent 180deg
      );
      pointer-events: none;
      -webkit-mask:
        linear-gradient(#000 0 0) content-box,
        linear-gradient(#000 0 0);
      mask:
        linear-gradient(#000 0 0) content-box,
        linear-gradient(#000 0 0);
      -webkit-mask-composite: xor;
      mask-composite: exclude;
      animation: shell-rail-spin-angle 2160ms steps(24, end) infinite;
      z-index: 2;
    }
  }
}

.ShellConversationList-RailShortTitle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  letter-spacing: 0.5px;
}

.ShellConversationList-RailPopover {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-width: 260px;
  min-width: 160px;
  padding: 8px 10px;
}

.ShellConversationList-RailPopoverHeader {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ShellConversationList-RailPopoverTitle {
  flex: 1 1 auto;
  min-width: 0;
  font-size: var(--shell-fs-body);
  font-weight: 500;
  color: var(--shell-text-regular);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ShellConversationList-RailLoadingDot {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--shell-primary);
  box-shadow: 0 0 5px var(--shell-primary);
  pointer-events: none;
  animation: shell-rail-dot-pulse 1440ms steps(16, end) infinite;
  z-index: 3;
}

.ShellConversationList-RailPopoverLoading {
  flex: 0 0 auto;
  font-size: var(--shell-fs-caption);
  color: var(--shell-primary);
  font-weight: 500;
}

@property --shell-rail-spin-angle {
  syntax: '<angle>';
  inherits: false;
  initial-value: 0deg;
}

@keyframes shell-rail-spin-angle {
  to {
    --shell-rail-spin-angle: 360deg;
  }
}

@keyframes shell-rail-glow-pulse {
  0%,
  100% {
    box-shadow:
      inset 0 0 0 1px color-mix(in srgb, var(--shell-primary) 20%, transparent),
      inset 0 0 8px color-mix(in srgb, var(--shell-primary) 12%, transparent);
  }
  50% {
    box-shadow:
      inset 0 0 0 1px color-mix(in srgb, var(--shell-primary) 50%, transparent),
      inset 0 0 12px color-mix(in srgb, var(--shell-primary) 28%, transparent);
  }
}

@keyframes shell-rail-dot-pulse {
  0%,
  100% {
    scale: 0.94;
    opacity: 0.52;
  }
  50% {
    scale: 1;
    opacity: 1;
  }
}

html[data-live-anim-clock='active'] .ShellConversationList-RailLoadingDot,
html.tds-reduced-motion .ShellConversationList-RailLoadingDot,
html[data-live-anim-state='suppressed'] .ShellConversationList-RailLoadingDot {
  animation: none;
}

html.is-window-moving .ShellConversationList-RailLoadingDot,
html[data-live-anim-state='paused'] .ShellConversationList-RailLoadingDot {
  animation-play-state: paused;
}

html.is-window-moving .ShellConversationList-RailItem.is-loading.active,
html[data-live-anim-state='paused'] .ShellConversationList-RailItem.is-loading.active {
  animation-play-state: paused;

  &::before {
    animation-play-state: paused;
  }
}

html.tds-reduced-motion .ShellConversationList-RailItem.is-loading.active,
html[data-live-anim-state='suppressed'] .ShellConversationList-RailItem.is-loading.active {
  animation: none;
  border-color: var(--shell-primary-border);
  box-shadow: inset 0 0 0 1px var(--shell-primary-border);

  &::before {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ShellConversationList-RailItem.is-loading.active {
    animation: none;
    border-color: var(--shell-primary-border);
    box-shadow: inset 0 0 0 1px var(--shell-primary-border);

    &::before {
      display: none;
    }
  }

  .ShellConversationList-RailLoadingDot {
    animation: none;
  }
}
.shell-rail-dot-enter-active,
.shell-rail-dot-leave-active {
  transition:
    opacity 0.2s ease,
    transform 0.2s ease;
}

.shell-rail-dot-enter-from,
.shell-rail-dot-leave-to {
  opacity: 0;
  transform: scale(0.4);
}

.ShellConversationList-RailPopoverDelete {
  display: flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-md);
  cursor: pointer;

  &:hover {
    color: var(--shell-danger, #ef4444);
    background: var(--shell-surface-2);
  }
}

.ShellConversationList-RailPopoverMeta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--shell-fs-caption);
  color: var(--shell-text-muted);
}

.ShellConversationList-RailPopoverProject {
  display: flex;
  align-items: center;
  gap: 3px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ShellConversationList-RailPopoverTime {
  flex-shrink: 0;
  margin-left: auto;
}

.ShellConversationList-ActivityBar {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 2px 4px 4px calc(var(--shell-row-pad-x) + 1px);
}

.ShellConversationList-ActivitySummary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ShellConversationList-RunningBadge,
.ShellConversationList-UnreadBadge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  padding: 0 7px;
  border: none;
  border-radius: var(--shell-radius-full);
  font-family: inherit;
  font-size: var(--shell-fs-caption);
  font-weight: 500;
  cursor: pointer;
  -webkit-app-region: no-drag;

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.ShellConversationList-RunningBadge {
  background: var(--shell-primary-soft);
  color: var(--shell-primary);
  box-shadow: inset 0 0 0 1px var(--shell-primary-border);
}

.ShellConversationList-UnreadBadge {
  background: var(--shell-success-soft);
  color: var(--shell-success);
  box-shadow: inset 0 0 0 1px var(--shell-success-border);
}

.ShellConversationList-MarkAllRead {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  margin-left: auto;
  height: 22px;
  padding: 0 6px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-muted);
  font-family: inherit;
  font-size: var(--shell-fs-caption);
  cursor: pointer;
  -webkit-app-region: no-drag;

  &:hover {
    background: var(--shell-surface-2);
    color: var(--shell-text-regular);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.ShellConversationList-BadgeText {
  white-space: nowrap;
}

.ShellConversationList-LiveDot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--shell-primary);
  flex: none;
  animation: shell-rail-dot-pulse 1440ms steps(16, end) infinite;
}

.ShellConversationList-UnreadDot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--shell-success);
  flex: none;
}

.ShellConversationList-UnreadList {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ShellConversationList-UnreadRow {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 3px 6px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-success-soft);
  color: var(--shell-text-regular);
  font-family: inherit;
  font-size: var(--shell-fs-caption);
  text-align: left;
  cursor: pointer;
  -webkit-app-region: no-drag;

  &:hover {
    background: var(--shell-surface-2);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.ShellConversationList-UnreadTitle {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ShellConversationList-RailActivity {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  width: 100%;
  padding-bottom: 2px;
}

.ShellConversationList-RailActivityBadge {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 3px;
  width: 34px;
  height: 20px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-full);
  font-family: inherit;
  font-size: 10.5px;
  font-weight: 500;
  cursor: pointer;
  -webkit-app-region: no-drag;

  &.is-running {
    background: var(--shell-primary-soft);
    color: var(--shell-primary);
    box-shadow: inset 0 0 0 1px var(--shell-primary-border);
  }

  &.is-unread {
    background: var(--shell-success-soft);
    color: var(--shell-success);
    box-shadow: inset 0 0 0 1px var(--shell-success-border);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.ShellConversationList-RailUnreadDot {
  position: absolute;
  top: 3px;
  right: 3px;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--shell-success);
  pointer-events: none;
  z-index: 3;
}

.ShellConversationList-RailPopoverUnread {
  flex: 0 0 auto;
  font-size: var(--shell-fs-caption);
  color: var(--shell-success);
  font-weight: 500;
}

html[data-live-anim-clock='active'] .ShellConversationList-LiveDot,
html.tds-reduced-motion .ShellConversationList-LiveDot,
html[data-live-anim-state='suppressed'] .ShellConversationList-LiveDot {
  animation: none;
}

html.is-window-moving .ShellConversationList-LiveDot,
html[data-live-anim-state='paused'] .ShellConversationList-LiveDot {
  animation-play-state: paused;
}

@media (prefers-reduced-motion: reduce) {
  .ShellConversationList-LiveDot {
    animation: none;
  }
}
</style>
