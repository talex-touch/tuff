import type {
  IntelligenceInvokeOptions,
  IntelligenceProviderConfig,
  IntelligenceStreamChunk
} from '@talex-touch/tuff-intelligence'
import { ChildProcess } from 'node:child_process'
import { getEventListeners } from 'node:events'
import { existsSync, readdirSync } from 'node:fs'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IntelligenceProviderType } from '@talex-touch/tuff-intelligence'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { markSchedulerProfileAuthority } from '../intelligence-invoke-purpose'
import { PiCliProvider } from './pi-cli-provider'
import {
  ANTIGRAVITY_CLI_ORIGIN,
  ANTIGRAVITY_CLI_PROFILE_ID,
  ANTIGRAVITY_CLI_PROVIDER_ID,
  CLAUDE_CLI_ORIGIN,
  CLAUDE_CLI_PROFILE_ID,
  CLAUDE_CLI_PROVIDER_ID,
  PI_CLI_ORIGIN,
  PI_CLI_PROVIDER_ID,
  resetAllCliExecutableCaches,
  resetPiExecutableCache
} from './pi-cli-runtime'

/**
 * These run against a stub executable rather than a mocked `spawn`, because the behaviours under
 * test — line framing across chunk boundaries, exit codes, and whether cancellation actually reaps
 * the child — only exist at the process boundary a mock would replace.
 */
let workDir: string
let stubPath: string

const CONFIG: IntelligenceProviderConfig = {
  id: PI_CLI_PROVIDER_ID,
  type: IntelligenceProviderType.LOCAL,
  name: 'Pi (local CLI)',
  enabled: true,
  priority: 0,
  models: [],
  timeout: 120000,
  capabilities: ['text.chat'],
  metadata: { origin: PI_CLI_ORIGIN }
}

async function writeStub(body: string): Promise<void> {
  await writeFile(stubPath, `#!/usr/bin/env node\n${body}\n`, 'utf8')
  await chmod(stubPath, 0o755)
  resetPiExecutableCache()
  process.env.TUFF_PI_CLI_PATH = stubPath
}

function provider(): PiCliProvider {
  return new PiCliProvider({ ...CONFIG }, () => true)
}

function userTurn(content = 'hi') {
  return { messages: [{ role: 'user' as const, content }] }
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function imageTurn(content = 'what is this') {
  return {
    messages: [
      {
        role: 'user' as const,
        content,
        attachments: [
          {
            type: 'image' as const,
            dataUrl: `data:image/png;base64,${PNG_BYTES.toString('base64')}`,
            name: 'shot.png'
          }
        ]
      }
    ]
  }
}

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), 'pi-cli-provider-'))
  stubPath = join(workDir, 'pi-stub.js')
})

afterEach(async () => {
  delete process.env.TUFF_PI_CLI_PATH
  resetPiExecutableCache()
  await rm(workDir, { recursive: true, force: true })
})

