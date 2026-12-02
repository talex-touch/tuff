import type {
  ClipboardEvent,
  CSSProperties,
  DragEvent,
  FocusEvent,
  HTMLAttributes,
  KeyboardEvent,
  ReactNode,
} from 'react'
import type { AiAttachment } from './ai-elements'
import type {
  ConversationStreamEmptyAlign,
  ConversationStreamItemKey,
  ConversationStreamLoadResult,
  TxConversationStreamHandle,
} from './conversation-stream'
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useControllableState } from '../../hooks/useControllableState'
import { cn } from '../../utils/cn'
import { TxStagger } from '../pro/stagger'
import { TxAvatar } from '../TxAvatar'
import { TxCard } from '../TxCard'
import { TxMarkdownView } from '../TxMarkdownView'
import { InternalAttachmentTray, InternalMessageActions } from './_internal'
import { TxConversationStream } from './conversation-stream'
import { TxStreamMarkdown } from './stream-markdown'
import { TxVoiceClip } from './voice-clip'

// ============================================================================
// Shared Chat Types
// ============================================================================

export type ChatMessageRole = 'user' | 'assistant' | 'system'
export type ChatMessageStatus = 'pending' | 'streaming' | 'complete' | 'error'
export type ChatMessageVariant = 'bubble' | 'hybrid' | 'clean'
export type ChatMessageActionsMode = 'none' | 'hover' | 'always'
export type ChatMessageSpeakState = 'idle' | 'loading' | 'speaking'

export interface ChatMessageAttachmentImage {
  type: 'image'
  url: string
  name?: string
}

export type ChatMessageAttachment = ChatMessageAttachmentImage | AiAttachment

export interface ChatMessageVoice {
  src?: string
  durationMs?: number
  peaks?: number[]
  label?: string
}

export interface ChatMessageModel {
  id: string
  role: ChatMessageRole
  content: string
  name?: string
  createdAt?: number
  avatarUrl?: string
  status?: ChatMessageStatus
  error?: string
  metrics?: string
  voice?: ChatMessageVoice
  attachments?: ChatMessageAttachment[]
}

export type ChatListMode = 'list' | 'stream'
export type ChatComposerTrayPlacement = 'top' | 'bottom'
export type ChatComposerSendState = 'empty' | 'ready' | 'waiting' | 'streaming' | 'blocked'
export type ChatComposerMicState = 'idle' | 'starting' | 'listening' | 'finishing'
export type ChatComposerSurface = 'solid' | 'refraction'

export interface ChatComposerAttachment {
  id: string
  label: string
  kind?: string
  pending?: boolean
}

// ============================================================================
// 1. TxTypingIndicator
// ============================================================================

export interface TxTypingIndicatorProps extends HTMLAttributes<HTMLDivElement> {
  variant?: 'dots' | 'ai' | 'pure' | 'ring' | 'circle-dash' | 'bars'
  text?: string
  showText?: boolean
  ariaLabel?: string
  size?: number
  gap?: number
  loaderSize?: number
  pureSize?: number
  ringSize?: number
  ringThickness?: number
  circleDashSize?: number
  circleDashThickness?: number
  circleDashDashDeg?: number
  circleDashGapDeg?: number
  barsSize?: number
}

export type TypingIndicatorProps = TxTypingIndicatorProps

export const TxTypingIndicator = forwardRef<HTMLDivElement, TxTypingIndicatorProps>((
  {
    variant = 'dots',
    text = 'Typing…',
    showText = true,
    ariaLabel,
    size = 6,
    gap = 5,
    loaderSize = 44,
    pureSize = 14,
    ringSize = 18,
    ringThickness = 2,
    circleDashSize = 18,
    circleDashThickness = 2,
    circleDashDashDeg = 12,
    circleDashGapDeg = 12,
    barsSize = 12,
    className,
    ...rest
  },
  ref,
) => {
  const uid = useId()
  const maskId = `tx-typing-indicator-mask-${uid}`

  const dotStyle: CSSProperties = { width: `${size}px`, height: `${size}px` }
  const dotsStyle: CSSProperties = { gap: `${gap}px` }
  const aiWrapStyle = {
    '--tx-typing-ai-size': `${loaderSize}px`,
    '--tx-typing-ai-scale': String(loaderSize / 100),
  } as CSSProperties
  const aiBoxMaskStyle: CSSProperties = {
    mask: `url(#${maskId})`,
    WebkitMask: `url(#${maskId})`,
  }
  const pureStyle = { '--tx-typing-pure-size': `${pureSize}px` } as CSSProperties
  const ringStyle = {
    '--tx-typing-ring-size': `${ringSize}px`,
    '--tx-typing-ring-thickness': `${ringThickness}px`,
  } as CSSProperties
  const barsStyle = { '--tx-typing-bars-size': `${barsSize}px` } as CSSProperties
  const circleDashStyle = {
    '--tx-typing-circle-dash-size': `${circleDashSize}px`,
    '--tx-typing-circle-dash-thickness': `${circleDashThickness}px`,
    '--tx-typing-circle-dash-deg': `${circleDashDashDeg}deg`,
    '--tx-typing-circle-gap-deg': `${circleDashGapDeg}deg`,
  } as CSSProperties

  return (
    <div
      ref={ref}
      className={cn('tx-typing-indicator', className)}
      role="status"
      aria-live="polite"
      {...rest}
    >
      {variant === 'ai'
        ? (
            <div className="tx-typing-indicator__ai-wrap" style={aiWrapStyle} aria-hidden="true">
              <div className="tx-typing-indicator__ai">
                <svg className="tx-typing-indicator__ai-svg" width="100" height="100" viewBox="0 0 100 100">
                  <defs>
                    <mask id={maskId} className="tx-typing-indicator__ai-mask">
                      <polygon points="0,0 100,0 100,100 0,100" fill="black" />
                      <polygon points="25,25 75,25 50,75" fill="white" />
                      <polygon points="50,25 75,75 25,75" fill="white" />
                      <polygon points="35,35 65,35 50,65" fill="white" />
                      <polygon points="35,35 65,35 50,65" fill="white" />
                      <polygon points="35,35 65,35 50,65" fill="white" />
                      <polygon points="35,35 65,35 50,65" fill="white" />
                    </mask>
                  </defs>
                </svg>
                <div className="tx-typing-indicator__ai-box" style={aiBoxMaskStyle} />
              </div>
            </div>
          )
        : variant === 'pure'
          ? <div className="tx-typing-indicator__pure" style={pureStyle} aria-hidden="true" />
          : variant === 'ring'
            ? <div className="tx-typing-indicator__ring" style={ringStyle} aria-hidden="true" />
            : variant === 'circle-dash'
              ? <div className="tx-typing-indicator__circle-dash" style={circleDashStyle} aria-hidden="true" />
              : variant === 'bars'
                ? (
                    <div className="tx-typing-indicator__bars" style={barsStyle} aria-hidden="true">
                      <span className="tx-typing-indicator__bar" />
                      <span className="tx-typing-indicator__bar" />
                      <span className="tx-typing-indicator__bar" />
                    </div>
                  )
                : (
                    <div className="tx-typing-indicator__dots" style={dotsStyle} aria-hidden="true">
                      <span className="tx-typing-indicator__dot" style={dotStyle} />
                      <span className="tx-typing-indicator__dot" style={dotStyle} />
                      <span className="tx-typing-indicator__dot" style={dotStyle} />
                    </div>
                  )}

      {showText
        ? <span className="tx-typing-indicator__text">{text}</span>
        : <span className="tx-typing-indicator__sr-text">{ariaLabel || text}</span>}
    </div>
  )
})

