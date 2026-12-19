import type { HandlerContext } from '@talex-touch/utils/transport/main'
import type { WebContents } from 'electron'
import type { IPty } from 'node-pty'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { HerdrEvents } from '@talex-touch/utils/transport/events/herdr'
import { createTrustedTestPluginContext } from '@talex-touch/utils/transport/security/plugin-identity'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PtySessionCore } from '../terminal/pty-session-core'
import {
  buildZeroInterferenceCliArgv,
  HERDR_LABEL_BACKEND,
  HERDR_LABEL_CLI_KIND,
  HERDR_LABEL_CONVERSATION_ID,
  HERDR_LABEL_NATIVE_SESSION_ID,
  HERDR_LABEL_PROVIDER,
  HERDR_LAUNCH_EXTERNAL_CLI_EVENT,
  HerdrCoreModule,
  HerdrLocalPtyAdapter,
  HerdrNativeSessionProjector,
  HerdrRuntimePlane,
  HerdrRuntimeStore,
  isLocalPtyAddress,
  normalizeExternalCliKind
} from './index'

const boundary = vi.hoisted(() => ({
  handlers: new Map<unknown, (payload: unknown, context: HandlerContext) => unknown>(),
  broadcast: vi.fn((..._args: unknown[]) => undefined),
  notifyTo: vi.fn((..._args: unknown[]) => true),
  pluginSenders: new Set<object>()
}))

vi.mock('@talex-touch/utils/transport/main', () => ({
  getTuffTransportMain: () => ({
    on: (event: unknown, handler: (payload: unknown, context: HandlerContext) => unknown) => {
      boundary.handlers.set(event, handler)
      return () => boundary.handlers.delete(event)
    },
    broadcast: boundary.broadcast,
    notifyTo: boundary.notifyTo,
    keyManager: {
      resolveSenderIdentity: (sender: object) =>
        boundary.pluginSenders.has(sender) ? { name: 'plugin-sender', key: 'k' } : undefined
    }
  })
}))

vi.mock('../../core/runtime-accessor', () => ({
  resolveMainRuntime: () => ({ app: { channel: { keyManager: {} } } })
}))

vi.mock('../../utils/logger', () => ({
  createLogger: () => ({
    info: () => undefined,
    debug: () => undefined,
    warn: () => undefined,
    error: () => undefined
  })
}))

vi.mock('../storage', () => ({
  getMainConfig: () => null,
  subscribeMainConfig: () => () => undefined
}))

interface FakePtyProcess {
  pty: IPty
  command: string
  args: string[]
  cwd: string
  writes: string[]
  resizes: Array<{ cols: number; rows: number }>
  killed: boolean
  emitData: (data: string) => void
  emitExit: (exitCode: number, signal?: number) => void
}

function createFakePtyCore(): { ptyCore: PtySessionCore; spawned: FakePtyProcess[] } {
  const spawned: FakePtyProcess[] = []
  const ptyCore = new PtySessionCore({
    resolveExecutable: async (command) => command,
    loadPty: async () => ({
      spawn: (command, args, opts) => {
        const dataListeners = new Set<(data: string) => void>()
        const exitListeners = new Set<(exit: { exitCode: number; signal?: number }) => void>()
        const record: FakePtyProcess = {
          command,
          args: Array.isArray(args) ? [...args] : [],
          cwd: opts.cwd ?? '',
          writes: [],
          resizes: [],
          killed: false,
          emitData: (data) => {
            for (const listener of [...dataListeners]) listener(data)
          },
          emitExit: (exitCode, signal) => {
            for (const listener of [...exitListeners]) listener({ exitCode, signal })
          },
          pty: null as unknown as IPty
        }
        const fakePty = {
          pid: 4200 + spawned.length,
          cols: opts.cols ?? 100,
          rows: opts.rows ?? 30,
          process: command,
          handleFlowControl: false,
          onData: (listener: (data: string) => void) => {
            dataListeners.add(listener)
            return { dispose: () => dataListeners.delete(listener) }
          },
          onExit: (listener: (exit: { exitCode: number; signal?: number }) => void) => {
            exitListeners.add(listener)
            return { dispose: () => exitListeners.delete(listener) }
          },
          write: (data: string) => {
            record.writes.push(data)
          },
          resize: (cols: number, rows: number) => {
            record.resizes.push({ cols, rows })
          },
          pause: () => undefined,
          resume: () => undefined,
          clear: () => undefined,
          kill: () => {
            record.killed = true
            record.emitExit(0, 9)
          }
        } as unknown as IPty
        record.pty = fakePty
        spawned.push(record)
        return fakePty
      }
    })
  })
  return { ptyCore, spawned }
}

