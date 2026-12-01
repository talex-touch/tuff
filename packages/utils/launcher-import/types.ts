export const LAUNCHER_SOURCE_IDS = [
  'alfred',
  'raycast',
  'utools',
  'rubick',
  'hapigo',
] as const

export type LauncherSourceId = (typeof LAUNCHER_SOURCE_IDS)[number]

export type ImportItemKind =
  | 'quicklink'
  | 'web-search'
  | 'snippet'
  | 'plugin-compatibility'

export type PluginCompatibilityLevel =
  | 'portable-direct'
  | 'needs-adapter'
  | 'unsupported-native'

export type ImportDegradedReason =
  | 'source-not-found'
  | 'path-not-readable'
  | 'symlink-escape-rejected'
  | 'file-size-limit-exceeded'
  | 'item-count-limit-exceeded'
  | 'encrypted-rayconfig'
  | 'encrypted-hapigo-store'
  | 'unsupported-binary-plist'
  | 'unsupported-archive-format'
  | 'malformed-config'
  | 'partial-parse-errors'
  | 'platform-default-unavailable'

export interface ImportWarning {
  code: string
  message: string
  sourcePath?: string
  itemId?: string
}

export interface RedactionSummary {
  redactedFieldCount: number
  skippedSecretItemCount: number
  redactedUrlParamCount: number
  matchedRules: string[]
}

export interface ImportedQuicklink {
  id: string
  fingerprint: string
  sourceId: LauncherSourceId
  kind: 'quicklink' | 'web-search'
  title: string
  url: string
  keyword?: string
  subtitle?: string
  tags: string[]
  icon?: string
  sourcePath?: string
  hadRedactedSecrets?: boolean
}

export type ImportedSnippetType = 'text' | 'code' | 'prompt' | 'template'

export interface ImportedSnippet {
  id: string
  fingerprint: string
  sourceId: LauncherSourceId
  title: string
  content: string
  keyword?: string
  collection?: string
  type: ImportedSnippetType
  language: string
  tags: string[]
  sourcePath?: string
  hadRedactedSecrets?: boolean
}

export type TuffFeatureCommandType =
  | 'match'
  | 'contain'
  | 'regex'
  | 'over'
  | 'image'
  | 'files'
  | 'directory'
  | 'window'

export interface TuffPluginFeatureSkeleton {
  id: string
  name: string
  desc: string
  keywords: string[]
  commands: Array<{
    type: TuffFeatureCommandType
    value: string | string[]
  }>
}

export interface TuffPluginManifestSkeleton {
  id: string
  name: string
  version: string
  sdkapi: number
  description: string
  author: string
  main: string
  activationKeywords: string[]
  features: TuffPluginFeatureSkeleton[]
}

export type PluginInstallEcosystem =
  | 'alfred-workflow'
  | 'raycast-extension'
  | 'raycast-script'
  | 'utools-plugin'
  | 'rubick-npm'
  | 'hapigo-extension'

export interface ImportedPluginInstallHint {
  ecosystem: PluginInstallEcosystem
  packageName?: string
  entrypoint?: string
  preload?: string
  runtimeMode?: string
}

export interface ImportedPluginCompatibility {
  id: string
  fingerprint: string
  sourceId: LauncherSourceId
  name: string
  sourceIdentifier: string
  version?: string
  description?: string
  author?: string
  compatibility: PluginCompatibilityLevel
  keywords: string[]
  reasons: string[]
  warnings: string[]
  detectedApis: string[]
  installHint?: ImportedPluginInstallHint
  tuffManifestSkeleton: TuffPluginManifestSkeleton
  sourcePath?: string
}

export interface ImportPreviewStats {
  totalScannedFiles: number
  totalItems: number
  quicklinkCount: number
  webSearchCount: number
  snippetCount: number
  pluginCount: number
  portablePluginCount: number
  adapterPluginCount: number
  unsupportedPluginCount: number
  truncated: boolean
}

export interface ImportPreviewReport {
  previewId: string
  sourceId: LauncherSourceId
  sourcePath: string
  createdAt: number
  expiresAt: number
  status: 'ready' | 'degraded' | 'failed'
  degradedReasons: ImportDegradedReason[]
  quicklinks: ImportedQuicklink[]
  snippets: ImportedSnippet[]
  plugins: ImportedPluginCompatibility[]
  redaction: RedactionSummary
  warnings: ImportWarning[]
  stats: ImportPreviewStats
}

export interface LauncherSourceCandidate {
  sourceId: LauncherSourceId
  detected: boolean
  status: 'available' | 'degraded' | 'missing'
  detectedPaths: string[]
  degradedReasons: ImportDegradedReason[]
  warnings: ImportWarning[]
  platform: string
}

export interface ApplyImportError {
  itemId?: string
  code: string
  message: string
}

export interface ApplyImportResult {
  success: boolean
  previewId: string
  sourceId: LauncherSourceId
  applied: {
    quicklinks: number
    webSearches: number
    snippets: number
    pluginsRecorded: number
  }
  skipped: {
    duplicates: number
    unselected: number
    invalidOrCapacity: number
    sensitiveBlocked: number
  }
  errors: ApplyImportError[]
  warnings: ImportWarning[]
}

export interface VirtualInputFile {
  relativePath: string
  text?: string
  bytes?: Uint8Array
  sizeBytes: number
}

export interface LauncherParserOptions {
  maxItems?: number
  gunzip?: (bytes: Uint8Array, maxOutputBytes: number) => Uint8Array
  maxDecompressedBytes?: number
}

export interface LauncherParseResult {
  sourceId: LauncherSourceId
  quicklinks: ImportedQuicklink[]
  snippets: ImportedSnippet[]
  plugins: ImportedPluginCompatibility[]
  degradedReasons: ImportDegradedReason[]
  warnings: ImportWarning[]
  redaction: RedactionSummary
  truncated: boolean
}

export const DEFAULT_MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024 // 10 MiB
export const DEFAULT_MAX_IMPORT_ITEMS = 2_000
export const DEFAULT_PREVIEW_TTL_MS = 15 * 60 * 1000
export const TUFF_IMPORT_MANIFEST_SDKAPI = 261130

export function isLauncherSourceId(value: unknown): value is LauncherSourceId {
  return (
    typeof value === 'string' &&
    (LAUNCHER_SOURCE_IDS as readonly string[]).includes(value)
  )
}
