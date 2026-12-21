import type { AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'
import type { PartialSandboxUiState, SandboxUiSpec } from '@talex-touch/utils/intelligence/intelligence-ui'
import type { FormSpec, UiSpec, WidgetSpec } from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import {
  parsePartialSandboxUiArgs,
  parseSandboxUiEnvelope,
  SANDBOX_UI_RESULT_PREFIX,
} from '@talex-touch/utils/intelligence/intelligence-ui'
import {
  CHART_RESULT_PREFIX,
  FORM_RESULT_PREFIX,
  UI_RESULT_PREFIX,
  WIDGET_RESULT_PREFIX,
} from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import {
  extractStreamingOpenUiSpec,
  normalizeVersionedUiSpec,
} from '../components/intelligence-ui/schema-version'
import type { TxAiToolChartSpec } from '../types'

/** Only settled tool results can become interactive faces (except streaming sandbox UI). */
export function parseToolResult<T>(tool: AiToolCallPart, prefix: string): T | null {
  if (tool.status !== 'done' || !tool.output?.startsWith(prefix)) return null
  try {
    return JSON.parse(tool.output.slice(prefix.length)) as T
  }
  catch {
    return null
  }
}

function extractSandboxStreamingArgs(tool: AiToolCallPart): string {
  const input = typeof tool.input === 'string' ? tool.input : ''
  const logs = typeof tool.logs === 'string' ? tool.logs : ''
  if (input.trim().length > 0 && input.length >= logs.length) return input
  if (logs.trim().length > 0) return logs
  return input
}

export type TxAiToolFace =
  | { kind: 'chart'; spec: TxAiToolChartSpec }
  | { kind: 'form'; spec: FormSpec }
  | { kind: 'widget'; spec: WidgetSpec }
  | { kind: 'openui'; title?: string; spec: string; streaming?: boolean; schemaVersion?: string }
  | { kind: 'sandbox-ui'; spec: SandboxUiSpec | null; streaming: PartialSandboxUiState | null }

/** Built-in names and result envelopes share the agent-tools public protocol. */
export function toolFaceOf(tool: AiToolCallPart): TxAiToolFace | null {
  if (tool.name === 'tuff_render_chart' || tool.output?.startsWith(CHART_RESULT_PREFIX)) {
    const spec = parseToolResult<TxAiToolChartSpec>(tool, CHART_RESULT_PREFIX)
    if (spec && typeof spec.type === 'string' && Array.isArray(spec.labels) && Array.isArray(spec.series)) {
      return { kind: 'chart', spec }
    }
  }
  if (tool.name === 'tuff_render_form' || tool.output?.startsWith(FORM_RESULT_PREFIX)) {
    const spec = parseToolResult<FormSpec>(tool, FORM_RESULT_PREFIX)
    if (spec && Array.isArray(spec.fields)) {
      return { kind: 'form', spec }
    }
  }
  if (tool.name === 'tuff_render_widget' || tool.output?.startsWith(WIDGET_RESULT_PREFIX)) {
    const spec = parseToolResult<WidgetSpec>(tool, WIDGET_RESULT_PREFIX)
    if (spec && typeof spec.source === 'string' && spec.source) {
      return { kind: 'widget', spec }
    }
  }
  if (tool.name === 'tuff_render_ui' || tool.output?.startsWith(UI_RESULT_PREFIX)) {
    const parsed = parseToolResult<UiSpec>(tool, UI_RESULT_PREFIX)
    const normalized = parsed ? normalizeVersionedUiSpec(parsed) : null
    if (normalized) {
      return { kind: 'openui', title: normalized.title, spec: normalized.spec }
    }
    if (tool.name === 'tuff_render_ui' && (tool.status === 'running' || tool.status === 'pending')) {
      const rawArgs = extractSandboxStreamingArgs(tool)
      if (rawArgs.trim().length > 0) {
        const partial = extractStreamingOpenUiSpec(rawArgs)
        if (partial.hasSpec) {
          return {
            kind: 'openui',
            title: partial.title,
            spec: partial.spec,
            streaming: true,
            schemaVersion: partial.schemaVersion,
          }
        }
      }
    }
  }
  if (tool.name === 'tuff_render_sandbox_ui' || tool.output?.startsWith(SANDBOX_UI_RESULT_PREFIX)) {
    if (tool.status === 'done' && tool.output?.startsWith(SANDBOX_UI_RESULT_PREFIX)) {
      const spec = parseSandboxUiEnvelope(tool.output)
      if (spec) {
        return { kind: 'sandbox-ui', spec, streaming: null }
      }
    }
    if (tool.name === 'tuff_render_sandbox_ui' && (tool.status === 'running' || tool.status === 'pending')) {
      const rawArgs = extractSandboxStreamingArgs(tool)
      const streaming = parsePartialSandboxUiArgs(rawArgs, { generating: true })
      return { kind: 'sandbox-ui', spec: null, streaming }
    }
  }
  return null
}