function makeCaller(senderId = 10) {
  const sender = Object.assign(new EventEmitter(), {
    id: senderId,
    isDestroyed: () => false
  })
  return {
    sender,
    context: { sender: sender as unknown as WebContents } as HandlerContext
  }
}

describe('buildZeroInterferenceCliArgv', () => {
  it('builds strictly zero-interference argv and verified native resume flags for external CLIs', () => {
    expect(
      buildZeroInterferenceCliArgv({
        kind: 'omp',
        executablePath: '/usr/local/bin/omp',
        nativeSessionId: 'omp-sess-1'
      })
    ).toMatchObject({
      kind: 'omp',
      provider: 'oh-my-pi',
      argv: ['/usr/local/bin/omp', '--resume', 'omp-sess-1']
    })

    expect(
      buildZeroInterferenceCliArgv({
        kind: 'oh-my-pi',
        executablePath: '/usr/local/bin/omp'
      }).argv
    ).toEqual(['/usr/local/bin/omp'])

    expect(
      buildZeroInterferenceCliArgv({
        kind: 'claude',
        executablePath: '/usr/local/bin/claude',
        nativeSessionId: '11111111-2222-3333-4444-555555555555'
      }).argv
    ).toEqual(['/usr/local/bin/claude', '--resume', '11111111-2222-3333-4444-555555555555'])

    expect(
      buildZeroInterferenceCliArgv({
        kind: 'codex',
        executablePath: '/opt/node/bin/codex',
        nativeSessionId: 'codex-thread-9'
      }).argv
    ).toEqual(['/opt/node/bin/codex', 'resume', 'codex-thread-9'])

    expect(
      buildZeroInterferenceCliArgv({
        kind: 'cursor',
        executablePath: '/usr/local/bin/cursor-agent',
        nativeSessionId: 'cur-1'
      }).argv
    ).toEqual(['/usr/local/bin/cursor-agent', '--resume', 'cur-1'])

    expect(
      buildZeroInterferenceCliArgv({
        kind: 'pi',
        executablePath: '/usr/local/bin/pi',
        nativeSessionId: 'pi-1'
      }).argv
    ).toEqual(['/usr/local/bin/pi', '--session', 'pi-1'])

    for (const kind of ['opencode', 'gemini', 'kiro'] as const) {
      const built = buildZeroInterferenceCliArgv({ kind, nativeSessionId: 'sess-x' })
      expect(built.argv).toHaveLength(1)
      expect(built.resumed).toBe(false)
      expect(built.nativeSessionId).toBeUndefined()
    }

    expect(
      buildZeroInterferenceCliArgv({
        kind: 'claude',
        executablePath: '/usr/local/bin/claude',
        nativeSessionId: '11111111-2222-3333-4444-555555555555'
      })
    ).toMatchObject({
      resumed: true,
      nativeSessionId: '11111111-2222-3333-4444-555555555555'
    })

    // Zero interference guarantee: no forbidden flags ever injected.
    for (const kind of [
      'omp',
      'claude',
      'codex',
      'opencode',
      'gemini',
      'kiro',
      'cursor'
    ] as const) {
      const argv = buildZeroInterferenceCliArgv({ kind, nativeSessionId: 'abc-123' }).argv
      const joined = argv.join(' ')
      expect(joined).not.toContain('--system-prompt')
      expect(joined).not.toContain('--append-system-prompt')
      expect(joined).not.toContain('--mcp-config')
      expect(joined).not.toContain('--model')
      expect(joined).not.toContain('--tools')
    }
  })

  it('rejects agy/antigravity, unknown kinds, and flag-injection session IDs', () => {
    expect(normalizeExternalCliKind('agy')).toBeNull()
    expect(normalizeExternalCliKind('antigravity')).toBeNull()
    expect(() => buildZeroInterferenceCliArgv({ kind: 'agy' })).toThrow(
      'HERDR_EXTERNAL_CLI_UNSUPPORTED'
    )
    expect(() => buildZeroInterferenceCliArgv({ kind: 'antigravity' })).toThrow(
      'HERDR_EXTERNAL_CLI_UNSUPPORTED'
    )
    expect(() =>
      buildZeroInterferenceCliArgv({ kind: 'claude', nativeSessionId: '--system-prompt' })
    ).toThrow('HERDR_EXTERNAL_CLI_SESSION_ID_INVALID')
    expect(() =>
      buildZeroInterferenceCliArgv({ kind: 'omp', nativeSessionId: '../escape' })
    ).toThrow('HERDR_EXTERNAL_CLI_SESSION_ID_INVALID')
  })
})

