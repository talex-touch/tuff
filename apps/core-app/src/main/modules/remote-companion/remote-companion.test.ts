import { EventEmitter } from 'node:events'
import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp/tuff-test' },
  ipcMain: { on: vi.fn(), handle: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn()
}))
vi.mock('../../core/runtime-accessor', () => ({
  resolveMainRuntime: () => ({ transport: { on: vi.fn(() => () => {}) } })
}))
vi.mock('../auth', () => ({ getAuthToken: () => 'test-app-jwt' }))
vi.mock('../network', () => ({ getNetworkService: () => ({ requestNoRedirect: vi.fn() }) }))
vi.mock('../nexus/runtime-base', () => ({
  getRuntimeNexusBaseUrl: () => 'https://tuff.tagzxia.com'
}))
vi.mock('../session-orchestration', () => ({ sessionOrchestrationModule: {} }))
vi.mock('../floating-notes', () => ({ floatingNotesModule: {} }))
vi.mock('../storage', () => ({
  useMainStorage: () => ({ getConfig: () => undefined, saveConfigDurable: vi.fn() }),
  waitForMainStorageReady: vi.fn().mockResolvedValue(undefined)
}))
vi.mock('../../utils/secure-store', () => ({
  getSecureStoreValue: vi.fn().mockResolvedValue(null),
  isSecureStoreAvailable: vi.fn().mockReturnValue(true),
  setSecureStoreValue: vi.fn().mockResolvedValue(true)
}))
vi.mock('../../utils/logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })
}))

import { AgentWorkspaceEvents } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { SessionOrchestrationEvents } from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import {
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  formatKeyFingerprint,
  generateCompanionKeyPair,
  parsePairingUri,
  RemoteCompanionClient,
  type CompanionHello,
  type CompanionHelloAck,
  type CompanionStreamEvent
} from '@talex-touch/utils/remote-companion'
import type { OrchestrationInboxItem } from '@talex-touch/utils/types/session-orchestration'
import {
  createTestCompanionAdapter,
  startTestCompanionHost,
  TEST_INBOX_APPROVAL_ID,
  TEST_INBOX_SECRET_VAULT_ID,
  TEST_LEAD_SESSION_ID,
  type TestCompanionHost
} from './__tests__/test-host-harness'
import { startCompanionServer, type CompanionServerHandle } from './companion-server'
import { COMPANION_WS_MAX_BUFFER_BYTES, upgradeCompanionWebSocket } from './companion-websocket'
import { RemoteCompanionModule } from './index'
import { assertHostOwned } from './security'
import {
  createOrchestrationSessionAdapter,
  isSecretVaultInboxItem,
  mapInboxItem
} from './session-adapter'

