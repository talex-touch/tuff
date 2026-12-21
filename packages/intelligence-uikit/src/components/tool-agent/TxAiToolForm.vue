<script setup lang="ts">
import type {
  FormField,
  FormFieldValue,
  FormSpec
} from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import type { TxSelectModelValue, TxSelectOption } from '@talex-touch/tuffex/select'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxCheckbox } from '@talex-touch/tuffex/checkbox'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxSelect } from '@talex-touch/tuffex/select'
import { computed, ref, useId, watch } from 'vue'

export type ExtendedToolFormFieldType = FormField['type'] | 'date' | 'slider' | 'radio' | 'multiselect'

export interface ExtendedToolFormField extends Omit<FormField, 'type' | 'default'> {
  type: ExtendedToolFormFieldType
  default?: FormFieldValue | string[]
  min?: number
  max?: number
  step?: number
}

export interface ExtendedToolFormSpec extends Omit<FormSpec, 'fields'> {
  fields: ExtendedToolFormField[]
}

defineOptions({ name: 'TxAiToolForm' })

/**
 * Renders a validated form spec produced by the `tuff_render_form` tool.
 *
 * The spec is declarative and was checked in the main process, so nothing the
 * model wrote is executed here — this maps fixed fields onto tuffex inputs.
 * Supports 9 field types (text, textarea, number, select, checkbox, date, slider,
 * radio, multiselect) while staying 100% backward compatible with base FormSpec.
 */
const props = withDefaults(
  defineProps<{
    spec: FormSpec | ExtendedToolFormSpec
    /** Locks the card as already answered, for a conversation re-rendered from history. */
    submitted?: boolean
    /**
     * A previously typed draft, laid over the spec defaults at mount. The host
     * keeps drafts because a virtualized transcript unmounts this card — and
     * its half-typed state — the moment it scrolls far enough away.
     */
    initialValues?: Record<string, FormFieldValue>
    /** Fallback when the spec carries no `submitLabel`. */
    submitLabel?: string
    resetLabel?: string
    requiredHint?: string
    submittedLabel?: string
    selectPlaceholder?: string
  }>(),
  {
    submitted: false,
    initialValues: undefined,
    submitLabel: 'Submit',
    resetLabel: 'Reset',
    requiredHint: 'This field is required',
    submittedLabel: 'Submitted',
    selectPlaceholder: 'Select an option'
  }
)

const emit = defineEmits<{
  submit: [values: Record<string, FormFieldValue>]
  /** Fires on every edit so the host's draft never trails what is on screen. */
  change: [values: Record<string, FormFieldValue>]
}>()

const fields = computed<ExtendedToolFormField[]>(() => props.spec.fields as ExtendedToolFormField[])
const values = ref<Record<string, FormFieldValue>>(seedValues())
const missingKeys = ref<string[]>([])
const sent = ref(false)

const isSubmitted = computed(() => props.submitted || sent.value)
const submitText = computed(() => props.spec.submitLabel?.trim() || props.submitLabel)

function normalizeMultiselectValue(raw: FormFieldValue | string[] | undefined): string {
  if (Array.isArray(raw)) {
    return raw.map(item => String(item).trim()).filter(Boolean).join(',')
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map(item => item.trim())
      .filter(Boolean)
      .join(',')
  }
  return ''
}

function multiselectItems(field: ExtendedToolFormField): string[] {
  const raw = values.value[field.key]
  if (typeof raw !== 'string' || !raw.trim()) return []
  return raw.split(',').map(item => item.trim()).filter(Boolean)
}

function toggleMultiselectOption(field: ExtendedToolFormField, option: string): void {
  if (isSubmitted.value) return
  const current = new Set(multiselectItems(field))
  if (current.has(option)) current.delete(option)
  else current.add(option)
  setValue(field, [...current].join(','))
}

function sliderNumericValue(field: ExtendedToolFormField): number {
  const raw = Number(values.value[field.key])
  if (Number.isFinite(raw)) return raw
  return typeof field.min === 'number' ? field.min : 0
}

function defaultValues(): Record<string, FormFieldValue> {
  const initial: Record<string, FormFieldValue> = {}
  for (const field of fields.value) {
    if (field.type === 'checkbox') initial[field.key] = field.default === true
    else if (field.type === 'slider') {
      const num = typeof field.default === 'number' ? field.default : Number(field.default)
      initial[field.key] = Number.isFinite(num) ? num : (typeof field.min === 'number' ? field.min : 0)
    }
    else if (field.type === 'multiselect') {
      initial[field.key] = normalizeMultiselectValue(field.default)
    }
    else initial[field.key] = Array.isArray(field.default) ? field.default.join(',') : (field.default ?? '')
  }
  return initial
}

