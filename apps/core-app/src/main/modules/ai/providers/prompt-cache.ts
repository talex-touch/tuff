import type { IntelligenceMessage } from '@talex-touch/tuff-intelligence'
import { createHash } from 'node:crypto'

export const ANTHROPIC_EPHEMERAL_CACHE_CONTROL = { type: 'ephemeral' } as const

/**
 * Recursively sorts plain-object keys in locale-independent UTF-16 code-unit order so JSON
 * serialization is byte-identical across turns and processes for KV/prompt cache alignment.
 */
export function canonicalizeJsonValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== 'object') {
    return value
  }
  if (seen.has(value)) {
    return value
  }
  seen.add(value)
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item, seen)) as unknown as T
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    return value
  }
  const source = value as Record<string, unknown>
  const keys = Object.keys(source).sort((left, right) =>
    left < right ? -1 : left > right ? 1 : 0
  )
  const sorted: Record<string, unknown> = {}
  for (const key of keys) {
    const entry = source[key]
    if (entry !== undefined) {
      sorted[key] = canonicalizeJsonValue(entry, seen)
    }
  }
  return sorted as T
}

export function extractLeadingSystemPrompt(messages: readonly IntelligenceMessage[]): string {
  const parts: string[] = []
  for (const message of messages) {
    if (message.role !== 'system') break
    if (message.content) parts.push(message.content)
  }
  return parts.join('\n\n')
}

export interface NormalizedPrefixConversation {
  /** Byte-stable leading system prompt at prefix 0 (never includes mid-conversation system turns). */
  leadingSystem: string | null
  /** Conversation turns after the leading system prefix; mid-turn system blocks are kept as user `<context>`. */
  turns: IntelligenceMessage[]
}

/**
 * Splits a message list into a cache-stable leading system prompt (prefix 0) and subsequent
 * conversation turns. Any mid-conversation `role: 'system'` message is NEVER hoisted back into
 * prefix 0 (which would invalidate the KV cache on every turn); instead it is attached as a
 * structured `<context>` block on the next user turn (or emitted as a user turn if trailing).
 */
export function normalizePrefixConversation(
  messages: readonly IntelligenceMessage[]
): NormalizedPrefixConversation {
  let cursor = 0
  const leadingSystemParts: string[] = []
  while (cursor < messages.length && messages[cursor]!.role === 'system') {
    leadingSystemParts.push(messages[cursor]!.content)
    cursor += 1
  }

  const turns: IntelligenceMessage[] = []
  const pendingContextBlocks: string[] = []

  const wrapContext = (blocks: readonly string[]): string =>
    `<context>\n${blocks.join('\n\n')}\n</context>`

  for (let index = cursor; index < messages.length; index += 1) {
    const message = messages[index]!
    if (message.role === 'system') {
      const trimmed = message.content.trim()
      if (trimmed) pendingContextBlocks.push(trimmed)
      continue
    }

    if (message.role === 'user' && pendingContextBlocks.length > 0) {
      const contextPrefix = wrapContext(pendingContextBlocks.splice(0))
      const body = message.content.trim()
      turns.push({
        ...message,
        content: body ? `${contextPrefix}\n\n${message.content}` : contextPrefix
      })
      continue
    }

    turns.push(message)
  }

  if (pendingContextBlocks.length > 0) {
    const contextBlock = wrapContext(pendingContextBlocks)
    const lastTurn = turns.at(-1)
    if (lastTurn && lastTurn.role === 'user') {
      const body = lastTurn.content.trim()
      turns[turns.length - 1] = {
        ...lastTurn,
        content: body ? `${contextBlock}\n\n${lastTurn.content}` : contextBlock
      }
    } else {
      turns.push({ role: 'user', content: contextBlock })
    }
  }

  return {
    leadingSystem: leadingSystemParts.length > 0 ? leadingSystemParts.join('\n\n') : null,
    turns
  }
}

/**
 * Computes a deterministic `prompt_cache_key` for OpenAI Chat Completions / Responses APIs
 * from the static prefix tuple `(providerId, model, leadingSystem, canonicalTools)`.
 * Returns `undefined` when there is neither a leading system prompt nor tools so bare turns
 * send zero extra wire fields.
 */
export function buildPromptCacheKey(params: {
  providerId: string
  model: string
  messages: readonly IntelligenceMessage[]
  tools?: readonly unknown[]
}): string | undefined {
  const leadingSystem = extractLeadingSystemPrompt(params.messages)
  const toolCount = params.tools?.length ?? 0
  if (!leadingSystem && toolCount === 0) {
    return undefined
  }
  const hash = createHash('sha256')
    .update(
      JSON.stringify({
        v: 1,
        providerId: params.providerId,
        model: params.model,
        system: leadingSystem,
        tools: toolCount > 0 ? canonicalizeJsonValue(params.tools) : []
      })
    )
    .digest('hex')
    .slice(0, 32)
  return `tuff-pc-${hash}`
}

export function hashSecretForPoolKey(secret: string | undefined): string {
  if (!secret) return 'none'
  return createHash('sha256').update(secret).digest('hex').slice(0, 16)
}
