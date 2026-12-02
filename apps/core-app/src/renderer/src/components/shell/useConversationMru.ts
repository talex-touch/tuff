import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { computed, shallowRef } from 'vue'
import { isEditableElement } from '~/modules/shortcuts/main-window-shortcuts'

export const CONVERSATION_MRU_COMMAND_ID = 'switch-recent-conversation' as const
export const DEFAULT_CONVERSATION_MRU_LIMIT = 30

export interface ConversationMruCycle {
  readonly snapshot: readonly string[]
  readonly index: number
}

export interface ConversationMruState {
  /** Conversation IDs ordered most-recently-visited first, deduplicated and bounded. */
  readonly order: readonly string[]
  /** Active held-Ctrl cycling session; committed on Ctrl release or blur. */
  readonly cycle: ConversationMruCycle | null
}

export interface ConversationMruKeyEventLike {
  key: string
  code?: string
  ctrlKey: boolean
  metaKey: boolean
  altKey: boolean
  shiftKey: boolean
  repeat?: boolean
  isComposing?: boolean
  keyCode?: number
  defaultPrevented?: boolean
  target?: EventTarget | null
}

export interface ConversationMruGuardOptions {
  /** False on routes where native tab switching owns Ctrl+Tab (e.g. `/browser`). */
  isRouteEligible?: boolean
  /** True when a modal/dialog covers the window. */
  hasOpenModal?: boolean
}

export interface ConversationMruNavigator {
  getActiveId: () => string | null
  navigate: (id: string) => void | Promise<void>
}

export interface ConversationMruShortcutOptions extends ConversationMruNavigator {
  isRouteEligible?: () => boolean
}

const MODAL_SELECTOR = '[role="dialog"], dialog[open], .tx-modal'
const RICH_EDITOR_SELECTOR = '.cm-editor, .monaco-editor, .xterm, [role="textbox"]'

function normalizeIds(ids: readonly string[], maxSize: number): string[] {
  const limit = Math.max(1, Math.floor(maxSize))
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of ids) {
    const id = typeof raw === 'string' ? raw.trim() : ''
    if (!id || seen.has(id)) continue
    seen.add(id)
    result.push(id)
    if (result.length >= limit) break
  }
  return result
}

export function createConversationMruState(
  initialIds: readonly string[] = [],
  maxSize: number = DEFAULT_CONVERSATION_MRU_LIMIT
): ConversationMruState {
  return {
    order: normalizeIds(initialIds, maxSize),
    cycle: null
  }
}

/**
 * Records a visit to a conversation, promoting it to the head of the MRU list.
 * While a held-Ctrl cycle is active and the visited ID matches the cycle's current target,
 * the underlying MRU order is held steady until the user releases Ctrl so subsequent Tab taps
 * walk deeper into history instead of bouncing back and forth.
 */
export function recordConversationVisit(
  state: ConversationMruState,
  id: string | null | undefined,
  maxSize: number = DEFAULT_CONVERSATION_MRU_LIMIT
): ConversationMruState {
  const normalized = typeof id === 'string' ? id.trim() : ''
  if (!normalized) return state

  if (state.cycle && state.cycle.snapshot[state.cycle.index] === normalized) {
    return state
  }

  if (state.order[0] === normalized && state.cycle === null) {
    return state
  }

  const nextOrder = normalizeIds([normalized, ...state.order], maxSize)
  return {
    order: nextOrder,
    cycle: null
  }
}

export function removeConversationFromMru(
  state: ConversationMruState,
  id: string
): ConversationMruState {
  const normalized = id.trim()
  if (!normalized) return state

  const nextOrder = state.order.filter((entry) => entry !== normalized)
  const orderChanged = nextOrder.length !== state.order.length

  let nextCycle = state.cycle
  if (state.cycle) {
    const filteredSnapshot = state.cycle.snapshot.filter((entry) => entry !== normalized)
    if (filteredSnapshot.length < 2) {
      nextCycle = null
    } else if (filteredSnapshot.length !== state.cycle.snapshot.length) {
      const removedBefore = state.cycle.snapshot
        .slice(0, state.cycle.index)
        .filter((entry) => entry === normalized).length
      const nextIndex = Math.min(
        Math.max(0, state.cycle.index - removedBefore),
        filteredSnapshot.length - 1
      )
      nextCycle = { snapshot: filteredSnapshot, index: nextIndex }
    }
  }

  if (!orderChanged && nextCycle === state.cycle) return state
  return {
    order: nextOrder,
    cycle: nextCycle
  }
}

