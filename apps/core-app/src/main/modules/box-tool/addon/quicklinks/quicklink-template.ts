import type { QuicklinkPlaceholderSpec, QuicklinkResolveResult } from './quicklink-types'

const MAX_URL_BYTES = 2048
const ALLOWED_URL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])
const PLACEHOLDER_REGEX = /\{(argument|query|clipboard|date)(?:[ \t]+([^\s}][^}]*))?\}/gi
const ATTR_REGEX = /([a-z]+)[ \t]*=[ \t]*"([^"]*)"/gi

function containsControlCharacter(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function parseQuicklinkPlaceholders(template: string): QuicklinkPlaceholderSpec[] {
  const specs: QuicklinkPlaceholderSpec[] = []
  let unnamedIndex = 0
  PLACEHOLDER_REGEX.lastIndex = 0

  for (
    let match = PLACEHOLDER_REGEX.exec(template);
    match !== null;
    match = PLACEHOLDER_REGEX.exec(template)
  ) {
    const raw = match[0]
    const kind = match[1].toLowerCase() as QuicklinkPlaceholderSpec['kind']
    const attrString = match[2] ?? ''
    const attrs: Record<string, string> = {}

    if (attrString) {
      ATTR_REGEX.lastIndex = 0
      for (
        let attrMatch = ATTR_REGEX.exec(attrString);
        attrMatch !== null;
        attrMatch = ATTR_REGEX.exec(attrString)
      ) {
        attrs[attrMatch[1].toLowerCase()] = attrMatch[2]
      }
    }

    const defaultValue = Object.hasOwn(attrs, 'default') ? attrs.default : undefined
    const rawEncoding = attrs.raw === 'true' || attrs.percentencoded === 'false'
    let name = attrs.name?.trim() ?? ''
    if (!name) {
      if (kind === 'clipboard' || kind === 'date') {
        name = kind
      } else {
        unnamedIndex += 1
        name = unnamedIndex === 1 ? 'argument' : `argument${unnamedIndex}`
      }
    }

    const required = (kind === 'argument' || kind === 'query') && defaultValue === undefined

    specs.push({
      raw,
      kind,
      name,
      ...(defaultValue !== undefined ? { defaultValue } : {}),
      rawEncoding,
      required
    })
  }

  return specs
}

export function hasDynamicQuicklinkParameters(template: string): boolean {
  return parseQuicklinkPlaceholders(template).some(
    (spec) => spec.kind === 'argument' || spec.kind === 'query'
  )
}

export function validateQuicklinkResolvedUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim()
  if (!trimmed || containsControlCharacter(trimmed)) return null
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_URL_BYTES) return null

  try {
    const parsed = new URL(trimmed)
    if (!ALLOWED_URL_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return null
    }
    if (parsed.username || parsed.password) {
      return null
    }
    if ((parsed.protocol === 'http:' || parsed.protocol === 'https:') && !parsed.hostname) {
      return null
    }
    const normalized = parsed.toString()
    return Buffer.byteLength(normalized, 'utf8') <= MAX_URL_BYTES ? normalized : null
  } catch {
    return null
  }
}

export function validateQuicklinkTemplate(template: string): boolean {
  const trimmed = template.trim()
  if (!trimmed || containsControlCharacter(trimmed)) return false
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_URL_BYTES) return false

  const sampleResolved = trimmed.replace(PLACEHOLDER_REGEX, 'sample')
  return validateQuicklinkResolvedUrl(sampleResolved) !== null
}

export interface QuicklinkSubstitutionContext {
  /** Positional inline argument text (or array of positional args). */
  argument?: string | readonly string[]
  /** Named arguments map (case-insensitive key lookup). */
  namedArguments?: Readonly<Record<string, string>>
  clipboardText?: string
  now?: Date
}

