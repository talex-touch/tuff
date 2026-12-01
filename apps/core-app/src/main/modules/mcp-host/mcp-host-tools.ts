/**
 * What Tuff offers to a connected agent, and how each offer reaches the tool
 * that actually does the work.
 *
 * The list is hand-written rather than derived from the registry. An external
 * client is not the home conversation: it has no Tuff UI to draw into, and its
 * model has never seen this product. Three consequences, all deliberate:
 *
 * - `tuff_render_chart` / `tuff_render_form` / `tuff_render_widget` are absent.
 *   Their whole result is something on the user's screen, so a client that only
 *   reads text would call them and appear to hang.
 * - `tuff_mcp_list_tools` / `tuff_mcp_call` are absent: they proxy Tuff's own
 *   client-side MCP servers, and a connected agent already brings its own.
 * - Descriptions and input schemas are written for the wire. `summarize()` in
 *   the registry is phrased for the confirmation card the user reads; it is not
 *   an argument contract.
 */

import type { ToolDefinition, ToolResult } from '../tool-gateway/tool-registry'
import type { LocalSkillEntry } from '../ai/skill-local-sources'
import type {
  SecretVaultService,
  VaultEnsureInput,
  VaultRunInput,
  VaultWriteEnvInput
} from '../secret-vault'
import { listEnabledLocalSkills } from '../ai/skill-local-sources'
import {
  describeToolFailure,
  formatStableToolError,
  projectToolError
} from '../ai/tool-error-projection'
import { isSecretVaultError, SecretVaultErrorCode } from '../secret-vault/types'
import { truncateForModel } from '../tool-gateway/tool-registry'
import { createLogger } from '../../utils/logger'

const mcpHostToolsLog = createLogger('mcp-host').child('Tools')

/** Mirrors the gateway's `ToolRisk`, so a card reads the same wherever it came from. */
export type McpHostRisk = 'read' | 'write' | 'execute'

export interface McpHostToolSpec {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  risk: McpHostRisk
  /**
   * Whether a fresh install offers it. Anything that writes, opens or runs
   * starts off: the user turns those on deliberately, one at a time.
   */
  defaultEnabled: boolean
  /**
   * Set when the tool is implemented here rather than in the shared registry.
   * The registry stays the one home conversation's surface; a tool that only
   * makes sense over the wire lives beside the wire.
   */
  hostOwned?: boolean
  /**
   * Set for Secret Vault Broker tools. Vault tools are gated by `betaFeatures.secretVault`,
   * default to disabled, and enforce Secret Vault's own independent authorization gate
   * (never bypassed by `tool-gateway` `mode: 'full'`).
   */
  vaultOwned?: boolean
}

const pathProperty = { type: 'string', description: 'Absolute path, or one starting with ~' }

