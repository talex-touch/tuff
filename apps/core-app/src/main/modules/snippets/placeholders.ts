export interface PlaceholderExpandOptions {
  argument?: string
  readClipboard?: () => Promise<string> | string
  now?: () => Date
}

export interface PlaceholderExpandResult {
  readonly text: string
  /** UTF-16 offset where `{cursor}` appeared in the expanded string, or `null` if absent. */
  readonly cursorOffset: number | null
  /** Number of Unicode code points to move left from the end of `text` to land on `{cursor}`. */
  readonly cursorLeftSteps: number
  readonly usedClipboard: boolean
  readonly usedArgument: boolean
}

const CLIPBOARD_TOKEN_RE = /\{\{clipboard\}\}|\{clipboard\}/gi
const ARGUMENT_TOKEN_RE = /\{\{argument(?:[:|]([^}]*))?\}\}|\{argument(?:[:|]([^}]*))?\}/gi
const DATE_TOKEN_RE =
  /\{\{(date|time|datetime)(?::([^}]*))?\}\}|\{(date|time|datetime)(?::([^}]*))?\}/gi
const CURSOR_TOKEN_RE = /\{\{cursor\}\}|\{cursor\}/gi

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatSnippetDate(
  date: Date,
  kind: 'date' | 'time' | 'datetime',
  format?: string
): string {
  const normalizedFormat = format?.trim()
  if (normalizedFormat && normalizedFormat.toUpperCase() === 'ISO') {
    return date.toISOString()
  }

  const pattern =
    normalizedFormat ||
    (kind === 'time' ? 'HH:mm:ss' : kind === 'datetime' ? 'YYYY-MM-DD HH:mm:ss' : 'YYYY-MM-DD')

  const replacements: Record<string, string> = {
    YYYY: String(date.getFullYear()),
    MM: pad2(date.getMonth() + 1),
    DD: pad2(date.getDate()),
    HH: pad2(date.getHours()),
    mm: pad2(date.getMinutes()),
    ss: pad2(date.getSeconds())
  }

  return pattern.replace(/YYYY|MM|DD|HH|mm|ss/g, (token) => replacements[token] ?? token)
}

/**
 * Expands dynamic snippet placeholders (`{argument}`, `{clipboard}`, `{date}`, `{time}`,
 * `{datetime}`, `{cursor}`) safely without interpreting `$` replacement patterns.
 */
export async function expandSnippetPlaceholders(
  template: string,
  options: PlaceholderExpandOptions = {}
): Promise<PlaceholderExpandResult> {
  let output = String(template ?? '')
  let usedClipboard = false
  let usedArgument = false

  if (CLIPBOARD_TOKEN_RE.test(output)) {
    CLIPBOARD_TOKEN_RE.lastIndex = 0
    if (typeof options.readClipboard !== 'function') {
      throw Object.assign(new Error('Clipboard capability is unavailable'), {
        code: 'SNIPPET_CLIPBOARD_UNAVAILABLE'
      })
    }
    const clipboardValue = String((await options.readClipboard()) ?? '')
    usedClipboard = true
    output = output.replace(CLIPBOARD_TOKEN_RE, () => clipboardValue)
  }

  if (ARGUMENT_TOKEN_RE.test(output)) {
    ARGUMENT_TOKEN_RE.lastIndex = 0
    const providedArgument = typeof options.argument === 'string' ? options.argument : ''
    usedArgument = true
    output = output.replace(
      ARGUMENT_TOKEN_RE,
      (_match, doubleDefault: string | undefined, singleDefault: string | undefined) => {
        if (providedArgument.length > 0) return providedArgument
        return (doubleDefault ?? singleDefault ?? '').trim()
      }
    )
  }

  if (DATE_TOKEN_RE.test(output)) {
    DATE_TOKEN_RE.lastIndex = 0
    const nowDate = options.now ? options.now() : new Date()
    output = output.replace(
      DATE_TOKEN_RE,
      (
        _match,
        doubleKind: string | undefined,
        doubleFormat: string | undefined,
        singleKind: string | undefined,
        singleFormat: string | undefined
      ) => {
        const rawKind = (doubleKind ?? singleKind ?? 'date').toLowerCase()
        const kind: 'date' | 'time' | 'datetime' =
          rawKind === 'time' || rawKind === 'datetime' ? rawKind : 'date'
        return formatSnippetDate(nowDate, kind, doubleFormat ?? singleFormat)
      }
    )
  }

  let cursorOffset: number | null = null
  let cursorLeftSteps = 0

  CURSOR_TOKEN_RE.lastIndex = 0
  const firstCursorMatch = CURSOR_TOKEN_RE.exec(output)
  if (firstCursorMatch) {
    cursorOffset = firstCursorMatch.index
    output = output.replace(CURSOR_TOKEN_RE, () => '')
    const clampedOffset = Math.min(cursorOffset, output.length)
    cursorOffset = clampedOffset
    cursorLeftSteps = Array.from(output.slice(clampedOffset)).length
  }

  return {
    text: output,
    cursorOffset,
    cursorLeftSteps,
    usedClipboard,
    usedArgument
  }
}
