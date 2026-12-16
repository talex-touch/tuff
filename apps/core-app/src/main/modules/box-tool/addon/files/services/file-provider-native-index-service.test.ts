import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getPath: vi.fn((name: string) => `/tmp/tuff-native-index-test-${name}`)
  }
}))

import { normalizeFsPath } from '@talex-touch/utils/common/file-scan-utils'
import { TuffInputType } from '@talex-touch/utils'
import { getTypeTagsForExtension, WHITELISTED_EXTENSIONS } from '../constants'
import { getFileIndexSupport } from '@talex-touch/tuff-native/file-index'
import {
  FileProviderNativeIndexService,
  type NativeIndexMutation
} from './file-provider-native-index-service'
import { FileProviderNativeBridge } from './native-index/file-provider-native-bridge'
import { isRecommendableNewFile } from '../../../search-engine/recommendation/file-recommendation-admission'
import { resolveExtensionsForTypeFilters, resolveTypeTag } from './file-provider-search-service'
import { mapFileToTuffItem } from '../utils'

function extractSimpleFilters(rawText: string) {
  const retained: string[] = []
  const extensionFilters: string[] = []
  const typeFilters = new Set<
    ReturnType<typeof resolveTypeTag> extends infer T ? Exclude<T, null> : never
  >()

  for (const token of rawText.split(/\s+/).filter(Boolean)) {
    const lower = token.toLowerCase()
    if (lower.startsWith('ext:')) {
      const ext = `.${lower.slice(4)}`
      if (WHITELISTED_EXTENSIONS.has(ext)) {
        extensionFilters.push(ext)
        continue
      }
    }
    if (lower.startsWith('type:') || lower.startsWith('kind:')) {
      const tag = resolveTypeTag(lower.slice(5))
      if (tag) {
        typeFilters.add(tag)
        continue
      }
    }
    const simpleGlob = lower.match(/^\*\.(\w+)$/)
    if (simpleGlob) {
      const ext = `.${simpleGlob[1]}`
      if (WHITELISTED_EXTENSIONS.has(ext)) {
        extensionFilters.push(ext)
        continue
      }
    }
    retained.push(token)
  }

  return {
    text: retained.join(' '),
    typeFilters,
    extensionFilters
  }
}

