const { plugin, permission, logger, TuffItemBuilder } = globalThis

const PLUGIN_NAME = 'touch-music'
const SOURCE_ID = 'plugin-features'
const ICON = { type: 'file', value: 'assets/logo.svg' }
const FEATURE_ID = 'touch-music'
const ACTION_OPEN_MUSIC = 'open-music'
const ACTION_OPEN_PREFERENCES = 'open-preferences'
const NETWORK_PERMISSION_ID = 'network.internet'

let runtimeGeneration = 0

function normalizeText(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function extractQueryText(query) {
  if (typeof query === 'string')
    return normalizeText(query)
  if (query && typeof query === 'object' && typeof query.text === 'string') {
    return normalizeText(query.text)
  }
  return ''
}

function stableErrorCode(error) {
  if (!error || typeof error !== 'object')
    return ''
  const descriptor = Object.getOwnPropertyDescriptor(error, 'code')
  return descriptor && 'value' in descriptor && typeof descriptor.value === 'string'
    ? descriptor.value
    : ''
}

function attachDeclarativeProps(item, { detail, section } = {}) {
  if (!item || typeof item !== 'object')
    return item
  if (!detail && !section)
    return item
  const baseRender = item.render && typeof item.render === 'object'
    ? { ...item.render }
    : {
        mode: 'default',
        basic: {
          title: item.title || '',
          ...(item.subtitle !== undefined ? { subtitle: item.subtitle } : {}),
          ...(item.icon !== undefined ? { icon: item.icon } : {}),
        },
      }
  if (detail)
    baseRender.detail = detail
  if (section)
    baseRender.section = section
  return {
    ...item,
    render: baseRender,
    ...(section ? { section } : {}),
  }
}

async function readConfiguredApiBaseUrl() {
  const prefs = plugin?.preferences
  if (!prefs || (typeof prefs.get !== 'function' && typeof prefs.getAll !== 'function')) {
    return { checked: false, apiBaseUrl: '' }
  }
  try {
    let raw = ''
    if (typeof prefs.get === 'function') {
      raw = normalizeText(await prefs.get('apiBaseUrl'))
    }
    else if (typeof prefs.getAll === 'function') {
      const all = await prefs.getAll()
      raw = normalizeText(all?.apiBaseUrl)
    }
    return { checked: true, apiBaseUrl: raw }
  }
  catch {
    return { checked: true, apiBaseUrl: '' }
  }
}

async function checkNetworkPermission(deniedReason = 'network-internet-permission-required') {
  if (!permission || typeof permission.check !== 'function') {
    return { granted: false, reason: 'permission-sdk-unavailable' }
  }
  try {
    const granted = await permission.check(NETWORK_PERMISSION_ID)
    if (granted === true) {
      return { granted: true, reason: '' }
    }
    return { granted: false, reason: deniedReason }
  }
  catch (error) {
    const code = stableErrorCode(error)
    if (code.includes('PERMISSION_UNAVAILABLE')) {
      return { granted: false, reason: 'permission-unavailable' }
    }
    if (code.includes('PERMISSION_DENIED')) {
      return { granted: false, reason: 'permission-denied' }
    }
    return { granted: false, reason: 'permission-check-failed' }
  }
}

function permissionSubtitle(reason) {
  switch (reason) {
    case 'permission-sdk-unavailable':
      return '权限 SDK 不可用，已阻止网络访问'
    case 'permission-unavailable':
      return '权限校验服务暂不可用，请稍后重试'
    case 'permission-check-failed':
      return '权限校验失败，已按安全策略拦截'
    case 'network-internet-permission-required':
    case 'permission-denied':
    default:
      return '需要授予 network.internet 权限后才能检索与播放音乐'
  }
}

function buildSetupItem() {
  const built = new TuffItemBuilder(`${FEATURE_ID}-setup`)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle('配置音乐 API 服务地址 (apiBaseUrl)')
    .setSubtitle('首次使用请先填写自建 NetEase 兼容音乐 API 地址，避免进入空白音乐面板')
    .setIcon(ICON)
    .setMeta({
      pluginName: PLUGIN_NAME,
      featureId: FEATURE_ID,
      defaultAction: ACTION_OPEN_PREFERENCES,
      setupRequired: true,
    })
    .createAndAddAction(ACTION_OPEN_PREFERENCES, 'plugin', '前往配置 API 地址', {})
    .build()

  return attachDeclarativeProps(built, {
    section: { id: 'music-setup', title: '首次使用配置' },
    detail: {
      title: '需要配置音乐 API 服务地址',
      subtitle: '自建 NetEase 兼容 HTTP API',
      metadata: [
        { label: '必填配置项', value: 'apiBaseUrl', copyable: true },
        { label: '示例地址', value: 'https://your-music-api.example.com', copyable: true },
        { label: '本机地址', value: 'http://127.0.0.1:3000', copyable: true },
      ],
      markdown: [
        '### 为什么需要配置？',
        '出于合规与稳定性要求，Touch Music 不内置第三方公共音乐代理，需要连接您自建的 NetEase 兼容 API 端点。',
        '',
        '按 **Enter** 直接打开插件偏好设置卡片完成配置。',
      ].join('\n'),
    },
  })
}

function buildMusicItem(queryText, permState, apiBaseUrl = '') {
  const title = queryText ? `搜索音乐：${queryText}` : '打开 Touch Music'
  const subtitle = permState.granted
    ? (queryText ? `在音乐面板中搜索 “${queryText}”` : '搜索曲目、播放音乐并查看逐字歌词')
    : permissionSubtitle(permState.reason)

  const built = new TuffItemBuilder(`${FEATURE_ID}-entry`)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle(title)
    .setSubtitle(subtitle)
    .setIcon(ICON)
    .setMeta({
      pluginName: PLUGIN_NAME,
      featureId: FEATURE_ID,
      defaultAction: ACTION_OPEN_MUSIC,
      permissionStatus: permState.granted ? 'granted' : permState.reason,
    })
    .createAndAddAction(ACTION_OPEN_MUSIC, 'plugin', permState.granted ? '打开音乐面板' : '授权并打开', {
      query: queryText,
    })
    .build()

  return attachDeclarativeProps(built, {
    section: { id: 'music-search', title: 'Touch Music' },
    detail: {
      title,
      subtitle,
      metadata: [
        { label: '网络权限', value: permState.granted ? '已授权' : permState.reason },
        ...(apiBaseUrl ? [{ label: 'API 服务', value: apiBaseUrl, copyable: true }] : []),
      ],
    },
  })
}

const lifecycle = {
  async onFeatureTriggered(featureId, query, _feature, signal) {
    if (featureId !== FEATURE_ID)
      return false

    const generation = ++runtimeGeneration
    if (signal?.aborted)
      return true

    try {
      const [permState, prefState] = await Promise.all([
        checkNetworkPermission(),
        readConfiguredApiBaseUrl(),
      ])
      if (generation !== runtimeGeneration || signal?.aborted)
        return true

      if (!plugin?.feature?.clearItems || !plugin?.feature?.pushItems) {
        return false
      }

      await plugin.feature.clearItems()
      if (generation !== runtimeGeneration || signal?.aborted)
        return true

      // When host preferences capability is present and required apiBaseUrl is missing,
      // invoke the host Lazy Onboarding Setup Card instead of launching into a blank WebView!
      if (prefState.checked && !prefState.apiBaseUrl) {
        if (typeof plugin.feature.setEmptyState === 'function') {
          await plugin.feature.setEmptyState({
            kind: 'setup',
            title: '请先配置音乐 API 服务地址',
            description: 'Touch Music 需要连接您自建的 NetEase 兼容音乐 API（https:// 或本机 http://localhost）。请完成配置后再打开音乐面板。',
            openPreferences: true,
            actionId: ACTION_OPEN_PREFERENCES,
            actionLabel: '前往配置 API 地址',
          })
          if (generation !== runtimeGeneration || signal?.aborted)
            return true
        }
        await plugin.feature.pushItems([buildSetupItem()])
        return true
      }

      const item = buildMusicItem(extractQueryText(query), permState, prefState.apiBaseUrl)
      await plugin.feature.pushItems([item])
      return true
    }
    catch {
      logger?.error?.('[touch-music] Failed to handle feature trigger')
      return false
    }
  },

  async onItemAction(item, context = {}) {
    const featureId = normalizeText(item?.meta?.featureId)
    if (featureId !== FEATURE_ID)
      return

    const actionId = normalizeText(
      context?.actionId || item?.meta?.actionId || item?.meta?.defaultAction || item?.actions?.[0]?.id,
    )

    if (actionId === ACTION_OPEN_PREFERENCES) {
      if (typeof plugin?.preferences?.open === 'function') {
        await plugin.preferences.open()
      }
      return {
        externalAction: true,
        success: true,
        status: 'started',
        message: '已打开 Touch Music 偏好设置',
      }
    }

    if (actionId !== ACTION_OPEN_MUSIC)
      return

    const prefState = await readConfiguredApiBaseUrl()
    if (prefState.checked && !prefState.apiBaseUrl) {
      if (typeof plugin?.preferences?.require === 'function') {
        await plugin.preferences.require('apiBaseUrl')
      }
      else if (typeof plugin?.preferences?.open === 'function') {
        await plugin.preferences.open()
      }
      return {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: 'preferences-required',
        message: '请先在插件偏好设置中配置音乐 API 服务地址 (apiBaseUrl)',
      }
    }

    const permState = await checkNetworkPermission('permission-denied')
    if (!permState.granted) {
      return {
        externalAction: true,
        success: false,
        status: 'blocked',
        reason: permState.reason,
        message: permissionSubtitle(permState.reason),
      }
    }

    return {
      externalAction: false,
      shouldActivate: true,
      success: true,
      status: 'started',
    }
  },

  async onDestroy() {
    runtimeGeneration += 1
    return true
  },
}

module.exports = lifecycle
