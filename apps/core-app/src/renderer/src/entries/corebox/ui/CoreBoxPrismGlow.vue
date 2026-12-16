<script setup lang="ts">
defineProps<{
  active?: boolean
  intensity?: number
  growTarget?: HTMLElement | null
}>()
</script>

<template>
  <div
    v-if="active"
    class="tx-prism-glow corebox-prism-glow"
    :style="{ opacity: intensity ?? 0.85 }"
    aria-hidden="true"
  />
</template>

<style scoped>
.corebox-prism-glow {
  position: absolute;
  inset-inline: 0;
  bottom: 0;
  height: 2px;
  pointer-events: none;
  background: linear-gradient(
    90deg,
    transparent 0%,
    var(--tx-color-primary, #409eff) 50%,
    transparent 100%
  );
  background-size: 200% 100%;
  animation: corebox-prism-sweep 1.2s ease-in-out infinite;
}

@keyframes corebox-prism-sweep {
  0% {
    background-position: 100% 0;
  }
  100% {
    background-position: -100% 0;
  }
}
</style>
