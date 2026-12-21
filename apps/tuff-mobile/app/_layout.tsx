import '@/platform/install-webcrypto'
import * as Linking from 'expo-linking'
import { Stack } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import * as SystemUI from 'expo-system-ui'
import React, { useEffect, useRef } from 'react'
import { AppState } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { ToastHost } from '@/components/ToastHost'
import { useTuffTheme } from '@/hooks/useTuffContext'
import { useCompanionStore } from '@/stores/companion'

export default function RootLayout() {
  const theme = useTuffTheme()
  const hydratePersistedState = useCompanionStore(s => s.hydratePersistedState)
  const resumeForeground = useCompanionStore(s => s.resumeForeground)
  const connectByUri = useCompanionStore(s => s.connectByUri)
  const showToast = useCompanionStore(s => s.showToast)
  const incomingUrl = Linking.useURL()
  const lastHandledUrlRef = useRef<string | null>(null)

  useEffect(() => {
    void hydratePersistedState().catch(() => {
      // Fail-closed error is already captured in store.lastError.
    })
  }, [hydratePersistedState])

  useEffect(() => {
    void SystemUI.setBackgroundColorAsync(theme.canvas).catch(() => {})
  }, [theme.canvas])

  useEffect(() => {
    const sub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active')
        void resumeForeground()
    })
    return () => sub.remove()
  }, [resumeForeground])

  useEffect(() => {
    if (!incomingUrl || incomingUrl === lastHandledUrlRef.current)
      return
    if (incomingUrl.startsWith('tuff://pair') || incomingUrl.includes('/pair?d=')) {
      lastHandledUrlRef.current = incomingUrl
      void connectByUri(incomingUrl).catch((error) => {
        showToast(error instanceof Error ? error.message : String(error), 'danger')
      })
    }
  }, [incomingUrl, connectByUri, showToast])

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: theme.canvas }}>
      <SafeAreaProvider>
        <StatusBar style={theme.isDark ? 'light' : 'dark'} />
        <Stack
          screenOptions={{
            headerShown: false,
            contentStyle: { backgroundColor: theme.canvas },
          }}
        >
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen
            name="sessions"
            options={{
              presentation: 'modal',
              headerShown: false,
            }}
          />
          <Stack.Screen
            name="new-session"
            options={{
              presentation: 'modal',
              headerShown: false,
            }}
          />
          <Stack.Screen
            name="pair"
            options={{
              presentation: 'modal',
              headerShown: false,
            }}
          />
        </Stack>
        <ToastHost />
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}
