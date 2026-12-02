import type {
  CSSProperties,
  ElementType,
  HTMLAttributes,
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
  ReactNode,
  PointerEvent as ReactPointerEvent,
} from 'react'
import type { TxIconSource } from './base-a/primitives'
import type { TxBaseSurfaceMode } from './pro-fx/base-surface'
import type { TxTouchSurfaceProps } from './pro-fx/touch-surface'
import type { TxFlowLightVariant } from './pro/flow-light'
import type { TxBadgeVariant } from './TxBadge'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../utils/cn'
import { TxIcon } from './base-a/primitives'
import { TxBaseSurface } from './pro-fx/base-surface'
import { TxGlassSurface } from './pro-fx/glass-surface'
import { useReducedMotion } from './pro-fx/shared/motion'
import { TxTouchSurface } from './pro-fx/touch-surface'
import { TxBadge } from './TxBadge'

export type SurfaceIconPresetSize = 'sm' | 'md' | 'lg'
export type TxSurfaceIconPresetSize = SurfaceIconPresetSize
export type SurfaceIconSize = SurfaceIconPresetSize | number
export type TxSurfaceIconSize = SurfaceIconSize
export type SurfaceIconSurface = 'none' | 'solid' | 'tinted' | 'blur' | 'base' | 'glass' | 'refraction'
export type TxSurfaceIconSurface = SurfaceIconSurface
export type SurfaceIconTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger' | 'info'
export type TxSurfaceIconTone = SurfaceIconTone
export type SurfaceIconTouchOptions = Omit<TxTouchSurfaceProps, 'surface' | 'disabled' | 'children'>
export type TxSurfaceIconTouchOptions = SurfaceIconTouchOptions
export type SurfaceIconLabelPlacement
  = | 'bottom'
    | 'top'
    | 'start'
    | 'end'
    | 'inside-end'
    | 'inside-start'
    | 'inside-bottom'
export type TxSurfaceIconLabelPlacement = SurfaceIconLabelPlacement
export type SurfaceIconBadgePlacement
  = | 'top-right'
    | 'bottom-right'
    | 'top-left'
    | 'bottom-left'
export type TxSurfaceIconBadgePlacement = SurfaceIconBadgePlacement

