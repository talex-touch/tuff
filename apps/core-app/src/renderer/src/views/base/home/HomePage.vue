<script lang="ts" name="HomePage" setup>
import { TxSelectionActions } from '@talex-touch/tuffex/selection-actions'
import { defineAsyncComponent, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { WORKSPACE_QUEUE_LIMIT } from '~/modules/conversation/useAgentWorkspace'
import { useHomePageController } from './composables/useHomePageController'
import { HOME_BODY_MIN_WIDTH, SIDE_PANEL_MIN_WIDTH } from './composables/useHomeSidePanel'
import HomeComposerRegion from './HomeComposerRegion.vue'
import HomeConversationStream from './HomeConversationStream.vue'
import HomeEmptyHead from './HomeEmptyHead.vue'
import HomePayloadModal from './HomePayloadModal.vue'
import HomeSendLiftOverlay from './HomeSendLiftOverlay.vue'
import HomeSidePanelSlot from './HomeSidePanelSlot.vue'
import HomeStageBlurs from './HomeStageBlurs.vue'
import HomeTopBar from './HomeTopBar.vue'
import HomePet from './pet/HomePet.vue'
import HomeExternalCliBadges from './workspace/HomeExternalCliBadges.vue'
import HomeExternalCliHandoffButton from './workspace/HomeExternalCliHandoffButton.vue'

const HomeOrchestrationController = defineAsyncComponent(
  () => import('./orchestration/HomeOrchestrationController.vue')
)

/**
 * The empty state and message stream share one composer node, preserving focus across the first
 * send. Main owns execution, durable history and queues; this page owns only the current view,
 * draft and the navigation-scoped effects of asynchronous submissions.
 */
const { t } = useI18n()

const props = withDefaults(
  defineProps<{
    browserLanding?: boolean
    browserActive?: boolean
    browserNavigate?: (input: string) => Promise<void>
  }>(),
  { browserLanding: false, browserActive: true }
)

const pageRef = ref<HTMLElement | null>(null)
const bodyRef = ref<HTMLElement | null>(null)
const selectionBarRef = ref<HTMLElement | null>(null)
const streamEl = ref<InstanceType<typeof HomeConversationStream> | null>(null)
const composerRegionEl = ref<InstanceType<typeof HomeComposerRegion> | null>(null)
const headEl = ref<InstanceType<typeof HomeEmptyHead> | null>(null)
const petEl = ref<InstanceType<typeof HomePet> | null>(null)
const liftOverlayEl = ref<InstanceType<typeof HomeSendLiftOverlay> | null>(null)

const {
  browserMode,
  browserNavigating,
  draft,
  streamFollowing,
  streamRef,
  conversationId,
  projectId,
  composerClearance,
  autoGrow,
  isHomeRoute,
  agentTools,
  agentToolsMode,
  resetRememberedApprovals,
  gatewayApprovals,
  pendingGatewayOrigin,
  workspaceErrorText,
  workspace,
  conversation,
  isCompacting,
  isEmpty,
  isStreaming,
  lastTurn,
  messages,
  petOn,
  petVisible,
  petHost,
  panels,
  lifting,
  dictation,
  streamItems,
  voiceSendBlocked,
  enteringMessages,
  sendQueues,
  sendState,
  composerBeamActive,
  toggleSpeak,
  speakStateOf,
  composerModeSlot,
  passageSelection,
  passageActions,
  runPassageAction,
  attachments,
  conversationTitle,
  opening,
  externalCli,
  pressSend,
  sendVoiceDraft,
  handleComposerKeydown,
  controls,
  pageActions,
  telemetry,
  sessionMetrics,
  lastTurnMetrics,
  headerRuntimeLabel,
  headerModelLabel,
  showTurnMetrics,
  isTurnFooterResting,
  sessionOrchestrationEnabled,
  showHomeTopBar,
  showExternalCliDock
} = useHomePageController({
  browserLanding: () => props.browserLanding,
  browserActive: () => props.browserActive,
  browserNavigate: props.browserNavigate,
  pageRef,
  bodyRef,
  selectionBarRef,
  streamEl,
  composerRegionEl,
  headEl,
  petEl,
  liftOverlayEl
})
</script>

<template>
  <div
    ref="pageRef"
    class="HomePage"
    :class="{
      conversing: !isEmpty,
      'is-resizing-panel': panels.isResizing.value,
      'has-orchestration': sessionOrchestrationEnabled
    }"
    :style="{
      '--home-composer-height': composerClearance,
      '--home-panel-width': `${panels.panelWidth.value}px`,
      '--home-panel-min-width': `${SIDE_PANEL_MIN_WIDTH}px`,
      '--home-body-min-width': `${HOME_BODY_MIN_WIDTH}px`
    }"
  >
    <HomeTopBar
      v-if="showHomeTopBar"
      :title="conversationTitle"
      :panel-open="panels.panelOpen.value"
      :session-metrics="sessionMetrics"
      :last-turn-metrics="lastTurnMetrics"
      :message-count="messages.length"
      :conversation-id="conversationId"
      :project-name="panels.currentProject.value?.name"
      :project-path="panels.currentProject.value?.rootPath"
      :workspace-cwd="panels.effectiveWorkspaceRoot.value"
      :context-occupancy-tokens="telemetry.contextOccupancyTokens.value"
      :context-window-tokens="telemetry.contextWindowTokens.value"
      :context-share="telemetry.contextShare.value"
      :runtime-label="headerRuntimeLabel"
      :model-label="headerModelLabel"
      :can-branch="controls.hasHistory.value && !workspace.busy.value && !controls.branching.value"
      :branching="controls.branching.value"
      @toggle-panel="panels.panelOpen.value = !panels.panelOpen.value"
      @branch="controls.branchTo({})"
    >
      <template
        v-if="
          externalCli.isExternalCliActive.value &&
          (externalCli.externalCliChannelLabel.value || externalCli.externalCliActiveMode.value)
        "
        #left-extra
      >
        <HomeExternalCliBadges
          :channel-label="externalCli.externalCliChannelLabel.value"
          :mode-label="externalCli.externalCliActiveMode.value"
        />
      </template>
      <template v-if="externalCli.canHandoffToTerminal.value" #actions-lead>
        <HomeExternalCliHandoffButton
          :pending="workspace.handoffPending.value"
          @handoff="externalCli.handleHandoffToTerminal()"
        />
      </template>
    </HomeTopBar>

    <HomeOrchestrationController
      v-if="sessionOrchestrationEnabled"
      :project-id="projectId"
      :conversation-id="conversationId"
      :workspace-mode="workspace.settings.value.mode"
      :active-profile-id="workspace.settings.value.profileId"
      :is-direct-executor="externalCli.isExternalCliActive.value"
      :executor-label="externalCli.activeSchedulerName.value"
      :launch-external-cli-in-herdr="externalCli.launchExternalCliInHerdr"
    />

    <div class="HomePage-Split">
      <div ref="bodyRef" class="HomePage-Body">
        <HomeStageBlurs :visible="!isEmpty" />
        <div
          class="HomePage-Center"
          :class="{ 'is-compact-head': isEmpty && !opening.homeRecommendationsEnabled.value }"
        >
          <Transition name="home-head">
            <HomeEmptyHead
              v-if="isEmpty"
              ref="headEl"
              :mark-hidden="petOn"
              :browser-landing="browserLanding"
              :opening-enabled="opening.homeRecommendationsEnabled.value"
              :phase="opening.openingPhase.value"
              :text="opening.openingText.value"
              :source="opening.openingSource.value"
              :busy="opening.openingBusy.value"
              :loading-label="opening.pushLabels.value.openingLoading"
            />
          </Transition>

          <HomeConversationStream
            ref="streamEl"
            v-model:following="streamFollowing"
            :visible="!isEmpty"
            :conversation-id="conversationId"
            :stream-items="streamItems"
            :messages="messages"
            :is-streaming="isStreaming"
            :is-compacting="isCompacting"
            :panel-open="panels.panelOpen.value"
            :entering-messages="enteringMessages"
            :branching="controls.branching.value"
            :show-turn-metrics="showTurnMetrics"
            :dictation-clip="dictation.clip.value"
            :dictating="dictation.active.value"
            :voice-send-blocked="voiceSendBlocked"
            :is-turn-footer-resting="isTurnFooterResting"
            :can-branch-from="controls.canBranchFrom"
            :speak-state-of="speakStateOf"
            @voice-retry="dictation.recognizeClip()"
            @voice-send="sendVoiceDraft()"
            @voice-dismiss="dictation.dismissClip()"
            @retry="conversation.retry()"
            @regenerate="conversation.retry()"
            @speak="toggleSpeak"
            @branch="controls.branchTo({ messageId: $event })"
            @code-preview="panels.showCodePreview"
            @code-run="pageActions.runCodeInTerminal"
          />

          <HomePayloadModal />

          <HomeComposerRegion
            ref="composerRegionEl"
            v-model:draft="draft"
            v-model:permission-mode="agentToolsMode"
            v-model:delivery-mode="externalCli.steerDeliveryMode.value"
            v-model:browser-mode="browserMode"
            v-model:push-step="opening.pushStep.value"
            :conversing="!isEmpty"
            :browser-landing="browserLanding"
            :browser-navigating="browserNavigating"
            :is-empty="isEmpty"
            :is-streaming="isStreaming"
            :pet-visible="petVisible"
            :show-external-cli-dock="showExternalCliDock"
            :external-cli-channel-label="externalCli.externalCliChannelLabel.value"
            :external-cli-active-mode="externalCli.externalCliActiveMode.value"
            :can-handoff-to-terminal="externalCli.canHandoffToTerminal.value"
            :handoff-pending="workspace.handoffPending.value"
            :load-error="workspace.loadError.value"
            :load-error-text="
              workspace.loadError.value ? workspaceErrorText(workspace.loadError.value) : ''
            "
            :pending-run="workspace.state.value?.pendingRun"
            :pending-run-profile-name="controls.pendingRunProfileName.value"
            :run-decision="workspace.runDecision.value"
            :pending-tool="agentTools.pending.value"
            :pending-gateway-origin="pendingGatewayOrigin"
            :voice-clip="dictation.clip.value"
            :dictating="dictation.active.value"
            :voice-send-blocked="voiceSendBlocked"
            :workspace-status="workspace.state.value?.status"
            :queue-items="workspace.queue.value"
            :queue-held="workspace.state.value?.queueHeld ?? false"
            :queue-limit="WORKSPACE_QUEUE_LIMIT"
            :queue-pending="workspace.queuePending.value"
            :resuming="workspace.resuming.value"
            :can-steer="externalCli.canSteer.value"
            :matched-slash-commands="externalCli.matchedSlashCommands.value"
            :slash-active-index="externalCli.slashActiveIndex.value"
            :attachments="attachments.pendingAttachments.value"
            :attach-open-label="attachments.attachOpenLabel"
            :attach-preview-props="attachments.attachPreviewProps.value"
            :dragover="attachments.isDragover.value"
            :lifting="lifting"
            :composer-beam-active="composerBeamActive"
            :dictation="dictation"
            :composer-pill="externalCli.composerPill.value"
            :send-state="sendState"
            :send-queues="sendQueues"
            :composer-mode-slot="composerModeSlot"
            :workspace-mode="workspace.settings.value.mode"
            :profile-id="workspace.settings.value.profileId"
            :profiles="workspace.profiles.value"
            :profiles-loading="workspace.profilesLoading.value"
            :profile-saving="workspace.profileSaving.value"
            :profiles-error="workspace.profilesError.value"
            :has-history="controls.hasHistory.value"
            :scheduler-locked="workspace.busy.value || controls.branching.value"
            :run-started-at="telemetry.runStartedAt.value"
            :run-step="telemetry.runStep.value"
            :thinking-label="telemetry.thinkingTicker.activeLabel.value"
            :context-share="telemetry.contextShare.value"
            :context-window-text="telemetry.contextWindowText.value"
            :home-recommendations-enabled="opening.homeRecommendationsEnabled.value"
            :push-steps="opening.pushSteps.value"
            :push-selected="opening.pushSelected.value"
            :push-skeleton="opening.pushSkeleton.value"
            :push-loading-rows="opening.pushLoadingRows.value"
            :push-settling="opening.pushSettling.value"
            :push-labels="opening.pushLabels.value"
            :push-slot-style="opening.pushSlotStyle.value"
            @reload-workspace="workspace.reload()"
            @approve-run="workspace.approveRun()"
            @reject-run="workspace.rejectRun()"
            @approve-tool="agentTools.approve($event)"
            @deny-tool="agentTools.deny($event)"
            @voice-retry="dictation.recognizeClip()"
            @voice-send="sendVoiceDraft()"
            @voice-dismiss="dictation.dismissClip()"
            @sync-pet-surface="petEl?.syncSurface()"
            @queue-action="workspace.queueAction"
            @queue-update="workspace.updateQueued"
            @queue-mode="workspace.setQueuedDeliveryMode"
            @queue-recall="pageActions.recallQueuedItem"
            @queue-resume="workspace.resume()"
            @select-slash-command="externalCli.applySlashCommand"
            @input="autoGrow"
            @input-keydown="externalCli.handleComposerInputKeydown"
            @box-keydown="handleComposerKeydown"
            @paste="attachments.onPaste"
            @dragenter="attachments.onDragEnter"
            @dragover="attachments.onDragOver"
            @dragleave="attachments.onDragLeave"
            @drop="attachments.onDrop"
            @remove-attachment="attachments.removeAttachment"
            @add-files="attachments.addFiles"
            @send="pressSend"
            @stop="conversation.stop()"
            @mic="dictation.toggle()"
            @reset-approvals="resetRememberedApprovals"
            @select-chat="controls.selectMode('chat')"
            @select-agent="controls.selectAgentProfile"
            @toggle-profile="workspace.setProfileEnabled"
            @load-profiles="workspace.loadProfiles()"
            @handoff-terminal="externalCli.handleHandoffToTerminal()"
            @choose-push="opening.choosePush"
          >
            <template v-if="browserLanding" #browser-footer>
              <slot name="browser-footer" />
            </template>
          </HomeComposerRegion>
        </div>
      </div>

      <HomeSidePanelSlot
        :open="panels.panelOpen.value"
        :resizing="panels.isResizing.value"
        :width="panels.panelWidth.value"
        :dock-to-shell="!browserLanding"
        :active="isHomeRoute"
        :messages="messages"
        :conversation-id="conversationId"
        :workspace-root="panels.effectiveWorkspaceRoot.value"
        :git-available="panels.gitAvailable.value"
        :context="workspace.state.value?.context"
        :turn="lastTurn"
        :activity-turns="telemetry.activityTurns.value"
        :limits="telemetry.modelLimits.value"
        :gateway="gatewayApprovals"
        :pending-run="workspace.state.value?.pendingRun"
        :loading="workspace.loading.value"
        :ai-streaming="isStreaming"
        :tabs="panels.tabs.value"
        :active-tab-id="panels.activeTabId.value"
        :recent-items="panels.recentItems.value"
        @locate="streamRef?.scrollToIndex($event)"
        @select-tab="panels.selectTab"
        @close-tab="panels.closeTab"
        @close-other-tabs="panels.closeOtherTabs"
        @close-all-tabs="panels.closeAllTabs"
        @close-panel="panels.panelOpen.value = false"
        @open-launcher="panels.openLauncher"
        @open-tool="panels.openWorkspaceTool"
        @open-file-picker="panels.pickAndOpenFileInSidebar"
        @open-file="
          panels.openFileInSidebar({
            absolutePath: $event.path,
            displayPath: $event.displayPath,
            line: $event.line
          })
        "
        @open-web="panels.openWebInSidebar"
        @open-blank-browser="panels.openBlankWebTab(t('home.sidePanel.browser'))"
        @update-web-tab="panels.updateWebTab"
        @update-file-tab="panels.updateFileTab"
        @open-web-in-browser="panels.openWebInBuiltInBrowser"
        @open-file-in-browser="
          panels.openFileInBuiltInBrowser({
            absolutePath: $event.path,
            displayPath: $event.displayPath,
            line: $event.line
          })
        "
        @open-web-external="panels.openWebExternal"
        @start-resize="panels.startResize"
        @reset-width="panels.resetWidth"
        @remove-recent="panels.removeRecentItem"
        @clear-recents="panels.clearRecentItems"
        @ai-action="pageActions.handleFileAiAction"
        @capture-page="pageActions.handleBrowserPageCapture"
        @deferred-notes-ready="pageActions.handleDeferredNotesReady"
      />
    </div>

    <Transition name="home-pet">
      <HomePet v-if="petVisible" ref="petEl" :host="petHost" />
    </Transition>
    <HomeSendLiftOverlay ref="liftOverlayEl" />

    <TxSelectionActions
      v-if="passageSelection"
      ref="selectionBarRef"
      :selection="passageSelection"
      :actions="passageActions"
      :aria-label="t('home.selectionActions')"
      hide-prompt
      @action="runPassageAction"
    />
  </div>
