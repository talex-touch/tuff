<script setup lang="ts">
import type { DelegationLink } from '@/protocol/types'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  delegation: DelegationLink
}>()

const emit = defineEmits<{
  open: [sessionId: string]
}>()

const { t } = useI18n()

const dotClass = computed(() => {
  if (props.delegation.status === 'waiting_input')
    return 'bg-[var(--tx-color-warning)] tm-dot-pulse'
  if (props.delegation.status === 'running' || props.delegation.status === 'streaming')
    return 'bg-[var(--tx-color-success)] tm-dot-pulse'
  return 'bg-[var(--tx-color-info)]'
})

const statusLabel = computed(() => {
  if (props.delegation.status === 'waiting_input')
    return t('stream.delegationWaiting')
  if (props.delegation.status === 'running' || props.delegation.status === 'streaming')
    return t('stream.delegationActive')
  return t('stream.delegationIdle')
})
</script>

<template>
  <button
    type="button"
    class="w-full min-h-[48px] px-3 py-2 rounded-2xl bg-tx-base ring-tx-line border-0 flex items-center justify-between gap-2.5 text-left cursor-pointer tm-pressable tm-hover-surface"
    :data-testid="`delegation-pill-${delegation.sessionId}`"
    @click="emit('open', delegation.sessionId)"
  >
    <div class="flex items-center gap-2.5 min-w-0 flex-1">
      <span class="w-2 h-2 rounded-full shrink-0" :class="dotClass" aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="text-xs font-semibold text-tx-primary shrink-0">{{ delegation.executor }}</span>
          <span v-if="delegation.branch" class="text-[11px] font-mono text-tx-subtle truncate">
            {{ delegation.branch }}
          </span>
        </div>
        <div class="text-xs text-tx-regular truncate mt-0.5">
          {{ delegation.title }}
        </div>
      </div>
    </div>

    <div class="flex items-center gap-1.5 shrink-0">
      <TxTag
        v-if="delegation.pendingInboxCount && delegation.pendingInboxCount > 0"
        :label="String(delegation.pendingInboxCount)"
        color="var(--tx-color-warning)"
        variant="soft"
        size="sm"
        pill
      />
      <span v-else class="text-[11px] text-tx-subtle">{{ statusLabel }}</span>
      <span class="i-carbon-chevron-right text-tx-subtle text-sm" aria-hidden="true" />
    </div>
  </button>
</template>