/** Defaults overlaid with the host's draft — but only keys the spec knows. */
function seedValues(): Record<string, FormFieldValue> {
  const seed = defaultValues()
  for (const field of fields.value) {
    const draft = props.initialValues?.[field.key]
    if (draft === undefined) continue
    if (field.type === 'checkbox') {
      if (typeof draft === 'boolean') seed[field.key] = draft
    }
    else if (field.type === 'slider') {
      if (typeof draft === 'number' && Number.isFinite(draft)) seed[field.key] = draft
      else if (typeof draft === 'string' && draft.trim() !== '' && Number.isFinite(Number(draft))) seed[field.key] = Number(draft)
    }
    else if (typeof draft !== 'boolean') {
      seed[field.key] = draft
    }
  }
  return seed
}

function publish(): void {
  emit('change', { ...values.value })
}

// Keyed by content rather than identity: the host recomputes the spec object
// while parsing the tool result, and resetting on every parent render would
// wipe what the user is halfway through typing. A real spec change invalidates
// any draft, so the reset is published too.
watch(
  () => JSON.stringify(props.spec),
  () => {
    values.value = defaultValues()
    missingKeys.value = []
    sent.value = false
    publish()
  }
)

const formUid = useId()

function labelId(key: string): string {
  return `${formUid}-label-${key}`
}

function errorId(key: string): string {
  return `${formUid}-error-${key}`
}

/** Text-shaped fields; a boolean can only land here through a bad default. */
function textValue(field: ExtendedToolFormField): string | number {
  const value = values.value[field.key]
  return typeof value === 'boolean' ? '' : (value ?? '')
}

function selectValue(field: ExtendedToolFormField): string | number {
  const value = values.value[field.key]
  return typeof value === 'boolean' ? '' : (value ?? '')
}

function checkedValue(field: ExtendedToolFormField): boolean {
  return values.value[field.key] === true
}

/** `select` and `checkbox` have their own controls and never reach this. */
function inputType(field: ExtendedToolFormField): 'text' | 'textarea' | 'number' {
  return field.type === 'textarea' || field.type === 'number' ? field.type : 'text'
}

function selectOptions(field: ExtendedToolFormField): TxSelectOption[] {
  return (field.options ?? []).map((option) => ({ value: option, label: option }))
}

function setValue(field: ExtendedToolFormField, value: FormFieldValue | TxSelectModelValue): void {
  values.value[field.key] = Array.isArray(value) ? (value[0] ?? '') : value
  missingKeys.value = missingKeys.value.filter((key) => key !== field.key)
  publish()
}

function isBlank(field: ExtendedToolFormField): boolean {
  const value = values.value[field.key]
  // A required checkbox is a consent box: unticked is unanswered.
  if (field.type === 'checkbox') return value !== true
  if (field.type === 'slider') return typeof value !== 'number' || !Number.isFinite(value)
  if (field.type === 'multiselect') return multiselectItems(field).length === 0
  return value === undefined || value === null || value === ''
}

function collect(): Record<string, FormFieldValue> {
  const answers: Record<string, FormFieldValue> = {}
  for (const field of fields.value) {
    const value = values.value[field.key] ?? ''
    if (field.type === 'slider') {
      const numeric = Number(value)
      answers[field.key] = Number.isFinite(numeric) ? numeric : 0
      continue
    }
    if (field.type !== 'number' || value === '') {
      answers[field.key] = value
      continue
    }
    // The input hands back text; unparseable text stays text so the reader sees
    // what was typed rather than a NaN.
    const numeric = Number(value)
    answers[field.key] = Number.isFinite(numeric) ? numeric : String(value)
  }
  return answers
}

function submit(): void {
  if (isSubmitted.value) return

  const blank = fields.value.filter((field) => field.required && isBlank(field))
  missingKeys.value = blank.map((field) => field.key)
  if (blank.length > 0) return

  sent.value = true
  emit('submit', collect())
}

function reset(): void {
  if (isSubmitted.value) return
  // Back to spec defaults, not to the seed: reset is "discard my draft".
  values.value = defaultValues()
  missingKeys.value = []
  publish()
}
</script>

