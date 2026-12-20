import type { RemoteCompanionSdk } from '@talex-touch/utils/transport/sdk/domains/remote-companion'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { createRemoteCompanionSdk } from '@talex-touch/utils/transport/sdk/domains/remote-companion'

export {
  createRemoteCompanionSdk,
  RemoteCompanionEvents,
  RemoteCompanionFailureCode
} from '@talex-touch/utils/transport/sdk/domains/remote-companion'

export type {
  ActivePairingSession,
  CompanionDevicePlatform,
  CompanionDeviceTransport,
  PairedMobileDevice,
  RemoteCompanionFailureCodeValue,
  RemoteCompanionSdk,
  RemoteCompanionState
} from '@talex-touch/utils/transport/sdk/domains/remote-companion'

export function useRemoteCompanionSdk(): RemoteCompanionSdk {
  const transport = useTuffTransport()
  return createRemoteCompanionSdk(transport)
}
