<script setup lang="ts">
import type { SwitchVariant } from '@talex-touch/tuffex/switch'
import { computed, ref } from 'vue'

const { locale } = useI18n()

const activeVariant = ref<SwitchVariant>('refraction')
const defaultOn = ref(true)
const blurOn = ref(true)
const glassOn = ref(true)
const refractionOn = ref(true)
const sizeSmall = ref(true)
const sizeDefault = ref(true)
const sizeLarge = ref(false)
const stateLoading = ref(true)
const stateDisabled = ref(true)

const copy = computed(() => (locale.value === 'zh'
  ? {
      hint: '按住滑块或左右拖拽，直观对比默认、模糊、玻璃与琉光折射四种材质及边界回弹。',
      compareTitle: '四档材质对比',
      defaultLabel: '默认',
      blurLabel: '模糊',
      glassLabel: '玻璃',
      refractionLabel: '琉光折射',
      previewMode: '预览材质',
      sizesTitle: '尺寸与状态',
      small: '小尺寸',
      medium: '默认尺寸',
      large: '大尺寸',
      loading: '加载中',
      disabled: '禁用',
      on: '开',
      off: '关',
    }
  : {
      hint: 'Press and hold or drag horizontally to compare Default, Blur, Crystal Glass, and Optical Refraction with edge rubberband.',
      compareTitle: '4-tier surface comparison',
      defaultLabel: 'Default',
      blurLabel: 'Blur',
      glassLabel: 'Glass',
      refractionLabel: 'Refraction',
      previewMode: 'Preview surface',
      sizesTitle: 'Sizes & states',
      small: 'Small',
      medium: 'Default',
      large: 'Large',
      loading: 'Loading',
      disabled: 'Disabled',
      on: 'On',
      off: 'Off',
    }))
</script>

<template>
  <div class="switch-glass-demo not-prose">
    <div class="switch-glass-demo__bar">
      <span class="switch-glass-demo__hint">{{ copy.hint }}</span>
      <TxRadioGroup v-model="activeVariant" type="button" indicator-variant="refraction" :aria-label="copy.previewMode">
        <TxRadio value="default">
          {{ copy.defaultLabel }}
        </TxRadio>
        <TxRadio value="blur">
          {{ copy.blurLabel }}
        </TxRadio>
        <TxRadio value="glass">
          {{ copy.glassLabel }}
        </TxRadio>
        <TxRadio value="refraction">
          {{ copy.refractionLabel }}
        </TxRadio>
      </TxRadioGroup>
    </div>

    <div class="switch-glass-demo__card">
      <div class="switch-glass-demo__heading">
        {{ copy.compareTitle }}
      </div>
      <div class="switch-glass-demo__strip">
        <div class="switch-glass-demo__cell">
          <TuffSwitch v-model="defaultOn" variant="default" :label="copy.defaultLabel" />
          <span class="switch-glass-demo__state">{{ defaultOn ? copy.on : copy.off }}</span>
        </div>
        <div class="switch-glass-demo__cell">
          <TuffSwitch v-model="blurOn" variant="blur" :label="copy.blurLabel" />
          <span class="switch-glass-demo__state">{{ blurOn ? copy.on : copy.off }}</span>
        </div>
        <div class="switch-glass-demo__cell">
          <TuffSwitch v-model="glassOn" variant="glass" :label="copy.glassLabel" />
          <span class="switch-glass-demo__state">{{ glassOn ? copy.on : copy.off }}</span>
        </div>
        <div class="switch-glass-demo__cell">
          <TuffSwitch v-model="refractionOn" variant="refraction" :label="copy.refractionLabel" />
          <span class="switch-glass-demo__state">{{ refractionOn ? copy.on : copy.off }}</span>
        </div>
      </div>
    </div>

    <div class="switch-glass-demo__card">
      <div class="switch-glass-demo__heading">
        {{ copy.sizesTitle }}
      </div>
      <div class="switch-glass-demo__matrix">
        <TuffSwitch v-model="sizeSmall" :variant="activeVariant" size="small" :label="copy.small" />
        <TuffSwitch v-model="sizeDefault" :variant="activeVariant" size="default" :label="copy.medium" />
        <TuffSwitch v-model="sizeLarge" :variant="activeVariant" size="large" :label="copy.large" />
        <TuffSwitch v-model="stateLoading" :variant="activeVariant" loading :label="copy.loading" />
        <TuffSwitch v-model="stateDisabled" :variant="activeVariant" disabled :label="copy.disabled" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.switch-glass-demo {
  display: flex;
  flex-direction: column;
  gap: 14px;
  width: 100%;
}

.switch-glass-demo__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 14px;
}

.switch-glass-demo__hint {
  font-size: 13px;
  color: var(--tx-text-color-regular, #606266);
}

.switch-glass-demo__card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border-radius: 14px;
  background: var(--tx-bg-color-overlay, #ffffff);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.switch-glass-demo__heading {
  font-size: 12px;
  font-weight: 500;
  color: var(--tx-text-color-secondary, #909399);
}

.switch-glass-demo__strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px 16px;
}

.switch-glass-demo__cell {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 10px;
  background: var(--tx-fill-color-lighter, #fafafa);
}

.switch-glass-demo__state {
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-secondary, #909399);
}

.switch-glass-demo__matrix {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 14px 18px;
}
</style>
