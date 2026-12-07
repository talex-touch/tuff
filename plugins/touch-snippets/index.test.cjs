const assert = require('node:assert/strict')
const test = require('node:test')

class FakeBuilder {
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

function loadPlugin(options = {}) {
  const state = {
    channelCalls: [],
    clipboardWrites: [],
    files: options.files || new Map(),
    items: [],
    logs: [],
  }
  globalThis.plugin = {
    storage: options.storage || {
      async getFile(name) {
        return state.files.get(name) ?? null
      },
      async setFile(name, value) {
        state.files.set(name, value)
      },
    },
    feature: options.feature || {
      async clearItems() {
        state.items = []
      },
      async pushItems(items) {
        state.items = items
      },
    },
  }
  globalThis.clipboard = options.clipboard || {
    async readText() {
      return state.clipboardWrites.at(-1) || ''
    },
    async writeText(value) {
      state.clipboardWrites.push(value)
    },
  }
  globalThis.touchChannel = options.touchChannel || {
    async send(operation, payload) {
      state.channelCalls.push({ operation, payload })
      throw new Error(`unexpected operation: ${operation}`)
    },
  }
  globalThis.logger = {
    error(...values) {
      state.logs.push(values)
    },
  }
  globalThis.TuffItemBuilder = FakeBuilder
  delete require.cache[require.resolve('./index.js')]
  const plugin = require('./index.js')
  delete require.cache[require.resolve('./index.js')]
  return { plugin, state }
}

function actionItem(items, actionId) {
  const item = items.find(entry => entry.actions.some(action => action.id === actionId))
  if (!item)
    throw new Error(`missing action item: ${actionId}`)
  return item
}

test('onInit creates the bounded plugin store through the awaited storage facade', async () => {
  const { plugin, state } = loadPlugin()

  await plugin.onInit()

  assert.deepEqual(state.files.get('snippets.json'), {
    snippets: [
      {
        id: 'welcome',
        type: 'text',
        title: 'Welcome',
        language: '',
        content: 'Welcome to Touch Snippets.',
        tags: ['welcome'],
        createdAt: 0,
        updatedAt: 0,
        useCount: 0,
      },
    ],
  })
})

test('save, search and copy use only storage, feature-item and clipboard facades', async () => {
  const { plugin, state } = loadPlugin()
  await plugin.onInit()
  await plugin.onFeatureTriggered('snippets-save', { text: 'Reusable answer' })

  assert.deepEqual(await plugin.onItemAction(actionItem(state.items, 'save')), {
    externalAction: true,
    status: 'started',
  })
  assert.equal(state.files.get('snippets.json').snippets.length, 2)

  await plugin.onFeatureTriggered('snippets-search', { text: 'Reusable' })
  assert.deepEqual(await plugin.onItemAction(actionItem(state.items, 'copy')), {
    externalAction: true,
    status: 'started',
  })
  assert.deepEqual(state.clipboardWrites, ['Reusable answer'])
})

test('clipboard placeholders are resolved through the host read capability before write', async () => {
  const files = new Map([
    ['snippets.json', {
      snippets: [{ id: 'template', title: 'Template', content: 'before {{clipboard}} after', tags: [] }],
    }],
  ])
  const writes = []
  const { plugin, state } = loadPlugin({
    files,
    clipboard: {
      async readText() {
        return 'HOST VALUE'
      },
      async writeText(value) {
        writes.push(value)
      },
    },
  })
  await plugin.onFeatureTriggered('snippets-search', { text: 'Template' })

  assert.deepEqual(await plugin.onItemAction(actionItem(state.items, 'copy')), {
    externalAction: true,
    status: 'started',
  })
  assert.deepEqual(writes, ['before HOST VALUE after'])
})

test('clipboard permission denial is stable and redacted', async () => {
  const { plugin, state } = loadPlugin({
    clipboard: {
      async writeText() {
        throw Object.assign(new Error('/private/clipboard denied'), {
          code: 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED',
        })
      },
    },
  })
  await plugin.onInit()
  await plugin.onFeatureTriggered('snippets-search', { text: 'Welcome' })

  const result = await plugin.onItemAction(actionItem(state.items, 'copy'))

  assert.deepEqual(result, {
    externalAction: true,
    success: false,
    status: 'blocked',
    reason: 'permission-denied',
    message: '缺少执行此操作所需的权限',
  })
  assert.deepEqual(state.logs, [['[touch-snippets] Action failed']])
  assert.doesNotMatch(JSON.stringify(result), /private|clipboard denied/)
})

test('CloudShare operations use fixed host-owned request/reply payloads without credentials', async () => {
  const files = new Map([
    ['snippets.json', {
      snippets: [
        { id: 'safe', title: 'Safe', content: 'hello', tags: [] },
        { id: 'secret', title: 'Secret', content: 'api_key = hidden', tags: [] },
      ],
    }],
  ])
  let state
  const touchChannel = {
    async send(operation, payload) {
      state.channelCalls.push({ operation, payload })
      if (operation === 'snippets.cloud.list') {
        return {
          packages: [{ id: 'pack-1', title: 'Shared pack', summary: 'fixture' }],
          total: 1,
          limit: 10,
          offset: 0,
        }
      }
      if (operation === 'snippets.cloud.publish')
        return { package: { id: 'published' } }
      if (operation === 'snippets.cloud.install') {
        return {
          installed: true,
          package: {
            id: 'pack-1',
            contentInline: {
              format: 'tuff.snippet-pack+json',
              snippets: [{ id: 'cloud', title: 'Cloud', content: 'cloud text', tags: [] }],
            },
          },
        }
      }
      throw new Error(`unexpected operation: ${operation}`)
    },
  }
  const harness = loadPlugin({ files, touchChannel })
  state = harness.state
  await harness.plugin.onInit()
  await harness.plugin.onFeatureTriggered('snippets-manage', { text: '' })

  await harness.plugin.onItemAction(actionItem(state.items, 'cloud-list'))
  await harness.plugin.onItemAction(actionItem(state.items, 'cloud-install'))
  await harness.plugin.onFeatureTriggered('snippets-manage', { text: '' })

  // Step 1: clicking cloud-publish requires explicit confirmation and must NOT upload yet
  const previewResult = await harness.plugin.onItemAction(actionItem(state.items, 'cloud-publish'))
  assert.equal(previewResult.status, 'confirmation-required')
  assert.deepEqual(state.channelCalls.map(call => call.operation), [
    'snippets.cloud.list',
    'snippets.cloud.install',
  ])

  // Forged confirm token is rejected
  const forgedResult = await harness.plugin.onItemAction({
    meta: { featureId: 'snippets-manage', defaultAction: 'cloud-publish-confirm' },
    actions: [{ id: 'cloud-publish-confirm', payload: { confirmToken: 'forged' } }],
  })
  assert.equal(forgedResult.status, 'blocked')
  assert.equal(forgedResult.reason, 'confirmation-required')

  // Step 2: confirming with issued item publishes the filtered pack
  const confirmResult = await harness.plugin.onItemAction(actionItem(state.items, 'cloud-publish-confirm'))
  assert.equal(confirmResult.status, 'started')

  assert.deepEqual(state.channelCalls.map(call => call.operation), [
    'snippets.cloud.list',
    'snippets.cloud.install',
    'snippets.cloud.publish',
  ])
  assert.deepEqual(state.channelCalls[0].payload, { limit: 10 })
  assert.deepEqual(state.channelCalls[1].payload, { packageId: 'pack-1' })
  const publish = state.channelCalls[2].payload
  assert.equal(publish.visibility, 'public')
  assert.equal(publish.pack.format, 'tuff.snippet-pack+json')
  assert.equal(publish.pack.pluginId, 'touch-snippets')
  assert.deepEqual(publish.pack.snippets.map(snippet => snippet.id), ['safe', 'cloud'])
  assert.equal(publish.pack.skippedSensitiveCount, 1)
  assert.doesNotMatch(JSON.stringify(state.channelCalls), /authorization|bearer|hidden/i)
})

test('network denial does not mutate storage and returns a stable result', async () => {
  const { plugin, state } = loadPlugin({
    touchChannel: {
      async send() {
        throw Object.assign(new Error('/private/network denied'), {
          code: 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED',
        })
      },
    },
  })
  await plugin.onInit()
  await plugin.onFeatureTriggered('snippets-manage', { text: '' })
  const before = JSON.stringify(state.files.get('snippets.json'))

  const result = await plugin.onItemAction(actionItem(state.items, 'cloud-list'))

  assert.equal(result.status, 'blocked')
  assert.equal(result.reason, 'permission-denied')
  assert.equal(JSON.stringify(state.files.get('snippets.json')), before)
  assert.doesNotMatch(JSON.stringify(result), /private|network denied/)
})

test('feature publication awaits clear before push', async () => {
  let releaseClear
  let pushed = false
  const clearBarrier = new Promise((resolve) => {
    releaseClear = resolve
  })
  const { plugin } = loadPlugin({
    feature: {
      clearItems: () => clearBarrier,
      async pushItems() {
        pushed = true
      },
    },
  })

  const pending = plugin.onFeatureTriggered('snippets-search', { text: 'Welcome' })
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(pushed, false)
  releaseClear()
  assert.equal(await pending, true)
  assert.equal(pushed, true)
})

test('saving at the 256-snippet cap prepends the new snippet and evicts the oldest instead of dropping it', async () => {
  const existing = Array.from({ length: 256 }, (_, index) => ({
    id: `existing-${index}`,
    type: 'text',
    title: `Existing ${index}`,
    content: `Body ${index}`,
    tags: [],
    createdAt: index,
    updatedAt: index,
    useCount: 0,
  }))
  const files = new Map([['snippets.json', { snippets: existing }]])
  const { plugin, state } = loadPlugin({ files })

  await plugin.onFeatureTriggered('snippets-save', { text: 'Brand new 257th snippet' })
  const result = await plugin.onItemAction(actionItem(state.items, 'save'))

  assert.deepEqual(result, { externalAction: true, status: 'started' })
  const saved = state.files.get('snippets.json').snippets
  assert.equal(saved.length, 256)
  assert.equal(saved[0].content, 'Brand new 257th snippet')
  assert.equal(saved.some(entry => entry.id === 'existing-255'), false)
})

test('showSave offers clipboard fallback, updates useCount/lastUsedAt on copy, and handles empty {} store', async () => {
  const files = new Map([['snippets.json', {}]])
  let readCalls = 0
  const { plugin, state } = loadPlugin({
    files,
    clipboard: {
      async readText() {
        readCalls += 1
        return 'Saved from clipboard'
      },
      async writeText(value) {
        state.clipboardWrites.push(value)
      },
    },
  })

  await plugin.onInit()
  assert.equal(Array.isArray(state.files.get('snippets.json').snippets), true)
  assert.equal(state.files.get('snippets.json').snippets[0].id, 'welcome')

  await plugin.onFeatureTriggered('snippets-save', { text: '' })
  assert.equal(readCalls, 0)
  const saveClipItem = actionItem(state.items, 'save-clipboard')
  const saveResult = await plugin.onItemAction(saveClipItem)
  assert.equal(readCalls, 1)
  assert.deepEqual(saveResult, { externalAction: true, status: 'started' })

  await plugin.onFeatureTriggered('snippets-search', { text: 'Saved from clipboard' })
  const copyResult = await plugin.onItemAction(actionItem(state.items, 'copy'))
  assert.deepEqual(copyResult, { externalAction: true, status: 'started' })
  const stored = state.files.get('snippets.json').snippets.find(entry => entry.content === 'Saved from clipboard')
  assert.equal(stored.useCount, 1)
  assert.equal(typeof stored.lastUsedAt, 'number')
})

test('guards missing clipboard.writeText and maps canonical permission/capability errors', async () => {
  const missing = loadPlugin({ clipboard: {} })
  await missing.plugin.onInit()
  await missing.plugin.onFeatureTriggered('snippets-search', { text: 'Welcome' })
  const missingResult = await missing.plugin.onItemAction(actionItem(missing.state.items, 'copy'))
  assert.equal(missingResult.status, 'blocked')
  assert.equal(missingResult.reason, 'clipboard-unavailable')

  for (const [code, expectedReason] of [
    ['PLUGIN_HOST_CAPABILITY_PERMISSION_UNAVAILABLE', 'permission-unavailable'],
    ['PLUGIN_HOST_PERMISSION_REQUEST_FAILED', 'permission-check-failed'],
    ['PLUGIN_HOST_CAPABILITY_RUNTIME_UNAVAILABLE', 'capability-unavailable'],
  ]) {
    const harness = loadPlugin({
      clipboard: {
        async writeText() {
          throw Object.assign(new Error('boom'), { code })
        },
      },
    })
    await harness.plugin.onInit()
    await harness.plugin.onFeatureTriggered('snippets-search', { text: 'Welcome' })
    const result = await harness.plugin.onItemAction(actionItem(harness.state.items, 'copy'))
    assert.equal(result.status, 'blocked')
    assert.equal(result.reason, expectedReason, code)
  }
})

test('preserves literal $ replacement patterns in {{clipboard}} and filters quoted JSON/token secrets on CloudShare publish', async () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.signaturepart1234'
  const files = new Map([
    ['snippets.json', {
      snippets: [
        { id: 'tmpl', title: 'Price', content: 'Total: {{clipboard}} USD', tags: [] },
        { id: 'json-key', title: 'JSON', content: '{"apiKey": "plain-secret-value"}', tags: [] },
        { id: 'bearer', title: 'Auth', content: 'Authorization: Bearer my-live-bearer-token-1234', tags: [] },
        { id: 'gh-pat', title: 'GH', content: 'github_pat_11ABCDEFG0abcdefghijklmnop', tags: [] },
        { id: 'slack', title: 'Slack', content: 'xoxb-1234567890-abcdefghij', tags: [] },
        { id: 'google', title: 'Google', content: 'AIzaSyA1234567890abcdefghijklmnopqrstuv', tags: [] },
        { id: 'npm', title: 'npm', content: 'npm_1234567890abcdefghijklmnopqrstuvwxyz', tags: [] },
        { id: 'jwt', title: 'JWT', content: jwt, tags: [] },
        { id: 'db', title: 'DB', content: 'postgres://admin:supersecret@db.internal:5432/app', tags: [] },
        { id: 'enc-key', title: 'Encrypted', content: '-----BEGIN ENCRYPTED PRIVATE KEY-----\nabc\n-----END ENCRYPTED PRIVATE KEY-----', tags: [] },
        { id: 'pgp-block', title: 'PGP', content: '-----BEGIN PGP PRIVATE KEY BLOCK-----\nmQENBF...\n-----END PGP PRIVATE KEY BLOCK-----', tags: [] },
      ],
    }],
  ])

  const publishedPayloads = []
  const { plugin, state } = loadPlugin({
    files,
    clipboard: {
      async readText() {
        return '$& $$ $\' $1 100'
      },
      async writeText(value) {
        state.clipboardWrites.push(value)
      },
    },
    touchChannel: {
      async send(operation, payload) {
        publishedPayloads.push({ operation, payload })
        return { package: { id: 'ok' } }
      },
    },
  })

  // Verify $ replacement tokens are never interpreted by String.prototype.replace
  await plugin.onFeatureTriggered('snippets-search', { text: 'Price' })
  await plugin.onItemAction(actionItem(state.items, 'copy'))
  assert.deepEqual(state.clipboardWrites, ['Total: $& $$ $\' $1 100 USD'])

  // Verify every sensitive snippet is excluded from CloudShare public publish
  await plugin.onFeatureTriggered('snippets-manage', { text: '' })
  await plugin.onItemAction(actionItem(state.items, 'cloud-publish'))
  await plugin.onItemAction(actionItem(state.items, 'cloud-publish-confirm'))

  assert.equal(publishedPayloads.length, 1)
  assert.deepEqual(publishedPayloads[0].payload.pack.snippets.map(s => s.id), ['tmpl'])
  assert.equal(publishedPayloads[0].payload.pack.skippedSensitiveCount, 10)
})

