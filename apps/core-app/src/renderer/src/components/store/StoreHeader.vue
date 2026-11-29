<script setup lang="ts" name="StoreHeader">
import type { StoreProviderResultMeta, StoreProviderType } from '@talex-touch/utils/store'
import { isTransportFailureError } from '@talex-touch/utils/network'
import { TxFlatRadio, TxFlatRadioItem } from '@talex-touch/tuffex/flat-radio'
import { TxRadio, TxRadioGroup } from '@talex-touch/tuffex/radio'
import { TxSelect, TxSelectItem } from '@talex-touch/tuffex/select'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import FlipDialog from '~/components/base/dialog/FlipDialog.vue'
import FlatCompletion from '~/components/base/input/FlatCompletion.vue'
import { describeFailure, unwrapTransportFailure } from '~/utils/failure-text'

export type StoreSortKey = 'default' | 'popular' | 'latest' | 'name'

export interface StoreSourceOption {
  id: string
  label: string
}

const props = defineProps<{
  loading: boolean
  sourcesCount: number
  disabledSourcesCount?: number
  showCliTab?: boolean
  showPublisherTab?: boolean
  sourceOptions?: StoreSourceOption[]
  providerStats?: {
    total: number
    success: number
    failed: number
    totalPlugins: number
  }
  providerDetails?: StoreProviderResultMeta[]
}>()

const emit = defineEmits<{
  'open-source-editor': [source: HTMLElement | null]
  search: [query: string]
}>()

const { t } = useI18n()

const showErrorDrawer = ref(false)
const errorDrawerSource = ref<HTMLElement | null>(null)

function handleSearch(query: string): void {
  emit('search', query)
}

function openErrorDetails(event?: MouseEvent): void {
  event?.stopPropagation()
  if (event?.currentTarget instanceof HTMLElement) {
    errorDrawerSource.value = event.currentTarget
  }
  showErrorDrawer.value = true
}

// What a store source reports when it could not be read (`modules/store`), by the code it leads with.
const SOURCE_FAILURE_KEYS: Record<string, string> = {
  STORE_PROVIDER_UNSUPPORTED: 'unsupported',
  STORE_HTTP_INVALID_URL: 'addressInvalid',
  STORE_HTTP_UNSUPPORTED_PROTOCOL: 'addressInvalid',
  STORE_NEXUS_API_URL_REQUIRED: 'addressInvalid',
  STORE_NEXUS_INVALID_JSON: 'unreadable',
  STORE_NEXUS_INVALID_MANIFEST: 'unreadable',
  STORE_TPEX_API_INVALID_RESPONSE: 'unreadable',
  STORE_NEXUS_LEGACY_MANIFEST_UNSUPPORTED: 'legacyManifest',
  STORE_NEXUS_PACKAGE_URL_REQUIRED: 'packageUrlMissing',
  STORE_GITHUB_RATE_LIMITED: 'rateLimited'
}
const SOURCE_FAILURE_CODE = /^STORE_[A-Z_]+/
const REQUEST_FAILED_PREFIX = /^STORE_NEXUS_REQUEST_FAILED(?::\s*|$)/

function requestFailureReason(failure: string): string | null {
  const status = /^STORE_HTTP_STATUS_(\d{3})$/.exec(failure)?.[1]
  if (status) return t('common.failures.httpStatus', { status })
  if (isTransportFailureError(new Error(failure))) return t('store.sourceFailures.unreachable')
  const worded = describeFailure(failure, t, '')
  return worded && worded !== failure ? worded : null
}

function describeSourceFailure(error: string): string {
  const failure = unwrapTransportFailure(error)
  const code = SOURCE_FAILURE_CODE.exec(failure)?.[0]
  const key = code ? SOURCE_FAILURE_KEYS[code] : undefined
  if (key) return t(`store.sourceFailures.${key}`)
  const request = unwrapTransportFailure(failure.replace(REQUEST_FAILED_PREFIX, ''))
  return (request && requestFailureReason(request)) || t('store.sourceFailures.failed')
}

