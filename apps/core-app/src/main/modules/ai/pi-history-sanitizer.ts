import { createHash } from 'node:crypto'

export interface ProviderApiIdentity {
  provider: string
  api: string
}

export interface SanitizedThinkingBlock {
  type: 'thinking'
  thinking: string
  thinkingSignature?: string
  encrypted_content?: string
  redacted?: boolean
}

export interface SanitizedTextBlock {
  type: 'text'
  text: string
  textSignature?: string
}

export interface SanitizedToolCallBlock {
  type: 'toolCall'
  id: string
  name: string
  arguments: Record<string, unknown>
  thoughtSignature?: string
}

export type SanitizedPiContentBlock =
  | SanitizedTextBlock
  | SanitizedThinkingBlock
  | SanitizedToolCallBlock

export interface SanitizedPiHistoryMessage {
  role: 'system' | 'user' | 'assistant' | 'toolResult'
  content: SanitizedPiContentBlock[]
  provider?: string
  api?: string
  model?: string
  toolCallId?: string
  toolName?: string
  steerId?: string
  sameFamily?: boolean
}

export interface PiHistorySanitizationStats {
  retainedThinkingBlocks: number
  strippedSignatures: number
  droppedRedactedBlocks: number
  downgradedThinkingBlocks: number
  normalizedToolCallIds: number
  skippedErroredTurns: number
  droppedOrphanedToolResults: number
}

export interface PiHistorySanitizationResult {
  messages: SanitizedPiHistoryMessage[]
  stats: PiHistorySanitizationStats
}

const RESPONSES_MODEL_MARKERS = ['gpt-5.2-pro', 'gpt-5.4-pro', 'gpt-5.5-pro', 'gpt-5.6', 'codex']
const SAFE_TOOL_CALL_ID_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/

const SIGNATURE_LIKE_KEYS = [
  'thinkingSignature',
  'thinking_signature',
  'thoughtSignature',
  'thought_signature',
  'encrypted_content',
  'encryptedContent',
  'signature',
  'textSignature',
  'reasoning_details',
  'reasoningDetails'
] as const

function toRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readNonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

function hasAnySignatureField(record: Record<string, unknown>): boolean {
  for (const key of SIGNATURE_LIKE_KEYS) {
    if (record[key] !== undefined && record[key] !== null && record[key] !== '') {
      return true
    }
  }
  return false
}

function normalizeCrossVendorToolCallId(rawId: string): string {
  if (SAFE_TOOL_CALL_ID_PATTERN.test(rawId)) return rawId
  const sanitized = rawId.replace(/[^a-zA-Z0-9_-]/g, '_').replace(/_+/g, '_')
  if (sanitized.length > 0 && sanitized.length <= 40 && SAFE_TOOL_CALL_ID_PATTERN.test(sanitized)) {
    const hash = createHash('sha256').update(rawId).digest('hex').slice(0, 12)
    return `${sanitized}_${hash}`.slice(0, 64)
  }
  const hash = createHash('sha256').update(rawId).digest('hex').slice(0, 32)
  return `call_${hash}`
}

function extractPlainReasoningText(block: Record<string, unknown>): string {
  const direct = [block.thinking, block.text, block.reasoning, block.reasoning_content]
  for (const candidate of direct) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      return candidate
    }
  }
  if (Array.isArray(block.summary)) {
    const summaryText = block.summary
      .flatMap((entry) => {
        if (typeof entry === 'string' && entry.trim()) return [entry]
        const rec = toRecord(entry)
        if (rec && typeof rec.text === 'string' && rec.text.trim()) return [rec.text]
        return []
      })
      .join('\n')
    if (summaryText.trim()) return summaryText
  }
  return ''
}

