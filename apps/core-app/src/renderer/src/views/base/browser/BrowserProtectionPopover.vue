<script setup lang="ts">
import type { BrowserDarkModeMode } from '@talex-touch/utils/transport/sdk/domains/browser'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxPopover } from '@talex-touch/tuffex/popover'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { computed, onActivated, onBeforeUnmount, onDeactivated, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  isHostInProtectionList,
  useBrowserProtection
} from '~/modules/browser-workspace/useBrowserProtection'

const props = defineProps<{
  active: boolean
  tabId?: string
  currentHost?: string
}>()

const emit = defineEmits<{
  'overlay-change': [open: boolean]
}>()

const { t } = useI18n()
const {
  state,
  pending,
  error,
  setAdblockEnabled,
  toggleAdblockHost,
  setDarkMode,
  toggleDarkModeHost
} = useBrowserProtection()

const alive = ref(true)
const active = computed(() => props.active && alive.value)
const open = ref(false)
const panel = ref<HTMLElement | null>(null)
const triggerButton = ref<HTMLButtonElement | null>(null)

const hasState = computed(() => state.value !== null)
const controlsDisabled = computed(() => !active.value || pending.value || !hasState.value)
const normalizedHost = computed(() => (props.currentHost ?? '').trim().toLowerCase())
const adblockEnabled = computed(() => state.value?.adblock.enabled ?? false)
const adblockSiteDisabled = computed(() =>
  isHostInProtectionList(normalizedHost.value, state.value?.adblock.disabledHosts)
)
const adblockActiveOnPage = computed(
  () => hasState.value && adblockEnabled.value && !adblockSiteDisabled.value
)
const blockedCount = computed(() => {
  if (!props.tabId) return 0
  return state.value?.adblock.blockedByTab[props.tabId] ?? 0
})
const formattedBlockedCount = computed(() =>
  blockedCount.value > 99 ? '99+' : String(blockedCount.value)
)
const totalBlocked = computed(() => state.value?.adblock.totalBlocked ?? 0)
const ruleCount = computed(() => state.value?.adblock.ruleCount ?? 0)

const darkMode = computed<BrowserDarkModeMode | null>(() => state.value?.darkMode.mode ?? null)
const darkModeSiteExcluded = computed(() =>
  isHostInProtectionList(normalizedHost.value, state.value?.darkMode.excludedHosts)
)
const darkModeOptions: Array<{ value: BrowserDarkModeMode; labelKey: string }> = [
  { value: 'off', labelKey: 'browser.protection.darkModeOff' },
  { value: 'auto', labelKey: 'browser.protection.darkModeAuto' },
  { value: 'force', labelKey: 'browser.protection.darkModeForce' }
]

const adblockSummary = computed(() => {
  if (!hasState.value) {
    return error.value ? t('browser.protection.unavailable') : t('browser.protection.loading')
  }
  if (!adblockEnabled.value) return t('browser.protection.adblockDisabled')
  if (normalizedHost.value && adblockSiteDisabled.value)
    return t('browser.protection.adblockPausedSite')
  if (blockedCount.value > 0)
    return t('browser.protection.blockedOnPage', { count: blockedCount.value })
  return t('browser.protection.adblockReady', { count: ruleCount.value })
})

const darkModeSummary = computed(() => {
  if (!hasState.value || darkMode.value === null) {
    return error.value ? t('browser.protection.unavailable') : t('browser.protection.loading')
  }
  if (darkMode.value === 'off') return t('browser.protection.darkModeDescOff')
  if (darkMode.value === 'force') return t('browser.protection.darkModeDescForce')
  return t('browser.protection.darkModeDescAuto')
})

const triggerLabel = computed(() =>
  blockedCount.value > 0
    ? t('browser.protection.triggerLabelWithCount', { count: blockedCount.value })
    : t('browser.protection.triggerLabel')
)

function togglePopover(): void {
  if (!active.value) return
  open.value = !open.value
}

function closePopover(): void {
  open.value = false
  emit('overlay-change', false)
}

function onPanelKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    open.value = false
  }
}

function onDarkModeKeydown(event: KeyboardEvent, index: number): void {
  let nextIndex = index
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    nextIndex = (index + 1) % darkModeOptions.length
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    nextIndex = (index - 1 + darkModeOptions.length) % darkModeOptions.length
  } else {
    return
  }
  event.preventDefault()
  const nextOption = darkModeOptions[nextIndex]
  if (nextOption) void selectDarkMode(nextOption.value)
}

