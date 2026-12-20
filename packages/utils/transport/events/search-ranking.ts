import type {
  SearchRankingProfileSnapshot,
  SearchRankingProfileUpdateRequest,
} from './types/search-ranking'
import { defineEvent } from '../event/builder'

/** Host-only typed transport events for App Prior & Search Ranking preferences and profile inspection. */
export const SearchRankingEvents = {
  rankingProfile: {
    get: defineEvent('search')
      .module('ranking-profile')
      .event('get')
      .define<void, SearchRankingProfileSnapshot>(),
    update: defineEvent('search')
      .module('ranking-profile')
      .event('update')
      .define<SearchRankingProfileUpdateRequest, SearchRankingProfileSnapshot>(),
  },
} as const
