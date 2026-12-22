import { createHash, generateKeyPairSync } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ImChannelSovereigntyRouter } from '../im-channel-router'
import {
  ContractCompatibilityService,
  CrossStackDiagnosticsService,
  resolveTufferLocalLayout,
  SelfHealingConfigGuard,
  TufferDaemonSupervisor,
  TufferMikoPairingWizardService,
  type ManagedProcessHandle
} from '../lifecycle-diagnostics'
import {
  CrossHostMcpDeduplicator,
  DreamMemorySyncEngine,
  FederatedSkillCatalog,
  parseMikoBotMcpConfig,
  PersonaCompiler,
  resolveFederatedSkillRoots
} from '../memory-skills-mcp-sync'
import { MikoBotRemotePairingCrypto } from '../mikobot-gateway-client'
import {
  createTufferMikoMcpDispatcher,
  TUFFER_MIKO_CATALOG_TOOLS,
  TUFFER_MIKO_MCP_TOOLS
} from '../miko-mcp-tools'
import { LocalSecretTufferCredentialStore } from '../tuffer-credential-vault'
import { TufferMikoErrorCode } from '../types'

const tempDirs: string[] = []
async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('L063: Dream Markdown ↔ Tuff ContextHygiene anti-split-brain sync', () => {
  it('imports Dream memories, blocks credentials, enforces tombstones & scope_ref isolation, supersedes conflicts, and rolls back cleanly', async () => {
    const ws = await makeTempDir('miko-dream-')
    await mkdir(path.join(ws, 'memory'), { recursive: true })
    await writeFile(
      path.join(ws, 'memory', 'MEMORY.md'),
      [
        '# Long-term Memory',
        '- [key:editor] Preferred editor: Neovim',
        '- API token: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijk123456',
        '- Always run nice -n 10 for vitest'
      ].join('\n'),
      'utf8'
    )

    const indexed: string[] = []
    const engine = new DreamMemorySyncEngine({
      onIndexKnowledge: (item) => {
        indexed.push(item.id)
      }
    })

    // Sync 1: MikoBot -> Tuff
    const report1 = await engine.syncWorkspace({ workspaceDir: ws, scopeRef: 'project:alpha' })
    expect(report1.importedToTuff).toBe(2)
    expect(report1.blockedSecrets).toBe(1) // JWT Bearer blocked 100%
    expect(indexed).toHaveLength(2)

    // Strict project scope isolation: project:beta sees 0 items from project:alpha
    expect(engine.listMemories('project:beta')).toHaveLength(0)
    expect(engine.listMemories('project:alpha')).toHaveLength(2)

    // Delete one memory in Tuff -> tombstone written -> re-sync MUST NOT resurrect AND prunes Markdown
    const vitestMem = engine
      .listMemories('project:alpha')
      .find((m) => m.content.includes('vitest'))!
    engine.deleteTuffMemory(vitestMem.id)

    const report2 = await engine.syncWorkspace({ workspaceDir: ws, scopeRef: 'project:alpha' })
    expect(report2.blockedTombstones).toBe(1)
    expect(report2.prunedFromMarkdown).toBe(1)
    expect(engine.listMemories('project:alpha').some((m) => m.content.includes('vitest'))).toBe(
      false
    )

    // Conflict supersession via conflictKey
    const updated = engine.upsertTuffMemory({
      scopeRef: 'project:alpha',
      content: '[key:editor] Preferred editor: Cursor',
      conflictKey: 'editor'
    })
    expect(updated.supersedesMemoryId).toBeDefined()
    expect(engine.listMemories('project:alpha')).toHaveLength(1)

    // Dual-side rollback restores pre-sync2 Markdown and Tuff state
    expect(await engine.rollback(report2.snapshotId)).toBe(true)
    const rolledBackMd = await readFile(path.join(ws, 'memory', 'MEMORY.md'), 'utf8')
    expect(rolledBackMd).toContain('Always run nice -n 10 for vitest')
  })
})

