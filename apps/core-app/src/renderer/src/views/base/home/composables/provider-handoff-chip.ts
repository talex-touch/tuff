import type { ConversationTurnMeta } from '~/modules/conversation/useHomeConversation'

export type ProviderHandoffChipKind = 'cli_switch' | 'provider_switch' | 'cli_recovery'
export type ProviderHandoffChipMode = 'portable' | 'delta' | 'pi_replay' | 'native'

export interface ProviderHandoffChipPresentation {
  kind: ProviderHandoffChipKind
  mode: ProviderHandoffChipMode
  label: string
  modeBadge?: string
  title?: string
}

type TranslateFn = (key: string, params?: Record<string, unknown>) => string

function resolveModeBadge(mode: ProviderHandoffChipMode, t: TranslateFn): string | undefined {
  if (mode === 'delta') return t('home.workspace.handoff.modeDelta')
  if (mode === 'portable') return t('home.workspace.handoff.modePortable')
  if (mode === 'pi_replay') return t('home.workspace.handoff.modePiReplay')
  return undefined
}

/**
 * Formats local-only provider/CLI switch or cold-recovery boundary metadata into a compact inline
 * timeline divider presentation for `HomeMessageRow`.
 */
export function describeProviderHandoffChip(
  meta: ConversationTurnMeta | undefined,
  t: TranslateFn
): ProviderHandoffChipPresentation | null {
  if (!meta) return null

  const handoff = meta.providerHandoff
  if (handoff) {
    const from = handoff.fromLabel?.trim() || ''
    const to = handoff.toLabel?.trim() || ''
    if (!to) return null

    const isRecovery = handoff.kind === 'cli_recovery' || (!from && Boolean(to))
    const label = isRecovery
      ? t('home.workspace.handoff.resumed', { to })
      : t('home.workspace.handoff.switched', { from, to })

    const titleParts: string[] = []
    if (handoff.fromModel && handoff.toModel && handoff.fromModel !== handoff.toModel) {
      titleParts.push(`${handoff.fromModel} → ${handoff.toModel}`)
    } else if (handoff.toModel) {
      titleParts.push(handoff.toModel)
    }
    if (typeof handoff.unsyncedCount === 'number' && handoff.unsyncedCount > 0) {
      titleParts.push(t('home.workspace.handoff.unsyncedTurns', { count: handoff.unsyncedCount }))
    }

    return {
      kind: isRecovery ? 'cli_recovery' : handoff.kind,
      mode: handoff.mode,
      label,
      modeBadge: resolveModeBadge(handoff.mode, t),
      ...(titleParts.length > 0 ? { title: titleParts.join(' · ') } : {})
    }
  }

  const cliSwitch = meta.cliSwitch
  if (cliSwitch) {
    const from = cliSwitch.from?.trim() || ''
    const to = cliSwitch.to?.trim() || ''
    if (!from || !to) return null
    if (from === to) {
      return {
        kind: 'cli_recovery',
        mode: cliSwitch.mode,
        label: t('home.workspace.handoff.resumed', { to }),
        modeBadge: resolveModeBadge(cliSwitch.mode, t)
      }
    }
    return {
      kind: 'cli_switch',
      mode: cliSwitch.mode,
      label: t('home.workspace.handoff.switched', { from, to }),
      modeBadge: resolveModeBadge(cliSwitch.mode, t)
    }
  }

  return null
}
