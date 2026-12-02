<script lang="ts" name="WorkspaceOfficePreview" setup>
import type {
  OfficeParseFailureCode,
  ParsedDocxDocument,
  ParsedOfficeDocument,
  ParsedPptxPresentation,
  ParsedXlsxWorkbook
} from './office-document-parser'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { normalizeLocale } from '@talex-touch/utils/i18n'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  columnIndexToLetter,
  decodeBase64ToBytes,
  isLegacyOfficeExtension,
  normalizeExtension,
  OFFICE_MAX_ARCHIVE_BYTES,
  parseOfficeDocument
} from './office-document-parser'
import { formatCompactFileSize } from './workspace-file-tree'

const props = withDefaults(
  defineProps<{
    fileName: string
    fileExt: string
    fileSize?: number
    base64?: string
    truncated?: boolean
  }>(),
  {
    fileSize: undefined,
    base64: undefined,
    truncated: false
  }
)

const emit = defineEmits<{
  (event: 'open-external'): void
  (event: 'reveal-in-folder'): void
}>()

const { t, locale } = useI18n()

const isZh = computed(() => normalizeLocale(String(locale?.value ?? '')) === 'zh-CN')

const labels = computed(() =>
  isZh.value
    ? {
        words: (n: number) => `${n} 字`,
        paragraphs: (n: number) => `${n} 段`,
        tables: (n: number) => `${n} 表格`,
        sheets: (n: number) => `${n} 工作表`,
        slides: (n: number) => `${n} 页`,
        slideCounter: (cur: number, total: number) => `第 ${cur} / ${total} 页`,
        slideLabel: (n: number) => `第 ${n} 页`,
        untitledSlide: (n: number) => `幻灯片 ${n}`,
        prevSlide: '上一页',
        nextSlide: '下一页',
        speakerNotes: '演讲者备注',
        hideNotes: '隐藏备注',
        showNotes: '查看备注',
        truncatedDoc: '文档内容较长，仅展示前段内容',
        truncatedTable: '表格超出预览行列上限，已截断部分单元格',
        truncatedSheetText: '单元格文本总量超出预览上限，已截断部分文本',
        truncatedSlides: (shown: number, total: number) => `仅展示前 ${shown} 页（共 ${total} 页）`,
        truncatedSheets: (shown: number, total: number) =>
          `仅展示前 ${shown} 个工作表（共 ${total} 个）`,
        truncatedSheet: (r: number, c: number, tr: number, tc: number) =>
          `已截断：显示前 ${r} 行 × ${c} 列（共 ${tr} 行 × ${tc} 列）`,
        sheetDims: (r: number, c: number) => `${r} 行 × ${c} 列`,
        emptyDoc: '文档中未提取到可显示的文本内容。',
        emptySheet: '当前工作表为空。',
        emptySlide: '此页无文本内容。',
        sheetTabsAria: '工作表切换',
        slideOutlineAria: '幻灯片目录',
        slideDeckAria: '演示文稿预览',
        fallbackTitles: {
          'legacy-format': '暂不支持旧版二进制 Office 格式在线预览',
          'archive-too-large': 'Office 文档超出在线预览大小限制',
          'zip-bomb': '出于安全限制已拦截该文档解压',
          encrypted: '无法在线预览已加密或受密码保护的文档',
          malformed: '无法解析此 Office 文档',
          empty: '文档内容为空',
          unsupported: '暂不支持在线预览此文档格式'
        } as Record<OfficeParseFailureCode, string>,
        fallbackHints: {
          'legacy-format': (ext: string) =>
            `旧版 .${ext} 文件为二进制复合文档格式，请使用系统应用打开，或转换为 .${ext}x 后查看。`,
          'archive-too-large': () =>
            `为保障流畅与安全，在线预览上限为 ${Math.round(OFFICE_MAX_ARCHIVE_BYTES / (1024 * 1024))} MB，请使用系统应用打开。`,
          'zip-bomb': () => '文档解压体积或条目数量超过安全阈值，已自动终止解析以保护内存。',
          encrypted: () => '该文档可能设置了打开密码或采用加密容器，请使用系统应用打开。',
          malformed: () => '文件可能已损坏或并非标准 OOXML 压缩包，请尝试在系统应用中打开。',
          empty: () => '该文件字节数为 0，无内容可预览。',
          unsupported: () => '当前预览器仅支持标准 .docx / .xlsx / .pptx 文档。'
        }
      }
    : {
        words: (n: number) => `${n} words`,
        paragraphs: (n: number) => `${n} paragraphs`,
        tables: (n: number) => `${n} tables`,
        sheets: (n: number) => `${n} sheets`,
        slides: (n: number) => `${n} slides`,
        slideCounter: (cur: number, total: number) => `Slide ${cur} / ${total}`,
        slideLabel: (n: number) => `Slide ${n}`,
        untitledSlide: (n: number) => `Slide ${n}`,
        prevSlide: 'Previous slide',
        nextSlide: 'Next slide',
        speakerNotes: 'Speaker notes',
        hideNotes: 'Hide notes',
        showNotes: 'Notes',
        truncatedDoc: 'Long document — showing leading sections only',
        truncatedTable: 'Table exceeds preview bounds — some rows or columns omitted',
        truncatedSheetText: 'Sheet text exceeds preview budget — some cell text truncated',
        truncatedSlides: (shown: number, total: number) =>
          `Showing first ${shown} of ${total} slides`,
        truncatedSheets: (shown: number, total: number) =>
          `Showing first ${shown} of ${total} sheets`,
        truncatedSheet: (r: number, c: number, tr: number, tc: number) =>
          `Truncated to ${r} × ${c} (of ${tr} rows × ${tc} cols)`,
        sheetDims: (r: number, c: number) => `${r} rows × ${c} cols`,
        emptyDoc: 'No readable text content was found in this document.',
        emptySheet: 'This worksheet is empty.',
        emptySlide: 'No text content on this slide.',
        sheetTabsAria: 'Worksheet tabs',
        slideOutlineAria: 'Slide outline',
        slideDeckAria: 'Slide deck viewer',
        fallbackTitles: {
          'legacy-format': 'Legacy binary Office format cannot be previewed inline',
          'archive-too-large': 'Office file exceeds inline preview size limit',
          'zip-bomb': 'Archive blocked by decompression safety guard',
          encrypted: 'Encrypted or password-protected Office file',
          malformed: 'Unable to parse Office document',
          empty: 'Document file is empty',
          unsupported: 'Unsupported Office document format'
        } as Record<OfficeParseFailureCode, string>,
        fallbackHints: {
          'legacy-format': (ext: string) =>
            `Legacy .${ext} files use a binary OLE container. Convert to .${ext}x or open with your system app.`,
          'archive-too-large': () =>
            `Inline preview is capped at ${Math.round(OFFICE_MAX_ARCHIVE_BYTES / (1024 * 1024))} MB to keep the workspace responsive. Open externally to view the full file.`,
          'zip-bomb': () =>
            'Decompressed XML size or entry count exceeded safety limits. Parsing was aborted to protect memory.',
          encrypted: () =>
            'This document appears to be password-protected or wrapped in an encrypted container. Open it externally.',
          malformed: () =>
            'The archive appears corrupted or is not a valid OOXML package. Try opening it with your system app.',
          empty: () => 'This file contains zero bytes.',
          unsupported: () => 'Inline preview supports standard .docx, .xlsx, and .pptx documents.'
        }
      }
)