describe('PiCliProvider.chatStream', () => {
  it('yields one chunk per text delta and carries provider/model through', async () => {
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      emit({ type: 'message_start', message: { role: 'assistant', provider: 'codex', model: 'gpt-5.6-terra' } })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'he' } })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'llo' } })
      emit({ type: 'agent_settled' })
    `)

    const chunks: Array<{ delta: string; model?: string }> = []
    for await (const chunk of provider().chatStream(userTurn(), {})) {
      chunks.push({ delta: chunk.delta, model: chunk.model })
    }

    expect(chunks.filter((chunk) => chunk.delta).map((chunk) => chunk.delta)).toEqual(['he', 'llo'])
    expect(chunks[0]?.model).toBe('gpt-5.6-terra')
    expect(chunks.at(-1)).toEqual({ delta: '', model: 'gpt-5.6-terra' })
  })

  it('reassembles a delta split across two stdout writes', async () => {
    // A JSON object arriving in two pieces must not be parsed as two lines; without line framing
    // this drops the delta entirely.
    await writeStub(`
      const line = JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'split' } })
      process.stdout.write(line.slice(0, 20))
      setTimeout(() => process.stdout.write(line.slice(20) + '\\n'), 10)
    `)

    const deltas: string[] = []
    for await (const chunk of provider().chatStream(userTurn(), {})) {
      if (chunk.delta) deltas.push(chunk.delta)
    }

    expect(deltas).toEqual(['split'])
  })

  it('reports usage on the final chunk', async () => {
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'x' } })
      emit({ type: 'message_end', message: { role: 'assistant', usage: { input: 7, output: 3, totalTokens: 10 } } })
    `)

    const chunks: IntelligenceStreamChunk[] = []
    for await (const chunk of provider().chatStream(userTurn(), {})) chunks.push(chunk)

    expect(chunks.at(-1)?.usage).toEqual({
      promptTokens: 7,
      completionTokens: 3,
      totalTokens: 10
    })
  })

  it('surfaces stderr when pi exits non-zero before producing anything', async () => {
    await writeStub(`
      process.stderr.write('no credentials configured')
      process.exit(2)
    `)

    await expect(async () => {
      for await (const _chunk of provider().chatStream(userTurn(), {})) void _chunk
    }).rejects.toThrow(/no credentials configured/)
  })

  it('reports a clean exit that produced nothing instead of closing on an empty answer', async () => {
    // The same shape as an unknown model: the reason is on stderr, the exit code is 0, and the
    // stream used to end on an empty bubble with nothing to show for it.
    await writeStub(`
      process.stderr.write('no credentials configured')
      process.exit(0)
    `)

    await expect(async () => {
      for await (const _chunk of provider().chatStream(userTurn(), {})) void _chunk
    }).rejects.toThrow(/ended the run without an answer: no credentials configured/)
  })

  it('keeps deltas that already arrived when pi exits non-zero afterwards', async () => {
    // Discarding a partial answer because of a late failure would be worse than showing it: the
    // user already read those tokens on screen.
    await writeStub(`
      process.stdout.write(JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'partial' } }) + '\\n')
      setTimeout(() => process.exit(3), 10)
    `)

    const deltas: string[] = []
    for await (const chunk of provider().chatStream(userTurn(), {})) {
      if (chunk.delta) deltas.push(chunk.delta)
    }

    expect(deltas).toEqual(['partial'])
  })

  it('reports a clear failure when the CLI is absent instead of a raw spawn error', async () => {
    resetPiExecutableCache()
    process.env.TUFF_PI_CLI_PATH = join(workDir, 'definitely-missing')

    await expect(async () => {
      for await (const _chunk of provider().chatStream(userTurn(), {})) void _chunk
    }).rejects.toThrow(/PI_CLI_NOT_FOUND/)
  })

  it('kills the child when the consumer stops reading mid-stream', async () => {
    // The stub reports its own pid and then idles; if cancellation failed to reap it, the process
    // would still be alive after the loop breaks.
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: String(process.pid) } })
      setInterval(() => {}, 1000)
    `)

    let childPid = 0
    for await (const chunk of provider().chatStream(userTurn(), {})) {
      if (chunk.delta) {
        childPid = Number(chunk.delta)
        break
      }
    }

    expect(childPid).toBeGreaterThan(0)
    await new Promise((resolve) => setTimeout(resolve, 150))
    // `kill(pid, 0)` throws ESRCH once the process is gone; a live process returns cleanly.
    expect(() => process.kill(childPid, 0)).toThrow()
  })

  it('reports a stable failure and detaches streams when both termination signals fail', async () => {
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: String(process.pid) } })
      setInterval(() => {}, 1000)
    `)

    const iterator = provider().chatStream(userTurn(), {})
    const first = await iterator.next()
    const childPid = Number(first.value?.delta)
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason)
    }
    process.on('unhandledRejection', onUnhandled)
    let spawnedChild: ChildProcess | undefined
    const killSpy = vi.spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (
      this: ChildProcess
    ): boolean {
      spawnedChild = this
      this.emit(
        'error',
        Object.assign(new Error('simulated child kill failure'), { code: 'EPERM' })
      )
      return false
    })
    const unrefSpy = vi.spyOn(ChildProcess.prototype, 'unref')

    try {
      await expect(iterator.return(undefined)).rejects.toMatchObject({
        code: 'PI_CLI_TERMINATION_FAILED',
        message: 'PI_CLI_TERMINATION_FAILED'
      })
      await new Promise<void>((resolve) => setImmediate(resolve))

      expect(killSpy).toHaveBeenCalledTimes(2)
      expect(unrefSpy).toHaveBeenCalledTimes(1)
      expect(unhandled).toEqual([])
      expect(() => process.kill(childPid, 0)).not.toThrow()
      const stderr = spawnedChild?.stderr
      expect(stderr?.destroyed).toBe(true)
      expect(stderr ? getEventListeners(stderr, 'data') : []).toHaveLength(0)
    } finally {
      process.removeListener('unhandledRejection', onUnhandled)
      killSpy.mockRestore()
      unrefSpy.mockRestore()
      if (childPid > 0) {
        try {
          process.kill(childPid, 'SIGKILL')
        } catch (error) {
          expect((error as NodeJS.ErrnoException).code).toBe('ESRCH')
        }
        await new Promise((resolve) => setTimeout(resolve, 150))
      }
    }

    expect(() => process.kill(childPid, 0)).toThrow()
  })

  it('prefers abort when SIGTERM errors but SIGKILL terminates the child', async () => {
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: String(process.pid) } })
      setInterval(() => {}, 1000)
    `)

    const controller = new AbortController()
    const iterator = provider().chatStream(userTurn(), {
      signal: controller.signal
    } as IntelligenceInvokeOptions & { signal: AbortSignal })
    const first = await iterator.next()
    const childPid = Number(first.value?.delta)
    const pending = iterator.next()
    const originalKill = ChildProcess.prototype.kill
    const killSpy = vi.spyOn(ChildProcess.prototype, 'kill').mockImplementation(function (
      this: ChildProcess,
      signal?: NodeJS.Signals | number
    ): boolean {
      if (signal === 'SIGTERM') {
        this.emit(
          'error',
          Object.assign(new Error('simulated child kill failure'), { code: 'EPERM' })
        )
        return false
      }
      return originalKill.call(this, signal)
    })

    controller.abort()
    try {
      await expect(pending).resolves.toMatchObject({ done: true })
      expect(killSpy).toHaveBeenCalledTimes(2)
      expect(() => process.kill(childPid, 0)).toThrow()
    } finally {
      killSpy.mockRestore()
      try {
        process.kill(childPid, 'SIGKILL')
      } catch (error) {
        expect((error as NodeJS.ErrnoException).code).toBe('ESRCH')
      }
    }
  })

  it('aborts a child that is blocked while the provider next call is pending', async () => {
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      process.on('SIGTERM', () => {})
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: String(process.pid) } })
      setInterval(() => {}, 1000)
    `)

    const controller = new AbortController()
    const iterator = provider().chatStream(userTurn(), {
      signal: controller.signal
    } as IntelligenceInvokeOptions & { signal: AbortSignal })
    const first = await iterator.next()
    const childPid = Number(first.value?.delta)
    const pending = iterator.next()
    let timeout: ReturnType<typeof setTimeout> | undefined
    const startedAt = Date.now()

    controller.abort()
    try {
      const settled = await Promise.race([
        pending,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error('Pi child ignored stream cancellation')),
            1000
          )
        })
      ])
      expect(settled.done).toBe(true)
    } finally {
      if (timeout) clearTimeout(timeout)
    }

    expect(Date.now() - startedAt).toBeLessThan(1000)
    expect(childPid).toBeGreaterThan(0)
    expect(() => process.kill(childPid, 0)).toThrow()
    expect(getEventListeners(controller.signal, 'abort')).toHaveLength(0)
  })

  it('terminates a stalled child when options.timeout expires', async () => {
    // Integration seam: verifies OS process termination driven by real timer expiration against
    // a spawned child process. Real time is required because fake timers cannot drive OS child stdio.
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: String(process.pid) } })
      setInterval(() => {}, 1000)
    `)

    const iterator = provider().chatStream(userTurn(), {
      timeout: 800
    })
    const first = await iterator.next()
    const childPid = Number(first.value?.delta)
    expect(childPid).toBeGreaterThan(0)

    const startedAt = Date.now()
    const second = await iterator.next()
    expect(second.done).toBe(true)
    expect(Date.now() - startedAt).toBeLessThan(2000)
    expect(() => process.kill(childPid, 0)).toThrow()
  })
})

describe('PiCliProvider attachments', () => {
  const TEMP_ENV_KEYS = ['TMPDIR', 'TMP', 'TEMP'] as const
  let savedTempEnv: Array<string | undefined> = []

  beforeEach(() => {
    // Points `os.tmpdir()` at the per-test workspace, so "did the spill clean up after itself?" is
    // answered by listing a directory this test owns rather than the shared system one.
    savedTempEnv = TEMP_ENV_KEYS.map((key) => process.env[key])
    for (const key of TEMP_ENV_KEYS) process.env[key] = workDir
  })

  afterEach(() => {
    TEMP_ENV_KEYS.forEach((key, index) => {
      const previous = savedTempEnv[index]
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  })

  /** Echoes back every `@file` argument together with the bytes found at that path. */
  const ECHO_ATTACHMENTS = `
    const fs = require('node:fs')
    const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
    const files = process.argv.slice(2).filter((arg) => arg.startsWith('@')).map((arg) => arg.slice(1))
    const seen = files.map((path) => path + '|' + fs.readFileSync(path).toString('hex'))
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: seen.join(';') } })
    emit({ type: 'agent_settled' })
  `

  it('hands pi a readable file and takes it away once the turn ends', async () => {
    await writeStub(ECHO_ATTACHMENTS)

    let text = ''
    for await (const chunk of provider().chatStream(imageTurn(), {})) text += chunk.delta

    const [path = '', hex = ''] = text.split('|')
    expect(path).toMatch(/tuff-attach-[\w-]+\.png$/)
    expect(hex).toBe(PNG_BYTES.toString('hex'))
    // The bytes only exist for the length of the run; a settled turn must not leave them behind.
    expect(existsSync(path)).toBe(false)
  })

  it('passes no @file argument for a text-only turn', async () => {
    await writeStub(ECHO_ATTACHMENTS)

    let text = ''
    for await (const chunk of provider().chatStream(userTurn(), {})) text += chunk.delta

    expect(text).toBe('')
  })

  it('removes the file even when the consumer abandons the turn', async () => {
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      const file = process.argv.slice(2).find((arg) => arg.startsWith('@')).slice(1)
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: file } })
      setInterval(() => {}, 1000)
    `)

    let path = ''
    for await (const chunk of provider().chatStream(imageTurn(), {})) {
      if (chunk.delta) {
        path = chunk.delta
        break
      }
    }

    expect(path).toMatch(/tuff-attach-/)
    expect(existsSync(path)).toBe(false)
  })

  it('does not strand the file when the CLI is missing', async () => {
    resetPiExecutableCache()
    process.env.TUFF_PI_CLI_PATH = join(workDir, 'definitely-missing')

    await expect(async () => {
      for await (const _chunk of provider().chatStream(imageTurn(), {})) void _chunk
    }).rejects.toThrow(/PI_CLI_NOT_FOUND/)

    expect(readdirSync(workDir).filter((name) => name.startsWith('tuff-attach-'))).toEqual([])
  })
})

