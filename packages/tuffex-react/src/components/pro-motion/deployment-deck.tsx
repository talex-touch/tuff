import type { CSSProperties, HTMLAttributes } from 'react'
import type {
  DeploymentDeckProps as DeploymentDeckBaseProps,
  DeploymentDeckSelectPayload,
  DeploymentDeckStage,
  DeploymentDeckStageStatus,
  DeploymentDeckTheme,
  DeploymentDeckTone,
} from './deployment-deck/types'
import { hasDocument, hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { useReducedMotion } from '../pro-fx/shared/motion'
import { formatStageDuration, renderDeploymentMatrix, resolveStageTone } from './deployment-deck/matrix'

export type TxDeploymentDeckStage = DeploymentDeckStage
export type TxDeploymentDeckStageStatus = DeploymentDeckStageStatus
export type TxDeploymentDeckTone = DeploymentDeckTone
export type TxDeploymentDeckTheme = DeploymentDeckTheme
export type TxDeploymentDeckSelectPayload = DeploymentDeckSelectPayload

export interface TxDeploymentDeckProps
  extends DeploymentDeckBaseProps,
  Omit<HTMLAttributes<HTMLElement>, 'onSelect'> {
  onActiveIndexChange?: (index: number) => void
  onSelect?: (payload: DeploymentDeckSelectPayload) => void
  actions?: React.ReactNode
}

function detectDarkSurface(theme: DeploymentDeckTheme): boolean {
  if (theme === 'dark')
    return true
  if (theme === 'light')
    return false
  if (!hasDocument())
    return true
  const root = document.documentElement
  if (root.classList.contains('dark') || root.getAttribute('data-theme') === 'dark')
    return true
  if (root.classList.contains('light') || root.getAttribute('data-theme') === 'light')
    return false
  return hasWindow() && window.matchMedia?.('(prefers-color-scheme: dark)').matches
}

export const TxDeploymentDeck = forwardRef<HTMLElement, TxDeploymentDeckProps>((
  {
    stages = [],
    activeIndex,
    maxVisibleStack = 4,
    stackOffset = 34,
    matrixRows = 8,
    matrixHeight = 62,
    showMatrix = true,
    interactive = true,
    theme = 'auto',
    paused = false,
    ariaLabel = 'Deployment stages',
    onActiveIndexChange,
    onSelect,
    actions,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs(ref, rootRef), [ref])

  const isReducedMotion = useReducedMotion()
  const [inspectedIndex, setInspectedIndex] = useState<number | null>(null)
  const [isDark, setIsDark] = useState(() => detectDarkSurface(theme))
  const [isVisible, setIsVisible] = useState(true)
  const [isHidden, setIsHidden] = useState(() => (hasDocument() ? Boolean(document.hidden) : false))
  const [isFocused, setIsFocused] = useState(() => (hasDocument() && typeof document.hasFocus === 'function' ? document.hasFocus() : true))

  const autoIndex = useMemo(() => {
    if (!stages.length)
      return 0
    const runningIdx = stages.findIndex(s => s.status === 'running')
    if (runningIdx !== -1)
      return runningIdx
    const errorIdx = stages.findIndex(s => s.status === 'error')
    if (errorIdx !== -1)
      return errorIdx
    for (let i = stages.length - 1; i >= 0; i--) {
      if (stages[i]?.status === 'success')
        return i
    }
    return 0
  }, [stages])

  useEffect(() => {
    if (activeIndex === undefined)
      setInspectedIndex(null)
  }, [autoIndex, activeIndex])

  const resolvedActiveIndex = useMemo(() => {
    if (!stages.length)
      return 0
    if (activeIndex !== undefined)
      return Math.max(0, Math.min(stages.length - 1, activeIndex))
    if (inspectedIndex !== null)
      return Math.max(0, Math.min(stages.length - 1, inspectedIndex))
    return autoIndex
  }, [stages.length, activeIndex, inspectedIndex, autoIndex])

  const visibleCards = useMemo(() => {
    if (!stages.length)
      return []
    const cap = Math.max(0, Math.min(8, Math.round(maxVisibleStack)))
    const startIdx = Math.max(0, resolvedActiveIndex - cap)
    return stages.slice(startIdx, resolvedActiveIndex + 1).map((stage, offset) => {
      const index = startIdx + offset
      const depth = resolvedActiveIndex - index
      return {
        stage,
        index,
        depth,
        isFront: index === resolvedActiveIndex,
        tone: resolveStageTone(stage.status, stage.tone),
        durationText: formatStageDuration(stage.duration),
      }
    })
  }, [stages, resolvedActiveIndex, maxVisibleStack])

  const frontCard = visibleCards.length ? visibleCards[visibleCards.length - 1]! : null
  const stackCount = Math.max(0, visibleCards.length - 1)
  const stackPad = `${stackCount * Math.max(18, stackOffset)}px`
  const isPaused = paused || !showMatrix || !isVisible || isHidden || !isFocused || isReducedMotion

  useEffect(() => {
    setIsDark(detectDarkSurface(theme))
  }, [theme])

  useEffect(() => {
    if (!hasWindow() || !hasDocument())
      return
    const onVis = () => setIsHidden(Boolean(document.hidden))
    const onFocus = () => setIsFocused(true)
    const onBlur = () => setIsFocused(false)
    document.addEventListener('visibilitychange', onVis)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)

    let io: IntersectionObserver | null = null
    if (typeof IntersectionObserver !== 'undefined' && rootRef.current) {
      io = new IntersectionObserver((entries) => {
        for (const entry of entries) setIsVisible(entry.isIntersecting)
      }, { rootMargin: '160px' })
      io.observe(rootRef.current)
    }

    let mo: MutationObserver | null = null
    if (typeof MutationObserver !== 'undefined' && document.documentElement) {
      mo = new MutationObserver(() => setIsDark(detectDarkSurface(theme)))
      mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] })
    }

    return () => {
      document.removeEventListener('visibilitychange', onVis)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      io?.disconnect()
      mo?.disconnect()
    }
  }, [theme])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !frontCard || !showMatrix)
      return

    let rafId = 0
    let lastTs = 0
    let elapsed = 0
    const FRAME_INTERVAL = 1000 / 30 - 2

    const draw = () => {
      const ctx = canvas.getContext('2d')
      if (!ctx)
        return
      const rect = canvas.getBoundingClientRect()
      const cssW = Math.max(1, Math.round(rect.width || canvas.clientWidth || 320))
      const cssH = Math.max(1, Math.round(rect.height || matrixHeight))
      const dpr = hasWindow() ? Math.min(2, window.devicePixelRatio || 1) : 1
      if (canvas.width !== Math.round(cssW * dpr) || canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr)
        canvas.height = Math.round(cssH * dpr)
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      renderDeploymentMatrix(ctx, cssW, cssH, {
        status: frontCard.stage.status,
        tone: frontCard.tone,
        accent: frontCard.stage.accent,
        progress: frontCard.stage.progress,
        rows: matrixRows,
        timeSec: elapsed,
        isDark,
        reducedMotion: isReducedMotion,
      })
    }

    draw()
    const shouldRun = !isPaused && (frontCard.stage.status === 'running' || frontCard.stage.status === 'error')
    if (!shouldRun || typeof requestAnimationFrame === 'undefined')
      return

    const tick = (ts: number) => {
      if (lastTs === 0 || ts - lastTs >= FRAME_INTERVAL) {
        const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0
        lastTs = ts
        elapsed += dt
        draw()
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => {
      if (rafId)
        cancelAnimationFrame(rafId)
    }
  }, [frontCard, showMatrix, matrixRows, matrixHeight, isDark, isReducedMotion, isPaused])

  const liveAnnouncement = frontCard
    ? `${frontCard.stage.title}: ${frontCard.stage.status}${frontCard.stage.log ? ` — ${frontCard.stage.log}` : ''}`
    : ''

  return (
    <section
      {...rest}
      ref={setRootRef}
      className={cn('tx-deployment-deck', `is-theme-${theme}`, isPaused && 'is-paused', className)}
      aria-label={ariaLabel}
      style={{ ...style, '--tx-dd-stack-pad': stackPad } as CSSProperties}
    >
      <span className="tx-deployment-deck__sr" role="status" aria-live="polite">
        {liveAnnouncement}
      </span>

      <div className="tx-deployment-deck__stage">
        {visibleCards.map((item) => {
          const step = Math.max(18, stackOffset)
          const translateY = item.isFront ? 0 : Math.max(0, stackCount - item.depth) * step
          const cardStyle: CSSProperties = {
            '--tx-dd-depth': String(item.depth),
            '--tx-dd-y': `${translateY}px`,
            '--tx-dd-scale': String(Math.max(0.84, 1 - item.depth * 0.042)),
            '--tx-dd-opacity': String(item.isFront ? 1 : Math.max(0.56, 1 - item.depth * 0.12)),
            'zIndex': 20 - item.depth,
          } as CSSProperties

          return (
            <article
              key={item.stage.id}
              className={cn(
                'tx-deployment-deck__card',
                item.isFront ? 'is-front' : 'is-stacked',
                `is-status-${item.stage.status}`,
                `is-tone-${item.tone}`,
              )}
              data-stage-id={item.stage.id}
              data-stage-status={item.stage.status}
              style={cardStyle}
            >
              {!item.isFront && interactive
                ? (
                    <button
                      type="button"
                      className="tx-deployment-deck__header tx-deployment-deck__header--btn"
                      aria-label={`${item.stage.title} (${item.stage.status})`}
                      onClick={() => {
                        if (activeIndex === undefined)
                          setInspectedIndex(item.index === autoIndex ? null : item.index)
                        onActiveIndexChange?.(item.index)
                        onSelect?.({ stage: item.stage, index: item.index })
                      }}
                    >
                      <span className="tx-deployment-deck__title-group">
                        <span className="tx-deployment-deck__dot" aria-hidden="true" />
                        <span className="tx-deployment-deck__title">{item.stage.title}</span>
                      </span>
                      {item.durationText && <span className="tx-deployment-deck__duration">{item.durationText}</span>}
                    </button>
                  )
                : (
                    <div className="tx-deployment-deck__header">
                      <span className="tx-deployment-deck__title-group">
                        <span className={cn('tx-deployment-deck__indicator', `is-${item.stage.status}`)} aria-hidden="true" />
                        <span className="tx-deployment-deck__title">{item.stage.title}</span>
                      </span>
                      <span className="tx-deployment-deck__meta">
                        {item.durationText && <span className="tx-deployment-deck__duration">{item.durationText}</span>}
                      </span>
                    </div>
                  )}

              {item.isFront && (
                <>
                  {showMatrix && (
                    <div className="tx-deployment-deck__matrix-shell" style={{ height: `${matrixHeight}px` }}>
                      <canvas ref={canvasRef} className="tx-deployment-deck__matrix" aria-hidden="true" />
                    </div>
                  )}
                  {(item.stage.log || item.stage.timestamp) && (
                    <div className="tx-deployment-deck__footer">
                      {item.stage.timestamp && <span className="tx-deployment-deck__ts">{item.stage.timestamp}</span>}
                      {item.stage.log && <span className="tx-deployment-deck__log">{item.stage.log}</span>}
                    </div>
                  )}
                </>
              )}
            </article>
          )
        })}
      </div>

      {actions && <div className="tx-deployment-deck__actions">{actions}</div>}
    </section>
  )
})

TxDeploymentDeck.displayName = 'TxDeploymentDeck'
export default TxDeploymentDeck
