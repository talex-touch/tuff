/**
 * Unit tests for `file-recommendation-bridge.ts` (registry) and
 * `file-provider-recommendation-bridge-impl.ts` (implementation).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  registerFileRecommendationBridge,
  getFileRecommendationBridge,
  type FileRecommendationBridge
} from './file-recommendation-bridge'

// ---------------------------------------------------------------------------
// Registry tests
// ---------------------------------------------------------------------------

describe('FileRecommendationBridge registry', () => {
  it('returns null before any registration', () => {
    expect(getFileRecommendationBridge()).toBeNull()
  })

  it('returns the registered bridge', () => {
    const bridge = {} as FileRecommendationBridge
    const dispose = registerFileRecommendationBridge(bridge)
    expect(getFileRecommendationBridge()).toBe(bridge)
    dispose()
  })

  it('returns null after disposal', () => {
    const bridge = {} as FileRecommendationBridge
    const dispose = registerFileRecommendationBridge(bridge)
    dispose()
    expect(getFileRecommendationBridge()).toBeNull()
  })

  it('latest registration wins (second replaces first)', () => {
    const bridgeA = { id: 'A' } as unknown as FileRecommendationBridge
    const bridgeB = { id: 'B' } as unknown as FileRecommendationBridge
    const disposeA = registerFileRecommendationBridge(bridgeA)
    const disposeB = registerFileRecommendationBridge(bridgeB)
    expect(getFileRecommendationBridge()).toBe(bridgeB)
    disposeA() // No-op: A is no longer active
    expect(getFileRecommendationBridge()).toBe(bridgeB)
    disposeB()
    expect(getFileRecommendationBridge()).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// Implementation tests (FileRecommendationBridgeImpl)
// ---------------------------------------------------------------------------

// We use a mock of fs/promises to avoid real filesystem access.
vi.mock('node:fs/promises', () => ({
  default: {
    lstat: vi.fn(),
    realpath: vi.fn(async (p: string) => p)
  }
}))

import type { Stats } from 'node:fs'
import fs from 'node:fs/promises'
import { FileRecommendationBridgeImpl } from './services/file-provider-recommendation-bridge-impl'

function makeDeps(
  overrides: Partial<ConstructorParameters<typeof FileRecommendationBridgeImpl>[0]> = {}
): ConstructorParameters<typeof FileRecommendationBridgeImpl>[0] {
  return {
    getNativeIndexService: () => null,
    getEmbeddingService: () => null,
    getDbUtils: () => null,
    isPathAdmitted: () => true,
    normalizePath: (p) => p,
    logWarn: vi.fn(),
    ...overrides
  }
}

describe('FileRecommendationBridgeImpl.lookupFilesByPaths', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('returns empty map for empty input', async () => {
    const impl = new FileRecommendationBridgeImpl(makeDeps())
    const result = await impl.lookupFilesByPaths([])
    expect(result.size).toBe(0)
  })

  it('resolves paths that pass lstat', async () => {
    const statMock = vi.mocked(fs.lstat)
    statMock.mockResolvedValue({
      isSymbolicLink: () => false,
      isDirectory: () => false,
      size: 1234,
      mtime: new Date('2024-01-01'),
      birthtime: new Date('2024-01-01'),
      ctime: new Date('2024-01-01')
    } as unknown as Stats)

    const impl = new FileRecommendationBridgeImpl(makeDeps())
    const result = await impl.lookupFilesByPaths(['/foo/bar.ts'])
    expect(result.size).toBe(1)
    const record = result.get('/foo/bar.ts')!
    expect(record.name).toBe('bar.ts')
    expect(record.extension).toBe('ts')
    expect(record.size).toBe(1234)
    expect(record.isDir).toBe(false)
  })

  it('excludes paths rejected by isPathAdmitted', async () => {
    const statMock = vi.mocked(fs.lstat)
    statMock.mockResolvedValue({
      isSymbolicLink: () => false,
      isDirectory: () => false,
      size: 0,
      mtime: new Date(),
      birthtime: new Date(),
      ctime: new Date()
    } as unknown as Stats)

    const impl = new FileRecommendationBridgeImpl(makeDeps({ isPathAdmitted: () => false }))
    const result = await impl.lookupFilesByPaths(['/foo/bar.ts'])
    expect(result.size).toBe(0)
  })

  it('excludes symbolic links', async () => {
    const statMock = vi.mocked(fs.lstat)
    statMock.mockResolvedValue({
      isSymbolicLink: () => true,
      isDirectory: () => false,
      size: 0,
      mtime: new Date(),
      birthtime: new Date(),
      ctime: new Date()
    } as unknown as Stats)

    const impl = new FileRecommendationBridgeImpl(makeDeps())
    const result = await impl.lookupFilesByPaths(['/foo/symlink.ts'])
    expect(result.size).toBe(0)
  })

  it('handles lstat ENOENT gracefully (skips the path)', async () => {
    const statMock = vi.mocked(fs.lstat)
    statMock.mockRejectedValue(Object.assign(new Error('ENOENT'), { code: 'ENOENT' }))

    const impl = new FileRecommendationBridgeImpl(makeDeps())
    const result = await impl.lookupFilesByPaths(['/does/not/exist.ts'])
    expect(result.size).toBe(0)
  })

  it('preserves real casing under case-folding normalizePath and heals legacy lowercased lookup paths via realpath', async () => {
    const realPath = '/Users/DevUser/Pictures/PixPinAutoSave/PixPin_2026.png'
    const lowerPath = realPath.toLowerCase()
    vi.mocked(fs.lstat).mockResolvedValue({
      isSymbolicLink: () => false,
      isDirectory: () => false,
      isFile: () => true,
      size: 102_859,
      mtime: new Date('2026-12-19T13:12:56.000Z'),
      birthtime: new Date('2026-12-19T13:12:56.000Z'),
      ctime: new Date('2026-12-19T13:12:56.000Z')
    } as unknown as Stats)
    vi.mocked(fs.realpath).mockResolvedValue(realPath)

    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        normalizePath: (p) => p.toLowerCase()
      })
    )

    const result = await impl.lookupFilesByPaths([lowerPath])
    expect(result.get(lowerPath)?.path).toBe(realPath)
    expect(result.get(realPath)?.path).toBe(realPath)
    expect(result.get(lowerPath)?.name).toBe('PixPin_2026.png')
  })
})

describe('FileRecommendationBridgeImpl.listRecentFiles', () => {
  beforeEach(() => {
    vi.resetAllMocks()
  })

  it('returns empty for limit 0', async () => {
    const impl = new FileRecommendationBridgeImpl(makeDeps())
    const result = await impl.listRecentFiles({ limit: 0 })
    expect(result).toHaveLength(0)
  })

  it('returns empty when no native service and no db', async () => {
    const impl = new FileRecommendationBridgeImpl(makeDeps())
    const result = await impl.listRecentFiles({ limit: 5 })
    expect(result).toHaveLength(0)
  })

  it('queries DB when available and native arena is absent', async () => {
    const getRecentlyCreatedFiles = vi
      .fn()
      .mockResolvedValue([
        { path: '/home/user/file.txt', size: 100, isDir: false, ctime: new Date('2024-06-01') }
      ])
    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        getDbUtils: () => ({ getRecentlyCreatedFiles }) as never
      })
    )
    const result = await impl.listRecentFiles({ limit: 5 })
    expect(result).toHaveLength(1)
    expect(result[0].path).toBe('/home/user/file.txt')
    expect(result[0].name).toBe('file.txt')
    expect(result[0].extension).toBe('txt')
  })

  it('lists fresh PNGs via typed native arena ordered by full-precision birthtime desc', async () => {
    const baseMs = 1_765_000_000_000
    const statMock = vi.mocked(fs.lstat)
    const statsByPath: Record<string, Partial<Stats>> = {
      '/Users/x/Desktop/older.png': {
        isSymbolicLink: () => false,
        isDirectory: () => false,
        isFile: () => true,
        size: 12_000,
        mtime: new Date(baseMs - 1_000),
        birthtime: new Date(baseMs - 5_000),
        ctime: new Date(baseMs - 1_000)
      },
      '/Users/x/Desktop/newer.png': {
        isSymbolicLink: () => false,
        isDirectory: () => false,
        isFile: () => true,
        size: 24_000,
        mtime: new Date(baseMs - 1_000),
        birthtime: new Date(baseMs - 500),
        ctime: new Date(baseMs - 500)
      }
    }
    statMock.mockImplementation(async (p) => statsByPath[String(p)] as Stats)

    const listRecentArenaFiles = vi.fn(async () => [
      { path: '/Users/x/Desktop/older.png', mtimeSec: Math.floor((baseMs - 1_000) / 1000) },
      { path: '/Users/x/Desktop/newer.png', mtimeSec: Math.floor((baseMs - 1_000) / 1000) }
    ])
    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        getNativeIndexService: () => ({ isReady: () => true, listRecentArenaFiles }) as never
      })
    )

    const result = await impl.listRecentFiles({ limit: 4, createdAfterMs: baseMs - 60_000 })
    expect(listRecentArenaFiles).toHaveBeenCalledTimes(1)
    expect(result.map((r) => r.path)).toEqual([
      '/Users/x/Desktop/newer.png',
      '/Users/x/Desktop/older.png'
    ])
    expect(result[0]).toMatchObject({ extension: 'png', size: 24_000, isDir: false })
  })

  it('falls back to stat.ctime when birthtime is epoch zero', async () => {
    const baseMs = 1_765_000_000_000
    vi.mocked(fs.lstat).mockResolvedValue({
      isSymbolicLink: () => false,
      isDirectory: () => false,
      isFile: () => true,
      size: 512,
      mtime: new Date(baseMs - 2_000),
      birthtime: new Date(0),
      ctime: new Date(baseMs - 1_000)
    } as unknown as Stats)

    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        getNativeIndexService: () =>
          ({
            isReady: () => true,
            listRecentArenaFiles: async () => [
              {
                path: '/Users/x/Desktop/no-birth.png',
                mtimeSec: Math.floor((baseMs - 2_000) / 1000)
              }
            ]
          }) as never
      })
    )

    const result = await impl.listRecentFiles({ limit: 4, createdAfterMs: baseMs - 60_000 })
    expect(result).toHaveLength(1)
    expect(result[0]?.ctime.getTime()).toBe(baseMs - 1_000)
  })

  it('applies 1-second floor tolerance to arena mtimeSec and enforces exact modifiedAfterMs after lstat', async () => {
    const createdAfterMs = 1_765_000_000_500 // 500ms past integer second 1_765_000_000
    const withinFloorSec = Math.floor(createdAfterMs / 1000) // epochMs = ...000 (500ms below cutoff)
    const outsideFloorSec = withinFloorSec - 1 // epochMs = ...999_000 (1500ms below cutoff)

    vi.mocked(fs.lstat).mockImplementation(async (p) => {
      const filePath = String(p)
      // File that passed arena's 1s floor tolerance, but whose exact stat.mtime is < modifiedAfterMs.
      const mtimeMs = filePath.endsWith('stale-mtime.png')
        ? createdAfterMs - 200
        : createdAfterMs + 100
      return {
        isSymbolicLink: () => false,
        isDirectory: () => false,
        isFile: () => true,
        size: 1024,
        mtime: new Date(mtimeMs),
        birthtime: new Date(createdAfterMs + 100),
        ctime: new Date(createdAfterMs + 100)
      } as unknown as Stats
    })

    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        getNativeIndexService: () =>
          ({
            isReady: () => true,
            listRecentArenaFiles: async () => [
              { path: '/Users/x/Desktop/boundary-keep.png', mtimeSec: withinFloorSec },
              { path: '/Users/x/Desktop/stale-mtime.png', mtimeSec: withinFloorSec },
              { path: '/Users/x/Desktop/boundary-drop.png', mtimeSec: outsideFloorSec }
            ]
          }) as never
      })
    )

    const result = await impl.listRecentFiles({
      limit: 4,
      createdAfterMs,
      modifiedAfterMs: createdAfterMs
    })
    expect(result.map((r) => r.path)).toEqual(['/Users/x/Desktop/boundary-keep.png'])
    expect(vi.mocked(fs.lstat)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fs.lstat)).toHaveBeenCalledWith('/Users/x/Desktop/boundary-keep.png')
    expect(vi.mocked(fs.lstat)).toHaveBeenCalledWith('/Users/x/Desktop/stale-mtime.png')
  })

  it('pre-filters rejected paths before fs.lstat, bounds lstat pool size, and skips symlinks/non-files/ENOENT', async () => {
    const baseMs = 1_765_000_000_000
    const mtimeSec = Math.floor(baseMs / 1000)
    const statMock = vi.mocked(fs.lstat)
    statMock.mockImplementation(async (p) => {
      const filePath = String(p)
      if (filePath.endsWith('missing.png')) {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      }
      if (filePath.endsWith('link.png')) {
        return {
          isSymbolicLink: () => true,
          isDirectory: () => false,
          isFile: () => false,
          size: 100,
          mtime: new Date(baseMs),
          birthtime: new Date(baseMs),
          ctime: new Date(baseMs)
        } as unknown as Stats
      }
      if (filePath.endsWith('fifo.png')) {
        return {
          isSymbolicLink: () => false,
          isDirectory: () => false,
          isFile: () => false,
          size: 100,
          mtime: new Date(baseMs),
          birthtime: new Date(baseMs),
          ctime: new Date(baseMs)
        } as unknown as Stats
      }
      const isGood = filePath.endsWith('good-1.png') || filePath.endsWith('good-2.png')
      return {
        isSymbolicLink: () => false,
        isDirectory: () => false,
        isFile: () => true,
        size: 2048,
        mtime: new Date(isGood ? baseMs : baseMs - 10_000),
        birthtime: new Date(isGood ? baseMs : baseMs - 10_000),
        ctime: new Date(isGood ? baseMs : baseMs - 10_000)
      } as unknown as Stats
    })

    const trailingFiles = Array.from({ length: 80 }, (_, i) => ({
      path: `/Users/x/Desktop/trailing-${i}.png`,
      mtimeSec: mtimeSec - 10 - i
    }))
    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        getNativeIndexService: () =>
          ({
            isReady: () => true,
            listRecentArenaFiles: async () => [
              { path: '/Users/x/Desktop/debug.log', mtimeSec },
              { path: '/Users/x/project/dist/bundle.js', mtimeSec },
              { path: '/Users/x/Desktop/missing.png', mtimeSec },
              { path: '/Users/x/Desktop/link.png', mtimeSec },
              { path: '/Users/x/Desktop/fifo.png', mtimeSec },
              { path: '/Users/x/Desktop/good-1.png', mtimeSec },
              { path: '/Users/x/Desktop/good-2.png', mtimeSec },
              ...trailingFiles
            ]
          }) as never
      })
    )

    const result = await impl.listRecentFiles({
      limit: 2,
      createdAfterMs: baseMs - 60_000,
      acceptPath: (p) => !p.endsWith('.log') && !p.includes('/dist/')
    })

    expect(result).toHaveLength(2)
    expect(result.map((r) => r.path)).toEqual([
      '/Users/x/Desktop/good-1.png',
      '/Users/x/Desktop/good-2.png'
    ])
    const statPaths = statMock.mock.calls.map((call) => String(call[0]))
    expect(statPaths).not.toContain('/Users/x/Desktop/debug.log')
    expect(statPaths).not.toContain('/Users/x/project/dist/bundle.js')
    // Pool cap (`Math.max(limit * 4, 64)`) bounds lstat work so trailing overflow is skipped.
    expect(statPaths.length).toBeLessThanOrEqual(64)
    expect(statPaths).not.toContain('/Users/x/Desktop/trailing-79.png')
  })

  it('inspects the full bounded lstat pool so recently modified older files do not hide a newly created screenshot', async () => {
    const baseMs = 1_765_000_000_000
    const DAY_MS = 24 * 60 * 60 * 1000
    const mtimeSec = Math.floor(baseMs / 1000)

    const yesterdayModifiedFiles = Array.from({ length: 20 }, (_, i) => ({
      path: `/Users/x/Documents/edited-${i}.md`,
      mtimeSec // modified right now, but created 24h ago
    }))
    const freshShotPath = '/Users/x/Desktop/Screenshot-5s.png'

    vi.mocked(fs.lstat).mockImplementation(async (p) => {
      const filePath = String(p)
      const isFreshShot = filePath === freshShotPath
      return {
        isSymbolicLink: () => false,
        isDirectory: () => false,
        isFile: () => true,
        size: isFreshShot ? 32_768 : 2_048,
        mtime: new Date(isFreshShot ? baseMs - 5_000 : baseMs - 1_000),
        birthtime: new Date(isFreshShot ? baseMs - 5_000 : baseMs - DAY_MS),
        ctime: new Date(isFreshShot ? baseMs - 5_000 : baseMs - DAY_MS)
      } as unknown as Stats
    })

    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        getNativeIndexService: () =>
          ({
            isReady: () => true,
            listRecentArenaFiles: async () => [
              ...yesterdayModifiedFiles,
              { path: freshShotPath, mtimeSec: mtimeSec - 5 }
            ]
          }) as never
      })
    )

    const result = await impl.listRecentFiles({
      limit: 2,
      createdAfterMs: baseMs - 7 * DAY_MS,
      modifiedAfterMs: baseMs - 7 * DAY_MS
    })

    expect(result).toHaveLength(2)
    expect(result[0]?.path).toBe(freshShotPath)
  })

  it('surfaces live FSEvents-observed downloads with old server mtime even under modifiedAfterMs while gating static old-mtime arena files', async () => {
    const baseMs = 1_765_000_000_000
    const oldServerMtime = new Date(baseMs - 90 * 24 * 60 * 60 * 1000)
    const freshDownloadPath = '/Users/DevUser/Downloads/Archive_2026.zip'
    const staticOldCorpusPath = '/Users/DevUser/Documents/Historical_Plan.xlsx'

    vi.mocked(fs.lstat).mockResolvedValue({
      isSymbolicLink: () => false,
      isDirectory: () => false,
      isFile: () => true,
      size: 8_192,
      mtime: oldServerMtime,
      birthtime: new Date(baseMs - 2_000),
      ctime: new Date(baseMs - 2_000)
    } as unknown as Stats)
    vi.mocked(fs.realpath).mockImplementation(async (p) => String(p))

    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        normalizePath: (p) => p.toLowerCase(),
        getNativeIndexService: () =>
          ({
            isReady: () => true,
            getRecentObservedFiles: () => [
              {
                path: freshDownloadPath,
                name: 'Archive_2026.zip',
                extension: 'zip',
                size: 8_192,
                mtimeMs: oldServerMtime.getTime(),
                ctimeMs: baseMs - 2_000,
                observedAtMs: baseMs - 1_000
              }
            ],
            listRecentArenaFiles: async () => [
              {
                path: staticOldCorpusPath,
                mtimeSec: Math.floor(oldServerMtime.getTime() / 1000),
                isDir: false
              }
            ]
          }) as never
      })
    )

    const cutoffMs = baseMs - 7 * 24 * 60 * 60 * 1000
    const result = await impl.listRecentFiles({
      limit: 4,
      createdAfterMs: cutoffMs,
      modifiedAfterMs: cutoffMs
    })

    expect(result).toHaveLength(1)
    expect(result[0]?.path).toBe(freshDownloadPath)
    expect(result[0]?.name).toBe('Archive_2026.zip')
  })

  it('reserves bounded stat-pool capacity for Arena candidates even when 64 observed files are present', async () => {
    const baseMs = 1_765_000_000_000
    const cutoffMs = baseMs - 7 * 24 * 60 * 60 * 1000
    const arenaScreenshot = '/Users/DevUser/Pictures/SubtreeReconciledShot.png'

    const observedFiles = Array.from({ length: 64 }, (_, idx) => ({
      path: `/Users/DevUser/Downloads/batch-${idx}.pdf`,
      name: `batch-${idx}.pdf`,
      extension: 'pdf',
      size: 1024,
      mtimeMs: baseMs - (idx + 10) * 60_000,
      ctimeMs: baseMs - (idx + 10) * 60_000,
      observedAtMs: baseMs - (idx + 10) * 60_000
    }))

    vi.mocked(fs.lstat).mockImplementation(async (p) => {
      const target = String(p)
      const createdAt =
        target === arenaScreenshot ? new Date(baseMs - 1_000) : new Date(baseMs - 600_000)
      return {
        isSymbolicLink: () => false,
        isDirectory: () => false,
        isFile: () => true,
        size: 4096,
        mtime: createdAt,
        birthtime: createdAt,
        ctime: createdAt
      } as unknown as Stats
    })
    vi.mocked(fs.realpath).mockImplementation(async (p) => String(p))

    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        normalizePath: (p) => p.toLowerCase(),
        getNativeIndexService: () =>
          ({
            isReady: () => true,
            getRecentObservedFiles: () => observedFiles,
            listRecentArenaFiles: async () => [
              {
                path: arenaScreenshot,
                mtimeSec: Math.floor((baseMs - 1_000) / 1000),
                isDir: false
              }
            ]
          }) as never
      })
    )

    const result = await impl.listRecentFiles({
      limit: 10,
      createdAfterMs: cutoffMs,
      modifiedAfterMs: cutoffMs
    })

    expect(result[0]?.path).toBe(arenaScreenshot)
  })
})

describe('FileRecommendationBridgeImpl.recallSemanticFiles', () => {
  it('returns empty when embedding service is null', async () => {
    const impl = new FileRecommendationBridgeImpl(makeDeps({ getEmbeddingService: () => null }))
    const result = await impl.recallSemanticFiles('invoice', { limit: 10 })
    expect(result).toHaveLength(0)
  })

  it('returns empty for empty query', async () => {
    const semanticSearch = vi.fn()
    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        getEmbeddingService: () => ({ semanticSearch }) as never
      })
    )
    const result = await impl.recallSemanticFiles('  ', { limit: 10 })
    expect(result).toHaveLength(0)
    expect(semanticSearch).not.toHaveBeenCalled()
  })

  it('filters results below minScore', async () => {
    const semanticSearch = vi.fn().mockResolvedValue([
      { sourceId: '1', score: 0.9, contentHash: 'abc' },
      { sourceId: '2', score: 0.1, contentHash: null }
    ])
    // No DB → no path resolution → empty hits (but filtering still happens)
    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        getEmbeddingService: () => ({ semanticSearch }) as never,
        getDbUtils: () => null
      })
    )
    const result = await impl.recallSemanticFiles('report', { limit: 10, minScore: 0.5 })
    expect(result).toHaveLength(0) // DB is null, so no paths resolved
    // But check semanticSearch was called
    expect(semanticSearch).toHaveBeenCalledWith('report', 10, undefined)
  })

  it('respects AbortSignal', async () => {
    const semanticSearch = vi.fn()
    const impl = new FileRecommendationBridgeImpl(
      makeDeps({
        getEmbeddingService: () => ({ semanticSearch }) as never
      })
    )
    const controller = new AbortController()
    controller.abort()
    const result = await impl.recallSemanticFiles('report', {
      limit: 10,
      signal: controller.signal
    })
    expect(result).toHaveLength(0)
    expect(semanticSearch).not.toHaveBeenCalled()
  })
})
