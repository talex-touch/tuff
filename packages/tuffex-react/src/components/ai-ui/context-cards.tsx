// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes, MouseEvent, ReactNode } from 'react'
import type { TxIconChipTone } from '../base-a/primitives'
import { forwardRef, useEffect, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxIconChip } from '../base-a/primitives'
import { TxCard } from '../TxCard'
import { TxTag } from '../TxTag'
import { readReducedMotion } from './hooks'

export type ContextChunkTone = TxIconChipTone

export interface ContextChunkSource {
  name: string
  badge?: string
  tone?: ContextChunkTone
  href?: string
}

export interface ContextChunk {
  id: string
  title: string
  body?: string
  chars?: string
  source?: ContextChunkSource
}

export interface ContextChunkOpenPayload {
  chunk: ContextChunk
  source: ContextChunkSource
}

export interface ContextChunkProps {
  chunk: ContextChunk
  /** @default true */
  appear?: boolean
  /** @default 0 */
  enterDelay?: number
  /** @default 700 */
  chipDelay?: number
}

export interface TxContextChunkProps
  extends ContextChunkProps,
  Omit<HTMLAttributes<HTMLDivElement>, keyof ContextChunkProps | 'children' | 'title'> {
  onOpen?: (payload: ContextChunkOpenPayload) => void
  renderTitle?: (ctx: { chunk: ContextChunk }) => ReactNode
  renderBody?: (ctx: { chunk: ContextChunk }) => ReactNode
  renderSource?: (ctx: { chunk: ContextChunk, source: ContextChunkSource | undefined }) => ReactNode
}

