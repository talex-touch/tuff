import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const electronMocks = vi.hoisted(() => ({
  writeText: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn(() => '/tmp/tuff-test')
  },
  clipboard: {
    writeText: electronMocks.writeText
  }
}))

import { launchQuicklinkUrl, validateTargetAppName } from './quicklink-launcher'
import { QuicklinksProvider } from './quicklink-provider'
import { QuicklinkStore } from './quicklink-store'
import {
  parseInlineQuicklinkArguments,
  parseQuicklinkPlaceholders,
  resolveQuicklinkTemplate,
  validateQuicklinkTemplate
} from './quicklink-template'

const tempDirs: string[] = []

function makeTempPath(filename = 'quicklinks.json'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuff-quicklinks-'))
  tempDirs.push(dir)
  return path.join(dir, filename)
}

afterEach(() => {
  vi.clearAllMocks()
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('quicklink-template', () => {
  it('substitutes {argument}, {query}, named defaults, {clipboard}, and {date} safely', () => {
    const simple = resolveQuicklinkTemplate('https://github.com/search?q={argument}', {
      argument: 'talex touch'
    })
    expect(simple.ok).toBe(true)
    expect(simple.url).toBe('https://github.com/search?q=talex%20touch')

    const withDefault = resolveQuicklinkTemplate(
      'https://github.com/{argument name="Org" default="talex-touch"}/{argument name="Repo"}',
      { namedArguments: { repo: 'tuff' } }
    )
    expect(withDefault.ok).toBe(true)
    expect(withDefault.url).toBe('https://github.com/talex-touch/tuff')

    const withDate = resolveQuicklinkTemplate('https://example.com/logs/{date}?q={query}', {
      argument: 'error',
      now: new Date('2026-12-07T00:00:00Z')
    })
    expect(withDate.ok).toBe(true)
    expect(withDate.url).toBe('https://example.com/logs/2026-12-07?q=error')

    const multiUnnamed = resolveQuicklinkTemplate('https://github.com/{argument}/{argument}', {
      argument: ['talex', 'touch']
    })
    expect(multiUnnamed.ok).toBe(true)
    expect(multiUnnamed.url).toBe('https://github.com/talex/touch')
  })

  it('reports missing required placeholders and rejects unsafe schemes', () => {
    const missing = resolveQuicklinkTemplate(
      'https://jira.example.com/browse/{argument name="Ticket"}'
    )
    expect(missing.ok).toBe(false)
    expect(missing.missingPlaceholders[0]?.name).toBe('Ticket')

    expect(validateQuicklinkTemplate('javascript:alert({argument})')).toBe(false)
    expect(validateQuicklinkTemplate('https://user:pass@example.com/{argument}')).toBe(false)

    const specs = parseQuicklinkPlaceholders(
      'https://github.com/{argument name="Org"}/{argument name="Repo"}'
    )
    expect(parseInlineQuicklinkArguments('org=talex-touch repo=tuff', specs)).toEqual({
      positional: [],
      named: { org: 'talex-touch', repo: 'tuff' }
    })
  })
})

describe('quicklink-launcher', () => {
  it('opens URLs in validated target apps via execFile with shell=false', async () => {
    const execFileFn = vi.fn(async () => {})

    const macRes = await launchQuicklinkUrl(
      'https://github.com/talex-touch/tuff',
      'Google Chrome',
      {
        platform: 'darwin',
        execFileFn
      }
    )
    expect(macRes.status).toBe('completed')
    expect(execFileFn).toHaveBeenCalledWith(
      '/usr/bin/open',
      ['-a', 'Google Chrome', '--', 'https://github.com/talex-touch/tuff'],
      expect.objectContaining({ shell: false })
    )

    const linuxRes = await launchQuicklinkUrl('https://example.com', 'firefox', {
      platform: 'linux',
      execFileFn
    })
    expect(linuxRes.status).toBe('completed')
    expect(execFileFn).toHaveBeenLastCalledWith(
      'firefox',
      ['https://example.com/'],
      expect.objectContaining({ shell: false })
    )
  })

  it('blocks shell injection, flag injection, path traversal, and unsafe URLs', async () => {
    const execFileFn = vi.fn(async () => {})

    expect(validateTargetAppName('Safari; rm -rf /', 'darwin')).toBeNull()
    expect(validateTargetAppName('-a', 'darwin')).toBeNull()
    expect(validateTargetAppName('../Evil.app', 'darwin')).toBeNull()
    expect(validateTargetAppName('Chrome$(whoami)', 'darwin')).toBeNull()

    const blockedApp = await launchQuicklinkUrl('https://example.com', 'Safari && open /', {
      platform: 'darwin',
      execFileFn
    })
    expect(blockedApp.status).toBe('blocked')
    expect(blockedApp.reason).toBe('invalid-target-app')

    const blockedUrl = await launchQuicklinkUrl('javascript:alert(1)', 'Safari', {
      platform: 'darwin',
      execFileFn
    })
    expect(blockedUrl.status).toBe('blocked')
    expect(blockedUrl.reason).toBe('invalid-quicklink-url')
    expect(execFileFn).not.toHaveBeenCalled()
  })
})

describe('QuicklinkStore & QuicklinksProvider', () => {
  it('supports CRUD, duplicate, edit, and JSON export/import roundtrip', () => {
    const filePath = makeTempPath()
    const store = new QuicklinkStore({ storagePath: filePath, platform: 'darwin' })

    const created = store.create({
      id: 'gh-repo',
      name: 'GitHub Repo',
      keyword: 'gh',
      urlTemplate: 'https://github.com/{argument name="Repo"}',
      targetApp: 'Safari',
      tags: ['dev']
    })
    expect(created.targetApp).toBe('Safari')

    const edited = store.update(created.id, { targetApp: 'Google Chrome', name: 'GitHub Open' })
    expect(edited?.name).toBe('GitHub Open')
    expect(edited?.targetApp).toBe('Google Chrome')

    const dup = store.duplicate(created.id)
    expect(dup?.name).toBe('GitHub Open (Copy)')
    expect(dup?.urlTemplate).toBe(created.urlTemplate)
    expect(dup?.targetApp).toBe('Google Chrome')

    const json = store.exportToJson()
    const secondStore = new QuicklinkStore({ platform: 'darwin' })
    const imported = secondStore.importFromJson(json)
    expect(imported.ok).toBe(true)
    expect(imported.importedCount).toBe(2)

    // Also accepts Raycast-style link/openWith fields cleanly
    const raycastImport = secondStore.importFromJson(
      JSON.stringify([
        {
          name: 'Linear Issue',
          keyword: 'lin',
          link: 'https://linear.app/issue/{argument}',
          openWith: 'Arc'
        }
      ])
    )
    expect(raycastImport.ok).toBe(true)
    expect(raycastImport.importedCount).toBe(1)
    expect(secondStore.list().some((item) => item.targetApp === 'Arc')).toBe(true)
  })

  it('resolves inline {argument} in CoreBox search and prompts/activates when missing', async () => {
    const execFileFn = vi.fn(async () => {})
    const store = new QuicklinkStore({ platform: 'darwin' })
    store.create({
      id: 'jira',
      name: 'Jira Ticket',
      keyword: 'jira',
      urlTemplate: 'https://jira.example.com/browse/{argument name="Ticket"}',
      targetApp: 'Google Chrome'
    })

    const provider = new QuicklinksProvider(store, { platform: 'darwin', execFileFn })

    // Inline argument directly substitutes and launches in targetApp
    const direct = await provider.onSearch(
      { text: 'jira TUFF-42', inputs: [] },
      new AbortController().signal
    )
    expect(direct.items).toHaveLength(1)
    expect(direct.items[0]?.render?.basic?.subtitle).toContain(
      'https://jira.example.com/browse/TUFF-42'
    )

    await provider.onExecute({ item: direct.items[0]!, searchResult: direct })
    expect(execFileFn).toHaveBeenCalledWith(
      '/usr/bin/open',
      ['-a', 'Google Chrome', '--', 'https://jira.example.com/browse/TUFF-42'],
      expect.objectContaining({ shell: false })
    )

    // Without argument, executing activates inline argument input mode
    const bare = await provider.onSearch({ text: 'jira', inputs: [] }, new AbortController().signal)
    const activation = await provider.onExecute({ item: bare.items[0]!, searchResult: bare })
    expect(activation?.meta?.quicklinkId).toBe('jira')

    const activatedSearch = await provider.onSearch(
      { text: 'TUFF-99', inputs: [] },
      new AbortController().signal
    )
    expect(activatedSearch.items[0]?.render?.basic?.subtitle).toContain('TUFF-99')

    // Duplicate & export actions
    await provider.onExecute({
      item: direct.items[0]!,
      searchResult: direct,
      actionId: 'quicklink-duplicate'
    })
    expect(store.list()).toHaveLength(2)

    await provider.onExecute({
      item: direct.items[0]!,
      searchResult: direct,
      actionId: 'quicklink-export-json'
    })
    expect(electronMocks.writeText).toHaveBeenCalledWith(
      expect.stringContaining('tuff-quicklinks-export')
    )
  })

  it('does not rewrite storage file on read-only load and rejects symlinked storage files', () => {
    const filePath = makeTempPath()
    const seedStore = new QuicklinkStore({ storagePath: filePath, platform: 'darwin' })
    seedStore.create({
      id: 'docs',
      name: 'Docs',
      keyword: 'docs',
      urlTemplate: 'https://tuff.talex.app/{argument}'
    })

    const originalContent = fs.readFileSync(filePath, 'utf8')
    const pastTime = new Date('2025-01-01T00:00:00Z')
    fs.utimesSync(filePath, pastTime, pastTime)

    const readerStore = new QuicklinkStore({ storagePath: filePath, platform: 'darwin' })
    expect(readerStore.list()).toHaveLength(1)
    expect(readerStore.getById('docs')?.name).toBe('Docs')
    expect(fs.readFileSync(filePath, 'utf8')).toBe(originalContent)
    expect(fs.lstatSync(filePath).mtimeMs).toBe(pastTime.getTime())

    const symlinkPath = path.join(path.dirname(filePath), 'quicklinks-link.json')
    fs.symlinkSync(filePath, symlinkPath)
    const symlinkStore = new QuicklinkStore({ storagePath: symlinkPath, platform: 'darwin' })
    expect(symlinkStore.list()).toEqual([])
  })
})