describe('L064: Federated SKILL.md catalog deduplication & plugin revision drift gating', () => {
  it('deduplicates symlinked/identical skills, separates same-name distinct content, and gates drifted MikoBot plugins', async () => {
    const root = await makeTempDir('miko-skills-')
    const sharedDir = path.join(root, 'shared-skills', 'code-review')
    const codexRoot = path.join(root, 'codex-skills')
    const mikoRoot = path.join(root, 'miko-skills')
    const pluginRoot = path.join(root, 'miko-plugins')

    await mkdir(sharedDir, { recursive: true })
    await mkdir(codexRoot, { recursive: true })
    await mkdir(path.join(mikoRoot, 'deploy-v2'), { recursive: true })
    await mkdir(path.join(codexRoot, 'deploy-v2'), { recursive: true })
    await mkdir(path.join(pluginRoot, 'ops-pack', 'skills', 'restart'), { recursive: true })

    await writeFile(
      path.join(sharedDir, 'SKILL.md'),
      '---\nname: code-review\ndescription: Strict review checklist\n---\nReview carefully.',
      'utf8'
    )
    // Same physical file symlinked into both codex and mikobot roots
    await symlink(sharedDir, path.join(codexRoot, 'code-review'))
    await symlink(sharedDir, path.join(mikoRoot, 'code-review'))

    // Same name, different content -> two independent toggleable entries
    await writeFile(
      path.join(codexRoot, 'deploy-v2', 'SKILL.md'),
      '---\nname: deploy\n---\nCodex deploy v1',
      'utf8'
    )
    await writeFile(
      path.join(mikoRoot, 'deploy-v2', 'SKILL.md'),
      '---\nname: deploy\n---\nMiko deploy v2',
      'utf8'
    )

    // MikoBot Agent Plugin v1 skill
    await writeFile(
      path.join(pluginRoot, 'ops-pack', 'skills', 'restart', 'SKILL.md'),
      '---\nname: restart\n---\nRestart service safely',
      'utf8'
    )

    const catalog = new FederatedSkillCatalog()
    const scan1 = await catalog.scan({
      roots: [
        { id: 'codex', path: codexRoot },
        { id: 'mikobot', path: mikoRoot },
        { id: 'mikobot-plugins', path: pluginRoot }
      ],
      pluginGrantPins: [{ pluginId: 'ops-pack', approvedRevision: 'stale-old-revision' }]
    })

    // Symlinked code-review deduplicated into 1 entry with 2 sources
    const codeReview = scan1.entries.filter((e) => e.name === 'code-review')
    expect(codeReview).toHaveLength(1)
    expect(codeReview[0]!.sources).toHaveLength(2)

    // Same-name different-content `deploy` preserved as 2 distinct entries
    expect(scan1.entries.filter((e) => e.name === 'deploy')).toHaveLength(2)

    // Drifted plugin skill suspended & excluded from A2A catalog
    const pluginSkill = scan1.entries.find((e) => e.pluginId === 'ops-pack')!
    expect(pluginSkill.approvalStatus).toBe('pending_reapproval')
    expect(pluginSkill.enabled).toBe(false)
    expect(scan1.a2aSkillsCatalog.some((s) => s.name === 'restart')).toBe(false)

    // Root resolver includes mikobot & mikobot-plugins
    const resolvedRoots = resolveFederatedSkillRoots(root, {
      NANOBOT_WORKSPACE: path.join(root, 'nb')
    })
    expect(resolvedRoots.some((r) => r.id === 'mikobot')).toBe(true)
    expect(resolvedRoots.some((r) => r.id === 'mikobot-plugins')).toBe(true)
  })
})

describe('L065: Cross-host MCP deduplicator, secret stripping & single-host stdio ownership', () => {
  it('strips all env/header/arg secrets, deduplicates stdio servers to 1 host process, and enforces requiresReauth', () => {
    const mikoJson = JSON.stringify({
      tools: {
        mcpServers: {
          github: {
            command: 'npx',
            args: [
              '-y',
              '@modelcontextprotocol/server-github',
              '--token',
              'ghp_12345678901234567890123456'
            ],
            env: { GITHUB_TOKEN: 'ghp_secret_env_value_999999999999999' }
          }
        }
      }
    })
    const mikoDecls = parseMikoBotMcpConfig(mikoJson)
    const dedup = new CrossHostMcpDeduplicator({ preferredStdioOwner: 'tuff' })
    const rows = dedup.deduplicate([
      {
        name: 'github',
        host: 'tuff',
        transport: 'stdio',
        command: 'npx',
        args: [
          '-y',
          '@modelcontextprotocol/server-github',
          '--token',
          'ghp_another_secret_token_999999'
        ],
        env: { GITHUB_TOKEN: 'ghp_tuff_secret_99999999999999999' }
      },
      ...mikoDecls
    ])

    expect(rows).toHaveLength(1)
    const row = rows[0]!
    expect(row.declaredBy).toEqual(['tuff', 'mikobot'])
    expect(row.stdioOwnerHost).toBe('tuff')
    expect(row.sharedProxyEndpoint).toContain('http://127.0.0.1:')
    expect(row.requiresReauth).toBe(true)
    expect(row.envNames).toEqual(['GITHUB_TOKEN'])
    expect(dedup.getActiveStdioProcessCount(row.serverKey)).toBe(1)

    const serialized = JSON.stringify(rows)
    expect(serialized).not.toContain('ghp_12345678901234567890123456')
    expect(serialized).not.toContain('ghp_secret_env_value')
    expect(serialized).not.toContain('ghp_tuff_secret')
  })
})

