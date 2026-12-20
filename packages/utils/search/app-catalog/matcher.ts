import type {
  AppCatalogMatchInput,
  AppCatalogMatchResult,
  AppCatalogPlatform,
  AppPriorCatalogEntry,
} from './types'
import { HAN_CHAR_PATTERN } from '../search-charset'

const NON_LATIN_SCRIPT_PATTERN = `(?:${HAN_CHAR_PATTERN}|[\\u3040-\\u30ff\\uac00-\\ud7af])`
const NEEDLE_TOKEN_REGEX = new RegExp(`[a-z0-9]+|${NON_LATIN_SCRIPT_PATTERN}+`, 'gu')
const NON_LATIN_CHAR_REGEX = new RegExp(NON_LATIN_SCRIPT_PATTERN, 'u')
const PATH_SEPARATOR_REGEX = /[\\/]/
const KNOWN_APP_EXTENSION_REGEX = /\.(app|exe|lnk|desktop)$/i
const POSIX_BINARY_PATH_PREFIX_REGEX
  = /^(?:\/usr\/|\/bin\/|\/sbin\/|\/opt\/|\/snap\/|\/app\/|\/var\/lib\/flatpak\/|\/run\/current-system\/)/i

/**
 * Bare generic single-token needles that must NEVER appear unqualified in `commonNeedles`.
 * Exported for schema validation tests and catalog governance checks.
 */
export const DISALLOWED_BARE_GENERIC_NEEDLES: ReadonlySet<string> = new Set([
  'mail',
  'warp',
  'spark',
  'arc',
  'rio',
  'wave',
  'kitty',
  'cmd',
  'wt',
  'hyper',
])

function tokenize(value: string): string[] {
  return value.toLowerCase().match(NEEDLE_TOKEN_REGEX) ?? []
}

function extractBasename(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed)
    return ''
  const parts = trimmed.split(PATH_SEPARATOR_REGEX).filter(Boolean)
  return parts[parts.length - 1] ?? trimmed
}

function collectBasenameVariants(value: string | null | undefined, into: string[]): void {
  const normalized = value?.trim()
  if (!normalized)
    return

  const baseName = extractBasename(normalized)
  if (!baseName)
    return
  into.push(baseName)

  const withoutExtension = baseName.replace(KNOWN_APP_EXTENSION_REGEX, '')
  if (withoutExtension && withoutExtension !== baseName) {
    into.push(withoutExtension)
  }
}

/**
 * Identity evidence only: directory segments and free-text `description` are excluded,
 * so short needles (`tg`, `tim`) cannot attach through `/Users/<name>` or descriptions.
 */
function collectIdentityValues(app: AppCatalogMatchInput): string[] {
  const values: string[] = []
  const directFields = [
    app.name,
    app.displayName,
    app.fileName,
    ...(app.alternateNames ?? []),
    app.bundleId,
    app.aumid,
    app.desktopId,
    app.uniqueId,
    app.stableId,
    app.appIdentity,
  ]

  for (const value of directFields) {
    const normalized = value?.trim()
    if (!normalized)
      continue
    if (PATH_SEPARATOR_REGEX.test(normalized)) {
      collectBasenameVariants(normalized, values)
    }
    else {
      values.push(normalized)
    }
  }

  collectBasenameVariants(app.path, values)
  collectBasenameVariants(app.launchTarget, values)
  collectBasenameVariants(app.displayPath, values)
  return values
}

function tokenMatches(candidate: string, needleToken: string): boolean {
  return NON_LATIN_CHAR_REGEX.test(needleToken)
    ? candidate.includes(needleToken)
    : candidate === needleToken
}

function containsTokenRun(tokens: readonly string[], needleTokens: readonly string[]): boolean {
  for (let start = 0; start + needleTokens.length <= tokens.length; start += 1) {
    let matched = true
    for (let offset = 0; offset < needleTokens.length; offset += 1) {
      const candidate = tokens[start + offset]
      const needleToken = needleTokens[offset]
      if (candidate === undefined || needleToken === undefined || !tokenMatches(candidate, needleToken)) {
        matched = false
        break
      }
    }
    if (matched)
      return true
  }
  return false
}

