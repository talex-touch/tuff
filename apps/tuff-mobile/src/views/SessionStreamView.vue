<script setup lang="ts">
import type { AiToolCallPart } from '@talex-touch/tuffex-ai'
import type { CompanionMessage, MessageAttachment, MessageToolCall, MessageVoiceClip, SendMessageMode } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxEmptyState } from '@talex-touch/tuffex/empty-state'
import { TxNavBar } from '@talex-touch/tuffex/nav-bar'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { TxTag } from '@talex-touch/tuffex/tag'
import { toast } from '@talex-touch/tuffex/utils'
import { TxConversationStream } from '@talex-touch/tuffex-ai/conversation-stream'
import { TxMiko } from '@talex-touch/tuffex-ai/miko'
import { TxReasoningDisclosure } from '@talex-touch/tuffex-ai/reasoning-disclosure'
import { TxStreamMarkdown } from '@talex-touch/tuffex-ai/stream-markdown'
import { TxToolCallCard } from '@talex-touch/tuffex-ai/tool-call-card'
import { TxVoiceClip } from '@talex-touch/tuffex-ai/voice-clip'
import { TxWorkingIndicator } from '@talex-touch/tuffex-ai/working-indicator'
import { hasNavigator } from '@talex-touch/utils/env'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import DelegationPill from '@/components/DelegationPill.vue'
import MobileComposer from '@/components/MobileComposer.vue'
import MobileDiffCard from '@/components/MobileDiffCard.vue'
import MobileSandboxCard from '@/components/MobileSandboxCard.vue'
import QueueBar from '@/components/QueueBar.vue'
import { useMobileGestures } from '@/composables/useMobileGestures'
import { useTheme } from '@/composables/useMobileTheme'
import { useMobileViewport } from '@/composables/useMobileViewport'
import { triggerHapticSelection } from '@/platform/native-bridge'
import { useCompanionStore } from '@/stores/companion'
import '@talex-touch/tuffex-ai/conversation-stream/style.css'
import '@talex-touch/tuffex-ai/miko/style.css'
import '@talex-touch/tuffex-ai/reasoning-disclosure/style.css'
import '@talex-touch/tuffex-ai/stream-markdown/style.css'
import '@talex-touch/tuffex-ai/tool-call-card/style.css'
import '@talex-touch/tuffex-ai/voice-clip/style.css'
import '@talex-touch/tuffex-ai/working-indicator/style.css'

const store = useCompanionStore()
const route = useRoute()
const router = useRouter()
const { t, locale } = useI18n()
const { isDark } = useTheme()
const { isKeyboardOpen } = useMobileViewport()

const streamSectionRef = ref<HTMLElement | null>(null)
const selectedActionMsgId = ref<string | null>(null)
let longPressTimer: ReturnType<typeof setTimeout> | null = null

const { pullProgress, refreshing } = useMobileGestures({
  target: streamSectionRef,
  hapticsEnabled: () => store.hapticsEnabled,
  onEdgeSwipeRight: () => {
    store.drawerOpen = true
  },
  onPullRefresh: async () => {
    await store.resumeForeground()
    await store.refreshWorkspace()
  },
})

watch(
  () => route.params.id,
  (routeId) => {
    const id = typeof routeId === 'string' ? routeId : ''
    if (id && id !== store.activeSessionId && store.isPaired)
      void store.selectSession(id)
  },
  { immediate: true },
)

const session = computed(() => store.activeSession)
const messages = computed(() => store.activeMessages)

const sessionSubtitle = computed(() => {
  const s = session.value
  if (!s)
    return store.activeHost?.hostName || ''
  return s.branch ? `${s.executor} · ${s.branch}` : s.executor
})

const modelPillLabel = computed(() => {
  const s = session.value
  if (!s)
    return t('modelConfig.defaultPill')
  const parts = [s.model || s.executor, s.reasoningEffort].filter(Boolean)
  return parts.join(' · ')
})

const transportLabel = computed(() => {
  if (!store.transportMode)
    return t('transport.disconnected')
  return t(`transport.${store.transportMode}`)
})

const transportDotClass = computed(() => {
  if (store.connectionState === 'connected')
    return 'bg-[var(--tx-color-success)]'
  if (store.connectionState === 'connecting' || store.connectionState === 'reconnecting')
    return 'bg-[var(--tx-color-warning)] tm-dot-pulse'
  return 'bg-[var(--tx-color-danger)]'
})

