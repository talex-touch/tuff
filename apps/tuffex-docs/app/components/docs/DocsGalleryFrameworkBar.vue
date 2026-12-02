<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { hasWindow } from '@talex-touch/utils/env'
import DocsFrameworkSwitcher from './DocsFrameworkSwitcher.vue'
import type { PackageManager } from '~/utils/docs-install-command'
import type { DocsSuiteKey } from '~/utils/docs-suites'
import { formatInstallCommand } from '~/utils/docs-install-command'
import { DOCS_FRAMEWORK_META } from '~/utils/tuffex-component-slug'
import { useDocsFramework } from '~/composables/useDocsFramework'

const props = defineProps<{
  suite: Exclude<DocsSuiteKey, 'concepts' | 'templates'>
  version: string
}>()

const DEFAULT_FULL_SWITCHER_WIDTH = 228
const BAR_GAP_PX = 8
const COMPACT_HYSTERESIS_PX = 8

const { t } = useI18n()
const { framework } = useDocsFramework()
const packageManager = useState<PackageManager>('docs-install-manager', () => 'pnpm')

const barRootRef = ref<HTMLElement | null>(null)
const barRef = ref<HTMLElement | null>(null)
const installRef = ref<HTMLButtonElement | null>(null)
const installCodeRef = ref<HTMLElement | null>(null)
const switcherWrapRef = ref<HTMLElement | null>(null)
const versionRef = ref<HTMLElement | null>(null)
const compactSwitcher = ref(false)

let cachedFullSwitcherWidth = DEFAULT_FULL_SWITCHER_WIDTH
let resizeObserver: ResizeObserver | null = null

const activeMeta = computed(() => DOCS_FRAMEWORK_META[framework.value])
const installCommand = computed(() =>
  formatInstallCommand({ kind: 'add', dev: false, rest: activeMeta.value.packageName }, packageManager.value),
)

function syncStickyBarHeight() {
  const el = barRootRef.value
  const gallery = el?.closest<HTMLElement>('.docs-gallery')
  if (!el || !gallery)
    return
  const h = Math.ceil(el.getBoundingClientRect().height)
  if (h > 0)
    gallery.style.setProperty('--docs-gallery-sticky-bar-h', `${h}px`)
}

function syncBarLayout() {
  const barEl = barRef.value
  const installEl = installRef.value
  const installCodeEl = installCodeRef.value
  const switcherWrapEl = switcherWrapRef.value
  if (!barEl || !installEl || !installCodeEl || !switcherWrapEl || !hasWindow()) {
    syncStickyBarHeight()
    return
  }

  const barStyle = window.getComputedStyle(barEl)
  const padX = (Number.parseFloat(barStyle.paddingLeft) || 0) + (Number.parseFloat(barStyle.paddingRight) || 0)
  const availableWidth = barEl.clientWidth - padX
  if (availableWidth <= 0) {
    syncStickyBarHeight()
    return
  }

  // Only cache expanded switcher width when its text labels are visibly rendered
  // (not collapsed by either the prop or the CSS @container fallback).
  if (!compactSwitcher.value) {
    const labelEl = switcherWrapEl.querySelector<HTMLElement>('.docs-fw-switcher__label')
    if (labelEl && labelEl.offsetWidth > 0) {
      const measured = Math.ceil(switcherWrapEl.getBoundingClientRect().width)
      if (measured > 120)
        cachedFullSwitcherWidth = measured
    }
  }

  const codeOverflow = Math.max(0, installCodeEl.scrollWidth - installCodeEl.clientWidth)
  const installNaturalWidth = Math.ceil(installEl.getBoundingClientRect().width) + codeOverflow
  const versionWidth = versionRef.value ? Math.ceil(versionRef.value.getBoundingClientRect().width) + BAR_GAP_PX : 0
  const requiredFullWidth = installNaturalWidth + BAR_GAP_PX + cachedFullSwitcherWidth + versionWidth

  const nextCompact = compactSwitcher.value
    ? requiredFullWidth + COMPACT_HYSTERESIS_PX > availableWidth
    : requiredFullWidth > availableWidth

  if (nextCompact !== compactSwitcher.value) {
    compactSwitcher.value = nextCompact
    void nextTick(syncStickyBarHeight)
    return
  }

  syncStickyBarHeight()
}

onMounted(() => {
  syncBarLayout()
  if (typeof ResizeObserver !== 'undefined' && barRootRef.value) {
    resizeObserver = new ResizeObserver(syncBarLayout)
    resizeObserver.observe(barRootRef.value)
  }
})

watch([installCommand, framework], () => {
  void nextTick(syncBarLayout)
})

const copied = ref(false)
let copyTimer: ReturnType<typeof setTimeout> | null = null

async function copyInstall() {
  if (!import.meta.client)
    return
  try {
    await navigator.clipboard.writeText(installCommand.value)
  }
  catch {
    return
  }
  copied.value = true
  if (copyTimer)
    clearTimeout(copyTimer)
  copyTimer = setTimeout(() => {
    copied.value = false
    copyTimer = null
  }, 1600)
}

onBeforeUnmount(() => {
  resizeObserver?.disconnect()
  resizeObserver = null
  if (copyTimer)
    clearTimeout(copyTimer)
})
</script>

<template>
  <div ref="barRootRef" class="docs-gallery-fw not-prose">
    <div ref="barRef" class="docs-gallery__bar docs-gallery-fw__bar">
      <button
        ref="installRef"
        type="button"
        class="docs-gallery__install docs-gallery-fw__install"
        :title="installCommand"
        :aria-label="copied ? t('docs.codeBlock.copied') : t('docs.codeBlock.copy')"
        @click="copyInstall"
      >
        <span class="docs-gallery__install-prompt" aria-hidden="true">$</span>
        <code ref="installCodeRef" class="docs-gallery-fw__install-code">{{ installCommand }}</code>
        <span
          class="docs-gallery__install-icon"
          :class="copied ? 'i-carbon-checkmark' : 'i-carbon-copy'"
          aria-hidden="true"
        />
      </button>

      <div class="docs-gallery-fw__right">
        <div ref="switcherWrapRef" class="docs-gallery-fw__switcher-wrap">
          <DocsFrameworkSwitcher size="sm" :icon-only="compactSwitcher" />
        </div>
        <span
          v-if="framework === 'vue'"
          ref="versionRef"
          class="docs-gallery__version docs-gallery-fw__version"
        >
          v{{ props.version }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.docs-gallery-fw__bar {
  container-type: inline-size;
  container-name: docs-gallery-fw;
  flex-wrap: nowrap;
  min-width: 0;
}

.docs-gallery-fw__install {
  flex: 0 1 auto;
  min-width: 0;
  max-width: 100%;
}

.docs-gallery-fw__install .docs-gallery__install-prompt,
.docs-gallery-fw__install .docs-gallery__install-icon {
  flex: none;
}

.docs-gallery-fw__install-code {
  display: block;
  flex: 0 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.docs-gallery-fw__right {
  flex: 0 0 auto;
  display: inline-flex;
  flex-wrap: nowrap;
  align-items: center;
  gap: 8px;
  font-family: inherit;
}

.docs-gallery-fw__switcher-wrap {
  display: inline-flex;
  flex: none;
}

.docs-gallery-fw__version {
  flex: none;
  white-space: nowrap;
}
</style>
