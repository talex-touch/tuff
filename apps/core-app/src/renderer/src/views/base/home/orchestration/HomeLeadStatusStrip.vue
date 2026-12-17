<script lang="ts" name="HomeLeadStatusStrip" setup>
import type { MikoState } from '@talex-touch/tuffex-ai/miko'
import { TxMiko } from '@talex-touch/tuffex-ai/miko'
import { TxBadge } from '@talex-touch/tuffex/badge'
import { TxButton } from '@talex-touch/tuffex/button'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * Compact Lead Tuffer (Miko) status strip mounted in Home when `betaFeatures.sessionOrchestration`
 * is enabled: shows Lead vs Direct mode, active sub-session counters, quick toggle for the
 * Session & Board Rail, and the Human Inbox button with unread badge.
 */
const props = withDefaults(
  defineProps<{
    isDirectExecutor?: boolean
    executorLabel?: string
    workingCount?: number
    waitingHumanCount?: number
    totalSessionCount?: number
    pendingInboxCount?: number
    railOpen?: boolean
    inboxOpen?: boolean
    parentSession?: { sessionId: string; title: string } | null
  }>(),
  {
    isDirectExecutor: false,
    executorLabel: '',
    workingCount: 0,
    waitingHumanCount: 0,
    totalSessionCount: 0,
    pendingInboxCount: 0,
    railOpen: false,
    inboxOpen: false,
    parentSession: null
  }
)

const emit = defineEmits<{
  (event: 'toggle-rail'): void
  (event: 'open-inbox'): void
  (event: 'open-parent', sessionId: string): void
}>()

const { t } = useI18n()

const mikoState = computed<MikoState>(() => {
  if (props.workingCount > 0) return 'working'
  if (props.waitingHumanCount > 0 || props.pendingInboxCount > 0) return 'thinking'
  return 'idle'
})

const modeLabel = computed(() =>
  props.isDirectExecutor
    ? t('home.orchestration.lead.modeDirect')
    : t('home.orchestration.lead.modeOrchestrator')
)

const hasActiveCounts = computed(() => props.workingCount > 0 || props.waitingHumanCount > 0)

const inboxAriaLabel = computed(() =>
  props.pendingInboxCount > 0
    ? t('home.orchestration.lead.inboxUnreadAria', { count: props.pendingInboxCount })
    : t('home.orchestration.lead.openInbox')
)
</script>