const normalizedExt = computed(() => normalizeExtension(props.fileExt))
const parsing = ref(false)
const parsedDoc = ref<ParsedOfficeDocument | null>(null)
const failureCode = ref<OfficeParseFailureCode | null>(null)

const activeSheetIndex = ref(0)
const activeSlideIndex = ref(0)
const showNotes = ref(true)

let parseGeneration = 0

watch(
  () => [props.base64, props.fileExt, props.truncated] as const,
  async ([base64, ext, truncated]) => {
    const gen = ++parseGeneration
    parsedDoc.value = null
    failureCode.value = null
    activeSheetIndex.value = 0
    activeSlideIndex.value = 0

    const normExt = normalizeExtension(ext)
    if (isLegacyOfficeExtension(normExt)) {
      failureCode.value = 'legacy-format'
      parsing.value = false
      return
    }

    if (truncated) {
      failureCode.value = 'archive-too-large'
      parsing.value = false
      return
    }

    if (!base64) {
      failureCode.value = props.fileSize === 0 ? 'empty' : 'malformed'
      parsing.value = false
      return
    }

    parsing.value = true
    try {
      const bytes = decodeBase64ToBytes(base64)
      const result = await parseOfficeDocument(bytes, normExt)
      if (gen !== parseGeneration) return
      if (result.ok) {
        parsedDoc.value = result.document
      } else {
        failureCode.value = result.code
      }
    } catch {
      if (gen !== parseGeneration) return
      failureCode.value = 'malformed'
    } finally {
      if (gen === parseGeneration) {
        parsing.value = false
      }
    }
  },
  { immediate: true }
)

const docxDoc = computed<ParsedDocxDocument | null>(() =>
  parsedDoc.value?.format === 'docx' ? parsedDoc.value : null
)
const xlsxDoc = computed<ParsedXlsxWorkbook | null>(() =>
  parsedDoc.value?.format === 'xlsx' ? parsedDoc.value : null
)
const pptxDoc = computed<ParsedPptxPresentation | null>(() =>
  parsedDoc.value?.format === 'pptx' ? parsedDoc.value : null
)

const activeSheet = computed(() => {
  const sheets = xlsxDoc.value?.sheets ?? []
  if (sheets.length === 0) return null
  const idx = Math.min(Math.max(0, activeSheetIndex.value), sheets.length - 1)
  return sheets[idx] ?? null
})

const sheetColumnLetters = computed(() => {
  const cols = activeSheet.value?.renderedCols ?? 0
  return Array.from({ length: cols }, (_, i) => columnIndexToLetter(i))
})

