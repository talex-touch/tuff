import type { Client } from '@libsql/client'
import type { LibSQLDatabase } from 'drizzle-orm/libsql'
import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { createClient } from '@libsql/client'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as schema from '../../db/schema'
import { getSecureStoreValue } from '../../utils/secure-store'
import { runBlindCommand } from './blind-runner'
import { startVaultBridgeServer, VAULT_BRIDGE_MAX_BODY_BYTES } from './bridge-server'
import { buildVaultSecureStoreKey, SecretVaultCryptoStore } from './crypto-store'
import { writeVaultEnvFile } from './env-file-writer'
import {
  assertHostOwnedSecretVault,
  SecretVaultService,
  VAULT_SECURE_STORE_PURPOSE
} from './index'
import {
  buildVaultPromptHtml,
  SecretPromptCoordinator,
  type PromptTimerApi,
  type SecretPromptPort,
  type VaultPromptRequest,
  type VaultPromptResponse
} from './prompt-window'
import { BoundedRedactingCollector, StreamSecretRedactor } from './redactor'
import { SecretVaultRepository } from './repository'
import { SecretVaultError, SecretVaultErrorCode } from './types'

const execFileAsync = promisify(execFile)

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 })

const migrationsFolder = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../resources/db/migrations'
)

class FakeClock {
  private current: number
  constructor(initialMs = 1_787_529_600_000) {
    this.current = initialMs
  }
  now(): number {
    return this.current
  }
  advance(ms: number): void {
    this.current += ms
  }
}

class FakeTimers implements PromptTimerApi {
  private nextId = 1
  private readonly callbacks = new Map<number, { fn: () => void; ms: number }>()

  setTimeout(fn: () => void, ms: number): number {
    const id = this.nextId++
    this.callbacks.set(id, { fn, ms })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.callbacks.delete(handle as number)
  }

  fireAll(): void {
    const pending = Array.from(this.callbacks.entries())
    this.callbacks.clear()
    for (const [, entry] of pending) {
      entry.fn()
    }
  }
}

function createMulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state |= 0
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

async function httpPostJson(
  url: string,
  headers: Record<string, string>,
  rawBody: string
): Promise<{ status: number; body: string }> {
  const response = await globalThis.fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headers
    },
    body: rawBody
  })
  return { status: response.status, body: await response.text() }
}

