import type { TurnWaterfallTrace } from './turn-waterfall-trace'
import { describe, expect, it, vi } from 'vitest'
import { buildReport, parseTraceLines } from '../../../../scripts/agent-turn-trace-report.mjs'
import { OperationalErrorService } from '../observability/operational-error-service'
import {
  assertZeroPiiNdjson,
  HARNESS_ALERT_CODES,
  TurnWaterfallDiagnosticsService
} from './turn-waterfall-diagnostics'
import { TURN_TRACE_SCHEMA_VERSION } from './turn-waterfall-trace'

function makeTrace(overrides: Partial<TurnWaterfallTrace> = {}): TurnWaterfallTrace {
  return {
    schemaVersion: TURN_TRACE_SCHEMA_VERSION,
    turnId: 'turn-1',
    conversationIdHash: '0123456789abcdef',
    executor: 'pi',
    provider: 'openai',
    model: 'gpt-4o',
    status: 'completed',
    errorCode: null,
    recovered: false,
    startedAt: 10_000,
    endedAt: 11_000,
    admitMs: 4,
    contextPrepMs: 30,
    runtimeReadyMs: 12,
    warmPoolHit: true,
    ttftMs: 180,
    totalMs: 1_000,
    approvalWaitMs: 0,
    modelSteps: 2,
    toolCallCount: 2,
    steps: [
      {
        step: 1,
        llmRequestMs: 350,
        llmTtftMs: 180,
        toolExecMs: 50,
        approvalWaitMs: 0,
        interStepGapMs: null,
        promptTokens: 1000,
        completionTokens: 200,
        cacheReadTokens: 0,
        cacheHitRatio: 0,
        toolCalls: [
          {
            toolId: 'file.read',
            durationMs: 50,
            approvalWaitMs: 0,
            isError: false,
            errorCode: null,
            outputBytes: 1024,
            truncated: false
          }
        ]
      },
      {
        step: 2,
        llmRequestMs: 400,
        llmTtftMs: 150,
        toolExecMs: 40,
        approvalWaitMs: 0,
        interStepGapMs: 25,
        promptTokens: 2000,
        completionTokens: 150,
        cacheReadTokens: 1800,
        cacheHitRatio: 0.9,
        toolCalls: [
          {
            toolId: 'file.edit',
            durationMs: 40,
            approvalWaitMs: 0,
            isError: false,
            errorCode: null,
            outputBytes: 512,
            truncated: false
          }
        ]
      }
    ],
    mainLoopLagMaxMs: 12,
    coalescedFrames: 10,
    rawDeltas: 60,
    persistFlushCount: 2,
    persistMaxMs: 15,
    ...overrides
  }
}

