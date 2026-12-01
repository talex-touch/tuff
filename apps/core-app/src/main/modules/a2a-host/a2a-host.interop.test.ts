/**
 * End-to-end sealed loopback interop tests:
 *   Typed A2aHostSdk -> A2AHostModule (host-only transport + local-secret store)
 *   <-> Real loopback HTTP/SSE server (port 0) <-> Real `@talex-touch/tuff-intelligence` A2AClient.
 *
 * Strictly sealed: dynamic loopback port 0, isolated mkdtemp directory,
 * zero `sleep`, zero external network, zero Electron runtime launches.
 */

import type { A2AStreamEvent } from '@talex-touch/tuff-intelligence'
import type { HandlerContext } from '@talex-touch/utils/transport/main'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { A2AClient, A2AHttpError } from '@talex-touch/tuff-intelligence'
import { A2aHostEvents, createA2aHostSdk } from '@talex-touch/utils/transport/sdk/domains/a2a-host'
import { afterEach, describe, expect, it, vi } from 'vitest'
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
  A2A_HOST_TOKEN_REF,
  A2AHostModule,
  type A2AHostTransport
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

type RegisteredHandler = (payload: unknown, context: HandlerContext) => Promise<unknown>

interface InteropHarness {
  module: A2AHostModule
  tempDir: string
  handlers: Map<string, RegisteredHandler>
  persistedSettings: Map<string, unknown>
  confirmMock: ReturnType<
    typeof vi.fn<
      (
        request: Omit<ConfirmationRequest, 'callId'>,
        signal: AbortSignal
      ) => Promise<ConfirmationDecision>
    >
  >
  searchExecute: ReturnType<typeof vi.fn>
  sdk: ReturnType<typeof createA2aHostSdk>
  invokeRaw: (
    event: { toEventName: () => string },
    payload: unknown,
    context?: HandlerContext
  ) => Promise<unknown>
}

const harnesses: InteropHarness[] = []

afterEach(async () => {
  while (harnesses.length > 0) {
    const harness = harnesses.pop()!
    await harness.module.onDestroy()
    await rm(harness.tempDir, { recursive: true, force: true })
  }
})

async function createInteropHarness(): Promise<InteropHarness> {
  const tempDir = await mkdtemp(path.join(tmpdir(), 'tuff-a2a-interop-'))
  const persistedSettings = new Map<string, unknown>()
  const handlers = new Map<string, RegisteredHandler>()

  const transport: A2AHostTransport = {
    on(event: unknown, handler: (payload: never, context: never) => unknown) {
      const name = (event as { toEventName: () => string }).toEventName()
      handlers.set(name, handler as unknown as RegisteredHandler)
      return () => {
        handlers.delete(name)
      }
    }
  }

  const searchExecute = vi.fn(async (args: Record<string, unknown>) => ({
    output: `spec.md\t/workspace/${String(args.query ?? '')}`,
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
      'tuff_write_file',
      {
        name: 'tuff_write_file',
        risk: 'write',
        summarize: (args) => `Write file: ${String(args.path ?? '')}`,
        execute: async (args) => ({ output: `wrote:${String(args.path ?? '')}`, isError: false })
      }
    ]
  ])

  const module = new A2AHostModule({
    listenPortOverride: 0,
    transport,
    resolveRootPath: () => tempDir,
    secureStore: {
      isAvailable: (root) => isSecureStoreAvailable(root),
      getValue: (root, key, purpose) => getSecureStoreValue(root, key, purpose),
      setValue: (root, key, value, purpose) => setSecureStoreValue(root, key, value, purpose)
    },
    storage: {
      waitForReady: async () => ({ state: 'ready' }),
      getConfig: (key) => persistedSettings.get(key) ?? {},
      saveConfigDurable: async (key, value) => {
        persistedSettings.set(key, structuredClone(value))
        return { success: true }
      }
    },
    createToolRegistry: () => registry,
    requestConfirmation: confirmMock,
    getMcpEndpoint: () => 'http://127.0.0.1:43110/mcp'
  })

  const invokeRaw = async (
    event: { toEventName: () => string },
    payload: unknown,
    context: HandlerContext = {} as HandlerContext
  ): Promise<unknown> => {
    const handler = handlers.get(event.toEventName())
    if (!handler) {
      throw new Error(`No handler registered for ${event.toEventName()}`)
    }
    return await handler(payload, context)
  }

  const sdk = createA2aHostSdk({
    send: (event: unknown, payload?: unknown) =>
      invokeRaw(event as { toEventName: () => string }, payload) as never
  })

  const harness: InteropHarness = {
    module,
    tempDir,
    handlers,
    persistedSettings,
    confirmMock,
    searchExecute,
    sdk,
    invokeRaw
  }
  harnesses.push(harness)
  return harness
}

