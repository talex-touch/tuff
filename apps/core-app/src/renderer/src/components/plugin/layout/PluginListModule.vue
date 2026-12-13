<script lang="ts" name="PluginListModule" setup>
import type { ITouchPlugin } from '@talex-touch/utils'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import PluginItem from './PluginItem.vue'

const props = defineProps<{
  modelValue: ITouchPlugin | null
  plugins: ITouchPlugin[]
  shrink?: boolean
  hideHeader?: boolean
}>()

defineEmits<{
  (e: 'update:modelValue', value: ITouchPlugin): void
}>()

const { t } = useI18n()
const value = computed(() => props.modelValue)
</script>

<template>
  <section class="PluginListModule">
    <header v-if="!hideHeader" class="PluginListModule-Header">
      <span class="PluginListModule-Title">
        <span
          class="PluginListModule-Dot"
          :class="shrink ? 'is-running' : 'is-stopped'"
          aria-hidden="true"
        />
        <slot name="name" />
      </span>
      <span class="PluginListModule-Count">
        {{ plugins.length }}
      </span>
    </header>

    <p v-if="plugins.length === 0" class="PluginListModule-Empty">
      {{ t('plugin.emptyState.listEmpty') }}
    </p>

    <div v-else class="PluginListModule-List">
      <PluginItem
        v-for="plugin in plugins"
        :key="plugin.name"
        :plugin="plugin"
        :shrink="shrink"
        :is-target="value?.name === plugin.name"
        @click="$emit('update:modelValue', plugin)"
      />
    </div>
  </section>
</template>

<style lang="scss" scoped>
.PluginListModule {
  display: flex;
  flex-direction: column;
  gap: 4px;

  & + & {
    margin-top: 14px;
  }
}

.PluginListModule-Header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 6px 4px;
  font-size: 11.5px;
  font-weight: 500;
  color: var(--tx-text-color-secondary);
}

.PluginListModule-Title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.PluginListModule-Dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  flex-shrink: 0;

  &.is-running {
    background: var(--tx-color-success);
  }

  &.is-stopped {
    background: var(--tx-text-color-placeholder);
  }
}

.PluginListModule-Count {
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-placeholder);
}

.PluginListModule-List {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.PluginListModule-Empty {
  margin: 0;
  padding: 12px 6px;
  text-align: center;
  font-size: 12px;
  color: var(--tx-text-color-placeholder);
}
</style>
