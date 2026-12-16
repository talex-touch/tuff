<script setup lang="ts" name="TuffItemPreviewer">
import type { TuffItem } from '@talex-touch/utils'
import type { ResolvedApplication } from '@talex-touch/utils/transport/events/types'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { isElectronRenderer } from '@talex-touch/utils/env'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { AppEvents } from '@talex-touch/utils/transport/events'
import { FileType, getFileTypeFromPath } from '@talex-touch/utils'
import { TxScroll } from '@talex-touch/tuffex/scroll'
import { TxDropdownItem, TxDropdownMenu } from '@talex-touch/tuffex/dropdown-menu'
import { TxSelect } from '@talex-touch/tuffex/select'
import { TxTextTransformer } from '@talex-touch/tuffex-fx/text-transformer'
import { getCurrentRendererPlatformState } from '~/modules/platform/renderer-platform'
import {
  AudioPreview,
  CodePreview,
  DefaultPreview,
  ImagePreview,
  MarkdownPreview,
  TextPreview,
  VideoPreview
} from './preview'
import { splitHighlightedText } from './preview/text-highlight'
import {
  TEXT_ENCODING_OPTIONS,
  type TextEncoding,
  type TextEncodingSelection
} from './preview/text-encoding'

const props = defineProps<{
  item: TuffItem
  searchQuery?: string
}>()

const emit = defineEmits<{
  (event: 'openItem'): void
  (event: 'openWith', applicationId: string): void
}>()

const { t } = useI18n()
const transport = isElectronRenderer() ? useTuffTransport() : null
// Same scroller setup as the results column: native on macOS so the trackpad drives it directly.
const isMac = getCurrentRendererPlatformState().isMac

type FilePreviewType =
  | 'image'
  | 'video'
  | 'audio'
  | 'code'
  | 'markdown'
  | 'text'
  | 'pdf'
  | 'archive'
  | 'document'
  | 'default'

const CODE_EXTENSIONS = new Set([
  'json',
  'yaml',
  'yml',
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'ini',
  'conf',
  'toml'
])

function getFileType(filePath: string): FilePreviewType {
  const extension = filePath.split('.').pop()?.toLowerCase()
  if (!extension) return 'default'

  if (['jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'svg'].includes(extension)) {
    return 'image'
  }
  if (['mp4', 'avi', 'mov', 'mkv', 'webm'].includes(extension)) {
    return 'video'
  }
  if (['mp3', 'wav', 'flac', 'aac', 'ogg'].includes(extension)) {
    return 'audio'
  }
  if (extension === 'md') {
    return 'markdown'
  }
  if (CODE_EXTENSIONS.has(extension)) {
    return 'code'
  }
  if (['txt', 'xml', 'csv', 'log', 'html', 'htm', 'env', 'sh', 'bat', 'ps1'].includes(extension)) {
    return 'text'
  }
  if (getFileTypeFromPath(filePath) === FileType.Code) {
    // Languages outside the editor's supported set still have readable source content.
    return 'text'
  }
  if (['pdf'].includes(extension)) {
    return 'pdf'
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(extension)) {
    return 'archive'
  }
  if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'].includes(extension)) {
    return 'document'
  }
  return 'default'
}

const previewComponent = computed(() => {
  const filePath = props.item.meta?.file?.path
  if (!filePath) return DefaultPreview

  const fileType = getFileType(filePath)

  switch (fileType) {
    case 'image':
      return ImagePreview
    case 'video':
      return VideoPreview
    case 'audio':
      return AudioPreview
    case 'code':
      return CodePreview
    case 'markdown':
      return MarkdownPreview
    case 'text':
      return TextPreview
    default:
      return DefaultPreview
  }
})

const isTextLikePreview = computed(() => {
  const filePath = props.item.meta?.file?.path
  if (!filePath) return false
  const fileType = getFileType(filePath)
  return fileType === 'text' || fileType === 'code' || fileType === 'markdown'
})

