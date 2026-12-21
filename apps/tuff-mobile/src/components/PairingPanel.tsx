import type { PairingPayload } from '@/protocol/types'
import { Ionicons } from '@expo/vector-icons'
import React, { useMemo, useState } from 'react'
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'
import { readTextFromClipboard, triggerHapticImpact } from '@/platform/native-bridge'
import { isPairingExpired, parsePairingUri } from '@/protocol/pairing'
import { buildManualLanPairingPayload } from '@/services/companion-client'
import { useCompanionStore } from '@/stores/companion'
import { QrScannerModal } from './QrScannerModal'

interface PairingPanelProps {
  onConnected?: () => void
  initialUri?: string
}

function formatPlatformLabel(platform: string): string {
  const normalized = platform.trim().toLowerCase()
  if (normalized === 'darwin' || normalized === 'macos')
    return 'macOS'
  if (normalized === 'win32' || normalized === 'windows')
    return 'Windows'
  if (normalized === 'linux')
    return 'Linux'
  return platform
}

export function PairingPanel({ onConnected, initialUri }: PairingPanelProps) {
  const theme = useTuffTheme()
  const { t, locale, setLocale } = useI18n()
  const hapticsEnabled = useCompanionStore(s => s.hapticsEnabled)
  const themeMode = useCompanionStore(s => s.themeMode)
  const setThemeMode = useCompanionStore(s => s.setThemeMode)
  const connectLive = useCompanionStore(s => s.connectLive)
  const connectDemo = useCompanionStore(s => s.connectDemo)

  const [scannerOpen, setScannerOpen] = useState(false)
  const [pairingInput, setPairingInput] = useState(initialUri ?? '')
  const [showManualLan, setShowManualLan] = useState(false)
  const [manualLanUrl, setManualLanUrl] = useState('')
  const [manualCode, setManualCode] = useState('')
  const [manualPublicKey, setManualPublicKey] = useState('')
  const [connecting, setConnecting] = useState(false)
  const [errorMessage, setErrorMessage] = useState('')

  const parsedPreview = useMemo<{ payload: PairingPayload | null, expired: boolean }>(() => {
    const raw = pairingInput.trim()
    if (!raw)
      return { payload: null, expired: false }
    try {
      const payload = parsePairingUri(raw, { allowExpired: true })
      return { payload, expired: isPairingExpired(payload) }
    }
    catch {
      return { payload: null, expired: false }
    }
  }, [pairingInput])

  const handleConnectUri = async (rawOverride?: string) => {
    setErrorMessage('')
    const raw = (rawOverride ?? pairingInput).trim()
    if (!raw) {
      setErrorMessage(t('pairing.errorInvalidUri'))
      return
    }
    let payload: PairingPayload
    try {
      payload = parsePairingUri(raw)
    }
    catch {
      setErrorMessage(t('pairing.errorInvalidUri'))
      return
    }
    if (isPairingExpired(payload)) {
      setErrorMessage(t('pairing.previewExpired'))
      return
    }
    setConnecting(true)
    try {
      await triggerHapticImpact('medium', hapticsEnabled)
      await connectLive(payload)
      onConnected?.()
    }
    catch (error) {
      setErrorMessage(t('pairing.errorConnectFailed', {
        message: error instanceof Error ? error.message : String(error),
      }))
    }
    finally {
      setConnecting(false)
    }
  }

  const handleConnectManual = async () => {
    setErrorMessage('')
    const url = manualLanUrl.trim()
    const code = manualCode.trim()
    const pub = manualPublicKey.trim()
    if (!url || !code || !pub) {
      setErrorMessage(t('pairing.errorManualMissing'))
      return
    }
    setConnecting(true)
    try {
      await triggerHapticImpact('medium', hapticsEnabled)
      const payload = buildManualLanPairingPayload(url, code, pub)
      await connectLive(payload)
      onConnected?.()
    }
    catch (error) {
      setErrorMessage(t('pairing.errorConnectFailed', {
        message: error instanceof Error ? error.message : String(error),
      }))
    }
    finally {
      setConnecting(false)
    }
  }

  const handleEnterDemo = async () => {
    setErrorMessage('')
    setConnecting(true)
    try {
      await triggerHapticImpact('light', hapticsEnabled)
      await connectDemo()
      onConnected?.()
    }
    finally {
      setConnecting(false)
    }
  }

  const handlePasteFromClipboard = async () => {
    const text = (await readTextFromClipboard()).trim()
    if (text)
      setPairingInput(text)
  }

  return (
    <ScrollView
      contentContainerStyle={styles.scrollContent}
      keyboardShouldPersistTaps="handled"
      showsVerticalScrollIndicator={false}
    >
      {/* Top utility bar */}
      <View style={styles.topBar}>
        <View style={styles.brandRow}>
          <Image
            source={require('../../assets/icon.png')}
            style={styles.brandIcon}
          />
          <Text style={[styles.brandName, { color: theme.textPrimary }]}>
            {t('app.companion')}
          </Text>
        </View>
        <View style={styles.topActions}>
          <Pressable
            onPress={() => setLocale(locale === 'zh-CN' ? 'en-US' : 'zh-CN')}
            style={[styles.circleBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
          >
            <Text style={[styles.langText, { color: theme.textPrimary }]}>
              {locale === 'zh-CN' ? 'EN' : '中文'}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setThemeMode(themeMode === 'dark' ? 'light' : 'dark')}
            style={[styles.circleBtn, { backgroundColor: theme.surface, borderColor: theme.border }]}
          >
            <Ionicons
              name={theme.isDark ? 'sunny-outline' : 'moon-outline'}
              size={17}
              color={theme.textPrimary}
            />
          </Pressable>
        </View>
      </View>

      {/* Hero */}
      <View style={styles.hero}>
        <View style={[styles.heroBadge, { backgroundColor: theme.brandSoft, borderColor: theme.border }]}>
          <Ionicons name="sparkles" size={28} color={theme.brand} />
        </View>
        <Text style={[styles.heroTitle, { color: theme.textPrimary }]}>
          {t('pairing.title')}
        </Text>
        <Text style={[styles.heroSubtitle, { color: theme.textSecondary }]}>
          {t('pairing.subtitle')}
        </Text>
      </View>

      {/* Primary QR Scan Card */}
      <Pressable
        onPress={() => setScannerOpen(true)}
        style={({ pressed }) => [
          styles.qrCard,
          {
            backgroundColor: theme.surface,
            borderColor: theme.border,
            opacity: pressed ? 0.85 : 1,
          },
        ]}
      >
        <View style={[styles.qrIconBox, { backgroundColor: theme.brandSoft }]}>
          <Ionicons name="qr-code-outline" size={24} color={theme.brand} />
        </View>
        <View style={styles.qrCopy}>
          <Text style={[styles.qrTitle, { color: theme.textPrimary }]}>
            {t('pairing.scanQr')}
          </Text>
          <Text style={[styles.qrHint, { color: theme.textMuted }]}>
            {t('pairing.scanHint')}
          </Text>
        </View>
        <Ionicons name="chevron-forward" size={18} color={theme.textMuted} />
      </Pressable>

      {/* Paste Pairing URI Card */}
      <View style={[styles.card, { backgroundColor: theme.surface, borderColor: theme.border }]}>
        <View style={styles.cardHeaderRow}>
          <Text style={[styles.sectionLabel, { color: theme.textMuted }]}>
            {t('pairing.pasteLabel')}
          </Text>
          <Pressable onPress={() => { void handlePasteFromClipboard() }}>
            <Text style={[styles.pasteAction, { color: theme.brand }]}>
              {locale === 'zh-CN' ? '粘贴剪贴板' : 'Paste'}
            </Text>
          </Pressable>
        </View>

        <TextInput
          value={pairingInput}
          onChangeText={setPairingInput}
          placeholder={t('pairing.pastePlaceholder')}
          placeholderTextColor={theme.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
          style={[
            styles.input,
            {
              backgroundColor: theme.surfaceRecessed,
              borderColor: theme.border,
              color: theme.textPrimary,
            },
          ]}
        />

        {parsedPreview.payload ? (
          <View style={[styles.previewPill, { backgroundColor: theme.surfaceRecessed }]}>
            <Text numberOfLines={1} style={[styles.previewHost, { color: theme.textPrimary }]}>
              {t('pairing.previewHost', { host: parsedPreview.payload.hostName })}
            </Text>
            <View
              style={[
                styles.platformTag,
                { backgroundColor: parsedPreview.expired ? theme.dangerSoft : theme.successSoft },
              ]}
            >
              <Text
                style={[
                  styles.platformTagText,
                  { color: parsedPreview.expired ? theme.danger : theme.success },
                ]}
              >
                {parsedPreview.expired
                  ? t('transport.error')
                  : formatPlatformLabel(parsedPreview.payload.platform)}
              </Text>
            </View>
          </View>
        ) : null}

        <Pressable
          disabled={connecting || !pairingInput.trim()}
          onPress={() => { void handleConnectUri() }}
          style={({ pressed }) => [
            styles.primaryBtn,
            {
              backgroundColor: theme.brand,
              opacity: connecting || !pairingInput.trim() ? 0.45 : pressed ? 0.85 : 1,
            },
          ]}
        >
          {connecting ? (
            <ActivityIndicator size="small" color={theme.brandOnSolid} />
          ) : (
            <Text style={[styles.primaryBtnText, { color: theme.brandOnSolid }]}>
              {t('pairing.connectUri')}
            </Text>
          )}
        </Pressable>

        {/* Manual LAN toggle */}
        <Pressable
          onPress={() => setShowManualLan(prev => !prev)}
          style={styles.manualToggle}
        >
          <Text style={[styles.manualToggleText, { color: theme.textMuted }]}>
            {t('pairing.manualToggle')}
          </Text>
          <Ionicons
            name={showManualLan ? 'chevron-up' : 'chevron-down'}
            size={15}
            color={theme.textMuted}
          />
        </Pressable>

        {showManualLan ? (
          <View style={[styles.manualBox, { borderTopColor: theme.border }]}>
            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
              {t('pairing.lanHostLabel')}
            </Text>
            <TextInput
              value={manualLanUrl}
              onChangeText={setManualLanUrl}
              placeholder={t('pairing.lanHostPlaceholder')}
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.input,
                { backgroundColor: theme.surfaceRecessed, borderColor: theme.border, color: theme.textPrimary },
              ]}
            />
            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
              {t('pairing.pairingCodeLabel')}
            </Text>
            <TextInput
              value={manualCode}
              onChangeText={setManualCode}
              placeholder={t('pairing.pairingCodePlaceholder')}
              placeholderTextColor={theme.textMuted}
              keyboardType="number-pad"
              style={[
                styles.input,
                { backgroundColor: theme.surfaceRecessed, borderColor: theme.border, color: theme.textPrimary },
              ]}
            />
            <Text style={[styles.fieldLabel, { color: theme.textMuted }]}>
              {t('pairing.hostPubKeyLabel')}
            </Text>
            <TextInput
              value={manualPublicKey}
              onChangeText={setManualPublicKey}
              placeholder={t('pairing.hostPubKeyPlaceholder')}
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.input,
                { backgroundColor: theme.surfaceRecessed, borderColor: theme.border, color: theme.textPrimary },
              ]}
            />
            <Pressable
              disabled={connecting}
              onPress={() => { void handleConnectManual() }}
              style={[styles.secondaryBtn, { backgroundColor: theme.surfaceRecessed, borderColor: theme.border }]}
            >
              <Text style={[styles.secondaryBtnText, { color: theme.textPrimary }]}>
                {t('pairing.connectManual')}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {errorMessage ? (
          <Text style={[styles.errorText, { color: theme.danger }]}>{errorMessage}</Text>
        ) : null}
      </View>

      {/* Divider */}
      <View style={styles.dividerRow}>
        <View style={[styles.dividerLine, { backgroundColor: theme.border }]} />
        <Text style={[styles.dividerText, { color: theme.textMuted }]}>
          {t('pairing.orDivider')}
        </Text>
        <View style={[styles.dividerLine, { backgroundColor: theme.border }]} />
      </View>

      {/* Interactive Live Demo CTA */}
      <Pressable
        disabled={connecting}
        onPress={() => { void handleEnterDemo() }}
        style={({ pressed }) => [
          styles.demoBtn,
          {
            backgroundColor: theme.surface,
            borderColor: theme.borderStrong,
            opacity: pressed ? 0.82 : 1,
          },
        ]}
      >
        <Ionicons name="play" size={15} color={theme.brand} />
        <Text style={[styles.demoBtnText, { color: theme.textPrimary }]}>
          {t('pairing.tryDemo')}
        </Text>
      </Pressable>
      <Text style={[styles.demoHint, { color: theme.textMuted }]}>
        {t('pairing.demoHint')}
      </Text>

      {/* E2EE Footer */}
      <View style={styles.footer}>
        <Ionicons name="lock-closed-outline" size={12} color={theme.textMuted} />
        <Text style={[styles.footerText, { color: theme.textMuted }]}>
          {t('pairing.securityFoot')}
        </Text>
      </View>

      <QrScannerModal
        visible={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(raw) => {
          setScannerOpen(false)
          setPairingInput(raw)
          void handleConnectUri(raw)
        }}
      />
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  scrollContent: {
    paddingHorizontal: 18,
    paddingTop: 12,
    paddingBottom: 32,
    gap: 16,
  },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  brandIcon: {
    width: 28,
    height: 28,
    borderRadius: 8,
  },
  brandName: {
    fontSize: 15,
    fontWeight: '700',
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  circleBtn: {
    height: 36,
    minWidth: 36,
    paddingHorizontal: 11,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  langText: {
    fontSize: 12,
    fontWeight: '600',
  },
  hero: {
    alignItems: 'center',
    marginTop: 6,
    gap: 8,
  },
  heroBadge: {
    width: 60,
    height: 60,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: {
    fontSize: 21,
    fontWeight: '700',
    textAlign: 'center',
  },
  heroSubtitle: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 19,
    maxWidth: 310,
  },
  qrCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 14,
    borderRadius: 16,
    borderWidth: 1,
  },
  qrIconBox: {
    width: 46,
    height: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  qrCopy: {
    flex: 1,
    minWidth: 0,
  },
  qrTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  qrHint: {
    fontSize: 12,
    marginTop: 2,
    lineHeight: 17,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 15,
    gap: 11,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  sectionLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  pasteAction: {
    fontSize: 12,
    fontWeight: '600',
  },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 11,
    fontSize: 13.5,
  },
  previewPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 11,
    paddingVertical: 8,
    borderRadius: 10,
  },
  previewHost: {
    fontSize: 12,
    fontWeight: '600',
    flex: 1,
  },
  platformTag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  platformTagText: {
    fontSize: 11,
    fontWeight: '700',
  },
  primaryBtn: {
    height: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtnText: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  manualToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingVertical: 6,
  },
  manualToggleText: {
    fontSize: 12.5,
    fontWeight: '500',
  },
  manualBox: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    gap: 8,
  },
  fieldLabel: {
    fontSize: 11.5,
    fontWeight: '600',
  },
  secondaryBtn: {
    height: 42,
    borderRadius: 11,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  secondaryBtnText: {
    fontSize: 13.5,
    fontWeight: '600',
  },
  errorText: {
    fontSize: 12,
    lineHeight: 17,
  },
  dividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  dividerLine: {
    flex: 1,
    height: StyleSheet.hairlineWidth,
  },
  dividerText: {
    fontSize: 12,
  },
  demoBtn: {
    height: 48,
    borderRadius: 14,
    borderWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  demoBtnText: {
    fontSize: 14.5,
    fontWeight: '700',
  },
  demoHint: {
    fontSize: 12,
    textAlign: 'center',
    lineHeight: 17,
    paddingHorizontal: 8,
    marginTop: -8,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 6,
  },
  footerText: {
    fontSize: 11,
  },
})
