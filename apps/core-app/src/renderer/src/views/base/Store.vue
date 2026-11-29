<script lang="ts" name="Store" setup>
import type { StorePluginListItem } from '~/composables/store/useStoreData'
import type { StoreSortKey, StoreSourceOption } from '~/components/store/StoreHeader.vue'
import { hasWindow } from '@talex-touch/utils/env'
import { usePlatformSdk } from '@talex-touch/utils/renderer'
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuth } from '~/modules/auth/useAuth'
import StoreGridView from '~/components/store/StoreGridView.vue'
import StoreHeader from '~/components/store/StoreHeader.vue'
import {
  normalizeStoreCategoryKey,
  parseStoreTimestamp,
  resolveStorePopularityScore
} from '~/components/store/store-card-badges'
import { useStoreCategories } from '~/composables/store/useStoreCategories'
import { useStoreData } from '~/composables/store/useStoreData'
import { useStoreInstall } from '~/composables/store/useStoreInstall'
import { usePluginVersionStatus } from '~/composables/store/usePluginVersionStatus'
import { appSetting } from '~/modules/storage/app-storage'
import { storeSourcesStorage } from '~/modules/storage/store-sources'
import { createRendererLogger } from '~/utils/renderer-log'
import PluginInstalled from '~/views/base/Plugin.vue'
import StoreCliBeta from '~/views/base/store/StoreCliBeta.vue'
import StoreDetailOverlay from '~/views/base/store/StoreDetailOverlay.vue'
import StoreDocs from '~/views/base/store/StoreDocs.vue'
import StoreSourceEditor from '~/views/base/store/StoreSourceEditor.vue'
import {
  buildStoreDetailRouteLocation,
  isStoreDetailPath,
  resolveStoreDetailRouteId
} from '~/views/base/store/store-detail-route'

const router = useRouter()
const route = useRoute()
const platformSdk = usePlatformSdk()
const storeLog = createRendererLogger('Store')

type StoreTab = 'store' | 'installed' | 'publisher' | 'docs' | 'cli'
const TUFF_CLI_CAPABILITY_ID = 'platform.tuff-cli'

function resolveTabByPath(path: string): StoreTab {
  if (path === '/store/installed') return 'installed'
  if (path === '/store/publisher') return 'publisher'
  if (path === '/store/docs') return 'docs'
  if (path === '/store/cli') return 'cli'
  return 'store'
}

function resolvePathByTab(tab: StoreTab): string {
  if (tab === 'installed') return '/store/installed'
  if (tab === 'publisher') return '/store/publisher'
  if (tab === 'docs') return '/store/docs'
  if (tab === 'cli') return '/store/cli'
  return '/store'
}

function isTabAvailable(tab: StoreTab): boolean {
  if (tab === 'publisher') return showPublisherTab.value
  if (tab === 'cli') return showCliTab.value
  return true
}

function fallbackStoreTab(tab: StoreTab): StoreTab {
  if (isTabAvailable(tab)) return tab
  return 'store'
}

const { plugins: storePlugins, stats: providerStats, loading, loadStorePlugins } = useStoreData()

const { tags: categoryTags, updateCategoryTags } = useStoreCategories(storePlugins)

const { handleInstall, installBySource } = useStoreInstall()

const { getInstalledVersionForStore, getPluginVersionStatus } = usePluginVersionStatus()

const { isLoggedIn } = useAuth()
const sourceEditorShow = ref(false)
const sourceEditorSource = ref<HTMLElement | null>(null)
const selectedPluginId = ref<string | null>(null)
const selectedProviderId = ref<string | null>(null)
const detailVisible = ref(false)
const quickInstalling = ref(false)
const installFilter = ref<'all' | 'not-installed' | 'installed'>('all')
const categoryFilter = ref('')
const sourceFilter = ref('')
const sortBy = ref<StoreSortKey>('default')
const activeSeeAllSection = ref<{ key: string; title: string } | null>(null)
const initialTab: StoreTab = resolveTabByPath(route.path)
const tabs = ref<StoreTab>(initialTab)
const showCliTab = ref(false)
const showPublisherTab = computed(() => isLoggedIn.value)
const searchKey = ref('')
const showAdvancedSettings = computed(() => appSetting.dev?.advancedSettings === true)
const sourcesState = storeSourcesStorage.get()
const visibleSources = computed(() =>
  sourcesState.sources.filter((item) => showAdvancedSettings.value || !item.outdated)
)
const sourcesCount = computed(() => visibleSources.value.length)
const disabledSourcesCount = computed(
  () => visibleSources.value.filter((item) => item.enabled === false).length
)

