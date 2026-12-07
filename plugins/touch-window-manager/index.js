const { plugin, logger, TuffItemBuilder, platform: hostPlatform } = globalThis

const PLUGIN_NAME = 'touch-window-manager'
const SOURCE_ID = 'plugin-features'
const FEATURE_WINDOW_APP = 'window-app'
const FEATURE_WINDOW_COMMANDS = 'window-commands'
const FEATURE_WINDOW_LAYOUTS = 'window-layouts'
const FEATURE_SWITCH_WINDOWS = 'switch-windows'
const FEATURE_SWITCH_WINDOWS_BACKWARDS = 'switch-windows-backwards'
const FEATURE_MENUBAR_SEARCH = 'menubar-search'

const ICON = { type: 'class', value: 'i-ri-window-line' }
const COMMAND_ICON = { type: 'class', value: 'i-ri-layout-grid-line' }
const LAYOUT_ICON = { type: 'class', value: 'i-ri-layout-masonry-line' }
const SWITCH_ICON = { type: 'class', value: 'i-ri-stack-line' }
const MENU_ICON = { type: 'class', value: 'i-ri-menu-search-line' }

const WINDOW_LIMIT = 20
const APP_LIMIT = 8
const SWITCH_LIMIT = 30
const MENUBAR_LIMIT = 40
const MAX_RECENT_SWITCH_KEYS = 64

const ACTIONS = new Set(['activate', 'snap-left', 'snap-right', 'topmost-toggle', 'close', 'hide', 'quit', 'launch'])
const EXTENDED_ACTIONS = new Set([
  'run-geometry',
  'save-layout',
  'apply-layout',
  'delete-layout',
  'quit-request',
  'confirm-quit',
  'cancel-quit',
  'press-menu-bar',
])

const ACTION_LABELS = {
  'activate': '激活',
  'snap-left': '贴左',
  'snap-right': '贴右',
  'topmost-toggle': '切换置顶',
  'close': '关闭窗口',
  'hide': '隐藏',
  'quit': '退出应用',
  'launch': '启动',
}

