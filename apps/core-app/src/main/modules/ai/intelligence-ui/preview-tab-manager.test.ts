import { Buffer } from 'node:buffer'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  normalizePreviewTarget,
  PREVIEW_DEVICE_PRESET_IDS,
  PREVIEW_EVALUATE_MAX_EXPRESSION_CHARS,
  PREVIEW_EVALUATE_MAX_RESULT_BYTES,
  PREVIEW_MAX_GLOBAL_TABS,
  PREVIEW_MAX_TABS_PER_THREAD,
  PREVIEW_SNAPSHOT_MAX_BYTES,
  PreviewError,
  PreviewTabManager,
  type PreviewCdpEventListener,
  type PreviewTabDriver
} from './preview-tab-manager'

const VALID_PNG = Buffer.from([
  0x89,
  0x50,
  0x4e,
  0x47,
  0x0d,
  0x0a,
  0x1a,
  0x0a,
  0x00,
  0x00,
  0x00,
  0x0d,
  0x49,
  0x48,
  0x44,
  0x52,
  0x00,
  0x00,
  0x02,
  0xd8, // width = 728
  0x00,
  0x00,
  0x01,
  0x90 // height = 400
])

interface MockDriverController {
  driver: PreviewTabDriver
  commands: Array<{ method: string; params?: Record<string, unknown> }>
  emit: (method: string, params: Record<string, unknown>) => void
  setUrl: (url: string) => void
  setTitle: (title: string) => void
  setAxNodes: (nodes: unknown[]) => void
  setEvalHandler: (fn: (expr: string) => unknown) => void
}

