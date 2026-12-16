/// <reference types="node" />

import type { Buffer } from 'node:buffer'
import type {
  NapiCarrier,
  NativeCarrierLogger,
  NativeProtocolBinding,
} from './protocol'

export type ScreenshotCarrierUnavailableReason
  = | 'disabled-by-env'
    | 'binding-unavailable'
    | 'export-mismatch'

export interface CreateScreenshotCarrierOptions {
  binding: NativeProtocolBinding
  id?: string
  logger?: NativeCarrierLogger
  clientName?: string
  clientVersion?: string
}

export interface LoadScreenshotCarrierOptions
  extends Omit<CreateScreenshotCarrierOptions, 'binding'> {
  binding?: NativeProtocolBinding
  baseDir?: string
}

export type ScreenshotCarrierLoadResult
  = | { carrier: NapiCarrier, reason: null }
    | { carrier: null, reason: ScreenshotCarrierUnavailableReason }

export type ScreenshotCaptureFormat = 'png' | 'bgra' | 'rgba' | 'cached-raw'
export type ScreenshotRawPixelFormat = 'bgra8' | 'rgba8'
export type ScreenshotPngCompression = 'fast' | 'default'

export interface ScreenshotGlobalDipRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ScreenshotPixelRect {
  x: number
  y: number
  width: number
  height: number
}

export interface ScreenshotAxisScale {
  x: number
  y: number
}

export interface ScreenshotAttachmentPart {
  attachmentId: string
  offset: number
  byteLength: number
}

export type ScreenshotAttachmentContainer
  = | {
    control: {
      attachments?: ReadonlyArray<{
        id: string
        index?: number
        byteLength?: number
      }>
    }
    attachments?: ReadonlyArray<Buffer | Uint8Array>
  }
  | {
    attachments?: ReadonlyArray<{
      id: string
      data: Buffer | Uint8Array
    }>
  }

export interface ScreenshotCaptureOutputOptions {
  format: ScreenshotCaptureFormat
  scale: 'native-max' | number
  cacheSessionId?: string
  returnPixels?: boolean
  compression?: ScreenshotPngCompression
}

export interface ScreenshotCapturePayload {
  generation: string
  targetKind: 'display' | 'window' | 'region' | 'ui-element'
  mimeType: 'image/png' | 'application/octet-stream'
  pixelFormat?: ScreenshotRawPixelFormat
  width: number
  height: number
  stride?: number
  outputScale: ScreenshotAxisScale
  globalRect: ScreenshotGlobalDipRect
  byteLength: number
  imageParts: ScreenshotAttachmentPart[]
  frameId?: string
  sessionId?: string
}

export interface ScreenshotComposeEffects {
  border?: boolean
  shadow?: boolean
  cornerRadius?: number
}

export interface ScreenshotCropCachedSource {
  frameId: string
  globalRect?: ScreenshotGlobalDipRect
}

export interface ScreenshotCropCachedRequest {
  sessionId?: string
  generation: string
  rect: ScreenshotGlobalDipRect
  sources: ScreenshotCropCachedSource[]
  effects?: ScreenshotComposeEffects
  output: {
    format: 'bgra' | 'rgba' | 'png'
    compression?: ScreenshotPngCompression
  }
}

export interface ScreenshotReadCachedFrameRequest {
  frameId: string
  pixelFormat?: 'bgra' | 'rgba'
  pixelRect?: ScreenshotPixelRect
  maxEdge?: number
}

export interface ScreenshotReadCachedFramePayload {
  frameId: string
  sessionId: string
  mimeType: 'application/octet-stream'
  pixelFormat: ScreenshotRawPixelFormat
  width: number
  height: number
  stride: number
  outputScale: ScreenshotAxisScale
  globalRect: ScreenshotGlobalDipRect
  byteLength: number
  imageParts: ScreenshotAttachmentPart[]
}

export interface ScreenshotReleaseSessionRequest {
  sessionId?: string
  frameIds?: string[]
  clearAll?: boolean
}

export interface ScreenshotReleaseSessionPayload {
  releasedFrames: number
  releasedBytes: number
  remainingFrames: number
  remainingBytes: number
}

export declare const SCREENSHOT_CAPABILITY_ID: 'screenshot.capture'
export declare const SCREENSHOT_PROTOCOL_EXPORTS: readonly string[]

export declare function assembleScreenshotAttachmentBytes(
  parts: readonly ScreenshotAttachmentPart[],
  result: ScreenshotAttachmentContainer,
): Buffer

export declare function createScreenshotCarrier(
  options: CreateScreenshotCarrierOptions,
): NapiCarrier

export declare function loadScreenshotCarrier(
  options?: LoadScreenshotCarrierOptions,
): ScreenshotCarrierLoadResult
