import type {
  TxSurfaceMode,
  TxSurfaceProviderConfig,
  TxSurfaceScope,
  TxValidationState,
} from '@talex-touch/tuffex-v1-machines'
import type { ReactNode } from 'react'
import { DEFAULT_SURFACE_CONFIG } from '@talex-touch/tuffex-v1-machines'
import { createContext, createElement, useContext, useMemo } from 'react'

export interface TxFieldContextValue {
  readonly controlId: string
  readonly validation: TxValidationState
  readonly describedBy?: string
}

const TxSurfaceContext = createContext<TxSurfaceProviderConfig>(DEFAULT_SURFACE_CONFIG)
export const TxFieldContext = createContext<TxFieldContextValue | null>(null)

export function useTxSurface(): TxSurfaceProviderConfig {
  return useContext(TxSurfaceContext)
}

export function useTxFieldContext(): TxFieldContextValue | null {
  return useContext(TxFieldContext)
}

export interface TxSurfaceProviderProps {
  mode?: TxSurfaceMode
  scope?: TxSurfaceScope
  children?: ReactNode
}

export function TxSurfaceProvider({
  mode = DEFAULT_SURFACE_CONFIG.mode,
  scope = DEFAULT_SURFACE_CONFIG.scope,
  children,
}: TxSurfaceProviderProps) {
  const value = useMemo<TxSurfaceProviderConfig>(() => ({ mode, scope }), [mode, scope])
  return createElement(TxSurfaceContext.Provider, { value }, children)
}