/**
 * One class serves pi, omp, codex and claude; the argv and the parser are the whole difference. The
 * image case is the one that diverges into a wrong answer rather than an error, so it is pinned
 * against a stub that records its own spawn.
 */
describe('PiCliProvider claude', () => {
  const CLAUDE_CONFIG: IntelligenceProviderConfig = {
    ...CONFIG,
    id: CLAUDE_CLI_PROVIDER_ID,
    name: 'Claude Code (local CLI)',
    metadata: { origin: CLAUDE_CLI_ORIGIN }
  }
  let spawnMarker: string

  beforeEach(async () => {
    spawnMarker = join(workDir, 'claude-spawned')
    await writeFile(
      stubPath,
      `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(spawnMarker)}, 'spawned')\n`,
      'utf8'
    )
    await chmod(stubPath, 0o755)
    process.env.TUFF_CLAUDE_CLI_PATH = stubPath
    resetAllCliExecutableCaches()
  })

  afterEach(() => {
    delete process.env.TUFF_CLAUDE_CLI_PATH
    resetAllCliExecutableCaches()
  })

  it('refuses an image turn instead of answering as though the picture had been seen', async () => {
    await expect(async () => {
      for await (const _chunk of new PiCliProvider({ ...CLAUDE_CONFIG }, () => true).chatStream(
        imageTurn(),
        markSchedulerProfileAuthority(
          { metadata: { profileId: CLAUDE_CLI_PROFILE_ID } },
          CLAUDE_CLI_PROFILE_ID
        )
      )) {
        void _chunk
      }
    }).rejects.toThrow(/ATTACHMENTS_UNSUPPORTED/)

    // Decided from the argv, so the child never existed: nothing was spawned and nothing billed.
    expect(existsSync(spawnMarker)).toBe(false)
  })

  it('never spawns claude when metadata.profileId is spoofed without Main scheduler authority', async () => {
    await expect(async () => {
      for await (const _chunk of new PiCliProvider({ ...CLAUDE_CONFIG }, () => true).chatStream(
        userTurn(),
        { metadata: { profileId: CLAUDE_CLI_PROFILE_ID } }
      )) {
        void _chunk
      }
    }).rejects.toThrow(/CLAUDE_CONFIG_PROVIDER_UNAVAILABLE/)

    expect(existsSync(spawnMarker)).toBe(false)
  })
})

