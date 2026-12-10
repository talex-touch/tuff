<script setup lang="ts">
import type { CodeEditorLanguage, CodeEditorViewMode } from '@talex-touch/tuffex-editors/code-editor'
import { TxCodeEditor } from '@talex-touch/tuffex-editors/code-editor'
import { useClipboard } from '@talex-touch/utils/plugin/sdk/clipboard'
import { isDark } from '~/composables/dark'
import { forceMaxCoreBox, useCoreBoxInput } from '~/composables/useCoreBoxInput'
import { formatClipboardError, useJsonFormatter } from '~/composables/useJsonFormatter'

defineOptions({
  name: 'JsonPage',
})

// Use composables
const {
  inputJson,
  outputJson,
  outputLanguage,
  queryExpression,
  errorMessage,
  isValidJson,
  isDiffMode,
  showToast,
  toastMessage,
  toastType,
  consumeSkipAutoExecute,
  showNotification,
  formatJson,
  minifyJson,
  validateJson,
  executeQuery,
  toYaml,
  toXml,
  sortKeys,
  escapeJson,
  unescapeJson,
  flattenJson,
  diffJson,
  pasteFromClipboard,
  copyOutput,
  swapEditors,
  clearAll,
} = useJsonFormatter()

interface CodeEditorHandle {
  focus?: () => void
  getView?: () => unknown
}

interface CodeMirrorViewLike {
  scrollDOM?: HTMLElement
  state?: {
    replaceSelection?: (text: string) => unknown
  }
  dispatch?: (transaction: unknown) => void
}

const clipboard = useClipboard()

// 监听 CoreBox 输入
useCoreBoxInput((text) => {
  inputJson.value = text
  focusInputEditor()
})

const editorTheme = computed(() => (isDark.value ? 'dark' : 'light'))
const outputEditorLanguage = computed<CodeEditorLanguage>(() =>
  outputLanguage.value === 'yaml' ? 'yaml' : 'json',
)
const outputSupportsStructuredMode = computed(
  () => outputLanguage.value === 'json' || outputLanguage.value === 'yaml',
)
const outputViewMode = ref<CodeEditorViewMode>('code')
const editorsContainerRef = ref<HTMLElement | null>(null)
const inputEditorRef = ref<CodeEditorHandle | null>(null)
const outputEditorRef = ref<CodeEditorHandle | null>(null)
const followScroll = ref(true)
let focusTimer: number | undefined
let scrollSyncFrame: number | undefined
let scrollReadyObserver: MutationObserver | null = null
let syncingScroll = false
let boundInputScrollDom: HTMLElement | null = null
let boundOutputScrollDom: HTMLElement | null = null

function getScrollDom(handle: CodeEditorHandle | null): HTMLElement | null {
  const view = handle?.getView?.() as CodeMirrorViewLike | null | undefined
  return view?.scrollDOM instanceof HTMLElement ? view.scrollDOM : null
}

function focusInputEditor(): void {
  inputEditorRef.value?.focus?.()
  void nextTick(() => {
    if (focusTimer !== undefined) {
      window.clearTimeout(focusTimer)
    }
    focusTimer = window.setTimeout(() => {
      inputEditorRef.value?.focus?.()
      focusTimer = undefined
    }, 200)
  })
}

async function handleInputPaste(event: ClipboardEvent): Promise<void> {
  // Always intercept native paste in the input pane so clipboard reads pass through the
  // plugin clipboard SDK and stay subject to the manifest's `clipboard.read` permission gate.
  event.preventDefault()
  event.stopPropagation()
  try {
    const { text } = await clipboard.read()
    const view = inputEditorRef.value?.getView?.() as CodeMirrorViewLike | null | undefined
    if (view?.state?.replaceSelection && view.dispatch) {
      view.dispatch(view.state.replaceSelection(text))
    }
    else {
      inputJson.value = text
    }
  }
  catch (error) {
    showNotification(formatClipboardError(error, 'read'), 'error')
  }
}