describe('FileProviderNativeIndexService (integration)', () => {
  let tmpRoot = ''
  let watchDir = ''
  let storageDir = ''
  let contentEnabled = false
  let service: FileProviderNativeIndexService

  beforeEach(async () => {
    tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-native-service-'))
    watchDir = normalizeFsPath(path.join(tmpRoot, 'watch'))
    storageDir = normalizeFsPath(path.join(tmpRoot, 'storage'))
    contentEnabled = false
    await fs.mkdir(watchDir, { recursive: true })
    await fs.mkdir(storageDir, { recursive: true })

    service = new FileProviderNativeIndexService({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => contentEnabled,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      buildItem: (file, exts) => mapFileToTuffItem(file, exts, 'file-provider', 'File Provider'),
      extractFilters: extractSimpleFilters,
      resolveExtensionsForTypeFilters,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
  })

  afterEach(async () => {
    await service.stop()
    if (tmpRoot) {
      await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined)
    }
  })

  it('scans with traversal policy, searches fuzzy/pinyin/filters, evicts stale hits, and persists snapshots', async () => {
    if (!service.isSupported()) return

    // Valid files + personal build folder (no project marker -> must stay indexed!)
    await fs.mkdir(path.join(watchDir, 'src'), { recursive: true })
    await fs.mkdir(path.join(watchDir, 'Documents', 'build'), { recursive: true })
    await fs.writeFile(path.join(watchDir, 'src', 'file-provider-search-result.ts'), 'export {}\n')
    await fs.writeFile(path.join(watchDir, 'src', '重庆架构方案😀.md'), '# plan\n')
    await fs.writeFile(path.join(watchDir, 'Documents', 'build', 'roadmap-notes.md'), '# keep\n')

    // Excluded trees: dependency folder, project dist, bundle, and linked git worktree
    await fs.mkdir(path.join(watchDir, 'project', 'dist'), { recursive: true })
    await fs.writeFile(path.join(watchDir, 'project', 'package.json'), '{}')
    await fs.writeFile(path.join(watchDir, 'project', 'dist', 'bundle-secret.js'), 'bundle')
    await fs.mkdir(path.join(watchDir, 'project', 'node_modules', 'pkg'), { recursive: true })
    await fs.writeFile(path.join(watchDir, 'project', 'node_modules', 'pkg', 'dep-secret.js'), 'x')
    await fs.mkdir(path.join(watchDir, 'Pics.photoslibrary'), { recursive: true })
    await fs.writeFile(path.join(watchDir, 'Pics.photoslibrary', 'uuid-photo.jpg'), 'x')
    await fs.mkdir(path.join(watchDir, 'worktree-clone'), { recursive: true })
    await fs.writeFile(
      path.join(watchDir, 'worktree-clone', '.git'),
      'gitdir: /tmp/main/.git/worktrees/w\n'
    )
    await fs.writeFile(path.join(watchDir, 'worktree-clone', 'wt-file.ts'), 'export {}\n')

    const started = await service.start()
    expect(started).toBe(true)
    expect(service.isReady()).toBe(true)

    // 1. Subsequence fzf search
    const fuzzy = await service.search(
      { text: 'fpsr', inputs: [{ type: TuffInputType.Text, content: 'fpsr' }] },
      new AbortController().signal
    )
    expect(fuzzy?.items.map((item) => item.render.basic?.title)).toContain(
      'file-provider-search-result.ts'
    )

    // 2. Heteronym CJK pinyin + UTF-16 matchResult highlights
    for (const pyQuery of ['cq', 'zq']) {
      const res = await service.search(
        { text: pyQuery, inputs: [{ type: TuffInputType.Text, content: pyQuery }] },
        new AbortController().signal
      )
      const hit = res?.items.find((item) => item.render.basic?.title === '重庆架构方案😀.md')
      expect(hit).toBeDefined()
      expect(hit?.meta?.extension?.matchResult).toEqual([{ start: 0, end: 2 }])
    }

    // 3. Personal build folder kept; project dist / node_modules / photoslibrary / worktree excluded
    const personal = await service.search(
      { text: 'roadmap', inputs: [{ type: TuffInputType.Text, content: 'roadmap' }] },
      new AbortController().signal
    )
    expect(personal?.items.map((item) => item.render.basic?.title)).toContain('roadmap-notes.md')

    for (const hiddenQuery of ['bundle-secret', 'dep-secret', 'uuid-photo', 'wt-file']) {
      const hidden = await service.search(
        { text: hiddenQuery, inputs: [{ type: TuffInputType.Text, content: hiddenQuery }] },
        new AbortController().signal
      )
      expect(hidden?.items).toEqual([])
    }

    // 4. Filter-only extension query
    const mdOnly = await service.search(
      { text: '*.md', inputs: [{ type: TuffInputType.Text, content: '*.md' }] },
      new AbortController().signal
    )
    const mdTitles = mdOnly?.items.map((item) => item.render.basic?.title) ?? []
    expect(mdTitles).toContain('重庆架构方案😀.md')
    expect(mdTitles).toContain('roadmap-notes.md')
    for (const item of mdOnly?.items ?? []) {
      const tags = getTypeTagsForExtension(
        path.extname(item.render.basic?.title ?? '').toLowerCase()
      )
      expect(tags.length).toBeGreaterThan(0)
    }

    // 5. Lazy lstat stale eviction
    const roadmapPath = path.join(watchDir, 'Documents', 'build', 'roadmap-notes.md')
    await fs.unlink(roadmapPath)
    const afterDelete = await service.search(
      { text: 'roadmap', inputs: [{ type: TuffInputType.Text, content: 'roadmap' }] },
      new AbortController().signal
    )
    expect(afterDelete?.items).toEqual([])

    // 6. Snapshot & checkpoint saved on disk and reloaded cleanly on restart
    await service.stop()
    await expect(fs.stat(path.join(storageDir, 'file-index.arena.bin'))).resolves.toBeDefined()
    await expect(
      fs.stat(path.join(storageDir, 'file-index.checkpoint.json'))
    ).resolves.toBeDefined()

    const reloaded = new FileProviderNativeIndexService({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => contentEnabled,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      buildItem: (file, exts) => mapFileToTuffItem(file, exts, 'file-provider', 'File Provider'),
      extractFilters: extractSimpleFilters,
      resolveExtensionsForTypeFilters,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    service = reloaded
    await expect(reloaded.start()).resolves.toBe(true)
    const afterReload = await reloaded.search(
      { text: 'cq', inputs: [{ type: TuffInputType.Text, content: 'cq' }] },
      new AbortController().signal
    )
    expect(afterReload?.items.map((i) => i.render.basic?.title)).toContain('重庆架构方案😀.md')

    // 7. Content indexing ON keeps serving Rust NativeFileArena filename/pinyin hits
    // (running in parallel with SQLite FTS content recall instead of disabling the arena).
    contentEnabled = true
    const withContentEnabled = await reloaded.search(
      { text: 'cq', inputs: [{ type: TuffInputType.Text, content: 'cq' }] },
      new AbortController().signal
    )
    expect(withContentEnabled?.items.map((i) => i.render.basic?.title)).toContain(
      '重庆架构方案😀.md'
    )
  })

  it('recovers cleanly from incompatible snapshot magic and checks duplicate basenames accurately', async () => {
    if (!service.isSupported()) return

    await fs.mkdir(path.join(watchDir, 'Projects', 'alpha', 'dev'), { recursive: true })
    await fs.writeFile(path.join(watchDir, 'Projects', 'alpha', 'dev', 'guide.md'), '# guide\n')
    for (let i = 0; i < 30; i += 1) {
      const folder = path.join(watchDir, `dir-${String(i).padStart(2, '0')}`)
      await fs.mkdir(folder, { recursive: true })
      await fs.writeFile(path.join(folder, 'index.ts'), `export const id = ${i}\n`)
    }

    // Write incompatible stale snapshot magic + matching checkpoint before start()
    await fs.writeFile(path.join(storageDir, 'file-index.arena.bin'), 'TUFFIDX1-corrupt')
    await fs.writeFile(
      path.join(storageDir, 'file-index.checkpoint.json'),
      JSON.stringify({
        version: 1,
        watchRootsKey: watchDir,
        volumeUuid: null,
        lastEventId: null,
        updatedAt: Date.now()
      })
    )

    await expect(service.start()).resolves.toBe(true)
    expect(service.isReady()).toBe(true)

    // `Projects/alpha/dev` is NOT pruned by root-anchored macOS `/dev` rule
    const devRes = await service.search(
      { text: 'guide', inputs: [{ type: TuffInputType.Text, content: 'guide' }] },
      new AbortController().signal
    )
    expect(devRes?.items.map((i) => i.render.basic?.title)).toContain('guide.md')

    // All 30 duplicate basenames are accurately verified via checkIndexedFile
    await expect(service.checkIndexedFile(path.join(watchDir, 'dir-29', 'index.ts'))).resolves.toBe(
      true
    )
    await expect(service.checkIndexedFile(path.join(watchDir, 'dir-99', 'index.ts'))).resolves.toBe(
      false
    )
  })

  it('emits full-scan onIndexMutated after ready, exposes listRecentArenaFiles, and stays silent on lazy stale eviction', async () => {
    if (!service.isSupported()) return

    const mutations: Array<{ mutation: NativeIndexMutation; readyAtCallback: boolean }> = []
    let trackedService: FileProviderNativeIndexService
    trackedService = new FileProviderNativeIndexService({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => contentEnabled,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      buildItem: (file, exts) => mapFileToTuffItem(file, exts, 'file-provider', 'File Provider'),
      extractFilters: extractSimpleFilters,
      resolveExtensionsForTypeFilters,
      onIndexMutated: (mutation) => {
        mutations.push({ mutation, readyAtCallback: trackedService.isReady() })
      },
      // Disable real OS FSEvents delivery so the unlink + search() lazy-eviction assertion
      // cannot race with background watcher callbacks on macOS.
      createWatcher: () => null,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    service = trackedService

    const shotPath = path.join(watchDir, 'capture-test.png')
    await fs.writeFile(shotPath, 'png-bytes')
    await expect(trackedService.start()).resolves.toBe(true)

    expect(mutations).toEqual([{ mutation: { kind: 'full-scan' }, readyAtCallback: true }])
    const recent = await trackedService.listRecentArenaFiles(10)
    expect(recent.map((item) => item.path)).toContain(normalizeFsPath(shotPath))

    // Deleting the file and triggering lazy stale eviction inside search() must NOT emit onIndexMutated.
    mutations.length = 0
    await fs.unlink(shotPath)
    const afterDelete = await trackedService.search(
      { text: 'capture-test', inputs: [{ type: TuffInputType.Text, content: 'capture-test' }] },
      new AbortController().signal
    )
    expect(afterDelete?.items).toEqual([])
    expect(mutations).toEqual([])
  })

  it('forwards watcher delta notifications to onIndexMutated independently of lazy eviction', async () => {
    if (!service.isSupported()) return

    const mutations: NativeIndexMutation[] = []
    let deliverEvents: ((events: Array<Record<string, unknown>>) => void) | null = null
    const trackedService = new FileProviderNativeIndexService({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => contentEnabled,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      buildItem: (file, exts) => mapFileToTuffItem(file, exts, 'file-provider', 'File Provider'),
      extractFilters: extractSimpleFilters,
      resolveExtensionsForTypeFilters,
      onIndexMutated: (mutation) => {
        mutations.push(mutation)
      },
      createWatcher: () =>
        ({
          start: (_opts: unknown, cb: (events: Array<Record<string, unknown>>) => void) => {
            deliverEvents = cb
            return {
              replayingSinceWhen: true,
              checkpoint: { volumeUuid: 'vol-test', currentEventId: '1' }
            }
          },
          stop: vi.fn()
        }) as never,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    service = trackedService

    await expect(trackedService.start()).resolves.toBe(true)
    expect(mutations).toEqual([{ kind: 'full-scan' }])
    mutations.length = 0

    const freshShot = path.join(watchDir, 'watcher-shot.png')
    const payload = 'png-payload-bytes'
    await fs.writeFile(freshShot, payload)
    const eventBatch = [
      {
        eventId: '2',
        path: freshShot,
        kind: 'file',
        action: 'created',
        flags: 0,
        isHistoryDone: false
      }
    ]
    const fsEventsInternal = (
      trackedService as unknown as {
        fsEvents: {
          handleFsEvents: (events: Array<Record<string, unknown>>) => void
          flushPendingEvents: () => Promise<void>
        }
      }
    ).fsEvents
    if (getFileIndexSupport().hasNativeFsevents) {
      expect(deliverEvents).toBeTypeOf('function')
      deliverEvents!(eventBatch)
    } else {
      fsEventsInternal.handleFsEvents(eventBatch)
    }
    await fsEventsInternal.flushPendingEvents()

    expect(mutations).toEqual([
      {
        kind: 'delta',
        summary: expect.objectContaining({
          upserts: 1,
          removedPaths: 0,
          removedPrefixes: 0,
          hasFreshRecommendableFile: isRecommendableNewFile({
            path: freshShot,
            size: Buffer.byteLength(payload),
            isDir: false
          }),
          stormCollapsed: false
        })
      }
    ])
  })

  it('persists deferred watch-root must-scan across independent delta snapshot save, stop, and restart recovery', async () => {
    if (!service.isSupported()) return

    let deliverEvents1: ((events: Array<Record<string, unknown>>) => void) | null = null
    const service1 = new FileProviderNativeIndexService({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => contentEnabled,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      buildItem: (file, exts) => mapFileToTuffItem(file, exts, 'file-provider', 'File Provider'),
      extractFilters: extractSimpleFilters,
      resolveExtensionsForTypeFilters,
      rootMustScanCooldownMs: 10 * 60 * 1000,
      createWatcher: () =>
        ({
          start: (_opts: unknown, cb: (events: Array<Record<string, unknown>>) => void) => {
            deliverEvents1 = cb
            return {
              replayingSinceWhen: true,
              checkpoint: { volumeUuid: 'vol-restart', currentEventId: '10' }
            }
          },
          stop: vi.fn()
        }) as never,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    service = service1

    await fs.writeFile(path.join(watchDir, 'initial.txt'), 'initial')
    await expect(service1.start()).resolves.toBe(true)

    const initialCheckpoint = JSON.parse(
      await fs.readFile(path.join(storageDir, 'file-index.checkpoint.json'), 'utf8')
    ) as { lastEventId?: string | null }
    const baseEventId = BigInt(initialCheckpoint.lastEventId ?? '10')
    const mustScanEventId = (baseEventId + 10n).toString()
    const deltaEventId = (baseEventId + 15n).toString()

    const fsEvents1 = (
      service1 as unknown as {
        fsEvents: {
          handleFsEvents: (events: Array<Record<string, unknown>>) => void
          flushPendingEvents: () => Promise<void>
          getDeferredRootCount: () => number
        }
      }
    ).fsEvents
    const pushEvents1 = (events: Array<Record<string, unknown>>) => {
      if (getFileIndexSupport().hasNativeFsevents && deliverEvents1) {
        deliverEvents1(events)
      } else {
        fsEvents1.handleFsEvents(events)
      }
    }

    // 1. Watch-root must-scan arrives during cooldown -> deferred.
    pushEvents1([
      {
        eventId: mustScanEventId,
        path: watchDir,
        kind: 'dir',
        action: 'must-scan',
        flags: 0,
        isHistoryDone: false
      }
    ])
    await fsEvents1.flushPendingEvents()
    expect(fsEvents1.getDeferredRootCount()).toBe(1)

    // 2. A file lands on disk with no individual FSEvent (simulating the missed root invalidation),
    //    while an independent file delta advances lastEventId and dirties the snapshot.
    const missedPath = path.join(watchDir, 'missed-during-cooldown.md')
    const deltaPath = path.join(watchDir, 'independent-delta.txt')
    await fs.writeFile(missedPath, '# recovered after restart\n')
    await fs.writeFile(deltaPath, 'delta')
    pushEvents1([
      {
        eventId: deltaEventId,
        path: deltaPath,
        kind: 'file',
        action: 'created',
        flags: 0,
        isHistoryDone: false
      }
    ])
    await fsEvents1.flushPendingEvents()
    await expect(service1.checkIndexedFile(deltaPath)).resolves.toBe(true)
    await expect(service1.checkIndexedFile(missedPath)).resolves.toBe(false)

    // 2b. Simulate the debounced snapshot save running during cooldown BEFORE stop().
    await expect(
      (
        service1 as unknown as { persistCurrentSnapshot: () => Promise<boolean> }
      ).persistCurrentSnapshot()
    ).resolves.toBe(true)
    const midCooldownCheckpoint = JSON.parse(
      await fs.readFile(path.join(storageDir, 'file-index.checkpoint.json'), 'utf8')
    ) as { lastEventId?: string; deferredMustScanRoots?: string[] }
    expect(midCooldownCheckpoint.lastEventId).toBe(deltaEventId)
    expect(midCooldownCheckpoint.deferredMustScanRoots).toEqual([watchDir])

    // 3. Stop before cooldown expires -> persisted checkpoint still carries deferredMustScanRoots.
    await service1.stop()
    const savedCheckpoint = JSON.parse(
      await fs.readFile(path.join(storageDir, 'file-index.checkpoint.json'), 'utf8')
    ) as { lastEventId?: string; deferredMustScanRoots?: string[] }
    expect(savedCheckpoint.lastEventId).toBe(deltaEventId)
    expect(savedCheckpoint.deferredMustScanRoots).toEqual([watchDir])

    // 4. Restart a fresh service from disk with valid FSEvents replay (no full catch-up scan).
    const watcherStart2 = vi.fn(() => ({
      replayingSinceWhen: true,
      checkpoint: { volumeUuid: 'vol-restart', currentEventId: deltaEventId }
    }))
    const service2 = new FileProviderNativeIndexService({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [watchDir],
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => contentEnabled,
      isPathAdmitted: (p) => normalizeFsPath(p).startsWith(watchDir),
      normalizePath: (p) => normalizeFsPath(p),
      buildItem: (file, exts) => mapFileToTuffItem(file, exts, 'file-provider', 'File Provider'),
      extractFilters: extractSimpleFilters,
      resolveExtensionsForTypeFilters,
      rootMustScanCooldownMs: 10 * 60 * 1000,
      createWatcher: () =>
        ({
          start: watcherStart2,
          stop: vi.fn()
        }) as never,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    service = service2

    await expect(service2.start()).resolves.toBe(true)
    const fsEvents2 = (
      service2 as unknown as {
        fsEvents: {
          flushPendingEvents: () => Promise<void>
        }
      }
    ).fsEvents
    await fsEvents2.flushPendingEvents()

    // 5. Deferred root reconcile recovered the missed file, and stopping persists a clean checkpoint.
    await expect(service2.checkIndexedFile(missedPath)).resolves.toBe(true)
    const searchRes = await service2.search(
      {
        text: 'missed-during-cooldown',
        inputs: [{ type: TuffInputType.Text, content: 'missed-during-cooldown' }]
      },
      new AbortController().signal
    )
    expect(searchRes?.items.map((item) => item.render.basic?.title)).toContain(
      'missed-during-cooldown.md'
    )

    await service2.stop()
    const clearedCheckpoint = JSON.parse(
      await fs.readFile(path.join(storageDir, 'file-index.checkpoint.json'), 'utf8')
    ) as { deferredMustScanRoots?: string[] }
    expect(clearedCheckpoint.deferredMustScanRoots).toBeUndefined()
  })

  it('preserves replay cursor before unflushed root-B events when root-A deferral triggers checkpoint persistence on stop and recovers both on restart', async () => {
    if (!service.isSupported()) return

    const watchDirA = normalizeFsPath(path.join(tmpRoot, 'watch-a'))
    const watchDirB = normalizeFsPath(path.join(tmpRoot, 'watch-b'))
    await fs.mkdir(watchDirA, { recursive: true })
    await fs.mkdir(watchDirB, { recursive: true })
    await fs.writeFile(path.join(watchDirA, 'init-a.txt'), 'a')
    await fs.writeFile(path.join(watchDirB, 'init-b.txt'), 'b')

    const roots = [watchDirA, watchDirB]
    const isAdmittedTwoRoots = (p: string): boolean => {
      const normalized = normalizeFsPath(p)
      return roots.some((r) => normalized === r || normalized.startsWith(`${r}${path.sep}`))
    }

    let deliverEvents1: ((events: Array<Record<string, unknown>>) => void) | null = null
    const service1 = new FileProviderNativeIndexService({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => roots,
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => contentEnabled,
      isPathAdmitted: isAdmittedTwoRoots,
      normalizePath: (p) => normalizeFsPath(p),
      buildItem: (file, exts) => mapFileToTuffItem(file, exts, 'file-provider', 'File Provider'),
      extractFilters: extractSimpleFilters,
      resolveExtensionsForTypeFilters,
      rootMustScanCooldownMs: 10 * 60 * 1000,
      createWatcher: () =>
        ({
          start: (_opts: unknown, cb: (events: Array<Record<string, unknown>>) => void) => {
            deliverEvents1 = cb
            return {
              replayingSinceWhen: true,
              checkpoint: { volumeUuid: 'vol-two-root-e2e', currentEventId: '10' }
            }
          },
          stop: vi.fn()
        }) as never,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    service = service1

    await expect(service1.start()).resolves.toBe(true)

    const initialCheckpoint = JSON.parse(
      await fs.readFile(path.join(storageDir, 'file-index.checkpoint.json'), 'utf8')
    ) as { lastEventId?: string | null }
    const baseEventId = BigInt(initialCheckpoint.lastEventId ?? '10')
    const rootADeferredEventId = (baseEventId + 10n).toString()
    const rootBUnflushedEventId = (baseEventId + 15n).toString()
    const rootBExcludedEventId = (baseEventId + 16n).toString()

    const fsEvents1 = (
      service1 as unknown as {
        fsEvents: {
          handleFsEvents: (events: Array<Record<string, unknown>>) => void
          flushPendingEvents: () => Promise<void>
          getDeferredRootCount: () => number
          getPendingCount: () => number
        }
      }
    ).fsEvents
    const pushEvents1 = (events: Array<Record<string, unknown>>) => {
      if (getFileIndexSupport().hasNativeFsevents && deliverEvents1) {
        deliverEvents1(events)
      } else {
        fsEvents1.handleFsEvents(events)
      }
    }

    // 1. Root A receives a watch-root must-scan during cooldown -> deferred & checkpoint marked dirty.
    pushEvents1([
      {
        eventId: rootADeferredEventId,
        path: watchDirA,
        kind: 'dir',
        action: 'must-scan',
        flags: 0,
        isHistoryDone: false
      }
    ])
    await fsEvents1.flushPendingEvents()
    expect(fsEvents1.getDeferredRootCount()).toBe(1)

    // 2. Write missed file in root A (no event) and a new file in root B whose event stays UNFLUSHED.
    const missedInRootA = path.join(watchDirA, 'missed-root-a-file.md')
    const unflushedInRootB = path.join(watchDirB, 'unflushed-root-b-file.md')
    await fs.writeFile(missedInRootA, '# root A missed during cooldown\n')
    await fs.writeFile(unflushedInRootB, '# root B pending at shutdown\n')

    pushEvents1([
      {
        eventId: rootBUnflushedEventId,
        path: unflushedInRootB,
        kind: 'file',
        action: 'created',
        flags: 0,
        isHistoryDone: false
      }
    ])
    // Also send a higher excluded-only event while root B's event is still unflushed.
    pushEvents1([
      {
        eventId: rootBExcludedEventId,
        path: path.join(watchDirB, '.git', 'HEAD'),
        kind: 'file',
        action: 'modified',
        flags: 0,
        isHistoryDone: false
      }
    ])
    expect(fsEvents1.getPendingCount()).toBe(1)

    // 3. Stop BEFORE debounce flushes root B's pending event: checkpoint on disk MUST retain
    //    deferredMustScanRoots: [watchDirA] AND keep lastEventId strictly before root B's eventId.
    await service1.stop()
    const savedCheckpoint = JSON.parse(
      await fs.readFile(path.join(storageDir, 'file-index.checkpoint.json'), 'utf8')
    ) as { lastEventId?: string; deferredMustScanRoots?: string[] }
    expect(savedCheckpoint.deferredMustScanRoots).toEqual([watchDirA])
    expect(savedCheckpoint.lastEventId).toBe(rootADeferredEventId)
    expect(BigInt(savedCheckpoint.lastEventId!)).toBeLessThan(BigInt(rootBUnflushedEventId))

    // 4. Restart a fresh service from disk: watcher replays events strictly after sinceEventId,
    //    delivering root B's event, while persisted deferredMustScanRoots reconciles root A.
    let deliverEvents2: ((events: Array<Record<string, unknown>>) => void) | null = null
    const watcherStart2 = vi.fn(
      (opts: { sinceEventId?: string }, cb: (events: Array<Record<string, unknown>>) => void) => {
        deliverEvents2 = cb
        return {
          replayingSinceWhen: true,
          checkpoint: { volumeUuid: 'vol-two-root-e2e', currentEventId: rootBExcludedEventId },
          sinceSeen: opts.sinceEventId
        }
      }
    )
    const service2 = new FileProviderNativeIndexService({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => roots,
      getStorageDir: () => storageDir,
      isContentIndexingEnabled: () => contentEnabled,
      isPathAdmitted: isAdmittedTwoRoots,
      normalizePath: (p) => normalizeFsPath(p),
      buildItem: (file, exts) => mapFileToTuffItem(file, exts, 'file-provider', 'File Provider'),
      extractFilters: extractSimpleFilters,
      resolveExtensionsForTypeFilters,
      rootMustScanCooldownMs: 10 * 60 * 1000,
      createWatcher: () =>
        ({
          start: watcherStart2,
          stop: vi.fn()
        }) as never,
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })
    service = service2

    await expect(service2.start()).resolves.toBe(true)
    const fsEvents2 = (
      service2 as unknown as {
        fsEvents: {
          handleFsEvents: (events: Array<Record<string, unknown>>) => void
          flushPendingEvents: () => Promise<void>
        }
      }
    ).fsEvents
    if (getFileIndexSupport().hasNativeFsevents) {
      expect(watcherStart2).toHaveBeenCalledWith(
        expect.objectContaining({ sinceEventId: rootADeferredEventId }),
        expect.any(Function)
      )
      expect(deliverEvents2).toBeTypeOf('function')
      deliverEvents2!([
        {
          eventId: rootBUnflushedEventId,
          path: unflushedInRootB,
          kind: 'file',
          action: 'created',
          flags: 0,
          isHistoryDone: false
        }
      ])
    } else {
      fsEvents2.handleFsEvents([
        {
          eventId: rootBUnflushedEventId,
          path: unflushedInRootB,
          kind: 'file',
          action: 'created',
          flags: 0,
          isHistoryDone: false
        }
      ])
    }
    await fsEvents2.flushPendingEvents()

    // 5. Both root A's missed file and root B's replayed file are indexed and searchable!
    await expect(service2.checkIndexedFile(missedInRootA)).resolves.toBe(true)
    await expect(service2.checkIndexedFile(unflushedInRootB)).resolves.toBe(true)

    const searchA = await service2.search(
      {
        text: 'missed-root-a-file',
        inputs: [{ type: TuffInputType.Text, content: 'missed-root-a-file' }]
      },
      new AbortController().signal
    )
    expect(searchA?.items.map((item) => item.render.basic?.title)).toContain(
      'missed-root-a-file.md'
    )

    const searchB = await service2.search(
      {
        text: 'unflushed-root-b-file',
        inputs: [{ type: TuffInputType.Text, content: 'unflushed-root-b-file' }]
      },
      new AbortController().signal
    )
    expect(searchB?.items.map((item) => item.render.basic?.title)).toContain(
      'unflushed-root-b-file.md'
    )

    await service2.stop()
    const finalCheckpoint = JSON.parse(
      await fs.readFile(path.join(storageDir, 'file-index.checkpoint.json'), 'utf8')
    ) as { lastEventId?: string; deferredMustScanRoots?: string[] }
    expect(finalCheckpoint.deferredMustScanRoots).toBeUndefined()
    expect(finalCheckpoint.lastEventId).toBe(rootBUnflushedEventId)
  })
})

describe('FileProviderNativeBridge mutation routing', () => {
  it('routes native mutations to searchIndexCommitHub according to freshness and respects shutdown/content-indexing guards', async () => {
    let contentIndexingEnabled = false
    let shuttingDown = false
    const markCommitted = vi.fn()
    const bridge = new FileProviderNativeBridge({
      providerId: 'file-provider',
      providerName: 'File Provider',
      getWatchPaths: () => [],
      getStorageDir: () => null,
      isContentIndexingEnabled: () => contentIndexingEnabled,
      isShuttingDown: () => shuttingDown,
      isPathAdmitted: () => true,
      normalizePath: (p) => p,
      extractFilters: extractSimpleFilters,
      commitHub: { markCommitted },
      logInfo: vi.fn(),
      logDebug: vi.fn(),
      logWarn: vi.fn()
    })

    const emitMutation = (mutation: NativeIndexMutation) => {
      ;(
        bridge as unknown as { handleIndexMutated: (m: NativeIndexMutation) => void }
      ).handleIndexMutated(mutation)
    }

    try {
      // 1. Fresh recommendable file -> freshRecommendableFile option.
      emitMutation({
        kind: 'delta',
        summary: {
          upserts: 1,
          removedPaths: 0,
          removedPrefixes: 0,
          hasFreshRecommendableFile: true,
          hasSubtreeRecommendableFile: false,
          stormCollapsed: false
        }
      })
      expect(markCommitted).toHaveBeenLastCalledWith(['file-provider'], {
        freshRecommendableFile: true
      })

      // 2. Non-storm subtree recommendable file -> normal provider commit (60s window).
      emitMutation({
        kind: 'delta',
        summary: {
          upserts: 5,
          removedPaths: 0,
          removedPrefixes: 1,
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: true,
          stormCollapsed: false
        }
      })
      expect(markCommitted).toHaveBeenLastCalledWith(['file-provider'])

      // 3. Full scan -> normal provider commit.
      emitMutation({ kind: 'full-scan' })
      expect(markCommitted).toHaveBeenLastCalledWith(['file-provider'])

      // 4. Deletes / non-recommendable noise / storm collapse -> revision-only commit `[]`.
      emitMutation({
        kind: 'delta',
        summary: {
          upserts: 0,
          removedPaths: 2,
          removedPrefixes: 0,
          hasFreshRecommendableFile: false,
          hasSubtreeRecommendableFile: false,
          stormCollapsed: false
        }
      })
      expect(markCommitted).toHaveBeenLastCalledWith([])

      // 5. Continues publishing while content indexing is enabled (always-on arena), suppressed while shutting down.
      markCommitted.mockClear()
      contentIndexingEnabled = true
      emitMutation({ kind: 'full-scan' })
      expect(markCommitted).toHaveBeenCalledTimes(1)
      expect(markCommitted).toHaveBeenLastCalledWith(['file-provider'])

      markCommitted.mockClear()
      contentIndexingEnabled = false
      shuttingDown = true
      emitMutation({ kind: 'full-scan' })
      expect(markCommitted).not.toHaveBeenCalled()
    } finally {
      await bridge.stop()
    }
  })
})
