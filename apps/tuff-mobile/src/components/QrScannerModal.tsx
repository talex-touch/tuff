import { Ionicons } from '@expo/vector-icons'
import { CameraView, useCameraPermissions } from 'expo-camera'
import React, { useRef } from 'react'
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native'
import { SafeAreaView } from 'react-native-safe-area-context'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'

interface QrScannerModalProps {
  visible: boolean
  onClose: () => void
  onDetected: (rawValue: string) => void
}

export function QrScannerModal({ visible, onClose, onDetected }: QrScannerModalProps) {
  const [permission, requestPermission] = useCameraPermissions()
  const scannedRef = useRef(false)
  const theme = useTuffTheme()
  const { t } = useI18n()

  const handleClose = () => {
    scannedRef.current = false
    onClose()
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={handleClose}>
      <SafeAreaView style={[styles.container, { backgroundColor: '#05070A' }]}>
        <View style={styles.header}>
          <Text style={styles.title}>{t('scanner.title')}</Text>
          <Pressable onPress={handleClose} style={styles.closeBtn}>
            <Ionicons name="close" size={22} color="#F3F6FC" />
          </Pressable>
        </View>

        {!permission ? (
          <View style={styles.centerBox}>
            <Text style={styles.hint}>{t('scanner.starting')}</Text>
          </View>
        ) : !permission.granted ? (
          <View style={styles.centerBox}>
            <Ionicons name="camera-outline" size={44} color={theme.brand} />
            <Text style={styles.hint}>{t('scanner.permissionDenied')}</Text>
            <Pressable
              onPress={() => { void requestPermission() }}
              style={[styles.primaryBtn, { backgroundColor: theme.brand }]}
            >
              <Text style={styles.primaryBtnText}>{t('pairing.scanQr')}</Text>
            </Pressable>
            <Pressable onPress={handleClose} style={styles.secondaryBtn}>
              <Text style={styles.secondaryBtnText}>{t('scanner.usePaste')}</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.cameraWrap}>
            <CameraView
              style={StyleSheet.absoluteFill}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={({ data }) => {
                if (scannedRef.current || !data?.trim())
                  return
                scannedRef.current = true
                onDetected(data.trim())
                setTimeout(() => {
                  scannedRef.current = false
                }, 1500)
              }}
            />
            <View pointerEvents="none" style={styles.overlay}>
              <View style={[styles.reticle, { borderColor: theme.brand }]} />
              <Text style={styles.overlayHint}>{t('scanner.hint')}</Text>
            </View>
          </View>
        )}
      </SafeAreaView>
    </Modal>
  )
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
  },
  title: {
    color: '#F3F6FC',
    fontSize: 16,
    fontWeight: '700',
  },
  closeBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerBox: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
    gap: 16,
  },
  hint: {
    color: '#A8B3C7',
    fontSize: 14,
    textAlign: 'center',
    lineHeight: 21,
  },
  primaryBtn: {
    paddingHorizontal: 20,
    paddingVertical: 12,
    borderRadius: 12,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontSize: 14,
    fontWeight: '600',
  },
  secondaryBtn: {
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  secondaryBtnText: {
    color: '#A8B3C7',
    fontSize: 13,
  },
  cameraWrap: {
    flex: 1,
    overflow: 'hidden',
    borderRadius: 20,
    margin: 12,
  },
  overlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 24,
    gap: 22,
  },
  reticle: {
    width: 240,
    height: 240,
    borderRadius: 24,
    borderWidth: 2.5,
    backgroundColor: 'rgba(0,0,0,0.08)',
  },
  overlayHint: {
    color: '#F3F6FC',
    fontSize: 13,
    textAlign: 'center',
    backgroundColor: 'rgba(11,13,17,0.72)',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 999,
    overflow: 'hidden',
  },
})
