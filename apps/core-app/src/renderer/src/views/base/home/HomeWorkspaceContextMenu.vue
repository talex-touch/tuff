<script lang="ts" name="HomeWorkspaceContextMenu" setup>
import type {
  WorkspaceContextCommitEntry,
  WorkspaceContextGitInfo,
  WorkspaceContextSnapshot,
  WorkspaceEditorId,
  WorkspaceEditorInfo,
  WorkspaceProjectScript
} from '@talex-touch/utils/transport/sdk/domains/workspace-git'
import { TxDropdownMenu } from '@talex-touch/tuffex/dropdown-menu'
import { TxSkeleton } from '@talex-touch/tuffex/skeleton'
import { StorageList } from '@talex-touch/utils'
import { hasWindow } from '@talex-touch/utils/env'
import { useAppSdk, useStorageSdk } from '@talex-touch/utils/renderer'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { createWorkspaceGitSdk } from '@talex-touch/utils/transport/sdk/domains/workspace-git'
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { useShellTerminal } from '~/modules/layout/useShellTerminal'
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  formatContextUsageText
} from './composables/useHomeRunTelemetry'

const PREFERRED_EDITOR_STORAGE_KEY = 'tuff.home.preferredEditor.v1'

interface CustomProjectScript {
  id: string
  name: string
  command: string
}

interface DisplayProjectScript {
  key: string
  id?: string
  name: string
  command: string
  custom: boolean
}

const DEFAULT_EDITORS: readonly WorkspaceEditorInfo[] = [
  { id: 'zed', label: 'Zed', installed: false },
  { id: 'cursor', label: 'Cursor', installed: false },
  { id: 'vscode', label: 'VS Code', installed: false },
  { id: 'trae', label: 'Trae', installed: false },
  { id: 'antigravity', label: 'Antigravity', installed: false },
  { id: 'windsurf', label: 'Windsurf', installed: false },
  { id: 'webstorm', label: 'WebStorm', installed: false }
]

const VALID_EDITOR_IDS = new Set<WorkspaceEditorId>(DEFAULT_EDITORS.map((item) => item.id))

const EDITOR_ICON_CLASS: Record<WorkspaceEditorId, string> = {
  zed: 'i-simple-icons-zedindustries',
  cursor: 'i-simple-icons-cursor',
  vscode: 'i-simple-icons-visualstudiocode',
  trae: 'i-ri-code-s-slash-line',
  antigravity: 'i-ri-code-s-slash-line',
  windsurf: 'i-simple-icons-windsurf',
  webstorm: 'i-simple-icons-webstorm'
}

const props = withDefaults(
  defineProps<{
    cwd?: string
    conversationId?: string | null
    projectName?: string
    isRemote?: boolean
    remoteHostLabel?: string
    contextOccupancyTokens?: number
    contextWindowTokens?: number
    contextShare?: number | null
    runtimeLabel?: string
    modelLabel?: string
  }>(),
  {
    cwd: undefined,
    conversationId: null,
    projectName: undefined,
    isRemote: false,
    remoteHostLabel: undefined,
    contextOccupancyTokens: 0,
    contextWindowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
    contextShare: null,
    runtimeLabel: undefined,
    modelLabel: undefined
  }
)

const { t } = useI18n()
const transport = useTuffTransport()
const gitSdk = transport ? createWorkspaceGitSdk(transport) : null
const appSdk = (() => {
  try {
    return typeof useAppSdk === 'function' ? useAppSdk() : null
  } catch {
    return null
  }
})()
const storageSdk = (() => {
  try {
    return typeof useStorageSdk === 'function' ? useStorageSdk() : null
  } catch {
    return null
  }
})()
const { runCommand: runTerminalCommand } = useShellTerminal()

const open = ref(false)
const triggerWrapRef = ref<HTMLElement | null>(null)
const editorToggleRef = ref<HTMLButtonElement | null>(null)
let restoreFocusOnClose = false
let requestSeq = 0

const loading = ref(false)
const loadError = ref('')
const snapshot = ref<WorkspaceContextSnapshot | null>(null)
const snapshotTargetKey = ref<string | null>(null)

const editorPickerOpen = ref(false)
const openingEditor = ref(false)
const scriptsOpen = ref(false)
const newScriptName = ref('')
const newScriptCommand = ref('')
const commitsExpanded = ref(false)
const initializingGit = ref(false)

function readPreferredEditor(): WorkspaceEditorId | null {
  if (!hasWindow()) return null
  try {
    const raw = window.localStorage.getItem(PREFERRED_EDITOR_STORAGE_KEY)?.trim()
    if (raw && VALID_EDITOR_IDS.has(raw as WorkspaceEditorId)) {
      return raw as WorkspaceEditorId
    }
  } catch {
    // ignore storage failures
  }
  return null
}

function writePreferredEditor(editorId: WorkspaceEditorId): void {
  if (!hasWindow()) return
  try {
    window.localStorage.setItem(PREFERRED_EDITOR_STORAGE_KEY, editorId)
  } catch {
    // ignore storage failures
  }
}

function normalizeCustomScriptsMap(raw: unknown): Record<string, CustomProjectScript[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, CustomProjectScript[]> = {}
  for (const [rawKey, list] of Object.entries(raw as Record<string, unknown>)) {
    const key = rawKey.trim()
    if (!key || !Array.isArray(list)) continue
    const clean: CustomProjectScript[] = []
    for (const item of list) {
      if (!item || typeof item !== 'object') continue
      const rec = item as Record<string, unknown>
      const command = typeof rec.command === 'string' ? rec.command.trim() : ''
      if (!command) continue
      const id =
        typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `${key}-${clean.length}`
      const name = typeof rec.name === 'string' && rec.name.trim() ? rec.name.trim() : command
      clean.push({ id, name, command })
    }
    if (clean.length > 0) out[key] = clean
  }
  return out
}

const scriptsHydrated = ref(false)
let scriptsHydratePromise: Promise<void> | null = null
let scriptsPersistChain: Promise<void> = Promise.resolve()

async function hydrateCustomScripts(): Promise<void> {
  if (scriptsHydrated.value) return
  if (scriptsHydratePromise) return scriptsHydratePromise
  if (!storageSdk?.app?.get) {
    scriptsHydrated.value = true
    return
  }
  scriptsHydratePromise = (async () => {
    try {
      const stored = await storageSdk.app.get<Record<string, CustomProjectScript[]>>(
        StorageList.WORKSPACE_PROJECT_SCRIPTS
      )
      customScriptsMap.value = normalizeCustomScriptsMap(stored)
      scriptsHydrated.value = true
    } catch {
      // Keep scriptsHydrated false so reopening retries hydration against Main SQLite storage.
    } finally {
      scriptsHydratePromise = null
    }
  })()
  return scriptsHydratePromise
}

