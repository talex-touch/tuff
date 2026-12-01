import type {
  LauncherParseResult,
  LauncherParserOptions,
  PluginCompatibilityLevel,
  TuffPluginFeatureSkeleton,
  VirtualInputFile,
} from '../types'
import { createParseCollector, decodeUtf8 } from '../compatibility'
import { normalizeSingleLine, normalizeTags, sanitizeSlug } from '../fingerprint'
import { parseXmlPlist, type PlistValue } from '../plist'
import { stripSensitiveObjectFields } from '../redactor'

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function getCollectionName(relativePath: string): string | undefined {
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean)
  const snippetsIdx = parts.findIndex(part => part.toLowerCase() === 'snippets')
  if (snippetsIdx >= 0 && parts.length > snippetsIdx + 2) {
    return parts[snippetsIdx + 1]
  }
  return undefined
}

function parseAlfredSnippetJson(
  file: VirtualInputFile,
  collector: ReturnType<typeof createParseCollector>,
  collectionPrefixMap: Map<string, { prefix: string; suffix: string }>,
): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(decodeUtf8(file))
  }
  catch {
    collector.addDegradedReason('partial-parse-errors')
    collector.addWarning({
      code: 'malformed-alfred-snippet',
      message: 'Failed to parse Alfred snippet JSON file',
      sourcePath: file.relativePath,
    })
    return
  }

  const cleaned = stripSensitiveObjectFields(parsed, collector.redaction)
  const root = asRecord(cleaned)
  if (!root) return

  // Single Alfred snippet JSON: { alfredsnippet: { snippet, uid, name, keyword } }
  const alfredSnippet = asRecord(root.alfredsnippet)
  if (alfredSnippet) {
    const collection = getCollectionName(file.relativePath)
    const affix = collection ? collectionPrefixMap.get(collection.toLowerCase()) : undefined
    const rawKeyword = normalizeSingleLine(alfredSnippet.keyword, 48)
    const keyword = rawKeyword
      ? `${affix?.prefix ?? ''}${rawKeyword}${affix?.suffix ?? ''}`
      : undefined
    collector.addSnippet({
      title: normalizeSingleLine(alfredSnippet.name, 120),
      content: String(alfredSnippet.snippet ?? ''),
      keyword,
      collection,
      sourcePath: file.relativePath,
    })
    return
  }

  // Exported bundle format: { snippets: [...], customSites / webSearches: [...] }
  if (Array.isArray(root.snippets)) {
    for (const item of root.snippets) {
      const rec = asRecord(item)
      if (!rec) continue
      collector.addSnippet({
        title: normalizeSingleLine(rec.name ?? rec.title, 120),
        content: String(rec.snippet ?? rec.content ?? rec.text ?? ''),
        keyword: normalizeSingleLine(rec.keyword, 48) || undefined,
        collection: normalizeSingleLine(rec.collection, 64) || undefined,
        sourcePath: file.relativePath,
      })
    }
  }

  const customSites = asRecord(root.customSites)
  if (customSites) {
    parseCustomSitesMap(customSites, file.relativePath, collector)
  }
  if (Array.isArray(root.webSearches)) {
    for (const item of root.webSearches) {
      const rec = asRecord(item)
      if (!rec) continue
      if (rec.enabled === false) continue
      const url = String(rec.url ?? '')
      if (!url) continue
      collector.addQuicklink({
        title: normalizeSingleLine(rec.text ?? rec.title ?? rec.name, 120),
        url,
        keyword: normalizeSingleLine(rec.keyword, 48) || undefined,
        sourcePath: file.relativePath,
      })
    }
  }
}

function parseCustomSitesMap(
  customSites: Record<string, unknown>,
  sourcePath: string,
  collector: ReturnType<typeof createParseCollector>,
): void {
  for (const entry of Object.values(customSites)) {
    const rec = asRecord(entry)
    if (!rec) continue
    if (rec.enabled === false) continue
    const url = String(rec.url ?? '').trim()
    if (!url) continue
    collector.addQuicklink({
      title: normalizeSingleLine(rec.text ?? rec.title ?? rec.name, 120),
      url,
      keyword: normalizeSingleLine(rec.keyword, 48) || undefined,
      sourcePath,
    })
  }
}

