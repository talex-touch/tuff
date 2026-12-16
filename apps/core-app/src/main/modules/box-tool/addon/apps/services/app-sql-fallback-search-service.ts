import type { TuffQuery, TuffSearchResult } from '@talex-touch/utils/core-box'
import { startTiming } from '@talex-touch/utils'
import { TuffSearchResultBuilder } from '@talex-touch/utils/core-box'
import {
  buildSearchKeywordLookupTerms,
  collectSearchKeywordMatches,
  normalizeSearchText
} from '@talex-touch/utils/search'
import chalk from 'chalk'
import { and, eq, inArray, or } from 'drizzle-orm'
import { fileExtensions, files as filesSchema } from '../../../../../db/schema'
import type { DbUtils } from '../../../../../db/utils'
import type { SearchIndexService } from '../../../search-engine/search-index-service'
import { APP_IDENTIFIER_EXTENSION_KEYS } from '../app-index-metadata'
import { appProviderLog, logApp, logAppDuration } from '../app-provider-log'
import { finishAppSearch, type AppSearchFinishOptions } from '../app-search-pipeline'
import { LogStyle } from '../app-utils'
import type { DbAppRecord, DbAppWithExtensions } from './app-execute-authority'

export interface AppSqlFallbackSearchDeps {
  providerId: string
  dbUtils: DbUtils
  searchIndex: SearchIndexService
  fetchExtensionsForFiles: (files: DbAppRecord[]) => Promise<DbAppWithExtensions[]>
  finishOptions: AppSearchFinishOptions
}

export interface AppSqlFallbackSearchParams {
  query: TuffQuery
  rawText: string
  searchStart: number
  signal?: AbortSignal
}

/**
 * Build the FTS query string. Terms are cleaned with the shared charset rules
 * (non-Latin scripts survive instead of being deleted); the tokens are quoted
 * when SearchIndexService turns this string into an FTS5 MATCH expression.
 */
export function buildAppFtsQuery(terms: string[]): string {
  const tokens: string[] = []
  for (const term of terms) {
    const cleaned = normalizeSearchText(term)
    if (!cleaned) continue
    tokens.push(...cleaned.split(/\s+/))
  }

  if (tokens.length === 0) {
    return ''
  }

  const limitedTokens = tokens.slice(0, 5)
  return limitedTokens.join(' ')
}

/**
 * Fallback SQL + SearchIndexService recall path used when the in-memory app catalog is not ready
 * or disabled. Performs read-only precise, prefix, FTS5, n-gram, and subsequence recall before
 * handing candidate rows to `finishAppSearch`.
 */
