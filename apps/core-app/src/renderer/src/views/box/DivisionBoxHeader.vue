<script setup lang="ts" name="DivisionBoxHeader">
import type { IBoxOptions } from '~/modules/box/adapter'
import type { IUseSearch } from '~/modules/box/adapter/types'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { DivisionBoxEvents } from '@talex-touch/utils/transport/events'
import { isDevEnv } from '@talex-touch/utils/env'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { TxIcon as TuffIcon } from '@talex-touch/tuffex/icon'
import { windowState } from '~/modules/hooks/core-box'
import { useStartupInfo } from '~/modules/hooks/useStartupInfo'
import { useRendererPlatform } from '~/modules/platform/renderer-platform'
import ActivatedProviders from './ActivatedProviders.vue'
import BoxInput from './BoxInput.vue'

const props = withDefaults(defineProps<Props>(), {
  showInput: true,
  providers: () => []
})

const emit = defineEmits<
  Emits & {
    (e: 'deactivate-provider', id: string): void
  }
>()

const { isMac } = useRendererPlatform()
const { t } = useI18n()
const { startupInfo } = useStartupInfo()
const isAppDev = computed(() => isDevEnv() || startupInfo.value?.isDev === true)

interface Props {
  searchVal: string
  boxOptions: IBoxOptions
  showInput?: boolean
  placeholder?: string
  providers?: IUseSearch['activeActivations']['value']
}

interface Emits {
  (e: 'update:searchVal', value: string): void
}

const transport = useTuffTransport()

const boxInputRef = ref()
defineExpose({ boxInputRef })

const inputValue = computed({
  get: () => props.searchVal,
  set: (v) => emit('update:searchVal', v)
})

// Window control state
const pinned = ref(Boolean(windowState.divisionBox?.config.alwaysOnTop))
const opacity = ref(1.0)

const opacityIcon = computed(() => {
  if (opacity.value >= 0.9) return 'i-carbon-circle-filled'
  if (opacity.value >= 0.5) return 'i-carbon-circle-outline'
  return 'i-carbon-circle-dash'
})

async function handlePin(): Promise<void> {
  const sessionId = windowState.divisionBox?.sessionId
  if (!sessionId) return
  const response = await transport.send(DivisionBoxEvents.togglePin, { sessionId })
  if (response?.success && response.data) pinned.value = response.data.isPinned
}

async function handleOpacity(): Promise<void> {
  const sessionId = windowState.divisionBox?.sessionId
  if (!sessionId) return
  const nextOpacity = opacity.value >= 0.9 ? 0.8 : opacity.value >= 0.6 ? 0.5 : 1.0
  const response = await transport.send(DivisionBoxEvents.setOpacity, {
    sessionId,
    opacity: nextOpacity
  })
  if (response?.success && response.data) opacity.value = response.data.opacity
}

async function handleDebug(): Promise<void> {
  const sessionId = windowState.divisionBox?.sessionId
  if (!sessionId) return
  await transport.send(DivisionBoxEvents.toggleDevTools, { sessionId })
}
</script>

<template>
  <div class="DivisionBoxHeader" :class="{ 'is-mac': isMac }">
    <!-- macOS: Left traffic light padding -->
    <div v-if="isMac" class="DivisionBox-TrafficLight" />

    <!-- Activated Providers -->
    <ActivatedProviders
      v-if="providers && providers.length > 0"
      :providers="providers"
      :closable="false"
      @deactivate-provider="emit('deactivate-provider', $event)"
    />

    <!-- Input (optional based on config) -->
    <BoxInput
      v-if="showInput"
      ref="boxInputRef"
      v-model="inputValue"
      :box-options="boxOptions"
      :placeholder="placeholder"
      class="DivisionBox-Input"
    />

    <!-- Spacer to push controls to right -->
    <div class="DivisionBox-Spacer" />

    <!-- Window Controls -->
    <div class="DivisionBox-Controls">
      <button
        type="button"
        class="control-btn"
        :title="t('corebox.opacity')"
        @click="handleOpacity"
      >
        <TuffIcon
          :icon="{ type: 'class', value: opacityIcon }"
          :alt="t('corebox.opacity')"
          :size="18"
        />
      </button>
      <button
        v-if="isAppDev"
        type="button"
        class="control-btn"
        :title="t('corebox.debug')"
        @click="handleDebug"
      >
        <TuffIcon
          :icon="{ type: 'class', value: 'i-carbon-debug' }"
          :alt="t('corebox.debug')"
          :size="18"
        />
      </button>
      <button
        type="button"
        class="control-btn"
        :class="{ active: pinned }"
        :title="t('corebox.alwaysOnTop')"
        @click="handlePin"
      >
        <TuffIcon
          :icon="{ type: 'class', value: pinned ? 'i-ri-pushpin-2-line' : 'i-ri-pushpin-2-fill' }"
          :alt="t('corebox.alwaysOnTop')"
          :size="18"
        />
      </button>
    </div>

    <!-- Windows: Right window controls padding -->
    <div v-if="!isMac" class="DivisionBox-WindowControls" />
  </div>
