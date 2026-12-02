import type { ButtonHTMLAttributes, CSSProperties, HTMLAttributes, KeyboardEvent, ReactNode } from 'react'
import { createContext, forwardRef, useCallback, useContext, useMemo, useRef } from 'react'
import { useControllableState } from '../hooks/useControllableState'
import { cn, mergeRefs } from '../utils/cn'
import { TxGlassSurface } from './pro-fx/glass-surface'

export type TxRadioValue = string | number
export type TxRadioType = 'button' | 'standard' | 'card'
export type TxRadioIndicatorVariant = 'solid' | 'outline' | 'blur' | 'glass' | 'refraction'

interface RadioGroupContextValue {
  value: TxRadioValue | undefined
  disabled: boolean
  readOnly: boolean
  type: TxRadioType
  indicatorVariant: TxRadioIndicatorVariant
  selectValue: (value: TxRadioValue) => void
}

const RadioGroupContext = createContext<RadioGroupContextValue | null>(null)

export interface TxRadioGroupProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'defaultValue'> {
  value?: TxRadioValue
  defaultValue?: TxRadioValue
  disabled?: boolean
  readOnly?: boolean
  type?: TxRadioType
  direction?: 'row' | 'column'
  indicatorVariant?: TxRadioIndicatorVariant
  /** Shorthand for `indicatorVariant="refraction"` (only applies when `indicatorVariant` is unset). */
  refraction?: boolean
  /** Shorthand for `indicatorVariant="glass"` (only applies when `indicatorVariant` & `refraction` are unset). */
  glass?: boolean
  /** Shorthand for `indicatorVariant="blur"` (only applies when `indicatorVariant`, `refraction` & `glass` are unset). */
  blur?: boolean
  /** Blur radius in px for the `blur` indicator variant. @default 1 */
  blurAmount?: number
  onChange?: (value: TxRadioValue) => void
}

export const TxRadioGroup = forwardRef<HTMLDivElement, TxRadioGroupProps>((
  {
    value,
    defaultValue,
    disabled = false,
    readOnly = false,
    type = 'button',
    direction,
    indicatorVariant,
    refraction = false,
    glass = false,
    blur = false,
    blurAmount = 1,
    onChange,
    onKeyDown,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const [selectedValue, setSelectedValue] = useControllableState<TxRadioValue | undefined>({
    value,
    defaultValue,
    onChange: (next) => {
      if (next !== undefined)
        onChange?.(next)
    },
  })

  const groupRef = useRef<HTMLDivElement | null>(null)

  const resolvedIndicatorVariant: TxRadioIndicatorVariant = indicatorVariant
    ?? (refraction ? 'refraction' : glass ? 'glass' : blur ? 'blur' : 'solid')

  const resolvedDirection = type === 'button'
    ? 'row'
    : type === 'standard'
      ? (direction ?? 'row')
      : (direction ?? 'column')

  const selectValue = useCallback(
    (next: TxRadioValue) => {
      if (disabled || readOnly)
        return
      setSelectedValue(next)
    },
    [disabled, readOnly, setSelectedValue],
  )

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event)
    if (disabled || readOnly || !groupRef.current)
      return
    const keys = ['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp']
    if (!keys.includes(event.key))
      return

    const radios = Array.from(
      groupRef.current.querySelectorAll<HTMLButtonElement>('button[role="radio"]:not([disabled])'),
    )
    if (!radios.length)
      return

    const currentIndex = radios.findIndex(el => el === document.activeElement)
    const step = (event.key === 'ArrowRight' || event.key === 'ArrowDown') ? 1 : -1
    const nextIndex = currentIndex === -1
      ? 0
      : (currentIndex + step + radios.length) % radios.length
    const target = radios[nextIndex]
    if (target) {
      event.preventDefault()
      target.focus()
      target.click()
    }
  }

  const ctx = useMemo<RadioGroupContextValue>(
    () => ({
      value: selectedValue,
      disabled,
      readOnly,
      type,
      indicatorVariant: resolvedIndicatorVariant,
      selectValue,
    }),
    [selectedValue, disabled, readOnly, type, resolvedIndicatorVariant, selectValue],
  )

  const groupStyle = (resolvedIndicatorVariant === 'blur'
    ? { '--tx-radio-blur-radius': `${Math.max(0, blurAmount)}px`, ...style }
    : style) as CSSProperties | undefined

  return (
    <RadioGroupContext.Provider value={ctx}>
      <div
        ref={mergeRefs(ref, groupRef)}
        className={cn(
          'tx-radio-group',
          `tx-radio-group--${type}`,
          `tx-radio-group--dir-${resolvedDirection}`,
          `tx-radio-group--indicator-${resolvedIndicatorVariant}`,
          className,
        )}
        style={groupStyle}
        role="radiogroup"
        aria-disabled={disabled || undefined}
        aria-readonly={readOnly || undefined}
        data-indicator-variant={resolvedIndicatorVariant}
        onKeyDown={handleKeyDown}
        {...rest}
      >
        {children}
      </div>
    </RadioGroupContext.Provider>
  )
})

