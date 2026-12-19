/**
 * Inline text and scoped action-ID sanitization helpers for main-process launcher widget adapters.
 *
 * `validateLauncherWidgetSnapshot` rejects any ASCII control character (`<= 0x1F` or `0x7F`,
 * including `\t`, `\r`, `\n`), empty required fields, and strings exceeding bounded lengths.
 * Sanitizing user-authored text at the adapter boundary guarantees healthy cards never degrade
 * due to a single note/event/clock title containing a newline or empty string.
 */

const MAX_ACTION_ID_CHARS = 64

/**
 * Strips ASCII control characters (`0x00..0x1F`, `0x7F`) by replacing them with spaces,
 * collapses consecutive whitespace runs into a single space, trims, and bounds length.
 */
export function sanitizeInlineText(value: unknown, maxLength: number): string {
  if (typeof value !== 'string' || maxLength <= 0) {
    return ''
  }

  let out = ''
  let lastWasSpace = true

  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    const isControlOrSpace = code <= 0x20 || code === 0x7f
    if (isControlOrSpace) {
      if (!lastWasSpace) {
        out += ' '
        lastWasSpace = true
      }
    } else {
      out += value[i]
      lastWasSpace = false
    }
    if (out.length > maxLength + 1) {
      break
    }
  }

  return out.trim().slice(0, maxLength).trim()
}

/**
 * Builds a unique, bounded (`<= 64` chars), control-char-free action ID of the form
 * `${baseId}:${sanitizedItemId}` so `CoreBoxMetaDrawer` does not deduplicate distinct
 * per-item actions against `primaryAction` or each other.
 */
export function buildScopedActionId(
  baseId: string,
  itemId: unknown,
  fallbackIndex: number
): string {
  const safeBase = sanitizeInlineText(baseId, MAX_ACTION_ID_CHARS - 2) || 'action'
  const rawSuffix = sanitizeInlineText(itemId, MAX_ACTION_ID_CHARS) || String(fallbackIndex)
  const compactSuffix = rawSuffix.replace(/\s+/g, '-')
  const maxSuffixLen = Math.max(1, MAX_ACTION_ID_CHARS - safeBase.length - 1)
  return `${safeBase}:${compactSuffix.slice(0, maxSuffixLen)}`
}

/**
 * Matches either the bare `baseId` (returns `''`) or a scoped `${baseId}:${suffix}` action ID
 * (returns `suffix`). Returns `null` when `actionId` does not match `baseId`.
 */
export function extractScopedActionSuffix(actionId: string, baseId: string): string | null {
  if (actionId === baseId) {
    return ''
  }
  const prefix = `${baseId}:`
  if (actionId.startsWith(prefix)) {
    return actionId.slice(prefix.length)
  }
  return null
}
