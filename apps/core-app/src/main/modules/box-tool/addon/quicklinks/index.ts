import path from 'node:path'
import { app } from 'electron'
import { QuicklinksProvider } from './quicklink-provider'
import { QuicklinkStore } from './quicklink-store'

function resolveDefaultQuicklinksPath(): string | null {
  try {
    const userData = typeof app?.getPath === 'function' ? app.getPath('userData') : ''
    return userData ? path.join(userData, 'quicklinks.json') : null
  } catch {
    return null
  }
}

export const quicklinkStore = new QuicklinkStore({
  storagePath: resolveDefaultQuicklinksPath
})

export const quicklinksProvider = new QuicklinksProvider(quicklinkStore)

export * from './quicklink-types'
export * from './quicklink-template'
export * from './quicklink-launcher'
export { QuicklinkStore } from './quicklink-store'
export { QuicklinksProvider } from './quicklink-provider'
