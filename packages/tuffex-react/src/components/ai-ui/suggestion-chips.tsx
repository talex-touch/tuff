import type { CSSProperties, HTMLAttributes } from 'react'
import type { TxAiSuggestion } from './shared-types'
import { forwardRef } from 'react'
import { cn } from '../../utils/cn'

export interface TxSuggestionChipsProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children' | 'onSelect'> {
  suggestions: TxAiSuggestion[]
  /** `list` stacks follow-ups into rule-separated rows. @default 'wrap' */
  layout?: 'wrap' | 'list'
  onSelect?: (suggestion: TxAiSuggestion) => void
}

export const TxSuggestionChips = forwardRef<HTMLDivElement, TxSuggestionChipsProps>((
  {
    suggestions,
    layout = 'wrap',
    onSelect,
    className,
    ...rest
  },
  ref,
) => {
  if (suggestions.length === 0)
    return null

  return (
    <div
      ref={ref}
      className={cn('tx-suggestion-chips', { 'is-list': layout === 'list' }, className)}
      role="list"
      {...rest}
    >
      {suggestions.map((suggestion, index) => (
        layout === 'list'
          ? (
              <button
                key={suggestion.id}
                type="button"
                className="tx-suggestion-chips__chip"
                role="listitem"
                style={{ '--tx-suggestion-chips-index': index } as CSSProperties}
                onClick={() => onSelect?.(suggestion)}
              >
                <span className="tx-suggestion-chips__glyph" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 10l-5 5 5 5" />
                    <path d="M20 4v7a4 4 0 0 1-4 4H4" />
                  </svg>
                </span>
                {suggestion.text}
              </button>
            )
          : (
              <button
                key={suggestion.id}
                type="button"
                className="tx-suggestion-chips__chip"
                role="listitem"
                onClick={() => onSelect?.(suggestion)}
              >
                {suggestion.text}
              </button>
            )
      ))}
    </div>
  )
})

TxSuggestionChips.displayName = 'TxSuggestionChips'
