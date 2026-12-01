// Adapted from Beautiful UI (https://www.beautifului.dev), © 2026 Shane Levine, MIT.
import type { CSSProperties, HTMLAttributes, ReactNode } from 'react'
import { hasDocument } from '@talex-touch/tuffex-core'
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useControllableState } from '../../hooks/useControllableState'
import { cn } from '../../utils/cn'
import { TxButton } from '../TxButton'

export type AgentScreenState = 'working' | 'loading'

export interface AgentScreenCursor {
  /** 0–100, left to right. */
  x: number
  /** 0–100, top to bottom. */
  y: number
  /** Optional label rendered beside the pointer. */
  label?: string
}

export interface TxAgentScreenProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  src?: string
  alt?: string
  label?: ReactNode
  state?: AgentScreenState
  cursor?: AgentScreenCursor
  ratio?: string
  ariaLabel?: string
  loadingLabel?: string
  expandable?: boolean
  teachable?: boolean
  teaching?: boolean
  defaultTeaching?: boolean
  expandLabel?: string
  closeLabel?: string
  teachLabel?: string
  stopTeachLabel?: string
  /** Custom live surface inside the frame (takes precedence over `src`). */
  children?: ReactNode
  /** Rendered above the frame content, inside the clip. */
  overlay?: ReactNode
  onTeachingChange?: (teaching: boolean) => void
  onExpand?: () => void
  onClose?: () => void
}

export type AgentScreenProps = TxAgentScreenProps

function CursorOverlay({ cursor, style }: { cursor: AgentScreenCursor, style: CSSProperties }) {
  return (
    <div className="tx-bui-agent-screen__cursor" style={style} aria-hidden="true">
      <svg viewBox="0 0 16 20" width="16" height="20">
        <path
          d="M1 1 L1 16.5 L5.1 12.7 L7.7 18.6 L10.4 17.4 L7.8 11.6 L13.2 11.2 Z"
          fill="#fff"
          stroke="#1f2124"
          strokeWidth="1.2"
          strokeLinejoin="round"
        />
      </svg>
      {cursor.label && <span className="tx-bui-agent-screen__cursor-label">{cursor.label}</span>}
    </div>
  )
}