const selectedEncoding = ref<TextEncodingSelection>('auto')
const detectedEncoding = ref<TextEncoding | null>(null)

const ENCODING_LABEL_KEYS: Record<TextEncoding, string> = {
  'utf-8': 'encodingUtf8',
  gb18030: 'encodingGb18030',
  big5: 'encodingBig5',
  shift_jis: 'encodingShiftJis',
  'euc-kr': 'encodingEucKr',
  'utf-16le': 'encodingUtf16le',
  'utf-16be': 'encodingUtf16be',
  'windows-1252': 'encodingWindows1252'
}

function encodingLabel(encoding: TextEncoding): string {
  return t(`fileInfo.${ENCODING_LABEL_KEYS[encoding]}`)
}

const encodingOptions = computed(() =>
  TEXT_ENCODING_OPTIONS.map((value) => ({
    value,
    label:
      value === 'auto'
        ? t('fileInfo.encodingAuto', {
            encoding: detectedEncoding.value
              ? encodingLabel(detectedEncoding.value)
              : t('fileInfo.encodingUnknown')
          })
        : encodingLabel(value)
  }))
)

function handleEncodingDetected(encoding: TextEncoding): void {
  detectedEncoding.value = encoding
}

function handleEncodingChange(value: string | number | (string | number)[]): void {
  if (Array.isArray(value)) return
  const next = String(value) as TextEncodingSelection
  if (TEXT_ENCODING_OPTIONS.includes(next)) selectedEncoding.value = next
}

watch(
  () => [props.item.id, props.item.meta?.file?.path] as const,
  () => {
    selectedEncoding.value = 'auto'
    detectedEncoding.value = null
  },
  { immediate: true }
)

const PREVIEW_CACHE_LIMIT = 128
const RAPID_SWITCH_WINDOW_MS = 120
const RAPID_SWITCH_DEBOUNCE_MS = 60

const previewResourceCache = new Map<string, string>()
const defaultApplicationCache = new Map<
  string,
  { application: ResolvedApplication | null; candidates: ResolvedApplication[] }
>()

function setBoundedCache<K, V>(cache: Map<K, V>, key: K, value: V): void {
  if (cache.has(key)) cache.delete(key)
  else if (cache.size >= PREVIEW_CACHE_LIMIT) {
    const oldest = cache.keys().next().value
    if (oldest !== undefined) cache.delete(oldest)
  }
  cache.set(key, value)
}

const RESOURCE_PREVIEW_TYPES = new Set<FilePreviewType>([
  'image',
  'video',
  'audio',
  'code',
  'markdown',
  'text'
])
const previewResourceUrl = ref('')
const previewResourceReady = ref(false)
const imageDimensions = ref('')
let previewRequestVersion = 0
let previewDebounceTimer: ReturnType<typeof setTimeout> | null = null
let lastPreviewFetchAt = 0
let rapidPreviewBurstCount = 0

