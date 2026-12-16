// @vitest-environment node
import fs from 'node:fs'
import Module from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { transformWithEsbuild } from 'vite'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(__dirname, '..')
const mainTsPath = path.join(__dirname, 'main.ts')

const ALLOWED_V2_ITEM_KEYS = new Set([
  'id',
  'source',
  'kind',
  'actions',
  'meta',
  'render',
  'scoring',
  'section',
])

function countDtoMembers(value: unknown): number {
  if (!value || typeof value !== 'object')
    return 0
  if (Array.isArray(value)) {
    let total = value.length
    for (const entry of value)
      total += countDtoMembers(entry)
    return total
  }
  const keys = Object.keys(value)
  let total = keys.length
  for (const key of keys)
    total += countDtoMembers((value as Record<string, unknown>)[key])
  return total
}

function measureDtoStringBytes(value: unknown, encoder: TextEncoder): number {
  if (typeof value === 'string')
    return encoder.encode(value).byteLength
  if (!value || typeof value !== 'object')
    return 0
  if (Array.isArray(value)) {
    let total = 0
    for (const entry of value)
      total += measureDtoStringBytes(entry, encoder)
    return total
  }
  let total = 0
  for (const [key, val] of Object.entries(value)) {
    total += encoder.encode(key).byteLength
    total += measureDtoStringBytes(val, encoder)
  }
  return total
}

interface CompiledPrelude {
  onFeatureTriggered: (featureId: string, query: unknown) => Promise<boolean>
  onItemAction: (item: any, context?: { actionId?: string }) => Promise<any>
  onDestroy: () => Promise<void>
}