export const TxContextChunk = forwardRef<HTMLDivElement, TxContextChunkProps>((
  {
    chunk,
    appear = true,
    enterDelay = 0,
    chipDelay = 700,
    onOpen,
    renderTitle,
    renderBody,
    renderSource,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const [chipSettled, setChipSettled] = useState<boolean>(
    () => !appear || readReducedMotion() || chipDelay <= 0,
  )

  useEffect(() => {
    if (!appear || readReducedMotion() || chipDelay <= 0) {
      setChipSettled(true)
      return
    }
    setChipSettled(false)
    const timer = setTimeout(() => setChipSettled(true), chipDelay)
    return () => clearTimeout(timer)
  }, [appear, chipDelay])

  const source = chunk.source
  const cardStyle = {
    '--tx-bui-context-chunk-enter-delay': `${enterDelay}ms`,
    ...style,
  } as CSSProperties

  const handleSourceClick = (event: MouseEvent<HTMLAnchorElement>): void => {
    if (!source?.href)
      return
    event.preventDefault()
    onOpen?.({ chunk, source })
  }

  return (
    <TxCard
      ref={ref}
      className={cn('tx-bui-context-chunk', { 'is-appearing': appear }, className)}
      style={cardStyle}
      variant="solid"
      background="refraction"
      shadow="soft"
      padding={0}
      radius={20}
      {...rest}
    >
      <article className="tx-bui-context-chunk__inner">
        <div className="tx-bui-context-chunk__bar">
          <span className="tx-bui-context-chunk__heading">
            <svg
              className="tx-bui-context-chunk__glyph"
              width="11"
              height="11"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M4 6h16M4 12h16M4 18h10" />
            </svg>
            <span className="tx-bui-context-chunk__title">
              {renderTitle ? renderTitle({ chunk }) : chunk.title}
            </span>
          </span>
          {chunk.chars && <span className="tx-bui-context-chunk__chars">{chunk.chars}</span>}
        </div>

        {(chunk.body || renderBody) && (
          <p className="tx-bui-context-chunk__body">
            {renderBody ? renderBody({ chunk }) : chunk.body}
          </p>
        )}

        {(source || renderSource) && (
          <div className="tx-bui-context-chunk__footer">
            {renderSource
              ? renderSource({ chunk, source })
              : source
                ? (source.href
                    ? (
                        <a
                          className={cn('tx-bui-context-chunk__source is-interactive', { 'is-settled': chipSettled })}
                          href={source.href}
                          onClick={handleSourceClick}
                        >
                          {source.badge && (
                            <TxIconChip size={16} radius={4} tone={source.tone ?? 'neutral'} label={source.badge} />
                          )}
                          <span className="tx-bui-context-chunk__source-name">{source.name}</span>
                          <svg
                            className="tx-bui-context-chunk__external"
                            width="9"
                            height="9"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.5"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M7 17L17 7M7 7h10v10" />
                          </svg>
                        </a>
                      )
                    : (
                        <span className={cn('tx-bui-context-chunk__source', { 'is-settled': chipSettled })}>
                          {source.badge && (
                            <TxIconChip size={16} radius={4} tone={source.tone ?? 'neutral'} label={source.badge} />
                          )}
                          <span className="tx-bui-context-chunk__source-name">{source.name}</span>
                        </span>
                      ))
                : null}
          </div>
        )}
      </article>
    </TxCard>
  )
})

TxContextChunk.displayName = 'TxContextChunk'

export interface ContextCardsProps {
  chunks: ContextChunk[]
  /** @default 'All chunks' */
  title?: string
  total?: number | string
  /** @default true */
  appear?: boolean
  /** @default 100 */
  staggerStep?: number
  /** @default 700 */
  chipDelay?: number
  /** @default 80 */
  chipStaggerStep?: number
}

export interface TxContextCardsProps
  extends ContextCardsProps,
  Omit<HTMLAttributes<HTMLDivElement>, keyof ContextCardsProps | 'children' | 'title'> {
  onOpen?: (payload: ContextChunkOpenPayload) => void
  renderHeader?: () => ReactNode
  renderChunk?: (ctx: { chunk: ContextChunk, index: number }) => ReactNode
  renderChunkTitle?: (ctx: { chunk: ContextChunk }) => ReactNode
  renderChunkBody?: (ctx: { chunk: ContextChunk }) => ReactNode
  renderChunkSource?: (ctx: { chunk: ContextChunk, source: ContextChunkSource | undefined }) => ReactNode
}

export const TxContextCards = forwardRef<HTMLDivElement, TxContextCardsProps>((
  {
    chunks,
    title = 'All chunks',
    total,
    appear = true,
    staggerStep = 100,
    chipDelay = 700,
    chipStaggerStep = 80,
    onOpen,
    renderHeader,
    renderChunk,
    renderChunkTitle,
    renderChunkBody,
    renderChunkSource,
    className,
    ...rest
  },
  ref,
) => {
  const initialCountRef = useRef(chunks.length)

  const enterDelayOf = (index: number) =>
    index < initialCountRef.current ? index * staggerStep : 0

  const chipDelayOf = (index: number) =>
    chipDelay + (index < initialCountRef.current ? index * chipStaggerStep : 0)

  return (
    <div ref={ref} className={cn('tx-bui-context-cards', className)} {...rest}>
      {renderHeader
        ? renderHeader()
        : (title || total !== undefined) && (
            <div className="tx-bui-context-cards__header">
              {title && <span className="tx-bui-context-cards__title">{title}</span>}
              {total !== undefined && (
                <TxTag
                  className="tx-bui-context-cards__total"
                  label={String(total)}
                  size="sm"
                  variant="plain"
                />
              )}
            </div>
          )}

      {chunks.map((item, index) => (
        renderChunk
          ? <div key={item.id}>{renderChunk({ chunk: item, index })}</div>
          : (
              <TxContextChunk
                key={item.id}
                chunk={item}
                appear={appear}
                enterDelay={enterDelayOf(index)}
                chipDelay={chipDelayOf(index)}
                onOpen={onOpen}
                renderTitle={renderChunkTitle}
                renderBody={renderChunkBody}
                renderSource={renderChunkSource}
              />
            )
      ))}
    </div>
  )
})

TxContextCards.displayName = 'TxContextCards'
