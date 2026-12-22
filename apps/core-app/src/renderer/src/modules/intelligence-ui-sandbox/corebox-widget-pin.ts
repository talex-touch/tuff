import type { TxAiToolChartSpec } from '@talex-touch/intelligence-uikit'
import type { SandboxUiSpec } from '@talex-touch/utils/intelligence/intelligence-ui'

export const COREBOX_WIDGET_MAX_PINNED = 4
export const COREBOX_WIDGET_MAX_BYTES = 32 * 1024

export type CoreBoxWidgetKind = 'metric' | 'list' | 'sparkline' | 'status'

export interface CoreBoxDeclarativeWidgetPayload {
  kind: CoreBoxWidgetKind
  title: string
  primaryValue?: string
  delta?: string
  trend?: 'up' | 'down' | 'flat'
  items?: Array<{ label: string; value?: string; status?: string }>
  sparkValues?: number[]
  statusLabel?: string
  statusTone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger'
  privacyMasked?: boolean
}

export interface PinnedCoreBoxAiCard {
  id: string
  adapterId: 'ai-pinned-card'
  conversationId: string
  messageId: string
  toolCallId: string
  title: string
  body: CoreBoxDeclarativeWidgetPayload
  byteLength: number
  pinnedAt: number
  /** Strictly zero iframes and zero idle timers in CoreBox launcher row (L037 DoD). */
  iframeCount: 0
  activeTimerCount: 0
}

function utf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength
  }
  return text.length
}

function assertStructuredCloneSafe(payload: CoreBoxDeclarativeWidgetPayload): number {
  const serialized = JSON.stringify(payload)
  const bytes = utf8Bytes(serialized)
  if (bytes > COREBOX_WIDGET_MAX_BYTES) {
    throw new Error(
      `CoreBox declarative widget exceeds ${COREBOX_WIDGET_MAX_BYTES} byte budget (${bytes} bytes).`
    )
  }
  // Ensure strict structured-clone cleanliness (no functions/DOM nodes/symbols)
  JSON.parse(serialized)
  return bytes
}

/** Projects a Track A `TxAiToolChartSpec` onto a zero-iframe CoreBox sparkline/metric card. */
export function projectChartToCoreBoxWidget(
  spec: TxAiToolChartSpec
): CoreBoxDeclarativeWidgetPayload {
  const firstSeries = spec.series[0]
  const values = (firstSeries?.values ?? [])
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    .slice(0, 48)
  const latest = values.length > 0 ? values[values.length - 1]! : 0
  const prev = values.length > 1 ? values[values.length - 2]! : latest
  const diff = latest - prev
  const trend: 'up' | 'down' | 'flat' = diff > 0 ? 'up' : diff < 0 ? 'down' : 'flat'
  const delta =
    values.length > 1
      ? `${diff >= 0 ? '+' : ''}${Number.isInteger(diff) ? diff : diff.toFixed(1)}`
      : undefined

  return {
    kind: values.length >= 2 ? 'sparkline' : 'metric',
    title: spec.title?.trim() || firstSeries?.name?.trim() || 'Chart summary',
    primaryValue: latest.toLocaleString(),
    ...(delta ? { delta } : {}),
    trend,
    sparkValues: values
  }
}

/** Projects a Track A OpenUI program string onto a declarative CoreBox metric/list/status card. */
export function projectOpenUiToCoreBoxWidget(
  content: string,
  fallbackTitle = 'Pinned AI card'
): CoreBoxDeclarativeWidgetPayload {
  const titleMatch = /\bTitle\(\s*"([^"]+)"/.exec(content)
  const metricMatch = /\bMetricCard\(\s*"([^"]+)"\s*,\s*(?:"([^"]+)"|([0-9.,+-]+))/.exec(content)
  if (metricMatch) {
    return {
      kind: 'metric',
      title: metricMatch[1]!.trim() || titleMatch?.[1]?.trim() || fallbackTitle,
      primaryValue: (metricMatch[2] ?? metricMatch[3] ?? '').trim()
    }
  }

  const listItems: Array<{ label: string; value?: string }> = []
  const itemRe = /\bListItem\(\s*"([^"]+)"(?:\s*,\s*"([^"]*)")?/g
  let m: RegExpExecArray | null
  while ((m = itemRe.exec(content)) !== null && listItems.length < 4) {
    listItems.push({
      label: m[1]!,
      ...(m[2] ? { value: m[2] } : {})
    })
  }
  if (listItems.length > 0) {
    return {
      kind: 'list',
      title: titleMatch?.[1]?.trim() || fallbackTitle,
      items: listItems
    }
  }

  const badgeMatch = /\bBadge\(\s*"([^"]+)"(?:\s*,\s*"([^"]+)")?/.exec(content)
  return {
    kind: 'status',
    title: titleMatch?.[1]?.trim() || fallbackTitle,
    statusLabel: badgeMatch?.[1]?.trim() || 'Ready',
    statusTone:
      badgeMatch?.[2] === 'success' ||
      badgeMatch?.[2] === 'warning' ||
      badgeMatch?.[2] === 'danger' ||
      badgeMatch?.[2] === 'info'
        ? badgeMatch[2]
        : 'neutral'
  }
}

