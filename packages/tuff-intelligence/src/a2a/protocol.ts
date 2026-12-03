/**
 * Runtime protocol validators, fail-closed task state machine, timing-safe
 * Bearer authentication, SSE framing helpers, and JSON-RPC 2.0 dispatcher for A2A.
 *
 * Kept free of HTTP socket management so protocol semantics can be verified
 * directly and shared across Tuff, Tuffer, and external adapters.
 */

import { Buffer } from 'node:buffer'
import { timingSafeEqual } from 'node:crypto'
import type {
  A2AAgentAuthentication,
  A2AAgentCapabilities,
  A2AAgentCard,
  A2AAgentExtension,
  A2AAgentProvider,
  A2AAgentSkill,
  A2AArtifact,
  A2AFileContent,
  A2AJsonRpcError,
  A2AJsonRpcErrorResponse,
  A2AJsonRpcId,
  A2AJsonRpcRequest,
  A2AJsonRpcResponse,
  A2AMessage,
  A2APart,
  A2AStreamEvent,
  A2ATask,
  A2ATaskCancelParams,
  A2ATaskGetParams,
  A2ATaskSendParams,
  A2ATaskState,
  A2ATaskStatus,
  A2ATerminalTaskState,
} from './types'
import {
  A2A_JSON_RPC_ERRORS,
  A2A_MAX_BODY_BYTES,
  A2A_TASK_STATES,
} from './types'

const TASK_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/
const MAX_PARTS_PER_MESSAGE = 64
const MAX_SKILLS_PER_CARD = 256
const MAX_HISTORY_LENGTH = 500
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

const TERMINAL_STATES = new Set<A2ATerminalTaskState>(['completed', 'failed', 'canceled'])

/**
 * Explicit allowlist of task state transitions.
 *
 * Terminal states (`completed`, `failed`, `canceled`) allow zero outgoing transitions.
 * Resuming `input-required` must re-enter `working` before completing, or fail/cancel.
 */
export const A2A_ALLOWED_TASK_TRANSITIONS: Readonly<Record<A2ATaskState, readonly A2ATaskState[]>> = {
  submitted: ['working', 'input-required', 'completed', 'failed', 'canceled'],
  working: ['working', 'input-required', 'completed', 'failed', 'canceled'],
  'input-required': ['working', 'failed', 'canceled'],
  completed: [],
  failed: [],
  canceled: [],
}

export class A2AProtocolError extends Error {
  readonly code: number
  readonly data?: unknown

  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.name = 'A2AProtocolError'
    this.code = code
    this.data = data
  }
}

export interface A2ARpcHandlers {
  sendTask: (params: A2ATaskSendParams, signal: AbortSignal) => Promise<A2ATask>
  getTask: (params: A2ATaskGetParams, signal: AbortSignal) => Promise<A2ATask>
  cancelTask: (params: A2ATaskCancelParams, signal: AbortSignal) => Promise<A2ATask>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false
  }
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function readOptionalMetadata(value: unknown, fieldName: string): Record<string, unknown> | undefined {
  if (value === undefined) return undefined
  if (!isPlainRecord(value)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, `${fieldName} must be an object`)
  }
  return { ...value }
}

function readOptionalStringArray(value: unknown, fieldName: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      `${fieldName} must be an array of non-empty strings`,
    )
  }
  return [...value]
}

export function createJsonRpcErrorResponse(
  id: A2AJsonRpcId | null,
  code: number,
  message: string,
  data?: unknown,
): A2AJsonRpcErrorResponse {
  const error: A2AJsonRpcError = data === undefined ? { code, message } : { code, message, data }
  return {
    jsonrpc: '2.0',
    id,
    error,
  }
}

/**
 * Constant-time token comparison using `crypto.timingSafeEqual`.
 * Always fails closed when either token is empty.
 */
export function constantTimeTokenEquals(presented: string, expected: string): boolean {
  if (!presented || !expected) return false
  const left = Buffer.from(presented, 'utf8')
  const right = Buffer.from(expected, 'utf8')
  if (left.length !== right.length) return false
  return timingSafeEqual(left, right)
}

/** Extracts a non-empty Bearer credential from an HTTP Authorization header. */
export function extractBearerToken(authorization: string | string[] | undefined): string | null {
  if (typeof authorization !== 'string') return null
  if (!authorization.startsWith('Bearer ')) return null
  const token = authorization.slice(7)
  if (!token || /\s/.test(token)) return null
  return token
}

