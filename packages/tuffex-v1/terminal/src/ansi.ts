export type TxV1AnsiColor
  = | 'black'
    | 'red'
    | 'green'
    | 'yellow'
    | 'blue'
    | 'magenta'
    | 'cyan'
    | 'white'
    | 'bright-black'
    | 'bright-red'
    | 'bright-green'
    | 'bright-yellow'
    | 'bright-blue'
    | 'bright-magenta'
    | 'bright-cyan'
    | 'bright-white'

export interface TxV1AnsiSpan {
  readonly text: string
  readonly fg?: TxV1AnsiColor
  readonly bg?: TxV1AnsiColor
  readonly bold: boolean
  readonly dim: boolean
  readonly italic: boolean
  readonly underline: boolean
  readonly inverse: boolean
}

interface MutableAnsiState {
  fg?: TxV1AnsiColor
  bg?: TxV1AnsiColor
  bold: boolean
  dim: boolean
  italic: boolean
  underline: boolean
  inverse: boolean
}

const STANDARD_COLORS: readonly TxV1AnsiColor[] = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
]

const BRIGHT_COLORS: readonly TxV1AnsiColor[] = [
  'bright-black',
  'bright-red',
  'bright-green',
  'bright-yellow',
  'bright-blue',
  'bright-magenta',
  'bright-cyan',
  'bright-white',
]

const ESC = 0x1B
const BEL = 0x07
const CSI_BRACKET = 0x5B
const OSC_BRACKET = 0x5D
const BACKSLASH = 0x5C
const SGR_FINAL = 0x6D

function createDefaultState(): MutableAnsiState {
  return {
    fg: undefined,
    bg: undefined,
    bold: false,
    dim: false,
    italic: false,
    underline: false,
    inverse: false,
  }
}

function resetState(state: MutableAnsiState): void {
  state.fg = undefined
  state.bg = undefined
  state.bold = false
  state.dim = false
  state.italic = false
  state.underline = false
  state.inverse = false
}

function sameStyle(a: TxV1AnsiSpan, b: MutableAnsiState): boolean {
  return a.fg === b.fg
    && a.bg === b.bg
    && a.bold === b.bold
    && a.dim === b.dim
    && a.italic === b.italic
    && a.underline === b.underline
    && a.inverse === b.inverse
}

function mapIndexed16Color(index: number): TxV1AnsiColor | undefined {
  if (index >= 0 && index <= 7)
    return STANDARD_COLORS[index]
  if (index >= 8 && index <= 15)
    return BRIGHT_COLORS[index - 8]
  return undefined
}

function applySgrCodes(state: MutableAnsiState, rawParams: string): void {
  const parts = rawParams.length === 0 ? ['0'] : rawParams.split(';')
  let idx = 0

  while (idx < parts.length) {
    const rawPart = parts[idx] ?? '0'
    const code = rawPart === '' ? 0 : Number.parseInt(rawPart, 10)
    idx += 1

    if (!Number.isFinite(code))
      continue

    if (code === 0) {
      resetState(state)
    }
    else if (code === 1) {
      state.bold = true
    }
    else if (code === 2) {
      state.dim = true
    }
    else if (code === 3) {
      state.italic = true
    }
    else if (code === 4) {
      state.underline = true
    }
    else if (code === 7) {
      state.inverse = true
    }
    else if (code === 22) {
      state.bold = false
      state.dim = false
    }
    else if (code === 23) {
      state.italic = false
    }
    else if (code === 24) {
      state.underline = false
    }
    else if (code === 27) {
      state.inverse = false
    }
    else if (code >= 30 && code <= 37) {
      state.fg = STANDARD_COLORS[code - 30]
    }
    else if (code === 39) {
      state.fg = undefined
    }
    else if (code >= 40 && code <= 47) {
      state.bg = STANDARD_COLORS[code - 40]
    }
    else if (code === 49) {
      state.bg = undefined
    }
    else if (code >= 90 && code <= 97) {
      state.fg = BRIGHT_COLORS[code - 90]
    }
    else if (code >= 100 && code <= 107) {
      state.bg = BRIGHT_COLORS[code - 100]
    }
    else if (code === 38 || code === 48) {
      // Extended 256-color (5;n) or truecolor (2;r;g;b): consume safely
      const mode = Number.parseInt(parts[idx] ?? '', 10)
      if (mode === 5) {
        const colorIndex = Number.parseInt(parts[idx + 1] ?? '', 10)
        const mapped = mapIndexed16Color(colorIndex)
        if (mapped) {
          if (code === 38)
            state.fg = mapped
          else
            state.bg = mapped
        }
        idx += 2
      }
      else if (mode === 2) {
        idx += 4
      }
    }
  }
}

function flushBuffer(spans: TxV1AnsiSpan[], buffer: string, state: MutableAnsiState): void {
  if (buffer.length === 0)
    return

  const previous = spans[spans.length - 1]
  if (previous && sameStyle(previous, state)) {
    spans[spans.length - 1] = {
      ...previous,
      text: previous.text + buffer,
    }
    return
  }

  spans.push({
    text: buffer,
    ...(state.fg ? { fg: state.fg } : {}),
    ...(state.bg ? { bg: state.bg } : {}),
    bold: state.bold,
    dim: state.dim,
    italic: state.italic,
    underline: state.underline,
    inverse: state.inverse,
  })
}

export function parseAnsiLine(raw: string): readonly TxV1AnsiSpan[] {
  const spans: TxV1AnsiSpan[] = []
  const state = createDefaultState()
  let buffer = ''
  let i = 0

  while (i < raw.length) {
    const code = raw.charCodeAt(i)

    if (code === ESC) {
      const next = raw.charCodeAt(i + 1)

      if (next === CSI_BRACKET) {
        let j = i + 2
        while (j < raw.length) {
          const ch = raw.charCodeAt(j)
          if (ch >= 0x40 && ch <= 0x7E)
            break
          j += 1
        }

        if (j < raw.length) {
          const finalByte = raw.charCodeAt(j)
          if (finalByte === SGR_FINAL) {
            flushBuffer(spans, buffer, state)
            buffer = ''
            applySgrCodes(state, raw.slice(i + 2, j))
          }
          i = j + 1
          continue
        }

        i += 2
        continue
      }

      if (next === OSC_BRACKET) {
        // Strip OSC sequences (e.g. OSC 8 hyperlinks, OSC 52 clipboard)
        let j = i + 2
        while (j < raw.length) {
          const ch = raw.charCodeAt(j)
          if (ch === BEL) {
            j += 1
            break
          }
          if (ch === ESC && raw.charCodeAt(j + 1) === BACKSLASH) {
            j += 2
            break
          }
          j += 1
        }
        i = j
        continue
      }

      i += Number.isNaN(next) ? 1 : 2
      continue
    }

    // Ignore raw CR and other non-tab control characters below 0x20
    if (code < 0x20 && code !== 0x09) {
      i += 1
      continue
    }

    buffer += raw[i] ?? ''
    i += 1
  }

  flushBuffer(spans, buffer, state)
  return spans
}

export function stripAnsi(raw: string): string {
  return parseAnsiLine(raw).map(span => span.text).join('')
}
