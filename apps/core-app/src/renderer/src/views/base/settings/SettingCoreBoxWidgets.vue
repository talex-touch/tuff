<!--
  SettingCoreBoxWidgets Component

  Beta-gated host settings wrapper for the CoreBox Launcher Widgets Gallery.
  Zero SDK calls and zero rendered markup when `betaFeatures.coreBoxWidgets` is off
  (unless explicitly reached via the `Manage Widgets` deep-link, which renders a 1-click opt-in card).
-->
<script setup lang="ts" name="SettingCoreBoxWidgets">
import type { LauncherWidgetsSdk } from '@talex-touch/utils/transport/sdk/domains/launcher-widgets'
import { TxButton } from '@talex-touch/tuffex/button'
import { appSettingOriginData } from '@talex-touch/utils/common/storage/entity/app-settings'
import { hasWindow } from '@talex-touch/utils/env'
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingChip from '~/components/settings/SettingChip.vue'
import SettingRow from '~/components/settings/SettingRow.vue'
import { appSetting } from '~/modules/storage/app-storage'
import { isCoreBoxWidgetsEnabled } from '../../../../../shared/beta-features'
import LauncherWidgetGallery from './LauncherWidgetGallery.vue'

const props = withDefaults(
  defineProps<{
    deepLinked?: boolean
    sdk?: LauncherWidgetsSdk
  }>(),
  {
    deepLinked: false,
    sdk: undefined
  }
)

const { t } = useI18n()
const headingId = useId()
const sectionEl = ref<HTMLElement | null>(null)

const coreBoxWidgetsEnabled = computed(() => isCoreBoxWidgetsEnabled(appSetting))

function enableCoreBoxWidgets(): void {
  appSetting.betaFeatures ??= { ...appSettingOriginData.betaFeatures }
  appSetting.betaFeatures.coreBoxWidgets = true
}

function scrollIntoView(): void {
  const prefersReduced =
    hasWindow() && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false
  sectionEl.value?.scrollIntoView({
    behavior: prefersReduced ? 'auto' : 'smooth',
    block: 'start'
  })
}

defineExpose({
  scrollIntoView
})
</script>

<template>
  <section
    v-if="coreBoxWidgetsEnabled || props.deepLinked"
    id="corebox-widgets"
    ref="sectionEl"
    class="SettingCoreBoxWidgets"
    :aria-labelledby="headingId"
    data-testid="corebox-widgets-section"
  >
    <header class="SettingCoreBoxWidgets-Head">
      <div class="SettingCoreBoxWidgets-Title">
        <h2 :id="headingId">{{ t('corebox.widgets.gallery.title') }}</h2>
        <SettingChip tone="info">{{ t('settings.platformTags.beta') }}</SettingChip>
      </div>
      <p>{{ t('corebox.widgets.gallery.desc') }}</p>
    </header>

    <div
      v-if="!coreBoxWidgetsEnabled"
      class="SettingCoreBoxWidgets-OptInCard"
      data-testid="corebox-widgets-opt-in"
    >
      <SettingRow
        :title="t('corebox.widgets.gallery.optInTitle')"
        :description="t('corebox.widgets.gallery.optInDesc')"
      >
        <template #trailing>
          <TxButton
            size="sm"
            variant="primary"
            data-testid="corebox-widgets-enable-btn"
            @click="enableCoreBoxWidgets"
          >
            {{ t('corebox.widgets.gallery.enableAction') }}
          </TxButton>
        </template>
      </SettingRow>
    </div>

    <LauncherWidgetGallery v-else :sdk="props.sdk" />
  </section>
</template>

<style lang="scss" scoped>
.SettingCoreBoxWidgets {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: var(--shell-space-3, 12px);
  margin-top: var(--shell-space-4, 16px);
}

.SettingCoreBoxWidgets-Head {
  display: flex;
  flex-direction: column;
  gap: var(--shell-space-1, 4px);

  p {
    margin: 0;
    color: var(--tx-text-color-secondary, var(--shell-text-secondary));
    font-size: var(--shell-fs-sm, 12px);
    line-height: 1.5;
    text-wrap: pretty;
  }
}

.SettingCoreBoxWidgets-Title {
  display: flex;
  align-items: center;
  gap: var(--shell-space-2, 8px);

  h2 {
    margin: 0;
    color: var(--tx-text-color-primary, var(--shell-text-primary));
    font-size: var(--shell-fs-lg, 17px);
    font-weight: 600;
  }
}

.SettingCoreBoxWidgets-OptInCard {
  overflow: hidden;
  border-radius: var(--shell-radius-lg, 14px);
  background: var(--tx-bg-color-overlay, var(--shell-bg));
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, var(--shell-border));
}
</style>
