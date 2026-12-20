import type { TuffItem, TuffQuery } from '@talex-touch/utils/core-box'
import type { AppPriorCatalogPackV1 } from '@talex-touch/utils/search'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createBuiltinAppPriorCatalogPack,
  replaceActiveAppPriorCatalogRegistry,
  resetActiveAppPriorCatalogRegistry
} from '@talex-touch/utils/search'
import { tuffSorter } from '../../search-engine/sort/tuff-sorter'
import {
  clearAppIconExistenceCache,
  clearAppSearchDerivedCache,
  mapAppsToRecommendationItems,
  processSearchResults,
  warmAppIconExistenceCache
} from './search-processing-service'
import {
  APP_PRIOR_RANKING_ENV_KEY,
  getAppPriorContextService,
  resetAppPriorContextServiceForTesting
} from './services/app-prior-context-service'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => {
      if (name === 'cache') return path.join(os.tmpdir(), 'app-search-cache-root')
      if (name === 'userData') return path.join(os.tmpdir(), 'app-search-user-data')
      return os.tmpdir()
    })
  }
}))

type AppSearchTestRow = Parameters<typeof mapAppsToRecommendationItems>[0][number]

function getBasicIcon(item: TuffItem): unknown {
  return item.render.basic?.icon
}

function getAppMeta(item: TuffItem):
  | {
      launchKind?: string
      launchTarget?: string
      bundleId?: string
      bundle_id?: string
    }
  | undefined {
  return item.meta?.app as
    | {
        launchKind?: string
        launchTarget?: string
        bundleId?: string
        bundle_id?: string
      }
    | undefined
}

function createAppSearchRow(
  overrides: Partial<AppSearchTestRow> & Pick<AppSearchTestRow, 'name' | 'path' | 'extensions'>
): AppSearchTestRow {
  const { name, path: filePath, extensions, ...rest } = overrides
  return {
    id: 1,
    name,
    path: filePath,
    displayName: rest.displayName ?? name,
    extension: null,
    size: null,
    mtime: new Date(0),
    ctime: new Date(0),
    lastIndexedAt: new Date(0),
    isDir: false,
    type: 'app',
    content: null,
    embeddingStatus: 'none',
    ...rest,
    extensions
  }
}

