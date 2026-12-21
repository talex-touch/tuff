import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  IntelligenceProviderType,
  type IntelligenceProviderConfig
} from '@talex-touch/tuff-intelligence'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  ANTIGRAVITY_CLI_ORIGIN,
  ANTIGRAVITY_CLI_PROFILE_ID,
  ANTIGRAVITY_CLI_PROVIDER_ID,
  buildPiArgs,
  buildPiPrompt,
  CLAUDE_CLI_PROFILE_ID,
  CLAUDE_CLI_PROVIDER_ID,
  CLI_PROFILE_PROVIDER_MAP,
  CODEX_CLI_PROFILE_ID,
  CODEX_CLI_PROVIDER_ID,
  createPiCliStreamLineParser,
  CURSOR_CLI_ORIGIN,
  CURSOR_CLI_PROFILE_ID,
  CURSOR_CLI_PROVIDER_ID,
  describeResolvedCliExecutables,
  GEMINI_CLI_ORIGIN,
  GEMINI_CLI_PROFILE_ID,
  GEMINI_CLI_PROVIDER_ID,
  isCliAgentProviderConfig,
  KIRO_CLI_ORIGIN,
  KIRO_CLI_PROFILE_ID,
  KIRO_CLI_PROVIDER_ID,
  LOCAL_CLI_PROFILE_SPECS,
  OMP_CLI_PROFILE_ID,
  OMP_CLI_PROVIDER_ID,
  OPENCODE_CLI_ORIGIN,
  OPENCODE_CLI_PROFILE_ID,
  OPENCODE_CLI_PROVIDER_ID,
  parsePiCliLine,
  PI_CLI_DEFAULT_SYSTEM_PROMPT,
  PI_CLI_PROVIDER_ID,
  PI_SESSION_PROTOCOL_VERSION,
  probeAllCliExecutables,
  readPiSessionProtocolVersion,
  resetAllCliExecutableCaches,
  PI_CLI_TRANSCRIPT_CHAR_BUDGET
} from './pi-cli-runtime'

/**
 * The fixtures below are verbatim lines from a real `pi -p --mode json` run (0.83.0), trimmed to the
 * fields the provider reads. Hand-written approximations would let a schema drift pass unnoticed.
 */
const DELTA_LINE =
  '{"type":"message_update","assistantMessageEvent":{"type":"text_delta","contentIndex":0,"delta":"hello"},"message":{"role":"assistant","content":[{"type":"text","text":"hello"}]}}'

const MESSAGE_START_LINE =
  '{"type":"message_start","message":{"role":"assistant","content":[],"api":"openai-responses","provider":"codex","model":"gpt-5.6-terra","stopReason":"pending"}}'

const MESSAGE_END_LINE =
  '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"hello"}],"provider":"codex","model":"gpt-5.6-terra","usage":{"input":965,"output":5,"cacheRead":3840,"cacheWrite":0,"totalTokens":4810,"cost":{"input":0,"output":0,"total":0}},"stopReason":"stop"}}'

describe('parsePiCliLine', () => {
  it('reads the text delta out of a message_update event', () => {
    expect(parsePiCliLine(DELTA_LINE)).toEqual({ delta: 'hello' })
  })

  it('reads provider and model off message_start', () => {
    expect(parsePiCliLine(MESSAGE_START_LINE)).toEqual({
      provider: 'codex',
      model: 'gpt-5.6-terra'
    })
  })

  it('maps pi usage fields onto the intelligence usage shape', () => {
    expect(parsePiCliLine(MESSAGE_END_LINE)?.usage).toEqual({
      promptTokens: 965,
      completionTokens: 5,
      totalTokens: 4810,
      cacheReadTokens: 3840,
      cost: 0
    })
  })

  it('keeps an explicitly reported zero cost', () => {
    expect(parsePiCliLine(MESSAGE_END_LINE)?.usage?.cost).toBe(0)
  })

  it('keeps a non-zero reported cost', () => {
    const line =
      '{"type":"message_end","message":{"role":"assistant","usage":{"input":10,"output":2,"totalTokens":12,"cost":{"total":0.5}}}}'
    expect(parsePiCliLine(line)?.usage?.cost).toBe(0.5)
  })

  it('drops an all-zero usage block so it cannot overwrite a real reading', () => {
    const line =
      '{"type":"message_end","message":{"role":"assistant","usage":{"input":0,"output":0,"totalTokens":0}}}'
    expect(parsePiCliLine(line)).toBeNull()
  })

  it('ignores user-role messages so the echoed prompt never counts as output', () => {
    const line = '{"type":"message_start","message":{"role":"user","content":[{"type":"text"}]}}'
    expect(parsePiCliLine(line)).toBeNull()
  })

  it('reports the settled marker', () => {
    expect(parsePiCliLine('{"type":"agent_settled"}')).toEqual({ done: true })
  })

  it('skips event types the chat surface has no use for', () => {
    expect(parsePiCliLine('{"type":"turn_start"}')).toBeNull()
    expect(parsePiCliLine('{"type":"session","version":3,"id":"x"}')).toBeNull()
  })

  it('treats non-JSON stdout noise as skippable rather than fatal', () => {
    expect(parsePiCliLine('Downloading model catalog...')).toBeNull()
    expect(parsePiCliLine('')).toBeNull()
  })
})