const activeSlide = computed(() => {
  const slides = pptxDoc.value?.slides ?? []
  if (slides.length === 0) return null
  const idx = Math.min(Math.max(0, activeSlideIndex.value), slides.length - 1)
  return slides[idx] ?? null
})

const canGoPrevSlide = computed(() => activeSlideIndex.value > 0)
const canGoNextSlide = computed(() => {
  const total = pptxDoc.value?.slides.length ?? 0
  return activeSlideIndex.value < total - 1
})

function goToSlide(index: number): void {
  const total = pptxDoc.value?.slides.length ?? 0
  if (total === 0) return
  activeSlideIndex.value = Math.min(Math.max(0, index), total - 1)
}

function handleDeckKeydown(event: KeyboardEvent): void {
  if (!pptxDoc.value) return
  if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    if (canGoPrevSlide.value) {
      event.preventDefault()
      goToSlide(activeSlideIndex.value - 1)
    }
  } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    if (canGoNextSlide.value) {
      event.preventDefault()
      goToSlide(activeSlideIndex.value + 1)
    }
  } else if (event.key === 'Home') {
    event.preventDefault()
    goToSlide(0)
  } else if (event.key === 'End') {
    event.preventDefault()
    goToSlide(pptxDoc.value.slides.length - 1)
  }
}

const formatIconClass = computed(() => {
  if (normalizedExt.value === 'docx' || normalizedExt.value === 'doc')
    return 'i-ri-file-word-2-line'
  if (normalizedExt.value === 'xlsx' || normalizedExt.value === 'xls')
    return 'i-ri-file-excel-2-line'
  if (normalizedExt.value === 'pptx' || normalizedExt.value === 'ppt') return 'i-ri-file-ppt-2-line'
  return 'i-ri-file-text-line'
})

const fallbackTitle = computed(() => {
  const code = failureCode.value ?? 'malformed'
  return labels.value.fallbackTitles[code]
})

const fallbackHint = computed(() => {
  const code = failureCode.value ?? 'malformed'
  if (code === 'legacy-format') {
    return labels.value.fallbackHints['legacy-format'](normalizedExt.value || 'doc')
  }
  return labels.value.fallbackHints[code]()
})
</script>

