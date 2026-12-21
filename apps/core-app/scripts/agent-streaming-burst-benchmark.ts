#!/usr/bin/env tsx
/**
 * Zero-token streaming burst benchmark (Layer 2 / T3 `report:client` style).
 *
 * Drives Tuff's REAL streaming pipeline with deterministic synthetic bursts - no model, no
 * network, no tokens spent:
 *
 *   raw text/thinking deltas
 *     -> `AiStreamFrameCoalescer` (pi-agent-runtime-host frame coalescing)
 *     -> `WorkspaceMessageAssembler` (main's canonical turn projection, incl. tool-call parts)
 *     -> `toWireMessageUpdate` + `mergeMessageUpdates` on a 16 ms wire window (workspace-runner)
 *     -> JSON serialization of every IPC frame + renderer-side `applyMessageUpdate`
 *     -> batched persistence of `snapshot()` into a real migrated temporary libSQL database every
 *        `PERSIST_INTERVAL_MS = 250` per stream, through one serial write lane (scheduleDbWrite)
 *
 * Scenarios run 1, 4 and 8 concurrent streams. Each stream mixes thinking bursts, prose, large
 * Markdown code blocks, unified diffs and tool calls. Invariants prove nothing was lost on the
 * way: the assembled content, the renderer row rebuilt from wire frames, and the persisted row
 * all equal the exact concatenation of the generated text deltas.
 *
 * Usage (from apps/core-app):
 *   nice -n 10 pnpm exec tsx scripts/agent-streaming-burst-benchmark.ts --scale quick \
 *     --out /tmp/streaming.json --markdown-out /tmp/streaming.md [--compare baseline.json]
 */

import type { IntelligencePartEvent } from '@talex-touch/utils/types/intelligence'
import type {
  MessageUpdateEvent,
  UiMessage
} from '../../../packages/pi-desktop-reuse/src/types/message-stream'
import type { StoredConversationMessage } from '../src/main/modules/conversation/conversation-store'
import type { BenchScale, BenchScenarioResult } from './agent-bench-shared'
import { Buffer } from 'node:buffer'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import {
  createReport,
  createRng,
  createSerialWriteLane,
  createTempBenchDb,
  emitReport,
  flattenMetrics,
  installMainProcessBoundaryStubs,
  isEntrypoint,
  maybeGc,
  mib,
  parseCommonArgs,
  randomInt,
  readFlag,
  readNumberFlag,
  round,
  runCli,
  safeRatio,
  sampleMemory,
  sleep,
  startEventLoopMonitor,
  summarize
} from './agent-bench-shared'

export const PERSIST_INTERVAL_MS = 250

// ---------------------------------------------------------------------------------------------
// Deterministic workload
// ---------------------------------------------------------------------------------------------

export type StreamWorkloadEvent =
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string }
  /**
   * One host runtime event (`message_end`, `tool_execution_start|update|end`) carrying the part
   * events `WorkspaceRunner.onAgentEvent` applies for it; each is followed by a snapshot frame and
   * a persist attempt (forced for `message_end` / `tool_execution_end`, as in the runner).
   */
  | { type: 'part'; events: IntelligencePartEvent[]; forcePersist: boolean }
  | { type: 'yield' }

export interface StreamWorkload {
  events: StreamWorkloadEvent[]
  expectedText: string
  expectedThinking: string
  textDeltas: number
  thinkingDeltas: number
  rawDeltaBytes: number
  toolCalls: number
}

export interface WorkloadShape {
  /** Number of thinking -> prose -> code -> diff -> tool rounds per stream. */
  rounds: number
  /** Deltas emitted back-to-back before the producer yields to the event loop. */
  burstSize: number
}

export const SCALE_SHAPES: Record<BenchScale, WorkloadShape> = {
  quick: { rounds: 4, burstSize: 24 },
  full: { rounds: 24, burstSize: 32 }
}

const WORDS = [
  'stream',
  'coalesce',
  'frame',
  'assembler',
  'delta',
  'wire',
  'renderer',
  'persist',
  'snapshot',
  'libsql',
  'tool',
  'reasoning',
  'budget',
  'latency',
  'session',
  'worker',
  'markdown',
  'diff',
  'harness',
  'bounded'
]

