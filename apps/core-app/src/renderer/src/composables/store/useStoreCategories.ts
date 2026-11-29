import type { Ref } from 'vue'
import type { StorePluginListItem } from './useStoreData'
import { computed, ref } from 'vue'
import { normalizeStoreCategoryKey } from '~/components/store/store-card-badges'

export interface StoreCategoryTag {
  tag: string
  filter: string
  label?: string
  count: number
}

const CATEGORY_KEY_MAP: Record<string, string> = {
  utilities: 'store.categories.utilities',
  productivity: 'store.categories.productivity',
  development: 'store.categories.development',
  design: 'store.categories.design',
  media: 'store.categories.media',
  writing: 'store.categories.writing',
  dev: 'store.categories.dev',
  creativity: 'store.categories.creativity',
  ai: 'store.categories.ai',
  automation: 'store.categories.automation',
  communication: 'store.categories.communication',
  analytics: 'store.categories.analytics',
  education: 'store.categories.education',
  finance: 'store.categories.finance'
}

/**
 * Composable for managing store categories with normalized aliases and item counts.
 */
export function useStoreCategories(plugins: Ref<StorePluginListItem[]>) {
  const tagInd = ref(0)
  const tags = ref<StoreCategoryTag[]>([{ tag: 'store.categories.all', filter: '', count: 0 }])

  const selectedTag = computed(() => tags.value[tagInd.value] ?? tags.value[0])

  function updateCategoryTags(): void {
    const counts = new Map<string, { raw: string; count: number }>()

    for (const plugin of plugins.value) {
      const raw = typeof plugin.category === 'string' ? plugin.category.trim() : ''
      if (!raw) continue
      const normalized = normalizeStoreCategoryKey(raw)
      if (!normalized) continue
      const existing = counts.get(normalized)
      if (existing) {
        existing.count += 1
      } else {
        counts.set(normalized, { raw, count: 1 })
      }
    }

    const base: StoreCategoryTag[] = [
      { tag: 'store.categories.all', filter: '', count: plugins.value.length }
    ]

    for (const [normalized, info] of counts.entries()) {
      const tag = CATEGORY_KEY_MAP[normalized] || ''
      base.push({
        tag,
        filter: normalized,
        label: tag ? undefined : info.raw,
        count: info.count
      })
    }

    tags.value = base
    if (tagInd.value >= tags.value.length) tagInd.value = 0
  }

  return {
    tags,
    tagInd,
    selectedTag,
    updateCategoryTags
  }
}
