import type {
  TxCardBackground,
  TxCardFx,
  TxCardFxOptions,
  TxCardProps,
  TxCardRefractionTone,
  TxCardShadow,
  TxCardSize,
  TxCardSurface,
  TxCardVariant,
} from './src/types'
import { withInstall } from '../../../utils/withInstall'
import TxCard from './src/TxCard.vue'
import { TX_CARD_DEFAULTS, TX_CARD_VARIANT_SPEC, TX_CARD_VARIANTS } from './src/types'

const Card = withInstall(TxCard)

export { Card, TX_CARD_DEFAULTS, TX_CARD_VARIANT_SPEC, TX_CARD_VARIANTS, TxCard }
export type {
  TxCardBackground,
  TxCardFx,
  TxCardFxOptions,
  TxCardProps,
  TxCardRefractionTone,
  TxCardShadow,
  TxCardSize,
  TxCardSurface,
  TxCardVariant,
}
export type TxCardInstance = InstanceType<typeof TxCard>

export default Card
