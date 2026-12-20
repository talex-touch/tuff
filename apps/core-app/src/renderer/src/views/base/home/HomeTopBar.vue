<script lang="ts" name="HomeTopBar" setup>
import type { TxAiTurnMetrics } from '@talex-touch/intelligence-uikit'
import { useI18n } from 'vue-i18n'
import MetaHintBadge from '~/components/shell/MetaHintBadge.vue'
import ShellAccountAvatar from '~/components/shell/ShellAccountAvatar.vue'
import { vTdsLiveAnimation } from '~/modules/style/live-animation-clock'
import HomeSessionMetricsMenu from './HomeSessionMetricsMenu.vue'
import HomeWorkspaceContextMenu from './HomeWorkspaceContextMenu.vue'

/**
 * The conversation top bar, from artboards `JVvAr` / `lbZ9a` (untitled) and `LI40e` / `zdhVu`
 * (titled). Present at 52px on every home state, over the conversation column only — the right
 * panel runs the full height beside it with a header of the same height. The two are the main
 * area's only drag handles, since the shell's window chrome lives inside the sidebar.
 */
const props = defineProps<{
  /** Conversation title. Absent until the conversation has one, which selects the pill form below. */
  title?: string
  /** Whether the right panel is open, so the toggle can describe what it will do. */
  panelOpen?: boolean
  /** Aggregated session-level turn metrics for Icon 2. */
  sessionMetrics?: TxAiTurnMetrics
  /** Metadata of the last settled turn (with localized reasoning) for Icon 2. */
  lastTurnMetrics?: TxAiTurnMetrics
  messageCount: number
  conversationId?: string | null
  projectName?: string
  projectPath?: string
  /** Effective workspace cwd (falls back to projectPath when absent). */
  workspaceCwd?: string
  contextOccupancyTokens?: number
  contextWindowTokens?: number
  contextShare?: number | null
  runtimeLabel?: string
  modelLabel?: string
  /** The thread has history and Main is idle: it can be branched whole. */
  canBranch?: boolean
  branching?: boolean
}>()

defineEmits<{
  (event: 'toggle-panel'): void
  (event: 'branch'): void
}>()

const { t } = useI18n()
</script>