</template>

<style lang="scss" scoped>
.DivisionBoxHeader {
  display: flex;
  align-items: center;
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 4px 8px;
  box-sizing: border-box;
  -webkit-app-region: drag;
}

.DivisionBox-TrafficLight {
  width: 92px; // Traffic lights plus a small visual gap; DivisionBox has no logo
  flex-shrink: 0;
}

.DivisionBox-WindowControls {
  width: 132px; // Windows controls ~= 138px, minus some padding
  flex-shrink: 0;
  -webkit-app-region: no-drag;
}

.DivisionBox-Input {
  flex: 1;
  min-width: 140px;
  max-width: 400px;
  margin-inline-start: 12px;
  -webkit-app-region: no-drag;

  :deep(.BoxInput-Wrapper) {
    font-size: 15px;
    height: 36px !important;
  }

  :deep(input) {
    font-size: 15px;
  }

  :deep(.BoxInput-Placeholder) {
    font-size: 15px;
  }
}

:deep(.ActivatedProvidersContainer) {
  flex-shrink: 0;
  -webkit-app-region: no-drag;

  .activated-provider-pill {
    font-size: 0.75rem;
    border-radius: 9px;
  }

  .Activated-Provider-PillMajor {
    padding: 0.25rem 0.45rem;
    gap: 0.2rem;

    &::after {
      border-radius: 9px;
    }
  }

  .Activated-Provider-FallbackIcon {
    width: 0.875rem;
    height: 0.875rem;
    flex: 0 0 0.875rem;
  }

  .Activated-Provider-PillMajor-Label {
    font-size: 0.75rem;
    max-width: min(16rem, 30vw);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    animation: none;
  }
}

.DivisionBox-Spacer {
  flex: 1;
  min-width: 24px;
  height: 100%;
  align-self: stretch;
}

.DivisionBox-Spacer {
  flex: 1;
  min-width: 0;
}

.DivisionBox-Controls {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  padding: 0 0.5rem;
  flex-shrink: 0;
  -webkit-app-region: no-drag;

  .control-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 32px;
    height: 32px;
    padding: 0;
    border: none;
    color: var(--tx-text-color-regular);
    background: transparent;
    border-radius: 6px;
    cursor: pointer;
    transition: opacity 0.15s ease;
    opacity: 0.7;

    &:hover {
      opacity: 1;
      color: var(--tx-text-color-primary);
      background-color: var(--tx-fill-color-light);
    }

    &.active {
      opacity: 1;
      color: var(--tx-color-primary);
      background-color: var(--tx-color-primary-light-9);
    }
  }
}
</style>

<style lang="scss">
.division-box {
  div.CoreBox {
    display: flex !important;
    padding: 0 !important;
    -webkit-app-region: drag;

    .BoxInput,
    .CoreBox-Configure,
    .PrefixPart,
    .DivisionBox-Controls,
    .DivisionBox-Input,
    .ActivatedProvidersContainer {
      -webkit-app-region: no-drag;
    }
  }

  .CoreBoxRes {
    display: flex !important;
  }
}
</style>
