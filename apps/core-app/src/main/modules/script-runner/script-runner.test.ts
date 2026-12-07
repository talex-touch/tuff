import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ScriptStreamController,
  extractProgressHint,
  type ScriptProcessSpawner
} from './stream-controller'
import { assertHostOwnedScriptRunner, installScriptRunnerNavigationGuards } from './index'

vi.mock('electron', () => ({
  app: {
    getPath: () => os.tmpdir(),
    getAppPath: () => process.cwd(),
    isPackaged: false
  },
  BrowserWindow: vi.fn(),
  ipcMain: {
    on: vi.fn(),
    handle: vi.fn(),
    removeListener: vi.fn(),
    removeHandler: vi.fn()
  },
  MessageChannelMain: vi.fn()
}))

vi.mock('../../core/touch-window', () => ({
  TouchWindow: vi.fn()
}))

class FakeChildProcess extends EventEmitter {
  stdout = new PassThrough()
  stderr = new PassThrough()
  killSignals: Array<NodeJS.Signals | number | undefined> = []

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killSignals.push(signal)
    return true
  }
}

describe('ScriptStreamController', () => {
  let tempDir = ''

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'tuff-script-runner-'))
  })

  afterEach(async () => {
    vi.useRealTimers()
    await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('spawns safely with shell: false, streams UTF-8 ANSI stdout/stderr, parses progress, and records exit status', async () => {
    const fakeChild = new FakeChildProcess()
    const spawnSpy = vi.fn<ScriptProcessSpawner>(() => fakeChild as unknown as ChildProcess)
    const chunks: string[] = []
    const states: string[] = []

    const controller = new ScriptStreamController({
      spawnProcess: spawnSpy,
      onChunk: (chunk) => chunks.push(`${chunk.stream}:${chunk.text}`),
      onStateChange: (snapshot) => states.push(snapshot.status)
    })

    const started = await controller.start({
      title: 'pnpm test',
      workspaceName: 'demo-app',
      executable: '/usr/bin/env',
      args: ['node', '-v'],
      cwd: tempDir
    })

    expect(started.ok).toBe(true)
    expect(spawnSpy).toHaveBeenCalledTimes(1)
    expect(spawnSpy.mock.calls[0]?.[2]).toMatchObject({
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })

    // Split a multi-byte UTF-8 character ('中' = E4 B8 AD) across two chunks
    const chineseBytes = Buffer.from('\x1b[32m测试中\x1b[0m [2/4]\n', 'utf8')
    fakeChild.stdout.write(chineseBytes.subarray(0, 9))
    fakeChild.stdout.write(chineseBytes.subarray(9))
    fakeChild.stderr.write(Buffer.from('warn: 75%\n', 'utf8'))
    fakeChild.emit('close', 0, null)

    const finalRun = controller.getRun(started.run?.runId)
    expect(finalRun?.status).toBe('succeeded')
    expect(finalRun?.exitCode).toBe(0)
    expect(finalRun?.progressPercent).toBe(100)
    const stdoutText = (finalRun?.chunks ?? [])
      .filter((c) => c.stream === 'stdout')
      .map((c) => c.text)
      .join('')
    const stderrText = (finalRun?.chunks ?? [])
      .filter((c) => c.stream === 'stderr')
      .map((c) => c.text)
      .join('')
    expect(stdoutText).toContain('测试中')
    expect(stdoutText).not.toContain('\uFFFD')
    expect(stderrText).toContain('warn: 75%')
    expect(chunks.length).toBeGreaterThanOrEqual(3)
    expect(states).toEqual(['running', 'succeeded'])
  })

  it('enforces bounded output ring buffer and marks truncated when oversized', async () => {
    const fakeChild = new FakeChildProcess()
    const controller = new ScriptStreamController({
      spawnProcess: () => fakeChild as unknown as ChildProcess,
      maxOutputBytes: 64,
      maxChunks: 10
    })

    const started = await controller.start({
      title: 'noisy',
      executable: '/bin/echo',
      args: ['hi'],
      cwd: tempDir
    })
    expect(started.ok).toBe(true)

    for (let i = 0; i < 6; i += 1) {
      fakeChild.stdout.write(Buffer.from(`line-${i}-01234567890123456789\n`))
    }
    fakeChild.emit('close', 0, null)

    const snapshot = controller.getRun(started.run?.runId)
    expect(snapshot?.truncated).toBe(true)
    expect((snapshot?.chunks.length ?? 0) < 6).toBe(true)
  })

  it('clips a single oversized UTF-8 stdout chunk to maxOutputBytes before storing or emitting', async () => {
    const fakeChild = new FakeChildProcess()
    const emittedChunks: string[] = []
    const controller = new ScriptStreamController({
      spawnProcess: () => fakeChild as unknown as ChildProcess,
      maxOutputBytes: 32,
      maxChunks: 10,
      onChunk: (chunk) => emittedChunks.push(chunk.text)
    })

    const started = await controller.start({
      title: 'huge-single-chunk',
      executable: '/bin/echo',
      args: ['big'],
      cwd: tempDir
    })
    expect(started.ok).toBe(true)

    // Single chunk well above 32 bytes, containing multi-byte Chinese characters
    fakeChild.stdout.write(Buffer.from('前缀内容'.repeat(20) + '尾部结束', 'utf8'))
    fakeChild.emit('close', 0, null)

    const snapshot = controller.getRun(started.run?.runId)
    expect(snapshot?.truncated).toBe(true)
    expect(emittedChunks).toHaveLength(1)
    expect(Buffer.byteLength(emittedChunks[0]!, 'utf8')).toBeLessThanOrEqual(32)
    expect(emittedChunks[0]).toContain('尾部结束')
    expect(emittedChunks[0]).not.toContain('\uFFFD')
    const storedBytes = (snapshot?.chunks ?? []).reduce(
      (sum, c) => sum + Buffer.byteLength(c.text, 'utf8'),
      0
    )
    expect(storedBytes).toBeLessThanOrEqual(32)
  })

  it('installs strict deny setWindowOpenHandler and will-navigate guard on Script Runner window', () => {
    let windowOpenHandler: (() => { action: 'deny' }) | null = null
    let willNavigateHandler: ((event: { preventDefault: () => void }) => void) | null = null

    installScriptRunnerNavigationGuards({
      setWindowOpenHandler(handler) {
        windowOpenHandler = handler
      },
      on(_event, listener) {
        willNavigateHandler = listener
      }
    })

    expect(windowOpenHandler!()).toEqual({ action: 'deny' })
    const preventDefault = vi.fn()
    willNavigateHandler!({ preventDefault })
    expect(preventDefault).toHaveBeenCalledTimes(1)
  })

  it('cancels with bounded SIGTERM -> SIGKILL escalation and cleans up timers', async () => {
    vi.useFakeTimers()
    const fakeChild = new FakeChildProcess()
    const controller = new ScriptStreamController({
      spawnProcess: () => fakeChild as unknown as ChildProcess,
      killGraceMs: 500
    })

    const started = await controller.start({
      title: 'long-task',
      executable: '/bin/sleep',
      args: ['60'],
      cwd: tempDir
    })
    expect(started.ok).toBe(true)
    const runId = started.run!.runId

    const cancelRes = controller.cancel(runId)
    expect(cancelRes.ok).toBe(true)
    expect(fakeChild.killSignals).toEqual(['SIGTERM'])

    // Process ignores SIGTERM -> escalates to SIGKILL after grace period
    vi.advanceTimersByTime(500)
    expect(fakeChild.killSignals).toEqual(['SIGTERM', 'SIGKILL'])

    fakeChild.emit('close', null, 'SIGKILL')
    const finished = controller.getRun(runId)
    expect(finished?.status).toBe('cancelled')
    expect(finished?.signal).toBe('SIGKILL')
    expect(controller.getActiveRunCount()).toBe(0)
  })

  it('rejects invalid cwd, enforces concurrency limit, parses progress hints, and enforces host-only guard', async () => {
    expect(extractProgressHint('Step [3/4] done')).toBe(75)
    expect(extractProgressHint('Downloading 42%')).toBe(42)
    expect(extractProgressHint('No progress here')).toBeNull()

    expect(() =>
      assertHostOwnedScriptRunner({
        plugin: { name: 'untrusted-plugin' }
      } as never)
    ).toThrow(/cannot access host script runner control plane/)

    const fake1 = new FakeChildProcess()
    const controller = new ScriptStreamController({
      spawnProcess: () => fake1 as unknown as ChildProcess,
      maxConcurrentRuns: 1
    })

    const badCwd = await controller.start({
      title: 'bad',
      executable: '/bin/echo',
      args: [],
      cwd: path.join(tempDir, 'missing-dir')
    })
    expect(badCwd).toEqual({ ok: false, reason: 'invalid-cwd' })

    const first = await controller.start({
      title: 'first',
      executable: '/bin/echo',
      args: ['1'],
      cwd: tempDir
    })
    expect(first.ok).toBe(true)

    const second = await controller.start({
      title: 'second',
      executable: '/bin/echo',
      args: ['2'],
      cwd: tempDir
    })
    expect(second).toEqual({ ok: false, reason: 'concurrency-limit' })

    fake1.emit('close', 0, null)
  })
})
