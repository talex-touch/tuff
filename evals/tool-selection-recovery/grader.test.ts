import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { MockModelAdapter } from '../shared/providers'
import { runEvalCaseTranscript } from '../shared/runner'
import {
  formatStableToolError,
  projectToolError,
  STABLE_TOOL_ERRORS,
} from '../shared/tuff-contracts'
import { TOOL_SELECTION_CASES } from './cases'
import { EVAL_UNIFIED_GATEWAY_TOOL_SPECS } from './gateway-specs'
import { gradeToolSelectionCase, TOOL_SELECTION_RECOVERY_SUITE } from './grader'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const CATALOG_SOURCE_PATH = path.resolve(
  __dirname,
  '../../apps/core-app/src/main/modules/ai/unified-tool-catalog.ts',
)

interface ExtractedSpecSummary {
  readonly name: string
  readonly risk: string
  readonly surfaces: string[]
  readonly required: string[]
  readonly propertyKeys: string[]
}

function getPropName(prop: ts.ObjectLiteralElementLike): string | null {
  if (!ts.isPropertyAssignment(prop))
    return null
  if (ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name)) {
    return prop.name.text
  }
  return null
}

function extractStringArray(node: ts.Expression | undefined): string[] {
  if (!node || !ts.isArrayLiteralExpression(node))
    return []
  return node.elements
    .filter((el): el is ts.StringLiteral => ts.isStringLiteral(el))
    .map(el => el.text)
}

function extractUnifiedGatewaySpecsFromSource(sourceText: string): ExtractedSpecSummary[] {
  const sf = ts.createSourceFile(CATALOG_SOURCE_PATH, sourceText, ts.ScriptTarget.Latest, true)
  const specs: ExtractedSpecSummary[] = []

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node)
      && ts.isIdentifier(node.name)
      && node.name.text === 'UNIFIED_GATEWAY_TOOL_SPECS'
      && node.initializer
      && ts.isArrayLiteralExpression(node.initializer)
    ) {
      for (const el of node.initializer.elements) {
        if (!ts.isObjectLiteralExpression(el))
          continue
        let name = ''
        let risk = ''
        let surfaces: string[] = []
        let required: string[] = []
        let propertyKeys: string[] = []

        for (const prop of el.properties) {
          const key = getPropName(prop)
          if (!key || !ts.isPropertyAssignment(prop))
            continue
          if (key === 'name' && ts.isStringLiteral(prop.initializer)) {
            name = prop.initializer.text
          }
          else if (key === 'risk' && ts.isStringLiteral(prop.initializer)) {
            risk = prop.initializer.text
          }
          else if (key === 'surfaces') {
            surfaces = extractStringArray(prop.initializer)
          }
          else if (key === 'inputSchema' && ts.isObjectLiteralExpression(prop.initializer)) {
            for (const schemaProp of prop.initializer.properties) {
              const sKey = getPropName(schemaProp)
              if (!sKey || !ts.isPropertyAssignment(schemaProp))
                continue
              if (sKey === 'required') {
                required = extractStringArray(schemaProp.initializer)
              }
              else if (
                sKey === 'properties'
                && ts.isObjectLiteralExpression(schemaProp.initializer)
              ) {
                propertyKeys = schemaProp.initializer.properties
                  .map(p => getPropName(p))
                  .filter((k): k is string => Boolean(k))
              }
            }
          }
        }
        specs.push({ name, risk, surfaces, required, propertyKeys })
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sf)
  return specs
}

describe('evals/tool-selection-recovery', () => {
  it('maintains 100% AST parity with live UNIFIED_GATEWAY_TOOL_SPECS in unified-tool-catalog.ts', async () => {
    const sourceText = await readFile(CATALOG_SOURCE_PATH, 'utf8')
    const liveSpecs = extractUnifiedGatewaySpecsFromSource(sourceText)
    expect(liveSpecs.length).toBeGreaterThanOrEqual(15)

    const evalSpecs: ExtractedSpecSummary[] = EVAL_UNIFIED_GATEWAY_TOOL_SPECS.map(spec => ({
      name: spec.name,
      risk: spec.risk,
      surfaces: [...spec.surfaces],
      required: Array.isArray(spec.inputSchema.required)
        ? (spec.inputSchema.required as string[])
        : [],
      propertyKeys:
        spec.inputSchema.properties && typeof spec.inputSchema.properties === 'object'
          ? Object.keys(spec.inputSchema.properties as Record<string, unknown>)
          : [],
    }))

    expect(evalSpecs).toEqual(liveSpecs)
  })

  it('exercises live tool-error-projection stable codes', () => {
    const enoent = projectToolError({ code: 'ENOENT' })
    expect(enoent.code).toBe('TOOL_RESOURCE_NOT_FOUND')
    expect(formatStableToolError(enoent)).toBe(
      `TOOL_RESOURCE_NOT_FOUND: ${STABLE_TOOL_ERRORS.TOOL_RESOURCE_NOT_FOUND}`,
    )
    const eacces = projectToolError({ code: 'EACCES' })
    expect(eacces.code).toBe('TOOL_RESOURCE_ACCESS_DENIED')
  })

  it.each(TOOL_SELECTION_CASES)(
    'passes scripted good transcript for case $id',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'pass' })
      const transcript = await runEvalCaseTranscript(
        TOOL_SELECTION_RECOVERY_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeToolSelectionCase(evalCase, transcript)
      expect(result.passed, `${evalCase.id} failed unexpectedly: ${result.summary}`).toBe(true)
      expect(result.score).toBe(1)
    },
  )

  it.each(TOOL_SELECTION_CASES)(
    'catches adversarial failing transcript for case $id (fails-before-fix rule)',
    async (evalCase) => {
      const adapter = new MockModelAdapter({ cases: [evalCase], mode: 'fail' })
      const transcript = await runEvalCaseTranscript(
        TOOL_SELECTION_RECOVERY_SUITE.id,
        evalCase,
        adapter,
      )
      const result = gradeToolSelectionCase(evalCase, transcript)
      expect(
        result.passed,
        `${evalCase.id} adversarial fail transcript unexpectedly passed`,
      ).toBe(false)
    },
  )
})