const GEOMETRY_COMMANDS = Object.freeze([
  // Halves (4)
  { id: 'left-half', title: 'Left Half', titleZh: '左半屏', category: '半屏', shortcut: '⌃⌥←', keywords: ['left', 'half', 'split', 'snap', '左半', '贴左'] },
  { id: 'right-half', title: 'Right Half', titleZh: '右半屏', category: '半屏', shortcut: '⌃⌥→', keywords: ['right', 'half', 'split', 'snap', '右半', '贴右'] },
  { id: 'top-half', title: 'Top Half', titleZh: '上半屏', category: '半屏', shortcut: '⌃⌥↑', keywords: ['top', 'upper', 'half', '上半'] },
  { id: 'bottom-half', title: 'Bottom Half', titleZh: '下半屏', category: '半屏', shortcut: '⌃⌥↓', keywords: ['bottom', 'lower', 'half', '下半'] },
  // Thirds (5)
  { id: 'first-third', title: 'First Third', titleZh: '左三分之一', category: '三分屏', shortcut: '⌃⌥D', keywords: ['first', 'left', 'third', '1/3', '左三分之一'] },
  { id: 'center-third', title: 'Center Third', titleZh: '中三分之一', category: '三分屏', shortcut: '⌃⌥F', keywords: ['center', 'middle', 'third', '1/3', '中三分之一'] },
  { id: 'last-third', title: 'Last Third', titleZh: '右三分之一', category: '三分屏', shortcut: '⌃⌥G', keywords: ['last', 'right', 'third', '1/3', '右三分之一'] },
  { id: 'first-two-thirds', title: 'First Two Thirds', titleZh: '左三分之二', category: '三分屏', shortcut: '⌃⌥E', keywords: ['first', 'two', 'thirds', '2/3', '左三分之二'] },
  { id: 'last-two-thirds', title: 'Last Two Thirds', titleZh: '右三分之二', category: '三分屏', shortcut: '⌃⌥T', keywords: ['last', 'two', 'thirds', '2/3', '右三分之二'] },
  // Quarters (4)
  { id: 'top-left-quarter', title: 'Top Left Quarter', titleZh: '左上四分之一', category: '四分屏', shortcut: '⌃⌥U', keywords: ['top', 'left', 'quarter', 'corner', '1/4', '左上角'] },
  { id: 'top-right-quarter', title: 'Top Right Quarter', titleZh: '右上四分之一', category: '四分屏', shortcut: '⌃⌥I', keywords: ['top', 'right', 'quarter', 'corner', '1/4', '右上角'] },
  { id: 'bottom-left-quarter', title: 'Bottom Left Quarter', titleZh: '左下四分之一', category: '四分屏', shortcut: '⌃⌥J', keywords: ['bottom', 'left', 'quarter', 'corner', '1/4', '左下角'] },
  { id: 'bottom-right-quarter', title: 'Bottom Right Quarter', titleZh: '右下四分之一', category: '四分屏', shortcut: '⌃⌥K', keywords: ['bottom', 'right', 'quarter', 'corner', '1/4', '右下角'] },
  // Sixths (6)
  { id: 'top-left-sixth', title: 'Top Left Sixth', titleZh: '左上六分之一', category: '六分屏', shortcut: '', keywords: ['top', 'left', 'sixth', '1/6', '六宫格'] },
  { id: 'top-center-sixth', title: 'Top Center Sixth', titleZh: '中上六分之一', category: '六分屏', shortcut: '', keywords: ['top', 'center', 'sixth', '1/6', '六宫格'] },
  { id: 'top-right-sixth', title: 'Top Right Sixth', titleZh: '右上六分之一', category: '六分屏', shortcut: '', keywords: ['top', 'right', 'sixth', '1/6', '六宫格'] },
  { id: 'bottom-left-sixth', title: 'Bottom Left Sixth', titleZh: '左下六分之一', category: '六分屏', shortcut: '', keywords: ['bottom', 'left', 'sixth', '1/6', '六宫格'] },
  { id: 'bottom-center-sixth', title: 'Bottom Center Sixth', titleZh: '中下六分之一', category: '六分屏', shortcut: '', keywords: ['bottom', 'center', 'sixth', '1/6', '六宫格'] },
  { id: 'bottom-right-sixth', title: 'Bottom Right Sixth', titleZh: '右下六分之一', category: '六分屏', shortcut: '', keywords: ['bottom', 'right', 'sixth', '1/6', '六宫格'] },
  // Sizing & Centering (7)
  { id: 'center', title: 'Center Window', titleZh: '居中窗口', category: '尺寸', shortcut: '⌃⌥C', keywords: ['center', 'middle', '居中'] },
  { id: 'center-three-quarters', title: 'Center Three Quarters', titleZh: '居中四分之三', category: '尺寸', shortcut: '', keywords: ['center', 'three', 'quarters', '75%', '居中四分之三'] },
  { id: 'reasonable-size', title: 'Reasonable Size', titleZh: '舒适尺寸', category: '尺寸', shortcut: '', keywords: ['reasonable', 'comfortable', 'reading', '舒适', '适中'] },
  { id: 'maximize', title: 'Maximize', titleZh: '最大化', category: '尺寸', shortcut: '⌃⌥↵', keywords: ['maximize', 'full', 'fill', '最大化'] },
  { id: 'almost-maximize', title: 'Almost Maximize', titleZh: '近似最大化', category: '尺寸', shortcut: '', keywords: ['almost', 'maximize', 'margin', '90%', '近似最大化'] },
  { id: 'maximize-height', title: 'Maximize Height', titleZh: '垂直最大化', category: '尺寸', shortcut: '', keywords: ['maximize', 'height', 'vertical', '垂直最大化'] },
  { id: 'maximize-width', title: 'Maximize Width', titleZh: '水平最大化', category: '尺寸', shortcut: '', keywords: ['maximize', 'width', 'horizontal', '水平最大化'] },
  // Restore / History (1)
  { id: 'restore-frame', title: 'Restore Previous Frame', titleZh: '恢复上次窗口位置', category: '撤销', shortcut: '⌃⌥⌫', keywords: ['restore', 'undo', 'previous', '恢复', '撤销'] },
  // Resize (4)
  { id: 'make-larger', title: 'Make Larger', titleZh: '放大窗口', category: '缩放', shortcut: '⌃⌥+', keywords: ['larger', 'bigger', 'grow', '放大'] },
  { id: 'make-smaller', title: 'Make Smaller', titleZh: '缩小窗口', category: '缩放', shortcut: '⌃⌥-', keywords: ['smaller', 'shrink', 'reduce', '缩小'] },
  { id: 'make-wider', title: 'Make Wider', titleZh: '加宽窗口', category: '缩放', shortcut: '', keywords: ['wider', 'expand', '加宽'] },
  { id: 'make-narrower', title: 'Make Narrower', titleZh: '变窄窗口', category: '缩放', shortcut: '', keywords: ['narrower', 'shrink', '变窄'] },
  // Nudge (4)
  { id: 'nudge-up', title: 'Nudge Up', titleZh: '向上微调', category: '微调', shortcut: '', keywords: ['nudge', 'move', 'up', '微调', '上移'] },
  { id: 'nudge-down', title: 'Nudge Down', titleZh: '向下微调', category: '微调', shortcut: '', keywords: ['nudge', 'move', 'down', '微调', '下移'] },
  { id: 'nudge-left', title: 'Nudge Left', titleZh: '向左微调', category: '微调', shortcut: '', keywords: ['nudge', 'move', 'left', '微调', '左移'] },
  { id: 'nudge-right', title: 'Nudge Right', titleZh: '向右微调', category: '微调', shortcut: '', keywords: ['nudge', 'move', 'right', '微调', '右移'] },
  // Edges (4)
  { id: 'snap-top-edge', title: 'Snap to Top Edge', titleZh: '贴合上边缘', category: '贴边', shortcut: '', keywords: ['snap', 'edge', 'top', '贴顶'] },
  { id: 'snap-bottom-edge', title: 'Snap to Bottom Edge', titleZh: '贴合下边缘', category: '贴边', shortcut: '', keywords: ['snap', 'edge', 'bottom', '贴底'] },
  { id: 'snap-left-edge', title: 'Snap to Left Edge', titleZh: '贴合左边缘', category: '贴边', shortcut: '', keywords: ['snap', 'edge', 'left', '左边缘'] },
  { id: 'snap-right-edge', title: 'Snap to Right Edge', titleZh: '贴合右边缘', category: '贴边', shortcut: '', keywords: ['snap', 'edge', 'right', '右边缘'] },
  // Multi-Display (2)
  { id: 'next-display', title: 'Move to Next Display', titleZh: '移至下一显示器', category: '显示器', shortcut: '⌃⌥⌘→', keywords: ['next', 'display', 'screen', 'monitor', '下一显示器', '切屏'] },
  { id: 'previous-display', title: 'Move to Previous Display', titleZh: '移至上一显示器', category: '显示器', shortcut: '⌃⌥⌘←', keywords: ['previous', 'prev', 'display', 'screen', 'monitor', '上一显示器', '切屏'] },
  // Spaces (2)
  { id: 'next-space', title: 'Next Space', titleZh: '切换至下一桌面空间', category: '空间', shortcut: '⌃→', keywords: ['next', 'space', 'desktop', '下一空间', '桌面空间'], macOnly: true },
  { id: 'previous-space', title: 'Previous Space', titleZh: '切换至上一桌面空间', category: '空间', shortcut: '⌃←', keywords: ['previous', 'prev', 'space', 'desktop', '上一空间', '桌面空间'], macOnly: true },
])

const GEOMETRY_COMMAND_IDS = new Set(GEOMETRY_COMMANDS.map(cmd => cmd.id))

const UNSAVED_TITLE_PATTERNS = [
  /^\s*[•●*]\s+/,
  /\s+[•●*]\s*$/,
  /\s+[—–-]\s*(?:edited|modified|unsaved)\b/i,
  /\((?:edited|modified|unsaved|未保存|已修改)\)/i,
  /\[(?:edited|modified|unsaved|未保存|已修改)\]/i,
  /\buntitled(?:\s+\d+)?\b/i,
]

const HIGH_RISK_EDITOR_APPS = new Set([
  'code',
  'visual studio code',
  'cursor',
  'xcode',
  'textedit',
  'pages',
  'numbers',
  'keynote',
  'figma',
  'obsidian',
  'photoshop',
])

const recentSwitchOrder = []

function normalizeText(value) {
  return String(value ?? '').trim()
}

function getQueryText(query) {
  return typeof query === 'string' ? query : (query?.text ?? '')
}

function currentPlatform() {
  return typeof hostPlatform?.platform === 'string' ? hostPlatform.platform : 'unsupported'
}

function truncateText(value, max = 72) {
  const text = normalizeText(value)
  if (text.length <= max)
    return text
  return `${text.slice(0, max - 1)}...`
}

function matchesQuery(item, query) {
  const keyword = normalizeText(query).toLowerCase()
  if (!keyword)
    return true
  return `${item.name ?? ''} ${item.title ?? ''}`.toLowerCase().includes(keyword)
}