function openSourceEditor(event?: MouseEvent): void {
  const source = event?.currentTarget instanceof HTMLElement ? event.currentTarget : null
  emit('open-source-editor', source)
}

const installFilter = defineModel<'all' | 'not-installed' | 'installed'>('installFilter', {
  default: 'all'
})
const sourceFilter = defineModel<string>('sourceFilter', { default: '' })
const sortBy = defineModel<StoreSortKey>('sortBy', { default: 'default' })
const tabs = defineModel<'store' | 'installed' | 'publisher' | 'docs' | 'cli'>('tabs', {
  default: 'store'
})

const resolvedSourceOptions = computed(() => props.sourceOptions ?? [])

const sortOptions = computed<Array<{ value: StoreSortKey; label: string }>>(() => [
  { value: 'default', label: t('store.sort.default') },
  { value: 'popular', label: t('store.sort.popular') },
  { value: 'latest', label: t('store.sort.latest') },
  { value: 'name', label: t('store.sort.name') }
])

const hasProviderFailure = computed(() =>
  Boolean(props.providerStats && props.providerStats.failed > 0)
)
const disabledCount = computed(() => Math.max(0, props.disabledSourcesCount ?? 0))

const sourcesTooltip = computed(() => {
  const parts: string[] = [t('store.sourceCount', { count: props.sourcesCount })]
  if (props.providerStats) {
    if (props.providerStats.failed > 0) {
      parts.push(`${props.providerStats.success} ✓ / ${props.providerStats.failed} ✕`)
    } else {
      parts.push(`${props.providerStats.success} ✓`)
    }
  }
  if (disabledCount.value > 0) {
    parts.push(t('store.discover.moreSourcesTitle', { count: disabledCount.value }))
  }
  parts.push(t('store.sourceEditor.subtitle'))
  return parts.join(' · ')
})

function resolveProviderTypeLabel(type: StoreProviderType): string {
  switch (type) {
    case 'tpexApi':
      return t('store.sourceEditor.providerTypes.tpexApi')
    case 'nexusStore':
      return t('store.sourceEditor.providerTypes.nexusStore')
    case 'repository':
      return t('store.sourceEditor.providerTypes.repository')
    case 'npmPackage':
      return t('store.sourceEditor.providerTypes.npmPackage')
    default:
      return type
  }
}
</script>

