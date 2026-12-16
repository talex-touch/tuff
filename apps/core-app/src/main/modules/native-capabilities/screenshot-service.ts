import type {
  NativeScreenshotCaptureRequest,
  NativeScreenshotCaptureResult,
  NativeScreenshotDisplay,
  NativeScreenshotSupport
} from '@talex-touch/utils/transport/events/types'
import type { NativeCapabilityDescriptor } from '@talex-touch/tuff-native/protocol-contract'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { resolveLocalFilePath, toTfileUrl } from '@talex-touch/utils/network'
import { BrowserWindow, clipboard, nativeImage, screen } from 'electron'
import { tempFileService } from '../../service/temp-file.service'
import { issueTfileReadbackGrant } from '../file-protocol/tfile-preview-grant'
import {
  PRIVACY_RETENTION_DAY_MS,
  PRIVACY_SCREENSHOT_TEMP_NAMESPACE
} from '../privacy/retention-policy'
import { createLogger } from '../../utils/logger'
import type {
  NativeResult,
  NativeStream,
  NativeTransport,
  NativeTransportSnapshot
} from './native-transport'
import {
  parseScreenshotAxisScale,
  parseScreenshotGlobalDipPoint,
  parseScreenshotGlobalDipRect,
  parseScreenshotPixelSize,
  parseScreenshotRotation,
  type ScreenshotAxisScale,
  type ScreenshotGlobalDipPoint,
  type ScreenshotGlobalDipRect
} from './screenshot-protocol'

const SCREENSHOT_CAPABILITY = 'screenshot.capture'
const SCREENSHOT_NAMESPACE = PRIVACY_SCREENSHOT_TEMP_NAMESPACE
const SCREENSHOT_RETENTION_MS = PRIVACY_RETENTION_DAY_MS
const DEFAULT_FRAME_BYTES = 64 * 1024 * 1024
const MAX_COMPOSE_ATTACHMENT_BYTES = 32 * 1024 * 1024
const MAX_COMPOSE_PACKET_BYTES = 64 * 1024 * 1024
const MAX_SELF_WINDOW_IDS = 128
const BUNDLE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]{0,254}$/
const MEDIA_SOURCE_WINDOW_PATTERN = /^window:([1-9][0-9]*)(?::|$)/
const AX_ROLE_PATTERN = /^AX[A-Za-z]{1,62}$/
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const screenshotLog = createLogger('NativeScreenshot')

type CodedError = Error & { code?: string }
type PermissionStatus = 'granted' | 'denied' | 'restricted' | 'unknown' | 'unsupported'
type AccessibilityStatus = PermissionStatus | 'timeout'

type ProtocolCaptureTarget =
  | { kind: 'display'; generation: string; displayId: string }
  | { kind: 'window'; generation: string; windowId: string }
  | { kind: 'region'; generation: string; rect: ScreenshotGlobalDipRect }
  | { kind: 'ui-element'; generation: string; elementId: string }

interface ProtocolProbe {
  platform: string
  engine: string
  screenRecording: PermissionStatus
  accessibility: AccessibilityStatus
  features: string[]
}

interface ProtocolDisplay {
  id: string
  nativeId: string
  name: string
  globalFrame: ScreenshotGlobalDipRect
  pixelSize: { width: number; height: number }
  scale: ScreenshotAxisScale
  rotation: 0 | 90 | 180 | 270
  isPrimary: boolean
}

interface ProtocolContentSnapshot {
  generation: string
  coordinateSpace: 'global-dip-v1'
  capturedAtUnixMs: number
  displays: ProtocolDisplay[]
  windows: unknown[]
  accessibility: AccessibilityStatus
}

interface ProtocolHitTestResult {
  generation: string
  point: ScreenshotGlobalDipPoint
  candidates: unknown[]
  accessibilityFallback?: string
}

interface AttachmentPart {
  attachmentId: string
  offset: number
  byteLength: number
}

interface ScreenshotSelfContext {
  processIds: number[]
  bundleIds: string[]
  nativeWindowIds: string[]
}

function parseMediaSourceWindowId(sourceId: string): string | null {
  const match = MEDIA_SOURCE_WINDOW_PATTERN.exec(sourceId)
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isSafeInteger(value) || value <= 0 || value > 0xffffffff) return null
  return String(value)
}

function collectScreenshotSelfContext(): ScreenshotSelfContext {
  const bundleId = process.env.__CFBundleIdentifier?.trim()
  const bundleIds = bundleId && BUNDLE_ID_PATTERN.test(bundleId) ? [bundleId] : []
  const nativeWindowIds = new Set<string>()

  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (nativeWindowIds.size >= MAX_SELF_WINDOW_IDS) break
    try {
      if (browserWindow.isDestroyed()) continue
      const nativeWindowId = parseMediaSourceWindowId(browserWindow.getMediaSourceId())
      if (nativeWindowId) nativeWindowIds.add(nativeWindowId)
    } catch {
      // A window may be destroyed between enumeration and source-id lookup.
    }
  }

  return {
    processIds: [process.pid],
    bundleIds,
    nativeWindowIds: [...nativeWindowIds]
  }
}

interface ProtocolCaptureOutput {
  generation: string
  targetKind: 'display' | 'window' | 'region' | 'ui-element'
  mimeType: 'image/png' | 'application/octet-stream'
  width: number
  height: number
  outputScale: ScreenshotAxisScale
  globalRect: ScreenshotGlobalDipRect
  byteLength: number
  imageParts: AttachmentPart[]
  frameId?: string
  sessionId?: string
  stride?: number
  pixelFormat?: 'bgra8' | 'rgba8'
}

interface CachedNativeFrameMeta {
  readonly frameId: string
  readonly sessionId: string
  readonly globalRect: ScreenshotGlobalDipRect
  readonly width: number
  readonly height: number
  readonly scaleFactor: number
  readonly stride: number
  readonly pixelFormat: 'bgra8' | 'rgba8'
}

/**
 * Wraps raw tightly-packed or strided top-down BGRA8/RGBA8 pixels in a 54-byte uncompressed
 * 32-bit BI_RGB BMP container (<1 ms, zero zlib compression) so Chromium `<img :src="tfile://...">`
 * displays frozen native frames immediately without paying a 300-500 ms PNG encode penalty.
 */
