<script setup lang="ts" name="StoreGridView">
import type { StorePluginListItem } from '~/composables/store/useStoreData'
import type { PluginVersionStatus } from '~/composables/store/usePluginVersionStatus'
import type { PluginInstallProgressEvent } from '@talex-touch/utils/plugin'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxSpinner } from '@talex-touch/tuffex/spinner'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { hasWindow } from '@talex-touch/utils/env'
import gsap from 'gsap'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { usePluginVersionStatus } from '~/composables/store/usePluginVersionStatus'
import { useStoreInstall } from '~/composables/store/useStoreInstall'
import StoreHorizontalShelf from './StoreHorizontalShelf.vue'
import StoreIcon from './StoreIcon.vue'
import StoreInstallButton from './StoreInstallButton.vue'
import {
  normalizeStoreCategoryKey,
  parseStoreTimestamp,
  resolveCardStatusBadge,
  resolveStoreCategoryLabel,
  resolveStorePopularityScore
} from './store-card-badges'
import StoreDiscoverStrip from './StoreDiscoverStrip.vue'
import StoreItemCard from './StoreItemCard.vue'

interface PluginEntry {
  item: StorePluginListItem
  status: PluginVersionStatus
  installTask?: PluginInstallProgressEvent
}

interface ShelfSection {
  key: string
  title: string
  categoryFilter: string
  rowsPerColumn: 2 | 3
  entries: PluginEntry[]
  columns: PluginEntry[][]
}

const props = withDefaults(
  defineProps<{
    plugins: StorePluginListItem[]
    allPlugins?: StorePluginListItem[]
    loading: boolean
    showDiscover?: boolean
    groupByCategory?: boolean
    quickInstalling?: boolean
    activeCollectionTitle?: string
    showBackButton?: boolean
  }>(),
  {
    allPlugins: undefined,
    showDiscover: false,
    groupByCategory: false,
    quickInstalling: false,
    activeCollectionTitle: '',
    showBackButton: false
  }
)

const emit = defineEmits<{
  install: [plugin: StorePluginListItem]
  'open-detail': [plugin: StorePluginListItem, source: HTMLElement | null]
  'select-category': [categoryFilter: string]
  'see-all': [payload: { key: string; title: string; categoryFilter: string }]
  'back-to-discover': []
  'quick-install': [source: string]
}>()

const { getInstallTask } = useStoreInstall()
const { getPluginVersionStatus } = usePluginVersionStatus()
const { t } = useI18n()

const quickInstallSource = ref('')

const pluginsWithStatus = computed<PluginEntry[]>(() =>
  props.plugins.map((item) => ({
    item,
    status: getPluginVersionStatus(item),
    installTask: getInstallTask(item.id, item.providerId)
  }))
)

const discoverEntries = computed<PluginEntry[]>(() => {
  const source = props.allPlugins ?? props.plugins
  return source.map((item) => ({
    item,
    status: getPluginVersionStatus(item),
    installTask: getInstallTask(item.id, item.providerId)
  }))
})

const shouldShowAppStoreDiscover = computed(
  () => props.showDiscover && !props.activeCollectionTitle && discoverEntries.value.length >= 4
)

function chunkColumns(entries: PluginEntry[], rowsPerColumn: number): PluginEntry[][] {
  const columns: PluginEntry[][] = []
  for (let i = 0; i < entries.length; i += rowsPerColumn) {
    columns.push(entries.slice(i, i + rowsPerColumn))
  }
  return columns
}

const discoverShelves = computed<ShelfSection[]>(() => {
  if (!shouldShowAppStoreDiscover.value) return []

  const all = discoverEntries.value
  const popularSorted = [...all].sort(
    (a, b) => resolveStorePopularityScore(b.item) - resolveStorePopularityScore(a.item)
  )
  const latestSorted = [...all].sort(
    (a, b) => parseStoreTimestamp(b.item.timestamp) - parseStoreTimestamp(a.item.timestamp)
  )

  const shelves: ShelfSection[] = [
    {
      key: 'essentials',
      title: t('store.discover.tryThesePlugins'),
      categoryFilter: '',
      rowsPerColumn: 2,
      entries: popularSorted.slice(0, 10),
      columns: chunkColumns(popularSorted.slice(0, 10), 2)
    }
  ]

  const grouped = new Map<string, { rawCategory: string; entries: PluginEntry[] }>()
  for (const entry of all) {
    const raw = entry.item.category?.trim() || 'uncategorized'
    const normalized = normalizeStoreCategoryKey(raw) || 'uncategorized'
    const bucket = grouped.get(normalized)
    if (bucket) {
      bucket.entries.push(entry)
    } else {
      grouped.set(normalized, { rawCategory: raw, entries: [entry] })
    }
  }

  if (grouped.size >= 2) {
    for (const [filter, bucket] of grouped.entries()) {
      const slice = bucket.entries.slice(0, 12)
      shelves.push({
        key: `cat::${filter}`,
        title: resolveStoreCategoryLabel(bucket.rawCategory, t),
        categoryFilter: filter === 'uncategorized' ? '' : filter,
        rowsPerColumn: 3,
        entries: slice,
        columns: chunkColumns(slice, 3)
      })
    }
  } else {
    shelves.push({
      key: 'recent',
      title: t('store.discover.loveRightNow'),
      categoryFilter: '',
      rowsPerColumn: 3,
      entries: latestSorted.slice(0, 12),
      columns: chunkColumns(latestSorted.slice(0, 12), 3)
    })
  }

  return shelves
})

