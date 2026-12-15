import type {
  LocalAiCliProviderCapabilities,
  LocalAiCliProviderId,
  LocalAiCliProviderStatus,
  LocalAiCliStatus,
  LocalAiCliTaskChunk
} from '@talex-touch/utils/transport/events/local-ai-cli'
import type { ChildProcess } from 'node:child_process'
/**
 * Local AI CLI continuation runs a real provider process against a real project directory, so these
 * tests double only the two external boundaries (the provider child process / PTY / Claude SDK) and
 * keep the module's own transport handlers, lease registry, DB pointer store and Pi session-file
 * verification running for real. What they defend:
 *  - an invalid continuation (wrong provider/project, missing or conflicted pointer, unsupported
 *    resume capability, a second holder of the same provider/root/native-id tuple) fails before any
 *    process is spawned instead of silently starting a fresh session;
 *  - the renderer only ever sees the opaque `sessionRef`, never a native id or transcript path;
 *  - a native-session lease is released exactly once and effectively on every teardown path.
 * No provider quota is spent: `spawnSafe`, `node-pty` and the Claude Agent SDK are injected doubles.
 */
import type { Mock } from 'vitest'
import type { StoredLocalAiCliSession } from './session-store'
import { EventEmitter } from 'node:events'
import {
  appendFile,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@libsql/client'
import {
  LOCAL_AI_CLI_PROVIDER_IDS,
  LocalAiCliEvents
} from '@talex-touch/utils/transport/events/local-ai-cli'
import { drizzle } from 'drizzle-orm/libsql'
import { migrate } from 'drizzle-orm/libsql/migrator'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dialog } from 'electron'
import { LocalAiCliModule } from './index'
import * as piNativeSession from './pi-native-session'
import { markLocalAiCliSessionState, upsertLocalAiCliSession } from './session-store'

const testDir = dirname(fileURLToPath(import.meta.url))
const migrationsFolder = resolve(testDir, '../../../../resources/db/migrations')

const {
  getTuffTransportMainMock,
  resolveProviderStatusMock,
  resolveAllProviderStatusesMock,
  refreshExecutablesMock,
  spawnSafeMock,
  ptySpawnMock,
  claudeQueryMock,
  getMainConfigMock,
  saveMainConfigMock,
  subscribeMainConfigMock,
  registerMainShortcutMock,
  unregisterMainShortcutMock,
  requestFeatureRefreshMock,
  databaseRef
} = vi.hoisted(() => ({
  getTuffTransportMainMock: vi.fn(),
  resolveProviderStatusMock: vi.fn(),
  resolveAllProviderStatusesMock: vi.fn(),
  refreshExecutablesMock: vi.fn(async () => undefined),
  spawnSafeMock: vi.fn(),
  ptySpawnMock: vi.fn(),
  claudeQueryMock: vi.fn(),
  getMainConfigMock: vi.fn(),
  saveMainConfigMock: vi.fn(),
  subscribeMainConfigMock: vi.fn(),
  registerMainShortcutMock: vi.fn(),
  unregisterMainShortcutMock: vi.fn(),
  requestFeatureRefreshMock: vi.fn(),
  databaseRef: { current: null as unknown }
}))

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: vi.fn(() => ({ id: 7 })) },
  clipboard: { writeText: vi.fn() },
  dialog: { showOpenDialog: vi.fn() }
}))
// Dialog wording goes through main's translator, which reads Electron's `app` on import; this
// suite does not assert the wording.
vi.mock('../../utils/i18n-helper', () => ({ t: (key: string) => key }))

vi.mock('@talex-touch/utils/transport/main', () => ({
  getTuffTransportMain: getTuffTransportMainMock
}))

vi.mock('./executable-resolver', () => ({
  resolveLocalAiCliProviderStatus: resolveProviderStatusMock,
  resolveAllLocalAiCliProviderStatuses: resolveAllProviderStatusesMock,
  refreshLocalAiCliExecutables: refreshExecutablesMock,
  stopLocalAiCliVersionProbes: vi.fn()
}))

vi.mock('../storage', () => ({
  getMainConfig: getMainConfigMock,
  saveMainConfig: saveMainConfigMock,
  subscribeMainConfig: subscribeMainConfigMock
}))

vi.mock('../global-shortcon', () => ({
  shortcutModule: {
    registerMainShortcut: registerMainShortcutMock,
    unregisterMainShortcut: unregisterMainShortcutMock
  }
}))

vi.mock('../omni-panel', () => ({
  omniPanelModule: {
    showLocalAi: vi.fn(),
    restoreLocalAi: vi.fn(),
    hideForPasteBack: vi.fn(),
    requestFeatureRefresh: requestFeatureRefreshMock
  }
}))

import { registerLocalAiCliPorts } from './local-ai-cli-ports'
registerLocalAiCliPorts({
  surface: {
    showLocalAi: vi.fn(async () => undefined),
    restoreLocalAi: vi.fn(async () => undefined),
    hideForPasteBack: vi.fn(),
    requestFeatureRefresh: requestFeatureRefreshMock
  }
})

vi.mock('../system/active-app', () => ({
  activeAppService: { getActiveApp: vi.fn(async () => null) }
}))

vi.mock('../system/desktop-shortcut', () => ({
  sendPlatformShortcut: vi.fn(async () => undefined)
}))

vi.mock('../platform/capability-adapter', () => ({
  getAutoPasteCapabilityPatch: vi.fn(async () => ({ supportLevel: 'unsupported' }))
}))

vi.mock('@talex-touch/utils/common/utils/safe-shell', () => ({
  spawnSafe: spawnSafeMock,
  execFileSafe: vi.fn()
}))

vi.mock('node-pty', () => ({ spawn: ptySpawnMock }))

vi.mock('@anthropic-ai/claude-agent-sdk', () => ({ query: claudeQueryMock }))

vi.mock('../../utils/logger', () => ({
  createLogger: () => ({
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn()
  })
}))

vi.mock('../database', () => ({
  databaseModule: { getDb: () => databaseRef.current as never }
}))

// The scheduler only serialises; running the task inline keeps these tests about the handler flow.
vi.mock('../../db/db-write', () => ({
  scheduleDbWrite: (_label: string, task: () => Promise<unknown>) => task()
}))

interface PiEntry {
  type: string
  id: string
  parentId: string | null
  message?: { role?: string; content?: unknown }
}

interface PiSnapshot {
  entries: PiEntry[]
  leafId: string | null
}

interface FakePty {
  state: { kills: number; writes: string[]; resizes: Array<[number, number]> }
  write: (data: string) => void
  resize: (cols: number, rows: number) => void
  kill: () => void
  onData: (listener: (data: string) => void) => { dispose: () => void }
  onExit: (listener: (event: { exitCode: number; signal?: number }) => void) => {
    dispose: () => void
  }
  emitExit: (exitCode: number) => void
  emitData: (data: string) => void
  listenerCount: () => number
}

interface TaskStream {
  context: Record<string, unknown>
  chunks: LocalAiCliTaskChunk[]
  controller: AbortController
  isEnded: () => boolean
}

type FakeSender = EventEmitter & { id: number; isDestroyed: () => boolean }

type RegisteredHandler = (payload: unknown, context: unknown) => unknown

interface FakeTransport {
  handlers: Map<string, RegisteredHandler>
  streamHandlers: Map<string, RegisteredHandler>
  broadcasts: Array<{ event: string; payload: unknown }>
  broadcast: ReturnType<typeof vi.fn>
  broadcastToWindow: ReturnType<typeof vi.fn>
  notifyTo: Mock<(...args: unknown[]) => boolean>
  sendTo: ReturnType<typeof vi.fn>
  sendToWindow: ReturnType<typeof vi.fn>
  on: (event: { toEventName: () => string } | string, handler: RegisteredHandler) => () => void
  onStream: (
    event: { toEventName: () => string } | string,
    handler: RegisteredHandler
  ) => () => void
}

const piBaseEntries: PiEntry[] = [
  piEntry('h1', null, 'user', 'first question'),
  piEntry('h2', 'h1', 'assistant', 'first answer')
]
const PI_BASE_LEAF = 'h2'

const registeredModules: LocalAiCliModule[] = []
const ptyInstances: FakePty[] = []
const claudeOptions: Array<Record<string, unknown>> = []

let client: ReturnType<typeof createClient>
let db: ReturnType<typeof drizzle>
let tempRoot: string
let moduleDir: string
let projectRoot: string
let statusOverrides: { capabilities?: Partial<LocalAiCliProviderCapabilities> } = {}
let originalPlatform: NodeJS.Platform
/** The APP_SETTING listeners the module subscribed, so a test can play a settings change. */
const settingsListeners: Array<(settings: unknown) => void> = []

function piEntry(
  id: string,
  parentId: string | null,
  role: 'user' | 'assistant',
  text: string
): PiEntry {
  return { type: 'message', id, parentId, message: { role, content: [{ type: 'text', text }] } }
}

function piEntryLine(entry: PiEntry): string {
  return `${JSON.stringify(entry)}\n`
}

function fakeStream(): EventEmitter & {
  setEncoding: (encoding: string) => void
  pause: () => void
  resume: () => void
  destroy: () => void
} {
  const stream = new EventEmitter() as EventEmitter & {
    setEncoding: (encoding: string) => void
    pause: () => void
    resume: () => void
    destroy: () => void
  }
  stream.setEncoding = () => undefined
  stream.pause = () => undefined
  stream.resume = () => undefined
  stream.destroy = () => {
    stream.emit('close')
  }
  return stream
}

class FakeStdin extends EventEmitter {
  writable = true
  destroyed = false
  writableEnded = false

  constructor(private readonly writes: string[]) {
    super()
  }

  write(
    chunk: string,
    encodingOrCb?: BufferEncoding | ((error?: Error | null) => void),
    cb?: (error?: Error | null) => void
  ): boolean {
    this.writes.push(chunk)
    const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb
    callback?.(null)
    return true
  }

  end(): void {
    this.writable = false
    this.writableEnded = true
  }
}

class FakeChildProcess extends EventEmitter {
  readonly writes: string[] = []
  readonly stdout = fakeStream()
  readonly stderr = fakeStream()
  readonly stdin = new FakeStdin(this.writes)

  exitCode: number | null = null
  signalCode: NodeJS.Signals | null = null
  kills = 0
  private closed = false

  kill = (): boolean => {
    this.kills += 1
    this.close(0)
    return true
  }

  close(code: number | null = 0): void {
    if (this.closed) return
    this.closed = true
    this.exitCode = code
    queueMicrotask(() => this.emit('close', code, null))
  }

  sendLine(value: string | Record<string, unknown>): void {
    this.stdout.emit('data', `${typeof value === 'string' ? value : JSON.stringify(value)}\n`)
  }

  frames(): Array<Record<string, unknown>> {
    return this.writes.map((write) => JSON.parse(write.trim()) as Record<string, unknown>)
  }

  framesOfType(type: string): Array<Record<string, unknown>> {
    return this.frames().filter((frame) => frame.type === type)
  }

  framesOfMethod(method: string): Array<Record<string, unknown>> {
    return this.frames().filter((frame) => frame.method === method)
  }
}

function createFakeTransport(): FakeTransport {
  const handlers = new Map<string, RegisteredHandler>()
  const streamHandlers = new Map<string, RegisteredHandler>()
  const broadcasts: Array<{ event: string; payload: unknown }> = []
  return {
    handlers,
    streamHandlers,
    broadcasts,
    broadcast: vi.fn((event: { toEventName: () => string }, payload: unknown) => {
      broadcasts.push({ event: event.toEventName(), payload })
    }),
    broadcastToWindow: vi.fn(),
    notifyTo: vi.fn((..._args: unknown[]) => true),
    sendTo: vi.fn(async () => undefined),
    sendToWindow: vi.fn(async () => undefined),
    // The host registration APIs both key by event name, and some call sites pass the raw name
    // instead of the definition object; accept either shape.
    on: (event, handler) => {
      const name = typeof event === 'string' ? event : event.toEventName()
      handlers.set(name, handler)
      return () => handlers.delete(name)
    },
    onStream: (event, handler) => {
      const name = typeof event === 'string' ? event : event.toEventName()
      streamHandlers.set(name, handler)
      return () => streamHandlers.delete(name)
    }
  }
}

function createFakePty(): FakePty {
  const state = { kills: 0, writes: [] as string[], resizes: [] as Array<[number, number]> }
  const dataListeners = new Set<(data: string) => void>()
  const exitListeners = new Set<(event: { exitCode: number; signal?: number }) => void>()
  return {
    state,
    write: (data) => state.writes.push(data),
    resize: (cols, rows) => state.resizes.push([cols, rows]),
    kill: () => {
      state.kills += 1
      exitListeners.forEach((listener) => listener({ exitCode: 0, signal: 9 }))
    },
    onData: (listener) => {
      dataListeners.add(listener)
      return {
        dispose: () => {
          dataListeners.delete(listener)
        }
      }
    },
    onExit: (listener) => {
      exitListeners.add(listener)
      return {
        dispose: () => {
          exitListeners.delete(listener)
        }
      }
    },
    emitData: (data) => dataListeners.forEach((listener) => listener(data)),
    listenerCount: () => dataListeners.size + exitListeners.size,
    emitExit: (exitCode) => {
      exitListeners.forEach((listener) => listener({ exitCode }))
    }
  }
}

function createFakeSender(id = 42): FakeSender {
  const sender = new EventEmitter() as FakeSender
  sender.id = id
  sender.isDestroyed = () => false
  return sender
}

function createMessageQueue<T>(messages: readonly T[]): AsyncIterable<T> {
  return {
    async *[Symbol.asyncIterator]() {
      for (const message of messages) yield message
    }
  }
}

/**
 * Polls once per event-loop turn until `condition` holds. The budget is time, not turns: some
 * conditions sit behind real session-file reads, which a loaded CI runner can stretch past
 * thousands of turns. The two seconds are per call and sit under Vitest's 5 s test timeout, so a
 * condition that never holds usually fails here, with its description, rather than as a bare
 * test timeout.
 */
async function waitFor(condition: () => boolean, description: string): Promise<void> {
  const deadline = performance.now() + 2_000
  while (!condition()) {
    if (performance.now() > deadline) throw new Error(`Timed out waiting for ${description}`)
    await new Promise<void>((resolveTick) => setImmediate(resolveTick))
  }
}

/**
 * The PATH a provider child must get: the executable's own directory first, where a version
 * manager keeps the `node` a `#!/usr/bin/env node` CLI needs, then everything inherited.
 */
