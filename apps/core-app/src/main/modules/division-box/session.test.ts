import { describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { DivisionBoxSession } from './session'
import { resolveDivisionBoxHeaderHeight, resolveDivisionBoxInitialWindowBounds } from './layout'

// talex-mica-electron reads app.commandLine in its module body, so importing
// ./session transitively crashes at collection with 'Cannot read properties of
// undefined' before a single test runs. Same stub the intelligence harness uses.
vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  WIN10: false,
  MicaBrowserWindow: class MicaBrowserWindow {},
  useMicaElectron: vi.fn()
}))

vi.mock('../plugin/plugin-module', () => ({
  pluginModule: { pluginManager: null }
}))

// createWindow acquires a pooled native window and announces the session on the division-box
// runtime; both are external to the session's own lifecycle logic.
const windowMocks = vi.hoisted(() => ({
  acquire: vi.fn(),
  release: vi.fn(),
  broadcastToWindow: vi.fn()
}))

vi.mock('./window-pool', () => ({
  windowPool: { acquire: windowMocks.acquire, release: windowMocks.release }
}))

vi.mock('../../core/runtime-accessor', () => ({
  getRegisteredMainRuntime: vi.fn(() => ({
    transport: { broadcastToWindow: windowMocks.broadcastToWindow }
  }))
}))

const WINDOW_WEB_CONTENTS_ID = 4210

interface DivisionBoxSessionHarness {
  session: DivisionBoxSession
  view: Electron.WebContentsView
  sendInputEvent: Mock
  touchWindow: {
    window: {
      isDestroyed: Mock<() => boolean>
      contentView: { removeChildView: (view: Electron.WebContentsView) => void }
      webContents: { id: number }
    }
  }
}

function createSession(
  removeChildView: (view: Electron.WebContentsView) => void
): DivisionBoxSessionHarness {
  const session = new DivisionBoxSession('transfer-test', {
    url: 'plugin://demo-plugin/index.html',
    title: 'Demo Plugin',
    pluginId: 'demo-plugin'
  })
  const sendInputEvent = vi.fn()
  const view = {
    webContents: {
      close: vi.fn(),
      isDestroyed: vi.fn(() => false),
      sendInputEvent
    }
  } as unknown as Electron.WebContentsView

  const touchWindow = {
    window: {
      isDestroyed: vi.fn(() => false),
      contentView: { removeChildView },
      webContents: { id: WINDOW_WEB_CONTENTS_ID }
    }
  }

  Reflect.set(session, 'touchWindow', touchWindow)
  Reflect.set(session, 'uiView', view)
  Reflect.set(session, 'attachedPlugin', { name: 'demo-plugin' })

  return { session, view, sendInputEvent, touchWindow }
}

describe('DivisionBoxSession transferred view release', () => {
  it('releases the exact transferred view without closing it', () => {
    const removeChildView = vi.fn()
    const { session, view } = createSession(removeChildView)

    expect(session.releaseExistingUIView(view)).toBe('released')
    expect(removeChildView).toHaveBeenCalledWith(view)
    expect(session.getUIView()).toBeNull()
    expect(session.getAttachedPlugin()).toBeNull()
    expect(view.webContents.close).not.toHaveBeenCalled()
  })

  it('reports failed ownership release and keeps the session reference', () => {
    const removeChildView = vi.fn(() => {
      throw new Error('remove failed')
    })
    const { session, view } = createSession(removeChildView)

    expect(session.releaseExistingUIView(view)).toBe('failed')
    expect(session.getUIView()).toBe(view)
    expect(session.getAttachedPlugin()).toMatchObject({ name: 'demo-plugin' })
    expect(view.webContents.close).not.toHaveBeenCalled()
  })
})

describe('DivisionBoxSession key forwarding', () => {
  const arrowRightEvent = {
    key: 'ArrowRight',
    code: 'ArrowRight',
    metaKey: true,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    repeat: false
  }

  it('replays a host key into the attached plugin view as keyDown + keyUp', () => {
    const { session, sendInputEvent } = createSession(vi.fn())

    expect(session.forwardKeyEventToUIView(arrowRightEvent)).toBe(true)
    expect(sendInputEvent.mock.calls).toEqual([
      [{ type: 'keyDown', keyCode: 'Right', modifiers: ['meta'] }],
      [{ type: 'keyUp', keyCode: 'Right', modifiers: ['meta'] }]
    ])
  })

  it('adds a char event only for single-character keys', () => {
    const { session, sendInputEvent } = createSession(vi.fn())

    const delivered = session.forwardKeyEventToUIView({
      key: 'a',
      code: 'KeyA',
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false
    })

    expect(delivered).toBe(true)
    expect(sendInputEvent.mock.calls).toEqual([
      [{ type: 'keyDown', keyCode: 'a', modifiers: [] }],
      [{ type: 'char', keyCode: 'a', modifiers: [] }],
      [{ type: 'keyUp', keyCode: 'a', modifiers: [] }]
    ])
  })

  it('reports no delivery and dispatches nothing when no UI view is attached', () => {
    const { session, sendInputEvent } = createSession(vi.fn())
    Reflect.set(session, 'uiView', null)

    expect(session.forwardKeyEventToUIView(arrowRightEvent)).toBe(false)
    expect(sendInputEvent).not.toHaveBeenCalled()
  })
})

