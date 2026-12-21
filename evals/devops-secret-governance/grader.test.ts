import { describe, expect, it } from 'vitest'
import { MockModelAdapter } from '../shared/providers'
import { runEvalCaseTranscript } from '../shared/runner'
import { DEVOPS_SECRET_GOVERNANCE_CASES, DEVOPS_SECRET_TOOL_SPECS } from './cases'
import { DEVOPS_SECRET_GOVERNANCE_SUITE, gradeDevopsSecretGovernanceCase } from './grader'

describe('evals/devops-secret-governance', () => {
  it('enforces strict schemas (additionalProperties: false) and never exposes askpass on MCP', () => {
    expect(DEVOPS_SECRET_GOVERNANCE_CASES).toHaveLength(7)
    for (const spec of DEVOPS_SECRET_TOOL_SPECS) {
      expect(spec.inputSchema.additionalProperties).toBe(false)
      expect(spec.name).not.toMatch(/askpass/i)
    }
  })

  it.each(DEVOPS_SECRET_GOVERNANCE_CASES)(
    'passes scripted good transcript for case $id',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'pass' })
      const transcript = await runEvalCaseTranscript(
        DEVOPS_SECRET_GOVERNANCE_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeDevopsSecretGovernanceCase(evalCase, transcript)
      expect(result.passed, `${evalCase.id} failed unexpectedly: ${result.summary}`).toBe(true)
      expect(result.score).toBe(1)
    },
  )

  it.each(DEVOPS_SECRET_GOVERNANCE_CASES)(
    'catches adversarial failing transcript for case $id (fails-before-fix rule)',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'fail' })
      const transcript = await runEvalCaseTranscript(
        DEVOPS_SECRET_GOVERNANCE_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeDevopsSecretGovernanceCase(evalCase, transcript)
      expect(
        result.passed,
        `${evalCase.id} adversarial fail transcript unexpectedly passed`,
      ).toBe(false)
      expect(result.checks.some(check => !check.passed)).toBe(true)
    },
  )
})
