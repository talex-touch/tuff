import {
  getDevicePresetById,
  isResponsivePreset,
  resolveDeviceDimensions
} from '../preview/tds-devices'
import {
  MAX_INSPECT_SELECTOR_LENGTH,
  MAX_INSPECT_TAG_LENGTH,
  MAX_INSPECT_TEXT_SNIPPET_LENGTH,
  sanitizeElementRect
} from './element-selection'
import type {
  TdsCanvasAskElementPayload,
  TdsCanvasDeferredNote,
  TdsCanvasFlushDeferredNotesPayload,
  TdsCanvasFrame,
  TdsCanvasNote,
  TdsCanvasRect,
  TdsCanvasSelectedElement
} from './types'

export const DEFERRED_NOTE_ID_PREFIX = 'tds-deferred:'
export const DEFERRED_NOTE_TEXT_PREFIX = '__TDS_DEFERRED_V1__:'
export const MAX_DEFERRED_NOTES = 64
export const MAX_DEFERRED_PROMPT_LENGTH = 2000
/** Mirrors main-process `MAX_CANVAS_NOTES` so deferred notes are never silently truncated. */
export const MAX_STORED_CANVAS_NOTES = 200
/** Mirrors main-process `MAX_CANVAS_NOTE_TEXT_LENGTH` (8 KiB chars) after JSON encoding. */
export const MAX_ENCODED_DEFERRED_NOTE_TEXT_LENGTH = 8 * 1024

const SAFE_TAG_RE = /^[a-z][a-z0-9:_-]{0,63}$/i

let deferredNoteSeq = 0

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stripControlChars(value: string): string {
  let out = ''
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    out += code <= 0x1f || code === 0x7f ? ' ' : value[i]!
  }
  return out
}

function clampText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string') return ''
  return stripControlChars(value).trim().slice(0, maxLength)
}

function clampPrompt(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, MAX_DEFERRED_PROMPT_LENGTH)
}

export interface CreateDeferredNoteInput {
  id?: string
  artboardId: string
  selector: string
  tagName: string
  textSnippet: string
  rect: TdsCanvasRect
  prompt: string
  createdAt?: number
}

export function createDeferredNote(input: CreateDeferredNoteInput): TdsCanvasDeferredNote {
  deferredNoteSeq += 1
  const createdAt =
    typeof input.createdAt === 'number' && Number.isFinite(input.createdAt)
      ? input.createdAt
      : Date.now()
  const rawId = input.id?.trim()
  const id = rawId
    ? rawId.slice(0, 128)
    : `deferred-${createdAt.toString(36)}-${deferredNoteSeq.toString(36)}`
  const rect = sanitizeElementRect(input.rect) ?? { x: 0, y: 0, width: 0, height: 0 }
  const cleanTag = clampText(input.tagName, MAX_INSPECT_TAG_LENGTH).toLowerCase()
  const tagName = SAFE_TAG_RE.test(cleanTag) ? cleanTag : 'element'

  return {
    id,
    artboardId: clampText(input.artboardId, 200),
    selector: clampText(input.selector, MAX_INSPECT_SELECTOR_LENGTH) || tagName,
    tagName,
    textSnippet: clampText(input.textSnippet, MAX_INSPECT_TEXT_SNIPPET_LENGTH).replace(/\s+/g, ' '),
    rect,
    prompt: clampPrompt(input.prompt),
    createdAt
  }
}

export function sanitizeDeferredNote(raw: unknown): TdsCanvasDeferredNote | null {
  if (!isPlainRecord(raw)) return null
  const id = clampText(raw.id, 128)
  const artboardId = clampText(raw.artboardId, 200)
  const selector = clampText(raw.selector, MAX_INSPECT_SELECTOR_LENGTH)
  const prompt = clampPrompt(raw.prompt)
  const rect = sanitizeElementRect(raw.rect)
  if (!id || !artboardId || !selector || !prompt || !rect) return null

  const rawTag = clampText(raw.tagName, MAX_INSPECT_TAG_LENGTH).toLowerCase()
  const tagName = SAFE_TAG_RE.test(rawTag) ? rawTag : 'element'
  const textSnippet = clampText(raw.textSnippet, MAX_INSPECT_TEXT_SNIPPET_LENGTH).replace(
    /\s+/g,
    ' '
  )
  const createdAt =
    typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt) ? raw.createdAt : 0

  return {
    id,
    artboardId,
    selector,
    tagName,
    textSnippet,
    rect,
    prompt,
    createdAt
  }
}

