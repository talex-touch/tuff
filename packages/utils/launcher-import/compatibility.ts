import type {
  ImportDegradedReason,
  ImportedPluginCompatibility,
  ImportedPluginInstallHint,
  ImportedQuicklink,
  ImportedSnippet,
  ImportedSnippetType,
  ImportWarning,
  LauncherParseResult,
  LauncherSourceId,
  PluginCompatibilityLevel,
  TuffPluginFeatureSkeleton,
  TuffPluginManifestSkeleton,
  VirtualInputFile,
} from './types'
import {
  DEFAULT_MAX_IMPORT_ITEMS,
  TUFF_IMPORT_MANIFEST_SDKAPI,
} from './types'
import {
  buildImportedItemId,
  buildSourceFingerprint,
  normalizeQueryPlaceholder,
  normalizeSingleLine,
  normalizeSnippetPlaceholders,
  normalizeTags,
  sanitizeSlug,
  stripControlChars,
} from './fingerprint'
import {
  RedactionAccumulator,
  redactTextSecrets,
  sanitizeSnippetPayload,
  scrubUrlSecrets,
} from './redactor'

export interface ParseCollector {
  readonly sourceId: LauncherSourceId
  readonly maxItems: number
  readonly redaction: RedactionAccumulator
  readonly quicklinks: ImportedQuicklink[]
  readonly snippets: ImportedSnippet[]
  readonly plugins: ImportedPluginCompatibility[]
  readonly warnings: ImportWarning[]
  addDegradedReason: (reason: ImportDegradedReason) => void
  addWarning: (warning: ImportWarning) => void
  addQuicklink: (input: {
    title?: string
    url: string
    keyword?: string
    subtitle?: string
    tags?: readonly string[]
    icon?: string
    sourcePath?: string
  }) => boolean
  addSnippet: (input: {
    title?: string
    content: string
    keyword?: string
    collection?: string
    type?: ImportedSnippetType
    language?: string
    tags?: readonly string[]
    sourcePath?: string
  }) => boolean
  addPlugin: (input: {
    name: string
    sourceIdentifier: string
    version?: string
    description?: string
    author?: string
    compatibility: PluginCompatibilityLevel
    keywords?: readonly string[]
    reasons?: readonly string[]
    warnings?: readonly string[]
    detectedApis?: readonly string[]
    installHint?: ImportedPluginInstallHint
    features?: readonly TuffPluginFeatureSkeleton[]
    main?: string
    sourcePath?: string
  }) => boolean
  finalize: () => LauncherParseResult
}

export function decodeUtf8(file: VirtualInputFile): string {
  if (typeof file.text === 'string') return file.text
  if (file.bytes) return new TextDecoder('utf-8', { fatal: false }).decode(file.bytes)
  return ''
}

export function buildTuffManifestSkeleton(input: {
  sourceId: LauncherSourceId
  name: string
  sourceIdentifier: string
  version?: string
  description?: string
  author?: string
  main?: string
  keywords?: readonly string[]
  features?: readonly TuffPluginFeatureSkeleton[]
}): TuffPluginManifestSkeleton {
  const slug = sanitizeSlug(input.sourceIdentifier || input.name, 'imported-plugin', 40)
  const keywords = normalizeTags(input.keywords ?? [], 16)
  const features: TuffPluginFeatureSkeleton[] =
    input.features && input.features.length > 0
      ? input.features.slice(0, 32)
      : [
          {
            id: `${slug}-main`,
            name: normalizeSingleLine(input.name, 64) || slug,
            desc: normalizeSingleLine(input.description || input.name, 120) || slug,
            keywords: keywords.length > 0 ? keywords : [slug],
            commands: [
              {
                type: 'over',
                value: keywords.length > 0 ? keywords : [slug],
              },
            ],
          },
        ]

  return {
    id: `imported.${input.sourceId}.${slug}`,
    name: `imported-${input.sourceId}-${slug}`,
    version: normalizeSingleLine(input.version || '0.1.0', 32) || '0.1.0',
    sdkapi: TUFF_IMPORT_MANIFEST_SDKAPI,
    description: normalizeSingleLine(input.description || `Imported from ${input.sourceId}`, 200),
    author: normalizeSingleLine(input.author || input.sourceId, 80) || input.sourceId,
    main: normalizeSingleLine(input.main || 'index.js', 120) || 'index.js',
    activationKeywords: keywords.length > 0 ? keywords : [slug],
    features,
  }
}