function parseAlfredWebSearchPlist(
  file: VirtualInputFile,
  plistValue: PlistValue,
  collector: ReturnType<typeof createParseCollector>,
): void {
  const cleaned = stripSensitiveObjectFields(plistValue, collector.redaction)
  const root = asRecord(cleaned)
  if (!root) return

  const customSites = asRecord(root.customSites)
  if (customSites) {
    parseCustomSitesMap(customSites, file.relativePath, collector)
  }
}

function parseAlfredWorkflowPlist(
  file: VirtualInputFile,
  plistValue: PlistValue,
  collector: ReturnType<typeof createParseCollector>,
): void {
  const cleaned = stripSensitiveObjectFields(plistValue, collector.redaction)
  const root = asRecord(cleaned)
  if (!root) return

  // Strip workflow environment variables so secrets never leak into compatibility inventory
  const rawVariables = asRecord(root.variables)
  if (rawVariables && Object.keys(rawVariables).length > 0) {
    collector.redaction.recordField(['alfred-workflow-variables'], Object.keys(rawVariables).length)
  }

  const name = normalizeSingleLine(root.name, 120) || 'Alfred Workflow'
  const bundleId = normalizeSingleLine(root.bundleid, 160) || sanitizeSlug(name, 'alfred-workflow')
  const description = normalizeSingleLine(root.description, 240)
  const author = normalizeSingleLine(root.createdby, 80)
  const version = normalizeSingleLine(root.version, 32) || '1.0.0'
  const objects = Array.isArray(root.objects) ? root.objects : []

  const keywords: string[] = []
  const detectedApis = new Set<string>()
  const features: TuffPluginFeatureSkeleton[] = []
  const warnings: string[] = []
  const reasons: string[] = []

  let hasNativeAppleScript = false
  let hasScriptExecution = false
  let hasOpenUrlOnly = false
  let openUrlCandidate: { title: string; url: string; keyword?: string } | null = null

  for (let i = 0; i < objects.length; i += 1) {
    const obj = asRecord(objects[i])
    if (!obj) continue
    const objType = normalizeSingleLine(obj.type, 120)
    const config = asRecord(obj.config)
    if (objType) detectedApis.add(objType)

    const kw = normalizeSingleLine(config?.keyword, 48)
    const objTitle = normalizeSingleLine(config?.title ?? config?.text, 100)
    if (kw) {
      keywords.push(kw)
      features.push({
        id: sanitizeSlug(`${bundleId}-${kw}-${i}`, `wf-${i + 1}`, 40),
        name: objTitle || name,
        desc: normalizeSingleLine(config?.subtext ?? description ?? name, 160),
        keywords: [kw],
        commands: [{ type: 'over', value: [kw] }],
      })
    }

    if (
      objType.includes('applescript') ||
      objType.includes('nsapplescript') ||
      objType.includes('systemcommand') ||
      (typeof config?.script === 'string' && /\bosascript\b/i.test(config.script))
    ) {
      hasNativeAppleScript = true
    }
    else if (
      objType.includes('scriptfilter') ||
      objType.includes('action.script') ||
      objType.includes('runscript')
    ) {
      hasScriptExecution = true
    }
    else if (objType.includes('openurl')) {
      hasOpenUrlOnly = true
      const rawUrl = String(config?.url ?? '').trim()
      if (rawUrl && !openUrlCandidate) {
        openUrlCandidate = {
          title: objTitle || name,
          url: rawUrl,
          keyword: kw || undefined,
        }
      }
    }
  }

  let compatibility: PluginCompatibilityLevel
  if (hasNativeAppleScript) {
    compatibility = 'unsupported-native'
    reasons.push('macos-applescript')
    warnings.push('Workflow invokes macOS AppleScript/NSAppleScript which is not portable to Tuff plugins')
  }
  else if (hasScriptExecution) {
    compatibility = 'needs-adapter'
    reasons.push('alfred-script-workflow')
    warnings.push('Workflow executes external scripts/script filters; port logic to a Tuff plugin feature')
  }
  else if (hasOpenUrlOnly || keywords.length > 0) {
    compatibility = 'portable-direct'
    reasons.push('keyword-url-trigger')
  }
  else {
    compatibility = 'needs-adapter'
    reasons.push('alfred-workflow-graph')
    warnings.push('Workflow graph has no simple keyword-URL mapping; review manifest skeleton manually')
  }

  if (root.disabled === true) {
    warnings.push('Workflow is currently disabled in Alfred')
  }

  // If the workflow is a pure portable keyword -> openurl trigger, surface its URL as quicklink too
  if (compatibility === 'portable-direct' && openUrlCandidate) {
    collector.addQuicklink({
      title: openUrlCandidate.title,
      url: openUrlCandidate.url,
      keyword: openUrlCandidate.keyword ?? keywords[0],
      tags: ['alfred-workflow'],
      sourcePath: file.relativePath,
    })
  }

  collector.addPlugin({
    name,
    sourceIdentifier: bundleId,
    version,
    description,
    author,
    compatibility,
    keywords: normalizeTags(keywords, 24),
    reasons,
    warnings,
    detectedApis: Array.from(detectedApis).sort(),
    installHint: {
      ecosystem: 'alfred-workflow',
      packageName: bundleId,
    },
    features,
    sourcePath: file.relativePath,
  })
}

