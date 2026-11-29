import type { ConversationWorkspaceMode } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { AiAgentProfile } from '@talex-touch/utils/types/ai-orchestrator'
import type { InjectionKey, Ref } from 'vue'

/**
 * The scheduler (`调度器`) a Home send runs under: the built-in Tuff Pi coordinator or one of the
 * scanned CLI profiles. Shared by the scheduler row inside the model menu and the composer's model
 * pill, which shows the scheduler's short name in front of the model.
 */

/** The built-in coordinator's profile id when the orchestrator has not listed one yet. */
export const DEFAULT_COORDINATOR_ID = 'default-pi'

/** Prefix identifying an external CLI scheduler profile (`profile:cli:<kind>`). */
export const EXTERNAL_CLI_PROFILE_PREFIX = 'profile:cli:'

export type ExternalCliChannelProtocol =
  | 'acp'
  | 'claude-stream-json'
  | 'codex-app-server'
  | 'herdr-pty'

export type HerdrLaunchableCliKind =
  | 'omp'
  | 'codex'
  | 'claude'
  | 'opencode'
  | 'gemini'
  | 'kiro'
  | 'cursor'

const EXTERNAL_CLI_PROVIDER_MAP: Readonly<Record<string, string>> = Object.freeze({
  omp: 'omp-cli',
  codex: 'codex-cli',
  claude: 'claude-cli',
  antigravity: 'antigravity-cli',
  opencode: 'opencode-cli',
  gemini: 'gemini-cli',
  kiro: 'kiro-cli',
  cursor: 'cursor-cli'
})

const HERDR_LAUNCHABLE_CLI_KINDS: ReadonlySet<string> = new Set<HerdrLaunchableCliKind>([
  'omp',
  'codex',
  'claude',
  'opencode',
  'gemini',
  'kiro',
  'cursor'
])

/**
 * Optional renderer action bridge provided by HomePage so `HomeSchedulerRow` (which sits inside
 * `HomeModelMenu`'s `#foot-lead` slot via `HomeComposerModeSlot`) can trigger a direct Herdr/PTY
 * launch and show its pending state without requiring prop drilling through intermediate shells.
 */
export interface HomeExternalCliActions {
  launchingProfileId: Readonly<Ref<string | null>>
  launchTerminal: (profileId: string) => Promise<void>
}

export const HOME_EXTERNAL_CLI_ACTIONS_KEY: InjectionKey<HomeExternalCliActions> =
  Symbol('HomeExternalCliActions')

export function isExternalCliProfile(profileId: string | undefined): boolean {
  return (
    typeof profileId === 'string' &&
    profileId.startsWith(EXTERNAL_CLI_PROFILE_PREFIX) &&
    profileId.slice(EXTERNAL_CLI_PROFILE_PREFIX.length).trim().length > 0
  )
}

export function externalCliKindForProfile(profileId: string | undefined): string | null {
  if (!isExternalCliProfile(profileId)) return null
  const kind = profileId!.slice(EXTERNAL_CLI_PROFILE_PREFIX.length).trim()
  return kind || null
}

/**
 * Maps an external CLI scheduler profile (`profile:cli:<kind>`) to its exclusive provider id
 * (`<kind>-cli`). Returns `null` for the built-in coordinator (`default-pi`), unnamed runs, or
 * custom profiles so they keep the full multi-provider catalog.
 */
export function cliProviderIdForProfile(profileId: string | undefined): string | null {
  const kind = externalCliKindForProfile(profileId)
  if (!kind) return null
  return EXTERNAL_CLI_PROVIDER_MAP[kind] ?? `${kind}-cli`
}

/**
 * Returns the Herdr launcher kind for an external CLI profile that supports direct Herdr/PTY
 * dual-view launch, or `null` otherwise.
 */
export function herdrLaunchKindForProfile(
  profileId: string | undefined
): HerdrLaunchableCliKind | null {
  const kind = externalCliKindForProfile(profileId)
  if (!kind || !HERDR_LAUNCHABLE_CLI_KINDS.has(kind)) return null
  return kind as HerdrLaunchableCliKind
}

export function canLaunchProfileInHerdr(profileId: string | undefined): boolean {
  return herdrLaunchKindForProfile(profileId) !== null
}

/** Crisp short badge label for the active external CLI wire channel. */
export function formatChannelProtocolLabel(
  protocol: ExternalCliChannelProtocol | undefined
): string {
  switch (protocol) {
    case 'acp':
      return 'ACP'
    case 'claude-stream-json':
      return 'Stream JSON'
    case 'codex-app-server':
      return 'App Server'
    case 'herdr-pty':
      return 'Herdr PTY'
    default:
      return ''
  }
}

export function findCoordinator(profiles: readonly AiAgentProfile[]): AiAgentProfile | undefined {
  return profiles.find(
    (profile) =>
      profile.id === DEFAULT_COORDINATOR_ID ||
      profile.id === 'tuff-pi' ||
      profile.name.includes('Coordinator')
  )
}

export function coordinatorIdOf(profiles: readonly AiAgentProfile[]): string {
  return findCoordinator(profiles)?.id ?? DEFAULT_COORDINATOR_ID
}

/** A conversation with no profile, or not in Agent mode, runs under the coordinator. */
export function isCoordinatorSelected(
  mode: ConversationWorkspaceMode,
  profileId: string | undefined,
  profiles: readonly AiAgentProfile[]
): boolean {
  if (mode !== 'agent') return true
  return !profileId || profileId === coordinatorIdOf(profiles)
}

/** 「Tuff Pi Coordinator」 → 「Tuff Pi」: the role is already said by where the name sits. */
export function schedulerShortName(name: string): string {
  const short = name.replace(/\s*coordinator\s*$/i, '').trim()
  return short || name
}

/** The short name of the scheduler the next send runs under, or `fallback` before profiles load. */
export function selectedSchedulerName(
  mode: ConversationWorkspaceMode,
  profileId: string | undefined,
  profiles: readonly AiAgentProfile[],
  fallback: string
): string {
  if (isCoordinatorSelected(mode, profileId, profiles)) {
    const coordinator = findCoordinator(profiles)
    return coordinator ? schedulerShortName(coordinator.name) : fallback
  }
  const profile = profiles.find((item) => item.id === profileId)
  return profile ? schedulerShortName(profile.name) : fallback
}
