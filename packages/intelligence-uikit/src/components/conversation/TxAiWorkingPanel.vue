<script setup lang="ts">
import type { AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'
import type { TxAiSegment, TxAiWorkingLabels } from '../../types'
import { computed, nextTick, onBeforeUnmount, onMounted, onUpdated, reactive, ref, useId, watch } from 'vue'
import { TxEdgeFadeMask } from '@talex-touch/tuffex/edge-fade-mask'
import { TxIcon } from '@talex-touch/tuffex/icon'
import { TxSpinner } from '@talex-touch/tuffex/spinner'
import {
  formatLiveLogTail,
  formatToolCallHeadline,
  formatToolCallOutput,
  formatWorkingDuration,
  summarizeWorkingSegments,
} from '../../utils/working-segments'

defineOptions({ name: 'TxAiWorkingPanel' })

const props = withDefaults(
  defineProps<{
    segments: TxAiSegment[]
    streaming?: boolean
    startedAt?: number
    durationMs?: number
    userOpen?: boolean
    rowOpenMap?: Map<string, boolean>
    toolCallProps?: Record<string, unknown>
    steerLabel?: string
    labels?: TxAiWorkingLabels
  }>(),
  {
    streaming: false,
    startedAt: undefined,
    durationMs: undefined,
    userOpen: undefined,
    rowOpenMap: undefined,
    toolCallProps: () => ({}),
    steerLabel: 'Steer',
    labels: () => ({}),
  },
)

const emit = defineEmits<{
  toggle: [open: boolean]
  toggleRow: [id: string, open: boolean]
}>()

const bodyId = useId()
const rootRef = ref<HTMLElement | null>(null)
const maskRef = ref<{ viewport?: HTMLElement | null; refresh?: () => void } | null>(null)

const internalOpen = ref<boolean | null>(null)
const detached = ref(false)
const localRowOpen = reactive(new Map<string, boolean>())
const expandedNotes = reactive(new Set<string>())
const expandedInputs = reactive(new Set<string>())

// Open while the turn is running; collapses automatically once the turn settles
// so only the final summary remains prominent below. Any explicit user click
// overrides automation until reset.
const open = computed(() => {
  if (props.userOpen !== undefined) return props.userOpen
  if (internalOpen.value !== null) return internalOpen.value
  return props.streaming
})

function toggleHeader(): void {
  const next = !open.value
  internalOpen.value = next
  emit('toggle', next)
}

function isRowOpen(id: string): boolean {
  if (props.rowOpenMap && props.rowOpenMap.has(id)) {
    return props.rowOpenMap.get(id) === true
  }
  return localRowOpen.get(id) === true
}

function toggleRow(id: string): void {
  const next = !isRowOpen(id)
  detached.value = true
  localRowOpen.set(id, next)
  emit('toggleRow', id, next)
}

function toggleNote(id: string): void {
  detached.value = true
  if (expandedNotes.has(id)) expandedNotes.delete(id)
  else expandedNotes.add(id)
}

function toggleInput(id: string): void {
  detached.value = true
  if (expandedInputs.has(id)) expandedInputs.delete(id)
  else expandedInputs.add(id)
}

// ---------------------------------------------------------------------------
// Single shared wall-clock timer (paused off-screen via IntersectionObserver)
// ---------------------------------------------------------------------------

const fallbackStartedAt = ref(props.startedAt ?? Date.now())
const nowTick = ref(Date.now())
const toolStartedAt = new Map<string, number>()
let tickTimer: ReturnType<typeof setInterval> | null = null
let onScreen = true
let visibilityObserver: IntersectionObserver | null = null

const hasRunningTool = computed(() =>
  props.segments.some((s) => s.kind === 'tool' && s.part.status === 'running'),
)

const needsClock = computed(() => props.streaming || hasRunningTool.value)

function stopClock(): void {
  if (tickTimer !== null) {
    clearInterval(tickTimer)
    tickTimer = null
  }
}

function syncClock(): void {
  if (!needsClock.value || !onScreen) {
    stopClock()
    return
  }
  nowTick.value = Date.now()
  if (tickTimer !== null) return
  tickTimer = setInterval(() => {
    nowTick.value = Date.now()
  }, 200)
}

watch(
  () => props.startedAt,
  (val) => {
    if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
      fallbackStartedAt.value = val
    }
  },
)

