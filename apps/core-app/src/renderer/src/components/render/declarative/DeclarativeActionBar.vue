<script setup lang="ts">
import type {
  TuffDeclarativeActionBar,
  TuffDeclarativeBarAction
} from '@talex-touch/utils/core-box'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxIcon } from '@talex-touch/tuffex/icon'
import {
  sanitizeActionBar,
  sanitizeDeclarativeIcon,
  validateSwatchColor
} from '@talex-touch/utils/core-box'
import { computed } from 'vue'

defineOptions({ name: 'DeclarativeActionBar' })

const props = withDefaults(
  defineProps<{
    spec: TuffDeclarativeActionBar
    copiedKey?: string | null
  }>(),
  {
    copiedKey: null
  }
)

const emit = defineEmits<{
  (event: 'action', action: TuffDeclarativeBarAction): void
}>()

const sanitized = computed(() =>
  sanitizeActionBar(props.spec, {
    sanitizeIcon: sanitizeDeclarativeIcon,
    validateColor: validateSwatchColor
  })
)

function resolveVariant(
  action: TuffDeclarativeBarAction
): 'primary' | 'secondary' | 'ghost' | 'danger' {
  if (action.kind === 'danger') return 'danger'
  if (action.primary) return 'primary'
  if (action.active) return 'secondary'
  return 'ghost'
}

function handleActionClick(action: TuffDeclarativeBarAction): void {
  if (action.disabled) return
  emit('action', action)
}
</script>

<template>
  <div
    v-if="sanitized"
    class="DeclarativeActionBar"
    :class="`align-${sanitized.align || 'start'}`"
    role="toolbar"
    data-testid="declarative-action-bar"
    aria-label="Actions"
  >
    <TxButton
      v-for="action in sanitized.actions"
      :key="action.id"
      :variant="resolveVariant(action)"
      size="sm"
      :disabled="action.disabled === true"
      :aria-pressed="action.kind === 'toggle' ? action.active === true : undefined"
      :data-action-id="action.actionId || action.id"
      :data-testid="`action-bar-btn-${action.id}`"
      @mousedown.prevent
      @click="handleActionClick(action)"
    >
      <span
        v-if="action.icon?.type === 'class'"
        class="DeclarativeActionBar-Icon"
        aria-hidden="true"
      >
        <TxIcon
          :icon="{
            type: 'class',
            value: copiedKey === `action:${action.id}` ? 'i-ri-check-line' : action.icon.value
          }"
        />
      </span>
      <span class="DeclarativeActionBar-Label">{{ action.label }}</span>
      <kbd v-if="action.shortcut" class="DeclarativeActionBar-Shortcut">{{ action.shortcut }}</kbd>
    </TxButton>
  </div>
</template>

<style scoped lang="scss">
.DeclarativeActionBar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  background: var(--tx-bg-color);

  &.align-end {
    justify-content: flex-end;
  }

  &.align-between {
    justify-content: space-between;
  }
}

.DeclarativeActionBar-Icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  line-height: 1;
}

.DeclarativeActionBar-Label {
  white-space: nowrap;
}

.DeclarativeActionBar-Shortcut {
  margin-left: 4px;
  padding: 1px 4px;
  border-radius: 4px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 10px;
  line-height: 1.2;
}
</style>
