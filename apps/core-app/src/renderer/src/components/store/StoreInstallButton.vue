<script setup lang="ts" name="StoreInstallButton">
/**
 * StoreInstallButton - Reusable plugin installation button component.
 *
 * Keeps consistent pill dimensions across actionable and in-flight stages
 * (install, upgrade, queued, downloading, verifying, installing) so market rows
 * and cards never jump width or height while tasks transition.
 */
import type { PluginInstallProgressEvent } from '@talex-touch/utils/plugin'
import { TxButton } from '@talex-touch/tuffex/button'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

interface Props {
  /** Name of the plugin (used for display/tracking) */
  pluginName?: string
  /** Whether the plugin is already installed locally */
  isInstalled?: boolean
  /** Whether a newer version is available */
  hasUpgrade?: boolean
  /** Currently installed version */
  installedVersion?: string
  /** Store version available */
  storeVersion?: string
  /** Current installation task progress (if any) */
  installTask?: PluginInstallProgressEvent | null
  /** Whether to show in mini mode (compact pill button) */
  mini?: boolean
  /** Whether the catalog manifest SDK can run on this host version */
  isCompatible?: boolean
  /** Whether this privileged plugin can only be updated with the client. */
  isBundledManaged?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  pluginName: '',
  isInstalled: false,
  hasUpgrade: false,
  installedVersion: '',
  storeVersion: '',
  installTask: null,
  mini: true,
  isCompatible: true,
  isBundledManaged: false
})

const emit = defineEmits<{
  /** Emitted when user clicks install button */
  (e: 'install'): void
}>()

const { t } = useI18n()

/** Set of stages that indicate active installation */
const ACTIVE_STAGES = new Set<PluginInstallProgressEvent['stage']>([
  'queued',
  'downloading',
  'verifying',
  'awaiting-confirmation',
  'installing'
])

/** Current installation stage from task */
const installStage = computed<PluginInstallProgressEvent['stage'] | null>(() => {
  return props.installTask?.stage ?? null
})

/** Whether installation is currently in progress */
const isActiveStage = computed(() =>
  installStage.value ? ACTIVE_STAGES.has(installStage.value) : false
)

const isDownloadingStage = computed(() => installStage.value === 'downloading')

/** Download progress percentage (0-100) */
const progressValue = computed(() => {
  if (typeof props.installTask?.progress === 'number') {
    return Math.max(0, Math.min(100, Math.round(props.installTask.progress)))
  }
  return null
})

/** Progress value rendered by TxButton's full-width background progress layer */
const buttonProgress = computed(() => {
  if (
    (installStage.value === 'downloading' || installStage.value === 'verifying') &&
    progressValue.value !== null
  ) {
    return progressValue.value
  }
  return undefined
})

/** Result state rendered by TxButton after the task leaves the active stages */
const buttonStatus = computed<'' | 'success' | 'warning' | 'error'>(() => {
  switch (installStage.value) {
    case 'completed':
      return 'success'
    case 'failed':
      return 'error'
    case 'cancelled':
      return 'warning'
    default:
      return ''
  }
})

/** Whether to show spinning loader */
const showSpinner = computed(
  () =>
    installStage.value === 'installing' ||
    (installStage.value === 'downloading' && progressValue.value === null)
)

/** Button tone type */
const buttonType = computed<'primary' | 'warning' | undefined>(() => {
  if (installStage.value === 'awaiting-confirmation') return 'warning'
  if (isActiveStage.value) return 'primary'
  if (!props.isBundledManaged && props.isCompatible && (!props.isInstalled || props.hasUpgrade)) {
    return 'primary'
  }
  return undefined
})

/** Button icon based on current state */
const buttonIcon = computed(() => {
  if (props.isBundledManaged) return 'i-ri-shield-check-line'
  if (!props.isCompatible && !installStage.value) {
    return 'i-ri-error-warning-line'
  }
  if (props.isInstalled && props.hasUpgrade && !installStage.value) {
    return 'i-ri-arrow-up-circle-line'
  }
  if (props.isInstalled && !installStage.value) {
    return 'i-ri-check-double-line'
  }

  switch (installStage.value) {
    case 'queued':
      return 'i-ri-time-line'
    case 'verifying':
      return 'i-ri-shield-check-line'
    case 'awaiting-confirmation':
      return 'i-ri-shield-keyhole-line'
    default:
      return 'i-ri-download-line'
  }
})

