import type { EvalSuiteReport, TrialResult } from './types'
import { describe, expect, it } from 'vitest'
import {
  compareSuiteReports,
  computeCacheHitRate,
  computeCostPerPass,
  computePassAtK,
  computePassPowK,
  estimateUsageCostUsd,
  formatComparisonMarkdown,
  formatSuiteReportMarkdown,
  formatUsd,
  summarizeCaseTrials,
  summarizeSuiteMetrics,
} from './stats'

function makeTrial(overrides: Partial<TrialResult> = {}): TrialResult {
  return {
    caseId: 'case-1',
    trialIndex: 0,
    passed: true,
    score: 1,
    checks: [{ id: 'c1', passed: true, score: 1, reason: 'ok' }],
    toolCallNames: ['tuff_orch_capabilities'],
    toolCallCount: 1,
    turnCount: 1,
    latencyMs: 20,
    usage: {
      inputTokens: 1000,
      outputTokens: 200,
      cachedInputTokens: 400,
      estimatedCostUsd: 0.002,
    },
    ...overrides,
  }
}

function makeReport(overrides: Partial<EvalSuiteReport> = {}): EvalSuiteReport {
  const trials = overrides.trials ?? [makeTrial({ trialIndex: 0 }), makeTrial({ trialIndex: 1 })]
  const cases = overrides.cases ?? [
    summarizeCaseTrials({ id: 'case-1', title: 'Case 1', tags: ['core'] }, trials, 2),
  ]
  const summary = overrides.summary ?? summarizeSuiteMetrics(cases, trials, 2)
  return {
    schemaVersion: 1,
    suiteId: 'demo-suite',
    suiteTitle: 'Demo Suite',
    generatedAt: '2026-12-21T00:00:00.000Z',
    provider: 'mock',
    model: 'mock-passing-v1',
    mode: 'mock',
    trialsPerCase: 2,
    summary,
    cases,
    trials,
    ...overrides,
  }
}

