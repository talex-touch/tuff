<script setup lang="ts">
import type { TxRadioIndicatorVariant, TxRadioValue } from '@talex-touch/tuffex/radio'
import { computed, ref, useId, watch } from 'vue'

const { locale } = useI18n()

type GroupType = 'button' | 'standard' | 'card'

const DEFAULT_STIFFNESS = 110
const DEFAULT_DAMPING = 12
const LIQUID_STIFFNESS = 360
const LIQUID_DAMPING = 30

function isLiquidVariant(variant: TxRadioIndicatorVariant): boolean {
  return variant === 'blur' || variant === 'glass' || variant === 'refraction'
}

const type = ref<GroupType>('button')
const direction = ref<'row' | 'column'>('row')
const disabled = ref(false)
const indicatorVariant = ref<TxRadioIndicatorVariant>('solid')
const elastic = ref(true)
const stiffness = ref(DEFAULT_STIFFNESS)
const damping = ref(DEFAULT_DAMPING)
const blurAmount = ref(1)
const value = ref<TxRadioValue>('alpha')

const baseId = useId()
const typeSelectId = `${baseId}-type`
const typeLabelId = `${baseId}-type-label`
const directionSelectId = `${baseId}-direction`
const directionLabelId = `${baseId}-direction-label`
const indicatorSelectId = `${baseId}-indicator`
const indicatorLabelId = `${baseId}-indicator-label`

watch(type, (next) => {
  if (next === 'card')
    direction.value = 'column'
  else if (next === 'standard')
    direction.value = 'row'
})

watch(indicatorVariant, (next, prev) => {
  if (isLiquidVariant(next) && stiffness.value === DEFAULT_STIFFNESS && damping.value === DEFAULT_DAMPING) {
    stiffness.value = LIQUID_STIFFNESS
    damping.value = LIQUID_DAMPING
  }
  else if (isLiquidVariant(prev) && !isLiquidVariant(next) && stiffness.value === LIQUID_STIFFNESS && damping.value === LIQUID_DAMPING) {
    stiffness.value = DEFAULT_STIFFNESS
    damping.value = DEFAULT_DAMPING
  }
})

const labels = computed(() => {
  if (locale.value === 'zh') {
    return {
      type: '类型',
      direction: '方向',
      disabled: '整组禁用',
      elastic: '弹性',
      indicator: '指示器',
      stiffness: '刚度',
      damping: '阻尼',
      blurAmount: '模糊强度',
      selected: '当前选中',
      cardA: 'Alpha 路径',
      cardB: 'Beta 路径',
      cardC: 'Gamma 路径',
      descA: '适合默认流程和低风险配置。',
      descB: '适合需要更多人工确认的流程。',
      descC: '示例禁用项，会被键盘导航跳过。',
    }
  }

  return {
    type: 'Type',
    direction: 'Direction',
    disabled: 'Group disabled',
    elastic: 'Elastic',
    indicator: 'Indicator',
    stiffness: 'Stiffness',
    damping: 'Damping',
    blurAmount: 'Blur amount',
    selected: 'Selected',
    cardA: 'Alpha path',
    cardB: 'Beta path',
    cardC: 'Gamma path',
    descA: 'Good for default flows and low-risk settings.',
    descB: 'Good for flows that need extra manual review.',
    descC: 'Disabled sample; keyboard navigation skips it.',
  }
})

const typeOptions = [
  { value: 'button', label: 'button' },
  { value: 'standard', label: 'standard' },
  { value: 'card', label: 'card' },
] satisfies Array<{ value: GroupType, label: string }>

const directionOptions = [
  { value: 'row', label: 'row' },
  { value: 'column', label: 'column' },
] satisfies Array<{ value: 'row' | 'column', label: string }>

