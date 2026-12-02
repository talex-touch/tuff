export interface TxAiAttachmentImage {
  kind: 'image'
  id: string
  url: string
  name?: string
  width?: number
  height?: number
}

export interface TxAiAttachmentFile {
  kind: 'file'
  id: string
  name: string
  size?: number
  mime?: string
}

export type TxAiAttachment = (TxAiAttachmentImage | TxAiAttachmentFile) & {
  /** 0–1; only meaningful while uploading. */
  progress?: number
  uploading?: boolean
}

export interface TxAiSourceItem {
  id: string
  url: string
  title?: string
  favicon?: string
}

export interface TxAiSuggestion {
  id: string
  text: string
}

export interface TxAiChainStep {
  id: string
  kind: 'thinking' | 'tool'
  title: string
  body?: string
  status: 'active' | 'done' | 'error'
  /** Wall time the step took; settled thinking steps render it as a quiet suffix. */
  durationMs?: number
}
