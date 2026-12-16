import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { detectSecretText, maskSecretPreview, pluginLifecycle } from './main'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(__dirname, '..')

describe('clipboard-history declarative quick-browse Prelude', () => {
  const pushedItems: any[] = []
  let layout: any = null
  let emptyState: any = null
  const clipboardWrites: string[] = []
  const pastedPayloads: any[] = []
  const openedUrls: string[] = []

  beforeEach(async () => {
    pushedItems.length = 0
    layout = null
    emptyState = null
    clipboardWrites.length = 0
    pastedPayloads.length = 0
    openedUrls.length = 0
    await pluginLifecycle.onDestroy()

    ;(globalThis as any).plugin = {
      feature: {
        async clearItems() {
          pushedItems.length = 0
        },
        async pushItems(items: any[]) {
          pushedItems.push(...items)
        },
        async setLayout(next: any) {
          layout = next
        },
        async setEmptyState(spec: any) {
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

  it('pushes classified JSON, color, link, and redacted secret entries via declarative TuffView IR', async () => {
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
    expect(layout).toEqual({ mode: 'list', showDetail: true })
    expect(emptyState).toBeNull()
    expect(pushedItems).toHaveLength(4)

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
    expect(detectSecretText(secretVal)).toBe(true)
    expect(maskSecretPreview(secretVal)).not.toContain('1234567890abcdef')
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
