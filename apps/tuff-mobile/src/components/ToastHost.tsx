import React from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useTuffTheme } from '@/hooks/useTuffContext'
import { useCompanionStore } from '@/stores/companion'

export function ToastHost() {
  const toast = useCompanionStore(s => s.toast)
  const dismissToast = useCompanionStore(s => s.dismissToast)
  const theme = useTuffTheme()
  const insets = useSafeAreaInsets()

  if (!toast)
    return null

  const dotColor = toast.variant === 'success'
    ? theme.success
    : toast.variant === 'warning'
      ? theme.warning
      : toast.variant === 'danger'
        ? theme.danger
        : toast.variant === 'info'
          ? theme.info
          : theme.brand

  return (
    <View
      pointerEvents="box-none"
      style={[styles.container, { top: Math.max(insets.top + 8, 16) }]}
    >
      <Pressable
        onPress={dismissToast}
        style={[
          styles.pill,
          {
            backgroundColor: theme.surfaceElevated,
            borderColor: theme.borderStrong,
          },
        ]}
      >
        <View style={[styles.dot, { backgroundColor: dotColor }]} />
        <Text
          numberOfLines={2}
          style={[styles.label, { color: theme.textPrimary }]}
        >
          {toast.title}
        </Text>
      </Pressable>
    </View>
  )
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 999,
    alignItems: 'center',
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: '100%',
    shadowColor: '#000',
    shadowOpacity: 0.28,
    shadowRadius: 12,
    shadowOffset: { width: 0, height: 6 },
    elevation: 8,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    flexShrink: 1,
  },
})
