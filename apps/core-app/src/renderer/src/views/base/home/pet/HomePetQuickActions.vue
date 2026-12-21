<script lang="ts" name="HomePetQuickActions" setup>
import type { MikoCompanionTelemetry } from '../../../../modules/miko/miko-telemetry-store'
import { TxBadge } from '@talex-touch/tuffex/badge'
import { TxButton } from '@talex-touch/tuffex/button'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * L068: Context-aware Miko Quick-Actions Popover built strictly with TuffEx primitives
 * and `--tx-*` semantic tokens. Full keyboard navigation (Tab/Esc/Enter) and zero hover
 * color transitions.
 */
const props = defineProps<{
  telemetry: MikoCompanionTelemetry
  voiceListening?: boolean
  nudgesMuted?: boolean
}>()

const emit = defineEmits<{
  (event: 'close'): void
  (event: 'open-inbox', itemId?: string): void
  (event: 'toggle-rail'): void
  (event: 'steer-active'): void
  (event: 'emergency-stop'): void
  (event: 'toggle-tuffer-pause', nextPaused: boolean): void
  (event: 'toggle-voice-ptt'): void
  (event: 'toggle-nudge-quiet'): void
  (event: 'play-game'): void
}>()

const { t } = useI18n()
const panelEl = ref<HTMLElement | null>(null)

const topInboxItems = computed(() => props.telemetry.pendingInboxPreview.slice(0, 2))
const hasInbox = computed(() => props.telemetry.pendingInboxCount > 0)
const hasWorkers = computed(() => props.telemetry.workingCount > 0)

function onDocumentKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}

onMounted(() => {
  window.addEventListener('keydown', onDocumentKeyDown)
  const firstBtn = panelEl.value?.querySelector('button') as HTMLButtonElement | null
  firstBtn?.focus()
})

onUnmounted(() => {
  window.removeEventListener('keydown', onDocumentKeyDown)
})
</script>

