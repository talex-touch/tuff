<script lang="ts" name="PluginPreferences" setup>
import type {
  ITouchPlugin,
  PluginPreferenceField,
  SecretPresenceMap
} from '@talex-touch/utils/plugin'
import { TxAlert } from '@talex-touch/tuffex/alert'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxMarkdownView } from '@talex-touch/tuffex/markdown-view'
import { TxNumberInput } from '@talex-touch/tuffex/number-input'
import { TxSelect } from '@talex-touch/tuffex/select'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { DEFAULT_APP_LOCALE, normalizeLocale, resolveLocalizedText } from '@talex-touch/utils/i18n'
import {
  applyPreferenceDefaults,
  PLUGIN_PREFERENCE_MAX_PRIMARY_FIELDS
} from '@talex-touch/utils/plugin'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { computed, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  pluginPreferencesGetSchemaEvent,
  pluginPreferencesSaveEvent
} from '~/modules/plugin/plugin-declarative-ui-events'

const props = defineProps<{
  plugin: ITouchPlugin
}>()

const { t, locale } = useI18n()
const transport = useTuffTransport()

const appLocale = computed(() => normalizeLocale(locale.value) ?? DEFAULT_APP_LOCALE)
const loc = (value: PluginPreferenceField['title'] | undefined): string =>
  value ? resolveLocalizedText(value, appLocale.value) : ''

const loading = ref(false)
const saving = ref(false)
const loadError = ref('')
const saveError = ref('')
const saveSuccess = ref(false)

const schema = ref<PluginPreferenceField[]>([])
const helpMarkdown = ref<string | null>(null)
const secretPresence = ref<Record<string, boolean>>({})
const advancedExpanded = ref(false)

const formValues = reactive<Record<string, unknown>>({})
const secretDrafts = reactive<Record<string, string>>({})
const editingSecrets = reactive<Record<string, boolean>>({})
const revealedSecrets = reactive<Record<string, boolean>>({})
const clearingSecrets = reactive<Record<string, boolean>>({})
const fieldErrors = reactive<Record<string, string>>({})

/**
 * Steve Jobs restraint budget: show at most 5 non-advanced primary fields above the fold;
 * all `advanced: true` fields (and any overflow past 5) fold cleanly into the Advanced accordion.
 */
const primaryFields = computed(() =>
  schema.value
    .filter((field) => field.advanced !== true)
    .slice(0, PLUGIN_PREFERENCE_MAX_PRIMARY_FIELDS)
)

const advancedFields = computed(() => {
  const nonAdvanced = schema.value.filter((field) => field.advanced !== true)
  const overflow = nonAdvanced.slice(PLUGIN_PREFERENCE_MAX_PRIMARY_FIELDS)
  const explicitAdvanced = schema.value.filter((field) => field.advanced === true)
  return [...overflow, ...explicitAdvanced]
})

function clearReactiveRecord(record: Record<string, unknown>): void {
  for (const key of Object.keys(record)) {
    delete record[key]
  }
}

function normalizeSecretPresence(presence: SecretPresenceMap | undefined): Record<string, boolean> {
  if (!presence) return {}
  if (presence instanceof Set) {
    const map: Record<string, boolean> = {}
    for (const key of presence) map[key] = true
    return map
  }
  return { ...(presence as Record<string, boolean>) }
}

function getDeclaredPluginPreferences(plugin: ITouchPlugin): PluginPreferenceField[] {
  const candidate = (plugin as ITouchPlugin & { preferences?: PluginPreferenceField[] }).preferences
  return Array.isArray(candidate) ? candidate : []
}

