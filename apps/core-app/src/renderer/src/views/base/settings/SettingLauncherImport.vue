<!--
  SettingLauncherImport Component

  Explicit opt-in migration wizard for importing quicklinks, custom web searches,
  snippets, and plugin compatibility inventories from Alfred, Raycast, uTools,
  Rubick, and HapiGo. Performs ZERO automatic scanning on mount.
-->
<script lang="ts" name="SettingLauncherImport" setup>
import type {
  ApplyImportResult,
  ImportPreviewReport,
  LauncherSourceCandidate,
  LauncherSourceId
} from '@talex-touch/utils/launcher-import'
import type { LauncherImportSdk } from '@talex-touch/utils/transport/sdk/domains/launcher-import'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxInput } from '@talex-touch/tuffex/input'
import { useLauncherImportSdk } from '@talex-touch/utils/renderer'
import { computed, ref, useId } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import SettingChip from '~/components/settings/SettingChip.vue'
import SettingRow from '~/components/settings/SettingRow.vue'
import { createRendererLogger } from '~/utils/renderer-log'

const SUPPORTED_SOURCES: readonly LauncherSourceId[] = [
  'alfred',
  'raycast',
  'utools',
  'rubick',
  'hapigo'
]

const { t } = useI18n()
const importLog = createRendererLogger('SettingLauncherImport')
const headingId = useId()

let cachedSdk: LauncherImportSdk | null = null
function getImportSdk(): LauncherImportSdk {
  if (!cachedSdk) {
    if (typeof useLauncherImportSdk !== 'function') {
      throw new Error('Launcher Import SDK is unavailable')
    }
    cachedSdk = useLauncherImportSdk()
  }
  return cachedSdk
}

const discovering = ref(false)
const previewingSource = ref<LauncherSourceId | null>(null)
const applying = ref(false)
const discovered = ref<LauncherSourceCandidate[]>([])
const customPaths = ref<Record<LauncherSourceId, string>>({
  alfred: '',
  raycast: '',
  utools: '',
  rubick: '',
  hapigo: ''
})

const preview = ref<ImportPreviewReport | null>(null)
const selectedIds = ref<Set<string>>(new Set())
const applyResult = ref<ApplyImportResult | null>(null)

const candidateBySource = computed(() => {
  const map = new Map<LauncherSourceId, LauncherSourceCandidate>()
  for (const item of discovered.value) {
    map.set(item.sourceId, item)
  }
  return map
})

const allPreviewIds = computed(() => {
  if (!preview.value) return []
  return [
    ...preview.value.quicklinks.map((item) => item.id),
    ...preview.value.snippets.map((item) => item.id),
    ...preview.value.plugins.map((item) => item.id)
  ]
})

const selectedCount = computed(() => selectedIds.value.size)

function statusTone(status?: LauncherSourceCandidate['status']): 'success' | 'warning' | 'neutral' {
  if (status === 'available') return 'success'
  if (status === 'degraded') return 'warning'
  return 'neutral'
}

function sourceStatusLabel(sourceId: LauncherSourceId): string {
  const candidate = candidateBySource.value.get(sourceId)
  if (!candidate) return t('settings.launcherImport.status.notScanned')
  if (candidate.status === 'available') return t('settings.launcherImport.status.ready')
  if (candidate.status === 'degraded') return t('settings.launcherImport.status.degraded')
  return t('settings.launcherImport.status.missing')
}

async function handleDiscover(): Promise<void> {
  if (discovering.value) return
  discovering.value = true
  try {
    discovered.value = await getImportSdk().discoverSources()
  } catch (error) {
    importLog.error('Failed to discover installed launchers', error)
    toast.error(t('settings.launcherImport.messages.discoverFailed'))
  } finally {
    discovering.value = false
  }
}

async function handlePickPath(sourceId: LauncherSourceId): Promise<void> {
  try {
    const res = await getImportSdk().pickSourcePath({ sourceId })
    if (!res.canceled && res.path) {
      customPaths.value[sourceId] = res.path
    }
  } catch (error) {
    importLog.error('Failed to open source path picker', error)
    toast.error(t('settings.launcherImport.messages.pickPathFailed'))
  }
}

