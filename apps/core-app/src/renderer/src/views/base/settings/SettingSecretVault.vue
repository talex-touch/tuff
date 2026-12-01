<!--
  SettingSecretVault Component

  Zero-plaintext Secret Vault Broker management panel (Beta-gated by `betaFeatures.secretVault`).
  Displays entry metadata only (set/unset status, sensitivity, policy, last-used timestamp),
  master passphrase lock/unlock, global Kill-Switch, clear-all, and paginated audit logs.
-->
<script lang="ts" name="SettingSecretVault" setup>
import type {
  SecretVaultApprovalPolicy,
  SecretVaultAuditLogView,
  SecretVaultEntryView,
  SecretVaultSdk,
  SecretVaultSensitivity,
  SecretVaultUiState
} from '@talex-touch/utils/transport/sdk/domains/secret-vault'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxRowSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { useSecretVaultSdk } from '@talex-touch/utils/renderer'
import { computed, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import SettingChip from '~/components/settings/SettingChip.vue'
import SettingRow from '~/components/settings/SettingRow.vue'
import { appSetting } from '~/modules/storage/app-storage'
import { createRendererLogger } from '~/utils/renderer-log'
import { isBetaFeatureEnabled } from '../../../../../shared/beta-features'

const PAGE_SIZE = 10

const { t, locale } = useI18n()
const vaultLog = createRendererLogger('SettingSecretVault')
const headingId = useId()

const secretVaultEnabled = computed(() => isBetaFeatureEnabled(appSetting, 'secretVault'))

let cachedSdk: SecretVaultSdk | null = null
function getVaultSdk(): SecretVaultSdk {
  if (!cachedSdk) {
    if (typeof useSecretVaultSdk !== 'function') {
      throw new Error('Secret Vault SDK is unavailable')
    }
    cachedSdk = useSecretVaultSdk()
  }
  return cachedSdk
}

const vaultState = ref<SecretVaultUiState | null>(null)
const loaded = ref(false)
const loadFailed = ref(false)
const busy = ref(false)

const showSkeleton = useDeferredLoading(() => secretVaultEnabled.value && !loaded.value)

// Entries table pagination
const entries = ref<SecretVaultEntryView[]>([])
const entriesPage = ref(1)
const entriesTotal = ref(0)
const entriesTotalPages = computed(() => Math.max(1, Math.ceil(entriesTotal.value / PAGE_SIZE)))

// Audit logs table pagination
const auditLogs = ref<SecretVaultAuditLogView[]>([])
const auditPage = ref(1)
const auditTotal = ref(0)
const auditTotalPages = computed(() => Math.max(1, Math.ceil(auditTotal.value / PAGE_SIZE)))

// Transient entry editor form (secret value is cleared immediately after submit)
const editorOpen = ref(false)
const editingExisting = ref(false)
const draftKeyName = ref('')
const draftLabel = ref('')
const draftValue = ref('')
const draftSensitivity = ref<SecretVaultSensitivity>('standard')
const draftApprovalPolicy = ref<SecretVaultApprovalPolicy>('always_ask')
const draftLeaseTtlSeconds = ref('300')

// Transient master passphrase input (cleared immediately after unlock attempt)
const masterPassphraseDraft = ref('')
const clearConfirmArmed = ref(false)

function formatTimestamp(ts: number | null): string {
  if (!ts) return t('settings.secretVault.neverUsed')
  try {
    return new Intl.DateTimeFormat(locale.value, {
      dateStyle: 'short',
      timeStyle: 'short'
    }).format(new Date(ts))
  } catch {
    return new Date(ts).toISOString()
  }
}

async function refreshAll(): Promise<void> {
  if (!secretVaultEnabled.value) return
  try {
    const sdk = getVaultSdk()
    const [stateRes, entriesRes, auditRes] = await Promise.all([
      sdk.getState(),
      sdk.listEntries({ page: entriesPage.value, pageSize: PAGE_SIZE }),
      sdk.listAuditLogs({ page: auditPage.value, pageSize: PAGE_SIZE })
    ])
    vaultState.value = stateRes
    entries.value = entriesRes.items
    entriesTotal.value = entriesRes.total
    entriesPage.value = entriesRes.page
    auditLogs.value = auditRes.items
    auditTotal.value = auditRes.total
    auditPage.value = auditRes.page
    loadFailed.value = false
  } catch (error) {
    loadFailed.value = true
    vaultLog.error('Failed to load Secret Vault state', error)
  } finally {
    loaded.value = true
  }
}

async function changeEntriesPage(nextPage: number): Promise<void> {
  if (nextPage < 1 || nextPage > entriesTotalPages.value || busy.value) return
  entriesPage.value = nextPage
  await refreshAll()
}

async function changeAuditPage(nextPage: number): Promise<void> {
  if (nextPage < 1 || nextPage > auditTotalPages.value || busy.value) return
  auditPage.value = nextPage
  await refreshAll()
}

function openCreateForm(): void {
  editingExisting.value = false
  draftKeyName.value = ''
  draftLabel.value = ''
  draftValue.value = ''
  draftSensitivity.value = 'standard'
  draftApprovalPolicy.value = 'always_ask'
  draftLeaseTtlSeconds.value = '300'
  editorOpen.value = true
}

function openEditForm(entry: SecretVaultEntryView): void {
  editingExisting.value = true
  draftKeyName.value = entry.keyName
  draftLabel.value = entry.label
  draftValue.value = ''
  draftSensitivity.value = entry.sensitivity
  draftApprovalPolicy.value = entry.approvalPolicy
  draftLeaseTtlSeconds.value = String(entry.leaseTtlSeconds || 300)
  editorOpen.value = true
}

function closeEditor(): void {
  draftValue.value = ''
  editorOpen.value = false
}

async function submitEntry(): Promise<void> {
  if (busy.value) return
  const keyName = draftKeyName.value.trim()
  const secretValue = draftValue.value
  // Clear transient plaintext ref immediately before awaiting IPC.
  draftValue.value = ''

  if (!keyName) {
    toast.error(t('settings.secretVault.messages.keyNameRequired'))
    return
  }
  if (!editingExisting.value && !secretValue) {
    toast.error(t('settings.secretVault.messages.valueRequired'))
    return
  }

  busy.value = true
  try {
    const ttl = Number(draftLeaseTtlSeconds.value)
    const result = await getVaultSdk().upsertEntry({
      keyName,
      label: draftLabel.value.trim() || keyName,
      ...(secretValue ? { value: secretValue } : {}),
      sensitivity: draftSensitivity.value,
      approvalPolicy: draftApprovalPolicy.value,
      leaseTtlSeconds:
        draftApprovalPolicy.value === 'lease' && Number.isFinite(ttl) ? Math.floor(ttl) : 0
    })

    if (!result.ok) {
      toast.error(t('settings.secretVault.messages.saveFailed'), {
        description: result.errorCode
      })
      return
    }
    toast.success(t('settings.secretVault.messages.saved'))
    editorOpen.value = false
    await refreshAll()
  } catch (error) {
    vaultLog.error('Failed to save Secret Vault entry', error)
    toast.error(t('settings.secretVault.messages.saveFailed'))
  } finally {
    busy.value = false
  }
}

async function handleDeleteEntry(keyName: string): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    const result = await getVaultSdk().deleteEntry(keyName)
    if (!result.ok) {
      toast.error(t('settings.secretVault.messages.deleteFailed'), {
        description: result.errorCode
      })
      return
    }
    toast.success(t('settings.secretVault.messages.deleted'))
    await refreshAll()
  } catch (error) {
    vaultLog.error('Failed to delete Secret Vault entry', error)
    toast.error(t('settings.secretVault.messages.deleteFailed'))
  } finally {
    busy.value = false
  }
}

