/**
 * Canonical Agent2Agent (A2A, Linux Foundation AAIF) v0.3/1.0-aligned types.
 *
 * Shared by both Tuff (desktop host) and Tuffer (companion / headless runtime)
 * to interoperate with OpenClaw and any standards-compliant Personal Agent over
 * the open 4-protocol stack (MCP + ACP + A2A + SKILL.md).
 */

export const A2A_PROTOCOL_VERSION = '0.3.0' as const

export const A2A_SUPPORTED_PROTOCOL_VERSIONS = ['0.3.0', '1.0.0'] as const

/** Canonical Agent Card discovery path (A2A v0.3+/1.0). */
export const A2A_WELL_KNOWN_AGENT_CARD_PATH = '/.well-known/agent-card.json'

/** Legacy Agent Card discovery path (A2A v0.2 fallback). */
export const A2A_LEGACY_AGENT_CARD_PATH = '/.well-known/agent.json'

/** Default JSON-RPC + SSE endpoint pathname. */
export const A2A_DEFAULT_RPC_PATH = '/a2a'

/** Loopback-only default bind address. */
export const A2A_DEFAULT_BIND_ADDRESS = '127.0.0.1'

/** Hard payload ceiling (256 KiB), matching Tuff's tool-gateway and mcp-host. */
export const A2A_MAX_BODY_BYTES = 256 * 1024

/** Standard JSON-RPC 2.0 and A2A protocol error codes. */
export const A2A_JSON_RPC_ERRORS = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  SERVER_ERROR: -32000,
  TASK_NOT_FOUND: -32001,
  TASK_NOT_CANCELABLE: -32002,
  PUSH_NOTIFICATION_NOT_SUPPORTED: -32003,
  UNSUPPORTED_OPERATION: -32004,
  CONTENT_TYPE_NOT_SUPPORTED: -32005,
  INVALID_STATE_TRANSITION: -32006,
} as const

export type A2AJsonRpcErrorCode = (typeof A2A_JSON_RPC_ERRORS)[keyof typeof A2A_JSON_RPC_ERRORS]

export const A2A_TASK_STATES = [
  'submitted',
  'working',
  'input-required',
  'completed',
  'failed',
  'canceled',
] as const

export type A2ATaskState = (typeof A2A_TASK_STATES)[number]

export type A2ATerminalTaskState = 'completed' | 'failed' | 'canceled'

export interface A2AAgentProvider {
  organization: string
  url?: string
}

export interface A2AAgentExtension {
  uri: string
  description?: string
  required?: boolean
  params?: Record<string, unknown>
}

export interface A2AAgentCapabilities {
  streaming: boolean
  pushNotifications: boolean
  stateTransitionHistory: boolean
  extensions?: A2AAgentExtension[]
}

export interface A2AAgentAuthentication {
  schemes: string[]
  credentials?: string
}

export interface A2AAgentSkill {
  id: string
  name: string
  description: string
  tags?: string[]
  examples?: string[]
  inputModes?: string[]
  outputModes?: string[]
  metadata?: Record<string, unknown>
}

export interface A2AAgentCard {
  name: string
  description: string
  url: string
  version: string
  protocolVersion?: string
  provider?: A2AAgentProvider
  documentationUrl?: string
  capabilities: A2AAgentCapabilities
  authentication: A2AAgentAuthentication
  defaultInputModes?: string[]
  defaultOutputModes?: string[]
  skills: A2AAgentSkill[]
  metadata?: Record<string, unknown>
}

export interface A2ATextPart {
  type: 'text'
  text: string
  metadata?: Record<string, unknown>
}

export interface A2ADataPart {
  type: 'data'
  data: Record<string, unknown>
  metadata?: Record<string, unknown>
}

export interface A2AFileContent {
  name?: string
  mimeType?: string
  /** Base64-encoded inline content. Mutually optional with `uri`, but at least one is required. */
  bytes?: string
  /** HTTPS or loopback URI reference. */
  uri?: string
}

export interface A2AFilePart {
  type: 'file'
  file: A2AFileContent
  metadata?: Record<string, unknown>
}

export type A2APart = A2ATextPart | A2ADataPart | A2AFilePart

export type A2AMessageRole = 'user' | 'agent'

export interface A2AMessage {
  role: A2AMessageRole
  parts: A2APart[]
  messageId?: string
  metadata?: Record<string, unknown>
}

export interface A2AArtifact {
  artifactId?: string
  name?: string
  description?: string
  parts: A2APart[]
  index?: number
  append?: boolean
  lastChunk?: boolean
  metadata?: Record<string, unknown>
}

export interface A2ATaskStatus {
  state: A2ATaskState
  message?: A2AMessage
  /** ISO-8601 UTC timestamp. */
  timestamp: string
}

export interface A2ATask {
  id: string
  sessionId?: string
  contextId?: string
  status: A2ATaskStatus
  history?: A2AMessage[]
  artifacts?: A2AArtifact[]
  statusHistory?: A2ATaskStatus[]
  metadata?: Record<string, unknown>
}

export type A2AJsonRpcId = string | number

export type A2AMethod
  = | 'tasks/send'
    | 'tasks/get'
    | 'tasks/cancel'
    | 'tasks/sendSubscribe'

export interface A2AJsonRpcRequest<
  TMethod extends string = string,
  TParams = unknown,
> {
  jsonrpc: '2.0'
  id: A2AJsonRpcId
  method: TMethod
  params?: TParams
}

export interface A2AJsonRpcError {
  code: number
  message: string
  data?: unknown
}

export interface A2AJsonRpcSuccessResponse<TResult = unknown> {
  jsonrpc: '2.0'
  id: A2AJsonRpcId | null
  result: TResult
}

export interface A2AJsonRpcErrorResponse {
  jsonrpc: '2.0'
  id: A2AJsonRpcId | null
  error: A2AJsonRpcError
}

export type A2AJsonRpcResponse<TResult = unknown>
  = | A2AJsonRpcSuccessResponse<TResult>
    | A2AJsonRpcErrorResponse

export interface A2ATaskSendParams {
  id?: string
  sessionId?: string
  contextId?: string
  message: A2AMessage
  historyLength?: number
  acceptedOutputModes?: string[]
  metadata?: Record<string, unknown>
}

export interface A2ATaskGetParams {
  id: string
  historyLength?: number
  metadata?: Record<string, unknown>
}

export interface A2ATaskCancelParams {
  id: string
  metadata?: Record<string, unknown>
}

export interface A2ATaskStatusUpdateEvent {
  kind: 'status-update'
  id: string
  status: A2ATaskStatus
  final: boolean
  metadata?: Record<string, unknown>
}

export interface A2ATaskArtifactUpdateEvent {
  kind: 'artifact-update'
  id: string
  artifact: A2AArtifact
  final?: boolean
  metadata?: Record<string, unknown>
}

export type A2AStreamEvent = A2ATaskStatusUpdateEvent | A2ATaskArtifactUpdateEvent
