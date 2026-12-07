import { Buffer } from 'node:buffer'
import type { ModuleDestroyContext, ModuleInitContext, TuffQuery } from '@talex-touch/utils'
import { describe, expect, it, vi } from 'vitest'
import type { TalexEvents } from '../../core/eventbus/touch-event'
import { QuickCameraEvents as RendererQuickCameraEvents } from '../../../renderer/src/views/quick-camera/quick-camera-events'
import {
  QuickCameraEvents,
  QuickCameraModule,
  decodeValidatedPngDataUrl,
  isQuickCameraPermissionAllowed,
  type QuickCameraWindowFactory,
  type QuickCameraWindowHandle
} from './index'

vi.mock('../../core/touch-window', () => ({
  TouchWindow: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getAppPath: () => '/tmp', isPackaged: false },
  BrowserWindow: vi.fn(),
  clipboard: { writeImage: vi.fn() },
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeListener: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn(),
  nativeImage: { createFromBuffer: vi.fn() },
  nativeTheme: { shouldUseDarkColors: true, on: vi.fn(), removeListener: vi.fn() },
  session: { fromPartition: vi.fn() },
  shell: { openExternal: vi.fn(async () => {}) },
  systemPreferences: {
    getMediaAccessStatus: vi.fn(() => 'granted'),
    askForMediaAccess: vi.fn(async () => true)
  },
  webContents: {
    fromId: vi.fn(() => null)
  }
}))

const dummyInitCtx = {} as ModuleInitContext<TalexEvents>
const dummyDestroyCtx = {} as ModuleDestroyContext<TalexEvents>

function createFakeWindow(webContentsId = 42): {
  handle: QuickCameraWindowHandle
  triggerClosed: () => void
  spies: {
    load: ReturnType<typeof vi.fn>
    show: ReturnType<typeof vi.fn>
    focus: ReturnType<typeof vi.fn>
    destroy: ReturnType<typeof vi.fn>
  }
} {
  let destroyed = false
  const closedListeners = new Set<() => void>()
  const load = vi.fn(async () => {})
  const show = vi.fn()
  const focus = vi.fn()
  const destroy = vi.fn(() => {
    if (destroyed) return
    destroyed = true
    for (const listener of [...closedListeners]) listener()
  })

  return {
    handle: {
      webContentsId,
      load,
      show,
      focus,
      destroy,
      isDestroyed: () => destroyed,
      onClosed: (listener) => {
        closedListeners.add(listener)
        return () => closedListeners.delete(listener)
      }
    },
    triggerClosed: () => {
      destroyed = true
      for (const listener of [...closedListeners]) listener()
    },
    spies: { load, show, focus, destroy }
  }
}

function createTextQuery(text: string): TuffQuery {
  return { text, inputs: [] }
}

describe('quick-camera session policy & PNG validation', () => {
  it('allows ONLY video-only media for the active Quick Camera webContents', () => {
    expect(isQuickCameraPermissionAllowed('media', { mediaTypes: ['video'] }, 7, 7)).toBe(true)
    expect(isQuickCameraPermissionAllowed('media', { mediaTypes: ['audio'] }, 7, 7)).toBe(false)
    expect(isQuickCameraPermissionAllowed('media', { mediaTypes: ['video', 'audio'] }, 7, 7)).toBe(
      false
    )
    expect(isQuickCameraPermissionAllowed('notifications', undefined, 7, 7)).toBe(false)
    expect(isQuickCameraPermissionAllowed('geolocation', undefined, 7, 7)).toBe(false)
    expect(isQuickCameraPermissionAllowed('media', { mediaTypes: ['video'] }, 99, 7)).toBe(false)
    expect(isQuickCameraPermissionAllowed('media', { mediaTypes: ['video'] }, 7, null)).toBe(false)
  })

  it('validates PNG data URLs strictly and rejects forged or non-PNG payloads', () => {
    const validPngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01])
    const validUrl = `data:image/png;base64,${validPngBytes.toString('base64')}`
    const ok = decodeValidatedPngDataUrl(validUrl)
    expect(ok.ok).toBe(true)

    expect(decodeValidatedPngDataUrl('data:image/jpeg;base64,AAAA')).toMatchObject({
      ok: false,
      reasonCode: 'QUICK_CAMERA_INVALID_PNG_PREFIX'
    })
    expect(
      decodeValidatedPngDataUrl(
        `data:image/png;base64,${Buffer.from('not-a-png').toString('base64')}`
      )
    ).toMatchObject({
      ok: false,
      reasonCode: 'QUICK_CAMERA_INVALID_PNG_BYTES'
    })
    expect(decodeValidatedPngDataUrl('data:image/png;base64,!!!invalid!!!')).toMatchObject({
      ok: false,
      reasonCode: 'QUICK_CAMERA_INVALID_BASE64'
    })
  })

  it('keeps main and renderer QuickCameraEvents names strictly aligned', () => {
    expect(QuickCameraEvents.open.toEventName()).toBe(RendererQuickCameraEvents.open.toEventName())
    expect(QuickCameraEvents.close.toEventName()).toBe(
      RendererQuickCameraEvents.close.toEventName()
    )
    expect(QuickCameraEvents.getState.toEventName()).toBe(
      RendererQuickCameraEvents.getState.toEventName()
    )
    expect(QuickCameraEvents.prepareClose.toEventName()).toBe(
      RendererQuickCameraEvents.prepareClose.toEventName()
    )
    expect(QuickCameraEvents.copyPng.toEventName()).toBe(
      RendererQuickCameraEvents.copyPng.toEventName()
    )
    expect(QuickCameraEvents.openPrivacySettings.toEventName()).toBe(
      RendererQuickCameraEvents.openPrivacySettings.toEventName()
    )
  })
})

