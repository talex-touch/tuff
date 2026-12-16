import type { TxTone } from '@talex-touch/tuffex-v1-machines'

export type TxV1ChatRole = 'user' | 'assistant' | 'system' | 'tool'
export type TxV1ChatStatus = 'idle' | 'streaming' | 'complete' | 'error'
export type TxV1ToolCallStatus = 'pending' | 'running' | 'success' | 'error'
export type TxV1ThinkingStatus = 'thinking' | 'done'

export function resolveToolStatusTone(status: TxV1ToolCallStatus): TxTone {
  switch (status) {
    case 'running':
      return 'info'
    case 'success':
      return 'success'
    case 'error':
      return 'danger'
    case 'pending':
    default:
      return 'neutral'
  }
}

export function resolveChatRoleTone(role: TxV1ChatRole): TxTone {
  switch (role) {
    case 'user':
      return 'primary'
    case 'assistant':
      return 'info'
    case 'tool':
      return 'warning'
    case 'system':
    default:
      return 'neutral'
  }
}

export function formatDurationMs(durationMs: number | undefined): string | null {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0)
    return null
  if (durationMs < 1000)
    return `${Math.round(durationMs)}ms`
  return `${(durationMs / 1000).toFixed(2)}s`
}

export function formatToolPayload(value: unknown, maxLength = 4000): string {
  if (value === undefined)
    return ''
  if (typeof value === 'string') {
    return value.length > maxLength ? `${value.slice(0, maxLength)}…` : value
  }
  const seen = new WeakSet<object>()
  try {
    const serialized = JSON.stringify(
      value,
      (_key, current: unknown) => {
        if (typeof current === 'object' && current !== null) {
          if (seen.has(current))
            return '[Circular]'
          seen.add(current)
        }
        return current
      },
      2,
    )
    if (!serialized)
      return String(value)
    return serialized.length > maxLength ? `${serialized.slice(0, maxLength)}…` : serialized
  }
  catch {
    return String(value)
  }
}

export interface ComposerKeyDownCheck {
  readonly key: string
  readonly shiftKey: boolean
  readonly isComposing?: boolean
  readonly submitOnEnter: boolean
  readonly streaming: boolean
  readonly disabled: boolean
  readonly text: string
}

export function resolveComposerKeyAction(check: ComposerKeyDownCheck): 'submit' | 'stop' | 'none' {
  if (check.disabled)
    return 'none'
  if (check.key === 'Escape' && check.streaming)
    return 'stop'
  if (
    check.key === 'Enter'
    && !check.shiftKey
    && !check.isComposing
    && check.submitOnEnter
    && !check.streaming
    && check.text.trim().length > 0
  ) {
    return 'submit'
  }
  return 'none'
}