function sanitizeToolArguments(rawArgs: unknown, sameFamily: boolean): Record<string, unknown> {
  const record = toRecord(rawArgs)
  if (!record) return {}
  if (sameFamily) return { ...record }
  const cleaned: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record)) {
    if (
      key === 'thoughtSignature' ||
      key === 'thinkingSignature' ||
      key === 'encrypted_content' ||
      key === 'encryptedContent'
    ) {
      continue
    }
    cleaned[key] = value
  }
  return cleaned
}

/**
 * Resolves a canonical `(provider, api)` identity for thinking/signature compatibility checks.
 * Unknown or bridge-synthetic values resolve fail-closed to `{ provider: 'unknown', api: 'unknown' }`
 * so opaque signatures never leak across uncertain provider boundaries.
 */
export function resolveProviderApiFamily(input: {
  providerId?: string
  providerType?: string
  api?: string
  model?: string
  transport?: string
}): ProviderApiIdentity {
  const rawProvider = (input.providerId || input.providerType || '').trim().toLowerCase()
  const rawType = (input.providerType || '').trim().toLowerCase()
  const rawApi = (input.api || '').trim().toLowerCase()
  const rawModel = (input.model || '').trim().toLowerCase()
  const rawTransport = (input.transport || '').trim().toLowerCase()

  if (
    !rawProvider ||
    rawProvider === 'tuff' ||
    rawProvider === 'unknown' ||
    (rawApi === 'tuff-provider-bridge' && !rawType && rawProvider === 'tuff')
  ) {
    return { provider: 'unknown', api: 'unknown' }
  }

  // Anthropic / Claude Messages API family
  if (
    rawProvider === 'anthropic' ||
    rawType === 'anthropic' ||
    rawProvider === 'claude-config' ||
    rawProvider === 'claude-cli' ||
    rawProvider === 'claude' ||
    rawApi === 'anthropic-messages'
  ) {
    return { provider: 'anthropic', api: 'anthropic-messages' }
  }

  // Amazon Bedrock Converse family
  if (
    rawProvider === 'amazon-bedrock' ||
    rawProvider === 'bedrock' ||
    rawApi === 'bedrock-converse-stream'
  ) {
    return { provider: 'amazon-bedrock', api: 'bedrock-converse-stream' }
  }

  // Google Gemini / Vertex AI families (kept distinct because signatures do not interchange)
  if (rawProvider === 'google-vertex' || rawApi === 'google-vertex') {
    return { provider: 'google-vertex', api: 'google-vertex' }
  }
  if (
    rawProvider === 'google' ||
    rawProvider === 'gemini' ||
    rawProvider === 'gemini-cli' ||
    rawApi === 'google-generative-ai'
  ) {
    return { provider: 'google', api: 'google-generative-ai' }
  }

  // Azure OpenAI Responses family
  if (rawProvider === 'azure-openai-responses' || rawApi === 'azure-openai-responses') {
    return { provider: 'azure-openai', api: 'azure-openai-responses' }
  }

  // OpenAI / Codex family (Responses API vs Chat Completions API are distinct wire families)
  const isCodexResponsesProvider =
    rawProvider === 'openai-codex' ||
    rawProvider === 'codex-config' ||
    rawProvider === 'codex-cli' ||
    rawProvider === 'codex'
  const explicitlyChatCompletions =
    rawApi === 'openai-completions' ||
    rawTransport === 'chat-completions' ||
    rawTransport === 'completions'
  const prefersResponsesApi =
    !explicitlyChatCompletions &&
    (rawApi === 'openai-responses' ||
      rawApi === 'openai-codex-responses' ||
      rawTransport === 'responses' ||
      isCodexResponsesProvider ||
      RESPONSES_MODEL_MARKERS.some((marker) => rawModel.includes(marker)))

  if (
    rawProvider === 'openai' ||
    rawType === 'openai' ||
    isCodexResponsesProvider ||
    rawApi === 'openai-responses' ||
    rawApi === 'openai-codex-responses'
  ) {
    return {
      provider: 'openai',
      api: prefersResponsesApi ? 'openai-responses' : 'openai-completions'
    }
  }

  if (rawProvider === 'deepseek' || rawType === 'deepseek') {
    return { provider: 'deepseek', api: 'openai-completions' }
  }

  if (rawProvider === 'siliconflow' || rawType === 'siliconflow') {
    return { provider: 'siliconflow', api: 'openai-completions' }
  }

  if (rawProvider === 'local' || rawType === 'local') {
    return { provider: 'local', api: 'openai-completions' }
  }

  if (rawProvider === 'nexus') {
    return {
      provider: 'nexus',
      api: rawApi && rawApi !== 'tuff-provider-bridge' ? rawApi : 'nexus'
    }
  }

  const resolvedApi =
    rawApi && rawApi !== 'tuff-provider-bridge'
      ? rawApi
      : prefersResponsesApi
        ? 'openai-responses'
        : 'openai-completions'

  return {
    provider: rawProvider,
    api: resolvedApi
  }
}

