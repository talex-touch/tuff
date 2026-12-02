// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes, KeyboardEvent, ReactNode } from 'react'
import { forwardRef, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useControllableState } from '../../hooks/useControllableState'
import { cn } from '../../utils/cn'

export interface SearchPanelItem {
  id: string
  label: string
  keywords?: string[]
  description?: string
  disabled?: boolean
}

export interface TxSearchPanelHandle {
  focus: () => void
  blur: () => void
  clear: () => void
}

export interface TxSearchPanelProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'onSelect' | 'defaultValue'> {
  value?: string
  modelValue?: string
  defaultValue?: string
  items?: SearchPanelItem[]
  /** Optional recent items shown when query is empty. */
  recent?: SearchPanelItem[]
  /** Optional suggestion items shown when query is empty. */
  suggestions?: SearchPanelItem[]
  recentLabel?: string
  suggestionsLabel?: string
  placeholder?: string
  ariaLabel?: string
  idleCount?: number
  emptyThreshold?: number
  emptyTitle?: string
  emptyDescription?: string
  clearLabel?: string
  listLabel?: string
  minHeight?: number | string
  filter?: (items: SearchPanelItem[], query: string) => SearchPanelItem[]
  clearable?: boolean
  disabled?: boolean
  renderItem?: (context: { item: SearchPanelItem, active: boolean, query: string }) => ReactNode
  renderEmpty?: (context: { query: string }) => ReactNode
  footer?: ReactNode
  onValueChange?: (value: string) => void
  onQueryChange?: (value: string) => void
  onSelect?: (item: SearchPanelItem) => void
  onClear?: () => void
}

function defaultSearchFilter(items: SearchPanelItem[], value: string): SearchPanelItem[] {
  const needle = value.trim().toLowerCase()
  if (!needle)
    return items
  return items.filter(item =>
    [item.label, item.description ?? '', ...(item.keywords ?? [])].join(' ').toLowerCase().includes(needle),
  )
}

