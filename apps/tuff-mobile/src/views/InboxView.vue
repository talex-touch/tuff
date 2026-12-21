<script setup lang="ts">
import type { ApprovalAnswer, ApprovalQuestion } from '@talex-touch/tuffex-ai/approval-card'
import type { ChoiceSelectPayload, ChoiceStep } from '@talex-touch/tuffex-ai/choice-card'
import type { HumanInboxItem } from '@/protocol/types'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxEmptyState } from '@talex-touch/tuffex/empty-state'
import { TxNavBar } from '@talex-touch/tuffex/nav-bar'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { TxTag } from '@talex-touch/tuffex/tag'
import { TxApprovalCard } from '@talex-touch/tuffex-ai/approval-card'
import { TxChoiceCard } from '@talex-touch/tuffex-ai/choice-card'
import { TxToolConfirmation } from '@talex-touch/tuffex-ai/tool-confirmation'
import { TxMotionTransition } from '@talex-touch/tuffex-fx/motion-transition'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useCompanionStore } from '@/stores/companion'
import '@talex-touch/tuffex-ai/approval-card/style.css'
import '@talex-touch/tuffex-ai/choice-card/style.css'
import '@talex-touch/tuffex-ai/tool-confirmation/style.css'
import '@talex-touch/tuffex-fx/motion-transition/style.css'

const store = useCompanionStore()
const router = useRouter()
const { t } = useI18n()

const activeFilter = ref<'pending' | 'resolved'>('pending')
const customOpenMap = ref<Record<string, boolean>>({})
const swipeOffsetMap = ref<Record<string, number>>({})
const swipeStartXMap = new Map<string, number>()

const BUDGET_TURN_PRESETS = [5, 10, 20]

const filteredItems = computed(() => {
  return activeFilter.value === 'pending'
    ? store.pendingInboxItems
    : store.resolvedInboxItems
})

const subtitleText = computed(() => {
  return store.pendingInboxCount > 0
    ? t('inbox.subtitlePending', { count: store.pendingInboxCount })
    : t('inbox.subtitleClear')
})

const riskLabels = computed(() => ({
  read: t('inbox.riskRead'),
  write: t('inbox.riskWrite'),
  execute: t('inbox.riskExecute'),
}))

function buildChoiceSteps(item: HumanInboxItem): ChoiceStep[] {
  return [
    {
      id: item.id,
      title: item.question || item.title,
      options: (item.options ?? []).map(opt => ({
        id: opt.id,
        label: opt.label,
        description: opt.description,
      })),
    },
  ]
}

function buildApprovalQuestions(item: HumanInboxItem): ApprovalQuestion[] {
  return [
    {
      id: item.id,
      question: item.question || item.title,
      type: item.multiple ? 'check' : 'radio',
      allowCustom: true,
      customPlaceholder: t('inbox.customPlaceholder'),
      options: (item.options ?? []).map(opt => ({
        value: opt.id,
        label: opt.label,
      })),
    },
  ]
}

async function handleToolConfirm(item: HumanInboxItem, decision: 'approve' | 'deny', payload: { remember: boolean }): Promise<void> {
  await store.resolveInboxItem({
    itemId: item.id,
    kind: item.kind,
    decision,
    remember: payload.remember,
  })
}

async function handleChoiceSelect(item: HumanInboxItem, payload: ChoiceSelectPayload): Promise<void> {
  await store.resolveInboxItem({
    itemId: item.id,
    kind: item.kind,
    decision: 'answer',
    selectedOptions: [payload.option.id],
    text: payload.option.label,
  })
}

async function handleApprovalSubmit(item: HumanInboxItem, answers: ApprovalAnswer[]): Promise<void> {
  const first = answers[0]
  if (!first)
    return
  await store.resolveInboxItem({
    itemId: item.id,
    kind: item.kind,
    decision: 'answer',
    selectedOptions: first.values.length > 0 ? first.values : undefined,
    text: first.custom || first.values.join(', '),
  })
}

async function handleBudgetExtend(item: HumanInboxItem, turns: number): Promise<void> {
  await store.resolveInboxItem({
    itemId: item.id,
    kind: 'budget_extension',
    decision: 'extend_budget',
    additionalAutoTurns: turns,
    text: `+${turns} turns`,
  })
}

async function handleBudgetDeny(item: HumanInboxItem): Promise<void> {
  await store.resolveInboxItem({
    itemId: item.id,
    kind: 'budget_extension',
    decision: 'deny',
  })
}

function canSwipeQuickApprove(item: HumanInboxItem): boolean {
  // Strictly disable swipe quick-approve for high-risk shell exec & secret vault handoffs (L085/L095).
  return item.status === 'pending'
    && item.kind === 'permission_approval'
    && item.risk !== 'execute'
}

