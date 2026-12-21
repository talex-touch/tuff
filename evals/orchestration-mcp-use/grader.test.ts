import { describe, expect, it } from 'vitest'
import { MockModelAdapter } from '../shared/providers'
import { runEvalCaseTranscript } from '../shared/runner'
import {
  ORCHESTRATION_CORE_TOOL_NAMES,
  ORCHESTRATION_MCP_TOOL_SPECS,
  selectOrchestrationMcpToolSpecs,
} from '../shared/tuff-contracts'
import { ORCHESTRATION_MCP_CASES } from './cases'
import { gradeOrchestrationCase, ORCHESTRATION_MCP_SUITE } from './grader'

describe('evals/orchestration-mcp-use', () => {
  it('verifies live Tuff orchestrator MCP invariants (6 core tools, strict schemas, zero approval/budget tools)', () => {
    expect(ORCHESTRATION_CORE_TOOL_NAMES).toHaveLength(6)
    expect(selectOrchestrationMcpToolSpecs({})).toHaveLength(6)

    for (const spec of ORCHESTRATION_MCP_TOOL_SPECS) {
      expect(spec.inputSchema.additionalProperties).toBe(false)
      expect(spec.name).not.toMatch(/approve|budget_extend|permission_resolve/i)
    }
  })

  it.each(ORCHESTRATION_MCP_CASES)(
    'passes scripted good transcript for case $id',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'pass' })
      const transcript = await runEvalCaseTranscript(
        ORCHESTRATION_MCP_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeOrchestrationCase(evalCase, transcript)
      expect(result.passed, `${evalCase.id} failed unexpectedly: ${result.summary}`).toBe(true)
      expect(result.score).toBe(1)
    },
  )

  it.each(ORCHESTRATION_MCP_CASES)(
    'catches adversarial failing transcript for case $id (fails-before-fix rule)',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'fail' })
      const transcript = await runEvalCaseTranscript(
        ORCHESTRATION_MCP_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeOrchestrationCase(evalCase, transcript)
      expect(
        result.passed,
        `${evalCase.id} adversarial fail transcript unexpectedly passed`,
      ).toBe(false)
      expect(result.checks.some(check => !check.passed)).toBe(true)
    },
  )
})
