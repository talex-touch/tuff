import { useTuffTransport } from '../../transport'
import { createRemoteCompanionSdk } from '../../transport/sdk/domains/remote-companion'

export function useRemoteCompanionSdk() {
  return createRemoteCompanionSdk(useTuffTransport())
}