export interface AppCatalogNeedleMatcher {
  hasIdentity: boolean
  matchesNeedle: (needle: string) => boolean
  matchesAny: (needles: readonly string[]) => boolean
  findMatchedNeedle: (needles: readonly string[]) => string | null
}

export function createAppCatalogNeedleMatcher(app: AppCatalogMatchInput): AppCatalogNeedleMatcher {
  const fieldTokenLists: string[][] = []
  const tokenSet = new Set<string>()
  const nonLatinTokens: string[] = []

  for (const value of collectIdentityValues(app)) {
    const tokens = tokenize(value)
    if (!tokens.length)
      continue
    fieldTokenLists.push(tokens)
    for (const token of tokens) {
      if (tokenSet.has(token))
        continue
      tokenSet.add(token)
      if (NON_LATIN_CHAR_REGEX.test(token)) {
        nonLatinTokens.push(token)
      }
    }
  }

  const matchesNeedle = (needle: string): boolean => {
    const needleTokens = tokenize(needle)
    const first = needleTokens[0]
    if (first === undefined)
      return false

    if (needleTokens.length === 1) {
      // CJK / Kana / Hangul lack whitespace word boundaries; containment within a run is the match unit.
      return NON_LATIN_CHAR_REGEX.test(first)
        ? nonLatinTokens.some(token => token.includes(first))
        : tokenSet.has(first)
    }

    return fieldTokenLists.some(tokens => containsTokenRun(tokens, needleTokens))
  }

  const findMatchedNeedle = (needles: readonly string[]): string | null => {
    for (const needle of needles) {
      if (matchesNeedle(needle))
        return needle
    }
    return null
  }

  return {
    hasIdentity: fieldTokenLists.length > 0,
    matchesNeedle,
    matchesAny: needles => findMatchedNeedle(needles) !== null,
    findMatchedNeedle,
  }
}

export interface PreparedAppCatalogMatchInput {
  hasIdentity: boolean
  needleMatcher: AppCatalogNeedleMatcher
  /** Normalized lowercase strong IDs for macOS bundleId matching. */
  darwinStrongIds: readonly string[]
  /** Normalized lowercase strong IDs for Windows AUMID matching. */
  win32StrongIds: readonly string[]
  /** Normalized lowercase strong IDs for Linux desktopId matching (without `.desktop`). */
  linuxStrongIds: readonly string[]
  /** Lowercase `.app` basenames (with `.app` suffix). */
  darwinAppBasenames: ReadonlySet<string>
  /** Lowercase `.exe` basenames (with `.exe` suffix). */
  win32ExeBasenames: ReadonlySet<string>
  /** Lowercase `.lnk` stems extracted from shortcut paths. */
  win32LnkStems: ReadonlySet<string>
  /** Lowercase exact display/name values for Windows shortcut matching. */
  exactNames: ReadonlySet<string>
  /** Lowercase Linux binary names (only populated from non-.app/.exe/.lnk/.desktop binary paths or fileName). */
  linuxBinaries: ReadonlySet<string>
  /** Lowercase Linux binary names explicitly anchored to POSIX binary paths (safe even without platform hint). */
  posixPathBinaries: ReadonlySet<string>
  hasDarwinHint: boolean
  hasLinuxHint: boolean
}

function pushUniqueLower(target: string[], seen: Set<string>, raw: string | null | undefined): void {
  const normalized = raw?.trim().toLowerCase()
  if (!normalized || seen.has(normalized))
    return
  seen.add(normalized)
  target.push(normalized)
}

