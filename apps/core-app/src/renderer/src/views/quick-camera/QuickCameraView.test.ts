import { describe, expect, it, vi } from 'vitest'
import {
  CameraStreamController,
  type Canvas2DContextLike,
  type MediaDevicesLike,
  type MediaStreamLike,
  type MediaTrackLike,
  type VideoSurfaceLike
} from './camera-stream-controller'
import { resolveQuickCameraMessages } from './messages'

function createFakeStream(): {
  stream: MediaStreamLike
  tracks: Array<{ stop: ReturnType<typeof vi.fn> }>
} {
  const track = { stop: vi.fn() }
  return {
    stream: {
      getTracks: () => [track as MediaTrackLike]
    },
    tracks: [track]
  }
}

describe('CameraStreamController', () => {
  it('requests video-only stream (audio: false), switches devices cleanly, and stops all tracks on dispose', async () => {
    const s1 = createFakeStream()
    const s2 = createFakeStream()
    const getUserMedia = vi
      .fn<MediaDevicesLike['getUserMedia']>()
      .mockResolvedValueOnce(s1.stream)
      .mockResolvedValueOnce(s2.stream)
    const enumerateDevices = vi.fn<MediaDevicesLike['enumerateDevices']>().mockResolvedValue([
      { deviceId: 'cam-1', kind: 'videoinput', label: 'FaceTime HD Camera' },
      { deviceId: 'mic-1', kind: 'audioinput', label: 'Built-in Mic' },
      { deviceId: 'cam-2', kind: 'videoinput', label: 'Studio Display Camera' }
    ])

    const video: VideoSurfaceLike = {
      srcObject: null,
      videoWidth: 1280,
      videoHeight: 720,
      play: vi.fn(async () => {})
    }

    const controller = new CameraStreamController({
      mediaDevices: { getUserMedia, enumerateDevices }
    })
    controller.attachVideoElement(video)

    const startRes = await controller.start()
    expect(startRes.ok).toBe(true)
    expect(startRes.devices).toEqual([
      { deviceId: 'cam-1', label: 'FaceTime HD Camera' },
      { deviceId: 'cam-2', label: 'Studio Display Camera' }
    ])
    expect(getUserMedia).toHaveBeenNthCalledWith(1, {
      video: { width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    })
    expect(video.srcObject).toBe(s1.stream)

    // Switch device -> previous stream's tracks are immediately stopped.
    const switchRes = await controller.switchDevice('cam-2')
    expect(switchRes.ok).toBe(true)
    expect(s1.tracks[0]?.stop).toHaveBeenCalledTimes(1)
    expect(getUserMedia).toHaveBeenNthCalledWith(2, {
      video: { deviceId: { exact: 'cam-2' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false
    })
    expect(video.srcObject).toBe(s2.stream)

    // Dispose -> stops all active tracks and detaches srcObject.
    controller.dispose()
    expect(s2.tracks[0]?.stop).toHaveBeenCalledTimes(1)
    expect(video.srcObject).toBeNull()
    expect(controller.hasActiveStream()).toBe(false)
  })

  it('immediately stops late-arriving tracks if disposed while getUserMedia is still pending', async () => {
    const late = createFakeStream()
    let resolveMedia!: (stream: MediaStreamLike) => void
    const getUserMedia = vi.fn<MediaDevicesLike['getUserMedia']>(
      () =>
        new Promise((resolve) => {
          resolveMedia = resolve
        })
    )
    const controller = new CameraStreamController({
      mediaDevices: {
        getUserMedia,
        enumerateDevices: async () => []
      }
    })

    const pending = controller.start()
    controller.dispose()
    resolveMedia(late.stream)

    const outcome = await pending
    expect(outcome.ok).toBe(false)
    expect(late.tracks[0]?.stop).toHaveBeenCalledTimes(1)
    expect(controller.hasActiveStream()).toBe(false)
  })

  it('captures PNG data URL applying horizontal mirror flip transform when mirrored', async () => {
    const s1 = createFakeStream()
    const translate = vi.fn()
    const scale = vi.fn()
    const drawImage = vi.fn()
    const ctx: Canvas2DContextLike = {
      save: vi.fn(),
      restore: vi.fn(),
      translate,
      scale,
      drawImage
    }
    const createCanvas = vi.fn((width: number, height: number) => ({
      width,
      height,
      getContext: () => ctx,
      toDataURL: () => 'data:image/png;base64,iVBORw0KGgo='
    }))

    const video: VideoSurfaceLike = {
      srcObject: null,
      videoWidth: 640,
      videoHeight: 480
    }

    const controller = new CameraStreamController({
      mediaDevices: {
        getUserMedia: async () => s1.stream,
        enumerateDevices: async () => []
      },
      createCanvas
    })
    controller.attachVideoElement(video)
    await controller.start()

    const mirroredUrl = controller.capturePngDataUrl(true)
    expect(mirroredUrl).toBe('data:image/png;base64,iVBORw0KGgo=')
    expect(translate).toHaveBeenCalledWith(640, 0)
    expect(scale).toHaveBeenCalledWith(-1, 1)
    expect(drawImage).toHaveBeenCalledWith(video, 0, 0, 640, 480)

    translate.mockClear()
    scale.mockClear()
    const normalUrl = controller.capturePngDataUrl(false)
    expect(normalUrl).toBe('data:image/png;base64,iVBORw0KGgo=')
    expect(translate).not.toHaveBeenCalled()
    expect(scale).not.toHaveBeenCalled()

    controller.dispose()
  })

  it('resolves localized messages cleanly for en-US and zh-CN', () => {
    expect(resolveQuickCameraMessages('en-US').snapToClipboard).toContain('Clipboard')
    expect(resolveQuickCameraMessages('zh-CN').snapToClipboard).toContain('剪贴板')
    expect(resolveQuickCameraMessages(undefined).title).toBe('Quick Camera')
  })
})
