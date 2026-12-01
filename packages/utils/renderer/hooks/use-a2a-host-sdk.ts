import { useTuffTransport } from '../../transport'
import { createA2aHostSdk } from '../../transport/sdk/domains/a2a-host'

export function useA2aHostSdk() {
  const transport = useTuffTransport()
  return createA2aHostSdk(transport)
}
