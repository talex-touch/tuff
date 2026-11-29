import { afterEach, describe, expect, it, vi } from 'vitest'
import providerPatchHandler from '../server/api/admin/ai/providers/[id].patch'
import providerCheckHandler from '../server/api/admin/ai/providers/[id]/check.post'
import providerIdModelsHandler from '../server/api/admin/ai/providers/[id]/models.post'
import providersPostHandler from '../server/api/admin/ai/providers/index.post'
import providerModelsHandler from '../server/api/admin/ai/providers/models.post'
import providerTestHandler from '../server/api/admin/ai/providers/test.post'
import {
  assertHttpBaseUrl,
  buildLlmProtocolEndpoint,
  invokeLlmWithAutoAdapt,
  resolveLlmProtocolCandidates,
  streamLlmWithAutoAdapt,
} from '../server/utils/llmProtocolAdapter'
import {
  buildSessionCookieHeader,
  createMemoryKv,
  createSqliteD1Database,
  createTestEvent,
  seedTestUser,
} from './helpers/test-runtime'

afterEach(() => {
  vi.restoreAllMocks()
})

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks)
        controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream' },
  })
}

describe('LLM protocol auto-adaptation (completions / responses / messages)', () => {
  it('normalizes base URLs across suffixes, versioned paths, and rejects non-HTTP URLs', () => {
    expect(buildLlmProtocolEndpoint('https://api.openai.com', 'openai-compatible')).toBe('https://api.openai.com/v1/chat/completions')
    expect(buildLlmProtocolEndpoint('https://api.openai.com/v1/', 'openai-responses')).toBe('https://api.openai.com/v1/responses')
    expect(buildLlmProtocolEndpoint('https://api.anthropic.com/v1/messages', 'anthropic-messages')).toBe('https://api.anthropic.com/v1/messages')
    expect(buildLlmProtocolEndpoint('https://proxy.example.com/custom/responses', 'openai-responses')).toBe('https://proxy.example.com/custom/responses')
    expect(buildLlmProtocolEndpoint('https://open.bigmodel.cn/api/paas/v4', 'openai-compatible')).toBe('https://open.bigmodel.cn/api/paas/v4/chat/completions')

    expect(() => assertHttpBaseUrl('')).toThrow()
    expect(() => assertHttpBaseUrl('javascript:alert(1)')).toThrow()
    expect(() => assertHttpBaseUrl('file:///etc/passwd')).toThrow()
  })

  it('orders protocol candidates intelligently from endpoint, model, and explicit adapter hints', () => {
    expect(resolveLlmProtocolCandidates({
      adapterKey: 'llm-auto',
      endpoint: 'https://api.anthropic.com',
      model: 'claude-sonnet-4-5',
    })).toEqual(['anthropic-messages', 'openai-compatible', 'openai-responses'])

    expect(resolveLlmProtocolCandidates({
      adapterKey: 'llm-auto',
      endpoint: 'https://relay.example.com/v1/responses',
      model: 'gpt-5-codex',
    })).toEqual(['openai-responses', 'openai-compatible', 'anthropic-messages'])

    expect(resolveLlmProtocolCandidates({
      adapterKey: 'openai-compatible',
      autoAdapt: false,
    })).toEqual(['openai-compatible'])
  })

  it('auto-adapts from /chat/completions to /responses when upstream requires Responses API', async () => {
    const seenUrls: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      seenUrls.push(url)
      if (url.endsWith('/chat/completions')) {
        return jsonResponse({ error: { message: 'This model is only supported in v1/responses.' } }, 400)
      }
      if (url.endsWith('/responses')) {
        return jsonResponse({
          id: 'resp_123',
          model: 'gpt-5-mini',
          output_text: 'pong',
          usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
        })
      }
      return jsonResponse({ error: 'unexpected' }, 500)
    })

    const result = await invokeLlmWithAutoAdapt({
      adapterKey: 'llm-auto',
      endpoint: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-5-mini',
      messages: [{ role: 'user', content: 'ping' }],
    })

    expect(seenUrls).toEqual([
      'https://relay.example.com/v1/chat/completions',
      'https://relay.example.com/v1/responses',
    ])
    expect(result.protocol).toBe('openai-responses')
    expect(result.content).toBe('pong')
    expect(result.usage.totalTokens).toBe(12)
    expect(result.attempts).toHaveLength(2)
    expect(result.attempts[0]?.ok).toBe(false)
    expect(result.attempts[1]?.ok).toBe(true)
  })

  it('auto-adapts across completions & responses down to Anthropic /messages with x-api-key', async () => {
    const calls: Array<{ url: string, headers: Headers }> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      calls.push({ url, headers })
      if (url.endsWith('/chat/completions') || url.endsWith('/responses')) {
        return jsonResponse({ error: { message: 'Not Found' } }, 404)
      }
      if (url.endsWith('/messages')) {
        expect(headers.get('x-api-key')).toBe('sk-ant-test')
        expect(headers.get('anthropic-version')).toBe('2023-06-01')
        return jsonResponse({
          id: 'msg_456',
          model: 'custom-claude-gateway',
          content: [{ type: 'text', text: 'pong from messages' }],
          usage: { input_tokens: 8, output_tokens: 4 },
        })
      }
      return jsonResponse({}, 500)
    })

    const result = await invokeLlmWithAutoAdapt({
      adapterKey: 'llm-auto',
      endpoint: 'https://gw.example.com',
      apiKey: 'sk-ant-test',
      model: 'custom-claude-gateway',
      messages: [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'ping' },
      ],
    })

    expect(result.protocol).toBe('anthropic-messages')
    expect(result.content).toBe('pong from messages')
    expect(result.usage.totalTokens).toBe(12)
    expect(calls.map(c => c.url)).toEqual([
      'https://gw.example.com/v1/chat/completions',
      'https://gw.example.com/v1/responses',
      'https://gw.example.com/v1/messages',
    ])
  })

  it('does not swallow 500 or 429 upstream failures by falling back across protocols', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      jsonResponse({ error: { message: 'Rate limit exceeded' } }, 429),
    )

    await expect(invokeLlmWithAutoAdapt({
      adapterKey: 'llm-auto',
      endpoint: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'ping' }],
    })).rejects.toThrow(/429/)

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('streams SSE and auto-adapts across completions, responses, and messages', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.endsWith('/chat/completions'))
        return jsonResponse({ error: 'Not Found' }, 404)
      if (url.endsWith('/responses')) {
        return sseResponse([
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hello "}\n\n',
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"world"}\n\n',
          'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_s1","model":"gpt-5","usage":{"input_tokens":5,"output_tokens":2,"total_tokens":7}}}\n\n',
        ])
      }
      return jsonResponse({}, 500)
    })

    const deltas: string[] = []
    let finalProtocol = ''
    for await (const chunk of streamLlmWithAutoAdapt({
      adapterKey: 'llm-auto',
      endpoint: 'https://relay.example.com/v1',
      apiKey: 'sk-test',
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      if (chunk.delta)
        deltas.push(chunk.delta)
      if (chunk.done)
        finalProtocol = chunk.protocol
    }

    expect(deltas.join('')).toBe('Hello world')
    expect(finalProtocol).toBe('openai-responses')

    // Anthropic Messages SSE
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(sseResponse([
      'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_s1","model":"claude-sonnet-4-5","usage":{"input_tokens":11,"output_tokens":0}}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Hi "}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"Claude"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":3}}\n\n',
      'event: message_stop\ndata: {"type":"message_stop"}\n\n',
    ]))

    const antDeltas: string[] = []
    let totalTokens = 0
    for await (const chunk of streamLlmWithAutoAdapt({
      adapterKey: 'anthropic-messages',
      endpoint: 'https://api.anthropic.com',
      apiKey: 'sk-ant',
      model: 'claude-sonnet-4-5',
      messages: [{ role: 'user', content: 'hi' }],
    })) {
      if (chunk.delta)
        antDeltas.push(chunk.delta)
      if (chunk.done)
        totalTokens = chunk.usage?.totalTokens ?? 0
    }

    expect(antDeltas.join('')).toBe('Hi Claude')
    expect(totalTokens).toBe(14)
  })
})