const parentLeadSession = computed(() => {
  const parentId = session.value?.parentSessionId
  if (!parentId)
    return null
  return store.sessions.find(s => s.id === parentId) ?? store.leadSessions[0] ?? null
})

function mapToolCall(tc: MessageToolCall): AiToolCallPart {
  return {
    type: 'tool-call',
    id: tc.id,
    name: tc.name,
    status: tc.status,
    summary: tc.summary,
    input: tc.input,
    output: tc.output,
    error: tc.error,
    durationMs: tc.durationMs,
  }
}

function formatReasoningDuration(ms: number): string {
  const seconds = Math.max(0.1, ms / 1000).toFixed(1)
  return t('stream.thoughtDuration', { seconds })
}

async function handleSend(payload: {
  content: string
  mode: SendMessageMode
  attachments?: MessageAttachment[]
  voiceClip?: MessageVoiceClip
}): Promise<void> {
  await store.sendMessage(payload.content, payload.mode, {
    attachments: payload.attachments,
    voiceClip: payload.voiceClip,
  })
}

async function handleQueueEdit(payload: { queuedRunId: string, text: string }): Promise<void> {
  await store.manageQueue('edit', { queuedRunId: payload.queuedRunId, text: payload.text })
}

async function handleQueueCancel(queuedRunId: string): Promise<void> {
  await store.manageQueue('cancel', { queuedRunId })
}

async function handleQueueReorder(payload: { queuedRunId: string, beforeRunId: string | null }): Promise<void> {
  await store.manageQueue('reorder', { queuedRunId: payload.queuedRunId, beforeRunId: payload.beforeRunId })
}

async function handleQueuePromote(queuedRunId: string): Promise<void> {
  await store.manageQueue('promote_to_steer', { queuedRunId })
}

async function handleDiffLoadFile(messageId: string, filePath: string): Promise<void> {
  const sid = session.value?.id
  if (!sid)
    return
  const files = await store.loadWorktreeDiffFile(sid, filePath)
  const target = files.find(f => f.path === filePath) ?? files[0]
  if (!target)
    return
  const list = store.messagesBySession[sid] ?? []
  store.messagesBySession = {
    ...store.messagesBySession,
    [sid]: list.map((msg) => {
      if (msg.id !== messageId || !msg.diff)
        return msg
      return {
        ...msg,
        diff: {
          ...msg.diff,
          files: msg.diff.files.map(f => (f.path === filePath ? { ...f, lines: target.lines } : f)),
        },
      }
    }),
  }
}

async function handleDiffCommentLine(payload: { filePath: string, lineNumber: number | null, comment: string }): Promise<void> {
  const loc = payload.lineNumber ? `${payload.filePath}:${payload.lineNumber}` : payload.filePath
  const directive = `[Diff Review @ ${loc}] ${payload.comment}`
  await store.sendMessage(directive, store.isActiveSessionStreaming ? 'steer' : 'send')
}

async function handleWorktreeAction(action: 'merge_back' | 'discard'): Promise<void> {
  const sid = session.value?.id
  if (!sid)
    return
  await store.mergeWorktreeBack(sid, action)
}

async function handleOiuAction(payload: { cardId: string, action: string, payload: Record<string, unknown>, sideEffect?: boolean }): Promise<void> {
  await store.dispatchOiuAction(payload.cardId, payload.action, payload.payload, payload.sideEffect === true)
}

async function handleOiuStateSync(payload: { cardId: string, state: Record<string, unknown> }): Promise<void> {
  await store.syncOiuState(payload.cardId, payload.state)
}

function startLongPress(msgId: string): void {
  cancelLongPress()
  longPressTimer = setTimeout(() => {
    selectedActionMsgId.value = selectedActionMsgId.value === msgId ? null : msgId
    void triggerHapticSelection(store.hapticsEnabled)
  }, 420)
}

function cancelLongPress(): void {
  if (longPressTimer) {
    clearTimeout(longPressTimer)
    longPressTimer = null
  }
}

onBeforeUnmount(() => {
  cancelLongPress()
})

