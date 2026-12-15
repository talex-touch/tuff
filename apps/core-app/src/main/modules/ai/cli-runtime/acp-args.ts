import type { CliRuntimeKind } from '@talex-touch/tuff-intelligence'
import type { LocalAiCliProviderId } from '@talex-touch/utils/transport/events/local-ai-cli'
import process from 'node:process'

export const ACP_SUBCOMMAND_ARGS: readonly string[] = Object.freeze(['acp'])
export const ANTIGRAVITY_ACP_ARGS: readonly string[] = Object.freeze([
  'acp',
  '--process-per-session'
])
export const EMPTY_ACP_ARGS: readonly string[] = Object.freeze([])

/**
 * Gemini CLI accepts `--experimental-acp` across legacy and current releases (newer versions also
 * accept `--acp` while retaining `--experimental-acp` as a backwards-compatible alias). Users on a
 * build that requires different flags (e.g. `--acp`) can override via `TUFF_GEMINI_ACP_ARGS`.
 */
export const GEMINI_ACP_ARGS_ENV = 'TUFF_GEMINI_ACP_ARGS'
export const DEFAULT_GEMINI_ACP_ARGS: readonly string[] = Object.freeze(['--experimental-acp'])

export function resolveGeminiAcpArgs(
  env: Readonly<Record<string, string | undefined>> = process.env
): readonly string[] {
  const raw = env[GEMINI_ACP_ARGS_ENV]?.trim()
  if (!raw) return DEFAULT_GEMINI_ACP_ARGS
  const tokens = raw.split(/\s+/).filter(Boolean)
  return tokens.length > 0 ? tokens : DEFAULT_GEMINI_ACP_ARGS
}

/**
 * Single zero-dependency source of truth for canonical ACP launch args shared by
 * `CLI_DRIVER_REGISTRY` (`CliAgentRuntimeHost`) and `LOCAL_AI_CLI_PROVIDERS` (`LocalAiCliModule`).
 */
export function resolveCanonicalAcpArgs(
  kind: CliRuntimeKind,
  env: Readonly<Record<string, string | undefined>> = process.env
): readonly string[] {
  switch (kind) {
    case 'omp':
    case 'opencode':
    case 'kiro':
    case 'cursor':
      return [...ACP_SUBCOMMAND_ARGS]
    case 'antigravity':
      return [...ANTIGRAVITY_ACP_ARGS]
    case 'gemini':
      return [...resolveGeminiAcpArgs(env)]
    case 'codex':
    case 'claude':
      return [...EMPTY_ACP_ARGS]
  }
}

export function resolveCanonicalAcpArgsForLocalProvider(
  provider: LocalAiCliProviderId,
  env: Readonly<Record<string, string | undefined>> = process.env
): readonly string[] {
  switch (provider) {
    case 'oh-my-pi':
      return resolveCanonicalAcpArgs('omp', env)
    case 'antigravity':
    case 'opencode':
    case 'gemini':
    case 'kiro':
    case 'cursor':
    case 'codex':
    case 'claude':
      return resolveCanonicalAcpArgs(provider, env)
    case 'pi':
      return [...EMPTY_ACP_ARGS]
  }
}
