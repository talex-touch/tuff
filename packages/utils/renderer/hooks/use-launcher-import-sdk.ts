import { useTuffTransport } from '../../transport'
import { createLauncherImportSdk } from '../../transport/sdk/domains/launcher-import'

export function useLauncherImportSdk() {
  const transport = useTuffTransport()
  return createLauncherImportSdk(transport)
}
