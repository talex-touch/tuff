import { useTuffTransport } from '../../transport'
import { createSecretVaultSdk } from '../../transport/sdk/domains/secret-vault'

export function useSecretVaultSdk() {
  const transport = useTuffTransport()
  return createSecretVaultSdk(transport)
}
