import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const windowPoolMocks = vi.hoisted(() => {
  class MockBrowserWindow {
    id: number
    destroyed = false
    hidden = false
    alwaysOnTop = false
    opacity = 1
    readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>()

    constructor(id: number) {
      this.id = id
    }

    isDestroyed() {
      return this.destroyed
    }

    hide() {
      this.hidden = true
    }

    setAlwaysOnTop(flag: boolean) {
      this.alwaysOnTop = flag
    }

    setOpacity(value: number) {
      this.opacity = value
    }

    destroy() {
      this.destroyed = true
      for (const fn of [...(this.listeners.get('closed') ?? [])]) fn()
    }

    on(event: string, listener: (...args: unknown[]) => void) {
      const set = this.listeners.get(event) ?? new Set()
      set.add(listener)
      this.listeners.set(event, set)
      return this
    }
  }

  let nextId = 100
  const createdWindows: MockTouchWindow[] = []

  class MockTouchWindow {
    readonly window: MockBrowserWindow
    readonly loadedUrls: string[] = []
    readonly loadedFiles: string[] = []

    constructor(readonly options: unknown) {
      this.window = new MockBrowserWindow(++nextId)
      createdWindows.push(this)
    }

    async loadURL(url: string) {
      this.loadedUrls.push(url)
    }

    async loadFile(filePath: string) {
      this.loadedFiles.push(filePath)
    }
  }

  return { MockTouchWindow, createdWindows }
})

vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  WIN10: false,
  MicaBrowserWindow: class MicaBrowserWindow {},
  useMicaElectron: vi.fn()
}))

vi.mock('../../config/default', () => ({
  DivisionBoxWindowOption: { width: 720, height: 500 }
}))

vi.mock('../../core/touch-window', () => ({
  TouchWindow: windowPoolMocks.MockTouchWindow,
  markTouchWindowRenderFailureDegraded: vi.fn(),
  unmarkTouchWindowRenderFailureDegraded: vi.fn()
}))

vi.mock('../../utils/dev-process-manager', () => ({
  devProcessManager: {
    isShuttingDownProcess: () => false
  }
}))

let mockedCoreBoxRendererPath = '/built/renderer/index.html'
vi.mock('../../utils/renderer-url', () => ({
  isDevMode: () => false,
  getCoreBoxRendererPath: () => mockedCoreBoxRendererPath,
  getCoreBoxRendererUrl: () => 'http://localhost:5173/corebox.html'
}))

import { RAW_MAIN_PROCESS_CHANNEL } from '../../../shared/ipc/raw-channel'
import {
  buildThinDivisionBoxShellHtml,
  buildThinDivisionBoxShellUrl,
  isSingleProcessDeclarativeConfig,
  resolveDivisionBoxShellMode,
  resolveLeanCoreBoxRendererPath
} from './thin-shell'
import { DivisionBoxWindowPool } from './window-pool'

const tempDirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  windowPoolMocks.createdWindows.length = 0
  Reflect.set(DivisionBoxWindowPool, 'instance', null)
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('DivisionBox thin shell & declarative single-process mode', () => {
  it('routes webcontent sessions to thin-header and detached declarative/input sessions to corebox-shell', () => {
    expect(
      resolveDivisionBoxShellMode({
        url: 'plugin://demo-plugin/index.html'
      })
    ).toBe('thin-header')
    expect(
      isSingleProcessDeclarativeConfig({
        url: 'plugin://demo-plugin/index.html'
      })
    ).toBe(false)

    expect(
      resolveDivisionBoxShellMode({
        url: 'tuff://detached?plugin=touch-quick-actions'
      })
    ).toBe('corebox-shell')
    expect(
      isSingleProcessDeclarativeConfig({
        url: 'tuff://detached?plugin=touch-quick-actions'
      })
    ).toBe(true)

    expect(
      resolveDivisionBoxShellMode({
        url: 'plugin://demo-plugin/index.html',
        ui: { showInput: true }
      })
    ).toBe('corebox-shell')
  })

  it('generates a compact XSS-safe zero-framework thin header shell', () => {
    const html = buildThinDivisionBoxShellHtml({
      sessionId: 'sess-"<script>',
      title: 'My <script>alert(1)</script> Box',
      headerHeight: 64,
      isDark: true,
      alwaysOnTop: true,
      platform: 'darwin'
    })

    expect(Buffer.byteLength(html, 'utf8')).toBeLessThan(4096)
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('My &lt;script&gt;alert(1)&lt;/script&gt; Box')
    expect(html).toContain('data-pinned="true"')
    expect(buildThinDivisionBoxShellUrl({ headerHeight: 64, title: 'Demo' })).toMatch(
      /^data:text\/html;charset=utf-8,/
    )

    const headlessHtml = buildThinDivisionBoxShellHtml({ headerHeight: 0 })
    expect(Buffer.byteLength(headlessHtml, 'utf8')).toBeLessThan(300)
  })

  it('sends standard main-process toggle-pin envelope and cleans up listeners on reply and timeout', () => {
    vi.useFakeTimers()
    const html = buildThinDivisionBoxShellHtml({
      sessionId: 'division-box-42',
      title: 'Demo',
      headerHeight: 64,
      alwaysOnTop: false
    })
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/)
    expect(scriptMatch?.[1]).toBeTruthy()

    const attrs = new Map<string, Map<string, string>>([
      ['hdr', new Map([['data-session', 'division-box-42']])],
      ['tuff-div-pin', new Map([['data-pinned', 'false']])]
    ])
    const clickHandlers = new Map<string, () => void>()
    const makeEl = (id: string) => ({
      textContent: '',
      getAttribute: (key: string) => attrs.get(id)?.get(key) ?? null,
      setAttribute: (key: string, val: string) => {
        const map = attrs.get(id) ?? new Map<string, string>()
        map.set(key, val)
        attrs.set(id, map)
      },
      addEventListener: (event: string, fn: () => void) => {
        if (event === 'click') clickHandlers.set(id, fn)
      }
    })

    const sent: Array<{ channel: string; payload: Record<string, unknown> }> = []
    const ipcListeners = new Map<string, Set<(_ev: unknown, msg: unknown) => void>>()
    const ipcRenderer = {
      send: vi.fn((channel: string, payload: Record<string, unknown>) => {
        sent.push({ channel, payload })
      }),
      on: vi.fn((channel: string, fn: (_ev: unknown, msg: unknown) => void) => {
        const set = ipcListeners.get(channel) ?? new Set()
        set.add(fn)
        ipcListeners.set(channel, set)
        return () => set.delete(fn)
      }),
      removeListener: vi.fn((channel: string, fn: (_ev: unknown, msg: unknown) => void) => {
        ipcListeners.get(channel)?.delete(fn)
      })
    }
    const closeWindow = vi.fn()
    const sandboxWindow: Record<string, unknown> = {
      electron: { ipcRenderer },
      close: closeWindow
    }
    const sandbox = {
      window: sandboxWindow,
      document: {
        title: 'Demo',
        documentElement: { classList: { toggle: vi.fn() }, dataset: {} },
        getElementById: (id: string) => makeEl(id),
        querySelector: (selector: string) => (selector === '.hdr' ? makeEl('hdr') : null)
      },
      Date,
      setTimeout,
      clearTimeout
    }
    vm.runInNewContext(scriptMatch![1], sandbox)

    // 1. Click pin button -> sends canonical main-process request envelope (no ipcRenderer.invoke!)
    clickHandlers.get('tuff-div-pin')?.()
    expect(sent).toHaveLength(1)
    expect(sent[0].channel).toBe(RAW_MAIN_PROCESS_CHANNEL)
    expect(sent[0].payload).toMatchObject({
      code: 200,
      name: 'division-box:window:toggle-pin',
      data: { sessionId: 'division-box-42' },
      header: { status: 'request', type: 'main' },
      sync: {
        id: expect.any(String),
        timeStamp: expect.any(Number),
        timeout: 5000
      }
    })
    expect(ipcListeners.get(RAW_MAIN_PROCESS_CHANNEL)?.size).toBe(1)

    // 2. Matching reply updates data-pinned and removes listener
    const reqId = (sent[0].payload.sync as { id: string }).id
    for (const listener of [...(ipcListeners.get(RAW_MAIN_PROCESS_CHANNEL) ?? [])]) {
      listener(undefined, {
        code: 200,
        name: 'division-box:window:toggle-pin',
        header: { status: 'reply', type: 'main' },
        sync: { id: reqId, timeStamp: Date.now(), timeout: 5000 },
        data: { success: true, data: { isPinned: true } }
      })
    }
    expect(attrs.get('tuff-div-pin')?.get('data-pinned')).toBe('true')
    expect(ipcListeners.get(RAW_MAIN_PROCESS_CHANNEL)?.size).toBe(0)

    // 3. Unanswered request cleans up listener on timeout
    clickHandlers.get('tuff-div-pin')?.()
    expect(ipcListeners.get(RAW_MAIN_PROCESS_CHANNEL)?.size).toBe(1)
    vi.advanceTimersByTime(5000)
    expect(ipcListeners.get(RAW_MAIN_PROCESS_CHANNEL)?.size).toBe(0)

    // 4. Close button calls window.close()
    clickHandlers.get('tuff-div-close')?.()
    expect(closeWindow).toHaveBeenCalledTimes(1)
  })

  it('prefers lean corebox.html when built alongside index.html', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'tuff-corebox-entry-'))
    tempDirs.push(dir)
    const indexPath = path.join(dir, 'index.html')
    const coreboxPath = path.join(dir, 'corebox.html')
    writeFileSync(indexPath, '<html></html>')

    expect(resolveLeanCoreBoxRendererPath(indexPath)).toBe(indexPath)
    writeFileSync(coreboxPath, '<html></html>')
    expect(resolveLeanCoreBoxRendererPath(indexPath)).toBe(coreboxPath)
  })

  it('pools at most one recycled thin-header window without prewarming at boot and reaps it on idle', async () => {
    vi.useFakeTimers()
    const pool = DivisionBoxWindowPool.getInstance()
    await pool.initialize()

    // Zero prewarmed windows at boot
    expect(windowPoolMocks.createdWindows).toHaveLength(0)
    expect(pool.getStats()).toMatchObject({ poolSize: 0, activeCount: 0 })

    // Thin-header acquire loads data:text/html shell instead of full Vue SPA
    const first = await pool.acquire({
      mode: 'thin-header',
      sessionId: 'session-1',
      config: { url: 'plugin://demo/index.html', title: 'First Box' }
    })
    expect(windowPoolMocks.createdWindows).toHaveLength(1)
    expect(windowPoolMocks.createdWindows[0].loadedUrls[0]).toMatch(
      /^data:text\/html;charset=utf-8,/
    )
    expect(windowPoolMocks.createdWindows[0].loadedFiles).toEqual([])

    // Releasing as reusable thin shell caches 1 window instead of destroying it
    pool.release(first.window, { reusableThinShell: true })
    expect(first.window.isDestroyed()).toBe(false)
    expect(pool.getStats()).toMatchObject({ poolSize: 1, activeCount: 0 })

    // Next thin-header acquire reuses the warm window with ZERO new TouchWindow construction
    const second = await pool.acquire({
      mode: 'thin-header',
      sessionId: 'session-2',
      config: { url: 'plugin://demo/index.html', title: 'Second Box' }
    })
    expect(second).toBe(first)
    expect(windowPoolMocks.createdWindows).toHaveLength(1)
    expect(windowPoolMocks.createdWindows[0].loadedUrls).toHaveLength(2)
    expect(pool.getStats()).toMatchObject({ poolSize: 0, activeCount: 1 })

    // Release back to idle pool, then verify 60s idle reap destroys it automatically
    pool.release(second.window, { reusableThinShell: true })
    expect(pool.getStats().poolSize).toBe(1)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(second.window.isDestroyed()).toBe(true)
    expect(pool.getStats().poolSize).toBe(0)

    // Declarative single-process corebox-shell loads lean corebox.html when present
    const dir = mkdtempSync(path.join(tmpdir(), 'tuff-lean-corebox-'))
    tempDirs.push(dir)
    const indexPath = path.join(dir, 'index.html')
    const coreboxPath = path.join(dir, 'corebox.html')
    writeFileSync(indexPath, '<html></html>')
    writeFileSync(coreboxPath, '<html></html>')
    mockedCoreBoxRendererPath = indexPath

    const declarative = await pool.acquire({
      mode: 'corebox-shell',
      sessionId: 'session-3',
      config: { url: 'tuff://detached', title: 'Detached Declarative' }
    })
    expect(windowPoolMocks.createdWindows).toHaveLength(2)
    expect(windowPoolMocks.createdWindows[1].loadedFiles).toEqual([coreboxPath])

    pool.destroy()
    expect(declarative.window.isDestroyed()).toBe(true)
  })
})
