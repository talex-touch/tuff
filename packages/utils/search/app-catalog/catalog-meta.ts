import type { AppPriorCatalogMeta } from './types'

export const APP_PRIOR_CATALOG_SCHEMA_VERSION = 1 as const
export const APP_PRIOR_CATALOG_VERSION = 1
export const APP_PRIOR_CATALOG_BUILTIN_PACK_ID = 'builtin-app-prior-catalog-v1'
export const APP_PRIOR_CATALOG_CREATED_AT = '2026-12-19T00:00:00.000Z'

export const APP_PRIOR_CATALOG_META: Readonly<AppPriorCatalogMeta> = Object.freeze({
  schemaVersion: APP_PRIOR_CATALOG_SCHEMA_VERSION,
  catalogVersion: APP_PRIOR_CATALOG_VERSION,
  revision: '2026-12',
  lastReviewedAt: '2026-12-19',
  reviewCycleDays: 30,
  nextReviewDueAt: '2027-01-18',
})
