<script setup lang="ts">
import type { TagInputEmits, TagInputProps } from './types'
import { computed, ref } from 'vue'
import { TxTag } from '../../tag'

defineOptions({ name: 'TxTagInput' })

const props = withDefaults(defineProps<TagInputProps>(), {
  modelValue: () => [],
  placeholder: 'Add tag',
  disabled: false,
  max: 20,
  allowDuplicates: false,
  separators: () => [','],
  confirmOnBlur: true,
})

const emit = defineEmits<TagInputEmits>()

const inputRef = ref<HTMLInputElement | null>(null)
const inputValue = ref('')

const tags = computed(() => props.modelValue ?? [])

const canAddMore = computed(() => tags.value.length < (props.max ?? 0))
const inputDisabled = computed(() => props.disabled || !canAddMore.value)

function emitChange(next: string[]) {
  emit('update:modelValue', next)
  emit('change', next)
}

function normalizeTag(tag: string): string | null {
  const value = tag.trim()
  if (!value)
    return null
  return value
}

function addTags(values: string[]) {
  if (props.disabled)
    return
  const added: string[] = []
  const next = tags.value.slice()
  for (const raw of values) {
    const tag = normalizeTag(raw)
    if (!tag)
      continue
    if (!props.allowDuplicates && next.includes(tag))
      continue
    if (next.length >= (props.max ?? 0))
      break
    next.push(tag)
    added.push(tag)
  }
  if (added.length) {
    emit('add', added)
    emitChange(next)
  }
}

function removeTag(tag: string, index: number) {
  if (props.disabled)
    return
  const next = tags.value.slice()
  next.splice(index, 1)
  emit('remove', tag)
  emitChange(next)
}

function focusInput() {
  inputRef.value?.focus()
}

function splitBySeparators(value: string): string[] {
  const separators = (props.separators ?? []).filter(Boolean)
  return separators.reduce<string[]>(
    (parts, sep) => parts.flatMap(part => part.split(sep)),
    [value],
  )
}

function onInput(value: string) {
  inputValue.value = value
  const parts = splitBySeparators(value)
  if (parts.length > 1) {
    addTags(parts.slice(0, -1))
    inputValue.value = parts[parts.length - 1] ?? ''
  }
}

function confirmInput() {
  const parts = splitBySeparators(inputValue.value)
  addTags(parts)
  inputValue.value = ''
}

function onKeydown(e: KeyboardEvent) {
  if (e.key === 'Enter') {
    e.preventDefault()
    confirmInput()
    return
  }
  if (e.key === 'Backspace' && !inputValue.value && tags.value.length) {
    const lastIndex = tags.value.length - 1
    const lastTag = tags.value[lastIndex]
    if (lastTag)
      removeTag(lastTag, lastIndex)
  }
}

function onBlur(e: FocusEvent) {
  emit('blur', e)
  if (props.confirmOnBlur)
    confirmInput()
}
</script>

<template>
  <div
    class="tx-tag-input"
    :class="{ 'has-tags': tags.length > 0, 'is-disabled': disabled }"
    @click="focusInput"
  >
    <div class="tx-tag-input__tags">
      <TxTag
        v-for="(tag, index) in tags"
        :key="index"
        class="tx-tag-input__tag"
        :label="tag"
        size="sm"
        closable
        :disabled="disabled"
        @close="removeTag(tag, index)"
      />
      <input
        ref="inputRef"
        class="tx-tag-input__input"
        :value="inputValue"
        :placeholder="inputDisabled ? '' : placeholder"
        :disabled="inputDisabled"
        @input="(e) => onInput((e.target as HTMLInputElement).value)"
        @keydown="onKeydown"
        @focus="(e) => emit('focus', e)"
        @blur="onBlur"
      >
    </div>
  </div>
</template>

<style scoped lang="scss">
.tx-tag-input {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 32px;
  border: 0;
  border-radius: 12px;
  padding: 4px 12px;
  background: var(--tx-bg-color, #fff);
  box-shadow: inset 0 0 0 1px var(--tx-border-color, #dcdfe6);
  cursor: text;

  &.has-tags {
    padding: 4px;

    .tx-tag-input__input {
      padding: 0 8px 0 4px;
    }
  }

  &:hover:not(.is-disabled) {
    box-shadow: inset 0 0 0 1px var(--tx-color-primary-light-3, #79bbff);
  }

  &:focus-within:not(.is-disabled) {
    transition: box-shadow 0.2s ease;
    box-shadow:
      inset 0 0 0 1px var(--tx-color-primary, #409eff),
      0 0 0 3px var(--tx-color-primary-light-7, #c6e2ff);

    @media (prefers-reduced-motion: reduce) {
      transition: none;
    }
  }

  &.is-disabled {
    background: var(--tx-disabled-bg-color, #f5f7fa);
    cursor: not-allowed;

    .tx-tag-input__input {
      color: var(--tx-disabled-text-color, #c0c4cc);
    }

    .tx-tag-input__tags > * {
      color: var(--tx-disabled-text-color, #c0c4cc);
    }
  }
}

.tx-tag-input__tags {
  display: flex;
  align-items: center;
  flex: 1 1 auto;
  flex-wrap: wrap;
  gap: 4px;
  min-width: 0;
}

.tx-tag-input__tag {
  // Concentric with the 12px container radius at 4px inset (12 - 4 = 8) and matched to TxSelect's 24px multi-tag height.
  --tx-tag-height: 24px;
  --tx-tag-radius: 8px;
}

.tx-tag-input__input {
  box-sizing: border-box;
  flex: 1 1 72px;
  min-width: 48px;
  height: 24px;
  line-height: 24px;
  border: none;
  outline: none;
  background: transparent;
  font-size: 14px;
  color: var(--tx-text-color-primary, #303133);
  padding: 0;
}

.tx-tag-input__input::placeholder {
  color: var(--tx-text-color-placeholder, #a8abb2);
}

.tx-tag-input__input:disabled {
  cursor: not-allowed;
}
</style>
