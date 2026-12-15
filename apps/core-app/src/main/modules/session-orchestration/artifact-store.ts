import { createHash, randomBytes } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, rename, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  ORCHESTRATION_ARTIFACT_KINDS,
  ORCHESTRATION_RESOURCE_LIMITS,
  SessionOrchestrationErrorCode,
  type OrchestrationArtifactKind,
  type OrchestrationArtifactMeta,
  type OrchestrationPutArtifactRequest,
  type OrchestrationPutArtifactResult,
  type OrchestrationReadArtifactRequest,
  type OrchestrationReadArtifactResult
} from '@talex-touch/utils/types/session-orchestration'
import { app } from 'electron'
import {
  assertUtf8ByteLength,
  redactOrchestrationText,
  SessionOrchestrationError,
  sliceBoundedUtf16,
  systemOrchestrationClock,
  type OrchestrationClock
} from './errors'
import type { SessionOrchestrationStore } from './session-orchestration-store'

const VALID_ARTIFACT_KINDS: ReadonlySet<string> = new Set(ORCHESTRATION_ARTIFACT_KINDS)

export interface OrchestrationArtifactStoreOptions {
  store: SessionOrchestrationStore
  /** Injectable root directory for hermetic tests; defaults lazily to `path.join(app.getPath('userData'), 'orchestration-artifacts')`. */
  baseDir?: string | (() => string)
  getSecrets?: () => readonly string[]
  clock?: OrchestrationClock
  /** Max single artifact byte size (default 2 MiB). */
  maxArtifactBytes?: number
  /** Max total artifact quota in bytes before LRU eviction (default 256 MiB). */
  maxTotalBytes?: number
  /** Max UTF-16 chars per read chunk (default 64 KiB = 65,536). */
  maxReadChunkChars?: number
  /** Max UTF-8 bytes per read chunk (default 64 KiB = 65,536). */
  maxReadChunkBytes?: number
}

function isSafeRelativePath(relativePath: string): boolean {
  if (!relativePath || relativePath.includes('\0')) return false
  if (path.isAbsolute(relativePath)) return false
  if (/^[a-zA-Z]:/.test(relativePath)) return false
  const normalized = path.posix.normalize(relativePath.replace(/\\/g, '/'))
  if (normalized === '.' || normalized === '..' || normalized.startsWith('../')) return false
  return !normalized.split('/').includes('..')
}

function isPathInsideBase(candidateRealPath: string, realBaseDir: string): boolean {
  if (candidateRealPath === realBaseDir) return false
  const prefix = realBaseDir.endsWith(path.sep) ? realBaseDir : `${realBaseDir}${path.sep}`
  return candidateRealPath.startsWith(prefix)
}

function normalizeArtifactKind(kind: unknown): OrchestrationArtifactKind {
  if (typeof kind === 'string' && VALID_ARTIFACT_KINDS.has(kind)) {
    return kind as OrchestrationArtifactKind
  }
  throw new SessionOrchestrationError(
    SessionOrchestrationErrorCode.InvalidInput,
    `Invalid artifact kind '${String(kind)}'`
  )
}

/**
 * SHA-256 content-addressed, Local-Only artifact store under `userData/orchestration-artifacts/`.
 *
 * Enforces `session-orchestration-contracts.md` §8.2:
 * - Redacts content through `StreamSecretRedactor` BEFORE disk write.
 * - Hard 2 MiB single-artifact cap (`ARTIFACT_TOO_LARGE`).
 * - Hard 256 MiB total storage quota with deterministic LRU eviction.
 * - Bounded UTF-16 `offset` / `maxChars` reads (<= 64 KiB chars and <= 64 KiB UTF-8 bytes).
 * - Strict `realpath` container verification to block path traversal and symlink escapes.
 */
export class OrchestrationArtifactStore {
  private readonly store: SessionOrchestrationStore
  private readonly resolveBaseDirFn: () => string
  private getSecrets: () => readonly string[]
  private readonly clock: OrchestrationClock
  private readonly maxArtifactBytes: number
  private readonly maxTotalBytes: number
  private readonly maxReadChunkChars: number
  private readonly maxReadChunkBytes: number
  private readonly lastAccessedAt = new Map<string, number>()

  constructor(options: OrchestrationArtifactStoreOptions) {
    this.store = options.store
    this.resolveBaseDirFn =
      typeof options.baseDir === 'function'
        ? options.baseDir
        : typeof options.baseDir === 'string'
          ? () => options.baseDir as string
          : () => path.join(app.getPath('userData'), 'orchestration-artifacts')
    this.getSecrets = options.getSecrets ?? (() => [])
    this.clock = options.clock ?? systemOrchestrationClock
    this.maxArtifactBytes = Math.max(
      1,
      Math.floor(options.maxArtifactBytes ?? ORCHESTRATION_RESOURCE_LIMITS.maxArtifactBytes)
    )
    this.maxTotalBytes = Math.max(
      this.maxArtifactBytes,
      Math.floor(options.maxTotalBytes ?? ORCHESTRATION_RESOURCE_LIMITS.maxArtifactTotalBytes)
    )
    this.maxReadChunkChars = Math.max(
      1,
      Math.floor(options.maxReadChunkChars ?? ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars)
    )
    this.maxReadChunkBytes = Math.max(
      4,
      Math.floor(options.maxReadChunkBytes ?? ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars)
    )
  }