<template>
  <div class="HomeTopBar">
    <div class="HomeTopBar-Left">
      <div v-if="props.projectName" class="HomeTopBar-ProjectSlot" :title="props.projectPath">
        <span class="HomeTopBar-ProjectPill">
          <span class="i-ri-folder-2-line HomeTopBar-ProjectIcon" />
          <span class="HomeTopBar-ProjectLabel">{{ props.projectName }}</span>
        </span>
      </div>
      <!--
        The title takes over the prominent 13/500 slot, which is why the pill demotes itself to a
        filled 11px chip beside it: two elements at the same weight would read as two titles.
      -->
      <h1 v-if="props.title" class="HomeTopBar-Title" :title="props.title">
        {{ props.title }}
      </h1>
      <div v-if="$slots['left-extra']" class="HomeTopBar-LeftExtra">
        <slot name="left-extra" />
      </div>
    </div>

    <div class="HomeTopBar-Actions">
      <div v-if="$slots['actions-lead']" class="HomeTopBar-ActionsLead">
        <slot name="actions-lead" />
      </div>
      <!-- Branches the whole thread into a new conversation (Main's fork); shown only when there
           is a settled history to branch. -->
      <button
        v-if="props.canBranch || props.branching"
        class="HomeTopBar-IconBtn"
        type="button"
        :disabled="props.branching || undefined"
        :aria-busy="props.branching || undefined"
        :aria-label="t('home.workspace.fork.conversation')"
        :title="t('home.workspace.fork.conversation')"
        @click="$emit('branch')"
      >
        <span
          v-tds-live-animation="props.branching ? 'spin' : false"
          :class="props.branching ? 'i-ri-loader-4-line HomeTopBar-Spin' : 'i-ri-git-branch-line'"
        />
      </button>
      <!-- The bar is a drag region; the dual icon triggers and panels must stay clickable. -->
      <div class="HomeTopBar-MenuSlot">
        <HomeWorkspaceContextMenu
          :cwd="props.workspaceCwd || props.projectPath"
          :conversation-id="props.conversationId"
          :project-name="props.projectName"
          :context-occupancy-tokens="props.contextOccupancyTokens"
          :context-window-tokens="props.contextWindowTokens"
          :context-share="props.contextShare"
          :runtime-label="props.runtimeLabel"
          :model-label="props.modelLabel"
        >
          <template #trigger="{ open }">
            <button
              class="HomeTopBar-IconBtn"
              :class="{ 'is-active': open }"
              type="button"
              aria-haspopup="menu"
              :aria-expanded="open"
              :aria-label="t('home.header.workspaceContext.trigger')"
              :title="t('home.header.workspaceContext.trigger')"
              data-testid="topbar-workspace-context-btn"
            >
              <span class="i-ri-article-line" aria-hidden="true" />
            </button>
          </template>
        </HomeWorkspaceContextMenu>
      </div>
      <div class="HomeTopBar-MenuSlot">
        <HomeSessionMetricsMenu
          :session-metrics="props.sessionMetrics"
          :last-turn-metrics="props.lastTurnMetrics"
          :message-count="props.messageCount"
          :runtime-label="props.runtimeLabel"
          :model-label="props.modelLabel"
        >
          <template #trigger="{ open }">
            <button
              class="HomeTopBar-IconBtn"
              :class="{ 'is-active': open }"
              type="button"
              aria-haspopup="menu"
              :aria-expanded="open"
              :aria-label="t('home.header.sessionMetrics.trigger')"
              :title="t('home.header.sessionMetrics.trigger')"
              data-testid="topbar-session-metrics-btn"
            >
              <span class="i-ri-bar-chart-box-line" aria-hidden="true" />
            </button>
          </template>
        </HomeSessionMetricsMenu>
      </div>
      <!-- The unified Tuff account / Chrome profiles entry. It closes itself when Home deactivates. -->
      <ShellAccountAvatar />
      <!-- Last, so it sits against the panel it opens: the panel runs the full height beside this
           bar, and its tabs start just past the toggle. -->
      <button
        class="HomeTopBar-IconBtn"
        type="button"
        :aria-pressed="Boolean(props.panelOpen)"
        :aria-label="props.panelOpen ? t('home.closePanel') : t('home.openPanel')"
        :title="props.panelOpen ? t('home.closePanel') : t('home.openPanel')"
        @click="$emit('toggle-panel')"
      >
        <!-- Remix has no `panel-right-open`; `layout-right` is its equivalent right-panel glyph. -->
        <span class="i-ri-layout-right-line" />
        <!-- Inside the button, not beside it: an absolutely positioned chip anchors to its
             parent, so a sibling would hang off whatever positioned ancestor is further up. -->
        <MetaHintBadge command="toggle-panel" placement="below" />
      </button>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.HomeTopBar {
  position: relative;
  z-index: var(--home-z-topbar, 6);
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  height: 52px;
  padding: 0 20px;
  box-sizing: border-box;
  /**
   * A drag handle, with the right panel's header beside it. `ShellChromeBar` covers the sidebar
   * column, so without this the whole right side of the window — most of its width — cannot be
   * dragged.
   */
  -webkit-app-region: drag;
}

.HomeTopBar-Left {
  display: flex;
  gap: 10px;
  align-items: center;
  min-width: 0;
}

.HomeTopBar-Title {
  margin: 0;
  overflow: hidden;
  color: var(--shell-text-primary);
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--shell-fs-body);
  font-weight: 500;
}

.HomeTopBar-ProjectSlot,
.HomeTopBar-LeftExtra,
.HomeTopBar-ActionsLead {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  -webkit-app-region: no-drag;
}

.HomeTopBar-ProjectPill {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  padding: 3px 8px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  font-weight: 500;
}

.HomeTopBar-ProjectIcon {
  display: inline-flex;
  flex: none;
  font-size: 13px;
  color: var(--shell-primary);
}

.HomeTopBar-ProjectLabel {
  overflow: hidden;
  max-width: 140px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeTopBar-Actions {
  display: flex;
  flex: none;
  gap: 2px;
  align-items: center;
}

/** Same exemption the mode pill needs: the bar drags, its controls must not. */
.HomeTopBar-MenuSlot {
  display: inline-flex;
  flex: none;
  -webkit-app-region: no-drag;
}

.HomeTopBar-IconBtn {
  display: inline-flex;
  // The panel toggle's hint chip anchors under the button, not under the bar.
  position: relative;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-muted);
  font-size: 16px;
  cursor: pointer;
  -webkit-app-region: no-drag;

  &:hover:not(:disabled),
  &.is-active {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }

  &:disabled {
    cursor: progress;
  }
}

.HomeTopBar-Spin {
  animation: home-topbar-spin 1080ms steps(12, end) infinite;
}

@keyframes home-topbar-spin {
  from {
    rotate: 0deg;
  }
  to {
    rotate: 360deg;
  }
}

html[data-live-anim-clock='active'] .HomeTopBar-Spin,
html.tds-reduced-motion .HomeTopBar-Spin,
html[data-live-anim-state='suppressed'] .HomeTopBar-Spin {
  animation: none;
}

html.is-window-moving .HomeTopBar-Spin,
html[data-live-anim-state='paused'] .HomeTopBar-Spin {
  animation-play-state: paused;
}

@media (prefers-reduced-motion: reduce) {
  .HomeTopBar-Spin {
    animation: none;
  }
}
</style>