async function handlePreview(sourceId: LauncherSourceId): Promise<void> {
  if (previewingSource.value || applying.value) return
  previewingSource.value = sourceId
  applyResult.value = null
  try {
    const customPath = customPaths.value[sourceId]?.trim() || undefined
    const report = await getImportSdk().previewImport({ sourceId, customPath })
    preview.value = report
    selectedIds.value = new Set([
      ...report.quicklinks.map((item) => item.id),
      ...report.snippets.map((item) => item.id),
      ...report.plugins.map((item) => item.id)
    ])
    if (report.status === 'failed') {
      toast.error(t('settings.launcherImport.messages.previewFailed'))
    }
  } catch (error) {
    importLog.error('Failed to preview launcher import', error)
    toast.error(t('settings.launcherImport.messages.previewFailed'))
  } finally {
    previewingSource.value = null
  }
}

function toggleItem(id: string, checked: boolean): void {
  const next = new Set(selectedIds.value)
  if (checked) next.add(id)
  else next.delete(id)
  selectedIds.value = next
}

function selectAllItems(): void {
  selectedIds.value = new Set(allPreviewIds.value)
}

function clearSelection(): void {
  selectedIds.value = new Set()
}

async function handleApply(): Promise<void> {
  if (!preview.value || applying.value || selectedIds.value.size === 0) return
  applying.value = true
  try {
    const result = await getImportSdk().applyImport({
      previewId: preview.value.previewId,
      selectedIds: Array.from(selectedIds.value)
    })
    applyResult.value = result
    if (result.success) {
      toast.success(t('settings.launcherImport.messages.applySuccess'))
    } else {
      toast.error(t('settings.launcherImport.messages.applyFailed'))
    }
  } catch (error) {
    importLog.error('Failed to apply launcher import', error)
    toast.error(t('settings.launcherImport.messages.applyFailed'))
  } finally {
    applying.value = false
  }
}
</script>

