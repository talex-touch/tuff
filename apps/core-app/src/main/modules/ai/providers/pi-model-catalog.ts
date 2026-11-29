import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import YAML from 'yaml'
import type { IntelligenceModelCatalogEntry } from '@talex-touch/utils/intelligence/model-binding'
import { createLogger } from '../../../utils/logger'

const catalogLog = createLogger('Intelligence').child('CliModelCatalog')

/**
 * Model patterns the locally installed `pi` CLI can serve, read from its own
 * catalogue files. The auto-registered pi provider declares no models of its
 * own, so without this the model menu shows an empty list on a machine where
 * pi answers every conversation.
 *
 * Two files under the agent dir (`PI_CODING_AGENT_DIR`, default `~/.pi/agent`)
 * hold the universe: `models.json` (user-defined providers) and
 * `models-store.json` (the built-in catalogue `pi update` maintains). Neither
 * file is a public contract — every read here is defensive, and a shape this
 * parser does not recognise degrades to "that source lists nothing" rather
 * than an error. `auth.json` sits beside them and is never opened.
 *
 * `models.json` carries provider credentials in plaintext. The secret boundary
 * is the return type: only the `<provider>/<id>` pattern string leaves this
 * module, so nothing a caller logs, sends over transport, or hands the
 * renderer can contain a key.
 */

/** Sync on purpose: `getProviderModelOptions` and the plugin-host dependency it feeds are sync. */
export function listPiCliModels(): string[] {
  const dir = piAgentDir()
  const customPath = join(dir, 'models.json')
  const storePath = join(dir, 'models-store.json')

  const signature = `${fileSignature(customPath)}|${fileSignature(storePath)}`
  if (cache && cache.signature === signature) {
    return cache.patterns
  }

  // Custom providers first: on a pattern collision the user's own definition
  // is the one they recognise, so it wins the dedup below.
  const patterns = dedupe([
    ...readCustomProviderPatterns(customPath),
    ...readStorePatterns(storePath)
  ]).sort((a, b) => a.localeCompare(b))

  cache = { signature, patterns }
  return patterns
}
let ompCache: { signature: string; patterns: string[] } | null = null
let codexCache: {
  configPath: string
  configSignature: string
  catalogPath: string | null
  catalogSignature: string
  patterns: string[]
} | null = null
let claudeCache: { signature: string; patterns: string[] } | null = null

/** Test seam: drops the memoised read and the warn-once marker for all CLI model catalogs. */
export function resetCliModelCatalogCache(): void {
  cache = null
  ompCache = null
  codexCache = null
  claudeCache = null
  piEntryCache = null
  ompEntryCache = null
  warned = false
}

export function resetPiModelCatalogCache(): void {
  resetCliModelCatalogCache()
}

let cache: { signature: string; patterns: string[] } | null = null
let warned = false

type CatalogEntries = ReadonlyMap<string, IntelligenceModelCatalogEntry>
let piEntryCache: { signature: string; entries: CatalogEntries } | null = null
let ompEntryCache: { signature: string; entries: CatalogEntries } | null = null

/**
 * The capability fields `pi` publishes per model (`contextWindow`, `maxTokens`, `reasoning`,
 * `input`, `thinkingLevelMap`), keyed by the same `<provider>/<id>` pattern the menu lists. This is
 * the catalog a model binding's `catalog` provenance follows. Same secret boundary as the pattern
 * list: only those numeric/boolean/level fields leave, never a provider record.
 */
export function readPiCliModelCatalog(): CatalogEntries {
  const dir = piAgentDir()
  const customPath = join(dir, 'models.json')
  const storePath = join(dir, 'models-store.json')
  const signature = `${fileSignature(customPath)}|${fileSignature(storePath)}`
  if (piEntryCache && piEntryCache.signature === signature) return piEntryCache.entries

  const custom = readJsonRecord(customPath)?.providers
  const store = readJsonRecord(storePath)
  // The user's own definition wins a collision, exactly as in `listPiCliModels`.
  const entries = new Map([...providerCatalogEntries(store), ...providerCatalogEntries(custom)])
  piEntryCache = { signature, entries }
  return entries
}

