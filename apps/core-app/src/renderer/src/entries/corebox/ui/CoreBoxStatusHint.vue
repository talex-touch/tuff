<script setup lang="ts">
defineProps<{
  text?: string
  tone?: 'success' | 'danger' | 'warning' | 'info'
  size?: 'sm' | 'md'
  pulseKey?: string | number
  animated?: boolean
  live?: boolean
}>()
</script>

<template>
  <div
    class="tx-status-hint corebox-status-hint"
    :class="[tone ? `is-${tone}` : '', size ? `is-${size}` : '']"
    :aria-live="live ? 'polite' : undefined"
  >
    <span v-if="$slots.icon" class="corebox-status-hint__icon">
      <slot name="icon" />
    </span>
    <span class="corebox-status-hint__text">{{ text }}</span>
  </div>
</template>

<style scoped>
.corebox-status-hint {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 0 var(--tx-status-hint-pad-x, 8px);
  border-radius: var(--tx-status-hint-radius, 6px);
  font-size: 12px;
  line-height: 1.3;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.corebox-status-hint.is-success {
  color: var(--tx-color-success, #67c23a);
}

.corebox-status-hint.is-danger {
  color: var(--tx-color-danger, #f56c6c);
}

.corebox-status-hint__icon {
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
}

.corebox-status-hint__text {
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