async function toggleKillSwitch(active: boolean): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    vaultState.value = await getVaultSdk().setKillSwitch(active)
    toast.success(
      active
        ? t('settings.secretVault.messages.killSwitchActivated')
        : t('settings.secretVault.messages.killSwitchDeactivated')
    )
    await refreshAll()
  } catch (error) {
    vaultLog.error('Failed to toggle Kill-Switch', error)
    toast.error(t('settings.secretVault.messages.killSwitchFailed'))
  } finally {
    busy.value = false
  }
}

async function handleUnlockMaster(): Promise<void> {
  if (busy.value) return
  const passphrase = masterPassphraseDraft.value
  masterPassphraseDraft.value = ''
  if (!passphrase) {
    toast.error(t('settings.secretVault.messages.passphraseRequired'))
    return
  }

  busy.value = true
  try {
    const result = await getVaultSdk().unlockMaster(passphrase)
    vaultState.value = result.state
    if (!result.ok) {
      toast.error(t('settings.secretVault.messages.unlockFailed'), {
        description: result.errorCode
      })
      return
    }
    toast.success(t('settings.secretVault.messages.unlocked'))
    await refreshAll()
  } catch (error) {
    vaultLog.error('Failed to unlock master vault', error)
    toast.error(t('settings.secretVault.messages.unlockFailed'))
  } finally {
    busy.value = false
  }
}