describe('buildPiPrompt', () => {
  it('sends a lone user turn as bare text, with no transcript framing', () => {
    const prompt = buildPiPrompt([{ role: 'user', content: 'hi' }])
    expect(prompt.prompt).toBe('hi')
    expect(prompt.systemPrompt.startsWith(PI_CLI_DEFAULT_SYSTEM_PROMPT)).toBe(true)
  })

  it('anchors every spawn to the wall-clock date', () => {
    // The regression that shipped: no layer named the date, so "今天是几月几日"
    // was answered from the training prior ("2025-02-14").
    const prompt = buildPiPrompt([{ role: 'user', content: 'hi' }], {
      now: new Date(2026, 7, 7)
    })
    expect(prompt.systemPrompt).toContain('Current date: Friday 2026-08-07')
    expect(prompt.systemPrompt).toContain('timezone')
  })

  it('keeps the volatile date line at the very tail of the system prompt', () => {
    // Prompt caching is a prefix match: the only line that ever changes must
    // come after everything that does not, or a day flip evicts it all.
    const prompt = buildPiPrompt(
      [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'hi' }
      ],
      { now: new Date(2026, 7, 7) }
    )
    expect(prompt.systemPrompt.indexOf('Be terse.')).toBeLessThan(
      prompt.systemPrompt.indexOf('Current date:')
    )
    expect(prompt.systemPrompt.trimEnd().endsWith('about the date.')).toBe(true)
  })

  it('never claims tool-lessness on a spawn that granted tools', () => {
    // The exact regression that shipped: tools registered and allowlisted,
    // while the system prompt still said "you have no tools" — so the model
    // politely wrote text substitutes instead of ever calling one.
    const prompt = buildPiPrompt([{ role: 'user', content: 'hi' }], { toolsGranted: true })
    expect(prompt.systemPrompt).not.toContain('no tools')
    expect(prompt.systemPrompt).toContain('tuff_render_')
    expect(prompt.systemPrompt).toContain('tuff_render_sandbox_ui')
    expect(prompt.systemPrompt).toContain('SANDBOXED UI GENERATION ORDER')
    // The announce-then-render contract the widget UX depends on.
    expect(prompt.systemPrompt).toContain('Announce')

    const toolless = buildPiPrompt([{ role: 'user', content: 'hi' }], { toolsGranted: false })
    expect(toolless.systemPrompt).not.toContain('tuff_render_sandbox_ui')
  })

  it('renders prior turns with role labels because pi cannot take assistant turns as arguments', () => {
    const prompt = buildPiPrompt([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'answer' },
      { role: 'user', content: 'second' }
    ])
    expect(prompt.prompt).toContain('User: first')
    expect(prompt.prompt).toContain('Assistant: answer')
    expect(prompt.prompt.endsWith('User: second')).toBe(true)
  })

  it('appends system messages to the default prompt instead of replacing it', () => {
    const prompt = buildPiPrompt([
      { role: 'system', content: 'Be terse.' },
      { role: 'user', content: 'hi' }
    ])
    expect(prompt.systemPrompt.startsWith(PI_CLI_DEFAULT_SYSTEM_PROMPT)).toBe(true)
    expect(prompt.systemPrompt).toContain('Be terse.')
    // A system message must not leak into the transcript as a labelled turn.
    expect(prompt.prompt).toBe('hi')
  })

  it('drops blank turns so they cannot become empty labelled lines', () => {
    const prompt = buildPiPrompt([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: '   ' },
      { role: 'user', content: 'second' }
    ])
    expect(prompt.prompt).not.toContain('Assistant:')
  })

  it('drops the oldest turns past the budget and says so', () => {
    // 300 turns of 1k chars ≈ 3× the budget: the newest survive contiguously,
    // and the model is told the thread did not start where the excerpt does.
    const turns = Array.from({ length: 300 }, (_, index) => ({
      role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `turn-${index} ${'x'.repeat(1000)}`
    }))
    const prompt = buildPiPrompt(turns)

    expect(prompt.prompt).toContain('[Earlier context omitted')
    expect(prompt.prompt).toContain('turn-298')
    expect(prompt.prompt).not.toContain('turn-0 ')
    expect(prompt.prompt.length).toBeLessThan(PI_CLI_TRANSCRIPT_CHAR_BUDGET + 2000)
  })

  it('holds the over-budget cut point still across sends — prompt-cache stability', () => {
    // The provider's prompt cache is a byte-exact prefix match. A cut that
    // slid one turn per send (or a marker with a live count) rewrote the
    // transcript head every turn and evicted the whole cache. The quantized
    // cut must keep the previous prompt's pre-`---` head as a byte-identical
    // prefix of the next send's prompt.
    const turns = Array.from({ length: 300 }, (_, index) => ({
      role: (index % 2 === 0 ? 'user' : 'assistant') as 'user' | 'assistant',
      content: `turn-${index} ${'x'.repeat(1000)}`
    }))
    const before = buildPiPrompt(turns)
    const after = buildPiPrompt([
      ...turns,
      { role: 'assistant', content: 'a'.repeat(500) },
      { role: 'user', content: 'next question' }
    ])

    const head = before.prompt.slice(0, before.prompt.indexOf('\n\n---\n\n'))
    expect(after.prompt.startsWith(head)).toBe(true)
  })

  it('keeps a short thread whole with no omission marker', () => {
    const prompt = buildPiPrompt([
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'answer' },
      { role: 'user', content: 'second' }
    ])
    expect(prompt.prompt).not.toContain('omitted')
  })

  it('never drops the latest turn, even alone over budget', () => {
    const giant = 'y'.repeat(PI_CLI_TRANSCRIPT_CHAR_BUDGET + 5000)
    const prompt = buildPiPrompt([
      { role: 'user', content: 'old' },
      { role: 'assistant', content: 'reply' },
      { role: 'user', content: giant }
    ])
    expect(prompt.prompt).toContain(giant)
  })
})

