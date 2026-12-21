<script lang="ts" name="HomeHumanInboxDrawer" setup>
import type { StatusTone } from '@talex-touch/tuffex/status-badge'
import type {
  OrchestrationAnswerInboxQuestionRequest,
  OrchestrationCancelTaskRequest,
  OrchestrationExtendBudgetRequest,
  OrchestrationInboxBudgetPayload,
  OrchestrationInboxPermissionPayload,
  OrchestrationResolvePermissionApprovalRequest,
  OrchestrationWithdrawInboxQuestionRequest
} from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import type {
  BudgetEscalationInboxItem,
  HumanQuestionInboxItem,
  PermissionApprovalInboxItem
} from '~/modules/orchestration/useHumanInbox'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxDrawer } from '@talex-touch/tuffex/drawer'
import { TxEmptyState } from '@talex-touch/tuffex/empty-state'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxRowSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { TxTag } from '@talex-touch/tuffex/tag'
import { computed, reactive, watch } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * Unified Human Inbox drawer clearly partitioned into:
 * 1. High-Risk Permission Approvals (host-card link only; NEVER auto-approved),
 * 2. Agent Questions (clickable single/multi-select options + custom reply input),
 * 3. Budget Escalations (Extend Budget / Cancel Task),
 * with a source-session jump control on every item.
 *
 * Uses `TxDrawer` with `v-model:visible` (never root `v-if`) so transitions stay intact.
 */
const props = withDefaults(
  defineProps<{
    visible: boolean
    permissionApprovals: readonly PermissionApprovalInboxItem[]
    humanQuestions: readonly HumanQuestionInboxItem[]
    budgetEscalations: readonly BudgetEscalationInboxItem[]
    loading?: boolean
    showSkeleton?: boolean
    hasMore?: boolean
    loadingMore?: boolean
    error?: string | null
    submittingIds?: ReadonlySet<string>
  }>(),
  {
    loading: false,
    showSkeleton: undefined,
    hasMore: false,
    loadingMore: false,
    error: null,
    submittingIds: () => new Set<string>()
  }
)

const emit = defineEmits<{
  (event: 'update:visible', visible: boolean): void
  (event: 'refresh'): void
  (event: 'load-more'): void
  (event: 'open-session', sessionId: string): void
  (event: 'answer-question', request: OrchestrationAnswerInboxQuestionRequest): void
  (event: 'withdraw-question', request: OrchestrationWithdrawInboxQuestionRequest): void
  (event: 'resolve-permission', request: OrchestrationResolvePermissionApprovalRequest): void
  (event: 'extend-budget', request: OrchestrationExtendBudgetRequest): void
  (event: 'cancel-task', request: OrchestrationCancelTaskRequest): void
}>()

const { t } = useI18n()

const drawerVisible = computed({
  get: () => props.visible,
  set: (value: boolean) => emit('update:visible', value)
})

const selectedOptionsMap = reactive<Record<string, string[]>>({})
const replyDraftMap = reactive<Record<string, string>>({})

// Retain user drafts on failed submission, while a submission is in flight (protecting against
// interleaved refreshes observing a pre-rollback status), and across paginated refreshes where
// page 2+ items are temporarily unloaded (`hasMore === true`). Clear only once a non-submitting
// item is confirmed resolved or when all pages are loaded (`!hasMore`) and the item is absent.
watch(
  [() => props.humanQuestions, () => props.hasMore, () => props.submittingIds],
  ([questions, hasMore, submittingIds]) => {
    const statusById = new Map(questions.map((item) => [item.id, item.status]))
    const shouldClear = (id: string): boolean => {
      if (submittingIds.has(id)) return false
      const status = statusById.get(id)
      if (status !== undefined) return status !== 'pending'
      return !hasMore
    }
    for (const id of Object.keys(selectedOptionsMap)) {
      if (shouldClear(id)) delete selectedOptionsMap[id]
    }
    for (const id of Object.keys(replyDraftMap)) {
      if (shouldClear(id)) delete replyDraftMap[id]
    }
  },
  { deep: true }
)

const totalItems = computed(
  () =>
    props.permissionApprovals.length + props.humanQuestions.length + props.budgetEscalations.length
)

