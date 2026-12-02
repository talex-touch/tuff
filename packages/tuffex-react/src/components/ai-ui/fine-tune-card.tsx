// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes } from 'react'
import type { TxFlatRadioValue, TxFlatSelectValue } from '../base-b/selection'
import { forwardRef } from 'react'
import { cn } from '../../utils/cn'
import { TxIcon, TxIconChip } from '../base-a/primitives'
import { TxScrubField } from '../base-b/inputs'
import { TxFlatRadio, TxFlatRadioItem, TxFlatSelect, TxFlatSelectItem } from '../base-b/selection'
import { TxCard } from '../TxCard'

export type FineTuneLayout = 'row' | 'col' | 'grid'

export type FineTuneField = 'width' | 'height' | 'radius' | 'opacity'

export interface FineTuneRange {
  min: number
  max: number
}

export interface FineTuneTypeOption {
  value: string
  label: string
}

export interface FineTuneValues {
  layout: FineTuneLayout
  width: number
  height: number
  radius: number
  opacity: number
  type: string | null
}

export interface FineTuneCardProps {
  values: FineTuneValues
  defaults?: Partial<FineTuneValues>
  edited?: boolean
  /** @default 'Fine-tune' */
  title?: string
  /** @default 'Layout' */
  layoutLabel?: string
  layoutLabels?: Partial<Record<FineTuneLayout, string>>
  /** @default 'Type' */
  typeLabel?: string
  typeOptions?: FineTuneTypeOption[]
  /** @default 'Select type' */
  typePlaceholder?: string
  /** @default 'Adjust' */
  adjustLabel?: string
  /** @default 'Edited' */
  editedLabel?: string
  fieldLabels?: Partial<Record<FineTuneField, string>>
  valueLabelFormatter?: (label: string) => string
  ranges?: Partial<Record<FineTuneField, FineTuneRange>>
  disabled?: boolean
}

export interface TxFineTuneCardProps
  extends FineTuneCardProps,
  Omit<HTMLAttributes<HTMLDivElement>, keyof FineTuneCardProps | 'children' | 'onChange' | 'title'> {
  onValuesChange?: (values: FineTuneValues) => void
  onChange?: <K extends keyof FineTuneValues>(key: K, value: FineTuneValues[K]) => void
}

const LAYOUTS: FineTuneLayout[] = ['row', 'col', 'grid']
const LAYOUT_DOTS: Record<FineTuneLayout, number> = { row: 3, col: 2, grid: 4 }
const DEFAULT_LABELS: Record<FineTuneField, string> = {
  width: 'W',
  height: 'H',
  radius: 'Radius',
  opacity: 'Opacity',
}
const DEFAULT_RANGES: Record<FineTuneField, FineTuneRange> = {
  width: { min: 40, max: 999 },
  height: { min: 24, max: 999 },
  radius: { min: 0, max: 64 },
  opacity: { min: 0, max: 100 },
}

const SEGMENTED_STYLE = {
  '--tx-flat-radio-height': '28px',
  '--tx-flat-radio-padding': '2px',
  '--tx-flat-radio-gap': '0px',
  '--tx-flat-radio-radius': 'var(--tx-bui-radius-control, 8px)',
  '--tx-flat-radio-item-radius': '6px',
  'background': 'var(--tx-bui-field, var(--tx-fill-color-light, #f2f2f3))',
} as CSSProperties

