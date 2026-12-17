import type { AcpClientCapabilities, CliPermissionRequest, CliRuntimeStreamEvent } from './types'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { OmpAcpClient, OmpAcpSession } from '../omp/omp-acp-client'
import { AcpClient, AcpSession, mapDecisionToAcpPermissionResult, normalizeAcpUsage } from './acp-client'
import { CLI_RUNTIME_KINDS } from './types'

/**
 * Spawns a real Node child process running an inline script to test real OS stdio pipes,
 * JSON-RPC framing, permissions, cancellation, malformed lines, and SIGTERM -> SIGKILL teardown.
 */
function spawnFakeAcpClient(
  script: string,
  options?: {
    onPermission?: (req: CliPermissionRequest) => any
    onRequest?: (method: string, params: unknown) => any
    initTimeoutMs?: number
    clientInfo?: { name: string, version: string }
    protocolVersion?: number
    clientCapabilities?: AcpClientCapabilities
    label?: string
  },
): Promise<AcpClient> {
  return AcpClient.spawn({
    executablePath: process.execPath,
    args: ['-e', script],
    ...options,
  })
}

const STANDARD_FAKE_ACP_SERVER = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, terminal: false });
let activePromptId = null;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);

  // Incoming response from client to our server->client request
  if (msg.id && !msg.method) {
    if (msg.id === 'perm-1' && activePromptId !== null) {
      const outcome = msg.result?.outcome;
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: 'sess-1',
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'perm:' + JSON.stringify(outcome) },
          },
        },
      });
      const promptId = activePromptId;
      activePromptId = null;
      send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
    }
    return;
  }

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion ?? 1,
        agentInfo: { name: 'fake-acp', version: '2.0.0' },
        agentCapabilities: { loadSession: true },
        echoInitParams: msg.params,
      },
    });
    return;
  }

  if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'sess-1',
        configOptions: [
          { id: 'model', name: 'Model', type: 'select', currentValue: 'default' },
          { id: 'thinking', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'medium' },
        ],
      },
    });
    return;
  }

  if (msg.method === 'session/load') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: msg.params.sessionId,
        configOptions: [{ id: 'model', name: 'Model', type: 'select', currentValue: 'resumed-model' }],
      },
    });
    return;
  }

  if (msg.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true, configId: msg.params.configId, value: msg.params.value } });
    return;
  }

  if (msg.method === 'session/prompt') {
    const text = msg.params?.prompt?.[0]?.text ?? '';
    if (text === 'trigger-permission') {
      activePromptId = msg.id;
      send({
        jsonrpc: '2.0',
        id: 'perm-1',
        method: 'session/request_permission',
        params: {
          sessionId: msg.params.sessionId,
          toolCall: {
            toolCallId: 'tc-perm',
            title: 'bash',
            kind: 'execute',
            rawInput: { command: 'rm -rf /tmp/test' },
          },
          options: [
            { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'opt-allow-always', name: 'Always allow', kind: 'allow_always' },
            { optionId: 'opt-reject-once', name: 'Reject once', kind: 'reject_once' },
          ],
        },
      });
      return;
    }

    if (text === 'malformed-and-stream') {
      process.stdout.write('not json noise\\n');
      process.stdout.write('12345\\n');
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'thinking', text: ' step 1' } },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-1',
            title: 'file.read',
            status: 'in_progress',
            rawInput: { path: 'a.ts' },
          },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'tc-1',
            status: 'completed',
            rawOutput: 'ok-content',
          },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello' } },
        },
      });
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: msg.params.sessionId,
          update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: ' world' } },
        },
      });
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: { stopReason: 'end_turn', usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 } },
      });
      return;
    }

    if (text === 'hang') {
      return;
    }

    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    return;
  }

  if (msg.method === 'session/cancel') {
    send({ jsonrpc: '2.0', id: msg.id, result: { cancelled: true } });
    return;
  }

  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: { closed: true } });
  }
});
`

describe('acpClient fake-subprocess & protocol tests', () => {
  it('performs full ACP initialize, session/new, session/load, streaming, tool calls, and ignores malformed stdout lines', async () => {
    const client = await spawnFakeAcpClient(STANDARD_FAKE_ACP_SERVER, {
      clientInfo: { name: 'tuff-test', version: '0.1.0' },
    })

    const protocolErrors: string[] = []
    client.on('protocol_error', (_err, rawLine) => {
      protocolErrors.push(rawLine)
    })

    try {
      expect(client.protocol).toBe('acp')
      expect(client.agentInfo).toEqual({ name: 'fake-acp', version: '2.0.0' })
      expect(client.capabilities?.loadSession).toBe(true)

      const session = await client.createSession({
        cwd: process.cwd(),
        model: 'claude-sonnet',
        reasoningEffort: 'high',
      })
      expect(session).toBeInstanceOf(AcpSession)
      expect(session.protocol).toBe('acp')
      expect(session.sessionId).toBe('sess-1')
      expect(session.currentModel).toBe('claude-sonnet')

      const events: CliRuntimeStreamEvent[] = []
      for await (const event of session.promptStream('malformed-and-stream')) {
        events.push(event)
      }

      expect(protocolErrors).toEqual(['not json noise', '12345'])
      expect(events).toEqual([
        expect.objectContaining({ type: 'thinking', text: ' step 1' }),
        expect.objectContaining({
          type: 'tool_call',
          toolCall: expect.objectContaining({
            toolCallId: 'tc-1',
            toolName: 'file.read',
            args: { path: 'a.ts' },
            isError: false,
          }),
        }),
        expect.objectContaining({
          type: 'tool_result',
          toolCall: expect.objectContaining({
            toolCallId: 'tc-1',
            result: 'ok-content',
            status: 'completed',
            isError: false,
          }),
        }),
        expect.objectContaining({ type: 'delta', text: 'Hello' }),
        expect.objectContaining({ type: 'delta', text: ' world' }),
        expect.objectContaining({
          type: 'usage',
          usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
        }),
      ])

      const resumed = await client.createSession({
        cwd: process.cwd(),
        resumeSessionId: 'sess-existing',
      })
      expect(resumed.sessionId).toBe('sess-existing')
      await resumed.close()
      await session.close()
    }
    finally {
      await client.close()
    }
  })

  it('bridges session/request_permission via onPermission (allow, reject, fail-closed on missing or throwing handler)', async () => {
    // 1. Approved once
    const received: CliPermissionRequest[] = []
    const client = await spawnFakeAcpClient(STANDARD_FAKE_ACP_SERVER, {
      onPermission: (req) => {
        received.push(req)
        return { approved: true, remember: false }
      },
    })

    try {
      const session = await client.createSession({ cwd: process.cwd() })
      const res1 = await session.prompt('trigger-permission')
      expect(received).toHaveLength(1)
      expect(received[0]).toMatchObject({
        sessionId: 'sess-1',
        protocol: 'acp',
        toolCallId: 'tc-perm',
        toolName: 'bash',
        riskHint: 'execute',
      })
      expect(res1.output).toBe('perm:{"outcome":"selected","optionId":"opt-allow-once"}')

      // 2. Reject once
      client.setPermissionHandler(() => ({ approved: false }))
      const res2 = await session.prompt('trigger-permission')
      expect(res2.output).toBe('perm:{"outcome":"selected","optionId":"opt-reject-once"}')

      // 3. Handler throws -> fail closed (cancelled)
      client.setPermissionHandler(() => {
        throw new Error('gateway unavailable')
      })
      const res3 = await session.prompt('trigger-permission')
      expect(res3.output).toBe('perm:{"outcome":"cancelled"}')

      // 4. No handler -> fail closed (cancelled)
      client.setPermissionHandler(null)
      const res4 = await session.prompt('trigger-permission')
      expect(res4.output).toBe('perm:{"outcome":"cancelled"}')
    }
    finally {
      await client.close()
    }
  })

  it('maps CliPermissionDecision to ACP outcomes strictly and fails closed if allow option absent', () => {
    const options = [
      { optionId: 'a1', name: 'Allow Once', kind: 'allow_once' },
      { optionId: 'a2', name: 'Allow Always', kind: 'allow_always' },
      { optionId: 'r1', name: 'Reject Once', kind: 'reject_once' },
    ]
    expect(mapDecisionToAcpPermissionResult({ approved: true, remember: true }, options)).toEqual({
      outcome: { outcome: 'selected', optionId: 'a2' },
    })
    expect(mapDecisionToAcpPermissionResult({ approved: false, cancelled: true }, options)).toEqual({
      outcome: { outcome: 'cancelled' },
    })
    expect(mapDecisionToAcpPermissionResult({ approved: true }, [{ optionId: 'r1', name: 'Reject', kind: 'reject_once' }])).toEqual({
      outcome: { outcome: 'cancelled' },
    })
  })

  it('times out initialize cleanly and terminates hung child process', async () => {
    const hungScript = `setInterval(() => {}, 10000);`
    await expect(
      spawnFakeAcpClient(hungScript, { initTimeoutMs: 60, label: 'Hung ACP' }),
    ).rejects.toThrow('Hung ACP initialize timed out after 60ms')
  })

  it('aborts promptStream via AbortSignal and escalates SIGTERM -> SIGKILL for stubborn child process', async () => {
    const stubbornScript = `
