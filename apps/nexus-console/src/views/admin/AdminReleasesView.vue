<script setup lang="ts">
import type { DataTableColumn } from '@talex-touch/tuffex/data-table'
import { TxAlert } from '@talex-touch/tuffex/alert'
import { TxButton } from '@talex-touch/tuffex/button'
import { TuffInput } from '@talex-touch/tuffex/input'
import { TxModal } from '@talex-touch/tuffex/modal'
import { TxSelect } from '@talex-touch/tuffex/select'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { TxTabItem, TxTabs } from '@talex-touch/tuffex/tabs'
import { TxTag } from '@talex-touch/tuffex/tag'
import { TxTextarea } from '@talex-touch/tuffex/textarea'
import { computed, onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { consoleApi } from '@/api/endpoints'
import { resolveErrorMessage } from '@/api/http'
import type {
  AdminExchangeSnapshotItem,
  ExchangeLatestResponse,
  ReleaseItem,
  UpdateAnnouncementItem,
} from '@/api/types'
import ConsoleConfirmDialog from '@/components/ConsoleConfirmDialog.vue'
import ConsoleFilterBar from '@/components/ConsoleFilterBar.vue'
import ConsoleFormField from '@/components/ConsoleFormField.vue'
import ConsolePageShell from '@/components/ConsolePageShell.vue'
import ConsoleSection from '@/components/ConsoleSection.vue'
import ConsoleStatGrid from '@/components/ConsoleStatGrid.vue'
import type { ConsoleStatItem } from '@/components/ConsoleStatGrid.vue'
import ConsoleTable from '@/components/ConsoleTable.vue'
import { sliceClientPage, useConsoleList } from '@/composables/useConsoleList'
import { formatDateTime, resolveLocalizedText } from '@/utils/format'

const { t, locale } = useI18n()

const activeTab = ref<'releases' | 'updates' | 'exchange'>('releases')
const feedback = ref<{ type: 'success' | 'error', message: string } | null>(null)

const channelOptions = [
  { value: '', label: 'All' },
  { value: 'RELEASE', label: 'RELEASE' },
  { value: 'BETA', label: 'BETA' },
  { value: 'SNAPSHOT', label: 'SNAPSHOT' },
]

const releaseChannelSelect = [
  { value: 'RELEASE', label: 'RELEASE' },
  { value: 'BETA', label: 'BETA' },
  { value: 'SNAPSHOT', label: 'SNAPSHOT' },
]

const statusFilterOptions = [
  { value: '', label: 'All' },
  { value: 'published', label: 'published' },
  { value: 'draft', label: 'draft' },
  { value: 'archived', label: 'archived' },
]

const scopeOptions = [
  { value: 'web', label: 'web' },
  { value: 'system', label: 'system' },
  { value: 'both', label: 'both' },
]

const updateTypeOptions = [
  { value: 'news', label: 'news' },
  { value: 'announcement', label: 'announcement' },
]

function extractLocalizedPair(
  value: string | { en?: string, zh?: string } | null | undefined,
): { en: string, zh: string } {
  if (!value)
    return { en: '', zh: '' }
  if (typeof value === 'string')
    return { en: value, zh: value }
  return {
    en: value.en || value.zh || '',
    zh: value.zh || value.en || '',
  }
}

// ─── Releases ─────────────────────────────────────────────────────────────────
const releasesCache = ref<ReleaseItem[] | null>(null)
const releaseModalOpen = ref(false)
const editingRelease = ref<ReleaseItem | null>(null)
const savingRelease = ref(false)
const deleteReleaseTarget = ref<ReleaseItem | null>(null)
const deletingRelease = ref(false)

const releaseForm = reactive({
  tag: '',
  name: '',
  channel: 'RELEASE',
  notesEn: '',
  notesZh: '',
})

const releasesList = useConsoleList<ReleaseItem, { q: string, channel: string, status: string }>({
  defaults: { q: '', channel: '', status: '' },
  defaultLimit: 10,
  pageSizes: [10, 20, 50],
  debounceKeys: ['q'],
  fetch: async ({ page, limit, filters }) => {
    if (!releasesCache.value) {
      const [pubRes, draftRes, archivedRes] = await Promise.allSettled([
        consoleApi.listReleases({ status: 'published', limit: 50 }),
        consoleApi.listReleases({ status: 'draft', limit: 50 }),
        consoleApi.listReleases({ status: 'archived', limit: 50 }),
      ])
      const byTag = new Map<string, ReleaseItem>()
      for (const settled of [pubRes, draftRes, archivedRes]) {
        if (settled.status !== 'fulfilled')
          continue
        for (const item of settled.value.releases ?? [])
          byTag.set(item.tag, item)
      }
      releasesCache.value = Array.from(byTag.values())
    }
    const q = filters.q.toLowerCase()
    const filtered = releasesCache.value.filter((r) => {
      if (filters.channel && r.channel !== filters.channel)
        return false
      if (filters.status && r.status !== filters.status)
        return false
      if (q && !`${r.tag} ${r.name ?? ''}`.toLowerCase().includes(q))
        return false
      return true
    })
    return sliceClientPage(filtered, page, limit)
  },
})

const releaseColumns = computed<DataTableColumn<ReleaseItem>[]>(() => [
  { key: 'tag', title: t('admin.releaseTag'), minWidth: 140 },
  { key: 'channel', title: t('admin.releaseChannel'), minWidth: 110 },
  { key: 'status', title: t('common.status'), minWidth: 110 },
  { key: 'publishedAt', title: t('common.updatedAt'), minWidth: 160 },
  { key: 'actions', title: t('common.actions'), type: 'actions', align: 'right', minWidth: 230 },
])

function openCreateRelease() {
  editingRelease.value = null
  releaseForm.tag = ''
  releaseForm.name = ''
  releaseForm.channel = 'RELEASE'
  releaseForm.notesEn = ''
  releaseForm.notesZh = ''
  releaseModalOpen.value = true
}

function openEditRelease(item: ReleaseItem) {
  editingRelease.value = item
  releaseForm.tag = item.tag
  releaseForm.name = item.name ?? ''
  releaseForm.channel = item.channel
  const pair = extractLocalizedPair(item.notes)
  releaseForm.notesEn = pair.en
  releaseForm.notesZh = pair.zh
  releaseModalOpen.value = true
}

async function saveRelease() {
  const tag = releaseForm.tag.trim()
  if (!tag)
    return
  savingRelease.value = true
  try {
    const notes = {
      en: releaseForm.notesEn.trim() || releaseForm.notesZh.trim(),
      zh: releaseForm.notesZh.trim() || releaseForm.notesEn.trim(),
    }
    if (editingRelease.value) {
      await consoleApi.updateRelease(editingRelease.value.tag, {
        name: releaseForm.name.trim() || tag,
        channel: releaseForm.channel,
        notes,
      })
    }
    else {
      const version = tag.replace(/^v/i, '')
      const prevVersion = releasesCache.value?.[0]?.version
        || releasesCache.value?.[0]?.tag?.replace(/^v/i, '')
        || '0.0.0'
      await consoleApi.createRelease({
        tag,
        name: releaseForm.name.trim() || tag,
        version,
        channel: releaseForm.channel,
        rollbackFromVersion: prevVersion,
        rollbackCompatible: true,
        notes,
      })
    }
    releaseModalOpen.value = false
    releasesCache.value = null
    await releasesList.refresh()
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
  finally {
    savingRelease.value = false
  }
}

async function publishRelease(item: ReleaseItem) {
  try {
    await consoleApi.publishRelease(item.tag)
    releasesCache.value = null
    await releasesList.refresh()
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
}

async function confirmDeleteRelease() {
  if (!deleteReleaseTarget.value)
    return
  deletingRelease.value = true
  try {
    await consoleApi.deleteRelease(deleteReleaseTarget.value.tag)
    deleteReleaseTarget.value = null
    releasesCache.value = null
    await releasesList.refresh()
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
  finally {
    deletingRelease.value = false
  }
}

// ─── Announcements / Updates ──────────────────────────────────────────────────
const updatesCache = ref<UpdateAnnouncementItem[] | null>(null)
const updateModalOpen = ref(false)
const editingUpdate = ref<UpdateAnnouncementItem | null>(null)
const savingUpdate = ref(false)
const deleteUpdateTarget = ref<UpdateAnnouncementItem | null>(null)
const deletingUpdate = ref(false)

const updateForm = reactive({
  type: 'announcement' as 'news' | 'announcement',
  titleEn: '',
  titleZh: '',
  summaryEn: '',
  summaryZh: '',
  link: 'https://tuff.tagzxia.com/updates',
  scope: 'web' as 'web' | 'system' | 'both',
  channel: 'RELEASE',
})

const updatesList = useConsoleList<UpdateAnnouncementItem, { q: string }>({
  defaults: { q: '' },
  defaultLimit: 10,
  pageSizes: [10, 20, 50],
  debounceKeys: ['q'],
  fetch: async ({ page, limit, filters }) => {
    if (!updatesCache.value) {
      const [webRes, sysRes] = await Promise.allSettled([
        consoleApi.listUpdates({ scope: 'web' }),
        consoleApi.listUpdates({ scope: 'system' }),
      ])
      if (webRes.status === 'rejected' && sysRes.status === 'rejected')
        throw webRes.reason
      const byId = new Map<string, UpdateAnnouncementItem>()
      if (webRes.status === 'fulfilled') {
        for (const item of webRes.value.updates ?? [])
          byId.set(item.id, item)
      }
      if (sysRes.status === 'fulfilled') {
        for (const item of sysRes.value.updates ?? [])
          byId.set(item.id, item)
      }
      updatesCache.value = Array.from(byId.values())
    }
    const q = filters.q.toLowerCase()
    const rows = q
      ? updatesCache.value.filter((u) => {
          const titleText = `${resolveLocalizedText(u.title, 'en')} ${resolveLocalizedText(u.title, 'zh')}`
          const summaryText = `${resolveLocalizedText(u.summary, 'en')} ${resolveLocalizedText(u.summary, 'zh')}`
          return `${titleText} ${summaryText}`.toLowerCase().includes(q)
        })
      : updatesCache.value
    return sliceClientPage(rows, page, limit)
  },
})

const updateColumns = computed<DataTableColumn<UpdateAnnouncementItem>[]>(() => [
  { key: 'title', title: t('admin.updateTitle'), minWidth: 240 },
  { key: 'scope', title: t('admin.updateScope'), minWidth: 100 },
  { key: 'channels', title: t('admin.releaseChannel'), minWidth: 120 },
  { key: 'updatedAt', title: t('common.updatedAt'), minWidth: 160 },
  { key: 'actions', title: t('common.actions'), type: 'actions', align: 'right', minWidth: 170 },
])

function openCreateUpdate() {
  editingUpdate.value = null
  updateForm.type = 'announcement'
  updateForm.titleEn = ''
  updateForm.titleZh = ''
  updateForm.summaryEn = ''
  updateForm.summaryZh = ''
  updateForm.link = 'https://tuff.tagzxia.com/updates'
  updateForm.scope = 'web'
  updateForm.channel = 'RELEASE'
  updateModalOpen.value = true
}

function openEditUpdate(item: UpdateAnnouncementItem) {
  editingUpdate.value = item
  updateForm.type = item.type === 'news' ? 'news' : 'announcement'
  const titlePair = extractLocalizedPair(item.title)
  const summaryPair = extractLocalizedPair(item.summary)
  updateForm.titleEn = titlePair.en
  updateForm.titleZh = titlePair.zh
  updateForm.summaryEn = summaryPair.en
  updateForm.summaryZh = summaryPair.zh
  updateForm.link = item.link || 'https://tuff.tagzxia.com/updates'
  updateForm.scope = (item.scope === 'system' || item.scope === 'both' ? item.scope : 'web')
  updateForm.channel = item.channels?.[0] ?? item.channel ?? 'RELEASE'
  updateModalOpen.value = true
}

async function saveUpdate() {
  const titleEn = updateForm.titleEn.trim() || updateForm.titleZh.trim()
  const titleZh = updateForm.titleZh.trim() || updateForm.titleEn.trim()
  const summaryEn = updateForm.summaryEn.trim() || updateForm.summaryZh.trim() || titleEn
  const summaryZh = updateForm.summaryZh.trim() || updateForm.summaryEn.trim() || titleZh
  if (!titleEn)
    return
  savingUpdate.value = true
  try {
    const payload = {
      type: updateForm.type,
      scope: updateForm.scope,
      channels: [updateForm.channel],
      releaseTag: null,
      title: { en: titleEn, zh: titleZh },
      summary: { en: summaryEn, zh: summaryZh },
      timestamp: new Date().toISOString(),
      link: updateForm.link.trim() || 'https://tuff.tagzxia.com/updates',
      tags: [],
    }
    if (editingUpdate.value)
      await consoleApi.updateAnnouncement(editingUpdate.value.id, payload)
    else
      await consoleApi.createUpdate(payload)
    updateModalOpen.value = false
    updatesCache.value = null
    await updatesList.refresh()
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
  finally {
    savingUpdate.value = false
  }
}

async function confirmDeleteUpdate() {
  if (!deleteUpdateTarget.value)
    return
  deletingUpdate.value = true
  try {
    await consoleApi.deleteAnnouncement(deleteUpdateTarget.value.id)
    deleteUpdateTarget.value = null
    updatesCache.value = null
    await updatesList.refresh()
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
  finally {
    deletingUpdate.value = false
  }
}

// ─── Exchange Rate Snapshot (Decoupled + Manual Refresh) ──────────────────────
interface ExchangeRow {
  currency: string
  rate: number
}

const exchangeLoading = ref(true)
const refreshingRates = ref(false)
const exchange = ref<ExchangeLatestResponse | null>(null)
const exchangeHistory = ref<AdminExchangeSnapshotItem[]>([])
const exchangeSearch = ref('')
const exchangePage = ref(1)
const exchangeLimit = ref(10)

const exchangeStats = computed<ConsoleStatItem[]>(() => [
  { key: 'base', label: t('admin.exchangeBase'), value: exchange.value?.base || 'USD', iconClass: 'i-carbon-currency-dollar' },
  { key: 'updated', label: t('admin.exchangeUpdated'), value: formatDateTime(exchange.value?.fetchedAt ?? exchange.value?.asOf, locale.value), iconClass: 'i-carbon-time' },
  { key: 'source', label: t('admin.exchangeSource'), value: exchange.value?.source || 'cron', iconClass: 'i-carbon-cloud' },
])

const exchangeRows = computed(() => {
  const entries = Object.entries(exchange.value?.rates ?? {}).map(([currency, rate]) => ({ currency, rate }))
  const q = exchangeSearch.value.trim().toLowerCase()
  const filtered = q ? entries.filter(r => r.currency.toLowerCase().includes(q)) : entries
  return sliceClientPage(filtered, exchangePage.value, exchangeLimit.value)
})

const exchangeColumns = computed<DataTableColumn<ExchangeRow>[]>(() => [
  { key: 'currency', title: t('admin.currencyCol'), minWidth: 160 },
  { key: 'rate', title: t('admin.rateCol'), align: 'right', minWidth: 180 },
])

const exchangeHistoryColumns = computed<DataTableColumn<AdminExchangeSnapshotItem>[]>(() => [
  { key: 'id', title: t('admin.snapshotIdCol'), minWidth: 160 },
  { key: 'baseCurrency', title: t('admin.exchangeBase'), minWidth: 100 },
  { key: 'fetchedAt', title: t('admin.fetchedAtCol'), minWidth: 160 },
  { key: 'providerUpdatedAt', title: t('admin.providerUpdatedCol'), minWidth: 160 },
])

async function loadExchange() {
  exchangeLoading.value = true
  try {
    const [latestRes, historyRes] = await Promise.allSettled([
      consoleApi.getExchangeLatest(),
      consoleApi.listAdminExchangeHistory({ limit: 10 }),
    ])
    if (latestRes.status === 'fulfilled')
      exchange.value = latestRes.value
    else
      feedback.value = { type: 'error', message: resolveErrorMessage(latestRes.reason, t('common.loadFailed')) }
    if (historyRes.status === 'fulfilled')
      exchangeHistory.value = historyRes.value.items ?? []
  }
  finally {
    exchangeLoading.value = false
  }
}

async function manualRefreshRates() {
  refreshingRates.value = true
  feedback.value = null
  try {
    await consoleApi.refreshExchangeRates()
    await loadExchange()
    feedback.value = { type: 'success', message: t('admin.refreshRates') }
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
  finally {
    refreshingRates.value = false
  }
}

onMounted(() => void loadExchange())
</script>

<template>
  <ConsolePageShell :title="t('admin.releasesTitle')">
    <template #actions>
      <TxButton v-if="activeTab === 'releases'" variant="primary" size="sm" icon="i-carbon-add" @click="openCreateRelease">
        {{ t('admin.newRelease') }}
      </TxButton>
      <TxButton v-else-if="activeTab === 'updates'" variant="primary" size="sm" icon="i-carbon-add" @click="openCreateUpdate">
        {{ t('admin.newUpdate') }}
      </TxButton>
      <TxButton v-else variant="primary" size="sm" icon="i-carbon-renew" :loading="refreshingRates" @click="manualRefreshRates">
        {{ t('admin.refreshRates') }}
      </TxButton>
    </template>

    <TxAlert v-if="feedback" :type="feedback.type" :message="feedback.message" closable @close="feedback = null" />

    <TxTabs v-model="activeTab">
      <TxTabItem name="releases">
        <template #name>
          {{ t('admin.tabReleases') }}
        </template>
        <div class="console-form-stack ReleasesTab">
          <ConsoleFilterBar :active="releasesList.hasActiveFilters.value" @clear="releasesList.clearFilters()">
            <ConsoleFormField :label="t('common.search')" for-id="rel-q">
              <TuffInput id="rel-q" v-model="releasesList.filters.q" :placeholder="t('common.search')" />
            </ConsoleFormField>
            <ConsoleFormField :label="t('admin.releaseChannel')">
              <TxSelect v-model="releasesList.filters.channel" :options="channelOptions" />
            </ConsoleFormField>
            <ConsoleFormField :label="t('common.status')">
              <TxSelect v-model="releasesList.filters.status" :options="statusFilterOptions" />
            </ConsoleFormField>
          </ConsoleFilterBar>

          <ConsoleSection :padded="false">
            <ConsoleTable
              :columns="releaseColumns"
              :rows="releasesList.rows.value"
              row-key="tag"
              :loading="releasesList.loading.value"
              :refreshing="releasesList.refreshing.value"
              :error="releasesList.error.value"
              :filtered="releasesList.hasActiveFilters.value"
              :page="releasesList.page.value"
              :limit="releasesList.limit.value"
              :total="releasesList.total.value"
              :page-sizes="releasesList.pageSizes"
              @retry="releasesCache = null; releasesList.refresh()"
              @clear-filters="releasesList.clearFilters()"
              @update:page="releasesList.setPage($event)"
              @update:limit="releasesList.setLimit($event)"
            >
              <template #cell-tag="{ row }">
                <div>
                  <span class="console-mono">{{ row.tag }}</span>
                  <div v-if="row.name" class="console-muted">
                    {{ row.name }}
                  </div>
                </div>
              </template>
              <template #cell-channel="{ row }">
                <TxTag :label="row.channel" size="sm" variant="soft" />
              </template>
              <template #cell-status="{ row }">
                <TxStatusBadge
                  :text="row.status"
                  :status="row.status === 'published' ? 'success' : row.status === 'draft' ? 'warning' : 'muted'"
                  size="sm"
                />
              </template>
              <template #cell-publishedAt="{ row }">
                {{ formatDateTime(row.publishedAt || row.createdAt, locale) }}
              </template>
              <template #cell-actions="{ row }">
                <div class="console-inline-actions">
                  <TxButton variant="ghost" size="sm" @click="openEditRelease(row)">
                    {{ t('common.edit') }}
                  </TxButton>
                  <TxButton v-if="row.status === 'draft'" variant="primary" size="sm" @click="publishRelease(row)">
                    {{ t('admin.publishRelease') }}
                  </TxButton>
                  <TxButton variant="danger" size="sm" @click="deleteReleaseTarget = row">
                    {{ t('common.delete') }}
                  </TxButton>
                </div>
              </template>
            </ConsoleTable>
          </ConsoleSection>
        </div>
      </TxTabItem>

      <TxTabItem name="updates">
        <template #name>
          {{ t('admin.tabUpdates') }}
        </template>
        <div class="console-form-stack ReleasesTab">
          <ConsoleFilterBar :active="updatesList.hasActiveFilters.value" @clear="updatesList.clearFilters()">
            <ConsoleFormField :label="t('common.search')" for-id="upd-q">
              <TuffInput id="upd-q" v-model="updatesList.filters.q" :placeholder="t('common.search')" />
            </ConsoleFormField>
          </ConsoleFilterBar>
          <ConsoleSection :padded="false">
            <ConsoleTable
              :columns="updateColumns"
              :rows="updatesList.rows.value"
              row-key="id"
              :loading="updatesList.loading.value"
              :refreshing="updatesList.refreshing.value"
              :error="updatesList.error.value"
              :filtered="updatesList.hasActiveFilters.value"
              :page="updatesList.page.value"
              :limit="updatesList.limit.value"
              :total="updatesList.total.value"
              :page-sizes="updatesList.pageSizes"
              @retry="updatesCache = null; updatesList.refresh()"
              @clear-filters="updatesList.clearFilters()"
              @update:page="updatesList.setPage($event)"
              @update:limit="updatesList.setLimit($event)"
            >
              <template #cell-title="{ row }">
                <div>
                  <div>{{ resolveLocalizedText(row.title, locale) }}</div>
                  <div v-if="row.summary" class="console-muted">
                    {{ resolveLocalizedText(row.summary, locale) }}
                  </div>
                </div>
              </template>
              <template #cell-scope="{ row }">
                <TxTag :label="row.scope || 'web'" size="sm" variant="soft" />
              </template>
              <template #cell-channels="{ row }">
                <div class="console-inline-actions">
                  <TxTag
                    v-for="ch in (row.channels?.length ? row.channels : (row.channel ? [row.channel] : ['RELEASE']))"
                    :key="ch"
                    :label="ch"
                    size="sm"
                    variant="plain"
                  />
                </div>
              </template>
              <template #cell-updatedAt="{ row }">
                {{ formatDateTime(row.updatedAt || row.timestamp || row.publishedAt || row.createdAt, locale) }}
              </template>
              <template #cell-actions="{ row }">
                <div class="console-inline-actions">
                  <TxButton variant="ghost" size="sm" @click="openEditUpdate(row)">
                    {{ t('common.edit') }}
                  </TxButton>
                  <TxButton variant="danger" size="sm" @click="deleteUpdateTarget = row">
                    {{ t('common.delete') }}
                  </TxButton>
                </div>
              </template>
            </ConsoleTable>
          </ConsoleSection>
        </div>
      </TxTabItem>

      <TxTabItem name="exchange">
        <template #name>
          {{ t('admin.tabExchange') }}
        </template>
        <div class="console-form-stack ReleasesTab">
          <ConsoleStatGrid :items="exchangeStats" :loading="exchangeLoading" :skeleton-count="3" />
          <ConsoleSection :title="t('admin.exchangeTitle')" :description="t('admin.exchangeDesc')" :padded="false">
            <div class="ExchangeSearch">
              <ConsoleFormField :label="t('common.search')" for-id="fx-q">
                <TuffInput id="fx-q" v-model="exchangeSearch" placeholder="CNY, EUR, JPY…" />
              </ConsoleFormField>
            </div>
            <ConsoleTable
              :columns="exchangeColumns"
              :rows="exchangeRows.rows"
              row-key="currency"
              :loading="exchangeLoading"
              :filtered="Boolean(exchangeSearch.trim())"
              :page="exchangePage"
              :limit="exchangeLimit"
              :total="exchangeRows.total"
              :page-sizes="[10, 20, 50]"
              @retry="loadExchange"
              @clear-filters="exchangeSearch = ''"
              @update:page="exchangePage = $event"
              @update:limit="exchangeLimit = $event; exchangePage = 1"
            >
              <template #cell-currency="{ row }">
                <span class="console-mono">{{ row.currency }}</span>
              </template>
              <template #cell-rate="{ row }">
                <span class="console-mono">{{ Number(row.rate).toFixed(4) }}</span>
              </template>
            </ConsoleTable>
          </ConsoleSection>

          <ConsoleSection
            :title="t('admin.exchangeHistoryTitle')"
            :description="t('admin.exchangeHistoryDesc')"
            :padded="false"
          >
            <ConsoleTable
              :columns="exchangeHistoryColumns"
              :rows="exchangeHistory"
              row-key="id"
              :loading="exchangeLoading"
              :page="1"
              :limit="10"
              :total="exchangeHistory.length"
              @retry="loadExchange"
            >
              <template #cell-id="{ row }">
                <span class="console-mono">{{ row.id.slice(0, 12) }}</span>
              </template>
              <template #cell-baseCurrency="{ row }">
                <TxTag :label="row.baseCurrency" size="sm" variant="soft" />
              </template>
              <template #cell-fetchedAt="{ row }">
                {{ formatDateTime(row.fetchedAt, locale) }}
              </template>
              <template #cell-providerUpdatedAt="{ row }">
                {{ formatDateTime(row.providerUpdatedAt, locale) }}
              </template>
            </ConsoleTable>
          </ConsoleSection>
        </div>
      </TxTabItem>
    </TxTabs>

    <TxModal
      v-model="releaseModalOpen"
      :title="editingRelease ? t('admin.editRelease') : t('admin.newRelease')"
      :close-label="t('common.close')"
      width="540px"
    >
      <div class="console-form-stack">
        <div class="console-form-grid">
          <ConsoleFormField :label="t('admin.releaseTag')" for-id="rel-tag">
            <TuffInput id="rel-tag" v-model="releaseForm.tag" :disabled="Boolean(editingRelease)" />
          </ConsoleFormField>
          <ConsoleFormField :label="t('admin.releaseChannel')">
            <TxSelect v-model="releaseForm.channel" :options="releaseChannelSelect" />
          </ConsoleFormField>
        </div>
        <ConsoleFormField :label="t('admin.releaseName')" for-id="rel-name">
          <TuffInput id="rel-name" v-model="releaseForm.name" />
        </ConsoleFormField>
        <ConsoleFormField :label="`${t('admin.releaseNotes')} (EN)`" for-id="rel-notes-en">
          <TxTextarea id="rel-notes-en" v-model="releaseForm.notesEn" :rows="3" />
        </ConsoleFormField>
        <ConsoleFormField :label="`${t('admin.releaseNotes')} (ZH)`" for-id="rel-notes-zh">
          <TxTextarea id="rel-notes-zh" v-model="releaseForm.notesZh" :rows="3" />
        </ConsoleFormField>
      </div>
      <template #footer>
        <TxButton variant="secondary" size="sm" @click="releaseModalOpen = false">
          {{ t('common.cancel') }}
        </TxButton>
        <TxButton variant="primary" size="sm" :loading="savingRelease" :disabled="!releaseForm.tag.trim()" @click="saveRelease">
          {{ t('common.save') }}
        </TxButton>
      </template>
    </TxModal>

    <TxModal
      v-model="updateModalOpen"
      :title="editingUpdate ? t('admin.editUpdate') : t('admin.newUpdate')"
      :close-label="t('common.close')"
      width="540px"
    >
      <div class="console-form-stack">
        <div class="console-form-grid">
          <ConsoleFormField :label="t('admin.updateType')">
            <TxSelect v-model="updateForm.type" :options="updateTypeOptions" />
          </ConsoleFormField>
          <ConsoleFormField :label="t('admin.updateScope')">
            <TxSelect v-model="updateForm.scope" :options="scopeOptions" />
          </ConsoleFormField>
          <ConsoleFormField :label="t('admin.releaseChannel')">
            <TxSelect v-model="updateForm.channel" :options="releaseChannelSelect" />
          </ConsoleFormField>
        </div>
        <div class="console-form-grid">
          <ConsoleFormField :label="`${t('admin.updateTitle')} (EN)`" for-id="upd-title-en">
            <TuffInput id="upd-title-en" v-model="updateForm.titleEn" />
          </ConsoleFormField>
          <ConsoleFormField :label="`${t('admin.updateTitle')} (ZH)`" for-id="upd-title-zh">
            <TuffInput id="upd-title-zh" v-model="updateForm.titleZh" />
          </ConsoleFormField>
        </div>
        <ConsoleFormField :label="`${t('admin.updateSummary')} (EN)`" for-id="upd-summary-en">
          <TxTextarea id="upd-summary-en" v-model="updateForm.summaryEn" :rows="2" />
        </ConsoleFormField>
        <ConsoleFormField :label="`${t('admin.updateSummary')} (ZH)`" for-id="upd-summary-zh">
          <TxTextarea id="upd-summary-zh" v-model="updateForm.summaryZh" :rows="2" />
        </ConsoleFormField>
        <ConsoleFormField :label="t('admin.updateLink')" for-id="upd-link">
          <TuffInput id="upd-link" v-model="updateForm.link" />
        </ConsoleFormField>
      </div>
      <template #footer>
        <TxButton variant="secondary" size="sm" @click="updateModalOpen = false">
          {{ t('common.cancel') }}
        </TxButton>
        <TxButton
          variant="primary"
          size="sm"
          :loading="savingUpdate"
          :disabled="!updateForm.titleEn.trim() && !updateForm.titleZh.trim()"
          @click="saveUpdate"
        >
          {{ t('common.save') }}
        </TxButton>
      </template>
    </TxModal>

    <ConsoleConfirmDialog
      :open="Boolean(deleteReleaseTarget)"
      :title="t('admin.deleteReleaseTitle')"
      :description="t('admin.deleteReleaseDesc', { tag: deleteReleaseTarget?.tag || '' })"
      :loading="deletingRelease"
      @update:open="!$event && (deleteReleaseTarget = null)"
      @confirm="confirmDeleteRelease"
    />

    <ConsoleConfirmDialog
      :open="Boolean(deleteUpdateTarget)"
      :title="t('admin.deleteUpdateTitle')"
      :description="t('admin.deleteUpdateDesc', { title: resolveLocalizedText(deleteUpdateTarget?.title, locale) })"
      :loading="deletingUpdate"
      @update:open="!$event && (deleteUpdateTarget = null)"
      @confirm="confirmDeleteUpdate"
    />
  </ConsolePageShell>
</template>

<style scoped>
.ReleasesTab {
  padding-top: 12px;
}

.ExchangeSearch {
  padding: 14px 20px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
}
</style>
