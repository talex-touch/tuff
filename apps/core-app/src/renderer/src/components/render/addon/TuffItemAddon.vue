<script lang="ts" name="TuffItemAddon" setup>
import type { TuffItem } from '@talex-touch/utils'
import { defineAsyncComponent } from 'vue'

const TuffItemPreviewer = defineAsyncComponent(() =>
  import('./TuffItemPreviewer.vue').then((m) => m.default)
)
const PluginDetailPane = defineAsyncComponent(() =>
  import('../PluginDetailPane.vue').then((m) => m.default)
)
const PluginEntityPanel = defineAsyncComponent(() =>
  import('./PluginEntityPanel.vue').then((m) => m.default)
)

withDefaults(
  defineProps<{
    /** `preview` for a file, `plugin` for an installed plugin's management pane, `detail` for declarative `TuffItemDetail`. */
    type?: 'preview' | 'plugin' | 'detail'
    item?: TuffItem
    searchQuery?: string
    /** Reserves the unified 44px CoreBox footer band beneath the side pane. */
    hasFooter?: boolean
  }>(),
  { hasFooter: false }
)

const emit = defineEmits<{
  (event: 'openItem'): void
  (event: 'openWith', applicationId: string): void
  (event: 'runFeature', item: TuffItem): void
}>()
</script>

<template>
  <div class="TuffItemAddon" :class="{ show: !!type, 'has-footer': hasFooter }">
    <template v-if="type === 'preview'">
      <TuffItemPreviewer
        :item="item!"
        :search-query="searchQuery"
        @open-item="emit('openItem')"
        @open-with="emit('openWith', $event)"
      />
    </template>
    <template v-else-if="type === 'plugin' && item">
      <PluginEntityPanel :item="item" @run-feature="emit('runFeature', $event)" />
    </template>
    <template v-else-if="type === 'detail' && item">
      <PluginDetailPane :item="item" />
    </template>
  </div>
</template>

<style lang="scss" scoped>
// The width switches in one layout pass and the pane slides in on the compositor. Transitioning
// the width re-laid out the results column and repainted the preview image on every frame, and
// the collapse stuttered for it.
//
// The slide is transform-only: the pane's content is ready when it opens, so it is never faded in
// from transparent. It plays when `.show` is added, i.e. when the pane opens, not when it switches
// to another file. Reduced motion drops it here; low battery drops it through the global
// `html[data-low-battery-motion]` rule.
.TuffItemAddon {
  z-index: 1;
  position: relative;

  top: 0;
  right: 0;

  width: 0;
  height: 100%;
  box-sizing: border-box;

  overflow: hidden;
  border-left: 1px solid var(--tx-border-color);

  &.show {
    width: 60%;
    animation: addon-slide-in 0.22s cubic-bezier(0.2, 0.8, 0.2, 1) both;
  }

  &.has-footer {
    // Matches `h-44px` in `CoreBoxFooter.vue` (`META_PANEL_FOOTER_HEIGHT`) so scrollable content
    // in the side pane clears the unified full-width footer.
    padding-bottom: 44px;
  }
}

@keyframes addon-slide-in {
  from {
    transform: translateX(16px);
  }

  to {
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .TuffItemAddon.show {
    animation: none;
  }
}
</style>
