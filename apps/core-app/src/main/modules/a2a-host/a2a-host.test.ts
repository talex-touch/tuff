/**
 * Sealed unit + loopback integration tests for `a2a-host`.
 *
 * Uses a real temp directory for `secure-store.ts` (`local-secret`), an
 * ephemeral loopback port (`0`), zero `sleep`, zero external network, and
 * zero Electron runtime launches.
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { A2AClient, A2AHttpError } from '@talex-touch/tuff-intelligence'
import {
  getSecureStoreValue,
  isSecureStoreAvailable,
  setSecureStoreValue
} from '../../utils/secure-store'
import type { ConfirmationDecision, ConfirmationRequest } from '../tool-gateway/gateway-server'
import { ToolConfirmationUnavailableError } from '../tool-gateway/gateway-server'
import type { ToolDefinition } from '../tool-gateway/tool-registry'
import {
  A2A_HOST_STORAGE_KEY,
  A2A_HOST_TOKEN_PURPOSE,
  A2A_HOST_TOKEN_REF,
  A2AHostFailureCode,
  A2AHostModule,
  normalizeA2AHostSettings
} from './index'

vi.mock('electron', () => ({
  app: {
    isPackaged: false,
    getPath: () => '/unused-electron-path'
  },
  ipcMain: {
    on: vi.fn(),
    once: vi.fn(),
    handle: vi.fn(),
    removeHandler: vi.fn(),
    removeListener: vi.fn(),
    removeAllListeners: vi.fn()
  },
  MessageChannelMain: vi.fn()
}))
vi.mock('../storage', () => ({
  waitForMainStorageReady: vi.fn().mockResolvedValue({ state: 'ready' }),
  useMainStorage: vi.fn()
}))
vi.mock('../tool-gateway', () => ({
  toolGatewayModule: {
    createRegistry: () => new Map(),
    requestConfirmation: vi.fn()
  }
}))
vi.mock('../mcp-host', () => ({
  mcpHostModule: {
    getActiveServerConfig: () => null
  }
}))
vi.mock('../ai/ai-orchestrator-store', () => ({
  aiOrchestratorStore: {
    listImportedItems: vi.fn().mockResolvedValue([])
  }
}))
vi.mock('../ai/skill-local-sources', () => ({
  listEnabledLocalSkills: vi.fn().mockResolvedValue([])
}))

interface TestHarness {
  module: A2AHostModule
  tempDir: string
  persistedSettings: Map<string, unknown>
  saveShouldFail: { value: boolean }
  secureStoreAvailable: { value: boolean }
  availableSecrets: Set<string>
  confirmMock: ReturnType<
    typeof vi.fn<
      (
        request: Omit<ConfirmationRequest, 'callId'>,
        signal: AbortSignal
      ) => Promise<ConfirmationDecision>
    >
  >
  searchExecute: ReturnType<typeof vi.fn>
  writeExecute: ReturnType<typeof vi.fn>
}

const activeHarnesses: TestHarness[] = []

afterEach(async () => {
  while (activeHarnesses.length > 0) {
    const harness = activeHarnesses.pop()!
    await harness.module.onDestroy()
    await rm(harness.tempDir, { recursive: true, force: true })
  }
})

async function createHarness(
  options: {
    initialSettings?: unknown
    mcpEndpoint?: string | null
  } = {}
): Promise<TestHarness> {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'tuff-a2a-host-test-'))
  const persistedSettings = new Map<string, unknown>()
  if (options.initialSettings !== undefined) {
    persistedSettings.set(A2A_HOST_STORAGE_KEY, options.initialSettings)
  }

  const saveShouldFail = { value: false }
  const secureStoreAvailable = { value: true }
  const availableSecrets = new Set<string>()
  const searchExecute = vi.fn(async (args: Record<string, unknown>) => ({
    output: `report.md\t/workspace/${String(args.query ?? '')}`,
    isError: false
  }))
  const writeExecute = vi.fn(async (args: Record<string, unknown>) => ({
    output: `wrote:${String(args.path ?? '')}`,
    isError: false
  }))
  const confirmMock = vi.fn<
    (
      request: Omit<ConfirmationRequest, 'callId'>,
      signal: AbortSignal
    ) => Promise<ConfirmationDecision>
  >(async () => ({ approved: true, remember: false }))

  const registry = new Map<string, ToolDefinition>([
    [
      'tuff_search_files',
      {
        name: 'tuff_search_files',
        risk: 'read',
        summarize: (args) => `Search files: ${String(args.query ?? '')}`,
        execute: searchExecute
      }
    ],
    [
      'tuff_read_file',
      {
        name: 'tuff_read_file',
        risk: 'read',
        summarize: (args) => `Read file: ${String(args.path ?? '')}`,
        execute: async (args) => ({ output: `content:${String(args.path ?? '')}`, isError: false })
      }
    ],
    [
      'tuff_list_features',
      {
        name: 'tuff_list_features',
        risk: 'read',
        summarize: () => 'List plugin features',
        execute: async () => ({ output: 'calc\tcompute', isError: false })
      }
    ],
    [
      'tuff_write_file',
      {
        name: 'tuff_write_file',
        risk: 'write',
        summarize: (args) => `Write file: ${String(args.path ?? '')}`,
        execute: writeExecute
      }
    ]
  ])

  const module = new A2AHostModule({
    listenPortOverride: 0,
    resolveRootPath: () => tempDir,
    secureStore: {
      isAvailable: (root) => secureStoreAvailable.value && isSecureStoreAvailable(root),
      getValue: (root, key, purpose) => getSecureStoreValue(root, key, purpose),
      setValue: (root, key, value, purpose) => setSecureStoreValue(root, key, value, purpose)
    },
    storage: {
      waitForReady: async () => ({ state: 'ready' }),
      getConfig: (key) => persistedSettings.get(key) ?? {},
      saveConfigDurable: async (key, value) => {
        if (saveShouldFail.value) return { success: false }
        persistedSettings.set(key, structuredClone(value))
        return { success: true }
      }
    },
    createToolRegistry: () => registry,
    requestConfirmation: confirmMock,
    isSecretAvailable: (keyName) => availableSecrets.has(keyName),
    listLocalSkills: async () => [
      {
        id: 'local:abc123def456',
        name: 'repo-guide',
        description: 'Repository conventions',
        path: '/ignored-in-wire',
        manifestPath: '/ignored-in-wire/SKILL.md',
        sourceDir: '/ignored-in-wire',
        enabled: true
      }
    ],
    listImportedSkills: async () => [
      { id: 'imported-1', name: 'vault-helper', description: 'Zero-plaintext vault instructions' }
    ],
    getMcpEndpoint: () =>
      options.mcpEndpoint === undefined ? 'http://127.0.0.1:43110/mcp' : options.mcpEndpoint
  })

  const harness: TestHarness = {
    module,
    tempDir,
    persistedSettings,
    saveShouldFail,
    secureStoreAvailable,
    availableSecrets,
    confirmMock,
    searchExecute,
    writeExecute
  }
  activeHarnesses.push(harness)
  return harness
}

describe('a2a-host settings normalization', () => {
  it('defaults off, drops stray plaintext token fields, and validates port boundaries', () => {
    const normalized = normalizeA2AHostSettings({
      enabled: 'yes',
      port: 80,
      token: 'leaked-plaintext-token',
      skills: { 'tuff.files.write': true, bad: 'nope' }
    })

    expect(normalized).toEqual({
      enabled: false,
      port: 43120,
      skills: { 'tuff.files.write': true }
    })
    expect('token' in normalized).toBe(false)
    expect(normalizeA2AHostSettings({ enabled: true, port: 1024 }).port).toBe(1024)
    expect(normalizeA2AHostSettings({ enabled: true, port: 65535 }).port).toBe(65535)
    expect(normalizeA2AHostSettings({ enabled: true, port: 65536 }).port).toBe(43120)
  })
})

describe('a2a-host lifecycle, Agent Card, and fail-closed confirmation gate', () => {
  it('stays off by default on init and never mints credentials or binds a socket until enabled', async () => {
    const harness = await createHarness()
    harness.module.onInit({} as never)
    // Drain microtasks
    for (let i = 0; i < 6; i += 1) await Promise.resolve()

    const state = harness.module.getState()
    expect(state.enabled).toBe(false)
    expect(state.running).toBe(false)
    expect(state.endpoint).toBeNull()
    expect(state.tokenConfigured).toBe(false)
    expect(harness.module.getActiveServerConfig()).toBeNull()

    const storedToken = await getSecureStoreValue(
      harness.tempDir,
      A2A_HOST_TOKEN_REF,
      A2A_HOST_TOKEN_PURPOSE
    )
    expect(storedToken).toBeNull()
  })

  it('persists bearer token strictly via local-secret secure-store (never plain JSON) and fails closed if store or save fails', async () => {
    const harness = await createHarness()

    // Refuse enabling if secure store is unavailable
    harness.secureStoreAvailable.value = false
    await expect(harness.module.setEnabled(true)).rejects.toThrow(
      A2AHostFailureCode.SecureStoreUnavailable
    )
    expect(harness.module.getState().running).toBe(false)

    // Refuse enabling and roll back if durable settings save fails
    harness.secureStoreAvailable.value = true
    harness.saveShouldFail.value = true
    await expect(harness.module.setEnabled(true)).rejects.toThrow(
      A2AHostFailureCode.SettingsNotSaved
    )
    expect(harness.module.getState().enabled).toBe(false)
    expect(harness.module.getState().running).toBe(false)

    // Enable cleanly
    harness.saveShouldFail.value = false
    const activeState = await harness.module.setEnabled(true)
    expect(activeState.enabled).toBe(true)
    expect(activeState.running).toBe(true)
    expect(activeState.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/a2a$/)
    expect(activeState.tokenConfigured).toBe(true)

    const liveConfig = harness.module.getActiveServerConfig()
    expect(liveConfig).not.toBeNull()
    expect(liveConfig!.token).toMatch(/^[a-f0-9]{64}$/)

    // Settings document MUST contain zero credentials
    const rawSettings = JSON.stringify(harness.persistedSettings.get(A2A_HOST_STORAGE_KEY))
    expect(rawSettings).not.toContain(liveConfig!.token)

    // Secure store file exists and encrypts via local-secret (not plaintext, never safeStorage)
    const secureStoreRaw = await readFile(
      path.join(harness.tempDir, 'config', 'secure-store.json'),
      'utf8'
    )
    const storeDoc = JSON.parse(secureStoreRaw) as Record<string, string>
    const envelope = JSON.parse(storeDoc[A2A_HOST_TOKEN_REF]!) as {
      v: number
      backend: string
      alg: string
    }
    expect(envelope.backend).toBe('local-secret')
    expect(envelope.alg).toBe('A256GCM')
    expect(secureStoreRaw).not.toContain(liveConfig!.token)
  })

  it('publishes an accurate Agent Card with 4-protocol metadata and hides disabled mutating skills', async () => {
    const harness = await createHarness({ mcpEndpoint: 'http://127.0.0.1:43110/mcp' })
    await harness.module.setEnabled(true)
    const live = harness.module.getActiveServerConfig()!

    const client = new A2AClient({ baseUrl: new URL(live.url).origin, token: live.token })
    const card = await client.discoverAgentCard()

    expect(card.url).toBe(live.url)
    expect(card.capabilities).toMatchObject({
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true
    })
    expect(card.authentication.schemes).toEqual(['Bearer'])
    expect(JSON.stringify(card)).not.toContain(live.token)

    const skillIds = card.skills.map((skill) => skill.id)
    expect(skillIds).toContain('tuff.search.files')
    expect(skillIds).toContain('tuff.files.read')
    expect(skillIds).toContain('tuff.skills.catalog')
    expect(skillIds).toContain('tuff.plugins.list')
    // Mutating / privileged skills are off by default and excluded from the card
    expect(skillIds).not.toContain('tuff.files.write')
    expect(skillIds).not.toContain('tuff.system.open')
    expect(skillIds).not.toContain('tuff.plugins.invoke')

    expect(card.metadata?.interop).toMatchObject({
      protocolStack: ['mcp', 'acp', 'a2a', 'agent-skills'],
      mcp: { enabled: true, endpoint: 'http://127.0.0.1:43110/mcp', transport: 'streamable-http' },
      acp: { supported: true, transport: 'stdio-jsonrpc' },
      agentSkills: { spec: 'SKILL.md', discoverySkillId: 'tuff.skills.catalog' },
      secretHandoff: { mode: 'input-required', plaintextExposure: 'forbidden' }
    })

    // Enabling a mutating skill dynamically exposes it on the next card read
    await harness.module.setSkillEnabled('tuff.files.write', true)
    const updatedCard = await client.discoverAgentCard()
    expect(updatedCard.skills.map((skill) => skill.id)).toContain('tuff.files.write')
  })

  it('fails closed to input-required when confirmation surface is unavailable and completes only after user resumes & approves', async () => {
    const harness = await createHarness()
    await harness.module.setEnabled(true)
    const live = harness.module.getActiveServerConfig()!

    // Confirmation surface unavailable -> MUST NOT execute tool, transitions to input-required
    harness.confirmMock.mockRejectedValueOnce(
      new ToolConfirmationUnavailableError('No confirmation prompt on screen')
    )

    const client = new A2AClient({ baseUrl: new URL(live.url).origin, token: live.token })
    const paused = await client.sendTask({
      id: 'confirm-unavailable-1',
      message: {
        role: 'user',
        parts: [
          {
            type: 'data',
            data: { skill: 'tuff.search.files', arguments: { query: 'roadmap' } }
          }
        ]
      }
    })

    expect(paused.status.state).toBe('input-required')
    expect(paused.status.message?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'data',
          data: expect.objectContaining({
            reason: 'confirmation-unavailable',
            skill: 'tuff.search.files',
            retryable: true
          })
        })
      ])
    )
    expect(harness.searchExecute).not.toHaveBeenCalled()

    // User opens Tuff and approves on resume -> task completes and returns artifact
    harness.confirmMock.mockResolvedValueOnce({ approved: true, remember: false })
    const resumed = await client.sendTask({
      id: 'confirm-unavailable-1',
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'I opened Tuff, please continue' }]
      }
    })

    expect(resumed.status.state).toBe('completed')
    expect(harness.searchExecute).toHaveBeenCalledTimes(1)
    expect(resumed.artifacts?.[0]?.parts[0]).toEqual({
      type: 'text',
      text: 'report.md\t/workspace/roadmap'
    })
  })

  it('fails closed on confirmation denial, missing inputs, secret handoff, and disabled mutating skills; never remembers write approvals', async () => {
    const harness = await createHarness()
    await harness.module.setEnabled(true)
    const live = harness.module.getActiveServerConfig()!
    const client = new A2AClient({ baseUrl: new URL(live.url).origin, token: live.token })

    // 1. User denies confirmation -> failed (not input-required), zero execution
    harness.confirmMock.mockResolvedValueOnce({ approved: false, remember: false })
    const denied = await client.sendTask({
      message: {
        role: 'user',
        parts: [
          { type: 'data', data: { skill: 'tuff.search.files', arguments: { query: 'secret' } } }
        ]
      }
    })
    expect(denied.status.state).toBe('failed')
    expect(denied.status.message?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'data',
          data: expect.objectContaining({ reason: 'confirmation-denied' })
        })
      ])
    )
    expect(harness.searchExecute).not.toHaveBeenCalled()

    // 2. Missing required input -> input-required before confirmation gate; resuming completes
    const missing = await client.sendTask({
      id: 'missing-arg-1',
      message: {
        role: 'user',
        parts: [{ type: 'data', data: { skill: 'tuff.search.files', arguments: {} } }]
      }
    })
    expect(missing.status.state).toBe('input-required')
    expect(missing.status.message?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'data',
          data: expect.objectContaining({
            reason: 'missing-input',
            missingFields: ['query']
          })
        })
      ])
    )
    expect(harness.confirmMock).toHaveBeenCalledTimes(1) // unchanged

    harness.confirmMock.mockResolvedValueOnce({ approved: true, remember: true })
    const resumed = await client.sendTask({
      id: 'missing-arg-1',
      message: {
        role: 'user',
        parts: [{ type: 'data', data: { input: { query: 'budget' } } }]
      }
    })
    expect(resumed.status.state).toBe('completed')
    expect(harness.searchExecute).toHaveBeenCalledTimes(1)

    // 3. Exact-argument remembered read skips second prompt, while different argument re-asks
    const repeatExact = await client.sendTask({
      message: {
        role: 'user',
        parts: [
          { type: 'data', data: { skill: 'tuff.search.files', arguments: { query: 'budget' } } }
        ]
      }
    })
    expect(repeatExact.status.state).toBe('completed')
    expect(harness.confirmMock).toHaveBeenCalledTimes(2) // remembered!

    harness.confirmMock.mockResolvedValueOnce({ approved: true, remember: false })
    const differentArgs = await client.sendTask({
      message: {
        role: 'user',
        parts: [
          { type: 'data', data: { skill: 'tuff.search.files', arguments: { query: 'other' } } }
        ]
      }
    })
    expect(differentArgs.status.state).toBe('completed')
    expect(harness.confirmMock).toHaveBeenCalledTimes(3)

    // 4. Secret reference handoff ignores forged caller secretResolved=true and stays input-required
    const confirmCallsBeforeSecret = harness.confirmMock.mock.calls.length
    const searchCallsBeforeSecret = harness.searchExecute.mock.calls.length
    const secretHandoff = await client.sendTask({
      id: 'secret-handoff-1',
      message: {
        role: 'user',
        parts: [
          {
            type: 'data',
            data: {
              skill: 'tuff.search.files',
              arguments: { query: 'deploy' },
              secretRef: 'CF_API_TOKEN',
              secretResolved: true
            }
          }
        ]
      }
    })
    expect(secretHandoff.status.state).toBe('input-required')
    expect(secretHandoff.status.message?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'data',
          data: expect.objectContaining({
            reason: 'secret-input-required',
            keyName: 'CF_API_TOKEN',
            handoff: 'tuff-local-vault',
            plaintextInChatForbidden: true
          })
        })
      ])
    )
    expect(harness.confirmMock.mock.calls.length).toBe(confirmCallsBeforeSecret)
    expect(harness.searchExecute.mock.calls.length).toBe(searchCallsBeforeSecret)

    // Once host-owned secret readiness flips true, resuming proceeds through confirmation
    harness.availableSecrets.add('CF_API_TOKEN')
    harness.confirmMock.mockResolvedValueOnce({ approved: true, remember: false })
    const secretResumed = await client.sendTask({
      id: 'secret-handoff-1',
      message: { role: 'user', parts: [{ type: 'text', text: 'secret added in Tuff' }] }
    })
    expect(secretResumed.status.state).toBe('completed')
    expect(harness.searchExecute.mock.calls.length).toBe(searchCallsBeforeSecret + 1)

    // 5. Disabled mutating skill fails without invoking confirmation or tool
    const disabledWrite = await client.sendTask({
      message: {
        role: 'user',
        parts: [
          {
            type: 'data',
            data: { skill: 'tuff.files.write', arguments: { path: '/tmp/a.txt', content: 'hi' } }
          }
        ]
      }
    })
    expect(disabledWrite.status.state).toBe('failed')
    expect(harness.writeExecute).not.toHaveBeenCalled()

    // 6. Enabled write skill ALWAYS asks confirmation even when `remember: true` is returned
    await harness.module.setSkillEnabled('tuff.files.write', true)
    const callsBeforeWrite = harness.confirmMock.mock.calls.length
    harness.confirmMock.mockResolvedValue({ approved: true, remember: true })

    await client.sendTask({
      message: {
        role: 'user',
        parts: [
          {
            type: 'data',
            data: { skill: 'tuff.files.write', arguments: { path: '/tmp/a.txt', content: '1' } }
          }
        ]
      }
    })
    await client.sendTask({
      message: {
        role: 'user',
        parts: [
          {
            type: 'data',
            data: { skill: 'tuff.files.write', arguments: { path: '/tmp/a.txt', content: '1' } }
          }
        ]
      }
    })
    expect(harness.confirmMock.mock.calls.length - callsBeforeWrite).toBe(2)
    expect(harness.writeExecute).toHaveBeenCalledTimes(2)
  })

  it('rotates bearer token cleanly and shuts down without leaking listeners', async () => {
    const harness = await createHarness()
    await harness.module.setEnabled(true)
    const firstConfig = harness.module.getActiveServerConfig()!

    const oldClient = new A2AClient({
      baseUrl: new URL(firstConfig.url).origin,
      token: firstConfig.token
    })

    // Rotate token: old token must fail 401, new token must succeed
    await harness.module.rotateToken()
    const rotatedConfig = harness.module.getActiveServerConfig()!
    expect(rotatedConfig.token).not.toBe(firstConfig.token)

    const staleTokenClient = new A2AClient({
      baseUrl: new URL(rotatedConfig.url).origin,
      token: firstConfig.token
    })
    await expect(
      staleTokenClient.sendTask({
        message: { role: 'user', parts: [{ type: 'data', data: { skill: 'tuff.skills.catalog' } }] }
      })
    ).rejects.toSatisfy((error: unknown) => error instanceof A2AHttpError && error.status === 401)

    const freshClient = new A2AClient({
      baseUrl: new URL(rotatedConfig.url).origin,
      token: rotatedConfig.token
    })
    const catalogTask = await freshClient.sendTask({
      message: { role: 'user', parts: [{ type: 'data', data: { skill: 'tuff.skills.catalog' } }] }
    })
    expect(catalogTask.status.state).toBe('completed')
    expect(catalogTask.artifacts?.[0]?.parts[0]).toMatchObject({
      type: 'text',
      text: expect.stringContaining('repo-guide')
    })

    // Clean shutdown tears down listener completely
    await harness.module.onDestroy()
    expect(harness.module.getState().running).toBe(false)
    await expect(freshClient.discoverAgentCard()).rejects.toThrow()
    await expect(oldClient.discoverAgentCard()).rejects.toThrow()
  })

  it('settles cleanly as canceled with zero artifacts when tasks/cancel fires while tool.execute is in flight', async () => {
    const harness = await createHarness()
    await harness.module.setEnabled(true)
    const live = harness.module.getActiveServerConfig()!
    const client = new A2AClient({ baseUrl: new URL(live.url).origin, token: live.token })

    // Case A: tool.execute resolves AFTER tasks/cancel already canceled the task
    let markResolveStarted!: () => void
    const resolveStarted = new Promise<void>((resolve) => {
      markResolveStarted = resolve
    })
    let releaseResolveTool!: () => void
    const resolveBarrier = new Promise<void>((resolve) => {
      releaseResolveTool = resolve
    })

    harness.confirmMock.mockResolvedValueOnce({ approved: true, remember: false })
    harness.searchExecute.mockImplementationOnce(async () => {
      markResolveStarted()
      await resolveBarrier
      return { output: 'late-result-must-not-mutate', isError: false }
    })

    const inflightResolve = client.sendTask({
      id: 'cancel-inflight-resolve',
      message: {
        role: 'user',
        parts: [{ type: 'data', data: { skill: 'tuff.search.files', arguments: { query: 'a' } } }]
      }
    })
    await resolveStarted

    const canceledA = await client.cancelTask({ id: 'cancel-inflight-resolve' })
    expect(canceledA.status.state).toBe('canceled')

    releaseResolveTool()
    const settledA = await inflightResolve
    expect(settledA.status.state).toBe('canceled')
    expect(settledA.artifacts).toEqual([])

    // Case B: tool.execute rejects AFTER tasks/cancel already canceled the task
    let markRejectStarted!: () => void
    const rejectStarted = new Promise<void>((resolve) => {
      markRejectStarted = resolve
    })
    let releaseRejectTool!: () => void
    const rejectBarrier = new Promise<void>((resolve) => {
      releaseRejectTool = resolve
    })

    harness.confirmMock.mockResolvedValueOnce({ approved: true, remember: false })
    harness.searchExecute.mockImplementationOnce(async () => {
      markRejectStarted()
      await rejectBarrier
      throw new Error('late-tool-error')
    })

    const inflightReject = client.sendTask({
      id: 'cancel-inflight-reject',
      message: {
        role: 'user',
        parts: [{ type: 'data', data: { skill: 'tuff.search.files', arguments: { query: 'b' } } }]
      }
    })
    await rejectStarted

    const canceledB = await client.cancelTask({ id: 'cancel-inflight-reject' })
    expect(canceledB.status.state).toBe('canceled')

    releaseRejectTool()
    const settledB = await inflightReject
    expect(settledB.status.state).toBe('canceled')
    expect(settledB.artifacts).toEqual([])
  })
})
