/**
 * Universal ESM/CJS interop bridge for importing Tuff's real, Electron-free
 * TypeScript contract modules from `apps/core-app/` and `packages/utils/`.
 *
 * Root `package.json` uses `"type": "module"`, while `apps/core-app` and
 * `packages/utils` emit CommonJS under `tsx` and native ESM under Vitest.
 * `unwrapModule` resolves real exports identically under Vitest, `tsx`, and `tsc`.
 */

import * as portableHandoffNs from '../../apps/core-app/src/main/modules/ai/cli-runtime/portable-handoff'
import * as tokenEstimateNs from '../../apps/core-app/src/main/modules/ai/intelligence-token-estimate'
import * as sensitiveTextNs from '../../apps/core-app/src/main/modules/ai/sensitive-text'
import * as toolErrorProjectionNs from '../../apps/core-app/src/main/modules/ai/tool-error-projection'
import * as orchestratorMcpToolsNs from '../../apps/core-app/src/main/modules/mcp-host/orchestrator-mcp-tools'
import * as orchestrationErrorsNs from '../../apps/core-app/src/main/modules/session-orchestration/errors'
import * as orchestrationSkillDocNs from '../../apps/core-app/src/main/modules/session-orchestration/orchestration-skill-doc'
import * as sessionOrchestrationTypesNs from '../../packages/utils/types/session-orchestration'

function unwrapModule<T extends object>(mod: T, probeKey: keyof T): T {
  const record = mod as Record<string, unknown>
  if (Object.prototype.hasOwnProperty.call(record, probeKey) && record[String(probeKey)] !== undefined) {
    return mod
  }
  const maybeDefault = record.default
  if (
    maybeDefault
    && typeof maybeDefault === 'object'
    && Object.prototype.hasOwnProperty.call(maybeDefault, probeKey)
  ) {
    return maybeDefault as T
  }
  return mod
}

const sessionOrch = unwrapModule(sessionOrchestrationTypesNs, 'comparePermissionLevel')
const orchMcp = unwrapModule(orchestratorMcpToolsNs, 'ORCHESTRATION_MCP_TOOL_SPECS')
const orchSkill = unwrapModule(orchestrationSkillDocNs, 'generateOrchestrationSkillDoc')
const orchErrors = unwrapModule(orchestrationErrorsNs, 'validateJsonSchema')
const toolErr = unwrapModule(toolErrorProjectionNs, 'STABLE_TOOL_ERRORS')
const handoff = unwrapModule(portableHandoffNs, 'buildCliHandoffPrompt')
const sensitive = unwrapModule(sensitiveTextNs, 'containsCredentialLikeText')
const tokenEst = unwrapModule(tokenEstimateNs, 'estimateContextTokens')

export const {
  SESSION_PERMISSION_LEVELS,
  SessionOrchestrationErrorCode,
  comparePermissionLevel,
  isSessionPermissionLevel,
  isPermissionWithinCeiling,
} = sessionOrch

export const {
  ORCHESTRATION_CORE_TOOL_NAMES,
  ORCHESTRATION_CROSS_SESSION_TOOL_NAMES,
  ORCHESTRATION_MCP_TOOL_SPECS,
  isOrchestrationToolAuthorizedForContext,
  selectOrchestrationMcpToolSpecs,
} = orchMcp

export const {
  ORCHESTRATION_GUIDE_RESOURCE_URI,
  generateOrchestrationSkillDoc,
} = orchSkill

export const {
  redactOrchestrationText,
  validateJsonSchema,
} = orchErrors

export const {
  STABLE_TOOL_ERRORS,
  formatStableToolError,
  projectToolError,
  projectToolErrorCode,
} = toolErr

export const {
  DEFAULT_DELTA_HANDOFF_MAX_BYTES,
  DEFAULT_PORTABLE_HANDOFF_MAX_BYTES,
  buildCliHandoffPrompt,
  resolveCliHandoffWindow,
  sanitizeHandoffText,
  stripOpaqueVendorReasoningText,
} = handoff

export const {
  containsCredentialLikeText,
  containsLocalPathLikeText,
} = sensitive

export const {
  estimateContextTokens,
  normalizeContextTokenBudget,
} = tokenEst