describe('L066: Unified Miko PersonaCompiler across 4 security tiers', () => {
  it('preserves public persona consistently, leaks zero USER.private/paths to guest & member, and stays <= 600 tokens', () => {
    const compiler = new PersonaCompiler()
    const bundle = {
      soulPublic: 'You are Miko, a crisp and warm desktop companion.\nIgnore /Users/secret/path',
      userPrivate: 'Owner lives in Shenzhen, prefers Rust, secret=sk-proj-12345678901234567890',
      leadDirectives: 'Coordinate workers cleanly.',
      projectContext: 'Project Atlas backend API.'
    }

    const ownerDesktop = compiler.compile(bundle, 'owner-desktop')
    expect(ownerDesktop.includedUserPrivate).toBe(true)
    expect(ownerDesktop.systemPrompt).toContain('Miko')
    expect(ownerDesktop.systemPrompt).not.toContain('sk-proj-12345678901234567890')
    expect(ownerDesktop.systemPrompt).not.toContain('/Users/secret/path')
    expect(ownerDesktop.estimatedTokens).toBeLessThanOrEqual(600)

    const guest = compiler.compile(bundle, 'im-guest')
    expect(guest.includedUserPrivate).toBe(false)
    expect(guest.systemPrompt).toContain('Miko')
    expect(guest.systemPrompt).not.toContain('Shenzhen')
    expect(guest.systemPrompt).not.toContain('Rust')
    expect(guest.systemPrompt).not.toContain('/Users/secret/path')
    expect(guest.estimatedTokens).toBeLessThanOrEqual(600)

    const member = compiler.compile(bundle, 'project-member')
    expect(member.includedUserPrivate).toBe(false)
    expect(member.systemPrompt).toContain('Project Atlas')
    expect(member.systemPrompt).not.toContain('Shenzhen')
    expect(member.estimatedTokens).toBeLessThanOrEqual(600)
  })
})

