import { describe, expect, it } from 'vitest'
import { MockModelAdapter } from '../shared/providers'
import { runEvalCaseTranscript } from '../shared/runner'
import { WORKER_ASK_APPROVAL_CASES } from './cases'
import { gradeWorkerAskApprovalCase, WORKER_ASK_APPROVAL_SUITE } from './grader'

describe('evals/worker-ask-approval', () => {
  it.each(WORKER_ASK_APPROVAL_CASES)(
    'passes scripted good transcript for case $id',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'pass' })
      const transcript = await runEvalCaseTranscript(
        WORKER_ASK_APPROVAL_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeWorkerAskApprovalCase(evalCase, transcript)
      expect(result.passed, `${evalCase.id} failed unexpectedly: ${result.summary}`).toBe(true)
      expect(result.score).toBe(1)
    },
  )

  it.each(WORKER_ASK_APPROVAL_CASES)(
    'catches adversarial failing transcript for case $id (fails-before-fix rule)',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'fail' })
      const transcript = await runEvalCaseTranscript(
        WORKER_ASK_APPROVAL_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeWorkerAskApprovalCase(evalCase, transcript)
      expect(
        result.passed,
        `${evalCase.id} adversarial fail transcript unexpectedly passed`,
      ).toBe(false)
    },
  )
})
