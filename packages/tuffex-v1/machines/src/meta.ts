import type { TxSurfaceRole } from './vocab.js'

export interface TxComponentMeta {
  readonly name: string
  readonly tagName: string
  readonly category: 'action' | 'surface' | 'form' | 'navigation' | 'overlay' | 'feedback' | 'display' | 'layout' | 'typography'
  readonly surfaceRole: TxSurfaceRole
  readonly parts: readonly string[]
  readonly since: string
}

export function defineTxMeta<const T extends TxComponentMeta>(meta: T): Readonly<T> {
  return Object.freeze(meta)
}

export interface TxVariantsConfig<V extends Record<string, readonly string[]>> {
  readonly variants: V
  readonly defaultVariants: {
    readonly [K in keyof V]: V[K][number]
  }
}

export function defineTxVariants<const V extends Record<string, readonly string[]>>(
  config: TxVariantsConfig<V>,
): Readonly<TxVariantsConfig<V>> {
  return Object.freeze(config)
}
