<script setup lang="ts">
import DemoStage from '~/components/docs/DemoStage.vue'

defineProps<{ hint?: string }>()
</script>

<template>
  <DemoStage
    default-backdrop="sonoma"
    :min-height="300"
    padding="0"
    :hint="hint"
    class="glass-lens-stage"
  >
    <template #art>
      <span class="glass-lens-stage__word">Liquid<br>Glass</span>
      <span class="glass-lens-stage__bars" />
    </template>

    <div class="glass-lens-stage__body">
      <slot />
    </div>
  </DemoStage>
</template>

<style scoped>
.glass-lens-stage__body {
  display: grid;
  width: 100%;
  height: 300px;
  place-items: center;
}

.glass-lens-stage__word {
  position: absolute;
  inset: 0 0 24% 0;
  display: grid;
  place-content: center;
  color: var(--demo-stage-ink);
  opacity: 0.92;
  font: 800 clamp(40px, 8vw, 72px) / 0.95 'Helvetica Neue', Arial, sans-serif;
  letter-spacing: -0.03em;
  text-align: center;
  text-shadow: 0 4px 24px rgb(0 0 0 / 0.16);
}

.glass-lens-stage__bars {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  height: 22%;
  background: repeating-linear-gradient(90deg, rgb(255 255 255 / 0.72) 0 6px, transparent 6px 18px);
}
</style>
