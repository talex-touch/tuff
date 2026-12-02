<script setup lang="ts">
import { computed, ref } from 'vue'
import DemoStage from '~/components/docs/DemoStage.vue'

const { locale } = useI18n()

const width = ref(360)
const height = ref(160)
const borderRadius = ref(20)
const borderWidth = ref(0.08)
const brightness = ref(85)
const opacity = ref(0.9)
const blur = ref(10)
const displace = ref(0.6)
const backgroundOpacity = ref(0.08)
const saturation = ref(1.2)
const distortionScale = ref(-180)
const redOffset = ref(0)
const greenOffset = ref(10)
const blueOffset = ref(20)
const xChannel = ref<'R' | 'G' | 'B'>('R')
const yChannel = ref<'R' | 'G' | 'B'>('G')

const channels = ['R', 'G', 'B'] as const
const blendModes = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'darken',
  'lighten',
  'color-dodge',
  'color-burn',
  'hard-light',
  'soft-light',
  'difference',
  'exclusion',
  'hue',
  'saturation',
  'color',
  'luminosity',
  'plus-darker',
  'plus-lighter',
] as const
const mixBlendMode = ref<(typeof blendModes)[number]>('difference')

const hint = computed(() => (locale.value.startsWith('zh')
  ? '上下滚动底层内容并调整光学参数，实时观察模糊与色散折射。'
  : 'Scroll the backdrop editorial layer and tune optical controls in real time.'))
</script>

<template>
  <div class="glass-surface-lab not-prose">
    <DemoStage
      default-backdrop="sky"
      :min-height="312"
      padding="48px 18px 18px"
      align="stretch"
      :hint="hint"
    >
      <div class="glass-surface-lab__viewport">
        <div class="glass-surface-lab__scroll">
          <div class="glass-surface-lab__meta">
            <span class="glass-surface-lab__pill">Glass Journal</span>
            <span class="glass-surface-lab__caption">scroll to preview depth</span>
          </div>
          <div class="glass-surface-lab__headline">
            Light, texture, and a quiet sense of depth
          </div>
          <p class="glass-surface-lab__body">
            A glass surface should feel breathable. Subtle blur, soft light dispersion, and layered
            waves turn a flat panel into something tactile you want to inspect closely.
          </p>
          <div class="glass-surface-lab__cards">
            <div class="glass-surface-lab__tile" />
            <div class="glass-surface-lab__tile glass-surface-lab__tile--cool" />
          </div>
          <div class="glass-surface-lab__specs">
            <div>blur: keep it airy</div>
            <div>light: soft highlight</div>
            <div>tint: warm + cool</div>
          </div>
          <div style="height: 96px;" />
        </div>

        <div class="glass-surface-lab__overlay">
          <TxGlassSurface
            :width="width"
            :height="height"
            :border-radius="borderRadius"
            :border-width="borderWidth"
            :brightness="brightness"
            :opacity="opacity"
            :blur="blur"
            :displace="displace"
            :background-opacity="backgroundOpacity"
            :saturation="saturation"
            :distortion-scale="distortionScale"
            :red-offset="redOffset"
            :green-offset="greenOffset"
            :blue-offset="blueOffset"
            :x-channel="xChannel"
            :y-channel="yChannel"
            :mix-blend-mode="mixBlendMode"
          >
            <div class="glass-surface-lab__lens-copy">
              <div class="glass-surface-lab__lens-title">
                GlassSurface
              </div>
              <div class="glass-surface-lab__lens-sub">
                Layered clarity with adjustable optics
              </div>
            </div>
          </TxGlassSurface>
        </div>
      </div>
    </DemoStage>

    <div class="glass-surface-lab__sliders">
      <div class="glass-surface-lab__field">
        <span>width (px)</span>
        <TxSlider v-model="width" :min="200" :max="560" :step="10" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>height (px)</span>
        <TxSlider v-model="height" :min="120" :max="320" :step="10" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>borderRadius</span>
        <TxSlider v-model="borderRadius" :min="0" :max="64" :step="1" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>borderWidth</span>
        <TxSlider v-model="borderWidth" :min="0" :max="0.3" :step="0.01" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>brightness</span>
        <TxSlider v-model="brightness" :min="0" :max="140" :step="1" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>opacity</span>
        <TxSlider v-model="opacity" :min="0" :max="1" :step="0.01" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>blur (px)</span>
        <TxSlider v-model="blur" :min="0" :max="24" :step="1" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>displace</span>
        <TxSlider v-model="displace" :min="0" :max="6" :step="0.1" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>backgroundOpacity</span>
        <TxSlider v-model="backgroundOpacity" :min="0" :max="0.5" :step="0.01" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>saturation</span>
        <TxSlider v-model="saturation" :min="0.5" :max="2.4" :step="0.05" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>distortionScale</span>
        <TxSlider v-model="distortionScale" :min="-600" :max="0" :step="10" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>redOffset</span>
        <TxSlider v-model="redOffset" :min="-80" :max="80" :step="1" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>greenOffset</span>
        <TxSlider v-model="greenOffset" :min="-80" :max="80" :step="1" show-value />
      </div>
      <div class="glass-surface-lab__field">
        <span>blueOffset</span>
        <TxSlider v-model="blueOffset" :min="-80" :max="80" :step="1" show-value />
      </div>
    </div>

    <div class="glass-surface-lab__selects">
      <label class="glass-surface-lab__select-field">
        <span>xChannel</span>
        <select v-model="xChannel">
          <option v-for="channelItem in channels" :key="channelItem" :value="channelItem">
            {{ channelItem }}
          </option>
        </select>
      </label>
      <label class="glass-surface-lab__select-field">
        <span>yChannel</span>
        <select v-model="yChannel">
          <option v-for="channelItem in channels" :key="channelItem" :value="channelItem">
            {{ channelItem }}
          </option>
        </select>
      </label>
      <label class="glass-surface-lab__select-field glass-surface-lab__select-field--wide">
        <span>mixBlendMode</span>
        <select v-model="mixBlendMode">
          <option v-for="modeItem in blendModes" :key="modeItem" :value="modeItem">
            {{ modeItem }}
          </option>
        </select>
      </label>
    </div>
  </div>
