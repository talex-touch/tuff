import type { AttachmentChipProps, AttachmentTrayEmits, AttachmentTrayPreviewProps, AttachmentTrayProps } from './src/types'
import { withInstall } from '@talex-touch/tuffex/utils'
import TxAttachmentChip from './src/TxAttachmentChip.vue'
import TxAttachmentTray from './src/TxAttachmentTray.vue'

const AttachmentTray = withInstall(TxAttachmentTray)
const AttachmentChip = withInstall(TxAttachmentChip)

export { AttachmentChip, AttachmentTray, TxAttachmentChip, TxAttachmentTray }
export { formatSize } from './src/format-size'
export type { AttachmentChipProps, AttachmentTrayEmits, AttachmentTrayPreviewProps, AttachmentTrayProps }
export type TxAttachmentTrayInstance = InstanceType<typeof TxAttachmentTray>

export default AttachmentTray