export const TxSearchPanel = forwardRef<TxSearchPanelHandle, TxSearchPanelProps>((
  {
    value,
    modelValue,
    defaultValue = '',
    items = [],
    recent,
    suggestions,
    recentLabel = 'Recent',
    suggestionsLabel = 'Suggestions',
    placeholder = 'Search',
    ariaLabel,
    idleCount = 5,
    emptyThreshold = 3,
    emptyTitle = 'No results found',
    emptyDescription = 'Adjust your search to try again',
    clearLabel = 'Clear search',
    listLabel = 'Search results',
    minHeight = 248,
    filter,
    clearable = true,
    disabled = false,
    renderItem,
    renderEmpty,
    footer,
    onValueChange,
    onQueryChange,
    onSelect,
    onClear,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const controlled = value ?? modelValue
  const [query, setQuery] = useControllableState<string>({
    value: controlled,
    defaultValue,
    onChange: (next) => {
      onValueChange?.(next)
      onQueryChange?.(next)
    },
  })

  const uid = useId()
  const listId = `${uid}-list`
  const inputRef = useRef<HTMLInputElement | null>(null)
  const composingRef = useRef(false)

  const idleMode = !query
  const results = useMemo(() => {
    if (idleMode) {
      if (recent?.length || suggestions?.length)
        return [...(recent ?? []), ...(suggestions ?? [])]
      return idleCount > 0 ? items.slice(0, idleCount) : items
    }
    return (filter ?? defaultSearchFilter)(items, query)
  }, [idleMode, recent, suggestions, idleCount, items, filter, query])

  const showEmpty = query.length >= emptyThreshold && results.length === 0
  const [activeIndex, setActiveIndex] = useState(() => results.findIndex(item => !item.disabled))

  useEffect(() => {
    setActiveIndex(results.findIndex(item => !item.disabled))
  }, [results])

  const clear = () => {
    if (!query)
      return
    setQuery('')
    onClear?.()
    inputRef.current?.focus()
  }

  useImperativeHandle(ref, () => ({
    focus: () => inputRef.current?.focus(),
    blur: () => inputRef.current?.blur(),
    clear,
  }))

  const moveActive = (delta: number) => {
    const count = results.length
    if (!count)
      return
    let next = activeIndex < 0 ? (delta > 0 ? -1 : count) : activeIndex
    for (let i = 0; i < count; i += 1) {
      next = (next + delta + count) % count
      if (!results[next]?.disabled) {
        setActiveIndex(next)
        return
      }
    }
    setActiveIndex(-1)
  }

  const moveToEdge = (edge: 'start' | 'end') => {
    if (results.length === 0)
      return
    if (edge === 'start') {
      setActiveIndex(results.findIndex(item => !item.disabled))
      return
    }
    for (let i = results.length - 1; i >= 0; i -= 1) {
      if (!results[i]?.disabled) {
        setActiveIndex(i)
        return
      }
    }
    setActiveIndex(-1)
  }

  const selectItem = (item: SearchPanelItem) => {
    if (item.disabled)
      return
    onSelect?.(item)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || composingRef.current)
      return
    if (event.key === 'Escape') {
      if (!query)
        return
      event.preventDefault()
      clear()
      return
    }
    if (results.length === 0)
      return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveActive(1)
    }
    else if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveActive(-1)
    }
    else if (event.key === 'Home') {
      event.preventDefault()
      moveToEdge('start')
    }
    else if (event.key === 'End') {
      event.preventDefault()
      moveToEdge('end')
    }
    else if (event.key === 'Enter') {
      event.preventDefault()
      const current = activeIndex >= 0 ? results[activeIndex] : undefined
      if (current && !current.disabled)
        selectItem(current)
    }
  }

  const activeOptionId = !showEmpty && activeIndex >= 0 && activeIndex < results.length
    ? `${uid}-opt-${activeIndex}`
    : undefined

  const rootStyle = {
    '--tx-bui-search-panel-min-height': typeof minHeight === 'number' ? `${minHeight}px` : minHeight,
    ...style,
  } as CSSProperties

  const recentCount = idleMode ? (recent?.length ?? 0) : 0

  return (
    <div className={cn('tx-bui-search-panel', className)} style={rootStyle} {...rest}>
      <div className="tx-bui-search-panel__card">
        <div className={cn('tx-bui-search-panel__field', { 'is-disabled': disabled })}>
          <svg
            className="tx-bui-search-panel__field-icon"
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="M21 21l-4.3-4.3" />
          </svg>
          <input
            ref={inputRef}
            className="tx-bui-search-panel__input"
            type="text"
            autoComplete="off"
            value={query}
            placeholder={placeholder}
            disabled={disabled}
            aria-label={ariaLabel || placeholder}
            role="combobox"
            aria-autocomplete="list"
            aria-expanded={!showEmpty && results.length > 0}
            aria-controls={listId}
            aria-activedescendant={activeOptionId}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={handleKeyDown}
            onCompositionStart={() => { composingRef.current = true }}
            onCompositionEnd={() => { composingRef.current = false }}
          />
          {clearable && query && !disabled && (
            <button
              type="button"
              className="tx-bui-search-panel__clear"
              aria-label={clearLabel}
              onClick={clear}
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>

        <div className="tx-bui-search-panel__body">
          {showEmpty
            ? (
                <div className="tx-bui-search-panel__empty" role="status">
                  {renderEmpty
                    ? renderEmpty({ query })
                    : (
                        <div className="tx-bui-search-panel__empty-inner">
                          <span className="tx-bui-search-panel__empty-icon" aria-hidden="true">
                            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
                              <circle cx="11" cy="11" r="7" />
                              <path d="M21 21l-4.3-4.3" />
                            </svg>
                          </span>
                          <div className="tx-bui-search-panel__empty-title">{emptyTitle}</div>
                          <div className="tx-bui-search-panel__empty-desc">{emptyDescription}</div>
                        </div>
                      )}
                </div>
              )
            : (
                <div id={listId} className="tx-bui-search-panel__list" role="listbox" aria-label={listLabel}>
                  {results.map((item, index) => (
                    <div key={`${item.id}-${index}`}>
                      {idleMode && recentCount > 0 && index === 0 && (
                        <div className="tx-bui-search-panel__section" role="presentation">{recentLabel}</div>
                      )}
                      {idleMode && (suggestions?.length ?? 0) > 0 && index === recentCount && (
                        <div className="tx-bui-search-panel__section" role="presentation">{suggestionsLabel}</div>
                      )}
                      <button
                        id={`${uid}-opt-${index}`}
                        type="button"
                        className={cn('tx-bui-search-panel__option', { 'is-active': index === activeIndex })}
                        role="option"
                        aria-selected={index === activeIndex}
                        aria-disabled={item.disabled || undefined}
                        tabIndex={-1}
                        onClick={() => selectItem(item)}
                        onMouseMove={() => {
                          if (!item.disabled)
                            setActiveIndex(index)
                        }}
                      >
                        {renderItem ? renderItem({ item, active: index === activeIndex, query }) : item.label}
                      </button>
                    </div>
                  ))}
                </div>
              )}
        </div>

        {footer}
      </div>
    </div>
  )
})

TxSearchPanel.displayName = 'TxSearchPanel'
