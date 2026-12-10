<script setup lang="ts">
import type { ImagePreviewLoadingPreset } from './types'
import { onErrorCaptured, shallowRef } from 'vue'
import { useTxFxComponent } from '../../../../utils/surface-provider'

// Internal: optional FX loading effect resolved via the FX component registry
// so Layer 1 image-preview has zero static/dynamic import into @talex-touch/tuffex-fx.
defineOptions({ name: 'TxImagePreviewEffect' })

defineProps<{
  preset: ImagePreviewLoadingPreset
  reduced: boolean
}>()

const failed = shallowRef(false)
const effectComponent = useTxFxComponent('image-generation')

onErrorCaptured(() => {
  failed.value = true
  return false
})
</script>

<template>
  <component
    :is="effectComponent"
    v-if="effectComponent && !failed"
    class="tx-image-preview__effect"
    :preset="preset"
    theme="dark"
    :paused="reduced"
  />
  <span v-else class="tx-image-preview__shimmer" />
</template>

<style lang="scss">
.tx-image-preview__placeholder > .tx-image-preview__effect,
.tx-image-preview__shimmer {
  position: absolute;
  inset: 0;
  border-radius: inherit;
}
</style>