async function copyMessageText(msg: CompanionMessage): Promise<void> {
  if (hasNavigator() && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(msg.content)
      toast({ title: t('stream.copied'), variant: 'success' })
    }
    catch {
      // Ignore clipboard failures.
    }
  }
  selectedActionMsgId.value = null
}

async function quoteAsSteer(msg: CompanionMessage): Promise<void> {
  const snippet = msg.content.slice(0, 140).replace(/\s+/g, ' ').trim()
  selectedActionMsgId.value = null
  if (!snippet)
    return
  await store.sendMessage(`> ${snippet}\n`, store.isActiveSessionStreaming ? 'steer' : 'send')
}

async function jumpToSession(sessionId: string): Promise<void> {
  await store.selectSession(sessionId)
  await router.push({ name: 'session', params: { id: sessionId } })
}

async function openInbox(): Promise<void> {
  await router.push({ name: 'inbox' })
}
</script>

<template>
  <section
    ref="streamSectionRef"
    class="flex-1 min-h-0 flex flex-col bg-tx-canvas relative"
    data-testid="session-stream-view"
  >
    <!-- Slim Fixed Frosted Top Chrome -->
    <TxNavBar
      fixed
      safe-area-top
      :left-label="t('nav.openDrawer')"
      :right-label="t('nav.openSettings')"
      @click-left="store.drawerOpen = true"
      @click-right="store.settingsOpen = true"
    >
      <template #left>
        <span class="relative inline-flex items-center justify-center w-11 h-11 text-tx-primary" data-testid="nav-drawer-trigger">
          <span class="i-carbon-menu text-lg" aria-hidden="true" />
          <span
            v-if="store.pendingInboxCount > 0"
            class="absolute top-2 right-2 w-2 h-2 rounded-full bg-[var(--tx-color-warning)]"
            style="box-shadow: 0 0 0 2px var(--tx-bg-color-page);"
            aria-hidden="true"
          />
        </span>
      </template>

      <template #title>
        <div class="flex flex-col items-center justify-center min-w-0 max-w-full leading-tight">
          <span class="text-[14px] font-semibold text-tx-primary truncate max-w-full">
            {{ session?.title || t('app.companion') }}
          </span>
          <span class="text-[11px] font-mono text-tx-subtle truncate max-w-full mt-0.5">
            {{ sessionSubtitle }}
          </span>
        </div>
      </template>

      <template #right>
        <span
          class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-tx-recessed ring-tx-line text-[11px] font-medium text-tx-primary shrink-0"
          data-testid="nav-transport-pill"
        >
          <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="transportDotClass" aria-hidden="true" />
          <span>{{ transportLabel }}</span>
          <span class="i-carbon-locked text-[10px] text-tx-subtle" aria-hidden="true" />
        </span>
      </template>
    </TxNavBar>

    <!-- Pull-to-refresh feedback strip -->
    <div
      v-if="pullProgress > 0.1 || refreshing"
      class="px-4 py-1 text-center text-[11px] text-tx-subtle bg-tx-recessed border-b border-tx-subtle shrink-0"
      data-testid="pull-refresh-indicator"
    >
      {{ refreshing ? t('stream.refreshing') : (pullProgress >= 1 ? t('stream.releaseToRefresh') : t('stream.pullToRefresh')) }}
    </div>

    <!-- Compact Context Strip: Miko Pulse + Model/Effort Picker + Remote Preview (L082, L096, L097) -->
    <div class="px-3 py-1.5 bg-tx-base border-b border-tx-subtle flex items-center justify-between gap-2 shrink-0 overflow-x-auto" data-no-edge-swipe="true">
      <div class="flex items-center gap-1.5 min-w-0">
        <button
          type="button"
          class="min-h-[36px] px-2.5 rounded-full bg-tx-recessed ring-tx-line border-0 inline-flex items-center gap-1.5 text-xs font-medium text-tx-primary cursor-pointer shrink-0 tm-pressable"
          data-testid="stream-miko-pulse-btn"
          @click="store.pulseSheetOpen = true"
        >
          <TxMiko :state="store.mikoPresenceState" size="xs" :aria-label="t('pulse.title')" />
          <span>{{ t('pulse.pillLabel') }}</span>
        </button>

        <button
          type="button"
          class="min-h-[36px] px-2.5 rounded-full bg-tx-recessed ring-tx-line border-0 inline-flex items-center gap-1 text-[11px] font-mono text-tx-regular cursor-pointer max-w-[180px] tm-pressable"
          data-testid="stream-model-config-btn"
          @click="store.modelConfigOpen = true"
        >
          <span class="i-carbon-chip text-xs text-tx-brand shrink-0" aria-hidden="true" />
          <span class="truncate">{{ modelPillLabel }}</span>
        </button>
      </div>

      <button
        type="button"
        class="min-h-[36px] px-2.5 rounded-full bg-tx-recessed ring-tx-line border-0 inline-flex items-center gap-1 text-xs font-medium text-tx-primary cursor-pointer shrink-0 tm-pressable"
        data-testid="stream-preview-btn"
        @click="store.previewSheetOpen = true"
      >
        <span class="i-carbon-screen text-xs text-tx-brand" aria-hidden="true" />
        <span>{{ t('preview.pillLabel') }}</span>
      </button>
    </div>

    <!-- Main Scrollable Conversation Stream -->
    <div class="flex-1 min-h-0 flex flex-col">
      <!-- Worker back-to-Lead contextual bar -->
      <div
        v-if="parentLeadSession"
        class="px-3.5 py-0.5 bg-tx-base border-b border-tx-subtle flex items-center justify-between gap-2 shrink-0"
      >
        <button
          type="button"
          class="min-h-[44px] px-1.5 bg-transparent border-0 text-xs font-medium text-tx-brand flex items-center gap-1 cursor-pointer tm-pressable"
          data-testid="back-to-lead-btn"
          @click="jumpToSession(parentLeadSession.id)"
        >
          <span class="i-carbon-arrow-left text-sm" aria-hidden="true" />
          <span>{{ t('nav.backToLead') }}</span>
        </button>
        <span v-if="session?.branch" class="text-[11px] font-mono text-tx-subtle truncate">
          {{ session.branch }}
        </span>
      </div>

      <!-- Pending Human Inbox Banner -->
      <div
        v-if="store.pendingInboxCount > 0"
        class="px-3.5 py-1 bg-tx-warning-soft border-b border-tx-subtle flex items-center justify-between gap-2 shrink-0"
      >
        <div class="flex items-center gap-2 min-w-0">
          <span class="w-2 h-2 rounded-full bg-[var(--tx-color-warning)] tm-dot-pulse shrink-0" aria-hidden="true" />
          <span class="text-xs font-medium text-tx-primary truncate">
            {{ t('stream.waitingBannerTitle', { count: store.pendingInboxCount }) }}
          </span>
        </div>
        <button
          type="button"
          class="min-h-[44px] min-w-[44px] px-3 rounded-full bg-tx-base ring-tx-line border-0 text-xs font-semibold text-tx-primary shrink-0 cursor-pointer tm-pressable"
          data-testid="stream-inbox-banner-btn"
          @click="openInbox"
        >
          {{ t('stream.waitingBannerAction') }}
        </button>
      </div>

      <!-- Load Older History Pagination Button (L079) -->
      <div v-if="store.activeSessionHasMoreHistory" class="px-4 pt-2 flex justify-center shrink-0">
        <TxButton
          variant="ghost"
          size="sm"
          round
          :loading="store.loadingOlderHistory"
          data-testid="load-older-messages-btn"
          @click="store.loadOlderMessages()"
        >
          {{ t('stream.loadOlder') }}
        </TxButton>
      </div>

      <!-- Skeleton Loading State -->
      <div v-if="store.loadingSession && messages.length === 0" class="flex-1 px-4 py-5 space-y-5">
        <TxSkeleton :lines="2" height="14" />
        <TxSkeleton variant="rect" height="84" radius="14" />
        <TxSkeleton :lines="3" height="14" />
      </div>

      <!-- Conversation Stream -->
      <div v-else class="flex-1 min-h-0 flex flex-col pt-2.5">
        <TxConversationStream
          class="flex-1 min-h-0"
          :items="messages"
          item-key="id"
          :streaming="store.isActiveSessionStreaming"
          :top-padding="10"
          :bottom-clearance="20"
          :item-gap="18"
          :scroll-to-bottom-label="t('stream.scrollToBottom')"
        >
          <template #empty>
            <TxEmptyState
              preset="empty"
              :title="t('stream.emptyTitle')"
              :description="t('stream.emptyDescription')"
              size="sm"
            />
          </template>

          <template #item="{ item }">
            <article
              class="px-4"
              :data-testid="`stream-msg-${(item as CompanionMessage).id}`"
              @touchstart.passive="startLongPress((item as CompanionMessage).id)"
              @touchend.passive="cancelLongPress"
              @touchmove.passive="cancelLongPress"
              @contextmenu.prevent="selectedActionMsgId = (item as CompanionMessage).id"
            >
              <!-- User Turn -->
              <div v-if="(item as CompanionMessage).role === 'user'" class="flex flex-col items-end gap-1.5">
                <div class="max-w-[88%] rounded-2xl rounded-br-md bg-tx-base ring-tx-line px-3.5 py-2.5 space-y-2">
                  <div v-if="(item as CompanionMessage).steered || (item as CompanionMessage).deliveryStatus === 'pending'" class="flex items-center justify-end gap-1.5">
                    <TxTag v-if="(item as CompanionMessage).steered" :label="t('stream.steeredTag')" color="var(--tx-color-warning)" variant="soft" size="sm" pill />
                    <TxTag
                      v-if="(item as CompanionMessage).deliveryStatus === 'pending'"
                      :label="t('stream.outboxPending')"
                      color="var(--tx-color-info)"
                      variant="soft"
                      size="sm"
                      pill
                      data-testid="msg-outbox-pending-tag"
                    />
                  </div>

                  <!-- Attached files / images -->
                  <div
                    v-if="(item as CompanionMessage).attachments?.length"
                    class="flex flex-wrap gap-1.5"
                  >
                    <span
                      v-for="att in (item as CompanionMessage).attachments"
                      :key="att.id"
                      class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-tx-recessed text-xs text-tx-regular"
                    >
                      <span :class="att.mimeType?.startsWith('image/') ? 'i-carbon-image' : 'i-carbon-document'" class="text-xs" aria-hidden="true" />
                      <span class="max-w-[140px] truncate">{{ att.name }}</span>
                    </span>
                  </div>

                  <!-- Voice Clip preview -->
                  <TxVoiceClip
                    v-if="(item as CompanionMessage).voiceClip"
                    :src="(item as CompanionMessage).voiceClip?.src || ''"
                    :duration-ms="(item as CompanionMessage).voiceClip?.durationMs"
                    :peaks="(item as CompanionMessage).voiceClip?.peaks"
                    :play-label="t('stream.voicePlay')"
                    :pause-label="t('stream.voicePause')"
                    :unavailable-label="t('stream.voiceUnavailable')"
                  />

                  <p class="text-sm text-tx-primary m-0 whitespace-pre-wrap break-words leading-relaxed">
                    {{ (item as CompanionMessage).content }}
                  </p>
                </div>
              </div>

              <!-- Assistant / Agent Turn -->
              <div v-else class="space-y-2.5">
                <!-- Compact Agent Metadata Row -->
                <div class="flex items-center gap-2 min-w-0">
                  <span class="w-5 h-5 rounded-md bg-tx-recessed ring-tx-line flex items-center justify-center shrink-0">
                    <span class="i-carbon-bot text-xs text-tx-brand" aria-hidden="true" />
                  </span>
                  <span class="text-xs font-semibold text-tx-primary truncate">
                    {{ (item as CompanionMessage).authorName || (item as CompanionMessage).executor || t('app.name') }}
                  </span>
                  <TxTag
                    v-if="(item as CompanionMessage).executor"
                    :label="(item as CompanionMessage).executor!"
                    variant="soft"
                    size="sm"
                    pill
                    color="var(--tx-color-info)"
                  />
                  <TxTag
                    v-if="(item as CompanionMessage).steered"
                    :label="t('stream.steeredTag')"
                    color="var(--tx-color-warning)"
                    variant="soft"
                    size="sm"
                    pill
                  />
                </div>

                <!-- Collapsible Reasoning Disclosure -->
                <TxReasoningDisclosure
                  v-if="(item as CompanionMessage).reasoning"
                  :text="(item as CompanionMessage).reasoning"
                  :streaming="Boolean((item as CompanionMessage).streaming && !(item as CompanionMessage).content)"
                  :duration-ms="(item as CompanionMessage).reasoningDurationMs"
                  :label="t('stream.reasoning')"
                  :thinking-label="t('stream.thinking')"
                  :duration-formatter="formatReasoningDuration"
                />

                <!-- Compact Tool Calls -->
                <div v-if="(item as CompanionMessage).toolCalls?.length" class="space-y-1.5">
                  <TxToolCallCard
                    v-for="tc in (item as CompanionMessage).toolCalls"
                    :key="tc.id"
                    :tool-call="mapToolCall(tc)"
                    :pending-label="t('stream.toolPending')"
                    :running-label="t('stream.toolRunning')"
                    :done-label="t('stream.toolDone')"
                    :error-label="t('stream.toolError')"
                    :input-label="t('stream.toolInput')"
                    :empty-result-label="t('stream.toolEmpty')"
                  />
                </div>

                <!-- Streaming Markdown Content -->
                <div v-if="(item as CompanionMessage).content" class="text-sm text-tx-primary leading-relaxed">
                  <TxStreamMarkdown
                    :content="(item as CompanionMessage).content"
                    :streaming="Boolean((item as CompanionMessage).streaming)"
                    :locale="locale.startsWith('zh') ? 'zh' : 'en'"
                    :theme="isDark ? 'dark' : 'light'"
                    :caret="Boolean((item as CompanionMessage).streaming)"
                  />
                </div>

                <!-- Adaptive Mobile IntelligentUI / OIU Cards (L088-L090) -->
                <div v-if="(item as CompanionMessage).uiCards?.length" class="space-y-2">
                  <MobileSandboxCard
                    v-for="card in (item as CompanionMessage).uiCards"
                    :key="card.id"
                    :card="card"
                    @action="handleOiuAction"
                    @state-sync="handleOiuStateSync"
                  />
                </div>

                <!-- Active Streaming Indicator -->
                <TxWorkingIndicator
                  v-if="(item as CompanionMessage).streaming"
                  :label="t('stream.working')"
                  variant="dots"
                />

                <!-- Expandable T3-Style Mobile Diff Preview Card + Inline Review & Merge Back (L086) -->
                <MobileDiffCard
                  v-if="(item as CompanionMessage).diff"
                  :diff="(item as CompanionMessage).diff!"
                  show-worktree-actions
                  @load-file="handleDiffLoadFile((item as CompanionMessage).id, $event)"
                  @comment-line="handleDiffCommentLine"
                  @merge-back="handleWorktreeAction('merge_back')"
                  @discard="handleWorktreeAction('discard')"
                />

                <!-- Delegated Sub-Session Pills -->
                <div v-if="(item as CompanionMessage).delegations?.length" class="space-y-1.5 pt-1">
                  <div class="text-[11px] font-semibold uppercase tracking-wide text-tx-subtle">
                    {{ t('stream.delegationLabel') }}
                  </div>
                  <DelegationPill
                    v-for="del in (item as CompanionMessage).delegations"
                    :key="del.sessionId"
                    :delegation="del"
                    @open="jumpToSession"
                  />
                </div>
              </div>

              <!-- Long-press Quick Action Strip (L095) -->
              <div
                v-if="selectedActionMsgId === (item as CompanionMessage).id && (item as CompanionMessage).content"
                class="mt-1.5 flex items-center justify-end gap-1.5"
                data-testid="message-quick-actions"
              >
                <TxButton variant="ghost" size="sm" @click="copyMessageText(item as CompanionMessage)">
                  {{ t('stream.copyMessage') }}
                </TxButton>
                <TxButton variant="secondary" size="sm" @click="quoteAsSteer(item as CompanionMessage)">
                  {{ t('stream.quoteSteer') }}
                </TxButton>
              </div>
            </article>
          </template>
        </TxConversationStream>
      </div>

      <!-- Mid-Turn Queued Instructions Manager (L081) -->
      <QueueBar
        :items="store.activeQueuedItems"
        @edit="handleQueueEdit"
        @cancel="handleQueueCancel"
        @reorder="handleQueueReorder"
        @promote="handleQueuePromote"
      />

      <!-- Floating Keyboard-Aware Composer -->
      <MobileComposer
        :streaming="store.isActiveSessionStreaming"
        :disabled="!store.isPaired"
        :keyboard-open="isKeyboardOpen"
        :remote-asr="store.getRemoteAsrBridge"
        @send="handleSend"
        @cancel="store.cancelGeneration()"
      />
    </div>
  </section>
</template>