export function prepareAppCatalogMatchInput(
  app: AppCatalogMatchInput,
): PreparedAppCatalogMatchInput {
  const needleMatcher = createAppCatalogNeedleMatcher(app)

  const darwinStrongIds: string[] = []
  const darwinSeen = new Set<string>()
  const win32StrongIds: string[] = []
  const win32Seen = new Set<string>()
  const linuxStrongIds: string[] = []
  const linuxSeen = new Set<string>()

  const darwinAppBasenames = new Set<string>()
  const win32ExeBasenames = new Set<string>()
  const win32LnkStems = new Set<string>()
  const exactNames = new Set<string>()
  const linuxBinaries = new Set<string>()
  const posixPathBinaries = new Set<string>()

  let hasDarwinHint = false
  let hasLinuxHint = false

  // Direct strong ID candidates (never split path segments into strong IDs).
  for (const raw of [app.bundleId, app.uniqueId, app.stableId, app.appIdentity]) {
    const trimmed = raw?.trim()
    if (!trimmed || PATH_SEPARATOR_REGEX.test(trimmed))
      continue
    pushUniqueLower(darwinStrongIds, darwinSeen, trimmed)
    pushUniqueLower(win32StrongIds, win32Seen, trimmed)
    pushUniqueLower(linuxStrongIds, linuxSeen, trimmed.replace(/\.desktop$/i, ''))
  }

  if (app.aumid?.trim()) {
    pushUniqueLower(win32StrongIds, win32Seen, app.aumid)
  }
  if (app.desktopId?.trim()) {
    hasLinuxHint = true
    pushUniqueLower(linuxStrongIds, linuxSeen, app.desktopId.trim().replace(/\.desktop$/i, ''))
  }

  // LaunchTarget may carry an AUMID (`PackageFamily!AppId`) without path separators.
  if (app.launchTarget?.trim() && !PATH_SEPARATOR_REGEX.test(app.launchTarget)) {
    pushUniqueLower(win32StrongIds, win32Seen, app.launchTarget)
  }

  // Exact display/name fields (used for platform-scoped shortcut matching).
  for (const raw of [app.name, app.displayName, ...(app.alternateNames ?? [])]) {
    const normalized = raw?.trim().toLowerCase()
    if (!normalized || PATH_SEPARATOR_REGEX.test(normalized))
      continue
    exactNames.add(normalized)
  }

  // Basename extraction from path-bearing fields.
  for (const raw of [app.path, app.launchTarget, app.displayPath, app.fileName]) {
    const trimmed = raw?.trim()
    if (!trimmed)
      continue
    const baseLower = extractBasename(trimmed).toLowerCase()
    if (!baseLower)
      continue

    if (baseLower.endsWith('.app')) {
      hasDarwinHint = true
      darwinAppBasenames.add(baseLower)
    }
    else if (baseLower.endsWith('.exe')) {
      win32ExeBasenames.add(baseLower)
    }
    else if (baseLower.endsWith('.lnk')) {
      const stem = baseLower.slice(0, -4).trim()
      if (stem)
        win32LnkStems.add(stem)
    }
    else if (baseLower.endsWith('.desktop')) {
      hasLinuxHint = true
      const desktopStem = baseLower.slice(0, -8).trim()
      if (desktopStem) {
        pushUniqueLower(linuxStrongIds, linuxSeen, desktopStem)
      }
    }
    else if (PATH_SEPARATOR_REGEX.test(trimmed)) {
      if (POSIX_BINARY_PATH_PREFIX_REGEX.test(trimmed)) {
        hasLinuxHint = true
        posixPathBinaries.add(baseLower)
        linuxBinaries.add(baseLower)
      }
      else if (!trimmed.includes('\\') && !/^[a-z]:/i.test(trimmed)) {
        linuxBinaries.add(baseLower)
      }
    }
    else if (raw === app.fileName) {
      linuxBinaries.add(baseLower)
    }
  }

  return {
    hasIdentity: needleMatcher.hasIdentity,
    needleMatcher,
    darwinStrongIds,
    win32StrongIds,
    linuxStrongIds,
    darwinAppBasenames,
    win32ExeBasenames,
    win32LnkStems,
    exactNames,
    linuxBinaries,
    posixPathBinaries,
    hasDarwinHint,
    hasLinuxHint,
  }
}

