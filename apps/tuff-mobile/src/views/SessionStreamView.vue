<script setup lang="ts">
import type { AiToolCallPart } from '@talex-touch/tuffex-ai'
import type { CompanionMessage, MessageAttachment, MessageToolCall, MessageVoiceClip, SendMessageMode } from '@/protocol/types'
import { TxEmptyState } from '@talex-touch/tuffex/empty-state'
import { TxNavBar } from '@talex-touch/tuffex/nav-bar'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { TxTag } from '@talex-touch/tuffex/tag'
import { TxConversationStream } from '@talex-touch/tuffex-ai/conversation-stream'
import { TxReasoningDisclosure } from '@talex-touch/tuffex-ai/reasoning-disclosure'
import { TxStreamMarkdown } from '@talex-touch/tuffex-ai/stream-markdown'
import { TxToolCallCard } from '@talex-touch/tuffex-ai/tool-call-card'
import { TxVoiceClip } from '@talex-touch/tuffex-ai/voice-clip'
import { TxWorkingIndicator } from '@talex-touch/tuffex-ai/working-indicator'
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import DelegationPill from '@/components/DelegationPill.vue'
import MobileComposer from '@/components/MobileComposer.vue'
import MobileDiffCard from '@/components/MobileDiffCard.vue'
import { useTheme } from '@/composables/useMobileTheme'
import { useMobileViewport } from '@/composables/useMobileViewport'
import { useCompanionStore } from '@/stores/companion'
import '@talex-touch/tuffex-ai/conversation-stream/style.css'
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

async function jumpToSession(sessionId: string): Promise<void> {
  await store.selectSession(sessionId)
  await router.push({ name: 'session', params: { id: sessionId } })
}

async function openInbox(): Promise<void> {
  await router.push({ name: 'inbox' })
}
</script>

<template>
  <section class="flex-1 min-h-0 flex flex-col bg-tx-canvas relative" data-testid="session-stream-view">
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

    <!-- Main Scrollable Conversation Stream (TxNavBar is sticky in-flow, so zero duplicate top padding) -->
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
          <article class="px-4" :data-testid="`stream-msg-${(item as CompanionMessage).id}`">
            <!-- User Turn -->
            <div v-if="(item as CompanionMessage).role === 'user'" class="flex flex-col items-end gap-1.5">
              <div class="max-w-[88%] rounded-2xl rounded-br-md bg-tx-base ring-tx-line px-3.5 py-2.5 space-y-2">
                <div v-if="(item as CompanionMessage).steered" class="flex items-center gap-1">
                  <TxTag :label="t('stream.steeredTag')" color="var(--tx-color-warning)" variant="soft" size="sm" pill />
                </div>

                <!-- Attached images -->
                <div
                  v-if="(item as CompanionMessage).attachments?.length"
                  class="flex flex-wrap gap-1.5"
                >
                  <span
                    v-for="att in (item as CompanionMessage).attachments"
                    :key="att.id"
                    class="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-tx-recessed text-xs text-tx-regular"
                  >
                    <span class="i-carbon-image text-xs" aria-hidden="true" />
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

              <!-- Active Streaming Indicator -->
              <TxWorkingIndicator
                v-if="(item as CompanionMessage).streaming"
                :label="t('stream.working')"
                variant="dots"
              />

              <!-- Expandable T3-Style Mobile Diff Preview Card -->
              <MobileDiffCard
                v-if="(item as CompanionMessage).diff"
                :diff="(item as CompanionMessage).diff!"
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
          </article>
        </template>
        </TxConversationStream>
      </div>

      <!-- Floating Keyboard-Aware Composer -->
      <MobileComposer
        :streaming="store.isActiveSessionStreaming"
        :disabled="!store.isPaired"
        :keyboard-open="isKeyboardOpen"
        @send="handleSend"
        @cancel="store.cancelGeneration()"
      />
    </div>
  </section>
</template>