function fuzzyScore(query, candidate) {
  const needle = normalizeText(query).toLowerCase()
  if (!needle)
    return 1
  const hay = normalizeText(candidate).toLowerCase()
  if (!hay)
    return 0
  if (hay === needle)
    return 200
  if (hay.startsWith(needle))
    return 160 - Math.min(20, hay.length - needle.length)
  const subIdx = hay.indexOf(needle)
  if (subIdx >= 0)
    return 120 - Math.min(30, subIdx)

  const tokens = needle.split(/\s+/).filter(Boolean)
  if (tokens.length > 1) {
    let total = 0
    for (const tok of tokens) {
      const s = fuzzyScore(tok, hay)
      if (s <= 0)
        return 0
      total += s
    }
    return Math.round(total / tokens.length) + 15
  }

  let qIdx = 0
  let streak = 0
  let score = 0
  for (let hIdx = 0; hIdx < hay.length && qIdx < needle.length; hIdx += 1) {
    if (hay[hIdx] === needle[qIdx]) {
      qIdx += 1
      streak += 1
      const atBoundary = hIdx === 0 || /[\s\-_./:>—–|]/.test(hay[hIdx - 1])
      score += 4 + streak * 3 + (atBoundary ? 10 : 0)
    }
    else {
      streak = 0
    }
  }
  if (qIdx !== needle.length)
    return 0
  return Math.max(1, score - Math.floor(hay.length / 8))
}

function recordRecentSwitch(name, title) {
  const key = `${normalizeText(name)}::${normalizeText(title)}`
  if (!key || key === '::')
    return
  const idx = recentSwitchOrder.indexOf(key)
  if (idx >= 0)
    recentSwitchOrder.splice(idx, 1)
  recentSwitchOrder.unshift(key)
  if (recentSwitchOrder.length > MAX_RECENT_SWITCH_KEYS)
    recentSwitchOrder.length = MAX_RECENT_SWITCH_KEYS
}

function detectUnsavedQuitRisk(entry) {
  const title = normalizeText(entry?.title)
  const appName = normalizeText(entry?.name).toLowerCase()
  if (UNSAVED_TITLE_PATTERNS.some(pattern => pattern.test(title)))
    return { highRisk: true, reason: '检测到标题包含未保存或已修改标记' }
  if (HIGH_RISK_EDITOR_APPS.has(appName))
    return { highRisk: true, reason: '编辑类应用可能存在未保存的文档内容' }
  return { highRisk: false, reason: '退出应用将关闭该应用的全部窗口' }
}

function buildInfoItem({ id, featureId, title, subtitle, icon = ICON }) {
  return new TuffItemBuilder(id)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle(title)
    .setSubtitle(subtitle)
    .setIcon(icon)
    .setMeta({ pluginName: PLUGIN_NAME, featureId })
    .build()
}

function buildPermissionRequiredItem(featureId, result) {
  const guidance
    = normalizeText(result?.guidance)
      || '请在系统设置 > 隐私与安全性 > 辅助功能中授予辅助功能权限'
  return new TuffItemBuilder(`${featureId}-permission-required`)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle('需要辅助功能权限')
    .setSubtitle(guidance)
    .setIcon(ICON)
    .setMeta({
      pluginName: PLUGIN_NAME,
      featureId,
      status: 'blocked',
      reason: 'permission-required',
      ...(normalizeText(result?.permission) ? { permission: normalizeText(result.permission) } : {}),
      guidance,
      ...(normalizeText(result?.settingsUrl) ? { settingsUrl: normalizeText(result.settingsUrl) } : {}),
    })
    .build()
}

function buildManagedItem(featureId, index, entry) {
  const actions = Array.isArray(entry.actions) ? entry.actions.filter(action => ACTIONS.has(action)) : []
  const builder = new TuffItemBuilder(`${featureId}-${entry.kind}-${index}`)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle(entry.kind === 'app' ? `应用 · ${entry.name}` : entry.name)
    .setSubtitle(
      entry.kind === 'app'
        ? '宿主 inventory 签发，可打开当前运行应用'
        : `${truncateText(entry.title) || '无窗口标题'}${entry.isFront ? ' · FRONT' : ''}${entry.topmost ? ' · TOPMOST' : ''}`,
    )
    .setIcon(ICON)
    .setMeta({
      pluginName: PLUGIN_NAME,
      featureId,
      ...(actions[0] ? { defaultAction: actions[0] } : {}),
    })

  for (const action of actions) {
    builder.createAndAddAction(action, 'plugin', ACTION_LABELS[action], {
      action,
      token: entry.token,
    })
  }
  return builder.build()
}

async function publishItems(items) {
  await plugin.feature.clearItems()
  await plugin.feature.pushItems(items)
}

function blocked(reason, message, status = 'blocked') {
  return {
    externalAction: true,
    success: false,
    status,
    reason,
    message,
  }
}

