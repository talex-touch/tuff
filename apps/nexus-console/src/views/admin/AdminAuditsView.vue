<script setup lang="ts">
import type { DataTableColumn } from '@talex-touch/tuffex/data-table'
import { TxAlert } from '@talex-touch/tuffex/alert'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxEmptyState } from '@talex-touch/tuffex/empty-state'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxSelect } from '@talex-touch/tuffex/select'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { TxStatusBadge } from '@talex-touch/tuffex/status-badge'
import { TxTag } from '@talex-touch/tuffex/tag'
import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { consoleApi } from '@/api/endpoints'
import { resolveErrorMessage } from '@/api/http'
import type { AdminAuditItem } from '@/api/types'
import ConsoleFilterBar from '@/components/ConsoleFilterBar.vue'
import ConsoleFormField from '@/components/ConsoleFormField.vue'
import ConsolePageShell from '@/components/ConsolePageShell.vue'
import ConsoleSection from '@/components/ConsoleSection.vue'
import ConsoleTable from '@/components/ConsoleTable.vue'
import { useConsoleList } from '@/composables/useConsoleList'
import { formatDateTime } from '@/utils/format'

const { t, locale } = useI18n()

const HIGH_RISK_ACTIONS = new Set([
  'user.role.update',
  'user.role.bootstrap',
  'admin.bootstrap.promote',
  'plugin.scan_waiver.create',
  'plugin.scan-waiver.create',
  'user.deletion.request',
  'user.deletion.execute',
  'user.status.update',
])

const feedback = ref<{ type: 'success' | 'error' | 'info', message: string } | null>(null)
const exportingFormat = ref<'json' | 'csv' | null>(null)
const lastExportHeadHash = ref<string | null>(null)

const actionOptions = computed(() => [
  { value: '', label: t('common.all') },
  { value: 'user.role.update', label: 'user.role.update' },
  { value: 'user.role.bootstrap', label: 'user.role.bootstrap' },
  { value: 'user.status.update', label: 'user.status.update' },
  { value: 'user.profile.update', label: 'user.profile.update' },
  { value: 'user.deletion.request', label: 'user.deletion.request' },
  { value: 'plugin.scan_waiver.create', label: 'plugin.scan_waiver.create' },
  { value: 'plugin.scan_waiver.revoke', label: 'plugin.scan_waiver.revoke' },
  { value: 'store.plugin.status.update', label: 'store.plugin.status.update' },
  { value: 'store.review.status.update', label: 'store.review.status.update' },
  { value: 'ai.provider.create', label: 'ai.provider.create' },
  { value: 'ai.provider.update', label: 'ai.provider.update' },
  { value: 'ai.provider.delete', label: 'ai.provider.delete' },
  { value: 'ai.scene.create', label: 'ai.scene.create' },
  { value: 'ai.scene.update', label: 'ai.scene.update' },
  { value: 'ai.scene.delete', label: 'ai.scene.delete' },
  { value: 'exchange.rates.refresh', label: 'exchange.rates.refresh' },
  { value: 'maintenance.telemetry_retention.run', label: 'maintenance.telemetry_retention.run' },
])

const targetTypeOptions = computed(() => [
  { value: '', label: t('common.all') },
  { value: 'user', label: 'user' },
  { value: 'plugin', label: 'plugin' },
  { value: 'plugin_scan_waiver', label: 'plugin_scan_waiver' },
  { value: 'review', label: 'review' },
  { value: 'ai_provider', label: 'ai_provider' },
  { value: 'ai_scene', label: 'ai_scene' },
  { value: 'telemetry_retention', label: 'telemetry_retention' },
  { value: 'exchange', label: 'exchange' },
])

const auditList = useConsoleList<AdminAuditItem, {
  search: string
  action: string
  targetType: string
  adminUserId: string
  from: string
  to: string
}>({
  defaults: {
    search: '',
    action: '',
    targetType: '',
    adminUserId: '',
    from: '',
    to: '',
  },
  defaultLimit: 20,
  pageSizes: [10, 20, 50, 100],
  debounceKeys: ['search', 'adminUserId', 'from', 'to'],
  fetch: async ({ page, limit, filters }) => {
    const res = await consoleApi.listAdminAudits({
      page,
      limit,
      search: filters.search || undefined,
      action: filters.action || undefined,
      targetType: filters.targetType || undefined,
      adminUserId: filters.adminUserId || undefined,
      from: filters.from || undefined,
      to: filters.to || undefined,
    })
    return {
      rows: res.audits ?? [],
      total: res.pagination?.total ?? 0,
    }
  },
})

