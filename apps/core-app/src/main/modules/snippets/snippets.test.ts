import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseMarkdownSnippet, serializeMarkdownSnippet } from './frontmatter'
import { expandSnippetPlaceholders } from './placeholders'
import { MarkdownSnippetRepository } from './repository'
import {
  SnippetKeywordExpansionEngine,
  createUiohookAdapterFromHook,
  type GlobalKeyHookHandle,
  type KeywordExpansionDelivery,
  type KeystrokeInputEvent,
  type UiohookLike
} from './keyword-expander'
import { EventEmitter } from 'node:events'
import { SnippetsSearchProvider } from './provider'
import { SnippetsModule, assertHostOwnedSnippets } from './index'

vi.mock('electron', () => ({
  app: {
    getPath: () => os.tmpdir(),
    getAppPath: () => process.cwd(),
    isPackaged: false
  },
  clipboard: {
    readText: () => '',
    writeText: () => undefined,
    readHTML: () => '',
    readImage: () => ({ isEmpty: () => true }),
    readRTF: () => '',
    write: () => undefined,
    clear: () => undefined
  },
  ipcMain: {
    on: vi.fn(),
    handle: vi.fn(),
    removeListener: vi.fn(),
    removeHandler: vi.fn()
  },
  MessageChannelMain: vi.fn(),
  systemPreferences: {
    isTrustedAccessibilityClient: () => false
  }
}))

vi.mock('../box-tool/search-engine/search-core', () => ({
  default: {
    registerProvider: vi.fn(),
    unregisterProvider: vi.fn()
  }
}))

describe('Markdown Snippets frontmatter', () => {
  it('round-trips YAML frontmatter fields including special characters, tags, keyword and pinned', () => {
    const serialized = serializeMarkdownSnippet({
      title: 'Greeting: Formal #1',
      keyword: ';greet',
      tags: ['work', 'email:reply', 'work'],
      pinned: true,
      content: 'Hello {argument:there},\n\nSent on {date}.\n{cursor}'
    })

    expect(serialized).toContain('title: "Greeting: Formal #1"')
    expect(serialized).toContain('keyword: ;greet')
    expect(serialized).toContain('pinned: true')

    const parsed = parseMarkdownSnippet(serialized, 'fallback')
    expect(parsed.hasFrontmatter).toBe(true)
    expect(parsed.title).toBe('Greeting: Formal #1')
    expect(parsed.keyword).toBe(';greet')
    expect(parsed.tags).toEqual(['work', 'email:reply'])
    expect(parsed.pinned).toBe(true)
    expect(parsed.content).toBe('Hello {argument:there},\n\nSent on {date}.\n{cursor}')
  })

  it('parses block-list YAML tags and plain .md files without frontmatter', () => {
    const withBlockTags = [
      '---',
      'title: Release Notes',
      'tags:',
      '  - release',
      '  - changelog',
      '---',
      '## Changes'
    ].join('\n')
    const parsed = parseMarkdownSnippet(withBlockTags, 'release')
    expect(parsed.tags).toEqual(['release', 'changelog'])
    expect(parsed.content).toBe('## Changes')

    const plain = '# Quick Heading\n\nBody text here.'
    const parsedPlain = parseMarkdownSnippet(plain, 'quick')
    expect(parsedPlain.hasFrontmatter).toBe(false)
    expect(parsedPlain.title).toBe('Quick Heading')
    expect(parsedPlain.content).toBe(plain)
  })
})

describe('Dynamic placeholders', () => {
  it('expands {argument}, {clipboard}, {date}, {date:FORMAT}, and {cursor} with literal $ safety', async () => {
    const fixedNow = () => new Date(2026, 11, 7, 9, 5, 42)
    const result = await expandSnippetPlaceholders(
      'Hi {argument:friend}, paste={clipboard}, day={date}, ts={date:YYYY/MM/DD HH:mm}, end [{cursor}🚀]',
      {
        argument: 'Alice $& $$',
        readClipboard: async () => '$1 $& secret-safe',
        now: fixedNow
      }
    )

    expect(result.text).toBe(
      'Hi Alice $& $$, paste=$1 $& secret-safe, day=2026-12-07, ts=2026/12/07 09:05, end [🚀]'
    )
    expect(result.usedArgument).toBe(true)
    expect(result.usedClipboard).toBe(true)
    expect(result.cursorOffset).toBe(result.text.length - 3)
    // Tail after cursor is '🚀]' which is 2 Unicode code points (3 UTF-16 code units).
    expect(result.cursorLeftSteps).toBe(2)
  })

  it('uses {argument:default} fallback when argument is omitted and fails closed if clipboard is unavailable', async () => {
    const withDefault = await expandSnippetPlaceholders('Hello {argument:World}!', {})
    expect(withDefault.text).toBe('Hello World!')

    await expect(expandSnippetPlaceholders('Clip: {clipboard}', {})).rejects.toMatchObject({
      code: 'SNIPPET_CLIPBOARD_UNAVAILABLE'
    })
  })
})

