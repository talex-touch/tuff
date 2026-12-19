import { afterEach, describe, expect, it } from 'vitest'
import { RemoteCompanionClient } from '@talex-touch/utils/remote-companion'
import { assertHostOwned } from './security'
import { createDemoHostServer, type DemoHost } from './demo-host-server'

describe('remote companion loopback host', () => {
  let demo: DemoHost | null = null

  afterEach(async () => {
    await demo?.server.close()
    demo = null
  })

  it('performs E2EE handshake, cursor replay, steer, inbox resolution, and secret fail-closed', async () => {
    demo = await createDemoHostServer(0)
    const client = new RemoteCompanionClient({ pairing: demo.pairing, reconnect: false })
    const events: string[] = []
    client.onEvent('*', (event) => events.push(event.type))
    await Promise.race([
      client.connect(),
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('COMPANION_TEST_CONNECT_TIMEOUT')), 5_000)
      )
    ])

    const sessions = await client.listSessions()
    expect(sessions[0]?.id).toBe('demo-session')
    await client.request('sessions.send', {
      sessionId: 'demo-session',
      message: 'steer this demo',
      mode: 'steer'
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(events).toEqual(
      expect.arrayContaining(['status_change', 'message_delta', 'message_complete'])
    )
    const lastSeq = client.getLastEventSeq()
    expect(lastSeq).toBeGreaterThan(0)

    const inbox = await client.request<Array<{ id: string }>>('inbox.list', { status: 'pending' })
    expect(inbox[0]?.id).toBe('demo-inbox-approval')
    const resolved = await client.request<{ status: string }>('inbox.resolve', {
      inboxItemId: 'demo-inbox-approval',
      approved: true
    })
    expect(resolved.status).toBe('answered')
    await expect(
      client.request('inbox.resolve', {
        kind: 'secret_vault_handoff',
        inboxItemId: 'secret-vault-handoff'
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
})