describe('buildPiArgs', () => {
  const prompt = { systemPrompt: 'sys', prompt: 'hi' }

  it('withholds tools, session persistence and repository context discovery', () => {
    const args = buildPiArgs(prompt)
    expect(args).toContain('--no-tools')
    expect(args).toContain('--no-session')
    expect(args).toContain('--no-context-files')
    expect(args).toContain('--no-extensions')
    expect(args).toContain('--no-skills')
  })

  it('requests NDJSON in non-interactive mode', () => {
    const args = buildPiArgs(prompt)
    expect(args).toContain('--print')
    expect(args.slice(args.indexOf('--mode'), args.indexOf('--mode') + 2)).toEqual([
      '--mode',
      'json'
    ])
  })

  it('passes the prompt last so it is read as the positional message, not a flag value', () => {
    expect(buildPiArgs(prompt).at(-1)).toBe('hi')
    expect(buildPiArgs(prompt, 'codex/gpt-5.6-terra').at(-1)).toBe('hi')
  })

  it('forwards an explicit model and omits the flag entirely when none is chosen', () => {
    expect(buildPiArgs(prompt, 'codex/gpt-5.6-terra')).toContain('--model')
    expect(buildPiArgs(prompt)).not.toContain('--model')
  })

  it('passes attachments as @file positionals between the options and the message', () => {
    // `pi [options] [@files...] [messages...]`: an @file after the message is read as part of the
    // next positional group, so the order here is what makes the image visible to the model.
    const args = buildPiArgs(prompt, 'codex/gpt-5.6-terra', undefined, [
      '/tmp/tuff-attach-1.png',
      '/tmp/tuff-attach-2.webp'
    ])

    expect(args.slice(-3)).toEqual(['@/tmp/tuff-attach-1.png', '@/tmp/tuff-attach-2.webp', 'hi'])
    expect(args.indexOf('@/tmp/tuff-attach-1.png')).toBeGreaterThan(args.indexOf('--model'))
  })

  it('leaves the argument shape untouched when the turn carried no attachment', () => {
    expect(buildPiArgs(prompt, undefined, undefined, [])).toEqual(buildPiArgs(prompt))
    expect(buildPiArgs(prompt).some((arg) => arg.startsWith('@'))).toBe(false)
  })

  it('grants tools through the allowlist plus the explicitly loaded forwarder', () => {
    const args = buildPiArgs(prompt, undefined, {
      tools: ['tuff_render_form', 'tuff_render_chart'],
      extensionPath: '/repo/packages/pi-extension-tuff/index.ts'
    })

    expect(args.slice(args.indexOf('--tools'), args.indexOf('--tools') + 2)).toEqual([
      '--tools',
      'tuff_render_form,tuff_render_chart'
    ])
    // Isolation stays unconditional — the user's own extension park never
    // rides along; only the app's forwarder is loaded, by explicit path.
    expect(args).toContain('--no-extensions')
    expect(args.slice(args.indexOf('-e'), args.indexOf('-e') + 2)).toEqual([
      '-e',
      '/repo/packages/pi-extension-tuff/index.ts'
    ])
    expect(args).not.toContain('--no-tools')
  })

  it('stays tool-free when the allowlist exists but the forwarder is missing', () => {
    const args = buildPiArgs(prompt, undefined, { tools: ['tuff_render_form'] })
    expect(args).toContain('--tools')
    expect(args).toContain('--no-extensions')
    expect(args).not.toContain('-e')
  })
})

