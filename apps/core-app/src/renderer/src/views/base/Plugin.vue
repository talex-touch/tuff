<script lang="ts" name="Plugin" setup>
import type { ITouchPlugin } from '@talex-touch/utils'
import { PluginStatus as EPluginStatus } from '@talex-touch/utils'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxEmptyState } from '@talex-touch/tuffex/empty-state'
import { TxTooltip } from '@talex-touch/tuffex/tooltip'
import { useAppSdk } from '@talex-touch/utils/renderer'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import FlipDialog from '~/components/base/dialog/FlipDialog.vue'
import PluginEmptyState from '~/components/plugin/layout/PluginEmptyState.vue'
import PluginListModule from '~/components/plugin/layout/PluginListModule.vue'
import PluginInfo from '~/components/plugin/PluginInfo.vue'
import TuffAsideTemplate from '~/components/tuff/template/TuffAsideTemplate.vue'
import { usePluginSelection } from '~/modules/hooks/usePluginSelection'
import { useStartupInfo } from '~/modules/hooks/useStartupInfo'
import { describePluginLoadError } from '~/modules/plugin/plugin-issue-display'
import { appSetting } from '~/modules/storage/app-storage'
import { createRendererLogger } from '~/utils/renderer-log'
import PluginNew from './plugin/PluginNew.vue'

type InstalledFilter = 'all' | 'running' | 'stopped' | 'issues'

const { t, locale } = useI18n()
const appSdk = useAppSdk()
const { ensureStartupInfo } = useStartupInfo()
const pluginViewLog = createRendererLogger('PluginView')

const { plugins, curSelect, selectPlugin } = usePluginSelection()
const developerMode = computed(() => Boolean(appSetting?.dev?.developerMode))
const visiblePlugins = computed(() => {
  if (developerMode.value) return plugins.value
  return plugins.value.filter((p) => !p.meta?.internal)
})

const drawerVisible = ref(false)
const drawerSource = ref<HTMLElement | null>(null)
const searchQuery = ref('')
const activeFilter = ref<InstalledFilter>('all')

const loadingStates = ref({
  openFolder: false
})

function isPluginRunning(plugin: ITouchPlugin): boolean {
  return plugin.status === EPluginStatus.ENABLED || plugin.status === EPluginStatus.ACTIVE
}

function hasPluginIssues(plugin: ITouchPlugin): boolean {
  return (
    (plugin.issues?.length ?? 0) > 0 ||
    plugin.status === EPluginStatus.LOAD_FAILED ||
    plugin.status === EPluginStatus.CRASHED ||
    plugin.loadState === 'load_failed'
  )
}

function matchesPluginSearch(plugin: ITouchPlugin, query: string): boolean {
  const normalizedQuery = query.trim().toLowerCase()
  if (!normalizedQuery) return true

  const candidates = [
    plugin.displayName,
    plugin.name,
    plugin.desc,
    describePluginLoadError(plugin, t, locale.value)?.title,
    plugin.loadError?.message,
    plugin.loadState === 'loading' ? t('plugin.summary.loading') : '',
    plugin.loadState === 'load_failed' ? t('plugin.summary.loadFailed') : ''
  ]

  return candidates.some((value) => value?.toLowerCase().includes(normalizedQuery))
}

const runningPlugins = computed(() => visiblePlugins.value.filter(isPluginRunning))
const stoppedPlugins = computed(() => visiblePlugins.value.filter((p) => !isPluginRunning(p)))
const issuePlugins = computed(() => visiblePlugins.value.filter(hasPluginIssues))

const filterTabs = computed<
  Array<{ key: InstalledFilter; label: string; count: number; warn?: boolean }>
>(() => {
  const tabs: Array<{ key: InstalledFilter; label: string; count: number; warn?: boolean }> = [
    { key: 'all', label: t('plugin.all'), count: visiblePlugins.value.length },
    { key: 'running', label: t('plugin.running'), count: runningPlugins.value.length },
    { key: 'stopped', label: t('plugin.stopped'), count: stoppedPlugins.value.length }
  ]
  if (issuePlugins.value.length > 0) {
    tabs.push({
      key: 'issues',
      label: t('plugin.hasIssues'),
      count: issuePlugins.value.length,
      warn: true
    })
  }
  return tabs
})

watch(
  () => issuePlugins.value.length,
  (count) => {
    if (count === 0 && activeFilter.value === 'issues') {
      activeFilter.value = 'all'
    }
  }
)

const filteredRunningPlugins = computed(() =>
  runningPlugins.value.filter((plugin) => matchesPluginSearch(plugin, searchQuery.value))
)

const filteredStoppedPlugins = computed(() =>
  stoppedPlugins.value.filter((plugin) => matchesPluginSearch(plugin, searchQuery.value))
)

const filteredScopedPlugins = computed(() => {
  const source =
    activeFilter.value === 'running'
      ? runningPlugins.value
      : activeFilter.value === 'stopped'
        ? stoppedPlugins.value
        : issuePlugins.value
  return source.filter((plugin) => matchesPluginSearch(plugin, searchQuery.value))
})

const hasAnyFilteredResults = computed(() => {
  if (activeFilter.value === 'all') {
    return filteredRunningPlugins.value.length > 0 || filteredStoppedPlugins.value.length > 0
  }
  return filteredScopedPlugins.value.length > 0
})

// Auto-select the first available plugin when nothing is selected yet so the detail pane
// opens directly to useful plugin information instead of an empty canvas.
watch(
  visiblePlugins,
  (list) => {
    if (curSelect.value || list.length === 0) return
    const first = list.find(isPluginRunning) ?? list[0]
    if (first) {
      selectPlugin(first.name)
    }
  },
  { immediate: true }
)

