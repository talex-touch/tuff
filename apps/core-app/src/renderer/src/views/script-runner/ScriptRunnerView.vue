<script setup lang="ts">
import type {
  ScriptOutputChunk,
  ScriptOutputStream,
  ScriptRunSnapshot
} from '../../../../shared/events/script-runner'
import { TxButton } from '@talex-touch/tuffex/button'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  scriptRunnerCancelEvent,
  scriptRunnerChunkEvent,
  scriptRunnerCloseWindowEvent,
  scriptRunnerGetRunEvent,
  scriptRunnerStateEvent
} from '../../../../shared/events/script-runner'
import {
  formatElapsedDuration,
  parseAnsiSegments,
  stripAnsi,
  type AnsiSegment,
  type AnsiStyleState
} from './ansi-parser'

interface RenderedChunkEntry {
  readonly seq: number
  readonly stream: ScriptOutputStream
  readonly segments: readonly AnsiSegment[]
}

const { t } = useI18n()
const transport = useTuffTransport()

const currentRun = ref<ScriptRunSnapshot | null>(null)
const renderedChunks = ref<RenderedChunkEntry[]>([])
const liveElapsedMs = ref(0)
const autoScroll = ref(true)
const copied = ref(false)
const cancelling = ref(false)
const viewportRef = ref<HTMLElement | null>(null)

let stdoutAnsiState: AnsiStyleState = {}
let stderrAnsiState: AnsiStyleState = {}
let timerHandle: ReturnType<typeof setInterval> | null = null
let copiedTimer: ReturnType<typeof setTimeout> | null = null
const disposers: Array<() => void> = []

const isRunning = computed(() => currentRun.value?.status === 'running')

const elapsedLabel = computed(() => {
  if (!currentRun.value) return '0ms'
  const ms = isRunning.value ? liveElapsedMs.value : currentRun.value.elapsedMs
  return formatElapsedDuration(ms)
})

const statusLabel = computed(() => {
  const status = currentRun.value?.status
  switch (status) {
    case 'running':
      return t('scriptRunner.status.running')
    case 'succeeded':
      return t('scriptRunner.status.succeeded')
    case 'failed':
      return t('scriptRunner.status.failed')
    case 'cancelled':
      return t('scriptRunner.status.cancelled')
    case 'timed_out':
      return t('scriptRunner.status.timedOut')
    default:
      return t('scriptRunner.status.idle')
  }
})

const exitSummary = computed(() => {
  const run = currentRun.value
  if (!run) return t('scriptRunner.summary.empty')
  if (run.status === 'running') {
    return t('scriptRunner.summary.running')
  }
  if (run.status === 'cancelled') {
    return t('scriptRunner.summary.cancelled', { duration: formatElapsedDuration(run.elapsedMs) })
  }
  if (run.status === 'timed_out') {
    return t('scriptRunner.summary.timedOut', { duration: formatElapsedDuration(run.elapsedMs) })
  }
  return t('scriptRunner.summary.exited', {
    code: run.exitCode ?? -1,
    duration: formatElapsedDuration(run.elapsedMs)
  })
})

const progressBarStyle = computed<Record<string, string>>(() => {
  const pct = currentRun.value?.progressPercent
  const style: Record<string, string> = {}
  if (typeof pct === 'number' && Number.isFinite(pct)) {
    style.width = `${Math.min(100, Math.max(0, pct))}%`
  }
  return style
})

function segmentStyle(seg: AnsiSegment): Record<string, string> {
  const style: Record<string, string> = {}
  if (seg.fg) style.color = seg.fg
  if (seg.bg) style.backgroundColor = seg.bg
  if (seg.bold) style.fontWeight = '600'
  if (seg.dim) style.opacity = '0.72'
  if (seg.italic) style.fontStyle = 'italic'
  if (seg.underline) style.textDecoration = 'underline'
  return style
}

function stopElapsedTimer(): void {
  if (timerHandle !== null) {
    clearInterval(timerHandle)
    timerHandle = null
  }
}