const columns = computed<DataTableColumn<AdminAuditItem>[]>(() => [
  { key: 'createdAt', title: t('admin.auditTimestampCol'), minWidth: 150 },
  { key: 'admin', title: t('admin.auditAdminCol'), minWidth: 180 },
  { key: 'action', title: t('admin.auditActionCol'), minWidth: 210 },
  { key: 'target', title: t('admin.auditTargetCol'), minWidth: 180 },
  { key: 'ip', title: t('admin.auditIpCol'), minWidth: 120 },
  { key: 'metadata', title: t('admin.auditMetadataCol'), minWidth: 200 },
])

function isHighRisk(action: string): boolean {
  return HIGH_RISK_ACTIONS.has(action)
}

function formatMetadataSummary(metadata: Record<string, unknown> | null): string {
  if (!metadata)
    return '—'
  const entries = Object.entries(metadata).slice(0, 3)
  if (!entries.length)
    return '—'
  return entries
    .map(([key, value]) => `${key}=${typeof value === 'object' ? JSON.stringify(value) : String(value)}`)
    .join(', ')
}

function triggerFileDownload(content: string, contentType: string, filename: string): void {
  if (!hasWindow() || !hasDocument())
    return
  const blob = new Blob([content], { type: contentType })
  const url = window.URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.URL.revokeObjectURL(url)
}

async function exportAudits(format: 'json' | 'csv') {
  exportingFormat.value = format
  feedback.value = null
  try {
    const query = {
      format,
      search: auditList.filters.search || undefined,
      action: auditList.filters.action || undefined,
      targetType: auditList.filters.targetType || undefined,
      adminUserId: auditList.filters.adminUserId || undefined,
      from: auditList.filters.from || undefined,
      to: auditList.filters.to || undefined,
    }
    const stamp = new Date().toISOString().slice(0, 10)
    if (format === 'csv') {
      const csv = await consoleApi.exportAdminAudits({ ...query, format: 'csv' }) as string
      const rowCount = Math.max(0, csv.trim().split('\n').length - 1)
      triggerFileDownload(csv, 'text/csv; charset=utf-8', `tuff-admin-audits-${stamp}.csv`)
      feedback.value = {
        type: 'success',
        message: t('admin.auditsExportSuccess', { count: rowCount }),
      }
    }
    else {
      const payload = await consoleApi.exportAdminAudits({ ...query, format: 'json' })
      if (typeof payload !== 'string') {
        lastExportHeadHash.value = payload.headHash
        triggerFileDownload(
          JSON.stringify(payload, null, 2),
          'application/json; charset=utf-8',
          `tuff-admin-audits-${stamp}.json`,
        )
        feedback.value = {
          type: 'success',
          message: t('admin.auditsExportSuccess', { count: payload.total }),
        }
      }
    }
  }
  catch (cause) {
    feedback.value = {
      type: 'error',
      message: resolveErrorMessage(cause, t('common.unknownError')),
    }
  }
  finally {
    exportingFormat.value = null
  }
}
</script>