function hydrateValues(
  fields: PluginPreferenceField[],
  settings: Record<string, unknown>,
  presence: SecretPresenceMap
): void {
  clearReactiveRecord(formValues)
  clearReactiveRecord(secretDrafts)
  clearReactiveRecord(editingSecrets)
  clearReactiveRecord(revealedSecrets)
  clearReactiveRecord(clearingSecrets)
  clearReactiveRecord(fieldErrors)

  const resolvedSettings = applyPreferenceDefaults(fields, settings)
  secretPresence.value = normalizeSecretPresence(presence)

  for (const field of fields) {
    if (field.type === 'secret') {
      // Never populate plaintext secrets into renderer state.
      secretDrafts[field.key] = ''
      editingSecrets[field.key] = false
      revealedSecrets[field.key] = false
      clearingSecrets[field.key] = false
      continue
    }

    const value = Object.hasOwn(resolvedSettings, field.key)
      ? resolvedSettings[field.key]
      : undefined
    if (field.type === 'boolean') {
      formValues[field.key] = value === true
    } else if (field.type === 'number') {
      formValues[field.key] = typeof value === 'number' && Number.isFinite(value) ? value : null
    } else if (field.type === 'select') {
      formValues[field.key] = typeof value === 'string' ? value : (field.options?.[0]?.value ?? '')
    } else {
      formValues[field.key] = typeof value === 'string' ? value : ''
    }
  }
}

async function loadSchema(): Promise<void> {
  loading.value = true
  loadError.value = ''
  saveError.value = ''
  saveSuccess.value = false

  try {
    const response = await transport.send(pluginPreferencesGetSchemaEvent, {
      pluginName: props.plugin.name
    })
    const loadedSchema =
      Array.isArray(response?.schema) && response.schema.length > 0
        ? response.schema
        : getDeclaredPluginPreferences(props.plugin)
    schema.value = loadedSchema
    helpMarkdown.value = response?.helpMarkdown ?? null
    hydrateValues(loadedSchema, response?.settings ?? {}, response?.secretPresence ?? {})
  } catch (error) {
    const fallbackSchema = getDeclaredPluginPreferences(props.plugin)
    schema.value = fallbackSchema
    helpMarkdown.value = null
    hydrateValues(fallbackSchema, {}, {})
    loadError.value =
      error instanceof Error && error.message ? error.message : t('plugin.preferences.loadFailed')
  } finally {
    loading.value = false
  }
}

watch(
  () => props.plugin.name,
  () => {
    advancedExpanded.value = false
    void loadSchema()
  },
  { immediate: true }
)

function updateValue(field: PluginPreferenceField, nextValue: unknown): void {
  formValues[field.key] = nextValue
  delete fieldErrors[field.key]
  saveSuccess.value = false
  saveError.value = ''
}

function updateSecretDraft(field: PluginPreferenceField, nextValue: string): void {
  secretDrafts[field.key] = nextValue
  delete fieldErrors[field.key]
  saveSuccess.value = false
  saveError.value = ''
}

function startEditingSecret(key: string): void {
  editingSecrets[key] = true
  secretDrafts[key] = ''
  revealedSecrets[key] = false
  delete fieldErrors[key]
}

function cancelEditingSecret(key: string): void {
  editingSecrets[key] = false
  secretDrafts[key] = ''
  revealedSecrets[key] = false
  delete fieldErrors[key]
}

async function clearStoredSecret(field: PluginPreferenceField): Promise<void> {
  if (clearingSecrets[field.key] || saving.value) return
  clearingSecrets[field.key] = true
  saveError.value = ''
  saveSuccess.value = false

  try {
    const response = await transport.send(pluginPreferencesSaveEvent, {
      pluginName: props.plugin.name,
      values: { [field.key]: null }
    })
    if (!response?.ok) {
      saveError.value = response?.error || t('plugin.preferences.saveFailed')
      return
    }
    secretPresence.value = {
      ...secretPresence.value,
      ...normalizeSecretPresence(response.secretPresence),
      [field.key]: false
    }
    editingSecrets[field.key] = false
    secretDrafts[field.key] = ''
    revealedSecrets[field.key] = false
    saveSuccess.value = true
  } catch (error) {
    saveError.value =
      error instanceof Error && error.message ? error.message : t('plugin.preferences.saveFailed')
  } finally {
    clearingSecrets[field.key] = false
  }
}