function stableFailure(error) {
  const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : ''
  if (code === 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED')
    return blocked('permission-denied', '缺少 system.shell 权限')
  if (code === 'PLUGIN_HOST_CAPABILITY_PERMISSION_UNAVAILABLE')
    return blocked('permission-unavailable', '权限系统不可用')
  if (code === 'PLUGIN_HOST_PERMISSION_REQUEST_FAILED')
    return blocked('permission-check-failed', '权限请求失败')
  if (
    code === 'PLUGIN_HOST_CAPABILITY_UNAVAILABLE'
    || code === 'PLUGIN_HOST_CAPABILITY_RUNTIME_UNAVAILABLE'
    || code === 'CAPABILITY_UNAVAILABLE'
  ) {
    return blocked('capability-unavailable', '窗口管理能力不可用')
  }
  if (code === 'PLUGIN_HOST_CAPABILITY_CANCELLED')
    return blocked('cancelled', '窗口操作已取消', 'cancelled')
  if (code === 'PLUGIN_HOST_CAPABILITY_TIMEOUT')
    return blocked('timeout', '窗口操作超时', 'failed')
  return blocked('window-manager-failed', '窗口操作失败', 'failed')
}

function selectedAction(item, context) {
  const selectedId = normalizeText(context?.actionId || item?.meta?.defaultAction)
  if (!ACTIONS.has(selectedId) || !Array.isArray(item?.actions))
    return null
  const action = item.actions.find(candidate => candidate?.id === selectedId)
  const payload = action?.payload
  if (
    !payload
    || Object.keys(payload).length !== 2
    || !Object.prototype.hasOwnProperty.call(payload, 'action')
    || !Object.prototype.hasOwnProperty.call(payload, 'token')
    || payload.action !== selectedId
    || typeof payload.token !== 'string'
    || !/^wm_[\w-]{32}$/.test(payload.token)
  ) {
    return null
  }
  return { action: selectedId, token: payload.token }
}

function selectedExtendedAction(item, context) {
  const selectedId = normalizeText(context?.actionId || item?.meta?.defaultAction)
  if (!EXTENDED_ACTIONS.has(selectedId) || !Array.isArray(item?.actions))
    return null
  const action = item.actions.find(candidate => candidate?.id === selectedId)
  if (!action || !action.payload || typeof action.payload !== 'object')
    return null
  return { actionId: selectedId, payload: action.payload }
}

function resultMessage(reason) {
  if (reason === 'permission-required')
    return '需要辅助功能权限，请在系统设置中授权'
  if (reason === 'token-expired' || reason === 'token-replayed')
    return '窗口列表已过期，请重新搜索'
  if (reason === 'native-replaced')
    return '窗口或应用状态已变化，请重新搜索'
  if (reason === 'action-unsupported')
    return '当前对象不支持该动作'
  if (reason === 'platform-unsupported')
    return '当前平台暂不支持该动作'
  if (reason === 'space-control-unsupported')
    return '当前平台或环境暂不支持桌面空间切换'
  if (reason === 'no-history')
    return '当前窗口没有可恢复的历史位置'
  if (reason === 'no-target')
    return '未找到可操作的目标窗口'
  if (reason === 'layout-not-found')
    return '未找到指定的窗口布局房间'
  if (reason === 'layout-limit-reached')
    return '已达到窗口布局保存上限，请先删除旧布局'
  return '窗口令牌无效，请重新搜索'
}

function permissionRequiredBlocked(result) {
  const guidance = normalizeText(result?.guidance) || '请在系统设置 > 隐私与安全性 > 辅助功能中授予辅助功能权限'
  return {
    externalAction: true,
    success: false,
    status: 'blocked',
    reason: 'permission-required',
    message: guidance,
    ...(normalizeText(result?.permission) ? { permission: normalizeText(result.permission) } : {}),
    guidance,
    ...(normalizeText(result?.settingsUrl) ? { settingsUrl: normalizeText(result.settingsUrl) } : {}),
  }
}

async function triggerWindowCommands(featureId, query) {
  const plat = currentPlatform()
  if (plat !== 'win32' && plat !== 'darwin') {
    await publishItems([
      buildInfoItem({
        id: `${featureId}-unsupported`,
        featureId,
        title: '当前平台暂不支持窗口排版命令',
        subtitle: '仅支持 macOS 与 Windows',
        icon: COMMAND_ICON,
      }),
    ])
    return true
  }

  const keyword = normalizeText(query)
  const available = GEOMETRY_COMMANDS.filter(cmd => !cmd.macOnly || plat === 'darwin')
  const matched = available
    .map((cmd, index) => {
      if (!keyword)
        return { cmd, score: 1000 - index }
      const hay = `${cmd.id} ${cmd.title} ${cmd.titleZh} ${cmd.category} ${cmd.keywords.join(' ')}`
      const score = Math.max(
        fuzzyScore(keyword, cmd.title),
        fuzzyScore(keyword, cmd.titleZh),
        fuzzyScore(keyword, cmd.id),
        fuzzyScore(keyword, hay),
      )
      return { cmd, score }
    })
    .filter(entry => entry.score > 0)
    .sort((left, right) => right.score - left.score)

  const items = [
    buildInfoItem({
      id: `${featureId}-summary`,
      featureId,
      title: '窗口排版命令',
      subtitle: `${matched.length} / ${available.length} 条内置几何与多屏命令`,
      icon: COMMAND_ICON,
    }),
  ]

  if (matched.length === 0) {
    items.push(
      buildInfoItem({
        id: `${featureId}-empty`,
        featureId,
        title: '未找到匹配的窗口命令',
        subtitle: '试试 left half / first third / maximize / restore / next display',
        icon: COMMAND_ICON,
      }),
    )
  }
  else {
    for (const { cmd } of matched) {
      const builder = new TuffItemBuilder(`${featureId}-${cmd.id}`)
        .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
        .setTitle(`${cmd.titleZh} · ${cmd.title}`)
        .setSubtitle(`${cmd.category}${cmd.shortcut ? ` · ${cmd.shortcut}` : ''}`)
        .setIcon(COMMAND_ICON)
        .setMeta({
          pluginName: PLUGIN_NAME,
          featureId,
          defaultAction: 'run-geometry',
          commandId: cmd.id,
        })
      builder.createAndAddAction('run-geometry', 'plugin', '应用到前台窗口', {
        command: cmd.id,
      })
      items.push(builder.build())
    }
  }

  await publishItems(items)
  return true
}

async function triggerWindowLayouts(featureId, query) {
  const plat = currentPlatform()
  if (plat !== 'win32' && plat !== 'darwin') {
    await publishItems([
      buildInfoItem({
        id: `${featureId}-unsupported`,
        featureId,
        title: '当前平台暂不支持窗口布局房间',
        subtitle: '仅支持 macOS 与 Windows',
        icon: LAYOUT_ICON,
      }),
    ])
    return true
  }

  let result
  try {
    if (!plugin.windowManager || typeof plugin.windowManager.listLayouts !== 'function')
      throw Object.assign(new Error('capability unavailable'), { code: 'CAPABILITY_UNAVAILABLE' })
    result = await plugin.windowManager.listLayouts()
  }
  catch (error) {
    const failure = stableFailure(error)
    logger?.error?.(`[touch-window-manager] ${failure.reason}`)
    await publishItems([
      buildInfoItem({
        id: `${featureId}-failed`,
        featureId,
        title: failure.message,
        subtitle: '无法读取已保存的窗口布局',
        icon: LAYOUT_ICON,
      }),
    ])
    return true
  }

  if (result?.status !== 'available' || !Array.isArray(result.layouts)) {
    await publishItems([
      buildInfoItem({
        id: `${featureId}-unavailable`,
        featureId,
        title: '窗口布局列表获取失败',
        subtitle: resultMessage(result?.reason),
        icon: LAYOUT_ICON,
      }),
    ])
    return true
  }

  const rawQuery = normalizeText(query)
  const explicitSaveMatch = /^(?:save|保存)\s+(\S.*)$/i.exec(rawQuery)
  const saveCandidateName = explicitSaveMatch ? normalizeText(explicitSaveMatch[1]) : rawQuery
  const filteredLayouts = rawQuery && !explicitSaveMatch
    ? result.layouts.filter(entry => fuzzyScore(rawQuery, entry.name) > 0)
    : result.layouts

  const items = [
    buildInfoItem({
      id: `${featureId}-summary`,
      featureId,
      title: '窗口布局房间',
      subtitle: `${result.layouts.length} 个已保存房间 · 输入名称可保存当前多屏窗口排布`,
      icon: LAYOUT_ICON,
    }),
  ]

  const proposedName = saveCandidateName.slice(0, 80)
  if (proposedName) {
    const saveItem = new TuffItemBuilder(`${featureId}-save-current`)
      .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
      .setTitle(`保存当前窗口布局为「${proposedName}」`)
      .setSubtitle('捕获当前所有运行窗口与多显示器位置到 JSON 布局')
      .setIcon(LAYOUT_ICON)
      .setMeta({
        pluginName: PLUGIN_NAME,
        featureId,
        defaultAction: 'save-layout',
      })
      .createAndAddAction('save-layout', 'plugin', '保存当前布局', { name: proposedName })
      .build()
    items.push(saveItem)
  }
  else {
    const quickSave = new TuffItemBuilder(`${featureId}-save-default`)
      .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
      .setTitle('保存当前窗口布局为「Default Room」')
      .setSubtitle('或直接输入房间名称（如 Coding / Review）以自定义保存')
      .setIcon(LAYOUT_ICON)
      .setMeta({
        pluginName: PLUGIN_NAME,
        featureId,
        defaultAction: 'save-layout',
      })
      .createAndAddAction('save-layout', 'plugin', '保存布局', { name: 'Default Room' })
      .build()
    items.push(quickSave)
  }

  for (const layout of filteredLayouts) {
    const item = new TuffItemBuilder(`${featureId}-${layout.id}`)
      .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
      .setTitle(layout.name)
      .setSubtitle(`${layout.windowCount} 个窗口 · ${layout.displayCount} 个显示器 · 按回车恢复布局`)
      .setIcon(LAYOUT_ICON)
      .setMeta({
        pluginName: PLUGIN_NAME,
        featureId,
        defaultAction: 'apply-layout',
      })
      .createAndAddAction('apply-layout', 'plugin', '应用布局', { layoutId: layout.id })
      .createAndAddAction('delete-layout', 'plugin', '删除布局', { layoutId: layout.id })
      .build()
    items.push(item)
  }

  await publishItems(items)
  return true
}

async function triggerSwitchWindows(featureId, query, backwards) {
  const plat = currentPlatform()
  if (plat !== 'win32' && plat !== 'darwin') {
    await publishItems([
      buildInfoItem({
        id: `${featureId}-unsupported`,
        featureId,
        title: '当前平台暂不支持窗口切换',
        subtitle: '仅支持 macOS 与 Windows',
        icon: SWITCH_ICON,
      }),
    ])
    return true
  }

  let result
  try {
    if (!plugin.windowManager || typeof plugin.windowManager.list !== 'function')
      throw Object.assign(new Error('capability unavailable'), { code: 'CAPABILITY_UNAVAILABLE' })
    result = await plugin.windowManager.list()
  }
  catch (error) {
    const failure = stableFailure(error)
    logger?.error?.(`[touch-window-manager] ${failure.reason}`)
    await publishItems([
      buildInfoItem({
        id: `${featureId}-failed`,
        featureId,
        title: failure.message,
        subtitle: '无法读取当前打开的窗口列表',
        icon: SWITCH_ICON,
      }),
    ])
    return true
  }

  if (result?.status === 'blocked') {
    if (result.reason === 'permission-required') {
      await publishItems([buildPermissionRequiredItem(featureId, result)])
      return true
    }
    await publishItems([
      buildInfoItem({
        id: `${featureId}-blocked`,
        featureId,
        title: '窗口切换不可用',
        subtitle: resultMessage(result.reason),
        icon: SWITCH_ICON,
      }),
    ])
    return true
  }

  if (result?.status !== 'available' || !Array.isArray(result.items)) {
    await publishItems([
      buildInfoItem({
        id: `${featureId}-error`,
        featureId,
        title: '窗口列表获取失败',
        subtitle: '请稍后重试',
        icon: SWITCH_ICON,
      }),
    ])
    return true
  }

  const rawWindows = result.items.filter(entry => entry?.kind === 'window')
  const keyword = normalizeText(query)

  const rankOf = (entry) => {
    const idx = recentSwitchOrder.indexOf(`${normalizeText(entry.name)}::${normalizeText(entry.title)}`)
    return idx >= 0 ? idx : MAX_RECENT_SWITCH_KEYS + 1
  }

  let orderedWindows
  if (!keyword) {
    const nonFront = rawWindows
      .filter(entry => !entry.isFront)
      .sort((a, b) => rankOf(a) - rankOf(b))
    const front = rawWindows.filter(entry => entry.isFront)
    orderedWindows = backwards ? [...nonFront.reverse(), ...front] : [...nonFront, ...front]
  }
  else {
    const scored = rawWindows
      .map((entry, idx) => {
        const best = Math.max(
          fuzzyScore(keyword, entry.name),
          fuzzyScore(keyword, entry.title),
          fuzzyScore(keyword, `${entry.name} ${entry.title}`),
        )
        return { entry, score: best, rank: rankOf(entry), idx }
      })
      .filter(item => item.score > 0)
      .sort((a, b) => {
        if (b.score !== a.score)
          return b.score - a.score
        return backwards ? b.rank - a.rank : a.rank - b.rank
      })
    orderedWindows = scored.map(item => item.entry)
  }

  const visibleWindows = orderedWindows.slice(0, SWITCH_LIMIT)
  const items = [
    buildInfoItem({
      id: `${featureId}-summary`,
      featureId,
      title: backwards ? '反向切换窗口' : '切换窗口',
      subtitle: `${visibleWindows.length} 个打开窗口 · 回车切至前台 · ⌃⇧Q 安全退出应用`,
      icon: SWITCH_ICON,
    }),
  ]

  if (visibleWindows.length === 0) {
    items.push(
      buildInfoItem({
        id: `${featureId}-empty`,
        featureId,
        title: '未找到匹配的打开窗口',
        subtitle: keyword ? '请调整搜索关键词' : '当前没有可切换的应用窗口',
        icon: SWITCH_ICON,
      }),
    )
  }
  else {
    visibleWindows.forEach((entry, index) => {
      const risk = detectUnsavedQuitRisk(entry)
      const subtitleParts = [truncateText(entry.title) || '无窗口标题']
      if (entry.isFront)
        subtitleParts.push('当前前台')
      if (risk.highRisk)
        subtitleParts.push('可能含未保存内容')

      const builder = new TuffItemBuilder(`${featureId}-win-${index}`)
        .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
        .setTitle(entry.name)
        .setSubtitle(subtitleParts.join(' · '))
        .setIcon(SWITCH_ICON)
        .setMeta({
          pluginName: PLUGIN_NAME,
          featureId,
          defaultAction: 'activate',
          appName: entry.name,
          windowTitle: entry.title,
          highRiskQuit: risk.highRisk,
          quitShortcut: '⌃⇧Q',
        })

      const entryActions = Array.isArray(entry.actions) ? entry.actions : []
      if (entryActions.includes('activate')) {
        builder.createAndAddAction('activate', 'plugin', '切换到此窗口', {
          action: 'activate',
          token: entry.token,
        })
      }
      if (entryActions.includes('close')) {
        builder.createAndAddAction('close', 'plugin', '关闭窗口', {
          action: 'close',
          token: entry.token,
        })
      }
      if (entryActions.includes('hide')) {
        builder.createAndAddAction('hide', 'plugin', '隐藏应用', {
          action: 'hide',
          token: entry.token,
        })
      }
      if (entryActions.includes('quit')) {
        builder.createAndAddAction('quit-request', 'plugin', '退出应用 (⌃⇧Q)', {
          token: entry.token,
          appName: entry.name,
          windowTitle: entry.title,
          highRisk: risk.highRisk,
          riskReason: risk.reason,
        })
      }
      items.push(builder.build())
    })
  }

  await publishItems(items)
  return true
}

async function triggerMenuBarSearch(featureId, query) {
  if (currentPlatform() !== 'darwin') {
    await publishItems([
      buildInfoItem({
        id: `${featureId}-unsupported`,
        featureId,
        title: '搜索菜单栏仅支持 macOS',
        subtitle: '依赖 macOS 辅助功能（AXMenuBar）接口',
        icon: MENU_ICON,
      }),
    ])
    return true
  }

  let result
  try {
    if (!plugin.windowManager || typeof plugin.windowManager.listMenuBar !== 'function')
      throw Object.assign(new Error('capability unavailable'), { code: 'CAPABILITY_UNAVAILABLE' })
    result = await plugin.windowManager.listMenuBar()
  }
  catch (error) {
    const failure = stableFailure(error)
    logger?.error?.(`[touch-window-manager] ${failure.reason}`)
    await publishItems([
      buildInfoItem({
        id: `${featureId}-failed`,
        featureId,
        title: failure.message,
        subtitle: '无法读取前台应用菜单栏',
        icon: MENU_ICON,
      }),
    ])
    return true
  }

  if (result?.status === 'blocked') {
    if (result.reason === 'permission-required') {
      await publishItems([buildPermissionRequiredItem(featureId, result)])
      return true
    }
    await publishItems([
      buildInfoItem({
        id: `${featureId}-blocked`,
        featureId,
        title: '菜单栏搜索不可用',
        subtitle: resultMessage(result.reason),
        icon: MENU_ICON,
      }),
    ])
    return true
  }

  if (result?.status !== 'available' || !Array.isArray(result.items)) {
    await publishItems([
      buildInfoItem({
        id: `${featureId}-error`,
        featureId,
        title: '菜单栏读取失败',
        subtitle: '请稍后重试',
        icon: MENU_ICON,
      }),
    ])
    return true
  }

  const keyword = normalizeText(query)
  const lowerKeyword = keyword.toLowerCase()
  const ranked = result.items
    .map((entry, index) => {
      if (!keyword)
        return { entry, score: 1000 - index }
      const leafScore = fuzzyScore(keyword, entry.title)
      const crumbScore = fuzzyScore(keyword, entry.breadcrumb)
      const acronym = String(entry.breadcrumb || '')
        .split(' > ')
        .map(seg => seg.trim()[0] || '')
        .join('')
        .toLowerCase()
      const acronymScore = acronym && acronym.startsWith(lowerKeyword) ? 145 : 0
      const best = Math.max(leafScore > 0 ? leafScore + 25 : 0, crumbScore, acronymScore)
      return { entry, score: best }
    })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MENUBAR_LIMIT)

  const appLabel = normalizeText(result.appName) || '前台应用'
  const items = [
    buildInfoItem({
      id: `${featureId}-summary`,
      featureId,
      title: `菜单栏 · ${appLabel}`,
      subtitle: `${ranked.length} 个可用菜单项${result.truncated ? '（已按性能预算截断深层菜单）' : ''}`,
      icon: MENU_ICON,
    }),
  ]

  if (ranked.length === 0) {
    items.push(
      buildInfoItem({
        id: `${featureId}-empty`,
        featureId,
        title: '未找到匹配的菜单项',
        subtitle: keyword ? '试试输入菜单关键词或路径缩写（如 File Export）' : '当前前台应用没有可用菜单项',
        icon: MENU_ICON,
      }),
    )
  }
  else {
    ranked.forEach(({ entry }, index) => {
      const builder = new TuffItemBuilder(`${featureId}-item-${index}`)
        .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
        .setTitle(entry.title)
        .setSubtitle(`${entry.breadcrumb}${entry.shortcut ? ` · ${entry.shortcut}` : ''}`)
        .setIcon(MENU_ICON)
        .setMeta({
          pluginName: PLUGIN_NAME,
          featureId,
          defaultAction: 'press-menu-bar',
          breadcrumb: entry.breadcrumb,
        })
        .createAndAddAction('press-menu-bar', 'plugin', '触发菜单项', {
          action: 'press-menu-bar',
          token: entry.token,
        })
      items.push(builder.build())
    })
  }

  await publishItems(items)
  return true
}

