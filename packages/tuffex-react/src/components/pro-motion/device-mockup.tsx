import type { CSSProperties, HTMLAttributes, PointerEvent, ReactNode } from 'react'
import type {
  DeviceMockupAndroidPresetId,
  DeviceMockupBackdrop,
  DeviceMockupProps as DeviceMockupBaseProps,
  DeviceMockupBrowserPresetId,
  DeviceMockupCategory,
  DeviceMockupCategoryMeta,
  DeviceMockupCutout,
  DeviceMockupDesktopPresetId,
  DeviceMockupExportConfig,
  DeviceMockupExportFormat,
  DeviceMockupExportOptions,
  DeviceMockupExportScale,
  DeviceMockupFamily,
  DeviceMockupFinish,
  DeviceMockupFit,
  DeviceMockupFormFactor,
  DeviceMockupFrameStyle,
  DeviceMockupFraming,
  DeviceMockupGradientMeta,
  DeviceMockupGradientPreset,
  DeviceMockupIosPresetId,
  DeviceMockupLabels,
  DeviceMockupMeshBloom,
  DeviceMockupMetrics,
  DeviceMockupObjectFit,
  DeviceMockupOrientation,
  DeviceMockupOs,
  DeviceMockupPerspective,
  DeviceMockupPreset,
  DeviceMockupPresetId,
  DeviceMockupSafeArea,
  DeviceMockupScene,
  DeviceMockupSceneId,
  DeviceMockupShadow,
  DeviceMockupShadowVariant,
  DeviceMockupShape,
  DeviceMockupSize,
  DeviceMockupSlotProps,
  DeviceMockupStageRatio,
  DeviceMockupTabletPresetId,
  DeviceMockupTheme,
  DeviceMockupWatchPresetId,
  ResolvedDeviceMockupDimensions,
} from './device-mockup/src/types'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { cn } from '../../utils/cn'
import { cssVars } from './_shared'
import {
  DEFAULT_DEVICE_MOCKUP_PRESET,
  DEFAULT_DEVICE_MOCKUP_PRESET_ID,
  DEVICE_MOCKUP_CATEGORIES,
  DEVICE_MOCKUP_GRADIENTS,
  RESPONSIVE_DEVICE_MOCKUP_PRESET,
} from './device-mockup/src/core-presets'
import {
  buildDeviceMetrics,
  buildExportConfigFromProps,
  buildPerspectiveTransform,
  buildRootStyle,
  computeDeviceGeometry,
  computeEffectiveScale,
  isLightHexColor,
  parseAspectRatio,
  parseLengthPx,
  resolveVisualConfig,
} from './device-mockup/src/layout'
import {
  computeDeviceMockupFitScale,
  defineDeviceMockupPreset,
  findDeviceMockupPreset,
  getDeviceMockupPreset,
  getRegisteredDeviceMockupPresets,
  isResponsiveDeviceMockupPreset,
  loadDeviceFamilyForId,
  registerDeviceMockupPresets,
  resolveDeviceMockupDimensions,
  searchDeviceMockupPresets,
  subscribeDeviceMockupRegistry,
} from './device-mockup/src/registry'
import { DEVICE_MOCKUP_DEFAULT_LABELS } from './device-mockup/src/types'

export {
  computeDeviceMockupFitScale,
  DEFAULT_DEVICE_MOCKUP_PRESET,
  DEFAULT_DEVICE_MOCKUP_PRESET_ID,
  defineDeviceMockupPreset,
  DEVICE_MOCKUP_CATEGORIES,
  DEVICE_MOCKUP_DEFAULT_LABELS,
  DEVICE_MOCKUP_GRADIENTS,
  findDeviceMockupPreset,
  getDeviceMockupPreset,
  getRegisteredDeviceMockupPresets,
  isResponsiveDeviceMockupPreset,
  registerDeviceMockupPresets,
  resolveDeviceMockupDimensions,
  RESPONSIVE_DEVICE_MOCKUP_PRESET,
  searchDeviceMockupPresets,
}

export type {
  DeviceMockupAndroidPresetId,
  DeviceMockupBackdrop,
  DeviceMockupBrowserPresetId,
  DeviceMockupCategory,
  DeviceMockupCategoryMeta,
  DeviceMockupCutout,
  DeviceMockupDesktopPresetId,
  DeviceMockupExportConfig,
  DeviceMockupExportFormat,
  DeviceMockupExportOptions,
  DeviceMockupExportScale,
  DeviceMockupFamily,
  DeviceMockupFinish,
  DeviceMockupFit,
  DeviceMockupFormFactor,
  DeviceMockupFrameStyle,
  DeviceMockupFraming,
  DeviceMockupGradientMeta,
  DeviceMockupGradientPreset,
  DeviceMockupIosPresetId,
  DeviceMockupLabels,
  DeviceMockupMeshBloom,
  DeviceMockupMetrics,
  DeviceMockupObjectFit,
  DeviceMockupOrientation,
  DeviceMockupOs,
  DeviceMockupPerspective,
  DeviceMockupPreset,
  DeviceMockupPresetId,
  DeviceMockupSafeArea,
  DeviceMockupScene,
  DeviceMockupSceneId,
  DeviceMockupShadow,
  DeviceMockupShadowVariant,
  DeviceMockupShape,
  DeviceMockupSize,
  DeviceMockupSlotProps,
  DeviceMockupStageRatio,
  DeviceMockupTabletPresetId,
  DeviceMockupTheme,
  DeviceMockupWatchPresetId,
  ResolvedDeviceMockupDimensions,
}

export interface DeviceMockupHandle {
  getMetrics: () => DeviceMockupMetrics
  exportSvg: (options?: DeviceMockupExportOptions) => Promise<string>
  exportImage: (options?: DeviceMockupExportOptions) => Promise<Blob | null>
}

export interface TxDeviceMockupProps
  extends DeviceMockupBaseProps,
  Omit<HTMLAttributes<HTMLElement>, 'children' | 'title'> {
  children?: ReactNode | ((slotProps: DeviceMockupSlotProps) => ReactNode)
  browserBar?: ReactNode
  statusBar?: ReactNode
  overlay?: ReactNode
  caption?: ReactNode
  watermarkSlot?: ReactNode
  onMetricsChange?: (metrics: DeviceMockupMetrics) => void
}

export type DeviceMockupProps = TxDeviceMockupProps