/** Timing-safe Bearer verification. Never accepts an empty expected token. */
export function verifyBearerAuth(
  authorization: string | string[] | undefined,
  expectedToken: string,
): boolean {
  if (!expectedToken) return false
  const presented = extractBearerToken(authorization)
  if (!presented) return false
  return constantTimeTokenEquals(presented, expectedToken)
}

export function validatePayloadByteLength(
  payload: string | Buffer,
  maxBytes: number = A2A_MAX_BODY_BYTES,
): boolean {
  const byteLength = typeof payload === 'string' ? Buffer.byteLength(payload, 'utf8') : payload.byteLength
  return byteLength <= maxBytes
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return LOOPBACK_HOSTS.has(normalized) || normalized.endsWith('.localhost')
}

function parseIpv4Octets(host: string): [number, number, number, number] | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host)
  if (!match) return null
  const octets = [
    Number.parseInt(match[1]!, 10),
    Number.parseInt(match[2]!, 10),
    Number.parseInt(match[3]!, 10),
    Number.parseInt(match[4]!, 10),
  ] as [number, number, number, number]
  if (octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return null
  }
  return octets
}

function isIpv4Loopback(octets: [number, number, number, number]): boolean {
  return octets[0] === 127
}

function isPrivateOrReservedIpv4(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets
  if (a === 0) return true // 0.0.0.0/8 unspecified
  if (a === 10) return true // 10.0.0.0/8 RFC 1918
  if (a === 100 && b >= 64 && b <= 127) return true // 100.64.0.0/10 CGNAT
  if (a === 169 && b === 254) return true // 169.254.0.0/16 link-local & cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // 172.16.0.0/12 RFC 1918
  if (a === 192 && b === 0 && c === 0) return true // 192.0.0.0/24 IETF protocol
  if (a === 192 && b === 168) return true // 192.168.0.0/16 RFC 1918
  if (a === 198 && (b === 18 || b === 19)) return true // 198.18.0.0/15 benchmark
  if (a >= 224) return true // multicast & reserved / broadcast
  return false
}

function extractMappedIpv4FromIpv6(normalizedIpv6: string): [number, number, number, number] | null {
  const dotted = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(normalizedIpv6)
  if (dotted) return parseIpv4Octets(dotted[1]!)
  const hexPair = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalizedIpv6)
  if (hexPair) {
    const hi = Number.parseInt(hexPair[1]!, 16)
    const lo = Number.parseInt(hexPair[2]!, 16)
    return [(hi >> 8) & 0xFF, hi & 0xFF, (lo >> 8) & 0xFF, lo & 0xFF]
  }
  return null
}

function isBlockedA2AHostname(hostname: string, allowLoopback: boolean): boolean {
  const stripped = hostname.toLowerCase().replace(/^\[|\]$/g, '').split('%')[0] ?? ''
  if (!stripped) return true

  if (
    stripped === 'metadata.google.internal' ||
    stripped === 'metadata.goog' ||
    stripped === 'instance-data' ||
    stripped.endsWith('.internal')
  ) {
    return true
  }

  if (stripped === 'localhost' || stripped.endsWith('.localhost')) {
    return !allowLoopback
  }

  const ipv4 = parseIpv4Octets(stripped)
  if (ipv4) {
    if (isIpv4Loopback(ipv4)) return !allowLoopback
    return isPrivateOrReservedIpv4(ipv4)
  }

  if (stripped.includes(':')) {
    if (stripped === '::' || stripped === '0:0:0:0:0:0:0:0') return true
    if (stripped === '::1' || stripped === '0:0:0:0:0:0:0:1') return !allowLoopback
    const mapped = extractMappedIpv4FromIpv6(stripped)
    if (mapped) {
      if (isIpv4Loopback(mapped)) return !allowLoopback
      return isPrivateOrReservedIpv4(mapped)
    }
    if (
      /^fe[89ab][0-9a-f]:/.test(stripped) || // fe80::/10 link-local
      /^f[cd][0-9a-f]{2}:/.test(stripped) || // fc00::/7 ULA private
      /^ff[0-9a-f]{2}:/.test(stripped) || // ff00::/8 multicast
      stripped.startsWith('64:ff9b::') // NAT64 well-known prefix
    ) {
      return true
    }
  }

  return false
}

