<script setup lang="ts" name="PluginFormView">
import type { TuffFormField, TuffFormSpec } from '@talex-touch/utils/core-box'
import { TxAlert } from '@talex-touch/tuffex/alert'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxNumberInput } from '@talex-touch/tuffex/number-input'
import { TxScroll } from '@talex-touch/tuffex/scroll'
import { TxSelect } from '@talex-touch/tuffex/select'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { redactFormValuesForLog } from '@talex-touch/utils/core-box'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { nextTick, onMounted, reactive, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { coreBoxPluginUiFormSubmitEvent } from '~/modules/plugin/plugin-declarative-ui-events'
import { createRendererLogger } from '~/utils/renderer-log'

const props = defineProps<{
  form: TuffFormSpec
  pluginName: string
  featureId?: string | null
}>()

const emit = defineEmits<{
  (e: 'submitted', payload: { formId: string; result?: unknown }): void
  (e: 'cancel'): void
}>()

const { t } = useI18n()
const transport = useTuffTransport()
const formLog = createRendererLogger('PluginFormView')

const rootRef = ref<HTMLElement | null>(null)
const submitting = ref(false)
const submitError = ref('')
const values = reactive<Record<string, unknown>>({})
const fieldErrors = reactive<Record<string, string>>({})
const revealedSecrets = reactive<Record<string, boolean>>({})

function initFieldState(spec: TuffFormSpec): void {
  for (const key of Object.keys(values)) delete values[key]
  for (const key of Object.keys(fieldErrors)) delete fieldErrors[key]
  for (const key of Object.keys(revealedSecrets)) delete revealedSecrets[key]
  submitError.value = ''

  for (const field of spec.fields) {
    if (field.type === 'secret') {
      // Secrets never populate from defaults or initialValues and never touch searchVal.
      values[field.key] = ''
      revealedSecrets[field.key] = false
      continue
    }

    const initial =
      spec.initialValues && Object.hasOwn(spec.initialValues, field.key)
        ? spec.initialValues[field.key]
        : field.default

    if (field.type === 'boolean') {
      values[field.key] = typeof initial === 'boolean' ? initial : false
    } else if (field.type === 'number') {
      values[field.key] = typeof initial === 'number' && Number.isFinite(initial) ? initial : null
    } else if (field.type === 'select') {
      values[field.key] = typeof initial === 'string' ? initial : (field.options?.[0]?.value ?? '')
    } else {
      values[field.key] = typeof initial === 'string' ? initial : ''
    }
  }
}

watch(
  () => props.form,
  (spec) => {
    initFieldState(spec)
    void nextTick(focusFirstControl)
  },
  { immediate: true }
)

function focusFirstControl(): void {
  const first = rootRef.value?.querySelector<HTMLElement>(
    'input:not([disabled]), textarea:not([disabled]), button[role="switch"]:not([disabled]), [role="combobox"]:not([aria-disabled="true"])'
  )
  first?.focus()
}

onMounted(() => {
  void nextTick(focusFirstControl)
})

function updateFieldValue(field: TuffFormField, nextValue: unknown): void {
  values[field.key] = nextValue
  if (fieldErrors[field.key]) {
    delete fieldErrors[field.key]
  }
  if (submitError.value) {
    submitError.value = ''
  }
}

function toggleSecretReveal(key: string): void {
  revealedSecrets[key] = !revealedSecrets[key]
}

function validateField(field: TuffFormField): string {
  const raw = values[field.key]

  if (field.type === 'boolean') {
    if (field.required && raw !== true) {
      return t('corebox.declarative.formRequired', { field: field.title })
    }
    return ''
  }

  if (field.type === 'number') {
    const empty = raw === null || raw === undefined || raw === ''
    if (empty) {
      return field.required ? t('corebox.declarative.formRequired', { field: field.title }) : ''
    }
    const num = typeof raw === 'number' ? raw : Number(raw)
    if (!Number.isFinite(num)) {
      return t('corebox.declarative.formInvalidNumber', { field: field.title })
    }
    if (typeof field.min === 'number' && num < field.min) {
      return t('corebox.declarative.formMinNumber', { min: field.min })
    }
    if (typeof field.max === 'number' && num > field.max) {
      return t('corebox.declarative.formMaxNumber', { max: field.max })
    }
    return ''
  }

  const str = typeof raw === 'string' ? raw : ''
  if (field.required && str.trim().length === 0) {
    return t('corebox.declarative.formRequired', { field: field.title })
  }
  if (typeof field.maxLength === 'number' && field.maxLength > 0 && str.length > field.maxLength) {
    return t('corebox.declarative.formMaxLength', { max: field.maxLength })
  }
  if (field.type === 'select' && str.length > 0 && field.options?.length) {
    const allowed = field.options.some((option) => option.value === str)
    if (!allowed) {
      return t('corebox.declarative.formInvalidOption', { field: field.title })
    }
  }
  return ''
}

function validateAll(): boolean {
  for (const key of Object.keys(fieldErrors)) delete fieldErrors[key]
  let firstInvalidKey: string | null = null

  for (const field of props.form.fields) {
    const error = validateField(field)
    if (error) {
      fieldErrors[field.key] = error
      if (!firstInvalidKey) firstInvalidKey = field.key
    }
  }

  if (firstInvalidKey) {
    const escaped =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(firstInvalidKey)
        : firstInvalidKey.replace(/"/g, '\\"')
    const target = rootRef.value?.querySelector<HTMLElement>(
      `[data-form-field="${escaped}"] input, [data-form-field="${escaped}"] textarea, [data-form-field="${escaped}"] button`
    )
    target?.focus()
    return false
  }

  return true
}

function buildSubmitPayload(): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  for (const field of props.form.fields) {
    const raw = values[field.key]
    if (field.type === 'number') {
      if (typeof raw === 'number' && Number.isFinite(raw)) {
        payload[field.key] = raw
      }
      continue
    }
    if (field.type === 'boolean') {
      payload[field.key] = raw === true
      continue
    }
    payload[field.key] = typeof raw === 'string' ? raw : ''
  }
  return payload
}

async function handleSubmit(): Promise<void> {
  if (submitting.value) return
  if (!validateAll()) return

  submitting.value = true
  submitError.value = ''
  const payload = buildSubmitPayload()

  try {
    const response = await transport.send(coreBoxPluginUiFormSubmitEvent, {
      pluginName: props.pluginName,
      featureId: props.featureId ?? null,
      formId: props.form.id,
      values: payload
    })
    if (!response?.ok) {
      submitError.value = response?.error || t('corebox.declarative.formSubmitFailed')
      return
    }
    emit('submitted', { formId: props.form.id, result: response.result })
  } catch (error) {
    formLog.error('Failed to submit declarative form', {
      pluginName: props.pluginName,
      formId: props.form.id,
      values: redactFormValuesForLog(props.form, payload),
      error
    })
    submitError.value =
      error instanceof Error && error.message
        ? error.message
        : t('corebox.declarative.formSubmitFailed')
  } finally {
    submitting.value = false
  }
}

function handleCancel(): void {
  if (submitting.value) return
  emit('cancel')
}

function handleKeyDown(event: KeyboardEvent): void {
  if (event.isComposing || event.keyCode === 229) return

  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    handleCancel()
    return
  }

  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault()
    event.stopPropagation()
    void handleSubmit()
    return
  }

  if (event.key === 'Enter' && !event.shiftKey && !event.altKey) {
    const target = event.target as HTMLElement | null
    if (target && target.tagName !== 'TEXTAREA' && target.tagName !== 'BUTTON') {
      event.preventDefault()
      event.stopPropagation()
      void handleSubmit()
      return
    }
  }

  // Keep form typing isolated from global CoreBox list/search keybindings.
  event.stopPropagation()
}
</script>

