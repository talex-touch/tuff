import { useTuffTransport } from '@talex-touch/utils/transport'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'

type ArgMapper = Record<string, string | undefined>

function readRole(): ArgMapper {
  const cached = (window as Window & { $argMapper?: ArgMapper }).$argMapper
  if (cached && Object.keys(cached).length > 0) return cached

  const api = (
    window as Window & {
      api?: {
        getStartupContextSnapshot?: () => {
          role?: {
            touchType?: string
            coreType?: string
            assistantType?: string
            metaOverlay?: boolean
          }
        }
      }
    }
  ).api
  const role = api?.getStartupContextSnapshot?.()?.role
  if (role && typeof role === 'object') {
    const out: ArgMapper = {}
    if (role.touchType) out.touchType = role.touchType
    if (role.coreType) out.coreType = role.coreType
    if (role.assistantType) out.assistantType = role.assistantType
    if (typeof role.metaOverlay === 'boolean') out.metaOverlay = role.metaOverlay ? 'true' : 'false'
    if (Object.keys(out).length > 0) {
      ;(window as Window & { $argMapper?: ArgMapper }).$argMapper = out
      return out
    }
  }

  const out: ArgMapper = {}
  const argv: string[] = (globalThis as { process?: { argv?: string[] } }).process?.argv ?? []
  for (const arg of argv) {
    if (!arg.startsWith('--') || !arg.includes('=')) continue
    const eq = arg.indexOf('=')
    const key = arg.slice(2, eq).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase())
    if (key) out[key] = arg.slice(eq + 1)
  }
  if (Object.keys(out).length > 0) {
    ;(window as Window & { $argMapper?: ArgMapper }).$argMapper = out
  }
  return out
}

export function useArgMapper(): ArgMapper {
  return readRole()
}
export function useTouchType(): string | undefined {
  return readRole().touchType
}
export function useCoreType(): string | undefined {
  return readRole().coreType
}
export function useAssistantType(): string | undefined {
  return readRole().assistantType
}
export function useWindowRole() {
  const m = readRole()
  return {
    touchType: m.touchType,
    coreType: m.coreType,
    assistantType: m.assistantType,
    metaOverlay: m.metaOverlay === 'true'
  }
}
export function isCoreBox(): boolean {
  return readRole().touchType === 'core-box'
}
export function isMainWindow(): boolean {
  return readRole().touchType === 'main'
}
export function isDivisionBox(): boolean {
  const m = readRole()
  return m.touchType === 'core-box' && m.coreType === 'division-box'
}
export function isOmniPanel(): boolean {
  const m = readRole()
  return m.touchType === 'core-box' && m.coreType === 'omni-panel'
}
export function isMetaOverlay(): boolean {
  return readRole().metaOverlay === 'true'
}
export function isAssistantWindow(): boolean {
  return readRole().touchType === 'assistant'
}
export function isVoiceDockWindow(): boolean {
  const m = readRole()
  return m.touchType === 'assistant' && m.assistantType === 'voice-dock'
}

export function useAppSdk() {
  const transport = useTuffTransport()
  return {
    openExternal: (url: string) =>
      transport.send(defineRawEvent<unknown, unknown>('app:system:open-external'), { url }),
    showInFolder: (filePath: string, options?: { reveal?: boolean }) =>
      transport.send(defineRawEvent<unknown, unknown>('app:system:show-in-folder'), {
        path: filePath,
        ...(options?.reveal !== undefined ? { reveal: options.reveal } : {})
      }),
    openApp: (options: { appName?: string; path?: string }) =>
      transport.send(defineRawEvent<unknown, unknown>('app:system:open-app'), options),
    readFile: (filePath: string) =>
      transport.send(defineRawEvent<unknown, unknown>('app:system:read-file'), { source: filePath })
  }
}

export function usePermissionSdk() {
  const transport = useTuffTransport()
  return {
    grant: (payload: unknown) =>
      transport.send(defineRawEvent<unknown, unknown>('permission:grant'), payload),
    revoke: (payload: unknown) =>
      transport.send(defineRawEvent<unknown, unknown>('permission:revoke'), payload),
    check: (payload: unknown) =>
      transport.send(defineRawEvent<unknown, unknown>('permission:check'), payload)
  }
}

export function useDownloadSdk() {
  const transport = useTuffTransport()
  return {
    addTask: (request: unknown) =>
      transport.send(defineRawEvent<unknown, unknown>('download:task:add'), request),
    getTaskStatus: (payload: unknown) =>
      transport.send(defineRawEvent<unknown, unknown>('download:task:get-status'), payload),
    onTaskCompleted: (handler: (task: unknown) => void) =>
      transport.on(defineRawEvent<unknown, void>('download:push:task-completed'), handler),
    onTaskFailed: (handler: (task: unknown) => void) =>
      transport.on(defineRawEvent<unknown, void>('download:push:task-failed'), handler),
    onTaskUpdated: (handler: (task: unknown) => void) =>
      transport.on(defineRawEvent<unknown, void>('download:push:task-updated'), handler)
  }
}

export function useNetworkSdk() {
  const transport = useTuffTransport()
  return {
    request: <T = unknown>(req: unknown) =>
      transport.send(defineRawEvent<unknown, T>('network:request'), req),
    readText: (source: string, options?: Record<string, unknown>) =>
      transport.send(defineRawEvent<unknown, unknown>('network:read-text'), {
        source,
        ...(options ?? {})
      })
  }
}

export function useSettingsSdk() {
  const transport = useTuffTransport()
  return {
    deviceIdle: {
      getSettings: () =>
        transport.send(defineRawEvent<void, unknown>('app:device-idle:settings.get'))
    }
  }
}
