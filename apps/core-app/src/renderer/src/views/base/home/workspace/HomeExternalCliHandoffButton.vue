<script lang="ts" name="HomeExternalCliHandoffButton" setup>
import { useI18n } from 'vue-i18n'

defineProps<{
  pending?: boolean
}>()

const emit = defineEmits<{
  (event: 'handoff'): void
}>()

const { t } = useI18n()
</script>

<template>
  <button
    class="HomePage-HandoffBtn"
    type="button"
    data-testid="external-cli-handoff-btn"
    :disabled="pending"
    :aria-busy="pending || undefined"
    :title="t('home.externalCli.takeOverInTerminalHint')"
    @click="emit('handoff')"
  >
    <span
      :class="pending ? 'i-ri-loader-4-line HomePage-HandoffSpin' : 'i-ri-terminal-box-line'"
      aria-hidden="true"
    />
    <span>
      {{ pending ? t('home.externalCli.takingOver') : t('home.externalCli.takeOverInTerminal') }}
    </span>
  </button>
</template>

<style lang="scss" scoped>
.HomePage-HandoffBtn {
  display: inline-flex;
  flex: none;
  gap: 5px;
  align-items: center;
  height: 26px;
  padding: 0 9px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface);
  color: var(--shell-text-primary);
  font-family: inherit;
  font-size: var(--shell-fs-caption);
  font-weight: 500;
  white-space: nowrap;
  cursor: pointer;
  pointer-events: auto;

  &:hover:not(:disabled) {
    border-color: var(--shell-primary);
    background: var(--shell-primary-soft);
    color: var(--shell-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-primary);
    outline-offset: 1px;
  }

  &:disabled {
    opacity: 0.6;
    cursor: progress;
  }
}

.HomePage-HandoffSpin {
  display: inline-flex;
  animation: home-handoff-spin 1s linear infinite;
}

@keyframes home-handoff-spin {
  to {
    rotate: 360deg;
  }
}

@media (prefers-reduced-motion: reduce) {
  .HomePage-HandoffSpin {
    animation: none;
  }
}
</style>