/** `omp` keeps pi's per-model record shape under `models.yml` / `models.json` `providers`. */
export function readOmpCliModelCatalog(): CatalogEntries {
  const dir = ompAgentDir()
  const ymlPath = join(dir, 'models.yml')
  const yamlPath = join(dir, 'models.yaml')
  const jsonPath = join(dir, 'models.json')
  const signature = `${fileSignature(ymlPath)}|${fileSignature(yamlPath)}|${fileSignature(jsonPath)}`
  if (ompEntryCache && ompEntryCache.signature === signature) return ompEntryCache.entries

  const record = readYamlRecord(ymlPath) ?? readYamlRecord(yamlPath) ?? readJsonRecord(jsonPath)
  const entries = providerCatalogEntries(record?.providers)
  ompEntryCache = { signature, entries }
  return entries
}

const CATALOG_THINKING_LEVELS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseCatalogThinkingLevelMap(
  record: Record<string, unknown>
): IntelligenceModelCatalogEntry['thinkingLevelMap'] | undefined {
  const levelMap = record.thinkingLevelMap
  if (isPlainRecord(levelMap)) {
    const map: NonNullable<IntelligenceModelCatalogEntry['thinkingLevelMap']> = {}
    for (const level of CATALOG_THINKING_LEVELS) {
      const value = levelMap[level]
      if (value === null || typeof value === 'string') map[level] = value
    }
    if (Object.keys(map).length > 0) return map
  }

  const thinking = record.thinking
  if (isPlainRecord(thinking) && Array.isArray(thinking.efforts)) {
    const map: NonNullable<IntelligenceModelCatalogEntry['thinkingLevelMap']> = {}
    for (const rawEffort of thinking.efforts) {
      if (typeof rawEffort !== 'string') continue
      const normalized = rawEffort.trim().toLowerCase()
      if ((CATALOG_THINKING_LEVELS as readonly string[]).includes(normalized)) {
        const level = normalized as (typeof CATALOG_THINKING_LEVELS)[number]
        map[level] = level
      }
    }
    if (Object.keys(map).length > 0) return map
  }

  return undefined
}

function catalogEntry(record: Record<string, unknown>): IntelligenceModelCatalogEntry {
  const entry: IntelligenceModelCatalogEntry = {}
  if (typeof record.contextWindow === 'number') entry.contextWindow = record.contextWindow
  if (typeof record.maxTokens === 'number') entry.maxTokens = record.maxTokens
  if (typeof record.reasoning === 'boolean') entry.reasoning = record.reasoning
  if (Array.isArray(record.input)) {
    entry.input = record.input.filter((value): value is string => typeof value === 'string')
  }
  const thinkingLevelMap = parseCatalogThinkingLevelMap(record)
  if (thinkingLevelMap) {
    entry.thinkingLevelMap = thinkingLevelMap
  }
  const thinking = record.thinking
  if (isPlainRecord(thinking)) {
    if (!entry.thinkingLevelMap && Array.isArray(thinking.efforts)) {
      const map: NonNullable<IntelligenceModelCatalogEntry['thinkingLevelMap']> = {}
      const validLevels = new Set<string>(CATALOG_THINKING_LEVELS)
      for (const raw of thinking.efforts) {
        if (typeof raw !== 'string') continue
        const normalized = raw.trim().toLowerCase()
        if (validLevels.has(normalized)) {
          map[normalized as (typeof CATALOG_THINKING_LEVELS)[number]] = normalized
        }
      }
      if (Object.keys(map).length > 0) {
        entry.thinkingLevelMap = map
      }
    }
    if (!entry.thinkingProtocol && typeof thinking.mode === 'string') {
      const mode = thinking.mode.trim().toLowerCase()
      if (mode === 'adaptive') entry.thinkingProtocol = 'adaptive'
      else if (mode === 'budget') entry.thinkingProtocol = 'legacy'
    }
  }
  if (
    !entry.thinkingProtocol &&
    (record.thinkingProtocol === 'adaptive' || record.thinkingProtocol === 'legacy')
  ) {
    entry.thinkingProtocol = record.thinkingProtocol
  }
  return entry
}

