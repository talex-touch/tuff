import { describe, expect, it } from 'vitest'
import {
  HOST_CAPABILITY_PERMISSIONS,
  isHostCapabilityPermitted,
  isTrustedWidgetProvenanceVerified
} from '../../../shared/privileged-plugins'
import { HOST_ONLY_CHANNEL_PREFIXES, PermissionGuard } from './permission-guard'
import type { PermissionStore } from './permission-store'

function createFakePermissionStore(granted: ReadonlySet<string>): PermissionStore {
  return {
    checkPermissionAccess(_pluginId: string, permissionId: string) {
      if (granted.has(permissionId)) {
        return { allowed: true, reason: 'granted', hasHistoricalGrant: true }
      }
      return { allowed: false, reason: 'not-granted', hasHistoricalGrant: false }
    }
  } as unknown as PermissionStore
}

describe('Plugin Host-Only Channel Matrix, Provenance & Circuit Breaker (L107)', () => {
  it('blocks 100% of host-only transport channel domains with HOST_ONLY_CAPABILITY', () => {
    const store = createFakePermissionStore(new Set(['system.shell', 'intelligence.admin']))
    const guard = new PermissionGuard(store)

    const forbiddenChannels = [
      'secret-vault:list',
      'secret-vault:upsert',
      'session-orchestration:delegate',
      'session-orchestration:inbox:answer',
      'remote-companion:pair',
      'remote-companion:rotate-key',
      'browser:create-tab',
      'browser:protection:update',
      'browser-connection:cookies',
      'browser-connection:qa-snapshot',
      'launcher-widgets:set-local-config',
      'devops:pr:merge',
      'privacy:category:delete',
      'sync:key:rotate'
    ]

    expect(HOST_ONLY_CHANNEL_PREFIXES.length).toBeGreaterThanOrEqual(8)
    for (const channel of forbiddenChannels) {
      const result = guard.check('untrusted-plugin', channel, 261130)
      expect(result.allowed).toBe(false)
      expect(result.code).toBe('HOST_ONLY_CAPABILITY')
      expect(result.showRequest).toBe(false)
    }

    const audits = guard.getCapabilityAuditLog('untrusted-plugin')
    expect(audits).toHaveLength(forbiddenChannels.length)
    expect(audits.every((a) => a.outcome === 'host_only_blocked')).toBe(true)
  })

  it('trips per-plugin high-risk capability circuit breaker on burst, blocks during cooldown, and recovers cleanly', () => {
    let nowMs = 100_000
    const store = createFakePermissionStore(new Set(['system.shell']))
    const guard = new PermissionGuard(store, {
      windowMs: 5_000,
      maxCallsPerWindow: 5,
      cooldownMs: 15_000,
      now: () => nowMs
    })

    // First 5 calls succeed
    for (let i = 0; i < 5; i += 1) {
      const res = guard.check('bursty-plugin', 'system:exec', 261130)
      expect(res.allowed).toBe(true)
    }

    // 6th call within 5s window trips the circuit breaker immediately
    const tripped = guard.check('bursty-plugin', 'system:exec', 261130)
    expect(tripped.allowed).toBe(false)
    expect(tripped.code).toBe('CAPABILITY_CIRCUIT_OPEN')
    expect(guard.isCircuitOpen('bursty-plugin')).toBe(true)

    // Subsequent call during cooldown remains blocked, while another plugin is unaffected
    nowMs += 5_000
    expect(guard.check('bursty-plugin', 'system:exec', 261130).code).toBe('CAPABILITY_CIRCUIT_OPEN')
    expect(guard.check('well-behaved-plugin', 'system:exec', 261130).allowed).toBe(true)

    // After cooldown expires (15s), circuit closes and recovers
    nowMs += 11_000
    expect(guard.isCircuitOpen('bursty-plugin')).toBe(false)
    expect(guard.check('bursty-plugin', 'system:exec', 261130).allowed).toBe(true)

    // Performance check stays well under < 5ms budget
    const perf = guard.getPerformanceStats()
    expect(perf.avgDurationMs).toBeLessThan(5)
  })

  it('enforces SDK 261130 high-risk capability gates and cryptographic widget provenance', () => {
    // High-risk capability requires both manifest declaration AND sdkapi >= 261130
    expect(HOST_CAPABILITY_PERMISSIONS.hosts.highRisk).toBe(true)
    expect(isHostCapabilityPermitted('hosts', { required: ['system.hosts'] }, 261129)).toBe(false)
    expect(isHostCapabilityPermitted('hosts', { required: ['system.hosts'] }, 261130)).toBe(true)
    expect(isHostCapabilityPermitted('hosts', { required: [] }, 261130)).toBe(false)

    // Widget provenance requires verified=true, matching pluginName, and allowed source
    expect(
      isTrustedWidgetProvenanceVerified(
        { verified: true, source: 'nexus-attested', pluginName: 'demo-widget' },
        'demo-widget'
      )
    ).toBe(true)
    expect(
      isTrustedWidgetProvenanceVerified(
        { verified: true, source: 'untrusted-source', pluginName: 'demo-widget' },
        'demo-widget'
      )
    ).toBe(false)
    expect(
      isTrustedWidgetProvenanceVerified(
        { verified: true, source: 'nexus-attested', pluginName: 'other-plugin' },
        'demo-widget'
      )
    ).toBe(false)
  })
})