export interface CompiledAppCatalogEntry {
  entry: AppPriorCatalogEntry
  darwinBundleIds: readonly string[]
  darwinAppNames: ReadonlySet<string>
  win32Aumids: readonly string[]
  win32Executables: ReadonlySet<string>
  win32ShortcutNames: ReadonlySet<string>
  linuxDesktopIds: readonly string[]
  linuxBinaries: ReadonlySet<string>
  commonNeedles: readonly string[]
  excludeNeedles: readonly string[]
}

function normalizeLowerArray(values: readonly string[] | undefined): string[] {
  if (!values?.length)
    return []
  const seen = new Set<string>()
  const result: string[] = []
  for (const value of values) {
    const normalized = value.trim().toLowerCase()
    if (!normalized || seen.has(normalized))
      continue
    seen.add(normalized)
    result.push(normalized)
  }
  return result
}

export function compileAppCatalogEntry(entry: AppPriorCatalogEntry): CompiledAppCatalogEntry {
  const { identifiers } = entry
  return {
    entry,
    darwinBundleIds: normalizeLowerArray(identifiers.darwin?.bundleIds),
    darwinAppNames: new Set(normalizeLowerArray(identifiers.darwin?.appNames)),
    win32Aumids: normalizeLowerArray(identifiers.win32?.aumids),
    win32Executables: new Set(normalizeLowerArray(identifiers.win32?.executables)),
    win32ShortcutNames: new Set(normalizeLowerArray(identifiers.win32?.shortcutNames)),
    linuxDesktopIds: normalizeLowerArray(identifiers.linux?.desktopIds).map(id =>
      id.replace(/\.desktop$/, ''),
    ),
    linuxBinaries: new Set(normalizeLowerArray(identifiers.linux?.binaries)),
    commonNeedles: identifiers.commonNeedles ?? [],
    excludeNeedles: identifiers.excludeNeedles ?? [],
  }
}

function matchesStructuredId(candidate: string, ruleId: string): boolean {
  if (candidate === ruleId)
    return true
  if (!candidate.startsWith(ruleId))
    return false
  const nextChar = candidate.charAt(ruleId.length)
  return nextChar === '.' || nextChar === '-' || nextChar === '_' || nextChar === '!'
}

function findStrongIdMatch(
  candidates: readonly string[],
  ruleIds: readonly string[],
): string | null {
  for (const ruleId of ruleIds) {
    for (const candidate of candidates) {
      if (matchesStructuredId(candidate, ruleId))
        return ruleId
    }
  }
  return null
}

function findExactSetMatch(
  candidates: ReadonlySet<string>,
  ruleSet: ReadonlySet<string>,
): string | null {
  if (candidates.size === 0 || ruleSet.size === 0)
    return null
  for (const candidate of candidates) {
    if (ruleSet.has(candidate))
      return candidate
  }
  return null
}

/**
 * 3-tier safe identity matching:
 *   0. Exclude check (`excludeNeedles`) — immediately rejects false-match lookalikes.
 *   1. Tier 1 (`tier1-strong-id`, 1.0): OS strong IDs (`bundleId` / `aumid` / `desktopId`).
 *   2. Tier 2 (`tier2-platform-binary`, 0.85): Current-platform `.app` / `.exe` / `.lnk` / binary basename.
 *   3. Tier 3 (`tier3-needle`, 0.70): Safe CJK containment / exact Latin token / contiguous run match.
 */