describe('a2a-host typed transport & host-only guard', () => {
  it('initializes non-blocking off by default, enforces assertHostOwned for every event, and keeps token out of plain JSON', async () => {
    const harness = await createInteropHarness()

    // Non-blocking startup: onInit returns synchronously (not a Promise).
    const initReturn = harness.module.onInit({} as never)
    expect(initReturn).toBeUndefined()
    expect(harness.handlers.size).toBe(5)

    // Initial state via typed SDK: off by default, no listener, no token minted.
    const initial = await harness.sdk.getState()
    expect(initial.enabled).toBe(false)
    expect(initial.running).toBe(false)
    expect(initial.endpoint).toBeNull()
    expect(initial.agentCardUrl).toBeNull()
    expect(initial.token).toBe('')
    expect(initial.tokenConfigured).toBe(false)

    // Every single transport event MUST reject plugin callers via assertHostOwned.
    const pluginCtx = { plugin: { name: 'untrusted-plugin' } } as unknown as HandlerContext
    await expect(harness.invokeRaw(A2aHostEvents.getState, undefined, pluginCtx)).rejects.toThrow(
      /cannot drive the local A2A host/
    )
    await expect(
      harness.invokeRaw(A2aHostEvents.setEnabled, { enabled: true }, pluginCtx)
    ).rejects.toThrow(/cannot drive the local A2A host/)
    await expect(
      harness.invokeRaw(
        A2aHostEvents.setSkillEnabled,
        { skillId: 'tuff.files.write', enabled: true },
        pluginCtx
      )
    ).rejects.toThrow(/cannot drive the local A2A host/)
    await expect(
      harness.invokeRaw(A2aHostEvents.setPort, { port: 44120 }, pluginCtx)
    ).rejects.toThrow(/cannot drive the local A2A host/)
    await expect(
      harness.invokeRaw(A2aHostEvents.rotateToken, undefined, pluginCtx)
    ).rejects.toThrow(/cannot drive the local A2A host/)

    // Plugin calls left state untouched.
    expect((await harness.sdk.getState()).running).toBe(false)

    // Host enables via typed SDK -> token persisted ONLY in local-secret encrypted secure-store.
    const enabled = await harness.sdk.setEnabled(true)
    expect(enabled.enabled).toBe(true)
    expect(enabled.running).toBe(true)
    expect(enabled.endpoint).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/a2a$/)
    expect(enabled.agentCardUrl).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/\.well-known\/agent-card\.json$/
    )
    expect(enabled.token).toMatch(/^[a-f0-9]{64}$/)
    expect(enabled.tokenConfigured).toBe(true)

    const plainSettingsJson = JSON.stringify(harness.persistedSettings.get(A2A_HOST_STORAGE_KEY))
    expect(plainSettingsJson).not.toContain(enabled.token)

    const secureStoreRaw = await readFile(
      path.join(harness.tempDir, 'config', 'secure-store.json'),
      'utf8'
    )
    const envelope = JSON.parse(
      (JSON.parse(secureStoreRaw) as Record<string, string>)[A2A_HOST_TOKEN_REF]!
    ) as { backend: string; alg: string }
    expect(envelope.backend).toBe('local-secret')
    expect(envelope.alg).toBe('A256GCM')
    expect(secureStoreRaw).not.toContain(enabled.token)

    // Destroying the module disposes all registered transport handlers cleanly.
    await harness.module.onDestroy()
    expect(harness.handlers.size).toBe(0)
  })
})