const CODE_LINES = [
  'export function mergeFrames(frames: readonly string[]): string {',
  '  let total = 0',
  '  for (const frame of frames) total += frame.length',
  '  return frames.join("") // bounded by the ring capacity',
  '}',
  'const coalescer = new AiStreamFrameCoalescer(emit, { intervalMs: 20 })',
  'for await (const chunk of provider.stream(request)) coalescer.push("text_delta", chunk)',
  'if (buffered >= MAX_BUFFERED_CHARS) flush()',
  '  // 中文注释: 多字节字符也必须完整保留 ✅'
]

/** Splits `text` into deltas of `[min, max]` UTF-16 units without ever splitting a surrogate pair. */
function chunkText(text: string, rng: () => number, min: number, max: number): string[] {
  const chunks: string[] = []
  let index = 0
  while (index < text.length) {
    let end = Math.min(text.length, index + randomInt(rng, min, max))
    const code = text.charCodeAt(end - 1)
    if (end < text.length && code >= 0xd800 && code <= 0xdbff) end += 1
    chunks.push(text.slice(index, end))
    index = end
  }
  return chunks
}

function prose(rng: () => number, words: number): string {
  const out: string[] = []
  for (let index = 0; index < words; index += 1) {
    out.push(WORDS[randomInt(rng, 0, WORDS.length - 1)]!)
    if (index % 13 === 12) out.push('\n\n')
  }
  return `${out.join(' ')}. `
}

/**
 * Builds the deterministic event script for one stream. Same `(seed, shape)` -> byte-identical
 * workload, so raw delta counts are reproducible across runs and machines.
 */
export function planStreamWorkload(seed: number, shape: WorkloadShape): StreamWorkload {
  const rng = createRng(seed)
  const events: StreamWorkloadEvent[] = []
  let expectedText = ''
  let expectedThinking = ''
  let textDeltas = 0
  let thinkingDeltas = 0
  let rawDeltaBytes = 0
  let toolCalls = 0
  let sinceYield = 0

  const pushDelta = (type: 'text' | 'thinking', delta: string): void => {
    events.push({ type, delta })
    rawDeltaBytes += Buffer.byteLength(delta, 'utf8')
    if (type === 'text') {
      expectedText += delta
      textDeltas += 1
    } else {
      expectedThinking += delta
      thinkingDeltas += 1
    }
    sinceYield += 1
    if (sinceYield >= shape.burstSize) {
      events.push({ type: 'yield' })
      sinceYield = 0
    }
  }

  for (let round = 0; round < shape.rounds; round += 1) {
    // Thinking burst (small token-sized deltas, kept < 8 KiB per span so snapshots stay exact).
    for (const delta of chunkText(prose(rng, randomInt(rng, 40, 90)), rng, 2, 10)) {
      pushDelta('thinking', delta)
    }
    // Prose answer.
    for (const delta of chunkText(prose(rng, randomInt(rng, 60, 140)), rng, 3, 14)) {
      pushDelta('text', delta)
    }
    // Large Markdown code block.
    const codeLines: string[] = ['\n```ts\n']
    const lineCount = randomInt(rng, 30, 70)
    for (let line = 0; line < lineCount; line += 1) {
      codeLines.push(`${CODE_LINES[randomInt(rng, 0, CODE_LINES.length - 1)]}\n`)
    }
    codeLines.push('```\n')
    for (const delta of chunkText(codeLines.join(''), rng, 20, 80)) pushDelta('text', delta)
    // Unified diff block, streamed roughly line-by-line.
    const diff: string[] = ['\n```diff\n', '--- a/src/stream.ts\n', '+++ b/src/stream.ts\n']
    const hunks = randomInt(rng, 2, 5)
    for (let hunk = 0; hunk < hunks; hunk += 1) {
      diff.push(`@@ -${hunk * 10 + 1},6 +${hunk * 10 + 1},7 @@\n`)
      for (let line = 0; line < 6; line += 1) {
        const sign = line % 3 === 0 ? '-' : line % 3 === 1 ? '+' : ' '
        diff.push(`${sign} ${prose(rng, randomInt(rng, 3, 8)).trim()}\n`)
      }
    }
    diff.push('```\n')
    for (const delta of diff) pushDelta('text', delta)
    // Agent tool round, shaped like the pi runtime events the runner consumes:
    // message_end(toolUse) -> tool_execution_start -> 2x tool_execution_update -> tool_execution_end.
    const callId = `call-${seed}-${round}`
    const name = round % 2 === 0 ? 'read_file' : 'run_command'
    const input = { path: `src/module-${round}.ts`, startLine: 1, endLine: randomInt(rng, 40, 400) }
    events.push({ type: 'part', events: [{ kind: 'message-commit' }], forcePersist: true })
    events.push({
      type: 'part',
      events: [
        { kind: 'tool-start', callId, name },
        { kind: 'tool-input-end', callId, input }
      ],
      forcePersist: false
    })
    events.push({ type: 'yield' })
    let partial = ''
    for (let update = 0; update < 2; update += 1) {
      partial += `chunk-${update}:${'x'.repeat(randomInt(rng, 128, 512))}\n`
      events.push({
        type: 'part',
        events: [{ kind: 'tool-output-delta', callId, output: partial }],
        forcePersist: false
      })
      events.push({ type: 'yield' })
    }
    events.push({
      type: 'part',
      events: [
        {
          kind: 'tool-result',
          callId,
          name,
          output: `ok:${'x'.repeat(randomInt(rng, 256, 2048))}`,
          isError: false
        }
      ],
      forcePersist: true
    })
    toolCalls += 1
    sinceYield = 0
  }
  return {
    events,
    expectedText,
    expectedThinking,
    textDeltas,
    thinkingDeltas,
    rawDeltaBytes,
    toolCalls
  }
}

