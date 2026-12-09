<script setup lang="ts">
import type { TxSize, TxValidationState } from '@talex-touch/tuffex-core'
import type { FormControlKind, FormControlSize, FormFieldSource } from '../../../../utils/form-field'
import type { FieldProps, FieldSlotProps } from './types'
import { normalizeTxSize, normalizeTxValidationState } from '@talex-touch/tuffex-core'
import { computed, provide, shallowRef, useId, useSlots } from 'vue'
import { TX_FORM_FIELD_KEY } from '../../../../utils/form-field'
import { TX_FIELD_DEFAULTS, TX_FIELD_VARIANTS } from './types'

defineOptions({
  name: 'TxField',
})

const props = withDefaults(defineProps<FieldProps>(), {
  label: '',
  forId: '',
  required: false,
  requiredLabel: 'required',
  hint: '',
  error: '',
  validation: TX_FIELD_DEFAULTS.validation,
  controlFirst: false,
  disabled: false,
  readonly: false,
  size: TX_FIELD_DEFAULTS.size,
})

const slots = useSlots()
const generatedId = useId()
let ownerToken: object | null = null
const controlKindGetter = shallowRef<(() => FormControlKind) | null>(null)
const controlKind = computed<FormControlKind>(() => controlKindGetter.value?.() ?? 'input')

const controlId = computed(() => props.forId || `tx-field-${generatedId}`)
const hasLabel = computed(() => Boolean(props.label || slots.label))
const hasHint = computed(() => Boolean(props.hint || slots.hint))
const hasError = computed(() => Boolean(props.error || slots.error))

const normalizedSize = computed<TxSize>(() =>
  normalizeTxSize(props.size, 'TxField', TX_FIELD_DEFAULTS.size),
)

const effectiveValidation = computed<TxValidationState>(() => {
  const normalized = normalizeTxValidationState(props.validation, 'TxField', TX_FIELD_DEFAULTS.validation)
  if (hasError.value && normalized === 'default')
    return 'error'
  return normalized
})

const isInvalid = computed(() => effectiveValidation.value === 'error')
const labelId = computed(() => (hasLabel.value ? `${controlId.value}-label` : undefined))
const labelFor = computed(() => (controlKind.value === 'group' ? undefined : controlId.value))
const hintId = computed(() => (hasHint.value ? `${controlId.value}-hint` : undefined))
const errorId = computed(() => (hasError.value ? `${controlId.value}-error` : undefined))

const describedBy = computed(() =>
  [errorId.value, hintId.value].filter(Boolean).join(' ') || undefined,
)

const formControlSize = computed<FormControlSize>(() =>
  normalizedSize.value === 'xs' ? 'sm' : normalizedSize.value,
)

const fieldSource: FormFieldSource = {
  get controlId() {
    return controlId.value
  },
  get labelId() {
    return labelId.value
  },
  get messageId() {
    return errorId.value
  },
  get hintId() {
    return hintId.value
  },
  get label() {
    return props.label
  },
  get labelledBy() {
    return controlKind.value === 'group' ? 'aria' : 'for'
  },
  get invalid() {
    return isInvalid.value
  },
  get required() {
    return props.required
  },
  get disabled() {
    return props.disabled
  },
  get readonly() {
    return props.readonly
  },
  get size() {
    return formControlSize.value
  },
  claim(token: object) {
    if (ownerToken === null) {
      ownerToken = token
      return true
    }
    return ownerToken === token
  },
  adopt(token: object, kind: () => FormControlKind) {
    if (ownerToken === token)
      controlKindGetter.value = kind
  },
  release(token: object) {
    if (ownerToken === token) {
      ownerToken = null
      controlKindGetter.value = null
    }
  },
  protect() {
    return () => {}
  },
}

provide(TX_FORM_FIELD_KEY, fieldSource)

const slotProps = computed<FieldSlotProps>(() => ({
  id: controlId.value,
  labelId: labelId.value,
  hintId: hintId.value,
  errorId: errorId.value,
  describedBy: describedBy.value,
  invalid: isInvalid.value,
  validation: effectiveValidation.value,
  required: props.required,
  disabled: props.disabled,
  readonly: props.readonly,
}))

const rootClasses = computed(() => [
  'tx-field',
  TX_FIELD_VARIANTS.validation[effectiveValidation.value].classes,
  TX_FIELD_VARIANTS.size[normalizedSize.value].classes,
  props.controlFirst
    ? TX_FIELD_VARIANTS.layout['control-first'].classes
    : TX_FIELD_VARIANTS.layout.stacked.classes,
  {
    'tx-field--required': props.required,
    'tx-field--disabled': props.disabled,
    'tx-field--readonly': props.readonly,
  },
])

