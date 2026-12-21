import type { Server } from 'node:http'
import { Buffer } from 'node:buffer'
import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import { runVaultCommand } from '../commands/vault'

describe('tuff vault askpass CLI (L105)', () => {
  it('authenticates over loopback bridge and writes single-use credential to stdout only', async () => {
    const receivedBodies: Array<Record<string, unknown>> = []
    let denyNext = false

    const server: Server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        if (req.headers.authorization !== 'Bearer test-bridge-token') {
          res.writeHead(401, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, errorCode: 'UNAUTHORIZED' }))
          return
        }
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
        receivedBodies.push(parsed)
        if (denyNext) {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ ok: false, errorCode: 'VAULT_USER_DENIED', message: 'Denied' }))
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            ok: true,
            data: {
              approved: true,
              secret: 'sudo_secret_98765',
              authMethod: 'touch_id',
              keyName: 'ASKPASS_SUDO_PASSWORD',
            },
          }),
        )
      })
    })

    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
    const port = (server.address() as { port: number }).port

    try {
      let stdout = ''
      let stderr = ''
      const okRes = await runVaultCommand(
        ['askpass', '--protocol', 'sudo', '--parent-cmd', 'sudo nginx -t', 'Password:'],
        {
          bridge: { url: `http://127.0.0.1:${port}`, token: 'test-bridge-token' },
          io: {
            stdout: (s) => {
              stdout += s
            },
            stderr: (s) => {
              stderr += s
            },
          },
        },
      )

      expect(okRes.exitCode).toBe(0)
      expect(stdout).toBe('sudo_secret_98765\n')
      expect(stderr).toBe('')
      expect(receivedBodies[0]).toMatchObject({
        protocol: 'sudo',
        parentCommandSummary: 'sudo nginx -t',
        promptText: 'Password:',
      })

      denyNext = true
      stdout = ''
      stderr = ''
      const deniedRes = await runVaultCommand(['askpass', 'Enter passphrase for key:'], {
        bridge: { url: `http://127.0.0.1:${port}`, token: 'test-bridge-token' },
        io: {
          stdout: (s) => {
            stdout += s
          },
          stderr: (s) => {
            stderr += s
          },
        },
      })
      expect(deniedRes.exitCode).toBe(1)
      expect(stdout).toBe('')
      expect(stderr).toContain('VAULT_USER_DENIED')
    }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
