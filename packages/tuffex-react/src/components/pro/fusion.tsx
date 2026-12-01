import type { CSSProperties, HTMLAttributes, KeyboardEvent, MouseEvent, ReactNode } from 'react'
import { forwardRef, useId } from 'react'
import { useControllableState } from '../../hooks/useControllableState'
import { cn } from '../../utils/cn'

export type TxFusionTrigger = 'hover' | 'click' | 'manual'
export type TxFusionDirection = 'x' | 'y'

export interface TxFusionProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'children'> {
  /** Controlled fused state (Vue `v-model`). */
  active?: boolean
  /** Initial fused state when uncontrolled. */
  defaultActive?: boolean
  disabled?: boolean
  trigger?: TxFusionTrigger
  direction?: TxFusionDirection
  gap?: number
  duration?: number
  easing?: string
  blur?: number
  alpha?: number
  alphaOffset?: number
  /** First blob (Vue slot `a`). */
  a?: ReactNode
  /** Second blob (Vue slot `b`). */
  b?: ReactNode
  /** Fires with the requested state, in controlled mode too (Vue `update:modelValue` + `change`). */
  onChange?: (active: boolean) => void
}

export const TxFusion = forwardRef<HTMLDivElement, TxFusionProps>((
  {
    active: activeProp,
    defaultActive = false,
    disabled = false,
    trigger = 'hover',
    direction = 'x',
    gap = 40,
    duration = 260,
    easing = 'cubic-bezier(0.2, 0.8, 0.2, 1)',
    blur = 19,
    alpha = 29,
    alphaOffset = -10,
    a,
    b,
    onChange,
    onMouseEnter,
    onMouseLeave,
    onClick,
    onKeyDown,
    className,
    ...rest
  },
  ref,
) => {
  const [active, setActiveState] = useControllableState({
    value: activeProp,
    defaultValue: defaultActive,
    onChange,
  })

  const setActive = (next: boolean) => {
    if (disabled)
      return
    setActiveState(next)
  }

  const filterId = `tx-fusion-goo-${useId()}`
  const isClick = trigger === 'click'

  const handleMouseEnter = (event: MouseEvent<HTMLDivElement>) => {
    onMouseEnter?.(event)
    if (trigger === 'hover')
      setActive(true)
  }

  const handleMouseLeave = (event: MouseEvent<HTMLDivElement>) => {
    onMouseLeave?.(event)
    if (trigger === 'hover')
      setActive(false)
  }

  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    onClick?.(event)
    if (event.defaultPrevented || !isClick)
      return
    setActive(!active)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event)
    // Only the fusion root itself toggles; Enter/Space bubbling up from the blobs
    // belongs to whatever they contain.
    if (event.defaultPrevented || event.target !== event.currentTarget || !isClick)
      return
    if (event.key !== 'Enter' && event.key !== ' ')
      return
    event.preventDefault()
    setActive(!active)
  }

  const stageStyle = {
    '--tx-fusion-duration': `${Math.max(0, duration)}ms`,
    '--tx-fusion-easing': easing,
    '--tx-fusion-gap': `${gap}px`,
  } as CSSProperties

  const matrixAlpha = Number.isFinite(alpha) ? alpha : 18
  const matrixOffset = Number.isFinite(alphaOffset) ? alphaOffset : -7
  const matrixValues = `1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 ${matrixAlpha} ${matrixOffset}`

  return (
    <div
      ref={ref}
      className={cn(
        'tx-fusion',
        { 'is-active': active, 'is-disabled': disabled, 'is-dir-y': direction === 'y' },
        className,
      )}
      role={isClick ? 'button' : undefined}
      tabIndex={isClick && !disabled ? 0 : undefined}
      aria-pressed={isClick ? active : undefined}
      aria-disabled={isClick && disabled ? true : undefined}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      <svg className="tx-fusion__filters" width="0" height="0" aria-hidden="true">
        <defs>
          <filter id={filterId}>
            <feGaussianBlur in="SourceGraphic" stdDeviation={blur} result="blur" />
            <feColorMatrix in="blur" mode="matrix" values={matrixValues} result="goo" />
          </filter>
        </defs>
      </svg>

      <div className="tx-fusion__stage" style={stageStyle}>
        <div className="tx-fusion__goo" style={{ filter: `url(#${filterId})` }}>
          <div className="tx-fusion__blob tx-fusion__blob--a">{a}</div>
          <div className="tx-fusion__blob tx-fusion__blob--b">{b}</div>
        </div>
      </div>
    </div>
  )
})

TxFusion.displayName = 'TxFusion'
