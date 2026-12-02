import type { CSSProperties, KeyboardEvent, ReactNode } from 'react'
import { hasDocument } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useControllableState } from '../../hooks/useControllableState'
import { allocateZIndex, trapFocusInContainer, useFocusReturn } from '../../hooks/useDismissableLayer'
import { cn, mergeRefs } from '../../utils/cn'
import { BuiltinIcon } from '../../utils/icons'

export type CommandPaletteSurface = 'pure' | 'mask' | 'blur' | 'glass' | 'refraction' | 'acrylic' | 'mica' | 'flat' | 'plain'

export interface CommandPaletteItem {
  id: string
  title: string
  description?: string
  keywords?: string[]
  group?: string
  icon?: string | ReactNode
  shortcut?: string
  disabled?: boolean
}

export interface TxCommandPaletteProps {
  /** Controlled visibility (React style). */
  open?: boolean
  /** Alias for Vue `modelValue`. */
  modelValue?: boolean
  /** Initial visibility when uncontrolled. */
  defaultOpen?: boolean
  commands?: CommandPaletteItem[]
  placeholder?: string
  emptyText?: string
  maxHeight?: number
  autoFocus?: boolean
  closeOnSelect?: boolean
  overlayClass?: string
  panelClass?: string
  /** Controlled search query. */
  query?: string
  defaultQuery?: string
  ariaLabel?: string
  /** Surface material. @default 'refraction' */
  surface?: CommandPaletteSurface
  surfaceColor?: string
  surfaceOpacity?: number
  renderEmpty?: (context: { query: string, emptyText: string }) => ReactNode
  renderFooter?: (context: { query: string, visibleCount: number }) => ReactNode
  onOpenChange?: (open: boolean) => void
  onSelect?: (item: CommandPaletteItem) => void
  onOpen?: () => void
  onClose?: () => void
  onQueryChange?: (query: string) => void
}

function highlightParts(text: string, query: string): Array<{ text: string, highlighted: boolean }> {
  if (!text)
    return [{ text, highlighted: false }]
  const tokens = query
    .split(/\s+/)
    .map(t => t.trim().toLowerCase())
    .filter(Boolean)
  if (tokens.length === 0)
    return [{ text, highlighted: false }]

  const lower = text.toLowerCase()
  const ranges: Array<{ start: number, end: number }> = []
  for (const token of tokens) {
    let from = 0
    while (from < lower.length) {
      const idx = lower.indexOf(token, from)
      if (idx === -1)
        break
      ranges.push({ start: idx, end: idx + token.length })
      from = idx + token.length
    }
  }
  if (ranges.length === 0)
    return [{ text, highlighted: false }]

  ranges.sort((a, b) => a.start - b.start)
  const merged: Array<{ start: number, end: number }> = []
  for (const r of ranges) {
    const cur = merged[merged.length - 1]
    if (!cur || r.start > cur.end)
      merged.push({ ...r })
    else
      cur.end = Math.max(cur.end, r.end)
  }

  const parts: Array<{ text: string, highlighted: boolean }> = []
  let cursor = 0
  for (const r of merged) {
    if (r.start > cursor)
      parts.push({ text: text.slice(cursor, r.start), highlighted: false })
    parts.push({ text: text.slice(r.start, r.end), highlighted: true })
    cursor = r.end
  }
  if (cursor < text.length)
    parts.push({ text: text.slice(cursor), highlighted: false })
  return parts
}

