import type { TargetPluginFileHandle } from './target-writer'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_MAX_IMPORT_FILE_BYTES,
  REDACTED_PLACEHOLDER
} from '@talex-touch/utils/launcher-import'
import {
  createTuffPluginTargetWriter,
  LauncherImportModule,
  LauncherImportService,
  mapImportedQuicklinkToIndexedSourceItem,
  TOUCH_BROWSER_BOOKMARKS_PLUGIN_ID,
  TOUCH_BROWSER_OPEN_PLUGIN_ID
} from './index'

async function writeTextFile(filePath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content, 'utf8')
}

async function writeBinaryFile(filePath: string, content: Uint8Array): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, content)
}

function createFakePluginRuntime(
  options: {
    failOnPlugin?: string
    missingPlugins?: string[]
  } = {}
) {
  const stores = new Map<string, Map<string, object>>([
    ['touch-snippets', new Map()],
    [TOUCH_BROWSER_OPEN_PLUGIN_ID, new Map()],
    [TOUCH_BROWSER_BOOKMARKS_PLUGIN_ID, new Map()]
  ])
  const missing = new Set(options.missingPlugins ?? [])

  const getPluginByName = (name: string): TargetPluginFileHandle | undefined => {
    if (missing.has(name)) return undefined
    const pluginFiles = stores.get(name)
    if (!pluginFiles) return undefined
    return {
      getPluginFile(fileName: string) {
        return pluginFiles.get(fileName) ?? {}
      },
      savePluginFile(fileName: string, content: object) {
        if (options.failOnPlugin === name) {
          return { success: false, error: `WRITE_FAILED:${name}` }
        }
        pluginFiles.set(fileName, structuredClone(content))
        return { success: true }
      }
    }
  }

  return {
    stores,
    runtime: { getPluginByName }
  }
}

