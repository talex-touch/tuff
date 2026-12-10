<script setup lang="ts">
import type { TxSelectOption } from '@talex-touch/tuffex'
import { computed, reactive, ref, watch } from 'vue'
import {
  TxButton,
  TxCard,
  TxField,
  TxGrid,
  TxInput,
  TxPageHeader,
  TxPageShell,
  TxSection,
  TxSelect,
  TxSwitch,
} from '@talex-touch/tuffex'

export interface SettingsFormModel {
  workspaceName: string
  contactEmail: string
  region: string
  locale: string
  enableAuditLog: boolean
  enableWeeklyDigest: boolean
}

export interface SettingsPageProps {
  title?: string
  description?: string
  modelValue?: Partial<SettingsFormModel>
  saving?: boolean
  regionOptions?: TxSelectOption[]
  localeOptions?: TxSelectOption[]
}

const props = withDefaults(defineProps<SettingsPageProps>(), {
  title: 'Workspace settings',
  description: 'Configure workspace identity, regional defaults, and notification policies.',
  modelValue: () => ({}),
  saving: false,
  regionOptions: () => [
    { label: 'Auto (nearest edge)', value: 'auto' },
    { label: 'US East', value: 'us-east' },
    { label: 'Europe West', value: 'eu-west' },
    { label: 'Asia Pacific', value: 'ap-east' },
  ],
  localeOptions: () => [
    { label: 'English (US)', value: 'en-US' },
    { label: '简体中文', value: 'zh-CN' },
    { label: '日本語', value: 'ja-JP' },
  ],
})

const emit = defineEmits<{
  'update:modelValue': [value: SettingsFormModel]
  'save': [value: SettingsFormModel]
  'deleteWorkspace': []
}>()

function createSnapshot(input?: Partial<SettingsFormModel>): SettingsFormModel {
  return {
    workspaceName: input?.workspaceName ?? 'Acme Studio',
    contactEmail: input?.contactEmail ?? 'ops@example.com',
    region: input?.region ?? 'auto',
    locale: input?.locale ?? 'en-US',
    enableAuditLog: input?.enableAuditLog ?? true,
    enableWeeklyDigest: input?.enableWeeklyDigest ?? false,
  }
}

const baseline = ref<SettingsFormModel>(createSnapshot(props.modelValue))
const form = reactive<SettingsFormModel>(createSnapshot(props.modelValue))
const nameError = ref('')
const emailError = ref('')

watch(
  () => props.modelValue,
  (next) => {
    const snapshot = createSnapshot(next)
    baseline.value = snapshot
    Object.assign(form, snapshot)
  },
  { deep: true },
)

const isDirty = computed(() =>
  JSON.stringify(form) !== JSON.stringify(baseline.value),
)

function validate(): boolean {
  nameError.value = form.workspaceName.trim().length >= 2
    ? ''
    : 'Workspace name must be at least 2 characters.'
  emailError.value = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.contactEmail.trim())
    ? ''
    : 'Enter a valid email address.'
  return !nameError.value && !emailError.value
}

function handleReset() {
  Object.assign(form, baseline.value)
  nameError.value = ''
  emailError.value = ''
}

function handleSave() {
  if (!validate())
    return
  const snapshot: SettingsFormModel = { ...form }
  baseline.value = snapshot
  emit('update:modelValue', snapshot)
  emit('save', snapshot)
}
</script>

<template>
  <TxPageShell padded>
    <template #header>
      <TxPageHeader :title="title" :description="description" spacing="base">
        <template #actions>
          <div class="flex items-center gap-2">
            <TxButton
              variant="ghost"
              size="sm"
              :disabled="!isDirty || saving"
              @click="handleReset"
            >
              Discard
            </TxButton>
            <TxButton
              variant="primary"
              size="sm"
              :loading="saving"
              :disabled="!isDirty"
              @click="handleSave"
            >
              Save changes
            </TxButton>
          </div>
        </template>
      </TxPageHeader>
    </template>

    <form class="flex flex-col gap-6" @submit.prevent="handleSave">
      <TxSection
        title="General"
        description="Core identity shown across invoices, invitations, and audit trails."
        surface="solid"
        padded
      >
        <TxGrid variant="2up" gap="md">
          <TxField
            label="Workspace name"
            for-id="settings-workspace-name"
            required
            :error="nameError"
            :validation="nameError ? 'error' : 'default'"
          >
            <TxInput
              id="settings-workspace-name"
              v-model="form.workspaceName"
              placeholder="Workspace name"
            />
          </TxField>

          <TxField
            label="Billing & security email"
            for-id="settings-contact-email"
            required
            :error="emailError"
            :validation="emailError ? 'error' : 'default'"
          >
            <TxInput
              id="settings-contact-email"
              v-model="form.contactEmail"
              type="email"
              placeholder="ops@example.com"
            />
          </TxField>

          <TxField
            label="Primary region"
            for-id="settings-region"
            hint="New data stores default to this region."
          >
            <TxSelect
              id="settings-region"
              v-model="form.region"
              :options="regionOptions"
            />
          </TxField>

          <TxField label="Default language" for-id="settings-locale">
            <TxSelect
              id="settings-locale"
              v-model="form.locale"
              :options="localeOptions"
            />
          </TxField>
        </TxGrid>
      </TxSection>

      <TxSection
        title="Notifications & compliance"
        description="Control automated activity reports and audit log retention."
        surface="solid"
        padded
      >
        <div class="flex flex-col gap-4">
          <div class="flex items-center justify-between gap-4 border-b border-tx-line pb-4">
            <div class="min-w-0">
              <div class="text-sm font-medium text-tx-primary">
                Audit logging
              </div>
              <div class="text-xs text-tx-subtle">
                Record authentication events, role updates, and token rotations.
              </div>
            </div>
            <TxSwitch v-model="form.enableAuditLog" aria-label="Audit logging" />
          </div>

          <div class="flex items-center justify-between gap-4">
            <div class="min-w-0">
              <div class="text-sm font-medium text-tx-primary">
                Weekly summary digest
              </div>
              <div class="text-xs text-tx-subtle">
                Deliver usage metrics and anomaly alerts every Monday morning.
              </div>
            </div>
            <TxSwitch v-model="form.enableWeeklyDigest" aria-label="Weekly summary digest" />
          </div>
        </div>
      </TxSection>

      <slot name="extra-sections" />

      <TxCard shadow="none" size="md">
        <div class="flex flex-wrap items-center justify-between gap-4">
          <div class="min-w-0">
            <div class="text-sm font-semibold text-tx-danger">
              Delete workspace
            </div>
            <div class="text-xs text-tx-subtle">
              Permanently remove this workspace and all associated configurations. This action cannot be undone.
            </div>
          </div>
          <TxButton variant="danger" size="sm" @click="emit('deleteWorkspace')">
            Delete workspace
          </TxButton>
        </div>
      </TxCard>
    </form>
  </TxPageShell>
</template>
