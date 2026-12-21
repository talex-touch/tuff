import { describe, expect, it } from 'vitest'
import {
  computeCacheHitRatio,
  computeTurnSummary,
  diagnoseTurnBottlenecks,
  hashConversationId,
  measureToolOutput,
  sanitizeTraceErrorCode,
  sanitizeTraceIdentifier,
  sanitizeTraceToolId,
  TURN_TRACE_SCHEMA_VERSION,
  TurnWaterfallRecorder,
  type TurnRecorderOptions
} from './turn-waterfall-trace'

function fakeClock(start = 1_000_000) {
  let current = start
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms
    }
  }
}

function createRecorder(overrides: TurnRecorderOptions = {}) {
  const clock = fakeClock()
  const lines: Array<{ file: string; line: string }> = []
  const recorder = new TurnWaterfallRecorder({
    now: clock.now,
    lagProvider: () => null,
    traceFile: () => undefined,
    appendLine: async (file, line) => {
      lines.push({ file, line })
    },
    ...overrides
  })
  return { recorder, clock, lines }
}

describe('turn-waterfall-trace sanitizers', () => {
  it('keeps plain tool ids and collapses titles, paths and whitespace', () => {
    expect(sanitizeTraceToolId('file.read')).toBe('file.read')
    expect(sanitizeTraceToolId('tuff_session_send')).toBe('tuff_session_send')
    expect(sanitizeTraceToolId('mcp:server.tool-1')).toBe('mcp:server.tool-1')
    expect(sanitizeTraceToolId('Read /Users/alice/secret.txt')).toBe('tool')
    expect(sanitizeTraceToolId('/etc/passwd')).toBe('tool')
    expect(sanitizeTraceToolId('')).toBe('tool')
    expect(sanitizeTraceToolId(undefined)).toBe('tool')
  })

  it('accepts model identifiers but rejects path-like values', () => {
    expect(sanitizeTraceIdentifier('gpt-5.1-codex')).toBe('gpt-5.1-codex')
    expect(sanitizeTraceIdentifier('openrouter/anthropic/claude-sonnet-4')).toBe(
      'openrouter/anthropic/claude-sonnet-4'
    )
    expect(sanitizeTraceIdentifier('/Users/alice/model.gguf')).toBeNull()
    expect(sanitizeTraceIdentifier('~/models/x')).toBeNull()
    expect(sanitizeTraceIdentifier('../escape')).toBeNull()
    expect(sanitizeTraceIdentifier('C:\\models\\x')).toBeNull()
    expect(sanitizeTraceIdentifier('has space')).toBeNull()
    expect(sanitizeTraceIdentifier('claude-sonnet-4@20250514')).toBe('claude-sonnet-4@20250514')
    expect(sanitizeTraceIdentifier('alice@example.com')).toBeNull()
    expect(sanitizeTraceIdentifier('provider/alice.smith@corp.co.uk')).toBeNull()
    expect(sanitizeTraceIdentifier('a@b@c')).toBeNull()
    expect(sanitizeTraceIdentifier(42)).toBeNull()
  })

  it('reduces error strings to stable codes', () => {
    expect(sanitizeTraceErrorCode('TOOL_EXECUTION_FAILED')).toBe('TOOL_EXECUTION_FAILED')
    expect(sanitizeTraceErrorCode('MCP_TOOL_FAILED: server said /Users/x is missing')).toBe(
      'MCP_TOOL_FAILED'
    )
    expect(sanitizeTraceErrorCode('Pi runtime timed out after 1000ms')).toBe('ERROR')
    expect(sanitizeTraceErrorCode(undefined)).toBeNull()
  })

  it('hashes conversation ids to a fixed-length non-reversible prefix', () => {
    const hash = hashConversationId('conv-123')
    expect(hash).toMatch(/^[0-9a-f]{16}$/)
    expect(hash).toBe(hashConversationId('conv-123'))
    expect(hash).not.toBe(hashConversationId('conv-124'))
    expect(hash).not.toContain('conv')
  })
})

describe('computeCacheHitRatio', () => {
  it('uses the cached share of prompt tokens when cache <= prompt', () => {
    expect(computeCacheHitRatio(1000, 800)).toBe(0.8)
    expect(computeCacheHitRatio(1000, 0)).toBe(0)
  })

  it('treats prompt as cache-exclusive when cache exceeds prompt', () => {
    expect(computeCacheHitRatio(200, 800)).toBe(0.8)
  })

  it('returns null without usage', () => {
    expect(computeCacheHitRatio(0, 0)).toBeNull()
    expect(computeCacheHitRatio(Number.NaN, -1)).toBeNull()
  })
})

