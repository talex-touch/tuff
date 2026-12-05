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
import { computed, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { consoleApi } from '@/api/endpoints'
import { resolveErrorMessage } from '@/api/http'
import type {
  AdminPluginScanWaiverItem,
  AdminStoreReviewItem,
  DashboardPluginItem,
  PluginScanWaiverRuleId,
} from '@/api/types'
import ConsoleConfirmDialog from '@/components/ConsoleConfirmDialog.vue'
import ConsoleFilterBar from '@/components/ConsoleFilterBar.vue'
import ConsoleFormField from '@/components/ConsoleFormField.vue'
import ConsolePageShell from '@/components/ConsolePageShell.vue'
import ConsoleSection from '@/components/ConsoleSection.vue'
import ConsoleTable from '@/components/ConsoleTable.vue'
import { sliceClientPage, useConsoleList } from '@/composables/useConsoleList'
import { formatDateTime } from '@/utils/format'

const { t, locale } = useI18n()

const activeTab = ref<'plugins' | 'reviews' | 'waivers'>('plugins')
const feedback = ref<{ type: 'success' | 'error', message: string } | null>(null)

const rejectTarget = ref<{ plugin: DashboardPluginItem, status: 'rejected' | 'draft' } | null>(null)
const rejectReason = ref('')
const acting = ref(false)

const pluginStatusOptions = computed(() => [
  { value: '', label: t('common.all') },
  { value: 'pending', label: t('common.pending') },
  { value: 'approved', label: t('common.approved') },
  { value: 'rejected', label: t('common.rejected') },
  { value: 'draft', label: t('common.draft') },
])

const waiverRuleOptions: Array<{ value: PluginScanWaiverRuleId, label: string }> = [
  { value: 'PLUGIN_SCAN_PRODUCTION_DEV_SOURCE', label: 'PLUGIN_SCAN_PRODUCTION_DEV_SOURCE' },
  { value: 'PLUGIN_SCAN_DYNAMIC_EXECUTION', label: 'PLUGIN_SCAN_DYNAMIC_EXECUTION' },
  { value: 'PLUGIN_SCAN_NATIVE_BINARY', label: 'PLUGIN_SCAN_NATIVE_BINARY' },
  { value: 'PLUGIN_SCAN_PERMISSION_MISMATCH', label: 'PLUGIN_SCAN_PERMISSION_MISMATCH' },
  { value: 'PLUGIN_SCAN_FILE_LIMIT_EXCEEDED', label: 'PLUGIN_SCAN_FILE_LIMIT_EXCEEDED' },
]

const pluginQueue = useConsoleList<DashboardPluginItem, { q: string, status: string }>({
  defaults: { q: '', status: '' },
  defaultLimit: 10,
  pageSizes: [10, 20, 50],
  debounceKeys: ['q'],
  fetch: async ({ page, limit, filters }) => {
    const res = await consoleApi.listAdminStorePlugins({
      page,
      limit,
      q: filters.q || undefined,
      status: filters.status || undefined,
    })
    return {
      rows: res.plugins ?? [],
      total: res.pagination?.total ?? 0,
    }
  },
})

const reviewsQueue = useConsoleList<AdminStoreReviewItem, Record<string, never>>({
  defaults: {},
  defaultLimit: 20,
  pageSizes: [10, 20, 50],
  fetch: async ({ page, limit }) => {
    const res = await consoleApi.listPendingStoreReviews({ limit, offset: (page - 1) * limit })
    return {
      rows: res.reviews ?? [],
      total: res.total ?? 0,
    }
  },
})

const waiversCache = ref<AdminPluginScanWaiverItem[] | null>(null)
const waiverModalOpen = ref(false)
const savingWaiver = ref(false)
const revokeWaiverTarget = ref<AdminPluginScanWaiverItem | null>(null)
const revokingWaiver = ref(false)

const waiverForm = reactive({
  artifactSha256: '',
  ruleId: 'PLUGIN_SCAN_NATIVE_BINARY' as PluginScanWaiverRuleId,
  reason: '',
  expiresInDays: '14',
  ticket: '',
})

const waiversQueue = useConsoleList<AdminPluginScanWaiverItem, { q: string }>({
  defaults: { q: '' },
  defaultLimit: 10,
  pageSizes: [10, 20, 50],
  debounceKeys: ['q'],
  fetch: async ({ page, limit, filters }) => {
    if (!waiversCache.value) {
      const res = await consoleApi.listPluginScanWaivers()
      waiversCache.value = res.waivers ?? []
    }
    const q = filters.q.trim().toLowerCase()
    const filtered = q
      ? waiversCache.value.filter(w =>
          `${w.artifactSha256} ${w.ruleId} ${w.reason} ${w.ticket ?? ''}`.toLowerCase().includes(q),
        )
      : waiversCache.value
    return sliceClientPage(filtered, page, limit)
  },
})

const waiverColumns = computed<DataTableColumn<AdminPluginScanWaiverItem>[]>(() => [
  { key: 'ruleId', title: t('admin.waiverRuleCol'), minWidth: 210 },
  { key: 'artifactSha256', title: t('admin.waiverArtifactCol'), minWidth: 160 },
  { key: 'reason', title: t('admin.waiverReasonCol'), minWidth: 200 },
  { key: 'status', title: t('common.status'), minWidth: 100 },
  { key: 'expiresAt', title: t('admin.waiverExpiresCol'), minWidth: 150 },
  { key: 'actions', title: t('common.actions'), type: 'actions', align: 'right', minWidth: 110 },
])

function resolveWaiverState(row: AdminPluginScanWaiverItem): 'revoked' | 'expired' | 'active' {
  if (row.revokedAt)
    return 'revoked'
  if (Date.parse(row.expiresAt) <= Date.now())
    return 'expired'
  return 'active'
}

function openCreateWaiver() {
  waiverForm.artifactSha256 = ''
  waiverForm.ruleId = 'PLUGIN_SCAN_NATIVE_BINARY'
  waiverForm.reason = ''
  waiverForm.expiresInDays = '14'
  waiverForm.ticket = ''
  waiverModalOpen.value = true
}

async function submitCreateWaiver() {
  const sha = waiverForm.artifactSha256.trim().toLowerCase()
  const reason = waiverForm.reason.trim()
  const days = Math.max(1, Number(waiverForm.expiresInDays) || 14)
  if (!sha || !reason)
    return
  savingWaiver.value = true
  feedback.value = null
  try {
    await consoleApi.createPluginScanWaiver({
      artifactSha256: sha,
      ruleId: waiverForm.ruleId,
      reason,
      expiresAt: new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString(),
      ticket: waiverForm.ticket.trim() || undefined,
    })
    waiverModalOpen.value = false
    waiversCache.value = null
    await waiversQueue.refresh()
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
  finally {
    savingWaiver.value = false
  }
}

async function confirmRevokeWaiver() {
  if (!revokeWaiverTarget.value)
    return
  revokingWaiver.value = true
  feedback.value = null
  try {
    await consoleApi.revokePluginScanWaiver(revokeWaiverTarget.value.id)
    revokeWaiverTarget.value = null
    waiversCache.value = null
    await waiversQueue.refresh()
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
  finally {
    revokingWaiver.value = false
  }
}

function refreshAllQueues() {
  waiversCache.value = null
  void pluginQueue.refresh()
  void reviewsQueue.refresh()
  void waiversQueue.refresh()
}

const pluginColumns = computed<DataTableColumn<DashboardPluginItem>[]>(() => [
  { key: 'name', title: t('dashboard.pluginName'), minWidth: 200 },
  { key: 'category', title: t('dashboard.pluginCategory'), minWidth: 110 },
  { key: 'status', title: t('common.status'), minWidth: 110 },
  { key: 'updatedAt', title: t('common.updatedAt'), minWidth: 150 },
  { key: 'actions', title: t('common.actions'), type: 'actions', align: 'right', minWidth: 240 },
])

const reviewColumns = computed<DataTableColumn<AdminStoreReviewItem>[]>(() => [
  { key: 'plugin', title: t('admin.pluginCol'), minWidth: 160 },
  { key: 'rating', title: t('admin.ratingCol'), align: 'right', minWidth: 80 },
  { key: 'comment', title: t('admin.commentCol'), minWidth: 240 },
  { key: 'createdAt', title: t('common.createdAt'), minWidth: 150 },
  { key: 'actions', title: t('common.actions'), type: 'actions', align: 'right', minWidth: 170 },
])

async function approvePlugin(plugin: DashboardPluginItem) {
  acting.value = true
  try {
    await consoleApi.updateAdminStorePluginStatus(plugin.id, { status: 'approved' })
    await pluginQueue.refresh()
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
  finally {
    acting.value = false
  }
}

async function submitRejectOrTakedown() {
  if (!rejectTarget.value)
    return
  acting.value = true
  try {
    await consoleApi.updateAdminStorePluginStatus(rejectTarget.value.plugin.id, {
      status: rejectTarget.value.status,
      reason: rejectReason.value.trim() || undefined,
    })
    rejectTarget.value = null
    rejectReason.value = ''
    await pluginQueue.refresh()
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
  finally {
    acting.value = false
  }
}

async function moderateReview(review: AdminStoreReviewItem, status: 'approved' | 'rejected') {
  try {
    await consoleApi.updateStoreReviewStatus(review.id, status)
    await reviewsQueue.refresh()
  }
  catch (cause) {
    feedback.value = { type: 'error', message: resolveErrorMessage(cause, t('common.unknownError')) }
  }
}
</script>

<template>
  <ConsolePageShell :title="t('admin.storeTitle')">
    <template #actions>
      <TxButton
        v-if="activeTab === 'waivers'"
        variant="primary"
        size="sm"
        icon="i-carbon-add"
        @click="openCreateWaiver"
      >
        {{ t('admin.newScanWaiver') }}
      </TxButton>
      <TxButton
        variant="secondary"
        size="sm"
        icon="i-carbon-renew"
        @click="refreshAllQueues"
      >
        {{ t('common.refresh') }}
      </TxButton>
    </template>

    <TxAlert v-if="feedback" :type="feedback.type" :message="feedback.message" closable @close="feedback = null" />

    <TxTabs v-model="activeTab">
      <TxTabItem name="plugins">
        <template #name>
{{ t('admin.tabPluginQueue') }}
</template>
        <div class="console-form-stack StoreTabPanel">
          <ConsoleFilterBar :active="pluginQueue.hasActiveFilters.value" @clear="pluginQueue.clearFilters()">
            <ConsoleFormField :label="t('common.search')" for-id="store-plugins-q">
              <TuffInput id="store-plugins-q" v-model="pluginQueue.filters.q" :placeholder="t('common.search')" />
            </ConsoleFormField>
            <ConsoleFormField :label="t('common.status')">
              <TxSelect v-model="pluginQueue.filters.status" :options="pluginStatusOptions" />
            </ConsoleFormField>
          </ConsoleFilterBar>
          <ConsoleSection :padded="false">
            <ConsoleTable
              :columns="pluginColumns"
              :rows="pluginQueue.rows.value"
              row-key="id"
              :loading="pluginQueue.loading.value"
              :refreshing="pluginQueue.refreshing.value"
              :error="pluginQueue.error.value"
              :filtered="pluginQueue.hasActiveFilters.value"
              :page="pluginQueue.page.value"
              :limit="pluginQueue.limit.value"
              :total="pluginQueue.total.value"
              :page-sizes="pluginQueue.pageSizes"
              @retry="pluginQueue.refresh()"
              @clear-filters="pluginQueue.clearFilters()"
              @update:page="pluginQueue.setPage($event)"
              @update:limit="pluginQueue.setLimit($event)"
            >
              <template #cell-name="{ row }">
                <div>
                  <div>{{ row.name }}</div>
                  <div class="console-muted console-mono">
{{ row.slug }}
</div>
                </div>
              </template>
              <template #cell-status="{ row }">
                <TxStatusBadge
                  :text="row.status"
                  :status="row.status === 'approved' ? 'success' : row.status === 'pending' ? 'warning' : row.status === 'rejected' ? 'danger' : 'muted'"
                  size="sm"
                />
              </template>
              <template #cell-updatedAt="{ row }">
                {{ formatDateTime(row.updatedAt || row.createdAt, locale) }}
              </template>
              <template #cell-actions="{ row }">
                <div class="console-inline-actions">
                  <TxButton v-if="row.status !== 'approved'" variant="primary" size="sm" @click="approvePlugin(row)">
                    {{ t('admin.approve') }}
                  </TxButton>
                  <TxButton
                    v-if="row.status === 'pending'"
                    variant="danger"
                    size="sm"
                    @click="rejectTarget = { plugin: row, status: 'rejected' }"
                  >
                    {{ t('admin.reject') }}
                  </TxButton>
                  <TxButton
                    v-if="row.status === 'approved'"
                    variant="danger"
                    size="sm"
                    @click="rejectTarget = { plugin: row, status: 'rejected' }"
                  >
                    {{ t('admin.takedown') }}
                  </TxButton>
                </div>
              </template>
            </ConsoleTable>
          </ConsoleSection>
        </div>
      </TxTabItem>

      <TxTabItem name="reviews">
        <template #name>
{{ t('admin.tabUserReviews') }}
</template>
        <div class="StoreTabPanel">
          <ConsoleSection :padded="false">
            <ConsoleTable
              :columns="reviewColumns"
              :rows="reviewsQueue.rows.value"
              row-key="id"
              :loading="reviewsQueue.loading.value"
              :refreshing="reviewsQueue.refreshing.value"
              :error="reviewsQueue.error.value"
              :page="reviewsQueue.page.value"
              :limit="reviewsQueue.limit.value"
              :total="reviewsQueue.total.value"
              :page-sizes="reviewsQueue.pageSizes"
              @retry="reviewsQueue.refresh()"
              @update:page="reviewsQueue.setPage($event)"
              @update:limit="reviewsQueue.setLimit($event)"
            >
              <template #cell-plugin="{ row }">
                {{ row.plugin?.name || row.pluginId }}
              </template>
              <template #cell-comment="{ row }">
                <div>
                  <div v-if="row.title" class="StoreReviewTitle">
                    {{ row.title }}
                  </div>
                  <div>{{ row.content || row.comment || '—' }}</div>
                  <div v-if="row.author?.name" class="console-muted">
                    {{ row.author.name }}
                  </div>
                </div>
              </template>
              <template #cell-createdAt="{ row }">
                {{ formatDateTime(row.createdAt, locale) }}
              </template>
              <template #cell-actions="{ row }">
                <div class="console-inline-actions">
                  <TxButton variant="primary" size="sm" @click="moderateReview(row, 'approved')">
                    {{ t('admin.approve') }}
                  </TxButton>
                  <TxButton variant="danger" size="sm" @click="moderateReview(row, 'rejected')">
                    {{ t('admin.reject') }}
                  </TxButton>
                </div>
              </template>
            </ConsoleTable>
          </ConsoleSection>
        </div>
      </TxTabItem>

      <TxTabItem name="waivers">
        <template #name>
          {{ t('admin.tabScanWaivers') }}
        </template>
        <div class="console-form-stack StoreTabPanel">
          <ConsoleFilterBar :active="waiversQueue.hasActiveFilters.value" @clear="waiversQueue.clearFilters()">
            <ConsoleFormField :label="t('common.search')" for-id="store-waivers-q">
              <TuffInput id="store-waivers-q" v-model="waiversQueue.filters.q" :placeholder="t('common.search')" />
            </ConsoleFormField>
          </ConsoleFilterBar>
          <ConsoleSection :padded="false">
            <ConsoleTable
              :columns="waiverColumns"
              :rows="waiversQueue.rows.value"
              row-key="id"
              :loading="waiversQueue.loading.value"
              :refreshing="waiversQueue.refreshing.value"
              :error="waiversQueue.error.value"
              :filtered="waiversQueue.hasActiveFilters.value"
              :page="waiversQueue.page.value"
              :limit="waiversQueue.limit.value"
              :total="waiversQueue.total.value"
              :page-sizes="waiversQueue.pageSizes"
              @retry="waiversCache = null; waiversQueue.refresh()"
              @clear-filters="waiversQueue.clearFilters()"
              @update:page="waiversQueue.setPage($event)"
              @update:limit="waiversQueue.setLimit($event)"
            >
              <template #cell-ruleId="{ row }">
                <TxTag :label="row.ruleId" size="sm" variant="soft" />
              </template>
              <template #cell-artifactSha256="{ row }">
                <span class="console-mono" :title="row.artifactSha256">{{ row.artifactSha256.slice(0, 16) }}…</span>
              </template>
              <template #cell-reason="{ row }">
                <div>
                  <div>{{ row.reason }}</div>
                  <div v-if="row.ticket" class="console-muted console-mono">
                    {{ row.ticket }}
                  </div>
                </div>
              </template>
              <template #cell-status="{ row }">
                <TxStatusBadge
                  :text="resolveWaiverState(row) === 'active'
                    ? t('common.active')
                    : resolveWaiverState(row) === 'revoked'
                      ? t('admin.waiverRevoked')
                      : t('admin.waiverExpired')"
                  :status="resolveWaiverState(row) === 'active' ? 'success' : resolveWaiverState(row) === 'revoked' ? 'danger' : 'muted'"
                  size="sm"
                />
              </template>
              <template #cell-expiresAt="{ row }">
                {{ formatDateTime(row.expiresAt, locale) }}
              </template>
              <template #cell-actions="{ row }">
                <TxButton
                  v-if="resolveWaiverState(row) === 'active'"
                  variant="danger"
                  size="sm"
                  @click="revokeWaiverTarget = row"
                >
                  {{ t('common.revoke') }}
                </TxButton>
              </template>
            </ConsoleTable>
          </ConsoleSection>
        </div>
      </TxTabItem>
    </TxTabs>

    <TxModal
      :model-value="Boolean(rejectTarget)"
      :title="t('admin.rejectReasonTitle')"
      :close-label="t('common.close')"
      width="460px"
      @update:model-value="!$event && (rejectTarget = null)"
    >
      <ConsoleFormField :label="t('admin.rejectReasonLabel')" for-id="reject-reason-input">
        <TxTextarea id="reject-reason-input" v-model="rejectReason" :rows="3" />
      </ConsoleFormField>
      <template #footer>
        <TxButton variant="secondary" size="sm" @click="rejectTarget = null">
          {{ t('common.cancel') }}
        </TxButton>
        <TxButton variant="danger" size="sm" :loading="acting" @click="submitRejectOrTakedown">
          {{ t('common.confirm') }}
        </TxButton>
      </template>
    </TxModal>

    <TxModal
      v-model="waiverModalOpen"
      :title="t('admin.newScanWaiver')"
      :close-label="t('common.close')"
      width="500px"
    >
      <div class="console-form-stack">
        <ConsoleFormField :label="t('admin.waiverArtifactCol')" for-id="waiver-sha">
          <TuffInput id="waiver-sha" v-model="waiverForm.artifactSha256" placeholder="64-char hex SHA-256" />
        </ConsoleFormField>
        <ConsoleFormField :label="t('admin.waiverRuleCol')">
          <TxSelect v-model="waiverForm.ruleId" :options="waiverRuleOptions" />
        </ConsoleFormField>
        <ConsoleFormField :label="t('admin.waiverReasonCol')" for-id="waiver-reason">
          <TxTextarea id="waiver-reason" v-model="waiverForm.reason" :rows="3" />
        </ConsoleFormField>
        <div class="console-form-grid">
          <ConsoleFormField :label="t('admin.waiverExpiresDaysLabel')" for-id="waiver-days">
            <TuffInput id="waiver-days" v-model="waiverForm.expiresInDays" type="number" />
          </ConsoleFormField>
          <ConsoleFormField :label="t('admin.waiverTicketLabel')" for-id="waiver-ticket">
            <TuffInput id="waiver-ticket" v-model="waiverForm.ticket" />
          </ConsoleFormField>
        </div>
      </div>
      <template #footer>
        <TxButton variant="secondary" size="sm" @click="waiverModalOpen = false">
          {{ t('common.cancel') }}
        </TxButton>
        <TxButton
          variant="primary"
          size="sm"
          :loading="savingWaiver"
          :disabled="!waiverForm.artifactSha256.trim() || !waiverForm.reason.trim()"
          @click="submitCreateWaiver"
        >
          {{ t('common.create') }}
        </TxButton>
      </template>
    </TxModal>

    <ConsoleConfirmDialog
      :open="Boolean(revokeWaiverTarget)"
      :title="t('admin.revokeWaiverTitle')"
      :description="t('admin.revokeWaiverDesc', {
        rule: revokeWaiverTarget?.ruleId || '',
        sha: revokeWaiverTarget?.artifactSha256?.slice(0, 12) || '',
      })"
      :loading="revokingWaiver"
      @update:open="!$event && (revokeWaiverTarget = null)"
      @confirm="confirmRevokeWaiver"
    />
  </ConsolePageShell>
</template>

<style scoped>
.StoreTabPanel {
  padding-top: 12px;
}

.StoreReviewTitle {
  font-weight: 600;
  color: var(--tx-text-color-primary);
}
</style>
