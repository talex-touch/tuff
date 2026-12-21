import type { MessageToolCall } from '@/protocol/types'
import { Ionicons } from '@expo/vector-icons'
import React, { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'

interface ToolCallCardProps {
  toolCall: MessageToolCall
}

export function ToolCallCard({ toolCall }: ToolCallCardProps) {
  const [expanded, setExpanded] = useState(false)
  const theme = useTuffTheme()
  const { t } = useI18n()

  const statusColor = toolCall.status === 'done'
    ? theme.success
    : toolCall.status === 'error'
      ? theme.danger
      : toolCall.status === 'running'
        ? theme.warning
        : theme.textMuted

  const statusLabel = toolCall.status === 'done'
    ? t('stream.toolDone')
    : toolCall.status === 'error'
      ? t('stream.toolError')
      : toolCall.status === 'running'
        ? t('stream.toolRunning')
        : t('stream.toolPending')

  const hasDetail = Boolean(toolCall.input || toolCall.output || toolCall.error)

  return (
    <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <Pressable
        disabled={!hasDetail}
        onPress={() => setExpanded(prev => !prev)}
        style={styles.row}
      >
        <View style={[styles.dot, { backgroundColor: statusColor }]} />
        <View style={styles.main}>
          <Text numberOfLines={1} style={[styles.name, { color: theme.textPrimary }]}>
            {toolCall.name}
          </Text>
          {toolCall.summary ? (
            <Text numberOfLines={1} style={[styles.summary, { color: theme.textMuted }]}>
              {toolCall.summary}
            </Text>
          ) : null}
        </View>
        <View style={styles.meta}>
          {typeof toolCall.durationMs === 'number' ? (
            <Text style={[styles.duration, { color: theme.textMuted }]}>
              {toolCall.durationMs}ms
            </Text>
          ) : null}
          <Text style={[styles.status, { color: statusColor }]}>{statusLabel}</Text>
          {hasDetail ? (
            <Ionicons
              name={expanded ? 'chevron-up' : 'chevron-down'}
              size={14}
              color={theme.textMuted}
            />
          ) : null}
        </View>
      </Pressable>

      {expanded && hasDetail && (
        <View style={[styles.detail, { borderTopColor: theme.border, backgroundColor: theme.codeBg }]}>
          {toolCall.input ? (
            <View style={styles.block}>
              <Text style={[styles.blockLabel, { color: theme.textMuted }]}>
                {t('stream.toolInput')}
              </Text>
              <Text style={[styles.mono, { color: theme.textSecondary }]}>
                {toolCall.input}
              </Text>
            </View>
          ) : null}
          {toolCall.output ? (
            <Text style={[styles.mono, { color: theme.textPrimary }]}>
              {toolCall.output}
            </Text>
          ) : null}
          {toolCall.error ? (
            <Text style={[styles.mono, { color: theme.danger }]}>
              {toolCall.error}
            </Text>
          ) : null}
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 11,
    paddingVertical: 9,
    gap: 8,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  main: {
    flex: 1,
    minWidth: 0,
  },
  name: {
    fontSize: 12.5,
    fontWeight: '600',
    fontFamily: 'monospace',
  },
  summary: {
    fontSize: 11.5,
    marginTop: 1,
  },
  meta: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  duration: {
    fontSize: 11,
    fontFamily: 'monospace',
  },
  status: {
    fontSize: 11,
    fontWeight: '600',
  },
  detail: {
    borderTopWidth: StyleSheet.hairlineWidth,
    padding: 10,
    gap: 8,
  },
  block: {
    gap: 3,
  },
  blockLabel: {
    fontSize: 10.5,
    fontWeight: '600',
    textTransform: 'uppercase',
  },
  mono: {
    fontSize: 11.5,
    fontFamily: 'monospace',
    lineHeight: 16,
  },
})
