/**
 * Shared protocol constants and types for TuffIntelligenceUI sandboxed surfaces.
 *
 * Kept strictly DOM-independent so main-process Node code, UIKit components,
 * and renderer composables can all share one canonical contract without
 * requiring DOM global lib types.
 */

/** Envelope prefix for settled sandboxed Intelligence UI tool results. */
export const SANDBOX_UI_RESULT_PREFIX = 'tuff:sandbox-ui:'

/** Maximum total character budget across all source fields in a single spec. */
export const SANDBOX_UI_MAX_SOURCE_CHARS = 512 * 1024

/** Default placeholder/initial height (px) before the frame reports content height. */
export const SANDBOX_UI_DEFAULT_HEIGHT = 240

/** Minimum allowed iframe height (px). */
export const SANDBOX_UI_MIN_HEIGHT = 80

/** Maximum auto-resized iframe height (px) when rendered inline in a message thread. */
export const SANDBOX_UI_MAX_INLINE_HEIGHT = 760

/** Maximum auto-resized iframe height (px) when expanded or hosted in a canvas pane. */
export const SANDBOX_UI_MAX_EXPANDED_HEIGHT = 20000

/** Maximum character length for a guest-triggered `sendPrompt` message. */
export const SANDBOX_UI_MAX_PROMPT_CHARS = 4000

/** Maximum number of placeholder status messages allowed in one spec. */
export const SANDBOX_UI_MAX_PLACEHOLDERS = 8

/** Maximum number of sequential JS invocation expressions allowed in one spec. */
export const SANDBOX_UI_MAX_JS_EXPRESSIONS = 32

/** Discriminator channel stamped onto every guest <-> host bridge postMessage. */
export const SANDBOX_UI_BRIDGE_CHANNEL = 'tuff-intelligence-ui'

export type SandboxUiMode = 'inline' | 'canvas'

export type SandboxUiRuntimeStatus =
  | 'placeholder'
  | 'streaming'
  | 'loading'
  | 'ready'
  | 'failed'
  | 'timedOut'
  | 'blocked'

export interface SandboxUiSpec {
  title?: string
  initialHeight?: number
  placeholderMessages?: string[]
  css?: string
  html: string
  jsFunctions?: string
  jsExpressions?: string[]
  mode?: SandboxUiMode
  description?: string
}

export interface PartialSandboxUiState {
  title?: string
  initialHeight: number
  placeholderMessages: string[]
  css: string
  cssComplete: boolean
  html: string
  previewHtml: string
  htmlComplete: boolean
  jsFunctions: string
  jsFunctionsComplete: boolean
  jsExpressions: string[]
  jsExpressionsComplete: boolean
  mode: SandboxUiMode
  generating: boolean
  hasPreview: boolean
}

export interface SandboxUiThemeSnapshot {
  appearance: 'dark' | 'light'
  reducedMotion: boolean
  vars: Record<string, string>
}

export interface SandboxUiErrorInfo {
  message: string
  source?: string
  line?: number
  column?: number
  kind?: 'runtime' | 'rejection' | 'csp' | 'timeout'
}

export interface SandboxUiBridgeEnvelope {
  channel: typeof SANDBOX_UI_BRIDGE_CHANNEL
  nonce: string
}

export type SandboxUiGuestMessage =
  | (SandboxUiBridgeEnvelope & { type: 'ready' })
  | (SandboxUiBridgeEnvelope & { type: 'height'; height: number })
  | (SandboxUiBridgeEnvelope & { type: 'error'; error: SandboxUiErrorInfo })
  | (SandboxUiBridgeEnvelope & { type: 'sendPrompt'; text: string; requestId?: string })
  | (SandboxUiBridgeEnvelope & { type: 'openLink'; url: string })
  | (SandboxUiBridgeEnvelope & { type: 'copy'; text: string })
  | (SandboxUiBridgeEnvelope & { type: 'fullscreen'; requested: boolean })
  | (SandboxUiBridgeEnvelope & { type: 'imageClick'; src: string; alt?: string })
  | (SandboxUiBridgeEnvelope & { type: 'state'; key: string; value: unknown })

export type SandboxUiHostMessage =
  | (SandboxUiBridgeEnvelope & { type: 'theme'; theme: SandboxUiThemeSnapshot })
  | (SandboxUiBridgeEnvelope & { type: 'actionResult'; requestId: string; ok: boolean; error?: string })
  | (SandboxUiBridgeEnvelope & { type: 'stateRestore'; state: Record<string, unknown> })

export interface SandboxUiBridgeHandlers {
  onSendPrompt?: (text: string) => void | Promise<void>
  onOpenLink?: (url: string) => void | Promise<void>
  onCopy?: (text: string) => void | Promise<void>
  onFullscreen?: (requested: boolean) => void
  onImageClick?: (payload: { src: string; alt?: string }) => void
}

/** Portable structural window shape so Node-only tsconfigs need no DOM lib. */
export interface SandboxUiFrameWindowLike {
  postMessage: (message: unknown, targetOrigin: string) => void
}

/** Portable structural iframe shape compatible with `HTMLIFrameElement`. */
export interface SandboxUiFrameElementLike {
  readonly contentWindow: SandboxUiFrameWindowLike | null
}

export interface SandboxUiRuntimeMountOptions {
  frame: { readonly value: SandboxUiFrameElementLike | null }
  spec: { readonly value: SandboxUiSpec | null }
  streaming?: { readonly value: PartialSandboxUiState | null }
  mode?: { readonly value: SandboxUiMode }
  handlers?: SandboxUiBridgeHandlers
  readyTimeoutMs?: number
}

export interface SandboxUiRuntimeHandle {
  srcdoc: { readonly value: string }
  status: { readonly value: SandboxUiRuntimeStatus }
  height: { readonly value: number }
  errorMessage: { readonly value: string }
  errors: { readonly value: readonly SandboxUiErrorInfo[] }
  reload: () => void
}

export type SandboxUiRuntimeFactory = (
  options: SandboxUiRuntimeMountOptions,
) => SandboxUiRuntimeHandle
