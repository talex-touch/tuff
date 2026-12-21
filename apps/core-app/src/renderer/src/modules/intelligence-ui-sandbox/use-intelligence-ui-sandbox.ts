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
import { buildStreamingPreviewSrcdoc, createFinalSandboxDocument } from './sandbox-html-document'
import { captureHostThemeSnapshot, observeHostThemeChanges } from './sandbox-theme-bridge'

export const SANDBOX_UI_DEFAULT_READY_TIMEOUT_MS = 5000
export const SANDBOX_UI_STREAMING_THROTTLE_MS = 500
export const SANDBOX_UI_SEND_PROMPT_COOLDOWN_MS = 1500

const MAX_RECORDED_ERRORS = 20
const MAX_STORED_STATE_KEYS = 64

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
 * CoreApp host runtime factory for `<TxAiSandboxUI>`.
 *
 * Manages the full OIU + T3 sandbox lifecycle:
 * 1. `placeholder` → throttled read-only zero-script `streaming` preview (immediate flush on
 *    `cssComplete` / `htmlComplete` phase boundaries) → `loading` → `ready` (or `failed` /
 *    `timedOut` / `blocked`).
 * 2. Strict `event.source === frame.value?.contentWindow` + per-load random `nonce` validation.
 * 3. Live `--tx-*` host-to-iframe theme synchronization via `postMessage` without reloading.
 * 4. Anti-shake height oscillation guard, 5000ms ready timeout, single-flight rate-limited
 *    `sendPrompt`, and leak-free `blob:` URL revocation.
 */
