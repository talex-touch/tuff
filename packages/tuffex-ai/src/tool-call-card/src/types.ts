export interface AiToolCallPart {
  type: 'tool-call'
  id: string
  name: string
  status: 'pending' | 'running' | 'done' | 'error'
  /** One-line summary shown in the collapsed header. */
  summary?: string
  /** Serialized input summary. */
  input?: string
  /** Result text — the fallback rendering when no widget surface is mounted. */
  output?: string
  error?: string
  /** Streaming log region while running. */
  logs?: string
  /** Wall time the call took, set once it settles; the card's footer shows it. */
  durationMs?: number
  /**
   * Set once an interactive result (a rendered form) has been answered.
   * Lives on the part rather than in host session state so it persists with
   * the conversation — a reloaded thread must not re-offer a spent form.
   */
  submitted?: boolean
}