describe('pi session protocol version', () => {
  it('reads the version off a session line', () => {
    expect(readPiSessionProtocolVersion('{"type":"session","version":3,"id":"x"}')).toBe(3)
  })

  // The detector exists because `pi` has no version constraint anywhere in this repo, so an
  // upgrade can move the contract silently. A pin that cannot notice a change is decoration.
  it('reports a moved version rather than normalising it', () => {
    expect(readPiSessionProtocolVersion('{"type":"session","version":4,"id":"x"}')).toBe(4)
    expect(readPiSessionProtocolVersion('{"type":"session","version":4}')).not.toBe(
      PI_SESSION_PROTOCOL_VERSION
    )
  })

  // The `version` here is the point: without the type check this reads it and reports a drift
  // that never happened. Asserting only on lines that carry no version at all would pass against
  // a function that ignored the type entirely.
  it('ignores a version on any event that is not the session line', () => {
    expect(readPiSessionProtocolVersion('{"type":"turn_start","version":9}')).toBeNull()
    expect(readPiSessionProtocolVersion('{"type":"message_end","version":9}')).toBeNull()
    expect(readPiSessionProtocolVersion('{"type":"turn_start"}')).toBeNull()
    expect(readPiSessionProtocolVersion('{"type":"agent_settled"}')).toBeNull()
  })

  it('survives the noise a CLI puts on stdout', () => {
    expect(readPiSessionProtocolVersion('not json at all')).toBeNull()
    expect(readPiSessionProtocolVersion('')).toBeNull()
    expect(readPiSessionProtocolVersion('   ')).toBeNull()
  })

  it('rejects a non-numeric version instead of coercing it', () => {
    expect(readPiSessionProtocolVersion('{"type":"session","version":"3"}')).toBeNull()
    expect(readPiSessionProtocolVersion('{"type":"session"}')).toBeNull()
  })

  // parsePiCliLine's contract is "null for events the chat surface has no use for", and a session
  // line is still one of those. Drift detection must not change what the mapper returns.
  it('leaves parsePiCliLine returning null for the same line', () => {
    expect(parsePiCliLine('{"type":"session","version":3,"id":"x"}')).toBeNull()
  })
})

describe('parsePiCliLine part events (shapes from a live pi 0.83 run)', () => {
  function update(inner: Record<string, unknown>): string {
    return JSON.stringify({ type: 'message_update', assistantMessageEvent: inner })
  }

  it('maps session-level compaction events onto compaction part events', () => {
    // Auto-compaction is on by default in pi; these arrive on the same stdout
    // stream as message updates and were previously discarded wholesale.
    expect(parsePiCliLine('{"type":"compaction_start","reason":"threshold"}')).toEqual({
      partEvent: { kind: 'compaction-start', reason: 'threshold' }
    })
    expect(parsePiCliLine('{"type":"compaction_start"}')).toEqual({
      partEvent: { kind: 'compaction-start' }
    })
    expect(parsePiCliLine('{"type":"compaction_end"}')).toEqual({
      partEvent: { kind: 'compaction-end' }
    })
  })

  it('maps thinking events onto reasoning part events', () => {
    expect(parsePiCliLine(update({ type: 'thinking_start', contentIndex: 0 }))).toEqual({
      partEvent: { kind: 'reasoning-start' }
    })
    expect(
      parsePiCliLine(update({ type: 'thinking_delta', contentIndex: 0, delta: '思考' }))
    ).toEqual({
      partEvent: { kind: 'reasoning-delta', delta: '思考' }
    })
    expect(parsePiCliLine(update({ type: 'thinking_end', contentIndex: 0, content: '' }))).toEqual({
      partEvent: { kind: 'reasoning-end' }
    })
  })

  it('opens the tool lifecycle at toolcall_end, from its top-level toolCall', () => {
    // The wire strips `partial` from every message_update (pi's json-event
    // layer), so `toolcall_start`/`_delta` arrive as bare content indexes —
    // unusable. `toolcall_end` is the first line that names the call, and it
    // must yield start + settled input together or no tool part ever exists.
    // (The previous partial-based reader returned null on all three events;
    // that regression is what shipped as "widgets never render".)
    expect(parsePiCliLine(update({ type: 'toolcall_start', contentIndex: 1 }))).toBeNull()
    expect(
      parsePiCliLine(update({ type: 'toolcall_delta', contentIndex: 1, delta: '{"path' }))
    ).toBeNull()

    expect(
      parsePiCliLine(
        update({
          type: 'toolcall_end',
          contentIndex: 1,
          toolCall: { type: 'toolCall', id: 'call_1', name: 'read', arguments: { path: '/tmp/x' } }
        })
      )
    ).toEqual({
      partEvents: [
        { kind: 'tool-start', callId: 'call_1', name: 'read' },
        { kind: 'tool-input-end', callId: 'call_1', input: { path: '/tmp/x' } }
      ]
    })
  })

  it('maps toolResult messages onto tool-result events', () => {
    const line = JSON.stringify({
      type: 'message_end',
      message: {
        role: 'toolResult',
        toolCallId: 'call_1',
        toolName: 'read',
        content: [
          { type: 'text', text: 'line1-' },
          { type: 'text', text: 'probe' }
        ],
        isError: false
      }
    })

    expect(parsePiCliLine(line)).toEqual({
      partEvent: {
        kind: 'tool-result',
        callId: 'call_1',
        name: 'read',
        output: 'line1-probe',
        isError: false
      }
    })
  })

  it('flags failed tool results', () => {
    const line = JSON.stringify({
      type: 'message_end',
      message: {
        role: 'toolResult',
        toolCallId: 'call_2',
        toolName: 'read',
        content: [{ type: 'text', text: 'denied' }],
        isError: true
      }
    })

    expect(parsePiCliLine(line)).toMatchObject({
      partEvent: { kind: 'tool-result', isError: true }
    })
  })

  it('ignores a toolcall_end whose toolCall carries no id', () => {
    expect(
      parsePiCliLine(
        update({
          type: 'toolcall_end',
          contentIndex: 0,
          toolCall: { type: 'toolCall', name: 'read' }
        })
      )
    ).toBeNull()
  })

  it('streams tool-start and tool-input-delta via stateful contentIndex correlation without duplicating tool-start at toolcall_end', () => {
    const parseLine = createPiCliStreamLineParser()

    const startLine = JSON.stringify({
      type: 'message_update',
      assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0 },
      message: {
        role: 'assistant',
        content: [
          {
            type: 'toolCall',
            id: 'call_sandbox_1',
            name: 'tuff_render_sandbox_ui',
            arguments: {}
          }
        ]
      }
    })
    expect(parseLine(startLine)).toEqual({
      partEvent: {
        kind: 'tool-start',
        callId: 'call_sandbox_1',
        name: 'tuff_render_sandbox_ui'
      }
    })

    // Subsequent toolcall_delta carries only contentIndex + delta on the wire.
    expect(
      parseLine(update({ type: 'toolcall_delta', contentIndex: 0, delta: '{"title":"Calc",' }))
    ).toEqual({
      partEvent: {
        kind: 'tool-input-delta',
        callId: 'call_sandbox_1',
        delta: '{"title":"Calc",'
      }
    })
    expect(
      parseLine(update({ type: 'toolcall_delta', contentIndex: 0, delta: '"html":"<p>42</p>"}' }))
    ).toEqual({
      partEvent: {
        kind: 'tool-input-delta',
        callId: 'call_sandbox_1',
        delta: '"html":"<p>42</p>"}'
      }
    })

    // toolcall_end emits only tool-input-end because tool-start was already sent.
    expect(
      parseLine(
        update({
          type: 'toolcall_end',
          contentIndex: 0,
          toolCall: {
            type: 'toolCall',
            id: 'call_sandbox_1',
            name: 'tuff_render_sandbox_ui',
            arguments: { title: 'Calc', html: '<p>42</p>' }
          }
        })
      )
    ).toEqual({
      partEvent: {
        kind: 'tool-input-end',
        callId: 'call_sandbox_1',
        input: { title: 'Calc', html: '<p>42</p>' }
      }
    })
  })

  it('tracks parallel toolcall contentIndexes independently and clears them on retry/new message', () => {
    const parseLine = createPiCliStreamLineParser()

    expect(
      parseLine(
        update({
          type: 'toolcall_start',
          contentIndex: 0,
          partial: { content: [{ type: 'toolCall', id: 'c0', name: 'tuff_render_sandbox_ui' }] }
        })
      )
    ).toEqual({
      partEvent: { kind: 'tool-start', callId: 'c0', name: 'tuff_render_sandbox_ui' }
    })
    expect(
      parseLine(
        update({
          type: 'toolcall_start',
          contentIndex: 1,
          partial: { content: [{ type: 'toolCall', id: 'c1', name: 'tuff_search_files' }] }
        })
      )
    ).toEqual({
      partEvent: { kind: 'tool-start', callId: 'c1', name: 'tuff_search_files' }
    })
    expect(
      parseLine(update({ type: 'toolcall_delta', contentIndex: 1, delta: '{"query":"a"}' }))
    ).toEqual({
      partEvent: { kind: 'tool-input-delta', callId: 'c1', delta: '{"query":"a"}' }
    })
    expect(
      parseLine(update({ type: 'toolcall_delta', contentIndex: 0, delta: '{"html":"<b/>"}' }))
    ).toEqual({
      partEvent: { kind: 'tool-input-delta', callId: 'c0', delta: '{"html":"<b/>"}' }
    })

    // Retry resets the map so stale contentIndexes do not bleed into the next attempt.
    expect(
      parseLine('{"type":"auto_retry_start","attempt":1,"maxAttempts":3,"delayMs":100}')
    ).toMatchObject({
      partEvent: { kind: 'text-reset' }
    })
    expect(
      parseLine(update({ type: 'toolcall_delta', contentIndex: 0, delta: '{"stale":true}' }))
    ).toBeNull()
  })
})

