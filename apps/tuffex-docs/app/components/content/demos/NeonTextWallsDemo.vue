<script setup lang="ts">
import { computed, ref } from 'vue'

const { locale } = useI18n()
const isZh = computed(() => locale.value === 'zh')

const glows = [0.2, 0.45, 0.8] as const
const glow = ref<number>(0.45)
const text = computed(() => (isZh.value ? '霓虹\n小馆' : 'Neon\nDiner'))
</script>

<template>
  <div class="neon-walls not-prose">
    <div class="neon-walls__row">
      <figure class="neon-walls__wall neon-walls__wall--light">
        <TxNeonText class="neon-walls__text" :text="text" :glow="glow" ignition="instant" theme="light" />
        <figcaption><code>theme="light"</code></figcaption>
      </figure>
      <figure class="neon-walls__wall neon-walls__wall--dark">
        <TxNeonText class="neon-walls__text" :text="text" :glow="glow" ignition="instant" theme="dark" />
        <figcaption><code>theme="dark"</code></figcaption>
      </figure>
    </div>

    <div class="neon-walls__controls" role="group" :aria-label="isZh ? '静止辉光强度' : 'Resting glow'">
      <span class="neon-walls__label">glow</span>
      <TxButton
        v-for="value in glows"
        :key="value"
        size="sm"
        :type="glow === value ? 'primary' : undefined"
        @click="glow = value"
      >
        {{ value }}
      </TxButton>
      <span class="neon-walls__hint">{{ isZh ? '把指针移到字上，附近灯管会更亮' : 'Move the pointer over the letters to brighten them' }}</span>
    </div>
  </div>
</template>

<style scoped>
.neon-walls {
  display: grid;
  gap: 12px;
}

.neon-walls__row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}

.neon-walls__wall {
  display: grid;
  justify-items: center;
  gap: 16px;
  margin: 0;
  padding: 32px 16px 14px;
  border-radius: 16px;
  font-size: 12px;
}

.neon-walls__wall--light {
  border: 1px solid var(--tx-border-color-lighter);
  background: #f6f5f1;
  color: #5c5f66;
}

.neon-walls__wall--dark {
  background: #0d0e14;
  color: rgba(255, 255, 255, 0.62);
}

.neon-walls__text {
  font-size: 44px;
  font-weight: 600;
  line-height: 1.15;
  text-align: center;
}

.neon-walls__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.neon-walls__label {
  font-family: var(--tx-font-family-mono, monospace);
  font-size: 12px;
}

.neon-walls__hint {
  margin-left: auto;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}
</style>
