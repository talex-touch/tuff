import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type { ClipboardAutopasteAutomationOptions } from './clipboard-autopaste-automation'
import type { IClipboardItem } from './clipboard-history-persistence'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerClipboardPorts, resetClipboardPorts } from './clipboard-ports'

type ClipboardAutopasteAutomationModule = typeof import('./clipboard-autopaste-automation')

let ClipboardAutopasteAutomation: ClipboardAutopasteAutomationModule['ClipboardAutopasteAutomation']
let parseClipboardFileList: ClipboardAutopasteAutomationModule['parseClipboardFileList']
let resolveClipboardAutoPastePolicy: ClipboardAutopasteAutomationModule['resolveClipboardAutoPastePolicy']
let CLIPBOARD_AUTOPASTE_UNSUPPORTED_REASON_CODE: ClipboardAutopasteAutomationModule['CLIPBOARD_AUTOPASTE_UNSUPPORTED_REASON_CODE']
let CLIPBOARD_AUTOPASTE_CAPABILITY_UNSUPPORTED_REASON_CODE: ClipboardAutopasteAutomationModule['CLIPBOARD_AUTOPASTE_CAPABILITY_UNSUPPORTED_REASON_CODE']
let CLIPBOARD_AUTOPASTE_DEGRADED_REASON_CODE: ClipboardAutopasteAutomationModule['CLIPBOARD_AUTOPASTE_DEGRADED_REASON_CODE']

const unhandledProcessErrors: Array<{
  event: 'unhandledRejection' | 'uncaughtException'
  error: unknown
}> = []

function onUnhandledRejection(error: unknown): void {
  unhandledProcessErrors.push({ event: 'unhandledRejection', error })
}

function onUncaughtException(error: unknown): void {
  unhandledProcessErrors.push({ event: 'uncaughtException', error })
}

async function drainUnhandledProcessErrors(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve))
}

function assertNoUnhandledProcessErrors(): void {
  const errors = unhandledProcessErrors.splice(0)
  expect(errors, 'test leaked an unhandled process error').toEqual([])
}

function removeUnhandledProcessErrorGuards(): void {
  process.removeListener('unhandledRejection', onUnhandledRejection)
  process.removeListener('uncaughtException', onUncaughtException)
}

const mocks = vi.hoisted(() => ({
  clipboardAvailableFormats: vi.fn(),
  clipboardClear: vi.fn(),
  clipboardReadBuffer: vi.fn(),
  clipboardWrite: vi.fn(),
  clipboardWriteImage: vi.fn(),
  clipboardWriteBuffer: vi.fn(),
  clipboardCreateEmpty: vi.fn(() => ({ isEmpty: () => true })),
  clipboardCreateFromDataURL: vi.fn((_source: string) => ({ isEmpty: () => false })),
  clipboardCreateFromPath: vi.fn((_source: string) => ({ isEmpty: () => false })),
  sendPlatformShortcut: vi.fn(async () => {}),
  getAutoPasteCapabilityPatch: vi.fn(async () => ({ supportLevel: 'supported' })),
  showInternalSystemNotification: vi.fn(),
  coreBoxTrigger: vi.fn()
}))

vi.mock('electron', () => ({
  clipboard: {
    availableFormats: mocks.clipboardAvailableFormats,
    clear: mocks.clipboardClear,
    readBuffer: mocks.clipboardReadBuffer,
    write: mocks.clipboardWrite,
    writeImage: mocks.clipboardWriteImage,
    writeBuffer: mocks.clipboardWriteBuffer
  },
  nativeImage: {
    createEmpty: mocks.clipboardCreateEmpty,
    createFromDataURL: mocks.clipboardCreateFromDataURL,
    createFromPath: mocks.clipboardCreateFromPath
  }
}))

// The messages are worded by main's translator; the keys are what this suite pins down.
vi.mock('../../utils/i18n-helper', () => ({ t: (key: string) => key }))

