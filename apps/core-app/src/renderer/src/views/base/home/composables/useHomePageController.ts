import type { Ref } from 'vue'
import type HomeComposerRegion from '../HomeComposerRegion.vue'
import type HomeConversationStream from '../HomeConversationStream.vue'
import type HomeEmptyHead from '../HomeEmptyHead.vue'
import type HomeSendLiftOverlay from '../HomeSendLiftOverlay.vue'
import type HomePet from '../pet/HomePet.vue'
import { aggregateTurnMetrics } from '@talex-touch/intelligence-uikit/utils'
import { useIntelligenceSdk } from '@talex-touch/utils/renderer'
import { computed, nextTick, provide, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import {
  isBetaFeatureEnabled,
  isSessionOrchestrationEnabled
} from '../../../../../../shared/beta-features'
import { readPersistedModel } from '~/modules/conversation/conversation-settings'
import { useConversationHistory } from '~/modules/conversation/useConversationHistory'
import { isModelCompatibleWithScheduler } from '~/modules/conversation/useModelOptions'
import { useShellRightSidebar } from '~/modules/layout/useShellRightSidebar'
import { appSetting } from '~/modules/storage/app-storage'
import { petEnabled } from '../pet/pet-settings'
import { homeMessageContextKey } from './home-message-context'
import { toTurnMetrics } from './turn-metrics-labels'
import { useConversationRestore } from './useConversationRestore'
import { useConversationTitle } from './useConversationTitle'
import { useHomeAttachments } from './useHomeAttachments'
import { useHomeCommands } from './useHomeCommands'
import { useHomeComposerLayout } from './useHomeComposerLayout'
import { useHomeDictation } from './useHomeDictation'
import { useHomeExternalCli } from './useHomeExternalCli'
import { useHomeOpening } from './useHomeOpening'
import { useHomePageActions } from './useHomePageActions'
import { useHomePreviewPanels } from './useHomePreviewPanels'
import { useHomeRunTelemetry } from './useHomeRunTelemetry'
import { useHomeSendChoreography } from './useHomeSendChoreography'
import { useHomeSubmit } from './useHomeSubmit'
import { useHomeWorkspaceSession } from './useHomeWorkspaceSession'
import { useLeavingHead } from './useLeavingHead'
import { useMessageParts } from './useMessageParts'
import { usePassageSelection } from './usePassageSelection'
import { useReadAloud } from './useReadAloud'
import { useSendState } from './useSendState'
import { useTurnMetrics } from './useTurnMetrics'
import { useWorkspaceControls } from './useWorkspaceControls'

export interface UseHomePageControllerOptions {
  browserLanding: () => boolean
  browserActive: () => boolean
  browserNavigate?: (input: string) => Promise<void>
  pageRef: Ref<HTMLElement | null>
  bodyRef: Ref<HTMLElement | null>
  selectionBarRef: Ref<HTMLElement | null>
  streamEl: Ref<InstanceType<typeof HomeConversationStream> | null>
  composerRegionEl: Ref<InstanceType<typeof HomeComposerRegion> | null>
  headEl: Ref<InstanceType<typeof HomeEmptyHead> | null>
  petEl: Ref<InstanceType<typeof HomePet> | null>
  liftOverlayEl: Ref<InstanceType<typeof HomeSendLiftOverlay> | null>
}

/**
 * Central state & lifecycle coordinator for `HomePage.vue`, keeping the SFC focused on layout
 * composition while preserving all workspace, external CLI, telemetry, side-panel, and
 * orchestration bindings.
 */
export function useHomePageController(options: UseHomePageControllerOptions) {
  const { t, locale } = useI18n()
  const router = useRouter()

  const browserMode = ref<'browse' | 'ask'>('browse')
  const browserNavigating = ref(false)
  const draft = ref('')
  const streamFollowing = ref(true)
  const conversationId = ref<string | null>(null)
  const projectId = ref<string | null>(null)

  const streamRef = computed(() => options.streamEl.value?.stream ?? null)
  const inputRef = computed(() => options.composerRegionEl.value?.input ?? null)
  const composerRef = computed(() => options.composerRegionEl.value?.box ?? null)
  const draftGhostRef = computed(() => options.composerRegionEl.value?.ghost ?? null)
  const composerGroupRef = computed(() => options.composerRegionEl.value?.group ?? null)
  const headRef = computed(() => options.headEl.value?.el ?? null)

  const { composerClearance, autoGrow, collapseDraft, bubbleMaxWidth } = useHomeComposerLayout({
    input: inputRef,
    composer: composerRef,
    composerGroup: composerGroupRef
  })

  const session = useHomeWorkspaceSession({
    browserLanding: options.browserLanding,
    browserActive: options.browserActive,
    conversationId,
    projectId
  })

  const {
    isHomeRoute,
    modelRouting,
    ensureModelOptionsLoaded,
    agentTools,
    agentToolsMode,
    resetRememberedApprovals,
    gatewayApprovals,
    pendingGatewayOrigin,
    workspaceErrorText,
    reportSubmitError,
    workspace,
    modelScope,
    conversation,
    composerModel
  } = session

  const { isCompacting, isEmpty, isStreaming, lastTurn, messages } = conversation
  const petOn = computed(() => petEnabled.value)
  const petVisible = computed(() => petOn.value && isEmpty.value)

  watch([conversationId, isEmpty], () => {
    streamFollowing.value = true
  })

  const { dockHost: rightSidebarDockHost } = useShellRightSidebar()

  function resolveSidePanelAvailableWidth(): number | undefined {
    if (!options.browserLanding() && rightSidebarDockHost.value) {
      const mainWidth =
        options.pageRef.value?.closest<HTMLElement>('.AppShell-View')?.clientWidth ??
        options.pageRef.value?.closest<HTMLElement>('.AppShell-Main')?.clientWidth ??
        0
      const rightWidth = rightSidebarDockHost.value.clientWidth
      const combined = mainWidth + rightWidth
      if (combined > 0) return combined
    }
    const pageWidth = options.pageRef.value?.clientWidth
    return pageWidth && pageWidth > 0 ? pageWidth : undefined
  }

  const workspaceRoot = computed(() => workspace.state.value?.workspaceRoot)

  const panels = useHomePreviewPanels({
    conversationId,
    projectId,
    workspaceRoot,
    messages,
    bodyRef: options.bodyRef,
    getSidePanelAvailableWidth: resolveSidePanelAvailableWidth
  })

  const submitState = useSendState({ choreography: () => choreography })
  const { sending, lifting, openingHold } = submitState

  const { dictation, streamItems, voiceSendBlocked } = useHomeDictation({
    draft,
    input: () => inputRef.value,
    messages,
    isStreaming,
    isHomeRoute,
    sending,
    workspaceLoading: workspace.loading,
    workspaceLoadError: workspace.loadError,
    router,
    onTextChange: autoGrow,
    onLeaveHome: () => submitState.invalidatePageSubmission()
  })

  const {
    choreography,
    enteringMessages,
    canSend,
    sendQueues,
    sendState,
    composerBeamActive,
    setConversationLoading
  } = useHomeSendChoreography({
    browserLanding: options.browserLanding,
    isHomeRoute,
    isEmpty,
    isStreaming,
    messages,
    conversationId,
    draft,
    browserNavigating,
    dictationActive: () => dictation.active.value,
    workspace,
    pendingTool: () => agentTools.pending.value,
    submitState,
    host: () => options.pageRef.value,
    composerGroup: () => composerGroupRef.value,
    composer: () => composerRef.value,
    liftOverlay: () => options.liftOverlayEl.value?.overlay() ?? null
  })

  const intelligenceSdk = useIntelligenceSdk()
  const { toggleSpeak, speakStateOf } = useReadAloud()
  const history = useConversationHistory()
  const composerModeSlot = computed<'mode' | 'scheduler'>(() =>
    options.browserLanding() ? 'mode' : 'scheduler'
  )

  const messageParts = useMessageParts({
    submit: (text, attachments, sendOptions) => workspace.submit(text, attachments, sendOptions),
    openExternal: async (url) => {
      panels.openWebInSidebar(url)
    },
    clearDraft: () => {
      draft.value = ''
    },
    onSubmitError: reportSubmitError
  })

  const { passageSelection, passageActions, runPassageAction } = usePassageSelection({
    body: options.bodyRef,
    bar: options.selectionBarRef,
    input: inputRef,
    draft,
    conversationId,
    autoGrow,
    onAskAi: async () => {
      await nextTick()
      if (!options.browserLanding() && canSend.value) {
        await submit()
      }
    }
  })

  const { measureLeavingHead, pinLeavingHead } = useLeavingHead(headRef)

  const attachments = useHomeAttachments({
    isActive: () => isHomeRoute.value,
    onAdd: () => {
      if (options.browserLanding()) browserMode.value = 'ask'
    },
    focusInput: () => inputRef.value?.focus()
  })

  const { generatedTitle, conversationTitle } = useConversationTitle({
    messages,
    conversationId,
    busy: () => workspace.busy.value,
    history,
    sdk: intelligenceSdk
  })

  const { resetBlankConversation } = useConversationRestore({
    browserLanding: options.browserLanding,
    isHomeRoute,
    conversationId,
    projectId,
    generatedTitle,
    workspace,
    history,
    projectStore: panels.projectStore,
    composer: () => composerRef.value,
    stream: () => streamRef.value,
    focusInput: () => inputRef.value?.focus(),
    resetConversation: () => conversation.reset(),
    submitState,
    invalidateChoreography: () => choreography.invalidate(),
    playComposerFlip: (deltaY) => choreography.playComposerFlip(deltaY),
    measureLeavingHead,
    pinLeavingHead,
    onThreadChange: (next, previous) => {
      dictation.cancel({ restore: false })
      if (submitState.isOwnMintedChange(next, previous)) return
      dictation.dismissClip()
    }
  })

  const opening = useHomeOpening({
    openingHold,
    browserLanding: options.browserLanding,
    isEmpty,
    conversationId,
    projectId,
    routing: () => modelRouting.value,
    routingReady: () => ensureModelOptionsLoaded(),
    draft,
    input: inputRef,
    autoGrow,
    submit: () => submit()
  })

  const externalCli = useHomeExternalCli({
    browserLanding: options.browserLanding,
    conversationId,
    isStreaming,
    draft,
    inputRef,
    autoGrow,
    handleKeydown: (event) => handleKeydown(event),
    workspace,
    modelScope,
    composerModel,
    effectiveWorkspaceRoot: panels.effectiveWorkspaceRoot,
    currentProject: panels.currentProject,
    router
  })

  watch(
    () => workspace.queue.value.length,
    () => {
      void nextTick(() => options.petEl.value?.syncSurface())
    }
  )

  const { submit, pressSend, sendVoiceDraft, handleKeydown, handleComposerKeydown } = useHomeSubmit(
    {
      onSent: (text) => options.petEl.value?.notifySend(text),
      submitState,
      browserLanding: options.browserLanding,
      browserNavigate: options.browserNavigate,
      browserMode,
      browserNavigating,
      isHomeRoute,
      isEmpty,
      conversationId,
      messages,
      draft,
      pendingAttachments: attachments.pendingAttachments,
      canSend,
      voiceSendBlocked,
      sendQueues,
      deliveryMode: () =>
        externalCli.canSteer.value ? externalCli.steerDeliveryMode.value : 'queue',
      imageInputAccepted: () => modelScope.resolvedChoice.value?.binding.imageInput.accepted,
      homeRecommendationsEnabled: opening.homeRecommendationsEnabled,
      opening: opening.openingSnapshot,
      push: opening.push,
      workspace,
      dictation,
      history,
      choreography,
      stream: () => streamRef.value,
      input: () => inputRef.value,
      composer: () => composerRef.value,
      draftGhost: () => draftGhostRef.value,
      launchSendKey: () => options.composerRegionEl.value?.launch(),
      autoGrow,
      collapseDraft,
      bubbleMaxWidth,
      measureLeavingHead,
      pinLeavingHead,
      resetBlankConversation,
      setConversationLoading,
      reportSubmitError
    }
  )

  const controls = useWorkspaceControls({
    workspace,
    messages,
    conversationId,
    history,
    onSubmitError: reportSubmitError,
    onClearMismatchedModel: (targetProfileId) => {
      const persisted = readPersistedModel()
      if (persisted && !isModelCompatibleWithScheduler(persisted, 'agent', targetProfileId)) {
        modelScope.select(null)
      }
    }
  })

  const telemetry = useHomeRunTelemetry({
    messages,
    isStreaming,
    resolvedChoice: modelScope.resolvedChoice,
    locale
  })

  const sessionMetrics = computed(() => aggregateTurnMetrics(messages.value))
  const lastTurnMetrics = computed(() => toTurnMetrics(lastTurn.value, t))
  const headerProjectName = computed(() => panels.currentProject.value?.name)
  const headerRuntimeLabel = computed(() => externalCli.activeSchedulerName.value || undefined)
  const headerModelLabel = computed(
    () => lastTurn.value?.model || externalCli.composerPill.value?.label || undefined
  )

  const pageActions = useHomePageActions({
    browserLanding: options.browserLanding,
    isHomeRoute,
    conversationId,
    draft,
    canSend,
    canSteer: externalCli.canSteer,
    steerDeliveryMode: externalCli.steerDeliveryMode,
    effectiveWorkspaceRoot: panels.effectiveWorkspaceRoot,
    inputRef,
    streamTweenToBottom: () => void streamRef.value?.tweenToBottom(280),
    focusComposer: () => options.composerRegionEl.value?.focus(),
    autoGrow,
    submit,
    workspace,
    reportSubmitError,
    panelOpen: panels.panelOpen,
    projectName: headerProjectName,
    sessionMetrics,
    lastTurnMetrics,
    contextOccupancyTokens: telemetry.contextOccupancyTokens,
    contextWindowTokens: telemetry.contextWindowTokens,
    contextShare: telemetry.contextShare,
    runtimeLabel: headerRuntimeLabel,
    modelLabel: headerModelLabel,
    messages,
    hasHistory: controls.hasHistory,
    branching: controls.branching,
    branchTo: controls.branchTo
  })

  provide(homeMessageContextKey, {
    ...messageParts,
    attachPreviewProps: attachments.attachPreviewProps,
    attachOpenLabel: attachments.attachOpenLabel,
    thinkingVerb: telemetry.thinkingTicker.activeVerb,
    thinkingLabel: telemetry.thinkingTicker.activeLabel
  })

  const { showTurnMetrics, isTurnFooterResting } = useTurnMetrics(messages)

  const browserWorkspaceEnabled = computed(() =>
    isBetaFeatureEnabled(appSetting, 'browserWorkspace')
  )
  const sessionOrchestrationEnabled = computed(
    () => !options.browserLanding() && isSessionOrchestrationEnabled(appSetting)
  )
  const showHomeTopBar = computed(() => !options.browserLanding() && !browserWorkspaceEnabled.value)
  const showExternalCliDock = computed(
    () =>
      !showHomeTopBar.value &&
      !options.browserLanding() &&
      !isEmpty.value &&
      externalCli.isExternalCliActive.value &&
      Boolean(
        externalCli.externalCliChannelLabel.value ||
        externalCli.externalCliActiveMode.value ||
        externalCli.canHandoffToTerminal.value
      )
  )

  const petHost = {
    stage: () => options.pageRef.value,
    body: () => options.bodyRef.value,
    box: () => options.composerRegionEl.value?.queueEl ?? composerRef.value ?? null,
    input: () => inputRef.value,
    empty: () => isEmpty.value,
    head: () => headRef.value,
    activity: () => {
      if (!isStreaming.value) return 'idle' as const
      if (telemetry.runStep.value.kind === 'writing') return 'writing' as const
      if (telemetry.runStep.value.kind === 'tool') return 'running' as const
      return 'thinking' as const
    }
  }

  useHomeCommands({
    isHomeRoute,
    browserLanding: options.browserLanding,
    panelOpen: panels.panelOpen,
    focusComposer: () => inputRef.value?.focus(),
    canSend: () => canSend.value || (dictation.active.value && !isStreaming.value),
    send: pressSend,
    isStreaming: () => isStreaming.value,
    stop: () => conversation.stop()
  })

  return {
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
  }
}