function syncElapsedTimer(): void {
  stopElapsedTimer()
  const run = currentRun.value
  if (!run) {
    liveElapsedMs.value = 0
    return
  }
  if (run.status !== 'running') {
    liveElapsedMs.value = run.elapsedMs
    return
  }
  liveElapsedMs.value = Math.max(0, Date.now() - run.startedAt)
  if (document.visibilityState !== 'visible') {
    return
  }
  timerHandle = setInterval(() => {
    if (!currentRun.value || currentRun.value.status !== 'running') {
      stopElapsedTimer()
      return
    }
    liveElapsedMs.value = Math.max(0, Date.now() - currentRun.value.startedAt)
  }, 100)
}

function scrollToBottom(): void {
  const el = viewportRef.value
  if (!el) return
  el.scrollTop = el.scrollHeight
}

function appendParsedChunk(chunk: ScriptOutputChunk): void {
  const prevState = chunk.stream === 'stderr' ? stderrAnsiState : stdoutAnsiState
  const { segments, endState } = parseAnsiSegments(chunk.text, prevState)
  if (chunk.stream === 'stderr') {
    stderrAnsiState = endState
  } else {
    stdoutAnsiState = endState
  }
  renderedChunks.value.push({
    seq: chunk.seq,
    stream: chunk.stream,
    segments
  })
  if (renderedChunks.value.length > 2_000) {
    renderedChunks.value.splice(0, renderedChunks.value.length - 2_000)
  }
  if (autoScroll.value) {
    void nextTick(scrollToBottom)
  }
}

function hydrateSnapshot(snapshot: ScriptRunSnapshot | null): void {
  currentRun.value = snapshot
  cancelling.value = false
  stdoutAnsiState = {}
  stderrAnsiState = {}
  renderedChunks.value = []

  if (snapshot) {
    for (const chunk of snapshot.chunks) {
      appendParsedChunk(chunk)
    }
  }
  syncElapsedTimer()
}

function handleScroll(): void {
  const el = viewportRef.value
  if (!el) return
  const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
  autoScroll.value = distanceFromBottom <= 24
}

async function handleCancel(): Promise<void> {
  const run = currentRun.value
  if (!run || run.status !== 'running' || cancelling.value) return
  cancelling.value = true
  try {
    await transport.send(scriptRunnerCancelEvent, { runId: run.runId })
  } catch {
    cancelling.value = false
  }
}

async function handleCopyOutput(): Promise<void> {
  const plain = renderedChunks.value
    .map((entry) => entry.segments.map((seg) => seg.text).join(''))
    .join('')
  const cleanText = stripAnsi(plain)
  if (!cleanText || typeof navigator?.clipboard?.writeText !== 'function') return
  try {
    await navigator.clipboard.writeText(cleanText)
    copied.value = true
    if (copiedTimer !== null) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      copied.value = false
      copiedTimer = null
    }, 1_500)
  } catch {
    // Ignore clipboard rejection in restricted contexts.
  }
}

function handleClose(): void {
  void transport.send(scriptRunnerCloseWindowEvent, undefined).catch(() => undefined)
}

function handleVisibilityChange(): void {
  syncElapsedTimer()
}

watch(
  () => currentRun.value?.status,
  () => {
    syncElapsedTimer()
  }
)

onMounted(async () => {
  document.addEventListener('visibilitychange', handleVisibilityChange)

  disposers.push(
    transport.on(scriptRunnerStateEvent, (snapshot) => {
      if (!currentRun.value || currentRun.value.runId !== snapshot.runId) {
        hydrateSnapshot(snapshot)
      } else {
        currentRun.value = snapshot
        if (snapshot.status !== 'running') {
          cancelling.value = false
        }
        syncElapsedTimer()
      }
    }),
    transport.on(scriptRunnerChunkEvent, (chunk) => {
      if (!currentRun.value || currentRun.value.runId !== chunk.runId) {
        void transport
          .send(scriptRunnerGetRunEvent, { runId: chunk.runId })
          .then((snapshot) => hydrateSnapshot(snapshot))
          .catch(() => undefined)
        return
      }
      if (renderedChunks.value.some((entry) => entry.seq === chunk.seq)) return
      appendParsedChunk(chunk)
    })
  )

  try {
    const latest = await transport.send(scriptRunnerGetRunEvent, undefined)
    hydrateSnapshot(latest)
  } catch {
    hydrateSnapshot(null)
  }
})