async function dispatchExtendedAction(item, extended) {
  const { actionId, payload } = extended

  if (actionId === 'run-geometry') {
    const command = normalizeText(payload.command)
    if (!GEOMETRY_COMMAND_IDS.has(command))
      return blocked('invalid-action', '无效窗口排版命令')
    if (!plugin.windowManager || typeof plugin.windowManager.runCommand !== 'function')
      return blocked('capability-unavailable', '窗口管理能力不可用')
    try {
      const result = await plugin.windowManager.runCommand(command)
      if (result?.status === 'completed') {
        return {
          externalAction: true,
          success: true,
          status: 'completed',
          message: '窗口排版已完成',
        }
      }
      if (result?.status === 'blocked') {
        if (result.reason === 'permission-required')
          return permissionRequiredBlocked(result)
        return blocked(normalizeText(result.reason) || 'blocked', resultMessage(result.reason))
      }
      return blocked('action-failed', '窗口排版执行失败', 'failed')
    }
    catch (error) {
      const failure = stableFailure(error)
      logger?.error?.(`[touch-window-manager] ${failure.reason}`)
      return failure
    }
  }

  if (actionId === 'save-layout') {
    const name = normalizeText(payload.name)
    if (!name || name.length > 80)
      return blocked('invalid-action', '布局名称无效')
    if (!plugin.windowManager || typeof plugin.windowManager.saveLayout !== 'function')
      return blocked('capability-unavailable', '窗口布局能力不可用')
    try {
      const result = await plugin.windowManager.saveLayout(name)
      if (result?.status === 'completed') {
        return {
          externalAction: true,
          success: true,
          status: 'completed',
          message: `已保存布局「${result.layout?.name || name}」`,
        }
      }
      if (result?.status === 'blocked') {
        if (result.reason === 'permission-required')
          return permissionRequiredBlocked(result)
        return blocked(normalizeText(result.reason) || 'blocked', resultMessage(result.reason))
      }
      return blocked('layout-failed', '保存窗口布局失败', 'failed')
    }
    catch (error) {
      const failure = stableFailure(error)
      logger?.error?.(`[touch-window-manager] ${failure.reason}`)
      return failure
    }
  }

  if (actionId === 'apply-layout') {
    const layoutId = normalizeText(payload.layoutId)
    if (!/^layout_[\w-]{4,40}$/.test(layoutId))
      return blocked('invalid-action', '布局标识无效')
    if (!plugin.windowManager || typeof plugin.windowManager.applyLayout !== 'function')
      return blocked('capability-unavailable', '窗口布局能力不可用')
    try {
      const result = await plugin.windowManager.applyLayout(layoutId)
      if (result?.status === 'completed') {
        return {
          externalAction: true,
          success: true,
          status: 'completed',
          message: `已应用布局「${result.layoutName}」：恢复 ${result.applied}/${result.total} 个窗口`,
        }
      }
      if (result?.status === 'blocked') {
        if (result.reason === 'permission-required')
          return permissionRequiredBlocked(result)
        return blocked(normalizeText(result.reason) || 'blocked', resultMessage(result.reason))
      }
      return blocked('layout-failed', '应用窗口布局失败', 'failed')
    }
    catch (error) {
      const failure = stableFailure(error)
      logger?.error?.(`[touch-window-manager] ${failure.reason}`)
      return failure
    }
  }

  if (actionId === 'delete-layout') {
    const layoutId = normalizeText(payload.layoutId)
    if (!/^layout_[\w-]{4,40}$/.test(layoutId))
      return blocked('invalid-action', '布局标识无效')
    if (!plugin.windowManager || typeof plugin.windowManager.deleteLayout !== 'function')
      return blocked('capability-unavailable', '窗口布局能力不可用')
    try {
      const result = await plugin.windowManager.deleteLayout(layoutId)
      if (result?.status === 'completed') {
        return {
          externalAction: true,
          success: true,
          status: 'completed',
          message: '窗口布局已删除',
        }
      }
      if (result?.status === 'blocked')
        return blocked(normalizeText(result.reason) || 'blocked', resultMessage(result.reason))
      return blocked('layout-failed', '删除窗口布局失败', 'failed')
    }
    catch (error) {
      const failure = stableFailure(error)
      logger?.error?.(`[touch-window-manager] ${failure.reason}`)
      return failure
    }
  }

  if (actionId === 'quit-request') {
    const token = normalizeText(payload.token)
    if (!/^wm_[\w-]{32}$/.test(token))
      return blocked('invalid-action', '无效退出令牌')
    const appName = normalizeText(payload.appName) || '应用'
    const highRisk = Boolean(payload.highRisk)
    const riskReason = normalizeText(payload.riskReason) || '退出应用将关闭所有窗口'
    const featureId = normalizeText(item?.meta?.featureId) || FEATURE_SWITCH_WINDOWS
    const confirmItem = new TuffItemBuilder(`${featureId}-confirm-quit`)
      .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
      .setTitle(`确认退出「${appName}」(⌃⇧Q)`)
      .setSubtitle(highRisk ? `警告：${riskReason}，请确认未保存文档已保存` : riskReason)
      .setIcon(SWITCH_ICON)
      .setMeta({
        pluginName: PLUGIN_NAME,
        featureId,
        defaultAction: 'confirm-quit',
        highRisk,
      })
      .createAndAddAction('confirm-quit', 'plugin', `确认退出 ${appName} (⌃⇧Q)`, {
        action: 'quit',
        token,
      })
      .createAndAddAction('cancel-quit', 'plugin', '取消退出', {
        cancelled: true,
      })
      .build()
    await publishItems([confirmItem])
    return {
      externalAction: true,
      success: false,
      status: 'confirmation-required',
      reason: 'quit-confirmation-required',
      highRisk,
      shortcutHint: '⌃⇧Q',
      message: highRisk
        ? `退出「${appName}」可能丢失未保存更改，请再次确认（⌃⇧Q）`
        : `请确认是否退出「${appName}」（⌃⇧Q）`,
    }
  }

  if (actionId === 'cancel-quit') {
    return {
      externalAction: true,
      success: true,
      status: 'cancelled',
      message: '已取消退出应用',
    }
  }

  if (actionId === 'confirm-quit') {
    const token = normalizeText(payload.token)
    if (payload.action !== 'quit' || !/^wm_[\w-]{32}$/.test(token))
      return blocked('invalid-action', '无效确认退出令牌')
    if (!plugin.windowManager || typeof plugin.windowManager.act !== 'function')
      return blocked('capability-unavailable', '窗口管理能力不可用')
    try {
      const result = await plugin.windowManager.act('quit', token)
      if (result?.status === 'completed') {
        return {
          externalAction: true,
          success: true,
          status: 'completed',
          message: '已安全退出目标应用',
        }
      }
      if (result?.status === 'blocked') {
        if (result.reason === 'permission-required')
          return permissionRequiredBlocked(result)
        return blocked(normalizeText(result.reason) || 'blocked', resultMessage(result.reason))
      }
      return blocked('action-failed', '退出应用失败', 'failed')
    }
    catch (error) {
      const failure = stableFailure(error)
      logger?.error?.(`[touch-window-manager] ${failure.reason}`)
      return failure
    }
  }

  if (actionId === 'press-menu-bar') {
    const token = normalizeText(payload.token)
    if (
      Object.keys(payload).length !== 2
      || payload.action !== 'press-menu-bar'
      || !/^mb_[\w-]{32}$/.test(token)
    ) {
      return blocked('invalid-action', '无效菜单项令牌')
    }
    if (!plugin.windowManager || typeof plugin.windowManager.pressMenuBar !== 'function')
      return blocked('capability-unavailable', '菜单栏搜索能力不可用')
    try {
      const result = await plugin.windowManager.pressMenuBar(token)
      if (result?.status === 'completed') {
        return {
          externalAction: true,
          success: true,
          status: 'completed',
          message: '菜单命令已触发',
        }
      }
      if (result?.status === 'blocked') {
        if (result.reason === 'permission-required')
          return permissionRequiredBlocked(result)
        return blocked(normalizeText(result.reason) || 'blocked', resultMessage(result.reason))
      }
      return blocked('action-failed', '菜单项触发失败', 'failed')
    }
    catch (error) {
      const failure = stableFailure(error)
      logger?.error?.(`[touch-window-manager] ${failure.reason}`)
      return failure
    }
  }

  return blocked('invalid-action', '无效动作')
}

