import type { LocalizedTextValue } from '@talex-touch/utils/i18n'
import type { NetworkRequestOptions, NetworkResponse } from '@talex-touch/utils/network'
import type { IPluginFeature } from '@talex-touch/utils/plugin'
import type { PluginActivationIdentity, PluginSecurityContext } from '@talex-touch/utils/transport'
import type {
  PluginBusinessCapabilityOptions,
  PluginBusinessFeatureHost,
  PluginBusinessItemDto,
  PluginBusinessPlugin
} from './plugin-business-capabilities'
import fs from 'node:fs'
import path from 'node:path'
import { resolveLocalizedText } from '@talex-touch/utils/i18n'
import { issuePluginSecurityContext } from '@talex-touch/utils/transport/security/plugin-identity'
import { describe, expect, it, vi } from 'vitest'
import {
  createPluginBusinessCapabilities,
  pluginBusinessSecretPrefix
} from './plugin-business-capabilities'
import { PluginHostCapabilityError, PluginHostCapabilityRegistry } from './plugin-host-capabilities'

const OWNER = Object.freeze({
  protocolVersion: 2 as const,
  activationHandle: 'business-handle',
  hostGeneration: 7
})

function activation(generation = 1, name = 'business-plugin'): PluginActivationIdentity {
  return {
    name,
    pluginInstanceId: 'business-instance',
    activationGeneration: generation,
    key: `business-key-${generation}`
  }
}

function feature(id = 'dynamic-feature'): IPluginFeature {
  return {
    id,
    name: `Feature ${id}`,
    desc: 'Dynamic feature',
    icon: { type: 'class', value: 'i-ri-flashlight-line' },
    keywords: ['dynamic'],
    push: false,
    platform: {},
    commands: [{ type: 'match', value: id }],
    priority: 1,
    experimental: false
  }
}

interface Fixture {
  activation: PluginActivationIdentity
  plugin: PluginBusinessPlugin
  featureHost: PluginBusinessFeatureHost
  options: PluginBusinessCapabilityOptions
  sqliteClient: {
    execute: ReturnType<typeof vi.fn>
    query: ReturnType<typeof vi.fn>
    transaction: ReturnType<typeof vi.fn>
    close: ReturnType<typeof vi.fn>
  }
  clipboard: {
    read: ReturnType<typeof vi.fn>
    write: ReturnType<typeof vi.fn>
    copyAndPaste: ReturnType<typeof vi.fn>
  }
  networkRequest: ReturnType<typeof vi.fn>
  hasPermission: ReturnType<typeof vi.fn>
  secureGet: ReturnType<typeof vi.fn>
  secureSet: ReturnType<typeof vi.fn>
  emittedFiles: string[]
  itemStore: Map<string, PluginBusinessItemDto>
  featureStore: Map<string, IPluginFeature>
  declarativeUi: {
    setLayout: ReturnType<typeof vi.fn>
    showForm: ReturnType<typeof vi.fn>
    setEmptyState: ReturnType<typeof vi.fn>
    setMenuBar: ReturnType<typeof vi.fn>
    clearPluginState: ReturnType<typeof vi.fn>
  }
  preferences: {
    get: ReturnType<typeof vi.fn>
    getAll: ReturnType<typeof vi.fn>
    hasSecret: ReturnType<typeof vi.fn>
    open: ReturnType<typeof vi.fn>
    require: ReturnType<typeof vi.fn>
  }
  notification: {
    notify: ReturnType<typeof vi.fn>
  }
}

function createFixture(pluginName = 'business-plugin'): Fixture {
  const current = activation(1, pluginName)
  const itemStore = new Map<string, PluginBusinessItemDto>()
  const featureStore = new Map<string, IPluginFeature>([
    ['manifest-feature', feature('manifest-feature')]
  ])
  const emittedFiles: string[] = []
  const fileStore = new Map<string, unknown>()
  const featureHost: PluginBusinessFeatureHost = {
    pushItems: vi.fn(async (_scope, items) => {
      for (const item of items) itemStore.set(String(item.id), item)
    }),
    updateItem: vi.fn(async (_scope, id, patch) => {
      const existing = itemStore.get(id)
      if (!existing) return false
      itemStore.set(id, { ...existing, ...patch })
      return true
    }),
    removeItem: vi.fn(async (id) => itemStore.delete(id)),
    clearItems: vi.fn(async () => {
      const count = itemStore.size
      itemStore.clear()
      return count
    }),
    listItems: vi.fn(async () => [...itemStore.values()])
  }
  const plugin: PluginBusinessPlugin = {
    name: current.name,
    sdkapi: 260215,
    getActivationIdentity: vi.fn(() => current),
    getBusinessRuntimeInfo: vi.fn(() => ({
      name: current.name,
      displayName: 'Business Plugin',
      version: '1.0.0',
      description: 'Business capability fixture',
      status: 'enabled',
      sdkapi: 260215,
      category: 'utilities'
    })),
    getDataPath: vi.fn(() => '/fixture/plugins/business-plugin/data'),
    createBusinessFeatureHost: vi.fn(() => featureHost),
    addBusinessFeature: vi.fn(async (input) => {
      if (featureStore.has(input.id)) return false
      featureStore.set(input.id, input)
      return true
    }),
    removeBusinessFeature: vi.fn((id) => featureStore.delete(id)),
    listBusinessFeatures: vi.fn(() => [...featureStore.values()]),
    readBusinessFile: vi.fn(async (name) =>
      fileStore.has(name)
        ? { found: true as const, value: fileStore.get(name) as never }
        : { found: false as const }
    ),
    writeBusinessFile: vi.fn(async (name, value) => {
      fileStore.set(name, value)
      emittedFiles.push(name)
    }),
    removeBusinessFile: vi.fn(async (name) => {
      const removed = fileStore.delete(name)
      if (removed) emittedFiles.push(name)
      return removed
    }),
    listBusinessFiles: vi.fn(async () => [...fileStore.keys()].sort()),
    cleanupBusinessItems: vi.fn(async (_activation, ids) => {
      for (const id of ids) itemStore.delete(id)
    })
  }
  const sqliteClient = {
    execute: vi.fn(async () => ({ rowsAffected: 1, lastInsertRowId: 4 })),
    query: vi.fn(async () => ({ rows: [{ id: 1, title: 'row' }], columns: ['id', 'title'] })),
    transaction: vi.fn(async (statements: unknown[]) => ({
      results: statements.map(() => ({ rowsAffected: 1, lastInsertRowId: null }))
    })),
    close: vi.fn(async () => undefined)
  }
  const clipboard = {
    read: vi.fn(async (request) =>
      request.op === 'text'
        ? { op: 'text' as const, text: 'clipboard text' }
        : {
            op: 'snapshot' as const,
            text: 'clipboard text',
            html: '<b>clipboard</b>',
            hasImage: false,
            hasFiles: false,
            formats: ['text/plain']
          }
    ),
    write: vi.fn(async () => undefined),
    copyAndPaste: vi.fn(async () => ({ success: true }))
  }
  const secureGet = vi.fn(async () => null)
  const secureSet = vi.fn(async () => true)
  const networkRequest = vi.fn(async (request: NetworkRequestOptions): Promise<NetworkResponse> => {
    const responseUrl = new URL(request.url)
    for (const [key, value] of Object.entries(request.query ?? {})) {
      if (value !== null) responseUrl.searchParams.set(key, String(value))
    }
    return {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      data: request.responseType === 'arrayBuffer' ? new Uint8Array([1, 2]).buffer : { ok: true },
      url: responseUrl.toString(),
      ok: true
    }
  })
  const hasPermission = vi.fn(() => true)
  const declarativeUi = {
    setLayout: vi.fn(async () => true),
    showForm: vi.fn(async () => true),
    setEmptyState: vi.fn(async () => true),
    setMenuBar: vi.fn(() => true),
    clearPluginState: vi.fn(async () => undefined)
  }
  const preferences = {
    get: vi.fn(async (_name: string, key: string) =>
      key === 'workMinutes' ? { found: true as const, value: 25 } : { found: false as const }
    ),
    getAll: vi.fn(async () => ({ workMinutes: 25, enableSound: true })),
    hasSecret: vi.fn(async (_name: string, key: string) => key === 'apiKey'),
    open: vi.fn(async () => true),
    require: vi.fn(async (_name: string, key?: string) =>
      key ? { ready: true, found: true, value: 'configured' } : { ready: true, found: false }
    )
  }
  const notification = {
    notify: vi.fn(async () => ({ shown: true }))
  }
  const options: PluginBusinessCapabilityOptions = {
    resolvePlugin: (name) => (name === current.name ? plugin : undefined),
    resolveHostGeneration: (identity) =>
      identity.name === current.name ? identity.activationGeneration + 6 : undefined,
    hasPermission,
    sqliteOwners: {
      acquire: vi.fn(async () => sqliteClient),
      closeActivation: vi.fn(async () => true)
    },
    secureStoreRootPath: '/fixture/root',
    secureStore: { get: secureGet, set: secureSet },
    clipboard,
    openUrl: vi.fn(async (url: string) => ({
      allowed: true as const,
      url,
      protocol: 'https:'
    })),
    network: {
      requestPinned: networkRequest,
      resolveAddresses: vi.fn(async () => ['93.184.216.34'])
    },
    declarativeUi,
    preferences,
    notification
  }
  return {
    activation: current,
    plugin,
    featureHost,
    options,
    sqliteClient,
    clipboard,
    networkRequest,
    hasPermission,
    secureGet,
    secureSet,
    emittedFiles,
    itemStore,
    featureStore,
    declarativeUi,
    preferences,
    notification
  }
}