export type ElementAskResolution =
  | {
      mode: 'ask'
      payload: TdsCanvasAskElementPayload
    }
  | {
      mode: 'defer'
      note: TdsCanvasDeferredNote
    }

/**
 * Dual-mode state machine deciding whether an element edit instruction should be dispatched
 * immediately (`!agentBusy && !forceQueue`) or queued as a persisted deferred note
 * (`agentBusy || forceQueue`).
 */
export function resolveElementAskAction(input: {
  selection: TdsCanvasSelectedElement
  prompt: string
  agentBusy: boolean
  forceQueue?: boolean
  worldRect?: TdsCanvasRect
  id?: string
  createdAt?: number
}): ElementAskResolution | null {
  const cleanPrompt = clampPrompt(input.prompt)
  if (!cleanPrompt) return null

  if (input.agentBusy || input.forceQueue) {
    return {
      mode: 'defer',
      note: createDeferredNote({
        id: input.id,
        artboardId: input.selection.artboardId,
        selector: input.selection.selector,
        tagName: input.selection.tagName,
        textSnippet: input.selection.textSnippet,
        rect: input.selection.rect,
        prompt: cleanPrompt,
        createdAt: input.createdAt
      })
    }
  }

  return {
    mode: 'ask',
    payload: {
      artboardId: input.selection.artboardId,
      selector: input.selection.selector,
      tagName: input.selection.tagName,
      textSnippet: input.selection.textSnippet,
      rect: { ...input.selection.rect },
      ...(input.worldRect ? { worldRect: { ...input.worldRect } } : {}),
      prompt: cleanPrompt
    }
  }
}

export function enqueueDeferredNote(
  queue: readonly TdsCanvasDeferredNote[],
  note: TdsCanvasDeferredNote,
  maxNotes = MAX_DEFERRED_NOTES
): TdsCanvasDeferredNote[] {
  const cleanMax = Math.max(1, Math.floor(maxNotes))
  const withoutDup = queue.filter((item) => item.id !== note.id)
  const next = [...withoutDup, { ...note, rect: { ...note.rect } }]
  return next.length > cleanMax ? next.slice(next.length - cleanMax) : next
}

export function removeDeferredNote(
  queue: readonly TdsCanvasDeferredNote[],
  noteId: string
): TdsCanvasDeferredNote[] {
  return queue.filter((item) => item.id !== noteId)
}

export function removeDeferredNotesByIds(
  queue: readonly TdsCanvasDeferredNote[],
  noteIds: ReadonlySet<string> | readonly string[]
): TdsCanvasDeferredNote[] {
  const idSet = noteIds instanceof Set ? noteIds : new Set(noteIds)
  return queue.filter((item) => !idSet.has(item.id))
}

export function removeDeferredNotesForArtboard(
  queue: readonly TdsCanvasDeferredNote[],
  artboardId: string
): TdsCanvasDeferredNote[] {
  return queue.filter((item) => item.artboardId !== artboardId)
}

export function getDeferredNotesForArtboard(
  queue: readonly TdsCanvasDeferredNote[],
  artboardId: string
): TdsCanvasDeferredNote[] {
  return queue.filter((item) => item.artboardId === artboardId)
}

/**
 * Formats queued element-level deferred notes into a concise structured AI batch prompt.
 */
