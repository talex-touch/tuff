import type { CompanionTransportPreference } from '@/protocol/types'
import type { ThemeMode } from '@/theme/tokens'
import { Ionicons } from '@expo/vector-icons'
import Constants from 'expo-constants'
import { useRouter } from 'expo-router'
import React from 'react'
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'
import { copyTextToClipboard } from '@/platform/native-bridge'
import { useCompanionStore } from '@/stores/companion'

export default function SettingsTabScreen() {
  const router = useRouter()
  const theme = useTuffTheme()
  const { t, locale, setLocale } = useI18n()

  const activeHost = useCompanionStore(s => s.activeHost)
  const transportMode = useCompanionStore(s => s.transportMode)
  const latencyMs = useCompanionStore(s => s.latencyMs)
  const themeMode = useCompanionStore(s => s.themeMode)
  const setThemeMode = useCompanionStore(s => s.setThemeMode)
  const transportPreference = useCompanionStore(s => s.transportPreference)
  const setTransportPreference = useCompanionStore(s => s.setTransportPreference)
  const hapticsEnabled = useCompanionStore(s => s.hapticsEnabled)
  const setHapticsEnabled = useCompanionStore(s => s.setHapticsEnabled)
  const connectDemo = useCompanionStore(s => s.connectDemo)
  const disconnectAndUnpair = useCompanionStore(s => s.disconnectAndUnpair)
  const showToast = useCompanionStore(s => s.showToast)

  const extra = (Constants.expoConfig?.extra ?? {}) as {
    mobileVersion?: string
    mobileBuildNumber?: string
  }
  const versionText = t('settings.versionLabel', {
    version: extra.mobileVersion ?? Constants.expoConfig?.version ?? '2.4.17',
    build: extra.mobileBuildNumber ?? '1',
  })

  const themeOptions: Array<{ value: ThemeMode, label: string }> = [
    { value: 'system', label: t('settings.themeSystem') },
    { value: 'light', label: t('settings.themeLight') },
    { value: 'dark', label: t('settings.themeDark') },
  ]

  const transportOptions: Array<{ value: CompanionTransportPreference, label: string }> = [
    { value: 'auto', label: t('transport.auto') },
    { value: 'lan', label: t('transport.lanOnly') },
    { value: 'relay', label: t('transport.relayOnly') },
  ]

  return (
    <SafeAreaView edges={['top']} style={[styles.safe, { backgroundColor: theme.canvas }]}>
      <View style={[styles.header, { borderBottomColor: theme.border }]}>
        <Text style={[styles.title, { color: theme.textPrimary }]}>{t('settings.title')}</Text>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        {/* E2EE & Active Host Card */}
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <View style={styles.sectionHeaderRow}>
            <Ionicons name="shield-checkmark-outline" size={16} color={theme.success} />
            <Text style={[styles.sectionTitle, { color: theme.textPrimary }]}>
              {t('settings.securityTitle')}
            </Text>
          </View>

          {activeHost ? (
            <>
              <View style={styles.kvRow}>
                <Text style={[styles.kvLabel, { color: theme.textMuted }]}>{activeHost.hostName}</Text>
                <Text style={[styles.kvValue, { color: theme.success }]}>
                  {transportMode ? t(`transport.${transportMode}`) : t('transport.connected')}
                  {typeof latencyMs === 'number' ? ` · ${t('transport.latency', { ms: latencyMs })}` : ''}
                </Text>
              </View>

              <Pressable
                onPress={async () => {
                  await copyTextToClipboard(activeHost.keyFingerprint)
                  showToast(activeHost.keyFingerprint, 'info')
                }}
                style={[styles.fingerprintBox, { backgroundColor: theme.surfaceRecessed, borderColor: theme.border }]}
              >
                <Text style={[styles.fpLabel, { color: theme.textMuted }]}>
                  {t('settings.fingerprintLabel')}
                </Text>
                <Text style={[styles.fpValue, { color: theme.textPrimary }]}>
                  {activeHost.keyFingerprint}
                </Text>
              </Pressable>
            </>
          ) : (
            <Text style={[styles.mutedBody, { color: theme.textMuted }]}>
              {t('transport.disconnected')}
            </Text>
          )}

          <Text style={[styles.cipherText, { color: theme.textMuted }]}>
            {t('settings.protocolValue')}
          </Text>
          <View style={styles.invariantRow}>
            <Ionicons name="lock-closed" size={13} color={theme.warning} />
            <Text style={[styles.invariantText, { color: theme.textSecondary }]}>
              {t('settings.vaultInvariant')}
            </Text>
          </View>
        </View>

        {/* Appearance & Language */}
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.sectionTitle, { color: theme.textPrimary }]}>
            {t('settings.appearance')}
          </Text>
          <View style={[styles.segmentRow, { backgroundColor: theme.surfaceRecessed }]}>
            {themeOptions.map((opt) => {
              const active = themeMode === opt.value
              return (
                <Pressable
                  key={opt.value}
                  onPress={() => setThemeMode(opt.value)}
                  style={[
                    styles.segmentItem,
                    active && { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1 },
                  ]}
                >
                  <Text style={[styles.segmentLabel, { color: active ? theme.textPrimary : theme.textMuted }]}>
                    {opt.label}
                  </Text>
                </Pressable>
              )
            })}
          </View>

          <Text style={[styles.sectionTitle, { color: theme.textPrimary, marginTop: 6 }]}>
            {t('settings.language')}
          </Text>
          <View style={[styles.segmentRow, { backgroundColor: theme.surfaceRecessed }]}>
            {([
              { value: 'zh-CN' as const, label: t('settings.langZh') },
              { value: 'en-US' as const, label: t('settings.langEn') },
            ]).map((opt) => {
              const active = locale === opt.value
              return (
                <Pressable
                  key={opt.value}
                  onPress={() => setLocale(opt.value)}
                  style={[
                    styles.segmentItem,
                    active && { backgroundColor: theme.surface, borderColor: theme.border, borderWidth: 1 },
                  ]}
                >
                  <Text style={[styles.segmentLabel, { color: active ? theme.textPrimary : theme.textMuted }]}>
                    {opt.label}
                  </Text>
                </Pressable>
              )
            })}
          </View>
        </View>

        {/* Transport & Haptics */}
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.sectionTitle, { color: theme.textPrimary }]}>
            {t('settings.transportTitle')}
          </Text>
          <View style={styles.radioList}>
            {transportOptions.map((opt) => {
              const active = transportPreference === opt.value
              return (
                <Pressable
                  key={opt.value}
                  onPress={() => setTransportPreference(opt.value)}
                  style={[
                    styles.radioRow,
                    {
                      backgroundColor: active ? theme.brandSoft : theme.surfaceRecessed,
                      borderColor: active ? theme.brand : theme.border,
                    },
                  ]}
                >
                  <Text style={[styles.radioLabel, { color: active ? theme.brand : theme.textPrimary }]}>
                    {opt.label}
                  </Text>
                  <Ionicons
                    name={active ? 'radio-button-on' : 'radio-button-off'}
                    size={18}
                    color={active ? theme.brand : theme.textMuted}
                  />
                </Pressable>
              )
            })}
          </View>

          <View style={[styles.switchRow, { borderTopColor: theme.border }]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.sectionTitle, { color: theme.textPrimary }]}>
                {t('settings.hapticsTitle')}
              </Text>
              <Text style={[styles.mutedBody, { color: theme.textMuted }]}>
                {t('settings.hapticsDesc')}
              </Text>
            </View>
            <Switch
              value={hapticsEnabled}
              onValueChange={setHapticsEnabled}
              trackColor={{ false: theme.surfaceRecessed, true: theme.brand }}
            />
          </View>
        </View>

        {/* Host Management */}
        <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
          <Text style={[styles.sectionTitle, { color: theme.textPrimary }]}>
            {t('settings.hostsTitle')}
          </Text>

          <Pressable
            onPress={() => router.push('/pair')}
            style={[styles.actionBtn, { backgroundColor: theme.surfaceRecessed, borderColor: theme.border }]}
          >
            <Ionicons name="qr-code-outline" size={17} color={theme.brand} />
            <Text style={[styles.actionBtnText, { color: theme.textPrimary }]}>
              {t('settings.pairNewHost')}
            </Text>
          </Pressable>

          <Pressable
            onPress={async () => {
              await connectDemo()
              router.push('/(tabs)')
            }}
            style={[styles.actionBtn, { backgroundColor: theme.surfaceRecessed, borderColor: theme.border }]}
          >
            <Ionicons name="play-circle-outline" size={17} color={theme.info} />
            <Text style={[styles.actionBtnText, { color: theme.textPrimary }]}>
              {t('settings.switchDemo')}
            </Text>
          </Pressable>

          {activeHost ? (
            <Pressable
              onPress={() => disconnectAndUnpair()}
              style={[styles.actionBtn, { backgroundColor: theme.dangerSoft, borderColor: 'transparent' }]}
            >
              <Ionicons name="unlink-outline" size={17} color={theme.danger} />
              <Text style={[styles.actionBtnText, { color: theme.danger }]}>
                {t('settings.unpairHost')}
              </Text>
            </Pressable>
          ) : null}
        </View>

        <Text style={[styles.versionFooter, { color: theme.textMuted }]}>
          {versionText} · Expo RN NativeTabs
        </Text>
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
    paddingVertical: 14,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
  },
  scrollContent: {
    padding: 16,
    gap: 14,
    paddingBottom: 36,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 15,
    gap: 11,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  sectionTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  kvRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  kvLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  kvValue: {
    fontSize: 12,
    fontWeight: '700',
  },
  fingerprintBox: {
    borderRadius: 11,
    borderWidth: 1,
    padding: 10,
    gap: 3,
  },
  fpLabel: {
    fontSize: 11,
  },
  fpValue: {
    fontSize: 13,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  cipherText: {
    fontSize: 11.5,
    fontFamily: 'monospace',
  },
  invariantRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  invariantText: {
    fontSize: 12,
  },
  mutedBody: {
    fontSize: 12.5,
    lineHeight: 18,
  },
  segmentRow: {
    flexDirection: 'row',
    padding: 3,
    borderRadius: 12,
    gap: 4,
  },
  segmentItem: {
    flex: 1,
    height: 36,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  segmentLabel: {
    fontSize: 12.5,
    fontWeight: '600',
  },
  radioList: {
    gap: 8,
  },
  radioRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 11,
    borderRadius: 12,
    borderWidth: 1,
  },
  radioLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 12,
    marginTop: 4,
  },
  actionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 13,
    height: 45,
    borderRadius: 12,
    borderWidth: 1,
  },
  actionBtnText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  versionFooter: {
    textAlign: 'center',
    fontSize: 11.5,
    marginTop: 4,
  },
})