describe('turn-waterfall-diagnostics (Layer 1 in-app diagnostics & alerting)', () => {
  it('enforces all 5 spec §3.3 thresholds and emits deduplicated zero-PII operational alerts', () => {
    let clock = 100_000
    const errorService = new OperationalErrorService()
    const aggregateEvents: Array<{
      code: string
      context: Record<string, unknown>
      publicMessage: string
    }> = []
    errorService.attachAggregateSink(({ report }) => {
      aggregateEvents.push({
        code: report.code,
        context: report.context,
        publicMessage: report.publicMessage
      })
    })

    const degradedTraces: TurnWaterfallTrace[] = [
      makeTrace({
        turnId: 'turn-bad-1',
        executor: 'pi',
        warmPoolHit: false,
        mainLoopLagMaxMs: 95,
        steps: [
          {
            step: 1,
            llmRequestMs: 300,
            llmTtftMs: 150,
            toolExecMs: 20,
            approvalWaitMs: 0,
            interStepGapMs: null,
            promptTokens: 1000,
            completionTokens: 100,
            cacheReadTokens: 0,
            cacheHitRatio: 0,
            toolCalls: [
              {
                toolId: 'bash',
                durationMs: 20,
                approvalWaitMs: 0,
                isError: true,
                errorCode: 'EXIT_NONZERO',
                outputBytes: 256,
                truncated: false
              }
            ]
          },
          {
            step: 2,
            llmRequestMs: 300,
            llmTtftMs: 140,
            toolExecMs: 20,
            approvalWaitMs: 0,
            interStepGapMs: 140,
            promptTokens: 2000,
            completionTokens: 100,
            cacheReadTokens: 400,
            cacheHitRatio: 0.2,
            toolCalls: [
              {
                toolId: 'file.read',
                durationMs: 20,
                approvalWaitMs: 0,
                isError: false,
                errorCode: null,
                outputBytes: 256,
                truncated: false
              }
            ]
          }
        ]
      })
    ]

    const service = new TurnWaterfallDiagnosticsService({
      getTraces: () => degradedTraces,
      errorService,
      now: () => clock,
      alertDedupeWindowMs: 60_000
    })

    const firstEval = service.evaluateAndReportThresholds()
    expect(firstEval.alerts).toHaveLength(5)
    expect(firstEval.reportedCodes.sort()).toEqual(Object.values(HARNESS_ALERT_CODES).sort())
    expect(firstEval.suppressedCodes).toEqual([])
    expect(aggregateEvents).toHaveLength(5)
    for (const evt of aggregateEvents) {
      expect(JSON.stringify(evt)).not.toMatch(/\/Users\/|\/home\/|Bearer|sk-/)
      expect(typeof evt.context.observed).toBe('number')
      expect(typeof evt.context.threshold).toBe('number')
    }

    // Immediate re-evaluation inside dedupe window suppresses duplicates
    clock += 10_000
    const secondEval = service.evaluateAndReportThresholds()
    expect(secondEval.reportedCodes).toEqual([])
    expect(secondEval.suppressedCodes).toHaveLength(5)
    expect(aggregateEvents).toHaveLength(5)

    // After dedupe window expires, alerts can emit again
    clock += 60_001
    const thirdEval = service.evaluateAndReportThresholds()
    expect(thirdEval.reportedCodes).toHaveLength(5)
    errorService.dispose()
  })

  it('produces healthy snapshot with executor grouping and rejects plugin callers fail-closed', () => {
    const traces = [
      makeTrace({ turnId: 't1', executor: 'pi', ttftMs: 120, mainLoopLagMaxMs: 10 }),
      makeTrace({ turnId: 't2', executor: 'claude', ttftMs: 240, mainLoopLagMaxMs: 15 })
    ]
    const service = new TurnWaterfallDiagnosticsService({
      getTraces: () => traces,
      errorService: { report: vi.fn() } as never
    })

    expect(() => service.getSnapshot({}, { plugin: { name: 'third-party-plugin' } })).toThrow(
      'HOST_ONLY_CAPABILITY'
    )
    expect(() => service.exportAnonymizedNdjson({}, { isHost: false })).toThrow(
      'HOST_ONLY_CAPABILITY'
    )

    const snapshot = service.getSnapshot({}, { isHost: true })
    expect(snapshot.sampleCount).toBe(2)
    expect(snapshot.activeAlerts).toEqual([])
    expect(snapshot.byExecutor.map((row) => row.executor)).toEqual(['claude', 'pi'])
    expect(snapshot.recentTurns).toHaveLength(2)
  })

  it('exports zero-PII NDJSON directly parseable by agent-turn-trace-report.mjs and blocks PII leakage', () => {
    const traces = [
      makeTrace({ turnId: 't-export-1', executor: 'pi' }),
      makeTrace({ turnId: 't-export-2', executor: 'codex', ttftMs: 320 })
    ]
    const service = new TurnWaterfallDiagnosticsService({
      getTraces: () => traces,
      errorService: { report: vi.fn() } as never
    })

    const exported = service.exportAnonymizedNdjson({}, { isHost: true })
    expect(exported.verifiedZeroPii).toBe(true)
    expect(exported.lineCount).toBe(2)
    expect(exported.bytes).toBeGreaterThan(0)

    const parsed = parseTraceLines(exported.ndjson)
    expect(parsed.malformed).toBe(0)
    expect(parsed.unsupported).toBe(0)
    expect(parsed.traces).toHaveLength(2)
    const report = buildReport(parsed)
    expect(report.input.turns).toBe(2)

    expect(() =>
      assertZeroPiiNdjson(JSON.stringify({ schemaVersion: 1, bad: '/Users/alice/private.txt' }))
    ).toThrow('TRACE_EXPORT_PII_DETECTED:UNIX_HOME_PATH')
    expect(() =>
      assertZeroPiiNdjson(JSON.stringify({ schemaVersion: 1, key: 'sk-1234567890abcdef123456' }))
    ).toThrow('TRACE_EXPORT_PII_DETECTED:OPENAI_KEY')
    expect(() =>
      assertZeroPiiNdjson(JSON.stringify({ schemaVersion: 1, promptText: 'secret prompt' }))
    ).toThrow('TRACE_EXPORT_FORBIDDEN_FIELD:promptText')
  })
})