</template>

<style lang="scss" scoped>
.HomePage {
  position: relative;
  --home-panel-width: 460px;
  --home-panel-min-width: 320px;
  --home-body-min-width: 480px;
  --home-chat-lane-width: min(720px, calc(100% - clamp(40px, 8%, 64px)));
  --home-z-leaving: 0;
  --home-z-flight: 1;
  --home-z-topblur: 4;
  --home-z-bottomblur: 4;
  --home-z-topbar: 6;
  --home-z-composer: 8;
  --home-z-lift: 9;
  --home-live-stops: #0894ff, #c959dd 27%, #ff2e54 52%, #ff9004 74%, #0894ff;
  --tx-color-primary: var(--shell-primary);
  --tx-color-danger: var(--shell-danger);
  --tx-color-success: var(--shell-primary);
  --tx-text-color-primary: var(--shell-text-primary);
  --tx-text-color-secondary: var(--shell-text-muted);
  --tx-text-color-placeholder: var(--shell-text-muted);
  --tx-border-color: var(--shell-border-strong);
  --tx-border-color-light: var(--shell-border);
  --tx-border-color-lighter: var(--shell-border);
  --tx-fill-color: var(--shell-surface);
  --tx-fill-color-light: var(--shell-surface);
  --tx-fill-color-lighter: var(--shell-surface);
  --tx-fill-color-darker: var(--shell-surface-2);
  --tx-fill-color-blank: var(--shell-bg);
  --tx-bg-color: var(--shell-bg);
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  grid-template-rows: auto minmax(0, 1fr);
  width: 100%;
  height: 100%;
  container-type: inline-size;
  overflow: hidden;

  &.has-orchestration {
    grid-template-columns: minmax(0, 1fr) auto auto;
    grid-template-rows: auto auto minmax(0, 1fr);
  }

  &.is-resizing-panel {
    user-select: none;
    cursor: col-resize;
  }
}