TxTypingIndicator.displayName = 'TxTypingIndicator'

// ============================================================================
// 2. TxChatMessage
// ============================================================================

export interface TxChatMessageProps extends Omit<HTMLAttributes<HTMLElement>, 'onCopy'> {
  message: ChatMessageModel
  markdown?: boolean
  attachmentLabel?: string
  variant?: ChatMessageVariant
  showAvatar?: boolean
  streaming?: boolean
  streamMarkdown?: boolean
  actions?: ChatMessageActionsMode
  copyable?: boolean
  regenerable?: boolean
  speakable?: boolean
  speakState?: ChatMessageSpeakState
  copyLabel?: string
  copiedLabel?: string
  regenerateLabel?: string
  speakLabel?: string
  stopSpeakLabel?: string
  retryLabel?: string
  renderAvatar?: (props: { message: ChatMessageModel }) => ReactNode
  renderHeader?: (props: { message: ChatMessageModel }) => ReactNode
  renderContent?: (props: { message: ChatMessageModel }) => ReactNode
  renderVoice?: (props: { message: ChatMessageModel }) => ReactNode
  renderAttachments?: (props: { message: ChatMessageModel, attachments: ChatMessageAttachment[] }) => ReactNode
  renderStatus?: (props: { message: ChatMessageModel }) => ReactNode
  renderError?: (props: { message: ChatMessageModel, retry: () => void }) => ReactNode
  renderActions?: (props: { message: ChatMessageModel }) => ReactNode
  renderFooter?: (props: { message: ChatMessageModel }) => ReactNode
  onImageClick?: (payload: { url: string, name?: string, messageId: string }) => void
  onCopy?: (payload: { text: string, messageId: string }) => void
  onRegenerate?: (messageId: string) => void
  onSpeak?: (messageId: string) => void
  onRetry?: (messageId: string) => void
}

export type ChatMessageProps = TxChatMessageProps

function isLegacyImageAttachment(item: ChatMessageAttachment): item is ChatMessageAttachmentImage {
  return 'type' in item && item.type === 'image'
}

