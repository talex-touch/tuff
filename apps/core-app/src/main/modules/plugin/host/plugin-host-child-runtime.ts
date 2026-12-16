import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { types as utilTypes } from 'node:util'
import vm from 'node:vm'
import { createDeclarativeUiHelpers } from '@talex-touch/utils/core-box'
import { createRecommendationWeightModel } from '@talex-touch/utils/core-box/recommendation-weights'
import { INTELLIGENCE_ERROR_CODES } from '@talex-touch/utils/transport/events/types'
import {
  DEFAULT_HOST_WIRE_LIMITS,
  decodeHostWireValue,
  encodeHostWireValue,
  type HostWireLimits,
  type HostWireResourceDescriptor
} from './plugin-host-wire-codec'
import {
  PLUGIN_CHANNEL_OPERATION_IDS,
  PLUGIN_FLOW_OPERATION_IDS,
  PLUGIN_QUICK_OPS_OPERATION_IDS
} from './plugin-host-request-reply'
import { PLUGIN_SNIPASTE_ACTION_IDS } from './plugin-process-capabilities'
import { PLUGIN_SYSTEM_ACTION_IDS } from './plugin-system-capabilities'
import { PLUGIN_WINDOW_MANAGER_ACTION_IDS } from './plugin-window-manager-capabilities'
import { PLUGIN_WINDOW_PRESET_ACTION_IDS } from './plugin-window-preset-capabilities'
import { WINDOW_GEOMETRY_COMMAND_IDS } from '../../window-ax/types'
import { privilegedPluginFor } from '../../../../shared/privileged-plugins'
import {
  PLUGIN_HOST_CAPABILITIES,
  PLUGIN_HOST_LIFECYCLE_METHODS,
  type PluginHostCapability,
  type PluginHostCapabilityDeclaration,
  type PluginHostLifecycleMethod
} from './plugin-host-wire'

export type PluginHostChildErrorCode =
  | 'PLUGIN_HOST_CHILD_LOAD_INVALID'
  | 'PLUGIN_HOST_CHILD_SCRIPT_FAILED'
  | 'PLUGIN_HOST_CHILD_EXPORT_INVALID'
  | 'PLUGIN_HOST_CHILD_LIFECYCLE_PAYLOAD_INVALID'
  | 'PLUGIN_HOST_CHILD_LIFECYCLE_FAILED'
  | 'PLUGIN_HOST_CHILD_CANCELLED'
  | 'PLUGIN_HOST_CHILD_CLOSED'
  | 'PLUGIN_HOST_CHILD_RESULT_INVALID'

export class PluginHostChildError extends Error {
  constructor(readonly code: PluginHostChildErrorCode) {
    super(code)
    this.name = 'PluginHostChildError'
  }
}

export type PluginHostSnapshotValue =
  | null
  | boolean
  | number
  | string
  | readonly PluginHostSnapshotValue[]
  | { readonly [key: string]: PluginHostSnapshotValue }

export interface PluginHostLoadSnapshot {
  readonly platform: string
  readonly arch: string
  readonly locale: string
  readonly manifest: Readonly<Record<string, PluginHostSnapshotValue>>
}

export interface PluginHostLoadPayload {
  readonly scriptContent: string
  readonly snapshot: PluginHostLoadSnapshot
  readonly capabilityManifest: readonly PluginHostCapabilityDeclaration[]
  readonly callbackLimits: {
    readonly maxCallbacks: number
    readonly maxConcurrentCallbacks: number
    readonly maxResources: number
  }
}

interface ContextTransportNode {
  readonly type:
    | 'null'
    | 'boolean'
    | 'number'
    | 'string'
    | 'undefined'
    | 'array'
    | 'object'
    | 'bytes'
    | 'error'
    | 'callback'
    | 'resource'
  readonly value?: unknown
}

interface ContextAbortSignal {
  readonly aborted: boolean
  readonly reason?: unknown
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void
  removeEventListener(type: 'abort', listener: () => void): void
}

interface ContextAbortController {
  readonly signal: ContextAbortSignal
  abort(reason?: unknown): void
}

interface ContextBridge {
  setTimeout(callback: () => unknown, delay: number): number
  setInterval(callback: () => unknown, delay: number): number
  setImmediate(callback: () => unknown): number
  clearTimer(id: number): void
  reportUnhandledError(): void
  utf8ByteLength(value: string): number
  encodeUtf8(value: string): string
  decodeUtf8(value: number[]): string
  parseUrl(input: string, base?: string): string
  buildDeclarativeUi(method: string, argsJson: string): string
  randomBytes(length: number): string
  randomUUID(): string
  digest(algorithm: string, value: number[]): string
  invokeCapability(
    capability: string,
    payloadJson: string,
    callbacks: unknown[],
    settle: (outcomeJson: string) => void
  ): void
  disposeResource(id: string, kind: string, settle: (outcomeJson: string) => void): void
}

export interface PluginPreludeLifecycleCall {
  readonly promise: Promise<unknown>
  readonly completion: Promise<void>
  cancel(): void
}

export interface PluginPreludeRuntime {
  readonly methods: readonly PluginHostLifecycleMethod[]
  callLifecycle(method: PluginHostLifecycleMethod, payload: unknown): PluginPreludeLifecycleCall
  callCallback(callback: () => unknown): PluginPreludeLifecycleCall
  shutdown(): void
}

export interface LoadPluginPreludeOptions {
  limits?: Partial<HostWireLimits>
  onUnhandledError?: () => void
  invokeCapability?: (
    capability: PluginHostCapability,
    payload: unknown,
    scopeId?: number
  ) => Promise<unknown>
  cancelCapabilityScope?: (scopeId: number) => void
  releaseCapabilityScope?: (scopeId: number) => void
  cancelCapabilities?: () => void
  inspectResource?: (value: unknown) => HostWireResourceDescriptor | null
  disposeResource?: (id: string, kind: HostWireResourceDescriptor['kind']) => Promise<void>
}

const CAPABILITIES = new Set<string>(PLUGIN_HOST_CAPABILITIES)
const LIFECYCLE_METHODS = new Set<string>(PLUGIN_HOST_LIFECYCLE_METHODS)
const DECLARATIVE_UI_HELPER_METHODS = Object.freeze([
  'item',
  'list',
  'grid',
  'detail',
  'swatch',
  'svgIcon',
  'ticker',
  'countdown',
  'elapsed',
  'totpTicker',
  'section',
  'action',
  'form',
  'emptyState',
  'menuBar'
] as const)
const ALLOWED_DECLARATIVE_UI_METHODS = new Set<string>(DECLARATIVE_UI_HELPER_METHODS)
const FORBIDDEN_SNAPSHOT_KEYS = new Set(['__proto__', 'prototype', 'constructor', '__tuffHostWire'])
const IDENTIFIER_PATTERN = /^[a-z0-9_-]+$/i
const CALLBACK_FIELD_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/
const FORBIDDEN_CALLBACK_FIELDS = new Set(['__proto__', 'prototype', 'constructor', 'then'])
const MAX_PLATFORM_FIELD_LENGTH = 32
const MAX_LOCALE_FIELD_LENGTH = 64
const MAX_CONTEXT_JSON_EXPANSION = 8
const CHILD_DIGEST_ALGORITHMS = new Map([
  ['SHA-1', 'sha1'],
  ['SHA-256', 'sha256'],
  ['SHA-384', 'sha384'],
  ['SHA-512', 'sha512'],
  ['MD5', 'md5']
])

class ContextTransportBudget {
  private bytes = 0
  private members = 0

  constructor(private readonly limits: HostWireLimits) {}

  enter(depth: number): void {
    if (depth > this.limits.maxDepth) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
  }

  addBytes(bytes: number): void {
    this.bytes += bytes
    if (this.bytes > this.limits.maxBytes) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
  }

  addMembers(members: number): void {
    this.members += members
    if (this.members > this.limits.maxMembers) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    this.addBytes(members * 8)
  }

  addString(value: string): void {
    if (this.bytes + value.length + 8 > this.limits.maxBytes) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    this.addBytes(Buffer.byteLength(value, 'utf8') + 8)
  }
}

function contextLimits(partial?: Partial<HostWireLimits>): HostWireLimits {
  const limits = { ...DEFAULT_HOST_WIRE_LIMITS, ...partial }
  for (const value of Object.values(limits)) {
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
    }
  }
  return limits
}

function exactRecord(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }
  const ownKeys = Reflect.ownKeys(value)
  if (ownKeys.length !== keys.length) {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }
  const expected = new Set(keys)
  for (const key of ownKeys) {
    if (typeof key !== 'string' || !expected.has(key)) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key)
    if (!descriptor?.enumerable || !('value' in descriptor)) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
    }
  }
  return value as Record<string, unknown>
}

function snapshotCallbackFields(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }
  const descriptors = Object.getOwnPropertyDescriptors(value) as unknown as PropertyDescriptorMap
  const lengthDescriptor = descriptors.length
  const length =
    lengthDescriptor && 'value' in lengthDescriptor ? lengthDescriptor.value : undefined
  if (!Number.isSafeInteger(length) || Number(length) < 0 || Number(length) > 64) {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }
  const allowedKeys = new Set<PropertyKey>(['length'])
  const fields: string[] = []
  for (let index = 0; index < Number(length); index += 1) {
    const key = String(index)
    allowedKeys.add(key)
    const descriptor = descriptors[key]
    const field = descriptor && 'value' in descriptor ? descriptor.value : undefined
    if (
      !descriptor?.enumerable ||
      typeof field !== 'string' ||
      !CALLBACK_FIELD_PATTERN.test(field) ||
      FORBIDDEN_CALLBACK_FIELDS.has(field) ||
      fields.includes(field)
    ) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
    }
    fields.push(field)
  }
  if (Reflect.ownKeys(descriptors).some((key) => !allowedKeys.has(key))) {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }
  return Object.freeze(fields)
}

function snapshotJsonValue(value: unknown): PluginHostSnapshotValue {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (Array.isArray(value)) {
    return Object.freeze(value.map((entry) => snapshotJsonValue(entry)))
  }
  const record = exactRecord(value, Reflect.ownKeys(value as object) as string[])
  const clone: Record<string, PluginHostSnapshotValue> = {}
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_SNAPSHOT_KEYS.has(key)) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
    }
    clone[key] = snapshotJsonValue(record[key])
  }
  return Object.freeze(clone)
}

function normalizedWireValue(value: unknown, limits?: Partial<HostWireLimits>): unknown {
  try {
    return decodeHostWireValue(encodeHostWireValue(value, { limits }), { limits })
  } catch {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }
}

export function parsePluginHostLoadPayload(
  value: unknown,
  limits: Partial<HostWireLimits> = DEFAULT_HOST_WIRE_LIMITS
): PluginHostLoadPayload {
  const normalized = exactRecord(normalizedWireValue(value, limits), [
    'scriptContent',
    'snapshot',
    'capabilityManifest',
    'callbackLimits'
  ])
  if (typeof normalized.scriptContent !== 'string') {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }

  const snapshot = exactRecord(normalized.snapshot, ['platform', 'arch', 'locale', 'manifest'])
  for (const field of ['platform', 'arch'] as const) {
    const entry = snapshot[field]
    if (
      typeof entry !== 'string' ||
      entry.length < 1 ||
      entry.length > MAX_PLATFORM_FIELD_LENGTH ||
      !IDENTIFIER_PATTERN.test(entry)
    ) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
    }
  }
  const locale = snapshot.locale
  if (
    typeof locale !== 'string' ||
    locale.length < 2 ||
    locale.length > MAX_LOCALE_FIELD_LENGTH ||
    !/^[A-Za-z0-9-]+$/.test(locale)
  ) {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }
  const manifest = snapshotJsonValue(snapshot.manifest)
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }

  if (!Array.isArray(normalized.capabilityManifest)) {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
  }
  const seenCapabilities = new Set<string>()
  const capabilityManifest = normalized.capabilityManifest.map((entry) => {
    const declaration = exactRecord(entry, ['id', 'callbackLifetime', 'callbackFields'])
    const capability = declaration.id
    const callbackLifetime = declaration.callbackLifetime
    const callbackFields = snapshotCallbackFields(declaration.callbackFields)
    if (
      typeof capability !== 'string' ||
      !CAPABILITIES.has(capability) ||
      seenCapabilities.has(capability) ||
      (callbackLifetime !== 'transient' && callbackLifetime !== 'resource')
    ) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
    }
    seenCapabilities.add(capability)
    return Object.freeze({
      id: capability as PluginHostCapability,
      callbackLifetime,
      callbackFields
    })
  })

  const callbackLimits = exactRecord(normalized.callbackLimits, [
    'maxCallbacks',
    'maxConcurrentCallbacks',
    'maxResources'
  ])
  for (const [key, maximum] of [
    ['maxCallbacks', 64],
    ['maxConcurrentCallbacks', 16],
    ['maxResources', 64]
  ] as const) {
    if (
      !Number.isSafeInteger(callbackLimits[key]) ||
      Number(callbackLimits[key]) < 1 ||
      Number(callbackLimits[key]) > maximum
    ) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_LOAD_INVALID')
    }
  }

  return Object.freeze({
    scriptContent: normalized.scriptContent,
    snapshot: Object.freeze({
      platform: snapshot.platform as string,
      arch: snapshot.arch as string,
      locale,
      manifest: manifest as Readonly<Record<string, PluginHostSnapshotValue>>
    }),
    capabilityManifest: Object.freeze(capabilityManifest),
    callbackLimits: Object.freeze({
      maxCallbacks: Number(callbackLimits.maxCallbacks),
      maxConcurrentCallbacks: Number(callbackLimits.maxConcurrentCallbacks),
      maxResources: Number(callbackLimits.maxResources)
    })
  })
}

class TimerRegistry {
  private nextId = 0
  private closed = false
  private readonly timers = new Map<number, NodeJS.Timeout | NodeJS.Immediate>()

  constructor(private readonly onUnhandledError: () => void) {}

  setTimeout(callback: () => unknown, delay: number): number {
    return this.schedule('timeout', callback, delay)
  }

  setInterval(callback: () => unknown, delay: number): number {
    return this.schedule('interval', callback, delay)
  }

  setImmediate(callback: () => unknown): number {
    if (this.closed || typeof callback !== 'function') return 0
    const id = this.allocateId()
    const handle = setImmediate(() => {
      this.timers.delete(id)
      this.invoke(callback)
    })
    this.timers.set(id, handle)
    return id
  }

  clear(id: number): void {
    if (!Number.isSafeInteger(id)) return
    const handle = this.timers.get(id)
    if (!handle) return
    this.timers.delete(id)
    clearTimeout(handle as NodeJS.Timeout)
    clearInterval(handle as NodeJS.Timeout)
    clearImmediate(handle as NodeJS.Immediate)
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    for (const id of [...this.timers.keys()]) this.clear(id)
  }

  private schedule(kind: 'timeout' | 'interval', callback: () => unknown, delay: number): number {
    if (this.closed || typeof callback !== 'function') return 0
    const id = this.allocateId()
    const normalizedDelay = Number.isFinite(delay) ? Math.max(0, Math.min(delay, 2 ** 31 - 1)) : 0
    const invoke = (): void => {
      if (kind === 'timeout') this.timers.delete(id)
      this.invoke(callback)
    }
    const handle =
      kind === 'timeout'
        ? setTimeout(invoke, normalizedDelay)
        : setInterval(invoke, normalizedDelay)
    handle.unref?.()
    this.timers.set(id, handle)
    return id
  }

  private allocateId(): number {
    this.nextId += 1
    if (!Number.isSafeInteger(this.nextId)) this.nextId = 1
    return this.nextId
  }

  private invoke(callback: () => unknown): void {
    try {
      callback()
    } catch {
      this.onUnhandledError()
    }
  }
}

function valueToContextNode(
  value: unknown,
  limits: HostWireLimits,
  ancestors = new WeakSet<object>(),
  budget = new ContextTransportBudget(limits),
  depth = 0,
  inspectResource?: (value: unknown) => HostWireResourceDescriptor | null
): ContextTransportNode {
  budget.enter(depth)
  if (value === undefined) {
    budget.addBytes(24)
    return { type: 'undefined' }
  }
  if (value === null) {
    budget.addBytes(8)
    return { type: 'null' }
  }
  if (typeof value === 'boolean') {
    budget.addBytes(8)
    return { type: 'boolean', value }
  }
  if (typeof value === 'string') {
    budget.addString(value)
    return { type: 'string', value }
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    budget.addBytes(8)
    return { type: 'number', value }
  }
  if (!value || typeof value !== 'object') {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LIFECYCLE_PAYLOAD_INVALID')
  }
  const resource = inspectResource?.(value)
  if (resource) {
    budget.addMembers(2)
    budget.addString(resource.id)
    budget.addString(resource.kind)
    return { type: 'resource', value: resource }
  }
  if (ancestors.has(value)) {
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_LIFECYCLE_PAYLOAD_INVALID')
  }
  ancestors.add(value)
  try {
    if (ArrayBuffer.isView(value)) {
      budget.addBytes(value.byteLength + 32)
      const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
      return { type: 'bytes', value: Array.from(bytes) }
    }
    if (value instanceof ArrayBuffer) {
      budget.addBytes(value.byteLength + 32)
      return { type: 'bytes', value: Array.from(new Uint8Array(value)) }
    }
    if (Array.isArray(value)) {
      budget.addMembers(value.length)
      return {
        type: 'array',
        value: value.map((entry) =>
          valueToContextNode(entry, limits, ancestors, budget, depth + 1, inspectResource)
        )
      }
    }
    const prototype = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_LIFECYCLE_PAYLOAD_INVALID')
    }
    const entries: Array<[string, ContextTransportNode]> = []
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string' || FORBIDDEN_SNAPSHOT_KEYS.has(key)) {
        throw new PluginHostChildError('PLUGIN_HOST_CHILD_LIFECYCLE_PAYLOAD_INVALID')
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, key)
      if (!descriptor?.enumerable || !('value' in descriptor)) {
        throw new PluginHostChildError('PLUGIN_HOST_CHILD_LIFECYCLE_PAYLOAD_INVALID')
      }
      budget.addMembers(1)
      budget.addString(key)
      entries.push([
        key,
        valueToContextNode(descriptor.value, limits, ancestors, budget, depth + 1, inspectResource)
      ])
    }
    return { type: 'object', value: entries }
  } finally {
    ancestors.delete(value)
  }
}

interface ContextNodeDecodeOptions {
  resolveCallback?: (index: number) => Callback
}

type Callback = (...args: unknown[]) => unknown

