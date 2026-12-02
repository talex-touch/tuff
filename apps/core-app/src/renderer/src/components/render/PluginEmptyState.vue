<script setup lang="ts" name="PluginEmptyState">
import type { TuffEmptyStateSpec } from '@talex-touch/utils/core-box'
import type { PluginPreferenceField } from '@talex-touch/utils/plugin'
import { TxAlert } from '@talex-touch/tuffex/alert'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxMarkdownView } from '@talex-touch/tuffex/markdown-view'
import { TxNumberInput } from '@talex-touch/tuffex/number-input'
import { TxScroll } from '@talex-touch/tuffex/scroll'
import { TxSelect } from '@talex-touch/tuffex/select'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { DEFAULT_APP_LOCALE, normalizeLocale, resolveLocalizedText } from '@talex-touch/utils/i18n'
import { getMissingRequiredPreferences } from '@talex-touch/utils/plugin'
import { usePermissionSdk } from '@talex-touch/utils/renderer'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  pluginPreferencesGetSchemaEvent,
  pluginPreferencesOpenEvent,
  pluginPreferencesSaveEvent
} from '~/modules/plugin/plugin-declarative-ui-events'

const props = defineProps<{
  emptyState: TuffEmptyStateSpec
  pluginName?: string | null
  featureId?: string | null
}>()

const emit = defineEmits<{
  (e: 'action', payload: { actionId?: string }): void
  (e: 'permission-granted', permissionId: string): void
  (e: 'setup-complete', settings: Record<string, unknown>): void
  (e: 'open-preferences'): void
}>()

const { t, locale } = useI18n()
const transport = useTuffTransport()
const permissionSdk = usePermissionSdk()

const appLocale = computed(() => normalizeLocale(locale.value) ?? DEFAULT_APP_LOCALE)
const loc = (value: PluginPreferenceField['title'] | undefined): string =>
  value ? resolveLocalizedText(value, appLocale.value) : ''

// Permission grant state
const grantingPermission = ref(false)
const permissionError = ref('')

// Lazy Onboarding Setup Card state
const loadingSetup = ref(false)
const savingSetup = ref(false)
const setupError = ref('')
const setupFields = ref<PluginPreferenceField[]>([])
const helpMarkdown = ref<string | null>(null)
const helpExpanded = ref(false)
const setupValues = reactive<Record<string, unknown>>({})
const setupFieldErrors = reactive<Record<string, string>>({})
const revealedSecrets = reactive<Record<string, boolean>>({})

const iconClass = computed(() => {
  switch (props.emptyState.kind) {
    case 'permission':
      return 'i-ri-shield-keyhole-line'
    case 'setup':
      return 'i-ri-settings-4-line'
    case 'error':
      return 'i-ri-error-warning-line'
    default:
      return 'i-ri-inbox-2-line'
  }
})

const HOST_SETUP_TITLE_RE = /^Configure\s+(.+)$/i
const HOST_SETUP_MISSING_DESC_RE = /^Missing required preferences:/i

const displayTitle = computed(() => {
  if (props.emptyState.kind === 'setup') {
    const match = props.emptyState.title.match(HOST_SETUP_TITLE_RE)
    if (match) {
      const targetName = match[1]?.trim() || props.pluginName || ''
      if (targetName) {
        return t('corebox.declarative.setupTitle', { plugin: targetName })
      }
    }
  }
  return props.emptyState.title
})

const displayDescription = computed(() => {
  const rawDesc = props.emptyState.description || ''
  if (props.emptyState.kind === 'setup' && HOST_SETUP_MISSING_DESC_RE.test(rawDesc)) {
    if (loadingSetup.value) {
      return ''
    }
    if (setupFields.value.length > 0) {
      const names = setupFields.value.slice(0, 3).map((field) => loc(field.title) || field.key)
      const suffix = setupFields.value.length > 3 ? ` (+${setupFields.value.length - 3})` : ''
      const separator = appLocale.value.startsWith('zh') ? '、' : ', '
      return t('corebox.declarative.setupMissingDescription', {
        fields: `${names.join(separator)}${suffix}`
      })
    }
    return t('corebox.declarative.setupMissingFallback')
  }
  return rawDesc
})

