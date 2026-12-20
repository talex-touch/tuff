<script setup lang="ts">
import type { TuffItem, TuffRender } from '@talex-touch/utils'
import { TxIcon } from '@talex-touch/tuffex/icon'
import { FileType } from '@talex-touch/utils'
import { displayParentName } from '@talex-touch/utils/common/utils/safe-path'
import { computed, inject } from 'vue'
import { useI18n } from 'vue-i18n'
import { resolveI18nText } from '~/modules/lang/resolve-i18n-text'
import { DUPLICATE_FILE_FOLDER_LABELS } from './duplicate-file-names'

const FILE_EXT_TO_TYPE: Record<string, FileType> = {
  png: FileType.Image,
  jpg: FileType.Image,
  jpeg: FileType.Image,
  gif: FileType.Image,
  webp: FileType.Image,
  svg: FileType.Image,
  bmp: FileType.Image,
  ico: FileType.Image,
  heic: FileType.Image,
  avif: FileType.Image,
  tiff: FileType.Image,
  pdf: FileType.Document,
  doc: FileType.Document,
  docx: FileType.Document,
  pages: FileType.Document,
  rtf: FileType.Document,
  odt: FileType.Document,
  mp3: FileType.Audio,
  wav: FileType.Audio,
  flac: FileType.Audio,
  aac: FileType.Audio,
  ogg: FileType.Audio,
  m4a: FileType.Audio,
  opus: FileType.Audio,
  mp4: FileType.Video,
  mov: FileType.Video,
  mkv: FileType.Video,
  avi: FileType.Video,
  webm: FileType.Video,
  m4v: FileType.Video,
  zip: FileType.Archive,
  tar: FileType.Archive,
  gz: FileType.Archive,
  tgz: FileType.Archive,
  rar: FileType.Archive,
  '7z': FileType.Archive,
  dmg: FileType.Archive,
  pkg: FileType.Archive,
  ts: FileType.Code,
  tsx: FileType.Code,
  js: FileType.Code,
  jsx: FileType.Code,
  mjs: FileType.Code,
  cjs: FileType.Code,
  vue: FileType.Code,
  py: FileType.Code,
  rs: FileType.Code,
  go: FileType.Code,
  java: FileType.Code,
  kt: FileType.Code,
  swift: FileType.Code,
  c: FileType.Code,
  cpp: FileType.Code,
  h: FileType.Code,
  hpp: FileType.Code,
  cs: FileType.Code,
  rb: FileType.Code,
  php: FileType.Code,
  sh: FileType.Code,
  zsh: FileType.Code,
  css: FileType.Code,
  scss: FileType.Code,
  html: FileType.Code,
  json: FileType.Code,
  yaml: FileType.Code,
  yml: FileType.Code,
  toml: FileType.Code,
  sql: FileType.Code,
  xml: FileType.Code,
  txt: FileType.Text,
  md: FileType.Text,
  markdown: FileType.Text,
  log: FileType.Text,
  csv: FileType.Text,
  ini: FileType.Text,
  env: FileType.Text,
  fig: FileType.Design,
  sketch: FileType.Design,
  psd: FileType.Design,
  ai: FileType.Design,
  xd: FileType.Design,
  obj: FileType.Model3D,
  fbx: FileType.Model3D,
  glb: FileType.Model3D,
  gltf: FileType.Model3D,
  stl: FileType.Model3D,
  blend: FileType.Model3D,
  ttf: FileType.Font,
  otf: FileType.Font,
  woff: FileType.Font,
  woff2: FileType.Font,
  xls: FileType.Spreadsheet,
  xlsx: FileType.Spreadsheet,
  numbers: FileType.Spreadsheet,
  ods: FileType.Spreadsheet,
  ppt: FileType.Presentation,
  pptx: FileType.Presentation,
  key: FileType.Presentation,
  odp: FileType.Presentation,
  epub: FileType.Ebook,
  mobi: FileType.Ebook,
  azw3: FileType.Ebook
}

function getFileTypeFromPath(filePath: string): FileType {
  const dot = filePath.lastIndexOf('.')
  if (dot < 0 || dot === filePath.length - 1) return FileType.Other
  const slash = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'))
  if (dot < slash) return FileType.Other
  const ext = filePath.slice(dot + 1).toLowerCase()
  return FILE_EXT_TO_TYPE[ext] ?? FileType.Other
}

const props = defineProps<{
  item: TuffItem
  render: TuffRender
}>()

const sourceType = computed(() => props.item.source.type)

const { t } = useI18n()