/**
 * Strict URL guard for A2A discovery & RPC endpoints.
 *
 * Allows `https:` for public remote endpoints and `http:` strictly for loopback
 * hosts (`127.0.0.1`, `localhost`, `::1`) when `allowHttpLoopback` is enabled.
 * Rejects embedded userinfo credentials, private/link-local/metadata IP ranges,
 * loopback targets when `allowHttpLoopback` is false, and non-HTTP(S) schemes.
 */
export function assertValidA2AUrl(
  rawUrl: string,
  options: { allowHttpLoopback?: boolean } = {},
): URL {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'A2A URL must be a non-empty string')
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  }
  catch {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, `Invalid A2A URL: ${rawUrl}`)
  }

  if (parsed.username || parsed.password) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'A2A URL must not contain embedded credentials',
    )
  }

  const allowHttpLoopback = options.allowHttpLoopback !== false

  if (parsed.protocol === 'https:') {
    if (!parsed.hostname) {
      throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'A2A URL must include a hostname')
    }
    if (isBlockedA2AHostname(parsed.hostname, allowHttpLoopback)) {
      throw new A2AProtocolError(
        A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
        `A2A URL target host is blocked: ${parsed.hostname}`,
      )
    }
    return parsed
  }

  if (parsed.protocol === 'http:' && allowHttpLoopback && isLoopbackHostname(parsed.hostname)) {
    return parsed
  }

  throw new A2AProtocolError(
    A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
    'A2A URL must use https: or a loopback http: address (127.0.0.1, localhost, ::1)',
  )
}

export function isA2ATaskState(value: unknown): value is A2ATaskState {
  return typeof value === 'string' && (A2A_TASK_STATES as readonly string[]).includes(value)
}

export function isTerminalTaskState(state: A2ATaskState): state is A2ATerminalTaskState {
  return TERMINAL_STATES.has(state as A2ATerminalTaskState)
}

export function canTransitionTaskState(from: A2ATaskState, to: A2ATaskState): boolean {
  return A2A_ALLOWED_TASK_TRANSITIONS[from].includes(to)
}

export function assertTaskStateTransition(from: A2ATaskState, to: A2ATaskState): void {
  if (!canTransitionTaskState(from, to)) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_STATE_TRANSITION,
      `Invalid A2A task state transition: ${from} -> ${to}`,
      { from, to },
    )
  }
}

export function validateTaskId(value: unknown, fieldName = 'id'): string {
  if (typeof value !== 'string' || !TASK_ID_PATTERN.test(value)) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      `${fieldName} must match ${TASK_ID_PATTERN.source}`,
    )
  }
  return value
}

export function validateA2APart(value: unknown): A2APart {
  if (!isPlainRecord(value)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'Part must be an object')
  }

  const metadata = readOptionalMetadata(value.metadata, 'part.metadata')
  const partType = value.type

  if (partType === 'text') {
    if (typeof value.text !== 'string') {
      throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'Text part requires string text')
    }
    return metadata ? { type: 'text', text: value.text, metadata } : { type: 'text', text: value.text }
  }

  if (partType === 'data') {
    if (!isPlainRecord(value.data)) {
      throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'Data part requires object data')
    }
    return metadata
      ? { type: 'data', data: { ...value.data }, metadata }
      : { type: 'data', data: { ...value.data } }
  }

  if (partType === 'file') {
    if (!isPlainRecord(value.file)) {
      throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'File part requires object file')
    }
    const rawFile = value.file
    const hasBytes = typeof rawFile.bytes === 'string' && rawFile.bytes.length > 0
    const hasUri = typeof rawFile.uri === 'string' && rawFile.uri.length > 0
    if (!hasBytes && !hasUri) {
      throw new A2AProtocolError(
        A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
        'File part requires non-empty bytes or uri',
      )
    }
    if (rawFile.uri !== undefined) {
      assertValidA2AUrl(String(rawFile.uri))
    }
    if (rawFile.name !== undefined && typeof rawFile.name !== 'string') {
      throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'file.name must be a string')
    }
    if (rawFile.mimeType !== undefined && typeof rawFile.mimeType !== 'string') {
      throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'file.mimeType must be a string')
    }
    const file: A2AFileContent = {
      ...(rawFile.name !== undefined ? { name: rawFile.name } : {}),
      ...(rawFile.mimeType !== undefined ? { mimeType: rawFile.mimeType } : {}),
      ...(hasBytes ? { bytes: rawFile.bytes as string } : {}),
      ...(hasUri ? { uri: rawFile.uri as string } : {}),
    }
    return metadata ? { type: 'file', file, metadata } : { type: 'file', file }
  }

  throw new A2AProtocolError(
    A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
    `Unsupported part type: ${String(partType)}`,
  )
}