<template>
  <div
    class="HomeLeadStatusStrip"
    role="region"
    data-testid="home-lead-status-strip"
    :aria-label="t('home.orchestration.lead.label')"
  >
    <div class="HomeLeadStatusStrip-Identity">
      <button
        v-if="parentSession"
        class="HomeLeadStatusStrip-ParentBack"
        type="button"
        data-testid="lead-parent-breadcrumb"
        :title="t('home.orchestration.lead.backToParent', { title: parentSession.title })"
        @click="emit('open-parent', parentSession.sessionId)"
      >
        <span class="i-ri-arrow-left-line HomeLeadStatusStrip-Icon" aria-hidden="true" />
        <span class="HomeLeadStatusStrip-ParentTitle">{{ parentSession.title }}</span>
      </button>
      <span class="HomeLeadStatusStrip-Miko" aria-hidden="true">
        <TxMiko :size="18" :state="mikoState" :interactive="false" :random="false" />
      </span>
      <span class="HomeLeadStatusStrip-Mode" data-testid="lead-mode-indicator">
        {{ modeLabel }}
      </span>
      <span v-if="executorLabel" class="HomeLeadStatusStrip-Executor">
        {{ executorLabel }}
      </span>
    </div>

    <div class="HomeLeadStatusStrip-Counts" role="status" aria-live="polite">
      <span
        v-if="workingCount > 0"
        class="HomeLeadStatusStrip-Pill is-working"
        data-testid="lead-working-pill"
      >
        <span class="i-ri-loader-4-line HomeLeadStatusStrip-Icon" aria-hidden="true" />
        <span>{{ t('home.orchestration.lead.workingCount', { count: workingCount }) }}</span>
      </span>
      <span
        v-if="waitingHumanCount > 0"
        class="HomeLeadStatusStrip-Pill is-waiting"
        data-testid="lead-waiting-pill"
      >
        <span class="i-ri-time-line HomeLeadStatusStrip-Icon" aria-hidden="true" />
        <span>{{ t('home.orchestration.lead.waitingCount', { count: waitingHumanCount }) }}</span>
      </span>
      <span v-if="!hasActiveCounts" class="HomeLeadStatusStrip-IdleText">
        {{ t('home.orchestration.lead.idleSummary') }}
      </span>
    </div>

    <div class="HomeLeadStatusStrip-Actions">
      <TxButton
        size="sm"
        :variant="railOpen ? 'primary' : 'ghost'"
        icon="i-ri-node-tree"
        data-testid="orchestration-rail-toggle"
        :aria-pressed="railOpen"
        @click="emit('toggle-rail')"
      >
        <span>{{ t('home.orchestration.lead.toggleRail') }}</span>
        <span v-if="totalSessionCount > 0" class="HomeLeadStatusStrip-ActionCount">
          {{ totalSessionCount }}
        </span>
      </TxButton>

      <TxButton
        size="sm"
        :variant="pendingInboxCount > 0 || inboxOpen ? 'warning' : 'ghost'"
        icon="i-ri-inbox-2-line"
        data-testid="orchestration-inbox-toggle"
        :aria-pressed="inboxOpen"
        :aria-label="inboxAriaLabel"
        @click="emit('open-inbox')"
      >
        <span>{{ t('home.orchestration.lead.openInbox') }}</span>
        <TxBadge
          v-if="pendingInboxCount > 0"
          class="HomeLeadStatusStrip-InboxBadge"
          data-testid="orchestration-inbox-badge"
          variant="error"
          :value="pendingInboxCount"
        />
      </TxButton>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.HomeLeadStatusStrip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  align-items: center;
  justify-content: space-between;
  width: var(--home-chat-lane-width, 100%);
  max-width: 100%;
  min-width: 0;
  padding: 6px 12px;
  border-radius: 12px;
  background: var(--tx-bg-color-overlay);
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  box-sizing: border-box;
  pointer-events: auto;
}

.HomeLeadStatusStrip-Identity {
  display: inline-flex;
  flex: none;
  gap: 6px;
  align-items: center;
  min-width: 0;
}

.HomeLeadStatusStrip-ParentBack {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 180px;
  height: 22px;
  padding: 0 8px;
  border: none;
  border-radius: 6px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-regular);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;

  &:hover {
    background: var(--tx-fill-color);
    color: var(--tx-text-color-primary);
  }
}

.HomeLeadStatusStrip-ParentTitle {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeLeadStatusStrip-Miko {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
}

.HomeLeadStatusStrip-Mode {
  color: var(--tx-text-color-primary);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
  white-space: nowrap;
}

.HomeLeadStatusStrip-Executor {
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-regular);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.2;
  white-space: nowrap;
}

.HomeLeadStatusStrip-Counts {
  display: inline-flex;
  flex: 1 1 auto;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  min-width: 0;
}

.HomeLeadStatusStrip-Pill {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  height: 22px;
  padding: 0 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1;
  white-space: nowrap;

  &.is-working {
    background: var(--tx-color-primary-light-9);
    color: color-mix(in srgb, var(--tx-color-primary) 50%, var(--tx-text-color-primary));
  }

  &.is-waiting {
    background: var(--tx-color-warning-light-9);
    color: color-mix(in srgb, var(--tx-color-warning) 45%, var(--tx-text-color-primary));
  }
}

.HomeLeadStatusStrip-Icon {
  display: inline-flex;
  flex: none;
  font-size: 12px;
}

.HomeLeadStatusStrip-IdleText {
  color: var(--tx-text-color-secondary);
  font-size: 12px;
  line-height: 1.3;
  white-space: nowrap;
}

.HomeLeadStatusStrip-Actions {
  display: inline-flex;
  flex: none;
  gap: 6px;
  align-items: center;
}

.HomeLeadStatusStrip-ActionCount {
  margin-left: 4px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--tx-fill-color);
  color: var(--tx-text-color-regular);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.5;
}

.HomeLeadStatusStrip-InboxBadge {
  margin-left: 4px;
}
</style>
