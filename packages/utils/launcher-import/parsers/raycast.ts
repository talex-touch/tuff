import type {
  LauncherParseResult,
  LauncherParserOptions,
  PluginCompatibilityLevel,
  TuffPluginFeatureSkeleton,
  VirtualInputFile,
} from '../types'
import { DEFAULT_MAX_IMPORT_FILE_BYTES } from '../types'
import { createParseCollector, decodeUtf8 } from '../compatibility'
import { normalizeSingleLine, normalizeTags, sanitizeSlug } from '../fingerprint'
import { stripSensitiveObjectFields } from '../redactor'

const SCRIPT_COMMAND_EXTENSIONS = [
  '.sh',
  '.bash',
  '.zsh',
  '.py',
  '.js',
  '.mjs',
  '.ts',
  '.rb',
  '.applescript',
  '.swift',
]

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function isGzipBytes(bytes: Uint8Array | undefined): boolean {
  return Boolean(bytes && bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)
}

function looksBinaryOrEncryptedBytes(bytes: Uint8Array | undefined, text: string): boolean {
  if (bytes && bytes.length >= 4) {
    // Check non-UTF-8 / NUL bytes or Raycast encrypted header patterns
    let nonPrintable = 0
    const sampleLen = Math.min(bytes.length, 256)
    for (let i = 0; i < sampleLen; i += 1) {
      const b = bytes[i]!
      if (b === 0x00 || (b < 0x09) || (b > 0x0d && b < 0x20)) {
        nonPrintable += 1
      }
    }
    if (nonPrintable / sampleLen > 0.1) return true
  }
  const trimmed = text.trim()
  if (trimmed.length > 0 && !trimmed.startsWith('{') && !trimmed.startsWith('[')) {
    // Base64 or opaque encrypted blob inside .rayconfig
    if (/^[A-Za-z0-9+/=\s_-]{32,}$/.test(trimmed)) return true
  }
  return false
}

function isEncryptedEnvelopeObject(record: Record<string, unknown>): boolean {
  if (record.encrypted === true) return true
  const hasCipherMeta =
    typeof record.cipher === 'string' ||
    typeof record.ciphertext === 'string' ||
    typeof record.encryptedData === 'string' ||
    (typeof record.iv === 'string' && typeof record.salt === 'string')
  const hasPlaintextExport =
    Array.isArray(record.snippets) ||
    Array.isArray(record.quicklinks) ||
    Array.isArray(record.extensions) ||
    asRecord(record.data) !== null
  return hasCipherMeta && !hasPlaintextExport
}

