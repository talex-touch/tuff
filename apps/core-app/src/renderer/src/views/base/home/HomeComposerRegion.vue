<script lang="ts" name="HomeComposerRegion" setup>
import type { AiAttachment } from '@talex-touch/tuffex-ai/ai-elements'
import type { ChoiceSelectPayload, ChoiceStep } from '@talex-touch/tuffex-ai/choice-card'
import type { ITuffIcon } from '@talex-touch/utils'
import type { AgentToolConfirmRequest } from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import type {
  ConversationWorkspaceMode,
  ConversationWorkspaceStatus,
  WorkspaceExternalCliCommand,
  WorkspacePendingRun,
  WorkspaceQueueDeliveryMode,
  WorkspaceQueuedInput
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { AiAgentProfile } from '@talex-touch/utils/types/ai-orchestrator'
import type { IntelligenceMessageAttachment } from '@talex-touch/utils/types/intelligence'
import type {
  AgentWorkspaceError,
  WorkspaceQueueAction
} from '~/modules/conversation/useAgentWorkspace'
import type { RunStep } from './composer/run-status'
import type { SendState } from './composer/send-state'
import type { AgentToolsMode } from '~/modules/conversation/useAgentTools'
import type { DictationClip, useComposerDictation } from './composer/useComposerDictation'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import HomeRunDock from './composer/HomeRunDock.vue'
import HomeComposerModeSlot from './HomeComposerModeSlot.vue'
import HomeComposerStackHead from './HomeComposerStackHead.vue'
import HomePushCardSlot from './HomePushCardSlot.vue'
import TuffAIComposer from './TuffAIComposer.vue'
import HomeExternalCliBadges from './workspace/HomeExternalCliBadges.vue'
import HomeExternalCliHandoffButton from './workspace/HomeExternalCliHandoffButton.vue'
import HomeSlashCommandMenu from './workspace/HomeSlashCommandMenu.vue'
import HomeWorkspaceQueue from './workspace/HomeWorkspaceQueue.vue'

defineProps<{
  conversing: boolean
  browserLanding: boolean
  browserNavigating: boolean
  isEmpty: boolean
  isStreaming: boolean
  petVisible: boolean
  showExternalCliDock: boolean
  externalCliChannelLabel: string
  externalCliActiveMode: string
  canHandoffToTerminal: boolean
  handoffPending: boolean
  loadError: AgentWorkspaceError | null
  loadErrorText: string
  pendingRun?: WorkspacePendingRun
  pendingRunProfileName?: string
  runDecision: 'approve' | 'reject' | null
  pendingTool: AgentToolConfirmRequest | null
  pendingGatewayOrigin?: 'current' | 'other' | 'external'
  voiceClip: DictationClip | null
  dictating: boolean
  voiceSendBlocked: boolean
  workspaceStatus?: ConversationWorkspaceStatus
  queueItems: WorkspaceQueuedInput[]
  queueHeld: boolean
  queueLimit: number
  queuePending: { queueId: string; action: WorkspaceQueueAction } | null
  resuming: boolean
  canSteer: boolean
  matchedSlashCommands: readonly WorkspaceExternalCliCommand[]
  slashActiveIndex: number
  attachments: AiAttachment[]
  attachOpenLabel: (name: string) => string
  attachPreviewProps: Record<string, unknown>
  dragover: boolean
  lifting: boolean
  composerBeamActive: boolean
  dictation: ReturnType<typeof useComposerDictation>
  composerPill: { label: string; icon?: ITuffIcon; effort?: string; scheduler?: string }
  sendState: SendState
  sendQueues: boolean
  composerModeSlot: 'mode' | 'scheduler'
  workspaceMode: ConversationWorkspaceMode
  profileId?: string
  profiles: AiAgentProfile[]
  profilesLoading: boolean
  profileSaving: string | null
  profilesError: boolean
  hasHistory: boolean
  schedulerLocked: boolean
  runStartedAt?: number
  runStep: RunStep
  thinkingLabel: string
  contextShare: number | null
  contextWindowText: string
  homeRecommendationsEnabled: boolean
  pushSteps: ChoiceStep[]
  pushSelected: string | undefined
  pushSkeleton: boolean
  pushLoadingRows: number
  pushSettling: boolean
  pushLabels: { prev: string; next: string }
  pushSlotStyle: Record<string, string | number>
}>()

const draft = defineModel<string>('draft', { required: true })
const permissionMode = defineModel<AgentToolsMode>('permissionMode', { required: true })
const deliveryMode = defineModel<WorkspaceQueueDeliveryMode>('deliveryMode', { required: true })
const browserMode = defineModel<'browse' | 'ask'>('browserMode', { required: true })
const pushStep = defineModel<number>('pushStep', { required: true })

const emit = defineEmits<{
  (event: 'reload-workspace'): void
  (event: 'approve-run'): void
  (event: 'reject-run'): void
  (event: 'approve-tool', remember: boolean): void
  (event: 'deny-tool', remember: boolean): void
  (event: 'voice-retry'): void
  (event: 'voice-send'): void
  (event: 'voice-dismiss'): void
  (event: 'sync-pet-surface'): void
  (event: 'queue-action', queueId: string, action: WorkspaceQueueAction): void
  (
    event: 'queue-update',
    queueId: string,
    text: string,
    attachments?: IntelligenceMessageAttachment[],
    keptAttachmentIds?: string[]
  ): void
  (event: 'queue-mode', queueId: string, mode: WorkspaceQueueDeliveryMode): void
  (event: 'queue-recall', item: WorkspaceQueuedInput): void
  (event: 'queue-resume'): void
  (event: 'select-slash-command', command: WorkspaceExternalCliCommand): void
  (event: 'input'): void
  (event: 'input-keydown', e: KeyboardEvent): void
  (event: 'box-keydown', e: KeyboardEvent): void
  (event: 'paste', e: ClipboardEvent): void
  (event: 'dragenter' | 'dragover' | 'dragleave' | 'drop', e: DragEvent): void
  (event: 'remove-attachment', id: string): void
  (event: 'add-files', files: File[]): void
  (event: 'send'): void
  (event: 'stop'): void
  (event: 'mic'): void
  (event: 'reset-approvals'): void
  (event: 'select-chat'): void
  (event: 'select-agent', profileId: string): void
  (event: 'toggle-profile', profile: AiAgentProfile, enabled: boolean): void
  (event: 'load-profiles'): void
  (event: 'handoff-terminal'): void
  (event: 'choose-push', payload: ChoiceSelectPayload): void
}>()

const { t } = useI18n()

const groupRef = ref<HTMLElement | null>(null)
const composerEl = ref<InstanceType<typeof TuffAIComposer> | null>(null)
const queueEl = ref<InstanceType<typeof HomeWorkspaceQueue> | null>(null)

const inputRef = computed(() => composerEl.value?.input ?? null)
const boxRef = computed(() => composerEl.value?.box ?? null)
const ghostRef = computed(() => composerEl.value?.ghost ?? null)
const queueRoot = computed(() => queueEl.value?.el ?? null)

defineExpose({
  group: groupRef,
  input: inputRef,
  box: boxRef,
  ghost: ghostRef,
  queueEl: queueRoot,
  focus: () => composerEl.value?.focus(),
  launch: () => composerEl.value?.launch()
})
</script>

<template>
  <div ref="groupRef" class="HomePage-ComposerGroup" :class="{ 'is-conversing': conversing }">
    <HomeComposerStackHead
      :load-error="loadError"
      :load-error-text="loadErrorText"
      :pending-run="pendingRun"
      :pending-run-profile-name="pendingRunProfileName"
      :run-decision="runDecision"
      :pending-tool="pendingTool"
      :pending-gateway-origin="pendingGatewayOrigin"
      :show-empty-voice-draft="isEmpty"
      :voice-clip="voiceClip"
      :dictating="dictating"
      :voice-send-blocked="voiceSendBlocked"
      @reload-workspace="emit('reload-workspace')"
      @approve-run="emit('approve-run')"
      @reject-run="emit('reject-run')"
      @approve-tool="emit('approve-tool', $event)"
      @deny-tool="emit('deny-tool', $event)"
      @voice-retry="emit('voice-retry')"
      @voice-send="emit('voice-send')"
      @voice-dismiss="emit('voice-dismiss')"
    />

    <div class="HomePage-ComposerDeck">
      <Transition
        name="home-queue"
        @after-enter="emit('sync-pet-surface')"
        @after-leave="emit('sync-pet-surface')"
      >
        <HomeWorkspaceQueue
          v-if="workspaceStatus && queueItems.length > 0"
          ref="queueEl"
          :items="queueItems"
          :status="workspaceStatus"
          :held="queueHeld"
          :limit="queueLimit"
          :pending="queuePending"
          :resuming="resuming"
          :can-steer="canSteer"
          @action="(id, action) => emit('queue-action', id, action)"
          @update="(id, text, atts, kept) => emit('queue-update', id, text, atts, kept)"
          @mode="(id, mode) => emit('queue-mode', id, mode)"
          @recall="emit('queue-recall', $event)"
          @resume="emit('queue-resume')"
        />
      </Transition>

      <HomeSlashCommandMenu
        :commands="matchedSlashCommands"
        :active-index="slashActiveIndex"
        @select="emit('select-slash-command', $event)"
      />

      <TuffAIComposer
        ref="composerEl"
        v-model:draft="draft"
        v-model:permission-mode="permissionMode"
        :placeholder="t(browserLanding ? 'browser.composerPlaceholder' : 'home.placeholder')"
        :attachments="attachments"
        :attach-open-label="attachOpenLabel"
        :attach-preview-props="attachPreviewProps"
        :input-disabled="browserNavigating"
        :dragover="dragover"
        :live="isStreaming"
        :lifting="lifting"
        :beam-active="composerBeamActive"
        :dictation="dictation"
        :model="composerPill"
        :send-state="sendState"
        :send-queues="sendQueues"
        :can-steer="canSteer"
        :delivery-mode="canSteer ? deliveryMode : 'queue'"
        @update:delivery-mode="deliveryMode = $event"
        @input="emit('input')"
        @input-keydown="emit('input-keydown', $event)"
        @box-keydown="emit('box-keydown', $event)"
        @paste="emit('paste', $event)"
        @dragenter="emit('dragenter', $event)"
        @dragover="emit('dragover', $event)"
        @dragleave="emit('dragleave', $event)"
        @drop="emit('drop', $event)"
        @remove="emit('remove-attachment', $event)"
        @files="emit('add-files', $event)"
        @send="emit('send')"
        @stop="emit('stop')"
        @mic="emit('mic')"
        @reset-approvals="emit('reset-approvals')"
      >
        <template #[composerModeSlot]>
          <HomeComposerModeSlot
            v-model:browser-mode="browserMode"
            :browser-landing="browserLanding"
            :browser-navigating="browserNavigating"
            :has-attachments="attachments.length > 0"
            :workspace-mode="workspaceMode"
            :profile-id="profileId"
            :profiles="profiles"
            :profiles-loading="profilesLoading"
            :profile-saving="profileSaving"
            :profiles-error="profilesError"
            :branch-on-change="hasHistory"
            :locked="schedulerLocked"
            @select-chat="emit('select-chat')"
            @select-agent="emit('select-agent', $event)"
            @toggle-profile="(profile, enabled) => emit('toggle-profile', profile, enabled)"
            @load-profiles="emit('load-profiles')"
          />
        </template>
      </TuffAIComposer>
    </div>

    <div
      v-if="showExternalCliDock"
      class="HomePage-ExternalCliDock"
      data-testid="external-cli-dock"
    >
      <HomeExternalCliBadges
        :channel-label="externalCliChannelLabel"
        :mode-label="externalCliActiveMode"
      />
      <HomeExternalCliHandoffButton
        v-if="canHandoffToTerminal"
        :pending="handoffPending"
        @handoff="emit('handoff-terminal')"
      />
    </div>

    <HomeRunDock
      v-if="!isEmpty && (isStreaming || contextShare !== null)"
      :streaming="isStreaming"
      :started-at="runStartedAt"
      :step="runStep"
      :verb="thinkingLabel"
      :context-share="contextShare"
      :context-window-text="contextWindowText"
      :hide-miko="petVisible"
    />

    <HomePushCardSlot
      v-model:step="pushStep"
      :visible="isEmpty && homeRecommendationsEnabled"
      :steps="pushSteps"
      :selected="pushSelected"
      :loading="pushSkeleton"
      :loading-rows="pushLoadingRows"
      :settling="pushSettling"
      :prev-label="pushLabels.prev"
      :next-label="pushLabels.next"
      :slot-style="pushSlotStyle"
      @select="emit('choose-push', $event)"
    />
    <slot v-if="browserLanding" name="browser-footer" />
  </div>
</template>

<style lang="scss" scoped>
.HomePage-ComposerGroup {
  --home-card-gap: 12px;
  --home-group-gap: var(--home-card-gap);
  display: flex;
  flex-direction: column;
  gap: var(--home-group-gap);
  align-items: center;
  width: 100%;
  min-width: 0;
  position: relative;
  z-index: var(--home-z-composer);

  &.is-conversing {
    position: absolute;
    right: 0;
    bottom: 12px;
    left: 0;
    --home-group-gap: 8px;
    gap: var(--home-group-gap);
    pointer-events: none;
  }
}

.HomePage-ComposerDeck {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  min-width: 0;
  pointer-events: none;
}

.HomePage-ExternalCliDock {
  display: flex;
  gap: 6px;
  align-items: center;
  justify-content: flex-end;
  width: var(--home-chat-lane-width);
  min-width: 0;
  padding: 0 12px;
  box-sizing: border-box;
  pointer-events: none;
}

@media (prefers-reduced-motion: no-preference) {
  .home-queue-enter-active {
    transition:
      opacity 0.28s cubic-bezier(0.16, 1, 0.3, 1),
      transform 0.28s cubic-bezier(0.16, 1, 0.3, 1);
  }

  .home-queue-leave-active {
    transition:
      opacity 0.18s cubic-bezier(0.4, 0, 1, 1),
      transform 0.18s cubic-bezier(0.4, 0, 1, 1);
  }
}

.home-queue-enter-from,
.home-queue-leave-to {
  opacity: 0;
  transform: translateY(20px) scale(0.98);
}

@media (prefers-reduced-motion: reduce) {
  .home-queue-enter-active,
  .home-queue-leave-active {
    transition: none;
  }
}
</style>
