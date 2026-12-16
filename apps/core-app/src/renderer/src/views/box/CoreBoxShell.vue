<script setup lang="ts" name="CoreBoxShell">
import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { computed, defineAsyncComponent, watchEffect } from 'vue'
import { useStartupInfo } from '~/modules/hooks/useStartupInfo'
// Side-effect import ensures themeStyle storage watches & applies `html.dark` / `html.contrast`.
import '~/modules/storage/theme-style'
import CoreBox from './CoreBox.vue'

// MetaOverlay WebContentsView fallback is only ever loaded if this document was
// explicitly opened in MetaOverlay mode (plugin UI mode ⌘K fallback).
const MetaOverlay = defineAsyncComponent(() => import('~/views/meta/MetaOverlay.vue'))

const { startupContext } = useStartupInfo()

const surfaceMode = computed<'CoreBox' | 'DivisionBox' | 'MetaOverlay'>(() => {
  const hash = hasWindow() ? window.location.hash : ''
  if (hash.startsWith('#/meta-overlay') || startupContext.value?.windowMode === 'MetaOverlay') {
    return 'MetaOverlay'
  }
  if (startupContext.value?.windowMode === 'DivisionBox') {
    return 'DivisionBox'
  }
  return 'CoreBox'
})

watchEffect(() => {
  if (!hasDocument() || !document.body) return
  const mode = surfaceMode.value
  document.body.classList.toggle('core-box', mode === 'CoreBox' || mode === 'DivisionBox')
  document.body.classList.toggle('division-box', mode === 'DivisionBox')
  document.body.classList.toggle('meta-overlay', mode === 'MetaOverlay')
})
</script>

<template>
  <div class="CoreBoxShell absolute inset-0">
    <MetaOverlay v-if="surfaceMode === 'MetaOverlay'" />
    <CoreBox v-else />
  </div>
</template>
