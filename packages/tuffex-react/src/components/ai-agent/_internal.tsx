import type { ReactNode } from 'react'
import type { StreamModel, TxStreamInline } from '../stream-pacer'
import type { AiAttachment, AiSourceItem } from './ai-elements'
import { hasDocument, hasNavigator, hasWindow } from '@talex-touch/tuffex-core'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { cn } from '../../utils/cn'

export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => {
    if (!hasWindow() || typeof window.matchMedia !== 'function')
      return false
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  })

  useEffect(() => {
    if (!hasWindow() || typeof window.matchMedia !== 'function')
      return
    const mql = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReduced(mql.matches)
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches)
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', onChange)
      return () => mql.removeEventListener('change', onChange)
    }
    mql.addListener(onChange)
    return () => mql.removeListener(onChange)
  }, [])

  return reduced
}

function readDocumentTheme(): 'light' | 'dark' {
  if (!hasDocument())
    return 'light'
  const root = document.documentElement
  const body = document.body
  const dataTheme = root.getAttribute('data-theme') || body?.getAttribute('data-theme')
  if (dataTheme === 'dark')
    return 'dark'
  if (dataTheme === 'light')
    return 'light'
  if (root.classList.contains('dark') || body?.classList.contains('dark'))
    return 'dark'
  return 'light'
}

export function useAutoTheme(theme: 'light' | 'dark' | 'auto' = 'auto'): 'light' | 'dark' {
  const [autoTheme, setAutoTheme] = useState<'light' | 'dark'>(() => readDocumentTheme())

  useEffect(() => {
    if (theme !== 'auto' || !hasDocument() || typeof MutationObserver === 'undefined')
      return
    setAutoTheme(readDocumentTheme())
    const observer = new MutationObserver(() => {
      setAutoTheme(readDocumentTheme())
    })
    const init: MutationObserverInit = { attributes: true, attributeFilter: ['class', 'data-theme'] }
    observer.observe(document.documentElement, init)
    if (document.body)
      observer.observe(document.body, init)
    return () => observer.disconnect()
  }, [theme])

  return theme === 'auto' ? autoTheme : theme === 'dark' ? 'dark' : 'light'
}

/**
 * Keeps a `.is-morphing` class on only while a state value is transitioning,
 * so hover colour changes stay instant while state transitions can ease.
 */
export function useMorphWindow<T>(source: T, durationMs: number): boolean {
  const [morphing, setMorphing] = useState(false)
  const prevRef = useRef<T>(source)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (Object.is(prevRef.current, source))
      return
    prevRef.current = source
    if (!hasWindow() || durationMs <= 0)
      return
    setMorphing(true)
    if (timerRef.current !== null)
      clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => {
      timerRef.current = null
      setMorphing(false)
    }, durationMs)
  }, [source, durationMs])

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current)
        timerRef.current = null
      }
    }
  }, [])

  return morphing
}

/**
 * The first `count` units of a StreamModel as inlines that rebuild into
 * exactly those units, whitespace included.
 */
export function sliceStreamContent(model: StreamModel, count: number): TxStreamInline[] {
  const out: TxStreamInline[] = []
  let current: Extract<TxStreamInline, { type: 'text' }> | null = null
  let currentRun = -1
  const end = Math.min(Math.max(0, Math.floor(count)), model.units.length)

  for (let index = 0; index < end; index++) {
    const unit = model.units[index]!
    if (unit.kind === 'atom') {
      out.push(unit.atom!)
      current = null
      currentRun = -1
      if (unit.ws) {
        const next = model.units[index + 1]
        const run = next?.kind === 'word' ? model.runs[next.run] : undefined
        out.push({
          type: 'text',
          text: unit.ws,
          ...(run?.marks.length ? { marks: run.marks } : {}),
          ...(run?.href ? { href: run.href } : {}),
        })
      }
      continue
    }
    if (!current || currentRun !== unit.run) {
      const run = model.runs[unit.run]!
      current = {
        type: 'text',
        text: '',
        ...(run.marks.length ? { marks: run.marks } : {}),
        ...(run.href ? { href: run.href } : {}),
      }
      currentRun = unit.run
      out.push(current)
    }
    current.text += unit.text + unit.ws
  }

  return out
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (hasNavigator() && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text)
      return true
    }
  }
  catch {
    // Fall through to execCommand fallback below.
  }

  if (!hasDocument())
    return false

  try {
    const textarea = document.createElement('textarea')
    textarea.value = text
    textarea.setAttribute('readonly', '')
    textarea.style.position = 'fixed'
    textarea.style.opacity = '0'
    textarea.style.pointerEvents = 'none'
    document.body.appendChild(textarea)
    textarea.select()
    const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false
    textarea.remove()
    return ok
  }
  catch {
    return false
  }
}

export interface InternalCopyButtonProps {
  text: string
  copyLabel?: string
  copiedLabel?: string
  failedLabel?: string
  className?: string
  onCopy?: (text: string) => void
}

