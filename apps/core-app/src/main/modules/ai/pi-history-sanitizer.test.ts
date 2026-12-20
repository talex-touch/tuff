import { describe, expect, it, vi } from 'vitest'

vi.mock('@electron-toolkit/utils', () => ({
  is: { dev: false, windows: false, macOS: false, linux: false }
}))

vi.mock('talex-mica-electron', () => ({
  IS_WINDOWS_11: false,
  WIN10: false,
  MicaBrowserWindow: class MicaBrowserWindow {},
  useMicaElectron: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    isReady: vi.fn(() => true),
    getPath: vi.fn(() => '/tmp/tuff-pi-sanitizer-test'),
    getVersion: vi.fn(() => '0.0.0-test'),
    isPackaged: false,
    commandLine: {
      appendSwitch: vi.fn(),
      hasSwitch: vi.fn(() => false),
      getSwitchValue: vi.fn(() => '')
    }
  },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  ipcMain: { handle: vi.fn(), on: vi.fn(), removeHandler: vi.fn() },
  MessageChannelMain: vi.fn(),
  powerMonitor: { on: vi.fn(), off: vi.fn(), getSystemIdleTime: vi.fn(() => 0) },
  utilityProcess: { fork: vi.fn() }
}))

vi.mock('@sentry/electron/main', () => ({
  init: vi.fn(),
  captureException: vi.fn(),
  captureMessage: vi.fn(),
  addBreadcrumb: vi.fn(),
  setTag: vi.fn(),
  setContext: vi.fn(),
  setUser: vi.fn(),
  withScope: vi.fn(),
  getCurrentScope: vi.fn(() => ({ setTag: vi.fn(), setContext: vi.fn(), setUser: vi.fn() })),
  flush: vi.fn(async () => true)
}))

vi.mock('../sentry/sentry-service', () => ({
  SentryServiceModule: class {},
  getSentryService: vi.fn(() => ({
    isTelemetryEnabled: vi.fn(() => false),
    isEnabled: vi.fn(() => false),
    queueNexusTelemetry: vi.fn()
  })),
  setSentryServiceInstance: vi.fn()
}))

import {
  normalizeModelMessages,
  resolveReplayTargetProviderApiFamily
} from './pi-agent-runtime-host'
import {
  isSameProviderApiFamily,
  resolveProviderApiFamily,
  sanitizePiHistoryMessagesForTarget
} from './pi-history-sanitizer'