describe('MarkdownSnippetRepository', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-snippets-repo-'))
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('stores plain .md files, supports CRUD, pinning order, keyword lookup, and symlink rejection', async () => {
    const repoDir = path.join(tempDir, 'snippets')
    const repo = new MarkdownSnippetRepository(repoDir)

    // Zero disk side effect before explicit create/list
    await expect(fs.stat(repoDir)).rejects.toThrow()
    expect(await repo.list()).toEqual([])

    const first = await repo.create({
      title: 'Signature',
      keyword: ';sig',
      tags: ['mail'],
      content: 'Best regards,\nAlex'
    })
    const second = await repo.create({
      title: 'Standup Template',
      keyword: ';standup',
      tags: ['daily'],
      pinned: true,
      content: '- Yesterday:\n- Today: {cursor}'
    })

    // Plain human-readable .md files on disk
    const rawFile = await fs.readFile(path.join(repoDir, first.fileName), 'utf8')
    expect(rawFile).toContain('title: Signature')
    expect(rawFile).toContain('Best regards,')

    // Pinned snippet sorts first
    const listed = await repo.list()
    expect(listed.map((item) => item.id)).toEqual([second.id, first.id])

    // Toggle pin updates file and sort order
    const pinnedFirst = await repo.togglePin(first.id)
    expect(pinnedFirst?.pinned).toBe(true)

    // Keyword lookup
    const byKeyword = await repo.findByKeyword(';SIG')
    expect(byKeyword?.id).toBe(first.id)

    // Reject path traversal IDs
    await expect(repo.get('../escape')).rejects.toThrow('INVALID_SNIPPET_ID')

    // Ignore symlinked .md files pointing outside the repository
    const outsideFile = path.join(tempDir, 'outside.md')
    await fs.writeFile(outsideFile, '# Outside secret\nDo not read', 'utf8')
    await fs.symlink(outsideFile, path.join(repoDir, 'linked.md'))

    const listedAfterSymlink = await repo.list()
    expect(listedAfterSymlink.some((item) => item.id === 'linked')).toBe(false)
    expect(await repo.get('linked')).toBeNull()

    // Delete works
    expect(await repo.delete(first.id)).toBe(true)
    expect(await repo.get(first.id)).toBeNull()
  })
})

