#!/usr/bin/env tsx
/**
 * Zero-token wire / hydration benchmark (Layer 2 / T3 `report:wire` + `report:client` style).
 *
 * Seeds a REAL migrated temporary libSQL database (`resources/db/migrations`) with a configurable
 * corpus - conversations, messages with rich tool-call / reasoning / steer meta parts,
 * parent -> child orchestration session links, delegated tasks, and inbox items - then measures
 * the real read + hydration + wire serialization paths the Workspace sidebar and thread view hit:
 *
 *   1. `SessionBusService.listSessions` (batched summaries) with statement counting, proving the
 *      query count stays flat across page sizes instead of growing N+1 per session.
 *   2. Conversation history load (`conversation-store.getConversation` and
 *      `SessionOrchestrationStore.listConversationMessages`) and resume hydration through
 *      `WorkspaceMessageAssembler({ preserveInitial: true }).snapshot()`.
 *   3. Sidebar parent -> child tree projection over the listed session summaries.
 *   4. Pending-first inbox keyset pagination (`listInboxItems` cursor walk) vs. offset paging.
 *   5. Serialized JSON wire payload bytes for each of the above.
 *
 * Usage (from apps/core-app):
 *   nice -n 10 pnpm exec tsx scripts/agent-wire-hydration-benchmark.ts --scale quick \
 *     --out /tmp/wire.json --markdown-out /tmp/wire.md
 *   nice -n 10 pnpm exec tsx scripts/agent-wire-hydration-benchmark.ts --scale full \
 *     --conversations 500 --messages 10000
 */

import type { StoredConversationMessage } from '../src/main/modules/conversation/conversation-store'
import type { BenchScale, BenchScenarioResult, TempBenchDb } from './agent-bench-shared'
import { Buffer } from 'node:buffer'
import { performance } from 'node:perf_hooks'
import process from 'node:process'
import {
  createReport,
  createSerialWriteLane,
  createTempBenchDb,
  emitReport,
  flattenMetrics,
  installMainProcessBoundaryStubs,
  isEntrypoint,
  parseCommonArgs,
  readNumberFlag,
  round,
  runCli,
  summarize
} from './agent-bench-shared'

export interface WireHydrationOptions {
  conversations: number
  messages: number
  repetitions?: number
  inboxPageSize?: number
  historySample?: number
}

export const WIRE_SCALE_DEFAULTS: Record<BenchScale, Required<WireHydrationOptions>> = {
  quick: {
    conversations: 60,
    messages: 1200,
    repetitions: 5,
    inboxPageSize: 25,
    historySample: 30
  },
  full: {
    conversations: 500,
    messages: 10_000,
    repetitions: 10,
    inboxPageSize: 50,
    historySample: 100
  }
}

const BASE_TIME = 1_790_000_000_000
const SESSION_GROUP = 5

export type SeedRole = 'lead' | 'worker' | 'peer'

export interface SeedSession {
  id: string
  role: SeedRole
  parentSessionId: string | null
  rootRunGroupId: string | null
  depth: number
}

/**
 * Deterministic session topology: every block of five is `[lead, worker, worker, sub-worker,
 * peer]` where the workers hang off the lead and the sub-worker hangs off the second worker, so
 * the sidebar tree is exactly two levels deep below each lead.
 */
export function planSessionTopology(conversations: number): SeedSession[] {
  const sessions: SeedSession[] = []
  for (let index = 0; index < conversations; index += 1) {
    const group = Math.floor(index / SESSION_GROUP)
    const slot = index % SESSION_GROUP
    const id = `sess-${String(index).padStart(5, '0')}`
    const leadId = `sess-${String(group * SESSION_GROUP).padStart(5, '0')}`
    const runGroup = `rg-${group}`
    if (slot === 0) {
      sessions.push({ id, role: 'lead', parentSessionId: null, rootRunGroupId: runGroup, depth: 0 })
    } else if (slot === 4) {
      sessions.push({ id, role: 'peer', parentSessionId: null, rootRunGroupId: null, depth: 0 })
    } else if (slot === 3) {
      const parent = `sess-${String(index - 1).padStart(5, '0')}`
      sessions.push({
        id,
        role: 'worker',
        parentSessionId: parent,
        rootRunGroupId: runGroup,
        depth: 2
      })
    } else {
      sessions.push({
        id,
        role: 'worker',
        parentSessionId: leadId,
        rootRunGroupId: runGroup,
        depth: 1
      })
    }
  }
  return sessions
}

