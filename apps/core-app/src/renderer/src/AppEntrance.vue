<script name="AppEntrance" setup lang="ts">
import { preloadRemoveOverlay } from '@talex-touch/utils/preload'
import { useArgMapper } from '@talex-touch/utils/renderer'
import { configureZIndex } from '@talex-touch/tuffex/utils'
import { Toaster } from 'vue-sonner'
import type { AppEntranceMode } from './modules/devtools/app-entrance-log'
import { logAppEntranceMode } from './modules/devtools/app-entrance-log'
import { useAppLifecycle } from './modules/hooks/useAppLifecycle'
import { useAppState } from './modules/hooks/useAppStates'
import { useStartupInfo } from './modules/hooks/useStartupInfo'
import { resolvedTheme } from './modules/storage/theme-style'
import { createRendererLogger } from './utils/renderer-log'

const CoreBox = defineAsyncComponent(() => import('./views/box/CoreBox.vue'))
const MetaOverlay = defineAsyncComponent(() => import('./views/meta/MetaOverlay.vue'))
const OmniPanel = defineAsyncComponent(() => import('./views/omni-panel/OmniPanel.vue'))
const UpdateRestartOverlay = defineAsyncComponent(
  () => import('./components/update/UpdateRestartOverlay.vue')
)
const VoiceDock = defineAsyncComponent(() => import('./views/assistant/VoiceDock.vue'))
const ScreenshotOverlay = defineAsyncComponent(
  () => import('./views/screenshot/ScreenshotOverlay.vue')
)
const QuickCameraView = defineAsyncComponent(
  () => import('./views/quick-camera/QuickCameraView.vue')
)

const props = defineProps<{
  onReady: () => Promise<void>
}>()
const init = ref(false)
const { appStates } = useAppState()
const { entry } = useAppLifecycle()
const { startupContext, startupInfo } = useStartupInfo()
const argMapper = useArgMapper()
const entranceLog = createRendererLogger('AppEntrance')

const appEntranceMode = computed<AppEntranceMode>(() => {
  return startupContext.value?.windowMode ?? 'MainApp'
})
const isQuickCameraSurface = computed(() => {
  if (appEntranceMode.value !== 'MainApp') return false
  if (window.location.hash.startsWith('#/quick-camera')) return true
  try {
    return new URLSearchParams(window.location.search).get('surface') === 'quick-camera'
  } catch {
    return false
  }
})
const showUpdateIndicator = computed(() => {
  return (
    startupContext.value?.windowMode === 'MainApp' &&
    !isQuickCameraSurface.value &&
    appStates.hasUpdate
  )
})

async function initializeEntrance(): Promise<void> {
  if (isQuickCameraSurface.value) {
    preloadRemoveOverlay()
    init.value = true
    return
  }
  await entry(props.onReady)
  const mode = appEntranceMode.value
  if (mode === 'CoreBox' && argMapper.rawCoreType && import.meta.env.DEV) {
    entranceLog.warn('Unknown coreType, fallback to CoreBox', {
      rawCoreType: argMapper.rawCoreType
    })
  }

  logAppEntranceMode(
    mode,
    {
      startupInfoId: startupInfo.value?.id,
      platform: startupInfo.value?.platform
    },
    { onceKey: `appentrance:${mode}` }
  )
  init.value = true
}

configureZIndex({ seed: 10000 })

onMounted(() => {
  void initializeEntrance()
})

watchEffect(() => {
  const mode = appEntranceMode.value
  document.body.classList.toggle('core-box', mode === 'CoreBox' || mode === 'DivisionBox')
  document.body.classList.toggle('division-box', mode === 'DivisionBox')
  document.body.classList.toggle('screenshot-surface', mode === 'ScreenshotOverlay')
})
</script>

<template>
  <div class="AppEntrance absolute inset-0" :class="{ 'has-update': showUpdateIndicator }">
    <Toaster
      v-if="
        !isQuickCameraSurface &&
        appEntranceMode !== 'CoreBox' &&
        appEntranceMode !== 'DivisionBox' &&
        appEntranceMode !== 'ScreenshotOverlay'
      "
      position="top-right"
      :theme="resolvedTheme"
      rich-colors
    />
    <UpdateRestartOverlay v-if="!isQuickCameraSurface" />
    <WhatsChangedDialog v-if="appEntranceMode === 'MainApp' && !isQuickCameraSurface" />
    <template v-if="isQuickCameraSurface">
      <QuickCameraView />
    </template>
    <template v-else-if="appEntranceMode === 'MetaOverlay'">
      <MetaOverlay />
    </template>
    <template v-else-if="appEntranceMode === 'AssistantVoiceDock'">
      <VoiceDock />
    </template>
    <template v-else-if="appEntranceMode === 'ScreenshotOverlay'">
      <ScreenshotOverlay />
    </template>
    <template v-else-if="appEntranceMode === 'OmniPanel'">
      <OmniPanel />
    </template>
    <template v-else-if="appEntranceMode === 'CoreBox' || appEntranceMode === 'DivisionBox'">
      <CoreBox />
    </template>
    <template v-else-if="init">
      <slot />
    </template>
  </div>
</template>
