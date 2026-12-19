import { useTuffTransport } from '@talex-touch/utils/transport'
import { reactive, toRaw, unref } from 'vue'
import { makeEvent } from './event-factory'

const STORAGE_APP_SETTING = 'app-setting.ini'
const STORAGE_OPENERS = 'openers.json'

const storageAppGet = /*#__PURE__*/ makeEvent<{ key: string }, unknown>('storage:app:get')
const storageAppSave = /*#__PURE__*/ makeEvent<
  { key: string; value: unknown; clear?: boolean },
  void
>('storage:app:save')
const storageAppUpdated = /*#__PURE__*/ makeEvent<
  void,
  AsyncIterable<{ name?: string; key?: string }>
>('storage:app:updated', { stream: { enabled: true } })

function mergeDeep(target: Record<string, unknown>, source: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(source)) {
    if (
      value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      target[key] &&
      typeof target[key] === 'object' &&
      !Array.isArray(target[key])
    ) {
      mergeDeep(target[key] as Record<string, unknown>, value as Record<string, unknown>)
    } else if (value !== undefined) {
      target[key] = value
    }
  }
}

export const appSetting = reactive<Record<string, unknown>>({
  animation: {
    listItemStagger: false,
    resultTransition: false,
    coreBoxResize: true,
    autoDisableOnLowBattery: true
  },
  betaFeatures: {
    coreBoxWidgets: false
  },
  coreBox: {
    customPlaceholder: '',
    quickSelectAction: 'execute',
    widgets: {
      hidden: false,
      maskTitles: false,
      cards: []
    }
  },
  diagnostics: {
    verboseLogs: false
  },
  lang: {
    followSystem: true,
    locale: 'zh-CN'
  },
  recommendation: {
    enabled: true
  },
  searchEngine: {
    logsEnabled: false
  },
  tools: {
    autoClear: 300,
    autoHide: true,
    autoPaste: {
      enable: true,
      time: 180
    }
  },
  beginner: {
    init: true
  },
  dev: {
    developerMode: false
  }
})

export const openers = reactive<Record<string, unknown>>({})

let hydrated = false
let hydrationPromise: Promise<void> | null = null
let subscribed = false

function ensureHydration(): Promise<void> {
  if (hydrationPromise) return hydrationPromise
  const transport = useTuffTransport()

  if (!subscribed) {
    subscribed = true
    try {
      void transport.stream(storageAppUpdated, undefined, {
        onData(payload) {
          if (!payload || typeof payload !== 'object') return
          if (payload.name === STORAGE_APP_SETTING || payload.key === STORAGE_APP_SETTING) {
            void transport
              .send(storageAppGet, { key: STORAGE_APP_SETTING })
              .then((next) => {
                if (next && typeof next === 'object') {
                  mergeDeep(appSetting, next as Record<string, unknown>)
                }
              })
              .catch(() => {})
          } else if (payload.name === STORAGE_OPENERS || payload.key === STORAGE_OPENERS) {
            void transport
              .send(storageAppGet, { key: STORAGE_OPENERS })
              .then((next) => {
                if (next && typeof next === 'object') {
                  Object.assign(openers, next as Record<string, unknown>)
                }
              })
              .catch(() => {})
          }
        }
      })
    } catch {
      // fallback if stream is unavailable
    }
  }

  hydrationPromise = Promise.all([
    transport
      .send(storageAppGet, { key: STORAGE_APP_SETTING })
      .then((data) => {
        if (data && typeof data === 'object') {
          mergeDeep(appSetting, data as Record<string, unknown>)
        }
      })
      .catch(() => {}),
    transport
      .send(storageAppGet, { key: STORAGE_OPENERS })
      .then((data) => {
        if (data && typeof data === 'object') {
          Object.assign(openers, data as Record<string, unknown>)
        }
      })
      .catch(() => {})
  ]).then(() => {
    hydrated = true
  })

  return hydrationPromise
}

export const appSettingStore = {
  get data() {
    return appSetting
  },
  isHydrated: () => hydrated,
  whenHydrated: () => ensureHydration(),
  saveToRemote: async () => {
    const transport = useTuffTransport()
    await transport.send(storageAppSave, {
      key: STORAGE_APP_SETTING,
      value: toRaw(appSetting)
    })
  }
}

export const storageManager = {
  themeStyle: {} as Record<string, unknown>,
  account: reactive({}),
  async _save(name: string, data: object, clear = false): Promise<void> {
    const transport = useTuffTransport()
    await transport.send(storageAppSave, {
      key: name,
      value: toRaw(unref(data) as object),
      clear
    })
  }
}

export function initializeCoreBoxStorage(): Promise<void> {
  return ensureHydration()
}
