<script setup lang="ts" name="SettingUpdateHistory">
import type {
  BundledReleaseNotesEntry,
  UpdateHistoryEntry,
  UpdateHistoryOutcome,
  UpdateLifecyclePhase,
  UpdateReleaseNotesChannel
} from '@talex-touch/utils'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxCollapse, TxCollapseItem } from '@talex-touch/tuffex/collapse'
import { TxModal as TModal } from '@talex-touch/tuffex/modal'
import { TxTag } from '@talex-touch/tuffex/tag'
import { normalizeLocale } from '@talex-touch/utils/i18n'
import { computed, nextTick, onMounted, ref, shallowRef, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import SettingChip from '~/components/settings/SettingChip.vue'
import TuffBlockSlot from '~/components/tuff/TuffBlockSlot.vue'
import TuffGroupBlock from '~/components/tuff/TuffGroupBlock.vue'
import TuffStatusBadge from '~/components/tuff/TuffStatusBadge.vue'
import { useEnv } from '~/modules/hooks/env-hooks'
import { useUpdateRuntime } from '~/modules/hooks/useUpdateRuntime'
import { formatUpdateVersionLabel } from './update-status-display'

const HISTORY_LIMIT = 20
const COLLAPSED_ROWS = 5
/** The phases that end an update; reaching one adds a row. */
const FINISHED_PHASES: ReadonlySet<UpdateLifecyclePhase> = new Set([
  'healthy',
  'recovered',
  'failed'
])

/** Updated and failed use the badge's own tone icons; a rollback reads as "undone", not as a warning. */
const OUTCOME_BADGES: Record<
  UpdateHistoryOutcome,
  { labelKey: string; status: 'success' | 'warning' | 'danger'; icon?: string }
> = {
  updated: {
    labelKey: 'settings.settingUpdate.history.outcome.updated',
    status: 'success'
  },
  'rolled-back': {
    labelKey: 'settings.settingUpdate.history.outcome.rolledBack',
    status: 'warning',
    icon: 'i-carbon-undo'
  },
  failed: {
    labelKey: 'settings.settingUpdate.history.outcome.failed',
    status: 'danger'
  }
}

type ChannelFilter = 'ALL' | UpdateReleaseNotesChannel

const { t, locale } = useI18n()
const { packageJson } = useEnv()
const updateRuntime = useUpdateRuntime()
const { lifecycleSnapshot, getUpdateHistory } = updateRuntime

const entries = shallowRef<UpdateHistoryEntry[]>([])
const releaseNotes = shallowRef<BundledReleaseNotesEntry[]>([])
const expanded = ref(false)
const changelogVisible = ref(false)
const channelFilter = ref<ChannelFilter>('ALL')
const expandedReleaseVersions = ref<string[]>([])
const listId = useId()
let loadSequence = 0
let notesSequence = 0

const isChinese = computed(() => normalizeLocale(locale.value) === 'zh-CN')
const currentVersionLabel = computed(() =>
  packageJson.value?.version ? formatUpdateVersionLabel(packageJson.value.version) : ''
)

/** Newest first so the current release sits at the top of the changelog dialog and fallback list. */
const orderedReleaseNotes = computed(() => [...releaseNotes.value].reverse())

const releaseNotesByTag = computed(() => {
  const map = new Map<string, BundledReleaseNotesEntry>()
  for (const note of releaseNotes.value) {
    map.set(formatUpdateVersionLabel(note.version), note)
  }
  return map
})

const attemptOutcomeByTag = computed(() => {
  const map = new Map<string, UpdateHistoryEntry>()
  for (const entry of entries.value) {
    const key = formatUpdateVersionLabel(entry.toVersion)
    if (!map.has(key)) map.set(key, entry)
  }
  return map
})

const hasLocalAttempts = computed(() => entries.value.length > 0)
const hasReleaseNotes = computed(() => orderedReleaseNotes.value.length > 0)
const showCard = computed(() => hasLocalAttempts.value || hasReleaseNotes.value)

const visibleEntries = computed(() =>
  expanded.value ? entries.value : entries.value.slice(0, COLLAPSED_ROWS)
)
const fallbackReleases = computed(() => orderedReleaseNotes.value.slice(0, HISTORY_LIMIT))
const visibleFallbackReleases = computed(() =>
  expanded.value ? fallbackReleases.value : fallbackReleases.value.slice(0, COLLAPSED_ROWS)
)
const canExpand = computed(() =>
  hasLocalAttempts.value
    ? entries.value.length > COLLAPSED_ROWS
    : fallbackReleases.value.length > COLLAPSED_ROWS
)

const filteredReleaseNotes = computed(() => {
  if (channelFilter.value === 'ALL') return orderedReleaseNotes.value
  return orderedReleaseNotes.value.filter((entry) => entry.channel === channelFilter.value)
})

const channelFilterOptions = computed<Array<{ value: ChannelFilter; label: string }>>(() => [
  { value: 'ALL', label: t('settings.settingUpdate.history.filterAll') },
  { value: 'RELEASE', label: t('releaseNotes.channelRelease') },
  { value: 'BETA', label: t('releaseNotes.channelBeta') }
])

const dateFormats = computed(() => {
  const time = { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } as const
  return {
    thisYear: new Intl.DateTimeFormat(locale.value, time),
    otherYear: new Intl.DateTimeFormat(locale.value, { ...time, year: 'numeric' })
  }
})

function formatFinishedAt(timestamp: number): string {
  const date = new Date(timestamp)
  const format =
    date.getFullYear() === new Date().getFullYear()
      ? dateFormats.value.thisYear
      : dateFormats.value.otherYear
  return format.format(date)
}

function findReleaseNote(rawVersion: string): BundledReleaseNotesEntry | undefined {
  return releaseNotesByTag.value.get(formatUpdateVersionLabel(rawVersion))
}

function summaryFor(entry: BundledReleaseNotesEntry): readonly string[] {
  return isChinese.value ? entry.summary.zh : entry.summary.en
}

function channelLabel(channel: UpdateReleaseNotesChannel): string {
  return channel === 'BETA' ? t('releaseNotes.channelBeta') : t('releaseNotes.channelRelease')
}

function openChangelog(targetVersion?: string): void {
  if (!hasReleaseNotes.value) return
  channelFilter.value = 'ALL'
  const matched = targetVersion ? findReleaseNote(targetVersion) : orderedReleaseNotes.value[0]
  const activeVersion = matched?.version ?? orderedReleaseNotes.value[0]?.version
  expandedReleaseVersions.value = activeVersion ? [activeVersion] : []
  changelogVisible.value = true

  if (activeVersion) {
    void nextTick(() => {
      const target = Array.from(
        document.querySelectorAll<HTMLElement>('[data-changelog-version]')
      ).find((el) => el.dataset.changelogVersion === activeVersion)
      target?.scrollIntoView({ block: 'nearest' })
    })
  }
}

async function loadHistory(): Promise<void> {
  const sequence = ++loadSequence
  const next = await getUpdateHistory(HISTORY_LIMIT)
  if (sequence === loadSequence) entries.value = next
}

async function loadBundledReleaseNotes(): Promise<void> {
  const reader = updateRuntime.getBundledReleaseNotes
  if (typeof reader !== 'function') return
  const sequence = ++notesSequence
  const catalog = await reader()
  if (sequence === notesSequence) {
    releaseNotes.value = catalog?.entries ?? []
  }
}

onMounted(() => {
  void loadHistory()
  void loadBundledReleaseNotes()
})

// An attempt that finishes while the page is open (usually a failed download) adds its row now
// rather than on the next visit.
watch(
  () => lifecycleSnapshot.value,
  (next, previous) => {
    if (!next || !previous || !FINISHED_PHASES.has(next.phase)) return
    if (next.attemptId === previous.attemptId && FINISHED_PHASES.has(previous.phase)) return
    void loadHistory()
  }
)
</script>

<template>
  <!-- No skeleton: the card may well stay empty, and one that appears only to vanish jumps more. -->
  <TuffGroupBlock
    v-if="showCard"
    class="update-history"
    :name="t('settings.settingUpdate.history.title')"
    :collapsible="false"
  >
    <template v-if="hasReleaseNotes" #header-extra>
      <TxButton
        variant="flat"
        size="sm"
        data-testid="update-history-open-changelog"
        @click.stop="openChangelog()"
      >
        <span class="i-carbon-document" aria-hidden="true" />
        <span>{{ t('settings.settingUpdate.history.viewChangelog') }}</span>
      </TxButton>
    </template>

    <div v-if="hasLocalAttempts" :id="listId">
      <TuffBlockSlot
        v-for="entry in visibleEntries"
        :key="entry.attemptId"
        :title="formatUpdateVersionLabel(entry.toVersion)"
        :description="formatFinishedAt(entry.finishedAt)"
      >
        <div class="update-history__row-trailing">
          <TxButton
            v-if="findReleaseNote(entry.toVersion)"
            variant="ghost"
            size="sm"
            data-testid="update-history-view-notes"
            @click.stop="openChangelog(entry.toVersion)"
          >
            {{ t('settings.settingUpdate.history.viewNotes') }}
          </TxButton>
          <TuffStatusBadge
            :text="t(OUTCOME_BADGES[entry.outcome].labelKey)"
            :status="OUTCOME_BADGES[entry.outcome].status"
            :icon="OUTCOME_BADGES[entry.outcome].icon"
            :title="entry.outcome === 'failed' ? entry.error?.message : undefined"
          />
        </div>
      </TuffBlockSlot>
    </div>

    <div v-else :id="listId">
      <TuffBlockSlot
        v-for="note in visibleFallbackReleases"
        :key="note.version"
        :title="formatUpdateVersionLabel(note.version)"
        :description="summaryFor(note)[0] ?? ''"
      >
        <div class="update-history__row-trailing">
          <SettingChip v-if="formatUpdateVersionLabel(note.version) === currentVersionLabel">
            {{ t('settings.settingUpdate.history.currentVersion') }}
          </SettingChip>
          <TxTag
            size="sm"
            variant="soft"
            :color="note.channel === 'BETA' ? 'var(--tx-color-warning)' : 'var(--tx-color-success)'"
            :label="channelLabel(note.channel)"
          />
          <TxButton
            variant="ghost"
            size="sm"
            data-testid="update-history-view-notes"
            @click.stop="openChangelog(note.version)"
          >
            {{ t('settings.settingUpdate.history.viewNotes') }}
          </TxButton>
        </div>
      </TuffBlockSlot>
    </div>

    <!--
      A row of its own, so it carries the rows' fill and puts the button on their trailing edge;
      a bare strip left the card looking cut off. The empty label keeps an empty heading out.
    -->
    <TuffBlockSlot v-if="canExpand">
      <template #label />
      <TxButton
        variant="flat"
        size="sm"
        :aria-expanded="expanded"
        :aria-controls="listId"
        @click="expanded = !expanded"
      >
        {{
          expanded
            ? t('settings.settingUpdate.history.showLess')
            : t('settings.settingUpdate.history.showMore')
        }}
      </TxButton>
    </TuffBlockSlot>
  </TuffGroupBlock>

  <TModal
    v-model="changelogVisible"
    :title="t('settings.settingUpdate.history.changelogTitle')"
    :close-label="t('common.close')"
    width="680px"
  >
    <div class="update-changelog" data-testid="update-changelog-dialog">
      <div class="update-changelog__toolbar">
        <div
          class="update-changelog__filters"
          role="group"
          :aria-label="t('settings.settingUpdate.history.changelogTitle')"
        >
          <button
            v-for="option in channelFilterOptions"
            :key="option.value"
            type="button"
            class="update-changelog__filter-btn"
            :class="{ 'is-active': channelFilter === option.value }"
            :aria-pressed="channelFilter === option.value"
            @click="channelFilter = option.value"
          >
            {{ option.label }}
          </button>
        </div>
        <span class="update-changelog__count">
          {{
            t('settings.settingUpdate.history.versionCount', { count: filteredReleaseNotes.length })
          }}
        </span>
      </div>

      <p v-if="filteredReleaseNotes.length === 0" class="update-changelog__empty">
        {{ t('settings.settingUpdate.history.changelogEmpty') }}
      </p>

      <TxCollapse v-else v-model="expandedReleaseVersions" class="update-changelog__versions">
        <TxCollapseItem
          v-for="entry in filteredReleaseNotes"
          :key="entry.version"
          :name="entry.version"
          :data-changelog-version="entry.version"
        >
          <template #title>
            <span class="update-changelog__version-title">
              <strong class="update-changelog__version-tag">
                {{ formatUpdateVersionLabel(entry.version) }}
              </strong>
              <TxTag
                size="sm"
                variant="soft"
                :color="
                  entry.channel === 'BETA' ? 'var(--tx-color-warning)' : 'var(--tx-color-success)'
                "
                :label="channelLabel(entry.channel)"
              />
              <SettingChip
                v-if="formatUpdateVersionLabel(entry.version) === currentVersionLabel"
                tone="info"
              >
                {{ t('settings.settingUpdate.history.currentVersion') }}
              </SettingChip>
              <TuffStatusBadge
                v-if="attemptOutcomeByTag.get(formatUpdateVersionLabel(entry.version))"
                :text="
                  t(
                    OUTCOME_BADGES[
                      attemptOutcomeByTag.get(formatUpdateVersionLabel(entry.version))!.outcome
                    ].labelKey
                  )
                "
                :status="
                  OUTCOME_BADGES[
                    attemptOutcomeByTag.get(formatUpdateVersionLabel(entry.version))!.outcome
                  ].status
                "
                :icon="
                  OUTCOME_BADGES[
                    attemptOutcomeByTag.get(formatUpdateVersionLabel(entry.version))!.outcome
                  ].icon
                "
                size="sm"
              />
            </span>
          </template>

          <ul class="update-changelog__summary">
            <li v-for="item in summaryFor(entry)" :key="item">
              {{ item }}
            </li>
          </ul>
        </TxCollapseItem>
      </TxCollapse>
    </div>

    <template #footer>
      <TxButton variant="flat" type="primary" @click="changelogVisible = false">
        {{ t('common.close') }}
      </TxButton>
    </template>
  </TModal>
</template>

<style scoped lang="scss">
.update-history__row-trailing {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.update-changelog {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-height: 220px;
}

.update-changelog__toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
}

.update-changelog__filters {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
}

.update-changelog__filter-btn {
  appearance: none;
  padding: 4px 10px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-secondary);
  font-family: inherit;
  font-size: var(--shell-fs-sm);
  font-weight: 500;
  cursor: pointer;

  &:hover {
    color: var(--shell-text-primary);
  }

  &.is-active {
    background: var(--shell-bg);
    color: var(--shell-text-primary);
    box-shadow: 0 1px 2px var(--shell-shadow);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.update-changelog__count {
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-sm);
  font-variant-numeric: tabular-nums;
}

.update-changelog__empty {
  margin: 0;
  padding: 28px 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-body);
  text-align: center;
}

.update-changelog__versions {
  max-height: min(56vh, 460px);
  overflow-y: auto;
}

.update-changelog__version-title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.update-changelog__version-tag {
  color: var(--shell-text-primary);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.update-changelog__summary {
  margin: 0;
  padding-left: 18px;
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-body);
}

.update-changelog__summary li {
  margin: 6px 0;
  line-height: 1.55;
  text-wrap: pretty;
}
</style>