function expectExecutableDirFirstOnPath(env: unknown, executable: string): void {
  expect((env as { PATH?: string } | undefined)?.PATH).toBe(
    [dirname(executable), process.env.PATH].join(delimiter)
  )
}

function providerExecutable(provider: LocalAiCliProviderId): string {
  return join(tempRoot, 'bin', provider)
}

function providerStatus(provider: LocalAiCliProviderId): LocalAiCliProviderStatus {
  return {
    id: provider,
    label: provider,
    enabled: true,
    installed: true,
    version: '1.0.0',
    executablePath: providerExecutable(provider),
    capabilities: {
      taskRead: true,
      taskWriteApproval: true,
      terminalRead: true,
      terminalWriteApproval: false,
      taskResume: true,
      terminalResume: true,
      ...statusOverrides.capabilities
    }
  }
}

function appSettings(): Record<string, unknown> {
  return {
    localAiCli: {
      enabled: true,
      defaultProvider: 'pi',
      providers: Object.fromEntries(
        LOCAL_AI_CLI_PROVIDER_IDS.map((provider) => [
          provider,
          { enabled: true, executableOverride: providerExecutable(provider) }
        ])
      )
    }
  }
}

function taskPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    provider: 'pi',
    prompt: 'Project smoke title\nPROMPT_BODY_CANARY',
    access: 'workspace-read',
    context: [],
    ...overrides
  }
}

function taskStream(): TaskStream {
  const chunks: LocalAiCliTaskChunk[] = []
  const controller = new AbortController()
  let ended = false
  return {
    chunks,
    controller,
    isEnded: () => ended,
    context: {
      plugin: null,
      sender: { id: 11 },
      emit: (chunk: LocalAiCliTaskChunk) => chunks.push(chunk),
      end: () => {
        ended = true
      },
      signal: controller.signal,
      isCancelled: () => controller.signal.aborted
    }
  }
}

async function initModule(): Promise<{ module: LocalAiCliModule; transport: FakeTransport }> {
  const transport = createFakeTransport()
  getTuffTransportMainMock.mockReturnValue(transport as never)
  const module = new LocalAiCliModule()
  registeredModules.push(module)
  await module.onInit({
    file: { dirPath: moduleDir },
    runtime: { app: { channel: {}, window: { window: {} } }, channel: {} }
  } as never)
  return { module, transport }
}

function expectSpawn(): FakeChildProcess {
  const child = new FakeChildProcess()
  spawnSafeMock.mockImplementationOnce(() => child as unknown as ChildProcess)
  return child
}

function spawnCall(index = 0): {
  command: string
  args: string[]
  options: Record<string, unknown>
} {
  const call = spawnSafeMock.mock.calls[index]
  if (!call) throw new Error(`spawnSafe call ${index} is missing`)
  return {
    command: call[0] as string,
    args: call[1] as string[],
    options: call[2] as Record<string, unknown>
  }
}

async function invokeHandler(
  transport: FakeTransport,
  name: string,
  payload: unknown,
  context: unknown
): Promise<unknown> {
  const handler = transport.handlers.get(name)
  if (!handler) throw new Error(`Handler ${name} is not registered as an invoke handler`)
  return await handler(payload, context)
}

async function invokeStreamHandler(
  transport: FakeTransport,
  name: string,
  payload: unknown,
  context: unknown
): Promise<unknown> {
  const handler = transport.streamHandlers.get(name)
  if (!handler) {
    const registered = [...transport.streamHandlers.keys()].join(', ') || 'none'
    throw new Error(`Stream handler ${name} is not registered (registered: ${registered})`)
  }
  return await handler(payload, context)
}

async function startTask(
  transport: FakeTransport,
  payload: unknown,
  context: unknown
): Promise<void> {
  await invokeStreamHandler(transport, LocalAiCliEvents.task.stream.toEventName(), payload, context)
}

function taskSessionChunk(
  chunks: LocalAiCliTaskChunk[]
): Extract<LocalAiCliTaskChunk, { type: 'session' }> {
  const chunk = chunks.find((candidate) => candidate.type === 'session')
  if (!chunk || chunk.type !== 'session') throw new Error('No session chunk was emitted')
  return chunk
}

function expectOpaqueTaskChunks(chunks: LocalAiCliTaskChunk[], secrets: readonly string[]): void {
  const sessionChunk = taskSessionChunk(chunks)
  expect(Object.keys(sessionChunk).sort()).toEqual(['callId', 'provider', 'sessionRef', 'type'])
  const serialized = JSON.stringify(chunks)
  for (const secret of secrets) expect(serialized).not.toContain(secret)
}

async function writePiSessionFile(
  sessionId: string,
  entries: PiEntry[],
  cwd: string = projectRoot
): Promise<string> {
  const file = join(tempRoot, `${sessionId}.jsonl`)
  const header = `${JSON.stringify({ type: 'session', id: sessionId, cwd })}\n`
  await writeFile(file, header + entries.map(piEntryLine).join(''))
  return file
}

async function completePiRun(
  child: FakeChildProcess,
  input: {
    sessionId: string
    sessionFile: string
    before: PiSnapshot
    append: string
    post: PiSnapshot
    answer: string
  }
): Promise<void> {
  await waitFor(() => child.framesOfType('get_state').length > 0, 'the initial get_state frame')
  child.sendLine({
    type: 'response',
    command: 'get_state',
    success: true,
    data: { sessionId: input.sessionId, sessionFile: input.sessionFile }
  })

  await waitFor(
    () => child.framesOfType('get_entries').length === 1,
    'the pre-run get_entries frame'
  )
  child.sendLine({ type: 'response', command: 'get_entries', success: true, data: input.before })

  await waitFor(() => child.framesOfType('prompt').length === 1, 'the prompt frame')
  child.sendLine({
    type: 'message_update',
    assistantMessageEvent: { type: 'text_delta', delta: input.answer }
  })
  child.sendLine({
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'text', text: input.answer }] }
  })
  // pi ends a run with both, and `agent_settled` lands before the get_entries answer.
  child.sendLine({ type: 'agent_end' })
  child.sendLine({ type: 'agent_settled' })

  await waitFor(
    () => child.framesOfType('get_entries').length === 2,
    'the post-run get_entries frame'
  )
  await appendFile(input.sessionFile, input.append)
  child.sendLine({ type: 'response', command: 'get_entries', success: true, data: input.post })

  await waitFor(() => child.kills > 0, 'provider termination after verification')
}

async function seedProject(id: string, root: string = projectRoot): Promise<void> {
  await client.execute({
    sql: 'INSERT INTO projects (id, root_path, name, pinned, archived, created_at, updated_at, last_opened_at) VALUES (?, ?, ?, 0, 0, 1, 1, 1)',
    args: [id, root, id]
  })
}

async function seedPointer(input: {
  nativeSessionId: string
  projectId?: string | null
  provider?: LocalAiCliProviderId
  root?: string
  prompt?: string
  expectedHeadId?: string | null
  state?: StoredLocalAiCliSession['state']
}): Promise<StoredLocalAiCliSession> {
  const created = await upsertLocalAiCliSession({
    projectId: input.projectId ?? null,
    provider: input.provider ?? 'pi',
    projectRoot: input.root ?? projectRoot,
    nativeSessionId: input.nativeSessionId,
    prompt: input.prompt ?? 'seed prompt',
    expectedHeadId: input.expectedHeadId ?? null
  })
  if (!input.state || input.state === 'available') return created
  return await markLocalAiCliSessionState(created.id, input.state)
}

async function pointerRow(sessionRef: string): Promise<Record<string, unknown> | undefined> {
  const result = await client.execute({
    sql: 'SELECT * FROM local_ai_cli_sessions WHERE id = ?',
    args: [sessionRef]
  })
  return result.rows[0] as Record<string, unknown> | undefined
}

async function pointerCount(): Promise<number> {
  const result = await client.execute('SELECT COUNT(*) AS total FROM local_ai_cli_sessions')
  return Number(result.rows[0]?.total ?? 0)
}

async function createTerminal(
  transport: FakeTransport,
  payload: Record<string, unknown>,
  sender: FakeSender
): Promise<{ sessionId: string }> {
  return (await invokeHandler(transport, LocalAiCliEvents.terminal.create.toEventName(), payload, {
    plugin: null,
    sender
  })) as { sessionId: string }
}

/**
 * Proves the tuple is free again by taking it a second time: a still-held lease rejects with
 * NATIVE_SESSION_BUSY, so this helper fails loudly if any teardown path leaked the hold.
 */
async function expectTupleFree(
  transport: FakeTransport,
  pointer: StoredLocalAiCliSession,
  sender: FakeSender
): Promise<void> {
  const created = await createTerminal(
    transport,
    {
      provider: pointer.provider,
      access: 'workspace-read',
      cols: 80,
      rows: 24,
      sessionRef: pointer.id,
      ...(pointer.projectId ? { projectId: pointer.projectId } : {})
    },
    sender
  )
  await invokeHandler(
    transport,
    LocalAiCliEvents.terminal.kill.toEventName(),
    { sessionId: created.sessionId },
    { plugin: null, sender }
  )
}

beforeEach(async () => {
  originalPlatform = process.platform
  // The platform is the whole gate: no environment variable opens or closes it.
  Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true })

  tempRoot = await realpath(await mkdtemp(join(tmpdir(), 'local-ai-cli-module-')))
  projectRoot = join(tempRoot, 'project')
  moduleDir = join(tempRoot, 'module')
  await mkdir(projectRoot, { recursive: true })
  await mkdir(join(tempRoot, 'bin'))
  for (const provider of LOCAL_AI_CLI_PROVIDER_IDS) {
    await writeFile(providerExecutable(provider), '#!/bin/sh\nexit 0\n')
    await chmod(providerExecutable(provider), 0o700)
  }
  // Read when pi reports a stored session not found; a test must never look in the real ~/.pi.
  vi.stubEnv('PI_CODING_AGENT_SESSION_DIR', join(tempRoot, 'pi-sessions'))

  client = createClient({ url: `file:${join(tempRoot, 'database.db')}` })
  db = drizzle(client)
  await migrate(db, { migrationsFolder })
  databaseRef.current = db

  statusOverrides = {}
  ptyInstances.length = 0
  claudeOptions.length = 0
  settingsListeners.length = 0
  getMainConfigMock.mockReturnValue(appSettings())
  saveMainConfigMock.mockReset()
  subscribeMainConfigMock.mockReset()
  subscribeMainConfigMock.mockImplementation(
    (_key: string, listener: (settings: unknown) => void) => {
      settingsListeners.push(listener)
      return () => {
        const index = settingsListeners.indexOf(listener)
        if (index >= 0) settingsListeners.splice(index, 1)
      }
    }
  )
  registerMainShortcutMock.mockReset()
  unregisterMainShortcutMock.mockReset()
  refreshExecutablesMock.mockClear()
  resolveProviderStatusMock.mockImplementation(async (provider: LocalAiCliProviderId) =>
    providerStatus(provider)
  )
  resolveAllProviderStatusesMock.mockImplementation(async () =>
    LOCAL_AI_CLI_PROVIDER_IDS.map(providerStatus)
  )
  spawnSafeMock.mockReset()
  // A gate test that reaches a spawn is a defect in the gate, so fail loudly instead of hanging.
  spawnSafeMock.mockImplementation(() => {
    throw new Error('spawnSafe was not expected to run in this test')
  })
  ptySpawnMock.mockReset()
  ptySpawnMock.mockImplementation(() => {
    const pty = createFakePty()
    ptyInstances.push(pty)
    return pty as never
  })
  claudeQueryMock.mockReset()
  claudeQueryMock.mockImplementation((input: { options: Record<string, unknown> }) => {
    claudeOptions.push(input.options)
    return createMessageQueue([])
  })
})

afterEach(async () => {
  for (const module of registeredModules.splice(0)) {
    await module.onDestroy({} as never)
  }
  client.close()
  await rm(tempRoot, { recursive: true, force: true })
  vi.unstubAllEnvs()
  Object.defineProperty(process, 'platform', { value: originalPlatform, configurable: true })
})

describe('localAiCli task resume gates', () => {
  it('rejects a sessionRef whose stored provider does not match the request', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-gate-1', expectedHeadId: 'h2' })
    const stream = taskStream()

    await expect(
      startTask(
        transport,
        taskPayload({ provider: 'oh-my-pi', sessionRef: pointer.id }),
        stream.context
      )
    ).rejects.toThrow('NATIVE_SESSION_CONFLICT')

    expect(spawnSafeMock).not.toHaveBeenCalled()
    expect((await pointerRow(pointer.id))?.state).toBe('available')
    expect(await pointerCount()).toBe(1)
  })

  it('rejects a sessionRef from another project instead of continuing it in this one', async () => {
    const { transport } = await initModule()
    await seedProject('proj-a')
    const otherRoot = join(tempRoot, 'project-b')
    await mkdir(otherRoot, { recursive: true })
    await seedProject('proj-b', otherRoot)
    const pointer = await seedPointer({
      nativeSessionId: 'pi-gate-2',
      projectId: 'proj-a',
      expectedHeadId: 'h2'
    })

    await expect(
      startTask(
        transport,
        taskPayload({ projectId: 'proj-b', sessionRef: pointer.id }),
        taskStream().context
      )
    ).rejects.toThrow('NATIVE_SESSION_CONFLICT')
    // Omitting the project while the pointer belongs to one is the same mismatch, not a Home run.
    await expect(
      startTask(transport, taskPayload({ sessionRef: pointer.id }), taskStream().context)
    ).rejects.toThrow('NATIVE_SESSION_CONFLICT')

    expect(spawnSafeMock).not.toHaveBeenCalled()
    expect(await pointerCount()).toBe(1)
  })

  it.each([
    {
      name: 'a pointer the store no longer has',
      state: undefined,
      expected: 'NATIVE_SESSION_MISSING'
    },
    {
      name: 'a pointer marked missing',
      state: 'missing' as const,
      expected: 'NATIVE_SESSION_MISSING'
    },
    {
      name: 'a pointer marked conflicted',
      state: 'conflict' as const,
      expected: 'NATIVE_SESSION_CONFLICT'
    }
  ])('rejects $name without starting a fresh session', async ({ state, expected }) => {
    const { transport } = await initModule()
    let sessionRef = 'locally-generated-ref'
    if (state) {
      const pointer = await seedPointer({
        nativeSessionId: `pi-gate-${state}`,
        expectedHeadId: 'h2',
        state
      })
      sessionRef = pointer.id
    }

    await expect(
      startTask(transport, taskPayload({ sessionRef }), taskStream().context)
    ).rejects.toThrow(expected)

    expect(spawnSafeMock).not.toHaveBeenCalled()
    expect(await pointerCount()).toBe(state ? 1 : 0)
  })

  it('rejects a resume the live provider capabilities do not support', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-gate-3', expectedHeadId: 'h2' })
    statusOverrides = { capabilities: { taskResume: false } }

    await expect(
      startTask(transport, taskPayload({ sessionRef: pointer.id }), taskStream().context)
    ).rejects.toThrow('PROVIDER_RESUME_UNSUPPORTED')

    expect(spawnSafeMock).not.toHaveBeenCalled()
    expect(await pointerCount()).toBe(1)
    expect((await pointerRow(pointer.id))?.state).toBe('available')
  })

  it('refuses a project whose root no longer resolves to the stored directory', async () => {
    const { transport } = await initModule()
    await seedProject('proj-moved', join(tempRoot, 'moved-away'))

    await expect(
      startTask(transport, taskPayload({ projectId: 'proj-moved' }), taskStream().context)
    ).rejects.toThrow('WORKSPACE_INVALID')

    expect(spawnSafeMock).not.toHaveBeenCalled()
    expect(await pointerCount()).toBe(0)
  })

  it('rejects a second holder of the same provider/root/native-id tuple before spawning', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-busy-1', expectedHeadId: 'h2' })
    const child = expectSpawn()
    const first = startTask(
      transport,
      taskPayload({ sessionRef: pointer.id }),
      taskStream().context
    )
    await waitFor(() => spawnSafeMock.mock.calls.length === 1, 'the first provider spawn')

    const sender = createFakeSender()
    await expect(
      startTask(transport, taskPayload({ sessionRef: pointer.id }), taskStream().context)
    ).rejects.toThrow('NATIVE_SESSION_BUSY')
    await expect(
      createTerminal(
        transport,
        {
          provider: 'pi',
          access: 'workspace-read',
          cols: 80,
          rows: 24,
          sessionRef: pointer.id
        },
        sender
      )
    ).rejects.toThrow('NATIVE_SESSION_BUSY')

    expect(spawnSafeMock).toHaveBeenCalledTimes(1)
    expect(ptySpawnMock).not.toHaveBeenCalled()

    child.close(0)
    await first
  })
})