process.on('SIGTERM', () => { /* ignore SIGTERM */ });
setInterval(() => {}, 10000);
${STANDARD_FAKE_ACP_SERVER}
`
    const client = await spawnFakeAcpClient(stubbornScript)
    const session = await client.createSession({ cwd: process.cwd() })

    const controller = new AbortController()
    const streamTask = (async () => {
      const collected: CliRuntimeStreamEvent[] = []
      for await (const ev of session.promptStream('hang', { signal: controller.signal })) {
        collected.push(ev)
      }
      return collected
    })()

    await new Promise(resolve => setTimeout(resolve, 25))
    controller.abort()
    const collected = await streamTask
    expect(collected).toEqual([])

    let closedSignal: NodeJS.Signals | null = null
    client.on('close', (_code, signal) => {
      closedSignal = signal
    })

    const start = Date.now()
    await client.close()
    const elapsed = Date.now() - start
    expect(client.isClosed()).toBe(true)
    // Should wait ~150ms SIGTERM grace, then SIGKILL promptly (well under 2s)
    expect(elapsed).toBeGreaterThanOrEqual(120)
    expect(elapsed).toBeLessThan(2_000)
    // Child was killed via SIGKILL
    expect(closedSignal === 'SIGKILL' || closedSignal === null).toBe(true)
  })

  it('keeps OmpAcpClient and OmpAcpSession backwards compatible as AcpClient/AcpSession subclasses', async () => {
    const proc = spawn(process.execPath, ['-e', STANDARD_FAKE_ACP_SERVER], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const client = new OmpAcpClient(proc)
    try {
      expect(client).toBeInstanceOf(AcpClient)
      const init = await client.initialize()
      expect(init.agentInfo.name).toBe('fake-acp')
      const session = await client.createSession({ cwd: process.cwd() })
      expect(session).toBeInstanceOf(OmpAcpSession)
      expect(session).toBeInstanceOf(AcpSession)
    }
    finally {
      await client.close()
    }
  })

  it('sends clientCapabilities on initialize when provided and omits it when absent', async () => {
    const caps: AcpClientCapabilities = {
      fs: { readTextFile: true, writeTextFile: true },
      terminal: true,
    }

    // 1. Direct initialize without capabilities omits clientCapabilities
    const procDefault = spawn(process.execPath, ['-e', STANDARD_FAKE_ACP_SERVER], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const defaultClient = new AcpClient(procDefault)
    try {
      const res = (await defaultClient.initialize({ name: 'tuff-default', version: '1.0.0' })) as unknown as {
        echoInitParams: Record<string, unknown>
      }
      expect(res.echoInitParams).toEqual({
        protocolVersion: 1,
        clientInfo: { name: 'tuff-default', version: '1.0.0' },
      })
      expect('clientCapabilities' in res.echoInitParams).toBe(false)
    }
    finally {
      await defaultClient.close()
    }

    // 2. Direct initialize with 3rd-argument clientCapabilities includes it
    const procWithCaps = spawn(process.execPath, ['-e', STANDARD_FAKE_ACP_SERVER], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    const capsClient = new AcpClient(procWithCaps)
    try {
      const res = (await capsClient.initialize({ name: 'tuff-herdr', version: '1.0.0' }, 5_000, caps)) as unknown as {
        echoInitParams: Record<string, unknown>
      }
      expect(res.echoInitParams).toEqual({
        protocolVersion: 1,
        clientInfo: { name: 'tuff-herdr', version: '1.0.0' },
        clientCapabilities: caps,
      })
    }
    finally {
      await capsClient.close()
    }

    // 3. AcpClient.spawn forwards clientCapabilities when provided and omits when absent
    const spawnedWithCaps = await spawnFakeAcpClient(STANDARD_FAKE_ACP_SERVER, {
      clientCapabilities: caps,
    })
    const spawnedWithoutCaps = await spawnFakeAcpClient(STANDARD_FAKE_ACP_SERVER)
    try {
      const reinitWithCaps = (await spawnedWithCaps.initialize(
        { clientInfo: { name: 'spawn-caps', version: '1.0.0' }, clientCapabilities: caps },
      )) as unknown as { echoInitParams: Record<string, unknown> }
      expect(reinitWithCaps.echoInitParams.clientCapabilities).toEqual(caps)

      const reinitWithoutCaps = (await spawnedWithoutCaps.initialize(
        { clientInfo: { name: 'spawn-none', version: '1.0.0' } },
      )) as unknown as { echoInitParams: Record<string, unknown> }
      expect('clientCapabilities' in reinitWithoutCaps.echoInitParams).toBe(false)
    }
    finally {
      await spawnedWithCaps.close()
      await spawnedWithoutCaps.close()
    }
  })

  it('routes incoming fs/* and terminal/* JSON-RPC requests cleanly to requestHandler', async () => {
    const capabilityBridgeServer = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, terminal: false });
let activePromptId = null;
const pendingIds = [
  { id: 'req-read', method: 'fs/read_text_file', params: { sessionId: 'sess-cap', path: '/repo/a.ts', line: 1, limit: 20 } },
  { id: 'req-write', method: 'fs/write_text_file', params: { sessionId: 'sess-cap', path: '/repo/b.ts', content: 'export const x = 1\\n' } },
  { id: 'req-create', method: 'terminal/create', params: { sessionId: 'sess-cap', command: 'echo', args: ['hi'], cwd: '/repo', outputByteLimit: 4096 } },
  { id: 'req-output', method: 'terminal/output', params: { sessionId: 'sess-cap', terminalId: 'term-1' } },
  { id: 'req-wait', method: 'terminal/wait_for_exit', params: { sessionId: 'sess-cap', terminalId: 'term-1' } },
  { id: 'req-kill', method: 'terminal/kill', params: { sessionId: 'sess-cap', terminalId: 'term-1' } },
  { id: 'req-release', method: 'terminal/release', params: { sessionId: 'sess-cap', terminalId: 'term-1' } },
];
const replies = {};

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

function sendNext() {
  const next = pendingIds.shift();
  if (!next) {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess-cap',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: JSON.stringify(replies) },
        },
      },
    });
    const promptId = activePromptId;
    activePromptId = null;
    send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
    return;
  }
  send({ jsonrpc: '2.0', id: next.id, method: next.method, params: next.params });
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.id && !msg.method) {
    replies[msg.id] = { hasResult: 'result' in msg, result: msg.result, error: msg.error };
    sendNext();
    return;
  }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentInfo: { name: 'cap-agent', version: '1.0.0' } } });
    return;
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'sess-cap', configOptions: [] } });
    return;
  }
  if (msg.method === 'session/prompt') {
    activePromptId = msg.id;
    sendNext();
    return;
  }
  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: { closed: true } });
  }
});
`

    const handledMethods: string[] = []
    const client = await spawnFakeAcpClient(capabilityBridgeServer, {
      clientCapabilities: {
        fs: { readTextFile: true, writeTextFile: true },
        terminal: true,
      },
      onRequest: async (method, params) => {
        handledMethods.push(method)
        switch (method) {
          case 'fs/read_text_file':
            expect(params).toEqual({ sessionId: 'sess-cap', path: '/repo/a.ts', line: 1, limit: 20 })
            return { content: 'line 1\n' }
          case 'fs/write_text_file':
            expect(params).toEqual({ sessionId: 'sess-cap', path: '/repo/b.ts', content: 'export const x = 1\n' })
            return {}
          case 'terminal/create':
            expect(params).toMatchObject({ sessionId: 'sess-cap', command: 'echo', args: ['hi'] })
            return { terminalId: 'term-1' }
          case 'terminal/output':
            return { output: 'hi\n', truncated: false, exitStatus: null }
          case 'terminal/wait_for_exit':
            return { exitCode: 0, signal: null }
          case 'terminal/kill':
            return undefined
          case 'terminal/release':
            return {}
          default:
            throw Object.assign(new Error(`Unsupported method: ${method}`), { code: -32601 })
        }
      },
    })

    try {
      const session = await client.createSession({ cwd: process.cwd() })
      const res = await session.prompt('run-capabilities')
      const replies = JSON.parse(res.output) as Record<string, { hasResult: boolean, result: unknown, error?: unknown }>

      expect(handledMethods).toEqual([
        'fs/read_text_file',
        'fs/write_text_file',
        'terminal/create',
        'terminal/output',
        'terminal/wait_for_exit',
        'terminal/kill',
        'terminal/release',
      ])
      expect(replies['req-read']).toEqual({ hasResult: true, result: { content: 'line 1\n' } })
      expect(replies['req-write']).toEqual({ hasResult: true, result: {} })
      expect(replies['req-create']).toEqual({ hasResult: true, result: { terminalId: 'term-1' } })
      expect(replies['req-output']).toEqual({ hasResult: true, result: { output: 'hi\n', truncated: false, exitStatus: null } })
      expect(replies['req-wait']).toEqual({ hasResult: true, result: { exitCode: 0, signal: null } })
      // undefined return is normalized to valid JSON-RPC 2.0 `result: null`
      expect(replies['req-kill']).toEqual({ hasResult: true, result: null })
      expect(replies['req-release']).toEqual({ hasResult: true, result: {} })
      await session.close()
    }
    finally {
      await client.close()
    }
  })

  it('forwards arbitrary ACP spawn args verbatim and handles set_model fallback, array content blocks, and snake_case usage', async () => {
    expect(CLI_RUNTIME_KINDS).toEqual([
      'omp',
      'codex',
      'claude',
      'antigravity',
      'opencode',
      'gemini',
      'kiro',
      'cursor',
    ])

    const quirkyServer = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, terminal: false });
