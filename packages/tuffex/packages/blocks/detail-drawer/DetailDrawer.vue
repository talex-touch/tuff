<script setup lang="ts">
import type { TxSelectOption } from '@talex-touch/tuffex'
import { computed, reactive, ref, watch } from 'vue'
import {
  TxButton,
  TxDescriptions,
  TxDescriptionsItem,
  TxDrawer,
  TxEmptyState,
  TxField,
  TxGrid,
  TxInput,
  TxSection,
  TxSelect,
  TxTag,
} from '@talex-touch/tuffex'

export interface DetailRecord {
  id: string
  title: string
  status: string
  owner?: string
  updatedAt?: string
  summary?: string
  tags?: string[]
}

export interface DetailDrawerProps {
  visible: boolean
  record?: DetailRecord | null
  saving?: boolean
  size?: string | number
  statusOptions?: TxSelectOption[]
}

const props = withDefaults(defineProps<DetailDrawerProps>(), {
  record: null,
  saving: false,
  size: '520px',
  statusOptions: () => [
    { label: 'Active', value: 'active' },
    { label: 'Pending', value: 'pending' },
    { label: 'Archived', value: 'archived' },
  ],
})

const emit = defineEmits<{
  'update:visible': [value: boolean]
  'save': [payload: { id: string, title: string, status: string, summary: string }]
  'delete': [id: string]
}>()

const editing = ref(false)
const titleError = ref('')
const draft = reactive({
  title: '',
  status: 'active',
  summary: '',
})

watch(
  () => [props.visible, props.record] as const,
  ([isOpen, nextRecord]) => {
    if (!isOpen) {
      editing.value = false
      titleError.value = ''
      return
    }
    if (nextRecord) {
      draft.title = nextRecord.title
      draft.status = nextRecord.status
      draft.summary = nextRecord.summary ?? ''
      titleError.value = ''
    }
  },
  { immediate: true },
)

const drawerTitle = computed(() =>
  props.record ? props.record.title : 'Details',
)

function handleOpenChange(next: boolean) {
  emit('update:visible', next)
}

function handleStartEdit() {
  if (!props.record)
    return
  draft.title = props.record.title
  draft.status = props.record.status
  draft.summary = props.record.summary ?? ''
  titleError.value = ''
  editing.value = true
}

function handleSave() {
  if (!props.record)
    return
  const trimmed = draft.title.trim()
  if (!trimmed) {
    titleError.value = 'Title cannot be empty.'
    return
  }
  titleError.value = ''
  emit('save', {
    id: props.record.id,
    title: trimmed,
    status: draft.status,
    summary: draft.summary.trim(),
  })
  editing.value = false
}
</script>

<template>
  <TxDrawer
    :visible="visible"
    :title="drawerTitle"
    :size="size"
    direction="right"
    show-footer
    @update:visible="handleOpenChange"
  >
    <TxEmptyState
      v-if="!record"
      preset="no-selection"
      title="No item selected"
      description="Choose a row from the list to inspect its metadata and edit properties."
      size="sm"
    />

    <div v-else class="flex flex-col gap-5">
      <TxSection
        title="Overview"
        surface="solid"
        padded
      >
        <template #actions>
          <TxTag :label="record.status" size="sm" variant="soft" />
        </template>

        <TxDescriptions :columns="2" size="sm">
          <TxDescriptionsItem label="Identifier">
            {{ record.id }}
          </TxDescriptionsItem>
          <TxDescriptionsItem label="Owner">
            {{ record.owner || 'Unassigned' }}
          </TxDescriptionsItem>
          <TxDescriptionsItem label="Updated">
            {{ record.updatedAt || 'Just now' }}
          </TxDescriptionsItem>
          <TxDescriptionsItem label="Status">
            {{ record.status }}
          </TxDescriptionsItem>
        </TxDescriptions>

        <div v-if="record.tags?.length" class="mt-3 flex flex-wrap gap-1.5">
          <TxTag
            v-for="tag in record.tags"
            :key="tag"
            :label="tag"
            size="sm"
            variant="outline"
          />
        </div>
      </TxSection>

      <TxSection
        v-if="!editing"
        title="Summary"
        surface="solid"
        padded
      >
        <template #actions>
          <TxButton variant="secondary" size="sm" @click="handleStartEdit">
            Edit
          </TxButton>
        </template>
        <p class="text-sm leading-relaxed text-tx-regular">
          {{ record.summary || 'No description has been added yet.' }}
        </p>
      </TxSection>

      <TxSection
        v-else
        title="Edit properties"
        surface="solid"
        padded
      >
        <form class="flex flex-col gap-4" @submit.prevent="handleSave">
          <TxGrid variant="2up" gap="md">
            <TxField
              label="Title"
              for-id="detail-edit-title"
              required
              :error="titleError"
              :validation="titleError ? 'error' : 'default'"
            >
              <TxInput id="detail-edit-title" v-model="draft.title" />
            </TxField>

            <TxField label="Status" for-id="detail-edit-status">
              <TxSelect
                id="detail-edit-status"
                v-model="draft.status"
                :options="statusOptions"
              />
            </TxField>
          </TxGrid>

          <TxField label="Summary" for-id="detail-edit-summary">
            <TxInput
              id="detail-edit-summary"
              v-model="draft.summary"
              type="textarea"
              :rows="4"
              placeholder="Write a concise summary..."
            />
          </TxField>
        </form>
      </TxSection>

      <slot name="sections" :record="record" />
    </div>

    <template #footer="{ close }">
      <div class="flex w-full items-center justify-between gap-2">
        <TxButton
          v-if="record"
          variant="danger"
          size="sm"
          @click="emit('delete', record.id)"
        >
          Delete
        </TxButton>
        <div class="ml-auto flex items-center gap-2">
          <TxButton
            variant="ghost"
            size="sm"
            @click="editing ? (editing = false) : close()"
          >
            {{ editing ? 'Cancel edit' : 'Close' }}
          </TxButton>
          <TxButton
            v-if="editing"
            variant="primary"
            size="sm"
            :loading="saving"
            @click="handleSave"
          >
            Save
          </TxButton>
          <TxButton
            v-else-if="record"
            variant="primary"
            size="sm"
            @click="handleStartEdit"
          >
            Edit
          </TxButton>
        </div>
      </div>
    </template>
  </TxDrawer>
</template>
