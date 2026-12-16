import type {
  ClipboardInputsMod,
  ContextActionsMod,
  SearchDivisionMod,
  SearchExecuteMod,
  SearchIndexRefreshMod
} from '~/modules/box/adapter/hooks/search-cold-loader'

let execMod: SearchExecuteMod | null = null
let execPromise: Promise<SearchExecuteMod> | null = null
export function getSearchExecuteSync(): SearchExecuteMod | null {
  return execMod
}
export function loadSearchExecute(): Promise<SearchExecuteMod> {
  if (execMod) return Promise.resolve(execMod)
  if (!execPromise) {
    execPromise = import('~/modules/box/adapter/hooks/useSearchExecute').then((m) => {
      execMod = m
      return m
    })
  }
  return execPromise
}

let divMod: SearchDivisionMod | null = null
let divPromise: Promise<SearchDivisionMod> | null = null
export function getSearchDivisionSync(): SearchDivisionMod | null {
  return divMod
}
export function loadSearchDivision(): Promise<SearchDivisionMod> {
  if (divMod) return Promise.resolve(divMod)
  if (!divPromise) {
    divPromise = import('~/modules/box/adapter/hooks/useSearchDivision').then((m) => {
      divMod = m
      return m
    })
  }
  return divPromise
}

let refreshMod: SearchIndexRefreshMod | null = null
let refreshPromise: Promise<SearchIndexRefreshMod> | null = null
export function getSearchIndexRefreshSync(): SearchIndexRefreshMod | null {
  return refreshMod
}
export function loadSearchIndexRefresh(): Promise<SearchIndexRefreshMod> {
  if (refreshMod) return Promise.resolve(refreshMod)
  if (!refreshPromise) {
    refreshPromise = import('~/modules/box/adapter/hooks/useSearchIndexRefresh').then((m) => {
      refreshMod = m
      return m
    })
  }
  return refreshPromise
}

let clipMod: ClipboardInputsMod | null = null
let clipPromise: Promise<ClipboardInputsMod> | null = null
export function getClipboardInputsSync(): ClipboardInputsMod | null {
  return clipMod
}
export function loadClipboardInputs(): Promise<ClipboardInputsMod> {
  if (clipMod) return Promise.resolve(clipMod)
  if (!clipPromise) {
    clipPromise = import('~/modules/box/adapter/hooks/clipboard-query-inputs').then((m) => {
      clipMod = m
      return m
    })
  }
  return clipPromise
}

let ctxMod: ContextActionsMod | null = null
let ctxPromise: Promise<ContextActionsMod> | null = null
export function getContextActionsSync(): ContextActionsMod | null {
  return ctxMod
}
export function loadContextActions(): Promise<ContextActionsMod> {
  if (ctxMod) return Promise.resolve(ctxMod)
  if (!ctxPromise) {
    ctxPromise = import('@talex-touch/utils/core-box/context-actions').then((m) => {
      ctxMod = m
      return m
    })
  }
  return ctxPromise
}