function createRegistry(
  fixture: Fixture,
  authorize: (pluginName: string, permissionId: string) => boolean = () => true
) {
  const business = createPluginBusinessCapabilities(fixture.options)
  const registry = new PluginHostCapabilityRegistry({
    owner: OWNER,
    activation: fixture.activation,
    resolveCurrentActivation: () => fixture.plugin.getActivationIdentity(),
    authorize,
    watchPermissionRevoked: () => () => undefined,
    onFatalViolation: vi.fn()
  })
  for (const definition of business.definitions) registry.register(definition)
  return { business, registry }
}

const EXPECTED_CAPABILITIES = [
  ['plugin.info.get', undefined],
  ['permission.check', undefined],
  ['feature.registry.add', undefined],
  ['feature.registry.remove', undefined],
  ['feature.registry.list', undefined],
  ['feature.items.push', 'search.root-results'],
  ['feature.items.widget.push', 'search.root-results'],
  ['feature.items.update', 'search.root-results'],
  ['feature.items.remove', undefined],
  ['feature.items.clear', undefined],
  ['feature.items.list', undefined],
  ['storage.file.read', 'storage.plugin'],
  ['storage.file.write', 'storage.plugin'],
  ['storage.file.remove', 'storage.plugin'],
  ['storage.file.list', 'storage.plugin'],
  ['storage.sqlite.execute', 'storage.sqlite'],
  ['storage.sqlite.batch', 'storage.sqlite'],
  ['secret.get', 'storage.plugin'],
  ['secret.set', 'storage.plugin'],
  ['secret.delete', 'storage.plugin'],
  ['clipboard.read', 'clipboard.read'],
  ['clipboard.write', 'clipboard.write'],
  ['clipboard.copy-and-paste', 'clipboard.write'],
  ['open-url', 'network.internet'],
  ['http.request', 'network.internet'],
  ['feature.ui.set-layout', undefined],
  ['feature.ui.show-form', undefined],
  ['feature.ui.set-empty-state', undefined],
  ['feature.ui.set-menubar', undefined],
  ['plugin.preferences.get', undefined],
  ['plugin.preferences.get-all', undefined],
  ['plugin.preferences.has-secret', undefined],
  ['plugin.preferences.open', undefined],
  ['plugin.preferences.require', undefined],
  ['plugin.notification.notify', 'system.notification']
] as const

