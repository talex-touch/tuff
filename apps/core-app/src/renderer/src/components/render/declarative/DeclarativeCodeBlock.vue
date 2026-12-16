<script setup lang="ts">
import type {
  TuffDeclarativeCodeBlock,
  TuffDeclarativeCodeFormatMode
} from '@talex-touch/utils/core-box'
import { TxButton } from '@talex-touch/tuffex/button'
import { parseSafeJsonTree, sanitizeCodeBlock } from '@talex-touch/utils/core-box'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DeclarativeJsonTreeNode from './DeclarativeJsonTreeNode.vue'

defineOptions({ name: 'DeclarativeCodeBlock' })

const props = withDefaults(
  defineProps<{
    spec: TuffDeclarativeCodeBlock
    copiedKey?: string | null
    copyKey?: string
  }>(),
  {
    copiedKey: null,
    copyKey: 'codeBlock'
  }
)

const emit = defineEmits<{
  (event: 'copy', payload: { key: string; value: string }): void
}>()

const { t, te } = useI18n()

function label(key: string, fallback: string): string {
  return te(key) ? t(key) : fallback
}

const sanitized = computed(() => sanitizeCodeBlock(props.spec))

const jsonTreeState = computed(() => {
  const spec = sanitized.value
  if (!spec) return null
  const wantsJsonTree = spec.jsonTree === true || spec.formatMode === 'tree'
  if (!wantsJsonTree) return null
  const result = parseSafeJsonTree(spec.content)
  return result.ok ? result : null
})

const viewMode = ref<TuffDeclarativeCodeFormatMode>('pretty')
const wrapped = ref(true)
const showAllLines = ref(false)
const expandSignal = ref(0)
const collapseSignal = ref(0)

watch(
  sanitized,
  (spec) => {
    if (!spec) return
    wrapped.value = spec.wrap !== false
    showAllLines.value = false
    if (spec.formatMode) {
      viewMode.value = spec.formatMode
    } else if (spec.jsonTree && jsonTreeState.value?.ok) {
      viewMode.value = 'tree'
    } else {
      viewMode.value = 'pretty'
    }
  },
  { immediate: true }
)

const effectiveMode = computed<TuffDeclarativeCodeFormatMode>(() => {
  if (viewMode.value === 'tree' && !jsonTreeState.value) {
    return 'pretty'
  }
  return viewMode.value
})

const formattedText = computed(() => {
  const spec = sanitized.value
  if (!spec) return ''
  if (effectiveMode.value === 'raw') {
    return spec.content
  }
  if (effectiveMode.value === 'minified' && (spec.language === 'json' || spec.jsonTree)) {
    try {
      return JSON.stringify(JSON.parse(spec.content))
    } catch {
      return spec.content
    }
  }
  if (effectiveMode.value === 'pretty' && (spec.language === 'json' || spec.jsonTree)) {
    try {
      return JSON.stringify(JSON.parse(spec.content), null, 2)
    } catch {
      return spec.content
    }
  }
  return spec.content
})

const allLines = computed(() => formattedText.value.split(/\r\n|\r|\n/))
const maxLinesLimit = computed(() => sanitized.value?.maxLines ?? 0)
const isTruncatedLines = computed(
  () =>
    maxLinesLimit.value > 0 && !showAllLines.value && allLines.value.length > maxLinesLimit.value
)
const visibleLines = computed(() =>
  isTruncatedLines.value ? allLines.value.slice(0, maxLinesLimit.value) : allLines.value
)
const visibleText = computed(() => visibleLines.value.join('\n'))
const isCopied = computed(() => props.copiedKey === props.copyKey)
const canCopy = computed(() => sanitized.value?.copyable !== false)

function handleCopyCode(): void {
  if (!formattedText.value) return
  emit('copy', { key: props.copyKey, value: formattedText.value })
}

function handleNodeCopy(payload: { key: string; value: string }): void {
  emit('copy', payload)
}
</script>