describe('SnippetKeywordExpansionEngine', () => {
  it('defaults to OFF and fails closed when Accessibility permission is denied', () => {
    const hookStart = vi.fn()
    const engine = new SnippetKeywordExpansionEngine({
      listSnippets: async () => [],
      isAccessibilityTrusted: () => false,
      createHook: () => ({
        start: hookStart,
        stop: vi.fn()
      })
    })

    expect(engine.getStatus()).toEqual({
      enabled: false,
      active: false,
      reason: 'disabled'
    })

    const status = engine.setEnabled(true)
    expect(status).toEqual({
      enabled: true,
      active: false,
      reason: 'accessibility-permission-denied'
    })
    expect(hookStart).not.toHaveBeenCalled()
  })

  it('expands matching keywords in volatile memory, respects {cursor}, clears on modifiers/idle, and never persists keystrokes', async () => {
    let nowMs = 10_000
    let onKey: ((event: KeystrokeInputEvent) => void) | null = null
    const stopSpy = vi.fn()
    const deliveries: KeywordExpansionDelivery[] = []

    const hook: GlobalKeyHookHandle = {
      start(listener) {
        onKey = listener
      },
      stop: stopSpy
    }

    const engine = new SnippetKeywordExpansionEngine({
      listSnippets: async () => [
        {
          id: 'sig',
          fileName: 'sig.md',
          title: 'Signature',
          keyword: ';sig',
          tags: [],
          pinned: false,
          content: 'Regards ({cursor}) - {clipboard}',
          updatedAt: 1,
          mtimeMs: 1
        }
      ],
      readClipboard: async () => 'Tuff',
      isAccessibilityTrusted: () => true,
      createHook: () => hook,
      deliverExpansion: async (delivery) => {
        deliveries.push(delivery)
      },
      now: () => nowMs
    })

    expect(engine.setEnabled(true)).toEqual({
      enabled: true,
      active: true,
      reason: 'active'
    })
    expect(onKey).toBeTypeOf('function')

    // Typing `;si` then command modifier clears buffer so `;g` does NOT match.
    await engine.handleKeyEvent({ char: ';', timestamp: nowMs })
    await engine.handleKeyEvent({ char: 's', timestamp: nowMs + 10 })
    await engine.handleKeyEvent({ char: 'i', timestamp: nowMs + 20 })
    await engine.handleKeyEvent({
      hasCommandModifier: true,
      clearsBuffer: true,
      timestamp: nowMs + 30
    })
    expect(await engine.handleKeyEvent({ char: 'g', timestamp: nowMs + 40 })).toBe(false)
    expect(deliveries).toHaveLength(0)

    // Typing `;si` then pausing > 2000ms resets volatile buffer.
    nowMs = 20_000
    await engine.handleKeyEvent({ char: ';', timestamp: nowMs })
    await engine.handleKeyEvent({ char: 's', timestamp: nowMs + 10 })
    await engine.handleKeyEvent({ char: 'i', timestamp: nowMs + 20 })
    expect(await engine.handleKeyEvent({ char: 'g', timestamp: nowMs + 3_000 })).toBe(false)
    expect(deliveries).toHaveLength(0)

    // Typing `;sig` within active window triggers expansion with exact backspace & cursorLeftSteps.
    nowMs = 30_000
    await engine.handleKeyEvent({ char: ';', timestamp: nowMs })
    await engine.handleKeyEvent({ char: 's', timestamp: nowMs + 10 })
    await engine.handleKeyEvent({ char: 'i', timestamp: nowMs + 20 })
    const matched = await engine.handleKeyEvent({ char: 'g', timestamp: nowMs + 30 })

    expect(matched).toBe(true)
    expect(deliveries).toEqual([
      {
        backspaceCount: 4,
        text: 'Regards () - Tuff',
        cursorLeftSteps: 8
      }
    ])

    engine.dispose()
    expect(stopSpy).toHaveBeenCalledTimes(1)
    expect(engine.getStatus().active).toBe(false)
  })

  it('detaches only its own listener on shared uIOhook without stopping OmniPanel listeners', () => {
    const sharedEmitter = new EventEmitter()
    const startSpy = vi.fn()
    const stopSpy = vi.fn()
    const sharedHook: UiohookLike = {
      on: (event, listener) => {
        sharedEmitter.on(event, listener)
      },
      off: (event, listener) => {
        sharedEmitter.off(event, listener)
      },
      listenerCount: (event) => sharedEmitter.listenerCount(event),
      eventNames: () => sharedEmitter.eventNames(),
      start: startSpy,
      stop: stopSpy
    }

    // Another module (e.g. OmniPanel) already holds a listener on the global uIOhook singleton.
    const omniListener = vi.fn()
    sharedHook.on('mousedown', omniListener)

    const adapter = createUiohookAdapterFromHook(sharedHook)
    adapter.start(vi.fn())
    expect(startSpy).not.toHaveBeenCalled()
    expect(sharedEmitter.listenerCount('keydown')).toBe(1)

    adapter.stop()
    expect(sharedEmitter.listenerCount('keydown')).toBe(0)
    expect(sharedEmitter.listenerCount('mousedown')).toBe(1)
    expect(stopSpy).not.toHaveBeenCalled()

    // When no other listeners exist, adapter owns start/stop cleanly.
    sharedHook.off?.('mousedown', omniListener)
    const soloAdapter = createUiohookAdapterFromHook(sharedHook)
    soloAdapter.start(vi.fn())
    expect(startSpy).toHaveBeenCalledTimes(1)
    soloAdapter.stop()
    expect(stopSpy).toHaveBeenCalledTimes(1)
  })
})

describe('SnippetsModule & SnippetsSearchProvider', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-snippets-mod-'))
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('creates a snippet from selected text, supports host-only guard, and expands via CoreBox provider', async () => {
    const clipboardWrites: string[] = []
    const mod = new SnippetsModule({
      snippetsDir: path.join(tempDir, 'snippets'),
      readClipboard: async () => 'CLIP',
      writeClipboard: (text) => clipboardWrites.push(text),
      captureSelection: async () => ({
        text: 'Selected line for {argument:Team}\nSecond line'
      }),
      registerSearchProvider: false
    })

    // Host-only transport boundary rejects plugins
    expect(() =>
      assertHostOwnedSnippets({
        plugin: { name: 'untrusted-plugin' }
      } as never)
    ).toThrow(/cannot access host snippets control plane/)

    const created = await mod.createSnippetFromSelection({ keyword: ';sel' })
    expect(created.ok).toBe(true)
    expect(created.snippet?.keyword).toBe(';sel')

    const provider = new SnippetsSearchProvider({
      searchSnippets: (query) => mod.listSnippets(query),
      expandAndCopySnippet: (id, arg) => mod.expandAndCopySnippet(id, arg),
      togglePinSnippet: (id) => mod.togglePin(id),
      createSnippetFromSelection: async () => (await mod.createSnippetFromSelection()).ok
    })

    const controller = new AbortController()
    const result = await provider.onSearch({ text: ';sel Platform', inputs: [] }, controller.signal)
    expect(result.items.length).toBeGreaterThanOrEqual(1)

    const snippetItem = result.items.find((item) => item.id.startsWith('md-snippet:'))!
    await provider.onExecute({ item: snippetItem } as never)
    expect(clipboardWrites).toEqual(['Selected line for Platform\nSecond line'])
  })
})
