<script setup lang="ts">
// The Automation template's centre column. Wide, a TxSplitter puts the run log
// under the canvas; narrower, the log moves to the rail and the canvas stands
// alone. The canvas is one subtree either way, so the template writes it once
// as slot `a` instead of once per breakpoint.
defineProps<{
  split: boolean
}>()

defineSlots<{
  a: () => unknown
  b: () => unknown
}>()

const ratio = defineModel<number>({ default: 0.72 })
</script>

<template>
  <TxSplitter
    v-if="split"
    v-model="ratio"
    class="h-full min-h-0 !border-0 !rounded-none !bg-transparent [&_.tx-splitter\_\_bar]:shadow-[inset_0_1px_0_var(--tx-border-color-lighter)] [&_.tx-splitter\_\_grip]:!h-1 [&_.tx-splitter\_\_grip]:!w-9 [&_.tx-splitter\_\_grip]:!border-0 [&_.tx-splitter\_\_grip]:!rounded-full [&_.tx-splitter\_\_grip]:!bg-[var(--tx-border-color)] [&_.tx-splitter\_\_grip]:!shadow-none [&_.tx-splitter\_\_grip]:![backdrop-filter:none]"
    direction="vertical"
    :min="0.5"
    :max="0.8"
  >
    <template #a>
      <slot name="a" />
    </template>
    <template #b>
      <slot name="b" />
    </template>
  </TxSplitter>
  <div v-else class="h-full min-h-0">
    <slot name="a" />
  </div>
</template>
