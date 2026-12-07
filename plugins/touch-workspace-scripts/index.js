const { plugin, logger, TuffItemBuilder } = globalThis

const PLUGIN_NAME = 'touch-workspace-scripts'
const SOURCE_ID = 'plugin-features'
const FEATURE_ID = 'workspace-scripts'
const ICON = { type: 'class', value: 'i-ri-terminal-box-line' }
const ACTIONS = new Set([
  'select-workspace',
  'run-script',
  'toggle-output-mode',
  'open-output',
  'cancel-run',
])
const RUN_ID_RE = /^wsr_[\w-]{8,64}$/

let currentWorkspace = null
let currentScripts = []
let outputMode = 'window'
let activeRun = null

function locale() {
  try {
    return plugin.getLocale() === 'en-US' ? 'en' : 'zh'
  }
  catch {
    return 'zh'
  }
}

function t(zh, en) {
  return locale() === 'en' ? en : zh
}

function normalizeText(value) {
  return String(value ?? '').trim()
}

function getQueryText(query) {
  return typeof query === 'string' ? query : (query?.text ?? '')
}

function matchesQuery(name, query) {
  const keyword = normalizeText(query).toLowerCase()
  return !keyword || name.toLowerCase().includes(keyword)
}

function isValidRunId(value) {
  return typeof value === 'string' && RUN_ID_RE.test(value)
}

function buildInfoItem({ id, featureId, title, subtitle }) {
  return new TuffItemBuilder(id)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle(title)
    .setSubtitle(subtitle)
    .setIcon(ICON)
    .setMeta({ pluginName: PLUGIN_NAME, featureId })
    .build()
}

function buildSelectItem(featureId) {
  return new TuffItemBuilder(`${featureId}-select`)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle(t('选择工作区', 'Select Workspace'))
    .setSubtitle(
      currentWorkspace
        ? t(`当前：${currentWorkspace.name}`, `Current: ${currentWorkspace.name}`)
        : t('选择包含 package.json 的目录', 'Choose a directory containing package.json'),
    )
    .setIcon(ICON)
    .setMeta({
      pluginName: PLUGIN_NAME,
      featureId,
      defaultAction: 'select-workspace',
    })
    .createAndAddAction('select-workspace', 'plugin', t('选择', 'Select'), {
      operation: 'select-workspace',
    })
    .build()
}

function buildOutputModeItem(featureId) {
  const isWindow = outputMode === 'window'
  return new TuffItemBuilder(`${featureId}-output-mode`)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle(
      isWindow
        ? t('实时输出窗口：已开启', 'Live Output Window: On')
        : t('实时输出窗口：静默模式', 'Live Output Window: Silent'),
    )
    .setSubtitle(
      isWindow
        ? t('运行脚本时弹出彩色实时日志浮窗（点击切换）', 'Open ANSI-colored streaming window on run (click to switch)')
        : t('后台静默运行脚本（点击开启实时输出窗口）', 'Run silently in background (click to enable live window)'),
    )
    .setIcon(ICON)
    .setMeta({
      pluginName: PLUGIN_NAME,
      featureId,
      defaultAction: 'toggle-output-mode',
    })
    .createAndAddAction('toggle-output-mode', 'plugin', t('切换模式', 'Switch Mode'), {
      operation: 'toggle-output-mode',
    })
    .build()
}

function buildActiveRunItems(featureId) {
  if (!activeRun || !isValidRunId(activeRun.runId))
    return []
  const items = []
  if (typeof plugin.workspaceScripts?.openOutput === 'function') {
    items.push(
      new TuffItemBuilder(`${featureId}-open-output`)
        .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
        .setTitle(t(`查看输出：${activeRun.scriptName}`, `Inspect Output: ${activeRun.scriptName}`))
        .setSubtitle(t('打开当前脚本的彩色实时输出窗口', 'Open the live ANSI output window for this run'))
        .setIcon(ICON)
        .setMeta({
          pluginName: PLUGIN_NAME,
          featureId,
          defaultAction: 'open-output',
        })
        .createAndAddAction('open-output', 'plugin', t('打开窗口', 'Open Window'), {
          runId: activeRun.runId,
        })
        .build(),
    )
  }
  if (typeof plugin.workspaceScripts?.cancel === 'function') {
    items.push(
      new TuffItemBuilder(`${featureId}-cancel-run`)
        .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
        .setTitle(t(`停止脚本：${activeRun.scriptName}`, `Stop Script: ${activeRun.scriptName}`))
        .setSubtitle(t('安全终止正在运行的脚本进程', 'Terminate the active script cleanly'))
        .setIcon(ICON)
        .setMeta({
          pluginName: PLUGIN_NAME,
          featureId,
          defaultAction: 'cancel-run',
        })
        .createAndAddAction('cancel-run', 'plugin', t('停止', 'Stop'), {
          runId: activeRun.runId,
        })
        .build(),
    )
  }
  return items
}

