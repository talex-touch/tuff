import type { AgentTool, JsonSchema } from '@talex-touch/utils'
import type { AgentToolOrigin } from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import type { PiRuntimeToolSpec } from './pi-agent-runtime-protocol'
import type {
  SecretVaultService,
  VaultEnsureInput,
  VaultRunInput,
  VaultWriteEnvInput
} from '../secret-vault'
import type { ConfirmationDecision, ConfirmationRequest } from '../tool-gateway/gateway-server'
import type { ToolCallPlan, ToolDefinition, ToolRisk } from '../tool-gateway/tool-registry'
import { createHash } from 'node:crypto'
import { StorageList } from '@talex-touch/utils/common/storage/constants'
import { isBetaFeatureEnabled } from '../../../shared/beta-features'
import { createLogger } from '../../utils/logger'
import { isSecretVaultError, SecretVaultErrorCode } from '../secret-vault/types'
import {
  SECRET_CATALOG_TOOLS,
  createSecretExtensionDispatcher,
  type SecretExtensionDispatcherDeps
} from '../secret-vault/secret-mcp-tools'
import { toolGatewayModule } from '../tool-gateway'
import { ToolConfirmationUnavailableError } from '../tool-gateway/gateway-server'
import { isRememberable, truncateForModel } from '../tool-gateway/tool-registry'
import { toolRegistry, validateToolInputAgainstSchema } from './agents/tool-registry'
import {
  DEVOPS_CATALOG_TOOLS,
  createDevOpsToolDispatcher,
  type DevOpsToolDispatcherDeps
} from './devops/devops-mcp-tools'
import {
  INTELLIGENCE_UI_CATALOG_TOOLS,
  createIntelligenceUiToolDispatcher,
  type IntelligenceUiToolDispatcherDeps
} from './intelligence-ui/preview-mcp-tools'
import {
  TUFFER_MIKO_CATALOG_TOOLS,
  createTufferMikoMcpDispatcher,
  type TufferMikoToolRuntimeHandlers
} from './tuffer-miko/miko-mcp-tools'
import {
  describeToolFailure,
  formatStableToolError,
  projectToolError,
  projectToolErrorCode,
  type StableToolErrorCode
} from './tool-error-projection'

const catalogLog = createLogger('Intelligence').child('UnifiedToolCatalog')

export type UnifiedToolSurface = 'home-ui' | 'workspace' | 'headless'

export interface UnifiedGatewayToolSpec {
  readonly name: string
  readonly label: string
  readonly description: string
  readonly inputSchema: JsonSchema
  readonly risk: ToolRisk
  readonly surfaces: readonly UnifiedToolSurface[]
  readonly vaultOwned?: boolean
  /**
   * True for structured UI render tools whose envelopes are already validated
   * and bounded by `tool-registry.ts` and must never be mid-JSON truncated by
   * the 64 KiB text-output cap.
   */
  readonly uiRender?: boolean
}

export interface UnifiedToolSpec extends PiRuntimeToolSpec {
  readonly source: 'agent-registry' | 'tool-gateway' | 'secret-vault'
  readonly risk?: ToolRisk
  readonly permissions?: AgentTool['permissions']
}

export interface UnifiedGatewayToolExecutionContext {
  readonly sessionId: string
  readonly signal: AbortSignal
  readonly origin?: AgentToolOrigin
  /**
   * Optional hook invoked AFTER confirmation/authorization passes and BEFORE tool execution begins
   * (e.g. `workspace.assertAuthority()` + durable `beginToolCall()`).
   */
  readonly beforeExecute?: () => Promise<void>
  /** Skip remembered read approvals (e.g. when caller requires fresh confirmation). */
  readonly bypassRemembered?: boolean
  /** Optional input sanitizer for confirmation card display. */
  readonly sanitizeInput?: (value: unknown) => unknown
}

export type UnifiedToolExecutionOutcome =
  | {
      readonly success: true
      readonly isError: false
      readonly output: string
    }
  | {
      readonly success: false
      readonly isError: true
      readonly error: string
      readonly errorCode: StableToolErrorCode
    }

type VaultServiceSubset = Pick<
  SecretVaultService,
  'list' | 'ensure' | 'run' | 'writeEnv' | 'isEnabled'
>

export interface UnifiedToolCatalogDeps {
  readonly getAgentTool?: (toolId: string) => AgentTool | null
  readonly createGatewayRegistry?: () => Map<string, ToolDefinition>
  readonly requestConfirmation?: (
    request: Omit<ConfirmationRequest, 'callId'>,
    signal: AbortSignal
  ) => Promise<ConfirmationDecision>
  readonly isSecretVaultEnabled?: () => boolean
  readonly loadSecretVaultService?: () => Promise<VaultServiceSubset | null>
  readonly truncate?: (text: string) => string
  readonly maxSessionBuckets?: number
  readonly maxApprovalsPerBucket?: number
}

const DEFAULT_MAX_SESSION_BUCKETS = 256
const DEFAULT_MAX_APPROVALS_PER_BUCKET = 512

const PATH_SCHEMA: JsonSchema = {
  type: 'string',
  description: 'Absolute path, or one starting with ~'
}

/**
 * Hand-written surface-safe specifications for `tool-gateway` and `secret-vault` tools bridged into
 * `PiAgentRuntimeHost`.
 *
 * - Interactive UI render tools (`tuff_render_sandbox_ui`, `tuff_render_ui`, `tuff_render_form`,
 *   `tuff_render_chart`) are exposed ONLY on interactive UI surfaces (`home-ui`, `workspace`),
 *   NEVER on `headless` runs, UI-less subagents, or external MCP clients (`mcp-host-tools.ts`).
 * - Legacy `tuff_render_widget` and duplicate MCP client proxy tools (`tuff_mcp_*`) remain
 *   excluded by construction: Pi workspace uses Track A/B Intelligence UI and native
 *   `mcp.listTools` / `mcp.call` governance.
 */
