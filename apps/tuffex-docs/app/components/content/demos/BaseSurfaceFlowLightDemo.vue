<script setup lang="ts">
import DemoStage from '~/components/docs/DemoStage.vue'

const modes = ['pure', 'blur', 'refraction'] as const
</script>

<template>
  <DemoStage
    default-backdrop="sky"
    :min-height="156"
    padding="46px 20px 22px"
    align="stretch"
  >
    <div class="base-surface-flow-light-demo">
      <TxBaseSurface
        v-for="mode in modes"
        :key="mode"
        class="base-surface-flow-light-demo__surface"
        :mode="mode"
        flow-light="rim"
        :radius="14"
      >
        <span class="base-surface-flow-light-demo__label">{{ mode }}</span>
      </TxBaseSurface>
    </div>
  </DemoStage>
</template>

<style scoped>
.base-surface-flow-light-demo {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 16px;
}

.base-surface-flow-light-demo__surface {
  height: 96px;
}

.base-surface-flow-light-demo__label {
  display: block;
  padding: 12px 14px;
  color: var(--tx-text-color-primary, #303133);
  font: 12px ui-monospace, SFMono-Regular, Menlo, monospace;
}
</style>
