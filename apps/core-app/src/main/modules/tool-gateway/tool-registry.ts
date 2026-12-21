import type { JsonSchema } from '@talex-touch/utils'
import type { SandboxUiSpec } from '@talex-touch/utils/intelligence/intelligence-ui'
import type {
  FormField,
  FormFieldType,
  FormFieldValue,
  FormSpec,
  WidgetSpec
} from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import type { StableToolErrorCode } from '../ai/tool-error-projection'
import type { HerdrRuntimePlane } from '../herdr-core/runtime-plane'
import type { AgentContextSource, McpRiskLevel } from './agent-context-source'
import type { PluginFeatureSource } from './plugin-feature-source'
import { constants as fsConstants } from 'node:fs'
import { open, realpath, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import {
  formatSandboxUiEnvelope,
  SANDBOX_UI_MAX_SOURCE_CHARS,
  validateSandboxUiSpec
} from '@talex-touch/utils/intelligence/intelligence-ui'
import {
  CHART_RESULT_PREFIX,
  FORM_RESULT_PREFIX,
  UI_RESULT_PREFIX,
  WIDGET_RESULT_PREFIX,
  WIDGET_SOURCE_MAX_CHARS
} from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import {
  describeToolFailure,
  formatStableToolError,
  projectToolError,
  projectToolErrorCode
} from '../ai/tool-error-projection'
import { isDangerousOpenFilePath } from '../../utils/dangerous-open-extensions'
import { createLogger } from '../../utils/logger'
import { createHerdrTools } from './herdr-tools'

const registryLog = createLogger('agent-tools')

/**
 * How much damage a tool can do, which decides whether a session-level
 * "remember" is allowed to skip its confirmation.
 */
export type ToolRisk = 'read' | 'write' | 'execute'

export interface ToolResult {
  output: string
  isError: boolean
  code?: StableToolErrorCode
}

function toolFailure(code: StableToolErrorCode): ToolResult {
  const projection = projectToolErrorCode(code)
  return { output: projection.message, isError: true, code: projection.code }
}

function projectedToolFailure(error: unknown): ToolResult {
  const projection = projectToolError(error)
  registryLog.warn(
    `Agent tool execution failed: ${formatStableToolError(projection)} | ${describeToolFailure(error)}`
  )
  return { output: projection.message, isError: true, code: projection.code }
}

/** What the gateway needs to know about one specific call before running it. */
export interface ToolCallPlan {
  risk: ToolRisk
  summary: string
  /** Scope of a remembered approval; a tool that proxies others narrows it. */
  rememberKey: string
}

/** Surfaces where a gateway tool can safely execute. */
export type ToolGatewaySurface = 'all' | 'home-ui' | 'workspace' | 'headless'

export interface ToolDefinition {
  name: string
  /** Optional display label for model tool catalogues (e.g. UnifiedToolCatalog). */
  label?: string
  /** Optional model-facing tool description. */
  description?: string
  /** Optional JSON schema for model-facing parameter validation. */
  inputSchema?: JsonSchema
  /** Optional surface suitability tags; omitted defaults to surface catalogue policy. */
  surfaces?: readonly ToolGatewaySurface[]
  risk: ToolRisk
  /** One-line description shown on the confirmation card. */
  summarize: (args: Record<string, unknown>) => string
  /**
   * Per-call override for tools that proxy something else, where the static
   * risk above cannot know what is actually being invoked.
   */
  classify?: (args: Record<string, unknown>) => Promise<ToolCallPlan>
  execute: (args: Record<string, unknown>) => Promise<ToolResult>
}

/** Only read-risk tools may be waved through by a remembered approval. */
export function isRememberable(risk: ToolRisk): boolean {
  return risk === 'read'
}

function readStringArg(args: Record<string, unknown>, key: string): string {
  const value = args[key]
  return typeof value === 'string' ? value : ''
}

/**
 * Resolves a user-supplied path to an absolute one, expanding `~`. Paths are
 * not* sandboxed to a root here: the confirmation dialog shows the resolved
 * path and the user approves that exact string, so the gate is consent rather
 * than a fixed allowlist — which would make "read the file I'm asking about"
 * impossible.
 */
export function resolveUserPath(input: string): string {
  const trimmed = input.trim()
  if (!trimmed) return ''
  const expanded = trimmed.startsWith('~') ? trimmed.replace(/^~/, homedir()) : trimmed
  return isAbsolute(expanded) ? expanded : resolve(expanded)
}

/** Reading more than this into a model's context is never the intent. */
const MAX_READ_BYTES = 256 * 1024
/** Creation cap — a note or a document, not an asset pipeline. */
const MAX_WRITE_BYTES = 1024 * 1024

const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.icns',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.7z',
  '.dmg',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.mp3',
  '.mp4',
  '.mov',
  '.avi',
  '.wav',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf'
])