watch(
  () =>
    [
      props.item.meta?.file?.path,
      props.item.meta?.file?.modified_at,
      props.item.meta?.file?.size
    ] as const,
  ([filePath, modifiedAt, size]) => {
    const requestVersion = ++previewRequestVersion
    if (previewDebounceTimer !== null) {
      clearTimeout(previewDebounceTimer)
      previewDebounceTimer = null
    }
    previewResourceUrl.value = ''
    previewResourceReady.value = false
    imageDimensions.value = ''

    if (!filePath || !RESOURCE_PREVIEW_TYPES.has(getFileType(filePath))) {
      previewResourceReady.value = true
      return
    }

    if (!isElectronRenderer() || !transport) {
      // Browser-only surfaces cannot authorize an original local resource.
      previewResourceReady.value = true
      return
    }

    const cacheKey = `${filePath}|${modifiedAt ?? ''}|${size ?? ''}`
    const cachedUrl = previewResourceCache.get(cacheKey)
    if (cachedUrl !== undefined) {
      previewResourceUrl.value = cachedUrl
      previewResourceReady.value = true
      return
    }

    const executeFetch = async (): Promise<void> => {
      lastPreviewFetchAt = Date.now()
      try {
        const result = await transport.send(AppEvents.fileIndex.previewResource, { path: filePath })
        if (requestVersion !== previewRequestVersion) return
        if (result.success && result.tfileUrl) {
          setBoundedCache(previewResourceCache, cacheKey, result.tfileUrl)
          previewResourceUrl.value = result.tfileUrl
        }
      } catch {
        if (requestVersion === previewRequestVersion) previewResourceUrl.value = ''
      } finally {
        if (requestVersion === previewRequestVersion) previewResourceReady.value = true
      }
    }

    const now = Date.now()
    if (lastPreviewFetchAt > 0 && now - lastPreviewFetchAt < RAPID_SWITCH_WINDOW_MS) {
      rapidPreviewBurstCount += 1
    } else {
      rapidPreviewBurstCount = 0
    }
    if (rapidPreviewBurstCount >= 2) {
      previewDebounceTimer = setTimeout(() => {
        previewDebounceTimer = null
        void executeFetch()
      }, RAPID_SWITCH_DEBOUNCE_MS)
    } else {
      void executeFetch()
    }
  },
  { immediate: true }
)

/**
 * What opens this file: the application a double-click would launch, plus every other handler the
 * OS offers for it. LaunchServices answers both in the main process; until it does, the file
 * keeps its index source label, so the row never renders empty.
 */
const defaultApplication = ref<ResolvedApplication | null>(null)
const candidateApplications = ref<ResolvedApplication[]>([])
const openWithMenuOpen = ref(false)
let applicationRequestVersion = 0
let applicationDebounceTimer: ReturnType<typeof setTimeout> | null = null
let lastApplicationFetchAt = 0
let rapidApplicationBurstCount = 0

watch(
  () => props.item.meta?.file?.path,
  (filePath) => {
    const requestVersion = ++applicationRequestVersion
    if (applicationDebounceTimer !== null) {
      clearTimeout(applicationDebounceTimer)
      applicationDebounceTimer = null
    }
    defaultApplication.value = null
    candidateApplications.value = []
    // A menu left open across a selection change would be showing the previous file's handlers.
    openWithMenuOpen.value = false

    if (!filePath || !isElectronRenderer() || !transport) {
      return
    }

    const cached = defaultApplicationCache.get(filePath)
    if (cached) {
      defaultApplication.value = cached.application
      candidateApplications.value = cached.candidates
      return
    }

    const executeFetch = async (): Promise<void> => {
      lastApplicationFetchAt = Date.now()
      try {
        const result = await transport.send(AppEvents.fileIndex.defaultApplication, {
          path: filePath
        })
        if (requestVersion !== applicationRequestVersion) return
        if (result.success && result.application) {
          const candidates = result.candidates ?? []
          setBoundedCache(defaultApplicationCache, filePath, {
            application: result.application,
            candidates
          })
          defaultApplication.value = result.application
          candidateApplications.value = candidates
        }
      } catch {
        // Keep the index source label; an unavailable association is not an error worth surfacing.
      }
    }

    const now = Date.now()
    if (lastApplicationFetchAt > 0 && now - lastApplicationFetchAt < RAPID_SWITCH_WINDOW_MS) {
      rapidApplicationBurstCount += 1
    } else {
      rapidApplicationBurstCount = 0
    }
    if (rapidApplicationBurstCount >= 2) {
      applicationDebounceTimer = setTimeout(() => {
        applicationDebounceTimer = null
        void executeFetch()
      }, RAPID_SWITCH_DEBOUNCE_MS)
    } else {
      void executeFetch()
    }
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  if (previewDebounceTimer !== null) {
    clearTimeout(previewDebounceTimer)
    previewDebounceTimer = null
  }
  if (applicationDebounceTimer !== null) {
    clearTimeout(applicationDebounceTimer)
    applicationDebounceTimer = null
  }
})

