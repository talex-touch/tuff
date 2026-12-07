export interface QuicklinkPlaceholderSpec {
  /** Raw placeholder substring, e.g. `{argument name="Repo" default="tuff"}`. */
  raw: string
  kind: 'argument' | 'query' | 'clipboard' | 'date'
  name: string
  defaultValue?: string
  rawEncoding: boolean
  required: boolean
}

export interface QuicklinkEntry {
  id: string
  name: string
  keyword: string
  /** URL template supporting `{argument}` / `{query}` / `{argument name="..." default="..."}`. */
  urlTemplate: string
  /** Optional target application name (macOS `open -a <app>`) or validated executable/bundle id. */
  targetApp?: string
  icon?: string
  tags?: string[]
  enabled: boolean
  createdAt: number
  updatedAt: number
}

export interface QuicklinkCreateInput {
  id?: string
  name: string
  keyword: string
  urlTemplate: string
  targetApp?: string
  icon?: string
  tags?: string[]
  enabled?: boolean
}

export interface QuicklinkUpdatePatch {
  name?: string
  keyword?: string
  urlTemplate?: string
  targetApp?: string | null
  icon?: string | null
  tags?: string[]
  enabled?: boolean
}

export interface QuicklinkResolveResult {
  ok: boolean
  url?: string
  missingPlaceholders: QuicklinkPlaceholderSpec[]
  error?: string
}

export interface QuicklinkOpenResult {
  status: 'completed' | 'blocked' | 'failed'
  url?: string
  targetApp?: string
  reason?: string
}

export interface QuicklinkExportBundle {
  schemaVersion: 1
  kind: 'tuff-quicklinks-export'
  exportedAt: number
  count: number
  quicklinks: QuicklinkEntry[]
}

export interface QuicklinkImportResult {
  ok: boolean
  importedCount: number
  updatedCount: number
  skippedCount: number
  errors: string[]
}
