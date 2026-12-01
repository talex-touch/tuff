import type { HTMLAttributes, MouseEvent } from 'react'
import type { TxAiSourceItem } from './shared-types'
import { forwardRef, useId, useState } from 'react'
import { useControllableState } from '../../hooks/useControllableState'
import { cn } from '../../utils/cn'
import { TxIcon } from '../base-a/primitives'

export interface TxSourcesProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  sources: TxAiSourceItem[]
  /** Builds the collapsed header text. @default (n) => `Used ${n} source(s)` */
  labelFormatter?: (count: number) => string
  open?: boolean
  defaultOpen?: boolean
  /** `stack` swaps the header globe for overlapped leading favicons. @default 'default' */
  variant?: 'default' | 'stack'
  onOpenChange?: (open: boolean) => void
  /** Opening a source is the host's call — links never navigate on their own. */
  onOpen?: (source: TxAiSourceItem) => void
}

function domainOf(source: TxAiSourceItem): string {
  try {
    return new URL(source.url).hostname.replace(/^www\./, '')
  }
  catch {
    return source.url
  }
}

export const TxSources = forwardRef<HTMLDivElement, TxSourcesProps>((
  {
    sources,
    labelFormatter,
    open,
    defaultOpen = false,
    variant = 'default',
    onOpenChange,
    onOpen,
    className,
    ...rest
  },
  ref,
) => {
  const [isOpen, setIsOpen] = useControllableState({
    value: open,
    defaultValue: defaultOpen,
    onChange: onOpenChange,
  })
  const [failedIcons, setFailedIcons] = useState<Set<string>>(() => new Set())
  const bodyId = useId()

  const markFailed = (id: string): void => {
    setFailedIcons((prev) => {
      if (prev.has(id))
        return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  const headerLabel = (labelFormatter ?? ((n: number) => `Used ${n} source${n === 1 ? '' : 's'}`))(sources.length)
  const stackedSources = sources
    .filter(source => Boolean(source.favicon) && !failedIcons.has(source.id))
    .slice(0, 3)

  const handleOpen = (event: MouseEvent<HTMLAnchorElement>, source: TxAiSourceItem): void => {
    event.preventDefault()
    onOpen?.(source)
  }

  return (
    <div ref={ref} className={cn('tx-sources', className)} {...rest}>
      <button
        type="button"
        className="tx-sources__header"
        aria-expanded={isOpen}
        aria-controls={bodyId}
        onClick={() => setIsOpen(!isOpen)}
      >
        {variant === 'stack' && stackedSources.length > 0
          ? (
              <span className="tx-sources__stack" aria-hidden="true">
                {stackedSources.map(source => (
                  <img
                    key={source.id}
                    className="tx-sources__stack-icon"
                    src={source.favicon}
                    alt=""
                    onError={() => markFailed(source.id)}
                  />
                ))}
              </span>
            )
          : (
              <span className="tx-sources__icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2">
                  <circle cx="12" cy="12" r="9" />
                  <path d="M3.5 12h17M12 3.5c2.6 2.4 4 5.3 4 8.5s-1.4 6.1-4 8.5c-2.6-2.4-4-5.3-4-8.5s1.4-6.1 4-8.5Z" />
                </svg>
              </span>
            )}
        <span className="tx-sources__label">{headerLabel}</span>
        <span className={cn('tx-sources__chevron', { 'is-open': isOpen })} aria-hidden="true">
          <TxIcon name="chevron-down" size={12} />
        </span>
      </button>

      <div
        id={bodyId}
        className={cn('tx-sources__collapse', { 'is-open': isOpen })}
        inert={isOpen ? undefined : true}
      >
        <div className="tx-sources__collapse-inner">
          <ol className="tx-sources__list">
            {sources.map((source, index) => (
              <li key={source.id} className="tx-sources__item">
                <a
                  className="tx-sources__link"
                  href={source.url}
                  onClick={event => handleOpen(event, source)}
                >
                  <span className="tx-sources__ordinal">{index + 1}</span>
                  {source.favicon && !failedIcons.has(source.id) && (
                    <img
                      className="tx-sources__favicon"
                      src={source.favicon}
                      alt=""
                      aria-hidden="true"
                      onError={() => markFailed(source.id)}
                    />
                  )}
                  <span className="tx-sources__title">{source.title || domainOf(source)}</span>
                  <span className="tx-sources__domain">{domainOf(source)}</span>
                </a>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  )
})

TxSources.displayName = 'TxSources'