const cliArgs = process.argv.slice(1);
let selectedModel = null;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: String(msg.id),
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'quirky-acp', version: '1.2.3' },
      },
    });
    return;
  }

  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'q-1' } });
    return;
  }

  if (msg.method === 'session/set_config_option') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32601, message: 'Method not found: session/set_config_option' },
    });
    return;
  }

  if (msg.method === 'session/set_model') {
    selectedModel = msg.params?.modelId ?? null;
    send({ jsonrpc: '2.0', id: msg.id, result: { ok: true } });
    return;
  }

  if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: 'agent_thought_chunk',
          content: [{ type: 'text', text: 'plan:' }, { type: 'text', text: selectedModel || 'none' }],
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: [{ type: 'text', text: 'args=' + cliArgs.join(',') }],
        },
      },
    });
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        stopReason: 'end_turn',
        usage: { input_tokens: 7, output_tokens: 3, total_tokens: 10, cached_read_tokens: 2 },
      },
    });
    return;
  }

  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: { closed: true } });
  }
});
`
    const client = await AcpClient.spawn({
      executablePath: process.execPath,
      args: ['-e', quirkyServer, '--', '--experimental-acp', '--stdio'],
      label: 'gemini-acp',
    })
    try {
      expect(client.agentInfo).toEqual({ name: 'quirky-acp', version: '1.2.3' })
      const session = await client.createSession({
        cwd: process.cwd(),
        model: 'gemini-2.5-pro',
      })
      expect(session.currentModel).toBe('gemini-2.5-pro')

      const events: CliRuntimeStreamEvent[] = []
      for await (const event of session.promptStream('hello')) {
        events.push(event)
      }
      expect(events).toEqual([
        expect.objectContaining({ type: 'thinking', text: 'plan:gemini-2.5-pro' }),
        expect.objectContaining({ type: 'delta', text: 'args=--experimental-acp,--stdio' }),
        expect.objectContaining({
          type: 'usage',
          usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10, cacheReadTokens: 2 },
        }),
      ])
      await session.close()
    }
    finally {
      await client.close()
    }
  })

  it('rejects null initialize results in AcpClient.spawn() and closes the child process', async () => {
    const nullInitServer = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  const msg = JSON.parse(line.trim());
  if (msg.method === 'initialize') {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: null }) + '\\n');
  }
});
`
    await expect(
      AcpClient.spawn({
        executablePath: process.execPath,
        args: ['-e', nullInitServer],
        label: 'null-init-acp',
      }),
    ).rejects.toMatchObject({
      code: 'PROTOCOL_INVALID',
      message: expect.stringContaining('initialize returned invalid result'),
    })
  })

  it('validates prompt results, preserves stopReason, and rejects null or stopReason-less results before ending stream', async () => {
    const edgePromptServer = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, terminal: false });
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
    return;
  }
  if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'edge-1',
        modes: { currentModeId: 'agent', availableModes: [{ id: 'agent' }, { id: 'plan' }] },
      },
    });
    return;
  }
  if (msg.method === 'session/set_mode') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'session/prompt') {
    const text = msg.params?.prompt?.[0]?.text || '';
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'partial-' + text },
        },
      },
    });
    if (text === 'null-result') {
      send({ jsonrpc: '2.0', id: msg.id, result: null });
    }
    else if (text === 'missing-stop') {
      send({ jsonrpc: '2.0', id: msg.id, result: {} });
    }
    else if (text === 'max-tokens') {
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'max_tokens' } });
    }
    else {
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    }
  }
});
`
    const client = await AcpClient.spawn({
      executablePath: process.execPath,
      args: ['-e', edgePromptServer],
      label: 'edge-acp',
    })
    try {
      expect(client.agentInfo).toBeUndefined()
      const session = await client.createSession({ cwd: process.cwd() })
      expect(session.modes?.currentModeId).toBe('agent')
      await session.setMode('plan')
      expect(session.modes?.currentModeId).toBe('plan')

      // Valid end_turn without usage succeeds and preserves stopReason.
      const okEvents: CliRuntimeStreamEvent[] = []
      for await (const ev of session.promptStream('ok')) {
        okEvents.push(ev)
      }
      expect(okEvents).toEqual([expect.objectContaining({ type: 'delta', text: 'partial-ok' })])
      expect(session.lastStopReason).toBe('end_turn')

      // max_tokens preserves stopReason across promptStream boundary.
      const truncatedEvents: CliRuntimeStreamEvent[] = []
      for await (const ev of session.promptStream('max-tokens')) {
        truncatedEvents.push(ev)
      }
      expect(truncatedEvents).toEqual([
        expect.objectContaining({ type: 'delta', text: 'partial-max-tokens' }),
      ])
      expect(session.lastStopReason).toBe('max_tokens')

      // result: null rejects instead of ending normally.
      await expect(async () => {
        for await (const _ev of session.promptStream('null-result')) {
          // consume
        }
      }).rejects.toMatchObject({ code: 'PROTOCOL_INVALID' })

      // result without stopReason also rejects.
      await expect(async () => {
        for await (const _ev of session.promptStream('missing-stop')) {
          // consume
        }
      }).rejects.toMatchObject({ code: 'PROTOCOL_INVALID' })
    }
    finally {
      await client.close()
    }
  })

  it('normalizes OMP camelCase cachedReadTokens/cachedWriteTokens and cost.amount/currency', () => {
    expect(normalizeAcpUsage({
      inputTokens: 120,
      outputTokens: 30,
      totalTokens: 150,
      cachedReadTokens: 80,
      cachedWriteTokens: 15,
      cost: { amount: 0.0042, currency: 'USD' },
    })).toEqual({
      inputTokens: 120,
      outputTokens: 30,
      totalTokens: 150,
      cacheReadTokens: 80,
      cacheWriteTokens: 15,
      cost: { total: 0.0042, currency: 'USD' },
    })

    // Top-level cost fallback when update.usage omits cost
    expect(normalizeAcpUsage(
      { inputTokens: 10, outputTokens: 5, totalTokens: 15 },
      { amount: 0.001, currency: 'USD' },
    )).toEqual({
      inputTokens: 10,
      outputTokens: 5,
      totalTokens: 15,
      cost: { total: 0.001, currency: 'USD' },
    })

    // Cost-only ACP usage_update notification
    expect(normalizeAcpUsage({ used: 5000, size: 200000, cost: { amount: 0.012 } })).toEqual({
      cost: { total: 0.012 },
    })
  })

  it('updates configOptions immediately on set_config_option, emits structured ACP metadata/plan events, exposes steering & loadSession(sessionId, cwd, mcpServers)', async () => {
    const richAcpServer = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, terminal: false });

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

const initialConfig = [
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] },
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'model-a', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }] },
];

const expandedConfigAfterModelB = [
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'plan', name: 'Plan' }] },
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'model-b', options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }] },
  { id: 'thinking', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'auto', options: [{ value: 'auto', name: 'Auto' }, { value: 'max', name: 'Max' }] },
];

let currentConfig = initialConfig;

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'omp', version: '18.16.0' },
        agentCapabilities: { loadSession: true },
        _meta: { steering: { supported: true } },
      },
    });
    return;
  }

  if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: 'omp-sess-1',
        configOptions: initialConfig,
        modes: {
          currentModeId: 'default',
          availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }],
        },
      },
    });
    // Emit available_commands_update right after session/new (before any prompt)
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'omp-sess-1',
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [
            { name: 'model', description: 'Show current model' },
            { name: 'switch', description: 'Switch model', input: { hint: '[model]' } },
          ],
        },
      },
    });
    return;
  }

  if (msg.method === 'session/load') {
    // Emit buffered update before response to verify zero-race capture
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'resume-cmd', description: 'Loaded command' }],
        },
      },
    });
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: msg.params.sessionId,
        configOptions: expandedConfigAfterModelB,
        modes: {
          currentModeId: 'plan',
          availableModes: [{ id: 'default', name: 'Default' }, { id: 'plan', name: 'Plan' }],
        },
      },
    });
    return;
  }

  if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'model' && msg.params.value === 'model-b') {
      currentConfig = expandedConfigAfterModelB;
    } else {
      currentConfig = currentConfig.map((opt) =>
        opt.id === msg.params.configId ? { ...opt, currentValue: msg.params.value } : opt
      );
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: currentConfig } });
    return;
  }

  if (msg.method === 'session/set_mode') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }

  if (msg.method === 'session/prompt') {
    const sid = msg.params.sessionId;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'current_mode_update',
          currentModeId: 'plan',
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: currentConfig.map((opt) =>
            opt.id === 'mode' ? { ...opt, currentValue: 'plan' } : opt
          ),
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'plan', description: 'Plan mode' }],
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'plan',
          entries: [
            { content: 'Inspect files', priority: 'high', status: 'completed' },
            { content: 'Apply fix', priority: 'medium', status: 'in_progress' },
          ],
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: sid,
        update: {
          sessionUpdate: 'usage_update',
          usage: {
            inputTokens: 200,
            outputTokens: 50,
            totalTokens: 250,
            cachedReadTokens: 140,
            cost: { amount: 0.0085, currency: 'USD' },
          },
        },
      },
    });
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { stopReason: 'end_turn' },
    });
    return;
  }

  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: { closed: true } });
  }
});
`
    const client = await spawnFakeAcpClient(richAcpServer)
    try {
      expect(client.supportsSteering).toBe(true)

      // Switching to model-b dynamically introduces the `thinking` option before reasoningEffort='max' is set!
      const session = await client.createSession({
        cwd: process.cwd(),
        model: 'model-b',
        reasoningEffort: 'max',
      })
      expect(session.nativeSessionId).toBe('omp-sess-1')
      expect(session.supportsSteering).toBe(true)
      expect(session.currentModel).toBe('model-b')
      expect(session.getConfigOptions()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: 'model', currentValue: 'model-b' }),
          expect.objectContaining({ id: 'thinking', currentValue: 'max' }),
        ]),
      )

      // Wait briefly for post-session/new available_commands_update notification
      await new Promise(resolve => setTimeout(resolve, 25))
      expect(session.getAvailableCommands()).toEqual([
        { name: 'model', description: 'Show current model' },
        { name: 'switch', description: 'Switch model', input: { hint: '[model]' } },
      ])

      const events: CliRuntimeStreamEvent[] = []
      for await (const ev of session.promptStream('run-structured')) {
        events.push(ev)
      }

      expect(events).toEqual([
        expect.objectContaining({
          type: 'current_mode_update',
          currentModeId: 'plan',
          modes: expect.objectContaining({ currentModeId: 'plan' }),
        }),
        expect.objectContaining({
          type: 'config_option_update',
          configOptions: expect.arrayContaining([
            expect.objectContaining({ id: 'mode', currentValue: 'plan' }),
          ]),
        }),
        expect.objectContaining({
          type: 'available_commands_update',
          availableCommands: [{ name: 'plan', description: 'Plan mode' }],
        }),
        expect.objectContaining({
          type: 'plan',
          entries: [
            { content: 'Inspect files', priority: 'high', status: 'completed' },
            { content: 'Apply fix', priority: 'medium', status: 'in_progress' },
          ],
        }),
        expect.objectContaining({
          type: 'usage',
          usage: {
            inputTokens: 200,
            outputTokens: 50,
            totalTokens: 250,
            cacheReadTokens: 140,
            cost: { total: 0.0085, currency: 'USD' },
          },
        }),
      ])
      expect(session.getModes()?.currentModeId).toBe('plan')
      expect(session.getAvailableCommands()).toEqual([{ name: 'plan', description: 'Plan mode' }])

      // Positional loadSession(sessionId, cwd, mcpServers) restores persisted session & buffered commands
      const loaded = await client.loadSession('omp-persisted-42', process.cwd(), [])
      expect(loaded.sessionId).toBe('omp-persisted-42')
      expect(loaded.nativeSessionId).toBe('omp-persisted-42')
      expect(loaded.supportsSteering).toBe(true)
      expect(loaded.getModes()?.currentModeId).toBe('plan')
      expect(loaded.getConfigOptions()).toEqual([
        expect.objectContaining({ id: 'mode', currentValue: 'default' }),
        expect.objectContaining({ id: 'model', currentValue: 'model-b' }),
        expect.objectContaining({ id: 'thinking', currentValue: 'auto' }),
      ])
      expect(loaded.getAvailableCommands()).toEqual([
        { name: 'resume-cmd', description: 'Loaded command' },
      ])

      const updatedOpts = await loaded.setConfigOption('thinking', 'max')
      expect(updatedOpts).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: 'thinking', currentValue: 'max' })]),
      )

      await loaded.close()
      await session.close()
    }
    finally {
      await client.close()
    }
  })

  it('sends session/steer when _meta.steering.supported is true, rejects when false, and downgrades on -32601', async () => {
    const steerServer = `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, terminal: false });
const seenSteers = [];
let rejectSteerWithMethodNotFound = false;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\\n');
}

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'steer-acp', version: '1.0.0' },
        _meta: { steering: { supported: true } },
      },
    });
    return;
  }

  if (msg.method === 'session/new') {
    const unsupported = Boolean(msg.params && msg.params._meta && msg.params._meta.forceNoSteer);
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId: unsupported ? 'sess-no-steer' : 'sess-steer',
        _meta: { steering: { supported: !unsupported } },
      },
    });
    return;
  }

  if (msg.method === 'session/steer') {
    if (rejectSteerWithMethodNotFound) {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        error: { code: -32601, message: 'Method not found: session/steer' },
      });
      return;
    }
    seenSteers.push(msg.params);
    send({ jsonrpc: '2.0', id: msg.id, result: { accepted: true } });
    return;
  }

  if (msg.method === 'session/prompt') {
    const text = msg.params?.prompt?.[0]?.text ?? '';
    if (text === 'toggle-missing') {
      rejectSteerWithMethodNotFound = true;
    }
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: JSON.stringify(seenSteers) },
        },
      },
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    return;
  }

  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: { closed: true } });
  }
});
`
    const client = await spawnFakeAcpClient(steerServer)
    try {
      const supported = await client.createSession({ cwd: process.cwd() })
      expect(supported.supportsSteering).toBe(true)

      await supported.steer('Focus on auth tests first')
      const res = await supported.prompt('echo')
      expect(JSON.parse(res.output)).toEqual([
        {
          sessionId: 'sess-steer',
          prompt: [{ type: 'text', text: 'Focus on auth tests first' }],
        },
      ])

      // Server rejecting with -32601 downgrades supportsSteering to false.
      await supported.prompt('toggle-missing')
      await expect(supported.steer('Second steer')).rejects.toThrow(/Method not found/)
      expect(supported.supportsSteering).toBe(false)

      const unsupported = await client.createSession({
        cwd: process.cwd(),
        _meta: { forceNoSteer: true },
      })
      expect(unsupported.supportsSteering).toBe(false)
      await expect(unsupported.steer('Nope')).rejects.toThrow(/does not support mid-turn steering/)

      await unsupported.close()
      await supported.close()
    }
    finally {
      await client.close()
    }
  })

  it('enforces mcpCapabilities.http on session/new & session/load and exposes honest httpMcpStatus', async () => {
    const makeMcpServerScript = (mcpCapsJson: string) => `
const readline = require('node:readline');
const rl = readline.createInterface({ input: process.stdin, terminal: false });
function send(obj) { process.stdout.write(JSON.stringify(obj) + '\\n'); }
const receivedMcp = [];

rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentInfo: { name: 'acp-mcp-test', version: '1.0.0' },
        agentCapabilities: { loadSession: true, ${mcpCapsJson} },
      },
    });
    return;
  }
  if (msg.method === 'session/new' || msg.method === 'session/load') {
    receivedMcp.push({ method: msg.method, mcpServers: msg.params.mcpServers });
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: msg.params.sessionId || 'sess-mcp' } });
    return;
  }
  if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: msg.params.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: JSON.stringify(receivedMcp) },
        },
      },
    });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
    return;
  }
  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: { closed: true } });
  }
});
`
    const mixedServers = [
      { name: 'tuff-orchestrator', type: 'http' as const, url: 'http://127.0.0.1:41234/mcp' },
      { name: 'local-stdio', type: 'stdio' as const, command: '/usr/bin/mcp-stdio' },
    ]

    // 1. Explicitly unsupported HTTP MCP -> filters HTTP server, keeps stdio, emits event
    const unsupportedClient = await spawnFakeAcpClient(makeMcpServerScript('mcpCapabilities: { http: false }'))
    try {
      expect(unsupportedClient.httpMcpStatus).toBe('unsupported')
      expect(unsupportedClient.supportsHttpMcp).toBe(false)
      const filteredEvents: unknown[] = []
      unsupportedClient.on('mcp_servers_filtered', payload => filteredEvents.push(payload))

      const created = await unsupportedClient.createSession({ cwd: process.cwd(), mcpServers: mixedServers })
      const loaded = await unsupportedClient.loadSession('sess-mcp', process.cwd(), mixedServers)
      const res = await loaded.prompt('inspect')
      const seen = JSON.parse(res.output) as Array<{ method: string, mcpServers: Array<{ name: string }> }>
      expect(seen).toHaveLength(2)
      expect(seen[0]?.mcpServers.map(s => s.name)).toEqual(['local-stdio'])
      expect(seen[1]?.mcpServers.map(s => s.name)).toEqual(['local-stdio'])
      expect(filteredEvents).toHaveLength(2)
      await created.close()
    }
    finally {
      await unsupportedClient.close()
    }

    // 2. Explicitly supported HTTP MCP -> passes all servers through verbatim
    const supportedClient = await spawnFakeAcpClient(makeMcpServerScript('mcpCapabilities: { http: true }'))
    try {
      expect(supportedClient.httpMcpStatus).toBe('supported')
      expect(supportedClient.supportsHttpMcp).toBe(true)
      const created = await supportedClient.createSession({ cwd: process.cwd(), mcpServers: mixedServers })
      const res = await created.prompt('inspect')
      const seen = JSON.parse(res.output) as Array<{ method: string, mcpServers: Array<{ name: string }> }>
      expect(seen[0]?.mcpServers.map(s => s.name)).toEqual(['tuff-orchestrator', 'local-stdio'])
      await created.close()
    }
    finally {
      await supportedClient.close()
    }

    // 3. Omitted mcpCapabilities -> reports unknown (never falsely claims supported)
    const unknownClient = await spawnFakeAcpClient(makeMcpServerScript(''))
    try {
      expect(unknownClient.httpMcpStatus).toBe('unknown')
      expect(unknownClient.supportsHttpMcp).toBeUndefined()
    }
    finally {
      await unknownClient.close()
    }
  })
})