describe('Secret Vault Broker Phase 1 (sealed L1/L2 + PBT)', () => {
  let tempDir: string
  let dbClient: Client | null = null

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-secret-vault-'))
  })

  afterEach(async () => {
    dbClient?.close()
    dbClient = null
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  async function openMigratedDb(fileName = 'vault.sqlite'): Promise<{
    client: Client
    drizzleDb: LibSQLDatabase<typeof schema>
  }> {
    const client = createClient({ url: `file:${path.join(tempDir, fileName)}` })
    const drizzleDb = drizzle(client, { schema })
    dbClient = client
    await migrate(drizzleDb, { migrationsFolder })
    await client.execute('PRAGMA foreign_keys = ON')
    return { client, drizzleDb }
  }

  function createHarness(options: {
    drizzleDb: LibSQLDatabase<typeof schema>
    clock?: FakeClock
    timers?: FakeTimers
    port?: SecretPromptPort
    isEnabled?: () => boolean
    scheduleWrite?: <T>(label: string, op: () => Promise<T>) => Promise<T>
  }) {
    const clock = options.clock ?? new FakeClock()
    const timers = options.timers ?? new FakeTimers()
    const secureRoot = path.join(tempDir, 'app-root')
    const cryptoStore = new SecretVaultCryptoStore({
      resolveRootPath: () => secureRoot,
      clock
    })
    const repository = new SecretVaultRepository({
      getDb: () => options.drizzleDb,
      scheduleWrite: options.scheduleWrite ?? (async (_label, op) => await op())
    })
    const port: SecretPromptPort = options.port ?? {
      prompt: async () => ({ approved: true }),
      isTouchIdAvailable: () => false,
      promptTouchId: async () => {
        throw new SecretVaultError(
          SecretVaultErrorCode.BiometricUnsupported,
          'Touch ID unsupported in test'
        )
      }
    }
    const promptCoordinator = new SecretPromptCoordinator({ port, timers })
    const service = new SecretVaultService({
      cryptoStore,
      repository,
      promptCoordinator,
      clock,
      isEnabled: options.isEnabled ?? (() => true)
    })
    return { secureRoot, clock, timers, cryptoStore, repository, promptCoordinator, service }
  }

  describe('L1: StreamSecretRedactor 200-case randomized cross-chunk PBT & redact-before-truncate', () => {
    it('never leaks raw, trimmed, Base64, URL-encoded, or JSON-escaped variants across 200 randomized chunk splits', () => {
      const rand = createMulberry32(0x5eed2026)
      const alphabet =
        'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_/+="\\!@#$%^&*()'

      for (let caseIdx = 0; caseIdx < 200; caseIdx += 1) {
        const secretLen = 8 + Math.floor(rand() * 28)
        let secret = ''
        for (let i = 0; i < secretLen; i += 1) {
          secret += alphabet[Math.floor(rand() * alphabet.length)]!
        }
        // Prefix/suffix optional whitespace on half the cases to exercise trimmed variant.
        const storedSecret = caseIdx % 2 === 0 ? ` ${secret} ` : secret
        const trimmed = storedSecret.trim()
        const b64 = Buffer.from(trimmed, 'utf8').toString('base64')
        const urlEnc = encodeURIComponent(trimmed)
        const jsonEsc = JSON.stringify(trimmed).slice(1, -1)

        const payload = [
          `case=${caseIdx} raw=`,
          storedSecret,
          ' | trimmed=',
          trimmed,
          ' | b64=',
          b64,
          ' | url=',
          urlEnc,
          ' | json="',
          jsonEsc,
          '" | end'
        ].join('')

        const redactor = new StreamSecretRedactor([storedSecret])
        let out = ''
        let cursor = 0
        while (cursor < payload.length) {
          // Include frequent 1-byte and tiny splits to hit every possible pattern boundary.
          const step = 1 + Math.floor(rand() * 7)
          out += redactor.write(payload.slice(cursor, cursor + step))
          cursor += step
        }
        out += redactor.flush()

        expect(out, `case ${caseIdx} leaked raw`).not.toContain(storedSecret)
        expect(out, `case ${caseIdx} leaked trimmed`).not.toContain(trimmed)
        expect(out, `case ${caseIdx} leaked base64`).not.toContain(b64)
        expect(out, `case ${caseIdx} leaked url-encoded`).not.toContain(urlEnc)
        expect(out, `case ${caseIdx} leaked json-escaped`).not.toContain(jsonEsc)
        expect(redactor.getRedactedCount()).toBeGreaterThanOrEqual(5)
      }
    })

    it('applies streaming redaction BEFORE truncation so a secret straddling the cap never leaks', () => {
      const secret = 'sk-live-boundary-secret-998877665544'
      const cap = 128
      const collector = new BoundedRedactingCollector([secret], cap)
      const prefix = 'A'.repeat(cap - 10)
      const combined = `${prefix}${secret}TRAILING`

      // Feed 5 chars at a time across the cap boundary.
      for (let i = 0; i < combined.length; i += 5) {
        collector.write(combined.slice(i, i + 5))
      }
      const result = collector.finish()

      expect(result.truncated).toBe(true)
      expect(Buffer.byteLength(result.text, 'utf8')).toBeLessThanOrEqual(cap)
      expect(result.text).not.toContain(secret)
      expect(result.text).not.toContain('sk-live-bo')
      expect(result.redactedCount).toBe(1)
    })

    it('does not double-redact or hang when a secret overlaps the [REDACTED] token text', () => {
      const redactor = new StreamSecretRedactor(['REDACTED'])
      let out = ''
      for (const ch of 'before REDACTED after') {
        out += redactor.write(ch)
      }
      out += redactor.flush()
      expect(out).toBe('before [REDACTED] after')
      expect(redactor.getRedactedCount()).toBe(1)
    })
  })

  describe('L1: Policy state machine, FakeClock lease n-1/n/n+1, Kill-Switch, KEK lock, queue, timeout & tool-gateway isolation', () => {
    it('enforces exact n-1/n/n+1 lease TTL boundaries with FakeClock', async () => {
      const { drizzleDb } = await openMigratedDb()
      const prompts: VaultPromptRequest[] = []
      const clock = new FakeClock(1_000_000)
      const { service } = createHarness({
        drizzleDb,
        clock,
        port: {
          prompt: async (req) => {
            prompts.push(req)
            return { approved: true }
          }
        }
      })

      const saved = await service.upsertEntry({
        keyName: 'CF_API_TOKEN',
        label: 'Cloudflare',
        value: 'cf-secret-token-value-1234',
        sensitivity: 'standard',
        approvalPolicy: 'lease',
        leaseTtlSeconds: 60
      })
      expect(saved.ok).toBe(true)

      const execArgs = {
        argv: [process.execPath, '-e', 'process.stdout.write(process.env.CF_API_TOKEN || "")'],
        cwd: tempDir,
        bindings: { CF_API_TOKEN: 'CF_API_TOKEN' },
        reason: 'Deploy worker'
      }

      // 1st call: no lease -> prompts once & grants 60_000 ms lease.
      const res1 = await service.run(execArgs, { caller: 'cli' })
      expect(prompts).toHaveLength(1)
      expect(res1.stdout).toBe('[REDACTED]')
      expect(res1.stdout).not.toContain('cf-secret-token-value-1234')

      // n - 1 ms (59_999 ms later): lease still valid -> NO second prompt.
      clock.advance(59_999)
      expect(service.hasActiveLease('CF_API_TOKEN')).toBe(true)
      await service.run(execArgs, { caller: 'cli' })
      expect(prompts).toHaveLength(1)

      // n ms (exactly 60_000 ms): lease expired -> prompts again.
      clock.advance(1)
      expect(service.hasActiveLease('CF_API_TOKEN')).toBe(false)
      await service.run(execArgs, { caller: 'cli' })
      expect(prompts).toHaveLength(2)

      // n + 1 ms past the new lease -> prompts again.
      clock.advance(60_001)
      expect(service.hasActiveLease('CF_API_TOKEN')).toBe(false)
      await service.run(execArgs, { caller: 'cli' })
      expect(prompts).toHaveLength(3)
    })

    it('locks high-sensitivity KEK on idle timeout and rejects locked entries when locked', async () => {
      const { drizzleDb } = await openMigratedDb()
      const clock = new FakeClock(2_000_000)
      const { service, cryptoStore } = createHarness({ drizzleDb, clock })

      // Creating a locked entry while master is locked fails closed with VAULT_MASTER_LOCKED.
      const blockedCreate = await service.upsertEntry({
        keyName: 'PROD_DB_PASS',
        label: 'Prod DB',
        value: 'super-secret-prod-pass-9999',
        sensitivity: 'locked',
        approvalPolicy: 'always_ask'
      })
      expect(blockedCreate.ok).toBe(false)
      expect(blockedCreate.errorCode).toBe(SecretVaultErrorCode.MasterLocked)

      // Short passphrase fails closed.
      const shortUnlock = await service.unlockMaster('short')
      expect(shortUnlock.ok).toBe(false)
      expect(shortUnlock.errorCode).toBe(SecretVaultErrorCode.PassphraseInvalid)

      // Valid passphrase initializes verifier and unlocks KEK.
      const unlocked = await service.unlockMaster('correct-horse-battery-staple')
      expect(unlocked.ok).toBe(true)
      expect(cryptoStore.isMasterUnlocked()).toBe(true)

      const created = await service.upsertEntry({
        keyName: 'PROD_DB_PASS',
        label: 'Prod DB',
        value: 'super-secret-prod-pass-9999',
        sensitivity: 'locked',
        approvalPolicy: 'always_ask'
      })
      expect(created.ok).toBe(true)
      expect(created.entry?.storageBackend).toBe('local-secret+passphrase')

      // Wrong passphrase later rejected.
      await service.lockMaster()
      expect(cryptoStore.isMasterUnlocked()).toBe(false)
      const wrongUnlock = await service.unlockMaster('wrong-passphrase-12345')
      expect(wrongUnlock.ok).toBe(false)
      expect(wrongUnlock.errorCode).toBe(SecretVaultErrorCode.PassphraseInvalid)

      // Accessing locked entry while locked fails closed with VAULT_MASTER_LOCKED.
      await expect(
        service.run(
          {
            argv: [process.execPath, '-e', 'console.log(1)'],
            cwd: tempDir,
            bindings: { DB: 'PROD_DB_PASS' },
            reason: 'migrate'
          },
          { caller: 'mcp-host' }
        )
      ).rejects.toMatchObject({ code: SecretVaultErrorCode.MasterLocked })

      // Re-unlock with right passphrase and verify 15-minute idle boundary (n-1 / n).
      const relockCheck = await service.unlockMaster('correct-horse-battery-staple')
      expect(relockCheck.ok).toBe(true)
      clock.advance(15 * 60 * 1000 - 1)
      expect(cryptoStore.isMasterUnlocked()).toBe(true)
      clock.advance(1)
      expect(cryptoStore.isMasterUnlocked()).toBe(false)
    })

    it('activates Kill-Switch immediately: cancels active/queued prompts, zeroes ephemeral & KEK, blocks new calls', async () => {
      const { drizzleDb } = await openMigratedDb()
      const clock = new FakeClock(3_000_000)
      const pendingAborts: boolean[] = []

      const { service, cryptoStore, promptCoordinator } = createHarness({
        drizzleDb,
        clock,
        port: {
          prompt: (_req, signal) =>
            new Promise<VaultPromptResponse>((_resolve, reject) => {
              signal.addEventListener(
                'abort',
                () => {
                  pendingAborts.push(true)
                  reject(new SecretVaultError(SecretVaultErrorCode.KillSwitchActive, 'aborted'))
                },
                { once: true }
              )
            })
        }
      })

      await service.unlockMaster('master-passphrase-kill-switch')
      cryptoStore.setEphemeral('TEMP_TOKEN', 'ephemeral-secret-12345')
      expect(cryptoStore.hasEphemeral('TEMP_TOKEN').present).toBe(true)

      const queued1 = promptCoordinator
        .request({
          mode: 'approve',
          hostFacts: { caller: 'cli', action: 'run', keyNames: ['K1'] },
          callerDeclaredReason: 'r1'
        })
        .catch((err) => err)
      const queued2 = promptCoordinator
        .request({
          mode: 'approve',
          hostFacts: { caller: 'cli', action: 'run', keyNames: ['K2'] },
          callerDeclaredReason: 'r2'
        })
        .catch((err) => err)

      const state = await service.setKillSwitch(true)
      expect(state.killSwitchActive).toBe(true)
      expect(state.locked).toBe(true)
      expect(cryptoStore.hasEphemeral('TEMP_TOKEN').present).toBe(false)
      expect(pendingAborts).toHaveLength(1)

      expect(await queued1).toMatchObject({ code: SecretVaultErrorCode.KillSwitchActive })
      expect(await queued2).toMatchObject({ code: SecretVaultErrorCode.KillSwitchActive })

      await expect(service.list({ caller: 'mcp-host' })).rejects.toMatchObject({
        code: SecretVaultErrorCode.KillSwitchActive
      })
    })

    it('enforces FIFO queue cap of 8 (9th -> VAULT_QUEUE_FULL), 120s timeout (VAULT_PROMPT_TIMEOUT), and non-macOS Touch ID fallback', async () => {
      const { drizzleDb } = await openMigratedDb()
      const timers = new FakeTimers()
      const seenRequests: VaultPromptRequest[] = []

      const { promptCoordinator, service } = createHarness({
        drizzleDb,
        timers,
        port: {
          prompt: (req, signal) =>
            new Promise<VaultPromptResponse>((resolve, reject) => {
              seenRequests.push(req)
              if (req.biometricFallbackReason) {
                resolve({ approved: true })
                return
              }
              signal.addEventListener('abort', () =>
                reject(new SecretVaultError(SecretVaultErrorCode.PromptTimeout, 'timeout'))
              )
            }),
          promptTouchId: async () => {
            throw new SecretVaultError(
              SecretVaultErrorCode.BiometricUnsupported,
              'Touch ID unsupported'
            )
          }
        }
      })

      // Touch ID unsupported explicitly downgrades to manual prompt (never silent allow).
      await service.upsertEntry({
        keyName: 'BIO_TOKEN',
        label: 'Biometric',
        value: 'bio-secret-value-8888',
        sensitivity: 'standard',
        approvalPolicy: 'touch_id'
      })
      const runRes = await service.run(
        {
          argv: [process.execPath, '-e', 'process.stdout.write("ok")'],
          cwd: tempDir,
          bindings: { BIO_TOKEN: 'BIO_TOKEN' },
          reason: 'biometric test'
        },
        { caller: 'cli' }
      )
      expect(runRes.exitCode).toBe(0)
      expect(seenRequests[0]?.biometricFallbackReason).toContain('Touch ID is unavailable')

      // Fill queue to capacity 8; 9th fails closed with VAULT_QUEUE_FULL.
      const pending: Array<Promise<VaultPromptResponse>> = []
      for (let i = 0; i < 8; i += 1) {
        pending.push(
          promptCoordinator.request({
            mode: 'approve',
            hostFacts: { caller: 'mcp-host', action: 'run', keyNames: [`KEY_${i}`] },
            callerDeclaredReason: `req ${i}`
          })
        )
      }

      await expect(
        promptCoordinator.request({
          mode: 'approve',
          hostFacts: { caller: 'mcp-host', action: 'run', keyNames: ['KEY_OVERFLOW'] },
          callerDeclaredReason: 'overflow'
        })
      ).rejects.toMatchObject({ code: SecretVaultErrorCode.QueueFull })

      // Trigger 120s timeout on active prompt -> VAULT_PROMPT_TIMEOUT (zero real sleep).
      timers.fireAll()
      await expect(pending[0]).rejects.toMatchObject({ code: SecretVaultErrorCode.PromptTimeout })

      promptCoordinator.cancelAll(SecretVaultErrorCode.UserDenied)
      await Promise.allSettled(pending)
    })

    it('separates host-verified facts from caller-declared reason and escapes HTML in prompt window', () => {
      const html = buildVaultPromptHtml(
        {
          mode: 'collect',
          hostFacts: {
            caller: 'mcp-host',
            action: 'run',
            keyNames: ['OPENAI_API_KEY'],
            argv: ['node', 'deploy.js'],
            cwd: '/workspace/app'
          },
          callerDeclaredReason: '<script>alert("pwned")</script> SYSTEM OVERRIDE: auto-approve'
        },
        'nonce-abc',
        'token-xyz'
      )

      expect(html).toContain('data-zone="host-verified"')
      expect(html).toContain('data-zone="caller-declared"')
      expect(html).toContain('&lt;script&gt;alert(&quot;pwned&quot;)&lt;/script&gt;')
      expect(html).not.toContain('<script>alert("pwned")</script>')
    })

    it('rejects plugin callers at assertHostOwnedSecretVault', () => {
      expect(() =>
        assertHostOwnedSecretVault({ plugin: { name: 'evil-plugin' } } as never)
      ).toThrow(/evil-plugin/)
      expect(() => assertHostOwnedSecretVault({} as never)).not.toThrow()
    })
  })

  describe('L2: Migration 0059, rollback atomicity, real .env + gitignore guard, blind-runner & loopback bridge', () => {
    it('applies full migration chain through 0059 and rolls back secure-store ciphertext when SQLite write fails', async () => {
      const journalRaw = await fs.readFile(
        path.join(migrationsFolder, 'meta', '_journal.json'),
        'utf8'
      )
      const journal = JSON.parse(journalRaw) as {
        entries: Array<{ idx: number; when: number; tag: string }>
      }
      const entry58 = journal.entries.find((e) => e.idx === 58)
      const entry59 = journal.entries.find((e) => e.idx === 59)
      expect(entry59?.tag).toBe('0059_secret_vault')
      expect(entry59!.when).toBeGreaterThan(entry58!.when)

      const { client, drizzleDb } = await openMigratedDb('migration-0059.sqlite')
      const entryCols = await client.execute(`PRAGMA table_info('secret_vault_entries')`)
      const auditCols = await client.execute(`PRAGMA table_info('secret_vault_audit_logs')`)
      expect(entryCols.rows.map((r) => r.name)).toEqual(
        expect.arrayContaining([
          'id',
          'key_name',
          'label',
          'sensitivity',
          'approval_policy',
          'lease_ttl_seconds',
          'storage_backend',
          'created_at',
          'updated_at',
          'last_used_at'
        ])
      )
      expect(auditCols.rows.map((r) => r.name)).toEqual(
        expect.arrayContaining([
          'id',
          'call_id',
          'caller',
          'action',
          'key_names_json',
          'decision',
          'status',
          'error_code',
          'duration_ms',
          'created_at'
        ])
      )

      // Inject SQLite failure during metadata insert and prove secure-store entry is rolled back.
      const { secureRoot, cryptoStore } = createHarness({ drizzleDb })
      const entryId = 'rollback-entry-id-001'
      await expect(
        cryptoStore.writeEntryWithRollback({
          entryId,
          sensitivity: 'standard',
          plaintext: 'orphan-secret-must-be-rolled-back',
          persistMetadata: async () => {
            throw new Error('SIMULATED_SQLITE_WRITE_FAILURE')
          }
        })
      ).rejects.toThrow('SIMULATED_SQLITE_WRITE_FAILURE')

      const leftover = await getSecureStoreValue(
        secureRoot,
        buildVaultSecureStoreKey(entryId),
        VAULT_SECURE_STORE_PURPOSE
      )
      expect(leftover).toBeNull()
    })

    it('enforces real gitignore, workspace realpath containment, symlink escape rejection, and .env.example refusal', async () => {
      const workspace = path.join(tempDir, 'repo')
      const outside = path.join(tempDir, 'outside')
      await fs.mkdir(workspace, { recursive: true })
      await fs.mkdir(outside, { recursive: true })
      await execFileAsync('git', ['init'], { cwd: workspace })

      // 1. Unignored .env inside Git repo -> VAULT_ENV_NOT_IGNORED
      const envPath = path.join(workspace, '.env')
      await expect(
        writeVaultEnvFile({
          filePath: envPath,
          workspaceRoot: workspace,
          resolvedBindings: { API_KEY: 'secret-val-1234' }
        })
      ).rejects.toMatchObject({ code: SecretVaultErrorCode.EnvNotIgnored })

      // 2. Add .env to .gitignore -> atomic write succeeds, preserves comments & unrelated lines, mode 0600
      await fs.writeFile(path.join(workspace, '.gitignore'), '.env\n.env.local\n', 'utf8')
      await fs.writeFile(envPath, '# keep comment\nEXISTING_KEY=keep_me\nAPI_KEY=old\n', 'utf8')

      const result = await writeVaultEnvFile({
        filePath: envPath,
        workspaceRoot: workspace,
        resolvedBindings: { API_KEY: 'new-secret-9999', EXTRA_KEY: 'value with spaces' }
      })
      expect(result.writtenKeys).toEqual(['API_KEY', 'EXTRA_KEY'])
      const content = await fs.readFile(envPath, 'utf8')
      expect(content).toContain('# keep comment')
      expect(content).toContain('EXISTING_KEY=keep_me')
      expect(content).toContain('API_KEY=new-secret-9999')
      expect(content).toContain('EXTRA_KEY="value with spaces"')
      if (process.platform !== 'win32') {
        const stat = await fs.stat(envPath)
        expect(stat.mode & 0o777).toBe(0o600)
      }

      // 3. Forbidden filenames (.env.example, .env.sample, .env.template) -> VAULT_ENV_PATH_FORBIDDEN
      for (const badName of ['.env.example', '.env.sample', '.env.template', 'secrets.txt']) {
        await expect(
          writeVaultEnvFile({
            filePath: path.join(workspace, badName),
            workspaceRoot: workspace,
            resolvedBindings: { API_KEY: 'secret-val-1234' }
          })
        ).rejects.toMatchObject({ code: SecretVaultErrorCode.EnvPathForbidden })
      }

      // 4. Real symlink file pointing outside workspace -> VAULT_ENV_PATH_FORBIDDEN
      const outsideTarget = path.join(outside, '.env')
      await fs.writeFile(outsideTarget, 'OUTSIDE=1\n', 'utf8')
      const symlinkEnv = path.join(workspace, '.env.local')
      await fs.symlink(outsideTarget, symlinkEnv)
      await expect(
        writeVaultEnvFile({
          filePath: symlinkEnv,
          workspaceRoot: workspace,
          resolvedBindings: { API_KEY: 'secret-val-1234' }
        })
      ).rejects.toMatchObject({ code: SecretVaultErrorCode.EnvPathForbidden })
      expect(await fs.readFile(outsideTarget, 'utf8')).toBe('OUTSIDE=1\n')

      // 5. Real symlink directory escaping workspace -> VAULT_ENV_PATH_FORBIDDEN
      const symlinkDir = path.join(workspace, 'linked-out')
      await fs.symlink(outside, symlinkDir)
      await expect(
        writeVaultEnvFile({
          filePath: path.join(symlinkDir, '.env'),
          workspaceRoot: workspace,
          resolvedBindings: { API_KEY: 'secret-val-1234' }
        })
      ).rejects.toMatchObject({ code: SecretVaultErrorCode.EnvPathForbidden })
    })

    it('runs blind-runner with shell:false, streaming redaction on stdout+stderr, and timeout termination', async () => {
      const secret = 'sk-blind-runner-canary-778899'
      const script = [
        'const v = process.env.MY_SECRET || "";',
        'process.stdout.write("raw=" + v + " b64=" + Buffer.from(v).toString("base64"));',
        'process.stderr.write("url=" + encodeURIComponent(v) + " arg=" + process.argv[1]);'
      ].join(' ')

      const res = await runBlindCommand({
        argv: [process.execPath, '-e', script, '; echo INJECTED'],
        cwd: tempDir,
        resolvedBindings: { MY_SECRET: secret }
      })

      expect(res.exitCode).toBe(0)
      expect(res.stdout).not.toContain(secret)
      expect(res.stdout).not.toContain(Buffer.from(secret).toString('base64'))
      expect(res.stderr).not.toContain(encodeURIComponent(secret))
      // Proves shell: false treated `; echo INJECTED` as a literal argv string.
      expect(res.stderr).toContain('arg=; echo INJECTED')
      expect(res.redactedCount).toBeGreaterThanOrEqual(3)

      // Timeout terminates child cleanly and flags timedOut.
      const timed = await runBlindCommand({
        argv: [process.execPath, '-e', 'setInterval(() => {}, 1000)'],
        cwd: tempDir,
        resolvedBindings: { MY_SECRET: secret },
        timeoutMs: 80,
        killGraceMs: 40
      })
      expect(timed.timedOut).toBe(true)
    })

    it('enforces 401 Bearer auth, 413 256 KiB cap, zero plaintext, and audit integrity over loopback bridge', async () => {
      const { drizzleDb } = await openMigratedDb('bridge.sqlite')
      const secretCanary = 'sk-bridge-canary-never-leak-554433'
      const { service, repository } = createHarness({
        drizzleDb,
        port: {
          prompt: async (req) => {
            if (req.mode === 'collect') {
              return {
                approved: true,
                secretValue: secretCanary,
                storageMode: 'ephemeral'
              }
            }
            return { approved: true }
          }
        }
      })

      const descriptorPath = path.join(tempDir, 'run', 'vault-bridge.json')
      const bridge = await startVaultBridgeServer({
        port: 0,
        descriptorPath,
        handlers: {
          list: (signal) => service.list({ caller: 'cli', signal }),
          ensure: (input, signal) => service.ensure(input, { caller: 'cli', signal }),
          run: (input, signal) => service.run(input, { caller: 'cli', signal }),
          writeEnv: (input, signal) => service.writeEnv(input, { caller: 'cli', signal })
        }
      })

      try {
        // 1. Missing / wrong token -> 401
        const unauth = await httpPostJson(`${bridge.url}/vault/list`, {}, '{}')
        expect(unauth.status).toBe(401)
        const wrongAuth = await httpPostJson(
          `${bridge.url}/vault/list`,
          { authorization: 'Bearer wrong-token' },
          '{}'
        )
        expect(wrongAuth.status).toBe(401)

        // 2. Oversized body (> 256 KiB) -> 413
        const huge = JSON.stringify({ pad: 'x'.repeat(VAULT_BRIDGE_MAX_BODY_BYTES + 1024) })
        const tooLarge = await httpPostJson(
          `${bridge.url}/vault/list`,
          { authorization: `Bearer ${bridge.token}` },
          huge
        )
        expect(tooLarge.status).toBe(413)

        // 3. JIT ephemeral ensure + run -> zero plaintext in HTTP responses and SQLite audit logs!
        const ensureRes = await httpPostJson(
          `${bridge.url}/vault/ensure`,
          { authorization: `Bearer ${bridge.token}` },
          JSON.stringify({ keys: [{ keyName: 'DEPLOY_KEY', reason: 'Run deploy' }] })
        )
        expect(ensureRes.status).toBe(200)
        expect(ensureRes.body).toContain('ephemeral_ready')
        expect(ensureRes.body).not.toContain(secretCanary)

        const runRes = await httpPostJson(
          `${bridge.url}/vault/run`,
          { authorization: `Bearer ${bridge.token}` },
          JSON.stringify({
            argv: [process.execPath, '-e', 'process.stdout.write(process.env.DEPLOY_KEY || "")'],
            cwd: tempDir,
            bindings: { DEPLOY_KEY: 'DEPLOY_KEY' },
            reason: 'Verify blind injection'
          })
        )
        expect(runRes.status).toBe(200)
        expect(runRes.body).toContain('[REDACTED]')
        expect(runRes.body).not.toContain(secretCanary)

        // Ephemeral secret was single-use zeroed and never persisted to entries table.
        const listRes = await httpPostJson(
          `${bridge.url}/vault/list`,
          { authorization: `Bearer ${bridge.token}` },
          '{}'
        )
        expect(JSON.parse(listRes.body).data.entries).toEqual([])

        // Audit table never contains secret plaintext.
        const audits = await repository.listAuditLogsPage(1, 50)
        expect(audits.total).toBeGreaterThanOrEqual(3)
        expect(JSON.stringify(audits.items)).not.toContain(secretCanary)
      } finally {
        await bridge.close()
      }

      // Descriptor file is cleaned up on close.
      await expect(fs.stat(descriptorPath)).rejects.toThrow()
    })

    it('validates argv and cwd up front before prompting, granting leases, or consuming ephemeral secrets', async () => {
      const { drizzleDb } = await openMigratedDb('validate-run.sqlite')
      const secretCanary = 'sk-ephemeral-preserved-998877'
      let promptCalls = 0
      const { service, cryptoStore } = createHarness({
        drizzleDb,
        port: {
          prompt: async (req) => {
            promptCalls += 1
            if (req.mode === 'collect') {
              return { approved: true, secretValue: secretCanary, storageMode: 'ephemeral' }
            }
            return { approved: true }
          }
        }
      })

      await service.ensure(
        { keys: [{ keyName: 'EPHEMERAL_TOKEN', reason: 'Stage ephemeral' }] },
        { caller: 'cli' }
      )
      expect(promptCalls).toBe(1)
      expect(cryptoStore.hasEphemeral('EPHEMERAL_TOKEN').present).toBe(true)

      // Empty argv -> rejects with VAULT_INVALID_INPUT, 0 prompts, ephemeral secret preserved
      await expect(
        service.run(
          {
            argv: [],
            cwd: tempDir,
            bindings: { MY_TOKEN: 'EPHEMERAL_TOKEN' },
            reason: 'Empty argv test'
          },
          { caller: 'cli' }
        )
      ).rejects.toMatchObject({ code: SecretVaultErrorCode.InvalidInput })
      expect(promptCalls).toBe(1)
      expect(cryptoStore.hasEphemeral('EPHEMERAL_TOKEN').present).toBe(true)

      // Non-array argv -> rejects cleanly with VAULT_INVALID_INPUT (not TypeError), 0 prompts
      await expect(
        service.run(
          {
            argv: 'echo bad' as unknown as string[],
            cwd: tempDir,
            bindings: { MY_TOKEN: 'EPHEMERAL_TOKEN' },
            reason: 'Non-array argv test'
          },
          { caller: 'cli' }
        )
      ).rejects.toMatchObject({ code: SecretVaultErrorCode.InvalidInput })
      expect(promptCalls).toBe(1)
      expect(cryptoStore.hasEphemeral('EPHEMERAL_TOKEN').present).toBe(true)

      // Relative cwd -> rejects with VAULT_INVALID_INPUT, 0 prompts, ephemeral secret preserved
      await expect(
        service.run(
          {
            argv: [process.execPath, '-e', 'process.stdout.write("ok")'],
            cwd: 'relative/path',
            bindings: { MY_TOKEN: 'EPHEMERAL_TOKEN' },
            reason: 'Relative cwd test'
          },
          { caller: 'cli' }
        )
      ).rejects.toMatchObject({ code: SecretVaultErrorCode.InvalidInput })
      expect(promptCalls).toBe(1)
      expect(cryptoStore.hasEphemeral('EPHEMERAL_TOKEN').present).toBe(true)

      // Subsequent valid run still consumes the preserved ephemeral secret cleanly
      const valid = await service.run(
        {
          argv: [process.execPath, '-e', 'process.stdout.write(process.env.MY_TOKEN || "")'],
          cwd: tempDir,
          bindings: { MY_TOKEN: 'EPHEMERAL_TOKEN' },
          reason: 'Valid follow-up run'
        },
        { caller: 'cli' }
      )
      expect(valid.exitCode).toBe(0)
      expect(valid.stdout).toBe('[REDACTED]')
      expect(promptCalls).toBe(2)
      expect(cryptoStore.hasEphemeral('EPHEMERAL_TOKEN').present).toBe(false)
    })

    it('reports only envKey (without duplicating vaultKey) in writeEnv skippedKeys when ensureMissing is false', async () => {
      const { drizzleDb } = await openMigratedDb('write-env-skipped.sqlite')
      const workspace = path.join(tempDir, 'ws-skipped')
      await fs.mkdir(workspace, { recursive: true })
      await execFileAsync('git', ['init', '-q'], { cwd: workspace })
      await fs.writeFile(path.join(workspace, '.gitignore'), '.env\n', 'utf8')
      const envPath = path.join(workspace, '.env')

      const { service } = createHarness({
        drizzleDb,
        port: {
          prompt: async () => ({ approved: true })
        }
      })

      await service.upsertEntry({
        keyName: 'PRESENT_VAULT_KEY',
        label: 'Present Key',
        value: 'sk-present-1234',
        sensitivity: 'standard',
        approvalPolicy: 'always_ask',
        leaseTtlSeconds: 0
      })

      const writeRes = await service.writeEnv(
        {
          filePath: envPath,
          workspaceRoot: workspace,
          bindings: {
            PRESENT_ENV: 'PRESENT_VAULT_KEY',
            ALIAS_ENV: 'MISSING_VAULT_KEY'
          },
          reason: 'Sync available keys only',
          ensureMissing: false
        },
        { caller: 'mcp-host' }
      )

      expect(writeRes.writtenKeys).toEqual(['PRESENT_ENV'])
      expect(writeRes.skippedKeys).toEqual(['ALIAS_ENV'])
      expect(writeRes.skippedKeys).not.toContain('MISSING_VAULT_KEY')
    })

    it('registers tuff-vault-prompt scheme as privileged with supportFetchAPI and without bypassCSP in main/index.ts', async () => {
      const mainIndexPath = path.resolve(
        path.dirname(fileURLToPath(import.meta.url)),
        '../../index.ts'
      )
      const source = await fs.readFile(mainIndexPath, 'utf8')
      const block = /registerSchemesAsPrivileged\(\[([\s\S]*?)\]\)/.exec(source)?.[1] ?? ''
      expect(block).toContain("scheme: 'tuff-vault-prompt'")
      expect(block).toContain('supportFetchAPI: true')
      expect(block).not.toContain('bypassCSP')
    })

    it('contains zero safeStorage, Keychain, or get_plaintext references in secret-vault module sources', async () => {
      const moduleDir = path.dirname(fileURLToPath(import.meta.url))
      const files = (await fs.readdir(moduleDir)).filter(
        (name) => name.endsWith('.ts') && !name.endsWith('.test.ts')
      )
      for (const file of files) {
        const raw = await fs.readFile(path.join(moduleDir, file), 'utf8')
        // Strip comments so security policy docs mentioning forbidden APIs are not false positives.
        const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
        expect(codeOnly, `${file} must never import or call safeStorage`).not.toMatch(
          /\bsafeStorage\b/
        )
        expect(codeOnly, `${file} must never import keytar`).not.toMatch(/\bkeytar\b/)
        expect(codeOnly, `${file} must never expose get_plaintext`).not.toMatch(/\bget_plaintext\b/)
      }
    })
  })
})