/**
 * Pure parser for Alfred (`Alfred.alfredpreferences` trees or exported plist/JSON files).
 */
export function parseAlfredFiles(
  files: readonly VirtualInputFile[],
  options: LauncherParserOptions = {},
): LauncherParseResult {
  const collector = createParseCollector('alfred', options.maxItems)

  // First pass: collect snippet collection prefix/suffix metadata from snippets/<collection>/info.plist
  const collectionAffixes = new Map<string, { prefix: string; suffix: string }>()
  for (const file of files) {
    const normalizedPath = file.relativePath.replace(/\\/g, '/').toLowerCase()
    if (normalizedPath.includes('snippets/') && normalizedPath.endsWith('/info.plist')) {
      const parsed = parseXmlPlist(decodeUtf8(file), file.bytes)
      if (parsed.ok) {
        const rec = asRecord(parsed.value)
        const collection = getCollectionName(file.relativePath)
        if (collection && rec) {
          collectionAffixes.set(collection.toLowerCase(), {
            prefix: normalizeSingleLine(rec.snippetkeywordprefix, 16),
            suffix: normalizeSingleLine(rec.snippetkeywordsuffix, 16),
          })
        }
      }
      else {
        collector.addDegradedReason(parsed.reason)
        collector.addWarning({
          code: parsed.reason,
          message: parsed.message,
          sourcePath: file.relativePath,
        })
      }
    }
  }

  // Second pass: parse snippets, custom web searches, and workflow info.plists
  for (const file of files) {
    const normalizedPath = file.relativePath.replace(/\\/g, '/').toLowerCase()

    if (normalizedPath.endsWith('.json')) {
      parseAlfredSnippetJson(file, collector, collectionAffixes)
      continue
    }

    if (normalizedPath.endsWith('.plist')) {
      if (normalizedPath.includes('snippets/') && normalizedPath.endsWith('/info.plist')) {
        continue
      }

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

      const root = asRecord(parsed.value)
      if (!root) continue

      if (normalizedPath.includes('websearch') || root.customSites) {
        parseAlfredWebSearchPlist(file, parsed.value, collector)
      }
      else if (normalizedPath.includes('workflows/') || root.bundleid || Array.isArray(root.objects)) {
        parseAlfredWorkflowPlist(file, parsed.value, collector)
      }
    }
  }

  return collector.finalize()
}