export function pruneConversationMru(
  state: ConversationMruState,
  existingIds: ReadonlySet<string> | readonly string[]
): ConversationMruState {
  const valid = existingIds instanceof Set ? existingIds : new Set(existingIds)
  const nextOrder = state.order.filter((id) => valid.has(id))
  const orderChanged = nextOrder.length !== state.order.length

  let nextCycle = state.cycle
  if (state.cycle) {
    const nextSnapshot = state.cycle.snapshot.filter((id) => valid.has(id))
    if (nextSnapshot.length < 2) {
      nextCycle = null
    } else if (nextSnapshot.length !== state.cycle.snapshot.length) {
      const currentTarget = state.cycle.snapshot[state.cycle.index]
      const preservedIndex = currentTarget ? nextSnapshot.indexOf(currentTarget) : -1
      nextCycle = {
        snapshot: nextSnapshot,
        index: preservedIndex >= 0 ? preservedIndex : 0
      }
    }
  }

  if (!orderChanged && nextCycle === state.cycle) return state
  return {
    order: nextOrder,
    cycle: nextCycle
  }
}

/**
 * Returns the conversation that a quick-toggle from `activeId` would jump to,
 * or `null` when there is no alternate conversation in history.
 */
export function getPreviousConversationId(
  state: ConversationMruState,
  activeId?: string | null
): string | null {
  const current = typeof activeId === 'string' && activeId.trim() ? activeId.trim() : null
  for (const id of state.order) {
    if (id !== current) return id
  }
  return null
}

/**
 * Steps through the MRU snapshot (forward for Ctrl+Tab, backward for Ctrl+Shift+Tab).
 * When starting from a non-conversation route (`activeId === null`), jumps straight to the
 * most recent conversation (`index = 0`).
 */
export function stepConversationMru(
  state: ConversationMruState,
  direction: 1 | -1 = 1,
  activeId?: string | null
): { state: ConversationMruState; targetId: string | null } {
  const current = typeof activeId === 'string' && activeId.trim() ? activeId.trim() : null

  if (state.cycle) {
    const { snapshot, index } = state.cycle
    if (snapshot.length === 0) {
      return { state: { ...state, cycle: null }, targetId: null }
    }
    const nextIndex = (index + direction + snapshot.length) % snapshot.length
    const targetId = snapshot[nextIndex] ?? null
    return {
      state: {
        ...state,
        cycle: { snapshot, index: nextIndex }
      },
      targetId
    }
  }

  const baseSnapshot = current
    ? normalizeIds(
        [current, ...state.order],
        Math.max(state.order.length + 1, DEFAULT_CONVERSATION_MRU_LIMIT)
      )
    : [...state.order]

  if (baseSnapshot.length === 0) {
    return { state, targetId: null }
  }

  if (current && baseSnapshot.length < 2) {
    return { state, targetId: null }
  }

  let nextIndex: number
  if (!current) {
    nextIndex = direction === 1 ? 0 : baseSnapshot.length - 1
  } else {
    nextIndex = direction === 1 ? 1 : baseSnapshot.length - 1
  }

  const targetId = baseSnapshot[nextIndex] ?? null
  if (!targetId || targetId === current) {
    return { state, targetId: null }
  }

  return {
    state: {
      ...state,
      cycle: {
        snapshot: baseSnapshot,
        index: nextIndex
      }
    },
    targetId
  }
}

export function commitConversationMruCycle(
  state: ConversationMruState,
  maxSize: number = DEFAULT_CONVERSATION_MRU_LIMIT
): ConversationMruState {
  if (!state.cycle) return state
  const chosenId = state.cycle.snapshot[state.cycle.index]
  if (!chosenId) {
    return { ...state, cycle: null }
  }
  return {
    order: normalizeIds([chosenId, ...state.order], maxSize),
    cycle: null
  }
}

function isEditableOrRichTarget(target: EventTarget | null | undefined): boolean {
  if (!target) return false
  if (isEditableElement(target)) return true
  if (target instanceof Element && target.closest(RICH_EDITOR_SELECTOR)) return true
  return false
}

export function shouldHandleConversationMruKeydown(
  event: ConversationMruKeyEventLike,
  options: ConversationMruGuardOptions = {}
): { matched: boolean; direction: 1 | -1 } {
  const direction: 1 | -1 = event.shiftKey ? -1 : 1

  if (options.isRouteEligible === false || options.hasOpenModal === true) {
    return { matched: false, direction }
  }

  if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) {
    return { matched: false, direction }
  }

  const isTab = event.key === 'Tab' || event.code === 'Tab'
  if (!isTab) return { matched: false, direction }

  if (!event.ctrlKey || event.metaKey || event.altKey) {
    return { matched: false, direction }
  }

  if (isEditableOrRichTarget(event.target)) {
    return { matched: false, direction }
  }

  if (
    hasDocument() &&
    (!event.target ||
      event.target === window ||
      event.target === document ||
      event.target === document.body) &&
    isEditableOrRichTarget(document.activeElement)
  ) {
    return { matched: false, direction }
  }

  return { matched: true, direction }
}