watch(
  () => props.segments,
  (segments) => {
    const now = Date.now()
    for (const segment of segments) {
      if (segment.kind !== 'tool') continue
      if (segment.part.status === 'running') {
        if (!toolStartedAt.has(segment.id)) toolStartedAt.set(segment.id, now)
      } else {
        toolStartedAt.delete(segment.id)
      }
    }
  },
  { immediate: true, deep: true },
)

// Capture measured elapsed duration when streaming finishes so a turn without
// persisted `meta.latencyMs` still displays an accurate settled duration.
const settledElapsedMs = ref<number | undefined>(undefined)

watch(
  () => props.streaming,
  (live, prev) => {
    if (live && !prev) {
      fallbackStartedAt.value = props.startedAt ?? Date.now()
      settledElapsedMs.value = undefined
    } else if (!live && prev) {
      settledElapsedMs.value = Math.max(0, Date.now() - (props.startedAt ?? fallbackStartedAt.value))
    }
    syncClock()
  },
)

watch(needsClock, syncClock)

// ---------------------------------------------------------------------------
// Header labels & digest
// ---------------------------------------------------------------------------

const totalElapsedMs = computed(() => {
  if (props.streaming) {
    return Math.max(0, nowTick.value - (props.startedAt ?? fallbackStartedAt.value))
  }
  if (typeof props.durationMs === 'number' && props.durationMs > 0) return props.durationMs
  if (settledElapsedMs.value !== undefined && settledElapsedMs.value > 0) {
    return settledElapsedMs.value
  }
  let summed = 0
  for (const segment of props.segments) {
    if (segment.kind === 'tool' && typeof segment.part.durationMs === 'number') {
      summed += segment.part.durationMs
    } else if (segment.kind === 'reasoning' && typeof segment.step.durationMs === 'number') {
      summed += segment.step.durationMs
    }
  }
  return summed > 0 ? summed : undefined
})

const elapsedText = computed(() =>
  totalElapsedMs.value !== undefined ? formatWorkingDuration(totalElapsedMs.value) : '',
)

const activeStepLabel = computed(() => {
  for (let i = props.segments.length - 1; i >= 0; i -= 1) {
    const segment = props.segments[i]!
    if (segment.kind === 'tool' && segment.part.status === 'running') {
      return props.labels.activeTool
        ? props.labels.activeTool(segment.part.name)
        : `Running ${segment.part.name}`
    }
    if (segment.kind === 'tool' && segment.part.status === 'pending') {
      return props.labels.pendingTool
        ? props.labels.pendingTool(segment.part.name)
        : `Waiting for ${segment.part.name}`
    }
    if (segment.kind === 'reasoning' && segment.step.status === 'active') {
      return segment.step.title || props.labels.working || 'Working'
    }
  }
  return props.labels.working || 'Working'
})

const headerLabel = computed(() => {
  if (props.streaming) return activeStepLabel.value
  if (elapsedText.value) {
    return props.labels.workedFor
      ? props.labels.workedFor(elapsedText.value)
      : `Worked for ${elapsedText.value}`
  }
  return props.labels.worked || 'Worked'
})

const hasErrorStep = computed(() =>
  props.segments.some((s) => s.kind === 'tool' && s.part.status === 'error'),
)

const digestText = computed(() => summarizeWorkingSegments(props.segments, props.labels))

// ---------------------------------------------------------------------------
// Per-tool labels & formatting
// ---------------------------------------------------------------------------

function toolStringProp(key: string, fallback: string): string {
  const val = props.toolCallProps?.[key]
  return typeof val === 'string' && val ? val : fallback
}

const labelPending = computed(() => toolStringProp('pendingLabel', 'Queued'))
const labelRunning = computed(() => toolStringProp('runningLabel', 'Running'))
const labelDone = computed(() => toolStringProp('doneLabel', 'Done'))
const labelError = computed(() => toolStringProp('errorLabel', 'Failed'))
const labelInput = computed(() => toolStringProp('inputLabel', 'Input'))
const labelEmptyResult = computed(() => toolStringProp('emptyResultLabel', 'No output'))

function toolStatusLabel(status: AiToolCallPart['status']): string {
  if (status === 'pending') return labelPending.value
  if (status === 'running') return labelRunning.value
  if (status === 'error') return labelError.value
  return labelDone.value
}

