// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { HTMLAttributes, ReactNode } from 'react'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'

export type WorkingIndicatorVariant = 'drive' | 'dots' | 'orbit'

export interface UseElapsedOptions {
  /** Wall-clock origin in epoch ms. Omit to count from mount. */
  startedAt?: number
  /** Stops the interval when false. @default true */
  active?: boolean
  /** @default 100 */
  intervalMs?: number
}

/**
 * `12.3s` below a minute, `2m 3.0s` above it.
 */
export function formatElapsed(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 100) / 10
  if (total < 60)
    return `${total.toFixed(1)}s`
  return `${Math.floor(total / 60)}m ${(total % 60).toFixed(1)}s`
}

export function useElapsed(options: UseElapsedOptions = {}): number {
  const { startedAt, active = true, intervalMs = 100 } = options
  const originRef = useRef<number>(startedAt ?? Date.now())
  const [elapsedMs, setElapsedMs] = useState<number>(() =>
    Math.max(0, Date.now() - originRef.current),
  )

  useEffect(() => {
    originRef.current = startedAt ?? Date.now()
    setElapsedMs(Math.max(0, Date.now() - originRef.current))
  }, [startedAt])

  useEffect(() => {
    if (!active)
      return
    const tick = (): void => {
      setElapsedMs(Math.max(0, Date.now() - originRef.current))
    }
    tick()
    const timer = setInterval(tick, intervalMs)
    return () => clearInterval(timer)
  }, [active, intervalMs])

  return elapsedMs
}

export interface WorkingIndicatorProps {
  /** Shimmering status text. @default 'Working' */
  label?: string
  /** @default 'drive' */
  variant?: WorkingIndicatorVariant
  /** Wall-clock start in epoch ms. */
  startedAt?: number
  /** @default true */
  showElapsed?: boolean
  /** Formats the elapsed milliseconds. @default `12.3s` / `2m 3.0s` */
  elapsedFormatter?: (ms: number) => string
  /** Accessible name for the status region. */
  ariaLabel?: string
}

export interface TxWorkingIndicatorProps
  extends WorkingIndicatorProps,
  Omit<HTMLAttributes<HTMLSpanElement>, keyof WorkingIndicatorProps | 'children'> {
  /** Custom label content (Vue `#label` slot). */
  children?: ReactNode
}

const CELLS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

export const TxWorkingIndicator = forwardRef<HTMLSpanElement, TxWorkingIndicatorProps>((
  {
    label = 'Working',
    variant = 'drive',
    startedAt,
    showElapsed = true,
    elapsedFormatter,
    ariaLabel,
    children,
    className,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLSpanElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs<HTMLSpanElement>(ref, rootRef), [ref])
  const [onScreen, setOnScreen] = useState(true)

  useEffect(() => {
    const el = rootRef.current
    if (typeof IntersectionObserver !== 'function' || !el)
      return
    const observer = new IntersectionObserver((entries) => {
      const latest = entries[entries.length - 1]
      if (latest)
        setOnScreen(latest.isIntersecting)
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const elapsedMs = useElapsed({
    startedAt,
    active: showElapsed && onScreen,
  })

  const elapsedText = (elapsedFormatter ?? formatElapsed)(elapsedMs)

  return (
    <span
      ref={setRootRef}
      className={cn('tx-bui-working-indicator', `is-${variant}`, className)}
      role="status"
      aria-label={ariaLabel}
      {...rest}
    >
      <span className="tx-bui-working-indicator__grid" aria-hidden="true">
        {CELLS.map(cell => (
          <span key={cell} className="tx-bui-working-indicator__cell" />
        ))}
      </span>

      <span className="tx-bui-working-indicator__label">
        {children ?? label}
      </span>

      {showElapsed && (
        <span className="tx-bui-working-indicator__elapsed" aria-hidden="true">
          {elapsedText}
        </span>
      )}
    </span>
  )
})

TxWorkingIndicator.displayName = 'TxWorkingIndicator'
