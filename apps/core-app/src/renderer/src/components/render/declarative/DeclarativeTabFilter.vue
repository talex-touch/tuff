<script setup lang="ts">
import type {
  TuffDeclarativeTabFilter,
  TuffDeclarativeTabOption
} from '@talex-touch/utils/core-box'
import { TxIcon } from '@talex-touch/tuffex/icon'
import {
  sanitizeDeclarativeIcon,
  sanitizeTabFilter,
  validateSwatchColor
} from '@talex-touch/utils/core-box'
import { computed, ref, watch } from 'vue'
import { sanitizePluginSvg } from '../declarative-icon-safety'

defineOptions({ name: 'DeclarativeTabFilter' })

const props = withDefaults(
  defineProps<{
    spec: TuffDeclarativeTabFilter
    modelValue?: string
  }>(),
  {
    modelValue: undefined
  }
)

const emit = defineEmits<{
  (event: 'update:modelValue', tabId: string): void
  (event: 'select', payload: { tab: TuffDeclarativeTabOption; filterId: string }): void
}>()

const sanitized = computed(() =>
  sanitizeTabFilter(props.spec, {
    sanitizeIcon: sanitizeDeclarativeIcon,
    validateColor: validateSwatchColor
  })
)
const tabButtonsRef = ref<HTMLButtonElement[]>([])

const activeId = ref<string>('')

watch(
  [sanitized, () => props.modelValue],
  ([spec, controlled]) => {
    if (!spec) {
      activeId.value = ''
      return
    }
    if (controlled && spec.tabs.some((tab) => tab.id === controlled)) {
      activeId.value = controlled
      return
    }
    if (activeId.value && spec.tabs.some((tab) => tab.id === activeId.value)) {
      return
    }
    activeId.value = spec.activeTabId || spec.tabs[0]?.id || ''
  },
  { immediate: true }
)

function resolveSafeSvgUri(tab: TuffDeclarativeTabOption): string | null {
  if (tab.icon?.type !== 'svg') return null
  const res = sanitizePluginSvg(tab.icon.value)
  return res.ok ? res.dataUri : null
}

function selectTab(tab: TuffDeclarativeTabOption): void {
  const spec = sanitized.value
  if (!spec) return
  activeId.value = tab.id
  emit('update:modelValue', tab.id)
  emit('select', { tab, filterId: spec.id })
}

function handleTabKeydown(event: KeyboardEvent, currentIndex: number): void {
  const spec = sanitized.value
  if (!spec || spec.tabs.length <= 1) return

  const cycle = spec.keyboardCycle !== false
  let nextIndex: number | null = null

  if (event.key === 'ArrowRight') {
    nextIndex = cycle
      ? (currentIndex + 1) % spec.tabs.length
      : Math.min(spec.tabs.length - 1, currentIndex + 1)
  } else if (event.key === 'ArrowLeft') {
    nextIndex = cycle
      ? (currentIndex - 1 + spec.tabs.length) % spec.tabs.length
      : Math.max(0, currentIndex - 1)
  } else if (event.key === 'Home') {
    nextIndex = 0
  } else if (event.key === 'End') {
    nextIndex = spec.tabs.length - 1
  }

  if (nextIndex === null || nextIndex === currentIndex) return
  event.preventDefault()
  event.stopPropagation()
  const nextTab = spec.tabs[nextIndex]
  if (!nextTab) return
  selectTab(nextTab)
  tabButtonsRef.value[nextIndex]?.focus()
}
</script>

<template>
  <div
    v-if="sanitized"
    class="DeclarativeTabFilter"
    role="tablist"
    data-testid="declarative-tab-filter"
    :aria-label="sanitized.ariaLabel || 'Filter tabs'"
  >
    <button
      v-for="(tab, index) in sanitized.tabs"
      :key="tab.id"
      ref="tabButtonsRef"
      type="button"
      role="tab"
      class="DeclarativeTabFilter-Tab"
      :class="{ 'is-active': activeId === tab.id }"
      :aria-selected="activeId === tab.id"
      :tabindex="activeId === tab.id ? 0 : -1"
      :data-tab-id="tab.id"
      @mousedown.prevent
      @click="selectTab(tab)"
      @keydown="handleTabKeydown($event, index)"
    >
      <span v-if="tab.icon?.type === 'class'" class="DeclarativeTabFilter-Icon" aria-hidden="true">
        <TxIcon :icon="{ type: 'class', value: tab.icon.value }" />
      </span>
      <span
        v-else-if="tab.icon?.type === 'emoji'"
        class="DeclarativeTabFilter-Icon"
        aria-hidden="true"
      >
        {{ tab.icon.value }}
      </span>
      <img
        v-else-if="resolveSafeSvgUri(tab)"
        class="DeclarativeTabFilter-SvgIcon"
        :src="resolveSafeSvgUri(tab)!"
        alt=""
        aria-hidden="true"
      />
      <span class="DeclarativeTabFilter-Label">{{ tab.label }}</span>
      <span v-if="tab.count !== undefined" class="DeclarativeTabFilter-Count">
        {{ tab.count }}
      </span>
      <span v-else-if="tab.badge" class="DeclarativeTabFilter-Badge">
        {{ tab.badge }}
      </span>
    </button>
  </div>
</template>

<style scoped lang="scss">
.DeclarativeTabFilter {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  padding: 4px;
  border-radius: 10px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
}

.DeclarativeTabFilter-Tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--tx-text-color-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;

  &:hover {
    color: var(--tx-text-color-primary);
    background: var(--tx-fill-color-light);
  }

  &.is-active {
    background: var(--tx-bg-color);
    color: var(--tx-text-color-primary);
    box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: -1px;
  }
}

.DeclarativeTabFilter-Icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  line-height: 1;
}

.DeclarativeTabFilter-SvgIcon {
  width: 13px;
  height: 13px;
  object-fit: contain;
}

.DeclarativeTabFilter-Label {
  white-space: nowrap;
}

.DeclarativeTabFilter-Count,
.DeclarativeTabFilter-Badge {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-secondary);
}
</style>
