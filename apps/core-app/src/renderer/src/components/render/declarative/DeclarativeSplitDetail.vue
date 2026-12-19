<script setup lang="ts">
import type {
  TuffDeclarativeBarAction,
  TuffDeclarativeSplitDetail,
  TuffDeclarativeSplitItem,
  TuffDeclarativeTabOption
} from '@talex-touch/utils/core-box'
import { TxIcon } from '@talex-touch/tuffex/icon'
import {
  sanitizeDeclarativeIcon,
  sanitizeSplitDetail,
  validateSwatchColor as validateDeclarativeColor
} from '@talex-touch/utils/core-box'
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { validateSwatchColor } from '../declarative-icon-safety'

defineOptions({ name: 'DeclarativeSplitDetail' })

const DeclarativeCodeBlock = defineAsyncComponent(() =>
  import('./DeclarativeCodeBlock.vue').then((m) => m.default)
)
const DeclarativeTabFilter = defineAsyncComponent(() =>
  import('./DeclarativeTabFilter.vue').then((m) => m.default)
)
const DeclarativeActionBar = defineAsyncComponent(() =>
  import('./DeclarativeActionBar.vue').then((m) => m.default)
)

const props = withDefaults(
  defineProps<{
    spec: TuffDeclarativeSplitDetail
    copiedKey?: string | null
  }>(),
  {
    copiedKey: null
  }
)

const emit = defineEmits<{
  (event: 'select', item: TuffDeclarativeSplitItem): void
  (event: 'tabChange', payload: { tab: TuffDeclarativeTabOption; filterId: string }): void
  (event: 'action', action: TuffDeclarativeBarAction): void
  (event: 'copy', payload: { key: string; value: string }): void
}>()

const sanitized = computed(() =>
  sanitizeSplitDetail(props.spec, {
    sanitizeIcon: sanitizeDeclarativeIcon,
    validateColor: validateDeclarativeColor
  })
)
const activeTabId = ref<string>('all')
const selectedId = ref<string>('')

watch(
  sanitized,
  (spec) => {
    if (!spec) {
      activeTabId.value = 'all'
      selectedId.value = ''
      return
    }
    if (spec.tabFilter) {
      activeTabId.value = spec.tabFilter.activeTabId || spec.tabFilter.tabs[0]?.id || 'all'
    } else {
      activeTabId.value = 'all'
    }
    selectedId.value = spec.selectedId || spec.items[0]?.id || ''
  },
  { immediate: true }
)

const filteredItems = computed<TuffDeclarativeSplitItem[]>(() => {
  const spec = sanitized.value
  if (!spec) return []
  if (!spec.tabFilter || !activeTabId.value || activeTabId.value === 'all') {
    return spec.items
  }
  return spec.items.filter((item) => !item.tabId || item.tabId === activeTabId.value)
})

watch(
  filteredItems,
  (list) => {
    if (list.length === 0) {
      selectedId.value = ''
      return
    }
    if (!list.some((item) => item.id === selectedId.value)) {
      selectedId.value = list[0]!.id
    }
  },
  { immediate: true }
)

const selectedItem = computed<TuffDeclarativeSplitItem | null>(
  () =>
    filteredItems.value.find((item) => item.id === selectedId.value) ??
    filteredItems.value[0] ??
    null
)

const groupedRows = computed(() => {
  const groups: Array<{ section: string | null; items: TuffDeclarativeSplitItem[] }> = []
  for (const item of filteredItems.value) {
    const label = item.section || null
    const prev = groups[groups.length - 1]
    if (prev && prev.section === label) {
      prev.items.push(item)
    } else {
      groups.push({ section: label, items: [item] })
    }
  }
  return groups
})

const validatedSwatch = computed(() => {
  const swatch = selectedItem.value?.detail?.swatch
  if (!swatch?.color) return null
  const primary = validateSwatchColor(swatch.color)
  if (!primary.ok) return null
  const secondary = swatch.secondary ? validateSwatchColor(swatch.secondary) : null
  return {
    color: primary.color,
    secondary: secondary?.ok ? secondary.color : null,
    contrast: swatch.contrast || '',
    label: swatch.label || ''
  }
})