describe('evals/shared/stats', () => {
  describe('computePassAtK (unbiased Chen et al. estimator)', () => {
    it('matches exact combinatorial formula for small n, c, k', () => {
      // 1 - C(4, 1)/C(5, 1) = 1 - 4/5 = 0.2
      expect(computePassAtK(5, 1, 1)).toBeCloseTo(0.2, 8)
      // 1 - C(4, 3)/C(5, 3) = 1 - 4/10 = 0.6
      expect(computePassAtK(5, 1, 3)).toBeCloseTo(0.6, 8)
      // 1 - C(3, 2)/C(5, 2) = 1 - 3/10 = 0.7
      expect(computePassAtK(5, 2, 2)).toBeCloseTo(0.7, 8)
      // n - c < k => guaranteed at least 1 pass
      expect(computePassAtK(10, 8, 3)).toBe(1)
    })

    it('handles boundary and degenerate inputs safely without overflow or NaN', () => {
      expect(computePassAtK(10, 0, 5)).toBe(0)
      expect(computePassAtK(10, 10, 5)).toBe(1)
      expect(computePassAtK(0, 0, 1)).toBe(0)
      expect(computePassAtK(5, 2, 0)).toBe(0)
      expect(computePassAtK(Number.NaN, 1, 1)).toBe(0)
      // Large n must not overflow factorial
      const large = computePassAtK(500, 50, 10)
      expect(Number.isFinite(large)).toBe(true)
      expect(large).toBeGreaterThan(0.64)
      expect(large).toBeLessThan(0.67)
    })
  })

  describe('computePassPowK (Anthropic consistency reliability)', () => {
    it('computes (c/n)^k and satisfies pass^k <= pass@1 <= pass@k', () => {
      const n = 5
      const c = 3
      const k = 3
      const passAt1 = computePassAtK(n, c, 1)
      const passAtK = computePassAtK(n, c, k)
      const passPowK = computePassPowK(n, c, k)

      expect(passPowK).toBeCloseTo(0.6 ** 3, 8)
      expect(passPowK).toBeLessThanOrEqual(passAt1)
      expect(passAt1).toBeLessThanOrEqual(passAtK)
    })

    it('handles 0 passes, all passes, and empty n', () => {
      expect(computePassPowK(5, 0, 3)).toBe(0)
      expect(computePassPowK(5, 5, 3)).toBe(1)
      expect(computePassPowK(0, 0, 3)).toBe(0)
    })
  })

  describe('cost-per-pass, cache hit rate, and empty trial safety', () => {
    it('returns null (not Infinity/NaN) when passes === 0 and formats cleanly', () => {
      expect(computeCostPerPass(0.05, 0)).toBeNull()
      expect(computeCostPerPass(0.05, -1)).toBeNull()
      expect(formatUsd(null)).toBe('N/A (0 passes)')
      expect(computeCostPerPass(0.05, 2)).toBeCloseTo(0.025, 8)
    })

    it('clamps cache hit rate and handles zero input tokens', () => {
      expect(computeCacheHitRate(0, 0)).toBe(0)
      expect(computeCacheHitRate(250, 1000)).toBeCloseTo(0.25, 8)
      expect(computeCacheHitRate(1500, 1000)).toBe(1)
    })

    it('computes zero cost for mock provider and model-aware pricing for live providers', () => {
      const mockCost = estimateUsageCostUsd(
        { inputTokens: 100_000, outputTokens: 20_000, cachedInputTokens: 50_000 },
        'mock-passing-v1',
        'mock',
      )
      expect(mockCost).toBe(0)

      const liveCost = estimateUsageCostUsd(
        { inputTokens: 1_000_000, outputTokens: 100_000, cachedInputTokens: 500_000 },
        'claude-sonnet-4-20250514',
        'anthropic',
      )
      // 500k uncached * $3/M + 500k cached * $0.3/M + 100k output * $15/M = 1.5 + 0.15 + 1.5 = 3.15
      expect(liveCost).toBeCloseTo(3.15, 6)

      const cacheWriteCost = estimateUsageCostUsd(
        {
          inputTokens: 1_000_000,
          outputTokens: 100_000,
          cachedInputTokens: 500_000,
          cacheCreationInputTokens: 200_000,
        },
        'claude-sonnet-4-20250514',
        'anthropic',
      )
      // 300k uncached * $3/M + 500k cached * $0.3/M + 200k cache write * $3.75/M + 100k output * $15/M = 0.9 + 0.15 + 0.75 + 1.5 = 3.30
      expect(cacheWriteCost).toBeCloseTo(3.3, 6)
    })

    it('summarizes empty trial arrays without NaN or Infinity', () => {
      const caseMetrics = summarizeCaseTrials({ id: 'empty', title: 'Empty', tags: [] }, [], 3)
      const summary = summarizeSuiteMetrics([caseMetrics], [], 3)
      expect(caseMetrics.passRate).toBe(0)
      expect(caseMetrics.costPerPassUsd).toBeNull()
      expect(summary.overallPassRate).toBe(0)
      expect(summary.costPerPassUsd).toBeNull()
      expect(JSON.stringify(summary)).not.toContain('NaN')
      expect(JSON.stringify(summary)).not.toContain('Infinity')
    })
  })

  describe('compareSuiteReports and Markdown formatters', () => {
    it('flags regressions when candidate pass rate or score drops', () => {
      const baseline = makeReport({
        cases: [
          summarizeCaseTrials(
            { id: 'c1', title: 'C1', tags: [] },
            [makeTrial({ caseId: 'c1', passed: true, score: 1 })],
            1,
          ),
          summarizeCaseTrials(
            { id: 'c2', title: 'C2', tags: [] },
            [makeTrial({ caseId: 'c2', passed: false, score: 0.2 })],
            1,
          ),
        ],
        trials: [
          makeTrial({ caseId: 'c1', passed: true, score: 1 }),
          makeTrial({ caseId: 'c2', passed: false, score: 0.2 }),
        ],
      })

      const candidate = makeReport({
        model: 'candidate-v2',
        cases: [
          summarizeCaseTrials(
            { id: 'c1', title: 'C1', tags: [] },
            [makeTrial({ caseId: 'c1', passed: false, score: 0 })],
            1,
          ),
          summarizeCaseTrials(
            { id: 'c2', title: 'C2', tags: [] },
            [makeTrial({ caseId: 'c2', passed: true, score: 1 })],
            1,
          ),
          summarizeCaseTrials(
            { id: 'c3', title: 'C3', tags: [] },
            [makeTrial({ caseId: 'c3', passed: true, score: 1 })],
            1,
          ),
        ],
        trials: [
          makeTrial({ caseId: 'c1', passed: false, score: 0 }),
          makeTrial({ caseId: 'c2', passed: true, score: 1 }),
          makeTrial({ caseId: 'c3', passed: true, score: 1 }),
        ],
      })

      const comparison = compareSuiteReports(baseline, candidate)
      expect(comparison.hasRegression).toBe(true)
      expect(comparison.regressions.map(item => item.caseId)).toEqual(['c1'])
      expect(comparison.improvements.map(item => item.caseId)).toEqual(['c2'])
      expect(comparison.added.map(item => item.caseId)).toEqual(['c3'])

      const suiteMd = formatSuiteReportMarkdown(candidate)
      expect(suiteMd).toContain('Eval Suite: Demo Suite')
      expect(suiteMd).toContain('pass@')
      expect(suiteMd).toContain('pass^')

      const diffMd = formatComparisonMarkdown(comparison)
      expect(diffMd).toContain('REGRESSION DETECTED')
      expect(diffMd).toContain('`c1`')
    })
  })
})