interface SeedSummary {
  sessions: SeedSession[]
  messageRows: number
  assistantWithParts: number
  interruptedTools: number
  steerParts: number
  toolCallParts: number
  tasks: number
  inboxItems: number
  pendingInbox: number
}

function assistantMeta(
  conversationId: string,
  turn: number,
  options: { steer: boolean; interrupted: boolean }
): Record<string, unknown> {
  const parts: Array<Record<string, unknown>> = [
    {
      type: 'reasoning',
      text: `plan step ${turn}: inspect, edit, verify`,
      done: true,
      durationMs: 420
    },
    { type: 'text', text: `Turn ${turn} summary of the change.` },
    {
      type: 'tool-call',
      id: `call-${conversationId}-${turn}-a`,
      name: 'read_file',
      status: 'done',
      input: JSON.stringify({ path: `src/module-${turn}.ts`, startLine: 1, endLine: 80 }, null, 2),
      output: `export const value${turn} = ${turn}\n`.repeat(12),
      durationMs: 35
    },
    {
      type: 'tool-call',
      id: `call-${conversationId}-${turn}-b`,
      name: 'run_command',
      status: options.interrupted ? 'running' : 'done',
      input: JSON.stringify({ command: 'pnpm test', cwd: '<workspace>' }, null, 2),
      ...(options.interrupted ? { logs: 'running tests…' } : { output: 'Tests: 42 passed' })
    }
  ]
  if (options.steer) {
    parts.push({
      type: 'steer',
      id: `steer-${conversationId}-${turn}`,
      text: 'focus on tests',
      createdAt: BASE_TIME
    })
  }
  parts.push({ type: 'text', text: 'Done.' })
  return {
    conversationId,
    turnId: `turn-${turn}`,
    provider: 'bench-provider',
    model: 'bench-model',
    promptTokens: 1200 + turn,
    completionTokens: 300 + turn,
    totalTokens: 1500 + turn * 2,
    latencyMs: 2100,
    outcome: options.interrupted ? undefined : 'completed',
    parts
  }
}

async function inChunks<T>(
  rows: readonly T[],
  size: number,
  write: (chunk: T[]) => PromiseLike<unknown>
): Promise<void> {
  for (let start = 0; start < rows.length; start += size) {
    await write(rows.slice(start, start + size))
  }
}

