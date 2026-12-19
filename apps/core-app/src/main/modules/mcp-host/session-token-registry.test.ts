import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  SessionTokenRegistry,
  type SessionTokenScope,
  validateSessionTokenScope
} from './session-token-registry'

function makeScope(overrides: Partial<SessionTokenScope> = {}): SessionTokenScope {
  return {
    callerSessionId: 'sess-lead-1',
    callerRunId: 'run-1',
    permissionCeiling: 'review',
    hopDepth: 0,
    runGroupId: 'grp-1',
    environmentId: 'local',
    ...overrides
  }
}

describe('SessionTokenRegistry', () => {
  it('issues high-entropy tokens and verifies the bound scope in constant time', () => {
    const registry = new SessionTokenRegistry()
    const inputScope = makeScope({
      callerSessionId: 'sess-worker-a',
      callerRunId: 'run-a',
      permissionCeiling: 'workspace-write',
      hopDepth: 2,
      runGroupId: 'grp-alpha',
      environmentId: 'local'
    })

    const issuedA = registry.issueToken(inputScope)
    const issuedB = registry.issueToken(
      makeScope({
        callerSessionId: 'sess-worker-b',
        callerRunId: 'run-b',
        permissionCeiling: 'read-only'
      })
    )

    expect(issuedA.token).toMatch(/^tuff_orch_[0-9a-f]{64}$/)
    expect(issuedB.token).toMatch(/^tuff_orch_[0-9a-f]{64}$/)
    expect(issuedA.token).not.toBe(issuedB.token)
    expect(issuedA.tokenId).not.toBe(issuedB.tokenId)
    expect(registry.size).toBe(2)

    // Mutating the original scope object after issuance must not affect the bound scope.
    inputScope.callerSessionId = 'spoofed-session'
    inputScope.permissionCeiling = 'full'
    inputScope.hopDepth = 99

    const verifiedA = registry.verify(issuedA.token)
    expect(verifiedA).toEqual({
      callerSessionId: 'sess-worker-a',
      callerRunId: 'run-a',
      permissionCeiling: 'workspace-write',
      hopDepth: 2,
      runGroupId: 'grp-alpha',
      environmentId: 'local'
    })
    expect(Object.isFrozen(verifiedA)).toBe(true)

    const verifiedB = registry.verify(issuedB.token)
    expect(verifiedB?.callerSessionId).toBe('sess-worker-b')
    expect(verifiedB?.permissionCeiling).toBe('read-only')
  })

  it('rejects missing, unknown, truncated, mutated, or oversized tokens', () => {
    const registry = new SessionTokenRegistry()
    expect(registry.verify('tuff_orch_' + '0'.repeat(64))).toBeNull()

    const issued = registry.issueToken(makeScope())
    const lastChar = issued.token.endsWith('0') ? '1' : '0'
    const flipped = `${issued.token.slice(0, -1)}${lastChar}`

    expect(registry.verify('')).toBeNull()
    expect(registry.verify(issued.token.slice(0, -1))).toBeNull()
    expect(registry.verify(`${issued.token}a`)).toBeNull()
    expect(registry.verify(flipped)).toBeNull()
    expect(registry.verify('x'.repeat(1024))).toBeNull()
  })

  it('never leaks plaintext tokens via JSON.stringify or util.inspect', () => {
    const registry = new SessionTokenRegistry()
    const issued = registry.issueToken(makeScope())

    const jsonDump = JSON.stringify(registry)
    const inspectDump = inspect(registry, { depth: 5, showHidden: true })

    expect(jsonDump).toBe('{"activeTokenCount":1}')
    expect(jsonDump).not.toContain(issued.token)
    expect(inspectDump).not.toContain(issued.token)
    expect(inspectDump).toContain('SessionTokenRegistry(active=1)')
  })

  it('fails closed when validating malformed scopes', () => {
    expect(() => validateSessionTokenScope(makeScope({ callerSessionId: '   ' }))).toThrow(
      /callerSessionId/
    )
    expect(() => validateSessionTokenScope(makeScope({ callerRunId: '' }))).toThrow(/callerRunId/)
    expect(() => validateSessionTokenScope(makeScope({ runGroupId: '' }))).toThrow(/runGroupId/)
    expect(() => validateSessionTokenScope(makeScope({ environmentId: '' }))).toThrow(
      /environmentId/
    )
    expect(() =>
      validateSessionTokenScope(makeScope({ permissionCeiling: 'root' as never }))
    ).toThrow(/permissionCeiling/)
    expect(() => validateSessionTokenScope(makeScope({ hopDepth: -1 }))).toThrow(/hopDepth/)
    expect(() => validateSessionTokenScope(makeScope({ hopDepth: 1.5 }))).toThrow(/hopDepth/)
  })

  it('revokes individual tokens idempotently and aborts their bound signal', () => {
    const registry = new SessionTokenRegistry()
    const issued = registry.issueToken(makeScope())
    const detailed = registry.verifyDetailed(issued.token)

    expect(detailed).not.toBeNull()
    expect(detailed?.signal.aborted).toBe(false)

    issued.revoke()
    expect(detailed?.signal.aborted).toBe(true)
    expect(registry.verify(issued.token)).toBeNull()
    expect(registry.size).toBe(0)

    // Idempotent second revoke does not throw or corrupt state.
    expect(() => issued.revoke()).not.toThrow()
    expect(registry.revokeByTokenId(issued.tokenId)).toBe(false)
  })

  it('supports revokeBySession, revokeByRun, and revokeAll cleanup', () => {
    const registry = new SessionTokenRegistry()
    const s1r1 = registry.issueToken(makeScope({ callerSessionId: 's1', callerRunId: 'r1' }))
    const s1r2 = registry.issueToken(makeScope({ callerSessionId: 's1', callerRunId: 'r2' }))
    const s2r3 = registry.issueToken(makeScope({ callerSessionId: 's2', callerRunId: 'r3' }))
    const s3r4 = registry.issueToken(makeScope({ callerSessionId: 's3', callerRunId: 'r4' }))

    const sigS1R1 = registry.verifyDetailed(s1r1.token)?.signal
    const sigS1R2 = registry.verifyDetailed(s1r2.token)?.signal
    const sigS2R3 = registry.verifyDetailed(s2r3.token)?.signal
    const sigS3R4 = registry.verifyDetailed(s3r4.token)?.signal

    expect(registry.revokeByRun('r1')).toBe(1)
    expect(sigS1R1?.aborted).toBe(true)
    expect(registry.verify(s1r1.token)).toBeNull()
    expect(registry.verify(s1r2.token)).not.toBeNull()

    expect(registry.revokeBySession('s1')).toBe(1)
    expect(sigS1R2?.aborted).toBe(true)
    expect(registry.verify(s1r2.token)).toBeNull()
    expect(registry.verify(s2r3.token)).not.toBeNull()
    expect(registry.verify(s3r4.token)).not.toBeNull()

    expect(registry.revokeAll()).toBe(2)
    expect(sigS2R3?.aborted).toBe(true)
    expect(sigS3R4?.aborted).toBe(true)
    expect(registry.verify(s2r3.token)).toBeNull()
    expect(registry.verify(s3r4.token)).toBeNull()
    expect(registry.size).toBe(0)
    expect(registry.hasActiveTokens()).toBe(false)
  })

  it('suspends and resumes a pooled session token without idle authority and fails closed on scope drift', () => {
    const registry = new SessionTokenRegistry()
    const issued = registry.issueToken(
      makeScope({
        callerSessionId: 'sess-codex-pool',
        callerRunId: 'run-turn-1',
        permissionCeiling: 'workspace-write',
        hopDepth: 1,
        runGroupId: 'grp-pool',
        environmentId: 'local'
      })
    )

    const turn1Verified = registry.verifyDetailed(issued.token)
    expect(turn1Verified).not.toBeNull()
    expect(turn1Verified?.signal.aborted).toBe(false)
    expect(registry.getActiveCount()).toBe(1)

    // Suspend between turns: token stays registered (digest preserved) but fails closed on verify.
    expect(registry.suspendToken(issued.tokenId)).toBe(true)
    expect(registry.suspendToken(issued.tokenId)).toBe(false)
    expect(turn1Verified?.signal.aborted).toBe(true)
    expect(registry.verify(issued.token)).toBeNull()
    expect(registry.hasActiveTokens()).toBe(false)
    expect(registry.hasRegisteredTokens()).toBe(true)
    expect(registry.getActiveCount()).toBe(0)
    expect(registry.size).toBe(1)
    expect(JSON.stringify(registry)).toBe('{"activeTokenCount":0}')
    expect(inspect(registry)).toContain('SessionTokenRegistry(active=0, suspended=1)')
    expect(inspect(registry)).not.toContain(issued.token)

    // Authority drift on ANY identity/ceiling field MUST fail closed.
    expect(
      registry.resumeTokenForRun(
        issued.tokenId,
        makeScope({
          callerSessionId: 'sess-codex-pool',
          callerRunId: 'run-turn-2',
          permissionCeiling: 'full',
          hopDepth: 1,
          runGroupId: 'grp-pool',
          environmentId: 'local'
        })
      )
    ).toBeNull()
    expect(
      registry.resumeTokenForRun(
        issued.tokenId,
        makeScope({
          callerSessionId: 'sess-other',
          callerRunId: 'run-turn-2',
          permissionCeiling: 'workspace-write',
          hopDepth: 1,
          runGroupId: 'grp-pool',
          environmentId: 'local'
        })
      )
    ).toBeNull()
    expect(registry.verify(issued.token)).toBeNull()

    // Exact authority match with new callerRunId resumes the same Bearer token cleanly.
    const resumed = registry.resumeTokenForRun(
      issued.tokenId,
      makeScope({
        callerSessionId: 'sess-codex-pool',
        callerRunId: 'run-turn-2',
        permissionCeiling: 'workspace-write',
        hopDepth: 1,
        runGroupId: 'grp-pool',
        environmentId: 'local'
      })
    )
    expect(resumed?.callerRunId).toBe('run-turn-2')
    const turn2Verified = registry.verifyDetailed(issued.token)
    expect(turn2Verified).not.toBeNull()
    expect(turn2Verified?.scope.callerRunId).toBe('run-turn-2')
    expect(turn2Verified?.signal.aborted).toBe(false)
    expect(registry.hasActiveTokens()).toBe(true)

    // Overlapping resume while the token is ALREADY active MUST fail closed without aborting
    // the active turn's AbortSignal or rebinding callerRunId.
    expect(
      registry.resumeTokenForRun(
        issued.tokenId,
        makeScope({
          callerSessionId: 'sess-codex-pool',
          callerRunId: 'run-turn-overlap',
          permissionCeiling: 'workspace-write',
          hopDepth: 1,
          runGroupId: 'grp-pool',
          environmentId: 'local'
        })
      )
    ).toBeNull()
    expect(turn2Verified?.signal.aborted).toBe(false)
    expect(registry.verifyDetailed(issued.token)?.scope.callerRunId).toBe('run-turn-2')

    // Ownership-checked suspend rejects a mismatched runId and accepts the owning runId.
    expect(registry.suspendToken(issued.tokenId, 'run-turn-overlap')).toBe(false)
    expect(turn2Verified?.signal.aborted).toBe(false)
    expect(registry.suspendToken(issued.tokenId, 'run-turn-2')).toBe(true)
    expect(turn2Verified?.signal.aborted).toBe(true)

    // Hard revoke permanently wipes digest and prevents future resume.
    issued.revoke()
    expect(registry.hasRegisteredTokens()).toBe(false)
    expect(
      registry.resumeTokenForRun(
        issued.tokenId,
        makeScope({
          callerSessionId: 'sess-codex-pool',
          callerRunId: 'run-turn-3',
          permissionCeiling: 'workspace-write',
          hopDepth: 1,
          runGroupId: 'grp-pool',
          environmentId: 'local'
        })
      )
    ).toBeNull()
  })
})