function formatIsoDate(date: Date): string {
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

/**
 * Parses inline argument input into positional and named values.
 * Example: `repo=tuff branch=main` -> named `{ repo: 'tuff', branch: 'main' }`.
 * Otherwise treats the entire trimmed string as the primary positional argument.
 */
export function parseInlineQuicklinkArguments(
  rawInput: string,
  specs: readonly QuicklinkPlaceholderSpec[]
): { positional: string[]; named: Record<string, string> } {
  const trimmed = rawInput.trim()
  if (!trimmed) return { positional: [], named: {} }

  const paramSpecs = specs.filter((spec) => spec.kind === 'argument' || spec.kind === 'query')
  const uniqueParamNames = new Set(paramSpecs.map((spec) => spec.name.toLowerCase()))

  const named: Record<string, string> = {}
  const kvRegex = /([a-zA-Z0-9_-]+)=(?:"([^"]*)"|(\S+))/g
  let kvMatches = 0
  let stripped = trimmed
  for (let m = kvRegex.exec(trimmed); m !== null; m = kvRegex.exec(trimmed)) {
    const key = m[1].toLowerCase()
    if (uniqueParamNames.has(key)) {
      named[key] = m[2] ?? m[3] ?? ''
      kvMatches += 1
      stripped = stripped.replace(m[0], '').trim()
    }
  }

  if (kvMatches > 0) {
    return {
      positional: stripped ? [stripped] : [],
      named
    }
  }

  if (uniqueParamNames.size <= 1) {
    return { positional: [trimmed], named: {} }
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean)
  return { positional: tokens, named: {} }
}

export function resolveQuicklinkTemplate(
  template: string,
  context: QuicklinkSubstitutionContext = {}
): QuicklinkResolveResult {
  const specs = parseQuicklinkPlaceholders(template)
  const positionalArgs: string[] = Array.isArray(context.argument)
    ? [...context.argument]
    : typeof context.argument === 'string' && context.argument.trim()
      ? [context.argument.trim()]
      : []

  const namedLower: Record<string, string> = {}
  if (context.namedArguments) {
    for (const [key, value] of Object.entries(context.namedArguments)) {
      namedLower[key.toLowerCase()] = value
    }
  }

  const missingPlaceholders: QuicklinkPlaceholderSpec[] = []
  const now = context.now ?? new Date()
  let positionalCursor = 0
  let specIndex = 0
  const assignedByName = new Map<string, string>()

  const substituted = template.replace(PLACEHOLDER_REGEX, (fullMatch) => {
    const spec = specs[specIndex]
    specIndex += 1
    if (!spec) return fullMatch

    if (spec.kind === 'date') {
      return formatIsoDate(now)
    }

    if (spec.kind === 'clipboard') {
      const clip = context.clipboardText?.trim() ?? spec.defaultValue ?? ''
      return spec.rawEncoding ? clip : encodeURIComponent(clip)
    }

    const nameKey = spec.name.toLowerCase()
    let rawValue: string | undefined = namedLower[nameKey] ?? assignedByName.get(nameKey)
    if (rawValue === undefined && positionalCursor < positionalArgs.length) {
      rawValue = positionalArgs[positionalCursor]
      positionalCursor += 1
      assignedByName.set(nameKey, rawValue)
    }
    if ((rawValue === undefined || rawValue === '') && spec.defaultValue !== undefined) {
      rawValue = spec.defaultValue
    }

    if (rawValue === undefined || rawValue === '') {
      missingPlaceholders.push(spec)
      return ''
    }

    if (containsControlCharacter(rawValue)) {
      missingPlaceholders.push(spec)
      return ''
    }

    return spec.rawEncoding ? rawValue : encodeURIComponent(rawValue)
  })

  if (missingPlaceholders.length > 0) {
    return {
      ok: false,
      missingPlaceholders,
      error: `Missing required quicklink parameter: ${missingPlaceholders[0].name}`
    }
  }

  const validatedUrl = validateQuicklinkResolvedUrl(substituted)
  if (!validatedUrl) {
    return {
      ok: false,
      missingPlaceholders: [],
      error: 'Resolved quicklink URL is invalid or uses an unsupported protocol.'
    }
  }

  return {
    ok: true,
    url: validatedUrl,
    missingPlaceholders: []
  }
}
