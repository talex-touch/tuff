import { Ionicons } from '@expo/vector-icons'
import React, { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'

interface ReasoningDisclosureProps {
  text: string
  streaming?: boolean
  durationMs?: number
}

export function ReasoningDisclosure({ text, streaming, durationMs }: ReasoningDisclosureProps) {
  const [open, setOpen] = useState(false)
  const theme = useTuffTheme()
  const { t } = useI18n()

  const headerLabel = streaming
    ? t('stream.thinking')
    : typeof durationMs === 'number'
      ? t('stream.thoughtDuration', { seconds: Math.max(0.1, durationMs / 1000).toFixed(1) })
      : t('stream.reasoning')

  return (
    <View style={[styles.wrap, { backgroundColor: theme.surfaceRecessed, borderColor: theme.border }]}>
      <Pressable onPress={() => setOpen(prev => !prev)} style={styles.header}>
        <Ionicons name="sparkles-outline" size={14} color={theme.info} />
        <Text style={[styles.label, { color: theme.textSecondary }]}>{headerLabel}</Text>
        <Ionicons
          name={open ? 'chevron-up' : 'chevron-down'}
          size={14}
          color={theme.textMuted}
        />
      </Pressable>
      {open && (
        <Text style={[styles.body, { color: theme.textMuted }]}>
          {text}
        </Text>
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  wrap: {
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
    flex: 1,
  },
  body: {
    marginTop: 7,
    fontSize: 12,
    lineHeight: 18,
  },
})
