/**
 * Tuff's canonical A2A Agent Card builder and hand-written skill catalog.
 *
 * Security invariants:
 * - Hand-written catalog (never blindly derived from internal tools): UI-only
 *   widgets, Tuff's client-side MCP proxies, and any secret-plaintext actions
 *   are excluded by construction.
 * - Mutating (`write`) and privileged (`execute`) skills start disabled by
 *   default (`defaultEnabled: false`).
 * - The published Agent Card NEVER includes Bearer tokens, vault secrets, or
 *   private filesystem paths.
 */

import type { A2AAgentCard, A2AAgentSkill } from '@talex-touch/tuff-intelligence'
import { A2A_PROTOCOL_VERSION } from '@talex-touch/tuff-intelligence'
import type { ToolRisk } from '../tool-gateway/tool-registry'
import { A2A_HOST_SERVER_VERSION } from './a2a-host-settings'

export type A2AHostSkillRisk = ToolRisk

export interface A2AHostSkillSpec {
  id: string
  name: string
  description: string
  tags: readonly string[]
  examples: readonly string[]
  risk: A2AHostSkillRisk
  /** Mutating / privileged skills ALWAYS start disabled on fresh installs. */
  defaultEnabled: boolean
  /** Backing ToolRegistry name when delegated to `toolGatewayModule`. */
  toolName?: string
  /** Required argument keys validated before reaching the confirmation gate. */
  requiredArgs: readonly string[]
  /** True when implemented directly in the A2A host rather than ToolRegistry. */
  hostOwned?: boolean
}

export const A2A_HOST_SKILL_SPECS: readonly A2AHostSkillSpec[] = [
  {
    id: 'tuff.search.files',
    name: 'Search Local File Index',
    description:
      "Search this machine's Tuff launcher file index. Returns tab-separated file matches after user confirmation.",
    tags: ['files', 'search', 'read-only'],
    examples: ['Search local files matching "quarterly report"'],
    risk: 'read',
    defaultEnabled: true,
    toolName: 'tuff_search_files',
    requiredArgs: ['query']
  },
  {
    id: 'tuff.files.read',
    name: 'Read Local Text File',
    description:
      'Read a single local UTF-8 text file by path (bounded to 256 KiB; refuses directories and binary files).',
    tags: ['files', 'read-only'],
    examples: ['Read README.md in my project folder'],
    risk: 'read',
    defaultEnabled: true,
    toolName: 'tuff_read_file',
    requiredArgs: ['path']
  },
  {
    id: 'tuff.skills.catalog',
    name: 'List Active Agent Skills',
    description:
      'List active SKILL.md entries linked or imported into Tuff (metadata only; disabled skills are hidden).',
    tags: ['skills', 'agent-skills', 'read-only'],
    examples: ['List active SKILL.md capabilities in Tuff'],
    risk: 'read',
    defaultEnabled: true,
    requiredArgs: [],
    hostOwned: true
  },
  {
    id: 'tuff.plugins.list',
    name: 'List Installed Tuff Plugin Features',
    description:
      'List features exposed by installed Tuff plugins with their plugin and feature identifiers.',
    tags: ['plugins', 'read-only'],
    examples: ['Show available Tuff plugin features'],
    risk: 'read',
    defaultEnabled: true,
    toolName: 'tuff_list_features',
    requiredArgs: []
  },
  {
    id: 'tuff.files.write',
    name: 'Create Local Text File',
    description:
      'Create a new text file (never overwrites existing files; disabled by default and requires confirmation every time).',
    tags: ['files', 'mutating'],
    examples: ['Write a draft note to a new file'],
    risk: 'write',
    defaultEnabled: false,
    toolName: 'tuff_write_file',
    requiredArgs: ['path', 'content']
  },
  {
    id: 'tuff.system.open',
    name: 'Open Path in Default App',
    description:
      'Open a local file or folder in the OS default application (privileged; disabled by default and requires confirmation every time).',
    tags: ['system', 'privileged'],
    examples: ['Open the exported report folder'],
    risk: 'execute',
    defaultEnabled: false,
    toolName: 'tuff_open_path',
    requiredArgs: ['path']
  },
  {
    id: 'tuff.plugins.invoke',
    name: 'Invoke Tuff Plugin Feature',
    description:
      'Run a feature provided by an installed Tuff plugin (privileged; disabled by default and requires confirmation every time).',
    tags: ['plugins', 'privileged'],
    examples: ['Run an installed Tuff plugin action'],
    risk: 'execute',
    defaultEnabled: false,
    toolName: 'tuff_invoke_feature',
    requiredArgs: ['plugin', 'feature']
  }
]

export interface BuildTuffA2AAgentCardOptions {
  /** Bound loopback RPC URL (e.g. `http://127.0.0.1:43120/a2a`). */
  url: string
  /** Enabled and backed skills to publish in the card. */
  skills: readonly A2AHostSkillSpec[]
  /** Optional active loopback MCP endpoint URL (NEVER include any token). */
  mcpEndpoint?: string | null
  /** Optional server version override. */
  version?: string
}

function toAgentSkill(spec: A2AHostSkillSpec): A2AAgentSkill {
  return {
    id: spec.id,
    name: spec.name,
    description: spec.description,
    tags: [...spec.tags],
    examples: [...spec.examples],
    inputModes: ['application/json', 'text/plain'],
    outputModes: ['text/plain', 'application/json'],
    metadata: {
      risk: spec.risk,
      requiredArgs: [...spec.requiredArgs],
      requiresConfirmation: true
    }
  }
}

export function findA2AHostSkillSpec(skillId: string): A2AHostSkillSpec | null {
  return A2A_HOST_SKILL_SPECS.find((spec) => spec.id === skillId) ?? null
}

export function buildTuffA2AAgentCard(options: BuildTuffA2AAgentCardOptions): A2AAgentCard {
  return {
    name: 'Tuff Personal Agent Host',
    description:
      'Local-first Tuff desktop agent host exposing user-approved workspace search, files, skills, and plugin actions over A2A. Every task passes through Tuff confirmation and fail-closed security gates.',
    url: options.url,
    version: options.version ?? A2A_HOST_SERVER_VERSION,
    protocolVersion: A2A_PROTOCOL_VERSION,
    provider: {
      organization: 'Tuff (TalexTouch)',
      url: 'https://tuff.tagzxia.com'
    },
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true,
      extensions: [
        {
          uri: 'https://tuff.tagzxia.com/a2a/extensions/open-4-protocol-stack/v1',
          description: 'Cross-protocol discovery metadata for MCP, ACP, A2A, and SKILL.md',
          required: false
        }
      ]
    },
    authentication: {
      schemes: ['Bearer']
    },
    defaultInputModes: ['application/json', 'text/plain'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills: options.skills.map(toAgentSkill),
    metadata: {
      interop: {
        protocolStack: ['mcp', 'acp', 'a2a', 'agent-skills'],
        mcp: {
          enabled: Boolean(options.mcpEndpoint),
          endpoint: options.mcpEndpoint ?? null,
          transport: 'streamable-http'
        },
        acp: {
          supported: true,
          transport: 'stdio-jsonrpc',
          role: 'host-client'
        },
        agentSkills: {
          spec: 'SKILL.md',
          discoverySkillId: 'tuff.skills.catalog'
        },
        secretHandoff: {
          mode: 'input-required',
          plaintextExposure: 'forbidden'
        }
      }
    }
  }
}
