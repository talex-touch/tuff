import type { TxAiTurnMetrics } from '@talex-touch/intelligence-uikit'
import type { CodeRunPayload } from '@talex-touch/tuffex-ai/code-stream'
import type {
  WorkspaceQueueDeliveryMode,
  WorkspaceQueuedInput
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { ComputedRef, Ref } from 'vue'
import type { WorkspaceFileAiActionPayload } from '~/components/preview/workspace-file-tree'
import type { TdsCanvasDeferredNotesReadyPayload } from '~/components/tds-canvas/types'
import type { UseAgentWorkspaceReturn } from '~/modules/conversation/useAgentWorkspace'
import type { ConversationMessage } from '~/modules/conversation/useHomeConversation'
import type { BrowserPageCapturePayload } from '../preview/HomeSideBrowserPane.vue'
import { nextTick, onActivated, onBeforeUnmount, onDeactivated, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { useShellStageActions } from '~/modules/layout/useShellStageActions'
import { useShellTerminal } from '~/modules/layout/useShellTerminal'

export interface UseHomePageActionsOptions {
  browserLanding: () => boolean
  isHomeRoute: ComputedRef<boolean>
  conversationId: Ref<string | null>
  draft: Ref<string>
  canSend: ComputedRef<boolean>
  canSteer: ComputedRef<boolean>
  steerDeliveryMode: Ref<WorkspaceQueueDeliveryMode>
  effectiveWorkspaceRoot: ComputedRef<string | undefined>
  inputRef: ComputedRef<HTMLTextAreaElement | null>
  streamTweenToBottom: () => void
  focusComposer: () => void
  autoGrow: () => void
  submit: () => Promise<void>
  workspace: UseAgentWorkspaceReturn
  reportSubmitError: (error: unknown) => void
  panelOpen: Ref<boolean>
  projectName: ComputedRef<string | undefined>
  sessionMetrics: ComputedRef<TxAiTurnMetrics | undefined>
  lastTurnMetrics: ComputedRef<TxAiTurnMetrics | undefined>
  contextOccupancyTokens: ComputedRef<number>
  contextWindowTokens: ComputedRef<number>
  contextShare: ComputedRef<number | null>
  runtimeLabel: ComputedRef<string | undefined>
  modelLabel: ComputedRef<string | undefined>
  messages: Ref<ConversationMessage[]>
  hasHistory: ComputedRef<boolean>
  branching: Ref<boolean>
  branchTo: (options: { messageId?: string }) => Promise<void>
}

/**
 * Owns Home's cross-pane action bridges: running code snippets in Shell Terminal, handling side-panel
 * file AI actions, capturing browser page context into the composer, deferred canvas note toasts,
 * recalling queued inputs, and registering shell stage actions across keep-alive lifecycles.
 */
export function useHomePageActions(options: UseHomePageActionsOptions) {
  const { t } = useI18n()
  const { runCommand: runTerminalCommand } = useShellTerminal()

  function runCodeInTerminal(payload: CodeRunPayload): void {
    runTerminalCommand(payload.code, {
      cwd: options.effectiveWorkspaceRoot.value,
      lang: payload.lang
    })
  }

  async function runFileAiAction(payload: WorkspaceFileAiActionPayload): Promise<boolean> {
    const prompt = payload.prompt.trim()
    if (!prompt) return false

    if (payload.mode === 'quote') {
      const existing = options.draft.value.replace(/\s+$/, '')
      options.draft.value = existing ? `${existing}\n\n${payload.prompt}` : payload.prompt
      await nextTick()
      const input = options.inputRef.value
      if (input) {
        input.focus()
        input.selectionStart = input.value.length
        input.selectionEnd = input.value.length
        options.autoGrow()
      }
      return true
    }

    if (options.conversationId.value && (options.draft.value.trim() || payload.autoApply)) {
      try {
        await options.workspace.submit(prompt)
        void nextTick(() => options.streamTweenToBottom())
        return true
      } catch (error) {
        options.reportSubmitError(error)
        return false
      }
    }

    const prevDraft = options.draft.value
    const nextDraft = prevDraft.trim() ? `${prevDraft.replace(/\s+$/, '')}\n\n${prompt}` : prompt
    options.draft.value = nextDraft
    await nextTick()
    if (!options.canSend.value) {
      options.draft.value = prevDraft
      return false
    }
    await options.submit()
    if (options.draft.value === nextDraft) {
      options.draft.value = prevDraft
      return false
    }
    return true
  }

  function handleFileAiAction(payload: WorkspaceFileAiActionPayload): void {
    const result = runFileAiAction(payload)
    if (payload.settle) {
      payload.settle(result)
    } else {
      void result
    }
  }

  function handleBrowserPageCapture(payload: BrowserPageCapturePayload): void {
    const formatted = payload.formattedContext.trim()
    if (!formatted) return
    const existing = options.draft.value.replace(/\s+$/, '')
    options.draft.value = existing ? `${existing}\n\n${formatted}` : formatted
    void nextTick(() => {
      const input = options.inputRef.value
      if (input) {
        input.focus()
        input.selectionStart = input.value.length
        input.selectionEnd = input.value.length
        options.autoGrow()
      }
    })
  }

  function handleDeferredNotesReady(payload: TdsCanvasDeferredNotesReadyPayload): void {
    if (payload.noteIds.length === 0) return
    toast.info(t('home.sidePanel.canvasDeferredNotesReady', { count: payload.noteIds.length }), {
      action: {
        label: t('home.sidePanel.canvasFlushQueuedNotes'),
        onClick: () => {
          void payload.consume()
        }
      }
    })
  }

  async function recallQueuedItem(item: WorkspaceQueuedInput): Promise<void> {
    const ownerId = options.conversationId.value
    const removed = await options.workspace.queueAction(item.id, 'remove')
    if (!removed || options.conversationId.value !== ownerId) return
    const existing = options.draft.value.trim()
    options.draft.value = existing ? `${item.text}\n${options.draft.value}` : item.text
    if (options.canSteer.value) {
      options.steerDeliveryMode.value = item.deliveryMode ?? 'queue'
    }
    void nextTick(() => {
      options.autoGrow()
      options.focusComposer()
    })
  }

  const keepAliveActive = ref(true)
  onActivated(() => {
    keepAliveActive.value = true
  })
  onDeactivated(() => {
    keepAliveActive.value = false
  })

  const shellStageActions = useShellStageActions()
  let unregisterStageActions: (() => void) | null = null
  watch(
    () => !options.browserLanding() && options.isHomeRoute.value && keepAliveActive.value,
    (active) => {
      unregisterStageActions?.()
      unregisterStageActions = null
      if (!active) return
      unregisterStageActions = shellStageActions.register({
        surface: 'home',
        isPanelOpen: () => options.panelOpen.value,
        togglePanel: () => {
          options.panelOpen.value = !options.panelOpen.value
        },
        showHeaderMenus: () => true,
        getWorkspaceContext: () => ({
          cwd: options.effectiveWorkspaceRoot.value,
          conversationId: options.conversationId.value,
          projectName: options.projectName.value,
          contextOccupancyTokens: options.contextOccupancyTokens.value,
          contextWindowTokens: options.contextWindowTokens.value,
          contextShare: options.contextShare.value,
          runtimeLabel: options.runtimeLabel.value,
          modelLabel: options.modelLabel.value
        }),
        getSessionMetrics: () => ({
          sessionMetrics: options.sessionMetrics.value,
          lastTurnMetrics: options.lastTurnMetrics.value,
          messageCount: options.messages.value.length,
          runtimeLabel: options.runtimeLabel.value,
          modelLabel: options.modelLabel.value
        }),
        canBranch: () =>
          options.hasHistory.value && !options.workspace.busy.value && !options.branching.value,
        isBranching: () => options.branching.value,
        branch: () => {
          void options.branchTo({})
        }
      })
    },
    { immediate: true }
  )
  onBeforeUnmount(() => {
    unregisterStageActions?.()
    unregisterStageActions = null
  })

  return {
    runCodeInTerminal,
    handleFileAiAction,
    handleBrowserPageCapture,
    handleDeferredNotesReady,
    recallQueuedItem
  }
}