export function createParseCollector(
  sourceId: LauncherSourceId,
  maxItems = DEFAULT_MAX_IMPORT_ITEMS,
): ParseCollector {
  const safeMax = Number.isFinite(maxItems) && maxItems > 0 ? Math.trunc(maxItems) : DEFAULT_MAX_IMPORT_ITEMS
  const redaction = new RedactionAccumulator()
  const quicklinks: ImportedQuicklink[] = []
  const snippets: ImportedSnippet[] = []
  const plugins: ImportedPluginCompatibility[] = []
  const warnings: ImportWarning[] = []
  const degradedReasons = new Set<ImportDegradedReason>()
  const seenFingerprints = new Set<string>()
  let truncated = false

  const totalCount = () => quicklinks.length + snippets.length + plugins.length

  const checkCapacity = (sourcePath?: string): boolean => {
    if (totalCount() < safeMax) return true
    if (!truncated) {
      truncated = true
      degradedReasons.add('item-count-limit-exceeded')
      warnings.push({
        code: 'item-count-limit-exceeded',
        message: `Import preview capped at ${safeMax} items for source ${sourceId}`,
        sourcePath,
      })
    }
    return false
  }

  return {
    sourceId,
    maxItems: safeMax,
    redaction,
    quicklinks,
    snippets,
    plugins,
    warnings,

    addDegradedReason(reason) {
      degradedReasons.add(reason)
    },

    addWarning(warning) {
      warnings.push({
        ...warning,
        message: redactTextSecrets(warning.message).text,
      })
    },

    addQuicklink(input) {
      if (!checkCapacity(input.sourcePath)) return false

      const placeholderNormalized = normalizeQueryPlaceholder(input.url)
      const scrubbed = scrubUrlSecrets(placeholderNormalized.url)
      if (!scrubbed.url) {
        warnings.push({
          code: 'invalid-quicklink-url',
          message: `Skipped non-HTTP(S) or invalid URL entry "${normalizeSingleLine(redactTextSecrets(input.title ?? '').text, 48) || 'untitled'}"`,
          sourcePath: input.sourcePath,
        })
        return false
      }

      if (scrubbed.redactedParamCount > 0) {
        redaction.recordUrlParams(scrubbed.redactedParamCount, scrubbed.matchedRules)
      }
      if (scrubbed.hadCredentials) {
        redaction.recordField(['url-embedded-credentials'])
      }
      if (scrubbed.hadTextSecrets) {
        redaction.recordField(scrubbed.matchedRules)
      }

      const titleRedacted = redactTextSecrets(input.title ?? '')
      if (titleRedacted.redacted) {
        redaction.recordField(titleRedacted.matchedRules, titleRedacted.matchCount)
      }
      const subtitleRedacted = redactTextSecrets(input.subtitle ?? '')
      if (subtitleRedacted.redacted) {
        redaction.recordField(subtitleRedacted.matchedRules, subtitleRedacted.matchCount)
      }
      const keywordRedacted = redactTextSecrets(input.keyword ?? '')
      if (keywordRedacted.redacted) {
        redaction.recordField(keywordRedacted.matchedRules, keywordRedacted.matchCount)
      }

      const kind: 'quicklink' | 'web-search' = scrubbed.url.includes('{query}')
        ? 'web-search'
        : 'quicklink'

      const fallbackTitle = (() => {
        try {
          return new URL(scrubbed.url.replaceAll('{query}', 'q')).hostname
        }
        catch {
          return scrubbed.url.slice(0, 64)
        }
      })()

      const title = normalizeSingleLine(titleRedacted.text, 120) || fallbackTitle
      const keyword = normalizeSingleLine(keywordRedacted.text, 48) || undefined
      const subtitle = normalizeSingleLine(subtitleRedacted.text, 160) || undefined
      const tags = normalizeTags([
        `launcher:${sourceId}`,
        ...(keyword ? [`kw:${keyword}`] : []),
        ...(input.tags ?? []),
      ])

      const fingerprint = buildSourceFingerprint(sourceId, kind, [
        scrubbed.url,
        keyword ?? '',
        title,
      ])
      if (seenFingerprints.has(fingerprint)) return false
      seenFingerprints.add(fingerprint)

      const hadRedactedSecrets =
        scrubbed.redactedParamCount > 0 ||
        scrubbed.hadCredentials ||
        scrubbed.hadTextSecrets ||
        titleRedacted.redacted ||
        subtitleRedacted.redacted ||
        keywordRedacted.redacted

      quicklinks.push({
        id: buildImportedItemId(sourceId, kind === 'web-search' ? 'ws' : 'ql', fingerprint),
        fingerprint,
        sourceId,
        kind,
        title,
        url: scrubbed.url,
        ...(keyword ? { keyword } : {}),
        ...(subtitle ? { subtitle } : {}),
        tags,
        ...(input.icon ? { icon: normalizeSingleLine(input.icon, 120) } : {}),
        ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
        ...(hadRedactedSecrets ? { hadRedactedSecrets: true } : {}),
      })
      return true
    },

    addSnippet(input) {
      if (!checkCapacity(input.sourcePath)) return false

      const rawContent = stripControlChars(normalizeSnippetPlaceholders(String(input.content ?? ''))).trim()
      if (!rawContent) return false

      const rawTitle = normalizeSingleLine(input.title || rawContent.slice(0, 48), 120)
      const sanitized = sanitizeSnippetPayload(rawTitle, rawContent)
      if (sanitized.action === 'skip') {
        redaction.recordSkippedItem(sanitized.matchedRules)
        warnings.push({
          code: 'secret-snippet-skipped',
          message: `Skipped snippet "${normalizeSingleLine(sanitized.title, 48) || 'untitled'}" containing sensitive credentials`,
          sourcePath: input.sourcePath,
        })
        return false
      }

      if (sanitized.redacted) {
        redaction.recordField(sanitized.matchedRules)
      }

      const keywordRedacted = redactTextSecrets(input.keyword ?? '')
      if (keywordRedacted.redacted) {
        redaction.recordField(keywordRedacted.matchedRules, keywordRedacted.matchCount)
      }

      const title = normalizeSingleLine(sanitized.title, 120) || 'Imported Snippet'
      const content = sanitized.content.slice(0, 64 * 1024)
      const keyword = normalizeSingleLine(keywordRedacted.text, 48) || undefined
      const collection = normalizeSingleLine(input.collection ?? '', 64) || undefined
      const type: ImportedSnippetType =
        input.type === 'code' || input.type === 'prompt' || input.type === 'template'
          ? input.type
          : content.includes('{{clipboard}}')
            ? 'template'
            : 'text'
      const language = normalizeSingleLine(input.language ?? '', 64)
      const tags = normalizeTags([
        `launcher:${sourceId}`,
        ...(collection ? [collection] : []),
        ...(keyword ? [keyword] : []),
        ...(input.tags ?? []),
      ])

      const fingerprint = buildSourceFingerprint(sourceId, 'snippet', [
        title,
        keyword ?? '',
        content,
      ])
      if (seenFingerprints.has(fingerprint)) return false
      seenFingerprints.add(fingerprint)

      snippets.push({
        id: buildImportedItemId(sourceId, 'sn', fingerprint),
        fingerprint,
        sourceId,
        title,
        content,
        ...(keyword ? { keyword } : {}),
        ...(collection ? { collection } : {}),
        type,
        language,
        tags,
        ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
        ...(sanitized.redacted || keywordRedacted.redacted ? { hadRedactedSecrets: true } : {}),
      })
      return true
    },

    addPlugin(input) {
      if (!checkCapacity(input.sourcePath)) return false

      const nameRedacted = redactTextSecrets(input.name)
      const descRedacted = redactTextSecrets(input.description ?? '')
      if (nameRedacted.redacted) {
        redaction.recordField(nameRedacted.matchedRules, nameRedacted.matchCount)
      }
      if (descRedacted.redacted) {
        redaction.recordField(descRedacted.matchedRules, descRedacted.matchCount)
      }

      const name = normalizeSingleLine(nameRedacted.text, 120) || 'Unnamed Plugin'
      const sourceIdentifier = normalizeSingleLine(input.sourceIdentifier, 160) || sanitizeSlug(name, 'plugin')
      const version = normalizeSingleLine(input.version ?? '', 32) || undefined
      const description = normalizeSingleLine(descRedacted.text, 240) || undefined
      const author = normalizeSingleLine(input.author ?? '', 80) || undefined
      const keywords = normalizeTags(input.keywords ?? [], 24)
      const reasons = normalizeTags(input.reasons ?? [], 16)
      const pluginWarnings = (input.warnings ?? [])
        .map(w => normalizeSingleLine(redactTextSecrets(w).text, 240))
        .filter(Boolean)
      const detectedApis = normalizeTags(input.detectedApis ?? [], 24)

      const fingerprint = buildSourceFingerprint(sourceId, 'plugin', [
        sourceIdentifier,
        name,
        version ?? '',
      ])
      if (seenFingerprints.has(fingerprint)) return false
      seenFingerprints.add(fingerprint)

      const tuffManifestSkeleton = buildTuffManifestSkeleton({
        sourceId,
        name,
        sourceIdentifier,
        version,
        description,
        author,
        main: input.main,
        keywords,
        features: input.features,
      })

      plugins.push({
        id: buildImportedItemId(sourceId, 'pl', fingerprint),
        fingerprint,
        sourceId,
        name,
        sourceIdentifier,
        ...(version ? { version } : {}),
        ...(description ? { description } : {}),
        ...(author ? { author } : {}),
        compatibility: input.compatibility,
        keywords,
        reasons,
        warnings: pluginWarnings,
        detectedApis,
        ...(input.installHint ? { installHint: input.installHint } : {}),
        tuffManifestSkeleton,
        ...(input.sourcePath ? { sourcePath: input.sourcePath } : {}),
      })
      return true
    },

    finalize() {
      return {
        sourceId,
        quicklinks,
        snippets,
        plugins,
        degradedReasons: Array.from(degradedReasons),
        warnings,
        redaction: redaction.toSummary(),
        truncated,
      }
    },
  }
}
