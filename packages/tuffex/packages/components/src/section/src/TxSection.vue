<script setup lang="ts">
import type { SectionProps, SectionSurface } from './types'
import { computed, useId, useSlots } from 'vue'
import { TxSurfaceLayer, useTxSurface } from '../../../../utils/surface-provider'
import { TX_SECTION_DEFAULTS, TX_SECTION_VARIANTS } from './types'

defineOptions({
  name: 'TxSection',
})

const props = withDefaults(defineProps<SectionProps>(), {
  title: '',
  description: '',
  padded: true,
  surface: undefined,
  spacing: TX_SECTION_DEFAULTS.spacing,
  headingLevel: 2,
  divided: false,
})

const slots = useSlots()
const uid = useId()

const headingId = computed(() => (props.title ? `tx-section-title-${uid}` : undefined))
const headingTag = computed(() => `h${props.headingLevel}` as 'h2' | 'h3' | 'h4')

const sectionSurface = useTxSurface(() => props.surface, {
  componentName: 'TxSection',
  fallbackMode: 'solid',
})

const resolvedSurface = computed<SectionSurface>(() => {
  const effective = sectionSurface.mode.value
  if (effective in TX_SECTION_VARIANTS.surface)
    return effective as SectionSurface
  return 'solid'
})

const hasHeader = computed(() => Boolean(props.title || props.description || slots.actions))

const rootClasses = computed(() => [
  'tx-section',
  TX_SECTION_VARIANTS.surface[resolvedSurface.value].classes,
  TX_SECTION_VARIANTS.spacing[props.spacing]?.classes ?? TX_SECTION_VARIANTS.spacing.base.classes,
  {
    'tx-section--padded': props.padded,
    'tx-section--unpadded': !props.padded,
    'tx-section--divided': props.divided,
  },
])
</script>

<template>
  <section
    :class="rootClasses"
    :aria-labelledby="headingId"
    :data-surface="resolvedSurface"
    :data-surface-requested="sectionSurface.requestedMode.value"
    :data-surface-degraded="sectionSurface.degraded.value ? 'true' : undefined"
    :data-padded="padded ? 'true' : 'false'"
  >
    <TxSurfaceLayer
      v-if="sectionSurface.rendererComponent.value"
      class="tx-section__surface"
      component-name="TxSection"
      preset="section"
      :mode="props.surface"
      aria-hidden="true"
    />
    <header v-if="hasHeader" class="tx-section__header">
      <div class="tx-section__heading">
        <component :is="headingTag" v-if="title" :id="headingId" class="tx-section__title">
          {{ title }}
        </component>
        <p v-if="description" class="tx-section__description">
          {{ description }}
        </p>
      </div>
      <div v-if="$slots.actions" class="tx-section__actions">
        <slot name="actions" />
      </div>
    </header>

    <div class="tx-section__body">
      <slot />
    </div>

    <footer v-if="$slots.footer" class="tx-section__footer">
      <slot name="footer" />
    </footer>
  </section>
</template>

<style scoped lang="scss">
.tx-section {
  --tx-section-pad-x: 20px;
  --tx-section-pad-y: 16px;
  --tx-section-gap: 14px;
  --tx-section-radius: 12px;

  box-sizing: border-box;
  position: relative;
  z-index: 0;
  width: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--tx-section-gap);
  border-radius: var(--tx-section-radius);
  color: var(--tx-text-color-primary, #303133);
  container-type: inline-size;
}

.tx-section--spacing-compact {
  --tx-section-pad-x: 16px;
  --tx-section-pad-y: 12px;
  --tx-section-gap: 10px;
}

.tx-section--spacing-base {
  --tx-section-pad-x: 20px;
  --tx-section-pad-y: 16px;
  --tx-section-gap: 14px;
}

.tx-section--spacing-relaxed {
  --tx-section-pad-x: 24px;
  --tx-section-pad-y: 20px;
  --tx-section-gap: 18px;
}

.tx-section--padded {
  padding: var(--tx-section-pad-y) var(--tx-section-pad-x);
}

.tx-section--unpadded {
  padding: 0;
}

.tx-section__surface {
  position: absolute;
  inset: 0;
  z-index: -1;
  border-radius: inherit;
  pointer-events: none;
}

.tx-section--surface-refraction {
  background-color: transparent;
  box-shadow: inset 0 0 0 1px var(--tx-border-color-light, #e4e7ed);
}

.tx-section--surface-solid {
  background-color: var(--tx-bg-color, #ffffff);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-light, #e4e7ed);
}

.tx-section--surface-elevated {
  background-color: var(--tx-bg-color-overlay, #ffffff);
  box-shadow:
    inset 0 0 0 1px var(--tx-border-color-light, #e4e7ed),
    var(--tx-elevation-1, 1px 2px 4px rgba(0, 0, 0, 0.04));
}

.tx-section--surface-recessed {
  background-color: var(--tx-fill-color-lighter, #fafafa);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #ebeef5);
}

.tx-section--surface-plain {
  background-color: transparent;
  box-shadow: none;
  border-radius: 0;
}

.tx-section__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  min-width: 0;
}

.tx-section--divided .tx-section__header {
  padding-bottom: 12px;
  border-bottom: 1px solid var(--tx-border-color-lighter, #ebeef5);
}

.tx-section__heading {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.tx-section__title {
  margin: 0;
  font-size: 14px;
  line-height: 1.4;
  font-weight: var(--tx-font-weight-semibold, 600);
  color: var(--tx-text-color-primary, #303133);
  text-wrap: balance;
}

.tx-section__description {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--tx-text-color-secondary, #909399);
  text-wrap: pretty;
}

.tx-section__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.tx-section__body {
  min-width: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--tx-text-color-regular, #606266);
}

.tx-section__footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  padding-top: 12px;
  border-top: 1px solid var(--tx-border-color-lighter, #ebeef5);
  font-size: 13px;
  color: var(--tx-text-color-regular, #606266);
}

@media (forced-colors: active) {
  .tx-section--surface-refraction,
  .tx-section--surface-solid,
  .tx-section--surface-elevated,
  .tx-section--surface-recessed {
    outline: 1px solid ButtonBorder;
    outline-offset: -1px;
  }
}

@container (max-width: 520px) {
  .tx-section__header {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
