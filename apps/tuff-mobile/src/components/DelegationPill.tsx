import type { DelegationLink } from '@/protocol/types'
import { Ionicons } from '@expo/vector-icons'
import React from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'

interface DelegationPillProps {
  delegation: DelegationLink
  onOpen: (sessionId: string) => void
}

export function DelegationPill({ delegation, onOpen }: DelegationPillProps) {
  const theme = useTuffTheme()
  const { t } = useI18n()

  const statusColor = delegation.status === 'waiting_input'
    ? theme.warning
    : delegation.status === 'running' || delegation.status === 'streaming'
      ? theme.brand
      : theme.success

  const statusText = delegation.status === 'waiting_input'
    ? t('stream.delegationWaiting')
    : delegation.status === 'running' || delegation.status === 'streaming'
      ? t('stream.delegationActive')
      : t('stream.delegationIdle')

  return (
    <Pressable
      onPress={() => onOpen(delegation.sessionId)}
      style={({ pressed }) => [
        styles.pill,
        {
          backgroundColor: theme.surface,
          borderColor: theme.border,
          opacity: pressed ? 0.78 : 1,
        },
      ]}
    >
      <View style={[styles.dot, { backgroundColor: statusColor }]} />
      <View style={styles.textWrap}>
        <Text numberOfLines={1} style={[styles.title, { color: theme.textPrimary }]}>
          {delegation.title}
        </Text>
        <Text numberOfLines={1} style={[styles.meta, { color: theme.textMuted }]}>
          {delegation.executor}
          {delegation.branch ? ` · ${delegation.branch}` : ''}
          {' · '}
          {statusText}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={16} color={theme.textMuted} />
    </Pressable>
  )
}

const styles = StyleSheet.create({
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  textWrap: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 13,
    fontWeight: '600',
  },
  meta: {
    fontSize: 11.5,
    marginTop: 2,
  },
})
