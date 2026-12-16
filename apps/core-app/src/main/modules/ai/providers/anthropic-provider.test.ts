import type { BaseMessage } from '@langchain/core/messages'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IntelligenceProviderType } from '@talex-touch/tuff-intelligence'

const modelMocks = vi.hoisted(() => ({
  construct: vi.fn(),
  invoke: vi.fn()
}))

vi.mock('@langchain/anthropic', () => ({
  ChatAnthropic: class {
    constructor(config: unknown) {
      modelMocks.construct(config)
      return { invoke: modelMocks.invoke }
    }
  }
}))

import { AnthropicProvider } from './anthropic-provider'

function createProvider(
  overrides: Partial<ConstructorParameters<typeof AnthropicProvider>[0]> = {}
) {
  return new AnthropicProvider({
    id: 'anthropic-vision',
    type: IntelligenceProviderType.ANTHROPIC,
    name: 'Anthropic Vision',
    enabled: true,
    apiKey: 'test-api-key',
    baseUrl: 'https://anthropic.example.test/v1',
    defaultModel: 'claude-3-5-sonnet-20241022',
    models: [{ id: 'claude-3-5-sonnet-20241022' }],
    capabilities: ['image.caption', 'image.analyze'],
    timeout: 22_000,
    ...overrides,
    priority: 1
  })
}

function expectAnthropicBase64ImageInvocation(call: number) {
  expect(modelMocks.invoke).toHaveBeenNthCalledWith(
    call,
    expect.arrayContaining([
      expect.objectContaining({
        content: expect.arrayContaining([
          expect.objectContaining({
            type: 'image',
            source_type: 'base64',
            mime_type: 'image/png',
            data: 'aW1hZ2U='
          })
        ])
      })
    ])
  )
}

describe('AnthropicProvider timeout resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    { name: 'provider timeout', overrides: {}, options: {}, expectedTimeout: 22_000 },
    {
      name: 'call-level override',
      overrides: {},
      options: { timeout: 4_321 },
      expectedTimeout: 4_321
    },
    {
      name: 'bounded default',
      overrides: { timeout: undefined },
      options: {},
      expectedTimeout: 30_000
    }
  ])('uses the $name', async ({ overrides, options, expectedTimeout }) => {
    modelMocks.invoke.mockResolvedValueOnce({ content: 'response' })

    await createProvider(overrides).chat(
      { messages: [{ role: 'user', content: 'timeout probe' }] },
      options
    )

    expect(modelMocks.construct).toHaveBeenCalledWith(
      expect.objectContaining({ timeout: expectedTimeout })
    )
  })
})

describe('AnthropicProvider system prompt', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  function sentMessages(): Array<[string, unknown]> {
    const messages = modelMocks.invoke.mock.calls[0]?.[0] as BaseMessage[]
    return messages.map((message) => [message.getType(), message.content])
  }

  /**
   * LangChain's Anthropic adapter throws on a system message that is not the first one, and a
   * caller can stack them — a prompt-template binding ahead of its own system part. Unfolded, every
   * such request failed on Anthropic.
   */
  it('folds stacked system messages into the one leading prompt Anthropic accepts', async () => {
    modelMocks.invoke.mockResolvedValueOnce({ content: 'ok' })

    await createProvider().chat(
      {
        messages: [
          { role: 'system', content: 'Imported skills and rules.' },
          { role: 'system', content: 'At the start you said: which one first?' },
          { role: 'user', content: 'Tidy my downloads' },
          { role: 'assistant', content: 'Sorted by type.' },
          { role: 'user', content: 'Now by date' }
        ]
      },
      {}
    )

    expect(sentMessages()).toEqual([
      [
        'system',
        [
          {
            type: 'text',
            text: 'Imported skills and rules.\n\nAt the start you said: which one first?',
            cache_control: { type: 'ephemeral' }
          }
        ]
      ],
      ['human', 'Tidy my downloads'],
      ['ai', 'Sorted by type.'],
      ['human', 'Now by date']
    ])
  })

  it('never hoists mid-conversation dynamic system messages into prefix 0', async () => {
    modelMocks.invoke.mockResolvedValueOnce({ content: 'ok' })

    await createProvider().chat(
      {
        messages: [
          { role: 'system', content: 'Static system prefix.' },
          { role: 'user', content: 'Turn 1' },
          { role: 'assistant', content: 'Reply 1' },
          { role: 'system', content: 'Dynamic RAG chunk for turn 2' },
          { role: 'user', content: 'Turn 2' }
        ]
      },
      {}
    )

    expect(sentMessages()).toEqual([
      [
        'system',
        [
          {
            type: 'text',
            text: 'Static system prefix.',
            cache_control: { type: 'ephemeral' }
          }
        ]
      ],
      ['human', 'Turn 1'],
      ['ai', 'Reply 1'],
      ['human', '<context>\nDynamic RAG chunk for turn 2\n</context>\n\nTurn 2']
    ])
  })

  it('pools ChatAnthropic clients across repeated requests with identical config', async () => {
    modelMocks.invoke.mockResolvedValue({ content: 'ok' })
    const provider = createProvider()

    await provider.chat({ messages: [{ role: 'user', content: 'one' }] }, {})
    await provider.chat({ messages: [{ role: 'user', content: 'two' }] }, {})

    expect(modelMocks.construct).toHaveBeenCalledTimes(1)
  })

  it('sends a single system prompt, or none, exactly as before', async () => {
    modelMocks.invoke.mockResolvedValue({ content: 'ok' })
    const provider = createProvider()

    await provider.chat(
      {
        messages: [
          { role: 'system', content: 'Be brief.' },
          { role: 'user', content: 'Hi' }
        ]
      },
      {}
    )
    expect(sentMessages()).toEqual([
      [
        'system',
        [
          {
            type: 'text',
            text: 'Be brief.',
            cache_control: { type: 'ephemeral' }
          }
        ]
      ],
      ['human', 'Hi']
    ])

    vi.clearAllMocks()
    modelMocks.invoke.mockResolvedValue({ content: 'ok' })
    await provider.chat({ messages: [{ role: 'user', content: 'Hi' }] }, {})
    expect(sentMessages()).toEqual([['human', 'Hi']])
  })
})