describe('pi-history-sanitizer', () => {
  it('resolves canonical (provider, api) families and treats unknown/bridge as fail-closed', () => {
    const anthropic = resolveProviderApiFamily({
      providerId: 'anthropic',
      model: 'claude-sonnet-4-5'
    })
    const claudeConfig = resolveProviderApiFamily({
      providerId: 'claude-config',
      model: 'claude-sonnet-4-5'
    })
    const openaiResponses = resolveProviderApiFamily({
      providerId: 'openai',
      model: 'gpt-5.6'
    })
    const codexConfigResponses = resolveProviderApiFamily({
      providerId: 'codex-config',
      transport: 'responses',
      model: 'gpt-5.3-codex'
    })
    const openaiCompletions = resolveProviderApiFamily({
      providerId: 'openai',
      model: 'gpt-4o'
    })
    const gemini = resolveProviderApiFamily({
      providerId: 'google',
      model: 'gemini-2.5-pro'
    })
    const vertex = resolveProviderApiFamily({
      providerId: 'google-vertex',
      model: 'gemini-2.5-pro'
    })
    const unknownBridge = resolveProviderApiFamily({
      providerId: 'tuff',
      api: 'tuff-provider-bridge'
    })

    expect(anthropic).toEqual({ provider: 'anthropic', api: 'anthropic-messages' })
    expect(isSameProviderApiFamily(anthropic, claudeConfig)).toBe(true)
    expect(isSameProviderApiFamily(openaiResponses, codexConfigResponses)).toBe(true)
    expect(isSameProviderApiFamily(openaiResponses, openaiCompletions)).toBe(false)
    expect(isSameProviderApiFamily(anthropic, openaiResponses)).toBe(false)
    expect(isSameProviderApiFamily(gemini, vertex)).toBe(false)
    expect(isSameProviderApiFamily(unknownBridge, unknownBridge)).toBe(false)
    expect(isSameProviderApiFamily(unknownBridge, anthropic)).toBe(false)
  })

  it('retains thinking + thinkingSignature + redacted_thinking + thoughtSignature within same (provider, api) family', () => {
    const anthropicFamily = resolveProviderApiFamily({ providerId: 'anthropic' })
    const result = sanitizePiHistoryMessagesForTarget(
      [
        { role: 'user', content: [{ type: 'text', text: 'Analyze auth.ts' }] },
        {
          role: 'assistant',
          provider: 'anthropic',
          api: 'anthropic-messages',
          model: 'claude-sonnet-4-5',
          stopReason: 'toolUse',
          content: [
            {
              type: 'thinking',
              thinking: 'Checking token validation flow.',
              thinkingSignature: 'anth_sig_valid_001'
            },
            {
              type: 'redacted_thinking',
              data: 'opaque_anthropic_redacted_blob'
            },
            {
              type: 'toolCall',
              id: 'toolu_01ABC',
              name: 'file.read',
              arguments: { path: 'auth.ts' }
            }
          ]
        }
      ],
      anthropicFamily
    )

    expect(result.stats.retainedThinkingBlocks).toBe(2)
    expect(result.stats.strippedSignatures).toBe(0)
    expect(result.stats.droppedRedactedBlocks).toBe(0)
    const assistant = result.messages[1]!
    expect(assistant.sameFamily).toBe(true)
    expect(assistant.content).toEqual([
      {
        type: 'thinking',
        thinking: 'Checking token validation flow.',
        thinkingSignature: 'anth_sig_valid_001'
      },
      {
        type: 'thinking',
        thinking: '',
        thinkingSignature: 'opaque_anthropic_redacted_blob',
        redacted: true
      },
      {
        type: 'toolCall',
        id: 'toolu_01ABC',
        name: 'file.read',
        arguments: { path: 'auth.ts' }
      }
    ])

    // Same-family Gemini retains thoughtSignature on toolCall.
    const geminiFamily = resolveProviderApiFamily({ providerId: 'google' })
    const geminiResult = sanitizePiHistoryMessagesForTarget(
      [
        {
          role: 'assistant',
          provider: 'google',
          api: 'google-generative-ai',
          model: 'gemini-2.5-pro',
          stopReason: 'toolUse',
          content: [
            {
              type: 'toolCall',
              id: 'call_gem_1',
              name: 'file.read',
              arguments: { path: 'index.ts' },
              thoughtSignature: 'gem_thought_sig_xyz'
            }
          ]
        }
      ],
      geminiFamily
    )
    expect(geminiResult.messages[0]!.content[0]).toEqual({
      type: 'toolCall',
      id: 'call_gem_1',
      name: 'file.read',
      arguments: { path: 'index.ts' },
      thoughtSignature: 'gem_thought_sig_xyz'
    })
  })

  it('strips/drops cross-vendor opaque signatures, normalizes toolCallIds, and skips errored turns', () => {
    const anthropicFamily = resolveProviderApiFamily({ providerId: 'anthropic' })
    const longResponsesToolId = `fc_${'a'.repeat(50)}|item_${'b'.repeat(40)}`

    const result = sanitizePiHistoryMessagesForTarget(
      [
        { role: 'user', content: [{ type: 'text', text: 'Fix bug' }] },
        {
          role: 'assistant',
          provider: 'openai',
          api: 'openai-responses',
          model: 'gpt-5.6',
          stopReason: 'toolUse',
          content: [
            {
              type: 'reasoning',
              encrypted_content: 'gAAAAABopenai_encrypted_reasoning_secret'
            },
            {
              type: 'thinking',
              thinking: 'Visible reasoning step',
              thinkingSignature: 'openai_sig_should_strip'
            },
            {
              type: 'text',
              text: 'Inspecting file now.',
              textSignature: '{"v":1,"id":"msg_1"}'
            },
            {
              type: 'toolCall',
              id: longResponsesToolId,
              name: 'file.read',
              arguments: { path: 'a.ts', thoughtSignature: 'leaked_sig' },
              thoughtSignature: 'gemini_sig_should_strip'
            }
          ]
        },
        {
          role: 'toolResult',
          toolCallId: longResponsesToolId,
          toolName: 'file.read',
          content: [{ type: 'text', text: 'export const x = 1' }]
        },
        {
          role: 'assistant',
          provider: 'openai',
          api: 'openai-responses',
          model: 'gpt-5.6',
          stopReason: 'error',
          content: [{ type: 'reasoning', encrypted_content: 'errored_partial_reasoning' }]
        }
      ],
      anthropicFamily
    )

    expect(result.stats.droppedRedactedBlocks).toBe(1)
    expect(result.stats.downgradedThinkingBlocks).toBe(1)
    expect(result.stats.normalizedToolCallIds).toBe(1)
    expect(result.stats.skippedErroredTurns).toBe(1)
    expect(result.stats.strippedSignatures).toBeGreaterThanOrEqual(3)

    // Errored turn dropped -> only user, assistant, toolResult remain.
    expect(result.messages).toHaveLength(3)
    const assistant = result.messages[1]!
    const toolResult = result.messages[2]!
    const serialized = JSON.stringify(result.messages)

    expect(serialized).not.toContain('gAAAAABopenai_encrypted_reasoning_secret')
    expect(serialized).not.toContain('openai_sig_should_strip')
    expect(serialized).not.toContain('gemini_sig_should_strip')
    expect(serialized).not.toContain('errored_partial_reasoning')
    expect(serialized).not.toContain('thinkingSignature')
    expect(serialized).not.toContain('encrypted_content')
    expect(serialized).not.toContain('thoughtSignature')
    expect(serialized).not.toContain('textSignature')

    // Visible thinking downgraded cleanly to plain text, plus visible text preserved.
    expect(assistant.content.filter((b) => b.type === 'text')).toEqual([
      { type: 'text', text: 'Visible reasoning step' },
      { type: 'text', text: 'Inspecting file now.' }
    ])

    // Normalized tool call ID matches /^[a-zA-Z0-9_-]{1,64}$/ and pairs with remapped toolResult.
    const toolCall = assistant.content.find((b) => b.type === 'toolCall')
    expect(toolCall).toBeDefined()
    expect(toolCall!.id).toMatch(/^[a-zA-Z0-9_-]{1,64}$/)
    expect(toolCall!.arguments).toEqual({ path: 'a.ts' })
    expect(toolResult.toolCallId).toBe(toolCall!.id)
  })

  it('normalizeModelMessages isolates cross-vendor signatures while preserving same-family thinking metadata', () => {
    const requestMessages = [
      { role: 'user', content: [{ type: 'text', text: 'Run checks' }] },
      {
        role: 'assistant',
        provider: 'anthropic',
        api: 'anthropic-messages',
        model: 'claude-sonnet-4-5',
        stopReason: 'stop',
        content: [
          {
            type: 'thinking',
            thinking: 'Internal plan',
            thinkingSignature: 'anth_sig_keep_same_vendor'
          },
          {
            type: 'redacted_thinking',
            data: 'anth_redacted_opaque_data'
          },
          {
            type: 'text',
            text: 'Checks completed.'
          }
        ]
      }
    ]

    const sameVendorMessages = normalizeModelMessages(
      {
        requestId: 'req-same',
        runId: 'run-1',
        step: 2,
        systemPrompt: 'System prompt',
        messages: requestMessages,
        tools: [],
        modelPreference: ['claude-sonnet-4-5']
      },
      undefined,
      undefined,
      resolveProviderApiFamily({ providerId: 'anthropic', model: 'claude-sonnet-4-5' })
    )
    const sameAssistant = sameVendorMessages.find((m) => m.role === 'assistant')!
    expect(sameAssistant.content).toBe('Checks completed.')
    expect(sameAssistant.metadata?.piThinkingBlocks).toEqual([
      {
        type: 'thinking',
        thinking: 'Internal plan',
        thinkingSignature: 'anth_sig_keep_same_vendor'
      },
      {
        type: 'thinking',
        thinking: '',
        thinkingSignature: 'anth_redacted_opaque_data',
        redacted: true
      }
    ])

    const crossVendorMessages = normalizeModelMessages(
      {
        requestId: 'req-cross',
        runId: 'run-1',
        step: 2,
        systemPrompt: 'System prompt',
        messages: requestMessages,
        tools: [],
        modelPreference: ['gpt-5.6']
      },
      undefined,
      undefined,
      resolveProviderApiFamily({ providerId: 'openai', model: 'gpt-5.6' })
    )
    const crossAssistant = crossVendorMessages.find((m) => m.role === 'assistant')!
    expect(crossAssistant.metadata).toBeUndefined()
    expect(crossAssistant.content).toContain('Internal plan')
    expect(crossAssistant.content).toContain('Checks completed.')
    const crossJson = JSON.stringify(crossVendorMessages)
    expect(crossJson).not.toContain('anth_sig_keep_same_vendor')
    expect(crossJson).not.toContain('anth_redacted_opaque_data')
  })

  it('drops orphaned toolResult after skipped errored/aborted assistant turn, omits empty cross-vendor assistant turns, and maps codex providers to openai-responses', () => {
    expect(resolveProviderApiFamily({ providerId: 'codex-cli', model: 'gpt-5' })).toEqual({
      provider: 'openai',
      api: 'openai-responses'
    })
    expect(resolveProviderApiFamily({ providerId: 'codex-config', model: 'o3' })).toEqual({
      provider: 'openai',
      api: 'openai-responses'
    })
    expect(resolveProviderApiFamily({ providerId: 'openai-codex', model: 'gpt-5' })).toEqual({
      provider: 'openai',
      api: 'openai-responses'
    })

    const openaiFamily = resolveProviderApiFamily({ providerId: 'openai', model: 'gpt-5.6' })
    const result = sanitizePiHistoryMessagesForTarget(
      [
        { role: 'user', content: [{ type: 'text', text: 'Inspect files' }] },
        {
          role: 'assistant',
          provider: 'anthropic',
          api: 'anthropic-messages',
          model: 'claude-sonnet-4-5',
          stopReason: 'stop',
          content: [{ type: 'redacted_thinking', data: 'opaque_only_block' }]
        },
        {
          role: 'assistant',
          provider: 'anthropic',
          api: 'anthropic-messages',
          model: 'claude-sonnet-4-5',
          stopReason: 'aborted',
          content: [
            {
              type: 'toolCall',
              id: 'toolu_aborted_01',
              name: 'file.read',
              arguments: { path: 'secret.ts' }
            }
          ]
        },
        {
          role: 'toolResult',
          toolCallId: 'toolu_aborted_01',
          toolName: 'file.read',
          content: [{ type: 'text', text: 'orphaned tool output' }]
        },
        {
          role: 'toolResult',
          toolCallId: 'toolu_never_called',
          toolName: 'file.read',
          content: [{ type: 'text', text: 'ghost output' }]
        },
        { role: 'user', content: [{ type: 'text', text: 'Try again' }] }
      ],
      openaiFamily
    )

    expect(result.stats.skippedErroredTurns).toBe(1)
    expect(result.stats.droppedRedactedBlocks).toBe(1)
    expect(result.stats.droppedOrphanedToolResults).toBe(2)
    expect(result.messages.map((m) => m.role)).toEqual(['user', 'user'])
    expect(JSON.stringify(result.messages)).not.toContain('toolu_aborted_01')
    expect(JSON.stringify(result.messages)).not.toContain('orphaned tool output')
    expect(JSON.stringify(result.messages)).not.toContain('opaque_only_block')
  })

  it('resolveReplayTargetProviderApiFamily fails closed to cross-family text preservation when allowedProviderIds span multiple families', () => {
    // Explicit preferred provider pins the family unambiguously.
    expect(
      resolveReplayTargetProviderApiFamily({
        preferredProviderId: 'anthropic',
        allowedProviderIds: ['anthropic', 'openai'],
        model: 'claude-sonnet-4-5'
      })
    ).toEqual({
      provider: 'anthropic',
      api: 'anthropic-messages'
    })

    // Single allowed provider or unanimous family preserves same-family identity.
    expect(
      resolveReplayTargetProviderApiFamily({
        allowedProviderIds: ['anthropic', 'claude-config'],
        model: 'claude-sonnet-4-5'
      })
    ).toEqual({
      provider: 'anthropic',
      api: 'anthropic-messages'
    })

    // Ambiguous multi-family allowedProviderIds MUST fall back to unknown so plain thinking text is preserved instead of hidden in piThinkingBlocks.
    const ambiguousFamily = resolveReplayTargetProviderApiFamily({
      allowedProviderIds: ['anthropic', 'openai'],
      model: 'gpt-5.4'
    })
    expect(ambiguousFamily).toEqual({ provider: 'unknown', api: 'unknown' })

    const normalized = normalizeModelMessages(
      {
        requestId: 'req-ambiguous',
        runId: 'run-ambiguous',
        step: 2,
        systemPrompt: '',
        messages: [
          { role: 'user', content: [{ type: 'text', text: 'Explain plan' }] },
          {
            role: 'assistant',
            provider: 'anthropic',
            api: 'anthropic-messages',
            model: 'claude-sonnet-4-5',
            stopReason: 'stop',
            content: [
              {
                type: 'thinking',
                thinking: 'Critical reasoning step that must not be silently lost.',
                thinkingSignature: 'anth_sig_strip_when_ambiguous'
              },
              { type: 'text', text: 'Plan ready.' }
            ]
          },
          { role: 'user', content: [{ type: 'text', text: 'Proceed' }] }
        ],
        tools: [],
        modelPreference: ['gpt-5.4']
      },
      undefined,
      undefined,
      ambiguousFamily
    )
    const assistant = normalized.find((m) => m.role === 'assistant')!
    expect(assistant.metadata).toBeUndefined()
    expect(assistant.content).toContain('Critical reasoning step that must not be silently lost.')
    expect(assistant.content).toContain('Plan ready.')
    expect(JSON.stringify(normalized)).not.toContain('anth_sig_strip_when_ambiguous')
  })
})