describe('a2a-host live loopback A2AClient interop', () => {
  it('completes Agent Card discovery -> tasks/send & SSE tasks/sendSubscribe -> input-required pause -> approval resume -> completed artifact', async () => {
    const harness = await createInteropHarness()
    harness.module.onInit({} as never)

    const live = await harness.sdk.setEnabled(true)
    expect(live.endpoint).not.toBeNull()
    expect(live.agentCardUrl).not.toBeNull()

    const client = new A2AClient({
      baseUrl: new URL(live.endpoint!).origin,
      token: live.token
    })

    // 1. Live Agent Card discovery over /.well-known/agent-card.json (zero credential leakage).
    const card = await client.discoverAgentCard()
    expect(card.url).toBe(live.endpoint)
    expect(card.capabilities.streaming).toBe(true)
    expect(card.authentication.schemes).toEqual(['Bearer'])
    expect(card.metadata?.interop).toMatchObject({
      protocolStack: ['mcp', 'acp', 'a2a', 'agent-skills'],
      mcp: { enabled: true, endpoint: 'http://127.0.0.1:43110/mcp' },
      secretHandoff: { mode: 'input-required', plaintextExposure: 'forbidden' }
    })
    expect(JSON.stringify(card)).not.toContain(live.token)

    // 2. Unary tasks/send: confirmation surface unavailable -> input-required -> resume after approval -> completed artifact.
    harness.confirmMock.mockRejectedValueOnce(
      new ToolConfirmationUnavailableError('No confirmation window mounted')
    )
    const unaryPaused = await client.sendTask({
      id: 'interop-unary-1',
      message: {
        role: 'user',
        parts: [
          {
            type: 'data',
            data: { skill: 'tuff.search.files', arguments: { query: 'architecture' } }
          }
        ]
      }
    })
    expect(unaryPaused.status.state).toBe('input-required')
    expect(harness.searchExecute).not.toHaveBeenCalled()

    harness.confirmMock.mockResolvedValueOnce({ approved: true, remember: false })
    const unaryCompleted = await client.sendTask({
      id: 'interop-unary-1',
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'Approved in Tuff, please continue' }]
      }
    })
    expect(unaryCompleted.status.state).toBe('completed')
    expect(unaryCompleted.artifacts).toHaveLength(1)
    expect(unaryCompleted.artifacts?.[0]?.parts[0]).toEqual({
      type: 'text',
      text: 'spec.md\t/workspace/architecture'
    })
    expect(harness.searchExecute).toHaveBeenCalledTimes(1)

    // 3. Streaming SSE tasks/sendSubscribe: input-required pause -> resume after approval -> artifact + completed.
    harness.confirmMock.mockRejectedValueOnce(
      new ToolConfirmationUnavailableError('Confirmation dialog closed')
    )
    const pausedEvents: A2AStreamEvent[] = []
    for await (const event of client.sendTaskSubscribe({
      id: 'interop-sse-1',
      message: {
        role: 'user',
        parts: [
          {
            type: 'data',
            data: { skill: 'tuff.search.files', arguments: { query: 'release-notes' } }
          }
        ]
      }
    })) {
      pausedEvents.push(event)
    }

    expect(pausedEvents.map((e) => (e.kind === 'status-update' ? e.status.state : e.kind))).toEqual(
      ['working', 'input-required']
    )
    const lastPaused = pausedEvents[pausedEvents.length - 1]
    expect(lastPaused?.kind).toBe('status-update')
    if (lastPaused?.kind === 'status-update') {
      expect(lastPaused.final).toBe(true)
      expect(lastPaused.status.message?.parts).toEqual(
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
    }
    expect(harness.searchExecute).toHaveBeenCalledTimes(1) // still not executed

    // Resume the SSE task after user opens Tuff and approves.
    harness.confirmMock.mockResolvedValueOnce({ approved: true, remember: false })
    const resumedEvents: A2AStreamEvent[] = []
    for await (const event of client.sendTaskSubscribe({
      id: 'interop-sse-1',
      message: {
        role: 'user',
        parts: [{ type: 'text', text: 'Resuming after approval' }]
      }
    })) {
      resumedEvents.push(event)
    }

    expect(
      resumedEvents.map((e) => (e.kind === 'status-update' ? e.status.state : e.kind))
    ).toEqual(['working', 'artifact-update', 'completed'])
    const artifactEvent = resumedEvents.find((e) => e.kind === 'artifact-update')
    expect(artifactEvent?.kind).toBe('artifact-update')
    if (artifactEvent?.kind === 'artifact-update') {
      expect(artifactEvent.artifact.parts[0]).toEqual({
        type: 'text',
        text: 'spec.md\t/workspace/release-notes'
      })
    }
    expect(harness.searchExecute).toHaveBeenCalledTimes(2)

    // Persisted task read via tasks/get reflects completed state and final artifact.
    const fetched = await client.getTask({ id: 'interop-sse-1' })
    expect(fetched.status.state).toBe('completed')
    expect(fetched.artifacts?.[0]?.parts[0]).toEqual({
      type: 'text',
      text: 'spec.md\t/workspace/release-notes'
    })
  })

  it('rejects missing/wrong Bearer tokens with 401 and fails closed on denied confirmation across unary and SSE', async () => {
    const harness = await createInteropHarness()
    harness.module.onInit({} as never)

    const live = await harness.sdk.setEnabled(true)
    const origin = new URL(live.endpoint!).origin

    const payload = {
      message: {
        role: 'user' as const,
        parts: [
          {
            type: 'data' as const,
            data: { skill: 'tuff.search.files', arguments: { query: 'private' } }
          }
        ]
      }
    }

    // 1. Missing Bearer token -> 401 on unary and SSE.
    const noAuthClient = new A2AClient({ baseUrl: origin })
    await expect(noAuthClient.sendTask(payload)).rejects.toSatisfy(
      (err: unknown) => err instanceof A2AHttpError && err.status === 401
    )
    await expect(
      (async () => {
        for await (const _event of noAuthClient.sendTaskSubscribe(payload)) {
          // unreachable
        }
      })()
    ).rejects.toSatisfy((err: unknown) => err instanceof A2AHttpError && err.status === 401)

    // 2. Wrong Bearer token -> 401 on unary and SSE.
    const wrongAuthClient = new A2AClient({ baseUrl: origin, token: '0'.repeat(64) })
    await expect(wrongAuthClient.sendTask(payload)).rejects.toSatisfy(
      (err: unknown) => err instanceof A2AHttpError && err.status === 401
    )
    await expect(
      (async () => {
        for await (const _event of wrongAuthClient.sendTaskSubscribe(payload)) {
          // unreachable
        }
      })()
    ).rejects.toSatisfy((err: unknown) => err instanceof A2AHttpError && err.status === 401)
    expect(harness.confirmMock).not.toHaveBeenCalled()
    expect(harness.searchExecute).not.toHaveBeenCalled()

    // 3. Valid token + user denies confirmation -> fail closed on unary and SSE (zero tool execution, zero artifacts).
    const authedClient = new A2AClient({ baseUrl: origin, token: live.token })
    harness.confirmMock.mockResolvedValueOnce({ approved: false, remember: false })
    const deniedUnary = await authedClient.sendTask(payload)
    expect(deniedUnary.status.state).toBe('failed')
    expect(deniedUnary.artifacts).toEqual([])
    expect(deniedUnary.status.message?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'data',
          data: expect.objectContaining({ reason: 'confirmation-denied' })
        })
      ])
    )

    harness.confirmMock.mockResolvedValueOnce({ approved: false, remember: false })
    const deniedSseEvents: A2AStreamEvent[] = []
    for await (const event of authedClient.sendTaskSubscribe(payload)) {
      deniedSseEvents.push(event)
    }
    expect(
      deniedSseEvents.map((e) => (e.kind === 'status-update' ? e.status.state : e.kind))
    ).toEqual(['working', 'failed'])
    expect(deniedSseEvents.some((e) => e.kind === 'artifact-update')).toBe(false)
    expect(harness.searchExecute).not.toHaveBeenCalled()

    // 4. Token rotation via typed SDK immediately revokes the previous Bearer token with 401.
    const rotated = await harness.sdk.rotateToken()
    expect(rotated.token).not.toBe(live.token)

    const staleClient = new A2AClient({
      baseUrl: new URL(rotated.endpoint!).origin,
      token: live.token
    })
    await expect(staleClient.sendTask(payload)).rejects.toSatisfy(
      (err: unknown) => err instanceof A2AHttpError && err.status === 401
    )
  })
})