export const TxChatMessage = forwardRef<HTMLElement, TxChatMessageProps>((
  {
    message,
    markdown = true,
    attachmentLabel = 'Open image attachment',
    variant = 'bubble',
    showAvatar,
    streaming,
    streamMarkdown = true,
    actions,
    copyable = false,
    regenerable = false,
    speakable = false,
    speakState = 'idle',
    copyLabel = 'Copy',
    copiedLabel = 'Copied',
    regenerateLabel = 'Regenerate',
    speakLabel = 'Read aloud',
    stopSpeakLabel = 'Stop reading',
    retryLabel = 'Retry',
    renderAvatar,
    renderHeader,
    renderContent,
    renderVoice,
    renderAttachments,
    renderStatus,
    renderError,
    renderActions,
    renderFooter,
    onImageClick,
    onCopy,
    onRegenerate,
    onSpeak,
    onRetry,
    className,
    ...rest
  },
  ref,
) => {
  const [mounted, setMounted] = useState(false)
  useEffect(() => {
    setMounted(true)
  }, [])

  const isStreaming = streaming ?? message.status === 'streaming'
  const isPending = message.status === 'pending'
  const isError = message.status === 'error' || Boolean(message.error)

  const shouldShowAvatar = showAvatar !== undefined
    ? showAvatar
    : variant === 'bubble'
      ? true
      : Boolean(message.avatarUrl || renderAvatar)

  const isFlatBubble = variant === 'clean' || (variant === 'hybrid' && message.role !== 'user')
  const hasAvatarContent = Boolean(message.avatarUrl || message.name?.trim())

  const createdText = useMemo(() => {
    if (!mounted || !message.createdAt)
      return ''
    const d = new Date(message.createdAt)
    return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
  }, [mounted, message.createdAt])

  const showHeader = Boolean(renderHeader || message.name || createdText)

  const legacyImageAttachments = useMemo(
    () => (message.attachments ?? []).filter(isLegacyImageAttachment),
    [message.attachments],
  )
  const trayAttachments = useMemo(
    () => (message.attachments ?? []).filter((item): item is AiAttachment => 'kind' in item),
    [message.attachments],
  )

  const effectiveActionsMode: ChatMessageActionsMode = actions
    ?? ((renderActions || copyable || regenerable || speakable) ? 'hover' : 'none')

  const showActionRow = effectiveActionsMode !== 'none'
    && !isStreaming
    && Boolean(renderActions || copyable || regenerable || speakable)

  return (
    <article
      ref={ref}
      className={cn(
        'tx-chat-message',
        `tx-chat-message--${message.role}`,
        `is-variant-${variant}`,
        {
          'is-flat-bubble': isFlatBubble,
          'is-streaming': isStreaming,
          'is-pending': isPending,
          'is-error': isError,
          'is-actions-always': effectiveActionsMode === 'always',
        },
        className,
      )}
      {...rest}
    >
      <div className="tx-chat-message__meta">
        {shouldShowAvatar && (
          <div className="tx-chat-message__avatar">
            {renderAvatar
              ? renderAvatar({ message })
              : hasAvatarContent
                ? (
                    <TxAvatar
                      className="tx-chat-message__avatar-badge"
                      src={message.avatarUrl}
                      name={message.name}
                      alt={message.name || ''}
                      size={30}
                      shape="rounded"
                    />
                  )
                : (
                    <TxAvatar className="tx-chat-message__avatar-badge" size={30} shape="rounded">
                      {message.role === 'user'
                        ? (
                            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <circle cx="12" cy="8" r="3.5" />
                              <path d="M5.5 19.5a6.5 6.5 0 0 1 13 0" />
                            </svg>
                          )
                        : message.role === 'assistant'
                          ? (
                              <svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor" aria-hidden="true">
                                <path d="M12 3l2.2 6.8L21 12l-6.8 2.2L12 21l-2.2-6.8L3 12l6.8-2.2z" />
                              </svg>
                            )
                          : (
                              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <circle cx="12" cy="12" r="9" />
                                <path d="M12 8v4m0 4h.01" />
                              </svg>
                            )}
                    </TxAvatar>
                  )}
          </div>
        )}

        <div className="tx-chat-message__body">
          {showHeader && (
            <header className="tx-chat-message__header">
              {renderHeader
                ? renderHeader({ message })
                : (
                    <>
                      {message.name && <span className="tx-chat-message__author">{message.name}</span>}
                      {createdText && <span className="tx-chat-message__time">{createdText}</span>}
                    </>
                  )}
            </header>
          )}

          {(renderVoice || message.voice?.src) && (
            <div className="tx-chat-message__voice">
              {renderVoice
                ? renderVoice({ message })
                : message.voice?.src && (
                  <TxVoiceClip
                    src={message.voice.src}
                    durationMs={message.voice.durationMs}
                    peaks={message.voice.peaks}
                  />
                )}
            </div>
          )}

          <TxCard
            className="tx-chat-message__bubble"
            variant={isFlatBubble ? 'plain' : 'solid'}
            background={isFlatBubble ? 'pure' : 'refraction'}
            shadow="none"
            padding={isFlatBubble ? 0 : 12}
            radius={isFlatBubble ? 0 : 16}
          >
            <div className="tx-chat-message__content">
              {renderContent
                ? renderContent({ message })
                : markdown && streamMarkdown && isStreaming
                  ? <TxStreamMarkdown content={message.content} streaming={isStreaming} />
                  : markdown
                    ? <TxMarkdownView content={message.content} />
                    : <div className="tx-chat-message__plain">{message.content}</div>}
            </div>

            {(renderStatus || message.metrics || (isPending && !message.content)) && (
              <div className="tx-chat-message__status">
                {renderStatus
                  ? renderStatus({ message })
                  : (
                      <>
                        {isPending && !message.content && (
                          <span className="tx-chat-message__typing" aria-hidden="true">
                            <i />
                            <i />
                            <i />
                          </span>
                        )}
                        {message.metrics && <span className="tx-chat-message__metrics">{message.metrics}</span>}
                      </>
                    )}
              </div>
            )}

            {(isError || renderError) && (
              <div className="tx-chat-message__error" role="alert">
                {renderError
                  ? renderError({ message, retry: () => onRetry?.(message.id) })
                  : (
                      <>
                        {message.error && <span className="tx-chat-message__error-text">{message.error}</span>}
                        <button
                          type="button"
                          className="tx-chat-message__retry"
                          onClick={() => onRetry?.(message.id)}
                        >
                          {retryLabel}
                        </button>
                      </>
                    )}
              </div>
            )}

            {(renderAttachments || legacyImageAttachments.length > 0 || trayAttachments.length > 0) && (
              <div className="tx-chat-message__attachments">
                {renderAttachments
                  ? renderAttachments({ message, attachments: message.attachments ?? [] })
                  : (
                      <>
                        {trayAttachments.length > 0 && <InternalAttachmentTray attachments={trayAttachments} />}
                        {legacyImageAttachments.map((a, idx) => (
                          <button
                            key={idx}
                            type="button"
                            className="tx-chat-message__thumb"
                            aria-label={a.name || attachmentLabel}
                            onClick={() => onImageClick?.({ url: a.url, name: a.name, messageId: message.id })}
                          >
                            <img src={a.url} alt="" loading="lazy" />
                          </button>
                        ))}
                      </>
                    )}
              </div>
            )}

            {renderFooter && <div className="tx-chat-message__footer">{renderFooter({ message })}</div>}
          </TxCard>

          {showActionRow && (
            <div className="tx-chat-message__actions-wrap">
              <div className="tx-chat-message__actions-inner">
                {renderActions
                  ? renderActions({ message })
                  : (
                      <InternalMessageActions
                        copyText={copyable ? message.content : undefined}
                        regenerable={regenerable}
                        speakable={speakable}
                        speakState={speakState}
                        copyLabel={copyLabel}
                        copiedLabel={copiedLabel}
                        regenerateLabel={regenerateLabel}
                        speakLabel={speakLabel}
                        stopSpeakLabel={stopSpeakLabel}
                        onCopy={text => onCopy?.({ text, messageId: message.id })}
                        onRegenerate={() => onRegenerate?.(message.id)}
                        onSpeak={() => onSpeak?.(message.id)}
                      />
                    )}
              </div>
            </div>
          )}
        </div>
      </div>
    </article>
  )
})

