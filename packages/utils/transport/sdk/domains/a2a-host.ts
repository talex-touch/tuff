import type { ITuffTransport } from '../../types'
import { defineEvent } from '../../event/builder'

/**
 * Tuff as a local-first A2A (Agent2Agent) host for external personal agents.
 *
 * Because this domain exposes a loopback listener, Agent Card URL, and
 * Bearer credential, every event here is strictly host-only (plugins are
 * rejected by `assertHostOwned` in the main process).
 */

export const A2aHostFailureCode = {
  SecureStoreUnavailable: 'A2A_HOST_SECURE_STORE_UNAVAILABLE',
  TokenNotStored: 'A2A_HOST_TOKEN_NOT_STORED',
  SettingsNotSaved: 'A2A_HOST_SETTINGS_NOT_SAVED',
  UnknownSkill: 'A2A_HOST_UNKNOWN_SKILL',
  PortInUse: 'A2A_HOST_PORT_IN_USE',
  PortNotPermitted: 'A2A_HOST_PORT_NOT_PERMITTED',
  ListenFailed: 'A2A_HOST_LISTEN_FAILED',
} as const

export type A2aHostFailureCodeValue = (typeof A2aHostFailureCode)[keyof typeof A2aHostFailureCode]

export interface A2aHostSkillView {
  id: string
  name: string
  /** Written for an external agent, describing the skill without Tuff's UI. */
  description: string
  risk: 'read' | 'write' | 'execute'
  enabled: boolean
}

export interface A2aHostState {
  enabled: boolean
  /** True once the loopback port is actually bound; `enabled` alone does not prove that. */
  running: boolean
  /** Bound JSON-RPC endpoint URL (`http://127.0.0.1:<port>/a2a`), or null while stopped. */
  endpoint: string | null
  /** Bound Agent Card URL (`http://127.0.0.1:<port>/.well-known/agent-card.json`), or null while stopped. */
  agentCardUrl: string | null
  port: number
  /** Bearer token clients must present. Host-only, never stored in plain JSON settings. */
  token: string
  /** Whether a Bearer token is persisted in the local encrypted secure store. */
  tokenConfigured: boolean
  skills: A2aHostSkillView[]
  /** Why the listener is not up, when a start failed. Cleared on success. */
  lastError?: string
}

export const A2aHostEvents = {
  getState: defineEvent('a2a-host')
    .module('api')
    .event('get-state')
    .define<void, A2aHostState>(),
  /** Turning this on binds the loopback port; off closes it and clears remembered approvals. */
  setEnabled: defineEvent('a2a-host')
    .module('api')
    .event('set-enabled')
    .define<{ enabled: boolean }, A2aHostState>(),
  setSkillEnabled: defineEvent('a2a-host')
    .module('api')
    .event('set-skill-enabled')
    .define<{ skillId: string, enabled: boolean }, A2aHostState>(),
  setPort: defineEvent('a2a-host')
    .module('api')
    .event('set-port')
    .define<{ port: number }, A2aHostState>(),
  rotateToken: defineEvent('a2a-host')
    .module('api')
    .event('rotate-token')
    .define<void, A2aHostState>(),
} as const

export interface A2aHostSdk {
  getState: () => Promise<A2aHostState>
  setEnabled: (enabled: boolean) => Promise<A2aHostState>
  setSkillEnabled: (skillId: string, enabled: boolean) => Promise<A2aHostState>
  setPort: (port: number) => Promise<A2aHostState>
  rotateToken: () => Promise<A2aHostState>
}

export function createA2aHostSdk(
  transport: Pick<ITuffTransport, 'send'>,
): A2aHostSdk {
  return {
    getState: () => transport.send(A2aHostEvents.getState, undefined),
    setEnabled: enabled => transport.send(A2aHostEvents.setEnabled, { enabled }),
    setSkillEnabled: (skillId, enabled) => transport.send(A2aHostEvents.setSkillEnabled, { skillId, enabled }),
    setPort: port => transport.send(A2aHostEvents.setPort, { port }),
    rotateToken: () => transport.send(A2aHostEvents.rotateToken, undefined),
  }
}