<template>
  <ConsolePageShell :title="t('admin.auditsTitle')" :description="t('admin.auditsDesc')">
    <template #actions>
      <TxButton
        variant="secondary"
        size="sm"
        icon="i-carbon-download"
        :loading="exportingFormat === 'json'"
        :disabled="exportingFormat !== null"
        @click="exportAudits('json')"
      >
        {{ t('admin.auditsExportJson') }}
      </TxButton>
      <TxButton
        variant="secondary"
        size="sm"
        icon="i-carbon-document-export"
        :loading="exportingFormat === 'csv'"
        :disabled="exportingFormat !== null"
        @click="exportAudits('csv')"
      >
        {{ t('admin.auditsExportCsv') }}
      </TxButton>
      <TxButton variant="secondary" size="sm" icon="i-carbon-renew" @click="auditList.refresh()">
        {{ t('common.refresh') }}
      </TxButton>
    </template>

    <TxAlert
      v-if="feedback"
      :type="feedback.type"
      :message="feedback.message"
      closable
      @close="feedback = null"
    />

    <TxAlert
      v-if="lastExportHeadHash"
      type="info"
      :message="t('admin.auditsChainHead', { head: lastExportHeadHash })"
      closable
      @close="lastExportHeadHash = null"
    />

    <ConsoleFilterBar :active="auditList.hasActiveFilters.value" @clear="auditList.clearFilters()">
      <ConsoleFormField :label="t('common.search')" for-id="admin-audits-search">
        <TxInput
          id="admin-audits-search"
          v-model="auditList.filters.search"
          :placeholder="t('admin.auditsSearchPlaceholder')"
        />
      </ConsoleFormField>
      <ConsoleFormField :label="t('admin.auditsActionFilter')">
        <TxSelect v-model="auditList.filters.action" :options="actionOptions" />
      </ConsoleFormField>
      <ConsoleFormField :label="t('admin.auditsTargetTypeFilter')">
        <TxSelect v-model="auditList.filters.targetType" :options="targetTypeOptions" />
      </ConsoleFormField>
      <ConsoleFormField :label="t('admin.auditsAdminFilter')" for-id="admin-audits-admin-id">
        <TxInput
          id="admin-audits-admin-id"
          v-model="auditList.filters.adminUserId"
          :placeholder="t('admin.auditsAdminPlaceholder')"
        />
      </ConsoleFormField>
      <ConsoleFormField :label="t('admin.auditsFromFilter')" for-id="admin-audits-from">
        <TxInput
          id="admin-audits-from"
          v-model="auditList.filters.from"
          placeholder="2026-01-01T00:00:00Z"
        />
      </ConsoleFormField>
      <ConsoleFormField :label="t('admin.auditsToFilter')" for-id="admin-audits-to">
        <TxInput
          id="admin-audits-to"
          v-model="auditList.filters.to"
          placeholder="2026-12-31T23:59:59Z"
        />
      </ConsoleFormField>
    </ConsoleFilterBar>

    <ConsoleSection :padded="false">
      <div v-if="auditList.loading.value && !auditList.rows.value.length" class="AuditsSkeleton" aria-busy="true">
        <TxSkeleton width="100%" :height="28" :radius="6" />
        <TxSkeleton width="94%" :height="28" :radius="6" />
        <TxSkeleton width="88%" :height="28" :radius="6" />
      </div>
      <div v-else-if="!auditList.loading.value && !auditList.error.value && !auditList.rows.value.length && !auditList.hasActiveFilters.value" class="AuditsEmpty">
        <TxEmptyState variant="no-data" size="sm" :title="t('common.noData')" description="" />
      </div>
      <ConsoleTable
        v-else
        :columns="columns"
        :rows="auditList.rows.value"
        row-key="id"
        :loading="auditList.loading.value"
        :refreshing="auditList.refreshing.value"
        :error="auditList.error.value"
        :filtered="auditList.hasActiveFilters.value"
        :page="auditList.page.value"
        :limit="auditList.limit.value"
        :total="auditList.total.value"
        :page-sizes="auditList.pageSizes"
        @retry="auditList.refresh()"
        @clear-filters="auditList.clearFilters()"
        @update:page="auditList.setPage($event)"
        @update:limit="auditList.setLimit($event)"
      >
        <template #cell-createdAt="{ row }">
          <span class="console-mono">{{ formatDateTime(row.createdAt, locale) }}</span>
        </template>
        <template #cell-admin="{ row }">
          <div>
            <div>{{ row.adminName || row.adminEmail || row.adminUserId }}</div>
            <div v-if="row.adminEmail && row.adminName" class="console-muted">
              {{ row.adminEmail }}
            </div>
          </div>
        </template>
        <template #cell-action="{ row }">
          <div class="AuditsActionCell">
            <TxTag :label="row.action" size="sm" :variant="isHighRisk(row.action) ? 'soft' : 'plain'" />
            <TxStatusBadge
              v-if="isHighRisk(row.action)"
              :text="t('admin.auditHighRisk')"
              status="warning"
              size="sm"
            />
          </div>
        </template>
        <template #cell-target="{ row }">
          <div>
            <div>{{ row.targetLabel || row.targetId || '—' }}</div>
            <div v-if="row.targetType" class="console-muted console-mono">
              {{ row.targetType }}
            </div>
          </div>
        </template>
        <template #cell-ip="{ row }">
          <span class="console-mono">{{ row.ip || '—' }}</span>
        </template>
        <template #cell-metadata="{ row }">
          <span class="console-muted console-mono">{{ formatMetadataSummary(row.metadata) }}</span>
        </template>
      </ConsoleTable>
    </ConsoleSection>
  </ConsolePageShell>
</template>

<style scoped>
.AuditsSkeleton {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 20px;
}

.AuditsEmpty {
  padding: 24px 20px;
}

.AuditsActionCell {
  display: inline-flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
</style>
