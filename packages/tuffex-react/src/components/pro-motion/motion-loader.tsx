import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import type { LoaderNode, LoaderText } from './motion-loader/scene-types'
import type {
  MotionLoaderProps as MotionLoaderBaseProps,
  MotionLoaderLabels,
  MotionLoaderSize,
  MotionLoaderSource,
  MotionLoaderVariant,
} from './motion-loader/types'
import { createElement, forwardRef, useEffect, useId, useMemo, useRef } from 'react'
import { cn } from '../../utils/cn'
import { TxSkeleton } from '../TxSkeleton'
import { useMotionActivity } from './_shared'
import { loaderEasing, loaderStaticStyle, loaderTracks } from './motion-loader/motion'
import { getLoaderScene, MOTION_LOADER_SOURCES } from './motion-loader/scenes'
import { MOTION_LOADER_VARIANTS } from './motion-loader/types'

export { MOTION_LOADER_SOURCES, MOTION_LOADER_VARIANTS }
export type { MotionLoaderLabels, MotionLoaderSize, MotionLoaderSource, MotionLoaderVariant }

export interface TxMotionLoaderProps
  extends MotionLoaderBaseProps,
  Omit<HTMLAttributes<HTMLDivElement>, 'children'> {}

export type MotionLoaderProps = TxMotionLoaderProps

interface LoaderSceneProps {
  scene: LoaderNode
  active: boolean
  speed: number
  labels: Required<MotionLoaderLabels>
  instanceId: string
}

function LoaderScene({ scene, active, speed, labels, instanceId }: LoaderSceneProps) {
  const elementsRef = useRef<Map<string, { element: Element, node: LoaderNode }>>(new Map())
  const animationsRef = useRef<Animation[]>([])

  useEffect(() => {
    for (const anim of animationsRef.current)
      anim.cancel()
    animationsRef.current = []

    if (!active)
      return

    const started: Animation[] = []
    for (const { element, node } of elementsRef.current.values()) {
      if (typeof element.animate !== 'function')
        continue
      for (const track of loaderTracks(node)) {
        const easing = loaderEasing(track.timing)
        const frames = track.frames.map(frame => ({
          ...frame,
          ...(easing !== 'linear' ? { easing } : {}),
        }))
        const animation = element.animate(frames, {
          duration: (track.timing.duration ?? 0.3) * 1000,
          delay: (track.timing.delay ?? 0) * 1000,
          iterations: Number.POSITIVE_INFINITY,
          easing: 'linear',
          fill: 'both',
        })
        animation.playbackRate = speed
        started.push(animation)
      }
    }
    animationsRef.current = started

    return () => {
      for (const anim of started)
        anim.cancel()
      animationsRef.current = []
    }
  }, [scene, active, speed, labels, instanceId])

  function renderChild(child: LoaderNode | LoaderText | string, path: string): ReactNode {
    if (typeof child === 'string')
      return child
    if ('label' in child) {
      return (
        <span key={path} className="tx-motion-loader__morph-text">
          {labels[child.label]}
        </span>
      )
    }
    return renderNode(child, path)
  }

  function renderNode(node: LoaderNode, path: string): ReactNode {
    if (node.tag === 'skeleton') {
      const skeletonAttrs = node.attrs ?? {}
      const variant = skeletonAttrs.variant === 'circle' || skeletonAttrs.variant === 'rect' || skeletonAttrs.variant === 'text'
        ? skeletonAttrs.variant
        : 'rect'
      return (
        <TxSkeleton
          key={path}
          loading
          variant={variant}
          width={skeletonAttrs.width}
          height={skeletonAttrs.height}
          radius={skeletonAttrs.radius}
        />
      )
    }

    const attrs: Record<string, unknown> = { ...(node.attrs ?? {}) }
    if (typeof attrs.id === 'string')
      attrs.id = `${instanceId}-${attrs.id}`

    const style = { ...loaderStaticStyle(node) } as CSSProperties
    if (typeof style.filter === 'string')
      style.filter = style.filter.replace(/url\(#([^)]+)\)/g, `url(#${instanceId}-$1)`)

    let children: ReactNode[]
    if (node.characters) {
      const template = node.children?.[0]
      const text = labels[node.characters] + (node.characterSuffix ?? '')
      children = template && typeof template === 'object' && 'tag' in template
        ? Array.from(text, (character, index) => renderNode({
            ...template,
            children: [character === ' ' ? '\u00A0' : character],
            motion: template.motion
              ? {
                  ...template.motion,
                  timing: {
                    ...template.motion.timing,
                    delay: index * (node.characterDelay ?? 0),
                  },
                }
              : undefined,
          }, `${path}-${index}`))
        : []
    }
    else {
      children = (node.children ?? []).map((child, index) => renderChild(child, `${path}-${index}`))
    }

    const refCallback = node.motion
      ? (element: Element | null) => {
          if (element)
            elementsRef.current.set(path, { element, node })
          else
            elementsRef.current.delete(path)
        }
      : undefined

    return createElement(
      node.tag,
      {
        ...attrs,
        key: path,
        style,
        ref: refCallback,
      },
      children.length > 0 ? children : undefined,
    )
  }

  return (
    <div
      className="tx-motion-loader__scene"
      style={{ zoom: scene.zoom ?? 1 } as CSSProperties}
    >
      {renderNode(scene, '0')}
    </div>
  )
}

export const TxMotionLoader = forwardRef<HTMLDivElement, TxMotionLoaderProps>((
  {
    variant = 'classic-spinner',
    playing = true,
    size = 'md',
    speed = 1,
    label,
    labels,
    showLabel = true,
    className,
    style,
    ...rest
  },
  forwardedRef,
) => {
  const internalRef = useRef<HTMLDivElement | null>(null)
  const rawId = useId()
  const instanceId = `tx-motion-loader-${rawId.replace(/[^\w-]/g, '-')}`
  const { active } = useMotionActivity(internalRef, playing)
  const scene = useMemo(() => getLoaderScene(variant), [variant])
  const playbackSpeed = Number.isFinite(speed) && speed > 0 ? speed : 1

  const copy = useMemo<Required<MotionLoaderLabels>>(() => ({
    loading: labels?.loading ?? 'Loading',
    thinking: labels?.thinking ?? 'Thinking',
    waiting: labels?.waiting ?? 'Wait',
    unlock: labels?.unlock ?? 'Slide to unlock',
    terminal: labels?.terminal ?? 'loading...',
    paused: labels?.paused ?? 'Paused',
  }), [labels])

  const statusLabel = label ?? copy.loading

  const setRefs = (el: HTMLDivElement | null) => {
    internalRef.current = el
    if (typeof forwardedRef === 'function')
      forwardedRef(el)
    else if (forwardedRef)
      forwardedRef.current = el
  }

  return (
    <div
      ref={setRefs}
      className={cn('tx-motion-loader', `tx-motion-loader--${size}`, className)}
      style={style}
      data-variant={variant}
      data-playing={String(active)}
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={statusLabel}
      {...rest}
    >
      <div className="tx-motion-loader__stage" aria-hidden="true">
        <LoaderScene
          key={variant}
          scene={scene}
          active={active}
          speed={playbackSpeed}
          labels={copy}
          instanceId={instanceId}
        />
      </div>
      <span className={cn('tx-motion-loader__label', !showLabel && 'tx-motion-loader__label--hidden')}>
        {playing ? statusLabel : `${statusLabel} · ${copy.paused}`}
      </span>
    </div>
  )
})

TxMotionLoader.displayName = 'TxMotionLoader'
export const MotionLoader = TxMotionLoader
export default TxMotionLoader