export const TxFineTuneCard = forwardRef<HTMLDivElement, TxFineTuneCardProps>((
  {
    values,
    defaults,
    edited,
    title = 'Fine-tune',
    layoutLabel = 'Layout',
    layoutLabels,
    typeLabel = 'Type',
    typeOptions = [],
    typePlaceholder = 'Select type',
    adjustLabel = 'Adjust',
    editedLabel = 'Edited',
    fieldLabels,
    valueLabelFormatter = (label: string) => `${label} value`,
    ranges,
    disabled = false,
    onValuesChange,
    onChange,
    className,
    ...rest
  },
  ref,
) => {
  const labelOf = (field: FineTuneField): string => fieldLabels?.[field] ?? DEFAULT_LABELS[field]
  const layoutLabelOf = (layout: FineTuneLayout): string => layoutLabels?.[layout] ?? `${layout} layout`
  const rangeOf = (field: FineTuneField): FineTuneRange => ranges?.[field] ?? DEFAULT_RANGES[field]
  const isChanged = (field: keyof FineTuneValues): boolean => {
    const baseline = defaults?.[field]
    return baseline !== undefined && values[field] !== baseline
  }

  const isEdited = edited !== undefined
    ? edited
    : (defaults ? (Object.keys(defaults) as Array<keyof FineTuneValues>).some(isChanged) : false)

  const update = <K extends keyof FineTuneValues>(key: K, nextVal: FineTuneValues[K]): void => {
    if (values[key] === nextVal)
      return
    onValuesChange?.({ ...values, [key]: nextVal })
    onChange?.(key, nextVal)
  }

  const handleLayout = (next: TxFlatRadioValue | TxFlatRadioValue[]): void => {
    if (typeof next === 'string')
      update('layout', next as FineTuneLayout)
  }

  const handleType = (next: TxFlatSelectValue): void => {
    if (typeof next === 'string' && next)
      update('type', next)
  }

  return (
    <TxCard
      ref={ref}
      className={cn('tx-bui-fine-tune-card', { 'is-disabled': disabled }, className)}
      variant="solid"
      background="refraction"
      shadow="soft"
      padding={0}
      radius={10}
      {...rest}
    >
      <div className="tx-bui-fine-tune-card__header">
        <span className="tx-bui-fine-tune-card__title">{title}</span>

        {isEdited
          ? (
              <span className="tx-bui-fine-tune-card__edited">
                <TxIcon name="check" size={11} />
                {editedLabel}
              </span>
            )
          : (
              <span className="tx-bui-fine-tune-card__adjust">
                <TxIconChip
                  className="tx-bui-fine-tune-card__spark"
                  size={18}
                  tone="accent"
                  variant="soft"
                  radius={5}
                >
                  <svg width="9" height="9" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" />
                  </svg>
                </TxIconChip>
                <span className="tx-bui-fine-tune-card__adjust-label">{adjustLabel}</span>
              </span>
            )}
      </div>

      <div className="tx-bui-fine-tune-card__section">
        <p className="tx-bui-fine-tune-card__section-title">{layoutLabel}</p>

        <TxFlatRadio
          className="tx-bui-fine-tune-card__layout"
          size="sm"
          value={values.layout}
          disabled={disabled}
          style={SEGMENTED_STYLE}
          onChange={handleLayout}
        >
          {LAYOUTS.map(layout => (
            <TxFlatRadioItem
              key={layout}
              value={layout}
              aria-label={layoutLabelOf(layout)}
            >
              <span className={cn('tx-bui-fine-tune-card__glyph', `is-${layout}`)} aria-hidden="true">
                {Array.from({ length: LAYOUT_DOTS[layout] }, (_, i) => (
                  <span key={i} className="tx-bui-fine-tune-card__dot" />
                ))}
              </span>
            </TxFlatRadioItem>
          ))}
        </TxFlatRadio>

        <div className="tx-bui-fine-tune-card__grid">
          <TxScrubField
            value={values.width}
            label={labelOf('width')}
            valueLabel={valueLabelFormatter(labelOf('width'))}
            min={rangeOf('width').min}
            max={rangeOf('width').max}
            active={isChanged('width')}
            disabled={disabled}
            onChange={v => update('width', v)}
          />
          <TxScrubField
            value={values.height}
            label={labelOf('height')}
            valueLabel={valueLabelFormatter(labelOf('height'))}
            min={rangeOf('height').min}
            max={rangeOf('height').max}
            active={isChanged('height')}
            disabled={disabled}
            onChange={v => update('height', v)}
          />
        </div>

        <div className="tx-bui-fine-tune-card__grid">
          <TxScrubField
            value={values.radius}
            label={labelOf('radius')}
            valueLabel={valueLabelFormatter(labelOf('radius'))}
            min={rangeOf('radius').min}
            max={rangeOf('radius').max}
            active={isChanged('radius')}
            disabled={disabled}
            onChange={v => update('radius', v)}
          />
          <TxScrubField
            value={values.opacity}
            label={labelOf('opacity')}
            valueLabel={valueLabelFormatter(labelOf('opacity'))}
            min={rangeOf('opacity').min}
            max={rangeOf('opacity').max}
            suffix="%"
            active={isChanged('opacity')}
            disabled={disabled}
            onChange={v => update('opacity', v)}
          />
        </div>
      </div>

      <div className="tx-bui-fine-tune-card__footer">
        <span className="tx-bui-fine-tune-card__footer-label">{typeLabel}</span>
        <div className="tx-bui-fine-tune-card__type">
          <TxFlatSelect
            className="tx-bui-fine-tune-card__select"
            value={values.type ?? ''}
            placeholder={typePlaceholder}
            ariaLabel={typeLabel}
            disabled={disabled}
            onChange={handleType}
          >
            {typeOptions.map(option => (
              <TxFlatSelectItem
                key={option.value}
                value={option.value}
                label={option.label}
              />
            ))}
          </TxFlatSelect>
        </div>
      </div>
    </TxCard>
  )
})

TxFineTuneCard.displayName = 'TxFineTuneCard'
