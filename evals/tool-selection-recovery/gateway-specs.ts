import type { EvalToolDefinition } from '../shared/types'

/**
 * Electron-free typed contract for Tuff's `UNIFIED_GATEWAY_TOOL_SPECS` defined in
 * `apps/core-app/src/main/modules/ai/unified-tool-catalog.ts`.
 *
 * Zero-drift guarantee: `evals/tool-selection-recovery/grader.test.ts` parses
 * `unified-tool-catalog.ts` via the TypeScript compiler AST and asserts exact parity
 * of every tool name, risk level, surface set, required properties, and property keys.
 */

export type GatewayToolSurface = 'home-ui' | 'workspace' | 'headless'
export type GatewayToolRisk = 'read' | 'write' | 'execute'

export interface EvalUnifiedGatewayToolSpec extends EvalToolDefinition {
  readonly label: string
  readonly risk: GatewayToolRisk
  readonly surfaces: readonly GatewayToolSurface[]
  readonly vaultOwned?: boolean
  readonly uiRender?: boolean
}

const PATH_SCHEMA: Record<string, unknown> = {
  type: 'string',
  description: 'Absolute path, or one starting with ~',
}

export const EVAL_UNIFIED_GATEWAY_TOOL_SPECS: readonly EvalUnifiedGatewayToolSpec[] = [
  {
    name: 'tuff_search_files',
    label: 'Tuff: search files',
    description:
      'Search this machine\'s indexed files via CoreBox search. Returns matching file names and absolute paths.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace', 'headless'],
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for' },
        limit: { type: 'number', description: 'Maximum hits to return (1-50, default 20)' },
      },
      required: ['query'],
    },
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
        path: PATH_SCHEMA,
      },
      required: ['path'],
    },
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
        content: { type: 'string', description: 'Full UTF-8 text content to write' },
      },
      required: ['path', 'content'],
    },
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
        path: PATH_SCHEMA,
      },
      required: ['path'],
    },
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
          description: 'OpenUI Lang DSL specification defining the component tree',
        },
      },
      required: ['spec'],
    },
  },
  {
    name: 'tuff_render_sandbox_ui',
    label: 'Tuff: render sandboxed interactive UI',
    description:
      'Render a bespoke interactive HTML/CSS/JS UI inside an isolated opaque-origin sandbox.',
    risk: 'read',
    surfaces: ['home-ui', 'workspace'],
    uiRender: true,
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        initialHeight: { type: 'number' },
        placeholderMessages: { type: 'array', items: { type: 'string' } },
        css: { type: 'string' },
        html: { type: 'string' },
        jsFunctions: { type: 'string' },
        jsExpressions: { type: 'array', items: { type: 'string' } },
        mode: { type: 'string', enum: ['inline', 'canvas'] },
        description: { type: 'string' },
      },
      required: ['html'],
    },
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
        title: { type: 'string' },
        description: { type: 'string' },
        submitLabel: { type: 'string' },
        fields: { type: 'array' },
      },
      required: ['fields'],
    },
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
        type: { type: 'string' },
        title: { type: 'string' },
        labels: { type: 'array', items: { type: 'string' } },
        series: { type: 'array' },
        xLabel: { type: 'string' },
        yLabel: { type: 'string' },
        stacked: { type: 'boolean' },
        showValues: { type: 'boolean' },
      },
      required: ['type', 'labels', 'series'],
    },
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
      properties: {},
    },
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
        text: { type: 'string', description: 'Optional text argument for the feature' },
      },
      required: ['plugin', 'feature'],
    },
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
        id: { type: 'string', description: 'Active skill ID' },
      },
      required: ['id'],
    },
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
          description: 'Include finished sessions in addition to live ones (default false)',
        },
        labels: {
          type: 'object',
          description: 'Optional key/value label filter',
        },
      },
    },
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
          description: 'Terminal address from tuff_herdr_list_sessions (e.g. t1 or rohan/t7)',
        },
        lines: {
          type: 'number',
          description: 'Optional number of scrollback history lines to include',
        },
      },
      required: ['terminal'],
    },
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
        limit: { type: 'number', description: 'Optional maximum number of lines to return' },
      },
      required: ['path'],
    },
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
          description: 'Force delivery even when the terminal is blocked (high risk)',
        },
        ifState: {
          type: 'string',
          enum: ['idle', 'working'],
          description: 'Only send when the terminal is in this OSC 7501 state',
        },
        wait: { type: 'boolean', description: 'Wait for the triggered turn to settle' },
        timeout: { type: 'number', description: 'Optional timeout in seconds when waiting' },
      },
      required: ['terminal', 'text'],
    },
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
        cwd: { type: 'string', description: 'Optional working directory for relative paths' },
      },
      required: ['path', 'content'],
    },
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
              new: { type: 'string', description: 'Replacement text' },
            },
            required: ['old', 'new'],
          },
        },
        on: { type: 'string', description: 'Optional connected remote machine name' },
        cwd: { type: 'string', description: 'Optional working directory for relative paths' },
      },
      required: ['path', 'edits'],
    },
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
          description: 'Program and arguments, or [templateName, ...args]',
        },
        line: { type: 'string', description: 'Shell command line to run instead of argv' },
        cwd: { type: 'string', description: 'Working directory for the new terminal' },
        on: { type: 'string', description: 'Optional connected remote machine name' },
        name: { type: 'string', description: 'Optional display name for the terminal' },
        keep: { type: 'boolean', description: 'Restart with a recovery shell if lost' },
        labels: { type: 'object', description: 'Optional key/value metadata labels' },
        cols: { type: 'number', description: 'Initial terminal width in columns' },
        rows: { type: 'number', description: 'Initial terminal height in rows' },
        env: { type: 'object', description: 'Optional environment variable overrides' },
      },
    },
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
          description: 'Program and arguments executed directly without a shell',
        },
        line: { type: 'string', description: 'Shell command line executed instead of argv' },
        cwd: { type: 'string', description: 'Working directory for execution' },
        on: { type: 'string', description: 'Optional connected remote machine name' },
        env: { type: 'object', description: 'Optional environment variable overrides' },
        timeout: {
          type: 'number',
          description: 'Optional timeout in seconds (default 60, max 600)',
        },
        input: { type: 'string', description: 'Optional UTF-8 stdin text' },
      },
    },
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
          description: 'Control action to execute on the terminal',
        },
        timeout: { type: 'number', description: 'Optional timeout in seconds for interrupt' },
      },
      required: ['terminal', 'action'],
    },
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
      properties: {},
    },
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
              hint: { type: 'string', description: 'Optional format hint (max 80 chars)' },
            },
            required: ['keyName', 'reason'],
          },
        },
      },
      required: ['keys'],
    },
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
          description: 'Executable and arguments array (never concatenated into a shell string)',
        },
        cwd: { type: 'string', description: 'Absolute working directory path' },
        bindings: {
          type: 'object',
          description: 'Map of target env var name to Secret Vault logical keyName (1-16 entries)',
        },
        reason: { type: 'string', description: 'Caller-declared purpose (max 200 chars)' },
        timeoutMs: { type: 'number', description: 'Optional execution timeout in ms' },
      },
      required: ['argv', 'cwd', 'bindings', 'reason'],
    },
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
          description: 'Map of .env key name to Secret Vault logical keyName (1-16 entries)',
        },
        reason: { type: 'string', description: 'Caller-declared purpose (max 200 chars)' },
        ensureMissing: {
          type: 'boolean',
          description: 'When true (default), prompt the user to collect missing keys sequentially',
        },
      },
      required: ['filePath', 'workspaceRoot', 'bindings', 'reason'],
    },
  },
]

export function selectGatewayEvalTools(names?: readonly string[]): EvalToolDefinition[] {
  const specs = names
    ? EVAL_UNIFIED_GATEWAY_TOOL_SPECS.filter(spec => names.includes(spec.name))
    : EVAL_UNIFIED_GATEWAY_TOOL_SPECS
  return specs.map(spec => ({
    name: spec.name,
    description: spec.description,
    inputSchema: spec.inputSchema,
  }))
}