function buildScriptItem(featureId, index, script) {
  return new TuffItemBuilder(`${featureId}-script-${index}`)
    .setSource('plugin', SOURCE_ID, PLUGIN_NAME)
    .setTitle(script.name)
    .setSubtitle(
      outputMode === 'window'
        ? t('运行 package.json 脚本（实时输出窗口）', 'Run package.json script (live output window)')
        : t('运行 package.json 脚本', 'Run package.json script'),
    )
    .setIcon(ICON)
    .setMeta({
      pluginName: PLUGIN_NAME,
      featureId,
      defaultAction: 'run-script',
    })
    .createAndAddAction('run-script', 'plugin', t('运行', 'Run'), {
      scriptToken: script.token,
    })
    .build()
}

async function publishItems(featureId, query = '') {
  const items = [buildSelectItem(featureId)]
  if (currentWorkspace) {
    items.push(
      buildInfoItem({
        id: `${featureId}-summary`,
        featureId,
        title: currentWorkspace.name,
        subtitle: t(
          `${currentScripts.length} 个短期脚本令牌`,
          `${currentScripts.length} short-lived script tokens`,
        ),
      }),
    )
    items.push(buildOutputModeItem(featureId))
    items.push(...buildActiveRunItems(featureId))
  }

  const filtered = currentScripts.filter(script => matchesQuery(script.name, query))
  filtered.forEach((script, index) => items.push(buildScriptItem(featureId, index, script)))
  if (currentWorkspace && filtered.length === 0) {
    items.push(
      buildInfoItem({
        id: `${featureId}-empty`,
        featureId,
        title: t('没有匹配脚本', 'No Matching Scripts'),
        subtitle: query
          ? t('请调整搜索关键词', 'Try another search term')
          : t('package.json 未声明可运行脚本', 'No runnable scripts are declared'),
      }),
    )
  }

  await plugin.feature.clearItems()
  await plugin.feature.pushItems(items)
}

function stableFailure(error) {
  const code = error && typeof error === 'object' && typeof error.code === 'string' ? error.code : ''
  if (code === 'PLUGIN_HOST_CAPABILITY_PERMISSION_DENIED')
    return { status: 'blocked', reason: 'permission-denied' }
  if (code === 'PLUGIN_HOST_CAPABILITY_PERMISSION_UNAVAILABLE')
    return { status: 'blocked', reason: 'permission-unavailable' }
  if (code === 'PLUGIN_HOST_PERMISSION_REQUEST_FAILED')
    return { status: 'blocked', reason: 'permission-check-failed' }
  if (code === 'PLUGIN_HOST_CAPABILITY_UNAVAILABLE' || code === 'PLUGIN_HOST_CAPABILITY_RUNTIME_UNAVAILABLE')
    return { status: 'blocked', reason: 'capability-unavailable' }
  if (code === 'PLUGIN_HOST_CAPABILITY_CANCELLED')
    return { status: 'cancelled', reason: 'cancelled' }
  if (code === 'PLUGIN_HOST_CAPABILITY_TIMEOUT')
    return { status: 'failed', reason: 'timeout' }
  return { status: 'failed', reason: 'workspace-script-failed' }
}

function external(result, success = false) {
  return {
    externalAction: true,
    success,
    status: result.status,
    ...(result.reason ? { reason: result.reason } : {}),
  }
}

async function refreshScripts() {
  if (!currentWorkspace)
    return { operation: 'list-scripts', status: 'blocked', reason: 'token-invalid' }
  const result = await plugin.workspaceScripts.list(currentWorkspace.token)
  if (result?.status === 'available' && Array.isArray(result.scripts)) {
    currentWorkspace = result.workspace
    currentScripts = result.scripts
  }
  else if (result?.status === 'blocked') {
    currentWorkspace = null
    currentScripts = []
  }
  return result
}

function selectedAction(item, context) {
  const actionId = normalizeText(context?.actionId || item?.meta?.defaultAction)
  if (!ACTIONS.has(actionId) || !Array.isArray(item?.actions))
    return null
  const action = item.actions.find(candidate => candidate?.id === actionId)
  const payload = action?.payload
  if (!payload || typeof payload !== 'object')
    return null
  if (
    actionId === 'select-workspace'
    && Object.keys(payload).length === 1
    && payload.operation === 'select-workspace'
  ) {
    return { actionId }
  }
  if (
    actionId === 'toggle-output-mode'
    && Object.keys(payload).length === 1
    && payload.operation === 'toggle-output-mode'
  ) {
    return { actionId }
  }
  if (
    (actionId === 'open-output' || actionId === 'cancel-run')
    && Object.keys(payload).length === 1
    && isValidRunId(payload.runId)
  ) {
    return { actionId, runId: payload.runId }
  }
  if (
    actionId === 'run-script'
    && Object.keys(payload).length === 1
    && typeof payload.scriptToken === 'string'
    && payload.scriptToken.startsWith('wss_')
    && payload.scriptToken.length === 36
  ) {
    return { actionId, scriptToken: payload.scriptToken }
  }
  return null
}

