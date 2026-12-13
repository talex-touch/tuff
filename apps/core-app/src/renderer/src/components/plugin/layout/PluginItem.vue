<script lang="ts" name="PluginItem" setup>
import type { ITouchPlugin } from '@talex-touch/utils'
import { PluginStatus as EPluginStatus } from '@talex-touch/utils'
import { TxIcon as TuffIcon } from '@talex-touch/tuffex/icon'
import { TxPopover } from '@talex-touch/tuffex/popover'
import { TxScroll } from '@talex-touch/tuffex/scroll'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import DefaultIcon from '~/assets/svg/EmptyAppPlaceholder.svg?url'
import { describePluginIssue, describePluginLoadError } from '~/modules/plugin/plugin-issue-display'
import { pluginSDK } from '~/modules/sdk/plugin-sdk'
import { devLog } from '~/utils/dev-log'

const props = defineProps<{
  plugin: ITouchPlugin
  shrink?: boolean
  isTarget?: boolean
}>()

const { t, locale } = useI18n()
const togglePending = ref(false)

const hasIssues = computed(() => Boolean(props.plugin.issues && props.plugin.issues.length > 0))
const hasErrors = computed(() =>
  Boolean(props.plugin.issues?.some((issue) => issue.type === 'error'))
)
const describedIssues = computed(() =>
  (props.plugin.issues ?? []).map((issue) => ({
    issue,
    display: describePluginIssue(issue, t, locale.value)
  }))
)

const pluginDisplayName = computed(() => props.plugin.displayName || props.plugin.name)

const pluginSummary = computed(() => {
  if (props.plugin.loadState === 'loading') {
    return t('plugin.summary.loading')
  }

  if (props.plugin.loadState === 'load_failed') {
    return (
      describePluginLoadError(props.plugin, t, locale.value)?.title ||
      t('plugin.summary.loadFailed')
    )
  }

  return props.plugin.desc || describePluginLoadError(props.plugin, t, locale.value)?.title || ''
})

