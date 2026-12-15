import type { Client } from '@libsql/client'
import type { MainDatabase } from '../../db/db-write'
import { Buffer } from 'node:buffer'
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import {
  ORCHESTRATION_RESOURCE_LIMITS,
  SessionOrchestrationErrorCode
} from '@talex-touch/utils/types/session-orchestration'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', isPackaged: false }
}))

import * as schema from '../../db/schema'
import { OrchestrationArtifactStore } from './artifact-store'
import { SessionOrchestrationStore } from './session-orchestration-store'

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const MIGRATIONS = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

describe('OrchestrationArtifactStore', () => {
  let tmpDir: string
  let artifactDir: string
  let client: Client
  let db: MainDatabase
  let clockMs: number
  let store: SessionOrchestrationStore

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'tuff-orch-artifacts-'))
    artifactDir = join(tmpDir, 'orchestration-artifacts')
    client = createClient({ url: `file:${join(tmpDir, 'orch.sqlite')}` })
    db = drizzle(client, { schema })
    await migrate(db, { migrationsFolder: MIGRATIONS })
    clockMs = 1_790_000_000_000

    store = new SessionOrchestrationStore({
      getDb: () => db,
      scheduleWrite: async (_label, op) => await op(),
      clock: { now: () => clockMs }
    })
  })

  afterEach(async () => {
    client.close()
    await rm(tmpDir, { recursive: true, force: true })
  })

  it('redacts runtime secrets (raw, base64, url-encoded) and inline credentials via StreamSecretRedactor BEFORE writing to disk', async () => {
    const dynamicSecret = 'my-super-secret-session-token-9876543210'
    const base64Secret = Buffer.from(dynamicSecret, 'utf8').toString('base64')
    const inlineApiKey = 'sk-live-abcdefghijklmnopqrstuvwxyz123456'

    const artifactStore = new OrchestrationArtifactStore({
      store,
      baseDir: artifactDir,
      clock: { now: () => clockMs },
      getSecrets: () => [dynamicSecret]
    })

    const rawContent = [
      `token=${dynamicSecret}`,
      `encoded=${base64Secret}`,
      `url=${encodeURIComponent(dynamicSecret)}`,
      `Authorization: Bearer ${inlineApiKey}`,
      `OPENAI_API_KEY=${inlineApiKey}`
    ].join('\n')

    const put = await artifactStore.putArtifact({
      sessionId: 'sess-1',
      taskId: 'task-1',
      kind: 'log',
      title: `Report with ${dynamicSecret}`,
      content: rawContent
    })

    expect(put.redacted).toBe(true)
    expect(put.artifact.id).toMatch(/^art_[0-9a-f]{16}_[0-9a-f]{8}$/)
    expect(put.artifact.title).not.toContain(dynamicSecret)
    expect(put.artifact.title).toContain('[REDACTED]')

    // Verify raw file on disk contains ZERO plaintext or encoded variants.
    const onDisk = await readFile(join(artifactDir, put.artifact.relativePath), 'utf8')
    expect(onDisk).not.toContain(dynamicSecret)
    expect(onDisk).not.toContain(base64Secret)
    expect(onDisk).not.toContain(inlineApiKey)
    expect(onDisk).toContain('[REDACTED]')
    expect(onDisk).toContain('Authorization: Bearer [REDACTED]')
  })

  it('enforces exact 2 MiB single-artifact limit and leaves no partial temp files on rejection', async () => {
    const artifactStore = new OrchestrationArtifactStore({
      store,
      baseDir: artifactDir,
      clock: { now: () => clockMs }
    })

    const maxBytes = ORCHESTRATION_RESOURCE_LIMITS.maxArtifactBytes // 2 MiB
    expect(maxBytes).toBe(2 * 1024 * 1024)

    // 2 MiB + 1 byte must fail closed with ARTIFACT_TOO_LARGE.
    const oversized = 'a'.repeat(maxBytes + 1)
    await expect(
      artifactStore.putArtifact({
        sessionId: 'sess-1',
        kind: 'diff',
        title: 'Oversized diff',
        content: oversized
      })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.ArtifactTooLarge
    })

    // Exact 2 MiB succeeds.
    const exactLimit = 'b'.repeat(maxBytes)
    const saved = await artifactStore.putArtifact({
      sessionId: 'sess-1',
      kind: 'diff',
      title: 'Exact 2 MiB diff',
      content: exactLimit
    })
    expect(saved.artifact.byteSize).toBe(maxBytes)

    // Ensure no `.tmp.` files remain inside shard directory.
    const shardDir = join(artifactDir, saved.artifact.sha256.slice(0, 2))
    const files = await readdir(shardDir)
    expect(files.some((f) => f.includes('.tmp.'))).toBe(false)
  })

  it('enforces bounded UTF-16 offset/maxChars reads (<= 64 KiB chars and <= 64 KiB UTF-8 bytes) without splitting surrogate pairs', async () => {
    const artifactStore = new OrchestrationArtifactStore({
      store,
      baseDir: artifactDir,
      clock: { now: () => clockMs }
    })

    // Build > 64 KiB content mixing ASCII, 3-byte CJK, and 4-byte emoji surrogate pairs.
    const unit = '🚀中文ABC'
    const fullText = unit.repeat(12_000) // > 72k UTF-16 chars, > 140 KiB UTF-8

    const put = await artifactStore.putArtifact({
      sessionId: 'sess-1',
      kind: 'report',
      title: 'Large unicode report',
      content: fullText
    })

    // Requesting absurdly large maxChars is hard-clamped to <= 64 KiB chars & <= 64 KiB UTF-8 bytes.
    let reconstructed = ''
    let offset: number | undefined = 0
    let chunkCount = 0

    while (offset !== null && offset !== undefined) {
      const page = await artifactStore.readArtifact({
        artifactId: put.artifact.id,
        offset,
        maxChars: 500_000
      })
      chunkCount += 1
      expect(page.content.length).toBeLessThanOrEqual(
        ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
      )
      expect(Buffer.byteLength(page.content, 'utf8')).toBeLessThanOrEqual(
        ORCHESTRATION_RESOURCE_LIMITS.maxReadChunkChars
      )
      // Verify no broken surrogate halves at chunk boundaries.
      const lastCode = page.content.charCodeAt(page.content.length - 1)
      expect(lastCode >= 0xd800 && lastCode <= 0xdbff).toBe(false)

      reconstructed += page.content
      offset = page.nextOffset ?? undefined
      if (!page.truncated) break
      expect(chunkCount).toBeLessThan(10)
    }

    expect(chunkCount).toBeGreaterThan(1)
    expect(reconstructed).toBe(fullText)
  })

  it('evicts least-recently-used artifacts deterministically under total quota while preserving deduplicated content files', async () => {
    const artifactStore = new OrchestrationArtifactStore({
      store,
      baseDir: artifactDir,
      clock: { now: () => clockMs },
      maxArtifactBytes: 100,
      maxTotalBytes: 200
    })

    const putA = await artifactStore.putArtifact({
      sessionId: 'sess-1',
      kind: 'text',
      title: 'A',
      content: 'a'.repeat(80)
    })
    clockMs += 1000
    const putB = await artifactStore.putArtifact({
      sessionId: 'sess-1',
      kind: 'text',
      title: 'B',
      content: 'b'.repeat(80)
    })

    // Touch A by reading it -> B becomes least-recently-used!
    clockMs += 1000
    const readA = await artifactStore.readArtifact({ artifactId: putA.artifact.id })
    expect(readA.content).toBe('a'.repeat(80))

    // Put C (80 bytes): total would be 240 > 200, so B (LRU) is evicted while A and C stay.
    clockMs += 1000
    const putC = await artifactStore.putArtifact({
      sessionId: 'sess-1',
      kind: 'text',
      title: 'C',
      content: 'c'.repeat(80)
    })

    expect(await store.getArtifact(putA.artifact.id)).not.toBeNull()
    expect(await store.getArtifact(putB.artifact.id)).toBeNull()
    expect(await store.getArtifact(putC.artifact.id)).not.toBeNull()
    expect(await store.sumArtifactBytes()).toBe(160)

    // Content-addressed dedup safety: two rows sharing identical content keep file alive if one is deleted.
    clockMs += 1000
    const dupA = await artifactStore.putArtifact({
      sessionId: 'sess-2',
      kind: 'text',
      title: 'Dup1',
      content: 'x'.repeat(20)
    })
    const dupB = await artifactStore.putArtifact({
      sessionId: 'sess-2',
      kind: 'text',
      title: 'Dup2',
      content: 'x'.repeat(20)
    })
    expect(dupA.artifact.relativePath).toBe(dupB.artifact.relativePath)
    await artifactStore.deleteArtifact(dupA.artifact.id)
    const stillReadable = await artifactStore.readArtifact({ artifactId: dupB.artifact.id })
    expect(stillReadable.content).toBe('x'.repeat(20))
  })

  it('rejects expired artifacts and blocks path traversal or symlink escapes on read', async () => {
    const artifactStore = new OrchestrationArtifactStore({
      store,
      baseDir: artifactDir,
      clock: { now: () => clockMs }
    })

    // Expiry check.
    const shortLived = await artifactStore.putArtifact({
      sessionId: 'sess-1',
      kind: 'text',
      title: 'Expiring',
      content: 'hello',
      ttlMs: 5_000
    })
    clockMs += 6_000
    await expect(
      artifactStore.readArtifact({ artifactId: shortLived.artifact.id })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.ArtifactNotFound
    })

    // Traversal row injected directly into DB must be blocked on read.
    await store.insertArtifact({
      id: 'art_traversal_test',
      sessionId: 'sess-1',
      taskId: null,
      kind: 'text',
      title: 'Evil traversal',
      relativePath: '../outside.txt',
      byteSize: 10,
      sha256: '0'.repeat(64),
      createdAt: clockMs,
      expiresAt: null
    })
    await expect(
      artifactStore.readArtifact({ artifactId: 'art_traversal_test' })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.InvalidInput
    })

    // Symlink pointing outside baseDir must be blocked on read.
    const outsideFile = join(tmpDir, 'secret-outside.txt')
    await writeFile(outsideFile, 'outside-secret', 'utf8')
    const linkName = 'escaped-link.dat'
    await symlink(outsideFile, join(artifactDir, linkName))
    await store.insertArtifact({
      id: 'art_symlink_test',
      sessionId: 'sess-1',
      taskId: null,
      kind: 'text',
      title: 'Evil symlink',
      relativePath: linkName,
      byteSize: 14,
      sha256: '1'.repeat(64),
      createdAt: clockMs,
      expiresAt: null
    })
    await expect(
      artifactStore.readArtifact({ artifactId: 'art_symlink_test' })
    ).rejects.toMatchObject({
      code: SessionOrchestrationErrorCode.InvalidInput
    })
  })
})