const swatchStyle = computed((): Record<string, string> => {
  const swatch = validatedSwatch.value
  if (!swatch) return {}
  if (swatch.secondary) {
    return {
      background: `linear-gradient(135deg, ${swatch.color} 0 50%, ${swatch.secondary} 50% 100%)`
    }
  }
  return { backgroundColor: swatch.color }
})

const SAFE_IMAGE_RE =
  /^(?:data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,|tfile:\/\/|https:\/\/)/i

const safeImageSrc = computed(() => {
  const raw = selectedItem.value?.detail?.image
  if (!raw) return ''
  return SAFE_IMAGE_RE.test(raw) ? raw : ''
})

function selectItem(item: TuffDeclarativeSplitItem): void {
  selectedId.value = item.id
  emit('select', item)
}

function handleTabSelect(payload: { tab: TuffDeclarativeTabOption; filterId: string }): void {
  activeTabId.value = payload.tab.id
  emit('tabChange', payload)
}

function handleListKeydown(event: KeyboardEvent): void {
  const list = filteredItems.value
  if (list.length === 0) return

  const currentIndex = list.findIndex((item) => item.id === selectedId.value)
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    event.stopPropagation()
    const next = list[Math.min(list.length - 1, currentIndex < 0 ? 0 : currentIndex + 1)]
    if (next) selectItem(next)
    return
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    event.stopPropagation()
    const prev = list[Math.max(0, currentIndex <= 0 ? 0 : currentIndex - 1)]
    if (prev) selectItem(prev)
    return
  }
  if (event.key === 'Home') {
    event.preventDefault()
    event.stopPropagation()
    if (list[0]) selectItem(list[0])
    return
  }
  if (event.key === 'End') {
    event.preventDefault()
    event.stopPropagation()
    const last = list[list.length - 1]
    if (last) selectItem(last)
    return
  }
  if (event.key === 'Enter' && selectedItem.value?.actionId) {
    event.preventDefault()
    event.stopPropagation()
    emit('action', {
      id: selectedItem.value.id,
      label: selectedItem.value.title,
      kind: 'execute',
      actionId: selectedItem.value.actionId
    })
  }
}
</script>