function persistCustomScripts(nextMap: Record<string, CustomProjectScript[]>): void {
  if (!storageSdk?.app?.save) return
  const snapshotToSave: Record<string, CustomProjectScript[]> = {}
  for (const [key, list] of Object.entries(nextMap)) {
    snapshotToSave[key] = list.map((item) => ({ ...item }))
  }
  scriptsPersistChain = scriptsPersistChain
    .then(async () => {
      const result = await storageSdk.app.save({
        key: StorageList.WORKSPACE_PROJECT_SCRIPTS,
        value: snapshotToSave,
        force: true,
        persist: true
      })
      if (result && result.success === false) {
        toast.error(t('home.header.workspaceContext.loadFailed'))
      }
    })
    .catch(() => {
      toast.error(t('home.header.workspaceContext.loadFailed'))
    })
}

function basenameOfPath(input: string): string {
  const clean = input.replace(/[\\/]+$/, '')
  if (!clean) return ''
  const parts = clean.split(/[\\/]/).filter(Boolean)
  return parts[parts.length - 1] ?? ''
}

function normalizeSnapshot(raw: unknown): WorkspaceContextSnapshot | null {
  if (!raw || typeof raw !== 'object') return null
  const record = raw as Partial<WorkspaceContextSnapshot>
  if (typeof record.ok !== 'boolean' && !record.git && !Array.isArray(record.editors)) {
    return null
  }
  const gitRaw = record.git && typeof record.git === 'object' ? record.git : undefined
  const git: WorkspaceContextGitInfo = {
    available: Boolean(gitRaw?.available),
    isRepo: Boolean(gitRaw?.isRepo),
    repoRoot: typeof gitRaw?.repoRoot === 'string' ? gitRaw.repoRoot : undefined,
    branch: typeof gitRaw?.branch === 'string' ? gitRaw.branch : '',
    detached: Boolean(gitRaw?.detached),
    headShortOid: typeof gitRaw?.headShortOid === 'string' ? gitRaw.headShortOid : undefined,
    ahead: typeof gitRaw?.ahead === 'number' && Number.isFinite(gitRaw.ahead) ? gitRaw.ahead : 0,
    behind:
      typeof gitRaw?.behind === 'number' && Number.isFinite(gitRaw.behind) ? gitRaw.behind : 0,
    dirtyCount:
      typeof gitRaw?.dirtyCount === 'number' && Number.isFinite(gitRaw.dirtyCount)
        ? gitRaw.dirtyCount
        : 0,
    isWorktree: Boolean(gitRaw?.isWorktree),
    repoWebUrl: typeof gitRaw?.repoWebUrl === 'string' ? gitRaw.repoWebUrl : undefined,
    recentCommits: Array.isArray(gitRaw?.recentCommits) ? gitRaw.recentCommits : [],
    error: typeof gitRaw?.error === 'string' ? gitRaw.error : undefined
  }
  return {
    ok: record.ok !== false,
    hostLabel: typeof record.hostLabel === 'string' ? record.hostLabel : '',
    cwd: typeof record.cwd === 'string' ? record.cwd : undefined,
    editors: Array.isArray(record.editors) ? record.editors : [],
    scripts: Array.isArray(record.scripts) ? record.scripts : [],
    git,
    error: typeof record.error === 'string' ? record.error : undefined
  }
}

const preferredEditorId = ref<WorkspaceEditorId | null>(readPreferredEditor())
const customScriptsMap = ref<Record<string, CustomProjectScript[]>>({})
void hydrateCustomScripts()

const currentTargetKey = computed(
  () =>
    `${props.isRemote ? 'remote' : 'local'}::${props.cwd?.trim() || ''}::${props.conversationId?.trim() || ''}`
)
const activeSnapshot = computed<WorkspaceContextSnapshot | null>(() =>
  snapshot.value && snapshotTargetKey.value === currentTargetKey.value ? snapshot.value : null
)
const effectiveCwd = computed(() =>
  props.isRemote ? '' : activeSnapshot.value?.cwd?.trim() || props.cwd?.trim() || ''
)
const displayPath = computed(() => (props.isRemote ? props.cwd?.trim() || '' : effectiveCwd.value))
const scriptsStorageKey = computed(() => effectiveCwd.value)
const resolvedProjectName = computed(
  () => props.projectName?.trim() || basenameOfPath(displayPath.value)
)

const hostPrimaryLabel = computed(() => {
  if (props.isRemote) {
    return props.remoteHostLabel?.trim() || t('home.header.workspaceContext.remoteWorkspace')
  }
  const host = activeSnapshot.value?.hostLabel?.trim()
  if (host) return host
  return resolvedProjectName.value || t('home.header.workspaceContext.localWorkspace')
})

const hostSecondaryLabel = computed(() => {
  const host = props.isRemote
    ? props.remoteHostLabel?.trim() || t('home.header.workspaceContext.remoteWorkspace')
    : activeSnapshot.value?.hostLabel?.trim()
  const project = resolvedProjectName.value
  if (!host || !project || host === project) return ''
  return project
})

const sortedEditors = computed<WorkspaceEditorInfo[]>(() => {
  const rawList = activeSnapshot.value?.editors.length
    ? activeSnapshot.value.editors
    : DEFAULT_EDITORS
  const installed: WorkspaceEditorInfo[] = []
  const uninstalled: WorkspaceEditorInfo[] = []
  for (const editor of rawList) {
    if (editor.installed) installed.push(editor)
    else uninstalled.push(editor)
  }
  return [...installed, ...uninstalled]
})

const selectedEditor = computed<WorkspaceEditorInfo>(() => {
  const list = sortedEditors.value
  if (preferredEditorId.value) {
    const matched = list.find((item) => item.id === preferredEditorId.value)
    if (matched) return matched
  }
  return list.find((item) => item.installed) ?? list[0] ?? DEFAULT_EDITORS[0]!
})

const detectedScripts = computed<WorkspaceProjectScript[]>(() =>
  props.isRemote ? [] : (activeSnapshot.value?.scripts ?? [])
)
const customScripts = computed<CustomProjectScript[]>(() =>
  props.isRemote || !scriptsStorageKey.value
    ? []
    : (customScriptsMap.value[scriptsStorageKey.value] ?? [])
)

const displayScripts = computed<DisplayProjectScript[]>(() => {
  const detected: DisplayProjectScript[] = detectedScripts.value.map((script, idx) => ({
    key: `pkg:${script.name}:${idx}`,
    name: script.name,
    command: script.command,
    custom: false
  }))
  const custom: DisplayProjectScript[] = customScripts.value.map((script) => ({
    key: `custom:${script.id}`,
    id: script.id,
    name: script.name,
    command: script.command,
    custom: true
  }))
  return [...detected, ...custom]
})

const totalScriptCount = computed(() => displayScripts.value.length)

const gitInfo = computed<WorkspaceContextGitInfo | null>(() =>
  props.isRemote ? null : (activeSnapshot.value?.git ?? null)
)
const gitBranchLabel = computed(() => {
  const git = gitInfo.value
  if (!git) return ''
  if (git.detached) {
    return git.headShortOid || t('home.header.workspaceContext.detachedHead')
  }
  return git.branch || git.headShortOid || t('home.header.workspaceContext.detachedHead')
})

const primaryCommit = computed<WorkspaceContextCommitEntry | null>(
  () => gitInfo.value?.recentCommits[0] ?? null
)
const extraCommits = computed<WorkspaceContextCommitEntry[]>(() =>
  gitInfo.value ? gitInfo.value.recentCommits.slice(1) : []
)