<template>
  <section ref="rootRef" class="PluginFormView" :aria-label="form.title" @keydown="handleKeyDown">
    <TxScroll no-padding class="PluginFormView-Scroll">
      <form class="PluginFormView-Form" novalidate @submit.prevent="handleSubmit">
        <header class="PluginFormView-Header">
          <h2 class="PluginFormView-Title">{{ form.title }}</h2>
          <p v-if="form.subtitle" class="PluginFormView-Subtitle">{{ form.subtitle }}</p>
        </header>

        <TxAlert
          v-if="submitError"
          type="error"
          :message="submitError"
          class="PluginFormView-Alert"
          data-testid="form-submit-error"
        />

        <div class="PluginFormView-Fields">
          <div
            v-for="field in form.fields"
            :key="field.key"
            class="PluginFormView-Field"
            :data-form-field="field.key"
            :data-field-type="field.type"
          >
            <div class="PluginFormView-LabelRow">
              <label class="PluginFormView-Label" :for="`plugin-form-${form.id}-${field.key}`">
                <span>{{ field.title }}</span>
                <span v-if="field.required" class="PluginFormView-Required" aria-hidden="true"
                  >*</span
                >
              </label>
              <span v-if="field.type === 'secret'" class="PluginFormView-SecretNote">
                <i class="i-ri-lock-line" aria-hidden="true" />
                {{ t('corebox.declarative.secretMaskedHint') }}
              </span>
            </div>

            <p v-if="field.description" class="PluginFormView-Description">
              {{ field.description }}
            </p>

            <div v-if="field.type === 'secret'" class="PluginFormView-SecretRow">
              <TxInput
                :id="`plugin-form-${form.id}-${field.key}`"
                class="PluginFormView-SecretInput"
                :model-value="String(values[field.key] ?? '')"
                :type="revealedSecrets[field.key] ? 'text' : 'password'"
                :placeholder="field.placeholder || ''"
                autocomplete="new-password"
                spellcheck="false"
                @update:model-value="updateFieldValue(field, String($event ?? ''))"
              />
              <button
                type="button"
                class="PluginFormView-EyeButton"
                :data-testid="`secret-toggle-${field.key}`"
                :aria-label="
                  revealedSecrets[field.key]
                    ? t('corebox.declarative.hideSecret')
                    : t('corebox.declarative.showSecret')
                "
                :aria-pressed="revealedSecrets[field.key]"
                @click="toggleSecretReveal(field.key)"
              >
                <i
                  :class="revealedSecrets[field.key] ? 'i-ri-eye-off-line' : 'i-ri-eye-line'"
                  aria-hidden="true"
                />
              </button>
            </div>

            <TxInput
              v-else-if="field.type === 'textarea'"
              :id="`plugin-form-${form.id}-${field.key}`"
              :model-value="String(values[field.key] ?? '')"
              type="textarea"
              :rows="3"
              :placeholder="field.placeholder || ''"
              @update:model-value="updateFieldValue(field, String($event ?? ''))"
            />

            <TxSwitch
              v-else-if="field.type === 'boolean'"
              :model-value="values[field.key] === true"
              :label="field.label || field.title"
              @update:model-value="updateFieldValue(field, Boolean($event))"
            />

            <TxSelect
              v-else-if="field.type === 'select'"
              :model-value="String(values[field.key] ?? '')"
              :options="
                (field.options ?? []).map((opt) => ({
                  label: opt.label,
                  value: opt.value,
                  description: opt.description
                }))
              "
              :placeholder="field.placeholder || t('corebox.declarative.selectPlaceholder')"
              :status="fieldErrors[field.key] ? 'error' : 'default'"
              @update:model-value="updateFieldValue(field, String($event ?? ''))"
            />

            <TxNumberInput
              v-else-if="field.type === 'number'"
              :model-value="
                typeof values[field.key] === 'number' ? (values[field.key] as number) : null
              "
              :min="field.min"
              :max="field.max"
              :step="field.step ?? 1"
              :placeholder="field.placeholder || ''"
              @update:model-value="updateFieldValue(field, $event)"
            />

            <TxInput
              v-else
              :id="`plugin-form-${form.id}-${field.key}`"
              :model-value="String(values[field.key] ?? '')"
              type="text"
              :placeholder="field.placeholder || ''"
              @update:model-value="updateFieldValue(field, String($event ?? ''))"
            />

            <p
              v-if="fieldErrors[field.key]"
              class="PluginFormView-Error"
              role="alert"
              :data-testid="`field-error-${field.key}`"
            >
              {{ fieldErrors[field.key] }}
            </p>
          </div>
        </div>

        <footer class="PluginFormView-Actions">
          <span class="PluginFormView-ShortcutHint">
            {{ t('corebox.declarative.formShortcutHint') }}
          </span>
          <div class="PluginFormView-ActionButtons">
            <TxButton
              native-type="button"
              variant="secondary"
              size="sm"
              :disabled="submitting"
              data-testid="form-cancel-btn"
              @click="handleCancel"
            >
              {{ form.cancelLabel || t('common.cancel') }}
            </TxButton>
            <TxButton
              native-type="submit"
              variant="primary"
              size="sm"
              :loading="submitting"
              data-testid="form-submit-btn"
            >
              {{ form.submitLabel || t('common.confirm') }}
            </TxButton>
          </div>
        </footer>
      </form>
    </TxScroll>
  </section>