/**
 * Shapes taken from `research/evidence-pi-retry-stall.ndjson`: one `pi` process that ran the same
 * prompt four times, discarded three of them, and still exited 0.
 */
describe('parsePiCliLine commit and rollback', () => {
  const FAILED_END_LINE = JSON.stringify({
    type: 'message_end',
    message: {
      role: 'assistant',
      content: [],
      provider: 'codex',
      model: 'gpt-5.6-terra',
      stopReason: 'error',
      errorMessage: 'Request aborted\n\n[stall-watchdog-retry] provider returned error'
    }
  })

  const RETRY_START_LINE = JSON.stringify({
    type: 'auto_retry_start',
    attempt: 1,
    maxAttempts: 3,
    delayMs: 2000,
    errorMessage: 'Request aborted'
  })

  it('commits the text of a message pi settled', () => {
    expect(parsePiCliLine(MESSAGE_END_LINE)).toMatchObject({
      stopReason: 'stop',
      partEvent: { kind: 'message-commit' }
    })
  })

  it('withholds the commit from a message that ended in an error', () => {
    const event = parsePiCliLine(FAILED_END_LINE)
    expect(event).not.toHaveProperty('partEvent')
    expect(event?.stopReason).toBe('error')
    expect(event?.failure).toContain('stall-watchdog-retry')
  })

  it('ignores the stopReason on message_start, which describes a message still being written', () => {
    // `pending` on a healthy run and `aborted` on a failed one — committing on either would settle
    // text mid-flight or discard a message pi had not given up on yet.
    const aborted = MESSAGE_START_LINE.replace('"stopReason":"pending"', '"stopReason":"aborted"')
    for (const line of [MESSAGE_START_LINE, aborted]) {
      expect(parsePiCliLine(line)).not.toHaveProperty('partEvent')
      expect(parsePiCliLine(line)).not.toHaveProperty('stopReason')
    }
  })

  it('does not commit twice when turn_end repeats the message that just settled', () => {
    const line = MESSAGE_END_LINE.replace('"type":"message_end"', '"type":"turn_end"')
    expect(parsePiCliLine(line)).not.toHaveProperty('partEvent')
  })

  it('rolls back the abandoned attempt when pi restarts the turn', () => {
    expect(parsePiCliLine(RETRY_START_LINE)).toEqual({
      partEvent: { kind: 'text-reset' },
      retry: { attempt: 1, maxAttempts: 3, delayMs: 2000 }
    })
  })

  it('reports the reason when the retry budget runs out', () => {
    const line = JSON.stringify({
      type: 'auto_retry_end',
      success: false,
      attempt: 3,
      finalError: 'Request aborted\n\n[stall-watchdog-retry] provider returned error'
    })
    expect(parsePiCliLine(line)?.failure).toContain('Request aborted')
  })

  it('stays quiet when a retry eventually succeeded', () => {
    expect(parsePiCliLine('{"type":"auto_retry_end","success":true,"attempt":2}')).toBeNull()
  })

  it('surfaces one rollback per abandoned attempt across a four-attempt run', () => {
    const lines = [
      ...[1, 2, 3].flatMap((attempt) => [
        MESSAGE_START_LINE,
        DELTA_LINE,
        FAILED_END_LINE,
        JSON.stringify({ type: 'agent_end', willRetry: true }),
        JSON.stringify({ type: 'auto_retry_start', attempt, maxAttempts: 3, delayMs: 2000 })
      ]),
      MESSAGE_START_LINE,
      DELTA_LINE,
      MESSAGE_END_LINE,
      '{"type":"agent_settled"}'
    ]

    const kinds = lines.map((line) => parsePiCliLine(line)?.partEvent?.kind)

    expect(kinds.filter((kind) => kind === 'text-reset')).toHaveLength(3)
    expect(kinds.filter((kind) => kind === 'message-commit')).toHaveLength(1)
  })

  it('leaves a tool loop alone: every message in it settles for real', () => {
    // A turn legitimately contains several assistant messages (text → toolCall → toolResult →
    // text). Each is committed and none is rolled back, or the tool card and its lead-in would
    // disappear the moment the answer after them had to be rewritten.
    const toolUseEnd = MESSAGE_END_LINE.replace('"stopReason":"stop"', '"stopReason":"toolUse"')
    const events = [DELTA_LINE, toolUseEnd, MESSAGE_START_LINE, DELTA_LINE, MESSAGE_END_LINE].map(
      (line) => parsePiCliLine(line)?.partEvent?.kind
    )

    expect(events).toEqual([undefined, 'message-commit', undefined, undefined, 'message-commit'])
  })
})