function toolDurationLabel(part: AiToolCallPart): string {
  if (part.status === 'running') {
    const start = toolStartedAt.get(part.id)
    if (start !== undefined) {
      return `${Math.max(0, (nowTick.value - start) / 1000).toFixed(1)}s`
    }
    return ''
  }
  if (typeof part.durationMs === 'number') {
    return formatWorkingDuration(part.durationMs)
  }
  return ''
}

const INPUT_PREVIEW_LINES = 4

function visibleInputOf(id: string, input: string): { text: string; hiddenLines: number } {
  const lines = input.split('\n')
  const hidden = Math.max(0, lines.length - INPUT_PREVIEW_LINES)
  if (hidden === 0 || expandedInputs.has(id)) {
    return { text: input, hiddenLines: hidden }
  }
  return { text: lines.slice(0, INPUT_PREVIEW_LINES).join('\n'), hiddenLines: hidden }
}

function linesToggleText(id: string, hiddenCount: number): string {
  const expanded = expandedInputs.has(id)
  const formatter = props.toolCallProps?.linesToggleFormatter
  if (typeof formatter === 'function') {
    return (formatter as (count: number, open: boolean) => string)(hiddenCount, expanded)
  }
  return expanded ? 'Show less' : `${hiddenCount} more lines`
}

// ---------------------------------------------------------------------------
// Bounded viewport auto-follow (locks immediately on user pointerdown/scroll)
// ---------------------------------------------------------------------------

let viewport: HTMLElement | null = null
let observedContentEl: Element | null = null
let contentObserver: ResizeObserver | null = null

function atViewportBottom(el: HTMLElement): boolean {
  return el.scrollHeight - el.scrollTop - el.clientHeight <= 8
}

function onViewportScroll(): void {
  if (!viewport || !open.value) return
  detached.value = !atViewportBottom(viewport)
}

function onPanelPointerDown(): void {
  detached.value = true
}

function followViewport(): void {
  const el = maskRef.value?.viewport
  if (el && open.value && props.streaming && !detached.value) {
    el.scrollTop = el.scrollHeight
  }
  maskRef.value?.refresh?.()
}

function bindViewport(): void {
  const next = maskRef.value?.viewport ?? null
  if (viewport === next) return
  viewport?.removeEventListener('scroll', onViewportScroll)
  viewport = next
  viewport?.addEventListener('scroll', onViewportScroll, { passive: true })
}

function observeContent(): void {
  const content = maskRef.value?.viewport?.firstElementChild ?? null
  if (content === observedContentEl) return
  contentObserver?.disconnect()
  contentObserver = null
  observedContentEl = content
  if (!content || typeof ResizeObserver === 'undefined') return
  contentObserver = new ResizeObserver(() => {
    followViewport()
  })
  contentObserver.observe(content)
}

watch(
  () => [props.segments, open.value],
  () => {
    void nextTick(followViewport)
  },
  { flush: 'post', deep: true },
)

watch(open, (isOpen) => {
  if (isOpen && props.streaming) {
    detached.value = false
    void nextTick(followViewport)
  }
})

onMounted(() => {
  if (typeof IntersectionObserver === 'function' && rootRef.value) {
    visibilityObserver = new IntersectionObserver((entries) => {
      const latest = entries[entries.length - 1]
      if (latest) {
        onScreen = latest.isIntersecting
        syncClock()
      }
    })
    visibilityObserver.observe(rootRef.value)
  }
  syncClock()
  bindViewport()
  observeContent()
  void nextTick(followViewport)
})

onUpdated(() => {
  bindViewport()
  observeContent()
  followViewport()
})

onBeforeUnmount(() => {
  stopClock()
  visibilityObserver?.disconnect()
  visibilityObserver = null
  viewport?.removeEventListener('scroll', onViewportScroll)
  viewport = null
  contentObserver?.disconnect()
  contentObserver = null
  observedContentEl = null
})
</script>