TxChatMessage.displayName = 'TxChatMessage'

// ============================================================================
// 3. TxChatList
// ============================================================================

export type TxChatListHandle = TxConversationStreamHandle

export interface TxChatListProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onCopy'> {
  messages: ChatMessageModel[]
  markdown?: boolean
  stagger?: boolean
  attachmentLabel?: string
  mode?: ChatListMode
  itemKey?: ConversationStreamItemKey<ChatMessageModel>
  estimatedItemHeight?: number
  overscan?: number
  loadOlder?: () => Promise<ConversationStreamLoadResult>
  hasMoreInitial?: boolean
  streaming?: boolean
  topPadding?: number | string
  bottomClearance?: number | string
  itemGap?: number | string
  pillBottom?: number | string
  scrollToBottomLabel?: string
  emptyText?: string
  emptyAlign?: ConversationStreamEmptyAlign
  messageVariant?: ChatMessageVariant
  showAvatar?: boolean
  streamMarkdown?: boolean
  actions?: ChatMessageActionsMode
  copyable?: boolean
  regenerable?: boolean
  speakable?: boolean
  speakStateOf?: (message: ChatMessageModel) => ChatMessageSpeakState
  header?: ReactNode
  footer?: ReactNode
  empty?: ReactNode
  renderItem?: (props: { message: ChatMessageModel, item: ChatMessageModel, index: number }) => ReactNode
  onImageClick?: (payload: { url: string, name?: string, messageId: string }) => void
  onCopy?: (payload: { text: string, messageId: string }) => void
  onRegenerate?: (messageId: string) => void
  onSpeak?: (messageId: string) => void
  onRetry?: (messageId: string) => void
  onAtBottomChange?: (atBottom: boolean) => void
  onFollowingChange?: (following: boolean) => void
  onActiveIndexChange?: (index: number) => void
  onLoadError?: (error: unknown) => void
}

export type ChatListProps = TxChatListProps

function toCssLen(value?: number | string): string | undefined {
  if (value === undefined || value === null || value === '')
    return undefined
  return typeof value === 'number' ? `${value}px` : value
}

export const TxChatList = forwardRef<TxChatListHandle, TxChatListProps>((
  {
    messages,
    markdown = true,
    stagger = true,
    attachmentLabel,
    mode = 'list',
    itemKey = 'id',
    estimatedItemHeight = 96,
    overscan = 4,
    loadOlder,
    hasMoreInitial,
    streaming = false,
    topPadding,
    bottomClearance,
    itemGap,
    pillBottom,
    scrollToBottomLabel,
    emptyText,
    emptyAlign,
    messageVariant = 'bubble',
    showAvatar,
    streamMarkdown = true,
    actions,
    copyable = false,
    regenerable = false,
    speakable = false,
    speakStateOf,
    header,
    footer,
    empty,
    renderItem,
    onImageClick,
    onCopy,
    onRegenerate,
    onSpeak,
    onRetry,
    onAtBottomChange,
    onFollowingChange,
    onActiveIndexChange,
    onLoadError,
    className,
    style,
    ...rest
  },
  ref,
) => {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const streamRef = useRef<TxConversationStreamHandle | null>(null)

  const list = messages ?? []

  const resolveKey = (message: ChatMessageModel, index: number): string | number => {
    if (typeof itemKey === 'function')
      return itemKey(message, index)
    const raw = (message as unknown as Record<string, unknown> | null | undefined)?.[itemKey]
    return typeof raw === 'string' || typeof raw === 'number' ? raw : (message.id ?? index)
  }

  const isItemStreaming = (message: ChatMessageModel, index: number): boolean => {
    if (message.status === 'streaming')
      return true
    return Boolean(streaming && index === list.length - 1 && message.role === 'assistant')
  }

  const scrollToBottom = useCallback((behavior: ScrollBehavior = 'auto') => {
    if (mode === 'stream') {
      streamRef.current?.scrollToBottom(behavior)
      return
    }
    const el = rootRef.current
    if (!el)
      return
    if (typeof el.scrollTo === 'function')
      el.scrollTo({ top: el.scrollHeight, behavior })
    else
      el.scrollTop = el.scrollHeight
  }, [mode])

  const scrollToIndex = useCallback((index: number) => {
    if (mode === 'stream') {
      streamRef.current?.scrollToIndex(index)
      return
    }
    const children = rootRef.current?.querySelectorAll('.tx-chat-list__item')
    if (!children?.length)
      return
    const clamped = Math.max(0, Math.min(children.length - 1, index))
    const target = children[clamped]
    if (target && typeof (target as HTMLElement).scrollIntoView === 'function')
      (target as HTMLElement).scrollIntoView({ block: 'start' })
  }, [mode])

  const tweenToBottom = useCallback(async (duration?: number): Promise<boolean> => {
    if (mode === 'stream' && streamRef.current)
      return streamRef.current.tweenToBottom(duration)
    scrollToBottom('smooth')
    return true
  }, [mode, scrollToBottom])

  useImperativeHandle(
    ref,
    () => ({
      scrollToBottom,
      scrollToIndex,
      tweenToBottom,
      get atBottom() {
        return mode === 'stream' ? (streamRef.current?.atBottom ?? true) : true
      },
      get following() {
        return mode === 'stream' ? (streamRef.current?.following ?? true) : true
      },
    }),
    [mode, scrollToBottom, scrollToIndex, tweenToBottom],
  )

  const renderMessageRow = (message: ChatMessageModel, index: number) => {
    if (renderItem)
      return renderItem({ message, item: message, index })
    return (
      <TxChatMessage
        message={message}
        markdown={markdown}
        attachmentLabel={attachmentLabel}
        variant={messageVariant}
        showAvatar={showAvatar}
        streaming={isItemStreaming(message, index)}
        streamMarkdown={streamMarkdown}
        actions={actions}
        copyable={copyable}
        regenerable={regenerable}
        speakable={speakable}
        speakState={speakStateOf?.(message) ?? 'idle'}
        onImageClick={onImageClick}
        onCopy={onCopy}
        onRegenerate={onRegenerate}
        onSpeak={onSpeak}
        onRetry={onRetry}
      />
    )
  }

  const gapLen = toCssLen(itemGap)
  const listStyle: CSSProperties = {
    ...(gapLen ? { '--tx-chat-list-gap': gapLen } : {}),
    ...style,
  } as CSSProperties

  const emptyNode = empty ?? (emptyText ? <div className="tx-chat-list__empty">{emptyText}</div> : null)

  return (
    <div
      ref={rootRef}
      className={cn('tx-chat-list', { 'is-stream': mode === 'stream' }, className)}
      style={listStyle}
      role="log"
      {...rest}
    >
      {mode === 'stream'
        ? (
            <TxConversationStream
              ref={streamRef}
              items={list}
              itemKey={itemKey}
              estimatedItemHeight={estimatedItemHeight}
              overscan={overscan}
              loadOlder={loadOlder}
              hasMoreInitial={hasMoreInitial}
              streaming={streaming}
              topPadding={topPadding}
              bottomClearance={bottomClearance}
              itemGap={itemGap ?? 10}
              pillBottom={pillBottom}
              scrollToBottomLabel={scrollToBottomLabel}
              emptyAlign={emptyAlign}
              header={header}
              footer={footer}
              empty={emptyNode}
              renderItem={({ item, index }) => renderMessageRow(item, index)}
              onAtBottomChange={onAtBottomChange}
              onFollowingChange={onFollowingChange}
              onActiveIndexChange={onActiveIndexChange}
              onLoadError={onLoadError}
            />
          )
        : (
            <>
              {header}
              {list.length === 0 && emptyNode
                ? emptyNode
                : stagger
                  ? (
                      <TxStagger tag="div" className="tx-chat-list__inner">
                        {list.map((m, index) => (
                          <div key={resolveKey(m, index)} className="tx-chat-list__item" data-chat-index={index}>
                            {renderMessageRow(m, index)}
                          </div>
                        ))}
                      </TxStagger>
                    )
                  : (
                      <div className="tx-chat-list__inner">
                        {list.map((m, index) => (
                          <div key={resolveKey(m, index)} className="tx-chat-list__item" data-chat-index={index}>
                            {renderMessageRow(m, index)}
                          </div>
                        ))}
                      </div>
                    )}
              {footer}
            </>
          )}
    </div>
  )
})

