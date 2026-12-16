import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  NativeTransport,
  NativeTransportSnapshot
} from '../native-capabilities/native-transport'

const mocks = vi.hoisted(() => ({
  clipboardWriteImage: vi.fn(),
  createFromBuffer: vi.fn(() => ({ isEmpty: () => false })),
  createFromBitmap: vi.fn(() => ({ isEmpty: () => false })),
  getAllWindows: vi.fn(() => []),
  getCursorScreenPoint: vi.fn(() => ({ x: -50, y: 25 })),
  registerNamespace: vi.fn(),
  getNamespaceConfig: vi.fn(() => null),
  startCleanup: vi.fn(),
  createFile: vi.fn(async (req?: { ext?: string }) => ({
    path: `/tmp/tuff/native/screenshots/frozen.${req?.ext ?? 'png'}`,
    sizeBytes: 62,
    createdAt: 1
  })),
  copyFile: vi.fn(async () => undefined),
  readFile: vi.fn(async () => Buffer.from('image')),
  realpath: vi.fn(async (value: string) => value),
  getBaseDir: vi.fn(() => '/tmp/tuff'),
  isWithinBaseDir: vi.fn(() => true),
  resolveNamespaceDir: vi.fn(() => '/tmp/tuff/native/screenshots'),
  deleteFileFromNamespaces: vi.fn(async () => true),
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    success: vi.fn(),
    child: vi.fn(),
    time: vi.fn(() => ({ end: vi.fn(), split: vi.fn() }))
  }
}))

vi.mock('node:fs/promises', () => ({
  default: {
    copyFile: mocks.copyFile,
    readFile: mocks.readFile,
    realpath: mocks.realpath
  }
}))

vi.mock('electron', () => ({
  app: { getAppPath: () => '/mock/app/path' },
  BrowserWindow: { getAllWindows: mocks.getAllWindows },
  clipboard: { writeImage: mocks.clipboardWriteImage },
  nativeImage: {
    createFromBuffer: mocks.createFromBuffer,
    createFromBitmap: mocks.createFromBitmap
  },
  screen: { getCursorScreenPoint: mocks.getCursorScreenPoint }
}))

vi.mock('../../service/temp-file.service', () => ({
  tempFileService: {
    registerNamespace: mocks.registerNamespace,
    getNamespaceConfig: mocks.getNamespaceConfig,
    startCleanup: mocks.startCleanup,
    createFile: mocks.createFile,
    getBaseDir: mocks.getBaseDir,
    isWithinBaseDir: mocks.isWithinBaseDir,
    resolveNamespaceDir: mocks.resolveNamespaceDir,
    deleteFileFromNamespaces: mocks.deleteFileFromNamespaces
  }
}))

vi.mock('../../utils/logger', () => ({
  createLogger: vi.fn(() => mocks.logger)
}))

const contentSnapshot = {
  generation: 'generation:1',
  coordinateSpace: 'global-dip-v1',
  capturedAtUnixMs: 1,
  displays: [
    {
      id: 'display:left',
      nativeId: '17',
      name: 'Left Retina',
      globalFrame: { x: -100, y: 0, width: 100, height: 100 },
      pixelSize: { width: 200, height: 200 },
      scale: { x: 2, y: 2 },
      rotation: 0,
      isPrimary: false
    },
    {
      id: 'display:primary',
      nativeId: '1',
      name: 'Primary',
      globalFrame: { x: 0, y: 0, width: 120, height: 100 },
      pixelSize: { width: 120, height: 100 },
      scale: { x: 1, y: 1 },
      rotation: 0,
      isPrimary: true
    }
  ],
  windows: [],
  accessibility: 'granted'
}

const LEFT_PUBLIC_DISPLAY_ID = 'display:public:4523540f1504cd17100c4835'

function result<T>(value: T, attachments: Buffer[] = [], attachmentDescriptors: unknown[] = []) {
  return {
    value,
    attachments,
    attachmentDescriptors,
    meta: { durationMs: 4, engine: 'screen-capture-kit' }
  }
}