const indicatorOptions = [
  { value: 'solid', label: 'solid' },
  { value: 'outline', label: 'outline' },
  { value: 'blur', label: 'blur' },
  { value: 'glass', label: 'glass' },
  { value: 'refraction', label: 'refraction' },
] satisfies Array<{ value: TxRadioIndicatorVariant, label: string }>

const shouldShowDirection = computed(() => type.value !== 'button')
const shouldShowIndicatorProps = computed(() => type.value === 'button')
const resolvedBlur = computed(() => shouldShowIndicatorProps.value && indicatorVariant.value === 'blur')
</script>

<template>
  <div class="radio-playground not-prose">
    <div class="radio-playground__controls">
      <div class="radio-playground__grid">
        <div class="radio-playground__field">
          <label :id="typeLabelId" :for="typeSelectId" class="radio-playground__label">
            {{ labels.type }}
          </label>
          <TuffSelect
            :id="typeSelectId"
            v-model="type"
            class="radio-playground__select"
            :aria-labelledby="typeLabelId"
          >
            <TuffSelectItem
              v-for="option in typeOptions"
              :key="option.value"
              :value="option.value"
              :label="option.label"
            />
          </TuffSelect>
        </div>

        <div v-if="shouldShowIndicatorProps" class="radio-playground__field">
          <label :id="indicatorLabelId" :for="indicatorSelectId" class="radio-playground__label">
            {{ labels.indicator }}
          </label>
          <TuffSelect
            :id="indicatorSelectId"
            v-model="indicatorVariant"
            class="radio-playground__select"
            :aria-labelledby="indicatorLabelId"
          >
            <TuffSelectItem
              v-for="option in indicatorOptions"
              :key="option.value"
              :value="option.value"
              :label="option.label"
            />
          </TuffSelect>
        </div>

        <div v-else class="radio-playground__field">
          <label :id="directionLabelId" :for="directionSelectId" class="radio-playground__label">
            {{ labels.direction }}
          </label>
          <TuffSelect
            :id="directionSelectId"
            v-model="direction"
            class="radio-playground__select"
            :aria-labelledby="directionLabelId"
          >
            <TuffSelectItem
              v-for="option in directionOptions"
              :key="option.value"
              :value="option.value"
              :label="option.label"
            />
          </TuffSelect>
        </div>

        <label class="radio-playground__toggle">
          <span class="radio-playground__label">{{ labels.disabled }}</span>
          <TxSwitch v-model="disabled" />
        </label>

        <label
          class="radio-playground__toggle"
          :class="{ 'is-disabled': !shouldShowIndicatorProps }"
        >
          <span class="radio-playground__label">{{ labels.elastic }}</span>
          <TxSwitch v-model="elastic" :disabled="!shouldShowIndicatorProps" />
        </label>
      </div>

      <div v-if="shouldShowIndicatorProps" class="radio-playground__sliders">
        <div class="radio-playground__slider-field">
          <span class="radio-playground__label">{{ labels.stiffness }}</span>
          <TxSlider
            v-model="stiffness"
            :min="60"
            :max="500"
            :step="1"
            :aria-label="labels.stiffness"
            show-value
          />
        </div>

        <div class="radio-playground__slider-field">
          <span class="radio-playground__label">{{ labels.damping }}</span>
          <TxSlider
            v-model="damping"
            :min="8"
            :max="50"
            :step="1"
            :aria-label="labels.damping"
            show-value
          />
        </div>

        <div v-if="resolvedBlur" class="radio-playground__slider-field radio-playground__slider-field--full">
          <span class="radio-playground__label">{{ labels.blurAmount }}</span>
          <TxSlider
            v-model="blurAmount"
            :min="0"
            :max="24"
            :step="1"
            :aria-label="labels.blurAmount"
            show-value
          />
        </div>
      </div>
    </div>

    <div class="radio-playground__stage">
      <div class="radio-playground__preview">
        <TxRadioGroup
          v-model="value"
          :class="{ 'radio-playground__group--card': type === 'card' }"
          :type="type"
          :direction="shouldShowDirection ? direction : undefined"
          :disabled="disabled"
          :indicator-variant="shouldShowIndicatorProps ? indicatorVariant : undefined"
          :elastic="elastic"
          :stiffness="stiffness"
          :damping="damping"
          :blur-amount="blurAmount"
        >
          <TxRadio value="alpha">
            <template v-if="type === 'card'">
              <div class="radio-playground__card-title">
                {{ labels.cardA }}
              </div>
              <div class="radio-playground__card-desc">
                {{ labels.descA }}
              </div>
            </template>
            <template v-else>
              Alpha
            </template>
          </TxRadio>

          <TxRadio value="beta">
            <template v-if="type === 'card'">
              <div class="radio-playground__card-title">
                {{ labels.cardB }}
              </div>
              <div class="radio-playground__card-desc">
                {{ labels.descB }}
              </div>
            </template>
            <template v-else>
              Beta
            </template>
          </TxRadio>

          <TxRadio value="gamma" :disabled="type !== 'button'">
            <template v-if="type === 'card'">
              <div class="radio-playground__card-title">
                {{ labels.cardC }}
              </div>
              <div class="radio-playground__card-desc">
                {{ labels.descC }}
              </div>
            </template>
            <template v-else>
              Gamma
            </template>
          </TxRadio>
        </TxRadioGroup>
      </div>

      <div class="radio-playground__footer">
        <span class="radio-playground__meta-label">{{ labels.selected }}</span>
        <span class="radio-playground__meta-value">{{ value }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.radio-playground {
  display: flex;
  flex-direction: column;
  gap: 16px;
  width: 100%;
  font-size: 13px;
  color: var(--tx-text-color-primary, #303133);
}

.radio-playground__controls {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 16px 18px;
  border-radius: 14px;
  background: var(--tx-fill-color-lighter, #fafafa);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.radio-playground__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px 24px;
  align-items: center;
}

.radio-playground__field {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.radio-playground__select {
  flex: 1 1 auto;
  min-width: 0;
}

.radio-playground__toggle {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
  justify-self: start;
  cursor: pointer;
  user-select: none;
}

.radio-playground__toggle.is-disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.radio-playground__label {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  white-space: nowrap;
  color: var(--tx-text-color-secondary, #909399);
}

.radio-playground__sliders {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px 24px;
  padding-top: 14px;
  border-top: 1px solid var(--tx-border-color-lighter, #ebeef5);
}

.radio-playground__slider-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.radio-playground__slider-field--full {
  grid-column: 1 / -1;
}

.radio-playground__stage {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 20px 18px 16px;
  border-radius: 14px;
  background: var(--tx-bg-color, #ffffff);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
  overflow: visible;
}

.radio-playground__preview {
  display: flex;
  align-items: center;
  min-height: 40px;
  width: 100%;
  overflow: visible;
}

.radio-playground__group--card {
  width: 100%;
}

.radio-playground__card-title {
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  color: var(--tx-text-color-primary, #303133);
}

.radio-playground__card-desc {
  margin-top: 2px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--tx-text-color-secondary, #909399);
}

.radio-playground__footer {
  display: flex;
  align-items: center;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--tx-border-color-lighter, #ebeef5);
}

.radio-playground__meta-label {
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
  color: var(--tx-text-color-secondary, #909399);
}

.radio-playground__meta-value {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: 6px;
  background: var(--tx-fill-color-light, #f5f7fa);
  color: var(--tx-text-color-primary, #303133);
  font-family: var(--docs-mono-font, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
  font-weight: 500;
  line-height: 1.4;
}

@media (max-width: 640px) {
  .radio-playground__controls {
    padding: 14px;
    gap: 14px;
  }

  .radio-playground__grid,
  .radio-playground__sliders {
    grid-template-columns: 1fr;
    gap: 12px;
  }

  .radio-playground__stage {
    padding: 16px 14px 14px;
  }
}
</style>
