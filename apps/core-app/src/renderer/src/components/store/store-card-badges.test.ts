import { describe, expect, it } from 'vitest'
import {
  formatCompactMetric,
  resolveCardStatusBadge,
  resolveCategoryBadge,
  resolveExtraStoreBadges,
  resolveStoreDownloadsText,
  resolveStoreRatingText
} from './store-card-badges'

const t = (key: string) =>
  ({
    'store.categories.utilities': '实用工具',
    'store.clientManaged': '随客户端更新',
    'store.clientManagedShort': '内置',
    'store.clientManagedHint': '此内置插件由 Tuff 客户端管理',
    'store.installed': '已安装',
    'store.incompatible': '与当前版本不适配，需要更新 Tuff',
    'store.detailDialog.incompatible': '不兼容',
    'store.installation.status.awaitingConfirm': '等待确认',
    'store.installation.status.queued': '排队中',
    'store.installation.status.completed': '已安装'
  })[key] ?? key

describe('store-card-badges', () => {
  it('strips verified, official, official-scope and duplicates of category/npm', () => {
    const officialCardBadges = resolveExtraStoreBadges(
      {
        category: 'tools',
        metadata: { badges: ['official', 'verified'] }
      },
      '实用工具'
    )
    expect(officialCardBadges).toEqual([])

    const npmCardBadges = resolveExtraStoreBadges(
      {
        category: 'npm',
        metadata: { badges: ['official-scope', 'npm'] }
      },
      'npm'
    )
    expect(npmCardBadges).toEqual([])
  })

  it('retains meaningful non-redundant badges with semantic TxStatusBadge tones', () => {
    const betaBadges = resolveExtraStoreBadges(
      {
        category: 'utilities',
        metadata: { badges: ['official', 'verified', 'beta', 'featured'] }
      },
      '实用工具',
      2
    )
    expect(betaBadges).toEqual([
      { key: 'badge:beta', text: 'beta', status: 'warning', icon: 'i-ri-flask-line' },
      { key: 'badge:featured', text: 'featured', status: 'success', icon: 'i-ri-sparkling-line' }
    ])
  })

  it('maps category labels and icons cleanly', () => {
    expect(resolveCategoryBadge('tools', t)).toEqual({
      key: 'category:utilities',
      text: '实用工具',
      status: 'muted',
      icon: 'i-ri-tools-line'
    })
    expect(resolveCategoryBadge('npm', t)).toEqual({
      key: 'category:npm',
      text: 'npm',
      status: 'info',
      icon: 'i-ri-npmjs-line'
    })
  })

  it('maps passive plugin states to TxStatusBadge and leaves actionable states to StoreInstallButton', () => {
    expect(resolveCardStatusBadge({ isBundledManaged: true }, t)).toMatchObject({
      text: '内置',
      status: 'muted',
      icon: 'i-ri-shield-check-line'
    })
    expect(resolveCardStatusBadge({ isInstalled: true, hasUpgrade: false }, t)).toMatchObject({
      text: '已安装',
      status: 'success'
    })
    expect(resolveCardStatusBadge({ isCompatible: false }, t)).toMatchObject({
      text: '不兼容',
      status: 'danger'
    })
    // Active and actionable states return null so StoreInstallButton renders at uniform pill size.
    expect(resolveCardStatusBadge({ isInstalled: false, isCompatible: true }, t)).toBeNull()
    expect(
      resolveCardStatusBadge({ isInstalled: true, hasUpgrade: true, isCompatible: true }, t)
    ).toBeNull()
    expect(resolveCardStatusBadge({ installTask: { stage: 'queued' } as never }, t)).toBeNull()
    expect(
      resolveCardStatusBadge({ installTask: { stage: 'awaiting-confirmation' } as never }, t)
    ).toBeNull()
    expect(
      resolveCardStatusBadge({ installTask: { stage: 'downloading', progress: 42 } as never }, t)
    ).toBeNull()
  })

  it('hides zero downloads and zero ratings while compactly formatting positive metrics', () => {
    expect(formatCompactMetric(0)).toBe('')
    expect(formatCompactMetric(1250)).toBe('1.3k')
    expect(resolveStoreDownloadsText({ downloads: 0 })).toBe('')
    expect(resolveStoreDownloadsText({ metadata: { installs: 2400 } })).toBe('2.4k')
    expect(resolveStoreRatingText({ rating: 0 })).toBe('')
    expect(resolveStoreRatingText({ rating: 4.8 })).toBe('4.8')
    expect(resolveStoreRatingText({ metadata: { stars: 387 } })).toBe('387')
  })
})
