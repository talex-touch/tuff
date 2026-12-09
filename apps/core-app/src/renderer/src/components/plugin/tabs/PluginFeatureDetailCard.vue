<script lang="ts" setup>
import type { ComponentPublicInstance } from 'vue'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { TuffItem } from '@talex-touch/utils'
import type { IFeatureCommand, IPluginFeature } from '@talex-touch/utils/plugin'
import { TxButton } from '@talex-touch/tuffex/button'
import { TuffInput } from '@talex-touch/tuffex/input'
import { TuffSelect, TuffSelectItem } from '@talex-touch/tuffex/select'
import type { TxSelectValue } from '@talex-touch/tuffex/select'
import { TuffSwitch } from '@talex-touch/tuffex/switch'
import { TxTabItem, TxTabs } from '@talex-touch/tuffex/tabs'
import { useI18n } from 'vue-i18n'
import { TxScroll } from '@talex-touch/tuffex/scroll'
import { TxIcon as TuffIcon } from '@talex-touch/tuffex/icon'
import TuffGroupBlock from '~/components/tuff/TuffGroupBlock.vue'
import WidgetFrame from '~/components/render/WidgetFrame.vue'
import FlatKeyInput from '~/components/base/input/FlatKeyInput.vue'
import type { ShortcutStatus } from '~/modules/channel/main/shortcon'
import { shortconApi } from '~/modules/channel/main/shortcon'
import { createRendererLogger } from '~/utils/renderer-log'

const featureDetailLog = createRendererLogger('PluginFeatureDetailCard')

type PluginFeatureWithCommandsData = IPluginFeature

interface PreviewOption {
  value: string
  label: string
}

interface PreviewIssue {
  code?: string
  source?: string
  type?: string
  title: string
  advice: string
  detail: string
}

interface PreviewSizeOption {
  value: string
  label: string
}

interface WidgetPathRow {
  key: string
  label: string
  value: string
  icon: string
  copyValue?: string | null
  revealValue?: string | null
  tone?: 'primary'
}

const props = defineProps<{
  feature: PluginFeatureWithCommandsData | null
  /** Owning plugin. Needed to address the feature's shortcut, which is keyed by plugin + feature. */
  pluginName: string
  detailTab: string
  widgetTabEnabled: boolean
  widgetStatus: string
  widgetSourceDisplayPath: string
  widgetSourceFilePath: string | null
  widgetSourceUrl: string | null
  widgetCompiledDisplayPath: string | null
  widgetCompiledPath: string | null
  widgetPathAliasNote: string | null
  widgetPreviewOptions: PreviewOption[]
  previewWidgetId: string | null
  previewWidgetReady: boolean
  previewWidgetRegistering: boolean
  previewWidgetRenderError: string
  previewWidgetIssues: PreviewIssue[]
  previewWidgetStatus: string
  previewWidgetHint: string
  previewWidgetItem: TuffItem | null
  previewFrameHostRef?: (el: Element | ComponentPublicInstance | null) => void
  previewFrameStyle: Record<string, string>
  previewFrameResizing: boolean
  previewFrameSizeLabel: string
  previewSizeOptions: PreviewSizeOption[]
  previewSizePresetValue: string
  mockPayloadEnabled: boolean
  mockPayloadRaw: string
  mockPayloadError: string
  mockPayloadValue: Record<string, unknown> | null
  isOperationDisabled: boolean
  isDevDisconnected: boolean
  devDisconnectMessage: string
  devDisconnectReason: string
  devDisconnectSuggestion: string
  canReconnect: boolean
  reconnectLoading: boolean
}>()

const emit = defineEmits<{
  (event: 'update:detailTab', value: string): void
  (event: 'update:previewWidgetId', value: string | null): void
  (event: 'update:previewSizePresetValue', value: string): void
  (event: 'update:mockPayloadEnabled', value: boolean): void
  (event: 'update:mockPayloadRaw', value: string): void
  (event: 'close'): void
  (event: 'copy', value?: string | null): void
  (event: 'reveal', value?: string | null): void
  (event: 'reload-widget'): void
  (event: 'reload-all-widgets'): void
  (event: 'reset-preview-frame-size'): void
  (event: 'preview-resize-start', value: PointerEvent): void
  (event: 'render-error', value: Error): void
  (event: 'reconnect'): void
}>()

const { t } = useI18n()

const currentTab = computed({
  get: () => props.detailTab,
  set: (value: string) => emit('update:detailTab', value)
})

watch(
  () => [props.detailTab, props.feature?.id],
  () => {
    if (props.detailTab === 'interaction') {
      emit('update:detailTab', 'overview')
    }
  },
  { immediate: true }
)

/**
 * The accelerator the user has put on this feature.
 *
 * Held here rather than threaded down from the features tab: the binding belongs to one feature,
 * and this card is the only thing that shows one. The field reports each captured chord, and each
 * one is saved immediately - the same contract the application and plugin shortcut rows use, so a
 * binding never depends on the user closing the card afterwards.
 */
const shortcutDraft = ref('')
const shortcutStatus = ref<ShortcutStatus | null>(null)
const shortcutSaving = ref(false)
const shortcutError = ref('')

let latestShortcutRead = 0
let latestShortcutSave = 0
let shortcutViewDisposed = false

async function refreshFeatureShortcut(): Promise<void> {
  const pluginName = props.pluginName
  const featureId = props.feature?.id
  const request = ++latestShortcutRead
  if (!pluginName || !featureId || shortcutSaving.value) return
  try {
    const bindings = await shortconApi.getFeatureShortcuts(pluginName)
    if (
      shortcutViewDisposed ||
      request !== latestShortcutRead ||
      shortcutSaving.value ||
      props.pluginName !== pluginName ||
      props.feature?.id !== featureId
    )
      return
    const binding = bindings[featureId]
    shortcutDraft.value = binding?.accelerator ?? ''
    shortcutStatus.value = binding?.status ?? null
  } catch (error) {
    if (!shortcutViewDisposed && request === latestShortcutRead) {
      featureDetailLog.warn('Failed to load the feature shortcut', error)
    }
  }
}