function DeviceBrowserChrome({
  formFactor,
  url,
  title,
  dark,
  barLabel,
  children,
}: {
  formFactor: DeviceMockupFormFactor
  url: string
  title: string
  dark: boolean
  barLabel: string
  children?: ReactNode
}) {
  const isArc = formFactor === 'browser-arc'
  const isMultiRow = formFactor === 'browser-chrome'
    || formFactor === 'browser-firefox'
    || formFactor === 'browser-edge'

  if (isArc) {
    return (
      <aside
        className={cn('tx-device-mockup__arc-rail', dark && 'is-dark')}
        role="toolbar"
        aria-label={barLabel}
      >
        {children ?? (
          <>
            <div className="tx-device-mockup__arc-top">
              <span className="tx-device-mockup__traffic-lights" aria-hidden="true">
                <i className="tx-device-mockup__dot tx-device-mockup__dot--close" />
                <i className="tx-device-mockup__dot tx-device-mockup__dot--min" />
                <i className="tx-device-mockup__dot tx-device-mockup__dot--max" />
              </span>
              <span className="tx-device-mockup__arc-sidebar-glyph" aria-hidden="true" />
            </div>
            <span className="tx-device-mockup__arc-url">{url}</span>
            <div className="tx-device-mockup__arc-pins" aria-hidden="true">
              <span className="tx-device-mockup__arc-pin"><i /></span>
              <span className="tx-device-mockup__arc-pin"><i /></span>
              <span className="tx-device-mockup__arc-pin"><i /></span>
            </div>
            <span className="tx-device-mockup__arc-divider" aria-hidden="true" />
            <span className="tx-device-mockup__arc-tab is-active">{title}</span>
            <span className="tx-device-mockup__arc-ghost" aria-hidden="true" />
            <span className="tx-device-mockup__arc-ghost is-short" aria-hidden="true" />
          </>
        )}
      </aside>
    )
  }

  return (
    <div
      className={cn(
        'tx-device-mockup__browser-bar',
        `tx-device-mockup__browser-bar--${formFactor}`,
        dark && 'is-dark',
      )}
      role="toolbar"
      aria-label={barLabel}
    >
      {children ?? (
        formFactor === 'window-windows'
          ? (
              <>
                <span className="tx-device-mockup__win-title">
                  <span className="tx-device-mockup__win-glyph" aria-hidden="true" />
                  <span>{title}</span>
                </span>
                <span className="tx-device-mockup__win-controls" aria-hidden="true">
                  <svg viewBox="0 0 12 12" width="11" height="11">
                    <line x1="2" y1="6" x2="10" y2="6" stroke="currentColor" strokeWidth="1.2" />
                  </svg>
                  <svg viewBox="0 0 12 12" width="11" height="11">
                    <rect x="2.2" y="2.2" width="7.6" height="7.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
                  </svg>
                  <svg viewBox="0 0 12 12" width="11" height="11">
                    <path d="M2.5 2.5L9.5 9.5M9.5 2.5L2.5 9.5" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                  </svg>
                </span>
              </>
            )
          : isMultiRow
            ? (
                <>
                  <div className="tx-device-mockup__chrome-tabs">
                    <span className="tx-device-mockup__traffic-lights" aria-hidden="true">
                      <i className="tx-device-mockup__dot tx-device-mockup__dot--close" />
                      <i className="tx-device-mockup__dot tx-device-mockup__dot--min" />
                      <i className="tx-device-mockup__dot tx-device-mockup__dot--max" />
                    </span>
                    <span className={cn('tx-device-mockup__chrome-tab', formFactor === 'browser-firefox' && 'is-pill-tab')}>
                      {title}
                    </span>
                  </div>
                  <div className="tx-device-mockup__chrome-omni">
                    <span className="tx-device-mockup__chrome-nav" aria-hidden="true">‹ › ↻</span>
                    <span className="tx-device-mockup__url-pill">{url}</span>
                  </div>
                </>
              )
            : formFactor === 'browser-minimal' || formFactor === 'window-macos'
              ? (
                  <>
                    <span className="tx-device-mockup__traffic-lights" aria-hidden="true">
                      <i className="tx-device-mockup__dot tx-device-mockup__dot--close" />
                      <i className="tx-device-mockup__dot tx-device-mockup__dot--min" />
                      <i className="tx-device-mockup__dot tx-device-mockup__dot--max" />
                    </span>
                    <span className="tx-device-mockup__minimal-title">{title}</span>
                  </>
                )
              : (
                  <>
                    <span className="tx-device-mockup__traffic-lights" aria-hidden="true">
                      <i className="tx-device-mockup__dot tx-device-mockup__dot--close" />
                      <i className="tx-device-mockup__dot tx-device-mockup__dot--min" />
                      <i className="tx-device-mockup__dot tx-device-mockup__dot--max" />
                    </span>
                    <span className="tx-device-mockup__safari-url">
                      <svg className="tx-device-mockup__lock" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                        <rect x="2.5" y="5.5" width="7" height="5" rx="1.2" fill="none" stroke="currentColor" strokeWidth="1.2" />
                        <path d="M4 5.5V4a2 2 0 1 1 4 0v1.5" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
                      </svg>
                      <span className="tx-device-mockup__url-text">{url}</span>
                    </span>
                  </>
                )
      )}
    </div>
  )
}