:deep(.HomeTopBar) {
  grid-column: 1;
  grid-row: 1;
  position: relative;
  z-index: var(--home-z-topbar);
}

.HomePage-Split {
  display: contents;
}

.HomePage-Body {
  grid-column: 1;
  grid-row: 2;
  min-width: 0;
  min-height: 0;
  overflow-y: auto;
  position: relative;

  .HomePage.has-orchestration & {
    grid-row: 3;
  }

  .HomePage.conversing:not(.has-orchestration) & {
    grid-row: 1 / -1;
    overflow: hidden;
  }

  .HomePage.conversing.has-orchestration & {
    overflow: hidden;
  }
}

@container (max-width: 800px) {
  .HomePage.has-orchestration :deep(.HomePage-PanelSlot:not(.is-shell-docked)) {
    grid-row: 4;
  }
}

.HomePage-Center {
  display: flex;
  flex-direction: column;
  gap: 20px;
  align-items: center;
  justify-content: center;
  min-height: 100%;
  padding-bottom: 16px;
  position: relative;

  &.is-compact-head {
    gap: 36px;
  }

  .HomePage.conversing & {
    gap: 16px;
    justify-content: flex-start;
    height: 100%;
    min-height: 0;
    padding-bottom: 0;
  }
}

.home-head-leave-active {
  transition:
    opacity 0.28s cubic-bezier(0.22, 1, 0.36, 1),
    transform 0.28s cubic-bezier(0.22, 1, 0.36, 1);
}

