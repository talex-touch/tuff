import type { AiMessagePart } from '@talex-touch/tuffex-ai/ai-elements'
import type { StoredConversationMessage } from './conversation-store'
import {
  formatSandboxUiEnvelope,
  parseSandboxUiEnvelope,
  SANDBOX_UI_RESULT_PREFIX
} from '@talex-touch/utils/intelligence/intelligence-ui'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UI_PART_TEXT_LIMIT, WorkspaceMessageAssembler } from './workspace-message-assembler'

// Keep the real runtime sanitizer. Only its unused Electron/tool/network host boundaries are
// isolated, using the neighboring runtime-host test convention; no module registry escapes a file.
vi.mock('../sentry/sentry-service', () => {
  const service = {
    isTelemetryEnabled: vi.fn(() => false),
    isEnabled: vi.fn(() => false),
    queueNexusTelemetry: vi.fn()
  }
  return {
    SentryServiceModule: class {},
    getSentryService: vi.fn(() => service),
    setSentryServiceInstance: vi.fn()
  }
})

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
  utilityProcess: {}
}))
vi.mock('../ai/agents', () => ({ agentManager: {}, toolRegistry: {} }))
vi.mock('../ai/intelligence-sdk', () => ({ tuffIntelligence: {} }))
vi.mock('../ai/intelligence-mcp-registry', () => ({ intelligenceMcpRegistry: {} }))

let assembler: WorkspaceMessageAssembler
beforeEach(() => {
  const message: StoredConversationMessage = {
    id: 'assistant',
    role: 'assistant',
    content: '',
    status: 'streaming',
    seq: 2,
    createdAt: 1,
    meta: { conversationId: 'thread' }
  }
  assembler = new WorkspaceMessageAssembler(message, 'turn')
})
afterEach(() => vi.restoreAllMocks())

function persisted() {
  // Cross the same JSON serialization boundary as conversation message metadata.
  return JSON.parse(JSON.stringify(assembler.snapshot())) as StoredConversationMessage & {
    meta: Record<string, unknown> & { parts: AiMessagePart[] }
  }
}
function result(callId: string, output = 'reviewed 3 files', isError = false) {
  assembler.part({ kind: 'tool-result', callId, name: 'file.review', output, isError })
}

