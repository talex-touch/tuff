<script setup lang="ts" name="StorePluginMetaHeader">
import type { StorePluginListItem } from '~/composables/store/useStoreData'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import StoreIcon from '~/components/store/StoreIcon.vue'

const props = defineProps<{
  plugin: StorePluginListItem
}>()

const { t } = useI18n()

const isOfficial = computed(
  () => props.plugin.official === true || props.plugin.providerTrustLevel === 'official'
)
</script>

<template>
  <div class="StorePluginMetaHeader">
    <StoreIcon class="StorePluginMetaHeader-Icon" :item="plugin" :box-size="50" :size="28" />
    <div class="StorePluginMetaHeader-Content">
      <div class="StorePluginMetaHeader-TitleRow">
        <h2 class="StorePluginMetaHeader-Title" :title="plugin.name">
          {{ plugin.name }}
        </h2>
        <TxStatusBadge
          v-if="isOfficial"
          :text="t('store.officialBadge')"
          status="success"
          icon="i-ri-verified-badge-fill"
          size="sm"
        />
      </div>
      <p
        v-if="plugin.author || plugin.providerName"
        class="StorePluginMetaHeader-Author"
        :title="plugin.author || plugin.providerName"
      >
        {{ plugin.author || plugin.providerName }}
      </p>
      <p
        v-if="plugin.description"
        class="StorePluginMetaHeader-Description"
        :title="plugin.description"
      >
        {{ plugin.description }}
      </p>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.StorePluginMetaHeader {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}

.StorePluginMetaHeader-Icon {
  flex-shrink: 0;
}

.StorePluginMetaHeader-Content {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.StorePluginMetaHeader-TitleRow {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.StorePluginMetaHeader-Title {
  margin: 0;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 18px;
  font-weight: 700;
  letter-spacing: -0.015em;
  line-height: 1.2;
  color: var(--tx-text-color-primary);
}

.StorePluginMetaHeader-Author {
  margin: 0;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.3;
  color: var(--tx-text-color-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.StorePluginMetaHeader-Description {
  margin: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 1.35;
  color: var(--tx-text-color-regular);
}
</style>
