<script setup lang="ts">
import type { PaperCrumpleReleaseMode, TxPaperCrumpleInstance } from '@talex-touch/tuffex-fx/paper-crumple'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const { locale } = useI18n()

const sheetRef = ref<TxPaperCrumpleInstance | null>(null)
const releaseMode = ref<PaperCrumpleReleaseMode>('creased')

const copy = computed(() => (locale.value === 'zh'
  ? {
      hint: '按住并拖拽纸张体验 3D 揉皱折痕，按 Esc 或点按钮展平',
      release: '松手行为',
      reset: '展平复原',
      modes: { restore: '自动展平', creased: '保留折痕', crumpled: '保持纸团' },
    }
  : {
      hint: 'Hold & drag the sheet to crumple in 3D · press Esc or Reset to flatten',
      release: 'On release',
      reset: 'Flatten',
      modes: { restore: 'Restore flat', creased: 'Keep creases', crumpled: 'Stay crumpled' },
    }))
</script>

<template>
  <div class="tx-demo-paper not-prose">
    <div class="tx-demo-paper__stage">
      <TxPaperCrumple
        ref="sheetRef"
        :release-mode="releaseMode"
        :width="280"
        :height="210"
        style="height: 300px"
      />
      <p class="tx-demo-paper__hint">
        {{ copy.hint }}
      </p>
    </div>

    <div class="tx-demo-paper__controls">
      <span class="tx-demo-paper__label">{{ copy.release }}</span>
      <div class="tx-demo-paper__group">
        <TxButton
          v-for="m in (['restore', 'creased', 'crumpled'] as const)"
          :key="m"
          size="sm"
          :variant="releaseMode === m ? 'primary' : 'secondary'"
          @click="releaseMode = m"
        >
          {{ copy.modes[m] }}
        </TxButton>
        <TxButton size="sm" variant="ghost" @click="sheetRef?.reset()">
          {{ copy.reset }}
        </TxButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tx-demo-paper {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.tx-demo-paper__stage {
  border-radius: 14px;
  padding: 12px;
  background: var(--tx-fill-color-darker, rgba(0, 0, 0, 0.2));
  display: flex;
  flex-direction: column;
  align-items: center;
}

.tx-demo-paper__hint {
  margin: 4px 0 6px;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.tx-demo-paper__controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.tx-demo-paper__label {
  min-width: 72px;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.tx-demo-paper__group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