function hasVisibleModal(): boolean {
  if (!hasDocument()) return false
  return Array.from(document.querySelectorAll<HTMLElement>(MODAL_SELECTOR)).some((el) => {
    if (el.closest('[inert], [aria-hidden="true"]')) return false
    const style = window.getComputedStyle?.(el)
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false
    return true
  })
}

const mruState = shallowRef<ConversationMruState>(createConversationMruState())
let activeNavigator: ConversationMruNavigator | null = null

export function resetConversationMru(): void {
  mruState.value = createConversationMruState()
  activeNavigator = null
}

export function registerConversationMruNavigator(navigator: ConversationMruNavigator): () => void {
  activeNavigator = navigator
  return () => {
    if (activeNavigator === navigator) {
      activeNavigator = null
    }
  }
}

export function useConversationMru(maxSize: number = DEFAULT_CONVERSATION_MRU_LIMIT) {
  const mruOrder = computed(() => mruState.value.order)
  const isCycling = computed(() => mruState.value.cycle !== null)

  function recordVisit(id: string | null | undefined): void {
    const next = recordConversationVisit(mruState.value, id, maxSize)
    if (next !== mruState.value) mruState.value = next
  }

  function remove(id: string): void {
    const next = removeConversationFromMru(mruState.value, id)
    if (next !== mruState.value) mruState.value = next
  }

  function prune(existingIds: ReadonlySet<string> | readonly string[]): void {
    const next = pruneConversationMru(mruState.value, existingIds)
    if (next !== mruState.value) mruState.value = next
  }

  function previousConversationId(activeId?: string | null): string | null {
    const resolvedActiveId =
      activeId !== undefined ? activeId : (activeNavigator?.getActiveId() ?? null)
    return getPreviousConversationId(mruState.value, resolvedActiveId)
  }

  function canQuickToggle(activeId?: string | null): boolean {
    return previousConversationId(activeId) !== null
  }

  function stepCycle(direction: 1 | -1 = 1, activeId?: string | null): string | null {
    const resolvedActiveId =
      activeId !== undefined ? activeId : (activeNavigator?.getActiveId() ?? null)
    const result = stepConversationMru(mruState.value, direction, resolvedActiveId)
    mruState.value = result.state
    return result.targetId
  }

  function commitCycle(): void {
    const next = commitConversationMruCycle(mruState.value, maxSize)
    if (next !== mruState.value) mruState.value = next
  }

  function quickToggle(activeId?: string | null): string | null {
    const targetId = stepCycle(1, activeId)
    if (!targetId) return null
    commitCycle()
    return targetId
  }

  async function triggerQuickToggle(activeId?: string | null): Promise<string | null> {
    const targetId = quickToggle(activeId)
    if (!targetId) return null
    if (activeNavigator) {
      await activeNavigator.navigate(targetId)
    }
    return targetId
  }

  return {
    mruOrder,
    isCycling,
    recordVisit,
    remove,
    prune,
    previousConversationId,
    canQuickToggle,
    stepCycle,
    commitCycle,
    quickToggle,
    triggerQuickToggle
  }
}

export function installConversationMruShortcut(
  options: ConversationMruShortcutOptions
): () => void {
  const mru = useConversationMru()
  const unregisterNavigator = registerConversationMruNavigator({
    getActiveId: options.getActiveId,
    navigate: options.navigate
  })

  const onKeyDown = (event: KeyboardEvent): void => {
    if (
      event.defaultPrevented ||
      event.repeat ||
      event.isComposing ||
      event.keyCode === 229 ||
      (event.key !== 'Tab' && event.code !== 'Tab') ||
      !event.ctrlKey ||
      event.metaKey ||
      event.altKey
    ) {
      return
    }
    const guard = shouldHandleConversationMruKeydown(event, {
      isRouteEligible: options.isRouteEligible ? options.isRouteEligible() : true,
      hasOpenModal: hasVisibleModal()
    })
    if (!guard.matched) return

    const targetId = mru.stepCycle(guard.direction, options.getActiveId())
    if (!targetId) return

    event.preventDefault()
    event.stopPropagation()
    void options.navigate(targetId)
  }

  const onKeyUp = (event: KeyboardEvent): void => {
    if (event.key === 'Control' && mru.isCycling.value) {
      mru.commitCycle()
    }
  }

  const onBlur = (): void => {
    if (mru.isCycling.value) {
      mru.commitCycle()
    }
  }

  if (hasWindow()) {
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    window.addEventListener('blur', onBlur)
  }

  return () => {
    unregisterNavigator()
    if (hasWindow()) {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
      window.removeEventListener('blur', onBlur)
    }
    mru.commitCycle()
  }
}
