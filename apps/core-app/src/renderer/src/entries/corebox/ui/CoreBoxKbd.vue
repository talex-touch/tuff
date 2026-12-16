<script setup lang="ts">
defineProps<{
  size?: 'xs' | 'sm' | 'md'
  tone?: 'default' | 'primary'
}>()
</script>

<template>
  <kbd
    class="tx-kbd corebox-kbd"
    :class="[size ? `is-${size}` : '', tone === 'primary' ? 'is-primary' : '']"
  >
    <slot />
  </kbd>
</template>

<style scoped>
.corebox-kbd {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 1px 5px;
  min-width: 18px;
  height: 18px;
  border-radius: 4px;
  border: 1px solid var(--tx-border-color-light, #e4e7ed);
  background: var(--tx-fill-color-light, #f5f7fa);
  color: var(--tx-text-color-regular, #606266);
  font-family: var(--tx-font-family-mono, ui-monospace, monospace);
  font-size: 11px;
  line-height: 1;
  white-space: nowrap;
}

.corebox-kbd.is-primary {
  border-color: var(--tx-color-primary-light-5, #a0cfff);
  background: var(--tx-color-primary-light-9, #ecf5ff);
  color: var(--tx-color-primary, #409eff);
}
</style>