TxChatList.displayName = 'TxChatList'

// ============================================================================
// 4. TxChatComposer
// ============================================================================

export interface TxChatComposerHandle {
  focus: (options?: FocusOptions) => void
  blur: () => void
  launch: () => Promise<void>
  readonly box: HTMLDivElement | null
  readonly input: HTMLTextAreaElement | null
  readonly ghost: HTMLDivElement | null
}

export interface TxChatComposerProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'onPaste' | 'onFocus' | 'onBlur'> {
  value?: string
  defaultValue?: string
  /** Vue-compat alias for `value`. */
  modelValue?: string
  placeholder?: string
  ariaLabel?: string
  disabled?: boolean
  submitting?: boolean
  allowAttachmentWhileSubmitting?: boolean
  minRows?: number
  maxRows?: number
  sendOnEnter?: boolean
  sendOnMetaEnter?: boolean
  allowEmptySend?: boolean
  sendButtonText?: string
  showAttachmentButton?: boolean
  attachmentButtonText?: string
  attachments?: Array<ChatComposerAttachment | AiAttachment>
  attachmentRemovable?: boolean
  removeAttachmentLabelFormatter?: (label: string) => string
  trayPlacement?: ChatComposerTrayPlacement
  trayLabel?: string
  surface?: ChatComposerSurface
  conversing?: boolean
  beamActive?: boolean
  sendState?: ChatComposerSendState
  streaming?: boolean
  sendQueues?: boolean
  stopButtonText?: string
  queueButtonText?: string
  dictatable?: boolean
  listening?: boolean
  defaultListening?: boolean
  micState?: ChatComposerMicState
  micBlocked?: boolean
  micElapsedMs?: number
  micButtonText?: string
  stopMicButtonText?: string
  micStatusText?: string
  micEscHint?: string
  readonlyWhileListening?: boolean
  voiceGlow?: boolean
  voiceLevel?: number
  header?: ReactNode | ((props: { sendState: ChatComposerSendState, listening: boolean }) => ReactNode)
  tray?: ReactNode
  toolbar?: (props: {
    send: () => void
    stop: () => void
    disabled: boolean
    sendState: ChatComposerSendState
    attachmentClick: () => void
  }) => ReactNode
  toolbarLeft?: ReactNode | ((props: { disabled: boolean }) => ReactNode)
  toolbarRight?: ReactNode | ((props: { sendState: ChatComposerSendState, listening: boolean }) => ReactNode)
  actions?: ReactNode | ((props: { send: () => void, stop: () => void, disabled: boolean }) => ReactNode)
  renderSendIcon?: (props: { sendState: ChatComposerSendState, queue: boolean }) => ReactNode
  renderAttachments?: (props: { attachments: ChatComposerAttachment[] }) => ReactNode
  renderVoiceBeam?: (props: { active: boolean, level: number }) => ReactNode
  footer?: ReactNode
  onChange?: (value: string) => void
  onListeningChange?: (listening: boolean) => void
  onSend?: (payload: { text: string }) => void
  onStop?: () => void
  onMic?: () => void
  onDictateCancel?: () => void
  onAttachmentClick?: () => void
  onAttachmentRemove?: (id: string) => void
  onPaste?: (event: ClipboardEvent<HTMLTextAreaElement>) => void
  onAttachmentAdd?: (files: File[]) => void
  onFocus?: (event: FocusEvent<HTMLTextAreaElement>) => void
  onBlur?: (event: FocusEvent<HTMLTextAreaElement>) => void
}