<template>
  <div class="WorkspaceOfficePreview" data-testid="workspace-office-preview">
    <!-- Loading skeleton -->
    <div v-if="parsing" class="WorkspaceOfficePreview-Loading" aria-hidden="true">
      <TxSkeleton :rows="7" animated />
    </div>

    <!-- Graceful fallback banner -->
    <div
      v-else-if="failureCode"
      class="WorkspaceOfficePreview-Fallback"
      role="status"
      aria-live="polite"
      :data-fallback-code="failureCode"
      data-testid="office-preview-fallback"
    >
      <span class="WorkspaceOfficePreview-FallbackIcon" aria-hidden="true">
        <span :class="failureCode === 'zip-bomb' ? 'i-ri-alert-line' : formatIconClass" />
      </span>
      <p class="WorkspaceOfficePreview-FallbackTitle">{{ fallbackTitle }}</p>
      <p class="WorkspaceOfficePreview-FallbackDesc">{{ fallbackHint }}</p>
      <p v-if="fileSize !== undefined" class="WorkspaceOfficePreview-FallbackMeta">
        {{ fileName }} · {{ normalizedExt.toUpperCase() }} · {{ formatCompactFileSize(fileSize) }}
      </p>
      <p v-else class="WorkspaceOfficePreview-FallbackMeta">
        {{ fileName }} · {{ normalizedExt.toUpperCase() }}
      </p>
      <div class="WorkspaceOfficePreview-FallbackActions">
        <TxButton
          size="sm"
          variant="secondary"
          data-testid="office-fallback-open-external"
          @click="emit('open-external')"
        >
          {{ t('home.fileLink.openWithSystem') }}
        </TxButton>
        <TxButton
          size="sm"
          variant="secondary"
          data-testid="office-fallback-reveal"
          @click="emit('reveal-in-folder')"
        >
          {{ t('home.fileLink.revealInFinder') }}
        </TxButton>
      </div>
    </div>

    <!-- DOCX Document Layout -->
    <section
      v-else-if="docxDoc"
      class="WorkspaceOfficePreview-Docx"
      data-testid="office-docx-view"
      :aria-label="fileName"
    >
      <header class="WorkspaceOfficePreview-Bar">
        <div class="WorkspaceOfficePreview-BarLead">
          <span class="WorkspaceOfficePreview-Badge is-docx">
            <span class="WorkspaceOfficePreview-BadgeIcon" aria-hidden="true">
              <span class="i-ri-file-word-2-line" />
            </span>
            <span>DOCX</span>
          </span>
          <span class="WorkspaceOfficePreview-Stat" data-testid="office-docx-words">
            {{ labels.words(docxDoc.stats.words) }}
          </span>
          <span class="WorkspaceOfficePreview-Stat">
            {{
              labels.paragraphs(
                docxDoc.stats.paragraphs + docxDoc.stats.headings + docxDoc.stats.listItems
              )
            }}
          </span>
          <span v-if="docxDoc.stats.tables > 0" class="WorkspaceOfficePreview-Stat">
            {{ labels.tables(docxDoc.stats.tables) }}
          </span>
        </div>
        <span
          v-if="docxDoc.truncated"
          class="WorkspaceOfficePreview-WarnBadge"
          data-testid="office-docx-truncated"
        >
          {{ labels.truncatedDoc }}
        </span>
      </header>

      <div class="WorkspaceOfficePreview-DocxScroll">
        <article class="WorkspaceOfficePreview-DocxPage">
          <p v-if="docxDoc.blocks.length === 0" class="WorkspaceOfficePreview-Empty">
            {{ labels.emptyDoc }}
          </p>

          <template v-for="(block, idx) in docxDoc.blocks" :key="idx">
            <component
              :is="`h${block.level}`"
              v-if="block.type === 'heading'"
              class="WorkspaceOfficePreview-Heading"
              :class="`is-h${block.level}`"
            >
              {{ block.text }}
            </component>

            <p v-else-if="block.type === 'paragraph'" class="WorkspaceOfficePreview-Paragraph">
              {{ block.text }}
            </p>

            <div
              v-else-if="block.type === 'list-item'"
              class="WorkspaceOfficePreview-ListItem"
              :style="{ paddingLeft: `${16 + block.level * 18}px` }"
            >
              <span class="WorkspaceOfficePreview-ListBullet" aria-hidden="true">
                {{ block.ordered ? '▪' : '•' }}
              </span>
              <span class="WorkspaceOfficePreview-ListText">{{ block.text }}</span>
            </div>

            <div v-else-if="block.type === 'table'" class="WorkspaceOfficePreview-TableWrap">
              <table class="WorkspaceOfficePreview-DocTable" data-testid="office-docx-table">
                <thead v-if="block.rows.length > 1">
                  <tr>
                    <th v-for="(cell, cIdx) in block.rows[0]" :key="cIdx">{{ cell }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr
                    v-for="(row, rIdx) in block.rows.length > 1 ? block.rows.slice(1) : block.rows"
                    :key="rIdx"
                  >
                    <td v-for="(cell, cIdx) in row" :key="cIdx">{{ cell }}</td>
                  </tr>
                </tbody>
              </table>
              <p
                v-if="block.truncatedRows || block.truncatedCols"
                class="WorkspaceOfficePreview-WarnBadge"
                data-testid="office-docx-table-truncated"
              >
                {{ labels.truncatedTable }}
              </p>
            </div>
          </template>
        </article>
      </div>
    </section>

    <!-- XLSX Workbook Layout -->
    <section
      v-else-if="xlsxDoc"
      class="WorkspaceOfficePreview-Xlsx"
      data-testid="office-xlsx-view"
      :aria-label="fileName"
    >
      <header class="WorkspaceOfficePreview-Bar is-xlsx">
        <div
          class="WorkspaceOfficePreview-SheetTabs"
          role="tablist"
          :aria-label="labels.sheetTabsAria"
        >
          <button
            v-for="(sheet, idx) in xlsxDoc.sheets"
            :key="`${sheet.name}:${idx}`"
            type="button"
            role="tab"
            class="WorkspaceOfficePreview-SheetTab"
            :class="{ 'is-active': idx === activeSheetIndex }"
            :aria-selected="idx === activeSheetIndex"
            :data-testid="`office-xlsx-tab-${idx}`"
            @click="activeSheetIndex = idx"
          >
            {{ sheet.name }}
          </button>
        </div>

        <div class="WorkspaceOfficePreview-BarTrail">
          <span
            v-if="activeSheet"
            class="WorkspaceOfficePreview-Stat"
            data-testid="office-xlsx-dims"
          >
            {{ labels.sheetDims(activeSheet.totalRows, activeSheet.totalCols) }}
          </span>
          <span
            v-if="xlsxDoc.truncatedSheets"
            class="WorkspaceOfficePreview-WarnBadge"
            data-testid="office-xlsx-sheets-truncated"
          >
            {{ labels.truncatedSheets(xlsxDoc.sheets.length, xlsxDoc.totalSheets) }}
          </span>
          <span
            v-if="activeSheet && (activeSheet.truncatedRows || activeSheet.truncatedCols)"
            class="WorkspaceOfficePreview-WarnBadge"
            data-testid="office-xlsx-truncated"
          >
            {{
              labels.truncatedSheet(
                activeSheet.renderedRows,
                activeSheet.renderedCols,
                activeSheet.totalRows,
                activeSheet.totalCols
              )
            }}
          </span>
          <span
            v-if="activeSheet?.truncatedText"
            class="WorkspaceOfficePreview-WarnBadge"
            data-testid="office-xlsx-text-truncated"
          >
            {{ labels.truncatedSheetText }}
          </span>
        </div>
      </header>

      <div class="WorkspaceOfficePreview-GridScroll">
        <p
          v-if="!activeSheet || activeSheet.rows.length === 0"
          class="WorkspaceOfficePreview-Empty"
        >
          {{ labels.emptySheet }}
        </p>

        <table v-else class="WorkspaceOfficePreview-SheetTable" data-testid="office-xlsx-table">
          <thead>
            <tr>
              <th class="WorkspaceOfficePreview-RowHeader is-corner" scope="col">#</th>
              <th
                v-for="letter in sheetColumnLetters"
                :key="letter"
                class="WorkspaceOfficePreview-ColHeader"
                scope="col"
              >
                {{ letter }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="(row, rIdx) in activeSheet.rows"
              :key="rIdx"
              :class="{ 'is-first-row': rIdx === 0 }"
            >
              <th class="WorkspaceOfficePreview-RowHeader" scope="row">{{ rIdx + 1 }}</th>
              <td v-for="(cell, cIdx) in row" :key="cIdx" class="WorkspaceOfficePreview-Cell">
                {{ cell }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>

    <!-- PPTX Slide Deck Layout -->
    <section
      v-else-if="pptxDoc"
      class="WorkspaceOfficePreview-Pptx"
      tabindex="0"
      :aria-label="labels.slideDeckAria"
      data-testid="office-pptx-view"
      @keydown="handleDeckKeydown"
    >
      <header class="WorkspaceOfficePreview-Bar">
        <div class="WorkspaceOfficePreview-BarLead">
          <span class="WorkspaceOfficePreview-Badge is-pptx">
            <span class="WorkspaceOfficePreview-BadgeIcon" aria-hidden="true">
              <span class="i-ri-file-ppt-2-line" />
            </span>
            <span>PPTX</span>
          </span>

          <div class="WorkspaceOfficePreview-DeckNav">
            <button
              type="button"
              class="WorkspaceOfficePreview-NavBtn"
              :disabled="!canGoPrevSlide"
              :aria-label="labels.prevSlide"
              :title="labels.prevSlide"
              data-testid="office-pptx-prev"
              @click="goToSlide(activeSlideIndex - 1)"
            >
              <span class="i-ri-arrow-left-s-line" aria-hidden="true" />
            </button>
            <span
              class="WorkspaceOfficePreview-SlideCounter"
              role="status"
              aria-live="polite"
              data-testid="office-pptx-counter"
            >
              {{ labels.slideCounter(activeSlideIndex + 1, pptxDoc.slides.length) }}
            </span>
            <button
              type="button"
              class="WorkspaceOfficePreview-NavBtn"
              :disabled="!canGoNextSlide"
              :aria-label="labels.nextSlide"
              :title="labels.nextSlide"
              data-testid="office-pptx-next"
              @click="goToSlide(activeSlideIndex + 1)"
            >
              <span class="i-ri-arrow-right-s-line" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div class="WorkspaceOfficePreview-BarTrail">
          <span
            v-if="pptxDoc.truncated"
            class="WorkspaceOfficePreview-WarnBadge"
            data-testid="office-pptx-truncated"
          >
            {{ labels.truncatedSlides(pptxDoc.slides.length, pptxDoc.totalSlides) }}
          </span>
          <button
            v-if="activeSlide?.notes"
            type="button"
            class="WorkspaceOfficePreview-NotesToggle"
            :class="{ 'is-active': showNotes }"
            :aria-pressed="showNotes"
            data-testid="office-pptx-notes-toggle"
            @click="showNotes = !showNotes"
          >
            <span class="WorkspaceOfficePreview-BadgeIcon" aria-hidden="true">
              <span class="i-ri-sticky-note-line" />
            </span>
            <span>{{ showNotes ? labels.hideNotes : labels.showNotes }}</span>
          </button>
        </div>
      </header>

      <div class="WorkspaceOfficePreview-PptxBody">
        <nav
          v-if="pptxDoc.slides.length > 1"
          class="WorkspaceOfficePreview-SlideRail"
          :aria-label="labels.slideOutlineAria"
          data-testid="office-pptx-rail"
        >
          <button
            v-for="(slide, idx) in pptxDoc.slides"
            :key="slide.index"
            type="button"
            class="WorkspaceOfficePreview-SlideThumb"
            :class="{ 'is-active': idx === activeSlideIndex }"
            :aria-current="idx === activeSlideIndex ? 'step' : undefined"
            :data-testid="`office-pptx-slide-btn-${idx}`"
            @click="goToSlide(idx)"
          >
            <span class="WorkspaceOfficePreview-SlideThumbNum">{{ slide.index }}</span>
            <span class="WorkspaceOfficePreview-SlideThumbTitle">
              {{ slide.title || labels.untitledSlide(slide.index) }}
            </span>
          </button>
        </nav>

        <div class="WorkspaceOfficePreview-SlideMain">
          <article
            v-if="activeSlide"
            class="WorkspaceOfficePreview-SlideCard"
            data-testid="office-pptx-stage"
          >
            <div class="WorkspaceOfficePreview-SlideCardHead">
              <span class="WorkspaceOfficePreview-SlideCardTag">
                {{ labels.slideLabel(activeSlide.index) }}
              </span>
            </div>

            <h2 v-if="activeSlide.title" class="WorkspaceOfficePreview-SlideTitle">
              {{ activeSlide.title }}
            </h2>

            <div v-if="activeSlide.blocks.length > 0" class="WorkspaceOfficePreview-SlideBlocks">
              <p
                v-for="(blockText, bIdx) in activeSlide.blocks"
                :key="bIdx"
                class="WorkspaceOfficePreview-SlideBlock"
              >
                {{ blockText }}
              </p>
            </div>

            <div
              v-for="(tbl, tIdx) in activeSlide.tables"
              :key="`tbl-${tIdx}`"
              class="WorkspaceOfficePreview-TableWrap"
            >
              <table class="WorkspaceOfficePreview-DocTable">
                <thead v-if="tbl.length > 1">
                  <tr>
                    <th v-for="(cell, cIdx) in tbl[0]" :key="cIdx">{{ cell }}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="(row, rIdx) in tbl.length > 1 ? tbl.slice(1) : tbl" :key="rIdx">
                    <td v-for="(cell, cIdx) in row" :key="cIdx">{{ cell }}</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <p
              v-if="
                !activeSlide.title &&
                activeSlide.blocks.length === 0 &&
                activeSlide.tables.length === 0
              "
              class="WorkspaceOfficePreview-Empty"
            >
              {{ labels.emptySlide }}
            </p>
          </article>

          <aside
            v-if="activeSlide?.notes && showNotes"
            class="WorkspaceOfficePreview-SlideNotes"
            :aria-label="labels.speakerNotes"
            data-testid="office-pptx-notes"
          >
            <div class="WorkspaceOfficePreview-SlideNotesTitle">
              <span class="WorkspaceOfficePreview-BadgeIcon" aria-hidden="true">
                <span class="i-ri-sticky-note-line" />
              </span>
              <span>{{ labels.speakerNotes }}</span>
            </div>
            <p class="WorkspaceOfficePreview-SlideNotesBody">{{ activeSlide.notes }}</p>
          </aside>
        </div>
      </div>
    </section>
  </div>
</template>

<style lang="scss" scoped>
.WorkspaceOfficePreview {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--shell-bg);
  color: var(--shell-text-primary);
  font-family: var(--shell-font-sans);
  font-size: var(--shell-fs-body);
}

.WorkspaceOfficePreview-Loading {
  padding: var(--shell-space-5);
}

.WorkspaceOfficePreview-Fallback {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--shell-space-2);
  height: 100%;
  padding: var(--shell-space-6) var(--shell-space-5);
  text-align: center;
}

.WorkspaceOfficePreview-FallbackIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  color: var(--shell-text-secondary);
  box-shadow: inset 0 0 0 1px var(--shell-border);
  font-size: 22px;
}