function resolveRowStatus(entry: PluginEntry) {
  return resolveCardStatusBadge(
    {
      isInstalled: entry.status.isInstalled,
      hasUpgrade: entry.status.hasUpgrade,
      isCompatible: entry.status.isCompatible,
      isBundledManaged: entry.status.isBundledManaged,
      installTask: entry.installTask
    },
    t
  )
}

function resolveRowDesc(item: StorePluginListItem): string {
  return item.description?.trim() || t('store.noDescription')
}

function handleOpenRow(plugin: StorePluginListItem, event: MouseEvent | KeyboardEvent): void {
  const source = event.currentTarget instanceof HTMLElement ? event.currentTarget : null
  emit('open-detail', plugin, source)
}

function handleRowKeydown(plugin: StorePluginListItem, event: KeyboardEvent): void {
  if (event.target !== event.currentTarget) return
  if (event.key !== 'Enter' && event.key !== ' ') return
  event.preventDefault()
  handleOpenRow(plugin, event)
}

function handleSeeAll(shelf: ShelfSection): void {
  if (shelf.categoryFilter) {
    emit('select-category', shelf.categoryFilter)
    return
  }
  emit('see-all', {
    key: shelf.key,
    title: shelf.title,
    categoryFilter: shelf.categoryFilter
  })
}