function resetSetupForm(fields: PluginPreferenceField[], settings: Record<string, unknown>): void {
  for (const key of Object.keys(setupValues)) delete setupValues[key]
  for (const key of Object.keys(setupFieldErrors)) delete setupFieldErrors[key]
  for (const key of Object.keys(revealedSecrets)) delete revealedSecrets[key]

  for (const field of fields) {
    if (field.type === 'secret') {
      setupValues[field.key] = ''
      revealedSecrets[field.key] = false
      continue
    }
    const existing = Object.hasOwn(settings, field.key) ? settings[field.key] : field.default
    if (field.type === 'boolean') {
      setupValues[field.key] = existing === true
    } else if (field.type === 'number') {
      setupValues[field.key] =
        typeof existing === 'number' && Number.isFinite(existing) ? existing : null
    } else if (field.type === 'select') {
      setupValues[field.key] =
        typeof existing === 'string' ? existing : (field.options?.[0]?.value ?? '')
    } else {
      setupValues[field.key] = typeof existing === 'string' ? existing : ''
    }
  }
}

async function loadSetupSchema(): Promise<void> {
  if (props.emptyState.kind !== 'setup' || !props.pluginName) {
    setupFields.value = []
    helpMarkdown.value = null
    return
  }

  loadingSetup.value = true
  setupError.value = ''
  setupFields.value = []
  helpMarkdown.value = null
  try {
    const response = await transport.send(pluginPreferencesGetSchemaEvent, {
      pluginName: props.pluginName
    })
    const schema = Array.isArray(response?.schema) ? response.schema : []
    const settings = response?.settings ?? {}
    const secretPresence = response?.secretPresence ?? {}
    const missing =
      Array.isArray(response?.missingRequired) && response.missingRequired.length > 0
        ? response.missingRequired
        : getMissingRequiredPreferences(
            schema,
            settings,
            secretPresence,
            props.featureId ?? undefined
          )
    setupFields.value = missing.length > 0 ? missing : schema.filter((f) => f.required === true)
    helpMarkdown.value = response?.helpMarkdown ?? null
    resetSetupForm(setupFields.value, settings)
  } catch (error) {
    setupError.value =
      error instanceof Error && error.message
        ? error.message
        : t('corebox.declarative.setupLoadFailed')
  } finally {
    loadingSetup.value = false
  }
}

watch(
  [() => props.emptyState.kind, () => props.pluginName, () => props.featureId],
  () => {
    permissionError.value = ''
    void loadSetupSchema()
  },
  { immediate: true }
)

function updateSetupValue(field: PluginPreferenceField, value: unknown): void {
  setupValues[field.key] = value
  if (setupFieldErrors[field.key]) {
    delete setupFieldErrors[field.key]
  }
  if (setupError.value) {
    setupError.value = ''
  }
}

function validateSetupFields(): boolean {
  for (const key of Object.keys(setupFieldErrors)) delete setupFieldErrors[key]
  let valid = true

  for (const field of setupFields.value) {
    const raw = setupValues[field.key]
    const title = loc(field.title) || field.key
    if (field.type === 'number') {
      if (raw === null || raw === undefined || raw === '') {
        if (field.required) {
          setupFieldErrors[field.key] = t('corebox.declarative.formRequired', { field: title })
          valid = false
        }
        continue
      }
      const num = typeof raw === 'number' ? raw : Number(raw)
      if (!Number.isFinite(num)) {
        setupFieldErrors[field.key] = t('corebox.declarative.formInvalidNumber', { field: title })
        valid = false
      } else if (typeof field.min === 'number' && num < field.min) {
        setupFieldErrors[field.key] = t('corebox.declarative.formMinNumber', { min: field.min })
        valid = false
      } else if (typeof field.max === 'number' && num > field.max) {
        setupFieldErrors[field.key] = t('corebox.declarative.formMaxNumber', { max: field.max })
        valid = false
      }
      continue
    }

    if (field.type === 'boolean') {
      if (field.required && raw !== true) {
        setupFieldErrors[field.key] = t('corebox.declarative.formRequired', { field: title })
        valid = false
      }
      continue
    }

    const str = typeof raw === 'string' ? raw : ''
    if (field.required && str.trim().length === 0) {
      setupFieldErrors[field.key] = t('corebox.declarative.formRequired', { field: title })
      valid = false
    }
  }

  return valid
}

async function handleSaveSetup(): Promise<void> {
  if (!props.pluginName || savingSetup.value) return
  if (!validateSetupFields()) return

  savingSetup.value = true
  setupError.value = ''

  const payloadValues: Record<string, unknown> = {}
  for (const field of setupFields.value) {
    payloadValues[field.key] = setupValues[field.key]
  }

  try {
    const response = await transport.send(pluginPreferencesSaveEvent, {
      pluginName: props.pluginName,
      values: payloadValues
    })
    if (!response?.ok) {
      setupError.value = response?.error || t('corebox.declarative.setupSaveFailed')
      return
    }
    emit('setup-complete', response.settings ?? {})
  } catch (error) {
    setupError.value =
      error instanceof Error && error.message
        ? error.message
        : t('corebox.declarative.setupSaveFailed')
  } finally {
    savingSetup.value = false
  }
}