const localDeferredSkeleton = useDeferredLoading(
  computed(() => props.loading && totalItems.value === 0)
)
const isShowingSkeleton = computed(() =>
  props.showSkeleton !== undefined ? props.showSkeleton : localDeferredSkeleton.value
)

function isSubmitting(id: string): boolean {
  return props.submittingIds.has(id)
}

function riskMeta(risk: OrchestrationInboxPermissionPayload['risk']): {
  label: string
  tone: StatusTone
} {
  switch (risk) {
    case 'execute':
      return { label: t('home.orchestration.inbox.permissions.risk.execute'), tone: 'danger' }
    case 'write':
      return { label: t('home.orchestration.inbox.permissions.risk.write'), tone: 'warning' }
    default:
      return { label: t('home.orchestration.inbox.permissions.risk.read'), tone: 'info' }
  }
}

function budgetReasonLabel(reason: OrchestrationInboxBudgetPayload['reason']): string {
  switch (reason) {
    case 'hop_depth':
      return t('home.orchestration.inbox.budgets.reason.hop_depth')
    case 'concurrent_children':
      return t('home.orchestration.inbox.budgets.reason.concurrent_children')
    case 'ping_pong':
      return t('home.orchestration.inbox.budgets.reason.ping_pong')
    case 'token_budget':
      return t('home.orchestration.inbox.budgets.reason.token_budget')
    case 'cost_budget':
      return t('home.orchestration.inbox.budgets.reason.cost_budget')
    default:
      return t('home.orchestration.inbox.budgets.reason.auto_turns')
  }
}

function isOptionSelected(itemId: string, option: string): boolean {
  return (selectedOptionsMap[itemId] ?? []).includes(option)
}

function toggleOption(item: HumanQuestionInboxItem, option: string): void {
  if (item.status !== 'pending') return
  const current = selectedOptionsMap[item.id] ?? []
  if (item.payload.multiple) {
    if (current.includes(option)) {
      selectedOptionsMap[item.id] = current.filter((entry) => entry !== option)
    } else {
      selectedOptionsMap[item.id] = [...current, option]
    }
    return
  }
  selectedOptionsMap[item.id] = current.includes(option) ? [] : [option]
}

function canSubmitQuestion(item: HumanQuestionInboxItem): boolean {
  if (item.status !== 'pending' || isSubmitting(item.id)) return false
  const selected = selectedOptionsMap[item.id] ?? []
  const text = (replyDraftMap[item.id] ?? '').trim()
  return selected.length > 0 || text.length > 0
}

function submitQuestion(item: HumanQuestionInboxItem): void {
  if (!canSubmitQuestion(item)) return
  const selectedOptions = selectedOptionsMap[item.id] ?? []
  const text = (replyDraftMap[item.id] ?? '').trim()
  emit('answer-question', {
    inboxItemId: item.id,
    ...(selectedOptions.length > 0 ? { selectedOptions: [...selectedOptions] } : {}),
    ...(text ? { text } : {})
  })
}

function handleWithdraw(item: HumanQuestionInboxItem): void {
  if (item.status !== 'pending' || isSubmitting(item.id)) return
  emit('withdraw-question', { inboxItemId: item.id })
}

function hasLivePermissionConfirmation(item: PermissionApprovalInboxItem): boolean {
  return (
    item.status === 'pending' &&
    typeof item.payload.confirmationId === 'string' &&
    item.payload.confirmationId.trim().length > 0
  )
}

function handleResolvePermission(item: PermissionApprovalInboxItem, approved: boolean): void {
  if (!hasLivePermissionConfirmation(item) || isSubmitting(item.id)) return
  emit('resolve-permission', {
    inboxItemId: item.id,
    approved
  })
}

function handleExtendBudget(item: BudgetEscalationInboxItem): void {
  if (item.status !== 'pending' || isSubmitting(item.id)) return
  emit('extend-budget', {
    runGroupId: item.payload.runGroupId,
    inboxItemId: item.id,
    additionalAutoTurns: 8
  })
}

function handleCancelBudgetTask(item: BudgetEscalationInboxItem): void {
  if (!item.taskId || isSubmitting(item.taskId)) return
  emit('cancel-task', {
    taskId: item.taskId,
    reason: 'Cancelled from Human Inbox budget escalation'
  })
}
</script>

