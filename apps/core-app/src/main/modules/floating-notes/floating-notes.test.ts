import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MarkdownNotesRepository } from './repository'
import { FloatingNotesQuitGuard } from './quit-guard'
import { FloatingNotesSearchProvider } from './provider'
import {
  FloatingNotesModule,
  assertHostOwnedFloatingNotes,
  installFloatingNotesNavigationGuards
} from './index'

vi.mock('electron', () => ({
  app: {
    getPath: () => os.tmpdir(),
    getAppPath: () => process.cwd(),
    isPackaged: false,
    quit: vi.fn()
  },
  BrowserWindow: vi.fn(),
  dialog: {
    showMessageBox: vi.fn(async () => ({ response: 0 }))
  },
  ipcMain: {
    on: vi.fn(),
    handle: vi.fn(),
    removeListener: vi.fn(),
    removeHandler: vi.fn()
  },
  MessageChannelMain: vi.fn()
}))

vi.mock('../../core/touch-window', () => ({
  TouchWindow: vi.fn()
}))

vi.mock('../box-tool/search-engine/search-core', () => ({
  default: {
    registerProvider: vi.fn(),
    unregisterProvider: vi.fn()
  }
}))

describe('MarkdownNotesRepository', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-floating-notes-'))
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('stores plain .md files lazily, enforces mtime conflict guard, and rejects path escapes/symlinks', async () => {
    const notesDir = path.join(tempDir, 'notes')
    const repo = new MarkdownNotesRepository(notesDir)

    // Lazy: does not create directory before explicit write
    await expect(fs.stat(notesDir)).rejects.toThrow()
    expect(await repo.list()).toEqual([])

    const created = await repo.create({
      title: 'Weekly Scratchpad',
      content: '# Weekly Scratchpad\n\nInitial thoughts.'
    })
    expect(created.fileName).toBe('weekly-scratchpad.md')

    // Normal save with matching expectedMtimeMs succeeds
    const saved = await repo.save({
      id: created.id,
      content: '# Weekly Scratchpad\n\nUpdated thoughts.',
      expectedMtimeMs: created.mtimeMs
    })
    expect(saved.ok).toBe(true)
    if (!saved.ok) throw new Error('expected save ok')

    // Simulate external edit bumping mtime on disk
    const filePath = path.join(notesDir, created.fileName)
    await fs.writeFile(filePath, '# Weekly Scratchpad\n\nExternal editor change!', 'utf8')
    const bumpedTime = new Date(saved.note.mtimeMs + 10_000)
    await fs.utimes(filePath, bumpedTime, bumpedTime)

    // Stale expectedMtimeMs triggers mtime conflict guard and preserves external disk copy
    const conflict = await repo.save({
      id: created.id,
      content: '# Weekly Scratchpad\n\nStale local edit',
      expectedMtimeMs: saved.note.mtimeMs
    })
    expect(conflict.ok).toBe(false)
    if (conflict.ok || !conflict.conflict) throw new Error('expected conflict')
    expect(conflict.conflict).toBe(true)
    expect(conflict.diskContent).toContain('External editor change!')

    const onDisk = await fs.readFile(filePath, 'utf8')
    expect(onDisk).toContain('External editor change!')

    // Explicit force save overwrites when user chooses overwrite
    const forced = await repo.save({
      id: created.id,
      content: '# Weekly Scratchpad\n\nIntentional overwrite',
      expectedMtimeMs: saved.note.mtimeMs,
      force: true
    })
    expect(forced.ok).toBe(true)

    // Search finds matching notes
    const searchHits = await repo.search('Intentional')
    expect(searchHits).toHaveLength(1)
    expect(searchHits[0]?.note.id).toBe(created.id)
    expect(searchHits[0]?.snippet).toContain('Intentional overwrite')

    // Reject path traversal & symlinks
    await expect(repo.read('../secret')).rejects.toThrow('INVALID_NOTE_ID')
    const outside = path.join(tempDir, 'outside.md')
    await fs.writeFile(outside, '# Outside', 'utf8')
    await fs.symlink(outside, path.join(notesDir, 'escape.md'))
    expect(await repo.read('escape')).toBeNull()
    expect((await repo.list()).some((item) => item.id === 'escape')).toBe(false)
  })

  it('bounds disk reads in listRecentSummaries, caches unchanged files, and rejects symlink escapes', async () => {
    const notesDir = path.join(tempDir, 'bounded-notes')
    await fs.mkdir(notesDir, { recursive: true })
    const baseMs = Date.UTC(2026, 11, 19, 10, 0, 0)

    // Create 20 notes with distinct mtimes so top-4 is deterministic
    for (let i = 1; i <= 20; i += 1) {
      const id = `note-${String(i).padStart(2, '0')}`
      const filePath = path.join(notesDir, `${id}.md`)
      await fs.writeFile(filePath, `# Note ${i}\n\nSummary body for note ${i}.\n`, 'utf8')
      const ts = new Date(baseMs + i * 5_000)
      await fs.utimes(filePath, ts, ts)
    }

    // Add a symlink escape with an even newer mtime -> MUST be ignored
    const outside = path.join(tempDir, 'outside-newer.md')
    await fs.writeFile(outside, '# Escaped Secret\n', 'utf8')
    const escapeLink = path.join(notesDir, 'escape-newer.md')
    await fs.symlink(outside, escapeLink)

    const repo = new MarkdownNotesRepository(notesDir)
    const openSpy = vi.spyOn(fs, 'open')

    try {
      // First bounded read opens ONLY the top 4 candidates (never all 20 files)
      const first = await repo.listRecentSummaries(4)
      expect(first.map((item) => item.id)).toEqual(['note-20', 'note-19', 'note-18', 'note-17'])
      expect(first.some((item) => item.id === 'escape-newer')).toBe(false)
      expect(openSpy).toHaveBeenCalledTimes(4)

      // Repeated poll with unchanged files does 0 disk file opens
      openSpy.mockClear()
      const second = await repo.listRecentSummaries(4)
      expect(second.map((item) => item.id)).toEqual(['note-20', 'note-19', 'note-18', 'note-17'])
      expect(openSpy).toHaveBeenCalledTimes(0)

      // Modifying 1 note re-reads ONLY that single modified file
      const modifiedPath = path.join(notesDir, 'note-19.md')
      await fs.writeFile(modifiedPath, '# Updated Note 19\n\nFresh excerpt.', 'utf8')
      const newerTs = new Date(baseMs + 99 * 5_000)
      await fs.utimes(modifiedPath, newerTs, newerTs)

      openSpy.mockClear()
      const third = await repo.listRecentSummaries(4)
      expect(third.map((item) => item.id)).toEqual(['note-19', 'note-20', 'note-18', 'note-17'])
      expect(third[0]?.title).toBe('Updated Note 19')
      expect(third[0]?.excerpt).toBe('Fresh excerpt.')
      expect(openSpy).toHaveBeenCalledTimes(1)
    } finally {
      openSpy.mockRestore()
    }
  })
})

