export type CoreBoxQuickSelectAction = 'execute' | 'locate'
export const DEFAULT_CORE_BOX_QUICK_SELECT_ACTION: CoreBoxQuickSelectAction = 'execute'

export function normalizeCoreBoxQuickSelectAction(value: unknown): CoreBoxQuickSelectAction {
  return value === 'execute' || value === 'locate' ? value : DEFAULT_CORE_BOX_QUICK_SELECT_ACTION
}