function DeviceScreenChrome({
  category,
  cutout,
  width,
  innerRadius,
  statusBarHeight,
  statusBarTime,
  darkScreen,
  isWatch,
  isCircular,
  showLidNotch,
  showStatusBar,
  showPortraitCutout,
  showLandscapeCutout,
  showHomeIndicator,
  statusBar,
}: {
  category: DeviceMockupCategory
  cutout: DeviceMockupCutout
  width: number
  innerRadius: number
  statusBarHeight: number
  statusBarTime: string
  darkScreen: boolean
  isWatch: boolean
  isCircular: boolean
  showLidNotch: boolean
  showStatusBar: boolean
  showPortraitCutout: boolean
  showLandscapeCutout: boolean
  showHomeIndicator: boolean
  statusBar?: ReactNode
}) {
  return (
    <>
      {showLidNotch && (
        <svg className="tx-device-mockup__lid-notch" viewBox="0 0 156 26" width="156" height="26" aria-hidden="true">
          <path
            d="M 0 0 Q 6 0 6 6 L 6 14 Q 6 24 16 24 L 140 24 Q 150 24 150 14 L 150 6 Q 150 0 156 0 Z"
            fill="var(--tx-device-cutout-bg)"
          />
          <circle cx="78" cy="12" r="3.2" fill="var(--tx-device-lens-bg)" />
        </svg>
      )}

      {showStatusBar && (
        <div className={cn('tx-device-mockup__status-bar', darkScreen && 'is-dark-screen')} aria-hidden="true">
          {statusBar ?? (
            <svg
              className="tx-device-mockup__status-svg"
              viewBox={`0 0 ${width} ${statusBarHeight}`}
              width={width}
              height={statusBarHeight}
            >
              {isWatch
                ? (
                    <text
                      x={isCircular ? width / 2 : width - 18}
                      y={isCircular ? 16 : 13}
                      textAnchor={isCircular ? 'middle' : 'end'}
                      dominantBaseline="central"
                      className="tx-device-mockup__status-time tx-device-mockup__status-time--watch"
                    >
                      {statusBarTime}
                    </text>
                  )
                : (
                    <>
                      <text
                        x={category === 'tablet' ? 22 : Math.max(24, Math.min(36, Math.round(innerRadius * 0.56)))}
                        y={Math.round(statusBarHeight * 0.58)}
                        className="tx-device-mockup__status-time"
                        dominantBaseline="central"
                      >
                        {statusBarTime}
                      </text>
                      <g
                        transform={`translate(${width - (category === 'tablet' ? 76 : Math.max(76, Math.round(innerRadius * 0.52) + 56))}, ${Math.round(statusBarHeight * 0.58) - 6})`}
                      >
                        <rect x="0" y="7" width="2.6" height="4" rx="0.8" fill="currentColor" />
                        <rect x="4" y="5" width="2.6" height="6" rx="0.8" fill="currentColor" />
                        <rect x="8" y="3" width="2.6" height="8" rx="0.8" fill="currentColor" />
                        <rect x="12" y="1" width="2.6" height="10" rx="0.8" fill="currentColor" opacity="0.35" />
                        <path
                          d="M21 8.8a3.2 3.2 0 0 1 4.6 0M19.3 6.6a5.6 5.6 0 0 1 8 0M22.5 10.7a1 1 0 1 0 1.6 0a1 1 0 1 0-1.6 0"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.35"
                          strokeLinecap="round"
                        />
                        <rect x="33" y="1.5" width="21" height="9.5" rx="2.6" fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.7" />
                        <rect x="35" y="3.5" width="15" height="5.5" rx="1.2" fill="currentColor" />
                        <path d="M55.4 4.4v3.7a1.1 1.1 0 0 0 1-1.1V5.5a1.1 1.1 0 0 0-1-1.1Z" fill="currentColor" opacity="0.55" />
                      </g>
                    </>
                  )}
            </svg>
          )}
        </div>
      )}

      {showPortraitCutout && (
        <svg
          className="tx-device-mockup__status-svg tx-device-mockup__status-svg--cutout-only"
          viewBox={`0 0 ${width} 44`}
          width={width}
          height="44"
          aria-hidden="true"
        >
          {cutout === 'island' && (
            <>
              <rect x={(width - 108) / 2} y="11" width="108" height="30" rx="15" fill="var(--tx-device-cutout-bg)" />
              <circle cx={(width - 108) / 2 + 86} cy="26" r="4.5" fill="var(--tx-device-lens-bg)" />
            </>
          )}
          {cutout === 'notch' && (
            <>
              <path
                d={`M ${(width - 152) / 2 - 8} 0 Q ${(width - 152) / 2} 0 ${(width - 152) / 2} 8 L ${(width - 152) / 2} 14 Q ${(width - 152) / 2} 28 ${(width - 152) / 2 + 14} 28 L ${(width + 152) / 2 - 14} 28 Q ${(width + 152) / 2} 28 ${(width + 152) / 2} 14 L ${(width + 152) / 2} 8 Q ${(width + 152) / 2} 0 ${(width + 152) / 2 + 8} 0 Z`}
                fill="var(--tx-device-cutout-bg)"
              />
              <rect x={(width - 44) / 2} y="8" width="44" height="4" rx="2" fill="var(--tx-device-lens-bg)" />
            </>
          )}
          {cutout === 'punch' && (
            <>
              <circle cx={width / 2} cy="18" r="6.5" fill="var(--tx-device-cutout-bg)" />
              <circle cx={width / 2} cy="18" r="2.4" fill="var(--tx-device-lens-bg)" />
            </>
          )}
          {cutout === 'pill' && (
            <>
              <rect x={(width - 78) / 2} y="11" width="78" height="20" rx="10" fill="var(--tx-device-cutout-bg)" />
              <circle cx={(width - 78) / 2 + 18} cy="21" r="3.2" fill="var(--tx-device-lens-bg)" />
              <circle cx={(width - 78) / 2 + 60} cy="21" r="3.2" fill="var(--tx-device-lens-bg)" />
            </>
          )}
        </svg>
      )}

      {showLandscapeCutout && (
        <svg className="tx-device-mockup__landscape-cutout" viewBox="0 0 28 112" width="28" height="112" aria-hidden="true">
          {(cutout === 'island' || cutout === 'pill') && (
            <rect x="8" y="14" width="14" height="84" rx="7" fill="var(--tx-device-cutout-bg)" />
          )}
          {cutout === 'punch' && <circle cx="14" cy="56" r="5.5" fill="var(--tx-device-cutout-bg)" />}
          {cutout === 'notch' && (
            <path
              d="M 0 6 Q 0 14 8 14 L 18 14 Q 24 14 24 24 L 24 88 Q 24 98 18 98 L 8 98 Q 0 98 0 106 Z"
              fill="var(--tx-device-cutout-bg)"
            />
          )}
        </svg>
      )}

      {showHomeIndicator && (
        <span className={cn('tx-device-mockup__home-indicator', darkScreen && 'is-dark-screen')} aria-hidden="true" />
      )}
    </>
  )
}

function detectDocumentDark(): boolean {
  if (!hasDocument())
    return false
  const root = document.documentElement
  const body = document.body
  const attr = root.getAttribute('data-theme') || body?.getAttribute('data-theme')
  if (attr === 'dark')
    return true
  if (attr === 'light')
    return false
  return root.classList.contains('dark') || Boolean(body?.classList.contains('dark'))
}

function readStageBorderBox(el: HTMLElement, entry?: ResizeObserverEntry): { width: number, height: number } {
  const box = entry?.borderBoxSize?.[0]
  if (box && box.inlineSize > 0)
    return { width: box.inlineSize, height: box.blockSize }
  const rect = el.getBoundingClientRect()
  return {
    width: rect.width || el.offsetWidth || el.clientWidth,
    height: rect.height || el.offsetHeight || el.clientHeight,
  }
}