describe('FloatingNotesQuitGuard', () => {
  it('allows Cmd+Q when clean, and intercepts accidental Cmd+Q while editing unsaved drafts', async () => {
    const proceedQuit = vi.fn()
    const proceedClose = vi.fn()
    const promptRenderer = vi.fn()
    let decision: 'stay' | 'discard' | 'save-and-proceed' = 'stay'

    const guard = new FloatingNotesQuitGuard({
      platform: 'darwin',
      confirmUnsavedQuit: async () => decision,
      onProceedQuit: proceedQuit,
      onProceedClose: proceedClose,
      onPromptRenderer: promptRenderer
    })

    // Clean state: Cmd+Q passes through untouched
    const cleanPrevent = vi.fn()
    expect(
      guard.handleBeforeInputEvent({ type: 'keyDown', key: 'q', meta: true }, cleanPrevent)
    ).toBe(false)
    expect(cleanPrevent).not.toHaveBeenCalled()

    // Dirty draft: Cmd+Q is intercepted and stay cancels quit
    guard.setDraftState(true, 'draft-1')
    const dirtyPrevent = vi.fn()
    expect(
      guard.handleBeforeInputEvent({ type: 'keyDown', key: 'q', meta: true }, dirtyPrevent)
    ).toBe(true)
    expect(dirtyPrevent).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    expect(promptRenderer).toHaveBeenCalledWith('cmd-q', 'draft-1')
    expect(proceedQuit).not.toHaveBeenCalled()
    expect(guard.hasUnsavedDraft()).toBe(true)

    // Choosing discard allows quit to proceed and clears dirty state
    decision = 'discard'
    await guard.promptAndResolve('cmd-q')
    expect(proceedQuit).toHaveBeenCalledTimes(1)
    expect(guard.hasUnsavedDraft()).toBe(false)
  })
})