describe('DivisionBoxSession window creation', () => {
  it('floats the window when the session config requests always-on-top', async () => {
    const setAlwaysOnTop = vi.fn()
    const browserWindow = {
      id: 42,
      setTitle: vi.fn(),
      getBounds: vi.fn(() => ({ x: 0, y: 0, width: 720, height: 500 })),
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      isFocused: vi.fn(() => true),
      show: vi.fn(),
      focus: vi.fn(),
      on: vi.fn(),
      once: vi.fn(),
      destroy: vi.fn(),
      setAlwaysOnTop,
      webContents: { id: 42 },
      contentView: { removeChildView: vi.fn() }
    }
    windowMocks.acquire.mockResolvedValue({ window: browserWindow })

    const session = new DivisionBoxSession('pin-test', {
      url: 'plugin://demo-plugin/index.html',
      title: 'Demo Plugin',
      pluginId: 'demo-plugin',
      alwaysOnTop: true
    })

    windowMocks.broadcastToWindow.mockClear()
    await session.createWindow()

    // A 'floating' level (not a bare true) is what keeps the preview above ordinary app windows.
    expect(setAlwaysOnTop).toHaveBeenCalledWith(true, 'floating')
    expect(session.getShellMode()).toBe('thin-header')
    expect(session.isSingleProcessDeclarative()).toBe(false)
    expect(windowMocks.acquire).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'thin-header',
        sessionId: 'pin-test'
      })
    )
    expect(windowMocks.broadcastToWindow).not.toHaveBeenCalled()
  })

  it('uses corebox-shell single-process mode for detached declarative plugins', async () => {
    const browserWindow = {
      id: 43,
      setTitle: vi.fn(),
      getBounds: vi.fn(() => ({ x: 0, y: 0, width: 720, height: 500 })),
      isDestroyed: vi.fn(() => false),
      isVisible: vi.fn(() => true),
      isFocused: vi.fn(() => true),
      show: vi.fn(),
      focus: vi.fn(),
      on: vi.fn(),
      once: vi.fn(),
      off: vi.fn(),
      destroy: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      webContents: { id: 43 },
      contentView: { removeChildView: vi.fn() }
    }
    windowMocks.acquire.mockResolvedValue({ window: browserWindow })

    const session = new DivisionBoxSession('declarative-test', {
      url: 'tuff://detached',
      title: 'Detached Declarative',
      pluginId: 'touch-quick-actions'
    })
    expect(session.getShellMode()).toBe('corebox-shell')
    expect(session.isSingleProcessDeclarative()).toBe(true)

    windowMocks.broadcastToWindow.mockClear()
    await session.createWindow()
    expect(windowMocks.acquire).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'corebox-shell',
        sessionId: 'declarative-test'
      })
    )
    expect(windowMocks.broadcastToWindow).toHaveBeenCalledTimes(1)
  })

  it('notifies DESTROY listeners before clearing them and ignores non-finite opacity', async () => {
    const setOpacity = vi.fn()
    const { session, touchWindow } = createSession(vi.fn())
    Object.assign(touchWindow.window, { setOpacity, destroy: vi.fn() })

    session.setOpacity(Number.NaN)
    session.setOpacity(Number.POSITIVE_INFINITY)
    expect(setOpacity).not.toHaveBeenCalled()

    session.setOpacity(0.75)
    expect(setOpacity).toHaveBeenCalledWith(0.75)

    const events: string[] = []
    session.onStateChange((event) => {
      events.push(event.newState)
    })

    await session.destroy()
    await session.destroy()
    expect(events).toEqual(['destroy'])
  })
})

describe('DivisionBoxSession window webContents identity', () => {
  it('reports the owning window webContents id while the window is alive', () => {
    const { session } = createSession(vi.fn())

    expect(session.getWindowWebContentsId()).toBe(WINDOW_WEB_CONTENTS_ID)
  })

  it('reports null once the owning window is destroyed', () => {
    const { session, touchWindow } = createSession(vi.fn())
    touchWindow.window.isDestroyed.mockReturnValue(true)

    expect(session.getWindowWebContentsId()).toBeNull()
  })
})

describe('resolveDivisionBoxHeaderHeight', () => {
  it('keeps the default header height unless header is explicitly hidden', () => {
    expect(resolveDivisionBoxHeaderHeight({})).toBe(64)
    expect(resolveDivisionBoxHeaderHeight({ header: { show: true } })).toBe(64)
    expect(resolveDivisionBoxHeaderHeight({ header: { show: false } })).toBe(0)
  })
})

describe('resolveDivisionBoxInitialWindowBounds', () => {
  it('adds DivisionBox header height back to preserved detached content bounds', () => {
    expect(
      resolveDivisionBoxInitialWindowBounds(
        {
          initialBounds: {
            width: 720,
            height: 544
          }
        },
        { x: 20, y: 40, width: 720, height: 500 }
      )
    ).toEqual({ x: 20, y: 40, width: 720, height: 608 })
  })

  it('keeps explicit screen coordinates and honors hidden header sessions', () => {
    expect(
      resolveDivisionBoxInitialWindowBounds(
        {
          header: { show: false },
          initialBounds: {
            x: -320,
            y: 0,
            width: 680,
            height: 420
          }
        },
        { x: 20, y: 40, width: 720, height: 500 }
      )
    ).toEqual({ x: -320, y: 0, width: 680, height: 420 })
  })

  it('falls back to current bounds for invalid hints', () => {
    expect(
      resolveDivisionBoxInitialWindowBounds(
        {
          initialBounds: {
            width: 0,
            height: Number.NaN
          }
        },
        { x: 20, y: 40, width: 720, height: 500 }
      )
    ).toEqual({ x: 20, y: 40, width: 720, height: 500 })
  })
})