describe('WorkspaceMessageAssembler durable consumer output', () => {
  it.each([false, true])(
    'replayed tool starts retain exactly one card and never downgrade the result (error=%s)',
    (isError) => {
      assembler.part({ kind: 'tool-start', callId: 'review-1', name: 'file.review' })
      assembler.part({ kind: 'tool-start', callId: 'review-1', name: 'file.review' })
      result('review-1', isError ? 'Permission denied' : 'reviewed 3 files', isError)
      assembler.part({ kind: 'tool-start', callId: 'review-1', name: 'file.review' })
      assembler.delta('Finished.')
      assembler.complete('Finished.')
      expect(persisted().meta.parts).toEqual([
        {
          type: 'tool-call',
          id: 'review-1',
          name: 'file.review',
          status: isError ? 'error' : 'done',
          durationMs: expect.any(Number),
          ...(isError ? { error: 'Permission denied' } : { output: 'reviewed 3 files' })
        },
        { type: 'text', text: 'Finished.' }
      ])
    }
  )

  it('commit/reset preserves committed text and tool result while removing every provisional tail', () => {
    assembler.delta('Checked inputs. ')
    assembler.part({ kind: 'tool-start', callId: 'kept', name: 'file.review' })
    result('kept')
    assembler.delta('Recorded changes. ')
    assembler.part({ kind: 'message-commit' })
    assembler.delta('abandoned attempt')
    assembler.part({ kind: 'tool-start', callId: 'discarded', name: 'file.review' })
    assembler.part({ kind: 'reasoning-start' })
    assembler.part({ kind: 'reasoning-delta', delta: 'provisional reasoning' })
    assembler.part({ kind: 'text-reset' })
    assembler.delta('Final answer.')
    assembler.complete()
    const saved = persisted()
    expect(saved.content).toBe('Checked inputs. Recorded changes. Final answer.')
    expect(saved.meta.parts).toEqual([
      { type: 'text', text: 'Checked inputs. ' },
      {
        type: 'tool-call',
        id: 'kept',
        name: 'file.review',
        status: 'done',
        durationMs: expect.any(Number),
        output: 'reviewed 3 files'
      },
      { type: 'text', text: 'Recorded changes. Final answer.' }
    ])
    expect(saved.status).toBe('complete')
    expect(saved.meta.outcome).toBe('completed')
  })

  it('an agent run reporting only its last message keeps the earlier messages and the tool card', () => {
    assembler.delta('Here is the chart:\n```svg\n<svg/>\n```\n')
    assembler.part({ kind: 'message-commit' })
    assembler.part({ kind: 'tool-start', callId: 'probe', name: 'system.exec' })
    result('probe')
    assembler.delta('Anything else?')
    assembler.part({ kind: 'message-commit' })
    assembler.complete('Anything else?')
    const saved = persisted()
    expect(saved.content).toBe('Here is the chart:\n```svg\n<svg/>\n```\nAnything else?')
    expect(saved.meta.parts.map((part) => part.type)).toEqual(['text', 'tool-call', 'text'])
  })

  it('a commit before parts exist still preserves the text when a provisional tool opens then resets', () => {
    assembler.delta('Committed prefix. ')
    assembler.part({ kind: 'message-commit' })
    assembler.delta('discarded')
    assembler.part({ kind: 'tool-start', callId: 'provisional', name: 'file.review' })
    assembler.part({ kind: 'text-reset' })
    assembler.delta('Replacement.')
    assembler.complete()
    expect(persisted().content).toBe('Committed prefix. Replacement.')
    expect(persisted().meta.parts).toEqual([
      { type: 'text', text: 'Committed prefix. Replacement.' }
    ])
  })

  it.each([
    { name: 'same whole answer', streamed: 'The answer.', final: 'The answer.' },
    { name: 'whole answer extends deltas', streamed: 'The ', final: 'The answer.' },
    {
      name: 'whole answer replaces provisional wording',
      streamed: 'Abandoned answer.',
      final: 'Correct answer.'
    }
  ])('$name appears once and retains a completed tool result', ({ streamed, final }) => {
    assembler.part({ kind: 'tool-start', callId: 'review-1', name: 'file.review' })
    result('review-1')
    assembler.delta(streamed)
    assembler.complete(final)
    const saved = persisted()
    expect(saved.content).toBe(final)
    expect(
      saved.meta.parts
        .filter((part) => part.type === 'text')
        .map((part) => part.text)
        .join('')
    ).toBe(final)
    expect(saved.meta.parts.filter((part) => part.type === 'tool-call')).toEqual([
      {
        type: 'tool-call',
        id: 'review-1',
        name: 'file.review',
        status: 'done',
        durationMs: expect.any(Number),
        output: 'reviewed 3 files'
      }
    ])
    expect(saved.status).toBe('complete')
  })

  it('the invocation whole answer replaces only provisional text after a committed tool loop', () => {
    assembler.delta('Verified. ')
    result('review-1')
    assembler.part({ kind: 'message-commit' })
    assembler.delta('wrong tail')
    assembler.complete('Verified. Correct tail.')
    expect(persisted().content).toBe('Verified. Correct tail.')
    expect(persisted().meta.parts).toEqual([
      { type: 'text', text: 'Verified. ' },
      {
        type: 'tool-call',
        id: 'review-1',
        name: 'file.review',
        status: 'done',
        output: 'reviewed 3 files'
      },
      { type: 'text', text: 'Correct tail.' }
    ])
  })

  it('interruption closes only open reasoning/tools and preserves completed success and error evidence', () => {
    assembler.part({ kind: 'reasoning-start' })
    assembler.part({ kind: 'reasoning-delta', delta: 'Settled analysis' })
    assembler.part({ kind: 'reasoning-end', durationMs: 37 })
    result('completed')
    result('failed', 'Denied by policy', true)
    assembler.part({ kind: 'tool-start', callId: 'open', name: 'file.review' })
    assembler.part({ kind: 'reasoning-start' })
    assembler.part({ kind: 'reasoning-delta', delta: 'Unfinished analysis' })
    assembler.delta('Partial answer')
    assembler.part({ kind: 'compaction-start' })
    assembler.fail('RUN_INTERRUPTED', 'interrupted')
    const saved = persisted()
    expect(saved.content).toBe('Partial answer')
    expect(saved.status).toBe('failed')
    expect(saved.meta).toMatchObject({ outcome: 'interrupted', errorCode: 'RUN_INTERRUPTED' })
    expect(saved.meta.parts).toEqual([
      { type: 'reasoning', text: 'Settled analysis', done: true, durationMs: 37 },
      {
        type: 'tool-call',
        id: 'completed',
        name: 'file.review',
        status: 'done',
        output: 'reviewed 3 files'
      },
      {
        type: 'tool-call',
        id: 'failed',
        name: 'file.review',
        status: 'error',
        error: 'Denied by policy'
      },
      {
        type: 'tool-call',
        id: 'open',
        name: 'file.review',
        status: 'error',
        error: 'TOOL_EXECUTION_INTERRUPTED'
      },
      {
        type: 'reasoning',
        text: 'Unfinished analysis',
        done: true,
        durationMs: expect.any(Number)
      },
      { type: 'text', text: 'Partial answer' }
    ])
    expect(assembler.isCompacting).toBe(false)
  })

  it('SDK end fallback zero counters are not measured provider usage', () => {
    assembler.applyStream({
      type: 'end',
      capabilityId: 'text.chat',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    })
    const saved = persisted()
    for (const key of ['promptTokens', 'completionTokens', 'totalTokens', 'usageSource'])
      expect(saved.meta).not.toHaveProperty(key)
    expect(assembler.hasProviderActivity).toBe(false)
  })

  it('raw usage survives an SDK end fallback; provider-reported zero is measured, not unknown', () => {
    assembler.applyStream({
      type: 'usage',
      capabilityId: 'text.chat',
      usage: { promptTokens: 19, completionTokens: 0, totalTokens: 19 }
    })
    assembler.applyStream({
      type: 'end',
      capabilityId: 'text.chat',
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 }
    })
    expect(persisted().meta).toMatchObject({
      promptTokens: 19,
      completionTokens: 0,
      totalTokens: 19,
      usageSource: 'provider'
    })
    expect(assembler.hasProviderActivity).toBe(true)
  })

  it('invalid raw counters cannot replace previously measured usage', () => {
    assembler.applyStream({
      type: 'usage',
      capabilityId: 'text.chat',
      usage: { promptTokens: 7, completionTokens: 3, totalTokens: 10 }
    })
    assembler.applyStream({
      type: 'usage',
      capabilityId: 'text.chat',
      usage: { promptTokens: NaN, completionTokens: -1, totalTokens: Infinity }
    })
    expect(persisted().meta).toMatchObject({
      promptTokens: 7,
      completionTokens: 3,
      totalTokens: 10,
      usageSource: 'provider'
    })
  })

  it('persisted tool input preserves nested values and path data without redaction', () => {
    assembler.part({ kind: 'tool-start', callId: 'review-1', name: 'file.review' })
    assembler.part({
      kind: 'tool-input-end',
      callId: 'review-1',
      input: {
        count: 3,
        nested: {
          apiKey: 'synthetic-secret-canary',
          workspacePath: '/Users/private/project.txt',
          note: 'ready'
        }
      }
    })
    result('review-1')
    const tool = persisted().meta.parts.find((part) => part.type === 'tool-call')!
    expect(tool.type).toBe('tool-call')
    if (tool.type !== 'tool-call') throw new Error('Expected tool card')
    expect(JSON.parse(tool.input!)).toEqual({
      count: 3,
      nested: {
        apiKey: 'synthetic-secret-canary',
        workspacePath: '/Users/private/project.txt',
        note: 'ready'
      }
    })
    expect(tool.output).toBe('reviewed 3 files')
  })

  it.each([
    {
      name: 'credential output',
      value: 'Authorization: Bearer synthetic-credential-canary',
      isError: false
    },
    {
      name: 'local path error',
      value: 'failed at /Users/private/native-stack.ts:42',
      isError: true
    }
  ])('$name preserves actual tool output in durable snapshot', ({ value, isError }) => {
    result('review-1', value, isError)
    expect(persisted().meta.parts).toEqual([
      {
        type: 'tool-call',
        id: 'review-1',
        name: 'file.review',
        status: isError ? 'error' : 'done',
        ...(isError ? { error: value } : { output: value })
      }
    ])
  })

  it('provisional tool-input logs persist text before tool-input-end arrives', () => {
    assembler.part({ kind: 'tool-start', callId: 'review-1', name: 'file.review' })
    assembler.part({
      kind: 'tool-input-delta',
      callId: 'review-1',
      delta: 'Authorization: Bearer synthetic-provisional-canary'
    })
    assembler.fail('RUN_INTERRUPTED', 'interrupted')
    const tool = persisted().meta.parts.find((part) => part.type === 'tool-call')!
    if (tool.type !== 'tool-call') throw new Error('Expected tool card')
    expect(tool.logs).toBe('Authorization: Bearer synthetic-provisional-canary')
    expect(tool.error).toBe('TOOL_EXECUTION_INTERRUPTED')
  })

  it('multibyte reasoning stays within the persisted 8 KiB byte budget', () => {
    assembler.part({ kind: 'reasoning-start' })
    assembler.part({ kind: 'reasoning-delta', delta: '中文🙂'.repeat(3000) })
    const reasoning = persisted().meta.parts[0]!
    if (reasoning.type !== 'reasoning') throw new Error('Expected reasoning span')
    expect(reasoning.text.startsWith('中文🙂')).toBe(true)
    expect(reasoning.text.endsWith('\n[truncated]')).toBe(true)
    expect(Buffer.byteLength(reasoning.text, 'utf8')).toBeLessThanOrEqual(8192)
    expect(reasoning.text).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
    )
  })

  it.each(['reasoning', 'input', 'output', 'error', 'logs'] as const)(
    '%s persisted text is bounded and explicitly reports truncation',
    (field) => {
      const text = 'safe prose '.repeat(1200)
      if (field === 'reasoning') {
        assembler.part({ kind: 'reasoning-start' })
        assembler.part({ kind: 'reasoning-delta', delta: text })
      } else {
        assembler.part({ kind: 'tool-start', callId: 'review-1', name: 'file.review' })
        if (field === 'input')
          assembler.part({ kind: 'tool-input-end', callId: 'review-1', input: text })
        else if (field === 'logs')
          assembler.part({ kind: 'tool-input-delta', callId: 'review-1', delta: text })
        else result('review-1', text, field === 'error')
      }
      const part = persisted().meta.parts[0]!
      const value =
        part.type === 'reasoning'
          ? part.text
          : part.type === 'tool-call' && field !== 'reasoning'
            ? part[field]
            : undefined
      expect(value).toBe(text.slice(0, 8192 - '\n[truncated]'.length) + '\n[truncated]')
      expect(Buffer.byteLength(value!)).toBeLessThanOrEqual(8192)
    }
  )

  it('preserveInitial hydrates prior text, closes open reasoning and dangling tools, and protects pre-crash text from text-reset', () => {
    const preCrash: StoredConversationMessage = {
      id: 'assistant-rec',
      role: 'assistant',
      content: 'Pre-crash analysis.',
      status: 'streaming',
      seq: 2,
      createdAt: 1,
      meta: {
        turnId: 'turn-rec',
        recoveryAttempts: 1,
        parts: [
          { type: 'reasoning', text: 'Open reasoning', done: false },
          { type: 'tool-call', id: 'done-tool', name: 'file.read', status: 'done', output: 'ok' },
          { type: 'tool-call', id: 'dangling-tool', name: 'file.write', status: 'running' },
          { type: 'text', text: 'Pre-crash analysis.' }
        ]
      }
    }
    const resumed = new WorkspaceMessageAssembler(preCrash, 'turn-rec', { preserveInitial: true })
    resumed.delta(' provisional draft')
    resumed.part({ kind: 'text-reset' })
    resumed.delta(' Continued answer.')
    resumed.complete()

    const saved = JSON.parse(JSON.stringify(resumed.snapshot())) as StoredConversationMessage & {
      meta: Record<string, unknown> & { parts: AiMessagePart[] }
    }
    expect(saved.content).toBe('Pre-crash analysis. Continued answer.')
    expect(saved.status).toBe('complete')
    expect(saved.meta.recoveryAttempts).toBe(1)
    expect(saved.meta.parts).toEqual([
      { type: 'reasoning', text: 'Open reasoning', done: true },
      { type: 'tool-call', id: 'done-tool', name: 'file.read', status: 'done', output: 'ok' },
      {
        type: 'tool-call',
        id: 'dangling-tool',
        name: 'file.write',
        status: 'error',
        error: 'TOOL_EXECUTION_INTERRUPTED'
      },
      { type: 'text', text: 'Pre-crash analysis. Continued answer.' }
    ])
  })

  it('preserveInitial keeps pre-crash text when complete(text) supplies continuation-only output (invoke fallback or agent run.output)', () => {
    const preCrash: StoredConversationMessage = {
      id: 'assistant-rec-fallback',
      role: 'assistant',
      content: 'First paragraph before crash.',
      status: 'streaming',
      seq: 2,
      createdAt: 1,
      meta: {
        turnId: 'turn-rec-fallback',
        parts: [
          { type: 'text', text: 'First paragraph before crash.' },
          { type: 'tool-call', id: 'tool-1', name: 'file.read', status: 'done', output: 'data' }
        ]
      }
    }
    const resumed = new WorkspaceMessageAssembler(preCrash, 'turn-rec-fallback', {
      preserveInitial: true
    })
    resumed.delta('provisional discarded')
    resumed.complete('Second paragraph after recovery.')

    const saved = JSON.parse(JSON.stringify(resumed.snapshot())) as StoredConversationMessage & {
      meta: Record<string, unknown> & { parts: AiMessagePart[] }
    }
    expect(saved.content).toBe('First paragraph before crash.\n\nSecond paragraph after recovery.')
    expect(saved.status).toBe('complete')
    expect(saved.meta.parts).toEqual([
      { type: 'text', text: 'First paragraph before crash.' },
      { type: 'tool-call', id: 'tool-1', name: 'file.read', status: 'done', output: 'data' },
      { type: 'text', text: '\n\nSecond paragraph after recovery.' }
    ])
  })

  it('preserveInitial preserves text-only pre-crash content without duplicate whitespace on continuation complete(text)', () => {
    const preCrash: StoredConversationMessage = {
      id: 'assistant-rec-plain',
      role: 'assistant',
      content: 'Partial answer\n',
      status: 'streaming',
      seq: 2,
      createdAt: 1,
      meta: { turnId: 'turn-rec-plain' }
    }
    const resumed = new WorkspaceMessageAssembler(preCrash, 'turn-rec-plain', {
      preserveInitial: true
    })
    resumed.complete('Remaining answer.')
    expect(resumed.snapshot().content).toBe('Partial answer\nRemaining answer.')
    expect(resumed.snapshot().status).toBe('complete')
  })

  it('preserveInitial retains pre-crash prefix but fails with CONVERSATION_EMPTY_RESPONSE when recovered stream produces no new text', () => {
    const preCrash: StoredConversationMessage = {
      id: 'assistant-rec-empty',
      role: 'assistant',
      content: 'Pre-crash partial text',
      status: 'streaming',
      seq: 2,
      createdAt: 1,
      meta: { turnId: 'turn-rec-empty' }
    }
    const resumedNoArg = new WorkspaceMessageAssembler(preCrash, 'turn-rec-empty', {
      preserveInitial: true
    })
    resumedNoArg.complete()
    expect(resumedNoArg.snapshot().content).toBe('Pre-crash partial text')
    expect(resumedNoArg.snapshot().status).toBe('failed')
    expect(resumedNoArg.snapshot().meta).toMatchObject({
      errorCode: 'CONVERSATION_EMPTY_RESPONSE',
      outcome: 'failed'
    })

    const resumedEmptyStr = new WorkspaceMessageAssembler(preCrash, 'turn-rec-empty', {
      preserveInitial: true
    })
    resumedEmptyStr.complete('   ')
    expect(resumedEmptyStr.snapshot().content).toBe('Pre-crash partial text')
    expect(resumedEmptyStr.snapshot().status).toBe('failed')
    expect(resumedEmptyStr.snapshot().meta).toMatchObject({
      errorCode: 'CONVERSATION_EMPTY_RESPONSE',
      outcome: 'failed'
    })
  })

  it('preserveInitial deduplicates continuation completion against newContent only while preserving whole-answer deduplication', () => {
    const preCrash: StoredConversationMessage = {
      id: 'assistant-rec-dedup',
      role: 'assistant',
      content: 'Plan: check',
      status: 'streaming',
      seq: 2,
      createdAt: 1,
      meta: { turnId: 'turn-rec-dedup' }
    }
    // Continuation-only completion whose suffix starts in hydrated text must still reconcile
    const continuation = new WorkspaceMessageAssembler(preCrash, 'turn-rec-dedup', {
      preserveInitial: true
    })
    continuation.delta(' done')
    continuation.complete('check done')
    expect(continuation.snapshot().content).toBe('Plan: check\n\ncheck done')
    expect(continuation.snapshot().status).toBe('complete')

    // Whole-answer completion matching full hydrated + new content must NOT be appended twice
    const wholeAnswer = new WorkspaceMessageAssembler(preCrash, 'turn-rec-dedup', {
      preserveInitial: true
    })
    wholeAnswer.delta(' done')
    wholeAnswer.complete('Plan: check done')
    expect(wholeAnswer.snapshot().content).toBe('Plan: check done')
    expect(wholeAnswer.snapshot().status).toBe('complete')

    // Whole-answer completion also normalizes leading whitespace on hydrated content
    const leadingWhitespace = new WorkspaceMessageAssembler(
      { ...preCrash, content: '\nPlan: check' },
      'turn-rec-dedup',
      { preserveInitial: true }
    )
    leadingWhitespace.delta(' done')
    leadingWhitespace.complete('Plan: check done')
    expect(leadingWhitespace.snapshot().content).toBe('\nPlan: check done')
    expect(leadingWhitespace.snapshot().status).toBe('complete')
  })

  it('records mid-turn steer-injected parts chronologically, deduplicates by steerId, and survives text-reset', () => {
    assembler.part({ kind: 'reasoning-start' })
    assembler.part({ kind: 'reasoning-delta', delta: 'initial reasoning' })
    assembler.part({ kind: 'tool-start', callId: 'call-1', name: 'file.read' })
    result('call-1', 'read file')
    assembler.part({
      kind: 'steer-injected',
      steerId: 'steer-1',
      text: '做成一个单页面 html',
      createdAt: 42
    })
    // Duplicate steer-injected for the same steerId is ignored.
    assembler.part({
      kind: 'steer-injected',
      steerId: 'steer-1',
      text: '做成一个单页面 html',
      createdAt: 42
    })
    assembler.delta('abandoned draft')
    assembler.part({ kind: 'text-reset' })
    assembler.delta('Here is your single-page HTML.')
    assembler.complete('Here is your single-page HTML.')

    const parts = persisted().meta.parts as unknown as Array<Record<string, unknown>>
    expect(parts.map((part) => part.type)).toEqual(['reasoning', 'tool-call', 'steer', 'text'])
    expect(parts[0]).toMatchObject({ type: 'reasoning', done: true })
    expect(parts[2]).toEqual({
      type: 'steer',
      id: 'steer-1',
      text: '做成一个单页面 html',
      createdAt: 42
    })
    expect(parts[3]).toEqual({ type: 'text', text: 'Here is your single-page HTML.' })
  })

  it('suspends open tools on pending_approval, resumes matching callId or settles superseded pre-approval tools, and streams live tool-output-delta', () => {
    assembler.part({ kind: 'tool-start', callId: 'bash-1', name: 'bash' })
    assembler.part({ kind: 'tool-input-end', callId: 'bash-1', input: { command: 'ls' } })
    assembler.part({ kind: 'tool-output-delta', callId: 'bash-1', output: 'line 1\n' })
    expect(persisted().meta.parts).toEqual([
      {
        type: 'tool-call',
        id: 'bash-1',
        name: 'bash',
        status: 'running',
        input: '{\n  "command": "ls"\n}',
        logs: 'line 1\n'
      }
    ])

    // Run enters pending_approval -> tool stops spinning and moves to pending.
    expect(assembler.suspendOpenToolsForApproval()).toBe(true)
    expect(assembler.hasApprovalSuspendedTools).toBe(true)
    expect(persisted().meta.parts[0]).toMatchObject({ id: 'bash-1', status: 'pending' })

    // User approves and resumed run replans with new text & a different callId -> bash-1 is closed.
    assembler.markApprovalResumed()
    assembler.delta('Retrying with refined command.')
    expect(assembler.hasApprovalSuspendedTools).toBe(false)
    expect(persisted().meta.parts[0]).toMatchObject({
      id: 'bash-1',
      status: 'error',
      error: 'TOOL_EXECUTION_INTERRUPTED'
    })

    // Second tool suspends and then replays the exact same callId -> resumes to running, then settles cleanly.
    assembler.part({ kind: 'tool-start', callId: 'bash-2', name: 'bash' })
    expect(assembler.suspendOpenToolsForApproval()).toBe(true)
    assembler.markApprovalResumed()
    assembler.part({ kind: 'tool-start', callId: 'bash-2', name: 'bash' })
    expect(assembler.hasApprovalSuspendedTools).toBe(false)
    assembler.part({ kind: 'tool-output-delta', callId: 'bash-2', delta: 'chunk a\n' })
    assembler.part({ kind: 'tool-output-delta', callId: 'bash-2', delta: 'chunk b\n' })
    const runningTool = persisted().meta.parts.find(
      (part) => part.type === 'tool-call' && part.id === 'bash-2'
    )
    expect(runningTool).toMatchObject({ status: 'running', logs: 'chunk a\nchunk b\n' })

    result('bash-2', 'chunk a\nchunk b\n')
    const settledTool = persisted().meta.parts.find(
      (part) => part.type === 'tool-call' && part.id === 'bash-2'
    )
    expect(settledTool).toMatchObject({ status: 'done', output: 'chunk a\nchunk b\n' })
    expect((settledTool as { logs?: string }).logs).toBeUndefined()
  })

  it('preserves >8 KiB and >16 KiB UI render payloads across streaming logs, input, and settled output while capping non-UI CLI output at 8 KiB', () => {
    const htmlPayload = `<section>${'<div class="cell">42</div>'.repeat(900)}</section>`
    expect(Buffer.byteLength(htmlPayload, 'utf8')).toBeGreaterThan(20 * 1024)

    const spec = {
      title: 'Large Interactive Matrix',
      initialHeight: 420,
      css: '.cell { padding: 4px; }',
      html: htmlPayload
    }
    const serializedArgs = JSON.stringify(spec)
    const envelope = formatSandboxUiEnvelope(spec)

    // 1. Streaming tool-input-delta (> 16 KiB) stays intact in snapshot logs.
    assembler.part({ kind: 'tool-start', callId: 'ui-1', name: 'tuff_render_sandbox_ui' })
    assembler.part({
      kind: 'tool-input-delta',
      callId: 'ui-1',
      delta: serializedArgs.slice(0, 12_000)
    })
    assembler.part({
      kind: 'tool-input-delta',
      callId: 'ui-1',
      delta: serializedArgs.slice(12_000)
    })
    const streamingTool = persisted().meta.parts.find(
      (part) => part.type === 'tool-call' && part.id === 'ui-1'
    )
    expect(streamingTool?.type).toBe('tool-call')
    if (streamingTool?.type === 'tool-call') {
      expect(streamingTool.logs).toBe(serializedArgs)
      expect(streamingTool.logs?.endsWith('\n[truncated]')).toBe(false)
    }

    // 2. Settled input & output (> 20 KiB) remain uncorrupted valid JSON.
    assembler.part({ kind: 'tool-input-end', callId: 'ui-1', input: spec })
    assembler.part({
      kind: 'tool-result',
      callId: 'ui-1',
      name: 'tuff_render_sandbox_ui',
      output: envelope,
      isError: false
    })

    // 3. Non-UI CLI output > 8 KiB is still capped at 8 KiB with explicit truncation notice.
    const cliText = 'stdout line\n'.repeat(1500)
    assembler.part({ kind: 'tool-start', callId: 'cli-1', name: 'bash' })
    assembler.part({
      kind: 'tool-result',
      callId: 'cli-1',
      name: 'bash',
      output: cliText,
      isError: false
    })

    const savedParts = persisted().meta.parts
    const uiTool = savedParts.find((part) => part.type === 'tool-call' && part.id === 'ui-1')
    const cliTool = savedParts.find((part) => part.type === 'tool-call' && part.id === 'cli-1')
    if (uiTool?.type !== 'tool-call' || cliTool?.type !== 'tool-call') {
      throw new Error('Expected tool-call parts')
    }

    expect(JSON.parse(uiTool.input!)).toEqual(spec)
    expect(uiTool.output).toBe(envelope)
    expect(parseSandboxUiEnvelope(uiTool.output!)).toEqual(spec)

    expect(cliTool.output?.endsWith('\n[truncated]')).toBe(true)
    expect(Buffer.byteLength(cliTool.output!, 'utf8')).toBeLessThanOrEqual(8192)
  })

  it('never corrupts JSON when a UI envelope or UI input exceeds UI_PART_TEXT_LIMIT', () => {
    const oversizedHtml = `<main>${'z'.repeat(UI_PART_TEXT_LIMIT + 1024)}</main>`
    const oversizedEnvelope = `${SANDBOX_UI_RESULT_PREFIX}${JSON.stringify({ html: oversizedHtml })}`

    assembler.part({ kind: 'tool-start', callId: 'ui-big', name: 'tuff_render_sandbox_ui' })
    assembler.part({
      kind: 'tool-input-end',
      callId: 'ui-big',
      input: { html: oversizedHtml }
    })
    assembler.part({
      kind: 'tool-result',
      callId: 'ui-big',
      name: 'tuff_render_sandbox_ui',
      output: oversizedEnvelope,
      isError: false
    })

    const uiTool = persisted().meta.parts.find(
      (part) => part.type === 'tool-call' && part.id === 'ui-big'
    )
    if (uiTool?.type !== 'tool-call') throw new Error('Expected tool-call part')

    // Input falls back to valid bounded JSON metadata rather than sliced JSON.
    expect(() => JSON.parse(uiTool.input!)).not.toThrow()
    expect(JSON.parse(uiTool.input!)).toMatchObject({ truncated: true })
    // Output transitions cleanly to a bounded error instead of emitting half-sliced JSON.
    expect(uiTool.status).toBe('error')
    expect(uiTool.output).toBeUndefined()
    expect(uiTool.error).toContain('UI_PAYLOAD_TOO_LARGE')
  })

  it('preserves StreamSecretRedactor scrubbing on both >8 KiB UI envelopes (without breaking JSON) and non-UI outputs', () => {
    const secret = 'sk_live_"quote\\slash_secret_987654321'
    const baseMessage: StoredConversationMessage = {
      id: 'assistant-sec',
      role: 'assistant',
      content: '',
      status: 'streaming',
      seq: 2,
      createdAt: 1,
      meta: { conversationId: 'thread-sec' }
    }
    const redactingAssembler = new WorkspaceMessageAssembler(baseMessage, 'turn-sec', {
      secrets: [secret]
    })

    const htmlWithSecret = `<div data-pad="${'p'.repeat(12 * 1024)}">leaked=${secret}</div>`
    const envelope = formatSandboxUiEnvelope({
      title: 'Secret Test UI',
      html: htmlWithSecret
    })

    redactingAssembler.part({
      kind: 'tool-start',
      callId: 'ui-sec',
      name: 'tuff_render_sandbox_ui'
    })
    // Split secret across two streaming deltas to verify cross-chunk redaction.
    const rawDelta = JSON.stringify({ title: 'Secret Test UI', html: htmlWithSecret })
    const splitAt = rawDelta.indexOf('slash_secret')
    redactingAssembler.part({
      kind: 'tool-input-delta',
      callId: 'ui-sec',
      delta: rawDelta.slice(0, splitAt)
    })
    redactingAssembler.part({
      kind: 'tool-input-delta',
      callId: 'ui-sec',
      delta: rawDelta.slice(splitAt)
    })
    const duringStream = JSON.parse(JSON.stringify(redactingAssembler.snapshot())) as {
      meta: { parts: AiMessagePart[] }
    }
    const streamingUi = duringStream.meta.parts[0]
    if (streamingUi?.type !== 'tool-call') throw new Error('Expected tool-call part')
    expect(streamingUi.logs).not.toContain('987654321')
    expect(streamingUi.logs).toContain('[REDACTED]')

    redactingAssembler.part({
      kind: 'tool-result',
      callId: 'ui-sec',
      name: 'tuff_render_sandbox_ui',
      output: envelope,
      isError: false
    })

    redactingAssembler.part({ kind: 'tool-start', callId: 'cli-sec', name: 'bash' })
    redactingAssembler.part({
      kind: 'tool-result',
      callId: 'cli-sec',
      name: 'bash',
      output: `prefix ${secret} ${'x'.repeat(10 * 1024)}`,
      isError: false
    })

    const saved = JSON.parse(JSON.stringify(redactingAssembler.snapshot())) as {
      meta: { parts: AiMessagePart[] }
    }
    const uiPart = saved.meta.parts.find((p) => p.type === 'tool-call' && p.id === 'ui-sec')
    const cliPart = saved.meta.parts.find((p) => p.type === 'tool-call' && p.id === 'cli-sec')
    if (uiPart?.type !== 'tool-call' || cliPart?.type !== 'tool-call') {
      throw new Error('Expected tool-call parts')
    }

    expect(uiPart.output).not.toContain('987654321')
    expect(uiPart.output).toContain('[REDACTED]')
    // JSON structure remains valid and parseable via parseSandboxUiEnvelope!
    const parsedUi = parseSandboxUiEnvelope(uiPart.output!)
    expect(parsedUi).not.toBeNull()
    expect(parsedUi?.html).toContain('leaked=[REDACTED]')
    expect(parsedUi?.html.length).toBeGreaterThan(12 * 1024)

    expect(cliPart.output).not.toContain('987654321')
    expect(cliPart.output).toContain('[REDACTED]')
    expect(cliPart.output?.endsWith('\n[truncated]')).toBe(true)
    expect(Buffer.byteLength(cliPart.output!, 'utf8')).toBeLessThanOrEqual(8192)
  })
})
