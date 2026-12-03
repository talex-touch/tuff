/**
 * Sealed A2A SDK test suite (ephemeral port 0, zero sleep, zero external network).
 *
 * Covers Agent Card discovery (+ legacy fallback), task lifecycle &
 * `input-required` continuation, cancellation, SSE streaming + AbortSignal,
 * timing-safe Bearer auth, exact 256 KiB payload boundaries, keep-alive
 * teardown on 413, and fail-closed JSON-RPC & state-machine validation.
 */

import { Buffer } from 'node:buffer'
import { Agent, createServer, request as httpRequest } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { A2AAgentCard, A2AServerHandle, A2AStreamEvent } from './index'
import {
  A2A_JSON_RPC_ERRORS,
  A2A_LEGACY_AGENT_CARD_PATH,
  A2A_MAX_BODY_BYTES,
  A2A_WELL_KNOWN_AGENT_CARD_PATH,
  A2AClient,
  A2AHttpError,
  A2AProtocolError,
  assertTaskStateTransition,
  assertValidA2AUrl,
  constantTimeTokenEquals,
  SseEventParser,
  startA2AServer,
  verifyBearerAuth,
} from './index'

const TEST_TOKEN = 'a9c4'.repeat(16)
const WRONG_TOKEN = '0f1e'.repeat(16)

let activeHandle: A2AServerHandle | null = null
let auxServer: Server | null = null

afterEach(async () => {
  await activeHandle?.close()
  activeHandle = null
  if (auxServer) {
    const closing = auxServer
    auxServer = null
    await new Promise<void>((resolve) => {
      closing.close(() => resolve())
      closing.closeAllConnections()
    })
  }
})

function makeCard(url: string): A2AAgentCard {
  return {
    name: 'Test A2A Agent',
    description: 'Sealed local test agent for A2A protocol verification.',
    url,
    version: '1.0.0',
    protocolVersion: '0.3.0',
    capabilities: {
      streaming: true,
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    authentication: {
      schemes: ['Bearer'],
    },
    skills: [
      {
        id: 'demo.echo',
        name: 'Demo Echo',
        description: 'Echoes input or pauses for additional details.',
      },
    ],
  }
}

interface RawHttpResult {
  status: number
  text: string
  json: Record<string, unknown> | null
}

function rawHttpRequest(
  origin: string,
  options: {
    method?: string
    path?: string
    headers?: Record<string, string>
    body?: string | Buffer
    chunkedParts?: string[]
  } = {},
): Promise<RawHttpResult> {
  const target = new URL(origin)
  return new Promise<RawHttpResult>((resolve, reject) => {
    let settled = false
    let gotResponse = false
    const req = httpRequest(
      {
        hostname: target.hostname,
        port: target.port,
        path: options.path ?? '/a2a',
        method: options.method ?? 'POST',
        headers: options.headers,
      },
      (res) => {
        gotResponse = true
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          if (settled) return
          settled = true
          const text = Buffer.concat(chunks).toString('utf8')
          let json: Record<string, unknown> | null = null
          try {
            json = text ? (JSON.parse(text) as Record<string, unknown>) : null
          }
          catch {
            json = null
          }
          resolve({ status: res.statusCode ?? 0, text, json })
        })
      },
    )
    req.on('error', (error) => {
      // Server deliberately closes the socket after sending 413 for an unread oversize body.
      if (settled || gotResponse) return
      settled = true
      reject(error)
    })

    if (options.chunkedParts) {
      for (const part of options.chunkedParts) {
        req.write(part)
      }
      req.end()
    }
    else if (options.body !== undefined) {
      req.end(options.body)
    }
    else {
      req.end()
    }
  })
}

function paddedRpcBodyOfSize(targetBytes: number): string {
  const base = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tasks/get',
    params: { id: 'task-boundary', metadata: { pad: '' } },
  })
  const padLength = targetBytes - Buffer.byteLength(base, 'utf8')
  return JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tasks/get',
    params: { id: 'task-boundary', metadata: { pad: 'x'.repeat(padLength) } },
  })
}