vi.mock('@sentry/electron/main', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  setUser: vi.fn(),
  setTag: vi.fn(),
  setContext: vi.fn(),
  addBreadcrumb: vi.fn(),
  startSpan: vi.fn(async (_options, callback) => await callback()),
  withScope: vi.fn((callback) => callback({ setTag: vi.fn(), setContext: vi.fn() }))
}))

vi.mock('../system/desktop-shortcut', () => ({
  sendPlatformShortcut: mocks.sendPlatformShortcut
}))

vi.mock('../system/desktop-shortcut.ts', () => ({
  sendPlatformShortcut: mocks.sendPlatformShortcut
}))

vi.mock('../platform/capability-adapter', () => ({
  getAutoPasteCapabilityPatch: mocks.getAutoPasteCapabilityPatch
}))

vi.mock('../platform/capability-adapter.ts', () => ({
  getAutoPasteCapabilityPatch: mocks.getAutoPasteCapabilityPatch
}))

vi.mock('../notification', () => ({
  notificationModule: {
    showInternalSystemNotification: mocks.showInternalSystemNotification
  }
}))

vi.mock('../notification.ts', () => ({
  notificationModule: {
    showInternalSystemNotification: mocks.showInternalSystemNotification
  }
}))

// The automation only consumes this image converter. Loading the persistence module would also
// start Clipboard diagnostics, Sentry and Precore, which are outside this unit-test boundary.
vi.mock('./clipboard-image-persistence', () => ({
  createNativeImageFromClipboardSource: vi.fn((source: string) => {
    if (!source) return mocks.clipboardCreateEmpty()
    if (source.startsWith('data:')) return mocks.clipboardCreateFromDataURL(source)
    return mocks.clipboardCreateFromPath(source)
  })
}))

function createOptions(
  overrides: Partial<ClipboardAutopasteAutomationOptions> = {}
): ClipboardAutopasteAutomationOptions {
  const historyItem: IClipboardItem = {
    id: 1,
    type: 'text',
    content: 'history text',
    rawContent: '<b>history text</b>'
  }

  return {
    hasDatabase: () => true,
    getItemById: vi.fn(async () => historyItem),
    rememberFreshness: vi.fn(),
    primeImage: vi.fn(),
    primeFiles: vi.fn(),
    markText: vi.fn(),
    logWarn: vi.fn(),
    logError: vi.fn(),
    logDebug: vi.fn(),
    ...overrides
  }
}

function createContext(): HandlerContext {
  return {
    sender: {} as HandlerContext['sender'],
    eventName: 'clipboard:test',
    plugin: { name: 'plugin-a', uniqueKey: 'plugin-key', verified: true }
  }
}