function wrapRawPixelsAsBmp(
  pixels: Buffer,
  width: number,
  height: number,
  stride: number,
  pixelFormat: 'bgra8' | 'rgba8'
): Buffer {
  const rowBytes = width * 4
  const pixelBytes = rowBytes * height
  const headerSize = 54
  const bmp = Buffer.allocUnsafe(headerSize + pixelBytes)
  // BITMAPFILEHEADER (14 bytes)
  bmp.writeUInt8(0x42, 0) // 'B'
  bmp.writeUInt8(0x4d, 1) // 'M'
  bmp.writeUInt32LE(headerSize + pixelBytes, 2)
  bmp.writeUInt32LE(0, 6)
  bmp.writeUInt32LE(headerSize, 10)
  // BITMAPINFOHEADER (40 bytes) - negative biHeight means top-down BGRA scanlines.
  bmp.writeUInt32LE(40, 14)
  bmp.writeInt32LE(width, 18)
  bmp.writeInt32LE(-height, 22)
  bmp.writeUInt16LE(1, 26) // planes
  bmp.writeUInt16LE(32, 28) // bpp (BGRA)
  bmp.writeUInt32LE(0, 30) // BI_RGB (uncompressed)
  bmp.writeUInt32LE(pixelBytes, 34)
  bmp.writeInt32LE(2835, 38)
  bmp.writeInt32LE(2835, 42)
  bmp.writeUInt32LE(0, 46)
  bmp.writeUInt32LE(0, 50)

  if (pixelFormat === 'bgra8' && stride === rowBytes) {
    pixels.copy(bmp, headerSize, 0, pixelBytes)
    return bmp
  }

  for (let y = 0; y < height; y += 1) {
    const srcOffset = y * stride
    const dstOffset = headerSize + y * rowBytes
    if (pixelFormat === 'bgra8') {
      pixels.copy(bmp, dstOffset, srcOffset, srcOffset + rowBytes)
    } else {
      for (let x = 0; x < rowBytes; x += 4) {
        bmp[dstOffset + x] = pixels[srcOffset + x + 2]!
        bmp[dstOffset + x + 1] = pixels[srcOffset + x + 1]!
        bmp[dstOffset + x + 2] = pixels[srcOffset + x]!
        bmp[dstOffset + x + 3] = pixels[srcOffset + x + 3]!
      }
    }
  }
  return bmp
}

function packBgraBitmap(
  pixels: Buffer,
  width: number,
  height: number,
  stride: number,
  pixelFormat: 'bgra8' | 'rgba8'
): Buffer {
  const rowBytes = width * 4
  const expectedBytes = rowBytes * height
  if (pixelFormat === 'bgra8' && stride === rowBytes && pixels.length === expectedBytes) {
    return pixels
  }
  const packed = Buffer.allocUnsafe(expectedBytes)
  for (let y = 0; y < height; y += 1) {
    const srcOffset = y * stride
    const dstOffset = y * rowBytes
    if (pixelFormat === 'bgra8') {
      pixels.copy(packed, dstOffset, srcOffset, srcOffset + rowBytes)
    } else {
      for (let x = 0; x < rowBytes; x += 4) {
        packed[dstOffset + x] = pixels[srcOffset + x + 2]!
        packed[dstOffset + x + 1] = pixels[srcOffset + x + 1]!
        packed[dstOffset + x + 2] = pixels[srcOffset + x]!
        packed[dstOffset + x + 3] = pixels[srcOffset + x + 3]!
      }
    }
  }
  return packed
}

export interface ScreenshotFrozenSource {
  display: NativeScreenshotDisplay
  resource: NativeScreenshotCaptureResult
}

export interface ScreenshotComposeEffects {
  border?: boolean
  shadow?: boolean
  cornerRadius?: number
}

export type ScreenshotAccessibilityFallback =
  | 'permission-denied'
  | 'timeout'
  | 'unsupported'
  | 'unverified-window'

export interface ScreenshotNativeSelectionCandidate {
  kind: 'window' | 'ui-element'
  bounds: ScreenshotGlobalDipRect
  generation: string
  targetId: string
  /** Bounded AX role of a UI element; never an identifier from another process. */
  role?: string
}

export interface ScreenshotNativeHitResult {
  /** The native chain, deepest first: the resolved UI element (if any), then its window. */
  candidates: ScreenshotNativeSelectionCandidate[]
  /** Present when a UI element was requested but the native layer fell back to the window. */
  fallback?: ScreenshotAccessibilityFallback
}

export interface ScreenshotFramesRequest {
  target: ProtocolCaptureTarget
  cursor?: 'hidden' | 'system'
  framesPerSecond?: number
  maxFrameBytes?: number
  initialWindow?: number
  signal?: AbortSignal
}

export interface ScreenshotFrameOutput {
  width: number
  height: number
  stride: number
  pixelFormat: 'bgra8-premultiplied'
  globalRect: ScreenshotGlobalDipRect
  timestampUnixMs: number
  droppedSourceFrames: number
  frameParts: AttachmentPart[]
}

function createCodedError(message: string, code: string): CodedError {
  const error = new Error(message) as CodedError
  error.code = code
  return error
}

function toCodedError(error: unknown, fallbackCode: string): CodedError {
  if (error instanceof Error) {
    const coded = error as CodedError
    if (!coded.code) coded.code = fallbackCode
    return coded
  }
  return createCodedError('Native screenshot operation failed', fallbackCode)
}

function protocolError(): CodedError {
  return createCodedError(
    'Native screenshot protocol response is invalid',
    'ERR_NATIVE_SCREENSHOT_PROTOCOL'
  )
}

function requireRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw protocolError()
  return value as Record<string, unknown>
}

function requireString(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) throw protocolError()
  return value
}

function requireBoolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw protocolError()
  return value
}

function requireSafeInteger(value: unknown, allowZero = true): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < (allowZero ? 0 : 1)) {
    throw protocolError()
  }
  return value
}

function requireArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw protocolError()
  return value
}

function parseWithGeometry<T>(parse: () => T): T {
  try {
    return parse()
  } catch {
    throw protocolError()
  }
}

function parsePermission(value: unknown): PermissionStatus {
  if (
    value === 'granted' ||
    value === 'denied' ||
    value === 'restricted' ||
    value === 'unknown' ||
    value === 'unsupported'
  ) {
    return value
  }
  throw protocolError()
}

function parseAccessibility(value: unknown): AccessibilityStatus {
  if (value === 'timeout') return value
  return parsePermission(value)
}

function parseProbe(value: unknown): ProtocolProbe {
  const record = requireRecord(value)
  return {
    platform: requireString(record.platform),
    engine: requireString(record.engine),
    screenRecording: parsePermission(record.screenRecording),
    accessibility: parseAccessibility(record.accessibility),
    features: requireArray(record.features).map(requireString)
  }
}

function parseDisplay(value: unknown): ProtocolDisplay {
  const record = requireRecord(value)
  return {
    id: requireString(record.id),
    nativeId: requireString(record.nativeId),
    name: requireString(record.name),
    globalFrame: parseWithGeometry(() => parseScreenshotGlobalDipRect(record.globalFrame)),
    pixelSize: parseWithGeometry(() => parseScreenshotPixelSize(record.pixelSize)),
    scale: parseWithGeometry(() => parseScreenshotAxisScale(record.scale)),
    rotation: parseWithGeometry(() => parseScreenshotRotation(record.rotation)),
    isPrimary: requireBoolean(record.isPrimary)
  }
}

function parseContentSnapshot(value: unknown): ProtocolContentSnapshot {
  const record = requireRecord(value)
  if (record.coordinateSpace !== 'global-dip-v1') throw protocolError()
  return {
    generation: requireString(record.generation),
    coordinateSpace: record.coordinateSpace,
    capturedAtUnixMs: requireSafeInteger(record.capturedAtUnixMs),
    displays: requireArray(record.displays).map(parseDisplay),
    windows: requireArray(record.windows),
    accessibility: parseAccessibility(record.accessibility)
  }
}