export async function seedWireCorpus(
  bench: TempBenchDb,
  options: Pick<WireHydrationOptions, 'conversations' | 'messages'>
): Promise<SeedSummary> {
  const { db, schema } = bench
  const sessions = planSessionTopology(options.conversations)
  const perConversation = Math.max(
    2,
    Math.round(options.messages / Math.max(1, options.conversations))
  )
  const conversationRows: Array<typeof schema.conversations.$inferInsert> = []
  const workspaceRows: Array<typeof schema.conversationWorkspaces.$inferInsert> = []
  const messageRows: Array<typeof schema.conversationMessages.$inferInsert> = []
  const taskRows: Array<typeof schema.orchestrationTasks.$inferInsert> = []
  const inboxRows: Array<typeof schema.orchestrationInboxItems.$inferInsert> = []
  let assistantWithParts = 0
  let interruptedTools = 0
  let steerParts = 0
  let toolCallParts = 0
  let pendingInbox = 0
  const statuses = ['idle', 'running', 'pending_approval', 'idle', 'idle'] as const
  const taskStatuses = ['dispatched', 'completed', 'waiting_human', 'completed'] as const

  sessions.forEach((session, index) => {
    const updatedAt = BASE_TIME + index * 1000
    conversationRows.push({
      id: session.id,
      title: `Session ${index}`,
      projectId: null,
      createdAt: BASE_TIME,
      updatedAt
    })
    workspaceRows.push({
      conversationId: session.id,
      settingsJson: JSON.stringify({
        mode: 'agent',
        profileId: session.role === 'worker' ? 'profile:cli:codex' : 'default-pi'
      }),
      status: statuses[index % statuses.length],
      queueHeld: false,
      activeTurnId: null,
      runId: null,
      contextJson: null,
      pendingRunJson: null,
      revision: 0,
      updatedAt,
      sessionRole: session.role,
      parentSessionId: session.parentSessionId,
      rootRunGroupId: session.rootRunGroupId,
      executorKind: session.role === 'worker' ? 'codex' : 'pi-core',
      permissionCeiling: 'workspace-write',
      worktreeId: null,
      environmentId: 'local'
    })
    for (let seq = 0; seq < perConversation; seq += 1) {
      const isAssistant = seq % 2 === 1
      const isLast = seq === perConversation - 1
      const turn = Math.floor(seq / 2)
      let meta: Record<string, unknown> | null = null
      if (isAssistant) {
        const interrupted = isLast && index % 4 === 0
        const steer = turn % 7 === 3
        meta = assistantMeta(session.id, turn, { steer, interrupted })
        assistantWithParts += 1
        toolCallParts += 2
        if (interrupted) interruptedTools += 1
        if (steer) steerParts += 1
      }
      messageRows.push({
        id: `${isAssistant ? 'assistant' : 'user'}-${seq + 1}`,
        conversationId: session.id,
        role: isAssistant ? 'assistant' : 'user',
        content: isAssistant
          ? `Assistant answer ${turn} with **markdown** and \`code\`.\n\n\`\`\`ts\nconst x = ${turn}\n\`\`\``
          : `User request ${turn}`,
        status: isAssistant && isLast && index % 4 === 0 ? 'streaming' : 'complete',
        meta: meta ? JSON.stringify(meta) : null,
        seq,
        createdAt: BASE_TIME + seq
      })
    }
    if (session.parentSessionId) {
      const taskStatus = taskStatuses[index % taskStatuses.length]!
      taskRows.push({
        id: `task-${session.id}`,
        runGroupId: session.rootRunGroupId ?? `rg-solo-${index}`,
        parentSessionId: session.parentSessionId,
        childSessionId: session.id,
        awaitsParentSessionId: taskStatus === 'completed' ? null : session.parentSessionId,
        objective: 'synthetic delegated objective',
        executorProfileId: 'profile:cli:codex',
        modelPreference: null,
        dependsOnJson: '[]',
        outputSchemaJson: null,
        structuredOutputJson: null,
        summary: taskStatus === 'completed' ? 'synthetic summary' : null,
        artifactIdsJson: '[]',
        status: taskStatus,
        hopDepth: session.depth,
        clientRequestId: null,
        latestRunId: `run-${session.id}`,
        attemptCount: 1,
        createdAt: BASE_TIME + index,
        updatedAt: BASE_TIME + index * 10,
        completedAt: taskStatus === 'completed' ? BASE_TIME + index * 10 : null
      })
      // One pending blocking question + one resolved approval per delegated child.
      inboxRows.push({
        id: `inbox-q-${session.id}`,
        sessionId: session.id,
        taskId: `task-${session.id}`,
        kind: 'human_question',
        status: 'pending',
        payloadJson: JSON.stringify({
          question: 'Proceed with plan A?',
          options: ['yes', 'no'],
          target: 'human',
          blocking: true
        }),
        answerJson: null,
        createdAt: BASE_TIME + index * 7,
        resolvedAt: null
      })
      pendingInbox += 1
      inboxRows.push({
        id: `inbox-a-${session.id}`,
        sessionId: session.id,
        taskId: `task-${session.id}`,
        kind: 'permission_approval',
        status: 'answered',
        payloadJson: JSON.stringify({ toolName: 'run_command', summary: 'run tests' }),
        answerJson: JSON.stringify({ text: 'approved', answeredBy: 'human' }),
        createdAt: BASE_TIME + index * 7 + 3,
        resolvedAt: BASE_TIME + index * 7 + 9
      })
    }
  })

  await db.transaction(async (tx) => {
    await inChunks(conversationRows, 400, (chunk) => tx.insert(schema.conversations).values(chunk))
    await inChunks(workspaceRows, 200, (chunk) =>
      tx.insert(schema.conversationWorkspaces).values(chunk)
    )
    await inChunks(messageRows, 400, (chunk) =>
      tx.insert(schema.conversationMessages).values(chunk)
    )
    await inChunks(taskRows, 200, (chunk) => tx.insert(schema.orchestrationTasks).values(chunk))
    await inChunks(inboxRows, 400, (chunk) =>
      tx.insert(schema.orchestrationInboxItems).values(chunk)
    )
  })

  return {
    sessions,
    messageRows: messageRows.length,
    assistantWithParts,
    interruptedTools,
    steerParts,
    toolCallParts,
    tasks: taskRows.length,
    inboxItems: inboxRows.length,
    pendingInbox
  }
}

