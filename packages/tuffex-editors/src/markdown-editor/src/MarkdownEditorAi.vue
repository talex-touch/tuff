<script setup lang="ts">
import type { Token, Tokens } from 'marked'
import type { MarkdownEditorAiAction, MarkdownEditorLabels } from './types'
import type { MarkdownAiSession } from './use-markdown-ai'
import { Marked } from 'marked'
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import { cjkEmphasisExtension } from '@talex-touch/tuffex/utils'
import { TxIcon } from '@talex-touch/tuffex/icon'
import { focusWhenShown } from './focus-when-shown'
import { MARKDOWN_EDITOR_AI_ICONS } from './toolbar-icons'
import { MARKDOWN_EDITOR_AI_ACTIONS } from './types'
import { diffWords } from './word-diff'

// Internal, loaded the first time the AI is asked: the panel under the text
// it rewrites. The editor holds the session; this asks, shows the answer as it
// streams in, the changes it makes, and reports what the user does with it.
// Its styles are in MarkdownEditorBubble.vue, which ships with the editor.
defineOptions({ name: 'TxMarkdownEditorAi' })

const props = defineProps<{
  session: MarkdownAiSession
  labels: MarkdownEditorLabels
}>()

const emit = defineEmits<{
  run: [action: MarkdownEditorAiAction, instruction: string]
  stop: []
  retry: []
  accept: [below: boolean]
  discard: []
}>()

const LABELS = {
  improve: 'aiImprove',
  shorten: 'aiShorten',
  expand: 'aiExpand',
  fix: 'aiFix',
  translate: 'aiTranslate',
} as const

const root = ref<HTMLElement | null>(null)
const field = ref<HTMLInputElement | null>(null)
const instruction = ref('')
const active = ref(0)
const changes = ref(false)

const status = computed(() => props.session.status)
const working = computed(() => status.value === 'waiting' || status.value === 'streaming')

/** The actions whose names hold what is typed; with none, what is typed is the instruction. */
const menu = computed(() => {
  const query = instruction.value.trim().toLowerCase()
  return MARKDOWN_EDITOR_AI_ACTIONS
    .map(action => ({ action, label: props.labels[LABELS[action]], icon: MARKDOWN_EDITOR_AI_ICONS[action] }))
    .filter(item => item.label.toLowerCase().includes(query))
})

const title = computed(() => {
  const { action, instruction } = props.session
  if (action === 'custom')
    return instruction
  return action ? props.labels[LABELS[action]] : props.labels.ai
})

type InlineMark = 'strong' | 'em' | 'del' | 'code'

interface AiAnswerRun {
  text: string
  marks?: InlineMark[]
  href?: string
}

