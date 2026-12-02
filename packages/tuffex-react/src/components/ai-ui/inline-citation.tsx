// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { AnchorHTMLAttributes, MouseEvent, ReactNode } from 'react'
import type { TxAiSourceItem } from './shared-types'
import { forwardRef, useEffect, useState } from 'react'
import { cn } from '../../utils/cn'

export interface InlineCitationProps {
  /** The reference this chip points at. */
  source: TxAiSourceItem
  /** Chip text. Defaults to source title or hostname without `www.`. */
  label?: string
  /** Plays the entrance pop. @default true */
  appear?: boolean
}

export interface TxInlineCitationProps
  extends InlineCitationProps,
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof InlineCitationProps | 'children' | 'href'> {
  /** Opening the source is the host's call — the chip never navigates itself. */
  onOpen?: (source: TxAiSourceItem) => void
  /** Replaces the leading favicon (Vue `#icon` slot). */
  icon?: ReactNode | ((ctx: { source: TxAiSourceItem }) => ReactNode)
  /** Replaces the chip text (Vue default slot). */
  children?: ReactNode | ((ctx: { source: TxAiSourceItem, label: string }) => ReactNode)
}

function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  }
  catch {
    return url
  }
}

export const TxInlineCitation = forwardRef<HTMLAnchorElement, TxInlineCitationProps>((
  {
    source,
    label,
    appear = true,
    onOpen,
    onClick,
    icon,
    children,
    className,
    ...rest
  },
  ref,
) => {
  const [iconFailed, setIconFailed] = useState(false)

  useEffect(() => {
    setIconFailed(false)
  }, [source.favicon])

  const resolvedLabel = label ?? source.title ?? domainOf(source.url)

  const handleClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    event.preventDefault()
    onClick?.(event)
    onOpen?.(source)
  }

  const iconNode = icon !== undefined
    ? (typeof icon === 'function' ? icon({ source }) : icon)
    : (source.favicon && !iconFailed
        ? (
            <img
              className="tx-bui-inline-citation__avatar"
              src={source.favicon}
              alt=""
              aria-hidden="true"
              onError={() => setIconFailed(true)}
            />
          )
        : null)

  const labelNode = children !== undefined
    ? (typeof children === 'function' ? children({ source, label: resolvedLabel }) : children)
    : resolvedLabel

  return (
    <a
      ref={ref}
      className={cn('tx-bui-inline-citation', { 'is-appear': appear }, className)}
      href={source.url}
      onClick={handleClick}
      {...rest}
    >
      {iconNode}
      <span className="tx-bui-inline-citation__label">{labelNode}</span>
    </a>
  )
})

TxInlineCitation.displayName = 'TxInlineCitation'