export function isSameProviderApiFamily(
  source: ProviderApiIdentity,
  target: ProviderApiIdentity
): boolean {
  if (
    source.provider === 'unknown' ||
    source.api === 'unknown' ||
    target.provider === 'unknown' ||
    target.api === 'unknown'
  ) {
    return false
  }
  return source.provider === target.provider && source.api === target.api
}

/**
 * Sanitizes Pi agent conversation history before dispatching to `targetFamily`:
 * - Within the same `(provider, api)` family: retains `thinking` blocks + `thinkingSignature` /
 *   `encrypted_content` / `redacted` flags and `toolCall.thoughtSignature` for native replay.
 * - Across different `(provider, api)` families:
 *   1. Drops `redacted` / `redacted_thinking` / encrypted-only reasoning blocks.
 *   2. Strips all vendor-private opaque signatures (`thinkingSignature`, `thoughtSignature`,
 *      `encrypted_content`, `textSignature`, `reasoning_details`).
 *   3. Cleanly downgrades non-empty visible thinking text to plain `text` blocks without metadata.
 *   4. Deterministically normalizes incompatible cross-vendor `toolCall.id` values and remaps
 *      matching `toolResult.toolCallId`.
 *   5. Skips errored or aborted assistant turns so incomplete reasoning/tool chains never cause 400s.
 */