function validateAllFields(): boolean {
  clearReactiveRecord(fieldErrors)
  let valid = true

  for (const field of schema.value) {
    const title = loc(field.title) || field.key

    if (field.type === 'secret') {
      const configured = secretPresence.value[field.key] === true
      const draft = (secretDrafts[field.key] ?? '').trim()
      if (field.required && !configured && draft.length === 0) {
        fieldErrors[field.key] = t('corebox.declarative.formRequired', { field: title })
        valid = false
      }
      continue
    }

    const raw = formValues[field.key]
    if (field.type === 'number') {
      if (raw === null || raw === undefined || raw === '') {
        if (field.required) {
          fieldErrors[field.key] = t('corebox.declarative.formRequired', { field: title })
          valid = false
        }
        continue
      }
      const num = typeof raw === 'number' ? raw : Number(raw)
      if (!Number.isFinite(num)) {
        fieldErrors[field.key] = t('corebox.declarative.formInvalidNumber', { field: title })
        valid = false
      } else if (typeof field.min === 'number' && num < field.min) {
        fieldErrors[field.key] = t('corebox.declarative.formMinNumber', { min: field.min })
        valid = false
      } else if (typeof field.max === 'number' && num > field.max) {
        fieldErrors[field.key] = t('corebox.declarative.formMaxNumber', { max: field.max })
        valid = false
      }
      continue
    }

    if (field.type === 'boolean') {
      if (field.required && raw !== true) {
        fieldErrors[field.key] = t('corebox.declarative.formRequired', { field: title })
        valid = false
      }
      continue
    }

    const str = typeof raw === 'string' ? raw : ''
    if (field.required && str.trim().length === 0) {
      fieldErrors[field.key] = t('corebox.declarative.formRequired', { field: title })
      valid = false
    } else if (
      typeof field.maxLength === 'number' &&
      field.maxLength > 0 &&
      str.length > field.maxLength
    ) {
      fieldErrors[field.key] = t('corebox.declarative.formMaxLength', { max: field.maxLength })
      valid = false
    }
  }

  return valid
}