  setSecretProvider(provider: () => readonly string[]): void {
    this.getSecrets = provider
  }

  getBaseDir(): string {
    return this.resolveBaseDirFn()
  }

  private async ensureRealBaseDir(): Promise<string> {
    const baseDir = this.resolveBaseDirFn()
    await mkdir(baseDir, { recursive: true, mode: 0o700 })
    return await realpath(baseDir)
  }

  private async resolveContainedPath(
    relativePath: string,
    options: { mustExist: boolean; createParent?: boolean }
  ): Promise<{ realBaseDir: string; absPath: string }> {
    if (!isSafeRelativePath(relativePath)) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Artifact path escapes containment: '${relativePath}'`
      )
    }

    const realBaseDir = await this.ensureRealBaseDir()
    const absPath = path.resolve(realBaseDir, relativePath)
    if (!isPathInsideBase(absPath, realBaseDir)) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Artifact path escapes base directory: '${relativePath}'`
      )
    }

    const parentDir = path.dirname(absPath)
    if (options.createParent) {
      await mkdir(parentDir, { recursive: true, mode: 0o700 })
    }

    const realParent = await realpath(parentDir)
    if (realParent !== realBaseDir && !isPathInsideBase(realParent, realBaseDir)) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        `Artifact parent directory escapes containment via symlink: '${relativePath}'`
      )
    }

    if (options.mustExist) {
      const stat = await lstat(absPath)
      if (stat.isSymbolicLink()) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Artifact symlink is not allowed: '${relativePath}'`
        )
      }
      const realTarget = await realpath(absPath)
      if (!isPathInsideBase(realTarget, realBaseDir)) {
        throw new SessionOrchestrationError(
          SessionOrchestrationErrorCode.InvalidInput,
          `Artifact realpath escapes containment: '${relativePath}'`
        )
      }
      return { realBaseDir, absPath: realTarget }
    }

    return { realBaseDir, absPath: path.join(realParent, path.basename(absPath)) }
  }

  private async unlinkIfUnreferenced(relativePath: string): Promise<void> {
    const remaining = await this.store.countArtifactsByRelativePath(relativePath)
    if (remaining > 0) return
    try {
      const { absPath } = await this.resolveContainedPath(relativePath, { mustExist: true })
      await unlink(absPath)
    } catch {
      // Missing or already cleaned up on disk is non-fatal.
    }
  }

  async putArtifact(
    request: OrchestrationPutArtifactRequest & { sessionId: string }
  ): Promise<OrchestrationPutArtifactResult> {
    const sessionId = request.sessionId?.trim()
    if (!sessionId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'Artifact sessionId is required'
      )
    }
    const kind = normalizeArtifactKind(request.kind)
    const rawContent = typeof request.content === 'string' ? request.content : ''
    const titleResult = redactOrchestrationText(
      (request.title ?? '').trim() || `Artifact (${kind})`,
      this.getSecrets()
    )

    // Fail-closed before writing any temp file when raw input already breaches 2 MiB.
    assertUtf8ByteLength(rawContent, this.maxArtifactBytes)

    // Always redact through StreamSecretRedactor BEFORE hashing or touching disk.
    const redaction = redactOrchestrationText(rawContent, this.getSecrets())
    const byteSize = assertUtf8ByteLength(redaction.text, this.maxArtifactBytes)

    const sha256 = createHash('sha256').update(redaction.text, 'utf8').digest('hex')
    const id = `art_${sha256.slice(0, 16)}_${randomBytes(4).toString('hex')}`
    const relativePath = path.posix.join(sha256.slice(0, 2), `${sha256}.dat`)

    const { absPath } = await this.resolveContainedPath(relativePath, {
      mustExist: false,
      createParent: true
    })

    const tmpPath = `${absPath}.tmp.${randomBytes(6).toString('hex')}`
    try {
      await writeFile(tmpPath, redaction.text, { encoding: 'utf8', mode: 0o600 })
      await rename(tmpPath, absPath)
    } catch (error) {
      await unlink(tmpPath).catch(() => undefined)
      throw error
    }

    const now = this.clock.now()
    const expiresAt =
      typeof request.ttlMs === 'number' && Number.isFinite(request.ttlMs) && request.ttlMs > 0
        ? now + Math.floor(request.ttlMs)
        : null

    const meta: OrchestrationArtifactMeta = {
      id,
      sessionId,
      taskId: request.taskId ?? null,
      kind,
      title: titleResult.text,
      relativePath,
      byteSize,
      sha256,
      createdAt: now,
      expiresAt
    }

    try {
      await this.store.insertArtifact(meta)
    } catch (error) {
      await this.unlinkIfUnreferenced(relativePath)
      throw error
    }

    this.lastAccessedAt.set(id, now)
    await this.purgeExpiredAndEnforceQuota(new Set([id]))

    return {
      artifact: meta,
      redacted: redaction.redacted || titleResult.redacted
    }
  }

  async readArtifact(
    request: OrchestrationReadArtifactRequest
  ): Promise<OrchestrationReadArtifactResult> {
    const artifactId = request.artifactId?.trim()
    if (!artifactId) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.InvalidInput,
        'artifactId is required'
      )
    }

    const meta = await this.store.getArtifact(artifactId)
    if (!meta) {
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ArtifactNotFound,
        `Artifact '${artifactId}' not found`
      )
    }

    const now = this.clock.now()
    if (meta.expiresAt !== null && meta.expiresAt <= now) {
      await this.deleteArtifact(meta.id)
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ArtifactNotFound,
        `Artifact '${artifactId}' has expired`
      )
    }

    let fullText: string
    try {
      const { absPath } = await this.resolveContainedPath(meta.relativePath, { mustExist: true })
      fullText = await readFile(absPath, 'utf8')
    } catch (error) {
      if (error instanceof SessionOrchestrationError) throw error
      throw new SessionOrchestrationError(
        SessionOrchestrationErrorCode.ArtifactNotFound,
        `Artifact file for '${artifactId}' is missing or unreadable`
      )
    }

    const requestedMaxChars =
      typeof request.maxChars === 'number' &&
      Number.isFinite(request.maxChars) &&
      request.maxChars > 0
        ? Math.floor(request.maxChars)
        : this.maxReadChunkChars
    const boundedMaxChars = Math.min(requestedMaxChars, this.maxReadChunkChars)
    const slice = sliceBoundedUtf16(
      fullText,
      request.offset,
      boundedMaxChars,
      this.maxReadChunkBytes
    )

    this.lastAccessedAt.set(meta.id, now)

    return {
      artifact: meta,
      content: slice.content,
      offset: slice.offset,
      nextOffset: slice.nextOffset,
      totalChars: slice.totalChars,
      truncated: slice.truncated
    }
  }

  async deleteArtifact(artifactId: string): Promise<boolean> {
    const removed = await this.store.deleteArtifact(artifactId)
    this.lastAccessedAt.delete(artifactId)
    if (!removed) return false
    await this.unlinkIfUnreferenced(removed.relativePath)
    return true
  }

  /**
   * Purges expired artifacts first, then evicts least-recently-used artifacts deterministically
   * until total stored bytes <= `maxTotalBytes` (default 256 MiB).
   */
  async purgeExpiredAndEnforceQuota(
    protectedIds: ReadonlySet<string> = new Set()
  ): Promise<{ evictedIds: string[]; remainingBytes: number }> {
    const now = this.clock.now()
    const evictedIds: string[] = []
    const relativePathsToCheck = new Set<string>()

    // 1. Purge expired rows first.
    const expired = await this.store.listExpiredArtifacts(now)
    const expiredToDelete = expired.filter((item) => !protectedIds.has(item.id))
    if (expiredToDelete.length > 0) {
      const deleted = await this.store.deleteArtifactsByIds(expiredToDelete.map((item) => item.id))
      for (const item of deleted) {
        this.lastAccessedAt.delete(item.id)
        evictedIds.push(item.id)
        relativePathsToCheck.add(item.relativePath)
      }
    }

    // 2. Enforce total byte quota with deterministic LRU ordering.
    let totalBytes = await this.store.sumArtifactBytes()
    if (totalBytes > this.maxTotalBytes) {
      const all = await this.store.listAllArtifactsOldestFirst()
      const candidates = all
        .filter((item) => !protectedIds.has(item.id))
        .sort((a, b) => {
          const accessA = this.lastAccessedAt.get(a.id) ?? a.createdAt
          const accessB = this.lastAccessedAt.get(b.id) ?? b.createdAt
          if (accessA !== accessB) return accessA - accessB
          if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
          return a.id.localeCompare(b.id)
        })

      const idsToEvict: string[] = []
      for (const candidate of candidates) {
        if (totalBytes <= this.maxTotalBytes) break
        idsToEvict.push(candidate.id)
        totalBytes -= candidate.byteSize
      }

      if (idsToEvict.length > 0) {
        const deleted = await this.store.deleteArtifactsByIds(idsToEvict)
        for (const item of deleted) {
          this.lastAccessedAt.delete(item.id)
          evictedIds.push(item.id)
          relativePathsToCheck.add(item.relativePath)
        }
      }
    }

    for (const relPath of relativePathsToCheck) {
      await this.unlinkIfUnreferenced(relPath)
    }

    const remainingBytes = await this.store.sumArtifactBytes()
    return { evictedIds, remainingBytes }
  }
}