describe('QuickCameraModule lifecycle & CoreBox provider', () => {
  it('performs zero window pre-warming on init and opens on CoreBox Open Camera command', async () => {
    const fake = createFakeWindow(101)
    const createWindow = vi.fn(() => fake.handle)
    const disposeFactory = vi.fn()
    const windowFactory: QuickCameraWindowFactory = {
      createWindow,
      dispose: disposeFactory
    }

    const mod = new QuickCameraModule({
      platform: 'darwin',
      windowFactory,
      permissionPort: {
        getCameraStatus: () => 'granted',
        askCameraAccess: async () => true
      },
      registerSearchProvider: vi.fn(),
      unregisterSearchProvider: vi.fn()
    })

    await mod.onInit(dummyInitCtx)
    expect(createWindow).not.toHaveBeenCalled()
    expect(mod.isOpen()).toBe(false)

    const provider = mod.getSearchProvider()
    const search = await provider.onSearch(
      createTextQuery('open camera'),
      new AbortController().signal
    )
    expect(search.items).toHaveLength(1)
    expect(search.items[0]?.render.basic?.title).toBe('Open Camera')

    await provider.onExecute({ item: search.items[0]!, searchResult: search })
    expect(createWindow).toHaveBeenCalledTimes(1)
    expect(fake.spies.load).toHaveBeenCalledTimes(1)
    expect(fake.spies.show).toHaveBeenCalledTimes(1)
    expect(mod.isOpen()).toBe(true)

    // Second open focuses existing floating window rather than spawning a duplicate.
    const secondOpen = await mod.open()
    expect(secondOpen).toEqual({ ok: true, status: 'focused' })
    expect(createWindow).toHaveBeenCalledTimes(1)

    // Closing destroys the window immediately (0 background usage).
    mod.close()
    expect(fake.spies.destroy).toHaveBeenCalledTimes(1)
    expect(mod.isOpen()).toBe(false)

    await mod.onDestroy(dummyDestroyCtx)
    expect(disposeFactory).toHaveBeenCalledTimes(1)
  })

  it('fails closed without creating a window when macOS camera permission is denied', async () => {
    const createWindow = vi.fn()
    const mod = new QuickCameraModule({
      platform: 'darwin',
      windowFactory: { createWindow },
      permissionPort: {
        getCameraStatus: () => 'denied',
        askCameraAccess: async () => false
      },
      registerSearchProvider: vi.fn(),
      unregisterSearchProvider: vi.fn()
    })

    await mod.onInit(dummyInitCtx)
    const result = await mod.open()
    expect(result).toMatchObject({
      ok: false,
      status: 'permission_denied',
      reasonCode: 'QUICK_CAMERA_PERMISSION_DENIED'
    })
    expect(createWindow).not.toHaveBeenCalled()
    expect(mod.isOpen()).toBe(false)

    await mod.onDestroy(dummyDestroyCtx)
  })

  it('writes validated PNG snapshot to clipboard and rejects plugin callers', async () => {
    const writePngBuffer = vi.fn(() => ({ ok: true, width: 640, height: 480 }))
    const registeredHandlers = new Map<string, (payload: unknown, ctx: unknown) => unknown>()
    const transport = {
      on: (event: unknown, handler: (payload: never, ctx: never) => unknown) => {
        const key = (event as { toEventName: () => string }).toEventName()
        registeredHandlers.set(key, handler as (payload: unknown, ctx: unknown) => unknown)
        return () => registeredHandlers.delete(key)
      }
    }

    const mod = new QuickCameraModule({
      platform: 'darwin',
      windowFactory: { createWindow: vi.fn() },
      clipboardPort: { writePngBuffer },
      registerSearchProvider: vi.fn(),
      unregisterSearchProvider: vi.fn(),
      transport
    })

    await mod.onInit(dummyInitCtx)
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])
    const dataUrl = `data:image/png;base64,${pngBytes.toString('base64')}`

    const copyHandler = registeredHandlers.get(QuickCameraEvents.copyPng.toEventName())!
    const hostResult = copyHandler({ dataUrl }, { sender: { id: 1 } })
    expect(hostResult).toEqual({ ok: true, width: 640, height: 480, bytes: pngBytes.length })
    expect(writePngBuffer).toHaveBeenCalledTimes(1)

    expect(() =>
      copyHandler({ dataUrl }, { sender: { id: 2 }, plugin: { name: 'untrusted-plugin' } })
    ).toThrow(/cannot access Quick Camera/i)

    await mod.onDestroy(dummyDestroyCtx)
  })
})