const normalizedWindowTokens = computed(() =>
  typeof props.contextWindowTokens === 'number' &&
  Number.isFinite(props.contextWindowTokens) &&
  props.contextWindowTokens > 0
    ? props.contextWindowTokens
    : DEFAULT_CONTEXT_WINDOW_TOKENS
)

const normalizedOccupancyTokens = computed(() =>
  typeof props.contextOccupancyTokens === 'number' &&
  Number.isFinite(props.contextOccupancyTokens) &&
  props.contextOccupancyTokens > 0
    ? props.contextOccupancyTokens
    : 0
)

const meterPercent = computed(() => {
  if (typeof props.contextShare === 'number' && Number.isFinite(props.contextShare)) {
    return Math.max(0, Math.min(100, Math.round(props.contextShare)))
  }
  return Math.max(
    0,
    Math.min(
      100,
      Math.round((normalizedOccupancyTokens.value / normalizedWindowTokens.value) * 100)
    )
  )
})

const meterToneClass = computed(() => {
  if (meterPercent.value >= 90) return 'is-danger'
  if (meterPercent.value >= 75) return 'is-warning'
  return ''
})

const contextUsageReadout = computed(() =>
  formatContextUsageText(normalizedOccupancyTokens.value, normalizedWindowTokens.value)
)

const showSkeleton = computed(() => !props.isRemote && loading.value && !activeSnapshot.value)

function editorIconClass(id: WorkspaceEditorId): string {
  return EDITOR_ICON_CLASS[id] ?? 'i-ri-code-s-slash-line'
}

async function loadWorkspaceContext(): Promise<void> {
  if (props.isRemote) {
    requestSeq += 1
    loading.value = false
    loadError.value = ''
    snapshot.value = null
    snapshotTargetKey.value = null
    return
  }
  if (!gitSdk?.workspaceContext) return
  const currentSeq = ++requestSeq
  const targetKeyAtStart = currentTargetKey.value
  loading.value = true
  loadError.value = ''
  try {
    const result = await gitSdk.workspaceContext({
      ...(props.cwd ? { cwd: props.cwd } : {}),
      ...(props.conversationId ? { conversationId: props.conversationId } : {})
    })
    if (currentSeq !== requestSeq || targetKeyAtStart !== currentTargetKey.value) return
    const normalized = normalizeSnapshot(result)
    if (!normalized) {
      if (!activeSnapshot.value) {
        loadError.value = t('home.header.workspaceContext.loadFailed')
      }
      return
    }
    snapshot.value = normalized
    snapshotTargetKey.value = targetKeyAtStart
    if (!normalized.ok && normalized.error) {
      loadError.value = normalized.error
    }
  } catch (error) {
    if (currentSeq !== requestSeq || targetKeyAtStart !== currentTargetKey.value) return
    loadError.value =
      error instanceof Error && error.message
        ? error.message
        : t('home.header.workspaceContext.loadFailed')
  } finally {
    if (currentSeq === requestSeq) {
      loading.value = false
    }
  }
}

watch(
  [open, () => props.cwd, () => props.conversationId, () => props.isRemote],
  ([isOpen, nextCwd, nextConvId, nextRemote], [_prevOpen, prevCwd, prevConvId, prevRemote]) => {
    const targetChanged =
      nextCwd !== prevCwd || nextConvId !== prevConvId || nextRemote !== prevRemote
    if (targetChanged) {
      requestSeq += 1
      loading.value = false
      snapshot.value = null
      snapshotTargetKey.value = null
      loadError.value = ''
      editorPickerOpen.value = false
      scriptsOpen.value = false
      commitsExpanded.value = false
    }
    if (isOpen) {
      restoreFocusOnClose = false
      void hydrateCustomScripts()
      void loadWorkspaceContext()
      return
    }
    editorPickerOpen.value = false
    if (restoreFocusOnClose) {
      void nextTick(() => triggerWrapRef.value?.querySelector('button')?.focus())
    }
  }
)

function onPanelKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  if (editorPickerOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    editorPickerOpen.value = false
    void nextTick(() => editorToggleRef.value?.focus())
    return
  }
  restoreFocusOnClose = true
  open.value = false
}

async function handleShowInFolder(): Promise<void> {
  if (props.isRemote) return
  const target = effectiveCwd.value
  if (!target || !appSdk?.showInFolder) return
  try {
    await appSdk.showInFolder(target)
  } catch {
    toast.error(t('home.header.workspaceContext.openInFolderFailed'))
  }
}

async function handleOpenInEditor(): Promise<void> {
  if (props.isRemote) return
  const target = effectiveCwd.value
  if (!target || openingEditor.value || !gitSdk?.openInEditor) return
  openingEditor.value = true
  editorPickerOpen.value = false
  try {
    const result = await gitSdk.openInEditor({
      cwd: target,
      ...(props.conversationId ? { conversationId: props.conversationId } : {}),
      editorId: selectedEditor.value.id
    })
    if (result && !result.ok) {
      toast.error(result.error || t('home.header.workspaceContext.openInEditorFailed'))
    }
  } catch {
    toast.error(t('home.header.workspaceContext.openInEditorFailed'))
  } finally {
    openingEditor.value = false
  }
}

function selectEditor(editorId: WorkspaceEditorId): void {
  preferredEditorId.value = editorId
  writePreferredEditor(editorId)
  editorPickerOpen.value = false
}

function handleRunScript(script: DisplayProjectScript): void {
  const targetCwd = effectiveCwd.value
  if (props.isRemote || !targetCwd) return
  const command = script.command.trim()
  if (!command) return
  const started = runTerminalCommand(command, { cwd: targetCwd })
  if (started) {
    toast.success(t('home.header.workspaceContext.scriptStarted', { name: script.name || command }))
  }
}

async function handleAddCustomScript(): Promise<void> {
  const command = newScriptCommand.value.trim()
  const key = scriptsStorageKey.value
  if (props.isRemote || !key || !command) return
  const name = newScriptName.value.trim() || command
  await hydrateCustomScripts()
  if (!scriptsHydrated.value) {
    toast.error(t('home.header.workspaceContext.loadFailed'))
    return
  }
  if (scriptsStorageKey.value !== key) return
  const current = customScriptsMap.value[key] ?? []
  const nextItem: CustomProjectScript = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    command
  }
  const nextMap = {
    ...customScriptsMap.value,
    [key]: [...current, nextItem]
  }
  customScriptsMap.value = nextMap
  persistCustomScripts(nextMap)
  newScriptName.value = ''
  newScriptCommand.value = ''
}

async function handleRemoveCustomScript(id: string): Promise<void> {
  const key = scriptsStorageKey.value
  if (props.isRemote || !key) return
  await hydrateCustomScripts()
  if (!scriptsHydrated.value) {
    toast.error(t('home.header.workspaceContext.loadFailed'))
    return
  }
  if (scriptsStorageKey.value !== key) return
  const current = customScriptsMap.value[key] ?? []
  const filtered = current.filter((item) => item.id !== id)
  const nextMap = { ...customScriptsMap.value }
  if (filtered.length > 0) {
    nextMap[key] = filtered
  } else {
    delete nextMap[key]
  }
  customScriptsMap.value = nextMap
  persistCustomScripts(nextMap)
}