onBeforeUnmount(() => {
  stopElapsedTimer()
  if (copiedTimer !== null) {
    clearTimeout(copiedTimer)
    copiedTimer = null
  }
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  for (const dispose of disposers.splice(0)) {
    dispose()
  }
})
</script>

<template>
  <section class="ScriptRunner" :aria-label="t('scriptRunner.title')">
    <header class="ScriptRunner-Header">
      <div class="ScriptRunner-TitleGroup">
        <span class="ScriptRunner-StatusDot" :data-status="currentRun?.status ?? 'idle'" />
        <h1 class="ScriptRunner-Title">
          {{ currentRun?.title || t('scriptRunner.title') }}
        </h1>
        <span v-if="currentRun?.workspaceName" class="ScriptRunner-Workspace">
          {{ currentRun.workspaceName }}
        </span>
      </div>

      <div class="ScriptRunner-Controls">
        <span class="ScriptRunner-Timer" :aria-label="t('scriptRunner.elapsed')">
          {{ elapsedLabel }}
        </span>
        <span class="ScriptRunner-Badge" :data-status="currentRun?.status ?? 'idle'">
          {{ statusLabel }}
        </span>
        <TxButton
          v-if="isRunning"
          size="sm"
          variant="danger"
          :disabled="cancelling"
          @click="handleCancel"
        >
          {{ cancelling ? t('scriptRunner.actions.cancelling') : t('scriptRunner.actions.cancel') }}
        </TxButton>
        <TxButton size="sm" variant="ghost" @click="handleCopyOutput">
          {{ copied ? t('scriptRunner.actions.copied') : t('scriptRunner.actions.copy') }}
        </TxButton>
        <TxButton
          size="sm"
          variant="ghost"
          :aria-label="t('scriptRunner.actions.close')"
          @click="handleClose"
        >
          <span class="i-ri-close-line" aria-hidden="true" />
        </TxButton>
      </div>
    </header>

    <div
      class="ScriptRunner-ProgressTrack"
      role="progressbar"
      :aria-valuenow="currentRun?.progressPercent ?? undefined"
      aria-valuemin="0"
      aria-valuemax="100"
      :data-status="currentRun?.status ?? 'idle'"
    >
      <div
        class="ScriptRunner-ProgressFill"
        :class="{ 'is-indeterminate': isRunning && currentRun?.progressPercent === null }"
        :style="progressBarStyle"
      />
    </div>

    <div v-if="currentRun?.truncated" class="ScriptRunner-Notice" role="status">
      {{ t('scriptRunner.truncatedNotice') }}
    </div>

    <div ref="viewportRef" class="ScriptRunner-Viewport" @scroll="handleScroll">
      <pre v-if="renderedChunks.length > 0" class="ScriptRunner-Output"><template
        v-for="entry in renderedChunks"
        :key="entry.seq"
      ><span class="ScriptRunner-Chunk" :data-stream="entry.stream"><span
        v-for="(seg, segIdx) in entry.segments"
        :key="segIdx"
        :style="segmentStyle(seg)"
      >{{ seg.text }}</span></span></template></pre>

      <p v-else class="ScriptRunner-Empty">
        {{ isRunning ? t('scriptRunner.waitingOutput') : t('scriptRunner.noOutput') }}
      </p>
    </div>

    <footer class="ScriptRunner-Footer">
      <span class="ScriptRunner-Summary">{{ exitSummary }}</span>
      <TxButton
        v-if="!autoScroll"
        size="sm"
        variant="ghost"
        @click="
          autoScroll = true
          scrollToBottom()
        "
      >
        {{ t('scriptRunner.actions.jumpBottom') }}
      </TxButton>
    </footer>
  </section>
</template>

