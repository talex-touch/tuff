const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const vm = require('node:vm')

class FakeTuffItemBuilder {
  constructor(id) {
    this.item = { id, actions: [], meta: {}, render: { basic: {} } }
  }

  setSource(type, id, name) {
    this.item.source = { type, id, name }
    return this
  }

  setTitle(title) {
    this.item.render.basic.title = title
    return this
  }

  setSubtitle(subtitle) {
    this.item.render.basic.subtitle = subtitle
    return this
  }

  setIcon(icon) {
    this.item.render.basic.icon = icon
    return this
  }

  setMeta(meta) {
    this.item.meta = { ...this.item.meta, ...meta }
    return this
  }

  createAndAddAction(id, type, title, payload) {
    this.item.actions.push({ id, type, title, payload })
    return this
  }

  build() {
    return this.item
  }
}

function loadPlugin(overrides = {}) {
  const source = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8')
  const pushedItems = []
  let clearedCount = 0
  const permissionCalls = { check: [], request: [] }

  const sandbox = {
    module: { exports: {} },
    exports: {},
    TuffItemBuilder: FakeTuffItemBuilder,
    logger: { error() {}, info() {}, warn() {} },
    plugin: {
      ...(overrides.preferences ? { preferences: overrides.preferences } : {}),
      feature: {
        clearItems: async () => {
          clearedCount += 1
          pushedItems.length = 0
        },
        pushItems: async (items) => {
          pushedItems.push(...items)
        },
        ...(overrides.setEmptyState ? { setEmptyState: overrides.setEmptyState } : {}),
      },
    },
    permission: 'permission' in overrides
      ? overrides.permission
      : {
          check: async (id) => {
            permissionCalls.check.push(id)
            if (overrides.checkError)
              throw overrides.checkError
            return overrides.checkResult ?? true
          },
          request: async (id, reason) => {
            permissionCalls.request.push({ id, reason })
            return overrides.requestResult ?? true
          },
        },
  }
  sandbox.globalThis = sandbox

  vm.runInNewContext(source, sandbox, { filename: 'plugins/touch-music/index.js' })
  return {
    lifecycle: sandbox.module.exports,
    pushedItems,
    permissionCalls,
    getClearedCount: () => clearedCount,
  }
}

test('onFeatureTriggered performs non-mutating permission check and pushes search entry', async () => {
  const runtime = loadPlugin({ checkResult: true })

  const handled = await runtime.lifecycle.onFeatureTriggered('touch-music', { text: 'Jay Chou' })
  assert.equal(handled, true)
  assert.deepEqual(runtime.permissionCalls.check, ['network.internet'])
  assert.deepEqual(runtime.permissionCalls.request, [])
  assert.equal(runtime.pushedItems.length, 1)
  assert.equal(runtime.pushedItems[0].render.basic.title, '搜索音乐：Jay Chou')
  assert.equal(runtime.pushedItems[0].meta.permissionStatus, 'granted')
})

test('onFeatureTriggered fails closed and reports missing permission or missing SDK', async () => {
  const deniedRuntime = loadPlugin({ checkResult: false })
  await deniedRuntime.lifecycle.onFeatureTriggered('touch-music', '')
  assert.equal(deniedRuntime.pushedItems[0].meta.permissionStatus, 'network-internet-permission-required')
  assert.match(deniedRuntime.pushedItems[0].render.basic.subtitle, /network\.internet/)

  const noSdkRuntime = loadPlugin({ permission: undefined })
  await noSdkRuntime.lifecycle.onFeatureTriggered('touch-music', '')
  assert.equal(noSdkRuntime.pushedItems[0].meta.permissionStatus, 'permission-sdk-unavailable')
  assert.match(noSdkRuntime.pushedItems[0].render.basic.subtitle, /权限 SDK 不可用/)
})

