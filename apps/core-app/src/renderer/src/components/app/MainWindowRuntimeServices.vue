<script setup lang="ts">
import { appSettings } from '@talex-touch/utils/renderer/storage'
import { usePermissionStartup } from '~/composables/usePermissionStartup'
import { useStartupPermissionAudit } from '~/composables/useStartupPermissionAudit'
import { appSetting } from '~/modules/storage/app-storage'
import { useDropperResolver } from '~/modules/hooks/dropper-resolver'
import { useGlobalBatteryOptimizer } from '~/modules/hooks/useBatteryOptimizer'
import { setupLanguageSync, useLanguage } from '~/modules/lang'
import { captureAppContext } from '~/modules/mention/dialog-mention'
import { reportRendererOperationalError } from '~/modules/observability'

const emit = defineEmits<{
  beginnerRequired: []
  ready: []
}>()

const { initializeLanguage } = useLanguage()
const { runAudit: runStartupPermissionAudit } = useStartupPermissionAudit()

captureAppContext()
usePermissionStartup()
useGlobalBatteryOptimizer()

async function init(): Promise<void> {
  try {
    await initializeLanguage()
    setupLanguageSync()
  } catch (error) {
    reportRendererOperationalError({
      domain: 'renderer-bootstrap',
      operation: 'language-initialization',
      error,
      code: 'RENDERER_LANGUAGE_INITIALIZATION_FAILED',
      userImpact: 'degraded'
    })
  }

  useDropperResolver()

  await appSettings.whenHydrated()
  // Crash-safety: if a previous Settings guide replay crashed while Done.vue was mounted, clear
  // stale persisted `shortcutArmed` so the main-process CoreBox shortcut is never stranded.
  const beginnerState = appSetting?.beginner as
    | { init?: boolean; shortcutArmed?: boolean }
    | undefined
  if (beginnerState?.init === true && beginnerState.shortcutArmed === true) {
    beginnerState.shortcutArmed = false
  }
  void runStartupPermissionAudit()
  if (!appSetting?.beginner?.init) {
    emit('beginnerRequired')
  }
}

onMounted(() => {
  void init().finally(() => {
    emit('ready')
  })
})
</script>

<template>
  <slot />
</template>
