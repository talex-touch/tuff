import fs from 'node:fs'
import Module from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(__dirname, '..')

const state = {
  items: [] as any[],
  layout: null as any,
  emptyState: null as any,
  form: null as any,
  callOrder: [] as string[],
  clipboardText: '',
  clipboardWrites: [] as string[],
  readError: null as Error | null,
  writeError: null as Error | null,
}

;(globalThis as any).plugin = {
  feature: {
    async clearItems() {
      state.callOrder.push('clearItems')
      state.items.length = 0
      state.layout = null
      state.emptyState = null
    },
    async pushItems(items: any[]) {
      state.callOrder.push('pushItems')
      state.items.push(...items)
    },
    async setLayout(layout: any) {
      state.callOrder.push('setLayout')
      state.layout = layout
    },
    async setEmptyState(spec: any) {
      state.callOrder.push('setEmptyState')
      state.emptyState = spec
    },
    async showForm(spec: any) {
      state.callOrder.push('showForm')
      state.form = spec
    },
  },
}

;(globalThis as any).clipboard = {
  async readText() {
    if (state.readError)
      throw state.readError
    return state.clipboardText
  },
  async writeText(value: string) {
    if (state.writeError)
      throw state.writeError
    state.clipboardWrites.push(value)
  },
}

;(globalThis as any).logger = { warn() {}, error() {}, info() {} }

function loadPluginModule(filename: string): any {
  const source = fs.readFileSync(filename, 'utf8')
  const mod = new Module(filename)
  mod.filename = filename
  mod.paths = (Module as any)._nodeModulePaths(path.dirname(filename))
  ;(mod as any)._compile(source, filename)
  return mod.exports
}

const pluginModule = loadPluginModule(path.join(pluginRoot, 'index.js'))