function handleSelectPlugin(plugin: ITouchPlugin | null): void {
  if (plugin) {
    selectPlugin(plugin.name)
  }
}

function openNewPluginDrawer(event: MouseEvent): void {
  if (event.currentTarget instanceof HTMLElement) {
    drawerSource.value = event.currentTarget
  }
  drawerVisible.value = true
}

async function handleOpenPluginFolder(): Promise<void> {
  if (loadingStates.value.openFolder) return

  loadingStates.value.openFolder = true
  try {
    const info = await ensureStartupInfo()
    const pluginPath = info?.path?.pluginPath
    if (!pluginPath) {
      throw new Error('Plugin path unavailable')
    }
    await appSdk.showInFolder(pluginPath)
  } catch {
    pluginViewLog.error('Failed to open plugin folder')
    toast.error(t('plugin.folderOpenFailed'))
  } finally {
    loadingStates.value.openFolder = false
  }
}
</script>

<template>
  <TuffAsideTemplate
    v-model="searchQuery"
    class="PluginView-Shell flex-1"
    search-id="plugin-search"
    :search-placeholder="t('plugin.searchPlaceholder')"
    :main-edge-blur="false"
  >
    <!-- Compact Status Filter Strip -->
    <template #filter>
      <div class="PluginView-Filters" role="tablist" :aria-label="t('plugin.all')">
        <button
          v-for="tab in filterTabs"
          :key="tab.key"
          type="button"
          role="tab"
          :aria-selected="activeFilter === tab.key"
          class="PluginView-FilterChip"
          :class="{ 'is-active': activeFilter === tab.key, 'is-warn': tab.warn }"
          @click="activeFilter = tab.key"
        >
          <span>{{ tab.label }}</span>
          <span class="PluginView-FilterCount">{{ tab.count }}</span>
        </button>
      </div>
    </template>

    <!-- Non-overlapping Plugin Lists -->
    <template v-if="hasAnyFilteredResults">
      <template v-if="activeFilter === 'all'">
        <PluginListModule
          v-if="filteredRunningPlugins.length > 0"
          :model-value="curSelect"
          :shrink="true"
          :plugins="filteredRunningPlugins"
          @update:model-value="handleSelectPlugin"
        >
          <template #name>{{ t('plugin.running') }}</template>
        </PluginListModule>

        <PluginListModule
          v-if="filteredStoppedPlugins.length > 0"
          :model-value="curSelect"
          :shrink="false"
          :plugins="filteredStoppedPlugins"
          @update:model-value="handleSelectPlugin"
        >
          <template #name>{{ t('plugin.stopped') }}</template>
        </PluginListModule>
      </template>

      <PluginListModule
        v-else
        :model-value="curSelect"
        :shrink="activeFilter === 'running'"
        :hide-header="true"
        :plugins="filteredScopedPlugins"
        @update:model-value="handleSelectPlugin"
      />
    </template>

    <div v-else class="PluginView-EmptyList">
      <TxEmptyState preset="search-empty" size="xs" :title="t('plugin.filterEmpty')" />
    </div>

    <!-- Footer Actions -->
    <template #footer>
      <div class="PluginView-Footer">
        <TxButton
          variant="primary"
          size="sm"
          class="PluginView-AddBtn"
          @click="openNewPluginDrawer"
        >
          <i class="i-ri-add-line" aria-hidden="true" />
          <span>{{ t('plugin.add') }}</span>
        </TxButton>
        <TxTooltip :content="t('plugin.openFolder')" :anchor="{ placement: 'top' }">
          <TxButton
            variant="flat"
            size="sm"
            class="PluginView-FolderBtn"
            :aria-label="t('plugin.openFolder')"
            :loading="loadingStates.openFolder"
            @click="handleOpenPluginFolder"
          >
            <i v-if="!loadingStates.openFolder" class="i-ri-folder-open-line" aria-hidden="true" />
          </TxButton>
        </TxTooltip>
      </div>
    </template>

    <!-- Main Detail Content -->
    <template #main>
      <div v-if="curSelect" :key="curSelect.name" class="h-full min-h-0 flex flex-col">
        <PluginInfo :plugin="curSelect" />
      </div>
      <PluginEmptyState v-else />
    </template>
  </TuffAsideTemplate>

  <!-- New Plugin Drawer -->
  <FlipDialog v-model="drawerVisible" :reference="drawerSource" :closable="false" size="lg">
    <template #default="{ close }">
      <div class="PluginView-Drawer">
        <PluginNew @close="close" />
      </div>
    </template>
  </FlipDialog>
</template>

<style lang="scss" scoped>
.PluginView-Shell {
  height: 100%;
}

.PluginView-Filters {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}

.PluginView-FilterChip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--tx-text-color-secondary);
  font-size: 11.5px;
  font-weight: 500;
  cursor: pointer;

  &:hover:not(.is-active) {
    color: var(--tx-text-color-primary);
    background: var(--tx-fill-color-lighter);
  }

  &.is-active {
    background: var(--tx-fill-color);
    color: var(--tx-text-color-primary);
    box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  }

  &.is-warn:not(.is-active) {
    color: var(--tx-color-warning);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 1px;
  }
}

.PluginView-FilterCount {
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  opacity: 0.72;
}

.PluginView-EmptyList {
  padding: 28px 12px;
}

.PluginView-Footer {
  display: flex;
  align-items: center;
  gap: 8px;
}

.PluginView-AddBtn {
  flex: 1;
}

.PluginView-FolderBtn {
  flex-shrink: 0;
}

.PluginView-Drawer {
  width: 100%;
  height: 100%;
  overflow: hidden;
}
</style>