describe('buildPiArgs tool allowlist', () => {
  const prompt = { systemPrompt: 'sys', prompt: 'User: hi' }

  it('keeps --no-tools without an allowlist', () => {
    expect(buildPiArgs(prompt)).toContain('--no-tools')
    expect(buildPiArgs(prompt, undefined, { tools: [] })).toContain('--no-tools')
  })

  it('enables exactly the allowlisted tools', () => {
    const args = buildPiArgs(prompt, undefined, { tools: ['read', 'tuff_search_files'] })
    expect(args).not.toContain('--no-tools')
    const flagIndex = args.indexOf('--tools')
    expect(flagIndex).toBeGreaterThan(-1)
    expect(args[flagIndex + 1]).toBe('read,tuff_search_files')
  })

  it('drops blank entries rather than emitting an empty allowlist', () => {
    expect(buildPiArgs(prompt, undefined, { tools: [' ', ''] })).toContain('--no-tools')
  })

  it('keeps extension discovery off in every mode — the forwarder loads by path', () => {
    // Discovery-on used to be how the tool forwarder loaded, which also pulled
    // the user's entire globally installed extension park into headless runs.
    // The forwarder now rides in through an explicit `-e`, which pi honours
    // even under `--no-extensions`, so isolation is unconditional.
    expect(buildPiArgs(prompt)).toContain('--no-extensions')
    expect(buildPiArgs(prompt, undefined, { tools: ['tuff_read_file'] })).toContain(
      '--no-extensions'
    )
  })

  it('never loads skills, sessions or context files either way', () => {
    for (const args of [buildPiArgs(prompt), buildPiArgs(prompt, undefined, { tools: ['read'] })]) {
      expect(args).toContain('--no-session')
      expect(args).toContain('--no-skills')
      expect(args).toContain('--no-context-files')
    }
  })
})

/**
 * A Home turn continues the conversation's own native Pi transcript. `--session-id` creates that
 * transcript, `--session` resumes it; a call without a session binding must keep the ephemeral
 * `--no-session` shape, or the shared quick-invoke workspace would start persisting Pi sessions on
 * the user's machine. Flipping `create` for an existing binding forks a second transcript, so the
 * flag/id pair is the contract, not the mere presence of a session flag.
 */