async function handleSave(): Promise<void> {
  if (saving.value) return
  if (!validateAllFields()) {
    const hasAdvancedError = advancedFields.value.some((f) => Boolean(fieldErrors[f.key]))
    if (hasAdvancedError) {
      advancedExpanded.value = true
    }
    return
  }

  saving.value = true
  saveError.value = ''
  saveSuccess.value = false

  const valuesPayload: Record<string, unknown> = {}
  for (const field of schema.value) {
    if (field.type === 'secret') {
      const draft = secretDrafts[field.key] ?? ''
      if (draft.length > 0) {
        valuesPayload[field.key] = draft
      }
      continue
    }

    const raw = formValues[field.key]
    if (field.type === 'number') {
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        valuesPayload[field.key] = raw
      }
      continue
    }
    if (field.type === 'boolean') {
      valuesPayload[field.key] = raw === true
      continue
    }
    valuesPayload[field.key] = typeof raw === 'string' ? raw : ''
  }

  try {
    const response = await transport.send(pluginPreferencesSaveEvent, {
      pluginName: props.plugin.name,
      values: valuesPayload
    })
    if (!response?.ok) {
      saveError.value = response?.error || t('plugin.preferences.saveFailed')
      return
    }
    hydrateValues(
      schema.value,
      response.settings ?? {},
      response.secretPresence ?? secretPresence.value
    )
    saveSuccess.value = true
  } catch (error) {
    saveError.value =
      error instanceof Error && error.message ? error.message : t('plugin.preferences.saveFailed')
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="PluginPreferences" :class="{ 'has-help': Boolean(helpMarkdown) }">
    <div v-if="loading" class="PluginPreferences-Loading" data-testid="preferences-loading">
      <TxSkeleton :lines="5" />
    </div>

    <div v-else-if="schema.length === 0" class="PluginPreferences-Empty">
      <i class="i-ri-equalizer-line" aria-hidden="true" />
      <p>{{ t('plugin.preferences.empty') }}</p>
    </div>

    <template v-else>
      <form class="PluginPreferences-Main" novalidate @submit.prevent="handleSave">
        <TxAlert v-if="loadError" type="warning" :message="loadError" />
        <TxAlert
          v-if="saveError"
          type="error"
          :message="saveError"
          data-testid="preferences-error"
        />
        <TxAlert
          v-if="saveSuccess"
          type="success"
          :message="t('plugin.preferences.saved')"
          data-testid="preferences-saved"
        />

        <!-- Primary fields (<= 5) -->
        <section class="PluginPreferences-Group" data-testid="preferences-primary-section">
          <div
            v-for="field in primaryFields"
            :key="field.key"
            class="PluginPreferences-Field"
            :data-pref-key="field.key"
            :data-pref-type="field.type"
          >
            <div class="PluginPreferences-LabelRow">
              <label class="PluginPreferences-Label" :for="`pref-${plugin.name}-${field.key}`">
                <span>{{ loc(field.title) }}</span>
                <span v-if="field.required" class="PluginPreferences-Required" aria-hidden="true"
                  >*</span
                >
              </label>
              <span
                v-if="field.deprecationMessage"
                class="PluginPreferences-Deprecated"
                :title="loc(field.deprecationMessage)"
              >
                {{ t('plugin.preferences.deprecated') }}
              </span>
            </div>

            <p v-if="field.description" class="PluginPreferences-Desc">
              {{ loc(field.description) }}
            </p>
            <p v-if="field.deprecationMessage" class="PluginPreferences-DeprecatedMsg">
              {{ loc(field.deprecationMessage) }}
            </p>

            <!-- Secret field: never echoes plaintext -->
            <div v-if="field.type === 'secret'" class="PluginPreferences-SecretBox">
              <div
                v-if="secretPresence[field.key] && !editingSecrets[field.key]"
                class="PluginPreferences-SecretConfigured"
                :data-testid="`secret-configured-${field.key}`"
              >
                <span class="PluginPreferences-SecretBadge">
                  <i class="i-ri-shield-check-line" aria-hidden="true" />
                  <span>{{ t('plugin.preferences.secretConfigured') }}</span>
                </span>
                <div class="PluginPreferences-SecretActions">
                  <TxButton
                    native-type="button"
                    variant="secondary"
                    size="sm"
                    :data-testid="`secret-update-${field.key}`"
                    @click="startEditingSecret(field.key)"
                  >
                    {{ t('plugin.preferences.secretUpdate') }}
                  </TxButton>
                  <TxButton
                    native-type="button"
                    variant="ghost"
                    size="sm"
                    :loading="clearingSecrets[field.key]"
                    :data-testid="`secret-clear-${field.key}`"
                    @click="clearStoredSecret(field)"
                  >
                    {{ t('plugin.preferences.secretClear') }}
                  </TxButton>
                </div>
              </div>
              <div v-else class="PluginPreferences-SecretInputRow">
                <TxInput
                  :id="`pref-${plugin.name}-${field.key}`"
                  class="PluginPreferences-SecretInput"
                  :model-value="secretDrafts[field.key] ?? ''"
                  :type="revealedSecrets[field.key] ? 'text' : 'password'"
                  :placeholder="loc(field.placeholder) || t('plugin.preferences.secretPlaceholder')"
                  autocomplete="new-password"
                  spellcheck="false"
                  @update:model-value="updateSecretDraft(field, String($event ?? ''))"
                />
                <button
                  type="button"
                  class="PluginPreferences-EyeBtn"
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
                <TxButton
                  v-if="secretPresence[field.key] && editingSecrets[field.key]"
                  native-type="button"
                  variant="ghost"
                  size="sm"
                  @click="cancelEditingSecret(field.key)"
                >
                  {{ t('common.cancel') }}
                </TxButton>
              </div>
            </div>

            <TxInput
              v-else-if="field.type === 'textarea'"
              :id="`pref-${plugin.name}-${field.key}`"
              :model-value="String(formValues[field.key] ?? '')"
              type="textarea"
              :rows="3"
              :placeholder="loc(field.placeholder)"
              @update:model-value="updateValue(field, String($event ?? ''))"
            />

            <TxSwitch
              v-else-if="field.type === 'boolean'"
              :model-value="formValues[field.key] === true"
              :label="loc(field.label) || loc(field.title)"
              @update:model-value="updateValue(field, Boolean($event))"
            />

            <TxSelect
              v-else-if="field.type === 'select'"
              :model-value="String(formValues[field.key] ?? '')"
              :options="
                (field.options ?? []).map((opt) => ({
                  label: loc(opt.label),
                  value: opt.value,
                  description: loc(opt.description) || undefined
                }))
              "
              :placeholder="loc(field.placeholder) || t('corebox.declarative.selectPlaceholder')"
              @update:model-value="updateValue(field, String($event ?? ''))"
            />

            <TxNumberInput
              v-else-if="field.type === 'number'"
              :model-value="
                typeof formValues[field.key] === 'number' ? (formValues[field.key] as number) : null
              "
              :min="field.min"
              :max="field.max"
              :step="field.step ?? 1"
              :placeholder="loc(field.placeholder)"
              @update:model-value="updateValue(field, $event)"
            />

            <TxInput
              v-else
              :id="`pref-${plugin.name}-${field.key}`"
              :model-value="String(formValues[field.key] ?? '')"
              type="text"
              :placeholder="
                loc(field.placeholder) ||
                (field.type === 'directory'
                  ? t('plugin.preferences.directoryPlaceholder')
                  : field.type === 'file'
                    ? t('plugin.preferences.filePlaceholder')
                    : '')
              "
              @update:model-value="updateValue(field, String($event ?? ''))"
            />

            <p v-if="fieldErrors[field.key]" class="PluginPreferences-FieldError" role="alert">
              {{ fieldErrors[field.key] }}
            </p>
          </div>
        </section>

        <!-- Collapsed Advanced accordion -->
        <section
          v-if="advancedFields.length > 0"
          class="PluginPreferences-Advanced"
          data-testid="preferences-advanced-section"
        >
          <button
            type="button"
            class="PluginPreferences-AdvancedToggle"
            :aria-expanded="advancedExpanded"
            data-testid="preferences-advanced-toggle"
            @click="advancedExpanded = !advancedExpanded"
          >
            <i
              :class="advancedExpanded ? 'i-ri-arrow-down-s-line' : 'i-ri-arrow-right-s-line'"
              aria-hidden="true"
            />
            <span>{{ t('plugin.preferences.advancedTitle') }}</span>
            <span class="PluginPreferences-AdvancedCount">{{ advancedFields.length }}</span>
          </button>

          <div
            v-if="advancedExpanded"
            class="PluginPreferences-AdvancedBody"
            data-testid="preferences-advanced-body"
          >
            <div
              v-for="field in advancedFields"
              :key="field.key"
              class="PluginPreferences-Field"
              :data-pref-key="field.key"
              :data-pref-type="field.type"
            >
              <div class="PluginPreferences-LabelRow">
                <label class="PluginPreferences-Label" :for="`pref-${plugin.name}-${field.key}`">
                  <span>{{ loc(field.title) }}</span>
                  <span v-if="field.required" class="PluginPreferences-Required" aria-hidden="true"
                    >*</span
                  >
                </label>
              </div>
              <p v-if="field.description" class="PluginPreferences-Desc">
                {{ loc(field.description) }}
              </p>

              <div v-if="field.type === 'secret'" class="PluginPreferences-SecretBox">
                <div
                  v-if="secretPresence[field.key] && !editingSecrets[field.key]"
                  class="PluginPreferences-SecretConfigured"
                  :data-testid="`secret-configured-${field.key}`"
                >
                  <span class="PluginPreferences-SecretBadge">
                    <i class="i-ri-shield-check-line" aria-hidden="true" />
                    <span>{{ t('plugin.preferences.secretConfigured') }}</span>
                  </span>
                  <div class="PluginPreferences-SecretActions">
                    <TxButton
                      native-type="button"
                      variant="secondary"
                      size="sm"
                      :data-testid="`secret-update-${field.key}`"
                      @click="startEditingSecret(field.key)"
                    >
                      {{ t('plugin.preferences.secretUpdate') }}
                    </TxButton>
                    <TxButton
                      native-type="button"
                      variant="ghost"
                      size="sm"
                      :loading="clearingSecrets[field.key]"
                      :data-testid="`secret-clear-${field.key}`"
                      @click="clearStoredSecret(field)"
                    >
                      {{ t('plugin.preferences.secretClear') }}
                    </TxButton>
                  </div>
                </div>
                <div v-else class="PluginPreferences-SecretInputRow">
                  <TxInput
                    :id="`pref-${plugin.name}-${field.key}`"
                    class="PluginPreferences-SecretInput"
                    :model-value="secretDrafts[field.key] ?? ''"
                    :type="revealedSecrets[field.key] ? 'text' : 'password'"
                    :placeholder="
                      loc(field.placeholder) || t('plugin.preferences.secretPlaceholder')
                    "
                    autocomplete="new-password"
                    spellcheck="false"
                    @update:model-value="updateSecretDraft(field, String($event ?? ''))"
                  />
                  <button
                    type="button"
                    class="PluginPreferences-EyeBtn"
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
                  <TxButton
                    v-if="secretPresence[field.key] && editingSecrets[field.key]"
                    native-type="button"
                    variant="ghost"
                    size="sm"
                    @click="cancelEditingSecret(field.key)"
                  >
                    {{ t('common.cancel') }}
                  </TxButton>
                </div>
              </div>

              <TxInput
                v-else-if="field.type === 'textarea'"
                :id="`pref-${plugin.name}-${field.key}`"
                :model-value="String(formValues[field.key] ?? '')"
                type="textarea"
                :rows="3"
                :placeholder="loc(field.placeholder)"
                @update:model-value="updateValue(field, String($event ?? ''))"
              />

              <TxSwitch
                v-else-if="field.type === 'boolean'"
                :model-value="formValues[field.key] === true"
                :label="loc(field.label) || loc(field.title)"
                @update:model-value="updateValue(field, Boolean($event))"
              />

              <TxSelect
                v-else-if="field.type === 'select'"
                :model-value="String(formValues[field.key] ?? '')"
                :options="
                  (field.options ?? []).map((opt) => ({
                    label: loc(opt.label),
                    value: opt.value,
                    description: loc(opt.description) || undefined
                  }))
                "
                :placeholder="loc(field.placeholder) || t('corebox.declarative.selectPlaceholder')"
                @update:model-value="updateValue(field, String($event ?? ''))"
              />

              <TxNumberInput
                v-else-if="field.type === 'number'"
                :model-value="
                  typeof formValues[field.key] === 'number'
                    ? (formValues[field.key] as number)
                    : null
                "
                :min="field.min"
                :max="field.max"
                :step="field.step ?? 1"
                :placeholder="loc(field.placeholder)"
                @update:model-value="updateValue(field, $event)"
              />

              <TxInput
                v-else
                :id="`pref-${plugin.name}-${field.key}`"
                :model-value="String(formValues[field.key] ?? '')"
                type="text"
                :placeholder="loc(field.placeholder)"
                @update:model-value="updateValue(field, String($event ?? ''))"
              />

              <p v-if="fieldErrors[field.key]" class="PluginPreferences-FieldError" role="alert">
                {{ fieldErrors[field.key] }}
              </p>
            </div>
          </div>
        </section>

        <footer class="PluginPreferences-Footer">
          <TxButton
            native-type="submit"
            variant="primary"
            size="sm"
            :loading="saving"
            data-testid="preferences-save-btn"
          >
            {{ t('plugin.preferences.save') }}
          </TxButton>
        </footer>
      </form>

      <aside
        v-if="helpMarkdown"
        class="PluginPreferences-Help"
        data-testid="preferences-help-panel"
        :aria-label="t('plugin.preferences.helpTitle')"
      >
        <div class="PluginPreferences-HelpHeader">
          <i class="i-ri-book-open-line" aria-hidden="true" />
          <h3>{{ t('plugin.preferences.helpTitle') }}</h3>
        </div>
        <div class="PluginPreferences-HelpBody">
          <TxMarkdownView :content="helpMarkdown" :sanitize="true" />
        </div>
      </aside>
    </template>
  </div>
</template>

<style lang="scss" scoped>
.PluginPreferences {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  padding: 16px;

  &.has-help {
    @media (min-width: 860px) {
      grid-template-columns: minmax(0, 1.35fr) minmax(260px, 0.95fr);
      align-items: start;
    }
  }
}

.PluginPreferences-Loading {
  padding: 16px;
  border-radius: 10px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-bg-color);
}

