import type {
  LauncherParseResult,
  LauncherParserOptions,
  PluginCompatibilityLevel,
  VirtualInputFile,
} from '../types'
import { createParseCollector, decodeUtf8 } from '../compatibility'
import { normalizeSingleLine, normalizeTags, sanitizeSlug } from '../fingerprint'
import { parseXmlPlist } from '../plist'
import { stripSensitiveObjectFields } from '../redactor'

const ENCRYPTED_STORE_EXTENSIONS = [
  '.db',
  '.sqlite',
  '.sqlite3',
  '.realm',
  '.hapigodb',
  '.enc',
  '.vault',
]

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function isSqliteOrBinaryStore(bytes: Uint8Array | undefined, lowerPath: string): boolean {
  if (ENCRYPTED_STORE_EXTENSIONS.some(ext => lowerPath.endsWith(ext))) {
    return true
  }
  if (!bytes || bytes.length < 16) return false

  // Standard SQLite 3 magic header "SQLite format 3\0"
  const magic = new TextDecoder('ascii').decode(bytes.subarray(0, 16))
  if (magic.startsWith('SQLite format 3')) {
    return true
  }

  // High-entropy / binary proprietary DB blob (not JSON / XML)
  let controlBytes = 0
  const sampleLen = Math.min(bytes.length, 128)
  for (let i = 0; i < sampleLen; i += 1) {
    const b = bytes[i]!
    if (b === 0x00 || (b < 0x09) || (b > 0x0d && b < 0x20)) {
      controlBytes += 1
    }
  }
  return controlBytes / sampleLen > 0.15
}

function parseHapiGoObject(
  raw: unknown,
  sourcePath: string,
  collector: ReturnType<typeof createParseCollector>,
): void {
  const root = asRecord(raw)
  if (!root) {
    collector.addDegradedReason('malformed-config')
    collector.addWarning({
      code: 'malformed-hapigo-config',
      message: 'HapiGo configuration root must be an object',
      sourcePath,
    })
    return
  }

  if (root.encrypted === true || typeof root.ciphertext === 'string' || typeof root.encryptedStore === 'string') {
    collector.addDegradedReason('encrypted-hapigo-store')
    collector.addWarning({
      code: 'encrypted-hapigo-store',
      message:
        'HapiGo store is encrypted and cannot be read directly; export unencrypted JSON or XML plist from HapiGo settings',
      sourcePath,
    })
    return
  }

  const cleaned = stripSensitiveObjectFields(root, collector.redaction)
  const container = asRecord(cleaned.data) ?? cleaned

  // Custom web searches
  const webSearchLists = [
    container.webSearches,
    container.customSearches,
    container.searchEngines,
  ]
  for (const list of webSearchLists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const rec = asRecord(item)
      if (!rec) continue
      if (rec.enabled === false) continue
      const url = String(rec.urlTemplate ?? rec.url ?? rec.link ?? '').trim()
      if (!url) continue
      collector.addQuicklink({
        title: normalizeSingleLine(rec.title ?? rec.name, 120),
        url,
        keyword: normalizeSingleLine(rec.keyword ?? rec.shortcut ?? rec.alias, 48) || undefined,
        tags: Array.isArray(rec.tags) ? rec.tags.map(t => String(t ?? '')) : [],
        sourcePath,
      })
    }
  }

  // Static quicklinks / shortcuts / bookmarks
  const quicklinkLists = [
    container.quicklinks,
    container.shortcuts,
    container.bookmarks,
  ]
  for (const list of quicklinkLists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const rec = asRecord(item)
      if (!rec) continue
      if (rec.enabled === false) continue
      const url = String(rec.url ?? rec.link ?? rec.target ?? '').trim()
      if (!url) continue
      collector.addQuicklink({
        title: normalizeSingleLine(rec.title ?? rec.name, 120),
        url,
        keyword: normalizeSingleLine(rec.keyword ?? rec.shortcut ?? rec.alias, 48) || undefined,
        subtitle: normalizeSingleLine(rec.subtitle ?? rec.description, 160) || undefined,
        tags: Array.isArray(rec.tags) ? rec.tags.map(t => String(t ?? '')) : [],
        sourcePath,
      })
    }
  }

  // Snippets / text expansions
  const snippetLists = [
    container.snippets,
    container.textExpansions,
  ]
  for (const list of snippetLists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const rec = asRecord(item)
      if (!rec) continue
      collector.addSnippet({
        title: normalizeSingleLine(rec.title ?? rec.name, 120),
        content: String(rec.content ?? rec.text ?? rec.value ?? ''),
        keyword: normalizeSingleLine(rec.keyword ?? rec.abbreviation ?? rec.shortcut, 48) || undefined,
        collection: normalizeSingleLine(rec.group ?? rec.category ?? rec.collection, 64) || undefined,
        tags: Array.isArray(rec.tags) ? rec.tags.map(t => String(t ?? '')) : [],
        sourcePath,
      })
    }
  }

  // Extension entries
  const extensionLists = [
    container.extensions,
    container.plugins,
    container.workflows,
  ]
  for (const list of extensionLists) {
    if (!Array.isArray(list)) continue
    for (const item of list) {
      const rec = asRecord(item)
      if (!rec) continue
      const name = normalizeSingleLine(rec.name ?? rec.title, 120) || 'HapiGo Extension'
      const identifier =
        normalizeSingleLine(rec.bundleId ?? rec.id ?? rec.identifier, 160) ||
        sanitizeSlug(name, 'hapigo-ext')
      const runtime = normalizeSingleLine(rec.runtime ?? rec.type, 40).toLowerCase()
      const version = normalizeSingleLine(rec.version, 32) || '1.0.0'
      const description = normalizeSingleLine(rec.description, 240)
      const author = normalizeSingleLine(rec.author, 80)
      const keywords = normalizeTags([
        rec.keyword,
        ...(Array.isArray(rec.keywords) ? rec.keywords : []),
      ], 16)

      let compatibility: PluginCompatibilityLevel = 'needs-adapter'
      const reasons: string[] = []
      const warnings: string[] = []

      if (runtime === 'native' || runtime === 'swift' || runtime === 'applescript' || runtime === 'macos-app') {
        compatibility = 'unsupported-native'
        reasons.push('hapigo-macos-native-extension')
        warnings.push('HapiGo macOS native extension cannot run directly inside Tuff')
      }
      else if (runtime === 'web' || runtime === 'url' || runtime === 'quicklink') {
        compatibility = 'portable-direct'
        reasons.push('hapigo-web-trigger')
      }
      else {
        compatibility = 'needs-adapter'
        reasons.push('hapigo-extension-api')
        warnings.push('HapiGo extension requires porting triggers and actions to Tuff Plugin SDK')
      }

      collector.addPlugin({
        name,
        sourceIdentifier: identifier,
        version,
        description,
        author,
        compatibility,
        keywords,
        reasons,
        warnings,
        detectedApis: runtime ? [`hapigo.runtime:${runtime}`] : ['hapigo.extension'],
        installHint: {
          ecosystem: 'hapigo-extension',
          packageName: identifier,
          runtimeMode: runtime || undefined,
        },
        sourcePath,
      })
    }
  }
}