const sourceName = computed(
  () =>
    defaultApplication.value?.displayName || props.item.source?.name || props.item.source?.id || '-'
)
const sourceIdentifier = computed(() =>
  defaultApplication.value ? defaultApplication.value.identifier : ''
)
const openWithLabel = computed(() =>
  t('fileInfo.openWith', { app: defaultApplication.value?.displayName || t('fileInfo.defaultApp') })
)

/**
 * The alternatives worth a menu. One candidate means the only choice is the default, which the
 * button already is - a menu there would be a control whose entire contents duplicate its trigger.
 */
const alternativeApplications = computed(() =>
  candidateApplications.value.length > 1 ? candidateApplications.value : []
)

function handleOpenWith(application: ResolvedApplication): void {
  openWithMenuOpen.value = false
  emit('openWith', application.identifier)
}

function handleDefaultOpen(): void {
  if (defaultApplication.value) {
    emit('openWith', defaultApplication.value.identifier)
  } else if (deepMatchPositionLabel.value) {
    // No trustworthy application identifier: surface a failed jump, not a misleading plain open.
    emit('openWith', '')
  } else {
    emit('openItem')
  }
}

function handleSourceIconError(event: Event): void {
  if (event.currentTarget instanceof HTMLImageElement) {
    event.currentTarget.hidden = true
  }
}

const itemCreatedAt = computed(() => {
  const meta = props.item?.meta as
    | { app?: { createdAt?: string }; file?: { created_at?: string } }
    | undefined
  return meta?.app?.createdAt || meta?.file?.created_at || '-'
})

const deepMatch = computed(() => props.item?.meta?.deepMatch)

const deepMatchKindLabel = computed(() => {
  if (!deepMatch.value?.kind) return ''
  switch (deepMatch.value.kind) {
    case 'semantic':
      return t('fileInfo.deepMatchSemantic')
    case 'content':
      return t('fileInfo.deepMatchContent')
    case 'code':
      return t('fileInfo.deepMatchCode')
    default:
      return ''
  }
})

const deepMatchPositionLabel = computed(() => {
  const page = deepMatch.value?.pageNumber
  const line = deepMatch.value?.lineNumber
  if (page != null && Number.isSafeInteger(page) && page > 0) {
    return t('fileInfo.deepMatchPage', { page })
  }
  if (line != null && Number.isSafeInteger(line) && line > 0) {
    return t('fileInfo.deepMatchLine', { line })
  }
  return ''
})

const deepMatchScoreLabel = computed(() => {
  const score = deepMatch.value?.score
  if (score == null || !Number.isFinite(score) || score < 0 || score > 1) return ''
  return t('fileInfo.deepMatchScore', { score: Math.round(score * 100) })
})

const snippetSegments = computed(() =>
  splitHighlightedText(
    deepMatch.value?.snippet || '',
    deepMatch.value?.matchTerm || props.searchQuery?.trim(),
    deepMatch.value?.highlightRanges
  )
)
</script>

