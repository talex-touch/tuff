<script setup lang="ts" name="PluginEntityPanel">
import type { StatusTone } from '@talex-touch/tuffex/status-badge'
import type { TuffItem } from '@talex-touch/utils'
import type { PluginEntityState } from '../../../../../shared/plugin-entity'
import { TxAlert } from '@talex-touch/tuffex/alert'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxCardItem } from '@talex-touch/tuffex/card-item'
import { TxIcon } from '@talex-touch/tuffex/icon'
import { TxMarkdownView } from '@talex-touch/tuffex/markdown-view'
import { TxScroll } from '@talex-touch/tuffex/scroll'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { TxTabItem, TxTabs } from '@talex-touch/tuffex/tabs'
import { TxTag } from '@talex-touch/tuffex/tag'
import { isElectronRenderer } from '@talex-touch/utils/env'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DefaultIcon from '~/assets/svg/EmptyAppPlaceholder.svg'
import { resolveI18nText } from '~/modules/lang/resolve-i18n-text'
import { getCurrentRendererPlatformState } from '~/modules/platform/renderer-platform'
import { describePluginIssue } from '~/modules/plugin/plugin-issue-display'
import { readPluginEntitySnapshot } from '../../../../../shared/plugin-entity'
import {
  normalizeCoreBoxIcon,
  resolveCoreBoxIconColor,
  shouldRenderCoreBoxIconColorful
} from '../icon-color-mode'

/**
 * The inspection pane of an installed plugin's CoreBox row.
 *
 * Management controls live in the unified full-width CoreBox footer and the ⌘K MetaOverlay so
 * primary/secondary actions are never duplicated. This pane focuses on identity, problem alerts,
 * executable features, and an on-demand README tab rendered via `TxMarkdownView`.
 *
 * Interactive controls keep the search input focused (`mousedown.prevent`) so Enter stays bound to
 * the result list.
 */
const props = defineProps<{
  item: TuffItem
}>()

const emit = defineEmits<{
  (event: 'runFeature', item: TuffItem): void
}>()

const STATE_BADGE_TONE: Readonly<Record<PluginEntityState, StatusTone>> = {
  enabled: 'success',
  disabled: 'muted',
  loading: 'warning',
  'dev-disconnected': 'warning',
  failed: 'danger',
  crashed: 'danger'
}

const { t, locale } = useI18n()
const isMac = getCurrentRendererPlatformState().isMac
const transport = isElectronRenderer() ? useTuffTransport() : null

const entity = computed(() => readPluginEntitySnapshot(props.item))
const problem = computed(() =>
  entity.value?.problem ? describePluginIssue(entity.value.problem, t, locale.value) : null
)
const headerIcon = computed(() => normalizeCoreBoxIcon(props.item.render?.basic?.icon))
const headerIconStyle = computed(() => ({
  '--icon-color': resolveCoreBoxIconColor(props.item.render?.basic?.icon)
}))
const stateLabel = computed(() =>
  entity.value ? t(`corebox.pluginEntity.state.${entity.value.state}`) : ''
)
const statusTone = computed<StatusTone>(() =>
  entity.value ? STATE_BADGE_TONE[entity.value.state] : 'muted'
)

const identitySubline = computed(() => {
  const snapshot = entity.value
  if (!snapshot) return ''
  const parts: string[] = []
  if (snapshot.name && snapshot.name !== snapshot.displayName) {
    parts.push(snapshot.name)
  } else {
    parts.push(t('corebox.pluginEntity.installedPlugin'))
  }
  parts.push(t('corebox.pluginEntity.featureCount', { count: snapshot.features.length }))
  return parts.join(' · ')
})

const hasReadme = computed(() => entity.value?.hasReadme === true)

type PanelTab = 'features' | 'readme'
const activeTab = ref<PanelTab>('features')
const readmeState = ref<'idle' | 'loading' | 'loaded' | 'empty' | 'error'>('idle')
const readmeContent = ref('')
let readmeRequestVersion = 0

async function loadReadme(pluginName: string): Promise<void> {
  const requestVersion = ++readmeRequestVersion
  readmeState.value = 'loading'
  readmeContent.value = ''

  if (!transport) {
    if (requestVersion === readmeRequestVersion) {
      readmeState.value = 'empty'
    }
    return
  }

  try {
    const plugin = await transport.send(PluginEvents.api.get, { name: pluginName })
    if (requestVersion !== readmeRequestVersion) return
    const text = typeof plugin?.readme === 'string' ? plugin.readme.trim() : ''
    if (text) {
      readmeContent.value = text
      readmeState.value = 'loaded'
    } else {
      readmeState.value = 'empty'
    }
  } catch {
    if (requestVersion === readmeRequestVersion) {
      readmeState.value = 'error'
    }
  }
}