<template>
  <header class="StoreHeader">
    <div class="StoreHeader-Backdrop" aria-hidden="true" />
    <div class="StoreHeader-Bar">
      <TxRadioGroup v-model="tabs" class="StoreHeader-Tabs" glass>
        <TxRadio value="store" :label="t('store.market')" />
        <TxRadio value="installed" :label="t('store.installed')" />
        <TxRadio v-if="showPublisherTab" value="publisher" :label="t('store.publisher.tab')" />
        <TxRadio value="docs" :label="t('store.docs')" />
        <TxRadio v-if="showCliTab" value="cli" :label="t('store.cli')" />
      </TxRadioGroup>

      <div v-if="tabs === 'store'" class="StoreHeader-Controls shell-chrome-safe-inline-end">
        <FlatCompletion
          icon="i-ri-search-line"
          :fetch="() => []"
          :placeholder="t('store.searchPlaceholder')"
          class="StoreHeader-Search"
          @search="handleSearch"
        />

        <TxSelect
          v-if="resolvedSourceOptions.length > 1"
          v-model="sourceFilter"
          class="StoreHeader-Select is-source"
          :placeholder="t('store.allSources')"
          :dropdown-max-height="240"
        >
          <TxSelectItem value="" :label="t('store.allSources')" />
          <TxSelectItem
            v-for="source in resolvedSourceOptions"
            :key="source.id"
            :value="source.id"
            :label="source.label"
          />
        </TxSelect>

        <TxSelect
          v-model="sortBy"
          class="StoreHeader-Select is-sort"
          :placeholder="t('store.sort.label')"
          :dropdown-max-height="200"
        >
          <TxSelectItem
            v-for="option in sortOptions"
            :key="option.value"
            :value="option.value"
            :label="option.label"
          />
        </TxSelect>

        <TxFlatRadio v-model="installFilter" class="StoreHeader-InstallFilter" size="sm">
          <TxFlatRadioItem value="all" icon="i-ri-apps-2-line" />
          <TxFlatRadioItem value="not-installed" icon="i-ri-download-line" />
          <TxFlatRadioItem value="installed" icon="i-ri-check-double-line" />
        </TxFlatRadio>

        <!-- Single minimalist Sources icon trigger (merges count, health dot, disabled hint, and source manager) -->
        <button
          type="button"
          class="StoreHeader-SourcesIconBtn"
          :class="{
            'has-disabled': disabledCount > 0 && !hasProviderFailure,
            'has-error': hasProviderFailure
          }"
          :title="sourcesTooltip"
          :aria-label="sourcesTooltip"
          @click="hasProviderFailure ? openErrorDetails($event) : openSourceEditor($event)"
          @contextmenu.prevent="openSourceEditor($event)"
        >
          <i class="i-ri-stack-line" aria-hidden="true" />
          <span
            v-if="hasProviderFailure || disabledCount > 0"
            class="StoreHeader-SourcesDot"
            :class="hasProviderFailure ? 'is-error' : 'is-hint'"
            aria-hidden="true"
          />
        </button>
      </div>
    </div>
  </header>

  <!-- Error Details Drawer -->
  <FlipDialog
    v-model="showErrorDrawer"
    :reference="errorDrawerSource"
    :header-title="t('store.errorDetails')"
    size="lg"
  >
    <template #default>
      <div class="error-drawer">
        <div class="error-drawer-content">
          <div v-if="providerDetails?.length" class="provider-list">
            <div
              v-for="provider in providerDetails"
              :key="provider.providerId"
              class="provider-item"
              :class="{ 'is-error': !provider.success }"
            >
              <div class="provider-header">
                <span class="provider-name">{{
                  provider.providerName || t('store.providerUnknown')
                }}</span>
                <span class="provider-type">{{
                  resolveProviderTypeLabel(provider.providerType)
                }}</span>
              </div>
              <div class="provider-status-row">
                <TxStatusBadge
                  :text="provider.success ? t('store.statusSuccess') : t('store.statusFailed')"
                  :status="provider.success ? 'success' : 'danger'"
                  size="sm"
                />
                <span class="item-count">{{
                  t('store.pluginCount', { count: provider.itemCount })
                }}</span>
              </div>
              <div v-if="!provider.success && provider.error" class="error-message">
                <p>{{ describeSourceFailure(provider.error) }}</p>
                <code>{{ provider.error }}</code>
              </div>
            </div>
          </div>
          <div v-else class="empty-state">
            {{ t('store.noProviderData') }}
          </div>
        </div>
      </div>
    </template>
  </FlipDialog>
</template>

<style scoped lang="scss">
/**
 * Single-row floating Store header pinned to the right of `--shell-sidebar-safe-left` (leaving
 * the sidebar strip completely clear for native macOS window refraction) with a progressive
 * top-down gradient blur so scrolling shelves glide softly underneath.
 */
