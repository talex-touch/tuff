const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')
const test = require('node:test')

const WINDOW_TOKEN = 'wm_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'
const WINDOW_TOKEN_2 = 'wm_DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD'
const APP_TOKEN = 'wm_BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB'
const MENU_TOKEN = 'mb_CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC'

class TestTuffItemBuilder {
  constructor(id) {
    this.item = { id, meta: {}, actions: [] }
  }

  setSource(type, id, name) {
    this.item.source = { type, id, name }
    return this
  }

  setTitle(title) {
    this.item.title = title
    return this
  }

  setSubtitle(subtitle) {
    this.item.subtitle = subtitle
    return this
  }

  setIcon(icon) {
    this.item.icon = icon
    return this
  }

  setMeta(meta) {
    this.item.meta = { ...this.item.meta, ...meta }
    return this
  }

  createAndAddAction(id, type, label, payload) {
    this.item.actions.push({ id, type, label, payload })
    return this
  }

  build() {
    return this.item
  }
}

const state = {
  items: [],
  calls: [],
  result: null,
  actError: null,
}

function inventory() {
  return {
    operation: 'list',
    status: 'available',
    platform: 'win32',
    items: [
      {
        kind: 'window',
        token: WINDOW_TOKEN,
        name: 'Terminal',
        title: 'Workspace',
        isFront: true,
        topmost: false,
        actions: ['activate', 'snap-left', 'snap-right', 'topmost-toggle', 'close', 'hide', 'quit'],
      },
      {
        kind: 'app',
        token: APP_TOKEN,
        name: 'Terminal',
        running: true,
        actions: ['launch'],
      },
    ],
  }
}

globalThis.platform = { platform: 'win32', arch: 'x64' }
globalThis.logger = { error() {} }
globalThis.TuffItemBuilder = TestTuffItemBuilder
globalThis.plugin = {
  feature: {
    async clearItems() {
      state.calls.push({ operation: 'clear' })
      state.items = []
    },
    async pushItems(items) {
      state.calls.push({ operation: 'push' })
      state.items = items
    },
  },
  windowManager: {
    async list() {
      state.calls.push({ operation: 'list' })
      return inventory()
    },
    async act(action, token) {
      state.calls.push({ operation: 'act', action, token })
      if (state.actError)
        throw state.actError
      return state.result || { operation: 'act', action, status: 'completed' }
    },
    async runCommand(command) {
      state.calls.push({ operation: 'geometry', command })
      if (state.actError)
        throw state.actError
      return state.result || { operation: 'geometry', command, status: 'completed' }
    },
    async listLayouts() {
      state.calls.push({ operation: 'list-layouts' })
      return {
        operation: 'list-layouts',
        status: 'available',
        layouts: [
          {
            id: 'layout_focus1234',
            name: 'Focus Room',
            windowCount: 3,
            displayCount: 2,
            updatedAt: '2026-12-07T00:00:00.000Z',
          },
        ],
      }
    },
    async saveLayout(name) {
      state.calls.push({ operation: 'save-layout', name })
      return state.result || {
        operation: 'save-layout',
        status: 'completed',
        layout: {
          id: 'layout_saved1234',
          name,
          windowCount: 2,
          displayCount: 1,
          updatedAt: '2026-12-07T00:00:00.000Z',
        },
      }
    },
    async applyLayout(layoutId) {
      state.calls.push({ operation: 'apply-layout', layoutId })
      return state.result || {
        operation: 'apply-layout',
        status: 'completed',
        layoutName: 'Focus Room',
        applied: 2,
        skipped: 1,
        failed: 0,
        total: 3,
      }
    },
    async deleteLayout(layoutId) {
      state.calls.push({ operation: 'delete-layout', layoutId })
      return state.result || { operation: 'delete-layout', status: 'completed' }
    },
    async listMenuBar() {
      state.calls.push({ operation: 'list-menu-bar' })
      return state.menuBarResult || {
        operation: 'list-menu-bar',
        status: 'available',
        appName: 'Preview',
        truncated: false,
        items: [
          {
            token: MENU_TOKEN,
            title: 'PDF…',
            breadcrumb: 'File > Export > PDF…',
            shortcut: '⇧⌘E',
          },
        ],
      }
    },
    async pressMenuBar(token) {
      state.calls.push({ operation: 'press-menu-bar', token })
      return state.result || { operation: 'press-menu-bar', status: 'completed' }
    },
  },
}

