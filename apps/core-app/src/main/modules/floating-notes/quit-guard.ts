import process from 'node:process'

export type QuitGuardDecision = 'stay' | 'discard' | 'save-and-proceed'

export interface QuitGuardKeyInput {
  type?: string
  key: string
  meta?: boolean
  control?: boolean
  alt?: boolean
  shift?: boolean
}

export interface FloatingNotesQuitGuardOptions {
  platform?: NodeJS.Platform
  confirmUnsavedQuit: (reason: 'cmd-q' | 'window-close') => Promise<QuitGuardDecision>
  onRequestSave?: () => Promise<void>
  onProceedQuit?: () => void
  onProceedClose?: () => void
  onPromptRenderer?: (reason: 'cmd-q' | 'window-close', activeNoteId: string | null) => void
}

/**
 * Guards against accidental `⌘Q` (or `Ctrl+Q`) and window dismissal while the user
 * is actively editing an unsaved Floating Notes draft.
 *
 * - Clean state (`hasUnsavedDraft === false`): never blocks `⌘Q` or window close.
 * - Dirty state (`hasUnsavedDraft === true`): intercepts `⌘Q` synchronously (`preventDefault`),
 *   notifies the renderer, and prompts the user to stay, save & proceed, or discard.
 */
export class FloatingNotesQuitGuard {
  private readonly platform: NodeJS.Platform
  private readonly confirmUnsavedQuit: FloatingNotesQuitGuardOptions['confirmUnsavedQuit']
  private readonly onRequestSave?: FloatingNotesQuitGuardOptions['onRequestSave']
  private readonly onProceedQuit?: FloatingNotesQuitGuardOptions['onProceedQuit']
  private readonly onProceedClose?: FloatingNotesQuitGuardOptions['onProceedClose']
  private readonly onPromptRenderer?: FloatingNotesQuitGuardOptions['onPromptRenderer']

  private dirty = false
  private activeNoteId: string | null = null
  private promptInFlight = false
  private bypassNextClose = false

  constructor(options: FloatingNotesQuitGuardOptions) {
    this.platform = options.platform ?? process.platform
    this.confirmUnsavedQuit = options.confirmUnsavedQuit
    this.onRequestSave = options.onRequestSave
    this.onProceedQuit = options.onProceedQuit
    this.onProceedClose = options.onProceedClose
    this.onPromptRenderer = options.onPromptRenderer
  }

  setDraftState(dirty: boolean, activeNoteId?: string | null): void {
    this.dirty = Boolean(dirty)
    if (activeNoteId !== undefined) {
      this.activeNoteId = activeNoteId
    }
  }

  hasUnsavedDraft(): boolean {
    return this.dirty
  }

  getActiveNoteId(): string | null {
    return this.activeNoteId
  }

  isQuitShortcut(input: QuitGuardKeyInput): boolean {
    if (input.type && input.type !== 'keyDown') return false
    if (input.key.toLowerCase() !== 'q') return false
    if (input.alt || input.shift) return false
    if (this.platform === 'darwin') {
      return Boolean(input.meta) && !input.control
    }
    return Boolean(input.control) && !input.meta
  }

  /**
   * Synchronous Electron `before-input-event` handler.
   * Returns `true` when the shortcut was intercepted to protect an unsaved draft.
   */
  handleBeforeInputEvent(input: QuitGuardKeyInput, preventDefault: () => void): boolean {
    if (!this.dirty || !this.isQuitShortcut(input)) {
      return false
    }
    preventDefault()
    void this.promptAndResolve('cmd-q')
    return true
  }

  /**
   * Synchronous Electron window `close` handler.
   * Returns `true` when window close was intercepted to protect an unsaved draft.
   */
  handleWindowClose(preventDefault: () => void, isAppQuitting: boolean): boolean {
    if (isAppQuitting || this.bypassNextClose || !this.dirty) {
      this.bypassNextClose = false
      return false
    }
    preventDefault()
    void this.promptAndResolve('window-close')
    return true
  }

  async promptAndResolve(reason: 'cmd-q' | 'window-close'): Promise<QuitGuardDecision> {
    if (this.promptInFlight) {
      return 'stay'
    }
    this.promptInFlight = true
    try {
      this.onPromptRenderer?.(reason, this.activeNoteId)
      const decision = await this.confirmUnsavedQuit(reason)
      if (decision === 'stay') {
        return 'stay'
      }
      if (decision === 'save-and-proceed' && this.onRequestSave) {
        await this.onRequestSave()
      }
      this.dirty = false
      this.bypassNextClose = true
      if (reason === 'cmd-q') {
        this.onProceedQuit?.()
      } else {
        this.onProceedClose?.()
      }
      return decision
    } finally {
      this.promptInFlight = false
    }
  }
}