async function onToggleGlobalAdblock(nextValue: boolean): Promise<void> {
  if (controlsDisabled.value) return
  await setAdblockEnabled(nextValue)
}

async function onToggleSiteAdblock(enabledForSite: boolean): Promise<void> {
  if (controlsDisabled.value || !normalizedHost.value) return
  await toggleAdblockHost(normalizedHost.value, !enabledForSite)
}

async function selectDarkMode(mode: BrowserDarkModeMode): Promise<void> {
  if (controlsDisabled.value || darkMode.value === mode) return
  await setDarkMode(mode)
}

async function onToggleSiteDarkMode(enabledForSite: boolean): Promise<void> {
  if (controlsDisabled.value || !normalizedHost.value) return
  await toggleDarkModeHost(normalizedHost.value, !enabledForSite)
}

// Synchronous notification hides the native guest WebContentsView before the popover paints.
watch(
  open,
  (value) => {
    emit('overlay-change', active.value && value)
    if (!value && active.value && panel.value?.contains(document.activeElement)) {
      triggerButton.value?.focus()
    }
  },
  { flush: 'sync' }
)

watch(
  active,
  (value) => {
    if (!value) closePopover()
  },
  { immediate: true, flush: 'sync' }
)

onActivated(() => {
  alive.value = true
})

onDeactivated(() => {
  alive.value = false
  closePopover()
})

onBeforeUnmount(() => {
  alive.value = false
  closePopover()
})
</script>