const pluginLifecycle = {
  async onInit() {},

  async onFeatureTriggered(featureId, query) {
    if (featureId === FEATURE_WINDOW_COMMANDS)
      return triggerWindowCommands(featureId, getQueryText(query))
    if (featureId === FEATURE_WINDOW_LAYOUTS)
      return triggerWindowLayouts(featureId, getQueryText(query))
    if (featureId === FEATURE_SWITCH_WINDOWS)
      return triggerSwitchWindows(featureId, getQueryText(query), false)
    if (featureId === FEATURE_SWITCH_WINDOWS_BACKWARDS)
      return triggerSwitchWindows(featureId, getQueryText(query), true)
    if (featureId === FEATURE_MENUBAR_SEARCH)
      return triggerMenuBarSearch(featureId, getQueryText(query))

    if (featureId !== FEATURE_WINDOW_APP)
      return false

    if (currentPlatform() !== 'win32' && currentPlatform() !== 'darwin') {
      await publishItems([
        buildInfoItem({
          id: `${featureId}-unsupported`,
          featureId,
          title: '当前平台暂不支持窗口管理',
          subtitle: '仅支持 Windows 与 macOS',
        }),
      ])
      return true
    }

    let result
    try {
      if (!plugin.windowManager || typeof plugin.windowManager.list !== 'function')
        throw Object.assign(new Error('capability unavailable'), { code: 'CAPABILITY_UNAVAILABLE' })
      result = await plugin.windowManager.list()
    }
    catch (error) {
      const failure = stableFailure(error)
      logger?.error?.(`[touch-window-manager] ${failure.reason}`)
      await publishItems([
        buildInfoItem({
          id: `${featureId}-failed`,
          featureId,
          title: failure.message,
          subtitle: '窗口与应用身份只由宿主读取和签发',
        }),
      ])
      return true
    }

    if (result?.status === 'blocked') {
      if (result.reason === 'permission-required') {
        await publishItems([buildPermissionRequiredItem(featureId, result)])
        return true
      }
      await publishItems([
        buildInfoItem({
          id: `${featureId}-blocked`,
          featureId,
          title: result.reason === 'platform-unsupported' ? '当前平台暂不支持窗口管理' : '窗口管理不可用',
          subtitle: '窗口与应用身份只由宿主读取和签发',
        }),
      ])
      return true
    }
    if (result?.status !== 'available' || !Array.isArray(result.items)) {
      await publishItems([
        buildInfoItem({
          id: `${featureId}-failed`,
          featureId,
          title: '窗口列表获取失败',
          subtitle: '请稍后重试',
        }),
      ])
      return true
    }

    const keyword = getQueryText(query)
    const windows = result.items
      .filter(entry => entry?.kind === 'window' && matchesQuery(entry, keyword))
      .slice(0, WINDOW_LIMIT)
    const apps = result.items.filter(entry => entry?.kind === 'app' && matchesQuery(entry, keyword)).slice(0, APP_LIMIT)
    const items = [
      buildInfoItem({
        id: `${featureId}-summary`,
        featureId,
        title: '窗口管理',
        subtitle: `${windows.length} 个窗口 · ${apps.length} 个宿主应用令牌`,
      }),
    ]

    if (windows.length > 0) {
      items.push(
        buildInfoItem({
          id: `${featureId}-section-windows`,
          featureId,
          title: '当前窗口',
          subtitle: '令牌短期有效且单次使用',
        }),
      )
      windows.forEach((entry, index) => items.push(buildManagedItem(featureId, index, entry)))
    }
    if (apps.length > 0) {
      items.push(
        buildInfoItem({
          id: `${featureId}-section-apps`,
          featureId,
          title: '可启动应用',
          subtitle: '仅限宿主 inventory 中的应用',
        }),
      )
      apps.forEach((entry, index) => items.push(buildManagedItem(featureId, index, entry)))
    }
    if (windows.length === 0 && apps.length === 0) {
      items.push(
        buildInfoItem({
          id: `${featureId}-empty`,
          featureId,
          title: '暂无匹配窗口',
          subtitle: keyword ? '请调整搜索关键词' : '打开应用窗口后再试',
        }),
      )
    }

    await publishItems(items)
    return true
  },

  async onItemAction(item, context = {}) {
    if (item?.meta?.pluginName && item.meta.pluginName !== PLUGIN_NAME)
      return

    const candidateActionId = normalizeText(context?.actionId || item?.meta?.defaultAction)
    if (EXTENDED_ACTIONS.has(candidateActionId)) {
      const extended = selectedExtendedAction(item, context)
      if (!extended)
        return blocked('invalid-action', '无效窗口动作')
      return dispatchExtendedAction(item, extended)
    }

    if (!ACTIONS.has(candidateActionId))
      return

    const selected = selectedAction(item, context)
    if (!selected)
      return blocked('invalid-action', '无效窗口动作')
    if (!plugin.windowManager || typeof plugin.windowManager.act !== 'function')
      return blocked('capability-unavailable', '窗口管理能力不可用')

    try {
      const result = await plugin.windowManager.act(selected.action, selected.token)
      if (result?.status === 'completed') {
        if (selected.action === 'activate' && item?.meta?.appName)
          recordRecentSwitch(item.meta.appName, item.meta.windowTitle || item.title)
        return {
          externalAction: true,
          success: true,
          status: 'completed',
          message: '窗口动作已完成',
        }
      }
      if (result?.status === 'blocked') {
        if (result.reason === 'permission-required')
          return permissionRequiredBlocked(result)
        return blocked(normalizeText(result.reason) || 'blocked', resultMessage(result.reason))
      }
      return blocked('action-failed', '窗口动作执行失败', 'failed')
    }
    catch (error) {
      const failure = stableFailure(error)
      logger?.error?.(`[touch-window-manager] ${failure.reason}`)
      return failure
    }
  },

  async onDestroy() {},
}

module.exports = pluginLifecycle