function looksBinary(path: string): boolean {
  const dot = path.lastIndexOf('.')
  return dot >= 0 && BINARY_EXTENSIONS.has(path.slice(dot).toLowerCase())
}

const DENIED_CREDENTIAL_BASENAMES: ReadonlySet<string> = new Set([
  'local-secret.v1.key',
  'secure-store.json',
  'vault-bridge.json',
  '.netrc',
  '_netrc',
  '.npmrc',
  '.pypirc',
  '.git-credentials',
  'id_rsa',
  'id_rsa.pub',
  'id_ed25519',
  'id_ed25519.pub',
  'id_ecdsa',
  'id_dsa',
  'authorized_keys',
  'known_hosts',
  'key4.db',
  'logins.json'
])

const DENIED_SENSITIVE_SEGMENTS: readonly string[] = [
  '/.ssh',
  '/.gnupg',
  '/.aws',
  '/.kube',
  '/.azure',
  '/.tuff/run',
  '/.config/gcloud',
  '/library/keychains'
]

const DENIED_WRITE_PERSISTENCE_SEGMENTS: readonly string[] = [
  '/library/launchagents',
  '/library/launchdaemons',
  '/start menu/programs/startup'
]

function normalizePathForPolicy(targetPath: string): string {
  return resolve(targetPath).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/**
 * Denylists credential/secret stores and sensitive OS key material against agent file tools
 * (`tuff_read_file`, `tuff_write_file`, `tuff_open_path`), plus persistence directories for
 * writes/opens. Checked against both requested and canonicalized (`realpath`) targets.
 */
export function isDeniedSensitiveToolPath(
  targetPath: string,
  mode: 'read' | 'write' | 'open' = 'read'
): boolean {
  const normalized = normalizePathForPolicy(targetPath)
  const fileName = basename(normalized)
  if (DENIED_CREDENTIAL_BASENAMES.has(fileName) || fileName.startsWith('secure-store.json.tmp-')) {
    return true
  }
  if (normalized.endsWith('/.docker/config.json')) {
    return true
  }
  for (const segment of DENIED_SENSITIVE_SEGMENTS) {
    if (
      normalized === segment ||
      normalized.endsWith(segment) ||
      normalized.includes(`${segment}/`)
    ) {
      return true
    }
  }
  if (mode === 'write' || mode === 'open') {
    for (const segment of DENIED_WRITE_PERSISTENCE_SEGMENTS) {
      if (
        normalized === segment ||
        normalized.endsWith(segment) ||
        normalized.includes(`${segment}/`)
      ) {
        return true
      }
    }
  }
  return false
}

/**
 * Chart types the renderer can draw from a declarative spec. Everything here
 * maps onto ECharts with the same labels/series shape — a type that needed a
 * different data model would need its own validation, not a new set member.
 */
const CHART_TYPES = new Set([
  'bar',
  'line',
  'area',
  'pie',
  'doughnut',
  'scatter',
  'radar',
  'funnel',
  'gauge',
  'heatmap'
])
/** Enough for a readable chart; beyond this a table serves the user better. */
const MAX_CHART_POINTS = 200

export interface ChartSpec {
  type: string
  title?: string
  labels: string[]
  series: Array<{ name?: string; values: number[] }>
  /** Axis captions; ignored by types that have no axes. */
  xLabel?: string
  yLabel?: string
  /** Stacks bar/area series instead of drawing them side by side. */
  stacked?: boolean
  /** Renders values on the marks themselves. */
  showValues?: boolean
}

/**
 * Validates a model-proposed chart into a fixed shape.
 *
 * Deliberately not "run the code the model wrote": a declarative spec the
 * renderer maps onto ECharts options gives the same reports without handing
 * the model an execution surface.
 */
export function parseChartSpec(args: Record<string, unknown>): ChartSpec | string {
  const type = String(args.type ?? '')
    .trim()
    .toLowerCase()
  if (!CHART_TYPES.has(type)) {
    return `type must be one of ${[...CHART_TYPES].join(', ')}`
  }

  const labels = Array.isArray(args.labels) ? args.labels.map((label) => String(label)) : []
  if (labels.length === 0) return 'labels must be a non-empty array'
  if (labels.length > MAX_CHART_POINTS) return `labels is limited to ${MAX_CHART_POINTS} entries`

  const rawSeries = Array.isArray(args.series) ? args.series : []
  if (rawSeries.length === 0) return 'series must be a non-empty array'

  const series: ChartSpec['series'] = []
  for (const entry of rawSeries) {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null
    const values = Array.isArray(record?.values) ? record.values : null
    if (!values) return 'each series needs a numeric values array'
    const numbers = values.map((value) =>
      typeof value === 'number' && Number.isFinite(value) ? value : 0
    )
    if (numbers.length !== labels.length) {
      return 'each series must have exactly one value per label'
    }
    series.push({
      ...(typeof record?.name === 'string' ? { name: record.name } : {}),
      values: numbers
    })
  }

  return {
    type,
    ...(typeof args.title === 'string' ? { title: args.title } : {}),
    ...(typeof args.xLabel === 'string' ? { xLabel: args.xLabel } : {}),
    ...(typeof args.yLabel === 'string' ? { yLabel: args.yLabel } : {}),
    ...(args.stacked === true ? { stacked: true } : {}),
    ...(args.showValues === true ? { showValues: true } : {}),
    labels,
    series
  }
}

/**
 * MCP servers rank their tools on a four-level scale of their own. Only a tool
 * the server itself marks read-only earns the rememberable `read` tier;
 * everything else — including anything we failed to classify — re-asks on every
 * call.
 */
export function mcpRiskToToolRisk(level: McpRiskLevel): ToolRisk {
  return level === 'low' ? 'read' : 'execute'
}

/**
 * `critical` is what the MCP registry assigns a tool carrying `destructiveHint`
 * (or one whose name reads like a delete), so the mark earns its place on the
 * confirmation card.
 */
function mcpSummary(serverName: string, toolName: string, level: McpRiskLevel): string {
  return `${level === 'critical' ? '⚠ ' : ''}${serverName} / ${toolName}`
}

/** Matches the budget the orchestrator gives imported context. */
const MAX_TOOL_TEXT_CHARS = 64 * 1024

export function truncateForModel(text: string): string {
  return text.length > MAX_TOOL_TEXT_CHARS
    ? `${text.slice(0, MAX_TOOL_TEXT_CHARS)}\n… truncated at ${MAX_TOOL_TEXT_CHARS} characters.`
    : text
}

/** Table rows are split on the separators, so no field may carry one. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

function stringifyMcpResult(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

const FORM_FIELD_TYPES = new Set<FormFieldType>([
  'text',
  'textarea',
  'number',
  'select',
  'checkbox'
])
/** A card in a conversation, not a survey builder: past this nobody answers it. */
const MAX_FORM_FIELDS = 20

/**
 * Keeps a default the field can actually hold and drops anything else, so one
 * mistyped default never costs the user the whole form.
 */
function parseFormDefault(
  type: FormFieldType,
  value: unknown,
  options: string[]
): { default?: FormFieldValue } {
  if (value === undefined || value === null) return {}
  if (type === 'checkbox') {
    if (typeof value === 'boolean') return { default: value }
    if (typeof value === 'string') {
      const normalized = value.trim().toLowerCase()
      if (normalized === 'true') return { default: true }
      if (normalized === 'false') return { default: false }
    }
    return {}
  }
  if (type === 'number') {
    const numeric = typeof value === 'number' ? value : Number(value)
    return Number.isFinite(numeric) ? { default: numeric } : {}
  }
  const text = String(value)
  if (type === 'select') return options.includes(text) ? { default: text } : {}
  return { default: text }
}

/**
 * Validates a model-proposed form into a fixed shape.
 *
 * Same reasoning as `parseChartSpec`: the renderer assembles inputs from named
 * fields, so the model describes what to ask rather than how to draw it. Errors
 * name the offending field — the model gets one back and fixes that field
 * instead of guessing at the whole spec.
 */
/**
 * Accepts a model-authored widget.
 *
 * Deliberately thin. The chart and form parsers validate every field because
 * their output drives fixed renderers; this one cannot — `source` is arbitrary
 * JS, and no parser here can decide whether it is safe. Pretending to validate
 * it would be worse than not validating it, because the reader would trust the
 * result. The real boundary is the renderer's origin-isolated sandbox; the only
 * jobs here are refusing what is obviously unusable and capping the size.
 */
export function parseWidgetSpec(args: Record<string, unknown>): WidgetSpec | string {
  const source = typeof args.source === 'string' ? args.source : ''
  if (!source.trim()) return 'source is required'
  if (source.length > WIDGET_SOURCE_MAX_CHARS) {
    return `source is over the ${WIDGET_SOURCE_MAX_CHARS / 1024}KB limit`
  }

  const title = typeof args.title === 'string' ? args.title.trim() : ''
  return title ? { title, source } : { source }
}

/**
 * Validates and normalizes a model-authored sandboxed Intelligence UI spec.
 * Delegates schema checks, viewport-height neutralization, height clamping, and
 * `SANDBOX_UI_MAX_SOURCE_CHARS` enforcement to the shared protocol validator.
 */
export function parseSandboxUiSpec(args: Record<string, unknown>): SandboxUiSpec | string {
  const result = validateSandboxUiSpec(args)
  return result.ok ? result.spec : result.error
}

const SANDBOX_UI_INPUT_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    title: {
      type: 'string',
      description: 'Concise sentence-case title for the interactive surface'
    },
    initialHeight: {
      type: 'number',
      description:
        'Estimated rendered height in pixels (e.g. 240-560) to reserve layout space before render'
    },
    placeholderMessages: {
      type: 'array',
      items: { type: 'string' },
      description: '2-4 short status strings cycled while the UI streams in'
    },
    css: {
      type: 'string',
      description:
        'Complete CSS stylesheet upfront using semantic theme tokens (no <style> tags, no 100vh/height:100% on html/body)'
    },
    html: {
      type: 'string',
      description:
        'Body fragment HTML markup only (no <!DOCTYPE>, <html>, <head>, <style>, or <script> tags)'
    },
    jsFunctions: {
      type: 'string',
      description: 'Named JavaScript function declarations executed in classic global scope'
    },
    jsExpressions: {
      type: 'array',
      items: { type: 'string' },
      description:
        'Short synchronous initialization statements executed sequentially (wire interactivity with addEventListener; no top-level await or DOMContentLoaded)'
    },
    mode: {
      type: 'string',
      enum: ['inline', 'canvas'],
      description: 'Presentation mode: inline (default) or expanded canvas pane'
    },
    description: {
      type: 'string',
      description: 'Optional short summary of what the interactive surface does'
    }
  },
  required: ['html']
}