const shouldPreservePluginIconColor = computed(() => {
  const icon = props.plugin.icon
  if (!icon || icon.type === 'class' || icon.type === 'builtin' || icon.type === 'emoji') {
    return false
  }

  const value = icon.value.trim().toLowerCase()
  if (!value || value.startsWith('data:image/svg+xml')) return false

  const [path] = value.split(/[?#]/)
  return !path.endsWith('.svg')
})

const pluginIconStyle = {
  '--icon-color': 'currentColor'
}

const isRunning = computed(
  () =>
    props.plugin.status === EPluginStatus.ENABLED || props.plugin.status === EPluginStatus.ACTIVE
)

const isTransitioning = computed(
  () =>
    props.plugin.status === EPluginStatus.LOADING ||
    props.plugin.status === EPluginStatus.DISABLING ||
    props.plugin.status === EPluginStatus.DEV_RECONNECTING
)

const isErrorState = computed(
  () =>
    props.plugin.status === EPluginStatus.LOAD_FAILED ||
    props.plugin.status === EPluginStatus.CRASHED
)

const isDevDisconnected = computed(() => props.plugin.status === EPluginStatus.DEV_DISCONNECTED)

const statusDotClass = computed(() => {
  if (isErrorState.value) return 'is-danger'
  if (isDevDisconnected.value || isTransitioning.value) return 'is-warning'
  if (isRunning.value) return 'is-success'
  return 'is-muted'
})

async function handleToggle(nextEnabled: boolean): Promise<void> {
  if (togglePending.value || isTransitioning.value) return
  togglePending.value = true
  try {
    if (nextEnabled) {
      await pluginSDK.enable(props.plugin.name)
    } else {
      await pluginSDK.disable(props.plugin.name)
    }
  } catch (error) {
    devLog(`[PluginItem] Failed to toggle plugin ${props.plugin.name}:`, error)
  } finally {
    togglePending.value = false
  }
}

async function handleRecoverAction(): Promise<void> {
  if (togglePending.value) return
  togglePending.value = true
  try {
    if (isDevDisconnected.value) {
      await pluginSDK.reconnectDevServer(props.plugin.name)
    } else if (props.plugin.status === EPluginStatus.LOAD_FAILED) {
      await pluginSDK.reload(props.plugin.name)
    } else {
      await pluginSDK.enable(props.plugin.name)
    }
  } catch (error) {
    devLog(`[PluginItem] Failed to recover plugin ${props.plugin.name}:`, error)
  } finally {
    togglePending.value = false
  }
}
</script>

<template>
  <div
    class="PluginItem"
    :class="{
      'is-target': isTarget,
      'is-dev': plugin.dev?.enable,
      'is-running': isRunning
    }"
    role="button"
    tabindex="0"
    @keydown.enter.self="($event.currentTarget as HTMLElement)?.click()"
    @keydown.space.self.prevent="($event.currentTarget as HTMLElement)?.click()"
  >
    <div class="PluginItem-IconWrap">
      <TuffIcon
        class="PluginItem-Icon"
        :empty="DefaultIcon"
        :icon="plugin.icon"
        :alt="pluginDisplayName"
        :colorful="shouldPreservePluginIconColor"
        :size="22"
        :style="pluginIconStyle"
      />
      <span class="PluginItem-StatusDot" :class="statusDotClass" aria-hidden="true" />
    </div>

    <div class="PluginItem-Body">
      <div class="PluginItem-TitleRow">
        <span class="PluginItem-Name" :title="pluginDisplayName">
          {{ pluginDisplayName }}
        </span>

        <span v-if="plugin.dev?.enable" class="PluginItem-DevTag">DEV</span>

        <TxPopover v-if="hasIssues" placement="right-start" :width="300" trigger="hover">
          <template #reference>
            <button
              type="button"
              class="PluginItem-IssueBtn"
              :class="hasErrors ? 'is-error' : 'is-warning'"
              :aria-label="t('plugin.issues.title')"
              @click.stop
            >
              <i class="i-ri-error-warning-fill" aria-hidden="true" />
            </button>
          </template>
          <div class="PluginItem-IssuesPanel">
            <div class="PluginItem-IssuesTitle">{{ t('plugin.issues.title') }}</div>
            <TxScroll native no-padding class="PluginItem-IssuesList">
              <div
                v-for="({ issue, display }, index) in describedIssues"
                :key="index"
                class="PluginItem-IssueRow"
                :class="issue.type === 'error' ? 'is-error' : 'is-warning'"
              >
                <i
                  class="PluginItem-IssueRowIcon"
                  :class="
                    issue.type === 'error'
                      ? 'i-ri-close-circle-fill is-error'
                      : 'i-ri-alert-fill is-warning'
                  "
                  aria-hidden="true"
                />
                <div class="PluginItem-IssueRowCopy">
                  <p class="PluginItem-IssueRowTitle">{{ display.title }}</p>
                  <p v-if="issue.source" class="PluginItem-IssueRowSource">
                    {{ t('plugin.issues.source', { source: issue.source }) }}
                  </p>
                  <p v-if="display.detail" class="PluginItem-IssueRowDetail">
                    {{ display.detail }}
                  </p>
                </div>
              </div>
            </TxScroll>
          </div>
        </TxPopover>
      </div>

      <p class="PluginItem-Summary" :title="pluginSummary">
        {{ pluginSummary }}
      </p>
    </div>

    <div class="PluginItem-Control" @click.stop>
      <button
        v-if="isErrorState || isDevDisconnected"
        type="button"
        class="PluginItem-RecoverBtn"
        :class="isErrorState ? 'is-danger' : 'is-warning'"
        :disabled="togglePending"
        :title="
          isDevDisconnected ? t('plugin.status.devDisconnected') : t('plugin.status.loadFailed')
        "
        :aria-label="isDevDisconnected ? t('plugin.actions.reconnect') : t('plugin.actions.reload')"
        @click="handleRecoverAction"
      >
        <i :class="isDevDisconnected ? 'i-ri-link' : 'i-ri-refresh-line'" aria-hidden="true" />
      </button>

      <TxSwitch
        v-else
        size="small"
        :model-value="isRunning"
        :loading="togglePending || isTransitioning"
        :aria-label="`${t('plugin.toggleEnable')}: ${pluginDisplayName}`"
        @update:model-value="handleToggle"
      />
    </div>
  </div>
</template>

<style lang="scss" scoped>
.PluginItem {
  position: relative;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 54px;
  padding: 8px 10px;
  border-radius: 10px;
  color: var(--tx-text-color-primary);
  cursor: pointer;
  user-select: none;
  box-sizing: border-box;

  &:hover {
    background: var(--tx-fill-color-lighter);
  }

  &.is-target {
    background: color-mix(in srgb, var(--tx-color-primary) 12%, transparent);
    box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-primary) 34%, transparent);
  }

  &.is-dev {
    background-image: repeating-linear-gradient(
      -45deg,
      transparent,
      transparent 10px,
      color-mix(in srgb, var(--tx-color-warning) 5%, transparent) 10px,
      color-mix(in srgb, var(--tx-color-warning) 5%, transparent) 20px
    );
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: -2px;
  }
}