async function handleLockMaster(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    vaultState.value = await getVaultSdk().lockMaster()
    toast.success(t('settings.secretVault.messages.locked'))
  } catch (error) {
    vaultLog.error('Failed to lock master vault', error)
    toast.error(t('settings.secretVault.messages.lockFailed'))
  } finally {
    busy.value = false
  }
}

async function handleClearAll(): Promise<void> {
  if (busy.value) return
  if (!clearConfirmArmed.value) {
    clearConfirmArmed.value = true
    return
  }

  busy.value = true
  try {
    const result = await getVaultSdk().clearAll('clear-all-vault-data')
    clearConfirmArmed.value = false
    if (!result.ok) {
      toast.error(t('settings.secretVault.messages.clearFailed'))
      return
    }
    toast.success(t('settings.secretVault.messages.cleared'))
    entriesPage.value = 1
    auditPage.value = 1
    await refreshAll()
  } catch (error) {
    vaultLog.error('Failed to clear Secret Vault', error)
    toast.error(t('settings.secretVault.messages.clearFailed'))
  } finally {
    busy.value = false
  }
}

function decisionTone(
  decision: SecretVaultAuditLogView['decision']
): 'success' | 'warning' | 'danger' | 'neutral' {
  if (decision === 'approved') return 'success'
  if (decision === 'kill_switch' || decision === 'denied') return 'danger'
  if (decision === 'timeout' || decision === 'blocked') return 'warning'
  return 'neutral'
}

watch(secretVaultEnabled, (enabled) => {
  if (enabled) {
    loaded.value = false
    void refreshAll()
  } else {
    editorOpen.value = false
    draftValue.value = ''
    masterPassphraseDraft.value = ''
    clearConfirmArmed.value = false
  }
})

onMounted(() => {
  if (secretVaultEnabled.value) {
    void refreshAll()
  }
})
</script>

