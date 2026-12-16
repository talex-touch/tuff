<script setup lang="ts">
import type {
  TuffDeclarativeBarAction,
  TuffDeclarativeSplitItem,
  TuffDeclarativeTabOption,
  TuffItemDetail
} from '@talex-touch/utils/core-box'
import { computed, defineAsyncComponent } from 'vue'

defineOptions({ name: 'DeclarativeViewHost' })

const DeclarativeTabFilter = defineAsyncComponent(() =>
  import('./DeclarativeTabFilter.vue').then((m) => m.default)
)
const DeclarativeCodeBlock = defineAsyncComponent(() =>
  import('./DeclarativeCodeBlock.vue').then((m) => m.default)
)
const DeclarativeActionBar = defineAsyncComponent(() =>
  import('./DeclarativeActionBar.vue').then((m) => m.default)
)
const DeclarativeSplitDetail = defineAsyncComponent(() =>
  import('./DeclarativeSplitDetail.vue').then((m) => m.default)
)

const props = withDefaults(
  defineProps<{
    detail: TuffItemDetail
    copiedKey?: string | null
  }>(),
  {
    copiedKey: null
  }
)

const emit = defineEmits<{
  (event: 'copy', payload: { key: string; value: string }): void
  (event: 'action', action: TuffDeclarativeBarAction): void
  (event: 'tabSelect', payload: { tab: TuffDeclarativeTabOption; filterId: string }): void
  (event: 'splitSelect', item: TuffDeclarativeSplitItem): void
}>()

const hasExtended = computed(() =>
  Boolean(
    props.detail.tabFilter ||
    props.detail.codeBlock ||
    props.detail.splitDetail ||
    props.detail.actionBar
  )
)
</script>

<template>
  <div v-if="hasExtended" class="DeclarativeViewHost" data-testid="declarative-view-host">
    <DeclarativeTabFilter
      v-if="detail.tabFilter"
      :spec="detail.tabFilter"
      @select="emit('tabSelect', $event)"
    />

    <DeclarativeSplitDetail
      v-if="detail.splitDetail"
      :spec="detail.splitDetail"
      :copied-key="copiedKey"
      @select="emit('splitSelect', $event)"
      @tab-change="emit('tabSelect', $event)"
      @action="emit('action', $event)"
      @copy="emit('copy', $event)"
    />

    <DeclarativeCodeBlock
      v-if="detail.codeBlock"
      :spec="detail.codeBlock"
      :copied-key="copiedKey"
      @copy="emit('copy', $event)"
    />

    <DeclarativeActionBar
      v-if="detail.actionBar"
      :spec="detail.actionBar"
      :copied-key="copiedKey"
      @action="emit('action', $event)"
    />
  </div>
</template>

<style scoped lang="scss">
.DeclarativeViewHost {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
</style>