describe('clipboard-autopaste-automation', () => {
  beforeAll(async () => {
    process.prependListener('unhandledRejection', onUnhandledRejection)
    process.prependListener('uncaughtException', onUncaughtException)

    try {
      const subject = await import('./clipboard-autopaste-automation')
      ClipboardAutopasteAutomation = subject.ClipboardAutopasteAutomation
      parseClipboardFileList = subject.parseClipboardFileList
      resolveClipboardAutoPastePolicy = subject.resolveClipboardAutoPastePolicy
      CLIPBOARD_AUTOPASTE_UNSUPPORTED_REASON_CODE =
        subject.CLIPBOARD_AUTOPASTE_UNSUPPORTED_REASON_CODE
      CLIPBOARD_AUTOPASTE_CAPABILITY_UNSUPPORTED_REASON_CODE =
        subject.CLIPBOARD_AUTOPASTE_CAPABILITY_UNSUPPORTED_REASON_CODE
      CLIPBOARD_AUTOPASTE_DEGRADED_REASON_CODE = subject.CLIPBOARD_AUTOPASTE_DEGRADED_REASON_CODE
      await drainUnhandledProcessErrors()
      assertNoUnhandledProcessErrors()
    } catch (error) {
      removeUnhandledProcessErrorGuards()
      throw error
    }
  })

  beforeEach(() => {
    vi.clearAllMocks()
    registerClipboardPorts({
      coreBox: {
        hideCoreBox: () => {
          mocks.coreBoxTrigger(false)
        }
      }
    })
    mocks.getAutoPasteCapabilityPatch.mockResolvedValue({ supportLevel: 'supported' })
    mocks.sendPlatformShortcut.mockResolvedValue(undefined)
    mocks.clipboardAvailableFormats.mockReturnValue([])
  })

  afterEach(async () => {
    resetClipboardPorts()
    await drainUnhandledProcessErrors()
    assertNoUnhandledProcessErrors()
  })

  afterAll(async () => {
    try {
      await drainUnhandledProcessErrors()
      assertNoUnhandledProcessErrors()
    } finally {
      removeUnhandledProcessErrorGuards()
    }
  })

  it('keeps the process error guards attached and observable', () => {
    expect(process.listeners('unhandledRejection')).toContain(onUnhandledRejection)
    expect(process.listeners('uncaughtException')).toContain(onUncaughtException)

    onUnhandledRejection(new Error('unhandled rejection sentinel'))
    onUncaughtException(new Error('uncaught exception sentinel'))

    expect(() => assertNoUnhandledProcessErrors()).toThrow('test leaked an unhandled process error')
    expect(unhandledProcessErrors).toEqual([])
  })

  it('parses JSON file lists and rejects invalid entries', () => {
    expect(parseClipboardFileList('["/tmp/a.txt", "", 1, "/tmp/b.txt"]')).toEqual([
      '/tmp/a.txt',
      '/tmp/b.txt'
    ])
    expect(parseClipboardFileList('not-json')).toEqual([])
  })

  it('writes history item only when autoPaste is false', async () => {
    const options = createOptions()
    const automation = new ClipboardAutopasteAutomation(options)

    const result = await automation.handleApplyRequest({ id: 1, autoPaste: false }, createContext())

    expect(result).toEqual({ success: true })
    expect(mocks.clipboardWrite).toHaveBeenCalledWith({
      text: 'history text',
      html: '<b>history text</b>'
    })
    expect(options.markText).toHaveBeenCalledWith('history text')
    expect(mocks.sendPlatformShortcut).not.toHaveBeenCalled()
  })

  it('文件格式写在 clipboard.write() 之后,否则会被它整体清掉', async () => {
    // clipboard.write() replaces the whole clipboard. Writing the file URL formats before it
    // discarded all three, so a paste into Finder or Explorer produced a plain string instead of
    // the files (#782).
    const fileItem: IClipboardItem = {
      id: 2,
      type: 'files',
      content: JSON.stringify(['/tmp/a.txt', '/tmp/b.txt']),
      rawContent: ''
    }
    const options = createOptions({ getItemById: vi.fn(async () => fileItem) })
    const automation = new ClipboardAutopasteAutomation(options)

    await automation.handleApplyRequest({ id: 2, autoPaste: false }, createContext())

    expect(mocks.clipboardWrite).toHaveBeenCalled()
    expect(mocks.clipboardWriteBuffer).toHaveBeenCalled()

    const writeOrder = mocks.clipboardWrite.mock.invocationCallOrder[0]
    const bufferOrders = mocks.clipboardWriteBuffer.mock.invocationCallOrder

    // Every file format must land after the wholesale write, or it does not survive.
    for (const order of bufferOrders) {
      expect(order).toBeGreaterThan(writeOrder)
    }
    expect(
      mocks.clipboardWriteBuffer.mock.calls.map((call: unknown[]) => call[0] as string)
    ).toEqual(['public.file-url', 'public.file-url-multiple', 'text/uri-list'])
  })

  it('returns explicit failures for unavailable database and missing item', async () => {
    const noDb = new ClipboardAutopasteAutomation(createOptions({ hasDatabase: () => false }))
    await expect(noDb.handleApplyRequest({ id: 1 }, createContext())).resolves.toEqual({
      success: false,
      message: 'clipboardActions.databaseUnavailable',
      code: 'CLIPBOARD_DATABASE_UNAVAILABLE'
    })

    const missing = new ClipboardAutopasteAutomation(
      createOptions({ getItemById: vi.fn(async () => null) })
    )
    await expect(missing.handleApplyRequest({ id: 99 }, createContext())).resolves.toEqual({
      success: false,
      message: 'clipboardActions.itemNotFound',
      code: 'CLIPBOARD_ITEM_NOT_FOUND'
    })
  })

  it('executes the supported auto paste path', async () => {
    const options = createOptions()
    const automation = new ClipboardAutopasteAutomation(options)

    const result = await automation.handleCopyAndPasteRequest(
      { text: 'hello', delayMs: 0 },
      createContext()
    )

    expect(result).toEqual({ success: true })
    expect(mocks.clipboardWrite).toHaveBeenCalledWith({ text: 'hello', html: undefined })
    expect(mocks.coreBoxTrigger).toHaveBeenCalledWith(false)
    expect(mocks.getAutoPasteCapabilityPatch).toHaveBeenCalledOnce()
    expect(mocks.sendPlatformShortcut).toHaveBeenCalledWith('paste')
    expect(mocks.showInternalSystemNotification).not.toHaveBeenCalled()
  })

  it('reports a voice delivery failure while restoring every surviving clipboard format', async () => {
    vi.useFakeTimers()
    const snapshot = [
      { format: 'text/plain', data: Buffer.from('prior plain') },
      { format: 'text/html', data: Buffer.from('<b>prior rich</b>') },
      { format: 'application/x-app-state', data: Buffer.from([0, 255, 1]) }
    ]
    mocks.clipboardAvailableFormats.mockReturnValue(snapshot.map(({ format }) => format))
    mocks.clipboardReadBuffer.mockImplementation(
      (format: string) => snapshot.find((item) => item.format === format)?.data
    )
    mocks.clipboardWriteBuffer.mockImplementation((format: string) => {
      if (format === 'text/html') throw new Error('clipboard locked')
    })
    const automation = new ClipboardAutopasteAutomation(createOptions())

    try {
      const delivery = automation.handleVoiceTextRequest('voice text')
      await vi.runAllTimersAsync()
      await expect(delivery).resolves.toEqual({
        success: false,
        code: 'AUTO_PASTE_FAILED',
        message: 'clipboardActions.voiceClipboardNotRestored'
      })

      expect(mocks.clipboardClear).toHaveBeenCalledOnce()
      expect(mocks.clipboardWriteBuffer).toHaveBeenCalledWith('text/plain', snapshot[0].data)
      expect(mocks.clipboardWriteBuffer).toHaveBeenCalledWith('text/html', snapshot[1].data)
      expect(mocks.clipboardWriteBuffer).toHaveBeenCalledWith(
        'application/x-app-state',
        snapshot[2].data
      )
    } finally {
      vi.useRealTimers()
      mocks.clipboardReadBuffer.mockReset()
      mocks.clipboardWriteBuffer.mockReset()
    }
  })

  it('normalizes copy-and-paste payloads and reports auto paste failures', async () => {
    mocks.sendPlatformShortcut.mockRejectedValueOnce(new Error('paste failed'))
    const options = createOptions()
    const automation = new ClipboardAutopasteAutomation(options)

    const result = await automation.handleCopyAndPasteRequest(
      { text: 'hello', hideCoreBox: false, delayMs: 0 },
      createContext()
    )

    expect(result.success).toBe(false)
    expect(result.code).toBe('AUTO_PASTE_FAILED')
    expect(mocks.clipboardWrite).toHaveBeenCalledWith({ text: 'hello', html: undefined })
    expect(mocks.coreBoxTrigger).not.toHaveBeenCalled()
    expect(mocks.showInternalSystemNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'clipboard-auto-paste-failed:AUTO_PASTE_FAILED',
        level: 'error'
      })
    )
  })

  it('resolves typed auto-paste policies for darwin, win32, linux, degraded capabilities, and unsupported platforms', () => {
    expect(resolveClipboardAutoPastePolicy({ platform: 'darwin' })).toEqual({
      status: 'supported',
      platform: 'darwin',
      value: {
        method: 'applescript-keystroke',
        requiresCapabilityCheck: true,
        defaultDelayMs: 150
      }
    })

    expect(resolveClipboardAutoPastePolicy({ platform: 'win32' })).toEqual({
      status: 'supported',
      platform: 'win32',
      value: {
        method: 'powershell-sendkeys',
        requiresCapabilityCheck: true,
        defaultDelayMs: 150
      }
    })

    expect(
      resolveClipboardAutoPastePolicy({
        platform: 'linux',
        capabilitySupportLevel: 'best_effort',
        capabilityIssueCode: 'SIMULATED_PASTE',
        capabilityReason: 'Requires active focus'
      })
    ).toEqual({
      status: 'degraded',
      platform: 'linux',
      value: {
        method: 'xdotool-key',
        requiresCapabilityCheck: true,
        defaultDelayMs: 150
      },
      reasonCode: 'SIMULATED_PASTE',
      recovery: 'Requires active focus'
    })

    expect(
      resolveClipboardAutoPastePolicy({
        platform: 'linux',
        capabilitySupportLevel: 'unsupported',
        capabilityIssueCode: 'XDTOOL_MISSING',
        capabilityReason: 'Install xdotool'
      })
    ).toEqual({
      status: 'unsupported',
      platform: 'linux',
      reasonCode: 'XDTOOL_MISSING',
      recovery: 'Install xdotool'
    })

    expect(
      resolveClipboardAutoPastePolicy({
        platform: 'darwin',
        capabilitySupportLevel: 'best_effort'
      })
    ).toMatchObject({
      status: 'degraded',
      platform: 'darwin',
      reasonCode: CLIPBOARD_AUTOPASTE_DEGRADED_REASON_CODE
    })

    expect(
      resolveClipboardAutoPastePolicy({
        platform: 'win32',
        capabilitySupportLevel: 'unsupported'
      })
    ).toMatchObject({
      status: 'unsupported',
      platform: 'win32',
      reasonCode: CLIPBOARD_AUTOPASTE_CAPABILITY_UNSUPPORTED_REASON_CODE
    })

    expect(resolveClipboardAutoPastePolicy({ platform: 'freebsd' })).toEqual({
      status: 'unsupported',
      platform: 'freebsd',
      reasonCode: CLIPBOARD_AUTOPASTE_UNSUPPORTED_REASON_CODE,
      recovery:
        'Clipboard auto-paste is only supported on macOS, Windows, and Linux; copy-only mode remains available.'
    })
  })

  it('fails closed on unsupported platforms before querying capabilities or sending paste shortcuts', async () => {
    const options = createOptions({ platform: 'freebsd' })
    const automation = new ClipboardAutopasteAutomation(options)

    const result = await automation.handleCopyAndPasteRequest(
      { text: 'hello', hideCoreBox: false, delayMs: 0 },
      createContext()
    )

    expect(result.success).toBe(false)
    expect(result.code).toBe('AUTO_PASTE_FAILED')
    expect(mocks.getAutoPasteCapabilityPatch).not.toHaveBeenCalled()
    expect(mocks.sendPlatformShortcut).not.toHaveBeenCalled()
    expect(options.logError).toHaveBeenCalledWith(
      'Failed to simulate paste command',
      expect.objectContaining({
        meta: expect.objectContaining({
          platform: 'freebsd',
          code: 'AUTO_PASTE_FAILED'
        })
      })
    )
  })
})
