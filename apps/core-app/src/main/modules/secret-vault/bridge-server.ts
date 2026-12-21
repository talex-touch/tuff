import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import type { AskpassRequest, AskpassResponse } from './askpass-broker'
import { constantTimeEquals } from './crypto-store'
import {
  isSecretVaultError,
  SecretVaultErrorCode,
  type VaultEnsureInput,
  type VaultEnsureOutput,
  type VaultListOutput,
  type VaultRunInput,
  type VaultRunOutput,
  type VaultWriteEnvInput,
  type VaultWriteEnvOutput
} from './types'

export const VAULT_BRIDGE_BIND_ADDRESS = '127.0.0.1'
export const VAULT_BRIDGE_MAX_BODY_BYTES = 256 * 1024

export interface VaultBridgeHandlers {
  list: (signal: AbortSignal) => Promise<VaultListOutput>
  ensure: (input: VaultEnsureInput, signal: AbortSignal) => Promise<VaultEnsureOutput>
  run: (input: VaultRunInput, signal: AbortSignal) => Promise<VaultRunOutput>
  writeEnv: (input: VaultWriteEnvInput, signal: AbortSignal) => Promise<VaultWriteEnvOutput>
  askpass?: (input: AskpassRequest, signal: AbortSignal) => Promise<AskpassResponse>
}

export interface VaultBridgeServerOptions {
  port?: number
  token?: string
  descriptorPath?: string | null
  handlers: VaultBridgeHandlers
  onLog?: (message: string) => void
}

export interface VaultBridgeServerHandle {
  url: string
  port: number
  token: string
  descriptorPath: string | null
  close: () => Promise<void>
}

export function resolveDefaultVaultBridgeDescriptorPath(): string {
  const override = process.env.TUFF_VAULT_BRIDGE_FILE?.trim()
  if (override) return path.resolve(override)
  const configDir = process.env.TUFF_CONFIG_DIR?.trim() || path.join(os.homedir(), '.tuff')
  return path.join(configDir, 'run', 'vault-bridge.json')
}

function readBoundedBody(request: IncomingMessage): Promise<string> {
  const { promise, resolve, reject } = Promise.withResolvers<string>()

  const declared = Number(request.headers['content-length'])
  if (Number.isFinite(declared) && declared > VAULT_BRIDGE_MAX_BODY_BYTES) {
    reject(new Error('BODY_TOO_LARGE'))
    return promise
  }

  const chunks: Buffer[] = []
  let total = 0
  let settled = false

  request.on('data', (chunk: Buffer) => {
    if (settled) return
    total += chunk.length
    if (total > VAULT_BRIDGE_MAX_BODY_BYTES) {
      settled = true
      reject(new Error('BODY_TOO_LARGE'))
      return
    }
    chunks.push(chunk)
  })
  request.on('end', () => {
    if (settled) return
    settled = true
    resolve(Buffer.concat(chunks).toString('utf8'))
  })
  request.on('error', (error) => {
    if (settled) return
    settled = true
    reject(error)
  })

  return promise
}