async function handleInitGit(): Promise<void> {
  if (props.isRemote) return
  const target = effectiveCwd.value
  if (!target || initializingGit.value || !gitSdk?.init) return
  initializingGit.value = true
  try {
    const result = await gitSdk.init({
      cwd: target,
      ...(props.conversationId ? { conversationId: props.conversationId } : {})
    })
    if (result?.ok) {
      toast.success(t('home.header.workspaceContext.initGitSuccess'))
      await loadWorkspaceContext()
    } else {
      toast.error(result?.error || t('home.header.workspaceContext.initGitFailed'))
    }
  } catch {
    toast.error(t('home.header.workspaceContext.initGitFailed'))
  } finally {
    initializingGit.value = false
  }
}

async function openPrExternal(prNumber: number): Promise<void> {
  const baseUrl = gitInfo.value?.repoWebUrl?.replace(/\/+$/, '')
  if (!baseUrl || !appSdk?.openExternal) return
  try {
    await appSdk.openExternal(`${baseUrl}/pull/${prNumber}`)
  } catch {
    // ignore external open failure
  }
}

function formatCommitRef(rawRef: string): string {
  return rawRef.replace(/^HEAD\s*->\s*/, '').replace(/^tag:\s*/, '')
}
</script>

<template>
  <TxDropdownMenu
    v-model="open"
    placement="bottom-end"
    :min-width="316"
    :max-height="540"
    :panel-radius="14"
    :panel-padding="0"
    initial-focus="none"
  >
    <template #trigger>
      <!-- display: contents — wrapper exists so Escape closing returns focus to the trigger button. -->
      <span ref="triggerWrapRef" class="HomeWorkspaceContextMenu-TriggerWrap">
        <slot name="trigger" :open="open">
          <button
            type="button"
            class="HomeWorkspaceContextMenu-FallbackTrigger"
            aria-haspopup="menu"
            :aria-expanded="open"
            :aria-label="t('home.header.workspaceContext.trigger')"
            :title="t('home.header.workspaceContext.trigger')"
            data-testid="workspace-context-trigger"
          >
            <span class="i-ri-article-line" aria-hidden="true" />
          </button>
        </slot>
      </span>
    </template>

    <div
      class="HomeWorkspaceContextMenu"
      role="group"
      :aria-label="t('home.header.workspaceContext.trigger')"
      data-testid="workspace-context-popover"
      @keydown="onPanelKeydown"
    >
      <!-- Loading skeleton mirroring Section 1 (3 rows) + Section 2 (2 rows) -->
      <template v-if="showSkeleton">
        <div
          class="HomeWorkspaceContext-Section HomeWorkspaceContext-SkeletonSection"
          data-testid="workspace-context-skeleton"
          aria-hidden="true"
        >
          <div class="HomeWorkspaceContext-SkeletonRow">
            <TxSkeleton variant="circle" :width="16" :height="16" />
            <TxSkeleton :width="'68%'" :height="14" :radius="6" />
          </div>
          <div class="HomeWorkspaceContext-SkeletonRow">
            <TxSkeleton variant="circle" :width="16" :height="16" />
            <TxSkeleton :width="'54%'" :height="14" :radius="6" />
          </div>
          <div class="HomeWorkspaceContext-SkeletonRow">
            <TxSkeleton variant="circle" :width="16" :height="16" />
            <TxSkeleton :width="'48%'" :height="14" :radius="6" />
          </div>
        </div>
        <div
          class="HomeWorkspaceContext-Section HomeWorkspaceContext-SkeletonSection"
          aria-hidden="true"
        >
          <div class="HomeWorkspaceContext-SkeletonRow">
            <TxSkeleton variant="circle" :width="16" :height="16" />
            <TxSkeleton :width="'74%'" :height="14" :radius="6" />
          </div>
          <div class="HomeWorkspaceContext-SkeletonRow HomeWorkspaceContext-SkeletonSubrow">
            <TxSkeleton :width="'58%'" :height="12" :radius="5" />
          </div>
        </div>
      </template>

      <template v-else>
        <!-- Section 1: Environment, Editor & Project Scripts -->
        <div class="HomeWorkspaceContext-Section">
          <!-- Row 1: Host / Workspace + Show in Folder -->
          <div
            class="HomeWorkspaceContext-Row"
            :title="displayPath || undefined"
            data-testid="workspace-context-host-row"
          >
            <span class="HomeWorkspaceContext-RowMain">
              <span class="HomeWorkspaceContext-Icon" aria-hidden="true">
                <span :class="props.isRemote ? 'i-ri-server-line' : 'i-ri-macbook-line'" />
              </span>
              <span class="HomeWorkspaceContext-Label">
                {{ hostPrimaryLabel }}
                <template v-if="hostSecondaryLabel">
                  <span class="HomeWorkspaceContext-LabelMuted"> · {{ hostSecondaryLabel }}</span>
                </template>
              </span>
            </span>
            <button
              v-if="!props.isRemote"
              type="button"
              class="HomeWorkspaceContext-ActionBtn"
              :disabled="!effectiveCwd"
              :title="t('home.header.workspaceContext.openInFinder')"
              :aria-label="t('home.header.workspaceContext.openInFinder')"
              data-testid="workspace-context-show-folder"
              @click="handleShowInFolder"
            >
              <span class="i-ri-folder-3-line" aria-hidden="true" />
            </button>
          </div>

          <!-- Row 2: Editor Split Control + Inline Picker (local workspaces only) -->
          <div v-if="!props.isRemote" class="HomeWorkspaceContext-EditorBlock">
            <div
              class="HomeWorkspaceContext-EditorSplit"
              data-testid="workspace-context-editor-row"
            >
              <button
                type="button"
                class="HomeWorkspaceContext-EditorPrimary"
                :disabled="!effectiveCwd || openingEditor"
                :aria-busy="openingEditor || undefined"
                data-testid="workspace-context-open-editor"
                @click="handleOpenInEditor"
              >
                <span class="HomeWorkspaceContext-Icon is-strong" aria-hidden="true">
                  <span :class="editorIconClass(selectedEditor.id)" />
                </span>
                <span class="HomeWorkspaceContext-Label">
                  {{
                    t('home.header.workspaceContext.openInEditor', { editor: selectedEditor.label })
                  }}
                </span>
              </button>
              <button
                ref="editorToggleRef"
                type="button"
                class="HomeWorkspaceContext-ActionBtn"
                aria-haspopup="listbox"
                :aria-expanded="editorPickerOpen"
                :aria-label="t('home.header.workspaceContext.chooseEditor')"
                :title="t('home.header.workspaceContext.chooseEditor')"
                data-testid="workspace-context-editor-picker-toggle"
                @click="editorPickerOpen = !editorPickerOpen"
              >
                <span
                  class="i-ri-arrow-down-s-line HomeWorkspaceContext-Chevron"
                  :class="{ 'is-open': editorPickerOpen }"
                  aria-hidden="true"
                />
              </button>
            </div>

            <div
              v-if="editorPickerOpen"
              class="HomeWorkspaceContext-EditorList"
              role="listbox"
              :aria-label="t('home.header.workspaceContext.chooseEditor')"
              data-testid="workspace-context-editor-picker"
            >
              <button
                v-for="editor in sortedEditors"
                :key="editor.id"
                type="button"
                role="option"
                class="HomeWorkspaceContext-EditorOption"
                :class="{
                  'is-selected': editor.id === selectedEditor.id,
                  'is-muted': !editor.installed
                }"
                :aria-selected="editor.id === selectedEditor.id"
                :data-testid="`workspace-context-editor-option-${editor.id}`"
                @click="selectEditor(editor.id)"
              >
                <span class="HomeWorkspaceContext-EditorOptionMain">
                  <span class="HomeWorkspaceContext-OptionIcon" aria-hidden="true">
                    <span :class="editorIconClass(editor.id)" />
                  </span>
                  <span class="HomeWorkspaceContext-EditorOptionLabel">{{ editor.label }}</span>
                  <span v-if="!editor.installed" class="HomeWorkspaceContext-MiniPill">
                    {{ t('home.header.workspaceContext.editorNotInstalled') }}
                  </span>
                </span>
                <span
                  v-if="editor.id === selectedEditor.id"
                  class="i-ri-check-line HomeWorkspaceContext-CheckIcon"
                  aria-hidden="true"
                />
              </button>
            </div>
          </div>

          <!-- Row 3: + Add project script (collapsible detected + custom scripts; local only) -->
          <div v-if="!props.isRemote" class="HomeWorkspaceContext-ScriptsBlock">
            <button
              type="button"
              class="HomeWorkspaceContext-Row is-interactive"
              :disabled="!effectiveCwd"
              :aria-expanded="scriptsOpen && Boolean(effectiveCwd)"
              data-testid="workspace-context-scripts-toggle"
              @click="scriptsOpen = Boolean(effectiveCwd) && !scriptsOpen"
            >
              <span class="HomeWorkspaceContext-RowMain">
                <span class="HomeWorkspaceContext-Icon" aria-hidden="true">
                  <span class="i-ri-add-line" />
                </span>
                <span class="HomeWorkspaceContext-Label">
                  {{ t('home.header.workspaceContext.addProjectScript') }}
                </span>
              </span>
              <span
                v-if="totalScriptCount > 0"
                class="HomeWorkspaceContext-CountPill"
                data-testid="workspace-context-scripts-count"
              >
                {{ t('home.header.workspaceContext.scriptsDetected', { count: totalScriptCount }) }}
              </span>
            </button>

            <div
              v-if="scriptsOpen && effectiveCwd"
              class="HomeWorkspaceContext-ScriptsPanel"
              data-testid="workspace-context-scripts-panel"
            >
              <div v-if="displayScripts.length > 0" class="HomeWorkspaceContext-ScriptsList">
                <div
                  v-for="script in displayScripts"
                  :key="script.key"
                  class="HomeWorkspaceContext-ScriptItem"
                  data-testid="workspace-context-script-item"
                >
                  <div class="HomeWorkspaceContext-ScriptMeta">
                    <span
                      v-if="script.name && script.name !== script.command"
                      class="HomeWorkspaceContext-ScriptName"
                      :title="script.name"
                    >
                      {{ script.name }}
                    </span>
                    <span class="HomeWorkspaceContext-ScriptCmd" :title="script.command">
                      {{ script.command }}
                    </span>
                  </div>
                  <div class="HomeWorkspaceContext-ScriptActions">
                    <button
                      type="button"
                      class="HomeWorkspaceContext-RunBtn"
                      :disabled="!effectiveCwd"
                      :data-script-command="script.command"
                      data-testid="workspace-context-script-run"
                      @click="handleRunScript(script)"
                    >
                      <span
                        class="i-ri-play-fill HomeWorkspaceContext-PlayIcon"
                        aria-hidden="true"
                      />
                      <span>{{ t('home.header.workspaceContext.runScript') }}</span>
                    </button>
                    <button
                      v-if="script.custom && script.id"
                      type="button"
                      class="HomeWorkspaceContext-RemoveBtn"
                      :title="t('common.remove')"
                      :aria-label="t('common.remove')"
                      data-testid="workspace-context-script-remove"
                      @click="handleRemoveCustomScript(script.id)"
                    >
                      <span class="i-ri-close-line" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              </div>

              <form
                class="HomeWorkspaceContext-ScriptForm"
                data-testid="workspace-context-script-form"
                @submit.prevent="handleAddCustomScript"
              >
                <input
                  v-model="newScriptName"
                  type="text"
                  class="HomeWorkspaceContext-Input"
                  :placeholder="t('home.header.workspaceContext.scriptNamePlaceholder')"
                  :aria-label="t('home.header.workspaceContext.scriptNamePlaceholder')"
                  data-testid="workspace-context-script-name-input"
                />
                <div class="HomeWorkspaceContext-ScriptFormRow">
                  <input
                    v-model="newScriptCommand"
                    type="text"
                    class="HomeWorkspaceContext-Input HomeWorkspaceContext-InputMono"
                    :placeholder="t('home.header.workspaceContext.scriptCommandPlaceholder')"
                    :aria-label="t('home.header.workspaceContext.scriptCommandPlaceholder')"
                    data-testid="workspace-context-script-command-input"
                  />
                  <button
                    type="submit"
                    class="HomeWorkspaceContext-AddBtn"
                    :disabled="!effectiveCwd || !newScriptCommand.trim()"
                    data-testid="workspace-context-script-add-btn"
                  >
                    {{ t('home.header.workspaceContext.addScriptSubmit') }}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>

        <!-- Section 2: Git / Worktree / Recent Commits & PRs / Non-Git Fallback -->
        <div class="HomeWorkspaceContext-Section">
          <template v-if="props.isRemote">
            <div class="HomeWorkspaceContext-NonGit" data-testid="workspace-context-remote">
              <p v-if="displayPath" class="HomeWorkspaceContext-CommitId" :title="displayPath">
                {{ displayPath }}
              </p>
              <p class="HomeWorkspaceContext-MutedHint">
                {{ t('home.header.workspaceContext.remoteActionsDisabled') }}
              </p>
            </div>
          </template>

          <template v-else-if="loadError && !activeSnapshot">
            <div class="HomeWorkspaceContext-ErrorBox" data-testid="workspace-context-error">
              <p class="HomeWorkspaceContext-MutedHint">{{ loadError }}</p>
              <button
                type="button"
                class="HomeWorkspaceContext-InitGitBtn"
                data-testid="workspace-context-retry"
                @click="loadWorkspaceContext"
              >
                <span class="i-ri-refresh-line" aria-hidden="true" />
                <span>{{ t('home.header.workspaceContext.retry') }}</span>
              </button>
            </div>
          </template>

          <template v-else-if="effectiveCwd && gitInfo?.isRepo">
            <div
              class="HomeWorkspaceContext-Row"
              :title="gitBranchLabel"
              data-testid="workspace-context-git-branch"
            >
              <span class="HomeWorkspaceContext-RowMain">
                <span class="HomeWorkspaceContext-Icon is-accent" aria-hidden="true">
                  <span class="i-ri-git-branch-line" />
                </span>
                <span class="HomeWorkspaceContext-BranchName">{{ gitBranchLabel }}</span>
              </span>
              <span class="HomeWorkspaceContext-GitBadges">
                <span
                  v-if="gitInfo.isWorktree"
                  class="HomeWorkspaceContext-WorktreeBadge"
                  data-testid="workspace-context-worktree-badge"
                >
                  {{ t('home.header.workspaceContext.worktreeBadge') }}
                </span>
                <span
                  v-if="gitInfo.dirtyCount > 0"
                  class="HomeWorkspaceContext-StatPill is-warning"
                  :title="
                    t('home.header.workspaceContext.dirtyFiles', { count: gitInfo.dirtyCount })
                  "
                  data-testid="workspace-context-dirty-count"
                >
                  •{{ gitInfo.dirtyCount }}
                </span>
                <span
                  v-if="gitInfo.ahead > 0"
                  class="HomeWorkspaceContext-StatPill"
                  data-testid="workspace-context-ahead-count"
                >
                  ↑{{ gitInfo.ahead }}
                </span>
                <span
                  v-if="gitInfo.behind > 0"
                  class="HomeWorkspaceContext-StatPill"
                  data-testid="workspace-context-behind-count"
                >
                  ↓{{ gitInfo.behind }}
                </span>
              </span>
            </div>

            <div
              v-if="primaryCommit"
              class="HomeWorkspaceContext-CommitSubrow"
              data-testid="workspace-context-primary-commit"
            >
              <button
                v-if="primaryCommit.prNumber && gitInfo.repoWebUrl"
                type="button"
                class="HomeWorkspaceContext-PrLink"
                data-testid="workspace-context-pr-link"
                @click="openPrExternal(primaryCommit.prNumber)"
              >
                <span>#{{ primaryCommit.prNumber }}</span>
                <span
                  class="i-ri-external-link-line HomeWorkspaceContext-ExtIcon"
                  aria-hidden="true"
                />
              </button>
              <span v-else-if="primaryCommit.prNumber" class="HomeWorkspaceContext-CommitId">
                #{{ primaryCommit.prNumber }}
              </span>
              <span v-else class="HomeWorkspaceContext-CommitId">{{
                primaryCommit.shortHash
              }}</span>
              <span class="HomeWorkspaceContext-CommitSubject" :title="primaryCommit.subject">
                {{ primaryCommit.subject }}
              </span>
            </div>

            <template v-if="extraCommits.length > 0">
              <button
                type="button"
                class="HomeWorkspaceContext-Row is-interactive"
                :aria-expanded="commitsExpanded"
                data-testid="workspace-context-more-commits-toggle"
                @click="commitsExpanded = !commitsExpanded"
              >
                <span class="HomeWorkspaceContext-RowMain">
                  <span class="HomeWorkspaceContext-Icon" aria-hidden="true">
                    <span
                      class="i-ri-arrow-down-s-line HomeWorkspaceContext-Chevron"
                      :class="{ 'is-open': commitsExpanded }"
                    />
                  </span>
                  <span class="HomeWorkspaceContext-Label HomeWorkspaceContext-LabelMuted">
                    {{
                      commitsExpanded
                        ? t('home.header.workspaceContext.hideMoreCommits', {
                            count: extraCommits.length
                          })
                        : t('home.header.workspaceContext.showMoreCommits', {
                            count: extraCommits.length
                          })
                    }}
                  </span>
                </span>
              </button>

              <div
                v-if="commitsExpanded"
                class="HomeWorkspaceContext-CommitsList"
                data-testid="workspace-context-extra-commits"
              >
                <div
                  v-for="commit in extraCommits"
                  :key="commit.hash"
                  class="HomeWorkspaceContext-CommitItem"
                  data-testid="workspace-context-extra-commit-item"
                >
                  <div class="HomeWorkspaceContext-CommitLeft">
                    <button
                      v-if="commit.prNumber && gitInfo.repoWebUrl"
                      type="button"
                      class="HomeWorkspaceContext-PrLink"
                      @click="openPrExternal(commit.prNumber)"
                    >
                      #{{ commit.prNumber }}
                    </button>
                    <span v-else-if="commit.prNumber" class="HomeWorkspaceContext-CommitId">
                      #{{ commit.prNumber }}
                    </span>
                    <span v-else class="HomeWorkspaceContext-CommitId">{{ commit.shortHash }}</span>
                    <span class="HomeWorkspaceContext-CommitItemText" :title="commit.subject">
                      {{ commit.subject }}
                    </span>
                  </div>
                  <div class="HomeWorkspaceContext-CommitRight">
                    <span
                      v-for="refLabel in commit.refs.slice(0, 2)"
                      :key="refLabel"
                      class="HomeWorkspaceContext-MiniPill"
                    >
                      {{ formatCommitRef(refLabel) }}
                    </span>
                    <span v-if="commit.relativeDate" class="HomeWorkspaceContext-CommitDate">
                      {{ commit.relativeDate }}
                    </span>
                  </div>
                </div>
              </div>
            </template>
          </template>

          <template
            v-else-if="
              effectiveCwd && gitInfo && (!gitInfo.available || (!gitInfo.isRepo && gitInfo.error))
            "
          >
            <div
              class="HomeWorkspaceContext-ErrorBox"
              data-testid="workspace-context-git-unavailable"
            >
              <p class="HomeWorkspaceContext-MutedHint">
                {{ gitInfo.error || t('home.header.workspaceContext.gitUnavailable') }}
              </p>
            </div>
          </template>

          <template v-else-if="effectiveCwd && gitInfo?.available">
            <div class="HomeWorkspaceContext-NonGit" data-testid="workspace-context-nongit">
              <p class="HomeWorkspaceContext-MutedHint">
                {{ t('home.header.workspaceContext.notGitRepoHint') }}
              </p>
              <button
                type="button"
                class="HomeWorkspaceContext-InitGitBtn"
                :disabled="initializingGit"
                :aria-busy="initializingGit || undefined"
                data-testid="workspace-context-init-git"
                @click="handleInitGit"
              >
                <span
                  :class="
                    initializingGit
                      ? 'i-ri-loader-4-line HomeWorkspaceContext-Spin'
                      : 'i-ri-git-branch-line'
                  "
                  aria-hidden="true"
                />
                <span>
                  {{
                    initializingGit
                      ? t('home.header.workspaceContext.initGitPending')
                      : t('home.header.workspaceContext.initGit')
                  }}
                </span>
              </button>
            </div>
          </template>

          <template v-else>
            <p
              class="HomeWorkspaceContext-MutedHint HomeWorkspaceContext-NoFolder"
              data-testid="workspace-context-no-folder"
            >
              {{ t('home.header.workspaceContext.noFolder') }}
            </p>
          </template>
        </div>
      </template>

      <!-- Section 3: Context Window Meter (+ Active Runtime / Model Footer) -->
      <div class="HomeWorkspaceContext-Footer" data-testid="workspace-context-meter">
        <div class="HomeWorkspaceContext-CtxRow">
          <span class="HomeWorkspaceContext-CtxLabel">
            {{ t('home.header.workspaceContext.contextLabel') }}
          </span>
          <div
            class="HomeWorkspaceContext-CtxTrack"
            role="progressbar"
            :aria-label="t('home.contextMeter.label')"
            :aria-valuenow="meterPercent"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuetext="contextUsageReadout"
          >
            <div
              class="HomeWorkspaceContext-CtxFill"
              :class="meterToneClass"
              :style="{ width: `${meterPercent}%` }"
              data-testid="workspace-context-meter-fill"
            />
          </div>
          <span class="HomeWorkspaceContext-CtxValue" data-testid="workspace-context-meter-value">
            {{ contextUsageReadout }}
          </span>
        </div>

        <div
          v-if="props.runtimeLabel || props.modelLabel"
          class="HomeWorkspaceContext-RuntimeRow"
          data-testid="workspace-context-runtime-footer"
        >
          <span class="HomeWorkspaceContext-RuntimeDot" aria-hidden="true" />
          <span v-if="props.runtimeLabel" class="HomeWorkspaceContext-RuntimeLabel">
            {{ props.runtimeLabel }}
          </span>
          <span
            v-if="props.modelLabel"
            class="HomeWorkspaceContext-RuntimeModel"
            :title="props.modelLabel"
          >
            {{ props.modelLabel }}
          </span>
        </div>
      </div>
    </div>
  </TxDropdownMenu>