describe('remote companion loopback host', () => {
  let host: TestCompanionHost | null = null
  let extraServer: CompanionServerHandle | null = null
  let extraModule: RemoteCompanionModule | null = null

  afterEach(async () => {
    await extraModule?.onDestroy()
    extraModule = null
    await extraServer?.close()
    extraServer = null
    await host?.server.close()
    host = null
  })

  it('performs E2EE handshake, cursor replay, steer, inbox resolution, and secret fail-closed', async () => {
    host = await startTestCompanionHost({ port: 0 })
    const client = new RemoteCompanionClient({
      pairing: host.pairing,
      reconnect: false,
      deviceName: 'Test iPhone',
      devicePlatform: 'ios'
    })
    const events: string[] = []
    client.onEvent('*', (event) => events.push(event.type))
    await Promise.race([
      client.connect(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('COMPANION_TEST_CONNECT_TIMEOUT')), 5_000)
      )
    ])

    const sessions = await client.listSessions()
    expect(sessions[0]?.id).toBe(TEST_LEAD_SESSION_ID)
    await client.request('sessions.send', {
      sessionId: TEST_LEAD_SESSION_ID,
      message: 'steer this session',
      mode: 'steer'
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events).toEqual(
      expect.arrayContaining(['status_change', 'message_delta', 'message_complete'])
    )
    const lastSeq = client.getLastEventSeq()
    expect(lastSeq).toBeGreaterThan(0)

    const inbox = await client.request<Array<{ id: string }>>('inbox.list', { status: 'pending' })
    expect(inbox[0]?.id).toBe(TEST_INBOX_APPROVAL_ID)
    const resolved = await client.request<{ status: string }>('inbox.resolve', {
      inboxItemId: TEST_INBOX_APPROVAL_ID,
      approved: true
    })
    expect(resolved.status).toBe('answered')
    await expect(
      client.request('inbox.resolve', {
        kind: 'secret_vault_handoff',
        inboxItemId: TEST_INBOX_SECRET_VAULT_ID
      })
    ).rejects.toThrow('DESKTOP_ONLY_SECRET_VAULT')

    await client.request('sessions.subscribe', { afterSeq: lastSeq - 1 })
    client.close()
  })

  it('rejects plugin-owned transport contexts', () => {
    expect(() => assertHostOwned({ plugin: { name: 'untrusted-plugin' } } as never)).toThrow(
      'cannot control'
    )
    expect(() => assertHostOwned({} as never)).not.toThrow()
  })

  it('enforces server-side Secret Vault guard and accurate desktopOnly mapping in session-adapter', async () => {
    const regularPermission: OrchestrationInboxItem = {
      id: 'inbox-perm-regular',
      sessionId: 'sess-1',
      taskId: null,
      kind: 'permission_approval',
      status: 'pending',
      payload: {
        toolName: 'shell.exec',
        risk: 'execute',
        summary: 'Run unit test suite'
      },
      answer: null,
      createdAt: Date.now(),
      resolvedAt: null
    }
    const vaultPermission: OrchestrationInboxItem = {
      id: 'inbox-vault-tool',
      sessionId: 'sess-1',
      taskId: 'task-sensitive-1',
      kind: 'permission_approval',
      status: 'pending',
      payload: {
        toolName: 'vault.run',
        workspaceRoot: '/Users/alice/private-secrets',
        risk: 'execute',
        options: ['approve', 'deny'],
        summary: 'Execute command with PROD_STRIPE_SECRET_KEY'
      },
      answer: null,
      createdAt: Date.now(),
      resolvedAt: null
    }
    const explicitVaultItem = {
      ...regularPermission,
      id: 'inbox-vault-explicit',
      kind: 'secret_vault_handoff',
      desktopOnly: true
    } as unknown as OrchestrationInboxItem
    const payloadDesktopOnlyItem: OrchestrationInboxItem = {
      ...regularPermission,
      id: 'inbox-vault-payload',
      payload: {
        toolName: 'custom.tool',
        desktopOnly: true,
        summary: 'Desktop-only handoff'
      }
    }

    expect(isSecretVaultInboxItem(regularPermission)).toBe(false)
    expect(isSecretVaultInboxItem(vaultPermission)).toBe(true)
    expect(isSecretVaultInboxItem(explicitVaultItem)).toBe(true)
    expect(isSecretVaultInboxItem(payloadDesktopOnlyItem)).toBe(true)

    const mappedRegular = mapInboxItem(regularPermission, 'Worker session')
    expect(mappedRegular.kind).toBe('permission_approval')
    expect(mappedRegular.desktopOnly).toBe(false)

    const mappedVault = mapInboxItem(vaultPermission, 'Worker session')
    expect(mappedVault).toEqual({
      id: vaultPermission.id,
      sessionId: vaultPermission.sessionId,
      sessionTitle: 'Worker session',
      kind: 'secret_vault_handoff',
      status: 'pending',
      title: 'Secret Vault Approval (Desktop Only)',
      summary: 'Approve this credential request directly in Tuff Desktop.',
      desktopOnly: true,
      createdAt: vaultPermission.createdAt
    })
    expect(mappedVault.command).toBeUndefined()
    expect(mappedVault.cwd).toBeUndefined()
    expect(mappedVault.options).toBeUndefined()
    expect(mappedVault.riskLevel).toBeUndefined()
    expect(mappedVault.taskId).toBeUndefined()
    expect(JSON.stringify(mappedVault)).not.toContain('PROD_STRIPE_SECRET_KEY')
    expect(JSON.stringify(mappedVault)).not.toContain('/Users/alice/private-secrets')

    const itemsById = new Map<string, OrchestrationInboxItem>([
      [regularPermission.id, regularPermission],
      [vaultPermission.id, vaultPermission],
      [explicitVaultItem.id, explicitVaultItem],
      [payloadDesktopOnlyItem.id, payloadDesktopOnlyItem]
    ])
    const resolvePermissionApprovalFromHost = vi.fn().mockResolvedValue({
      item: { ...regularPermission, status: 'answered' },
      liveConfirmationSettled: true,
      status: 'settled_live'
    })
    const answerInboxQuestion = vi.fn()

    const adapter = createOrchestrationSessionAdapter({
      orchestration: {
        sessionBus: {
          listSessions: vi.fn().mockResolvedValue({
            sessions: [{ sessionId: 'sess-1', title: 'Worker session' }]
          })
        } as never,
        taskDag: {} as never,
        humanInbox: {
          getInboxItem: vi.fn(async (id: string) => itemsById.get(id) ?? null),
          resolvePermissionApprovalFromHost,
          answerInboxQuestion,
          resolveBudgetEscalation: vi.fn(),
          listInbox: vi.fn().mockResolvedValue({
            items: [regularPermission, vaultPermission]
          })
        } as never
      },
      floatingNotes: { createNote: vi.fn() }
    })

    // inbox.list returns minimal redacted Secret Vault metadata while keeping regular permission details
    const listed = await adapter.listInbox()
    const listedVault = listed.find((entry) => entry.id === vaultPermission.id)
    expect(listedVault).toEqual({
      id: vaultPermission.id,
      sessionId: 'sess-1',
      sessionTitle: 'Worker session',
      kind: 'secret_vault_handoff',
      status: 'pending',
      title: 'Secret Vault Approval (Desktop Only)',
      summary: 'Approve this credential request directly in Tuff Desktop.',
      desktopOnly: true,
      createdAt: vaultPermission.createdAt
    })
    expect(listedVault?.command).toBeUndefined()
    expect(listedVault?.cwd).toBeUndefined()
    expect(listedVault?.options).toBeUndefined()

    // Authoritative server-side guard rejects Secret Vault items even when client omits or spoofs kind.
    await expect(
      adapter.resolveInbox({ inboxItemId: explicitVaultItem.id, approved: true })
    ).rejects.toThrow('DESKTOP_ONLY_SECRET_VAULT')
    await expect(
      adapter.resolveInbox({ inboxItemId: vaultPermission.id, approved: true })
    ).rejects.toThrow('DESKTOP_ONLY_SECRET_VAULT')
    await expect(
      adapter.resolveInbox({ inboxItemId: payloadDesktopOnlyItem.id, approved: true })
    ).rejects.toThrow('DESKTOP_ONLY_SECRET_VAULT')
    expect(resolvePermissionApprovalFromHost).not.toHaveBeenCalled()
    expect(answerInboxQuestion).not.toHaveBeenCalled()

    // Regular permission_approval still resolves cleanly from mobile.
    const resolved = await adapter.resolveInbox({
      inboxItemId: regularPermission.id,
      approved: true
    })
    expect(resolved.status).toBe('answered')
    expect(resolved.desktopOnly).toBe(false)
    expect(resolvePermissionApprovalFromHost).toHaveBeenCalledTimes(1)
  })

  it('disconnects active sessions on revokeDevice and blocks revoked fingerprints from reconnecting', async () => {
    const configStore = new Map<string, unknown>()
    const secretStore = new Map<string, string>()

    extraModule = new RemoteCompanionModule({
      resolveRootPath: () => '/tmp/remote-companion-revoke-test',
      listenPortOverride: 0,
      storage: {
        waitForReady: async () => {},
        getConfig: (key) => configStore.get(key),
        saveConfigDurable: async (key, value) => {
          configStore.set(key, value)
          return { success: true }
        }
      },
      secureStore: {
        isAvailable: () => true,
        getValue: async (_root, key) => secretStore.get(key) ?? null,
        setValue: async (_root, key, value) => {
          if (value === null) secretStore.delete(key)
          else secretStore.set(key, value)
          return true
        }
      },
      startServer: (opts) =>
        startCompanionServer({
          ...opts,
          bindAddress: '127.0.0.1',
          advertisedHost: '127.0.0.1',
          adapter: createTestCompanionAdapter(() => {})
        })
    })

    const enabled = await extraModule.setEnabled(true)
    expect(enabled.running).toBe(true)
    const pairing = await extraModule.createPairing()
    const mobileKeys = await generateCompanionKeyPair()
    const mobileFingerprint = formatKeyFingerprint(mobileKeys.publicKeyB64)

    // 1. Connect mobile device with hello -> hello_ack
    const ws1 = new WebSocket(pairing.lanUrl!)
    const closedAfterRevoke = new Promise<{ code: number; reason: string }>((resolve) => {
      ws1.addEventListener('close', (event) => resolve({ code: event.code, reason: event.reason }))
    })
    await new Promise<void>((resolve, reject) => {
      ws1.addEventListener('open', () => {
        const hello: CompanionHello = {
          kind: 'hello',
          v: 1,
          roomId: pairing.roomId,
          pairingCode: pairing.pairingCode,
          curve: mobileKeys.curve,
          publicKeyB64: mobileKeys.publicKeyB64,
          sender: 'mobile'
        }
        ws1.send(JSON.stringify(hello))
      })
      ws1.addEventListener('message', (event) => {
        const ack = JSON.parse(String(event.data)) as CompanionHelloAck
        if (ack.kind === 'hello_ack') resolve()
      })
      ws1.addEventListener('error', () => reject(new Error('ws1 error')))
    })

    const pairedState = extraModule.getState()
    const device = pairedState.pairedDevices.find(
      (entry) => entry.publicKeyFingerprint === mobileFingerprint
    )
    expect(device).toBeDefined()
    expect(device?.connected).toBe(true)

    // 2. Revoke device -> active WebSocket immediately closed with 1008 "device revoked"
    const afterRevoke = await extraModule.revokeDevice(device!.id)
    expect(afterRevoke.pairedDevices).toHaveLength(0)
    const closeInfo = await closedAfterRevoke
    expect(closeInfo.code).toBe(1008)
    expect(closeInfo.reason).toContain('revoked')

    // 3. Reconnecting with the SAME revoked key must fail closed with 1008 even with valid pairingCode
    const ws2 = new WebSocket(pairing.lanUrl!)
    const reconnectClose = await new Promise<{ code: number; reason: string }>(
      (resolve, reject) => {
        ws2.addEventListener('open', () => {
          const hello: CompanionHello = {
            kind: 'hello',
            v: 1,
            roomId: pairing.roomId,
            pairingCode: pairing.pairingCode,
            curve: mobileKeys.curve,
            publicKeyB64: mobileKeys.publicKeyB64,
            sender: 'mobile'
          }
          ws2.send(JSON.stringify(hello))
        })
        ws2.addEventListener('message', () =>
          reject(new Error('revoked device must not receive hello_ack'))
        )
        ws2.addEventListener('close', (event) =>
          resolve({ code: event.code, reason: event.reason })
        )
      }
    )
    expect(reconnectClose.code).toBe(1008)
    expect(reconnectClose.reason).toContain('revoked')
    expect(extraModule.getState().pairedDevices).toHaveLength(0)
  })

  it('rejects reflected host frames before decryption on companion-server', async () => {
    const hostKeyPair = await generateCompanionKeyPair()
    const mobileKeyPair = await generateCompanionKeyPair()
    const roomId = 'room-reflect-test'
    const pairingCode = '112233'

    extraServer = await startCompanionServer({
      hostId: 'reflect-host',
      hostName: 'Reflect Host',
      platform: 'darwin',
      hostKeyPair,
      port: 0,
      adapter: createTestCompanionAdapter(() => {}),
      pairing: { roomId, pairingCode, expiresAt: Date.now() + 60_000 }
    })

    const ws = new WebSocket(extraServer.url)
    const ack = await new Promise<CompanionHelloAck>((resolve, reject) => {
      ws.addEventListener('open', () => {
        const hello: CompanionHello = {
          kind: 'hello',
          v: 1,
          roomId,
          pairingCode,
          curve: mobileKeyPair.curve,
          publicKeyB64: mobileKeyPair.publicKeyB64,
          sender: 'mobile'
        }
        ws.send(JSON.stringify(hello))
      })
      ws.addEventListener('message', (event) => {
        resolve(JSON.parse(String(event.data)) as CompanionHelloAck)
      })
      ws.addEventListener('error', () => reject(new Error('ws error')))
    })

    const sessionKey = await deriveCompanionSessionKey(
      mobileKeyPair.privateKey,
      ack.publicKeyB64,
      ack.curve,
      roomId,
      pairingCode
    )

    // Craft a validly encrypted AES-256-GCM frame stamped with sender:'host' (reflection attack)
    const reflectedFrame = await encryptCompanionFrame(
      sessionKey,
      { kind: 'rpc_request', id: 'reflect-1', method: 'host.info', params: {} },
      1,
      'host'
    )

    const closeEvent = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
      ws.addEventListener('message', () =>
        reject(new Error('reflected frame must not receive RPC response'))
      )
      ws.addEventListener('close', (event) => resolve({ code: event.code, reason: event.reason }))
      ws.send(JSON.stringify(reflectedFrame))
    })

    expect(closeEvent.code).toBe(1008)
    expect(closeEvent.reason).toContain('reflected')
  })

  it('caps incomplete WebSocket buffer accumulation with close 1009 before frame assembly', () => {
    const writes: Buffer[] = []
    let ended = false
    const fakeSocket = Object.assign(new EventEmitter(), {
      write(chunk: Buffer | string, cb?: () => void) {
        writes.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
        cb?.()
        return true
      },
      end() {
        ended = true
      },
      destroy() {
        ended = true
      }
    })

    const ws = upgradeCompanionWebSocket(
      { headers: { 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } } as never,
      fakeSocket as never,
      Buffer.alloc(0)
    )

    // Craft an incomplete masked frame header declaring 256 KiB payload (within frame limit),
    // accumulate 192 KiB (still incomplete), then deliver another 160 KiB pushing buffer > 320 KiB cap.
    const header = Buffer.alloc(14)
    header[0] = 0x81 // FIN + text
    header[1] = 0x80 | 127 // masked + 64-bit length
    header.writeBigUInt64BE(BigInt(256 * 1024), 2)
    header.writeUInt32BE(0x11223344, 10)
    fakeSocket.emit('data', header)
    fakeSocket.emit('data', Buffer.alloc(192 * 1024, 0x41))
    expect(ws.readyState).toBe(1)

    // Pushing buffer past COMPANION_WS_MAX_BUFFER_BYTES closes immediately with 1009 before frame assembly.
    fakeSocket.emit('data', Buffer.alloc(COMPANION_WS_MAX_BUFFER_BYTES - 128 * 1024, 0x42))

    expect(ended).toBe(true)
    const closeFrame = writes.at(-1)!
    expect(closeFrame[0]).toBe(0x88) // FIN + Close control frame
    const closeCode = closeFrame.readUInt16BE(2)
    expect(closeCode).toBe(1009)
  })

  it('provisions blind relay room, connects relay-client, and embeds relayUrl + relayToken in pairing URI', async () => {
    const configStore = new Map<string, unknown>()
    const secretStore = new Map<string, string>()
    const relayConnectSpy = vi.fn()
    const relayCloseSpy = vi.fn()
    let capturedRelayOptions: {
      endpoint: string
      roomId: string
      token: string
      role: string
    } | null = null

    extraModule = new RemoteCompanionModule({
      resolveRootPath: () => '/tmp/remote-companion-relay-test',
      listenPortOverride: 0,
      storage: {
        waitForReady: async () => {},
        getConfig: (key) => configStore.get(key),
        saveConfigDurable: async (key, value) => {
          configStore.set(key, value)
          return { success: true }
        }
      },
      secureStore: {
        isAvailable: () => true,
        getValue: async (_root, key) => secretStore.get(key) ?? null,
        setValue: async (_root, key, value) => {
          if (value === null) secretStore.delete(key)
          else secretStore.set(key, value)
          return true
        }
      },
      provisionRelayRoom: async () => ({
        roomId: 'room_server-minted-123',
        hostToken: 'host-tok-abc',
        mobileToken: 'mobile-tok-xyz',
        expiresAt: Date.now() + 10 * 60 * 1000,
        relayUrl: 'wss://nexus.tuff.tagzxia.com/api/v1/companion/relay/room_server-minted-123'
      }),
      createRelayClient: (opts) => {
        capturedRelayOptions = {
          endpoint: opts.endpoint,
          roomId: opts.roomId,
          token: opts.token,
          role: opts.role
        }
        return { connect: relayConnectSpy, close: relayCloseSpy, send: () => true } as never
      },
      startServer: (opts) =>
        startCompanionServer({
          ...opts,
          bindAddress: '127.0.0.1',
          advertisedHost: '127.0.0.1',
          adapter: createTestCompanionAdapter(() => {})
        })
    })

    await extraModule.setEnabled(true)
    await extraModule.setRelayEnabled(true)
    const active = await extraModule.createPairing()

    expect(active.roomId).toBe('room_server-minted-123')
    expect(active.relayUrl).toBe(
      'wss://nexus.tuff.tagzxia.com/api/v1/companion/relay/room_server-minted-123'
    )
    expect(active.relayToken).toBe('mobile-tok-xyz')
    expect(extraModule.getState().relayEndpoint).toBe(active.relayUrl)
    expect(relayConnectSpy).toHaveBeenCalledTimes(1)
    expect(capturedRelayOptions).toEqual({
      endpoint: active.relayUrl,
      roomId: 'room_server-minted-123',
      token: 'host-tok-abc',
      role: 'host'
    })

    const decoded = parsePairingUri(active.uri)
    expect(decoded.roomId).toBe('room_server-minted-123')
    expect(decoded.relayUrl).toBe(active.relayUrl)
    expect(decoded.relayToken).toBe('mobile-tok-xyz')

    await extraModule.setRelayEnabled(false)
    expect(relayCloseSpy).toHaveBeenCalledTimes(1)
    expect(extraModule.getState().relayEndpoint).toBeNull()
  })

  it('streams real desktop orchestration, workspace deltas, and redacted inbox updates over E2EE and disposes cleanly', async () => {
    const configStore = new Map<string, unknown>()
    const secretStore = new Map<string, string>()
    const originalBroadcast = vi.fn()
    const fakeTransport = {
      on: vi.fn(() => () => {}),
      broadcast: originalBroadcast
    }

    extraModule = new RemoteCompanionModule({
      transport: fakeTransport,
      resolveRootPath: () => '/tmp/remote-companion-live-stream-test',
      listenPortOverride: 0,
      adapter: createTestCompanionAdapter(() => {}),
      storage: {
        waitForReady: async () => {},
        getConfig: (key) => configStore.get(key),
        saveConfigDurable: async (key, value) => {
          configStore.set(key, value)
          return { success: true }
        }
      },
      secureStore: {
        isAvailable: () => true,
        getValue: async (_root, key) => secretStore.get(key) ?? null,
        setValue: async (_root, key, value) => {
          if (value === null) secretStore.delete(key)
          else secretStore.set(key, value)
          return true
        }
      },
      startServer: (opts) =>
        startCompanionServer({
          ...opts,
          bindAddress: '127.0.0.1',
          advertisedHost: '127.0.0.1'
        })
    })

    // Disabled by default -> transport.broadcast stays untouched
    expect(fakeTransport.broadcast).toBe(originalBroadcast)

    await extraModule.setEnabled(true)
    // Enabled -> transport.broadcast is wrapped cleanly
    expect(fakeTransport.broadcast).not.toBe(originalBroadcast)

    const active = await extraModule.createPairing()
    const pairing = parsePairingUri(active.uri)

    const client = new RemoteCompanionClient({
      pairing,
      reconnect: false,
      deviceName: 'Alex iPhone 16 Pro',
      devicePlatform: 'ios'
    })
    const received: CompanionStreamEvent[] = []
    client.onEvent('*', (event) => received.push(event))
    await client.connect()

    // Device metadata from CompanionHello is persisted on PairedMobileDevice
    const state = extraModule.getState()
    expect(state.pairedDevices).toHaveLength(1)
    expect(state.pairedDevices[0]?.name).toBe('Alex iPhone 16 Pro')
    expect(state.pairedDevices[0]?.platform).toBe('ios')

    // 1. Real desktop SessionOrchestrationEvents.push.sessionUpdated
    fakeTransport.broadcast(SessionOrchestrationEvents.push.sessionUpdated, {
      reason: 'state_changed',
      session: {
        sessionId: 'sess-real-1',
        title: 'Live Desktop Task',
        projectId: 'proj-core',
        role: 'lead',
        parentSessionId: null,
        rootRunGroupId: null,
        executorProfileId: 'default-pi',
        executorKind: 'pi',
        state: 'working',
        activeTaskId: null,
        activeRunId: null,
        worktreeBranch: 'task/live-stream',
        pendingInboxCount: 0,
        updatedAt: Date.now()
      }
    })

    // 2. Real desktop AgentWorkspaceEvents.messageUpdate (thinking + text + tool + complete)
    fakeTransport.broadcast(AgentWorkspaceEvents.messageUpdate, {
      conversationId: 'sess-real-1',
      turnId: 'turn-1',
      seq: 1,
      update: {
        type: 'message_update',
        stream: 'delta',
        deltaThinking: 'Checking live bus',
        message: {
          id: 'msg-real-1',
          role: 'assistant',
          content: '',
          createdAt: new Date().toISOString(),
          status: 'streaming'
        }
      }
    })
    fakeTransport.broadcast(AgentWorkspaceEvents.messageUpdate, {
      conversationId: 'sess-real-1',
      turnId: 'turn-1',
      seq: 2,
      update: {
        type: 'message_update',
        stream: 'delta',
        deltaText: 'Streaming directly from desktop.',
        message: {
          id: 'msg-real-1',
          role: 'assistant',
          content: '',
          createdAt: new Date().toISOString(),
          status: 'streaming'
        }
      }
    })
    fakeTransport.broadcast(AgentWorkspaceEvents.messageUpdate, {
      conversationId: 'sess-real-1',
      turnId: 'turn-1',
      seq: 3,
      update: {
        type: 'message_update',
        message: {
          id: 'msg-real-1',
          role: 'assistant',
          content: 'Streaming directly from desktop.',
          createdAt: new Date().toISOString(),
          status: 'complete',
          host: {
            parts: [
              {
                type: 'tool_call',
                id: 'tc-real-1',
                name: 'workspace.read',
                status: 'done',
                output: 'ok'
              }
            ]
          }
        }
      }
    })

    // 3. Real desktop Human Inbox push — BOTH regular item AND Secret Vault item (must be redacted!)
    fakeTransport.broadcast(SessionOrchestrationEvents.push.inboxUpdated, {
      reason: 'created',
      pendingCount: 2,
      item: {
        id: 'inbox-live-vault',
        sessionId: 'sess-real-1',
        taskId: 'task-99',
        kind: 'permission_approval',
        status: 'pending',
        payload: {
          toolName: 'vault.run',
          workspaceRoot: '/Users/alice/top-secret',
          summary: 'SUPER_SECRET_TOKEN_XYZ'
        },
        answer: null,
        createdAt: Date.now(),
        resolvedAt: null
      }
    })
    fakeTransport.broadcast(SessionOrchestrationEvents.push.inboxUpdated, {
      reason: 'answered',
      pendingCount: 1,
      item: {
        id: 'inbox-live-perm',
        sessionId: 'sess-real-1',
        taskId: null,
        kind: 'permission_approval',
        status: 'answered',
        payload: { toolName: 'shell.exec', risk: 'execute', summary: 'Run tests' },
        answer: { approved: true, answeredBy: 'human' },
        createdAt: Date.now(),
        resolvedAt: Date.now()
      }
    })

    // Wait for encrypted E2EE frames to arrive
    const deadline = Date.now() + 3_000
    while (received.length < 7 && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 15))
    }

    // Original desktop broadcast still received every call untouched
    expect(originalBroadcast).toHaveBeenCalledTimes(6)

    // Verify monotonic sequence numbers and mapped companion events
    const seqs = received.map((evt) => evt.seq)
    for (let i = 1; i < seqs.length; i += 1) {
      expect(seqs[i]).toBeGreaterThan(seqs[i - 1]!)
    }
    expect(received.map((evt) => evt.type)).toEqual(
      expect.arrayContaining([
        'status_change',
        'thinking_delta',
        'message_delta',
        'tool_call',
        'tool_result',
        'message_complete',
        'inbox_created',
        'inbox_resolved'
      ])
    )

    // Verify P1 #6 Secret Vault redaction on live inbox_created push
    const vaultEvent = received.find((evt) => evt.type === 'inbox_created')
    expect(vaultEvent?.payload.item).toMatchObject({
      id: 'inbox-live-vault',
      sessionTitle: 'Live Desktop Task',
      kind: 'secret_vault_handoff',
      desktopOnly: true
    })
    expect(JSON.stringify(vaultEvent)).not.toContain('SUPER_SECRET_TOKEN_XYZ')
    expect(JSON.stringify(vaultEvent)).not.toContain('/Users/alice/top-secret')

    client.close()

    // Disabling cleanly restores original transport.broadcast with zero leaks
    await extraModule.setEnabled(false)
    expect(fakeTransport.broadcast).toBe(originalBroadcast)
  })
})