describe('localAiCli terminal resume gates', () => {
  it('rejects a resumed terminal when the provider cannot resume terminals', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-term-gate-1', expectedHeadId: 'h2' })
    statusOverrides = { capabilities: { terminalResume: false } }

    await expect(
      createTerminal(
        transport,
        {
          provider: 'pi',
          access: 'workspace-read',
          cols: 80,
          rows: 24,
          sessionRef: pointer.id
        },
        createFakeSender()
      )
    ).rejects.toThrow('PROVIDER_RESUME_UNSUPPORTED')

    expect(ptySpawnMock).not.toHaveBeenCalled()
    expect(await pointerCount()).toBe(1)
  })

  it('rejects a resumed terminal whose provider or project does not own the pointer', async () => {
    const { transport } = await initModule()
    await seedProject('proj-term-a')
    const pointer = await seedPointer({
      nativeSessionId: 'pi-term-gate-2',
      projectId: 'proj-term-a',
      expectedHeadId: 'h2'
    })
    const sender = createFakeSender()

    await expect(
      createTerminal(
        transport,
        { provider: 'codex', access: 'workspace-read', cols: 80, rows: 24, sessionRef: pointer.id },
        sender
      )
    ).rejects.toThrow('NATIVE_SESSION_CONFLICT')
    await expect(
      createTerminal(
        transport,
        { provider: 'pi', access: 'workspace-read', cols: 80, rows: 24, sessionRef: pointer.id },
        sender
      )
    ).rejects.toThrow('NATIVE_SESSION_CONFLICT')

    expect(ptySpawnMock).not.toHaveBeenCalled()
  })

  it('composes the native resume selector with the fresh-terminal safety flags', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-term-resume-1', expectedHeadId: 'h2' })

    await createTerminal(
      transport,
      { provider: 'pi', access: 'workspace-read', cols: 80, rows: 24, sessionRef: pointer.id },
      createFakeSender()
    )

    const spawn = ptySpawnMock.mock.calls[0]
    expect(spawn?.[0]).toBe(providerExecutable('pi'))
    expect(spawn?.[1]).toEqual(
      expect.arrayContaining(['--no-tools', '--session', 'pi-term-resume-1'])
    )
    expect(spawn?.[2]).toMatchObject({ cwd: projectRoot })
    expectExecutableDirFirstOnPath(
      (spawn?.[2] as { env?: unknown } | undefined)?.env,
      providerExecutable('pi')
    )
  })
})

describe('localAiCli native-session leases', () => {
  it('releases the lease when a resumed run completes', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      nativeSessionId: 'pi-lease-complete',
      expectedHeadId: 'h2'
    })
    const sessionFile = await writePiSessionFile('pi-lease-complete', piBaseEntries)
    const appendedUser = piEntry('u3', PI_BASE_LEAF, 'user', 'second question')
    const appendedAssistant = piEntry('a3', 'u3', 'assistant', 'second answer')
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)

    await completePiRun(child, {
      sessionId: 'pi-lease-complete',
      sessionFile,
      before: { entries: piBaseEntries, leafId: PI_BASE_LEAF },
      append: piEntryLine(appendedUser) + piEntryLine(appendedAssistant),
      post: { entries: [...piBaseEntries, appendedUser, appendedAssistant], leafId: 'a3' },
      answer: 'second answer'
    })
    await run

    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'second answer' })
    await expectTupleFree(transport, pointer, createFakeSender())
  })

  it('releases the lease when the caller cancels a resumed run', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-lease-cancel', expectedHeadId: 'h2' })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)
    await waitFor(() => spawnSafeMock.mock.calls.length === 1, 'the provider spawn')

    stream.controller.abort()
    await run

    expect(stream.chunks).toContainEqual({ type: 'cancelled', callId: expect.any(String) })
    expect(child.kills).toBeGreaterThan(0)
    await expectTupleFree(transport, pointer, createFakeSender())
  })

  it('releases the lease when the provider process fails to start', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-lease-spawn', expectedHeadId: 'h2' })
    spawnSafeMock.mockReset()
    spawnSafeMock.mockImplementationOnce(() => {
      throw new Error('ENOENT')
    })
    const stream = taskStream()

    await startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)

    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'PROCESS_START_FAILED',
      recoverable: true
    })
    expect((await pointerRow(pointer.id))?.state).toBe('available')
    await expectTupleFree(transport, pointer, createFakeSender())
  })

  it('releases the lease when the provider emits an unparsable protocol line', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      nativeSessionId: 'pi-lease-protocol',
      expectedHeadId: 'h2'
    })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)
    await waitFor(() => spawnSafeMock.mock.calls.length === 1, 'the provider spawn')

    child.sendLine('{not json}')
    await run

    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'PROTOCOL_INVALID',
      recoverable: true
    })
    expect((await pointerRow(pointer.id))?.state).toBe('available')
    await expectTupleFree(transport, pointer, createFakeSender())
  })

  it('releases the resumed terminal lease on kill, provider exit, and sender destruction', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-term-lease', expectedHeadId: 'h2' })
    const sender = createFakeSender()
    const request = {
      provider: 'pi',
      access: 'workspace-read',
      cols: 80,
      rows: 24,
      sessionRef: pointer.id
    }

    const first = await createTerminal(transport, request, sender)
    await invokeHandler(
      transport,
      LocalAiCliEvents.terminal.kill.toEventName(),
      { sessionId: first.sessionId },
      { plugin: null, sender }
    )

    const second = await createTerminal(transport, request, sender)
    ptyInstances.at(-1)?.emitExit(0)

    const third = await createTerminal(transport, request, sender)
    expect(third.sessionId).not.toBe(second.sessionId)
    sender.emit('destroyed')

    await expectTupleFree(transport, pointer, createFakeSender())
  })

  it('releases a held task lease and kills the provider on module destroy', async () => {
    const { module, transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-lease-destroy', expectedHeadId: 'h2' })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)
    await waitFor(() => child.framesOfType('get_state').length > 0, 'the provider handshake')

    await module.onDestroy({} as never)

    expect(child.kills).toBeGreaterThan(0)
    const leases = module as unknown as {
      nativeSessionLeases: { isLeased: (key: Record<string, string>) => boolean }
    }
    expect(
      leases.nativeSessionLeases.isLeased({
        provider: 'pi',
        projectRoot,
        nativeSessionId: 'pi-lease-destroy'
      })
    ).toBe(false)
    await run
    expect(stream.isEnded()).toBe(true)
  })
})

describe('localAiCli Pi task continuation', () => {
  it('registers a fresh pointer built only from opaque ids and bounded display metadata', async () => {
    const { transport } = await initModule()
    await seedProject('proj-fresh')
    const sessionFile = await writePiSessionFile('pi-fresh-1', [])
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(
      transport,
      taskPayload({ projectId: 'proj-fresh', prompt: 'Project smoke title\nPROMPT_BODY_CANARY' }),
      stream.context
    )
    const user = piEntry('u1', null, 'user', 'Project smoke title\nPROMPT_BODY_CANARY')
    const assistant = piEntry('a1', 'u1', 'assistant', 'OUTPUT_CANARY')

    await completePiRun(child, {
      sessionId: 'pi-fresh-1',
      sessionFile,
      before: { entries: [], leafId: null },
      append: piEntryLine(user) + piEntryLine(assistant),
      post: { entries: [user, assistant], leafId: 'a1' },
      answer: 'OUTPUT_CANARY'
    })
    await run

    const rows = await client.execute('SELECT * FROM local_ai_cli_sessions')
    expect(rows.rows).toHaveLength(1)
    const row = rows.rows[0]!
    expect(row.native_session_id).toBe('pi-fresh-1')
    expect(row.project_root).toBe(projectRoot)
    expect(row.project_id).toBe('proj-fresh')
    expect(row.title).toBe('Project smoke title')
    expect(row.expected_head_id).toBe('a1')
    expect(row.state).toBe('available')
    expect(row.origin).toBe('tuff')
    expect(taskSessionChunk(stream.chunks).sessionRef).toBe(row.id)

    const spawn = spawnCall()
    expect(spawn.command).toBe(providerExecutable('pi'))
    expect(spawn.args).toContain('--mode')
    expect(spawn.args).not.toContain('--session')
    expect(spawn.options).toMatchObject({ cwd: projectRoot })
    expectExecutableDirFirstOnPath(spawn.options.env, providerExecutable('pi'))
    // The prompt body and the provider transcript stay main-only; only sessionRef is renderer-safe.
    expectOpaqueTaskChunks(stream.chunks, [
      'pi-fresh-1',
      sessionFile,
      projectRoot,
      'PROMPT_BODY_CANARY'
    ])
    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'OUTPUT_CANARY' })

    const project = await client.execute({
      sql: 'SELECT last_opened_at FROM projects WHERE id = ?',
      args: ['proj-fresh']
    })
    expect(Number(project.rows[0]?.last_opened_at)).toBeGreaterThan(1)
  })

  it('keeps quick-invoke dispatch inside the isolated Tuff workspace', async () => {
    const { transport } = await initModule()
    const workspacePath = join(moduleDir, 'workspace')
    const sessionFile = await writePiSessionFile('pi-quick-1', [], workspacePath)
    const user = piEntry('u1', null, 'user', 'quick question')
    const assistant = piEntry('a1', 'u1', 'assistant', 'quick answer')
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ prompt: 'quick question' }), stream.context)

    await completePiRun(child, {
      sessionId: 'pi-quick-1',
      sessionFile,
      before: { entries: [], leafId: null },
      append: piEntryLine(user) + piEntryLine(assistant),
      post: { entries: [user, assistant], leafId: 'a1' },
      answer: 'quick answer'
    })
    await run

    const row = await pointerRow(taskSessionChunk(stream.chunks).sessionRef)
    expect(row?.project_root).toBe(workspacePath)
    expect(row?.project_id).toBeNull()
    expect(spawnCall().options).toMatchObject({ cwd: workspacePath })
  })

  it('registers a new session whose file pi writes only with its first reply', async () => {
    // pi 0.84.3 holds a new session in memory, its model and thinking-level entries already there,
    // and writes the whole file with the first assistant reply: nothing is on disk at the prompt.
    const { transport } = await initModule()
    const workspacePath = join(moduleDir, 'workspace')
    const sessionFile = join(tempRoot, 'pi-lazy-1.jsonl')
    const model: PiEntry = { type: 'model_change', id: 'm1', parentId: null }
    const thinking: PiEntry = { type: 'thinking_level_change', id: 't1', parentId: 'm1' }
    const user = piEntry('u1', 't1', 'user', 'quick question')
    const assistant = piEntry('a1', 'u1', 'assistant', 'OK')
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ prompt: 'quick question' }), stream.context)

    await completePiRun(child, {
      sessionId: 'pi-lazy-1',
      sessionFile,
      before: { entries: [model, thinking], leafId: 't1' },
      append: `${JSON.stringify({ type: 'session', id: 'pi-lazy-1', cwd: workspacePath })}\n${[
        model,
        thinking,
        user,
        assistant
      ]
        .map(piEntryLine)
        .join('')}`,
      post: { entries: [user, assistant], leafId: 'a1' },
      answer: 'OK'
    })
    await run

    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'OK' })
    const row = await pointerRow(taskSessionChunk(stream.chunks).sessionRef)
    expect(row?.native_session_id).toBe('pi-lazy-1')
    expect(row?.expected_head_id).toBe('a1')
    expect(row?.state).toBe('available')
  })

  it('continues the stored native session and advances the head only after the file agrees', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      nativeSessionId: 'pi-resume-1',
      expectedHeadId: PI_BASE_LEAF
    })
    const sessionFile = await writePiSessionFile('pi-resume-1', piBaseEntries)
    const appendedUser = piEntry('u3', PI_BASE_LEAF, 'user', 'second question')
    const appendedAssistant = piEntry('a3', 'u3', 'assistant', 'second answer')
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)

    await completePiRun(child, {
      sessionId: 'pi-resume-1',
      sessionFile,
      before: { entries: piBaseEntries, leafId: PI_BASE_LEAF },
      append: piEntryLine(appendedUser) + piEntryLine(appendedAssistant),
      post: { entries: [...piBaseEntries, appendedUser, appendedAssistant], leafId: 'a3' },
      answer: 'second answer'
    })
    await run

    const row = await pointerRow(pointer.id)
    expect(row?.expected_head_id).toBe('a3')
    expect(row?.state).toBe('available')
    expect(await pointerCount()).toBe(1)
    expect(taskSessionChunk(stream.chunks).sessionRef).toBe(pointer.id)
    expect(spawnCall().args).toEqual(expect.arrayContaining(['--session', 'pi-resume-1']))
    expectOpaqueTaskChunks(stream.chunks, ['pi-resume-1', sessionFile, projectRoot])
  })

  it.each([
    { name: 'plain', stderr: "No session found matching 'pi-unwritten-1'\n" },
    // What pi prints when FORCE_COLOR reaches it.
    { name: 'coloured', stderr: "\u001B[31mNo session found matching 'pi-unwritten-1'\u001B[39m\n" }
  ])('marks the pointer missing when pi finds no stored session ($name)', async ({ stderr }) => {
    const { transport } = await initModule()
    // A new task stopped before pi's first reply leaves a pointer to a file pi never wrote.
    const pointer = await seedPointer({
      nativeSessionId: 'pi-unwritten-1',
      expectedHeadId: 'pi-unwritten-head'
    })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)

    await waitFor(() => child.framesOfType('get_state').length > 0, 'the initial get_state frame')
    // pi 0.84.3 rejects `--session <id>` this way and exits before writing any protocol line.
    child.stderr.emit('data', stderr)
    child.close(1)
    await run

    expect(spawnCall().args).toEqual(expect.arrayContaining(['--session', 'pi-unwritten-1']))
    expect(child.framesOfType('prompt')).toHaveLength(0)
    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'NATIVE_SESSION_MISSING',
      recoverable: false
    })
    expect((await pointerRow(pointer.id))?.state).toBe('missing')
    expect(await pointerCount()).toBe(1)
  })

  it('marks the pointer conflicted when pi cannot find a session whose file is still there', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      nativeSessionId: 'pi-edited-1',
      expectedHeadId: PI_BASE_LEAF
    })
    // pi looks `--session` up by the header id; this file keeps its name but not its header.
    const sessionDir = join(tempRoot, 'pi-sessions', '--project--')
    await mkdir(sessionDir, { recursive: true })
    await writeFile(
      join(sessionDir, '2026-10-03T00-00-00-000Z_pi-edited-1.jsonl'),
      `${JSON.stringify({ type: 'session', id: 'pi-someone-else', cwd: projectRoot })}\n`
    )
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)

    await waitFor(() => child.framesOfType('get_state').length > 0, 'the initial get_state frame')
    child.stderr.emit('data', "No session found matching 'pi-edited-1'\n")
    child.close(1)
    await run

    expect(child.framesOfType('prompt')).toHaveLength(0)
    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'NATIVE_SESSION_CONFLICT',
      recoverable: false
    })
    expect((await pointerRow(pointer.id))?.state).toBe('conflict')
    expect(await pointerCount()).toBe(1)
  })

  it('marks the pointer conflicted when the provider reports a head the pointer never stored', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      nativeSessionId: 'pi-conflict-1',
      expectedHeadId: PI_BASE_LEAF
    })
    const sessionFile = await writePiSessionFile('pi-conflict-1', piBaseEntries)
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)

    await waitFor(() => child.framesOfType('get_state').length > 0, 'the initial get_state frame')
    child.sendLine({
      type: 'response',
      command: 'get_state',
      success: true,
      data: { sessionId: 'pi-conflict-1', sessionFile }
    })
    await waitFor(
      () => child.framesOfType('get_entries').length === 1,
      'the pre-run get_entries frame'
    )
    child.sendLine({
      type: 'response',
      command: 'get_entries',
      success: true,
      data: { entries: piBaseEntries, leafId: 'h-elsewhere' }
    })
    await run

    expect(child.framesOfType('prompt')).toHaveLength(0)
    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'NATIVE_SESSION_CONFLICT',
      recoverable: false
    })
    expect(stream.chunks.some((chunk) => chunk.type === 'complete')).toBe(false)
    expect((await pointerRow(pointer.id))?.state).toBe('conflict')
    expect((await pointerRow(pointer.id))?.expected_head_id).toBe(PI_BASE_LEAF)
  })

  it('marks the pointer conflicted when a second writer branched off the same captured head', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      nativeSessionId: 'pi-conflict-2',
      expectedHeadId: PI_BASE_LEAF
    })
    const sessionFile = await writePiSessionFile('pi-conflict-2', piBaseEntries)
    const competingUser = piEntry('u3', PI_BASE_LEAF, 'user', 'second question')
    const competingAssistant = piEntry('a3', 'u3', 'assistant', 'second answer')
    const siblingUser = piEntry('u4', PI_BASE_LEAF, 'user', 'competing question')
    const siblingAssistant = piEntry('a4', 'u4', 'assistant', 'competing answer')
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)

    await completePiRun(child, {
      sessionId: 'pi-conflict-2',
      sessionFile,
      before: { entries: piBaseEntries, leafId: PI_BASE_LEAF },
      append:
        piEntryLine(competingUser) +
        piEntryLine(competingAssistant) +
        piEntryLine(siblingUser) +
        piEntryLine(siblingAssistant),
      post: {
        entries: [
          ...piBaseEntries,
          competingUser,
          competingAssistant,
          siblingUser,
          siblingAssistant
        ],
        leafId: 'a4'
      },
      answer: 'second answer'
    })
    await run

    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'NATIVE_SESSION_CONFLICT',
      recoverable: false
    })
    expect(stream.chunks.some((chunk) => chunk.type === 'complete')).toBe(false)
    const row = await pointerRow(pointer.id)
    expect(row?.state).toBe('conflict')
    expect(row?.expected_head_id).toBe(PI_BASE_LEAF)
    expect(await pointerCount()).toBe(1)
    // The renderer has to learn about the conflict without an app restart.
    expect(transport.broadcasts).toContainEqual({
      event: LocalAiCliEvents.session.changed.toEventName(),
      payload: { sessionRef: pointer.id, projectId: null, type: 'upsert' }
    })
  })
})