export function validateA2AMessage(value: unknown): A2AMessage {
  if (!isPlainRecord(value)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'message must be an object')
  }

  if (value.role !== 'user' && value.role !== 'agent') {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'message.role must be "user" or "agent"',
    )
  }

  if (!Array.isArray(value.parts) || value.parts.length === 0 || value.parts.length > MAX_PARTS_PER_MESSAGE) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      `message.parts must contain 1..${MAX_PARTS_PER_MESSAGE} parts`,
    )
  }

  const parts = value.parts.map(validateA2APart)
  const metadata = readOptionalMetadata(value.metadata, 'message.metadata')
  if (value.messageId !== undefined && (typeof value.messageId !== 'string' || !value.messageId.trim())) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'message.messageId must be a non-empty string',
    )
  }

  return {
    role: value.role,
    parts,
    ...(value.messageId !== undefined ? { messageId: value.messageId } : {}),
    ...(metadata ? { metadata } : {}),
  }
}

export function validateA2AArtifact(value: unknown): A2AArtifact {
  if (!isPlainRecord(value)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'artifact must be an object')
  }

  if (!Array.isArray(value.parts) || value.parts.length === 0 || value.parts.length > MAX_PARTS_PER_MESSAGE) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      `artifact.parts must contain 1..${MAX_PARTS_PER_MESSAGE} parts`,
    )
  }

  const parts = value.parts.map(validateA2APart)
  const metadata = readOptionalMetadata(value.metadata, 'artifact.metadata')

  if (value.artifactId !== undefined && typeof value.artifactId !== 'string') {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'artifact.artifactId must be a string')
  }
  if (value.name !== undefined && typeof value.name !== 'string') {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'artifact.name must be a string')
  }
  if (value.description !== undefined && typeof value.description !== 'string') {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'artifact.description must be a string')
  }
  if (value.index !== undefined && (!Number.isInteger(value.index) || (value.index as number) < 0)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'artifact.index must be a non-negative integer')
  }
  if (value.append !== undefined && typeof value.append !== 'boolean') {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'artifact.append must be a boolean')
  }
  if (value.lastChunk !== undefined && typeof value.lastChunk !== 'boolean') {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'artifact.lastChunk must be a boolean')
  }

  return {
    parts,
    ...(value.artifactId !== undefined ? { artifactId: value.artifactId } : {}),
    ...(value.name !== undefined ? { name: value.name } : {}),
    ...(value.description !== undefined ? { description: value.description } : {}),
    ...(value.index !== undefined ? { index: value.index as number } : {}),
    ...(value.append !== undefined ? { append: value.append } : {}),
    ...(value.lastChunk !== undefined ? { lastChunk: value.lastChunk } : {}),
    ...(metadata ? { metadata } : {}),
  }
}

export function validateA2ATaskStatus(value: unknown): A2ATaskStatus {
  if (!isPlainRecord(value)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'status must be an object')
  }
  if (!isA2ATaskState(value.state)) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      `Invalid task state: ${String(value.state)}`,
    )
  }
  const timestamp = typeof value.timestamp === 'string' && value.timestamp.trim()
    ? value.timestamp
    : new Date().toISOString()

  return {
    state: value.state,
    timestamp,
    ...(value.message !== undefined ? { message: validateA2AMessage(value.message) } : {}),
  }
}