export interface TreeNode {
  id: string
  depth: number
  children: TreeNode[]
}

/**
 * Sidebar projection: groups flat session summaries into a parent -> child forest. Children whose
 * parent is not in the listed page are counted as orphans and surfaced as roots.
 */
export function projectSessionTree(
  sessions: ReadonlyArray<{ sessionId: string; parentSessionId: string | null }>
): { roots: TreeNode[]; orphans: number; maxDepth: number; nodeCount: number } {
  const nodes = new Map<string, TreeNode>()
  for (const session of sessions) {
    nodes.set(session.sessionId, { id: session.sessionId, depth: 0, children: [] })
  }
  const roots: TreeNode[] = []
  let orphans = 0
  for (const session of sessions) {
    const node = nodes.get(session.sessionId)!
    const parent = session.parentSessionId ? nodes.get(session.parentSessionId) : undefined
    if (parent && parent !== node) parent.children.push(node)
    else {
      if (session.parentSessionId) orphans += 1
      roots.push(node)
    }
  }
  let maxDepth = 0
  let nodeCount = 0
  const stack: TreeNode[] = roots.map((root) => {
    root.depth = 0
    return root
  })
  const visited = new Set<string>()
  while (stack.length > 0) {
    const node = stack.pop()!
    if (visited.has(node.id)) continue
    visited.add(node.id)
    nodeCount += 1
    if (node.depth > maxDepth) maxDepth = node.depth
    for (const child of node.children) {
      child.depth = node.depth + 1
      stack.push(child)
    }
  }
  return { roots, orphans, maxDepth, nodeCount }
}

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8')

async function timeIt<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const startedAt = performance.now()
  const value = await fn()
  return { value, ms: performance.now() - startedAt }
}