<template>
  <section
    v-if="sanitized"
    class="DeclarativeSplitDetail"
    data-testid="declarative-split-detail"
    :aria-label="sanitized.title || 'Split detail view'"
  >
    <header v-if="sanitized.title || sanitized.subtitle" class="DeclarativeSplitDetail-Header">
      <h3 v-if="sanitized.title" class="DeclarativeSplitDetail-Title">{{ sanitized.title }}</h3>
      <p v-if="sanitized.subtitle" class="DeclarativeSplitDetail-Subtitle">
        {{ sanitized.subtitle }}
      </p>
    </header>

    <DeclarativeTabFilter
      v-if="sanitized.tabFilter"
      :spec="sanitized.tabFilter"
      :model-value="activeTabId"
      @select="handleTabSelect"
    />

    <div class="DeclarativeSplitDetail-Grid" :class="`ratio-${sanitized.ratio || '40-60'}`">
      <div
        class="DeclarativeSplitDetail-Master"
        role="listbox"
        tabindex="0"
        data-testid="split-detail-list"
        :aria-label="sanitized.title || 'Items'"
        @keydown="handleListKeydown"
      >
        <p v-if="filteredItems.length === 0" class="DeclarativeSplitDetail-Empty">
          {{ sanitized.emptyMessage || 'No matching items' }}
        </p>

        <template
          v-for="(group, gIdx) in groupedRows"
          :key="`${group.section || 'default'}-${gIdx}`"
        >
          <div v-if="group.section" class="DeclarativeSplitDetail-Section">
            {{ group.section }}
          </div>
          <button
            v-for="item in group.items"
            :key="item.id"
            type="button"
            role="option"
            class="DeclarativeSplitDetail-Row"
            :class="{ 'is-selected': selectedItem?.id === item.id }"
            :aria-selected="selectedItem?.id === item.id"
            :data-split-item-id="item.id"
            @mousedown.prevent
            @click="selectItem(item)"
          >
            <span
              v-if="item.icon?.type === 'class'"
              class="DeclarativeSplitDetail-RowIcon"
              aria-hidden="true"
            >
              <TxIcon :icon="{ type: 'class', value: item.icon.value }" />
            </span>
            <span
              v-else-if="item.icon?.type === 'emoji'"
              class="DeclarativeSplitDetail-RowIcon"
              aria-hidden="true"
            >
              {{ item.icon.value }}
            </span>
            <span class="DeclarativeSplitDetail-RowMain">
              <span class="DeclarativeSplitDetail-RowTitle">{{ item.title }}</span>
              <span v-if="item.subtitle" class="DeclarativeSplitDetail-RowSubtitle">
                {{ item.subtitle }}
              </span>
            </span>
            <span v-if="item.badge" class="DeclarativeSplitDetail-RowBadge">{{ item.badge }}</span>
          </button>
        </template>
      </div>

      <div class="DeclarativeSplitDetail-Preview" data-testid="split-detail-preview">
        <template v-if="selectedItem">
          <div class="DeclarativeSplitDetail-PreviewHeader">
            <h4 class="DeclarativeSplitDetail-PreviewTitle">
              {{ selectedItem.detail?.title || selectedItem.title }}
            </h4>
            <p
              v-if="selectedItem.detail?.subtitle || selectedItem.subtitle"
              class="DeclarativeSplitDetail-PreviewSubtitle"
            >
              {{ selectedItem.detail?.subtitle || selectedItem.subtitle }}
            </p>
          </div>

          <div v-if="validatedSwatch" class="DeclarativeSplitDetail-Swatch">
            <div class="DeclarativeSplitDetail-SwatchBox" :style="swatchStyle" />
            <div class="DeclarativeSplitDetail-SwatchMeta">
              <span>{{ validatedSwatch.color }}</span>
              <span v-if="validatedSwatch.contrast">{{ validatedSwatch.contrast }}</span>
            </div>
          </div>

          <div v-if="safeImageSrc" class="DeclarativeSplitDetail-ImageStage">
            <img
              class="DeclarativeSplitDetail-Image"
              :src="safeImageSrc"
              :alt="selectedItem.detail?.title || selectedItem.title"
            />
          </div>

          <p v-if="selectedItem.detail?.summary" class="DeclarativeSplitDetail-Summary">
            {{ selectedItem.detail.summary }}
          </p>

          <DeclarativeCodeBlock
            v-if="selectedItem.detail?.codeBlock"
            :spec="selectedItem.detail.codeBlock"
            :copied-key="copiedKey"
            :copy-key="`split-code:${selectedItem.id}`"
            @copy="emit('copy', $event)"
          />

          <dl v-if="selectedItem.detail?.metadata?.length" class="DeclarativeSplitDetail-Meta">
            <div
              v-for="(row, idx) in selectedItem.detail.metadata"
              :key="`${row.label}-${idx}`"
              class="DeclarativeSplitDetail-MetaRow"
            >
              <dt class="DeclarativeSplitDetail-MetaLabel">{{ row.label }}</dt>
              <dd class="DeclarativeSplitDetail-MetaValue">
                <button
                  v-if="row.copyable"
                  type="button"
                  class="DeclarativeSplitDetail-MetaCopy"
                  @mousedown.prevent
                  @click="
                    emit('copy', { key: `split-meta:${selectedItem.id}:${idx}`, value: row.value })
                  "
                >
                  <span>{{ row.value }}</span>
                  <i
                    :class="
                      copiedKey === `split-meta:${selectedItem.id}:${idx}`
                        ? 'i-ri-check-line'
                        : 'i-ri-file-copy-line'
                    "
                    aria-hidden="true"
                  />
                </button>
                <span v-else>{{ row.value }}</span>
              </dd>
            </div>
          </dl>

          <DeclarativeActionBar
            v-if="selectedItem.detail?.actionBar"
            :spec="selectedItem.detail.actionBar"
            :copied-key="copiedKey"
            @action="emit('action', $event)"
          />
        </template>

        <p v-else class="DeclarativeSplitDetail-Empty">
          {{ sanitized.emptyMessage || 'Select an item to preview' }}
        </p>
      </div>
    </div>

    <DeclarativeActionBar
      v-if="sanitized.actionBar"
      :spec="sanitized.actionBar"
      :copied-key="copiedKey"
      @action="emit('action', $event)"
    />
  </section>