export function validateA2ATask(value: unknown): A2ATask {
  if (!isPlainRecord(value)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'task must be an object')
  }
  const id = validateTaskId(value.id, 'task.id')
  const status = validateA2ATaskStatus(value.status)

  if (value.sessionId !== undefined && typeof value.sessionId !== 'string') {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'task.sessionId must be a string')
  }
  if (value.contextId !== undefined && typeof value.contextId !== 'string') {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'task.contextId must be a string')
  }

  let history: A2AMessage[] | undefined
  if (value.history !== undefined) {
    if (!Array.isArray(value.history)) {
      throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'task.history must be an array')
    }
    history = value.history.map(validateA2AMessage)
  }

  let artifacts: A2AArtifact[] | undefined
  if (value.artifacts !== undefined) {
    if (!Array.isArray(value.artifacts)) {
      throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'task.artifacts must be an array')
    }
    artifacts = value.artifacts.map(validateA2AArtifact)
  }

  let statusHistory: A2ATaskStatus[] | undefined
  if (value.statusHistory !== undefined) {
    if (!Array.isArray(value.statusHistory)) {
      throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'task.statusHistory must be an array')
    }
    statusHistory = value.statusHistory.map(validateA2ATaskStatus)
  }

  const metadata = readOptionalMetadata(value.metadata, 'task.metadata')

  return {
    id,
    status,
    ...(value.sessionId !== undefined ? { sessionId: value.sessionId } : {}),
    ...(value.contextId !== undefined ? { contextId: value.contextId } : {}),
    ...(history !== undefined ? { history } : {}),
    ...(artifacts !== undefined ? { artifacts } : {}),
    ...(statusHistory !== undefined ? { statusHistory } : {}),
    ...(metadata ? { metadata } : {}),
  }
}

export function validateA2AStreamEvent(value: unknown): A2AStreamEvent {
  if (!isPlainRecord(value)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'stream event must be an object')
  }
  const id = validateTaskId(value.id, 'event.id')
  const metadata = readOptionalMetadata(value.metadata, 'event.metadata')

  if (value.kind === 'status-update' || (!hasOwn(value, 'kind') && hasOwn(value, 'status'))) {
    const status = validateA2ATaskStatus(value.status)
    const isFinal = value.final === true
    return {
      kind: 'status-update',
      id,
      status,
      final: isFinal,
      ...(metadata ? { metadata } : {}),
    }
  }

  if (value.kind === 'artifact-update' || (!hasOwn(value, 'kind') && hasOwn(value, 'artifact'))) {
    const artifact = validateA2AArtifact(value.artifact)
    return {
      kind: 'artifact-update',
      id,
      artifact,
      ...(typeof value.final === 'boolean' ? { final: value.final } : {}),
      ...(metadata ? { metadata } : {}),
    }
  }

  throw new A2AProtocolError(
    A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
    `Unsupported A2A stream event kind: ${String(value.kind)}`,
  )
}

function validateAgentExtension(value: unknown): A2AAgentExtension {
  if (!isPlainRecord(value) || typeof value.uri !== 'string' || !value.uri.trim()) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'extension.uri must be a non-empty string')
  }
  if (value.description !== undefined && typeof value.description !== 'string') {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'extension.description must be a string')
  }
  if (value.required !== undefined && typeof value.required !== 'boolean') {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'extension.required must be a boolean')
  }
  const params = readOptionalMetadata(value.params, 'extension.params')
  return {
    uri: value.uri,
    ...(value.description !== undefined ? { description: value.description } : {}),
    ...(value.required !== undefined ? { required: value.required } : {}),
    ...(params ? { params } : {}),
  }
}

function validateAgentSkill(value: unknown): A2AAgentSkill {
  if (!isPlainRecord(value)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'skill must be an object')
  }
  if (typeof value.id !== 'string' || !value.id.trim()) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'skill.id must be a non-empty string')
  }
  if (typeof value.name !== 'string' || !value.name.trim()) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'skill.name must be a non-empty string')
  }
  if (typeof value.description !== 'string' || !value.description.trim()) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'skill.description must be a non-empty string')
  }

  const tags = readOptionalStringArray(value.tags, 'skill.tags')
  const examples = readOptionalStringArray(value.examples, 'skill.examples')
  const inputModes = readOptionalStringArray(value.inputModes, 'skill.inputModes')
  const outputModes = readOptionalStringArray(value.outputModes, 'skill.outputModes')
  const metadata = readOptionalMetadata(value.metadata, 'skill.metadata')

  return {
    id: value.id,
    name: value.name,
    description: value.description,
    ...(tags ? { tags } : {}),
    ...(examples ? { examples } : {}),
    ...(inputModes ? { inputModes } : {}),
    ...(outputModes ? { outputModes } : {}),
    ...(metadata ? { metadata } : {}),
  }
}