const messageRole = computed(() => (isInvalid.value ? 'alert' : 'status'))
const messageLive = computed(() => (isInvalid.value ? 'assertive' : 'polite'))
</script>

<template>
  <div
    :class="rootClasses"
    :data-validation="effectiveValidation"
    :data-size="normalizedSize"
  >
    <template v-if="controlFirst">
      <div class="tx-field__inline-row">
        <div class="tx-field__control">
          <slot v-bind="slotProps" />
        </div>
        <div v-if="hasLabel || hasHint" class="tx-field__inline-meta">
          <label v-if="hasLabel" :id="labelId" :for="labelFor" class="tx-field__label">
            <slot name="label">{{ label }}</slot>
            <span v-if="required" class="tx-field__required" aria-hidden="true">*</span>
            <span v-if="required" class="tx-field__sr-only">{{ requiredLabel }}</span>
          </label>
          <p v-if="hasHint" :id="hintId" class="tx-field__hint">
            <slot name="hint">
              {{ hint }}
            </slot>
          </p>
        </div>
      </div>

      <p
        v-if="hasError"
        :id="errorId"
        class="tx-field__message"
        :role="messageRole"
        :aria-live="messageLive"
      >
        <slot name="error">
          {{ error }}
        </slot>
      </p>
    </template>

    <template v-else>
      <div v-if="hasLabel" class="tx-field__label-row">
        <label :id="labelId" :for="labelFor" class="tx-field__label">
          <slot name="label">{{ label }}</slot>
          <span v-if="required" class="tx-field__required" aria-hidden="true">*</span>
          <span v-if="required" class="tx-field__sr-only">{{ requiredLabel }}</span>
        </label>
      </div>

      <div class="tx-field__control">
        <slot v-bind="slotProps" />
      </div>

      <p
        v-if="hasError"
        :id="errorId"
        class="tx-field__message"
        :role="messageRole"
        :aria-live="messageLive"
      >
        <slot name="error">
          {{ error }}
        </slot>
      </p>

      <p v-if="hasHint" :id="hintId" class="tx-field__hint">
        <slot name="hint">
          {{ hint }}
        </slot>
      </p>
    </template>
  </div>
</template>

<style scoped lang="scss">
.tx-field {
  --tx-field-gap: 6px;
  --tx-field-label-size: 13px;
  --tx-field-message-size: 12px;

  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: var(--tx-field-gap);
}

.tx-field--size-xs {
  --tx-field-gap: 4px;
  --tx-field-label-size: 12px;
}

.tx-field--size-sm {
  --tx-field-gap: 5px;
  --tx-field-label-size: 13px;
}

.tx-field--size-md {
  --tx-field-gap: 6px;
  --tx-field-label-size: 13px;
}

.tx-field--size-lg {
  --tx-field-gap: 8px;
  --tx-field-label-size: 14px;
}

.tx-field__label-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  min-width: 0;
}

.tx-field__label {
  display: inline-flex;
  align-items: baseline;
  gap: 3px;
  font-size: var(--tx-field-label-size);
  line-height: 1.4;
  font-weight: var(--tx-font-weight-medium, 500);
  color: var(--tx-text-color-primary, #303133);
}

.tx-field--disabled .tx-field__label {
  color: var(--tx-disabled-text-color, #a8abb2);
}

.tx-field__required {
  color: var(--tx-color-danger, #f56c6c);
}

.tx-field__sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

.tx-field__control {
  min-width: 0;
}

.tx-field__inline-row {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  min-width: 0;
}

.tx-field--control-first .tx-field__control {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  min-height: 20px;
}

.tx-field__inline-meta {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  flex: 1 1 auto;
}

.tx-field__hint {
  margin: 0;
  font-size: var(--tx-field-message-size);
  line-height: 1.45;
  color: var(--tx-text-color-secondary, #909399);
  text-wrap: pretty;
}

.tx-field__message {
  margin: 0;
  font-size: var(--tx-field-message-size);
  line-height: 1.45;
  color: var(--tx-text-color-regular, #606266);
  text-wrap: pretty;
}

// Contrast-verified hue mixes against primary ink across light/dark/high-contrast themes
// (per TuffEx Design Rules: danger 55%, warning 45%, success 45% clear >= 4.5:1).
.tx-field--validation-error .tx-field__message {
  color: color-mix(in srgb, var(--tx-color-danger, #f56c6c) 55%, var(--tx-text-color-primary, #303133));
}

.tx-field--validation-warning .tx-field__message {
  color: color-mix(in srgb, var(--tx-color-warning, #e6a23c) 45%, var(--tx-text-color-primary, #303133));
}

.tx-field--validation-success .tx-field__message {
  color: color-mix(in srgb, var(--tx-color-success, #67c23a) 45%, var(--tx-text-color-primary, #303133));
}
</style>