export function parseFormSpec(args: Record<string, unknown>): FormSpec | string {
  const rawFields = Array.isArray(args.fields) ? args.fields : []
  if (rawFields.length === 0) return 'fields must be a non-empty array'
  if (rawFields.length > MAX_FORM_FIELDS) return `fields is limited to ${MAX_FORM_FIELDS} entries`

  const fields: FormField[] = []
  const keys = new Set<string>()
  for (const [index, entry] of rawFields.entries()) {
    const record = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null
    const key = typeof record?.key === 'string' ? record.key.trim() : ''
    if (!key) return `fields[${index}].key is required`
    // Submitted values are keyed by this, so a repeat would silently drop one
    // of the two answers.
    if (keys.has(key)) return `fields[${index}].key "${key}" is already used`
    keys.add(key)

    const type = String(record?.type ?? '')
      .trim()
      .toLowerCase() as FormFieldType
    if (!FORM_FIELD_TYPES.has(type)) {
      return `field "${key}": type must be one of ${[...FORM_FIELD_TYPES].join(', ')}`
    }

    const options = Array.isArray(record?.options)
      ? record.options.map((option) => String(option))
      : []
    if (type === 'select' && options.length === 0) {
      return `field "${key}": select needs a non-empty options array`
    }

    const label = typeof record?.label === 'string' ? record.label.trim() : ''
    fields.push({
      key,
      // A raw key reads worse than a sentence but better than a rejected form.
      label: label || key,
      type,
      ...(type === 'select' ? { options } : {}),
      ...(record?.required === true ? { required: true } : {}),
      ...(typeof record?.placeholder === 'string' ? { placeholder: record.placeholder } : {}),
      ...parseFormDefault(type, record?.default, options)
    })
  }

  return {
    ...(typeof args.title === 'string' ? { title: args.title } : {}),
    ...(typeof args.description === 'string' ? { description: args.description } : {}),
    ...(typeof args.submitLabel === 'string' ? { submitLabel: args.submitLabel } : {}),
    fields
  }
}