describe('measureToolOutput', () => {
  it('measures utf8 bytes of strings and content blocks', () => {
    expect(measureToolOutput('héllo')).toEqual({ outputBytes: 6, truncated: false })
    expect(
      measureToolOutput({
        content: [
          { type: 'text', text: 'ab' },
          { type: 'text', text: 'c' }
        ]
      })
    ).toEqual({ outputBytes: 3, truncated: false })
    expect(measureToolOutput({ a: 1 })).toEqual({ outputBytes: 7, truncated: false })
    expect(measureToolOutput(undefined)).toEqual({ outputBytes: 0, truncated: false })
  })

  it('detects truncation markers', () => {
    expect(measureToolOutput('xxxx…[truncated]').truncated).toBe(true)
    expect(measureToolOutput('xxxx\n[truncated]').truncated).toBe(true)
  })
})

describe('TurnWaterfallRecorder', () => {
  it('records a multi-step Pi-style waterfall with deterministic timings', () => {
    const { recorder, clock } = createRecorder()
    recorder.begin({
      turnId: 'turn-1',
      conversationId: 'conv-1',
      executor: 'pi',
      provider: 'openai',
      model: 'gpt-5',
      admittedAt: clock.now() - 12
    })
    clock.advance(30)
    recorder.addContextPrep('turn-1', 30)
    recorder.bindRun('turn-1', 'run-1')
    clock.advance(5)
    recorder.markRuntimeReady('run-1', { runtimeReadyMs: 5, warmPoolHit: true })

    recorder.beginStep('run-1', 1)
    clock.advance(200)
    recorder.markStepFirstToken('run-1')
    clock.advance(300)
    recorder.endStepLlm('run-1', { promptTokens: 1000, completionTokens: 50, cacheReadTokens: 0 })

    recorder.beginTool('run-1', 'call-1', 'file.read')
    clock.advance(40)
    recorder.addToolApprovalWait('run-1', 'call-1', 25)
    clock.advance(10)
    recorder.endTool('run-1', 'call-1', { isError: false, outputBytes: 128, truncated: false })

    clock.advance(15) // host/worker loop overhead before step 2
    recorder.beginStep('run-1', 2)
    clock.advance(100)
    recorder.markStepFirstToken('run-1')
    clock.advance(100)
    recorder.endStepLlm('run-1', { promptTokens: 1200, completionTokens: 80, cacheReadTokens: 960 })

    clock.advance(5)
    const trace = recorder.finish('turn-1', {
      status: 'completed',
      provider: 'openai',
      model: 'gpt-5',
      ttftMs: 240,
      rawDeltas: 17
    })!

    expect(trace.schemaVersion).toBe(TURN_TRACE_SCHEMA_VERSION)
    expect(trace.admitMs).toBe(12)
    expect(trace.contextPrepMs).toBe(30)
    expect(trace.runtimeReadyMs).toBe(5)
    expect(trace.warmPoolHit).toBe(true)
    expect(trace.ttftMs).toBe(240)
    expect(trace.rawDeltas).toBe(17)
    expect(trace.modelSteps).toBe(2)
    expect(trace.toolCallCount).toBe(1)
    expect(trace.totalMs).toBe(30 + 5 + 500 + 50 + 15 + 200 + 5)

    const [step1, step2] = trace.steps
    expect(step1).toMatchObject({
      step: 1,
      llmRequestMs: 500,
      llmTtftMs: 200,
      interStepGapMs: null,
      toolExecMs: 25,
      approvalWaitMs: 25,
      cacheHitRatio: 0
    })
    expect(step1!.toolCalls).toEqual([
      {
        toolId: 'file.read',
        durationMs: 25,
        approvalWaitMs: 25,
        isError: false,
        errorCode: null,
        outputBytes: 128,
        truncated: false
      }
    ])
    // Gap is measured from the last tool end (not the previous LLM end) to the next request.
    expect(step2).toMatchObject({ step: 2, interStepGapMs: 15, llmTtftMs: 100, cacheHitRatio: 0.8 })
    expect(trace.approvalWaitMs).toBe(25)

    const summary = computeTurnSummary(trace)
    expect(summary.multiStepCacheHitRatio).toBe(0.8)
    expect(summary.interStepGapMaxMs).toBe(15)
  })

  it('never records prompt/assistant/tool text or local paths', () => {
    const lag = { lagMs: 70, at: 0 }
    const { recorder, clock } = createRecorder({ lagProvider: () => lag })
    lag.at = clock.now() + 1
    const secret = 'sk-SECRET-TOKEN-1234567890'
    const localPath = '/Users/alice/projects/secret-plan.md'
    recorder.begin({
      turnId: 'turn-privacy',
      conversationId: `conversation about ${secret}`,
      executor: 'codex',
      provider: localPath,
      model: `model ${secret}`
    })
    recorder.bindRun('turn-privacy', 'run-p')
    recorder.beginStep('run-p', 1)
    clock.advance(2)
    recorder.beginTool('run-p', 'call-p', `Read ${localPath}`)
    recorder.endTool('run-p', 'call-p', {
      isError: true,
      errorCode: `TOOL_EXECUTION_FAILED: cannot open ${localPath} (${secret})`,
      ...measureToolOutput(`contents of ${localPath}: ${secret}`)
    })
    recorder.endStepLlm('run-p')
    const trace = recorder.finish('turn-privacy', {
      status: 'failed',
      errorCode: `Something broke in ${localPath}`,
      provider: `${localPath}/provider`,
      model: secret.replace(/-/g, ' ')
    })!

    const serialized = JSON.stringify(trace)
    expect(serialized).not.toContain(secret)
    expect(serialized).not.toContain('/Users/')
    expect(serialized).not.toContain('secret-plan')
    expect(serialized).not.toContain('conversation about')
    expect(trace.provider).toBeNull()
    expect(trace.model).toBeNull()
    expect(trace.errorCode).toBe('ERROR')
    expect(trace.steps[0]!.toolCalls[0]).toMatchObject({
      toolId: 'tool',
      isError: true,
      errorCode: 'TOOL_EXECUTION_FAILED'
    })
    expect(trace.mainLoopLagMaxMs).toBe(70)

    // Only allow-listed keys can appear on a record.
    expect(Object.keys(trace).sort()).toEqual(
      [
        'schemaVersion',
        'turnId',
        'conversationIdHash',
        'executor',
        'provider',
        'model',
        'status',
        'errorCode',
        'recovered',
        'startedAt',
        'endedAt',
        'admitMs',
        'contextPrepMs',
        'runtimeReadyMs',
        'warmPoolHit',
        'ttftMs',
        'totalMs',
        'approvalWaitMs',
        'modelSteps',
        'toolCallCount',
        'steps',
        'mainLoopLagMaxMs',
        'coalescedFrames',
        'rawDeltas',
        'persistFlushCount',
        'persistMaxMs'
      ].sort()
    )
  })

  it('is a no-op for untraced turns and runs', () => {
    const { recorder } = createRecorder()
    recorder.addContextPrep('missing', 10)
    recorder.beginStep('missing-run', 1)
    recorder.beginTool('missing-run', 'c', 'bash')
    recorder.endTool('missing-run', 'c', { isError: false })
    recorder.recordStreamFrame('missing')
    recorder.recordPersist('missing', 5)
    expect(recorder.isRunTraced('missing-run')).toBe(false)
    expect(recorder.finish('missing', { status: 'completed' })).toBeNull()
    expect(recorder.getRecent()).toEqual([])
  })

  it('caps the ring buffer and returns the most recent turns oldest-first', () => {
    const { recorder } = createRecorder({ capacity: 3 })
    for (let i = 0; i < 5; i += 1) {
      recorder.begin({ turnId: `t${i}`, conversationId: 'c', executor: 'pi' })
      recorder.finish(`t${i}`, { status: 'completed' })
    }
    expect(recorder.getRecent().map((trace) => trace.turnId)).toEqual(['t2', 't3', 't4'])
    expect(recorder.getRecent(2).map((trace) => trace.turnId)).toEqual(['t3', 't4'])
    // Returned records are copies.
    recorder.getRecent()[0]!.turnId = 'mutated'
    expect(recorder.getRecent()[0]!.turnId).toBe('t2')
  })

  it('tracks persist flushes, stream frames and durable approval waits', () => {
    const { recorder, clock } = createRecorder()
    recorder.begin({
      turnId: 't',
      conversationId: 'c',
      executor: 'pi',
      recovered: true,
      admittedAt: 1
    })
    recorder.bindRun('t', 'r')
    recorder.beginStep('r', 1)
    recorder.recordStreamFrame('t')
    recorder.recordStreamFrame('t')
    recorder.recordPersist('t', 12)
    recorder.recordPersist('t', 48)
    recorder.recordPersist('t', 7)
    recorder.markApprovalPending('t')
    clock.advance(5000)
    recorder.markApprovalResolved('t')
    recorder.markApprovalPending('t')
    clock.advance(100)
    const trace = recorder.finish('t', {
      status: 'cancelled',
      errorCode: 'WORKSPACE_TURN_CANCELLED'
    })!
    expect(trace.coalescedFrames).toBe(2)
    expect(trace.persistFlushCount).toBe(3)
    expect(trace.persistMaxMs).toBe(48)
    expect(trace.steps[0]!.approvalWaitMs).toBe(5100)
    expect(trace.recovered).toBe(true)
    expect(trace.admitMs).toBeNull()
    expect(trace.errorCode).toBe('WORKSPACE_TURN_CANCELLED')
  })

  it('keeps the first runtime readiness report and ignores lag from before the turn', () => {
    const { recorder } = createRecorder({ lagProvider: () => ({ lagMs: 400, at: 1 }) })
    recorder.begin({ turnId: 't', conversationId: 'c', executor: 'pi' })
    recorder.bindRun('t', 'r1')
    recorder.markRuntimeReady('r1', { runtimeReadyMs: 900, warmPoolHit: false })
    recorder.bindRun('t', 'r2')
    recorder.markRuntimeReady('r2', { runtimeReadyMs: 1, warmPoolHit: true })
    const trace = recorder.finish('t', { status: 'completed' })!
    expect(trace.runtimeReadyMs).toBe(900)
    expect(trace.warmPoolHit).toBe(false)
    expect(trace.mainLoopLagMaxMs).toBe(0)
    expect(recorder.isRunTraced('r1')).toBe(false)
  })

  it('appends NDJSON lines asynchronously when a trace file is configured', async () => {
    const { recorder, lines } = createRecorder({ traceFile: () => '/tmp/trace.jsonl' })
    recorder.begin({ turnId: 'a', conversationId: 'c', executor: 'claude' })
    recorder.finish('a', { status: 'completed' })
    recorder.begin({ turnId: 'b', conversationId: 'c', executor: 'claude' })
    recorder.finish('b', { status: 'failed', errorCode: 'PROVIDER_TIMEOUT' })
    expect(lines).toHaveLength(0) // not written synchronously
    await recorder.flush()
    expect(lines.map((entry) => entry.file)).toEqual(['/tmp/trace.jsonl', '/tmp/trace.jsonl'])
    const parsed = lines.map((entry) => {
      expect(entry.line.endsWith('\n')).toBe(true)
      return JSON.parse(entry.line)
    })
    expect(parsed.map((trace) => trace.turnId)).toEqual(['a', 'b'])
    expect(parsed[1].errorCode).toBe('PROVIDER_TIMEOUT')
  })

  it('swallows NDJSON write failures without affecting the ring buffer', async () => {
    const { recorder } = createRecorder({
      traceFile: () => '/nonexistent/trace.jsonl',
      appendLine: async () => {
        throw new Error('EACCES')
      }
    })
    recorder.begin({ turnId: 'a', conversationId: 'c', executor: 'pi' })
    expect(() => recorder.finish('a', { status: 'completed' })).not.toThrow()
    await recorder.flush()
    expect(recorder.exportFailures).toBe(1)
    expect(recorder.getRecent()).toHaveLength(1)
  })

  it('writes nothing when no trace file is configured', async () => {
    const { recorder, lines } = createRecorder()
    recorder.begin({ turnId: 'a', conversationId: 'c', executor: 'pi' })
    recorder.finish('a', { status: 'completed' })
    await recorder.flush()
    expect(lines).toHaveLength(0)
  })
})

describe('diagnoseTurnBottlenecks', () => {
  it('flags slow gaps, low multi-step cache and cold starts', () => {
    const { recorder, clock } = createRecorder()
    recorder.begin({ turnId: 't', conversationId: 'c', executor: 'pi' })
    recorder.bindRun('t', 'r')
    recorder.markRuntimeReady('r', { runtimeReadyMs: 2000, warmPoolHit: false })
    recorder.beginStep('r', 1)
    clock.advance(10)
    recorder.endStepLlm('r', { promptTokens: 1000, cacheReadTokens: 0 })
    clock.advance(120)
    recorder.beginStep('r', 2)
    clock.advance(10)
    recorder.endStepLlm('r', { promptTokens: 1000, cacheReadTokens: 100 })
    const trace = recorder.finish('t', { status: 'completed' })!
    const codes = diagnoseTurnBottlenecks(trace).map((finding) => finding.code)
    expect(codes).toEqual(
      expect.arrayContaining([
        'INTER_STEP_GAP_HIGH',
        'MULTI_STEP_CACHE_LOW',
        'RUNTIME_READY_SLOW',
        'WARM_POOL_MISS'
      ])
    )
    expect(codes).not.toContain('TOOL_ERROR_RATE_HIGH')
  })
})