test('handles storage.plugin permission denial without crashing onInit and renders guidance item in onFeatureTriggered', async () => {
  const deniedStorage = {
    async getFile() {
      throw Object.assign(new Error('Permission denied: storage.plugin'), {
        code: 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED',
      })
    },
    async setFile() {
      throw Object.assign(new Error('Permission denied: storage.plugin'), {
        code: 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED',
      })
    },
  }
  const { plugin, state } = loadPlugin({ storage: deniedStorage })

  await assert.doesNotReject(async () => {
    await plugin.onInit()
  })

  for (const featureId of ['snippets-search', 'snippets-manage', 'snippets-save']) {
    const ok = await plugin.onFeatureTriggered(featureId, { text: 'hello' })
    assert.equal(ok, true)
    assert.equal(state.items.length, 1)
    assert.match(state.items[0].title, /storage\.plugin/)
    assert.match(state.items[0].subtitle, /权限/)
    assert.equal(state.items[0].meta.defaultAction, 'none')
  }
})

test('expands {argument}, {clipboard}, {date}, and {cursor} placeholders with keyword argument extraction', async () => {
  const files = new Map([
    ['snippets.json', {
      snippets: [
        {
          id: 'greet',
          title: 'Greeting',
          keyword: ';hi',
          content: 'Hi {argument:Team}, clip={clipboard}, today={date:YYYY}, here={cursor}!',
          tags: ['greeting'],
        },
      ],
    }],
  ])
  const writes = []
  const { plugin, state } = loadPlugin({
    files,
    clipboard: {
      async readText() {
        return 'CLIP-$&'
      },
      async writeText(value) {
        writes.push(value)
      },
    },
  })

  await plugin.onFeatureTriggered('snippets-search', { text: ';hi Alice' })
  const result = await plugin.onItemAction(actionItem(state.items, 'copy'))
  const currentYear = String(new Date().getFullYear())
  assert.equal(result.status, 'started')
  assert.equal(typeof result.cursorOffset, 'number')
  assert.deepEqual(writes, [`Hi Alice, clip=CLIP-$&, today=${currentYear}, here=!`])
  assert.equal(result.cursorOffset, writes[0].length - 1)
})