function prefersReducedMotion(): boolean {
  return (
    hasWindow() &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function onBeforeEnter(el: Element) {
  if (prefersReducedMotion()) return
  gsap.set(el, {
    opacity: 0,
    y: 10,
    scale: 0.98
  })
}

function onEnter(el: Element, done: () => void) {
  if (prefersReducedMotion()) {
    done()
    return
  }
  const index = Math.min(Number.parseInt((el as HTMLElement).dataset.index || '0'), 16)
  gsap.killTweensOf(el)
  gsap.to(el, {
    opacity: 1,
    y: 0,
    scale: 1,
    duration: 0.28,
    delay: index * 0.025,
    ease: 'power2.out',
    clearProps: 'transform,opacity',
    onComplete: done
  })
}

function onLeave(el: Element, done: () => void) {
  if (prefersReducedMotion()) {
    done()
    return
  }
  gsap.to(el, {
    opacity: 0,
    y: -8,
    scale: 0.98,
    duration: 0.18,
    ease: 'power2.in',
    onComplete: done
  })
}

function handleQuickInstallSubmit(): void {
  const trimmed = quickInstallSource.value.trim()
  if (!trimmed || props.quickInstalling) return
  emit('quick-install', trimmed)
  quickInstallSource.value = ''
}
</script>

<template>
  <div class="store-grid-shell">
    <div class="store-grid-view">
      <div v-if="loading" class="store-loading-state">
        <TxSpinner :size="28" />
        <span class="text-xs text-[var(--tx-text-color-secondary)]">{{ t('store.loading') }}</span>
      </div>

      <div v-else class="store-content">
        <template v-if="pluginsWithStatus.length > 0">
          <!-- Mode A: macOS App Store Discover Overview (full-bleed horizontal shelves) -->
          <template v-if="shouldShowAppStoreDiscover">
            <StoreDiscoverStrip
              :entries="discoverEntries"
              @install="emit('install', $event)"
              @open-detail="(plugin, source) => emit('open-detail', plugin, source)"
            />

            <div class="store-shelves">
              <section
                v-for="shelf in discoverShelves"
                :key="shelf.key"
                class="store-shelf-section"
              >
                <div class="store-shelf-header">
                  <h2 class="store-shelf-title">{{ shelf.title }}</h2>
                  <button type="button" class="store-shelf-see-all" @click="handleSeeAll(shelf)">
                    {{ t('store.viewAll') }}
                  </button>
                </div>

                <StoreHorizontalShelf :gap="20" :scroll-step="360" :aria-label="shelf.title">
                  <div
                    v-for="(column, colIdx) in shelf.columns"
                    :key="`${shelf.key}-col-${colIdx}`"
                    class="store-shelf-column"
                    :class="shelf.rowsPerColumn === 2 ? 'is-featured-2row' : 'is-compact-3row'"
                  >
                    <article
                      v-for="entry in column"
                      :key="`${shelf.key}::${entry.item.providerId}::${entry.item.id}`"
                      class="store-shelf-row store-item-card"
                      role="button"
                      tabindex="0"
                      :aria-label="t('store.openPluginDetails', { name: entry.item.name })"
                      @click="handleOpenRow(entry.item, $event)"
                      @keydown="handleRowKeydown(entry.item, $event)"
                    >
                      <StoreIcon
                        class="store-shelf-icon"
                        :item="entry.item"
                        :box-size="shelf.rowsPerColumn === 2 ? 48 : 38"
                        :size="shelf.rowsPerColumn === 2 ? 26 : 20"
                      />

                      <div class="store-shelf-copy">
                        <div class="store-shelf-name-row">
                          <span class="store-shelf-name" :title="entry.item.name">{{
                            entry.item.name
                          }}</span>
                          <i
                            v-if="entry.item.official"
                            class="i-ri-verified-badge-fill store-shelf-verified"
                            aria-hidden="true"
                          />
                        </div>
                        <p class="store-shelf-desc" :title="resolveRowDesc(entry.item)">
                          {{ resolveRowDesc(entry.item) }}
                        </p>

                        <!-- In 2-row featured mode (App Store top shelf), action pill sits under description -->
                        <div v-if="shelf.rowsPerColumn === 2" class="store-shelf-inline-action">
                          <TxStatusBadge
                            v-if="resolveRowStatus(entry)"
                            :text="resolveRowStatus(entry)!.text"
                            :status="resolveRowStatus(entry)!.status"
                            :icon="resolveRowStatus(entry)!.icon"
                            :title="resolveRowStatus(entry)!.title"
                            size="sm"
                          />
                          <StoreInstallButton
                            v-else
                            :plugin-name="entry.item.name"
                            :is-installed="entry.status.isInstalled"
                            :has-upgrade="entry.status.hasUpgrade"
                            :is-compatible="entry.status.isCompatible"
                            :is-bundled-managed="entry.status.isBundledManaged"
                            :installed-version="entry.status.installedVersion"
                            :store-version="entry.item.version"
                            :install-task="entry.installTask"
                            @install="emit('install', entry.item)"
                          />
                        </div>
                      </div>

                      <!-- In 3-row compact mode (App Store ranked shelf), action pill sits on the right -->
                      <div v-if="shelf.rowsPerColumn === 3" class="store-shelf-trailing-action">
                        <TxStatusBadge
                          v-if="resolveRowStatus(entry)"
                          :text="resolveRowStatus(entry)!.text"
                          :status="resolveRowStatus(entry)!.status"
                          :icon="resolveRowStatus(entry)!.icon"
                          :title="resolveRowStatus(entry)!.title"
                          size="sm"
                        />
                        <StoreInstallButton
                          v-else
                          :plugin-name="entry.item.name"
                          :is-installed="entry.status.isInstalled"
                          :has-upgrade="entry.status.hasUpgrade"
                          :is-compatible="entry.status.isCompatible"
                          :is-bundled-managed="entry.status.isBundledManaged"
                          :installed-version="entry.status.installedVersion"
                          :store-version="entry.item.version"
                          :install-task="entry.installTask"
                          @install="emit('install', entry.item)"
                        />
                      </div>
                    </article>
                  </div>
                </StoreHorizontalShelf>
              </section>
            </div>
          </template>

          <!-- Mode B: See-All / Filtered / Search View (safe-left aligned clean grid) -->
          <div v-else class="store-safe-container">
            <header v-if="activeCollectionTitle || showBackButton" class="store-see-all-header">
              <button
                v-if="showBackButton"
                type="button"
                class="store-back-btn"
                :aria-label="t('common.back')"
                @click="emit('back-to-discover')"
              >
                <i class="i-ri-arrow-left-s-line" aria-hidden="true" />
              </button>
              <h1 v-if="activeCollectionTitle" class="store-see-all-title">
                {{ activeCollectionTitle }}
              </h1>
              <span class="store-see-all-count">{{ pluginsWithStatus.length }}</span>
            </header>

            <TransitionGroup
              name="store-items"
              tag="div"
              class="store-grid"
              @before-enter="onBeforeEnter"
              @enter="onEnter"
              @leave="onLeave"
            >
              <StoreItemCard
                v-for="({ item, status, installTask }, index) in pluginsWithStatus"
                :key="`${item.providerId}::${item.id}` || item.name || index"
                :data-index="index"
                :item="item"
                :index="index"
                :is-installed="status.isInstalled"
                :installed-version="status.installedVersion"
                :has-upgrade="status.hasUpgrade"
                :is-compatible="status.isCompatible"
                :is-bundled-managed="status.isBundledManaged"
                :install-task="installTask"
                class="store-grid-item"
                @install="emit('install', item)"
                @open="(source) => emit('open-detail', item, source)"
              />
            </TransitionGroup>
          </div>
        </template>

        <div v-else class="store-empty store-safe-container">
          <div class="empty-icon">
            <i class="i-ri-search-line" />
          </div>
          <h3>{{ t('store.noPluginsFound') }}</h3>
          <p>{{ t('store.tryDifferentSearch') }}</p>
        </div>
      </div>
    </div>

    <!-- Floating Bottom Quick-Install Dock with progressive upward gradient blur -->
    <div class="store-bottom-dock">
      <div class="store-bottom-dock-backdrop" aria-hidden="true" />
      <form class="store-quick-install" @submit.prevent="handleQuickInstallSubmit">
        <span class="store-quick-install-label">{{ t('store.discover.quickInstallLabel') }}</span>
        <TxInput
          v-model="quickInstallSource"
          class="store-quick-install-input"
          :placeholder="t('store.discover.quickInstallPlaceholder')"
          clearable
        />
        <TxButton
          native-type="submit"
          variant="flat"
          type="primary"
          size="sm"
          :loading="quickInstalling"
          :disabled="!quickInstallSource.trim() || quickInstalling"
        >
          {{ t('store.discover.quickInstallSubmit') }}
        </TxButton>
      </form>
    </div>
  </div>
</template>

<style scoped lang="scss">
.store-grid-shell {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.store-grid-view {
  --store-safe-left: calc(var(--shell-sidebar-safe-left, 0px) + 22px);
  --store-safe-right: 22px;

  position: relative;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding-top: 64px;
  padding-bottom: 92px;
}

.store-loading-state {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding-inline-start: var(--store-safe-left);
  padding-inline-end: var(--store-safe-right);
  box-sizing: border-box;
}

.store-content {
  width: 100%;
  min-height: 100%;
  display: flex;
  flex-direction: column;
}

.store-safe-container {
  padding-inline-start: var(--store-safe-left);
  padding-inline-end: var(--store-safe-right);
  box-sizing: border-box;
  transition: padding-inline-start 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

:global(.AppShell.is-resizing) .store-safe-container,
:global(.AppShell.is-resizing) .store-shelf-header {
  transition: none;
}

/* ==================== App Store Shelves ==================== */
.store-shelves {
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.store-shelf-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.store-shelf-header {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  padding-inline-start: var(--store-safe-left);
  padding-inline-end: var(--store-safe-right);
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--tx-border-color-lighter) 80%, transparent);
  transition: padding-inline-start 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

.store-shelf-title {
  margin: 0;
  font-size: 16px;
  font-weight: 700;
  letter-spacing: -0.015em;
  line-height: 1.25;
  color: var(--tx-text-color-primary);
}

.store-shelf-see-all {
  padding: 2px 4px;
  border: none;
  background: transparent;
  color: var(--tx-color-primary);
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  white-space: nowrap;

  &:hover {
    opacity: 0.78;
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    border-radius: 6px;
  }
}

.store-shelf-column {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;

  &.is-featured-2row {
    width: 318px;
  }

  &.is-compact-3row {
    width: 326px;
  }
}

.store-shelf-row {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 6px;
  border-radius: 10px;
  cursor: pointer;
  position: relative;
  min-width: 0;

  & + &::before {
    content: '';
    position: absolute;
    top: 0;
    left: 56px;
    right: 6px;
    height: 1px;
    background: color-mix(in srgb, var(--tx-border-color-lighter) 85%, transparent);
  }

  .is-featured-2row & {
    align-items: flex-start;
    padding: 12px 6px;

    & + &::before {
      left: 66px;
    }
  }

  &:hover {
    background: color-mix(in srgb, var(--tx-fill-color-lighter) 85%, transparent);
  }

  &:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--tx-color-primary) 60%, transparent);
    outline-offset: -2px;
  }
}

.store-shelf-icon {
  flex-shrink: 0;
}

.store-shelf-copy {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.store-shelf-name-row {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}

.store-shelf-name {
  font-size: 13.5px;
  font-weight: 600;
  line-height: 1.25;
  color: var(--tx-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.store-shelf-verified {
  flex-shrink: 0;
  font-size: 13px;
  color: var(--tx-color-success);
}

.store-shelf-desc {
  margin: 0;
  font-size: 12px;
  line-height: 1.35;
  color: var(--tx-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.store-shelf-inline-action {
  margin-top: 6px;
  display: flex;
  align-items: center;

  :deep(.tx-status-badge) {
    height: 28px;
    min-width: 78px;
    padding-inline: 10px;
    border-radius: 999px;
    justify-content: center;
  }
}

.store-shelf-trailing-action {
  flex-shrink: 0;
  display: flex;
  align-items: center;

  :deep(.tx-status-badge) {
    height: 28px;
    min-width: 78px;
    padding-inline: 10px;
    border-radius: 999px;
    justify-content: center;
  }
}

/* ==================== See All / Filtered View ==================== */
.store-see-all-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 0 14px;
}

.store-back-btn {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-bg-color-overlay);
  color: var(--tx-text-color-primary);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;

  i {
    font-size: 18px;
  }

  &:hover {
    background: var(--tx-fill-color-lighter);
  }
}

.store-see-all-title {
  margin: 0;
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
  line-height: 1.2;
  color: var(--tx-text-color-primary);
}

.store-see-all-count {
  font-size: 13px;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-secondary);
}

.store-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(264px, 1fr));
  gap: 10px;
  padding-top: 2px;
  padding-bottom: 12px;
}

/* ==================== Floating Bottom Quick-Install Dock ==================== */
.store-bottom-dock {
  position: absolute;
  left: var(--shell-sidebar-safe-left, 0px);
  right: 0;
  bottom: 0;
  z-index: 5;
  padding: 16px 22px 12px;
  pointer-events: none;
  transition: left 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

:global(.AppShell.is-resizing) .store-bottom-dock {
  transition: none;
}

.store-bottom-dock-backdrop {
  position: absolute;
  inset: -18px 0 0 0;
  z-index: -1;
  pointer-events: none;
  background: linear-gradient(
    to top,
    color-mix(in srgb, var(--shell-bg) 92%, transparent) 0%,
    color-mix(in srgb, var(--shell-bg) 60%, transparent) 60%,
    transparent 100%
  );
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  -webkit-mask-image: linear-gradient(to top, #000 0%, #000 58%, transparent 100%);
  mask-image: linear-gradient(to top, #000 0%, #000 58%, transparent 100%);
}

.store-quick-install {
  pointer-events: auto;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  border-radius: 14px;
  background: color-mix(in srgb, var(--tx-bg-color-overlay) 84%, transparent);
  backdrop-filter: blur(18px) saturate(160%);
  -webkit-backdrop-filter: blur(18px) saturate(160%);
  box-shadow:
    inset 0 0 0 1px color-mix(in srgb, var(--tx-border-color) 72%, transparent),
    0 8px 24px -14px color-mix(in srgb, var(--tx-text-color-primary) 28%, transparent);
}

.store-quick-install-label {
  flex-shrink: 0;
  font-size: 12px;
  font-weight: 500;
  color: var(--tx-text-color-secondary);
  white-space: nowrap;
}

.store-quick-install-input {
  flex: 1;
  min-width: 0;
}

.store-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding-top: 3.5rem;
  padding-bottom: 3.5rem;
  text-align: center;
  color: var(--tx-text-color-secondary);

  .empty-icon {
    width: 56px;
    height: 56px;
    border-radius: 50%;
    background: var(--tx-fill-color-light);
    display: flex;
    align-items: center;
    justify-content: center;
    margin-bottom: 0.75rem;

    i {
      font-size: 1.5rem;
      opacity: 0.6;
    }
  }

  h3 {
    margin: 0 0 0.35rem;
    font-size: 0.95rem;
    font-weight: 600;
    color: var(--tx-text-color-primary);
  }

  p {
    margin: 0;
    font-size: 0.8rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .store-safe-container,
  .store-shelf-header {
    transition: none;
  }
}
</style>