function parseHitTest(value: unknown): ProtocolHitTestResult {
  const record = requireRecord(value)
  return {
    generation: requireString(record.generation),
    point: parseWithGeometry(() => parseScreenshotGlobalDipPoint(record.point)),
    candidates: requireArray(record.candidates),
    ...(record.accessibilityFallback === undefined
      ? {}
      : { accessibilityFallback: requireString(record.accessibilityFallback) })
  }
}

function parseAttachmentPart(value: unknown): AttachmentPart {
  const record = requireRecord(value)
  return {
    attachmentId: requireString(record.attachmentId),
    offset: requireSafeInteger(record.offset),
    byteLength: requireSafeInteger(record.byteLength, false)
  }
}

function parseCaptureOutput(value: unknown): ProtocolCaptureOutput {
  const record = requireRecord(value)
  if (
    record.targetKind !== 'display' &&
    record.targetKind !== 'window' &&
    record.targetKind !== 'region' &&
    record.targetKind !== 'ui-element'
  ) {
    throw protocolError()
  }
  if (record.mimeType !== 'image/png' && record.mimeType !== 'application/octet-stream') {
    throw protocolError()
  }
  const pixelFormat =
    record.pixelFormat === 'bgra8' || record.pixelFormat === 'rgba8'
      ? record.pixelFormat
      : undefined
  return {
    generation: requireString(record.generation),
    targetKind: record.targetKind,
    mimeType: record.mimeType,
    width: requireSafeInteger(record.width, false),
    height: requireSafeInteger(record.height, false),
    outputScale: parseWithGeometry(() => parseScreenshotAxisScale(record.outputScale)),
    globalRect: parseWithGeometry(() => parseScreenshotGlobalDipRect(record.globalRect)),
    byteLength: requireSafeInteger(record.byteLength, true),
    imageParts: requireArray(record.imageParts).map(parseAttachmentPart),
    ...(typeof record.frameId === 'string' && record.frameId.length > 0
      ? { frameId: record.frameId }
      : {}),
    ...(typeof record.sessionId === 'string' && record.sessionId.length > 0
      ? { sessionId: record.sessionId }
      : {}),
    ...(typeof record.stride === 'number' &&
    Number.isSafeInteger(record.stride) &&
    record.stride > 0
      ? { stride: record.stride }
      : {}),
    ...(pixelFormat ? { pixelFormat } : {})
  }
}

function findCapability(snapshot: NativeTransportSnapshot): NativeCapabilityDescriptor | null {
  return snapshot.capabilities.find((capability) => capability.id === SCREENSHOT_CAPABILITY) ?? null
}

function unavailableReason(snapshot: NativeTransportSnapshot): string {
  if (snapshot.conflicts.includes(SCREENSHOT_CAPABILITY)) return 'capability-conflict'
  for (const carrier of snapshot.carriers) {
    const descriptor = carrier.snapshot?.capabilities.find(
      (item) => item.id === SCREENSHOT_CAPABILITY
    )
    if (descriptor?.reason) return descriptor.reason
  }
  return 'capability-unavailable'
}

function containsPoint(rect: ScreenshotGlobalDipRect, point: ScreenshotGlobalDipPoint): boolean {
  return (
    point.x >= rect.x &&
    point.x < rect.x + rect.width &&
    point.y >= rect.y &&
    point.y < rect.y + rect.height
  )
}

function intersects(left: ScreenshotGlobalDipRect, right: ScreenshotGlobalDipRect): boolean {
  return (
    Math.max(left.x, right.x) < Math.min(left.x + left.width, right.x + right.width) &&
    Math.max(left.y, right.y) < Math.min(left.y + left.height, right.y + right.height)
  )
}

function publicDisplayId(display: ProtocolDisplay): string {
  const digest = createHash('sha256').update(display.nativeId).digest('hex').slice(0, 24)
  return `display:public:${digest}`
}

function toPublicDisplay(display: ProtocolDisplay): NativeScreenshotDisplay {
  return {
    id: publicDisplayId(display),
    name: display.name,
    friendlyName: display.name,
    x: display.globalFrame.x,
    y: display.globalFrame.y,
    width: display.globalFrame.width,
    height: display.globalFrame.height,
    scaleFactor: Math.max(display.scale.x, display.scale.y),
    rotation: display.rotation,
    isPrimary: display.isPrimary
  }
}

function assembleImage(
  output: ProtocolCaptureOutput,
  result: Pick<NativeResult<unknown>, 'attachments' | 'attachmentDescriptors'>
): Buffer {
  if (
    output.imageParts.length === 0 ||
    result.attachments.length !== result.attachmentDescriptors.length ||
    result.attachments.length !== output.imageParts.length
  ) {
    throw protocolError()
  }

  const attachments = new Map<string, Buffer>()
  for (const [position, descriptor] of result.attachmentDescriptors.entries()) {
    const buffer = result.attachments[position]
    const mediaTypeValid = descriptor.mediaType === output.mimeType
    const purposeValid =
      output.mimeType === 'application/octet-stream'
        ? descriptor.purpose === 'screenshot-raw-image' || descriptor.purpose === 'screenshot-image'
        : descriptor.purpose === 'screenshot-image'
    if (
      descriptor.index !== position ||
      descriptor.byteLength !== buffer.length ||
      !mediaTypeValid ||
      !purposeValid ||
      attachments.has(descriptor.id)
    ) {
      throw protocolError()
    }
    attachments.set(descriptor.id, buffer)
  }

  let expectedOffset = 0
  const chunks: Buffer[] = []
  for (const part of output.imageParts) {
    const chunk = attachments.get(part.attachmentId)
    if (!chunk || part.offset !== expectedOffset || part.byteLength !== chunk.length) {
      throw protocolError()
    }
    chunks.push(chunk)
    expectedOffset += chunk.length
  }
  if (expectedOffset !== output.byteLength) throw protocolError()
  return Buffer.concat(chunks, output.byteLength)
}

export class NativeScreenshotService {
  private readonly transport: NativeTransport
  private support: NativeScreenshotSupport = {
    supported: false,
    platform: process.platform,
    reason: 'protocol-not-initialized'
  }
  private descriptor: NativeCapabilityDescriptor | null = null
  private probe: ProtocolProbe | null = null
  private content: ProtocolContentSnapshot | null = null
  private tempNamespaceRegistered = false
  private readonly cachedFramesByUrl = new Map<string, CachedNativeFrameMeta>()

  constructor(transport: NativeTransport) {
    this.transport = transport
  }

  private hasOperation(name: string): boolean {
    return Boolean(this.descriptor?.operations?.some((operation) => operation.name === name))
  }

  hasRawSessionCache(): boolean {
    return this.hasOperation('crop_cached') && this.hasOperation('release_session')
  }

