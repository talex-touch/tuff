import type { CSSProperties, ElementType, HTMLAttributes, MutableRefObject, ReactNode, RefObject } from 'react'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, PureComponent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { TxTextMorph } from '../pro-data/text-morph'

// The setup state has to be committed and read back before the browser paints,
// as Vue's post-`nextTick` read is. The server has no layout to read.
const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

export type TxTextTransformerMode = 'morph' | 'fade'

export interface TxTextTransformerRenderContext {
  text: string
}

export interface TxTextTransformerProps extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  text: string | number
  /**
   * Transition mode: `'morph'` (default) delegates plain non-wrapping text to `TxTextMorph`;
   * `'fade'`, `wrap`, and custom `renderText` use the blur crossfade path.
   */
  mode?: TxTextTransformerMode
  durationMs?: number
  blurPx?: number
  /** Root element. A component must forward its ref to a DOM element. */
  tag?: ElementType
  /** Soft-wrap long values instead of truncating them with an ellipsis. */
  wrap?: boolean
  /** Renders each layer's text (Vue scoped default slot `{ text }`). */
  renderText?: (context: TxTextTransformerRenderContext) => ReactNode
}

type FadePhase = 'idle' | 'setup' | 'animating'

interface FadeState {
  current: string
  prev: string | null
  prevColor: string | null
  phase: FadePhase
  seq: number
}

interface ColorProbeProps {
  text: string
  rootRef: RefObject<HTMLElement | null>
  colorRef: MutableRefObject<string | null>
}

/**
 * Reads the root's colour before React writes the update that changes the text, the
 * moment Vue's pre-flush watcher reads it. A host that recolours together with the
 * text would otherwise hand the outgoing layer the incoming colour. Renders nothing.
 */
class ColorProbe extends PureComponent<ColorProbeProps> {
  getSnapshotBeforeUpdate(prevProps: Readonly<ColorProbeProps>): string | null {
    if (prevProps.text === this.props.text)
      return null
    const root = this.props.rootRef.current
    if (root == null || typeof getComputedStyle === 'undefined')
      return null
    return getComputedStyle(root).color
  }

  componentDidUpdate(prevProps: Readonly<ColorProbeProps>, _prevState: unknown, snapshot: string | null): void {
    if (prevProps.text !== this.props.text)
      this.props.colorRef.current = snapshot
  }

  render(): null {
    return null
  }
}

export const TxTextTransformer = forwardRef<HTMLElement, TxTextTransformerProps>((
  {
    text,
    mode = 'morph',
    durationMs = 240,
    blurPx = 8,
    tag = 'span',
    wrap = false,
    renderText,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const textString = String(text)
  const usesMorph = mode === 'morph' && !renderText && !wrap

  const rootRef = useRef<HTMLElement | null>(null)
  const colorRef = useRef<string | null>(null)
  const setRootRef = useMemo(() => mergeRefs<HTMLElement>(ref, rootRef), [ref])

  const [fade, setFade] = useState<FadeState>(() => ({
    current: textString,
    prev: null,
    prevColor: null,
    phase: 'idle',
    seq: 0,
  }))

  useIsomorphicLayoutEffect(() => {
    const prevColor = colorRef.current
    setFade((state) => {
      if (usesMorph) {
        if (state.current === textString && state.phase === 'idle' && state.prev == null)
          return state
        return {
          current: textString,
          prev: null,
          prevColor: null,
          phase: 'idle',
          seq: state.seq,
        }
      }
      if (state.current === textString)
        return state
      return {
        current: textString,
        prev: state.current,
        prevColor,
        phase: 'setup',
        seq: state.seq + 1,
      }
    })
  }, [textString, usesMorph])

  useIsomorphicLayoutEffect(() => {
    if (fade.phase !== 'setup')
      return
    const seq = fade.seq

    // One rAF runs before that frame's style recalc, so without a forced read the setup
    // state and `is-animating` would be computed together and nothing would transition.
    void rootRef.current?.offsetWidth

    let rafId: number | null = null
    const startAnimating = () => {
      setFade(state => (state.seq === seq && state.phase === 'setup' ? { ...state, phase: 'animating' } : state))
    }

    if (typeof requestAnimationFrame === 'undefined') {
      startAnimating()
    }
    else {
      rafId = requestAnimationFrame(() => {
        rafId = null
        startAnimating()
      })
    }

    const timer = setTimeout(() => {
      // A frame that never ran (a hidden tab) must not flip the settled state back.
      if (rafId != null && typeof cancelAnimationFrame !== 'undefined')
        cancelAnimationFrame(rafId)
      rafId = null
      setFade(state => (state.seq === seq ? { ...state, prev: null, prevColor: null, phase: 'idle' } : state))
    }, durationMs + 34)

    return () => {
      clearTimeout(timer)
      if (rafId != null && typeof cancelAnimationFrame !== 'undefined')
        cancelAnimationFrame(rafId)
      rafId = null
    }
  }, [fade.seq])

  const showPrev = fade.phase !== 'idle'
  const rootStyle = {
    '--tx-tt-duration': `${durationMs}ms`,
    '--tx-tt-blur': `${blurPx}px`,
    ...style,
  } as CSSProperties

  const renderLayer = (value: string): ReactNode => (renderText ? renderText({ text: value }) : value)
  const RootTag = tag

  return (
    <>
      {!usesMorph && <ColorProbe text={textString} rootRef={rootRef} colorRef={colorRef} />}
      <RootTag
        ref={setRootRef}
        className={cn(
          'tx-text-transformer',
          {
            'is-animating': !usesMorph && fade.phase === 'animating',
            'has-prev': !usesMorph && showPrev,
            'is-wrap': wrap,
            'is-morph': usesMorph,
          },
          className,
        )}
        style={rootStyle}
        aria-live="polite"
        {...rest}
      >
        {usesMorph
          ? (
              <TxTextMorph
                className="tx-text-transformer__morph"
                text={text}
                durationMs={durationMs}
              />
            )
          : (
              <>
                <span className="tx-text-transformer__layer tx-text-transformer__layer--current">
                  {renderLayer(fade.current)}
                </span>

                {showPrev && fade.prev != null && (
                  <span
                    className="tx-text-transformer__layer tx-text-transformer__layer--prev"
                    style={fade.prevColor ? { color: fade.prevColor } : undefined}
                    aria-hidden="true"
                  >
                    {renderLayer(fade.prev)}
                  </span>
                )}
              </>
            )}
      </RootTag>
    </>
  )
})

TxTextTransformer.displayName = 'TxTextTransformer'