export const useIntelligenceUiSandbox: SandboxUiRuntimeFactory = (
  options: SandboxUiRuntimeMountOptions
): SandboxUiRuntimeHandle => {
  const readyTimeoutMs = options.readyTimeoutMs ?? SANDBOX_UI_DEFAULT_READY_TIMEOUT_MS

  const srcdoc = ref('')
  const status = ref<SandboxUiRuntimeStatus>('placeholder')
  const height = ref<number>(SANDBOX_UI_DEFAULT_HEIGHT)
  const errorMessage = ref('')
  const errors = ref<SandboxUiErrorInfo[]>([])

  let activeNonce = generateNonce()
  let currentTheme: SandboxUiThemeSnapshot = captureHostThemeSnapshot()
  let revokeActiveBlobs: (() => void) | null = null
  let readyTimer: ReturnType<typeof setTimeout> | null = null
  let streamingTimer: ReturnType<typeof setTimeout> | null = null
  let lastStreamingFlushAt = 0
  let pendingStreamingState: PartialSandboxUiState | null = null
  let prevStreamingFlags = { hasPreview: false, cssComplete: false, htmlComplete: false }
  let sendPromptInFlight = false
  let lastSendPromptAt = 0
  let disposed = false
  const guestState: Record<string, unknown> = Object.create(null)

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

  function postToFrame(message: SandboxUiHostMessage): void {
    const win = toRaw(options.frame.value)?.contentWindow
    if (!win) return
    try {
      win.postMessage(message, '*')
    } catch {
      // Ignore postMessage failures when the iframe is detached.
    }
  }

  function pushThemeToFrame(theme: SandboxUiThemeSnapshot): void {
    if (status.value === 'ready' || status.value === 'loading') {
      postToFrame({
        channel: SANDBOX_UI_BRIDGE_CHANNEL,
        nonce: activeNonce,
        type: 'theme',
        theme
      })
    } else if (status.value === 'streaming' && options.streaming?.value?.hasPreview) {
      srcdoc.value = buildStreamingPreviewSrcdoc(options.streaming.value, theme)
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
    srcdoc.value = buildStreamingPreviewSrcdoc(state, currentTheme)
  }

  function applyStreamingState(state: PartialSandboxUiState | null | undefined): void {
    if (options.spec.value) return
    clearReadyTimer()
    revokeBlobs()

    if (!state) {
      clearStreamingTimer()
      pendingStreamingState = null
      prevStreamingFlags = { hasPreview: false, cssComplete: false, htmlComplete: false }
      status.value = 'placeholder'
      srcdoc.value = ''
      return
    }

    if (!state.hasPreview) {
      clearStreamingTimer()
      pendingStreamingState = null
      prevStreamingFlags = {
        hasPreview: false,
        cssComplete: state.cssComplete,
        htmlComplete: state.htmlComplete
      }
      status.value = 'placeholder'
      height.value = clampHeight(state.initialHeight, resolveMode())
      srcdoc.value = ''
      return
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

    const elapsed = Date.now() - lastStreamingFlushAt
    if (phaseBoundaryReached || elapsed >= SANDBOX_UI_STREAMING_THROTTLE_MS) {
      flushStreamingPreview(state)
      return
    }

    pendingStreamingState = state
    if (streamingTimer === null) {
      const delay = Math.max(0, SANDBOX_UI_STREAMING_THROTTLE_MS - elapsed)
      streamingTimer = setTimeout(() => {
        streamingTimer = null
        if (!disposed && !options.spec.value && pendingStreamingState) {
          flushStreamingPreview(pendingStreamingState)
        }
      }, delay)
    }
  }

  function haltGuestDocument(): void {
    // Rotate nonce to invalidate any in-flight messages from the dying iframe, revoke blob URLs,
    // and clear `srcdoc` so hidden `v-show` frames immediately stop timers, RAF loops, and animations.
    activeNonce = generateNonce()
    revokeBlobs()
    srcdoc.value = ''
  }

  function mountFinalSpec(spec: SandboxUiSpec): void {
    clearStreamingTimer()
    clearReadyTimer()
    revokeBlobs()
    pendingStreamingState = null

    activeNonce = generateNonce()
    errors.value = []
    errorMessage.value = ''
    status.value = 'loading'
    height.value = clampHeight(spec.initialHeight, resolveMode())
    resetHeightGuard()

    try {
      const built = createFinalSandboxDocument({
        spec,
        theme: currentTheme,
        nonce: activeNonce,
        initialState: { ...guestState }
      })
      revokeActiveBlobs = built.revoke
      srcdoc.value = built.srcdoc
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

  function handleSendPrompt(text: string, requestId?: string): void {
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

    sendPromptInFlight = true
    lastSendPromptAt = now

    Promise.resolve()
      .then(() => handler(text))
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

  function onWindowMessage(event: MessageEvent): void {
    if (disposed) return
    const rawFrame = toRaw(options.frame.value)
    const frameWindow = rawFrame ? toRaw(rawFrame.contentWindow) : null
    if (!frameWindow || event.source !== frameWindow) return

    const message = validateGuestBridgeMessage(event.data, activeNonce)
    if (!message) return

    switch (message.type) {
      case 'ready': {
        clearReadyTimer()
        revokeBlobs()
        if (status.value === 'loading') {
          status.value = 'ready'
        }
        // Sync current host theme and any retained state immediately upon ready.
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
        handleSendPrompt(message.text, message.requestId)
        break
      }

      case 'openLink': {
        if (isAllowedExternalUrl(message.url)) {
          void Promise.resolve(options.handlers?.onOpenLink?.(message.url)).catch(() => {})
        }
        break
      }

      case 'copy': {
        void Promise.resolve(options.handlers?.onCopy?.(message.text)).catch(() => {})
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
        }
        break
      }
    }
  }

  function reload(): void {
    const spec = options.spec.value
    if (spec) {
      mountFinalSpec(spec)
    } else if (options.streaming?.value) {
      prevStreamingFlags = { hasPreview: false, cssComplete: false, htmlComplete: false }
      applyStreamingState(options.streaming.value)
    }
  }

  if (hasWindow()) {
    window.addEventListener('message', onWindowMessage)
  }

  const stopThemeObserver = observeHostThemeChanges((nextTheme) => {
    currentTheme = nextTheme
    pushThemeToFrame(nextTheme)
  })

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
    stopThemeObserver()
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
    reload
  }
}
