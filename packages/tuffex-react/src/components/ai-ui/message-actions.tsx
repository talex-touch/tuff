import type { HTMLAttributes, KeyboardEvent } from 'react'
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { cn, mergeRefs } from '../../utils/cn'
import { useMorphWindow } from './hooks'

export type TxMessageActionsSpeakState = 'idle' | 'loading' | 'speaking'

export interface TxMessageActionsProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onCopy'> {
  /** Enables the built-in copy button and is what it writes. */
  copyText?: string
  /** Shows the regenerate button. @default false */
  regenerable?: boolean
  /** Shows the read-aloud button; playback lives in the host. @default false */
  speakable?: boolean
  /** Host-owned playback state for the read-aloud button. @default 'idle' */
  speakState?: TxMessageActionsSpeakState
  /** Play the slow blur-fade entrance on mount. @default true */
  appear?: boolean
  copyLabel?: string
  copiedLabel?: string
  regenerateLabel?: string
  /** Accessible name for the toolbar grouping. @default 'Message actions' */
  label?: string
  speakLabel?: string
  stopSpeakLabel?: string
  onCopy?: (text: string) => void
  onRegenerate?: () => void
  onSpeak?: () => void
}

export const TxMessageActions = forwardRef<HTMLDivElement, TxMessageActionsProps>((
  {
    copyText,
    regenerable = false,
    speakable = false,
    speakState = 'idle',
    appear = true,
    copyLabel = 'Copy',
    copiedLabel = 'Copied',
    regenerateLabel = 'Regenerate',
    label = 'Message actions',
    speakLabel = 'Read aloud',
    stopSpeakLabel = 'Stop reading',
    onCopy,
    onRegenerate,
    onSpeak,
    onKeyDown,
    className,
    children,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const setRootRef = useMemo(() => mergeRefs<HTMLDivElement>(ref, rootRef), [ref])
  const activeIndexRef = useRef(0)

  const [copied, setCopied] = useState(false)
  const [regenerating, setRegenerating] = useState(false)
  const [regenerateSpinKey, setRegenerateSpinKey] = useState(0)

  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const regenerateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const controls = useCallback((): HTMLElement[] => {
    const root = rootRef.current
    if (!root)
      return []
    return Array.from(
      root.querySelectorAll<HTMLElement>('button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])'),
    )
  }, [])

  const syncTabStops = useCallback((): void => {
    const items = controls()
    if (!items.length)
      return
    const active = Math.min(activeIndexRef.current, items.length - 1)
    items.forEach((el, index) => {
      el.tabIndex = index === active ? 0 : -1
    })
  }, [controls])

  useEffect(() => {
    syncTabStops()
  })

  useEffect(() => {
    return () => {
      if (copiedTimerRef.current)
        clearTimeout(copiedTimerRef.current)
      if (regenerateTimerRef.current)
        clearTimeout(regenerateTimerRef.current)
    }
  }, [])

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    onKeyDown?.(event)
    const items = controls()
    if (!items.length)
      return

    const current = items.indexOf(document.activeElement as HTMLElement)
    if (current === -1)
      return

    let next = current
    switch (event.key) {
      case 'ArrowRight':
      case 'ArrowDown':
        next = (current + 1) % items.length
        break
      case 'ArrowLeft':
      case 'ArrowUp':
        next = (current - 1 + items.length) % items.length
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = items.length - 1
        break
      default:
        return
    }

    event.preventDefault()
    activeIndexRef.current = next
    items[next]?.focus()
    syncTabStops()
  }

  const copy = async (): Promise<void> => {
    if (!copyText || copied)
      return
    try {
      await navigator.clipboard?.writeText(copyText)
    }
    catch {
      // Clipboard may be denied; still notify host.
    }
    onCopy?.(copyText)
    setCopied(true)
    if (copiedTimerRef.current)
      clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null
      setCopied(false)
    }, 1200)
  }

  const triggerRegenerate = (): void => {
    onRegenerate?.()
    setRegenerateSpinKey(k => k + 1)
    setRegenerating(true)
    if (regenerateTimerRef.current)
      clearTimeout(regenerateTimerRef.current)
    regenerateTimerRef.current = setTimeout(() => {
      regenerateTimerRef.current = null
      setRegenerating(false)
    }, 520)
  }

  const morphing = useMorphWindow(`${copied}|${speakState}|${regenerating}`, 150)

  return (
    <div
      ref={setRootRef}
      className={cn('tx-message-actions', { 'has-appear': appear, 'is-morphing': morphing }, className)}
      role="toolbar"
      aria-label={label}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      {copyText !== undefined && (
        <button
          type="button"
          className={cn('tx-message-actions__btn', { 'is-copied': copied })}
          title={copied ? copiedLabel : copyLabel}
          aria-label={copied ? copiedLabel : copyLabel}
          onClick={() => { void copy() }}
        >
          {copied
            ? (
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="m4.5 12.5 5 5 10-11" />
                </svg>
              )
            : (
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="9" y="9" width="11" height="11" rx="2" />
                  <path d="M5 15V6a2 2 0 0 1 2-2h9" />
                </svg>
              )}
        </button>
      )}

      {speakable && (
        <button
          type="button"
          className={cn('tx-message-actions__btn', { 'is-speaking': speakState === 'speaking' })}
          title={speakState === 'speaking' ? stopSpeakLabel : speakLabel}
          aria-label={speakState === 'speaking' ? stopSpeakLabel : speakLabel}
          aria-pressed={speakState === 'speaking'}
          onClick={() => onSpeak?.()}
        >
          {speakState === 'loading'
            ? (
                <svg className="tx-message-actions__spin" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 12a9 9 0 1 1-9-9" />
                </svg>
              )
            : speakState === 'speaking'
              ? (
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" stroke="none">
                    <rect x="7" y="7" width="10" height="10" rx="1.5" />
                  </svg>
                )
              : (
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M11 5 6.5 8.5H3v7h3.5L11 19V5Z" />
                    <path d="M15.5 8.7a5 5 0 0 1 0 6.6M18.4 6a9 9 0 0 1 0 12" />
                  </svg>
                )}
        </button>
      )}

      {regenerable && (
        <button
          type="button"
          className={cn('tx-message-actions__btn', { 'is-regenerating': regenerating })}
          title={regenerateLabel}
          aria-label={regenerateLabel}
          onClick={triggerRegenerate}
        >
          <svg
            key={regenerateSpinKey}
            className={cn({ 'tx-message-actions__regen-spin': regenerating })}
            viewBox="0 0 24 24"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M20 11a8 8 0 1 0-2.3 6.3" />
            <path d="M20 5v6h-6" />
          </svg>
        </button>
      )}

      {children}
    </div>
  )
})

TxMessageActions.displayName = 'TxMessageActions'