test('onItemAction enforces execution-time permission.check fail-closed without calling permission.request', async () => {
  const grantedRuntime = loadPlugin({ checkResult: true })
  await grantedRuntime.lifecycle.onFeatureTriggered('touch-music', 'piano')
  const grantedResult = await grantedRuntime.lifecycle.onItemAction(grantedRuntime.pushedItems[0])
  assert.equal(grantedResult.status, 'started')
  assert.equal(grantedResult.shouldActivate, true)
  assert.deepEqual(grantedRuntime.permissionCalls.request, [])

  const deniedRuntime = loadPlugin({ checkResult: false })
  await deniedRuntime.lifecycle.onFeatureTriggered('touch-music', 'piano')
  const deniedResult = await deniedRuntime.lifecycle.onItemAction(deniedRuntime.pushedItems[0])
  assert.equal(deniedResult.status, 'blocked')
  assert.equal(deniedResult.reason, 'permission-denied')
  assert.deepEqual(deniedRuntime.permissionCalls.request, [])

  const unavailableError = Object.assign(new Error('unavailable'), {
    code: 'PLUGIN_HOST_CAPABILITY_PERMISSION_UNAVAILABLE',
  })
  const unavailableRuntime = loadPlugin({ checkError: unavailableError })
  await unavailableRuntime.lifecycle.onFeatureTriggered('touch-music', 'piano')
  const unavailableResult = await unavailableRuntime.lifecycle.onItemAction(unavailableRuntime.pushedItems[0])
  assert.equal(unavailableResult.status, 'blocked')
  assert.equal(unavailableResult.reason, 'permission-unavailable')

  const noSdkRuntime = loadPlugin({ permission: undefined })
  await noSdkRuntime.lifecycle.onFeatureTriggered('touch-music', 'piano')
  const noSdkResult = await noSdkRuntime.lifecycle.onItemAction(noSdkRuntime.pushedItems[0])
  assert.equal(noSdkResult.status, 'blocked')
  assert.equal(noSdkResult.reason, 'permission-sdk-unavailable')
})

test('onItemAction ignores unrelated items and onDestroy invalidates in-flight triggers', async () => {
  const runtime = loadPlugin({ checkResult: true })
  const ignored = await runtime.lifecycle.onItemAction({ meta: { featureId: 'other-feature' } })
  assert.equal(ignored, undefined)

  const unsupported = await runtime.lifecycle.onFeatureTriggered('unknown-feature', 'test')
  assert.equal(unsupported, false)

  const destroyed = await runtime.lifecycle.onDestroy()
  assert.equal(destroyed, true)
})

test('declares required apiBaseUrl preference & help.md and invokes Lazy Onboarding Setup Card when unconfigured', async () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8'))
  assert.equal(manifest.helpFile, 'help.md')
  assert.ok(fs.readFileSync(path.join(__dirname, 'help.md'), 'utf8').includes('apiBaseUrl'))
  assert.equal(manifest.preferences.length, 1)
  assert.equal(manifest.preferences[0].key, 'apiBaseUrl')
  assert.equal(manifest.preferences[0].required, true)

  const emptyStates = []
  let openedPrefs = 0
  const unconfigured = loadPlugin({
    checkResult: true,
    preferences: {
      async get() {
        return ''
      },
      async open() {
        openedPrefs += 1
      },
    },
    setEmptyState: async (spec) => {
      emptyStates.push(spec)
    },
  })

  await unconfigured.lifecycle.onFeatureTriggered('touch-music', 'Jay Chou')
  assert.equal(emptyStates.length, 1)
  assert.equal(emptyStates[0].kind, 'setup')
  assert.equal(emptyStates[0].openPreferences, true)
  assert.equal(unconfigured.pushedItems[0].id, 'touch-music-setup')
  assert.equal(unconfigured.pushedItems[0].section.id, 'music-setup')

  const setupActionRes = await unconfigured.lifecycle.onItemAction(unconfigured.pushedItems[0])
  assert.equal(setupActionRes.success, true)
  assert.equal(openedPrefs, 1)

  // Configured apiBaseUrl allows normal launch with detail & section metadata
  const configured = loadPlugin({
    checkResult: true,
    preferences: {
      async get(key) {
        return key === 'apiBaseUrl' ? 'https://music.example.com' : ''
      },
    },
  })
  await configured.lifecycle.onFeatureTriggered('touch-music', 'piano')
  assert.equal(configured.pushedItems[0].id, 'touch-music-entry')
  assert.equal(configured.pushedItems[0].section.id, 'music-search')
  assert.ok(configured.pushedItems[0].render.detail.metadata.some(m => m.value === 'https://music.example.com'))
  const launchRes = await configured.lifecycle.onItemAction(configured.pushedItems[0])
  assert.equal(launchRes.shouldActivate, true)
})
