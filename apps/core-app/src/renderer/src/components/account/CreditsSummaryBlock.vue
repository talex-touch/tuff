<script setup lang="ts">
import { TxButton } from '@talex-touch/tuffex/button'
import { TxProgressBar } from '@talex-touch/tuffex/progress-bar'
import { TxSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { computed, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingChip from '~/components/settings/SettingChip.vue'
import TuffGroupBlock from '~/components/tuff/TuffGroupBlock.vue'
import { useCreditsSummary } from '~/modules/nexus/credits-summary'

withDefaults(
  defineProps<{
    context?: 'settings' | 'intelligence'
  }>(),
  {
    context: 'settings'
  }
)

const { t, locale } = useI18n()
const credits = useCreditsSummary()

const title = computed(() => t('creditsSummary.title'))
const description = computed(() => t('creditsSummary.description'))
const notice = computed(() => t('creditsSummary.notice'))

const isInitialLoading = computed(
  () =>
    credits.isLoggedIn.value &&
    credits.loading.value &&
    !credits.summary.value &&
    !credits.error.value
)

const showInitialSkeleton = useDeferredLoading(isInitialLoading)

const usedPercent = computed(() => {
  const quota = credits.personalQuota.value
  if (!Number.isFinite(quota) || quota <= 0) return 0
  return Math.min(100, Math.max(0, (credits.personalUsed.value / quota) * 100))
})

const usedPercentLabel = computed(() => {
  const formatted = new Intl.NumberFormat(locale?.value, {
    maximumFractionDigits: 1
  }).format(usedPercent.value)
  return `${formatted}%`
})

const usageBarStatus = computed<'warning' | 'error' | ''>(() => {
  if (usedPercent.value >= 98) return 'error'
  if (usedPercent.value >= 85) return 'warning'
  return ''
})

const teamUsedPercent = computed(() => {
  const quota = credits.teamQuota.value
  if (!Number.isFinite(quota) || quota <= 0) return 0
  return Math.min(100, Math.max(0, (credits.teamUsed.value / quota) * 100))
})

const teamName = computed(() => credits.summary.value?.teamContext?.name?.trim() || '')

function formatCredits(value: number): string {
  if (!Number.isFinite(value)) {
    return '0'
  }
  return new Intl.NumberFormat(locale?.value, { maximumFractionDigits: 2 }).format(value)
}

function refreshCredits() {
  lastRefreshAt = Date.now()
  void credits.refresh()
}

/**
 * The balance is only ever read when this block is mounted, so a user who spent
 * credits and then opens settings would otherwise be shown the number they left
 * behind. Refocusing the window re-reads it, throttled so alt-tabbing cannot turn
 * into a request loop.
 */
const FOCUS_REFRESH_MIN_INTERVAL_MS = 30_000
let lastRefreshAt = 0

function refreshCreditsOnFocus(): void {
  if (!credits.isLoggedIn.value) return
  if (Date.now() - lastRefreshAt < FOCUS_REFRESH_MIN_INTERVAL_MS) return
  refreshCredits()
}

onMounted(() => {
  window.addEventListener('focus', refreshCreditsOnFocus)
})
onUnmounted(() => {
  window.removeEventListener('focus', refreshCreditsOnFocus)
})
</script>

<template>
  <TuffGroupBlock
    :name="title"
    :description="description"
    default-icon="i-carbon-currency-dollar"
    active-icon="i-carbon-currency-dollar"
    memory-name="credits-summary"
  >
    <div v-if="!credits.isLoggedIn.value" class="credits-state">
      <div class="credits-state__icon" aria-hidden="true">
        <span class="i-carbon-login" />
      </div>
      <div class="credits-state__body">
        <p class="credits-state__title">{{ t('creditsSummary.loginTitle') }}</p>
        <p class="credits-state__desc">{{ t('creditsSummary.errorSignInRequired') }}</p>
      </div>
    </div>

    <div
      v-else-if="credits.error.value && !credits.summary.value"
      class="credits-state credits-state--error"
      role="alert"
    >
      <div class="credits-state__icon credits-state__icon--danger" aria-hidden="true">
        <span class="i-carbon-warning" />
      </div>
      <div class="credits-state__body">
        <p class="credits-state__title">{{ t('creditsSummary.errorTitle') }}</p>
        <p class="credits-state__desc">{{ credits.error.value }}</p>
      </div>
      <div class="credits-actions">
        <TxButton
          variant="flat"
          size="sm"
          type="primary"
          :loading="credits.loading.value"
          @click.stop="refreshCredits"
        >
          <span v-if="!credits.loading.value" class="i-carbon-renew" />
          <span>{{ t('creditsSummary.retry') }}</span>
        </TxButton>
        <TxButton variant="flat" size="sm" @click.stop="credits.openCreditsDashboard">
          <span class="i-carbon-launch" />
          <span>{{ t('creditsSummary.openDashboard') }}</span>
        </TxButton>
      </div>
    </div>

    <div v-else-if="isInitialLoading" class="credits-panel" aria-busy="true">
      <div class="credits-hero" aria-hidden="true">
        <div class="credits-hero__main">
          <div class="credits-hero__eyebrow">
            <TxSkeleton v-if="showInitialSkeleton" width="72px" height="16px" />
            <span v-else class="credits-placeholder credits-placeholder--eyebrow" />
            <TxSkeleton v-if="showInitialSkeleton" width="92px" height="20px" />
            <span v-else class="credits-placeholder credits-placeholder--chip" />
          </div>
          <div class="credits-hero__figure">
            <TxSkeleton v-if="showInitialSkeleton" width="156px" height="32px" />
            <span v-else class="credits-placeholder credits-placeholder--figure" />
          </div>
        </div>
        <div class="credits-actions">
          <TxSkeleton v-if="showInitialSkeleton" width="68px" height="28px" />
          <span v-else class="credits-placeholder credits-placeholder--btn" />
          <TxSkeleton v-if="showInitialSkeleton" width="96px" height="28px" />
          <span v-else class="credits-placeholder credits-placeholder--btn-lg" />
        </div>
      </div>
      <div class="credits-usage" aria-hidden="true">
        <TxSkeleton v-if="showInitialSkeleton" width="100%" height="6px" />
        <span v-else class="credits-placeholder credits-placeholder--bar" />
        <div class="credits-usage__meta">
          <TxSkeleton v-if="showInitialSkeleton" width="128px" height="16px" />
          <span v-else class="credits-placeholder credits-placeholder--meta" />
          <TxSkeleton v-if="showInitialSkeleton" width="112px" height="16px" />
          <span v-else class="credits-placeholder credits-placeholder--meta-sm" />
        </div>
      </div>
    </div>

    <div v-else-if="credits.summary.value" class="credits-panel">
      <div v-if="credits.error.value" class="credits-inline-error" role="alert">
        <span class="i-carbon-warning" aria-hidden="true" />
        <span class="credits-inline-error__text">{{ credits.error.value }}</span>
      </div>

      <div class="credits-hero">
        <div class="credits-hero__main">
          <div class="credits-hero__eyebrow">
            <span class="credits-hero__label">{{ t('creditsSummary.personalRemaining') }}</span>
            <SettingChip v-if="credits.summary.value.month" mono>
              {{ t('creditsSummary.month', { month: credits.summary.value.month }) }}
            </SettingChip>
          </div>
          <div class="credits-hero__figure">
            <strong class="credits-hero__remaining">
              {{ formatCredits(credits.personalRemaining.value) }}
            </strong>
            <span class="credits-hero__quota">
              / {{ formatCredits(credits.personalQuota.value) }}
            </span>
          </div>
        </div>

        <div class="credits-actions">
          <TxButton
            variant="flat"
            size="sm"
            :loading="credits.loading.value"
            @click.stop="refreshCredits"
          >
            <span v-if="!credits.loading.value" class="i-carbon-renew" />
            <span>{{ t('creditsSummary.refresh') }}</span>
          </TxButton>
          <TxButton
            variant="flat"
            size="sm"
            type="primary"
            @click.stop="credits.openCreditsDashboard"
          >
            <span class="i-carbon-launch" />
            <span>{{ t('creditsSummary.openDashboard') }}</span>
          </TxButton>
        </div>
      </div>

      <div class="credits-usage">
        <TxProgressBar
          :percentage="usedPercent"
          :status="usageBarStatus"
          :aria-label="t('creditsSummary.personalUsed')"
          height="6px"
        />
        <div class="credits-usage__meta">
          <span class="credits-usage__item">
            <span>{{ t('creditsSummary.personalUsed') }}</span>
            <strong class="credits-num">{{ formatCredits(credits.personalUsed.value) }}</strong>
            <span class="credits-usage__pct">({{ usedPercentLabel }})</span>
          </span>
          <span class="credits-usage__item">
            <span>{{ t('creditsSummary.personalQuota') }}</span>
            <strong class="credits-num">{{ formatCredits(credits.personalQuota.value) }}</strong>
          </span>
        </div>
      </div>

      <div v-if="credits.hasTeamPool.value" class="credits-team">
        <div class="credits-team__row">
          <div class="credits-team__info">
            <span class="credits-team__icon i-carbon-group" aria-hidden="true" />
            <div class="credits-team__text">
              <span class="credits-team__label">{{ t('creditsSummary.teamRemaining') }}</span>
              <span v-if="teamName" class="credits-team__name">{{ teamName }}</span>
            </div>
          </div>
          <div class="credits-team__numbers">
            <strong class="credits-team__remaining credits-num">
              {{ formatCredits(credits.teamRemaining.value) }}
            </strong>
            <span v-if="credits.teamQuota.value > 0" class="credits-team__quota credits-num">
              / {{ formatCredits(credits.teamQuota.value) }}
            </span>
          </div>
        </div>
        <TxProgressBar
          v-if="credits.teamQuota.value > 0"
          :percentage="teamUsedPercent"
          :aria-label="t('creditsSummary.teamUsed')"
          height="4px"
        />
      </div>
    </div>

    <div v-else class="credits-state">
      <div class="credits-state__icon" aria-hidden="true">
        <span class="i-carbon-meter" />
      </div>
      <div class="credits-state__body">
        <p class="credits-state__title">{{ title }}</p>
        <p class="credits-state__desc">{{ t('creditsSummary.empty') }}</p>
      </div>
      <div class="credits-actions">
        <TxButton
          variant="flat"
          size="sm"
          :loading="credits.loading.value"
          @click.stop="refreshCredits"
        >
          <span v-if="!credits.loading.value" class="i-carbon-renew" />
          <span>{{ t('creditsSummary.refresh') }}</span>
        </TxButton>
        <TxButton
          variant="flat"
          size="sm"
          type="primary"
          @click.stop="credits.openCreditsDashboard"
        >
          <span class="i-carbon-launch" />
          <span>{{ t('creditsSummary.openDashboard') }}</span>
        </TxButton>
      </div>
    </div>

    <div v-if="context === 'intelligence'" class="credits-notice">
      <span class="credits-notice__icon i-carbon-information" aria-hidden="true" />
      <div class="credits-notice__body">
        <p class="credits-notice__title">{{ t('creditsSummary.billingNoticeTitle') }}</p>
        <p class="credits-notice__text">{{ notice }}</p>
      </div>
    </div>
  </TuffGroupBlock>
</template>

<style scoped lang="scss">
.credits-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
}

.credits-hero {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px 16px;
}

.credits-hero__main {
  display: flex;
  flex: 1 1 240px;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.credits-hero__eyebrow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.credits-hero__label {
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  font-weight: 500;
}

.credits-hero__figure {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  font-variant-numeric: tabular-nums;
}

.credits-hero__remaining {
  color: var(--shell-text-primary);
  font-size: 28px;
  font-weight: 600;
  line-height: 1.15;
  letter-spacing: -0.02em;
}

.credits-hero__quota {
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-md);
  font-weight: 500;
}

.credits-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-shrink: 0;
}