// ---------------------------------------------------------------------------------------------
// Pipeline
// ---------------------------------------------------------------------------------------------

export interface StreamingScenarioOptions {
  streams: number
  shape: WorkloadShape
  seed?: number
  burstGapMs?: number
  coalesceIntervalMs?: number
  persistIntervalMs?: number
}

export interface StreamingScenarioResult extends BenchScenarioResult {
  /** Raw counters kept for tests (not serialized separately). */
  counters: {
    rawDeltas: number
    emittedFrames: number
    wireMessages: number
    persistWrites: number
  }
}

interface RealStreamingModules {
  AiStreamFrameCoalescer: typeof import('../src/main/modules/ai/ai-stream-coalescer').AiStreamFrameCoalescer
  WorkspaceMessageAssembler: typeof import('../src/main/modules/conversation/workspace-message-assembler').WorkspaceMessageAssembler
  stream: typeof import('../../../packages/pi-desktop-reuse/src/message-stream')
}

async function loadRealModules(): Promise<RealStreamingModules> {
  installMainProcessBoundaryStubs()
  const [coalescer, assembler, stream] = await Promise.all([
    import('../src/main/modules/ai/ai-stream-coalescer'),
    import('../src/main/modules/conversation/workspace-message-assembler'),
    import('../../../packages/pi-desktop-reuse/src/message-stream')
  ])
  return {
    AiStreamFrameCoalescer: coalescer.AiStreamFrameCoalescer,
    WorkspaceMessageAssembler: assembler.WorkspaceMessageAssembler,
    stream
  }
}

/** Mirrors `WorkspaceRunner.wireMessage` (identity-only when `full === false`). */
function wireMessageFrom(snapshot: StoredConversationMessage, full: boolean): UiMessage {
  return {
    id: snapshot.id,
    role: snapshot.role,
    content: full ? snapshot.content : '',
    createdAt: new Date(snapshot.createdAt).toISOString(),
    status: snapshot.status === 'failed' ? 'error' : snapshot.status,
    ...(full
      ? {
          host: {
            ...snapshot,
            parts: Array.isArray(snapshot.meta?.parts) ? snapshot.meta.parts : undefined
          }
        }
      : {})
  }
}

