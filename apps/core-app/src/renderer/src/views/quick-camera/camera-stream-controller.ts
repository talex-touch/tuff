import { hasNavigator } from '@talex-touch/utils/env'

export interface CameraDeviceInfo {
  deviceId: string
  label: string
}

export interface MediaTrackLike {
  stop: () => void
  readyState?: string
}

export interface MediaStreamLike {
  getTracks: () => MediaTrackLike[]
  getVideoTracks?: () => MediaTrackLike[]
}

export interface MediaDevicesLike {
  getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStreamLike>
  enumerateDevices: () => Promise<Array<Pick<MediaDeviceInfo, 'deviceId' | 'kind' | 'label'>>>
}

export interface VideoSurfaceLike {
  srcObject: unknown
  videoWidth: number
  videoHeight: number
  play?: () => Promise<void> | void
}

export interface Canvas2DContextLike {
  save: () => void
  restore: () => void
  translate: (x: number, y: number) => void
  scale: (x: number, y: number) => void
  drawImage: (source: unknown, dx: number, dy: number, dw: number, dh: number) => void
}

export interface OffscreenCanvasLike {
  width: number
  height: number
  getContext: (type: '2d') => Canvas2DContextLike | null
  toDataURL: (type: string) => string
}

export type CameraErrorCode = 'UNSUPPORTED' | 'PERMISSION_DENIED' | 'NOT_FOUND' | 'START_FAILED'

export interface CameraStartOutcome {
  ok: boolean
  activeDeviceId: string | null
  devices: CameraDeviceInfo[]
  errorCode?: CameraErrorCode
  errorMessage?: string
}

export interface CameraStreamControllerDeps {
  mediaDevices?: MediaDevicesLike | null
  createCanvas?: (width: number, height: number) => OffscreenCanvasLike
  fallbackLabelPrefix?: string
}

function classifyMediaError(error: unknown): { code: CameraErrorCode; message: string } {
  const name =
    typeof error === 'object' && error !== null && 'name' in error
      ? String((error as { name?: unknown }).name)
      : ''
  const message = error instanceof Error ? error.message : String(error ?? 'Unknown camera error')

  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return { code: 'PERMISSION_DENIED', message }
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    return { code: 'NOT_FOUND', message }
  }
  return { code: 'START_FAILED', message }
}

function defaultCreateCanvas(width: number, height: number): OffscreenCanvasLike {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas as unknown as OffscreenCanvasLike
}

/**
 * Manages live `getUserMedia` video streams with deterministic track teardown.
 *
 * Resource invariants:
 * - Always requests `{ video: ..., audio: false }` (never accesses the microphone).
 * - Uses a monotonic `generation` counter so a late-resolving `getUserMedia` after
 *   window close or device switch immediately stops every returned track.
 * - `stopAllTracks()` / `dispose()` releases every live `MediaStreamTrack` synchronously.
 */
export class CameraStreamController {
  private readonly mediaDevices: MediaDevicesLike | null
  private readonly createCanvas: (width: number, height: number) => OffscreenCanvasLike
  private readonly fallbackLabelPrefix: string

  private currentStream: MediaStreamLike | null = null
  private attachedVideo: VideoSurfaceLike | null = null
  private activeDeviceId: string | null = null
  private generation = 0
  private disposed = false

  constructor(deps: CameraStreamControllerDeps = {}) {
    this.mediaDevices =
      deps.mediaDevices !== undefined
        ? deps.mediaDevices
        : hasNavigator() && navigator.mediaDevices
          ? (navigator.mediaDevices as unknown as MediaDevicesLike)
          : null
    this.createCanvas = deps.createCanvas ?? defaultCreateCanvas
    this.fallbackLabelPrefix = deps.fallbackLabelPrefix ?? 'Camera'
  }

  attachVideoElement(video: VideoSurfaceLike | null): void {
    this.attachedVideo = video
    if (video && this.currentStream) {
      video.srcObject = this.currentStream
    }
  }

  getActiveDeviceId(): string | null {
    return this.activeDeviceId
  }

  hasActiveStream(): boolean {
    return this.currentStream !== null
  }

