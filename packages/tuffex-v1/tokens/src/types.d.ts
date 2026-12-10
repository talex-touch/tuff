export interface TokenColorPair {
  readonly light: string
  readonly dark: string
}
export type TokenValue = string | TokenColorPair
export declare const TOKENS: Readonly<Record<string, TokenValue>>
export declare const TOKENS_CSS: string
export default TOKENS