function createMockDriver(tabId: string): MockDriverController {
  const listeners = new Set<PreviewCdpEventListener>()
  const commands: Array<{ method: string; params?: Record<string, unknown> }> = []
  let url = 'about:blank'
  let title = 'Blank'
  let destroyed = false
  let axNodes: unknown[] = [
    {
      nodeId: '1',
      role: { value: 'RootWebArea' },
      name: { value: 'Demo App' },
      childIds: ['2', '3', '4', '5']
    },
    {
      nodeId: '2',
      role: { value: 'button' },
      name: { value: 'Submit' },
      backendDOMNodeId: 101
    },
    {
      nodeId: '3',
      role: { value: 'textbox' },
      name: { value: 'Email' },
      value: { value: '' },
      backendDOMNodeId: 102
    },
    {
      nodeId: '4',
      role: { value: 'combobox' },
      name: { value: 'Country' },
      backendDOMNodeId: 103
    },
    {
      nodeId: '5',
      role: { value: 'button' },
      name: { value: 'Upload File' },
      backendDOMNodeId: 104,
      frameId: 'subframe-1'
    }
  ]

  let evalHandler: (expr: string) => unknown = () => ({ value: true })

  const driver: PreviewTabDriver = {
    id: tabId,
    async sendCommand<T = Record<string, unknown>>(
      method: string,
      params?: Record<string, unknown>
    ): Promise<T> {
      commands.push({ method, params })
      if (method === 'Accessibility.getFullAXTree') {
        return { nodes: axNodes } as T
      }
      if (method === 'DOM.getBoxModel') {
        const nodeId = Number(params?.backendNodeId ?? 100)
        const base = (nodeId - 100) * 50
        return {
          model: { border: [base, base, base + 40, base, base + 40, base + 20, base, base + 20] }
        } as T
      }
      if (method === 'DOM.resolveNode') {
        return { object: { objectId: `obj-${String(params?.backendNodeId ?? 0)}` } } as T
      }
      if (method === 'Runtime.callFunctionOn') {
        const argVal = (params?.arguments as Array<{ value?: unknown }> | undefined)?.[0]?.value
        return { result: { value: argVal ?? 'ok' } } as T
      }
      if (method === 'Runtime.evaluate') {
        const expr = String(params?.expression ?? '')
        const res = evalHandler(expr)
        if (res && typeof res === 'object' && ('result' in res || 'exceptionDetails' in res)) {
          return res as T
        }
        return { result: { value: res } } as T
      }
      return {} as T
    },
    onEvent(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    async navigate(nextUrl) {
      url = nextUrl
      title = `Page ${nextUrl}`
      return { url, title }
    },
    async capturePng() {
      return VALID_PNG
    },
    getUrl: () => url,
    getTitle: () => title,
    isLoading: () => false,
    setVisible: () => undefined,
    isDestroyed: () => destroyed,
    destroy() {
      destroyed = true
      listeners.clear()
    }
  }

  return {
    driver,
    commands,
    emit: (method, params) => {
      for (const listener of listeners) listener(method, params)
    },
    setUrl: (next) => {
      url = next
    },
    setTitle: (next) => {
      title = next
    },
    setAxNodes: (nodes) => {
      axNodes = nodes
    },
    setEvalHandler: (fn) => {
      evalHandler = fn
    }
  }
}

describe('preview-tab-manager', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    vi.useRealTimers()
    while (tempDirs.length > 0) {
      await rm(tempDirs.pop()!, { recursive: true, force: true })
    }
  })

  it('normalizePreviewTarget resolves environment-port, bare loopback http, public https, and blocks unsafe URLs', () => {
    expect(normalizePreviewTarget({ target: { kind: 'environment-port', port: 5173 } })).toBe(
      'http://127.0.0.1:5173/'
    )
    expect(
      normalizePreviewTarget({
        target: { kind: 'environment-port', port: 8443, protocol: 'https', path: '/settings?tab=a' }
      })
    ).toBe('https://127.0.0.1:8443/settings?tab=a')
    expect(normalizePreviewTarget({ url: 'localhost:3000' })).toBe('http://localhost:3000/')
    expect(normalizePreviewTarget({ url: '127.0.0.1:5173/app' })).toBe('http://127.0.0.1:5173/app')
    expect(normalizePreviewTarget({ url: '[::1]:8080' })).toBe('http://[::1]:8080/')
    expect(normalizePreviewTarget({ url: 'example.com/docs' })).toBe('https://example.com/docs')
    expect(normalizePreviewTarget({ target: { kind: 'url', url: 'http://localhost:4000' } })).toBe(
      'http://localhost:4000/'
    )

    // Unsafe targets rejected
    expect(() => normalizePreviewTarget({ url: 'https://user:pass@example.com' })).toThrow(
      PreviewError
    )
    expect(() => normalizePreviewTarget({ url: 'file:///etc/passwd' })).toThrow(PreviewError)
    expect(() => normalizePreviewTarget({ url: 'javascript:alert(1)' })).toThrow(PreviewError)
    expect(() => normalizePreviewTarget({ url: 'tuff://settings' })).toThrow(PreviewError)
    expect(() => normalizePreviewTarget({ url: '//evil.com' })).toThrow(PreviewError)
    expect(() =>
      normalizePreviewTarget({
        target: { kind: 'environment-port', port: 3000, path: '//evil.com' }
      })
    ).toThrow(PreviewError)
    expect(() =>
      normalizePreviewTarget({ target: { kind: 'environment-port', port: 70000 } })
    ).toThrow(PreviewError)
    expect(() =>
      normalizePreviewTarget({
        url: 'http://localhost:3000',
        target: { kind: 'environment-port', port: 3000 }
      })
    ).toThrow(PreviewError)
  })

  it('enforces per-thread (6) & global (16) tab limits, pagination, and strict user/agent ownership arbitration', async () => {
    const controllers = new Map<string, MockDriverController>()
    const manager = new PreviewTabManager({
      driverFactory: ({ tabId }) => {
        const ctrl = createMockDriver(tabId)
        controllers.set(tabId, ctrl)
        return ctrl.driver
      },
      profiles: [
        { id: 'default', name: 'Default', isDefault: true },
        { id: 'staging', name: 'Staging Auth' }
      ]
    })

    // Parallel subagents with reuseExistingTab=false get isolated tabs
    const tA = await manager.openTab({
      threadId: 'thread-1',
      runId: 'run-A',
      target: { kind: 'environment-port', port: 3000 },
      reuseExistingTab: false
    })
    const tB = await manager.openTab({
      threadId: 'thread-1',
      runId: 'run-B',
      url: 'localhost:4000',
      reuseExistingTab: false,
      profileId: 'Staging Auth'
    })
    expect(tA.created).toBe(true)
    expect(tB.created).toBe(true)
    expect(tA.tab.tabId).not.toBe(tB.tab.tabId)
    expect(tB.tab.profileId).toBe('staging')

    // Run-A cannot mutate Run-B's tab
    await expect(
      manager.evaluate({
        threadId: 'thread-1',
        tabId: tB.tab.tabId,
        runId: 'run-A',
        expression: '1 + 1'
      })
    ).rejects.toMatchObject({ code: 'PREVIEW_TAB_OWNED_BY_OTHER_AGENT' })

    // Human claims tab A -> read works (status/snapshot), writes STRICTLY rejected!
    manager.claimTabForUser(tA.tab.tabId)
    const status = manager.getStatus({ threadId: 'thread-1', tabId: tA.tab.tabId })
    expect(status.tab?.owner).toBe('user')
    expect(status.profiles).toHaveLength(2)

    const snapOnUserTab = await manager.snapshot({ threadId: 'thread-1', tabId: tA.tab.tabId })
    expect(snapOnUserTab.owner).toBe('user')
    expect(snapOnUserTab.refCount).toBeGreaterThan(0)

    await expect(
      manager.act({
        threadId: 'thread-1',
        tabId: tA.tab.tabId,
        runId: 'run-A',
        action: 'press',
        key: 'Enter'
      })
    ).rejects.toMatchObject({ code: 'PREVIEW_TAB_OWNED_BY_USER' })
    await expect(
      manager.evaluate({
        threadId: 'thread-1',
        tabId: tA.tab.tabId,
        runId: 'run-A',
        expression: '1'
      })
    ).rejects.toMatchObject({ code: 'PREVIEW_TAB_OWNED_BY_USER' })
    await expect(
      manager.navigate({
        threadId: 'thread-1',
        tabId: tA.tab.tabId,
        runId: 'run-A',
        url: 'example.com'
      })
    ).rejects.toMatchObject({ code: 'PREVIEW_TAB_OWNED_BY_USER' })
    await expect(
      manager.handleDialog({
        threadId: 'thread-1',
        tabId: tA.tab.tabId,
        runId: 'run-A',
        accept: true
      })
    ).rejects.toMatchObject({ code: 'PREVIEW_TAB_OWNED_BY_USER' })

    // Fill thread-1 up to PREVIEW_MAX_TABS_PER_THREAD (6)
    for (let i = 2; i < PREVIEW_MAX_TABS_PER_THREAD; i += 1) {
      await manager.openTab({ threadId: 'thread-1', runId: 'run-A', reuseExistingTab: false })
    }
    await expect(
      manager.openTab({ threadId: 'thread-1', runId: 'run-A', reuseExistingTab: false })
    ).rejects.toMatchObject({ code: 'PREVIEW_TAB_LIMIT_REACHED' })

    // Pagination on listTabs
    const page1 = manager.listTabs({ threadId: 'thread-1', cursor: 0, limit: 2 })
    expect(page1.tabs).toHaveLength(2)
    expect(page1.total).toBe(6)
    expect(page1.nextCursor).toBe(2)
    expect(page1.tabs[0]!.runtime).toBe('server')

    // Fill global limit (16) across threads
    for (let t = 2; t <= 4; t += 1) {
      const remaining = PREVIEW_MAX_GLOBAL_TABS - manager.getGlobalTabCount()
      const toCreate = Math.min(PREVIEW_MAX_TABS_PER_THREAD, remaining)
      for (let i = 0; i < toCreate; i += 1) {
        await manager.openTab({ threadId: `thread-${t}`, reuseExistingTab: false })
      }
    }
    expect(manager.getGlobalTabCount()).toBe(PREVIEW_MAX_GLOBAL_TABS)
    await expect(
      manager.openTab({ threadId: 'thread-overflow', reuseExistingTab: false })
    ).rejects.toMatchObject({ code: 'PREVIEW_TAB_LIMIT_REACHED' })

    await manager.dispose()
    expect(manager.getGlobalTabCount()).toBe(0)
  })

  it('snapshot compresses AXTree, enforces 20 KiB cap, invalidates stale refs on snapshot/navigate/handoff, and executes all 8 act actions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tuff-preview-snap-'))
    tempDirs.push(dir)

    const controllers = new Map<string, MockDriverController>()
    const manager = new PreviewTabManager({
      driverFactory: ({ tabId }) => {
        const ctrl = createMockDriver(tabId)
        controllers.set(tabId, ctrl)
        return ctrl.driver
      },
      screenshotDir: dir,
      realpath: async (p) => p
    })

    const { tab } = await manager.openTab({
      threadId: 't1',
      runId: 'r1',
      url: 'http://localhost:5173'
    })
    const ctrl = controllers.get(tab.tabId)!

    // Emit console & network diagnostics
    ctrl.emit('Runtime.consoleAPICalled', { type: 'error', args: [{ value: 'Boom!' }] })
    ctrl.emit('Runtime.consoleAPICalled', { type: 'log', args: [{ value: 'Loaded' }] })
    ctrl.emit('Network.loadingFailed', { requestId: 'req-1', errorText: 'ERR_CONNECTION_REFUSED' })

    const snap1 = await manager.snapshot({
      threadId: 't1',
      tabId: tab.tabId,
      includeImage: true,
      save: true
    })
    expect(snap1.accessibilityTree).toContain('[ref=g2-e1]')
    expect(snap1.accessibilityTree).toContain('[frame=subframe-1]')
    expect(snap1.diagnostics.consoleErrors).toContain('Boom!')
    expect(snap1.diagnostics.networkErrors[0]).toContain('ERR_CONNECTION_REFUSED')
    expect(snap1.imageDataUrl?.startsWith('data:image/png;base64,')).toBe(true)
    expect(snap1.screenshotSize).toEqual({
      width: 728,
      height: 400,
      byteSize: VALID_PNG.byteLength
    })
    expect(snap1.screenshotPath).toBeTruthy()
    expect((await readFile(snap1.screenshotPath!)).equals(VALID_PNG)).toBe(true)

    // Execute ALL 8 actions: click, type, hover, select, drag, upload, press, scroll
    const clickRes = await manager.act({
      threadId: 't1',
      tabId: tab.tabId,
      runId: 'r1',
      action: 'click',
      locator: 'aria-ref=g2-e1',
      button: 'left',
      clickCount: 2
    })
    expect(clickRes.ok).toBe(true)

    const typeRes = await manager.act({
      threadId: 't1',
      tabId: tab.tabId,
      runId: 'r1',
      action: 'type',
      locator: 'aria-ref=g2-e2',
      text: 'hello@example.com',
      clear: true
    })
    expect(typeRes.ok).toBe(true)

    const hoverRes = await manager.act({
      threadId: 't1',
      tabId: tab.tabId,
      runId: 'r1',
      action: 'hover',
      x: 120,
      y: 220
    })
    expect(hoverRes.ok).toBe(true)

    const selectRes = await manager.act({
      threadId: 't1',
      tabId: tab.tabId,
      runId: 'r1',
      action: 'select',
      locator: 'aria-ref=g2-e3',
      values: ['US']
    })
    expect(selectRes.ok).toBe(true)

    const dragRes = await manager.act({
      threadId: 't1',
      tabId: tab.tabId,
      runId: 'r1',
      action: 'drag',
      source: 'aria-ref=g2-e1',
      target: 'aria-ref=g2-e2'
    })
    expect(dragRes.ok).toBe(true)

    // Upload blocks sensitive credential path
    await expect(
      manager.act({
        threadId: 't1',
        tabId: tab.tabId,
        runId: 'r1',
        action: 'upload',
        locator: 'aria-ref=g2-e4',
        paths: ['/etc/.ssh/id_rsa']
      })
    ).rejects.toMatchObject({ code: 'PREVIEW_UPLOAD_PATH_DENIED' })

    // Upload answers intercepted file picker & empty [] cancels it
    ctrl.emit('Page.fileChooserOpened', { mode: 'selectSingle', backendNodeId: 104 })
    expect(
      manager.getStatus({ threadId: 't1', tabId: tab.tabId }).tab?.pendingFilePicker
    ).not.toBeNull()
    const uploadRes = await manager.act({
      threadId: 't1',
      tabId: tab.tabId,
      runId: 'r1',
      action: 'upload',
      paths: [join(dir, 'sample.txt')]
    })
    expect(uploadRes.ok).toBe(true)
    expect(
      manager.getStatus({ threadId: 't1', tabId: tab.tabId }).tab?.pendingFilePicker
    ).toBeNull()

    ctrl.emit('Page.fileChooserOpened', { mode: 'selectSingle', backendNodeId: 104 })
    const cancelUpload = await manager.act({
      threadId: 't1',
      tabId: tab.tabId,
      runId: 'r1',
      action: 'upload',
      paths: []
    })
    expect(cancelUpload.detail?.cancelled).toBe(true)

    const pressRes = await manager.act({
      threadId: 't1',
      tabId: tab.tabId,
      runId: 'r1',
      action: 'press',
      key: 'Enter',
      modifiers: ['Shift', 'Meta']
    })
    expect(pressRes.detail?.modifiers).toBe(12)

    const scrollRes = await manager.act({
      threadId: 't1',
      tabId: tab.tabId,
      runId: 'r1',
      action: 'scroll',
      deltaX: 10,
      deltaY: 400
    })
    expect(scrollRes.ok).toBe(true)

    // New snapshot invalidates g2-e1 -> PREVIEW_STALE_ARIA_REF
    const snap2 = await manager.snapshot({ threadId: 't1', tabId: tab.tabId })
    expect(snap2.generation).toBe(3)
    await expect(
      manager.act({
        threadId: 't1',
        tabId: tab.tabId,
        runId: 'r1',
        action: 'click',
        locator: 'aria-ref=g2-e1'
      })
    ).rejects.toMatchObject({ code: 'PREVIEW_STALE_ARIA_REF' })

    // Navigation invalidates g3-e1
    await manager.navigate({
      threadId: 't1',
      tabId: tab.tabId,
      runId: 'r1',
      url: 'http://localhost:5173/next',
      readiness: 'domContentLoaded'
    })
    await expect(
      manager.act({
        threadId: 't1',
        tabId: tab.tabId,
        runId: 'r1',
        action: 'click',
        locator: 'aria-ref=g3-e1'
      })
    ).rejects.toMatchObject({ code: 'PREVIEW_STALE_ARIA_REF' })

    // 20 KiB snapshot truncation cap
    const hugeNodes = Array.from({ length: 1200 }, (_, i) => ({
      nodeId: String(i + 1),
      role: { value: 'button' },
      name: { value: `Action Button Number ${i} With Extra Descriptive Label` },
      backendDOMNodeId: 1000 + i
    }))
    ctrl.setAxNodes(hugeNodes)
    const bigSnap = await manager.snapshot({ threadId: 't1', tabId: tab.tabId })
    expect(bigSnap.truncated).toBe(true)
    expect(Buffer.byteLength(bigSnap.accessibilityTree, 'utf8')).toBeLessThanOrEqual(
      PREVIEW_SNAPSHOT_MAX_BYTES
    )

    await manager.dispose()
  })

  it('supports evaluate (64K caps), dialog interception, waitFor (case-sensitive & abort), all 17 presets resize, appearance, and bounded recording', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tuff-preview-rec-'))
    tempDirs.push(dir)

    const controllers = new Map<string, MockDriverController>()
    const manager = new PreviewTabManager({
      driverFactory: ({ tabId }) => {
        const ctrl = createMockDriver(tabId)
        controllers.set(tabId, ctrl)
        return ctrl.driver
      },
      recordingDir: dir,
      maxRecordingBytes: 2048, // small cap to test 50 MiB auto-stop logic deterministically
      maxRecordingDurationMs: 5000
    })

    const { tab } = await manager.openTab({
      threadId: 't2',
      runId: 'r2',
      target: { kind: 'environment-port', port: 3000 }
    })
    const ctrl = controllers.get(tab.tabId)!

    // 1. Evaluate: expression > 64000 rejected; result > 64 KiB truncated
    await expect(
      manager.evaluate({
        threadId: 't2',
        tabId: tab.tabId,
        runId: 'r2',
        expression: 'x'.repeat(PREVIEW_EVALUATE_MAX_EXPRESSION_CHARS + 1)
      })
    ).rejects.toMatchObject({ code: 'PREVIEW_EVALUATE_TOO_LARGE' })

    ctrl.setEvalHandler(() => 'Z'.repeat(PREVIEW_EVALUATE_MAX_RESULT_BYTES + 1000))
    const bigEval = await manager.evaluate({
      threadId: 't2',
      tabId: tab.tabId,
      runId: 'r2',
      expression: 'document.body.innerHTML'
    })
    expect(bigEval.truncated).toBe(true)
    expect(String(bigEval.value)).toContain('truncated')

    // 2. Dialog interception & handling
    await expect(
      manager.handleDialog({ threadId: 't2', tabId: tab.tabId, runId: 'r2', accept: true })
    ).rejects.toMatchObject({ code: 'PREVIEW_NO_PENDING_DIALOG' })

    ctrl.emit('Page.javascriptDialogOpening', {
      type: 'prompt',
      message: 'Enter workspace name:',
      defaultPrompt: 'demo'
    })
    expect(manager.getStatus({ threadId: 't2', tabId: tab.tabId }).tab?.pendingDialog?.type).toBe(
      'prompt'
    )
    const dlg = await manager.handleDialog({
      threadId: 't2',
      tabId: tab.tabId,
      runId: 'r2',
      accept: true,
      promptText: 'my-app'
    })
    expect(dlg.handled).toBe(true)
    expect(dlg.dialogType).toBe('prompt')
    expect(manager.getStatus({ threadId: 't2', tabId: tab.tabId }).tab?.pendingDialog).toBeNull()

    // 3. Resize: fill, freeform (bounds checked), and ALL 17 T3 presets + portrait/landscape
    expect(PREVIEW_DEVICE_PRESET_IDS).toHaveLength(17)
    for (const preset of PREVIEW_DEVICE_PRESET_IDS) {
      const vpPortrait = await manager.resize({
        threadId: 't2',
        tabId: tab.tabId,
        runId: 'r2',
        mode: 'preset',
        preset,
        orientation: 'portrait'
      })
      expect(vpPortrait.width).toBeLessThanOrEqual(vpPortrait.height)
      const vpLandscape = await manager.resize({
        threadId: 't2',
        tabId: tab.tabId,
        runId: 'r2',
        mode: 'preset',
        preset,
        orientation: 'landscape'
      })
      expect(vpLandscape.width).toBeGreaterThanOrEqual(vpLandscape.height)
    }

    const freeform = await manager.resize({
      threadId: 't2',
      tabId: tab.tabId,
      runId: 'r2',
      mode: 'freeform',
      width: 1440,
      height: 900
    })
    expect(freeform).toEqual({ mode: 'freeform', width: 1440, height: 900 })

    await expect(
      manager.resize({
        threadId: 't2',
        tabId: tab.tabId,
        runId: 'r2',
        mode: 'freeform',
        width: 100,
        height: 900
      })
    ).rejects.toMatchObject({ code: 'PREVIEW_INVALID_VIEWPORT' })

    const fill = await manager.resize({
      threadId: 't2',
      tabId: tab.tabId,
      runId: 'r2',
      mode: 'fill'
    })
    expect(fill.mode).toBe('fill')
    // Never modifies User-Agent
    expect(ctrl.commands.some((c) => c.method === 'Emulation.setUserAgentOverride')).toBe(false)

    // 4. Appearance emulation
    await manager.setAppearance({
      threadId: 't2',
      tabId: tab.tabId,
      runId: 'r2',
      colorScheme: 'dark'
    })
    await manager.setAppearance({
      threadId: 't2',
      tabId: tab.tabId,
      runId: 'r2',
      colorScheme: 'system'
    })
    const mediaCmds = ctrl.commands.filter((c) => c.method === 'Emulation.setEmulatedMedia')
    expect(mediaCmds).toHaveLength(2)
    expect(mediaCmds[0]!.params).toEqual({
      features: [{ name: 'prefers-color-scheme', value: 'dark' }]
    })
    expect(mediaCmds[1]!.params).toEqual({
      features: [{ name: 'prefers-color-scheme', value: '' }]
    })

    // 5. waitFor with AbortSignal + match
    ctrl.setEvalHandler(() => false)
    const ac = new AbortController()
    const waitPromise = manager.waitFor({
      threadId: 't2',
      tabId: tab.tabId,
      text: 'Ready',
      timeoutMs: 2000,
      signal: ac.signal
    })
    ac.abort()
    await expect(waitPromise).rejects.toMatchObject({ code: 'PREVIEW_ABORTED' })
    expect(manager.getActiveTimerCount()).toBe(0)

    ctrl.setUrl('http://127.0.0.1:3000/dashboard')
    ctrl.setEvalHandler(() => true)
    const waitOk = await manager.waitFor({
      threadId: 't2',
      tabId: tab.tabId,
      selector: '#ready',
      text: 'Ready',
      urlIncludes: '/dashboard',
      timeoutMs: 1000
    })
    expect(waitOk.ok).toBe(true)

    // 6. Recording: auto-stop on max-size cap & clean stopRecording retrieval
    const recStart = await manager.startRecording({
      threadId: 't2',
      tabId: tab.tabId,
      runId: 'r2'
    })
    expect(recStart.recording).toBe(true)
    const frameChunk = Buffer.alloc(1200, 0x7f).toString('base64')
    ctrl.emit('Page.screencastFrame', { sessionId: 1, data: frameChunk })
    // Second frame pushes total 2400 > 2048 cap -> auto-stops!
    ctrl.emit('Page.screencastFrame', { sessionId: 2, data: frameChunk })
    // Let auto-stop async write settle
    await new Promise((r) => setTimeout(r, 20))
    const recStop = await manager.stopRecording({
      threadId: 't2',
      tabId: tab.tabId,
      runId: 'r2'
    })
    expect(recStop.stoppedReason).toBe('max-size')
    expect(recStop.byteSize).toBe(1200)
    expect(recStop.frameCount).toBe(1)
    expect((await readFile(recStop.recordingPath)).byteLength).toBe(1200)

    expect(await manager.closeThreadTabs('t2')).toBe(1)
    expect(manager.getActiveTimerCount()).toBe(0)
    expect(manager.getGlobalTabCount()).toBe(0)
    await manager.dispose()
  })
})
