<script setup lang="ts">
import DemoStage from '~/components/docs/DemoStage.vue'
</script>

<template>
  <DemoStage
    default-backdrop="sky"
    :min-height="280"
    padding="48px 24px 28px"
    class="glass-surface-basic-demo"
  >
    <template #art>
      <div class="glass-surface-basic-demo__copy">
        <span>Glass Journal</span>
        <strong>Layered clarity with visible depth</strong>
        <p>Background waves and typography make blur, refraction, and specular edges immediately legible.</p>
      </div>
    </template>

    <TxGlassSurface :width="360" :height="160" :border-radius="20" :background-opacity="0.08">
      <div class="glass-surface-basic-demo__panel">
        GlassSurface
      </div>
    </TxGlassSurface>
  </DemoStage>
</template>

<style scoped>
.glass-surface-basic-demo__copy {
  position: absolute;
  top: 28px;
  left: 28px;
  display: grid;
  max-width: 360px;
  gap: 8px;
  color: var(--demo-stage-ink);
  text-shadow: var(--demo-stage-text-shadow);
}

.glass-surface-basic-demo__copy span {
  width: fit-content;
  padding: 5px 12px;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.62);
  color: rgb(15 23 42 / 0.82);
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  text-shadow: none;
}

.glass-surface-basic-demo__copy strong {
  font-size: 22px;
  line-height: 1.2;
}

.glass-surface-basic-demo__copy p {
  margin: 0;
  font-size: 13px;
  line-height: 1.55;
  color: var(--demo-stage-ink-muted);
}

.glass-surface-basic-demo__panel {
  display: grid;
  width: 100%;
  height: 100%;
  place-items: center;
  padding: 16px;
  color: var(--demo-stage-ink);
  font-weight: 700;
}

@media (max-width: 640px) {
  .glass-surface-basic-demo__copy {
    top: 22px;
    right: 22px;
    left: 22px;
  }

  .glass-surface-basic-demo__copy strong {
    font-size: 18px;
  }
}
</style>
