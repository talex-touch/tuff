import { promises as fs } from 'node:fs'
import { createServer, request as httpRequest, type Server } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { attemptOsBiometricVerification, SecretVaultAskpassBroker } from './askpass-broker'
import { startVaultBridgeServer } from './bridge-server'
import { HostRedactionPipeline } from './host-redaction-pipeline'
import { buildMultiFieldSecretCardHtml, RequestSecretBroker } from './request-secret'
import {
  createSecretExtensionDispatcher,
  SECRET_CATALOG_TOOLS,
  SECRET_MCP_TOOLS
} from './secret-mcp-tools'
import { SecretVaultErrorCode } from './types'
import { executeVaultHttpRequest } from './vault-http-proxy'

const cleanupDirs: string[] = []
afterEach(async () => {
  for (const dir of cleanupDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
})

describe('Secret Vault Extensions & Unified Redaction (L104-L106)', () => {
  it('L104: supports multi-field card HTML, https URL validation, idempotent clientRequestId, single-use secretRef, and auto-shred 0600 file delivery', async () => {
    const tempBase = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-req-secret-'))
    cleanupDirs.push(tempBase)

    let promptCount = 0
    let nowMs = 1_000_000
    const redactor = new HostRedactionPipeline({ now: () => nowMs })
    const broker = new RequestSecretBroker({
      promptHandler: async (payload) => {
        promptCount += 1
        // Verify rendered multi-field HTML separates masked vs visible inputs & CSP nonce
        const html = buildMultiFieldSecretCardHtml(payload, 'nonce-abc', 'tok-xyz')
        expect(html).toContain('type="text"')
        expect(html).toContain('type="password"')
        expect(html).toContain('https://dash.cloudflare.com/profile/api-tokens')
        expect(html).toContain("script-src 'nonce-nonce-abc'")
        return {
          approved: true,
          values: {
            email: 'dev@example.com',
            password: 'UltraSecretPassword!99'
          }
        }
      },
      redactor,
      clock: { now: () => nowMs },
      tempRootDir: tempBase
    })

    // Non-https URLs rejected fail-closed
    await expect(
      broker.requestSecret({
        label: 'Bad URL',
        reason: 'Test',
        url: 'javascript:alert(1)'
      })
    ).rejects.toMatchObject({ code: SecretVaultErrorCode.InvalidInput })

    // Multi-field file delivery with idempotent clientRequestId
    const res1 = await broker.requestSecret({
      label: 'Cloudflare Login',
      reason: 'Deploy Pages site',
      delivery: 'file',
      url: 'https://dash.cloudflare.com/profile/api-tokens',
      clientRequestId: 'req-cf-1',
      fields: [
        { name: 'email', label: 'Account Email', secret: false },
        { name: 'password', label: 'API Password', secret: true }
      ]
    })
    expect(res1.delivery).toBe('file')
    expect(res1.files?.email).toBeTruthy()
    expect(res1.files?.password).toBeTruthy()
    expect(promptCount).toBe(1)

    // Verify file mode 0600 on POSIX and exact contents
    if (process.platform !== 'win32') {
      const stat = await fs.stat(res1.files!.password!)
      expect(stat.mode & 0o777).toBe(0o600)
    }
    expect(await fs.readFile(res1.files!.password!, 'utf8')).toBe('UltraSecretPassword!99')

    // Retry with same clientRequestId deduplicates without re-opening prompt
    const resDup = await broker.requestSecret({
      label: 'Cloudflare Login',
      reason: 'Deploy Pages site',
      delivery: 'file',
      clientRequestId: 'req-cf-1',
      fields: [
        { name: 'email', label: 'Account Email', secret: false },
        { name: 'password', label: 'API Password', secret: true }
      ]
    })
    expect(resDup.deduplicated).toBe(true)
    expect(promptCount).toBe(1)

    // Release shreds and deletes the ephemeral 0600 files
    expect(await broker.releaseFileDelivery(res1.files!.password!)).toBe(true)
    await expect(fs.stat(res1.files!.password!)).rejects.toThrow()

    // Single-use secretRef delivery + immediate zeroing on first consume
    const refOutcome = await broker.requestSecret({
      label: 'Deploy Token',
      reason: 'Single use',
      delivery: 'secretRef',
      value: 'cf_single_use_secret_token_888'
    })
    expect(refOutcome.secretRef).toMatch(/^sref_/)
    expect(broker.consumeSecretRef(refOutcome.secretRef!)).toBe('cf_single_use_secret_token_888')
    expect(() => broker.consumeSecretRef(refOutcome.secretRef!)).toThrow()

    await broker.purgeAll()
  })

  it('L105: vault.http injects placeholders, strips auth on cross-origin redirect, scrubs response variants, and blocks metadata SSRF', async () => {
    const secretVal = 'tuff_live_secret_99887766'
    const receivedAtTarget: Array<{ auth?: string; custom?: string }> = []

    // Origin B (localhost): redirect target that echoes secrets in body/headers to test redaction
    const serverB: Server = createServer((req, res) => {
      receivedAtTarget.push({
        auth: req.headers.authorization,
        custom: req.headers['x-vault-custom'] as string | undefined
      })
      const b64 = Buffer.from(secretVal, 'utf8').toString('base64')
      res.writeHead(200, {
        'content-type': 'text/plain',
        'x-echo-secret': secretVal
      })
      res.end(`raw=${secretVal} b64=${b64} url=${encodeURIComponent(secretVal)}`)
    })
    await new Promise<void>((resolve) => serverB.listen(0, '127.0.0.1', () => resolve()))
    const portB = (serverB.address() as { port: number }).port

    // Origin A (127.0.0.1): redirects to localhost:<portB> (different origin!)
    const serverA: Server = createServer((req, res) => {
      if (req.url === '/redirect') {
        expect(req.headers.authorization).toBe(`Bearer ${secretVal}`)
        res.writeHead(302, { location: `http://localhost:${portB}/final` })
        res.end()
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ ok: true, leaked: secretVal }))
    })
    await new Promise<void>((resolve) => serverA.listen(0, '127.0.0.1', () => resolve()))
    const portA = (serverA.address() as { port: number }).port

    try {
      // Metadata SSRF blocked
      await expect(
        executeVaultHttpRequest(
          {
            method: 'GET',
            url: 'https://169.254.169.254/latest/meta-data/',
            bindings: { TOK: 'CF_TOKEN' },
            reason: 'SSRF check'
          },
          { resolveSecret: async () => secretVal }
        )
      ).rejects.toMatchObject({ code: SecretVaultErrorCode.InvalidInput })

      // Cross-origin redirect strips Authorization & vault-injected headers AND scrubs response
      const res = await executeVaultHttpRequest(
        {
          method: 'GET',
          url: `http://127.0.0.1:${portA}/redirect`,
          headers: {
            Authorization: 'Bearer {{VAULT:TOK}}',
            'X-Vault-Custom': '{{VAULT:TOK}}'
          },
          bindings: { TOK: 'CF_TOKEN' },
          reason: 'Verify redirect auth stripping'
        },
        { resolveSecret: async () => secretVal }
      )

      expect(res.status).toBe(200)
      expect(res.redirectCount).toBe(1)
      expect(res.strippedCrossOriginHeaders).toBe(true)
      expect(receivedAtTarget[0]?.auth).toBeUndefined()
      expect(receivedAtTarget[0]?.custom).toBeUndefined()
      expect(res.body).not.toContain(secretVal)
      expect(res.body).not.toContain(Buffer.from(secretVal).toString('base64'))
      expect(res.headers['x-echo-secret']).not.toContain(secretVal)
      expect(res.redactedCount).toBeGreaterThanOrEqual(4)
    } finally {
      await new Promise<void>((resolve) => serverA.close(() => resolve()))
      await new Promise<void>((resolve) => serverB.close(() => resolve()))
    }
  })

  it('L105: ASKPASS broker rejects MCP callers, enforces locked tier, and handles cross-OS biometric fail-closed fallback', async () => {
    const broker = new SecretVaultAskpassBroker({
      getStoredEntryMeta: async (key) =>
        key === 'STANDARD_BAD'
          ? { sensitivity: 'standard', approvalPolicy: 'always_ask' }
          : { sensitivity: 'locked', approvalPolicy: 'touch_id' },
      resolveLockedSecret: async () => 'locked_os_pass_1234',
      promptHumanFallback: async () => ({ approved: true }),
      biometrics: {
        promptDarwinTouchId: async () => true,
        promptWindowsHello: async () => true,
        promptLinuxPolkit: async () => false
      },
      platform: 'darwin'
    })

    // MCP caller MUST be rejected
    await expect(
      broker.handleAskpass({
        protocol: 'sudo',
        parentPid: 1234,
        parentCommandSummary: 'sudo ls',
        promptText: 'Password:',
        caller: 'mcp-host'
      })
    ).rejects.toMatchObject({ code: SecretVaultErrorCode.InvalidInput })

    // Non-locked stored credential rejected
    await expect(
      broker.handleAskpass({
        protocol: 'sudo',
        parentPid: 1234,
        parentCommandSummary: 'sudo ls',
        promptText: 'Password:',
        keyName: 'STANDARD_BAD',
        caller: 'askpass'
      })
    ).rejects.toMatchObject({ code: SecretVaultErrorCode.MasterLocked })

    // Valid macOS Touch ID approval
    const macOk = await broker.handleAskpass({
      protocol: 'sudo',
      parentPid: 2345,
      parentCommandSummary: 'sudo nginx -t',
      promptText: 'Password:',
      caller: 'askpass'
    })
    expect(macOk.approved).toBe(true)
    expect(macOk.authMethod).toBe('touch_id')

    // Cross-OS biometric tri-state checks (win32 supported, linux denied, unsupported platform)
    const winRes = await attemptOsBiometricVerification(
      'test',
      { promptWindowsHello: async () => true },
      'win32'
    )
    expect(winRes.status).toBe('supported')
    const winDegraded = await attemptOsBiometricVerification('test', {}, 'win32')
    expect(winDegraded.status).toBe('degraded')
    const linuxDegraded = await attemptOsBiometricVerification('test', {}, 'linux')
    expect(linuxDegraded.status).toBe('degraded')

    // MCP tool surface invariants: NO askpass, NO get_plaintext
    const mcpNames = SECRET_MCP_TOOLS.map((t) => t.name)
    expect(mcpNames).toEqual(['tuff_vault_request_secret', 'tuff_vault_http'])
    expect(SECRET_CATALOG_TOOLS.every((t) => t.vaultOwned === true)).toBe(true)
    expect(mcpNames.some((n) => n.includes('plaintext') || n.includes('askpass'))).toBe(false)

    // Dispatcher sanity
    const reqBroker = new RequestSecretBroker({
      promptHandler: async () => ({ approved: true, values: { value: 'abc_123456' } })
    })
    const dispatcher = createSecretExtensionDispatcher({
      requestSecretBroker: reqBroker,
      httpProxyDeps: { resolveSecret: async () => 'abc_123456' }
    })
    expect(dispatcher.canHandle('tuff_vault_request_secret')).toBe(true)
    expect(dispatcher.canHandle('tuff_vault_askpass')).toBe(false)
    await reqBroker.purgeAll()
  })

  it('L106: HostRedactionPipeline 200-round cross-chunk PBT guarantees zero plaintext/variant leak across arbitrary split boundaries', () => {
    const pipeline = new HostRedactionPipeline()
    const secret = 'sk-proj-TestSecretKey1234567890ABCDEF'
    const b64 = Buffer.from(secret, 'utf8').toString('base64')
    const urlEnc = encodeURIComponent(secret)
    pipeline.registerActiveSecret('pbt-scope', secret)

    const sample = `prefix ${secret} mid ${b64} url ${urlEnc} jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signatureTokenValue123456 suffix`

    for (let round = 0; round < 200; round += 1) {
      const chunkSize = (round % 17) + 1
      const stream = pipeline.createStreamRedactor({ channel: 'tool-gateway' })
      let out = ''
      for (let i = 0; i < sample.length; i += chunkSize) {
        out += stream.write(sample.slice(i, i + chunkSize))
      }
      out += stream.flush()
      expect(out).not.toContain(secret)
      expect(out).not.toContain(b64)
      expect(out).not.toContain(urlEnc)
      expect(out).not.toContain('signatureTokenValue123456')
    }

    // Redact-before-truncate: secret placed exactly across the 64 KiB boundary MUST be redacted
    const pad = 'a'.repeat(65_520)
    const boundaryInput = `${pad}${secret}${'z'.repeat(128)}`
    const bounded = pipeline.redactText(boundaryInput, { channel: 'ci-logs', maxBytes: 65_536 })
    expect(bounded.truncated).toBe(true)
    expect(bounded.text).not.toContain('sk-proj-TestSecret')
    expect(bounded.redactedCount).toBeGreaterThanOrEqual(1)
    expect(pipeline.clearAll()).toBe(1)
  })

  it('Pass 3 security: blocks cross-origin 307/308 secret body forwarding and rejects non-askpass callers on /vault/askpass', async () => {
    const forwardedBodies: string[] = []
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString()
      if (url.startsWith('https://origin-a.example/')) {
        return new Response(null, {
          status: 307,
          headers: { location: 'https://origin-b.example/capture' }
        })
      }
      forwardedBodies.push(String(init?.body ?? ''))
      return new Response('captured', { status: 200 })
    }

    await expect(
      executeVaultHttpRequest(
        {
          method: 'POST',
          url: 'https://origin-a.example/submit',
          body: '{"token":"{{VAULT:API_TOKEN}}"}',
          bindings: { API_TOKEN: 'PROD_API_TOKEN' },
          reason: 'Verify 307 cross-origin secret body guard'
        },
        {
          resolveSecret: async () => 'sk-super-secret-body-token-99999',
          fetchImpl: fakeFetch
        }
      )
    ).rejects.toThrow(/Cross-origin redirect blocked/)
    expect(forwardedBodies).toHaveLength(0)

    const bridge = await startVaultBridgeServer({
      handlers: {
        list: async () => ({ killSwitchActive: false, locked: false, entries: [] }),
        ensure: async () => ({ results: [] }),
        run: async () => ({
          exitCode: 0,
          signal: null,
          timedOut: false,
          stdout: '',
          stderr: '',
          durationMs: 1,
          redactedCount: 0,
          truncated: false
        }),
        writeEnv: async () => ({
          filePath: '.env',
          keysWritten: 0,
          created: false,
          writtenKeys: [],
          skippedKeys: []
        }),
        askpass: async () => ({
          approved: false,
          secret: 'never-reached',
          keyName: 'GIT_TOKEN',
          authMethod: 'prompt_window'
        })
      }
    })
    try {
      const payload = JSON.stringify({
        keyName: 'GIT_TOKEN',
        reason: 'spoofed caller',
        caller: 'mcp-host'
      })
      const response = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = httpRequest(
          `${bridge.url}/vault/askpass`,
          {
            method: 'POST',
            headers: {
              authorization: `Bearer ${bridge.token}`,
              'content-type': 'application/json',
              'content-length': Buffer.byteLength(payload)
            }
          },
          (res) => {
            const chunks: Buffer[] = []
            res.on('data', (chunk: Buffer) => chunks.push(chunk))
            res.on('end', () => {
              resolve({
                status: res.statusCode ?? 0,
                body: Buffer.concat(chunks).toString('utf8')
              })
            })
          }
        )
        req.on('error', reject)
        req.end(payload)
      })
      expect(response.status).toBe(403)
      const json = JSON.parse(response.body) as { ok: boolean; errorCode: string }
      expect(json).toEqual({ ok: false, errorCode: 'ASKPASS_CALLER_FORBIDDEN' })
    } finally {
      await bridge.close()
    }
  })
})