  async initialize(snapshot: NativeTransportSnapshot): Promise<void> {
    this.descriptor = findCapability(snapshot)
    if (!this.descriptor || snapshot.conflicts.includes(SCREENSHOT_CAPABILITY)) {
      this.support = {
        supported: false,
        platform: process.platform,
        engine: this.descriptor?.engine,
        reason: unavailableReason(snapshot)
      }
      return
    }

    try {
      const probeResult = await this.transport.invoke<Record<string, never>, unknown>(
        SCREENSHOT_CAPABILITY,
        'probe',
        {}
      )
      this.probe = parseProbe(probeResult.value)
      this.support = {
        supported: true,
        platform: this.probe.platform,
        engine: this.probe.engine,
        ...(this.probe.screenRecording === 'granted'
          ? {}
          : { reason: `screen-recording-${this.probe.screenRecording}` })
      }
      await this.refresh()
    } catch (error) {
      const coded = toCodedError(error, 'ERR_NATIVE_SCREENSHOT_INITIALIZATION_FAILED')
      this.content = null
      this.support = {
        supported: false,
        platform: process.platform,
        engine: this.descriptor.engine,
        reason: coded.code ?? 'ERR_NATIVE_SCREENSHOT_INITIALIZATION_FAILED'
      }
      screenshotLog.warn('Native screenshot protocol initialization failed', {
        meta: { platform: process.platform, errorCode: coded.code ?? null }
      })
    }
  }

  getSupport(): NativeScreenshotSupport {
    return { ...this.support }
  }

  getFeatures(): string[] {
    return [...new Set([...(this.descriptor?.features ?? []), ...(this.probe?.features ?? [])])]
  }

  listDisplays(): NativeScreenshotDisplay[] {
    return this.content?.displays.map(toPublicDisplay) ?? []
  }

  async refresh(): Promise<ProtocolContentSnapshot> {
    this.ensureAvailable()
    const result = await this.transport.invoke<
      {
        includeWindowTitles: boolean
        self: { processIds: number[]; bundleIds: string[]; nativeWindowIds: string[] }
      },
      unknown
    >(SCREENSHOT_CAPABILITY, 'refresh', {
      includeWindowTitles: false,
      self: collectScreenshotSelfContext()
    })
    this.content = parseContentSnapshot(result.value)
    return this.content
  }

  async hitTest(
    point: ScreenshotGlobalDipPoint,
    options: {
      granularity?: 'window' | 'ui-element'
      includePanels?: boolean
      maxCandidates?: number
    } = {}
  ): Promise<ProtocolHitTestResult> {
    const content = this.content ?? (await this.refresh())
    return await this.hitTestGeneration(content, point, options)
  }

