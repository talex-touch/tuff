export interface AiSourceItem {
  id: string
  url: string
  title?: string
  favicon?: string
}

/** References backing an answer — web results, MCP resources, cited files. */
export interface AiSourcesPart {
  type: 'sources'
  sources: AiSourceItem[]
}
