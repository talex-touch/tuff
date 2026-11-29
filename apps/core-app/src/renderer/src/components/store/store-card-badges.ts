import type { PluginInstallProgressEvent } from '@talex-touch/utils/plugin'
import type { StatusTone } from '@talex-touch/tuffex/status-badge'

export interface StoreBadgeDescriptor {
  key: string
  text: string
  status: StatusTone
  icon: string
  title?: string
}

export interface StoreCardItemLike {
  category?: string
  official?: boolean
  downloads?: string | number
  rating?: number
  providerType?: string
  metadata?: Record<string, unknown>
}

export interface StoreCardStatusInput {
  isInstalled?: boolean
  hasUpgrade?: boolean
  isCompatible?: boolean
  isBundledManaged?: boolean
  installTask?: PluginInstallProgressEvent | null
}

const CATEGORY_ALIASES: Record<string, string> = {
  tools: 'utilities',
  tool: 'utilities'
}

/**
 * Redundant badges already conveyed by the card's verified checkmark, trust metadata,
 * or noisy npm scope markers.
 */
const REDUNDANT_BADGE_KEYS = new Set(['verified', 'official', 'official-scope'])

const CATEGORY_ICON_MAP: Record<string, { icon: string; status: StatusTone }> = {
  npm: { icon: 'i-ri-npmjs-line', status: 'info' },
  utilities: { icon: 'i-ri-tools-line', status: 'muted' },
  productivity: { icon: 'i-ri-flashlight-line', status: 'muted' },
  development: { icon: 'i-ri-code-s-slash-line', status: 'muted' },
  dev: { icon: 'i-ri-code-s-slash-line', status: 'muted' },
  design: { icon: 'i-ri-palette-line', status: 'muted' },
  media: { icon: 'i-ri-film-line', status: 'muted' },
  writing: { icon: 'i-ri-quill-pen-line', status: 'muted' },
  ai: { icon: 'i-ri-sparkling-line', status: 'info' },
  automation: { icon: 'i-ri-flow-chart', status: 'muted' }
}

export function normalizeStoreCategoryKey(raw?: string | null): string {
  if (!raw) return ''
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return ''
  return CATEGORY_ALIASES[normalized] ?? normalized
}

export function resolveStoreCategoryLabel(
  rawCategory: string | undefined,
  t: (key: string) => string
): string {
  if (!rawCategory) return ''
  const normalized = normalizeStoreCategoryKey(rawCategory)
  if (!normalized) return rawCategory
  const key = `store.categories.${normalized}`
  const translated = t(key)
  return translated === key ? rawCategory.trim() : translated
}

export function resolveCategoryBadge(
  rawCategory: string | undefined,
  t: (key: string) => string
): StoreBadgeDescriptor | null {
  const label = resolveStoreCategoryLabel(rawCategory, t)
  if (!label) return null

  const normalized = normalizeStoreCategoryKey(rawCategory)
  const visual = CATEGORY_ICON_MAP[normalized] ?? {
    icon: 'i-ri-apps-2-line',
    status: 'muted' as StatusTone
  }

  return {
    key: `category:${normalized || label.toLowerCase()}`,
    text: label,
    status: visual.status,
    icon: visual.icon
  }
}

function resolveExtraBadgeVisual(normalized: string): { icon: string; status: StatusTone } {
  if (normalized === 'deprecated' || normalized === 'archived') {
    return { icon: 'i-ri-error-warning-line', status: 'danger' }
  }
  if (
    normalized === 'beta' ||
    normalized === 'alpha' ||
    normalized === 'preview' ||
    normalized === 'experimental'
  ) {
    return { icon: 'i-ri-flask-line', status: 'warning' }
  }
  if (normalized === 'new' || normalized === 'featured' || normalized === 'recommended') {
    return { icon: 'i-ri-sparkling-line', status: 'success' }
  }
  if (normalized === 'npm') {
    return { icon: 'i-ri-npmjs-line', status: 'info' }
  }
  return { icon: 'i-ri-price-tag-3-line', status: 'muted' }
}

/**
 * Filters noisy / redundant tags (`verified`, `official`, `official-scope`, duplicate category)
 * and maps surviving badges to `TxStatusBadge` descriptors.
 */
export function resolveExtraStoreBadges(
  item: StoreCardItemLike,
  categoryLabel: string,
  maxCount = 1
): StoreBadgeDescriptor[] {
  const rawBadges = item.metadata?.badges
  if (!Array.isArray(rawBadges) || rawBadges.length === 0 || maxCount <= 0) {
    return []
  }

  const seen = new Set<string>()
  if (item.category) {
    seen.add(item.category.trim().toLowerCase())
    const aliased = normalizeStoreCategoryKey(item.category)
    if (aliased) seen.add(aliased)
  }
  if (categoryLabel) {
    seen.add(categoryLabel.trim().toLowerCase())
  }

  const result: StoreBadgeDescriptor[] = []
  for (const entry of rawBadges) {
    if (typeof entry !== 'string') continue
    const text = entry.trim()
    if (!text) continue
    const normalized = text.toLowerCase()
    if (REDUNDANT_BADGE_KEYS.has(normalized) || seen.has(normalized)) {
      continue
    }
    seen.add(normalized)
    const visual = resolveExtraBadgeVisual(normalized)
    result.push({
      key: `badge:${normalized}`,
      text,
      status: visual.status,
      icon: visual.icon
    })
    if (result.length >= maxCount) {
      break
    }
  }

  return result
}