.WorkspaceOfficePreview-FallbackTitle {
  margin: var(--shell-space-1) 0 0;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  font-weight: var(--shell-font-weight-semibold);
  text-wrap: balance;
}

.WorkspaceOfficePreview-FallbackDesc {
  max-width: 440px;
  margin: 0;
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-sm);
  line-height: 1.55;
  text-wrap: pretty;
}

.WorkspaceOfficePreview-FallbackMeta {
  margin: 2px 0 var(--shell-space-2);
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-caption);
  font-variant-numeric: tabular-nums;
}

.WorkspaceOfficePreview-FallbackActions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--shell-space-2);
  justify-content: center;
}

/* ── Shared Sticky Top Bar ──────────────────────────────────────────────────────── */
.WorkspaceOfficePreview-Bar {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: var(--shell-space-2);
  align-items: center;
  justify-content: space-between;
  min-height: 36px;
  padding: 5px var(--shell-space-3);
  border-bottom: 1px solid var(--shell-border);
  background: var(--shell-surface);
}

.WorkspaceOfficePreview-BarLead,
.WorkspaceOfficePreview-BarTrail {
  display: inline-flex;
  flex-wrap: wrap;
  gap: var(--shell-space-2);
  align-items: center;
  min-width: 0;
}

.WorkspaceOfficePreview-Badge {
  display: inline-flex;
  gap: 4px;
  align-items: center;
  padding: 2px 7px;
  border-radius: var(--shell-radius-sm);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-semibold);
  letter-spacing: 0.04em;
  line-height: 1.4;

  &.is-docx {
    background: var(--shell-primary-soft);
    color: var(--shell-primary);
    box-shadow: inset 0 0 0 1px var(--shell-primary-border);
  }

  &.is-pptx {
    background: var(--shell-warning-soft);
    color: var(--shell-warning);
    box-shadow: inset 0 0 0 1px var(--shell-warning-border);
  }
}