</template>

<style scoped>
.glass-surface-lab {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.glass-surface-lab__viewport {
  position: relative;
  height: 264px;
  border-radius: 14px;
  overflow: hidden;
  background: rgb(255 255 255 / 0.44);
  box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.36);
}

.glass-surface-lab__scroll {
  height: 100%;
  overflow-y: auto;
  padding: 20px 22px 30px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  color: rgb(15 23 42 / 0.78);
}

.glass-surface-lab__meta {
  display: flex;
  align-items: center;
  gap: 10px;
}

.glass-surface-lab__pill {
  padding: 4px 10px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  background: rgb(255 255 255 / 0.8);
}

.glass-surface-lab__caption {
  font-size: 12px;
  opacity: 0.65;
}

.glass-surface-lab__headline {
  font-size: 18px;
  font-weight: 600;
}

.glass-surface-lab__body {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  opacity: 0.82;
}

.glass-surface-lab__cards {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

.glass-surface-lab__tile {
  height: 108px;
  border-radius: 12px;
  background: rgb(255 255 255 / 0.56);
  box-shadow: inset 0 0 0 1px rgb(15 23 42 / 0.08);
}

.glass-surface-lab__tile--cool {
  background: rgb(219 234 254 / 0.62);
}

.glass-surface-lab__specs {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
}

.glass-surface-lab__specs > div {
  padding: 10px 12px;
  border-radius: 10px;
  background: rgb(255 255 255 / 0.78);
}

.glass-surface-lab__overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  pointer-events: none;
}

.glass-surface-lab__lens-copy {
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-weight: 600;
  color: rgb(15 23 42 / 0.78);
}

.glass-surface-lab__lens-title {
  font-size: 16px;
}

.glass-surface-lab__lens-sub {
  font-size: 12px;
  opacity: 0.72;
}

.glass-surface-lab__sliders {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px 16px;
}

.glass-surface-lab__field {
  display: grid;
  gap: 6px;
}

.glass-surface-lab__field > span {
  font-size: 12px;
  color: var(--tx-text-color-secondary, #909399);
}

.glass-surface-lab__selects {
  display: flex;
  flex-wrap: wrap;
  gap: 16px;
}

.glass-surface-lab__select-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--tx-text-color-secondary, #909399);
}

.glass-surface-lab__select-field--wide {
  min-width: 180px;
}

.glass-surface-lab__select-field select {
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--tx-border-color, #dcdfe6);
  background: var(--tx-bg-color-overlay, #ffffff);
  color: var(--tx-text-color-primary, #303133);
}
</style>
