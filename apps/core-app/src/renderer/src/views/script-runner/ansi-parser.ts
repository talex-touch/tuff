export interface AnsiStyleState {
  fg?: string
  bg?: string
  bold?: boolean
  dim?: boolean
  italic?: boolean
  underline?: boolean
}

export interface AnsiSegment extends AnsiStyleState {
  readonly text: string
}

const STANDARD_COLORS: readonly string[] = [
  '#1e293b', // 0 black
  '#f87171', // 1 red
  '#4ade80', // 2 green
  '#facc15', // 3 yellow
  '#60a5fa', // 4 blue
  '#c084fc', // 5 magenta
  '#22d3ee', // 6 cyan
  '#e2e8f0' // 7 white
]

const BRIGHT_COLORS: readonly string[] = [
  '#64748b', // 8 bright black
  '#fca5a5', // 9 bright red
  '#86efac', // 10 bright green
  '#fde047', // 11 bright yellow
  '#93c5fd', // 12 bright blue
  '#d8b4fe', // 13 bright magenta
  '#67e8f9', // 14 bright cyan
  '#ffffff' // 15 bright white
]

// Matches ANSI CSI sequences (`ESC [ ... final`) and OSC sequences (`ESC ] ... BEL/ST`).
const ANSI_CONTROL_RE =
  // eslint-disable-next-line no-control-regex
  /\x1b\[([0-9;?]*)([A-Za-z])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g

function resolve256Color(index: number): string | undefined {
  if (!Number.isInteger(index) || index < 0 || index > 255) return undefined
  if (index < 8) return STANDARD_COLORS[index]
  if (index < 16) return BRIGHT_COLORS[index - 8]
  if (index < 232) {
    const cube = index - 16
    const r = Math.floor(cube / 36)
    const g = Math.floor((cube % 36) / 6)
    const b = cube % 6
    const scale = [0, 95, 135, 175, 215, 255]
    return `rgb(${scale[r]}, ${scale[g]}, ${scale[b]})`
  }
  const gray = 8 + (index - 232) * 10
  return `rgb(${gray}, ${gray}, ${gray})`
}

function clampByte(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(255, Math.max(0, Math.round(value)))
}

function applySgrCodes(state: AnsiStyleState, rawParams: string): AnsiStyleState {
  const next: AnsiStyleState = { ...state }
  const codes =
    rawParams === '' ? [0] : rawParams.split(';').map((part) => Number.parseInt(part || '0', 10))

  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i]!
    if (!Number.isFinite(code) || code === 0) {
      delete next.fg
      delete next.bg
      delete next.bold
      delete next.dim
      delete next.italic
      delete next.underline
    } else if (code === 1) {
      next.bold = true
    } else if (code === 2) {
      next.dim = true
    } else if (code === 3) {
      next.italic = true
    } else if (code === 4) {
      next.underline = true
    } else if (code === 22) {
      delete next.bold
      delete next.dim
    } else if (code === 23) {
      delete next.italic
    } else if (code === 24) {
      delete next.underline
    } else if (code >= 30 && code <= 37) {
      next.fg = STANDARD_COLORS[code - 30]
    } else if (code === 39) {
      delete next.fg
    } else if (code >= 40 && code <= 47) {
      next.bg = STANDARD_COLORS[code - 40]
    } else if (code === 49) {
      delete next.bg
    } else if (code >= 90 && code <= 97) {
      next.fg = BRIGHT_COLORS[code - 90]
    } else if (code >= 100 && code <= 107) {
      next.bg = BRIGHT_COLORS[code - 100]
    } else if (code === 38 || code === 48) {
      const target = code === 38 ? 'fg' : 'bg'
      const mode = codes[i + 1]
      if (mode === 5 && i + 2 < codes.length) {
        const resolved = resolve256Color(codes[i + 2]!)
        if (resolved) next[target] = resolved
        i += 2
      } else if (mode === 2 && i + 4 < codes.length) {
        const r = clampByte(codes[i + 2]!)
        const g = clampByte(codes[i + 3]!)
        const b = clampByte(codes[i + 4]!)
        next[target] = `rgb(${r}, ${g}, ${b})`
        i += 4
      }
    }
  }

  return next
}

/**
 * Escapes HTML special characters safely for plain-text export or assertions.
 * Note: `ScriptRunnerView.vue` renders segments exclusively through Vue text interpolation (`{{ seg.text }}`)
 * with zero `v-html` usage.
 */
export function escapeHtml(value: string): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * Strips all ANSI escape sequences to produce clean plain text (e.g. for Copy Output).
 */
export function stripAnsi(input: string): string {
  ANSI_CONTROL_RE.lastIndex = 0
  return String(input ?? '').replace(ANSI_CONTROL_RE, '')
}

/**
 * Parses ANSI-colored terminal text into safe typed style segments.
 */
export function parseAnsiSegments(
  input: string,
  initialState: AnsiStyleState = {}
): { segments: AnsiSegment[]; endState: AnsiStyleState } {
  const source = String(input ?? '')
  const segments: AnsiSegment[] = []
  let state: AnsiStyleState = { ...initialState }
  let cursor = 0
  ANSI_CONTROL_RE.lastIndex = 0

  for (const match of source.matchAll(ANSI_CONTROL_RE)) {
    const start = match.index ?? 0
    if (start > cursor) {
      segments.push({
        ...state,
        text: source.slice(cursor, start)
      })
    }

    const params = match[1]
    const finalChar = match[2]
    if (finalChar === 'm' && params !== undefined && !params.includes('?')) {
      state = applySgrCodes(state, params)
    }

    cursor = start + match[0].length
  }

  if (cursor < source.length) {
    segments.push({
      ...state,
      text: source.slice(cursor)
    })
  }

  return { segments, endState: state }
}

export function formatElapsedDuration(elapsedMs: number): string {
  const safeMs = Math.max(0, Math.floor(elapsedMs))
  if (safeMs < 1_000) return `${safeMs}ms`
  const seconds = safeMs / 1_000
  if (seconds < 60) return `${seconds.toFixed(1)}s`
  const mins = Math.floor(seconds / 60)
  const rem = Math.floor(seconds % 60)
  return `${mins}m ${String(rem).padStart(2, '0')}s`
}