export const MCP_HOST_TOOL_SPECS: readonly McpHostToolSpec[] = [
  {
    name: 'tuff_search_files',
    description:
      "Search this machine's file index — the same index Tuff's launcher searches, so results match what the user sees there. Returns one tab-separated `name<TAB>path` row per hit.",
    risk: 'read',
    defaultEnabled: true,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to look for' },
        limit: { type: 'number', description: 'Maximum hits to return (1-50, default 20)' }
      },
      required: ['query'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_read_file',
    description:
      'Read one text file from this machine by absolute path. Refuses directories, binary files, and anything over 256 KiB.',
    risk: 'read',
    defaultEnabled: true,
    inputSchema: {
      type: 'object',
      properties: { path: pathProperty },
      required: ['path'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_write_file',
    description:
      'Create a new text file. Never overwrites: an existing path is refused, so pick a fresh name instead of retrying. Maximum 1 MiB.',
    risk: 'write',
    defaultEnabled: false,
    inputSchema: {
      type: 'object',
      properties: {
        path: pathProperty,
        content: { type: 'string', description: 'Full file contents' }
      },
      required: ['path', 'content'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_open_path',
    description:
      "Open a file or folder in the system default application. This is visible on the user's screen the moment it runs.",
    risk: 'execute',
    defaultEnabled: false,
    inputSchema: {
      type: 'object',
      properties: { path: pathProperty },
      required: ['path'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_list_features',
    description:
      'List the features the installed Tuff plugins expose. Returns one tab-separated row per feature, including the `plugin` and `feature` ids `tuff_invoke_feature` expects.',
    risk: 'read',
    defaultEnabled: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'tuff_invoke_feature',
    description:
      "Run a feature exposed by an installed Tuff plugin, by plugin name and feature id as listed by tuff_list_features. Runs third-party code on the user's machine.",
    risk: 'execute',
    defaultEnabled: false,
    inputSchema: {
      type: 'object',
      properties: {
        plugin: { type: 'string', description: 'Plugin name from tuff_list_features' },
        feature: { type: 'string', description: 'Feature id from tuff_list_features' },
        text: { type: 'string', description: 'Optional text argument for the feature' }
      },
      required: ['plugin', 'feature'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_list_skills',
    description:
      "List the skills Tuff can read on this machine, with the ids tuff_skill_read expects. Covers both the user's linked skill directories and configurations imported from other agent tools.",
    risk: 'read',
    defaultEnabled: true,
    hostOwned: true,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false }
  },
  {
    name: 'tuff_skill_read',
    description:
      'Read one skill by id, as listed by tuff_list_skills. Ids only — a path is refused, and a skill the user has switched off is unreadable rather than merely unlisted.',
    risk: 'read',
    defaultEnabled: true,
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Skill id from tuff_list_skills' } },
      required: ['id'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_vault_list',
    description:
      'List registered logical secret key names, labels, sensitivity tiers, and approval policies in Tuff Secret Vault. Strictly zero-plaintext: never returns secret values.',
    risk: 'read',
    defaultEnabled: false,
    hostOwned: true,
    vaultOwned: true,
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false
    }
  },
  {
    name: 'tuff_vault_ensure',
    description:
      'Check whether 1-8 logical secret keys are ready in Tuff Secret Vault. Missing keys open a dedicated top-level secure prompt on the user desktop; returns status only, never plaintext.',
    risk: 'write',
    defaultEnabled: false,
    hostOwned: true,
    vaultOwned: true,
    inputSchema: {
      type: 'object',
      properties: {
        keys: {
          type: 'array',
          minItems: 1,
          maxItems: 8,
          items: {
            type: 'object',
            properties: {
              keyName: {
                type: 'string',
                description: 'Logical key name matching ^[A-Z][A-Z0-9_]{1,63}$'
              },
              reason: {
                type: 'string',
                description: 'Caller-declared purpose shown in the unverified zone (max 200 chars)'
              },
              hint: {
                type: 'string',
                description: 'Optional format hint such as "sk-..." (max 80 chars)'
              }
            },
            required: ['keyName', 'reason'],
            additionalProperties: false
          }
        }
      },
      required: ['keys'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_vault_run',
    description:
      'Execute a command directly (shell: false) with authorized Tuff Secret Vault keys injected into child environment variables. Returns stream-redacted and bounded stdout/stderr, never plaintext secrets.',
    risk: 'execute',
    defaultEnabled: false,
    hostOwned: true,
    vaultOwned: true,
    inputSchema: {
      type: 'object',
      properties: {
        argv: {
          type: 'array',
          minItems: 1,
          items: { type: 'string' },
          description: 'Executable and arguments array (never concatenated into a shell string)'
        },
        cwd: {
          type: 'string',
          description: 'Absolute working directory path'
        },
        bindings: {
          type: 'object',
          description: 'Map of target env var name to Secret Vault logical keyName (1-16 entries)',
          additionalProperties: { type: 'string' }
        },
        reason: {
          type: 'string',
          description: 'Caller-declared purpose shown to the user (max 200 chars)'
        },
        timeoutMs: {
          type: 'number',
          description: 'Optional execution timeout in ms (default 60000, max 300000)'
        }
      },
      required: ['argv', 'cwd', 'bindings', 'reason'],
      additionalProperties: false
    }
  },
  {
    name: 'tuff_vault_write_env',
    description:
      'Atomically write bound Tuff Secret Vault keys into a workspace-contained, .gitignore-covered .env file. Refuses .env.example/.sample/.template, symlink escapes, and unignored Git files. Never returns secret values.',
    risk: 'write',
    defaultEnabled: false,
    hostOwned: true,
    vaultOwned: true,
    inputSchema: {
      type: 'object',
      properties: {
        filePath: {
          type: 'string',
          description: 'Absolute target .env or .env.<suffix> path'
        },
        workspaceRoot: {
          type: 'string',
          description: 'Absolute workspace root directory'
        },
        bindings: {
          type: 'object',
          description: 'Map of .env key name to Secret Vault logical keyName (1-16 entries)',
          additionalProperties: { type: 'string' }
        },
        reason: {
          type: 'string',
          description: 'Caller-declared purpose shown to the user (max 200 chars)'
        },
        ensureMissing: {
          type: 'boolean',
          description: 'When true (default), prompt the user to collect missing keys sequentially'
        }
      },
      required: ['filePath', 'workspaceRoot', 'bindings', 'reason'],
      additionalProperties: false
    }
  }
]

/** An imported skill row, reduced to what the listing needs. */
export interface McpHostImportedSkill {
  id: string
  name: string
  description: string
}

export interface McpHostToolsetDeps {
  /** The shared registry — the same tools the home conversation can call. */
  registry: Map<string, ToolDefinition>
  listImportedSkills: () => Promise<McpHostImportedSkill[]>
  /** Optional Secret Vault Broker service for zero-plaintext `tuff_vault_*` tools. */
  secretVault?: Pick<SecretVaultService, 'list' | 'ensure' | 'run' | 'writeEnv' | 'isEnabled'>
  /** Optional explicit Beta gate override; defaults to `secretVault?.isEnabled() ?? false`. */
  isSecretVaultEnabled?: () => boolean
}

export interface McpHostToolset {
  /** Every visible tool, in listing order (dynamically excludes Vault tools when Beta is off). */
  readonly specs: readonly McpHostToolSpec[]
  /** Resolves a visible tool to its definition, or null when it is not exposed. */
  resolve: (name: string) => ToolDefinition | null
  /** Returns true when `name` is one of the Secret Vault Broker tools. */
  isVaultTool: (name: string) => boolean
  /** Returns live `betaFeatures.secretVault` status. */
  isSecretVaultEnabled: () => boolean
  /** Executes a Vault tool directly through Secret Vault's independent gate with `AbortSignal`. */
  executeVaultTool: (
    name: string,
    args: Record<string, unknown>,
    signal: AbortSignal
  ) => Promise<ToolResult>
}

function hostOwnedFailure(message: string): ToolResult {
  return { output: message, isError: true }
}

function describeLocalSkill(skill: LocalSkillEntry): string {
  return [skill.id, 'linked', skill.name, skill.description.trim()].join('\t')
}

/**
 * One row saying this half of the list is missing, in the same four columns as
 * every other row. The reason is the stable projected one: a caller on the same
 * machine is still not entitled to the user's home path, which is what a raw
 * filesystem error carries.
 */
function degradedRow(source: string, error: unknown): string {
  mcpHostToolsLog.warn(
    `Host skill listing degraded: source=${source} | ${describeToolFailure(error)}`
  )
  return ['', source, '', `unavailable: ${formatStableToolError(projectToolError(error))}`].join(
    '\t'
  )
}

function buildListSkillsTool(deps: McpHostToolsetDeps): ToolDefinition {
  return {
    name: 'tuff_list_skills',
    risk: 'read',
    summarize: () => 'List the skills Tuff can read',
    execute: async () => {
      const lines = ['id\tsource\tname\tdescription']
      try {
        for (const skill of await listEnabledLocalSkills()) {
          lines.push(describeLocalSkill(skill))
        }
      } catch (error) {
        lines.push(degradedRow('linked', error))
      }

      try {
        for (const skill of await deps.listImportedSkills()) {
          lines.push([skill.id, 'imported', skill.name, skill.description.trim()].join('\t'))
        }
      } catch (error) {
        lines.push(degradedRow('imported', error))
      }

      if (lines.length === 1) {
        return {
          output:
            'No skills are available yet. The user can link a skill directory or import one in Settings, Skills & MCP.',
          isError: false
        }
      }

      return { output: truncateForModel(lines.join('\n')), isError: false }
    }
  }
}

const VAULT_TOOL_NAMES = new Set([
  'tuff_vault_list',
  'tuff_vault_ensure',
  'tuff_vault_run',
  'tuff_vault_write_env'
])

function formatVaultToolError(error: unknown): ToolResult {
  if (isSecretVaultError(error)) {
    return {
      output: `${error.code}: ${error.message}`,
      isError: true
    }
  }
  return {
    output: `${SecretVaultErrorCode.StorageError}: Secret Vault request failed`,
    isError: true
  }
}

async function runVaultToolCall(
  vault: Pick<SecretVaultService, 'list' | 'ensure' | 'run' | 'writeEnv'>,
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal
): Promise<ToolResult> {
  try {
    if (name === 'tuff_vault_list') {
      const output = await vault.list({ caller: 'mcp-host', signal })
      return { output: truncateForModel(JSON.stringify(output, null, 2)), isError: false }
    }
    if (name === 'tuff_vault_ensure') {
      const output = await vault.ensure(args as unknown as VaultEnsureInput, {
        caller: 'mcp-host',
        signal
      })
      return { output: truncateForModel(JSON.stringify(output, null, 2)), isError: false }
    }
    if (name === 'tuff_vault_run') {
      const output = await vault.run(args as unknown as VaultRunInput, {
        caller: 'mcp-host',
        signal
      })
      return {
        output: truncateForModel(JSON.stringify(output, null, 2)),
        isError: output.timedOut === true
      }
    }
    if (name === 'tuff_vault_write_env') {
      const output = await vault.writeEnv(args as unknown as VaultWriteEnvInput, {
        caller: 'mcp-host',
        signal
      })
      return { output: truncateForModel(JSON.stringify(output, null, 2)), isError: false }
    }
    return hostOwnedFailure(`Unknown vault tool: ${name}`)
  } catch (error) {
    return formatVaultToolError(error)
  }
}

function buildVaultToolDefinition(
  spec: McpHostToolSpec,
  vault: Pick<SecretVaultService, 'list' | 'ensure' | 'run' | 'writeEnv'>
): ToolDefinition {
  return {
    name: spec.name,
    risk: spec.risk,
    summarize: () => spec.description,
    execute: async (args) =>
      await runVaultToolCall(vault, spec.name, args, new AbortController().signal)
  }
}

/**
 * Binds the exposed specs to real implementations. A spec with no registry
 * entry and no host implementation is dropped rather than listed: advertising a
 * tool that always fails is worse than not offering it.
 */
export function createMcpHostToolset(deps: McpHostToolsetDeps): McpHostToolset {
  const hostOwned = new Map<string, ToolDefinition>([
    ['tuff_list_skills', buildListSkillsTool(deps)]
  ])

  const vaultService = deps.secretVault
  if (vaultService) {
    for (const spec of MCP_HOST_TOOL_SPECS) {
      if (spec.vaultOwned) {
        hostOwned.set(spec.name, buildVaultToolDefinition(spec, vaultService))
      }
    }
  }

  const isSecretVaultEnabled = (): boolean => {
    if (!vaultService) return false
    if (deps.isSecretVaultEnabled) return deps.isSecretVaultEnabled() === true
    return vaultService.isEnabled() === true
  }

  const boundSpecs = MCP_HOST_TOOL_SPECS.filter((spec) =>
    spec.hostOwned ? hostOwned.has(spec.name) : deps.registry.has(spec.name)
  )

  const byName = new Map<string, ToolDefinition>()
  for (const spec of boundSpecs) {
    const definition = spec.hostOwned ? hostOwned.get(spec.name) : deps.registry.get(spec.name)
    if (definition) byName.set(spec.name, definition)
  }

  return {
    get specs(): readonly McpHostToolSpec[] {
      const vaultEnabled = isSecretVaultEnabled()
      return boundSpecs.filter((spec) => !spec.vaultOwned || vaultEnabled)
    },
    resolve: (name) => {
      if (VAULT_TOOL_NAMES.has(name) && !isSecretVaultEnabled()) {
        return null
      }
      return byName.get(name) ?? null
    },
    isVaultTool: (name) => VAULT_TOOL_NAMES.has(name),
    isSecretVaultEnabled,
    executeVaultTool: async (name, args, signal) => {
      if (!vaultService || !isSecretVaultEnabled()) {
        return {
          output: `${SecretVaultErrorCode.Disabled}: Secret Vault is disabled in Tuff settings.`,
          isError: true
        }
      }
      return await runVaultToolCall(vaultService, name, args, signal)
    }
  }
}

export { hostOwnedFailure }

/**
 * JSON with sorted keys, so two calls that mean the same thing produce the same
 * string. Key order is a caller's whim; a remembered approval must not depend on
 * it, or the same read asked twice would ask the user twice.
 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0
    )
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`).join(',')}}`
  }
  return JSON.stringify(value ?? null) ?? 'null'
}
