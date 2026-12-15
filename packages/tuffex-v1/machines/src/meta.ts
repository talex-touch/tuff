import type { TxSurfaceRole } from './vocab.js'

export interface TxComponentMeta {
  readonly name: string
  readonly tagName: string
  readonly category: 'action' | 'surface' | 'form' | 'navigation' | 'overlay' | 'feedback' | 'display' | 'layout' | 'typography'
  readonly surfaceRole: TxSurfaceRole
  readonly parts: readonly string[]
  readonly propEnums?: Readonly<Record<string, readonly string[]>>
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

export type TxV1VerticalId = 'fx' | 'ai' | 'charts' | 'editors' | 'terminal'

export interface TxV1VerticalComponentMeta {
  readonly name: string
  readonly tagName: string
  readonly vertical: TxV1VerticalId
  readonly packageName: `@talex-touch/tuffex-v1-${TxV1VerticalId}`
  readonly category: TxV1VerticalId
  readonly surfaceRole: TxSurfaceRole
  readonly parts: readonly string[]
  readonly propEnums?: Readonly<Record<string, readonly string[]>>
  readonly description: string
  readonly since: string
}

export interface TxV1VerticalPackageMeta {
  readonly id: TxV1VerticalId
  readonly packageName: `@talex-touch/tuffex-v1-${TxV1VerticalId}`
  readonly layer: 2
  readonly version: string
  readonly license: 'MIT'
  readonly description: string
  readonly dependencies: readonly string[]
  readonly components: readonly TxV1VerticalComponentMeta[]
}

export function defineTxVerticalComponentMeta<const T extends TxV1VerticalComponentMeta>(
  meta: T,
): Readonly<T> {
  return Object.freeze(meta)
}

export function defineTxVerticalPackageMeta<const T extends TxV1VerticalPackageMeta>(
  meta: T,
): Readonly<T> {
  return Object.freeze(meta)
}