.credits-usage {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.credits-usage__meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 16px;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
}

.credits-usage__item {
  display: inline-flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

.credits-num {
  color: var(--shell-text-primary);
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}

.credits-usage__pct {
  color: var(--shell-text-muted);
  font-variant-numeric: tabular-nums;
}

.credits-team {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px solid var(--shell-border);
}

.credits-team__row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
}

.credits-team__info {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.credits-team__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-size: 15px;
  flex-shrink: 0;
}

.credits-team__text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.credits-team__label {
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-body);
  font-weight: 500;
}

.credits-team__name {
  overflow: hidden;
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-caption);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.credits-team__numbers {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
}

.credits-team__remaining {
  font-size: 16px;
  font-weight: 600;
}

.credits-team__quota {
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-sm);
  font-weight: 400;
}

.credits-inline-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--shell-danger-border);
  border-radius: var(--shell-radius-sm);
  background: var(--shell-danger-soft);
  color: var(--shell-danger);
  font-size: var(--shell-fs-sm);
}

.credits-inline-error__text {
  min-width: 0;
  overflow-wrap: anywhere;
}

.credits-state {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 14px;
  padding: 14px 16px;
}

.credits-state__icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-size: 17px;
  flex-shrink: 0;
}

.credits-state__icon--danger {
  background: var(--shell-danger-soft);
  color: var(--shell-danger);
}