export const UNIFIED_GATEWAY_TOOL_SPECS: readonly UnifiedGatewayToolSpec[] = [
  {
    name: 'tuff_search_files',
    label: 'Tuff: search files',
    description:
      "Search this machine's indexed files via CoreBox search. Returns matching file names and absolute paths.",
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for' },
        limit: { type: 'number', description: 'Maximum hits to return (1-50, default 20)' }
      },
      required: ['query']
    }
  },
  {
    name: 'tuff_read_file',
    label: 'Tuff: read file',
    description:
      'Read a UTF-8 text file from this machine by absolute path. Refuses directories, binary files, sensitive credential paths, and files over 256 KiB.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH_SCHEMA
      },
      required: ['path']
    }
  },
  {
    name: 'tuff_write_file',
    label: 'Tuff: write file',
    description:
      'Create a new UTF-8 text file on this machine. Never overwrites an existing file; maximum 1 MiB.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH_SCHEMA,
        content: { type: 'string', description: 'Full UTF-8 text content to write' }
      },
      required: ['path', 'content']
    }
  },
  {
    name: 'tuff_open_path',
    label: 'Tuff: open path',
    description:
      'Open a file or folder in the system default application. Always asks the user first.',
    risk: 'execute',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        path: PATH_SCHEMA
      },
      required: ['path']
    }
  },
  {
    name: 'tuff_render_ui',
    label: 'Tuff: render intelligent UI',
    description:
      'Render a declarative native OpenUI / Intelligence UI component tree (dashboards, KPIs, comparisons, cards, metrics) inline in the interactive conversation.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    uiRender: true,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Title of the UI card or dashboard' },
        spec: {
          type: 'string',
          description: 'OpenUI Lang DSL specification defining the component tree'
        }
      },
      required: ['spec']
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
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    uiRender: true,
    inputSchema: {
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
  },
  {
    name: 'tuff_render_form',
    label: 'Tuff: render form',
    description:
      'Show an interactive form in the conversation to collect structured input. Answers arrive later as the user message.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    uiRender: true,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Form title' },
        description: { type: 'string', description: 'One line describing what the form is for' },
        submitLabel: { type: 'string', description: 'Label for the submit button' },
        fields: {
          type: 'array',
          description: 'Up to 20 fields; every key must be unique',
          items: {
            type: 'object',
            properties: {
              key: { type: 'string', description: 'Identifier the answer comes back under' },
              label: { type: 'string', description: 'Caption shown above the field' },
              type: {
                type: 'string',
                description: 'text | textarea | number | select | checkbox'
              },
              options: {
                type: 'array',
                items: { type: 'string' },
                description: 'Choices; required for select, ignored otherwise'
              },
              required: { type: 'boolean', description: 'Blocks submission while empty' },
              placeholder: { type: 'string', description: 'Hint shown in the empty field' },
              default: {
                type: 'string',
                description:
                  'Pre-filled value matching the field type (string; digits for number, "true" or "false" for checkbox)'
              }
            },
            required: ['key', 'label', 'type']
          }
        }
      },
      required: ['fields']
    }
  },
  {
    name: 'tuff_render_chart',
    label: 'Tuff: render chart',
    description:
      'Render a declarative chart (bar, line, area, pie, doughnut, scatter, radar, funnel, gauge, heatmap) inline in the conversation.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    uiRender: true,
    inputSchema: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: [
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
          ],
          description: 'Chart type'
        },
        title: { type: 'string', description: 'Chart title' },
        labels: {
          type: 'array',
          items: { type: 'string' },
          description: 'Category labels (1-200 entries)'
        },
        series: {
          type: 'array',
          description: 'One or more numeric data series aligned with labels',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string', description: 'Series legend label' },
              values: {
                type: 'array',
                items: { type: 'number' },
                description: 'Numeric values matching labels length'
              }
            },
            required: ['values']
          }
        },
        xLabel: { type: 'string', description: 'Optional X-axis caption' },
        yLabel: { type: 'string', description: 'Optional Y-axis caption' },
        stacked: { type: 'boolean', description: 'Stack bar/area series' },
        showValues: { type: 'boolean', description: 'Display numeric values on marks' }
      },
      required: ['type', 'labels', 'series']
    }
  },
  {
    name: 'tuff_list_features',
    label: 'Tuff: list plugin features',
    description:
      'List the features exposed by installed Tuff plugins as tab-separated plugin/feature/title/opens_ui/description rows.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'tuff_invoke_feature',
    label: 'Tuff: invoke plugin feature',
    description:
      'Invoke one feature exposed by an installed Tuff plugin using plugin and feature IDs from tuff_list_features.',
    risk: 'execute',
    surfaces: ['home-ui', 'workspace'],
    inputSchema: {
      type: 'object',
      properties: {
        plugin: { type: 'string', description: 'Plugin id from tuff_list_features' },
        feature: { type: 'string', description: 'Feature id from tuff_list_features' },
        text: { type: 'string', description: 'Optional text argument for the feature' }
      },
      required: ['plugin', 'feature']
    }
  },
  {
    name: 'tuff_skill_read',
    label: 'Tuff: read skill',
    description:
      'Read an active imported or linked skill by ID. Accepts IDs only and never arbitrary paths.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Active skill ID' }
      },
      required: ['id']
    }
  },
  {
    name: 'tuff_herdr_list_sessions',
    label: 'Tuff: list herdr sessions',
    description:
      'List live (or all) herdr-core terminal sessions and connected remote machines, including address, machine, cwd, foreground process, and OSC 7501 status.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        all: {
          type: 'boolean',
          description: 'Include finished sessions in addition to live ones (default false)'
        },
        labels: {
          type: 'object',
          description: 'Optional key/value label filter'
        }
      }
    }
  },
  {
    name: 'tuff_herdr_read_screen',
    label: 'Tuff: read herdr terminal screen',
    description:
      'Read the current screen text and optional scrollback history from a herdr-core terminal session (local or remote). Output is truncated at 64 KiB.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        terminal: {
          type: 'string',
          description: 'Terminal address from tuff_herdr_list_sessions (e.g. t1 or rohan/t7)'
        },
        lines: {
          type: 'number',
          description: 'Optional number of scrollback history lines to include'
        }
      },
      required: ['terminal']
    }
  },
  {
    name: 'tuff_herdr_file_read',
    label: 'Tuff: read file via herdr',
    description:
      'Read a UTF-8 text file via herdr-core on the local machine or a connected remote machine. Output is truncated at 64 KiB.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path, or path relative to cwd' },
        on: { type: 'string', description: 'Optional connected remote machine name' },
        cwd: { type: 'string', description: 'Optional working directory for relative paths' },
        offset: { type: 'number', description: 'Optional 1-based starting line number' },
        limit: { type: 'number', description: 'Optional maximum number of lines to return' }
      },
      required: ['path']
    }
  },
  {
    name: 'tuff_herdr_send_input',
    label: 'Tuff: send input to herdr terminal',
    description:
      'Paste text and submit Enter in a live herdr-core terminal session. Always asks the user every time.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        terminal: { type: 'string', description: 'Terminal address from tuff_herdr_list_sessions' },
        text: { type: 'string', description: 'Text to paste and submit' },
        force: {
          type: 'boolean',
          description: 'Force delivery even when the terminal is blocked (high risk)'
        },
        ifState: {
          type: 'string',
          enum: ['idle', 'working'],
          description: 'Only send when the terminal is in this OSC 7501 state'
        },
        wait: { type: 'boolean', description: 'Wait for the triggered turn to settle' },
        timeout: { type: 'number', description: 'Optional timeout in seconds when waiting' }
      },
      required: ['terminal', 'text']
    }
  },
  {
    name: 'tuff_herdr_file_write',
    label: 'Tuff: write file via herdr',
    description:
      'Atomically write UTF-8 text content to a file via herdr-core locally or on a connected remote machine. Always asks the user every time.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path, or path relative to cwd' },
        content: { type: 'string', description: 'UTF-8 text content to write' },
        on: { type: 'string', description: 'Optional connected remote machine name' },
        cwd: { type: 'string', description: 'Optional working directory for relative paths' }
      },
      required: ['path', 'content']
    }
  },
  {
    name: 'tuff_herdr_file_edit',
    label: 'Tuff: edit file via herdr',
    description:
      'Apply atomic exact-match search/replace edits to a UTF-8 text file via herdr-core. Always asks the user every time.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Absolute path, or path relative to cwd' },
        edits: {
          type: 'array',
          description: 'Non-overlapping exact search/replace pairs',
          items: {
            type: 'object',
            properties: {
              old: { type: 'string', description: 'Exact text to find (must match once)' },
              new: { type: 'string', description: 'Replacement text' }
            },
            required: ['old', 'new']
          }
        },
        on: { type: 'string', description: 'Optional connected remote machine name' },
        cwd: { type: 'string', description: 'Optional working directory for relative paths' }
      },
      required: ['path', 'edits']
    }
  },
  {
    name: 'tuff_herdr_run_terminal',
    label: 'Tuff: start herdr terminal',
    description:
      'Launch a new persistent terminal or agent template via herdr-core locally or on a connected remote machine. Always asks the user every time.',
    risk: 'execute',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        argv: {
          type: 'array',
          items: { type: 'string' },
          description: 'Program and arguments, or [templateName, ...args]'
        },
        line: { type: 'string', description: 'Shell command line to run instead of argv' },
        cwd: { type: 'string', description: 'Working directory for the new terminal' },
        on: { type: 'string', description: 'Optional connected remote machine name' },
        name: { type: 'string', description: 'Optional display name for the terminal' },
        keep: { type: 'boolean', description: 'Restart with a recovery shell if lost' },
        labels: { type: 'object', description: 'Optional key/value metadata labels' },
        cols: { type: 'number', description: 'Initial terminal width in columns' },
        rows: { type: 'number', description: 'Initial terminal height in rows' },
        env: { type: 'object', description: 'Optional environment variable overrides' }
      }
    }
  },
  {
    name: 'tuff_herdr_exec',
    label: 'Tuff: run command via herdr',
    description:
      'Execute a non-interactive one-shot command via herdr-core locally or on a connected remote machine. Output is truncated at 64 KiB. Always asks the user every time.',
    risk: 'execute',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        argv: {
          type: 'array',
          items: { type: 'string' },
          description: 'Program and arguments executed directly without a shell'
        },
        line: { type: 'string', description: 'Shell command line executed instead of argv' },
        cwd: { type: 'string', description: 'Working directory for execution' },
        on: { type: 'string', description: 'Optional connected remote machine name' },
        env: { type: 'object', description: 'Optional environment variable overrides' },
        timeout: {
          type: 'number',
          description: 'Optional timeout in seconds (default 60, max 600)'
        },
        input: { type: 'string', description: 'Optional UTF-8 stdin text' }
      }
    }
  },
  {
    name: 'tuff_herdr_control_terminal',
    label: 'Tuff: control herdr terminal',
    description:
      'Control a herdr-core terminal session: interrupt, kill, rm, keep-on, or keep-off. Always asks the user every time.',
    risk: 'execute',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        terminal: { type: 'string', description: 'Terminal address from tuff_herdr_list_sessions' },
        action: {
          type: 'string',
          enum: ['interrupt', 'kill', 'rm', 'keep-on', 'keep-off'],
          description: 'Control action to execute on the terminal'
        },
        timeout: { type: 'number', description: 'Optional timeout in seconds for interrupt' }
      },
      required: ['terminal', 'action']
    }
  },
  {
    name: 'tuff_vault_list',
    label: 'Tuff: list secret vault keys',
    description:
      'List registered logical secret key names, labels, sensitivity tiers, and approval policies in Tuff Secret Vault. Strictly zero-plaintext.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    vaultOwned: true,
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'tuff_vault_ensure',
    label: 'Tuff: ensure secret vault keys',
    description:
      'Check whether 1-8 logical secret keys are ready in Tuff Secret Vault. Missing keys open a dedicated secure prompt on the desktop; never returns plaintext.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace'],
    vaultOwned: true,
    inputSchema: {
      type: 'object',
      properties: {
        keys: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              keyName: { type: 'string', description: 'Logical key name ^[A-Z][A-Z0-9_]{1,63}$' },
              reason: { type: 'string', description: 'Caller-declared purpose (max 200 chars)' },
              hint: { type: 'string', description: 'Optional format hint (max 80 chars)' }
            },
            required: ['keyName', 'reason']
          }
        }
      },
      required: ['keys']
    }
  },
  {
    name: 'tuff_vault_run',
    label: 'Tuff: run command with secret vault',
    description:
      'Execute a command directly (shell: false) with authorized Tuff Secret Vault keys injected into child environment variables. Returns stream-redacted bounded output, never plaintext secrets.',
    risk: 'execute',
    surfaces: ['home-ui', 'workspace', 'headless'],
    vaultOwned: true,
    inputSchema: {
      type: 'object',
      properties: {
        argv: {
          type: 'array',
          items: { type: 'string' },
          description: 'Executable and arguments array (never concatenated into a shell string)'
        },
        cwd: { type: 'string', description: 'Absolute working directory path' },
        bindings: {
          type: 'object',
          description: 'Map of target env var name to Secret Vault logical keyName (1-16 entries)'
        },
        reason: { type: 'string', description: 'Caller-declared purpose (max 200 chars)' },
        timeoutMs: { type: 'number', description: 'Optional execution timeout in ms' }
      },
      required: ['argv', 'cwd', 'bindings', 'reason']
    }
  },
  {
    name: 'tuff_vault_write_env',
    label: 'Tuff: write .env with secret vault',
    description:
      'Atomically write bound Tuff Secret Vault keys into a workspace-contained, .gitignore-covered .env file. Never returns secret values.',
    risk: 'write',
    surfaces: ['home-ui', 'workspace', 'headless'],
    vaultOwned: true,
    inputSchema: {
      type: 'object',
      properties: {
        filePath: { type: 'string', description: 'Absolute target .env or .env.<suffix> path' },
        workspaceRoot: { type: 'string', description: 'Absolute workspace root directory' },
        bindings: {
          type: 'object',
          description: 'Map of .env key name to Secret Vault logical keyName (1-16 entries)'
        },
        reason: { type: 'string', description: 'Caller-declared purpose (max 200 chars)' },
        ensureMissing: {
          type: 'boolean',
          description: 'When true (default), prompt the user to collect missing keys sequentially'
        }
      },
      required: ['filePath', 'workspaceRoot', 'bindings', 'reason']
    }
  }
]