<template>
  <section
    ref="rootRef"
    class="tx-ai-working"
    :class="{ 'is-streaming': streaming, 'is-open': open, 'has-error': hasErrorStep }"
    data-tx-bounded-scroll="true"
  >
    <button
      type="button"
      class="tx-ai-working__header"
      :aria-expanded="open"
      :aria-controls="bodyId"
      @click="toggleHeader"
    >
      <span class="tx-ai-working__header-icon" aria-hidden="true">
        <TxSpinner v-if="streaming" :size="13" :stroke-width="1.6" />
        <TxIcon v-else name="check-circle" :size="13" />
      </span>
      <span class="tx-ai-working__header-label">{{ headerLabel }}</span>
      <span v-if="streaming && elapsedText" class="tx-ai-working__header-elapsed">{{ elapsedText }}</span>
      <span class="tx-ai-working__chevron" :class="{ 'is-open': open }" aria-hidden="true">
        <TxIcon name="chevron-down" :size="13" />
      </span>
    </button>

    <button
      v-if="!open && !streaming && digestText"
      type="button"
      class="tx-ai-working__digest"
      @click="toggleHeader"
    >
      <span class="tx-ai-working__digest-text">{{ digestText }}</span>
      <TxIcon class="tx-ai-working__digest-chevron" name="chevron-right" :size="12" />
    </button>

    <div
      :id="bodyId"
      class="tx-ai-working__collapse"
      :class="{ 'is-open': open }"
      :inert="open ? undefined : true"
    >
      <div class="tx-ai-working__collapse-inner">
        <TxEdgeFadeMask
          ref="maskRef"
          class="tx-ai-working__scroller"
          axis="vertical"
          :size="24"
          @pointerdown.passive="onPanelPointerDown"
        >
          <div class="tx-ai-working__list">
            <template v-for="segment in segments" :key="segment.id">
              <!-- Compact tool trace row -->
              <div
                v-if="segment.kind === 'tool'"
                class="tx-ai-working__entry tx-ai-working__entry--tool"
                :data-status="segment.part.status"
              >
                <button
                  type="button"
                  class="tx-ai-working__row"
                  :class="{ 'is-open': isRowOpen(segment.id) }"
                  :aria-expanded="isRowOpen(segment.id)"
                  @click="toggleRow(segment.id)"
                >
                  <span class="tx-ai-working__row-icon" aria-hidden="true">
                    <TxSpinner
                      v-if="segment.part.status === 'running'"
                      :size="12"
                      :stroke-width="1.6"
                    />
                    <TxIcon v-else-if="segment.part.status === 'pending'" name="clock" :size="12" />
                    <TxIcon v-else-if="segment.part.status === 'done'" name="check-circle" :size="12" />
                    <TxIcon v-else name="x-circle" :size="12" />
                  </span>
                  <span class="tx-ai-working__tool-name">{{ segment.part.name }}</span>
                  <span
                    v-if="formatToolCallHeadline(segment.part)"
                    class="tx-ai-working__tool-arg"
                  >{{ formatToolCallHeadline(segment.part) }}</span>
                  <span
                    v-if="segment.part.status === 'pending'"
                    class="tx-ai-working__row-badge is-pending"
                  >{{ labelPending }}</span>
                  <span
                    v-else-if="segment.part.status === 'error' && !isRowOpen(segment.id)"
                    class="tx-ai-working__row-badge is-error"
                  >{{ labelError }}</span>
                  <span
                    v-else-if="toolDurationLabel(segment.part)"
                    class="tx-ai-working__row-time"
                  >{{ toolDurationLabel(segment.part) }}</span>
                  <span
                    class="tx-ai-working__row-chevron"
                    :class="{ 'is-open': isRowOpen(segment.id) }"
                    aria-hidden="true"
                  >
                    <TxIcon name="chevron-right" :size="12" />
                  </span>
                </button>

                <!-- 1-2 line live output tail for slow in-flight tools -->
                <pre
                  v-if="segment.part.status === 'running' && !isRowOpen(segment.id) && formatLiveLogTail(segment.part.logs)"
                  class="tx-ai-working__tail"
                >{{ formatLiveLogTail(segment.part.logs) }}</pre>

                <!-- Lazy-mounted inline detail drawer with input & execution output -->
                <div v-if="isRowOpen(segment.id)" class="tx-ai-working__detail">
                  <div
                    v-if="segment.part.input"
                    class="tx-ai-working__detail-section"
                    role="group"
                    :aria-label="labelInput"
                  >
                    <pre class="tx-ai-working__pre">{{ visibleInputOf(segment.id, segment.part.input).text }}</pre>
                    <button
                      v-if="visibleInputOf(segment.id, segment.part.input).hiddenLines > 0"
                      type="button"
                      class="tx-ai-working__more-lines"
                      @click="toggleInput(segment.id)"
                    >
                      {{ linesToggleText(segment.id, visibleInputOf(segment.id, segment.part.input).hiddenLines) }}
                    </button>
                  </div>

                  <pre
                    v-if="(segment.part.status === 'running' || segment.part.status === 'pending') && segment.part.logs"
                    class="tx-ai-working__detail-logs"
                  >{{ segment.part.logs }}</pre>

                  <div
                    v-if="segment.part.status === 'done'"
                    class="tx-ai-working__detail-result"
                  >
                    <pre
                      v-if="formatToolCallOutput(segment.part.name, segment.part.output)"
                      class="tx-ai-working__pre"
                    >{{ formatToolCallOutput(segment.part.name, segment.part.output) }}</pre>
                    <span v-else class="tx-ai-working__empty">{{ labelEmptyResult }}</span>
                  </div>

                  <div
                    v-if="segment.part.status === 'error'"
                    class="tx-ai-working__detail-error"
                    role="alert"
                  >
                    <TxIcon name="x-circle" :size="12" />
                    <span>{{ segment.part.error || labelError }}</span>
                  </div>

                  <div class="tx-ai-working__detail-footer">
                    <span class="tx-ai-working__detail-status">
                      {{ toolStatusLabel(segment.part.status) }}
                    </span>
                  </div>
                </div>
              </div>

              <!-- Compact reasoning trace row -->
              <div
                v-else-if="segment.kind === 'reasoning'"
                class="tx-ai-working__entry tx-ai-working__entry--reasoning"
                :data-status="segment.step.status"
              >
                <button
                  type="button"
                  class="tx-ai-working__row"
                  :class="{ 'is-open': isRowOpen(segment.id) }"
                  :aria-expanded="isRowOpen(segment.id)"
                  @click="toggleRow(segment.id)"
                >
                  <span class="tx-ai-working__row-icon" aria-hidden="true">
                    <TxSpinner
                      v-if="segment.step.status === 'active'"
                      :size="12"
                      :stroke-width="1.6"
                    />
                    <TxIcon v-else name="lightbulb" :size="12" />
                  </span>
                  <span class="tx-ai-working__reasoning-title">{{ segment.step.title }}</span>
                  <span
                    class="tx-ai-working__row-chevron"
                    :class="{ 'is-open': isRowOpen(segment.id) }"
                    aria-hidden="true"
                  >
                    <TxIcon name="chevron-right" :size="12" />
                  </span>
                </button>

                <div v-if="isRowOpen(segment.id) && segment.step.body" class="tx-ai-working__reasoning-body">
                  {{ segment.step.body }}
                </div>
              </div>

              <!-- Intermediate preamble prose -->
              <div
                v-else-if="segment.kind === 'text'"
                class="tx-ai-working__entry tx-ai-working__entry--note"
              >
                <button
                  type="button"
                  class="tx-ai-working__note"
                  :class="{ 'is-expanded': expandedNotes.has(segment.id) }"
                  @click="toggleNote(segment.id)"
                >
                  {{ segment.text }}
                </button>
              </div>

              <!-- Mid-turn steer injection -->
              <div
                v-else-if="segment.kind === 'steer'"
                class="tx-ai-working__entry tx-ai-working__entry--steer"
                role="note"
              >
                <span class="tx-ai-working__steer-badge">{{ steerLabel }}</span>
                <span class="tx-ai-working__steer-text">{{ segment.text }}</span>
              </div>
            </template>
          </div>
        </TxEdgeFadeMask>
      </div>
    </div>
  </section>