<template>
  <TxDrawer
    v-model:visible="drawerVisible"
    direction="right"
    size="480px"
    :title="t('home.orchestration.inbox.title')"
    :close-label="t('home.orchestration.inbox.close')"
    :show-footer="false"
    data-testid="home-human-inbox-drawer"
  >
    <div class="HomeHumanInbox">
      <div class="HomeHumanInbox-Toolbar">
        <TxButton
          size="sm"
          variant="ghost"
          icon="i-ri-refresh-line"
          data-testid="inbox-refresh-btn"
          @click="emit('refresh')"
        >
          {{ t('home.orchestration.inbox.refresh') }}
        </TxButton>
      </div>

      <div
        v-if="error"
        class="HomeHumanInbox-Alert is-danger"
        role="alert"
        data-testid="inbox-error-banner"
      >
        <span class="i-ri-error-warning-line HomeHumanInbox-AlertIcon" aria-hidden="true" />
        <div class="HomeHumanInbox-AlertBody">
          <p class="HomeHumanInbox-AlertTitle">
            {{ t('home.orchestration.inbox.loadErrorTitle') }}
          </p>
          <p class="HomeHumanInbox-AlertText">{{ error }}</p>
        </div>
      </div>

      <div
        v-if="isShowingSkeleton"
        class="HomeHumanInbox-Skeleton"
        data-testid="inbox-loading-skeleton"
        aria-hidden="true"
      >
        <TxRowSkeleton :rows="3" leading description trailing separated />
      </div>

      <TxEmptyState
        v-else-if="totalItems === 0"
        preset="empty"
        size="sm"
        data-testid="inbox-empty-state"
        :title="t('home.orchestration.inbox.emptyTitle')"
        :description="t('home.orchestration.inbox.emptyDesc')"
      />

      <template v-else>
        <!-- Partition 1: High-Risk Permission Approvals (Host Confirmation Card only) -->
        <section
          v-if="permissionApprovals.length > 0"
          class="HomeHumanInbox-Section"
          data-testid="inbox-section-permissions"
          :aria-label="t('home.orchestration.inbox.permissions.title')"
        >
          <div class="HomeHumanInbox-SectionHead">
            <h3 class="HomeHumanInbox-SectionTitle">
              {{ t('home.orchestration.inbox.permissions.title') }}
            </h3>
            <TxTag
              size="sm"
              variant="soft"
              color="var(--tx-color-danger)"
              :label="String(permissionApprovals.length)"
            />
          </div>

          <p class="HomeHumanInbox-PolicyNote" role="note">
            <span class="i-ri-shield-keyhole-line HomeHumanInbox-AlertIcon" aria-hidden="true" />
            <span>{{ t('home.orchestration.inbox.permissions.notice') }}</span>
          </p>

          <ul class="HomeHumanInbox-List">
            <li
              v-for="item in permissionApprovals"
              :key="item.id"
              class="HomeHumanInbox-Item"
              :data-testid="`inbox-permission-card-${item.id}`"
            >
              <div class="HomeHumanInbox-ItemHead">
                <span class="HomeHumanInbox-ToolName">{{ item.payload.toolName }}</span>
                <TxStatusBadge
                  size="sm"
                  :status="riskMeta(item.payload.risk).tone"
                  :text="riskMeta(item.payload.risk).label"
                />
              </div>

              <p class="HomeHumanInbox-ItemCopy">{{ item.payload.summary }}</p>

              <p v-if="item.payload.workspaceRoot" class="HomeHumanInbox-MetaText">
                {{ t('home.orchestration.inbox.permissions.workspaceLabel') }}:
                {{ item.payload.workspaceRoot }}
              </p>

              <div class="HomeHumanInbox-ItemActions">
                <template v-if="hasLivePermissionConfirmation(item)">
                  <TxButton
                    size="sm"
                    variant="primary"
                    icon="i-ri-check-line"
                    :disabled="isSubmitting(item.id)"
                    :data-testid="`inbox-permission-approve-${item.id}`"
                    @click="handleResolvePermission(item, true)"
                  >
                    {{ t('home.orchestration.inbox.permissions.approve') }}
                  </TxButton>
                  <TxButton
                    size="sm"
                    variant="danger"
                    icon="i-ri-close-line"
                    :disabled="isSubmitting(item.id)"
                    :data-testid="`inbox-permission-reject-${item.id}`"
                    @click="handleResolvePermission(item, false)"
                  >
                    {{ t('home.orchestration.inbox.permissions.reject') }}
                  </TxButton>
                </template>
                <TxButton
                  v-else
                  size="sm"
                  variant="primary"
                  icon="i-ri-shield-check-line"
                  :data-testid="`inbox-permission-review-${item.id}`"
                  @click="emit('open-session', item.sessionId)"
                >
                  {{ t('home.orchestration.inbox.permissions.openHostCard') }}
                </TxButton>
                <TxButton
                  size="sm"
                  variant="ghost"
                  icon="i-ri-external-link-line"
                  :data-testid="`inbox-jump-session-${item.id}`"
                  @click="emit('open-session', item.sessionId)"
                >
                  {{ t('home.orchestration.inbox.jumpToSession') }}
                </TxButton>
              </div>
            </li>
          </ul>
        </section>

        <!-- Partition 2: Agent Questions (Clickable options + custom reply) -->
        <section
          v-if="humanQuestions.length > 0"
          class="HomeHumanInbox-Section"
          data-testid="inbox-section-questions"
          :aria-label="t('home.orchestration.inbox.questions.title')"
        >
          <div class="HomeHumanInbox-SectionHead">
            <h3 class="HomeHumanInbox-SectionTitle">
              {{ t('home.orchestration.inbox.questions.title') }}
            </h3>
            <TxTag
              size="sm"
              variant="soft"
              color="var(--tx-color-primary)"
              :label="String(humanQuestions.length)"
            />
          </div>

          <ul class="HomeHumanInbox-List">
            <li
              v-for="item in humanQuestions"
              :key="item.id"
              class="HomeHumanInbox-Item"
              :data-testid="`inbox-question-card-${item.id}`"
            >
              <div class="HomeHumanInbox-ItemHead">
                <div class="HomeHumanInbox-HeadTags">
                  <TxTag
                    v-if="item.payload.blocking"
                    size="sm"
                    variant="soft"
                    color="var(--tx-color-warning)"
                    :label="t('home.orchestration.inbox.questions.blockingBadge')"
                  />
                  <TxTag
                    v-if="item.status !== 'pending'"
                    size="sm"
                    variant="plain"
                    :label="t('home.orchestration.inbox.questions.resolvedBadge')"
                  />
                </div>
                <TxButton
                  size="sm"
                  variant="ghost"
                  icon="i-ri-external-link-line"
                  :data-testid="`inbox-jump-session-${item.id}`"
                  @click="emit('open-session', item.sessionId)"
                >
                  {{ t('home.orchestration.inbox.jumpToSession') }}
                </TxButton>
              </div>

              <p class="HomeHumanInbox-QuestionText">{{ item.payload.question }}</p>

              <template v-if="item.status === 'pending'">
                <div
                  v-if="item.payload.options && item.payload.options.length > 0"
                  class="HomeHumanInbox-OptionsBlock"
                >
                  <span class="HomeHumanInbox-MetaText">
                    {{
                      item.payload.multiple
                        ? t('home.orchestration.inbox.questions.multiSelectHint')
                        : t('home.orchestration.inbox.questions.singleSelectHint')
                    }}
                  </span>
                  <div
                    class="HomeHumanInbox-OptionList"
                    :role="item.payload.multiple ? 'group' : 'radiogroup'"
                  >
                    <button
                      v-for="(option, optionIndex) in item.payload.options"
                      :key="option"
                      class="HomeHumanInbox-OptionBtn"
                      :class="{ 'is-selected': isOptionSelected(item.id, option) }"
                      type="button"
                      :data-testid="`inbox-question-option-${item.id}-${optionIndex}`"
                      :aria-pressed="isOptionSelected(item.id, option)"
                      @click="toggleOption(item, option)"
                    >
                      <span
                        class="HomeHumanInbox-OptionIcon"
                        :class="
                          isOptionSelected(item.id, option)
                            ? item.payload.multiple
                              ? 'i-ri-checkbox-fill'
                              : 'i-ri-radio-button-fill'
                            : item.payload.multiple
                              ? 'i-ri-checkbox-blank-line'
                              : 'i-ri-checkbox-blank-circle-line'
                        "
                        aria-hidden="true"
                      />
                      <span>{{ option }}</span>
                    </button>
                  </div>
                </div>

                <TxInput
                  :model-value="replyDraftMap[item.id] ?? ''"
                  :placeholder="t('home.orchestration.inbox.questions.replyPlaceholder')"
                  :data-testid="`inbox-question-input-${item.id}`"
                  clearable
                  @update:model-value="replyDraftMap[item.id] = String($event)"
                />

                <div class="HomeHumanInbox-ItemActions">
                  <TxButton
                    size="sm"
                    variant="primary"
                    :disabled="!canSubmitQuestion(item)"
                    :loading="isSubmitting(item.id)"
                    :data-testid="`inbox-question-submit-${item.id}`"
                    @click="submitQuestion(item)"
                  >
                    {{ t('home.orchestration.inbox.questions.submit') }}
                  </TxButton>
                  <TxButton
                    size="sm"
                    variant="ghost"
                    :disabled="isSubmitting(item.id)"
                    :data-testid="`inbox-question-withdraw-${item.id}`"
                    @click="handleWithdraw(item)"
                  >
                    {{ t('home.orchestration.inbox.questions.withdraw') }}
                  </TxButton>
                </div>
              </template>
            </li>
          </ul>
        </section>

        <!-- Partition 3: Budget Escalations (Extend / Cancel) -->
        <section
          v-if="budgetEscalations.length > 0"
          class="HomeHumanInbox-Section"
          data-testid="inbox-section-budgets"
          :aria-label="t('home.orchestration.inbox.budgets.title')"
        >
          <div class="HomeHumanInbox-SectionHead">
            <h3 class="HomeHumanInbox-SectionTitle">
              {{ t('home.orchestration.inbox.budgets.title') }}
            </h3>
            <TxTag
              size="sm"
              variant="soft"
              color="var(--tx-color-warning)"
              :label="String(budgetEscalations.length)"
            />
          </div>

          <ul class="HomeHumanInbox-List">
            <li
              v-for="item in budgetEscalations"
              :key="item.id"
              class="HomeHumanInbox-Item"
              :data-testid="`inbox-budget-card-${item.id}`"
            >
              <div class="HomeHumanInbox-ItemHead">
                <span class="HomeHumanInbox-BudgetReason">
                  {{ budgetReasonLabel(item.payload.reason) }}
                </span>
                <TxTag
                  size="sm"
                  variant="soft"
                  color="var(--tx-color-warning)"
                  :label="
                    t('home.orchestration.inbox.budgets.usage', {
                      current: item.payload.currentCount,
                      limit: item.payload.limit
                    })
                  "
                />
              </div>

              <p class="HomeHumanInbox-ItemCopy">{{ item.payload.summary }}</p>

              <div class="HomeHumanInbox-ItemActions">
                <TxButton
                  v-if="item.status === 'pending'"
                  size="sm"
                  variant="primary"
                  :loading="isSubmitting(item.id)"
                  :data-testid="`inbox-budget-extend-${item.id}`"
                  @click="handleExtendBudget(item)"
                >
                  {{ t('home.orchestration.inbox.budgets.extend') }}
                </TxButton>
                <TxButton
                  v-if="item.status === 'pending' && item.taskId"
                  size="sm"
                  variant="danger"
                  :loading="isSubmitting(item.taskId)"
                  :data-testid="`inbox-budget-cancel-${item.id}`"
                  @click="handleCancelBudgetTask(item)"
                >
                  {{ t('home.orchestration.inbox.budgets.cancelTask') }}
                </TxButton>
                <TxButton
                  size="sm"
                  variant="ghost"
                  icon="i-ri-external-link-line"
                  :data-testid="`inbox-jump-session-${item.id}`"
                  @click="emit('open-session', item.sessionId)"
                >
                  {{ t('home.orchestration.inbox.jumpToSession') }}
                </TxButton>
              </div>
            </li>
          </ul>
        </section>

        <div v-if="hasMore" class="HomeHumanInbox-Footer">
          <TxButton
            size="sm"
            variant="ghost"
            :loading="loadingMore"
            :disabled="loading || loadingMore"
            data-testid="inbox-load-more-btn"
            @click="emit('load-more')"
          >
            {{
              loadingMore
                ? t('home.orchestration.inbox.loadingMore')
                : t('home.orchestration.inbox.loadMore')
            }}
          </TxButton>
        </div>
      </template>
    </div>
  </TxDrawer>