</template>

<style scoped lang="scss">
.PluginFormView {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--tx-bg-color);
  color: var(--tx-text-color-primary);
}

.PluginFormView-Scroll {
  flex: 1 1 auto;
  min-height: 0;
}

.PluginFormView-Form {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-width: 560px;
  margin: 0 auto;
  padding: 12px 20px 14px;
}

.PluginFormView-Header {
  padding-bottom: 10px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
}

.PluginFormView-Title {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
}

.PluginFormView-Subtitle {
  margin: 4px 0 0;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
}

.PluginFormView-Fields {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.PluginFormView-Field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.PluginFormView-LabelRow {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.PluginFormView-Label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 13px;
  font-weight: 500;
  color: var(--tx-text-color-primary);
}

.PluginFormView-Required {
  color: var(--tx-color-danger);
}

.PluginFormView-SecretNote {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.PluginFormView-Description {
  margin: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--tx-text-color-secondary);
}

.PluginFormView-SecretRow {
  display: flex;
  align-items: center;
  gap: 6px;
}

.PluginFormView-SecretInput {
  flex: 1 1 auto;
  min-width: 0;
}

.PluginFormView-EyeButton {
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

.PluginFormView-Error {
  margin: 0;
  font-size: 12px;
  color: var(--tx-color-danger);
}

.PluginFormView-Actions {
  position: sticky;
  bottom: 0;
  z-index: 2;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0 4px;
  background: var(--tx-bg-color);
  border-top: 1px solid var(--tx-border-color-lighter);
}

.PluginFormView-ShortcutHint {
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.PluginFormView-ActionButtons {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}
</style>