async function handleGrantPermission(): Promise<void> {
  const permissionId = props.emptyState.permissionId
  if (!props.pluginName || !permissionId || grantingPermission.value) return

  grantingPermission.value = true
  permissionError.value = ''
  try {
    const result = await permissionSdk.grant({
      pluginId: props.pluginName,
      permissionId,
      grantedBy: 'user'
    })
    if (result && result.success === false) {
      permissionError.value = t('corebox.declarative.permissionGrantFailed')
      return
    }
    emit('permission-granted', permissionId)
  } catch (error) {
    permissionError.value =
      error instanceof Error && error.message
        ? error.message
        : t('corebox.declarative.permissionGrantFailed')
  } finally {
    grantingPermission.value = false
  }
}

async function handleOpenPreferences(): Promise<void> {
  if (props.pluginName) {
    try {
      await transport.send(pluginPreferencesOpenEvent, {
        pluginName: props.pluginName,
        featureId: props.featureId ?? undefined
      })
    } catch {
      // Fall through to emit so parent can respond if needed.
    }
  }
  emit('open-preferences')
}

function handleSetupKeyDown(event: KeyboardEvent): void {
  if (event.key === 'Escape') return
  event.stopPropagation()
}
</script>

<template>
  <section
    class="PluginEmptyState"
    :class="`is-${emptyState.kind}`"
    :data-empty-kind="emptyState.kind"
    :aria-label="displayTitle"
  >
    <TxScroll no-padding class="PluginEmptyState-Scroll">
      <div class="PluginEmptyState-Card">
        <div class="PluginEmptyState-Hero">
          <div class="PluginEmptyState-IconWrap" aria-hidden="true">
            <i :class="iconClass" />
          </div>
          <div class="PluginEmptyState-Heading">
            <h2 class="PluginEmptyState-Title">{{ displayTitle }}</h2>
            <p v-if="displayDescription" class="PluginEmptyState-Description">
              {{ displayDescription }}
            </p>
          </div>
        </div>

        <!-- Permission-denied state: 1-click Grant -->
        <div v-if="emptyState.kind === 'permission'" class="PluginEmptyState-Section">
          <div v-if="emptyState.permissionId" class="PluginEmptyState-PermChip">
            <i class="i-ri-key-2-line" aria-hidden="true" />
            <code>{{ emptyState.permissionId }}</code>
          </div>
          <TxAlert v-if="permissionError" type="error" :message="permissionError" />
          <div class="PluginEmptyState-Actions">
            <TxButton
              v-if="emptyState.permissionId && pluginName"
              variant="primary"
              size="sm"
              :loading="grantingPermission"
              data-testid="empty-grant-permission-btn"
              @click="handleGrantPermission"
            >
              {{ emptyState.actionLabel || t('corebox.declarative.grantPermission') }}
            </TxButton>
          </div>
        </div>

        <!-- Lazy Onboarding Setup Card -->
        <div
          v-else-if="emptyState.kind === 'setup'"
          class="PluginEmptyState-Section"
          @keydown="handleSetupKeyDown"
        >
          <div v-if="loadingSetup" class="PluginEmptyState-Skeleton" data-testid="setup-loading">
            <TxSkeleton :lines="3" />
          </div>

          <template v-else>
            <TxAlert v-if="setupError" type="error" :message="setupError" />

            <form
              v-if="setupFields.length > 0"
              class="PluginEmptyState-SetupForm"
              novalidate
              @submit.prevent="handleSaveSetup"
            >
              <div
                v-for="field in setupFields"
                :key="field.key"
                class="PluginEmptyState-Field"
                :data-setup-field="field.key"
              >
                <label class="PluginEmptyState-FieldLabel" :for="`setup-field-${field.key}`">
                  <span>{{ loc(field.title) }}</span>
                  <span v-if="field.required" class="PluginEmptyState-Required" aria-hidden="true"
                    >*</span
                  >
                </label>
                <p v-if="field.description" class="PluginEmptyState-FieldDesc">
                  {{ loc(field.description) }}
                </p>

                <div v-if="field.type === 'secret'" class="PluginEmptyState-SecretRow">
                  <TxInput
                    :id="`setup-field-${field.key}`"
                    class="PluginEmptyState-SecretInput"
                    :model-value="String(setupValues[field.key] ?? '')"
                    :type="revealedSecrets[field.key] ? 'text' : 'password'"
                    :placeholder="loc(field.placeholder)"
                    autocomplete="new-password"
                    spellcheck="false"
                    @update:model-value="updateSetupValue(field, String($event ?? ''))"
                  />
                  <button
                    type="button"
                    class="PluginEmptyState-EyeBtn"
                    :aria-label="
                      revealedSecrets[field.key]
                        ? t('corebox.declarative.hideSecret')
                        : t('corebox.declarative.showSecret')
                    "
                    :aria-pressed="revealedSecrets[field.key]"
                    @click="revealedSecrets[field.key] = !revealedSecrets[field.key]"
                  >
                    <i
                      :class="revealedSecrets[field.key] ? 'i-ri-eye-off-line' : 'i-ri-eye-line'"
                      aria-hidden="true"
                    />
                  </button>
                </div>

                <TxInput
                  v-else-if="field.type === 'textarea'"
                  :id="`setup-field-${field.key}`"
                  :model-value="String(setupValues[field.key] ?? '')"
                  type="textarea"
                  :rows="3"
                  :placeholder="loc(field.placeholder)"
                  @update:model-value="updateSetupValue(field, String($event ?? ''))"
                />

                <TxSwitch
                  v-else-if="field.type === 'boolean'"
                  :model-value="setupValues[field.key] === true"
                  :label="loc(field.label) || loc(field.title)"
                  @update:model-value="updateSetupValue(field, Boolean($event))"
                />

                <TxSelect
                  v-else-if="field.type === 'select'"
                  :model-value="String(setupValues[field.key] ?? '')"
                  :options="
                    (field.options ?? []).map((opt) => ({
                      label: loc(opt.label),
                      value: opt.value,
                      description: loc(opt.description) || undefined
                    }))
                  "
                  :placeholder="
                    loc(field.placeholder) || t('corebox.declarative.selectPlaceholder')
                  "
                  @update:model-value="updateSetupValue(field, String($event ?? ''))"
                />

                <TxNumberInput
                  v-else-if="field.type === 'number'"
                  :model-value="
                    typeof setupValues[field.key] === 'number'
                      ? (setupValues[field.key] as number)
                      : null
                  "
                  :min="field.min"
                  :max="field.max"
                  :step="field.step ?? 1"
                  :placeholder="loc(field.placeholder)"
                  @update:model-value="updateSetupValue(field, $event)"
                />

                <TxInput
                  v-else
                  :id="`setup-field-${field.key}`"
                  :model-value="String(setupValues[field.key] ?? '')"
                  type="text"
                  :placeholder="loc(field.placeholder)"
                  @update:model-value="updateSetupValue(field, String($event ?? ''))"
                />

                <p
                  v-if="setupFieldErrors[field.key]"
                  class="PluginEmptyState-FieldError"
                  role="alert"
                >
                  {{ setupFieldErrors[field.key] }}
                </p>
              </div>

              <div class="PluginEmptyState-Actions">
                <TxButton
                  native-type="submit"
                  variant="primary"
                  size="sm"
                  :loading="savingSetup"
                  data-testid="setup-save-btn"
                >
                  {{ emptyState.actionLabel || t('corebox.declarative.saveAndContinue') }}
                </TxButton>
                <TxButton
                  v-if="emptyState.openPreferences !== false"
                  native-type="button"
                  variant="secondary"
                  size="sm"
                  data-testid="setup-open-preferences-btn"
                  @click="handleOpenPreferences"
                >
                  {{ t('corebox.declarative.openPreferences') }}
                </TxButton>
              </div>
            </form>

            <div v-else-if="emptyState.openPreferences !== false" class="PluginEmptyState-Actions">
              <TxButton
                native-type="button"
                variant="primary"
                size="sm"
                data-testid="setup-open-preferences-btn"
                @click="handleOpenPreferences"
              >
                {{ emptyState.actionLabel || t('corebox.declarative.openPreferences') }}
              </TxButton>
            </div>

            <div v-if="helpMarkdown" class="PluginEmptyState-Help">
              <button
                type="button"
                class="PluginEmptyState-HelpToggle"
                :aria-expanded="helpExpanded"
                data-testid="setup-help-toggle"
                @click="helpExpanded = !helpExpanded"
              >
                <i
                  :class="helpExpanded ? 'i-ri-arrow-down-s-line' : 'i-ri-arrow-right-s-line'"
                  aria-hidden="true"
                />
                <span>{{ t('corebox.declarative.setupGuide') }}</span>
              </button>
              <div
                v-if="helpExpanded"
                class="PluginEmptyState-HelpBody"
                data-testid="setup-help-body"
              >
                <TxMarkdownView :content="helpMarkdown" :sanitize="true" />
              </div>
            </div>
          </template>
        </div>

        <!-- Generic empty or error action -->
        <div
          v-else-if="emptyState.actionLabel || emptyState.openPreferences"
          class="PluginEmptyState-Actions"
        >
          <TxButton
            v-if="emptyState.actionLabel"
            variant="primary"
            size="sm"
            data-testid="empty-action-btn"
            @click="emit('action', { actionId: emptyState.actionId })"
          >
            {{ emptyState.actionLabel }}
          </TxButton>
          <TxButton
            v-if="emptyState.openPreferences"
            variant="secondary"
            size="sm"
            data-testid="empty-open-preferences-btn"
            @click="handleOpenPreferences"
          >
            {{ t('corebox.declarative.openPreferences') }}
          </TxButton>
        </div>
      </div>
    </TxScroll>
  </section>
