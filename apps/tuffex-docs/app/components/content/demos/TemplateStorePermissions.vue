<script lang="ts">
import type { StatusTone } from '@talex-touch/tuffex/status-badge'
import type { PropType } from 'vue'

// One permission row as the Store template shows it: in the detail's
// Permissions tab and inside the install / update confirmations. The store
// resolves names, reasons and risk from the manifest and the permission
// registry; this only lays them out.
export interface StorePermissionRow {
  id: string
  name: string
  reason: string
  icon: string
  risk: string
  tone: StatusTone
  riskIcon: string
  /** Required / Optional; empty hides the tag. */
  tag: string
  /** Extra line under the reason, e.g. "asked when needed". */
  note: string
}
</script>

<script setup lang="ts">
defineProps({
  rows: { type: Array as PropType<StorePermissionRow[]>, required: true },
  /** Inside a dialog: tighter rows and no permission id. */
  compact: { type: Boolean, default: false },
})
</script>

<template>
  <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
    <li
      v-for="row in rows"
      :key="row.id"
      class="flex items-start gap-3 border-0 border-b border-solid border-tx-subtle last:border-b-0"
      :class="compact ? 'py-2' : 'px-1 py-2.5'"
    >
      <span class="inline-flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-[9px] bg-tx-tint text-[15px] text-tx-regular" aria-hidden="true">
        <span :class="row.icon" />
      </span>
      <div class="flex min-w-0 flex-1 flex-wrap items-start justify-between gap-x-3 gap-y-1.5">
        <div class="flex min-w-[min(160px,100%)] flex-1 flex-col gap-0.5">
          <span class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[13px] font-medium leading-[1.5] text-tx-primary">
            {{ row.name }}
            <code v-if="!compact" class="font-mono text-[11px] font-normal text-tx-subtle">{{ row.id }}</code>
          </span>
          <span class="text-xs leading-[1.55] text-tx-regular">{{ row.reason }}</span>
          <span v-if="row.note" class="text-xs text-tx-subtle">{{ row.note }}</span>
        </div>
        <div class="flex shrink-0 flex-wrap items-center gap-1">
          <TxStatusBadge class="whitespace-nowrap" :text="row.risk" :status="row.tone" :icon="row.riskIcon" size="sm" />
          <TxTag v-if="row.tag" :label="row.tag" size="sm" variant="plain" />
        </div>
      </div>
    </li>
  </ul>
</template>
