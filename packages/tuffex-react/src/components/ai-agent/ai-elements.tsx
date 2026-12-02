import type { HTMLAttributes, ReactNode } from 'react'
import { forwardRef, useMemo } from 'react'
import { cn } from '../../utils/cn'
import { TxMarkdownView } from '../TxMarkdownView'
import { InternalAttachmentTray, InternalReasoningDisclosure, InternalSources } from './_internal'
import { TxToolCallCard } from './tool-call-card'

export type AiElementMessageRole = 'user' | 'assistant' | 'system' | 'tool'

export interface AiTextPart {
  type: 'text'
  text: string
}

export interface AiReasoningPart {
  type: 'reasoning'
  text: string
  done?: boolean
  durationMs?: number
}

export interface AiToolCallPart {
  type: 'tool-call'
  id: string
  name: string
  status: 'pending' | 'running' | 'done' | 'error'
  summary?: string
  input?: string
  output?: string
  error?: string
  logs?: string
  durationMs?: number
  submitted?: boolean
}

export interface AiAttachmentImage {
  kind: 'image'
  id: string
  url: string
  name?: string
  width?: number
  height?: number
}

export interface AiAttachmentFile {
  kind: 'file'
  id: string
  name: string
  size?: number
  mime?: string
}

export type AiAttachment = (AiAttachmentImage | AiAttachmentFile) & {
  progress?: number
  uploading?: boolean
}

export interface AiAttachmentPart {
  type: 'attachment'
  attachments: AiAttachment[]
}

export interface AiSourceItem {
  id: string
  url: string
  title?: string
  favicon?: string
}

export interface AiSourcesPart {
  type: 'sources'
  sources: AiSourceItem[]
}

export type AiMessagePart = AiTextPart | AiReasoningPart | AiToolCallPart | AiAttachmentPart | AiSourcesPart

export interface AiSuggestion {
  id: string
  text: string
}

export interface AiChainStep {
  id: string
  kind: 'thinking' | 'tool'
  title: string
  body?: string
  status: 'active' | 'done' | 'error'
  durationMs?: number
}

export interface AiElementMessage {
  id: string
  role: AiElementMessageRole
  content: string
  createdAt?: number | string | Date
  name?: string
  avatar?: string
  status?: 'pending' | 'streaming' | 'complete' | 'error'
  parts?: AiMessagePart[]
}

export interface TxAiMessageProps extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  message: AiElementMessage
  markdown?: boolean
  compact?: boolean
  showAvatar?: boolean
  typingLabel?: string
  children?: ReactNode | ((props: { message: AiElementMessage }) => ReactNode)
  renderAvatar?: (props: { message: AiElementMessage }) => ReactNode
  renderMarkdown?: (props: { part: AiTextPart, message: AiElementMessage, streaming: boolean }) => ReactNode
  renderToolResult?: (props: { part: AiToolCallPart }) => ReactNode
  onOpenSource?: (source: AiSourceItem) => void
}

export type AiMessageProps = TxAiMessageProps