.WorkspaceOfficePreview-BadgeIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  line-height: 1;
}

.WorkspaceOfficePreview-Stat {
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-sm);
  font-variant-numeric: tabular-nums;
}

.WorkspaceOfficePreview-WarnBadge {
  display: inline-flex;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-warning-soft);
  color: var(--shell-warning);
  box-shadow: inset 0 0 0 1px var(--shell-warning-border);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
}

.WorkspaceOfficePreview-Empty {
  margin: var(--shell-space-6) auto;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-body);
  text-align: center;
}

/* ── DOCX ───────────────────────────────────────────────────────────────────────── */
.WorkspaceOfficePreview-Docx {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
}

.WorkspaceOfficePreview-DocxScroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: var(--shell-space-5) var(--shell-space-4);
}

.WorkspaceOfficePreview-DocxPage {
  max-width: 760px;
  margin: 0 auto;
  padding: var(--shell-space-5) var(--shell-space-6);
  border-radius: var(--shell-radius-md);
  background: var(--shell-bg);
  box-shadow: inset 0 0 0 1px var(--shell-border);
}

.WorkspaceOfficePreview-Heading {
  margin: 1.15em 0 0.5em;
  color: var(--shell-text-primary);
  font-weight: var(--shell-font-weight-semibold);
  line-height: 1.35;
  text-wrap: balance;

  &:first-child {
    margin-top: 0;
  }

  &.is-h1 {
    font-size: 20px;
  }

  &.is-h2 {
    font-size: 17px;
  }

  &.is-h3 {
    font-size: 15px;
  }

  &.is-h4,
  &.is-h5,
  &.is-h6 {
    font-size: var(--shell-fs-md);
  }
}