</template>

<style scoped>
.tx-ai-working {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  color: var(--tx-text-color-secondary, #6b7280);
  font-size: 13px;
}

.tx-ai-working__header {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 7px;
  max-width: 100%;
  padding: 4px 8px 4px 4px;
  margin-left: -4px;
  border: none;
  border-radius: 8px;
  background: transparent;
  color: var(--tx-text-color-secondary, #6b7280);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
}

.tx-ai-working__header:hover {
  background: var(--tx-fill-color-light, rgba(128, 128, 128, 0.08));
  color: var(--tx-text-color-primary, #111827);
}

.tx-ai-working__header:focus-visible {
  outline: 2px solid var(--tx-color-primary, #409eff);
  outline-offset: 2px;
}

.tx-ai-working__header-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--tx-text-color-secondary, #6b7280);
}

.tx-ai-working.is-streaming .tx-ai-working__header-icon {
  color: var(--tx-color-primary, #409eff);
}

.tx-ai-working__header-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tx-ai-working.is-streaming .tx-ai-working__header-label {
  background: linear-gradient(
    90deg,
    var(--tx-text-color-secondary, #6b7280) 30%,
    var(--tx-text-color-primary, #111827) 50%,
    var(--tx-text-color-secondary, #6b7280) 70%
  );
  background-clip: text;
  background-size: 200% 100%;
  color: transparent;
  animation: tx-ai-working-shimmer 1.8s linear infinite;
}

.tx-ai-working__header-elapsed {
  flex: none;
  color: var(--tx-text-color-secondary, #6b7280);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.tx-ai-working__chevron {
  display: inline-flex;
  flex: none;
  color: var(--tx-text-color-secondary, #6b7280);
  transition: transform 0.2s cubic-bezier(0.4, 0, 0.2, 1);
}

.tx-ai-working__chevron.is-open {
  transform: rotate(180deg);
}

.tx-ai-working__digest {
  display: inline-flex;
  align-items: center;
  align-self: flex-start;
  gap: 5px;
  max-width: 100%;
  margin: 2px 0 0 18px;
  padding: 2px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--tx-text-color-secondary, #6b7280);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.45;
  cursor: pointer;
}

.tx-ai-working__digest:hover {
  background: var(--tx-fill-color-light, rgba(128, 128, 128, 0.08));
  color: var(--tx-text-color-primary, #111827);
}

.tx-ai-working__digest-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tx-ai-working__digest-chevron {
  flex: none;
  opacity: 0.7;
}

.tx-ai-working__collapse {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 0.22s cubic-bezier(0.4, 0, 0.2, 1);
}

.tx-ai-working__collapse.is-open {
  grid-template-rows: 1fr;
}

.tx-ai-working__collapse-inner {
  min-height: 0;
  overflow: hidden;
}

.tx-ai-working__scroller {
  max-height: var(--tx-ai-working-max-height, 296px);
  margin-top: 4px;
}

.tx-ai-working__list {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 4px 2px 6px 15px;
}

.tx-ai-working__list::before {
  content: '';
  position: absolute;
  top: 4px;
  bottom: 8px;
  left: 5px;
  width: 1px;
  background: var(--tx-border-color-lighter, #e5e7eb);
}

.tx-ai-working__entry {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.tx-ai-working__row {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-height: 28px;
  padding: 3px 8px;
  border: none;
  border-radius: 7px;
  background: transparent;
  color: var(--tx-text-color-secondary, #6b7280);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.4;
  text-align: left;
  cursor: pointer;
}

.tx-ai-working__row:hover {
  background: var(--tx-fill-color-light, rgba(128, 128, 128, 0.08));
  color: var(--tx-text-color-primary, #111827);
}

.tx-ai-working__row:focus-visible {
  outline: 2px solid var(--tx-color-primary, #409eff);
  outline-offset: -2px;
}

.tx-ai-working__row-icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--tx-text-color-secondary, #6b7280);
}

.tx-ai-working__entry[data-status='running'] .tx-ai-working__row-icon,
.tx-ai-working__entry[data-status='active'] .tx-ai-working__row-icon {
  color: var(--tx-color-primary, #409eff);
}

.tx-ai-working__entry[data-status='error'] .tx-ai-working__row-icon {
  color: var(--tx-color-danger, #f56c6c);
}

.tx-ai-working__tool-name {
  flex: none;
  color: var(--tx-text-color-primary, #111827);
  font-weight: 500;
}

.tx-ai-working__tool-arg,
.tx-ai-working__reasoning-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.tx-ai-working__row-time {
  flex: none;
  color: var(--tx-text-color-secondary, #6b7280);
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
}

.tx-ai-working__row-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.4;
}

.tx-ai-working__row-badge.is-pending {
  background: color-mix(in srgb, var(--tx-text-color-secondary, #6b7280) 12%, transparent);
  color: var(--tx-text-color-secondary, #6b7280);
}

.tx-ai-working__row-badge.is-error {
  background: color-mix(in srgb, var(--tx-color-danger, #f56c6c) 12%, transparent);
  color: var(--tx-color-danger, #f56c6c);
}

.tx-ai-working__row-chevron {
  display: inline-flex;
  flex: none;
  opacity: 0.65;
  transition: transform 0.18s cubic-bezier(0.4, 0, 0.2, 1);
}

.tx-ai-working__row-chevron.is-open {
  transform: rotate(90deg);
}

.tx-ai-working__tail {
  margin: 2px 8px 4px 26px;
  padding: 5px 8px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--tx-fill-color, #f0f2f5) 60%, transparent);
  color: var(--tx-text-color-secondary, #6b7280);
  font-family: var(--tx-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11.5px;
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  overflow: hidden;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.tx-ai-working__detail {
  margin: 4px 4px 6px 24px;
  border-radius: 10px;
  box-shadow: inset 0 0 0 1px var(--tx-border-color-lighter, #e5e7eb);
  background: color-mix(in srgb, var(--tx-fill-color, #f0f2f5) 45%, transparent);
  overflow: hidden;
}

.tx-ai-working__detail > * + * {
  border-top: 1px solid var(--tx-border-color-lighter, #e5e7eb);
}

.tx-ai-working__detail-section,
.tx-ai-working__detail-result {
  padding: 8px 10px;
}

.tx-ai-working__detail-result {
  max-height: 200px;
  overflow: auto;
  overscroll-behavior: contain;
}

.tx-ai-working__pre {
  margin: 0;
  color: var(--tx-text-color-primary, #111827);
  font-family: var(--tx-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}

.tx-ai-working__more-lines {
  margin-top: 4px;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--tx-text-color-secondary, #6b7280);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}

.tx-ai-working__more-lines:hover {
  color: var(--tx-text-color-primary, #111827);
}

.tx-ai-working__detail-logs {
  margin: 0;
  padding: 8px 10px;
  max-height: 180px;
  overflow: auto;
  overscroll-behavior: contain;
  background: color-mix(in srgb, var(--tx-fill-color-darker, #1e2025) 14%, transparent);
  color: var(--tx-text-color-primary, #111827);
  font-family: var(--tx-font-family-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: 11.5px;
  line-height: 1.5;
  white-space: pre-wrap;
  word-break: break-word;
}

.tx-ai-working__detail-error {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  padding: 8px 10px;
  background: color-mix(in srgb, var(--tx-color-danger, #f56c6c) 8%, transparent);
  color: var(--tx-color-danger, #f56c6c);
  font-size: 12px;
  line-height: 1.45;
  word-break: break-word;
}

.tx-ai-working__empty {
  color: var(--tx-text-color-secondary, #6b7280);
  font-size: 11.5px;
  font-style: italic;
}

.tx-ai-working__detail-footer {
  display: flex;
  align-items: center;
  padding: 5px 10px;
  font-size: 11.5px;
  color: var(--tx-text-color-secondary, #6b7280);
}

.tx-ai-working__entry[data-status='running'] .tx-ai-working__detail-status {
  color: var(--tx-color-primary, #409eff);
}

.tx-ai-working__entry[data-status='error'] .tx-ai-working__detail-status {
  color: var(--tx-color-danger, #f56c6c);
}

.tx-ai-working__reasoning-body {
  margin: 2px 8px 6px 26px;
  padding: 6px 10px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--tx-fill-color, #f0f2f5) 40%, transparent);
  color: var(--tx-text-color-secondary, #6b7280);
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
  max-height: 180px;
  overflow: auto;
  overscroll-behavior: contain;
}

.tx-ai-working__note {
  display: -webkit-box;
  width: 100%;
  padding: 3px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--tx-text-color-secondary, #6b7280);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.5;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  word-break: break-word;
}

.tx-ai-working__note:hover {
  background: var(--tx-fill-color-light, rgba(128, 128, 128, 0.06));
}

.tx-ai-working__note.is-expanded {
  display: block;
  -webkit-line-clamp: unset;
  white-space: pre-wrap;
}

.tx-ai-working__entry--steer {
  flex-direction: row;
  align-items: baseline;
  gap: 6px;
  padding: 4px 8px;
  font-size: 12px;
}

.tx-ai-working__steer-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--tx-color-primary, #3b82f6) 14%, transparent);
  color: var(--tx-color-primary, #3b82f6);
  font-size: 11px;
  font-weight: 500;
}

.tx-ai-working__steer-text {
  min-width: 0;
  color: var(--tx-text-color-primary, #111827);
  white-space: pre-wrap;
  word-break: break-word;
}

@keyframes tx-ai-working-shimmer {
  from {
    background-position: 200% 0;
  }
  to {
    background-position: -100% 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .tx-ai-working__collapse,
  .tx-ai-working__chevron,
  .tx-ai-working__row-chevron {
    transition: none;
  }

  .tx-ai-working.is-streaming .tx-ai-working__header-label {
    animation: none;
    background: none;
    color: var(--tx-text-color-primary, #111827);
  }
}
</style>
