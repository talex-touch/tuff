<script setup lang="ts">
defineProps<{
  direction?: 'horizontal' | 'vertical'
}>()
</script>

<template>
  <span
    class="tx-divider corebox-divider"
    :class="direction === 'vertical' ? 'is-vertical' : 'is-horizontal'"
    role="separator"
  />
</template>

<style scoped>
.corebox-divider.is-vertical {
  display: inline-block;
  width: 1px;
  height: 1em;
  margin: 0 6px;
  vertical-align: middle;
  background: var(--tx-border-color-lighter, #ebeef5);
}

.corebox-divider.is-horizontal {
  display: block;
  width: 100%;
  height: 1px;
  margin: 6px 0;
  background: var(--tx-border-color-lighter, #ebeef5);
}
</style>