/** Button label text based on current state */
const buttonLabel = computed(() => {
  if (props.isBundledManaged) return t('store.clientManaged')
  if (!props.isCompatible && !installStage.value) {
    return t('store.incompatible')
  }
  if (props.isInstalled && props.hasUpgrade && !installStage.value) {
    return t('store.upgrade')
  }
  if (props.isInstalled && !installStage.value) {
    return t('store.installed')
  }

  switch (installStage.value) {
    case 'queued':
      return t('store.installation.status.queued')
    case 'downloading':
      // Show pure percentage without redundant "Downloading" text.
      return progressValue.value !== null ? `${progressValue.value}%` : '0%'
    case 'verifying':
      return t('store.installation.status.verifying')
    case 'awaiting-confirmation':
      return t('store.installation.status.awaitingConfirm')
    case 'installing':
      return t('store.installation.status.installing')
    case 'completed':
      return t('store.installation.status.completed')
    case 'failed':
      return t('store.installation.status.failed')
    case 'cancelled':
      return t('store.installation.status.cancelled')
    default:
      return t('store.install')
  }
})

const buttonTitle = computed(() => {
  if (props.isBundledManaged) return t('store.clientManagedHint')
  if (!props.isCompatible) return t('store.incompatible')
  if (isDownloadingStage.value) {
    return `${t('store.installation.status.downloading')} ${buttonLabel.value}`
  }
  return undefined
})

/** Whether install button should be disabled */
const isDisabled = computed(() => {
  if (props.isBundledManaged) return true
  if (!props.isCompatible) return true
  if (isActiveStage.value) return true
  if (props.isInstalled && !props.hasUpgrade) return true
  return false
})

function handleClick(event: MouseEvent): void {
  event.stopPropagation()
  if (!isDisabled.value) {
    emit('install')
  }
}
</script>

<template>
  <TxButton
    variant="flat"
    class="StoreInstallButton"
    :type="buttonType"
    :size="mini ? 'sm' : undefined"
    :title="buttonTitle"
    :disabled="isDisabled"
    :loading="showSpinner"
    :progress="buttonProgress"
    :show-progress="false"
    :status="buttonStatus"
    :icon="buttonStatus ? undefined : buttonIcon"
    :class="{
      'is-mini': mini,
      'is-active-stage': isActiveStage,
      'is-downloading': isDownloadingStage,
      'is-queued': installStage === 'queued',
      'upgrade-available':
        !isBundledManaged && isCompatible && hasUpgrade && isInstalled && !isActiveStage
    }"
    @click="handleClick"
  >
    <span class="StoreInstallButton-Label" :class="{ 'is-percent': isDownloadingStage }">
      {{ buttonLabel }}
    </span>
  </TxButton>
</template>

<style scoped lang="scss">
.StoreInstallButton {
  &.is-mini {
    min-width: 78px;
    height: 28px;
    min-height: 28px;
    padding-inline: 12px;
    border-radius: 999px;
    font-size: 12px;
    line-height: 1;
  }

  &.is-queued,
  &.is-downloading {
    opacity: 1;
  }

  &.is-queued {
    --tx-button-disabled-opacity: 0.86;
  }

  &.is-downloading {
    --tx-button-disabled-opacity: 1;
    border-color: color-mix(in srgb, var(--tx-color-primary) 42%, transparent);
    background: color-mix(in srgb, var(--tx-color-primary) 10%, var(--tx-bg-color-overlay));
    color: var(--tx-color-primary);

    :deep(.tx-button__progress-fill) {
      background: color-mix(in srgb, var(--tx-color-primary) 24%, transparent);
      transition: transform 0.2s ease-out;
    }

    :deep(.tx-button__inner) {
      gap: 5px;
    }
  }
}

.StoreInstallButton-Label {
  white-space: nowrap;

  &.is-percent {
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    min-width: 3ch;
    text-align: center;
  }
}
</style>