.home-head-leave-to {
  opacity: 0;
  transform: translateY(-14px) scale(0.98);
}

.home-head-enter-active {
  transition:
    opacity 0.4s cubic-bezier(0.22, 1, 0.36, 1) 0.42s,
    transform 0.4s cubic-bezier(0.22, 1, 0.36, 1) 0.42s,
    filter 0.4s cubic-bezier(0.22, 1, 0.36, 1) 0.42s;
}

.home-head-enter-from {
  opacity: 0;
  transform: translateY(10px) scale(0.985);
  filter: blur(8px);
}

.home-pet-enter-active {
  transition: opacity 0.28s cubic-bezier(0.22, 1, 0.36, 1) 0.42s;

  :deep(.HomePet-Button) {
    pointer-events: none;
  }
}

.home-pet-enter-from {
  opacity: 0;
}

@property --home-glow-on {
  syntax: '<number>';
  inherits: true;
  initial-value: 0;
}

:deep(.is-file-path),
:deep(.is-web-link) {
  color: var(--shell-primary);
  text-decoration: underline dotted;
  text-decoration-thickness: 1px;
  text-underline-offset: 3px;
  cursor: pointer;

  &:hover {
    text-decoration-style: solid;
    background: color-mix(in srgb, var(--shell-primary) 10%, transparent);
  }
}

:deep(.is-command-path-clickable) {
  cursor: pointer !important;
  text-decoration: underline solid !important;
  text-underline-offset: 3px !important;
}

@media (prefers-reduced-motion: reduce) {
  .home-head-leave-active,
  .home-head-enter-active,
  .home-pet-enter-active {
    transition: none;
  }
}
</style>