function syncScrollDom(source: HTMLElement, target: HTMLElement): void {
  if (!followScroll.value || syncingScroll)
    return

  const sourceMax = Math.max(0, source.scrollHeight - source.clientHeight)
  const targetMax = Math.max(0, target.scrollHeight - target.clientHeight)
  const ratio = sourceMax > 0 ? source.scrollTop / sourceMax : 0

  syncingScroll = true
  target.scrollTop = ratio * targetMax
  if (scrollSyncFrame !== undefined) {
    window.cancelAnimationFrame(scrollSyncFrame)
  }
  scrollSyncFrame = window.requestAnimationFrame(() => {
    syncingScroll = false
    scrollSyncFrame = undefined
  })
}

function handleInputScroll(): void {
  if (boundInputScrollDom && boundOutputScrollDom)
    syncScrollDom(boundInputScrollDom, boundOutputScrollDom)
}

function handleOutputScroll(): void {
  if (boundInputScrollDom && boundOutputScrollDom)
    syncScrollDom(boundOutputScrollDom, boundInputScrollDom)
}

function unbindEditorScrollSync(): void {
  boundInputScrollDom?.removeEventListener('scroll', handleInputScroll)
  boundOutputScrollDom?.removeEventListener('scroll', handleOutputScroll)
  boundInputScrollDom = null
  boundOutputScrollDom = null
}

function bindEditorScrollSync(): boolean {
  const inputDom = getScrollDom(inputEditorRef.value)
  const outputDom = getScrollDom(outputEditorRef.value)
  if (!inputDom || !outputDom) {
    return false
  }
  if (inputDom === boundInputScrollDom && outputDom === boundOutputScrollDom)
    return true

  unbindEditorScrollSync()
  boundInputScrollDom = inputDom
  boundOutputScrollDom = outputDom
  boundInputScrollDom.addEventListener('scroll', handleInputScroll, { passive: true })
  boundOutputScrollDom.addEventListener('scroll', handleOutputScroll, { passive: true })
  return true
}

function observeEditorsForScrollSync(): void {
  if (bindEditorScrollSync() || typeof MutationObserver === 'undefined' || !editorsContainerRef.value) {
    return
  }
  scrollReadyObserver?.disconnect()
  scrollReadyObserver = new MutationObserver(() => {
    if (bindEditorScrollSync()) {
      scrollReadyObserver?.disconnect()
      scrollReadyObserver = null
    }
  })
  scrollReadyObserver.observe(editorsContainerRef.value, {
    childList: true,
    subtree: true,
  })
}

function toggleFollowScroll(): void {
  followScroll.value = !followScroll.value
  observeEditorsForScrollSync()
  if (followScroll.value && boundInputScrollDom && boundOutputScrollDom) {
    syncScrollDom(boundInputScrollDom, boundOutputScrollDom)
  }
}

// Watch input changes for auto-execution
watch(
  [inputJson, queryExpression],
  () => {
    if (consumeSkipAutoExecute() || isDiffMode.value) {
      return
    }
    if (inputJson.value.trim()) {
      executeQuery()
    }
    else {
      outputJson.value = ''
      errorMessage.value = ''
      isValidJson.value = true
    }
  },
  { immediate: true },
)

watch(outputSupportsStructuredMode, (supported) => {
  if (!supported && outputViewMode.value !== 'code') {
    outputViewMode.value = 'code'
  }
})

watch([outputLanguage, isDiffMode, outputViewMode], () => {
  void nextTick(() => observeEditorsForScrollSync())
})

// Handle keyboard shortcuts
function handleKeydown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
    e.preventDefault()
    executeQuery()
  }
}

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  window.addEventListener('focus', focusInputEditor)
  observeEditorsForScrollSync()
  await forceMaxCoreBox()
  focusInputEditor()
})

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeydown)
  window.removeEventListener('focus', focusInputEditor)
  scrollReadyObserver?.disconnect()
  scrollReadyObserver = null
  unbindEditorScrollSync()
  if (focusTimer !== undefined) {
    window.clearTimeout(focusTimer)
  }
  if (scrollSyncFrame !== undefined) {
    window.cancelAnimationFrame(scrollSyncFrame)
  }
})
</script>

