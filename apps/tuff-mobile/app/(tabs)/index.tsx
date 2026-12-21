import type { CompanionMessage } from '@/protocol/types'
import { Ionicons } from '@expo/vector-icons'
import { useRouter } from 'expo-router'
import React, { useEffect, useMemo, useRef } from 'react'
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { DelegationPill } from '@/components/DelegationPill'
import { DiffCard } from '@/components/DiffCard'
import { MobileComposer } from '@/components/MobileComposer'
import { PairingPanel } from '@/components/PairingPanel'
import { ReasoningDisclosure } from '@/components/ReasoningDisclosure'
import { ToolCallCard } from '@/components/ToolCallCard'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'
import { useCompanionStore } from '@/stores/companion'

export default function StreamTabScreen() {
  const router = useRouter()
  const theme = useTuffTheme()
  const { t } = useI18n()
  const listRef = useRef<FlatList<CompanionMessage>>(null)

  const activeHost = useCompanionStore(s => s.activeHost)
  const connectionState = useCompanionStore(s => s.connectionState)
  const transportMode = useCompanionStore(s => s.transportMode)
  const sessions = useCompanionStore(s => s.sessions)
  const activeSessionId = useCompanionStore(s => s.activeSessionId)
  const messagesBySession = useCompanionStore(s => s.messagesBySession)
  const loadingSession = useCompanionStore(s => s.loadingSession)
  const pendingInboxCount = useCompanionStore(
    s => s.inboxItems.filter(item => item.status === 'pending').length,
  )
  const selectSession = useCompanionStore(s => s.selectSession)
  const sendMessage = useCompanionStore(s => s.sendMessage)
  const cancelGeneration = useCompanionStore(s => s.cancelGeneration)

  const session = useMemo(
    () => sessions.find(s => s.id === activeSessionId) ?? sessions[0] ?? null,
    [sessions, activeSessionId],
  )

  const messages = useMemo(
    () => (session ? (messagesBySession[session.id] ?? []) : []),
    [messagesBySession, session],
  )

  const isStreaming = useMemo(() => {
    if (!session)
      return false
    if (session.status === 'streaming')
      return true
    return messages.some(m => m.streaming)
  }, [session, messages])

  const parentLeadSession = useMemo(() => {
    const parentId = session?.parentSessionId
    if (!parentId)
      return null
    return sessions.find(s => s.id === parentId)
      ?? sessions.find(s => s.role === 'lead')
      ?? null
  }, [session, sessions])

  useEffect(() => {
    if (messages.length > 0) {
      const timer = setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: true })
      }, 60)
      return () => clearTimeout(timer)
    }
  }, [messages.length, isStreaming])

  if (!activeHost) {
    return (
      <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: theme.canvas }]}>
        <PairingPanel />
      </SafeAreaView>
    )
  }

  const transportLabel = transportMode ? t(`transport.${transportMode}`) : t('transport.disconnected')
  const transportDotColor = connectionState === 'connected'
    ? theme.success
    : connectionState === 'connecting' || connectionState === 'reconnecting'
      ? theme.warning
      : theme.danger

  const sessionSubtitle = session
    ? (session.branch ? `${session.executor} · ${session.branch}` : session.executor)
    : activeHost.hostName

  const renderMessage = ({ item }: { item: CompanionMessage }) => {
    if (item.role === 'user') {
      return (
        <View style={styles.userTurn}>
          <View style={[styles.userBubble, { backgroundColor: theme.surfaceElevated, borderColor: theme.border }]}>
            {item.steered ? (
              <View style={[styles.tagPill, { backgroundColor: theme.warningSoft, alignSelf: 'flex-start' }]}>
                <Text style={[styles.tagText, { color: theme.warning }]}>{t('stream.steeredTag')}</Text>
              </View>
            ) : null}
            <Text style={[styles.messageText, { color: theme.textPrimary }]}>
              {item.content}
            </Text>
          </View>
        </View>
      )
    }

    return (
      <View style={styles.agentTurn}>
        {/* Agent Header */}
        <View style={styles.agentMetaRow}>
          <View style={[styles.agentIcon, { backgroundColor: theme.surfaceRecessed, borderColor: theme.border }]}>
            <Ionicons name="hardware-chip-outline" size={13} color={theme.brand} />
          </View>
          <Text numberOfLines={1} style={[styles.agentName, { color: theme.textPrimary }]}>
            {item.authorName || item.executor || t('app.name')}
          </Text>
          {item.executor ? (
            <View style={[styles.tagPill, { backgroundColor: theme.infoSoft }]}>
              <Text style={[styles.tagText, { color: theme.info }]}>{item.executor}</Text>
            </View>
          ) : null}
          {item.steered ? (
            <View style={[styles.tagPill, { backgroundColor: theme.warningSoft }]}>
              <Text style={[styles.tagText, { color: theme.warning }]}>{t('stream.steeredTag')}</Text>
            </View>
          ) : null}
        </View>

        {item.reasoning ? (
          <ReasoningDisclosure
            text={item.reasoning}
            streaming={Boolean(item.streaming && !item.content)}
            durationMs={item.reasoningDurationMs}
          />
        ) : null}

        {item.toolCalls?.length ? (
          <View style={styles.stackGap}>
            {item.toolCalls.map(tc => (
              <ToolCallCard key={tc.id} toolCall={tc} />
            ))}
          </View>
        ) : null}

        {item.content ? (
          <Text selectable style={[styles.messageText, { color: theme.textPrimary }]}>
            {item.content}
          </Text>
        ) : null}

        {item.streaming ? (
          <View style={styles.workingRow}>
            <ActivityIndicator size="small" color={theme.brand} />
            <Text style={[styles.workingText, { color: theme.textMuted }]}>
              {t('stream.working')}
            </Text>
          </View>
        ) : null}

        {item.diff ? <DiffCard diff={item.diff} /> : null}

        {item.delegations?.length ? (
          <View style={styles.delegationsBlock}>
            <Text style={[styles.delegationLabel, { color: theme.textMuted }]}>
              {t('stream.delegationLabel')}
            </Text>
            {item.delegations.map(del => (
              <DelegationPill
                key={del.sessionId}
                delegation={del}
                onOpen={sid => { void selectSession(sid) }}
              />
            ))}
          </View>
        ) : null}
      </View>
    )
  }

  return (
    <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: theme.canvas }]}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0}
      >
        {/* Top Bar */}
        <View style={[styles.navBar, { backgroundColor: theme.canvas, borderBottomColor: theme.border }]}>
          <Pressable
            onPress={() => router.push('/sessions')}
            style={[styles.navIconBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
            accessibilityLabel={t('nav.openDrawer')}
          >
            <Ionicons name="menu-outline" size={20} color={theme.textPrimary} />
            {pendingInboxCount > 0 ? (
              <View style={[styles.menuBadgeDot, { backgroundColor: theme.warning, borderColor: theme.canvas }]} />
            ) : null}
          </Pressable>

          <Pressable onPress={() => router.push('/sessions')} style={styles.navTitleWrap}>
            <Text numberOfLines={1} style={[styles.navTitle, { color: theme.textPrimary }]}>
              {session?.title || t('app.companion')}
            </Text>
            <Text numberOfLines={1} style={[styles.navSubtitle, { color: theme.textMuted }]}>
              {sessionSubtitle}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => router.push('/(tabs)/settings')}
            style={[styles.transportPill, { backgroundColor: theme.surfaceRecessed, borderColor: theme.border }]}
          >
            <View style={[styles.transportDot, { backgroundColor: transportDotColor }]} />
            <Text style={[styles.transportText, { color: theme.textPrimary }]}>{transportLabel}</Text>
            <Ionicons name="lock-closed" size={10} color={theme.textMuted} />
          </Pressable>
        </View>

        {/* Back to Lead Contextual Bar */}
        {parentLeadSession ? (
          <View style={[styles.contextBar, { backgroundColor: theme.surface, borderBottomColor: theme.border }]}>
            <Pressable
              onPress={() => { void selectSession(parentLeadSession.id) }}
              style={styles.backLeadBtn}
            >
              <Ionicons name="arrow-back" size={15} color={theme.brand} />
              <Text style={[styles.backLeadText, { color: theme.brand }]}>
                {t('nav.backToLead')}
              </Text>
            </Pressable>
            {session?.branch ? (
              <Text numberOfLines={1} style={[styles.branchMono, { color: theme.textMuted }]}>
                {session.branch}
              </Text>
            ) : null}
          </View>
        ) : null}

        {/* Pending Human Inbox Alert Strip */}
        {pendingInboxCount > 0 ? (
          <View style={[styles.inboxBanner, { backgroundColor: theme.warningSoft, borderBottomColor: theme.border }]}>
            <View style={styles.inboxBannerLeft}>
              <View style={[styles.transportDot, { backgroundColor: theme.warning }]} />
              <Text numberOfLines={1} style={[styles.inboxBannerText, { color: theme.textPrimary }]}>
                {t('stream.waitingBannerTitle', { count: pendingInboxCount })}
              </Text>
            </View>
            <Pressable
              onPress={() => router.push('/(tabs)/inbox')}
              style={[styles.inboxBannerBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
            >
              <Text style={[styles.inboxBannerBtnText, { color: theme.textPrimary }]}>
                {t('stream.waitingBannerAction')}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {/* Conversation Stream */}
        {loadingSession && messages.length === 0 ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator size="small" color={theme.brand} />
          </View>
        ) : (
          <FlatList
            ref={listRef}
            data={messages}
            keyExtractor={item => item.id}
            renderItem={renderMessage}
            contentContainerStyle={styles.listContent}
            ItemSeparatorComponent={() => <View style={{ height: 18 }} />}
            ListEmptyComponent={(
              <View style={styles.emptyWrap}>
                <Ionicons name="chatbubbles-outline" size={34} color={theme.textMuted} />
                <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
                  {t('stream.emptyTitle')}
                </Text>
                <Text style={[styles.emptyDesc, { color: theme.textMuted }]}>
                  {t('stream.emptyDescription')}
                </Text>
              </View>
            )}
          />
        )}

        {/* Composer */}
        <MobileComposer
          streaming={isStreaming}
          disabled={!activeHost}
          onSend={async (content, mode) => {
            await sendMessage(content, mode)
          }}
          onCancel={async () => {
            await cancelGeneration()
          }}
        />
      </KeyboardAvoidingView>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  navBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  navIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuBadgeDot: {
    position: 'absolute',
    top: 7,
    right: 7,
    width: 8,
    height: 8,
    borderRadius: 4,
    borderWidth: 1.5,
  },
  navTitleWrap: {
    flex: 1,
    alignItems: 'center',
    minWidth: 0,
  },
  navTitle: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  navSubtitle: {
    fontSize: 11,
    fontFamily: 'monospace',
    marginTop: 1,
  },
  transportPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  transportDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  transportText: {
    fontSize: 11,
    fontWeight: '600',
  },
  contextBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  backLeadBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  backLeadText: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  branchMono: {
    fontSize: 11,
    fontFamily: 'monospace',
    flexShrink: 1,
  },
  inboxBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  inboxBannerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flex: 1,
    minWidth: 0,
  },
  inboxBannerText: {
    fontSize: 12.5,
    fontWeight: '600',
    flexShrink: 1,
  },
  inboxBannerBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  inboxBannerBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },
  loadingWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  listContent: {
    paddingHorizontal: 14,
    paddingTop: 14,
    paddingBottom: 18,
    flexGrow: 1,
  },
  emptyWrap: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
    gap: 8,
  },
  emptyTitle: {
    fontSize: 16,
    fontWeight: '700',
  },
  emptyDesc: {
    fontSize: 13,
    textAlign: 'center',
    maxWidth: 260,
    lineHeight: 19,
  },
  userTurn: {
    alignItems: 'flex-end',
  },
  userBubble: {
    maxWidth: '88%',
    borderRadius: 16,
    borderBottomRightRadius: 5,
    borderWidth: 1,
    paddingHorizontal: 13,
    paddingVertical: 10,
    gap: 6,
  },
  agentTurn: {
    gap: 9,
  },
  agentMetaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  agentIcon: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  agentName: {
    fontSize: 12.5,
    fontWeight: '700',
    flexShrink: 1,
  },
  tagPill: {
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 999,
  },
  tagText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  stackGap: {
    gap: 7,
  },
  messageText: {
    fontSize: 14,
    lineHeight: 21,
  },
  workingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  workingText: {
    fontSize: 12,
    fontWeight: '500',
  },
  delegationsBlock: {
    gap: 6,
    marginTop: 4,
  },
  delegationLabel: {
    fontSize: 11,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
})