const SPEC_BY_NAME = new Map<string, UnifiedGatewayToolSpec>(
  UNIFIED_GATEWAY_TOOL_SPECS.map((spec) => [spec.name, spec])
)

/**
 * External domain tool entry registered cleanly by parallel domains (e.g. Intelligence UI,
 * Tuffer/Miko, Platform/DevOps) so `@integrator` can wire them with a 1-line import without
 * editing core catalog arrays directly.
 */
export interface DomainToolEntry {
  readonly spec: UnifiedGatewayToolSpec
  readonly definition: ToolDefinition
}

const DOMAIN_TOOL_ENTRIES = new Map<string, { domainId: string; entry: DomainToolEntry }>()

/**
 * Registers domain-provided bridged tools into {@link UnifiedToolCatalog}.
 * Rejects empty domain IDs, vault-owned spoofing, or collisions with built-in gateway tools.
 */
export function registerDomainToolEntries(
  domainId: string,
  entries: readonly DomainToolEntry[]
): () => void {
  const normalizedDomain = domainId.trim()
  if (!normalizedDomain) {
    throw new Error('UnifiedToolCatalog: domainId must be a non-empty string')
  }
  for (const entry of entries) {
    const name = entry.spec.name.trim()
    if (!name || name !== entry.definition.name) {
      throw new Error(
        `UnifiedToolCatalog: domain tool spec name "${entry.spec.name}" must match definition name "${entry.definition.name}"`
      )
    }
    if (entry.spec.vaultOwned) {
      throw new Error(
        `UnifiedToolCatalog: external domain "${normalizedDomain}" cannot register vaultOwned tool "${name}"`
      )
    }
    if (SPEC_BY_NAME.has(name)) {
      throw new Error(`UnifiedToolCatalog: tool "${name}" collides with a built-in gateway tool`)
    }
    const existing = DOMAIN_TOOL_ENTRIES.get(name)
    if (existing && existing.domainId !== normalizedDomain) {
      throw new Error(
        `UnifiedToolCatalog: tool "${name}" is already registered by domain "${existing.domainId}"`
      )
    }
  }
  for (const entry of entries) {
    DOMAIN_TOOL_ENTRIES.set(entry.spec.name, { domainId: normalizedDomain, entry })
  }
  return () => {
    for (const entry of entries) {
      const current = DOMAIN_TOOL_ENTRIES.get(entry.spec.name)
      if (current?.domainId === normalizedDomain) {
        DOMAIN_TOOL_ENTRIES.delete(entry.spec.name)
      }
    }
  }
}