/**
 * Pure parser for HapiGo exported JSON/XML plist configs, returning explicit
 * `encrypted-hapigo-store` or `unsupported-binary-plist` diagnostics for proprietary stores.
 */
export function parseHapiGoFiles(
  files: readonly VirtualInputFile[],
  options: LauncherParserOptions = {},
): LauncherParseResult {
  const collector = createParseCollector('hapigo', options.maxItems)

  for (const file of files) {
    const lowerPath = file.relativePath.replace(/\\/g, '/').toLowerCase()

    if (lowerPath.endsWith('.plist')) {
      const parsed = parseXmlPlist(decodeUtf8(file), file.bytes)
      if (!parsed.ok) {
        collector.addDegradedReason(parsed.reason)
        collector.addWarning({
          code: parsed.reason,
          message: parsed.message,
          sourcePath: file.relativePath,
        })
        continue
      }
      parseHapiGoObject(parsed.value, file.relativePath, collector)
      continue
    }

    if (isSqliteOrBinaryStore(file.bytes, lowerPath)) {
      collector.addDegradedReason('encrypted-hapigo-store')
      collector.addWarning({
        code: 'encrypted-hapigo-store',
        message:
          'Proprietary or encrypted HapiGo local database detected; export JSON or XML plist from HapiGo to import',
        sourcePath: file.relativePath,
      })
      continue
    }

    if (lowerPath.endsWith('.json')) {
      let parsed: unknown
      try {
        parsed = JSON.parse(decodeUtf8(file))
      }
      catch {
        collector.addDegradedReason('malformed-config')
        collector.addWarning({
          code: 'malformed-hapigo-json',
          message: 'Failed to parse HapiGo JSON export',
          sourcePath: file.relativePath,
        })
        continue
      }
      parseHapiGoObject(parsed, file.relativePath, collector)
    }
  }

  return collector.finalize()
}
