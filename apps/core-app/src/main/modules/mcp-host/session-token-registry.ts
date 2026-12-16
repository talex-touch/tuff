/**
 * Memory-only per-session scoped Bearer token registry for Tuff Orchestrator MCP.
 *
 * Security invariants (see `session-orchestration-contracts.md` §5):
 * - Tokens exist exclusively in process memory: never written to SQLite, JSON,
 *   logs, artifacts, renderer state, or OS Keychain / `safeStorage`.
 * - Only SHA-256 digests are retained in the registry map; plaintext tokens are
 *   handed back once at issuance and never echoed in errors or inspect output.
 * - Verification scans all active entries with `crypto.timingSafeEqual` over
 *   fixed 32-byte SHA-256 digests without early return, avoiding timing leaks.
 * - Revocation immediately invalidates the token and aborts its bound signal.
 */

import type { SessionPermissionLevel } from '@talex-touch/utils/types/session-orchestration'
import { Buffer } from 'node:buffer'
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { isSessionPermissionLevel } from '@talex-touch/utils/types/session-orchestration'

const TOKEN_PREFIX = 'tuff_orch_'
const TOKEN_RANDOM_BYTES = 32
const MAX_PRESENTED_TOKEN_LENGTH = 512
const ZERO_DIGEST = Buffer.alloc(32)

export interface SessionTokenScope {
  callerSessionId: string
  callerRunId: string
  permissionCeiling: SessionPermissionLevel
  hopDepth: number
  runGroupId: string
  environmentId: string
}

export interface IssuedSessionToken {
  token: string
  tokenId: string
  scope: Readonly<SessionTokenScope>
  revoke: () => void
}

export interface VerifiedSessionTokenRecord {
  tokenId: string
  issuedAt: number
  scope: Readonly<SessionTokenScope>
  signal: AbortSignal
}

interface StoredTokenEntry {
  tokenId: string
  tokenDigest: Buffer
  scope: Readonly<SessionTokenScope>
  issuedAt: number
  abortController: AbortController
}

function digestToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest()
}

function requireNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string') {
    throw new Error(`[SessionTokenRegistry] ${field} must be a non-empty string`)
  }
  const trimmed = value.trim()
  if (!trimmed) {
    throw new Error(`[SessionTokenRegistry] ${field} must be a non-empty string`)
  }
  return trimmed
}

/**
 * Validates and defensively clones a {@link SessionTokenScope}.
 * Fails closed on missing identity fields, invalid permission ceiling, or negative hop depth.
 */
export function validateSessionTokenScope(scope: SessionTokenScope): Readonly<SessionTokenScope> {
  if (!scope || typeof scope !== 'object') {
    throw new Error('[SessionTokenRegistry] scope must be an object')
  }

  const callerSessionId = requireNonEmptyString(scope.callerSessionId, 'callerSessionId')
  const callerRunId = requireNonEmptyString(scope.callerRunId, 'callerRunId')
  const runGroupId = requireNonEmptyString(scope.runGroupId, 'runGroupId')
  const environmentId = requireNonEmptyString(scope.environmentId, 'environmentId')

  if (!isSessionPermissionLevel(scope.permissionCeiling)) {
    throw new Error('[SessionTokenRegistry] permissionCeiling is invalid')
  }

  if (
    typeof scope.hopDepth !== 'number' ||
    !Number.isInteger(scope.hopDepth) ||
    scope.hopDepth < 0
  ) {
    throw new Error('[SessionTokenRegistry] hopDepth must be a non-negative integer')
  }

  return Object.freeze({
    callerSessionId,
    callerRunId,
    permissionCeiling: scope.permissionCeiling,
    hopDepth: scope.hopDepth,
    runGroupId,
    environmentId
  })
}

function cloneFrozenScope(scope: Readonly<SessionTokenScope>): Readonly<SessionTokenScope> {
  return Object.freeze({
    callerSessionId: scope.callerSessionId,
    callerRunId: scope.callerRunId,
    permissionCeiling: scope.permissionCeiling,
    hopDepth: scope.hopDepth,
    runGroupId: scope.runGroupId,
    environmentId: scope.environmentId
  })
}

export class SessionTokenRegistry {
  private readonly entries = new Map<string, StoredTokenEntry>()

  get size(): number {
    return this.entries.size
  }