function loadPluginModule(filename) {
  const source = fs.readFileSync(filename, 'utf8')
  const mod = new Module(filename)
  mod.filename = filename
  mod.paths = Module._nodeModulePaths(path.dirname(filename))
  mod._compile(source, filename)
  return mod.exports
}

const pluginModule = loadPluginModule(path.join(__dirname, 'index.js'))

test.beforeEach(() => {
  state.items = []
  state.calls = []
  state.result = null
  state.actError = null
  globalThis.platform.platform = 'win32'
})

test('publishes redacted windows and host-issued launch tokens in awaited order', async () => {
  assert.equal(await pluginModule.onFeatureTriggered('window-app', ''), true)
  assert.deepEqual(
    state.calls.map(call => call.operation),
    ['list', 'clear', 'push'],
  )
  const windowItem = state.items.find(item => item.title === 'Terminal')
  const appItem = state.items.find(item => item.title === '应用 · Terminal')
  assert.ok(windowItem)
  assert.ok(appItem)
  assert.deepEqual(
    windowItem.actions.map(action => action.id),
    ['activate', 'snap-left', 'snap-right', 'topmost-toggle', 'close', 'hide', 'quit'],
  )
  assert.deepEqual(appItem.actions, [
    {
      id: 'launch',
      type: 'plugin',
      label: '启动',
      payload: { action: 'launch', token: APP_TOKEN },
    },
  ])
  assert.equal(JSON.stringify(state.items).includes('Program Files'), false)
  assert.equal(
    state.items.every(item => item.icon.type === 'class'),
    true,
  )
})

test('dispatches only the selected fixed action and opaque token', async () => {
  await pluginModule.onFeatureTriggered('window-app', 'Terminal')
  const item = state.items.find(entry => entry.title === 'Terminal')
  const result = await pluginModule.onItemAction(item, { actionId: 'snap-left' })
  assert.deepEqual(result, {
    externalAction: true,
    success: true,
    status: 'completed',
    message: '窗口动作已完成',
  })
  assert.deepEqual(state.calls.at(-1), {
    operation: 'act',
    action: 'snap-left',
    token: WINDOW_TOKEN,
  })

  const invalid = await pluginModule.onItemAction({
    meta: { defaultAction: 'activate' },
    actions: [{ id: 'activate', payload: { action: 'activate', token: '100', path: '/private' } }],
  })
  assert.equal(invalid.reason, 'invalid-action')
  assert.equal(state.calls.filter(call => call.operation === 'act').length, 1)
})

test('keeps expired token, permission and unsupported outcomes stable and redacted', async () => {
  await pluginModule.onFeatureTriggered('window-app', '')
  const item = state.items.find(entry => entry.title === 'Terminal')
  state.result = {
    operation: 'act',
    action: 'activate',
    status: 'blocked',
    reason: 'token-expired',
  }
  const expired = await pluginModule.onItemAction(item, { actionId: 'activate' })
  assert.equal(expired.status, 'blocked')
  assert.equal(expired.reason, 'token-expired')
  assert.equal(expired.message, '窗口列表已过期，请重新搜索')
  assert.doesNotMatch(JSON.stringify(expired), /handle|pid|path|powershell/i)

  globalThis.platform.platform = 'linux'
  state.calls = []
  await pluginModule.onFeatureTriggered('window-app', '')
  assert.equal(state.items[0].title, '当前平台暂不支持窗口管理')
  assert.deepEqual(
    state.calls.map(call => call.operation),
    ['clear', 'push'],
  )
})

test('does not claim window-presets feature or invoke touch-window-presets host capability', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'))
  assert.equal(manifest.features.some(f => f.id === 'window-presets'), false)
  assert.equal(manifest.searchProviders.some(p => p.featureId === 'window-presets'), false)
  assert.equal(await pluginModule.onFeatureTriggered('window-presets', 'dev'), false)
  assert.equal(state.items.length, 0)
  assert.equal(state.calls.length, 0)
  const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')
  assert.doesNotMatch(source, /\bwindowPresets\b/)
})

test('ignores unrelated items in onItemAction and maps permission failures canonically', async () => {
  const unrelated = await pluginModule.onItemAction(
    {
      meta: { defaultAction: 'copy' },
      actions: [{ id: 'copy', payload: { text: 'hello' } }],
    },
    { actionId: 'copy' },
  )
  assert.equal(unrelated, undefined)

  const foreign = await pluginModule.onItemAction(
    {
      meta: { pluginName: 'other-plugin', defaultAction: 'activate' },
      actions: [{ id: 'activate', payload: { action: 'activate', token: WINDOW_TOKEN } }],
    },
    { actionId: 'activate' },
  )
  assert.equal(foreign, undefined)
  assert.equal(state.calls.length, 0)

  await pluginModule.onFeatureTriggered('window-app', 'Terminal')
  const item = state.items.find(entry => entry.title === 'Terminal')
  state.actError = Object.assign(new Error('req failed'), {
    code: 'PLUGIN_HOST_PERMISSION_REQUEST_FAILED',
  })
  const permFailed = await pluginModule.onItemAction(item, { actionId: 'activate' })
  assert.equal(permFailed.status, 'blocked')
  assert.equal(permFailed.reason, 'permission-check-failed')
})