<template>
  <form class="tx-ai-tool-form" novalidate @submit.prevent="submit">
    <header v-if="spec.title || spec.description" class="tx-ai-tool-form-Header">
      <h4 v-if="spec.title" class="tx-ai-tool-form-Title">
        {{ spec.title }}
      </h4>
      <p v-if="spec.description" class="tx-ai-tool-form-Desc">
        {{ spec.description }}
      </p>
    </header>

    <div
      v-for="field in fields"
      :key="field.key"
      class="tx-ai-tool-form-Field"
      :class="{ 'is-inline': field.type === 'checkbox' }"
    >
      <span :id="labelId(field.key)" class="tx-ai-tool-form-Label">
        {{ field.label }}
        <span v-if="field.required" class="tx-ai-tool-form-Required" aria-hidden="true">*</span>
      </span>

      <TxCheckbox
        v-if="field.type === 'checkbox'"
        :model-value="checkedValue(field)"
        :disabled="isSubmitted"
        :aria-labelledby="labelId(field.key)"
        :aria-invalid="missingKeys.includes(field.key) ? 'true' : undefined"
        :aria-describedby="missingKeys.includes(field.key) ? errorId(field.key) : undefined"
        @update:model-value="(value: boolean) => setValue(field, value)"
      />
      <TxSelect
        v-else-if="field.type === 'select'"
        :model-value="selectValue(field)"
        :options="selectOptions(field)"
        :placeholder="field.placeholder || selectPlaceholder"
        :disabled="isSubmitted"
        :status="missingKeys.includes(field.key) ? 'error' : 'default'"
        :aria-labelledby="labelId(field.key)"
        :aria-invalid="missingKeys.includes(field.key) ? 'true' : undefined"
        :aria-describedby="missingKeys.includes(field.key) ? errorId(field.key) : undefined"
        @update:model-value="(value: TxSelectModelValue) => setValue(field, value)"
      />
      <input
        v-else-if="field.type === 'date'"
        type="date"
        class="tx-ai-tool-form-NativeInput"
        :class="{ 'is-error': missingKeys.includes(field.key) }"
        :value="String(textValue(field))"
        :disabled="isSubmitted"
        :aria-labelledby="labelId(field.key)"
        :aria-invalid="missingKeys.includes(field.key) ? 'true' : undefined"
        :aria-describedby="missingKeys.includes(field.key) ? errorId(field.key) : undefined"
        @input="setValue(field, ($event.target as HTMLInputElement).value)"
      >
      <div v-else-if="field.type === 'slider'" class="tx-ai-tool-form-SliderRow">
        <input
          type="range"
          class="tx-ai-tool-form-Range"
          :min="field.min ?? 0"
          :max="field.max ?? 100"
          :step="field.step ?? 1"
          :value="sliderNumericValue(field)"
          :disabled="isSubmitted"
          :aria-labelledby="labelId(field.key)"
          :aria-invalid="missingKeys.includes(field.key) ? 'true' : undefined"
          :aria-describedby="missingKeys.includes(field.key) ? errorId(field.key) : undefined"
          @input="setValue(field, Number(($event.target as HTMLInputElement).value))"
        >
        <span class="tx-ai-tool-form-SliderValue">{{ sliderNumericValue(field) }}</span>
      </div>
      <div
        v-else-if="field.type === 'radio'"
        class="tx-ai-tool-form-ChoiceGroup"
        role="radiogroup"
        :aria-labelledby="labelId(field.key)"
        :aria-invalid="missingKeys.includes(field.key) ? 'true' : undefined"
        :aria-describedby="missingKeys.includes(field.key) ? errorId(field.key) : undefined"
      >
        <label
          v-for="option in (field.options ?? [])"
          :key="option"
          class="tx-ai-tool-form-Choice"
          :class="{ 'is-disabled': isSubmitted }"
        >
          <input
            type="radio"
            :name="`${formUid}-radio-${field.key}`"
            :value="option"
            :checked="String(values[field.key] ?? '') === option"
            :disabled="isSubmitted"
            @change="setValue(field, option)"
          >
          <span>{{ option }}</span>
        </label>
      </div>
      <div
        v-else-if="field.type === 'multiselect'"
        class="tx-ai-tool-form-ChoiceGroup"
        role="group"
        :aria-labelledby="labelId(field.key)"
        :aria-invalid="missingKeys.includes(field.key) ? 'true' : undefined"
        :aria-describedby="missingKeys.includes(field.key) ? errorId(field.key) : undefined"
      >
        <label
          v-for="option in (field.options ?? [])"
          :key="option"
          class="tx-ai-tool-form-Choice"
          :class="{ 'is-disabled': isSubmitted }"
        >
          <input
            type="checkbox"
            :value="option"
            :checked="multiselectItems(field).includes(option)"
            :disabled="isSubmitted"
            @change="toggleMultiselectOption(field, option)"
          >
          <span>{{ option }}</span>
        </label>
      </div>
      <TxInput
        v-else
        :model-value="textValue(field)"
        :type="inputType(field)"
        :placeholder="field.placeholder || ''"
        :rows="3"
        :disabled="isSubmitted"
        :class="{ 'is-error': missingKeys.includes(field.key) }"
        :aria-labelledby="labelId(field.key)"
        :aria-invalid="missingKeys.includes(field.key) ? 'true' : undefined"
        :aria-describedby="missingKeys.includes(field.key) ? errorId(field.key) : undefined"
        @update:model-value="(value: string | number) => setValue(field, value)"
      />

      <p
        v-if="missingKeys.includes(field.key)"
        :id="errorId(field.key)"
        class="tx-ai-tool-form-Error"
        role="alert"
      >
        {{ requiredHint }}
      </p>
    </div>

    <footer class="tx-ai-tool-form-Actions">
      <TxButton native-type="submit" variant="primary" size="sm" :disabled="isSubmitted">
        {{ submitText }}
      </TxButton>
      <TxButton v-if="!isSubmitted" native-type="button" variant="ghost" size="sm" @click="reset">
        {{ resetLabel }}
      </TxButton>
      <span v-else class="tx-ai-tool-form-Sent" role="status">{{ submittedLabel }}</span>
    </footer>
  </form>
