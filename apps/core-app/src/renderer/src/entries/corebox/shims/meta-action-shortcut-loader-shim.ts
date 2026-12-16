import type { TuffItem } from '@talex-touch/utils'
import type { RendererPlatform } from '~/modules/platform/renderer-platform'

export const COREBOX_META_ACTION_EVENT = 'corebox:meta-action'

export function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.key === 'Process' || event.keyCode === 229
}

type MetaActionModelModule = typeof import('~/modules/box/meta-actions/meta-action-model')

let cachedMod: MetaActionModelModule | null = null
let loadingPromise: Promise<MetaActionModelModule> | null = null

export function warmMetaActionShortcutModel(): void {
  if (cachedMod || loadingPromise) return
  loadingPromise = import('~/modules/box/meta-actions/meta-action-model')
    .then((mod) => {
      cachedMod = mod
      return mod
    })
    .catch(() => {
      loadingPromise = null
      return null as unknown as MetaActionModelModule
    })
}

export function resolveListActionShortcutId(
  item: TuffItem,
  event: KeyboardEvent,
  options: { platform: RendererPlatform; isMac: boolean }
): string | null {
  if (!cachedMod) {
    warmMetaActionShortcutModel()
    return null
  }
  const model = cachedMod.buildMetaActionModel(cachedMod.buildMetaShowRequest(item), {
    platform: options.platform
  })
  const row = cachedMod.resolveMetaActionShortcut(model, event, {
    isMac: options.isMac,
    scope: 'list'
  })
  return row?.id ?? null
}