function formatBytes(bytes: number, decimals = 2) {
  if (bytes === 0) return '0 Bytes'
  const k = 1024
  const dm = decimals < 0 ? 0 : decimals
  const sizes = ['Bytes', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB']
  const i = Math.floor(Math.log(bytes) / Math.log(k))
  return `${Number.parseFloat((bytes / k ** i).toFixed(dm))} ${sizes[i]}`
}

interface FileInfo {
  path: string
  size?: number
  modified_at?: string | number
}

const fileInfo = computed<FileInfo | null>(() => {
  if (sourceType.value !== 'file' && props.item.kind !== 'file') {
    return null
  }
  const meta = props.item.meta as Record<string, unknown> | undefined
  const file = meta?.file as Partial<FileInfo> | undefined
  if (!file?.path) {
    return null
  }
  return file as FileInfo
})

function formatCompactDateTime(value: string | number | undefined): string {
  if (value === undefined || value === null || value === '') return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const year = date.getFullYear()
  const month = date.getMonth() + 1
  const day = date.getDate()
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${year}/${month}/${day} ${hours}:${minutes}`
}

const formattedFileSize = computed(() =>
  fileInfo.value ? formatBytes(fileInfo.value.size ?? 0) : ''
)

const formattedModifiedAt = computed(() =>
  fileInfo.value ? formatCompactDateTime(fileInfo.value.modified_at) : ''
)

const duplicateFolderLabels = inject(DUPLICATE_FILE_FOLDER_LABELS, null)

/** The row's folder; a row that shares its file name with another shows enough to tell them apart. */
const folderLabel = computed(() => {
  if (!fileInfo.value) return ''
  return duplicateFolderLabels?.value.get(props.item.id) ?? displayParentName(fileInfo.value.path)
})

const FILE_TYPE_META: Record<string, { icon: string; key: string }> = {
  Image: { icon: 'i-ri-image-2-line', key: 'coreBox.fileTypes.image' },
  Document: { icon: 'i-ri-file-text-line', key: 'coreBox.fileTypes.document' },
  Audio: { icon: 'i-ri-music-2-line', key: 'coreBox.fileTypes.audio' },
  Video: { icon: 'i-ri-video-line', key: 'coreBox.fileTypes.video' },
  Archive: { icon: 'i-ri-archive-line', key: 'coreBox.fileTypes.archive' },
  Code: { icon: 'i-ri-code-line', key: 'coreBox.fileTypes.code' },
  Text: { icon: 'i-ri-file-list-3-line', key: 'coreBox.fileTypes.text' },
  Design: { icon: 'i-ri-palette-line', key: 'coreBox.fileTypes.design' },
  '3D Model': { icon: 'i-ri-cube-line', key: 'coreBox.fileTypes.model3D' },
  Font: { icon: 'i-ri-english-input', key: 'coreBox.fileTypes.font' },
  Spreadsheet: { icon: 'i-ri-table-line', key: 'coreBox.fileTypes.spreadsheet' },
  Presentation: { icon: 'i-ri-slideshow-line', key: 'coreBox.fileTypes.presentation' },
  Ebook: { icon: 'i-ri-book-3-line', key: 'coreBox.fileTypes.ebook' },
  Other: { icon: 'i-ri-more-2-line', key: 'coreBox.fileTypes.other' }
}

const fileTypeMeta = computed(() => {
  if (!fileInfo.value) return null
  const type = getFileTypeFromPath(fileInfo.value.path) as FileType
  const meta = FILE_TYPE_META[type] || FILE_TYPE_META.Other
  const translated = t(meta.key)
  const label = translated === meta.key ? type : translated
  return {
    icon: meta.icon,
    label
  }
})

const recommendationBadge = computed(() => {
  const meta = props.item.meta as Record<string, unknown> | undefined
  const recommendation = meta?.recommendation as
    | { badge?: { variant?: string; icon?: string; text?: string } }
    | undefined
  return recommendation?.badge
})
const recommendationBadgeIcon = computed(() => {
  const icon = recommendationBadge.value?.icon?.trim()
  return icon?.startsWith('i-') ? icon : ''
})
/** Main sends an `$i18n:` key so one badge table serves both locales. */
const recommendationBadgeText = computed(() =>
  resolveI18nText(recommendationBadge.value?.text ?? '', t)
)

const resolvedSubtitle = computed(() => resolveI18nText(props.render.basic?.subtitle || '', t))
const hasSubtitleContent = computed(() =>
  Boolean(recommendationBadge.value || fileInfo.value || resolvedSubtitle.value.trim())
)

const badgeStyle = computed(() => {
  const variant = recommendationBadge.value?.variant
  switch (variant) {
    case 'frequent':
      return 'bg-orange-500/10 text-orange-500'
    case 'intelligent':
      return 'bg-blue-500/10 text-blue-500'
    case 'recent':
      return 'bg-gray-500/10 text-gray-500'
    case 'trending':
      return 'bg-green-500/10 text-green-500'
    case 'newly-installed':
      return 'bg-violet-500/10 text-violet-500'
    case 'plugin':
      return 'bg-purple-500/10 text-purple-500'
    default:
      return 'bg-primary-500/10 text-primary-500'
  }
})
</script>

<template>
  <div v-if="hasSubtitleContent" class="text-xs opacity-60 truncate max-w-[90%]">
    <!--
      The badge answers "why am I being shown this", which is the whole point of the proposed tier.
      It sits outside the file/non-file split because a recommended file needs it just as much as a
      recommended action does — before this it was rendered only on the non-file branch, so a
      freshly created file arrived with no reason attached.
    -->
    <div class="flex items-center gap-2 w-full overflow-hidden">
      <div
        v-if="recommendationBadge"
        class="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium shrink-0"
        :class="badgeStyle"
      >
        <TxIcon
          v-if="recommendationBadgeIcon"
          :name="recommendationBadgeIcon"
          :size="11"
          aria-hidden="true"
        />
        <span>{{ recommendationBadgeText }}</span>
      </div>

      <template v-if="fileInfo">
        <div class="flex items-center flex-1 overflow-hidden gap-x-1.5">
          <span class="flex items-center gap-1">
            <i :class="fileTypeMeta?.icon" />
            <span>{{ fileTypeMeta?.label }}</span>
          </span>
          <span class="opacity-50">&bull;</span>
          <span>
            {{ formattedFileSize }}
          </span>
          <span class="opacity-50">&bull;</span>
          <span>
            {{ formattedModifiedAt }}
          </span>
          <span class="opacity-50">&bull;</span>
          <span class="flex flex-1 items-center gap-1">
            <i class="i-carbon-folder" />
            <span class="w-full truncate">{{ folderLabel }}</span>
          </span>
        </div>
      </template>
      <span v-else class="truncate">{{ resolvedSubtitle }}</span>
    </div>
  </div>
</template>