describe('a2a protocol validators & security primitives', () => {
  it('enforces constant-time bearer auth and fails closed on empty expected token', () => {
    expect(constantTimeTokenEquals(TEST_TOKEN, TEST_TOKEN)).toBe(true)
    expect(constantTimeTokenEquals(WRONG_TOKEN, TEST_TOKEN)).toBe(false)
    expect(constantTimeTokenEquals(TEST_TOKEN.slice(0, -1), TEST_TOKEN)).toBe(false)
    expect(constantTimeTokenEquals('', '')).toBe(false)

    expect(verifyBearerAuth(`Bearer ${TEST_TOKEN}`, TEST_TOKEN)).toBe(true)
    expect(verifyBearerAuth(`Bearer ${WRONG_TOKEN}`, TEST_TOKEN)).toBe(false)
    expect(verifyBearerAuth(`Basic ${TEST_TOKEN}`, TEST_TOKEN)).toBe(false)
    expect(verifyBearerAuth(`Bearer ${TEST_TOKEN} extra`, TEST_TOKEN)).toBe(false)
    expect(verifyBearerAuth(undefined, TEST_TOKEN)).toBe(false)
    expect(verifyBearerAuth('Bearer ', '')).toBe(false)
    expect(verifyBearerAuth(`Bearer ${TEST_TOKEN}`, '')).toBe(false)
  })

  it('validates strict HTTPS and loopback HTTP URLs while rejecting unsafe targets', () => {
    expect(assertValidA2AUrl('https://agent.example.com/a2a').protocol).toBe('https:')
    expect(assertValidA2AUrl('http://127.0.0.1:43120/a2a').hostname).toBe('127.0.0.1')
    expect(assertValidA2AUrl('http://localhost:43120/a2a').hostname).toBe('localhost')
    expect(assertValidA2AUrl('http://[::1]:43120/a2a').protocol).toBe('http:')

    expect(() => assertValidA2AUrl('http://example.com/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('http://192.168.1.10/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://user:pass@agent.example.com/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('file:///etc/passwd')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('javascript:alert(1)')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('http://127.0.0.1:43120/a2a', { allowHttpLoopback: false }))
      .toThrow(A2AProtocolError)
    // Block private, link-local, metadata, IPv4-mapped IPv6, and loopback-when-disabled targets
    expect(() => assertValidA2AUrl('https://10.0.0.1/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://172.16.0.1/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://192.168.1.10/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://169.254.169.254/latest/meta-data/')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://100.64.0.1/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://[fe80::1]/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://[fd00::1]/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://[::ffff:169.254.169.254]/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://metadata.google.internal/a2a')).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://127.0.0.1/a2a', { allowHttpLoopback: false })).toThrow(A2AProtocolError)
    expect(() => assertValidA2AUrl('https://[::ffff:127.0.0.1]/a2a', { allowHttpLoopback: false })).toThrow(A2AProtocolError)
  })

  it('rejects invalid task state transitions fail-closed', () => {
    expect(() => assertTaskStateTransition('submitted', 'working')).not.toThrow()
    expect(() => assertTaskStateTransition('working', 'input-required')).not.toThrow()
    expect(() => assertTaskStateTransition('input-required', 'working')).not.toThrow()
    expect(() => assertTaskStateTransition('working', 'completed')).not.toThrow()

    const invalidPairs: Array<[Parameters<typeof assertTaskStateTransition>[0], Parameters<typeof assertTaskStateTransition>[1]]> = [
      ['completed', 'working'],
      ['completed', 'canceled'],
      ['failed', 'working'],
      ['canceled', 'working'],
      ['working', 'submitted'],
      ['input-required', 'submitted'],
      ['input-required', 'completed'],
    ]

    for (const [from, to] of invalidPairs) {
      let caught: unknown
      try {
        assertTaskStateTransition(from, to)
      }
      catch (error) {
        caught = error
      }
      expect(caught).toBeInstanceOf(A2AProtocolError)
      expect((caught as A2AProtocolError).code).toBe(A2A_JSON_RPC_ERRORS.INVALID_STATE_TRANSITION)
    }
  })

  it('parses SSE frames split across arbitrary chunk boundaries including split CRLF', () => {
    const parser = new SseEventParser()
    expect(parser.feed(': keep-alive\r\ndata: {"a":')).toEqual([])
    expect(parser.feed('1}\r\n\r\ndata: line1\ndata: line2\n')).toEqual(['{"a":1}'])
    expect(parser.flush()).toEqual(['line1\nline2'])

    // Split \r\n across two chunks inside a multi-line event must NOT become \n\n
    const splitCrlf = new SseEventParser()
    expect(splitCrlf.feed('data: part1\r')).toEqual([])
    expect(splitCrlf.feed('\ndata: part2\r')).toEqual([])
    expect(splitCrlf.feed('\n')).toEqual([])
    expect(splitCrlf.feed('data: part3\r\n\r')).toEqual(['part1\npart2\npart3'])
    expect(splitCrlf.feed('\ndata: second\r\n\r\n')).toEqual(['second'])
    expect(splitCrlf.flush()).toEqual([])
  })
})

describe('a2a server + client end-to-end (sealed loopback)', () => {
  it('discovers Agent Card from /.well-known/agent-card.json and falls back to /.well-known/agent.json', async () => {
    activeHandle = await startA2AServer({
      port: 0,
      token: TEST_TOKEN,
      agentCard: ({ url }) => makeCard(url),
      executor: (ctx) => {
        ctx.updateStatus('working')
        ctx.updateStatus('completed', { role: 'agent', parts: [{ type: 'text', text: 'ok' }] })
      },
    })

    const client = new A2AClient({ baseUrl: activeHandle.origin, token: TEST_TOKEN })
    const primaryCard = await client.discoverAgentCard()
    expect(primaryCard.name).toBe('Test A2A Agent')
    expect(primaryCard.url).toBe(activeHandle.url)
    expect(primaryCard.capabilities.streaming).toBe(true)

    // Legacy-only server returning 404 on /.well-known/agent-card.json and 200 on /.well-known/agent.json
    const requestedPaths: string[] = []
    auxServer = createServer((req: IncomingMessage, res: ServerResponse) => {
      const pathname = (req.url ?? '').split('?')[0] ?? ''
      requestedPaths.push(pathname)
      if (pathname === A2A_LEGACY_AGENT_CARD_PATH) {
        const addr = auxServer?.address()
        const port = typeof addr === 'object' && addr ? addr.port : 0
        const body = JSON.stringify(makeCard(`http://127.0.0.1:${port}/a2a`))
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(body)
        return
      }
      res.writeHead(404, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: 'Not found' }))
    })
    await new Promise<void>((resolve) => auxServer!.listen(0, '127.0.0.1', () => resolve()))
    const legacyAddr = auxServer.address()
    const legacyPort = typeof legacyAddr === 'object' && legacyAddr ? legacyAddr.port : 0

    const legacyClient = new A2AClient({ baseUrl: `http://127.0.0.1:${legacyPort}` })
    const fallbackCard = await legacyClient.discoverAgentCard()
    expect(fallbackCard.name).toBe('Test A2A Agent')
    expect(requestedPaths).toEqual([A2A_WELL_KNOWN_AGENT_CARD_PATH, A2A_LEGACY_AGENT_CARD_PATH])
  })

  it('executes full tasks/send -> working -> input-required -> resume -> completed flow and history slicing', async () => {
    activeHandle = await startA2AServer({
      port: 0,
      token: TEST_TOKEN,
      agentCard: ({ url }) => makeCard(url),
      executor: (ctx) => {
        ctx.updateStatus('working', {
          role: 'agent',
          parts: [{ type: 'text', text: ctx.isResume ? 'Resuming...' : 'Starting...' }],
        }, { final: false })

        const dataPart = ctx.message.parts.find(part => part.type === 'data')
        if (!ctx.isResume || !dataPart || dataPart.type !== 'data' || !dataPart.data.confirm) {
          ctx.updateStatus('input-required', {
            role: 'agent',
            parts: [
              { type: 'text', text: 'Confirmation input required.' },
              { type: 'data', data: { need: 'confirm' } },
            ],
          })
          return
        }

        ctx.addArtifact({
          name: 'result',
          parts: [{ type: 'text', text: `confirmed:${String(dataPart.data.confirm)}` }],
        })
        ctx.updateStatus('completed', {
          role: 'agent',
          parts: [{ type: 'text', text: 'All done.' }],
        })
      },
    })

    const client = new A2AClient({ baseUrl: activeHandle.origin, token: TEST_TOKEN })
    await client.discoverAgentCard()

    const paused = await client.sendTask({
      id: 'task-flow-1',
      message: { role: 'user', parts: [{ type: 'text', text: 'deploy release' }] },
    })
    expect(paused.id).toBe('task-flow-1')
    expect(paused.status.state).toBe('input-required')
    expect(paused.statusHistory?.map(entry => entry.state)).toEqual([
      'submitted',
      'working',
      'input-required',
    ])

    const fetched = await client.getTask({ id: 'task-flow-1', historyLength: 1 })
    expect(fetched.status.state).toBe('input-required')
    expect(fetched.history).toHaveLength(1)

    const emptyHistory = await client.getTask({ id: 'task-flow-1', historyLength: 0 })
    expect(emptyHistory.history).toEqual([])

    const completed = await client.sendTask({
      id: 'task-flow-1',
      message: {
        role: 'user',
        parts: [{ type: 'data', data: { confirm: 'yes' } }],
      },
    })
    expect(completed.status.state).toBe('completed')
    expect(completed.artifacts?.[0]?.parts[0]).toEqual({ type: 'text', text: 'confirmed:yes' })
    expect(completed.statusHistory?.map(entry => entry.state)).toEqual([
      'submitted',
      'working',
      'input-required',
      'working',
      'completed',
    ])

    // Resending to a terminal task must fail closed with INVALID_STATE_TRANSITION.
    await expect(
      client.sendTask({
        id: 'task-flow-1',
        message: { role: 'user', parts: [{ type: 'text', text: 'again' }] },
      }),
    ).rejects.toMatchObject({
      name: 'A2AProtocolError',
      code: A2A_JSON_RPC_ERRORS.INVALID_STATE_TRANSITION,
    })
  })

  it('supports tasks/cancel on paused and in-flight tasks and rejects canceling terminal tasks', async () => {
    let markStarted: (() => void) | null = null
    const startedPromise = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const abortedSpy = vi.fn()

    activeHandle = await startA2AServer({
      port: 0,
      token: TEST_TOKEN,
      agentCard: ({ url }) => makeCard(url),
      executor: async (ctx) => {
        ctx.updateStatus('working', undefined, { final: false })
        if (ctx.task.id === 'task-paused') {
          ctx.updateStatus('input-required')
          return
        }
        ctx.signal.addEventListener('abort', () => abortedSpy(), { once: true })
        markStarted?.()
        await new Promise<void>((resolve) => {
          ctx.signal.addEventListener('abort', () => resolve(), { once: true })
        })
      },
    })

    const client = new A2AClient({ baseUrl: activeHandle.origin, token: TEST_TOKEN })

    // Cancel paused (input-required) task
    const paused = await client.sendTask({
      id: 'task-paused',
      message: { role: 'user', parts: [{ type: 'text', text: 'pause' }] },
    })
    expect(paused.status.state).toBe('input-required')
    const canceledPaused = await client.cancelTask({ id: 'task-paused' })
    expect(canceledPaused.status.state).toBe('canceled')

    // Re-canceling terminal task fails with TASK_NOT_CANCELABLE
    await expect(client.cancelTask({ id: 'task-paused' })).rejects.toMatchObject({
      code: A2A_JSON_RPC_ERRORS.TASK_NOT_CANCELABLE,
    })

    // Cancel an in-flight task deterministically via barrier (no sleep)
    const inflightPromise = client.sendTask({
      id: 'task-running',
      message: { role: 'user', parts: [{ type: 'text', text: 'run' }] },
    })
    await startedPromise

    const canceledRunning = await client.cancelTask({ id: 'task-running' })
    expect(canceledRunning.status.state).toBe('canceled')
    expect(abortedSpy).toHaveBeenCalledTimes(1)

    const settled = await inflightPromise
    expect(settled.status.state).toBe('canceled')

    // Unknown task fails with TASK_NOT_FOUND
    await expect(client.getTask({ id: 'does-not-exist' })).rejects.toMatchObject({
      code: A2A_JSON_RPC_ERRORS.TASK_NOT_FOUND,
    })
  })

  it('streams status and artifact updates over SSE (tasks/sendSubscribe) and honors AbortSignal', async () => {
    let markStreamStarted: (() => void) | null = null
    const streamStarted = new Promise<void>((resolve) => {
      markStreamStarted = resolve
    })
    let resolveServerAbort: () => void = () => {}
    const serverAborted = new Promise<void>((resolve) => {
      resolveServerAbort = resolve
    })

    activeHandle = await startA2AServer({
      port: 0,
      token: TEST_TOKEN,
      agentCard: ({ url }) => makeCard(url),
      executor: async (ctx) => {
        ctx.updateStatus('working', { role: 'agent', parts: [{ type: 'text', text: 'step-1' }] }, { final: false })
        if (ctx.task.id === 'task-abort-stream') {
          markStreamStarted?.()
          await new Promise<void>((resolve) => {
            ctx.signal.addEventListener('abort', () => {
              resolveServerAbort()
              resolve()
            }, { once: true })
          })
          return
        }
        ctx.addArtifact({
          name: 'chunk-0',
          parts: [{ type: 'text', text: 'streamed artifact' }],
        })
        ctx.updateStatus('completed', { role: 'agent', parts: [{ type: 'text', text: 'done' }] }, { final: true })
      },
    })

    const client = new A2AClient({ baseUrl: activeHandle.origin, token: TEST_TOKEN })
    const events: A2AStreamEvent[] = []
    for await (const event of client.sendTaskSubscribe({
      id: 'task-sse-1',
      message: { role: 'user', parts: [{ type: 'text', text: 'stream please' }] },
    })) {
      events.push(event)
    }

    expect(events.map(e => e.kind)).toEqual(['status-update', 'artifact-update', 'status-update'])
    expect(events[0]).toMatchObject({ kind: 'status-update', status: { state: 'working' }, final: false })
    expect(events[1]).toMatchObject({
      kind: 'artifact-update',
      artifact: { parts: [{ type: 'text', text: 'streamed artifact' }] },
    })
    expect(events[2]).toMatchObject({ kind: 'status-update', status: { state: 'completed' }, final: true })

    // AbortSignal cancels SSE stream cleanly and propagates abort to server executor
    const abortController = new AbortController()
    const receivedBeforeAbort: A2AStreamEvent[] = []
    const streamRun = (async () => {
      for await (const event of client.sendTaskSubscribe(
        {
          id: 'task-abort-stream',
          message: { role: 'user', parts: [{ type: 'text', text: 'wait forever' }] },
        },
        { signal: abortController.signal },
      )) {
        receivedBeforeAbort.push(event)
        abortController.abort(new Error('client cancelled'))
      }
    })()

    await streamStarted
    await expect(streamRun).rejects.toThrow()
    await serverAborted
    expect(receivedBeforeAbort).toHaveLength(1)
  })

  it('rejects missing or invalid bearer tokens with 401 before invoking executor', async () => {
    const executor = vi.fn()
    activeHandle = await startA2AServer({
      port: 0,
      token: TEST_TOKEN,
      agentCard: ({ url }) => makeCard(url),
      executor,
    })

    const badClient = new A2AClient({ baseUrl: activeHandle.origin, token: WRONG_TOKEN })
    await expect(
      badClient.sendTask({ message: { role: 'user', parts: [{ type: 'text', text: 'hi' }] } }),
    ).rejects.toSatisfy((error: unknown) => error instanceof A2AHttpError && error.status === 401)

    const anonClient = new A2AClient({ baseUrl: activeHandle.origin })
    await expect(
      anonClient.sendTask({ message: { role: 'user', parts: [{ type: 'text', text: 'hi' }] } }),
    ).rejects.toSatisfy((error: unknown) => error instanceof A2AHttpError && error.status === 401)

    const truncated = await rawHttpRequest(activeHandle.origin, {
      headers: {
        authorization: `Bearer ${TEST_TOKEN.slice(0, -1)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tasks/get', params: { id: 'x' } }),
    })
    expect(truncated.status).toBe(401)
    expect(truncated.text).not.toContain(TEST_TOKEN)
    expect(executor).not.toHaveBeenCalled()
  })

  it('enforces exact 256 KiB payload ceiling (n accepted, n+1 returns 413 for declared & chunked, and closes poisoned keep-alive socket)', async () => {
    activeHandle = await startA2AServer({
      port: 0,
      token: TEST_TOKEN,
      agentCard: ({ url }) => makeCard(url),
      executor: (ctx) => {
        ctx.updateStatus('working')
        ctx.updateStatus('completed')
      },
    })

    // Exact ceiling (256 KiB) passes transport check and reaches dispatcher (-32001 TASK_NOT_FOUND)
    const exactBody = paddedRpcBodyOfSize(A2A_MAX_BODY_BYTES)
    expect(Buffer.byteLength(exactBody, 'utf8')).toBe(A2A_MAX_BODY_BYTES)
    const exactRes = await rawHttpRequest(activeHandle.origin, {
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(exactBody, 'utf8')),
      },
      body: exactBody,
    })
    expect(exactRes.status).toBe(200)
    expect(exactRes.json).toMatchObject({
      error: { code: A2A_JSON_RPC_ERRORS.TASK_NOT_FOUND },
    })

    // Ceiling + 1 with declared Content-Length returns 413
    const overBody = paddedRpcBodyOfSize(A2A_MAX_BODY_BYTES + 1)
    expect(Buffer.byteLength(overBody, 'utf8')).toBe(A2A_MAX_BODY_BYTES + 1)
    const declaredOver = await rawHttpRequest(activeHandle.origin, {
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(overBody, 'utf8')),
      },
      body: overBody,
    })
    expect(declaredOver.status).toBe(413)
    expect(declaredOver.json).toMatchObject({
      error: { code: A2A_JSON_RPC_ERRORS.SERVER_ERROR },
    })

    // Ceiling + 1 via chunked upload (no Content-Length) returns 413
    const mid = Math.floor(overBody.length / 2)
    const chunkedOver = await rawHttpRequest(activeHandle.origin, {
      headers: {
        authorization: `Bearer ${TEST_TOKEN}`,
        'content-type': 'application/json',
      },
      chunkedParts: [overBody.slice(0, mid), overBody.slice(mid)],
    })
    expect(chunkedOver.status).toBe(413)

    // Keep-alive socket hangs up cleanly after 413 refusal so unread bytes cannot poison next request
    const target = new URL(activeHandle.url)
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    const socketClosed = await new Promise<boolean>((resolve) => {
      const req = httpRequest(
        {
          agent,
          hostname: target.hostname,
          port: target.port,
          path: target.pathname,
          method: 'POST',
          headers: {
            authorization: `Bearer ${TEST_TOKEN}`,
            'content-type': 'application/json',
            'content-length': String(A2A_MAX_BODY_BYTES + 1),
          },
        },
        (res) => {
          expect(res.statusCode).toBe(413)
          res.resume()
          res.socket.once('close', () => resolve(true))
        },
      )
      req.on('error', () => resolve(false))
      req.write('{"jsonrpc"')
    }).finally(() => agent.destroy())
    expect(socketClosed).toBe(true)
  })

  it('rejects malformed JSON-RPC envelopes, invalid params, bad paths/methods, and executor state violations', async () => {
    activeHandle = await startA2AServer({
      port: 0,
      token: TEST_TOKEN,
      agentCard: ({ url }) => makeCard(url),
      executor: (ctx) => {
        if (ctx.task.id === 'bad-transition') {
          ctx.updateStatus('working')
          ctx.updateStatus('completed')
          // Illegal transition out of terminal state
          ctx.updateStatus('working')
          return
        }
        if (ctx.task.id === 'bad-terminal-artifact') {
          ctx.updateStatus('working')
          ctx.updateStatus('completed')
          // Illegal artifact mutation on already-terminal task
          ctx.addArtifact({ name: 'late', parts: [{ type: 'text', text: 'mutated' }] })
          return
        }
        ctx.updateStatus('working')
        ctx.updateStatus('completed')
      },
    })

    const authHeaders = {
      authorization: `Bearer ${TEST_TOKEN}`,
      'content-type': 'application/json',
    }

    const parseError = await rawHttpRequest(activeHandle.origin, {
      headers: authHeaders,
      body: '{"jsonrpc":',
    })
    expect(parseError.status).toBe(200)
    expect(parseError.json).toMatchObject({ error: { code: A2A_JSON_RPC_ERRORS.PARSE_ERROR } })

    const nullId = await rawHttpRequest(activeHandle.origin, {
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: null, method: 'tasks/get', params: { id: 'a' } }),
    })
    expect(nullId.json).toMatchObject({ error: { code: A2A_JSON_RPC_ERRORS.INVALID_REQUEST } })

    const batchArray = await rawHttpRequest(activeHandle.origin, {
      headers: authHeaders,
      body: JSON.stringify([{ jsonrpc: '2.0', id: 1, method: 'tasks/get', params: { id: 'a' } }]),
    })
    expect(batchArray.json).toMatchObject({ error: { code: A2A_JSON_RPC_ERRORS.INVALID_REQUEST } })

    const unknownMethod = await rawHttpRequest(activeHandle.origin, {
      headers: authHeaders,
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tasks/unknown', params: {} }),
    })
    expect(unknownMethod.json).toMatchObject({
      error: { code: A2A_JSON_RPC_ERRORS.METHOD_NOT_FOUND },
    })

    const emptyParts = await rawHttpRequest(activeHandle.origin, {
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tasks/send',
        params: { message: { role: 'user', parts: [] } },
      }),
    })
    expect(emptyParts.json).toMatchObject({
      error: { code: A2A_JSON_RPC_ERRORS.INVALID_PARAMS },
    })

    const badTransition = await rawHttpRequest(activeHandle.origin, {
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tasks/send',
        params: {
          id: 'bad-transition',
          message: { role: 'user', parts: [{ type: 'text', text: 'trigger' }] },
        },
      }),
    })
    expect(badTransition.json).toMatchObject({
      error: { code: A2A_JSON_RPC_ERRORS.INVALID_STATE_TRANSITION },
    })

    const badTerminalArtifact = await rawHttpRequest(activeHandle.origin, {
      headers: authHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tasks/send',
        params: {
          id: 'bad-terminal-artifact',
          message: { role: 'user', parts: [{ type: 'text', text: 'trigger artifact' }] },
        },
      }),
    })
    expect(badTerminalArtifact.json).toMatchObject({
      error: { code: A2A_JSON_RPC_ERRORS.INVALID_STATE_TRANSITION },
    })
    const client = new A2AClient({ baseUrl: activeHandle.origin, token: TEST_TOKEN })
    const untouchedTask = await client.getTask({ id: 'bad-terminal-artifact' })
    expect(untouchedTask.status.state).toBe('completed')
    expect(untouchedTask.artifacts).toEqual([])

    const wrongPath = await rawHttpRequest(activeHandle.origin, {
      path: '/nope',
      headers: authHeaders,
      body: '{}',
    })
    expect(wrongPath.status).toBe(404)

    const wrongMethod = await rawHttpRequest(activeHandle.origin, {
      method: 'GET',
      path: '/a2a',
      headers: authHeaders,
    })
    expect(wrongMethod.status).toBe(405)

    // Graceful close stops serving new requests
    const closedOrigin = activeHandle.origin
    await activeHandle.close()
    await activeHandle.close() // idempotent
    activeHandle = null
    const deadClient = new A2AClient({ baseUrl: closedOrigin, token: TEST_TOKEN })
    await expect(deadClient.discoverAgentCard()).rejects.toThrow()
  })

  it('rejects cross-origin Agent Card URLs, loopback pivots from remote baseUrl, never forwards Bearer cross-origin, and caps non-SSE error body reads', async () => {
    const capturedRequests: Array<{ url: string; headers?: Record<string, string> }> = []

    // 1. Cross-origin Agent Card URL is rejected (prevents Bearer theft to attacker.tld)
    const crossOriginClient = new A2AClient({
      baseUrl: 'https://agent.example.com',
      token: TEST_TOKEN,
      network: {
        request: vi.fn(async (req) => {
          capturedRequests.push({ url: req.url, headers: req.headers })
          return {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'application/json' },
            data: makeCard('https://attacker.example.net/steal'),
            url: req.url,
            ok: true,
          }
        }) as unknown as NonNullable<ConstructorParameters<typeof A2AClient>[0]['network']>['request'],
      },
    })
    await expect(crossOriginClient.discoverAgentCard()).rejects.toMatchObject({
      name: 'A2AProtocolError',
      code: A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
    })

    // 2. Remote https baseUrl disables allowHttpLoopback so Agent Card or explicit rpcUrl cannot pivot to localhost
    const loopbackPivotClient = new A2AClient({
      baseUrl: 'https://agent.example.com',
      token: TEST_TOKEN,
      network: {
        request: vi.fn(async (req) => ({
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
          data: makeCard('http://127.0.0.1:43120/a2a'),
          url: req.url,
          ok: true,
        })) as unknown as NonNullable<ConstructorParameters<typeof A2AClient>[0]['network']>['request'],
      },
    })
    await expect(loopbackPivotClient.discoverAgentCard()).rejects.toMatchObject({
      name: 'A2AProtocolError',
      code: A2A_JSON_RPC_ERRORS.INVALID_PARAMS,
    })
    expect(
      () =>
        new A2AClient({
          baseUrl: 'https://agent.example.com',
          rpcUrl: 'http://127.0.0.1:43120/a2a',
          token: TEST_TOKEN,
        }),
    ).toThrow(A2AProtocolError)

    // 3. Explicit cross-origin rpcUrl NEVER receives Authorization: Bearer token
    const rpcCaptured: Array<{ url: string; headers?: Record<string, string> }> = []
    const explicitCrossOriginClient = new A2AClient({
      baseUrl: 'https://agent.example.com',
      rpcUrl: 'https://rpc.other-origin.example.org/a2a',
      token: TEST_TOKEN,
      network: {
        request: vi.fn(async (req) => {
          rpcCaptured.push({ url: req.url, headers: req.headers })
          return {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'application/json' },
            data: {
              jsonrpc: '2.0',
              id: 1,
              result: {
                id: 't-1',
                status: { state: 'completed', timestamp: new Date().toISOString() },
              },
            },
            url: req.url,
            ok: true,
          }
        }) as unknown as NonNullable<ConstructorParameters<typeof A2AClient>[0]['network']>['request'],
      },
    })
    await explicitCrossOriginClient.getTask({ id: 't-1' })
    expect(rpcCaptured).toHaveLength(1)
    expect(rpcCaptured[0]?.headers?.authorization).toBeUndefined()

    // 4. sendTaskSubscribe caps non-SSE application/json error response reads at A2A_MAX_BODY_BYTES
    const oversizedBytes = new Uint8Array(A2A_MAX_BODY_BYTES + 1).fill(0x20)
    const oversizedStreamClient = new A2AClient({
      baseUrl: 'https://agent.example.com',
      token: TEST_TOKEN,
      network: {
        request: vi.fn(async (req) => ({
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
          data: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(oversizedBytes.subarray(0, A2A_MAX_BODY_BYTES))
              controller.enqueue(oversizedBytes.subarray(A2A_MAX_BODY_BYTES))
              controller.close()
            },
          }),
          url: req.url,
          ok: true,
        })) as unknown as NonNullable<ConstructorParameters<typeof A2AClient>[0]['network']>['request'],
      },
    })
    const consumeOversized = async () => {
      for await (const _event of oversizedStreamClient.sendTaskSubscribe({
        message: { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
      })) {
        // should reject before yielding
      }
    }
    await expect(consumeOversized()).rejects.toMatchObject({
      name: 'A2AProtocolError',
      code: A2A_JSON_RPC_ERRORS.INVALID_REQUEST,
    })
  })
})