describe('localAiCli OMP task continuation', () => {
  it('waits for the authoritative session/update before prompting a resumed session', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      provider: 'oh-my-pi',
      nativeSessionId: 'omp-resume-1',
      expectedHeadId: null
    })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(
      transport,
      taskPayload({ provider: 'oh-my-pi', sessionRef: pointer.id }),
      stream.context
    )

    await waitFor(() => child.framesOfMethod('initialize').length === 1, 'the ACP initialize frame')
    child.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => child.framesOfMethod('session/resume').length === 1, 'the resume frame')
    // The installed ACP ResumeSessionResponse carries no session id (empty result here), so the id
    // must be confirmed by the first session/update before any prompt is delivered.
    child.sendLine({ jsonrpc: '2.0', id: 2, result: {} })
    expect(child.framesOfMethod('session/resume')[0]?.params).toMatchObject({
      sessionId: 'omp-resume-1',
      cwd: projectRoot
    })
    expect(child.framesOfMethod('session/new')).toHaveLength(0)
    expect(child.framesOfMethod('session/prompt')).toHaveLength(0)

    child.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'omp-resume-1', update: { sessionUpdate: 'agent_message_chunk' } }
    })
    await waitFor(() => child.framesOfMethod('session/prompt').length === 1, 'the prompt frame')
    expect(child.framesOfMethod('session/prompt')[0]?.params).toMatchObject({
      sessionId: 'omp-resume-1'
    })

    child.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'omp-resume-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'omp answer' }
        }
      }
    })
    child.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await run

    expect(taskSessionChunk(stream.chunks).sessionRef).toBe(pointer.id)
    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'omp answer' })
    expectOpaqueTaskChunks(stream.chunks, ['omp-resume-1'])
  })

  it('marks the pointer missing when the confirming session/update names another session', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      provider: 'oh-my-pi',
      nativeSessionId: 'omp-resume-2',
      expectedHeadId: null
    })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(
      transport,
      taskPayload({ provider: 'oh-my-pi', sessionRef: pointer.id }),
      stream.context
    )

    await waitFor(() => child.framesOfMethod('initialize').length === 1, 'the ACP initialize frame')
    child.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => child.framesOfMethod('session/resume').length === 1, 'the resume frame')
    child.sendLine({ jsonrpc: '2.0', id: 2, result: {} })
    child.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'omp-someone-else', update: { sessionUpdate: 'agent_message_chunk' } }
    })
    await run

    expect(child.framesOfMethod('session/prompt')).toHaveLength(0)
    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'NATIVE_SESSION_MISSING',
      recoverable: false
    })
    expect((await pointerRow(pointer.id))?.state).toBe('missing')
    expect(await pointerCount()).toBe(1)
  })

  it('starts a fresh OMP session with session/new and never resumes', async () => {
    const { transport } = await initModule()
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ provider: 'oh-my-pi' }), stream.context)

    await waitFor(() => child.framesOfMethod('initialize').length === 1, 'the ACP initialize frame')
    child.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => child.framesOfMethod('session/new').length === 1, 'the session/new frame')
    child.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: 'omp-fresh-1' } })
    await waitFor(() => child.framesOfMethod('session/prompt').length === 1, 'the prompt frame')
    child.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'omp-fresh-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'fresh answer' }
        }
      }
    })
    child.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await run

    expect(child.framesOfMethod('session/resume')).toHaveLength(0)
    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'fresh answer' })
    expectOpaqueTaskChunks(stream.chunks, ['omp-fresh-1'])
    expect(await pointerCount()).toBe(1)
  })
})

describe('localAiCli Codex task continuation', () => {
  async function startResumedCodexRun(): Promise<{
    child: FakeChildProcess
    stream: TaskStream
    run: Promise<void>
    pointer: StoredLocalAiCliSession
  }> {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      provider: 'codex',
      nativeSessionId: 'codex-resume-1',
      expectedHeadId: null
    })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(
      transport,
      taskPayload({ provider: 'codex', sessionRef: pointer.id }),
      stream.context
    )

    await waitFor(
      () => child.framesOfMethod('initialize').length === 1,
      'the app-server initialize frame'
    )
    child.sendLine({ id: 1, result: {} })
    return { child, stream, run, pointer }
  }

  it('resumes the stored thread with the pinned cwd, policy, and sandbox before prompting', async () => {
    const { child, stream, run, pointer } = await startResumedCodexRun()

    await waitFor(
      () => child.framesOfMethod('thread/resume').length === 1,
      'the thread/resume frame'
    )
    expect(child.framesOfMethod('thread/resume')[0]).toEqual({
      id: 2,
      method: 'thread/resume',
      params: {
        threadId: 'codex-resume-1',
        cwd: projectRoot,
        approvalPolicy: 'never',
        sandbox: 'read-only',
        excludeTurns: true
      }
    })
    expect(child.framesOfMethod('thread/start')).toHaveLength(0)

    child.sendLine({ id: 2, result: { thread: { id: 'codex-resume-1', cwd: projectRoot } } })
    await waitFor(() => child.framesOfMethod('turn/start').length === 1, 'the turn/start frame')
    expect(child.framesOfMethod('turn/start')[0]?.params).toMatchObject({
      threadId: 'codex-resume-1',
      cwd: projectRoot,
      sandboxPolicy: { type: 'readOnly' }
    })

    child.sendLine({ method: 'item/agentMessage/delta', params: { delta: 'codex answer' } })
    child.sendLine({ method: 'turn/completed', params: { turn: { status: 'completed' } } })
    await run

    expect(taskSessionChunk(stream.chunks).sessionRef).toBe(pointer.id)
    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'codex answer' })
    expectOpaqueTaskChunks(stream.chunks, ['codex-resume-1'])
  })

  it('refuses the resume when the returned thread id is not the stored one', async () => {
    const { child, stream, run, pointer } = await startResumedCodexRun()
    await waitFor(
      () => child.framesOfMethod('thread/resume').length === 1,
      'the thread/resume frame'
    )

    child.sendLine({ id: 2, result: { thread: { id: 'codex-someone-else' } } })
    await run

    expect(child.framesOfMethod('turn/start')).toHaveLength(0)
    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'NATIVE_SESSION_MISSING',
      recoverable: false
    })
    expect((await pointerRow(pointer.id))?.state).toBe('missing')
  })

  it('refuses the resume when the returned cwd is not the dispatch cwd', async () => {
    const otherRoot = join(tempRoot, 'other-project')
    await mkdir(otherRoot, { recursive: true })
    const { child, stream, run, pointer } = await startResumedCodexRun()
    await waitFor(
      () => child.framesOfMethod('thread/resume').length === 1,
      'the thread/resume frame'
    )

    child.sendLine({
      id: 2,
      result: { thread: { id: 'codex-resume-1', cwd: otherRoot } }
    })
    await run

    expect(child.framesOfMethod('turn/start')).toHaveLength(0)
    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'NATIVE_SESSION_CONFLICT',
      recoverable: false
    })
    expect((await pointerRow(pointer.id))?.state).toBe('conflict')
  })
})

describe('localAiCli Claude SDK continuation', () => {
  it('resumes with the stored session id and cwd and never starts a transcript copy', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      provider: 'claude',
      nativeSessionId: 'claude-resume-1',
      expectedHeadId: null
    })
    claudeQueryMock.mockImplementation((input: { options: Record<string, unknown> }) => {
      claudeOptions.push(input.options)
      return createMessageQueue([
        { type: 'system', subtype: 'init', session_id: 'claude-resume-1' },
        {
          type: 'stream_event',
          event: {
            type: 'content_block_delta',
            delta: { type: 'text_delta', text: 'resumed answer' }
          }
        },
        {
          type: 'result',
          subtype: 'success',
          session_id: 'claude-resume-1',
          result: 'resumed answer'
        }
      ])
    })
    const stream = taskStream()

    await startTask(
      transport,
      taskPayload({ provider: 'claude', sessionRef: pointer.id }),
      stream.context
    )

    expect(claudeOptions[0]).toMatchObject({
      resume: 'claude-resume-1',
      cwd: projectRoot,
      pathToClaudeCodeExecutable: providerExecutable('claude')
    })
    expectExecutableDirFirstOnPath(claudeOptions[0]?.env, providerExecutable('claude'))
    expect(spawnSafeMock).not.toHaveBeenCalled()
    expect(taskSessionChunk(stream.chunks).sessionRef).toBe(pointer.id)
    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'resumed answer' })
    expectOpaqueTaskChunks(stream.chunks, ['claude-resume-1'])
    expect(await pointerCount()).toBe(1)
  })

  it('marks the pointer missing when the SDK emits a drifted session id', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      provider: 'claude',
      nativeSessionId: 'claude-resume-2',
      expectedHeadId: null
    })
    claudeQueryMock.mockImplementation((input: { options: Record<string, unknown> }) => {
      claudeOptions.push(input.options)
      return createMessageQueue([{ type: 'system', subtype: 'init', session_id: 'claude-drifted' }])
    })
    const stream = taskStream()

    await startTask(
      transport,
      taskPayload({ provider: 'claude', sessionRef: pointer.id }),
      stream.context
    )

    expect(claudeOptions[0]?.resume).toBe('claude-resume-2')
    expect(stream.chunks.some((chunk) => chunk.type === 'session')).toBe(false)
    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'NATIVE_SESSION_MISSING',
      recoverable: false
    })
    expect((await pointerRow(pointer.id))?.state).toBe('missing')
    // A drifted id must not be adopted as a fresh continuation of the same project.
    expect(await pointerCount()).toBe(1)
  })

  it('registers a fresh pointer from the SDK session id without asking to resume', async () => {
    const { transport } = await initModule()
    claudeQueryMock.mockImplementation((input: { options: Record<string, unknown> }) => {
      claudeOptions.push(input.options)
      return createMessageQueue([
        { type: 'system', subtype: 'init', session_id: 'claude-fresh-1' },
        {
          type: 'result',
          subtype: 'success',
          session_id: 'claude-fresh-1',
          result: 'fresh answer'
        }
      ])
    })
    const stream = taskStream()

    await startTask(transport, taskPayload({ provider: 'claude' }), stream.context)

    expect(claudeOptions[0]?.resume).toBeUndefined()
    // A quick invoke carries no projectId/sessionRef, so it stays in the isolated Tuff workspace.
    expect(claudeOptions[0]).toMatchObject({
      cwd: join(moduleDir, 'workspace'),
      maxTurns: 1
    })
    expect(taskSessionChunk(stream.chunks).sessionRef).toBeTruthy()
    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'fresh answer' })
    expectOpaqueTaskChunks(stream.chunks, ['claude-fresh-1'])
    expect(await pointerCount()).toBe(1)
  })
})

