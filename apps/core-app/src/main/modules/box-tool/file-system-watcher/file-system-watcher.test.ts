import fsSync from 'node:fs'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TalexEvents, touchEventBus } from '../../../core/eventbus/touch-event'
import { FileSystemWatcherModule, FileWatchPathExclusionFilter } from './file-system-watcher'
import { FILE_SCAN_MAX_DEPTH } from '@talex-touch/utils/common/file-scan-constants'

const fsAccess = vi.hoisted(() => vi.fn())
const fsReaddir = vi.hoisted(() => vi.fn())
const fsStat = vi.hoisted(() => vi.fn())
const watcherAdd = vi.hoisted(() => vi.fn())
const chokidarWatch = vi.hoisted(() => vi.fn())
const chokidarFseventsWatch = vi.hoisted(() => vi.fn())
const nativeWatcher = vi.hoisted(() => vi.fn())
const watcherClose = vi.hoisted(() => vi.fn())
const nativeHandlers = vi.hoisted(() => new Map<string, (...args: unknown[]) => void>())
const probeFileAccessStatus = vi.hoisted(() => vi.fn())

// `file-system-watcher` and the scan constants both capture `process.platform` at module load, so
// the macOS-only whole-home ignore branch has to be selected *before* the imports above are
// evaluated. Pinned (and restored) so the same assertions run on a Linux CI runner.
const { originalPlatform } = vi.hoisted(() => {
  const originalPlatform = process.platform
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })
  return { originalPlatform }
})

afterAll(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
})

vi.mock('node:fs/promises', () => ({
  default: {
    access: fsAccess,
    readdir: fsReaddir,
    stat: fsStat,
    constants: { R_OK: 4 }
  }
}))

vi.mock('../../system/platform-permission-service', () => ({
  PermissionStatus: {
    GRANTED: 'granted',
    DENIED: 'denied',
    NOT_DETERMINED: 'notDetermined',
    UNSUPPORTED: 'unsupported',
    UNVERIFIABLE: 'unverifiable'
  },
  platformPermissionService: {
    probeFileAccessStatus
  }
}))

vi.mock('@talex-touch/utils/common/logger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}))

vi.mock('@talex-touch/utils/common/utils/polling', () => ({
  pollingService: {
    register: vi.fn(),
    unregister: vi.fn()
  }
}))

vi.mock('chokidar', () => ({
  watch: chokidarWatch
}))

vi.mock('chokidar-fsevents', () => ({
  watch: chokidarFseventsWatch
}))

vi.mock('./macos-file-watcher', () => ({
  MacOSFileWatcher: nativeWatcher
}))

vi.mock('../../../core/eventbus/touch-event', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../core/eventbus/touch-event')>()
  return {
    ...actual,
    touchEventBus: {
      emit: vi.fn(),
      on: vi.fn(),
      off: vi.fn()
    }
  }
})

