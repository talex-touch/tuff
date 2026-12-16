import { TuffInputType, type TuffQuery } from '@talex-touch/utils/core-box'
import { describe, expect, it, vi } from 'vitest'
import type { DbUtils } from '../../../../../db/utils'
import type { SearchIndexService } from '../../../search-engine/search-index-service'
import type { DbAppRecord, DbAppWithExtensions } from './app-execute-authority'
import { buildAppFtsQuery, executeAppSqlFallbackSearch } from './app-sql-fallback-search-service'

function createQuery(text: string): TuffQuery {
  return {
    text,
    inputs: [{ type: TuffInputType.Text, content: text }]
  }
}

describe('app-sql-fallback-search-service', () => {
  it('cleans and caps FTS tokens to at most 5 terms while preserving CJK text', () => {
    expect(buildAppFtsQuery(['Visual', 'Studio', 'Code', 'Insiders', 'Beta', 'Extra'])).toBe(
      'visual studio code insiders beta'
    )
    expect(buildAppFtsQuery(['微信', '!!!', '聊天'])).toBe('微信 聊天')
    expect(buildAppFtsQuery(['   ', '---'])).toBe('')
  })

  it('recalls via precise + prefix + FTS + ngram + subsequence and returns built results', async () => {
    const dbRow: DbAppRecord = {
      id: 42,
      path: '/Applications/Calculator.app',
      name: 'Calculator',
      displayName: 'Calculator',
      extension: '.app',
      size: 0,
      mtime: new Date('2026-01-01T00:00:00.000Z'),
      ctime: new Date('2026-01-01T00:00:00.000Z'),
      lastIndexedAt: new Date('2026-01-01T00:00:00.000Z'),
      isDir: false,
      type: 'app',
      content: null,
      embeddingStatus: 'none'
    }

    const selectCalls: unknown[] = []
    const db = {
      select: vi.fn(() => ({
        from: vi.fn(() => ({
          where: vi.fn(() => {
            selectCalls.push(true)
            // First select is subquery builder, second is files query
            return selectCalls.length === 1 ? { __subquery: true } : Promise.resolve([dbRow])
          })
        }))
      }))
    }

    const dbUtils = {
      getDb: () => db
    } as unknown as DbUtils

    const searchIndex = {
      lookupByKeywords: vi.fn(async () => new Map<string, Set<string>>()),
      lookupByKeywordPrefix: vi.fn(async () => [{ itemId: 'com.apple.calculator' }]),
      search: vi.fn(async () => []),
      lookupByNgrams: vi.fn(async () => []),
      lookupBySubsequence: vi.fn(async () => [])
    } as unknown as SearchIndexService

    const fetchExtensionsForFiles = vi.fn(
      async (files: DbAppRecord[]): Promise<DbAppWithExtensions[]> =>
        files.map((file) => ({
          ...file,
          extensions: {
            bundleId: 'com.apple.calculator',
            appIdentity: 'com.apple.calculator'
          }
        }))
    )

    const result = await executeAppSqlFallbackSearch(
      {
        providerId: 'app-provider',
        dbUtils,
        searchIndex,
        fetchExtensionsForFiles,
        finishOptions: {
          hideNoisySystemApps: false,
          resolveAliases: () => []
        }
      },
      {
        query: createQuery('calc'),
        rawText: 'calc',
        searchStart: performance.now()
      }
    )

    expect(searchIndex.lookupByKeywordPrefix).toHaveBeenCalledWith(
      'app-provider',
      'calc',
      200,
      undefined
    )
    expect(searchIndex.lookupByNgrams).toHaveBeenCalledTimes(1)
    expect(searchIndex.lookupBySubsequence).toHaveBeenCalledTimes(1)
    expect(fetchExtensionsForFiles).toHaveBeenCalledWith([dbRow])
    expect(result.items).toHaveLength(1)
    expect(result.items[0].render?.basic?.title).toBe('Calculator')
  })

  it('returns an empty result immediately when aborted after initial index lookups', async () => {
    const controller = new AbortController()
    const dbUtils = {
      getDb: vi.fn(() => ({ select: vi.fn() }))
    } as unknown as DbUtils
    const searchIndex = {
      lookupByKeywords: vi.fn(async () => {
        controller.abort()
        return new Map<string, Set<string>>()
      }),
      lookupByKeywordPrefix: vi.fn(async () => []),
      search: vi.fn(async () => []),
      lookupByNgrams: vi.fn(async () => []),
      lookupBySubsequence: vi.fn(async () => [])
    } as unknown as SearchIndexService

    const result = await executeAppSqlFallbackSearch(
      {
        providerId: 'app-provider',
        dbUtils,
        searchIndex,
        fetchExtensionsForFiles: vi.fn(async () => []),
        finishOptions: {
          hideNoisySystemApps: false,
          resolveAliases: () => []
        }
      },
      {
        query: createQuery('aborted'),
        rawText: 'aborted',
        searchStart: performance.now(),
        signal: controller.signal
      }
    )

    expect(result.items).toEqual([])
    expect(searchIndex.lookupByNgrams).not.toHaveBeenCalled()
  })
})
