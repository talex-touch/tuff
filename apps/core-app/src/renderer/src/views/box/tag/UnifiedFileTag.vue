<script name="UnifiedFileTag" setup lang="ts">
import type { IClipboardItem } from '../../../modules/box/adapter/hooks/types'
import { displayBasename, displayExtension } from '@talex-touch/utils/common/utils/safe-path'
import { computed, nextTick, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { createRendererLogger } from '~/utils/renderer-log'
import { isElectronRenderer } from '@talex-touch/utils/env'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { AppEvents } from '@talex-touch/utils/transport/events'

/**
 * Unified file tag component that handles both FILE mode and clipboard files
 * Unified file tag displaying clipboard or file-mode attachments in CoreBox.
 */
const props = defineProps<{
  /** Direct file paths (FILE mode) */
  paths?: string[] | null
  /** Icon path for FILE mode */
  iconPath?: string | null
  /** Clipboard data object (clipboard files) */
  clipboardData?: IClipboardItem | null
  /** Captured record identity retained when clipboard files enter FILE mode. */
  clipboardId?: number
  preparedThumbnail?: string | null
}>()
const { t } = useI18n()
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'svg', 'webp', 'gif', 'bmp', 'ico'])
const unifiedFileTagLog = createRendererLogger('UnifiedFileTag')
const transport = isElectronRenderer() ? useTuffTransport() : null

/**
 * Validate if a string is a valid file path
 * Filters out IDs, placeholders, and malformed paths
 */
function isValidFilePath(str: string): boolean {
  if (!str || typeof str !== 'string') return false

  // Reject file IDs and placeholders
  if (str.includes('file/id=') || str.includes('/.file/id=')) return false

  // Must be an absolute path or valid relative path
  const trimmed = str.trim()
  return trimmed.length > 0 && !trimmed.includes('/id=')
}

/**
 * Unified file paths from either source
 */
const filePaths = computed(() => {
  // Priority 1: Direct paths (FILE mode)
  if (props.paths && props.paths.length > 0) {
    return props.paths.filter(isValidFilePath)
  }

  // Priority 2: Parse clipboard data
  if (props.clipboardData?.content) {
    try {
      const parsed = JSON.parse(props.clipboardData.content)
      if (Array.isArray(parsed)) {
        return parsed.filter(isValidFilePath)
      }
    } catch (error) {
      unifiedFileTagLog.error('Failed to parse clipboard file data:', error)
    }
  }

  return []
})

const firstFilePath = computed(() => (filePaths.value.length > 0 ? filePaths.value[0] : null))

function getFileExtension(value: string | null): string {
  if (!value) return ''
  return displayExtension(value)
}

function isImagePath(value: string | null): boolean {
  if (!value) return false
  const extension = getFileExtension(value)
  return IMAGE_EXTENSIONS.has(extension)
}

/**
 * Total file count
 */
const fileCount = computed(() => filePaths.value.length)

/**
 * First file name for display
 */
const firstFileName = computed(() => {
  if (filePaths.value.length === 0) return t('boxTag.preparingFiles')
  return displayBasename(filePaths.value[0])
})

// Select the candidate, but never assign a bare original path to an image element.
const previewPath = computed(() => {
  if (props.iconPath && isValidFilePath(props.iconPath) && isImagePath(props.iconPath)) {
    return props.iconPath
  }
  return firstFilePath.value && isImagePath(firstFilePath.value) ? firstFilePath.value : null
})
const fileIconUrl = ref('')
const failedThumbnailUrl = ref('')
let previewRequestVersion = 0

/**
 * Thumbnail from clipboard data (for video files, etc.)
 */
const thumbnail = computed(() => {
  const source = props.preparedThumbnail || props.clipboardData?.thumbnail
  // Captured sidecar thumbnails are already prepared data URLs. A stored arbitrary local
  // thumbnail pointer is not a second route around original-resource authorization.
  return typeof source === 'string' &&
    source.startsWith('data:image/') &&
    source !== failedThumbnailUrl.value
    ? source
    : null
})

watch(
  () => [previewPath.value, props.clipboardId ?? props.clipboardData?.id, thumbnail.value] as const,
  async ([filePath, clipboardId, prepared]) => {
    const version = ++previewRequestVersion
    fileIconUrl.value = ''
    if (!filePath || prepared || !transport) return

    // Parent props update one at a time; invalidate synchronously, then request only the final selection.
    await nextTick()
    if (version !== previewRequestVersion) return

    try {
      const result = await transport.send(AppEvents.fileIndex.previewResource, {
        path: filePath,
        ...(clipboardId === undefined ? {} : { clipboardId })
      })
      if (version === previewRequestVersion && result.success && result.tfileUrl) {
        fileIconUrl.value = result.tfileUrl
      }
    } catch {
      // No permission or unavailable resource: retain the file glyph, never fetch the raw path.
    }
  },
  { immediate: true, flush: 'sync' }
)

onUnmounted(() => {
  previewRequestVersion += 1
})

function handlePreviewError(event: Event): void {
  const image = event.currentTarget as HTMLImageElement | null
  const source = image?.getAttribute('src')
  if (source && source === thumbnail.value) {
    failedThumbnailUrl.value = source
  } else if (source && source === fileIconUrl.value) {
    fileIconUrl.value = ''
  }
}

/**
 * Whether files are still loading/unavailable
 */
const isLoading = computed(() => {
  return fileCount.value === 0 && (props.paths !== null || props.clipboardData !== null)
})
</script>

<template>
  <div class="UnifiedFileTag" :class="{ loading: isLoading }">
    <div class="icon-container">
      <!-- Priority 1: Clipboard thumbnail (for videos) -->
      <img
        v-if="thumbnail && !isLoading"
        :src="thumbnail"
        class="file-icon thumbnail"
        :alt="t('boxTag.fileThumbnailAlt')"
        @error="handlePreviewError"
      />
      <!-- Priority 2: File icon via tfile:// protocol -->
      <img
        v-else-if="fileIconUrl && !isLoading"
        :src="fileIconUrl"
        class="file-icon"
        :alt="t('boxTag.fileIconAlt')"
        @error="handlePreviewError"
      />
      <!-- Priority 3: Fallback icon -->
      <i v-else class="i-ri-file-line file-icon-fallback" />
    </div>
    <span class="name">{{ firstFileName }}</span>
    <span v-if="fileCount > 1" class="badge">{{ fileCount }}</span>
  </div>
</template>

<style lang="scss" scoped>
.UnifiedFileTag {
  position: relative;
  display: flex;
  gap: 0.5rem;
  padding: 0.25rem 0.75rem;
  align-items: center;
  border-radius: 8px;
  background: var(--tx-fill-color-light);

  &.loading {
    opacity: 0.6;

    .name {
      font-style: italic;
      color: var(--tx-text-color-secondary);
    }
  }

  .icon-container {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 28px;
    height: 28px;
    flex-shrink: 0;
  }

  .file-icon {
    height: 28px;
    width: 28px;
    object-fit: contain;
  }

  .file-icon-fallback {
    font-size: 28px;
    color: var(--tx-text-color-secondary);
  }

  .name {
    flex: 1;
    font-size: 14px;
    color: var(--tx-text-color);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    max-width: 220px;
  }

  .badge {
    display: flex;
    padding: 0 0.5rem;
    align-items: center;
    justify-content: center;
    min-width: 28px;
    height: 22px;
    border-radius: 11px;
    background-color: var(--tx-color-primary);
    color: white;
    font-size: 12px;
    font-weight: 600;
    flex-shrink: 0;
  }
}
</style>
