import { withInstall } from '@talex-touch/tuffex/utils'
import TxTerminal from './src/TxTerminal.vue'

/**
 * TxTerminal — ANSI/Unicode terminal display without process or host privileges.
 *
 * @example
 * ```ts
 * import { TxTerminal } from '@talex-touch/tuffex-terminal/terminal'
 * // <TxTerminal read-only :lines="logs" />
 * // <TxTerminal @data="session.write" @resize="resizeSession" />
 * ```
 *
 * @public
 */
const Terminal = withInstall(TxTerminal)

export { Terminal, TxTerminal }
export { TERMINAL_DEFAULT_LABELS } from './src/types'
export type {
  TerminalData,
  TerminalEmits,
  TerminalInstance,
  TerminalLabels,
  TerminalPixelSize,
  TerminalProps,
  TerminalSize,
} from './src/types'
export {
  DEFAULT_TERMINAL_FONT_FAMILY,
  NERD_FONT_FALLBACK_STACK,
  resolveTerminalFontFamily,
} from './src/font-fallback'
export type TxTerminalInstance = InstanceType<typeof TxTerminal>
export default Terminal