</template>

<style lang="scss" scoped>
.tx-ai-tool-form {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  width: 100%;
}

.tx-ai-tool-form-Header {
  display: flex;
  flex-direction: column;
  gap: 0.25rem;
}

.tx-ai-tool-form-Title {
  margin: 0;
  color: var(--shell-text-primary, var(--tx-text-color-primary));
  font-size: var(--shell-fs-md, 14px);
  font-weight: 600;
}

.tx-ai-tool-form-Desc {
  margin: 0;
  color: var(--shell-text-muted, var(--tx-text-color-secondary));
  font-size: var(--shell-fs-sm, 13px);
}

.tx-ai-tool-form-Field {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;

  &.is-inline {
    flex-direction: row;
    align-items: center;
    gap: 0.5rem;
  }
}

.tx-ai-tool-form-Label {
  color: var(--shell-text-secondary, var(--tx-text-color-regular));
  font-size: var(--shell-fs-sm, 13px);
}

.tx-ai-tool-form-Required {
  color: var(--shell-danger, var(--tx-color-danger));
}

.tx-ai-tool-form-Error {
  margin: 0;
  color: var(--shell-danger, var(--tx-color-danger));
  font-size: var(--shell-fs-sm, 13px);
}

.tx-ai-tool-form :deep(.is-error) {
  border-color: var(--shell-danger, var(--tx-color-danger));
}

.tx-ai-tool-form-Actions {
  display: flex;
  align-items: center;
  gap: 0.5rem;
}

.tx-ai-tool-form-Sent {
  color: var(--shell-text-muted, var(--tx-text-color-secondary));
  font-size: var(--shell-fs-sm, 13px);
}

.tx-ai-tool-form-NativeInput {
  width: 100%;
  padding: 6px 10px;
  border: 1px solid var(--shell-border, var(--tx-border-color-light));
  border-radius: var(--shell-radius-sm, 6px);
  background: var(--shell-bg, var(--tx-bg-color));
  color: var(--shell-text-primary, var(--tx-text-color-primary));
  font: inherit;
  font-size: var(--shell-fs-sm, 13px);
  box-sizing: border-box;
}

.tx-ai-tool-form-SliderRow {
  display: flex;
  align-items: center;
  gap: 10px;
}

.tx-ai-tool-form-Range {
  flex: 1 1 auto;
  accent-color: var(--shell-primary, var(--tx-color-primary));
}

.tx-ai-tool-form-SliderValue {
  min-width: 36px;
  text-align: end;
  font-variant-numeric: tabular-nums;
  font-size: var(--shell-fs-sm, 13px);
  color: var(--shell-text-primary, var(--tx-text-color-primary));
}

.tx-ai-tool-form-ChoiceGroup {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
}

.tx-ai-tool-form-Choice {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--shell-fs-sm, 13px);
  color: var(--shell-text-primary, var(--tx-text-color-primary));
  cursor: pointer;

  &.is-disabled {
    opacity: 0.55;
    cursor: not-allowed;
  }
}
</style>