describe('AnthropicProvider vision image capabilities', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('sends base64 images as Anthropic blocks and normalizes caption and analysis JSON', async () => {
    modelMocks.invoke
      .mockResolvedValueOnce({
        content: JSON.stringify({
          caption: 'A black cat sleeping on a yellow chair.',
          alternativeCaptions: ['A cat naps in a sunny chair.'],
          tags: ['cat', 'chair', 'sleeping'],
          confidence: 0.94
        })
      })
      .mockResolvedValueOnce({
        content: JSON.stringify({
          description: 'A red bicycle is parked beside a brick wall.',
          objects: [
            {
              name: 'bicycle',
              confidence: 0.98,
              boundingBox: [24, 32, 480, 312]
            }
          ],
          colors: [{ color: 'red', percentage: 42, hex: '#D32F2F' }],
          scene: {
            type: 'outdoor street',
            confidence: 0.91,
            attributes: { lighting: 'daylight' }
          },
          text: ['BIKE LANE'],
          tags: ['bicycle', 'street', 'brick wall']
        })
      })

    const provider = createProvider()
    const source = { type: 'base64' as const, base64: 'aW1hZ2U=' }

    const caption = await provider.imageCaption(
      { source, style: 'brief', language: 'en' },
      { metadata: { capabilityId: 'image.caption' } }
    )
    const analysis = await provider.imageAnalyze(
      {
        source,
        analysisTypes: ['objects', 'colors', 'scene', 'text'],
        language: 'en',
        detailed: true
      },
      { metadata: { capabilityId: 'image.analyze' } }
    )

    expect(modelMocks.invoke).toHaveBeenCalledTimes(2)
    expectAnthropicBase64ImageInvocation(1)
    expectAnthropicBase64ImageInvocation(2)
    expect(caption.result).toEqual({
      caption: 'A black cat sleeping on a yellow chair.',
      alternativeCaptions: ['A cat naps in a sunny chair.'],
      tags: ['cat', 'chair', 'sleeping'],
      confidence: 0.94
    })
    expect(analysis.result).toEqual({
      description: 'A red bicycle is parked beside a brick wall.',
      objects: [
        {
          name: 'bicycle',
          confidence: 0.98,
          boundingBox: [24, 32, 480, 312]
        }
      ],
      colors: [{ color: 'red', percentage: 42, hex: '#D32F2F' }],
      scene: {
        type: 'outdoor street',
        confidence: 0.91,
        attributes: { lighting: 'daylight' }
      },
      text: ['BIKE LANE'],
      tags: ['bicycle', 'street', 'brick wall']
    })
  })
})