function onCardTouchStart(item: HumanInboxItem, event: TouchEvent): void {
  if (!canSwipeQuickApprove(item))
    return
  const touch = event.touches[0]
  if (touch)
    swipeStartXMap.set(item.id, touch.clientX)
}

function onCardTouchMove(item: HumanInboxItem, event: TouchEvent): void {
  const startX = swipeStartXMap.get(item.id)
  const touch = event.touches[0]
  if (startX === undefined || !touch)
    return
  const dx = Math.max(-96, Math.min(96, touch.clientX - startX))
  swipeOffsetMap.value = { ...swipeOffsetMap.value, [item.id]: dx }
}

function onCardTouchEnd(item: HumanInboxItem): void {
  const dx = swipeOffsetMap.value[item.id] ?? 0
  swipeStartXMap.delete(item.id)
  swipeOffsetMap.value = { ...swipeOffsetMap.value, [item.id]: 0 }
  if (!canSwipeQuickApprove(item))
    return
  if (dx >= 78)
    void handleToolConfirm(item, 'approve', { remember: false })
  else if (dx <= -78)
    void handleToolConfirm(item, 'deny', { remember: false })
}

function toggleCustomCard(itemId: string): void {
  customOpenMap.value = {
    ...customOpenMap.value,
    [itemId]: !customOpenMap.value[itemId],
  }
}

function formatResolution(item: HumanInboxItem): string {
  const res = item.resolution
  if (!res)
    return ''
  if (res.decision === 'approve')
    return t('inbox.resolvedApprove')
  if (res.decision === 'deny')
    return t('inbox.resolvedDeny')
  if (res.decision === 'extend_budget')
    return res.additionalAutoTurns ? `${t('inbox.resolvedExtend')} (+${res.additionalAutoTurns})` : t('inbox.resolvedExtend')
  return t('inbox.resolvedAnswer', { value: res.selectedOptions?.join(', ') || res.text || '' })
}

function formatResolvedSource(item: HumanInboxItem): string {
  if (item.resolution?.resolvedBy === 'desktop')
    return t('inbox.resolvedOnDesktop')
  return t('inbox.resolvedOnMobile')
}

async function openSourceSession(sessionId: string): Promise<void> {
  await store.selectSession(sessionId)
  await router.push({ name: 'session', params: { id: sessionId } })
}

async function returnToStream(): Promise<void> {
  const sid = store.activeSessionId || store.leadSessions[0]?.id || store.sessions[0]?.id
  await router.push({ name: 'session', params: { id: sid || undefined } })
}
</script>

