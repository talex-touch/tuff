<script setup lang="ts">
import type { CrystalizedBallMotion, CrystalizedBallPreset } from '@talex-touch/tuffex-fx/crystalized-ball'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const { locale } = useI18n()

const preset = ref<CrystalizedBallPreset>('plasma')
const motion = ref<CrystalizedBallMotion>('rise')

const copy = computed(() => (locale.value === 'zh'
  ? {
      preset: '预设',
      motion: '粒子运动',
    }
  : {
      preset: 'Preset',
      motion: 'Motion',
    }))

const presets: CrystalizedBallPreset[] = ['plasma', 'aurora', 'nebula', 'ember', 'frost', 'solar']
const motions: CrystalizedBallMotion[] = ['rise', 'fall', 'drift', 'orbit']
</script>

<template>
  <div class="tx-demo-ball not-prose">
    <div class="tx-demo-ball__stage">
      <TxCrystalizedBall
        :preset="preset"
        :motion="motion"
        style="height: 300px"
      />
    </div>

    <div class="tx-demo-ball__controls">
      <div class="tx-demo-ball__row">
        <span class="tx-demo-ball__label">{{ copy.preset }}</span>
        <div class="tx-demo-ball__group">
          <TxButton
            v-for="p in presets"
            :key="p"
            size="sm"
            :variant="preset === p ? 'primary' : 'secondary'"
            @click="preset = p"
          >
            {{ p }}
          </TxButton>
        </div>
      </div>

      <div class="tx-demo-ball__row">
        <span class="tx-demo-ball__label">{{ copy.motion }}</span>
        <div class="tx-demo-ball__group">
          <TxButton
            v-for="m in motions"
            :key="m"
            size="sm"
            :variant="motion === m ? 'primary' : 'secondary'"
            @click="motion = m"
          >
            {{ m }}
          </TxButton>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tx-demo-ball {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.tx-demo-ball__stage {
  border-radius: 14px;
  overflow: hidden;
  background: #09090d;
}

.tx-demo-ball__controls {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tx-demo-ball__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.tx-demo-ball__label {
  min-width: 68px;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.tx-demo-ball__group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
