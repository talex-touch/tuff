import type {
  ApplyImportResult,
  ImportPreviewReport,
  LauncherSourceCandidate,
  LauncherSourceId,
} from '../../../launcher-import'
import type { ITuffTransport } from '../../types'
import { defineEvent } from '../../event/builder'

/**
 * Host-only Multi-Launcher Migration & Import domain SDK.
 *
 * Strictly explicit opt-in: no background disk scanning occurs on startup;
 * discovery and read-only preview happen only when the user initiates them
 * from Settings.
 */

export interface LauncherImportPreviewRequest {
  sourceId: LauncherSourceId
  customPath?: string
}

export interface LauncherImportApplyRequest {
  previewId: string
  selectedIds: string[]
}

export interface LauncherImportPickPathRequest {
  sourceId?: LauncherSourceId
}

export interface LauncherImportPickPathResult {
  canceled: boolean
  path?: string
}

export const LauncherImportEvents = {
  discoverSources: defineEvent('launcher-import')
    .module('api')
    .event('discover-sources')
    .define<void, LauncherSourceCandidate[]>(),
  previewImport: defineEvent('launcher-import')
    .module('api')
    .event('preview-import')
    .define<LauncherImportPreviewRequest, ImportPreviewReport>(),
  applyImport: defineEvent('launcher-import')
    .module('api')
    .event('apply-import')
    .define<LauncherImportApplyRequest, ApplyImportResult>(),
  pickSourcePath: defineEvent('launcher-import')
    .module('api')
    .event('pick-source-path')
    .define<LauncherImportPickPathRequest, LauncherImportPickPathResult>(),
} as const

export interface LauncherImportSdk {
  discoverSources: () => Promise<LauncherSourceCandidate[]>
  previewImport: (request: LauncherImportPreviewRequest) => Promise<ImportPreviewReport>
  applyImport: (request: LauncherImportApplyRequest) => Promise<ApplyImportResult>
  pickSourcePath: (request?: LauncherImportPickPathRequest) => Promise<LauncherImportPickPathResult>
}

export function createLauncherImportSdk(
  transport: Pick<ITuffTransport, 'send'>,
): LauncherImportSdk {
  return {
    discoverSources: () => transport.send(LauncherImportEvents.discoverSources, undefined),
    previewImport: request => transport.send(LauncherImportEvents.previewImport, request),
    applyImport: request => transport.send(LauncherImportEvents.applyImport, request),
    pickSourcePath: request => transport.send(LauncherImportEvents.pickSourcePath, request ?? {}),
  }
}