.WorkspaceOfficePreview-Paragraph {
  margin: 0 0 0.75em;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
  text-wrap: pretty;
}

.WorkspaceOfficePreview-ListItem {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  margin: 0 0 0.4em;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  line-height: 1.6;
}

.WorkspaceOfficePreview-ListBullet {
  flex: none;
  color: var(--shell-text-muted);
  line-height: 1.6;
}

.WorkspaceOfficePreview-ListText {
  min-width: 0;
  white-space: pre-wrap;
  word-break: break-word;
  text-wrap: pretty;
}

.WorkspaceOfficePreview-TableWrap {
  width: 100%;
  margin: var(--shell-space-3) 0 var(--shell-space-4);
  overflow-x: auto;
  border-radius: var(--shell-radius-sm);
  box-shadow: inset 0 0 0 1px var(--shell-border);
}

.WorkspaceOfficePreview-DocTable {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--shell-fs-body);

  th,
  td {
    padding: 7px 10px;
    border-right: 1px solid var(--shell-border);
    border-bottom: 1px solid var(--shell-border);
    text-align: left;
    vertical-align: top;
    white-space: pre-wrap;
    word-break: break-word;

    &:last-child {
      border-right: none;
    }
  }

  th {
    background: var(--shell-surface);
    color: var(--shell-text-primary);
    font-weight: var(--shell-font-weight-semibold);
  }

  tr:last-child td {
    border-bottom: none;
  }
}

/* ── XLSX ───────────────────────────────────────────────────────────────────────── */
.WorkspaceOfficePreview-Xlsx {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
}

.WorkspaceOfficePreview-SheetTabs {
  display: flex;
  flex: 1 1 auto;
  gap: 4px;
  align-items: center;
  min-width: 0;
  overflow-x: auto;
  scrollbar-width: none;

  &::-webkit-scrollbar {
    display: none;
  }
}

.WorkspaceOfficePreview-SheetTab {
  flex: none;
  height: 26px;
  padding: 0 10px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-regular);
  font: inherit;
  font-size: var(--shell-fs-sm);
  font-weight: var(--shell-font-weight-medium);
  white-space: nowrap;
  cursor: pointer;

  &:hover {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &.is-active {
    background: var(--shell-bg);
    color: var(--shell-primary);
    box-shadow: inset 0 0 0 1px var(--shell-primary-border);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.WorkspaceOfficePreview-GridScroll {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
}

.WorkspaceOfficePreview-SheetTable {
  width: max-content;
  min-width: 100%;
  border-collapse: separate;
  border-spacing: 0;
  font-size: var(--shell-fs-body);
  font-variant-numeric: tabular-nums;
}

.WorkspaceOfficePreview-ColHeader {
  position: sticky;
  top: 0;
  z-index: 2;
  min-width: 88px;
  max-width: 280px;
  padding: 5px 10px;
  border-right: 1px solid var(--shell-border);
  border-bottom: 1px solid var(--shell-border);
  background: var(--shell-surface);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-semibold);
  text-align: center;
}

.WorkspaceOfficePreview-RowHeader {
  position: sticky;
  left: 0;
  z-index: 1;
  min-width: 40px;
  padding: 5px 8px;
  border-right: 1px solid var(--shell-border);
  border-bottom: 1px solid var(--shell-border);
  background: var(--shell-surface);
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
  text-align: right;

  &.is-corner {
    top: 0;
    z-index: 3;
    text-align: center;
  }
}

.WorkspaceOfficePreview-Cell {
  max-width: 300px;
  padding: 5px 10px;
  border-right: 1px solid var(--shell-border);
  border-bottom: 1px solid var(--shell-border);
  background: var(--shell-bg);
  color: var(--shell-text-primary);
  white-space: pre-wrap;
  word-break: break-word;
  vertical-align: top;
}

.WorkspaceOfficePreview-SheetTable tbody tr.is-first-row .WorkspaceOfficePreview-Cell {
  background: var(--shell-surface);
  font-weight: var(--shell-font-weight-medium);
}

.WorkspaceOfficePreview-SheetTable tbody tr:nth-child(even) .WorkspaceOfficePreview-Cell {
  background: color-mix(in srgb, var(--shell-surface) 45%, var(--shell-bg));
}

/* ── PPTX ───────────────────────────────────────────────────────────────────────── */
.WorkspaceOfficePreview-Pptx {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
  outline: none;
}

.WorkspaceOfficePreview-DeckNav {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}

.WorkspaceOfficePreview-NavBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-regular);
  font-size: 16px;
  cursor: pointer;

  &:hover:not(:disabled) {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.WorkspaceOfficePreview-SlideCounter {
  min-width: 72px;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-sm);
  font-weight: var(--shell-font-weight-medium);
  font-variant-numeric: tabular-nums;
  text-align: center;
}