describe('PiCliProvider ACP-only external CLIs never spawn binaries', () => {
  const ANTIGRAVITY_CONFIG: IntelligenceProviderConfig = {
    ...CONFIG,
    id: ANTIGRAVITY_CLI_PROVIDER_ID,
    name: 'Antigravity (local CLI)',
    metadata: { origin: ANTIGRAVITY_CLI_ORIGIN }
  }
  let spawnMarker: string

  beforeEach(async () => {
    spawnMarker = join(workDir, 'unexpected-binary-spawned')
    await writeFile(
      stubPath,
      `#!/usr/bin/env node\nrequire('node:fs').writeFileSync(${JSON.stringify(spawnMarker)}, 'spawned')\n`,
      'utf8'
    )
    await chmod(stubPath, 0o755)
    process.env.TUFF_PI_CLI_PATH = stubPath
    process.env.TUFF_ANTIGRAVITY_CLI_PATH = stubPath
    resetAllCliExecutableCaches()
  })

  afterEach(() => {
    delete process.env.TUFF_ANTIGRAVITY_CLI_PATH
    resetAllCliExecutableCaches()
  })

  it('never spawns pi or agy under default-pi, unnamed run, or profile:cli:antigravity', async () => {
    const cliProvider = new PiCliProvider({ ...ANTIGRAVITY_CONFIG }, () => true)

    await expect(async () => {
      for await (const _chunk of cliProvider.chatStream(userTurn(), {
        metadata: { profileId: 'default-pi' }
      })) {
        void _chunk
      }
    }).rejects.toThrow(/ANTIGRAVITY_CONFIG_PROVIDER_UNAVAILABLE/)

    await expect(async () => {
      for await (const _chunk of cliProvider.chatStream(userTurn(), {})) {
        void _chunk
      }
    }).rejects.toThrow(/ANTIGRAVITY_CONFIG_PROVIDER_UNAVAILABLE/)

    await expect(async () => {
      for await (const _chunk of cliProvider.chatStream(userTurn(), {
        metadata: { profileId: ANTIGRAVITY_CLI_PROFILE_ID }
      })) {
        void _chunk
      }
    }).rejects.toThrow(/ANTIGRAVITY_CONFIG_PROVIDER_UNAVAILABLE/)

    await expect(async () => {
      for await (const _chunk of cliProvider.chatStream(
        userTurn(),
        markSchedulerProfileAuthority(
          { metadata: { profileId: ANTIGRAVITY_CLI_PROFILE_ID } },
          ANTIGRAVITY_CLI_PROFILE_ID
        )
      )) {
        void _chunk
      }
    }).rejects.toThrow(/ANTIGRAVITY_ACP_RUNTIME_REQUIRED/)

    expect(existsSync(spawnMarker)).toBe(false)
  })
})