.PluginItem-IconWrap {
  position: relative;
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--tx-fill-color-light);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-extra-light);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.PluginItem-StatusDot {
  position: absolute;
  right: -2px;
  bottom: -2px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  box-shadow: 0 0 0 2px var(--tx-bg-color-overlay);

  &.is-success {
    background: var(--tx-color-success);
  }

  &.is-warning {
    background: var(--tx-color-warning);
  }

  &.is-danger {
    background: var(--tx-color-danger);
  }

  &.is-muted {
    background: var(--tx-text-color-placeholder);
  }
}

.PluginItem-Body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.PluginItem-TitleRow {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.PluginItem-Name {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--tx-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.PluginItem-DevTag {
  flex-shrink: 0;
  padding: 0 4px;
  height: 15px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--tx-color-warning) 16%, transparent);
  color: var(--tx-color-warning);
  font-size: 9.5px;
  font-weight: 600;
  line-height: 15px;
  letter-spacing: 0.03em;
}

.PluginItem-IssueBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: transparent;
  cursor: help;
  flex-shrink: 0;

  i {
    font-size: 14px;
  }

  &.is-error {
    color: var(--tx-color-danger);
  }

  &.is-warning {
    color: var(--tx-color-warning);
  }
}

.PluginItem-Summary {
  margin: 0;
  font-size: 11.5px;
  line-height: 1.35;
  color: var(--tx-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.PluginItem-Control {
  flex-shrink: 0;
  display: flex;
  align-items: center;
}

.PluginItem-RecoverBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: 7px;
  cursor: pointer;

  i {
    font-size: 14px;
  }

  &.is-danger {
    background: color-mix(in srgb, var(--tx-color-danger) 14%, transparent);
    color: var(--tx-color-danger);
  }

  &.is-warning {
    background: color-mix(in srgb, var(--tx-color-warning) 14%, transparent);
    color: var(--tx-color-warning);
  }

  &:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
}

.PluginItem-IssuesPanel {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.PluginItem-IssuesTitle {
  font-size: 12px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.PluginItem-IssuesList :deep(.tx-scroll__native) {
  max-height: 240px;
}

.PluginItem-IssueRow {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 6px;

  & + & {
    margin-top: 6px;
  }

  &.is-error {
    background: color-mix(in srgb, var(--tx-color-danger) 10%, transparent);
  }

  &.is-warning {
    background: color-mix(in srgb, var(--tx-color-warning) 10%, transparent);
  }
}

.PluginItem-IssueRowIcon {
  flex-shrink: 0;
  margin-top: 2px;
  font-size: 14px;

  &.is-error {
    color: var(--tx-color-danger);
  }

  &.is-warning {
    color: var(--tx-color-warning);
  }
}

.PluginItem-IssueRowCopy {
  min-width: 0;
  font-size: 12px;

  p {
    margin: 0;
  }
}

.PluginItem-IssueRowTitle {
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.PluginItem-IssueRowSource {
  margin-top: 2px;
  color: var(--tx-text-color-secondary);
}

.PluginItem-IssueRowDetail {
  margin-top: 2px;
  font-family: var(--tx-font-mono, ui-monospace, 'SF Mono', monospace);
  word-break: break-word;
  color: var(--tx-text-color-regular);
}
</style>
