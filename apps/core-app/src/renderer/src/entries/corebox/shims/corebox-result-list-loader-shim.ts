import { defineAsyncComponent } from 'vue'
import CoreBoxResultList from '~/views/box/CoreBoxResultList.vue'

export { CoreBoxResultList }

export const TuffItemAddon = defineAsyncComponent(() =>
  import('~/components/render/addon/TuffItemAddon.vue').then((m) => m.default)
)
