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

function extractAuthor(raw: unknown): string {
  if (typeof raw === 'string') return normalizeSingleLine(raw, 80)
  const rec = asRecord(raw)
  if (rec && typeof rec.name === 'string') return normalizeSingleLine(rec.name, 80)
  return ''
}

function isRubickManifest(record: Record<string, unknown>): boolean {
  return Boolean(
    typeof record.pluginName === 'string' ||
      Array.isArray(record.features) ||
      typeof record.pluginType === 'string' ||
      typeof record.preload === 'string',
  )
}

function collectSiblingScripts(
  files: readonly VirtualInputFile[],
  dirPrefix: string | null,
  nestedPluginPrefixes: ReadonlySet<string>,
  preloadFile?: string,
  mainFile?: string,
): string[] {
  if (dirPrefix === null) return []

  const texts: string[] = []
  const targetNames = new Set<string>()
  if (preloadFile) targetNames.add(preloadFile.replace(/^\.?\//, '').toLowerCase())
  if (mainFile) targetNames.add(mainFile.replace(/^\.?\//, '').toLowerCase())

  for (const file of files) {
    const normalized = file.relativePath.replace(/\\/g, '/')
    if (!normalized.startsWith(dirPrefix)) continue

    // Exclude files owned by a distinct nested plugin directory
    let belongsToNestedPlugin = false
    for (const nestedPrefix of nestedPluginPrefixes) {
      if (
        nestedPrefix !== dirPrefix &&
        nestedPrefix.length > dirPrefix.length &&
        normalized.startsWith(nestedPrefix)
      ) {
        belongsToNestedPlugin = true
        break
      }
    }
    if (belongsToNestedPlugin) continue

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

function resolveRegistryPluginDirPrefix(
  files: readonly VirtualInputFile[],
  baseDirPrefix: string,
  npmName: string,
  pluginName: string,
): string | null {
  const candidates = new Set<string>()
  if (npmName && !npmName.includes('..')) {
    candidates.add(`${baseDirPrefix}${npmName}/`)
    candidates.add(`${baseDirPrefix}node_modules/${npmName}/`)
  }
  const slug = sanitizeSlug(pluginName, '', 64)
  if (slug) {
    candidates.add(`${baseDirPrefix}${slug}/`)
  }

  for (const prefix of candidates) {
    const lowerPrefix = prefix.toLowerCase()
    const matched = files.find(file =>
      file.relativePath.replace(/\\/g, '/').toLowerCase().startsWith(lowerPrefix),
    )
    if (matched) {
      return matched.relativePath.replace(/\\/g, '/').slice(0, prefix.length)
    }
  }
  return null
}

function recordRubickPlugin(
  manifest: Record<string, unknown> & RawUtoolsLikeManifest,
  sourcePath: string,
  files: readonly VirtualInputFile[],
  nestedPluginPrefixes: ReadonlySet<string>,
  collector: ReturnType<typeof createParseCollector>,
  isRegistryEntry: boolean,
): void {
  const npmName = normalizeSingleLine(manifest.name, 120)
  const pluginName =
    normalizeSingleLine(manifest.pluginName ?? manifest.name, 120) || 'Rubick Plugin'
  const version = normalizeSingleLine(manifest.version, 32) || '1.0.0'
  const description = normalizeSingleLine(manifest.description, 240)
  const author = extractAuthor(manifest.author)
  const mainEntry = normalizeSingleLine(manifest.main, 120)
  const preloadEntry = normalizeSingleLine(manifest.preload, 120)
  const pluginType = normalizeSingleLine(manifest.pluginType, 32).toLowerCase()

  const { features, keywords, warnings: featureWarnings } = extractUtoolsLikeFeatures(
    manifest.features,
  )
  const baseDirPrefix = getDirPrefix(sourcePath)
  const scriptDirPrefix = isRegistryEntry
    ? resolveRegistryPluginDirPrefix(files, baseDirPrefix, npmName, pluginName)
    : baseDirPrefix
  const sourceTexts = collectSiblingScripts(
    files,
    scriptDirPrefix,
    nestedPluginPrefixes,
    preloadEntry,
    mainEntry,
  )
  const codeAnalysis = analyzeUtoolsLikeCode(sourceTexts)
  const classification = classifyUtoolsLikeCompatibility({
    sourceName: 'rubick',
    hasPreload: Boolean(preloadEntry),
    pluginType: pluginType || undefined,
    hasMainEntry: Boolean(mainEntry),
    codeAnalysis,
  })

  collector.addPlugin({
    name: pluginName,
    sourceIdentifier: npmName || sanitizeSlug(pluginName, 'rubick-plugin', 64),
    version,
    description,
    author,
    compatibility: classification.compatibility,
    keywords,
    reasons: classification.reasons,
    warnings: [...classification.warnings, ...featureWarnings],
    detectedApis: codeAnalysis.detectedApis,
    installHint: {
      ecosystem: 'rubick-npm',
      packageName: npmName || undefined,
      entrypoint: mainEntry || undefined,
      preload: preloadEntry || undefined,
      runtimeMode: pluginType || undefined,
    },
    features,
    main: mainEntry || 'index.js',
    sourcePath,
  })
}

/**
 * Pure parser for Rubick plugins (`package.json` with Rubick `pluginName`/`features`/`preload`
 * metadata, plus optional `local-plugins.json` registry lists and quicklinks/snippets exports).
 * Shares the uTools/Rubick feature adapter model while preserving Rubick npm provenance.
 */
export function parseRubickFiles(
  files: readonly VirtualInputFile[],
  options: LauncherParserOptions = {},
): LauncherParseResult {
  const collector = createParseCollector('rubick', options.maxItems)

  // Track per-plugin directories so sibling/root scans never leak across plugin boundaries
  const pluginDirPrefixes = new Set<string>()
  for (const file of files) {
    const normalizedPath = file.relativePath.replace(/\\/g, '/')
    const baseName = normalizedPath.toLowerCase().split('/').pop() || ''
    if (baseName === 'package.json' || baseName === 'plugin.json') {
      pluginDirPrefixes.add(getDirPrefix(normalizedPath))
    }
  }

  for (const file of files) {
    const normalizedPath = file.relativePath.replace(/\\/g, '/')
    const lowerPath = normalizedPath.toLowerCase()
    const baseName = lowerPath.split('/').pop() || ''

    if (!lowerPath.endsWith('.json')) continue

    let parsed: unknown
    try {
      parsed = JSON.parse(decodeUtf8(file))
    }
    catch {
      collector.addDegradedReason('malformed-config')
      collector.addWarning({
        code: 'malformed-rubick-json',
        message: `Failed to parse Rubick JSON file "${baseName}"`,
        sourcePath: file.relativePath,
      })
      continue
    }

    const cleaned = stripSensitiveObjectFields(parsed, collector.redaction)

    // Rubick local-plugins.json / plugins.json array of plugin manifests
    if (Array.isArray(cleaned)) {
      for (const item of cleaned) {
        const rec = asRecord(item)
        if (rec && isRubickManifest(rec)) {
          recordRubickPlugin(rec, file.relativePath, files, pluginDirPrefixes, collector, true)
        }
      }
      continue
    }

    const root = asRecord(cleaned)
    if (!root) continue

    if ((baseName === 'package.json' || baseName === 'plugin.json') && isRubickManifest(root)) {
      recordRubickPlugin(root, file.relativePath, files, pluginDirPrefixes, collector, false)
      continue
    }

    if (Array.isArray(root.plugins)) {
      for (const item of root.plugins) {
        const rec = asRecord(item)
        if (rec && isRubickManifest(rec)) {
          recordRubickPlugin(rec, file.relativePath, files, pluginDirPrefixes, collector, true)
        }
      }
    }

    if (Array.isArray(root.quicklinks)) {
      for (const item of root.quicklinks) {
        const rec = asRecord(item)
        if (!rec || !rec.url) continue
        collector.addQuicklink({
          title: normalizeSingleLine(rec.title ?? rec.name, 120),
          url: String(rec.url),
          keyword: normalizeSingleLine(rec.keyword, 48) || undefined,
          sourcePath: file.relativePath,
        })
      }
    }

    if (Array.isArray(root.snippets)) {
      for (const item of root.snippets) {
        const rec = asRecord(item)
        if (!rec) continue
        collector.addSnippet({
          title: normalizeSingleLine(rec.title ?? rec.name, 120),
          content: String(rec.content ?? rec.text ?? ''),
          keyword: normalizeSingleLine(rec.keyword, 48) || undefined,
          sourcePath: file.relativePath,
        })
      }
    }
  }

  return collector.finalize()
}
