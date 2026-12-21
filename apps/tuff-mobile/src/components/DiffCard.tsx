import type { DiffSummaryPayload } from '@/protocol/types'
import { Ionicons } from '@expo/vector-icons'
import React, { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'

interface DiffCardProps {
  diff: DiffSummaryPayload
}

export function DiffCard({ diff }: DiffCardProps) {
  const [expanded, setExpanded] = useState(false)
  const theme = useTuffTheme()
  const { t } = useI18n()

  const filesLabel = diff.files.length === 1
    ? t('stream.diffFileSingle')
    : t('stream.diffFiles', { count: diff.files.length })

  return (
    <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
      <Pressable
        onPress={() => setExpanded(prev => !prev)}
        style={styles.header}
      >
        <View style={styles.headerLeft}>
          <Ionicons name="git-compare-outline" size={16} color={theme.brand} />
          <View style={styles.titleBlock}>
            <Text numberOfLines={1} style={[styles.title, { color: theme.textPrimary }]}>
              {diff.title}
            </Text>
            <Text numberOfLines={1} style={[styles.subtitle, { color: theme.textMuted }]}>
              {filesLabel}{diff.branch ? ` · ${diff.branch}` : ''}
            </Text>
          </View>
        </View>

        <View style={styles.headerRight}>
          <Text style={[styles.addBadge, { color: theme.success }]}>+{diff.additions}</Text>
          <Text style={[styles.delBadge, { color: theme.danger }]}>-{diff.deletions}</Text>
          <Ionicons
            name={expanded ? 'chevron-up' : 'chevron-down'}
            size={16}
            color={theme.textMuted}
          />
        </View>
      </Pressable>

      {expanded && (
        <View style={[styles.body, { borderTopColor: theme.border }]}>
          {diff.files.map(file => (
            <View key={file.path} style={styles.fileSection}>
              <View style={[styles.fileHeader, { backgroundColor: theme.surfaceRecessed }]}>
                <Text numberOfLines={1} style={[styles.filePath, { color: theme.textPrimary }]}>
                  {file.path}
                </Text>
                <Text style={[styles.fileStats, { color: theme.textMuted }]}>
                  +{file.additions} -{file.deletions}
                </Text>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ backgroundColor: theme.codeBg }}>
                <View style={styles.linesBox}>
                  {file.lines.map((line, index) => {
                    const bg = line.type === 'add'
                      ? theme.diffAddBg
                      : line.type === 'del'
                        ? theme.diffDelBg
                        : 'transparent'
                    const color = line.type === 'add'
                      ? theme.diffAddText
                      : line.type === 'del'
                        ? theme.diffDelText
                        : line.type === 'hunk'
                          ? theme.diffHunkText
                          : theme.textSecondary
                    const prefix = line.type === 'add'
                      ? '+'
                      : line.type === 'del'
                        ? '-'
                        : line.type === 'hunk'
                          ? ''
                          : ' '
                    return (
                      <View key={index} style={[styles.diffLine, { backgroundColor: bg }]}>
                        <Text style={[styles.diffText, { color }]}>
                          {prefix}{line.content}
                        </Text>
                      </View>
                    )
                  })}
                </View>
              </ScrollView>
            </View>
          ))}
        </View>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  card: {
    borderRadius: 14,
    borderWidth: 1,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 11,
    gap: 8,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
    flex: 1,
    minWidth: 0,
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
  },
  title: {
    fontSize: 13,
    fontWeight: '600',
  },
  subtitle: {
    fontSize: 11,
    marginTop: 2,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  addBadge: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  delBadge: {
    fontSize: 12,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  body: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  fileSection: {
    marginBottom: 2,
  },
  fileHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingVertical: 6,
    gap: 8,
  },
  filePath: {
    fontSize: 11,
    fontFamily: 'monospace',
    flex: 1,
  },
  fileStats: {
    fontSize: 11,
    fontFamily: 'monospace',
  },
  linesBox: {
    paddingVertical: 4,
    minWidth: '100%',
  },
  diffLine: {
    paddingHorizontal: 10,
    paddingVertical: 2,
  },
  diffText: {
    fontSize: 11.5,
    fontFamily: 'monospace',
    lineHeight: 17,
  },
})