<template>
  <section
    v-if="secretVaultEnabled"
    class="SettingSecretVault"
    :aria-labelledby="headingId"
    data-testid="secret-vault-section"
  >
    <header class="SettingSecretVault-Head">
      <div class="SettingSecretVault-Title">
        <h2 :id="headingId">{{ t('settings.secretVault.title') }}</h2>
        <SettingChip tone="info">{{ t('settings.platformTags.beta') }}</SettingChip>
      </div>
      <p>{{ t('settings.secretVault.desc') }}</p>
    </header>

    <div v-if="showSkeleton" class="SettingSecretVault-Card" aria-hidden="true">
      <TxRowSkeleton :rows="3" description trailing />
    </div>

    <div v-else class="SettingSecretVault-Stack">
      <div class="SettingSecretVault-Card">
        <SettingRow
          v-if="loadFailed"
          :title="t('settings.secretVault.loadFailed')"
          :description="t('settings.secretVault.loadFailedDesc')"
        >
          <template #trailing>
            <TxButton variant="secondary" size="sm" @click="refreshAll">
              {{ t('settings.secretVault.actions.retry') }}
            </TxButton>
          </template>
        </SettingRow>

        <template v-else>
          <SettingRow
            :title="t('settings.secretVault.killSwitch.title')"
            :description="t('settings.secretVault.killSwitch.desc')"
          >
            <template #trailing>
              <SettingChip :tone="vaultState?.killSwitchActive ? 'danger' : 'success'">
                {{
                  vaultState?.killSwitchActive
                    ? t('settings.secretVault.killSwitch.active')
                    : t('settings.secretVault.killSwitch.inactive')
                }}
              </SettingChip>
              <TxSwitch
                data-testid="vault-kill-switch"
                :model-value="vaultState?.killSwitchActive ?? false"
                :disabled="busy"
                @update:model-value="(val) => toggleKillSwitch(Boolean(val))"
              />
            </template>
          </SettingRow>

          <SettingRow
            :title="t('settings.secretVault.masterLock.title')"
            :description="t('settings.secretVault.masterLock.desc')"
          >
            <template #trailing>
              <SettingChip :tone="vaultState?.locked ? 'warning' : 'success'">
                {{
                  vaultState?.locked
                    ? t('settings.secretVault.masterLock.locked')
                    : t('settings.secretVault.masterLock.unlocked')
                }}
              </SettingChip>
              <template v-if="vaultState?.locked !== false">
                <TxInput
                  v-model="masterPassphraseDraft"
                  type="password"
                  class="SettingSecretVault-PassphraseInput"
                  :placeholder="t('settings.secretVault.masterLock.placeholder')"
                  data-testid="vault-passphrase-input"
                  @keyup.enter="handleUnlockMaster"
                />
                <TxButton
                  size="sm"
                  variant="primary"
                  :loading="busy"
                  data-testid="vault-unlock-btn"
                  @click="handleUnlockMaster"
                >
                  {{ t('settings.secretVault.masterLock.unlock') }}
                </TxButton>
              </template>
              <TxButton
                v-else
                size="sm"
                variant="secondary"
                :loading="busy"
                data-testid="vault-lock-btn"
                @click="handleLockMaster"
              >
                {{ t('settings.secretVault.masterLock.lock') }}
              </TxButton>
            </template>
          </SettingRow>

          <SettingRow
            :title="t('settings.secretVault.bridge.title')"
            :description="t('settings.secretVault.bridge.desc')"
          >
            <template #trailing>
              <SettingChip :tone="vaultState?.bridgeRunning ? 'success' : 'neutral'">
                {{
                  vaultState?.bridgeRunning
                    ? t('settings.secretVault.bridge.running')
                    : t('settings.secretVault.bridge.stopped')
                }}
              </SettingChip>
              <TxButton
                size="sm"
                variant="danger"
                :loading="busy"
                data-testid="vault-clear-all-btn"
                @click="handleClearAll"
              >
                {{
                  clearConfirmArmed
                    ? t('settings.secretVault.actions.confirmClearAll')
                    : t('settings.secretVault.actions.clearAll')
                }}
              </TxButton>
              <TxButton
                v-if="clearConfirmArmed"
                size="sm"
                variant="ghost"
                @click="clearConfirmArmed = false"
              >
                {{ t('settings.secretVault.actions.cancel') }}
              </TxButton>
            </template>
          </SettingRow>
        </template>
      </div>

      <!-- Secret entries table (zero-plaintext: shows set/unset status only) -->
      <div class="SettingSecretVault-Card SettingSecretVault-TableCard">
        <div class="SettingSecretVault-TableHead">
          <div>
            <h3>{{ t('settings.secretVault.entries.title') }}</h3>
            <p>{{ t('settings.secretVault.entries.desc') }}</p>
          </div>
          <div class="SettingSecretVault-HeadActions">
            <TxButton size="sm" variant="secondary" :disabled="busy" @click="refreshAll">
              {{ t('settings.secretVault.actions.refresh') }}
            </TxButton>
            <TxButton
              size="sm"
              variant="primary"
              :disabled="busy"
              data-testid="vault-add-entry-btn"
              @click="openCreateForm"
            >
              {{ t('settings.secretVault.actions.addEntry') }}
            </TxButton>
          </div>
        </div>

        <form
          v-if="editorOpen"
          class="SettingSecretVault-Editor"
          data-testid="vault-entry-form"
          @submit.prevent="submitEntry"
        >
          <div class="SettingSecretVault-FormGrid">
            <label class="SettingSecretVault-Field">
              <span>{{ t('settings.secretVault.form.keyName') }}</span>
              <TxInput
                v-model="draftKeyName"
                :disabled="editingExisting"
                :placeholder="t('settings.secretVault.form.keyNamePlaceholder')"
                data-testid="vault-form-key-input"
              />
            </label>
            <label class="SettingSecretVault-Field">
              <span>{{ t('settings.secretVault.form.label') }}</span>
              <TxInput
                v-model="draftLabel"
                :placeholder="t('settings.secretVault.form.labelPlaceholder')"
                data-testid="vault-form-label-input"
              />
            </label>
            <label class="SettingSecretVault-Field">
              <span>{{ t('settings.secretVault.form.value') }}</span>
              <TxInput
                v-model="draftValue"
                type="password"
                :placeholder="
                  editingExisting
                    ? t('settings.secretVault.form.valueKeepPlaceholder')
                    : t('settings.secretVault.form.valuePlaceholder')
                "
                data-testid="vault-form-value-input"
              />
            </label>
            <label class="SettingSecretVault-Field">
              <span>{{ t('settings.secretVault.form.sensitivity') }}</span>
              <select
                v-model="draftSensitivity"
                class="SettingSecretVault-Select"
                data-testid="vault-form-sensitivity"
              >
                <option value="standard">
                  {{ t('settings.secretVault.sensitivity.standard') }}
                </option>
                <option value="locked">
                  {{ t('settings.secretVault.sensitivity.locked') }}
                </option>
              </select>
            </label>
            <label class="SettingSecretVault-Field">
              <span>{{ t('settings.secretVault.form.policy') }}</span>
              <select
                v-model="draftApprovalPolicy"
                class="SettingSecretVault-Select"
                data-testid="vault-form-policy"
              >
                <option value="always_ask">
                  {{ t('settings.secretVault.policy.alwaysAsk') }}
                </option>
                <option value="touch_id">
                  {{ t('settings.secretVault.policy.touchId') }}
                </option>
                <option value="lease">
                  {{ t('settings.secretVault.policy.lease') }}
                </option>
              </select>
            </label>
            <label v-if="draftApprovalPolicy === 'lease'" class="SettingSecretVault-Field">
              <span>{{ t('settings.secretVault.form.leaseTtl') }}</span>
              <TxInput
                v-model="draftLeaseTtlSeconds"
                type="number"
                data-testid="vault-form-lease-ttl"
              />
            </label>
          </div>
          <div class="SettingSecretVault-EditorActions">
            <TxButton native-type="button" size="sm" variant="ghost" @click="closeEditor">
              {{ t('settings.secretVault.actions.cancel') }}
            </TxButton>
            <TxButton
              native-type="submit"
              size="sm"
              variant="primary"
              :loading="busy"
              data-testid="vault-form-save-btn"
            >
              {{ t('settings.secretVault.actions.save') }}
            </TxButton>
          </div>
        </form>

        <div v-if="entries.length === 0" class="SettingSecretVault-Empty">
          {{ t('settings.secretVault.entries.empty') }}
        </div>

        <div v-else class="SettingSecretVault-TableWrap">
          <table class="SettingSecretVault-Table" data-testid="vault-entries-table">
            <thead>
              <tr>
                <th>{{ t('settings.secretVault.columns.keyName') }}</th>
                <th>{{ t('settings.secretVault.columns.label') }}</th>
                <th>{{ t('settings.secretVault.columns.status') }}</th>
                <th>{{ t('settings.secretVault.columns.sensitivity') }}</th>
                <th>{{ t('settings.secretVault.columns.policy') }}</th>
                <th>{{ t('settings.secretVault.columns.lastUsed') }}</th>
                <th>{{ t('settings.secretVault.columns.actions') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="entry in entries"
                :key="entry.id"
                :data-testid="`vault-row-${entry.keyName}`"
              >
                <td>
                  <code class="SettingSecretVault-Mono">{{ entry.keyName }}</code>
                </td>
                <td>{{ entry.label }}</td>
                <td>
                  <SettingChip :tone="entry.hasValue ? 'success' : 'neutral'">
                    {{
                      entry.hasValue
                        ? t('settings.secretVault.status.set')
                        : t('settings.secretVault.status.unset')
                    }}
                  </SettingChip>
                </td>
                <td>
                  <SettingChip :tone="entry.sensitivity === 'locked' ? 'warning' : 'neutral'">
                    {{
                      entry.sensitivity === 'locked'
                        ? t('settings.secretVault.sensitivity.locked')
                        : t('settings.secretVault.sensitivity.standard')
                    }}
                  </SettingChip>
                </td>
                <td>
                  {{
                    entry.approvalPolicy === 'touch_id'
                      ? t('settings.secretVault.policy.touchId')
                      : entry.approvalPolicy === 'lease'
                        ? t('settings.secretVault.policy.leaseWithTtl', {
                            seconds: entry.leaseTtlSeconds
                          })
                        : t('settings.secretVault.policy.alwaysAsk')
                  }}
                </td>
                <td>{{ formatTimestamp(entry.lastUsedAt) }}</td>
                <td class="SettingSecretVault-RowActions">
                  <TxButton size="sm" variant="ghost" @click="openEditForm(entry)">
                    {{ t('settings.secretVault.actions.edit') }}
                  </TxButton>
                  <TxButton
                    size="sm"
                    variant="danger"
                    :disabled="busy"
                    @click="handleDeleteEntry(entry.keyName)"
                  >
                    {{ t('settings.secretVault.actions.delete') }}
                  </TxButton>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="SettingSecretVault-Pagination" data-testid="vault-entries-pagination">
          <span>
            {{
              t('settings.secretVault.pagination.summary', {
                page: entriesPage,
                totalPages: entriesTotalPages,
                total: entriesTotal
              })
            }}
          </span>
          <div class="SettingSecretVault-PagerBtns">
            <TxButton
              size="sm"
              variant="secondary"
              :disabled="entriesPage <= 1 || busy"
              @click="changeEntriesPage(entriesPage - 1)"
            >
              {{ t('settings.secretVault.pagination.prev') }}
            </TxButton>
            <TxButton
              size="sm"
              variant="secondary"
              :disabled="entriesPage >= entriesTotalPages || busy"
              @click="changeEntriesPage(entriesPage + 1)"
            >
              {{ t('settings.secretVault.pagination.next') }}
            </TxButton>
          </div>
        </div>
      </div>

      <!-- Paginated Audit Logs Table -->
      <div class="SettingSecretVault-Card SettingSecretVault-TableCard">
        <div class="SettingSecretVault-TableHead">
          <div>
            <h3>{{ t('settings.secretVault.audit.title') }}</h3>
            <p>{{ t('settings.secretVault.audit.desc') }}</p>
          </div>
        </div>

        <div v-if="auditLogs.length === 0" class="SettingSecretVault-Empty">
          {{ t('settings.secretVault.audit.empty') }}
        </div>

        <div v-else class="SettingSecretVault-TableWrap">
          <table class="SettingSecretVault-Table" data-testid="vault-audit-table">
            <thead>
              <tr>
                <th>{{ t('settings.secretVault.audit.columns.time') }}</th>
                <th>{{ t('settings.secretVault.audit.columns.caller') }}</th>
                <th>{{ t('settings.secretVault.audit.columns.action') }}</th>
                <th>{{ t('settings.secretVault.audit.columns.keys') }}</th>
                <th>{{ t('settings.secretVault.audit.columns.decision') }}</th>
                <th>{{ t('settings.secretVault.audit.columns.result') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="log in auditLogs" :key="log.id">
                <td>{{ formatTimestamp(log.createdAt) }}</td>
                <td>
                  <code class="SettingSecretVault-Mono">{{ log.caller }}</code>
                </td>
                <td>
                  <code class="SettingSecretVault-Mono">{{ log.action }}</code>
                </td>
                <td>
                  <code class="SettingSecretVault-Mono">
                    {{ log.keyNames.length > 0 ? log.keyNames.join(', ') : '—' }}
                  </code>
                </td>
                <td>
                  <SettingChip :tone="decisionTone(log.decision)">
                    {{ log.decision }}
                  </SettingChip>
                </td>
                <td>
                  <span v-if="log.errorCode" class="SettingSecretVault-Mono">
                    {{ log.errorCode }}
                  </span>
                  <span v-else>{{ log.status }} ({{ log.durationMs }}ms)</span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="SettingSecretVault-Pagination" data-testid="vault-audit-pagination">
          <span>
            {{
              t('settings.secretVault.pagination.summary', {
                page: auditPage,
                totalPages: auditTotalPages,
                total: auditTotal
              })
            }}
          </span>
          <div class="SettingSecretVault-PagerBtns">
            <TxButton
              size="sm"
              variant="secondary"
              :disabled="auditPage <= 1 || busy"
              @click="changeAuditPage(auditPage - 1)"
            >
              {{ t('settings.secretVault.pagination.prev') }}
            </TxButton>
            <TxButton
              size="sm"
              variant="secondary"
              :disabled="auditPage >= auditTotalPages || busy"
              @click="changeAuditPage(auditPage + 1)"
            >
              {{ t('settings.secretVault.pagination.next') }}
            </TxButton>
          </div>
        </div>
      </div>
    </div>
  </section>
</template>

<style lang="scss" scoped>
.SettingSecretVault {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: var(--shell-space-3);
  margin-top: var(--shell-space-4);
}

.SettingSecretVault-Head {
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

.SettingSecretVault-Title {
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

.SettingSecretVault-Stack {
  display: flex;
  flex-direction: column;
  gap: var(--shell-space-3);
}

.SettingSecretVault-Card {
  overflow: hidden;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);
  --tx-skeleton-base-color: var(--shell-surface-2);
  --tx-skeleton-row-separator-color: var(--shell-border);

  > * + * {
    border-top: 1px solid var(--shell-border);
  }
}

.SettingSecretVault-PassphraseInput {
  width: 180px;
}

.SettingSecretVault-TableHead {
  display: flex;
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

  p {
    margin: 2px 0 0;
    font-size: var(--shell-fs-sm);
    color: var(--shell-text-secondary);
  }
}

.SettingSecretVault-HeadActions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.SettingSecretVault-Editor {
  padding: 14px 16px;
  background: var(--shell-surface-2);
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.SettingSecretVault-FormGrid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
}

.SettingSecretVault-Field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--shell-text-secondary);
}

.SettingSecretVault-Select {
  height: 32px;
  padding: 0 8px;
  border-radius: var(--shell-radius-sm);
  border: 1px solid var(--shell-border);
  background: var(--shell-bg);
  color: var(--shell-text-primary);
  font-size: 13px;
}

.SettingSecretVault-EditorActions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.SettingSecretVault-TableWrap {
  overflow-x: auto;
}

.SettingSecretVault-Table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;

  th,
  td {
    padding: 9px 12px;
    text-align: left;
    border-bottom: 1px solid var(--shell-border);
    white-space: nowrap;
  }

  th {
    color: var(--shell-text-secondary);
    font-size: 12px;
    font-weight: 500;
    background: var(--shell-surface-2);
  }

  tbody tr:last-child td {
    border-bottom: 0;
  }
}

.SettingSecretVault-RowActions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.SettingSecretVault-Mono {
  font-family: var(--shell-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 12px;
}

.SettingSecretVault-Empty {
  padding: 20px 16px;
  text-align: center;
  color: var(--shell-text-secondary);
  font-size: 13px;
}

.SettingSecretVault-Pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 16px;
  font-size: 12px;
  color: var(--shell-text-secondary);
}

.SettingSecretVault-PagerBtns {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
</style>
