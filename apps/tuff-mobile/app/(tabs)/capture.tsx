import { Ionicons } from '@expo/vector-icons'
import React, { useState } from 'react'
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

const PRESET_TAGS = ['idea', 'bug', 'todo', 'review', 'mobile']

export default function CaptureTabScreen() {
  const theme = useTuffTheme()
  const { t } = useI18n()

  const activeHost = useCompanionStore(s => s.activeHost)
  const quickNotes = useCompanionStore(s => s.quickNotes)
  const captureQuickNote = useCompanionStore(s => s.captureQuickNote)
  const connectDemo = useCompanionStore(s => s.connectDemo)

  const [text, setText] = useState('')
  const [selectedTags, setSelectedTags] = useState<string[]>(['idea'])
  const [linkSession, setLinkSession] = useState(true)
  const [saving, setSaving] = useState(false)

  const toggleTag = (tag: string) => {
    setSelectedTags(prev =>
      prev.includes(tag) ? prev.filter(x => x !== tag) : [...prev, tag],
    )
  }

  const handleSave = async () => {
    if (!text.trim() || saving)
      return
    setSaving(true)
    try {
      await captureQuickNote(text.trim(), selectedTags, linkSession)
      setText('')
    }
    finally {
      setSaving(false)
    }
  }

  return (
    <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: theme.canvas }]}>
      <View style={[styles.header, { borderBottomColor: theme.border }]}>
        <Text style={[styles.title, { color: theme.textPrimary }]}>{t('nav.capture')}</Text>
        <Text style={[styles.subtitle, { color: theme.textMuted }]}>{t('capture.title')}</Text>
      </View>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        {!activeHost ? (
          <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border, alignItems: 'center' }]}>
            <Ionicons name="create-outline" size={32} color={theme.brand} />
            <Text style={[styles.emptyTitle, { color: theme.textPrimary }]}>
              {t('pairing.title')}
            </Text>
            <Text style={[styles.emptyDesc, { color: theme.textMuted }]}>
              {t('pairing.demoHint')}
            </Text>
            <Pressable
              onPress={() => { void connectDemo() }}
              style={[styles.primaryBtn, { backgroundColor: theme.brand, paddingHorizontal: 20 }]}
            >
              <Text style={[styles.primaryBtnText, { color: theme.brandOnSolid }]}>
                {t('pairing.tryDemo')}
              </Text>
            </Pressable>
          </View>
        ) : (
          <>
            <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
              <TextInput
                value={text}
                onChangeText={setText}
                multiline
                placeholder={t('capture.placeholder')}
                placeholderTextColor={theme.textMuted}
                textAlignVertical="top"
                style={[
                  styles.textarea,
                  { backgroundColor: theme.surfaceRecessed, borderColor: theme.border, color: theme.textPrimary },
                ]}
              />

              <Text style={[styles.label, { color: theme.textMuted }]}>{t('capture.tagsLabel')}</Text>
              <View style={styles.tagsWrap}>
                {PRESET_TAGS.map((tag) => {
                  const active = selectedTags.includes(tag)
                  return (
                    <Pressable
                      key={tag}
                      onPress={() => toggleTag(tag)}
                      style={[
                        styles.tagChip,
                        {
                          backgroundColor: active ? theme.brandSoft : theme.surfaceRecessed,
                          borderColor: active ? theme.brand : theme.border,
                        },
                      ]}
                    >
                      <Text style={[styles.tagChipText, { color: active ? theme.brand : theme.textSecondary }]}>
                        #{tag}
                      </Text>
                    </Pressable>
                  )
                })}
              </View>

              <View style={styles.switchRow}>
                <Text style={[styles.switchLabel, { color: theme.textPrimary }]}>
                  {t('capture.linkSession')}
                </Text>
                <Switch
                  value={linkSession}
                  onValueChange={setLinkSession}
                  trackColor={{ false: theme.surfaceRecessed, true: theme.brand }}
                />
              </View>

              <Pressable
                disabled={!text.trim() || saving}
                onPress={() => { void handleSave() }}
                style={[
                  styles.primaryBtn,
                  {
                    backgroundColor: theme.brand,
                    opacity: !text.trim() || saving ? 0.45 : 1,
                  },
                ]}
              >
                <Text style={[styles.primaryBtnText, { color: theme.brandOnSolid }]}>
                  {t('capture.save')}
                </Text>
              </Pressable>
            </View>

            <View style={styles.recentHeader}>
              <Text style={[styles.sectionTitle, { color: theme.textMuted }]}>
                {t('capture.recentTitle')}
              </Text>
            </View>

            {quickNotes.length === 0 ? (
              <Text style={[styles.emptyRecent, { color: theme.textMuted }]}>
                {t('capture.emptyRecent')}
              </Text>
            ) : (
              quickNotes.map(note => (
                <View
                  key={note.id}
                  style={[styles.noteCard, { backgroundColor: theme.surface, borderColor: theme.border }]}
                >
                  <Text style={[styles.noteText, { color: theme.textPrimary }]}>
                    {note.text}
                  </Text>
                  <View style={styles.noteFooter}>
                    <View style={styles.noteTags}>
                      {note.tags.map(tag => (
                        <Text key={tag} style={[styles.noteTag, { color: theme.brand }]}>
                          #{tag}
                        </Text>
                      ))}
                    </View>
                    <View style={[styles.syncedBadge, { backgroundColor: theme.successSoft }]}>
                      <Text style={[styles.syncedText, { color: theme.success }]}>
                        {t('capture.syncedBadge')}
                      </Text>
                    </View>
                  </View>
                </View>
              ))
            )}
          </>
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
  scrollContent: {
    padding: 16,
    gap: 14,
    paddingBottom: 32,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 15,
    gap: 12,
  },
  textarea: {
    minHeight: 112,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    fontSize: 14,
    lineHeight: 20,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
  },
  tagsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  tagChip: {
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  tagChipText: {
    fontSize: 12,
    fontWeight: '600',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  switchLabel: {
    fontSize: 13.5,
    fontWeight: '500',
  },
  primaryBtn: {
    height: 45,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  recentHeader: {
    marginTop: 6,
    paddingHorizontal: 4,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.4,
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
  emptyRecent: {
    fontSize: 13,
    paddingHorizontal: 4,
  },
  noteCard: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
    gap: 8,
  },
  noteText: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  noteFooter: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  noteTags: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  noteTag: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  syncedBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 999,
  },
  syncedText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
})