test('production Prelude contains no privileged, reflective or test-only surface', () => {
  const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')
  for (const pattern of [
    /\b__test\b/,
    /\brequire\s*\(/,
    /\bchild_process\b/,
    /\bexecFile\b/,
    /\bspawn\s*\(/,
    /\bPowerShell\b/i,
    /\bAppleScript\b/i,
    /(?:^|[^.\w])process\s*(?:\.|\[)/m,
    /\bfetch\s*\(/,
    /\bhandle\b/i,
    /\bpid\b/i,
    /\bappPath\b/,
  ]) {
    assert.doesNotMatch(source, pattern)
  }
})

test('presents macOS Accessibility permission-required state with guidance and settingsUrl in both list and action handlers', async () => {
  const originalList = globalThis.plugin.windowManager.list
  const guidance = 'macOS Accessibility permission is required to enumerate or focus individual windows.'
  const settingsUrl = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'

  try {
    await pluginModule.onFeatureTriggered('window-app', '')
    const item = state.items.find(entry => entry.title === 'Terminal')
    assert.ok(item)

    globalThis.plugin.windowManager.list = async () => ({
      operation: 'list',
      status: 'blocked',
      reason: 'permission-required',
      permission: 'accessibility',
      guidance,
      settingsUrl,
    })
    assert.equal(await pluginModule.onFeatureTriggered('window-app', ''), true)
    assert.equal(state.items.length, 1)
    assert.equal(state.items[0].title, '需要辅助功能权限')
    assert.equal(state.items[0].subtitle, guidance)
    assert.equal(state.items[0].meta.reason, 'permission-required')
    assert.equal(state.items[0].meta.permission, 'accessibility')
    assert.equal(state.items[0].meta.guidance, guidance)
    assert.equal(state.items[0].meta.settingsUrl, settingsUrl)

    state.result = {
      operation: 'act',
      action: 'activate',
      status: 'blocked',
      reason: 'permission-required',
      permission: 'accessibility',
      guidance,
      settingsUrl,
    }
    const actionBlocked = await pluginModule.onItemAction(item, { actionId: 'activate' })
    assert.deepEqual(actionBlocked, {
      externalAction: true,
      success: false,
      status: 'blocked',
      reason: 'permission-required',
      message: guidance,
      permission: 'accessibility',
      guidance,
      settingsUrl,
    })
  }
  finally {
    globalThis.plugin.windowManager.list = originalList
  }
})

test('window-commands exposes 43 macOS commands and dispatches validated geometry commands', async () => {
  globalThis.platform.platform = 'darwin'
  assert.equal(await pluginModule.onFeatureTriggered('window-commands', ''), true)
  const commandItems = state.items.filter(item => item.meta?.defaultAction === 'run-geometry')
  assert.equal(commandItems.length, 43)

  await pluginModule.onFeatureTriggered('window-commands', 'first third')
  const firstThird = state.items.find(item => item.meta?.commandId === 'first-third')
  assert.ok(firstThird)
  const res = await pluginModule.onItemAction(firstThird, { actionId: 'run-geometry' })
  assert.equal(res.status, 'completed')
  assert.deepEqual(state.calls.at(-1), { operation: 'geometry', command: 'first-third' })

  const hostile = await pluginModule.onItemAction({
    meta: { pluginName: 'touch-window-manager', defaultAction: 'run-geometry' },
    actions: [{ id: 'run-geometry', payload: { command: 'rm -rf /' } }],
  })
  assert.equal(hostile.reason, 'invalid-action')
})

test('window-layouts supports save, list, apply, and delete flows', async () => {
  globalThis.platform.platform = 'darwin'
  assert.equal(await pluginModule.onFeatureTriggered('window-layouts', 'save Dev Room'), true)
  const saveItem = state.items.find(item => item.meta?.defaultAction === 'save-layout')
  assert.ok(saveItem)
  const saved = await pluginModule.onItemAction(saveItem, { actionId: 'save-layout' })
  assert.equal(saved.status, 'completed')
  assert.deepEqual(state.calls.at(-1), { operation: 'save-layout', name: 'Dev Room' })

  const roomItem = state.items.find(item => item.meta?.defaultAction === 'apply-layout')
  assert.ok(roomItem)
  const applied = await pluginModule.onItemAction(roomItem, { actionId: 'apply-layout' })
  assert.equal(applied.status, 'completed')
  assert.match(applied.message, /2\/3/)

  const deleted = await pluginModule.onItemAction(roomItem, { actionId: 'delete-layout' })
  assert.equal(deleted.status, 'completed')
  assert.deepEqual(state.calls.at(-1), { operation: 'delete-layout', layoutId: 'layout_focus1234' })
})

test('switch-windows & switch-windows-backwards fuzzy-search windows and gate quit behind ⌃⇧Q safety confirmation', async () => {
  globalThis.platform.platform = 'darwin'
  const originalList = globalThis.plugin.windowManager.list
  globalThis.plugin.windowManager.list = async () => ({
    operation: 'list',
    status: 'available',
    platform: 'darwin',
    items: [
      {
        kind: 'window',
        token: WINDOW_TOKEN,
        name: 'Visual Studio Code',
        title: '• auth.ts — tuff',
        isFront: true,
        topmost: false,
        actions: ['activate', 'close', 'hide', 'quit'],
      },
      {
        kind: 'window',
        token: WINDOW_TOKEN_2,
        name: 'Safari',
        title: 'Docs',
        isFront: false,
        topmost: false,
        actions: ['activate', 'close', 'hide', 'quit'],
      },
    ],
  })

  try {
    // Forward empty query places non-frontmost Safari first
    assert.equal(await pluginModule.onFeatureTriggered('switch-windows', ''), true)
    const forwardTitles = state.items.filter(i => i.meta?.defaultAction === 'activate').map(i => i.title)
    assert.deepEqual(forwardTitles, ['Safari', 'Visual Studio Code'])

    // Fuzzy query matches Visual Studio Code with high-risk unsaved marker
    assert.equal(await pluginModule.onFeatureTriggered('switch-windows-backwards', 'vsc auth'), true)
    const codeItem = state.items.find(i => i.title === 'Visual Studio Code')
    assert.ok(codeItem)
    assert.equal(codeItem.meta.highRiskQuit, true)
    assert.equal(codeItem.meta.quitShortcut, '⌃⇧Q')

    // Requesting quit does NOT call act('quit') immediately; requires confirmation!
    const quitReq = await pluginModule.onItemAction(codeItem, { actionId: 'quit-request' })
    assert.equal(quitReq.status, 'confirmation-required')
    assert.equal(quitReq.highRisk, true)
    assert.equal(quitReq.shortcutHint, '⌃⇧Q')
    assert.equal(state.calls.filter(c => c.operation === 'act').length, 0)

    // Confirming quit executes act('quit', token)
    const confirmItem = state.items.find(i => i.meta?.defaultAction === 'confirm-quit')
    assert.ok(confirmItem)
    const confirmed = await pluginModule.onItemAction(confirmItem, { actionId: 'confirm-quit' })
    assert.equal(confirmed.status, 'completed')
    assert.deepEqual(state.calls.at(-1), { operation: 'act', action: 'quit', token: WINDOW_TOKEN })
  }
  finally {
    globalThis.plugin.windowManager.list = originalList
  }
})

test('menubar-search enumerates breadcrumbs on macOS, invokes AXPress, and degrades cleanly on win32', async () => {
  globalThis.platform.platform = 'win32'
  assert.equal(await pluginModule.onFeatureTriggered('menubar-search', 'pdf'), true)
  assert.equal(state.items[0].title, '搜索菜单栏仅支持 macOS')
  assert.equal(state.calls.filter(c => c.operation === 'list-menu-bar').length, 0)

  globalThis.platform.platform = 'darwin'
  assert.equal(await pluginModule.onFeatureTriggered('menubar-search', 'fep'), true)
  const pdfItem = state.items.find(i => i.meta?.defaultAction === 'press-menu-bar')
  assert.ok(pdfItem)
  assert.equal(pdfItem.title, 'PDF…')
  assert.match(pdfItem.subtitle, /File > Export > PDF…/)

  const pressed = await pluginModule.onItemAction(pdfItem, { actionId: 'press-menu-bar' })
  assert.equal(pressed.status, 'completed')
  assert.deepEqual(state.calls.at(-1), { operation: 'press-menu-bar', token: MENU_TOKEN })
})
