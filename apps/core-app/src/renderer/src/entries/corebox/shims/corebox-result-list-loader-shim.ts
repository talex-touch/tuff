import { defineAsyncComponent } from 'vue'

export const CoreBoxResultList = defineAsyncComponent(() =>
  import('~/views/box/CoreBoxResultList.vue').then((m) => m.default)
)

export const TuffItemAddon = defineAsyncComponent(() =>
  import('~/components/render/addon/TuffItemAddon.vue').then((m) => m.default)
)
