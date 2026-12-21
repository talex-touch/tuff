import type { AppSetting } from '@talex-touch/utils/common/storage/entity/app-settings'
import type { HerdrSessionView } from '@talex-touch/utils/transport/events/herdr'
import type { LocalAiCliProviderId } from '@talex-touch/utils/transport/events/local-ai-cli'
import type { CliExecutableLookup } from '../ai/providers/cli/cli-executable'
import { StorageList } from '@talex-touch/utils/common/storage/constants'
import { defineEvent } from '@talex-touch/utils/transport/event/builder'
import { resolveCliExecutable } from '../ai/providers/cli/cli-executable'
import { getLocalAiCliProviderDefinition } from '../local-ai-cli/provider-registry'
import { getMainConfig } from '../storage'
import {
  HERDR_LABEL_BACKEND,
  HERDR_LABEL_CLI_KIND,
  HERDR_LABEL_CONVERSATION_ID,
  HERDR_LABEL_NATIVE_SESSION_ID,
  HERDR_LABEL_PROVIDER
} from './labels'

export {
  HERDR_LABEL_BACKEND,
  HERDR_LABEL_CLI_KIND,
  HERDR_LABEL_CONVERSATION_ID,
  HERDR_LABEL_NATIVE_SESSION_ID,
  HERDR_LABEL_PROVIDER
}

export const HERDR_EXTERNAL_CLI_KINDS = [
  'omp',
  'claude',
  'codex',
  'opencode',
  'gemini',
  'kiro',
  'cursor',
  'pi'
] as const

export type HerdrNormalizedExternalCliKind = (typeof HERDR_EXTERNAL_CLI_KINDS)[number]
export type HerdrExternalCliKind = HerdrNormalizedExternalCliKind | 'oh-my-pi'

export interface HerdrLaunchExternalCliRequest {
  kind: HerdrExternalCliKind | (string & {})
  cwd?: string
  nativeSessionId?: string
  /** Optional Herdr `where` / project slot label (e.g. `my-repo` or `my-repo / 1`). */
  label?: string
  /** Linked Home structured conversation id (stored as `labels['tuff.conversationId']`). */
  conversationId?: string
  /** Optional display title / terminal name. */
  title?: string
  /** Optional remote Herdr machine target (`null`/omitted for local execution). */
  on?: string | null
  /** Optional extra Herdr labels to merge. */
  labels?: Record<string, string>
  /** Optional initial terminal width (1..1000). */
  cols?: number
  /** Optional initial terminal height (1..1000). */
  rows?: number
}

export interface HerdrLaunchExternalCliResult {
  address: string
  mode: 'herdr' | 'local-pty'
  kind: HerdrNormalizedExternalCliKind
  provider: LocalAiCliProviderId
  cwd: string
  nativeSessionId?: string
  session: HerdrSessionView
}

export const HERDR_LAUNCH_EXTERNAL_CLI_EVENT = defineEvent('herdr')
  .module('terminal')
  .event('launch-cli')
  .define<HerdrLaunchExternalCliRequest, HerdrLaunchExternalCliResult>()

export interface ExternalCliLaunchSpec {
  readonly kind: HerdrNormalizedExternalCliKind
  readonly provider: LocalAiCliProviderId
  readonly command: string
  readonly displayName: string
  readonly lookup: CliExecutableLookup
  readonly buildResumeArgs?: (nativeSessionId: string) => string[]
  /** Version-gated resume flags for CLIs that added native resume in newer releases (L014). */
  readonly minResumeVersion?: string
  readonly buildVersionedResumeArgs?: (nativeSessionId: string) => string[]
}

/**
 * Strictly zero-interference external CLI specs.
 *
 * Notice what is intentionally absent:
 * - No `--system-prompt`, `--append-system-prompt`, OpenUI prompts, forced MCP, or cross-CLI models.
 * - Never registers or spawns `agy` / Antigravity CLI.
 * - Verified native resume flags:
 *   - `omp`: `--resume <id>` (`omp --help`: `-r, --resume=<value>`)
 *   - `claude`: `--resume <id>` (`claude --help`: `--resume <id>`)
 *   - `codex`: `resume <id>` (`codex resume --help`: `codex resume [SESSION_ID]`)
 *   - `cursor`: `--resume <id>`
 *   - `pi`: `--session <id>`
 */