<template>
  <section
    class="SettingLauncherImport"
    :aria-labelledby="headingId"
    data-testid="launcher-import-section"
  >
    <header class="SettingLauncherImport-Head">
      <div class="SettingLauncherImport-Title">
        <h2 :id="headingId">{{ t('settings.launcherImport.title') }}</h2>
        <SettingChip tone="neutral">{{ t('settings.launcherImport.readOnlyTag') }}</SettingChip>
      </div>
      <p>{{ t('settings.launcherImport.desc') }}</p>
    </header>

    <div class="SettingLauncherImport-Card">
      <SettingRow
        :title="t('settings.launcherImport.discover.title')"
        :description="t('settings.launcherImport.discover.desc')"
      >
        <template #trailing>
          <TxButton
            size="sm"
            variant="primary"
            :loading="discovering"
            data-testid="launcher-import-discover-btn"
            @click="handleDiscover"
          >
            {{ t('settings.launcherImport.discover.action') }}
          </TxButton>
        </template>
      </SettingRow>

      <div
        v-for="sourceId in SUPPORTED_SOURCES"
        :key="sourceId"
        class="SettingLauncherImport-SourceRow"
        :data-testid="`launcher-source-row-${sourceId}`"
      >
        <div class="SettingLauncherImport-SourceInfo">
          <div class="SettingLauncherImport-SourceName">
            <strong>{{ t(`settings.launcherImport.sources.${sourceId}`) }}</strong>
            <SettingChip :tone="statusTone(candidateBySource.get(sourceId)?.status)">
              {{ sourceStatusLabel(sourceId) }}
            </SettingChip>
          </div>
          <p
            v-if="candidateBySource.get(sourceId)?.detectedPaths?.length"
            class="SettingLauncherImport-PathHint"
          >
            {{ candidateBySource.get(sourceId)?.detectedPaths[0] }}
          </p>
          <div
            v-if="candidateBySource.get(sourceId)?.degradedReasons?.length"
            class="SettingLauncherImport-Reasons"
          >
            <SettingChip
              v-for="reason in candidateBySource.get(sourceId)?.degradedReasons ?? []"
              :key="reason"
              tone="warning"
            >
              {{ reason }}
            </SettingChip>
          </div>
        </div>

        <div class="SettingLauncherImport-SourceControls">
          <TxInput
            v-model="customPaths[sourceId]"
            class="SettingLauncherImport-CustomInput"
            :placeholder="t('settings.launcherImport.customPathPlaceholder')"
            :data-testid="`launcher-custom-path-${sourceId}`"
          />
          <TxButton
            size="sm"
            variant="secondary"
            :disabled="Boolean(previewingSource) || applying"
            @click="handlePickPath(sourceId)"
          >
            {{ t('settings.launcherImport.actions.browse') }}
          </TxButton>
          <TxButton
            size="sm"
            variant="secondary"
            :loading="previewingSource === sourceId"
            :disabled="Boolean(previewingSource) || applying"
            :data-testid="`launcher-import-preview-btn-${sourceId}`"
            @click="handlePreview(sourceId)"
          >
            {{ t('settings.launcherImport.actions.preview') }}
          </TxButton>
        </div>
      </div>
    </div>

    <!-- Preview & Apply card -->
    <div
      v-if="preview"
      class="SettingLauncherImport-Card SettingLauncherImport-Preview"
      data-testid="launcher-import-preview"
    >
      <div class="SettingLauncherImport-PreviewHead">
        <div>
          <h3>
            {{
              t('settings.launcherImport.preview.title', {
                source: t(`settings.launcherImport.sources.${preview.sourceId}`)
              })
            }}
          </h3>
          <p class="SettingLauncherImport-PathHint">{{ preview.sourcePath || '—' }}</p>
        </div>
        <div class="SettingLauncherImport-PreviewActions">
          <TxButton size="sm" variant="ghost" @click="selectAllItems">
            {{ t('settings.launcherImport.actions.selectAll') }}
          </TxButton>
          <TxButton size="sm" variant="ghost" @click="clearSelection">
            {{ t('settings.launcherImport.actions.clearSelection') }}
          </TxButton>
          <TxButton
            size="sm"
            variant="primary"
            :loading="applying"
            :disabled="selectedCount === 0 || preview.status === 'failed'"
            data-testid="launcher-import-apply-btn"
            @click="handleApply"
          >
            {{ t('settings.launcherImport.actions.applySelected', { count: selectedCount }) }}
          </TxButton>
        </div>
      </div>

      <div class="SettingLauncherImport-Stats">
        <SettingChip tone="neutral">
          {{
            t('settings.launcherImport.stats.quicklinks', { count: preview.stats.quicklinkCount })
          }}
        </SettingChip>
        <SettingChip tone="neutral">
          {{
            t('settings.launcherImport.stats.webSearches', { count: preview.stats.webSearchCount })
          }}
        </SettingChip>
        <SettingChip tone="neutral">
          {{ t('settings.launcherImport.stats.snippets', { count: preview.stats.snippetCount }) }}
        </SettingChip>
        <SettingChip tone="neutral">
          {{ t('settings.launcherImport.stats.plugins', { count: preview.stats.pluginCount }) }}
        </SettingChip>
        <SettingChip
          v-if="
            preview.redaction.redactedFieldCount > 0 || preview.redaction.skippedSecretItemCount > 0
          "
          tone="warning"
          data-testid="launcher-import-redaction-chip"
        >
          {{
            t('settings.launcherImport.stats.redacted', {
              fields: preview.redaction.redactedFieldCount,
              skipped: preview.redaction.skippedSecretItemCount
            })
          }}
        </SettingChip>
      </div>

      <div v-if="preview.degradedReasons.length > 0" class="SettingLauncherImport-Banner">
        <strong>{{ t('settings.launcherImport.preview.degradedHeading') }}</strong>
        <span>{{ preview.degradedReasons.join(', ') }}</span>
      </div>

      <div v-if="allPreviewIds.length === 0" class="SettingLauncherImport-Empty">
        {{ t('settings.launcherImport.preview.empty') }}
      </div>

      <div v-else class="SettingLauncherImport-Items">
        <label
          v-for="item in preview.quicklinks"
          :key="item.id"
          class="SettingLauncherImport-ItemRow"
        >
          <input
            type="checkbox"
            :checked="selectedIds.has(item.id)"
            @change="toggleItem(item.id, ($event.target as HTMLInputElement).checked)"
          />
          <SettingChip tone="info">{{ item.kind }}</SettingChip>
          <span class="SettingLauncherImport-ItemTitle">{{ item.title }}</span>
          <code class="SettingLauncherImport-ItemMeta">{{ item.url }}</code>
        </label>

        <label
          v-for="item in preview.snippets"
          :key="item.id"
          class="SettingLauncherImport-ItemRow"
        >
          <input
            type="checkbox"
            :checked="selectedIds.has(item.id)"
            @change="toggleItem(item.id, ($event.target as HTMLInputElement).checked)"
          />
          <SettingChip tone="neutral">{{
            t('settings.launcherImport.itemKinds.snippet')
          }}</SettingChip>
          <span class="SettingLauncherImport-ItemTitle">{{ item.title }}</span>
          <code class="SettingLauncherImport-ItemMeta">{{ item.keyword || item.type }}</code>
        </label>

        <label v-for="item in preview.plugins" :key="item.id" class="SettingLauncherImport-ItemRow">
          <input
            type="checkbox"
            :checked="selectedIds.has(item.id)"
            @change="toggleItem(item.id, ($event.target as HTMLInputElement).checked)"
          />
          <SettingChip :tone="item.compatibility === 'portable-direct' ? 'success' : 'warning'">
            {{ item.compatibility }}
          </SettingChip>
          <span class="SettingLauncherImport-ItemTitle">{{ item.name }}</span>
          <code class="SettingLauncherImport-ItemMeta">{{
            item.installHint?.ecosystem || item.sourceIdentifier
          }}</code>
        </label>
      </div>

      <div
        v-if="applyResult"
        class="SettingLauncherImport-Result"
        data-testid="launcher-import-apply-result"
      >
        <strong>
          {{
            applyResult.success
              ? t('settings.launcherImport.result.success')
              : t('settings.launcherImport.result.failed')
          }}
        </strong>
        <span>
          {{
            t('settings.launcherImport.result.summary', {
              quicklinks: applyResult.applied.quicklinks,
              webSearches: applyResult.applied.webSearches,
              snippets: applyResult.applied.snippets,
              plugins: applyResult.applied.pluginsRecorded,
              duplicates: applyResult.skipped.duplicates
            })
          }}
        </span>
      </div>
    </div>
  </section>