</template>

<style lang="scss" scoped>
.HomeWorkspaceContextMenu-TriggerWrap {
  display: contents;
}

.HomeWorkspaceContextMenu-FallbackTrigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-muted);
  font-size: 16px;
  cursor: pointer;

  &:hover {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }
}

.HomeWorkspaceContextMenu {
  display: flex;
  flex-direction: column;
  width: 316px;
  max-width: 100%;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-body);
  line-height: 1.45;
}

.HomeWorkspaceContext-Section {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px;

  & + .HomeWorkspaceContext-Section {
    border-top: 1px solid color-mix(in srgb, var(--shell-border) 82%, transparent);
  }
}

.HomeWorkspaceContext-SkeletonSection {
  gap: 8px;
  padding: 10px 12px;
}

.HomeWorkspaceContext-SkeletonRow {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 24px;
}

.HomeWorkspaceContext-SkeletonSubrow {
  padding-left: 26px;
  min-height: 18px;
}

.HomeWorkspaceContext-Row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  min-height: 32px;
  padding: 4px 8px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-primary);
  font-family: inherit;
  font-size: var(--shell-fs-body);
  text-align: left;
  box-sizing: border-box;

  &.is-interactive {
    cursor: pointer;

    &:hover:not(:disabled) {
      background: var(--shell-surface-2);
    }

    &:disabled {
      opacity: 0.48;
      cursor: not-allowed;
    }

    &:focus-visible {
      outline: none;
      box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
    }
  }
}