<template>
  <section class="flex-1 min-h-0 flex flex-col bg-tx-canvas relative" data-testid="inbox-view">
    <TxNavBar
      fixed
      safe-area-top
      :left-label="t('nav.openDrawer')"
      :right-label="t('nav.openSettings')"
      @click-left="store.drawerOpen = true"
      @click-right="store.settingsOpen = true"
    >
      <template #left>
        <span class="inline-flex items-center justify-center w-9 h-9 text-tx-primary">
          <span class="i-carbon-menu text-lg" aria-hidden="true" />
        </span>
      </template>

      <template #title>
        <div class="flex flex-col items-center leading-tight">
          <span class="text-[14px] font-semibold text-tx-primary">{{ t('inbox.title') }}</span>
          <span class="text-[11px] text-tx-subtle mt-0.5">{{ subtitleText }}</span>
        </div>
      </template>

      <template #right>
        <span class="inline-flex items-center justify-center w-9 h-9 text-tx-primary">
          <span class="i-carbon-settings text-base" aria-hidden="true" />
        </span>
      </template>
    </TxNavBar>

    <div
      class="flex-1 min-h-0 overflow-y-auto px-4"
      style="padding-top: 12px; padding-bottom: calc(var(--tm-tab-height) + var(--tx-safe-bottom) + 24px);"
    >
      <!-- Filter Pills -->
      <div class="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-tx-recessed mb-4">
        <button
          type="button"
          class="min-h-[44px] rounded-xl text-xs font-medium border-0 cursor-pointer flex items-center justify-center gap-1.5 tm-pressable"
          :class="activeFilter === 'pending'
            ? 'bg-tx-base text-tx-primary ring-tx-line font-semibold'
            : 'bg-transparent text-tx-subtle'"
          data-testid="inbox-filter-pending"
          @click="activeFilter = 'pending'"
        >
          <span>{{ t('inbox.tabPending') }}</span>
          <span class="px-1.5 py-0.5 rounded-full text-[10.5px] font-mono bg-tx-recessed text-tx-primary">
            {{ store.pendingInboxCount }}
          </span>
        </button>

        <button
          type="button"
          class="min-h-[44px] rounded-xl text-xs font-medium border-0 cursor-pointer flex items-center justify-center gap-1.5 tm-pressable"
          :class="activeFilter === 'resolved'
            ? 'bg-tx-base text-tx-primary ring-tx-line font-semibold'
            : 'bg-transparent text-tx-subtle'"
          data-testid="inbox-filter-resolved"
          @click="activeFilter = 'resolved'"
        >
          <span>{{ t('inbox.tabResolved') }}</span>
          <span class="px-1.5 py-0.5 rounded-full text-[10.5px] font-mono bg-tx-recessed text-tx-subtle">
            {{ store.resolvedInboxItems.length }}
          </span>
        </button>
      </div>

      <TxMotionTransition :model-value="activeFilter" mode="inline" variant="cross-fade" :duration="180">
        <!-- Empty State -->
        <div v-if="filteredItems.length === 0" class="py-10">
          <TxEmptyState
            preset="empty"
            :title="activeFilter === 'pending' ? t('inbox.emptyPendingTitle') : t('inbox.emptyResolvedTitle')"
            :description="activeFilter === 'pending' ? t('inbox.emptyPendingDesc') : t('inbox.emptyResolvedDesc')"
            size="md"
          >
            <template #actions>
              <TxButton variant="secondary" size="md" @click="returnToStream">
                {{ t('inbox.returnToStream') }}
              </TxButton>
            </template>
          </TxEmptyState>
        </div>

        <!-- Inbox Items List -->
        <TransitionGroup v-else name="tm-inbox" tag="div" class="space-y-3.5">
          <article
            v-for="item in filteredItems"
            :key="item.id"
            class="space-y-2 transition-transform duration-150"
            :style="swipeOffsetMap[item.id] ? { transform: `translateX(${swipeOffsetMap[item.id]}px)` } : undefined"
            :data-testid="`inbox-card-${item.id}`"
            @touchstart.passive="onCardTouchStart(item, $event)"
            @touchmove.passive="onCardTouchMove(item, $event)"
            @touchend.passive="onCardTouchEnd(item)"
          >
            <!-- Source Session Context Strip -->
            <div class="flex items-center justify-between gap-2 px-1">
              <div class="flex items-center gap-1.5 min-w-0 text-xs text-tx-subtle">
                <span class="font-semibold text-tx-primary shrink-0">{{ item.executor }}</span>
                <span v-if="item.branch" class="font-mono truncate opacity-80">· {{ item.branch }}</span>
              </div>
              <button
                type="button"
                class="min-h-[44px] min-w-[44px] px-2 bg-transparent border-0 text-xs font-medium text-tx-brand cursor-pointer shrink-0"
                @click="openSourceSession(item.sessionId)"
              >
                {{ t('inbox.viewSession') }}
              </button>
            </div>

            <!-- Pending Card Variants -->
            <template v-if="item.status === 'pending'">
              <!-- 1. Permission Approval (TxToolConfirmation + cwd & biometric lock badge for L085) -->
              <div v-if="item.kind === 'permission_approval'" class="space-y-1.5">
                <div
                  v-if="item.cwd || item.risk === 'execute'"
                  class="flex items-center justify-between gap-2 px-2 py-1 rounded-xl bg-tx-recessed text-[11px]"
                >
                  <span v-if="item.cwd" class="font-mono text-tx-subtle truncate" data-testid="inbox-cwd-badge">
                    {{ item.cwd }}
                  </span>
                  <span v-else class="text-tx-subtle">{{ t('inbox.highRiskNote') }}</span>
                  <TxTag
                    v-if="item.risk === 'execute'"
                    :label="t('inbox.biometricRequired')"
                    color="var(--tx-color-danger)"
                    variant="soft"
                    size="sm"
                    pill
                    data-testid="inbox-biometric-badge"
                  />
                </div>
                <TxToolConfirmation
                  :tool-name="item.toolName || item.title"
                  :summary="item.summary"
                  :input="item.commandInput"
                  :risk="item.risk || 'execute'"
                  :allow-label="t('inbox.allow')"
                  :deny-label="t('inbox.deny')"
                  :remember-label="t('inbox.remember')"
                  :risk-labels="riskLabels"
                  @approve="handleToolConfirm(item, 'approve', $event)"
                  @deny="handleToolConfirm(item, 'deny', $event)"
                />
              </div>

              <!-- 2. Dedicated Budget Extension Card with +5/+10/+20 turns + biometric lock (L085) -->
              <section
                v-else-if="item.kind === 'budget_extension'"
                class="tm-surface-card p-4 space-y-3"
                data-testid="budget-extension-card"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <div class="text-sm font-semibold text-tx-primary">
                      {{ item.title }}
                    </div>
                    <p class="text-xs text-tx-subtle mt-1 mb-0 leading-relaxed">
                      {{ item.summary }}
                    </p>
                  </div>
                  <TxTag
                    :label="t('inbox.biometricRequired')"
                    color="var(--tx-color-warning)"
                    variant="soft"
                    size="sm"
                    pill
                  />
                </div>

                <div class="grid grid-cols-3 gap-2">
                  <TxButton
                    v-for="turns in BUDGET_TURN_PRESETS"
                    :key="turns"
                    variant="primary"
                    size="md"
                    block
                    :data-testid="`budget-extend-${turns}`"
                    @click="handleBudgetExtend(item, turns)"
                  >
                    +{{ turns }} {{ t('inbox.turnsUnit') }}
                  </TxButton>
                </div>

                <TxButton variant="danger" plain size="sm" block @click="handleBudgetDeny(item)">
                  {{ t('inbox.deny') }}
                </TxButton>
              </section>

              <!-- 3. Worker Ask / Multi-select Choice Card (L087) -->
              <div v-else-if="item.kind === 'worker_ask'" class="space-y-2">
                <TxChoiceCard
                  v-if="!customOpenMap[item.id] && !item.multiple"
                  :steps="buildChoiceSteps(item)"
                  :select-advance-delay="0"
                  @select="handleChoiceSelect(item, $event)"
                />

                <TxApprovalCard
                  v-else
                  :questions="buildApprovalQuestions(item)"
                  :dismissible="false"
                  :send-label="t('inbox.customSubmit')"
                  :custom-placeholder="t('inbox.customPlaceholder')"
                  @submit="handleApprovalSubmit(item, $event)"
                />

                <div v-if="item.allowCustom && !item.multiple" class="flex justify-end px-1">
                  <button
                    type="button"
                    class="min-h-[44px] px-2 bg-transparent border-0 text-xs text-tx-subtle cursor-pointer"
                    @click="toggleCustomCard(item.id)"
                  >
                    {{ t('inbox.customToggle') }}
                  </button>
                </div>
              </div>

              <!-- 4. Secret Vault Handoff — STRICTLY DESKTOP-ONLY SAFETY CARD (Zero interactive buttons!) -->
              <section
                v-else-if="item.kind === 'secret_vault_handoff'"
                class="tm-surface-card p-4 space-y-3"
                data-testid="secret-vault-guard-card"
              >
                <div class="flex items-start justify-between gap-2">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="w-8 h-8 rounded-xl bg-tx-warning-soft text-tx-warning flex items-center justify-center shrink-0">
                      <span class="i-carbon-locked text-base" aria-hidden="true" />
                    </span>
                    <div class="min-w-0">
                      <div class="text-sm font-semibold text-tx-primary truncate">
                        {{ item.title }}
                      </div>
                      <div v-if="item.vaultKeyName" class="text-[11px] font-mono text-tx-subtle truncate">
                        {{ item.vaultKeyName }}
                      </div>
                    </div>
                  </div>
                  <TxStatusBadge :text="t('inbox.vaultBadge')" status="warning" size="sm" />
                </div>

                <p class="text-xs text-tx-regular m-0 leading-relaxed">
                  {{ item.desktopOnlyReason || t('inbox.vaultDesc') }}
                </p>

                <div class="tm-surface-recessed px-3 py-2 flex items-center gap-2 text-xs text-tx-subtle">
                  <span class="i-carbon-laptop text-sm shrink-0 text-tx-primary" aria-hidden="true" />
                  <span>{{ t('inbox.vaultActionNote') }}</span>
                </div>
              </section>
            </template>

            <!-- Resolved Item Summary Card -->
            <section v-else class="tm-surface-card p-3.5 space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-sm font-semibold text-tx-primary truncate">{{ item.title }}</span>
                <div class="flex items-center gap-1 shrink-0">
                  <TxTag
                    :label="formatResolvedSource(item)"
                    color="var(--tx-color-info)"
                    variant="soft"
                    size="sm"
                    pill
                  />
                  <TxTag
                    :label="formatResolution(item)"
                    :color="item.resolution?.decision === 'deny' ? 'var(--tx-color-danger)' : 'var(--tx-color-success)'"
                    variant="soft"
                    size="sm"
                    pill
                  />
                </div>
              </div>
              <p class="text-xs text-tx-subtle m-0 leading-relaxed">
                {{ item.summary }}
              </p>
            </section>
          </article>
        </TransitionGroup>
      </TxMotionTransition>
    </div>
  </section>
</template>
