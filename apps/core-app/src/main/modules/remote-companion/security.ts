import type { HandlerContext } from '@talex-touch/utils/transport/main'

export function assertHostOwned(context: HandlerContext): void {
  const pluginId = context?.plugin?.name
  if (pluginId)
    throw new Error(`[RemoteCompanion] Plugin '${pluginId}' cannot control remote companion`)
}