export function validateA2AAgentCard(
  value: unknown,
  options: { allowHttpLoopback?: boolean } = {},
): A2AAgentCard {
  if (!isPlainRecord(value)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'AgentCard must be an object')
  }
  if (typeof value.name !== 'string' || !value.name.trim()) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'AgentCard.name must be a non-empty string')
  }
  if (typeof value.description !== 'string' || !value.description.trim()) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'AgentCard.description must be a non-empty string',
    )
  }
  if (typeof value.version !== 'string' || !value.version.trim()) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'AgentCard.version must be a non-empty string',
    )
  }

  assertValidA2AUrl(String(value.url ?? ''), options)

  if (!isPlainRecord(value.capabilities)) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'AgentCard.capabilities must be an object',
    )
  }
  const rawCaps = value.capabilities
  if (
    typeof rawCaps.streaming !== 'boolean'
    || typeof rawCaps.pushNotifications !== 'boolean'
    || typeof rawCaps.stateTransitionHistory !== 'boolean'
  ) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'AgentCard.capabilities requires boolean streaming, pushNotifications, and stateTransitionHistory',
    )
  }
  let extensions: A2AAgentExtension[] | undefined
  if (rawCaps.extensions !== undefined) {
    if (!Array.isArray(rawCaps.extensions)) {
      throw new A2AProtocolError(
        A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
        'AgentCard.capabilities.extensions must be an array',
      )
    }
    extensions = rawCaps.extensions.map(validateAgentExtension)
  }
  const capabilities: A2AAgentCapabilities = {
    streaming: rawCaps.streaming,
    pushNotifications: rawCaps.pushNotifications,
    stateTransitionHistory: rawCaps.stateTransitionHistory,
    ...(extensions ? { extensions } : {}),
  }

  if (!isPlainRecord(value.authentication)) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'AgentCard.authentication must be an object',
    )
  }
  const schemes = readOptionalStringArray(value.authentication.schemes, 'AgentCard.authentication.schemes')
  if (!schemes || schemes.length === 0) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'AgentCard.authentication.schemes must be a non-empty array of strings',
    )
  }
  if (
    value.authentication.credentials !== undefined
    && typeof value.authentication.credentials !== 'string'
  ) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'AgentCard.authentication.credentials must be a string',
    )
  }
  const authentication: A2AAgentAuthentication = {
    schemes,
    ...(value.authentication.credentials !== undefined
      ? { credentials: value.authentication.credentials }
      : {}),
  }

  if (!Array.isArray(value.skills) || value.skills.length > MAX_SKILLS_PER_CARD) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      `AgentCard.skills must be an array of at most ${MAX_SKILLS_PER_CARD} items`,
    )
  }
  const skills = value.skills.map(validateAgentSkill)

  let provider: A2AAgentProvider | undefined
  if (value.provider !== undefined) {
    if (!isPlainRecord(value.provider) || typeof value.provider.organization !== 'string' || !value.provider.organization.trim()) {
      throw new A2AProtocolError(
        A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
        'AgentCard.provider.organization must be a non-empty string',
      )
    }
    if (value.provider.url !== undefined) {
      assertValidA2AUrl(String(value.provider.url), options)
    }
    provider = {
      organization: value.provider.organization,
      ...(value.provider.url !== undefined ? { url: value.provider.url as string } : {}),
    }
  }

  if (value.documentationUrl !== undefined) {
    assertValidA2AUrl(String(value.documentationUrl), options)
  }
  if (value.protocolVersion !== undefined && typeof value.protocolVersion !== 'string') {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      'AgentCard.protocolVersion must be a string',
    )
  }

  const defaultInputModes = readOptionalStringArray(value.defaultInputModes, 'AgentCard.defaultInputModes')
  const defaultOutputModes = readOptionalStringArray(value.defaultOutputModes, 'AgentCard.defaultOutputModes')
  const metadata = readOptionalMetadata(value.metadata, 'AgentCard.metadata')

  return {
    name: value.name,
    description: value.description,
    url: value.url as string,
    version: value.version,
    capabilities,
    authentication,
    skills,
    ...(value.protocolVersion !== undefined ? { protocolVersion: value.protocolVersion } : {}),
    ...(provider ? { provider } : {}),
    ...(value.documentationUrl !== undefined ? { documentationUrl: value.documentationUrl as string } : {}),
    ...(defaultInputModes ? { defaultInputModes } : {}),
    ...(defaultOutputModes ? { defaultOutputModes } : {}),
    ...(metadata ? { metadata } : {}),
  }
}