describe('localAiCli platform gate and quick-open shortcut', () => {
  function settingsWithMasterSwitch(enabled: boolean): Record<string, unknown> {
    const settings = appSettings() as { localAiCli: Record<string, unknown> }
    return { ...settings, localAiCli: { ...settings.localAiCli, enabled } }
  }

  /** What a settings write delivers to the module's APP_SETTING subscription. */
  function playSettings(enabled: boolean): void {
    for (const listener of [...settingsListeners]) listener(settingsWithMasterSwitch(enabled))
  }

  it('offers nothing and probes nothing off macOS, whatever the settings say', async () => {
    Object.defineProperty(process, 'platform', { value: 'linux', configurable: true })
    const { transport } = await initModule()

    const status = (await invokeHandler(
      transport,
      LocalAiCliEvents.status.get.toEventName(),
      { refresh: true },
      { plugin: null, sender: { id: 11 } }
    )) as LocalAiCliStatus

    expect(status).toMatchObject({ betaAvailable: false, enabled: false })
    expect(status.providers.map((provider) => provider.issueCode)).toEqual(
      LOCAL_AI_CLI_PROVIDER_IDS.map(() => 'BETA_UNAVAILABLE')
    )
    expect(resolveAllProviderStatusesMock).not.toHaveBeenCalled()
    expect(refreshExecutablesMock).not.toHaveBeenCalled()
    // The master switch is on in these settings; off macOS that still registers no key.
    expect(registerMainShortcutMock).not.toHaveBeenCalled()
  })

  it('registers ⌘⇧L only while the master switch is on, and follows it both ways', async () => {
    getMainConfigMock.mockReturnValue(settingsWithMasterSwitch(false))
    await initModule()
    expect(registerMainShortcutMock).not.toHaveBeenCalled()

    playSettings(true)
    expect(registerMainShortcutMock).toHaveBeenCalledExactlyOnceWith(
      'local-ai-cli.quick-open',
      'CommandOrControl+Shift+L',
      expect.any(Function),
      { owner: 'core-app:local-ai-cli', enabled: true }
    )
    // Any other settings write replays the switch; it is still on, so nothing changes.
    playSettings(true)
    expect(registerMainShortcutMock).toHaveBeenCalledTimes(1)

    playSettings(false)
    expect(unregisterMainShortcutMock).toHaveBeenCalledExactlyOnceWith('local-ai-cli.quick-open')

    playSettings(true)
    expect(registerMainShortcutMock).toHaveBeenCalledTimes(2)
  })

  it('has an open OmniPanel read its actions again each time the master switch flips', async () => {
    getMainConfigMock.mockReturnValue(settingsWithMasterSwitch(false))
    requestFeatureRefreshMock.mockClear()
    await initModule()
    // The first read is no change: a panel opened later reads the switch itself.
    expect(requestFeatureRefreshMock).not.toHaveBeenCalled()

    playSettings(true)
    playSettings(true)
    expect(requestFeatureRefreshMock).toHaveBeenCalledExactlyOnceWith('local-ai-cli')

    playSettings(false)
    expect(requestFeatureRefreshMock).toHaveBeenCalledTimes(2)
  })

  it('runs no CLI while the master switch is off, unless Settings asks for detail', async () => {
    getMainConfigMock.mockReturnValue(settingsWithMasterSwitch(false))
    resolveAllProviderStatusesMock.mockClear()
    const { transport } = await initModule()
    const readStatus = async (payload?: Record<string, boolean>): Promise<LocalAiCliStatus> =>
      (await invokeHandler(transport, LocalAiCliEvents.status.get.toEventName(), payload, {
        plugin: null,
        sender: { id: 11 }
      })) as LocalAiCliStatus

    // CoreBox, the omni panel and the project menu need only the switch: nothing is looked for,
    // and nothing claims a CLI is missing.
    const status = await readStatus()
    expect(status).toMatchObject({ betaAvailable: true, enabled: false })
    expect(status.providers.map((provider) => [provider.installed, provider.issueCode])).toEqual(
      Array.from({ length: LOCAL_AI_CLI_PROVIDER_IDS.length }).fill([false, 'NOT_PROBED'])
    )
    expect(resolveAllProviderStatusesMock).not.toHaveBeenCalled()

    // Settings is where the user decides whether to turn local agents on; 「重新探测」 asks too.
    await expect(readStatus({ detail: true })).resolves.toMatchObject({ enabled: false })
    expect(resolveAllProviderStatusesMock).toHaveBeenCalledTimes(1)
    await readStatus({ refresh: true })
    expect(refreshExecutablesMock).toHaveBeenCalledTimes(1)
    expect(resolveAllProviderStatusesMock).toHaveBeenCalledTimes(2)
  })
})

describe('localAiCli Pi final-attempt lifecycle', () => {
  async function beginRun() {
    const { transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-retry', expectedHeadId: PI_BASE_LEAF })
    const sessionFile = await writePiSessionFile('pi-retry', piBaseEntries)
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ sessionRef: pointer.id }), stream.context)
    await waitFor(() => child.framesOfType('get_state').length === 1, 'initial state request')
    child.sendLine({
      type: 'response',
      command: 'get_state',
      success: true,
      data: { sessionId: 'pi-retry', sessionFile }
    })
    await waitFor(() => child.framesOfType('get_entries').length === 1, 'initial head request')
    child.sendLine({
      type: 'response',
      command: 'get_entries',
      success: true,
      data: { entries: piBaseEntries, leafId: PI_BASE_LEAF }
    })
    await waitFor(() => child.framesOfType('prompt').length === 1, 'prompt after native capture')
    const user = piEntry('u3', PI_BASE_LEAF, 'user', 'second question')
    const assistant = piEntry('a3', 'u3', 'assistant', 'retry answer')
    const post = { entries: [...piBaseEntries, user, assistant], leafId: assistant.id }
    const append = () => appendFile(sessionFile, piEntryLine(user) + piEntryLine(assistant))
    return { pointer, child, stream, run, post, append, sessionFile }
  }

  it.each([
    { name: 'agent_end without retry', event: { type: 'agent_end' } },
    { name: 'agent_end with explicit false', event: { type: 'agent_end', willRetry: false } },
    { name: 'agent_settled after retry', event: { type: 'agent_settled', willRetry: true } }
  ])('keeps retry alive and verifies exactly once at $name', async ({ event }) => {
    const { pointer, child, stream, run, post, append } = await beginRun()
    child.sendLine({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'first attempt; ' }
    })
    child.sendLine({ type: 'agent_end', willRetry: true })
    child.sendLine({ type: 'auto_retry_start', attempt: 1, maxAttempts: 3, delayMs: 1 })
    child.sendLine({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'retry answer' }
    })
    // This positive control is queued after agent_end: reaching it proves the retry event was consumed.
    await waitFor(
      () =>
        stream.chunks.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'retry answer'),
      'retry text while task stays live'
    )
    expect(child.framesOfType('get_entries')).toHaveLength(1)
    expect(child.frames().filter((frame) => frame.id === 'tuff-after')).toEqual([])
    expect(child.kills).toBe(0)
    expect(stream.isEnded()).toBe(false)
    expect(stream.chunks.filter((chunk) => chunk.type === 'complete')).toEqual([])
    expect((await pointerRow(pointer.id))?.expected_head_id).toBe(PI_BASE_LEAF)

    await append()
    child.sendLine(event)
    child.sendLine({ type: 'agent_end' })
    child.sendLine({ type: 'agent_settled' })
    await waitFor(() => child.framesOfType('get_entries').length === 2, 'single final head request')
    child.sendLine({ type: 'response', command: 'get_entries', success: true, data: post })
    // Queued after verification: none of these may change the answer, head, or successful outcome.
    child.sendLine({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'LATE_CANARY' }
    })
    child.sendLine({ type: 'response', command: 'get_entries', success: true, data: post })
    child.sendLine({ type: 'agent_end' })
    child.sendLine({ type: 'agent_settled' })
    await run
    expect(child.frames().filter((frame) => frame.id === 'tuff-after')).toHaveLength(1)
    expect(child.framesOfType('get_entries')).toHaveLength(2)
    expect(child.kills).toBe(1)
    expect(stream.chunks.filter((chunk) => chunk.type === 'complete')).toEqual([
      { type: 'complete', callId: expect.any(String), text: 'first attempt; retry answer' }
    ])
    expect(
      stream.chunks.some(
        (chunk) => chunk.type === 'text-delta' && chunk.text.includes('LATE_CANARY')
      )
    ).toBe(false)
    expect((await pointerRow(pointer.id))?.expected_head_id).toBe('a3')
    expect((await pointerRow(pointer.id))?.state).toBe('available')
  })

  it.each([
    {
      name: 'final agent_end after an errored assistant message',
      finalEvents: [{ type: 'agent_end', willRetry: false }, { type: 'agent_settled' }]
    },
    {
      name: 'exhausted auto_retry_end followed by agent_settled',
      finalEvents: [
        {
          type: 'auto_retry_end',
          success: false,
          attempt: 1,
          finalError: 'provider retries exhausted'
        },
        { type: 'agent_settled' },
        { type: 'agent_end', willRetry: false }
      ]
    }
  ])('does not verify or complete failed upstream output at $name', async ({ finalEvents }) => {
    const { pointer, child, stream, run, sessionFile } = await beginRun()
    child.sendLine({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'FAILED_ATTEMPT_PREVIEW' }
    })
    child.sendLine({
      type: 'message_end',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'FAILED_ATTEMPT_PREVIEW' }],
        stopReason: 'error',
        errorMessage: 'provider temporarily unavailable'
      }
    })
    child.sendLine({ type: 'agent_end', willRetry: true })
    child.sendLine({ type: 'auto_retry_start', attempt: 1, maxAttempts: 1, delayMs: 1 })
    child.sendLine({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'FAILED_RETRY_PREVIEW' }
    })
    // Reaching the next attempt proves the errored message and retrying end were consumed.
    await waitFor(
      () =>
        child.kills > 0 ||
        stream.chunks.some(
          (chunk) => chunk.type === 'text-delta' && chunk.text === 'FAILED_RETRY_PREVIEW'
        ),
      'retry output after an errored attempt'
    )
    expect(stream.chunks).toContainEqual({
      type: 'text-delta',
      callId: expect.any(String),
      text: 'FAILED_RETRY_PREVIEW'
    })
    expect(child.kills).toBe(0)
    expect(stream.isEnded()).toBe(false)
    expect(child.frames().filter((frame) => frame.id === 'tuff-after')).toEqual([])
    expect(child.framesOfType('get_entries')).toHaveLength(1)
    expect(
      stream.chunks.filter((chunk) => chunk.type === 'failed' || chunk.type === 'complete')
    ).toEqual([])
    expect((await pointerRow(pointer.id))?.expected_head_id).toBe(PI_BASE_LEAF)

    const user = piEntry('u3', PI_BASE_LEAF, 'user', 'second question')
    const failedAssistant = {
      ...piEntry('a3', 'u3', 'assistant', 'FAILED_RETRY_PREVIEW'),
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'FAILED_RETRY_PREVIEW' }],
        stopReason: 'error',
        errorMessage: 'provider retries exhausted'
      }
    }
    await appendFile(sessionFile, piEntryLine(user) + piEntryLine(failedAssistant))
    child.sendLine({ type: 'message_end', message: failedAssistant.message })
    for (const event of finalEvents) child.sendLine(event)
    // RPC may exit 0 despite provider failure; EOF drains all queued protocol events.
    child.close(0)
    await run
    expect(child.frames().filter((frame) => frame.id === 'tuff-after')).toEqual([])
    expect(child.framesOfType('get_entries')).toHaveLength(1)
    expect(stream.chunks.filter((chunk) => chunk.type === 'complete')).toEqual([])
    expect(stream.chunks.filter((chunk) => chunk.type === 'failed')).toEqual([
      { type: 'failed', callId: expect.any(String), code: 'PROCESS_EXITED', recoverable: true }
    ])
    expect(stream.isEnded()).toBe(true)
    const stored = await pointerRow(pointer.id)
    expect(stored?.expected_head_id).toBe(PI_BASE_LEAF)
    expect(stored?.state).toBe('available')
  })

  it('cancelling during retry ignores queued text/end/entries and never advances the head', async () => {
    const { pointer, child, stream, run, post, append } = await beginRun()
    await append()
    child.sendLine({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'partial' }
    })
    child.sendLine({ type: 'agent_end', willRetry: true })
    await waitFor(
      () => stream.chunks.some((chunk) => chunk.type === 'text-delta'),
      'partial answer before cancellation'
    )
    stream.controller.abort()
    child.sendLine({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'LATE_CANARY' }
    })
    child.sendLine({ type: 'agent_settled' })
    child.sendLine({ type: 'response', command: 'get_entries', success: true, data: post })
    await run
    expect(stream.chunks.filter((chunk) => chunk.type === 'cancelled')).toEqual([
      { type: 'cancelled', callId: expect.any(String) }
    ])
    expect(stream.chunks.filter((chunk) => chunk.type === 'complete')).toEqual([])
    expect(
      stream.chunks.some((chunk) => chunk.type === 'text-delta' && chunk.text === 'LATE_CANARY')
    ).toBe(false)
    expect(child.frames().filter((frame) => frame.id === 'tuff-after')).toEqual([])
    expect((await pointerRow(pointer.id))?.expected_head_id).toBe(PI_BASE_LEAF)
  })

  it('cancelling while real native verification is suspended prevents its late successful head commit', async () => {
    const verify = piNativeSession.verifyPiSessionAppend
    let release!: () => void
    let entered = false
    const gate = new Promise<void>((resolveGate) => {
      release = resolveGate
    })
    const verifier = vi
      .spyOn(piNativeSession, 'verifyPiSessionAppend')
      .mockImplementationOnce(async (input) => {
        const head = await verify(input)
        entered = true
        await gate
        return head
      })
    try {
      const { pointer, child, stream, run, post, append } = await beginRun()
      await append()
      child.sendLine({
        type: 'message_update',
        assistantMessageEvent: { type: 'text_delta', delta: 'answer' }
      })
      child.sendLine({ type: 'agent_settled' })
      await waitFor(() => child.framesOfType('get_entries').length === 2, 'final head request')
      child.sendLine({ type: 'response', command: 'get_entries', success: true, data: post })
      await waitFor(() => entered, 'verified native append awaiting release')
      stream.controller.abort()
      release()
      child.sendLine({ type: 'agent_end' })
      await run
      expect(stream.chunks.filter((chunk) => chunk.type === 'cancelled')).toEqual([
        { type: 'cancelled', callId: expect.any(String) }
      ])
      expect(stream.chunks.filter((chunk) => chunk.type === 'complete')).toEqual([])
      expect((await pointerRow(pointer.id))?.expected_head_id).toBe(PI_BASE_LEAF)
      expect(child.framesOfType('get_entries')).toHaveLength(2)
    } finally {
      release()
      verifier.mockRestore()
    }
  })

  it('a protocol failure before queued final events stays failed and leaves the original native head', async () => {
    const { pointer, child, stream, run, post, append } = await beginRun()
    await append()
    child.sendLine({
      type: 'message_update',
      assistantMessageEvent: { type: 'text_delta', delta: 'partial' }
    })
    child.sendLine('not-json')
    child.sendLine({ type: 'agent_end' })
    child.sendLine({ type: 'agent_settled' })
    child.sendLine({ type: 'response', command: 'get_entries', success: true, data: post })
    await run
    expect(stream.chunks.filter((chunk) => chunk.type === 'failed')).toEqual([
      { type: 'failed', callId: expect.any(String), code: 'PROTOCOL_INVALID', recoverable: true }
    ])
    expect(stream.chunks.filter((chunk) => chunk.type === 'complete')).toEqual([])
    expect(child.framesOfType('get_entries')).toHaveLength(1)
    expect((await pointerRow(pointer.id))?.expected_head_id).toBe(PI_BASE_LEAF)
  })
})

