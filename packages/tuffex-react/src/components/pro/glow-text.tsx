import type { CSSProperties, ElementType, HTMLAttributes } from 'react'
import { hasWindow } from '@talex-touch/tuffex-core'
import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'

export type TxGlowTextMode = 'classic' | 'adaptive' | 'text-clip'

export interface TxGlowTextProps extends Omit<HTMLAttributes<HTMLElement>, 'color'> {
  /** Root element. */
  tag?: ElementType
  /** `false` hides the sweep. */
  active?: boolean
  /** Length of one pass, including the pause before the next. */
  durationMs?: number
  delayMs?: number
  /** Tilt of the band away from vertical, in degrees. */
  angle?: number
  /** Band width as a share (percent) of the element's width. */
  bandSize?: number
  /** Colour of the band. */
  color?: string
  opacity?: number
  /** `mix-blend-mode` of the band; `adaptive` picks one when unset. */
  blendMode?: string
  /**
   * - `classic` — a band swept over the whole element.
   * - `adaptive` — the same band, blended to brighten whatever is underneath.
   * - `text-clip` — the band is clipped to the glyphs, so only the text shines.
   */
  mode?: TxGlowTextMode
  /** `backdrop-filter` under the band; `adaptive` picks one when unset. */
  backdrop?: string
  /** Corner radius of the clipped sweep area, in px. */
  radius?: number
  /** `false` plays the sweep once. */
  repeat?: boolean
}

const TEXT_NODE = 3
const ELEMENT_NODE = 1

// Before paint on the client, as the Vue component's `onMounted` does; the no-op `useEffect` on
// the server, so React 18 does not warn about a layout effect during SSR.
const useIsomorphicLayoutEffect = hasWindow() ? useLayoutEffect : useEffect

/** The text the content renders, skipping the sweep layers this component adds itself. */
function collectSlotText(node: Node): string {
  if (node.nodeType === TEXT_NODE)
    return node.textContent ?? ''

  if (node.nodeType !== ELEMENT_NODE)
    return ''

  const element = node as HTMLElement
  if (
    element.classList.contains('tx-glow-text__clip-shine')
    || element.classList.contains('tx-glow-text__shine')
  ) {
    return ''
  }

  return Array.from(element.childNodes).map(collectSlotText).join('')
}

/** A band of light that sweeps across its content: a card, a label, or just the glyphs of a text. */
export const TxGlowText = forwardRef<HTMLElement, TxGlowTextProps>((
  {
    tag: Tag = 'span',
    active = true,
    durationMs = 2000,
    delayMs = 0,
    angle = 20,
    bandSize = 38,
    color = 'rgba(255, 255, 255, 0.9)',
    opacity = 0.75,
    blendMode,
    mode = 'adaptive',
    backdrop,
    radius = 10,
    repeat = true,
    className,
    style,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs(ref, rootRef), [ref])
  const [maskText, setMaskText] = useState('')
  // The text last handed to `setMaskText`. Writing the copy is itself a mutation the observer sees;
  // skipping an unchanged text keeps that echo from scheduling an empty render, the way a Vue ref
  // ignores an identical assignment.
  const maskTextRef = useRef('')

  // `text-clip` paints the band through a copy of the text. The copy follows the content through a
  // MutationObserver, which also sees changes made below this component, not only new children.
  useIsomorphicLayoutEffect(() => {
    const update = (next: string) => {
      if (next === maskTextRef.current)
        return
      maskTextRef.current = next
      setMaskText(next)
    }

    if (mode !== 'text-clip') {
      update('')
      return
    }

    const element = rootRef.current
    if (!element)
      return

    const sync = () => update(Array.from(element.childNodes).map(collectSlotText).join('').trim())
    sync()
    if (typeof MutationObserver === 'undefined')
      return

    const observer = new MutationObserver(sync)
    observer.observe(element, { childList: true, subtree: true, characterData: true })
    return () => observer.disconnect()
  }, [mode, Tag])

  const vars: Record<string, string> = {
    '--tx-glow-duration': `${durationMs}ms`,
    '--tx-glow-delay': `${delayMs}ms`,
    '--tx-glow-angle': `${angle}deg`,
    '--tx-glow-band': `${bandSize}%`,
    '--tx-glow-color': color,
    '--tx-glow-opacity': String(opacity),
    '--tx-glow-radius': `${radius}px`,
  }
  if (blendMode)
    vars['--tx-glow-blend-mode'] = blendMode
  if (backdrop)
    vars['--tx-glow-backdrop'] = backdrop

  return (
    <Tag
      ref={setRootRef}
      {...rest}
      className={cn(
        'tx-glow-text',
        {
          'is-inactive': !active,
          'is-once': !repeat,
          'is-adaptive': mode === 'adaptive',
          'is-text-clip': mode === 'text-clip',
          'has-custom-blend': Boolean(blendMode),
          'has-custom-backdrop': Boolean(backdrop),
        },
        className,
      )}
      style={{ ...vars, ...style } as CSSProperties}
    >
      {children}
      {mode === 'text-clip' && maskText
        ? (
            <span className="tx-glow-text__clip-shine" aria-hidden="true">
              {maskText}
            </span>
          )
        : null}
      <span className="tx-glow-text__shine" aria-hidden="true" />
    </Tag>
  )
})
TxGlowText.displayName = 'TxGlowText'