export function matchCompiledAppCatalogEntry(
  compiled: CompiledAppCatalogEntry,
  input: PreparedAppCatalogMatchInput,
  platform?: AppCatalogPlatform,
): AppCatalogMatchResult | null {
  if (!input.hasIdentity)
    return null

  // Step 0: negative exclusion guard
  if (
    compiled.excludeNeedles.length > 0
    && input.needleMatcher.matchesAny(compiled.excludeNeedles)
  ) {
    return null
  }

  // Step 1: Tier 1 strong OS identifiers
  if (platform === 'darwin' || platform === undefined) {
    const matched = findStrongIdMatch(input.darwinStrongIds, compiled.darwinBundleIds)
    if (matched) {
      return {
        entry: compiled.entry,
        tier: 'tier1-strong-id',
        matchedBy: matched,
        confidence: 1.0,
      }
    }
  }
  if (platform === 'win32' || platform === undefined) {
    const matched = findStrongIdMatch(input.win32StrongIds, compiled.win32Aumids)
    if (matched) {
      return {
        entry: compiled.entry,
        tier: 'tier1-strong-id',
        matchedBy: matched,
        confidence: 1.0,
      }
    }
  }
  if (platform === 'linux' || platform === undefined) {
    const matched = findStrongIdMatch(input.linuxStrongIds, compiled.linuxDesktopIds)
    if (matched) {
      return {
        entry: compiled.entry,
        tier: 'tier1-strong-id',
        matchedBy: matched,
        confidence: 1.0,
      }
    }
  }

  // Step 2: Tier 2 current-platform executable/bundle basenames
  if (platform === 'darwin' || platform === undefined) {
    const matched = findExactSetMatch(input.darwinAppBasenames, compiled.darwinAppNames)
    if (matched) {
      return {
        entry: compiled.entry,
        tier: 'tier2-platform-binary',
        matchedBy: matched,
        confidence: 0.85,
      }
    }
  }
  if (platform === 'win32' || platform === undefined) {
    const matchedExe = findExactSetMatch(input.win32ExeBasenames, compiled.win32Executables)
    if (matchedExe) {
      return {
        entry: compiled.entry,
        tier: 'tier2-platform-binary',
        matchedBy: matchedExe,
        confidence: 0.85,
      }
    }
    const matchedLnk = findExactSetMatch(input.win32LnkStems, compiled.win32ShortcutNames)
    if (matchedLnk) {
      return {
        entry: compiled.entry,
        tier: 'tier2-platform-binary',
        matchedBy: matchedLnk,
        confidence: 0.85,
      }
    }
    if (platform === 'win32') {
      const matchedShortcut = findExactSetMatch(input.exactNames, compiled.win32ShortcutNames)
      if (matchedShortcut) {
        return {
          entry: compiled.entry,
          tier: 'tier2-platform-binary',
          matchedBy: matchedShortcut,
          confidence: 0.85,
        }
      }
    }
  }
  if (platform === 'linux') {
    const matchedBin = findExactSetMatch(input.linuxBinaries, compiled.linuxBinaries)
    if (matchedBin) {
      return {
        entry: compiled.entry,
        tier: 'tier2-platform-binary',
        matchedBy: matchedBin,
        confidence: 0.85,
      }
    }
  }
  else if (platform === undefined && !input.hasDarwinHint) {
    const matchedPosix = findExactSetMatch(input.posixPathBinaries, compiled.linuxBinaries)
    if (matchedPosix) {
      return {
        entry: compiled.entry,
        tier: 'tier2-platform-binary',
        matchedBy: matchedPosix,
        confidence: 0.85,
      }
    }
  }

  // Step 3: Tier 3 cross-platform safe needle matching
  if (compiled.commonNeedles.length > 0) {
    const matchedNeedle = input.needleMatcher.findMatchedNeedle(compiled.commonNeedles)
    if (matchedNeedle) {
      return {
        entry: compiled.entry,
        tier: 'tier3-needle',
        matchedBy: matchedNeedle,
        confidence: 0.7,
      }
    }
  }

  return null
}

export function matchAppCatalogEntry(
  entry: AppPriorCatalogEntry,
  app: AppCatalogMatchInput,
  platform?: AppCatalogPlatform,
): AppCatalogMatchResult | null {
  return matchCompiledAppCatalogEntry(
    compileAppCatalogEntry(entry),
    prepareAppCatalogMatchInput(app),
    platform,
  )
}

export function isSafeAppCatalogNeedle(needle: string): boolean {
  const normalized = needle.trim().toLowerCase()
  if (!normalized)
    return false
  return !DISALLOWED_BARE_GENERIC_NEEDLES.has(normalized)
}