.HomeWorkspaceContext-RowMain {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
}

.HomeWorkspaceContext-Icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  flex: none;
  font-size: 15px;
  color: var(--shell-text-muted);

  &.is-strong {
    color: var(--shell-text-primary);
  }

  &.is-accent {
    color: var(--shell-primary);
  }
}

.HomeWorkspaceContext-Label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: var(--shell-font-weight-medium);
}

.HomeWorkspaceContext-LabelMuted {
  color: var(--shell-text-muted);
  font-weight: var(--shell-font-weight-regular);
}

.HomeWorkspaceContext-ActionBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-muted);
  font-size: 15px;
  cursor: pointer;
  flex: none;

  &:hover:not(:disabled) {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }

  &:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }
}

.HomeWorkspaceContext-EditorBlock {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.HomeWorkspaceContext-EditorSplit {
  display: flex;
  align-items: center;
  gap: 2px;
}

.HomeWorkspaceContext-EditorPrimary {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  flex: 1 1 auto;
  min-height: 32px;
  padding: 4px 8px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-primary);
  font-family: inherit;
  font-size: var(--shell-fs-body);
  text-align: left;
  cursor: pointer;

  &:hover:not(:disabled) {
    background: var(--shell-surface-2);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
}

.HomeWorkspaceContext-EditorList {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin: 0 4px 2px 24px;
  padding: 4px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--shell-border) 85%, transparent);
}

