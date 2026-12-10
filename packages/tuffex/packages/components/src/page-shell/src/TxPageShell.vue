<script setup lang="ts">
import type { PageShellMaxWidth, PageShellProps } from './types'
import { computed, useSlots } from 'vue'
import { TX_PAGE_SHELL_DEFAULTS, TX_PAGE_SHELL_VARIANTS } from './types'

defineOptions({
  name: 'TxPageShell',
})

const props = withDefaults(defineProps<PageShellProps>(), {
  title: '',
  description: '',
  maxWidth: TX_PAGE_SHELL_DEFAULTS.maxWidth,
  padding: TX_PAGE_SHELL_DEFAULTS.padding,
  padded: true,
  navLabel: 'Page navigation',
  asideLabel: 'Complementary information',
})

const slots = useSlots()

const MAX_WIDTH_TOKENS: Readonly<Record<PageShellMaxWidth, string>> = {
  'sm': '768px',
  'md': '1024px',
  'lg': '1200px',
  'xl': '1360px',
  '2xl': '1536px',
  'full': '100%',
}

const presetMaxWidth = computed<PageShellMaxWidth | null>(() => {
  if (typeof props.maxWidth === 'string' && props.maxWidth in TX_PAGE_SHELL_VARIANTS.maxWidth)
    return props.maxWidth as PageShellMaxWidth
  return null
})

const effectivePadding = computed(() => (props.padded ? props.padding : 'none'))

const hasBuiltInHeader = computed(() =>
  !slots.header && Boolean(props.title || props.description || slots.actions),
)

const hasHeader = computed(() => Boolean(slots.header) || hasBuiltInHeader.value)

const rootClasses = computed(() => [
  'tx-page-shell',
  presetMaxWidth.value ? TX_PAGE_SHELL_VARIANTS.maxWidth[presetMaxWidth.value].classes : null,
  TX_PAGE_SHELL_VARIANTS.padding[effectivePadding.value]?.classes ?? TX_PAGE_SHELL_VARIANTS.padding.md.classes,
  {
    'tx-page-shell--has-nav': Boolean(slots.nav),
    'tx-page-shell--has-aside': Boolean(slots.aside),
  },
])

const rootStyle = computed<Record<string, string>>(() => {
  const maxWidth = presetMaxWidth.value
    ? MAX_WIDTH_TOKENS[presetMaxWidth.value]
    : typeof props.maxWidth === 'number'
      ? `${props.maxWidth}px`
      : props.maxWidth || MAX_WIDTH_TOKENS.xl

  return {
    '--tx-page-shell-max-width': maxWidth,
  }
})
</script>

<template>
  <div :class="rootClasses" :style="rootStyle" :data-padding="effectivePadding">
    <div class="tx-page-shell__container">
      <header v-if="hasHeader" class="tx-page-shell__header">
        <slot v-if="$slots.header" name="header" />
        <div v-else class="tx-page-shell__header-row">
          <div class="tx-page-shell__heading">
            <h1 v-if="title" class="tx-page-shell__title">
              {{ title }}
            </h1>
            <p v-if="description" class="tx-page-shell__description">
              {{ description }}
            </p>
          </div>
          <div v-if="$slots.actions" class="tx-page-shell__actions">
            <slot name="actions" />
          </div>
        </div>
      </header>

      <div v-if="$slots.filters" class="tx-page-shell__filters">
        <slot name="filters" />
      </div>

      <div class="tx-page-shell__body">
        <nav v-if="$slots.nav" class="tx-page-shell__nav" :aria-label="navLabel">
          <slot name="nav" />
        </nav>

        <main class="tx-page-shell__main">
          <slot />
        </main>

        <aside v-if="$slots.aside" class="tx-page-shell__aside" :aria-label="asideLabel">
          <slot name="aside" />
        </aside>
      </div>

      <footer v-if="$slots.footer" class="tx-page-shell__footer">
        <slot name="footer" />
      </footer>
    </div>
  </div>