describe('PiCliProvider.chat', () => {
  it('accumulates the stream into a single result', async () => {
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      emit({ type: 'message_start', message: { role: 'assistant', provider: 'codex', model: 'gpt-5.6-terra' } })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'one ' } })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'two' } })
      emit({ type: 'message_end', message: { role: 'assistant', usage: { input: 1, output: 2, totalTokens: 3 } } })
    `)

    const result = await provider().chat(userTurn(), {})

    expect(result.result).toBe('one two')
    expect(result.model).toBe('gpt-5.6-terra')
    expect(result.usage.totalTokens).toBe(3)
  })
})

/**
 * `pi`'s agent retries a failed turn inside the same process, and the text it already wrote to
 * stdout cannot be recalled — the whole reason the home surface used to show the same answer four
 * times over. The stubs below replay that event order from
 * `research/evidence-pi-retry-stall.ndjson`.
 */
describe('PiCliProvider retries inside one run', () => {
  const ANSWER = '我通过大量文本、代码和对话示例训练。'

  /** Three attempts pi threw away, then one it kept. */
  const RETRYING_RUN = `
    const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
    const answer = ${JSON.stringify(ANSWER)}
    for (const attempt of [1, 2, 3]) {
      emit({ type: 'message_start', message: { role: 'assistant', provider: 'codex', model: 'gpt-5.6-terra', stopReason: 'pending' } })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: answer } })
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'Request aborted' } })
      emit({ type: 'turn_end', message: { role: 'assistant', stopReason: 'error' } })
      emit({ type: 'agent_end', willRetry: true })
      emit({ type: 'auto_retry_start', attempt, maxAttempts: 3, delayMs: 2000 })
    }
    emit({ type: 'message_start', message: { role: 'assistant', stopReason: 'pending' } })
    emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: answer } })
    emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', usage: { input: 1, output: 2, totalTokens: 3 } } })
    emit({ type: 'auto_retry_end', success: true, attempt: 3 })
    emit({ type: 'agent_settled' })
  `

  it('keeps one copy of an answer pi wrote four times', async () => {
    await writeStub(RETRYING_RUN)

    const result = await provider().chat(userTurn(), {})

    expect(result.result).toBe(ANSWER)
  })

  it('still streams every attempt, and marks the three that were withdrawn', async () => {
    // The deltas are a live preview and stay on the wire; what the fix changes is that each
    // discarded attempt is followed by the rollback that takes it back off screen.
    await writeStub(RETRYING_RUN)

    const kinds: string[] = []
    let deltas = 0
    for await (const chunk of provider().chatStream(userTurn(), {})) {
      if (chunk.delta) deltas += 1
      if (chunk.partEvent) kinds.push(chunk.partEvent.kind)
    }

    expect(deltas).toBe(4)
    expect(kinds.filter((kind) => kind === 'text-reset')).toHaveLength(3)
    expect(kinds.filter((kind) => kind === 'message-commit')).toHaveLength(1)
  })

  it('rolls back only the rewritten message, not the tool call before it', async () => {
    // A turn holds several assistant messages; pi deletes just the last one. Rolling the whole
    // turn back would erase the text and tool card the user already watched settle.
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      const partial = { content: [{ type: 'toolCall', id: 'call_1', name: 'read', arguments: {} }] }
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Checking. ' } })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0, partial } })
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse' } })
      emit({ type: 'message_end', message: { role: 'toolResult', toolCallId: 'call_1', toolName: 'read', content: [{ type: 'text', text: 'ok' }], isError: false } })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'half an ans' } })
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'Request aborted' } })
      emit({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 2000 })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Done.' } })
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } })
      emit({ type: 'agent_settled' })
    `)

    const result = await provider().chat(userTurn(), {})

    expect(result.result).toBe('Checking. Done.')
  })

  it('reports why a run that failed every attempt produced nothing', async () => {
    // `pi --mode json` exits 0 whatever happened, so before this the app showed an empty bubble
    // with no explanation while the reason sat in a line it had thrown away.
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      for (const attempt of [1, 2, 3]) {
        emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'Request aborted' } })
        emit({ type: 'auto_retry_start', attempt, maxAttempts: 3, delayMs: 2000 })
      }
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'Request aborted' } })
      emit({ type: 'auto_retry_end', success: false, attempt: 3, finalError: 'Request aborted\\n\\n[stall-watchdog-retry] provider returned error' })
      emit({ type: 'agent_settled' })
      process.exit(0)
    `)

    await expect(async () => {
      for await (const _chunk of provider().chatStream(userTurn(), {})) void _chunk
    }).rejects.toThrow(/stall-watchdog-retry/)
  })

  it('keeps a partial answer when only the closing message failed', async () => {
    // Something did settle, so the turn has an answer to show; failing it outright would throw
    // away text the user has already read.
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Checking. ' } })
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse' } })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'and then' } })
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'Request aborted' } })
      emit({ type: 'agent_settled' })
    `)

    await expect(provider().chat(userTurn(), {})).resolves.toMatchObject({
      result: 'Checking. and then'
    })
  })

  it('streams toolcall_start + contentIndex-only toolcall_delta chunks + toolcall_end without duplicating tool-start', async () => {
    const chunks = [
      '{"title":"Orbit ',
      'Sim","initialHeight":360,',
      '"placeholderMessages":["Building orbit..."],',
      '"css":".stage{padding:8px}",',
      '"html":"<div class=\\"sta',
      'ge\\">ready</div>"}'
    ]
    await writeStub(`
      const emit = (o) => process.stdout.write(JSON.stringify(o) + '\\n')
      const chunks = ${JSON.stringify(chunks)}
      emit({
        type: 'message_update',
        assistantMessageEvent: { type: 'toolcall_start', contentIndex: 0 },
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'call_sandbox_live', name: 'tuff_render_sandbox_ui', arguments: {} }]
        }
      })
      for (const delta of chunks) {
        emit({
          type: 'message_update',
          assistantMessageEvent: { type: 'toolcall_delta', contentIndex: 0, delta }
        })
      }
      emit({
        type: 'message_update',
        assistantMessageEvent: {
          type: 'toolcall_end',
          contentIndex: 0,
          toolCall: {
            type: 'toolCall',
            id: 'call_sandbox_live',
            name: 'tuff_render_sandbox_ui',
            arguments: JSON.parse(chunks.join(''))
          }
        }
      })
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'toolUse' } })
      emit({
        type: 'message_end',
        message: {
          role: 'toolResult',
          toolCallId: 'call_sandbox_live',
          toolName: 'tuff_render_sandbox_ui',
          content: [{ type: 'text', text: 'tuff:sandbox-ui:{"title":"Orbit Sim","html":"<div class=\\"stage\\">ready</div>"}' }],
          isError: false
        }
      })
      emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Ready.' } })
      emit({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop' } })
      emit({ type: 'agent_settled' })
    `)

    const partEvents: NonNullable<IntelligenceStreamChunk['partEvent']>[] = []
    for await (const chunk of provider().chatStream(userTurn(), {})) {
      if (chunk.partEvent) partEvents.push(chunk.partEvent)
    }

    const starts = partEvents.filter((event) => event.kind === 'tool-start')
    expect(starts).toEqual([
      { kind: 'tool-start', callId: 'call_sandbox_live', name: 'tuff_render_sandbox_ui' }
    ])

    const deltas = partEvents.filter((event) => event.kind === 'tool-input-delta')
    expect(deltas).toEqual(
      chunks.map((delta) => ({
        kind: 'tool-input-delta',
        callId: 'call_sandbox_live',
        delta
      }))
    )
    expect(deltas.map((event) => event.delta).join('')).toBe(chunks.join(''))

    const ends = partEvents.filter((event) => event.kind === 'tool-input-end')
    expect(ends).toEqual([
      {
        kind: 'tool-input-end',
        callId: 'call_sandbox_live',
        input: JSON.parse(chunks.join(''))
      }
    ])
  })
})

describe('PiCliProvider.embedding', () => {
  it('refuses rather than silently returning an empty vector', async () => {
    await expect(provider().embedding({ text: 'x' }, {})).rejects.toThrow(/not supported/)
  })
})
