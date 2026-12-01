import type {
  DataMosaicDigits,
  DataMosaicEmits,
  DataMosaicField,
  DataMosaicHandle,
  DataMosaicLabels,
  DataMosaicLayout,
  DataMosaicPalette,
  DataMosaicProps,
  DataMosaicRampName,
  DataMosaicSampling,
  DataMosaicSource,
  DataMosaicStage,
} from './src/types'
import { withInstall } from '../../../utils/withInstall'
import TxDataMosaic from './src/TxDataMosaic.vue'

const DataMosaic = withInstall(TxDataMosaic)

export { DataMosaic, TxDataMosaic }
export type {
  DataMosaicDigits,
  DataMosaicEmits,
  DataMosaicField,
  DataMosaicHandle,
  DataMosaicLabels,
  DataMosaicLayout,
  DataMosaicPalette,
  DataMosaicProps,
  DataMosaicRampName,
  DataMosaicSampling,
  DataMosaicSource,
  DataMosaicStage,
}
export { DATA_MOSAIC_DEFAULT_LABELS } from './src/types'
export type TxDataMosaicInstance = InstanceType<typeof TxDataMosaic>

export default DataMosaic