describe('NativeScreenshotService zero-PNG raw session cache path', () => {
  afterEach(() => {
    vi.clearAllMocks()
  })

  it('hoists a single refresh for captureDisplaysBatch, encodes raw BGRA as BMP without PNG, copies via nativeImage.createFromBitmap, and releases native sessions', async () => {
    const { NativeScreenshotService } = await import('../native-capabilities/screenshot-service')
    const rawCacheCapability = {
      id: 'screenshot.capture',
      version: '1.1.0',
      engine: 'screen-capture-kit',
      state: 'available' as const,
      features: [
        'display',
        'region',
        'window',
        'frames',
        'frozen-compose',
        'raw-session-cache',
        'crop-cached'
      ],
      operations: ['probe', 'refresh', 'capture', 'compose', 'crop_cached', 'release_session'].map(
        (name) => ({
          name,
          mode: 'unary' as const,
          cancellation: 'cooperative' as const,
          acceptsAttachments: false,
          emitsAttachments: true
        })
      )
    }
    const rawPixels = Buffer.alloc(2 * 1 * 4, 0x7f)
    const transport = {
      openStream: vi.fn(),
      invoke: vi.fn(async (_cap: string, operation: string, input?: unknown) => {
        if (operation === 'probe') {
          return result({
            platform: 'macos',
            engine: 'screen-capture-kit',
            screenRecording: 'granted',
            accessibility: 'granted',
            features: rawCacheCapability.features,
            limits: {}
          })
        }
        if (operation === 'refresh') return result(contentSnapshot)
        if (operation === 'capture') {
          const displayId = (input as { target?: { displayId?: string } })?.target?.displayId
          return result(
            {
              generation: contentSnapshot.generation,
              targetKind: 'display',
              mimeType: 'application/octet-stream',
              pixelFormat: 'bgra8',
              stride: 8,
              frameId: `frame:${displayId}`,
              sessionId: 'sess-raw-1',
              width: 2,
              height: 1,
              outputScale: { x: 2, y: 2 },
              globalRect:
                displayId === 'display:left'
                  ? { x: -100, y: 0, width: 100, height: 100 }
                  : { x: 0, y: 0, width: 120, height: 100 },
              byteLength: rawPixels.length,
              imageParts: [{ attachmentId: 'image:0', offset: 0, byteLength: rawPixels.length }]
            },
            [rawPixels],
            [
              {
                id: 'image:0',
                index: 0,
                byteLength: rawPixels.length,
                mediaType: 'application/octet-stream',
                purpose: 'screenshot-raw-image'
              }
            ]
          )
        }
        if (operation === 'crop_cached') {
          return result(
            {
              generation: contentSnapshot.generation,
              targetKind: 'region',
              mimeType: 'application/octet-stream',
              pixelFormat: 'bgra8',
              stride: 8,
              width: 2,
              height: 1,
              outputScale: { x: 2, y: 2 },
              globalRect: { x: -25, y: 10, width: 50, height: 20 },
              byteLength: rawPixels.length,
              imageParts: [{ attachmentId: 'image:0', offset: 0, byteLength: rawPixels.length }]
            },
            [rawPixels],
            [
              {
                id: 'image:0',
                index: 0,
                byteLength: rawPixels.length,
                mediaType: 'application/octet-stream',
                purpose: 'screenshot-raw-image'
              }
            ]
          )
        }
        if (operation === 'release_session') {
          return result({ released: 2 })
        }
        throw new Error(`Unexpected operation: ${operation}`)
      })
    } as unknown as NativeTransport & { invoke: ReturnType<typeof vi.fn> }

    const readySnapshot: NativeTransportSnapshot = {
      state: 'ready',
      carriers: [],
      capabilities: [rawCacheCapability],
      conflicts: []
    }

    const service = new NativeScreenshotService(transport)
    await service.initialize(readySnapshot)
    transport.invoke.mockClear()

    const displays = service.listDisplays()
    const batch = await service.captureDisplaysBatch(displays, { sessionId: 'sess-raw-1' })

    expect(transport.invoke.mock.calls.filter((call) => call[1] === 'refresh')).toHaveLength(1)
    expect(transport.invoke.mock.calls.filter((call) => call[1] === 'capture')).toHaveLength(2)
    expect(batch.size).toBe(2)
    const leftFrozen = batch.get(LEFT_PUBLIC_DISPLAY_ID)!
    expect(leftFrozen.mimeType).toBe('image/bmp')
    expect(mocks.createFile).toHaveBeenCalledWith(
      expect.objectContaining({ ext: 'bmp', namespace: 'native/screenshots' })
    )

    const copied = await service.copyFrozenRegionDirectToClipboard(
      [{ display: displays[0], resource: leftFrozen }],
      { x: -25, y: 10, width: 50, height: 20 },
      { border: false, shadow: false, cornerRadius: 0 }
    )
    expect(copied).toBe(true)
    expect(mocks.createFromBitmap).toHaveBeenCalledWith(rawPixels, {
      width: 2,
      height: 1,
      scaleFactor: 2
    })
    expect(mocks.clipboardWriteImage).toHaveBeenCalledOnce()

    await service.releaseNativeSession('sess-raw-1')
    expect(transport.invoke).toHaveBeenCalledWith('screenshot.capture', 'release_session', {
      sessionId: 'sess-raw-1'
    })
  })
})
