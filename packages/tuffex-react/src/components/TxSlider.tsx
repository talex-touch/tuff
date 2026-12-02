import type { ChangeEvent, CSSProperties, HTMLAttributes } from 'react'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useState } from 'react'
import { useControllableState } from '../hooks/useControllableState'
import { cn } from '../utils/cn'
import { TxGlassSurface } from './pro-fx/glass-surface'

export type SliderThumbVariant = 'solid' | 'blur' | 'glass' | 'refraction'
export type TxSliderThumbVariant = SliderThumbVariant

export interface TxSliderProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'defaultValue'> {
  value?: number
  defaultValue?: number
  min?: number
  max?: number
  step?: number
  disabled?: boolean
  ariaLabel?: string
  ariaLabelledby?: string
  showValue?: boolean
  formatValue?: (value: number) => string
  thumbSurface?: boolean
  /** 4-tier thumb material aligned with `TxBaseSurface` (`'solid' | 'blur' | 'glass' | 'refraction'`). @default 'refraction' */
  thumbVariant?: SliderThumbVariant
  showTooltip?: boolean
  tooltipTrigger?: 'drag' | 'hover' | 'always'
  tooltipFormatter?: (value: number) => string
  tooltipPlacement?: 'top' | 'bottom'
  onChange?: (value: number) => void
  onChangeCommit?: (value: number) => void
}

export const TxSlider = forwardRef<HTMLDivElement, TxSliderProps>((
  {
    value,
    defaultValue = 0,
    min = 0,
    max = 100,
    step = 1,
    disabled = false,
    ariaLabel,
    ariaLabelledby,
    showValue = false,
    formatValue,
    thumbSurface = true,
    thumbVariant = 'refraction',
    showTooltip = true,
    tooltipTrigger = 'drag',
    tooltipFormatter,
    tooltipPlacement = 'top',
    onChange,
    onChangeCommit,
    className,
    ...rest
  },
  ref,
) => {
  const clamp = (v: number) => Math.min(max, Math.max(min, Number.isFinite(v) ? v : min))

  const [currentValue, setCurrentValue] = useControllableState<number>({
    value: value !== undefined ? clamp(value) : undefined,
    defaultValue: clamp(defaultValue),
    onChange,
  })

  const [dragging, setDragging] = useState(false)
  const [hovering, setHovering] = useState(false)
  const [focused, setFocused] = useState(false)

  const clamped = clamp(currentValue)
  const range = max - min
  const percent = range <= 0 ? 0 : ((clamped - min) / range) * 100
  const displayValue = formatValue ? formatValue(clamped) : String(clamped)
  const tooltipText = tooltipFormatter ? tooltipFormatter(clamped) : displayValue
  const valueText = (tooltipFormatter || formatValue) ? tooltipText : undefined

  const shouldShowTooltip = showTooltip && !disabled && (
    tooltipTrigger === 'always'
      ? true
      : tooltipTrigger === 'hover'
        ? (hovering || dragging)
        : dragging
  )

  const useBlurThumb = thumbSurface && thumbVariant === 'blur'
  const useCssGlassThumb = thumbSurface && thumbVariant === 'glass'
  const useRefractionThumb = thumbSurface && thumbVariant === 'refraction'
  const surfaceActive = thumbSurface && thumbVariant !== 'solid' && !disabled && dragging
  const glassActive = surfaceActive && useRefractionThumb

  useEffect(() => {
    if (!dragging || !hasWindow())
      return
    const finish = () => setDragging(false)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    return () => {
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
    }
  }, [dragging])

  const handleInput = (event: ChangeEvent<HTMLInputElement>) => {
    const next = clamp(Number(event.target.value))
    setCurrentValue(next)
  }

  const bodyStyle = ({
    '--tx-glass-lift': surfaceActive ? '1' : hovering && !disabled ? '0.28' : '0',
    'scale': surfaceActive ? '1.22' : hovering && !disabled ? '1.05' : '1',
    'transition': 'scale 200ms cubic-bezier(0.22, 1, 0.36, 1)',
  }) as CSSProperties

  return (
    <div
      ref={ref}
      className={cn(
        'tx-slider',
        {
          'is-disabled': disabled,
          'is-hovering': hovering && !disabled,
          'is-dragging': dragging,
          'is-focused': focused && !dragging,
          'has-surface': thumbSurface,
          [`is-thumb-${thumbVariant}`]: thumbSurface,
        },
        className,
      )}
      data-thumb-variant={thumbSurface ? thumbVariant : undefined}
      {...rest}
    >
      <div
        className="tx-slider__main"
        onPointerEnter={() => setHovering(true)}
        onPointerLeave={() => setHovering(false)}
      >
        <div className="tx-slider__track" aria-hidden="true">
          <div className="tx-slider__range" style={{ width: `${percent}%` }} />
        </div>

        {thumbSurface && (
          <div
            className={cn('tx-slider__surface', {
              'is-surface-active': surfaceActive,
              'is-glass-active': glassActive,
              'is-hovered': hovering && !disabled,
              'is-pressed': dragging,
              'is-dragging': dragging,
            })}
            aria-hidden="true"
            style={{ left: `${percent}%` }}
          >
            <div className="tx-slider__body" style={bodyStyle}>
              <span className={cn('tx-slider__capsule', { 'is-hidden': surfaceActive })} />
              {useBlurThumb && (
                <span className={cn('tx-slider__blur', { 'is-active': surfaceActive })} aria-hidden="true" />
              )}
              {useCssGlassThumb && (
                <span className={cn('tx-slider__css-glass', { 'is-active': surfaceActive })} aria-hidden="true" />
              )}
              {useRefractionThumb && (
                <TxGlassSurface
                  className={cn('tx-slider__glass', { 'is-active': surfaceActive })}
                  engine="lens"
                  width={36}
                  height={28}
                  borderRadius={14}
                  bezel={5.5}
                  thickness={14}
                  ior={1.52}
                  refraction={1.35}
                  zoom={1.1}
                  dispersion={0.025}
                  rimLight={0.45}
                  rimSaturation={1.15}
                  saturation={1.08}
                  frost={0}
                  backgroundOpacity={0}
                  aria-hidden="true"
                />
              )}
            </div>
          </div>
        )}

        {shouldShowTooltip && (
          <div
            className="tx-slider__tooltip"
            style={{
              left: `${percent}%`,
              top: tooltipPlacement === 'bottom' ? '36px' : '-36px',
            }}
          >
            {tooltipText}
          </div>
        )}

        <input
          className="tx-slider__input"
          type="range"
          min={min}
          max={max}
          step={step}
          disabled={disabled}
          value={clamped}
          aria-label={ariaLabel}
          aria-labelledby={ariaLabelledby}
          aria-valuemin={min}
          aria-valuemax={max}
          aria-valuenow={clamped}
          aria-valuetext={valueText}
          onPointerDown={() => {
            if (!disabled)
              setDragging(true)
          }}
          onPointerUp={() => {
            if (dragging) {
              setDragging(false)
              onChangeCommit?.(clamped)
            }
          }}
          onFocus={() => setFocused(true)}
          onBlur={() => {
            setFocused(false)
            setDragging(false)
          }}
          onChange={handleInput}
        />
      </div>

      {showValue && <div className="tx-slider__value">{displayValue}</div>}
    </div>
  )
})