const SAFE_HREF = /^(?:https?:|mailto:|tel:|[#?.]|\/(?![/\\]))/i
const URL_IGNORED = /[\t\n\r]/g
const answerLexer = new Marked({ gfm: true }).use(cjkEmphasisExtension())

function safeHref(href: string | undefined): string | undefined {
  const value = href?.replace(URL_IGNORED, '').trim()
  return value && SAFE_HREF.test(value) ? value : undefined
}

function withMark(marks: InlineMark[], mark: InlineMark): InlineMark[] {
  return marks.includes(mark) ? marks : [...marks, mark]
}

/** Close unterminated inline delimiters while streaming so syntax does not flash as raw punctuation. */
function closeTrailingInline(source: string): string {
  let out = source
  let backtick = 0
  let inStar = 0
  for (let i = 0; i < out.length; i++) {
    const ch = out[i]
    if (ch === '\\') {
      i++
      continue
    }
    if (ch === '`') {
      backtick = backtick ? 0 : 1
    }
    else if (!backtick && ch === '*') {
      let run = 1
      while (out[i + run] === '*')
        run++
      i += run - 1
      if (run <= 3)
        inStar = inStar === run ? 0 : run
    }
  }
  if (inStar > 0)
    out += '*'.repeat(inStar)
  if (backtick > 0)
    out += '`'
  return out
}

function inlineTokensToRuns(tokens: Token[] | undefined, marks: InlineMark[] = [], href?: string): AiAnswerRun[] {
  const out: AiAnswerRun[] = []
  for (const token of tokens ?? []) {
    switch (token.type) {
      case 'text': {
        const text = token as Tokens.Text
        if (text.tokens?.length)
          out.push(...inlineTokensToRuns(text.tokens, marks, href))
        else if (text.text)
          out.push({ text: text.text, ...(marks.length ? { marks } : {}), ...(href ? { href } : {}) })
        break
      }
      case 'strong':
      case 'em':
      case 'del':
        out.push(...inlineTokensToRuns((token as Tokens.Strong).tokens, withMark(marks, token.type), href))
        break
      case 'codespan':
        out.push({ text: (token as Tokens.Codespan).text, marks: withMark(marks, 'code'), ...(href ? { href } : {}) })
        break
      case 'link': {
        const link = token as Tokens.Link
        out.push(...inlineTokensToRuns(link.tokens, marks, safeHref(link.href)))
        break
      }
      case 'br':
        out.push({ text: ' ', ...(marks.length ? { marks } : {}), ...(href ? { href } : {}) })
        break
      case 'escape':
        out.push({ text: (token as Tokens.Escape).text, ...(marks.length ? { marks } : {}), ...(href ? { href } : {}) })
        break
      default:
        if (token.raw)
          out.push({ text: token.raw, ...(marks.length ? { marks } : {}), ...(href ? { href } : {}) })
    }
  }
  return out
}

/** The answer's Markdown as runs of text: blocks become lines, headings bold. */
function flattenTokens(tokens: Token[] | undefined, out: AiAnswerRun[], gap: string): AiAnswerRun[] {
  let emitted = 0
  for (const token of tokens ?? []) {
    if (token.type === 'space' || token.type === 'def' || token.type === 'checkbox')
      continue
    if (emitted > 0)
      out.push({ text: gap })
    emitted++
    switch (token.type) {
      case 'heading': {
        const heading = token as Tokens.Heading
        out.push(...inlineTokensToRuns(heading.tokens, ['strong']))
        break
      }
      case 'paragraph':
      case 'text': {
        const block = token as Tokens.Paragraph | Tokens.Text
        if (block.tokens?.length)
          out.push(...inlineTokensToRuns(block.tokens))
        else if (block.text)
          out.push({ text: block.text })
        break
      }
      case 'list': {
        const list = token as Tokens.List
        const start = typeof list.start === 'number' ? list.start : 1
        list.items.forEach((item, position) => {
          out.push({ text: `${position ? '\n' : ''}${list.ordered ? `${start + position}.` : '•'} ` })
          flattenTokens(item.tokens, out, '\n')
        })
        break
      }
      case 'blockquote':
        flattenTokens((token as Tokens.Blockquote).tokens, out, gap)
        break
      case 'code':
        out.push({ text: (token as Tokens.Code).text, marks: ['code'] })
        break
      default:
        out.push({ text: token.raw.trim() })
    }
  }
  return out
}

/** Highlights and inline HTML by their text; a tag still arriving is left out. */
function readable(markdown: string, streaming: boolean): string {
  const text = markdown.replace(/==(?=\S)|(?<=\S)==/g, '').replace(/<\/?[a-z][^<>]*>/gi, '')
  return streaming ? text.replace(/<\/?[a-z][^<>]*$/i, '') : text
}

function runs(markdown: string, streaming: boolean): AiAnswerRun[] {
  const cleaned = readable(markdown, streaming)
  const source = streaming ? closeTrailingInline(cleaned) : cleaned
  return flattenTokens(answerLexer.lexer(source), [], '\n\n')
}

const answer = computed(() => runs(props.session.answer, working.value))

/** A text as it reads, its Markdown gone: the changes are in wording, and a format alone is none. */
function plain(markdown: string): string {
  return runs(markdown, false).map(run => run.text).join('')
}

/** The changes, word by word, numbered for the order they animate in; a translation changes everything. */
const diff = computed(() => {
  if (status.value !== 'done' || props.session.action === 'translate')
    return null
  const parts = diffWords(plain(props.session.original), plain(props.session.answer))
  if (!parts?.some(part => part.kind !== 'same'))
    return null
  let order = 0
  return parts.map(part => ({ ...part, order: part.kind === 'same' ? 0 : order++ }))
})

function submit(): void {
  const text = instruction.value.trim()
  const item = menu.value[active.value]
  if (item)
    emit('run', item.action, '')
  else if (text)
    emit('run', 'custom', text)
}

function onKeydown(event: KeyboardEvent): void {
  if (event.isComposing)
    return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    emit('discard')
    return
  }
  if (status.value !== 'compose')
    return
  const count = menu.value.length
  if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && count) {
    event.preventDefault()
    active.value = (active.value + (event.key === 'ArrowDown' ? 1 : -1) + count) % count
  }
  else if (event.key === 'Enter' && event.target === field.value) {
    event.preventDefault()
    submit()
  }
}