describe('buildPiArgs native session selector', () => {
  const prompt = { systemPrompt: 'sys', prompt: 'hi' }
  const isolationFlags = ['--no-tools', '--no-extensions', '--no-skills', '--no-context-files']

  it('creates the Home transcript with --session-id instead of going session-less', () => {
    const args = buildPiArgs(prompt, undefined, { session: { id: 'native-1', create: true } })

    expect(args.slice(args.indexOf('--session-id'), args.indexOf('--session-id') + 2)).toEqual([
      '--session-id',
      'native-1'
    ])
    expect(args).not.toContain('--no-session')
    expect(args).not.toContain('--session')
  })

  it('resumes the existing Home transcript with --session and the same id', () => {
    const args = buildPiArgs(prompt, undefined, { session: { id: 'native-1', create: false } })

    expect(args.slice(args.indexOf('--session'), args.indexOf('--session') + 2)).toEqual([
      '--session',
      'native-1'
    ])
    expect(args).not.toContain('--session-id')
    expect(args).not.toContain('--no-session')
  })

  it('keeps every isolation flag when a session is resumed', () => {
    const args = buildPiArgs(prompt, undefined, { session: { id: 'native-1', create: false } })
    for (const flag of isolationFlags) expect(args).toContain(flag)
  })

  it('stays ephemeral when the caller has no session binding', () => {
    for (const args of [buildPiArgs(prompt), buildPiArgs(prompt, undefined, { tools: ['read'] })]) {
      expect(args).toContain('--no-session')
      expect(args).not.toContain('--session')
      expect(args).not.toContain('--session-id')
    }
  })
})

/**
 * A bound Home session already holds the earlier turns in Pi's own transcript, so the positional
 * prompt must be exactly the newest user turn. Framing the app-visible history again would replay
 * every prior assistant message into the same native session — and pi records a positional argument
 * as a user message, so the replay would double as a fabricated user turn.
 *
 * The bootstrap case is the opposite side of the same contract: the one send before any pointer
 * exists must carry the visible history, because that transcript is the only place it will live.
 */
describe('buildPiPrompt native continuation', () => {
  const history = [
    { role: 'user' as const, content: 'first question' },
    { role: 'assistant' as const, content: 'PRIOR_ASSISTANT_CANARY' },
    { role: 'user' as const, content: 'newest question' }
  ]

  it('sends only the newest user turn when the native transcript owns the history', () => {
    const prompt = buildPiPrompt(history, { nativeContinuation: true })

    expect(prompt.prompt).toBe('newest question')
    expect(prompt.prompt).not.toContain('PRIOR_ASSISTANT_CANARY')
    expect(prompt.prompt).not.toContain('Conversation so far')
    expect(prompt.prompt).not.toContain('first question')
  })

  it('seeds the visible history once when no native pointer exists yet', () => {
    const prompt = buildPiPrompt(history)

    expect(prompt.prompt).toContain('Conversation so far')
    expect(prompt.prompt).toContain('PRIOR_ASSISTANT_CANARY')
    expect(prompt.prompt).toContain('newest question')
  })

  it('does not let the bootstrap budget pressure a continuation send', () => {
    // Pi's own compaction governs the stored context; the app-side bootstrap cap must never drop
    // or annotate turns on a send that Pi already owns.
    const giant = 'y'.repeat(PI_CLI_TRANSCRIPT_CHAR_BUDGET + 5000)
    const prompt = buildPiPrompt(
      [
        { role: 'user', content: 'old' },
        { role: 'assistant', content: 'reply' },
        { role: 'user', content: giant }
      ],
      { nativeContinuation: true }
    )

    expect(prompt.prompt).toBe(giant)
    expect(prompt.prompt).not.toContain('omitted')
  })
})