describe('search-processing-service', () => {
  beforeEach(() => {
    clearAppIconExistenceCache()
    clearAppSearchDerivedCache()
    delete process.env[APP_PRIOR_RANKING_ENV_KEY]
    resetActiveAppPriorCatalogRegistry()
    resetAppPriorContextServiceForTesting()
    fs.rmSync(path.join(os.tmpdir(), 'app-search-cache-root'), { recursive: true, force: true })
  })

  afterEach(() => {
    delete process.env[APP_PRIOR_RANKING_ENV_KEY]
    resetActiveAppPriorCatalogRegistry()
    resetAppPriorContextServiceForTesting()
  })

  it('falls back to clean app name when displayName contains replacement chars', async () => {
    const items = await processSearchResults(
      [
        createAppSearchRow({
          name: '\u5FAE\u4FE1',
          displayName: '\u03A2\uFFFD\uFFFD',
          path: 'D:\\ChatApp\\ChatApp.exe',
          extensions: {
            appIdentity: 'path:d:\\chatapp\\chatapp.exe',
            launchKind: 'path',
            launchTarget: 'D:\\ChatApp\\ChatApp.exe'
          }
        })
      ],
      { text: '\u5FAE', inputs: [] } satisfies TuffQuery,
      false,
      () => []
    )

    expect(items).toHaveLength(1)
    expect(items[0]?.render).toMatchObject({
      basic: {
        title: '\u5FAE\u4FE1'
      }
    })
  })

  it('prefers displayPath as subtitle for Windows Store apps', () => {
    const [item] = mapAppsToRecommendationItems(
      [
        {
          name: 'Calculator',
          displayName: 'Calculator',
          path: 'shell:AppsFolder\\Microsoft.WindowsCalculator_8wekyb3d8bbwe!App',
          extensions: {
            appIdentity: 'uwp:microsoft.windowscalculator_8wekyb3d8bbwe!app',
            displayPath: 'Windows Store',
            description: 'Fast calculations',
            icon: 'data:image/png;base64,AA==',
            launchKind: 'uwp',
            launchTarget: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App'
          }
        }
      ].map((row) => createAppSearchRow(row))
    )

    expect(item.render.basic?.subtitle).toBe('Windows Store')
    expect(item.render.basic?.description).toBe('Fast calculations')
    expect(item.render.basic?.icon).toMatchObject({
      type: 'url',
      value: 'data:image/png;base64,AA==',
      colorful: true
    })
    expect(getAppMeta(item)?.launchKind).toBe('uwp')
    expect(getAppMeta(item)?.launchTarget).toBe('Microsoft.WindowsCalculator_8wekyb3d8bbwe!App')
    expect(getAppMeta(item)?.bundleId).toBe('')
    expect(getAppMeta(item)?.bundle_id).toBeUndefined()
  })

  it('normalizes existing local app icon paths to tfile URLs', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-search-icon-'))
    const iconPath = path.join(tempDir, 'AppIcon.png')
    fs.writeFileSync(iconPath, 'png')
    const [item] = mapAppsToRecommendationItems([
      createAppSearchRow({
        name: 'Preview',
        displayName: 'Preview',
        path: '/Applications/Preview.app',
        extensions: {
          appIdentity: '/Applications/Preview.app',
          icon: iconPath,
          launchKind: 'path',
          launchTarget: '/Applications/Preview.app'
        }
      })
    ])

    try {
      expect(getBasicIcon(item)).toMatchObject({
        type: 'url',
        value: `tfile://${iconPath}`,
        colorful: true
      })
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('normalizes file URL app icons to tfile URLs', () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-search-file-url-icon-'))
    const iconPath = path.join(tempDir, 'AppIcon.png')
    fs.writeFileSync(iconPath, 'png')
    const [item] = mapAppsToRecommendationItems([
      createAppSearchRow({
        name: 'Files',
        displayName: 'Files',
        path: '/Applications/Files.app',
        extensions: {
          appIdentity: '/Applications/Files.app',
          icon: pathToFileURL(iconPath).toString(),
          launchKind: 'path',
          launchTarget: '/Applications/Files.app'
        }
      })
    ])

    try {
      expect(getBasicIcon(item)).toMatchObject({
        type: 'url',
        value: `tfile://${iconPath}`,
        colorful: true
      })
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('preserves already-normalized tfile app icon URLs', () => {
    const iconUrl = 'tfile:///tmp/talex-touch-existing-icon.png'
    const [item] = mapAppsToRecommendationItems([
      createAppSearchRow({
        name: 'Existing',
        displayName: 'Existing',
        path: '/Applications/Existing.app',
        extensions: {
          appIdentity: '/Applications/Existing.app',
          icon: iconUrl,
          launchKind: 'path',
          launchTarget: '/Applications/Existing.app'
        }
      })
    ])

    expect(getBasicIcon(item)).toMatchObject({
      type: 'url',
      value: iconUrl,
      colorful: true
    })
  })

  it('falls back when local app icon path is missing', () => {
    const [item] = mapAppsToRecommendationItems([
      createAppSearchRow({
        name: 'Preview',
        displayName: 'Preview',
        path: '/Applications/Preview.app',
        extensions: {
          appIdentity: '/Applications/Preview.app',
          icon: '/tmp/talex-touch-missing-app-icon.png',
          launchKind: 'path',
          launchTarget: '/Applications/Preview.app'
        }
      })
    ])

    expect(getBasicIcon(item)).toMatchObject({
      type: 'class',
      value: 'i-ri-apps-line'
    })
  })

  it('resolves migrated app icon cache files by platform and hashed filename', () => {
    const cacheIconDir = path.join(os.tmpdir(), 'app-search-cache-root', 'app-icons', 'darwin')
    const migratedIconPath = path.join(cacheIconDir, 'f099cfa4d388cc82bf60d6f90139a291.png')
    fs.mkdirSync(cacheIconDir, { recursive: true })
    fs.writeFileSync(migratedIconPath, 'png')

    const [item] = mapAppsToRecommendationItems([
      createAppSearchRow({
        name: 'QQ',
        displayName: 'QQ',
        path: '/Applications/QQ.app',
        extensions: {
          appIdentity: '/Applications/QQ.app',
          icon: '/Users/example/Library/Application Support/@talex-touch/tuff-dev/cache/app-icons/darwin/f099cfa4d388cc82bf60d6f90139a291.png',
          launchKind: 'path',
          launchTarget: '/Applications/QQ.app'
        }
      })
    ])

    expect(getBasicIcon(item)).toMatchObject({
      type: 'url',
      value: `tfile://${migratedIconPath}`,
      colorful: true
    })
  })

  it('uses the app fallback for empty app icons', () => {
    const [item] = mapAppsToRecommendationItems(
      [
        {
          name: 'No Icon',
          displayName: 'No Icon',
          path: '/Applications/No Icon.app',
          extensions: {
            appIdentity: '/Applications/No Icon.app',
            launchKind: 'path',
            launchTarget: '/Applications/No Icon.app'
          }
        }
      ].map((row) => createAppSearchRow(row))
    )

    expect(item.render.basic?.icon).toMatchObject({
      type: 'class',
      value: 'i-ri-apps-line'
    })
  })

  it('skips disabled app entries in recommendation mapping', () => {
    const rows: Array<
      Partial<AppSearchTestRow> & Pick<AppSearchTestRow, 'name' | 'path' | 'extensions'>
    > = [
      {
        name: 'Managed Script',
        displayName: 'Managed Script',
        path: '/Users/demo/bin/script.sh',
        extensions: {
          entrySource: 'manual',
          entryEnabled: '0',
          launchKind: 'shortcut',
          launchTarget: '/Users/demo/bin/script.sh'
        }
      },
      {
        name: 'Disabled Scanned',
        displayName: 'Disabled Scanned',
        path: '/Applications/Disabled.app',
        extensions: {
          entryEnabled: 'false',
          appIdentity: '/Applications/Disabled.app',
          launchKind: 'path',
          launchTarget: '/Applications/Disabled.app'
        }
      }
    ]
    const items = mapAppsToRecommendationItems(rows.map((row) => createAppSearchRow(row)))

    expect(items).toEqual([])
  })

  it('matches localized alternate names stored in app extensions', async () => {
    const rows = [
      {
        name: 'NeteaseMusic 2',
        displayName: 'NeteaseMusic 2',
        path: '/Applications/NeteaseMusic 2.app',
        extensions: {
          alternateNames: JSON.stringify(['网易云音乐']),
          appIdentity: '/Applications/NeteaseMusic 2.app',
          bundleId: 'com.netease.163music',
          launchKind: 'path',
          launchTarget: '/Applications/NeteaseMusic 2.app'
        }
      }
    ] as unknown as Parameters<typeof processSearchResults>[0]
    const alternateQuery = { text: '网易云音', inputs: [] } as Parameters<
      typeof processSearchResults
    >[1]
    const items = await processSearchResults(rows, alternateQuery, false, () => [])
    const render = items[0]?.render as { basic?: { title?: string } } | undefined
    const meta = items[0]?.meta as { extension?: { source?: string } } | undefined

    expect(items).toHaveLength(1)
    expect(render?.basic?.title).toBe('NeteaseMusic 2')
    expect(meta?.extension?.source).toBe('alternate-name')

    // Colloquial short alias from catalog-core ("网易云") also resolves NetEase Cloud Music.
    const aliasItems = await processSearchResults(
      rows,
      { text: '网易云', inputs: [] } as Parameters<typeof processSearchResults>[1],
      false,
      () => []
    )
    expect(aliasItems).toHaveLength(1)
    expect(aliasItems[0]?.render.basic?.title).toBe('NeteaseMusic 2')
    expect(aliasItems[0]?.meta?.extension?.source).toBe('alias')
  })

  it('matches localized app titles through English app tokens', async () => {
    const rows = [
      createAppSearchRow({
        name: 'wechatwebdevtools',
        displayName: '微信开发者工具',
        path: '/Applications/wechatwebdevtools.app',
        extensions: {
          appIdentity: '/Applications/wechatwebdevtools.app',
          bundleId: 'com.tencent.wechatwebdevtools',
          launchKind: 'path',
          launchTarget: '/Applications/wechatwebdevtools.app'
        }
      })
    ] as unknown as Parameters<typeof processSearchResults>[0]
    const query = { text: 'wechatw', inputs: [] } as Parameters<typeof processSearchResults>[1]

    const items = await processSearchResults(rows, query, false, () => [])
    const meta = items[0]?.meta as
      | {
          extension?: {
            source?: string
            matchResult?: Array<{ start: number; end: number }>
            matchAlias?: { text?: string; matchResult?: Array<{ start: number; end: number }> }
            searchTokens?: Array<{ value?: string; source?: string }>
          }
        }
      | undefined

    expect(items).toHaveLength(1)
    expect(items[0]?.render.basic?.title).toBe('微信开发者工具')
    expect(meta?.extension?.source).toBe('name')
    expect(meta?.extension?.matchResult).toEqual([])
    expect(meta?.extension?.matchAlias).toEqual({
      text: 'Wechatwebdevtools',
      matchResult: [{ start: 0, end: 'wechatw'.length }]
    })
    expect(meta?.extension?.searchTokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: 'wechatwebdevtools', source: 'name' })
      ])
    )
  })

  it('maps camel-case app title initials to title highlights without alias noise', async () => {
    const rows = [
      createAppSearchRow({
        name: 'MacCleaner Pro',
        displayName: 'MacCleaner Pro',
        path: '/Applications/MacCleaner Pro.app',
        extensions: {
          appIdentity: '/Applications/MacCleaner Pro.app',
          launchKind: 'path',
          launchTarget: '/Applications/MacCleaner Pro.app'
        }
      })
    ] as unknown as Parameters<typeof processSearchResults>[0]
    const query = { text: 'cp', inputs: [] } as Parameters<typeof processSearchResults>[1]

    const items = await processSearchResults(rows, query, false, () => [])
    const meta = items[0]?.meta as
      | {
          extension?: {
            source?: string
            matchResult?: Array<{ start: number; end: number }>
            matchAlias?: { text?: string; matchResult?: Array<{ start: number; end: number }> }
          }
        }
      | undefined

    expect(items).toHaveLength(1)
    expect(items[0]?.render.basic?.title).toBe('MacCleaner Pro')
    expect(meta?.extension?.source).toBe('initials')
    expect(meta?.extension?.matchResult).toEqual([
      { start: 3, end: 4 },
      { start: 11, end: 12 }
    ])
    expect(meta?.extension?.matchAlias).toBeUndefined()
  })

  it('matches Photoshop from short and category semantic aliases', async () => {
    const rows = [
      createAppSearchRow({
        name: 'Adobe Photoshop 2026',
        displayName: 'Adobe Photoshop 2026',
        path: '/Applications/Adobe Photoshop 2026/Adobe Photoshop 2026.app',
        extensions: {
          appIdentity: '/Applications/Adobe Photoshop 2026/Adobe Photoshop 2026.app',
          bundleId: 'com.adobe.Photoshop',
          launchKind: 'path',
          launchTarget: '/Applications/Adobe Photoshop 2026/Adobe Photoshop 2026.app'
        }
      })
    ] as unknown as Parameters<typeof processSearchResults>[0]

    const psItems = await processSearchResults(
      rows,
      { text: 'ps', inputs: [] } as Parameters<typeof processSearchResults>[1],
      false,
      () => []
    )
    const designItems = await processSearchResults(
      rows,
      { text: 'design', inputs: [] } as Parameters<typeof processSearchResults>[1],
      false,
      () => []
    )

    expect(psItems).toHaveLength(1)
    expect(psItems[0]?.meta?.extension).toMatchObject({
      source: 'alias',
      toolSources: ['design'],
      matchAlias: {
        text: 'Ps',
        matchResult: [{ start: 0, end: 2 }]
      }
    })
    expect(designItems).toHaveLength(1)
    expect(designItems[0]?.meta?.extension).toMatchObject({
      source: 'alias',
      toolSources: ['design'],
      matchAlias: {
        text: 'Design',
        matchResult: [{ start: 0, end: 6 }]
      }
    })
  })

  it('matches IM apps from English and Chinese category semantic aliases', async () => {
    const rows = [
      createAppSearchRow({
        name: 'Feishu',
        displayName: '飞书',
        path: '/Applications/Feishu.app',
        extensions: {
          appIdentity: '/Applications/Feishu.app',
          bundleId: 'com.bytedance.feishu',
          launchKind: 'path',
          launchTarget: '/Applications/Feishu.app'
        }
      }),
      createAppSearchRow({
        id: 2,
        name: 'Telegram',
        displayName: 'Telegram',
        path: '/Applications/Telegram.app',
        extensions: {
          appIdentity: '/Applications/Telegram.app',
          bundleId: 'org.telegram.desktop',
          launchKind: 'path',
          launchTarget: '/Applications/Telegram.app'
        }
      })
    ] as unknown as Parameters<typeof processSearchResults>[0]

    const imItems = await processSearchResults(
      rows,
      { text: 'im', inputs: [] } as Parameters<typeof processSearchResults>[1],
      false,
      () => []
    )
    const chatItems = await processSearchResults(
      rows,
      { text: '即时通讯', inputs: [] } as Parameters<typeof processSearchResults>[1],
      false,
      () => []
    )

    expect(imItems.map((item) => item.render.basic?.title)).toEqual(['飞书', 'Telegram'])
    expect(chatItems.map((item) => item.render.basic?.title)).toEqual(['飞书', 'Telegram'])
    expect(imItems[0]?.meta?.extension).toMatchObject({
      source: 'alias',
      toolSources: ['im'],
      matchAlias: {
        text: 'Im',
        matchResult: [{ start: 0, end: 2 }]
      }
    })
  })

  it('matches VS Code from semantic short aliases while keeping title matches stronger', async () => {
    const rows = [
      createAppSearchRow({
        name: 'Visual Studio Code',
        displayName: 'Visual Studio Code',
        path: '/Applications/Visual Studio Code.app',
        extensions: {
          appIdentity: '/Applications/Visual Studio Code.app',
          bundleId: 'com.microsoft.VSCode',
          launchKind: 'path',
          launchTarget: '/Applications/Visual Studio Code.app'
        }
      }),
      createAppSearchRow({
        id: 2,
        name: 'Code Notes',
        displayName: 'Code Notes',
        path: '/Applications/Code Notes.app',
        extensions: {
          appIdentity: '/Applications/Code Notes.app',
          launchKind: 'path',
          launchTarget: '/Applications/Code Notes.app'
        }
      })
    ] as unknown as Parameters<typeof processSearchResults>[0]

    const vscItems = await processSearchResults(
      rows,
      { text: 'vsc', inputs: [] } as Parameters<typeof processSearchResults>[1],
      false,
      () => []
    )
    const codeItems = await processSearchResults(
      rows,
      { text: 'code', inputs: [] } as Parameters<typeof processSearchResults>[1],
      false,
      () => []
    )

    expect(vscItems).toHaveLength(1)
    expect(vscItems[0]?.render.basic?.title).toBe('Visual Studio Code')
    expect(vscItems[0]?.meta?.extension).toMatchObject({
      source: 'initials',
      matchResult: [
        { start: 0, end: 1 },
        { start: 7, end: 8 },
        { start: 14, end: 15 }
      ]
    })
    expect(codeItems.map((item) => item.render.basic?.title)).toEqual([
      'Code Notes',
      'Visual Studio Code'
    ])
  })

  it('keeps Codex searchable through direct title matching', async () => {
    const rows = [
      createAppSearchRow({
        name: 'Codex',
        displayName: 'Codex',
        path: 'shell:AppsFolder\\OpenAI.Codex_2p2nqsd0c76g0!App',
        extensions: {
          appIdentity: 'uwp:openai.codex_2p2nqsd0c76g0!app',
          bundleId: 'OpenAI.Codex_2p2nqsd0c76g0',
          launchKind: 'uwp',
          launchTarget: 'OpenAI.Codex_2p2nqsd0c76g0!App'
        }
      })
    ] as unknown as Parameters<typeof processSearchResults>[0]

    const items = await processSearchResults(
      rows,
      { text: 'codex', inputs: [] } as Parameters<typeof processSearchResults>[1],
      false,
      () => []
    )

    expect(items).toHaveLength(1)
    expect(items[0]?.render.basic?.title).toBe('Codex')
    expect(items[0]?.meta?.extension).toMatchObject({
      toolSources: ['dev'],
      source: 'name',
      matchResult: [{ start: 0, end: 5 }]
    })
  })

  it('resolves local, migrated, and missing icons on the search hot path with zero sync fs.existsSync calls', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'app-search-async-icons-'))
    const existingIcon = path.join(tempDir, 'Existing.png')
    fs.writeFileSync(existingIcon, 'png')
    const migratedDir = path.join(os.tmpdir(), 'app-search-cache-root', 'app-icons', 'darwin')
    const migratedIcon = path.join(migratedDir, '11223344556677889900aabbccddeeff.png')
    fs.mkdirSync(migratedDir, { recursive: true })
    fs.writeFileSync(migratedIcon, 'png')

    const rows = [
      createAppSearchRow({
        id: 1,
        name: 'Alpha Existing',
        displayName: 'Alpha Existing',
        path: '/Applications/Alpha Existing.app',
        extensions: {
          appIdentity: '/Applications/Alpha Existing.app',
          icon: existingIcon,
          launchKind: 'path',
          launchTarget: '/Applications/Alpha Existing.app'
        }
      }),
      createAppSearchRow({
        id: 2,
        name: 'Alpha Migrated',
        displayName: 'Alpha Migrated',
        path: '/Applications/Alpha Migrated.app',
        extensions: {
          appIdentity: '/Applications/Alpha Migrated.app',
          icon: '/OldUser/cache/app-icons/darwin/11223344556677889900aabbccddeeff.png',
          launchKind: 'path',
          launchTarget: '/Applications/Alpha Migrated.app'
        }
      }),
      createAppSearchRow({
        id: 3,
        name: 'Alpha Missing',
        displayName: 'Alpha Missing',
        path: '/Applications/Alpha Missing.app',
        extensions: {
          appIdentity: '/Applications/Alpha Missing.app',
          icon: path.join(tempDir, 'DoesNotExist.png'),
          launchKind: 'path',
          launchTarget: '/Applications/Alpha Missing.app'
        }
      })
    ] as unknown as Parameters<typeof processSearchResults>[0]

    const existsSpy = vi.spyOn(fs, 'existsSync')
    const accessSpy = vi.spyOn(fs.promises, 'access')
    try {
      const items = await processSearchResults(
        rows,
        { text: 'alpha', inputs: [] } satisfies TuffQuery,
        false,
        () => []
      )
      expect(existsSpy).not.toHaveBeenCalled()
      expect(items).toHaveLength(3)
      const byTitle = new Map(items.map((item) => [item.render.basic?.title, getBasicIcon(item)]))
      expect(byTitle.get('Alpha Existing')).toMatchObject({
        type: 'url',
        value: `tfile://${existingIcon}`,
        colorful: true
      })
      expect(byTitle.get('Alpha Migrated')).toMatchObject({
        type: 'url',
        value: `tfile://${migratedIcon}`,
        colorful: true
      })
      expect(byTitle.get('Alpha Missing')).toMatchObject({
        type: 'class',
        value: 'i-ri-apps-line'
      })

      // Second search within TTL hits the in-memory existence cache with zero additional disk probes.
      const probesAfterFirst = accessSpy.mock.calls.length
      expect(probesAfterFirst).toBeGreaterThan(0)
      await processSearchResults(
        rows,
        { text: 'alpha', inputs: [] } satisfies TuffQuery,
        false,
        () => []
      )
      expect(accessSpy.mock.calls.length).toBe(probesAfterFirst)
      expect(existsSpy).not.toHaveBeenCalled()

      // warmAppIconExistenceCache populates the cache ahead of the first keystroke.
      clearAppIconExistenceCache()
      accessSpy.mockClear()
      await warmAppIconExistenceCache(rows)
      const probesAfterWarm = accessSpy.mock.calls.length
      expect(probesAfterWarm).toBeGreaterThan(0)
      await processSearchResults(
        rows,
        { text: 'alpha', inputs: [] } satisfies TuffQuery,
        false,
        () => []
      )
      expect(accessSpy.mock.calls.length).toBe(probesAfterWarm)
      expect(existsSpy).not.toHaveBeenCalled()
    } finally {
      existsSpy.mockRestore()
      accessSpy.mockRestore()
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('attaches priorScore & priorCategory, invalidates derived cache on profile/catalog change, and respects kill switch', async () => {
    const signal = new AbortController().signal
    const rows = [
      createAppSearchRow({
        id: 101,
        name: 'WeChat',
        displayName: 'WeChat',
        path: '/Applications/WeChat.app',
        extensions: {
          appIdentity: '/Applications/WeChat.app',
          bundleId: 'com.tencent.xinWeChat',
          launchKind: 'path',
          launchTarget: '/Applications/WeChat.app'
        }
      }),
      createAppSearchRow({
        id: 102,
        name: 'Slack',
        displayName: 'Slack',
        path: '/Applications/Slack.app',
        extensions: {
          appIdentity: '/Applications/Slack.app',
          bundleId: 'com.tinyspeck.slackmacgap',
          launchKind: 'path',
          launchTarget: '/Applications/Slack.app'
        }
      })
    ] as unknown as Parameters<typeof processSearchResults>[0]

    const contextService = getAppPriorContextService()

    // CN + general: WeChat prior > Slack prior; end-to-end tuffSorter puts WeChat first on "im".
    contextService.setPreferences({ priorEnabled: true, region: 'CN', personas: ['general'] })
    const cnItems = await processSearchResults(
      rows,
      { text: 'im', inputs: [] } satisfies TuffQuery,
      false,
      () => []
    )
    const cnWeChat = cnItems.find((item) => item.render.basic?.title === 'WeChat')
    const cnSlack = cnItems.find((item) => item.render.basic?.title === 'Slack')
    expect(cnWeChat?.meta?.extension?.priorCategory).toBe('im')
    expect(cnSlack?.meta?.extension?.priorCategory).toBe('im')
    expect(Number(cnWeChat?.meta?.extension?.priorScore)).toBeGreaterThan(
      Number(cnSlack?.meta?.extension?.priorScore)
    )
    const cnSorted = tuffSorter.sort(cnItems, { text: 'im' } as TuffQuery, signal)
    expect(cnSorted[0]?.render.basic?.title).toBe('WeChat')

    // Switching to US_GLOBAL + developer WITHOUT clearing cache must immediately invalidate derived key!
    contextService.setPreferences({
      priorEnabled: true,
      region: 'US_GLOBAL',
      personas: ['developer']
    })
    const usItems = await processSearchResults(
      rows,
      { text: 'im', inputs: [] } satisfies TuffQuery,
      false,
      () => []
    )
    const usWeChat = usItems.find((item) => item.render.basic?.title === 'WeChat')
    const usSlack = usItems.find((item) => item.render.basic?.title === 'Slack')
    expect(Number(usSlack?.meta?.extension?.priorScore)).toBeGreaterThan(
      Number(usWeChat?.meta?.extension?.priorScore)
    )
    const usSorted = tuffSorter.sort(usItems, { text: 'im' } as TuffQuery, signal)
    expect(usSorted[0]?.render.basic?.title).toBe('Slack')

    // Env kill switch immediately omits priorScore & priorCategory without manual cache reset.
    process.env[APP_PRIOR_RANKING_ENV_KEY] = '0'
    const disabledItems = await processSearchResults(
      rows,
      { text: 'im', inputs: [] } satisfies TuffQuery,
      false,
      () => []
    )
    for (const item of disabledItems) {
      expect(item.meta?.extension?.priorScore).toBeUndefined()
      expect(item.meta?.extension?.priorCategory).toBeUndefined()
    }
    delete process.env[APP_PRIOR_RANKING_ENV_KEY]

    // Hot-swapping the active catalog pack invalidates derived cache via catalogVersion / packId.
    const builtinPack = createBuiltinAppPriorCatalogPack()
    const boostedWeChatPack: AppPriorCatalogPackV1 = {
      ...builtinPack,
      packId: 'hot-swap-search-processing-v2',
      version: '2026-12.2',
      catalogVersion: builtinPack.catalogVersion + 1,
      entries: builtinPack.entries.map((entry) =>
        entry.id === 'app.im.wechat'
          ? {
              ...entry,
              weights: {
                globalBase: 100,
                platforms: { darwin: 100, win32: 100, linux: 100 },
                regions: { GLOBAL: 100, US_GLOBAL: 100, CN: 100 },
                personas: { general: 100, developer: 100 }
              }
            }
          : entry
      )
    }
    replaceActiveAppPriorCatalogRegistry(boostedWeChatPack, 'remote')

    const hotSwappedItems = await processSearchResults(
      rows,
      { text: 'im', inputs: [] } satisfies TuffQuery,
      false,
      () => []
    )
    const hotWeChat = hotSwappedItems.find((item) => item.render.basic?.title === 'WeChat')
    expect(hotWeChat?.meta?.extension?.priorScore).toBe(100)
  })
})