</template>

<style lang="scss" scoped>
.HomeHumanInbox {
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--tx-text-color-primary);
}

.HomeHumanInbox-Toolbar {
  display: flex;
  justify-content: flex-end;
}

.HomeHumanInbox-Footer {
  display: flex;
  justify-content: center;
  padding-top: 4px;
}

.HomeHumanInbox-Skeleton {
  display: flex;
  flex-direction: column;
}

.HomeHumanInbox-Alert {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  padding: 10px 12px;
  border-radius: 10px;

  &.is-danger {
    background: var(--tx-color-danger-light-9);
    color: color-mix(in srgb, var(--tx-color-danger) 55%, var(--tx-text-color-primary));
  }
}

.HomeHumanInbox-AlertIcon {
  display: inline-flex;
  flex: none;
  margin-top: 2px;
  font-size: 15px;
}

.HomeHumanInbox-AlertBody {
  flex: 1 1 auto;
  min-width: 0;
}

.HomeHumanInbox-AlertTitle {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
}

.HomeHumanInbox-AlertText {
  margin: 2px 0 0;
  color: var(--tx-text-color-regular);
  font-size: 12px;
  word-break: break-word;
}

.HomeHumanInbox-Section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.HomeHumanInbox-SectionHead {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
}

.HomeHumanInbox-SectionTitle {
  margin: 0;
  color: var(--tx-text-color-primary);
  font-size: 14px;
  font-weight: 600;
}

