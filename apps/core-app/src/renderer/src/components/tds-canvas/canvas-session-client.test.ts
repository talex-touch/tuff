// @vitest-environment jsdom
import type { TdsCanvasSessionData } from '@talex-touch/utils/transport/sdk/domains/tds-capture'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  isElectron: true,
  send: vi.fn()
}))

vi.mock('@talex-touch/utils/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@talex-touch/utils/env')>()
  return {
    ...actual,
    isElectronRenderer: () => mocks.isElectron
  }
})

vi.mock('@talex-touch/utils/transport', () => ({
  useTuffTransport: () => ({
    send: mocks.send
  })
}))

import {
  deserializePersistedCanvasSessionFromStore,
  isPermanentCanvasSessionSaveError,
  loadPersistedCanvasSession,
  savePersistedCanvasSession,
  serializePersistedCanvasSessionForStore,
  type TdsPersistedCanvasSession
} from './canvas-session-client'

const sampleSession: TdsCanvasSessionData = {
  version: 1,
  frames: [],
  notes: [],
  selectedFrameId: null,
  history: { blobs: {}, entries: [], cursor: -1 },
  deletedAutoFrameIds: [],
  antiSlop: true,
  canvasThemePackId: null
}

describe('canvas-session-client', () => {
  beforeEach(() => {
    mocks.isElectron = true
    mocks.send.mockReset()
  })

  it('keeps non-Electron renderers memory-only without calling IPC', async () => {
    mocks.isElectron = false
    await expect(loadPersistedCanvasSession('conv-1')).resolves.toEqual({ status: 'missing' })
    await expect(savePersistedCanvasSession('conv-1', sampleSession)).resolves.toEqual({
      ok: false,
      error: 'CANVAS_SESSION_NON_ELECTRON',
      permanent: true
    })
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('distinguishes loaded, missing, and error outcomes in loadPersistedCanvasSession', async () => {
    mocks.send.mockResolvedValueOnce({ ok: true, session: sampleSession })
    await expect(loadPersistedCanvasSession('conv-1')).resolves.toEqual({
      status: 'loaded',
      session: sampleSession
    })

    mocks.send.mockResolvedValueOnce({ ok: true, session: null })
    await expect(loadPersistedCanvasSession('conv-1')).resolves.toEqual({ status: 'missing' })

    mocks.send.mockResolvedValueOnce({
      ok: true,
      session: null,
      error: 'CANVAS_SESSION_CORRUPT_OVERSIZED'
    })
    await expect(loadPersistedCanvasSession('conv-1')).resolves.toEqual({
      status: 'error',
      error: 'CANVAS_SESSION_CORRUPT_OVERSIZED'
    })

    mocks.send.mockResolvedValueOnce({ ok: false, session: null, error: 'DB_BUSY' })
    await expect(loadPersistedCanvasSession('conv-1')).resolves.toEqual({
      status: 'error',
      error: 'DB_BUSY'
    })

    mocks.send.mockRejectedValueOnce(new Error('IPC_DISCONNECTED'))
    await expect(loadPersistedCanvasSession('conv-1')).resolves.toEqual({
      status: 'error',
      error: 'IPC_DISCONNECTED'
    })

    await expect(loadPersistedCanvasSession('   ')).resolves.toEqual({
      status: 'error',
      error: 'INVALID_CONVERSATION_ID'
    })
  })

  it('distinguishes permanent limit errors from transient failures in savePersistedCanvasSession', async () => {
    expect(isPermanentCanvasSessionSaveError('CANVAS_SESSION_TOO_LARGE:5000000>4194304')).toBe(true)
    expect(isPermanentCanvasSessionSaveError('CANVAS_FRAME_SOURCE_TOO_LARGE:600000>524288')).toBe(
      true
    )
    expect(isPermanentCanvasSessionSaveError('CANVAS_HISTORY_BLOB_TOO_LARGE:600000>524288')).toBe(
      true
    )
    expect(isPermanentCanvasSessionSaveError('CANVAS_SESSION_FRAME_LIMIT')).toBe(true)
    expect(isPermanentCanvasSessionSaveError('CANVAS_SESSION_CONVERSATION_DELETED')).toBe(true)
    expect(isPermanentCanvasSessionSaveError('INVALID_CONVERSATION_ID')).toBe(true)
    expect(isPermanentCanvasSessionSaveError('IPC_TIMEOUT')).toBe(false)

    mocks.send.mockResolvedValueOnce({ ok: true, bytes: 128 })
    await expect(savePersistedCanvasSession('conv-1', sampleSession)).resolves.toEqual({ ok: true })

    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: 'CANVAS_SESSION_TOO_LARGE:5000000>4194304'
    })
    await expect(savePersistedCanvasSession('conv-1', sampleSession)).resolves.toEqual({
      ok: false,
      error: 'CANVAS_SESSION_TOO_LARGE:5000000>4194304',
      permanent: true
    })

    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: 'CANVAS_FRAME_SOURCE_TOO_LARGE:600000>524288'
    })
    await expect(savePersistedCanvasSession('conv-1', sampleSession)).resolves.toEqual({
      ok: false,
      error: 'CANVAS_FRAME_SOURCE_TOO_LARGE:600000>524288',
      permanent: true
    })

    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: 'CANVAS_HISTORY_BLOB_TOO_LARGE:600000>524288'
    })
    await expect(savePersistedCanvasSession('conv-1', sampleSession)).resolves.toEqual({
      ok: false,
      error: 'CANVAS_HISTORY_BLOB_TOO_LARGE:600000>524288',
      permanent: true
    })

    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: 'CANVAS_SESSION_CONVERSATION_DELETED'
    })
    await expect(savePersistedCanvasSession('conv-1', sampleSession)).resolves.toEqual({
      ok: false,
      error: 'CANVAS_SESSION_CONVERSATION_DELETED',
      permanent: true
    })

    mocks.send.mockResolvedValueOnce({
      ok: false,
      error: 'CANVAS_SESSION_FRAME_LIMIT:65>64'
    })
    await expect(savePersistedCanvasSession('conv-1', sampleSession)).resolves.toEqual({
      ok: false,
      error: 'CANVAS_SESSION_FRAME_LIMIT:65>64',
      permanent: true
    })

    mocks.send.mockRejectedValueOnce(new Error('IPC_TIMEOUT'))
    await expect(savePersistedCanvasSession('conv-1', sampleSession)).resolves.toEqual({
      ok: false,
      error: 'IPC_TIMEOUT',
      permanent: false
    })

    await expect(savePersistedCanvasSession('   ', sampleSession)).resolves.toEqual({
      ok: false,
      error: 'INVALID_CONVERSATION_ID',
      permanent: true
    })
  })

  it('round-trips deferredNotes transparently through wire TdsCanvasSessionData without extra top-level keys', async () => {
    const richSession: TdsPersistedCanvasSession = {
      ...sampleSession,
      frames: [
        {
          id: 'frame-1',
          title: 'Hero Board',
          kind: 'html',
          source: '<html><body><button id="cta">Go</button></body></html>',
          deviceId: 'iphone-17-pro',
          showShell: true,
          x: 0,
          y: 0
        }
      ],
      notes: [
        {
          id: 'pin-1',
          frameId: 'frame-1',
          xRatio: 0.3,
          yRatio: 0.4,
          text: 'Check alignment',
          resolved: false,
          createdAt: 1700000000001
        }
      ],
      deferredNotes: [
        {
          id: 'def-roundtrip-1',
          artboardId: 'frame-1',
          selector: '#cta',
          tagName: 'button',
          textSnippet: 'Go',
          rect: { x: 20, y: 300, width: 140, height: 44 },
          prompt: 'Make button full width with refraction border',
          createdAt: 1700000000002
        }
      ]
    }

    let storedWirePayload: TdsCanvasSessionData | null = null
    mocks.send.mockImplementationOnce(async (_event, req: { session: TdsCanvasSessionData }) => {
      // Simulate strict main-process sanitizer keeping only known TdsCanvasSessionData & Note fields
      expect('deferredNotes' in req.session).toBe(false)
      storedWirePayload = {
        version: 1,
        frames: req.session.frames.map((f) => ({ ...f })),
        notes: req.session.notes.map((n) => ({
          id: n.id,
          frameId: n.frameId,
          xRatio: n.xRatio,
          yRatio: n.yRatio,
          text: n.text.slice(0, 8192),
          resolved: Boolean(n.resolved),
          createdAt: n.createdAt
        })),
        selectedFrameId: req.session.selectedFrameId,
        history: req.session.history,
        deletedAutoFrameIds: [...req.session.deletedAutoFrameIds],
        antiSlop: req.session.antiSlop,
        canvasThemePackId: req.session.canvasThemePackId
      }
      return { ok: true, bytes: 512 }
    })

    const saved = await savePersistedCanvasSession('conv-deferred-rt', richSession)
    expect(saved).toEqual({ ok: true })
    expect(storedWirePayload).not.toBeNull()
    expect(storedWirePayload!.notes).toHaveLength(2)

    mocks.send.mockResolvedValueOnce({ ok: true, session: storedWirePayload })
    const loaded = await loadPersistedCanvasSession('conv-deferred-rt')
    expect(loaded.status).toBe('loaded')
    if (loaded.status === 'loaded') {
      expect(loaded.session.notes).toEqual(richSession.notes)
      expect(loaded.session.deferredNotes).toEqual(richSession.deferredNotes)
    }

    // Direct codec helpers preserve legacy sessions without deferredNotes cleanly
    const wireLegacy = serializePersistedCanvasSessionForStore(sampleSession)
    expect(deserializePersistedCanvasSessionFromStore(wireLegacy)).toEqual(sampleSession)
  })

  it('rejects saving when pin + deferred notes exceed MAX_CANVAS_NOTES or encoded note exceeds 8 KiB', async () => {
    const manyPins = Array.from({ length: 200 }, (_, idx) => ({
      id: `pin-${idx}`,
      frameId: 'frame-1',
      xRatio: 0.1,
      yRatio: 0.1,
      text: `Pin ${idx}`,
      resolved: false,
      createdAt: 1000 + idx
    }))
    const overflowSession: TdsPersistedCanvasSession = {
      ...sampleSession,
      notes: manyPins,
      deferredNotes: [
        {
          id: 'def-overflow',
          artboardId: 'frame-1',
          selector: '#cta',
          tagName: 'button',
          textSnippet: 'Go',
          rect: { x: 0, y: 0, width: 40, height: 20 },
          prompt: 'Make larger',
          createdAt: 2000
        }
      ]
    }
    const overflowRes = await savePersistedCanvasSession('conv-overflow', overflowSession)
    expect(overflowRes.ok).toBe(false)
    expect(overflowRes.permanent).toBe(true)
    expect(overflowRes.error).toContain('CANVAS_SESSION_NOTE_LIMIT')
    expect(mocks.send).not.toHaveBeenCalled()

    // Escaped control chars expanding past 8192 JSON chars must fail closed instead of silently truncating
    const bloatedSession: TdsPersistedCanvasSession = {
      ...sampleSession,
      deferredNotes: [
        {
          id: 'def-bloated',
          artboardId: 'frame-1',
          selector: '#cta',
          tagName: 'button',
          textSnippet: 'Go',
          rect: { x: 0, y: 0, width: 40, height: 20 },
          prompt: '\u0001'.repeat(1600),
          createdAt: 2000
        }
      ]
    }
    const bloatedRes = await savePersistedCanvasSession('conv-bloated', bloatedSession)
    expect(bloatedRes.ok).toBe(false)
    expect(bloatedRes.permanent).toBe(true)
    expect(bloatedRes.error).toContain('CANVAS_DEFERRED_NOTE_TOO_LARGE')
    expect(mocks.send).not.toHaveBeenCalled()
  })
})