</template>

<style lang="scss" scoped>
.SettingLauncherImport {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: var(--shell-space-3);
  margin-top: var(--shell-space-4);
}

.SettingLauncherImport-Head {
  display: flex;
  flex-direction: column;
  gap: var(--shell-space-1);

  p {
    margin: 0;
    color: var(--shell-text-secondary);
    font-size: var(--shell-fs-sm);
    line-height: 1.5;
  }
}

.SettingLauncherImport-Title {
  display: flex;
  align-items: center;
  gap: var(--shell-space-2);

  h2 {
    margin: 0;
    color: var(--shell-text-primary);
    font-size: var(--shell-fs-lg);
    font-weight: 600;
  }
}

.SettingLauncherImport-Card {
  overflow: hidden;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);

  > * + * {
    border-top: 1px solid var(--shell-border);
  }
}

.SettingLauncherImport-SourceRow {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;
}

.SettingLauncherImport-SourceInfo {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 180px;
}

.SettingLauncherImport-SourceName {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13.5px;
  color: var(--shell-text-primary);
}

.SettingLauncherImport-PathHint {
  margin: 0;
  font-size: 12px;
  color: var(--shell-text-secondary);
  font-family: var(--shell-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  word-break: break-all;
}

.SettingLauncherImport-Reasons {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.SettingLauncherImport-SourceControls {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.SettingLauncherImport-CustomInput {
  width: 220px;
}

.SettingLauncherImport-PreviewHead {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 16px;

  h3 {
    margin: 0;
    font-size: 14px;
    font-weight: 600;
    color: var(--shell-text-primary);
  }
}

.SettingLauncherImport-PreviewActions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.SettingLauncherImport-Stats {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 16px;
}

.SettingLauncherImport-Banner {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  padding: 10px 16px;
  background: var(--tx-color-warning-light-9);
  font-size: 12.5px;
  color: var(--shell-text-primary);
}

.SettingLauncherImport-Items {
  display: flex;
  flex-direction: column;
  max-height: 280px;
  overflow-y: auto;
}

.SettingLauncherImport-ItemRow {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 16px;
  font-size: 13px;
  cursor: pointer;

  & + & {
    border-top: 1px solid var(--shell-border);
  }
}

.SettingLauncherImport-ItemTitle {
  color: var(--shell-text-primary);
  font-weight: 500;
}

.SettingLauncherImport-ItemMeta {
  margin-left: auto;
  max-width: 280px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--shell-text-secondary);
  font-family: var(--shell-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
}

.SettingLauncherImport-Empty {
  padding: 18px 16px;
  text-align: center;
  color: var(--shell-text-secondary);
  font-size: 13px;
}

.SettingLauncherImport-Result {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  background: var(--shell-surface-2);
  font-size: 13px;
  color: var(--shell-text-primary);
}
</style>
