import type { AiToolCallPart } from '@talex-touch/tuffex-ai/ai-elements'

export type UiMcpFailureReason = 'server-unavailable' | 'tool-failed'

type TranslateFn = (key: string) => string

export interface McpToolFailurePresentation {
  reason: UiMcpFailureReason
  badge: string
  hint: string
}

/**
 * Classifies an MCP failure string (`MCP_SERVER_UNAVAILABLE:` / `MCP_TOOL_FAILED:`) or its
 * translated `home.toolErrors.*` wording so tool result cards and activity panels can
 * distinguish server disconnect states from tool execution errors.
 */
export function resolveMcpToolFailureReason(
  rawError: string | undefined,
  translatedError?: string,
  t?: TranslateFn
): UiMcpFailureReason | undefined {
  if (typeof rawError === 'string') {
    if (rawError.startsWith('MCP_SERVER_UNAVAILABLE:')) return 'server-unavailable'
    if (rawError.startsWith('MCP_TOOL_FAILED:')) return 'tool-failed'
  }
  if (typeof translatedError === 'string') {
    if (translatedError.startsWith('MCP_SERVER_UNAVAILABLE:')) return 'server-unavailable'
    if (translatedError.startsWith('MCP_TOOL_FAILED:')) return 'tool-failed'
    if (t) {
      if (translatedError === t('home.toolErrors.mcpServerUnavailable')) {
        return 'server-unavailable'
      }
      if (translatedError === t('home.toolErrors.mcpToolFailed')) {
        return 'tool-failed'
      }
    }
  }
  return undefined
}

export function describeMcpToolFailurePresentation(
  rawError: string | undefined,
  translatedError: string | undefined,
  t: TranslateFn
): McpToolFailurePresentation | undefined {
  const reason = resolveMcpToolFailureReason(rawError, translatedError, t)
  if (!reason) return undefined
  if (reason === 'server-unavailable') {
    return {
      reason,
      badge: t('home.toolErrors.mcpServerUnavailableBadge'),
      hint: t('home.toolErrors.mcpServerUnavailableHint')
    }
  }
  return {
    reason,
    badge: t('home.toolErrors.mcpToolFailedBadge'),
    hint: t('home.toolErrors.mcpToolFailedHint')
  }
}

export function isMcpFailureToolPart(
  part: AiToolCallPart,
  rawParts: readonly { type?: string; id?: string; error?: string }[] | undefined,
  t: TranslateFn
): boolean {
  if (part.status !== 'error') return false
  const raw = rawParts?.find((entry) => entry.type === 'tool-call' && entry.id === part.id)?.error
  return Boolean(resolveMcpToolFailureReason(raw, part.error, t))
}
