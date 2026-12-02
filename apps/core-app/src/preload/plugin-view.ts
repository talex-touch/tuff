// The Electron sandbox exposes a restricted preload `process`, so it is read directly here
// rather than through a global import.
import { installTransportPortHandoff, PluginEvents } from '@talex-touch/utils/transport'
import { contextBridge } from 'electron'
import {
  PLUGIN_VIEW_ESCAPE_ACK_CHANNEL,
  PLUGIN_VIEW_NONCE_CHANNEL
} from '../shared/ipc/raw-channel'
import { pluginViewRendererIpcAdapter } from '../shared/ipc/plugin-view-renderer-adapter'
import { parsePluginViewBootstrapArgument } from '../shared/plugin-view-bridge'
import {
  applyPluginViewThemeToDocument,
  resolvePluginViewThemeState
} from '../shared/plugin-view-theme'
import { createPluginViewChannel } from './plugin-view-channel'

function detectPrefersDark(): boolean {
  try {
    return typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)').matches
      : false
  } catch {
    return false
  }
}

function applyTheme(themeStyle: unknown): void {
  const apply = (): void => {
    const state = resolvePluginViewThemeState(themeStyle, detectPrefersDark())
    applyPluginViewThemeToDocument(document, state)
  }

  // Apply synchronously when documentElement is already available to eliminate light/dark flash
  // before first paint, and re-apply once DOMContentLoaded completes in case the page replaces head.
  if (document.documentElement) {
    apply()
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', apply, { once: true })
  }
}

function installEscapeAckBridge(): () => void {
  const onKeyDownCapture = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || event.repeat || event.metaKey || event.ctrlKey || event.altKey) {
      return
    }
    const composing = event.isComposing
    window.setTimeout(() => {
      pluginViewRendererIpcAdapter.send(PLUGIN_VIEW_ESCAPE_ACK_CHANNEL, {
        handled: composing || event.defaultPrevented
      })
    }, 0)
  }

  window.addEventListener('keydown', onKeyDownCapture, true)
  return () => {
    window.removeEventListener('keydown', onKeyDownCapture, true)
  }
}

if (!process.contextIsolated) {
  throw new Error('Trusted plugin views require context isolation.')
}

const disposeTransportPortHandoff = installTransportPortHandoff(
  pluginViewRendererIpcAdapter,
  window
)
const bootstrap = parsePluginViewBootstrapArgument(process.argv)

/**
 * The channel alias for this surface (#697).
 *
 * It is fetched rather than read out of `process.argv` because command-line arguments of a
 * renderer are readable by any unprivileged process on the machine, and this used to be the
 * plugin's real long-lived channel key. The main process mints a per-surface nonce when it
 * registers the webContents — before any content loads — so the answer is always ready here.
 */
const channelAlias = pluginViewRendererIpcAdapter.sendSync(PLUGIN_VIEW_NONCE_CHANNEL)
if (typeof channelAlias !== 'string' || !channelAlias) {
  // Not recoverable: without an alias every message this surface sends is unattributable, and
  // continuing would leave a plugin page that silently receives nothing.
  throw new Error('Trusted plugin views require a channel alias from the host.')
}

const channel = createPluginViewChannel(pluginViewRendererIpcAdapter, {
  uniqueKey: channelAlias,
  // Closing the view waits for this answer, and a page that never asked to hear it has nothing
  // to write first.
  answerUnhandled: [PluginEvents.lifecycleSignal.beforeClose.toEventName()]
})

const publicChannel = Object.freeze({
  regChannel: channel.regChannel,
  unRegChannel: channel.unRegChannel,
  send: channel.send
})

contextBridge.exposeInMainWorld(
  '$plugin',
  Object.freeze({ ...bootstrap.plugin, bridgeVersion: bootstrap.bridgeVersion })
)
contextBridge.exposeInMainWorld(
  '$config',
  Object.freeze({ themeStyle: bootstrap.config.themeStyle })
)
contextBridge.exposeInMainWorld('$channel', publicChannel)

applyTheme(bootstrap.config.themeStyle)
const disposeEscapeAckBridge = installEscapeAckBridge()

// `pagehide`, not `beforeunload`: a page can cancel the unload - a form with unsaved changes asks
// first - and must keep a working channel when it stays.
window.addEventListener(
  'pagehide',
  () => {
    disposeEscapeAckBridge()
    disposeTransportPortHandoff()
    channel.destroy()
  },
  { once: true }
)