</template>

<style scoped lang="scss">
.PluginEmptyState {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--tx-bg-color);
  color: var(--tx-text-color-primary);
}

.PluginEmptyState-Scroll {
  flex: 1 1 auto;
  min-height: 0;
}

.PluginEmptyState-Card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 540px;
  margin: 0 auto;
  padding: 20px;
}

.PluginEmptyState-Hero {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.PluginEmptyState-IconWrap {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: 10px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-secondary);
  font-size: 18px;
}

.PluginEmptyState.is-error .PluginEmptyState-IconWrap {
  color: var(--tx-color-danger);
  border-color: color-mix(in srgb, var(--tx-color-danger) 30%, var(--tx-border-color-lighter));
}

.PluginEmptyState.is-permission .PluginEmptyState-IconWrap {
  color: var(--tx-color-warning);
  border-color: color-mix(in srgb, var(--tx-color-warning) 30%, var(--tx-border-color-lighter));
}

.PluginEmptyState-Heading {
  min-width: 0;
  flex: 1 1 auto;
}

.PluginEmptyState-Title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--tx-text-color-primary);
}

.PluginEmptyState-Description {
  margin: 4px 0 0;
  font-size: 13px;
  line-height: 1.5;
  color: var(--tx-text-color-secondary);
}

.PluginEmptyState-Section {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.PluginEmptyState-PermChip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  align-self: flex-start;
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
  font-size: 12px;
  color: var(--tx-text-color-regular);

  code {
    font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
    font-size: 12px;
  }
}