export function InternalCopyButton({
  text,
  copyLabel = 'Copy',
  copiedLabel = 'Copied',
  failedLabel = 'Failed',
  className,
  onCopy,
}: InternalCopyButtonProps) {
  const [status, setStatus] = useState<'idle' | 'copied' | 'failed'>('idle')
  const morphing = useMorphWindow(status, 180)
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (resetTimerRef.current !== null)
        clearTimeout(resetTimerRef.current)
    }
  }, [])

  const handleClick = useCallback(async () => {
    const ok = await copyTextToClipboard(text)
    if (resetTimerRef.current !== null)
      clearTimeout(resetTimerRef.current)
    if (ok) {
      setStatus('copied')
      onCopy?.(text)
    }
    else {
      setStatus('failed')
    }
    if (hasWindow()) {
      resetTimerRef.current = setTimeout(() => {
        resetTimerRef.current = null
        setStatus('idle')
      }, 1600)
    }
  }, [text, onCopy])

  const label = status === 'copied' ? copiedLabel : status === 'failed' ? failedLabel : copyLabel

  return (
    <button
      type="button"
      className={cn(
        'tx-copy-button',
        {
          'is-copied': status === 'copied',
          'is-failed': status === 'failed',
          'is-morphing': morphing,
        },
        className,
      )}
      aria-label={label}
      onClick={() => void handleClick()}
    >
      <span className="tx-copy-button__icon" aria-hidden="true">
        {status === 'copied'
          ? (
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M4 12l5 5L20 6" />
              </svg>
            )
          : (
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="9" width="13" height="13" rx="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
            )}
      </span>
      <span className="tx-copy-button__label">{label}</span>
      <span className="tx-ai-agent-sr" role="status" aria-live="polite">
        {status !== 'idle' ? label : ''}
      </span>
    </button>
  )
}

export function InternalReasoningDisclosure({
  text,
  streaming = false,
  durationMs,
}: {
  text: string
  streaming?: boolean
  durationMs?: number
}) {
  const [userOverride, setUserOverride] = useState<boolean | null>(null)
  const bodyId = useId()
  const open = userOverride ?? streaming
  const seconds = typeof durationMs === 'number' && durationMs > 0
    ? `${(durationMs / 1000).toFixed(durationMs < 10_000 ? 1 : 0)}s`
    : ''
  const title = streaming ? 'Thinking…' : seconds ? `Thought for ${seconds}` : 'Thought'

  return (
    <div className={cn('tx-ai-agent-reasoning', { 'is-streaming': streaming, 'is-open': open })}>
      <button
        type="button"
        className="tx-ai-agent-reasoning__trigger"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setUserOverride(!open)}
      >
        <span className="tx-ai-agent-reasoning__label">{title}</span>
        <svg
          className={cn('tx-ai-agent-reasoning__chevron', { 'is-open': open })}
          viewBox="0 0 24 24"
          width="12"
          height="12"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      <div id={bodyId} className={cn('tx-ai-agent-reasoning__collapse', { 'is-open': open })} inert={open ? undefined : true}>
        <div className="tx-ai-agent-reasoning__body">
          <p className="tx-ai-agent-reasoning__text">{text}</p>
        </div>
      </div>
    </div>
  )
}

export function InternalAttachmentTray({ attachments }: { attachments: AiAttachment[] }) {
  if (!attachments.length)
    return null

  return (
    <div className="tx-ai-agent-attachments" role="list">
      {attachments.map(item => (
        <div key={item.id} className={cn('tx-ai-agent-attachments__item', { 'is-uploading': item.uploading })} role="listitem">
          {item.kind === 'image'
            ? (
                <img className="tx-ai-agent-attachments__thumb" src={item.url} alt={item.name ?? ''} loading="lazy" />
              )
            : (
                <span className="tx-ai-agent-attachments__file-badge" aria-hidden="true">FILE</span>
              )}
          <span className="tx-ai-agent-attachments__name">{item.name ?? item.id}</span>
        </div>
      ))}
    </div>
  )
}

export function InternalSources({
  sources,
  onOpen,
}: {
  sources: AiSourceItem[]
  onOpen?: (source: AiSourceItem) => void
}) {
  if (!sources.length)
    return null

  return (
    <div className="tx-ai-agent-sources" role="list" aria-label="Sources">
      {sources.map((source, index) => (
        <button
          key={source.id}
          type="button"
          className="tx-ai-agent-sources__chip"
          role="listitem"
          onClick={() => onOpen?.(source)}
        >
          <span className="tx-ai-agent-sources__index">{index + 1}</span>
          <span className="tx-ai-agent-sources__title">{source.title || source.url}</span>
        </button>
      ))}
    </div>
  )
}

export function InternalMessageActions({
  copyText,
  regenerable = false,
  speakable = false,
  speakState = 'idle',
  copyLabel = 'Copy',
  copiedLabel = 'Copied',
  regenerateLabel = 'Regenerate',
  speakLabel = 'Read aloud',
  stopSpeakLabel = 'Stop reading',
  onCopy,
  onRegenerate,
  onSpeak,
}: {
  copyText?: string
  regenerable?: boolean
  speakable?: boolean
  speakState?: 'idle' | 'loading' | 'speaking'
  copyLabel?: string
  copiedLabel?: string
  regenerateLabel?: string
  speakLabel?: string
  stopSpeakLabel?: string
  onCopy?: (text: string) => void
  onRegenerate?: () => void
  onSpeak?: () => void
}): ReactNode {
  return (
    <div className="tx-ai-agent-msg-actions" role="toolbar">
      {copyText !== undefined && (
        <InternalCopyButton
          className="tx-ai-agent-msg-actions__btn"
          text={copyText}
          copyLabel={copyLabel}
          copiedLabel={copiedLabel}
          onCopy={onCopy}
        />
      )}
      {regenerable && (
        <button
          type="button"
          className="tx-ai-agent-msg-actions__btn"
          aria-label={regenerateLabel}
          onClick={onRegenerate}
        >
          {regenerateLabel}
        </button>
      )}
      {speakable && (
        <button
          type="button"
          className={cn('tx-ai-agent-msg-actions__btn', { 'is-active': speakState === 'speaking' })}
          aria-pressed={speakState === 'speaking'}
          aria-label={speakState === 'speaking' ? stopSpeakLabel : speakLabel}
          onClick={onSpeak}
        >
          {speakState === 'speaking' ? stopSpeakLabel : speakLabel}
        </button>
      )}
    </div>
  )
}