describe('localAiCli shared terminal lifecycle', () => {
  const request = { provider: 'pi', access: 'workspace-read', cols: 90, rows: 27 }

  it('rejects a different sender object even when it reuses the owner numeric id', async () => {
    const { transport } = await initModule()
    const owner = createFakeSender(42)
    const foreign = createFakeSender(42)
    const { sessionId } = await createTerminal(transport, request, owner)
    for (const target of [sessionId, 'nonexistent']) {
      for (const [event, payload] of [
        [LocalAiCliEvents.terminal.write, { sessionId: target, data: 'attack' }],
        [LocalAiCliEvents.terminal.resize, { sessionId: target, cols: 120, rows: 40 }],
        [LocalAiCliEvents.terminal.kill, { sessionId: target }]
      ] as const) {
        await expect(
          invokeHandler(transport, event.toEventName(), payload, { plugin: null, sender: foreign })
        ).rejects.toThrow(/TERMINAL_(SESSION_)?NOT_FOUND/)
      }
    }
    await invokeHandler(
      transport,
      LocalAiCliEvents.terminal.write.toEventName(),
      { sessionId, data: 'owner\u0003' },
      { plugin: null, sender: owner }
    )
    expect(ptyInstances[0].state.writes).toEqual(['owner\u0003'])
    expect(ptyInstances[0].state.resizes).toEqual([])
    expect(ptyInstances[0].state.kills).toBe(0)
  })

  it('delivers an entire large output block and one exit, without late data', async () => {
    const { transport } = await initModule()
    const sender = createFakeSender()
    const { sessionId } = await createTerminal(transport, request, sender)
    const pty = ptyInstances[0]
    const large = `\u001B[32m中文\u001B[0m${'z'.repeat(100_000)}`
    pty.emitData(large)
    pty.emitData('last')
    pty.emitExit(5)
    pty.emitData('late')
    pty.emitExit(0)
    expect(
      transport.notifyTo.mock.calls
        .filter(([, event]) => event === LocalAiCliEvents.terminal.data)
        .map(([, , payload]) => payload)
    ).toEqual([{ sessionId, data: large + 'last' }])
    expect(
      transport.notifyTo.mock.calls
        .filter(([, event]) => event === LocalAiCliEvents.terminal.exit)
        .map(([, , payload]) => payload)
    ).toEqual([{ sessionId, exitCode: 5 }])
    expect(transport.notifyTo.mock.calls.map(([recipient]) => recipient)).toEqual([sender, sender])
    expect(pty.listenerCount()).toBe(0)
  })

  it('releases a resumed lease after PTY spawn failure so a later retry can resume', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({ nativeSessionId: 'pi-pty-failed', expectedHeadId: 'h2' })
    ptySpawnMock.mockImplementationOnce(() => {
      throw new Error('native PTY refused spawn')
    })
    await expect(
      createTerminal(transport, { ...request, sessionRef: pointer.id }, createFakeSender())
    ).rejects.toThrow('TERMINAL_SPAWN_FAILED')
    await expectTupleFree(transport, pointer, createFakeSender())
  })
})

describe('localAiCli terminal lease exit barrier', () => {
  it('keeps a native session leased until a killed PTY actually reports exit', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      nativeSessionId: 'pi-lease-exit-barrier',
      expectedHeadId: 'h2'
    })
    const sender = createFakeSender()
    const request = {
      provider: 'pi',
      access: 'workspace-read',
      cols: 80,
      rows: 24,
      sessionRef: pointer.id
    }
    const { sessionId } = await createTerminal(transport, request, sender)
    const pty = ptyInstances[0]
    pty.kill = () => {
      pty.state.kills += 1
    }
    try {
      let settled = false
      const closing = invokeHandler(
        transport,
        LocalAiCliEvents.terminal.kill.toEventName(),
        { sessionId },
        { plugin: null, sender }
      ).then(() => {
        settled = true
      })
      await Promise.resolve()
      expect(settled).toBe(false)
      await expect(createTerminal(transport, request, sender)).rejects.toThrow(
        'NATIVE_SESSION_BUSY'
      )
      expect(pty.state.kills).toBe(1)
      pty.emitExit(137)
      await closing
      expect(pty.listenerCount()).toBe(0)
      await expectTupleFree(transport, pointer, sender)
    } finally {
      pty.emitExit(137)
    }
  })
})

describe('localAiCli creation token ownership', () => {
  it('isolates the same token across sender objects and closes only its owning process', async () => {
    const { transport } = await initModule()
    const firstOwner = createFakeSender(42)
    const secondOwner = createFakeSender(42)
    const creationToken = 'ai-token-shared-between-windows'
    const request = { provider: 'pi', access: 'workspace-read', cols: 90, rows: 25, creationToken }
    await createTerminal(transport, request, firstOwner)
    const second = await createTerminal(transport, request, secondOwner)
    await expect(
      invokeHandler(
        transport,
        LocalAiCliEvents.terminal.kill.toEventName(),
        { creationToken },
        {
          plugin: null,
          sender: createFakeSender(42)
        }
      )
    ).rejects.toThrow('LOCAL_AI_CLI_TERMINAL_NOT_FOUND')
    await invokeHandler(
      transport,
      LocalAiCliEvents.terminal.kill.toEventName(),
      { creationToken },
      { plugin: null, sender: firstOwner }
    )
    await invokeHandler(
      transport,
      LocalAiCliEvents.terminal.write.toEventName(),
      { sessionId: second.sessionId, data: 'second owner' },
      { plugin: null, sender: secondOwner }
    )
    expect(ptyInstances[0].state.kills).toBe(1)
    expect(ptyInstances[1].state.kills).toBe(0)
    expect(ptyInstances[1].state.writes).toEqual(['second owner'])
  })

  it('cancels before a pending Provider lookup returns and never spawns its late process', async () => {
    const { transport } = await initModule()
    let entered!: () => void
    const lookupStarted = new Promise<void>((resolve) => {
      entered = resolve
    })
    let complete!: (status: LocalAiCliProviderStatus) => void
    resolveProviderStatusMock.mockImplementationOnce(() => {
      entered()
      return new Promise<LocalAiCliProviderStatus>((resolve) => {
        complete = resolve
      })
    })
    const sender = createFakeSender()
    const creationToken = 'ai-provider-pending'
    const creating = createTerminal(
      transport,
      { provider: 'pi', access: 'workspace-read', cols: 90, rows: 25, creationToken },
      sender
    )
    const rejection = expect(creating).rejects.toThrow('TERMINAL_CREATE_CANCELLED')
    try {
      await lookupStarted
      await invokeHandler(
        transport,
        LocalAiCliEvents.terminal.kill.toEventName(),
        { creationToken },
        { plugin: null, sender }
      )
      complete(providerStatus('pi'))
      await rejection
      expect(ptySpawnMock).not.toHaveBeenCalled()
      expect(sender.listenerCount('did-start-navigation')).toBe(0)
    } finally {
      complete?.(providerStatus('pi'))
    }
  })
})

/**
 * 打开会话文件 is a reveal of a path Main resolved itself. Two properties matter: a plugin cannot
 * ask for it at all, and a conversation without a native session file answers `revealed: false`
 * instead of opening an unrelated folder.
 */
describe('conversation session file reveal', () => {
  it('refuses a plugin caller and reports a thread with no native file', async () => {
    const { transport } = await initModule()
    const event = LocalAiCliEvents.session.revealFile.toEventName()

    await expect(
      invokeHandler(
        transport,
        event,
        { conversationId: 'conv-1' },
        { plugin: { name: 'demo' }, sender: { id: 5 } }
      )
    ).rejects.toThrow('LOCAL_AI_CLI_HOST_ONLY')

    await expect(
      invokeHandler(
        transport,
        event,
        { conversationId: 'conv-without-file' },
        { plugin: null, sender: { id: 11 } }
      )
    ).resolves.toEqual({ revealed: false })
  })
})

