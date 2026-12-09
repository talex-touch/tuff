import type {
  EmptyStateAction,
  EmptyStateAlign,
  EmptyStateEmits,
  EmptyStateLayout,
  EmptyStatePreset,
  EmptyStateProps,
  EmptyStateSize,
  EmptyStateSurface,
  EmptyStateVariant,
} from './src/types'
import { withInstall } from '../../../utils/withInstall'
import component from './src/TxEmptyState.vue'
import { TX_EMPTY_STATE_DEFAULTS, TX_EMPTY_STATE_VARIANTS } from './src/types'

const TxEmptyState = withInstall(component)

export { TX_EMPTY_STATE_DEFAULTS, TX_EMPTY_STATE_VARIANTS, TxEmptyState }
export type {
  EmptyStateAction,
  EmptyStateAlign,
  EmptyStateEmits,
  EmptyStateLayout,
  EmptyStatePreset,
  EmptyStateProps,
  EmptyStateSize,
  EmptyStateSurface,
  EmptyStateVariant,
}
export type TxEmptyStateInstance = InstanceType<typeof component>

export default TxEmptyState