watch(entity, (next, prev) => {
  const samePlugin = Boolean(next?.name && next.name === prev?.name)
  readmeRequestVersion += 1
  readmeState.value = 'idle'
  readmeContent.value = ''
  if (!samePlugin) {
    activeTab.value = 'features'
    return
  }
  if (activeTab.value === 'readme') {
    if (!next?.hasReadme) {
      activeTab.value = 'features'
    } else {
      void loadReadme(next.name)
    }
  }
})

watch(
  () => [activeTab.value, entity.value?.name, hasReadme.value] as const,
  ([tab, pluginName, available]) => {
    if (tab !== 'readme') return
    if (!available) {
      activeTab.value = 'features'
      return
    }
    if (pluginName && readmeState.value === 'idle') {
      void loadReadme(pluginName)
    }
  }
)

function featureTitle(name: string): string {
  return resolveI18nText(name, t)
}

function handleFeatureClick(featureItem: TuffItem | undefined): void {
  if (!featureItem) return
  emit('runFeature', featureItem)
}

/**
 * Keep search-input focus when clicking tab triggers or feature cards, while leaving mouse events
 * inside the README untouched so users can drag-select and copy documentation or commands.
 */
function handleTabsMouseDown(event: MouseEvent): void {
  const target = event.target instanceof Element ? event.target : null
  if (target?.closest('.PluginEntityPanel-ReadmeBody')) return
  event.preventDefault()
}
</script>

<template>
  <div v-if="entity" class="PluginEntityPanel">
    <div class="PluginEntityPanel-Top">
      <header class="PluginEntityPanel-Header">
        <TxIcon
          class="PluginEntityPanel-Icon"
          :empty="DefaultIcon"
          :icon="headerIcon"
          :alt="entity.displayName"
          :size="40"
          :colorful="shouldRenderCoreBoxIconColorful(item.render?.basic?.icon)"
          :style="headerIconStyle"
        />
        <div class="PluginEntityPanel-Identity">
          <div class="PluginEntityPanel-TitleRow">
            <h3 class="PluginEntityPanel-Title">{{ entity.displayName }}</h3>
            <TxTag size="sm" variant="plain" :label="`v${entity.version}`" />
            <TxTag
              v-if="entity.dev"
              size="sm"
              variant="outline"
              :label="t('corebox.pluginEntity.dev')"
            />
          </div>
          <p class="PluginEntityPanel-Meta">{{ identitySubline }}</p>
        </div>
        <TxStatusBadge
          class="PluginEntityPanel-State"
          size="sm"
          :status="statusTone"
          :text="stateLabel"
          :data-state="entity.state"
        />
      </header>

      <p v-if="entity.description" class="PluginEntityPanel-Description">
        {{ entity.description }}
      </p>

      <TxAlert
        v-if="problem"
        class="PluginEntityPanel-Problem"
        type="error"
        :closable="false"
        :title="problem.title"
      >
        <p v-if="problem.advice" class="PluginEntityPanel-ProblemAdvice">{{ problem.advice }}</p>
        <p v-if="problem.detail" class="PluginEntityPanel-ProblemDetail">{{ problem.detail }}</p>
      </TxAlert>
    </div>

    <div class="PluginEntityPanel-Tabs" @mousedown="handleTabsMouseDown">
      <TxTabs
        v-model="activeTab"
        placement="top"
        indicator-variant="line"
        :content-padding="0"
        :content-scrollable="false"
        borderless
      >
        <TxTabItem icon-class="i-ri-function-line" name="features">
          <template #name>
            <span class="PluginEntityPanel-TabLabel">
              <span>{{ t('corebox.pluginEntity.tabs.features') }}</span>
              <span class="PluginEntityPanel-TabCount">{{ entity.features.length }}</span>
            </span>
          </template>
          <TxScroll
            class="PluginEntityPanel-TabScroll"
            no-padding
            :native="isMac"
            :native-auto-fallback="!isMac"
          >
            <div class="PluginEntityPanel-TabBody">
              <p v-if="!entity.features.length" class="PluginEntityPanel-Hint">
                {{ t('corebox.pluginEntity.noFeatures') }}
              </p>
              <template v-else>
                <TxAlert
                  v-if="entity.state !== 'enabled' && !problem"
                  type="info"
                  :closable="false"
                  :message="t('corebox.pluginEntity.featuresNeedEnable')"
                />
                <ul class="PluginEntityPanel-FeatureList">
                  <li
                    v-for="feature in entity.features"
                    :key="feature.id"
                    :data-plugin-entity-feature="feature.id"
                  >
                    <TxCardItem
                      :title="featureTitle(feature.name)"
                      :description="feature.desc ? featureTitle(feature.desc) : undefined"
                      :clickable="Boolean(feature.item)"
                      :disabled="!feature.item"
                      :avatar-size="28"
                      avatar-shape="rounded"
                      align="center"
                      @click="handleFeatureClick(feature.item)"
                    >
                      <template #avatar>
                        <TxIcon
                          :empty="DefaultIcon"
                          :icon="normalizeCoreBoxIcon(feature.icon)"
                          :alt="featureTitle(feature.name)"
                          :size="24"
                        />
                      </template>
                      <template v-if="feature.item" #right>
                        <TxButton
                          size="sm"
                          variant="ghost"
                          icon="i-ri-play-line"
                          @mousedown.prevent
                          @click.stop="emit('runFeature', feature.item)"
                        >
                          {{ t('corebox.pluginEntity.actions.run') }}
                        </TxButton>
                      </template>
                    </TxCardItem>
                  </li>
                </ul>
              </template>
            </div>
          </TxScroll>
        </TxTabItem>

        <TxTabItem v-if="hasReadme" icon-class="i-ri-file-text-line" name="readme">
          <template #name>{{ t('corebox.pluginEntity.tabs.readme') }}</template>
          <TxScroll
            class="PluginEntityPanel-TabScroll"
            no-padding
            :native="isMac"
            :native-auto-fallback="!isMac"
          >
            <div class="PluginEntityPanel-TabBody PluginEntityPanel-ReadmeBody">
              <TxSkeleton v-if="readmeState === 'loading'" :lines="5" />
              <TxMarkdownView
                v-else-if="readmeState === 'loaded'"
                class="PluginEntityPanel-Readme"
                :content="readmeContent"
                theme="auto"
              />
              <p v-else-if="readmeState === 'error'" class="PluginEntityPanel-Hint">
                {{ t('corebox.pluginEntity.readmeLoadFailed') }}
              </p>
              <p v-else class="PluginEntityPanel-Hint">
                {{ t('corebox.pluginEntity.readmeEmpty') }}
              </p>
            </div>
          </TxScroll>
        </TxTabItem>
      </TxTabs>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.PluginEntityPanel {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
}

