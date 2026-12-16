<script name="App" lang="ts" setup>
import { hasWindow } from '@talex-touch/utils/env'
import { isAssistantWindow, isCoreBox } from '@talex-touch/utils/renderer'
import { until } from '@vueuse/core'
import { useRoute } from 'vue-router'
import { useBeginnerGuide } from '~/composables/useBeginnerGuide'
import { useStartupInfo } from '~/modules/hooks/useStartupInfo'
import { setupLanguageSync, useLanguage } from '~/modules/lang'
import AppEntrance from './AppEntrance.vue'

const Beginner = defineAsyncComponent(() => import('~/views/base/begin/Beginner.vue'))
const AppShell = defineAsyncComponent(() => import('~/views/layout/AppShell.vue'))

const STANDALONE_UTILITY_HASH_PREFIXES = ['#/floating-notes', '#/script-runner'] as const

const MainWindowRuntimeServices = defineAsyncComponent(
  () => import('~/components/app/MainWindowRuntimeServices.vue')
)
useStartupInfo()
const currentRoute = useRoute()
const isStandaloneUtilityHash =
  hasWindow() &&
  STANDALONE_UTILITY_HASH_PREFIXES.some((prefix) => window.location.hash.startsWith(prefix))
const isStandaloneUtilityRoute = computed(
  () =>
    isStandaloneUtilityHash ||
    Boolean((currentRoute.meta as { standaloneUtility?: boolean } | undefined)?.standaloneUtility)
)
const isLightweightWindow = isCoreBox() || isAssistantWindow() || isStandaloneUtilityHash

const { visible: beginner, open: openBeginner } = useBeginnerGuide()
const mainRuntimeReady = ref(isLightweightWindow)

function handleBeginnerRequired(): void {
  if (isStandaloneUtilityRoute.value) return
  openBeginner()
}

/**
 * Initialize renderer-only services once the lifecycle is ready.
 */
async function init(): Promise<void> {
  if (isStandaloneUtilityHash) {
    try {
      const { initializeLanguage } = useLanguage()
      await initializeLanguage()
      setupLanguageSync()
    } catch {
      // Fall back to default locale if hydration is unavailable in utility popup.
    }
    return
  }

  if (isLightweightWindow) {
    return
  }

  if (!mainRuntimeReady.value) {
    await until(mainRuntimeReady).toBe(true)
  }
}
</script>

<template>
  <MainWindowRuntimeServices
    v-if="!isLightweightWindow"
    @beginner-required="handleBeginnerRequired"
    @ready="mainRuntimeReady = true"
  />
  <AppEntrance v-if="mainRuntimeReady" :on-ready="init">
    <router-view v-if="isStandaloneUtilityRoute" />
    <template v-else>
      <!--
        `AppShell` owns navigation now, so the old `#navbar` / `#plugins` / `#title` slots are gone.

        - store / intelligence / setting moved into `ShellSidebar` as first-class nav items.
        - details and styles left the sidebar; their routes stay reachable and get re-homed under
          settings categories in 08-04-settings-ia-primitives.
        - `PluginNavTree` (components/plugin/PluginNavTree.vue) has no place in the v2 sidebar and is
          intentionally unmounted here — NOT dead code. It gets re-mounted under
          「设置 › 插件与工具」 in 08-04-settings-ia-primitives.
      -->
      <AppShell />

      <Beginner v-if="beginner" />
    </template>
  </AppEntrance>
</template>