function validateHistoryLength(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > MAX_HISTORY_LENGTH) {
    throw new A2AProtocolError(
      A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
      `historyLength must be an integer between 0 and ${MAX_HISTORY_LENGTH}`,
    )
  }
  return value
}

export function validateTaskSendParams(params: unknown): A2ATaskSendParams {
  if (!isPlainRecord(params)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'params must be an object')
  }
  const id = params.id === undefined ? undefined : validateTaskId(params.id, 'params.id')
  const sessionId = params.sessionId === undefined ? undefined : validateTaskId(params.sessionId, 'params.sessionId')
  const contextId = params.contextId === undefined ? undefined : validateTaskId(params.contextId, 'params.contextId')
  const message = validateA2AMessage(params.message)
  const historyLength = validateHistoryLength(params.historyLength)
  const acceptedOutputModes = readOptionalStringArray(
    params.acceptedOutputModes,
    'params.acceptedOutputModes',
  )
  const metadata = readOptionalMetadata(params.metadata, 'params.metadata')

  return {
    message,
    ...(id !== undefined ? { id } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(contextId !== undefined ? { contextId } : {}),
    ...(historyLength !== undefined ? { historyLength } : {}),
    ...(acceptedOutputModes ? { acceptedOutputModes } : {}),
    ...(metadata ? { metadata } : {}),
  }
}

export function validateTaskGetParams(params: unknown): A2ATaskGetParams {
  if (!isPlainRecord(params)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'params must be an object')
  }
  const id = validateTaskId(params.id, 'params.id')
  const historyLength = validateHistoryLength(params.historyLength)
  const metadata = readOptionalMetadata(params.metadata, 'params.metadata')

  return {
    id,
    ...(historyLength !== undefined ? { historyLength } : {}),
    ...(metadata ? { metadata } : {}),
  }
}

export function validateTaskCancelParams(params: unknown): A2ATaskCancelParams {
  if (!isPlainRecord(params)) {
    throw new A2AProtocolError(A2A_JSON_RPC_ERRORS.INVALID_PARAMS, 'params must be an object')
  }
  const id = validateTaskId(params.id, 'params.id')
  const metadata = readOptionalMetadata(params.metadata, 'params.metadata')

  return {
    id,
    ...(metadata ? { metadata } : {}),
  }
}

export type ParseA2AJsonRpcResult
  = | { request: A2AJsonRpcRequest }
    | { failure: A2AJsonRpcErrorResponse, tooLarge?: boolean }

/**
 * Parses and validates one JSON-RPC 2.0 request envelope.
 *
 * Rejects oversized bodies, JSON batch arrays, missing/null `id`, wrong `jsonrpc`
 * version, and non-string or empty `method`.
 */