function providerCatalogEntries(providers: unknown): Map<string, IntelligenceModelCatalogEntry> {
  const entries = new Map<string, IntelligenceModelCatalogEntry>()
  if (!isPlainRecord(providers)) return entries
  for (const [providerName, config] of Object.entries(providers)) {
    if (!providerName.trim() || !isPlainRecord(config) || !Array.isArray(config.models)) continue
    for (const model of config.models) {
      if (!isPlainRecord(model) || typeof model.id !== 'string' || !model.id.trim()) continue
      const pattern = `${providerName.trim()}/${model.id.trim()}`
      if (isUnusablePattern(pattern)) continue
      entries.set(pattern, catalogEntry(model))
    }
  }
  return entries
}

export function ompAgentDir(): string {
  return process.env.TUFF_OMP_AGENT_DIR || join(homedir(), '.omp', 'agent')
}

export function codexDir(): string {
  return process.env.CODEX_HOME || join(homedir(), '.codex')
}

function claudeDir(): string {
  return process.env.CLAUDE_HOME || join(homedir(), '.claude')
}

export function listOmpCliModels(): string[] {
  const dir = ompAgentDir()
  const ymlPath = join(dir, 'models.yml')
  const yamlPath = join(dir, 'models.yaml')
  const jsonPath = join(dir, 'models.json')
  const configYmlPath = join(dir, 'config.yml')
  const configYamlPath = join(dir, 'config.yaml')

  const signature = `${fileSignature(ymlPath)}|${fileSignature(yamlPath)}|${fileSignature(jsonPath)}|${fileSignature(configYmlPath)}|${fileSignature(configYamlPath)}`
  if (ompCache && ompCache.signature === signature) {
    return ompCache.patterns
  }

  const ymlRecord = readYamlRecord(ymlPath) ?? readYamlRecord(yamlPath)
  const jsonRecord = readJsonRecord(jsonPath)
  const modelsRecord = ymlRecord ?? jsonRecord

  const providers = modelsRecord?.providers
  const discovered =
    providers && typeof providers === 'object' && !Array.isArray(providers)
      ? providerPatterns(providers as Record<string, unknown>)
      : []

  const configRecord = readYamlRecord(configYmlPath) ?? readYamlRecord(configYamlPath)
  const rawEnabled = configRecord?.enabledModels
  const enabledModels: string[] = Array.isArray(rawEnabled)
    ? rawEnabled
        .filter((m): m is string => typeof m === 'string' && Boolean(m.trim()))
        .map((m) => m.trim())
    : []

  const all = dedupe(enabledModels.length > 0 ? [...enabledModels, ...discovered] : discovered)

  ompCache = { signature, patterns: all }
  return all
}

const STANDARD_CODEX_MODELS = [
  'gpt-5.5',
  'gpt-5.6-sol',
  'gpt-5.6-terra',
  'gpt-5.6-luna',
  'gpt-6-astra',
  'gpt-4o',
  'o3-mini',
  'o1'
] as const

function resolveCodexCatalogPath(rawPath: string, configPath: string): string {
  const expanded =
    rawPath === '~'
      ? homedir()
      : rawPath.startsWith('~/') || rawPath.startsWith('~\\')
        ? join(homedir(), rawPath.slice(2))
        : rawPath
  return isAbsolute(expanded) ? expanded : resolve(dirname(configPath), expanded)
}