.PluginPreferences-Empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 40px 16px;
  color: var(--tx-text-color-secondary);
  font-size: 13px;

  i {
    font-size: 24px;
    opacity: 0.65;
  }

  p {
    margin: 0;
  }
}

.PluginPreferences-Main {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.PluginPreferences-Group {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 16px;
  border-radius: 10px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-bg-color);
}

.PluginPreferences-Field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.PluginPreferences-LabelRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.PluginPreferences-Label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 13px;
  font-weight: 500;
  color: var(--tx-text-color-primary);
}

.PluginPreferences-Required {
  color: var(--tx-color-danger);
}

.PluginPreferences-Deprecated {
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid color-mix(in srgb, var(--tx-color-warning) 35%, transparent);
  color: var(--tx-color-warning);
  font-size: 11px;
  font-weight: 500;
}

.PluginPreferences-Desc,
.PluginPreferences-DeprecatedMsg {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--tx-text-color-secondary);
}

.PluginPreferences-DeprecatedMsg {
  color: var(--tx-color-warning);
}

.PluginPreferences-SecretConfigured {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
}

.PluginPreferences-SecretBadge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 500;
  color: var(--tx-text-color-regular);

  i {
    color: var(--tx-color-success);
    font-size: 14px;
  }
}

.PluginPreferences-SecretActions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.PluginPreferences-SecretInputRow {
  display: flex;
  align-items: center;
  gap: 6px;
}

