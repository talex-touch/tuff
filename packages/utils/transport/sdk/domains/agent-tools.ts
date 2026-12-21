import type { SandboxUiSpec } from '../../../intelligence/intelligence-ui/types'
import type { ITuffTransport } from '../../types'
import { SANDBOX_UI_RESULT_PREFIX } from '../../../intelligence/intelligence-ui/types'
import { defineEvent } from '../../event/builder'

/** Maximum confirmation wait; Main may shorten it, but awaiting callers must outlive it. */
export const AGENT_TOOL_CONFIRMATION_TIMEOUT_MS = 2 * 60 * 1000

export type AgentToolRisk = 'read' | 'write' | 'execute'

/**
 * Gate behaviour while tools are enabled: `review` confirms every call with
 * the user, `full` auto-approves at the gate. "Off" is not a mode — it is
 * `setEnabled(false)`, so a stale sender can never accidentally re-enable.
 */
export type AgentToolPermissionMode = 'review' | 'full'

/** Main-owned snapshot of whether the tool gateway can serve the next turn. */
export interface AgentToolGatewayState {
  enabled: boolean
  mode: AgentToolPermissionMode
  ready: boolean
  tools: string[]
}

/**
 * Marks a tool result as a renderable chart rather than text. Lives here
 * because both sides read it: the main-process tool writes it, the renderer
 * detects it.
 */
export const CHART_RESULT_PREFIX = 'tuff:chart:'

/**
 * Marks a tool result as an interactive form. Same two-sided contract as the
 * chart prefix: the main-process tool writes it, the renderer detects it.
 */
export const FORM_RESULT_PREFIX = 'tuff:form:'

/**
 * Marks a tool result as a model-authored widget: arrow-js source the renderer
 * runs inside an origin-isolated sandbox. Unlike the chart and form prefixes,
 * what follows is code rather than a validated spec — the main process cannot
 * meaningfully vet arbitrary JS, so the boundary is the sandbox, not a parser.
 */
export const WIDGET_RESULT_PREFIX = 'tuff:widget:'
/**
 * Marks a tool result as a generative Intelligence UI / OpenUI component tree.
 * Both sides read it: main writes it, renderer renders it natively.
 */
export const UI_RESULT_PREFIX = 'tuff:ui:'

export interface UiSpec {
  title?: string
  spec: string
}

/**
 * Marks a tool result as a sandboxed Intelligence UI (HTML/CSS/JS) document.
 * Both sides read it: main writes the validated envelope, renderer mounts it
 * inside an opaque-origin sandbox frame.
 */
export { SANDBOX_UI_RESULT_PREFIX }
export type { SandboxUiSpec }


/** Matches `WIDGET_SANDBOX_SOURCE_MAX_CHARS`, the plugin widget source ceiling. */
export const WIDGET_SOURCE_MAX_CHARS = 1_048_576

/**
 * A model-authored widget. `source` is arrow-js code, evaluated only inside the
 * sandbox — never in the app's realm.
 */
export interface WidgetSpec {
  title?: string
  source: string
}

/** Field kinds a rendered form can ask for; each maps onto one tuffex input. */
export type FormFieldType = 'text' | 'textarea' | 'number' | 'select' | 'checkbox'

/** What one answered field carries back into the conversation. */
export type FormFieldValue = string | number | boolean

export interface FormField {
  /** Names the answer in the submitted values; unique within one form. */
  key: string
  label: string
  type: FormFieldType
  /** Choices for `select`, which cannot render without them. */
  options?: string[]
  required?: boolean
  placeholder?: string
  default?: FormFieldValue
}

/**
 * A model-proposed form, validated in the main process before it reaches the
 * renderer. Declarative on purpose — the model describes fields, never code.
 */
export interface FormSpec {
  title?: string
  description?: string
  fields: FormField[]
  submitLabel?: string
}

/** Assigned by Main from an admitted turn, never from tool arguments or caller metadata. */
export interface AgentToolOrigin {
  conversationId: string
  turnId?: string
  toolCallId?: string
}