<template>
  <div h-full w-full flex flex-col>
    <!-- Header -->
    <header
      flex="~ items-center justify-between"
      h-9
      shrink-0
      border-b
      border-gray-200
      px-3
      dark:border-gray-700
    >
      <!-- Left: Input actions -->
      <div flex="~ items-center gap-0.5">
        <button class="toolbar-btn group" @click="pasteFromClipboard">
          <div i-carbon-paste />
          <span class="btn-text">粘贴</span>
        </button>
        <button class="toolbar-btn group" @click="formatJson">
          <div i-carbon-code />
          <span class="btn-text">格式化</span>
        </button>
        <button class="toolbar-btn group" @click="minifyJson">
          <div i-carbon-minimize />
          <span class="btn-text">压缩</span>
        </button>
        <button class="toolbar-btn group" @click="validateJson">
          <div i-carbon-checkmark />
          <span class="btn-text">验证</span>
        </button>
        <button class="toolbar-btn group" @click="sortKeys">
          <div i-carbon-sort-ascending />
          <span class="btn-text">排序</span>
        </button>
      </div>

      <!-- Center: Convert actions -->
      <div flex="~ items-center gap-0.5">
        <button class="toolbar-btn group" @click="toYaml">
          <div i-carbon-document />
          <span class="btn-text">YAML</span>
        </button>
        <button class="toolbar-btn group" @click="toXml">
          <div i-carbon-document-blank />
          <span class="btn-text">XML</span>
        </button>
        <div class="toolbar-divider" />
        <button class="toolbar-btn group" @click="escapeJson">
          <div i-carbon-quotes />
          <span class="btn-text">转义</span>
        </button>
        <button class="toolbar-btn group" @click="unescapeJson">
          <div i-carbon-text-clear-format />
          <span class="btn-text">反转义</span>
        </button>
        <div class="toolbar-divider" />
        <button class="toolbar-btn group" @click="flattenJson">
          <div i-carbon-flow />
          <span class="btn-text">扁平化</span>
        </button>
        <button
          class="toolbar-btn group"
          :class="{ 'is-active': isDiffMode }"
          :aria-pressed="isDiffMode"
          :title="isDiffMode ? '执行左右 JSON 差异对比' : '对比左右两侧 JSON（首次点击开启右侧编辑）'"
          @click="diffJson"
        >
          <div i-carbon-compare />
          <span class="btn-text">{{ isDiffMode ? '执行对比' : '对比' }}</span>
        </button>
      </div>

      <!-- Right: Output actions -->
      <div flex="~ items-center gap-0.5">
        <button
          class="toolbar-btn group"
          :class="{ 'is-active': followScroll }"
          :aria-pressed="followScroll"
          :aria-label="followScroll ? '关闭跟随滚动' : '开启跟随滚动'"
          :title="followScroll ? '关闭跟随滚动' : '开启跟随滚动'"
          @click="toggleFollowScroll"
        >
          <div v-if="followScroll" i-carbon-link />
          <div v-else i-carbon-unlink />
          <span class="btn-text">跟随</span>
        </button>
        <button class="toolbar-btn group" @click="copyOutput">
          <div i-carbon-copy />
          <span class="btn-text">复制</span>
        </button>
        <button class="toolbar-btn group" @click="swapEditors">
          <div i-carbon-arrows-horizontal />
          <span class="btn-text">交换</span>
        </button>
        <button class="toolbar-btn group" @click="clearAll">
          <div i-carbon-trash-can />
          <span class="btn-text">清空</span>
        </button>
      </div>
    </header>

    <!-- Main content -->
    <div ref="editorsContainerRef" flex="~ 1" min-h-0 overflow-hidden>
      <!-- Left: Input Editor -->
      <div
        flex="~ col"
        w="1/2"
        min-h-0
        border-r
        border-gray-200
        dark:border-gray-700
        @paste.capture="handleInputPaste"
      >
        <TxCodeEditor
          ref="inputEditorRef"
          v-model="inputJson"
          language="json"
          :theme="editorTheme"
          :line-numbers="true"
          :line-wrapping="true"
          :tab-size="2"
          :lint="true"
          :search="true"
          class="json-pane-editor h-full w-full"
          @focus="observeEditorsForScrollSync"
        />
      </div>

      <!-- Right: Output Editor -->
      <div flex="~ col" w="1/2" relative min-h-0>
        <TxCodeEditor
          ref="outputEditorRef"
          v-model="outputJson"
          v-model:view-mode="outputViewMode"
          :language="outputEditorLanguage"
          :theme="editorTheme"
          :read-only="!isDiffMode"
          :line-numbers="true"
          :line-wrapping="true"
          :tab-size="2"
          :lint="outputSupportsStructuredMode"
          :search="true"
          :view-mode-toggle="outputSupportsStructuredMode"
          class="json-pane-editor h-full w-full"
          @focus="observeEditorsForScrollSync"
        />

        <!-- Floating Toast Notification -->
        <Transition name="toast">
          <div
            v-if="showToast || errorMessage"
            flex="~ items-center gap-2"
            fixed
            bottom-16
            right-4
            z-50
            rounded-lg
            px-4
            py-3
            shadow-lg
            :class="
              errorMessage
                ? 'bg-red-500 text-white'
                : toastType === 'success'
                  ? 'bg-green-500 text-white'
                  : 'bg-red-500 text-white'
            "
          >
            <div
              :class="
                errorMessage
                  ? 'i-carbon-warning'
                  : toastType === 'success'
                    ? 'i-carbon-checkmark-filled'
                    : 'i-carbon-warning'
              "
              text-lg
            />
            <span text-sm>{{ errorMessage || toastMessage }}</span>
          </div>
        </Transition>
      </div>
    </div>

    <!-- Footer: Query Expression -->
    <footer
      flex="~ items-center gap-2"
      h-10
      shrink-0
      border-t
      border-gray-200
      px-4
      dark:border-gray-700
    >
      <span text-sm text-gray-500>this</span>
      <input
        v-model="queryExpression"
        type="text"
        placeholder="Object.values(this).map(x=>x.map(y=>y.name))"
        flex-1
        border
        border-gray-300
        rounded
        bg-transparent
        px-3
        py-1
        text-sm
        outline-none
        dark:border-gray-600
        focus:border-blue-500
      >

      <!-- Status indicator -->
      <div
        v-if="inputJson.trim() && !errorMessage"
        flex="~ items-center gap-1"
        text-sm
        :class="isValidJson ? 'text-green-500' : 'text-red-500'"
      >
        <div
          :class="isValidJson ? 'i-carbon-checkmark-filled' : 'i-carbon-close-filled'"
          text-base
        />
        {{ isValidJson ? "Valid JSON" : "Invalid JSON" }}
      </div>
    </footer>
  </div>
