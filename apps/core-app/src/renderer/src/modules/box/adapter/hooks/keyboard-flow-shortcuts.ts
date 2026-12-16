import { shortconApi } from '~/modules/channel/main/shortcon'
import {
  COREBOX_DETACH_DEFAULT_ACCELERATOR,
  COREBOX_DETACH_SHORTCUT_ID,
  COREBOX_TRANSFER_DEFAULT_ACCELERATOR,
  COREBOX_TRANSFER_SHORTCUT_ID,
  resolveCoreBoxFlowShortcutFromBindings,
  type CoreBoxShortcutKeyInput
} from '../../../../../../shared/corebox-shortcut'

export interface FlowShortcutMatcher {
  resolve: (input: CoreBoxShortcutKeyInput) => 'detach' | 'transfer' | null
  dispose: () => void
}

export function createFlowShortcutMatcher(): FlowShortcutMatcher {
  let detachBinding: string | null = COREBOX_DETACH_DEFAULT_ACCELERATOR
  let transferBinding: string | null = COREBOX_TRANSFER_DEFAULT_ACCELERATOR

  const syncFlowBindings = (): void => {
    void shortconApi
      .getBinding(COREBOX_DETACH_SHORTCUT_ID)
      .then((binding) => {
        if (binding?.configured !== null && binding?.configured !== undefined) {
          detachBinding = binding.effective
        }
      })
      .catch(() => {})
    void shortconApi
      .getBinding(COREBOX_TRANSFER_SHORTCUT_ID)
      .then((binding) => {
        if (binding?.configured !== null && binding?.configured !== undefined) {
          transferBinding = binding.effective
        }
      })
      .catch(() => {})
  }

  syncFlowBindings()
  const disposeBinding = shortconApi.onChanged(syncFlowBindings)

  return {
    resolve: (input) =>
      resolveCoreBoxFlowShortcutFromBindings(input, {
        detach: detachBinding,
        transfer: transferBinding
      }),
    dispose: () => {
      disposeBinding()
    }
  }
}
