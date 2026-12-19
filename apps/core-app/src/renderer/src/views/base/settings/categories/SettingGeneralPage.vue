<script lang="ts" name="SettingGeneralPage" setup>
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import SettingsPage from '~/components/settings/SettingsPage.vue'
import { appSetting } from '~/modules/storage/app-storage'
import { SETTINGS_PANEL_QUERY } from '../../../../../../shared/app-destinations'
import {
  isBetaFeatureEnabled,
  isCoreBoxWidgetsEnabled
} from '../../../../../../shared/beta-features'
import SettingBetaFeatures from '../SettingBetaFeatures.vue'
import SettingCoreBoxWidgets from '../SettingCoreBoxWidgets.vue'
import SettingLauncherImport from '../SettingLauncherImport.vue'
import SettingSecretVault from '../SettingSecretVault.vue'
import SettingSentry from '../SettingSentry.vue'
import SettingSetup from '../SettingSetup.vue'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()

const coreBoxWidgetsRef = ref<InstanceType<typeof SettingCoreBoxWidgets> | null>(null)
const widgetsDeepLinked = ref(false)

const secretVaultEnabled = computed(() => isBetaFeatureEnabled(appSetting, 'secretVault'))
const coreBoxWidgetsEnabled = computed(() => isCoreBoxWidgetsEnabled(appSetting))

watch(
  [() => route.query[SETTINGS_PANEL_QUERY], () => route.hash],
  async ([panel, hash]) => {
    const isWidgetsTarget =
      panel === 'widgets' || hash === '#widgets' || hash === '#corebox-widgets'
    if (!isWidgetsTarget) return
    widgetsDeepLinked.value = true
    await nextTick()
    coreBoxWidgetsRef.value?.scrollIntoView()
    if (panel === 'widgets') {
      const { [SETTINGS_PANEL_QUERY]: _opened, ...rest } = route.query
      void router.replace({ query: rest })
    }
  },
  { immediate: true }
)
</script>

<template>
  <SettingsPage :title="t('settingsNav.category.general')">
    <SettingSetup />
    <SettingLauncherImport />
    <SettingBetaFeatures />
    <SettingCoreBoxWidgets
      v-if="coreBoxWidgetsEnabled || widgetsDeepLinked"
      ref="coreBoxWidgetsRef"
      :deep-linked="widgetsDeepLinked"
    />
    <SettingSecretVault v-if="secretVaultEnabled" />
    <!--
      Telemetry consent lives on a default-visible page on purpose. The previous group was only
      reachable behind the advanced flag and was then deleted outright in the app-shell-v2 rewrite
      (2026-08-12), so for two months the upload switch had no surface at all; the Storage category
      would have repeated that mistake, since it is `advanced` and refuses direct links.
    -->
    <SettingSentry />
  </SettingsPage>
</template>