  async hitTestCandidates(
    point: ScreenshotGlobalDipPoint,
    granularity: 'window' | 'ui-element'
  ): Promise<ScreenshotNativeHitResult> {
    const result = await this.hitTest(point, {
      granularity,
      includePanels: false,
      maxCandidates: 1
    })
    const fallback: ScreenshotAccessibilityFallback | undefined =
      result.accessibilityFallback === undefined
        ? undefined
        : result.accessibilityFallback === 'permission-denied' ||
            result.accessibilityFallback === 'timeout' ||
            result.accessibilityFallback === 'unverified-window'
          ? result.accessibilityFallback
          : 'unsupported'
    const candidate = result.candidates[0]
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
      return { candidates: [], fallback }
    }
    const record = candidate as Record<string, unknown>
    const windowRecord = requireRecord(record.window)
    if (windowRecord.capturable !== true) return { candidates: [], fallback }
    const window: ScreenshotNativeSelectionCandidate = {
      kind: 'window',
      bounds: parseWithGeometry(() => parseScreenshotGlobalDipRect(windowRecord.globalFrame)),
      generation: result.generation,
      targetId: requireString(windowRecord.id)
    }
    if (granularity !== 'ui-element' || record.element === undefined) {
      return { candidates: [window], fallback }
    }
    const elementRecord = requireRecord(record.element)
    const role = typeof elementRecord.role === 'string' ? elementRecord.role : undefined
    return {
      candidates: [
        {
          kind: 'ui-element',
          bounds: parseWithGeometry(() => parseScreenshotGlobalDipRect(elementRecord.globalFrame)),
          generation: result.generation,
          targetId: requireString(elementRecord.id),
          ...(role && AX_ROLE_PATTERN.test(role) ? { role } : {})
        },
        window
      ],
      fallback
    }
  }
  async hitTestCandidate(
    point: ScreenshotGlobalDipPoint,
    granularity: 'window' | 'ui-element'
  ): Promise<ScreenshotNativeSelectionCandidate | null> {
    const result = await this.hitTestCandidates(point, granularity)
    return result.candidates[0] ?? null
  }

  async captureCandidate(
    candidate: ScreenshotNativeSelectionCandidate
  ): Promise<NativeScreenshotCaptureResult> {
    this.ensureAvailable()
    const content = this.content
    if (!content || content.generation !== candidate.generation) {
      throw createCodedError(
        'Screenshot selection generation is stale',
        'NATIVE_SCREENSHOT_STALE_GENERATION'
      )
    }
    const target: ProtocolCaptureTarget =
      candidate.kind === 'ui-element'
        ? {
            kind: 'ui-element',
            generation: candidate.generation,
            elementId: candidate.targetId
          }
        : {
            kind: 'window',
            generation: candidate.generation,
            windowId: candidate.targetId
          }
    const nativeResult = await this.transport.invoke<
      {
        target: ProtocolCaptureTarget
        cursor: 'hidden'
        output: { format: 'png'; scale: 'native-max' }
      },
      unknown
    >(SCREENSHOT_CAPABILITY, 'capture', {
      target,
      cursor: 'hidden',
      output: { format: 'png', scale: 'native-max' }
    })
    const output = parseCaptureOutput(nativeResult.value)
    if (output.generation !== candidate.generation) throw protocolError()
    return await this.storeCapture(
      output,
      nativeResult.meta.durationMs,
      assembleImage(output, nativeResult),
      this.displayForRect(content, output.globalRect),
      false
    )
  }

  async composeFrozenRegion(
    sources: ScreenshotFrozenSource[],
    region: ScreenshotGlobalDipRect,
    effects: ScreenshotComposeEffects = {}
  ): Promise<NativeScreenshotCaptureResult> {
    for (const source of sources) {
      if (source.resource.displayId !== source.display.id) {
        throw createCodedError(
          'Frozen screenshot source is invalid',
          'ERR_NATIVE_SCREENSHOT_RESOURCE_INVALID'
        )
      }
    }
    return await this.composeResources(
      sources.map(({ display, resource }) => ({
        globalRect: { x: display.x, y: display.y, width: display.width, height: display.height },
        resource
      })),
      region,
      effects,
      'frozen-display'
    )
  }

  /**
   * Applies border/shadow/corner effects to one managed capture through the same Rust compose
   * path frozen regions use. A capture without effects is returned unchanged.
   */
  async applyEffects(
    resource: NativeScreenshotCaptureResult,
    effects: ScreenshotComposeEffects
  ): Promise<NativeScreenshotCaptureResult> {
    if (!effects.border && !effects.shadow && !((effects.cornerRadius ?? 0) > 0)) return resource
    const scale = resource.scaleFactor > 0 ? resource.scaleFactor : 1
    const globalRect = {
      x: resource.x,
      y: resource.y,
      width: resource.width / scale,
      height: resource.height / scale
    }
    return await this.composeResources(
      [{ globalRect, resource }],
      globalRect,
      effects,
      'edited-capture'
    )
  }

  private async composeResources(
    sources: Array<{
      globalRect: ScreenshotGlobalDipRect
      resource: NativeScreenshotCaptureResult
    }>,
    region: ScreenshotGlobalDipRect,
    effects: ScreenshotComposeEffects,
    purpose: 'frozen-display' | 'edited-capture'
  ): Promise<NativeScreenshotCaptureResult> {
    const startedAt = performance.now()
    try {
      this.ensureAvailable()
      if (!this.getFeatures().includes('frozen-compose')) {
        throw createCodedError(
          'Frozen screenshot composition is unavailable',
          'ERR_NATIVE_SCREENSHOT_COMPOSE_UNAVAILABLE'
        )
      }
      const content = this.content
      if (!content) {
        throw createCodedError(
          'Screenshot content snapshot is unavailable',
          'ERR_NATIVE_SCREENSHOT_UNAVAILABLE'
        )
      }
      const rect = parseWithGeometry(() => parseScreenshotGlobalDipRect(region))
      const relevantSources = sources.filter(({ globalRect }) => intersects(globalRect, rect))
      if (relevantSources.length === 0 || relevantSources.length > 32) {
        throw createCodedError(
          'Screenshot compose sources do not cover the selection',
          'ERR_NATIVE_SCREENSHOT_INVALID_REGION'
        )
      }

      const cachedFrameSources =
        purpose === 'frozen-display' && this.hasOperation('crop_cached')
          ? relevantSources
              .map((source) => ({
                globalRect: source.globalRect,
                cached: this.cachedFramesByUrl.get(source.resource.tfileUrl)
              }))
              .filter(
                (
                  entry
                ): entry is {
                  globalRect: ScreenshotGlobalDipRect
                  cached: CachedNativeFrameMeta
                } => Boolean(entry.cached)
              )
          : []

      if (cachedFrameSources.length === relevantSources.length && cachedFrameSources.length > 0) {
        const sessionId = cachedFrameSources[0]!.cached.sessionId
        const nativeResult = await this.transport.invoke<
          {
            sessionId?: string
            generation: string
            rect: ScreenshotGlobalDipRect
            sources: Array<{ frameId: string; globalRect: ScreenshotGlobalDipRect }>
            effects: { border: boolean; shadow: boolean; cornerRadius: number }
            output: { format: 'png'; compression: 'fast' }
          },
          unknown
        >(SCREENSHOT_CAPABILITY, 'crop_cached', {
          sessionId,
          generation: content.generation,
          rect,
          sources: cachedFrameSources.map(({ cached, globalRect }) => ({
            frameId: cached.frameId,
            globalRect
          })),
          effects: {
            border: effects.border === true,
            shadow: effects.shadow === true,
            cornerRadius:
              Number.isFinite(effects.cornerRadius) && (effects.cornerRadius ?? 0) > 0
                ? Math.min(128, effects.cornerRadius!)
                : 0
          },
          output: { format: 'png', compression: 'fast' }
        })
        const output = parseCaptureOutput(nativeResult.value)
        if (output.generation !== content.generation || output.targetKind !== 'region') {
          throw protocolError()
        }
        const imageBuffer = assembleImage(output, nativeResult)
        const stored = await this.storeCapture(
          output,
          nativeResult.meta.durationMs,
          imageBuffer,
          this.displayForRect(content, rect),
          false
        )
        return stored
      }

      const attachments: Array<{
        id: string
        data: Buffer
        mediaType: string
        purpose: string
      }> = []
      const composeSources: Array<{
        globalRect: ScreenshotGlobalDipRect
        imageParts: AttachmentPart[]
      }> = []
      let packetBytes = 0
      for (const [sourceIndex, source] of relevantSources.entries()) {
        if (
          source.resource.mimeType !== 'image/png' ||
          source.resource.width <= 0 ||
          source.resource.height <= 0
        ) {
          throw createCodedError(
            'Screenshot compose source is invalid',
            'ERR_NATIVE_SCREENSHOT_RESOURCE_INVALID'
          )
        }
        const bytes = await this.readCaptureResource(source.resource.tfileUrl)
        packetBytes += bytes.length
        if (packetBytes > MAX_COMPOSE_PACKET_BYTES) {
          throw createCodedError(
            'Screenshot compose sources exceed the attachment budget',
            'ERR_NATIVE_SCREENSHOT_OUTPUT_TOO_LARGE'
          )
        }
        const imageParts: AttachmentPart[] = []
        for (let offset = 0, partIndex = 0; offset < bytes.length; partIndex += 1) {
          const end = Math.min(bytes.length, offset + MAX_COMPOSE_ATTACHMENT_BYTES)
          const id = `source:${sourceIndex}:${partIndex}`
          const data = bytes.subarray(offset, end)
          imageParts.push({ attachmentId: id, offset, byteLength: data.length })
          attachments.push({ id, data, mediaType: 'image/png', purpose })
          offset = end
        }
        composeSources.push({ globalRect: source.globalRect, imageParts })
      }

      const nativeResult = await this.transport.invoke<
        {
          generation: string
          rect: ScreenshotGlobalDipRect
          sources: typeof composeSources
          effects: { border: boolean; shadow: boolean; cornerRadius: number }
        },
        unknown
      >(
        SCREENSHOT_CAPABILITY,
        'compose',
        {
          generation: content.generation,
          rect,
          sources: composeSources,
          effects: {
            border: effects.border === true,
            shadow: effects.shadow === true,
            cornerRadius:
              Number.isFinite(effects.cornerRadius) && (effects.cornerRadius ?? 0) > 0
                ? Math.min(128, effects.cornerRadius!)
                : 0
          }
        },
        { attachments }
      )
      const output = parseCaptureOutput(nativeResult.value)
      if (output.generation !== content.generation || output.targetKind !== 'region') {
        throw protocolError()
      }
      const imageBuffer = assembleImage(output, nativeResult)
      const stored = await this.storeCapture(
        output,
        nativeResult.meta.durationMs,
        imageBuffer,
        this.displayForRect(content, rect),
        false
      )
      screenshotLog.info('Native screenshot composition completed', {
        meta: {
          platform: process.platform,
          purpose,
          width: stored.width,
          height: stored.height,
          durationMs: Math.round(performance.now() - startedAt)
        }
      })
      return stored
    } catch (error) {
      const coded = toCodedError(error, 'ERR_NATIVE_SCREENSHOT_COMPOSE_FAILED')
      screenshotLog.warn('Native screenshot composition failed', {
        meta: {
          platform: process.platform,
          purpose,
          durationMs: Math.round(performance.now() - startedAt),
          errorCode: coded.code ?? null
        }
      })
      throw coded
    }
  }

  /**
   * Short-lived capability URL through which the screenshot overlay may read a managed capture
   * back into a canvas. Only screenshot-namespace resources qualify.
   */
  async grantCaptureReadback(tfileUrl: string): Promise<string> {
    return issueTfileReadbackGrant(await this.resolveCaptureResourcePath(tfileUrl)).tfileUrl
  }

  /**
   * Promotes an overlay-rendered PNG of an edited capture into the managed screenshot namespace.
   * The PNG must decode to exactly the edited source's pixel size; it inherits the source's
   * desktop placement metadata.
   */
  async storeEditedCapture(
    source: NativeScreenshotCaptureResult,
    png: Uint8Array
  ): Promise<NativeScreenshotCaptureResult> {
    const buffer = Buffer.from(png.buffer, png.byteOffset, png.byteLength)
    if (
      buffer.length < PNG_SIGNATURE.length ||
      buffer.length > MAX_COMPOSE_PACKET_BYTES ||
      !buffer.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
    ) {
      throw createCodedError('Edited screenshot is invalid', 'ERR_NATIVE_SCREENSHOT_EDIT_INVALID')
    }
    const image = nativeImage.createFromBuffer(buffer)
    const size = image.getSize()
    if (image.isEmpty() || size.width !== source.width || size.height !== source.height) {
      throw createCodedError(
        'Edited screenshot does not match its source',
        'ERR_NATIVE_SCREENSHOT_EDIT_INVALID'
      )
    }
    this.ensureTempNamespace()
    const stored = await tempFileService.createFile({
      namespace: SCREENSHOT_NAMESPACE,
      ext: 'png',
      buffer,
      prefix: 'screenshot-edit'
    })
    return {
      ...source,
      tfileUrl: toTfileUrl(stored.path),
      durationMs: 0,
      sizeBytes: stored.sizeBytes,
      wroteClipboard: false
    }
  }

  /**
   * Captures a set of displays with a SINGLE hoisted `refresh()` and parallel `Promise.all`
   * captures. When the native addon supports raw session caching (`crop_cached` + `release_session`),
   * requests raw BGRA frames without PNG encoding and writes an uncompressed 32-bit BGRA BMP
   * container (<1 ms) for instant overlay rendering.
   */
  async captureDisplaysBatch(
    displays: readonly NativeScreenshotDisplay[],
    options: { sessionId?: string; cursor?: 'hidden' | 'system' } = {}
  ): Promise<Map<string, NativeScreenshotCaptureResult>> {
    this.ensureAvailable()
    const content = await this.refresh()
    const useRawCache = Boolean(options.sessionId && this.hasRawSessionCache())
    const cursor = options.cursor === 'system' ? 'system' : 'hidden'

    const entries = await Promise.all(
      displays.map(async (display): Promise<[string, NativeScreenshotCaptureResult]> => {
        const resolved = await this.resolveTarget(
          { target: 'display', displayId: display.id, writeClipboard: false },
          content
        )
        const outputSpec = useRawCache
          ? {
              format: 'bgra' as const,
              scale: 'native-max' as const,
              cacheSessionId: options.sessionId,
              returnPixels: true
            }
          : { format: 'png' as const, scale: 'native-max' as const }

        const nativeResult = await this.transport.invoke<
          {
            target: ProtocolCaptureTarget
            cursor: 'hidden' | 'system'
            output: typeof outputSpec
          },
          unknown
        >(SCREENSHOT_CAPABILITY, 'capture', {
          target: resolved.target,
          cursor,
          output: outputSpec
        })
        const output = parseCaptureOutput(nativeResult.value)
        if (output.generation !== content.generation) throw protocolError()
        const rawBytes = assembleImage(output, nativeResult)
        const stored = await this.storeCapture(
          output,
          nativeResult.meta.durationMs,
          rawBytes,
          resolved.display,
          false,
          options.sessionId
        )
        return [display.id, stored]
      })
    )
    return new Map(entries)
  }

  /**
   * Zero-PNG clipboard copy: crops the frozen region directly in Rust's raw BGRA session frame
   * cache via `crop_cached` (`output.format = 'bgra'`) and writes the raw bitmap directly to the
   * OS clipboard via `nativeImage.createFromBitmap`. Returns `null` when raw cache is unavailable
   * so callers fall back cleanly to the standard PNG compose path.
   */
  async copyFrozenRegionDirectToClipboard(
    sources: ScreenshotFrozenSource[],
    region: ScreenshotGlobalDipRect,
    effects: ScreenshotComposeEffects = {}
  ): Promise<boolean | null> {
    if (!this.hasOperation('crop_cached') || typeof nativeImage.createFromBitmap !== 'function') {
      return null
    }
    this.ensureAvailable()
    const content = this.content
    if (!content) return null
    const rect = parseWithGeometry(() => parseScreenshotGlobalDipRect(region))
    const relevant = sources
      .map(({ display, resource }) => ({
        globalRect: { x: display.x, y: display.y, width: display.width, height: display.height },
        cached: this.cachedFramesByUrl.get(resource.tfileUrl)
      }))
      .filter(({ globalRect }) => intersects(globalRect, rect))

    if (relevant.length === 0 || relevant.some((item) => !item.cached)) {
      return null
    }

    const sessionId = relevant[0]!.cached!.sessionId
    const nativeResult = await this.transport.invoke<
      {
        sessionId?: string
        generation: string
        rect: ScreenshotGlobalDipRect
        sources: Array<{ frameId: string; globalRect: ScreenshotGlobalDipRect }>
        effects: { border: boolean; shadow: boolean; cornerRadius: number }
        output: { format: 'bgra' }
      },
      unknown
    >(SCREENSHOT_CAPABILITY, 'crop_cached', {
      sessionId,
      generation: content.generation,
      rect,
      sources: relevant.map(({ cached, globalRect }) => ({
        frameId: cached!.frameId,
        globalRect
      })),
      effects: {
        border: effects.border === true,
        shadow: effects.shadow === true,
        cornerRadius:
          Number.isFinite(effects.cornerRadius) && (effects.cornerRadius ?? 0) > 0
            ? Math.min(128, effects.cornerRadius!)
            : 0
      },
      output: { format: 'bgra' }
    })

    const output = parseCaptureOutput(nativeResult.value)
    if (output.generation !== content.generation) throw protocolError()
    const rawBytes = assembleImage(output, nativeResult)
    const pixelFormat = output.pixelFormat ?? 'bgra8'
    const stride = output.stride ?? output.width * 4
    const bgra = packBgraBitmap(rawBytes, output.width, output.height, stride, pixelFormat)
    const scaleFactor = Math.max(output.outputScale.x, output.outputScale.y)
    return this.writeClipboardBitmap(bgra, {
      width: output.width,
      height: output.height,
      scaleFactor: scaleFactor > 0 ? scaleFactor : 1
    })
  }

  async releaseNativeSession(sessionId: string): Promise<void> {
    for (const [url, meta] of this.cachedFramesByUrl.entries()) {
      if (meta.sessionId === sessionId) {
        this.cachedFramesByUrl.delete(url)
      }
    }
    if (!this.hasOperation('release_session') || !this.descriptor || !this.support.supported) {
      return
    }
    try {
      await this.transport.invoke(SCREENSHOT_CAPABILITY, 'release_session', { sessionId })
    } catch {
      // Best-effort cleanup; bounded native LRU also evicts old frames automatically.
    }
  }

  async capture(
    request: NativeScreenshotCaptureRequest = {}
  ): Promise<NativeScreenshotCaptureResult> {
    this.ensureAvailable()
    if (Object.prototype.hasOwnProperty.call(request, 'output')) {
      throw createCodedError(
        'Screenshot output selection is unavailable; captures always return a tfile resource',
        'ERR_NATIVE_SCREENSHOT_OUTPUT_UNSUPPORTED'
      )
    }

    const startedAt = performance.now()
    try {
      const content = await this.refresh()
      const resolved = await this.resolveTarget(request, content)
      const nativeResult = await this.transport.invoke<
        {
          target: ProtocolCaptureTarget
          cursor: 'hidden' | 'system'
          output: { format: 'png'; scale: 'native-max' }
        },
        unknown
      >(SCREENSHOT_CAPABILITY, 'capture', {
        target: resolved.target,
        cursor: request.cursor === 'system' ? 'system' : 'hidden',
        output: { format: 'png', scale: 'native-max' }
      })
      const output = parseCaptureOutput(nativeResult.value)
      if (output.generation !== content.generation) throw protocolError()
      const imageBuffer = assembleImage(output, nativeResult)
      const wroteClipboard =
        request.writeClipboard === true ? this.writeClipboardImage(imageBuffer) : false
      const result = await this.storeCapture(
        output,
        nativeResult.meta.durationMs,
        imageBuffer,
        resolved.display,
        wroteClipboard
      )

      screenshotLog.info('Native screenshot captured', {
        meta: {
          platform: process.platform,
          width: result.width,
          height: result.height,
          durationMs: Math.round(performance.now() - startedAt),
          wroteClipboard
        }
      })
      return result
    } catch (error) {
      const coded = toCodedError(error, 'ERR_NATIVE_SCREENSHOT_CAPTURE_FAILED')
      screenshotLog.warn('Native screenshot capture failed', {
        meta: {
          platform: process.platform,
          durationMs: Math.round(performance.now() - startedAt),
          errorCode: coded.code ?? null
        }
      })
      throw coded
    }
  }

  async openFrames(request: ScreenshotFramesRequest): Promise<NativeStream<ScreenshotFrameOutput>> {
    this.ensureAvailable()
    const content = this.content
    if (!content) {
      throw createCodedError(
        'Screenshot content snapshot is unavailable',
        'ERR_NATIVE_SCREENSHOT_UNAVAILABLE'
      )
    }
    if (request.target.generation !== content.generation) {
      throw createCodedError('Screenshot generation is stale', 'NATIVE_SCREENSHOT_STALE_GENERATION')
    }
    return this.transport.openStream(
      SCREENSHOT_CAPABILITY,
      'frames',
      {
        target: request.target,
        cursor: request.cursor ?? 'hidden',
        framesPerSecond: request.framesPerSecond ?? 15,
        pixelFormat: 'bgra8-premultiplied',
        maxFrameBytes: request.maxFrameBytes ?? DEFAULT_FRAME_BYTES
      },
      {
        initialWindow: request.initialWindow,
        signal: request.signal
      }
    )
  }

  private async hitTestGeneration(
    content: ProtocolContentSnapshot,
    point: ScreenshotGlobalDipPoint,
    options: {
      granularity?: 'window' | 'ui-element'
      includePanels?: boolean
      maxCandidates?: number
    }
  ): Promise<ProtocolHitTestResult> {
    const parsedPoint = parseWithGeometry(() => parseScreenshotGlobalDipPoint(point))
    const result = await this.transport.invoke(SCREENSHOT_CAPABILITY, 'hit_test', {
      generation: content.generation,
      point: parsedPoint,
      granularity: options.granularity ?? 'window',
      includePanels: options.includePanels ?? false,
      maxCandidates: options.maxCandidates ?? 16
    })
    const hit = parseHitTest(result.value)
    if (hit.generation !== content.generation) throw protocolError()
    return hit
  }

  private async resolveTarget(
    request: NativeScreenshotCaptureRequest,
    content: ProtocolContentSnapshot
  ): Promise<{ target: ProtocolCaptureTarget; display: ProtocolDisplay | null }> {
    const target = request.target ?? 'cursor-display'
    if (target === 'region') {
      if (!request.region) {
        throw createCodedError('Capture region is required', 'ERR_NATIVE_SCREENSHOT_INVALID_REGION')
      }
      const rect = parseWithGeometry(() => parseScreenshotGlobalDipRect(request.region))
      return {
        target: { kind: 'region', generation: content.generation, rect },
        display: this.displayForRect(content, rect)
      }
    }

    if (target === 'display') {
      const display = request.displayId
        ? content.displays.find(
            (item) =>
              publicDisplayId(item) === request.displayId ||
              item.id === request.displayId ||
              item.nativeId === request.displayId
          )
        : content.displays.find((item) => item.isPrimary)
      if (!display) {
        throw createCodedError(
          'Screenshot display is unavailable',
          'ERR_NATIVE_SCREENSHOT_DISPLAY_NOT_FOUND'
        )
      }
      return {
        target: {
          kind: 'display',
          generation: content.generation,
          displayId: display.id
        },
        display
      }
    }

    const point = parseWithGeometry(() =>
      parseScreenshotGlobalDipPoint(request.cursorPoint ?? screen.getCursorScreenPoint())
    )
    await this.hitTestGeneration(content, point, {
      granularity: 'window',
      includePanels: false,
      maxCandidates: 1
    })
    const display = content.displays.find((item) => containsPoint(item.globalFrame, point))
    if (!display) {
      throw createCodedError(
        'Cursor is outside the captured display topology',
        'ERR_NATIVE_SCREENSHOT_DISPLAY_NOT_FOUND'
      )
    }
    return {
      target: {
        kind: 'display',
        generation: content.generation,
        displayId: display.id
      },
      display
    }
  }

  private displayForRect(
    content: ProtocolContentSnapshot,
    rect: ScreenshotGlobalDipRect
  ): ProtocolDisplay | null {
    const center = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    return (
      content.displays.find((display) => containsPoint(display.globalFrame, center)) ??
      content.displays.find((display) => intersects(display.globalFrame, rect)) ??
      null
    )
  }

  private async storeCapture(
    output: ProtocolCaptureOutput,
    durationMs: number,
    imageBuffer: Buffer,
    display: ProtocolDisplay | null,
    wroteClipboard: boolean,
    sessionId?: string
  ): Promise<NativeScreenshotCaptureResult> {
    this.ensureTempNamespace()
    const isRawFrame = output.mimeType === 'application/octet-stream'
    const pixelFormat = output.pixelFormat ?? 'bgra8'
    const stride = output.stride ?? output.width * 4
    const diskBuffer = isRawFrame
      ? wrapRawPixelsAsBmp(imageBuffer, output.width, output.height, stride, pixelFormat)
      : imageBuffer
    const stored = await tempFileService.createFile({
      namespace: SCREENSHOT_NAMESPACE,
      ext: isRawFrame ? 'bmp' : 'png',
      buffer: diskBuffer,
      prefix: 'screenshot'
    })
    const tfileUrl = toTfileUrl(stored.path)
    const scaleFactor = Math.max(output.outputScale.x, output.outputScale.y)
    if (output.frameId && (output.sessionId || sessionId)) {
      this.cachedFramesByUrl.set(tfileUrl, {
        frameId: output.frameId,
        sessionId: output.sessionId ?? sessionId!,
        globalRect: output.globalRect,
        width: output.width,
        height: output.height,
        scaleFactor: scaleFactor > 0 ? scaleFactor : 1,
        stride,
        pixelFormat
      })
    }
    return {
      tfileUrl,
      mimeType: isRawFrame ? 'image/bmp' : output.mimeType,
      width: output.width,
      height: output.height,
      displayId: display ? publicDisplayId(display) : '',
      displayName: display?.name ?? '',
      x: output.globalRect.x,
      y: output.globalRect.y,
      scaleFactor,
      durationMs,
      sizeBytes: stored.sizeBytes,
      wroteClipboard
    }
  }

  async readCaptureResource(tfileUrl: string): Promise<Buffer> {
    return await fs.readFile(await this.resolveCaptureResourcePath(tfileUrl))
  }

  async writeCaptureResourceToClipboard(tfileUrl: string): Promise<boolean> {
    return this.writeClipboardImage(await this.readCaptureResource(tfileUrl))
  }

  async copyCaptureResource(tfileUrl: string, destinationPath: string): Promise<void> {
    await fs.copyFile(await this.resolveCaptureResourcePath(tfileUrl), destinationPath)
  }

  private async resolveCaptureResourcePath(tfileUrl: string): Promise<string> {
    if (typeof tfileUrl !== 'string' || !tfileUrl.startsWith('tfile://')) {
      throw createCodedError(
        'Screenshot resource is invalid',
        'ERR_NATIVE_SCREENSHOT_RESOURCE_INVALID'
      )
    }
    const sourcePath = resolveLocalFilePath(tfileUrl)
    if (!sourcePath || !tempFileService.isWithinBaseDir(sourcePath)) {
      throw createCodedError(
        'Screenshot resource is outside managed storage',
        'ERR_NATIVE_SCREENSHOT_RESOURCE_INVALID'
      )
    }
    const namespaceDir = tempFileService.resolveNamespaceDir(SCREENSHOT_NAMESPACE)
    let canonicalSource: string
    let canonicalNamespace: string
    let canonicalBase: string
    try {
      const canonicalPaths = await Promise.all([
        fs.realpath(sourcePath),
        fs.realpath(namespaceDir),
        fs.realpath(tempFileService.getBaseDir())
      ])
      canonicalSource = canonicalPaths[0]
      canonicalNamespace = canonicalPaths[1]
      canonicalBase = canonicalPaths[2]
    } catch {
      throw createCodedError(
        'Screenshot resource is unavailable',
        'ERR_NATIVE_SCREENSHOT_RESOURCE_INVALID'
      )
    }
    const namespaceFromBase = path.relative(canonicalBase, canonicalNamespace)
    if (
      !namespaceFromBase ||
      namespaceFromBase === '..' ||
      namespaceFromBase.startsWith(`..${path.sep}`) ||
      path.isAbsolute(namespaceFromBase)
    ) {
      throw createCodedError(
        'Screenshot namespace is outside managed storage',
        'ERR_NATIVE_SCREENSHOT_RESOURCE_INVALID'
      )
    }
    const relativePath = path.relative(canonicalNamespace, canonicalSource)
    if (
      !relativePath ||
      relativePath === '..' ||
      relativePath.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relativePath)
    ) {
      throw createCodedError(
        'Screenshot resource is outside its namespace',
        'ERR_NATIVE_SCREENSHOT_RESOURCE_INVALID'
      )
    }
    return canonicalSource
  }

  private writeClipboardImage(imageBuffer: Buffer): boolean {
    const image = nativeImage.createFromBuffer(imageBuffer)
    if (image.isEmpty()) return false
    clipboard.writeImage(image)
    return true
  }

  private writeClipboardBitmap(
    bgraBuffer: Buffer,
    options: { width: number; height: number; scaleFactor?: number }
  ): boolean {
    if (typeof nativeImage.createFromBitmap !== 'function') return false
    const image = nativeImage.createFromBitmap(bgraBuffer, {
      width: options.width,
      height: options.height,
      ...(options.scaleFactor ? { scaleFactor: options.scaleFactor } : {})
    })
    if (image.isEmpty()) return false
    clipboard.writeImage(image)
    return true
  }

  async releaseTempArtifact(tfileUrl: string): Promise<boolean> {
    this.cachedFramesByUrl.delete(tfileUrl)
    this.ensureTempNamespace()
    const artifactPath = await this.resolveCaptureResourcePath(tfileUrl)
    return await tempFileService.deleteFileFromNamespaces(artifactPath, [SCREENSHOT_NAMESPACE])
  }

  private ensureTempNamespace(): void {
    if (this.tempNamespaceRegistered) return
    if (!tempFileService.getNamespaceConfig(SCREENSHOT_NAMESPACE)) {
      tempFileService.registerNamespace({
        namespace: SCREENSHOT_NAMESPACE,
        retentionMs: SCREENSHOT_RETENTION_MS,
        automaticCleanup: false
      })
    }
    tempFileService.startCleanup()
    this.tempNamespaceRegistered = true
  }

  private ensureAvailable(): void {
    if (this.descriptor && this.support.supported) return
    throw createCodedError(
      'Native screenshot capability is unavailable',
      'ERR_NATIVE_SCREENSHOT_UNAVAILABLE'
    )
  }
}

const services = new WeakMap<NativeTransport, NativeScreenshotService>()
let activeService: NativeScreenshotService | null = null

export function getNativeScreenshotService(): NativeScreenshotService
export function getNativeScreenshotService(transport: NativeTransport): NativeScreenshotService
export function getNativeScreenshotService(transport?: NativeTransport): NativeScreenshotService {
  if (!transport) {
    if (activeService) return activeService
    throw createCodedError(
      'Native screenshot service is not initialized',
      'ERR_NATIVE_SCREENSHOT_UNAVAILABLE'
    )
  }
  const current = services.get(transport)
  if (current) {
    activeService = current
    return current
  }
  const created = new NativeScreenshotService(transport)
  services.set(transport, created)
  activeService = created
  return created
}