<template>
  <div class="TuffItemPreviewer">
    <TxScroll class="h-full w-full" no-padding :native="isMac" :native-auto-fallback="!isMac">
      <div class="preview-area">
        <div class="open-with">
          <button
            class="open-with-action"
            type="button"
            :title="openWithLabel"
            :aria-label="openWithLabel"
            @click.stop="handleDefaultOpen"
          >
            <img
              v-if="defaultApplication?.icon"
              class="open-with-icon"
              :src="defaultApplication.icon"
              alt=""
              @error="handleSourceIconError"
            />
            <i v-else class="i-ri-external-link-line open-with-icon" aria-hidden="true" />
            <TxTextTransformer
              class="open-with-label"
              :text="openWithLabel"
              mode="fade"
              :duration-ms="200"
              :blur-px="4"
              aria-live="off"
            />
          </button>
          <TxDropdownMenu
            v-if="alternativeApplications.length"
            v-model="openWithMenuOpen"
            placement="bottom-end"
            :min-width="200"
          >
            <template #trigger>
              <button
                class="open-with-more"
                type="button"
                :title="t('fileInfo.openWithOther')"
                :aria-label="t('fileInfo.openWithOther')"
                @click.stop
              >
                <i class="i-ri-arrow-down-s-line" aria-hidden="true" />
              </button>
            </template>
            <TxDropdownItem
              v-for="application in alternativeApplications"
              :key="application.identifier"
              @select="handleOpenWith(application)"
            >
              <span class="open-with-option">
                <img
                  v-if="application.icon"
                  class="open-with-option-icon"
                  :src="application.icon"
                  alt=""
                  @error="handleSourceIconError"
                />
                <span v-else class="open-with-option-icon placeholder" />
                <span class="open-with-option-label">{{ application.displayName }}</span>
              </span>
            </TxDropdownItem>
          </TxDropdownMenu>
        </div>
        <DefaultPreview v-if="previewComponent === DefaultPreview" :item="item" />
        <ImagePreview
          v-else-if="
            previewComponent === ImagePreview && (!previewResourceReady || previewResourceUrl)
          "
          :item="item"
          :resource-url="previewResourceUrl"
          @dimensions-change="imageDimensions = $event"
        />
        <component
          :is="previewComponent"
          v-else-if="previewResourceReady && previewResourceUrl"
          :key="`${item.id}:${previewResourceUrl}:${item.meta?.file?.modified_at ?? ''}:${item.meta?.file?.size ?? ''}`"
          :item="item"
          :resource-url="previewResourceUrl"
          :search-query="searchQuery"
          :encoding="isTextLikePreview ? selectedEncoding : undefined"
          @encoding-detected="handleEncodingDetected"
        />
        <DefaultPreview v-else-if="previewResourceReady" :item="item" />
        <span
          v-if="previewComponent === ImagePreview"
          class="dimension-badge"
          :class="{ 'is-empty': !imageDimensions }"
        >
          <TxTextTransformer :text="imageDimensions" mode="fade" :duration-ms="200" :blur-px="4" />
        </span>
      </div>
      <div v-if="deepMatch?.snippet" class="deep-match m-3 p-3 rounded-lg text-xs">
        <div class="flex items-center justify-between mb-2">
          <div class="deep-match-heading flex items-center gap-1.5 font-medium">
            <i class="i-ri-sparkling-fill" aria-hidden="true" />
            <span>{{ t('fileInfo.deepMatchTitle') }}</span>
            <span
              v-if="deepMatchKindLabel"
              class="deep-match-badge px-1.5 py-0.2 rounded text-[10px] font-normal"
            >
              {{ deepMatchKindLabel }}
            </span>
            <span
              v-if="deepMatchPositionLabel"
              class="deep-match-badge px-1.5 py-0.2 rounded text-[10px] font-mono"
            >
              {{ deepMatchPositionLabel }}
            </span>
          </div>
          <span v-if="deepMatchScoreLabel" class="deep-match-score text-[11px] font-mono">
            {{ deepMatchScoreLabel }}
          </span>
        </div>
        <div
          class="deep-match-snippet font-mono select-text break-words whitespace-pre-wrap max-h-32 overflow-y-auto"
        >
          <template v-for="(segment, index) in snippetSegments" :key="index"
            ><mark v-if="segment.highlighted" class="search-highlight">{{ segment.text }}</mark
            ><template v-else>{{ segment.text }}</template></template
          >
        </div>
      </div>
      <div class="p-4 border-t border-gray-200 dark:border-gray-700">
        <h3 class="text-sm font-semibold mb-4">
          {{ t('fileInfo.title') }}
        </h3>
        <div class="text-xs space-y-2">
          <div
            class="flex justify-between gap-2 border-b border-gray-200 dark:border-gray-700 py-1"
          >
            <div class="w-[80px] text-right">
              {{ t('fileInfo.path') }}
            </div>
            <div class="w-[65%] break-all">
              {{ item?.meta?.file?.path || item?.meta?.app?.path }}
            </div>
          </div>
          <div
            class="flex border-b justify-between gap-2 border-gray-200 dark:border-gray-700 py-1"
          >
            <div class="w-[80px] text-right">
              {{ t('fileInfo.source') }}
            </div>
            <div class="w-[65%] flex items-center gap-1.5 min-w-0">
              <img
                v-if="defaultApplication?.icon"
                class="source-icon"
                :src="defaultApplication.icon"
                alt=""
                @error="handleSourceIconError"
              />
              <span v-else class="source-icon placeholder" />
              <span class="flex flex-col min-w-0">
                <span class="truncate">{{ sourceName }}</span>
                <small v-if="sourceIdentifier" class="truncate opacity-60">{{
                  sourceIdentifier
                }}</small>
              </span>
            </div>
          </div>
          <div
            v-if="item?.meta?.app?.bundleId"
            class="flex justify-between gap-2 border-b border-gray-200 dark:border-gray-700 py-1"
          >
            <div class="w-[80px] text-right">{{ t('fileInfo.bundleId') }}</div>
            <div class="w-[65%] truncate font-mono text-[11px]">
              {{ item.meta.app.bundleId }}
            </div>
          </div>
          <div
            v-if="item?.meta?.app?.version"
            class="flex justify-between gap-2 border-b border-gray-200 dark:border-gray-700 py-1"
          >
            <div class="w-[80px] text-right">{{ t('fileInfo.version') }}</div>
            <div class="w-[65%] truncate font-mono text-[11px]">
              {{ item.meta.app.version }}
            </div>
          </div>
          <div
            v-if="item?.meta?.file?.mime_type"
            class="flex justify-between gap-2 border-b border-gray-200 dark:border-gray-700 py-1"
          >
            <div class="w-[80px] text-right">
              {{ t('fileInfo.contentType') }}
            </div>
            <div class="w-[65%]">
              {{ item.meta.file.mime_type }}
            </div>
          </div>
          <div
            class="flex justify-between gap-2 border-b border-gray-200 dark:border-gray-700 py-1"
          >
            <div class="w-[80px] text-right">
              {{ t('fileInfo.fileSize') }}
            </div>
            <div class="w-[65%]">{{ item?.meta?.file?.size || 0 }} {{ t('fileInfo.bytes') }}</div>
          </div>
          <div
            class="flex justify-between gap-2 border-b border-gray-200 dark:border-gray-700 py-1"
          >
            <div class="w-[80px] text-right">
              {{ t('fileInfo.createdAt') }}
            </div>
            <div class="w-[65%]">
              {{ itemCreatedAt }}
            </div>
          </div>
          <div
            class="flex justify-between gap-2 border-b border-gray-200 dark:border-gray-700 py-1"
          >
            <div class="w-[80px] text-right">
              {{ t('fileInfo.modifiedAt') }}
            </div>
            <div class="w-[65%]">
              {{ item?.meta?.file?.modified_at || '-' }}
            </div>
          </div>
          <div
            v-if="isTextLikePreview && detectedEncoding"
            class="flex justify-between gap-2 border-b border-gray-200 dark:border-gray-700 py-1"
          >
            <div class="w-[80px] text-right">{{ t('fileInfo.encoding') }}</div>
            <TxSelect
              class="encoding-select w-[65%]"
              :model-value="selectedEncoding"
              :options="encodingOptions"
              :searchable="false"
              :aria-label="t('fileInfo.encoding')"
              @update:model-value="handleEncodingChange"
            />
          </div>
        </div>
      </div>
    </TxScroll>
  </div>