describe('localAiCli generic ACP providers', () => {
  it.each([
    {
      provider: 'antigravity' as const,
      expectedArgs: ['acp', '--process-per-session', '--sandbox'],
      expectedEnv: undefined,
      expectedMeta: undefined
    },
    {
      provider: 'opencode' as const,
      expectedArgs: ['acp'],
      expectedEnv: {
        OPENCODE_PERMISSION: JSON.stringify({
          '*': 'deny',
          read: 'allow',
          glob: 'allow',
          grep: 'allow',
          list: 'allow'
        })
      },
      expectedMeta: undefined
    },
    {
      provider: 'gemini' as const,
      expectedArgs: ['--experimental-acp', '--approval-mode', 'plan'],
      expectedEnv: undefined,
      expectedMeta: undefined
    },
    {
      provider: 'kiro' as const,
      expectedArgs: ['acp'],
      expectedEnv: undefined,
      expectedMeta: { kiro: { policyPreset: 'read-workspace' } }
    },
    {
      provider: 'cursor' as const,
      expectedArgs: ['--mode', 'plan', '--sandbox', 'enabled', 'acp'],
      expectedEnv: undefined,
      expectedMeta: undefined
    }
  ])(
    'runs $provider via unified AcpClient with read-only enforcement ($expectedArgs) and streams deltas',
    async ({ provider, expectedArgs, expectedEnv, expectedMeta }) => {
      const { transport } = await initModule()
      const child = expectSpawn()
      const stream = taskStream()
      const run = startTask(transport, taskPayload({ provider }), stream.context)

      await waitFor(
        () => child.framesOfMethod('initialize').length === 1,
        `${provider} ACP initialize`
      )
      expect(spawnCall().command).toBe(providerExecutable(provider))
      expect(spawnCall().args).toEqual(expectedArgs)
      expectExecutableDirFirstOnPath(spawnCall().options.env, providerExecutable(provider))
      if (expectedEnv) {
        expect(spawnCall().options.env).toMatchObject(expectedEnv)
      }

      child.sendLine({
        jsonrpc: '2.0',
        id: 1,
        result: { protocolVersion: 1, agentInfo: { name: provider, version: '1.0.0' } }
      })
      await waitFor(
        () => child.framesOfMethod('session/new').length === 1,
        `${provider} ACP session/new`
      )
      if (expectedMeta) {
        expect(child.framesOfMethod('session/new')[0]?.params).toMatchObject({
          _meta: expectedMeta
        })
      }
      const nativeId = `${provider}-fresh-1`
      child.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: nativeId } })

      await waitFor(
        () => child.framesOfMethod('session/prompt').length === 1,
        `${provider} ACP session/prompt`
      )
      child.sendLine({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId: nativeId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: `${provider} reply` }
          }
        }
      })
      child.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
      await run

      expect(stream.chunks).toContainEqual({
        type: 'text-delta',
        callId: expect.any(String),
        text: `${provider} reply`
      })
      expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: `${provider} reply` })
      expectOpaqueTaskChunks(stream.chunks, [nativeId])
    }
  )

  it('bridges session/request_permission to approval broker and fails closed on deny or missing allow_once', async () => {
    const { transport } = await initModule()
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(
      transport,
      taskPayload({ provider: 'antigravity', access: 'workspace-write' }),
      stream.context
    )

    await waitFor(() => child.framesOfMethod('initialize').length === 1, 'initialize')
    child.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => child.framesOfMethod('session/new').length === 1, 'session/new')
    child.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: 'agy-perm-1' } })
    await waitFor(() => child.framesOfMethod('session/prompt').length === 1, 'session/prompt')

    // 1. User approves allow-once with matching allow_once option.
    child.sendLine({
      jsonrpc: '2.0',
      id: 'perm-allow',
      method: 'session/request_permission',
      params: {
        sessionId: 'agy-perm-1',
        toolCall: { title: 'edit_file', kind: 'edit' },
        options: [
          { optionId: 'opt-allow-once', name: 'Allow once', kind: 'allow_once' },
          { optionId: 'opt-reject-once', name: 'Reject', kind: 'reject_once' }
        ]
      }
    })
    await waitFor(
      () => stream.chunks.some((chunk) => chunk.type === 'approval'),
      'first approval chunk'
    )
    const firstApproval = stream.chunks.find(
      (chunk): chunk is Extract<LocalAiCliTaskChunk, { type: 'approval' }> =>
        chunk.type === 'approval'
    )!
    await invokeHandler(
      transport,
      LocalAiCliEvents.task.approval.toEventName(),
      { approvalId: firstApproval.approval.approvalId, decision: 'allow-once' },
      { plugin: null, sender: { id: 11 } }
    )
    await waitFor(
      () => child.frames().some((frame) => frame.id === 'perm-allow'),
      'allow response frame'
    )
    expect(child.frames().find((frame) => frame.id === 'perm-allow')).toEqual({
      jsonrpc: '2.0',
      id: 'perm-allow',
      result: { outcome: { outcome: 'selected', optionId: 'opt-allow-once' } }
    })

    // 2. Agent offers only allow_always (no allow_once): allow-once must fail closed instead of escalating.
    child.sendLine({
      jsonrpc: '2.0',
      id: 'perm-escalate',
      method: 'session/request_permission',
      params: {
        sessionId: 'agy-perm-1',
        toolCall: { title: 'bash', kind: 'execute' },
        options: [{ optionId: 'opt-always', name: 'Always allow', kind: 'allow_always' }]
      }
    })
    await waitFor(
      () => stream.chunks.filter((chunk) => chunk.type === 'approval').length === 2,
      'second approval chunk'
    )
    const secondApproval = stream.chunks.filter(
      (chunk): chunk is Extract<LocalAiCliTaskChunk, { type: 'approval' }> =>
        chunk.type === 'approval'
    )[1]!
    await invokeHandler(
      transport,
      LocalAiCliEvents.task.approval.toEventName(),
      { approvalId: secondApproval.approval.approvalId, decision: 'allow-once' },
      { plugin: null, sender: { id: 11 } }
    )
    await waitFor(
      () => child.frames().some((frame) => frame.id === 'perm-escalate'),
      'escalate fail-closed response'
    )
    expect(child.frames().find((frame) => frame.id === 'perm-escalate')).toEqual({
      jsonrpc: '2.0',
      id: 'perm-escalate',
      result: { outcome: { outcome: 'cancelled' } }
    })

    child.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'agy-perm-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'approved run' }
        }
      }
    })
    child.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await run
    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'approved run' })
  })

  it('fails closed immediately on session/request_permission when access is not workspace-write', async () => {
    const { transport } = await initModule()
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(
      transport,
      taskPayload({ provider: 'opencode', access: 'workspace-read' }),
      stream.context
    )

    await waitFor(() => child.framesOfMethod('initialize').length === 1, 'initialize')
    child.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => child.framesOfMethod('session/new').length === 1, 'session/new')
    child.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: 'oc-ro-1' } })
    await waitFor(() => child.framesOfMethod('session/prompt').length === 1, 'session/prompt')

    child.sendLine({
      jsonrpc: '2.0',
      id: 'perm-ro',
      method: 'session/request_permission',
      params: {
        sessionId: 'oc-ro-1',
        toolCall: { title: 'write_file', kind: 'edit' },
        options: [
          { optionId: 'opt-allow', name: 'Allow', kind: 'allow_once' },
          { optionId: 'opt-reject', name: 'Reject', kind: 'reject_once' }
        ]
      }
    })
    await waitFor(() => child.frames().some((frame) => frame.id === 'perm-ro'), 'ro deny frame')
    expect(child.frames().find((frame) => frame.id === 'perm-ro')).toEqual({
      jsonrpc: '2.0',
      id: 'perm-ro',
      result: { outcome: { outcome: 'selected', optionId: 'opt-reject' } }
    })
    expect(stream.chunks.some((chunk) => chunk.type === 'approval')).toBe(false)

    child.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'oc-ro-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'safe' } }
      }
    })
    child.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await run
    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'safe' })
  })

  it('resumes via session/load when the ACP server advertises loadSession without session/resume', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      provider: 'cursor',
      nativeSessionId: 'cursor-load-1',
      expectedHeadId: null
    })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(
      transport,
      taskPayload({ provider: 'cursor', sessionRef: pointer.id }),
      stream.context
    )

    await waitFor(() => child.framesOfMethod('initialize').length === 1, 'initialize')
    child.sendLine({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } }
      }
    })
    await waitFor(() => child.framesOfMethod('session/load').length === 1, 'session/load')
    expect(child.framesOfMethod('session/resume')).toHaveLength(0)
    expect(child.framesOfMethod('session/load')[0]?.params).toMatchObject({
      sessionId: 'cursor-load-1',
      cwd: projectRoot
    })
    child.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: 'cursor-load-1' } })

    await waitFor(() => child.framesOfMethod('session/prompt').length === 1, 'session/prompt')
    child.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'cursor-load-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'cursor resumed' }
        }
      }
    })
    child.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await run

    expect(taskSessionChunk(stream.chunks).sessionRef).toBe(pointer.id)
    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'cursor resumed' })
  })

  it('fails with PROTOCOL_INVALID and releases the lease on malformed ACP stdout', async () => {
    const { module, transport } = await initModule()
    const pointer = await seedPointer({
      provider: 'opencode',
      nativeSessionId: 'oc-proto-1',
      expectedHeadId: null
    })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(
      transport,
      taskPayload({ provider: 'opencode', sessionRef: pointer.id }),
      stream.context
    )

    await waitFor(() => child.framesOfMethod('initialize').length === 1, 'initialize')
    child.sendLine('{not valid json')
    await run

    expect(stream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'PROTOCOL_INVALID',
      recoverable: true
    })
    const leases = module as unknown as {
      nativeSessionLeases: { isLeased: (key: Record<string, string>) => boolean }
    }
    expect(
      leases.nativeSessionLeases.isLeased({
        provider: 'opencode',
        projectRoot,
        nativeSessionId: 'oc-proto-1'
      })
    ).toBe(false)
  })

  it('sends session/cancel and releases the lease when an ACP task is cancelled', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      provider: 'cursor',
      nativeSessionId: 'cursor-cancel-1',
      expectedHeadId: null
    })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(
      transport,
      taskPayload({ provider: 'cursor', sessionRef: pointer.id }),
      stream.context
    )

    await waitFor(() => child.framesOfMethod('initialize').length === 1, 'initialize')
    child.sendLine({
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true } }
    })
    await waitFor(() => child.framesOfMethod('session/load').length === 1, 'session/load')
    child.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: 'cursor-cancel-1' } })
    await waitFor(() => child.framesOfMethod('session/prompt').length === 1, 'session/prompt')

    stream.controller.abort()
    await run

    expect(child.framesOfMethod('session/cancel').length).toBeGreaterThanOrEqual(1)
    expect(stream.chunks).toContainEqual({ type: 'cancelled', callId: expect.any(String) })
    await expectTupleFree(transport, pointer, createFakeSender())
  })

  it('handles legacy 4-provider settings safely in getStatus and locateProvider for new providers', async () => {
    const legacySettings = {
      localAiCli: {
        enabled: false,
        defaultProvider: null,
        providers: {
          pi: { enabled: false, executableOverride: '' },
          codex: { enabled: false, executableOverride: '' },
          claude: { enabled: false, executableOverride: '' },
          'oh-my-pi': { enabled: false, executableOverride: '' }
        }
      }
    }
    getMainConfigMock.mockReturnValue(legacySettings)
    vi.mocked(dialog.showOpenDialog).mockResolvedValueOnce({
      canceled: false,
      filePaths: ['/custom/bin/agy']
    })
    const { transport } = await initModule()

    const status = (await invokeHandler(
      transport,
      LocalAiCliEvents.status.get.toEventName(),
      undefined,
      { plugin: null, sender: { id: 11 } }
    )) as LocalAiCliStatus
    expect(status.providers.map((provider) => provider.id)).toEqual([...LOCAL_AI_CLI_PROVIDER_IDS])

    await invokeHandler(
      transport,
      LocalAiCliEvents.status.locate.toEventName(),
      { provider: 'antigravity' },
      { plugin: null, sender: { id: 11 } }
    )
    expect(saveMainConfigMock).toHaveBeenCalledTimes(1)
    const saved = saveMainConfigMock.mock.calls[0]?.[1] as {
      localAiCli: { providers: Record<string, { executableOverride: string }> }
    }
    expect(saved.localAiCli.providers.antigravity?.executableOverride).toBe('/custom/bin/agy')
  })

  it('passes read-only terminal flags for antigravity/cursor and rejects terminals when terminalRead is false', async () => {
    const { transport } = await initModule()
    await createTerminal(
      transport,
      { provider: 'antigravity', access: 'workspace-read', cols: 80, rows: 24 },
      createFakeSender()
    )
    expect(ptySpawnMock.mock.calls[0]?.[1]).toEqual(['--mode', 'plan', '--sandbox'])

    await createTerminal(
      transport,
      { provider: 'cursor', access: 'workspace-read', cols: 80, rows: 24 },
      createFakeSender()
    )
    expect(ptySpawnMock.mock.calls[1]?.[1]).toEqual(['--mode', 'plan'])

    statusOverrides = { capabilities: { terminalRead: false } }
    await expect(
      createTerminal(
        transport,
        { provider: 'opencode', access: 'workspace-read', cols: 80, rows: 24 },
        createFakeSender()
      )
    ).rejects.toThrow('LOCAL_AI_CLI_TERMINAL_UNAVAILABLE')
    expect(ptySpawnMock).toHaveBeenCalledTimes(2)
  })

  it('switches advertised ACP session modes to read-only before prompting and enforces answer-only OpenCode/Cursor policies', async () => {
    const { transport } = await initModule()
    await seedProject('proj-1')

    // 1. OpenCode answer-only denies all tools at launch via OPENCODE_PERMISSION and switches to plan mode.
    const ocChild = expectSpawn()
    const ocStream = taskStream()
    const ocRun = startTask(
      transport,
      taskPayload({ provider: 'opencode', access: 'answer-only' }),
      ocStream.context
    )

    await waitFor(() => ocChild.framesOfMethod('initialize').length === 1, 'opencode init')
    expect(
      (spawnCall().options.env as Record<string, string> | undefined)?.OPENCODE_PERMISSION
    ).toBe(JSON.stringify({ '*': 'deny' }))
    ocChild.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => ocChild.framesOfMethod('session/new').length === 1, 'opencode session/new')
    ocChild.sendLine({
      jsonrpc: '2.0',
      id: 2,
      result: {
        sessionId: 'oc-ro-1',
        modes: { currentModeId: 'build', availableModes: [{ id: 'build' }, { id: 'plan' }] }
      }
    })
    await waitFor(
      () => ocChild.framesOfMethod('session/set_mode').length === 1,
      'opencode session/set_mode'
    )
    expect(ocChild.framesOfMethod('session/prompt')).toHaveLength(0)
    expect(ocChild.framesOfMethod('session/set_mode')[0]?.params).toEqual({
      sessionId: 'oc-ro-1',
      modeId: 'plan'
    })
    ocChild.sendLine({ jsonrpc: '2.0', id: 3, result: {} })
    await waitFor(() => ocChild.framesOfMethod('session/prompt').length === 1, 'opencode prompt')
    ocChild.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'oc-ro-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'safe' } }
      }
    })
    ocChild.sendLine({ jsonrpc: '2.0', id: 4, result: { stopReason: 'end_turn' } })
    await ocRun
    expect(ocStream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'safe' })

    // 2. Cursor answer-only launches in an isolated empty workspace with .cursor/cli.json deny rules and --mode ask --sandbox enabled.
    const cursorChild = expectSpawn()
    const cursorStream = taskStream()
    const cursorRun = startTask(
      transport,
      taskPayload({ provider: 'cursor', access: 'answer-only', projectId: 'proj-1' }),
      cursorStream.context
    )
    await waitFor(() => cursorChild.framesOfMethod('initialize').length === 1, 'cursor init')
    const cursorCwd = spawnCall(1).options.cwd as string
    expect(cursorCwd).not.toBe(projectRoot)
    expect(spawnCall(1).args).toEqual([
      '--mode',
      'ask',
      '--sandbox',
      'enabled',
      '--workspace',
      cursorCwd,
      'acp'
    ])
    const cursorPolicy = JSON.parse(
      await readFile(join(cursorCwd, '.cursor', 'cli.json'), 'utf8')
    ) as { permissions: { deny: string[] } }
    expect(cursorPolicy.permissions.deny).toEqual(
      expect.arrayContaining(['Read(**)', 'Write(**)', 'Shell(*)'])
    )
    cursorChild.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(
      () => cursorChild.framesOfMethod('session/new').length === 1,
      'cursor session/new'
    )
    expect(cursorChild.framesOfMethod('session/new')[0]?.params).toMatchObject({ cwd: cursorCwd })
    cursorChild.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: 'cur-ro-1' } })
    await waitFor(() => cursorChild.framesOfMethod('session/prompt').length === 1, 'cursor prompt')
    cursorChild.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'cur-ro-1',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'answer' } }
      }
    })
    cursorChild.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await cursorRun
    expect(cursorStream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'answer' })

    // 3. Kiro answer-only omits read-workspace policyPreset and runs in an isolated workspace with fs_read deny rules.
    const kiroChild = expectSpawn()
    const kiroStream = taskStream()
    const kiroRun = startTask(
      transport,
      taskPayload({ provider: 'kiro', access: 'answer-only', projectId: 'proj-1' }),
      kiroStream.context
    )
    await waitFor(() => kiroChild.framesOfMethod('initialize').length === 1, 'kiro init')
    const kiroCwd = spawnCall(2).options.cwd as string
    expect(kiroCwd).not.toBe(projectRoot)
    const kiroPermissions = await readFile(
      join(kiroCwd, '.kiro', 'settings', 'permissions.yaml'),
      'utf8'
    )
    expect(kiroPermissions).toContain('capability: fs_read')
    expect(kiroPermissions).toContain('effect: deny')
    kiroChild.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => kiroChild.framesOfMethod('session/new').length === 1, 'kiro session/new')
    const kiroSessionParams = kiroChild.framesOfMethod('session/new')[0]?.params as Record<
      string,
      unknown
    >
    expect(kiroSessionParams.cwd).toBe(kiroCwd)
    expect(kiroSessionParams._meta).toBeUndefined()
    kiroChild.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: 'kiro-ao-1' } })
    await waitFor(() => kiroChild.framesOfMethod('session/prompt').length === 1, 'kiro prompt')
    kiroChild.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'kiro-ao-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'kiro-answer' }
        }
      }
    })
    kiroChild.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await kiroRun
    expect(kiroStream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'kiro-answer' })
  })

  it('keeps saved sessions retryable when the ACP agent exits before replying to session/resume or session/load', async () => {
    const { transport } = await initModule()

    // 1. OMP exits mid session/resume -> recoverable PROCESS_EXITED, pointer stays active.
    const ompPointer = await seedPointer({
      provider: 'oh-my-pi',
      nativeSessionId: 'omp-transient-1',
      expectedHeadId: null
    })
    const ompChild = expectSpawn()
    const ompStream = taskStream()
    const ompRun = startTask(
      transport,
      taskPayload({ provider: 'oh-my-pi', sessionRef: ompPointer.id }),
      ompStream.context
    )
    await waitFor(() => ompChild.framesOfMethod('initialize').length === 1, 'omp init')
    ompChild.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => ompChild.framesOfMethod('session/resume').length === 1, 'omp resume')
    ompChild.close(1)
    await ompRun

    expect(ompStream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'PROCESS_EXITED',
      recoverable: true
    })
    expect((await pointerRow(ompPointer.id))?.state).toBe('available')

    // 2. ACP provider exits mid session/load -> recoverable PROCESS_EXITED, pointer stays available.
    const agyPointer = await seedPointer({
      provider: 'antigravity',
      nativeSessionId: 'agy-transient-1',
      expectedHeadId: null
    })
    const agyChild = expectSpawn()
    const agyStream = taskStream()
    const agyRun = startTask(
      transport,
      taskPayload({ provider: 'antigravity', sessionRef: agyPointer.id }),
      agyStream.context
    )
    await waitFor(() => agyChild.framesOfMethod('initialize').length === 1, 'agy init')
    agyChild.sendLine({
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true } }
    })
    await waitFor(() => agyChild.framesOfMethod('session/load').length === 1, 'agy load')
    agyChild.close(1)
    await agyRun

    expect(agyStream.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'PROCESS_EXITED',
      recoverable: true
    })
    expect((await pointerRow(agyPointer.id))?.state).toBe('available')

    // 3. Explicit JSON-RPC session-not-found still marks the pointer missing.
    const agyChild2 = expectSpawn()
    const agyStream2 = taskStream()
    const agyRun2 = startTask(
      transport,
      taskPayload({ provider: 'antigravity', sessionRef: agyPointer.id }),
      agyStream2.context
    )
    await waitFor(() => agyChild2.framesOfMethod('initialize').length === 1, 'agy retry init')
    agyChild2.sendLine({
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: 1, agentCapabilities: { loadSession: true } }
    })
    await waitFor(() => agyChild2.framesOfMethod('session/load').length === 1, 'agy retry load')
    agyChild2.sendLine({
      jsonrpc: '2.0',
      id: 2,
      error: { code: -32002, message: 'Session not found' }
    })
    await agyRun2

    expect(agyStream2.chunks).toContainEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'NATIVE_SESSION_MISSING',
      recoverable: false
    })
    expect((await pointerRow(agyPointer.id))?.state).toBe('missing')
  })

  it('continues immediately after a standard ACP session/resume returning {} without waiting for session/update', async () => {
    const { transport } = await initModule()
    const pointer = await seedPointer({
      provider: 'antigravity',
      nativeSessionId: 'agy-resume-empty',
      expectedHeadId: null
    })
    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(
      transport,
      taskPayload({ provider: 'antigravity', sessionRef: pointer.id }),
      stream.context
    )

    await waitFor(() => child.framesOfMethod('initialize').length === 1, 'init')
    child.sendLine({
      jsonrpc: '2.0',
      id: 1,
      result: { protocolVersion: 1, agentCapabilities: { sessionCapabilities: { resume: {} } } }
    })
    await waitFor(() => child.framesOfMethod('session/resume').length === 1, 'resume')
    child.sendLine({ jsonrpc: '2.0', id: 2, result: {} })
    await waitFor(() => child.framesOfMethod('session/prompt').length === 1, 'prompt')
    child.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'agy-resume-empty',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'resumed ok' }
        }
      }
    })
    child.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await run

    expect(stream.chunks.at(-1)).toMatchObject({ type: 'complete', text: 'resumed ok' })
  })

  it('reports TOKEN_LIMIT_REACHED for max_tokens and PROTOCOL_INVALID for null prompt result instead of complete', async () => {
    const { transport } = await initModule()

    // 1. max_tokens preserves streamed partial text and reports TOKEN_LIMIT_REACHED.
    const maxChild = expectSpawn()
    const maxStream = taskStream()
    const maxRun = startTask(transport, taskPayload({ provider: 'antigravity' }), maxStream.context)
    await waitFor(() => maxChild.framesOfMethod('initialize').length === 1, 'max init')
    maxChild.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => maxChild.framesOfMethod('session/new').length === 1, 'max new')
    maxChild.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: 'agy-max-1' } })
    await waitFor(() => maxChild.framesOfMethod('session/prompt').length === 1, 'max prompt')
    maxChild.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'agy-max-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'truncated text' }
        }
      }
    })
    maxChild.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'max_tokens' } })
    await maxRun

    expect(maxStream.chunks).toContainEqual({
      type: 'text-delta',
      callId: expect.any(String),
      text: 'truncated text'
    })
    expect(maxStream.chunks.some((c) => c.type === 'complete')).toBe(false)
    expect(maxStream.chunks.at(-1)).toEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'TOKEN_LIMIT_REACHED',
      recoverable: true
    })

    // 2. result: null fails with PROTOCOL_INVALID instead of publishing partial text as complete.
    const nullChild = expectSpawn()
    const nullStream = taskStream()
    const nullRun = startTask(
      transport,
      taskPayload({ provider: 'antigravity' }),
      nullStream.context
    )
    await waitFor(() => nullChild.framesOfMethod('initialize').length === 1, 'null init')
    nullChild.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => nullChild.framesOfMethod('session/new').length === 1, 'null new')
    nullChild.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: 'agy-null-1' } })
    await waitFor(() => nullChild.framesOfMethod('session/prompt').length === 1, 'null prompt')
    nullChild.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'agy-null-1',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'partial before null' }
        }
      }
    })
    nullChild.sendLine({ jsonrpc: '2.0', id: 3, result: null })
    await nullRun

    expect(nullStream.chunks.some((c) => c.type === 'complete')).toBe(false)
    expect(nullStream.chunks.at(-1)).toEqual({
      type: 'failed',
      callId: expect.any(String),
      code: 'PROTOCOL_INVALID',
      recoverable: true
    })
  })

  it('rechecks cancellation after touchNativeSession and emits cancelled instead of complete', async () => {
    const { module, transport } = await initModule()
    let releaseTouch!: () => void
    const touchBlocked = new Promise<void>((resolve) => {
      releaseTouch = resolve
    })
    let touchEntered!: () => void
    const touchStarted = new Promise<void>((resolve) => {
      touchEntered = resolve
    })
    const moduleAny = module as unknown as {
      touchNativeSession: (...args: unknown[]) => Promise<void>
    }
    const originalTouch = moduleAny.touchNativeSession.bind(module)
    let touchCount = 0
    vi.spyOn(moduleAny, 'touchNativeSession').mockImplementation(async (...args: unknown[]) => {
      touchCount += 1
      await originalTouch(...args)
      if (touchCount === 1) {
        touchEntered()
        await touchBlocked
      }
    })

    const child = expectSpawn()
    const stream = taskStream()
    const run = startTask(transport, taskPayload({ provider: 'antigravity' }), stream.context)

    await waitFor(() => child.framesOfMethod('initialize').length === 1, 'init')
    child.sendLine({ jsonrpc: '2.0', id: 1, result: { protocolVersion: 1 } })
    await waitFor(() => child.framesOfMethod('session/new').length === 1, 'new')
    child.sendLine({ jsonrpc: '2.0', id: 2, result: { sessionId: 'agy-cancel-touch' } })
    await waitFor(() => child.framesOfMethod('session/prompt').length === 1, 'prompt')
    child.sendLine({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'agy-cancel-touch',
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'finished before cancel' }
        }
      }
    })
    child.sendLine({ jsonrpc: '2.0', id: 3, result: { stopReason: 'end_turn' } })
    await touchStarted

    stream.controller.abort()
    releaseTouch()
    await run

    expect(stream.chunks.some((c) => c.type === 'complete')).toBe(false)
    expect(stream.chunks.at(-1)).toEqual({ type: 'cancelled', callId: expect.any(String) })
  })

  it('stamps enabledSource=user only on providers toggled in Settings and providerPreferenceVersion on master opt-in', async () => {
    let currentSettings = {
      localAiCli: {
        enabled: false,
        defaultProvider: null,
        terminalFontFamily: '',
        providers: Object.fromEntries(
          LOCAL_AI_CLI_PROVIDER_IDS.map((id) => [id, { enabled: false, executableOverride: '' }])
        )
      }
    } as Record<string, unknown>

    getMainConfigMock.mockImplementation(() => currentSettings)
    saveMainConfigMock.mockImplementation((_key: string, next: Record<string, unknown>) => {
      currentSettings = next
    })

    const { transport } = await initModule()

    type LocalAiCliDraft = {
      localAiCli: {
        enabled: boolean
        providers: Record<
          string,
          { enabled: boolean; executableOverride: string; enabledSource?: string }
        >
        providerPreferenceVersion?: number
      }
    }

    const emitSettings = (mutator: (draft: LocalAiCliDraft) => void) => {
      const next = structuredClone(currentSettings) as LocalAiCliDraft
      mutator(next)
      currentSettings = next
      for (const listener of [...settingsListeners]) listener(next)
    }

    // Enabling master switch stamps providerPreferenceVersion without marking untouched false providers.
    emitSettings((draft) => {
      draft.localAiCli.enabled = true
    })
    await invokeHandler(
      transport,
      LocalAiCliEvents.status.get.toEventName(),
      { detail: true },
      { plugin: null, sender: { id: 11 } }
    )
    const afterMaster = (
      currentSettings as {
        localAiCli: {
          providerPreferenceVersion?: number
          providers: Record<string, { enabled: boolean; enabledSource?: string }>
        }
      }
    ).localAiCli
    expect(afterMaster.providerPreferenceVersion).toBe(1)
    expect(afterMaster.providers.claude.enabledSource).toBeUndefined()
    expect(afterMaster.providers.codex.enabledSource).toBeUndefined()

    // Toggling Codex ON then OFF marks ONLY Codex with enabledSource='user'.
    emitSettings((draft) => {
      draft.localAiCli.providers.codex.enabled = true
    })
    await invokeHandler(
      transport,
      LocalAiCliEvents.status.get.toEventName(),
      { detail: true },
      { plugin: null, sender: { id: 11 } }
    )
    emitSettings((draft) => {
      draft.localAiCli.providers.codex.enabled = false
      delete draft.localAiCli.providers.codex.enabledSource
    })
    await invokeHandler(
      transport,
      LocalAiCliEvents.status.get.toEventName(),
      { detail: true },
      { plugin: null, sender: { id: 11 } }
    )

    const afterToggle = (
      currentSettings as {
        localAiCli: {
          providers: Record<string, { enabled: boolean; enabledSource?: string }>
        }
      }
    ).localAiCli
    expect(afterToggle.providers.codex).toMatchObject({ enabled: false, enabledSource: 'user' })
    expect(afterToggle.providers.claude.enabledSource).toBeUndefined()
  })

  it('retains pending preference provenance after a failed save and flushes pending provenance on teardown', async () => {
    let currentSettings = {
      localAiCli: {
        enabled: false,
        defaultProvider: null,
        terminalFontFamily: '',
        providers: Object.fromEntries(
          LOCAL_AI_CLI_PROVIDER_IDS.map((id) => [id, { enabled: false, executableOverride: '' }])
        )
      }
    } as Record<string, unknown>

    let failOnce = true
    getMainConfigMock.mockImplementation(() => currentSettings)
    saveMainConfigMock.mockImplementation((_key: string, next: Record<string, unknown>) => {
      if (failOnce) {
        failOnce = false
        throw new Error('transient config write failure')
      }
      currentSettings = next
    })

    const { module, transport } = await initModule()

    type LocalAiCliDraft = {
      localAiCli: {
        enabled: boolean
        providers: Record<
          string,
          { enabled: boolean; executableOverride: string; enabledSource?: string }
        >
        providerPreferenceVersion?: number
      }
    }

    const emitSettings = (mutator: (draft: LocalAiCliDraft) => void) => {
      const next = structuredClone(currentSettings) as LocalAiCliDraft
      mutator(next)
      currentSettings = next
      for (const listener of [...settingsListeners]) listener(next)
    }

    emitSettings((draft) => {
      draft.localAiCli.enabled = true
      draft.localAiCli.providers.codex.enabled = true
    })

    // First flush hits saveMainConfig error: status read still succeeds and pending work is retained.
    await expect(
      invokeHandler(
        transport,
        LocalAiCliEvents.status.get.toEventName(),
        { detail: true },
        { plugin: null, sender: { id: 12 } }
      )
    ).resolves.toBeTruthy()
    expect(
      (currentSettings.localAiCli as LocalAiCliDraft['localAiCli']).providerPreferenceVersion
    ).toBeUndefined()
    expect(
      (currentSettings.localAiCli as LocalAiCliDraft['localAiCli']).providers.codex.enabledSource
    ).toBeUndefined()

    // Next flush succeeds and persists the retained version stamp and provider provenance.
    await invokeHandler(
      transport,
      LocalAiCliEvents.status.get.toEventName(),
      { detail: true },
      { plugin: null, sender: { id: 12 } }
    )
    expect(
      (currentSettings.localAiCli as LocalAiCliDraft['localAiCli']).providerPreferenceVersion
    ).toBe(1)
    expect(
      (currentSettings.localAiCli as LocalAiCliDraft['localAiCli']).providers.codex.enabledSource
    ).toBe('user')

    // Toggle another provider and immediately tear down inside the 100ms debounce window:
    // onDestroy must flush pending provenance before clearing state.
    emitSettings((draft) => {
      draft.localAiCli.providers.claude.enabled = true
    })
    await module.onDestroy({} as never)
    expect(
      (currentSettings.localAiCli as LocalAiCliDraft['localAiCli']).providers.claude.enabledSource
    ).toBe('user')
  })
})