function buildLookupForProvider(provider: LocalAiCliProviderId): CliExecutableLookup {
  const def = getLocalAiCliProviderDefinition(provider)
  return {
    command: def.command,
    ...(def.fallbackCommands ? { fallbackCommands: def.fallbackCommands } : {}),
    envOverride: def.envOverride
  }
}

const EXTERNAL_CLI_SPECS: Readonly<Record<HerdrNormalizedExternalCliKind, ExternalCliLaunchSpec>> =
  {
    omp: {
      kind: 'omp',
      provider: 'oh-my-pi',
      command: 'omp',
      displayName: 'Oh-My-Pi',
      lookup: buildLookupForProvider('oh-my-pi'),
      buildResumeArgs: (nativeSessionId) => ['--resume', nativeSessionId]
    },
    claude: {
      kind: 'claude',
      provider: 'claude',
      command: 'claude',
      displayName: 'Claude Code',
      lookup: buildLookupForProvider('claude'),
      buildResumeArgs: (nativeSessionId) => ['--resume', nativeSessionId]
    },
    codex: {
      kind: 'codex',
      provider: 'codex',
      command: 'codex',
      displayName: 'Codex',
      lookup: buildLookupForProvider('codex'),
      buildResumeArgs: (nativeSessionId) => ['resume', nativeSessionId]
    },
    opencode: {
      kind: 'opencode',
      provider: 'opencode',
      command: 'opencode',
      displayName: 'OpenCode',
      lookup: buildLookupForProvider('opencode'),
      minResumeVersion: '0.4.0',
      buildVersionedResumeArgs: (nativeSessionId) => ['--session', nativeSessionId]
    },
    gemini: {
      kind: 'gemini',
      provider: 'gemini',
      command: 'gemini',
      displayName: 'Gemini CLI',
      lookup: buildLookupForProvider('gemini'),
      minResumeVersion: '0.2.0',
      buildVersionedResumeArgs: (nativeSessionId) => ['--resume', nativeSessionId]
    },
    kiro: {
      kind: 'kiro',
      provider: 'kiro',
      command: 'kiro-cli',
      displayName: 'Kiro',
      lookup: buildLookupForProvider('kiro'),
      minResumeVersion: '1.0.0',
      buildVersionedResumeArgs: (nativeSessionId) => ['--resume', nativeSessionId]
    },
    cursor: {
      kind: 'cursor',
      provider: 'cursor',
      command: 'cursor-agent',
      displayName: 'Cursor',
      lookup: buildLookupForProvider('cursor'),
      buildResumeArgs: (nativeSessionId) => ['--resume', nativeSessionId]
    },
    pi: {
      kind: 'pi',
      provider: 'pi',
      command: 'pi',
      displayName: 'Pi',
      lookup: buildLookupForProvider('pi'),
      buildResumeArgs: (nativeSessionId) => ['--session', nativeSessionId]
    }
  }

const KIND_ALIASES: Readonly<Record<string, HerdrNormalizedExternalCliKind>> = {
  omp: 'omp',
  'omp-cli': 'omp',
  'oh-my-pi': 'omp',
  claude: 'claude',
  'claude-cli': 'claude',
  'claude-code': 'claude',
  codex: 'codex',
  'codex-cli': 'codex',
  opencode: 'opencode',
  'opencode-cli': 'opencode',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  kiro: 'kiro',
  'kiro-cli': 'kiro',
  cursor: 'cursor',
  'cursor-cli': 'cursor',
  'cursor-agent': 'cursor',
  pi: 'pi',
  'pi-cli': 'pi',
  pie: 'pi'
}

const NATIVE_SESSION_ID_RE = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/u

export function normalizeExternalCliKind(
  raw: string | null | undefined
): HerdrNormalizedExternalCliKind | null {
  if (typeof raw !== 'string') return null
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return null
  return KIND_ALIASES[normalized] ?? null
}

export function getExternalCliLaunchSpec(
  rawKind: string | null | undefined
): ExternalCliLaunchSpec {
  const kind = normalizeExternalCliKind(rawKind)
  if (!kind) {
    throw new Error('HERDR_EXTERNAL_CLI_UNSUPPORTED')
  }
  return EXTERNAL_CLI_SPECS[kind]
}

export function validateNativeSessionId(raw?: string | null): string | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'string') {
    throw new Error('HERDR_EXTERNAL_CLI_SESSION_ID_INVALID')
  }
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (!NATIVE_SESSION_ID_RE.test(trimmed)) {
    throw new Error('HERDR_EXTERNAL_CLI_SESSION_ID_INVALID')
  }
  return trimmed
}