export async function executeAppSqlFallbackSearch(
  deps: AppSqlFallbackSearchDeps,
  params: AppSqlFallbackSearchParams
): Promise<TuffSearchResult> {
  const { query, rawText, searchStart, signal } = params
  const db = deps.dbUtils.getDb()
  const normalizedQuery = rawText.normalize('NFC').toLowerCase()
  const baseTerms = normalizedQuery.split(/[\s/]+/).filter(Boolean)
  const terms = baseTerms.length > 0 ? baseTerms : [normalizedQuery]
  // Keywords are stored in cleaned form (and, for accented text, in a folded
  // twin), so every term is looked up as typed, cleaned and folded. The whole
  // cleaned query is looked up as a single keyword too, which is what reaches
  // spaced aliases like "vs code" and full titles.
  const cleanedQuery = normalizeSearchText(rawText)

  let preciseMatchedItemIds: Set<string> | null = null
  const shouldCheckPhrase = baseTerms.length > 1 || baseTerms.length === 0
  const preciseLookupTerms = buildSearchKeywordLookupTerms([
    ...terms,
    normalizedQuery,
    cleanedQuery
  ])
  const preciseSearchLimit = Math.max(200, preciseLookupTerms.length * 200)
  const preciseStart = startTiming()
  logApp(`Executing precise query: ${chalk.cyan(terms.join(', '))}`, LogStyle.info)

  const shouldLookupPrefix = normalizedQuery.length <= 5
  const prefixStart = startTiming()
  const ftsQuery = buildAppFtsQuery(terms)
  const ftsStart = startTiming()

  const [preciseResultMap, prefixResults, ftsMatches] = await Promise.all([
    deps.searchIndex.lookupByKeywords(
      deps.providerId,
      preciseLookupTerms,
      preciseSearchLimit,
      signal
    ),
    shouldLookupPrefix
      ? deps.searchIndex.lookupByKeywordPrefix(
          deps.providerId,
          cleanedQuery || normalizedQuery,
          200,
          signal
        )
      : Promise.resolve([]),
    ftsQuery ? deps.searchIndex.search(deps.providerId, ftsQuery, 150, signal) : Promise.resolve([])
  ])

  if (signal?.aborted) {
    return new TuffSearchResultBuilder(query).build()
  }

  const termMatches = terms.map((term) => collectSearchKeywordMatches(preciseResultMap, term))
  if (termMatches.length > 0) {
    preciseMatchedItemIds = termMatches.reduce<Set<string> | null>((accumulator, current) => {
      if (!accumulator) return current
      return new Set([...accumulator].filter((id) => current.has(id)))
    }, null)
  }
  logAppDuration(
    'PreciseLookup',
    preciseStart,
    {
      label: 'Precise term lookup',
      style: 'info',
      unit: 'ms',
      precision: 0,
      suffix: `with ${chalk.cyan(preciseMatchedItemIds?.size ?? 0)} result(s)`
    },
    { logger: (message) => appProviderLog.debug(message) }
  )

  if (shouldCheckPhrase) {
    const phraseStart = startTiming()
    const phraseSet = collectSearchKeywordMatches(preciseResultMap, normalizedQuery)

    if (phraseSet.size > 0) {
      preciseMatchedItemIds = preciseMatchedItemIds
        ? new Set([...preciseMatchedItemIds, ...phraseSet])
        : phraseSet
    }
    logAppDuration(
      'PhraseLookup',
      phraseStart,
      {
        label: 'Phrase lookup',
        style: 'info',
        unit: 'ms',
        precision: 0,
        suffix: `with ${chalk.cyan(preciseMatchedItemIds?.size ?? 0)} accumulated result(s)`
      },
      { logger: (message) => appProviderLog.debug(message) }
    )
  }

  // Prefix recall for short queries (e.g. "f" -> "feishu", "wind" -> "windsurf")
  // Precise lookup uses exact match which misses prefix relationships
  if (shouldLookupPrefix) {
    if (prefixResults.length > 0) {
      const prefixSet = new Set(prefixResults.map((r) => r.itemId))
      preciseMatchedItemIds = preciseMatchedItemIds
        ? new Set([...preciseMatchedItemIds, ...prefixSet])
        : prefixSet
    }
    logAppDuration(
      'PrefixLookup',
      prefixStart,
      {
        label: 'Prefix keyword lookup',
        style: 'info',
        unit: 'ms',
        precision: 0,
        suffix: `with ${chalk.cyan(prefixResults.length)} prefix match(es)`
      },
      { logger: (message) => appProviderLog.debug(message) }
    )
  }

  if (ftsQuery) {
    logAppDuration(
      'FTSSearch',
      ftsStart,
      {
        label: 'FTS search',
        style: 'info',
        unit: 'ms',
        precision: 0,
        suffix: `(${chalk.cyan(ftsQuery)}) returned ${chalk.cyan(ftsMatches.length)} matches`
      },
      { logger: (message) => appProviderLog.debug(message) }
    )
  }

  const preciseCandidates = preciseMatchedItemIds ? Array.from(preciseMatchedItemIds) : []
  const maxCandidateCount = 120
  const candidateIds = new Set<string>(preciseCandidates)

  for (const match of ftsMatches) {
    if (candidateIds.size >= maxCandidateCount) break
    candidateIds.add(match.itemId)
  }

  // N-gram fuzzy recall: when FTS + precise results are insufficient,
  // use n-gram overlap to find candidates that may have typos (e.g. "aplpe" -> "apple")
  const NGRAM_RECALL_THRESHOLD = 5
  if (candidateIds.size < NGRAM_RECALL_THRESHOLD && normalizedQuery.length >= 3) {
    const ngramStart = startTiming()
    const ngramCandidates = await deps.searchIndex.lookupByNgrams(
      deps.providerId,
      normalizedQuery,
      30,
      signal
    )
    if (signal?.aborted) {
      return new TuffSearchResultBuilder(query).build()
    }

    for (const candidate of ngramCandidates) {
      if (candidateIds.size >= maxCandidateCount) break
      candidateIds.add(candidate.itemId)
    }

    logAppDuration(
      'NgramRecall',
      ngramStart,
      {
        label: 'N-gram fuzzy recall',
        style: 'info',
        unit: 'ms',
        precision: 0,
        suffix: `recalled ${chalk.cyan(ngramCandidates.length)} candidates`
      },
      { logger: (message) => appProviderLog.debug(message) }
    )
  }

  // Subsequence recall: "nte" -> "netease", "wc" -> "chatapp"
  // Catches cases where query chars appear in order but not contiguously
  const SUBSEQ_RECALL_THRESHOLD = 5
  if (candidateIds.size < SUBSEQ_RECALL_THRESHOLD && normalizedQuery.length >= 2) {
    const subseqStart = startTiming()
    const subseqResults = await deps.searchIndex.lookupBySubsequence(
      deps.providerId,
      normalizedQuery,
      50,
      undefined,
      signal
    )
    if (signal?.aborted) {
      return new TuffSearchResultBuilder(query).build()
    }

    for (const result of subseqResults) {
      if (candidateIds.size >= maxCandidateCount) break
      candidateIds.add(result.itemId)
    }

    logAppDuration(
      'SubseqRecall',
      subseqStart,
      {
        label: 'Subsequence recall',
        style: 'info',
        unit: 'ms',
        precision: 0,
        suffix: `recalled ${chalk.cyan(subseqResults.length)} candidates`
      },
      { logger: (message) => appProviderLog.debug(message) }
    )
  }

  if (candidateIds.size === 0) {
    logApp('No candidates found for query, returning empty result', LogStyle.info)
    return new TuffSearchResultBuilder(query).build()
  }

  const candidateList = Array.from(candidateIds)
  const fetchStart = startTiming()
  const subquery = db
    .select({ fileId: fileExtensions.fileId })
    .from(fileExtensions)
    .where(
      and(
        inArray(fileExtensions.key, [...APP_IDENTIFIER_EXTENSION_KEYS]),
        inArray(fileExtensions.value, candidateList)
      )
    )

  const files = await db
    .select()
    .from(filesSchema)
    .where(
      and(
        eq(filesSchema.type, 'app'),
        or(inArray(filesSchema.path, candidateList), inArray(filesSchema.id, subquery))
      )
    )

  if (signal?.aborted) {
    return new TuffSearchResultBuilder(query).build()
  }
  logAppDuration(
    'LoadCandidates',
    fetchStart,
    {
      label: `Loaded ${chalk.cyan(files.length)} candidate app rows`,
      style: 'info',
      unit: 'ms',
      precision: 0
    },
    { logger: (message) => appProviderLog.debug(message) }
  )

  if (files.length === 0) {
    logApp('Candidate mapping returned no rows, search result empty', LogStyle.warning)
    return new TuffSearchResultBuilder(query).build()
  }

  const appsWithExtensions = await deps.fetchExtensionsForFiles(files)
  if (signal?.aborted) {
    return new TuffSearchResultBuilder(query).build()
  }
  const isFuzzySearch = !preciseMatchedItemIds || preciseMatchedItemIds.size === 0
  return await finishAppSearch(
    {
      query,
      rawText,
      searchStart,
      signal,
      appsWithExtensions,
      isFuzzySearch,
      recallSummary: `precise=${chalk.cyan(preciseMatchedItemIds?.size ?? 0)}, fts=${chalk.cyan(
        ftsMatches.length
      )}`
    },
    deps.finishOptions
  )
}
