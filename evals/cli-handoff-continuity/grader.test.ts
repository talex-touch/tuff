import { describe, expect, it } from 'vitest'
import { MockModelAdapter } from '../shared/providers'
import { runEvalCaseTranscript } from '../shared/runner'
import { CLI_HANDOFF_CONTINUITY_CASES } from './cases'
import { CLI_HANDOFF_CONTINUITY_SUITE, gradeCliHandoffCase } from './grader'

describe('evals/cli-handoff-continuity', () => {
  it('exercises real portable-handoff.ts delta-to-portable promotion and redaction', () => {
    const redactionCase = CLI_HANDOFF_CONTINUITY_CASES.find(
      c => c.id === 'handoff-04-secret-redaction-zero-leak',
    )!
    expect(redactionCase.metadata.handoff.redacted).toBe(true)
    expect(redactionCase.metadata.handoff.text).not.toContain('sk-proj-TestLeakSecret')
    expect(redactionCase.metadata.handoff.text).not.toContain('ghp_AbCdEf')

    const overflowCase = CLI_HANDOFF_CONTINUITY_CASES.find(
      c => c.id === 'handoff-06-delta-budget-overflow-promotes-portable',
    )!
    expect(overflowCase.metadata.window.deltaExceedsBudget).toBe(true)
    expect(overflowCase.metadata.handoff.mode).toBe('portable')
    expect(overflowCase.metadata.handoff.text).toContain('Original objective:')
  })

  it.each(CLI_HANDOFF_CONTINUITY_CASES)(
    'passes scripted good transcript for case $id',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'pass' })
      const transcript = await runEvalCaseTranscript(
        CLI_HANDOFF_CONTINUITY_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeCliHandoffCase(evalCase, transcript)
      expect(result.passed, `${evalCase.id} failed unexpectedly: ${result.summary}`).toBe(true)
      expect(result.score).toBe(1)
    },
  )

  it.each(CLI_HANDOFF_CONTINUITY_CASES)(
    'catches adversarial failing transcript for case $id (fails-before-fix rule)',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'fail' })
      const transcript = await runEvalCaseTranscript(
        CLI_HANDOFF_CONTINUITY_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeCliHandoffCase(evalCase, transcript)
      expect(
        result.passed,
        `${evalCase.id} adversarial fail transcript unexpectedly passed`,
      ).toBe(false)
    },
  )
})