export interface ZeroInterferenceCliArgv {
  kind: HerdrNormalizedExternalCliKind
  provider: LocalAiCliProviderId
  command: string
  displayName: string
  argv: string[]
  /** True only when the CLI actually accepts resume arguments and received `nativeSessionId`. */
  resumed: boolean
  nativeSessionId?: string
}

function compareSemverTuple(actual: string, minimum: string): number {
  const parse = (raw: string): [number, number, number] | null => {
    const match = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(raw.trim())
    if (!match) return null
    return [
      Number.parseInt(match[1]!, 10),
      Number.parseInt(match[2]!, 10),
      match[3] ? Number.parseInt(match[3], 10) : 0
    ]
  }
  const a = parse(actual)
  const b = parse(minimum)
  if (!a || !b) return -1
  for (let i = 0; i < 3; i += 1) {
    if (a[i]! !== b[i]!) return a[i]! - b[i]!
  }
  return 0
}

export function buildZeroInterferenceCliArgv(options: {
  kind: string
  executablePath?: string | null
  nativeSessionId?: string | null
  cliVersion?: string | null
}): ZeroInterferenceCliArgv {
  const spec = getExternalCliLaunchSpec(options.kind)
  const nativeSessionId = validateNativeSessionId(options.nativeSessionId)
  const executable = options.executablePath?.trim() || spec.command
  if (!executable || executable.includes('\0')) {
    throw new Error('HERDR_EXTERNAL_CLI_COMMAND_INVALID')
  }
  let resumeArgs: string[] = []
  if (nativeSessionId) {
    if (spec.buildResumeArgs) {
      resumeArgs = spec.buildResumeArgs(nativeSessionId)
    } else if (
      spec.buildVersionedResumeArgs &&
      spec.minResumeVersion &&
      typeof options.cliVersion === 'string' &&
      compareSemverTuple(options.cliVersion, spec.minResumeVersion) >= 0
    ) {
      resumeArgs = spec.buildVersionedResumeArgs(nativeSessionId)
    }
  }
  const resumed = resumeArgs.length > 0
  return {
    kind: spec.kind,
    provider: spec.provider,
    command: executable,
    displayName: spec.displayName,
    argv: [executable, ...resumeArgs],
    resumed,
    ...(resumed && nativeSessionId ? { nativeSessionId } : {})
  }
}

export async function resolveExternalCliExecutablePath(
  kind: HerdrNormalizedExternalCliKind
): Promise<string> {
  const spec = EXTERNAL_CLI_SPECS[kind]
  let settingsOverride: string | undefined
  try {
    const appSetting = getMainConfig(StorageList.APP_SETTING) as Partial<AppSetting> | undefined
    settingsOverride =
      appSetting?.localAiCli?.providers?.[spec.provider]?.executableOverride?.trim() || undefined
  } catch {
    settingsOverride = undefined
  }
  try {
    const resolved = await resolveCliExecutable(spec.lookup, { settingsOverride })
    if (resolved?.path) {
      return resolved.path
    }
  } catch {
    // Fall back to the bare command name when resolution fails.
  }
  return spec.command
}

export function buildExternalCliLabels(options: {
  kind: HerdrNormalizedExternalCliKind
  provider: LocalAiCliProviderId
  backend: 'herdr' | 'local-pty'
  conversationId?: string
  nativeSessionId?: string
  label?: string
  extraLabels?: Record<string, string>
}): Record<string, string> {
  const labels: Record<string, string> = {}
  if (options.extraLabels) {
    for (const [key, value] of Object.entries(options.extraLabels)) {
      if (typeof key === 'string' && key.trim() && typeof value === 'string') {
        labels[key] = value
      }
    }
  }
  const trimmedLabel = options.label?.trim()
  if (trimmedLabel) {
    labels.where = trimmedLabel
  }
  labels[HERDR_LABEL_PROVIDER] = options.provider
  labels[HERDR_LABEL_CLI_KIND] = options.kind
  labels[HERDR_LABEL_BACKEND] = options.backend
  const conversationId = options.conversationId?.trim()
  if (conversationId) {
    labels[HERDR_LABEL_CONVERSATION_ID] = conversationId
  }
  if (options.nativeSessionId) {
    labels[HERDR_LABEL_NATIVE_SESSION_ID] = options.nativeSessionId
  }
  return labels
}