export function sanitizePiHistoryMessagesForTarget(
  rawMessages: readonly unknown[],
  targetFamily: ProviderApiIdentity
): PiHistorySanitizationResult {
  const stats: PiHistorySanitizationStats = {
    retainedThinkingBlocks: 0,
    strippedSignatures: 0,
    droppedRedactedBlocks: 0,
    downgradedThinkingBlocks: 0,
    normalizedToolCallIds: 0,
    skippedErroredTurns: 0,
    droppedOrphanedToolResults: 0
  }

  const toolCallIdMap = new Map<string, string>()
  const skippedToolCallIds = new Set<string>()
  const emittedRawToolCallIds = new Set<string>()
  const messages: SanitizedPiHistoryMessage[] = []

  for (const raw of rawMessages) {
    const msg = toRecord(raw)
    if (!msg || typeof msg.role !== 'string') continue

    const role = msg.role
    if (role !== 'system' && role !== 'user' && role !== 'assistant' && role !== 'toolResult') {
      continue
    }

    if (role === 'assistant') {
      if (msg.stopReason === 'error' || msg.stopReason === 'aborted') {
        stats.skippedErroredTurns += 1
        if (Array.isArray(msg.content)) {
          for (const rawBlock of msg.content) {
            const block = toRecord(rawBlock)
            if (block && block.type === 'toolCall') {
              const skippedId = readNonEmptyString(block.id)
              if (skippedId) skippedToolCallIds.add(skippedId)
            }
          }
        }
        continue
      }

      const sourceProvider = readNonEmptyString(msg.provider)
      const sourceApi = readNonEmptyString(msg.api)
      const sourceModel = readNonEmptyString(msg.model)
      const sourceFamily = resolveProviderApiFamily({
        providerId: sourceProvider,
        api: sourceApi,
        model: sourceModel
      })
      const sameFamily = isSameProviderApiFamily(sourceFamily, targetFamily)

      const contentBlocks: SanitizedPiContentBlock[] = []
      const rawContent = msg.content

      if (typeof rawContent === 'string') {
        if (rawContent.length > 0) {
          contentBlocks.push({ type: 'text', text: rawContent })
        }
      } else if (Array.isArray(rawContent)) {
        for (const rawBlock of rawContent) {
          if (typeof rawBlock === 'string') {
            if (rawBlock.length > 0) contentBlocks.push({ type: 'text', text: rawBlock })
            continue
          }
          const block = toRecord(rawBlock)
          if (!block) continue
          const blockType = typeof block.type === 'string' ? block.type : ''

          if (blockType === 'text') {
            const text = typeof block.text === 'string' ? block.text : ''
            const textSignature = readNonEmptyString(block.textSignature)
            if (!sameFamily && (textSignature || readNonEmptyString(block.thoughtSignature))) {
              stats.strippedSignatures += 1
            }
            contentBlocks.push({
              type: 'text',
              text,
              ...(sameFamily && textSignature ? { textSignature } : {})
            })
            continue
          }

          if (
            blockType === 'thinking' ||
            blockType === 'reasoning' ||
            blockType === 'redacted_thinking'
          ) {
            const isRedacted = blockType === 'redacted_thinking' || block.redacted === true
            const thinkingSignature =
              readNonEmptyString(block.thinkingSignature) ??
              readNonEmptyString(block.thinking_signature) ??
              readNonEmptyString(block.signature) ??
              readNonEmptyString(block.thoughtSignature) ??
              readNonEmptyString(block.thought_signature) ??
              (blockType === 'redacted_thinking' ? readNonEmptyString(block.data) : undefined)
            const encryptedContent =
              readNonEmptyString(block.encrypted_content) ??
              readNonEmptyString(block.encryptedContent)
            const plainThinking = extractPlainReasoningText(block)

            if (sameFamily) {
              if (isRedacted || thinkingSignature || encryptedContent || plainThinking.trim()) {
                contentBlocks.push({
                  type: 'thinking',
                  thinking: plainThinking,
                  ...(thinkingSignature ? { thinkingSignature } : {}),
                  ...(encryptedContent ? { encrypted_content: encryptedContent } : {}),
                  ...(isRedacted ? { redacted: true } : {})
                })
                stats.retainedThinkingBlocks += 1
              }
              continue
            }

            // Cross-vendor boundary: drop redacted/encrypted-only reasoning and strip all signatures.
            if (isRedacted || (encryptedContent && !plainThinking.trim())) {
              stats.droppedRedactedBlocks += 1
              if (thinkingSignature || encryptedContent || hasAnySignatureField(block)) {
                stats.strippedSignatures += 1
              }
              continue
            }

            if (thinkingSignature || encryptedContent || hasAnySignatureField(block)) {
              stats.strippedSignatures += 1
            }
            if (plainThinking.trim().length > 0) {
              contentBlocks.push({
                type: 'text',
                text: plainThinking
              })
              stats.downgradedThinkingBlocks += 1
            }
            continue
          }

          if (blockType === 'toolCall') {
            const rawId = readNonEmptyString(block.id)
            const name = readNonEmptyString(block.name)
            if (!rawId || !name) continue
            const thoughtSignature =
              readNonEmptyString(block.thoughtSignature) ??
              readNonEmptyString(block.thought_signature)
            let normalizedId = rawId
            if (!sameFamily) {
              if (thoughtSignature || hasAnySignatureField(block)) {
                stats.strippedSignatures += 1
              }
              const candidateId = normalizeCrossVendorToolCallId(rawId)
              if (candidateId !== rawId) {
                toolCallIdMap.set(rawId, candidateId)
                normalizedId = candidateId
                stats.normalizedToolCallIds += 1
              }
            }
            emittedRawToolCallIds.add(rawId)
            contentBlocks.push({
              type: 'toolCall',
              id: normalizedId,
              name,
              arguments: sanitizeToolArguments(block.arguments, sameFamily),
              ...(sameFamily && thoughtSignature ? { thoughtSignature } : {})
            })
            continue
          }

          // Never JSON.stringify unknown vendor-private blocks (e.g. encrypted reasoning envelopes)
          // across providers; ignore opaque non-standard blocks fail-closed.
          if (!sameFamily && hasAnySignatureField(block)) {
            stats.strippedSignatures += 1
          }
        }
      }

      // Omit empty assistant turns whose only content was stripped/dropped (e.g. redacted_thinking
      // crossing vendor boundaries) so Anthropic/OpenAI/Gemini never reject empty assistant blocks.
      if (contentBlocks.length === 0) {
        continue
      }

      messages.push({
        role: 'assistant',
        content: contentBlocks,
        ...(sourceProvider ? { provider: sourceProvider } : {}),
        ...(sourceApi ? { api: sourceApi } : {}),
        ...(sourceModel ? { model: sourceModel } : {}),
        sameFamily
      })
      continue
    }

    if (role === 'toolResult') {
      const rawToolCallId = readNonEmptyString(msg.toolCallId)
      // Drop orphaned toolResult messages referencing errored/aborted/dropped assistant turns or
      // missing an emitted matching assistant toolCall to prevent provider HTTP 400 errors.
      if (
        !rawToolCallId ||
        skippedToolCallIds.has(rawToolCallId) ||
        !emittedRawToolCallIds.has(rawToolCallId)
      ) {
        stats.droppedOrphanedToolResults += 1
        continue
      }
      const mappedToolCallId = toolCallIdMap.get(rawToolCallId) ?? rawToolCallId
      const contentBlocks: SanitizedPiContentBlock[] = []
      const rawContent = msg.content
      if (typeof rawContent === 'string') {
        contentBlocks.push({ type: 'text', text: rawContent })
      } else if (Array.isArray(rawContent)) {
        for (const rawBlock of rawContent) {
          if (typeof rawBlock === 'string') {
            if (rawBlock.length > 0) contentBlocks.push({ type: 'text', text: rawBlock })
            continue
          }
          const block = toRecord(rawBlock)
          if (!block) continue
          if (block.type === 'text' && typeof block.text === 'string') {
            contentBlocks.push({ type: 'text', text: block.text })
          }
        }
      }
      messages.push({
        role: 'toolResult',
        content: contentBlocks,
        ...(mappedToolCallId ? { toolCallId: mappedToolCallId } : {}),
        ...(readNonEmptyString(msg.toolName) ? { toolName: readNonEmptyString(msg.toolName) } : {})
      })
      continue
    }

    // system / user message
    const contentBlocks: SanitizedPiContentBlock[] = []
    const rawContent = msg.content
    if (typeof rawContent === 'string') {
      contentBlocks.push({ type: 'text', text: rawContent })
    } else if (Array.isArray(rawContent)) {
      for (const rawBlock of rawContent) {
        if (typeof rawBlock === 'string') {
          if (rawBlock.length > 0) contentBlocks.push({ type: 'text', text: rawBlock })
          continue
        }
        const block = toRecord(rawBlock)
        if (!block) continue
        if (block.type === 'text' && typeof block.text === 'string') {
          contentBlocks.push({ type: 'text', text: block.text })
        }
      }
    }
    const steerId = readNonEmptyString(msg.steerId)
    messages.push({
      role,
      content: contentBlocks,
      ...(steerId ? { steerId } : {})
    })
  }

  return { messages, stats }
}
