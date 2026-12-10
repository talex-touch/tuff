import type { TextTransformerProps } from './src/types'
import { withInstall } from '@talex-touch/tuffex/utils'
import TxTextTransformer from './src/TxTextTransformer.vue'

const TextTransformer = withInstall(TxTextTransformer)

export { TextTransformer, TxTextTransformer }
export type { TextTransformerProps }
export type TxTextTransformerInstance = InstanceType<typeof TxTextTransformer>

export default TextTransformer