export function parseA2AJsonRpcRequest(
  raw: string,
  maxBytes: number = A2A_MAX_BODY_BYTES,
): ParseA2AJsonRpcResult {
  if (!validatePayloadByteLength(raw, maxBytes)) {
    return {
      tooLarge: true,
      failure: createJsonRpcErrorResponse(
        null,
        A2A_JSON_RPC_ERRORS.SERVER_ERROR,
        'Request body too large',
      ),
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  }
  catch {
    return {
      failure: createJsonRpcErrorResponse(null, A2A_JSON_RPC_ERRORS.PARSE_ERROR, 'Parse error'),
    }
  }

  if (!isPlainRecord(parsed)) {
    return {
      failure: createJsonRpcErrorResponse(
        null,
        A2A_JSON_RPC_ERRORS.INVALID_REQUEST,
        'Invalid Request',
      ),
    }
  }

  const { jsonrpc, id, method } = parsed
  if (!hasOwn(parsed, 'id') || id === null || (typeof id !== 'string' && typeof id !== 'number')) {
    return {
      failure: createJsonRpcErrorResponse(
        null,
        A2A_JSON_RPC_ERRORS.INVALID_REQUEST,
        'Invalid Request: id must be a string or number',
      ),
    }
  }
  if (typeof id === 'number' && !Number.isFinite(id)) {
    return {
      failure: createJsonRpcErrorResponse(
        null,
        A2A_JSON_RPC_ERRORS.INVALID_REQUEST,
        'Invalid Request: numeric id must be finite',
      ),
    }
  }

  if (jsonrpc !== '2.0' || typeof method !== 'string' || !method.trim()) {
    return {
      failure: createJsonRpcErrorResponse(
        id,
        A2A_JSON_RPC_ERRORS.INVALID_REQUEST,
        'Invalid Request',
      ),
    }
  }

  return {
    request: {
      jsonrpc: '2.0',
      id,
      method,
      params: parsed.params,
    },
  }
}

export async function dispatchA2ARequest(
  request: A2AJsonRpcRequest,
  handlers: A2ARpcHandlers,
  signal: AbortSignal,
): Promise<A2AJsonRpcResponse> {
  try {
    switch (request.method) {
      case 'tasks/send': {
        const params = validateTaskSendParams(request.params)
        const task = await handlers.sendTask(params, signal)
        return { jsonrpc: '2.0', id: request.id, result: task }
      }
      case 'tasks/get': {
        const params = validateTaskGetParams(request.params)
        const task = await handlers.getTask(params, signal)
        return { jsonrpc: '2.0', id: request.id, result: task }
      }
      case 'tasks/cancel': {
        const params = validateTaskCancelParams(request.params)
        const task = await handlers.cancelTask(params, signal)
        return { jsonrpc: '2.0', id: request.id, result: task }
      }
      case 'tasks/sendSubscribe':
        return createJsonRpcErrorResponse(
          request.id,
          A2A_JSON_RPC_ERRORS.UNSUPPORTED_OPERATION,
          'tasks/sendSubscribe requires SSE streaming transport',
        )
      default:
        return createJsonRpcErrorResponse(
          request.id,
          A2A_JSON_RPC_ERRORS.METHOD_NOT_FOUND,
          `Method not found: ${request.method}`,
        )
    }
  }
  catch (error) {
    if (error instanceof A2AProtocolError) {
      return createJsonRpcErrorResponse(request.id, error.code, error.message, error.data)
    }
    return createJsonRpcErrorResponse(
      request.id,
      A2A_JSON_RPC_ERRORS.INTERNAL_ERROR,
      'Internal error',
    )
  }
}

/** Formats one Server-Sent Events `data:` frame for JSON-RPC streaming responses. */
export function formatSseDataEvent(payload: unknown): string {
  const serialized = JSON.stringify(payload)
  return `data: ${serialized}\n\n`
}

/**
 * Incremental Server-Sent Events parser that tolerates arbitrary UTF-8 chunk
 * boundaries, `\r\n` and `\n` line endings, comment lines, and multi-line `data:`.
 */
export class SseEventParser {
  private buffer = ''
  private dataLines: string[] = []
  private pendingCarriageReturn = false

  feed(chunk: string): string[] {
    if (!chunk) return []
    let text = chunk
    if (this.pendingCarriageReturn) {
      this.pendingCarriageReturn = false
      if (text.startsWith('\n')) {
        text = text.slice(1)
      }
    }
    if (!text) return []
    if (text.endsWith('\r')) {
      this.pendingCarriageReturn = true
    }

    this.buffer += text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
    const events: string[] = []

    let newlineIndex = this.buffer.indexOf('\n')
    while (newlineIndex !== -1) {
      const line = this.buffer.slice(0, newlineIndex)
      this.buffer = this.buffer.slice(newlineIndex + 1)
      this.processLine(line, events)
      newlineIndex = this.buffer.indexOf('\n')
    }

    return events
  }

  flush(): string[] {
    this.pendingCarriageReturn = false
    const events: string[] = []
    if (this.buffer.length > 0) {
      this.processLine(this.buffer, events)
      this.buffer = ''
    }
    if (this.dataLines.length > 0) {
      events.push(this.dataLines.join('\n'))
      this.dataLines = []
    }
    return events
  }

  private processLine(line: string, events: string[]): void {
    if (line === '') {
      if (this.dataLines.length > 0) {
        events.push(this.dataLines.join('\n'))
        this.dataLines = []
      }
      return
    }
    if (line.startsWith(':')) {
      return
    }
    if (line.startsWith('data:')) {
      const rawValue = line.slice(5)
      this.dataLines.push(rawValue.startsWith(' ') ? rawValue.slice(1) : rawValue)
    }
  }
}
