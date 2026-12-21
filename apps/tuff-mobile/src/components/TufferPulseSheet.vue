<script setup lang="ts">
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxTag } from '@talex-touch/tuffex/tag'
import { TxMiko } from '@talex-touch/tuffex-ai/miko'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useCompanionStore } from '@/stores/companion'
import '@talex-touch/tuffex-ai/miko/style.css'

const store = useCompanionStore()
const router = useRouter()
const { t } = useI18n()

const visible = computed({
  get: () => store.pulseSheetOpen,
  set: (v: boolean) => { store.pulseSheetOpen = v },
})

const confirmKillSwitch = ref(false)
const killing = ref(false)

async function askDailyDigest(): Promise<void> {
  store.pulseSheetOpen = false
  await store.sendMessage(t('pulse.digestPrompt'), 'send')
}

async function openInbox(): Promise<void> {
  store.pulseSheetOpen = false
  await router.push({ name: 'inbox' })
}

async function triggerKillSwitch(): Promise<void> {
  if (!confirmKillSwitch.value) {
    confirmKillSwitch.value = true
    return
  }
  killing.value = true
  try {
    await store.cancelSessionTree()
    confirmKillSwitch.value = false
    store.pulseSheetOpen = false
  }
  finally {
    killing.value = false
  }
}
</script>

<template>
  <TxDrawer
    v-model:visible="visible"
    direction="bottom"
    size="74%"
    surface="refraction"
    :title="t('pulse.title')"
    :show-footer="false"
    :close-label="t('scanner.close')"
  >
    <div
      class="flex flex-col gap-4 pb-5"
      style="padding-bottom: calc(20px + var(--tx-safe-bottom));"
      data-testid="tuffer-pulse-sheet"
    >
      <!-- Miko Live Embodiment Header -->
      <div class="tm-surface-card p-3.5 flex items-center gap-3.5">
        <div class="w-14 h-14 rounded-2xl bg-tx-recessed flex items-center justify-center shrink-0">
          <TxMiko :state="store.mikoPresenceState" size="sm" :aria-label="t('pulse.title')" />
        </div>
        <div class="min-w-0 flex-1">
          <div class="text-sm font-semibold text-tx-primary truncate">
            {{ store.activeHost?.hostName || t('app.companion') }}
          </div>
          <div class="text-xs text-tx-subtle mt-0.5">
            {{ t('pulse.summaryLine', {
              workers: store.activeWorkerCount,
              pending: store.pendingInboxCount,
              outbox: store.pendingOutboxCount,
            }) }}
          </div>
        </div>
        <TxTag
          v-if="store.latencyMs"
          :label="`${store.latencyMs}ms`"
          variant="soft"
          size="sm"
          pill
          color="var(--tx-color-success)"
        />
      </div>

      <!-- KPI Grid -->
      <div class="grid grid-cols-3 gap-2">
        <div class="tm-surface-recessed p-3 text-center">
          <div class="text-lg font-semibold text-tx-primary tm-tabular">
            {{ store.activeWorkerCount }}
          </div>
          <div class="text-[11px] text-tx-subtle">
            {{ t('pulse.activeWorkers') }}
          </div>
        </div>
        <div class="tm-surface-recessed p-3 text-center">
          <div class="text-lg font-semibold text-tx-primary tm-tabular">
            {{ store.pendingInboxCount }}
          </div>
          <div class="text-[11px] text-tx-subtle">
            {{ t('pulse.pendingApprovals') }}
          </div>
        </div>
        <div class="tm-surface-recessed p-3 text-center">
          <div class="text-lg font-semibold text-tx-primary tm-tabular">
            {{ store.dagNodes.length || store.sessions.length }}
          </div>
          <div class="text-[11px] text-tx-subtle">
            {{ t('pulse.dagNodes') }}
          </div>
        </div>
      </div>

      <!-- Quick Actions -->
      <div class="space-y-2">
        <TxButton variant="primary" size="lg" block data-testid="pulse-ask-digest-btn" @click="askDailyDigest">
          {{ t('pulse.askDigestAction') }}
        </TxButton>
        <TxButton v-if="store.pendingInboxCount > 0" variant="secondary" size="md" block @click="openInbox">
          {{ t('pulse.reviewPending', { count: store.pendingInboxCount }) }}
        </TxButton>
      </div>

      <!-- Emergency Two-Step Cascade Kill-Switch (L080) -->
      <div class="pt-3 border-t border-tx-subtle space-y-2">
        <div class="text-xs font-semibold text-tx-danger">
          {{ t('pulse.killSwitchTitle') }}
        </div>
        <p class="text-xs text-tx-subtle m-0">
          {{ t('pulse.killSwitchDesc') }}
        </p>
        <TxButton
          variant="danger"
          :plain="!confirmKillSwitch"
          size="md"
          block
          :loading="killing"
          data-testid="pulse-kill-switch-btn"
          @click="triggerKillSwitch"
        >
          {{ confirmKillSwitch ? t('pulse.killSwitchConfirm') : t('pulse.killSwitchArm') }}
        </TxButton>
      </div>
    </div>
  </TxDrawer>
</template>