export function unregisterDomainToolEntries(domainId: string): void {
  const normalizedDomain = domainId.trim()
  for (const [name, record] of DOMAIN_TOOL_ENTRIES.entries()) {
    if (record.domainId === normalizedDomain) {
      DOMAIN_TOOL_ENTRIES.delete(name)
    }
  }
}

export const DOMAIN_CATALOG_TOOL_SPECS = Object.freeze({
  'intelligence-ui': INTELLIGENCE_UI_CATALOG_TOOLS,
  'tuffer-miko': TUFFER_MIKO_CATALOG_TOOLS,
  devops: DEVOPS_CATALOG_TOOLS,
  'secret-vault': SECRET_CATALOG_TOOLS
})

export const ALL_UNIFIED_CATALOG_TOOL_SPECS: readonly UnifiedGatewayToolSpec[] = [
  ...UNIFIED_GATEWAY_TOOL_SPECS,
  ...INTELLIGENCE_UI_CATALOG_TOOLS,
  ...TUFFER_MIKO_CATALOG_TOOLS,
  ...DEVOPS_CATALOG_TOOLS,
  ...SECRET_CATALOG_TOOLS
]

const ALLOWED_SECRET_VAULT_EXTENSION_NAMES = new Set(SECRET_CATALOG_TOOLS.map((spec) => spec.name))

export interface SecretVaultExtensionToolEntry {
  readonly spec: UnifiedGatewayToolSpec
  readonly execute: (
    args: Record<string, unknown>,
    signal: AbortSignal
  ) => Promise<{ output: string; isError: boolean }>
}

const SECRET_VAULT_EXTENSION_ENTRIES = new Map<string, SecretVaultExtensionToolEntry>()

/**
 * Registers host-owned Secret Vault extension tools (`tuff_vault_request_secret`, `tuff_vault_http`)
 * strictly behind Secret Vault's independent beta flag and zero-plaintext gate (never routed
 * through `toolGatewayModule.requestConfirmation`).
 */