.HomeWorkspaceContext-EditorOption {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-primary);
  font-family: inherit;
  font-size: var(--shell-fs-sm);
  text-align: left;
  cursor: pointer;

  &:hover {
    background: var(--shell-surface-2);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }

  &.is-selected {
    font-weight: var(--shell-font-weight-semibold);
  }

  &.is-muted {
    color: var(--shell-text-muted);
  }
}

.HomeWorkspaceContext-EditorOptionMain {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.HomeWorkspaceContext-OptionIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 14px;
  height: 14px;
  flex: none;
  font-size: 13px;
}

.HomeWorkspaceContext-EditorOptionLabel {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeWorkspaceContext-CheckIcon {
  display: inline-flex;
  flex: none;
  color: var(--shell-primary);
  font-size: 14px;
}

.HomeWorkspaceContext-Chevron {
  display: inline-flex;
  transition: transform 160ms var(--shell-ease-out);

  &.is-open {
    transform: rotate(180deg);
  }
}

.HomeWorkspaceContext-ScriptsBlock {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.HomeWorkspaceContext-CountPill {
  flex: none;
  padding: 1px 7px;
  border-radius: var(--shell-radius-full);
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.HomeWorkspaceContext-ScriptsPanel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 2px 4px 2px 24px;
  padding: 6px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--shell-border) 80%, transparent);
}

.HomeWorkspaceContext-ScriptsList {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 140px;
  overflow-y: auto;
}

.HomeWorkspaceContext-ScriptItem {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 4px 6px;
  border-radius: var(--shell-radius-sm);

  &:hover {
    background: var(--shell-surface-2);
  }
}

.HomeWorkspaceContext-ScriptMeta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}

.HomeWorkspaceContext-ScriptName {
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
  color: var(--shell-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeWorkspaceContext-ScriptCmd {
  font-family: var(--shell-font-mono);
  font-size: var(--shell-fs-caption);
  color: var(--shell-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeWorkspaceContext-ScriptActions {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
}

.HomeWorkspaceContext-RunBtn {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 22px;
  padding: 0 7px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-bg);
  box-shadow: inset 0 0 0 1px var(--shell-border);
  color: var(--shell-text-primary);
  font-family: inherit;
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
  cursor: pointer;
  white-space: nowrap;

  &:hover {
    box-shadow: inset 0 0 0 1px var(--shell-primary);
    color: var(--shell-primary);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }
}

.HomeWorkspaceContext-PlayIcon {
  display: inline-flex;
  font-size: 11px;
}

.HomeWorkspaceContext-RemoveBtn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 0;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-muted);
  font-size: 13px;
  cursor: pointer;

  &:hover {
    background: var(--shell-danger-soft);
    color: var(--shell-danger);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }
}

.HomeWorkspaceContext-ScriptForm {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-top: 4px;
  border-top: 1px solid color-mix(in srgb, var(--shell-border) 70%, transparent);

  &:first-child {
    padding-top: 0;
    border-top: none;
  }
}

.HomeWorkspaceContext-ScriptFormRow {
  display: flex;
  align-items: center;
  gap: 5px;
}

.HomeWorkspaceContext-Input {
  min-width: 0;
  flex: 1 1 auto;
  height: 26px;
  padding: 0 8px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-bg);
  box-shadow: inset 0 0 0 1px var(--shell-border);
  color: var(--shell-text-primary);
  font-family: inherit;
  font-size: var(--shell-fs-caption);

  &::placeholder {
    color: var(--shell-text-muted);
  }

  &:focus {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }
}