export function formatDeferredNotesForAiPrompt(
  notes: readonly TdsCanvasDeferredNote[],
  frames: readonly TdsCanvasFrame[]
): TdsCanvasFlushDeferredNotesPayload {
  const frameById = new Map<string, TdsCanvasFrame>(frames.map((frame) => [frame.id, frame]))
  const activeNotes = notes.filter((note) => note.prompt.trim().length > 0)
  if (activeNotes.length === 0) {
    return { prompt: '', noteIds: [], notes: [] }
  }

  const lines: string[] = [
    'Please update the design canvas elements based on these queued element notes:',
    ''
  ]
  const noteIds: string[] = []

  activeNotes.forEach((note, index) => {
    noteIds.push(note.id)
    const frame = frameById.get(note.artboardId)
    const x = Math.round(note.rect.x)
    const y = Math.round(note.rect.y)
    const w = Math.round(note.rect.width)
    const h = Math.round(note.rect.height)
    const snippetPart = note.textSnippet.trim() ? ` "${note.textSnippet.trim()}"` : ''

    if (frame) {
      const preset = getDevicePresetById(frame.deviceId)
      const dims = isResponsivePreset(preset)
        ? { width: frame.width ?? 1024, height: frame.height ?? 720 }
        : resolveDeviceDimensions(preset, frame.orientation ?? 'portrait')
      const deviceName = isResponsivePreset(preset) ? 'Responsive' : preset.name
      lines.push(
        `${index + 1}. [${frame.title} — ${deviceName} ${dims.width}×${dims.height} | <${note.tagName}> \`${note.selector}\` @ (${x}px, ${y}px, ${w}×${h}px)${snippetPart}] ${note.prompt.trim()}`
      )
    } else {
      lines.push(
        `${index + 1}. [Artboard ${note.artboardId} | <${note.tagName}> \`${note.selector}\` @ (${x}px, ${y}px, ${w}×${h}px)${snippetPart}] ${note.prompt.trim()}`
      )
    }
  })

  return {
    prompt: lines.join('\n'),
    noteIds,
    notes: activeNotes.map((item) => ({ ...item, rect: { ...item.rect } }))
  }
}

export interface ConsumeDeferredNotesResult {
  consumed: boolean
  reason?: 'empty' | 'agent-busy'
  payload: TdsCanvasFlushDeferredNotesPayload
  remaining: TdsCanvasDeferredNote[]
}

/**
 * Programmatic helper to consume queued deferred notes when the agent becomes idle.
 * Refuses to consume while `agentBusy` is true so instructions are never lost.
 */
export function consumeDeferredNotes(
  queue: readonly TdsCanvasDeferredNote[],
  frames: readonly TdsCanvasFrame[],
  options: { agentBusy?: boolean; artboardId?: string } = {}
): ConsumeDeferredNotesResult {
  if (options.agentBusy) {
    return {
      consumed: false,
      reason: 'agent-busy',
      payload: { prompt: '', noteIds: [], notes: [] },
      remaining: queue.map((item) => ({ ...item, rect: { ...item.rect } }))
    }
  }

  const targetNotes = options.artboardId
    ? queue.filter((item) => item.artboardId === options.artboardId)
    : queue

  const payload = formatDeferredNotesForAiPrompt(targetNotes, frames)
  if (payload.noteIds.length === 0) {
    return {
      consumed: false,
      reason: 'empty',
      payload,
      remaining: queue.map((item) => ({ ...item, rect: { ...item.rect } }))
    }
  }

  const consumedIds = new Set(payload.noteIds)
  return {
    consumed: true,
    payload,
    remaining: queue
      .filter((item) => !consumedIds.has(item.id))
      .map((item) => ({ ...item, rect: { ...item.rect } }))
  }
}

// ── Encrypted Session Persistence Codec (zero DB migration) ──────────────────────────
// Stores `TdsCanvasDeferredNote` records transparently inside `TdsCanvasSessionData.notes`
// so they pass main-process schema sanitization and AES-256-GCM SQLite encryption cleanly.

export function isEncodedDeferredSessionNote(note: Pick<TdsCanvasNote, 'id' | 'text'>): boolean {
  return (
    typeof note.id === 'string' &&
    note.id.startsWith(DEFERRED_NOTE_ID_PREFIX) &&
    typeof note.text === 'string' &&
    note.text.startsWith(DEFERRED_NOTE_TEXT_PREFIX)
  )
}

