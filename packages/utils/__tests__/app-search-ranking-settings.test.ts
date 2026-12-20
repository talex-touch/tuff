import { describe, expect, it } from 'vitest'
import {
  appSettingOriginData,
  DEFAULT_APP_SEARCH_RANKING_SETTINGS,
  MAX_APP_SEARCH_RANKING_PERSONAS,
  normalizeAppSearchRankingPersonas,
  normalizeAppSearchRankingRegion,
  normalizeAppSearchRankingSettings,
} from '../common/storage/entity/app-settings'
import { APP_REGION_BUCKETS, USER_PERSONA_IDS } from '../search/app-catalog/types'
import { SearchRankingEvents, TuffEvents } from '../transport/events'

describe('app search ranking settings', () => {
  it('exposes safe defaults in DEFAULT_APP_SEARCH_RANKING_SETTINGS and appSettingOriginData', () => {
    expect(MAX_APP_SEARCH_RANKING_PERSONAS).toBe(2)
    expect(DEFAULT_APP_SEARCH_RANKING_SETTINGS).toEqual({
      priorEnabled: true,
      region: 'auto',
      personas: [],
      catalogAutoUpdate: true,
    })
    expect(appSettingOriginData.search.ranking).toEqual({
      priorEnabled: true,
      region: 'auto',
      personas: [],
      catalogAutoUpdate: true,
    })
  })

  it('normalizes missing, null, or malformed inputs to safe defaults with fresh arrays', () => {
    for (const malformed of [undefined, null, 'auto', 42, true, []]) {
      expect(normalizeAppSearchRankingSettings(malformed)).toEqual({
        priorEnabled: true,
        region: 'auto',
        personas: [],
        catalogAutoUpdate: true,
      })
    }

    const first = normalizeAppSearchRankingSettings(undefined)
    const second = normalizeAppSearchRankingSettings(undefined)
    first.personas.push('developer')
    expect(second.personas).toEqual([])
    expect(DEFAULT_APP_SEARCH_RANKING_SETTINGS.personas).toEqual([])
  })

  it('normalizes every valid region bucket and falls back to auto on invalid values', () => {
    expect(normalizeAppSearchRankingRegion('auto')).toBe('auto')
    for (const bucket of APP_REGION_BUCKETS) {
      expect(normalizeAppSearchRankingRegion(bucket)).toBe(bucket)
    }

    for (const invalid of [undefined, null, '', 'cn', 'US', 'ASIA', 123, {}]) {
      expect(normalizeAppSearchRankingRegion(invalid)).toBe('auto')
    }
  })

  it('filters invalid personas, deduplicates, and enforces the 2-persona cap', () => {
    for (const persona of USER_PERSONA_IDS) {
      expect(normalizeAppSearchRankingPersonas([persona])).toEqual([persona])
    }

    expect(
      normalizeAppSearchRankingPersonas([
        'invalid-role',
        'developer',
        'developer',
        123,
        null,
        'designer',
        'creator',
      ]),
    ).toEqual(['developer', 'designer'])

    expect(normalizeAppSearchRankingPersonas(['developer', 'designer', 'creator'], 1)).toEqual([
      'developer',
    ])
    expect(normalizeAppSearchRankingPersonas(['developer'], 0)).toEqual([])
    expect(normalizeAppSearchRankingPersonas('developer')).toEqual([])
  })

  it('preserves explicit booleans and rejects non-boolean coercions', () => {
    expect(
      normalizeAppSearchRankingSettings({
        priorEnabled: false,
        region: 'CN',
        personas: ['developer', 'product_ops'],
        catalogAutoUpdate: false,
      }),
    ).toEqual({
      priorEnabled: false,
      region: 'CN',
      personas: ['developer', 'product_ops'],
      catalogAutoUpdate: false,
    })

    expect(
      normalizeAppSearchRankingSettings({
        priorEnabled: 'false',
        region: 'UNKNOWN',
        personas: ['creator', 'creator', 'gamer_entertainment', 'general'],
        catalogAutoUpdate: 0,
      }),
    ).toEqual({
      priorEnabled: true,
      region: 'auto',
      personas: ['creator', 'gamer_entertainment'],
      catalogAutoUpdate: true,
    })
  })

  it('defines typed SearchRankingEvents aligned with search:ranking-profile:* contract', () => {
    expect(SearchRankingEvents.rankingProfile.get.toEventName()).toBe('search:ranking-profile:get')
    expect(SearchRankingEvents.rankingProfile.update.toEventName()).toBe(
      'search:ranking-profile:update',
    )
    expect(TuffEvents.searchRanking).toBe(SearchRankingEvents)
  })
})