describe('clipboard-history declarative quick-browse Prelude', () => {
  let builtCode = ''
  let pluginLifecycle!: CompiledPrelude

  const pushedItems: any[] = []
  const callOrder: string[] = []
  let layout: any = null
  let emptyState: any = null
  const clipboardWrites: string[] = []
  const pastedPayloads: any[] = []
  const openedUrls: string[] = []

  beforeAll(async () => {
    const source = fs.readFileSync(mainTsPath, 'utf8')
    const transformed = await transformWithEsbuild(source, mainTsPath, {
      format: 'cjs',
      loader: 'ts',
      minify: true,
      platform: 'node',
      target: 'node24',
    })
    builtCode = transformed.code

    const compiledPath = path.join(__dirname, 'main.compiled.cjs')
    const mod = new Module(compiledPath)
    mod.filename = compiledPath
    mod.paths = (Module as unknown as { _nodeModulePaths: (dir: string) => string[] })._nodeModulePaths(__dirname)
    ;(mod as unknown as { _compile: (code: string, filename: string) => void })._compile(builtCode, compiledPath)
    pluginLifecycle = mod.exports as CompiledPrelude
  })

  beforeEach(async () => {
    pushedItems.length = 0
    callOrder.length = 0
    layout = null
    emptyState = null
    clipboardWrites.length = 0
    pastedPayloads.length = 0
    openedUrls.length = 0
    await pluginLifecycle.onDestroy()

    ;(globalThis as any).plugin = {
      feature: {
        async clearItems() {
          callOrder.push('clearItems')
          pushedItems.length = 0
          // Mirror V2 host `feature.items.clear` resetting declarative layout/emptyState
          layout = null
          emptyState = null
        },
        async pushItems(items: any[]) {
          callOrder.push('pushItems')
          pushedItems.push(...items)
        },
        async setLayout(next: any) {
          callOrder.push('setLayout')
          layout = next
        },
        async setEmptyState(spec: any) {
          callOrder.push('setEmptyState')
          emptyState = spec
        },
      },
    }
    ;(globalThis as any).openUrl = async (url: string) => {
      openedUrls.push(url)
    }
  })

  afterEach(async () => {
    await pluginLifecycle.onDestroy()
    delete (globalThis as any).plugin
    delete (globalThis as any).clipboard
    delete (globalThis as any).openUrl
  })

  it('compiles to pure CJS with zero __esModule and only supported V2 lifecycle exports', () => {
    expect(builtCode).not.toContain('__esModule')
    expect(Object.keys(pluginLifecycle).sort()).toEqual([
      'onDestroy',
      'onFeatureTriggered',
      'onItemAction',
    ])
    for (const key of Object.keys(pluginLifecycle)) {
      expect(typeof (pluginLifecycle as unknown as Record<string, unknown>)[key]).toBe('function')
    }
  })

  it('declares clipboard-quick-browse as declarative push feature alongside full webcontent manager', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(pluginRoot, 'manifest.json'), 'utf8'))
    const quick = manifest.features.find((f: any) => f.id === 'clipboard-quick-browse')
    const full = manifest.features.find((f: any) => f.id === 'clipboard-history')

    expect(quick).toBeDefined()
    expect(quick.push).toBe(true)
    expect(quick.interaction).toBeUndefined()
    expect(full?.interaction?.type).toBe('webcontent')
    expect(manifest.searchProviders.some((p: any) => p.featureId === 'clipboard-quick-browse')).toBe(true)
  })

  it('pushes V2-compliant JSON, color, link, and redacted secret entries via declarative TuffView IR', async () => {
    const secretVal = 'sk-proj-1234567890abcdef1234567890'
    ;(globalThis as any).clipboard = {
      history: {
        getHistory: vi.fn(async () => ({
          history: [
            { id: 1, type: 'text', content: '{"hello":"tuff"}', timestamp: Date.now() },
            { id: 2, type: 'text', content: '#0ea5e9', timestamp: Date.now() - 1000 },
            { id: 3, type: 'text', content: 'https://example.com/docs', timestamp: Date.now() - 2000 },
            { id: 4, type: 'text', content: secretVal, timestamp: Date.now() - 3000 },
          ],
        })),
      },
      async writeText(text: string) {
        clipboardWrites.push(text)
      },
      async copyAndPaste(payload: any) {
        pastedPayloads.push(payload)
        return true
      },
    }

    const ok = await pluginLifecycle.onFeatureTriggered('clipboard-quick-browse', { text: 'clip' })
    expect(ok).toBe(true)
    expect(callOrder.indexOf('clearItems')).toBeLessThan(callOrder.indexOf('setLayout'))
    expect(layout).toEqual({ mode: 'list', showDetail: true })
    expect(emptyState).toBeNull()
    expect(pushedItems).toHaveLength(4)

    // Strict V2 host TuffItem schema validation across all emitted items
    for (const item of pushedItems) {
      for (const key of Object.keys(item)) {
        expect(ALLOWED_V2_ITEM_KEYS.has(key)).toBe(true)
      }
      expect(item.source).toEqual({
        type: 'plugin',
        id: 'plugin-features',
        name: 'Clipboard Quick Browse',
      })
      for (const action of item.actions ?? []) {
        expect(action.type).toBe('plugin')
      }
    }

    // JSON item carries interactive jsonTree codeBlock + splitDetail + tabFilter
    const jsonItem = pushedItems[0]
    expect(jsonItem.render.detail.codeBlock.jsonTree).toBe(true)
    expect(jsonItem.render.detail.tabFilter.tabs.some((t: any) => t.id === 'color' && t.count === 1)).toBe(true)
    expect(jsonItem.render.detail.splitDetail.items).toHaveLength(4)

    // Color item carries swatch icon + detail swatch
    const colorItem = pushedItems[1]
    expect(colorItem.render.basic.icon).toEqual({ type: 'swatch', value: '#0ea5e9', shape: 'rounded' })
    expect(colorItem.render.detail.swatch.color).toBe('#0ea5e9')

    // Link item opens URL through openUrl facade
    const linkItem = pushedItems[2]
    const openRes = await pluginLifecycle.onItemAction(linkItem, { actionId: 'open-link' })
    expect(openRes.success).toBe(true)
    expect(openedUrls).toEqual(['https://example.com/docs'])

    // Secret item masks raw secret in title/detail preview, while explicit paste writes full secret via SDK gate
    const secretItem = pushedItems[3]
    expect(secretItem.render.basic.title).toContain('敏感凭据（已脱敏）')
    expect(JSON.stringify(secretItem)).not.toContain(secretVal)

    const pasteRes = await pluginLifecycle.onItemAction(secretItem, { actionId: 'paste-entry' })
    expect(pasteRes.success).toBe(true)
    expect(pastedPayloads[0]).toEqual({ text: secretVal })

    // Category filter tab action narrows visible entries
    const tabRes = await pluginLifecycle.onItemAction(jsonItem, { actionId: 'filter-tab:color' })
    expect(tabRes.success).toBe(true)
    expect(pushedItems).toHaveLength(1)
    expect(pushedItems[0].id).toBe('clip-hist-2')
  })

  it('pastes the highlighted splitDetail entry rather than items[0] (prevents secret leak on Enter)', async () => {
    const secretVal = 'sk-proj-TOPSECRET-9999888877776666'
    ;(globalThis as any).clipboard = {
      history: {
        getHistory: vi.fn(async () => ({
          history: [
            { id: 1, type: 'text', content: secretVal, timestamp: Date.now() },
            { id: 2, type: 'text', content: 'hello world', timestamp: Date.now() - 1000 },
          ],
        })),
      },
      async copyAndPaste(payload: any) {
        pastedPayloads.push(payload)
        return true
      },
    }

    await pluginLifecycle.onFeatureTriggered('clipboard-quick-browse', { text: 'clip' })
    expect(pushedItems).toHaveLength(2)

    const firstItem = pushedItems[0]
    const splitItems = firstItem.render.detail.splitDetail.items
    expect(splitItems).toHaveLength(2)
    expect(splitItems[0].actionId).toBe('paste-entry:clip-hist-1')
    expect(splitItems[1].actionId).toBe('paste-entry:clip-hist-2')

    // Pressing Enter on splitItems[1] dispatches its actionId against props.item (firstItem = secret)
    const pasteRes = await pluginLifecycle.onItemAction(firstItem, { actionId: splitItems[1].actionId })
    expect(pasteRes.success).toBe(true)
    expect(pastedPayloads).toEqual([{ text: 'hello world' }])
    expect(JSON.stringify(pastedPayloads)).not.toContain(secretVal)

    // Unknown per-entry paste-entry:<id> fails closed and NEVER falls back to items[0]
    pastedPayloads.length = 0
    const forgedRes = await pluginLifecycle.onItemAction(firstItem, { actionId: 'paste-entry:nonexistent' })
    expect(forgedRes.success).toBe(false)
    expect(forgedRes.status).toBe('blocked')
    expect(forgedRes.reason).toBe('invalid-action')
    expect(pastedPayloads).toEqual([])
  })

  it('keeps items[0] splitDetail safely under V2 128 KiB string-byte and 1,024-member budgets for 20x20KB JSON entries', async () => {
    const largeEntries = Array.from({ length: 20 }, (_, idx) => ({
      id: idx + 1,
      type: 'text' as const,
      content: JSON.stringify({
        index: idx,
        payload: `中文数据-${idx}-`.repeat(1_200),
      }),
      timestamp: Date.now() - idx * 1000,
    }))
    ;(globalThis as any).clipboard = {
      history: {
        getHistory: vi.fn(async () => ({ history: largeEntries })),
      },
    }

    await pluginLifecycle.onFeatureTriggered('clipboard-quick-browse', { text: 'clip' })
    expect(pushedItems).toHaveLength(20)

    const encoder = new TextEncoder()
    for (const item of pushedItems) {
      expect(measureDtoStringBytes(item, encoder)).toBeLessThan(128 * 1024)
      expect(countDtoMembers(item)).toBeLessThan(1_024)
    }

    const splitItems = pushedItems[0].render.detail.splitDetail.items
    expect(splitItems).toHaveLength(20)
    for (const row of splitItems) {
      expect(encoder.encode(row.detail.summary).byteLength).toBeLessThanOrEqual(512)
      if (row.detail.codeBlock?.content) {
        expect(encoder.encode(row.detail.codeBlock.content).byteLength).toBeLessThanOrEqual(2 * 1024)
      }
    }
  })

  it('works with standard V2 Prelude clipboard.read snapshot and fails closed on permission denial', async () => {
    ;(globalThis as any).clipboard = {
      read: vi.fn(async () => ({ text: 'git status --short' })),
      writeText: vi.fn(async (text: string) => {
        clipboardWrites.push(text)
      }),
    }

    await pluginLifecycle.onFeatureTriggered('clipboard-quick-browse', { text: '' })
    expect(pushedItems).toHaveLength(1)
    expect(pushedItems[0].render.detail.codeBlock.language).toBe('bash')

    const copyRes = await pluginLifecycle.onItemAction(pushedItems[0], { actionId: 'copy-entry' })
    expect(copyRes.success).toBe(true)
    expect(clipboardWrites).toEqual(['git status --short'])

    // Permission denied fails closed with declarative permission card
    ;(globalThis as any).clipboard = {
      read: vi.fn(async () => {
        throw Object.assign(new Error('Permission denied'), {
          code: 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED',
        })
      }),
    }
    await pluginLifecycle.onFeatureTriggered('clipboard-quick-browse', { text: '' })
    expect(emptyState?.kind).toBe('permission')
    expect(emptyState?.permissionId).toBe('clipboard.read')
    expect(pushedItems).toHaveLength(0)
  })
})
