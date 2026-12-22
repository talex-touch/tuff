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

import { CHART_RESULT_PREFIX } from '@talex-touch/utils/transport/sdk/domains/agent-tools'
import { AgentWorkspaceEvents } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import { SessionOrchestrationEvents } from '@talex-touch/utils/transport/sdk/domains/session-orchestration'
import {
  deriveCompanionSessionKey,
  encryptCompanionFrame,
  formatKeyFingerprint,
  generateCompanionKeyPair,
  generateDeviceIdentityKeyPair,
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
import { CompanionAttachmentStore } from './attachment-store'
import { startCompanionServer, type CompanionServerHandle } from './companion-server'
import { COMPANION_WS_MAX_BUFFER_BYTES, upgradeCompanionWebSocket } from './companion-websocket'
import { RemoteCompanionModule } from './index'
import { attachDesktopLiveEventBridge } from './live-event-bridge'
import { buildCompanionMdnsPacket, TUFF_COMPANION_MDNS_SERVICE } from './mdns-advertiser'
import { assertHostOwned } from './security'
import {
  createOrchestrationSessionAdapter,
  isSecretVaultInboxItem,
  mapInboxItem,
  parseTranscriptToStructuredMessages,
  parseUnifiedPatchToFiles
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

  it('supports persistent ECDSA-P256 device identity reconnect after pairing expiry, deterministic revocation, rotateHostKey, and mDNS packet encoding (L075)', async () => {
    const configStore = new Map<string, unknown>()
    const secretStore = new Map<string, string>()

    extraModule = new RemoteCompanionModule({
      resolveRootPath: () => '/tmp/remote-companion-persist-id-test',
      listenPortOverride: 0,
      enableMdns: false,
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

    const initialState = await extraModule.setEnabled(true)
    const initialFingerprint = initialState.keyFingerprint
    const active = await extraModule.createPairing()
    const pairing = parsePairingUri(active.uri)

    // 1. Initial pairing registers persistent device identity (ECDSA-P256)
    const deviceIdentity = await generateDeviceIdentityKeyPair()
    const client1 = new RemoteCompanionClient({
      pairing,
      reconnect: false,
      authMode: 'pairing',
      deviceId: 'dev-persistent-1',
      deviceName: 'Persistent iPhone',
      devicePlatform: 'ios',
      deviceIdentity
    })
    await client1.connect()
    client1.close()

    const pairedDev = extraModule.getState().pairedDevices.find((d) => d.id === 'dev-persistent-1')
    expect(pairedDev?.identityPublicKeyB64).toBe(deviceIdentity.publicKeyB64)

    // 2. Expire pairing code and reconnect using device_identity auth WITHOUT a valid pairing code!
    const client2 = new RemoteCompanionClient({
      pairing: { ...pairing, pairingCode: '000000', expiresAt: Date.now() - 1_000 },
      reconnect: false,
      authMode: 'device_identity',
      deviceId: 'dev-persistent-1',
      deviceName: 'Persistent iPhone',
      devicePlatform: 'ios',
      deviceIdentity
    })
    await client2.connect()
    const info = await client2.request<{ hostName: string }>('host.info', {})
    expect(info.hostName).toBeTruthy()
    client2.close()

    // 3. Revoking device blocks reconnection even with fresh ephemeral X25519 key
    await extraModule.revokeDevice('dev-persistent-1')
    const client3 = new RemoteCompanionClient({
      pairing: { ...pairing, pairingCode: '000000', expiresAt: Date.now() - 1_000 },
      reconnect: false,
      authMode: 'device_identity',
      deviceId: 'dev-persistent-1',
      deviceIdentity
    })
    await expect(client3.connect()).rejects.toThrow()

    // 4. rotateHostKey changes host fingerprint and clears paired devices
    const rotated = await extraModule.rotateHostKey()
    expect(rotated.keyFingerprint).toBeTruthy()
    expect(rotated.keyFingerprint).not.toBe(initialFingerprint)
    expect(rotated.pairedDevices).toHaveLength(0)

    // 5. mDNS advertisement encodes _tuff-companion._tcp.local TXT/SRV/PTR packet
    const pkt = buildCompanionMdnsPacket({
      serviceName: 'studio-mac._tuff-companion._tcp.local',
      hostId: 'host-mdns-1',
      hostName: 'Studio Mac',
      port: 43120,
      address: '192.168.1.42'
    })
    expect(pkt.toString('latin1')).toContain('_tuff-companion')
    expect(TUFF_COMPANION_MDNS_SERVICE).toBe('_tuff-companion._tcp.local')
  })

  it('reassembles RFC 6455 fragmented WebSocket frames and deduplicates idempotent clientRequestId writes (L077)', async () => {
    // 1. RFC 6455 fragmented frame test (`FIN=0` text + `FIN=1` continuation opcode 0x0)
    const fakeSocket = Object.assign(new EventEmitter(), {
      write: (_chunk: Buffer | string, cb?: () => void) => {
        cb?.()
        return true
      },
      end: vi.fn(),
      destroy: vi.fn()
    })
    const ws = upgradeCompanionWebSocket(
      { headers: { 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } } as never,
      fakeSocket as never,
      Buffer.alloc(0)
    )
    const messages: string[] = []
    ws.onMessage((data) => messages.push(Buffer.from(data).toString('utf8')))

    const buildMaskedFrame = (fin: boolean, opcode: number, text: string): Buffer => {
      const payload = Buffer.from(text, 'utf8')
      const mask = Buffer.from([0x12, 0x34, 0x56, 0x78])
      const header = Buffer.alloc(6)
      header[0] = (fin ? 0x80 : 0x00) | opcode
      header[1] = 0x80 | payload.length
      mask.copy(header, 2)
      const masked = Buffer.alloc(payload.length)
      for (let i = 0; i < payload.length; i += 1) masked[i] = payload[i]! ^ mask[i % 4]!
      return Buffer.concat([header, masked])
    }

    fakeSocket.emit('data', buildMaskedFrame(false, 0x1, '{"hello":'))
    expect(messages).toHaveLength(0)
    fakeSocket.emit('data', buildMaskedFrame(true, 0x0, '"fragmented"}'))
    expect(messages).toEqual(['{"hello":"fragmented"}'])

    // 2. Server-side clientRequestId idempotency dedupe
    const sendSpy = vi.fn().mockResolvedValue({
      userMessage: { id: 'u1', sessionId: TEST_LEAD_SESSION_ID, role: 'user', content: 'hi' }
    })
    const baseAdapter = createTestCompanionAdapter(() => {})
    const hostKeyPair = await generateCompanionKeyPair()
    extraServer = await startCompanionServer({
      hostId: 'idemp-host',
      hostName: 'Idemp Host',
      platform: 'darwin',
      hostKeyPair,
      port: 0,
      adapter: { ...baseAdapter, sendSession: sendSpy },
      pairing: { roomId: 'room-idemp', pairingCode: '555666', expiresAt: Date.now() + 60_000 }
    })

    const client = new RemoteCompanionClient({
      pairing: {
        v: 1,
        hostId: 'idemp-host',
        hostName: 'Idemp Host',
        platform: 'darwin',
        lanUrl: extraServer.url,
        roomId: 'room-idemp',
        hostPublicKeyB64: hostKeyPair.publicKeyB64,
        pairingCode: '555666',
        expiresAt: Date.now() + 60_000
      },
      reconnect: false
    })
    await client.connect()
    await client.request('sessions.send', {
      sessionId: TEST_LEAD_SESSION_ID,
      message: 'once only',
      clientRequestId: 'req-dedupe-1'
    })
    await client.request('sessions.send', {
      sessionId: TEST_LEAD_SESSION_ID,
      message: 'once only',
      clientRequestId: 'req-dedupe-1'
    })
    expect(sendSpy).toHaveBeenCalledTimes(1)
    client.close()
  })

  it('coalesces high-frequency token deltas at 60ms with 0ms first-chunk latency and extracts OIU cards + zero-knowledge wakes (L076, L084, L088)', async () => {
    const published: Array<{ sessionId: string; type: string; payload: Record<string, unknown> }> =
      []
    const wakes: Array<{ eventKind: string; pendingCount?: number }> = []
    const transport = {
      broadcast: vi.fn()
    }

    const dispose = attachDesktopLiveEventBridge({
      transport,
      deltaCoalesceMs: 60,
      publish: (sessionId, type, payload) => published.push({ sessionId, type, payload }),
      onZeroKnowledgeWake: (signal) => wakes.push(signal)
    })

    const emitDelta = (deltaText: string, seq: number) => {
      transport.broadcast(AgentWorkspaceEvents.messageUpdate, {
        conversationId: 'sess-burst',
        turnId: 'turn-1',
        seq,
        update: {
          type: 'message_update',
          stream: 'delta',
          deltaText,
          message: { id: 'msg-b1', role: 'assistant', content: '', status: 'streaming' }
        }
      })
    }

    // First chunk emits immediately (0ms latency), next 10 burst chunks coalesce into 1 frame!
    emitDelta('Hello ', 1)
    for (let i = 2; i <= 11; i += 1) emitDelta(`tok${i} `, i)
    expect(published.filter((e) => e.type === 'message_delta')).toHaveLength(1)

    // Complete flushes coalesced delta before message_complete and extracts OIU ui_card_ready from tool output
    transport.broadcast(AgentWorkspaceEvents.messageUpdate, {
      conversationId: 'sess-burst',
      turnId: 'turn-1',
      seq: 12,
      update: {
        type: 'message_update',
        message: {
          id: 'msg-b1',
          role: 'assistant',
          content: 'Summary chart ready.',
          status: 'complete',
          host: {
            parts: [
              {
                type: 'tool_call',
                id: 'tc-chart-1',
                name: 'render_chart',
                status: 'done',
                output: `${CHART_RESULT_PREFIX}${JSON.stringify({ title: 'Latency', series: [{ label: 'LAN', value: 8 }] })}`
              }
            ]
          }
        }
      }
    })

    const deltas = published.filter((e) => e.type === 'message_delta')
    expect(deltas).toHaveLength(2)
    expect(String(deltas[1]?.payload.delta)).toContain('tok11')
    expect(published.some((e) => e.type === 'ui_card_ready')).toBe(true)

    // Inbox pending creation triggers zero-knowledge wake callback
    transport.broadcast(SessionOrchestrationEvents.push.inboxUpdated, {
      reason: 'created',
      pendingCount: 1,
      item: {
        id: 'inbox-wake-1',
        sessionId: 'sess-burst',
        kind: 'permission_approval',
        status: 'pending',
        payload: { toolName: 'shell.exec', summary: 'Run build' },
        createdAt: Date.now()
      }
    })
    expect(wakes.some((w) => w.eventKind === 'inbox_pending' && w.pendingCount === 1)).toBe(true)
    dispose()
  })

  it('handles structured history pagination, DAG/Kill-Switch, Queue, Scheduler-Invariant Configure, Projects/Diff/Merge, OIU Action Guard, Attachments, Preview & Theme (L079-L097)', async () => {
    // 1. Structured transcript projection + cursor pagination (L079)
    const transcript = [
      '[#1 user] Inspect cache module',
      '[#2 assistant] Checking files now.',
      '[#3 user] Add LRU limit',
      '[#4 assistant] Implemented LRU eviction.'
    ].join('\n\n')
    const parsed = parseTranscriptToStructuredMessages('sess-h1', transcript)
    expect(parsed).toHaveLength(4)
    expect(parsed[0]?.role).toBe('user')
    expect(parsed[1]?.role).toBe('assistant')

    // 2. Unified patch diff parser (L086)
    const patch = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -1,2 +1,2 @@',
      '-const oldVal = 1',
      '+const newVal = 2'
    ].join('\n')
    const diffRes = parseUnifiedPatchToFiles(patch)
    expect(diffRes.files).toHaveLength(1)
    expect(diffRes.files[0]).toMatchObject({ path: 'src/a.ts', additions: 1, deletions: 1 })

    // 3. Attachment chunked store with SHA-256 verification & MIME guard (L092)
    const store = new CompanionAttachmentStore()
    const payload = Buffer.from('hello encrypted attachment binary payload', 'utf8')
    const { createHash } = await import('node:crypto')
    const expectedSha = createHash('sha256').update(payload).digest('hex')
    const prepared = store.prepare({
      name: 'screenshot.png',
      mimeType: 'image/png',
      sizeBytes: payload.length,
      sha256: expectedSha
    })
    store.appendChunk({
      uploadId: prepared.uploadId,
      index: 0,
      dataB64: payload.toString('base64')
    })
    const committed = await store.commit({
      uploadId: prepared.uploadId,
      sha256: expectedSha
    })
    expect(committed.sha256).toBe(expectedSha)
    expect(committed.sizeBytes).toBe(payload.length)
    expect(() =>
      store.prepare({ name: 'bad.exe', mimeType: 'application/x-msdownload', sizeBytes: 100 })
    ).toThrow('COMPANION_ATTACHMENT_MIME_NOT_ALLOWED')

    // 4. Full session-adapter RPC coverage (L080-L090, L095, L097)
    const resolvePermission = vi.fn().mockResolvedValue({
      item: {
        id: 'perm-1',
        sessionId: 'sess-lead',
        kind: 'permission_approval',
        status: 'answered',
        payload: { toolName: 'shell.exec', cwd: '/repo', risk: 'execute' },
        answer: { approved: true, remember: true },
        createdAt: Date.now(),
        resolvedAt: Date.now()
      }
    })
    const resolveBudget = vi.fn().mockResolvedValue({
      id: 'budget-1',
      sessionId: 'sess-lead',
      kind: 'budget_escalation',
      status: 'answered',
      payload: { summary: 'Need more turns' },
      answer: { approved: true, additionalAutoTurns: 10 },
      createdAt: Date.now(),
      resolvedAt: Date.now()
    })
    const createSessionSpy = vi.fn().mockResolvedValue({
      session: {
        sessionId: 'sess-new-wt',
        title: 'Worktree Session',
        role: 'worker',
        executorKind: 'pi',
        executorProfileId: 'default-pi',
        state: 'idle',
        worktreeBranch: 'task/feat/wt',
        updatedAt: Date.now(),
        pendingInboxCount: 0
      }
    })
    const updateSessionStateSpy = vi.fn().mockResolvedValue({ ok: true })
    const sendSessionBusSpy = vi.fn().mockResolvedValue({ ok: true })

    const adapter = createOrchestrationSessionAdapter({
      orchestration: {
        sessionBus: {
          listSessions: vi.fn().mockResolvedValue({
            sessions: [
              {
                sessionId: 'sess-lead',
                title: 'Lead',
                projectId: 'proj-1',
                role: 'lead',
                parentSessionId: null,
                executorProfileId: 'default-pi',
                executorKind: 'pi',
                state: 'working',
                activeRunId: 'run-lead',
                worktreeBranch: 'master',
                pendingInboxCount: 0,
                updatedAt: Date.now()
              },
              {
                sessionId: 'sess-child-1',
                title: 'Child Worker',
                projectId: 'proj-1',
                role: 'worker',
                parentSessionId: 'sess-lead',
                executorProfileId: 'profile:cli:claude',
                executorKind: 'claude',
                state: 'working',
                activeRunId: 'run-child',
                worktreeBranch: 'task/child-1',
                pendingInboxCount: 0,
                updatedAt: Date.now()
              }
            ]
          }),
          spawnSession: createSessionSpy,
          listProjects: vi.fn().mockResolvedValue({
            projects: [
              {
                projectId: 'proj-1',
                name: 'talex-touch',
                rootPath: '/repo',
                defaultBranch: 'master'
              }
            ]
          }),
          sendSession: sendSessionBusSpy,
          updateSessionState: updateSessionStateSpy,
          readSession: vi.fn().mockResolvedValue({
            session: {
              sessionId: 'sess-lead',
              title: 'Lead',
              role: 'lead',
              executorKind: 'pi',
              state: 'working'
            },
            output: transcript
          })
        } as never,
        taskDag: {
          listTasks: vi.fn().mockResolvedValue({ tasks: [] }),
          cancelTask: vi.fn().mockResolvedValue({ ok: true })
        } as never,
        humanInbox: {
          getInboxItem: vi.fn(async (id: string) => {
            if (id === 'perm-1') {
              return {
                id: 'perm-1',
                sessionId: 'sess-lead',
                kind: 'permission_approval',
                status: 'pending',
                payload: { toolName: 'shell.exec', cwd: '/repo', risk: 'execute' },
                createdAt: Date.now()
              }
            }
            if (id === 'budget-1') {
              return {
                id: 'budget-1',
                sessionId: 'sess-lead',
                kind: 'budget_escalation',
                status: 'pending',
                payload: { summary: 'Need more turns' },
                createdAt: Date.now()
              }
            }
            if (id === 'already-done') {
              return {
                id: 'already-done',
                sessionId: 'sess-lead',
                kind: 'worker_ask',
                status: 'answered',
                payload: { question: 'Pick one' },
                createdAt: Date.now(),
                resolvedAt: Date.now()
              }
            }
            return null
          }),
          resolvePermissionApprovalFromHost: resolvePermission,
          resolveBudgetEscalation: resolveBudget,
          answerInboxQuestion: vi.fn(),
          listInbox: vi.fn().mockResolvedValue({ items: [] })
        } as never
      },
      floatingNotes: { createNote: vi.fn() }
    })

    // L080: DAG + cascade Kill-Switch
    const dag = await adapter.getSessionDag?.()
    expect(dag?.nodes).toHaveLength(2)
    const cancelled = await adapter.cancelSessionTree?.('sess-lead', 'Emergency test')
    expect(cancelled?.cancelledSessionIds).toEqual(
      expect.arrayContaining(['sess-lead', 'sess-child-1'])
    )
    expect(updateSessionStateSpy).toHaveBeenCalledTimes(2)

    // L081: Queue management (enqueue -> edit -> promote_to_steer)
    await adapter.sendSession('sess-lead', 'Step A', 'queue')
    await adapter.sendSession('sess-lead', 'Step B', 'queue')
    const listedQ = await adapter.manageQueue?.({ sessionId: 'sess-lead', action: 'list' })
    expect(listedQ?.items).toHaveLength(2)
    await adapter.manageQueue?.({
      sessionId: 'sess-lead',
      action: 'edit',
      queuedRunId: listedQ!.items[0]!.id,
      text: 'Step A revised'
    })
    const promotedQ = await adapter.manageQueue?.({
      sessionId: 'sess-lead',
      action: 'promote_to_steer',
      queuedRunId: listedQ!.items[0]!.id
    })
    expect(promotedQ?.promoted?.text).toBe('Step A revised')
    expect(promotedQ?.items).toHaveLength(1)

    // L082: Scheduler-decides-executor invariant on sessions.configure
    const caps = await adapter.getCapabilities?.()
    expect(caps?.executors.some((e) => e.profileId === 'default-pi')).toBe(true)
    const configured = (await adapter.configureSession?.({
      sessionId: 'sess-lead',
      model: 'gpt-5.3-codex',
      reasoningEffort: 'high'
    })) as { executorProfileId?: string; model?: string }
    expect(configured?.executorProfileId).toBe('default-pi')
    expect(configured?.model).toBe('gpt-5.3-codex')

    // L083: sessions.create forwards branch & workspaceStrategy + projects.list + sessions.search
    const createdSess = (await adapter.createSession({
      title: 'Worktree Session',
      executor: 'Pi · Lead',
      projectId: 'proj-1',
      branch: 'task/feat/wt',
      workspaceStrategy: 'new_worktree'
    })) as {
      branch?: string
      session?: { branch?: string; worktreeBranch?: string }
      worktreeBranch?: string
    }
    expect(
      createdSess.branch ??
        createdSess.worktreeBranch ??
        createdSess.session?.branch ??
        createdSess.session?.worktreeBranch
    ).toBe('task/feat/wt')
    const projectsRes = await adapter.listProjects?.()
    expect(projectsRes?.projects.length).toBeGreaterThanOrEqual(1)
    const searchRes = await adapter.searchSessions?.('child')
    expect(searchRes?.sessions.map((s) => s.id)).toEqual(['sess-child-1'])

    // L085 & L087: remember, additionalAutoTurns, INBOX_ITEM_ALREADY_RESOLVED
    await adapter.resolveInbox({ inboxItemId: 'perm-1', approved: true, remember: true })
    expect(resolvePermission).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ remember: true })
    )
    await adapter.resolveInbox({
      inboxItemId: 'budget-1',
      approved: true,
      additionalAutoTurns: 10
    })
    expect(resolveBudget).toHaveBeenCalledWith(expect.anything(), 'budget-1', 10)
    await expect(
      adapter.resolveInbox({ inboxItemId: 'already-done', text: 'LRU' })
    ).rejects.toThrow('INBOX_ITEM_ALREADY_RESOLVED')

    // L086: worktree.mergeBack enforces biometricVerifiedAt gate
    await expect(
      adapter.mergeWorktreeBack?.({ sessionId: 'sess-lead', action: 'merge_back' })
    ).rejects.toThrow('BIOMETRIC_CONFIRMATION_REQUIRED')

    // L090: ui.dispatchAction cooldown & side-effect inbox routing
    const sideEffectRes = await adapter.dispatchUiAction?.({
      sessionId: 'sess-lead',
      cardId: 'card-1',
      action: 'delete_branch',
      payload: {},
      sideEffect: true
    })
    expect(sideEffectRes?.routedToInbox).toBe(true)

    const uiFirst = await adapter.dispatchUiAction?.({
      sessionId: 'sess-lead',
      cardId: 'card-2',
      action: 'refresh',
      payload: {}
    })
    expect(uiFirst?.accepted).toBe(true)
    await expect(
      adapter.dispatchUiAction?.({
        sessionId: 'sess-lead',
        cardId: 'card-2',
        action: 'refresh',
        payload: {}
      })
    ).rejects.toThrow('UI_ACTION_RATE_LIMITED')

    // L097: preview.list, preview.snapshot, preview.annotateSteer
    const previewsRes = await adapter.listPreviews?.('sess-lead')
    expect(previewsRes?.previews.length).toBeGreaterThanOrEqual(1)
    const snap = await adapter.capturePreviewSnapshot?.({ sessionId: 'sess-lead' })
    expect(snap?.imageBase64).toBeTruthy()
    await adapter.annotatePreviewSteer?.({
      sessionId: 'sess-lead',
      previewId: snap!.previewId,
      xRatio: 0.42,
      yRatio: 0.68,
      note: 'Fix button overlap'
    })
    expect(sendSessionBusSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        sessionId: 'sess-lead',
        message: expect.stringContaining('42%')
      })
    )
  })
})
