import type { TuffItem } from '@talex-touch/utils'
import type { RendererPlatform } from '~/modules/platform/renderer-platform'
import {
  buildMetaActionModel,
  buildMetaShowRequest,
  COREBOX_META_ACTION_EVENT,
  isImeComposing,
  resolveMetaActionShortcut
} from '../../meta-actions/meta-action-model'

export { COREBOX_META_ACTION_EVENT, isImeComposing }

export function warmMetaActionShortcutModel(): void {
  // Already synchronously available outside the CoreBox slim bundle.
}

export function resolveListActionShortcutId(
  item: TuffItem,
  event: KeyboardEvent,
  options: { platform: RendererPlatform; isMac: boolean }
): string | null {
  const model = buildMetaActionModel(buildMetaShowRequest(item), {
    platform: options.platform
  })
  const row = resolveMetaActionShortcut(model, event, { isMac: options.isMac, scope: 'list' })
  return row?.id ?? null
}
