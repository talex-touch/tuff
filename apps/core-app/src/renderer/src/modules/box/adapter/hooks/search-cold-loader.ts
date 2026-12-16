import * as contextActions from '@talex-touch/utils/core-box/context-actions'
import * as clipboardInputs from './clipboard-query-inputs'
import * as searchDivision from './useSearchDivision'
import * as searchExecute from './useSearchExecute'
import * as searchIndexRefresh from './useSearchIndexRefresh'

export type SearchExecuteMod = typeof searchExecute
export type SearchDivisionMod = typeof searchDivision
export type SearchIndexRefreshMod = typeof searchIndexRefresh
export type ClipboardInputsMod = typeof clipboardInputs
export type ContextActionsMod = typeof contextActions

export function getSearchExecuteSync(): SearchExecuteMod | null {
  return searchExecute
}
export function loadSearchExecute(): Promise<SearchExecuteMod> {
  return Promise.resolve(searchExecute)
}

export function getSearchDivisionSync(): SearchDivisionMod | null {
  return searchDivision
}
export function loadSearchDivision(): Promise<SearchDivisionMod> {
  return Promise.resolve(searchDivision)
}

export function getSearchIndexRefreshSync(): SearchIndexRefreshMod | null {
  return searchIndexRefresh
}
export function loadSearchIndexRefresh(): Promise<SearchIndexRefreshMod> {
  return Promise.resolve(searchIndexRefresh)
}

export function getClipboardInputsSync(): ClipboardInputsMod | null {
  return clipboardInputs
}
export function loadClipboardInputs(): Promise<ClipboardInputsMod> {
  return Promise.resolve(clipboardInputs)
}

export function getContextActionsSync(): ContextActionsMod | null {
  return contextActions
}
export function loadContextActions(): Promise<ContextActionsMod> {
  return Promise.resolve(contextActions)
}