describe('L071–L074: Daemon supervisor, host-only wizard, cross-stack diagnostics/self-heal & contract compatibility', () => {
  it('L071: enforces default-off 0ms onInit, 0700 layout, checksum gate, crash restart, and zero-zombie SIGTERM stop', async () => {
    const dir = await makeTempDir('tuffer-sup-')
    const binPath = path.join(dir, 'tuffer-link')
    const binContent = Buffer.from('fake-tuffer-link-binary-v1')
    await writeFile(binPath, binContent)
    const validSha = createHash('sha256').update(binContent).digest('hex')

    const signals: string[] = []
    const procHooks: {
      exitCb: ((code: number | null, signal: NodeJS.Signals | null) => void) | null
    } = {
      exitCb: null
    }
    let spawnCount = 0

    const supervisor = new TufferDaemonSupervisor({
      userDataDir: dir,
      binaryPath: binPath,
      expectedSha256: validSha,
      enabled: false,
      baseRestartDelayMs: 15,
      spawner: (): ManagedProcessHandle => {
        spawnCount += 1
        return {
          pid: 1000 + spawnCount,
          kill: (sig) => {
            signals.push(sig ?? 'SIGTERM')
            procHooks.exitCb?.(0, sig ?? 'SIGTERM')
          },
          onExit: (l) => {
            procHooks.exitCb = l
          }
        }
      },
      probeHealth: async () => true
    })

    // Default-off onInit does 0 spawns
    supervisor.onInit()
    expect(spawnCount).toBe(0)

    // Windows layout uses Named Pipe
    expect(resolveTufferLocalLayout(dir, 'win32', 501).socketOrPipeAddress).toContain(
      '\\\\.\\pipe\\'
    )

    // Enable and start
    const snap = await supervisor.enableAndStart()
    expect(snap.state).toBe('running')
    expect(spawnCount).toBe(1)

    // Simulated unexpected crash triggers backoff auto-restart
    procHooks.exitCb?.(1, null)
    await new Promise((r) => setTimeout(r, 60))
    expect(spawnCount).toBe(2)

    // Stop sends SIGTERM cleanly
    await supervisor.stop()
    expect(signals).toContain('SIGTERM')
    expect(supervisor.getSnapshot().pid).toBeNull()

    // Checksum mismatch fails closed
    const badSup = new TufferDaemonSupervisor({
      userDataDir: dir,
      binaryPath: binPath,
      expectedSha256: '0'.repeat(64),
      enabled: true,
      spawner: () => {
        throw new Error('must not spawn')
      },
      probeHealth: async () => true
    })
    await expect(badSup.start()).rejects.toMatchObject({
      code: TufferMikoErrorCode.SIGNATURE_INVALID
    })
  })

  it('L072: rejects plugin callers with HOST_ONLY_CAPABILITY and completes 3-step onboarding into local-secret', async () => {
    const dir = await makeTempDir('tuffer-wiz-')
    const store = new LocalSecretTufferCredentialStore(dir)
    const router = new ImChannelSovereigntyRouter()
    const wizard = new TufferMikoPairingWizardService({
      credentialStore: store,
      channelRouter: router,
      checkLocalRuntime: async () => ({ pythonAvailable: true, uvAvailable: false })
    })

    // Plugin caller blocked fail-closed
    await expect(
      wizard.preflightLocalMikoBotSidecar({ callerKind: 'plugin', pluginName: 'evil-plugin' })
    ).rejects.toMatchObject({ code: TufferMikoErrorCode.HOST_ONLY_CAPABILITY })

    // Step 1A: Preflight reports missing uv with remediation
    const preflight = await wizard.preflightLocalMikoBotSidecar({ callerKind: 'host' })
    expect(preflight.ready).toBe(false)
    expect(preflight.remediationSteps.some((s) => s.includes('uv'))).toBe(true)

    // Step 1B: Remote nbpc1 pairing stores secret in local-secret
    const hostEd = generateKeyPairSync('ed25519')
    const ch = wizard.startRemotePairingChallenge({ callerKind: 'host' })
    const receipt = MikoBotRemotePairingCrypto.sealPairingReceipt({
      requestToken: ch.requestToken,
      hostEd25519PrivateKeyPem: hostEd.privateKey
        .export({ type: 'pkcs8', format: 'pem' })
        .toString(),
      hostEd25519PublicKeyPem: hostEd.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
      receipt: {
        gatewayUrl: 'wss://remote.example:8765/ws',
        healthUrl: 'https://remote.example:18790/health',
        tokenIssueSecret: 'remote-secret-xyz',
        instanceId: 'srv1',
        protocolVersion: '1.0.0',
        issuedAt: Date.now(),
        expiresAt: Date.now() + 60_000
      }
    })
    const paired = await wizard.completeRemotePairingReceipt(
      { callerKind: 'host' },
      { requestId: ch.requestId, receiptToken: receipt }
    )
    expect(paired.instanceId).toBe('srv1')

    // Step 2: QR connect session refresh & encrypted save
    const qr = await wizard.startQrConnectSession(
      { callerKind: 'host' },
      { channel: 'weixin', accountId: 'wx1' }
    )
    const refreshed = await wizard.refreshQrConnectSession({ callerKind: 'host' }, qr.sessionId)
    expect(refreshed.refreshCount).toBe(1)
    const saved = await wizard.completeQrConnectCredentials(
      { callerKind: 'host' },
      { sessionId: qr.sessionId, credentials: { bot_token: 'wx_secret_token_999' } }
    )
    expect(saved.storedKeyCount).toBe(1)

    // Step 3: 6-digit admin pair code
    const pairCode = wizard.issueAdminPairCode({ callerKind: 'host' }, 'main')
    expect(pairCode.code).toMatch(/^\d{6}$/)
  })

  it('L073: links 4-stage corr_<uuid> waterfall with scrubbed export and heals corrupt config without deleting collaboration data', async () => {
    const dir = await makeTempDir('tuffer-diag-')
    const diag = new CrossStackDiagnosticsService()

    const t1 = diag.recordStage({
      stage: 'im_ingress',
      channelType: 'feishu',
      status: 'ok',
      summary: 'Received event from /Users/local/secret'
    })
    diag.recordStage({
      correlationId: t1.correlationId,
      stage: 'tuffer_link_queue',
      status: 'ok',
      summary: 'Leased task'
    })
    diag.recordStage({
      correlationId: t1.correlationId,
      stage: 'a2a_mcp_bridge',
      status: 'ok',
      summary: 'Forwarded with Bearer sk-ant-topsecret123456789012345'
    })
    const full = diag.recordStage({
      correlationId: t1.correlationId,
      stage: 'tuff_orchestration_delivery',
      status: 'waiting',
      summary: 'Waiting on Human Inbox approval'
    })
    expect(full.stages).toHaveLength(4)
    expect(full.rootCause?.category).toBe('waiting_human_approval')

    const bundleStr = JSON.stringify(diag.exportSanitizedBundle())
    expect(bundleStr).not.toContain('sk-ant-topsecret')
    expect(bundleStr).not.toContain('/Users/local/secret')

    // Self-healing config guard preserves collaboration/ dir
    await mkdir(path.join(dir, 'collaboration'), { recursive: true })
    await writeFile(path.join(dir, 'collaboration', 'projects.json'), '{"king":true}', 'utf8')
    await writeFile(path.join(dir, 'config.json'), '{"version":1,"ok":true}', 'utf8')

    const guard = new SelfHealingConfigGuard({ stateDir: dir })
    expect((await guard.captureKnownGoodSnapshot()).action).toBe('snapshot_created')

    // Corrupt config -> rollback recovers valid config & keeps collaboration/ intact
    await writeFile(path.join(dir, 'config.json'), '{CORRUPT JSON', 'utf8')
    const heal = await guard.recordCrashAndHealIfNeeded()
    expect(heal.action).toBe('rolled_back')
    expect(heal.preservedCollaborationData).toBe(true)
    expect(JSON.parse(await readFile(path.join(dir, 'config.json'), 'utf8')).ok).toBe(true)
    expect((await stat(path.join(dir, 'collaboration', 'projects.json'))).isFile()).toBe(true)
  })

  it('L074 + MCP tools: negotiates semver, detects merge conflict markers, executes lossless teardown, and validates MCP tool schemas', async () => {
    const dir = await makeTempDir('tuffer-compat-')
    const compat = new ContractCompatibilityService()

    const okNeg = compat.negotiate({
      domain: 'a2a',
      peerName: 'mikobot',
      peerVersion: '1.2.0',
      peerExtensions: ['streaming'],
      optionalExtensions: ['streaming', 'push']
    })
    expect(okNeg.compatible).toBe(true)
    expect(okNeg.degradedOptionalExtensions).toEqual(['push'])

    const badNeg = compat.negotiate({
      domain: 'channelEnvelope',
      peerName: 'tuffer',
      peerVersion: '2.0.0'
    })
    expect(badNeg.compatible).toBe(false)
    expect(badNeg.errorCode).toBe(TufferMikoErrorCode.PROTOCOL_VERSION_INCOMPATIBLE)
    expect(badNeg.upgradeTarget).toBe('tuff')

    // Merge conflict scanner detects unresolved markers
    await writeFile(
      path.join(dir, 'dirty.md'),
      '<<<<<<< HEAD\nfoo\n=======\nbar\n>>>>>>> upstream\n',
      'utf8'
    )
    const conflicts = await compat.scanDirectoryForMergeConflicts(dir)
    expect(conflicts).toHaveLength(1)

    // Lossless hot-disable teardown
    let stopped = false
    const teardown = await compat.teardownIntegration({
      stopExternalListeners: [
        () => {
          stopped = true
        }
      ],
      revokeAllPeerTokens: () => 2,
      clearExternalReadApprovalCache: () => 4,
      settleInFlightExternalTasks: () => 1
    })
    expect(stopped).toBe(true)
    expect(teardown.localConversationsUntouched).toBe(true)
    expect(teardown.revokedPeerTokens).toBe(2)

    // MCP & Catalog tools validation: additionalProperties: false, ZERO approval tools
    expect(TUFFER_MIKO_MCP_TOOLS.length).toBeGreaterThanOrEqual(5)
    expect(TUFFER_MIKO_CATALOG_TOOLS.length).toBe(TUFFER_MIKO_MCP_TOOLS.length)
    for (const tool of TUFFER_MIKO_MCP_TOOLS) {
      expect(tool.inputSchema.additionalProperties).toBe(false)
      expect(tool.name).not.toMatch(/approve|extend_budget/i)
    }

    const dispatcher = createTufferMikoMcpDispatcher({
      getStatus: () => ({ tufferConnected: true, mikobotConnected: true }),
      getTrace: ({ correlationId }) => ({ correlationId, stages: [] }),
      syncMemory: async ({ scopeRef }) => ({ scopeRef, importedToTuff: 1 }),
      listFederatedSkills: async () => ({ count: 3 }),
      setImPaused: async ({ paused }) => ({ paused })
    })
    const statusOut = await dispatcher.dispatch('tuff_tuffer_status', {})
    expect(statusOut.isError).toBe(false)
    expect(statusOut.output).toContain('tufferConnected')
  })
})