export async function runStreamingScenario(
  options: StreamingScenarioOptions
): Promise<StreamingScenarioResult> {
  const modules = await loadRealModules()
  const {
    mergeMessageUpdates,
    toWireMessageUpdate,
    applyMessageUpdate,
    STREAM_COALESCE_INTERVAL_MS
  } = modules.stream
  const seed = options.seed ?? 0x5eed
  const burstGapMs = options.burstGapMs ?? 4
  const persistIntervalMs = options.persistIntervalMs ?? PERSIST_INTERVAL_MS
  const streams = Math.max(1, Math.floor(options.streams))

  const bench = await createTempBenchDb('stream-burst')
  const { db, schema } = bench
  const { eq, and } = await import('drizzle-orm')
  const lane = createSerialWriteLane()
  const baseTime = 1_790_000_000_000
  const workloads = Array.from({ length: streams }, (_, index) =>
    planStreamWorkload(seed + index * 7919, options.shape)
  )

  try {
    // Seed one conversation + streaming assistant row per stream.
    for (let index = 0; index < streams; index += 1) {
      await db.insert(schema.conversations).values({
        id: `bench-conv-${index}`,
        title: `Bench stream ${index}`,
        projectId: null,
        createdAt: baseTime,
        updatedAt: baseTime
      })
      await db.insert(schema.conversationMessages).values([
        {
          id: 'user-1',
          conversationId: `bench-conv-${index}`,
          role: 'user',
          content: 'synthetic prompt',
          status: 'complete',
          meta: null,
          seq: 0,
          createdAt: baseTime
        },
        {
          id: 'assistant-2',
          conversationId: `bench-conv-${index}`,
          role: 'assistant',
          content: '',
          status: 'streaming',
          meta: null,
          seq: 1,
          createdAt: baseTime
        }
      ])
    }

    const persistWriteMs: number[] = []
    const persistQueueWaitMs: number[] = []
    let rawDeltas = 0
    let emittedFrames = 0
    let wireMessages = 0
    let wireBytes = 0
    let persistWrites = 0
    let rawBytes = 0

    const persist = (
      conversationId: string,
      snapshot: StoredConversationMessage
    ): Promise<void> => {
      const enqueuedAt = performance.now()
      return lane.schedule('conversation.stream.persist', async () => {
        const startedAt = performance.now()
        persistQueueWaitMs.push(startedAt - enqueuedAt)
        await db.transaction(async (tx) => {
          await tx
            .update(schema.conversationMessages)
            .set({
              content: snapshot.content,
              status: snapshot.status,
              meta: snapshot.meta ? JSON.stringify(snapshot.meta) : null
            })
            .where(
              and(
                eq(schema.conversationMessages.conversationId, conversationId),
                eq(schema.conversationMessages.id, snapshot.id)
              )
            )
          await tx
            .update(schema.conversations)
            .set({ updatedAt: baseTime + persistWrites })
            .where(eq(schema.conversations.id, conversationId))
        })
        persistWriteMs.push(performance.now() - startedAt)
        persistWrites += 1
      })
    }

    maybeGc()
    const memoryBefore = sampleMemory()
    const lagMonitor = startEventLoopMonitor(5)
    const startedAt = performance.now()

    const runStream = async (
      index: number
    ): Promise<{
      assembledText: string
      rendererText: string
      reasoningText: string
      toolsDone: number
    }> => {
      const workload = workloads[index]!
      const conversationId = `bench-conv-${index}`
      const initial: StoredConversationMessage = {
        id: 'assistant-2',
        role: 'assistant',
        content: '',
        status: 'streaming',
        seq: 1,
        createdAt: baseTime,
        meta: { conversationId }
      }
      const assembler = new modules.WorkspaceMessageAssembler(initial, `turn-${index}`)
      let rendererRow: UiMessage | undefined
      let queuedFrame: MessageUpdateEvent | undefined
      let frameTimer: NodeJS.Timeout | undefined
      let seq = 0
      let lastPersist = Number.NEGATIVE_INFINITY
      let pendingWrite: Promise<void> = Promise.resolve()

      const emit = (update: MessageUpdateEvent): void => {
        seq += 1
        const frame = JSON.stringify({ conversationId, turnId: `turn-${index}`, seq, update })
        wireBytes += Buffer.byteLength(frame, 'utf8')
        wireMessages += 1
        // Renderer side: the deserialized frame patches the live row.
        rendererRow = applyMessageUpdate(
          rendererRow,
          JSON.parse(frame).update as MessageUpdateEvent
        )
      }
      const flushFrame = (): void => {
        clearTimeout(frameTimer)
        frameTimer = undefined
        const update = queuedFrame
        queuedFrame = undefined
        if (update) emit(update)
      }
      const maybePersist = (force = false): void => {
        const now = Date.now()
        if (!force && now - lastPersist < persistIntervalMs) return
        lastPersist = now
        const snapshot = assembler.snapshot()
        pendingWrite = pendingWrite.then(() => persist(conversationId, snapshot))
      }

      const coalescer = new modules.AiStreamFrameCoalescer(
        (kind, delta) => {
          emittedFrames += 1
          if (kind === 'text_delta') {
            assembler.applyStream({ type: 'delta', capabilityId: 'bench.stream', delta })
          } else {
            assembler.part({ kind: 'reasoning-delta', delta })
          }
          const update = toWireMessageUpdate({
            type: 'message_update',
            message: wireMessageFrom(assembler.snapshot(), false),
            ...(kind === 'text_delta' ? { deltaText: delta } : { deltaThinking: delta })
          })
          queuedFrame = queuedFrame ? mergeMessageUpdates(queuedFrame, update) : update
          if (!frameTimer) frameTimer = setTimeout(flushFrame, STREAM_COALESCE_INTERVAL_MS)
          maybePersist()
        },
        options.coalesceIntervalMs !== undefined ? { intervalMs: options.coalesceIntervalMs } : {}
      )

      try {
        for (const event of workload.events) {
          if (event.type === 'yield') {
            await sleep(burstGapMs)
            continue
          }
          if (event.type === 'part') {
            // Host runtime events are ordering boundaries: flush buffered deltas first, apply the
            // part events, then emit a full snapshot frame exactly like `WorkspaceRunner.snapshot`.
            coalescer.flush()
            for (const part of event.events) assembler.part(part)
            flushFrame()
            emit({ type: 'message_update', message: wireMessageFrom(assembler.snapshot(), true) })
            maybePersist(event.forcePersist)
            continue
          }
          rawDeltas += 1
          rawBytes += Buffer.byteLength(event.delta, 'utf8')
          coalescer.push(event.type === 'text' ? 'text_delta' : 'thinking_delta', event.delta)
        }
        coalescer.flush()
        assembler.complete()
        flushFrame()
        emit({ type: 'message_update', message: wireMessageFrom(assembler.snapshot(), true) })
        maybePersist(true)
        await pendingWrite
      } finally {
        coalescer.dispose()
        clearTimeout(frameTimer)
      }

      const finalSnapshot = assembler.snapshot()
      const parts = (finalSnapshot.meta?.parts ?? []) as Array<{
        type: string
        text?: string
        status?: string
      }>
      return {
        assembledText: assembler.text,
        rendererText: rendererRow?.content ?? '',
        reasoningText: parts
          .filter((part) => part.type === 'reasoning')
          .map((part) => part.text ?? '')
          .join(''),
        toolsDone: parts.filter((part) => part.type === 'tool-call' && part.status === 'done')
          .length
      }
    }

    const outcomes = await Promise.all(workloads.map((_, index) => runStream(index)))
    await lane.drain()
    const durationMs = performance.now() - startedAt
    const lag = lagMonitor.stop()
    const memoryAfter = sampleMemory()

    const persistedRows = await db
      .select({
        conversationId: schema.conversationMessages.conversationId,
        content: schema.conversationMessages.content,
        status: schema.conversationMessages.status
      })
      .from(schema.conversationMessages)
      .where(eq(schema.conversationMessages.id, 'assistant-2'))
    const persistedByConversation = new Map<string, { content: string; status: string }>(
      persistedRows.map((row) => [row.conversationId, row])
    )

    const expectedRawDeltas = workloads.reduce(
      (sum, workload) => sum + workload.textDeltas + workload.thinkingDeltas,
      0
    )
    const durationSec = durationMs / 1000
    const persistSummary = summarize(persistWriteMs)
    const queueSummary = summarize(persistQueueWaitMs)

    const invariants = {
      rawDeltaCountMatchesWorkload: rawDeltas === expectedRawDeltas,
      framesBoundedByDeltas: emittedFrames > 0 && emittedFrames <= rawDeltas,
      assembledTextParity: outcomes.every(
        (outcome, index) => outcome.assembledText === workloads[index]!.expectedText
      ),
      wireRendererParity: outcomes.every(
        (outcome, index) => outcome.rendererText === workloads[index]!.expectedText
      ),
      persistedRowParity: workloads.every((workload, index) => {
        const row = persistedByConversation.get(`bench-conv-${index}`)
        return row?.content === workload.expectedText && row.status === 'complete'
      }),
      reasoningParity: outcomes.every(
        (outcome, index) => outcome.reasoningText === workloads[index]!.expectedThinking
      ),
      toolCallsSettled: outcomes.every(
        (outcome, index) => outcome.toolsDone === workloads[index]!.toolCalls
      ),
      persistWritesHappened: persistWrites >= streams
    }

    return {
      id: `streams-${streams}`,
      label: `${streams} concurrent stream${streams === 1 ? '' : 's'}`,
      metrics: {
        streams,
        rawDeltas,
        rawDeltaBytes: rawBytes,
        emittedFrames,
        coalesceRatio: safeRatio(rawDeltas, emittedFrames),
        wireMessages,
        wireBytes,
        wireBytesPerDelta: safeRatio(wireBytes, rawDeltas),
        durationMs: round(durationMs),
        throughputDeltasPerSec: durationSec > 0 ? round(rawDeltas / durationSec, 1) : null,
        throughputBytesPerSec: durationSec > 0 ? round(rawBytes / durationSec, 1) : null,
        ...flattenMetrics('eventLoopLagMs', {
          p50: lag.p50,
          p95: lag.p95,
          p99: lag.p99,
          max: lag.max
        }),
        persistWrites,
        ...flattenMetrics('persistWriteMs', {
          p50: persistSummary.p50,
          p95: persistSummary.p95,
          max: persistSummary.max
        }),
        'persistQueueWaitMs.p95': queueSummary.p95,
        heapDeltaMiB: mib(memoryAfter.heapUsed - memoryBefore.heapUsed),
        rssDeltaMiB: mib(memoryAfter.rss - memoryBefore.rss)
      },
      invariants,
      counters: { rawDeltas, emittedFrames, wireMessages, persistWrites }
    }
  } finally {
    bench.close()
  }
}

