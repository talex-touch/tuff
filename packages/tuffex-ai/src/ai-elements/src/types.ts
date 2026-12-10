import type {
  AiAttachment,
  AiAttachmentFile,
  AiAttachmentImage,
  AiAttachmentPart,
} from '../../attachment-tray/src/types'
import type { AiSourceItem, AiSourcesPart } from '../../sources/src/types'
import type { AiToolCallPart } from '../../tool-call-card/src/types'

export type {
  AiAttachment,
  AiAttachmentFile,
  AiAttachmentImage,
  AiAttachmentPart,
  AiSourceItem,
  AiSourcesPart,
  AiToolCallPart,
}

export type AiElementMessageRole = 'user' | 'assistant' | 'system' | 'tool'

// ---------------------------------------------------------------------------
// Message parts. A message may carry a `parts` sequence for heterogeneous
// content (text, reasoning, tool calls, attachments); `content` stays as the
// plain-text summary/fallback so existing consumers keep working unchanged.
// ---------------------------------------------------------------------------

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

export type AiMessagePart = AiTextPart | AiReasoningPart | AiToolCallPart | AiAttachmentPart | AiSourcesPart

/** A follow-up the user can tap to send — rendered after a settled reply. */
export interface AiSuggestion {
  id: string
  text: string
}

/**
 * One step of a multi-step reasoning/tool sequence, derived by the consumer
 * from a message's parts (a thinking span or a tool call each become a step).
 */
export interface AiChainStep {
  id: string
  kind: 'thinking' | 'tool'
  title: string
  body?: string
  status: 'active' | 'done' | 'error'
  /** Wall time the step took; settled thinking steps render it as a quiet suffix. */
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
  /** When present, the content area renders these in order instead of `content`. */
  parts?: AiMessagePart[]
}

export interface AiMessageProps {
  message: AiElementMessage
  markdown?: boolean
  compact?: boolean
  showAvatar?: boolean
  /** Accessible name of the typing indicator. */
  typingLabel?: string
}

export interface AiConversationProps {
  messages: AiElementMessage[]
  markdown?: boolean
  compact?: boolean
  emptyText?: string
  showAvatar?: boolean
  /** Forwarded to each TxAiMessage: accessible name of the typing indicator. */
  typingLabel?: string
}
