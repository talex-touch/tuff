// The Electron sandbox exposes a restricted preload `process`, so it is read directly here
// rather than through a global import.
import { installTransportPortHandoff } from '@talex-touch/utils/transport/port-handoff'
import { PLUGIN_BEFORE_CLOSE_EVENT } from '@talex-touch/utils/transport/sdk/constants'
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

interface PluginViewIdentityHandoffEvent {
  ports?: readonly MessagePort[]
}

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

function extractAliasFromHandoff(payload: unknown): string | null {
  if (typeof payload === 'string') {
    const trimmed = payload.trim()
    return trimmed.length > 0 ? trimmed : null
  }
  if (payload && typeof payload === 'object') {
    const alias = (payload as { alias?: unknown }).alias
    if (typeof alias === 'string' && alias.trim().length > 0) {
      return alias.trim()
    }
  }
  return null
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
 * Non-blocking capability identity handoff (#697 + Wave-1 async overhaul).
 *
 * The host mints a per-surface alias + bound MessagePort against `PluginActivationIdentity`
 * without ever placing credentials in `process.argv` and without blocking the plugin renderer
 * main thread on a synchronous IPC round-trip. Outbound `$channel.send` calls queue cleanly
 * until the host handoff lands (or fail closed if the host denies identity).
 */
const channel = createPluginViewChannel(pluginViewRendererIpcAdapter, {
  pendingIdentity: true,
  // Closing the view waits for this answer, and a page that never asked to hear it has nothing
  // to write first.
  answerUnhandled: [PLUGIN_BEFORE_CLOSE_EVENT]
})

let identityResolved = false
const onIdentityHandoff = (event: unknown, payload: unknown): void => {
  const handoffEvent = event as PluginViewIdentityHandoffEvent | undefined
  const transferredPort = handoffEvent?.ports?.length === 1 ? handoffEvent.ports[0] : null
  if (identityResolved) {
    if (transferredPort) {
      try {
        transferredPort.close()
      } catch {
        // Ignore close errors.
      }
    }
    return
  }

  identityResolved = true
  pluginViewRendererIpcAdapter.removeListener(PLUGIN_VIEW_NONCE_CHANNEL, onIdentityHandoff)

  const alias = extractAliasFromHandoff(payload)
  if (!alias) {
    if (transferredPort) {
      try {
        transferredPort.close()
      } catch {
        // Ignore close errors.
      }
    }
    channel.failIdentity('Trusted plugin views require a channel alias from the host.')
    return
  }

  channel.bindIdentity({ uniqueKey: alias, port: transferredPort })
}

pluginViewRendererIpcAdapter.on(PLUGIN_VIEW_NONCE_CHANNEL, onIdentityHandoff)
pluginViewRendererIpcAdapter.send(PLUGIN_VIEW_NONCE_CHANNEL, { async: true })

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
    pluginViewRendererIpcAdapter.removeListener(PLUGIN_VIEW_NONCE_CHANNEL, onIdentityHandoff)
    disposeEscapeAckBridge()
    disposeTransportPortHandoff()
    channel.destroy()
  },
  { once: true }
)