</template>

<style scoped lang="scss">
.tx-page-shell {
  --tx-page-shell-pad-x: 24px;
  --tx-page-shell-pad-y: 20px;
  --tx-page-shell-gap: 20px;
  --tx-page-shell-nav-width: 224px;
  --tx-page-shell-aside-width: 300px;

  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  color: var(--tx-text-color-primary, #303133);
  background-color: var(--tx-bg-color-page, #f2f3f5);
  padding: var(--tx-page-shell-pad-y) var(--tx-page-shell-pad-x);
  container-type: inline-size;
}

.tx-page-shell--pad-none {
  --tx-page-shell-pad-x: 0;
  --tx-page-shell-pad-y: 0;
}

.tx-page-shell--pad-sm {
  --tx-page-shell-pad-x: 16px;
  --tx-page-shell-pad-y: 12px;
  --tx-page-shell-gap: 16px;
}

.tx-page-shell--pad-md {
  --tx-page-shell-pad-x: 24px;
  --tx-page-shell-pad-y: 20px;
  --tx-page-shell-gap: 20px;
}

.tx-page-shell--pad-lg {
  --tx-page-shell-pad-x: 32px;
  --tx-page-shell-pad-y: 28px;
  --tx-page-shell-gap: 24px;
}

.tx-page-shell__container {
  box-sizing: border-box;
  width: 100%;
  max-width: var(--tx-page-shell-max-width, 1360px);
  min-width: 0;
  margin-inline: auto;
  display: flex;
  flex-direction: column;
  gap: var(--tx-page-shell-gap);
}

.tx-page-shell__header {
  min-width: 0;
}

.tx-page-shell__header-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  min-width: 0;
}

.tx-page-shell__heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 auto;
}

.tx-page-shell__title {
  margin: 0;
  font-size: 20px;
  line-height: 1.3;
  letter-spacing: -0.01em;
  font-weight: var(--tx-font-weight-semibold, 600);
  color: var(--tx-text-color-primary, #303133);
  text-wrap: balance;
}

.tx-page-shell__description {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--tx-text-color-regular, #606266);
  text-wrap: pretty;
}

.tx-page-shell__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex-shrink: 0;
}

.tx-page-shell__filters {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  min-width: 0;
}

.tx-page-shell__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--tx-page-shell-gap);
  align-items: start;
  min-width: 0;
}

.tx-page-shell--has-nav .tx-page-shell__body {
  grid-template-columns: minmax(180px, var(--tx-page-shell-nav-width)) minmax(0, 1fr);
}

.tx-page-shell--has-aside .tx-page-shell__body {
  grid-template-columns: minmax(0, 1fr) minmax(240px, var(--tx-page-shell-aside-width));
}

.tx-page-shell--has-nav.tx-page-shell--has-aside .tx-page-shell__body {
  grid-template-columns:
    minmax(180px, var(--tx-page-shell-nav-width))
    minmax(0, 1fr)
    minmax(240px, var(--tx-page-shell-aside-width));
}

.tx-page-shell__nav,
.tx-page-shell__main,
.tx-page-shell__aside {
  min-width: 0;
}

.tx-page-shell__main {
  display: flex;
  flex-direction: column;
  gap: var(--tx-page-shell-gap);
}

.tx-page-shell__footer {
  min-width: 0;
  padding-top: 16px;
  border-top: 1px solid var(--tx-border-color-lighter, #ebeef5);
  font-size: 13px;
  color: var(--tx-text-color-regular, #606266);
}

@container (max-width: 820px) {
  .tx-page-shell--has-nav .tx-page-shell__body,
  .tx-page-shell--has-aside .tx-page-shell__body,
  .tx-page-shell--has-nav.tx-page-shell--has-aside .tx-page-shell__body {
    grid-template-columns: minmax(0, 1fr);
  }
}

@container (max-width: 600px) {
  .tx-page-shell__header-row {
    flex-direction: column;
    align-items: stretch;
  }
}
</style>