const stopShortcutChanges = shortconApi.onChanged(() => {
  void refreshFeatureShortcut()
})

watch(
  () => [props.pluginName, props.feature?.id] as const,
  () => {
    ++latestShortcutSave
    shortcutSaving.value = false
    shortcutDraft.value = ''
    shortcutStatus.value = null
    shortcutError.value = ''
    void refreshFeatureShortcut()
  },
  { immediate: true }
)

async function commitShortcut(accelerator: string): Promise<void> {
  const pluginName = props.pluginName
  const featureId = props.feature?.id
  if (!featureId || !pluginName || shortcutSaving.value) return

  const save = ++latestShortcutSave
  ++latestShortcutRead
  const isCurrent = () =>
    !shortcutViewDisposed &&
    save === latestShortcutSave &&
    props.pluginName === pluginName &&
    props.feature?.id === featureId
  const previous = shortcutDraft.value
  shortcutDraft.value = accelerator
  shortcutSaving.value = true
  shortcutError.value = ''
  try {
    const accepted = await shortconApi.setFeatureShortcut(pluginName, featureId, accelerator)
    if (!isCurrent()) return
    if (!accepted) {
      shortcutDraft.value = previous
      shortcutError.value = t('plugin.features.shortcut.invalid')
    }
  } catch (error) {
    if (!isCurrent()) return
    shortcutDraft.value = previous
    featureDetailLog.error('Failed to save the feature shortcut', error)
    shortcutError.value = t('plugin.features.shortcut.saveFailed')
  } finally {
    if (isCurrent()) {
      shortcutSaving.value = false
      await refreshFeatureShortcut()
    }
  }
}

onBeforeUnmount(() => {
  shortcutViewDisposed = true
  ++latestShortcutRead
  ++latestShortcutSave
  stopShortcutChanges()
})

/**
 * What the key actually does when pressed, in the feature's own terms.
 *
 * The presentation is decided by the host from the feature's declaration, so the row says which
 * of the three outcomes this feature will get rather than making the user infer it.
 */
const shortcutBehaviourKey = computed(() => {
  const feature = props.feature
  if (!feature) return 'plugin.features.shortcut.behaviourRun'
  if (feature.shortcutMode === 'event') return 'plugin.features.shortcut.behaviourEvent'
  const isToggle = feature.shortcutMode !== 'activate'
  if (feature.interaction?.type === 'webcontent') {
    return isToggle
      ? 'plugin.features.shortcut.behaviourViewToggle'
      : 'plugin.features.shortcut.behaviourView'
  }
  if (feature.push) {
    return isToggle
      ? 'plugin.features.shortcut.behaviourBoxToggle'
      : 'plugin.features.shortcut.behaviourBox'
  }
  if (feature.interaction?.showInput === false) return 'plugin.features.shortcut.behaviourRun'
  if (feature.interaction?.showInput === true || feature.interaction?.allowInput === true) {
    return isToggle
      ? 'plugin.features.shortcut.behaviourBoxToggle'
      : 'plugin.features.shortcut.behaviourBox'
  }
  return feature.acceptedInputTypes?.length
    ? isToggle
      ? 'plugin.features.shortcut.behaviourBoxToggle'
      : 'plugin.features.shortcut.behaviourBox'
    : 'plugin.features.shortcut.behaviourRun'
})

const shortcutConflictHint = computed(() => {
  const status = shortcutStatus.value
  if (!status || status.state !== 'conflict') return ''
  return t('plugin.features.shortcut.conflict', {
    with: (status.conflictWith ?? []).join(', ')
  })
})

/** Main releases the key while the plugin is not running, and takes it back once it runs. */
const shortcutRuntimeMissingHint = computed(() => {
  const status = shortcutStatus.value
  if (status?.state !== 'unavailable' || status.reason !== 'runtime-missing') return ''
  return t('plugin.features.shortcut.runtimeMissing')
})

const widgetStatusTone = computed(() => {
  if (!props.widgetSourceFilePath && !props.widgetSourceUrl && !props.widgetCompiledPath) {
    return 'is-missing'
  }
  if (props.widgetSourceUrl) return 'is-dev'
  if (props.widgetCompiledPath) return 'is-release'
  return 'is-neutral'
})