<template>
  <section
    v-if="sanitized"
    class="DeclarativeCodeBlock"
    data-testid="declarative-code-block"
    :aria-label="sanitized.title || sanitized.language || 'Code'"
  >
    <header class="DeclarativeCodeBlock-Header">
      <div class="DeclarativeCodeBlock-Meta">
        <span v-if="sanitized.title" class="DeclarativeCodeBlock-Title">{{ sanitized.title }}</span>
        <span class="DeclarativeCodeBlock-Lang">{{ sanitized.language || 'text' }}</span>
        <span class="DeclarativeCodeBlock-Count">{{ allLines.length }}L</span>
      </div>

      <div class="DeclarativeCodeBlock-Tools">
        <div
          v-if="jsonTreeState"
          class="DeclarativeCodeBlock-ModeGroup"
          role="group"
          aria-label="View mode"
        >
          <button
            type="button"
            class="DeclarativeCodeBlock-ModeBtn"
            :class="{ 'is-active': effectiveMode === 'tree' }"
            :aria-pressed="effectiveMode === 'tree'"
            data-testid="code-mode-tree"
            @mousedown.prevent
            @click="viewMode = 'tree'"
          >
            Tree
          </button>
          <button
            type="button"
            class="DeclarativeCodeBlock-ModeBtn"
            :class="{ 'is-active': effectiveMode === 'pretty' }"
            :aria-pressed="effectiveMode === 'pretty'"
            data-testid="code-mode-pretty"
            @mousedown.prevent
            @click="viewMode = 'pretty'"
          >
            Pretty
          </button>
          <button
            type="button"
            class="DeclarativeCodeBlock-ModeBtn"
            :class="{ 'is-active': effectiveMode === 'raw' }"
            :aria-pressed="effectiveMode === 'raw'"
            data-testid="code-mode-raw"
            @mousedown.prevent
            @click="viewMode = 'raw'"
          >
            Raw
          </button>
        </div>

        <template v-if="effectiveMode === 'tree' && jsonTreeState">
          <button
            type="button"
            class="DeclarativeCodeBlock-MiniBtn"
            data-testid="code-tree-expand-all"
            @mousedown.prevent
            @click="expandSignal += 1"
          >
            +
          </button>
          <button
            type="button"
            class="DeclarativeCodeBlock-MiniBtn"
            data-testid="code-tree-collapse-all"
            @mousedown.prevent
            @click="collapseSignal += 1"
          >
            −
          </button>
        </template>

        <button
          v-else
          type="button"
          class="DeclarativeCodeBlock-MiniBtn"
          :class="{ 'is-active': wrapped }"
          :aria-pressed="wrapped"
          data-testid="code-wrap-toggle"
          @mousedown.prevent
          @click="wrapped = !wrapped"
        >
          Wrap
        </button>

        <TxButton
          v-if="canCopy"
          variant="ghost"
          size="sm"
          data-testid="declarative-code-copy"
          @mousedown.prevent
          @click="handleCopyCode"
        >
          <i :class="isCopied ? 'i-ri-check-line' : 'i-ri-file-copy-line'" aria-hidden="true" />
          <span>
            {{
              isCopied
                ? label('corebox.declarative.copied', 'Copied')
                : label('corebox.declarative.copy', 'Copy')
            }}
          </span>
        </TxButton>
      </div>
    </header>

    <div
      v-if="effectiveMode === 'tree' && jsonTreeState"
      class="DeclarativeCodeBlock-TreeWrap"
      data-testid="declarative-json-tree"
    >
      <ul class="DeclarativeCodeBlock-TreeRoot" role="tree">
        <DeclarativeJsonTreeNode
          :node="jsonTreeState.root"
          :depth="0"
          :expand-signal="expandSignal"
          :collapse-signal="collapseSignal"
          @copy="handleNodeCopy"
        />
      </ul>
      <p v-if="jsonTreeState.truncated" class="DeclarativeCodeBlock-Notice">
        Tree view capped at {{ jsonTreeState.nodeCount }} nodes — switch to Pretty/Raw to inspect
        full output.
      </p>
    </div>

    <div v-else class="DeclarativeCodeBlock-CodeWrap" :class="{ 'is-wrap': wrapped }">
      <ol
        v-if="sanitized.lineNumbers"
        class="DeclarativeCodeBlock-Lines"
        data-testid="declarative-code-lines"
      >
        <li v-for="(line, idx) in visibleLines" :key="idx" class="DeclarativeCodeBlock-Line">
          <span class="DeclarativeCodeBlock-LineNo" aria-hidden="true">{{ idx + 1 }}</span>
          <span class="DeclarativeCodeBlock-LineText">{{ line || ' ' }}</span>
        </li>
      </ol>
      <pre v-else class="DeclarativeCodeBlock-Pre"><code>{{ visibleText }}</code></pre>

      <div v-if="isTruncatedLines" class="DeclarativeCodeBlock-More">
        <button
          type="button"
          class="DeclarativeCodeBlock-MoreBtn"
          data-testid="declarative-code-expand-lines"
          @mousedown.prevent
          @click="showAllLines = true"
        >
          Show all {{ allLines.length }} lines
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped lang="scss">
.DeclarativeCodeBlock {
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 10px;
  overflow: hidden;
  background: var(--tx-fill-color-lighter);
}

