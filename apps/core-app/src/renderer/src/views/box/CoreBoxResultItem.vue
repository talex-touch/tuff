<script setup lang="ts" name="CoreBoxResultItem">
import type { TuffItem } from '@talex-touch/utils'
import CoreBoxRender from '~/components/render/CoreBoxRender.vue'

defineProps<{
  item: TuffItem
  index: number
  active: boolean
  compact?: boolean
  hideSourceBadge?: boolean
  isNew?: boolean
  staggerDelaySec?: number
}>()

const emit = defineEmits<{
  (e: 'trigger', index: number, item: TuffItem): void
}>()
</script>

<template>
  <CoreBoxRender
    :data-flip-key="item.id"
    data-flip="move"
    :active="active"
    :item="item"
    :index="index"
    :compact="compact"
    :hide-source-badge="hideSourceBadge"
    :class="{ 'is-new-item': isNew }"
    :style="
      staggerDelaySec !== undefined ? { '--stagger-delay': `${staggerDelaySec}s` } : undefined
    "
    @trigger="emit('trigger', index, item)"
  />
</template>