export interface ToolRegistryOptions {
  /** Injected so the gateway can be tested without the search subsystem. */
  searchFiles: (query: string, limit: number) => Promise<Array<{ name: string; path: string }>>
  openPath: (path: string) => Promise<string>
  /** The user's imported skills and MCP servers. */
  agentContext: AgentContextSource
  /** The features the user's installed plugins expose. */
  pluginFeatures: PluginFeatureSource
  /** Optional universal herdr-core runtime plane getter (degrades gracefully when absent/offline). */
  getHerdrPlane?: () => HerdrRuntimePlane | null
}

export function createToolRegistry(options: ToolRegistryOptions): Map<string, ToolDefinition> {
  const tools: ToolDefinition[] = [
    {
      name: 'tuff_search_files',
      risk: 'read',
      summarize: (args) => `Search files for "${readStringArg(args, 'query')}"`,
      execute: async (args) => {
        const query = readStringArg(args, 'query').trim()
        if (!query) return toolFailure('TOOL_INPUT_INVALID')
        const limitArg = args.limit
        const limit = typeof limitArg === 'number' && limitArg > 0 ? Math.min(limitArg, 50) : 20

        const results = await options.searchFiles(query, limit)
        if (results.length === 0) return { output: 'No files matched.', isError: false }
        return {
          output: results.map((item) => `${item.name}\t${item.path}`).join('\n'),
          isError: false
        }
      }
    },
    {
      name: 'tuff_read_file',
      risk: 'read',
      summarize: (args) => `Read ${readStringArg(args, 'path')}`,
      // Keyed by the resolved path, not by the tool name. Without this the gateway falls back to
      // `tool.name`, so one approval with 'remember' ticked granted blanket session-wide reads of
      // anything the user can open -- ssh keys, browser profiles, other people's documents (#643).
      // Same reasoning as tuff_mcp_call below: a remembered yes should mean yes to the thing that
      // was shown, not to the tool that showed it.
      classify: async (args) => {
        const requested = readStringArg(args, 'path')
        const resolved = resolveUserPath(requested)
        const canonical = resolved ? await realpath(resolved).catch(() => resolved) : ''
        return {
          risk: 'read',
          summary: `Read ${requested}`,
          // Keyed by canonical realpath so symlink target swaps cannot reuse a remembered approval.
          // Unresolvable paths keep the raw input in the key rather than sharing one bucket.
          rememberKey: canonical
            ? `tuff_read_file:${canonical}`
            : `tuff_read_file:unresolved:${requested}`
        }
      },
      execute: async (args) => {
        const path = resolveUserPath(readStringArg(args, 'path'))
        if (!path) return toolFailure('TOOL_INPUT_INVALID')
        if (looksBinary(path) || isDeniedSensitiveToolPath(path, 'read'))
          return toolFailure('TOOL_INPUT_INVALID')

        let handle: Awaited<ReturnType<typeof open>> | undefined
        try {
          const canonical = await realpath(path)
          if (looksBinary(canonical) || isDeniedSensitiveToolPath(canonical, 'read'))
            return toolFailure('TOOL_INPUT_INVALID')
          const flags =
            fsConstants.O_RDONLY |
            (typeof fsConstants.O_NOFOLLOW === 'number' ? fsConstants.O_NOFOLLOW : 0) |
            (typeof fsConstants.O_NONBLOCK === 'number' ? fsConstants.O_NONBLOCK : 0)
          handle = await open(canonical, flags)
          const info = await handle.stat()
          if (!info.isFile()) return toolFailure('TOOL_INPUT_INVALID')
          if (info.size > MAX_READ_BYTES) return toolFailure('TOOL_INPUT_INVALID')

          const chunks: Buffer[] = []
          let total = 0
          const scratch = Buffer.allocUnsafe(Math.min(64 * 1024, MAX_READ_BYTES + 1))
          while (true) {
            const { bytesRead } = await handle.read(scratch, 0, scratch.length, null)
            if (bytesRead === 0) break
            total += bytesRead
            if (total > MAX_READ_BYTES) return toolFailure('TOOL_INPUT_INVALID')
            chunks.push(Buffer.from(scratch.subarray(0, bytesRead)))
          }
          const buffer = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks, total)
          return { output: buffer.toString('utf8'), isError: false }
        } catch (error) {
          return projectedToolFailure(error)
        } finally {
          await handle?.close().catch(() => undefined)
        }
      }
    },
    {
      name: 'tuff_write_file',
      risk: 'write',
      summarize: (args) => `Write ${readStringArg(args, 'path')}`,
      execute: async (args) => {
        const path = resolveUserPath(readStringArg(args, 'path'))
        if (!path) return toolFailure('TOOL_INPUT_INVALID')
        const content = typeof args.content === 'string' ? args.content : null
        if (content === null) return toolFailure('TOOL_INPUT_INVALID')
        if (Buffer.byteLength(content, 'utf8') > MAX_WRITE_BYTES)
          return toolFailure('TOOL_INPUT_INVALID')
        if (looksBinary(path) || isDeniedSensitiveToolPath(path, 'write'))
          return toolFailure('TOOL_INPUT_INVALID')

        try {
          const canonicalExisting = await realpath(path).catch(() => null)
          if (canonicalExisting && isDeniedSensitiveToolPath(canonicalExisting, 'write')) {
            return toolFailure('TOOL_INPUT_INVALID')
          }
          const canonicalParent = await realpath(dirname(path)).catch(() => dirname(path))
          const canonicalTarget = join(canonicalParent, basename(path))
          if (isDeniedSensitiveToolPath(canonicalTarget, 'write')) {
            return toolFailure('TOOL_INPUT_INVALID')
          }
          // `wx` is the whole safety story: this tool creates, never clobbers.
          // Overwriting would let one hallucinated path destroy a real file;
          // the model can pick a fresh name when the write bounces.
          await writeFile(canonicalTarget, content, { encoding: 'utf8', flag: 'wx' })
          return { output: `Created ${path}`, isError: false }
        } catch (error) {
          return projectedToolFailure(error)
        }
      }
    },
    {
      name: 'tuff_open_path',
      risk: 'execute',
      summarize: (args) => `Open ${readStringArg(args, 'path')} in the system default app`,
      execute: async (args) => {
        const path = resolveUserPath(readStringArg(args, 'path'))
        if (!path) return toolFailure('TOOL_INPUT_INVALID')
        if (isDangerousOpenFilePath(path) || isDeniedSensitiveToolPath(path, 'open')) {
          return toolFailure('TOOL_INPUT_INVALID')
        }
        const canonical = await realpath(path).catch(() => path)
        if (isDangerousOpenFilePath(canonical) || isDeniedSensitiveToolPath(canonical, 'open')) {
          return toolFailure('TOOL_INPUT_INVALID')
        }
        const failure = await options.openPath(canonical)
        return failure
          ? projectedToolFailure(failure)
          : { output: `Opened ${path}`, isError: false }
      }
    },
    {
      name: 'tuff_render_ui',
      // Declarative OpenUI/Intelligence UI component tree, touches nothing on the machine.
      surfaces: ['home-ui', 'workspace'],
      risk: 'read',
      summarize: (args) => {
        const title = readStringArg(args, 'title').trim()
        return title ? `Render Intelligence UI "${title}"` : 'Render an interactive UI component'
      },
      execute: async (args) => {
        const spec = typeof args.spec === 'string' ? args.spec.trim() : ''
        if (!spec || spec.length > SANDBOX_UI_MAX_SOURCE_CHARS) {
          return toolFailure('TOOL_INPUT_INVALID')
        }
        const title = readStringArg(args, 'title').trim()
        return {
          output: `${UI_RESULT_PREFIX}${JSON.stringify({ title: title || undefined, spec })}`,
          isError: false
        }
      }
    },
    {
      name: 'tuff_render_sandbox_ui',
      label: 'Tuff: render sandboxed interactive UI',
      description:
        'Render a bespoke interactive HTML/CSS/JS UI inside an isolated opaque-origin sandbox ' +
        '(calculators, simulations, interactive algorithms, custom SVG/Canvas diagrams). ' +
        'Emit fields in exact streaming order: title, initialHeight, placeholderMessages, css, ' +
        'html, jsFunctions, jsExpressions.',
      inputSchema: SANDBOX_UI_INPUT_SCHEMA,
      // Host-only interactive UI surfaces; never headless or external MCP clients.
      surfaces: ['home-ui', 'workspace'],
      // Runs inside an opaque-origin sandbox with no network or host filesystem access.
      risk: 'read',
      summarize: (args) => {
        const title = readStringArg(args, 'title').trim()
        return title ? `Render sandboxed UI "${title}"` : 'Render a sandboxed interactive UI'
      },
      execute: async (args) => {
        const validated = validateSandboxUiSpec(args)
        if (!validated.ok) {
          return {
            output: `TOOL_INPUT_INVALID: ${validated.error}`,
            isError: true,
            code: 'TOOL_INPUT_INVALID'
          }
        }
        return {
          output: formatSandboxUiEnvelope(validated.spec),
          isError: false
        }
      }
    },
    {
      name: 'tuff_render_chart',
      // No confirmation worth asking for: this only draws data the model
      // already has in the conversation, and touches nothing on the machine.
      surfaces: ['home-ui', 'workspace'],
      risk: 'read',
      summarize: (args) => `Render a ${String(args.type ?? 'chart')} chart`,
      execute: async (args) => {
        const spec = parseChartSpec(args)
        if (typeof spec === 'string') return toolFailure('TOOL_INPUT_INVALID')
        // The payload rides the normal tool-result channel with a marker the
        // renderer recognises, so no second transport is needed for widgets.
        return { output: `${CHART_RESULT_PREFIX}${JSON.stringify(spec)}`, isError: false }
      }
    },
    {
      name: 'tuff_skill_read',
      risk: 'read',
      summarize: (args) => `Read imported skill ${readStringArg(args, 'id')}`,
      execute: async (args) => {
        const id = readStringArg(args, 'id').trim()
        if (!id) return toolFailure('TOOL_INPUT_INVALID')
        try {
          return {
            output: truncateForModel(await options.agentContext.readSkill(id)),
            isError: false
          }
        } catch (error) {
          return projectedToolFailure(error)
        }
      }
    },
    {
      name: 'tuff_mcp_list_tools',
      risk: 'read',
      summarize: () => 'List the tools on the enabled MCP servers',
      execute: async () => {
        const servers = await options.agentContext.listMcpServers()
        if (servers.length === 0) {
          // A prompt, not an error: nothing is broken, the user simply has no
          // server configured yet.
          return {
            output: 'No MCP servers are enabled. The user can add one in Settings, Skills & MCP.',
            isError: false
          }
        }

        const lines = ['server\ttool\tconfirmation\tdescription']
        for (const server of servers) {
          try {
            const tools = await options.agentContext.listMcpTools(server.id)
            if (tools.length === 0) {
              lines.push(`${server.id}\t(no tools)`)
              continue
            }
            for (const tool of tools) {
              lines.push(
                `${server.id}\t${tool.name}\t${mcpRiskToToolRisk(tool.risk)}\t${tool.description}`
              )
            }
          } catch (error) {
            // One unreachable server must not hide the rest of the catalogue.
            registryLog.warn(
              `MCP server unavailable in catalogue: server=${server.id} | ${describeToolFailure(error)}`
            )
            lines.push(
              `${server.id}\tunavailable: ${formatStableToolError(projectToolError(error))}`
            )
          }
        }
        return { output: lines.join('\n'), isError: false }
      }
    },
    {
      name: 'tuff_mcp_call',
      // Stands in only if `classify` cannot reach the server: the real risk
      // belongs to the MCP tool being proxied, not to this forwarder.
      risk: 'execute',
      summarize: (args) => `${readStringArg(args, 'server')} / ${readStringArg(args, 'tool')}`,
      classify: async (args) => {
        const server = readStringArg(args, 'server').trim()
        const tool = readStringArg(args, 'tool').trim()
        // Keyed by the proxied tool rather than by `tuff_mcp_call`, so a
        // remembered yes for one read-only tool never waves through another
        // server's destructive one.
        const fallback: ToolCallPlan = {
          risk: 'execute',
          summary: `${server} / ${tool}`,
          rememberKey: `tuff_mcp_call:${server}/${tool}`
        }
        try {
          const entry = (await options.agentContext.listMcpTools(server)).find(
            (candidate) => candidate.name === tool
          )
          if (!entry) return fallback
          return {
            risk: mcpRiskToToolRisk(entry.risk),
            summary: mcpSummary(entry.serverName, entry.name, entry.risk),
            rememberKey: fallback.rememberKey
          }
        } catch {
          // A server that cannot be reached cannot vouch for its tool: ask.
          return fallback
        }
      },
      execute: async (args) => {
        const server = readStringArg(args, 'server').trim()
        const tool = readStringArg(args, 'tool').trim()
        if (!server || !tool) return toolFailure('TOOL_INPUT_INVALID')
        const callArgs =
          args.args && typeof args.args === 'object' ? (args.args as Record<string, unknown>) : {}

        try {
          const result = await options.agentContext.callMcpTool(server, tool, callArgs)
          return { output: truncateForModel(stringifyMcpResult(result)), isError: false }
        } catch (error) {
          return projectedToolFailure(error)
        }
      }
    },
    {
      name: 'tuff_list_features',
      risk: 'read',
      summarize: () => 'List the features the installed plugins expose',
      execute: async () => {
        const entries = options.pluginFeatures.listFeatures()
        if (entries.length === 0) {
          // Same reading as an empty MCP catalogue: nothing failed, the user
          // simply has no plugin offering a feature right now.
          return {
            output:
              'No plugin features are available. The user can install or enable plugins in Settings, Plugins & Tools.',
            isError: false
          }
        }

        const lines = ['plugin\tfeature\ttitle\topens_ui\tdescription']
        for (const entry of entries) {
          lines.push(
            [
              entry.pluginName,
              entry.featureId,
              oneLine(`${entry.pluginLabel} / ${entry.featureName}`),
              entry.opensUi ? 'yes' : 'no',
              oneLine(entry.description)
            ].join('\t')
          )
        }
        return { output: truncateForModel(lines.join('\n')), isError: false }
      }
    },
    {
      name: 'tuff_invoke_feature',
      // Runs a third party's code on the user's machine, so it re-asks every
      // time however harmless the feature's own description reads.
      risk: 'execute',
      summarize: (args) => {
        const pluginName = readStringArg(args, 'plugin').trim()
        const featureId = readStringArg(args, 'feature').trim()
        const entry = options.pluginFeatures.findFeature(pluginName, featureId)
        // Falls back to the raw ids when the pair no longer resolves: the card
        // still names what was asked for, and `execute` reports the miss.
        return entry
          ? `${entry.pluginLabel} / ${entry.featureName}`
          : `${pluginName} / ${featureId}`
      },
      execute: async (args) => {
        const pluginName = readStringArg(args, 'plugin').trim()
        const featureId = readStringArg(args, 'feature').trim()
        if (!pluginName || !featureId) return toolFailure('TOOL_INPUT_INVALID')

        const entry = options.pluginFeatures.findFeature(pluginName, featureId)
        if (!entry) return toolFailure('TOOL_NOT_FOUND')

        const title = `${entry.pluginLabel} / ${entry.featureName}`
        try {
          const { handled } = await options.pluginFeatures.invokeFeature(
            pluginName,
            featureId,
            readStringArg(args, 'text')
          )
          if (!handled) return toolFailure('TOOL_APPROVAL_DENIED')
          return {
            output: entry.opensUi
              ? `Triggered ${title}. It opened its own window, so its result is on the user's screen rather than here.`
              : `Triggered ${title}.`,
            isError: false
          }
        } catch (error) {
          return projectedToolFailure(error)
        }
      }
    },
    {
      name: 'tuff_render_form',
      // Reads like tuff_render_chart: putting a form on screen touches nothing
      // on the machine, and filling it in is the user's own deliberate action.
      surfaces: ['home-ui', 'workspace'],
      risk: 'read',
      summarize: (args) => {
        const title = readStringArg(args, 'title').trim()
        return title ? `Show the form "${title}"` : 'Show a form in the conversation'
      },
      execute: async (args) => {
        const spec = parseFormSpec(args)
        if (typeof spec === 'string') return toolFailure('TOOL_INPUT_INVALID')
        return { output: `${FORM_RESULT_PREFIX}${JSON.stringify(spec)}`, isError: false }
      }
    },
    {
      name: 'tuff_render_widget',
      // Still `read`: the code runs in an origin-isolated frame with no network
      // and no host capabilities, so putting one on screen touches nothing.
      // This will need revisiting the day the sandbox is granted capabilities.
      surfaces: ['home-ui', 'workspace'],
      risk: 'read',
      summarize: (args) => {
        const title = readStringArg(args, 'title').trim()
        return title ? `Render the widget "${title}"` : 'Render a custom widget'
      },
      execute: async (args) => {
        const spec = parseWidgetSpec(args)
        if (typeof spec === 'string') return toolFailure('TOOL_INPUT_INVALID')
        return { output: `${WIDGET_RESULT_PREFIX}${JSON.stringify(spec)}`, isError: false }
      }
    },
    ...createHerdrTools({
      getPlane: options.getHerdrPlane ?? (() => null),
      truncate: truncateForModel
    })
  ]

  return new Map(tools.map((tool) => [tool.name, tool]))
}