function readCodexConfig(configPath: string): {
  configuredModel: string | null
  catalogPath: string | null
} {
  try {
    const raw = readFileSync(configPath, 'utf8')
    const modelMatch = /^\s*model\s*=\s*["']([^"']+)["']/m.exec(raw)
    const catalogMatch = /^\s*model_catalog_json\s*=\s*["']([^"']+)["']/m.exec(raw)
    const configuredModel = modelMatch?.[1]?.trim() || null
    const rawCatalog = catalogMatch?.[1]?.trim() || null
    const catalogPath = rawCatalog ? resolveCodexCatalogPath(rawCatalog, configPath) : null
    return { configuredModel, catalogPath }
  } catch {
    return { configuredModel: null, catalogPath: null }
  }
}

function readCodexModelCatalogPatterns(catalogPath: string): string[] | null {
  const parsed = readJsonRecord(catalogPath)
  if (!parsed || !Array.isArray(parsed.models)) return null

  const ids: string[] = []
  for (const item of parsed.models) {
    if (!isPlainRecord(item)) continue
    if (item.visibility === 'hide' || item.visibility === 'none') continue
    if (item.supported_in_api === false) continue
    const slug = typeof item.slug === 'string' && item.slug.trim() ? item.slug.trim() : null
    const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : null
    const value = slug ?? id
    if (value) ids.push(value)
  }

  const patterns = dedupe(ids)
  return patterns.length > 0 ? patterns : null
}

/**
 * The model `codex` runs when it is handed no `-m`: the `model` its own `~/.codex/config.toml`
 * names, or null when the file or the key is missing.
 */
export function readCodexConfiguredModel(): string | null {
  return readCodexConfig(join(codexDir(), 'config.toml')).configuredModel
}

export function listCodexCliModels(): string[] {
  const dir = codexDir()
  const configPath = join(dir, 'config.toml')
  const configSignature = fileSignature(configPath)

  if (
    codexCache &&
    codexCache.configPath === configPath &&
    codexCache.configSignature === configSignature &&
    codexCache.catalogSignature ===
      (codexCache.catalogPath ? fileSignature(codexCache.catalogPath) : 'none')
  ) {
    return codexCache.patterns
  }

  const { configuredModel, catalogPath } = readCodexConfig(configPath)
  const catalogSignature = catalogPath ? fileSignature(catalogPath) : 'none'
  const catalogModels = catalogPath ? readCodexModelCatalogPatterns(catalogPath) : null
  const baseModels = catalogModels ?? [...STANDARD_CODEX_MODELS]

  const patterns = dedupe(configuredModel ? [configuredModel, ...baseModels] : baseModels)

  codexCache = { configPath, configSignature, catalogPath, catalogSignature, patterns }
  return patterns
}

export function listClaudeCliModels(): string[] {
  const dir = claudeDir()
  const settingsPath = join(dir, 'settings.json')
  const signature = fileSignature(settingsPath)

  if (claudeCache && claudeCache.signature === signature) {
    return claudeCache.patterns
  }

  let configuredModel: string | null = null
  const parsed = readJsonRecord(settingsPath)
  if (parsed) {
    if (typeof parsed.model === 'string' && parsed.model.trim()) {
      configuredModel = parsed.model.trim()
    } else if (
      parsed.env &&
      typeof parsed.env === 'object' &&
      typeof (parsed.env as Record<string, unknown>).ANTHROPIC_MODEL === 'string'
    ) {
      configuredModel = ((parsed.env as Record<string, unknown>).ANTHROPIC_MODEL as string).trim()
    }
  }

  // Claude Code resolves these aliases against whatever the installed CLI currently offers. The
  // versioned ids they replace (`claude-3-5-sonnet`, `claude-sonnet-4`, …) are retired and come
  // back as an unknown-provider error. `fable` is deliberately absent: it needs organization
  // access, and a menu row that fails for most users is worse than no row.
  const standardClaudeModels = ['opus', 'sonnet', 'haiku']

  const patterns = dedupe(
    configuredModel ? [configuredModel, ...standardClaudeModels] : standardClaudeModels
  )

  claudeCache = { signature, patterns }
  return patterns
}

function piAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || join(homedir(), '.pi', 'agent')
}

/**
 * mtime + size, not content: two tiny local files, but the menu re-queries on
 * every open and reparsing JSON that has not changed is pure waste.
 */
function fileSignature(path: string): string {
  try {
    const stats = statSync(path)
    return `${stats.mtimeMs}:${stats.size}`
  } catch {
    return 'absent'
  }
}

/**
 * `reason` is a fixed string, never a caught error: V8's `JSON.parse` message
 * quotes an excerpt of the source text, and these files carry credentials.
 */
function warnOnce(path: string, reason: string): void {
  if (warned) return
  warned = true
  catalogLog.warn(`Could not read pi model catalogue ${path}: ${reason}`)
}
function readYamlRecord(path: string): Record<string, unknown> | null {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    return null
  }

  try {
    const parsed: unknown = YAML.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    warnOnce(path, 'not a YAML object')
  } catch {
    warnOnce(path, 'invalid YAML')
  }
  return null
}

function readJsonRecord(path: string): Record<string, unknown> | null {
  let raw: string
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    // Missing file is the normal shape of "pi has no such catalogue" — silent.
    return null
  }

  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    warnOnce(path, 'not a JSON object')
  } catch {
    warnOnce(path, 'invalid JSON')
  }
  return null
}

/** Picks the ids out of one provider's `models` array, whatever else rides beside them. */
function modelIds(models: unknown): string[] {
  if (!Array.isArray(models)) return []
  const ids: string[] = []
  for (const entry of models) {
    if (!entry || typeof entry !== 'object') continue
    const id = (entry as { id?: unknown }).id
    if (typeof id === 'string' && id.trim()) ids.push(id.trim())
  }
  return ids
}

function providerPatterns(providers: Record<string, unknown>): string[] {
  const patterns: string[] = []
  for (const [providerName, config] of Object.entries(providers)) {
    if (!providerName.trim() || !config || typeof config !== 'object') continue
    for (const id of modelIds((config as { models?: unknown }).models)) {
      patterns.push(`${providerName.trim()}/${id}`)
    }
  }
  return patterns
}

/** `models.json`: `{ providers: { <name>: { models: [{ id, ... }], apiKey, ... } } }`. */
function readCustomProviderPatterns(path: string): string[] {
  const parsed = readJsonRecord(path)
  const providers = parsed?.providers
  if (!providers || typeof providers !== 'object' || Array.isArray(providers)) return []
  return providerPatterns(providers as Record<string, unknown>)
}

/** `models-store.json`: `{ <provider>: { models: [...], checkedAt, ... } }` — providers at the top. */
function readStorePatterns(path: string): string[] {
  const parsed = readJsonRecord(path)
  if (!parsed) return []
  return providerPatterns(parsed)
}

/**
 * Rejects a pattern that cannot be a model id. These values are the user's own config strings
 * (`enabledModels`, `model = …`, a provider key), and one is offered in the model menu, passed as an
 * argv and written into log lines - so a value longer than any model id, carrying whitespace, or
 * hiding a control character (which is how one log line becomes two) is dropped.
 */
function isUnusablePattern(pattern: string): boolean {
  if (pattern.length > 200) return true
  for (const char of pattern) {
    const code = char.codePointAt(0) ?? 0
    if (code <= 0x20 || code === 0x7f || char.trim() === '') return true
  }
  return false
}

/** The shared funnel every catalogue read ends in: one entry per usable pattern. */
function dedupe(patterns: string[]): string[] {
  const seen = new Set<string>()
  const unique: string[] = []
  for (const pattern of patterns) {
    if (seen.has(pattern)) continue
    if (isUnusablePattern(pattern)) continue
    seen.add(pattern)
    unique.push(pattern)
  }
  return unique
}
