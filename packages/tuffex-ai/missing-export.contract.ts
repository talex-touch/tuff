import type { AgentsListGroup } from './src/agents/index'
import type { ChatMessageAttachment, ChatMessageAttachmentImage, ChatMessageRole } from './src/chat/index'

export type AiMissingExportContract = [
  AgentsListGroup<unknown>,
  ChatMessageAttachment,
  ChatMessageAttachmentImage,
  ChatMessageRole,
]