describe('multi-CLI registry, provider detection, and executable probing', () => {
  const envKeys = [
    'TUFF_PI_CLI_PATH',
    'TUFF_OMP_CLI_PATH',
    'TUFF_CODEX_CLI_PATH',
    'TUFF_CLAUDE_CLI_PATH',
    'TUFF_ANTIGRAVITY_CLI_PATH',
    'TUFF_OPENCODE_CLI_PATH',
    'TUFF_GEMINI_CLI_PATH',
    'TUFF_KIRO_CLI_PATH',
    'TUFF_CURSOR_CLI_PATH',
    'PATH'
  ]
  const savedEnv: Record<string, string | undefined> = {}
  let tempDir: string | null = null

  beforeEach(async () => {
    for (const key of envKeys) savedEnv[key] = process.env[key]
    tempDir = await mkdtemp(join(tmpdir(), 'tuff-pi-cli-runtime-'))
    resetAllCliExecutableCaches()
  })

  afterEach(async () => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) delete process.env[key]
      else process.env[key] = savedEnv[key]
    }
    resetAllCliExecutableCaches()
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => undefined)
      tempDir = null
    }
  })

  async function makeBin(name: string): Promise<string> {
    const file = join(tempDir!, name)
    await writeFile(file, '#!/bin/sh\nexit 0\n', 'utf8')
    await chmod(file, 0o755)
    return file
  }

  function makeConfig(id: string, origin?: string): IntelligenceProviderConfig {
    return {
      id,
      type: IntelligenceProviderType.LOCAL,
      name: id,
      enabled: true,
      priority: 1,
      models: [],
      timeout: 30_000,
      capabilities: ['text.chat'],
      ...(origin ? { metadata: { origin } } : {})
    }
  }

  it('recognizes all 9 local CLI provider configs by id or metadata.origin and ignores non-CLI local providers', () => {
    const cliPairs: Array<[string, string]> = [
      [PI_CLI_PROVIDER_ID, 'pi-cli'],
      [OMP_CLI_PROVIDER_ID, 'omp-cli'],
      [CODEX_CLI_PROVIDER_ID, 'codex-cli'],
      [CLAUDE_CLI_PROVIDER_ID, 'claude-cli'],
      [ANTIGRAVITY_CLI_PROVIDER_ID, ANTIGRAVITY_CLI_ORIGIN],
      [OPENCODE_CLI_PROVIDER_ID, OPENCODE_CLI_ORIGIN],
      [GEMINI_CLI_PROVIDER_ID, GEMINI_CLI_ORIGIN],
      [KIRO_CLI_PROVIDER_ID, KIRO_CLI_ORIGIN],
      [CURSOR_CLI_PROVIDER_ID, CURSOR_CLI_ORIGIN]
    ]

    for (const [id, origin] of cliPairs) {
      expect(isCliAgentProviderConfig(makeConfig(id))).toBe(true)
      expect(isCliAgentProviderConfig(makeConfig('custom-local-id', origin))).toBe(true)
    }
    expect(isCliAgentProviderConfig(makeConfig('ollama-local'))).toBe(false)
    expect(isCliAgentProviderConfig(makeConfig('lmstudio', 'lmstudio'))).toBe(false)
  })

  it('registers LOCAL_CLI_PROFILE_SPECS and CLI_PROFILE_PROVIDER_MAP for default-pi and all 8 external CLIs', () => {
    expect(LOCAL_CLI_PROFILE_SPECS.map((spec) => spec.id)).toEqual([
      'default-pi',
      CLAUDE_CLI_PROFILE_ID,
      CODEX_CLI_PROFILE_ID,
      OMP_CLI_PROFILE_ID,
      ANTIGRAVITY_CLI_PROFILE_ID,
      OPENCODE_CLI_PROFILE_ID,
      GEMINI_CLI_PROFILE_ID,
      KIRO_CLI_PROFILE_ID,
      CURSOR_CLI_PROFILE_ID
    ])

    expect(CLI_PROFILE_PROVIDER_MAP).toEqual({
      'default-pi': PI_CLI_PROVIDER_ID,
      [CLAUDE_CLI_PROFILE_ID]: CLAUDE_CLI_PROVIDER_ID,
      [CODEX_CLI_PROFILE_ID]: CODEX_CLI_PROVIDER_ID,
      [OMP_CLI_PROFILE_ID]: OMP_CLI_PROVIDER_ID,
      [ANTIGRAVITY_CLI_PROFILE_ID]: ANTIGRAVITY_CLI_PROVIDER_ID,
      [OPENCODE_CLI_PROFILE_ID]: OPENCODE_CLI_PROVIDER_ID,
      [GEMINI_CLI_PROFILE_ID]: GEMINI_CLI_PROVIDER_ID,
      [KIRO_CLI_PROFILE_ID]: KIRO_CLI_PROVIDER_ID,
      [CURSOR_CLI_PROFILE_ID]: CURSOR_CLI_PROVIDER_ID
    })
  })

  it('probes and summarizes all 9 CLI executables by command name without leaking paths', async () => {
    const missing = join(tempDir!, 'does-not-exist')
    process.env.TUFF_PI_CLI_PATH = missing
    process.env.TUFF_OMP_CLI_PATH = missing
    process.env.TUFF_CODEX_CLI_PATH = missing
    process.env.TUFF_CLAUDE_CLI_PATH = missing
    process.env.TUFF_ANTIGRAVITY_CLI_PATH = await makeBin('agy')
    process.env.TUFF_OPENCODE_CLI_PATH = await makeBin('opencode')
    process.env.TUFF_GEMINI_CLI_PATH = await makeBin('gemini')
    process.env.TUFF_KIRO_CLI_PATH = await makeBin('kiro')
    process.env.TUFF_CURSOR_CLI_PATH = await makeBin('agent')
    resetAllCliExecutableCaches()

    const summary = await probeAllCliExecutables()
    expect(summary).toEqual({
      pi: 'absent',
      omp: 'absent',
      codex: 'absent',
      claude: 'absent',
      antigravity: 'agy',
      opencode: 'opencode',
      gemini: 'gemini',
      kiro: 'kiro',
      cursor: 'agent'
    })
    expect(describeResolvedCliExecutables()).toEqual(summary)
    expect(JSON.stringify(summary)).not.toContain(tempDir!)

    // Resetting all caches drops the memoised entries cleanly
    resetAllCliExecutableCaches()
    expect(describeResolvedCliExecutables().antigravity).toBe('absent')
    expect(describeResolvedCliExecutables().pi).toBe('unprobed')
  })
})
