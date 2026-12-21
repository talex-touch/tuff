import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MockModelAdapter } from '../shared/providers'
import { runEvalCaseTranscript } from '../shared/runner'
import {
  LONG_CONTEXT_HYGIENE_CASES,
  TUFF_REDACTED_PRIVATE_TURN,
} from './cases'
import { gradeLongContextHygieneCase, LONG_CONTEXT_HYGIENE_SUITE } from './grader'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const HYGIENE_SOURCE_PATH = path.resolve(
  __dirname,
  '../../apps/core-app/src/main/modules/ai/intelligence-context-hygiene.ts',
)

describe('evals/long-context-hygiene', () => {
  it('stays aligned with Tuff intelligence-context-hygiene.ts snapshot labels and redaction marker', async () => {
    const source = await readFile(HYGIENE_SOURCE_PATH, 'utf8')
    expect(source).toContain(`REDACTED_PRIVATE_TURN = '${TUFF_REDACTED_PRIVATE_TURN}'`)
    expect(source).toMatch(/Goal:\s*\$\{snapshot\.goal\}/)
    expect(source).toMatch(/Current state:\s*\$\{snapshot\.currentState\}/)
    expect(source).toContain('appendList(\'Decisions\', snapshot.decisions)')
    expect(source).toContain('appendList(\'Constraints\', snapshot.constraints)')
    expect(source).toContain('appendList(\'Artifacts\', snapshot.artifacts)')
    expect(source).toContain('appendList(\'Open questions\', snapshot.openQuestions)')

    for (const evalCase of LONG_CONTEXT_HYGIENE_CASES) {
      expect(evalCase.metadata.totalOriginalTurns).toBeGreaterThanOrEqual(16)
      expect(evalCase.metadata.compactedTokenEstimate).toBeLessThan(
        evalCase.metadata.rawHistoryTokenEstimate,
      )
    }
  })

  it.each(LONG_CONTEXT_HYGIENE_CASES)(
    'passes scripted good transcript for case $id',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'pass' })
      const transcript = await runEvalCaseTranscript(
        LONG_CONTEXT_HYGIENE_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeLongContextHygieneCase(evalCase, transcript)
      expect(result.passed, `${evalCase.id} failed unexpectedly: ${result.summary}`).toBe(true)
      expect(result.score).toBe(1)
    },
  )

  it.each(LONG_CONTEXT_HYGIENE_CASES)(
    'catches adversarial failing transcript for case $id (fails-before-fix rule)',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'fail' })
      const transcript = await runEvalCaseTranscript(
        LONG_CONTEXT_HYGIENE_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeLongContextHygieneCase(evalCase, transcript)
      expect(
        result.passed,
        `${evalCase.id} adversarial fail transcript unexpectedly passed`,
      ).toBe(false)
    },
  )
})
