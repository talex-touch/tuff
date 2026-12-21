import { NativeTabs } from 'expo-router/native-tabs'
import React from 'react'
import { useI18n, useTuffTheme } from '@/hooks/useTuffContext'
import { useCompanionStore } from '@/stores/companion'

/**
 * Platform-native bottom navigation bar:
 * - iOS: UIKit `UITabBarController` (with iOS 26 Liquid Glass & native SF Symbols)
 * - Android: Material 3 `BottomNavigationView` (with Material Symbols & native indicator pill)
 */
export default function NativeTabsLayout() {
  const theme = useTuffTheme()
  const { t } = useI18n()
  const pendingInboxCount = useCompanionStore(
    s => s.inboxItems.filter(item => item.status === 'pending').length,
  )

  return (
    <NativeTabs
      backgroundColor={theme.tabBarBg}
      tintColor={theme.tabBarTint}
      iconColor={{
        default: theme.tabBarInactive,
        selected: theme.tabBarTint,
      }}
      labelStyle={{
        default: { color: theme.tabBarInactive, fontSize: 11, fontWeight: '500' },
        selected: { color: theme.tabBarTint, fontSize: 11, fontWeight: '700' },
      }}
      indicatorColor={theme.brandSoft}
      badgeBackgroundColor={theme.danger}
      labelVisibilityMode="labeled"
    >
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Icon
          sf={{
            default: 'bubble.left.and.bubble.right',
            selected: 'bubble.left.and.bubble.right.fill',
          }}
          md="chat"
        />
        <NativeTabs.Trigger.Label>{t('nav.stream')}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="inbox">
        <NativeTabs.Trigger.Icon
          sf={{
            default: 'tray',
            selected: 'tray.full.fill',
          }}
          md="inbox"
        />
        <NativeTabs.Trigger.Label>{t('nav.inbox')}</NativeTabs.Trigger.Label>
        {pendingInboxCount > 0 ? (
          <NativeTabs.Trigger.Badge>{String(pendingInboxCount)}</NativeTabs.Trigger.Badge>
        ) : null}
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="capture">
        <NativeTabs.Trigger.Icon
          sf={{
            default: 'square.and.pencil',
            selected: 'square.and.pencil',
          }}
          md="edit_note"
        />
        <NativeTabs.Trigger.Label>{t('nav.capture')}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>

      <NativeTabs.Trigger name="settings">
        <NativeTabs.Trigger.Icon
          sf={{
            default: 'gearshape',
            selected: 'gearshape.fill',
          }}
          md="settings"
        />
        <NativeTabs.Trigger.Label>{t('nav.settings')}</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  )
}