.PluginPreferences-SecretInput {
  flex: 1 1 auto;
  min-width: 0;
}

.PluginPreferences-EyeBtn {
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
    background: var(--tx-fill-color-lighter);
  }
}

.PluginPreferences-FieldError {
  margin: 0;
  font-size: 12px;
  color: var(--tx-color-danger);
}

.PluginPreferences-Advanced {
  border-radius: 10px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-bg-color);
  overflow: hidden;
}

.PluginPreferences-AdvancedToggle {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 10px 14px;
  border: none;
  background: transparent;
  color: var(--tx-text-color-regular);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--tx-fill-color-lighter);
  }
}

.PluginPreferences-AdvancedCount {
  margin-left: auto;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--tx-fill-color-light);
  color: var(--tx-text-color-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
}

.PluginPreferences-AdvancedBody {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px 16px 16px;
  border-top: 1px solid var(--tx-border-color-lighter);
}

.PluginPreferences-Footer {
  display: flex;
  justify-content: flex-end;
  padding-top: 4px;
}

.PluginPreferences-Help {
  border-radius: 10px;
  border: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-bg-color);
  overflow: hidden;
}

.PluginPreferences-HelpHeader {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-fill-color-lighter);
  color: var(--tx-text-color-primary);

  h3 {
    margin: 0;
    font-size: 13px;
    font-weight: 600;
  }
}

.PluginPreferences-HelpBody {
  padding: 12px 14px;
  font-size: 13px;
  line-height: 1.55;
}
</style>