<style scoped lang="scss">
.ScriptRunner {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  background: var(--tx-bg-color, #111318);
  color: var(--tx-text-color-primary, #e2e8f0);
  font-size: 13px;
}

.ScriptRunner-Header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px 10px 76px;
  border-bottom: 1px solid var(--tx-border-color-lighter, rgba(255, 255, 255, 0.08));
  -webkit-app-region: drag;
}

.ScriptRunner-TitleGroup,
.ScriptRunner-Controls {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  -webkit-app-region: no-drag;
}

.ScriptRunner-StatusDot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--tx-text-color-secondary, #64748b);
  flex: 0 0 auto;

  &[data-status='running'] {
    background: var(--tx-color-primary, #60a5fa);
  }

  &[data-status='succeeded'] {
    background: var(--tx-color-success, #4ade80);
  }

  &[data-status='failed'],
  &[data-status='timed_out'] {
    background: var(--tx-color-danger, #f87171);
  }

  &[data-status='cancelled'] {
    background: var(--tx-color-warning, #fbbf24);
  }
}

.ScriptRunner-Title {
  margin: 0;
  font-size: 13px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ScriptRunner-Workspace {
  padding: 2px 6px;
  border-radius: 4px;
  font-size: 12px;
  background: var(--tx-fill-color, rgba(255, 255, 255, 0.08));
  color: var(--tx-text-color-secondary, #94a3b8);
}

.ScriptRunner-Timer {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12px;
  color: var(--tx-text-color-secondary, #94a3b8);
}

.ScriptRunner-Badge {
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--tx-fill-color, rgba(255, 255, 255, 0.08));

  &[data-status='succeeded'] {
    color: var(--tx-color-success, #4ade80);
  }

  &[data-status='failed'],
  &[data-status='timed_out'] {
    color: var(--tx-color-danger, #f87171);
  }

  &[data-status='cancelled'] {
    color: var(--tx-color-warning, #fbbf24);
  }
}

.ScriptRunner-ProgressTrack {
  position: relative;
  height: 3px;
  width: 100%;
  overflow: hidden;
  background: var(--tx-fill-color-lighter, rgba(255, 255, 255, 0.06));
}

.ScriptRunner-ProgressFill {
  height: 100%;
  width: 0%;
  background: var(--tx-color-primary, #60a5fa);
  transition: width 120ms linear;

  .ScriptRunner-ProgressTrack[data-status='succeeded'] & {
    width: 100%;
    background: var(--tx-color-success, #4ade80);
  }

  .ScriptRunner-ProgressTrack[data-status='failed'] &,
  .ScriptRunner-ProgressTrack[data-status='timed_out'] & {
    width: 100%;
    background: var(--tx-color-danger, #f87171);
  }

  .ScriptRunner-ProgressTrack[data-status='cancelled'] & {
    width: 100%;
    background: var(--tx-color-warning, #fbbf24);
  }

  &.is-indeterminate {
    width: 35%;
    animation: scriptRunnerSlide 1.2s ease-in-out infinite;
  }
}

@keyframes scriptRunnerSlide {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(320%);
  }
}

.ScriptRunner-Notice {
  padding: 6px 12px;
  font-size: 12px;
  color: var(--tx-color-warning, #fbbf24);
  background: var(--tx-color-warning-light-9, rgba(251, 191, 36, 0.1));
}

.ScriptRunner-Viewport {
  flex: 1 1 auto;
  min-height: 0;
  overflow: auto;
  padding: 12px 14px;
  background: #0b0e14;
}

.ScriptRunner-Output {
  margin: 0;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.55;
  white-space: pre-wrap;
  word-break: break-word;
}

.ScriptRunner-Chunk[data-stream='stderr'] {
  color: #fca5a5;
}

.ScriptRunner-Empty {
  margin: 0;
  color: var(--tx-text-color-secondary, #94a3b8);
  font-size: 12.5px;
}

.ScriptRunner-Footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-top: 1px solid var(--tx-border-color-lighter, rgba(255, 255, 255, 0.08));
}

.ScriptRunner-Summary {
  font-size: 12px;
  color: var(--tx-text-color-secondary, #94a3b8);
}
</style>