.WorkspaceOfficePreview-NotesToggle {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  height: 24px;
  padding: 0 8px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-regular);
  font: inherit;
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
  cursor: pointer;

  &:hover,
  &.is-active {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.WorkspaceOfficePreview-PptxBody {
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  overflow: hidden;
}

.WorkspaceOfficePreview-SlideRail {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 4px;
  width: 176px;
  padding: var(--shell-space-2);
  border-right: 1px solid var(--shell-border);
  background: var(--shell-surface);
  overflow-y: auto;
}

.WorkspaceOfficePreview-SlideThumb {
  display: flex;
  gap: 8px;
  align-items: flex-start;
  width: 100%;
  padding: 7px 8px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-regular);
  font: inherit;
  font-size: var(--shell-fs-sm);
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &.is-active {
    background: var(--shell-bg);
    color: var(--shell-text-primary);
    box-shadow: inset 0 0 0 1px var(--shell-primary-border);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.WorkspaceOfficePreview-SlideThumbNum {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  min-width: 20px;
  height: 20px;
  padding: 0 4px;
  border-radius: 4px;
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-semibold);
  font-variant-numeric: tabular-nums;
}

.WorkspaceOfficePreview-SlideThumb.is-active .WorkspaceOfficePreview-SlideThumbNum {
  background: var(--shell-primary-soft);
  color: var(--shell-primary);
}

.WorkspaceOfficePreview-SlideThumbTitle {
  min-width: 0;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  line-height: 1.35;
}

.WorkspaceOfficePreview-SlideMain {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--shell-space-3);
  min-width: 0;
  padding: var(--shell-space-4);
  overflow: auto;
}

.WorkspaceOfficePreview-SlideCard {
  display: flex;
  flex-direction: column;
  gap: var(--shell-space-3);
  width: 100%;
  max-width: 840px;
  min-height: 300px;
  margin: 0 auto;
  padding: var(--shell-space-5) var(--shell-space-6);
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px var(--shell-border);
}

.WorkspaceOfficePreview-SlideCardHead {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.WorkspaceOfficePreview-SlideCardTag {
  padding: 2px 7px;
  border-radius: 4px;
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
  font-variant-numeric: tabular-nums;
}

.WorkspaceOfficePreview-SlideTitle {
  margin: 0;
  color: var(--shell-text-primary);
  font-size: 20px;
  font-weight: var(--shell-font-weight-semibold);
  line-height: 1.35;
  text-wrap: balance;
}

.WorkspaceOfficePreview-SlideBlocks {
  display: flex;
  flex-direction: column;
  gap: var(--shell-space-2);
}

.WorkspaceOfficePreview-SlideBlock {
  margin: 0;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
  text-wrap: pretty;
}

.WorkspaceOfficePreview-SlideNotes {
  width: 100%;
  max-width: 840px;
  margin: 0 auto;
  padding: var(--shell-space-3) var(--shell-space-4);
  border-radius: var(--shell-radius-md);
  background: var(--shell-bg);
  box-shadow: inset 0 0 0 1px var(--shell-border);
}

.WorkspaceOfficePreview-SlideNotesTitle {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  margin-bottom: var(--shell-space-1);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-semibold);
}

.WorkspaceOfficePreview-SlideNotesBody {
  margin: 0;
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-body);
  line-height: 1.55;
  white-space: pre-wrap;
  text-wrap: pretty;
}

@media (max-width: 640px) {
  .WorkspaceOfficePreview-PptxBody {
    flex-direction: column;
  }

  .WorkspaceOfficePreview-SlideRail {
    flex-direction: row;
    width: 100%;
    border-right: none;
    border-bottom: 1px solid var(--shell-border);
    overflow-x: auto;
    overflow-y: hidden;
  }

  .WorkspaceOfficePreview-SlideThumb {
    width: auto;
    max-width: 180px;
  }
}
</style>