export interface TxRadioProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'value' | 'onChange' | 'type'> {
  value: TxRadioValue
  disabled?: boolean
  label?: ReactNode
  type?: TxRadioType
  checked?: boolean
  defaultChecked?: boolean
  onChange?: (checked: boolean) => void
  onSelectValue?: (value: TxRadioValue) => void
}

export const TxRadio = forwardRef<HTMLButtonElement, TxRadioProps>((
  {
    value,
    disabled = false,
    label = '',
    type = 'button',
    checked,
    defaultChecked = false,
    onChange,
    onSelectValue,
    onClick,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const group = useContext(RadioGroupContext)
  const [standaloneChecked, setStandaloneChecked] = useControllableState({
    value: checked,
    defaultValue: defaultChecked,
    onChange,
  })

  const isDisabled = (group?.disabled ?? false) || disabled
  const isReadOnly = group?.readOnly ?? false
  const isChecked = group ? group.value === value : standaloneChecked
  const radioType = group?.type ?? type

  const handleClick: ButtonHTMLAttributes<HTMLButtonElement>['onClick'] = (event) => {
    onClick?.(event)
    if (event.defaultPrevented || isDisabled || isReadOnly)
      return
    if (group) {
      if (!isChecked) {
        group.selectValue(value)
        onSelectValue?.(value)
      }
      return
    }
    onSelectValue?.(value)
    if (!isChecked)
      setStandaloneChecked(true)
  }

  const content = children ?? label
  const showRefractionLens = radioType === 'button' && isChecked && group?.indicatorVariant === 'refraction'

  return (
    <button
      ref={ref}
      type="button"
      role="radio"
      aria-checked={isChecked}
      disabled={isDisabled}
      className={cn(
        'tx-radio',
        `tx-radio--${radioType}`,
        {
          'is-checked': isChecked,
          'is-disabled': isDisabled,
          'is-readonly': isReadOnly,
        },
        className,
      )}
      onClick={handleClick}
      {...rest}
    >
      {radioType === 'standard'
        ? (
            <>
              <span className="tx-radio__indicator" aria-hidden="true" />
              <span className="tx-radio__label">{content}</span>
            </>
          )
        : radioType === 'card'
          ? (
              <>
                <span className="tx-radio__indicator" aria-hidden="true" />
                <span className="tx-radio__content">{content}</span>
              </>
            )
          : (
              <>
                {showRefractionLens && (
                  <TxGlassSurface
                    className="tx-radio-group__indicator-refraction"
                    engine="lens"
                    width="100%"
                    height="100%"
                    borderRadius={12}
                    bezel={4.5}
                    thickness={12}
                    ior={1.52}
                    refraction={1.35}
                    zoom={1.06}
                    dispersion={0.025}
                    rimLight={0.45}
                    rimSaturation={1.15}
                    saturation={1.08}
                    frost={0}
                    backgroundOpacity={0}
                    aria-hidden="true"
                  />
                )}
                <span className="tx-radio__button-label">{content}</span>
              </>
            )}
    </button>
  )
})
