import type { SendMessageMode } from '@/protocol/types'
import { Ionicons } from '@expo/vector-icons'
import React, { useState } from 'react'
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'

interface MobileComposerProps {
  streaming: boolean
  disabled?: boolean
  onSend: (content: string, mode: SendMessageMode) => Promise<void>
  onCancel: () => Promise<void>
}

export function MobileComposer({ streaming, disabled, onSend, onCancel }: MobileComposerProps) {
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const theme = useTuffTheme()
  const { t } = useI18n()

  const trimmed = draft.trim()
  const canSubmit = Boolean(trimmed) && !disabled && !busy

  const submit = async (mode: SendMessageMode) => {
    if (!canSubmit)
      return
    setBusy(true)
    const content = trimmed
    setDraft('')
    try {
      await onSend(content, mode)
    }
    finally {
      setBusy(false)
    }
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.surface, borderTopColor: theme.border }]}>
      <View style={[styles.inputRow, { backgroundColor: theme.surfaceRecessed, borderColor: theme.border }]}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          editable={!disabled}
          multiline
          maxLength={4000}
          placeholder={streaming ? t('composer.placeholderStreaming') : t('composer.placeholder')}
          placeholderTextColor={theme.textMuted}
          style={[styles.input, { color: theme.textPrimary }]}
        />

        {streaming && !trimmed ? (
          <Pressable
            onPress={() => { void onCancel() }}
            style={[styles.actionPill, { backgroundColor: theme.dangerSoft }]}
          >
            <Ionicons name="stop" size={14} color={theme.danger} />
            <Text style={[styles.actionPillText, { color: theme.danger }]}>{t('composer.stop')}</Text>
          </Pressable>
        ) : streaming && trimmed ? (
          <View style={styles.streamActions}>
            <Pressable
              disabled={!canSubmit}
              onPress={() => { void submit('steer') }}
              style={[styles.actionPill, { backgroundColor: theme.warningSoft }]}
            >
              <Ionicons name="flash" size={13} color={theme.warning} />
              <Text style={[styles.actionPillText, { color: theme.warning }]}>{t('composer.steer')}</Text>
            </Pressable>
            <Pressable
              disabled={!canSubmit}
              onPress={() => { void submit('queue') }}
              style={[styles.iconBtn, { backgroundColor: theme.surfaceElevated }]}
            >
              <Ionicons name="layers-outline" size={16} color={theme.textSecondary} />
            </Pressable>
          </View>
        ) : (
          <Pressable
            disabled={!canSubmit}
            onPress={() => { void submit('send') }}
            style={[
              styles.sendBtn,
              {
                backgroundColor: canSubmit ? theme.brand : theme.surfaceElevated,
                opacity: canSubmit ? 1 : 0.55,
              },
            ]}
          >
            <Ionicons
              name="arrow-up"
              size={18}
              color={canSubmit ? theme.brandOnSolid : theme.textMuted}
            />
          </Pressable>
        )}
      </View>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 10,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    borderRadius: 18,
    borderWidth: 1,
    paddingLeft: 14,
    paddingRight: 7,
    paddingVertical: 6,
    gap: 8,
  },
  input: {
    flex: 1,
    fontSize: 14.5,
    maxHeight: 112,
    minHeight: 34,
    paddingTop: 6,
    paddingBottom: 6,
  },
  sendBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  streamActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    height: 34,
    borderRadius: 17,
  },
  actionPillText: {
    fontSize: 12,
    fontWeight: '700',
  },
  iconBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
