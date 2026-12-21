import type { SandboxUiDeclaredAction, SandboxUiLibraryId } from '@talex-touch/intelligence-uikit'
import type {
  PartialSandboxUiState,
  SandboxUiErrorInfo,
  SandboxUiHostMessage,
  SandboxUiMode,
  SandboxUiRuntimeFactory,
  SandboxUiRuntimeHandle,
  SandboxUiRuntimeMountOptions,
  SandboxUiRuntimeStatus,
  SandboxUiSpec,
  SandboxUiThemeSnapshot
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { hasWindow } from '@talex-touch/utils/env'
import {
  createHeightOscillationGuard,
  isAllowedExternalUrl,
  neutralizeViewportHeightCss,
  SANDBOX_UI_BRIDGE_CHANNEL,
  SANDBOX_UI_DEFAULT_HEIGHT,
  SANDBOX_UI_MAX_EXPANDED_HEIGHT,
  SANDBOX_UI_MAX_INLINE_HEIGHT,
  SANDBOX_UI_MIN_HEIGHT,
  validateGuestBridgeMessage
} from '@talex-touch/utils/intelligence/intelligence-ui'
import {
  getCurrentInstance,
  getCurrentScope,
  onBeforeUnmount,
  onScopeDispose,
  readonly,
  ref,
  toRaw,
  watch
} from 'vue'
import {
  type SandboxActionConfirmationDecision,
  type SandboxActionConfirmationRequest,
  SandboxActionBridge,
  type SandboxToolAuditEvent
} from './sandbox-action-bridge'
import {
  createIncrementalStreamingShellDocument,
  SANDBOX_UI_INCREMENTAL_PATCH_MS
} from './sandbox-dom-morph'
import { buildStreamingPreviewSrcdoc, createFinalSandboxDocument } from './sandbox-html-document'
import {
  type SandboxUiPoolCoordinator,
  sharedSandboxPoolCoordinator
} from './sandbox-pool-coordinator'
import {
  formatSandboxStateContextSummary,
  type SandboxStateScopeKey,
  type SandboxUiPersistentStateStore,
  sharedSandboxStateStore
} from './sandbox-state-store'

export const SANDBOX_UI_DEFAULT_READY_TIMEOUT_MS = 5000
export const SANDBOX_UI_STREAMING_THROTTLE_MS = 500
export const SANDBOX_UI_SEND_PROMPT_COOLDOWN_MS = 1500

const MAX_RECORDED_ERRORS = 20
const MAX_STORED_STATE_KEYS = 64
const ACTIVATION_ABUSE_THRESHOLD = 5
const ACTIVATION_ABUSE_WINDOW_MS = 10_000

export interface IntelligenceUiSandboxConfig {
  /** `'incremental'` mounts streaming shell once and patches via `patchHtml`; `'srcdoc'` keeps legacy zero-script streaming srcdoc. */
  streamingMode?: 'incremental' | 'srcdoc'
  /** Persistent state scope key shared across virtualization, Side Canvas, and DivisionBox (L031). */
  stateScope?: SandboxStateScopeKey | string
  /** Optional custom persistent state store (defaults to `sharedSandboxStateStore` when `stateScope` is set). */
  stateStore?: SandboxUiPersistentStateStore
  /** Optional callback fired whenever guest interactive state mutates. */
  onStateChange?: (state: Record<string, unknown>) => void
  /** Optional ToolGateway confirmation callback for declared `invokeAction` calls (L032). */
  confirmAction?: (
    req: SandboxActionConfirmationRequest
  ) => Promise<SandboxActionConfirmationDecision> | SandboxActionConfirmationDecision
  /** Optional ToolGateway execution callback for declared `invokeAction` calls (L032). */
  executeAction?: (
    action: SandboxUiDeclaredAction,
    args: Record<string, unknown>
  ) => Promise<unknown> | unknown
  /** Optional structured audit hook (`agent-tool-audit/v1`) for `invokeAction`. */
  onAuditEvent?: (event: SandboxToolAuditEvent) => void
  /** Optional custom pool coordinator (defaults to `sharedSandboxPoolCoordinator`). */
  poolCoordinator?: SandboxUiPoolCoordinator
  /** Enforce transient user activation inside the guest bootstrap script (defaults to true). */
  enforceUserActivation?: boolean
}

export interface ExtendedSandboxUiRuntimeHandle extends SandboxUiRuntimeHandle {
  suspended: Readonly<ReturnType<typeof ref<boolean>>>
  streamingSrcdocLoads: Readonly<ReturnType<typeof ref<number>>>
  streamingPatchCount: Readonly<ReturnType<typeof ref<number>>>
  wake: () => void
  reportVisibility: (visible: boolean) => void
  getStateSnapshot: () => Record<string, unknown>
}

function generateNonce(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return `nonce-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

function resolveMaxHeight(mode: SandboxUiMode | undefined): number {
  return mode === 'canvas' ? SANDBOX_UI_MAX_EXPANDED_HEIGHT : SANDBOX_UI_MAX_INLINE_HEIGHT
}

function clampHeight(value: number | undefined, mode: SandboxUiMode | undefined): number {
  const max = resolveMaxHeight(mode)
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return Math.min(max, Math.max(SANDBOX_UI_MIN_HEIGHT, SANDBOX_UI_DEFAULT_HEIGHT))
  }
  return Math.min(max, Math.max(SANDBOX_UI_MIN_HEIGHT, Math.round(value)))
}

/**
 * Creates a configured CoreApp host runtime factory for `<TxAiSandboxUI>`,
 * supporting incremental DOM morph streaming (L027), persistent state sync (L031),
 * ToolGateway capability-gated `invokeAction` RPC (L032), `userActivation` burst
 * tripwire (L033), and global iframe pooling + offscreen idle suspension (L048).
 */
export function createIntelligenceUiSandboxFactory(
  config: IntelligenceUiSandboxConfig = {}
): (options: SandboxUiRuntimeMountOptions) => ExtendedSandboxUiRuntimeHandle {
  const streamingMode = config.streamingMode ?? 'srcdoc'
  const pool = config.poolCoordinator ?? sharedSandboxPoolCoordinator
  const stateStore = config.stateScope ? (config.stateStore ?? sharedSandboxStateStore) : null

  return (options: SandboxUiRuntimeMountOptions): ExtendedSandboxUiRuntimeHandle => {
    const readyTimeoutMs = options.readyTimeoutMs ?? SANDBOX_UI_DEFAULT_READY_TIMEOUT_MS
    const memberId = `sb-${generateNonce()}`

    const srcdoc = ref('')
    const status = ref<SandboxUiRuntimeStatus>('placeholder')
    const height = ref<number>(SANDBOX_UI_DEFAULT_HEIGHT)
    const errorMessage = ref('')
    const errors = ref<SandboxUiErrorInfo[]>([])
    const suspended = ref(false)
    const streamingSrcdocLoads = ref(0)
    const streamingPatchCount = ref(0)

    let activeNonce = generateNonce()
    let currentTheme: SandboxUiThemeSnapshot = pool.getCurrentTheme()
    let revokeActiveBlobs: (() => void) | null = null
    let readyTimer: ReturnType<typeof setTimeout> | null = null
    let streamingTimer: ReturnType<typeof setTimeout> | null = null
    let lastStreamingFlushAt = 0
    let pendingStreamingState: PartialSandboxUiState | null = null
    let prevStreamingFlags = { hasPreview: false, cssComplete: false, htmlComplete: false }
    let incrementalShellMounted = false
    let sendPromptInFlight = false
    let lastSendPromptAt = 0
    let disposed = false
    let activationBlockedTimestamps: number[] = []
    let activeActionBridge: SandboxActionBridge | null = null

    const guestState: Record<string, unknown> = Object.create(null)
    if (stateStore && config.stateScope) {
      const persisted = stateStore.get(config.stateScope)
      for (const [k, v] of Object.entries(persisted)) {
        guestState[k] = v
      }
    }

    const resolveMode = (): SandboxUiMode =>
      options.mode?.value ?? options.spec.value?.mode ?? options.streaming?.value?.mode ?? 'inline'

    let heightGuard = createHeightOscillationGuard({
      min: SANDBOX_UI_MIN_HEIGHT,
      max: resolveMaxHeight(resolveMode())
    })

    function resetHeightGuard(): void {
      heightGuard = createHeightOscillationGuard({
        min: SANDBOX_UI_MIN_HEIGHT,
        max: resolveMaxHeight(resolveMode())
      })
    }

    function revokeBlobs(): void {
      if (!revokeActiveBlobs) return
      const dispose = revokeActiveBlobs
      revokeActiveBlobs = null
      dispose()
    }

    function clearReadyTimer(): void {
      if (readyTimer === null) return
      clearTimeout(readyTimer)
      readyTimer = null
    }

    function clearStreamingTimer(): void {
      if (streamingTimer === null) return
      clearTimeout(streamingTimer)
      streamingTimer = null
    }

    function postRawToFrame(message: Record<string, unknown>): void {
      const win = toRaw(options.frame.value)?.contentWindow
      if (!win) return
      try {
        win.postMessage(message, '*')
      } catch (postErr) {
        void postErr
      }
    }

    function postToFrame(message: SandboxUiHostMessage): void {
      postRawToFrame(message as unknown as Record<string, unknown>)
    }

    function pushThemeToFrame(theme: SandboxUiThemeSnapshot): void {
      if (suspended.value) return
      if (status.value === 'ready' || status.value === 'loading') {
        postToFrame({
          channel: SANDBOX_UI_BRIDGE_CHANNEL,
          nonce: activeNonce,
          type: 'theme',
          theme
        })
      } else if (status.value === 'streaming' && options.streaming?.value?.hasPreview) {
        if (streamingMode === 'incremental' && incrementalShellMounted) {
          postRawToFrame({
            channel: SANDBOX_UI_BRIDGE_CHANNEL,
            nonce: activeNonce,
            type: 'theme',
            theme
          })
        } else {
          srcdoc.value = buildStreamingPreviewSrcdoc(options.streaming.value, theme)
        }
      }
    }

    function recordError(info: SandboxUiErrorInfo, nextStatus?: SandboxUiRuntimeStatus): void {
      if (errors.value.length < MAX_RECORDED_ERRORS) {
        errors.value = [...errors.value, info]
      }
      errorMessage.value = info.message
      if (nextStatus) {
        status.value = nextStatus
      }
    }

    function flushStreamingPreview(state: PartialSandboxUiState): void {
      clearStreamingTimer()
      pendingStreamingState = null
      lastStreamingFlushAt = Date.now()
      status.value = 'streaming'
      height.value = clampHeight(state.initialHeight, resolveMode())

      if (streamingMode === 'incremental') {
        if (!incrementalShellMounted) {
          revokeBlobs()
          activeNonce = generateNonce()
          const shell = createIncrementalStreamingShellDocument({
            state,
            theme: currentTheme,
            nonce: activeNonce
          })
          revokeActiveBlobs = shell.revoke
          srcdoc.value = shell.srcdoc
          incrementalShellMounted = true
          streamingSrcdocLoads.value += 1
          pool.markActive(memberId)
          return
        }
        const safeCss = state.css ? neutralizeViewportHeightCss(state.css).css : undefined
        postRawToFrame({
          channel: SANDBOX_UI_BRIDGE_CHANNEL,
          nonce: activeNonce,
          type: 'patchHtml',
          html: state.previewHtml,
          ...(safeCss !== undefined ? { css: safeCss } : {})
        })
        streamingPatchCount.value += 1
        return
      }

      srcdoc.value = buildStreamingPreviewSrcdoc(state, currentTheme)
      streamingSrcdocLoads.value += 1
    }

    function applyStreamingState(state: PartialSandboxUiState | null | undefined): void {
      if (options.spec.value) return
      clearReadyTimer()

      if (!state) {
        clearStreamingTimer()
        revokeBlobs()
        incrementalShellMounted = false
        pendingStreamingState = null
        prevStreamingFlags = { hasPreview: false, cssComplete: false, htmlComplete: false }
        status.value = 'placeholder'
        srcdoc.value = ''
        pool.markInactive(memberId)
        return
      }

      if (!state.hasPreview) {
        clearStreamingTimer()
        revokeBlobs()
        incrementalShellMounted = false
        pendingStreamingState = null
        prevStreamingFlags = {
          hasPreview: false,
          cssComplete: state.cssComplete,
          htmlComplete: state.htmlComplete
        }
        status.value = 'placeholder'
        height.value = clampHeight(state.initialHeight, resolveMode())
        srcdoc.value = ''
        pool.markInactive(memberId)
        return
      }

      if (streamingMode !== 'incremental') {
        revokeBlobs()
      }

      const phaseBoundaryReached =
        !prevStreamingFlags.hasPreview ||
        (!prevStreamingFlags.cssComplete && state.cssComplete) ||
        (!prevStreamingFlags.htmlComplete && state.htmlComplete) ||
        !state.generating

      prevStreamingFlags = {
        hasPreview: state.hasPreview,
        cssComplete: state.cssComplete,
        htmlComplete: state.htmlComplete
      }

      const throttleMs =
        streamingMode === 'incremental'
          ? SANDBOX_UI_INCREMENTAL_PATCH_MS
          : SANDBOX_UI_STREAMING_THROTTLE_MS

      const elapsed = Date.now() - lastStreamingFlushAt
      if (phaseBoundaryReached || elapsed >= throttleMs) {
        flushStreamingPreview(state)
        return
      }

      pendingStreamingState = state
      if (streamingTimer === null) {
        const delay = Math.max(0, throttleMs - elapsed)
        streamingTimer = setTimeout(() => {
          streamingTimer = null
          if (!disposed && !options.spec.value && pendingStreamingState) {
            flushStreamingPreview(pendingStreamingState)
          }
        }, delay)
      }
    }

    function haltGuestDocument(): void {
      activeNonce = generateNonce()
      incrementalShellMounted = false
      revokeBlobs()
      srcdoc.value = ''
      pool.markInactive(memberId)
    }

    function suspendForPool(): void {
      if (disposed || suspended.value) return
      if (!options.spec.value && status.value !== 'streaming') return
      suspended.value = true
      clearReadyTimer()
      clearStreamingTimer()
      activeNonce = generateNonce()
      incrementalShellMounted = false
      revokeBlobs()
      srcdoc.value = ''
    }

    function mountFinalSpec(spec: SandboxUiSpec): void {
      clearStreamingTimer()
      clearReadyTimer()
      revokeBlobs()
      incrementalShellMounted = false
      pendingStreamingState = null
      suspended.value = false
      activationBlockedTimestamps = []

      activeNonce = generateNonce()
      errors.value = []
      errorMessage.value = ''
      status.value = 'loading'
      height.value = clampHeight(spec.initialHeight, resolveMode())
      resetHeightGuard()

      const extendedSpec = spec as SandboxUiSpec & {
        libraries?: readonly SandboxUiLibraryId[]
        actions?: readonly SandboxUiDeclaredAction[]
      }
      activeActionBridge = new SandboxActionBridge({
        cardTitle: spec.title?.trim() || 'Interactive view',
        declaredActions: extendedSpec.actions ?? [],
        confirmAction: config.confirmAction,
        executeAction: config.executeAction,
        onAuditEvent: config.onAuditEvent
      })

      try {
        const built = createFinalSandboxDocument({
          spec: extendedSpec,
          theme: currentTheme,
          nonce: activeNonce,
          initialState: { ...guestState },
          enforceUserActivation: config.enforceUserActivation
        })
        revokeActiveBlobs = built.revoke
        srcdoc.value = built.srcdoc
        pool.markActive(memberId)
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        haltGuestDocument()
        recordError({ message, kind: 'runtime' }, 'failed')
        return
      }

      readyTimer = setTimeout(() => {
        readyTimer = null
        if (disposed || status.value !== 'loading') return
        haltGuestDocument()
        recordError(
          {
            message: 'Sandbox UI timed out before becoming ready.',
            kind: 'timeout'
          },
          'timedOut'
        )
      }, readyTimeoutMs)
    }

    function handleSendPrompt(
      text: string,
      requestId?: string,
      attachedState?: Record<string, unknown>
    ): void {
      const now = Date.now()
      if (sendPromptInFlight || now - lastSendPromptAt < SANDBOX_UI_SEND_PROMPT_COOLDOWN_MS) {
        if (requestId) {
          postToFrame({
            channel: SANDBOX_UI_BRIDGE_CHANNEL,
            nonce: activeNonce,
            type: 'actionResult',
            requestId,
            ok: false,
            error: 'Please wait before sending another prompt from this view.'
          })
        }
        return
      }

      const handler = options.handlers?.onSendPrompt
      if (!handler) {
        if (requestId) {
          postToFrame({
            channel: SANDBOX_UI_BRIDGE_CHANNEL,
            nonce: activeNonce,
            type: 'actionResult',
            requestId,
            ok: false,
            error: 'Host prompt handler is unavailable.'
          })
        }
        return
      }

      let outgoingText = text
      if (attachedState && Object.keys(attachedState).length > 0) {
        const summary = formatSandboxStateContextSummary(
          options.spec.value?.title?.trim() || 'Interactive view',
          attachedState
        )
        outgoingText = `${text}\n\n${summary}`
      }

      sendPromptInFlight = true
      lastSendPromptAt = now

      Promise.resolve()
        .then(() => handler(outgoingText))
        .then(
          () => {
            if (!disposed && requestId) {
              postToFrame({
                channel: SANDBOX_UI_BRIDGE_CHANNEL,
                nonce: activeNonce,
                type: 'actionResult',
                requestId,
                ok: true
              })
            }
          },
          (err: unknown) => {
            if (!disposed && requestId) {
              postToFrame({
                channel: SANDBOX_UI_BRIDGE_CHANNEL,
                nonce: activeNonce,
                type: 'actionResult',
                requestId,
                ok: false,
                error: err instanceof Error ? err.message : String(err)
              })
            }
          }
        )
        .finally(() => {
          sendPromptInFlight = false
        })
    }

    function handleInvokeAction(rawData: Record<string, unknown>): void {
      const requestId = typeof rawData.requestId === 'string' ? rawData.requestId : ''
      const actionId = typeof rawData.actionId === 'string' ? rawData.actionId : ''
      const args =
        rawData.args && typeof rawData.args === 'object' && !Array.isArray(rawData.args)
          ? (rawData.args as Record<string, unknown>)
          : {}
      const userActivated = rawData.userActivated === true

      if (!activeActionBridge || !requestId) return
      void activeActionBridge
        .invoke({ requestId, actionId, args, userActivated })
        .then((result) => {
          if (disposed) return
          postRawToFrame({
            channel: SANDBOX_UI_BRIDGE_CHANNEL,
            nonce: activeNonce,
            type: 'actionResult',
            requestId: result.requestId,
            ok: result.ok,
            ...(result.data !== undefined ? { data: result.data } : {}),
            ...(result.error ? { error: result.error } : {}),
            ...(result.errorCode ? { errorCode: result.errorCode } : {})
          })
        })
    }

    function handleActivationBlocked(apiName: string): void {
      const now = Date.now()
      activationBlockedTimestamps = activationBlockedTimestamps.filter(
        (ts) => now - ts <= ACTIVATION_ABUSE_WINDOW_MS
      )
      activationBlockedTimestamps.push(now)
      if (activationBlockedTimestamps.length >= ACTIVATION_ABUSE_THRESHOLD) {
        haltGuestDocument()
        recordError(
          {
            message: `Blocked repeated unactivated calls to window.tuffUI.${apiName}.`,
            kind: 'csp'
          },
          'blocked'
        )
      }
    }

    function onWindowMessage(event: MessageEvent): void {
      if (disposed) return
      const rawFrame = toRaw(options.frame.value)
      const frameWindow = rawFrame ? toRaw(rawFrame.contentWindow) : null
      if (!frameWindow || event.source !== frameWindow) return

      const raw = event.data
      if (
        raw &&
        typeof raw === 'object' &&
        (raw as Record<string, unknown>).channel === SANDBOX_UI_BRIDGE_CHANNEL &&
        (raw as Record<string, unknown>).nonce === activeNonce
      ) {
        const rec = raw as Record<string, unknown>
        if (rec.type === 'invokeAction') {
          handleInvokeAction(rec)
          return
        }
        if (rec.type === 'activationBlocked') {
          handleActivationBlocked(typeof rec.api === 'string' ? rec.api : 'bridge')
          return
        }
        if (rec.type === 'streamShellReady') {
          return
        }
      }

      const message = validateGuestBridgeMessage(event.data, activeNonce)
      if (!message) return

      switch (message.type) {
        case 'ready': {
          clearReadyTimer()
          revokeBlobs()
          if (status.value === 'loading') {
            status.value = 'ready'
          }
          postToFrame({
            channel: SANDBOX_UI_BRIDGE_CHANNEL,
            nonce: activeNonce,
            type: 'theme',
            theme: currentTheme
          })
          if (Object.keys(guestState).length > 0) {
            postToFrame({
              channel: SANDBOX_UI_BRIDGE_CHANNEL,
              nonce: activeNonce,
              type: 'stateRestore',
              state: { ...guestState }
            })
          }
          break
        }

        case 'height': {
          const accepted = heightGuard.accept(message.height)
          if (accepted !== null) {
            height.value = accepted
          }
          break
        }

        case 'error': {
          clearReadyTimer()
          haltGuestDocument()
          if (message.error.kind === 'csp') {
            recordError(message.error, 'blocked')
          } else {
            recordError(message.error, 'failed')
          }
          break
        }

        case 'sendPrompt': {
          const rawState =
            raw &&
            typeof raw === 'object' &&
            typeof (raw as Record<string, unknown>).state === 'object'
              ? ((raw as Record<string, unknown>).state as Record<string, unknown>)
              : undefined
          handleSendPrompt(message.text, message.requestId, rawState)
          break
        }

        case 'openLink': {
          if (isAllowedExternalUrl(message.url)) {
            void Promise.resolve(options.handlers?.onOpenLink?.(message.url)).catch((err) => {
              void err
            })
          }
          break
        }

        case 'copy': {
          void Promise.resolve(options.handlers?.onCopy?.(message.text)).catch((err) => {
            void err
          })
          break
        }

        case 'fullscreen': {
          options.handlers?.onFullscreen?.(message.requested)
          break
        }

        case 'imageClick': {
          options.handlers?.onImageClick?.({
            src: message.src,
            ...(message.alt !== undefined ? { alt: message.alt } : {})
          })
          break
        }

        case 'state': {
          const existingKeys = Object.keys(guestState)
          if (
            Object.prototype.hasOwnProperty.call(guestState, message.key) ||
            existingKeys.length < MAX_STORED_STATE_KEYS
          ) {
            guestState[message.key] = message.value
            if (stateStore && config.stateScope) {
              stateStore.setKey(config.stateScope, message.key, message.value)
            }
            config.onStateChange?.({ ...guestState })
          }
          break
        }
      }
    }

    function reload(): void {
      suspended.value = false
      const spec = options.spec.value
      if (spec) {
        mountFinalSpec(spec)
      } else if (options.streaming?.value) {
        incrementalShellMounted = false
        prevStreamingFlags = { hasPreview: false, cssComplete: false, htmlComplete: false }
        applyStreamingState(options.streaming.value)
      }
    }

    function wake(): void {
      if (!suspended.value) return
      reload()
    }

    function reportVisibility(visible: boolean): void {
      pool.reportVisibility(memberId, visible)
      if (visible && suspended.value) {
        wake()
      }
    }

    function getStateSnapshot(): Record<string, unknown> {
      return { ...guestState }
    }

    if (hasWindow()) {
      window.addEventListener('message', onWindowMessage)
    }

    const unregisterPool = pool.register({
      id: memberId,
      suspend: suspendForPool,
      onThemeChange: (nextTheme) => {
        currentTheme = nextTheme
        pushThemeToFrame(nextTheme)
      },
      isActive: () =>
        !suspended.value &&
        (status.value === 'ready' || status.value === 'loading' || status.value === 'streaming')
    })

    // Refresh snapshot after registration so the shared observer captures current DOM theme
    currentTheme = pool.getCurrentTheme()

    const unsubscribeState =
      stateStore && config.stateScope
        ? stateStore.subscribe(config.stateScope, (nextState) => {
            if (disposed) return
            for (const key of Object.keys(guestState)) {
              if (!Object.prototype.hasOwnProperty.call(nextState, key)) {
                delete guestState[key]
              }
            }
            for (const [k, v] of Object.entries(nextState)) {
              guestState[k] = v
            }
            if (status.value === 'ready' && !suspended.value) {
              postToFrame({
                channel: SANDBOX_UI_BRIDGE_CHANNEL,
                nonce: activeNonce,
                type: 'stateRestore',
                state: { ...guestState }
              })
            }
          })
        : null

    watch(
      () => options.spec.value,
      (nextSpec) => {
        if (nextSpec) {
          mountFinalSpec(nextSpec)
        } else {
          applyStreamingState(options.streaming?.value ?? null)
        }
      },
      { immediate: true }
    )

    if (options.streaming) {
      watch(
        () => options.streaming?.value ?? null,
        (nextStreaming) => {
          if (!options.spec.value) {
            applyStreamingState(nextStreaming)
          }
        }
      )
    }

    if (options.mode) {
      watch(
        () => options.mode?.value,
        () => {
          resetHeightGuard()
          height.value = clampHeight(height.value, resolveMode())
        }
      )
    }

    const cleanup = (): void => {
      if (disposed) return
      disposed = true
      clearReadyTimer()
      clearStreamingTimer()
      revokeBlobs()
      unregisterPool()
      unsubscribeState?.()
      if (hasWindow()) {
        window.removeEventListener('message', onWindowMessage)
      }
    }

    if (getCurrentScope()) {
      onScopeDispose(cleanup)
    } else if (getCurrentInstance()) {
      onBeforeUnmount(cleanup)
    }

    return {
      srcdoc: readonly(srcdoc),
      status: readonly(status),
      height: readonly(height),
      errorMessage: readonly(errorMessage),
      errors: readonly(errors),
      suspended: readonly(suspended),
      streamingSrcdocLoads: readonly(streamingSrcdocLoads),
      streamingPatchCount: readonly(streamingPatchCount),
      reload,
      wake,
      reportVisibility,
      getStateSnapshot
    }
  }
}

/**
 * Default CoreApp host runtime factory for `<TxAiSandboxUI>`.
 * Preserves 100% compatibility with existing tests while sharing the global theme/pool coordinator.
 */
export const useIntelligenceUiSandbox: SandboxUiRuntimeFactory = createIntelligenceUiSandboxFactory(
  { streamingMode: 'srcdoc' }
)

/**
 * Incremental DOM-morphing streaming runtime factory (`L027`) mounting the read-only
 * streaming iframe ONCE and applying `patchHtml` diffs at 80ms coalescing.
 */
export const useIncrementalIntelligenceUiSandbox = createIntelligenceUiSandboxFactory({
  streamingMode: 'incremental'
})