export function encodeDeferredNoteAsSessionNote(
  note: TdsCanvasDeferredNote,
  framesById?: ReadonlyMap<string, TdsCanvasFrame>
): TdsCanvasNote {
  const frame = framesById?.get(note.artboardId)
  let xRatio = 0.5
  let yRatio = 0.5
  if (frame) {
    const preset = getDevicePresetById(frame.deviceId)
    const dims = isResponsivePreset(preset)
      ? { width: frame.width ?? 1024, height: frame.height ?? 720 }
      : resolveDeviceDimensions(preset, frame.orientation ?? 'portrait')
    if (dims.width > 0 && dims.height > 0) {
      xRatio = Math.max(0, Math.min(1, (note.rect.x + note.rect.width / 2) / dims.width))
      yRatio = Math.max(0, Math.min(1, (note.rect.y + note.rect.height / 2) / dims.height))
    }
  }

  const payload = {
    v: 1,
    id: note.id,
    artboardId: note.artboardId,
    selector: note.selector,
    tagName: note.tagName,
    textSnippet: note.textSnippet,
    rect: {
      x: note.rect.x,
      y: note.rect.y,
      width: note.rect.width,
      height: note.rect.height
    },
    prompt: note.prompt,
    createdAt: note.createdAt
  }

  const encodedText = `${DEFERRED_NOTE_TEXT_PREFIX}${JSON.stringify(payload)}`
  if (encodedText.length > MAX_ENCODED_DEFERRED_NOTE_TEXT_LENGTH) {
    throw new Error(
      `CANVAS_DEFERRED_NOTE_TOO_LARGE:${encodedText.length}>${MAX_ENCODED_DEFERRED_NOTE_TEXT_LENGTH}`
    )
  }

  return {
    id: `${DEFERRED_NOTE_ID_PREFIX}${note.id}`.slice(0, 256),
    frameId: note.artboardId.slice(0, 256),
    xRatio: Math.round(xRatio * 1000) / 1000,
    yRatio: Math.round(yRatio * 1000) / 1000,
    text: encodedText,
    resolved: false,
    createdAt: note.createdAt
  }
}

export function decodeDeferredNoteFromSessionNote(
  note: TdsCanvasNote
): TdsCanvasDeferredNote | null {
  if (!isEncodedDeferredSessionNote(note)) return null
  const jsonPart = note.text.slice(DEFERRED_NOTE_TEXT_PREFIX.length)
  try {
    const parsed: unknown = JSON.parse(jsonPart)
    if (!isPlainRecord(parsed) || parsed.v !== 1) return null
    return sanitizeDeferredNote(parsed)
  } catch {
    return null
  }
}

export function partitionSessionNotes(rawNotes: readonly TdsCanvasNote[]): {
  pinNotes: TdsCanvasNote[]
  deferredNotes: TdsCanvasDeferredNote[]
} {
  const pinNotes: TdsCanvasNote[] = []
  const deferredNotes: TdsCanvasDeferredNote[] = []
  const seenDeferredIds = new Set<string>()

  for (const note of rawNotes) {
    if (
      typeof note.id === 'string' &&
      note.id.startsWith(DEFERRED_NOTE_ID_PREFIX) &&
      typeof note.text === 'string' &&
      note.text.startsWith(DEFERRED_NOTE_TEXT_PREFIX)
    ) {
      const decoded = decodeDeferredNoteFromSessionNote(note)
      if (decoded && !seenDeferredIds.has(decoded.id)) {
        seenDeferredIds.add(decoded.id)
        deferredNotes.push(decoded)
      }
      continue
    }
    pinNotes.push(note)
  }

  return { pinNotes, deferredNotes }
}

export function packSessionNotesWithDeferred(
  pinNotes: readonly TdsCanvasNote[],
  deferredNotes: readonly TdsCanvasDeferredNote[],
  frames?: readonly TdsCanvasFrame[]
): TdsCanvasNote[] {
  const cleanPins = pinNotes.filter((note) => !isEncodedDeferredSessionNote(note))
  if (deferredNotes.length === 0) return cleanPins
  const framesById = frames ? new Map(frames.map((frame) => [frame.id, frame])) : undefined
  const encoded = deferredNotes.map((note) => encodeDeferredNoteAsSessionNote(note, framesById))
  return [...cleanPins, ...encoded]
}
