<script lang="ts">
// Module-level cache so remounting a virtualized message row in TxConversationStream
// renders synchronously on frame 0 instead of collapsing to 0px while awaiting
// dynamic `import('dompurify')` again.
let cachedSanitizer: ((html: string) => string) | null = null
let sanitizerLoadPromise: Promise<((html: string) => string) | null> | null = null
</script>

<script setup lang="ts">
import type {
  CodeRunPayload,
  StreamBlock,
  StreamMarkdownBlockRenderer,
  StreamMarkdownCodePreview,
  StreamMarkdownProps,
} from './types'
import { Marked } from 'marked'
import { cjkEmphasisExtension } from './cjk-emphasis-extension'
import { computed, onBeforeUnmount, ref, shallowRef, toRaw, watch } from 'vue'
import { hasWindow, useReducedMotion  } from '@talex-touch/tuffex/utils'
import { streamRevealDuration } from '../../stream-text/src/presets'
import { segmentWords } from '../../stream-text/src/segment'
import TxStreamCaret from '../../stream-text/src/TxStreamCaret.vue'
import { useStreamPacer } from '../../stream-text/src/use-stream-pacer'
import TxCodeBlock from './TxCodeBlock.vue'
import TxMermaidBlock from './TxMermaidBlock.vue'
import { completeInlineMarkup, completeTable, trimIncompleteBlockMarker } from './complete-inline-markup'
import { hardenHtmlExtension } from './harden-html'
import { tableToCsv } from './table-csv'
import {
  allowRemoteImageOnce,
  allowRemoteImagesForSession,
  remoteImagePolicyVersion
} from './remote-image-policy'
import { mathExtension, onKatexReady } from './math-extension'
import { createBlockStream } from './use-block-stream'
import { createFreshChunks } from './use-fresh-chunks'
import { useAutoTheme } from './use-auto-theme'

defineOptions({ name: 'TxStreamMarkdown' })

const props = withDefaults(defineProps<StreamMarkdownProps>(), {
  streaming: false,
  reveal: 'blur',
  paced: false,
  locale: 'zh',
  caret: true,
  sanitize: true,
  theme: 'auto',
  blockRemoteImages: true,
  blockedImageText: 'Remote image blocked',
  loadImageOnceText: 'Load this image',
  allowSessionImagesText: 'Allow for this conversation',
  copyTableText: 'Copy CSV',
  copiedTableText: 'Copied',
  inlineCodePreview: true,
  runnableCode: false,
})

const emit = defineEmits<{
  'code-preview': [preview: StreamMarkdownCodePreview]
  'code-run': [payload: CodeRunPayload]
}>()

// Per-component parser, same reasoning as TxMarkdownView: mutating the global
// `marked` singleton would reconfigure every other consumer app-wide.
// A getter, not a snapshot: the renderer is built once but has to see the
// current prop values and the live policy on every block it renders.
const markedInstance = new Marked({ gfm: true, breaks: true })
  .use(cjkEmphasisExtension())
  .use(mathExtension())
  .use(
    hardenHtmlExtension(() => ({
      blockRemoteImages: props.blockRemoteImages,
      labels: {
        blockedImage: props.blockedImageText,
        loadOnce: props.loadImageOnceText,
        allowSession: props.allowSessionImagesText,
        copyTable: props.copyTableText,
      },
    })),
  )

const reduced = useReducedMotion()
const isPacing = computed(() => props.paced && !reduced.value)