describe('FileSystemWatcherModule', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    nativeHandlers.clear()
    const watcher = {
      add: watcherAdd,
      close: vi.fn(),
      on: vi.fn().mockReturnThis()
    }
    chokidarWatch.mockReturnValue(watcher)
    chokidarFseventsWatch.mockReturnValue(watcher)
    nativeWatcher.mockImplementation(function () {
      return {
        add: watcherAdd,
        close: watcherClose,
        on: vi.fn().mockImplementation(function (this: unknown, event, handler) {
          nativeHandlers.set(event, handler)
          return this
        })
      }
    })
    watcherAdd.mockResolvedValue(undefined)
    watcherClose.mockResolvedValue(undefined)
    fsStat.mockResolvedValue({ isDirectory: () => true })
    fsAccess.mockResolvedValue(undefined)
    fsReaddir.mockResolvedValue([])
    probeFileAccessStatus.mockReturnValue('granted')
  })

  it('does not enumerate a deep macOS file root through Chokidar during registration', async () => {
    const watcher = new FileSystemWatcherModule()

    await watcher.addPath('/Users/demo', FILE_SCAN_MAX_DEPTH)

    expect(chokidarFseventsWatch).not.toHaveBeenCalled()
    expect(chokidarWatch).not.toHaveBeenCalled()
    expect(nativeWatcher).toHaveBeenCalledOnce()
    await watcher.onDestroy()
  })

  it('emits a recovered watch-root event when a pending path becomes accessible', async () => {
    const watcher = new FileSystemWatcherModule()
    // First probe (during addPath) reports no access → queued; the recovery poll
    // then sees it become accessible.
    probeFileAccessStatus.mockReturnValueOnce('notDetermined')

    await watcher.addPath('/tmp/recovered', 1)
    expect(watcher.getPendingPaths()).toEqual(['/tmp/recovered'])

    await expect(watcher.tryPendingPaths()).resolves.toEqual(['/tmp/recovered'])

    expect(watcherAdd).toHaveBeenCalledWith('/tmp/recovered')
    expect(touchEventBus.emit).toHaveBeenCalledWith(
      TalexEvents.FILE_WATCH_ROOT_RECOVERED,
      expect.objectContaining({
        name: TalexEvents.FILE_WATCH_ROOT_RECOVERED,
        filePath: '/tmp/recovered'
      })
    )
  })

  it('reconciles pending paths when permissions are refreshed', async () => {
    const watcher = new FileSystemWatcherModule()
    probeFileAccessStatus.mockReturnValueOnce('notDetermined')
    await watcher.addPath('/tmp/reconcile', 1)
    expect(watcher.getPendingPaths()).toEqual(['/tmp/reconcile'])

    await watcher.onInit()

    const registration = vi
      .mocked(touchEventBus.on)
      .mock.calls.find(([event]) => event === TalexEvents.PERMISSIONS_REFRESHED)
    expect(registration).toBeTruthy()

    // Access is granted by the time the permission refresh fires.
    probeFileAccessStatus.mockReturnValueOnce('granted')
    await (registration![1] as () => Promise<unknown>)()

    expect(watcherAdd).toHaveBeenCalledWith('/tmp/reconcile')
    expect(touchEventBus.emit).toHaveBeenCalledWith(
      TalexEvents.FILE_WATCH_ROOT_RECOVERED,
      expect.objectContaining({ filePath: '/tmp/reconcile' })
    )

    await watcher.onDestroy()
    expect(touchEventBus.off).toHaveBeenCalledWith(
      TalexEvents.PERMISSIONS_REFRESHED,
      expect.any(Function)
    )
  })

  it('uses a bounded write-settle window for prompt file freshness', async () => {
    const watcher = new FileSystemWatcherModule()

    await watcher.addPath('/tmp/freshness', 24)

    expect(nativeWatcher.mock.calls[0]?.[0]).toMatchObject({
      stabilityThresholdMs: 500,
      pollIntervalMs: 100
    })
  })

  it('ignores private, system and dependency subtrees for the whole-home depth-24 watcher', async () => {
    const tree: Record<string, string[]> = {
      '/Users/demo': ['Documents', 'Workspace'],
      '/Users/demo/Documents': ['build'],
      '/Users/demo/Documents/build': ['outputs', 'tmp', '2026'],
      '/Users/demo/Workspace': ['android', 'Projects'],
      '/Users/demo/Workspace/android': ['settings.gradle.kts', 'sdk', 'app'],
      '/Users/demo/Workspace/android/sdk': ['vsing'],
      '/Users/demo/Workspace/android/sdk/vsing': ['build'],
      '/Users/demo/Workspace/android/app': ['build.gradle', 'build']
    }
    const readdirSyncSpy = vi.spyOn(fsSync, 'readdirSync')
    fsReaddir.mockImplementation(async (dir: unknown) => {
      const entries = tree[String(dir)]
      if (!entries) throw Object.assign(new Error(`ENOENT ${String(dir)}`), { code: 'ENOENT' })
      return entries
    })

    try {
      const watcher = new FileSystemWatcherModule()

      await watcher.addPath('/Users/demo', FILE_SCAN_MAX_DEPTH)

      const { ignored, isExcludedAsync } = nativeWatcher.mock.calls[0]?.[0] as {
        ignored: (watchPath: string) => boolean
        isExcludedAsync: (watchPath: string) => Promise<boolean>
      }

      // Chokidar asks about each directory before descending, so the subtree root is cut; the walk
      // upward must also reject a leaf path whose excluded ancestor was never surfaced.
      expect([
        ignored('/Users/demo/.cache'),
        ignored('/Users/demo/Library'),
        ignored('/Users/demo/Workspace/repo/node_modules')
      ]).toEqual([true, true, true])

      expect([
        ignored('/Users/demo/.cache/x'),
        ignored('/Users/demo/Library/x'),
        ignored('/Users/demo/Workspace/repo/node_modules/x')
      ]).toEqual([true, true, true])

      // Gradle/Android build output subtrees inside projects and .gradle caches are ignored
      // asynchronously without blocking the Electron main thread on fs.readdirSync, while
      // personal non-project `build/outputs` and `build/tmp` folders stay observable.
      expect(
        await Promise.all([
          isExcludedAsync(
            '/Users/demo/Workspace/android/sdk/vsing/build/test-results/testDebugUnitTest/TEST.xml'
          ),
          isExcludedAsync(
            '/Users/demo/Workspace/android/sdk/vsing/build/reports/tests/testDebugUnitTest/index.html'
          ),
          isExcludedAsync(
            '/Users/demo/Workspace/android/app/build/intermediates/compressed_assets/release/out/a.jar'
          ),
          isExcludedAsync('/Users/demo/Workspace/android/app/build/generated/source/r/R.java'),
          isExcludedAsync('/Users/demo/Workspace/android/app/build/tmp/compileJava/data.bin'),
          isExcludedAsync('/Users/demo/Workspace/android/app/build/outputs/apk/debug/app.apk'),
          isExcludedAsync('/Users/demo/Workspace/android/.gradle/8.7/fileHashes/fileHashes.bin')
        ])
      ).toEqual([true, true, true, true, true, true, true])

      // Personal `build` folders (including `outputs` and `tmp`) and ordinary project files stay observable.
      expect(
        await Promise.all([
          isExcludedAsync('/Users/demo/Workspace/Projects/file.txt'),
          isExcludedAsync('/Users/demo/Documents/build/note.txt'),
          isExcludedAsync('/Users/demo/Documents/build/2026/report.pdf'),
          isExcludedAsync('/Users/demo/Documents/build/outputs/invoice.pdf'),
          isExcludedAsync('/Users/demo/Documents/build/tmp/notes.txt')
        ])
      ).toEqual([false, false, false, false, false])

      // Synchronous fs.readdirSync must never run on the Electron main thread.
      expect(readdirSyncSpy).not.toHaveBeenCalled()
    } finally {
      readdirSyncSpy.mockRestore()
    }
  })

  it('caches project-marker verdicts for build/dist/out subtrees and respects home boundaries', () => {
    let now = 1_000
    const tree: Record<string, string[]> = {
      '/Users/demo': ['.git', 'Documents', 'Workspace'],
      '/Users/demo/Documents': ['build'],
      '/Users/demo/Workspace': ['android', 'monorepo'],
      '/Users/demo/Workspace/android': ['settings.gradle.kts', 'app'],
      '/Users/demo/Workspace/android/app': ['build.gradle', 'build', 'src'],
      '/Users/demo/Workspace/monorepo': ['package.json', 'packages'],
      '/Users/demo/Workspace/monorepo/packages': ['web'],
      '/Users/demo/Workspace/monorepo/packages/web': ['dist', 'src']
    }
    const readdirSync = vi.fn((directory: string) => {
      const entries = tree[directory]
      if (!entries) throw new Error(`ENOENT ${directory}`)
      return entries
    })
    const filter = new FileWatchPathExclusionFilter({
      readdirSync,
      now: () => now,
      ttlMs: 30_000
    })

    // Project build/dist subtrees are excluded (including custom report folders under build/).
    expect(filter.isExcluded('/Users/demo/Workspace/android/app/build/reports/custom.html')).toBe(
      true
    )
    expect(filter.isExcluded('/Users/demo/Workspace/android/app/build/classes/Main.class')).toBe(
      true
    )
    expect(filter.isExcluded('/Users/demo/Workspace/monorepo/packages/web/dist/chunk.js')).toBe(
      true
    )
    // Source files in the same projects remain observable.
    expect(filter.isExcluded('/Users/demo/Workspace/android/app/src/Main.kt')).toBe(false)
    expect(filter.isExcluded('/Users/demo/Workspace/monorepo/packages/web/src/index.ts')).toBe(
      false
    )

    // Repeated events under the same project hit the cache without extra readdirSync calls.
    const readsAfterWarmup = readdirSync.mock.calls.length
    for (let index = 0; index < 20; index += 1) {
      expect(
        filter.isExcluded(`/Users/demo/Workspace/android/app/build/classes/File${index}.class`)
      ).toBe(true)
    }
    expect(readdirSync).toHaveBeenCalledTimes(readsAfterWarmup)

    // Dotfiles `.git` in the home directory must never classify ~/Documents/build as a project.
    expect(filter.isExcluded('/Users/demo/Documents/build/note.txt')).toBe(false)
    expect(readdirSync).not.toHaveBeenCalledWith('/Users/demo')

    // Invalidating the directory (e.g. build.gradle deleted) re-evaluates immediately.
    tree['/Users/demo/Workspace/android'] = ['app']
    tree['/Users/demo/Workspace/android/app'] = ['build', 'src']
    filter.invalidateSubtree('/Users/demo/Workspace/android')
    expect(filter.isExcluded('/Users/demo/Workspace/android/app/build/reports/custom.html')).toBe(
      false
    )

    // Re-adding a project marker after TTL expires re-enables exclusion.
    tree['/Users/demo/Workspace/android/app'] = ['build.gradle', 'build', 'src']
    now += 31_000
    expect(filter.isExcluded('/Users/demo/Workspace/android/app/build/reports/custom.html')).toBe(
      true
    )

    // Personal build/outputs and build/tmp without project markers remain observable.
    expect(filter.isExcluded('/Users/demo/Documents/build/outputs/invoice.pdf')).toBe(false)
    expect(filter.isExcluded('/Users/demo/Documents/build/tmp/notes.txt')).toBe(false)

    // Retained known-project evidence keeps Gradle unlink bursts excluded when the project dir
    // itself vanishes during cleanup (ENOENT), even after subtree cache invalidation.
    delete tree['/Users/demo/Workspace/android/app']
    filter.invalidateSubtree('/Users/demo/Workspace/android')
    expect(filter.isExcluded('/Users/demo/Workspace/android/app/build/outputs/apk/app.apk')).toBe(
      true
    )

    // Explicit watch roots under build/generated stay exempt while nested project build outputs
    // below them remain excluded.
    tree['/Users/demo/Workspace/android/app'] = ['build.gradle', 'build']
    tree['/Users/demo/Workspace/android/app/build/generated/nested'] = ['build.gradle', 'build']
    const explicitRoot = '/Users/demo/Workspace/android/app/build/generated'
    expect(filter.isBuildOutputSubtreeExcludedBelowRoots(explicitRoot, [explicitRoot])).toBe(false)
    expect(
      filter.isBuildOutputSubtreeExcludedBelowRoots(`${explicitRoot}/source/R.java`, [explicitRoot])
    ).toBe(false)
    expect(
      filter.isBuildOutputSubtreeExcludedBelowRoots(
        `${explicitRoot}/nested/build/intermediates/classes.dex`,
        [explicitRoot]
      )
    ).toBe(true)
    expect(
      filter.isBuildOutputSubtreeExcludedBelowRoots(`${explicitRoot}/source/R.java`, [
        '/Users/demo/Workspace/android'
      ])
    ).toBe(true)
  })

  it('keeps shallow app watches on the existing backend', async () => {
    const watcher = new FileSystemWatcherModule()
    await watcher.addPath('/Applications', 1)
    expect(chokidarFseventsWatch).toHaveBeenCalledOnce()
    expect(nativeWatcher).not.toHaveBeenCalled()
    await watcher.onDestroy()
  })

  it('routes native subtree invalidation separately from permission recovery', async () => {
    const watcher = new FileSystemWatcherModule()
    await watcher.addPath('/Users/demo', FILE_SCAN_MAX_DEPTH)
    nativeHandlers.get('invalidate')?.({
      path: '/Users/demo/Documents/moved',
      rootPath: '/Users/demo',
      reason: 'directory-change'
    })
    expect(touchEventBus.emit).toHaveBeenCalledWith(
      TalexEvents.FILE_WATCH_SUBTREE_INVALIDATED,
      expect.objectContaining({ filePath: '/Users/demo/Documents/moved', rootPath: '/Users/demo' })
    )
    expect(touchEventBus.emit).not.toHaveBeenCalledWith(
      TalexEvents.FILE_WATCH_ROOT_RECOVERED,
      expect.anything()
    )
    await watcher.onDestroy()
    vi.mocked(touchEventBus.emit).mockClear()
    nativeHandlers.get('add')?.('/Users/demo/late.txt')
    expect(touchEventBus.emit).not.toHaveBeenCalled()
  })

  it('awaits native shutdown and refuses registration after destruction', async () => {
    const watcher = new FileSystemWatcherModule()
    await watcher.addPath('/Users/demo', FILE_SCAN_MAX_DEPTH)
    let release: () => void = () => undefined
    watcherClose.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve
      })
    )
    let destroyed = false
    const closing = watcher.onDestroy().then(() => {
      destroyed = true
    })
    await Promise.resolve()
    expect(destroyed).toBe(false)
    release()
    await closing
    await watcher.addPath('/Users/demo/other', FILE_SCAN_MAX_DEPTH)
    expect(watcherAdd).toHaveBeenCalledOnce()
  })

  it('closes the native streams on BEFORE_QUIT_STOP_WATCHERS and lets onDestroy join that close', async () => {
    const watcher = new FileSystemWatcherModule()
    await watcher.onInit()
    await watcher.addPath('/Users/demo', FILE_SCAN_MAX_DEPTH)
    const registration = vi
      .mocked(touchEventBus.on)
      .mock.calls.find(([event]) => event === TalexEvents.BEFORE_QUIT_STOP_WATCHERS)
    expect(registration).toBeTruthy()
    let release: () => void = () => undefined
    watcherClose.mockReturnValue(
      new Promise<void>((resolve) => {
        release = resolve
      })
    )

    const stopping = (registration![1] as () => Promise<void>)()
    const destroying = watcher.onDestroy()
    let destroyed = false
    void destroying.then(() => {
      destroyed = true
    })
    await Promise.resolve()
    expect(destroyed).toBe(false)
    release()
    await Promise.all([stopping, destroying])

    expect(watcherClose).toHaveBeenCalledOnce()
    expect(touchEventBus.off).toHaveBeenCalledWith(
      TalexEvents.BEFORE_QUIT_STOP_WATCHERS,
      expect.any(Function)
    )
    await watcher.addPath('/Users/demo/other', FILE_SCAN_MAX_DEPTH)
    expect(watcherAdd).toHaveBeenCalledOnce()
  })

  it('does not silently fall back to recursive traversal when native loading fails', async () => {
    const watcher = new FileSystemWatcherModule()
    watcherAdd.mockRejectedValueOnce(new Error('FSEVENTS_UNAVAILABLE'))
    await expect(watcher.addPath('/Users/demo', FILE_SCAN_MAX_DEPTH)).rejects.toThrow(
      'FSEVENTS_UNAVAILABLE'
    )
    expect(chokidarFseventsWatch).not.toHaveBeenCalled()
    await watcher.addPath('/Users/demo', FILE_SCAN_MAX_DEPTH)
    expect(watcherAdd).toHaveBeenCalledTimes(2)
    await watcher.onDestroy()
  })
})