describe('LauncherImportService (CoreApp host engine)', () => {
  let tmpRoot: string

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-launcher-import-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await fs.rm(tmpRoot, { recursive: true, force: true })
  })

  it('discovers installed launchers opt-in across macOS, Windows, and Linux path conventions', async () => {
    const macHome = path.join(tmpRoot, 'mac-home')
    const alfredPrefs = path.join(
      macHome,
      'Library',
      'Application Support',
      'Alfred',
      'Alfred.alfredpreferences'
    )
    const utoolsPlugins = path.join(macHome, 'Library', 'Application Support', 'uTools', 'plugins')
    await fs.mkdir(alfredPrefs, { recursive: true })
    await fs.mkdir(utoolsPlugins, { recursive: true })

    const service = new LauncherImportService()
    const macSources = await service.discoverSources({
      platform: 'darwin',
      homeDir: macHome,
      env: {}
    })

    expect(macSources).toHaveLength(5)
    expect(macSources.find((s) => s.sourceId === 'alfred')?.status).toBe('available')
    expect(macSources.find((s) => s.sourceId === 'utools')?.status).toBe('available')
    expect(macSources.find((s) => s.sourceId === 'hapigo')?.status).toBe('missing')

    const linuxHome = path.join(tmpRoot, 'linux-home')
    const rubickDir = path.join(linuxHome, '.config', 'rubick', 'rubick-plugins')
    await fs.mkdir(rubickDir, { recursive: true })

    const linuxSources = await service.discoverSources({
      platform: 'linux',
      homeDir: linuxHome,
      env: {}
    })
    expect(linuxSources.find((s) => s.sourceId === 'rubick')?.status).toBe('available')
    expect(linuxSources.find((s) => s.sourceId === 'alfred')?.degradedReasons).toContain(
      'platform-default-unavailable'
    )
    expect(linuxSources.find((s) => s.sourceId === 'hapigo')?.degradedReasons).toContain(
      'platform-default-unavailable'
    )

    const winHome = path.join(tmpRoot, 'win-home')
    const winAppData = path.join(winHome, 'AppData', 'Roaming')
    await fs.mkdir(path.join(winAppData, 'Raycast'), { recursive: true })

    const winSources = await service.discoverSources({
      platform: 'win32',
      homeDir: winHome,
      env: { APPDATA: winAppData }
    })
    expect(winSources.find((s) => s.sourceId === 'raycast')?.status).toBe('available')
  })

  it('previews all 5 launchers from real tempdir fixture trees with secret redaction', async () => {
    const service = new LauncherImportService()

    // 1. Alfred fixture tree
    const alfredDir = path.join(tmpRoot, 'Alfred.alfredpreferences')
    await writeTextFile(
      path.join(alfredDir, 'snippets', 'Work', 'standup.json'),
      JSON.stringify({
        alfredsnippet: {
          uid: 's1',
          name: 'Curl Template',
          keyword: '!curl',
          snippet:
            'curl -H "Authorization: Bearer super_secret_bearer_token_999" https://api.example.com/status'
        }
      })
    )
    await writeTextFile(
      path.join(alfredDir, 'snippets', 'Work', 'leaked-key.json'),
      JSON.stringify({
        alfredsnippet: {
          uid: 's2',
          name: 'AWS Key',
          keyword: '!aws',
          snippet: 'AKIAIOSFODNN7EXAMPLE'
        }
      })
    )
    await writeTextFile(
      path.join(alfredDir, 'preferences', 'features', 'websearch', 'prefs.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>customSites</key>
  <dict>
    <key>gh</key>
    <dict>
      <key>enabled</key><true/>
      <key>keyword</key><string>gh</string>
      <key>text</key><string>GitHub</string>
      <key>url</key><string>https://github.com/search?q={query}&amp;token=ghp_1234567890abcdefghij123456</string>
    </dict>
  </dict>
</dict></plist>`
    )
    await writeTextFile(
      path.join(alfredDir, 'workflows', 'wf1', 'info.plist'),
      `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>bundleid</key><string>com.tuff.test.wf</string>
  <key>name</key><string>Issue Search</string>
  <key>objects</key>
  <array>
    <dict>
      <key>type</key><string>alfred.workflow.input.scriptfilter</string>
      <key>config</key><dict><key>keyword</key><string>iss</string><key>title</key><string>Issues</string></dict>
    </dict>
  </array>
</dict></plist>`
    )

    const alfredPreview = await service.previewImport('alfred', alfredDir)
    expect(alfredPreview.status).toBe('ready')
    expect(alfredPreview.quicklinks).toHaveLength(1)
    expect(alfredPreview.quicklinks[0]!.url).toBe('https://github.com/search?q={query}')
    expect(alfredPreview.snippets).toHaveLength(1)
    expect(alfredPreview.snippets[0]!.content).toContain(`Bearer ${REDACTED_PLACEHOLDER}`)
    expect(alfredPreview.redaction.skippedSecretItemCount).toBe(1)
    expect(alfredPreview.redaction.redactedUrlParamCount).toBe(1)
    expect(alfredPreview.plugins).toHaveLength(1)
    expect(alfredPreview.plugins[0]!.compatibility).toBe('needs-adapter')
    const alfredSerialized = JSON.stringify(alfredPreview)
    expect(alfredSerialized).not.toContain('super_secret_bearer_token_999')
    expect(alfredSerialized).not.toContain('AKIAIOSFODNN7EXAMPLE')
    expect(alfredSerialized).not.toContain('ghp_1234567890')

    // 2. Raycast fixture tree (gzipped .rayconfig + script command)
    const raycastDir = path.join(tmpRoot, 'raycast-export')
    await writeBinaryFile(
      path.join(raycastDir, 'settings.rayconfig'),
      gzipSync(
        JSON.stringify({
          quicklinks: [
            {
              name: 'Docs',
              link: 'https://docs.example.com/?q={argument}&password=pw123',
              alias: 'doc'
            },
            { name: 'Dashboard', link: 'https://dash.example.com/home', alias: 'dash' }
          ],
          snippets: [{ name: 'Greeting', text: 'Hi {clipboard}', keyword: ';hi' }],
          extensions: [
            { name: 'jira', title: 'Jira', commands: [{ name: 'issues', title: 'My Issues' }] }
          ]
        })
      )
    )
    await writeTextFile(
      path.join(raycastDir, 'scripts', 'ping.sh'),
      '#!/bin/bash\n# @raycast.title Ping Host\n# @raycast.mode compact\n# @raycast.packageName Net\necho ok\n'
    )
    const raycastPreview = await service.previewImport('raycast', raycastDir)
    expect(raycastPreview.status).toBe('ready')
    expect(raycastPreview.quicklinks).toHaveLength(2)
    expect(raycastPreview.snippets).toHaveLength(1)
    expect(raycastPreview.plugins).toHaveLength(2)
    expect(JSON.stringify(raycastPreview)).not.toContain('pw123')

    // 3. uTools fixture tree
    const utoolsDir = path.join(tmpRoot, 'utools-plugins')
    await writeTextFile(
      path.join(utoolsDir, 'color-picker', 'plugin.json'),
      JSON.stringify({
        pluginName: 'Color Picker',
        description: 'Pick screen colors',
        version: '2.1.0',
        main: 'index.html',
        preload: 'preload.js',
        features: [{ code: 'color', explain: 'Color Picker', cmds: ['color', 'hex'] }]
      })
    )
    await writeTextFile(
      path.join(utoolsDir, 'color-picker', 'preload.js'),
      'window.pick = () => utools.screenColorPick()'
    )
    const utoolsPreview = await service.previewImport('utools', utoolsDir)
    expect(utoolsPreview.status).toBe('ready')
    expect(utoolsPreview.plugins).toHaveLength(1)
    expect(utoolsPreview.plugins[0]!.compatibility).toBe('needs-adapter')
    expect(utoolsPreview.plugins[0]!.detectedApis).toContain('utools.screenColorPick')

    // 4. Rubick fixture tree
    const rubickDir = path.join(tmpRoot, 'rubick-plugins')
    await writeTextFile(
      path.join(rubickDir, 'rubick-qrcode', 'package.json'),
      JSON.stringify({
        name: 'rubick-plugin-qrcode',
        pluginName: 'QR Generator',
        version: '1.0.3',
        main: 'index.html',
        features: [{ code: 'qr', explain: 'Generate QR', cmds: ['qr'] }]
      })
    )
    await writeTextFile(path.join(rubickDir, 'rubick-qrcode', 'index.html'), '<html></html>')
    const rubickPreview = await service.previewImport('rubick', rubickDir)
    expect(rubickPreview.status).toBe('ready')
    expect(rubickPreview.plugins).toHaveLength(1)
    expect(rubickPreview.plugins[0]!.compatibility).toBe('portable-direct')
    expect(rubickPreview.plugins[0]!.installHint?.ecosystem).toBe('rubick-npm')

    // 5. HapiGo fixture tree
    const hapigoDir = path.join(tmpRoot, 'hapigo-export')
    await writeTextFile(
      path.join(hapigoDir, 'export.json'),
      JSON.stringify({
        webSearches: [
          {
            name: 'Bilibili',
            keyword: 'bili',
            url: 'https://search.bilibili.com/all?keyword={query}'
          }
        ],
        quicklinks: [
          { name: 'Tuff Repo', keyword: 'tuff', url: 'https://github.com/talex-touch/tuff' }
        ],
        snippets: [{ name: 'Thanks', keyword: ';ty', content: 'Thank you!' }],
        extensions: [{ id: 'com.hapigo.ocr', name: 'HapiGo OCR', runtime: 'swift' }]
      })
    )
    const hapigoPreview = await service.previewImport('hapigo', hapigoDir)
    expect(hapigoPreview.status).toBe('ready')
    expect(hapigoPreview.quicklinks).toHaveLength(2)
    expect(hapigoPreview.snippets).toHaveLength(1)
    expect(hapigoPreview.plugins).toHaveLength(1)
    expect(hapigoPreview.plugins[0]!.compatibility).toBe('unsupported-native')
  })

  it('rejects symlink escapes outside root, >10 MiB files, and degrades honestly on encrypted stores', async () => {
    const service = new LauncherImportService()

    // Symlink escape fixture (both file symlink and directory symlink pointing outside root)
    const outsideDir = path.join(tmpRoot, 'outside-dir')
    await fs.mkdir(outsideDir, { recursive: true })
    const outsideSecret = path.join(outsideDir, 'outside-secret.json')
    await writeTextFile(
      outsideSecret,
      JSON.stringify({ snippets: [{ name: 'Outside', text: 'OUTSIDE_SECRET_LEAK_MARKER' }] })
    )
    const symlinkSourceDir = path.join(tmpRoot, 'raycast-symlink-test')
    await fs.mkdir(symlinkSourceDir, { recursive: true })
    await writeTextFile(
      path.join(symlinkSourceDir, 'legit.json'),
      JSON.stringify({ snippets: [{ name: 'Legit', text: 'Safe content inside root' }] })
    )
    await fs.symlink(outsideSecret, path.join(symlinkSourceDir, 'escape.json'))
    await fs.symlink(outsideDir, path.join(symlinkSourceDir, 'escape-dir'))

    const symlinkPreview = await service.previewImport('raycast', symlinkSourceDir)
    expect(symlinkPreview.status).toBe('degraded')
    expect(symlinkPreview.degradedReasons).toContain('symlink-escape-rejected')
    expect(symlinkPreview.snippets).toHaveLength(1)
    expect(JSON.stringify(symlinkPreview)).not.toContain('OUTSIDE_SECRET_LEAK_MARKER')

    // Exact file size boundary: n accepted, n+1 rejected
    const exactBoundaryDir = path.join(tmpRoot, 'exact-size-boundary')
    const exactPayload = JSON.stringify({ snippets: [{ name: 'Exact', text: 'Exact size ok' }] })
    const exactBytes = Buffer.byteLength(exactPayload, 'utf8')
    await writeTextFile(path.join(exactBoundaryDir, 'exact.json'), exactPayload)
    const okAtExact = await service.previewImport('raycast', exactBoundaryDir, {
      maxFileSizeBytes: exactBytes
    })
    expect(okAtExact.status).toBe('ready')
    expect(okAtExact.snippets).toHaveLength(1)

    const rejectedAtPlusOne = await service.previewImport('raycast', exactBoundaryDir, {
      maxFileSizeBytes: exactBytes - 1
    })
    expect(rejectedAtPlusOne.status).toBe('degraded')
    expect(rejectedAtPlusOne.degradedReasons).toContain('file-size-limit-exceeded')
    expect(rejectedAtPlusOne.snippets).toHaveLength(0)

    // Symlinked root itself is rejected fail-closed
    const symlinkRoot = path.join(tmpRoot, 'symlink-root')
    await fs.symlink(symlinkSourceDir, symlinkRoot)
    const rootLinkPreview = await service.previewImport('raycast', symlinkRoot)
    expect(rootLinkPreview.status).toBe('failed')
    expect(rootLinkPreview.degradedReasons).toContain('symlink-escape-rejected')
    expect(rootLinkPreview.stats.totalItems).toBe(0)

    // >10 MiB file boundary rejected (exact 10 MiB + 1 byte sparse/zero-padded buffer)
    const oversizedDir = path.join(tmpRoot, 'oversized-raycast')
    await fs.mkdir(oversizedDir, { recursive: true })
    const bigFilePath = path.join(oversizedDir, 'huge.json')
    const handle = await fs.open(bigFilePath, 'w')
    try {
      await handle.truncate(DEFAULT_MAX_IMPORT_FILE_BYTES + 1)
    } finally {
      await handle.close()
    }
    const oversizedPreview = await service.previewImport('raycast', oversizedDir)
    expect(oversizedPreview.status).toBe('degraded')
    expect(oversizedPreview.degradedReasons).toContain('file-size-limit-exceeded')
    expect(oversizedPreview.stats.totalItems).toBe(0)

    // Encrypted .rayconfig degrades honestly
    const encryptedRayFile = path.join(tmpRoot, 'locked.rayconfig')
    await writeBinaryFile(
      encryptedRayFile,
      new Uint8Array([0x00, 0x13, 0x37, 0x00, 0xfe, 0xed, 0xfa, 0xce, 0x01, 0x02, 0x03, 0x04])
    )
    const encRayPreview = await service.previewImport('raycast', encryptedRayFile)
    expect(encRayPreview.status).toBe('degraded')
    expect(encRayPreview.degradedReasons).toContain('encrypted-rayconfig')

    // Proprietary HapiGo SQLite DB degrades honestly
    const hapigoDbDir = path.join(tmpRoot, 'hapigo-db')
    const sqliteBuf = new Uint8Array(64)
    sqliteBuf.set(new TextEncoder().encode('SQLite format 3\0'))
    await writeBinaryFile(path.join(hapigoDbDir, 'hapigo.sqlite'), sqliteBuf)
    const hapigoDbPreview = await service.previewImport('hapigo', hapigoDbDir)
    expect(hapigoDbPreview.status).toBe('degraded')
    expect(hapigoDbPreview.degradedReasons).toContain('encrypted-hapigo-store')
  })

  it('applies selected items idempotently into real Tuff plugin stores and fails closed on invalid/expired previews or write errors', async () => {
    let clock = 1_700_000_000_000
    const service = new LauncherImportService({
      now: () => clock,
      previewTtlMs: 60_000
    })

    const raycastDir = path.join(tmpRoot, 'apply-fixture')
    await writeTextFile(
      path.join(raycastDir, 'export.json'),
      JSON.stringify({
        quicklinks: [
          { name: 'GitHub Search', link: 'https://github.com/search?q={argument}', alias: 'gh' },
          { name: 'Tuff Home', link: 'https://tuff.tagzxia.com/', alias: 'tuff' }
        ],
        snippets: [
          { name: 'LGTM', text: 'Looks good to me!', keyword: ';lgtm' },
          { name: 'Unselected', text: 'Do not import this one', keyword: ';skip' }
        ],
        extensions: [
          { name: 'linear', title: 'Linear', commands: [{ name: 'new', title: 'New Issue' }] }
        ]
      })
    )

    const preview = await service.previewImport('raycast', raycastDir)
    expect(preview.status).toBe('ready')
    expect(preview.quicklinks).toHaveLength(2)
    expect(preview.snippets).toHaveLength(2)
    expect(preview.plugins).toHaveLength(1)

    // Verify canonical QuicklinkIndexedSourceItem projection
    const indexedProjection = mapImportedQuicklinkToIndexedSourceItem(preview.quicklinks[1]!, clock)
    expect(indexedProjection.id).toBe(preview.quicklinks[1]!.fingerprint)
    expect(indexedProjection.url).toBe('https://tuff.tagzxia.com/')

    const { stores, runtime } = createFakePluginRuntime()
    const writer = createTuffPluginTargetWriter(runtime, { now: () => clock })

    const selectedIds = [
      preview.quicklinks[0]!.id,
      preview.quicklinks[1]!.id,
      preview.snippets[0]!.id,
      preview.plugins[0]!.id
    ]

    // First apply writes into touch-snippets, touch-browser-open, touch-browser-bookmarks
    const firstApply = await service.applyImport(preview.previewId, selectedIds, writer)
    expect(firstApply.success).toBe(true)
    expect(firstApply.applied).toEqual({
      quicklinks: 1,
      webSearches: 1,
      snippets: 1,
      pluginsRecorded: 1
    })
    expect(firstApply.skipped.unselected).toBe(1)
    expect(firstApply.skipped.duplicates).toBe(0)

    const savedSnippets = stores.get('touch-snippets')?.get('snippets.json') as {
      snippets: Array<{ id: string; title: string }>
    }
    expect(savedSnippets.snippets).toHaveLength(1)
    expect(savedSnippets.snippets[0]!.id).toBe(preview.snippets[0]!.fingerprint)

    const savedEngines = stores.get(TOUCH_BROWSER_OPEN_PLUGIN_ID)?.get('search-settings.json') as {
      engines: Array<{ id: string; keyword: string; urlTemplate: string }>
    }
    expect(savedEngines.engines).toHaveLength(1)
    expect(savedEngines.engines[0]!.urlTemplate).toBe('https://github.com/search?q={query}')

    const savedBookmarks = stores.get(TOUCH_BROWSER_BOOKMARKS_PLUGIN_ID)?.get('bookmarks.json') as {
      items: Array<{ id: string; url: string }>
    }
    expect(savedBookmarks.items).toHaveLength(1)
    expect(savedBookmarks.items[0]!.url).toBe('https://tuff.tagzxia.com/')

    // Second apply on SAME service skips 100% duplicates
    const secondApply = await service.applyImport(preview.previewId, selectedIds, writer)
    expect(secondApply.success).toBe(true)
    expect(secondApply.applied).toEqual({
      quicklinks: 0,
      webSearches: 0,
      snippets: 0,
      pluginsRecorded: 0
    })
    expect(secondApply.skipped.duplicates).toBe(4)

    // Re-importing via a FRESH service instance against the SAME persisted stores ALSO skips duplicates
    const freshService = new LauncherImportService({ now: () => clock })
    const freshPreview = await freshService.previewImport('raycast', raycastDir)
    const freshSelected = [
      freshPreview.quicklinks[0]!.id,
      freshPreview.quicklinks[1]!.id,
      freshPreview.snippets[0]!.id
    ]
    const thirdApply = await freshService.applyImport(freshPreview.previewId, freshSelected, writer)
    expect(thirdApply.success).toBe(true)
    expect(thirdApply.applied).toEqual({
      quicklinks: 0,
      webSearches: 0,
      snippets: 0,
      pluginsRecorded: 0
    })
    expect(thirdApply.skipped.duplicates).toBe(3)

    // Fail-closed checks: unknown previewId, unknown selection id, empty selection, expired preview, write error
    const missingRes = await service.applyImport('nonexistent-id', selectedIds, writer)
    expect(missingRes.success).toBe(false)
    expect(missingRes.errors[0]?.code).toBe('PREVIEW_NOT_FOUND')

    const unknownItemRes = await service.applyImport(preview.previewId, ['forged-id'], writer)
    expect(unknownItemRes.success).toBe(false)
    expect(unknownItemRes.errors[0]?.code).toBe('UNKNOWN_SELECTION_ID')

    const emptyRes = await service.applyImport(preview.previewId, [], writer)
    expect(emptyRes.success).toBe(false)
    expect(emptyRes.errors[0]?.code).toBe('NO_ITEMS_SELECTED')

    // Write error fails closed without marking fingerprints as applied, so retry succeeds
    const failingRuntime = createFakePluginRuntime({ failOnPlugin: 'touch-snippets' })
    const failingWriter = createTuffPluginTargetWriter(failingRuntime.runtime)
    const failRes = await freshService.applyImport(
      freshPreview.previewId,
      [freshPreview.snippets[1]!.id],
      failingWriter
    )
    expect(failRes.success).toBe(false)
    expect(failRes.errors[0]?.code).toBe('APPLY_WRITE_FAILED')

    const retryRes = await freshService.applyImport(
      freshPreview.previewId,
      [freshPreview.snippets[1]!.id],
      writer
    )
    expect(retryRes.success).toBe(true)
    expect(retryRes.applied.snippets).toBe(1)

    // Missing target plugin fails closed
    const missingPluginRuntime = createFakePluginRuntime({ missingPlugins: ['touch-snippets'] })
    const missingPluginWriter = createTuffPluginTargetWriter(missingPluginRuntime.runtime)
    const missingPluginService = new LauncherImportService({ now: () => clock })
    const mpPreview = await missingPluginService.previewImport('raycast', raycastDir)
    const mpRes = await missingPluginService.applyImport(
      mpPreview.previewId,
      [mpPreview.snippets[0]!.id],
      missingPluginWriter
    )
    expect(mpRes.success).toBe(false)
    expect(mpRes.errors[0]?.message).toContain('TARGET_PLUGIN_NOT_INSTALLED:touch-snippets')

    // Source files remain strictly read-only (unmodified on disk)
    const sourceRawAfter = await fs.readFile(path.join(raycastDir, 'export.json'), 'utf8')
    expect(sourceRawAfter).toContain('GitHub Search')

    // Expired preview fails closed (deterministic clock advance, zero sleep)
    clock += 60_001
    const expiredRes = await service.applyImport(preview.previewId, selectedIds, writer)
    expect(expiredRes.success).toBe(false)
    expect(expiredRes.errors[0]?.code).toBe('PREVIEW_EXPIRED')
  })

  it('performs zero filesystem scanning during LauncherImportModule.onInit and clears previews onDestroy', async () => {
    const lstatSpy = vi.spyOn(fs, 'lstat')
    const readdirSpy = vi.spyOn(fs, 'readdir')

    const mod = new LauncherImportModule()
    mod.onInit({} as never)

    expect(lstatSpy).not.toHaveBeenCalled()
    expect(readdirSpy).not.toHaveBeenCalled()

    const exportFile = path.join(tmpRoot, 'hapi.json')
    await writeTextFile(
      exportFile,
      JSON.stringify({ snippets: [{ name: 'Hi', content: 'Hello world' }] })
    )
    await mod.previewImport('hapigo', exportFile)
    expect(mod.getService().getCachedPreviewCount()).toBe(1)

    mod.onDestroy({} as never)
    expect(mod.getService().getCachedPreviewCount()).toBe(0)
  })

  it('registers host-only typed LauncherImportEvents handlers, rejects plugin callers, and disposes cleanly', async () => {
    const { LauncherImportEvents } =
      await import('@talex-touch/utils/transport/sdk/domains/launcher-import')
    const { runtime } = createFakePluginRuntime()
    const handlers = new Map<string, (payload: unknown, ctx: unknown) => Promise<unknown>>()
    const fakeTransport = {
      on: (
        event: { toEventName: () => string },
        handler: (p: unknown, c: unknown) => Promise<unknown>
      ) => {
        handlers.set(event.toEventName(), handler)
        return () => {
          handlers.delete(event.toEventName())
        }
      }
    }

    const mod = new LauncherImportModule({
      hostEnv: { platform: 'linux', homeDir: path.join(tmpRoot, 'empty-home'), env: {} },
      transport: fakeTransport as never,
      resolveTargetWriter: () => createTuffPluginTargetWriter(runtime),
      pickSourcePath: async () => ({ canceled: false, path: path.join(tmpRoot, 'picked') })
    })

    mod.onInit({} as never)
    expect(handlers.size).toBe(4)

    const discover = handlers.get(LauncherImportEvents.discoverSources.toEventName())!
    const preview = handlers.get(LauncherImportEvents.previewImport.toEventName())!
    const apply = handlers.get(LauncherImportEvents.applyImport.toEventName())!
    const pick = handlers.get(LauncherImportEvents.pickSourcePath.toEventName())!

    // Plugin callers MUST be rejected on every host-only event.
    const pluginCtx = { plugin: { name: 'untrusted-plugin' } }
    await expect(discover(undefined, pluginCtx)).rejects.toThrow(/untrusted-plugin/)
    await expect(preview({ sourceId: 'alfred' }, pluginCtx)).rejects.toThrow(/untrusted-plugin/)
    await expect(apply({ previewId: 'x', selectedIds: [] }, pluginCtx)).rejects.toThrow(
      /untrusted-plugin/
    )
    await expect(pick({}, pluginCtx)).rejects.toThrow(/untrusted-plugin/)

    // Host caller succeeds across discover -> pick -> preview -> apply.
    const hostCtx = {}
    const sources = (await discover(undefined, hostCtx)) as Array<{ sourceId: string }>
    expect(sources.map((s) => s.sourceId)).toEqual([
      'alfred',
      'raycast',
      'utools',
      'rubick',
      'hapigo'
    ])
    expect(await pick({ sourceId: 'raycast' }, hostCtx)).toEqual({
      canceled: false,
      path: path.join(tmpRoot, 'picked')
    })

    const raycastFile = path.join(tmpRoot, 'raycast-export.json')
    await writeTextFile(
      raycastFile,
      JSON.stringify({
        quicklinks: [{ name: 'Tuff Docs', link: 'https://tuff.tagzxia.com/docs' }]
      })
    )
    const report = (await preview({ sourceId: 'raycast', customPath: raycastFile }, hostCtx)) as {
      previewId: string
      quicklinks: Array<{ id: string }>
    }
    expect(report.quicklinks).toHaveLength(1)

    const applied = (await apply(
      { previewId: report.previewId, selectedIds: [report.quicklinks[0]!.id] },
      hostCtx
    )) as { success: boolean; applied: { quicklinks: number } }
    expect(applied.success).toBe(true)
    expect(applied.applied.quicklinks).toBe(1)

    mod.onDestroy({} as never)
    expect(handlers.size).toBe(0)
  })

  it('guards async fallback transport registration when destroyed before dynamic import resolves', async () => {
    let registeredCount = 0
    const fakeTransport = {
      on: () => {
        registeredCount += 1
        return () => {
          registeredCount -= 1
        }
      }
    }
    const mod = new LauncherImportModule({
      hostEnv: { platform: 'linux', homeDir: path.join(tmpRoot, 'race-home'), env: {} }
    })

    // Trigger the async runtime-accessor fallback branch (ctx has `app`, no direct `transport`),
    // then tear down immediately before the promise settles.
    mod.onInit({ app: { channel: { transport: fakeTransport } } } as never)
    mod.onDestroy({} as never)
    await Promise.resolve()
    await new Promise((resolve) => setImmediate(resolve))
    expect(registeredCount).toBe(0)
  })
})
