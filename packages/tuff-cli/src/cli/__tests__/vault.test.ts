import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assertLoopbackBridgeUrl,
  parseBindingPair,
  runVaultCommand,
  syncVaultSkill,
  VAULT_SKILL_ID,
  VAULT_SKILL_MARKER,
} from '../commands/vault'

const tempRoots: string[] = []
const activeServers: Server[] = []

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'tuff-cli-vault-'))
  tempRoots.push(dir)
  return dir
}

function createCaptureIo() {
  let stdout = ''
  let stderr = ''
  return {
    io: {
      stdout: (chunk: string) => {
        stdout += chunk
      },
      stderr: (chunk: string) => {
        stderr += chunk
      },
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  }
}

async function startFakeBridge(
  token: string,
  handler: (pathname: string, body: Record<string, unknown>) => { status?: number, body: Record<string, unknown> },
): Promise<{ url: string, requests: Array<{ pathname: string, body: Record<string, unknown> }> }> {
  const requests: Array<{ pathname: string, body: Record<string, unknown> }> = []
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const auth = req.headers.authorization ?? ''
    if (auth !== `Bearer ${token}`) {
      const payload = JSON.stringify({ ok: false, errorCode: 'UNAUTHORIZED' })
      res.writeHead(401, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) })
      res.end(payload)
      return
    }
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>
      const pathname = (req.url ?? '').split('?')[0]!
      requests.push({ pathname, body: parsed })
      const reply = handler(pathname, parsed)
      const payload = JSON.stringify(reply.body)
      res.writeHead(reply.status ?? 200, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
      })
      res.end(payload)
    })
  })
  activeServers.push(server)

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  return { url: `http://127.0.0.1:${port}`, requests }
}

