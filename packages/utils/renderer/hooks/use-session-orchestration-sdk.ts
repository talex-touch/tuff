import { useTuffTransport } from '../../transport'
import { createSessionOrchestrationSdk } from '../../transport/sdk/domains/session-orchestration'

export function useSessionOrchestrationSdk() {
  const transport = useTuffTransport()
  return createSessionOrchestrationSdk(transport)
}
