<script setup lang="ts">
import type { PageHeaderProps } from './types'
import { computed } from 'vue'
import { TX_PAGE_HEADER_DEFAULTS, TX_PAGE_HEADER_VARIANTS } from './types'

defineOptions({
  name: 'TxPageHeader',
})

const props = withDefaults(defineProps<PageHeaderProps>(), {
  title: '',
  description: '',
  spacing: TX_PAGE_HEADER_DEFAULTS.spacing,
  headingLevel: 1,
  bordered: false,
  breadcrumbsLabel: 'Breadcrumb',
})

const headingTag = computed(() => `h${props.headingLevel}` as 'h1' | 'h2' | 'h3' | 'h4')

const rootClasses = computed(() => [
  'tx-page-header',
  TX_PAGE_HEADER_VARIANTS.spacing[props.spacing]?.classes ?? TX_PAGE_HEADER_VARIANTS.spacing.base.classes,
  {
    'tx-page-header--bordered': props.bordered,
  },
])
</script>

<template>
  <header :class="rootClasses" :data-spacing="spacing">
    <nav v-if="$slots.breadcrumbs" class="tx-page-header__breadcrumbs" :aria-label="breadcrumbsLabel">
      <slot name="breadcrumbs" />
    </nav>

    <div class="tx-page-header__row">
      <div class="tx-page-header__heading">
        <component :is="headingTag" v-if="title" class="tx-page-header__title">
          {{ title }}
        </component>
        <p v-if="description" class="tx-page-header__description">
          {{ description }}
        </p>
        <div v-if="$slots.default" class="tx-page-header__meta">
          <slot />
        </div>
      </div>

      <div v-if="$slots.actions" class="tx-page-header__actions">
        <slot name="actions" />
      </div>
    </div>

    <div v-if="$slots.tabs" class="tx-page-header__tabs">
      <slot name="tabs" />
    </div>
  </header>
</template>

<style scoped lang="scss">
.tx-page-header {
  --tx-page-header-gap: 12px;
  --tx-page-header-pad-y: 8px;
  --tx-page-header-title-size: 20px;

  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--tx-page-header-gap);
  padding-block: var(--tx-page-header-pad-y);
  container-type: inline-size;
}

.tx-page-header--spacing-compact {
  --tx-page-header-gap: 8px;
  --tx-page-header-pad-y: 4px;
  --tx-page-header-title-size: 18px;
}

.tx-page-header--spacing-base {
  --tx-page-header-gap: 12px;
  --tx-page-header-pad-y: 8px;
  --tx-page-header-title-size: 20px;
}

.tx-page-header--spacing-relaxed {
  --tx-page-header-gap: 16px;
  --tx-page-header-pad-y: 16px;
  --tx-page-header-title-size: 22px;
}

.tx-page-header--bordered {
  padding-bottom: 16px;
  border-bottom: 1px solid var(--tx-border-color-lighter, #ebeef5);
}

.tx-page-header__breadcrumbs {
  min-width: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--tx-text-color-secondary, #909399);
}

.tx-page-header__row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
}

.tx-page-header__heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 auto;
}

.tx-page-header__title {
  margin: 0;
  font-size: var(--tx-page-header-title-size);
  line-height: 1.3;
  letter-spacing: -0.01em;
  font-weight: var(--tx-font-weight-semibold, 600);
  color: var(--tx-text-color-primary, #303133);
  text-wrap: balance;
}

.tx-page-header--spacing-compact .tx-page-header__title {
  letter-spacing: normal;
}

.tx-page-header__description {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--tx-text-color-regular, #606266);
  text-wrap: pretty;
}

.tx-page-header__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
  min-width: 0;
  font-size: 13px;
  color: var(--tx-text-color-regular, #606266);
}

.tx-page-header__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.tx-page-header__tabs {
  min-width: 0;
}

@container (max-width: 600px) {
  .tx-page-header__row {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
