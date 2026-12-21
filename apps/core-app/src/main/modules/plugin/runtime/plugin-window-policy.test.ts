import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setPermissionModule } from '../../permission'
import {
  createPluginViewNavigationPolicy,
  executePluginWindowCommand,
  installPluginViewNavigationPolicy,
  isPluginViewNavigationAllowed,
  isPluginViewResourceAllowed,
  normalizePluginWindowCommand,
  normalizePluginWindowOptions,
  normalizePluginWindowRequest,
  resolveLocalPluginWindowTarget,
  translateLegacyWindowProperty
} from './plugin-window-policy'

const tempDirs: string[] = []

async function createPluginRoot(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-window-policy-'))
  tempDirs.push(root)
  await fs.writeFile(path.join(root, 'index.html'), '<html></html>')
  return root
}

afterEach(async () => {
  setPermissionModule(null as never)
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

describe('plugin window policy', () => {
  it('resolves only canonical local HTML files inside the plugin root', async () => {
    const root = await createPluginRoot()
    const canonicalTarget = await fs.realpath(path.join(root, 'index.html'))

    await expect(resolveLocalPluginWindowTarget(root, 'index.html')).resolves.toBe(canonicalTarget)
    for (const remoteTarget of [
      'https://example.test',
      'http://example.test',
      '//example.test/view',
      'javascript:alert(1)'
    ]) {
      await expect(resolveLocalPluginWindowTarget(root, remoteTarget)).rejects.toMatchObject({
        code: 'PLUGIN_WINDOW_REMOTE_URL_DENIED'
      })
    }
    await expect(resolveLocalPluginWindowTarget(root, '../index.html')).rejects.toMatchObject({
      code: 'PLUGIN_WINDOW_PATH_OUTSIDE_ROOT'
    })
    await fs.writeFile(path.join(root, 'notes.txt'), 'not html')
    await fs.mkdir(path.join(root, 'view-dir'))
    await expect(resolveLocalPluginWindowTarget(root, 'notes.txt')).rejects.toMatchObject({
      code: 'PLUGIN_WINDOW_TARGET_INVALID'
    })
    await expect(resolveLocalPluginWindowTarget(root, 'view-dir')).rejects.toMatchObject({
      code: 'PLUGIN_WINDOW_TARGET_INVALID'
    })
  })

  it('rejects symlink escapes', async () => {
    const root = await createPluginRoot()
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'plugin-window-outside-'))
    tempDirs.push(outside)
    const outsideFile = path.join(outside, 'outside.html')
    await fs.writeFile(outsideFile, '<html></html>')
    await fs.symlink(outsideFile, path.join(root, 'linked.html'))

    await expect(resolveLocalPluginWindowTarget(root, 'linked.html')).rejects.toMatchObject({
      code: 'PLUGIN_WINDOW_PATH_OUTSIDE_ROOT'
    })
  })

  it('accepts only the reviewed BrowserWindow option subset', () => {
    expect(
      normalizePluginWindowOptions({
        width: 640,
        height: 480,
        x: 10,
        y: 20,
        title: 'Plugin',
        resizable: true,
        alwaysOnTop: false,
        visible: true
      })
    ).toEqual({
      width: 640,
      height: 480,
      x: 10,
      y: 20,
      title: 'Plugin',
      resizable: true,
      alwaysOnTop: false,
      visible: true
    })

    for (const unsafeOptions of [
      { webPreferences: {} },
      { preload: '/tmp/evil.js' },
      { partition: 'persist:evil' },
      { session: {} },
      { kiosk: true },
      { fullscreen: true },
      { parent: {} },
      { modal: true },
      { unknownOption: true }
    ]) {
      expect(() => normalizePluginWindowOptions(unsafeOptions)).toThrowError(
        expect.objectContaining({ code: 'PLUGIN_WINDOW_OPTIONS_INVALID' })
      )
    }
  })

  it('rejects legacy top-level URLs and Electron constructor options', () => {
    expect(() => normalizePluginWindowRequest({ url: 'https://example.test' })).toThrowError(
      expect.objectContaining({ code: 'PLUGIN_WINDOW_REMOTE_URL_DENIED' })
    )
    expect(() =>
      normalizePluginWindowRequest({ file: 'index.html', webPreferences: {} })
    ).toThrowError(expect.objectContaining({ code: 'PLUGIN_WINDOW_OPTIONS_INVALID' }))
  })

  it('validates and executes only the typed command union', () => {
    const calls: unknown[][] = []
    const win = {
      focus: (...args: unknown[]) => calls.push(['focus', ...args]),
      close: (...args: unknown[]) => calls.push(['close', ...args]),
      setBounds: (...args: unknown[]) => calls.push(['setBounds', ...args]),
      setAlwaysOnTop: (...args: unknown[]) => calls.push(['setAlwaysOnTop', ...args])
    }

    const command = normalizePluginWindowCommand({
      type: 'setBounds',
      bounds: { x: 12, width: 600, height: 400 }
    })
    executePluginWindowCommand(win, command)

    expect(calls).toEqual([['setBounds', { x: 12, width: 600, height: 400 }]])
    expect(() => normalizePluginWindowCommand({ type: 'openDevTools' })).toThrowError(
      expect.objectContaining({ code: 'PLUGIN_WINDOW_COMMAND_REMOVED' })
    )
  })

  it('translates only exact legacy command shapes', () => {
    expect(translateLegacyWindowProperty({ window: { setAlwaysOnTop: [true] } })).toEqual({
      type: 'setAlwaysOnTop',
      value: true
    })
    expect(() => translateLegacyWindowProperty({ window: { focus: [], close: [] } })).toThrowError(
      expect.objectContaining({ code: 'PLUGIN_WINDOW_COMMAND_REMOVED' })
    )
    expect(() => translateLegacyWindowProperty({ webContents: { openDevTools: [] } })).toThrowError(
      expect.objectContaining({ code: 'PLUGIN_WINDOW_COMMAND_REMOVED' })
    )
  })

  it('allows local navigation only to the canonical entry and local resources inside root', async () => {
    const root = await createPluginRoot()
    await fs.mkdir(path.join(root, 'assets'))
    await fs.writeFile(path.join(root, 'assets', 'app.js'), 'export {}')
    const entry = await fs.realpath(path.join(root, 'index.html'))
    const policy = await createPluginViewNavigationPolicy({
      pluginRoot: root,
      targetUrl: pathToFileURL(entry).href
    })

    expect(isPluginViewNavigationAllowed(policy, `${policy.entryUrl}#route`)).toBe(true)
    expect(
      isPluginViewNavigationAllowed(policy, new URL('file:///tmp/outside.html').toString())
    ).toBe(false)
    expect(
      isPluginViewResourceAllowed(policy, pathToFileURL(path.join(root, 'assets/app.js')).href)
    ).toBe(true)
    expect(isPluginViewResourceAllowed(policy, 'https://example.test/app.js')).toBe(false)
  })

  it('allows tfile resources only while the current plugin has fs.tfile', async () => {
    const root = await createPluginRoot()
    const entry = await fs.realpath(path.join(root, 'index.html'))
    const policy = await createPluginViewNavigationPolicy({
      pluginRoot: root,
      targetUrl: pathToFileURL(entry).href,
      permissionScope: { pluginId: 'clipboard-history', sdkapi: 260713 }
    })
    const checkPermission = vi.fn(() => ({ allowed: false }))
    setPermissionModule({ checkPermission } as never)

    expect(isPluginViewResourceAllowed(policy, 'tfile:///tmp/preview.png')).toBe(false)
    checkPermission.mockReturnValue({ allowed: true })
    expect(isPluginViewResourceAllowed(policy, 'tfile:///tmp/preview.png')).toBe(true)
    expect(checkPermission).toHaveBeenLastCalledWith('clipboard-history', 'fs:tfile', 260713)
  })

  it('allows development navigation and resources only on the configured loopback origin', async () => {
    const root = await createPluginRoot()
    const policy = await createPluginViewNavigationPolicy({
      pluginRoot: root,
      targetUrl: 'http://127.0.0.1:5173/view',
      devAddress: 'http://127.0.0.1:5173/',
      appIsPackaged: false,
      pluginDevEnabled: true,
      pluginDevSource: true
    })

    expect(isPluginViewNavigationAllowed(policy, 'http://127.0.0.1:5173/other')).toBe(true)
    expect(isPluginViewNavigationAllowed(policy, 'http://localhost:5173/other')).toBe(false)
    expect(isPluginViewResourceAllowed(policy, 'ws://127.0.0.1:5173/hmr')).toBe(true)
    expect(isPluginViewResourceAllowed(policy, 'https://example.test/app.js')).toBe(false)
  })

  it('rejects custom protocols and binds session requests to the owner WebContents', async () => {
    const root = await createPluginRoot()
    const entry = await fs.realpath(path.join(root, 'index.html'))
    const assetPath = path.join(root, 'asset.js')
    await fs.writeFile(assetPath, 'export {}')
    const policy = await createPluginViewNavigationPolicy({
      pluginRoot: root,
      targetUrl: pathToFileURL(entry).href
    })

    for (const target of [
      'atom:///tmp/secret',
      'tfile:///tmp/secret',
      'javascript:alert(1)',
      'https://example.test/resource'
    ]) {
      expect(isPluginViewResourceAllowed(policy, target)).toBe(false)
    }

    const listeners = new Map<string, (...args: unknown[]) => void>()
    const sessionListeners = new Map<string, (...args: unknown[]) => void>()
    let beforeRequest:
      | ((
          details: { url: string; webContentsId?: number },
          callback: (result: { cancel: boolean }) => void
        ) => void)
      | undefined
    const webContents = {
      id: 42,
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) =>
        listeners.set(event, handler)
      ),
      once: vi.fn((event: string, handler: (...args: unknown[]) => void) =>
        listeners.set(event, handler)
      ),
      setWindowOpenHandler: vi.fn(),
      session: {
        on: vi.fn((event: string, handler: (...args: unknown[]) => void) =>
          sessionListeners.set(event, handler)
        ),
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        webRequest: {
          onBeforeRequest: vi.fn((_filter: unknown, handler: typeof beforeRequest) => {
            beforeRequest = handler
          })
        }
      }
    }

    installPluginViewNavigationPolicy(webContents as never, policy)

    const attachEvent = { preventDefault: vi.fn() }
    listeners.get('will-attach-webview')?.(attachEvent, {}, { src: pathToFileURL(entry).href })
    expect(attachEvent.preventDefault).toHaveBeenCalledOnce()

    const frameEvent = { preventDefault: vi.fn() }
    listeners.get('will-frame-navigate')?.({
      url: 'https://example.test/frame',
      isMainFrame: false,
      preventDefault: frameEvent.preventDefault
    })
    expect(frameEvent.preventDefault).toHaveBeenCalledOnce()

    const downloadEvent = { preventDefault: vi.fn() }
    sessionListeners.get('will-download')?.(downloadEvent, {}, { id: 42 })
    expect(downloadEvent.preventDefault).toHaveBeenCalledOnce()

    const ownerResult = vi.fn()
    beforeRequest?.({ url: pathToFileURL(assetPath).href, webContentsId: 42 }, ownerResult)
    expect(ownerResult).toHaveBeenCalledWith({ cancel: false })

    const foreignResult = vi.fn()
    beforeRequest?.({ url: pathToFileURL(assetPath).href, webContentsId: 99 }, foreignResult)
    expect(foreignResult).toHaveBeenCalledWith({ cancel: true })
  })

  it('rejects non-loopback development origins', async () => {
    const root = await createPluginRoot()

    await expect(
      createPluginViewNavigationPolicy({
        pluginRoot: root,
        targetUrl: 'https://example.test/view',
        devAddress: 'https://example.test/',
        appIsPackaged: false,
        pluginDevEnabled: true,
        pluginDevSource: true
      })
    ).rejects.toMatchObject({ code: 'PLUGIN_WINDOW_REMOTE_URL_DENIED' })
  })

  it('supports multiple concurrent views sharing one persistent plugin session without blocking or double-registering tfile', async () => {
    const root = await createPluginRoot()
    const entry = await fs.realpath(path.join(root, 'index.html'))
    const assetA = path.join(root, 'a.js')
    const assetB = path.join(root, 'b.js')
    await fs.writeFile(assetA, 'export const a = 1')
    await fs.writeFile(assetB, 'export const b = 2')

    const policyA = await createPluginViewNavigationPolicy({
      pluginRoot: root,
      targetUrl: pathToFileURL(entry).href
    })
    const policyB = await createPluginViewNavigationPolicy({
      pluginRoot: root,
      targetUrl: pathToFileURL(entry).href
    })

    let protocolRegistered = false
    const handle = vi.fn(() => {
      if (protocolRegistered) {
        throw new Error('Failed to register protocol: tfile')
      }
      protocolRegistered = true
    })
    const unhandle = vi.fn(() => {
      protocolRegistered = false
    })
    const downloadListeners = new Set<(...args: unknown[]) => void>()
    let beforeRequest:
      | ((
          details: { url: string; webContentsId?: number },
          callback: (result: { cancel: boolean }) => void
        ) => void)
      | undefined
    const sharedSession = {
      protocol: { handle, unhandle },
      on: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        if (event === 'will-download') downloadListeners.add(handler)
      }),
      removeListener: vi.fn((event: string, handler: (...args: unknown[]) => void) => {
        if (event === 'will-download') downloadListeners.delete(handler)
      }),
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
      webRequest: {
        onBeforeRequest: vi.fn((_filter: unknown, handler: typeof beforeRequest) => {
          beforeRequest = handler
        })
      }
    }

    const createMockWebContents = (id: number) => {
      const onceListeners = new Map<string, (...args: unknown[]) => void>()
      return {
        id,
        on: vi.fn(),
        once: vi.fn((event: string, handler: (...args: unknown[]) => void) =>
          onceListeners.set(event, handler)
        ),
        setWindowOpenHandler: vi.fn(),
        session: sharedSession,
        emitOnce: (event: string) => onceListeners.get(event)?.()
      }
    }

    const viewA = createMockWebContents(42)
    const viewB = createMockWebContents(43)

    installPluginViewNavigationPolicy(viewA as never, policyA)
    expect(() => installPluginViewNavigationPolicy(viewB as never, policyB)).not.toThrow()
    expect(handle).toHaveBeenCalledTimes(1)
    expect(downloadListeners.size).toBe(1)

    const resultA = vi.fn()
    beforeRequest?.({ url: pathToFileURL(assetA).href, webContentsId: 42 }, resultA)
    expect(resultA).toHaveBeenCalledWith({ cancel: false })

    const resultB = vi.fn()
    beforeRequest?.({ url: pathToFileURL(assetB).href, webContentsId: 43 }, resultB)
    expect(resultB).toHaveBeenCalledWith({ cancel: false })

    const foreignResult = vi.fn()
    beforeRequest?.({ url: pathToFileURL(assetA).href, webContentsId: 99 }, foreignResult)
    expect(foreignResult).toHaveBeenCalledWith({ cancel: true })

    // Destroying viewA revokes viewA while keeping viewB and shared tfile/download guards active.
    viewA.emitOnce('destroyed')
    expect(unhandle).not.toHaveBeenCalled()
    expect(downloadListeners.size).toBe(1)

    const revokedA = vi.fn()
    beforeRequest?.({ url: pathToFileURL(assetA).href, webContentsId: 42 }, revokedA)
    expect(revokedA).toHaveBeenCalledWith({ cancel: true })

    const survivingB = vi.fn()
    beforeRequest?.({ url: pathToFileURL(assetB).href, webContentsId: 43 }, survivingB)
    expect(survivingB).toHaveBeenCalledWith({ cancel: false })

    // Destroying the last view on the session cleans up the shared protocol and download guard.
    viewB.emitOnce('destroyed')
    expect(unhandle).toHaveBeenCalledTimes(1)
    expect(downloadListeners.size).toBe(0)

    const revokedB = vi.fn()
    beforeRequest?.({ url: pathToFileURL(assetB).href, webContentsId: 43 }, revokedB)
    expect(revokedB).toHaveBeenCalledWith({ cancel: true })
  })
})
