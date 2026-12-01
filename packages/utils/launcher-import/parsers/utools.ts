import type {
  LauncherParseResult,
  LauncherParserOptions,
  VirtualInputFile,
} from '../types'
import { createParseCollector, decodeUtf8 } from '../compatibility'
import { normalizeSingleLine, sanitizeSlug } from '../fingerprint'
import { stripSensitiveObjectFields } from '../redactor'
import {
  analyzeUtoolsLikeCode,
  classifyUtoolsLikeCompatibility,
  extractUtoolsLikeFeatures,
  type RawUtoolsLikeManifest,
} from './utools-rubick-shared'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function getDirPrefix(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, '/')
  const idx = normalized.lastIndexOf('/')
  return idx >= 0 ? normalized.slice(0, idx + 1) : ''
}

function collectPluginSourceTexts(
  files: readonly VirtualInputFile[],
  dirPrefix: string,
  preloadFile?: string,
  mainFile?: string,
): string[] {
  const texts: string[] = []
  const targetNames = new Set<string>()
  if (preloadFile) targetNames.add(preloadFile.replace(/^\.?\//, '').toLowerCase())
  if (mainFile) targetNames.add(mainFile.replace(/^\.?\//, '').toLowerCase())

  for (const file of files) {
    const normalized = file.relativePath.replace(/\\/g, '/')
    if (!normalized.startsWith(dirPrefix)) continue
    const subPath = normalized.slice(dirPrefix.length).toLowerCase()
    if (
      targetNames.has(subPath) ||
      subPath.endsWith('.js') ||
      subPath.endsWith('.cjs') ||
      subPath.endsWith('.mjs') ||
      subPath.endsWith('.html')
    ) {
      texts.push(decodeUtf8(file))
    }
    else if (subPath.endsWith('.node')) {
      texts.push(subPath)
    }
  }
  return texts
}

/**
 * Pure parser for uTools plugin directories (`plugin.json` + optional preload/main scripts)
 * and exported uTools quicklink/snippet JSON payloads.
 */
export function parseUtoolsFiles(
  files: readonly VirtualInputFile[],
  options: LauncherParserOptions = {},
): LauncherParseResult {
  const collector = createParseCollector('utools', options.maxItems)

  for (const file of files) {
    const normalizedPath = file.relativePath.replace(/\\/g, '/')
    const lowerPath = normalizedPath.toLowerCase()
    const baseName = lowerPath.split('/').pop() || ''

    if (baseName === 'plugin.json') {
      let parsed: unknown
      try {
        parsed = JSON.parse(decodeUtf8(file))
      }
      catch {
        collector.addDegradedReason('malformed-config')
        collector.addWarning({
          code: 'malformed-utools-plugin-json',
          message: 'Failed to parse uTools plugin.json',
          sourcePath: file.relativePath,
        })
        continue
      }

      const cleaned = stripSensitiveObjectFields(parsed, collector.redaction)
      const manifest = asRecord(cleaned) as RawUtoolsLikeManifest | null
      if (!manifest) continue

      const dirPrefix = getDirPrefix(normalizedPath)
      const pluginName =
        normalizeSingleLine(manifest.pluginName ?? manifest.name, 120) || 'uTools Plugin'
      const version = normalizeSingleLine(manifest.version, 32) || '1.0.0'
      const description = normalizeSingleLine(manifest.description, 240)
      const author = normalizeSingleLine(manifest.author, 80)
      const mainEntry = normalizeSingleLine(manifest.main, 120)
      const preloadEntry = normalizeSingleLine(manifest.preload, 120)
      const pluginType = normalizeSingleLine(manifest.pluginType, 32).toLowerCase()

      const { features, keywords, warnings: featureWarnings } = extractUtoolsLikeFeatures(
        manifest.features,
      )
      const sourceTexts = collectPluginSourceTexts(files, dirPrefix, preloadEntry, mainEntry)
      const codeAnalysis = analyzeUtoolsLikeCode(sourceTexts)
      const classification = classifyUtoolsLikeCompatibility({
        sourceName: 'utools',
        hasPreload: Boolean(preloadEntry),
        pluginType: pluginType || undefined,
        hasMainEntry: Boolean(mainEntry),
        codeAnalysis,
      })

      collector.addPlugin({
        name: pluginName,
        sourceIdentifier: sanitizeSlug(pluginName, 'utools-plugin', 64),
        version,
        description,
        author,
        compatibility: classification.compatibility,
        keywords,
        reasons: classification.reasons,
        warnings: [...classification.warnings, ...featureWarnings],
        detectedApis: codeAnalysis.detectedApis,
        installHint: {
          ecosystem: 'utools-plugin',
          entrypoint: mainEntry || undefined,
          preload: preloadEntry || undefined,
        },
        features,
        main: mainEntry || 'index.js',
        sourcePath: file.relativePath,
      })
      continue
    }

    // Optional uTools exported quicklinks / snippets JSON (e.g. QuickCommand or backup JSON)
    if (lowerPath.endsWith('.json') && baseName !== 'package.json') {
      let parsed: unknown
      try {
        parsed = JSON.parse(decodeUtf8(file))
      }
      catch {
        continue
      }
      const cleaned = stripSensitiveObjectFields(parsed, collector.redaction)
      const root = asRecord(cleaned)
      if (!root) continue

      if (Array.isArray(root.quicklinks)) {
        for (const entry of root.quicklinks) {
          const rec = asRecord(entry)
          if (!rec || !rec.url) continue
          collector.addQuicklink({
            title: normalizeSingleLine(rec.title ?? rec.name, 120),
            url: String(rec.url),
            keyword: normalizeSingleLine(rec.keyword ?? rec.cmd, 48) || undefined,
            sourcePath: file.relativePath,
          })
        }
      }

      if (Array.isArray(root.snippets)) {
        for (const entry of root.snippets) {
          const rec = asRecord(entry)
          if (!rec) continue
          collector.addSnippet({
            title: normalizeSingleLine(rec.title ?? rec.name, 120),
            content: String(rec.content ?? rec.text ?? ''),
            keyword: normalizeSingleLine(rec.keyword ?? rec.cmd, 48) || undefined,
            sourcePath: file.relativePath,
          })
        }
      }
    }
  }

  return collector.finalize()
}