.StoreHeader {
  position: absolute;
  top: 0;
  left: var(--shell-sidebar-safe-left, 0px);
  right: 0;
  z-index: 6;
  pointer-events: none;
  transition: left 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

:global(.AppShell.is-resizing) .StoreHeader {
  transition: none;
}

.StoreHeader-Backdrop {
  position: absolute;
  inset: 0 0 -14px 0;
  z-index: -1;
  pointer-events: none;
  background: linear-gradient(
    to bottom,
    color-mix(in srgb, var(--shell-bg) 90%, transparent) 0%,
    color-mix(in srgb, var(--shell-bg) 62%, transparent) 58%,
    transparent 100%
  );
  backdrop-filter: blur(22px) saturate(165%);
  -webkit-backdrop-filter: blur(22px) saturate(165%);
  -webkit-mask-image: linear-gradient(to bottom, #000 0%, #000 58%, transparent 100%);
  mask-image: linear-gradient(to bottom, #000 0%, #000 58%, transparent 100%);
}

/**
 * The store page reaches the top of the main area, so this row is the only drag handle the window
 * has on that side: `.AppShell-View` turns dragging off for the whole view, and `ShellChromeBar`
 * covers the sidebar column alone.
 */
.StoreHeader-Bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 18px 6px;
  min-width: 0;
  pointer-events: auto;
  -webkit-app-region: drag;
}

.StoreHeader-Tabs,
.StoreHeader-Controls {
  -webkit-app-region: no-drag;
}

.StoreHeader-Tabs {
  flex-shrink: 0;
}

.StoreHeader-Controls {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  min-width: 0;
  flex: 1 1 auto;
  flex-wrap: nowrap;
}

.StoreHeader-Search {
  flex: 0 1 172px;
  min-width: 118px;
  transition: flex-basis 0.2s ease;

  &:focus-within {
    flex-basis: 210px;
  }

  :deep(.tx-input) {
    width: 100%;
    margin: 0;
  }

  :deep(.tx-input__wrapper) {
    height: 28px;
    border-radius: 999px;
    background: color-mix(in srgb, var(--tx-bg-color-overlay) 78%, transparent);
  }
}

.StoreHeader-Select :deep(.tx-input__inner) {
  height: 28px;
  font-size: 12px;
}

.StoreHeader-Select.is-source {
  width: 104px;
  flex-shrink: 0;
}

.StoreHeader-Select.is-sort {
  width: 78px;
  flex-shrink: 0;
}

.StoreHeader-InstallFilter {
  min-height: 26px;
  flex-shrink: 0;

  :deep(.tx-flat-radio-item) {
    min-width: 30px;
  }
}

.StoreHeader-SourcesIconBtn {
  position: relative;
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  padding: 0;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--tx-border-color) 72%, transparent);
  background: color-mix(in srgb, var(--tx-bg-color-overlay) 82%, transparent);
  color: var(--tx-text-color-regular);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition:
    background 0.16s ease,
    border-color 0.16s ease,
    color 0.16s ease;

  i {
    font-size: 14px;
  }

  &:hover {
    background: var(--tx-bg-color-overlay);
    border-color: color-mix(in srgb, var(--tx-color-primary) 38%, var(--tx-border-color));
    color: var(--tx-text-color-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 2px;
  }

  &.has-error {
    border-color: color-mix(in srgb, var(--tx-color-danger) 42%, var(--tx-border-color));
    color: var(--tx-color-danger);
  }
}

.StoreHeader-SourcesDot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  box-shadow: 0 0 0 1.5px var(--tx-bg-color-overlay);

  &.is-hint {
    background: var(--tx-color-primary);
  }

  &.is-error {
    background: var(--tx-color-danger);
  }
}

.error-drawer {
  display: flex;
  flex-direction: column;
  max-height: 80vh;
}

.error-drawer-content {
  padding: 0.5rem;
}

.provider-list {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.provider-item {
  padding: 0.75rem;
  border-radius: 8px;
  background: var(--tx-fill-color-lighter);
  border: 1px solid var(--tx-border-color-lighter);

  &.is-error {
    border-color: var(--tx-color-danger-light-5);
    background: var(--tx-color-danger-light-9);
  }
}

.provider-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 0.5rem;
}

.provider-name {
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.provider-type {
  font-size: 0.75rem;
  padding: 0.125rem 0.5rem;
  border-radius: 999px;
  background: var(--tx-fill-color);
  color: var(--tx-text-color-secondary);
}

.provider-status-row {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 0.5rem;
}

.item-count {
  font-size: 0.75rem;
  color: var(--tx-text-color-secondary);
}

.error-message {
  margin-top: 0.5rem;
  padding: 0.5rem;
  border-radius: 4px;
  background: var(--tx-fill-color-dark);
  overflow-x: auto;

  p {
    margin: 0 0 0.25rem;
    font-size: 0.8125rem;
    color: var(--tx-text-color-primary);
  }

  code {
    font-size: 0.75rem;
    color: var(--tx-color-danger);
    word-break: break-all;
    white-space: pre-wrap;
  }
}

.empty-state {
  text-align: center;
  padding: 2rem;
  color: var(--tx-text-color-secondary);
}
</style>