describe('Admin AI provider models discovery, live test, and adapterKey edit regression', () => {
  it('fetches models for draft & saved providers, tests live before/after save, and blocks non-admins', async () => {
    const db = createSqliteD1Database()
    const kv = createMemoryKv()
    const admin = await seedTestUser(db, { email: 'admin@example.com', role: 'admin' })
    const user = await seedTestUser(db, { email: 'member@example.com', role: 'user' })
    const adminCookie = await buildSessionCookieHeader({ userId: admin.id, email: admin.email, role: 'admin' })
    const userCookie = await buildSessionCookieHeader({ userId: user.id, email: user.email, role: 'user' })

    // 1. Non-admin rejected with 403
    await expect(providerModelsHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/admin/ai/providers/models',
      headers: { cookie: userCookie },
      body: { endpoint: 'https://api.openai.com/v1', apiKey: 'sk-1' },
    }))).rejects.toMatchObject({ statusCode: 403 })

    await expect(providerTestHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/admin/ai/providers/test',
      headers: { cookie: userCookie },
      body: { endpoint: 'https://api.openai.com/v1', apiKey: 'sk-1', model: 'gpt-4o-mini' },
    }))).rejects.toMatchObject({ statusCode: 403 })

    // 2. Draft model discovery auto-adapts Bearer -> x-api-key for Anthropic gateway
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      if (url.endsWith('/v1/models')) {
        if (headers.get('x-api-key') === 'sk-draft-secret') {
          return jsonResponse({ data: [{ id: 'claude-sonnet-4-5' }, { id: 'claude-haiku-4-5' }, { id: 'claude-sonnet-4-5' }] })
        }
        return jsonResponse({ error: { message: 'x-api-key required' } }, 401)
      }
      if (url.endsWith('/v1/chat/completions'))
        return jsonResponse({ error: { message: 'Use /v1/responses' } }, 404)
      if (url.endsWith('/v1/responses')) {
        return jsonResponse({
          id: 'resp_live_1',
          model: 'gpt-5-mini',
          output_text: 'pong',
          usage: { input_tokens: 4, output_tokens: 1, total_tokens: 5 },
        })
      }
      return jsonResponse({}, 500)
    })

    const draftModels = await providerModelsHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/admin/ai/providers/models',
      headers: { cookie: adminCookie },
      body: {
        adapterKey: 'llm-auto',
        endpoint: 'https://relay.example.com',
        apiKey: 'sk-draft-secret',
      },
    }))
    expect(draftModels.models).toEqual(['claude-sonnet-4-5', 'claude-haiku-4-5'])
    expect(draftModels.detectedAuthStyle).toBe('anthropic')
    expect(JSON.stringify(draftModels)).not.toContain('sk-draft-secret')

    // 3. Draft live test succeeds before saving and detects openai-responses
    const draftTest = await providerTestHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/admin/ai/providers/test',
      headers: { cookie: adminCookie },
      body: {
        adapterKey: 'llm-auto',
        endpoint: 'https://relay.example.com/v1',
        apiKey: 'sk-draft-secret',
        model: 'gpt-5-mini',
      },
    }))
    expect(draftTest.success).toBe(true)
    expect(draftTest.protocol).toBe('openai-responses')
    expect(draftTest.output).toBe('pong')
    expect(JSON.stringify(draftTest)).not.toContain('sk-draft-secret')

    // 4. Create provider without credentials first -> succeeds (authRef auto-generated, hasCredential: false)
    const noKeyCreate = await providersPostHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: '/api/admin/ai/providers',
      headers: { cookie: adminCookie },
      body: {
        name: 'auto-gateway',
        displayName: 'Auto Gateway',
        vendor: 'custom',
        endpoint: 'https://relay.example.com/v1',
        authType: 'api_key',
        status: 'enabled',
        capabilities: [{ capability: 'text.chat' }],
        metadata: {
          adapterKey: 'llm-auto',
          resolvedProtocol: 'openai-responses',
          models: ['gpt-5-mini'],
          defaultModel: 'gpt-5-mini',
        },
      },
    }))
    expect(noKeyCreate.provider.hasCredential).toBe(false)
    expect(noKeyCreate.provider.metadata?.adapterKey).toBe('llm-auto')
    expect(noKeyCreate.provider.metadata?.resolvedProtocol).toBe('openai-responses')

    const providerId = noKeyCreate.provider.id

    // 5. Patch provider with credentials & preserve metadata; verify invalid adapterKey still rejected with 400
    await expect(providerPatchHandler(createTestEvent({
      db,
      kv,
      method: 'PATCH',
      url: `/api/admin/ai/providers/${providerId}`,
      params: { id: providerId },
      headers: { cookie: adminCookie },
      body: {
        metadata: { adapterKey: 'openai' },
      },
    }))).rejects.toMatchObject({ statusCode: 400 })

    const patched = await providerPatchHandler(createTestEvent({
      db,
      kv,
      method: 'PATCH',
      url: `/api/admin/ai/providers/${providerId}`,
      params: { id: providerId },
      headers: { cookie: adminCookie },
      body: {
        displayName: 'Auto Gateway Updated',
        credentials: { apiKey: 'sk-saved-encrypted-never-leak' },
        metadata: {
          adapterKey: 'llm-auto',
          resolvedProtocol: 'openai-responses',
          models: ['gpt-5-mini'],
          defaultModel: 'gpt-5-mini',
        },
      },
    }))
    expect(patched.provider.hasCredential).toBe(true)
    expect(patched.provider.displayName).toBe('Auto Gateway Updated')

    // 6. Saved provider model fetch & check work directly without scene bindings and without leaking credential
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      expect(headers.get('authorization')).toBe('Bearer sk-saved-encrypted-never-leak')
      if (url.endsWith('/v1/models')) {
        return jsonResponse({ data: [{ id: 'gpt-5-mini' }, { id: 'gpt-5' }] })
      }
      if (url.endsWith('/v1/responses')) {
        return jsonResponse({
          id: 'resp_saved_1',
          model: 'gpt-5-mini',
          output_text: 'pong',
          usage: { input_tokens: 3, output_tokens: 1, total_tokens: 4 },
        })
      }
      return jsonResponse({}, 404)
    })

    const savedModels = await providerIdModelsHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: `/api/admin/ai/providers/${providerId}/models`,
      params: { id: providerId },
      headers: { cookie: adminCookie },
      body: {},
    }))
    expect(savedModels.models).toEqual(['gpt-5-mini', 'gpt-5'])
    expect(JSON.stringify(savedModels)).not.toContain('sk-saved-encrypted-never-leak')

    const checkRes = await providerCheckHandler(createTestEvent({
      db,
      kv,
      method: 'POST',
      url: `/api/admin/ai/providers/${providerId}/check`,
      params: { id: providerId },
      headers: { cookie: adminCookie },
      body: {},
    }))
    expect(checkRes.success).toBe(true)
    expect(checkRes.protocol).toBe('openai-responses')
    expect(checkRes.output).toBe('pong')
    expect(JSON.stringify(checkRes)).not.toContain('sk-saved-encrypted-never-leak')
  })
})