</template>

<style scoped lang="scss">
.DeclarativeSplitDetail {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.DeclarativeSplitDetail-Header {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.DeclarativeSplitDetail-Title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.DeclarativeSplitDetail-Subtitle {
  margin: 0;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.DeclarativeSplitDetail-Grid {
  display: grid;
  gap: 10px;
  min-height: 180px;

  &.ratio-40-60 {
    grid-template-columns: minmax(0, 40%) minmax(0, 60%);
  }

  &.ratio-35-65 {
    grid-template-columns: minmax(0, 35%) minmax(0, 65%);
  }

  &.ratio-50-50 {
    grid-template-columns: minmax(0, 50%) minmax(0, 50%);
  }
}

.DeclarativeSplitDetail-Master,
.DeclarativeSplitDetail-Preview {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px;
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  background: var(--tx-bg-color);
}

.DeclarativeSplitDetail-Master {
  max-height: 320px;
  overflow-y: auto;

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: -1px;
  }
}

.DeclarativeSplitDetail-Section {
  padding: 4px 6px 2px;
  font-size: 11px;
  font-weight: 600;
  color: var(--tx-text-color-secondary);
}

.DeclarativeSplitDetail-Row {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 6px 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--tx-text-color-primary);
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--tx-fill-color-light);
  }

  &.is-selected {
    background: var(--tx-fill-color-lighter);
    box-shadow: inset 0 0 0 1px var(--tx-border-color);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: -1px;
  }
}

.DeclarativeSplitDetail-RowIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  font-size: 14px;
  color: var(--tx-text-color-secondary);
}

.DeclarativeSplitDetail-RowMain {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}

.DeclarativeSplitDetail-RowTitle {
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.DeclarativeSplitDetail-RowSubtitle {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.DeclarativeSplitDetail-RowBadge {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-secondary);
  font-size: 10px;
}

.DeclarativeSplitDetail-PreviewHeader {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.DeclarativeSplitDetail-PreviewTitle {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
  overflow-wrap: anywhere;
}

.DeclarativeSplitDetail-PreviewSubtitle,
.DeclarativeSplitDetail-Summary {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--tx-text-color-secondary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.DeclarativeSplitDetail-Swatch {
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 8px;
  overflow: hidden;
}

.DeclarativeSplitDetail-SwatchBox {
  height: 56px;
}

.DeclarativeSplitDetail-SwatchMeta {
  display: flex;
  justify-content: space-between;
  padding: 6px 8px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 11px;
  color: var(--tx-text-color-primary);
}

.DeclarativeSplitDetail-ImageStage {
  display: flex;
  justify-content: center;
  padding: 8px;
  border-radius: 8px;
  background: var(--tx-fill-color-lighter);
}

.DeclarativeSplitDetail-Image {
  max-width: 100%;
  max-height: 140px;
  object-fit: contain;
  border-radius: 6px;
}

.DeclarativeSplitDetail-Meta {
  margin: 0;
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 8px;
  overflow: hidden;
}

.DeclarativeSplitDetail-MetaRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  font-size: 12px;

  & + & {
    border-top: 1px solid var(--tx-border-color-lighter);
  }
}

.DeclarativeSplitDetail-MetaLabel {
  color: var(--tx-text-color-secondary);
}

.DeclarativeSplitDetail-MetaValue {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  color: var(--tx-text-color-primary);
}

.DeclarativeSplitDetail-MetaCopy {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
}

.DeclarativeSplitDetail-Empty {
  margin: 0;
  padding: 12px 6px;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
  text-align: center;
}
</style>