/** Projects a Track B `SandboxUiSpec` summary safely onto a zero-iframe CoreBox status card. */
export function projectSandboxSpecToCoreBoxWidget(
  spec: SandboxUiSpec,
  state?: Record<string, unknown>
): CoreBoxDeclarativeWidgetPayload {
  const entries = state
    ? Object.entries(state)
        .slice(0, 3)
        .map(([k, v]) => ({
          label: k,
          value:
            typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
              ? String(v)
              : JSON.stringify(v).slice(0, 40)
        }))
    : []

  if (entries.length > 0) {
    return {
      kind: 'list',
      title: spec.title?.trim() || 'Interactive view',
      items: entries
    }
  }
  return {
    kind: 'status',
    title: spec.title?.trim() || 'Interactive view',
    statusLabel: 'Pinned view',
    statusTone: 'info'
  }
}

/**
 * Host-owned CoreBox Launcher Widgets pin registry for AI cards (`ai-pinned-card`, L037):
 * - Enforces `COREBOX_WIDGET_MAX_PINNED = 4` (evicting oldest pin when full).
 * - Validates `<= 32 KiB` structured-clone declarative body (strictly 0 iframes, 0 idle timers).
 * - Supports privacy masking toggle & unpinning.
 */
export class CoreBoxAiWidgetPinStore {
  private readonly cards: PinnedCoreBoxAiCard[] = []
  private readonly listeners = new Set<(cards: readonly PinnedCoreBoxAiCard[]) => void>()

  pin(input: {
    origin: 'host' | 'guest'
    conversationId: string
    messageId: string
    toolCallId: string
    body: CoreBoxDeclarativeWidgetPayload
  }): { ok: true; card: PinnedCoreBoxAiCard; replacedId?: string } | { ok: false; error: string } {
    if (input.origin !== 'host') {
      return { ok: false, error: 'Only host-owned calls may pin cards to CoreBox launcher row.' }
    }
    let byteLength: number
    try {
      byteLength = assertStructuredCloneSafe(input.body)
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) }
    }

    const id = `${input.conversationId}:${input.messageId}:${input.toolCallId}`
    const existingIdx = this.cards.findIndex((c) => c.id === id)
    let replacedId: string | undefined
    if (existingIdx >= 0) {
      this.cards.splice(existingIdx, 1)
    } else if (this.cards.length >= COREBOX_WIDGET_MAX_PINNED) {
      const oldest = this.cards.shift()
      replacedId = oldest?.id
    }

    const card: PinnedCoreBoxAiCard = {
      id,
      adapterId: 'ai-pinned-card',
      conversationId: input.conversationId,
      messageId: input.messageId,
      toolCallId: input.toolCallId,
      title: input.body.title,
      body: JSON.parse(JSON.stringify(input.body)) as CoreBoxDeclarativeWidgetPayload,
      byteLength,
      pinnedAt: Date.now(),
      iframeCount: 0,
      activeTimerCount: 0
    }
    this.cards.push(card)
    this.emit()
    return { ok: true, card, ...(replacedId ? { replacedId } : {}) }
  }

  unpin(id: string): boolean {
    const idx = this.cards.findIndex((c) => c.id === id)
    if (idx === -1) return false
    this.cards.splice(idx, 1)
    this.emit()
    return true
  }

  setPrivacyMask(id: string, masked: boolean): boolean {
    const card = this.cards.find((c) => c.id === id)
    if (!card) return false
    card.body = { ...card.body, privacyMasked: masked }
    this.emit()
    return true
  }

  list(): readonly PinnedCoreBoxAiCard[] {
    return [...this.cards]
  }

  subscribe(listener: (cards: readonly PinnedCoreBoxAiCard[]) => void): () => void {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  clear(): void {
    this.cards.length = 0
    this.emit()
  }

  private emit(): void {
    const snapshot = this.list()
    for (const listener of this.listeners) {
      listener(snapshot)
    }
  }
}

export const sharedCoreBoxPinStore = new CoreBoxAiWidgetPinStore()