  async enumerateVideoDevices(): Promise<CameraDeviceInfo[]> {
    if (!this.mediaDevices || typeof this.mediaDevices.enumerateDevices !== 'function') {
      return []
    }
    try {
      const devices = await this.mediaDevices.enumerateDevices()
      const videoInputs = devices.filter((device) => device.kind === 'videoinput')
      return videoInputs.map((device, index) => ({
        deviceId: device.deviceId,
        label: device.label?.trim() || `${this.fallbackLabelPrefix} ${index + 1}`
      }))
    } catch {
      return []
    }
  }

  async start(preferredDeviceId?: string): Promise<CameraStartOutcome> {
    if (this.disposed) {
      return {
        ok: false,
        activeDeviceId: null,
        devices: [],
        errorCode: 'START_FAILED',
        errorMessage: 'Camera controller has been disposed.'
      }
    }

    if (!this.mediaDevices || typeof this.mediaDevices.getUserMedia !== 'function') {
      return {
        ok: false,
        activeDeviceId: null,
        devices: [],
        errorCode: 'UNSUPPORTED',
        errorMessage: 'MediaDevices API is unavailable in this environment.'
      }
    }

    const opGen = ++this.generation
    this.releaseCurrentStreamOnly()

    const videoConstraint: MediaTrackConstraints | boolean = preferredDeviceId
      ? {
          deviceId: { exact: preferredDeviceId },
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }
      : {
          width: { ideal: 1280 },
          height: { ideal: 720 }
        }

    let stream: MediaStreamLike
    try {
      stream = await this.mediaDevices.getUserMedia({
        video: videoConstraint,
        audio: false
      })
    } catch (error) {
      const classified = classifyMediaError(error)
      return {
        ok: false,
        activeDeviceId: null,
        devices: await this.enumerateVideoDevices(),
        errorCode: classified.code,
        errorMessage: classified.message
      }
    }

    // Race guard: if closed or switched while getUserMedia was pending, stop tracks immediately.
    if (this.disposed || opGen !== this.generation) {
      this.stopStreamTracks(stream)
      return {
        ok: false,
        activeDeviceId: null,
        devices: [],
        errorCode: 'START_FAILED',
        errorMessage: 'Camera stream was superseded before activation.'
      }
    }

    this.currentStream = stream
    if (this.attachedVideo) {
      this.attachedVideo.srcObject = stream
      try {
        await this.attachedVideo.play?.()
      } catch {
        // Autoplay may already be playing; ignore benign interruption.
      }
    }

    const devices = await this.enumerateVideoDevices()
    if (this.disposed || opGen !== this.generation) {
      this.stopAllTracks()
      return {
        ok: false,
        activeDeviceId: null,
        devices: [],
        errorCode: 'START_FAILED',
        errorMessage: 'Camera closed while enumerating devices.'
      }
    }

    this.activeDeviceId = preferredDeviceId ?? devices[0]?.deviceId ?? null
    return {
      ok: true,
      activeDeviceId: this.activeDeviceId,
      devices
    }
  }

  async switchDevice(deviceId: string): Promise<CameraStartOutcome> {
    return await this.start(deviceId)
  }

  capturePngDataUrl(mirrored: boolean): string | null {
    const video = this.attachedVideo
    if (!video || !this.currentStream) return null
    const width = Math.floor(video.videoWidth)
    const height = Math.floor(video.videoHeight)
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      return null
    }

    const canvas = this.createCanvas(width, height)
    const ctx = canvas.getContext('2d')
    if (!ctx) return null

    ctx.save()
    if (mirrored) {
      ctx.translate(width, 0)
      ctx.scale(-1, 1)
    }
    ctx.drawImage(video, 0, 0, width, height)
    ctx.restore()

    return canvas.toDataURL('image/png')
  }

  stopAllTracks(): void {
    this.generation += 1
    this.releaseCurrentStreamOnly()
    this.activeDeviceId = null
  }

  dispose(): void {
    this.disposed = true
    this.stopAllTracks()
    this.attachedVideo = null
  }

  private releaseCurrentStreamOnly(): void {
    const stream = this.currentStream
    this.currentStream = null
    if (stream) {
      this.stopStreamTracks(stream)
    }
    if (this.attachedVideo) {
      this.attachedVideo.srcObject = null
    }
  }

  private stopStreamTracks(stream: MediaStreamLike): void {
    try {
      for (const track of stream.getTracks()) {
        try {
          track.stop()
        } catch {
          // Continue stopping remaining tracks even if one throws.
        }
      }
    } catch {
      // Ignore unexpected stream errors during teardown.
    }
  }
}
