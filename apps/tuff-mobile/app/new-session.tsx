import type { SessionExecutor } from '@/protocol/types'
import { Ionicons } from '@expo/vector-icons'
import { useRouter } from 'expo-router'
import React, { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'
import { useCompanionStore } from '@/stores/companion'

const EXECUTORS: SessionExecutor[] = ['Pi · Lead', 'Claude Code', 'Codex']

export default function NewSessionModalScreen() {
  const router = useRouter()
  const theme = useTuffTheme()
  const { t } = useI18n()
  const createSession = useCompanionStore(s => s.createSession)

  const [executor, setExecutor] = useState<SessionExecutor>('Pi · Lead')
  const [title, setTitle] = useState('')
  const [branch, setBranch] = useState('')
  const [prompt, setPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const handleCreate = async () => {
    if (submitting)
      return
    setSubmitting(true)
    try {
      await createSession({
        executor,
        title: title.trim() || undefined,
        branch: branch.trim() || undefined,
        prompt: prompt.trim() || undefined,
      })
      router.replace('/(tabs)')
    }
    finally {
      setSubmitting(false)
    }
  }

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: theme.canvas }]}>
      <View style={[styles.header, { borderBottomColor: theme.border }]}>
        <Text style={[styles.title, { color: theme.textPrimary }]}>{t('newSession.title')}</Text>
        <Pressable
          onPress={() => router.back()}
          style={[styles.closeBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
        >
          <Ionicons name="close" size={19} color={theme.textPrimary} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={[styles.label, { color: theme.textMuted }]}>{t('newSession.executorLabel')}</Text>
        <View style={styles.execRow}>
          {EXECUTORS.map((exec) => {
            const active = executor === exec
            return (
              <Pressable
                key={exec}
                onPress={() => setExecutor(exec)}
                style={[
                  styles.execChip,
                  {
                    backgroundColor: active ? theme.brandSoft : theme.surface,
                    borderColor: active ? theme.brand : theme.border,
                  },
                ]}
              >
                <Text style={[styles.execText, { color: active ? theme.brand : theme.textPrimary }]}>
                  {exec}
                </Text>
              </Pressable>
            )
          })}
        </View>

        <Text style={[styles.label, { color: theme.textMuted }]}>{t('newSession.titleLabel')}</Text>
        <TextInput
          value={title}
          onChangeText={setTitle}
          placeholder={t('newSession.titlePlaceholder')}
          placeholderTextColor={theme.textMuted}
          style={[styles.input, { backgroundColor: theme.surface, borderColor: theme.border, color: theme.textPrimary }]}
        />

        <Text style={[styles.label, { color: theme.textMuted }]}>{t('newSession.branchLabel')}</Text>
        <TextInput
          value={branch}
          onChangeText={setBranch}
          placeholder={t('newSession.branchPlaceholder')}
          placeholderTextColor={theme.textMuted}
          autoCapitalize="none"
          style={[styles.input, { backgroundColor: theme.surface, borderColor: theme.border, color: theme.textPrimary }]}
        />

        <Text style={[styles.label, { color: theme.textMuted }]}>{t('newSession.promptLabel')}</Text>
        <TextInput
          value={prompt}
          onChangeText={setPrompt}
          multiline
          textAlignVertical="top"
          placeholder={t('newSession.promptPlaceholder')}
          placeholderTextColor={theme.textMuted}
          style={[
            styles.input,
            styles.textarea,
            { backgroundColor: theme.surface, borderColor: theme.border, color: theme.textPrimary },
          ]}
        />

        <Pressable
          disabled={submitting}
          onPress={() => { void handleCreate() }}
          style={[styles.submitBtn, { backgroundColor: theme.brand, opacity: submitting ? 0.5 : 1 }]}
        >
          <Text style={[styles.submitText, { color: theme.brandOnSolid }]}>
            {t('newSession.create')}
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
  closeBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  content: {
    padding: 16,
    gap: 10,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 4,
  },
  execRow: {
    flexDirection: 'row',
    gap: 8,
  },
  execChip: {
    flex: 1,
    height: 40,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  execText: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 14,
  },
  textarea: {
    minHeight: 96,
  },
  submitBtn: {
    height: 46,
    borderRadius: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
  },
  submitText: {
    fontSize: 14.5,
    fontWeight: '700',
  },
})