export interface TxSurfaceIconProps extends Omit<HTMLAttributes<HTMLElement>, 'onClick'> {
  /** Structured icon source passed through to `TxIcon`. */
  icon?: TxIconSource | null
  /** Icon class name (e.g. `i-carbon-settings`) or built-in `TxIcon` name. */
  name?: string
  /** Accessible description for the icon (and fallback accessible label when no visible label is set). */
  alt?: string
  /** Explicit icon glyph size in px; derived from the tile size when omitted. */
  iconSize?: number
  /** Preserve original SVG colors when rendering addressable SVG icons. @default false */
  colorful?: boolean
  /** Fallback image URL passed through to `TxIcon` when no icon resolves. */
  empty?: string
  /** Tile dimension preset (`sm`: 36px, `md`: 48px, `lg`: 60px) or custom numeric px size. @default 'md' */
  size?: SurfaceIconSize
  /** Continuous G2 squircle corner radius; defaults to 25% of size (`9/12/15px`). Numeric values convert to `px`; `50%`/`999px` stay round. */
  radius?: number | string
  /** Semantic color tone for tinted surfaces and subtle specular tinting. @default 'neutral' */
  tone?: SurfaceIconTone
  /** Switchable surface material backing the icon tile (always rides inside built-in `TxTouchSurface`). @default 'solid' */
  surface?: SurfaceIconSurface
  /** `TxBaseSurface` mode when `surface="base"`. @default 'refraction' */
  surfaceMode?: TxBaseSurfaceMode
  /** Optional `TxFlowLight` variant forwarded to `TxBaseSurface` (`surface="base"` or `surface="blur"`). @default false */
  flowLight?: TxFlowLightVariant | false
  /** Extra props forwarded to the underlying `TxBaseSurface` or `TxGlassSurface`. */
  surfaceProps?: Record<string, unknown>
  /** Enables built-in `TxTouchSurface` liquid physics (hover lift, magnetic lean, velocity stretch, press swell). @default true */
  touch?: boolean
  /** Optional spring/physics overrides forwarded to the built-in `TxTouchSurface`. */
  touchProps?: SurfaceIconTouchOptions
  /** Corner status badge: `true` renders a dot, positive numbers render a counter, non-empty strings render a pill. */
  badge?: boolean | number | string
  /** Forces dot indicator mode for the corner badge. @default false */
  badgeDot?: boolean
  /** Semantic variant forwarded to `TxBadge`. @default 'default' */
  badgeVariant?: TxBadgeVariant
  /** Custom background/dot color forwarded to `TxBadge`. */
  badgeColor?: string
  /** Corner of the icon surface box where the badge anchors. @default 'top-right' */
  badgePlacement?: SurfaceIconBadgePlacement
  /** Fine offset `[x, y]` (or uniform px number) nudging the corner badge. @default 0 */
  badgeOffset?: number | [number, number]
  /** Optional text label rendered outside or inside the surface depending on `labelPlacement`. */
  label?: ReactNode
  /** Where the label sits relative to the icon surface box. @default 'bottom' */
  labelPlacement?: SurfaceIconLabelPlacement
  /** Enables interactive `<button>` semantics, built-in `TxTouchSurface` physics, and specular hover light. @default true */
  interactive?: boolean
  /** Disables interaction and dims the tile. @default false */
  disabled?: boolean
  /** Overrides the root HTML element tag (`'button'` when interactive, `'div'` otherwise). */
  tag?: ElementType
  /** Enables pointer-tracking specular grazing wash and directional bevel catch-light. @default true */
  glow?: boolean
  /** Custom specular light color overriding the active `tone`. */
  glowColor?: string
  /** Explicit accessible label when no visible label is rendered. */
  ariaLabel?: string
  /** Custom icon glyph override (equivalent to Vue `#icon` slot). */
  iconSlot?: ReactNode
  /** Custom label content override (equivalent to Vue `#label` slot). */
  labelSlot?: ReactNode
  /** Custom badge content override (equivalent to Vue `#badge` slot). */
  badgeSlot?: ReactNode
  /** Click callback emitted only when interactive and enabled. */
  onClick?: (event: ReactMouseEvent<HTMLElement>) => void
}

export type SurfaceIconProps = TxSurfaceIconProps

const PRESET_PX: Record<SurfaceIconPresetSize, number> = {
  sm: 36,
  md: 48,
  lg: 60,
}

function readElementTheme(el: Element | null): 'dark' | 'light' | null {
  if (!el)
    return null
  const attr = el.getAttribute('data-theme')
  if (attr === 'dark')
    return 'dark'
  if (attr === 'light')
    return 'light'
  if (el.classList.contains('dark'))
    return 'dark'
  if (el.classList.contains('light'))
    return 'light'
  return null
}

function resolveDarkModeFromDom(el: HTMLElement | null): boolean {
  let cursor: Element | null = el?.parentElement ?? null
  while (cursor) {
    const theme = readElementTheme(cursor)
    if (theme)
      return theme === 'dark'
    cursor = cursor.parentElement
  }
  if (hasDocument()) {
    const htmlTheme = readElementTheme(document.documentElement)
    if (htmlTheme)
      return htmlTheme === 'dark'
    const bodyTheme = readElementTheme(document.body)
    if (bodyTheme)
      return bodyTheme === 'dark'
  }
  if (hasWindow() && typeof window.matchMedia === 'function')
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  return false
}

function hasRenderableSlot(node: ReactNode): boolean {
  if (node === undefined || node === null || typeof node === 'boolean')
    return false
  if (typeof node === 'string')
    return node.length > 0
  return true
}

