<script setup lang="ts">
import type { BorderBeamColorVariant, BorderBeamLook, BorderBeamMood } from '@talex-touch/tuffex-fx/border-beam'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const { locale } = useI18n()
const colorMode = useColorMode()

const look = ref<BorderBeamLook>('dither')
const mood = ref<Exclude<BorderBeamMood, null | object>>('calm')
const colorVariant = ref<BorderBeamColorVariant>('colorful')
const done = ref(false)

const beamTheme = computed(() => (colorMode.value === 'dark' ? 'dark' : 'light'))

const copy = computed(() => (locale.value === 'zh'
  ? {
      promptTitle: '提示词',
      promptBody: '生成一段 1980 年保时捷赛车的胶片镜头',
      generate: '生成中…',
      finished: '已完成',
      lookLabel: '风格',
      moodLabel: '情绪自适应',
      colorLabel: '色板',
      doneLabel: '完成态',
      moods: { calm: '平静', confused: '困惑', frustrated: '烦躁' },
    }
  : {
      promptTitle: 'Prompt',
      promptBody: 'Generate a film reel of a 1980 Porsche racing through mist',
      generate: 'Generating…',
      finished: 'Completed',
      lookLabel: 'Look',
      moodLabel: 'Mood',
      colorLabel: 'Palette',
      doneLabel: 'Done',
      moods: { calm: 'Calm', confused: 'Confused', frustrated: 'Frustrated' },
    }))

const palettes: BorderBeamColorVariant[] = ['colorful', 'forest', 'candy', 'ice', 'gold']
</script>

<template>
  <div class="tx-demo-dither-beam not-prose">
    <div class="tx-demo-dither-beam__stage">
      <TxBorderBeam
        :look="look"
        :mood="mood"
        :color-variant="colorVariant"
        :done="done"
        :theme="beamTheme"
        :border-radius="16"
        size="md"
      >
        <div class="tx-demo-dither-beam__card">
          <div class="tx-demo-dither-beam__kicker">
            {{ copy.promptTitle }}
          </div>
          <div class="tx-demo-dither-beam__body">
            {{ copy.promptBody }}
          </div>
          <div class="tx-demo-dither-beam__foot">
            <span class="tx-demo-dither-beam__pill">{{ done ? copy.finished : copy.generate }}</span>
          </div>
        </div>
      </TxBorderBeam>
    </div>

    <div class="tx-demo-dither-beam__controls">
      <div class="tx-demo-dither-beam__row">
        <span class="tx-demo-dither-beam__label">{{ copy.lookLabel }}</span>
        <div class="tx-demo-dither-beam__group">
          <TxButton size="sm" :variant="look === 'dither' ? 'primary' : 'secondary'" @click="look = 'dither'">
            dither
          </TxButton>
          <TxButton size="sm" :variant="look === 'glow' ? 'primary' : 'secondary'" @click="look = 'glow'">
            glow
          </TxButton>
        </div>
      </div>

      <div class="tx-demo-dither-beam__row">
        <span class="tx-demo-dither-beam__label">{{ copy.moodLabel }}</span>
        <div class="tx-demo-dither-beam__group">
          <TxButton
            v-for="m in (['calm', 'confused', 'frustrated'] as const)"
            :key="m"
            size="sm"
            :variant="mood === m ? 'primary' : 'secondary'"
            @click="mood = m"
          >
            {{ copy.moods[m] }}
          </TxButton>
        </div>
      </div>

      <div class="tx-demo-dither-beam__row">
        <span class="tx-demo-dither-beam__label">{{ copy.colorLabel }}</span>
        <div class="tx-demo-dither-beam__group">
          <TxButton
            v-for="p in palettes"
            :key="p"
            size="sm"
            :variant="colorVariant === p ? 'primary' : 'secondary'"
            @click="colorVariant = p"
          >
            {{ p }}
          </TxButton>
        </div>
      </div>

      <div class="tx-demo-dither-beam__row">
        <span class="tx-demo-dither-beam__label">{{ copy.doneLabel }}</span>
        <TxSwitch v-model="done" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.tx-demo-dither-beam {
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
}

.tx-demo-dither-beam__stage {
  display: flex;
  justify-content: center;
  padding: 28px 16px;
  border-radius: 14px;
  background: var(--tx-fill-color-darker, rgba(0, 0, 0, 0.25));
}

.tx-demo-dither-beam__card {
  width: min(360px, 100%);
  padding: 16px 18px;
  border-radius: 16px;
  background: var(--tx-bg-color-overlay, #141416);
  box-shadow: inset 0 0 0 1px var(--tx-border-color, rgba(255, 255, 255, 0.1));
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.tx-demo-dither-beam__kicker {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.tx-demo-dither-beam__body {
  font-size: 13px;
  color: var(--tx-text-color-primary);
}

.tx-demo-dither-beam__foot {
  display: flex;
  justify-content: flex-end;
  margin-top: 4px;
}

.tx-demo-dither-beam__pill {
  font-size: 12px;
  padding: 4px 10px;
  border-radius: 999px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-regular);
}

.tx-demo-dither-beam__controls {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.tx-demo-dither-beam__row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.tx-demo-dither-beam__label {
  min-width: 72px;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.tx-demo-dither-beam__group {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