export async function runWireHydrationBenchmark(
  input: WireHydrationOptions & { scale?: BenchScale | 'custom' }
) {
  installMainProcessBoundaryStubs()
  const options = {
    ...WIRE_SCALE_DEFAULTS.quick,
    ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined))
  } as Required<WireHydrationOptions> & { scale?: BenchScale | 'custom' }

  const [
    { SessionOrchestrationStore },
    { SessionBusService },
    { OrchestrationBudgetGuard },
    { HumanInboxService },
    { createHostHumanCaller },
    conversationStore,
    { databaseModule },
    { WorkspaceMessageAssembler }
  ] = await Promise.all([
    import('../src/main/modules/session-orchestration/session-orchestration-store'),
    import('../src/main/modules/session-orchestration/session-bus-service'),
    import('../src/main/modules/session-orchestration/budget-guard'),
    import('../src/main/modules/session-orchestration/human-inbox-service'),
    import('../src/main/modules/session-orchestration/errors'),
    import('../src/main/modules/conversation/conversation-store'),
    import('../src/main/modules/database'),
    import('../src/main/modules/conversation/workspace-message-assembler')
  ])

  const bench = await createTempBenchDb('wire-hydration')
  const dbModule = databaseModule as unknown as { getDb: () => unknown }
  const originalGetDb = dbModule.getDb
  try {
    const seedStartedAt = performance.now()
    const seed = await seedWireCorpus(bench, options)
    const seedMs = performance.now() - seedStartedAt
    dbModule.getDb = () => bench.db

    const lane = createSerialWriteLane()
    const store = new SessionOrchestrationStore({
      getDb: () => bench.db,
      scheduleWrite: lane.schedule,
      clock: { now: () => BASE_TIME + 10_000_000 }
    })
    const budgetGuard = new OrchestrationBudgetGuard()
    const humanInbox = new HumanInboxService({ store })
    const sessionBus = new SessionBusService({
      store,
      budgetGuard,
      humanInbox,
      clock: { now: () => BASE_TIME + 10_000_000 }
    })
    const caller = createHostHumanCaller()
    const reps = Math.max(1, options.repetitions)
    const scenarios: BenchScenarioResult[] = []
    const totalSessions = seed.sessions.length
    const chunks = Math.ceil(totalSessions / 400)

    // ---------------------------------------------------------------- 1. listSessions
    {
      const pageSizes = Array.from(new Set([25, 100, Math.min(500, totalSessions)])).filter(
        (size) => size > 0
      )
      const metrics: Record<string, number | null> = { totalSessions }
      const queriesByPage: number[] = []
      let lastPayloadBytes = 0
      let lastSessionCount = 0
      for (const pageSize of pageSizes) {
        const timings: number[] = []
        let queries = 0
        for (let rep = 0; rep < reps; rep += 1) {
          bench.resetQueryCount()
          const { value, ms } = await timeIt(() =>
            sessionBus.listSessions(caller, { limit: pageSize, includeSubagents: true })
          )
          timings.push(ms)
          queries = bench.queryCount()
          lastPayloadBytes = jsonBytes(value)
          lastSessionCount = value.sessions.length
        }
        queriesByPage.push(queries)
        const summary = summarize(timings)
        metrics[`page${pageSize}.queries`] = queries
        metrics[`page${pageSize}.ms.p50`] = summary.p50
        metrics[`page${pageSize}.ms.p95`] = summary.p95
        metrics[`page${pageSize}.payloadBytes`] = lastPayloadBytes
      }
      // Naive N+1 projection over the same largest page for contrast.
      const largestPage = pageSizes[pageSizes.length - 1]!
      const records = await store.listSessionRecords({ limit: largestPage, includeSubagents: true })
      bench.resetQueryCount()
      const naive = await timeIt(async () => {
        for (const record of records) {
          await store.getSessionRecord(record.sessionId)
          await store.countPendingInboxItems(record.sessionId)
          await store.listTasks({ childSessionId: record.sessionId, limit: 10 })
        }
      })
      const naiveQueries = bench.queryCount()
      metrics['naivePerSession.queries'] = naiveQueries
      metrics['naivePerSession.ms'] = round(naive.ms)
      const maxQueries = Math.max(...queriesByPage)
      scenarios.push({
        id: 'list-sessions',
        label: 'Batched SessionBusService.listSessions',
        metrics,
        invariants: {
          queryCountIndependentOfPageSize: new Set(queriesByPage).size === 1,
          queriesBoundedByChunking: maxQueries <= 6 + 4 * chunks,
          batchedBeatsNaiveQueryCount: maxQueries < naiveQueries,
          listedEverySession: lastSessionCount === Math.min(largestPage, totalSessions)
        }
      })
    }

    // ---------------------------------------------------------------- 2. history + hydration
    {
      const sample = seed.sessions.slice(0, Math.min(options.historySample, totalSessions))
      const getConversationMs: number[] = []
      const listMessagesMs: number[] = []
      const hydrateMs: number[] = []
      const historyBytes: number[] = []
      const hydratedBytes: number[] = []
      let hydratedMessages = 0
      let interruptedSeen = 0
      let steerSeen = 0
      let toolPartsSeen = 0
      let messagesSeen = 0
      let parsedMetaFailures = 0
      let sampleInterruptedExpected = 0
      let sampleSteerExpected = 0
      let sampleToolsExpected = 0
      const perConversation = Math.max(
        2,
        Math.round(options.messages / Math.max(1, options.conversations))
      )
      for (const [index, session] of sample.entries()) {
        const history = await timeIt(() => conversationStore.getConversation(session.id))
        getConversationMs.push(history.ms)
        const conversation = history.value
        if (!conversation) continue
        historyBytes.push(jsonBytes(conversation))
        messagesSeen += conversation.messages.length
        const listed = await timeIt(() =>
          store.listConversationMessages(session.id, { limitRecent: 50 })
        )
        listMessagesMs.push(listed.ms)

        if (index % 4 === 0 && (perConversation - 1) % 2 === 1) sampleInterruptedExpected += 1
        for (let seq = 1; seq < perConversation; seq += 2) {
          sampleToolsExpected += 2
          if (Math.floor(seq / 2) % 7 === 3) sampleSteerExpected += 1
        }

        const startedAt = performance.now()
        let bytes = 0
        for (const message of conversation.messages) {
          if (message.role !== 'assistant') continue
          if (!message.meta) {
            parsedMetaFailures += 1
            continue
          }
          const assembler = new WorkspaceMessageAssembler(
            message as StoredConversationMessage,
            `resume-${message.id}`,
            { preserveInitial: true }
          )
          const snapshot = assembler.snapshot()
          hydratedMessages += 1
          const parts = (snapshot.meta?.parts ?? []) as Array<{
            type: string
            status?: string
            error?: string
          }>
          for (const part of parts) {
            if (part.type === 'tool-call') {
              toolPartsSeen += 1
              if (part.error === 'TOOL_EXECUTION_INTERRUPTED') interruptedSeen += 1
            } else if (part.type === 'steer') steerSeen += 1
          }
          bytes += jsonBytes(snapshot)
        }
        hydrateMs.push(performance.now() - startedAt)
        hydratedBytes.push(bytes)
      }
      const getSummary = summarize(getConversationMs)
      const listSummary = summarize(listMessagesMs)
      const hydrateSummary = summarize(hydrateMs)
      const bytesSummary = summarize(historyBytes)
      scenarios.push({
        id: 'history-hydration',
        label: 'Conversation history load + resume hydration',
        metrics: {
          conversationsSampled: sample.length,
          messagesLoaded: messagesSeen,
          hydratedMessages,
          ...flattenMetrics('getConversationMs', {
            p50: getSummary.p50,
            p95: getSummary.p95,
            max: getSummary.max
          }),
          ...flattenMetrics('listRecent50Ms', { p50: listSummary.p50, p95: listSummary.p95 }),
          ...flattenMetrics('hydrateConversationMs', {
            p50: hydrateSummary.p50,
            p95: hydrateSummary.p95,
            max: hydrateSummary.max
          }),
          ...flattenMetrics('historyPayloadBytes', {
            p50: bytesSummary.p50,
            p95: bytesSummary.p95,
            max: bytesSummary.max
          }),
          hydratedSnapshotBytesTotal: hydratedBytes.reduce((sum, value) => sum + value, 0)
        },
        invariants: {
          everySampledConversationLoaded:
            getConversationMs.length === sample.length && historyBytes.length === sample.length,
          messageCountMatchesSeed: messagesSeen === sample.length * perConversation,
          noMetaParseFailures: parsedMetaFailures === 0,
          toolPartsPreserved: toolPartsSeen === sampleToolsExpected,
          steerPartsPreserved: steerSeen === sampleSteerExpected,
          interruptedToolsMarked: interruptedSeen === sampleInterruptedExpected
        }
      })
    }

    // ---------------------------------------------------------------- 3. sidebar tree projection
    {
      const listed = await sessionBus.listSessions(caller, {
        limit: Math.min(500, totalSessions),
        includeSubagents: true
      })
      const timings: number[] = []
      let projection = projectSessionTree(listed.sessions)
      for (let rep = 0; rep < reps; rep += 1) {
        const startedAt = performance.now()
        projection = projectSessionTree(listed.sessions)
        timings.push(performance.now() - startedAt)
      }
      const expectedDepth = Math.max(
        0,
        ...seed.sessions.slice(0, listed.sessions.length).map((session) => session.depth)
      )
      const treeSummary = summarize(timings)
      scenarios.push({
        id: 'sidebar-tree',
        label: 'Sidebar parent -> child tree projection',
        metrics: {
          sessions: listed.sessions.length,
          roots: projection.roots.length,
          maxDepth: projection.maxDepth,
          orphans: projection.orphans,
          ...flattenMetrics('projectMs', {
            p50: treeSummary.p50,
            p95: treeSummary.p95,
            max: treeSummary.max
          }),
          treePayloadBytes: jsonBytes(projection.roots)
        },
        invariants: {
          noOrphansWhenFullyListed:
            listed.sessions.length < totalSessions || projection.orphans === 0,
          everyNodeReachable: projection.nodeCount === listed.sessions.length,
          depthMatchesTopology:
            listed.sessions.length < totalSessions || projection.maxDepth === expectedDepth
        }
      })
    }

    // ---------------------------------------------------------------- 4. inbox keyset pagination
    {
      const pageSize = options.inboxPageSize
      const pageMs: number[] = []
      const pageBytes: number[] = []
      const pageQueries: number[] = []
      const seen = new Set<string>()
      let duplicates = 0
      let orderViolations = 0
      let sawNonPending = false
      let previous: { pending: boolean; createdAt: number; id: string } | null = null
      let cursor: string | undefined
      let totalCount = 0
      let pendingCount = 0
      let pages = 0
      const keysetStartedAt = performance.now()
      while (pages < 10_000) {
        bench.resetQueryCount()
        const page = await timeIt(() =>
          store.listInboxItems({ limit: pageSize, ...(cursor ? { cursor } : {}) })
        )
        pageQueries.push(bench.queryCount())
        pageMs.push(page.ms)
        pageBytes.push(jsonBytes(page.value))
        pages += 1
        totalCount = page.value.totalCount
        pendingCount = page.value.pendingCount
        for (const item of page.value.items) {
          if (seen.has(item.id)) duplicates += 1
          seen.add(item.id)
          const pending = item.status === 'pending'
          if (pending && sawNonPending) orderViolations += 1
          if (!pending) sawNonPending = true
          if (
            previous &&
            previous.pending === pending &&
            (item.createdAt > previous.createdAt ||
              (item.createdAt === previous.createdAt && item.id < previous.id))
          ) {
            orderViolations += 1
          }
          previous = { pending, createdAt: item.createdAt, id: item.id }
        }
        if (!page.value.nextCursor) break
        cursor = page.value.nextCursor
      }
      const keysetWalkMs = performance.now() - keysetStartedAt

      const offsetStartedAt = performance.now()
      let offsetSeen = 0
      for (let offset = 0; offset < totalCount; offset += pageSize) {
        const page = await store.listInboxItems({ limit: pageSize, offset })
        offsetSeen += page.items.length
        if (!page.hasMore) break
      }
      const offsetWalkMs = performance.now() - offsetStartedAt
      const pageSummary = summarize(pageMs)
      const bytesSummary = summarize(pageBytes)
      scenarios.push({
        id: 'inbox-keyset',
        label: 'Pending-first inbox keyset pagination',
        metrics: {
          inboxItems: totalCount,
          pendingItems: pendingCount,
          pageSize,
          pages,
          ...flattenMetrics('pageMs', {
            p50: pageSummary.p50,
            p95: pageSummary.p95,
            max: pageSummary.max
          }),
          queriesPerPage: Math.max(...pageQueries),
          keysetWalkMs: round(keysetWalkMs),
          offsetWalkMs: round(offsetWalkMs),
          ...flattenMetrics('pagePayloadBytes', { p50: bytesSummary.p50, max: bytesSummary.max })
        },
        invariants: {
          walkedEveryItemOnce: seen.size === totalCount && totalCount === seed.inboxItems,
          zeroDuplicates: duplicates === 0,
          pendingFirstOrdering: orderViolations === 0,
          pendingCountMatchesSeed: pendingCount === seed.pendingInbox,
          offsetWalkAgrees: offsetSeen === totalCount,
          constantQueriesPerPage: new Set(pageQueries).size === 1
        }
      })
    }

    return createReport(
      'agent-wire-hydration',
      options.scale ?? 'custom',
      {
        conversations: options.conversations,
        messages: seed.messageRows,
        tasks: seed.tasks,
        inboxItems: seed.inboxItems,
        repetitions: reps,
        seedMs: round(seedMs)
      },
      scenarios,
      [
        'Real migrated libSQL file; statement counts come from wrapping client.execute/batch.',
        'listSessions batches summaries in 400-id chunks, so its query count tracks ceil(sessions/400), not page size or N.'
      ]
    )
  } finally {
    dbModule.getDb = originalGetDb
    bench.close()
  }
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  const args = parseCommonArgs(argv)
  const defaults = WIRE_SCALE_DEFAULTS[args.scale]
  const conversations = readNumberFlag(argv, '--conversations', defaults.conversations, { min: 1 })
  const messages = readNumberFlag(argv, '--messages', defaults.messages, { min: 2 })
  const report = await runWireHydrationBenchmark({
    scale:
      conversations === defaults.conversations && messages === defaults.messages
        ? args.scale
        : 'custom',
    conversations,
    messages,
    repetitions: readNumberFlag(argv, '--repetitions', defaults.repetitions, { min: 1 }),
    inboxPageSize: readNumberFlag(argv, '--inbox-page-size', defaults.inboxPageSize, {
      min: 1,
      max: 500
    }),
    historySample: readNumberFlag(argv, '--history-sample', defaults.historySample, { min: 1 })
  })
  return emitReport(report, args).exitCode
}

if (isEntrypoint(import.meta.url)) {
  runCli(main)
}