<template>
  <div
    ref="panelEl"
    class="HomePetQuickActions"
    role="dialog"
    aria-modal="false"
    data-testid="miko-quick-actions"
    :aria-label="t('home.pet.quickActions.title')"
  >
    <div class="HomePetQuickActions-Header">
      <span class="HomePetQuickActions-Title">{{ t('home.pet.quickActions.title') }}</span>
      <button
        type="button"
        class="HomePetQuickActions-Close"
        data-testid="miko-quick-actions-close"
        :aria-label="t('home.pet.quickActions.close')"
        @click="emit('close')"
      >
        <span class="i-ri-close-line" aria-hidden="true" />
      </button>
    </div>

    <!-- Section 1: Top 2 pending Human Inbox items when present -->
    <section
      v-if="hasInbox"
      class="HomePetQuickActions-Section"
      data-testid="miko-quick-actions-inbox"
    >
      <div class="HomePetQuickActions-SectionHead">
        <span>{{ t('home.pet.quickActions.inboxHeading') }}</span>
        <TxBadge variant="error" :value="telemetry.pendingInboxCount" />
      </div>
      <ul v-if="topInboxItems.length > 0" class="HomePetQuickActions-InboxList">
        <li v-for="item in topInboxItems" :key="item.id">
          <button
            type="button"
            class="HomePetQuickActions-InboxItem"
            @click="emit('open-inbox', item.id)"
          >
            <span class="HomePetQuickActions-InboxItemTitle">{{ item.title }}</span>
            <span v-if="item.sessionTitle" class="HomePetQuickActions-InboxItemMeta">
              {{ item.sessionTitle }}
            </span>
          </button>
        </li>
      </ul>
      <TxButton
        size="sm"
        variant="warning"
        icon="i-ri-inbox-2-line"
        data-testid="miko-action-open-inbox"
        @click="emit('open-inbox')"
      >
        {{ t('home.pet.quickActions.openInbox') }}
      </TxButton>
    </section>

    <!-- Section 2: Active workers orchestration controls -->
    <section
      v-if="hasWorkers"
      class="HomePetQuickActions-Section"
      data-testid="miko-quick-actions-workers"
    >
      <div class="HomePetQuickActions-SectionHead">
        <span>{{
          t('home.pet.quickActions.workersHeading', { count: telemetry.workingCount })
        }}</span>
      </div>
      <div class="HomePetQuickActions-Row">
        <TxButton
          size="sm"
          variant="ghost"
          icon="i-ri-node-tree"
          data-testid="miko-action-open-rail"
          @click="emit('toggle-rail')"
        >
          {{ t('home.pet.quickActions.openRail') }}
        </TxButton>
        <TxButton
          size="sm"
          variant="ghost"
          icon="i-ri-chat-forward-line"
          data-testid="miko-action-steer"
          @click="emit('steer-active')"
        >
          {{ t('home.pet.quickActions.steer') }}
        </TxButton>
        <TxButton
          size="sm"
          variant="danger"
          icon="i-ri-stop-circle-line"
          data-testid="miko-action-stop"
          @click="emit('emergency-stop')"
        >
          {{ t('home.pet.quickActions.emergencyStop') }}
        </TxButton>
      </div>
    </section>

    <!-- Section 3: Tuffer IM dispatch control (when connected) -->
    <section
      v-if="telemetry.tufferConnected"
      class="HomePetQuickActions-Section"
      data-testid="miko-quick-actions-tuffer"
    >
      <TxButton
        size="sm"
        :variant="telemetry.tufferPaused ? 'primary' : 'ghost'"
        :icon="telemetry.tufferPaused ? 'i-ri-play-line' : 'i-ri-pause-line'"
        data-testid="miko-action-tuffer-pause"
        @click="emit('toggle-tuffer-pause', !telemetry.tufferPaused)"
      >
        {{
          telemetry.tufferPaused
            ? t('home.pet.quickActions.resumeIm')
            : t('home.pet.quickActions.pauseIm')
        }}
      </TxButton>
    </section>

    <!-- Section 4: Voice PTT, Nudge quiet, and Mini-games -->
    <section class="HomePetQuickActions-Section HomePetQuickActions-Footer">
      <TxButton
        size="sm"
        :variant="voiceListening ? 'primary' : 'ghost'"
        icon="i-ri-mic-line"
        data-testid="miko-action-voice"
        @click="emit('toggle-voice-ptt')"
      >
        {{
          voiceListening
            ? t('home.pet.quickActions.stopVoice')
            : t('home.pet.quickActions.talkToMiko')
        }}
      </TxButton>
      <TxButton
        size="sm"
        variant="ghost"
        :icon="nudgesMuted ? 'i-ri-notification-off-line' : 'i-ri-notification-3-line'"
        data-testid="miko-action-quiet"
        @click="emit('toggle-nudge-quiet')"
      >
        {{
          nudgesMuted
            ? t('home.pet.quickActions.unmuteNudges')
            : t('home.pet.quickActions.quietNudges')
        }}
      </TxButton>
      <TxButton
        size="sm"
        variant="ghost"
        icon="i-ri-gamepad-line"
        data-testid="miko-action-play"
        @click="emit('play-game')"
      >
        {{ t('home.pet.quickActions.playGame') }}
      </TxButton>
    </section>
  </div>
</template>

<style lang="scss" scoped>
.HomePetQuickActions {
  position: absolute;
  right: 16px;
  bottom: 72px;
  z-index: 20;
  width: 280px;
  max-width: calc(100vw - 32px);
  padding: 10px 12px;
  border-radius: 12px;
  background: var(--tx-bg-color-overlay);
  color: var(--tx-text-color-primary);
  box-shadow:
    inset 0 0 0 1px var(--tx-border-color-lighter),
    0 12px 28px rgba(0, 0, 0, 0.16);
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.HomePetQuickActions-Header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.HomePetQuickActions-Title {
  font-size: 13px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.HomePetQuickActions-Close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--tx-text-color-secondary);
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 2px;
  }
}

.HomePetQuickActions-Section {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--tx-border-color-lighter);
}

.HomePetQuickActions-SectionHead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.HomePetQuickActions-InboxList {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.HomePetQuickActions-InboxItem {
  width: 100%;
  text-align: left;
  padding: 6px 8px;
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 8px;
  background: var(--tx-bg-color-page);
  color: var(--tx-text-color-primary);
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: 2px;
  }
}

.HomePetQuickActions-InboxItemTitle {
  font-size: 12px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomePetQuickActions-InboxItemMeta {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.HomePetQuickActions-Row,
.HomePetQuickActions-Footer {
  display: flex;
  flex-wrap: wrap;
  flex-direction: row;
  gap: 6px;
}
</style>