test('supports YAML frontmatter saving, pinning sort order, and creating snippets from selected text', async () => {
  const { plugin, state } = loadPlugin()
  await plugin.onInit()

  const mdDraft = [
    '---',
    'title: Standup Note',
    'keyword: ;standup',
    'tags: [daily, team]',
    'pinned: true',
    '---',
    'Yesterday / Today',
  ].join('\n')

  await plugin.onFeatureTriggered('snippets-save', { text: mdDraft })
  const savedResult = await plugin.onItemAction(actionItem(state.items, 'save'))
  assert.deepEqual(savedResult, { externalAction: true, status: 'started' })

  const stored = state.files.get('snippets.json').snippets
  const standup = stored.find(entry => entry.title === 'Standup Note')
  assert.ok(standup)
  assert.equal(standup.keyword, ';standup')
  assert.equal(standup.pinned, true)
  assert.deepEqual(standup.tags, ['daily', 'team'])
  assert.equal(standup.content, 'Yesterday / Today')

  // Pinned snippet sorts ahead of unpinned Welcome snippet
  await plugin.onFeatureTriggered('snippets-search', { text: '' })
  assert.equal(state.items[0].title, 'Standup Note')

  // Unpin via toggle-pin action
  const toggleResult = await plugin.onItemAction(actionItem(state.items, 'toggle-pin'), { actionId: 'toggle-pin' })
  assert.equal(toggleResult.status, 'started')
  assert.equal(toggleResult.pinned, false)

  // Create Snippet from Selected Text feature
  await plugin.onFeatureTriggered('snippets-save-selection', { text: 'Selected snippet body' })
  const selResult = await plugin.onItemAction(actionItem(state.items, 'save-selection'))
  assert.deepEqual(selResult, { externalAction: true, status: 'started' })
  assert.equal(state.files.get('snippets.json').snippets.some(entry => entry.content === 'Selected snippet body'), true)
})