const MD_SYNTAX_PREFIX_RE = /^[\s#>*+\-`_~[\]|()]+$/

const pacedUnitEnds = computed<number[]>(() => {
  if (!isPacing.value || !props.content)
    return []
  const units = segmentWords(props.content, props.locale)
  const ends: number[] = []
  let offset = 0
  let heldSyntax = false
  for (let index = 0; index < units.length; index++) {
    const unit = units[index]!
    const prevEnd = offset
    offset += unit.text.length + unit.ws.length
    const isLineStart = prevEnd === 0 || props.content[prevEnd - 1] === '\n'
    const isOrderedMarker = isLineStart && /^\d+[.)]$/.test(unit.text)
    const isPureSyntax = MD_SYNTAX_PREFIX_RE.test(unit.text) || isOrderedMarker
    // Coalesce leading markdown syntax (`### `, `- `, `1. `, `**`, `` ` ``)
    // onto the following word so paced streaming never pauses on bare markers.
    if (isPureSyntax && index < units.length - 1 && (heldSyntax || isLineStart || /[*_~`[\]]/.test(unit.text))) {
      heldSyntax = true
      continue
    }
    heldSyntax = false
    ends.push(offset)
  }
  if (ends.length === 0 && offset > 0)
    ends.push(offset)
  return ends
})

const pacer = useStreamPacer({
  total: () => pacedUnitEnds.value.length,
  streaming: () => props.streaming,
  wordMs: () => props.wordMs,
  maxLagMs: () => props.maxLagMs,
  drainMs: () => props.drainMs,
  pauseMs: () => props.pauseMs,
  paced: () => isPacing.value,
})

watch(
  () => props.content,
  (next, previous) => {
    if (!isPacing.value || previous === undefined || next.startsWith(previous))
      return
    const limit = Math.min(previous.length, next.length)
    let common = 0
    while (common < limit && previous[common] === next[common])
      common++
    const ends = pacedUnitEnds.value
    let keep = 0
    while (keep < ends.length && ends[keep]! <= common)
      keep++
    if (keep < pacer.revealed.value)
      pacer.rewind(keep)
  },
  { flush: 'sync' },
)

const renderedContent = computed(() => {
  if (!isPacing.value)
    return props.content
  const ends = pacedUnitEnds.value
  const count = pacer.revealed.value
  if (count >= ends.length)
    return props.content
  if (count <= 0)
    return ''
  return props.content.slice(0, ends[count - 1] ?? 0)
})

const effectiveStreaming = computed(
  () => props.streaming || (isPacing.value && (pacer.state.value === 'streaming' || pacer.state.value === 'draining')),
)

/**
 * Rendered blocks are cached HTML strings, so a policy change reaches nothing on
 * its own. Dropping the cache and re-feeding the content is what turns a
 * placeholder into an image.
 */
function prepareStreamingContent(content: string): string {
  return completeInlineMarkup(completeTable(trimIncompleteBlockMarker(content)))
}

watch(remoteImagePolicyVersion, () => {
  if (!canRender.value)
    return
  stream.reset()
  blocks.value = stream.update(
    effectiveStreaming.value ? prepareStreamingContent(renderedContent.value) : renderedContent.value,
  )
})

const stopKatexReady = onKatexReady(() => {
  if (!canRender.value)
    return
  stream.reset()
  blocks.value = stream.update(
    effectiveStreaming.value ? prepareStreamingContent(renderedContent.value) : renderedContent.value,
  )
})

/**
 * One delegated listener rather than per-placeholder handlers: the placeholders
 * live inside `v-html`, where Vue never sees them and cannot bind anything.
 */
async function copyTable(button: HTMLElement): Promise<void> {
  const table = button
    .closest<HTMLElement>('.tx-stream-md__table-wrap')
    ?.querySelector('table')
  if (!table) return

  try {
    await navigator.clipboard.writeText(tableToCsv(table))
  } catch {
    // A denied clipboard is not worth an error state; the button simply does
    // not confirm, which is the same signal as nothing happening.
    return
  }

  // Confirmation has to live on the element itself: it is inside `v-html`, so
  // there is no reactive binding to flip. Restored rather than left changed —
  // a button reading "Copied" forever stops meaning anything.
  const original = button.textContent
  button.textContent = props.copiedTableText
  window.setTimeout(() => {
    if (button.isConnected) button.textContent = original
  }, 1600)
}

function onBodyClick(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof HTMLElement)) return

  const copy = target.closest<HTMLElement>('[data-tx-table-copy]')
  if (copy) {
    event.preventDefault()
    void copyTable(copy)
    return
  }

  const action = target.closest<HTMLElement>('[data-tx-image-action]')
  if (!action) return
  const holder = action.closest<HTMLElement>('[data-tx-blocked-image]')
  const src = holder?.dataset.txBlockedImage
  if (!src) return

  event.preventDefault()
  if (action.dataset.txImageAction === 'session') allowRemoteImagesForSession()
  else allowRemoteImageOnce(src)
}

const sanitizer = ref<null | ((html: string) => string)>(hasWindow() ? cachedSanitizer : null)
const sanitizerReady = ref(hasWindow() && cachedSanitizer !== null)
let sanitizerLoading = false

async function ensureSanitizer(): Promise<void> {
  if (!hasWindow()) {
    sanitizer.value = null
    sanitizerReady.value = true
    return
  }

  if (sanitizer.value || sanitizerLoading)
    return

  if (cachedSanitizer) {
    sanitizer.value = cachedSanitizer
    sanitizerReady.value = true
    return
  }

  sanitizerLoading = true
  try {
    sanitizerLoadPromise ??= import('dompurify')
      .then((mod) => {
        const dp = (mod as { default?: { sanitize?: unknown } }).default ?? (mod as { sanitize?: unknown })
        if (typeof dp?.sanitize !== 'function') {
          sanitizerLoadPromise = null
          return null
        }
        const sanitizeFn = dp.sanitize.bind(dp) as (html: string) => string
        return (html: string) => sanitizeFn(html)
      })
      .catch(() => {
        sanitizerLoadPromise = null
        return null
      })
    const resolved = await sanitizerLoadPromise
    if (resolved)
      cachedSanitizer = resolved
    else
      sanitizerLoadPromise = null
    sanitizer.value = resolved
  }
  catch {
    sanitizerLoadPromise = null
    sanitizer.value = null
  }
  finally {
    sanitizerReady.value = true
    sanitizerLoading = false
  }
}

watch(
  () => props.sanitize,
  (next) => {
    if (next)
      ensureSanitizer()
  },
  { immediate: true },
)

const stream = createBlockStream({
  marked: markedInstance,
  // Reads the live sanitizer so the closure stays valid once it loads; the
  // render gate below guarantees this never runs while it is missing.
  sanitize: html => (props.sanitize ? (sanitizer.value ? sanitizer.value(html) : '') : html),
})

/** Nothing renders while sanitization is requested but the sanitizer isn't usable. */
const canRender = computed(() => !props.sanitize || (sanitizerReady.value && !!sanitizer.value))

const blocks = shallowRef<StreamBlock[]>([])

watch(
  [renderedContent, canRender, () => props.sanitize, effectiveStreaming],
  ([content, ok, sanitize, streaming], previous) => {
    if (!ok) {
      blocks.value = []
      return
    }
    if (previous) {
      // Either the gate just opened (cached entries predate the sanitizer) or
      // sanitize flipped (cached HTML was produced under the other mode).
      // `sanitize` has to be a dependency, not just a separate reset watcher:
      // flipping it leaves content and canRender untouched, so nothing else
      // would re-run the render and the stale HTML would stay on screen.
      if (previous[1] === false || previous[2] !== sanitize)
        stream.reset()
    }
    // Mid-stream the tail is usually caught inside a construct, and markdown
    // renders an unclosed construct as its own punctuation — so the reply
    // flickers between prose and asterisks for its whole arrival. Closing it
    // speculatively costs nothing once the real closer lands, and is only ever
    // applied while streaming: settled text says exactly what it says.
    blocks.value = stream.update(
      streaming ? prepareStreamingContent(content) : content,
    )
  },
  { immediate: true },
)

const resolvedTheme = useAutoTheme(() => props.theme ?? 'auto')

// The StreamElement family's reveal: fresh text and new blocks enter with the
// shared presets, timed by the one duration written onto the root.
const preset = computed(() => (reduced.value ? 'none' : props.reveal))
const revealDuration = computed(() => streamRevealDuration(preset.value))
const rootStyle = computed(() => ({ '--tx-stream-reveal-duration': `${revealDuration.value}ms` }))

/** Built-in fence dispatch; consumer renderers override per language. */
const BUILT_IN_RENDERERS: Record<string, StreamMarkdownBlockRenderer> = {
  mermaid: TxMermaidBlock,
}

function resolveRenderer(lang: string): StreamMarkdownBlockRenderer {
  const renderer = props.renderers?.[lang]
  // `toRaw` unwraps consumers who handed us a reactive-wrapped map — rendering
  // a reactive component definition is pure overhead (and warns).
  if (renderer)
    return toRaw(renderer)
  return BUILT_IN_RENDERERS[lang] ?? TxCodeBlock
}

/**
 * The host's wording, keyed by the built-in renderer it belongs to. Any other
 * renderer is promised `StreamMarkdownBlockContext` alone; props it does not
 * declare would land on its root element as attributes. An unset entry stays
 * undefined, which leaves the renderer on its own default.
 */
const builtInCopy = computed(() => new Map<StreamMarkdownBlockRenderer, Record<string, unknown>>([
  [TxCodeBlock, {
    previewLabel: props.codePreviewText,
    codeLabel: props.codeSourceText,
    frameLabelFormatter: props.codeFrameLabelFormatter,
    copyLabel: props.copyCodeText,
    copiedLabel: props.copiedCodeText,
    runnable: props.runnableCode,
    runLabel: props.runCodeText,
    ranLabel: props.ranCodeText,
    runTitle: props.runCodeTitle,
    inlinePreview: props.inlineCodePreview,
    onPreview: (preview: StreamMarkdownCodePreview) => emit('code-preview', preview),
    onRun: (payload: CodeRunPayload) => emit('code-run', payload),
  }],
  [TxMermaidBlock, {
    zoomLabel: props.diagramZoomLabel,
    previewLabel: props.diagramPreviewLabel,
    closeLabel: props.diagramCloseLabel,
    errorText: props.diagramErrorText,
    downloadLabel: props.diagramDownloadLabel,
    copyFailedText: props.diagramCopyFailedText,
    copyLabel: props.copyCodeText,
    copiedLabel: props.copiedCodeText,
  }],
]))

function rendererCopy(lang: string): Record<string, unknown> | undefined {
  return builtInCopy.value.get(resolveRenderer(lang))
}

/**
 * A fence is safe to render in final form once it closed, once another block
 * follows it, or once the stream settled — only the still-growing tail fence
 * of a live stream stays provisional.
 */
function isBlockClosed(block: StreamBlock, index: number): boolean {
  return block.fenceClosed || index < blocks.value.length - 1 || !effectiveStreaming.value
}

/**
 * A bare fence with nothing in it renders as an empty framed box — all chrome,
 * no content. Models emit these mid-stream (a ``` just arrived) and in
 * fence-about-fences answers; both look broken, neither carries information.
 */
function isSuppressedFence(block: StreamBlock): boolean {
  return block.type === 'code' && !block.lang && !block.code.trim()
}

const tailBlock = computed(() => {
  for (let index = blocks.value.length - 1; index >= 0; index--) {
    const block = blocks.value[index]!
    if (!isSuppressedFence(block))
      return block
  }
  return null
})

// ---------------------------------------------------------------------------
// Fresh-text materialisation: characters appended to the growing tail enter
// through a resolving blur. Chunks are tracked by offset and re-wrapped after
// every patch (see use-fresh-chunks) — `flush: 'post'` puts the wrap in the
// same frame as the patch, before paint, so nothing ever flashes unwrapped.
// ---------------------------------------------------------------------------

const rootRef = ref<HTMLElement | null>(null)
let fresh = createFreshChunks({ durationMs: revealDuration.value })

// A chunk is tracked for as long as its entrance runs, so a new preset needs a
// new tracker; what is on screen settles as it is.
watch(revealDuration, (durationMs) => {
  if (rootRef.value)
    fresh.finish(rootRef.value)
  fresh = createFreshChunks({ durationMs })
})

const tailMarkupId = computed(() => {
  const tail = tailBlock.value
  return tail && tail.type === 'markup' ? tail.id : null
})

function motionless(): boolean {
  return (
    typeof window !== 'undefined'
    && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  )
}

watch(
  [tailMarkupId, () => tailBlock.value?.html, effectiveStreaming],
  ([id, , streaming]) => {
    const root = rootRef.value
    if (!root)
      return
    if (!streaming || id == null || motionless()) {
      // Settled (or the tail is a fence): strip wrappers, forget offsets.
      fresh.finish(root)
      return
    }
    const el = root.querySelector<HTMLElement>(`[data-stream-block="${id}"]`)
    if (el)
      fresh.update(el, id)
  },
  { flush: 'post', immediate: true },
)

/**
 * The cursor rides inline when the tail block ends in text-bearing flow markup
 * (paragraphs, headings, blockquotes and lists); tables and fences get a
 * standalone block cursor line instead.
 */
const INLINE_CURSOR_RE = /<\/(?:p|h[1-6]|blockquote|ul|ol)>\s*$/
/** The elements `INLINE_CURSOR_RE` lets the caret ride inside. */
const INLINE_BLOCK = /^(?:P|H[1-6]|BLOCKQUOTE|UL|OL)$/

const inlineCursor = computed(() => {
  const tail = tailBlock.value
  return !!tail && tail.type === 'markup' && INLINE_CURSOR_RE.test(tail.html)
})

const showBlockCursor = computed(
  () => effectiveStreaming.value && tailBlock.value !== null && !inlineCursor.value,
)

// ---------------------------------------------------------------------------
// The caret: one TxStreamCaret, absolutely placed at the write head. For a
// tail that ends in a line of text (including the active list item) it sits
// after that text's last character; for a table or fence it sits on the block
// cursor line below the tail. It takes no room, so nothing reflows around it,
// and it never remounts as the write head moves between elements.
//
// Its position is the `translate` property, not `transform`: the individual
// transform properties compose translate → rotate → scale → transform, so the
// enter/leave `scale` then grows it in place. Inside `transform`, the scale
// would multiply the offset too and the caret would fly in from the corner.
// ---------------------------------------------------------------------------

const showCaret = computed(() => props.caret && effectiveStreaming.value && tailBlock.value !== null)
const caretRef = ref<HTMLElement | null>(null)
const caretPlaced = ref(false)
let caretFrame = 0
let caretPlacedFrame = 0
let caretObserver: ResizeObserver | null = null

/** Deepest trailing `<li>` inside a list block, so an empty newly-opened item anchors at its own line. */
function deepestLastListItem(container: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = container
  let lastLi: HTMLElement | null = null
  while (current) {
    const child = [...current.children].reverse().find(el => el.tagName === 'LI' || el.tagName === 'UL' || el.tagName === 'OL') as HTMLElement | undefined
    if (!child)
      break
    if (child.tagName === 'LI')
      lastLi = child
    current = child
  }
  return lastLi
}

/** The last visible character of `el`'s text, as a rect; null when it holds no text. */
function lastCharacterRect(el: HTMLElement): DOMRect | null {
  const walker = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  let last: Text | null = null
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    if (node.data.trim())
      last = node
  }
  if (!last)
    return null
  const end = last.data.trimEnd().length
  // Keep an astral character (an emoji) whole: its low surrogate alone has no box.
  const start = end >= 2 && /[\uDC00-\uDFFF]/.test(last.data[end - 1]!) ? end - 2 : end - 1
  const range = el.ownerDocument.createRange()
  range.setStart(last, start)
  range.setEnd(last, end)
  const rects = range.getClientRects()
  return rects.length > 0 ? rects[rects.length - 1]! : null
}

/** Where the caret's centre-left goes, in viewport coordinates. */
function caretAnchor(root: HTMLElement): { x: number, y: number } | null {
  if (inlineCursor.value) {
    const tail = root.querySelector<HTMLElement>('.tx-stream-md__markup--tail')
    if (tail) {
      const lastBlock = [...tail.children].reverse().find(child => INLINE_BLOCK.test(child.tagName)) as HTMLElement | undefined ?? tail
      const activeContainer = (lastBlock.tagName === 'UL' || lastBlock.tagName === 'OL')
        ? (deepestLastListItem(lastBlock) ?? lastBlock)
        : tail
      const end = lastCharacterRect(activeContainer)
      if (end)
        return { x: end.right, y: end.top + end.height / 2 }
      // Opened but still empty (`## ` or `- ` before its words): start of its line.
      const target = activeContainer === tail ? lastBlock : activeContainer
      const rect = target.getBoundingClientRect()
      const lineHeight = Number.parseFloat(getComputedStyle(target).lineHeight) || 0
      return { x: rect.left, y: rect.top + lineHeight / 2 }
    }
  }
  const line = root.querySelector<HTMLElement>('.tx-stream-md__cursor')
  if (!line)
    return null
  const rect = line.getBoundingClientRect()
  const lineHeight = Number.parseFloat(getComputedStyle(line).lineHeight) || 0
  return { x: rect.left, y: rect.top + lineHeight / 2 }
}

/** The one writer of the caret's position: `translate`, nothing else. */
function placeCaret(): void {
  caretFrame = 0
  const root = rootRef.value
  const caret = caretRef.value
  if (!root || !caret)
    return
  const anchor = caretAnchor(root)
  if (!anchor)
    return
  const origin = root.getBoundingClientRect()
  caret.style.translate = `${(anchor.x - origin.left).toFixed(1)}px ${(anchor.y - origin.top).toFixed(1)}px`
  if (!caretPlaced.value && !caretPlacedFrame && typeof requestAnimationFrame !== 'undefined') {
    caretPlacedFrame = requestAnimationFrame(() => {
      caretPlacedFrame = 0
      if (showCaret.value)
        caretPlaced.value = true
    })
  }
}

/** Measures once per frame however many patches land in it. */
function schedulePlaceCaret(): void {
  if (!showCaret.value || caretFrame || typeof requestAnimationFrame === 'undefined')
    return
  caretFrame = requestAnimationFrame(placeCaret)
}

watch([blocks, showCaret, inlineCursor], schedulePlaceCaret, { flush: 'post', immediate: true })

// A reflow without a new delta (the container resized, a mermaid diagram laid
// out) moves the write head too.
watch(showCaret, (visible) => {
  caretObserver?.disconnect()
  caretObserver = null
  if (!visible) {
    caretPlaced.value = false
    if (caretPlacedFrame) {
      cancelAnimationFrame(caretPlacedFrame)
      caretPlacedFrame = 0
    }
    return
  }
  if (rootRef.value && typeof ResizeObserver !== 'undefined') {
    caretObserver = new ResizeObserver(schedulePlaceCaret)
    caretObserver.observe(rootRef.value)
  }
}, { flush: 'post', immediate: true })

onBeforeUnmount(() => {
  stopKatexReady()
  caretObserver?.disconnect()
  if (caretFrame)
    cancelAnimationFrame(caretFrame)
  if (caretPlacedFrame)
    cancelAnimationFrame(caretPlacedFrame)
})
</script>

<template>
  <div
    ref="rootRef"
    class="tx-md tx-stream-md"
    :class="[resolvedTheme, `is-reveal-${preset}`, { 'is-streaming': effectiveStreaming }]"
    :style="rootStyle"
    :data-theme="resolvedTheme"
  >
    <div class="markdown-body" @click="onBodyClick">
      <template v-for="(block, index) in blocks" :key="block.id">
        <template v-if="block.type === 'code'">
          <component
            :is="resolveRenderer(block.lang)"
            v-if="!isSuppressedFence(block)"
            v-bind="rendererCopy(block.lang)"
            class="tx-stream-md__block tx-stream-md__fence"
            :class="{ 'tx-stream-md__block--last': tailBlock?.id === block.id }"
            :lang="block.lang"
            :code="block.code"
            :closed="isBlockClosed(block, index)"
            :streaming="effectiveStreaming"
            :theme="resolvedTheme"
          />
        </template>
        <div
          v-else
          class="tx-stream-md__block tx-stream-md__markup"
          :class="{
            'tx-stream-md__markup--tail': effectiveStreaming && inlineCursor && tailBlock?.id === block.id,
            'tx-stream-md__block--last': tailBlock?.id === block.id,
          }"
          :data-stream-block="block.id"
          v-html="block.html"
        />
      </template>

      <div v-if="showBlockCursor" class="tx-stream-md__cursor" aria-hidden="true" />
    </div>

    <!-- Switched off by the host, the caret goes at once; only a stream that ends retracts it. -->
    <Transition name="tx-stream-md-caret" :css="caret">
      <span
        v-if="showCaret"
        ref="caretRef"
        class="tx-stream-md__caret"
        :class="{ 'is-placed': caretPlaced }"
        aria-hidden="true"
      >
        <TxStreamCaret state="streaming" />
      </span>
    </Transition>
  </div>
</template>

<style lang="scss">
/**
 * KaTeX's stylesheet is deliberately NOT imported here. It references two dozen
 * font files by URL, and a library build inlines those URLs without emitting
 * the fonts — every formula then renders in a fallback face, which is visibly
 * wrong because KaTeX positions glyphs against its own metrics. The host app
 * must include a KaTeX 0.18 stylesheet (`katex/dist/katex.min.css`, which defines
 * `.katex .katex-base`) so its own bundler emits the fonts and 0.18 layout rules.
 *
 * The vendored GitHub sheet is not `@import`-ed here either. `index.ts` imports
 * it as a module specifier, which the bundler loads exactly once; an SFC
 * `@import` is inlined into this component's own CSS *as well*, and the
 * on-demand `stream-markdown/style.css` shipped the whole 314-selector sheet
 * twice (#1555 fixed the same thing for `markdown-view`, and it crept back in
 * here).
 */

@use '@talex-touch/tuffex/mixins.scss' as *;

// Reduced motion, one form for the whole component: every animation and
// transition is declared only under `no-preference`, so reduced motion never
// starts one and everything rests in its declared (final) style.
@include stream-reveal-keyframes;

.tx-stream-md {
  // The caret is placed against this box.
  position: relative;
  font-size: 14px;
  line-height: 1.7;

  // Streaming affordances --------------------------------------------------

  // Freshly streamed characters take the family's reveal: the span set is
  // rebuilt after every patch with a negative delay (use-fresh-chunks), so it
  // reads as one continuous entrance per chunk, never a restart.
  @include stream-reveal-presets('.tx-stream-md__fresh');

  // A chunk runs across words, so it stays inline where `languid` would make
  // it an inline block that cannot wrap; it keeps the slow blur, not the rise.
  &.is-reveal-languid .tx-stream-md__fresh {
    display: inline;
  }

  @media (prefers-reduced-motion: no-preference) {
    // Blocks enter once, on insertion: settled blocks never remount, so they
    // never replay this; the growing tail patches in place, so it doesn't either.
    &.is-streaming:not(.is-reveal-none) .tx-stream-md__block {
      animation: tx-stream-fade-blur var(--tx-stream-reveal-duration, 520ms) cubic-bezier(0.22, 1, 0.36, 1) both;
    }

    // Newly appended list items and table rows inside a growing tail enter
    // with a stateless fade (negative delay set by use-fresh-chunks).
    &.is-streaming:not(.is-reveal-none) .tx-stream-md__fresh-item {
      animation: tx-stream-fade var(--tx-stream-reveal-duration, 520ms) cubic-bezier(0.22, 1, 0.36, 1) both;
    }

    .tx-stream-md__caret.is-placed {
      transition: translate 95ms cubic-bezier(0.22, 1, 0.36, 1);
    }

    .tx-stream-md__block {
      transition: --tx-stream-md-ink 0.56s cubic-bezier(0.22, 1, 0.36, 1);
    }

    .markdown-body .tx-stream-md__table-copy {
      transition: opacity 0.15s ease;
    }
  }

  // The ChatGPT-style line reveal: while streaming, the tail block's bottom
  // edge fades out, so each new line materialises dimmed and brightens as the
  // next one pushes it up. One gentle stop and a 40% floor: anything heavier
  // reads as disabled text, not as ink arriving. (A per-delta re-fade on the
  // tail element was tried and retired — restarting on every chunk pins the
  // whole growing element at its floor opacity for the entire stream.)
  //
  // The floor rides a registered custom property so it *transitions*: when the
  // stream moves past a block, or settles entirely, its ink rises to full over
  // half a second instead of snapping with the class flip. The mask stays
  // applied through both hand-offs — `--last` outside streaming, every block
  // during it — because a mask that disappears cannot fade. The dim zone is
  // capped at a third of the block so a two-line answer never reads half
  // disabled while it streams. (The transition sits with the other motion,
  // above.)

  // A whisper, not a grey-out: only the bottom of the very last line dips,
  // and shallowly — a frosted-glass overlay and a deeper dim were both tried
  // here and read as broken rendering, not as ink arriving.
  .tx-stream-md__block--last,
  &.is-streaming .tx-stream-md__block {
    -webkit-mask-image: linear-gradient(
      to bottom,
      #000 calc(100% - min(1.4em, 40%)),
      rgb(0 0 0 / var(--tx-stream-md-ink)) 100%
    );
    mask-image: linear-gradient(
      to bottom,
      #000 calc(100% - min(1.4em, 40%)),
      rgb(0 0 0 / var(--tx-stream-md-ink)) 100%
    );
  }

  &.is-streaming .tx-stream-md__block--last {
    --tx-stream-md-ink: 0.72;
  }

  // The block cursor line: where the caret goes when the tail is a list, a
  // table or a fence. Zero layout height, so it never adds a phantom empty
  // line between the text and whatever the host renders after it.
  .tx-stream-md__cursor {
    height: 0;
    line-height: 1.2;
  }

  // The caret takes no room: a zero-size box that `placeCaret` moves with
  // `translate`, with the Tuff caret hanging off its centre-left.
  .tx-stream-md__caret {
    position: absolute;
    top: 0;
    left: 0;
    width: 0;
    height: 0;
    pointer-events: none;

    > * {
      position: absolute;
      top: -0.475em;
      left: 0.22em;
    }
  }

  // Typography — modelled on ChatGPT web's reading rhythm: roomy line-height,
  // one-em paragraph beats, quiet borders, no filled panels on prose.
  .markdown-body {
    line-height: 1.75;
    word-break: break-word;

    /* The direct children here are the block *wrappers* (divs with no margin
       of their own); the elements carrying rhythm margins live one level in.
       Zeroing must reach them, or every reply ends on a phantom 1em line. */
    > :first-child,
    > .tx-stream-md__block:first-child > :first-child {
      margin-top: 0 !important;
    }

    > :last-child,
    > .tx-stream-md__block:last-child > :last-child {
      margin-bottom: 0 !important;
    }

    h1, h2, h3, h4, h5, h6 {
      margin: 1.6em 0 0.7em;
      font-weight: var(--tx-font-weight-semibold, 600);
      line-height: 1.35;
    }

    h1 { font-size: 1.6em; }
    h2 { font-size: 1.35em; }
    h3 { font-size: 1.15em; }
    h4, h5, h6 { font-size: 1em; }

    p {
      margin: 0 0 1em;
    }

    a {
      color: var(--tx-color-primary, #409eff);
      text-decoration: none;

      &:hover {
        text-decoration: underline;
      }
    }

    strong {
      font-weight: var(--tx-font-weight-semibold, 600);
    }

    ul, ol {
      margin: 0 0 1em;
      padding-left: 1.6em;

      li {
        margin: 0.35em 0;

        &::marker {
          color: var(--tx-text-color-secondary, #6b7280);
        }
      }

      // Nested lists sit inside a li's rhythm, not the block rhythm.
      ul, ol {
        margin: 0.35em 0 0;
      }
    }

    .tx-stream-md__markup pre {
      margin: 0 0 1em;
      padding: 14px 16px;
      overflow-x: auto;
      border: 1px solid var(--tx-border-color-light, #e4e7ed);
      border-radius: 10px;
      background-color: var(--tx-fill-color-darker, #f6f8fa);

      code {
        display: block;
        padding: 0;
        border-radius: 0;
        background: transparent;
        font-size: 0.85em;
        line-height: 1.65;
        white-space: pre;
      }
    }

    code {
      padding: 0.15em 0.4em;
      border-radius: 5px;
      background-color: var(--tx-fill-color, #f0f2f5);
      font-size: 0.875em;
    }

    blockquote {
      margin: 0 0 1em;
      padding: 0.1em 0 0.1em 1em;
      border-left: 2px solid var(--tx-border-color, #dcdfe6);
      color: var(--tx-text-color-secondary, #606266);

      p:last-child {
        margin-bottom: 0;
      }
    }

    /* Reads as a held-back thing, not as an error: nothing went wrong, the
       reader simply has not said yes yet. Quiet surface, no danger colour. */
    .tx-stream-md__blocked-image {
      display: flex;
      gap: 10px;
      align-items: flex-start;
      max-width: 100%;
      margin: 0.4em 0;
      padding: 10px 12px;
      border: 1px dashed var(--tx-border-color, #d0d3d9);
      border-radius: 10px;
      font-size: 0.92em;
      line-height: 1.45;
    }

    .tx-stream-md__blocked-image-icon {
      flex: none;
      opacity: 0.6;
      font-size: 1.05em;
    }

    .tx-stream-md__blocked-image-body {
      display: flex;
      flex: 1;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }

    .tx-stream-md__blocked-image-title {
      font-weight: var(--tx-font-weight-medium, 500);
    }

    .tx-stream-md__blocked-image-alt {
      opacity: 0.85;
    }

    /* The source is the whole basis for the decision, so it is shown in full
       rather than truncated — but it wraps instead of stretching the column. */
    .tx-stream-md__blocked-image-src {
      font-family: var(--tx-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
      font-size: 0.88em;
      opacity: 0.55;
      overflow-wrap: anywhere;
    }

    .tx-stream-md__blocked-image-actions {
      display: flex;
      flex: none;
      flex-direction: column;
      gap: 6px;

      button {
        padding: 4px 10px;
        border: 1px solid var(--tx-border-color-light, #e4e7ed);
        border-radius: 999px;
        background: transparent;
        color: inherit;
        font: inherit;
        font-size: 0.88em;
        white-space: nowrap;
        cursor: pointer;

        &:hover {
          background: var(--tx-fill-color-light, rgb(0 0 0 / 4%));
        }
      }
    }

    /* Hover reveals the copy button; it owns a line of its own under the table
       so it never lands on a cell, and the sticky header above never has to
       fight it for the top layer. */
    .tx-stream-md__table-wrap {
      margin: 0 0 1em;

      &:hover .tx-stream-md__table-copy,
      .tx-stream-md__table-copy:focus-visible {
        opacity: 1;
      }
    }

    /* The wrapper scrolls, not the table. A scrollable `table` would leave the
       sticky header resolving against the transcript's scroller and floating
       over the whole conversation; contained here it stays in its own message.
       The height cap is what makes stickiness mean anything at all. */
    .tx-stream-md__table-scroll {
      max-width: 100%;
      max-height: 420px;
      overflow: auto;
      overscroll-behavior: contain;
    }

    .tx-stream-md__table-copy {
      display: block;
      width: fit-content;
      margin: 4px 0 0 auto;
      padding: 3px 9px;
      border: 1px solid var(--tx-border-color-light, #e4e7ed);
      border-radius: 999px;
      background: var(--tx-bg-color, #fff);
      color: inherit;
      font: inherit;
      font-size: 0.82em;
      /* The line is always reserved for this pill, so it stays compact. */
      line-height: 1.4;
      cursor: pointer;
      opacity: 0;

      &:hover {
        background: var(--tx-fill-color-light, rgb(0 0 0 / 4%));
      }
    }

    table {
      /* The borrowed GitHub sheet turns a table into a scrolling block box; here
         the wrapper scrolls, and a block-level table leaves its cells short of
         the right edge — a blank strip under the copy button. */
      display: table;
      width: 100%;
      min-width: 0;
      max-width: none;
      /* The wrapper owns the block rhythm; a margin inside the scroll box would
         just pad its own scrollable area. */
      margin: 0;
      border-collapse: collapse;
      font-size: 0.95em;

      /* Held while the body scrolls under it: a long table loses its column
         names within a screen otherwise, and the reader has to scroll back. */
      /* Needs its own opaque fill: a transparent sticky header lets the rows
         it is holding back show straight through it. */
      thead th {
        position: sticky;
        top: 0;
        z-index: 1;
        background: var(--tx-bg-color, #fff);
      }

      th, td {
        padding: 8px 12px;
        border: 1px solid var(--tx-border-color-light, #e4e7ed);
        text-align: left;
        vertical-align: top;
      }

      th {
        background-color: var(--tx-fill-color-light, #fafafa);
        font-weight: var(--tx-font-weight-semibold, 600);
      }
    }

    hr {
      margin: 1.8em 0;
      border: none;
      border-top: 1px solid var(--tx-border-color-light, #e4e7ed);
    }

    img {
      max-width: 100%;
      border-radius: 10px;
    }
  }

  &.dark .markdown-body {
    .tx-stream-md__markup pre {
      background-color: var(--tx-fill-color-darker, #1a1a1a);
      border-color: var(--tx-border-color, #414243);
    }

    code {
      background-color: var(--tx-fill-color, #2a2a2a);
    }

    blockquote {
      border-left-color: var(--tx-border-color, #414243);
    }

    table {
      th {
        background-color: var(--tx-fill-color, #2a2a2a);
      }

      th, td {
        border-color: var(--tx-border-color, #414243);
      }
    }
  }
}

/* Interpolable mask floor — this registration is what makes the dim *settle*
   rather than snap when a block leaves the streaming tail. */
@property --tx-stream-md-ink {
  syntax: '<number>';
  inherits: false;
  initial-value: 1;
}


@media (prefers-reduced-motion: no-preference) {
  .tx-stream-md-caret-enter-active {
    transition:
      opacity 0.3s cubic-bezier(0.22, 1, 0.36, 1),
      scale 0.3s cubic-bezier(0.22, 1, 0.36, 1);
  }

  // Retracts when the stream settles rather than fading over the last word.
  .tx-stream-md-caret-leave-active {
    transition:
      opacity 0.26s cubic-bezier(0.4, 0, 1, 1),
      scale 0.26s cubic-bezier(0.4, 0, 1, 1);
  }

  .tx-stream-md-caret-enter-from,
  .tx-stream-md-caret-leave-to {
    opacity: 0;
    scale: 0.4;
  }
}
</style>