export const TxSurfaceIcon = forwardRef<HTMLElement, TxSurfaceIconProps>((
  {
    icon = null,
    name = '',
    alt = '',
    iconSize,
    colorful = false,
    empty = '',
    size = 'md',
    radius,
    tone = 'neutral',
    surface = 'solid',
    surfaceMode = 'refraction',
    flowLight = false,
    surfaceProps,
    touch = true,
    touchProps,
    badge,
    badgeDot = false,
    badgeVariant = 'default',
    badgeColor,
    badgePlacement = 'top-right',
    badgeOffset = 0,
    label = '',
    labelPlacement = 'bottom',
    interactive = true,
    disabled = false,
    tag,
    glow = true,
    glowColor,
    ariaLabel,
    iconSlot,
    labelSlot,
    badgeSlot,
    onClick,
    onKeyDown,
    onPointerEnter,
    onPointerMove,
    onPointerLeave,
    onPointerDown,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const reducedMotion = useReducedMotion()
  const rootRef = useRef<HTMLElement | null>(null)
  const frameRef = useRef<HTMLElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs(ref, rootRef), [ref])

  const [isHovered, setIsHovered] = useState(false)
  const [isPressed, setIsPressed] = useState(false)
  const [isDarkMode, setIsDarkMode] = useState(false)

  const activePointerIdRef = useRef<number | null>(null)
  const moveRafIdRef = useRef(0)
  const pendingMoveRef = useRef<{ x: number, y: number } | null>(null)

  const isDisabled = Boolean(disabled)
  const isInteractive = Boolean(interactive)
  const canInteract = isInteractive && !isDisabled
  const isTouchActive = Boolean(touch) && canInteract

  const RootTag: ElementType = tag ?? (isInteractive ? 'button' : 'div')
  const isNativeButton = RootTag === 'button'

  const isPresetSize = typeof size === 'string'
  const boxSizePx = typeof size === 'number' && Number.isFinite(size)
    ? Math.max(20, Math.round(size))
    : (PRESET_PX[size as SurfaceIconPresetSize] ?? PRESET_PX.md)

  const resolvedIconSize = typeof iconSize === 'number' && iconSize > 0
    ? iconSize
    : Math.max(14, Math.min(64, Math.round(boxSizePx * 0.5)))

  const resolvedCssRadius = radius === undefined
    ? undefined
    : typeof radius === 'number'
      ? `${radius}px`
      : radius

  const numericRadius = useMemo(() => {
    if (typeof radius === 'number' && Number.isFinite(radius))
      return Math.max(0, radius)
    if (typeof radius === 'string') {
      const parsed = Number.parseFloat(radius)
      if (Number.isFinite(parsed))
        return Math.max(0, parsed)
    }
    return Math.round(boxSizePx * 0.25)
  }, [radius, boxSizePx])

  const isCircularRadius = useMemo(() => {
    if (radius === undefined)
      return false
    if (typeof radius === 'number')
      return Number.isFinite(radius) && radius >= boxSizePx / 2
    const normalized = radius.trim().toLowerCase()
    if (normalized.endsWith('%')) {
      const pct = Number.parseFloat(normalized)
      return Number.isFinite(pct) && pct >= 50
    }
    const px = Number.parseFloat(normalized)
    return Number.isFinite(px) && px >= boxSizePx / 2
  }, [radius, boxSizePx])

  const hasLabelSlot = hasRenderableSlot(labelSlot)
  const hasLabel = hasLabelSlot || hasRenderableSlot(label)
  const resolvedLabelNode = hasLabelSlot ? labelSlot : label
  const isInsideLabel = labelPlacement.startsWith('inside-')

  const effectiveAriaLabel = ariaLabel
    || (isInteractive && !hasLabel && alt ? alt : undefined)

  const resolvedIconAlt = hasLabel || effectiveAriaLabel ? '' : alt

  const hasBadgeSlot = hasRenderableSlot(badgeSlot)
  const isBadgeDot = badge === false ? false : Boolean(badgeDot || badge === true)
  const hasBadge = hasBadgeSlot
    || (badge !== false && (
      isBadgeDot
      || (typeof badge === 'number' && Number.isFinite(badge) && badge > 0)
      || (typeof badge === 'string' && badge.trim().length > 0)
    ))

  const resolvedBadgeValue: number | string = typeof badge === 'number' || typeof badge === 'string' ? badge : ''

  const badgeOffsetStyle = useMemo<CSSProperties | undefined>(() => {
    if (badgeOffset === undefined || badgeOffset === 0)
      return undefined
    if (Array.isArray(badgeOffset)) {
      const [ox, oy] = badgeOffset
      return {
        '--tx-si-badge-ox': `${ox}px`,
        '--tx-si-badge-oy': `${oy}px`,
      } as CSSProperties
    }
    return {
      '--tx-si-badge-ox': `${badgeOffset}px`,
      '--tx-si-badge-oy': `${badgeOffset}px`,
    } as CSSProperties
  }, [badgeOffset])

  const usesGlassLens = surface === 'refraction'

  useEffect(() => {
    if (!usesGlassLens) {
      setIsDarkMode(false)
      return
    }
    const sync = () => {
      const dark = resolveDarkModeFromDom(rootRef.current)
      setIsDarkMode(prev => (prev === dark ? prev : dark))
    }
    sync()

    let observer: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined') {
      const targets = new Set<Element>()
      let cursor: Element | null = rootRef.current?.parentElement ?? null
      while (cursor) {
        targets.add(cursor)
        cursor = cursor.parentElement
      }
      if (hasDocument()) {
        if (document.documentElement)
          targets.add(document.documentElement)
        if (document.body)
          targets.add(document.body)
      }
      if (targets.size > 0) {
        observer = new MutationObserver(sync)
        for (const node of targets)
          observer.observe(node, { attributes: true, attributeFilter: ['class', 'data-theme'] })
      }
    }

    let mediaQuery: MediaQueryList | null = null
    if (hasWindow() && typeof window.matchMedia === 'function') {
      mediaQuery = window.matchMedia('(prefers-color-scheme: dark)')
      mediaQuery.addEventListener?.('change', sync)
    }

    return () => {
      observer?.disconnect()
      mediaQuery?.removeEventListener?.('change', sync)
    }
  }, [usesGlassLens])

  const cancelPointerGlow = useCallback(() => {
    if (moveRafIdRef.current && typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(moveRafIdRef.current)
    moveRafIdRef.current = 0
    pendingMoveRef.current = null
  }, [])

  const flushPointerGlow = useCallback(() => {
    moveRafIdRef.current = 0
    const frame = frameRef.current
    const point = pendingMoveRef.current
    pendingMoveRef.current = null
    if (!frame || !point)
      return
    const rect = frame.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0)
      return
    const mx = Math.max(0, Math.min(100, ((point.x - rect.left) / rect.width) * 100))
    const my = Math.max(0, Math.min(100, ((point.y - rect.top) / rect.height) * 100))
    frame.style.setProperty('--tx-si-mx', `${mx.toFixed(1)}%`)
    frame.style.setProperty('--tx-si-my', `${my.toFixed(1)}%`)
  }, [])

  const schedulePointerGlow = useCallback((clientX: number, clientY: number) => {
    if (!glow || !canInteract || reducedMotion)
      return
    pendingMoveRef.current = { x: clientX, y: clientY }
    if (moveRafIdRef.current)
      return
    if (typeof requestAnimationFrame === 'function')
      moveRafIdRef.current = requestAnimationFrame(flushPointerGlow)
    else
      flushPointerGlow()
  }, [glow, canInteract, reducedMotion, flushPointerGlow])

  const releasePress = useCallback(() => {
    setIsPressed(false)
    activePointerIdRef.current = null
  }, [])

  useEffect(() => {
    if (!isPressed || !hasWindow())
      return
    const handleWindowPointerEnd = (event: PointerEvent) => {
      if (activePointerIdRef.current !== null && typeof event.pointerId === 'number' && event.pointerId !== activePointerIdRef.current)
        return
      releasePress()
    }
    window.addEventListener('pointerup', handleWindowPointerEnd)
    window.addEventListener('pointercancel', handleWindowPointerEnd)
    return () => {
      window.removeEventListener('pointerup', handleWindowPointerEnd)
      window.removeEventListener('pointercancel', handleWindowPointerEnd)
    }
  }, [isPressed, releasePress])

  useEffect(() => {
    if (!canInteract) {
      setIsHovered(false)
      releasePress()
      cancelPointerGlow()
    }
  }, [canInteract, releasePress, cancelPointerGlow])

  useEffect(() => () => {
    cancelPointerGlow()
  }, [cancelPointerGlow])

  const handlePointerEnter = (event: ReactPointerEvent<HTMLElement>) => {
    onPointerEnter?.(event)
    if (!canInteract || event.pointerType === 'touch')
      return
    setIsHovered(true)
    schedulePointerGlow(event.clientX, event.clientY)
  }

  const handlePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    onPointerMove?.(event)
    if (!canInteract || event.pointerType === 'touch')
      return
    if (!isHovered)
      setIsHovered(true)
    schedulePointerGlow(event.clientX, event.clientY)
  }

  const handlePointerLeave = (event: ReactPointerEvent<HTMLElement>) => {
    onPointerLeave?.(event)
    setIsHovered(false)
    cancelPointerGlow()
  }

  const handlePointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    onPointerDown?.(event)
    if (!canInteract)
      return
    if (event.isPrimary === false)
      return
    if (event.pointerType === 'mouse' && (event.button !== 0 || event.ctrlKey))
      return
    setIsPressed(true)
    activePointerIdRef.current = typeof event.pointerId === 'number' ? event.pointerId : 0
    schedulePointerGlow(event.clientX, event.clientY)
  }

  const handleClick = (event: ReactMouseEvent<HTMLElement>) => {
    if (!canInteract)
      return
    onClick?.(event)
  }

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    onKeyDown?.(event)
    if (event.defaultPrevented || isNativeButton || !canInteract)
      return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      rootRef.current?.click()
    }
  }

  const calibratedLensProps = useMemo(() => {
    const bezel = Math.round(Math.min(6, Math.max(4, boxSizePx * 0.1)) * 10) / 10
    const thickness = Math.round(Math.min(16, Math.max(10, boxSizePx * 0.26)))
    return {
      engine: 'lens' as const,
      width: isInsideLabel ? ('auto' as const) : boxSizePx,
      height: isInsideLabel ? ('auto' as const) : boxSizePx,
      borderRadius: numericRadius,
      bezel,
      thickness,
      ior: 1.52,
      refraction: 1.35,
      zoom: 1.08,
      dispersion: 0.025,
      rimLight: isDarkMode ? 0.24 : 0.2,
      rimSaturation: 1.15,
      saturation: isDarkMode ? 1.14 : 1.08,
      frost: 6,
      backgroundOpacity: isDarkMode ? 0.36 : 0.24,
    }
  }, [boxSizePx, isInsideLabel, numericRadius, isDarkMode])

  const rootStyle = useMemo<CSSProperties>(() => {
    const vars: Record<string, string> = {}
    if (!isPresetSize) {
      vars['--tx-si-size'] = `${boxSizePx}px`
      if (resolvedCssRadius === undefined)
        vars['--tx-si-radius'] = `${numericRadius}px`
    }
    if (resolvedCssRadius !== undefined)
      vars['--tx-si-radius'] = resolvedCssRadius
    if (glowColor)
      vars['--tx-si-glow'] = glowColor
    return { ...vars, ...style } as CSSProperties
  }, [isPresetSize, boxSizePx, numericRadius, resolvedCssRadius, glowColor, style])

  const surfaceClassName = cn(
    'tx-surface-icon__surface',
    `tx-surface-icon__surface--${surface}`,
    { 'tx-surface-icon__glass': usesGlassLens },
    typeof surfaceProps?.className === 'string' ? surfaceProps.className : undefined,
  )

  const extraSurfaceProps = useMemo(() => {
    if (!surfaceProps)
      return {}
    const { className: _ignored, ...restSurface } = surfaceProps
    return restSurface
  }, [surfaceProps])

  const hasCustomIconSlot = hasRenderableSlot(iconSlot)
  const hasCustomChildren = hasRenderableSlot(children)

  const glyphNode = hasCustomIconSlot
    ? iconSlot
    : hasCustomChildren
      ? children
      : (
          <TxIcon
            icon={icon}
            name={name}
            alt={resolvedIconAlt}
            size={resolvedIconSize}
            colorful={colorful}
            empty={empty}
          />
        )

  const surfaceChildren = (
    <>
      <span className="tx-surface-icon__content">
        <span className="tx-surface-icon__glyph">{glyphNode}</span>
        {hasLabel && isInsideLabel && (
          <span className="tx-surface-icon__label tx-surface-icon__label--inside">
            {resolvedLabelNode}
          </span>
        )}
      </span>
      {glow && isInteractive && <span className="tx-surface-icon__glow" aria-hidden="true" />}
      {isInteractive && <span className="tx-surface-icon__rim" aria-hidden="true" />}
    </>
  )

  const surfaceElement = surface === 'blur'
    ? (
        <TxBaseSurface
          mode="blur"
          radius={resolvedCssRadius}
          flowLight={flowLight}
          tag="span"
          {...extraSurfaceProps}
          className={surfaceClassName}
        >
          {surfaceChildren}
        </TxBaseSurface>
      )
    : surface === 'base'
      ? (
          <TxBaseSurface
            mode={surfaceMode}
            radius={resolvedCssRadius}
            flowLight={flowLight}
            tag="span"
            {...extraSurfaceProps}
            className={surfaceClassName}
          >
            {surfaceChildren}
          </TxBaseSurface>
        )
      : surface === 'refraction'
        ? (
            <TxGlassSurface
              {...calibratedLensProps}
              {...extraSurfaceProps}
              className={surfaceClassName}
            >
              {surfaceChildren}
            </TxGlassSurface>
          )
        : (
            <span {...extraSurfaceProps} className={surfaceClassName}>
              {surfaceChildren}
            </span>
          )

  return (
    <RootTag
      ref={setRootRef}
      type={isNativeButton ? 'button' : undefined}
      disabled={isNativeButton ? isDisabled : undefined}
      role={!isNativeButton && RootTag !== 'a' && isInteractive ? 'button' : undefined}
      tabIndex={!isNativeButton && isInteractive ? (isDisabled ? -1 : 0) : undefined}
      aria-disabled={isDisabled ? 'true' : undefined}
      aria-label={effectiveAriaLabel}
      className={cn(
        'tx-surface-icon',
        `tx-surface-icon--surface-${surface}`,
        `tx-surface-icon--tone-${tone}`,
        `tx-surface-icon--label-${labelPlacement}`,
        {
          [`tx-surface-icon--${size}`]: isPresetSize && size !== 'md',
          'tx-surface-icon--inside-label': hasLabel && isInsideLabel,
          'tx-surface-icon--has-lens': usesGlassLens,
          'tx-surface-icon--round': isCircularRadius,
          'tx-surface-icon--touch': isTouchActive,
          'tx-surface-icon--interactive': isInteractive,
          'is-hovered': isHovered,
          'is-pressed': isPressed,
          'is-disabled': isDisabled,
          'is-dark': isDarkMode,
        },
        className,
      )}
      style={rootStyle}
      onPointerEnter={handlePointerEnter}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      onPointerDown={handlePointerDown}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      <TxTouchSurface
        ref={frameRef}
        surface="span"
        disabled={!isTouchActive}
        hoverLift={0.36}
        pressGrow={0.1}
        lean={0.14}
        maxLean={6}
        stretch={0.00012}
        maxStretch={0.09}
        swell={0.015}
        stiffness={250}
        damping={21}
        {...touchProps}
        className={cn('tx-surface-icon__frame', touchProps?.className)}
      >
        {surfaceElement}

        {hasBadge && (
          <span
            className={cn(
              'tx-surface-icon__badge',
              `tx-surface-icon__badge--${badgePlacement}`,
              {
                'tx-surface-icon__badge--builtin': !hasBadgeSlot,
                'is-dot': isBadgeDot,
              },
            )}
            style={badgeOffsetStyle}
          >
            {hasBadgeSlot
              ? badgeSlot
              : (
                  <TxBadge
                    value={resolvedBadgeValue}
                    dot={isBadgeDot}
                    variant={badgeVariant}
                    color={badgeColor}
                  />
                )}
          </span>
        )}
      </TxTouchSurface>

      {hasLabel && !isInsideLabel && (
        <span className="tx-surface-icon__label tx-surface-icon__label--outside">
          {resolvedLabelNode}
        </span>
      )}
    </RootTag>
  )
})

TxSurfaceIcon.displayName = 'TxSurfaceIcon'