export const TxDeviceMockup = forwardRef<DeviceMockupHandle, TxDeviceMockupProps>((props, forwardedRef) => {
  const {
    device = 'iphone-17-pro',
    scene,
    orientation = 'portrait',
    fit = 'contain',
    interactiveTilt = false,
    tiltMaxAngle = 10,
    animated = true,
    showShell = true,
    showCutout = true,
    showStatusBar = true,
    statusBarTheme = 'auto',
    statusBarTime = '9:41',
    showHomeIndicator = true,
    showHardwareButtons = true,
    browserUrl = 'https://tuff.tagzxia.com',
    browserTitle = '',
    browserTheme = 'auto',
    stageRatio = 'auto',
    stagePadding = 32,
    src,
    alt = '',
    objectFit = 'cover',
    title,
    watermark,
    labels,
    frameStyle,
    finish,
    bezelColor,
    bezelWidth,
    radius,
    width,
    height,
    scale,
    maxWidth,
    maxHeight,
    perspective,
    shadow,
    framing,
    screenGlare,
    backdrop,
    gradientPreset,
    backdropValue,
    backdropNoise,
    children,
    browserBar,
    statusBar,
    overlay,
    caption,
    watermarkSlot,
    onMetricsChange,
    className,
    style,
    ...rest
  } = props

  const normalizedProps: DeviceMockupBaseProps = useMemo(() => ({
    device,
    scene,
    orientation,
    fit,
    interactiveTilt,
    tiltMaxAngle,
    animated,
    showShell,
    showCutout,
    showStatusBar,
    statusBarTheme,
    statusBarTime,
    showHomeIndicator,
    showHardwareButtons,
    browserUrl,
    browserTitle,
    browserTheme,
    stageRatio,
    stagePadding,
    src,
    alt,
    objectFit,
    title,
    watermark,
    labels,
    frameStyle,
    finish,
    bezelColor,
    bezelWidth,
    radius,
    width,
    height,
    scale,
    maxWidth,
    maxHeight,
    perspective,
    shadow,
    framing,
    screenGlare,
    backdrop,
    gradientPreset,
    backdropValue,
    backdropNoise,
  }), [
    device,
    scene,
    orientation,
    fit,
    interactiveTilt,
    tiltMaxAngle,
    animated,
    showShell,
    showCutout,
    showStatusBar,
    statusBarTheme,
    statusBarTime,
    showHomeIndicator,
    showHardwareButtons,
    browserUrl,
    browserTitle,
    browserTheme,
    stageRatio,
    stagePadding,
    src,
    alt,
    objectFit,
    title,
    watermark,
    labels,
    frameStyle,
    finish,
    bezelColor,
    bezelWidth,
    radius,
    width,
    height,
    scale,
    maxWidth,
    maxHeight,
    perspective,
    shadow,
    framing,
    screenGlare,
    backdrop,
    gradientPreset,
    backdropValue,
    backdropNoise,
  ])

  const stageRef = useRef<HTMLElement | null>(null)
  const [containerWidth, setContainerWidth] = useState(0)
  const [containerHeight, setContainerHeight] = useState(0)
  const [measuredMaxHeightPx, setMeasuredMaxHeightPx] = useState<number | null>(null)
  const [measuredAspectRatio, setMeasuredAspectRatio] = useState<number | null>(null)
  const [hasExplicitCssHeight, setHasExplicitCssHeight] = useState(false)
  const [documentDark, setDocumentDark] = useState(false)
  const [reducedMotion, setReducedMotion] = useState(false)
  const [registryTick, setRegistryTick] = useState(0)
  const [loadedScene, setLoadedScene] = useState<DeviceMockupScene | undefined>(undefined)

  const [isMorphing, setIsMorphing] = useState(false)
  const [isOrienting, setIsOrienting] = useState(false)
  const [orientDir, setOrientDir] = useState<'cw' | 'ccw'>('cw')
  const morphTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const orientTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [tiltX, setTiltX] = useState(0)
  const [tiltY, setTiltY] = useState(0)
  const [sheenX, setSheenX] = useState(50)
  const [sheenY, setSheenY] = useState(30)
  const pendingTiltFrameRef = useRef(0)
  const tiltTargetRef = useRef({ tx: 0, ty: 0, sx: 50, sy: 30 })

  const activeScene = useMemo<DeviceMockupScene | undefined>(() => {
    if (!scene)
      return undefined
    if (typeof scene === 'object')
      return scene
    return loadedScene?.id === scene ? loadedScene : undefined
  }, [scene, loadedScene])

  const visual = useMemo(() => resolveVisualConfig(normalizedProps, activeScene), [normalizedProps, activeScene])

  const resolvedLabels = useMemo<DeviceMockupLabels>(() => ({
    ...DEVICE_MOCKUP_DEFAULT_LABELS,
    ...labels,
  }), [labels])

  const resolvedPreset = useMemo<DeviceMockupPreset>(() => {
    void registryTick
    return getDeviceMockupPreset(device)
  }, [device, registryTick])

  const resolvedDimensions = useMemo(
    () => resolveDeviceMockupDimensions(resolvedPreset, orientation, { width, height }),
    [resolvedPreset, orientation, width, height],
  )

  const geom = useMemo(
    () => computeDeviceGeometry(resolvedPreset, resolvedDimensions, normalizedProps, visual.frameStyle),
    [resolvedPreset, resolvedDimensions, normalizedProps, visual.frameStyle],
  )

  const hasCaption = Boolean(title || caption)
  const hasWatermark = Boolean(watermark || watermarkSlot)

  const effectivePadding = useMemo(() => {
    const base = typeof stagePadding === 'number' && Number.isFinite(stagePadding) ? Math.max(0, stagePadding) : 32
    return containerWidth > 0 && containerWidth <= 480 ? Math.min(base, 16) : base
  }, [stagePadding, containerWidth])

  const scaleResult = useMemo(() => computeEffectiveScale({
    geom,
    props: normalizedProps,
    perspective: visual.perspective,
    framing: visual.framing,
    containerWidth,
    containerHeight,
    measuredMaxHeightPx,
    measuredAspectRatio,
    hasExplicitCssHeight,
    effectivePadding,
    hasCaption,
  }), [
    geom,
    normalizedProps,
    visual.perspective,
    visual.framing,
    containerWidth,
    containerHeight,
    measuredMaxHeightPx,
    measuredAspectRatio,
    hasExplicitCssHeight,
    effectivePadding,
    hasCaption,
  ])

  const effectiveScale = scaleResult.renderScale
  const is3dActive = visual.perspective !== 'flat'
    || (interactiveTilt && !reducedMotion && (Math.abs(tiltX) > 0.2 || Math.abs(tiltY) > 0.2))
  const isGlassFrame = visual.frameStyle === 'glass-light'
    || visual.frameStyle === 'glass-dark'
    || visual.frameStyle === 'liquid-glass'
  const showExtruded3dSlab = is3dActive
    && geom.effectiveShowShell
    && !geom.isResponsiveFluid
    && visual.frameStyle !== 'outline'
  const slabLayers = useMemo(() => Array.from({ length: geom.slabLayerCount }, (_, idx) => idx + 1), [geom.slabLayerCount])
  const showFloorShadow = is3dActive && visual.shadow !== 'none' && !geom.isResponsiveFluid

  const resolvedStatusBarDark = statusBarTheme === 'auto' ? documentDark : statusBarTheme === 'dark'
  const resolvedBrowserDark = browserTheme === 'auto' ? documentDark : browserTheme === 'dark'
  const showMobileChrome = geom.effectiveShowShell
    && !geom.isResponsiveFluid
    && (resolvedPreset.category === 'phone' || resolvedPreset.category === 'tablet')
  const shouldShowStatusBar = showStatusBar
    && geom.effectiveShowShell
    && !geom.isResponsiveFluid
    && (geom.isWatch || (showMobileChrome && resolvedDimensions.safeArea.top > 0))
  const statusBarHeight = !shouldShowStatusBar
    ? 0
    : (geom.isWatch ? 22 : Math.max(24, Math.min(resolvedDimensions.safeArea.top, 54)))
  const shouldShowPortraitCutout = showCutout
    && showMobileChrome
    && resolvedPreset.cutout !== 'none'
    && resolvedDimensions.orientation === 'portrait'
  const shouldShowLandscapeCutout = showCutout
    && showMobileChrome
    && resolvedPreset.cutout !== 'none'
    && resolvedDimensions.orientation === 'landscape'
  const shouldShowLidNotch = showCutout && geom.effectiveShowShell && resolvedPreset.cutout === 'lid-notch'
  const shouldShowHomeIndicator = showHomeIndicator && showMobileChrome && resolvedDimensions.safeArea.bottom >= 20
  const shouldShowSideButtons = showHardwareButtons
    && geom.effectiveShowShell
    && !geom.isResponsiveFluid
    && (resolvedPreset.category === 'phone' || geom.isWatch)

  const displayBrowserTitle = browserTitle || browserUrl.replace(/^https?:\/\//i, '').split('/')[0] || 'TuffEx'

  const backdropTone = useMemo<'dark' | 'light' | 'auto'>(() => {
    if (visual.backdrop === 'obsidian' || visual.backdrop === 'slate')
      return 'dark'
    if (visual.backdrop === 'gradient' || visual.backdrop === 'mesh') {
      const customLight = isLightHexColor(visual.backdropValue)
      if (customLight !== null)
        return customLight ? 'light' : 'dark'
      return (DEVICE_MOCKUP_GRADIENTS[visual.gradientPreset] ?? DEVICE_MOCKUP_GRADIENTS.aurora).dark ? 'dark' : 'light'
    }
    if (visual.backdrop === 'solid') {
      const customLight = isLightHexColor(visual.backdropValue)
      if (customLight !== null)
        return customLight ? 'light' : 'dark'
    }
    return 'auto'
  }, [visual.backdrop, visual.backdropValue, visual.gradientPreset])

  const rootStyle = useMemo<CSSProperties>(() => ({
    ...buildRootStyle({
      props: normalizedProps,
      visual,
      geom,
      effectivePadding,
      sheenX,
      sheenY,
    }),
    ...style,
  }), [normalizedProps, visual, geom, effectivePadding, sheenX, sheenY, style])

  const scalerStyle: CSSProperties = geom.isResponsiveFluid
    ? { width: '100%' }
    : {
        width: `${Math.max(1, Math.ceil(scaleResult.envelopeWidth * effectiveScale))}px`,
        height: `${Math.max(1, Math.ceil(scaleResult.envelopeHeight * effectiveScale))}px`,
      }

  const assemblyStyle: CSSProperties = geom.isResponsiveFluid
    ? { width: '100%' }
    : {
        width: `${geom.footprintWidth}px`,
        height: `${geom.footprintHeight}px`,
        transform: `scale(${effectiveScale})`,
      }

  const tiltStyle = useMemo<CSSProperties>(() => {
    const persp = buildPerspectiveTransform(visual.perspective, tiltX, tiltY, reducedMotion)
    return persp ? { transform: persp } : {}
  }, [visual.perspective, tiltX, tiltY, reducedMotion])

  const resolvedShellBorderRadius = geom.isCircular
    ? '50%'
    : geom.isLaptop && geom.effectiveShowShell
      ? `${geom.outerRadius}px ${geom.outerRadius}px ${Math.max(4, Math.round(geom.outerRadius * 0.35))}px ${Math.max(4, Math.round(geom.outerRadius * 0.35))}px`
      : `${geom.outerRadius}px`

  const hasMetallicBand = geom.effectiveShowShell
    && !geom.isBrowser
    && !geom.isResponsiveFluid
    && geom.effectiveBezel >= 5
    && (visual.frameStyle === 'default' || visual.frameStyle === 'inset')

  const shellBoxStyle: CSSProperties = geom.isResponsiveFluid
    ? { width: '100%', padding: `${geom.effectiveBezel}px`, borderRadius: `${geom.outerRadius}px` }
    : {
        width: `${geom.outerWidth}px`,
        height: `${geom.outerHeight}px`,
        padding: geom.isArcBrowser && geom.effectiveShowShell
          ? '8px'
          : `${Math.max(0, geom.effectiveBezel - (hasMetallicBand ? 3 : 0))}px`,
        borderRadius: resolvedShellBorderRadius,
      }

  const screenBoxStyle: CSSProperties = geom.isResponsiveFluid
    ? { width: '100%', minHeight: '240px', borderRadius: `${geom.innerRadius}px` }
    : {
        width: `${resolvedDimensions.width}px`,
        height: `${resolvedDimensions.height}px`,
        borderRadius: geom.isCircular
          ? '50%'
          : geom.isArcBrowser && geom.effectiveShowShell
            ? '8px'
            : geom.isBrowser && geom.effectiveShowShell
              ? `0 0 ${geom.innerRadius}px ${geom.innerRadius}px`
              : `${geom.innerRadius}px`,
      }

  const figureAriaLabel = labels?.figure
    ? labels.figure
    : title
      ? `${title} (${resolvedPreset.name})`
      : `${resolvedPreset.name} ${resolvedLabels.figure.toLowerCase()}`

  const metrics = useMemo<DeviceMockupMetrics>(() => buildDeviceMetrics({
    preset: resolvedPreset,
    dims: resolvedDimensions,
    geom,
    scale: effectiveScale,
    containerWidth,
    containerHeight,
  }), [resolvedPreset, resolvedDimensions, geom, effectiveScale, containerWidth, containerHeight])

  const lastMetricsKeyRef = useRef('')
  useEffect(() => {
    const key = JSON.stringify(metrics)
    if (key !== lastMetricsKeyRef.current) {
      lastMetricsKeyRef.current = key
      onMetricsChange?.(metrics)
    }
  }, [metrics, onMetricsChange])

  useEffect(() => {
    if (typeof device !== 'string' || findDeviceMockupPreset(device))
      return
    let cancelled = false
    void loadDeviceFamilyForId(device).then((loaded) => {
      if (!cancelled && loaded)
        setRegistryTick(v => v + 1)
    })
    return () => {
      cancelled = true
    }
  }, [device])

  useEffect(() => {
    if (!scene || typeof scene === 'object') {
      setLoadedScene(undefined)
      return
    }
    let cancelled = false
    void import('./device-mockup/scenes/index')
      .then((mod) => {
        if (!cancelled)
          setLoadedScene(mod.getDeviceMockupScene(scene))
      })
      .catch(() => {
        if (!cancelled)
          setLoadedScene(undefined)
      })
    return () => {
      cancelled = true
    }
  }, [scene])

  const prevMorphTupleRef = useRef<readonly [string, string, string, string, string, string | undefined] | null>(null)
  useEffect(() => {
    const nextTuple = [
      resolvedPreset.id,
      resolvedDimensions.orientation,
      visual.frameStyle,
      visual.finish,
      visual.framing,
      activeScene?.id,
    ] as const
    const prev = prevMorphTupleRef.current
    prevMorphTupleRef.current = nextTuple
    if (!prev || !animated || reducedMotion)
      return
    const changed = nextTuple.some((v, i) => v !== prev[i])
    if (!changed)
      return

    setIsMorphing(true)
    if (morphTimerRef.current)
      clearTimeout(morphTimerRef.current)
    morphTimerRef.current = setTimeout(() => {
      setIsMorphing(false)
      morphTimerRef.current = null
    }, 440)

    const sameDeviceOrientFlip = nextTuple[0] === prev[0] && nextTuple[1] !== prev[1]
    if (sameDeviceOrientFlip) {
      setOrientDir(nextTuple[1] === 'landscape' ? 'cw' : 'ccw')
      setIsOrienting(false)
      if (orientTimerRef.current)
        clearTimeout(orientTimerRef.current)
      queueMicrotask(() => {
        if (!animated || reducedMotion)
          return
        setIsOrienting(true)
        orientTimerRef.current = setTimeout(() => {
          setIsOrienting(false)
          orientTimerRef.current = null
        }, 460)
      })
    }
  }, [
    resolvedPreset.id,
    resolvedDimensions.orientation,
    visual.frameStyle,
    visual.finish,
    visual.framing,
    activeScene?.id,
    animated,
    reducedMotion,
  ])

  const handlePointerLeave = useCallback(() => {
    if (pendingTiltFrameRef.current && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(pendingTiltFrameRef.current)
      pendingTiltFrameRef.current = 0
    }
    setTiltX(0)
    setTiltY(0)
    setSheenX(50)
    setSheenY(30)
  }, [])

  const handlePointerMove = (event: PointerEvent<HTMLElement>) => {
    if (!interactiveTilt || reducedMotion)
      return
    const el = stageRef.current
    if (!el)
      return
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0)
      return

    const maxAngle = Number.isFinite(tiltMaxAngle) ? Math.max(0, Math.min(28, tiltMaxAngle)) : 10
    const nx = Math.max(-1, Math.min(1, ((event.clientX - rect.left) / rect.width) * 2 - 1))
    const ny = Math.max(-1, Math.min(1, ((event.clientY - rect.top) / rect.height) * 2 - 1))

    tiltTargetRef.current = {
      tx: -ny * maxAngle,
      ty: nx * maxAngle,
      sx: Math.round((nx * 0.5 + 0.5) * 100),
      sy: Math.round((ny * 0.5 + 0.5) * 100),
    }

    if (!pendingTiltFrameRef.current && typeof requestAnimationFrame === 'function') {
      pendingTiltFrameRef.current = requestAnimationFrame(() => {
        pendingTiltFrameRef.current = 0
        const t = tiltTargetRef.current
        setTiltX(t.tx)
        setTiltY(t.ty)
        setSheenX(t.sx)
        setSheenY(t.sy)
      })
    }
  }

  const measureStage = useCallback((entry?: ResizeObserverEntry) => {
    const el = stageRef.current
    if (!el)
      return
    const { width: w, height: h } = readStageBorderBox(el, entry)
    if (w > 0)
      setContainerWidth(w)
    if (h > 0)
      setContainerHeight(h)

    setHasExplicitCssHeight(Boolean(el.style.height && el.style.height !== 'auto'))
    if (hasWindow() && typeof window.getComputedStyle === 'function') {
      const cs = window.getComputedStyle(el)
      setMeasuredMaxHeightPx(parseLengthPx(cs.maxHeight))
      setMeasuredAspectRatio(parseAspectRatio(cs.aspectRatio))
    }
  }, [])

  useEffect(() => {
    setDocumentDark(detectDocumentDark())
    const detachRegistry = subscribeDeviceMockupRegistry(() => {
      setRegistryTick(v => v + 1)
    })

    let themeObserver: MutationObserver | null = null
    if (hasDocument() && typeof MutationObserver !== 'undefined') {
      themeObserver = new MutationObserver(() => {
        setDocumentDark(detectDocumentDark())
      })
      const init: MutationObserverInit = { attributes: true, attributeFilter: ['class', 'data-theme'] }
      themeObserver.observe(document.documentElement, init)
      if (document.body)
        themeObserver.observe(document.body, init)
    }

    let detachMotion: (() => void) | null = null
    if (hasWindow() && typeof window.matchMedia === 'function') {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
      setReducedMotion(mq.matches)
      const onChange = (event: MediaQueryListEvent) => {
        setReducedMotion(event.matches)
        if (event.matches) {
          handlePointerLeave()
          setIsMorphing(false)
          setIsOrienting(false)
        }
      }
      mq.addEventListener?.('change', onChange)
      detachMotion = () => mq.removeEventListener?.('change', onChange)
    }

    measureStage()
    let resizeObserver: ResizeObserver | null = null
    if (stageRef.current && typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver((entries) => {
        const entry = entries[0]
        if (entry)
          measureStage(entry)
      })
      resizeObserver.observe(stageRef.current)
    }

    return () => {
      resizeObserver?.disconnect()
      themeObserver?.disconnect()
      detachMotion?.()
      detachRegistry()
      if (morphTimerRef.current) {
        clearTimeout(morphTimerRef.current)
        morphTimerRef.current = null
      }
      if (orientTimerRef.current) {
        clearTimeout(orientTimerRef.current)
        orientTimerRef.current = null
      }
      if (pendingTiltFrameRef.current && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(pendingTiltFrameRef.current)
        pendingTiltFrameRef.current = 0
      }
    }
  }, [handlePointerLeave, measureStage])

  const exportSvg = useCallback(async (options?: DeviceMockupExportOptions): Promise<string> => {
    const { renderDeviceMockupSvg } = await import('./device-mockup/src/export')
    return renderDeviceMockupSvg(
      buildExportConfigFromProps(normalizedProps, resolvedPreset, visual, resolvedStatusBarDark, resolvedBrowserDark, options),
    )
  }, [normalizedProps, resolvedPreset, visual, resolvedStatusBarDark, resolvedBrowserDark])

  const exportImage = useCallback(async (options?: DeviceMockupExportOptions): Promise<Blob | null> => {
    const { exportDeviceMockupImage } = await import('./device-mockup/src/export')
    return exportDeviceMockupImage(
      buildExportConfigFromProps(normalizedProps, resolvedPreset, visual, resolvedStatusBarDark, resolvedBrowserDark, options),
    )
  }, [normalizedProps, resolvedPreset, visual, resolvedStatusBarDark, resolvedBrowserDark])

  useImperativeHandle(forwardedRef, () => ({
    getMetrics: () => ({ ...metrics }),
    exportSvg,
    exportImage,
  }), [metrics, exportSvg, exportImage])

  const slotProps: DeviceMockupSlotProps = {
    preset: resolvedPreset,
    width: resolvedDimensions.width,
    height: resolvedDimensions.height,
    orientation: resolvedDimensions.orientation,
    scale: effectiveScale,
  }
  const renderedChildren = typeof children === 'function' ? children(slotProps) : children
  const hasChildren = renderedChildren !== undefined && renderedChildren !== null && renderedChildren !== false

  return (
    <figure
      ref={stageRef}
      className={cn(
        'tx-device-mockup',
        `tx-device-mockup--frame-${visual.frameStyle}`,
        `tx-device-mockup--finish-${visual.finish}`,
        `tx-device-mockup--backdrop-${visual.backdrop}`,
        `tx-device-mockup--shadow-${visual.shadow}`,
        `tx-device-mockup--perspective-${visual.perspective}`,
        `tx-device-mockup--framing-${visual.framing}`,
        geom.isResponsiveFluid && 'is-fluid',
        is3dActive && 'is-3d',
        geom.isCircular && 'is-circular',
        backdropTone === 'dark' && 'is-backdrop-dark',
        backdropTone === 'light' && 'is-backdrop-light',
        interactiveTilt && !reducedMotion && 'is-interactive-tilt',
        isMorphing && !reducedMotion && 'is-morphing',
        isOrienting && !reducedMotion && 'is-orienting',
        isOrienting && !reducedMotion && orientDir === 'cw' && 'is-orienting-cw',
        isOrienting && !reducedMotion && orientDir === 'ccw' && 'is-orienting-ccw',
        className,
      )}
      style={rootStyle}
      data-device={resolvedPreset.id}
      data-category={resolvedPreset.category}
      data-orientation={resolvedDimensions.orientation}
      data-frame-style={visual.frameStyle}
      data-finish={visual.finish}
      data-perspective={visual.perspective}
      data-framing={visual.framing}
      data-shadow={visual.shadow}
      role="figure"
      aria-label={figureAriaLabel}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      {...rest}
    >
      {visual.backdropNoise && visual.backdrop !== 'none' && visual.backdrop !== 'transparent' && (
        <div className="tx-device-mockup__grain" aria-hidden="true" />
      )}

      <div className="tx-device-mockup__stage">
        <div className="tx-device-mockup__scaler" style={scalerStyle}>
          <div className="tx-device-mockup__assembly" style={assemblyStyle}>
            <div
              className={cn('tx-device-mockup__tilt', visual.perspective === 'floating' && 'is-floating')}
              style={tiltStyle}
            >
              {geom.effectiveShowShell && geom.isWatch && (
                <span className="tx-device-mockup__watch-lug tx-device-mockup__watch-lug--top" aria-hidden="true" />
              )}

              <div className="tx-device-mockup__body">
                {showFloorShadow && (
                  <div className="tx-device-mockup__floor-shadow" aria-hidden="true">
                    <span className="tx-device-mockup__floor-cast" style={{ borderRadius: resolvedShellBorderRadius }} />
                    <span className="tx-device-mockup__floor-contact" style={{ borderRadius: resolvedShellBorderRadius }} />
                  </div>
                )}

                {showExtruded3dSlab && (
                  <div className={cn('tx-device-mockup__slab', isGlassFrame && 'is-glass-slab')} aria-hidden="true">
                    {slabLayers.map(idx => (
                      <span
                        key={idx}
                        className={cn(
                          'tx-device-mockup__slab-layer',
                          idx === 1 && 'is-front-chamfer',
                          idx === slabLayers.length && 'is-backplate',
                        )}
                        style={{
                          ...cssVars({ '--tx-dm-layer-idx': String(idx) }),
                          borderRadius: resolvedShellBorderRadius,
                        }}
                      />
                    ))}
                  </div>
                )}

                <div
                  className={cn(
                    'tx-device-mockup__shell',
                    `is-form-${resolvedPreset.formFactor}`,
                    !geom.effectiveShowShell && 'is-frameless',
                    hasMetallicBand && 'is-two-layer',
                    resolvedBrowserDark && 'is-dark-chrome',
                    geom.isArcBrowser && geom.effectiveShowShell && 'is-arc',
                    geom.isCircular && 'is-circular',
                  )}
                  style={shellBoxStyle}
                >
                  {shouldShowSideButtons && (
                    geom.isWatch
                      ? (
                          <>
                            <span
                              className={cn('tx-device-mockup__watch-crown', geom.isCircular && 'is-circle-crown')}
                              aria-hidden="true"
                            />
                            <span className="tx-device-mockup__watch-side-btn" aria-hidden="true" />
                          </>
                        )
                      : resolvedDimensions.orientation === 'portrait'
                        ? (
                            <>
                              <span className="tx-device-mockup__side-btn tx-device-mockup__side-btn--action" aria-hidden="true" />
                              <span className="tx-device-mockup__side-btn tx-device-mockup__side-btn--vol-up" aria-hidden="true" />
                              <span className="tx-device-mockup__side-btn tx-device-mockup__side-btn--vol-down" aria-hidden="true" />
                              <span className="tx-device-mockup__side-btn tx-device-mockup__side-btn--power" aria-hidden="true" />
                            </>
                          )
                        : (
                            <>
                              <span className="tx-device-mockup__side-btn tx-device-mockup__side-btn--top-a" aria-hidden="true" />
                              <span className="tx-device-mockup__side-btn tx-device-mockup__side-btn--top-b" aria-hidden="true" />
                              <span className="tx-device-mockup__side-btn tx-device-mockup__side-btn--bottom-pwr" aria-hidden="true" />
                            </>
                          )
                  )}

                  {geom.effectiveShowShell && geom.isBrowser && (
                    <DeviceBrowserChrome
                      formFactor={resolvedPreset.formFactor}
                      url={browserUrl}
                      title={displayBrowserTitle}
                      dark={resolvedBrowserDark}
                      barLabel={resolvedLabels.browserBar}
                    >
                      {browserBar}
                    </DeviceBrowserChrome>
                  )}

                  <div
                    className={cn(
                      'tx-device-mockup__screen',
                      geom.isBrowser && !geom.isArcBrowser && geom.effectiveShowShell && 'is-browser-screen',
                      geom.isArcBrowser && geom.effectiveShowShell && 'is-arc-screen',
                      geom.isCircular && 'is-circular-screen',
                    )}
                    style={screenBoxStyle}
                    role="region"
                    aria-label={resolvedLabels.screen}
                  >
                    <div className="tx-device-mockup__content">
                      {src && (
                        <img
                          className={cn('tx-device-mockup__media', hasChildren && 'is-underlay')}
                          src={src}
                          alt={alt || title || resolvedPreset.name}
                          style={{ objectFit }}
                          draggable={false}
                        />
                      )}
                      {hasChildren
                        ? renderedChildren
                        : !src && (
                            <div className="tx-device-mockup__placeholder">
                              <span className="tx-device-mockup__placeholder-badge">{resolvedPreset.name}</span>
                              {!geom.isResponsiveFluid && (
                                <span className="tx-device-mockup__placeholder-dim">
                                  {resolvedDimensions.width}
                                  ×
                                  {resolvedDimensions.height}
                                </span>
                              )}
                            </div>
                          )}
                    </div>

                    {visual.screenGlare && <div className="tx-device-mockup__glare" aria-hidden="true" />}
                    {overlay && <div className="tx-device-mockup__overlay">{overlay}</div>}

                    <DeviceScreenChrome
                      category={resolvedPreset.category}
                      cutout={resolvedPreset.cutout}
                      width={resolvedDimensions.width}
                      innerRadius={geom.innerRadius}
                      statusBarHeight={statusBarHeight}
                      statusBarTime={statusBarTime}
                      darkScreen={resolvedStatusBarDark}
                      isWatch={geom.isWatch}
                      isCircular={geom.isCircular}
                      showLidNotch={shouldShowLidNotch}
                      showStatusBar={shouldShowStatusBar}
                      showPortraitCutout={shouldShowPortraitCutout}
                      showLandscapeCutout={shouldShowLandscapeCutout}
                      showHomeIndicator={shouldShowHomeIndicator}
                      statusBar={statusBar}
                    />
                  </div>

                  {geom.effectiveShowShell && geom.isImac && (
                    <div className="tx-device-mockup__imac-chin" aria-hidden="true" />
                  )}
                </div>
              </div>

              {geom.effectiveShowShell && geom.isLaptop && (
                <div className="tx-device-mockup__laptop-deck" aria-hidden="true">
                  <span className="tx-device-mockup__laptop-lip" />
                </div>
              )}

              {geom.effectiveShowShell && geom.isImac && (
                <div className="tx-device-mockup__imac-stand" aria-hidden="true">
                  <span className="tx-device-mockup__imac-neck" />
                  <span className="tx-device-mockup__imac-foot" />
                </div>
              )}

              {geom.effectiveShowShell && geom.isMonitor && (
                <div className="tx-device-mockup__monitor-stand" aria-hidden="true">
                  <span className="tx-device-mockup__monitor-neck" />
                  <span className="tx-device-mockup__monitor-foot" />
                </div>
              )}

              {geom.effectiveShowShell && geom.isWatch && (
                <span className="tx-device-mockup__watch-lug tx-device-mockup__watch-lug--bottom" aria-hidden="true" />
              )}

              {!is3dActive && visual.shadow === 'grounded' && !geom.isResponsiveFluid && (
                <span className="tx-device-mockup__contact-ellipse" aria-hidden="true" />
              )}
            </div>
          </div>
        </div>

        {hasCaption && (
          <figcaption className="tx-device-mockup__caption">
            {caption ?? <span className="tx-device-mockup__caption-title">{title}</span>}
          </figcaption>
        )}
      </div>

      {hasWatermark && (
        <div className="tx-device-mockup__watermark">
          {watermarkSlot ?? <span>{watermark}</span>}
        </div>
      )}
    </figure>
  )
})

TxDeviceMockup.displayName = 'TxDeviceMockup'
export const TuffDeviceMockup = TxDeviceMockup
export const DeviceMockup = TxDeviceMockup
export default TxDeviceMockup
