// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { HTMLAttributes, ReactNode } from 'react'
import { forwardRef, useId, useState } from 'react'
import { cn } from '../../utils/cn'
import { TxSignalMeter } from '../pro/signal-meter'
import { TxButton } from '../TxButton'
import { useMorphWindow } from './hooks'

export type RecommendationConfidence = 'high' | 'medium' | 'low' | 'none'

export type RecommendationCtaTone = 'accent' | 'ink' | 'danger'

export interface RecommendationOption {
  key: string
  text?: string
  short: string
  /** @default 'none' */
  confidence?: RecommendationConfidence
  signal?: number
  tone?: string
  label: string
  /** @default 'Accept' */
  cta?: string
  /** @default 'ink' */
  ctaTone?: RecommendationCtaTone
}

export interface RecommendationCardProps {
  title: string
  options: RecommendationOption[]
  value?: string
  defaultValue?: string
  open?: boolean
  defaultOpen?: boolean
  accepted?: boolean
  defaultAccepted?: boolean
  alternativesLabel?: string
  otherOptionsLabel?: string
  acceptedLabel?: string
  acceptLabel?: string
}

export interface TxRecommendationCardProps
  extends RecommendationCardProps,
  Omit<HTMLAttributes<HTMLDivElement>, keyof RecommendationCardProps | 'children' | 'onChange' | 'onSelect' | 'title'> {
  onChange?: (key: string) => void
  onOpenChange?: (open: boolean) => void
  onAcceptedChange?: (accepted: boolean) => void
  onAccept?: (option: RecommendationOption) => void
  onSelect?: (option: RecommendationOption) => void
  renderBody?: (ctx: { option: RecommendationOption }) => ReactNode
  renderMeter?: (ctx: { option: RecommendationOption }) => ReactNode
  footerExtra?: ReactNode
}

const SIGNAL_BY_CONFIDENCE: Record<RecommendationConfidence, number> = {
  high: 3,
  medium: 2,
  low: 1,
  none: 0,
}

const TONE_BY_CONFIDENCE: Record<RecommendationConfidence, string> = {
  high: 'var(--tx-bui-green, #189a4d)',
  medium: 'var(--tx-bui-orange, #ef720c)',
  low: 'var(--tx-bui-red, #e3474c)',
  none: 'var(--tx-bui-ink-3, #9a9da3)',
}

function signalOf(option: RecommendationOption): number {
  return option.signal ?? SIGNAL_BY_CONFIDENCE[option.confidence ?? 'none']
}

function toneOf(option: RecommendationOption): string {
  return option.tone ?? TONE_BY_CONFIDENCE[option.confidence ?? 'none']
}

export const TxRecommendationCard = forwardRef<HTMLDivElement, TxRecommendationCardProps>((
  {
    title,
    options,
    value,
    defaultValue,
    open,
    defaultOpen = false,
    accepted,
    defaultAccepted = false,
    alternativesLabel = 'Alternatives',
    otherOptionsLabel = 'Other options',
    acceptedLabel = 'Accepted',
    acceptLabel = 'Accept',
    onChange,
    onOpenChange,
    onAcceptedChange,
    onAccept,
    onSelect,
    renderBody,
    renderMeter,
    footerExtra,
    className,
    ...rest
  },
  ref,
) => {
  const drawerId = useId()
  const [internalKey, setInternalKey] = useState<string | undefined>(defaultValue)
  const [internalOpen, setInternalOpen] = useState<boolean>(defaultOpen)
  const [internalAccepted, setInternalAccepted] = useState<boolean>(defaultAccepted)

  const activeKey = value ?? internalKey ?? options[0]?.key
  const active = options.find(option => option.key === activeKey) ?? options[0]
  const others = options.filter(option => option.key !== active?.key)

  const isOpen = open ?? internalOpen
  const isAccepted = accepted ?? internalAccepted
  const morphing = useMorphWindow(String(isOpen), 100)

  const setOpenState = (next: boolean): void => {
    if (isOpen === next)
      return
    setInternalOpen(next)
    onOpenChange?.(next)
  }

  const setAcceptedState = (next: boolean): void => {
    if (isAccepted === next)
      return
    setInternalAccepted(next)
    onAcceptedChange?.(next)
  }

  const select = (option: RecommendationOption): void => {
    setInternalKey(option.key)
    onChange?.(option.key)
    onSelect?.(option)
    setAcceptedState(false)
    setOpenState(false)
  }

  const accept = (): void => {
    if (!active)
      return
    setAcceptedState(true)
    onAccept?.(active)
  }

  if (!active)
    return null

  return (
    <div
      ref={ref}
      className={cn('tx-bui-recommendation-card', { 'is-morphing': morphing }, className)}
      {...rest}
    >
      <div className="tx-bui-recommendation-card__head">
        <span className="tx-bui-recommendation-card__title">{title}</span>
        <p key={active.key} className="tx-bui-recommendation-card__body">
          {renderBody ? renderBody({ option: active }) : active.text}
        </p>
      </div>

      <div
        id={drawerId}
        className={cn('tx-bui-recommendation-card__drawer', { 'is-open': isOpen })}
      >
        <div className="tx-bui-recommendation-card__drawer-clip" inert={!isOpen || undefined}>
          <div className="tx-bui-recommendation-card__drawer-inner">
            <p className="tx-bui-recommendation-card__drawer-title">
              {otherOptionsLabel}
            </p>
            {others.map(option => (
              <button
                key={option.key}
                type="button"
                className="tx-bui-recommendation-card__alt"
                onClick={() => select(option)}
              >
                {renderMeter
                  ? renderMeter({ option })
                  : <TxSignalMeter value={signalOf(option)} tone={toneOf(option)} />}
                <span className="tx-bui-recommendation-card__alt-text">{option.short}</span>
                <span className="tx-bui-recommendation-card__alt-label">{option.label}</span>
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="tx-bui-recommendation-card__footer">
        <span className="tx-bui-recommendation-card__confidence">
          {renderMeter
            ? renderMeter({ option: active })
            : <TxSignalMeter value={signalOf(active)} tone={toneOf(active)} />}
          <span className="tx-bui-recommendation-card__confidence-label">{active.label}</span>
        </span>

        <span className="tx-bui-recommendation-card__actions">
          {footerExtra}
          <TxButton
            className={cn('tx-bui-recommendation-card__alternatives', { 'is-open': isOpen })}
            size="sm"
            variant="secondary"
            aria-expanded={isOpen}
            aria-controls={drawerId}
            onClick={() => setOpenState(!isOpen)}
          >
            {alternativesLabel}
          </TxButton>
          <TxButton
            className={cn(
              'tx-bui-recommendation-card__accept',
              `is-tone-${active.ctaTone ?? 'ink'}`,
              { 'is-accepted': isAccepted },
            )}
            size="sm"
            variant={isAccepted ? 'success' : active.ctaTone === 'danger' ? 'danger' : 'primary'}
            onClick={accept}
          >
            {isAccepted ? acceptedLabel : (active.cta ?? acceptLabel)}
          </TxButton>
        </span>
      </div>
    </div>
  )
})

TxRecommendationCard.displayName = 'TxRecommendationCard'