export interface AgentToolConfirmRequest {
  requestId: string
  tool: string
  risk: AgentToolRisk
  summary: string
  /** Serialized arguments, pretty-printed for display. */
  input: string
  origin?: AgentToolOrigin
}

export interface AgentToolConfirmDecision {
  requestId: string
  approved: boolean
  /** Only honoured for read-risk tools; the gateway enforces that. */
  remember: boolean
}

export type AgentToolConfirmSettlementReason = 'timeout' | 'cancelled' | 'answered'

/** Main-owned terminal state for a confirmation that no longer accepts a decision. */
export interface AgentToolConfirmSettlement {
  requestId: string
  reason: AgentToolConfirmSettlementReason
}

export const AgentToolEvents = {
  /** Main → renderer: a tool wants to run and needs the user's say-so. */
  confirmRequest: defineEvent('agent-tools')
    .module('api')
    .event('confirm-request')
    .define<AgentToolConfirmRequest, void>(),
  /** Renderer → main: the user's answer to a pending request. */
  confirmDecision: defineEvent('agent-tools')
    .module('api')
    .event('confirm-decision')
    .define<AgentToolConfirmDecision, { accepted: boolean }>(),
  /** Main → renderer: remove a confirmation settled without a user decision. */
  confirmSettled: defineEvent('agent-tools')
    .module('api')
    .event('confirm-settled')
    .define<AgentToolConfirmSettlement, void>(),
  /** Renderer -> main: read the authoritative gateway state. */
  getState: defineEvent('agent-tools')
    .module('api')
    .event('get-state')
    .define<void, AgentToolGatewayState>(),
  /**
   * Renderer → main: whether the agent may use tools at all, and which.
   * `mode` rides along so enabling and picking a gate behaviour stay one
   * message; omitted means `review` — the conservative reading for senders
   * built before the field existed.
   */
  setEnabled: defineEvent('agent-tools')
    .module('api')
    .event('set-enabled')
    .define<
    { enabled: boolean, mode?: AgentToolPermissionMode },
    { enabled: boolean, tools: string[] }
  >(),
  /** Renderer → main: forget this session's remembered approvals. */
  resetApprovals: defineEvent('agent-tools')
    .module('api')
    .event('reset-approvals')
    .define<undefined, { reset: boolean }>(),
  /**
   * Renderer → main: whether a surface that can show the prompt is on screen.
   *
   * The card lives in the home conversation, so a call that arrives while the
   * user is elsewhere has nobody to ask. The gateway records this so a caller
   * that cannot be answered — the local MCP server, driven from outside the app
   * entirely — fails immediately with an explanation instead of hanging until
   * the confirmation times out.
   */
  setConfirmationSurface: defineEvent('agent-tools')
    .module('api')
    .event('set-confirmation-surface')
    .define<{ mounted: boolean }, { mounted: boolean }>(),
} as const

export interface AgentToolsSdk {
  decide: (decision: AgentToolConfirmDecision) => Promise<{ accepted: boolean }>
  getState: () => Promise<AgentToolGatewayState>
  setEnabled: (
    enabled: boolean,
    mode?: AgentToolPermissionMode,
  ) => Promise<{ enabled: boolean, tools: string[] }>
  resetApprovals: () => Promise<{ reset: boolean }>
  setConfirmationSurface: (mounted: boolean) => Promise<{ mounted: boolean }>
}

export function createAgentToolsSdk(
  transport: Pick<ITuffTransport, 'send'>,
): AgentToolsSdk {
  return {
    decide: decision =>
      transport.send(AgentToolEvents.confirmDecision, decision),
    getState: () => transport.send(AgentToolEvents.getState),
    setEnabled: (enabled, mode) =>
      transport.send(AgentToolEvents.setEnabled, { enabled, mode }),
    resetApprovals: () =>
      transport.send(AgentToolEvents.resetApprovals, undefined),
    setConfirmationSurface: mounted =>
      transport.send(AgentToolEvents.setConfirmationSurface, { mounted }),
  }
}