watch(menu, () => {
  active.value = 0
})

// What has focus may be about to go with the state it belongs to: the panel
// keeps it, or the editor would read the move as a blur and close it.
watch(status, async (next) => {
  if (next === 'done')
    changes.value = props.session.action === 'fix' && !!diff.value
  const focused = root.value?.ownerDocument.activeElement
  if (focused && focused !== root.value && root.value?.contains(focused))
    root.value.focus({ preventScroll: true })
  await nextTick()
  // Asking: the field; with an answer, or none, the first action (Replace, or Try again).
  const target = next === 'compose'
    ? field.value
    : next === 'done' || next === 'failed' ? root.value?.querySelector<HTMLElement>('.tx-markdown-editor-ai__actions button') : null
  target?.focus({ preventScroll: true })
}, { flush: 'pre' })

onMounted(() => focusWhenShown(() => field.value ?? root.value))
</script>

<template>
  <div
    ref="root"
    class="tx-markdown-editor-ai"
    :class="`is-${status}`"
    role="dialog"
    :aria-label="labels.ai"
    tabindex="-1"
    @keydown="onKeydown"
  >
    <template v-if="status === 'compose'">
      <form class="tx-markdown-editor-ai__ask" @submit.prevent="submit">
        <TxIcon class="tx-markdown-editor-ai__spark" :name="MARKDOWN_EDITOR_AI_ICONS.ai" :size="16" />
        <input
          ref="field"
          v-model="instruction"
          class="tx-markdown-editor-ai__field"
          type="text"
          autocomplete="off"
          :placeholder="labels.aiPlaceholder"
          :aria-label="labels.aiPlaceholder"
        >
        <button
          type="button"
          class="tx-markdown-editor__button"
          :aria-label="labels.aiSend"
          :title="labels.aiSend"
          :disabled="!instruction.trim()"
          @click="emit('run', 'custom', instruction.trim())"
        >
          <TxIcon :name="MARKDOWN_EDITOR_AI_ICONS.send" :size="16" />
        </button>
      </form>
      <ul v-if="menu.length" class="tx-markdown-editor-ai__menu" role="listbox" :aria-label="labels.ai">
        <li
          v-for="(item, position) in menu"
          :key="item.action"
          class="tx-markdown-editor-ai__item"
          :class="{ 'is-active': position === active }"
          role="option"
          :aria-selected="position === active"
          @mousedown.prevent
          @mousemove="active = position"
          @click="emit('run', item.action, '')"
        >
          <TxIcon :name="item.icon" :size="15" />
          {{ item.label }}
        </li>
      </ul>
    </template>

    <template v-else>
      <div class="tx-markdown-editor-ai__head">
        <TxIcon class="tx-markdown-editor-ai__spark" :class="{ 'is-working': working }" :name="MARKDOWN_EDITOR_AI_ICONS.ai" :size="16" />
        <span class="tx-markdown-editor-ai__title" :class="{ 'is-working': working }">{{ working ? labels.aiWorking : title }}</span>
        <button
          v-if="working"
          type="button"
          class="tx-markdown-editor__button"
          :aria-label="labels.aiStop"
          :title="labels.aiStop"
          @click="emit('stop')"
        >
          <TxIcon :name="MARKDOWN_EDITOR_AI_ICONS.stop" :size="15" />
        </button>
        <button
          v-else-if="diff"
          type="button"
          class="tx-markdown-editor__button"
          :class="{ 'is-active': changes }"
          :aria-label="labels.aiChanges"
          :aria-pressed="changes"
          :title="labels.aiChanges"
          @click="changes = !changes"
        >
          <TxIcon :name="MARKDOWN_EDITOR_AI_ICONS.changes" :size="16" />
        </button>
      </div>

      <div class="tx-markdown-editor-ai__body" aria-live="polite">
        <p v-if="status === 'failed'" class="tx-markdown-editor-ai__error">
          {{ labels.aiFailed }}
        </p>
        <div v-else-if="status === 'waiting'" class="tx-markdown-editor-ai__skeleton" aria-hidden="true">
          <span /><span />
        </div>
        <div v-else-if="changes && diff" class="tx-markdown-editor-ai__diff">
          <span
            v-for="(part, index) in diff"
            :key="index"
            :class="`is-${part.kind}`"
            :style="part.kind === 'same' ? undefined : { '--tx-markdown-editor-ai-order': part.order }"
          >{{ part.text }}</span>
        </div>
        <div v-else class="tx-markdown-editor-ai__stream" :aria-busy="working ? 'true' : undefined">
          <template v-for="(run, index) in answer" :key="index">
            <a
              v-if="run.href"
              class="tx-markdown-editor-ai__link"
              :href="run.href"
              rel="noopener noreferrer"
            ><code v-if="run.marks?.includes('code')">{{ run.text }}</code><strong v-else-if="run.marks?.includes('strong')">{{ run.text }}</strong><em v-else-if="run.marks?.includes('em')">{{ run.text }}</em><del v-else-if="run.marks?.includes('del')">{{ run.text }}</del><template v-else>{{ run.text }}</template></a>
            <code v-else-if="run.marks?.includes('code')" class="tx-markdown-editor-ai__code">{{ run.text }}</code>
            <strong v-else-if="run.marks?.includes('strong')">{{ run.text }}</strong>
            <em v-else-if="run.marks?.includes('em')">{{ run.text }}</em>
            <del v-else-if="run.marks?.includes('del')">{{ run.text }}</del>
            <template v-else>
{{ run.text }}
</template>
          </template>
          <span v-if="working" class="tx-markdown-editor-ai__caret" aria-hidden="true" />
        </div>
      </div>

      <div v-if="!working" class="tx-markdown-editor-ai__actions">
        <template v-if="status === 'done'">
          <button type="button" class="tx-markdown-editor__button is-primary" @click="emit('accept', false)">
            <TxIcon :name="MARKDOWN_EDITOR_AI_ICONS.replace" :size="15" />
            {{ labels.aiReplace }}
          </button>
          <button type="button" class="tx-markdown-editor__button" @click="emit('accept', true)">
            <TxIcon :name="MARKDOWN_EDITOR_AI_ICONS.insertBelow" :size="15" />
            {{ labels.aiInsertBelow }}
          </button>
        </template>
        <button type="button" class="tx-markdown-editor__button" @click="emit('retry')">
          <TxIcon :name="MARKDOWN_EDITOR_AI_ICONS.retry" :size="15" />
          {{ labels.aiRetry }}
        </button>
        <span class="tx-markdown-editor-ai__spacer" />
        <button type="button" class="tx-markdown-editor__button" @click="emit('discard')">
          <TxIcon :name="MARKDOWN_EDITOR_AI_ICONS.discard" :size="15" />
          {{ labels.aiDiscard }}
        </button>
      </div>
    </template>
  </div>
</template>