describe('HerdrCoreModule external CLI launcher + local PTY fallback', () => {
  let tempDir: string
  let projectRoot: string
  let ompRoot: string
  let mod: HerdrCoreModule
  let localPty: HerdrLocalPtyAdapter
  let spawned: FakePtyProcess[]

  beforeEach(async () => {
    vi.clearAllMocks()
    boundary.handlers.clear()
    boundary.pluginSenders.clear()

    tempDir = await realpath(await mkdtemp(path.join(tmpdir(), 'herdr-cli-launcher-')))
    projectRoot = path.join(tempDir, 'repo')
    ompRoot = path.join(tempDir, 'omp-sessions')
    await mkdir(projectRoot, { recursive: true })
    await mkdir(ompRoot, { recursive: true })

    const fake = createFakePtyCore()
    spawned = fake.spawned
    localPty = new HerdrLocalPtyAdapter({
      ptyCore: fake.ptyCore,
      activityPulseMs: 0,
      uploadBaseDir: path.join(tempDir, 'uploads')
    })

    const store = new HerdrRuntimeStore({ enabled: false })
    const plane = new HerdrRuntimePlane(store, { localPty })
    const projector = new HerdrNativeSessionProjector({
      getSession: (address) => plane.getSession(address),
      roots: {
        pi: path.join(tempDir, 'pi'),
        'oh-my-pi': ompRoot,
        claude: path.join(tempDir, 'claude'),
        codex: path.join(tempDir, 'codex')
      }
    })

    mod = new HerdrCoreModule({
      store,
      plane,
      projector,
      resolveExternalCliExecutable: async (kind) => `/mock/bin/${kind}`,
      autoConnectOnInit: false
    })
    mod.onInit({} as never)
  })

  afterEach(async () => {
    await mod.onDestroy()
    await rm(tempDir, { recursive: true, force: true })
  })

  it('automatically falls back to local PTY when herdr-core is disconnected and supports stream attach/detach, control, upload, and JSONL projection', async () => {
    const ompSessionId = 'omp-live-42'
    await writeFile(
      path.join(ompRoot, `2026-11-29T00-00-00Z_${ompSessionId}.jsonl`),
      [
        JSON.stringify({
          type: 'title',
          title: 'Refactor bridge'
        }),
        JSON.stringify({
          type: 'session',
          version: 3,
          id: ompSessionId,
          cwd: projectRoot,
          timestamp: '2026-11-29T10:00:00.000Z'
        }),
        JSON.stringify({
          type: 'message',
          id: 'm1',
          message: { role: 'user', content: [{ type: 'text', text: 'Check fallback' }] }
        }),
        JSON.stringify({
          type: 'message',
          id: 'm2',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Local PTY works.' }] }
        })
      ].join('\n') + '\n',
      'utf8'
    )

    const result = await mod.launchExternalCliTerminal({
      kind: 'omp',
      cwd: projectRoot,
      nativeSessionId: ompSessionId,
      conversationId: 'conv-home-7',
      label: 'talex-touch / 1',
      title: 'OMP · Refactor',
      cols: 120,
      rows: 36
    })

    expect(result.mode).toBe('local-pty')
    expect(isLocalPtyAddress(result.address)).toBe(true)
    expect(result.kind).toBe('omp')
    expect(result.provider).toBe('oh-my-pi')
    expect(result.nativeSessionId).toBe(ompSessionId)
    expect(result.session.labels).toMatchObject({
      [HERDR_LABEL_BACKEND]: 'local-pty',
      [HERDR_LABEL_PROVIDER]: 'oh-my-pi',
      [HERDR_LABEL_CLI_KIND]: 'omp',
      [HERDR_LABEL_CONVERSATION_ID]: 'conv-home-7',
      [HERDR_LABEL_NATIVE_SESSION_ID]: ompSessionId,
      where: 'talex-touch / 1'
    })

    // Verify exact zero-interference argv passed to node-pty.
    expect(spawned).toHaveLength(1)
    expect(spawned[0]!.command).toBe('/mock/bin/omp')
    expect(spawned[0]!.args).toEqual(['--resume', ompSessionId])
    expect(spawned[0]!.cwd).toBe(projectRoot)

    // Snapshot reflects fallback-pty mode and includes the live local PTY session.
    const snapshot = mod.plane.getSnapshot()
    expect(snapshot.connection).toBe('fallback-pty')
    expect(snapshot.sessions.map((s) => s.address)).toEqual([result.address])

    // JSONL projection resolves directly via the labeled nativeSessionId.
    const projected = await mod.projector.projectAddress(result.address)
    expect(projected.available).toBe(true)
    expect(projected.provider).toBe('oh-my-pi')
    expect(projected.nativeSessionId).toBe(ompSessionId)
    expect(projected.messages.map((m) => m.text)).toEqual(['Check fallback', 'Local PTY works.'])

    // Output produced before viewer attaches is replayed on attach.
    spawned[0]!.emitData('omp ready\r\n')
    await new Promise((resolve) => setTimeout(resolve, 25))

    const owner = makeCaller(77)
    const attachHandler = boundary.handlers.get(HerdrEvents.stream.attach)!
    const ioHandler = boundary.handlers.get(HerdrEvents.stream.io)!
    const attached = (await attachHandler(
      { terminal: result.address, cols: 100, rows: 30, history: 2000 },
      owner.context
    )) as { streamId: string }

    const dataEvents = boundary.notifyTo.mock.calls.filter(
      (call) => call[1] === HerdrEvents.push.streamData
    )
    expect(
      dataEvents.some((call) => (call[2] as { data: string }).data.includes('omp ready'))
    ).toBe(true)

    // Write & resize flow through to the underlying PTY.
    await ioHandler({ streamId: attached.streamId, op: 'write', data: 'status\r' }, owner.context)
    await ioHandler(
      { streamId: attached.streamId, op: 'resize', cols: 132, rows: 42 },
      owner.context
    )
    expect(spawned[0]!.writes).toContain('status\r')
    expect(spawned[0]!.resizes).toContainEqual({ cols: 132, rows: 42 })

    // Detach (e.g. switching Terminal -> Chat) NEVER kills the local PTY process!
    await ioHandler({ streamId: attached.streamId, op: 'detach' }, owner.context)
    expect(spawned[0]!.killed).toBe(false)
    expect(mod.plane.getSession(result.address)?.state).toBe('live')

    // Send, interrupt, read, put, and kill all work through HerdrRuntimePlane.
    const sendRes = await mod.plane.terminals.send({ terminal: result.address, text: 'hello' })
    expect(sendRes.turn).toBe(1)
    expect(spawned[0]!.writes).toContain('hello\r')

    const readRes = await mod.plane.terminals.read({ terminal: result.address, lines: 20 })
    expect(readRes.text).toContain('omp ready')

    const putRes = await mod.plane.terminals.put({
      terminal: result.address,
      name: 'note.txt',
      data: Buffer.from('abc', 'utf8').toString('base64')
    })
    expect(putRes.bytes).toBe(3)

    const interruptRes = await mod.plane.terminals.interrupt(result.address)
    expect(interruptRes.key).toBe('ctrl+c')
    expect(spawned[0]!.writes).toContain('\x03')

    const killRes = await mod.plane.terminals.kill(result.address)
    expect(killRes.session?.state).toBe('finished')
    expect(spawned[0]!.killed).toBe(true)
  })

  it('registers host-only IPC for herdr:terminal:launch-cli and uses herdr-core when connected', async () => {
    const launchHandler = boundary.handlers.get(HERDR_LAUNCH_EXTERNAL_CLI_EVENT)
    expect(launchHandler).toBeDefined()

    // Plugin callers are rejected fail-closed.
    const pluginContext = {
      sender: {} as WebContents,
      plugin: createTrustedTestPluginContext({ name: 'rogue' })
    } as HandlerContext
    await expect(
      Promise.resolve().then(() =>
        launchHandler!({ kind: 'codex', cwd: projectRoot }, pluginContext)
      )
    ).rejects.toThrow('HERDR_CALLER_FORBIDDEN')

    // Simulate connected herdr-core plane.
    vi.spyOn(mod.plane, 'getSnapshot').mockReturnValue({
      revision: 3,
      seq: 2,
      enabled: true,
      connection: 'connected',
      ownership: 'external',
      socketPath: '/tmp/herdr.sock',
      session: 'default',
      binaryPath: '/usr/local/bin/hc',
      error: null,
      core: null,
      sessions: [],
      machines: [],
      templates: [],
      updatedAt: 1000
    })
    const runSpy = vi.spyOn(mod.plane.terminals, 'run').mockResolvedValue({
      address: 't7',
      machine: null,
      name: 'Codex',
      title: 'Codex',
      argv: ['/mock/bin/codex', 'resume', 'thread-77'],
      cwd: projectRoot,
      foregroundName: 'codex',
      foregroundCwd: projectRoot,
      foregroundPid: 999,
      state: 'live',
      status: { state: 'idle', app: 'codex' },
      statusMs: 1000,
      reported: false,
      turn: 0,
      keep: false,
      template: null,
      parent: null,
      labels: {
        [HERDR_LABEL_BACKEND]: 'herdr',
        [HERDR_LABEL_PROVIDER]: 'codex',
        [HERDR_LABEL_CLI_KIND]: 'codex',
        [HERDR_LABEL_CONVERSATION_ID]: 'conv-codex-1',
        [HERDR_LABEL_NATIVE_SESSION_ID]: 'thread-77'
      },
      cols: 100,
      rows: 30,
      pid: 999,
      exitCode: null,
      signal: null,
      reason: null,
      screen: 'exact',
      createdMs: 1000,
      finishedMs: null
    })

    const owner = makeCaller(88)
    const launched = (await launchHandler!(
      {
        kind: 'codex',
        cwd: projectRoot,
        nativeSessionId: 'thread-77',
        conversationId: 'conv-codex-1',
        title: 'Codex'
      },
      owner.context
    )) as { address: string; mode: string; kind: string }

    expect(launched).toMatchObject({
      address: 't7',
      mode: 'herdr',
      kind: 'codex'
    })
    expect(runSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        argv: ['/mock/bin/codex', 'resume', 'thread-77'],
        cwd: projectRoot,
        name: 'Codex',
        labels: expect.objectContaining({
          [HERDR_LABEL_BACKEND]: 'herdr',
          [HERDR_LABEL_PROVIDER]: 'codex',
          [HERDR_LABEL_CLI_KIND]: 'codex',
          [HERDR_LABEL_CONVERSATION_ID]: 'conv-codex-1',
          [HERDR_LABEL_NATIVE_SESSION_ID]: 'thread-77'
        })
      })
    )
    expect(spawned).toHaveLength(0)
  })
})