function parseRaycastJsonPayload(
  rawObj: unknown,
  sourcePath: string,
  collector: ReturnType<typeof createParseCollector>,
): void {
  const root = asRecord(rawObj)
  if (!root) {
    collector.addDegradedReason('malformed-config')
    collector.addWarning({
      code: 'malformed-raycast-export',
      message: 'Raycast export root must be a JSON object or array',
      sourcePath,
    })
    return
  }

  if (isEncryptedEnvelopeObject(root)) {
    collector.addDegradedReason('encrypted-rayconfig')
    collector.addWarning({
      code: 'encrypted-rayconfig',
      message:
        'Encrypted .rayconfig cannot be decrypted automatically without user password; export unencrypted JSON or decrypt before importing',
      sourcePath,
    })
    return
  }

  const cleaned = stripSensitiveObjectFields(root, collector.redaction)
  const container = asRecord(cleaned.data) ?? cleaned

  // Quicklinks
  const rawQuicklinks = Array.isArray(container.quicklinks) ? container.quicklinks : []
  for (const item of rawQuicklinks) {
    const rec = asRecord(item)
    if (!rec) continue
    const url = String(rec.link ?? rec.url ?? '').trim()
    if (!url) continue
    collector.addQuicklink({
      title: normalizeSingleLine(rec.name ?? rec.title, 120),
      url,
      keyword: normalizeSingleLine(rec.alias ?? rec.keyword, 48) || undefined,
      subtitle: normalizeSingleLine(rec.openWith ?? rec.subtitle, 120) || undefined,
      tags: Array.isArray(rec.tags) ? rec.tags.map(t => String(t ?? '')) : [],
      sourcePath,
    })
  }

  // Snippets
  const rawSnippets = Array.isArray(container.snippets) ? container.snippets : []
  for (const item of rawSnippets) {
    const rec = asRecord(item)
    if (!rec) continue
    collector.addSnippet({
      title: normalizeSingleLine(rec.name ?? rec.title, 120),
      content: String(rec.text ?? rec.content ?? rec.snippet ?? ''),
      keyword: normalizeSingleLine(rec.keyword ?? rec.alias, 48) || undefined,
      tags: Array.isArray(rec.tags) ? rec.tags.map(t => String(t ?? '')) : [],
      sourcePath,
    })
  }

  // Extensions inventory
  const rawExtensions = Array.isArray(container.extensions) ? container.extensions : []
  for (const item of rawExtensions) {
    const rec = asRecord(item)
    if (!rec) continue
    const name = normalizeSingleLine(rec.title ?? rec.name, 120) || 'Raycast Extension'
    const extSlug = normalizeSingleLine(rec.name ?? rec.id ?? name, 120)
    const author = normalizeSingleLine(rec.author ?? rec.owner, 80)
    const version = normalizeSingleLine(rec.version, 32) || '1.0.0'
    const description = normalizeSingleLine(rec.description, 240)
    const rawCommands = Array.isArray(rec.commands) ? rec.commands : []

    const keywords: string[] = []
    const features: TuffPluginFeatureSkeleton[] = []
    let hasNativeSwift = false
    const detectedApis = new Set<string>(['@raycast/api'])

    for (let i = 0; i < rawCommands.length && features.length < 32; i += 1) {
      const cmd = asRecord(rawCommands[i])
      if (!cmd) continue
      const cmdName = normalizeSingleLine(cmd.title ?? cmd.name, 64) || `command-${i + 1}`
      const cmdId = sanitizeSlug(String(cmd.name ?? cmdName), `cmd-${i + 1}`, 40)
      const alias = normalizeSingleLine(cmd.alias ?? cmd.keyword, 48)
      const mode = normalizeSingleLine(cmd.mode, 32).toLowerCase()
      if (mode) detectedApis.add(`raycast.mode:${mode}`)
      if (cmd.language === 'swift' || mode === 'swift') hasNativeSwift = true

      const kws = normalizeTags([alias, cmdName, ...(Array.isArray(cmd.keywords) ? cmd.keywords : [])], 12)
      keywords.push(...kws)
      features.push({
        id: cmdId,
        name: cmdName,
        desc: normalizeSingleLine(cmd.description ?? cmdName, 160),
        keywords: kws.length > 0 ? kws : [cmdId],
        commands: [{ type: 'over', value: kws.length > 0 ? kws : [cmdId] }],
      })
    }

    const compatibility: PluginCompatibilityLevel = hasNativeSwift
      ? 'unsupported-native'
      : 'needs-adapter'

    collector.addPlugin({
      name,
      sourceIdentifier: extSlug,
      version,
      description,
      author,
      compatibility,
      keywords: normalizeTags(keywords, 24),
      reasons: hasNativeSwift ? ['macos-swift-extension'] : ['raycast-react-extension-api'],
      warnings: hasNativeSwift
        ? ['Raycast Swift native extension relies on macOS-only native runtime']
        : ['Raycast extensions depend on @raycast/api React components and require a Tuff plugin adapter'],
      detectedApis: Array.from(detectedApis).sort(),
      installHint: {
        ecosystem: 'raycast-extension',
        packageName: author ? `${author}/${extSlug}` : extSlug,
      },
      features,
      sourcePath,
    })
  }
}