export function registerSecretVaultExtensionTools(
  entries: readonly SecretVaultExtensionToolEntry[]
): () => void {
  for (const entry of entries) {
    const name = entry.spec.name.trim()
    if (!ALLOWED_SECRET_VAULT_EXTENSION_NAMES.has(name) || entry.spec.vaultOwned !== true) {
      throw new Error(
        `UnifiedToolCatalog: "${entry.spec.name}" is not an authorized vaultOwned extension tool`
      )
    }
  }
  for (const entry of entries) {
    SECRET_VAULT_EXTENSION_ENTRIES.set(entry.spec.name, entry)
  }
  return () => {
    for (const entry of entries) {
      if (SECRET_VAULT_EXTENSION_ENTRIES.get(entry.spec.name) === entry) {
        SECRET_VAULT_EXTENSION_ENTRIES.delete(entry.spec.name)
      }
    }
  }
}

export interface BuiltinDomainCatalogDeps {
  readonly intelligenceUi?: IntelligenceUiToolDispatcherDeps
  readonly tufferMiko?: TufferMikoToolRuntimeHandlers
  readonly devops?: DevOpsToolDispatcherDeps
  readonly secretVault?: SecretExtensionDispatcherDeps
}

/**
 * Wires all 4 integrated domain tool packs (`intelligence-ui`, `tuffer-miko`, `devops`,
 * `secret-vault`) into {@link UnifiedToolCatalog} while keeping non-vault tools behind
 * `toolGateway` confirmation and vault extensions strictly behind Secret Vault's independent gate.
 */
export function registerBuiltinDomainCatalogTools(deps: BuiltinDomainCatalogDeps): () => void {
  const disposers: Array<() => void> = []
  try {
    if (deps.intelligenceUi) {
      const dispatcher = createIntelligenceUiToolDispatcher(deps.intelligenceUi)
      disposers.push(
        registerDomainToolEntries(
          'intelligence-ui',
          INTELLIGENCE_UI_CATALOG_TOOLS.map((spec) => ({
            spec,
            definition: {
              name: spec.name,
              label: spec.label,
              description: spec.description,
              inputSchema: spec.inputSchema,
              risk: spec.risk,
              summarize: () => spec.label,
              execute: async (args) => await dispatcher.dispatch(spec.name, args)
            }
          }))
        )
      )
    }
    if (deps.tufferMiko) {
      const dispatcher = createTufferMikoMcpDispatcher(deps.tufferMiko)
      disposers.push(
        registerDomainToolEntries(
          'tuffer-miko',
          TUFFER_MIKO_CATALOG_TOOLS.map((spec) => ({
            spec,
            definition: {
              name: spec.name,
              label: spec.label,
              description: spec.description,
              inputSchema: spec.inputSchema,
              risk: spec.risk,
              summarize: () => spec.label,
              execute: async (args) => await dispatcher.dispatch(spec.name, args)
            }
          }))
        )
      )
    }
    if (deps.devops) {
      const dispatcher = createDevOpsToolDispatcher(deps.devops)
      disposers.push(
        registerDomainToolEntries(
          'devops',
          DEVOPS_CATALOG_TOOLS.map((spec) => ({
            spec,
            definition: {
              name: spec.name,
              label: spec.label,
              description: spec.description,
              inputSchema: spec.inputSchema,
              risk: spec.risk,
              summarize: () => spec.label,
              execute: async (args) => await dispatcher.dispatch(spec.name, args)
            }
          }))
        )
      )
    }
    if (deps.secretVault) {
      const dispatcher = createSecretExtensionDispatcher(deps.secretVault)
      disposers.push(
        registerSecretVaultExtensionTools(
          SECRET_CATALOG_TOOLS.map((spec) => ({
            spec,
            execute: async (args, signal) => await dispatcher.dispatch(spec.name, args, signal)
          }))
        )
      )
    }
  } catch (error) {
    for (const dispose of disposers.reverse()) {
      dispose()
    }
    throw error
  }
  return () => {
    for (const dispose of disposers.reverse()) {
      dispose()
    }
  }
}

export function listRegisteredDomainToolEntries(): readonly DomainToolEntry[] {
  return Array.from(DOMAIN_TOOL_ENTRIES.values(), (record) => record.entry)
}

function resolveGatewaySpec(toolId: string): UnifiedGatewayToolSpec | undefined {
  return (
    SPEC_BY_NAME.get(toolId) ??
    SECRET_VAULT_EXTENSION_ENTRIES.get(toolId)?.spec ??
    DOMAIN_TOOL_ENTRIES.get(toolId)?.entry.spec
  )
}

export function stableStringifyToolArgs(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringifyToolArgs).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
      left < right ? -1 : left > right ? 1 : 0
    )
    return `{${entries.map(([key, nested]) => `${JSON.stringify(key)}:${stableStringifyToolArgs(nested)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null) ?? 'null'
}

export function hashToolArgs(value: unknown): string {
  return createHash('sha256').update(stableStringifyToolArgs(value)).digest('hex')
}

export type SecretVaultEnabledReader = () => boolean

let secretVaultEnabledReader: SecretVaultEnabledReader | null = null

export function createMainStorageSecretVaultEnabledReader(deps: {
  isMainStorageReady: () => boolean
  getMainConfig: (key: StorageList.APP_SETTING) => unknown
}): SecretVaultEnabledReader {
  return () => {
    try {
      if (!deps.isMainStorageReady()) {
        return false
      }
      const appSetting = deps.getMainConfig(StorageList.APP_SETTING) as
        | Parameters<typeof isBetaFeatureEnabled>[0]
        | undefined
      return isBetaFeatureEnabled(appSetting, 'secretVault')
    } catch {
      return false
    }
  }
}

export function setSecretVaultEnabledReader(reader: SecretVaultEnabledReader | null): void {
  secretVaultEnabledReader = reader
}

function defaultIsSecretVaultEnabled(): boolean {
  if (!secretVaultEnabledReader) {
    return false
  }
  try {
    return secretVaultEnabledReader() === true
  } catch {
    return false
  }
}

async function defaultLoadSecretVaultService(): Promise<VaultServiceSubset | null> {
  try {
    const { secretVaultModule } = await import('../secret-vault')
    return secretVaultModule.getService()
  } catch {
    return null
  }
}