const StorePublisher = defineAsyncComponent(() => import('~/views/base/store/StorePublisher.vue'))

const providerStatsComputed = computed(() => {
  const stats = providerStats.value
  return {
    total: stats.length,
    success: stats.filter((s) => s.success).length,
    failed: stats.filter((s) => !s.success).length,
    totalPlugins: stats.reduce((sum, s) => sum + s.itemCount, 0)
  }
})

const sourceOptions = computed<StoreSourceOption[]>(() => {
  const seen = new Map<string, string>()
  for (const plugin of storePlugins.value) {
    if (!plugin.providerId) continue
    if (!seen.has(plugin.providerId)) {
      seen.set(plugin.providerId, plugin.providerName || plugin.providerId)
    }
  }
  return Array.from(seen.entries()).map(([id, label]) => ({ id, label }))
})

const isUnfilteredOverview = computed(
  () =>
    !searchKey.value.trim() &&
    !categoryFilter.value &&
    !sourceFilter.value &&
    installFilter.value === 'all' &&
    sortBy.value === 'default' &&
    !activeSeeAllSection.value
)

const activeCollectionTitle = computed(() => {
  if (activeSeeAllSection.value) return activeSeeAllSection.value.title
  if (categoryFilter.value) {
    const matched = categoryTags.value.find((item) => item.filter === categoryFilter.value)
    return matched?.label || categoryFilter.value
  }
  return ''
})

const showSeeAllBackButton = computed(() =>
  Boolean(activeSeeAllSection.value || categoryFilter.value)
)

const displayedPlugins = computed(() => {
  const selectedCategory = normalizeStoreCategoryKey(categoryFilter.value)
  const selectedSource = sourceFilter.value.trim()
  const normalizedKey = searchKey.value.trim().toLowerCase()

  const filtered = storePlugins.value.filter((plugin) => {
    if (selectedCategory) {
      const pluginCategory = normalizeStoreCategoryKey(plugin.category)
      if (pluginCategory !== selectedCategory) return false
    }

    if (selectedSource && plugin.providerId !== selectedSource) {
      return false
    }

    const installed = getPluginVersionStatus(plugin).isInstalled
    if (installFilter.value === 'installed' && !installed) return false
    if (installFilter.value === 'not-installed' && installed) return false

    if (!normalizedKey) return true

    return (
      plugin.name.toLowerCase().includes(normalizedKey) ||
      (plugin.description ?? '').toLowerCase().includes(normalizedKey) ||
      (plugin.author ?? '').toLowerCase().includes(normalizedKey) ||
      plugin.id.toLowerCase().includes(normalizedKey) ||
      (plugin.category ?? '').toLowerCase().includes(normalizedKey)
    )
  })

  if (sortBy.value === 'popular') {
    return [...filtered].sort(
      (a, b) => resolveStorePopularityScore(b) - resolveStorePopularityScore(a)
    )
  }
  if (sortBy.value === 'latest') {
    return [...filtered].sort(
      (a, b) => parseStoreTimestamp(b.timestamp) - parseStoreTimestamp(a.timestamp)
    )
  }
  if (sortBy.value === 'name') {
    return [...filtered].sort((a, b) => a.name.localeCompare(b.name))
  }

  return filtered
})

function handleSearch(query: string): void {
  searchKey.value = query
  if (query.trim()) {
    activeSeeAllSection.value = null
  }
}

function handleSelectCategory(nextCategory: string): void {
  activeSeeAllSection.value = null
  categoryFilter.value = nextCategory
}

function handleSeeAll(payload: { key: string; title: string; categoryFilter: string }): void {
  if (payload.categoryFilter) {
    activeSeeAllSection.value = null
    categoryFilter.value = payload.categoryFilter
    return
  }
  activeSeeAllSection.value = { key: payload.key, title: payload.title }
  if (payload.key === 'recent') {
    sortBy.value = 'latest'
  } else if (payload.key === 'essentials') {
    sortBy.value = 'popular'
  }
}

function handleBackToDiscover(): void {
  activeSeeAllSection.value = null
  categoryFilter.value = ''
  sortBy.value = 'default'
}