  hasActiveTokens(): boolean {
    return this.entries.size > 0
  }

  /**
   * Issues a fresh high-entropy ephemeral Bearer token bound to `scope`.
   * Only the SHA-256 digest is retained in memory; `revoke()` is idempotent.
   */
  issueToken(scope: SessionTokenScope): IssuedSessionToken {
    const validatedScope = validateSessionTokenScope(scope)
    const tokenId = randomUUID()
    const token = `${TOKEN_PREFIX}${randomBytes(TOKEN_RANDOM_BYTES).toString('hex')}`
    const tokenDigest = digestToken(token)
    const entry: StoredTokenEntry = {
      tokenId,
      tokenDigest,
      scope: validatedScope,
      issuedAt: Date.now(),
      abortController: new AbortController()
    }
    this.entries.set(tokenId, entry)

    return {
      token,
      tokenId,
      scope: cloneFrozenScope(validatedScope),
      revoke: () => {
        this.revokeByTokenId(tokenId)
      }
    }
  }

  /**
   * Constant-time verification returning the bound {@link SessionTokenScope} or `null`.
   */
  verify(presentedToken: string): SessionTokenScope | null {
    const record = this.verifyDetailed(presentedToken)
    return record ? record.scope : null
  }

  /**
   * Constant-time verification returning full token metadata (excluding raw token)
   * and an {@link AbortSignal} that fires immediately upon revocation.
   */
  verifyDetailed(presentedToken: string): VerifiedSessionTokenRecord | null {
    if (
      typeof presentedToken !== 'string' ||
      presentedToken.length === 0 ||
      presentedToken.length > MAX_PRESENTED_TOKEN_LENGTH
    ) {
      return null
    }

    const presentedDigest = digestToken(presentedToken)
    if (this.entries.size === 0) {
      timingSafeEqual(presentedDigest, ZERO_DIGEST)
      return null
    }

    // Scan every active entry without short-circuiting so verification timing
    // does not depend on which slot a token occupies or whether a miss occurs.
    let matched: StoredTokenEntry | null = null
    for (const entry of this.entries.values()) {
      if (
        entry.tokenDigest.length === presentedDigest.length &&
        timingSafeEqual(presentedDigest, entry.tokenDigest)
      ) {
        matched = entry
      }
    }

    if (!matched) {
      return null
    }

    return {
      tokenId: matched.tokenId,
      issuedAt: matched.issuedAt,
      scope: cloneFrozenScope(matched.scope),
      signal: matched.abortController.signal
    }
  }

  /** Revokes a single token by its `tokenId`. Returns `true` if it was active. */
  revokeByTokenId(tokenId: string): boolean {
    const entry = this.entries.get(tokenId)
    if (!entry) return false
    this.entries.delete(tokenId)
    entry.tokenDigest.fill(0)
    entry.abortController.abort()
    return true
  }

  /** Revokes all active tokens bound to `sessionId`. Returns the revoked count. */
  revokeBySession(sessionId: string): number {
    if (!sessionId) return 0
    let revoked = 0
    for (const [tokenId, entry] of this.entries) {
      if (entry.scope.callerSessionId === sessionId) {
        this.entries.delete(tokenId)
        entry.tokenDigest.fill(0)
        entry.abortController.abort()
        revoked += 1
      }
    }
    return revoked
  }

  /** Revokes all active tokens bound to `runId`. Returns the revoked count. */
  revokeByRun(runId: string): number {
    if (!runId) return 0
    let revoked = 0
    for (const [tokenId, entry] of this.entries) {
      if (entry.scope.callerRunId === runId) {
        this.entries.delete(tokenId)
        entry.tokenDigest.fill(0)
        entry.abortController.abort()
        revoked += 1
      }
    }
    return revoked
  }

  /** Revokes every active token (used on shutdown or teardown). Returns the revoked count. */
  revokeAll(): number {
    const count = this.entries.size
    for (const entry of this.entries.values()) {
      entry.tokenDigest.fill(0)
      entry.abortController.abort()
    }
    this.entries.clear()
    return count
  }

  /** Prevent accidental serialization of internal digests or scopes. */
  toJSON(): { activeTokenCount: number } {
    return { activeTokenCount: this.entries.size }
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return `SessionTokenRegistry(active=${this.entries.size})`
  }
}