async function writeBridgeDescriptor(
  descriptorPath: string,
  payload: { pid: number; url: string; token: string; startedAt: number }
): Promise<void> {
  const dir = path.dirname(descriptorPath)
  await fs.mkdir(dir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    await fs.chmod(dir, 0o700).catch(() => undefined)
  }

  const tmpPath = `${descriptorPath}.tmp-${process.pid}-${randomBytes(6).toString('hex')}`
  let handle: Awaited<ReturnType<typeof fs.open>> | undefined
  try {
    handle = await fs.open(tmpPath, 'wx', 0o600)
    await handle.writeFile(JSON.stringify(payload), 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    await fs.rename(tmpPath, descriptorPath)
    if (process.platform !== 'win32') {
      await fs.chmod(descriptorPath, 0o600).catch(() => undefined)
    }
  } finally {
    await handle?.close().catch(() => undefined)
    await fs.unlink(tmpPath).catch(() => undefined)
  }
}

/**
 * Starts the local-only authenticated HTTP bridge (`127.0.0.1`) used by the thin
 * `tuff vault` CLI. Enforces constant-time Bearer auth (`401`), 256 KiB request body
 * cap (`413`), and request cancellation propagation (`AbortSignal`).
 */
export async function startVaultBridgeServer(
  options: VaultBridgeServerOptions
): Promise<VaultBridgeServerHandle> {
  const token = options.token || randomBytes(32).toString('hex')
  const port = options.port ?? 0
  const log = options.onLog ?? ((): void => {})
  const descriptorPath =
    options.descriptorPath === undefined
      ? resolveDefaultVaultBridgeDescriptorPath()
      : options.descriptorPath

  const server: Server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const reply = (
      status: number,
      body: Record<string, unknown>,
      extraHeaders?: Record<string, string>
    ): void => {
      if (response.destroyed || response.writableEnded) return
      const payload = JSON.stringify(body)
      response.writeHead(status, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        ...extraHeaders
      })
      response.end(payload)
    }

    if (request.method !== 'POST') {
      reply(405, { ok: false, errorCode: 'METHOD_NOT_ALLOWED' })
      return
    }

    const pathname = (request.url ?? '').split('?')[0]
    if (
      pathname !== '/vault/list' &&
      pathname !== '/vault/ensure' &&
      pathname !== '/vault/run' &&
      pathname !== '/vault/write-env' &&
      pathname !== '/vault/askpass'
    ) {
      reply(404, { ok: false, errorCode: 'NOT_FOUND' })
      return
    }

    const authorization = request.headers.authorization ?? ''
    const presented = authorization.startsWith('Bearer ') ? authorization.slice(7) : ''
    if (!constantTimeEquals(presented, token)) {
      reply(401, { ok: false, errorCode: 'UNAUTHORIZED' })
      return
    }

    const abortController = new AbortController()
    const abort = (): void => abortController.abort()
    request.once('aborted', abort)
    response.once('close', () => {
      if (!response.writableEnded) abort()
    })

    void (async () => {
      let rawBody: string
      try {
        rawBody = await readBoundedBody(request)
      } catch {
        reply(413, { ok: false, errorCode: 'PAYLOAD_TOO_LARGE' }, { connection: 'close' })
        response.once('finish', () => request.destroy())
        return
      }

      let parsedBody: Record<string, unknown> = {}
      if (rawBody.trim().length > 0) {
        try {
          const parsed = JSON.parse(rawBody) as unknown
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            reply(400, { ok: false, errorCode: SecretVaultErrorCode.InvalidInput })
            return
          }
          parsedBody = parsed as Record<string, unknown>
        } catch {
          reply(400, { ok: false, errorCode: SecretVaultErrorCode.InvalidInput })
          return
        }
      }

      try {
        if (pathname === '/vault/list') {
          const data = await options.handlers.list(abortController.signal)
          reply(200, { ok: true, data })
          return
        }
        if (pathname === '/vault/ensure') {
          const data = await options.handlers.ensure(
            parsedBody as unknown as VaultEnsureInput,
            abortController.signal
          )
          reply(200, { ok: true, data })
          return
        }
        if (pathname === '/vault/run') {
          const data = await options.handlers.run(
            parsedBody as unknown as VaultRunInput,
            abortController.signal
          )
          reply(200, { ok: true, data })
          return
        }
        if (pathname === '/vault/askpass') {
          if (!options.handlers.askpass) {
            reply(404, { ok: false, errorCode: SecretVaultErrorCode.Disabled })
            return
          }
          const rawCaller = (parsedBody as Record<string, unknown>).caller
          if (rawCaller !== undefined && rawCaller !== 'askpass') {
            reply(403, { ok: false, errorCode: 'ASKPASS_CALLER_FORBIDDEN' })
            return
          }
          const askpassReq = {
            ...(parsedBody as unknown as AskpassRequest),
            caller: 'askpass' as const
          }
          const data = await options.handlers.askpass(askpassReq, abortController.signal)
          reply(200, { ok: true, data })
          return
        }
        const data = await options.handlers.writeEnv(
          parsedBody as unknown as VaultWriteEnvInput,
          abortController.signal
        )
        reply(200, { ok: true, data })
      } catch (error) {
        if (isSecretVaultError(error)) {
          reply(200, { ok: false, errorCode: error.code, message: error.message })
          return
        }
        reply(500, { ok: false, errorCode: SecretVaultErrorCode.StorageError })
      }
    })()
  })

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen)
    server.listen(port, VAULT_BRIDGE_BIND_ADDRESS, () => {
      server.removeListener('error', rejectListen)
      resolveListen()
    })
  })

  const address = server.address()
  const boundPort = typeof address === 'object' && address ? address.port : port
  const url = `http://${VAULT_BRIDGE_BIND_ADDRESS}:${boundPort}`

  if (descriptorPath) {
    try {
      await writeBridgeDescriptor(descriptorPath, {
        pid: process.pid,
        url,
        token,
        startedAt: Date.now()
      })
    } catch {
      log('Failed to write vault bridge descriptor file')
    }
  }

  log(`Secret Vault bridge listening on ${url}`)

  return {
    url,
    port: boundPort,
    token,
    descriptorPath,
    close: async () => {
      if (descriptorPath) {
        await fs.unlink(descriptorPath).catch(() => undefined)
      }
      await new Promise<void>((resolveClose) => {
        server.close(() => resolveClose())
        server.closeAllConnections()
      })
    }
  }
}
