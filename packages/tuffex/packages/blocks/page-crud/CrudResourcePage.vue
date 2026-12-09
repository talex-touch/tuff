<script setup lang="ts" generic="T extends Record<string, any> = Record<string, any>">
import type { DataTableColumn, DataTableKey, TxSelectOption } from '@talex-touch/tuffex'
import { computed, ref } from 'vue'
import {
  TxButton,
  TxDataTable,
  TxDrawer,
  TxEmptyState,
  TxField,
  TxGrid,
  TxInput,
  TxPageHeader,
  TxPageShell,
  TxSection,
  TxSelect,
} from '@talex-touch/tuffex'

export interface CrudResourcePageProps<Row extends Record<string, any> = Record<string, any>> {
  title?: string
  description?: string
  columns: DataTableColumn<Row>[]
  rows: Row[]
  rowKey?: keyof Row | ((row: Row, index: number) => DataTableKey)
  loading?: boolean
  statusOptions?: TxSelectOption[]
  createLabel?: string
  searchPlaceholder?: string
  emptyTitle?: string
  emptyDescription?: string
}

const props = withDefaults(defineProps<CrudResourcePageProps<T>>(), {
  title: 'Resources',
  description: 'Search, filter, inspect, and manage items in one workspace.',
  loading: false,
  statusOptions: () => [
    { label: 'All statuses', value: 'all' },
    { label: 'Active', value: 'active' },
    { label: 'Draft', value: 'draft' },
    { label: 'Archived', value: 'archived' },
  ],
  createLabel: 'New item',
  searchPlaceholder: 'Search by name or identifier...',
  emptyTitle: 'No resources found',
  emptyDescription: 'Adjust your filters or create a new item to get started.',
})

const resolvedRowKey = computed(() => props.rowKey ?? ('id' as keyof T))

const emit = defineEmits<{
  create: [payload: { name: string, status: string, description: string }]
  refresh: []
  selectRow: [row: T]
  bulkDelete: [keys: DataTableKey[]]
}>()

const searchQuery = ref('')
const statusFilter = ref<string>('all')
const selectedKeys = ref<DataTableKey[]>([])
const createDrawerOpen = ref(false)
const draftName = ref('')
const draftStatus = ref('active')
const draftDescription = ref('')
const draftError = ref('')

const hasActiveFilters = computed(() =>
  searchQuery.value.trim().length > 0 || statusFilter.value !== 'all',
)

const filteredRows = computed<T[]>(() => {
  const query = searchQuery.value.trim().toLowerCase()
  return props.rows.filter((row) => {
    if (statusFilter.value !== 'all' && String(row.status ?? '').toLowerCase() !== statusFilter.value)
      return false
    if (!query)
      return true
    return Object.values(row).some(value =>
      value != null && String(value).toLowerCase().includes(query),
    )
  })
})

function resetFilters() {
  searchQuery.value = ''
  statusFilter.value = 'all'
}

function openCreateDrawer() {
  draftName.value = ''
  draftStatus.value = 'active'
  draftDescription.value = ''
  draftError.value = ''
  createDrawerOpen.value = true
}

function submitCreate() {
  const trimmedName = draftName.value.trim()
  if (!trimmedName) {
    draftError.value = 'Name is required.'
    return
  }
  draftError.value = ''
  emit('create', {
    name: trimmedName,
    status: draftStatus.value,
    description: draftDescription.value.trim(),
  })
  createDrawerOpen.value = false
}

function handleBulkDelete() {
  if (selectedKeys.value.length === 0)
    return
  emit('bulkDelete', [...selectedKeys.value])
  selectedKeys.value = []
}
</script>

