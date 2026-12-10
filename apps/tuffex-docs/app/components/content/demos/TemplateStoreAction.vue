<script lang="ts">
import type { PropType } from 'vue'

// The action slot every plugin surface of the Store template shares — card,
// carousel slide, detail header and installed row. It draws what the store
// computed and reports presses; the install / update flow lives in
// TemplateStoreDemo, so all four surfaces stay in step while a plugin installs.
export interface StoreActionView {
  kind: 'button' | 'progress'
  /** Button: visible verb, its accessible name (verb + plugin), icon and tone. */
  label: string
  ariaLabel: string
  icon: string
  variant: 'primary' | 'secondary'
  loading: boolean
  /** Progress: phase text, byte readout, percentage (`null` = indeterminate). */
  status: string
  detail: string
  percentage: number | null
  /** Names the cancel button, which stays mounted through the whole flow. */
  cancelLabel: string
  /** False while verifying / installing: the button stays, locked. */
  cancellable: boolean
  /** Shown under Retry after a failed install (full size only). */
  error: string
}
</script>

<script setup lang="ts">
defineProps({
  view: { type: Object as PropType<StoreActionView>, required: true },
  /** Cards, slides and rows: a narrow slot, so the byte readout and error line drop out. */
  compact: { type: Boolean, default: false },
})

const emit = defineEmits<{ press: [], cancel: [] }>()
</script>

<template>
  <!-- One stable root: when the button turns into a progress bar, the store
       hands focus to the cancel button inside the same root. -->
  <div
    class="store-action flex min-w-0"
    :class="[
      view.kind === 'button' && !compact ? 'flex-col items-start gap-1' : 'items-center justify-end gap-1.5',
      view.kind === 'progress' ? 'w-full' : '',
    ]"
  >
    <template v-if="view.kind === 'button'">
      <TxButton
        size="sm"
        :variant="view.variant"
        :icon="view.icon"
        :loading="view.loading"
        :aria-label="view.ariaLabel"
        @click="emit('press')"
      >
        {{ view.label }}
      </TxButton>
      <span v-if="view.error && !compact" class="max-w-[280px] text-xs leading-[1.45] text-[color-mix(in_srgb,var(--tx-color-danger)_55%,var(--tx-text-color-primary))]">{{ view.error }}</span>
    </template>
    <template v-else>
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <span class="flex min-w-0 justify-between gap-2 whitespace-nowrap text-xs leading-[1.3] tabular-nums text-tx-regular">
          <span class="truncate">{{ view.status }}</span>
          <span v-if="view.detail && !compact" class="shrink-0 text-tx-subtle">{{ view.detail }}</span>
        </span>
        <TxProgressBar
          :percentage="view.percentage ?? 0"
          :indeterminate="view.percentage === null"
          height="4px"
          :aria-label="view.status"
        />
      </div>
      <!-- Locked with aria-disabled rather than removed or `disabled`: a
           keyboard reader who pressed Install keeps focus here until the
           plugin is ready. -->
      <TxIconButton
        :class="!view.cancellable ? 'cursor-default opacity-40' : ''"
        icon="i-carbon-close"
        size="xs"
        :label="view.cancelLabel"
        :aria-disabled="view.cancellable ? undefined : 'true'"
        @click="view.cancellable && emit('cancel')"
      />
    </template>
  </div>
</template>