describe('plugin business capability adapters', () => {
  it('publishes the exact immutable 35-capability production manifest', async () => {
    const fixture = createFixture()
    const business = createPluginBusinessCapabilities(fixture.options)

    expect(business.definitions.map(({ id, permission }) => [id, permission])).toEqual(
      EXPECTED_CAPABILITIES
    )
    expect(Object.isFrozen(business.definitions)).toBe(true)
    expect(business.definitions.every(Object.isFrozen)).toBe(true)

    const capturedWrite = fixture.clipboard.write
    fixture.options.clipboard.write = vi.fn(async () => {
      throw new Error('mutated service')
    })
    const write = business.definitions.find((definition) => definition.id === 'clipboard.write')!
    await expect(
      write.invoke(
        issuePluginSecurityContext(fixture.activation, 'plugin-host', {
          hostGeneration: OWNER.hostGeneration
        }),
        { op: 'write', content: { text: 'captured' } },
        new AbortController().signal,
        { register: vi.fn() } as never
      )
    ).resolves.toEqual({ ok: true })
    expect(capturedWrite).toHaveBeenCalledOnce()
  })

  it('accepts one positive request for every fixed ID', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)
    const requests: Array<[string, unknown, unknown]> = [
      ['plugin.info.get', null, expect.objectContaining({ name: 'business-plugin' })],
      ['permission.check', { permissionId: 'clipboard.write' }, { granted: true }],
      ['feature.registry.add', { feature: feature() }, { added: true }],
      ['feature.registry.remove', { featureId: 'dynamic-feature' }, { removed: true }],
      ['feature.registry.list', null, expect.objectContaining({ features: expect.any(Array) })],
      [
        'feature.items.push',
        {
          scope: 'active-feature',
          items: [
            {
              id: 'owned-item',
              source: { type: 'plugin', id: 'plugin-features' },
              render: { mode: 'default', basic: { title: 'Owned' } }
            }
          ]
        },
        { ok: true }
      ],
      [
        'feature.items.update',
        { scope: 'active-feature', id: 'owned-item', patch: { meta: { priority: 1 } } },
        { updated: true }
      ],
      ['feature.items.list', null, expect.objectContaining({ items: expect.any(Array) })],
      ['feature.items.remove', { id: 'owned-item' }, { removed: true }],
      ['feature.items.clear', null, { removed: 0 }],
      ['storage.file.read', { name: 'state.json' }, { found: false }],
      ['storage.file.write', { name: 'state.json', value: { count: 1 } }, { ok: true }],
      ['storage.file.read', { name: 'state.json' }, { found: true, value: { count: 1 } }],
      ['storage.file.list', null, { names: ['state.json'] }],
      ['storage.file.remove', { name: 'state.json' }, { removed: true }],
      [
        'storage.sqlite.execute',
        { op: 'query', sql: 'SELECT id, title FROM notes', params: [] },
        { op: 'query', rows: [{ id: 1, title: 'row' }], columns: ['id', 'title'] }
      ],
      [
        'storage.sqlite.execute',
        { op: 'execute', sql: 'INSERT INTO notes(title) VALUES (?)', params: ['row'] },
        { op: 'execute', rowsAffected: 1, lastInsertRowId: 4 }
      ],
      [
        'storage.sqlite.batch',
        { statements: [{ sql: 'INSERT INTO notes(title) VALUES (?)', params: ['batch'] }] },
        { results: [{ rowsAffected: 1, lastInsertRowId: null }] }
      ],
      ['secret.get', { key: 'token' }, { found: false }],
      ['secret.set', { key: 'token', value: 'secret-value' }, { ok: true }],
      ['secret.delete', { key: 'token' }, { ok: true }],
      ['clipboard.read', { op: 'text' }, { op: 'text', text: 'clipboard text' }],
      ['clipboard.write', { op: 'write', content: { text: 'write' } }, { ok: true }],
      ['clipboard.copy-and-paste', { text: 'paste' }, { success: true }],
      ['open-url', { url: 'https://example.com/docs' }, { opened: true, protocol: 'https:' }],
      [
        'http.request',
        { method: 'GET', url: 'https://example.com/data', responseType: 'json' },
        expect.objectContaining({ status: 200, data: { ok: true }, ok: true })
      ],
      [
        'feature.ui.set-layout',
        { layout: { mode: 'grid', columns: 4, aspectRatio: '1:1', showDetail: true } },
        { ok: true }
      ],
      [
        'feature.ui.show-form',
        {
          form: {
            kind: 'form',
            id: 'add-key',
            title: 'Add API Key',
            fields: [{ key: 'apiKey', type: 'secret', title: 'API Key', required: true }]
          }
        },
        { ok: true }
      ],
      [
        'feature.ui.set-empty-state',
        { emptyState: { kind: 'setup', title: 'Setup required', openPreferences: true } },
        { ok: true }
      ],
      ['feature.ui.set-menubar', { spec: { visible: true, title: '25:00' } }, { ok: true }],
      ['plugin.preferences.get', { key: 'workMinutes' }, { found: true, value: 25 }],
      ['plugin.preferences.get-all', null, { values: { workMinutes: 25, enableSound: true } }],
      ['plugin.preferences.has-secret', { key: 'apiKey' }, { present: true }],
      ['plugin.preferences.open', null, { opened: true }],
      [
        'plugin.preferences.require',
        { key: 'apiKey' },
        { ready: true, found: true, value: 'configured' }
      ],
      [
        'plugin.notification.notify',
        { title: 'Pomodoro complete', body: 'Take a 5 minute break' },
        { shown: true }
      ]
    ]

    for (const [id, request, expected] of requests) {
      const result = await registry.dispatch(id as never, request).catch((error: unknown) => {
        const code = error instanceof Error ? error.message : String(error)
        throw new Error(`${id}: ${code}`)
      })
      expect(result).toEqual(expected)
    }
    expect(fixture.emittedFiles).toEqual(['state.json', 'state.json'])
  })

  it('rejects malformed exact DTOs for every fixed ID before host work', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)
    const malformed = new Map<string, unknown>([
      ['plugin.info.get', {}],
      ['permission.check', { permissionId: 'clipboard.write', pluginName: 'other' }],
      ['feature.registry.add', { feature: { ...feature(), extra: true } }],
      ['feature.registry.remove', { featureId: 'x', pluginName: 'other' }],
      ['feature.registry.list', {}],
      ['feature.items.push', { scope: 'active-feature', items: [{ id: 'x' }], key: 'forged' }],
      ['feature.items.update', { scope: 'active-feature', id: 'x', patch: { title: 'x' } }],
      ['feature.items.remove', { id: 'x', generation: 1 }],
      ['feature.items.clear', {}],
      ['feature.items.list', {}],
      ['storage.file.read', { name: '../secret.json' }],
      ['storage.file.write', { name: 'x.json', value: 1, pluginName: 'other' }],
      ['storage.file.remove', { name: '' }],
      ['storage.file.list', {}],
      ['storage.sqlite.execute', { op: 'query', sql: 'SELECT 1', sdkapi: 260215 }],
      ['storage.sqlite.batch', { statements: 'not-an-array' }],
      ['secret.get', { key: 'invalid key' }],
      ['secret.set', { key: 'token', value: null }],
      ['secret.delete', { key: 'token', value: 'forged' }],
      ['clipboard.read', { op: 'native' }],
      ['clipboard.write', { op: 'write', content: {} }],
      ['clipboard.copy-and-paste', { text: 'x', nativeImage: true }],
      ['open-url', { url: 'https://example.com', key: 'forged' }],
      ['http.request', { method: 'TRACE', url: 'https://example.com', responseType: 'json' }],
      ['feature.ui.set-layout', { layout: { mode: 'grid', columns: 99 } }],
      [
        'feature.ui.show-form',
        {
          form: {
            kind: 'form',
            id: 'bad',
            title: 'Bad secret default',
            fields: [{ key: 'k', type: 'secret', title: 'K', default: 'hardcoded' }]
          }
        }
      ],
      ['feature.ui.set-empty-state', { emptyState: { kind: 'invalid', title: 'Nope' } }],
      ['feature.ui.set-menubar', { spec: { visible: 'yes' } }],
      ['plugin.preferences.get', { key: 'bad key!' }],
      ['plugin.preferences.get-all', { featureId: 123 }],
      ['plugin.preferences.has-secret', { key: '' }],
      ['plugin.preferences.open', { extra: true }],
      ['plugin.preferences.require', { key: 'bad key!' }],
      ['plugin.notification.notify', { title: '' }]
    ])

    for (const [id] of EXPECTED_CAPABILITIES) {
      await expect(registry.dispatch(id, malformed.get(id))).rejects.toEqual(
        new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST')
      )
    }
    expect(fixture.clipboard.write).not.toHaveBeenCalled()
    expect(fixture.networkRequest).not.toHaveBeenCalled()
  })

  it('rejects host-action, file-icon and custom-render item capability bypasses', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)
    const baseItem = {
      id: 'strict-item',
      source: { type: 'plugin', id: 'plugin-features' },
      render: { mode: 'default', basic: { title: 'Strict item' } }
    }
    const hostileItems = [
      { ...baseItem, source: { ...baseItem.source, permission: 'system' } },
      { ...baseItem, icon: { type: 'file', value: '/tmp/host-file' } },
      {
        ...baseItem,
        render: {
          mode: 'default',
          basic: { title: 'Strict item', icon: { type: 'file', value: '/tmp/host-file' } }
        }
      },
      {
        ...baseItem,
        actions: [{ id: 'open', type: 'open', payload: { path: '/tmp/host-file' } }]
      },
      {
        ...baseItem,
        actions: [{ id: 'copy', type: 'plugin', condition: 'always' }]
      },
      {
        ...baseItem,
        actions: [{ id: 'copy', type: 'plugin', group: 'sudo' }]
      },
      {
        ...baseItem,
        actions: [{ id: 'copy', type: 'plugin', confirm: { title: '' } }]
      },
      {
        ...baseItem,
        render: { mode: 'custom', custom: { type: 'html', content: '<script />' } }
      },
      { ...baseItem, meta: { file: { path: '/tmp/host-file' } } }
    ]

    for (const hostileItem of hostileItems) {
      await expect(
        registry.dispatch('feature.items.push', {
          scope: 'active-feature',
          items: [hostileItem]
        })
      ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'))
    }
    expect(fixture.featureHost.pushItems).not.toHaveBeenCalled()
  })

  it('publishes owner-derived custom widget items only for registered same-plugin renderers', async () => {
    const fixture = createFixture('touch-intelligence')
    fixture.featureStore.set('intelligence-ask', {
      ...feature('intelligence-ask'),
      interaction: {
        type: 'widget',
        path: 'ask-panel',
        showInput: true,
        allowInput: true,
        sendMode: true,
        forceMax: true
      }
    } as never)
    fixture.featureStore.set('renderer-alias', {
      ...feature('renderer-alias'),
      interaction: { type: 'widget', rendererFeatureId: 'intelligence-ask' }
    } as never)
    fixture.featureStore.set('chained-widget', {
      ...feature('chained-widget'),
      interaction: { type: 'widget', rendererFeatureId: 'renderer-alias' }
    } as never)
    fixture.featureStore.set('ambiguous-renderer', {
      ...feature('ambiguous-renderer'),
      interaction: {
        type: 'widget',
        path: 'ambiguous-panel',
        rendererFeatureId: 'intelligence-ask'
      }
    } as never)
    fixture.featureStore.set('ambiguous-widget', {
      ...feature('ambiguous-widget'),
      interaction: { type: 'widget', rendererFeatureId: 'ambiguous-renderer' }
    } as never)
    const { business, registry } = createRegistry(fixture)
    const item = {
      id: 'intelligence-widget',
      source: { type: 'plugin', id: 'child-source', name: 'child-name' },
      actions: [
        {
          id: 'retry',
          type: 'plugin',
          label: 'Retry',
          payload: { requestId: 'request-1' },
          primary: true
        },
        {
          id: 'open-intelligence-settings',
          type: 'navigate',
          label: 'Settings',
          payload: { path: '/intelligence/channels' },
          primary: false
        }
      ],
      meta: {
        pluginName: 'touch-intelligence',
        featureId: 'intelligence-ask',
        status: 'ready',
        keepCoreBoxOpen: true,
        defaultAction: 'intelligence-action',
        actionId: 'retry',
        payload: { requestId: 'request-1' },
        intelligence: { status: 'ready', contextPackageId: 'package-1' }
      },
      render: {
        mode: 'custom',
        basic: {
          title: 'Intelligence answer',
          subtitle: 'Ready',
          icon: { type: 'class', value: 'i-ri-sparkling-line' }
        },
        custom: {
          type: 'vue',
          content: 'touch-intelligence::intelligence-ask',
          data: { answer: 'bounded answer', updatedAt: 1 }
        }
      }
    }

    await expect(
      registry.dispatch('feature.items.widget.push', {
        scope: 'active-feature',
        items: [item]
      })
    ).resolves.toEqual({ ok: true })
    const stored = fixture.itemStore.get('intelligence-widget')
    expect(stored).toMatchObject({
      source: { type: 'plugin', id: 'plugin-features', name: 'touch-intelligence' },
      meta: { pluginName: 'touch-intelligence', featureId: 'intelligence-ask' },
      render: {
        mode: 'custom',
        custom: {
          type: 'vue',
          content: 'touch-intelligence::intelligence-ask',
          data: { answer: 'bounded answer' }
        }
      }
    })
    expect(stored?.source).not.toEqual(item.source)

    const cases = [
      { ...item, meta: { ...item.meta, pluginName: 'other-plugin' } },
      {
        ...item,
        render: {
          ...item.render,
          custom: { ...item.render.custom, content: 'other-plugin::intelligence-ask' }
        }
      },
      {
        ...item,
        actions: [
          {
            id: 'open-remote',
            type: 'navigate',
            label: 'Remote',
            payload: { path: 'https://example.com' }
          }
        ]
      },
      {
        ...item,
        actions: [
          {
            id: 'open-arbitrary-internal-route',
            type: 'navigate',
            label: 'Internal',
            payload: { path: '/developer/hidden' }
          }
        ]
      },
      {
        ...item,
        actions: [
          {
            id: 'open-intelligence-settings',
            type: 'navigate',
            label: 'Wrong settings route',
            payload: { path: '/plugin/touch-intelligence' }
          }
        ]
      },
      {
        ...item,
        render: {
          ...item.render,
          basic: { ...item.render.basic, icon: { type: 'file', value: '/private/icon.png' } }
        }
      },
      {
        ...item,
        meta: { ...item.meta, featureId: 'chained-widget' },
        render: {
          ...item.render,
          custom: { ...item.render.custom, content: 'touch-intelligence::renderer-alias' }
        }
      },
      {
        ...item,
        meta: { ...item.meta, featureId: 'ambiguous-widget' },
        render: {
          ...item.render,
          custom: { ...item.render.custom, content: 'touch-intelligence::ambiguous-renderer' }
        }
      },
      { ...item, meta: { ...item.meta, featureId: 'unknown-feature' } }
    ]
    for (const value of cases) {
      await expect(
        registry.dispatch('feature.items.widget.push', {
          scope: 'active-feature',
          items: [value]
        })
      ).rejects.toBeInstanceOf(PluginHostCapabilityError)
    }

    await business.closeActivation(fixture.activation)
    expect(fixture.itemStore.has('intelligence-widget')).toBe(false)
  })

  it('rejects proxied nested host services without evaluating proxy traps', async () => {
    const fixture = createFixture()
    const trap = vi.fn(() => {
      throw new Error('proxy trap must stay contained')
    })
    const clipboard = new Proxy(fixture.options.clipboard, { get: trap })

    expect(() => createPluginBusinessCapabilities({ ...fixture.options, clipboard })).toThrow(
      'PLUGIN_BUSINESS_CAPABILITY_INVALID'
    )
    expect(trap).not.toHaveBeenCalled()
  })

  it('rejects top-level option accessors without evaluating them', () => {
    const fixture = createFixture()
    const getter = vi.fn(() => fixture.options.clipboard)
    const hostile = { ...fixture.options }
    Object.defineProperty(hostile, 'clipboard', {
      configurable: true,
      enumerable: true,
      get: getter
    })

    expect(() => createPluginBusinessCapabilities(hostile)).toThrow(
      'PLUGIN_BUSINESS_CAPABILITY_INVALID'
    )
    expect(getter).not.toHaveBeenCalled()
  })

  it('rejects dynamic record proxies before evaluating their traps', () => {
    const fixture = createFixture()
    const business = createPluginBusinessCapabilities(fixture.options)
    const http = business.definitions.find((definition) => definition.id === 'http.request')!
    const ownKeys = vi.fn(() => {
      throw new Error('proxy trap must not run')
    })
    const headers = new Proxy({}, { ownKeys })

    expect(() =>
      http.validateRequest({
        method: 'GET',
        url: 'https://example.com/data',
        headers,
        responseType: 'json'
      })
    ).toThrow('PLUGIN_BUSINESS_CAPABILITY_INVALID')
    expect(ownKeys).not.toHaveBeenCalled()

    expect(() =>
      http.validateRequest({
        method: 'GET',
        url: 'https://example.com/data',
        headers: { 'x-test': 'allowed\r\nforged: value' },
        responseType: 'json'
      })
    ).toThrow('PLUGIN_BUSINESS_CAPABILITY_INVALID')
  })

  it('rejects hostile sparse arrays and dynamic renderer paths', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)

    const sparseItems = Array.from({ length: 2 })
    sparseItems[1] = {
      id: 'sparse',
      source: { type: 'plugin', id: 'plugin-features' },
      render: { mode: 'default', basic: { title: 'Sparse' } }
    }
    await expect(
      registry.dispatch('feature.items.push', { scope: 'active-feature', items: sparseItems })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'))

    await expect(
      registry.dispatch('feature.registry.add', {
        feature: {
          ...feature('path-feature'),
          interaction: { type: 'widget', path: 'unbuilt-widget' }
        }
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'))
    expect(fixture.networkRequest).not.toHaveBeenCalled()
    expect(fixture.plugin.addBusinessFeature).not.toHaveBeenCalled()
  })

  it('rechecks branded authority, key, generation, plugin and host generation inside the adapter', async () => {
    const fixture = createFixture()
    const business = createPluginBusinessCapabilities(fixture.options)
    const definition = business.definitions.find((entry) => entry.id === 'plugin.info.get')!
    const resources = {
      register: vi.fn(() => ({ id: 'unused', kind: 'resource' as const }))
    }
    const invoke = (context: PluginSecurityContext) =>
      definition.invoke(context, null, new AbortController().signal, resources as never)

    await expect(
      invoke({
        name: fixture.activation.name,
        uniqueKey: fixture.activation.key,
        identity: {
          pluginName: fixture.activation.name,
          pluginInstanceId: fixture.activation.pluginInstanceId,
          activationGeneration: fixture.activation.activationGeneration,
          authority: 'plugin-host',
          hostGeneration: OWNER.hostGeneration
        }
      })
    ).rejects.toThrow('PLUGIN_BUSINESS_CAPABILITY_AUTHORITY_INVALID')

    const wrongKey = issuePluginSecurityContext(fixture.activation, 'plugin-host', {
      hostGeneration: OWNER.hostGeneration
    })
    wrongKey.uniqueKey = 'stolen-key'
    await expect(invoke(wrongKey)).rejects.toThrow('PLUGIN_BUSINESS_CAPABILITY_AUTHORITY_INVALID')

    const stale = issuePluginSecurityContext(activation(2), 'plugin-host', {
      hostGeneration: OWNER.hostGeneration
    })
    await expect(invoke(stale)).rejects.toThrow('PLUGIN_BUSINESS_CAPABILITY_AUTHORITY_INVALID')

    const crossPlugin = issuePluginSecurityContext(
      {
        name: 'other-plugin',
        pluginInstanceId: 'other-instance',
        activationGeneration: 1,
        key: 'other-key'
      },
      'plugin-host',
      { hostGeneration: OWNER.hostGeneration }
    )
    await expect(invoke(crossPlugin)).rejects.toThrow(
      'PLUGIN_BUSINESS_CAPABILITY_AUTHORITY_INVALID'
    )

    const wrongHost = issuePluginSecurityContext(fixture.activation, 'plugin-host', {
      hostGeneration: OWNER.hostGeneration + 1
    })
    await expect(invoke(wrongHost)).rejects.toThrow('PLUGIN_BUSINESS_CAPABILITY_AUTHORITY_INVALID')
    expect(fixture.plugin.getBusinessRuntimeInfo).not.toHaveBeenCalled()
  })

  it('checks canonical capability permissions on every registry call', async () => {
    const fixture = createFixture()
    const decisions: string[] = []
    const { registry } = createRegistry(fixture, (_pluginName, permissionId) => {
      decisions.push(permissionId)
      return permissionId === 'storage.plugin'
    })

    await expect(registry.dispatch('storage.file.list', null)).resolves.toEqual({ names: [] })
    await expect(registry.dispatch('clipboard.read', { op: 'text' })).rejects.toEqual(
      new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED')
    )
    expect(decisions).toEqual(['storage.plugin', 'clipboard.read'])
    expect(fixture.clipboard.read).not.toHaveBeenCalled()
  })

  it('checks an exact permission DTO against the authoritative plugin sdkapi', async () => {
    const fixture = createFixture()
    fixture.hasPermission.mockReturnValue(false)
    const { registry } = createRegistry(fixture)

    await expect(
      registry.dispatch('permission.check', { permissionId: 'clipboard.write' })
    ).resolves.toEqual({ granted: false })
    expect(fixture.hasPermission).toHaveBeenCalledWith('business-plugin', 'clipboard.write', 260215)
    await expect(
      registry.dispatch('permission.check', {
        permissionId: 'clipboard.write',
        sdkapi: 1
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'))
  })

  it('prevents foreign feature/item mutation and exact old-generation cleanup from deleting newer items', async () => {
    const fixture = createFixture()
    const first = createPluginBusinessCapabilities(fixture.options)
    const firstRegistry = new PluginHostCapabilityRegistry({
      owner: OWNER,
      activation: fixture.activation,
      resolveCurrentActivation: () => fixture.plugin.getActivationIdentity(),
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      onFatalViolation: vi.fn()
    })
    for (const definition of first.definitions) firstRegistry.register(definition)

    await expect(
      firstRegistry.dispatch('feature.registry.remove', { featureId: 'manifest-feature' })
    ).resolves.toEqual({ removed: false })
    await expect(
      firstRegistry.dispatch('feature.items.remove', { id: 'foreign-item' })
    ).resolves.toEqual({ removed: false })

    await firstRegistry.dispatch('feature.registry.add', { feature: feature('owned-feature') })
    await firstRegistry.dispatch('feature.items.push', {
      scope: 'active-feature',
      items: [
        {
          id: 'shared-item',
          source: { type: 'plugin', id: 'plugin-features' },
          render: { mode: 'default', basic: { title: 'generation one' } }
        }
      ]
    })

    const secondActivation = activation(2)
    vi.mocked(fixture.plugin.getActivationIdentity).mockReturnValue(secondActivation)
    const secondRegistry = new PluginHostCapabilityRegistry({
      owner: { ...OWNER, activationHandle: 'second', hostGeneration: OWNER.hostGeneration + 1 },
      activation: secondActivation,
      resolveCurrentActivation: () => secondActivation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      onFatalViolation: vi.fn()
    })
    for (const definition of first.definitions) secondRegistry.register(definition)
    vi.mocked(fixture.featureHost.pushItems).mockRejectedValueOnce(
      new Error('replacement failed before commit')
    )
    await expect(
      secondRegistry.dispatch('feature.items.push', {
        scope: 'active-feature',
        items: [
          {
            id: 'shared-item',
            source: { type: 'plugin', id: 'plugin-features' },
            render: { mode: 'default', basic: { title: 'failed replacement' } }
          }
        ]
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'))
    expect(fixture.itemStore.get('shared-item')).toMatchObject({
      render: { basic: { title: 'generation one' } }
    })

    await secondRegistry.dispatch('feature.items.push', {
      scope: 'active-feature',
      items: [
        {
          id: 'shared-item',
          source: { type: 'plugin', id: 'plugin-features' },
          render: { mode: 'default', basic: { title: 'generation two' } }
        }
      ]
    })
    expect(fixture.featureHost.pushItems).toHaveBeenLastCalledWith(
      'active-feature',
      expect.any(Array),
      expect.any(AbortSignal),
      [{ id: 'shared-item', activation: fixture.activation }]
    )

    await first.closeActivation(fixture.activation)
    expect(fixture.options.sqliteOwners.closeActivation).toHaveBeenCalledWith({
      pluginName: 'business-plugin',
      pluginInstanceId: 'business-instance',
      activationGeneration: 1
    })
    expect(fixture.itemStore.get('shared-item')).toMatchObject({
      render: { basic: { title: 'generation two' } }
    })
    expect(fixture.featureStore.has('owned-feature')).toBe(false)
  })

  it('tracks committed item side effects for teardown even when cancellation wins the response race', async () => {
    const fixture = createFixture()
    const { business, registry } = createRegistry(fixture)
    const controller = new AbortController()
    vi.mocked(fixture.featureHost.pushItems).mockImplementationOnce(async (_scope, items) => {
      for (const item of items) fixture.itemStore.set(String(item.id), item)
      controller.abort()
    })

    await expect(
      registry.dispatch(
        'feature.items.push',
        {
          scope: 'active-feature',
          items: [
            {
              id: 'cancelled-after-commit',
              source: { type: 'plugin', id: 'plugin-features' },
              render: { mode: 'default', basic: { title: 'Committed' } }
            }
          ]
        },
        controller.signal
      )
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_CANCELLED'))
    await vi.waitFor(() => expect(registry.activeCount).toBe(0))
    expect(fixture.itemStore.has('cancelled-after-commit')).toBe(true)

    await business.closeActivation(fixture.activation)
    expect(fixture.itemStore.has('cancelled-after-commit')).toBe(false)
  })

  it('does not close an activation when the key does not match its recorded identity', async () => {
    const fixture = createFixture()
    const { business, registry } = createRegistry(fixture)
    await registry.dispatch('plugin.info.get', null)

    await business.closeActivation({ ...fixture.activation, key: 'forged-key' })

    expect(fixture.options.sqliteOwners.closeActivation).not.toHaveBeenCalled()
    await expect(registry.dispatch('plugin.info.get', null)).resolves.toMatchObject({
      name: fixture.activation.name
    })
  })

  it('continues exact-activation teardown after item cleanup fails and returns a stable error', async () => {
    const fixture = createFixture()
    const { business, registry } = createRegistry(fixture)
    await registry.dispatch('feature.registry.add', { feature: feature('owned-on-close') })
    await registry.dispatch('feature.items.push', {
      scope: 'active-feature',
      items: [
        {
          id: 'owned-on-close',
          source: { type: 'plugin', id: 'plugin-features' },
          render: { mode: 'default', basic: { title: 'Owned on close' } }
        }
      ]
    })
    vi.mocked(fixture.plugin.cleanupBusinessItems).mockRejectedValueOnce(
      new Error('/private/item-cleanup-detail')
    )

    await expect(business.closeActivation(fixture.activation)).rejects.toThrow(
      'PLUGIN_BUSINESS_CLEANUP_FAILED'
    )
    expect(fixture.plugin.removeBusinessFeature).toHaveBeenCalledWith('owned-on-close')
    expect(fixture.options.sqliteOwners.closeActivation).toHaveBeenCalledWith({
      pluginName: fixture.activation.name,
      pluginInstanceId: fixture.activation.pluginInstanceId,
      activationGeneration: fixture.activation.activationGeneration
    })
    expect(fixture.itemStore.has('owned-on-close')).toBe(true)

    await expect(business.closeActivation(fixture.activation)).resolves.toBeUndefined()
    expect(fixture.plugin.cleanupBusinessItems).toHaveBeenCalledTimes(2)
    expect(fixture.itemStore.has('owned-on-close')).toBe(false)
  })

  it('keeps storage bounds, SQLite policy and secret material behind strict host seams', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)
    const secret = 'value-that-must-not-leak'
    fixture.secureGet.mockResolvedValue(secret)

    await expect(
      registry.dispatch('storage.file.write', {
        name: 'too-large.json',
        value: 'x'.repeat(1024 * 1024 + 1)
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'))
    await expect(
      registry.dispatch('storage.sqlite.execute', {
        op: 'execute',
        sql: "ATTACH DATABASE '/tmp/foreign.sqlite' AS other"
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'))
    await expect(
      registry.dispatch('storage.sqlite.batch', {
        statements: Array.from({ length: 65 }, () => ({ sql: 'DELETE FROM notes' }))
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'))
    await expect(registry.dispatch('secret.get', { key: 'token' })).resolves.toEqual({
      found: true,
      value: secret
    })
    expect(fixture.secureGet).toHaveBeenCalledWith(
      '/fixture/root',
      `${pluginBusinessSecretPrefix('business-plugin')}token`
    )

    fixture.secureSet.mockRejectedValue(new Error(`${secret}: native failure`))
    const failure = await registry
      .dispatch('secret.set', { key: 'token', value: secret })
      .catch((error) => error)
    expect(failure).toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'))
    expect(JSON.stringify(failure)).not.toContain(secret)
  })

  it('routes clipboard through the injected service and contains HTTP SSRF, cancel and oversize', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)

    await registry.dispatch('clipboard.write', { op: 'write', content: { text: 'host seam' } })
    expect(fixture.clipboard.write).toHaveBeenCalledWith(
      { op: 'write', content: { text: 'host seam' } },
      expect.objectContaining({ identity: expect.objectContaining({ authority: 'plugin-host' }) }),
      expect.any(AbortSignal)
    )

    await expect(
      registry.dispatch('open-url', { url: 'https://user:secret@example.com' })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'))

    fixture.options.network.resolveAddresses = vi.fn(async () => ['127.0.0.1'])
    const privateBusiness = createPluginBusinessCapabilities(fixture.options)
    const privateRegistry = new PluginHostCapabilityRegistry({
      owner: OWNER,
      activation: fixture.activation,
      resolveCurrentActivation: () => fixture.activation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      onFatalViolation: vi.fn()
    })
    for (const definition of privateBusiness.definitions) privateRegistry.register(definition)
    await expect(
      privateRegistry.dispatch('http.request', {
        method: 'GET',
        url: 'http://localhost/admin',
        responseType: 'text'
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'))
    await expect(
      privateRegistry.dispatch('http.request', {
        method: 'GET',
        url: 'http://[::ffff:7f00:1]/admin',
        responseType: 'text'
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'))
    expect(fixture.networkRequest).not.toHaveBeenCalled()

    fixture.networkRequest.mockImplementationOnce(
      async (request: NetworkRequestOptions) =>
        await new Promise<NetworkResponse>((_resolve, reject) => {
          request.signal?.addEventListener('abort', () => reject(new Error('aborted')), {
            once: true
          })
        })
    )
    const controller = new AbortController()
    const pending = registry.dispatch(
      'http.request',
      { method: 'GET', url: 'https://example.com/slow', responseType: 'text' },
      controller.signal
    )
    controller.abort()
    await expect(pending).rejects.toEqual(
      new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_CANCELLED')
    )

    fixture.networkRequest.mockResolvedValueOnce({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: 'x'.repeat(1024 * 1024 + 1),
      url: 'https://example.com/large',
      ok: true
    })
    await expect(
      registry.dispatch('http.request', {
        method: 'GET',
        url: 'https://example.com/large',
        responseType: 'text'
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_RESULT'))
    expect(fixture.networkRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ url: 'https://example.com/large', retryPolicy: { maxRetries: 0 } }),
      {
        resolvedAddresses: ['93.184.216.34'],
        maxResponseBytes: 768 * 1024
      }
    )
  })

  it('fails HTTP closed when the host cannot guarantee connect-time address pinning', async () => {
    const fixture = createFixture()
    const unpinnedOptions = {
      ...fixture.options,
      network: {
        resolveAddresses: fixture.options.network.resolveAddresses
      }
    } as unknown as PluginBusinessCapabilityOptions
    const business = createPluginBusinessCapabilities(unpinnedOptions)
    const registry = new PluginHostCapabilityRegistry({
      owner: OWNER,
      activation: fixture.activation,
      resolveCurrentActivation: () => fixture.activation,
      authorize: () => true,
      watchPermissionRevoked: () => () => undefined,
      onFatalViolation: vi.fn()
    })
    for (const definition of business.definitions) registry.register(definition)

    await expect(
      registry.dispatch('http.request', {
        method: 'GET',
        url: 'https://example.com/data',
        responseType: 'json'
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'))
    expect(fixture.options.network.resolveAddresses).not.toHaveBeenCalled()
    expect(fixture.networkRequest).not.toHaveBeenCalled()
  })

  it('does not evaluate accessors returned by host services', async () => {
    const fixture = createFixture()
    const decisionGetter = vi.fn(() => true)
    fixture.options.openUrl = vi.fn(async () => {
      const decision = { protocol: 'https:' }
      Object.defineProperty(decision, 'allowed', {
        enumerable: true,
        get: decisionGetter
      })
      return decision as never
    })
    const { registry } = createRegistry(fixture)

    await expect(
      registry.dispatch('open-url', { url: 'https://example.com/docs' })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_RESULT'))
    expect(decisionGetter).not.toHaveBeenCalled()
  })

  it('rejects SQL parameter and host result accessors without evaluating them', async () => {
    const fixture = createFixture()
    const business = createPluginBusinessCapabilities(fixture.options)
    const sqlite = business.definitions.find(
      (definition) => definition.id === 'storage.sqlite.execute'
    )!
    const parameterGetter = vi.fn(() => 'secret')
    const parameter = Object.create(null)
    Object.defineProperty(parameter, 'value', {
      enumerable: true,
      get: parameterGetter
    })

    expect(() =>
      sqlite.validateRequest({ op: 'query', sql: 'SELECT ?', params: [parameter] })
    ).toThrow('PLUGIN_BUSINESS_CAPABILITY_INVALID')
    expect(parameterGetter).not.toHaveBeenCalled()

    const resultGetter = vi.fn(() => [])
    const hostileResult = { columns: [] }
    Object.defineProperty(hostileResult, 'rows', {
      enumerable: true,
      get: resultGetter
    })
    fixture.sqliteClient.query.mockResolvedValueOnce(hostileResult as never)
    const { registry } = createRegistry(fixture)
    await expect(
      registry.dispatch('storage.sqlite.execute', {
        op: 'query',
        sql: 'SELECT id FROM notes',
        params: []
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_RESULT'))
    expect(resultGetter).not.toHaveBeenCalled()
  })

  it('rejects hostile HTTP host results before reading response fields', async () => {
    const fixture = createFixture()
    const statusGetter = vi.fn(() => 200)
    const response = {
      statusText: 'OK',
      headers: {},
      data: { ok: true },
      url: 'https://example.com/data',
      ok: true
    }
    Object.defineProperty(response, 'status', {
      enumerable: true,
      get: statusGetter
    })
    fixture.networkRequest.mockResolvedValueOnce(response as never)
    const { registry } = createRegistry(fixture)

    await expect(
      registry.dispatch('http.request', {
        method: 'GET',
        url: 'https://example.com/data',
        responseType: 'json'
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_RESULT'))
    expect(statusGetter).not.toHaveBeenCalled()

    const byteTrap = vi.fn(() => null)
    fixture.networkRequest.mockResolvedValueOnce({
      status: 200,
      statusText: 'OK',
      headers: {},
      data: new Proxy({}, { getPrototypeOf: byteTrap }),
      url: 'https://example.com/bytes',
      ok: true
    })
    await expect(
      registry.dispatch('http.request', {
        method: 'GET',
        url: 'https://example.com/bytes',
        responseType: 'bytes'
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_RESULT'))
    expect(byteTrap).not.toHaveBeenCalled()
  })

  it('rejects hostile feature-list and SQLite-client containers without evaluating traps', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)
    await registry.dispatch('feature.items.push', {
      scope: 'active-feature',
      items: [
        {
          id: 'owned-item',
          source: { type: 'plugin', id: 'plugin-features' },
          render: { mode: 'default', basic: { title: 'Owned' } }
        }
      ]
    })
    const listTrap = vi.fn(() => 'owned-item')
    const hostileItem = {
      source: { type: 'plugin', id: 'plugin-features' },
      render: { mode: 'default', basic: { title: 'Owned' } }
    }
    Object.defineProperty(hostileItem, 'id', {
      enumerable: true,
      get: listTrap
    })
    vi.mocked(fixture.featureHost.listItems).mockResolvedValueOnce([hostileItem] as never)

    const listFailure = await registry.dispatch('feature.items.list', null).catch((error) => error)
    expect(listFailure).toBeInstanceOf(PluginHostCapabilityError)
    if (!(listFailure instanceof PluginHostCapabilityError)) throw listFailure
    expect(listFailure.code).toBe('PLUGIN_HOST_CAPABILITY_INVALID_RESULT')
    expect(listTrap.mock.calls.length).toBe(0)

    const queryGetter = vi.fn(() => vi.fn())
    const hostileClient = {
      execute: vi.fn(),
      transaction: vi.fn(),
      close: vi.fn()
    }
    Object.defineProperty(hostileClient, 'query', {
      enumerable: true,
      get: queryGetter
    })
    vi.mocked(fixture.options.sqliteOwners.acquire).mockResolvedValueOnce(hostileClient as never)
    await expect(
      registry.dispatch('storage.sqlite.execute', {
        op: 'query',
        sql: 'SELECT id FROM notes',
        params: []
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'))
    expect(queryGetter).not.toHaveBeenCalled()
  })

  it('blocks reserved and private-transition addresses while allowing mapped public IPs', async () => {
    for (const address of ['203.0.113.7', '64:ff9b::7f00:1']) {
      const fixture = createFixture()
      fixture.options.network.resolveAddresses = vi.fn(async () => [address])
      const { registry } = createRegistry(fixture)
      await expect(
        registry.dispatch('http.request', {
          method: 'GET',
          url: 'https://example.com/data',
          responseType: 'json'
        })
      ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_HANDLER_FAILED'))
      expect(fixture.networkRequest).not.toHaveBeenCalled()
    }

    const publicFixture = createFixture()
    publicFixture.options.network.resolveAddresses = vi.fn(async () => ['::ffff:5db8:d822'])
    const { registry } = createRegistry(publicFixture)
    await expect(
      registry.dispatch('http.request', {
        method: 'GET',
        url: 'https://example.com/data',
        responseType: 'json'
      })
    ).resolves.toMatchObject({ status: 200, ok: true })
    expect(publicFixture.networkRequest).toHaveBeenCalledWith(expect.any(Object), {
      resolvedAddresses: ['::ffff:5db8:d822'],
      maxResponseBytes: 768 * 1024
    })
  })

  it('derives collision-resistant secret namespaces from dotted plugin names and keys', async () => {
    const first = createFixture()
    const second = createFixture()
    for (const [fixture, name] of [
      [first, 'alpha'],
      [second, 'alpha.beta']
    ] as const) {
      Object.assign(fixture.activation, { name })
      Object.assign(fixture.plugin, { name })
    }
    const firstRegistry = createRegistry(first).registry
    const secondRegistry = createRegistry(second).registry

    await firstRegistry.dispatch('secret.set', { key: 'beta.token', value: 'first' })
    await secondRegistry.dispatch('secret.set', { key: 'token', value: 'second' })

    const firstKey = first.secureSet.mock.calls[0]?.[1]
    const secondKey = second.secureSet.mock.calls[0]?.[1]
    expect(firstKey).not.toBe(secondKey)
  })

  it('projects the official Intelligence manifest feature inventory for isolated widget ownership', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)
    const manifest = JSON.parse(
      fs.readFileSync(
        path.resolve(process.cwd(), '../../plugins/touch-intelligence/manifest.json'),
        'utf8'
      )
    ) as {
      features: Array<
        Omit<IPluginFeature, 'name' | 'desc'> & {
          name: LocalizedTextValue
          desc: LocalizedTextValue
        }
      >
    }
    // The loader resolves localized manifest text (plugin-loaders.ts resolveManifestFeature)
    // before features reach the plugin, so the runtime list only ever carries strings.
    vi.mocked(fixture.plugin.listBusinessFeatures).mockReturnValue(
      manifest.features.map((feature) => ({
        ...feature,
        name: resolveLocalizedText(feature.name, 'en-US'),
        desc: resolveLocalizedText(feature.desc, 'en-US')
      }))
    )

    const result = await registry.dispatch('feature.registry.list', null)

    expect(result).toMatchObject({
      features: expect.arrayContaining([expect.objectContaining({ id: 'intelligence-ask' })])
    })
    expect(JSON.stringify(result)).not.toMatch(/(?:^|["'])\/(?:Users|private|home)\//)
  })

  it('projects declared webcontent features without exposing their host interaction path', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)
    vi.mocked(fixture.plugin.listBusinessFeatures).mockReturnValue([
      {
        ...feature('declared-webcontent'),
        commands: [{ type: 'match', value: 'open-manager' }],
        interaction: {
          type: 'webcontent',
          path: '/manager/private-route',
          showInput: false
        }
      }
    ])

    const result = (await registry.dispatch('feature.registry.list', null)) as {
      features: IPluginFeature[]
    }

    expect(result.features).toEqual([
      expect.objectContaining({
        id: 'declared-webcontent',
        commands: [{ type: 'match', value: 'open-manager' }]
      })
    ])
    expect(result.features[0]).not.toHaveProperty('interaction')
    expect(JSON.stringify(result)).not.toContain('/manager/private-route')
  })

  it('rejects dynamic webcontent features and hostile nested interaction records', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)
    const accessorTrap = vi.fn()
    const proxyTrap = vi.fn()
    const accessorInteraction = Object.defineProperty({}, 'type', {
      enumerable: true,
      get: accessorTrap
    })
    const proxyInteraction = new Proxy({}, { ownKeys: proxyTrap })

    for (const interaction of [
      { type: 'webcontent', path: '/dynamic-view' },
      accessorInteraction,
      proxyInteraction
    ]) {
      await expect(
        registry.dispatch('feature.registry.add', {
          feature: { ...feature('hostile-interaction'), interaction }
        })
      ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'))
    }

    expect(fixture.plugin.addBusinessFeature).not.toHaveBeenCalled()
    expect(accessorTrap).not.toHaveBeenCalled()
    expect(proxyTrap).not.toHaveBeenCalled()
  })

  it('accepts a safe relative file icon and forwards it to the feature host', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)
    const item = {
      id: 'relative-icon-item',
      source: { type: 'plugin', id: 'plugin-features' },
      render: {
        mode: 'default',
        basic: { title: 'Relative icon', icon: { type: 'file', value: 'assets/logo.svg' } }
      }
    }

    await expect(
      registry.dispatch('feature.items.push', { scope: 'active-feature', items: [item] })
    ).resolves.toEqual({ ok: true })
    expect(fixture.featureHost.pushItems).toHaveBeenCalledWith(
      'active-feature',
      [
        expect.objectContaining({
          id: 'relative-icon-item',
          render: expect.objectContaining({
            basic: expect.objectContaining({ icon: { type: 'file', value: 'assets/logo.svg' } })
          })
        })
      ],
      expect.any(AbortSignal),
      expect.any(Array)
    )
    expect(fixture.itemStore.get('relative-icon-item')).toMatchObject({
      render: { basic: { icon: { type: 'file', value: 'assets/logo.svg' } } }
    })

    for (const value of ['/private/plugin/icon.svg', '../assets/logo.svg', 'assets/../logo.svg']) {
      await expect(
        registry.dispatch('feature.items.push', {
          scope: 'active-feature',
          items: [
            {
              ...item,
              id: `invalid-${value}`,
              render: {
                ...item.render,
                basic: { ...item.render.basic, icon: { type: 'file', value } }
              }
            }
          ]
        })
      ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'))
    }
    expect(fixture.featureHost.pushItems).toHaveBeenCalledOnce()
  })

  it('rejects absolute dynamic feature icons and redacts host file paths from feature results', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)

    await expect(
      registry.dispatch('feature.registry.add', {
        feature: {
          ...feature('absolute-icon'),
          icon: { type: 'file', value: '/private/plugin/icon.png' }
        }
      })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'))
    expect(fixture.plugin.addBusinessFeature).not.toHaveBeenCalled()

    vi.mocked(fixture.plugin.listBusinessFeatures).mockReturnValue([
      {
        ...feature('host-file-icon'),
        icon: { type: 'file', value: '/private/plugin/resolved-icon.png' }
      }
    ])
    const result = await registry.dispatch('feature.registry.list', null)
    expect(JSON.stringify(result)).not.toContain('/private/plugin')
    expect(result).toMatchObject({
      features: [{ id: 'host-file-icon', icon: { type: 'class' } }]
    })
  })

  it('unlocks sanitized svg/swatch icons, detail, ticker, section, action group/confirm, and PreviewResultCard while rejecting XSS payloads', async () => {
    const fixture = createFixture()
    const { registry } = createRegistry(fixture)

    const validDeclarativeItem = {
      id: 'color-1',
      source: { type: 'plugin', id: 'plugin-features', name: 'touch-color-studio' },
      section: { id: 'palette', title: 'Tailwind Palette', priority: 1 },
      actions: [
        {
          id: 'delete-color',
          type: 'plugin',
          label: 'Delete',
          shortcut: '⌘⌫',
          group: 'danger',
          confirm: {
            title: 'Delete saved swatch?',
            message: 'This cannot be undone.',
            confirmLabel: 'Delete',
            destructive: true
          }
        }
      ],
      render: {
        mode: 'default',
        basic: {
          title: 'Sky 500',
          subtitle: '#0ea5e9',
          accessory: 'AA 4.6:1',
          tags: [{ text: 'Tailwind', variant: 'outlined' }],
          icon: { type: 'swatch', value: '#0ea5e9', secondary: '#0284c7', shape: 'rounded' }
        },
        detail: {
          title: 'Sky 500',
          markdown: '### CSS\n`color: #0ea5e9;`',
          code: { content: 'color: #0ea5e9;', language: 'css' },
          swatch: { color: '#0ea5e9', contrast: '4.6:1' },
          metadata: [{ label: 'HEX', value: '#0ea5e9', copyable: true }],
          svg: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#0ea5e9" /></svg>'
        },
        ticker: { kind: 'totp-period', periodSec: 30, label: 's' },
        section: { id: 'palette', title: 'Tailwind Palette', priority: 1 }
      }
    }

    const validSvgIconItem = {
      id: 'svg-1',
      source: { type: 'plugin', id: 'plugin-features' },
      render: {
        mode: 'default',
        basic: {
          title: 'Check Icon',
          icon: {
            type: 'svg',
            value:
              '<svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7" stroke="currentColor" /></svg>'
          }
        }
      }
    }

    const validPreviewCardItem = {
      id: 'preview-1',
      source: { type: 'plugin', id: 'plugin-features' },
      render: {
        mode: 'custom',
        basic: { title: 'QR Preview' },
        custom: {
          type: 'vue',
          content: 'core-preview-card',
          data: {
            abilityId: 'qr',
            title: 'QR Code',
            primaryValue: 'https://tuff.tagzxia.com',
            accentColor: '#0ea5e9',
            badges: ['SVG'],
            chips: [{ label: 'Mode', value: 'UTF-8' }],
            sections: [{ title: 'Details', rows: [{ label: 'Length', value: '24' }] }]
          }
        }
      }
    }

    await expect(
      registry.dispatch('feature.items.push', {
        scope: 'active-feature',
        items: [validDeclarativeItem, validSvgIconItem, validPreviewCardItem]
      })
    ).resolves.toEqual({ ok: true })
    expect(fixture.itemStore.size).toBe(3)
    expect(
      (fixture.itemStore.get('svg-1')?.render as { basic: { icon: { value: string } } }).basic.icon
        .value
    ).toContain('xmlns="http://www.w3.org/2000/svg"')

    // Reject XSS SVG icon, XSS detail SVG, CSS-injection swatch, and arbitrary Vue custom render fail-closed
    const hostilePayloads = [
      {
        ...validSvgIconItem,
        id: 'xss-svg',
        render: {
          mode: 'default',
          basic: {
            title: 'XSS',
            icon: { type: 'svg', value: '<svg><script>alert(1)</script></svg>' }
          }
        }
      },
      {
        ...validSvgIconItem,
        id: 'xss-detail',
        render: {
          mode: 'default',
          basic: { title: 'XSS Detail' },
          detail: { title: 'Bad', svg: '<svg onload="alert(1)"><path d="M0 0" /></svg>' }
        }
      },
      {
        ...validSvgIconItem,
        id: 'css-inject-swatch',
        render: {
          mode: 'default',
          basic: {
            title: 'Bad Swatch',
            icon: { type: 'swatch', value: 'red; background-image: url(https://evil.test)' }
          }
        }
      },
      {
        ...validPreviewCardItem,
        id: 'bad-custom-vue',
        render: {
          mode: 'custom',
          basic: { title: 'Bad Vue' },
          custom: { type: 'vue', content: 'arbitrary-component', data: {} }
        }
      }
    ]

    for (const hostile of hostilePayloads) {
      await expect(
        registry.dispatch('feature.items.push', {
          scope: 'active-feature',
          items: [hostile]
        })
      ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_INVALID_REQUEST'))
    }
  })

  it('permission-gates plugin.notification.notify fail-closed and clears UI state on clearItems and closeActivation', async () => {
    const fixture = createFixture()
    const denied = createRegistry(fixture, (_plugin, perm) => perm !== 'system.notification')
    await expect(
      denied.registry.dispatch('plugin.notification.notify', { title: 'Blocked' })
    ).rejects.toEqual(new PluginHostCapabilityError('PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED'))
    expect(fixture.notification.notify).not.toHaveBeenCalled()

    const allowed = createRegistry(fixture)
    await allowed.registry.dispatch('feature.items.clear', null)
    expect(fixture.declarativeUi.clearPluginState).toHaveBeenCalledWith(fixture.activation.name)

    fixture.declarativeUi.clearPluginState.mockClear()
    await allowed.business.closeActivation(fixture.activation)
    expect(fixture.declarativeUi.clearPluginState).toHaveBeenCalledWith(fixture.activation.name)
  })
})