function stableFailure(code: StableToolErrorCode): UnifiedToolExecutionOutcome {
  return {
    success: false,
    isError: true,
    errorCode: code,
    error: formatStableToolError(projectToolErrorCode(code))
  }
}

function formatInputForConfirmation(
  args: Record<string, unknown>,
  sanitizeInput?: (value: unknown) => unknown
): string {
  const safeArgs = sanitizeInput ? sanitizeInput(args) : args
  try {
    return truncateForModel(JSON.stringify(safeArgs, null, 2) ?? '{}')
  } catch {
    return '{}'
  }
}

/**
 * Unified tool adapter bridging surface-safe `tool-gateway` and `secret-vault` tools into
 * `PiAgentRuntimeHost` tool resolution and execution:
 * - Standard gateway tools (`tuff_herdr_*`, `tuff_list_features`, `tuff_invoke_feature`,
 *   `tuff_search_files`, `tuff_read_file`, etc.) always pass through the single
 *   `toolGatewayModule.requestConfirmation` gate with narrow per-argument / `classify`
 *   `rememberKey` rules and a 64 KiB `truncateForModel` bound.
 * - `tuff_vault_*` tools preserve `secret-vault-contracts.md` gate isolation: gated by
 *   `betaFeatures.secretVault`, never routed through `toolGatewayModule.requestConfirmation`
 *   so `tool-gateway` `mode: 'full'` cannot bypass Secret Vault protection, and bounded at 64 KiB.
 */
export class UnifiedToolCatalog {
  private readonly getAgentTool: (toolId: string) => AgentTool | null
  private readonly createGatewayRegistry: () => Map<string, ToolDefinition>
  private readonly requestConfirmation: (
    request: Omit<ConfirmationRequest, 'callId'>,
    signal: AbortSignal
  ) => Promise<ConfirmationDecision>
  private readonly isSecretVaultEnabled: () => boolean
  private readonly loadSecretVaultService: () => Promise<VaultServiceSubset | null>
  private readonly truncate: (text: string) => string
  private readonly maxSessionBuckets: number
  private readonly maxApprovalsPerBucket: number
  private readonly rememberedBySession = new Map<string, Set<string>>()

  constructor(deps: UnifiedToolCatalogDeps = {}) {
    this.getAgentTool = deps.getAgentTool ?? ((toolId) => toolRegistry.getTool(toolId))
    this.createGatewayRegistry =
      deps.createGatewayRegistry ??
      (() =>
        typeof toolGatewayModule.createRegistry === 'function'
          ? toolGatewayModule.createRegistry()
          : new Map())
    this.requestConfirmation =
      deps.requestConfirmation ??
      ((request, signal) => toolGatewayModule.requestConfirmation(request, signal))
    this.isSecretVaultEnabled = deps.isSecretVaultEnabled ?? defaultIsSecretVaultEnabled
    this.loadSecretVaultService = deps.loadSecretVaultService ?? defaultLoadSecretVaultService
    this.truncate = deps.truncate ?? truncateForModel
    this.maxSessionBuckets = deps.maxSessionBuckets ?? DEFAULT_MAX_SESSION_BUCKETS
    this.maxApprovalsPerBucket = deps.maxApprovalsPerBucket ?? DEFAULT_MAX_APPROVALS_PER_BUCKET
  }

  isBridgedGatewayTool(toolId: string): boolean {
    return (
      SPEC_BY_NAME.has(toolId) ||
      SECRET_VAULT_EXTENSION_ENTRIES.has(toolId) ||
      DOMAIN_TOOL_ENTRIES.has(toolId)
    )
  }

  isVaultTool(toolId: string): boolean {
    return (
      SPEC_BY_NAME.get(toolId)?.vaultOwned === true || SECRET_VAULT_EXTENSION_ENTRIES.has(toolId)
    )
  }

  listSurfaceGatewayToolIds(surface: UnifiedToolSurface = 'workspace'): string[] {
    const gatewayRegistry = this.createGatewayRegistry()
    const vaultEnabled = this.isSecretVaultEnabled()
    const ids: string[] = []
    for (const spec of UNIFIED_GATEWAY_TOOL_SPECS) {
      if (!spec.surfaces.includes(surface)) continue
      if (spec.vaultOwned) {
        if (vaultEnabled) ids.push(spec.name)
        continue
      }
      if (gatewayRegistry.has(spec.name)) {
        ids.push(spec.name)
      }
    }
    if (vaultEnabled) {
      for (const entry of SECRET_VAULT_EXTENSION_ENTRIES.values()) {
        if (entry.spec.surfaces.includes(surface)) {
          ids.push(entry.spec.name)
        }
      }
    }
    for (const { entry } of DOMAIN_TOOL_ENTRIES.values()) {
      if (entry.spec.surfaces.includes(surface)) {
        ids.push(entry.spec.name)
      }
    }
    return ids
  }

  getToolSpec(
    toolId: string,
    options: { surface?: UnifiedToolSurface; gatewayRegistry?: Map<string, ToolDefinition> } = {}
  ): UnifiedToolSpec | null {
    const agentTool = this.getAgentTool(toolId)
    if (agentTool) {
      return {
        source: 'agent-registry',
        id: agentTool.id,
        name: agentTool.name,
        description: agentTool.description,
        inputSchema: agentTool.inputSchema,
        permissions: agentTool.permissions
      }
    }

    const spec = resolveGatewaySpec(toolId)
    if (!spec) return null
    const surface = options.surface ?? 'workspace'
    if (!spec.surfaces.includes(surface)) return null

    if (spec.vaultOwned) {
      if (!this.isSecretVaultEnabled()) return null
      return {
        source: 'secret-vault',
        id: spec.name,
        name: spec.label,
        description: spec.description,
        inputSchema: spec.inputSchema,
        risk: spec.risk
      }
    }

    const domainEntry = DOMAIN_TOOL_ENTRIES.get(toolId)?.entry
    if (domainEntry) {
      return {
        source: 'tool-gateway',
        id: domainEntry.spec.name,
        name: domainEntry.definition.label ?? domainEntry.spec.label,
        description: domainEntry.definition.description ?? domainEntry.spec.description,
        inputSchema: domainEntry.definition.inputSchema ?? domainEntry.spec.inputSchema,
        risk: domainEntry.definition.risk
      }
    }

    const gatewayRegistry = options.gatewayRegistry ?? this.createGatewayRegistry()
    const definition = gatewayRegistry.get(spec.name)
    if (!definition) return null

    return {
      source: 'tool-gateway',
      id: spec.name,
      name: definition.label ?? spec.label,
      description: definition.description ?? spec.description,
      inputSchema: definition.inputSchema ?? spec.inputSchema,
      risk: definition.risk
    }
  }