const pluginLifecycle = {
  async onInit() {},

  async onFeatureTriggered(featureId, query) {
    if (featureId !== FEATURE_ID)
      return false
    // Publish a degraded item rather than throwing (#819). The throw sat outside the try below,
    // so it escaped into the host, and onFeatureTriggered fires on every input change: typing
    // the keyword with the capability absent produced more than ten errors inside the host's 60s
    // window, which marks the plugin CRASHED and disables it until someone re-enables it by hand.
    // onItemAction already answered the same condition with a blocked result.
    if (!plugin.workspaceScripts) {
      logger?.error?.('[touch-workspace-scripts] capability-unavailable')
      await plugin.feature.clearItems()
      await plugin.feature.pushItems([
        buildInfoItem({
          id: `${featureId}-unavailable`,
          featureId,
          title: t('工作区脚本不可用', 'Workspace Scripts Unavailable'),
          subtitle: 'capability-unavailable',
        }),
      ])
      return true
    }

    try {
      if (currentWorkspace)
        await refreshScripts()
      await publishItems(featureId, getQueryText(query))
    }
    catch (error) {
      const failure = stableFailure(error)
      logger?.error?.(`[touch-workspace-scripts] ${failure.reason}`)
      currentWorkspace = null
      currentScripts = []
      activeRun = null
      await plugin.feature.clearItems()
      await plugin.feature.pushItems([
        buildInfoItem({
          id: `${featureId}-failed`,
          featureId,
          title: t('工作区脚本不可用', 'Workspace Scripts Unavailable'),
          subtitle: failure.reason,
        }),
      ])
    }
    return true
  },

  async onItemAction(item, context = {}) {
    const candidateActionId = normalizeText(context?.actionId || item?.meta?.defaultAction)
    if (!ACTIONS.has(candidateActionId))
      return
    if (item?.meta?.pluginName && item.meta.pluginName !== PLUGIN_NAME)
      return
    const selected = selectedAction(item, context)
    if (!selected)
      return external({ status: 'blocked', reason: 'invalid-action' })
    if (!plugin.workspaceScripts)
      return external({ status: 'blocked', reason: 'capability-unavailable' })

    try {
      if (selected.actionId === 'toggle-output-mode') {
        outputMode = outputMode === 'window' ? 'silent' : 'window'
        await publishItems(FEATURE_ID)
        return external({ status: 'completed' }, true)
      }

      if (selected.actionId === 'open-output') {
        if (typeof plugin.workspaceScripts.openOutput !== 'function')
          return external({ status: 'blocked', reason: 'capability-unavailable' })
        await plugin.workspaceScripts.openOutput(selected.runId)
        return external({ status: 'started' }, true)
      }

      if (selected.actionId === 'cancel-run') {
        if (typeof plugin.workspaceScripts.cancel !== 'function')
          return external({ status: 'blocked', reason: 'capability-unavailable' })
        const cancelResult = await plugin.workspaceScripts.cancel(selected.runId)
        if (cancelResult?.status === 'cancelled' || cancelResult?.ok === true) {
          activeRun = null
          await publishItems(FEATURE_ID)
          return external({ status: 'cancelled' }, true)
        }
        return external({
          status: cancelResult?.status || 'failed',
          reason: cancelResult?.reason || 'cancel-failed',
        })
      }

      if (selected.actionId === 'select-workspace') {
        const result = await plugin.workspaceScripts.select()
        if (result?.status === 'selected') {
          currentWorkspace = result.workspace
          currentScripts = []
          activeRun = null
          const listed = await refreshScripts()
          await publishItems(FEATURE_ID)
          return external(
            listed?.status === 'available'
              ? { status: 'completed' }
              : { status: listed?.status || 'failed', reason: listed?.reason || 'list-failed' },
            listed?.status === 'available',
          )
        }
        return external({
          status: result?.status || 'failed',
          ...(result?.reason ? { reason: result.reason } : {}),
        })
      }

      const useOutputRunner
        = outputMode === 'window' && typeof plugin.workspaceScripts.runWithOutput === 'function'
      const result = useOutputRunner
        ? await plugin.workspaceScripts.runWithOutput(selected.scriptToken)
        : await plugin.workspaceScripts.run(selected.scriptToken)
      if (result?.status === 'started') {
        if (isValidRunId(result.runId)) {
          activeRun = {
            runId: result.runId,
            scriptName: normalizeText(result.scriptName) || 'script',
          }
        }
        return external({ status: 'started' }, true)
      }
      return external({
        status: result?.status || 'failed',
        reason: result?.reason || 'execution-failed',
      })
    }
    catch (error) {
      const failure = stableFailure(error)
      logger?.error?.(`[touch-workspace-scripts] ${failure.reason}`)
      return external(failure)
    }
  },

  async onDestroy() {
    currentWorkspace = null
    currentScripts = []
    activeRun = null
    outputMode = 'window'
  },
}

module.exports = pluginLifecycle
