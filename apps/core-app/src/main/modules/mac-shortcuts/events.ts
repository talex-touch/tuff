import { defineEvent } from '@talex-touch/utils/transport/event/builder'
import type {
  MacShortcutsListResult,
  MacShortcutsRunResult,
  MacShortcutsSettings,
  MacShortcutsStateSnapshot
} from './types'

export const MacShortcutsEvents = {
  getState: defineEvent('mac-shortcuts')
    .module('state')
    .event('get')
    .define<void, MacShortcutsStateSnapshot>(),
  setSettings: defineEvent('mac-shortcuts')
    .module('settings')
    .event('set')
    .define<Partial<MacShortcutsSettings>, MacShortcutsStateSnapshot>(),
  list: defineEvent('mac-shortcuts')
    .module('catalog')
    .event('list')
    .define<{ forceRefresh?: boolean } | undefined, MacShortcutsListResult>(),
  run: defineEvent('mac-shortcuts')
    .module('action')
    .event('run')
    .define<{ name: string }, MacShortcutsRunResult>()
} as const