const shouldPreserveFeatureIconColor = computed(() => {
  const icon = props.feature?.icon
  if (!icon || icon.type === 'class' || icon.type === 'builtin' || icon.type === 'emoji') {
    return false
  }

  const value = icon.value.trim().toLowerCase()
  if (!value || value.startsWith('data:image/svg+xml')) return false

  const [path] = value.split(/[?#]/)
  return !path.endsWith('.svg')
})

const widgetStatusIcon = computed(() => {
  switch (widgetStatusTone.value) {
    case 'is-dev':
      return 'i-ri-code-box-line'
    case 'is-release':
      return 'i-ri-checkbox-circle-line'
    case 'is-missing':
      return 'i-ri-error-warning-line'
    default:
      return 'i-ri-information-line'
  }
})

const widgetPathRows = computed<WidgetPathRow[]>(() => {
  const rows: WidgetPathRow[] = [
    {
      key: 'source',
      label: t('plugin.features.widget.sourceFile'),
      value: props.widgetSourceDisplayPath,
      icon: 'i-ri-file-code-line',
      copyValue: props.widgetSourceFilePath,
      revealValue: props.widgetSourceFilePath
    }
  ]

  if (props.widgetSourceUrl) {
    rows.push({
      key: 'dev-source',
      label: t('plugin.features.widget.devSource'),
      value: props.widgetSourceUrl,
      icon: 'i-ri-link-m',
      copyValue: props.widgetSourceUrl
    })
  }

  if (props.widgetCompiledDisplayPath) {
    rows.push({
      key: 'compiled',
      label: t('plugin.features.widget.compiledOutput'),
      value: props.widgetCompiledDisplayPath,
      icon: 'i-ri-box-3-line',
      copyValue: props.widgetCompiledPath,
      revealValue: props.widgetCompiledPath,
      tone: 'primary'
    })
  }

  return rows
})

const currentPreviewWidgetId = computed<TxSelectValue | undefined>({
  get: () => props.previewWidgetId ?? undefined,
  set: (value) => {
    if (value === undefined) {
      emit('update:previewWidgetId', null)
      return
    }
    emit('update:previewWidgetId', String(value))
  }
})

const currentPreviewSizePresetValue = computed({
  get: () => props.previewSizePresetValue,
  set: (value: string) => emit('update:previewSizePresetValue', value)
})

const currentMockPayloadEnabled = computed({
  get: () => props.mockPayloadEnabled,
  set: (value: boolean) => emit('update:mockPayloadEnabled', value)
})

const currentMockPayloadRaw = computed({
  get: () => props.mockPayloadRaw,
  set: (value: string) => emit('update:mockPayloadRaw', value)
})

function getInputTypeIcon(type: string): string {
  const icons: Record<string, string> = {
    text: 'i-ri-text',
    image: 'i-ri-image-line',
    files: 'i-ri-file-copy-line',
    html: 'i-ri-code-line'
  }
  return icons[type] || 'i-ri-question-line'
}

function resolveInteractionFlag(value?: boolean): string {
  if (typeof value === 'boolean') {
    return value
      ? t('plugin.features.interaction.flagEnabled')
      : t('plugin.features.interaction.flagDisabled')
  }
  return t('plugin.features.interaction.flagDefault')
}

function formatJson(value: unknown): string {
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

function getCommandTitle(command: IFeatureCommand, index: number): string {
  return t('plugin.features.data.commandTitle', {
    index: index + 1,
    type: command.type
  })
}

function handleCopy(value?: string | null): void {
  emit('copy', value)
}

function handleReveal(value?: string | null): void {
  emit('reveal', value)
}

function handleReloadWidget(): void {
  emit('reload-widget')
}

function handleReloadAllWidgets(): void {
  emit('reload-all-widgets')
}

function handleResetPreviewFrameSize(): void {
  emit('reset-preview-frame-size')
}

function handlePreviewResizeStart(event: PointerEvent): void {
  emit('preview-resize-start', event)
}

function handleRenderError(error: Error): void {
  emit('render-error', error)
}

function handleReconnect(): void {
  emit('reconnect')
}

function handleClose(): void {
  emit('close')
}
</script>

<template>
  <div class="PluginFeature-Detail">
    <div v-if="feature" class="PluginFeature-DetailBody">
      <div class="PluginFeature-DetailContent">
        <TxTabs
          v-model="currentTab"
          class="PluginFeature-DetailTabs"
          placement="top"
          :content-padding="0"
          :content-scrollable="false"
          :animation="{ indicator: { durationMs: 800 } }"
          borderless
        >
          <template #nav-right>
            <TxButton
              class="PluginFeature-CloseButton"
              size="sm"
              variant="ghost"
              icon="i-ri-close-line"
              @click="handleClose"
            >
              {{ t('common.close') }}
            </TxButton>
          </template>
          <TxTabItem name="overview" activation>
            <template #name>{{ t('plugin.features.drawer.overview') }}</template>
            <TxScroll class="PluginFeature-TabScroll" no-padding native>
              <div class="PluginFeature-TabScrollContent">
                <TuffGroupBlock
                  class="PluginFeature-Overview"
                  :name="t('plugin.features.drawer.overview')"
                >
                  <template #icon>
                    <i class="i-ri-information-line text-[var(--tx-color-primary)]" />
                  </template>
                  <div class="p-4 space-y-3">
                    <div class="PluginFeature-OverviewIdentity">
                      <div class="PluginFeature-OverviewIcon">
                        <TuffIcon
                          v-if="feature.icon"
                          :icon="feature.icon"
                          :alt="feature.name"
                          :size="24"
                          :colorful="shouldPreserveFeatureIconColor"
                          class="text-[var(--tx-color-white)]"
                        />
                        <i v-else class="i-ri-function-line text-[var(--tx-color-white)]" />
                      </div>
                      <div class="PluginFeature-OverviewName">
                        {{ feature.name }}
                      </div>
                    </div>
                    <div v-if="feature.desc" class="flex justify-between items-start gap-6">
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.drawer.description') }}
                      </span>
                      <span
                        class="PluginFeature-Description text-sm text-[var(--tx-text-color-primary)]"
                      >
                        {{ feature.desc }}
                      </span>
                    </div>
                    <div class="flex justify-between items-center">
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.drawer.featureId') }}
                      </span>
                      <code class="text-sm bg-[var(--tx-fill-color)] px-2 py-1 rounded">{{
                        feature.id
                      }}</code>
                    </div>
                    <div class="flex justify-between items-center">
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.drawer.commandsCount') }}
                      </span>
                      <span class="text-sm font-medium">{{ feature.commands?.length || 0 }}</span>
                    </div>
                    <div class="flex justify-between items-center">
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.drawer.featureType') }}
                      </span>
                      <span
                        class="text-sm bg-[var(--tx-color-primary-light-9)] text-[var(--tx-color-primary)] px-2 py-1 rounded"
                        >{{
                          feature.interaction?.type || t('plugin.features.drawer.standardType')
                        }}</span
                      >
                    </div>
                    <div v-if="feature.acceptedInputTypes" class="flex justify-between items-start">
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.drawer.acceptedInputs') }}
                      </span>
                      <div class="flex flex-wrap gap-1 justify-end max-w-[60%]">
                        <span
                          v-for="inputType in feature.acceptedInputTypes"
                          :key="inputType"
                          class="text-xs bg-[var(--tx-color-success-light-9)] text-[var(--tx-color-success)] px-2 py-1 rounded"
                        >
                          <i :class="getInputTypeIcon(inputType)" class="mr-1" />
                          {{ inputType }}
                        </span>
                      </div>
                    </div>
                    <div v-else class="flex justify-between items-center">
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.drawer.acceptedInputs') }}
                      </span>
                      <span class="text-xs text-[var(--tx-text-color-secondary)]">
                        <i class="i-ri-text mr-1" />
                        {{ t('plugin.features.drawer.defaultInput') }}
                      </span>
                    </div>
                    <div
                      v-if="feature.priority !== undefined"
                      class="flex justify-between items-center"
                    >
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.drawer.priority') }}
                      </span>
                      <span class="text-sm font-medium">{{ feature.priority }}</span>
                    </div>
                  </div>
                </TuffGroupBlock>

                <TuffGroupBlock
                  class="PluginFeature-Shortcut"
                  :name="t('plugin.features.shortcut.title')"
                >
                  <template #icon>
                    <i class="i-ri-keyboard-box-line text-[var(--tx-color-primary)]" />
                  </template>
                  <div class="p-4 space-y-3">
                    <div class="flex justify-between items-center gap-4">
                      <div class="min-w-0">
                        <div class="text-sm text-[var(--tx-text-color-regular)]">
                          {{ t('plugin.features.shortcut.binding') }}
                        </div>
                        <div class="text-xs text-[var(--tx-text-color-secondary)] mt-1">
                          {{ t(shortcutBehaviourKey) }}
                        </div>
                      </div>
                      <FlatKeyInput
                        :model-value="shortcutDraft"
                        clearable
                        @update:model-value="commitShortcut"
                      />
                    </div>
                    <p
                      v-if="shortcutConflictHint"
                      class="text-xs text-[var(--tx-color-warning)] m-0"
                    >
                      {{ shortcutConflictHint }}
                    </p>
                    <p
                      v-if="shortcutRuntimeMissingHint"
                      class="text-xs text-[var(--tx-color-warning)] m-0"
                    >
                      {{ shortcutRuntimeMissingHint }}
                    </p>
                    <p v-if="shortcutError" class="text-xs text-[var(--tx-color-danger)] m-0">
                      {{ shortcutError }}
                    </p>
                  </div>
                </TuffGroupBlock>

                <TuffGroupBlock
                  v-if="feature?.interaction"
                  class="PluginFeature-Interaction"
                  :name="t('plugin.features.interaction.title')"
                >
                  <template #icon>
                    <i class="i-ri-exchange-line text-[var(--tx-color-primary)]" />
                  </template>
                  <div class="p-4 space-y-3">
                    <div class="flex justify-between items-center">
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.interaction.type') }}
                      </span>
                      <span class="text-sm font-medium">{{ feature.interaction?.type }}</span>
                    </div>
                    <div class="flex justify-between items-center">
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.interaction.path') }}
                      </span>
                      <code class="text-sm bg-[var(--tx-fill-color)] px-2 py-1 rounded">{{
                        feature.interaction?.path || '-'
                      }}</code>
                    </div>
                    <div class="flex justify-between items-center">
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.interaction.showInput') }}
                      </span>
                      <span class="text-sm font-medium">{{
                        resolveInteractionFlag(feature.interaction?.showInput)
                      }}</span>
                    </div>
                    <div class="flex justify-between items-center">
                      <span class="text-sm text-[var(--tx-text-color-regular)]">
                        {{ t('plugin.features.interaction.allowInput') }}
                      </span>
                      <span class="text-sm font-medium">{{
                        resolveInteractionFlag(feature.interaction?.allowInput)
                      }}</span>
                    </div>
                  </div>
                </TuffGroupBlock>
              </div>
            </TxScroll>
          </TxTabItem>

          <TxTabItem name="data">
            <template #name>{{ t('plugin.features.data.tab') }}</template>
            <TxScroll class="PluginFeature-TabScroll" no-padding native>
              <div class="PluginFeature-TabScrollContent">
                <div class="space-y-4">
                  <TuffGroupBlock
                    class="PluginFeature-Data"
                    :name="t('plugin.features.data.featureTitle')"
                    :description="t('plugin.features.data.featureDesc')"
                    :default-expand="false"
                  >
                    <template #icon>
                      <i class="i-ri-database-2-line text-[var(--tx-color-info)]" />
                    </template>
                    <div class="p-4">
                      <TxScroll native no-padding direction="horizontal">
                        <pre
                          class="PluginFeature-Json text-xs text-[var(--tx-text-color-secondary)]"
                          >{{ formatJson(feature) }}</pre
                        >
                      </TxScroll>
                    </div>
                  </TuffGroupBlock>

                  <TuffGroupBlock
                    v-for="(command, index) in feature.commands || []"
                    :key="`${command.type}-${index}`"
                    class="PluginFeature-Data"
                    :name="getCommandTitle(command, index)"
                    :description="t('plugin.features.data.commandDesc')"
                    :default-expand="false"
                  >
                    <template #icon>
                      <i class="i-ri-terminal-box-line text-[var(--tx-color-primary)]" />
                    </template>
                    <div class="p-4">
                      <TxScroll native no-padding direction="horizontal">
                        <pre
                          class="PluginFeature-Json text-xs text-[var(--tx-text-color-secondary)]"
                          >{{ formatJson(command) }}</pre
                        >
                      </TxScroll>
                    </div>
                  </TuffGroupBlock>

                  <div
                    v-if="!feature.commands || feature.commands.length === 0"
                    class="text-sm text-[var(--tx-text-color-secondary)] px-2"
                  >
                    {{ t('plugin.features.data.empty') }}
                  </div>
                </div>
              </div>
            </TxScroll>
          </TxTabItem>

          <TxTabItem v-if="widgetTabEnabled" name="widget">
            <template #name>{{ t('plugin.features.widget.tab') }}</template>
            <TxScroll class="PluginFeature-TabScroll" no-padding native>
              <div class="PluginFeature-TabScrollContent">
                <div class="space-y-4">
                  <TuffGroupBlock
                    v-if="widgetTabEnabled"
                    class="PluginFeature-Widget"
                    :name="t('plugin.features.widget.title')"
                  >
                    <template #icon>
                      <i class="i-ri-layout-2-line text-[var(--tx-color-warning)]" />
                    </template>
                    <div class="PluginFeature-WidgetBody">
                      <div class="PluginFeature-WidgetSummary">
                        <div class="PluginFeature-WidgetSummaryText">
                          <span class="PluginFeature-WidgetSummaryTitle">
                            {{ t('plugin.features.widget.details') }}
                          </span>
                          <span class="PluginFeature-WidgetSummaryDesc">
                            {{ t('plugin.features.widget.detailsDesc') }}
                          </span>
                        </div>
                        <span class="PluginFeature-WidgetStatus" :class="widgetStatusTone">
                          <i :class="widgetStatusIcon" />
                          {{ widgetStatus }}
                        </span>
                      </div>

                      <div class="PluginFeature-WidgetPathList">
                        <div
                          v-for="row in widgetPathRows"
                          :key="row.key"
                          class="PluginFeature-WidgetPathRow"
                          :class="{ 'is-primary': row.tone === 'primary' }"
                        >
                          <div class="PluginFeature-WidgetPathMeta">
                            <i :class="row.icon" />
                            <span>{{ row.label }}</span>
                          </div>
                          <code class="PluginFeature-Path PluginFeature-WidgetPathValue">
                            <span class="PluginFeature-PathText">{{ row.value }}</span>
                          </code>
                          <div class="PluginFeature-WidgetPathActions">
                            <TxButton
                              size="sm"
                              variant="ghost"
                              icon="i-ri-file-copy-line"
                              :disabled="isOperationDisabled || !row.copyValue"
                              :aria-label="`${t('plugin.features.widget.copy')} ${row.label}`"
                              @click="handleCopy(row.copyValue)"
                            />
                            <TxButton
                              v-if="row.revealValue"
                              size="sm"
                              variant="ghost"
                              icon="i-ri-folder-open-line"
                              :disabled="isOperationDisabled || !row.revealValue"
                              :aria-label="`${t('plugin.features.widget.revealFile')} ${row.label}`"
                              @click="handleReveal(row.revealValue)"
                            />
                          </div>
                        </div>
                      </div>

                      <div v-if="widgetPathAliasNote" class="PluginFeature-WidgetAlias">
                        {{ widgetPathAliasNote }}
                      </div>
                    </div>
                  </TuffGroupBlock>

                  <TuffGroupBlock
                    v-if="widgetPreviewOptions.length"
                    class="PluginFeature-WidgetPreview"
                    :name="t('plugin.features.widget.preview.title')"
                    :description="t('plugin.features.widget.preview.description')"
                  >
                    <template #icon>
                      <i class="i-ri-eye-line text-[var(--tx-color-primary)]" />
                    </template>
                    <div class="p-4">
                      <div class="PluginFeature-PreviewControls">
                        <span class="text-xs text-[var(--tx-text-color-secondary)]">
                          {{ t('plugin.features.widget.preview.selectLabel') }}
                        </span>
                        <TuffSelect
                          v-model="currentPreviewWidgetId"
                          class="PluginFeature-PreviewSelect"
                          :placeholder="t('plugin.features.widget.preview.selectPlaceholder')"
                          :disabled="isOperationDisabled"
                        >
                          <TuffSelectItem
                            v-for="option in widgetPreviewOptions"
                            :key="option.value"
                            :label="option.label"
                            :value="option.value"
                          />
                        </TuffSelect>
                      </div>
                      <div class="PluginFeature-PreviewMeta">
                        <span
                          class="PluginFeature-PreviewStatus"
                          :class="{
                            'is-ready': previewWidgetReady,
                            'is-loading': previewWidgetRegistering,
                            'is-error':
                              Boolean(previewWidgetRenderError) ||
                              (!previewWidgetReady && previewWidgetIssues.length)
                          }"
                        >
                          {{ t('plugin.features.widget.preview.statusLabel') }}:
                          {{ previewWidgetStatus }}
                        </span>
                        <div class="PluginFeature-PreviewActions">
                          <TxButton
                            size="sm"
                            plain
                            :loading="previewWidgetRegistering"
                            :disabled="isOperationDisabled || !previewWidgetId"
                            @click="handleReloadWidget"
                          >
                            {{ t('plugin.features.widget.preview.reloadCurrent') }}
                          </TxButton>
                          <TxButton
                            size="sm"
                            plain
                            :disabled="isOperationDisabled || !widgetPreviewOptions.length"
                            @click="handleReloadAllWidgets"
                          >
                            {{ t('plugin.features.widget.preview.reloadAll') }}
                          </TxButton>
                        </div>
                      </div>
                      <div class="PluginFeature-PreviewSize">
                        <span class="text-xs text-[var(--tx-text-color-secondary)]">{{
                          t('plugin.features.widget.preview.sizeLabel')
                        }}</span>
                        <TuffSelect
                          v-model="currentPreviewSizePresetValue"
                          class="PluginFeature-PreviewSizeSelect"
                          :placeholder="t('plugin.features.widget.preview.sizePlaceholder')"
                          :disabled="isOperationDisabled || !previewWidgetId"
                        >
                          <TuffSelectItem
                            v-for="option in previewSizeOptions"
                            :key="option.value"
                            :label="option.label"
                            :value="option.value"
                          />
                        </TuffSelect>
                        <span class="PluginFeature-PreviewSizeMeta">
                          {{ previewFrameSizeLabel }}
                        </span>
                        <TxButton
                          size="sm"
                          plain
                          :disabled="isOperationDisabled || !previewWidgetId"
                          @click="handleResetPreviewFrameSize"
                        >
                          {{ t('plugin.features.widget.preview.reset') }}
                        </TxButton>
                        <span class="PluginFeature-PreviewSizeHint">{{
                          t('plugin.features.widget.preview.resizeHint')
                        }}</span>
                      </div>
                      <div v-if="previewWidgetHint" class="PluginFeature-PreviewHint">
                        {{ previewWidgetHint }}
                      </div>
                      <div class="PluginFeature-PreviewMock">
                        <div class="PluginFeature-PreviewMockHeader">
                          <span class="text-xs text-[var(--tx-text-color-secondary)]">
                            {{ t('plugin.features.widget.preview.mockLabel') }}
                          </span>
                          <TuffSwitch
                            v-model="currentMockPayloadEnabled"
                            size="small"
                            :disabled="isOperationDisabled"
                          />
                        </div>
                        <TuffInput
                          v-model="currentMockPayloadRaw"
                          type="textarea"
                          :rows="4"
                          :placeholder="t('plugin.features.widget.preview.mockPlaceholder')"
                          :disabled="isOperationDisabled || !currentMockPayloadEnabled"
                        />
                        <div
                          v-if="currentMockPayloadEnabled && mockPayloadError"
                          class="PluginFeature-PreviewMockError"
                        >
                          {{ t('plugin.features.widget.preview.mockError') }}
                        </div>
                      </div>
                      <div
                        v-if="previewWidgetRenderError || previewWidgetIssues.length"
                        class="PluginFeature-PreviewIssues"
                      >
                        <div
                          v-if="previewWidgetRenderError"
                          class="PluginFeature-PreviewIssue is-error"
                        >
                          <div class="PluginFeature-PreviewIssueTitle">
                            {{ t('widgetFrame.renderFailed') }}
                          </div>
                          <div class="PluginFeature-PreviewIssueMessage">
                            {{ previewWidgetRenderError }}
                          </div>
                        </div>
                        <div
                          v-for="(issue, index) in previewWidgetIssues"
                          :key="`${issue.code || 'issue'}-${index}`"
                          class="PluginFeature-PreviewIssue"
                          :class="{
                            'is-error': issue.type === 'error',
                            'is-warning': issue.type === 'warning'
                          }"
                        >
                          <div class="PluginFeature-PreviewIssueTitle">
                            {{ issue.title }}
                          </div>
                          <div v-if="issue.advice" class="PluginFeature-PreviewIssueHint">
                            {{ issue.advice }}
                          </div>
                          <div v-if="issue.detail" class="PluginFeature-PreviewIssueMessage">
                            {{ issue.detail }}
                          </div>
                        </div>
                      </div>
                      <div :ref="previewFrameHostRef" class="PluginFeature-PreviewFrameHost">
                        <div
                          class="PluginFeature-PreviewFrame"
                          :class="{ 'is-resizing': previewFrameResizing }"
                          :style="previewFrameStyle"
                        >
                          <WidgetFrame
                            v-if="previewWidgetId"
                            :renderer-id="previewWidgetId"
                            :item="previewWidgetItem || undefined"
                            :payload="
                              currentMockPayloadEnabled ? mockPayloadValue || undefined : undefined
                            "
                            preview
                            @render-error="handleRenderError"
                          />
                          <div v-else class="text-sm text-[var(--tx-text-color-secondary)]">
                            {{ t('plugin.features.widget.preview.missingWidgetId') }}
                          </div>
                          <TxButton
                            variant="ghost"
                            :border="false"
                            :disabled="isOperationDisabled || !previewWidgetId"
                            class="PluginFeature-PreviewResizeHandle"
                            :class="{ 'is-disabled': isOperationDisabled || !previewWidgetId }"
                            :aria-label="t('plugin.features.widget.preview.resizeAriaLabel')"
                            @pointerdown="handlePreviewResizeStart"
                          />
                        </div>
                      </div>
                    </div>
                  </TuffGroupBlock>
                </div>
              </div>
            </TxScroll>
          </TxTabItem>
        </TxTabs>
      </div>
    </div>

    <div v-if="isDevDisconnected" class="PluginFeature-DevWarning">
      <div class="PluginFeature-DevWarningInfo">
        <i class="i-ri-alert-fill PluginFeature-DevWarningIcon" />
        <div class="PluginFeature-DevWarningText">
          <div class="PluginFeature-DevWarningTitle">
            {{ t('plugin.features.devDisconnectedTitle') }}
          </div>
          <div class="PluginFeature-DevWarningDesc">
            {{ devDisconnectMessage }}
          </div>
          <div v-if="devDisconnectReason" class="PluginFeature-DevWarningReason">
            {{ t('plugin.features.devDisconnectedReason', { reason: devDisconnectReason }) }}
          </div>
          <div v-if="devDisconnectSuggestion" class="PluginFeature-DevWarningSuggestion">
            {{ devDisconnectSuggestion }}
          </div>
        </div>
      </div>
      <TxButton
        size="sm"
        variant="flat"
        type="warning"
        :loading="reconnectLoading"
        :disabled="!canReconnect"
        @click="handleReconnect"
      >
        {{ t('plugin.actions.reconnect') }}
      </TxButton>
    </div>
  </div>
</template>

<style lang="scss" scoped>
pre {
  font-family:
    'SF Mono', Monaco, 'Cascadia Code', 'Roboto Mono', Consolas, 'Courier New', monospace;
}

.PluginFeature-Detail {
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.PluginFeature-DetailBody {
  padding: 0;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}

.PluginFeature-DetailContent {
  opacity: 1;
  filter: none;
  transform: none;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}

.PluginFeature-TabScroll {
  flex: 1;
  min-height: 0;
  height: 100%;
}

.PluginFeature-TabScrollContent {
  padding: 0 24px 32px;
  min-height: 100%;
  box-sizing: border-box;
}

.PluginFeature-DetailTabs {
  flex: 1;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.PluginFeature-DetailTabs :deep(.tx-tabs) {
  flex: 1;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.PluginFeature-DetailTabs :deep(.tx-tabs__auto-sizer) {
  flex: 1;
  min-height: 0;
  height: 100%;
}

.PluginFeature-DetailTabs :deep(.tx-tabs__auto-sizer > *) {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

.PluginFeature-DetailTabs :deep(.tx-tabs__main) {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  height: auto;
  overflow: hidden;
}

.PluginFeature-DetailTabs :deep(.tx-tabs__select-slot) {
  flex: 1;
  min-height: 0;
  overflow: hidden;
}

.PluginFeature-DetailTabs :deep(.tx-tabs__content-wrapper) {
  flex: 1;
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  padding: 0;
  overflow: hidden;
}

.PluginFeature-DetailTabs :deep(.tx-tabs__nav) {
  margin: 0 0 16px;
  position: sticky;
  top: 0;
  z-index: 2;
  background: var(--tx-bg-color-overlay);
  border-bottom: 1px solid var(--tx-border-color-lighter);
}

.PluginFeature-DetailTabs :deep(.tx-tabs__nav-bar) {
  min-height: 64px;
  justify-content: space-between;
}

.PluginFeature-DetailTabs :deep(.tx-tabs__nav-inner) {
  flex: 0 1 auto;
  min-width: 0;
  padding: 8px 16px;
}

.PluginFeature-DetailTabs :deep(.tx-tabs__nav-extra) {
  margin-left: auto;
  padding: 0 20px 0 12px;
}

.PluginFeature-CloseButton {
  white-space: nowrap;
}

.PluginFeature-Json {
  font-size: 12px;
  line-height: 1.6;
}

.PluginFeature-Description {
  max-width: min(680px, 72%);
  text-align: right;
  line-height: 1.55;
  overflow-wrap: anywhere;
}

.PluginFeature-OverviewIdentity {
  display: flex;
  align-items: center;
  gap: 14px;
  padding-bottom: 14px;
  margin-bottom: 2px;
  border-bottom: 1px solid var(--tx-border-color-extra-light);
}

.PluginFeature-OverviewIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: 0 0 auto;
  width: 40px;
  height: 40px;
  border-radius: 12px;
  overflow: hidden;
  font-size: 20px;
  color: var(--tx-color-white);
  background: linear-gradient(135deg, var(--tx-color-primary), var(--tx-color-primary-light-3));
  --icon-color: currentColor;
}

.PluginFeature-OverviewName {
  min-width: 0;
  font-size: 18px;
  font-weight: 700;
  line-height: 1.25;
  color: var(--tx-text-color-primary);
  overflow-wrap: anywhere;
}

.PluginFeature-WidgetBody {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px 18px 16px;
}

.PluginFeature-WidgetSummary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
}

.PluginFeature-WidgetSummaryText {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.PluginFeature-WidgetSummaryTitle {
  font-size: 13px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.PluginFeature-WidgetSummaryDesc {
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.PluginFeature-WidgetStatus {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  min-height: 28px;
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 600;
  line-height: 1;
  color: var(--tx-text-color-secondary);
  background: var(--tx-fill-color-light);
}

.PluginFeature-WidgetStatus.is-dev {
  color: var(--tx-color-warning);
  background: var(--tx-color-warning-light-9);
}

.PluginFeature-WidgetStatus.is-release {
  color: var(--tx-color-success);
  background: var(--tx-color-success-light-9);
}

.PluginFeature-WidgetStatus.is-missing {
  color: var(--tx-color-danger);
  background: var(--tx-color-danger-light-9);
}

.PluginFeature-WidgetPathList {
  display: flex;
  flex-direction: column;
}

.PluginFeature-WidgetPathRow {
  display: grid;
  grid-template-columns: minmax(108px, 148px) minmax(0, 1fr) auto;
  align-items: center;
  gap: 10px;
  min-height: 42px;
  padding: 8px 0;
  border-bottom: 1px solid var(--tx-border-color-extra-light);
}

.PluginFeature-WidgetPathRow:last-child {
  border-bottom: 0;
}

.PluginFeature-WidgetPathMeta {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--tx-text-color-secondary);
}

.PluginFeature-WidgetPathMeta > i {
  flex: 0 0 auto;
  font-size: 16px;
}

.PluginFeature-WidgetPathValue {
  min-width: 0;
  padding: 7px 10px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 1.3;
  color: var(--tx-text-color-primary);
  background: var(--tx-fill-color-lighter);
  border: 1px solid var(--tx-border-color-extra-light);
}

.PluginFeature-WidgetPathRow.is-primary .PluginFeature-WidgetPathValue {
  color: var(--tx-color-primary);
  background: var(--tx-color-primary-light-9);
  border-color: var(--tx-color-primary-light-8);
  font-weight: 600;
}

.PluginFeature-WidgetPathActions {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: 0 0 auto;
}

.PluginFeature-WidgetPathActions :deep(.tx-button) {
  min-width: 30px;
  width: 30px;
  height: 30px;
  padding: 0;
}

.PluginFeature-WidgetAlias {
  font-size: 12px;
  color: var(--tx-text-color-secondary);
  overflow-wrap: anywhere;
}

.PluginFeature-PreviewControls {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 12px;
}

.PluginFeature-PreviewSelect {
  flex: 1;
  min-width: 180px;
}

.PluginFeature-PreviewMeta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 12px;
  flex-wrap: wrap;
}

.PluginFeature-PreviewStatus {
  font-size: 12px;
  color: var(--tx-text-color-secondary);
  padding: 4px 8px;
  border-radius: 999px;
  background: var(--tx-fill-color-light);
}

.PluginFeature-PreviewStatus.is-ready {
  color: var(--tx-color-success);
  background: var(--tx-color-success-light-9);
}

.PluginFeature-PreviewStatus.is-loading {
  color: var(--tx-color-primary);
  background: var(--tx-color-primary-light-9);
}

.PluginFeature-PreviewStatus.is-error {
  color: var(--tx-color-danger);
  background: var(--tx-color-danger-light-9);
}

.PluginFeature-PreviewActions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.PluginFeature-PreviewSize {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-bottom: 12px;
}

.PluginFeature-PreviewSizeSelect {
  min-width: 160px;
}

.PluginFeature-PreviewSizeMeta {
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.PluginFeature-PreviewSizeHint {
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.PluginFeature-PreviewHint {
  font-size: 12px;
  color: var(--tx-text-color-secondary);
  margin-bottom: 12px;
}

.PluginFeature-PreviewMock {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}

.PluginFeature-PreviewMock :deep(.tx-input__textarea) {
  resize: vertical;
  min-height: 120px;
  max-height: 220px;
}

.PluginFeature-PreviewMockHeader {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.PluginFeature-PreviewMockError {
  font-size: 12px;
  color: var(--tx-color-danger);
}

.PluginFeature-PreviewIssues {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 12px;
}

.PluginFeature-PreviewIssue {
  border-radius: 8px;
  padding: 8px 10px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
}

.PluginFeature-PreviewIssue.is-warning {
  border-color: var(--tx-color-warning-light-7);
  background: var(--tx-color-warning-light-9);
}

.PluginFeature-PreviewIssue.is-error {
  border-color: var(--tx-color-danger-light-7);
  background: var(--tx-color-danger-light-9);
}

.PluginFeature-PreviewIssueTitle {
  font-size: 12px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.PluginFeature-PreviewIssueMessage {
  font-family: monospace;
  font-size: 11px;
  color: var(--tx-text-color-secondary);
  margin-top: 4px;
  overflow-wrap: anywhere;
}

.PluginFeature-PreviewIssueHint {
  font-size: 12px;
  color: var(--tx-text-color-regular);
  margin-top: 2px;
}

.PluginFeature-PreviewFrameHost {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px 0 6px;
}

.PluginFeature-PreviewFrame {
  position: relative;
  border-radius: 12px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-bg-color-page);
  overflow: hidden;
}

.PluginFeature-PreviewFrame.is-resizing {
  cursor: nwse-resize;
}

.PluginFeature-PreviewResizeHandle {
  position: absolute;
  right: 8px;
  bottom: 8px;
  width: 14px;
  height: 14px;
  padding: 0;
  box-shadow: none;
  border-radius: 4px;
  border: 1px solid var(--tx-border-color);
  background: var(--tx-fill-color-light);
  cursor: nwse-resize;
  opacity: 0.6;
}

.PluginFeature-PreviewResizeHandle:hover {
  opacity: 0.9;
}

.PluginFeature-PreviewResizeHandle.is-disabled {
  opacity: 0.2;
  cursor: not-allowed;
  pointer-events: none;
}

.PluginFeature-Path {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  direction: rtl;
}

.PluginFeature-PathText {
  direction: ltr;
  unicode-bidi: plaintext;
}

.PluginFeature-DevWarning {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  background: var(--tx-color-warning-light-9);
  border-top: 1px solid var(--tx-color-warning-light-7);
  color: var(--tx-color-warning);
  border-radius: 0 0 1.5rem 1.5rem;
}

.PluginFeature-DevWarningInfo {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}

.PluginFeature-DevWarningIcon {
  font-size: 18px;
  flex-shrink: 0;
}

.PluginFeature-DevWarningText {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.PluginFeature-DevWarningTitle {
  font-weight: 600;
  color: var(--tx-color-warning);
}

.PluginFeature-DevWarningDesc,
.PluginFeature-DevWarningReason,
.PluginFeature-DevWarningSuggestion {
  font-size: 12px;
  color: var(--tx-text-color-regular);
  word-break: break-word;
}

@media (max-width: 720px) {
  .PluginFeature-WidgetSummary {
    align-items: flex-start;
    flex-direction: column;
  }

  .PluginFeature-WidgetPathRow {
    grid-template-columns: 1fr auto;
  }

  .PluginFeature-WidgetPathMeta {
    grid-column: 1 / -1;
  }
}
</style>