describe('json-formatter declarative-first Prelude', () => {
  beforeEach(() => {
    state.items.length = 0
    state.layout = null
    state.emptyState = null
    state.form = null
    state.callOrder.length = 0
    state.clipboardText = ''
    state.clipboardWrites.length = 0
    state.readError = null
    state.writeError = null
  })

  it('migrates manifest to declarative push mode with zero webcontent interaction', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'manifest.json'), 'utf8'))
    const pkg = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'package.json'), 'utf8'))
    const feat = manifest.features.find((f: any) => f.id === 'json-formatter-format')

    expect(manifest.main).toBe('index.js')
    expect(feat.push).toBe(true)
    expect(feat.interaction).toBeUndefined()
    expect(manifest.searchProviders.some((p: any) => p.featureId === 'json-formatter-format')).toBe(true)
    expect(pkg.tuff.surface).toBe('prelude')
  })

  it('formats inline JSON into declarative codeBlock (jsonTree), minify, sort, YAML, XML, and flatten cards', async () => {
    const t0 = performance.now()
    const ok = await pluginModule.onFeatureTriggered('json-formatter-format', {
      text: 'json {"z": 1, "a": {"nested": "x & y"}, "123 bad": [1, 2]}',
    })
    const elapsedMs = performance.now() - t0

    expect(ok).toBe(true)
    expect(elapsedMs).toBeLessThan(50)
    expect(state.layout).toEqual({ mode: 'list', showDetail: true })
    expect(state.emptyState).toBeNull()

    const prettyCard = state.items.find(i => i.id === 'json-format-pretty')
    expect(prettyCard).toBeDefined()
    expect(prettyCard.render.detail.codeBlock.language).toBe('json')
    expect(prettyCard.render.detail.codeBlock.jsonTree).toBe(true)
    expect(prettyCard.render.detail.actionBar.actions.some((a: any) => a.actionId === 'copy-pretty')).toBe(true)

    const yamlCard = state.items.find(i => i.id === 'json-to-yaml')
    expect(yamlCard.render.detail.codeBlock.language).toBe('yaml')
    expect(yamlCard.render.detail.codeBlock.content).toContain('nested:')

    const xmlCard = state.items.find(i => i.id === 'json-to-xml')
    expect(xmlCard.render.detail.codeBlock.language).toBe('xml')
    expect(xmlCard.render.detail.codeBlock.content).toContain('<_123_bad>')
    expect(xmlCard.render.detail.codeBlock.content).toContain('x &amp; y')

    const sortedCard = state.items.find(i => i.id === 'json-sort-keys')
    const sortedKeys = Object.keys(JSON.parse(sortedCard.render.detail.codeBlock.content))
    expect(sortedKeys).toEqual(['123 bad', 'a', 'z'])

    const flattenCard = state.items.find(i => i.id === 'json-flatten')
    expect(JSON.parse(flattenCard.render.detail.codeBlock.content)['a.nested']).toBe('x & y')

    // Permission-gated copy action
    const copyRes = await pluginModule.onItemAction(prettyCard, { actionId: 'copy-pretty' })
    expect(copyRes.success).toBe(true)
    expect(state.clipboardWrites).toHaveLength(1)
    expect(JSON.parse(state.clipboardWrites[0])).toEqual({
      'z': 1,
      'a': { nested: 'x & y' },
      '123 bad': [1, 2],
    })
  })

  it('parses safe JS/JSON5 object literals and rejects dangerous script payloads', async () => {
    await pluginModule.onFeatureTriggered('json-formatter-format', {
      text: '{ name: \'Tuff\', tags: [\'a\', \'b\',], }',
    })
    const prettyCard = state.items.find(i => i.id === 'json-format-pretty')
    expect(prettyCard).toBeDefined()
    expect(JSON.parse(prettyCard.render.detail.codeBlock.content)).toEqual({
      name: 'Tuff',
      tags: ['a', 'b'],
    })

    state.items.length = 0
    await pluginModule.onFeatureTriggered('json-formatter-format', {
      text: '{ evil: () => alert(1) }',
    })
    expect(state.items.some(i => i.id === 'json-parse-error')).toBe(true)
  })

  it('supports inline pipe path query and inline === diff without eval', async () => {
    await pluginModule.onFeatureTriggered('json-formatter-format', {
      text: '{"users":[{"name":"Ada"},{"name":"Grace"}]} | $.users.*.name',
    })
    const queryCard = state.items.find(i => i.id === 'json-query-result')
    expect(queryCard).toBeDefined()
    expect(JSON.parse(queryCard.render.detail.codeBlock.content)).toEqual(['Ada', 'Grace'])

    state.items.length = 0
    await pluginModule.onFeatureTriggered('json-formatter-format', {
      text: '{"a": 1, "b": 2} === {"a": 1, "b": 3, "c": 4}',
    })
    const diffCard = state.items.find(i => i.id === 'json-diff-result')
    expect(diffCard).toBeDefined()
    expect(diffCard.render.detail.codeBlock.language).toBe('diff')
    expect(diffCard.render.detail.codeBlock.content).toContain('~ b: 2 -> 3')
    expect(diffCard.render.detail.codeBlock.content).toContain('+ c: 4')
  })

  it('opens native CoreBox forms and processes onFormSubmit for input and diff', async () => {
    await pluginModule.onFeatureTriggered('json-formatter-format', { text: '{"x":1}' })
    const prettyCard = state.items.find(i => i.id === 'json-format-pretty')

    const openRes = await pluginModule.onItemAction(prettyCard, { actionId: 'open-diff-form' })
    expect(openRes.success).toBe(true)
    expect(state.form.kind).toBe('form')
    expect(state.form.id).toBe('json-formatter-diff')

    const submitRes = await pluginModule.onFormSubmit('json-formatter-diff', {
      left: '{"k": 1}',
      right: '{"k": 2}',
    })
    expect(submitRes.ok).toBe(true)
    expect(state.form).toBeNull()
    expect(state.items.some(i => i.id === 'json-diff-result')).toBe(true)

    const badSubmit = await pluginModule.onFormSubmit('json-formatter-input', {
      json: '{invalid json',
    })
    expect(badSubmit.ok).toBe(false)
    expect(badSubmit.error).toContain('JSON 解析失败')
  })

  it('fails closed on clipboard.read and clipboard.write permission denial', async () => {
    state.readError = Object.assign(new Error('denied'), {
      code: 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED',
    })
    await pluginModule.onFeatureTriggered('json-formatter-format', { text: '' })
    expect(state.emptyState?.kind).toBe('permission')
    expect(state.emptyState?.permissionId).toBe('clipboard.read')

    state.items.length = 0
    state.emptyState = null
    state.readError = null
    await pluginModule.onFeatureTriggered('json-formatter-format', { text: '{"ok":true}' })
    state.writeError = Object.assign(new Error('denied'), {
      code: 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED',
    })
    const card = state.items.find(i => i.id === 'json-format-pretty')
    const copyRes = await pluginModule.onItemAction(card, { actionId: 'copy-pretty' })
    expect(copyRes.success).toBe(false)
    expect(copyRes.status).toBe('blocked')
    expect(copyRes.reason).toBe('permission-denied')
  })

  it('conforms to V2 host TuffItem schema (source.id, action.type, clearItems ordering, UTF-8 byte budget)', async () => {
    const cjkPayload = JSON.stringify({ text: '中文测试内容'.repeat(12_000) })
    await pluginModule.onFeatureTriggered('json-formatter-format', { text: cjkPayload })

    expect(state.items.length).toBeGreaterThan(0)
    // clearItems runs before setLayout/setEmptyState so V2 host clear does not wipe declarative layout
    expect(state.callOrder.indexOf('clearItems')).toBeLessThan(state.callOrder.indexOf('setLayout'))
    expect(state.layout).toEqual({ mode: 'list', showDetail: true })

    const allowedItemKeys = new Set(['id', 'source', 'kind', 'actions', 'meta', 'render', 'scoring', 'section'])
    const encoder = new TextEncoder()
    for (const item of state.items) {
      for (const key of Object.keys(item)) {
        expect(allowedItemKeys.has(key)).toBe(true)
      }
      expect(item.source).toEqual({
        type: 'plugin',
        id: 'plugin-features',
        name: 'JSON Formatter',
      })
      for (const action of item.actions ?? []) {
        expect(action.type).toBe('plugin')
      }
      const codeContent = item.render?.detail?.codeBlock?.content
      if (typeof codeContent === 'string') {
        expect(encoder.encode(codeContent).byteLength).toBeLessThanOrEqual(48 * 1024)
      }
      expect(encoder.encode(JSON.stringify(item)).byteLength).toBeLessThan(128 * 1024)
    }
  })
})