describe('FloatingNotesSearchProvider & FloatingNotesModule', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-notes-provider-'))
  })

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('surfaces Show Notes, Create Note, and Search Notes commands in CoreBox and enforces host-only guard', async () => {
    expect(() =>
      assertHostOwnedFloatingNotes({
        plugin: { name: 'third-party-plugin' }
      } as never)
    ).toThrow(/cannot access floating notes control plane/)

    const mod = new FloatingNotesModule({
      notesDir: path.join(tempDir, 'notes'),
      registerSearchProvider: false
    })
    const note = await mod.createNote({
      title: 'Roadmap Ideas',
      content: '# Roadmap Ideas\nShip fast.'
    })

    const opened: Array<{ noteId?: string; createTitle?: string; searchQuery?: string }> = []
    const provider = new FloatingNotesSearchProvider({
      showNotes: async (options) => {
        opened.push(options ?? {})
      },
      searchNotes: (query) => mod.searchNotes(query)
    })

    const controller = new AbortController()
    const showRes = await provider.onSearch({ text: 'Show Notes', inputs: [] }, controller.signal)
    expect(showRes.items.some((item) => item.id === 'floating-notes:show')).toBe(true)

    const createRes = await provider.onSearch(
      { text: 'Create Note Sprint Plan', inputs: [] },
      controller.signal
    )
    const createItem = createRes.items.find((item) => item.id === 'floating-notes:create')!
    expect(createItem).toBeTruthy()
    await provider.onExecute({ item: createItem } as never)
    expect(opened.at(-1)).toEqual({ createTitle: 'Sprint Plan' })

    const searchRes = await provider.onSearch(
      { text: 'Search Notes Roadmap', inputs: [] },
      controller.signal
    )
    const noteItem = searchRes.items.find((item) => item.id === `floating-notes:note:${note.id}`)!
    expect(noteItem).toBeTruthy()
    await provider.onExecute({ item: noteItem } as never)
    expect(opened.at(-1)).toEqual({ noteId: note.id })
  })

  it('installs setWindowOpenHandler and will-navigate guards routing only safe external URLs to OS browser', async () => {
    const openedExternal: string[] = []
    let windowOpenHandler: ((details: { url: string }) => { action: 'deny' }) | null = null
    let willNavigateHandler: ((event: { preventDefault: () => void }, url: string) => void) | null =
      null

    installFloatingNotesNavigationGuards(
      {
        setWindowOpenHandler(handler) {
          windowOpenHandler = handler
        },
        on(_event, listener) {
          willNavigateHandler = listener
        }
      },
      async (url) => {
        openedExternal.push(url)
      }
    )

    expect(windowOpenHandler).toBeTypeOf('function')
    expect(willNavigateHandler).toBeTypeOf('function')

    expect(windowOpenHandler!({ url: 'https://tuff.tagzxia.com/docs' })).toEqual({ action: 'deny' })
    expect(windowOpenHandler!({ url: 'javascript:alert(1)' })).toEqual({ action: 'deny' })
    expect(windowOpenHandler!({ url: 'https://user:pass@example.com/secret' })).toEqual({
      action: 'deny'
    })

    const preventDefault = vi.fn()
    willNavigateHandler!({ preventDefault }, 'https://example.com/page')
    expect(preventDefault).toHaveBeenCalledTimes(1)

    await Promise.resolve()
    expect(openedExternal).toEqual(['https://tuff.tagzxia.com/docs', 'https://example.com/page'])
  })
})
