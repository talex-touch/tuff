import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerClipboardPorts, resetClipboardPorts } from './clipboard-ports'

vi.mock('electron', () => {
  const electronMock = {
    app: {
      commandLine: { appendSwitch: vi.fn() },
      getPath: vi.fn(() => '/tmp/tuff-clipboard-ocr-test'),
      getAppPath: vi.fn(() => '/tmp/tuff-clipboard-ocr-test'),
      setPath: vi.fn(),
      getName: vi.fn(() => 'Talex Touch'),
      getVersion: vi.fn(() => '0.0.0-test'),
      whenReady: vi.fn(async () => undefined),
      isPackaged: false,
      on: vi.fn(),
      once: vi.fn(),
      off: vi.fn(),
      quit: vi.fn()
    },
    BrowserWindow: {
      getAllWindows: vi.fn(() => []),
      getFocusedWindow: vi.fn(() => null)
    },
    clipboard: {
      availableFormats: vi.fn(() => []),
      readText: vi.fn(() => ''),
      readHTML: vi.fn(() => ''),
      readImage: vi.fn(() => ({ isEmpty: () => true })),
      readBuffer: vi.fn(() => Buffer.alloc(0))
    },
    crashReporter: {
      start: vi.fn()
    },
    dialog: {
      showMessageBox: vi.fn()
    },
    ipcMain: {
      handle: vi.fn(),
      removeHandler: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn()
    },
    MessageChannelMain: class MessageChannelMain {
      port1 = { on: vi.fn(), postMessage: vi.fn(), start: vi.fn(), close: vi.fn() }
      port2 = { on: vi.fn(), postMessage: vi.fn(), start: vi.fn(), close: vi.fn() }
    },
    nativeImage: {
      createFromDataURL: vi.fn(),
      createFromPath: vi.fn()
    },
    powerMonitor: {
      on: vi.fn(),
      off: vi.fn(),
      isOnBatteryPower: vi.fn(() => false)
    },
    session: {
      defaultSession: {
        flushStorageData: vi.fn(),
        webRequest: { onHeadersReceived: vi.fn() },
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn()
      }
    },
    shell: {
      openPath: vi.fn(async () => '')
    },
    webContents: {
      getAllWebContents: vi.fn(() => [])
    }
  }

  return {
    __esModule: true,
    ...electronMock,
    default: electronMock
  }
})

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false }
}))

vi.mock('../../core/precore', () => ({
  innerRootPath: '/tmp/tuff-clipboard-ocr-test',
  isDuplicateInstance: vi.fn(() => false)
}))

vi.mock('../sentry', () => ({
  getSentryService: vi.fn(() => ({
    isTelemetryEnabled: vi.fn(() => false),
    recordEvent: vi.fn()
  }))
}))

vi.mock('@sentry/electron/main', () => ({
  __esModule: true,
  init: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  setTag: vi.fn(),
  withScope: vi.fn(),
  captureMessage: vi.fn(),
  captureException: vi.fn()
}))

vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  WIN10: false,
  MicaBrowserWindow: class MicaBrowserWindow {},
  useMicaElectron: vi.fn()
}))

import { ClipboardModule } from '../clipboard'
import {
  isIntelligenceProviderManagerInitialized,
  onIntelligenceProviderManagerReady,
  setIntelligenceProviderManager
} from '../ai/intelligence-sdk'
import { ocrService } from '../ocr/ocr-service'

describe('deferred Tier-1 clipboard OCR startup', () => {
  afterEach(() => {
    resetClipboardPorts()
    vi.restoreAllMocks()
  })

  it('defers ocrService.start() silently before Intelligence initializes, then notifies readiness subscribers once injected', async () => {
    expect(isIntelligenceProviderManagerInitialized()).toBe(false)
    expect(ocrService.isIntelligenceReady()).toBe(false)
    await expect(ocrService.start()).resolves.toBeUndefined()

    const onReady = vi.fn()
    const onCancelled = vi.fn()
    onIntelligenceProviderManagerReady(onReady)
    const disposeCancelled = onIntelligenceProviderManagerReady(onCancelled)
    disposeCancelled()

    expect(onReady).not.toHaveBeenCalled()
    expect(onCancelled).not.toHaveBeenCalled()

    setIntelligenceProviderManager({
      clear: vi.fn(),
      registerFromConfig: vi.fn(),
      get: vi.fn(),
      getEnabled: vi.fn(() => []),
      createProviderInstance: vi.fn()
    })

    expect(isIntelligenceProviderManagerInitialized()).toBe(true)
    expect(ocrService.isIntelligenceReady()).toBe(true)
    expect(onReady).toHaveBeenCalledTimes(1)
    expect(onCancelled).not.toHaveBeenCalled()

    const lateListener = vi.fn()
    onIntelligenceProviderManagerReady(lateListener)
    expect(lateListener).toHaveBeenCalledTimes(1)
  })

  it('defers ocr.start() during Tier-1 silent boot until Intelligence signals ready and cleans up on destroy', async () => {
    let intelligenceReady = false
    const readyListeners = new Set<() => void>()
    const startMock = vi.fn(async () => undefined)
    const enqueueMock = vi.fn(async () => undefined)

    registerClipboardPorts({
      ocr: {
        isReady: () => intelligenceReady,
        onReady: (listener) => {
          readyListeners.add(listener)
          return () => {
            readyListeners.delete(listener)
          }
        },
        start: startMock,
        enqueueFromClipboard: enqueueMock
      }
    })

    const mod = new ClipboardModule() as unknown as {
      ensureOcrServiceStarted: (
        trigger: 'startup' | 'intelligence-ready' | 'clipboard-image'
      ) => Promise<void>
      destroy: () => void
    }

    // 1. Tier-1 boot before Intelligence loads: defers silently with zero start() calls.
    await mod.ensureOcrServiceStarted('startup')
    expect(startMock).not.toHaveBeenCalled()
    expect(readyListeners.size).toBe(1)

    // 2. Intelligence initializes later -> triggers deferred OCR startup once.
    intelligenceReady = true
    for (const listener of [...readyListeners]) {
      listener()
    }
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(startMock).toHaveBeenCalledTimes(1)

    // Subsequent triggers are idempotent no-ops once started.
    await mod.ensureOcrServiceStarted('clipboard-image')
    expect(startMock).toHaveBeenCalledTimes(1)

    // 3. Destroy before Intelligence initializes disposes pending ready listener.
    mod.destroy()
    intelligenceReady = false
    readyListeners.clear()
    startMock.mockClear()

    const mod2 = new ClipboardModule() as unknown as {
      ensureOcrServiceStarted: (
        trigger: 'startup' | 'intelligence-ready' | 'clipboard-image'
      ) => Promise<void>
      destroy: () => void
    }
    await mod2.ensureOcrServiceStarted('startup')
    expect(readyListeners.size).toBe(1)
    mod2.destroy()
    expect(readyListeners.size).toBe(0)
  })
})
