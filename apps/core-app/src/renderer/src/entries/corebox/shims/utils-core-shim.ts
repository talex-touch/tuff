export { StorageList } from '@talex-touch/utils/common/storage/constants'
export { TuffInputType } from '@talex-touch/utils/core-box/tuff/tuff-dsl'
export { FileType, getFileTypeFromPath } from '@talex-touch/utils/common/utils/file'
export {
  CONTEXT_ACTIONS_PROVIDER_ID,
  normalizeCoreBoxContextActionsOpenRequest,
  toContextActionQuery
} from '@talex-touch/utils/core-box/context-actions'
export { resolveLastUsedAt } from '@talex-touch/utils/core-box/recommendation'
export { createRetrier } from '@talex-touch/utils/common/utils/time'
export { isLocalhostUrl } from '@talex-touch/utils/common/utils/index'
export {
  AppPreviewChannel,
  UPDATE_GITHUB_RELEASES_API,
  UpdateProviderType,
  resolveUpdateChannelLabel,
  shouldAcceptUpdateLifecycleSnapshot,
  splitUpdateTag
} from '@talex-touch/utils/types/update'
export { DownloadModule, DownloadPriority, DownloadStatus } from '@talex-touch/utils/types/download'

export const FREQUENT_MIN_EXECUTES_30 = 5
export const FREQUENT_MIN_ACTIVE_DAYS_30 = 3