afterEach(async () => {
  await Promise.all(
    activeServers.splice(0).map(
      server =>
        new Promise<void>((resolve) => {
          server.close(() => resolve())
          server.closeAllConnections()
        }),
    ),
  )
  await Promise.all(tempRoots.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('tuff vault thin CLI client', () => {
  it('enforces loopback-only bridge URLs and parses --with binding pairs cleanly', () => {
    expect(assertLoopbackBridgeUrl('http://127.0.0.1:43199').hostname).toBe('127.0.0.1')
    expect(() => assertLoopbackBridgeUrl('http://evil.example.com:43199')).toThrow(/loopback/)
    expect(() => assertLoopbackBridgeUrl('https://127.0.0.1:43199')).toThrow(/loopback/)

    expect(parseBindingPair('CF_API_TOKEN')).toEqual(['CF_API_TOKEN', 'CF_API_TOKEN'])
    expect(parseBindingPair('API_KEY=OPENAI_API_KEY')).toEqual(['API_KEY', 'OPENAI_API_KEY'])
    expect(() => parseBindingPair('=BAD')).toThrow(/Invalid --with/)
  })

  it('calls list, ensure, run, and write-env over authenticated loopback bridge with zero plaintext', async () => {
    const token = 'test-bridge-token-abcdef'
    const workDir = await makeTempDir()
    const bridge = await startFakeBridge(token, (pathname, body) => {
      if (pathname === '/vault/list') {
        return {
          body: {
            ok: true,
            data: {
              killSwitchActive: false,
              locked: true,
              entries: [
                {
                  keyName: 'CF_API_TOKEN',
                  label: 'Cloudflare',
                  sensitivity: 'standard',
                  approvalPolicy: 'always_ask',
                  lastUsedAt: null,
                },
              ],
            },
          },
        }
      }
      if (pathname === '/vault/ensure') {
        return {
          body: {
            ok: true,
            data: { results: [{ keyName: 'CF_API_TOKEN', state: 'ephemeral_ready', expiresAt: 123456 }] },
          },
        }
      }
      if (pathname === '/vault/run') {
        return {
          body: {
            ok: true,
            data: {
              exitCode: 0,
              signal: null,
              stdout: 'deployed with [REDACTED]\n',
              stderr: '',
              redactedCount: 1,
              truncated: false,
            },
          },
        }
      }
      if (pathname === '/vault/write-env') {
        return {
          body: {
            ok: true,
            data: {
              filePath: String(body.filePath),
              writtenKeys: ['API_KEY'],
              skippedKeys: [],
            },
          },
        }
      }
      return { status: 404, body: { ok: false, errorCode: 'NOT_FOUND' } }
    })

    // list --json
    const listCap = createCaptureIo()
    const listRes = await runVaultCommand(['list', '--json'], {
      cwd: workDir,
      bridge: { url: bridge.url, token },
      io: listCap.io,
    })
    expect(listRes.exitCode).toBe(0)
    expect(JSON.parse(listCap.getStdout()).entries[0].keyName).toBe('CF_API_TOKEN')

    // ensure
    const ensureCap = createCaptureIo()
    const ensureRes = await runVaultCommand(
      ['ensure', 'CF_API_TOKEN', '--reason', 'Deploy Pages', '--hint', 'cf-...'],
      { cwd: workDir, bridge: { url: bridge.url, token }, io: ensureCap.io },
    )
    expect(ensureRes.exitCode).toBe(0)
    expect(ensureCap.getStdout()).toContain('CF_API_TOKEN\tephemeral_ready')

    // run
    const runCap = createCaptureIo()
    const runRes = await runVaultCommand(
      ['run', '--with', 'CF_TOKEN=CF_API_TOKEN', '--reason', 'Deploy', '--', 'wrangler', 'deploy'],
      { cwd: workDir, bridge: { url: bridge.url, token }, io: runCap.io },
    )
    expect(runRes.exitCode).toBe(0)
    expect(runCap.getStdout()).toBe('deployed with [REDACTED]\n')
    expect(bridge.requests.find(r => r.pathname === '/vault/run')?.body).toMatchObject({
      argv: ['wrangler', 'deploy'],
      bindings: { CF_TOKEN: 'CF_API_TOKEN' },
      reason: 'Deploy',
    })

    // run with `-h` / `--help` AFTER `--` passes those flags to the child command instead of printing vault help
    const psqlCap = createCaptureIo()
    const psqlRes = await runVaultCommand(
      [
        'run',
        '--with',
        'PGPASSWORD=DB_PASS',
        '--reason',
        'query',
        '--',
        'psql',
        '-h',
        'prod.db',
        '--help',
      ],
      { cwd: workDir, bridge: { url: bridge.url, token }, io: psqlCap.io },
    )
    expect(psqlRes.exitCode).toBe(0)
    const runCalls = bridge.requests.filter(r => r.pathname === '/vault/run')
    expect(runCalls[runCalls.length - 1]?.body).toMatchObject({
      argv: ['psql', '-h', 'prod.db', '--help'],
      bindings: { PGPASSWORD: 'DB_PASS' },
      reason: 'query',
    })

    // `--help` BEFORE `--` still prints help without hitting the bridge
    const callCountBeforeHelp = bridge.requests.length
    const helpCap = createCaptureIo()
    const helpRes = await runVaultCommand(['run', '--help', '--', 'psql', '-h', 'prod.db'], {
      cwd: workDir,
      bridge: { url: bridge.url, token },
      io: helpCap.io,
    })
    expect(helpRes.exitCode).toBe(0)
    expect(helpCap.getStdout()).toContain('Usage: tuff vault <subcommand>')
    expect(bridge.requests.length).toBe(callCountBeforeHelp)

    // write-env
    const envCap = createCaptureIo()
    const envRes = await runVaultCommand(
      ['write-env', '.env', '--with', 'API_KEY=CF_API_TOKEN', '--reason', 'Init project'],
      { cwd: workDir, bridge: { url: bridge.url, token }, io: envCap.io },
    )
    expect(envRes.exitCode).toBe(0)
    expect(envCap.getStdout()).toContain('written=[API_KEY]')

    // Unauthorized token fails cleanly with exitCode 1
    const badCap = createCaptureIo()
    const badRes = await runVaultCommand(['list'], {
      cwd: workDir,
      bridge: { url: bridge.url, token: 'wrong-token' },
      io: badCap.io,
    })
    expect(badRes.exitCode).toBe(1)
    expect(badCap.getStderr()).toContain('UNAUTHORIZED')
  })

  it('syncs SKILL.md across detected Codex, Claude, and OpenCode roots without modifying unrelated user configs', async () => {
    const home = await makeTempDir()
    const codexDir = path.join(home, '.codex')
    const claudeDir = path.join(home, '.claude')
    const openCodeDir = path.join(home, '.config', 'opencode')
    await mkdir(codexDir, { recursive: true })
    await mkdir(claudeDir, { recursive: true })
    await mkdir(openCodeDir, { recursive: true })

    const codexConfig = path.join(codexDir, 'config.toml')
    const claudeSettings = path.join(claudeDir, 'settings.json')
    await writeFile(codexConfig, 'model = "gpt-5"\n', 'utf8')
    await writeFile(claudeSettings, '{"theme":"dark"}\n', 'utf8')

    // Pre-create a user-authored custom SKILL.md under Claude to verify it is skipped without --overwrite.
    const customClaudeSkill = path.join(claudeDir, 'skills', VAULT_SKILL_ID, 'SKILL.md')
    await mkdir(path.dirname(customClaudeSkill), { recursive: true })
    await writeFile(customClaudeSkill, '---\nname: custom\n---\nuser content\n', 'utf8')

    // Dry-run writes zero files.
    const dry = await syncVaultSkill({
      cwd: home,
      dryRun: true,
      capabilityOptions: { homeDir: home, envPath: '', env: { HOME: home }, platform: 'darwin' },
    })
    expect(dry.dryRun).toBe(true)
    expect(dry.targets.length).toBeGreaterThanOrEqual(3)
    expect(dry.skipped.some(item => item.manifestPath === customClaudeSkill)).toBe(true)

    // Real sync creates Codex & OpenCode skills, preserves Claude custom skill and unrelated configs.
    const synced = await syncVaultSkill({
      cwd: home,
      dryRun: false,
      capabilityOptions: { homeDir: home, envPath: '', env: { HOME: home }, platform: 'darwin' },
    })
    expect(synced.written.length).toBeGreaterThanOrEqual(2)
    expect(synced.skipped.some(item => item.manifestPath === customClaudeSkill)).toBe(true)

    const codexSkillPath = path.join(codexDir, 'skills', VAULT_SKILL_ID, 'SKILL.md')
    const openCodeSkillPath = path.join(openCodeDir, 'skills', VAULT_SKILL_ID, 'SKILL.md')
    const codexSkill = await readFile(codexSkillPath, 'utf8')
    const openCodeSkill = await readFile(openCodeSkillPath, 'utf8')
    expect(codexSkill).toContain(VAULT_SKILL_MARKER)
    expect(codexSkill).toContain('tuff_vault_run')
    expect(openCodeSkill).toContain('tuff_vault_write_env')

    // Existing unrelated user configs are untouched byte-for-byte.
    expect(await readFile(codexConfig, 'utf8')).toBe('model = "gpt-5"\n')
    expect(await readFile(claudeSettings, 'utf8')).toBe('{"theme":"dark"}\n')
    expect(await readFile(customClaudeSkill, 'utf8')).toContain('user content')
  })

  it('contains zero direct secure-store or local-secret reads in vault.ts', async () => {
    const vaultSourcePath = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../commands/vault.ts',
    )
    const rawSource = await readFile(vaultSourcePath, 'utf8')
    const codeOnly = rawSource
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/export function buildVaultSkillMarkdown\(\): string \{[\s\S]*?\n\}/, '')
    expect(codeOnly).not.toMatch(
      /getSecureStoreValue|setSecureStoreValue|secure-store|local-secret\.v1\.key|safeStorage/i,
    )
  })
})
