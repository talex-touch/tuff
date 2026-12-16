import type { InjectionKey } from 'vue'

export interface CoreBoxIconConfig {
  fileProtocol?: string
  urlResolver?: (source: string, type: 'url' | 'file') => string
  svgFetcher?: (url: string) => Promise<string>
}

export type TxIconConfig = CoreBoxIconConfig

export const TX_ICON_CONFIG_KEY: InjectionKey<CoreBoxIconConfig> = Symbol('tx-icon-config')