.PluginEntityPanel-Top {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 18px 10px;
  flex-shrink: 0;
  max-height: 45%;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.PluginEntityPanel-Header {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}

.PluginEntityPanel-Icon {
  flex-shrink: 0;
}

.PluginEntityPanel-Identity {
  flex: 1;
  min-width: 0;
}

.PluginEntityPanel-TitleRow {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.PluginEntityPanel-Title {
  margin: 0;
  overflow: hidden;
  color: var(--tx-text-color-primary);
  font-size: 14px;
  font-weight: 600;
  line-height: 20px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.PluginEntityPanel-Meta {
  margin: 2px 0 0;
  overflow: hidden;
  color: var(--tx-text-color-secondary);
  font-size: 12px;
  line-height: 16px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.PluginEntityPanel-State {
  flex-shrink: 0;
}

.PluginEntityPanel-Description {
  margin: 0;
  color: var(--tx-text-color-regular);
  font-size: 13px;
  line-height: 20px;
  text-wrap: pretty;
}

.PluginEntityPanel-ProblemAdvice {
  margin: 0;
  font-size: 12px;
  line-height: 18px;
}

.PluginEntityPanel-ProblemDetail {
  margin: 4px 0 0;
  color: var(--tx-text-color-secondary);
  font-family: var(--tx-font-family-mono, monospace);
  font-size: 11px;
  overflow-wrap: anywhere;
}

.PluginEntityPanel-Tabs {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.PluginEntityPanel-TabLabel {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.PluginEntityPanel-TabCount {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 16px;
  height: 16px;
  padding: 0 5px;
  border-radius: 999px;
  background-color: var(--tx-fill-color);
  color: var(--tx-text-color-secondary);
  font-size: 11px;
  font-weight: 500;
  line-height: 1;
}

.PluginEntityPanel-TabScroll {
  width: 100%;
  height: 100%;
}

.PluginEntityPanel-TabBody {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px 18px 16px;
}

.PluginEntityPanel-Hint {
  margin: 0;
  color: var(--tx-text-color-secondary);
  font-size: 12px;
  line-height: 18px;
}

.PluginEntityPanel-FeatureList {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.PluginEntityPanel-Readme {
  font-size: 13px;
  line-height: 1.6;
}
</style>