export interface StreamingBenchmarkOptions {
  scale: BenchScale
  streamCounts?: number[]
  seed?: number
  burstGapMs?: number
}

export async function runStreamingBurstBenchmark(options: StreamingBenchmarkOptions) {
  const streamCounts = options.streamCounts ?? [1, 4, 8]
  const shape = SCALE_SHAPES[options.scale]
  const scenarios: BenchScenarioResult[] = []
  for (const streams of streamCounts) {
    const { counters: _counters, ...scenario } = await runStreamingScenario({
      streams,
      shape,
      seed: options.seed,
      burstGapMs: options.burstGapMs
    })
    scenarios.push(scenario)
  }
  return createReport(
    'agent-streaming-burst',
    options.scale,
    {
      streamCounts: streamCounts.join(','),
      rounds: shape.rounds,
      burstSize: shape.burstSize,
      burstGapMs: options.burstGapMs ?? 4,
      persistIntervalMs: PERSIST_INTERVAL_MS,
      seed: options.seed ?? 0x5eed
    },
    scenarios,
    [
      'Zero LLM cost: deterministic synthetic deltas drive the real coalescer, assembler, wire merge, and libSQL persistence.',
      'Timing metrics are machine-dependent; invariants (parity, bounded frames) are the pass/fail signal.'
    ]
  )
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const args = parseCommonArgs(argv)
  const streamsFlag = readFlag(argv, '--streams')
  const report = await runStreamingBurstBenchmark({
    scale: args.scale,
    streamCounts: streamsFlag
      ? streamsFlag
          .split(',')
          .map(Number)
          .filter((value) => Number.isInteger(value) && value > 0)
      : undefined,
    seed: readNumberFlag(argv, '--seed', 0x5eed),
    burstGapMs: readNumberFlag(argv, '--burst-gap-ms', 4, { min: 0 })
  })
  return emitReport(report, args).exitCode
}

if (isEntrypoint(import.meta.url)) {
  runCli(main)
}
