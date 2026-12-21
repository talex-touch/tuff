import type { CompanionSession } from '@/protocol/types'
import { Ionicons } from '@expo/vector-icons'
import { useRouter } from 'expo-router'
import React, { useMemo } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'
import { useCompanionStore } from '@/stores/companion'

export default function SessionsModalScreen() {
  const router = useRouter()
  const theme = useTuffTheme()
  const { t } = useI18n()

  const sessions = useCompanionStore(s => s.sessions)
  const activeSessionId = useCompanionStore(s => s.activeSessionId)
  const activeHost = useCompanionStore(s => s.activeHost)
  const selectSession = useCompanionStore(s => s.selectSession)

  const leadSessions = useMemo(() => sessions.filter(s => s.role === 'lead'), [sessions])
  const workerSessions = useMemo(() => sessions.filter(s => s.role === 'worker'), [sessions])
  const recentSessions = useMemo(() => sessions.filter(s => s.role === 'recent'), [sessions])

  const openSession = async (id: string) => {
    await selectSession(id)
    router.back()
  }

  const renderGroup = (title: string, items: CompanionSession[]) => {
    if (!items.length)
      return null
    return (
      <View style={styles.group}>
        <Text style={[styles.groupTitle, { color: theme.textMuted }]}>{title}</Text>
        {items.map((sess) => {
          const isActive = sess.id === activeSessionId
          const dotColor = sess.status === 'streaming' || sess.status === 'running'
            ? theme.brand
            : sess.status === 'waiting_input'
              ? theme.warning
              : sess.status === 'error'
                ? theme.danger
                : theme.success

          return (
            <Pressable
              key={sess.id}
              onPress={() => { void openSession(sess.id) }}
              style={[
                styles.sessionCard,
                {
                  backgroundColor: isActive ? theme.brandSoft : theme.surface,
                  borderColor: isActive ? theme.brand : theme.border,
                },
              ]}
            >
              <View style={[styles.dot, { backgroundColor: dotColor }]} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={[styles.sessTitle, { color: theme.textPrimary }]}>
                  {sess.title}
                </Text>
                <Text numberOfLines={1} style={[styles.sessMeta, { color: theme.textMuted }]}>
                  {sess.executor}{sess.branch ? ` · ${sess.branch}` : ''}
                </Text>
              </View>
              {sess.pendingInboxCount && sess.pendingInboxCount > 0 ? (
                <View style={[styles.badge, { backgroundColor: theme.warningSoft }]}>
                  <Text style={[styles.badgeText, { color: theme.warning }]}>
                    {sess.pendingInboxCount}
                  </Text>
                </View>
              ) : null}
            </Pressable>
          )
        })}
      </View>
    )
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.canvas }]}>
      <View style={[styles.header, { borderBottomColor: theme.border }]}>
        <View>
          <Text style={[styles.title, { color: theme.textPrimary }]}>{t('drawer.title')}</Text>
          {activeHost ? (
            <Text style={[styles.subtitle, { color: theme.textMuted }]}>{activeHost.hostName}</Text>
          ) : null}
        </View>
        <Pressable
          onPress={() => router.back()}
          style={[styles.closeBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
        >
          <Ionicons name="close" size={19} color={theme.textPrimary} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        <Pressable
          onPress={() => router.push('/new-session')}
          style={[styles.newSessionBtn, { backgroundColor: theme.brand }]}
        >
          <Ionicons name="add" size={18} color={theme.brandOnSolid} />
          <Text style={[styles.newSessionText, { color: theme.brandOnSolid }]}>
            {t('drawer.newSession')}
          </Text>
        </Pressable>

        {renderGroup(t('drawer.groupLead'), leadSessions)}
        {renderGroup(t('drawer.groupWorkers'), workerSessions)}
        {renderGroup(t('drawer.groupRecent'), recentSessions)}

        <Pressable
          onPress={() => router.push('/pair')}
          style={[styles.secondaryBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
        >
          <Ionicons name="qr-code-outline" size={17} color={theme.brand} />
          <Text style={[styles.secondaryBtnText, { color: theme.textPrimary }]}>
            {t('drawer.pairAnother')}
          </Text>
        </Pressable>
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
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
  },
  subtitle: {
    fontSize: 12,
    marginTop: 2,
  },
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    padding: 16,
    gap: 18,
  },
  newSessionBtn: {
    height: 46,
    borderRadius: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  newSessionText: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  group: {
    gap: 8,
  },
  groupTitle: {
    fontSize: 11.5,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
    paddingHorizontal: 4,
  },
  sessionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 13,
    borderRadius: 14,
    borderWidth: 1,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  sessTitle: {
    fontSize: 14,
    fontWeight: '600',
  },
  sessMeta: {
    fontSize: 11.5,
    fontFamily: 'monospace',
    marginTop: 2,
  },
  badge: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
  },
  secondaryBtn: {
    height: 45,
    borderRadius: 13,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  secondaryBtnText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
})
