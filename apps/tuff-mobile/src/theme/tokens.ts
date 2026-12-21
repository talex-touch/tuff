import { useColorScheme } from 'react-native'

export type ThemeMode = 'system' | 'light' | 'dark'

export interface ThemePalette {
  isDark: boolean
  canvas: string
  surface: string
  surfaceElevated: string
  surfaceRecessed: string
  border: string
  borderStrong: string
  textPrimary: string
  textSecondary: string
  textMuted: string
  brand: string
  brandSoft: string
  brandOnSolid: string
  success: string
  successSoft: string
  warning: string
  warningSoft: string
  danger: string
  dangerSoft: string
  info: string
  infoSoft: string
  codeBg: string
  diffAddBg: string
  diffAddText: string
  diffDelBg: string
  diffDelText: string
  diffHunkText: string
  tabBarBg: string
  tabBarTint: string
  tabBarInactive: string
}

export const DARK_PALETTE: ThemePalette = {
  isDark: true,
  canvas: '#0B0D11',
  surface: '#12161F',
  surfaceElevated: '#181E2A',
  surfaceRecessed: '#1C2230',
  border: 'rgba(255, 255, 255, 0.08)',
  borderStrong: 'rgba(255, 255, 255, 0.16)',
  textPrimary: '#F3F6FC',
  textSecondary: '#A8B3C7',
  textMuted: '#6C788E',
  brand: '#4F93FF',
  brandSoft: 'rgba(79, 147, 255, 0.15)',
  brandOnSolid: '#FFFFFF',
  success: '#34D399',
  successSoft: 'rgba(52, 211, 153, 0.14)',
  warning: '#FBBF24',
  warningSoft: 'rgba(251, 191, 36, 0.15)',
  danger: '#F87171',
  dangerSoft: 'rgba(248, 113, 113, 0.15)',
  info: '#60A5FA',
  infoSoft: 'rgba(96, 165, 250, 0.14)',
  codeBg: '#0E121A',
  diffAddBg: 'rgba(52, 211, 153, 0.13)',
  diffAddText: '#6EE7B7',
  diffDelBg: 'rgba(248, 113, 113, 0.14)',
  diffDelText: '#FCA5A5',
  diffHunkText: '#7DD3FC',
  tabBarBg: '#10141D',
  tabBarTint: '#4F93FF',
  tabBarInactive: '#7E8AA0',
}

export const LIGHT_PALETTE: ThemePalette = {
  isDark: false,
  canvas: '#F5F7FB',
  surface: '#FFFFFF',
  surfaceElevated: '#FFFFFF',
  surfaceRecessed: '#EBEEF5',
  border: 'rgba(15, 23, 42, 0.08)',
  borderStrong: 'rgba(15, 23, 42, 0.16)',
  textPrimary: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#64748B',
  brand: '#2563EB',
  brandSoft: 'rgba(37, 99, 235, 0.10)',
  brandOnSolid: '#FFFFFF',
  success: '#059669',
  successSoft: 'rgba(5, 150, 105, 0.11)',
  warning: '#D97706',
  warningSoft: 'rgba(217, 119, 6, 0.12)',
  danger: '#DC2626',
  dangerSoft: 'rgba(220, 38, 38, 0.11)',
  info: '#2563EB',
  infoSoft: 'rgba(37, 99, 235, 0.10)',
  codeBg: '#F1F5F9',
  diffAddBg: 'rgba(16, 185, 129, 0.12)',
  diffAddText: '#047857',
  diffDelBg: 'rgba(239, 68, 68, 0.12)',
  diffDelText: '#B91C1C',
  diffHunkText: '#0369A1',
  tabBarBg: '#FFFFFF',
  tabBarTint: '#2563EB',
  tabBarInactive: '#64748B',
}

export function resolvePalette(mode: ThemeMode, systemScheme: 'light' | 'dark' | null | undefined): ThemePalette {
  if (mode === 'dark')
    return DARK_PALETTE
  if (mode === 'light')
    return LIGHT_PALETTE
  return systemScheme === 'light' ? LIGHT_PALETTE : DARK_PALETTE
}

export function useThemePalette(mode: ThemeMode): ThemePalette {
  const systemScheme = useColorScheme()
  return resolvePalette(mode, systemScheme)
}
