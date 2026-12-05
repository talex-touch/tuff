import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  APP_DISPLAY_NAME_SOURCE_EXTENSION_KEY,
  APP_DISPLAY_PATH_EXTENSION_KEY,
  APP_ENTRY_SOURCE_EXTENSION_KEY,
  APP_ENTRY_SOURCE_MANUAL,
  APP_IDENTITY_KIND_EXTENSION_KEY,
  APP_LAUNCH_KIND_EXTENSION_KEY,
  APP_LAUNCH_TARGET_EXTENSION_KEY
} from '../app-index-metadata'
import { AppIndexEvidenceService, type DbAppWithExtensions } from './app-index-evidence-service'

const tempRoots: string[] = []

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })))
})

function createRecord(
  appPath: string,
  extensions: Record<string, string | null> = {}
): DbAppWithExtensions {
  return {
    id: 1,
    path: appPath,
    name: path.basename(appPath),
    displayName: path.basename(appPath),
    extension: '',
    size: 0,
    mtime: new Date('2026-01-01T00:00:00.000Z'),
    ctime: new Date('2026-01-01T00:00:00.000Z'),
    lastIndexedAt: new Date('2026-01-01T00:00:00.000Z'),
    isDir: false,
    type: 'app',
    content: null,
    embeddingStatus: 'none',
    extensions
  } as unknown as DbAppWithExtensions
}

function createService(
  overrides: Partial<ConstructorParameters<typeof AppIndexEvidenceService>[0]> = {}
) {
  return new AppIndexEvidenceService({
    providerId: 'app-provider',
    isMac: true,
    getDbUtils: () => null,
    getSearchIndex: () => null,
    getMaintenanceSearchIndex: () => null,
    getStartupAbortSignal: () => new AbortController().signal,
    getWatchPaths: () => [],
    resolveWatchDepthForPath: () => 1,
    fetchExtensionsForFiles: async (apps) => apps.map((app) => ({ ...app, extensions: {} })),
    logApp: () => undefined,
    getLastFullSyncTime: () => null,
    isFullSyncRegistered: () => false,
    ...overrides
  })
}