  resolveRuntimeToolSpecs(
    allowedToolIds: string[],
    options: { surface?: UnifiedToolSurface } = {}
  ): PiRuntimeToolSpec[] {
    let gatewayRegistry: Map<string, ToolDefinition> | undefined
    const seen = new Set<string>()
    const resolved: PiRuntimeToolSpec[] = []

    for (const toolId of allowedToolIds) {
      if (seen.has(toolId)) continue
      seen.add(toolId)

      const spec = resolveGatewaySpec(toolId)
      if (spec && !spec.vaultOwned && !DOMAIN_TOOL_ENTRIES.has(toolId) && !gatewayRegistry) {
        gatewayRegistry = this.createGatewayRegistry()
      }

      const entry = this.getToolSpec(toolId, {
        surface: options.surface,
        gatewayRegistry
      })
      if (!entry) continue
      resolved.push({
        id: entry.id,
        name: entry.name,
        description: entry.description,
        inputSchema: entry.inputSchema
      })
    }

    return resolved
  }

  resetSessionApprovals(sessionId?: string): void {
    if (sessionId) {
      this.rememberedBySession.delete(sessionId)
    } else {
      this.rememberedBySession.clear()
    }
  }

  private isRemembered(sessionId: string, rememberKey: string): boolean {
    const bucket = this.rememberedBySession.get(sessionId)
    return bucket?.has(rememberKey) === true
  }

  private rememberApproval(sessionId: string, rememberKey: string): void {
    let bucket = this.rememberedBySession.get(sessionId)
    if (bucket) {
      this.rememberedBySession.delete(sessionId)
      this.rememberedBySession.set(sessionId, bucket)
    } else {
      bucket = new Set<string>()
      this.rememberedBySession.set(sessionId, bucket)
      while (this.rememberedBySession.size > this.maxSessionBuckets) {
        const oldest = this.rememberedBySession.keys().next().value
        if (oldest === undefined || oldest === sessionId) break
        this.rememberedBySession.delete(oldest)
      }
    }
    if (bucket.has(rememberKey)) {
      bucket.delete(rememberKey)
    }
    bucket.add(rememberKey)
    while (bucket.size > this.maxApprovalsPerBucket) {
      const oldestKey = bucket.values().next().value
      if (oldestKey === undefined) break
      bucket.delete(oldestKey)
    }
  }

  private async resolveToolCallPlan(
    definition: ToolDefinition,
    args: Record<string, unknown>
  ): Promise<ToolCallPlan> {
    const defaultRememberKey = `${definition.name}:${hashToolArgs(args)}`
    if (!definition.classify) {
      return {
        risk: definition.risk,
        summary: definition.summarize(args),
        rememberKey: defaultRememberKey
      }
    }
    try {
      const plan = await definition.classify(args)
      return {
        risk: plan.risk,
        summary: plan.summary || definition.summarize(args),
        rememberKey: plan.rememberKey || defaultRememberKey
      }
    } catch {
      // Fail closed: a tool that cannot classify its call must re-ask as execute risk.
      return {
        risk: 'execute',
        summary: definition.summarize(args),
        rememberKey: `${definition.name}:fallback:${hashToolArgs(args)}`
      }
    }
  }

  async executeBridgedTool(
    toolId: string,
    rawInput: unknown,
    context: UnifiedGatewayToolExecutionContext,
    options: { surface?: UnifiedToolSurface } = {}
  ): Promise<UnifiedToolExecutionOutcome> {
    if (context.signal.aborted) {
      return stableFailure('TOOL_EXECUTION_ABORTED')
    }

    const spec = resolveGatewaySpec(toolId)
    const surface = options.surface ?? 'workspace'
    if (!spec || !spec.surfaces.includes(surface)) {
      return stableFailure('TOOL_NOT_FOUND')
    }

    const args =
      rawInput && typeof rawInput === 'object' && !Array.isArray(rawInput)
        ? (rawInput as Record<string, unknown>)
        : rawInput === undefined
          ? {}
          : null
    if (!args) {
      return stableFailure('TOOL_INPUT_INVALID')
    }

    const validationError = validateToolInputAgainstSchema(args, spec.inputSchema)
    if (validationError) {
      return stableFailure('TOOL_INPUT_INVALID')
    }

    if (spec.vaultOwned) {
      return await this.executeVaultTool(spec.name, args, context)
    }

    const definition =
      DOMAIN_TOOL_ENTRIES.get(spec.name)?.entry.definition ??
      this.createGatewayRegistry().get(spec.name)
    if (!definition) {
      return stableFailure('TOOL_NOT_FOUND')
    }

    const plan = await this.resolveToolCallPlan(definition, args)
    if (context.signal.aborted) {
      return stableFailure('TOOL_EXECUTION_ABORTED')
    }

    const canReuseRemembered =
      !context.bypassRemembered &&
      isRememberable(plan.risk) &&
      this.isRemembered(context.sessionId, plan.rememberKey)

    if (!canReuseRemembered) {
      let decision: ConfirmationDecision
      try {
        decision = await this.requestConfirmation(
          {
            tool: definition.name,
            risk: plan.risk,
            summary: plan.summary,
            input: formatInputForConfirmation(args, context.sanitizeInput),
            ...(context.origin ? { origin: context.origin } : {})
          },
          context.signal
        )
      } catch (error) {
        if (context.signal.aborted) {
          return stableFailure('TOOL_EXECUTION_ABORTED')
        }
        if (!(error instanceof ToolConfirmationUnavailableError)) {
          catalogLog.warn(
            `UnifiedToolCatalog confirmation gate failed for ${definition.name} | ${describeToolFailure(error)}`
          )
        }
        return stableFailure('TOOL_CONFIRMATION_UNAVAILABLE')
      }

      if (context.signal.aborted) {
        return stableFailure('TOOL_EXECUTION_ABORTED')
      }
      if (!decision.approved) {
        return stableFailure('TOOL_APPROVAL_DENIED')
      }
      if (decision.remember && isRememberable(plan.risk)) {
        this.rememberApproval(context.sessionId, plan.rememberKey)
      }
    }

    await context.beforeExecute?.()
    if (context.signal.aborted) {
      return stableFailure('TOOL_EXECUTION_ABORTED')
    }

    try {
      const result = await definition.execute(args)
      if (result.isError) {
        const code = result.code ?? 'TOOL_EXECUTION_FAILED'
        return stableFailure(code)
      }
      return {
        success: true,
        isError: false,
        // Structured UI render envelopes are already validated and bounded by
        // `tool-registry.ts`; slicing them at 64 KiB would corrupt JSON.
        output: spec.uiRender ? result.output : this.truncate(result.output)
      }
    } catch (error) {
      const projection = projectToolError(error)
      catalogLog.warn(
        `UnifiedToolCatalog tool failed: ${formatStableToolError(projection)} tool=${definition.name} | ${describeToolFailure(error)}`
      )
      return {
        success: false,
        isError: true,
        errorCode: projection.code,
        error: formatStableToolError(projection)
      }
    }
  }

