// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type {
  ChangeEvent,
  ClipboardEvent,
  CSSProperties,
  DragEvent,
  FocusEvent,
  HTMLAttributes,
  KeyboardEvent,
  ReactNode,
} from 'react'
import type { TxAiAttachment } from './shared-types'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import {
  forwardRef,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { cn } from '../../utils/cn'
import { readReducedMotion, useMorphWindow } from './hooks'

const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

export type PromptBarVariant = 'rounded' | 'pill'
export type PromptBarSurface = 'solid' | 'refraction'
export type PromptBarSendState = 'empty' | 'ready' | 'waiting' | 'streaming' | 'blocked'
export type PromptBarDictationState = 'idle' | 'starting' | 'listening' | 'finishing'
export type PromptBarMenuPlacement = 'top' | 'bottom'
export type PromptBarTrayPlacement = 'top' | 'bottom'
export type PromptBarMenuKind = 'at' | 'slash'

export interface PromptBarContextUsage {
  used?: number
  max?: number
  percent?: number
  label?: string
}

export interface PromptBarRunStatus {
  step?: string
  elapsed?: string
  active?: boolean
  tone?: 'idle' | 'working' | 'error'
}

export interface PromptBarSource {
  key: string
  name: string
  desc?: string
  attach?: boolean
  connectable?: boolean
  connected?: boolean
}

export interface PromptBarCommand {
  key: string
  name: string
  desc?: string
}

export interface PromptBarModel {
  key: string
  name: string
  tag?: string
  effort?: string
}

export interface PromptBarToken {
  kind: PromptBarMenuKind
  query: string
  start: number
}

const TOKEN_PATTERN = /(^|\s)([@/])([\w-]*)$/

export function parseToken(draft: string, cursor?: number): PromptBarToken | null {
  const limit = cursor === undefined ? draft.length : Math.max(0, Math.min(draft.length, cursor))
  const slice = limit === draft.length ? draft : draft.slice(0, limit)
  const match = TOKEN_PATTERN.exec(slice)
  if (!match)
    return null

  const lead = match[1] ?? ''
  const trigger = match[2]
  const query = match[3] ?? ''

  return {
    kind: trigger === '@' ? 'at' : 'slash',
    query: query.toLowerCase(),
    start: match.index + lead.length,
  }
}

export interface TokenMenuRow {
  key: string
  name: string
}

export interface UseTokenMenuOptions<
  TSource extends TokenMenuRow,
  TCommand extends TokenMenuRow,
> {
  draft: string
  cursor?: number
  sources?: readonly TSource[]
  commands?: readonly TCommand[]
  forced?: boolean
}

export interface UseTokenMenuReturn<
  TSource extends TokenMenuRow,
  TCommand extends TokenMenuRow,
> {
  token: PromptBarToken | null
  menu: PromptBarMenuKind | null
  query: string
  rows: (TSource | TCommand)[]
  activeIndex: number
  activeRow: TSource | TCommand | undefined
  engaged: boolean
  dismissed: boolean
  move: (direction: 1 | -1) => void
  jump: (index: number) => void
  engage: (index: number) => void
  disengage: () => void
  dismiss: () => void
  resume: () => void
  insert: (replacement: string) => string
}

export function useTokenMenu<
  TSource extends TokenMenuRow,
  TCommand extends TokenMenuRow,
>(options: UseTokenMenuOptions<TSource, TCommand>): UseTokenMenuReturn<TSource, TCommand> {
  const { draft, cursor, sources, commands, forced = false } = options
  const [activeIndex, setActiveIndex] = useState(0)
  const [engaged, setEngaged] = useState(false)
  const [dismissed, setDismissed] = useState(false)

  const prevDraftRef = useRef(draft)
  useEffect(() => {
    if (prevDraftRef.current !== draft) {
      prevDraftRef.current = draft
      setDismissed(false)
    }
  }, [draft])

  const token = useMemo(
    () => (dismissed ? null : parseToken(draft, cursor)),
    [dismissed, draft, cursor],
  )

  const menu: PromptBarMenuKind | null = forced ? 'at' : token?.kind ?? null
  const query = forced ? '' : token?.query ?? ''

  const rows = useMemo<(TSource | TCommand)[]>(() => {
    if (menu === 'at')
      return (sources ?? []).filter(row => row.name.toLowerCase().includes(query))
    if (menu === 'slash')
      return (commands ?? []).filter(row => row.name.replace(/^\//, '').toLowerCase().startsWith(query))
    return []
  }, [menu, query, sources, commands])

  const prevMenuQueryRef = useRef(`${menu ?? ''}:${query}`)
  useEffect(() => {
    const nextKey = `${menu ?? ''}:${query}`
    if (prevMenuQueryRef.current !== nextKey) {
      prevMenuQueryRef.current = nextKey
      setActiveIndex(0)
      setEngaged(false)
    }
  }, [menu, query])

  useEffect(() => {
    if (activeIndex > rows.length - 1)
      setActiveIndex(0)
  }, [rows.length, activeIndex])

  const activeRow = rows[activeIndex]

  const move = useCallback((direction: 1 | -1): void => {
    const total = rows.length
    if (total === 0)
      return
    setEngaged((wasEngaged) => {
      if (!wasEngaged) {
        setActiveIndex(direction === 1 ? 0 : total - 1)
        return true
      }
      setActiveIndex(prev => (prev + (direction === 1 ? 1 : total - 1)) % total)
      return true
    })
  }, [rows.length])

  const jump = useCallback((index: number): void => {
    const total = rows.length
    if (total === 0)
      return
    setEngaged(true)
    setActiveIndex(Math.max(0, Math.min(total - 1, index)))
  }, [rows.length])

  const engage = useCallback((index: number): void => {
    setActiveIndex(index)
    setEngaged(true)
  }, [])

  const disengage = useCallback((): void => {
    setEngaged(false)
  }, [])

  const dismiss = useCallback((): void => {
    setDismissed(true)
    setEngaged(false)
  }, [])

  const resume = useCallback((): void => {
    setDismissed(false)
  }, [])

  const insert = useCallback((replacement: string): string => {
    const pos = cursor === undefined ? draft.length : Math.max(0, Math.min(draft.length, cursor))
    const spanStart = token ? token.start : pos
    const spanEnd = token ? token.start + 1 + token.query.length : pos
    const head = draft.slice(0, spanStart)
    const tail = draft.slice(spanEnd)
    const separator = head.length > 0 && !/\s$/.test(head) ? ' ' : ''
    const trailing = tail.length === 0 || !/^\s/.test(tail) ? ' ' : ''
    return `${head}${separator}${replacement}${trailing}${tail}`
  }, [draft, cursor, token])

  return {
    token,
    menu,
    query,
    rows,
    activeIndex,
    activeRow,
    engaged,
    dismissed,
    move,
    jump,
    engage,
    disengage,
    dismiss,
    resume,
    insert,
  }
}

interface PromptBarMenuProps<T extends { key: string }> {
  id: string
  rows: readonly T[]
  activeIndex: number
  engaged: boolean
  optionId: (index: number) => string
  selectedIndex?: number
  align?: 'stretch' | 'end'
  placement?: PromptBarMenuPlacement
  width?: number
  rowHeight?: number
  emptyText?: string
  footerText?: string
  label?: string
  style?: CSSProperties
  onPick: (row: T, index: number) => void
  onHover: (index: number) => void
  onLeave: () => void
  renderRow: (ctx: { row: T, index: number, active: boolean, selected: boolean }) => ReactNode
}

function PromptBarMenu<T extends { key: string }>({
  id,
  rows,
  activeIndex,
  engaged,
  optionId,
  selectedIndex = -1,
  align = 'stretch',
  placement = 'top',
  width,
  rowHeight = 36,
  emptyText,
  footerText,
  label,
  style,
  onPick,
  onHover,
  onLeave,
  renderRow,
}: PromptBarMenuProps<T>) {
  const rowElsRef = useRef<Array<HTMLLIElement | null>>([])
  const [box, setBox] = useState<{ top: number, height: number } | null>(null)

  useIsomorphicLayoutEffect(() => {
    rowElsRef.current.length = rows.length
    const target = rowElsRef.current[activeIndex]
    setBox(target ? { top: target.offsetTop, height: target.offsetHeight } : null)
    if (engaged && target && typeof target.scrollIntoView === 'function')
      target.scrollIntoView({ block: 'nearest' })
  }, [rows.length, activeIndex, engaged])

  const highlightStyle: CSSProperties = {
    top: `${box?.top ?? 0}px`,
    height: `${box?.height ?? 0}px`,
    opacity: box && engaged && rows.length > 0 ? 1 : 0,
  }

  const rootStyle = {
    ...(width === undefined ? {} : { width: `${width}px` }),
    '--tx-bui-prompt-bar-menu-row-height': `${rowHeight}px`,
    ...style,
  } as CSSProperties

  return (
    <div
      className={cn('tx-bui-prompt-bar-menu', `is-${align}`, `is-placement-${placement}`)}
      style={rootStyle}
      onMouseLeave={onLeave}
    >
      <div className="tx-bui-prompt-bar-menu__viewport">
        <span className="tx-bui-prompt-bar-menu__highlight" aria-hidden="true" style={highlightStyle} />

        <ul id={id} className="tx-bui-prompt-bar-menu__list" role="listbox" aria-label={label}>
          {rows.map((row, index) => (
            <li
              key={row.key}
              id={optionId(index)}
              ref={(el) => { rowElsRef.current[index] = el }}
              className={cn('tx-bui-prompt-bar-menu__option', { 'is-active': index === activeIndex })}
              role="option"
              aria-selected={index === selectedIndex}
              onMouseDown={e => e.preventDefault()}
              onMouseEnter={() => onHover(index)}
              onClick={() => onPick(row, index)}
            >
              {renderRow({ row, index, active: index === activeIndex, selected: index === selectedIndex })}
            </li>
          ))}
        </ul>
      </div>

      {rows.length === 0 && emptyText && (
        <div className="tx-bui-prompt-bar-menu__empty">{emptyText}</div>
      )}

      {footerText && (
        <div className="tx-bui-prompt-bar-menu__footer">{footerText}</div>
      )}
    </div>
  )
}

export interface PromptBarSendPayload {
  text: string
  attachments: TxAiAttachment[]
}

export interface PromptBarProps {
  value?: string
  defaultValue?: string
  /** @default 'rounded' */
  variant?: PromptBarVariant
  /** @default 'Write a message…' */
  placeholder?: string
  ariaLabel?: string
  disabled?: boolean
  submitting?: boolean
  sources?: PromptBarSource[]
  commands?: PromptBarCommand[]
  attachments?: TxAiAttachment[]
  models?: PromptBarModel[]
  model?: string
  defaultModel?: string
  /** @default false */
  dictatable?: boolean
  listening?: boolean
  defaultListening?: boolean
  /** @default 'Listening…' */
  listeningPlaceholder?: string
  /** @default 28 */
  minHeight?: number
  /** @default 100 */
  maxHeight?: number
  /** @default true */
  sendOnEnter?: boolean
  /** @default false */
  allowEmptySend?: boolean
  /** @default true */
  clearOnSend?: boolean
  sourcesHintText?: string
  commandsHintText?: string
  emptyTextFormatter?: (query: string) => string
  connectText?: string
  connectedText?: string
  sendLabel?: string
  attachLabel?: string
  modelLabel?: string
  startDictationLabel?: string
  stopDictationLabel?: string
  attachmentFallbackLabel?: string
  removeAttachmentLabelFormatter?: (name: string) => string
  /** @default 'refraction' */
  surface?: PromptBarSurface
  conversing?: boolean
  beamActive?: boolean
  voiceGlow?: boolean
  voiceLevel?: number
  /** @default 'top' */
  trayPlacement?: PromptBarTrayPlacement
  trayLabel?: string
  /** @default 'top' */
  menuPlacement?: PromptBarMenuPlacement
  contextUsage?: PromptBarContextUsage
  runStatus?: PromptBarRunStatus
  streaming?: boolean
  sendState?: PromptBarSendState
  sendQueues?: boolean
  stopLabel?: string
  stopText?: string
  queueLabel?: string
  dictationState?: PromptBarDictationState
  dictationBlocked?: boolean
  dictationElapsedMs?: number
  dictationStatusText?: string
  dictationEscHint?: string
  /** @default true */
  readonlyWhileListening?: boolean
}

export interface TxPromptBarHandle {
  focus: (options?: FocusOptions) => void
  blur: () => void
  launch: () => Promise<void>
  insert: (text: string) => void
  closeMenus: () => void
  readonly box: HTMLDivElement | null
  readonly input: HTMLTextAreaElement | null
  readonly menuOpen: boolean
}

export interface TxPromptBarProps
  extends PromptBarProps,
  Omit<HTMLAttributes<HTMLDivElement>, keyof PromptBarProps | 'children' | 'onChange' | 'onPaste' | 'onFocus' | 'onBlur'> {
  onChange?: (value: string) => void
  onModelChange?: (key: string) => void
  onListeningChange?: (listening: boolean) => void
  onSend?: (payload: PromptBarSendPayload) => void
  onStop?: () => void
  onDictationCancel?: () => void
  onAttach?: () => void
  onAttachmentRemove?: (id: string) => void
  onAttachmentAdd?: (files: File[]) => void
  onSourceSelect?: (source: PromptBarSource) => void
  onCommandSelect?: (command: PromptBarCommand) => void
  onConnectToggle?: (source: PromptBarSource) => void
  onPaste?: (event: ClipboardEvent<HTMLTextAreaElement>) => void
  onFocus?: (event: FocusEvent<HTMLTextAreaElement>) => void
  onBlur?: (event: FocusEvent<HTMLTextAreaElement>) => void
  renderSourceIcon?: (ctx: { source: PromptBarSource }) => ReactNode
  renderAttachments?: (ctx: { attachments: TxAiAttachment[] }) => ReactNode
  tray?: ReactNode
  status?: ReactNode
  renderVoiceDraft?: (ctx: { listening: boolean, elapsedMs: number }) => ReactNode
  renderVoiceBeam?: (ctx: { active: boolean, level: number }) => ReactNode
  toolbarLeft?: ReactNode | ((ctx: { disabled: boolean }) => ReactNode)
  modeSlot?: ReactNode | ((ctx: { disabled: boolean }) => ReactNode)
  renderModel?: (ctx: { model: PromptBarModel | undefined, open: boolean, toggle: () => void }) => ReactNode
  renderActions?: (ctx: { send: () => void, stop: () => void, canSend: boolean }) => ReactNode
}

const FALLBACK_GAP = 4
const INLINE_SLACK = 8

export const TxPromptBar = forwardRef<TxPromptBarHandle, TxPromptBarProps>((
  {
    value,
    defaultValue = '',
    variant = 'rounded',
    placeholder = 'Write a message…',
    ariaLabel,
    disabled = false,
    submitting = false,
    sources,
    commands,
    attachments: attachmentsProp,
    models: modelsProp,
    model,
    defaultModel,
    dictatable = false,
    listening: listeningProp,
    defaultListening = false,
    listeningPlaceholder = 'Listening…',
    minHeight = 28,
    maxHeight = 100,
    sendOnEnter = true,
    allowEmptySend = false,
    clearOnSend = true,
    sourcesHintText = 'Type to search sources & files',
    commandsHintText = 'Type to search commands',
    emptyTextFormatter,
    connectText = 'Connect',
    connectedText = 'Connected',
    sendLabel = 'Send',
    attachLabel = 'Add attachments and sources',
    modelLabel = 'Choose model',
    startDictationLabel = 'Start dictation',
    stopDictationLabel = 'Stop dictation',
    attachmentFallbackLabel = 'Attachment',
    removeAttachmentLabelFormatter,
    surface = 'refraction',
    conversing = false,
    beamActive = false,
    voiceGlow = false,
    voiceLevel = 0,
    trayPlacement = 'top',
    trayLabel,
    menuPlacement = 'top',
    contextUsage,
    runStatus,
    streaming = false,
    sendState,
    sendQueues = false,
    stopLabel = 'Stop',
    stopText = 'Stop',
    queueLabel = 'Queue message',
    dictationState = 'idle',
    dictationBlocked = false,
    dictationElapsedMs = 0,
    dictationStatusText,
    dictationEscHint = 'Esc',
    readonlyWhileListening = true,
    onChange,
    onModelChange,
    onListeningChange,
    onSend,
    onStop,
    onDictationCancel,
    onAttach,
    onAttachmentRemove,
    onAttachmentAdd,
    onSourceSelect,
    onCommandSelect,
    onConnectToggle,
    onPaste,
    onFocus,
    onBlur,
    renderSourceIcon,
    renderAttachments,
    tray,
    status,
    renderVoiceDraft,
    renderVoiceBeam,
    toolbarLeft,
    modeSlot,
    renderModel,
    renderActions,
    className,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const composerRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLTextAreaElement | null>(null)
  const measureRef = useRef<HTMLSpanElement | null>(null)
  const controlsRef = useRef<HTMLDivElement | null>(null)
  const leadRef = useRef<HTMLDivElement | null>(null)
  const trailRef = useRef<HTMLDivElement | null>(null)
  const modelBtnRef = useRef<HTMLButtonElement | null>(null)
  const sendRef = useRef<HTMLButtonElement | null>(null)

  const uid = useId()
  const tokenListboxId = `${uid}-sources`
  const modelListboxId = `${uid}-models`

  const [internalDraft, setInternalDraft] = useState(defaultValue)
  const [internalModel, setInternalModel] = useState<string | undefined>(defaultModel)
  const [internalListening, setInternalListening] = useState(defaultListening)
  const [cursorIndex, setCursorIndex] = useState<number | undefined>(undefined)
  const caretTrackedRef = useRef(false)
  const composingRef = useRef(false)

  const [plusOpen, setPlusOpen] = useState(false)
  const [modelOpen, setModelOpen] = useState(false)
  const [modelActive, setModelActive] = useState<number | null>(null)
  const [modelMenuAnchorStyle, setModelMenuAnchorStyle] = useState<CSSProperties>({})
  const [dragDepth, setDragDepth] = useState(0)
  const [expanded, setExpanded] = useState(false)
  const [containerWidth, setContainerWidth] = useState(0)

  const draft = value ?? internalDraft
  const attachments = useMemo(() => attachmentsProp ?? [], [attachmentsProp])
  const models = useMemo(() => modelsProp ?? [], [modelsProp])
  const listening = listeningProp ?? internalListening
  const isListening = Boolean(listening || (dictationState && dictationState !== 'idle'))
  const isDragover = dragDepth > 0

  const tokenMenu = useTokenMenu<PromptBarSource, PromptBarCommand>({
    draft,
    cursor: cursorIndex,
    sources,
    commands,
    forced: plusOpen,
  })

  const { menu, rows, activeIndex, engaged } = tokenMenu

  const hasSources = (sources?.length ?? 0) > 0
  const showDictationBar = Boolean(
    isListening
    && (dictationElapsedMs || dictationStatusText || (dictationState && dictationState !== 'idle')),
  )
  const hasLeadTools = hasSources || showDictationBar || Boolean(toolbarLeft || modeSlot)
  const mentionsEnabled = hasSources || (commands?.length ?? 0) > 0
  const menuOpen = Boolean(menu) && !disabled
  const anyMenuOpen = menuOpen || modelOpen

  const selectedModelKey = model ?? internalModel ?? models[0]?.key
  const selectedModelIndex = models.findIndex(entry => entry.key === selectedModelKey)
  const selectedModel = models[selectedModelIndex]
  const modelHighlightIndex = modelActive ?? selectedModelIndex

  const hasDraftOrAttachment = Boolean(allowEmptySend || draft.trim().length > 0 || attachments.length > 0)
  const isBusyState = sendState !== undefined
    ? (sendState === 'streaming' || sendState === 'waiting' || sendState === 'blocked')
    : Boolean(streaming)
  const isQueueActive = Boolean(sendQueues && isBusyState && hasDraftOrAttachment && !disabled)
  const isStopMode = Boolean(isBusyState && !isQueueActive)

  const canDeliverDraft = (() => {
    if (disabled)
      return false
    if (isBusyState)
      return isQueueActive
    if (submitting)
      return Boolean(sendState === 'ready' && sendQueues)
    if (sendState === 'ready')
      return true
    if (sendState === 'empty')
      return false
    return hasDraftOrAttachment
  })()

  const canSend = !disabled && (isStopMode || canDeliverDraft)
  const primaryActionLabel = isStopMode ? stopLabel : isQueueActive ? queueLabel : sendLabel

  const dictationStatusResolved = (() => {
    if (dictationStatusText)
      return dictationStatusText
    if (dictationState === 'starting')
      return 'Preparing microphone…'
    if (dictationState === 'finishing')
      return 'Finishing dictation…'
    if (isListening)
      return listeningPlaceholder
    return ''
  })()

  const dictationTimerText = (() => {
    const totalSec = Math.max(0, Math.floor((dictationElapsedMs ?? 0) / 1000))
    const m = Math.floor(totalSec / 60).toString().padStart(2, '0')
    const s = (totalSec % 60).toString().padStart(2, '0')
    return `${m}:${s}`
  })()

  const contextPercent = (() => {
    if (!contextUsage)
      return null
    if (typeof contextUsage.percent === 'number')
      return Math.max(0, Math.min(100, Math.round(contextUsage.percent)))
    if (typeof contextUsage.used === 'number' && typeof contextUsage.max === 'number' && contextUsage.max > 0)
      return Math.max(0, Math.min(100, Math.round((contextUsage.used / contextUsage.max) * 100)))
    return null
  })()

  const glowOpacity = (() => {
    if (!voiceGlow && !beamActive && !isListening)
      return 0
    if (voiceGlow || isListening) {
      const level = Math.max(0, Math.min(1, voiceLevel ?? 0))
      return Number((0.45 + level * 0.55).toFixed(2))
    }
    return 0.7
  })()

  const morphing = useMorphWindow(`${plusOpen}|${isListening}|${canSend}|${isStopMode}`, 150)

  const resolvedPlaceholder = isListening ? listeningPlaceholder : placeholder
  const menuFooterText = menu === 'slash' ? commandsHintText : sourcesHintText
  const menuEmptyText = (emptyTextFormatter ?? ((q: string) => `No matches for "${q}"`))(tokenMenu.query)

  const tokenOptionId = (index: number): string => `${tokenListboxId}-${index}`
  const modelOptionId = (index: number): string => `${modelListboxId}-${index}`

  const activeDescendant = menuOpen && engaged && rows.length > 0 ? tokenOptionId(activeIndex) : undefined
  const modelDescendant = modelOpen && modelActive !== null ? modelOptionId(modelHighlightIndex) : undefined

  useIsomorphicLayoutEffect(() => {
    const input = inputRef.current
    const measure = measureRef.current
    const controls = controlsRef.current
    if (!input || !measure || !controls)
      return

    const fixed = [leadRef.current, trailRef.current].filter((el): el is HTMLDivElement => Boolean(el))
    const gap = Number.parseFloat(getComputedStyle(controls).columnGap) || FALLBACK_GAP
    const fixedWidth = fixed.reduce((acc, el) => acc + el.offsetWidth, 0)
    const inlineWidth = controls.clientWidth - fixedWidth - gap * fixed.length
    if (controls.clientWidth > 0)
      setExpanded(draft.includes('\n') || measure.offsetWidth + INLINE_SLACK > inlineWidth)

    input.style.height = '0px'
    const contentHeight = input.scrollHeight
    input.style.height = `${Math.min(Math.max(contentHeight, minHeight), maxHeight)}px`
    input.style.overflowY = contentHeight > maxHeight ? 'auto' : 'hidden'
  }, [draft, minHeight, maxHeight, containerWidth, expanded])

  useEffect(() => {
    const controls = controlsRef.current
    if (!controls || typeof ResizeObserver === 'undefined')
      return
    let frame = 0
    const observer = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0
      if (frame)
        cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        frame = 0
        setContainerWidth(w)
      })
    })
    observer.observe(controls)
    return () => {
      observer.disconnect()
      if (frame)
        cancelAnimationFrame(frame)
    }
  }, [])

  useEffect(() => {
    if (!modelOpen) {
      setModelMenuAnchorStyle({})
      setModelActive(null)
      return
    }
    const body = bodyRef.current
    const btn = modelBtnRef.current
    if (!body || !btn)
      return
    const bodyRect = body.getBoundingClientRect()
    const btnRect = btn.getBoundingClientRect()
    if (bodyRect.width <= 0 || btnRect.width <= 0) {
      setModelMenuAnchorStyle({})
      return
    }
    const right = Math.max(0, Math.round(bodyRect.right - btnRect.right))
    setModelMenuAnchorStyle(
      menuPlacement === 'bottom'
        ? { right: `${right}px`, top: `${Math.max(0, Math.round(btnRect.bottom - bodyRect.top))}px` }
        : { right: `${right}px`, bottom: `${Math.max(0, Math.round(bodyRect.bottom - btnRect.top))}px` },
    )
  }, [modelOpen, menuPlacement])

  const closeMenus = useCallback((): void => {
    setPlusOpen(false)
    setModelOpen(false)
  }, [])

  const dismissMenus = useCallback((): void => {
    closeMenus()
    tokenMenu.dismiss()
  }, [closeMenus, tokenMenu])

  useEffect(() => {
    if (!anyMenuOpen || !hasDocument())
      return
    const onPointerDown = (event: Event): void => {
      const root = rootRef.current
      if (!root || root.contains(event.target as Node))
        return
      dismissMenus()
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    return () => document.removeEventListener('pointerdown', onPointerDown, true)
  }, [anyMenuOpen, dismissMenus])

  const updateDraft = useCallback((next: string, preserveCursor = false): void => {
    if (!preserveCursor) {
      setCursorIndex(undefined)
      caretTrackedRef.current = false
    }
    setInternalDraft(next)
    onChange?.(next)
  }, [onChange])

  const focus = useCallback((options?: FocusOptions): void => {
    inputRef.current?.focus(options)
  }, [])

  const blur = useCallback((): void => {
    inputRef.current?.blur()
  }, [])

  const launch = useCallback(async (): Promise<void> => {
    const el = composerRef.current
    if (!el || typeof el.animate !== 'function' || readReducedMotion())
      return
    const anim = el.animate(
      [{ transform: 'translateY(0) scale(0.992)' }, { transform: 'none' }],
      { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
    )
    await anim.finished.catch(() => {})
  }, [])

  useImperativeHandle(ref, () => ({
    focus,
    blur,
    launch,
    insert: (text: string) => {
      const separator = draft.length > 0 && !/\s$/.test(draft) ? ' ' : ''
      updateDraft(`${draft}${separator}${text}`)
    },
    closeMenus,
    get box() { return rootRef.current },
    get input() { return inputRef.current },
    get menuOpen() { return anyMenuOpen },
  }), [focus, blur, launch, draft, updateDraft, closeMenus, anyMenuOpen])

  const pickRow = (row: PromptBarSource | PromptBarCommand): void => {
    if (menu === 'at') {
      const src = row as PromptBarSource
      if (src.connectable && !src.connected) {
        onConnectToggle?.(src)
        return
      }
      if (src.attach) {
        const pending = tokenMenu.token
        if (pending)
          updateDraft(draft.slice(0, pending.start))
        onAttach?.()
        closeMenus()
        focus()
        return
      }
      updateDraft(tokenMenu.insert(`@${src.name}`))
      onSourceSelect?.(src)
    }
    else {
      const cmd = row as PromptBarCommand
      updateDraft(tokenMenu.insert(cmd.name))
      onCommandSelect?.(cmd)
    }
    closeMenus()
    focus()
  }

  const send = (): void => {
    if (!canDeliverDraft)
      return
    onSend?.({ text: draft, attachments })
    if (clearOnSend)
      updateDraft('')
    closeMenus()
  }

  const handlePrimaryAction = (): void => {
    if (disabled)
      return
    if (isStopMode) {
      onStop?.()
      closeMenus()
      return
    }
    send()
  }

  const cancelDictation = (): void => {
    if (!isListening)
      return
    setInternalListening(false)
    onDictationCancel?.()
    onListeningChange?.(false)
  }

  const togglePlus = (): void => {
    setModelOpen(false)
    setPlusOpen(prev => !prev)
    tokenMenu.resume()
    focus()
  }

  const toggleModelMenu = (): void => {
    setPlusOpen(false)
    setModelOpen(prev => !prev)
  }

  const selectModel = (entry: PromptBarModel): void => {
    setInternalModel(entry.key)
    onModelChange?.(entry.key)
    setModelOpen(false)
  }

  const moveModel = (direction: 1 | -1): void => {
    const total = models.length
    if (total === 0)
      return
    setModelActive((prev) => {
      if (prev === null)
        return selectedModelIndex < 0 ? (direction === 1 ? 0 : total - 1) : selectedModelIndex
      return (prev + (direction === 1 ? 1 : total - 1)) % total
    })
  }

  const toggleListening = (): void => {
    if (disabled || dictationBlocked || isStopMode)
      return
    const next = !isListening
    setInternalListening(next)
    onListeningChange?.(next)
  }

  const syncCaretFromElement = (el: HTMLTextAreaElement, explicit = false): void => {
    if (explicit)
      caretTrackedRef.current = true
    const pos = el.selectionStart
    if (typeof pos !== 'number') {
      setCursorIndex(undefined)
      return
    }
    if (pos === 0 && !caretTrackedRef.current && el.value.length > 0) {
      setCursorIndex(undefined)
      return
    }
    setCursorIndex(pos)
  }

  const handleInput = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    const el = event.target
    setPlusOpen(false)
    syncCaretFromElement(el)
    updateDraft(el.value, true)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    const nativeComposing = (event.nativeEvent as globalThis.KeyboardEvent).isComposing
    const isComposing = nativeComposing || event.keyCode === 229 || composingRef.current

    if (menuOpen && rows.length > 0 && !isComposing) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        tokenMenu.move(event.key === 'ArrowDown' ? 1 : -1)
        return
      }
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault()
        tokenMenu.jump(event.key === 'Home' ? 0 : rows.length - 1)
        return
      }
      if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
        const row = tokenMenu.activeRow
        if (row) {
          event.preventDefault()
          pickRow(row)
          return
        }
      }
    }

    if (event.key === 'Escape') {
      if (anyMenuOpen) {
        event.preventDefault()
        event.stopPropagation()
        dismissMenus()
        return
      }
      if (isListening) {
        event.preventDefault()
        event.stopPropagation()
        cancelDictation()
        return
      }
      dismissMenus()
      return
    }

    if (event.key === 'Enter' && !event.shiftKey && !isComposing && sendOnEnter) {
      event.preventDefault()
      send()
    }
  }

  const handleModelKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (!modelOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setPlusOpen(false)
        setModelOpen(true)
        moveModel(event.key === 'ArrowDown' ? 1 : -1)
      }
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveModel(event.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      if (models.length > 0)
        setModelActive(event.key === 'Home' ? 0 : models.length - 1)
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      const entry = models[modelHighlightIndex]
      if (entry) {
        event.preventDefault()
        selectModel(entry)
      }
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      setModelOpen(false)
    }
  }

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    onPaste?.(event)
    const files = Array.from(event.clipboardData?.items ?? [])
      .filter(item => item.kind === 'file')
      .map(item => item.getAsFile())
      .filter((file): file is File => Boolean(file))
    if (files.length > 0)
      onAttachmentAdd?.(files)
  }

  const dragHasFiles = (event: DragEvent<HTMLDivElement>): boolean => {
    const types = Array.from(event.dataTransfer?.types ?? [])
    return types.length === 0 || types.includes('Files')
  }

  const handleDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    if (disabled || !dragHasFiles(event))
      return
    event.preventDefault()
    setDragDepth(d => d + 1)
  }

  const handleDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (disabled)
      return
    event.preventDefault()
  }

  const handleDragLeave = (): void => {
    setDragDepth(d => Math.max(0, d - 1))
  }

  const handleDrop = (event: DragEvent<HTMLDivElement>): void => {
    event.preventDefault()
    setDragDepth(0)
    if (disabled)
      return
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length > 0)
      onAttachmentAdd?.(files)
  }

  const attachmentLabel = (item: TxAiAttachment): string => item.name ?? attachmentFallbackLabel
  const removeLabel = (item: TxAiAttachment): string =>
    (removeAttachmentLabelFormatter ?? ((name: string) => `Remove ${name}`))(attachmentLabel(item))

  return (
    <div
      ref={rootRef}
      className={cn(
        'tx-bui-prompt-bar',
        `is-${variant}`,
        `is-surface-${surface}`,
        {
          'is-disabled': disabled,
          'is-morphing': morphing,
          'is-listening': isListening,
          'is-streaming': isStopMode,
          'is-conversing': conversing,
          'is-beam': beamActive,
          'is-voice-glow': voiceGlow || isListening,
          'is-dragover': isDragover,
        },
        className,
      )}
      tabIndex={-1}
      {...rest}
    >
      {(status || runStatus || contextUsage) && (
        <div className="tx-bui-prompt-bar__dock">
          {status ?? (
            <>
              {runStatus && (
                <div
                  className={cn(
                    'tx-bui-prompt-bar__run',
                    runStatus.tone ? `is-${runStatus.tone}` : undefined,
                    { 'is-active': runStatus.active },
                  )}
                >
                  {runStatus.active && <span className="tx-bui-prompt-bar__run-dot" aria-hidden="true" />}
                  {runStatus.step && <span className="tx-bui-prompt-bar__run-step">{runStatus.step}</span>}
                  {runStatus.elapsed && <span className="tx-bui-prompt-bar__run-elapsed">{runStatus.elapsed}</span>}
                </div>
              )}
              {contextUsage && (
                <div className="tx-bui-prompt-bar__context">
                  {contextUsage.label && <span className="tx-bui-prompt-bar__context-label">{contextUsage.label}</span>}
                  {contextPercent !== null && (
                    <>
                      <span className="tx-bui-prompt-bar__context-bar" aria-hidden="true">
                        <span className="tx-bui-prompt-bar__context-fill" style={{ width: `${contextPercent}%` }} />
                      </span>
                      <span className="tx-bui-prompt-bar__context-pct">
                        {contextPercent}
                        %
                      </span>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      <div ref={bodyRef} className="tx-bui-prompt-bar__body">
        {menuOpen && (
          <PromptBarMenu
            id={tokenListboxId}
            rows={rows}
            activeIndex={activeIndex}
            engaged={engaged}
            selectedIndex={activeIndex}
            optionId={tokenOptionId}
            placement={menuPlacement}
            rowHeight={36}
            emptyText={menuEmptyText}
            footerText={menuFooterText}
            label={menu === 'slash' ? commandsHintText : sourcesHintText}
            onPick={row => pickRow(row)}
            onHover={tokenMenu.engage}
            onLeave={tokenMenu.disengage}
            renderRow={({ row }) => (
              <>
                {menu === 'at' && renderSourceIcon && (
                  <span className="tx-bui-prompt-bar__row-icon" aria-hidden="true">
                    {renderSourceIcon({ source: row as PromptBarSource })}
                  </span>
                )}
                <span className="tx-bui-prompt-bar__row-name">{row.name}</span>
                <span className="tx-bui-prompt-bar__row-desc">{row.desc}</span>
                {menu === 'at' && (row as PromptBarSource).connectable && (
                  <span
                    className={cn('tx-bui-prompt-bar__row-connect', {
                      'is-connected': (row as PromptBarSource).connected,
                    })}
                  >
                    {(row as PromptBarSource).connected ? connectedText : connectText}
                  </span>
                )}
              </>
            )}
          />
        )}

        {modelOpen && (
          <PromptBarMenu
            id={modelListboxId}
            rows={models}
            activeIndex={modelHighlightIndex}
            engaged={modelActive !== null}
            selectedIndex={selectedModelIndex}
            optionId={modelOptionId}
            placement={menuPlacement}
            rowHeight={30}
            width={176}
            style={modelMenuAnchorStyle}
            align="end"
            label={modelLabel}
            onPick={entry => selectModel(entry)}
            onHover={setModelActive}
            onLeave={() => setModelActive(null)}
            renderRow={({ row, selected }) => (
              <>
                <span className="tx-bui-prompt-bar__row-name is-grow">{row.name}</span>
                {row.tag && <span className="tx-bui-prompt-bar__row-tag">{row.tag}</span>}
                <span className={cn('tx-bui-prompt-bar__row-check', { 'is-on': selected })} aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 6L9 17l-5-5" />
                  </svg>
                </span>
              </>
            )}
          />
        )}

        <div
          ref={composerRef}
          className={cn('tx-bui-prompt-bar__composer', {
            'is-relaxed': attachments.length > 0 || expanded || Boolean(tray),
          })}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <div className="tx-bui-prompt-bar__glow" style={{ opacity: glowOpacity }} aria-hidden="true">
            {renderVoiceBeam?.({ active: glowOpacity > 0, level: voiceLevel })}
          </div>

          <span ref={measureRef} className="tx-bui-prompt-bar__measure" aria-hidden="true">{draft}</span>

          {tray && trayPlacement === 'top' && (
            <div
              className="tx-bui-prompt-bar__tray is-top"
              role={trayLabel ? 'group' : undefined}
              aria-label={trayLabel || undefined}
            >
              {tray}
            </div>
          )}

          {renderVoiceDraft && (
            <div className="tx-bui-prompt-bar__voice-draft">
              {renderVoiceDraft({ listening: isListening, elapsedMs: dictationElapsedMs })}
            </div>
          )}

          {renderAttachments
            ? renderAttachments({ attachments })
            : attachments.length > 0 && (
              <div className="tx-bui-prompt-bar__attachments">
                {attachments.map(item => (
                  <span key={item.id} className="tx-bui-prompt-bar__attachment">
                    <span className="tx-bui-prompt-bar__attachment-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                        <path d="M14 2v6h6" />
                      </svg>
                    </span>
                    <span className="tx-bui-prompt-bar__attachment-name">{attachmentLabel(item)}</span>
                    <button
                      type="button"
                      className="tx-bui-prompt-bar__attachment-remove"
                      aria-label={removeLabel(item)}
                      onClick={() => onAttachmentRemove?.(item.id)}
                    >
                      <svg viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M18 6L6 18M6 6l12 12" />
                      </svg>
                    </button>
                  </span>
                ))}
              </div>
            )}

          <div
            ref={controlsRef}
            className={cn('tx-bui-prompt-bar__controls', {
              'is-expanded': expanded,
              'is-leadless': !hasLeadTools,
            })}
          >
            {hasLeadTools && (
              <div ref={leadRef} className="tx-bui-prompt-bar__lead">
                {hasSources && (
                  <button
                    type="button"
                    className={cn('tx-bui-prompt-bar__control tx-bui-prompt-bar__plus', { 'is-on': plusOpen })}
                    aria-label={attachLabel}
                    aria-expanded={plusOpen}
                    disabled={disabled}
                    onClick={togglePlus}
                  >
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 5v14M5 12h14" />
                    </svg>
                  </button>
                )}

                {showDictationBar
                  ? (
                      <div className="tx-bui-prompt-bar__dictate-bar">
                        <span className="tx-bui-prompt-bar__rec-dot" aria-hidden="true" />
                        <span className="tx-bui-prompt-bar__dictate-status">{dictationStatusResolved}</span>
                        {Boolean(dictationElapsedMs) && (
                          <span className="tx-bui-prompt-bar__dictate-timer">{dictationTimerText}</span>
                        )}
                        {dictationEscHint && (
                          <span className="tx-bui-prompt-bar__dictate-hint">{dictationEscHint}</span>
                        )}
                      </div>
                    )
                  : (
                      <>
                        {typeof toolbarLeft === 'function' ? toolbarLeft({ disabled }) : toolbarLeft}
                        {typeof modeSlot === 'function' ? modeSlot({ disabled }) : modeSlot}
                      </>
                    )}
              </div>
            )}

            {isListening && (
              <span className="tx-bui-prompt-bar__sr-only" role="status" aria-live="polite">
                {dictationStatusResolved}
              </span>
            )}

            <textarea
              ref={inputRef}
              className="tx-bui-prompt-bar__input"
              rows={1}
              value={draft}
              placeholder={resolvedPlaceholder}
              aria-label={ariaLabel ?? resolvedPlaceholder}
              disabled={disabled}
              readOnly={isListening && readonlyWhileListening}
              role={mentionsEnabled ? 'combobox' : undefined}
              aria-haspopup={mentionsEnabled ? 'listbox' : undefined}
              aria-autocomplete={mentionsEnabled ? 'list' : undefined}
              aria-expanded={mentionsEnabled ? menuOpen : undefined}
              aria-controls={menuOpen ? tokenListboxId : undefined}
              aria-activedescendant={activeDescendant}
              onChange={handleInput}
              onKeyDown={handleKeyDown}
              onKeyUp={e => syncCaretFromElement(e.currentTarget, true)}
              onClick={e => syncCaretFromElement(e.currentTarget, true)}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false }}
              onPaste={handlePaste}
              onFocus={onFocus}
              onBlur={onBlur}
            />

            <div ref={trailRef} className="tx-bui-prompt-bar__trail">
              {renderModel
                ? renderModel({ model: selectedModel, open: modelOpen, toggle: toggleModelMenu })
                : models.length > 0 && (
                  <button
                    ref={modelBtnRef}
                    type="button"
                    className="tx-bui-prompt-bar__model"
                    aria-label={modelLabel}
                    role="combobox"
                    aria-haspopup="listbox"
                    aria-expanded={modelOpen}
                    aria-controls={modelOpen ? modelListboxId : undefined}
                    aria-activedescendant={modelDescendant}
                    disabled={disabled}
                    onClick={toggleModelMenu}
                    onKeyDown={handleModelKeyDown}
                  >
                    <span>{selectedModel?.name}</span>
                    {selectedModel?.effort && (
                      <span className="tx-bui-prompt-bar__model-effort">{selectedModel.effort}</span>
                    )}
                    <span className="tx-bui-prompt-bar__model-chevron" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M6 9l6 6 6-6" />
                      </svg>
                    </span>
                  </button>
                )}

              {renderActions?.({ send, stop: () => onStop?.(), canSend: canDeliverDraft })}

              {dictatable && (
                <div
                  className={cn('tx-bui-prompt-bar__dictate-slot', { 'is-yielding': isStopMode })}
                  inert={isStopMode ? true : undefined}
                >
                  <button
                    type="button"
                    className={cn('tx-bui-prompt-bar__control tx-bui-prompt-bar__dictate', { 'is-on': isListening })}
                    aria-label={isListening ? stopDictationLabel : startDictationLabel}
                    aria-pressed={isListening}
                    disabled={disabled || dictationBlocked || isStopMode}
                    onClick={toggleListening}
                  >
                    {isListening
                      ? (
                          <span className="tx-bui-prompt-bar__bars" aria-hidden="true">
                            <span className="tx-bui-prompt-bar__bar" />
                            <span className="tx-bui-prompt-bar__bar" />
                            <span className="tx-bui-prompt-bar__bar" />
                          </span>
                        )
                      : (
                          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
                            <path d="M19 10v2a7 7 0 0 1-14 0v-2M12 19v3" />
                          </svg>
                        )}
                  </button>
                </div>
              )}

              <div className={cn('tx-bui-prompt-bar__send-slot', { 'has-dictate-neighbor': dictatable })}>
                <button
                  ref={sendRef}
                  type="button"
                  className={cn('tx-bui-prompt-bar__control tx-bui-prompt-bar__send', {
                    'is-ready': !isStopMode && canSend,
                    'is-stop': isStopMode,
                    'is-queue': isQueueActive,
                  })}
                  aria-label={primaryActionLabel}
                  disabled={!canSend}
                  onClick={handlePrimaryAction}
                >
                  {isStopMode && <span className="tx-bui-prompt-bar__send-ring" aria-hidden="true" />}
                  {isStopMode
                    ? (
                        <span className="tx-bui-prompt-bar__send-stop">
                          <span className="tx-bui-prompt-bar__stop-glyph" aria-hidden="true" />
                          <span className="tx-bui-prompt-bar__stop-label">{stopText}</span>
                        </span>
                      )
                    : isQueueActive
                      ? (
                          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M5 12h14M12 5v14" />
                          </svg>
                        )
                      : (
                          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M12 19V5M5 12l7-7 7 7" />
                          </svg>
                        )}
                </button>
              </div>
            </div>
          </div>

          {tray && trayPlacement === 'bottom' && (
            <div
              className="tx-bui-prompt-bar__tray is-bottom"
              role={trayLabel ? 'group' : undefined}
              aria-label={trayLabel || undefined}
            >
              {tray}
            </div>
          )}
        </div>
      </div>
    </div>
  )
})

TxPromptBar.displayName = 'TxPromptBar'