export const TxCommandPalette = forwardRef<HTMLDivElement, TxCommandPaletteProps>((
  {
    open,
    modelValue,
    defaultOpen = false,
    commands = [],
    placeholder = 'Search commands',
    emptyText = 'No commands found',
    maxHeight = 320,
    autoFocus = true,
    closeOnSelect = true,
    overlayClass,
    panelClass,
    query: controlledQuery,
    defaultQuery = '',
    ariaLabel = 'Command palette',
    surface = 'refraction',
    surfaceColor,
    surfaceOpacity,
    renderEmpty,
    renderFooter,
    onOpenChange,
    onSelect,
    onOpen,
    onClose,
    onQueryChange,
  },
  ref,
) => {
  const controlledOpen = open ?? modelValue
  const [visible, setVisible] = useControllableState<boolean>({
    value: controlledOpen,
    defaultValue: defaultOpen,
    onChange: (next) => {
      onOpenChange?.(next)
      if (next)
        onOpen?.()
      else
        onClose?.()
    },
  })

  const [query, setQuery] = useControllableState<string>({
    value: controlledQuery,
    defaultValue: defaultQuery,
    onChange: onQueryChange,
  })

  const listId = useId()
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const [zIndex, setZIndex] = useState(() => allocateZIndex())
  const [activeIndex, setActiveIndex] = useState(-1)
  const composingRef = useRef(false)

  useFocusReturn(visible, overlayRef)

  const filteredCommands = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q)
      return commands
    return commands.filter((cmd) => {
      const haystack = [cmd.title, cmd.description ?? '', cmd.group ?? '', ...(cmd.keywords ?? [])]
        .join(' ')
        .toLowerCase()
      return haystack.includes(q)
    })
  }, [commands, query])

  const groupedCommands = useMemo(() => {
    const hasGroups = filteredCommands.some(c => Boolean(c.group))
    if (!hasGroups)
      return [{ group: '', items: filteredCommands.map((cmd, idx) => ({ cmd, flatIndex: idx })) }]
    const map = new Map<string, Array<{ cmd: CommandPaletteItem, flatIndex: number }>>()
    filteredCommands.forEach((cmd, flatIndex) => {
      const g = cmd.group ?? ''
      const list = map.get(g)
      if (list)
        list.push({ cmd, flatIndex })
      else
        map.set(g, [{ cmd, flatIndex }])
    })
    return Array.from(map.entries()).map(([group, items]) => ({ group, items }))
  }, [filteredCommands])

  useEffect(() => {
    if (visible) {
      setZIndex(allocateZIndex())
      setActiveIndex(filteredCommands.findIndex(c => !c.disabled))
      if (autoFocus) {
        const frame = requestAnimationFrame(() => inputRef.current?.focus())
        return () => cancelAnimationFrame(frame)
      }
    }
    else {
      if (query !== '')
        setQuery('')
      setActiveIndex(-1)
    }
  }, [visible])

  useEffect(() => {
    if (visible)
      setActiveIndex(filteredCommands.findIndex(c => !c.disabled))
  }, [filteredCommands, visible])

  useEffect(() => {
    if (!visible || !hasDocument())
      return
    const onDocKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented)
        return
      if (event.key === 'Tab') {
        trapFocusInContainer(event, overlayRef.current)
        return
      }
      if (event.key === 'Escape' && !event.isComposing && !composingRef.current) {
        event.preventDefault()
        setVisible(false)
      }
    }
    document.addEventListener('keydown', onDocKeyDown)
    return () => document.removeEventListener('keydown', onDocKeyDown)
  }, [visible, setVisible])

  if (!visible || !hasDocument())
    return null

  const moveActive = (delta: number) => {
    const n = filteredCommands.length
    if (!n)
      return
    let next = activeIndex < 0 ? (delta > 0 ? -1 : n) : activeIndex
    for (let i = 0; i < n; i += 1) {
      next = (next + delta + n) % n
      if (!filteredCommands[next]?.disabled) {
        setActiveIndex(next)
        return
      }
    }
    setActiveIndex(-1)
  }

  const selectItem = (item: CommandPaletteItem) => {
    if (item.disabled)
      return
    onSelect?.(item)
    if (closeOnSelect)
      setVisible(false)
  }

  const handleInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || composingRef.current || filteredCommands.length === 0)
      return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveActive(1)
    }
    else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveActive(-1)
    }
    else if (event.key === 'Enter') {
      event.preventDefault()
      const current = activeIndex >= 0 ? filteredCommands[activeIndex] : undefined
      if (current && !current.disabled)
        selectItem(current)
    }
  }

  const activeOptionId = activeIndex >= 0 && activeIndex < filteredCommands.length
    ? `${listId}-opt-${activeIndex}`
    : undefined

  const panelStyle = {
    '--tx-command-palette-max': `${maxHeight}px`,
    ...(surfaceColor ? { '--tx-command-palette-surface': surfaceColor } : {}),
    ...(surfaceOpacity !== undefined ? { '--tx-command-palette-opacity': String(surfaceOpacity) } : {}),
  } as CSSProperties

  return createPortal(
    <div
      ref={mergeRefs(ref, overlayRef)}
      className={cn('tx-command-palette__overlay', overlayClass)}
      style={{ zIndex }}
      role="dialog"
      aria-modal="true"
      aria-label={ariaLabel}
      onClick={(e) => {
        if (e.target === e.currentTarget)
          setVisible(false)
      }}
    >
      <div
        className={cn('tx-command-palette__panel', `tx-command-palette__panel--${surface}`, panelClass)}
        style={panelStyle}
      >
        <div className="tx-command-palette__body">
          <div className="tx-command-palette__search">
            <span className="tx-command-palette__search-icon" aria-hidden="true">
              <BuiltinIcon name="search" size={16} />
            </span>
            <input
              ref={inputRef}
              className="tx-command-palette__input"
              type="text"
              value={query}
              placeholder={placeholder}
              role="combobox"
              aria-label={placeholder}
              aria-expanded={true}
              aria-controls={listId}
              aria-activedescendant={activeOptionId}
              onChange={e => setQuery(e.target.value)}
              onKeyDown={handleInputKeyDown}
              onCompositionStart={() => { composingRef.current = true }}
              onCompositionEnd={() => { composingRef.current = false }}
            />
          </div>

          <div id={listId} className="tx-command-palette__list" role="listbox" aria-label={ariaLabel}>
            {groupedCommands.map(section => (
              <div key={section.group || '__default__'} className="tx-command-palette__group">
                {section.group && (
                  <div className="tx-command-palette__group-label" role="presentation">
                    {section.group}
                  </div>
                )}
                {section.items.map(({ cmd, flatIndex }) => {
                  const isActive = flatIndex === activeIndex
                  return (
                    <button
                      key={cmd.id}
                      id={`${listId}-opt-${flatIndex}`}
                      type="button"
                      className={cn('tx-command-palette__item', {
                        'is-active': isActive,
                        'is-disabled': cmd.disabled,
                      })}
                      role="option"
                      aria-selected={isActive}
                      aria-disabled={cmd.disabled || undefined}
                      tabIndex={-1}
                      onMouseEnter={() => {
                        if (!cmd.disabled)
                          setActiveIndex(flatIndex)
                      }}
                      onClick={() => selectItem(cmd)}
                    >
                      {cmd.icon && (
                        <span className="tx-command-palette__icon" aria-hidden="true">
                          {typeof cmd.icon === 'string' ? <i className={cmd.icon} /> : cmd.icon}
                        </span>
                      )}
                      <span className="tx-command-palette__content">
                        <span className="tx-command-palette__title">
                          {highlightParts(cmd.title, query).map((part, pIdx) =>
                            part.highlighted
                              ? <mark key={pIdx} className="tx-command-palette__highlight">{part.text}</mark>
                              : <span key={pIdx}>{part.text}</span>,
                          )}
                        </span>
                        {cmd.description && (
                          <span className="tx-command-palette__desc">
                            {highlightParts(cmd.description, query).map((part, pIdx) =>
                              part.highlighted
                                ? <mark key={pIdx} className="tx-command-palette__highlight">{part.text}</mark>
                                : <span key={pIdx}>{part.text}</span>,
                            )}
                          </span>
                        )}
                      </span>
                      {cmd.shortcut && <span className="tx-command-palette__shortcut">{cmd.shortcut}</span>}
                    </button>
                  )
                })}
              </div>
            ))}

            {filteredCommands.length === 0 && (
              <div className="tx-command-palette__empty">
                {renderEmpty ? renderEmpty({ query, emptyText }) : emptyText}
              </div>
            )}
          </div>

          {renderFooter && renderFooter({ query, visibleCount: filteredCommands.length })}
        </div>
      </div>
    </div>,
    document.body,
  )
})

TxCommandPalette.displayName = 'TxCommandPalette'