</template>

<style scoped>
.json-pane-editor {
  flex: 1;
  min-height: 0;
  height: 100%;
  border: none;
  border-radius: 0;
  --tx-code-editor-radius: 0px;
  --tx-code-editor-min-height: 100%;
}

.json-pane-editor :deep(.tx-code-editor__view),
.json-pane-editor :deep(.cm-editor),
.json-pane-editor :deep(.cm-scroller) {
  min-height: 0;
  height: 100%;
}

.toolbar-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0;
  height: 26px;
  padding: 0 6px;
  border-radius: 4px;
  font-size: 14px;
  color: #666;
  transition: gap 0.2s ease, transform 0.2s ease;
  overflow: hidden;
  white-space: nowrap;
}

.toolbar-btn.is-active {
  background: rgba(59, 130, 246, 0.14);
  color: #2563eb;
}

.toolbar-btn:hover {
  background: rgba(128, 128, 128, 0.12);
  color: #333;
  gap: 4px;
}

.toolbar-btn:active {
  transform: scale(0.95);
}

.btn-text {
  max-width: 0;
  opacity: 0;
  font-size: 12px;
  transition: all 0.2s ease;
}

.toolbar-btn:hover .btn-text {
  max-width: 60px;
  opacity: 1;
}

:root.dark .toolbar-btn {
  color: #aaa;
}

:root.dark .toolbar-btn:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.toolbar-divider {
  width: 1px;
  height: 14px;
  margin: 0 2px;
  background: rgba(128, 128, 128, 0.25);
}

.toast-enter-active,
.toast-leave-active {
  transition: all 0.3s ease;
}

.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(20px);
}
</style>

<route lang="yaml">
meta:
  layout: json
</route>