.credits-state__body {
  display: flex;
  flex: 1 1 200px;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.credits-state__title {
  margin: 0;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  font-weight: 500;
}

.credits-state__desc {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.credits-notice {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 12px 16px;
  border-top: 1px solid var(--shell-border);
  background: var(--shell-surface);
}

.credits-notice__icon {
  margin-top: 2px;
  color: var(--shell-text-muted);
  font-size: 15px;
  flex-shrink: 0;
}

.credits-notice__body {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.credits-notice__title {
  margin: 0;
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-sm);
  font-weight: 500;
}

.credits-notice__text {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.5;
  text-wrap: pretty;
}

.credits-placeholder {
  display: inline-block;
  flex-shrink: 0;
  visibility: hidden;
}

.credits-placeholder--eyebrow {
  width: 72px;
  height: 16px;
}

.credits-placeholder--chip {
  width: 92px;
  height: 20px;
}

.credits-placeholder--figure {
  width: 156px;
  height: 32px;
}

.credits-placeholder--btn {
  width: 68px;
  height: 28px;
}

.credits-placeholder--btn-lg {
  width: 96px;
  height: 28px;
}

.credits-placeholder--bar {
  display: block;
  width: 100%;
  height: 6px;
}

.credits-placeholder--meta {
  width: 128px;
  height: 16px;
}

.credits-placeholder--meta-sm {
  width: 112px;
  height: 16px;
}
</style>