/**
 * Resolves passive plugin states into a `TxStatusBadge` descriptor.
 * Returns `null` when the card should render the actionable `StoreInstallButton`
 * (install, upgrade, active download/verify/install progress, or retry after failure).
 */
export function resolveCardStatusBadge(
  input: StoreCardStatusInput,
  t: (key: string) => string
): StoreBadgeDescriptor | null {
  if (input.isBundledManaged) {
    const shortLabel = t('store.clientManagedShort')
    const fullLabel = t('store.clientManaged')
    const hint = t('store.clientManagedHint')
    return {
      key: 'status:bundled-managed',
      text: shortLabel !== 'store.clientManagedShort' ? shortLabel : fullLabel,
      status: 'muted',
      icon: 'i-ri-shield-check-line',
      title: hint && hint !== 'store.clientManagedHint' ? `${fullLabel} · ${hint}` : fullLabel
    }
  }

  const stage = input.installTask?.stage ?? null
  if (stage === 'awaiting-confirmation') {
    return {
      key: 'status:awaiting-confirmation',
      text: t('store.installation.status.awaitingConfirm'),
      status: 'warning',
      icon: 'i-ri-shield-keyhole-line'
    }
  }
  if (stage === 'queued') {
    return {
      key: 'status:queued',
      text: t('store.installation.status.queued'),
      status: 'info',
      icon: 'i-ri-time-line'
    }
  }
  if (stage === 'completed') {
    return {
      key: 'status:completed',
      text: t('store.installation.status.completed'),
      status: 'success',
      icon: 'i-ri-check-double-line'
    }
  }
  if (stage) {
    // Active downloading / verifying / installing or retryable failed / cancelled keep StoreInstallButton.
    return null
  }

  if (input.isCompatible === false) {
    return {
      key: 'status:incompatible',
      text: t('store.detailDialog.incompatible'),
      status: 'danger',
      icon: 'i-ri-error-warning-line',
      title: t('store.incompatible')
    }
  }

  if (input.isInstalled && !input.hasUpgrade) {
    return {
      key: 'status:installed',
      text: t('store.installed'),
      status: 'success',
      icon: 'i-ri-check-double-line'
    }
  }

  return null
}

export function formatCompactMetric(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, '')}k`
  }
  return String(Math.round(value))
}

export function resolveStoreDownloadsText(item: StoreCardItemLike): string {
  const raw = item.downloads ?? item.metadata?.installs
  if (typeof raw === 'number') {
    return formatCompactMetric(raw)
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim()
    if (!trimmed || trimmed === '0') return ''
    const parsed = Number(trimmed)
    return Number.isFinite(parsed) ? formatCompactMetric(parsed) : trimmed
  }
  return ''
}

export function resolveStoreRatingText(item: StoreCardItemLike): string {
  const ratingCandidate = item.rating ?? item.metadata?.rating
  if (
    typeof ratingCandidate === 'number' &&
    Number.isFinite(ratingCandidate) &&
    ratingCandidate > 0
  ) {
    return ratingCandidate.toFixed(1).replace(/\.0$/, '')
  }
  const stars = item.metadata?.stars
  if (typeof stars === 'number' && Number.isFinite(stars) && stars > 0) {
    return formatCompactMetric(stars)
  }
  return ''
}

export function parseStoreTimestamp(value: string | number | undefined): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim()) {
    const asNumber = Number(value)
    if (Number.isFinite(asNumber)) return asNumber
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

export function resolveStorePopularityScore(
  item: StoreCardItemLike & { icon?: string; iconUrl?: string },
  options: { officialBoost?: number; iconBoost?: number } = {}
): number {
  const rawInstalls = item.metadata?.installs ?? item.downloads
  const installs =
    typeof rawInstalls === 'number' && Number.isFinite(rawInstalls)
      ? rawInstalls
      : typeof rawInstalls === 'string'
        ? Number(rawInstalls) || 0
        : 0
  const stars = typeof item.metadata?.stars === 'number' ? item.metadata.stars : 0
  const rawRating = item.rating ?? item.metadata?.rating
  const rating = typeof rawRating === 'number' && Number.isFinite(rawRating) ? rawRating * 20 : 0
  const officialBoost = item.official ? (options.officialBoost ?? 100) : 0
  const iconBoost = item.iconUrl || item.icon ? (options.iconBoost ?? 0) : 0
  return installs + stars * 3 + rating + officialBoost + iconBoost
}