export const TxAiMessage = forwardRef<HTMLElement, TxAiMessageProps>((
  {
    message,
    markdown = true,
    compact = false,
    showAvatar = false,
    typingLabel = 'AI is typing',
    children,
    renderAvatar,
    renderMarkdown,
    renderToolResult,
    onOpenSource,
    className,
    ...rest
  },
  ref,
) => {
  const parts = useMemo<AiMessagePart[]>(() => message.parts ?? [], [message.parts])
  const hasParts = parts.length > 0

  const lastTextIndex = useMemo(() => {
    for (let index = parts.length - 1; index >= 0; index -= 1) {
      if (parts[index]?.type === 'text')
        return index
    }
    return -1
  }, [parts])

  const isPartStreaming = (index: number) =>
    message.status === 'streaming' && index === lastTextIndex

  const roleLabel = useMemo(() => {
    if (message.name)
      return message.name
    switch (message.role) {
      case 'assistant':
        return 'AI'
      case 'tool':
        return 'Tool'
      case 'system':
        return 'System'
      default:
        return 'You'
    }
  }, [message.name, message.role])

  const statusLabel = useMemo(() => {
    switch (message.status) {
      case 'pending':
        return 'Pending'
      case 'streaming':
        return 'Streaming'
      case 'error':
        return 'Error'
      default:
        return ''
    }
  }, [message.status])

  const customContent = typeof children === 'function' ? children({ message }) : children

  return (
    <article
      ref={ref}
      className={cn(
        'tx-ai-message',
        `tx-ai-message--${message.role}`,
        {
          'tx-ai-message--compact': compact,
          'tx-ai-message--with-avatar': showAvatar,
          'is-error': message.status === 'error',
        },
        className,
      )}
      data-role={message.role}
      {...rest}
    >
      {showAvatar && (
        <div className="tx-ai-message__avatar">
          {renderAvatar
            ? renderAvatar({ message })
            : message.avatar
              ? <img src={message.avatar} alt="" aria-hidden="true" />
              : <span aria-hidden="true">{roleLabel.slice(0, 1).toUpperCase()}</span>}
        </div>
      )}

      <div className="tx-ai-message__body">
        <header className="tx-ai-message__header">
          <span className="tx-ai-message__role">{roleLabel}</span>
          {statusLabel && <span className="tx-ai-message__status">{statusLabel}</span>}
        </header>

        <div className="tx-ai-message__content">
          {customContent !== undefined && customContent !== null
            ? customContent
            : (message.status === 'pending' || message.status === 'streaming') && !message.content && !hasParts
                ? (
                    <div
                      className="tx-ai-message__typing"
                      role="status"
                      aria-label={typingLabel}
                    >
                      <span />
                      <span />
                      <span />
                    </div>
                  )
                : hasParts
                  ? (
                      <div className="tx-ai-message__parts">
                        {parts.map((part, index) => {
                          if (part.type === 'text') {
                            return (
                              <div key={index} className="tx-ai-message__part tx-ai-message__part--text">
                                {renderMarkdown
                                  ? renderMarkdown({ part, message, streaming: isPartStreaming(index) })
                                  : markdown
                                    ? <TxMarkdownView content={part.text} />
                                    : <p>{part.text}</p>}
                              </div>
                            )
                          }
                          if (part.type === 'reasoning') {
                            return (
                              <div key={index} className="tx-ai-message__part tx-ai-message__part--reasoning">
                                <InternalReasoningDisclosure
                                  text={part.text}
                                  streaming={!part.done && message.status === 'streaming'}
                                  durationMs={part.durationMs}
                                />
                              </div>
                            )
                          }
                          if (part.type === 'tool-call') {
                            return (
                              <div
                                key={part.id || index}
                                className="tx-ai-message__part tx-ai-message__part--tool"
                                data-status={part.status}
                              >
                                <TxToolCallCard
                                  toolCall={part}
                                  renderResult={renderToolResult ? ({ toolCall }) => renderToolResult({ part: toolCall }) : undefined}
                                />
                              </div>
                            )
                          }
                          if (part.type === 'attachment') {
                            return (
                              <div key={index} className="tx-ai-message__part tx-ai-message__part--attachments">
                                <InternalAttachmentTray attachments={part.attachments} />
                              </div>
                            )
                          }
                          if (part.type === 'sources') {
                            return (
                              <div key={index} className="tx-ai-message__part tx-ai-message__part--sources">
                                <InternalSources sources={part.sources} onOpen={onOpenSource} />
                              </div>
                            )
                          }
                          return null
                        })}
                      </div>
                    )
                  : (
                      <div className={cn('tx-ai-message__response', { 'is-streaming': message.status === 'streaming' })}>
                        {markdown ? <TxMarkdownView content={message.content} /> : <p>{message.content}</p>}
                      </div>
                    )}
        </div>
      </div>
    </article>
  )
})

TxAiMessage.displayName = 'TxAiMessage'

export interface TxAiConversationProps extends Omit<HTMLAttributes<HTMLElement>, 'children'> {
  messages: AiElementMessage[]
  markdown?: boolean
  compact?: boolean
  emptyText?: string
  showAvatar?: boolean
  typingLabel?: string
  empty?: ReactNode
  renderMessage?: (props: { message: AiElementMessage }) => ReactNode
  renderAvatar?: (props: { message: AiElementMessage }) => ReactNode
  renderMarkdown?: (props: { part: AiTextPart, message: AiElementMessage, streaming: boolean }) => ReactNode
  renderToolResult?: (props: { part: AiToolCallPart }) => ReactNode
  onOpenSource?: (source: AiSourceItem) => void
}

export type AiConversationProps = TxAiConversationProps

export const TxAiConversation = forwardRef<HTMLElement, TxAiConversationProps>((
  {
    messages,
    markdown = true,
    compact = false,
    emptyText = 'No messages yet',
    showAvatar = false,
    typingLabel,
    empty,
    renderMessage,
    renderAvatar,
    renderMarkdown,
    renderToolResult,
    onOpenSource,
    className,
    ...rest
  },
  ref,
) => {
  const normalizedMessages = useMemo(
    () =>
      messages.filter(message =>
        message.content?.trim()
        || (message.parts?.length ?? 0) > 0
        || message.status === 'pending'
        || message.status === 'streaming',
      ),
    [messages],
  )

  return (
    <section
      ref={ref}
      className={cn('tx-ai-conversation', className)}
      aria-live="polite"
      {...rest}
    >
      {normalizedMessages.length === 0
        ? (
            empty ?? <p className="tx-ai-conversation__empty">{emptyText}</p>
          )
        : (
            <div className="tx-ai-conversation__list">
              {normalizedMessages.map(message => (
                <TxAiMessage
                  key={message.id}
                  message={message}
                  markdown={markdown}
                  compact={compact}
                  showAvatar={showAvatar}
                  typingLabel={typingLabel}
                  renderAvatar={renderAvatar}
                  renderMarkdown={renderMarkdown}
                  renderToolResult={renderToolResult}
                  onOpenSource={onOpenSource}
                >
                  {renderMessage ? () => renderMessage({ message }) : undefined}
                </TxAiMessage>
              ))}
            </div>
          )}
    </section>
  )
})

TxAiConversation.displayName = 'TxAiConversation'