describe('AppIndexEvidenceService', () => {
  it('resolves platform evidence keys uniformly across supported OSes and unknown fallback', () => {
    const service = createService()

    expect(service.getPlatformEvidenceKeys('win32')).toEqual([
      'windows-start-menu',
      'windows-uwp',
      'windows-registry',
      'windows-app-paths',
      'windows-steam',
      'manual',
      'unknown'
    ])
    expect(service.getPlatformEvidenceKeys('darwin')).toEqual([
      'macos-mdfind',
      'macos-mdls',
      'manual',
      'unknown'
    ])
    expect(service.getPlatformEvidenceKeys('linux')).toEqual(['linux-desktop', 'manual', 'unknown'])
    expect(service.getPlatformEvidenceKeys('freebsd')).toEqual(['manual', 'unknown'])
  })

  it('classifies app records into the matching source evidence key', () => {
    const service = createService()

    expect(
      service.resolveAppSourceEvidenceKey(
        createRecord('/Applications/Manual.app', {
          [APP_ENTRY_SOURCE_EXTENSION_KEY]: APP_ENTRY_SOURCE_MANUAL
        })
      )
    ).toBe('manual')
    expect(
      service.resolveAppSourceEvidenceKey(
        createRecord('shell:AppsFolder\\App!id', {
          [APP_IDENTITY_KIND_EXTENSION_KEY]: 'windows-uwp'
        })
      )
    ).toBe('windows-uwp')
    expect(
      service.resolveAppSourceEvidenceKey(
        createRecord('steam://rungameid/123', {
          [APP_LAUNCH_KIND_EXTENSION_KEY]: 'protocol',
          [APP_LAUNCH_TARGET_EXTENSION_KEY]: 'steam://rungameid/123'
        })
      )
    ).toBe('windows-steam')
    expect(
      service.resolveAppSourceEvidenceKey(
        createRecord('C:\\Tool.exe', {
          [APP_DISPLAY_NAME_SOURCE_EXTENSION_KEY]: 'Windows App Paths'
        })
      )
    ).toBe('windows-app-paths')
    expect(
      service.resolveAppSourceEvidenceKey(
        createRecord('C:\\Reg.exe', {
          [APP_DISPLAY_NAME_SOURCE_EXTENSION_KEY]: 'Windows Uninstall Registry'
        })
      )
    ).toBe('windows-registry')
    expect(
      service.resolveAppSourceEvidenceKey(
        createRecord('C:\\Menu\\Foo.lnk', {
          [APP_DISPLAY_PATH_EXTENSION_KEY]: 'C:\\Menu\\Foo.lnk'
        })
      )
    ).toBe('windows-start-menu')
    expect(
      service.resolveAppSourceEvidenceKey(
        createRecord('/usr/share/applications/demo.desktop', {
          [APP_IDENTITY_KIND_EXTENSION_KEY]: 'linux-desktop'
        })
      )
    ).toBe('linux-desktop')
    expect(service.resolveAppSourceEvidenceKey(createRecord('/Applications/Notes.app'))).toBe(
      'macos-mdfind'
    )
    expect(service.resolveAppSourceEvidenceKey(createRecord('/opt/unknown/bin'))).toBe('unknown')
  })

  it('counts unindexed .app bundles with Info.plist while ignoring directories without manifests', async () => {
    const watchRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-app-evidence-'))
    tempRoots.push(watchRoot)

    const indexedBundle = path.join(watchRoot, 'Indexed.app')
    const missingBundle = path.join(watchRoot, 'Missing.app')
    const fakeBundle = path.join(watchRoot, 'Placeholder.app')
    await fs.mkdir(path.join(indexedBundle, 'Contents'), { recursive: true })
    await fs.writeFile(path.join(indexedBundle, 'Contents', 'Info.plist'), '<plist/>', 'utf8')
    await fs.mkdir(path.join(missingBundle, 'Contents'), { recursive: true })
    await fs.writeFile(path.join(missingBundle, 'Contents', 'Info.plist'), '<plist/>', 'utf8')
    await fs.mkdir(fakeBundle, { recursive: true })

    const service = createService({
      isMac: true,
      getWatchPaths: () => [watchRoot]
    })

    const count = await service.countUnindexedWatchRootApps([createRecord(indexedBundle)])
    expect(count).toBe(1)
  })

  it('probes locator count and watch roots for health checks', async () => {
    const countByProviderViaMeta = vi.fn(async () => 2)
    const countByProviderViaLocators = vi.fn(async () => 1)
    const watchRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-app-health-'))
    tempRoots.push(watchRoot)

    const appPath = path.join(watchRoot, 'Ready.app')
    await fs.mkdir(path.join(appPath, 'Contents'), { recursive: true })
    await fs.writeFile(path.join(appPath, 'Contents', 'Info.plist'), '<plist/>', 'utf8')

    const service = createService({
      isMac: true,
      getDbUtils: () =>
        ({
          getFilesByType: vi.fn(async () => [createRecord(appPath)])
        }) as never,
      getSearchIndex: () => ({ countByProviderViaMeta }) as never,
      getMaintenanceSearchIndex: () => ({ countByProviderViaLocators }) as never,
      getWatchPaths: () => [watchRoot]
    })

    await expect(service.getAppSearchIndexHealth()).resolves.toEqual({
      appCount: 1,
      indexedItemCount: 2,
      healthy: true
    })
    await expect(service.getAppSearchIndexHealth({ probeFilesystem: true })).resolves.toEqual({
      appCount: 1,
      indexedItemCount: 1,
      healthy: true,
      unindexedOnDisk: 0
    })
  })
})