function parseRaycastScriptCommand(
  file: VirtualInputFile,
  collector: ReturnType<typeof createParseCollector>,
): void {
  const text = decodeUtf8(file)
  if (!text.includes('@raycast.')) return

  const meta = new Map<string, string>()
  const lines = text.split(/\r?\n/).slice(0, 60)
  for (const line of lines) {
    const match = /^\s*(?:#|\/\/|--)\s*@raycast\.([a-zA-Z0-9_-]+)\s+(.+?)\s*$/.exec(line)
    if (match) {
      meta.set(match[1]!.toLowerCase(), match[2]!.trim())
    }
  }

  const title = meta.get('title')
  if (!title) return

  const mode = meta.get('mode') || 'fullOutput'
  const packageName = meta.get('packagename') || ''
  const description = meta.get('description') || ''
  const author = meta.get('author') || ''
  const rawKeywords = (meta.get('keywords') || '')
    .split(',')
    .map(item => item.trim())
    .filter(Boolean)
  const lowerPath = file.relativePath.toLowerCase()
  const isMacNative =
    lowerPath.endsWith('.applescript') ||
    lowerPath.endsWith('.swift') ||
    /\bosascript\b/i.test(lines.slice(0, 5).join('\n'))

  const compatibility: PluginCompatibilityLevel = isMacNative
    ? 'unsupported-native'
    : 'needs-adapter'

  const keywords = normalizeTags([title, packageName, ...rawKeywords], 16)
  collector.addPlugin({
    name: title,
    sourceIdentifier: packageName ? `${packageName}/${sanitizeSlug(title)}` : sanitizeSlug(title),
    version: meta.get('schemaversion') ? `${meta.get('schemaversion')}.0.0` : '1.0.0',
    description,
    author,
    compatibility,
    keywords,
    reasons: isMacNative ? ['raycast-macos-native-script'] : ['raycast-script-command'],
    warnings: isMacNative
      ? ['AppleScript/Swift script command is macOS-native and cannot run directly in Tuff']
      : [`Script command (mode=${mode}) requires wrapping into a Tuff plugin or QuickOps command`],
    detectedApis: [`raycast.script.mode:${mode}`],
    installHint: {
      ecosystem: 'raycast-script',
      packageName: packageName || undefined,
      entrypoint: file.relativePath,
      runtimeMode: mode,
    },
    sourcePath: file.relativePath,
  })
}

/**
 * Pure parser for Raycast `.rayconfig`, JSON exports, and `@raycast.*` Script Commands.
 */
export function parseRaycastFiles(
  files: readonly VirtualInputFile[],
  options: LauncherParserOptions = {},
): LauncherParseResult {
  const collector = createParseCollector('raycast', options.maxItems)
  const maxDecompressed = options.maxDecompressedBytes ?? DEFAULT_MAX_IMPORT_FILE_BYTES

  for (const file of files) {
    const lowerPath = file.relativePath.replace(/\\/g, '/').toLowerCase()

    if (lowerPath.endsWith('.rayconfig')) {
      let jsonText: string | null = null

      if (isGzipBytes(file.bytes)) {
        if (!options.gunzip) {
          collector.addDegradedReason('unsupported-archive-format')
          collector.addWarning({
            code: 'gzip-decompressor-unavailable',
            message: 'Gzipped .rayconfig requires host decompressor to inspect',
            sourcePath: file.relativePath,
          })
          continue
        }
        try {
          const inflated = options.gunzip(file.bytes!, maxDecompressed)
          if (inflated.byteLength > maxDecompressed) {
            collector.addDegradedReason('file-size-limit-exceeded')
            collector.addWarning({
              code: 'file-size-limit-exceeded',
              message: 'Decompressed .rayconfig exceeds maximum allowed size',
              sourcePath: file.relativePath,
            })
            continue
          }
          jsonText = new TextDecoder('utf-8', { fatal: false }).decode(inflated)
        }
        catch (error) {
          const code = (error as { code?: unknown } | null)?.code
          const message = error instanceof Error ? error.message : ''
          if (code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|too large/i.test(message)) {
            collector.addDegradedReason('file-size-limit-exceeded')
            collector.addWarning({
              code: 'file-size-limit-exceeded',
              message: 'Decompressed .rayconfig exceeds maximum allowed size',
              sourcePath: file.relativePath,
            })
          }
          else {
            collector.addDegradedReason('encrypted-rayconfig')
            collector.addWarning({
              code: 'encrypted-rayconfig',
              message: 'Failed to decompress .rayconfig; file may be encrypted or corrupted',
              sourcePath: file.relativePath,
            })
          }
          continue
        }
      }
      else {
        const rawText = decodeUtf8(file)
        if (looksBinaryOrEncryptedBytes(file.bytes, rawText)) {
          collector.addDegradedReason('encrypted-rayconfig')
          collector.addWarning({
            code: 'encrypted-rayconfig',
            message:
              'Binary or password-encrypted .rayconfig cannot be imported without user decryption; export unencrypted JSON instead',
            sourcePath: file.relativePath,
          })
          continue
        }
        jsonText = rawText
      }

      try {
        const parsed = JSON.parse(jsonText) as unknown
        parseRaycastJsonPayload(parsed, file.relativePath, collector)
      }
      catch {
        collector.addDegradedReason('encrypted-rayconfig')
        collector.addWarning({
          code: 'encrypted-rayconfig',
          message: '.rayconfig is not readable plaintext JSON (likely password-encrypted)',
          sourcePath: file.relativePath,
        })
      }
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
          code: 'malformed-raycast-json',
          message: 'Failed to parse Raycast JSON export',
          sourcePath: file.relativePath,
        })
        continue
      }

      // Raycast standalone snippets export can be a top-level array of `{ name, text, keyword }`
      if (Array.isArray(parsed)) {
        parseRaycastJsonPayload({ snippets: parsed }, file.relativePath, collector)
      }
      else {
        parseRaycastJsonPayload(parsed, file.relativePath, collector)
      }
      continue
    }

    if (SCRIPT_COMMAND_EXTENSIONS.some(ext => lowerPath.endsWith(ext))) {
      parseRaycastScriptCommand(file, collector)
    }
  }

  return collector.finalize()
}