export const TxAgentScreen = forwardRef<HTMLDivElement, TxAgentScreenProps>((
  {
    src = '',
    alt = '',
    label = '',
    state = 'working',
    cursor,
    ratio = '2964 / 1856',
    ariaLabel = 'Agent screen',
    loadingLabel = 'Waiting for the agent’s screen',
    expandable = false,
    teachable = false,
    teaching,
    defaultTeaching = false,
    expandLabel = 'Expand screen',
    closeLabel = 'Close',
    teachLabel = 'Teach a task',
    stopTeachLabel = 'Stop recording',
    children,
    overlay,
    onTeachingChange,
    onExpand,
    onClose,
    className,
    ...rest
  },
  ref,
) => {
  const loading = state === 'loading'
  const hasChildren = children !== undefined && children !== null && children !== false
  const showFrame = !loading && (hasChildren || Boolean(src))

  const frameStyle = useMemo<CSSProperties>(() => ({ aspectRatio: ratio }), [ratio])

  const cursorStyle = useMemo<CSSProperties | undefined>(() => {
    if (!cursor)
      return undefined
    const clamp = (value: number) => Math.min(100, Math.max(0, value))
    return {
      left: `${clamp(cursor.x)}%`,
      top: `${clamp(cursor.y)}%`,
    }
  }, [cursor])

  const [expanded, setExpanded] = useState(false)
  const expandTriggerRef = useRef<HTMLButtonElement | null>(null)

  const [isTeaching, setIsTeaching] = useControllableState<boolean>({
    value: teaching,
    defaultValue: defaultTeaching,
    onChange: onTeachingChange,
  })

  const closeExpanded = useCallback(() => {
    setExpanded((prev) => {
      if (!prev)
        return false
      onClose?.()
      return false
    })
    expandTriggerRef.current?.focus()
  }, [onClose])

  const openExpanded = useCallback(() => {
    if (!expandable || !showFrame || expanded)
      return
    setExpanded(true)
    onExpand?.()
  }, [expandable, showFrame, expanded, onExpand])

  useEffect(() => {
    if (!expanded || !hasDocument())
      return
    const onKeydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape')
        closeExpanded()
    }
    document.addEventListener('keydown', onKeydown)
    return () => document.removeEventListener('keydown', onKeydown)
  }, [expanded, closeExpanded])

  const modalAriaLabel = typeof label === 'string' && label ? label : ariaLabel
  const hasLabel = label !== '' && label !== undefined && label !== null && label !== false

  return (
    <div
      ref={ref}
      className={cn('tx-bui-agent-screen', className)}
      role="group"
      aria-label={ariaLabel}
      {...rest}
    >
      <div
        className={cn('tx-bui-agent-screen__frame', { 'is-expandable': expandable && showFrame })}
        style={frameStyle}
        onClick={expandable && showFrame ? openExpanded : undefined}
      >
        {showFrame
          ? (
              <>
                {hasChildren ? children : <img className="tx-bui-agent-screen__image" src={src} alt={alt} />}

                {cursor && cursorStyle && <CursorOverlay cursor={cursor} style={cursorStyle} />}

                {expandable && (
                  <button
                    ref={expandTriggerRef}
                    type="button"
                    className="tx-bui-agent-screen__expand-btn"
                    aria-label={expandLabel}
                    onClick={(event) => {
                      event.stopPropagation()
                      openExpanded()
                    }}
                  >
                    <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                    </svg>
                  </button>
                )}

                {overlay}
              </>
            )
          : (
              <div className="tx-bui-agent-screen__placeholder" role="status" aria-live="polite">
                <span className="tx-bui-agent-screen__sr">{loadingLabel}</span>
              </div>
            )}
      </div>

      {hasLabel && <div className="tx-bui-agent-screen__label">{label}</div>}

      {expanded && hasDocument() && createPortal(
        <div
          className="tx-bui-agent-screen__modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={modalAriaLabel}
          onClick={(event) => {
            if (event.target === event.currentTarget)
              closeExpanded()
          }}
        >
          <div className="tx-bui-agent-screen__modal">
            <div className="tx-bui-agent-screen__modal-bar">
              <span className="tx-bui-agent-screen__modal-title">{hasLabel ? label : ariaLabel}</span>
              <div className="tx-bui-agent-screen__modal-actions">
                {teachable && (
                  <TxButton
                    className={cn('tx-bui-agent-screen__teach-btn', { 'is-recording': isTeaching })}
                    size="sm"
                    variant={isTeaching ? 'danger' : 'secondary'}
                    plain={isTeaching}
                    round
                    aria-pressed={isTeaching}
                    onClick={() => setIsTeaching(!isTeaching)}
                  >
                    <span className="tx-bui-agent-screen__teach-dot" aria-hidden="true" />
                    <span>{isTeaching ? stopTeachLabel : teachLabel}</span>
                  </TxButton>
                )}
                <TxButton
                  className="tx-bui-agent-screen__close-btn"
                  size="sm"
                  variant="bare"
                  aria-label={closeLabel}
                  onClick={closeExpanded}
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                    <path d="M18 6L6 18M6 6l12 12" />
                  </svg>
                </TxButton>
              </div>
            </div>
            <div className="tx-bui-agent-screen__modal-frame" style={frameStyle}>
              {hasChildren ? children : <img className="tx-bui-agent-screen__image" src={src} alt={alt} />}
              {cursor && cursorStyle && <CursorOverlay cursor={cursor} style={cursorStyle} />}
              {overlay}
            </div>
          </div>
        </div>,
        document.body,
      )}
    </div>
  )
})

TxAgentScreen.displayName = 'TxAgentScreen'
