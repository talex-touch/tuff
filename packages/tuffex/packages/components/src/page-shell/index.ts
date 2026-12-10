import type { PageShellMaxWidth, PageShellPadding, PageShellProps } from './src/types'
import { withInstall } from '../../../utils/withInstall'
import component from './src/TxPageShell.vue'
import { TX_PAGE_SHELL_DEFAULTS, TX_PAGE_SHELL_VARIANTS } from './src/types'

const TxPageShell = withInstall(component)

export { TX_PAGE_SHELL_DEFAULTS, TX_PAGE_SHELL_VARIANTS, TxPageShell }
export { TxPageShell as PageShell }
export type { PageShellMaxWidth, PageShellPadding, PageShellProps }
export type TxPageShellInstance = InstanceType<typeof component>

export default TxPageShell