function openSourceEditor(source: HTMLElement | null): void {
  sourceEditorSource.value = source
  sourceEditorShow.value = true
}

async function onInstall(plugin: StorePluginListItem): Promise<void> {
  const installedVersion = getInstalledVersionForStore(plugin)
  const isUpgrade = Boolean(installedVersion && plugin.version)
  await handleInstall(plugin, isUpgrade ? { isUpgrade: true, autoReEnable: true } : undefined)
}

async function onQuickInstall(rawSource: string): Promise<void> {
  if (quickInstalling.value) return
  quickInstalling.value = true
  try {
    await installBySource(rawSource)
  } finally {
    quickInstalling.value = false
  }
}

function openPluginDetail(plugin: StorePluginListItem, _source: HTMLElement | null): void {
  selectedPluginId.value = plugin.id
  selectedProviderId.value = plugin.providerId ?? null
  detailVisible.value = true

  void router.push(buildStoreDetailRouteLocation(plugin.id, plugin.providerId)).catch((error) => {
    storeLog.warn('Failed to push store detail route', error)
  })
}

function closePluginDetail(): void {
  detailVisible.value = false

  if (isStoreDetailPath(route.path)) {
    void router.replace({ path: '/store' })
  }
}

function handleDetailEscape(event: KeyboardEvent): void {
  if (event.key !== 'Escape' || !detailVisible.value || sourceEditorShow.value) {
    return
  }
  const target = event.target as HTMLElement | null
  if (
    target &&
    (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
  ) {
    return
  }
  closePluginDetail()
}

async function refreshCliTabVisibility(): Promise<void> {
  try {
    const capabilities = await platformSdk.listCapabilities({ scope: 'plugin' })
    showCliTab.value = capabilities.some(
      (item) => item.id === TUFF_CLI_CAPABILITY_ID && item.supportLevel !== 'unsupported'
    )
  } catch (error) {
    showCliTab.value = false
    storeLog.warn('Failed to check Tuff CLI capability', error)
  }

  if (!showCliTab.value && tabs.value === 'cli') {
    tabs.value = 'store'
  }
}

watch(
  () => storePlugins.value,
  () => {
    updateCategoryTags()
  },
  { deep: true, immediate: true }
)

watch(
  () => route.fullPath,
  () => {
    const path = route.path
    const nextTab = fallbackStoreTab(resolveTabByPath(path))
    if (tabs.value !== nextTab) {
      tabs.value = nextTab
    }

    if (isStoreDetailPath(path)) {
      const id = resolveStoreDetailRouteId(route)
      selectedPluginId.value = id
      selectedProviderId.value =
        typeof route.query.provider === 'string' ? route.query.provider : null
      detailVisible.value = Boolean(selectedPluginId.value)
      return
    }

    detailVisible.value = false
    selectedPluginId.value = null
    selectedProviderId.value = null
  },
  { immediate: true }
)

watch(tabs, (nextTab) => {
  const availableTab = fallbackStoreTab(nextTab)
  if (availableTab !== nextTab) {
    tabs.value = availableTab
    return
  }

  if (availableTab === 'store' && isStoreDetailPath(route.path)) {
    return
  }

  const targetPath = resolvePathByTab(availableTab)
  if (route.path !== targetPath) {
    void router.replace({ path: targetPath })
  }
})

watch(showPublisherTab, (visible) => {
  if (!visible && tabs.value === 'publisher') {
    tabs.value = 'store'
  }
})

onMounted(() => {
  void loadStorePlugins()
  void refreshCliTabVisibility()
  if (hasWindow()) {
    window.addEventListener('keydown', handleDetailEscape)
  }
})

onBeforeUnmount(() => {
  if (hasWindow()) {
    window.removeEventListener('keydown', handleDetailEscape)
  }
})
</script>

<template>
  <div class="store-view-root">
    <div
      class="store-container"
      :class="{ 'is-pushed-out': detailVisible }"
      :aria-hidden="detailVisible || undefined"
    >
      <StoreHeader
        v-model:tabs="tabs"
        v-model:install-filter="installFilter"
        v-model:source-filter="sourceFilter"
        v-model:sort-by="sortBy"
        :loading="loading"
        :sources-count="sourcesCount"
        :disabled-sources-count="disabledSourcesCount"
        :show-cli-tab="showCliTab"
        :show-publisher-tab="showPublisherTab"
        :source-options="sourceOptions"
        :provider-stats="providerStatsComputed"
        :provider-details="providerStats"
        @open-source-editor="openSourceEditor"
        @search="handleSearch"
      />

      <StoreGridView
        v-show="tabs === 'store'"
        :plugins="displayedPlugins"
        :all-plugins="storePlugins"
        :loading="loading"
        :show-discover="isUnfilteredOverview"
        :group-by-category="isUnfilteredOverview"
        :quick-installing="quickInstalling"
        :active-collection-title="activeCollectionTitle"
        :show-back-button="showSeeAllBackButton"
        @install="onInstall"
        @open-detail="openPluginDetail"
        @select-category="handleSelectCategory"
        @see-all="handleSeeAll"
        @back-to-discover="handleBackToDiscover"
        @quick-install="onQuickInstall"
      />

      <Transition name="store-tabs">
        <div
          v-if="tabs === 'publisher' && showPublisherTab"
          key="publisher"
          class="store-safe-pane flex-1 min-h-0"
        >
          <StorePublisher class="h-full" />
        </div>
        <div v-else-if="tabs === 'docs'" key="docs" class="store-safe-pane flex-1 min-h-0">
          <StoreDocs class="h-full" />
        </div>
        <div v-else-if="tabs === 'cli'" key="cli" class="store-safe-pane flex-1 min-h-0">
          <StoreCliBeta class="h-full" />
        </div>
        <div
          v-else-if="tabs === 'installed'"
          key="installed"
          class="store-safe-pane flex-1 min-h-0"
        >
          <PluginInstalled class="h-full" />
        </div>
        <div v-else key="store-spacer" class="store-tab-spacer" aria-hidden="true" />
      </Transition>
    </div>

    <!-- Full-Page macOS App Store Push/Pop Detail View -->
    <Transition name="store-detail-push">
      <div v-if="detailVisible && selectedPluginId" class="store-detail-page">
        <StoreDetailOverlay
          :plugin-id="selectedPluginId"
          :provider-id="selectedProviderId"
          @close="closePluginDetail"
        />
      </div>
    </Transition>

    <StoreSourceEditor
      v-model="sourceEditorShow"
      :source="sourceEditorSource"
      :advanced-mode="showAdvancedSettings"
      :provider-details="providerStats"
    />
  </div>
</template>

<style lang="scss" scoped>
.store-view-root {
  position: relative;
  height: 100%;
  min-height: 0;
  overflow: hidden;
}

.store-container {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  transform: translate3d(0, 0, 0);
  opacity: 1;
  will-change: transform, opacity;
  transition:
    transform 0.36s cubic-bezier(0.32, 0.72, 0, 1),
    opacity 0.36s cubic-bezier(0.32, 0.72, 0, 1);

  &.is-pushed-out {
    transform: translate3d(-100%, 0, 0);
    opacity: 0.72;
    pointer-events: none;
  }

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
}

.store-tab-spacer {
  display: none;
}

.store-safe-pane {
  display: flex;
  flex-direction: column;
  margin-left: var(--shell-sidebar-safe-left, 0px);
  padding-top: 52px;
  box-sizing: border-box;
  overflow: hidden;
  transition: margin-left 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

:global(.AppShell.is-resizing) .store-safe-pane {
  transition: none;
}

.store-detail-page {
  position: absolute;
  inset: 0;
  z-index: 8;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: transparent;
  will-change: transform, opacity;
}

.store-detail-push-enter-active,
.store-detail-push-leave-active {
  transition:
    transform 0.36s cubic-bezier(0.32, 0.72, 0, 1),
    opacity 0.36s cubic-bezier(0.32, 0.72, 0, 1);

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
}

.store-detail-push-enter-from {
  transform: translate3d(100%, 0, 0);
  opacity: 0.96;
}

.store-detail-push-leave-to {
  transform: translate3d(100%, 0, 0);
  opacity: 0.96;
}

.store-tabs-enter-active,
.store-tabs-leave-active {
  transition:
    opacity 0.18s ease,
    transform 0.18s ease,
    filter 0.18s ease;
  will-change: transform, opacity;

  @media (prefers-reduced-motion: reduce) {
    transition: none;
  }
}

.store-tabs-enter-from {
  opacity: 0;
  transform: translateX(10px);
  filter: blur(2px);
}

.store-tabs-leave-to {
  opacity: 0;
  transform: translateX(-10px);
  filter: blur(2px);
}
</style>