<template>
  <TxPageShell padded>
    <template #header>
      <TxPageHeader :title="title" :description="description" spacing="base">
        <template #actions>
          <div class="flex flex-wrap items-center gap-2">
            <slot name="header-actions" />
            <TxButton variant="secondary" size="sm" :loading="loading" @click="emit('refresh')">
              Refresh
            </TxButton>
            <TxButton variant="primary" size="sm" @click="openCreateDrawer">
              {{ createLabel }}
            </TxButton>
          </div>
        </template>
      </TxPageHeader>
    </template>

    <template #filters>
      <TxSection surface="solid" padded>
        <div class="flex flex-wrap items-end justify-between gap-3">
          <div class="min-w-0 flex-1">
            <TxGrid variant="2-1" gap="md">
              <TxField label="Search" for-id="crud-search-input">
                <TxInput
                  id="crud-search-input"
                  v-model="searchQuery"
                  :placeholder="searchPlaceholder"
                  clearable
                />
              </TxField>

              <TxField label="Status" for-id="crud-status-select">
                <TxSelect
                  id="crud-status-select"
                  v-model="statusFilter"
                  :options="statusOptions"
                  placeholder="Filter status"
                />
              </TxField>
            </TxGrid>
          </div>

          <div class="flex shrink-0 items-center gap-2">
            <TxButton
              v-if="hasActiveFilters"
              variant="ghost"
              size="sm"
              @click="resetFilters"
            >
              Reset
            </TxButton>
            <TxButton
              v-if="selectedKeys.length > 0"
              variant="danger"
              size="sm"
              @click="handleBulkDelete"
            >
              Delete ({{ selectedKeys.length }})
            </TxButton>
          </div>
        </div>
      </TxSection>
    </template>

    <TxSection
      :title="`All items (${filteredRows.length})`"
      surface="solid"
      padded
    >
      <template #actions>
        <slot name="table-actions" :selected-keys="selectedKeys" :count="filteredRows.length" />
      </template>

      <TxDataTable
        v-if="loading || filteredRows.length > 0"
        v-model:selected-keys="selectedKeys"
        :columns="columns"
        :data="filteredRows"
        :row-key="resolvedRowKey"
        :loading="loading"
        loading-variant="skeleton"
        selectable
        interactive-rows
        highlight-selected
        @row-click="({ row }) => emit('selectRow', row)"
      >
        <template #empty>
          <TxEmptyState
            :preset="hasActiveFilters ? 'search-empty' : 'no-data'"
            :title="emptyTitle"
            :description="emptyDescription"
            size="sm"
            :primary-action="hasActiveFilters
              ? { label: 'Reset filters', variant: 'secondary', size: 'sm' }
              : { label: createLabel, variant: 'primary', size: 'sm' }"
            @primary="hasActiveFilters ? resetFilters() : openCreateDrawer()"
          />
        </template>
      </TxDataTable>

      <TxEmptyState
        v-else
        :preset="hasActiveFilters ? 'search-empty' : 'no-data'"
        :title="emptyTitle"
        :description="emptyDescription"
        size="md"
        :primary-action="hasActiveFilters
          ? { label: 'Reset filters', variant: 'secondary', size: 'sm' }
          : { label: createLabel, variant: 'primary', size: 'sm' }"
        @primary="hasActiveFilters ? resetFilters() : openCreateDrawer()"
      />
    </TxSection>

    <TxDrawer
      v-model:visible="createDrawerOpen"
      :title="createLabel"
      size="460px"
      direction="right"
      show-footer
    >
      <form id="crud-create-form" class="flex flex-col gap-4" @submit.prevent="submitCreate">
        <TxField
          label="Name"
          for-id="crud-draft-name"
          required
          :error="draftError"
          :validation="draftError ? 'error' : 'default'"
        >
          <TxInput
            id="crud-draft-name"
            v-model="draftName"
            placeholder="Enter a clear resource name"
          />
        </TxField>

        <TxField label="Status" for-id="crud-draft-status">
          <TxSelect
            id="crud-draft-status"
            v-model="draftStatus"
            :options="statusOptions.filter(option => option.value !== 'all')"
          />
        </TxField>

        <TxField
          label="Description"
          for-id="crud-draft-description"
          hint="Keep descriptions concise so teammates can scan the table quickly."
        >
          <TxInput
            id="crud-draft-description"
            v-model="draftDescription"
            type="textarea"
            :rows="3"
            placeholder="Optional summary..."
          />
        </TxField>
      </form>

      <template #footer="{ close }">
        <div class="flex items-center justify-end gap-2">
          <TxButton variant="ghost" size="sm" @click="close">
            Cancel
          </TxButton>
          <TxButton variant="primary" size="sm" @click="submitCreate">
            Create
          </TxButton>
        </div>
      </template>
    </TxDrawer>
  </TxPageShell>
</template>