.PluginEmptyState-SetupForm {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px;
  border-radius: 10px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
}

.PluginEmptyState-Field {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.PluginEmptyState-FieldLabel {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 13px;
  font-weight: 500;
  color: var(--tx-text-color-primary);
}

.PluginEmptyState-Required {
  color: var(--tx-color-danger);
}

.PluginEmptyState-FieldDesc {
  margin: 0;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.PluginEmptyState-SecretRow {
  display: flex;
  align-items: center;
  gap: 6px;
}

.PluginEmptyState-SecretInput {
  flex: 1 1 auto;
  min-width: 0;
}

.PluginEmptyState-EyeBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 32px;
  height: 32px;
  border-radius: 8px;
  border: 1px solid var(--tx-border-color);
  background: var(--tx-bg-color);
  color: var(--tx-text-color-secondary);
  cursor: pointer;

  &:hover {
    color: var(--tx-text-color-primary);
    background: var(--tx-fill-color-light);
  }
}

.PluginEmptyState-FieldError {
  margin: 0;
  font-size: 12px;
  color: var(--tx-color-danger);
}

.PluginEmptyState-Actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding-top: 2px;
}

.PluginEmptyState-Help {
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  overflow: hidden;
  background: var(--tx-bg-color);
}

.PluginEmptyState-HelpToggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 9px 12px;
  border: none;
  background: transparent;
  color: var(--tx-text-color-regular);
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--tx-fill-color-lighter);
  }
}

.PluginEmptyState-HelpBody {
  padding: 10px 14px 12px;
  border-top: 1px solid var(--tx-border-color-lighter);
  font-size: 13px;
  line-height: 1.55;
}

.PluginEmptyState-Skeleton {
  padding: 12px;
  border-radius: 10px;
  border: 1px solid var(--tx-border-color-lighter);
}
</style>