</template>

<style lang="scss" scoped>
.TuffItemPreviewer {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  padding: 0.5rem;

  // A fixed stage for the media. The old `max-height: 70%` resolved against the scroller's
  // auto-height content, i.e. to nothing, so a tall screenshot rendered at full size and pushed
  // the info table off the bottom. The picture scales to fit and centres in here.
  .preview-area {
    position: relative;
    flex-shrink: 0;
    height: 280px;
    display: flex;
    justify-content: center;
    align-items: center;
    overflow: hidden;
  }

  .dimension-badge {
    position: absolute;
    left: 4px;
    bottom: 4px;
    z-index: 1;
    display: inline-flex;
    padding: 1px 5px;
    border-radius: 5px;
    background-color: rgb(0 0 0 / 55%);
    color: #fff;
    font-size: 10px;
    line-height: 1.5;
    pointer-events: none;
    transition: opacity 200ms cubic-bezier(0.22, 1, 0.36, 1);

    &.is-empty {
      opacity: 0;
    }
  }

  @media (prefers-reduced-motion: reduce) {
    .dimension-badge {
      transition: none;
    }
  }

  .deep-match {
    border: 1px solid var(--tx-border-color-light);
    background-color: var(--tx-fill-color-light);
    color: var(--tx-text-color-regular);
  }

  .deep-match-heading {
    color: var(--tx-text-color-primary);
  }

  .deep-match-badge {
    background-color: var(--tx-color-primary-light-9);
    color: var(--tx-color-primary);
  }

  .deep-match-score {
    color: var(--tx-text-color-secondary);
  }

  .deep-match-snippet {
    font-size: 12px;
    line-height: 1.6;
  }

  .search-highlight {
    background-color: var(--tx-color-primary-light-8);
    color: var(--tx-text-color-primary);
    border-radius: 2px;
  }

  /**
   * Deliberately small and low-emphasis: a shortcut for the same action as Enter, not a primary
   * control of the pane. The chrome lives on the group so the action and the menu trigger read as
   * one control with a divider, rather than two chips that happen to be adjacent.
   */
  .open-with {
    position: absolute;
    top: 4px;
    right: 4px;
    z-index: 2;
    display: inline-flex;
    align-items: stretch;
    max-width: 60%;
    border: 1px solid var(--tx-border-color);
    border-radius: 6px;
    background-color: var(--tx-bg-color, #fff);
    color: var(--tx-text-color-secondary, inherit);
    font-size: 10px;
    line-height: 1.4;
    // Hovering anywhere on the group lifts both halves: the divider would otherwise make the
    // unhovered half look disabled.
    opacity: 0.7;
    transition: opacity 0.15s ease;
    overflow: hidden;

    &:hover,
    &:focus-within {
      opacity: 1;
    }
  }

  .open-with-action,
  .open-with-more {
    display: inline-flex;
    align-items: center;
    min-width: 0;
    padding: 2px 6px;
    border: none;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;

    &:hover {
      background-color: var(--tx-fill-color-light, rgba(0, 0, 0, 0.06));
    }
  }

  .open-with-action {
    gap: 4px;
  }

  .open-with-more {
    // Hairline rather than a gap: the two halves are one control, and a gap would let the stage
    // show through between them.
    border-left: 1px solid var(--tx-border-color);
    padding: 2px 3px;
    font-size: 12px;
  }

  .open-with-icon {
    flex-shrink: 0;
    width: 12px;
    height: 12px;
    object-fit: contain;
  }

  .open-with-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .source-icon {
    flex-shrink: 0;
    width: 14px;
    height: 14px;
    object-fit: contain;
    border-radius: 3px;

    &.placeholder {
      background-color: var(--tx-fill-color-light, rgba(0, 0, 0, 0.06));
    }
  }
}
</style>

<style lang="scss">
/**
 * Unscoped on purpose: TxDropdownMenu teleports its panel out of this component's tree, so a
 * scoped rule's data attribute never reaches the rows.
 */
.open-with-option {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.open-with-option-icon {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  object-fit: contain;
  border-radius: 4px;

  &.placeholder {
    background-color: var(--tx-fill-color-light, rgba(0, 0, 0, 0.06));
  }
}

.open-with-option-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