.HomeHumanInbox-PolicyNote {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  margin: 0;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--tx-color-danger-light-9);
  color: color-mix(in srgb, var(--tx-color-danger) 55%, var(--tx-text-color-primary));
  font-size: 12px;
  line-height: 1.45;
  text-wrap: pretty;
}

.HomeHumanInbox-List {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.HomeHumanInbox-Item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border-radius: 10px;
  background: var(--tx-bg-color);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
}

.HomeHumanInbox-ItemHead {
  display: flex;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  min-width: 0;
}

.HomeHumanInbox-HeadTags {
  display: inline-flex;
  gap: 6px;
  align-items: center;
}

.HomeHumanInbox-ToolName {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 13px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeHumanInbox-BudgetReason {
  color: var(--tx-text-color-primary);
  font-size: 13px;
  font-weight: 600;
}

.HomeHumanInbox-QuestionText,
.HomeHumanInbox-ItemCopy {
  margin: 0;
  color: var(--tx-text-color-regular);
  font-size: 13px;
  line-height: 1.5;
  text-wrap: pretty;
}

.HomeHumanInbox-MetaText {
  margin: 0;
  color: var(--tx-text-color-secondary);
  font-size: 12px;
  word-break: break-all;
}

.HomeHumanInbox-OptionsBlock {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.HomeHumanInbox-OptionList {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.HomeHumanInbox-OptionBtn {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  min-height: 30px;
  padding: 5px 10px;
  border: 0;
  border-radius: 8px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-regular);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  font-family: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;

  &:hover {
    background: var(--tx-fill-color);
    color: var(--tx-text-color-primary);
  }

  &.is-selected {
    background: var(--tx-color-primary-light-9);
    color: color-mix(in srgb, var(--tx-color-primary) 50%, var(--tx-text-color-primary));
    box-shadow: inset 0 0 0 1.5px var(--tx-color-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 1px;
  }
}

.HomeHumanInbox-OptionIcon {
  display: inline-flex;
  flex: none;
  font-size: 14px;
}

.HomeHumanInbox-ItemActions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
</style>