<template>
  <div class="BrowserProtection flex-none" style="-webkit-app-region: no-drag">
    <TxPopover
      v-model="open"
      trigger="manual"
      placement="bottom-end"
      :disabled="!active"
      :width="304"
      :max-width="340"
      :keep-alive-content="false"
      :animation="{ type: 'none', duration: 0, closeDuration: 0 }"
      panel-background="solid"
      :panel-radius="12"
      :panel-padding="12"
    >
      <template #reference>
        <button
          ref="triggerButton"
          type="button"
          class="BrowserProtection-Trigger inline-flex h-7.5 items-center gap-1 rounded-full border border-transparent px-2 text-xs transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tx-color-primary)]"
          :class="
            open
              ? 'bg-[var(--tx-fill-color-light)] border-[var(--tx-border-color-light)]'
              : 'hover:bg-[var(--tx-fill-color-light)]'
          "
          :disabled="!active"
          :aria-label="triggerLabel"
          :title="triggerLabel"
          aria-haspopup="dialog"
          :aria-expanded="open"
          data-testid="browser-protection-trigger"
          @click="togglePopover"
        >
          <span
            class="text-[15px]"
            :class="
              adblockActiveOnPage
                ? 'i-ri-shield-check-line text-[var(--tx-color-primary)]'
                : 'i-ri-shield-line text-[var(--tx-text-color-secondary)]'
            "
            aria-hidden="true"
          />
          <span
            v-if="blockedCount > 0"
            class="min-w-[16px] rounded-full bg-[var(--tx-fill-color)] px-1 py-0.5 text-center text-[10px] font-medium leading-none tabular-nums text-[var(--tx-text-color-primary)]"
            data-testid="browser-protection-badge"
          >
            {{ formattedBlockedCount }}
          </span>
        </button>
      </template>

      <div
        ref="panel"
        role="dialog"
        :aria-label="t('browser.protection.title')"
        class="flex min-w-0 flex-col gap-3 text-[var(--tx-text-color-primary)]"
        data-testid="browser-protection-panel"
        @keydown="onPanelKeydown"
      >
        <div class="flex items-center gap-2">
          <strong class="min-w-0 flex-1 truncate text-[13px] font-semibold">
            {{ t('browser.protection.title') }}
          </strong>
          <span
            v-if="normalizedHost"
            class="max-w-[136px] truncate rounded-md bg-[var(--tx-fill-color-lighter)] px-1.5 py-0.5 text-[11px] text-[var(--tx-text-color-secondary)]"
            :title="normalizedHost"
            data-testid="browser-protection-host"
          >
            {{ normalizedHost }}
          </span>
          <TxButton
            variant="ghost"
            size="sm"
            icon="i-ri-close-line"
            :aria-label="t('browser.protection.close')"
            @click="open = false"
          />
        </div>

        <p
          v-if="error"
          role="alert"
          class="m-0 rounded-lg bg-[var(--tx-color-danger-light-9)] px-2.5 py-1.5 text-xs text-[var(--tx-color-danger)]"
        >
          {{ error }}
        </p>

        <!-- Ad & tracker blocker -->
        <div class="flex flex-col gap-2.5">
          <div class="flex items-center justify-between gap-3">
            <div class="min-w-0 flex-1">
              <div class="text-xs font-medium text-[var(--tx-text-color-primary)]">
                {{ t('browser.protection.adblockTitle') }}
              </div>
              <div
                class="mt-0.5 text-[11px] leading-snug text-[var(--tx-text-color-secondary)]"
                data-testid="browser-protection-adblock-summary"
              >
                {{ adblockSummary }}
              </div>
            </div>
            <TxSwitch
              size="small"
              :model-value="adblockEnabled"
              :disabled="controlsDisabled"
              :aria-label="t('browser.protection.adblockTitle')"
              data-testid="browser-adblock-global-switch"
              @update:model-value="onToggleGlobalAdblock"
            />
          </div>

          <div
            v-if="hasState && normalizedHost && adblockEnabled"
            class="flex items-center justify-between gap-3 rounded-lg bg-[var(--tx-fill-color-lighter)] px-2.5 py-2"
          >
            <span class="min-w-0 flex-1 truncate text-xs text-[var(--tx-text-color-regular)]">
              {{ t('browser.protection.adblockSiteToggle', { host: normalizedHost }) }}
            </span>
            <TxSwitch
              size="small"
              :model-value="!adblockSiteDisabled"
              :disabled="controlsDisabled"
              :aria-label="t('browser.protection.adblockSiteToggle', { host: normalizedHost })"
              data-testid="browser-adblock-site-switch"
              @update:model-value="onToggleSiteAdblock"
            />
          </div>

          <div
            v-if="totalBlocked > 0"
            class="text-[11px] tabular-nums text-[var(--tx-text-color-secondary)]"
            data-testid="browser-protection-total-blocked"
          >
            {{ t('browser.protection.totalBlocked', { count: totalBlocked }) }}
          </div>
        </div>

        <div class="h-px bg-[var(--tx-border-color-lighter)]" />

        <!-- Smart dark mode -->
        <div class="flex flex-col gap-2.5">
          <div class="min-w-0">
            <div class="text-xs font-medium text-[var(--tx-text-color-primary)]">
              {{ t('browser.protection.darkModeTitle') }}
            </div>
            <div class="mt-0.5 text-[11px] leading-snug text-[var(--tx-text-color-secondary)]">
              {{ darkModeSummary }}
            </div>
          </div>

          <div
            role="radiogroup"
            :aria-label="t('browser.protection.darkModeTitle')"
            class="grid grid-cols-3 gap-1 rounded-lg bg-[var(--tx-fill-color-lighter)] p-1"
            data-testid="browser-dark-mode-group"
          >
            <button
              v-for="(option, index) in darkModeOptions"
              :key="option.value"
              type="button"
              role="radio"
              :aria-checked="hasState && darkMode === option.value"
              :disabled="controlsDisabled"
              class="rounded-md px-2 py-1 text-xs font-medium transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--tx-color-primary)]"
              :class="
                hasState && darkMode === option.value
                  ? 'bg-[var(--tx-bg-color)] text-[var(--tx-text-color-primary)] shadow-xs'
                  : 'text-[var(--tx-text-color-secondary)] hover:text-[var(--tx-text-color-primary)]'
              "
              :data-testid="`browser-dark-mode-${option.value}`"
              @click="selectDarkMode(option.value)"
              @keydown="onDarkModeKeydown($event, index)"
            >
              {{ t(option.labelKey) }}
            </button>
          </div>

          <div
            v-if="hasState && normalizedHost && darkMode !== 'off'"
            class="flex items-center justify-between gap-3 rounded-lg bg-[var(--tx-fill-color-lighter)] px-2.5 py-2"
          >
            <span class="min-w-0 flex-1 truncate text-xs text-[var(--tx-text-color-regular)]">
              {{ t('browser.protection.darkModeSiteToggle', { host: normalizedHost }) }}
            </span>
            <TxSwitch
              size="small"
              :model-value="!darkModeSiteExcluded"
              :disabled="controlsDisabled"
              :aria-label="t('browser.protection.darkModeSiteToggle', { host: normalizedHost })"
              data-testid="browser-dark-mode-site-switch"
              @update:model-value="onToggleSiteDarkMode"
            />
          </div>
        </div>
      </div>
    </TxPopover>
  </div>
</template>