function contextNodeToValue(
  node: unknown,
  limits: HostWireLimits,
  budget = new ContextTransportBudget(limits),
  depth = 0,
  options: ContextNodeDecodeOptions = {}
): unknown {
  budget.enter(depth)
  const record = exactRecord(
    node,
    Object.hasOwn(node as object, 'value') ? ['type', 'value'] : ['type']
  )
  switch (record.type) {
    case 'undefined':
      budget.addBytes(24)
      return undefined
    case 'null':
      budget.addBytes(8)
      return null
    case 'boolean':
      if (typeof record.value !== 'boolean') break
      budget.addBytes(8)
      return record.value
    case 'number':
      if (typeof record.value !== 'number' || !Number.isFinite(record.value)) break
      budget.addBytes(8)
      return record.value
    case 'string':
      if (typeof record.value !== 'string') break
      budget.addString(record.value)
      return record.value
    case 'bytes':
      if (
        !Array.isArray(record.value) ||
        record.value.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
      )
        break
      budget.addBytes(record.value.length + 32)
      return Uint8Array.from(record.value as number[])
    case 'array':
      if (!Array.isArray(record.value)) break
      budget.addMembers(record.value.length)
      return record.value.map((entry) =>
        contextNodeToValue(entry, limits, budget, depth + 1, options)
      )
    case 'object': {
      if (!Array.isArray(record.value)) break
      const output: Record<string, unknown> = {}
      for (const entry of record.value) {
        if (
          !Array.isArray(entry) ||
          entry.length !== 2 ||
          typeof entry[0] !== 'string' ||
          FORBIDDEN_SNAPSHOT_KEYS.has(entry[0])
        ) {
          throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
        budget.addMembers(1)
        budget.addString(entry[0])
        output[entry[0]] = contextNodeToValue(entry[1], limits, budget, depth + 1, options)
      }
      return output
    }
    case 'callback': {
      if (!Number.isSafeInteger(record.value) || Number(record.value) < 0) break
      budget.addBytes(16)
      const callback = options.resolveCallback?.(Number(record.value))
      if (typeof callback !== 'function') break
      return callback
    }
    case 'error': {
      const errorRecord = exactRecord(record.value, ['message', 'code'])
      if (
        typeof errorRecord.message !== 'string' ||
        (errorRecord.code !== null && typeof errorRecord.code !== 'string')
      )
        break
      budget.addMembers(2)
      budget.addString(errorRecord.message)
      if (typeof errorRecord.code === 'string') budget.addString(errorRecord.code)
      const error = new Error(errorRecord.message)
      if (typeof errorRecord.code === 'string') Object.assign(error, { code: errorRecord.code })
      return error
    }
  }
  throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
}

const CONTEXT_BOOTSTRAP = String.raw`
(() => {
  'use strict'
  const bridge = globalThis.__tuffHostBridge
  const snapshot = JSON.parse(globalThis.__tuffSnapshotJson)
  delete globalThis.__tuffHostBridge
  delete globalThis.__tuffSnapshotJson

  // These realm-local intrinsics remain authoritative after plugin code mutates globals.
  const reflectApply = Reflect.apply
  const reflectOwnKeys = Reflect.ownKeys
  const objectFreeze = Object.freeze
  const objectIsFrozen = Object.isFrozen
  const objectKeys = Object.keys
  const objectGetPrototypeOf = Object.getPrototypeOf
  const objectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor
  const objectDefineProperty = Object.defineProperty
  const objectDefineProperties = Object.defineProperties
  const objectCreate = Object.create
  const objectHasOwn = Object.hasOwn
  const objectPrototype = Object.prototype
  const arrayConstructor = Array
  const arrayIsArray = Array.isArray
  const arrayFrom = Array.from
  const arrayMap = Array.prototype.map
  const arrayPush = Array.prototype.push
  const arrayJoin = Array.prototype.join
  const arrayIterator = Array.prototype[Symbol.iterator]
  const arrayBufferIsView = ArrayBuffer.isView
  const arrayBufferByteLengthGetter = objectGetOwnPropertyDescriptor(
    ArrayBuffer.prototype,
    'byteLength'
  ).get
  const uint8ArrayConstructor = Uint8Array
  const uint8ArraySet = Uint8Array.prototype.set
  const typedArrayPrototype = objectGetPrototypeOf(Uint8Array.prototype)
  const typedArrayBufferGetter = objectGetOwnPropertyDescriptor(typedArrayPrototype, 'buffer').get
  const typedArrayByteLengthGetter = objectGetOwnPropertyDescriptor(
    typedArrayPrototype,
    'byteLength'
  ).get
  const typedArrayByteOffsetGetter = objectGetOwnPropertyDescriptor(
    typedArrayPrototype,
    'byteOffset'
  ).get
  const dataViewBufferGetter = objectGetOwnPropertyDescriptor(DataView.prototype, 'buffer').get
  const dataViewByteLengthGetter = objectGetOwnPropertyDescriptor(
    DataView.prototype,
    'byteLength'
  ).get
  const dataViewByteOffsetGetter = objectGetOwnPropertyDescriptor(
    DataView.prototype,
    'byteOffset'
  ).get
  const errorConstructor = Error
  const typeErrorConstructor = TypeError
  const weakSetConstructor = WeakSet
  const setConstructor = Set
  const setHas = Set.prototype.has
  const mapConstructor = Map
  const mapGet = Map.prototype.get
  const hasSetValue = (set, value) => reflectApply(setHas, set, [value])
  const getMapValue = (map, value) => reflectApply(mapGet, map, [value])
  const numberConstructor = Number
  const numberIsFinite = Number.isFinite
  const numberIsSafeInteger = Number.isSafeInteger
  const stringConstructor = String
  const stringCharCodeAt = String.prototype.charCodeAt
  const stringIndexOf = String.prototype.indexOf
  const stringReplaceAll = String.prototype.replaceAll
  const stringSlice = String.prototype.slice
  const stringTrim = String.prototype.trim
  const stringToUpperCase = String.prototype.toUpperCase
  const regExpTest = RegExp.prototype.test
  const capabilityCodePattern = /^[A-Z][A-Z0-9_]{0,127}$/
  const encodeUriComponent = encodeURIComponent
  const decodeUriComponent = decodeURIComponent
  const symbolIterator = Symbol.iterator
  const jsonParse = JSON.parse
  const jsonStringify = JSON.stringify
  const parseJson = (value) => reflectApply(jsonParse, undefined, [value])
  const stringifyJson = (value) => reflectApply(jsonStringify, undefined, [value])
  const mapArray = (value, callback) => reflectApply(arrayMap, value, [callback])
  const promiseConstructor = Promise
  const promiseResolve = Promise.resolve
  const promiseReject = Promise.reject
  const promiseThen = Promise.prototype.then
  const resolvePromise = (value) => reflectApply(promiseResolve, promiseConstructor, [value])
  const rejectPromise = (reason) => reflectApply(promiseReject, promiseConstructor, [reason])
  const thenPromise = (promise, onFulfilled, onRejected) =>
    reflectApply(promiseThen, promise, [onFulfilled, onRejected])
  const createCapabilityError = (code) => {
    const error = new errorConstructor(code)
    objectDefineProperty(error, 'code', { value: code, enumerable: true })
    return error
  }
  const normalizeCapabilityErrorCode = (value, fallback) =>
    typeof value === 'string' && reflectApply(regExpTest, capabilityCodePattern, [value])
      ? value
      : fallback
  const invokeAsyncBridge = (starter) =>
    new promiseConstructor((resolve) => {
      let settled = false
      const settle = (outcomeJson) => {
        if (settled) return
        settled = true
        resolve(typeof outcomeJson === 'string' ? outcomeJson : '{"ok":false}')
      }
      try {
        starter(settle)
      } catch {
        settle('{"ok":false}')
      }
    })
  const utf8ByteLength = (value) => {
    let length
    try {
      length = bridge.utf8ByteLength(value)
    } catch {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    if (!numberIsSafeInteger(length) || length < 0) {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    return length
  }
  const decodeHexBytes = (hex) => {
    if (typeof hex !== 'string' || (hex.length & 1) !== 0) {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    const length = hex.length / 2
    const output = new uint8ArrayConstructor(length)
    for (let index = 0; index < length; index += 1) {
      const hi = reflectApply(stringCharCodeAt, hex, [index * 2])
      const lo = reflectApply(stringCharCodeAt, hex, [index * 2 + 1])
      const hiVal =
        hi >= 48 && hi <= 57 ? hi - 48 : hi >= 97 && hi <= 102 ? hi - 87 : hi >= 65 && hi <= 70 ? hi - 55 : -1
      const loVal =
        lo >= 48 && lo <= 57 ? lo - 48 : lo >= 97 && lo <= 102 ? lo - 87 : lo >= 65 && lo <= 70 ? lo - 55 : -1
      if (hiVal < 0 || loVal < 0) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      output[index] = (hiVal << 4) | loVal
    }
    return output
  }
  const reportUnhandledError = () => {
    try { bridge.reportUnhandledError() } catch {}
  }
  const observeAsyncResult = (result) => {
    thenPromise(resolvePromise(result), undefined, reportUnhandledError)
  }
  const createTimerTask = (callback, args) => () => {
    try {
      observeAsyncResult(reflectApply(callback, undefined, args))
    } catch {
      reportUnhandledError()
    }
  }
  const scheduleMicrotask = (callback) => {
    if (typeof callback !== 'function') throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    thenPromise(resolvePromise(), callback, reportUnhandledError)
  }

  const deepFreeze = (value) => {
    if (!value || typeof value !== 'object' || objectIsFrozen(value)) return value
    for (const key of objectKeys(value)) deepFreeze(value[key])
    return objectFreeze(value)
  }

  const createBudget = () => {
    let bytes = 0
    let members = 0
    const addBytes = (value) => {
      bytes += value
      if (bytes > snapshot.wireLimits.maxBytes) throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    return {
      enter(depth) {
        if (depth > snapshot.wireLimits.maxDepth) throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      },
      addBytes,
      addMembers(value) {
        members += value
        if (members > snapshot.wireLimits.maxMembers) throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
        addBytes(value * 8)
      },
      addString(value) {
        if (bytes + value.length + 8 > snapshot.wireLimits.maxBytes) {
          throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
        addBytes(utf8ByteLength(value) + 8)
      }
    }
  }

  const createByteView = (value) => {
    let buffer
    let byteOffset = 0
    let byteLength
    try {
      byteLength = reflectApply(arrayBufferByteLengthGetter, value, [])
      buffer = value
    } catch {
      if (!arrayBufferIsView(value)) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      try {
        buffer = reflectApply(typedArrayBufferGetter, value, [])
        byteOffset = reflectApply(typedArrayByteOffsetGetter, value, [])
        byteLength = reflectApply(typedArrayByteLengthGetter, value, [])
      } catch {
        try {
          buffer = reflectApply(dataViewBufferGetter, value, [])
          byteOffset = reflectApply(dataViewByteOffsetGetter, value, [])
          byteLength = reflectApply(dataViewByteLengthGetter, value, [])
        } catch {
          throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
      }
    }
    if (
      !numberIsSafeInteger(byteOffset) ||
      byteOffset < 0 ||
      !numberIsSafeInteger(byteLength) ||
      byteLength < 0
    ) {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    return {
      view: new uint8ArrayConstructor(buffer, byteOffset, byteLength),
      byteLength
    }
  }
  const copyByteView = (value, maximumBytes = snapshot.wireLimits.maxBytes) => {
    const info = createByteView(value)
    if (info.byteLength > maximumBytes) {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    const output = []
    for (let index = 0; index < info.byteLength; index += 1) {
      reflectApply(arrayPush, output, [info.view[index]])
    }
    return output
  }

  const decodeNode = (node, budget = createBudget(), depth = 0) => {
    budget.enter(depth)
    switch (node.type) {
      case 'undefined': budget.addBytes(24); return undefined
      case 'null': budget.addBytes(8); return null
      case 'boolean': budget.addBytes(8); return node.value
      case 'number': budget.addBytes(8); return node.value
      case 'string': budget.addString(node.value); return node.value
      case 'bytes': {
        budget.addBytes(node.value.length + 32)
        const output = new uint8ArrayConstructor(node.value.length)
        for (let index = 0; index < node.value.length; index += 1) {
          output[index] = node.value[index]
        }
        return output
      }
      case 'array':
        budget.addMembers(node.value.length)
        return mapArray(node.value, (entry) => decodeNode(entry, budget, depth + 1))
      case 'object': {
        const output = {}
        for (const [key, value] of node.value) {
          budget.addMembers(1)
          budget.addString(key)
          output[key] = decodeNode(value, budget, depth + 1)
        }
        return output
      }
      case 'resource': {
        const descriptor = node.value
        if (!descriptor || typeof descriptor !== 'object' ||
            typeof descriptor.id !== 'string' || typeof descriptor.kind !== 'string') {
          throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
        budget.addMembers(3)
        budget.addString(descriptor.id)
        budget.addString(descriptor.kind)
        let disposed = false
        const resource = objectCreate(null)
        const dispose = () => {
          if (disposed) return resolvePromise()
          disposed = true
          const invoked = thenPromise(resolvePromise(), () =>
            invokeAsyncBridge((settle) =>
              bridge.disposeResource(descriptor.id, descriptor.kind, settle)
            )
          )
          return thenPromise(
            invoked,
            (outcomeJson) => {
              let outcome
              try {
                outcome = parseJson(outcomeJson)
              } catch {
                throw createCapabilityError('PLUGIN_HOST_CHILD_RESULT_INVALID')
              }
              if (!outcome || typeof outcome !== 'object' || outcome.ok !== true) {
                throw createCapabilityError(
                  normalizeCapabilityErrorCode(
                    outcome && outcome.code,
                    'PLUGIN_HOST_CHILD_RESULT_INVALID'
                  )
                )
              }
              return undefined
            },
            () => {
              throw createCapabilityError('PLUGIN_HOST_CHILD_RESULT_INVALID')
            }
          )
        }
        objectDefineProperty(resource, 'id', { value: descriptor.id, enumerable: true })
        objectDefineProperty(resource, 'kind', { value: descriptor.kind, enumerable: true })
        objectDefineProperty(resource, 'dispose', { value: objectFreeze(dispose), enumerable: true })
        return objectFreeze(resource)
      }
      default: throw new typeErrorConstructor('PLUGIN_HOST_CHILD_LIFECYCLE_PAYLOAD_INVALID')
    }
  }

  const encodeNode = (
    value,
    budget = createBudget(),
    ancestors = new weakSetConstructor(),
    depth = 0,
    callbacks = null,
    callbackFields = null,
    callbackAllowed = false
  ) => {
    budget.enter(depth)
    if (value === undefined) { budget.addBytes(24); return { type: 'undefined' } }
    if (value === null) { budget.addBytes(8); return { type: 'null' } }
    if (typeof value === 'boolean') { budget.addBytes(8); return { type: 'boolean', value } }
    if (typeof value === 'string') { budget.addString(value); return { type: 'string', value } }
    if (typeof value === 'number' && numberIsFinite(value)) { budget.addBytes(8); return { type: 'number', value } }
    if (typeof value === 'function') {
      if (
        !callbacks ||
        !callbackAllowed ||
        callbacks.length >= snapshot.callbackLimits.maxCallbacks
      ) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      budget.addMembers(1)
      const index = callbacks.length
      callbacks.push(value)
      return { type: 'callback', value: index }
    }
    if (typeof value !== 'object') throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    if (ancestors.has(value)) throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    ancestors.add(value)
    try {
      if (value instanceof errorConstructor) {
        const code = typeof value.code === 'string' ? value.code : null
        const message = reflectApply(stringSlice, stringConstructor(value.message), [0, 4096])
        budget.addMembers(2)
        budget.addString(message)
        if (code !== null) budget.addString(code)
        return { type: 'error', value: { message, code } }
      }
      if (arrayBufferIsView(value)) {
        const bytes = copyByteView(value)
        budget.addBytes(bytes.length + 32)
        return { type: 'bytes', value: bytes }
      }
      try {
        const bytes = copyByteView(value)
        budget.addBytes(bytes.length + 32)
        return { type: 'bytes', value: bytes }
      } catch {
        // Continue into the plain DTO validator for non-ArrayBuffer objects.
      }
      if (arrayIsArray(value)) {
        budget.addMembers(value.length)
        return {
          type: 'array',
          value: mapArray(value, (entry) =>
            encodeNode(entry, budget, ancestors, depth + 1, callbacks, callbackFields, false)
          )
        }
      }
      const prototype = objectGetPrototypeOf(value)
      if (prototype !== objectPrototype && prototype !== null) throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      const entries = []
      for (const key of reflectOwnKeys(value)) {
        if (typeof key !== 'string' || key === '__proto__' || key === 'prototype' || key === 'constructor' || key === '__tuffHostWire') {
          throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
        const descriptor = objectGetOwnPropertyDescriptor(value, key)
        if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
        budget.addMembers(1)
        budget.addString(key)
        entries.push([
          key,
          encodeNode(
            descriptor.value,
            budget,
            ancestors,
            depth + 1,
            callbacks,
            callbackFields,
            depth === 0 && callbackFields !== null && hasSetValue(callbackFields, key)
          )
        ])
      }
      return { type: 'object', value: entries }
    } finally {
      ancestors.delete(value)
    }
  }

  class TuffAbortSignal {
    #listeners = new Set()
    aborted = false
    reason = undefined
    addEventListener(type, listener, options = {}) {
      if (type !== 'abort' || typeof listener !== 'function') return
      if (this.aborted) {
        queueMicrotask(() => listener.call(this, { type: 'abort', target: this }))
        return
      }
      this.#listeners.add({ listener, once: options && options.once === true })
    }
    removeEventListener(type, listener) {
      if (type !== 'abort') return
      for (const entry of this.#listeners) if (entry.listener === listener) this.#listeners.delete(entry)
    }
    throwIfAborted() {
      if (this.aborted) throw this.reason || new Error('PLUGIN_HOST_CHILD_CANCELLED')
    }
    _abort(reason) {
      if (this.aborted) return
      this.aborted = true
      this.reason = reason
      for (const entry of [...this.#listeners]) {
        try { entry.listener.call(this, { type: 'abort', target: this }) } catch {}
        if (entry.once) this.#listeners.delete(entry)
      }
    }
  }
  class TuffAbortController {
    signal = new TuffAbortSignal()
    abort(reason) { this.signal._abort(reason) }
  }

  const searchParamsInternalToken = objectFreeze(objectCreate(null))
  const maxSearchParamPairs = Math.floor(snapshot.wireLimits.maxMembers / 3)
  const assertSearchParamPairs = (pairs) => {
    if (!arrayIsArray(pairs) || pairs.length > maxSearchParamPairs) {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    let bytes = 0
    for (let index = 0; index < pairs.length; index += 1) {
      const pair = pairs[index]
      if (
        !arrayIsArray(pair) ||
        pair.length !== 2 ||
        typeof pair[0] !== 'string' ||
        typeof pair[1] !== 'string'
      ) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      bytes += utf8ByteLength(pair[0]) + utf8ByteLength(pair[1]) + 40
      if (bytes > snapshot.wireLimits.maxBytes) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
    }
    return pairs
  }
  const decodeSearchParamPart = (value) => {
    try {
      let cursor = 0
      let withSpaces = ''
      while (cursor <= value.length) {
        const plus = reflectApply(stringIndexOf, value, ['+', cursor])
        if (plus < 0) {
          withSpaces += reflectApply(stringSlice, value, [cursor])
          break
        }
        withSpaces += reflectApply(stringSlice, value, [cursor, plus]) + ' '
        cursor = plus + 1
      }
      return reflectApply(decodeUriComponent, undefined, [withSpaces])
    } catch {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
  }
  const parseSearchParamString = (input) => {
    let normalized = stringConstructor(input)
    if (utf8ByteLength(normalized) > snapshot.wireLimits.maxBytes) {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    if (normalized[0] === '?') normalized = reflectApply(stringSlice, normalized, [1])
    if (!normalized) return []
    const pairs = []
    let cursor = 0
    while (cursor <= normalized.length) {
      const delimiter = reflectApply(stringIndexOf, normalized, ['&', cursor])
      const end = delimiter < 0 ? normalized.length : delimiter
      const segment = reflectApply(stringSlice, normalized, [cursor, end])
      if (segment.length > 0) {
        if (pairs.length >= maxSearchParamPairs) {
          throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
        const separator = reflectApply(stringIndexOf, segment, ['='])
        const rawKey = separator < 0 ? segment : reflectApply(stringSlice, segment, [0, separator])
        const rawValue = separator < 0 ? '' : reflectApply(stringSlice, segment, [separator + 1])
        reflectApply(arrayPush, pairs, [[
          decodeSearchParamPart(rawKey),
          decodeSearchParamPart(rawValue)
        ]])
      }
      if (delimiter < 0) break
      cursor = end + 1
    }
    return assertSearchParamPairs(pairs)
  }
  const encodeSearchParamPart = (value) => {
    let encoded = reflectApply(encodeUriComponent, undefined, [value])
    encoded = reflectApply(stringReplaceAll, encoded, ['%20', '+'])
    encoded = reflectApply(stringReplaceAll, encoded, ['!', '%21'])
    encoded = reflectApply(stringReplaceAll, encoded, ["'", '%27'])
    encoded = reflectApply(stringReplaceAll, encoded, ['(', '%28'])
    encoded = reflectApply(stringReplaceAll, encoded, [')', '%29'])
    return reflectApply(stringReplaceAll, encoded, ['~', '%7E'])
  }

  class TuffURLSearchParams {
    #pairs
    constructor(input = '', token) {
      if (token === searchParamsInternalToken) {
        const pairs = []
        if (!arrayIsArray(input) || input.length > maxSearchParamPairs) {
          throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
        for (let index = 0; index < input.length; index += 1) {
          const pair = input[index]
          if (!arrayIsArray(pair) || pair.length !== 2) {
            throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
          }
          reflectApply(arrayPush, pairs, [[stringConstructor(pair[0]), stringConstructor(pair[1])]])
        }
        this.#pairs = assertSearchParamPairs(pairs)
        return
      }
      if (input === undefined || typeof input === 'string') {
        this.#pairs = parseSearchParamString(input === undefined ? '' : input)
        return
      }
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    append(name, value) {
      const pairs = []
      for (let index = 0; index < this.#pairs.length; index += 1) {
        const pair = this.#pairs[index]
        reflectApply(arrayPush, pairs, [[pair[0], pair[1]]])
      }
      reflectApply(arrayPush, pairs, [[stringConstructor(name), stringConstructor(value)]])
      this.#pairs = assertSearchParamPairs(pairs)
    }
    get(name) {
      const expected = stringConstructor(name)
      for (let index = 0; index < this.#pairs.length; index += 1) {
        const pair = this.#pairs[index]
        if (pair[0] === expected) return pair[1]
      }
      return null
    }
    getAll(name) {
      const expected = stringConstructor(name)
      const values = []
      for (let index = 0; index < this.#pairs.length; index += 1) {
        const pair = this.#pairs[index]
        if (pair[0] === expected) reflectApply(arrayPush, values, [pair[1]])
      }
      return values
    }
    has(name) {
      const expected = stringConstructor(name)
      for (let index = 0; index < this.#pairs.length; index += 1) {
        if (this.#pairs[index][0] === expected) return true
      }
      return false
    }
    toString() {
      const encoded = []
      let maximumEncodedBytes = 0
      for (let index = 0; index < this.#pairs.length; index += 1) {
        const pair = this.#pairs[index]
        maximumEncodedBytes +=
          (utf8ByteLength(pair[0]) + utf8ByteLength(pair[1])) * 3 +
          1 +
          (index === 0 ? 0 : 1)
        if (maximumEncodedBytes > snapshot.wireLimits.maxBytes) {
          throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
        reflectApply(arrayPush, encoded, [
          encodeSearchParamPart(pair[0]) + '=' + encodeSearchParamPart(pair[1])
        ])
      }
      return reflectApply(arrayJoin, encoded, ['&'])
    }
    entries() {
      const entries = []
      for (let index = 0; index < this.#pairs.length; index += 1) {
        const pair = this.#pairs[index]
        reflectApply(arrayPush, entries, [[pair[0], pair[1]]])
      }
      return reflectApply(arrayIterator, entries, [])
    }
    [symbolIterator]() { return this.entries() }
  }
  class TuffURL {
    #data
    constructor(input, base) {
      const normalizedInput = stringConstructor(input)
      const normalizedBase = base === undefined ? undefined : stringConstructor(base)
      if (
        utf8ByteLength(normalizedInput) > snapshot.wireLimits.maxBytes ||
        (normalizedBase !== undefined &&
          utf8ByteLength(normalizedBase) > snapshot.wireLimits.maxBytes)
      ) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      let parsed
      try {
        parsed = parseJson(bridge.parseUrl(normalizedInput, normalizedBase))
      } catch {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      if (!parsed || parsed.ok !== true || !parsed.value || typeof parsed.value !== 'object') {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      this.#data = parsed.value
      this.searchParams = new TuffURLSearchParams(this.#data.searchParams, searchParamsInternalToken)
    }
    get href() { return this.#data.href }
    get origin() { return this.#data.origin }
    get protocol() { return this.#data.protocol }
    get username() { return this.#data.username }
    get password() { return this.#data.password }
    get host() { return this.#data.host }
    get hostname() { return this.#data.hostname }
    get port() { return this.#data.port }
    get pathname() { return this.#data.pathname }
    get search() { return this.#data.search }
    get hash() { return this.#data.hash }
    toString() { return this.href }
    toJSON() { return this.href }
  }
  class TuffTextEncoder {
    encode(value = '') {
      const normalized = stringConstructor(value)
      if (utf8ByteLength(normalized) > snapshot.wireLimits.maxBytes) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      let outcome
      try {
        outcome = parseJson(bridge.encodeUtf8(normalized))
      } catch {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      if (!outcome || outcome.ok !== true || typeof outcome.value !== 'string') {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      return decodeHexBytes(outcome.value)
    }
  }
  class TuffTextDecoder {
    decode(value = new uint8ArrayConstructor()) {
      const bytes = copyByteView(value)
      let outcome
      try {
        outcome = parseJson(bridge.decodeUtf8(bytes))
      } catch {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      if (!outcome || outcome.ok !== true || typeof outcome.value !== 'string') {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      return outcome.value
    }
  }
  objectFreeze(TuffURLSearchParams.prototype)
  objectFreeze(TuffURLSearchParams)
  objectFreeze(TuffURL.prototype)
  objectFreeze(TuffURL)
  objectFreeze(TuffTextEncoder.prototype)
  objectFreeze(TuffTextEncoder)
  objectFreeze(TuffTextDecoder.prototype)
  objectFreeze(TuffTextDecoder)

  const subtleCrypto = objectCreate(null)
  const digest = (algorithm, value) => {
    let normalized
    try {
      normalized = reflectApply(stringToUpperCase, stringConstructor(algorithm), [])
    } catch {
      return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_RESULT_INVALID'))
    }
    let bytes
    try {
      bytes = copyByteView(value)
    } catch {
      return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_RESULT_INVALID'))
    }
    return thenPromise(resolvePromise(), () => {
      let outcomeJson
      try {
        outcomeJson = bridge.digest(normalized, bytes)
      } catch {
        throw createCapabilityError('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      let outcome
      try {
        outcome = parseJson(outcomeJson)
      } catch {
        throw createCapabilityError('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      if (!outcome || outcome.ok !== true || typeof outcome.value !== 'string') {
        throw createCapabilityError(
          normalizeCapabilityErrorCode(
            outcome && outcome.code,
            'PLUGIN_HOST_CHILD_RESULT_INVALID'
          )
        )
      }
      const output = decodeHexBytes(outcome.value)
      return reflectApply(typedArrayBufferGetter, output, [])
    })
  }
  objectFreeze(digest)
  objectDefineProperty(subtleCrypto, 'digest', { value: digest, enumerable: true })
  objectFreeze(subtleCrypto)
  const crypto = objectCreate(null)
  const getRandomValues = (value) => {
    const info = createByteView(value)
    if (!arrayBufferIsView(value) || info.byteLength > 65536) {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    let outcome
    try {
      outcome = parseJson(bridge.randomBytes(info.byteLength))
    } catch {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    if (!outcome || outcome.ok !== true || typeof outcome.value !== 'string') {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    reflectApply(uint8ArraySet, info.view, [decodeHexBytes(outcome.value)])
    return value
  }
  objectFreeze(getRandomValues)
  const randomUuid = () => {
    let outcome
    try {
      outcome = parseJson(bridge.randomUUID())
    } catch {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    if (!outcome || outcome.ok !== true || typeof outcome.value !== 'string') {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    return outcome.value
  }
  objectFreeze(randomUuid)
  objectDefineProperty(crypto, 'randomUUID', { value: randomUuid, enumerable: true })
  objectDefineProperty(crypto, 'getRandomValues', { value: getRandomValues, enumerable: true })
  objectDefineProperty(crypto, 'digest', { value: digest, enumerable: true })
  objectDefineProperty(crypto, 'subtle', { value: subtleCrypto, enumerable: true })
  objectFreeze(crypto)

  const fixedCapabilities = new setConstructor(snapshot.fixedCapabilities)
  const declaredCapabilities = new mapConstructor(
    mapArray(snapshot.capabilityManifest, (entry) => [
      entry.id,
      objectFreeze({ callbackFields: new setConstructor(entry.callbackFields) })
    ])
  )
  const invokeCapability = (capability, payload) => {
    if (typeof capability !== 'string' || !hasSetValue(fixedCapabilities, capability)) {
      return rejectPromise(createCapabilityError('PLUGIN_HOST_UNKNOWN_CAPABILITY'))
    }
    const declaration = getMapValue(declaredCapabilities, capability)
    if (!declaration) {
      return rejectPromise(createCapabilityError('PLUGIN_HOST_CAPABILITY_NOT_DECLARED'))
    }
    let payloadJson
    const callbacks = []
    try {
      payloadJson = stringifyJson(
        encodeNode(
          payload,
          undefined,
          undefined,
          0,
          callbacks,
          declaration.callbackFields,
          false
        )
      )
    } catch {
      return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_PAYLOAD_INVALID'))
    }
    const invoked = thenPromise(resolvePromise(), () =>
      invokeAsyncBridge((settle) =>
        bridge.invokeCapability(capability, payloadJson, callbacks, settle)
      )
    )
    return thenPromise(
      invoked,
      (outcomeJson) => {
        let outcome
        try { outcome = parseJson(outcomeJson) } catch {
          throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
        }
        if (!outcome || typeof outcome !== 'object' || typeof outcome.ok !== 'boolean') {
          throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
        }
        if (!outcome.ok) {
          throw createCapabilityError(
            normalizeCapabilityErrorCode(
              outcome.code,
              'PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID'
            )
          )
        }
        try { return decodeNode(outcome.value) } catch {
          throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
        }
      },
      () => {
        throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
      }
    )
  }
  objectFreeze(invokeCapability)
  const hostCapabilities = objectCreate(null)
  objectDefineProperty(hostCapabilities, 'invoke', {
    value: invokeCapability,
    enumerable: true
  })
  objectFreeze(hostCapabilities)
  // The behaviour/time weight model, evaluated from the host's own factory source so this realm
  // runs the exact formulas the host ranks with rather than a second copy that can drift. The
  // factory is self-contained, so evaluating it here pulls in no host lexical.
  const recommendationWeights = (${createRecommendationWeightModel.toString()})()

  const hasDeclaredCapability = (id) => Boolean(getMapValue(declaredCapabilities, id))
  const hasFeatureFacade =
    hasDeclaredCapability('feature.items.push') ||
    hasDeclaredCapability('feature.items.update') ||
    hasDeclaredCapability('feature.items.remove') ||
    hasDeclaredCapability('feature.items.clear') ||
    hasDeclaredCapability('feature.items.list') ||
    hasDeclaredCapability('feature.ui.set-layout') ||
    hasDeclaredCapability('feature.ui.show-form') ||
    hasDeclaredCapability('feature.ui.set-empty-state') ||
    hasDeclaredCapability('feature.ui.set-menubar')
  const hasPreferencesFacade =
    hasDeclaredCapability('plugin.preferences.get') ||
    hasDeclaredCapability('plugin.preferences.get-all') ||
    hasDeclaredCapability('plugin.preferences.has-secret') ||
    hasDeclaredCapability('plugin.preferences.open') ||
    hasDeclaredCapability('plugin.preferences.require')
  const hasNotificationFacade = hasDeclaredCapability('plugin.notification.notify')
  const hasWidgetItemFacade = hasDeclaredCapability('feature.items.widget.push')
  const hasStorageFacade =
    hasDeclaredCapability('storage.file.read') ||
    hasDeclaredCapability('storage.file.write') ||
    hasDeclaredCapability('storage.file.remove') ||
    hasDeclaredCapability('storage.file.list')
  const hasFeaturesFacade =
    hasDeclaredCapability('feature.registry.add') ||
    hasDeclaredCapability('feature.registry.remove') ||
    hasDeclaredCapability('feature.registry.list')
  const hasSecretFacade =
    hasDeclaredCapability('secret.get') ||
    hasDeclaredCapability('secret.set') ||
    hasDeclaredCapability('secret.delete')
  const hasClipboardFacade =
    hasDeclaredCapability('clipboard.read') ||
    hasDeclaredCapability('clipboard.write') ||
    hasDeclaredCapability('clipboard.copy-and-paste')
  const hasHttpFacade = hasDeclaredCapability('http.request')
  const hasFilesystemFacade = hasDeclaredCapability('filesystem.write')
  const hasPermissionFacade = hasDeclaredCapability('permission.check')
  const hasChannelFacade = hasDeclaredCapability('channel.invoke')
  const hasQuickOpsFacade = hasDeclaredCapability('quick-ops.invoke')
  const hasFlowFacade = hasDeclaredCapability('flow.invoke')
  const hasVoiceInvokeFacade = hasDeclaredCapability('voice.invoke')
  const hasVoiceStreamFacade = hasDeclaredCapability('voice.stream')
  const hasVoiceFacade = hasVoiceInvokeFacade || hasVoiceStreamFacade
  const hasTranslationFacade = hasDeclaredCapability('intelligence.invoke')
  const hasBasicIntelligenceFacade = hasDeclaredCapability('intelligence.invoke')
  const hasIntelligenceContextInvokeFacade = hasDeclaredCapability('intelligence.context.invoke')
  const hasIntelligenceContextStreamFacade = hasDeclaredCapability('intelligence.stream')
  const hasIntelligenceFacade =
    hasBasicIntelligenceFacade ||
    hasIntelligenceContextInvokeFacade ||
    hasIntelligenceContextStreamFacade
  const hasSnipasteFacade = hasDeclaredCapability('process.spawn')
  const hasWorkspaceScriptsFacade = hasDeclaredCapability('process.workspace-scripts')
  const hasSystemFacade = hasDeclaredCapability('system.invoke')
  const hasBrowserDataFacade = hasDeclaredCapability('browser-data.scan')
  const hasBrowserOpenFacade = hasDeclaredCapability('system.browser-open')
  const hasWindowPresetFacade = hasDeclaredCapability('system.window-presets')
  const hasWindowManagerFacade = hasDeclaredCapability('system.window-manager')
  const hasHostsFacade = hasDeclaredCapability('system.hosts')
  const hasVscodeProjectsFacade = hasDeclaredCapability('filesystem.vscode-projects')
  const hasOrcaFacade = hasDeclaredCapability('orchestration.orca')
  const hasAiSessionsFacade = hasDeclaredCapability('intelligence.sessions')
  const hasImageToolsFacade = hasDeclaredCapability('media.image-tools')
  const hidesRawHostCapabilities =
    hasHostsFacade ||
    hasVscodeProjectsFacade ||
    hasOrcaFacade ||
    hasAiSessionsFacade ||
    hasImageToolsFacade ||
    snapshot.manifest.name === ${JSON.stringify(privilegedPluginFor('hosts'))} ||
    snapshot.manifest.name === ${JSON.stringify(privilegedPluginFor('vscodeProjects'))} ||
    snapshot.manifest.name === ${JSON.stringify(privilegedPluginFor('orca'))} ||
    snapshot.manifest.name === ${JSON.stringify(privilegedPluginFor('aiSessions'))} ||
    snapshot.manifest.name === ${JSON.stringify(privilegedPluginFor('imageTools'))}
  const isVscodeProjectToken = (value) => {
    if (typeof value !== 'string' || value.length !== 36 || value.slice(0, 4) !== 'vsp_') return false
    for (let index = 4; index < value.length; index += 1) {
      const character = value[index]
      const valid =
        (character >= 'A' && character <= 'Z') ||
        (character >= 'a' && character <= 'z') ||
        (character >= '0' && character <= '9') ||
        character === '_' ||
        character === '-'
      if (!valid) return false
    }
    return true
  }
  const isImageToolsToken = (value) => {
    if (typeof value !== 'string' || value.length !== 36 || value.slice(0, 4) !== 'img_') return false
    for (let index = 4; index < value.length; index += 1) {
      const character = value[index]
      const valid =
        (character >= 'A' && character <= 'Z') ||
        (character >= 'a' && character <= 'z') ||
        (character >= '0' && character <= '9') ||
        character === '_' ||
        character === '-'
      if (!valid) return false
    }
    return true
  }
  const fixedChannelOperations = new setConstructor(${JSON.stringify(PLUGIN_CHANNEL_OPERATION_IDS)})
  const fixedQuickOpsOperations = new setConstructor(${JSON.stringify(PLUGIN_QUICK_OPS_OPERATION_IDS)})
  const fixedFlowOperations = new setConstructor(${JSON.stringify(PLUGIN_FLOW_OPERATION_IDS)})
  const fixedImageToolsFormats = new setConstructor(['png', 'webp', 'jpeg', 'ico'])
  const fixedIntelligenceCapabilities = new setConstructor(['text.chat', 'vision.ocr'])
  const fixedIntelligenceStreamErrorCodes = new setConstructor(
    ${JSON.stringify(['INTELLIGENCE_STREAM_FAILED', ...INTELLIGENCE_ERROR_CODES])}
  )
  const fixedSnipasteActions = new setConstructor(${JSON.stringify(PLUGIN_SNIPASTE_ACTION_IDS)})
  const fixedSystemActions = new setConstructor(${JSON.stringify(PLUGIN_SYSTEM_ACTION_IDS)})
  const fixedWindowPresetActions = new setConstructor(${JSON.stringify(PLUGIN_WINDOW_PRESET_ACTION_IDS)})
  const fixedWindowManagerActions = new setConstructor(${JSON.stringify(PLUGIN_WINDOW_MANAGER_ACTION_IDS)})
  const fixedWindowGeometryCommands = new setConstructor(${JSON.stringify(WINDOW_GEOMETRY_COMMAND_IDS)})
  const isBrowserOpenToken = (value) => {
    if (
      typeof value !== 'string' ||
      value.length !== 35 ||
      value[0] !== 'b' ||
      value[1] !== 'o' ||
      value[2] !== '_'
    ) {
      return false
    }
    for (let index = 3; index < value.length; index += 1) {
      const character = value[index]
      const valid =
        (character >= 'A' && character <= 'Z') ||
        (character >= 'a' && character <= 'z') ||
        (character >= '0' && character <= '9') ||
        character === '_' ||
        character === '-'
      if (!valid) return false
    }
    return true
  }
  const isWindowManagerToken = (value) => {
    if (
      typeof value !== 'string' ||
      value.length !== 35 ||
      value[0] !== 'w' ||
      value[1] !== 'm' ||
      value[2] !== '_'
    ) {
      return false
    }
    for (let index = 3; index < value.length; index += 1) {
      const character = value[index]
      const valid =
        (character >= 'A' && character <= 'Z') ||
        (character >= 'a' && character <= 'z') ||
        (character >= '0' && character <= '9') ||
        character === '_' ||
        character === '-'
      if (!valid) return false
    }
    return true
  }
  const isMenuBarToken = (value) => {
    if (
      typeof value !== 'string' ||
      value.length !== 35 ||
      value[0] !== 'm' ||
      value[1] !== 'b' ||
      value[2] !== '_'
    ) {
      return false
    }
    for (let index = 3; index < value.length; index += 1) {
      const character = value[index]
      const valid =
        (character >= 'A' && character <= 'Z') ||
        (character >= 'a' && character <= 'z') ||
        (character >= '0' && character <= '9') ||
        character === '_' ||
        character === '-'
      if (!valid) return false
    }
    return true
  }
  const isWindowLayoutId = (value) => {
    if (typeof value !== 'string' || value.length < 11 || value.length > 47) return false
    if (
      value[0] !== 'l' ||
      value[1] !== 'a' ||
      value[2] !== 'y' ||
      value[3] !== 'o' ||
      value[4] !== 'u' ||
      value[5] !== 't' ||
      value[6] !== '_'
    ) {
      return false
    }
    for (let index = 7; index < value.length; index += 1) {
      const character = value[index]
      const valid =
        (character >= 'A' && character <= 'Z') ||
        (character >= 'a' && character <= 'z') ||
        (character >= '0' && character <= '9') ||
        character === '_' ||
        character === '-'
      if (!valid) return false
    }
    return true
  }
  const isWindowLayoutName = (value) => {
    if (typeof value !== 'string' || value.length < 1 || value.length > 80) return false
    let hasVisible = false
    for (let index = 0; index < value.length; index += 1) {
      const code = value.charCodeAt(index)
      if (code === 0 || code === 10 || code === 13) return false
      if (code > 32) hasVisible = true
    }
    return hasVisible
  }
  const isWorkspaceToken = (value) => {
    if (
      typeof value !== 'string' ||
      value.length !== 35 ||
      value[0] !== 'w' ||
      value[1] !== 's' ||
      value[2] !== '_'
    ) {
      return false
    }
    for (let index = 3; index < value.length; index += 1) {
      const character = value[index]
      const valid =
        (character >= 'A' && character <= 'Z') ||
        (character >= 'a' && character <= 'z') ||
        (character >= '0' && character <= '9') ||
        character === '_' ||
        character === '-'
      if (!valid) return false
    }
    return true
  }
  const isWorkspaceScriptToken = (value) => {
    if (
      typeof value !== 'string' ||
      value.length !== 36 ||
      value[0] !== 'w' ||
      value[1] !== 's' ||
      value[2] !== 's' ||
      value[3] !== '_'
    ) {
      return false
    }
    for (let index = 4; index < value.length; index += 1) {
      const character = value[index]
      const valid =
        (character >= 'A' && character <= 'Z') ||
        (character >= 'a' && character <= 'z') ||
        (character >= '0' && character <= '9') ||
        character === '_' ||
        character === '-'
      if (!valid) return false
    }
    return true
  }
  const defineFacadeMethod = (target, name, callback) => {
    objectDefineProperty(target, name, {
      value: objectFreeze(callback),
      enumerable: true
    })
  }
  const cloneLocalDto = (value) => decodeNode(encodeNode(value))
  const mapCapabilityResult = (promise, select) => thenPromise(promise, select)

  const featureFacade = objectCreate(null)
  if (hasDeclaredCapability('feature.items.push')) {
    defineFacadeMethod(featureFacade, 'pushItems', (items) =>
      mapCapabilityResult(
        invokeCapability('feature.items.push', { scope: 'active-feature', items }),
        () => undefined
      )
    )
  }
  if (hasDeclaredCapability('feature.items.update')) {
    defineFacadeMethod(featureFacade, 'updateItem', (id, patch) =>
      mapCapabilityResult(
        invokeCapability('feature.items.update', {
          scope: 'active-feature',
          id: stringConstructor(id),
          patch
        }),
        (result) => result.updated === true
      )
    )
  }
  if (hasDeclaredCapability('feature.items.remove')) {
    defineFacadeMethod(featureFacade, 'removeItem', (id) =>
      mapCapabilityResult(
        invokeCapability('feature.items.remove', { id: stringConstructor(id) }),
        (result) => result.removed === true
      )
    )
  }
  if (hasDeclaredCapability('feature.items.clear')) {
    defineFacadeMethod(featureFacade, 'clearItems', () =>
      mapCapabilityResult(invokeCapability('feature.items.clear', null), () => undefined)
    )
  }
  if (hasDeclaredCapability('feature.items.list')) {
    defineFacadeMethod(featureFacade, 'getItems', () =>
      mapCapabilityResult(
        invokeCapability('feature.items.list', null),
        (result) => cloneLocalDto(result.items)
      )
    )
  }
  if (hasDeclaredCapability('feature.ui.set-layout')) {
    defineFacadeMethod(featureFacade, 'setLayout', (layout, featureId) => {
      const payload = objectCreate(null)
      payload.layout = layout === undefined ? null : layout
      if (featureId !== undefined && featureId !== null) {
        payload.featureId = stringConstructor(featureId)
      }
      return mapCapabilityResult(
        invokeCapability('feature.ui.set-layout', payload),
        () => undefined
      )
    })
  }
  if (hasDeclaredCapability('feature.ui.show-form')) {
    defineFacadeMethod(featureFacade, 'showForm', (form, featureId) => {
      const payload = objectCreate(null)
      payload.form = form === undefined ? null : form
      if (featureId !== undefined && featureId !== null) {
        payload.featureId = stringConstructor(featureId)
      }
      return mapCapabilityResult(
        invokeCapability('feature.ui.show-form', payload),
        () => undefined
      )
    })
  }
  if (hasDeclaredCapability('feature.ui.set-empty-state')) {
    defineFacadeMethod(featureFacade, 'setEmptyState', (emptyState, featureId) => {
      const payload = objectCreate(null)
      payload.emptyState = emptyState === undefined ? null : emptyState
      if (featureId !== undefined && featureId !== null) {
        payload.featureId = stringConstructor(featureId)
      }
      return mapCapabilityResult(
        invokeCapability('feature.ui.set-empty-state', payload),
        () => undefined
      )
    })
  }
  if (hasDeclaredCapability('feature.ui.set-menubar')) {
    defineFacadeMethod(featureFacade, 'setMenuBar', (spec) =>
      mapCapabilityResult(
        invokeCapability('feature.ui.set-menubar', { spec: spec === undefined ? null : spec }),
        () => undefined
      )
    )
  }
  objectFreeze(featureFacade)

  const preferencesFacade = objectCreate(null)
  if (hasDeclaredCapability('plugin.preferences.get')) {
    defineFacadeMethod(preferencesFacade, 'get', (key) =>
      mapCapabilityResult(
        invokeCapability('plugin.preferences.get', { key: stringConstructor(key) }),
        (result) => (result.found === true ? result.value : null)
      )
    )
  }
  if (hasDeclaredCapability('plugin.preferences.get-all')) {
    defineFacadeMethod(preferencesFacade, 'getAll', (featureId) =>
      mapCapabilityResult(
        invokeCapability(
          'plugin.preferences.get-all',
          featureId === undefined || featureId === null
            ? null
            : { featureId: stringConstructor(featureId) }
        ),
        (result) => cloneLocalDto(result.values)
      )
    )
  }
  if (hasDeclaredCapability('plugin.preferences.has-secret')) {
    defineFacadeMethod(preferencesFacade, 'hasSecret', (key) =>
      mapCapabilityResult(
        invokeCapability('plugin.preferences.has-secret', { key: stringConstructor(key) }),
        (result) => result.present === true
      )
    )
  }
  if (hasDeclaredCapability('plugin.preferences.open')) {
    defineFacadeMethod(preferencesFacade, 'open', (featureId) =>
      mapCapabilityResult(
        invokeCapability(
          'plugin.preferences.open',
          featureId === undefined || featureId === null
            ? null
            : { featureId: stringConstructor(featureId) }
        ),
        (result) => result.opened === true
      )
    )
  }
  if (hasDeclaredCapability('plugin.preferences.require')) {
    defineFacadeMethod(preferencesFacade, 'require', (key, featureId) => {
      const hasKey = key !== undefined && key !== null
      const hasFeature = featureId !== undefined && featureId !== null
      const payload = hasKey || hasFeature ? objectCreate(null) : null
      if (payload) {
        if (hasKey) payload.key = stringConstructor(key)
        if (hasFeature) payload.featureId = stringConstructor(featureId)
      }
      return mapCapabilityResult(
        invokeCapability('plugin.preferences.require', payload),
        (result) => {
          if (hasKey) return result.found === true ? result.value : null
          return result.ready === true
        }
      )
    })
  }
  objectFreeze(preferencesFacade)

  const notificationFacade = objectCreate(null)
  if (hasNotificationFacade) {
    defineFacadeMethod(notificationFacade, 'notify', (input, body) => {
      const payload = objectCreate(null)
      if (typeof input === 'string') {
        payload.title = input
        if (body !== undefined && body !== null) payload.body = stringConstructor(body)
      } else {
        const normalized = cloneLocalDto(input)
        if (!normalized || typeof normalized !== 'object' || arrayIsArray(normalized)) {
          return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_PAYLOAD_INVALID'))
        }
        payload.title = stringConstructor(normalized.title)
        if (normalized.body !== undefined) payload.body = stringConstructor(normalized.body)
        if (normalized.subtitle !== undefined) {
          payload.subtitle = stringConstructor(normalized.subtitle)
        }
        if (normalized.silent !== undefined) payload.silent = normalized.silent
      }
      return mapCapabilityResult(
        invokeCapability('plugin.notification.notify', payload),
        (result) => result.shown === true
      )
    })
  }
  objectFreeze(notificationFacade)

  const storageFacade = objectCreate(null)
  if (hasDeclaredCapability('storage.file.read')) {
    defineFacadeMethod(storageFacade, 'getFile', (name) =>
      mapCapabilityResult(
        invokeCapability('storage.file.read', { name: stringConstructor(name) }),
        (result) => result.found === true ? cloneLocalDto(result.value) : null
      )
    )
  }
  if (hasDeclaredCapability('storage.file.write')) {
    defineFacadeMethod(storageFacade, 'setFile', (name, value) =>
      mapCapabilityResult(
        invokeCapability('storage.file.write', { name: stringConstructor(name), value }),
        () => undefined
      )
    )
  }
  if (hasDeclaredCapability('storage.file.remove')) {
    defineFacadeMethod(storageFacade, 'deleteFile', (name) =>
      mapCapabilityResult(
        invokeCapability('storage.file.remove', { name: stringConstructor(name) }),
        (result) => result.removed === true
      )
    )
  }
  if (hasDeclaredCapability('storage.file.list')) {
    defineFacadeMethod(storageFacade, 'listFiles', () =>
      mapCapabilityResult(
        invokeCapability('storage.file.list', null),
        (result) => cloneLocalDto(result.names)
      )
    )
  }
  objectFreeze(storageFacade)

  const filesystemFacade = objectCreate(null)
  if (hasFilesystemFacade) {
    defineFacadeMethod(filesystemFacade, 'renameBatch', (entries) =>
      mapCapabilityResult(
        invokeCapability('filesystem.write', { operation: 'rename-batch', entries }),
        (result) => cloneLocalDto(result.entries)
      )
    )
  }
  objectFreeze(filesystemFacade)

  const voiceFacade = objectCreate(null)
  if (hasVoiceInvokeFacade) {
    defineFacadeMethod(voiceFacade, 'dictate', (payload = {}) =>
      mapCapabilityResult(
        invokeCapability('voice.invoke', { operation: 'dictate', payload }),
        (result) => {
          if (!result || result.operation !== 'dictate') {
            throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
          }
          return cloneLocalDto(result.data)
        }
      )
    )
    defineFacadeMethod(voiceFacade, 'speak', (payload) =>
      mapCapabilityResult(
        invokeCapability('voice.invoke', { operation: 'speak', payload }),
        (result) => {
          if (!result || result.operation !== 'speak') {
            throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
          }
          return cloneLocalDto(result.data)
        }
      )
    )
  }
  if (hasVoiceStreamFacade) {
    defineFacadeMethod(voiceFacade, 'asrStream', (payload = {}, options = {}) => {
      const onData = typeof options?.onData === 'function' ? options.onData : undefined
      const onError = typeof options?.onError === 'function' ? options.onError : undefined
      const onEnd = typeof options?.onEnd === 'function' ? options.onEnd : undefined
      let resource = null
      let terminal = false
      let cancelled = false
      let disposePromise = null
      const disposeCurrent = () => {
        if (disposePromise) return disposePromise
        if (!resource) return resolvePromise()
        disposePromise = thenPromise(resolvePromise(), () => resource.dispose())
        return disposePromise
      }
      const reportCallbackFailure = async () => {
        terminal = true
        if (onError) {
          try { await onError(createCapabilityError('VOICE_STREAM_CALLBACK_FAILED')) } catch {}
        }
        await disposeCurrent()
      }
      const onEvent = async (rawEvent) => {
        if (terminal || cancelled) return
        let event
        try {
          event = cloneLocalDto(rawEvent)
          if (!event || typeof event !== 'object' || typeof event.type !== 'string') {
            throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
          }
          if (event.type === 'partial' || event.type === 'final') {
            if (typeof event.text !== 'string') {
              throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
            }
            if (event.language !== undefined && typeof event.language !== 'string') {
              throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
            }
            if (onData) await onData(event)
            return
          }
          if (event.type === 'end') {
            if (onData) await onData(event)
            terminal = true
            if (onEnd) await onEnd()
            await disposeCurrent()
            return
          }
          if (event.type === 'error' && event.code === 'VOICE_STREAM_FAILED') {
            terminal = true
            if (onError) await onError(createCapabilityError('VOICE_STREAM_FAILED'))
            await disposeCurrent()
            return
          }
          throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
        } catch {
          await reportCallbackFailure()
        }
      }
      objectFreeze(onEvent)
      return mapCapabilityResult(
        invokeCapability('voice.stream', { payload, onEvent }),
        (streamResource) => {
          if (
            !streamResource ||
            streamResource.kind !== 'stream' ||
            typeof streamResource.id !== 'string' ||
            typeof streamResource.dispose !== 'function'
          ) {
            throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
          }
          resource = streamResource
          const controller = objectCreate(null)
          objectDefineProperty(controller, 'id', { value: streamResource.id, enumerable: true })
          objectDefineProperty(controller, 'cancelled', {
            get: objectFreeze(() => cancelled),
            enumerable: true
          })
          const cancel = () => {
            cancelled = true
            terminal = true
            return disposeCurrent()
          }
          objectDefineProperty(controller, 'cancel', {
            value: objectFreeze(cancel),
            enumerable: true
          })
          if (terminal) void disposeCurrent()
          return objectFreeze(controller)
        }
      )
    })
  }
  objectFreeze(voiceFacade)

  const mapIntelligenceInvokeResult = (result) => {
    if (!result || typeof result !== 'object' || result.operation !== 'capability.invoke') {
      throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
    }
    return cloneLocalDto({
      result: result.result,
      provider: result.providerId,
      model: result.modelId,
      traceId: result.traceId,
      latency: result.latency
    })
  }
  objectFreeze(mapIntelligenceInvokeResult)
  const invokeIntelligenceCapability = (capabilityId, payload, options) => {
    if (
      typeof capabilityId !== 'string' ||
      !hasSetValue(fixedIntelligenceCapabilities, capabilityId)
    ) {
      return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
    }
    const request = {
      operation: 'capability.invoke',
      capabilityId,
      payload
    }
    if (options !== undefined) request.options = options
    return mapCapabilityResult(
      invokeCapability('intelligence.invoke', request),
      mapIntelligenceInvokeResult
    )
  }
  objectFreeze(invokeIntelligenceCapability)
  const translationFacade = objectCreate(null)
  if (hasTranslationFacade) {
    defineFacadeMethod(translationFacade, 'translate', (payload, options) => {
      const request = {
        operation: 'capability.invoke',
        capabilityId: 'text.translate',
        payload
      }
      if (options !== undefined) request.options = options
      return mapCapabilityResult(
        invokeCapability('intelligence.invoke', request),
        mapIntelligenceInvokeResult
      )
    })
    defineFacadeMethod(translationFacade, 'ocr', (payload, options) => {
      const request = {
        operation: 'capability.invoke',
        capabilityId: 'vision.ocr',
        payload
      }
      if (options !== undefined) request.options = options
      return mapCapabilityResult(
        invokeCapability('intelligence.invoke', request),
        mapIntelligenceInvokeResult
      )
    })
    defineFacadeMethod(translationFacade, 'listProviders', () =>
      mapCapabilityResult(
        invokeCapability('intelligence.invoke', {
          operation: 'provider-models.list',
          capabilityId: 'text.translate'
        }),
        (result) => {
          if (
            !result ||
            typeof result !== 'object' ||
            result.operation !== 'provider-models.list' ||
            result.capabilityId !== 'text.translate'
          ) {
            throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
          }
          return cloneLocalDto(result.providers)
        }
      )
    )
  }
  objectFreeze(translationFacade)
  const intelligenceTextFacade = objectCreate(null)
  const intelligenceVisionFacade = objectCreate(null)
  const intelligenceFacade = objectCreate(null)
  if (hasBasicIntelligenceFacade) {
    defineFacadeMethod(intelligenceFacade, 'invoke', invokeIntelligenceCapability)
    defineFacadeMethod(intelligenceTextFacade, 'chat', (payload, options) =>
      invokeIntelligenceCapability('text.chat', payload, options)
    )
    defineFacadeMethod(intelligenceVisionFacade, 'ocr', (payload, options) =>
      invokeIntelligenceCapability('vision.ocr', payload, options)
    )
    objectDefineProperty(intelligenceFacade, 'text', {
      value: intelligenceTextFacade,
      enumerable: true
    })
    objectDefineProperty(intelligenceFacade, 'vision', {
      value: intelligenceVisionFacade,
      enumerable: true
    })
    defineFacadeMethod(intelligenceFacade, 'getProviderModelOptions', (input = {}) => {
      let request
      try {
        request = cloneLocalDto(input)
      } catch {
        return rejectPromise(
          createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED')
        )
      }
      if (
        !request ||
        typeof request !== 'object' ||
        arrayIsArray(request) ||
        objectKeys(request).length !== 1 ||
        !objectHasOwn(request, 'capabilityId') ||
        request.capabilityId !== 'text.chat'
      ) {
        return rejectPromise(
          createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED')
        )
      }
      return mapCapabilityResult(
        invokeCapability('intelligence.invoke', {
          operation: 'provider-models.list',
          capabilityId: 'text.chat'
        }),
        (result) => {
          if (!result || typeof result !== 'object' || result.operation !== 'provider-models.list') {
            throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
          }
          return cloneLocalDto(result.providers)
        }
      )
    })
  }
  if (hasIntelligenceContextInvokeFacade) {
    defineFacadeMethod(intelligenceFacade, 'contextInvoke', (input) => {
      let request
      try {
        request = cloneLocalDto(input)
      } catch {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      const payload = request && typeof request === 'object' ? request.payload : null
      const messages = payload && typeof payload === 'object' ? payload.messages : null
      const context = request && typeof request === 'object' ? request.context : null
      const mode = context && typeof context === 'object' ? context.mode : undefined
      const owner = context && typeof context === 'object' ? context.owner : undefined
      const sessionId = context && typeof context === 'object' ? context.sessionId : undefined
      const options = request && typeof request === 'object' ? request.options : null
      const metadata = options && typeof options === 'object' ? options.metadata : null
      const entrypoint = metadata && typeof metadata === 'object' ? metadata.contextEntrypoint : null
      const entrypointId = entrypoint && typeof entrypoint === 'object' ? entrypoint.id : undefined
      const entrypointOwner =
        entrypoint && typeof entrypoint === 'object' ? entrypoint.owner : undefined
      const entrypointMode = entrypoint && typeof entrypoint === 'object' ? entrypoint.mode : undefined
      if (
        !request ||
        typeof request !== 'object' ||
        arrayIsArray(request) ||
        request.capabilityId !== 'text.chat' ||
        typeof request.input !== 'string' ||
        !reflectApply(stringTrim, request.input, []) ||
        !payload ||
        typeof payload !== 'object' ||
        arrayIsArray(payload) ||
        !arrayIsArray(messages) ||
        messages.length < 1 ||
        !context ||
        typeof context !== 'object' ||
        arrayIsArray(context) ||
        (mode !== 'new' && mode !== 'continue' && mode !== 'stateless') ||
        mode === 'continue' ||
        owner !== 'corebox' ||
        (mode === 'continue' &&
          (typeof sessionId !== 'string' || !reflectApply(stringTrim, sessionId, []))) ||
        (mode !== 'continue' && sessionId !== undefined) ||
        !options ||
        typeof options !== 'object' ||
        arrayIsArray(options) ||
        !metadata ||
        typeof metadata !== 'object' ||
        arrayIsArray(metadata) ||
        !entrypoint ||
        typeof entrypoint !== 'object' ||
        arrayIsArray(entrypoint) ||
        objectKeys(entrypoint).length !== 3 ||
        entrypointOwner !== owner ||
        entrypointMode !== mode ||
        entrypointId !== 'corebox.ai-ask'
      ) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('intelligence.context.invoke', {
          operation: 'context.invoke',
          capabilityId: request.capabilityId,
          input: request.input,
          payload: request.payload,
          ...(objectHasOwn(request, 'options') ? { options: request.options } : {}),
          context: request.context
        }),
        (result) => {
          if (
            !result ||
            typeof result !== 'object' ||
            result.operation !== 'context.invoke' ||
            !result.invocation ||
            typeof result.invocation !== 'object' ||
            typeof result.invocation.result !== 'string' ||
            typeof result.invocation.providerId !== 'string' ||
            typeof result.invocation.modelId !== 'string' ||
            typeof result.invocation.traceId !== 'string' ||
            typeof result.invocation.latency !== 'number' ||
            !numberIsFinite(result.invocation.latency) ||
            !result.context ||
            typeof result.context !== 'object' ||
            arrayIsArray(result.context)
          ) {
            throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
          }
          const summary = result.context
          if (
            (summary.mode !== 'new' && summary.mode !== 'stateless') ||
            (summary.scope !== 'light' &&
              summary.scope !== 'session' &&
              summary.scope !== 'retrieval') ||
            summary.itemCount !== 1 ||
            !numberIsSafeInteger(summary.tokenBudget) ||
            summary.tokenBudget < 1 ||
            summary.tokenBudget > 16000 ||
            !numberIsSafeInteger(summary.tokenEstimate) ||
            summary.tokenEstimate < 0 ||
            summary.tokenEstimate > 16000 ||
            !arrayIsArray(summary.sourceTypes) ||
            summary.sourceTypes.length !== 1 ||
            summary.sourceTypes[0] !== 'current_input' ||
            summary.retrievalItemCount !== 0 ||
            summary.citationCount !== 0 ||
            summary.degradedReason !== 'isolated_context_persistence_unavailable' ||
            objectHasOwn(summary, 'sessionId') ||
            objectHasOwn(summary, 'turnId') ||
            objectHasOwn(summary, 'packageId') ||
            objectHasOwn(summary, 'traceId') ||
            objectHasOwn(summary, 'checkpoint') ||
            objectHasOwn(summary, 'continuation')
          ) {
            throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
          }
          const projectedContext = {
            mode: summary.mode,
            scope: summary.scope,
            itemCount: summary.itemCount,
            tokenBudget: summary.tokenBudget,
            tokenEstimate: summary.tokenEstimate,
            sourceTypes: cloneLocalDto(summary.sourceTypes),
            retrievalItemCount: summary.retrievalItemCount,
            citationCount: summary.citationCount,
            degradedReason: 'isolated_context_persistence_unavailable'
          }
          return cloneLocalDto({
            invocation: {
              result: result.invocation.result,
              provider: result.invocation.providerId,
              model: result.invocation.modelId,
              traceId: result.invocation.traceId,
              latency: result.invocation.latency
            },
            context: projectedContext
          })
        }
      )
    })
  }
  if (hasIntelligenceContextStreamFacade) {
    defineFacadeMethod(intelligenceFacade, 'contextStream', (input, options = {}) => {
      let request
      try {
        request = cloneLocalDto(input)
      } catch {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      const payload = request && typeof request === 'object' ? request.payload : null
      const messages = payload && typeof payload === 'object' ? payload.messages : null
      const context = request && typeof request === 'object' ? request.context : null
      const mode = context && typeof context === 'object' ? context.mode : undefined
      const owner = context && typeof context === 'object' ? context.owner : undefined
      const sessionId = context && typeof context === 'object' ? context.sessionId : undefined
      const requestOptions = request && typeof request === 'object' ? request.options : null
      const metadata =
        requestOptions && typeof requestOptions === 'object' ? requestOptions.metadata : null
      const entrypoint =
        metadata && typeof metadata === 'object' ? metadata.contextEntrypoint : null
      const entrypointId = entrypoint && typeof entrypoint === 'object' ? entrypoint.id : undefined
      const entrypointOwner =
        entrypoint && typeof entrypoint === 'object' ? entrypoint.owner : undefined
      const entrypointMode =
        entrypoint && typeof entrypoint === 'object' ? entrypoint.mode : undefined
      if (
        !request ||
        typeof request !== 'object' ||
        arrayIsArray(request) ||
        request.capabilityId !== 'text.chat' ||
        typeof request.input !== 'string' ||
        !reflectApply(stringTrim, request.input, []) ||
        !payload ||
        typeof payload !== 'object' ||
        arrayIsArray(payload) ||
        !arrayIsArray(messages) ||
        messages.length < 1 ||
        !context ||
        typeof context !== 'object' ||
        arrayIsArray(context) ||
        (mode !== 'new' && mode !== 'continue' && mode !== 'stateless') ||
        owner !== 'corebox' ||
        (mode === 'continue' &&
          (typeof sessionId !== 'string' || !reflectApply(stringTrim, sessionId, []))) ||
        (mode !== 'continue' && sessionId !== undefined) ||
        !requestOptions ||
        typeof requestOptions !== 'object' ||
        arrayIsArray(requestOptions) ||
        !metadata ||
        typeof metadata !== 'object' ||
        arrayIsArray(metadata) ||
        !entrypoint ||
        typeof entrypoint !== 'object' ||
        arrayIsArray(entrypoint) ||
        objectKeys(entrypoint).length !== 3 ||
        entrypointOwner !== owner ||
        entrypointMode !== mode ||
        entrypointId !== 'corebox.ai-ask'
      ) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      if (!options || typeof options !== 'object' || arrayIsArray(options)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      const allowedCallbacks = [
        'onStart',
        'onDelta',
        'onMessage',
        'onUsage',
        'onMetadata',
        'onEnd',
        'onError'
      ]
      const callbacks = objectCreate(null)
      for (const key of objectKeys(options)) {
        let allowed = false
        for (const expected of allowedCallbacks) {
          if (key === expected) allowed = true
        }
        const descriptor = objectGetOwnPropertyDescriptor(options, key)
        if (!allowed || !descriptor || !('value' in descriptor) || typeof descriptor.value !== 'function') {
          return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
        }
        callbacks[key] = descriptor.value
      }
      let resource = null
      let terminal = false
      let cancelled = false
      let disposePromise = null
      const disposeCurrent = () => {
        if (disposePromise) return disposePromise
        if (!resource) return resolvePromise()
        disposePromise = thenPromise(resolvePromise(), () => resource.dispose())
        return disposePromise
      }
      const failCallback = async () => {
        terminal = true
        if (callbacks.onError) {
          try {
            await callbacks.onError(createCapabilityError('INTELLIGENCE_STREAM_CALLBACK_FAILED'))
          } catch {}
        }
        await disposeCurrent()
      }
      const onEvent = async (rawEvent) => {
        if (terminal || cancelled) return
        try {
          const event = cloneLocalDto(rawEvent)
          if (
            !event ||
            typeof event !== 'object' ||
            event.capabilityId !== 'text.chat' ||
            typeof event.type !== 'string'
          ) {
            throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
          }
          if (event.type === 'start') {
            if (callbacks.onStart) await callbacks.onStart(event)
            return
          }
          if (event.type === 'delta') {
            if (typeof event.delta !== 'string') {
              throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
            }
            if (callbacks.onDelta) await callbacks.onDelta(event.delta, event)
            return
          }
          if (event.type === 'message') {
            if (!event.message || typeof event.message !== 'object') {
              throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
            }
            if (callbacks.onMessage) await callbacks.onMessage(event.message, event)
            return
          }
          if (event.type === 'usage') {
            if (!event.usage || typeof event.usage !== 'object') {
              throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
            }
            if (callbacks.onUsage) await callbacks.onUsage(event.usage, event)
            return
          }
          if (event.type === 'metadata') {
            if (callbacks.onMetadata) await callbacks.onMetadata({}, event)
            return
          }
          if (event.type === 'end') {
            terminal = true
            if (callbacks.onEnd) await callbacks.onEnd(event)
            await disposeCurrent()
            return
          }
          if (
            event.type === 'error' &&
            typeof event.code === 'string' &&
            hasSetValue(fixedIntelligenceStreamErrorCodes, event.code)
          ) {
            terminal = true
            if (callbacks.onError) {
              await callbacks.onError(createCapabilityError(event.code))
            }
            await disposeCurrent()
            return
          }
          throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
        } catch {
          await failCallback()
        }
      }
      objectFreeze(onEvent)
      const capabilityRequest = {
        operation: 'context.stream',
        capabilityId: request.capabilityId,
        input: request.input,
        payload: request.payload,
        ...(objectHasOwn(request, 'options') ? { options: request.options } : {}),
        context: request.context,
        onEvent
      }
      return mapCapabilityResult(
        invokeCapability('intelligence.stream', capabilityRequest),
        async (streamResource) => {
          if (
            !streamResource ||
            streamResource.kind !== 'stream' ||
            typeof streamResource.id !== 'string' ||
            typeof streamResource.dispose !== 'function'
          ) {
            throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
          }
          resource = streamResource
          const controller = objectCreate(null)
          objectDefineProperty(controller, 'cancelled', {
            get: objectFreeze(() => cancelled),
            enumerable: true
          })
          const cancel = () => {
            if (cancelled) return disposeCurrent()
            cancelled = true
            terminal = true
            return disposeCurrent()
          }
          objectDefineProperty(controller, 'cancel', {
            value: objectFreeze(cancel),
            enumerable: true
          })
          if (terminal) await disposeCurrent()
          return objectFreeze(controller)
        }
      )
    })
  }
  objectFreeze(intelligenceTextFacade)
  objectFreeze(intelligenceVisionFacade)
  objectFreeze(intelligenceFacade)

  const snipasteFacade = objectCreate(null)
  if (hasSnipasteFacade) {
    defineFacadeMethod(snipasteFacade, 'runAction', (actionId) => {
      if (typeof actionId !== 'string' || !hasSetValue(fixedSnipasteActions, actionId)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('process.spawn', { operation: 'snipaste-action', actionId }),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(snipasteFacade)

  const workspaceScriptsFacade = objectCreate(null)
  if (hasWorkspaceScriptsFacade) {
    defineFacadeMethod(workspaceScriptsFacade, 'select', () =>
      mapCapabilityResult(
        invokeCapability('process.workspace-scripts', { operation: 'select-workspace' }),
        (result) => cloneLocalDto(result)
      )
    )
    defineFacadeMethod(workspaceScriptsFacade, 'list', (workspaceToken) => {
      if (!isWorkspaceToken(workspaceToken)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('process.workspace-scripts', {
          operation: 'list-scripts',
          workspaceToken
        }),
        (result) => cloneLocalDto(result)
      )
    })
    defineFacadeMethod(workspaceScriptsFacade, 'run', (scriptToken) => {
      if (!isWorkspaceScriptToken(scriptToken)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('process.workspace-scripts', { operation: 'run-script', scriptToken }),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(workspaceScriptsFacade)

  const systemFacade = objectCreate(null)
  if (hasSystemFacade) {
    defineFacadeMethod(systemFacade, 'runAction', (actionId) => {
      if (typeof actionId !== 'string' || !hasSetValue(fixedSystemActions, actionId)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('system.invoke', { operation: 'run-action', actionId }),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(systemFacade)

  const browserDataFacade = objectCreate(null)
  if (hasBrowserDataFacade) {
    defineFacadeMethod(browserDataFacade, 'scan', (sources, browser) => {
      if (!arrayIsArray(sources) || sources.length < 1 || sources.length > 2) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      const normalizedSources = []
      for (let index = 0; index < sources.length; index += 1) {
        if (!objectHasOwn(sources, index)) {
          return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
        }
        const source = sources[index]
        let duplicate = false
        for (let previous = 0; previous < normalizedSources.length; previous += 1) {
          if (normalizedSources[previous] === source) duplicate = true
        }
        if ((source !== 'bookmarks' && source !== 'history') || duplicate) {
          return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
        }
        normalizedSources.push(source)
      }
      if (
        browser !== undefined &&
        browser !== 'chrome' &&
        browser !== 'edge' &&
        browser !== 'brave' &&
        browser !== 'arc'
      ) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      const request = browser === undefined
        ? { operation: 'scan', sources: normalizedSources }
        : { operation: 'scan', sources: normalizedSources, browser }
      return mapCapabilityResult(
        invokeCapability('browser-data.scan', request),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(browserDataFacade)

  const browserOpenFacade = objectCreate(null)
  if (hasBrowserOpenFacade) {
    defineFacadeMethod(browserOpenFacade, 'list', () =>
      mapCapabilityResult(
        invokeCapability('system.browser-open', { operation: 'list' }),
        (result) => cloneLocalDto(result)
      )
    )
    defineFacadeMethod(browserOpenFacade, 'open', (url, browserToken) => {
      if (browserToken !== undefined && !isBrowserOpenToken(browserToken)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      const request = browserToken === undefined
        ? { operation: 'open', url: stringConstructor(url) }
        : { operation: 'open', url: stringConstructor(url), browserToken }
      return mapCapabilityResult(
        invokeCapability('system.browser-open', request),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(browserOpenFacade)

  const windowPresetFacade = objectCreate(null)
  if (hasWindowPresetFacade) {
    defineFacadeMethod(windowPresetFacade, 'status', () =>
      mapCapabilityResult(
        invokeCapability('system.window-presets', { operation: 'status' }),
        (result) => cloneLocalDto(result)
      )
    )
    defineFacadeMethod(windowPresetFacade, 'runAction', (actionId) => {
      if (typeof actionId !== 'string' || !hasSetValue(fixedWindowPresetActions, actionId)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('system.window-presets', { operation: 'run-action', actionId }),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(windowPresetFacade)
  const hostsFacade = objectCreate(null)
  if (hasHostsFacade) {
    defineFacadeMethod(hostsFacade, 'read', () =>
      mapCapabilityResult(
        invokeCapability('system.hosts', { operation: 'read' }),
        (result) => cloneLocalDto(result)
      )
    )
    defineFacadeMethod(hostsFacade, 'apply', (request) => {
      const normalized = cloneLocalDto(request)
      if (!normalized || typeof normalized !== 'object' || arrayIsArray(normalized)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('system.hosts', normalized),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(hostsFacade)

  const vscodeProjectsFacade = objectCreate(null)
  if (hasVscodeProjectsFacade) {
    defineFacadeMethod(vscodeProjectsFacade, 'list', () =>
      mapCapabilityResult(
        invokeCapability('filesystem.vscode-projects', { operation: 'list' }),
        (result) => cloneLocalDto(result)
      )
    )
    defineFacadeMethod(vscodeProjectsFacade, 'open', (token) => {
      if (!isVscodeProjectToken(token)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('filesystem.vscode-projects', { operation: 'open', token }),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(vscodeProjectsFacade)

  const orcaFacade = objectCreate(null)
  if (hasOrcaFacade) {
    defineFacadeMethod(orcaFacade, 'snapshot', () =>
      mapCapabilityResult(
        invokeCapability('orchestration.orca', { operation: 'snapshot' }),
        (result) => cloneLocalDto(result)
      )
    )
    defineFacadeMethod(orcaFacade, 'open', () =>
      mapCapabilityResult(
        invokeCapability('orchestration.orca', { operation: 'open' }),
        (result) => cloneLocalDto(result)
      )
    )
  }
  objectFreeze(orcaFacade)

  const aiSessionsFacade = objectCreate(null)
  if (hasAiSessionsFacade) {
    defineFacadeMethod(aiSessionsFacade, 'list', (request) => {
      const normalized = request === undefined ? {} : cloneLocalDto(request)
      if (!normalized || typeof normalized !== 'object' || arrayIsArray(normalized)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      const payload = { operation: 'list' }
      if (objectHasOwn(normalized, 'query')) payload.query = normalized.query
      if (objectHasOwn(normalized, 'limit')) payload.limit = normalized.limit
      return mapCapabilityResult(
        invokeCapability('intelligence.sessions', payload),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(aiSessionsFacade)

  const imageToolsFacade = objectCreate(null)
  if (hasImageToolsFacade) {
    defineFacadeMethod(imageToolsFacade, 'save', (request) => {
      const normalized = cloneLocalDto(request)
      if (
        !normalized ||
        typeof normalized !== 'object' ||
        arrayIsArray(normalized) ||
        !isImageToolsToken(normalized.token) ||
        typeof normalized.format !== 'string' ||
        !hasSetValue(fixedImageToolsFormats, normalized.format)
      ) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      const payload = { token: normalized.token, format: normalized.format }
      for (const key of ['width', 'height', 'quality']) {
        if (objectHasOwn(normalized, key)) payload[key] = normalized[key]
      }
      return mapCapabilityResult(
        invokeCapability('media.image-tools', payload),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(imageToolsFacade)

  const windowManagerFacade = objectCreate(null)
  if (hasWindowManagerFacade) {
    defineFacadeMethod(windowManagerFacade, 'list', () =>
      mapCapabilityResult(
        invokeCapability('system.window-manager', { operation: 'list' }),
        (result) => cloneLocalDto(result)
      )
    )
    defineFacadeMethod(windowManagerFacade, 'act', (action, token) => {
      if (
        typeof action !== 'string' ||
        !hasSetValue(fixedWindowManagerActions, action) ||
        typeof token !== 'string' ||
        !isWindowManagerToken(token)
      ) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('system.window-manager', { operation: 'act', action, token }),
        (result) => cloneLocalDto(result)
      )
    })
    defineFacadeMethod(windowManagerFacade, 'runCommand', (command, token) => {
      if (
        typeof command !== 'string' ||
        !hasSetValue(fixedWindowGeometryCommands, command) ||
        (token !== undefined && (typeof token !== 'string' || !isWindowManagerToken(token)))
      ) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      const payload =
        token === undefined
          ? { operation: 'geometry', command }
          : { operation: 'geometry', command, token }
      return mapCapabilityResult(
        invokeCapability('system.window-manager', payload),
        (result) => cloneLocalDto(result)
      )
    })
    defineFacadeMethod(windowManagerFacade, 'listLayouts', () =>
      mapCapabilityResult(
        invokeCapability('system.window-manager', { operation: 'list-layouts' }),
        (result) => cloneLocalDto(result)
      )
    )
    defineFacadeMethod(windowManagerFacade, 'saveLayout', (name) => {
      if (!isWindowLayoutName(name)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('system.window-manager', { operation: 'save-layout', name }),
        (result) => cloneLocalDto(result)
      )
    })
    defineFacadeMethod(windowManagerFacade, 'applyLayout', (layoutId) => {
      if (!isWindowLayoutId(layoutId)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('system.window-manager', { operation: 'apply-layout', layoutId }),
        (result) => cloneLocalDto(result)
      )
    })
    defineFacadeMethod(windowManagerFacade, 'deleteLayout', (layoutId) => {
      if (!isWindowLayoutId(layoutId)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('system.window-manager', { operation: 'delete-layout', layoutId }),
        (result) => cloneLocalDto(result)
      )
    })
    defineFacadeMethod(windowManagerFacade, 'listMenuBar', () =>
      mapCapabilityResult(
        invokeCapability('system.window-manager', { operation: 'list-menu-bar' }),
        (result) => cloneLocalDto(result)
      )
    )
    defineFacadeMethod(windowManagerFacade, 'pressMenuBar', (token) => {
      if (!isMenuBarToken(token)) {
        return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
      }
      return mapCapabilityResult(
        invokeCapability('system.window-manager', { operation: 'press-menu-bar', token }),
        (result) => cloneLocalDto(result)
      )
    })
  }
  objectFreeze(windowManagerFacade)

  const widgetItemFacade = objectCreate(null)
  if (hasWidgetItemFacade) {
    defineFacadeMethod(widgetItemFacade, 'pushItems', (items) =>
      mapCapabilityResult(
        invokeCapability('feature.items.widget.push', {
          scope: 'active-feature',
          items
        }),
        () => undefined
      )
    )
  }
  objectFreeze(widgetItemFacade)

  /**
   * The plugin-facing behaviour/time weights. Every member is a realm-local function of the
   * realm-local model, wrapped in a fresh null-prototype object so a plugin can neither reach the
   * model itself nor climb out through a shared prototype.
   */
  const projectRecommendWeights = () => {
    const weights = objectCreate(null)
    objectDefineProperty(weights, 'behaviorScore', {
      value: recommendationWeights.behaviorScore,
      enumerable: true
    })
    objectDefineProperty(weights, 'timeContribution', {
      value: recommendationWeights.timeContribution,
      enumerable: true
    })
    objectDefineProperty(weights, 'isFrequentEligible', {
      value: recommendationWeights.isFrequentEligible,
      enumerable: true
    })
    objectDefineProperty(weights, 'pluginPriorityContribution', {
      value: recommendationWeights.pluginPriorityContribution,
      enumerable: true
    })
    objectDefineProperty(weights, 'modelVersion', {
      value: recommendationWeights.modelVersion,
      enumerable: true
    })
    const constants = objectCreate(null)
    objectDefineProperty(constants, 'timeContributionMax', {
      value: recommendationWeights.constants.timeContributionMax,
      enumerable: true
    })
    objectDefineProperty(weights, 'constants', {
      value: objectFreeze(constants),
      enumerable: true
    })
    return objectFreeze(weights)
  }

  const hasRecommendFacade =
    hasDeclaredCapability('recommend.provider.register') ||
    hasDeclaredCapability('recommend.provider.unregister')
  const recommendFacade = hasRecommendFacade ? objectCreate(null) : null
  if (recommendFacade) {
    const weights = projectRecommendWeights()
    if (hasDeclaredCapability('recommend.provider.register')) {
      defineFacadeMethod(recommendFacade, 'registerProvider', (provider) => {
        const request =
          provider && typeof provider === 'object'
            ? {
                id: provider.id,
                name: provider.name,
                canProvide: provider.canProvide,
                getCandidates: provider.getCandidates,
                onExecute: provider.onExecute
              }
            : provider
        return mapCapabilityResult(
          invokeCapability('recommend.provider.register', request),
          // The host issues the registration as a resources.register disposer; the child hands the
          // plugin an async release call bound to that resource, so a caller never chooses what to
          // dispose and disposal is not tied to the capability scope that delivered it.
          (resource) => {
            if (
              !resource ||
              typeof resource !== 'object' ||
              resource.kind !== 'disposer' ||
              typeof resource.dispose !== 'function'
            ) {
              throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
            }
            const dispose = resource.dispose
            return objectFreeze(() => thenPromise(resolvePromise(), () => dispose()))
          }
        )
      })
    }
    if (hasDeclaredCapability('recommend.provider.unregister')) {
      defineFacadeMethod(recommendFacade, 'unregisterProvider', (providerId) =>
        mapCapabilityResult(
          invokeCapability('recommend.provider.unregister', {
            providerId: stringConstructor(providerId)
          }),
          (removed) => removed === true
        )
      )
    }
    objectDefineProperty(recommendFacade, 'weights', { value: weights, enumerable: true })
    objectFreeze(recommendFacade)
  }

  // plugin.getLocale() stays the activation snapshot; this is the live language and its changes.
  const hasLanguageFacade =
    hasDeclaredCapability('language.get') || hasDeclaredCapability('language.subscribe')
  const languageFacade = hasLanguageFacade ? objectCreate(null) : null
  if (languageFacade) {
    if (hasDeclaredCapability('language.get')) {
      defineFacadeMethod(languageFacade, 'getLanguage', () =>
        invokeCapability('language.get', null)
      )
    }
    if (hasDeclaredCapability('language.subscribe')) {
      defineFacadeMethod(languageFacade, 'onLanguageChange', (handler) =>
        mapCapabilityResult(
          invokeCapability('language.subscribe', { onChange: handler }),
          (resource) => {
            if (
              !resource ||
              typeof resource !== 'object' ||
              resource.kind !== 'subscription' ||
              typeof resource.dispose !== 'function'
            ) {
              throw createCapabilityError('PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID')
            }
            const dispose = resource.dispose
            return objectFreeze(() => thenPromise(resolvePromise(), () => dispose()))
          }
        )
      )
    }
    objectFreeze(languageFacade)
  }

  const pluginFacade = objectCreate(null)
  defineFacadeMethod(pluginFacade, 'getLocale', () => snapshot.locale)
  if (recommendFacade) {
    objectDefineProperty(pluginFacade, 'recommend', {
      value: recommendFacade,
      enumerable: true
    })
  }
  if (languageFacade) {
    objectDefineProperty(pluginFacade, 'language', {
      value: languageFacade,
      enumerable: true
    })
  }
  if (hasFeatureFacade) {
    objectDefineProperty(pluginFacade, 'feature', { value: featureFacade, enumerable: true })
  }
  if (hasPreferencesFacade) {
    objectDefineProperty(pluginFacade, 'preferences', {
      value: preferencesFacade,
      enumerable: true
    })
  }
  if (hasNotificationFacade) {
    objectDefineProperty(pluginFacade, 'notification', {
      value: notificationFacade,
      enumerable: true
    })
  }
  if (hasWidgetItemFacade) {
    objectDefineProperty(pluginFacade, 'widget', { value: widgetItemFacade, enumerable: true })
  }
  if (hasStorageFacade) {
    objectDefineProperty(pluginFacade, 'storage', { value: storageFacade, enumerable: true })
  }
  if (hasVoiceFacade) {
    objectDefineProperty(pluginFacade, 'voice', { value: voiceFacade, enumerable: true })
  }
  if (hasTranslationFacade) {
    objectDefineProperty(pluginFacade, 'translation', {
      value: translationFacade,
      enumerable: true
    })
  }
  if (hasIntelligenceFacade) {
    objectDefineProperty(pluginFacade, 'intelligence', {
      value: intelligenceFacade,
      enumerable: true
    })
  }
  if (hasSnipasteFacade) {
    objectDefineProperty(pluginFacade, 'snipaste', { value: snipasteFacade, enumerable: true })
  }
  if (hasWorkspaceScriptsFacade) {
    objectDefineProperty(pluginFacade, 'workspaceScripts', {
      value: workspaceScriptsFacade,
      enumerable: true
    })
  }
  if (hasSystemFacade) {
    objectDefineProperty(pluginFacade, 'system', { value: systemFacade, enumerable: true })
  }
  if (hasBrowserDataFacade) {
    objectDefineProperty(pluginFacade, 'browserData', {
      value: browserDataFacade,
      enumerable: true
    })
  }
  if (hasBrowserOpenFacade) {
    objectDefineProperty(pluginFacade, 'browser', {
      value: browserOpenFacade,
      enumerable: true
    })
  }
  if (hasWindowPresetFacade) {
    objectDefineProperty(pluginFacade, 'windowPresets', {
      value: windowPresetFacade,
      enumerable: true
    })
  }
  if (hasWindowManagerFacade) {
    objectDefineProperty(pluginFacade, 'windowManager', {
      value: windowManagerFacade,
      enumerable: true
    })
  }
  if (hasHostsFacade) {
    objectDefineProperty(pluginFacade, 'hosts', { value: hostsFacade, enumerable: true })
  }
  if (hasVscodeProjectsFacade) {
    objectDefineProperty(pluginFacade, 'vscodeProjects', {
      value: vscodeProjectsFacade,
      enumerable: true
    })
  }
  if (hasOrcaFacade) {
    objectDefineProperty(pluginFacade, 'orca', { value: orcaFacade, enumerable: true })
  }
  if (hasAiSessionsFacade) {
    objectDefineProperty(pluginFacade, 'aiSessions', {
      value: aiSessionsFacade,
      enumerable: true
    })
  }
  if (hasImageToolsFacade) {
    objectDefineProperty(pluginFacade, 'imageTools', {
      value: imageToolsFacade,
      enumerable: true
    })
  }
  objectFreeze(pluginFacade)

  const featuresFacade = objectCreate(null)
  if (hasDeclaredCapability('feature.registry.add')) {
    defineFacadeMethod(featuresFacade, 'addFeature', (feature) =>
      mapCapabilityResult(
        invokeCapability('feature.registry.add', { feature }),
        (result) => result.added === true
      )
    )
  }
  if (hasDeclaredCapability('feature.registry.remove')) {
    defineFacadeMethod(featuresFacade, 'removeFeature', (featureId) =>
      mapCapabilityResult(
        invokeCapability('feature.registry.remove', { featureId: stringConstructor(featureId) }),
        (result) => result.removed === true
      )
    )
  }
  if (hasDeclaredCapability('feature.registry.list')) {
    defineFacadeMethod(featuresFacade, 'getFeature', (featureId) =>
      mapCapabilityResult(invokeCapability('feature.registry.list', null), (result) => {
        const expectedId = stringConstructor(featureId)
        for (const feature of result.features) {
          if (feature.id === expectedId) return cloneLocalDto(feature)
        }
        return undefined
      })
    )
    defineFacadeMethod(featuresFacade, 'getFeatures', () =>
      mapCapabilityResult(
        invokeCapability('feature.registry.list', null),
        (result) => cloneLocalDto(result.features)
      )
    )
  }
  objectFreeze(featuresFacade)

  const secretFacade = objectCreate(null)
  if (hasDeclaredCapability('secret.get')) {
    defineFacadeMethod(secretFacade, 'get', (key) =>
      mapCapabilityResult(
        invokeCapability('secret.get', { key: stringConstructor(key) }),
        (result) => result.found === true ? result.value : null
      )
    )
  }
  if (hasDeclaredCapability('secret.set')) {
    defineFacadeMethod(secretFacade, 'set', (key, value) =>
      mapCapabilityResult(
        invokeCapability('secret.set', {
          key: stringConstructor(key),
          value: stringConstructor(value)
        }),
        () => undefined
      )
    )
  }
  if (hasDeclaredCapability('secret.delete')) {
    defineFacadeMethod(secretFacade, 'delete', (key) =>
      mapCapabilityResult(
        invokeCapability('secret.delete', { key: stringConstructor(key) }),
        () => undefined
      )
    )
  }
  objectFreeze(secretFacade)

  const clipboardFacade = objectCreate(null)
  if (hasDeclaredCapability('clipboard.read')) {
    defineFacadeMethod(clipboardFacade, 'readText', () =>
      mapCapabilityResult(
        invokeCapability('clipboard.read', { op: 'text' }),
        (result) => result.text
      )
    )
    defineFacadeMethod(clipboardFacade, 'read', () =>
      invokeCapability('clipboard.read', { op: 'snapshot' })
    )
  }
  if (hasDeclaredCapability('clipboard.write')) {
    defineFacadeMethod(clipboardFacade, 'writeText', (text) =>
      mapCapabilityResult(
        invokeCapability('clipboard.write', {
          op: 'write',
          content: { text: stringConstructor(text) }
        }),
        () => undefined
      )
    )
    defineFacadeMethod(clipboardFacade, 'clear', () =>
      mapCapabilityResult(invokeCapability('clipboard.write', { op: 'clear' }), () => undefined)
    )
  }
  if (hasDeclaredCapability('clipboard.copy-and-paste')) {
    defineFacadeMethod(clipboardFacade, 'copyAndPaste', (options) =>
      mapCapabilityResult(
        invokeCapability('clipboard.copy-and-paste', options),
        (result) => result.success === true
      )
    )
  }
  objectFreeze(clipboardFacade)

  const openUrlFacade = hasDeclaredCapability('open-url')
    ? objectFreeze((url) =>
        mapCapabilityResult(
          invokeCapability('open-url', { url: stringConstructor(url) }),
          () => undefined
        )
      )
    : undefined

  const normalizeHttpRequest = (input, forcedMethod, forcedUrl, forcedBody, hasForcedBody) => {
    const source = cloneLocalDto(input === undefined ? {} : input)
    if (!source || typeof source !== 'object' || arrayIsArray(source)) {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_CAPABILITY_PAYLOAD_INVALID')
    }
    const request = objectCreate(null)
    const method = forcedMethod === undefined ? source.method : forcedMethod
    request.method = reflectApply(
      stringToUpperCase,
      stringConstructor(method === undefined ? 'GET' : method),
      []
    )
    request.url = stringConstructor(forcedUrl === undefined ? source.url : forcedUrl)
    const responseType = source.responseType === 'arraybuffer' ? 'bytes' : source.responseType
    request.responseType = responseType === undefined ? 'json' : stringConstructor(responseType)
    if (source.headers !== undefined) request.headers = source.headers
    if (source.query !== undefined) request.query = source.query
    else if (source.params !== undefined) request.query = source.params
    if (hasForcedBody) request.body = cloneLocalDto(forcedBody)
    else if (objectHasOwn(source, 'body')) request.body = source.body
    else if (objectHasOwn(source, 'data')) request.body = source.data
    const timeoutMs = source.timeoutMs === undefined ? source.timeout : source.timeoutMs
    if (timeoutMs !== undefined) request.timeoutMs = timeoutMs
    return request
  }
  const httpFacade = objectCreate(null)
  if (hasHttpFacade) {
    defineFacadeMethod(httpFacade, 'request', (config) =>
      invokeCapability('http.request', normalizeHttpRequest(config))
    )
    defineFacadeMethod(httpFacade, 'get', (url, config) =>
      invokeCapability('http.request', normalizeHttpRequest(config, 'GET', url))
    )
    defineFacadeMethod(httpFacade, 'post', (url, body, config) =>
      invokeCapability('http.request', normalizeHttpRequest(config, 'POST', url, body, true))
    )
  }
  objectFreeze(httpFacade)

  const permissionFacade = objectCreate(null)
  if (hasPermissionFacade) {
    defineFacadeMethod(permissionFacade, 'check', (permissionId) =>
      mapCapabilityResult(
        invokeCapability('permission.check', { permissionId: stringConstructor(permissionId) }),
        (result) => result.granted === true
      )
    )
  }
  objectFreeze(permissionFacade)

  const invokeOperation = (capability, operations, operation, payload) => {
    if (typeof operation !== 'string' || !hasSetValue(operations, operation)) {
      return rejectPromise(createCapabilityError('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED'))
    }
    return mapCapabilityResult(
      invokeCapability(capability, { operation, payload }),
      (result) => cloneLocalDto(result.data)
    )
  }
  objectFreeze(invokeOperation)

  const touchChannelFacade = objectCreate(null)
  if (hasChannelFacade) {
    defineFacadeMethod(touchChannelFacade, 'send', (operation, payload = null) =>
      invokeOperation('channel.invoke', fixedChannelOperations, operation, payload)
    )
  }
  objectFreeze(touchChannelFacade)

  const quickOpsFacade = objectCreate(null)
  const defineQuickOpsMethod = (name, operation, payloadFactory) => {
    if (!hasQuickOpsFacade || !hasSetValue(fixedQuickOpsOperations, operation)) return
    defineFacadeMethod(quickOpsFacade, name, (...args) =>
      invokeOperation(
        'quick-ops.invoke',
        fixedQuickOpsOperations,
        operation,
        payloadFactory(...args)
      )
    )
  }
  defineQuickOpsMethod('capabilities', 'capabilities.get', () => null)
  defineQuickOpsMethod('sessions', 'sessions.get', () => null)
  defineQuickOpsMethod('auditRecent', 'audit.get', (request) => request === undefined ? {} : request)
  defineQuickOpsMethod('systemInfo', 'system-info.get', () => null)
  defineQuickOpsMethod('tuffDiagnostics', 'tuff-diagnostics.get', () => null)
  defineQuickOpsMethod('diskSpace', 'disk-space.get', () => null)
  defineQuickOpsMethod('directoryUsage', 'directory-usage.get', (request) => request === undefined ? {} : request)
  defineQuickOpsMethod('queryLocalIp', 'query-local-ip.get', () => null)
  defineQuickOpsMethod('portStatus', 'port-status.get', (request) => request)
  defineQuickOpsMethod('dnsQuery', 'dns-query.get', (request) => request)
  defineQuickOpsMethod('fileHash', 'file-hash.get', (request) => request)
  defineQuickOpsMethod('fileBase64', 'file-base64.get', (request) => request)
  defineQuickOpsMethod('recentDownload', 'recent-download.get', () => null)
  defineQuickOpsMethod('commonDirectory', 'common-directory.get', (request) => request === undefined ? {} : request)
  defineQuickOpsMethod('pathFormat', 'path-format.get', (request) => request)
  defineQuickOpsMethod('formatText', 'format-text.get', (request) => request)
  defineQuickOpsMethod('networkStatus', 'network-status.get', () => null)
  defineQuickOpsMethod('batteryStatus', 'battery-status.get', () => null)
  defineQuickOpsMethod('systemProxy', 'system-proxy.get', () => null)
  defineQuickOpsMethod('developerPreview', 'developer-preview.get', (request) => request)
  defineQuickOpsMethod('saveDeveloperPreview', 'developer-preview.save', (request) => request)
  objectFreeze(defineQuickOpsMethod)
  objectFreeze(quickOpsFacade)

  const flowFacade = objectCreate(null)
  if (hasFlowFacade) {
    defineFacadeMethod(flowFacade, 'dispatch', (payload, options) =>
      invokeOperation(
        'flow.invoke',
        fixedFlowOperations,
        'quickops.dispatch',
        { payload, options }
      )
    )
  }
  objectFreeze(flowFacade)

  const loggerFacade = objectCreate(null)
  const localLog = (...values) => {
    for (const value of values) {
      if (typeof value !== 'string') {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_LOG_INVALID')
      }
      if (utf8ByteLength(value) > 4096) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_LOG_INVALID')
      }
    }
  }
  for (const level of ['debug', 'info', 'warn', 'error']) {
    defineFacadeMethod(loggerFacade, level, localLog)
  }
  objectFreeze(loggerFacade)

  const declarativeUiFacade = objectCreate(null)
  const allowedActionTypes = new setConstructor([
    'execute',
    'open',
    'navigate',
    'copy',
    'preview',
    'edit',
    'delete',
    'share',
    'custom'
  ])
  const allowedActionGroups = new setConstructor(['primary', 'secondary', 'danger'])
  const allowedEmptyStateKinds = new setConstructor(['empty', 'permission', 'setup', 'error'])
  const allowedGridAspectRatios = new setConstructor(['1:1', '4:3', '16:9'])
  const allowedGridFits = new setConstructor(['contain', 'cover'])
  const safeClassIconPattern = /^[a-zA-Z0-9_\s:-]+$/
  const schemePattern = /^[A-Za-z][A-Za-z0-9+.-]*:/
  const drivePattern = /^[A-Za-z]:[\\/]/
  const defaultUiPluginName =
    typeof snapshot.manifest.name === 'string' && snapshot.manifest.name.length > 0
      ? snapshot.manifest.name
      : undefined
  const defaultUiSourceId = defaultUiPluginName ?? 'plugin'

  const isVmPlainRecord = (value) => {
    if (!value || typeof value !== 'object' || arrayIsArray(value)) return false
    const proto = objectGetPrototypeOf(value)
    return proto === objectPrototype || proto === null
  }
  const hasVmControlChar = (value) => {
    for (let i = 0; i < value.length; i += 1) {
      const code = reflectApply(stringCharCodeAt, value, [i])
      if (code <= 0x1f || code === 0x7f) return true
    }
    return false
  }
  const readVmBoundedString = (value, maxLength, allowNewlines) => {
    if (typeof value !== 'string') return undefined
    if (reflectApply(stringIndexOf, value, ['\u0000']) !== -1) return undefined
    if (!allowNewlines && hasVmControlChar(value)) return undefined
    const normalized = allowNewlines ? value : reflectApply(stringTrim, value, [])
    if (reflectApply(stringTrim, normalized, []).length === 0) return undefined
    if (normalized.length > maxLength) return undefined
    return normalized
  }
  const isVmSafeRelativeAssetPath = (value) => {
    if (!value || value.length > 1024 || hasVmControlChar(value)) return false
    const first = reflectApply(stringCharCodeAt, value, [0])
    if (first === 47 || first === 92) return false
    if (reflectApply(regExpTest, schemePattern, [value])) return false
    if (reflectApply(regExpTest, drivePattern, [value])) return false
    let start = 0
    for (let i = 0; i <= value.length; i += 1) {
      const isSep =
        i === value.length ||
        reflectApply(stringCharCodeAt, value, [i]) === 47 ||
        reflectApply(stringCharCodeAt, value, [i]) === 92
      if (isSep) {
        const segLen = i - start
        if (segLen === 1 && reflectApply(stringCharCodeAt, value, [start]) === 46) return false
        if (
          segLen === 2 &&
          reflectApply(stringCharCodeAt, value, [start]) === 46 &&
          reflectApply(stringCharCodeAt, value, [start + 1]) === 46
        ) {
          return false
        }
        start = i + 1
      }
    }
    return true
  }

  const invokeDeclarativeBridge = (methodName, args) => {
    let end = args.length
    while (end > 0 && args[end - 1] === undefined) end -= 1
    const encodedArgs = []
    for (let index = 0; index < end; index += 1) {
      reflectApply(arrayPush, encodedArgs, [
        args[index] === undefined ? null : cloneLocalDto(args[index])
      ])
    }
    let outcomeJson
    try {
      outcomeJson = bridge.buildDeclarativeUi(methodName, stringifyJson(encodedArgs))
    } catch {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    let outcome
    try {
      outcome = parseJson(outcomeJson)
    } catch {
      throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
    }
    if (!outcome || typeof outcome !== 'object' || outcome.ok !== true) {
      const message =
        outcome && typeof outcome.message === 'string' && outcome.message.length > 0
          ? outcome.message
          : 'Invalid declarative UI specification'
      throw new typeErrorConstructor(message)
    }
    return deepFreeze(cloneLocalDto(outcome.value))
  }

  const sanitizeVmSection = (raw) => {
    if (!isVmPlainRecord(raw)) return null
    const id = readVmBoundedString(raw.id, 128, false)
    const title = readVmBoundedString(raw.title, 256, false)
    if (!id || !title) return null
    const out = { id, title }
    if (raw.subtitle !== undefined) {
      const subtitle = readVmBoundedString(raw.subtitle, 512, false)
      if (!subtitle) return null
      out.subtitle = subtitle
    }
    if (raw.priority !== undefined) {
      if (typeof raw.priority !== 'number' || !numberIsFinite(raw.priority)) return null
      out.priority = raw.priority
    }
    return out
  }

  const sanitizeVmEmptyState = (raw) => {
    if (!isVmPlainRecord(raw)) return null
    if (typeof raw.kind !== 'string' || !hasSetValue(allowedEmptyStateKinds, raw.kind)) return null
    const title = readVmBoundedString(raw.title, 256, false)
    if (!title) return null
    const out = { kind: raw.kind, title }
    if (raw.description !== undefined) {
      const description = readVmBoundedString(raw.description, 1024, true)
      if (!description) return null
      out.description = description
    }
    if (raw.permissionId !== undefined) {
      const permissionId = readVmBoundedString(raw.permissionId, 128, false)
      if (!permissionId) return null
      out.permissionId = permissionId
    }
    if (raw.openPreferences !== undefined) {
      if (typeof raw.openPreferences !== 'boolean') return null
      out.openPreferences = raw.openPreferences
    }
    if (raw.actionId !== undefined) {
      const actionId = readVmBoundedString(raw.actionId, 128, false)
      if (!actionId) return null
      out.actionId = actionId
    }
    if (raw.actionLabel !== undefined) {
      const actionLabel = readVmBoundedString(raw.actionLabel, 128, false)
      if (!actionLabel) return null
      out.actionLabel = actionLabel
    }
    return out
  }

  const sanitizeVmSimpleIcon = (raw) => {
    if (!isVmPlainRecord(raw) || typeof raw.type !== 'string') return { status: 'invalid' }
    if (raw.type === 'svg' || raw.type === 'swatch' || raw.color !== undefined) {
      return { status: 'bridge' }
    }
    if (raw.type !== 'class' && raw.type !== 'emoji' && raw.type !== 'file' && raw.type !== 'builtin') {
      return { status: 'invalid' }
    }
    const val = readVmBoundedString(raw.value, 1024, false)
    if (!val) return { status: 'invalid' }
    if (raw.type === 'file' && !isVmSafeRelativeAssetPath(val)) return { status: 'invalid' }
    if (raw.type === 'class' && !reflectApply(regExpTest, safeClassIconPattern, [val])) {
      return { status: 'invalid' }
    }
    const out = { type: raw.type, value: val }
    if (typeof raw.colorful === 'boolean') out.colorful = raw.colorful
    return { status: 'ok', value: out }
  }

  const sanitizeVmAction = (raw) => {
    if (!isVmPlainRecord(raw)) return { status: 'invalid' }
    const id = readVmBoundedString(raw.id, 128, false)
    if (!id || typeof raw.type !== 'string' || !hasSetValue(allowedActionTypes, raw.type)) {
      return { status: 'invalid' }
    }
    const out = { id, type: raw.type }
    if (raw.label !== undefined) {
      const label = readVmBoundedString(raw.label, 256, false)
      if (!label) return { status: 'invalid' }
      out.label = label
    }
    if (raw.description !== undefined) {
      const description = readVmBoundedString(raw.description, 512, false)
      if (!description) return { status: 'invalid' }
      out.description = description
    }
    if (raw.icon !== undefined) {
      const iconResult = sanitizeVmSimpleIcon(raw.icon)
      if (iconResult.status === 'bridge') return { status: 'bridge' }
      if (iconResult.status !== 'ok') return { status: 'invalid' }
      out.icon = iconResult.value
    }
    if (raw.shortcut !== undefined) {
      const shortcut = readVmBoundedString(raw.shortcut, 64, false)
      if (!shortcut) return { status: 'invalid' }
      out.shortcut = shortcut
    }
    if (raw.group !== undefined) {
      if (typeof raw.group !== 'string' || !hasSetValue(allowedActionGroups, raw.group)) {
        return { status: 'invalid' }
      }
      out.group = raw.group
    }
    if (raw.primary !== undefined) {
      if (typeof raw.primary !== 'boolean') return { status: 'invalid' }
      out.primary = raw.primary
    }
    if (raw.confirm !== undefined) {
      if (!isVmPlainRecord(raw.confirm)) return { status: 'invalid' }
      const title = readVmBoundedString(raw.confirm.title, 256, false)
      if (!title) return { status: 'invalid' }
      const confirm = { title }
      if (raw.confirm.message !== undefined) {
        const message = readVmBoundedString(raw.confirm.message, 1024, true)
        if (!message) return { status: 'invalid' }
        confirm.message = message
      }
      if (raw.confirm.confirmLabel !== undefined) {
        const confirmLabel = readVmBoundedString(raw.confirm.confirmLabel, 128, false)
        if (!confirmLabel) return { status: 'invalid' }
        confirm.confirmLabel = confirmLabel
      }
      if (raw.confirm.destructive !== undefined) {
        if (typeof raw.confirm.destructive !== 'boolean') return { status: 'invalid' }
        confirm.destructive = raw.confirm.destructive
      } else if (raw.confirm.danger !== undefined) {
        if (typeof raw.confirm.danger !== 'boolean') return { status: 'invalid' }
        confirm.destructive = raw.confirm.danger
        confirm.danger = raw.confirm.danger
      }
      out.confirm = confirm
    }
    if (raw.payload !== undefined) {
      if (!isVmPlainRecord(raw.payload)) return { status: 'invalid' }
      out.payload = cloneLocalDto(raw.payload)
    }
    return { status: 'ok', value: out }
  }

  defineFacadeMethod(declarativeUiFacade, 'section', (raw) => {
    const input = cloneLocalDto(raw)
    const sanitized = sanitizeVmSection(input)
    if (!sanitized) throw new typeErrorConstructor('Invalid TuffItemSection specification')
    return deepFreeze(sanitized)
  })

  defineFacadeMethod(declarativeUiFacade, 'emptyState', (raw) => {
    const input = cloneLocalDto(raw)
    const sanitized = sanitizeVmEmptyState(input)
    if (!sanitized) throw new typeErrorConstructor('Invalid TuffEmptyStateSpec specification')
    return deepFreeze(sanitized)
  })

  defineFacadeMethod(declarativeUiFacade, 'action', (raw) => {
    const input = cloneLocalDto(raw)
    const outcome = sanitizeVmAction(input)
    if (outcome.status === 'bridge') return invokeDeclarativeBridge('action', [input])
    if (outcome.status !== 'ok') throw new typeErrorConstructor('Invalid TuffAction specification')
    return deepFreeze(outcome.value)
  })

  defineFacadeMethod(declarativeUiFacade, 'item', (raw) => {
    const input = cloneLocalDto(raw)
    if (!isVmPlainRecord(input)) {
      return invokeDeclarativeBridge('item', [input])
    }
    // Delegate complex detail/ticker payloads to host sanitizers; keep standard items 100% in-VM.
    if (input.detail !== undefined || input.ticker !== undefined) {
      return invokeDeclarativeBridge('item', [input])
    }
    const basic = { title: input.title }
    if (input.subtitle !== undefined) basic.subtitle = input.subtitle
    if (input.description !== undefined) basic.description = input.description
    if (input.icon !== undefined) basic.icon = input.icon
    if (input.tags !== undefined) {
      if (!arrayIsArray(input.tags)) return invokeDeclarativeBridge('item', [input])
      const copiedTags = []
      for (let i = 0; i < input.tags.length; i += 1) {
        const tag = input.tags[i]
        reflectApply(arrayPush, copiedTags, [isVmPlainRecord(tag) ? cloneLocalDto(tag) : tag])
      }
      basic.tags = copiedTags
    }
    if (input.accessory !== undefined) basic.accessory = input.accessory

    const render = { mode: 'default', basic }
    let cleanSection
    if (input.section !== undefined) {
      cleanSection = sanitizeVmSection(input.section)
      if (!cleanSection) throw new typeErrorConstructor('Invalid TuffItemSection specification')
      render.section = cleanSection
    }

    const source = {
      type: 'plugin',
      id: input.sourceId !== undefined ? input.sourceId : defaultUiSourceId
    }
    if (input.sourceName) source.name = input.sourceName

    const result = {
      id: input.id,
      source,
      render
    }
    if (input.kind !== undefined) result.kind = input.kind
    if (input.actions !== undefined) {
      if (!arrayIsArray(input.actions)) return invokeDeclarativeBridge('item', [input])
      const sanitizedActions = []
      for (let i = 0; i < input.actions.length; i += 1) {
        const outcome = sanitizeVmAction(input.actions[i])
        if (outcome.status === 'bridge') return invokeDeclarativeBridge('item', [input])
        if (outcome.status !== 'ok') {
          throw new typeErrorConstructor('Invalid TuffAction specification')
        }
        reflectApply(arrayPush, sanitizedActions, [outcome.value])
      }
      result.actions = sanitizedActions
    }
    if (input.scoring !== undefined) {
      result.scoring = isVmPlainRecord(input.scoring) ? cloneLocalDto(input.scoring) : input.scoring
    }
    if (cleanSection) result.section = cleanSection

    if (input.meta !== undefined || defaultUiPluginName) {
      const mergedMeta = {}
      if (defaultUiPluginName) mergedMeta.pluginName = defaultUiPluginName
      if (isVmPlainRecord(input.meta)) {
        const metaKeys = objectKeys(input.meta)
        for (let i = 0; i < metaKeys.length; i += 1) {
          const key = metaKeys[i]
          mergedMeta[key] = input.meta[key]
        }
      }
      result.meta = mergedMeta
    }
    return deepFreeze(result)
  })

  defineFacadeMethod(declarativeUiFacade, 'list', (rawItems, rawOptions) => {
    const items = cloneLocalDto(rawItems)
    const options = rawOptions === undefined ? undefined : cloneLocalDto(rawOptions)
    if (!arrayIsArray(items)) return invokeDeclarativeBridge('list', [items, options])
    const layout = { mode: 'list' }
    if (options !== undefined) {
      if (!isVmPlainRecord(options)) throw new typeErrorConstructor('Invalid list layout options')
      if (options.showDetail !== undefined) {
        if (typeof options.showDetail !== 'boolean') {
          throw new typeErrorConstructor('Invalid list layout options')
        }
        layout.showDetail = options.showDetail
      }
    }
    const view = { kind: 'list', layout, items }
    if (options && options.emptyState !== undefined) {
      const cleanEmpty = sanitizeVmEmptyState(options.emptyState)
      if (!cleanEmpty) throw new typeErrorConstructor('Invalid TuffEmptyStateSpec specification')
      view.emptyState = cleanEmpty
    }
    return deepFreeze(view)
  })

  defineFacadeMethod(declarativeUiFacade, 'grid', (rawItems, rawOptions) => {
    const items = cloneLocalDto(rawItems)
    const options = rawOptions === undefined ? undefined : cloneLocalDto(rawOptions)
    if (!arrayIsArray(items)) return invokeDeclarativeBridge('grid', [items, options])
    const layout = { mode: 'grid', columns: 4 }
    if (options !== undefined) {
      if (!isVmPlainRecord(options)) throw new typeErrorConstructor('Invalid grid layout options')
      if (options.columns !== undefined) {
        if (
          options.columns !== 3 &&
          options.columns !== 4 &&
          options.columns !== 5 &&
          options.columns !== 6
        ) {
          throw new typeErrorConstructor('Invalid grid layout options')
        }
        layout.columns = options.columns
      }
      if (options.aspectRatio !== undefined) {
        if (
          typeof options.aspectRatio !== 'string' ||
          !hasSetValue(allowedGridAspectRatios, options.aspectRatio)
        ) {
          throw new typeErrorConstructor('Invalid grid layout options')
        }
        layout.aspectRatio = options.aspectRatio
      }
      if (options.fit !== undefined) {
        if (typeof options.fit !== 'string' || !hasSetValue(allowedGridFits, options.fit)) {
          throw new typeErrorConstructor('Invalid grid layout options')
        }
        layout.fit = options.fit
      }
      if (options.showDetail !== undefined) {
        if (typeof options.showDetail !== 'boolean') {
          throw new typeErrorConstructor('Invalid grid layout options')
        }
        layout.showDetail = options.showDetail
      }
    }
    const view = { kind: 'grid', layout, items }
    if (options && options.emptyState !== undefined) {
      const cleanEmpty = sanitizeVmEmptyState(options.emptyState)
      if (!cleanEmpty) throw new typeErrorConstructor('Invalid TuffEmptyStateSpec specification')
      view.emptyState = cleanEmpty
    }
    return deepFreeze(view)
  })

  const bridgedDeclarativeMethods = [
    'detail',
    'swatch',
    'svgIcon',
    'ticker',
    'countdown',
    'elapsed',
    'totpTicker',
    'form',
    'menuBar'
  ]
  for (const methodName of bridgedDeclarativeMethods) {
    defineFacadeMethod(declarativeUiFacade, methodName, (...args) =>
      invokeDeclarativeBridge(methodName, args)
    )
  }
  objectFreeze(declarativeUiFacade)

  class ChildTuffItemBuilder {
    #item
    #basic
    #custom
    #detail
    #ticker
    #section
    constructor(id) {
      this.#item = objectCreate(null)
      this.#basic = objectCreate(null)
      this.#item.id = stringConstructor(id)
    }
    setSource(type, id, name) {
      const source = objectCreate(null)
      source.type = stringConstructor(type)
      source.id = stringConstructor(id)
      if (name !== undefined && name !== '') source.name = stringConstructor(name)
      this.#item.source = source
      return this
    }
    setTitle(title) {
      this.#basic.title = stringConstructor(title)
      return this
    }
    setSubtitle(subtitle) {
      this.#basic.subtitle = stringConstructor(subtitle)
      return this
    }
    setDescription(description) {
      this.#basic.description = stringConstructor(description)
      return this
    }
    setAccessory(accessory) {
      this.#basic.accessory = stringConstructor(accessory)
      return this
    }
    setIcon(icon) {
      this.#basic.icon = cloneLocalDto(icon)
      return this
    }
    setTags(tags) {
      this.#basic.tags = cloneLocalDto(tags)
      return this
    }
    setDetail(detail) {
      this.#detail = cloneLocalDto(detail)
      return this
    }
    setTicker(ticker) {
      this.#ticker = cloneLocalDto(ticker)
      return this
    }
    setSection(section) {
      this.#section = cloneLocalDto(section)
      return this
    }
    setMeta(meta) {
      const next = cloneLocalDto(meta)
      if (!next || typeof next !== 'object' || arrayIsArray(next)) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      const merged = objectCreate(null)
      const current = this.#item.meta
      if (current) {
        for (const key of objectKeys(current)) merged[key] = current[key]
      }
      for (const key of objectKeys(next)) merged[key] = next[key]
      this.#item.meta = merged
      return this
    }
    setCustomRender(type, content, data) {
      if (!hasWidgetItemFacade) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_OPERATION_NOT_DECLARED')
      }
      const custom = objectCreate(null)
      custom.type = stringConstructor(type)
      custom.content = stringConstructor(content)
      custom.data = cloneLocalDto(data)
      this.#custom = custom
      return this
    }
    setActions(actions) {
      const next = cloneLocalDto(actions)
      if (!arrayIsArray(next)) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_RESULT_INVALID')
      }
      this.#item.actions = next
      return this
    }
    createAndAddAction(id, type, label, payload) {
      const action = objectCreate(null)
      action.id = stringConstructor(id)
      action.type = stringConstructor(type)
      action.label = stringConstructor(label)
      action.primary = !this.#item.actions || this.#item.actions.length === 0
      if (payload !== undefined) action.payload = cloneLocalDto(payload)
      if (!this.#item.actions) this.#item.actions = []
      reflectApply(arrayPush, this.#item.actions, [action])
      return this
    }
    build() {
      if (!this.#item.id || !this.#item.source || !this.#basic.title) {
        throw new typeErrorConstructor('PLUGIN_HOST_CHILD_ITEM_INVALID')
      }
      const item = cloneLocalDto(this.#item)
      item.render = objectCreate(null)
      item.render.mode = this.#custom ? 'custom' : 'default'
      item.render.basic = cloneLocalDto(this.#basic)
      if (this.#custom) item.render.custom = cloneLocalDto(this.#custom)
      if (this.#detail) item.render.detail = cloneLocalDto(this.#detail)
      if (this.#ticker) item.render.ticker = cloneLocalDto(this.#ticker)
      if (this.#section) {
        item.render.section = cloneLocalDto(this.#section)
        item.section = cloneLocalDto(this.#section)
      }
      return deepFreeze(item)
    }
  }
  if (!hasWidgetItemFacade) {
    objectDefineProperty(ChildTuffItemBuilder.prototype, 'setCustomRender', {
      value: undefined
    })
  }
  objectFreeze(ChildTuffItemBuilder.prototype)
  objectFreeze(ChildTuffItemBuilder)

  objectDefineProperties(globalThis, {
    setTimeout: {
      value: (callback, delay = 0, ...args) => {
        if (typeof callback !== 'function') return 0
        try {
          return bridge.setTimeout(createTimerTask(callback, args), numberConstructor(delay))
        } catch {
          return 0
        }
      }
    },
    clearTimeout: {
      value: (id) => {
        try {
          bridge.clearTimer(numberConstructor(id))
        } catch {}
      }
    },
    setInterval: {
      value: (callback, delay = 0, ...args) => {
        if (typeof callback !== 'function') return 0
        try {
          return bridge.setInterval(createTimerTask(callback, args), numberConstructor(delay))
        } catch {
          return 0
        }
      }
    },
    clearInterval: {
      value: (id) => {
        try {
          bridge.clearTimer(numberConstructor(id))
        } catch {}
      }
    },
    setImmediate: {
      value: (callback, ...args) => {
        if (typeof callback !== 'function') return 0
        try {
          return bridge.setImmediate(createTimerTask(callback, args))
        } catch {
          return 0
        }
      }
    },
    clearImmediate: {
      value: (id) => {
        try {
          bridge.clearTimer(numberConstructor(id))
        } catch {}
      }
    },
    queueMicrotask: { value: scheduleMicrotask },
    URL: { value: TuffURL },
    URLSearchParams: { value: TuffURLSearchParams },
    TextEncoder: { value: TuffTextEncoder },
    TextDecoder: { value: TuffTextDecoder },
    AbortController: { value: TuffAbortController },
    AbortSignal: { value: TuffAbortSignal },
    crypto: { value: crypto },
    platform: { value: deepFreeze({ platform: snapshot.platform, arch: snapshot.arch }) },
    manifest: { value: deepFreeze(snapshot.manifest) },
    hostCapabilities: { value: hidesRawHostCapabilities ? undefined : hostCapabilities },
    plugin: { value: pluginFacade, configurable: true },
    intelligence: {
      value: hasIntelligenceFacade ? intelligenceFacade : undefined,
      configurable: true
    },
    features: { value: hasFeaturesFacade ? featuresFacade : undefined, configurable: true },
    secret: { value: hasSecretFacade ? secretFacade : undefined, configurable: true },
    clipboard: { value: hasClipboardFacade ? clipboardFacade : undefined, configurable: true },
    openUrl: { value: openUrlFacade, configurable: true },
    http: { value: hasHttpFacade ? httpFacade : undefined, configurable: true },
    filesystem: {
      value: hasFilesystemFacade ? filesystemFacade : undefined,
      configurable: true
    },
    system: { value: hasSystemFacade ? systemFacade : undefined, configurable: true },
    touchChannel: {
      value: hasChannelFacade ? touchChannelFacade : undefined,
      configurable: true
    },
    quickOps: { value: hasQuickOpsFacade ? quickOpsFacade : undefined, configurable: true },
    flow: { value: hasFlowFacade ? flowFacade : undefined, configurable: true },
    permission: {
      value: hasPermissionFacade ? permissionFacade : undefined,
      configurable: true
    },
    logger: { value: loggerFacade, configurable: true },
    recommend: { value: recommendFacade ?? undefined, configurable: true },
    TuffItemBuilder: {
      value: hasDeclaredCapability('feature.items.push') ? ChildTuffItemBuilder : undefined,
      configurable: true
    },
    ui: { value: declarativeUiFacade, configurable: true },
    module: { value: { exports: {} }, writable: false },
    exports: { value: undefined, writable: true },
    __tuffCreateAbortController: { value: () => new TuffAbortController(), configurable: true },
    __tuffDecodeContextValue: { value: (json) => decodeNode(parseJson(json)), configurable: true },
    __tuffEncodeContextValue: { value: (value) => stringifyJson(encodeNode(value)), configurable: true },
    __tuffInvokeLifecycle: {
      value: (fn, args, signal) => thenPromise(
        resolvePromise(),
        () => reflectApply(fn, undefined, [...args, signal])
      ),
      configurable: true
    },
    __tuffInvokeCallback: {
      value: (fn, args) => thenPromise(
        resolvePromise(),
        () => reflectApply(fn, undefined, args)
      ),
      configurable: true
    }
  })
  globalThis.exports = globalThis.module.exports
})()
`

function readHostByteArray(value: unknown, maxBytes: number): Uint8Array | null {
  if (!Array.isArray(value) || utilTypes.isProxy(value) || value.length > maxBytes) {
    return null
  }
  const descriptors = Object.getOwnPropertyDescriptors(value)
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length')
  if (
    !lengthDescriptor ||
    !('value' in lengthDescriptor) ||
    lengthDescriptor.value !== value.length
  ) {
    return null
  }
  const bytes = new Uint8Array(value.length)
  const allowedKeys = new Set<PropertyKey>(['length'])
  for (let index = 0; index < value.length; index += 1) {
    const key = String(index)
    allowedKeys.add(key)
    const descriptor = descriptors[key]
    const entry = descriptor && 'value' in descriptor ? descriptor.value : undefined
    if (
      !descriptor?.enumerable ||
      !Number.isInteger(entry) ||
      Number(entry) < 0 ||
      Number(entry) > 255
    ) {
      return null
    }
    bytes[index] = Number(entry)
  }
  if (Reflect.ownKeys(descriptors).some((key) => !allowedKeys.has(key))) {
    return null
  }
  return bytes
}

const COMPILED_CONTEXT_BOOTSTRAP = new vm.Script(CONTEXT_BOOTSTRAP, {
  filename: 'plugin-host-bootstrap.js'
})
const COMPILED_BOOTSTRAP_EXTRACT = new vm.Script(
  `(() => {
    const out = [
      globalThis.__tuffCreateAbortController,
      globalThis.__tuffDecodeContextValue,
      globalThis.__tuffEncodeContextValue,
      globalThis.__tuffInvokeLifecycle,
      globalThis.__tuffInvokeCallback,
      Object.prototype
    ];
    delete globalThis.__tuffCreateAbortController;
    delete globalThis.__tuffDecodeContextValue;
    delete globalThis.__tuffEncodeContextValue;
    delete globalThis.__tuffInvokeLifecycle;
    delete globalThis.__tuffInvokeCallback;
    return out;
  })()`,
  { filename: 'plugin-host-bootstrap-extract.js' }
)
const COMPILED_MODULE_EXPORTS_READ = new vm.Script('globalThis.module.exports', {
  filename: 'plugin-host-exports.js'
})
const MAX_COMPILED_PRELUDE_CACHE = 64
const compiledPreludeScriptCache = new Map<string, vm.Script>()

function getCompiledPreludeScript(scriptContent: string): vm.Script {
  const digest = createHash('sha256').update(scriptContent).digest('hex')
  const cached = compiledPreludeScriptCache.get(digest)
  if (cached) {
    // Refresh LRU order
    compiledPreludeScriptCache.delete(digest)
    compiledPreludeScriptCache.set(digest, cached)
    return cached
  }
  const compiled = new vm.Script(scriptContent, { filename: 'plugin-prelude.js' })
  compiledPreludeScriptCache.set(digest, compiled)
  if (compiledPreludeScriptCache.size > MAX_COMPILED_PRELUDE_CACHE) {
    const oldestKey = compiledPreludeScriptCache.keys().next().value
    if (oldestKey !== undefined) compiledPreludeScriptCache.delete(oldestKey)
  }
  return compiled
}

function createContextBridge(
  timers: TimerRegistry,
  options: LoadPluginPreludeOptions,
  limits: HostWireLimits,
  maxCallbacks: number,
  wrapContextCallback: (callback: Callback) => Callback,
  currentCapabilityScope: () => number | undefined,
  pluginName?: string
): ContextBridge {
  const uiHelpers = createDeclarativeUiHelpers(
    pluginName ? { pluginName, sourceName: pluginName } : {}
  )
  const stableCapabilityCode = (error: unknown): string => {
    if (!error || typeof error !== 'object') return 'PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'
    const descriptor = Object.getOwnPropertyDescriptor(error, 'code')
    return descriptor &&
      'value' in descriptor &&
      typeof descriptor.value === 'string' &&
      /^[A-Z][A-Z0-9_]{0,127}$/.test(descriptor.value)
      ? descriptor.value
      : 'PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'
  }
  const deliverAsyncOutcome = (
    settle: (outcomeJson: string) => void,
    outcomeJson: string
  ): void => {
    try {
      if (typeof settle === 'function') settle(outcomeJson)
    } catch {
      try {
        options.onUnhandledError?.()
      } catch {
        // Never allow host callback errors to escape across the VM boundary.
      }
    }
  }

  return Object.freeze<ContextBridge>({
    setTimeout: (callback, delay) => {
      try {
        return timers.setTimeout(callback, delay)
      } catch {
        return 0
      }
    },
    setInterval: (callback, delay) => {
      try {
        return timers.setInterval(callback, delay)
      } catch {
        return 0
      }
    },
    setImmediate: (callback) => {
      try {
        return timers.setImmediate(callback)
      } catch {
        return 0
      }
    },
    clearTimer: (id) => {
      try {
        timers.clear(id)
      } catch {
        // Ignore timer cleanup errors across the VM boundary.
      }
    },
    reportUnhandledError: () => {
      try {
        options.onUnhandledError?.()
      } catch {
        // Never leak host errors across the VM boundary.
      }
    },
    utf8ByteLength: (value) => {
      try {
        return typeof value === 'string' ? Buffer.byteLength(value, 'utf8') : -1
      } catch {
        return -1
      }
    },
    encodeUtf8: (value) => {
      try {
        if (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > limits.maxBytes) {
          return '{"ok":false}'
        }
        return JSON.stringify({ ok: true, value: Buffer.from(value, 'utf8').toString('hex') })
      } catch {
        return '{"ok":false}'
      }
    },
    decodeUtf8: (value) => {
      try {
        const bytes = readHostByteArray(value, limits.maxBytes)
        if (!bytes) return '{"ok":false}'
        return JSON.stringify({ ok: true, value: Buffer.from(bytes).toString('utf8') })
      } catch {
        return '{"ok":false}'
      }
    },
    parseUrl: (input, base) => {
      try {
        if (
          typeof input !== 'string' ||
          (base !== undefined && typeof base !== 'string') ||
          Buffer.byteLength(input, 'utf8') > limits.maxBytes ||
          (base !== undefined && Buffer.byteLength(base, 'utf8') > limits.maxBytes)
        ) {
          return '{"ok":false}'
        }
        const parsed = new URL(input, base)
        const searchParams: string[][] = []
        let searchParamBytes = 0
        let searchParamMembers = 0
        for (const [key, value] of parsed.searchParams) {
          searchParamMembers += 3
          searchParamBytes += Buffer.byteLength(key, 'utf8') + Buffer.byteLength(value, 'utf8') + 40
          if (searchParamMembers > limits.maxMembers || searchParamBytes > limits.maxBytes) {
            return '{"ok":false}'
          }
          searchParams.push([key, value])
        }
        const serialized = JSON.stringify({
          ok: true,
          value: {
            href: parsed.href,
            origin: parsed.origin,
            protocol: parsed.protocol,
            username: parsed.username,
            password: parsed.password,
            host: parsed.host,
            hostname: parsed.hostname,
            port: parsed.port,
            pathname: parsed.pathname,
            search: parsed.search,
            hash: parsed.hash,
            searchParams
          }
        })
        return Buffer.byteLength(serialized, 'utf8') <= limits.maxBytes * MAX_CONTEXT_JSON_EXPANSION
          ? serialized
          : '{"ok":false}'
      } catch {
        return '{"ok":false}'
      }
    },
    buildDeclarativeUi: (method, argsJson) => {
      try {
        if (
          typeof method !== 'string' ||
          !ALLOWED_DECLARATIVE_UI_METHODS.has(method) ||
          typeof argsJson !== 'string' ||
          Buffer.byteLength(argsJson, 'utf8') > limits.maxBytes * MAX_CONTEXT_JSON_EXPANSION
        ) {
          return '{"ok":false,"message":"Invalid declarative UI invocation"}'
        }
        const parsedArgs = JSON.parse(argsJson) as unknown
        if (!Array.isArray(parsedArgs) || parsedArgs.length > 4) {
          return '{"ok":false,"message":"Invalid declarative UI arguments"}'
        }
        const helper = (uiHelpers as unknown as Record<string, (...args: unknown[]) => unknown>)[
          method
        ]
        if (typeof helper !== 'function') {
          return '{"ok":false,"message":"Unsupported declarative UI helper"}'
        }
        const value = helper(...parsedArgs)
        const serialized = JSON.stringify({ ok: true, value })
        if (Buffer.byteLength(serialized, 'utf8') > limits.maxBytes * MAX_CONTEXT_JSON_EXPANSION) {
          return '{"ok":false,"message":"Declarative UI output exceeds size limit"}'
        }
        return serialized
      } catch (error) {
        const message =
          error instanceof Error && error.message.length > 0
            ? error.message.slice(0, 256)
            : 'Invalid declarative UI specification'
        return JSON.stringify({ ok: false, message })
      }
    },
    randomBytes: (length) => {
      try {
        if (!Number.isSafeInteger(length) || length < 0 || length > 65536) {
          return '{"ok":false}'
        }
        return JSON.stringify({ ok: true, value: randomBytes(length).toString('hex') })
      } catch {
        return '{"ok":false}'
      }
    },
    randomUUID: () => {
      try {
        return JSON.stringify({ ok: true, value: randomUUID() })
      } catch {
        return '{"ok":false}'
      }
    },
    digest: (algorithm, value) => {
      try {
        const resolved =
          typeof algorithm === 'string' ? CHILD_DIGEST_ALGORITHMS.get(algorithm) : undefined
        if (!resolved) {
          return '{"ok":false,"code":"PLUGIN_HOST_CHILD_RESULT_INVALID"}'
        }
        const bytes = readHostByteArray(value, limits.maxBytes)
        if (!bytes) {
          return '{"ok":false,"code":"PLUGIN_HOST_CHILD_RESULT_INVALID"}'
        }
        return JSON.stringify({
          ok: true,
          value: createHash(resolved).update(bytes).digest('hex')
        })
      } catch {
        return '{"ok":false,"code":"PLUGIN_HOST_CHILD_RESULT_INVALID"}'
      }
    },
    disposeResource: (id, kind, settle) => {
      if (typeof id !== 'string' || typeof kind !== 'string' || !options.disposeResource) {
        deliverAsyncOutcome(settle, '{"ok":false,"code":"PLUGIN_HOST_CHILD_RESULT_INVALID"}')
        return
      }
      const disposer = options.disposeResource
      void (async () => {
        try {
          await disposer(id, kind as HostWireResourceDescriptor['kind'])
          deliverAsyncOutcome(settle, '{"ok":true}')
        } catch (error) {
          deliverAsyncOutcome(
            settle,
            JSON.stringify({ ok: false, code: stableCapabilityCode(error) })
          )
        }
      })()
    },
    invokeCapability: (capability, payloadJson, callbacks, settle) => {
      if (!options.invokeCapability) {
        deliverAsyncOutcome(
          settle,
          JSON.stringify({
            ok: false,
            code: 'PLUGIN_HOST_CAPABILITY_RUNTIME_UNAVAILABLE'
          })
        )
        return
      }
      let payload: unknown
      try {
        if (
          typeof payloadJson !== 'string' ||
          payloadJson.length > limits.maxBytes * MAX_CONTEXT_JSON_EXPANSION ||
          !Array.isArray(callbacks) ||
          utilTypes.isProxy(callbacks) ||
          callbacks.length > maxCallbacks
        ) {
          throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
        const callbackDescriptors = Object.getOwnPropertyDescriptors(callbacks)
        const lengthDescriptor = callbackDescriptors['length'] as PropertyDescriptor | undefined
        if (
          !lengthDescriptor ||
          !('value' in lengthDescriptor) ||
          lengthDescriptor.value !== callbacks.length
        ) {
          throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
        const allowedCallbackKeys = new Set<PropertyKey>(['length'])
        for (let index = 0; index < callbacks.length; index += 1) {
          allowedCallbackKeys.add(String(index))
        }
        if (Reflect.ownKeys(callbackDescriptors).some((key) => !allowedCallbackKeys.has(key))) {
          throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
        const wrappedCallbacks: Callback[] = []
        for (let index = 0; index < callbacks.length; index += 1) {
          const descriptor = callbackDescriptors[String(index)]
          const callback = descriptor && 'value' in descriptor ? descriptor.value : undefined
          if (
            !descriptor?.enumerable ||
            typeof callback !== 'function' ||
            utilTypes.isProxy(callback) ||
            /^class\s/.test(Function.prototype.toString.call(callback))
          ) {
            throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
          }
          wrappedCallbacks.push(wrapContextCallback(callback))
        }
        const usedCallbacks = new Set<number>()
        payload = contextNodeToValue(JSON.parse(payloadJson), limits, undefined, 0, {
          resolveCallback(index) {
            if (index >= wrappedCallbacks.length || usedCallbacks.has(index)) {
              throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
            }
            usedCallbacks.add(index)
            return wrappedCallbacks[index]
          }
        })
        if (usedCallbacks.size !== wrappedCallbacks.length) {
          throw new PluginHostChildError('PLUGIN_HOST_CHILD_RESULT_INVALID')
        }
      } catch {
        deliverAsyncOutcome(
          settle,
          JSON.stringify({
            ok: false,
            code: 'PLUGIN_HOST_CHILD_CAPABILITY_PAYLOAD_INVALID'
          })
        )
        return
      }
      let scopeId: number | undefined
      try {
        scopeId = currentCapabilityScope()
      } catch (error) {
        deliverAsyncOutcome(
          settle,
          JSON.stringify({ ok: false, code: stableCapabilityCode(error) })
        )
        return
      }
      const invoker = options.invokeCapability
      void (async () => {
        try {
          const result = await invoker(capability as PluginHostCapability, payload, scopeId)
          try {
            deliverAsyncOutcome(
              settle,
              JSON.stringify({
                ok: true,
                value: valueToContextNode(
                  result,
                  limits,
                  undefined,
                  undefined,
                  0,
                  options.inspectResource
                )
              })
            )
          } catch {
            deliverAsyncOutcome(
              settle,
              JSON.stringify({
                ok: false,
                code: 'PLUGIN_HOST_CHILD_CAPABILITY_RESULT_INVALID'
              })
            )
          }
        } catch (error) {
          deliverAsyncOutcome(
            settle,
            JSON.stringify({ ok: false, code: stableCapabilityCode(error) })
          )
        }
      })()
    }
  })
}

function stableChildError(
  error: unknown,
  fallback: PluginHostChildErrorCode
): PluginHostChildError {
  return error instanceof PluginHostChildError ? error : new PluginHostChildError(fallback)
}

export function loadPluginPrelude(
  value: unknown,
  options: LoadPluginPreludeOptions = {}
): PluginPreludeRuntime {
  const limits = contextLimits(options.limits)
  const payload = parsePluginHostLoadPayload(value, limits)
  const timers = new TimerRegistry(() => options.onUnhandledError?.())
  const lifecycleScopes = new AsyncLocalStorage<number>()
  const activeCapabilityScopes = new Set<number>()
  let nextLifecycleScopeId = 0
  let createAbortController!: () => ContextAbortController
  let decodeContextValue!: (json: string) => unknown
  let encodeContextValue!: (value: unknown) => string
  let invokeLifecycleInContext!: (
    fn: (...args: unknown[]) => unknown,
    args: unknown[],
    signal: ContextAbortSignal
  ) => unknown
  let invokeCallbackInContext!: (fn: Callback, args: unknown[]) => unknown
  const wrapContextCallback =
    (callback: Callback): Callback =>
    async (...args: unknown[]): Promise<unknown> => {
      const transport = valueToContextNode(args, limits)
      const contextArgs = decodeContextValue(JSON.stringify(transport)) as unknown[]
      const result = await invokeCallbackInContext(callback, contextArgs)
      return contextNodeToValue(JSON.parse(encodeContextValue(result)), limits)
    }
  const sandbox = Object.create(null) as Record<string, unknown>
  Object.defineProperties(sandbox, {
    __tuffHostBridge: {
      value: createContextBridge(
        timers,
        options,
        limits,
        payload.callbackLimits.maxCallbacks,
        wrapContextCallback,
        () => {
          const scopeId = lifecycleScopes.getStore()
          if (scopeId === undefined) return undefined
          if (!activeCapabilityScopes.has(scopeId)) {
            throw new PluginHostChildError('PLUGIN_HOST_CHILD_CANCELLED')
          }
          return scopeId
        },
        typeof payload.snapshot.manifest.name === 'string'
          ? payload.snapshot.manifest.name
          : undefined
      ),
      configurable: true
    },
    __tuffSnapshotJson: {
      value: JSON.stringify({
        platform: payload.snapshot.platform,
        arch: payload.snapshot.arch,
        locale: payload.snapshot.locale,
        manifest: payload.snapshot.manifest,
        capabilityManifest: payload.capabilityManifest,
        fixedCapabilities: PLUGIN_HOST_CAPABILITIES,
        wireLimits: limits,
        callbackLimits: payload.callbackLimits
      }),
      configurable: true
    }
  })
  const context = vm.createContext(sandbox, {
    name: 'tuff-plugin-prelude',
    codeGeneration: { strings: false, wasm: false }
  })

  let objectPrototype: object
  try {
    COMPILED_CONTEXT_BOOTSTRAP.runInContext(context)
    const extracted = COMPILED_BOOTSTRAP_EXTRACT.runInContext(context) as [
      typeof createAbortController,
      typeof decodeContextValue,
      typeof encodeContextValue,
      typeof invokeLifecycleInContext,
      typeof invokeCallbackInContext,
      object
    ]
    createAbortController = extracted[0]
    decodeContextValue = extracted[1]
    encodeContextValue = extracted[2]
    invokeLifecycleInContext = extracted[3]
    invokeCallbackInContext = extracted[4]
    objectPrototype = extracted[5]
    getCompiledPreludeScript(payload.scriptContent).runInContext(context)
  } catch {
    timers.close()
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_SCRIPT_FAILED')
  }

  const exported = COMPILED_MODULE_EXPORTS_READ.runInContext(context) as unknown
  if (!exported || typeof exported !== 'object' || Array.isArray(exported)) {
    timers.close()
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_EXPORT_INVALID')
  }
  const prototype = Object.getPrototypeOf(exported)
  if (prototype !== objectPrototype && prototype !== null) {
    timers.close()
    throw new PluginHostChildError('PLUGIN_HOST_CHILD_EXPORT_INVALID')
  }

  const lifecycle = new Map<PluginHostLifecycleMethod, (...args: unknown[]) => unknown>()
  for (const key of Reflect.ownKeys(exported)) {
    if (typeof key !== 'string' || !LIFECYCLE_METHODS.has(key)) {
      timers.close()
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_EXPORT_INVALID')
    }
    const descriptor = Object.getOwnPropertyDescriptor(exported, key)
    if (
      !descriptor?.enumerable ||
      !('value' in descriptor) ||
      typeof descriptor.value !== 'function'
    ) {
      timers.close()
      throw new PluginHostChildError('PLUGIN_HOST_CHILD_EXPORT_INVALID')
    }
    lifecycle.set(key as PluginHostLifecycleMethod, descriptor.value)
  }

  let closed = false
  const activeCalls = new Set<{ cancel(): void }>()
  const methods = Object.freeze(
    PLUGIN_HOST_LIFECYCLE_METHODS.filter((method) => lifecycle.has(method))
  )

  const runtime: PluginPreludeRuntime = {
    methods,
    callLifecycle(method, input) {
      if (closed) {
        return {
          promise: Promise.reject(new PluginHostChildError('PLUGIN_HOST_CHILD_CLOSED')),
          completion: Promise.resolve(),
          cancel() {}
        }
      }
      if (!Array.isArray(input)) {
        return {
          promise: Promise.reject(
            new PluginHostChildError('PLUGIN_HOST_CHILD_LIFECYCLE_PAYLOAD_INVALID')
          ),
          completion: Promise.resolve(),
          cancel() {}
        }
      }

      let contextArgs: unknown[]
      try {
        const transport = valueToContextNode(input, limits)
        contextArgs = decodeContextValue(JSON.stringify(transport)) as unknown[]
      } catch (error) {
        return {
          promise: Promise.reject(
            stableChildError(error, 'PLUGIN_HOST_CHILD_LIFECYCLE_PAYLOAD_INVALID')
          ),
          completion: Promise.resolve(),
          cancel() {}
        }
      }

      const scopeId = ++nextLifecycleScopeId
      activeCapabilityScopes.add(scopeId)
      const controller = createAbortController()
      let cancelled = false
      let rejectCancellation!: (error: PluginHostChildError) => void
      const cancellation = new Promise<never>((_resolve, reject) => {
        rejectCancellation = reject
      })
      const handle = {
        cancel(): void {
          if (cancelled) return
          cancelled = true
          try {
            options.cancelCapabilityScope?.(scopeId)
          } catch {
            options.onUnhandledError?.()
          }
          controller.abort('PLUGIN_HOST_CHILD_CANCELLED')
          rejectCancellation(new PluginHostChildError('PLUGIN_HOST_CHILD_CANCELLED'))
        }
      }
      activeCalls.add(handle)

      const invoke = Promise.resolve()
        .then(() => {
          if (cancelled || closed) {
            throw new PluginHostChildError('PLUGIN_HOST_CHILD_CANCELLED')
          }
          const fn = lifecycle.get(method)
          return lifecycleScopes.run(scopeId, () =>
            fn ? invokeLifecycleInContext(fn, contextArgs, controller.signal) : undefined
          )
        })
        .then((result) => {
          if (cancelled || closed) throw new PluginHostChildError('PLUGIN_HOST_CHILD_CANCELLED')
          try {
            return contextNodeToValue(JSON.parse(encodeContextValue(result)), limits)
          } catch (error) {
            throw stableChildError(error, 'PLUGIN_HOST_CHILD_RESULT_INVALID')
          }
        })
        .catch((error) => {
          throw stableChildError(error, 'PLUGIN_HOST_CHILD_LIFECYCLE_FAILED')
        })

      const completion = invoke
        .then(
          () => undefined,
          () => undefined
        )
        .finally(() => {
          activeCapabilityScopes.delete(scopeId)
          try {
            options.releaseCapabilityScope?.(scopeId)
          } catch {
            options.onUnhandledError?.()
          }
        })
      const promise = Promise.race([invoke, cancellation]).finally(() => {
        activeCalls.delete(handle)
      })
      return { promise, completion, cancel: () => handle.cancel() }
    },
    callCallback(callback) {
      if (closed || typeof callback !== 'function') {
        return {
          promise: Promise.reject(new PluginHostChildError('PLUGIN_HOST_CHILD_CLOSED')),
          completion: Promise.resolve(),
          cancel() {}
        }
      }
      const scopeId = ++nextLifecycleScopeId
      activeCapabilityScopes.add(scopeId)
      let cancelled = false
      let rejectCancellation!: (error: PluginHostChildError) => void
      const cancellation = new Promise<never>((_resolve, reject) => {
        rejectCancellation = reject
      })
      const handle = {
        cancel(): void {
          if (cancelled) return
          cancelled = true
          try {
            options.cancelCapabilityScope?.(scopeId)
          } catch {
            options.onUnhandledError?.()
          }
          rejectCancellation(new PluginHostChildError('PLUGIN_HOST_CHILD_CANCELLED'))
        }
      }
      activeCalls.add(handle)
      const invoke = Promise.resolve().then(() => {
        if (cancelled || closed) {
          throw new PluginHostChildError('PLUGIN_HOST_CHILD_CANCELLED')
        }
        return lifecycleScopes.run(scopeId, callback)
      })
      const completion = invoke
        .then(
          () => undefined,
          () => undefined
        )
        .finally(() => {
          activeCapabilityScopes.delete(scopeId)
          try {
            options.releaseCapabilityScope?.(scopeId)
          } catch {
            options.onUnhandledError?.()
          }
        })
      const promise = Promise.race([invoke, cancellation]).finally(() => {
        activeCalls.delete(handle)
      })
      return { promise, completion, cancel: () => handle.cancel() }
    },
    shutdown() {
      if (closed) return
      closed = true
      try {
        options.cancelCapabilities?.()
      } catch {
        options.onUnhandledError?.()
      }
      for (const call of [...activeCalls]) call.cancel()
      activeCalls.clear()
      activeCapabilityScopes.clear()
      timers.close()
    }
  }
  return Object.freeze(runtime)
}
