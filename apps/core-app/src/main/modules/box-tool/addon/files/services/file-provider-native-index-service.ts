export {
  FileProviderNativeBridge,
  validateDeferredWorkerEntries,
  type FileProviderNativeBridgeOptions
} from './native-index/file-provider-native-bridge'
export {
  FileProviderNativeIndexService,
  type FileProviderNativeIndexServiceDeps,
  type NativeIndexMutation
} from './native-index/file-provider-native-index-service'
export type { NativeFsDeltaSummary } from './native-index/native-index-fsevents'
export {
  NativeScanPolicy,
  buildNativeScanFilterOptions,
  hasExcludedPathSegment,
  isSearchableNativeEntry,
  resolveRelativeSearchPath,
  type CompatibleNativeScanFilterOptions
} from './native-index/native-scan-policy'
