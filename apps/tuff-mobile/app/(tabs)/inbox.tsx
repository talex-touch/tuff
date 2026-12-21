import type { HumanInboxItem } from '@/protocol/types'
import { Ionicons } from '@expo/vector-icons'
import { useRouter } from 'expo-router'
import React, { useMemo, useState } from 'react'
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'
import { useCompanionStore } from '@/stores/companion'

export default function InboxTabScreen() {
  const router = useRouter()
  const theme = useTuffTheme()
  const { t } = useI18n()

  const activeHost = useCompanionStore(s => s.activeHost)
  const inboxItems = useCompanionStore(s => s.inboxItems)
  const resolveInboxItem = useCompanionStore(s => s.resolveInboxItem)
  const selectSession = useCompanionStore(s => s.selectSession)
  const connectDemo = useCompanionStore(s => s.connectDemo)

  const [filter, setFilter] = useState<'pending' | 'resolved'>('pending')
  const [rememberMap, setRememberMap] = useState<Record<string, boolean>>({})
  const [customDraftMap, setCustomDraftMap] = useState<Record<string, string>>({})
  const [customOpenMap, setCustomOpenMap] = useState<Record<string, boolean>>({})

  const pendingItems = useMemo(() => inboxItems.filter(i => i.status === 'pending'), [inboxItems])
  const resolvedItems = useMemo(() => inboxItems.filter(i => i.status === 'resolved'), [inboxItems])
  const visibleItems = filter === 'pending' ? pendingItems : resolvedItems

  const subtitle = pendingItems.length > 0
    ? t('inbox.subtitlePending', { count: pendingItems.length })
    : t('inbox.subtitleClear')

  const formatResolution = (item: HumanInboxItem) => {
    const res = item.resolution
    if (!res)
      return ''
    if (res.decision === 'approve')
      return t('inbox.resolvedApprove')
    if (res.decision === 'deny')
      return t('inbox.resolvedDeny')
    if (res.decision === 'extend_budget')
      return t('inbox.resolvedExtend')
    return t('inbox.resolvedAnswer', { value: res.selectedOptions?.[0] || res.text || '' })
  }

  const openSession = async (sessionId: string) => {
    await selectSession(sessionId)
    router.push('/(tabs)')
  }

  return (
    <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: theme.canvas }]}>
      {/* Header */}
      <View style={[styles.header, { borderBottomColor: theme.border }]}>
        <View>
          <Text style={[styles.title, { color: theme.textPrimary }]}>{t('inbox.title')}</Text>
          <Text style={[styles.subtitle, { color: theme.textMuted }]}>{subtitle}</Text>
        </View>
        {activeHost ? (
          <Pressable
            onPress={() => router.push('/sessions')}
            style={[styles.iconBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
          >
            <Ionicons name="layers-outline" size={18} color={theme.textPrimary} />
          </Pressable>
        ) : null}
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* Segmented Filter */}
        <View style={[styles.segmentTrack, { backgroundColor: theme.surfaceRecessed }]}>
          <Pressable
            onPress={() => setFilter('pending')}
            style={[
              styles.segmentBtn,
              filter === 'pending' && { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1 },
            ]}
          >
            <Text
              style={[
                styles.segmentText,
                { color: filter === 'pending' ? theme.textPrimary : theme.textMuted },
              ]}
            >
              {t('inbox.tabPending')}
            </Text>
            <View style={[styles.countChip, { backgroundColor: theme.surfaceRecessed }]}>
              <Text style={[styles.countText, { color: theme.textPrimary }]}>
                {pendingItems.length}
              </Text>
            </View>
          </Pressable>

          <Pressable
            onPress={() => setFilter('resolved')}
            style={[
              styles.segmentBtn,
              filter === 'resolved' && { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1 },
            ]}
          >
            <Text
              style={[
                styles.segmentText,
                { color: filter === 'resolved' ? theme.textPrimary : theme.textMuted },
              ]}
            >
              {t('inbox.tabResolved')}
            </Text>
            <View style={[styles.countChip, { backgroundColor: theme.surfaceRecessed }]}>
              <Text style={[styles.countText, { color: theme.textMuted }]}>
                {resolvedItems.length}
              </Text>
            </View>
          </Pressable>
        </View>

        {!activeHost ? (
          <View style={[styles.emptyCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Ionicons name="shield-checkmark-outline" size={34} color={theme.brand} />
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              {t('pairing.title')}
            </Text>
            <Text style={[styles.emptyDesc, { color: theme.textMuted }]}>
              {t('pairing.demoHint')}
            </Text>
            <Pressable
              onPress={() => { void connectDemo() }}
              style={[styles.primaryBtn, { backgroundColor: theme.brand }]}
            >
              <Text style={[styles.primaryBtnText, { color: theme.brandOnSolid }]}>
                {t('pairing.tryDemo')}
              </Text>
            </Pressable>
          </View>
        ) : visibleItems.length === 0 ? (
          <View style={[styles.emptyCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <Ionicons name="checkmark-done-circle-outline" size={34} color={theme.success} />
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              {filter === 'pending' ? t('inbox.emptyPendingTitle') : t('inbox.emptyResolvedTitle')}
            </Text>
            <Text style={[styles.emptyDesc, { color: theme.textMuted }]}>
              {filter === 'pending' ? t('inbox.emptyPendingDesc') : t('inbox.emptyResolvedDesc')}
            </Text>
            <Pressable
              onPress={() => router.push('/(tabs)')}
              style={[styles.outlineBtn, { borderColor: theme.borderStrong }]}
            >
              <Text style={[styles.outlineBtnText, { color: theme.textPrimary }]}>
                {t('inbox.returnToStream')}
              </Text>
            </Pressable>
          </View>
        ) : (
          visibleItems.map(item => (
            <View key={item.id} style={styles.itemGroup}>
              {/* Session strip */}
              <View style={styles.itemMetaRow}>
                <Text numberOfLines={1} style={[styles.itemSource, { color: theme.textMuted }]}>
                  <Text style={{ color: theme.textPrimary, fontWeight: '700' }}>{item.executor}</Text>
                  {item.branch ? ` · ${item.branch}` : ''}
                </Text>
                <Pressable onPress={() => { void openSession(item.sessionId) }}>
                  <Text style={[styles.viewSessionLink, { color: theme.brand }]}>
                    {t('inbox.viewSession')}
                  </Text>
                </Pressable>
              </View>

              {item.status === 'pending' && item.kind === 'permission_approval' ? (
                <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                  <View style={styles.cardTitleRow}>
                    <View style={[styles.badgeIcon, { backgroundColor: theme.dangerSoft }]}>
                      <Ionicons name="terminal-outline" size={16} color={theme.danger} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.cardTitle, { color: theme.textPrimary }]}>
                        {item.toolName || item.title}
                      </Text>
                      <Text style={[styles.cardSummary, { color: theme.textSecondary }]}>
                        {item.summary}
                      </Text>
                    </View>
                    <View style={[styles.riskTag, { backgroundColor: theme.dangerSoft }]}>
                      <Text style={[styles.riskTagText, { color: theme.danger }]}>
                        {item.risk === 'read'
                          ? t('inbox.riskRead')
                          : item.risk === 'write'
                            ? t('inbox.riskWrite')
                            : t('inbox.riskExecute')}
                      </Text>
                    </View>
                  </View>

                  {item.commandInput ? (
                    <View style={[styles.codeBlock, { backgroundColor: theme.codeBg, borderColor: theme.border }]}>
                      <Text selectable style={[styles.codeText, { color: theme.textPrimary }]}>
                        {item.commandInput}
                      </Text>
                    </View>
                  ) : null}

                  <View style={styles.rememberRow}>
                    <Text style={[styles.rememberLabel, { color: theme.textSecondary }]}>
                      {t('inbox.remember')}
                    </Text>
                    <Switch
                      value={Boolean(rememberMap[item.id])}
                      onValueChange={val => setRememberMap(prev => ({ ...prev, [item.id]: val }))}
                      trackColor={{ false: theme.surfaceRecessed, true: theme.brand }}
                    />
                  </View>

                  <View style={styles.actionRow}>
                    <Pressable
                      onPress={() => {
                        void resolveInboxItem({
                          itemId: item.id,
                          kind: item.kind,
                          decision: 'deny',
                          remember: Boolean(rememberMap[item.id]),
                        })
                      }}
                      style={[styles.denyBtn, { backgroundColor: theme.dangerSoft }]}
                    >
                      <Text style={[styles.denyBtnText, { color: theme.danger }]}>{t('inbox.deny')}</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => {
                        void resolveInboxItem({
                          itemId: item.id,
                          kind: item.kind,
                          decision: 'approve',
                          remember: Boolean(rememberMap[item.id]),
                        })
                      }}
                      style={[styles.allowBtn, { backgroundColor: theme.brand }]}
                    >
                      <Text style={[styles.allowBtnText, { color: theme.brandOnSolid }]}>{t('inbox.allow')}</Text>
                    </Pressable>
                  </View>
                </View>
              ) : item.status === 'pending' && (item.kind === 'worker_ask' || item.kind === 'budget_extension') ? (
                <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                  <Text style={[styles.cardTitle, { color: theme.textPrimary }]}>
                    {item.question || item.title}
                  </Text>
                  {item.summary ? (
                    <Text style={[styles.cardSummary, { color: theme.textSecondary }]}>
                      {item.summary}
                    </Text>
                  ) : null}

                  {item.options?.length ? (
                    <View style={styles.optionsList}>
                      {item.options.map(opt => (
                        <Pressable
                          key={opt.id}
                          onPress={() => {
                            void resolveInboxItem({
                              itemId: item.id,
                              kind: item.kind,
                              decision: 'answer',
                              selectedOptions: [opt.id],
                              text: opt.label,
                            })
                          }}
                          style={({ pressed }) => [
                            styles.optionCard,
                            {
                              backgroundColor: theme.surfaceRecessed,
                              borderColor: theme.border,
                              opacity: pressed ? 0.78 : 1,
                            },
                          ]}
                        >
                          <View style={{ flex: 1 }}>
                            <Text style={[styles.optionLabel, { color: theme.textPrimary }]}>
                              {opt.label}
                            </Text>
                            {opt.description ? (
                              <Text style={[styles.optionDesc, { color: theme.textMuted }]}>
                                {opt.description}
                              </Text>
                            ) : null}
                          </View>
                          <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
                        </Pressable>
                      ))}
                    </View>
                  ) : null}

                  {item.allowCustom ? (
                    <View style={styles.customWrap}>
                      <Pressable
                        onPress={() => setCustomOpenMap(prev => ({ ...prev, [item.id]: !prev[item.id] }))}
                      >
                        <Text style={[styles.customToggle, { color: theme.brand }]}>
                          {t('inbox.customToggle')}
                        </Text>
                      </Pressable>
                      {customOpenMap[item.id] ? (
                        <View style={styles.customInputRow}>
                          <TextInput
                            value={customDraftMap[item.id] ?? ''}
                            onChangeText={val => setCustomDraftMap(prev => ({ ...prev, [item.id]: val }))}
                            placeholder={t('inbox.customPlaceholder')}
                            placeholderTextColor={theme.textMuted}
                            style={[
                              styles.customInput,
                              { backgroundColor: theme.surfaceRecessed, borderColor: theme.border, color: theme.textPrimary },
                            ]}
                          />
                          <Pressable
                            onPress={() => {
                              const text = (customDraftMap[item.id] ?? '').trim()
                              if (!text)
                                return
                              void resolveInboxItem({
                                itemId: item.id,
                                kind: item.kind,
                                decision: 'answer',
                                text,
                              })
                            }}
                            style={[styles.customSubmit, { backgroundColor: theme.brand }]}
                          >
                            <Text style={[styles.allowBtnText, { color: theme.brandOnSolid }]}>
                              {t('inbox.customSubmit')}
                            </Text>
                          </Pressable>
                        </View>
                      ) : null}
                    </View>
                  ) : null}
                </View>
              ) : item.status === 'pending' && item.kind === 'secret_vault_handoff' ? (
                <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.warning }]}>
                  <View style={styles.cardTitleRow}>
                    <View style={[styles.badgeIcon, { backgroundColor: theme.warningSoft }]}>
                      <Ionicons name="lock-closed" size={16} color={theme.warning} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.cardTitle, { color: theme.textPrimary }]}>
                        {item.title}
                      </Text>
                      {item.vaultKeyName ? (
                        <Text style={[styles.vaultKey, { color: theme.textMuted }]}>
                          {item.vaultKeyName}
                        </Text>
                      ) : null}
                    </View>
                  </View>

                  <View style={[styles.vaultPill, { backgroundColor: theme.warningSoft }]}>
                    <Text style={[styles.vaultPillText, { color: theme.warning }]}>
                      {t('inbox.vaultBadge')}
                    </Text>
                  </View>

                  <Text style={[styles.cardSummary, { color: theme.textSecondary }]}>
                    {item.desktopOnlyReason || t('inbox.vaultDesc')}
                  </Text>

                  <View style={[styles.desktopNote, { backgroundColor: theme.surfaceRecessed }]}>
                    <Ionicons name="laptop-outline" size={16} color={theme.textPrimary} />
                    <Text style={[styles.desktopNoteText, { color: theme.textSecondary }]}>
                      {t('inbox.vaultActionNote')}
                    </Text>
                  </View>
                </View>
              ) : (
                <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                  <View style={styles.resolvedRow}>
                    <Text numberOfLines={1} style={[styles.cardTitle, { color: theme.textPrimary, flex: 1 }]}>
                      {item.title}
                    </Text>
                    <View
                      style={[
                        styles.riskTag,
                        {
                          backgroundColor: item.resolution?.decision === 'deny'
                            ? theme.dangerSoft
                            : theme.successSoft,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.riskTagText,
                          {
                            color: item.resolution?.decision === 'deny'
                              ? theme.danger
                              : theme.success,
                          },
                        ]}
                      >
                        {formatResolution(item)}
                      </Text>
                    </View>
                  </View>
                  <Text style={[styles.cardSummary, { color: theme.textMuted }]}>
                    {item.summary}
                  </Text>
                </View>
              )}
            </View>
          ))
        )}
      </ScrollView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
  },
  subtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  iconBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    padding: 16,
    gap: 16,
    paddingBottom: 32,
  },
  segmentTrack: {
    flexDirection: 'row',
    padding: 4,
    borderRadius: 14,
    gap: 4,
  },
  segmentBtn: {
    flex: 1,
    height: 40,
    borderRadius: 11,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  segmentText: {
    fontSize: 13,
    fontWeight: '600',
  },
  countChip: {
    paddingHorizontal: 7,
    paddingVertical: 1.5,
    borderRadius: 999,
  },
  countText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: 'monospace',
  },
  emptyCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 24,
    alignItems: 'center',
    gap: 10,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  emptyDesc: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
  },
  primaryBtn: {
    marginTop: 6,
    paddingHorizontal: 20,
    height: 42,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  outlineBtn: {
    marginTop: 6,
    paddingHorizontal: 18,
    height: 40,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  outlineBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  itemGroup: {
    gap: 7,
  },
  itemMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
    gap: 8,
  },
  itemSource: {
    fontSize: 12,
    flex: 1,
  },
  viewSessionLink: {
    fontSize: 12,
    fontWeight: '600',
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 15,
    gap: 11,
  },
  cardTitleRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  badgeIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  cardSummary: {
    fontSize: 12.5,
    lineHeight: 18,
    marginTop: 2,
  },
  riskTag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  riskTagText: {
    fontSize: 11,
    fontWeight: '700',
  },
  codeBlock: {
    borderRadius: 10,
    borderWidth: 1,
    padding: 10,
  },
  codeText: {
    fontFamily: 'monospace',
    fontSize: 12,
    lineHeight: 17,
  },
  rememberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rememberLabel: {
    fontSize: 12.5,
  },
  actionRow: {
    flexDirection: 'row',
    gap: 10,
  },
  denyBtn: {
    flex: 1,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  denyBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  allowBtn: {
    flex: 1.4,
    height: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  allowBtnText: {
    fontSize: 14,
    fontWeight: '700',
  },
  optionsList: {
    gap: 8,
  },
  optionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  optionLabel: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  optionDesc: {
    fontSize: 12,
    marginTop: 2,
  },
  customWrap: {
    gap: 8,
  },
  customToggle: {
    fontSize: 12.5,
    fontWeight: '600',
    textAlign: 'right',
  },
  customInputRow: {
    gap: 8,
  },
  customInput: {
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13.5,
  },
  customSubmit: {
    height: 42,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  vaultKey: {
    fontSize: 11.5,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  vaultPill: {
    alignSelf: 'flex-start',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  vaultPillText: {
    fontSize: 11,
    fontWeight: '700',
  },
  desktopNote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 10,
  },
  desktopNoteText: {
    fontSize: 12,
    flex: 1,
  },
  resolvedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
})