.HomeWorkspaceContext-InputMono {
  font-family: var(--shell-font-mono);
}

.HomeWorkspaceContext-AddBtn {
  flex: none;
  height: 26px;
  padding: 0 9px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-primary);
  color: var(--shell-on-primary);
  font-family: inherit;
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
  cursor: pointer;

  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.HomeWorkspaceContext-BranchName {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--shell-fs-body);
  font-weight: var(--shell-font-weight-medium);
  color: var(--shell-text-primary);
}

.HomeWorkspaceContext-GitBadges {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.HomeWorkspaceContext-WorktreeBadge {
  display: inline-flex;
  align-items: center;
  padding: 1px 6px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-primary-soft);
  box-shadow: inset 0 0 0 1px var(--shell-primary-border);
  color: var(--shell-primary);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-semibold);
}

.HomeWorkspaceContext-StatPill {
  display: inline-flex;
  align-items: center;
  padding: 1px 5px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-family: var(--shell-font-mono);
  font-size: var(--shell-fs-caption);
  font-variant-numeric: tabular-nums;

  &.is-warning {
    background: var(--shell-warning-soft);
    color: var(--shell-warning);
  }
}

.HomeWorkspaceContext-CommitSubrow {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  padding: 1px 8px 4px 32px;
  font-size: var(--shell-fs-sm);
  color: var(--shell-text-secondary);
}

.HomeWorkspaceContext-PrLink {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
  padding: 0 4px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-primary-soft);
  color: var(--shell-primary);
  font-family: var(--shell-font-mono);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
  cursor: pointer;

  &:hover {
    box-shadow: inset 0 0 0 1px var(--shell-primary-border);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }
}

.HomeWorkspaceContext-ExtIcon {
  display: inline-flex;
  font-size: 10px;
}

.HomeWorkspaceContext-CommitId {
  flex: none;
  font-family: var(--shell-font-mono);
  font-size: var(--shell-fs-caption);
  color: var(--shell-text-muted);
}

.HomeWorkspaceContext-CommitSubject {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.HomeWorkspaceContext-CommitsList {
  display: flex;
  flex-direction: column;
  gap: 3px;
  margin: 2px 4px 2px 24px;
  padding: 5px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  max-height: 150px;
  overflow-y: auto;
}

.HomeWorkspaceContext-CommitItem {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 3px 5px;
  border-radius: var(--shell-radius-sm);
  font-size: var(--shell-fs-caption);

  &:hover {
    background: var(--shell-surface-2);
  }
}

.HomeWorkspaceContext-CommitLeft {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  flex: 1 1 auto;
}

.HomeWorkspaceContext-CommitItemText {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--shell-text-primary);
}

.HomeWorkspaceContext-CommitRight {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
}

.HomeWorkspaceContext-MiniPill {
  display: inline-flex;
  align-items: center;
  padding: 0 5px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  white-space: nowrap;
}

.HomeWorkspaceContext-CommitDate {
  color: var(--shell-text-muted);
  white-space: nowrap;
}

.HomeWorkspaceContext-NonGit,
.HomeWorkspaceContext-ErrorBox {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 4px 8px;
}

.HomeWorkspaceContext-MutedHint {
  margin: 0;
  font-size: var(--shell-fs-sm);
  color: var(--shell-text-muted);
  line-height: 1.45;
}

.HomeWorkspaceContext-NoFolder {
  padding: 4px 8px;
}

.HomeWorkspaceContext-InitGitBtn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  padding: 0 10px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface-2);
  box-shadow: inset 0 0 0 1px var(--shell-border);
  color: var(--shell-text-primary);
  font-family: inherit;
  font-size: var(--shell-fs-sm);
  font-weight: var(--shell-font-weight-medium);
  cursor: pointer;

  &:hover:not(:disabled) {
    box-shadow: inset 0 0 0 1px var(--shell-primary);
    color: var(--shell-primary);
  }

  &:focus-visible {
    outline: none;
    box-shadow: inset 0 0 0 1.5px var(--shell-focus-ring);
  }

  &:disabled {
    opacity: 0.6;
    cursor: progress;
  }
}

.HomeWorkspaceContext-Footer {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 14px 12px;
  border-top: 1px solid color-mix(in srgb, var(--shell-border) 82%, transparent);
}

.HomeWorkspaceContext-CtxRow {
  display: flex;
  align-items: center;
  gap: 10px;
}

.HomeWorkspaceContext-CtxLabel {
  flex: none;
  font-size: var(--shell-fs-sm);
  color: var(--shell-text-muted);
  white-space: nowrap;
}

.HomeWorkspaceContext-CtxTrack {
  flex: 1 1 auto;
  height: 6px;
  border-radius: var(--shell-radius-full);
  background: var(--shell-surface-2);
  overflow: hidden;
}

.HomeWorkspaceContext-CtxFill {
  height: 100%;
  border-radius: var(--shell-radius-full);
  background: var(--shell-primary);
  transition: width 220ms var(--shell-ease-out);

  &.is-warning {
    background: var(--shell-warning);
  }

  &.is-danger {
    background: var(--shell-danger);
  }
}

.HomeWorkspaceContext-CtxValue {
  flex: none;
  font-size: var(--shell-fs-sm);
  font-weight: var(--shell-font-weight-medium);
  font-variant-numeric: tabular-nums;
  color: var(--shell-text-primary);
  white-space: nowrap;
}

.HomeWorkspaceContext-RuntimeRow {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  align-self: flex-start;
  max-width: 100%;
  padding: 2px 8px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--shell-border) 80%, transparent);
  font-size: var(--shell-fs-caption);
}

.HomeWorkspaceContext-RuntimeDot {
  width: 6px;
  height: 6px;
  border-radius: var(--shell-radius-full);
  background: var(--shell-success);
  flex: none;
}

.HomeWorkspaceContext-RuntimeLabel {
  flex: none;
  color: var(--shell-text-primary);
  font-weight: var(--shell-font-weight-medium);
}

.HomeWorkspaceContext-RuntimeModel {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: var(--shell-font-mono);
  color: var(--shell-text-muted);
}

.HomeWorkspaceContext-Spin {
  display: inline-flex;
  animation: home-workspace-context-spin 900ms linear infinite;
}

@keyframes home-workspace-context-spin {
  from {
    rotate: 0deg;
  }
  to {
    rotate: 360deg;
  }
}

@media (prefers-reduced-motion: reduce) {
  .HomeWorkspaceContext-Chevron,
  .HomeWorkspaceContext-CtxFill {
    transition: none;
  }

  .HomeWorkspaceContext-Spin {
    animation: none;
  }
}
</style>