  /**
   * Executes Secret Vault tools strictly through Secret Vault's independent gate (`caller:
   * 'home-agent'`), never calling `toolGatewayModule.requestConfirmation` so `tool-gateway`
   * `mode: 'full'` cannot bypass Secret Vault protection.
   */
  private async executeVaultTool(
    toolName: string,
    args: Record<string, unknown>,
    context: UnifiedGatewayToolExecutionContext
  ): Promise<UnifiedToolExecutionOutcome> {
    if (!this.isSecretVaultEnabled()) {
      return {
        success: false,
        isError: true,
        errorCode: 'TOOL_SERVICE_UNAVAILABLE',
        error: `${SecretVaultErrorCode.Disabled}: Secret Vault is disabled in Tuff settings.`
      }
    }

    const vault = await this.loadSecretVaultService()
    if (!vault || !vault.isEnabled()) {
      return {
        success: false,
        isError: true,
        errorCode: 'TOOL_SERVICE_UNAVAILABLE',
        error: `${SecretVaultErrorCode.Disabled}: Secret Vault is disabled in Tuff settings.`
      }
    }

    await context.beforeExecute?.()
    if (context.signal.aborted) {
      return stableFailure('TOOL_EXECUTION_ABORTED')
    }

    const callContext = { caller: 'home-agent' as const, signal: context.signal }
    try {
      if (toolName === 'tuff_vault_list') {
        const output = await vault.list(callContext)
        return {
          success: true,
          isError: false,
          output: this.truncate(JSON.stringify(output, null, 2))
        }
      }
      if (toolName === 'tuff_vault_ensure') {
        const output = await vault.ensure(args as unknown as VaultEnsureInput, callContext)
        return {
          success: true,
          isError: false,
          output: this.truncate(JSON.stringify(output, null, 2))
        }
      }
      if (toolName === 'tuff_vault_run') {
        const output = await vault.run(args as unknown as VaultRunInput, callContext)
        const serialized = this.truncate(JSON.stringify(output, null, 2))
        if (output.timedOut === true) {
          return {
            success: false,
            isError: true,
            errorCode: 'TOOL_EXECUTION_TIMEOUT',
            error: formatStableToolError(projectToolErrorCode('TOOL_EXECUTION_TIMEOUT'))
          }
        }
        return {
          success: true,
          isError: false,
          output: serialized
        }
      }
      if (toolName === 'tuff_vault_write_env') {
        const output = await vault.writeEnv(args as unknown as VaultWriteEnvInput, callContext)
        return {
          success: true,
          isError: false,
          output: this.truncate(JSON.stringify(output, null, 2))
        }
      }
      const vaultExtension = SECRET_VAULT_EXTENSION_ENTRIES.get(toolName)
      if (vaultExtension) {
        const result = await vaultExtension.execute(args, context.signal)
        if (result.isError) {
          return {
            success: false,
            isError: true,
            errorCode: 'TOOL_EXECUTION_FAILED',
            error: this.truncate(result.output)
          }
        }
        return {
          success: true,
          isError: false,
          output: this.truncate(result.output)
        }
      }
      return stableFailure('TOOL_NOT_FOUND')
    } catch (error) {
      if (context.signal.aborted) {
        return stableFailure('TOOL_EXECUTION_ABORTED')
      }
      if (isSecretVaultError(error)) {
        const errorCode: StableToolErrorCode =
          error.code === SecretVaultErrorCode.Disabled ||
          error.code === SecretVaultErrorCode.KillSwitchActive ||
          error.code === SecretVaultErrorCode.QueueFull ||
          error.code === SecretVaultErrorCode.MasterLocked
            ? 'TOOL_SERVICE_UNAVAILABLE'
            : error.code === SecretVaultErrorCode.PromptUnavailable
              ? 'TOOL_CONFIRMATION_UNAVAILABLE'
              : error.code === SecretVaultErrorCode.UserDenied
                ? 'TOOL_APPROVAL_DENIED'
                : error.code === SecretVaultErrorCode.PromptTimeout ||
                    error.code === SecretVaultErrorCode.ExecTimeout
                  ? 'TOOL_EXECUTION_TIMEOUT'
                  : error.code === SecretVaultErrorCode.InvalidInput ||
                      error.code === SecretVaultErrorCode.InvalidKeyName ||
                      error.code === SecretVaultErrorCode.EnvPathForbidden ||
                      error.code === SecretVaultErrorCode.EnvNotIgnored
                    ? 'TOOL_INPUT_INVALID'
                    : 'TOOL_EXECUTION_FAILED'
        return {
          success: false,
          isError: true,
          errorCode,
          error: `${error.code}: ${error.message}`
        }
      }
      const projection = projectToolError(error)
      catalogLog.warn(
        `UnifiedToolCatalog vault tool failed: ${formatStableToolError(projection)} tool=${toolName} | ${describeToolFailure(error)}`
      )
      return {
        success: false,
        isError: true,
        errorCode: projection.code,
        error: formatStableToolError(projection)
      }
    }
  }
}

export const unifiedToolCatalog = new UnifiedToolCatalog()