export type ChatComposerProps = TxChatComposerProps

function motionAllowed(el: HTMLElement): boolean {
  if (typeof el.animate !== 'function')
    return false
  return typeof window.matchMedia !== 'function'
    || !window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export const TxChatComposer = forwardRef<TxChatComposerHandle, TxChatComposerProps>((
  {
    value: valueProp,
    defaultValue = '',
    modelValue,
    placeholder = 'Message…',
    ariaLabel,
    disabled = false,
    submitting = false,
    allowAttachmentWhileSubmitting = false,
    minRows = 3,
    maxRows = 6,
    sendOnEnter = true,
    sendOnMetaEnter = true,
    allowEmptySend = false,
    sendButtonText = 'Send',
    showAttachmentButton = false,
    attachmentButtonText = 'Attach',
    attachments = [],
    attachmentRemovable = false,
    removeAttachmentLabelFormatter,
    trayPlacement = 'bottom',
    trayLabel,
    surface = 'solid',
    conversing = false,
    beamActive = false,
    sendState,
    streaming = false,
    sendQueues = false,
    stopButtonText = 'Stop',
    queueButtonText = 'Queue message',
    dictatable = false,
    listening,
    defaultListening = false,
    micState = 'idle',
    micBlocked = false,
    micElapsedMs = 0,
    micButtonText = 'Voice input',
    stopMicButtonText = 'Stop dictation',
    micStatusText,
    micEscHint = 'Esc',
    readonlyWhileListening = true,
    voiceGlow = false,
    voiceLevel = 0,
    header,
    tray,
    toolbar,
    toolbarLeft,
    toolbarRight,
    actions,
    renderSendIcon,
    renderAttachments,
    renderVoiceBeam,
    footer,
    onChange,
    onListeningChange,
    onSend,
    onStop,
    onMic,
    onDictateCancel,
    onAttachmentClick,
    onAttachmentRemove,
    onPaste,
    onAttachmentAdd,
    onFocus,
    onBlur,
    className,
    ...rest
  },
  ref,
) => {
  const controlledValue = valueProp !== undefined ? valueProp : modelValue
  const [textValue, setTextValue] = useControllableState<string>({
    value: controlledValue,
    defaultValue,
    onChange,
  })

  const [listeningValue, setListeningValue] = useControllableState<boolean>({
    value: listening,
    defaultValue: defaultListening,
    onChange: onListeningChange,
  })

  const shellRef = useRef<HTMLDivElement | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const ghostRef = useRef<HTMLDivElement | null>(null)

  const cappedMaxRows = Math.max(maxRows, minRows)

  const attachmentItems = useMemo<ChatComposerAttachment[]>(() => {
    if (!Array.isArray(attachments))
      return []
    return attachments.map((item) => {
      if ('label' in item) {
        return {
          id: item.id,
          label: item.label,
          kind: item.kind,
          pending: item.pending,
        }
      }
      return {
        id: item.id,
        label: item.name || item.id,
        kind: item.kind,
        pending: Boolean(item.uploading),
      }
    })
  }, [attachments])

  const hasText = Boolean((textValue ?? '').trim())
  const hasContent = hasText || Boolean(allowEmptySend && attachmentItems.length > 0)

  const isBusyState = sendState !== undefined
    ? (sendState === 'streaming' || sendState === 'waiting' || sendState === 'blocked')
    : Boolean(streaming)

  const isQueueActive = Boolean(sendQueues && isBusyState && hasContent && !disabled)
  const isStopMode = Boolean(isBusyState && !isQueueActive)

  const effectiveSendState: ChatComposerSendState = sendState
    ?? (streaming ? 'streaming' : submitting ? 'waiting' : hasContent ? 'ready' : 'empty')

  const isListening = Boolean(listeningValue || (micState && micState !== 'idle'))

  const micStatusResolved = micStatusText
    || (micState === 'starting'
      ? 'Preparing microphone…'
      : micState === 'finishing'
        ? 'Finishing dictation…'
        : isListening
          ? 'Listening…'
          : '')

  const micTimerText = useMemo(() => {
    const totalSec = Math.max(0, Math.floor((micElapsedMs ?? 0) / 1000))
    const m = Math.floor(totalSec / 60).toString().padStart(2, '0')
    const s = (totalSec % 60).toString().padStart(2, '0')
    return `${m}:${s}`
  }, [micElapsedMs])

  const canAttach = !disabled
    && (!(submitting || isBusyState) || allowAttachmentWhileSubmitting || sendQueues)

  const canDeliverDraft = !disabled && (
    isBusyState
      ? isQueueActive
      : submitting
        ? Boolean(sendState === 'ready' && sendQueues)
        : sendState === 'ready'
          ? true
          : sendState === 'empty'
            ? false
            : hasContent
  )

  const canSend = !disabled && (isStopMode || canDeliverDraft)
  const sendAriaLabel = isStopMode ? stopButtonText : isQueueActive ? queueButtonText : sendButtonText

  const voiceGlowOpacity = !voiceGlow && !beamActive && !isListening
    ? 0
    : (isListening || voiceGlow)
        ? Number((0.45 + Math.max(0, Math.min(1, voiceLevel ?? 0)) * 0.55).toFixed(2))
        : 0.7

  const [dragDepth, setDragDepth] = useState(0)
  const isDragover = dragDepth > 0

  const trySend = useCallback(() => {
    if (!canDeliverDraft)
      return
    const text = (textValue ?? '').trim()
    onSend?.({ text })
  }, [canDeliverDraft, textValue, onSend])

  const onPrimaryAction = useCallback(() => {
    if (disabled)
      return
    if (isStopMode) {
      onStop?.()
      return
    }
    trySend()
  }, [disabled, isStopMode, onStop, trySend])

  const handleMicClick = useCallback(() => {
    if (disabled || micBlocked || isStopMode)
      return
    onMic?.()
    setListeningValue(!isListening)
  }, [disabled, micBlocked, isStopMode, onMic, setListeningValue, isListening])

  const cancelDictation = useCallback(() => {
    if (!isListening)
      return
    onDictateCancel?.()
    setListeningValue(false)
  }, [isListening, onDictateCancel, setListeningValue])

  const handlePaste = useCallback((event: ClipboardEvent<HTMLTextAreaElement>) => {
    onPaste?.(event)
    if (!canAttach)
      return
    const items = event.clipboardData?.items
    if (!items)
      return
    const files: File[] = []
    for (const item of Array.from(items)) {
      if (item.kind !== 'file')
        continue
      const file = item.getAsFile()
      if (file)
        files.push(file)
    }
    if (files.length === 0)
      return
    event.preventDefault()
    onAttachmentAdd?.(files)
  }, [onPaste, canAttach, onAttachmentAdd])

  const dragHasFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')

  const handleKeydown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229)
      return
    if (!sendOnEnter || event.key !== 'Enter')
      return
    const metaLike = event.metaKey || event.ctrlKey
    if (sendOnMetaEnter) {
      if (!metaLike)
        return
      event.preventDefault()
      trySend()
      return
    }
    if (metaLike || event.shiftKey)
      return
    event.preventDefault()
    trySend()
  }, [sendOnEnter, sendOnMetaEnter, trySend])

  const handleShellKeydown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' && !event.defaultPrevented && isListening) {
      event.preventDefault()
      event.stopPropagation()
      cancelDictation()
    }
  }, [isListening, cancelDictation])

  useImperativeHandle(
    ref,
    () => ({
      focus: (options?: FocusOptions) => textareaRef.current?.focus(options),
      blur: () => textareaRef.current?.blur(),
      launch: async () => {
        const card = cardRef.current
        if (!card || !motionAllowed(card))
          return
        const anim = card.animate(
          [{ transform: 'translateY(0) scale(0.992)' }, { transform: 'none' }],
          { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
        )
        await anim.finished.catch(() => {})
      },
      get box() {
        return cardRef.current
      },
      get input() {
        return textareaRef.current
      },
      get ghost() {
        return ghostRef.current
      },
    }),
    [],
  )

  const hasTray = tray !== undefined && tray !== null && tray !== false
  const layout: 'none' | ChatComposerTrayPlacement = hasTray ? (trayPlacement === 'top' ? 'top' : 'bottom') : 'none'

  return (
    <div
      ref={shellRef}
      className={cn(
        'tx-chat-composer',
        `is-surface-${surface}`,
        `is-send-${effectiveSendState}`,
        {
          'is-disabled': disabled,
          'is-submitting': submitting,
          'is-streaming': isStopMode,
          'is-listening': isListening,
          'is-conversing': conversing,
          'is-beam': beamActive,
          'is-voice-glow': voiceGlow || isListening,
          'is-dragover': isDragover,
          'has-tray': layout !== 'none',
          'is-tray-top': layout === 'top',
          'is-tray-bottom': layout === 'bottom',
        },
        className,
      )}
      onDragEnter={(event) => {
        if (!canAttach || !dragHasFiles(event))
          return
        event.preventDefault()
        setDragDepth(d => d + 1)
      }}
      onDragOver={(event) => {
        if (isDragover)
          event.preventDefault()
      }}
      onDragLeave={() => setDragDepth(d => Math.max(0, d - 1))}
      onDrop={(event) => {
        if (!isDragover)
          return
        event.preventDefault()
        setDragDepth(0)
        const files = Array.from(event.dataTransfer?.files ?? [])
        if (files.length > 0)
          onAttachmentAdd?.(files)
      }}
      onKeyDown={handleShellKeydown}
      {...rest}
    >
      {layout === 'top' && (
        <div
          className="tx-chat-composer__tray is-top"
          role={trayLabel ? 'group' : undefined}
          aria-label={trayLabel || undefined}
        >
          {tray}
        </div>
      )}

      <div ref={cardRef} className="tx-chat-composer__card">
        <div ref={ghostRef} className="tx-chat-composer__ghost" aria-hidden="true" />
        <div
          className={cn('tx-chat-composer__glow', { 'is-active': voiceGlowOpacity > 0 })}
          style={{ opacity: voiceGlowOpacity }}
          aria-hidden="true"
        >
          {renderVoiceBeam?.({ active: voiceGlowOpacity > 0, level: voiceLevel ?? 0 })}
        </div>

        {header !== undefined && header !== null && (
          <div className="tx-chat-composer__header">
            {typeof header === 'function' ? header({ sendState: effectiveSendState, listening: isListening }) : header}
          </div>
        )}

        {(attachmentItems.length > 0 || renderAttachments) && (
          <div className="tx-chat-composer__attachments">
            {renderAttachments
              ? renderAttachments({ attachments: attachmentItems })
              : attachmentItems.map(item => (
                  <span
                    key={item.id}
                    className={cn('tx-chat-composer__attachment', { 'is-pending': item.pending })}
                  >
                    <span className="tx-chat-composer__attachment-label">{item.label}</span>
                    {item.kind && <span className="tx-chat-composer__attachment-kind">{item.kind}</span>}
                    {attachmentRemovable && (
                      <button
                        type="button"
                        className="tx-chat-composer__attachment-remove"
                        aria-label={removeAttachmentLabelFormatter ? removeAttachmentLabelFormatter(item.label) : `Remove ${item.label}`}
                        disabled={disabled}
                        onClick={() => {
                          if (!disabled)
                            onAttachmentRemove?.(item.id)
                        }}
                      >
                        ×
                      </button>
                    )}
                  </span>
                ))}
          </div>
        )}

        <div className="tx-chat-composer__input">
          <textarea
            ref={textareaRef}
            value={textValue}
            onChange={event => setTextValue(event.target.value)}
            className="tx-chat-composer__textarea"
            style={{
              '--tx-chat-composer-min-rows': minRows,
              '--tx-chat-composer-max-rows': cappedMaxRows,
            } as CSSProperties}
            placeholder={placeholder}
            aria-label={ariaLabel || placeholder}
            disabled={disabled}
            readOnly={isListening && readonlyWhileListening}
            rows={minRows}
            onKeyDown={handleKeydown}
            onPaste={handlePaste}
            onFocus={onFocus}
            onBlur={onBlur}
          />
        </div>

        {toolbar
          ? (
              <div className="tx-chat-composer__toolbar">
                {toolbar({
                  send: trySend,
                  stop: () => onStop?.(),
                  disabled: disabled || submitting,
                  sendState: effectiveSendState,
                  attachmentClick: () => {
                    if (canAttach)
                      onAttachmentClick?.()
                  },
                })}
              </div>
            )
          : (
              <div className="tx-chat-composer__actions">
                <div className="tx-chat-composer__actions-left">
                  {showAttachmentButton && (
                    <button
                      type="button"
                      className="tx-chat-composer__attach"
                      aria-label={attachmentButtonText}
                      disabled={!canAttach}
                      onClick={() => {
                        if (canAttach)
                          onAttachmentClick?.()
                      }}
                    >
                      <svg className="tx-chat-composer__plus" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                        <path
                          d="M8 3.25v9.5M3.25 8h9.5"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.6"
                          strokeLinecap="round"
                        />
                      </svg>
                    </button>
                  )}

                  {isListening
                    ? (
                        <div className="tx-chat-composer__dictate-bar">
                          <span className="tx-chat-composer__rec-dot" aria-hidden="true" />
                          <span className="tx-chat-composer__dictate-status">{micStatusResolved}</span>
                          {micElapsedMs > 0 && <span className="tx-chat-composer__dictate-timer">{micTimerText}</span>}
                          {micEscHint && <span className="tx-chat-composer__dictate-hint">{micEscHint}</span>}
                        </div>
                      )
                    : (
                        <div className="tx-chat-composer__left-tools">
                          {typeof toolbarLeft === 'function' ? toolbarLeft({ disabled: disabled || submitting }) : toolbarLeft}
                        </div>
                      )}

                  {isListening && (
                    <span className="tx-chat-composer__sr-only" role="status" aria-live="polite">
                      {micStatusResolved}
                    </span>
                  )}
                </div>

                <div className="tx-chat-composer__actions-right">
                  {typeof toolbarRight === 'function'
                    ? toolbarRight({ sendState: effectiveSendState, listening: isListening })
                    : toolbarRight}
                  {typeof actions === 'function'
                    ? actions({ send: trySend, stop: () => onStop?.(), disabled: !canSend })
                    : actions}

                  {dictatable && (
                    <div
                      className={cn('tx-chat-composer__mic-slot', { 'is-yielding': isStopMode })}
                      inert={isStopMode ? true : undefined}
                    >
                      <button
                        type="button"
                        className={cn('tx-chat-composer__mic', { 'is-listening': isListening })}
                        aria-label={isListening ? stopMicButtonText : micButtonText}
                        aria-pressed={isListening}
                        disabled={disabled || micBlocked || isStopMode}
                        onClick={handleMicClick}
                      >
                        <svg className="tx-chat-composer__mic-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                          <rect x="5.75" y="2.25" width="4.5" height="7.5" rx="2.25" fill="none" stroke="currentColor" strokeWidth="1.5" />
                          <path d="M3.5 7.75a4.5 4.5 0 0 0 9 0M8 12.25v2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                        </svg>
                      </button>
                    </div>
                  )}

                  <div className={cn('tx-chat-composer__send-slot', { 'has-mic-neighbor': dictatable })}>
                    <button
                      type="button"
                      className={cn('tx-chat-composer__send', {
                        'is-stop': isStopMode,
                        'is-queue': isQueueActive,
                      })}
                      aria-label={sendAriaLabel}
                      disabled={!canSend}
                      onClick={onPrimaryAction}
                    >
                      {isStopMode && (effectiveSendState === 'streaming' || effectiveSendState === 'waiting') && (
                        <span className="tx-chat-composer__send-ring" aria-hidden="true" />
                      )}
                      {isStopMode
                        ? (
                            <span className="tx-chat-composer__send-stop">
                              <span className="tx-chat-composer__stop-glyph" aria-hidden="true" />
                              <span className="tx-chat-composer__stop-label">{stopButtonText}</span>
                            </span>
                          )
                        : renderSendIcon
                          ? renderSendIcon({ sendState: effectiveSendState, queue: isQueueActive })
                          : (
                              <svg className="tx-chat-composer__send-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                                {isQueueActive
                                  ? (
                                      <path
                                        d="M3.5 8h9M8 3.5V12.5"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="1.75"
                                        strokeLinecap="round"
                                      />
                                    )
                                  : (
                                      <path
                                        d="M8 12.75v-9.5M3.75 7.5 8 3.25l4.25 4.25"
                                        fill="none"
                                        stroke="currentColor"
                                        strokeWidth="1.75"
                                        strokeLinecap="round"
                                        strokeLinejoin="round"
                                      />
                                    )}
                              </svg>
                            )}
                    </button>
                  </div>
                </div>
              </div>
            )}

        {footer}
      </div>

      {layout === 'bottom' && (
        <div
          className="tx-chat-composer__tray is-bottom"
          role={trayLabel ? 'group' : undefined}
          aria-label={trayLabel || undefined}
        >
          {tray}
        </div>
      )}
    </div>
  )
})

TxChatComposer.displayName = 'TxChatComposer'