.DeclarativeCodeBlock-Header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 8px 6px 12px;
  border-bottom: 1px solid var(--tx-border-color-lighter);
  background: var(--tx-bg-color);
}

.DeclarativeCodeBlock-Meta {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.DeclarativeCodeBlock-Title {
  font-size: 12px;
  font-weight: 600;
  color: var(--tx-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.DeclarativeCodeBlock-Lang,
.DeclarativeCodeBlock-Count {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  color: var(--tx-text-color-secondary);
}

.DeclarativeCodeBlock-Tools {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.DeclarativeCodeBlock-ModeGroup {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border-radius: 7px;
  background: var(--tx-fill-color-lighter);
  border: 1px solid var(--tx-border-color-lighter);
}

.DeclarativeCodeBlock-ModeBtn,
.DeclarativeCodeBlock-MiniBtn {
  height: 22px;
  padding: 0 7px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--tx-text-color-secondary);
  font-size: 11px;
  font-weight: 500;
  cursor: pointer;

  &:hover {
    color: var(--tx-text-color-primary);
    background: var(--tx-fill-color-light);
  }

  &.is-active {
    background: var(--tx-bg-color);
    color: var(--tx-text-color-primary);
    box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter);
  }

  &:focus-visible {
    outline: 2px solid var(--tx-color-primary);
    outline-offset: -1px;
  }
}

.DeclarativeCodeBlock-TreeWrap {
  padding: 8px 10px;
  overflow-x: auto;
}

.DeclarativeCodeBlock-TreeRoot {
  margin: 0;
  padding: 0;
}

.DeclarativeCodeBlock-Notice {
  margin: 8px 0 0;
  font-size: 11px;
  color: var(--tx-text-color-secondary);
}

.DeclarativeCodeBlock-CodeWrap {
  overflow-x: auto;
}

.DeclarativeCodeBlock-Pre {
  margin: 0;
  padding: 10px 12px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  line-height: 1.55;
  color: var(--tx-text-color-primary);
  white-space: pre;
}

.DeclarativeCodeBlock-CodeWrap.is-wrap .DeclarativeCodeBlock-Pre,
.DeclarativeCodeBlock-CodeWrap.is-wrap .DeclarativeCodeBlock-LineText {
  white-space: pre-wrap;
  word-break: break-word;
}

.DeclarativeCodeBlock-Lines {
  list-style: none;
  margin: 0;
  padding: 8px 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  line-height: 1.55;
  color: var(--tx-text-color-primary);
}

.DeclarativeCodeBlock-Line {
  display: grid;
  grid-template-columns: 36px minmax(0, 1fr);
  gap: 8px;
  padding: 0 12px 0 6px;
}

.DeclarativeCodeBlock-LineNo {
  text-align: right;
  user-select: none;
  color: var(--tx-text-color-placeholder);
}

.DeclarativeCodeBlock-LineText {
  white-space: pre;
}

.DeclarativeCodeBlock-More {
  padding: 6px 12px 10px;
  border-top: 1px solid var(--tx-border-color-lighter);
}

.DeclarativeCodeBlock-MoreBtn {
  border: 1px solid var(--tx-border-color-lighter);
  border-radius: 6px;
  padding: 3px 10px;
  background: var(--tx-bg-color);
  color: var(--tx-text-color-regular);
  font-size: 12px;
  cursor: pointer;

  &:hover {
    border-color: var(--tx-border-color);
    color: var(--tx-text-color-primary);
  }
}
</style>
