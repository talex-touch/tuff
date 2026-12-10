<script setup lang="ts">
import { TxButton } from '@talex-touch/tuffex/button'
import { TxMarkdownView } from '@talex-touch/tuffex/markdown-view'
import type {
  LocalAiCliAccess,
  LocalAiCliApprovalRequest,
  LocalAiCliContextItem,
  LocalAiCliProviderId,
  LocalAiCliStatus,
  LocalAiCliTaskChunk,
  LocalAiCliTerminalExit,
  LocalAiCliTerminalCreateResult
} from '@talex-touch/utils/transport/events/local-ai-cli'
import { createLocalAiCliSdk } from '@talex-touch/utils/transport/sdk/domains/local-ai-cli'
import { useTuffTransport } from '@talex-touch/utils/transport'
import type { TerminalInstance, TerminalSize } from '@talex-touch/tuffex-terminal/terminal'
import { TxTerminal } from '@talex-touch/tuffex-terminal/terminal'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import type { OmniPanelDesktopContextCapsule } from '../../../../../shared/events/omni-panel'
import { useAccessibilitySupport } from '../../../modules/platform/accessibility-support'
import { createRendererLogger } from '../../../utils/renderer-log'
import { appSetting } from '../../../modules/storage/app-storage'

interface OpenDraft {
  prompt: string
  capsule?: OmniPanelDesktopContextCapsule
  projectId?: string
  sessionRef?: string
  provider?: LocalAiCliProviderId
}

interface ContextChip extends LocalAiCliContextItem {
  label: string
}

const emit = defineEmits<{
  close: []
  'settings-opened': []
  'paste-back-started': []
}>()

const { t } = useI18n()
const sdk = createLocalAiCliSdk(useTuffTransport())
const log = createRendererLogger('LocalAiCliPanel')
const screenReaderMode = useAccessibilitySupport()
const terminalFontFamily = computed(() => appSetting.localAiCli?.terminalFontFamily || undefined)

const visible = ref(false)
const status = ref<LocalAiCliStatus | null>(null)
const prompt = ref('')
const provider = ref<LocalAiCliProviderId | ''>('')
const access = ref<LocalAiCliAccess>('answer-only')
const contexts = ref<ContextChip[]>([])
const draftCapsule = ref<OmniPanelDesktopContextCapsule | undefined>(undefined)
const phase = ref<'idle' | 'running' | 'done' | 'failed' | 'cancelled'>('idle')
const output = ref('')
const errorCode = ref('')
const projectId = ref<string | undefined>(undefined)
const sessionRef = ref<string | undefined>(undefined)
const approval = ref<LocalAiCliApprovalRequest | null>(null)
const terminalView = ref<TerminalInstance | null>(null)
const terminalSessionId = ref<string | null>(null)
const terminalVisible = ref(false)
const terminalOpening = ref(false)
const activeView = ref<'gui' | 'terminal'>('gui')
let terminalGeneration = 0
let terminalCreateController: AbortController | null = null
let terminalCreation: Promise<LocalAiCliTerminalCreateResult> | null = null
// The session whose CLI main pauses until its output is acknowledged.
let pacedTerminalSession: string | null = null
type PendingTerminalEvent =
  | { kind: 'data'; sessionId: string; data: string }
  | { kind: 'exit'; exit: LocalAiCliTerminalExit }
let pendingTerminalEvents: PendingTerminalEvent[] = []
let streamController: { cancel: () => void } | null = null
let terminalInputBuffer = ''

const runnableProviders = computed(() =>
  (status.value?.providers ?? []).filter(
    (item) => item.installed && item.enabled && item.capabilities.taskRead
  )
)
const selectedProviderStatus = computed(() =>
  status.value?.providers.find((item) => item.id === provider.value)
)
const providerLocked = computed(() => Boolean(sessionRef.value))
const providerChoices = computed(() =>
  providerLocked.value
    ? (status.value?.providers ?? []).filter((item) => item.id === provider.value)
    : runnableProviders.value
)
const canRun = computed(() => {
  const selected = selectedProviderStatus.value
  return (
    status.value?.enabled === true &&
    Boolean(provider.value) &&
    selected?.installed === true &&
    selected.enabled === true &&
    selected.capabilities.taskRead &&
    (!sessionRef.value || selected.capabilities.taskResume) &&
    errorCode.value !== 'NATIVE_SESSION_MISSING' &&
    errorCode.value !== 'NATIVE_SESSION_CONFLICT' &&
    prompt.value.trim().length > 0 &&
    phase.value !== 'running'
  )
})
const canPasteBack = computed(
  () =>
    phase.value === 'done' && Boolean(output.value.trim() && draftCapsule.value?.appName?.trim())
)
const canOpenTerminal = computed(
  () =>
    phase.value === 'done' &&
    selectedProviderStatus.value?.capabilities.terminalRead === true &&
    (!sessionRef.value || selectedProviderStatus.value.capabilities.terminalResume) &&
    !terminalSessionId.value &&
    !terminalVisible.value &&
    !terminalOpening.value
)
watch(provider, () => {
  if (terminalVisible.value || terminalOpening.value) void closeTerminal()
  if (
    access.value === 'workspace-write' &&
    !selectedProviderStatus.value?.capabilities.taskWriteApproval
  ) {
    access.value = 'workspace-read'
  }
})

const templates = computed(() => [
  {
    label: t('localAiCliPanel.templates.summarize'),
    value: t('localAiCliPanel.prompts.summarize')
  },
  { label: t('localAiCliPanel.templates.explain'), value: t('localAiCliPanel.prompts.explain') },
  { label: t('localAiCliPanel.templates.rewrite'), value: t('localAiCliPanel.prompts.rewrite') },
  { label: t('localAiCliPanel.templates.nextSteps'), value: t('localAiCliPanel.prompts.nextSteps') }
])

function buildContexts(capsule?: OmniPanelDesktopContextCapsule): ContextChip[] {
  if (!capsule) return []
  const items: ContextChip[] = []
  if (capsule.selectionText?.trim()) {
    items.push({
      kind: 'selection',
      text: capsule.selectionText.trim(),
      label: t('localAiCliPanel.context.selection')
    })
  }
  if (capsule.clipboardText?.trim()) {
    items.push({
      kind: 'clipboard',
      text: capsule.clipboardText.trim(),
      label: t('localAiCliPanel.context.clipboard')
    })
  }
  if (capsule.appName?.trim()) {
    items.push({
      kind: 'active-app',
      text: capsule.appName.trim(),
      label: t('localAiCliPanel.context.activeApp')
    })
  }
  if (capsule.windowTitle?.trim()) {
    items.push({
      kind: 'active-window',
      text: capsule.windowTitle.trim(),
      label: t('localAiCliPanel.context.activeWindow')
    })
  }
  return items
}

async function refreshStatus(): Promise<void> {
  status.value = await sdk.getStatus()
  if (providerLocked.value) return
  const configured = status.value.defaultProvider
  const next =
    runnableProviders.value.find((item) => item.id === configured) ?? runnableProviders.value[0]
  if (!runnableProviders.value.some((item) => item.id === provider.value)) {
    provider.value = next?.id ?? ''
  }
}

function handleWindowFocus(): void {
  if (!visible.value) return
  void refreshStatus().catch(() => {
    log.error('Failed to refresh local AI CLI status after focus')
  })
}

async function open(draft: OpenDraft): Promise<void> {
  const projectChanged = projectId.value !== draft.projectId
  const sessionChanged = sessionRef.value !== draft.sessionRef
  if (projectChanged || sessionChanged) {
    cleanupTask()
    await closeTerminal()
    projectId.value = undefined
    sessionRef.value = undefined
    provider.value = ''
    output.value = ''
    errorCode.value = ''
    approval.value = null
    phase.value = 'idle'
    prompt.value = ''
    contexts.value = []
    draftCapsule.value = undefined
  }
  projectId.value = draft.projectId
  sessionRef.value = draft.sessionRef
  if (draft.provider) provider.value = draft.provider
  visible.value = true
  if (!prompt.value.trim()) prompt.value = draft.prompt
  if (!draftCapsule.value) draftCapsule.value = draft.capsule
  if (contexts.value.length === 0) contexts.value = buildContexts(draft.capsule)
  try {
    await refreshStatus()
    if (!status.value?.enabled || (!providerLocked.value && runnableProviders.value.length === 0)) {
      emit('settings-opened')
      await sdk.openSettings()
    }
  } catch {
    log.error('Failed to prepare local AI CLI panel')
    phase.value = 'failed'
    errorCode.value = 'LOCAL_AI_CLI_STATUS_FAILED'
  }
}

function applyTemplate(prefix: string): void {
  const body = prompt.value.trim()
  prompt.value = body ? `${prefix}\n\n${body}` : prefix
}

function handleChunk(chunk: LocalAiCliTaskChunk): void {
  switch (chunk.type) {
    case 'session':
      sessionRef.value = chunk.sessionRef
      return
    case 'status':
      return
    case 'approval':
      approval.value = chunk.approval
      return
    case 'text-delta':
      output.value += chunk.text
      writeTerminalOutput(chunk.text)
      return
    case 'complete':
      output.value = chunk.text || output.value
      phase.value = 'done'
      return
    case 'failed':
      errorCode.value = chunk.code
      phase.value = 'failed'
      writeTerminalOutput(`\r\n[failed: ${chunk.code}]\r\n`)
      return
    case 'cancelled':
      phase.value = 'cancelled'
      writeTerminalOutput('\r\n[cancelled]\r\n')
      return
  }
}
function stableTaskErrorCode(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error)
  // Main refuses to start a task with `LOCAL_AI_CLI_<code>`, and fails one it started with the
  // bare code; either is found inside the transport's wrapping.
  for (const code of [
    'BETA_UNAVAILABLE',
    'FEATURE_DISABLED',
    'PROVIDER_DISABLED',
    'PROVIDER_UNAVAILABLE',
    'WRITE_APPROVAL_UNAVAILABLE',
    'NATIVE_SESSION_BUSY',
    'NATIVE_SESSION_MISSING',
    'NATIVE_SESSION_CONFLICT',
    'PROVIDER_RESUME_UNSUPPORTED',
    'WORKSPACE_INVALID'
  ]) {
    if (message.includes(code)) return code
  }
  return fallback
}

/** The words for each code a failed task can end with here; any other code is shown as it came. */
const FAILURE_KEYS: Record<string, string> = {
  BETA_UNAVAILABLE: 'betaUnavailable',
  FEATURE_DISABLED: 'featureDisabled',
  PROVIDER_DISABLED: 'providerDisabled',
  PROVIDER_UNAVAILABLE: 'providerUnavailable',
  PROVIDER_VERSION_UNSUPPORTED: 'providerVersionUnsupported',
  WRITE_APPROVAL_UNAVAILABLE: 'writeApprovalUnavailable',
  PROVIDER_RESUME_UNSUPPORTED: 'resumeUnsupported',
  NATIVE_SESSION_BUSY: 'sessionBusy',
  NATIVE_SESSION_MISSING: 'sessionMissing',
  NATIVE_SESSION_CONFLICT: 'sessionConflict',
  WORKSPACE_INVALID: 'workspaceInvalid',
  PROCESS_START_FAILED: 'processStartFailed',
  PROTOCOL_INVALID: 'protocolInvalid',
  PROCESS_EXITED: 'processExited',
  TOKEN_LIMIT_REACHED: 'tokenLimitReached',
  LOCAL_AI_CLI_STATUS_FAILED: 'statusFailed'
}

/**
 * A task that ended without a code, as when the CLI stopped with nothing to show, says only that.
 */
const failureText = computed(() => {
  const code = errorCode.value
  if (!code) return t('localAiCliPanel.failedNoReason')
  const key = FAILURE_KEYS[code]
  return key
    ? t('localAiCliPanel.failedWithReason', { reason: t(`localAiCliPanel.failures.${key}`) })
    : t('localAiCliPanel.failed', { code })
})

let taskGeneration = 0

async function run(): Promise<void> {
  if (!canRun.value || !provider.value) return
  cleanupTask()
  const gen = ++taskGeneration
  phase.value = 'running'
  output.value = ''
  errorCode.value = ''
  approval.value = null
  try {
    const controller = await sdk.streamTask(
      {
        provider: provider.value,
        prompt: prompt.value,
        access: access.value,
        context: contexts.value.map(({ kind, text }) => ({ kind, text })),
        projectId: projectId.value,
        sessionRef: sessionRef.value,
        persistent: provider.value === 'pi'
      },
      {
        onData: (chunk) => {
          if (gen !== taskGeneration) return
          handleChunk(chunk)
        },
        onError: (error) => {
          if (gen !== taskGeneration) return
          log.error('Local AI CLI task stream failed')
          errorCode.value = stableTaskErrorCode(error, 'PROCESS_EXITED')
          if (phase.value === 'running') phase.value = 'failed'
        },
        onEnd: () => {
          if (gen !== taskGeneration) return
          streamController = null
          if (phase.value === 'running') phase.value = output.value ? 'done' : 'failed'
        }
      }
    )
    if (gen !== taskGeneration) {
      controller.cancel()
      return
    }
    streamController = controller
  } catch (error) {
    if (gen !== taskGeneration) return
    log.error('Failed to start local AI CLI task')
    errorCode.value = stableTaskErrorCode(error, 'PROCESS_START_FAILED')
    phase.value = 'failed'
  }
}

function cleanupTask(): void {
  taskGeneration += 1
  streamController?.cancel()
  streamController = null
}

function stop(): void {
  cleanupTask()
  if (phase.value === 'running') phase.value = 'cancelled'
}

async function resolveApproval(decision: 'allow-once' | 'deny'): Promise<void> {
  const current = approval.value
  if (!current) return
  try {
    if (terminalSessionId.value) {
      handleTerminalInput(decision === 'allow-once' ? 'y\r' : 'n\r')
    }
    await sdk.resolveApproval({ approvalId: current.approvalId, decision })
  } catch (error) {
    log.error('Failed to resolve local AI CLI approval', error)
    toast.error(t('localAiCliPanel.failedNoReason'))
  } finally {
    approval.value = null
  }
}

async function copyResult(): Promise<void> {
  const text = output.value.trim()
  if (!text) return
  try {
    await navigator.clipboard.writeText(text)
    toast.success(t('localAiCliPanel.copied'))
  } catch (error) {
    log.error('Failed to copy local AI CLI result', error)
    toast.error(t('corebox.omniPanel.aiCopyFailed'))
  }
}

async function pasteBack(): Promise<void> {
  const capsule = draftCapsule.value
  const text = output.value.trim()
  if (!capsule?.appName?.trim() || !text) return
  emit('paste-back-started')
  try {
    const result = await sdk.pasteBack({
      text,
      appName: capsule.appName.trim(),
      windowTitle: capsule.windowTitle?.trim() || undefined,
      capturedAt: capsule.capturedAt
    })
    if (result.success) {
      toast.success(t('localAiCliPanel.pastedBack'))
      await reset()
      return
    }
    toast.error(t(`localAiCliPanel.pasteBackReasons.${result.reason ?? 'target-unavailable'}`))
  } catch (error) {
    log.error('Failed to paste back local AI CLI result', error)
    toast.error(t('localAiCliPanel.pasteBackReasons.target-unavailable'))
  }
}

async function openSettings(): Promise<void> {
  emit('settings-opened')
  try {
    await sdk.openSettings()
  } catch (error) {
    log.error('Failed to open local AI CLI settings', error)
    toast.error(t('localAiCliPanel.failures.statusFailed'))
  }
}

function displayTerminalOutput(data: string): Promise<void> {
  const view = terminalView.value
  if (!view) return Promise.resolve()
  return view.write(data).catch(() => {
    if (terminalView.value === view) log.error('Failed to display local AI CLI terminal output')
  })
}

function writeTerminalOutput(data: string): void {
  void displayTerminalOutput(data)
}

function writeSessionOutput(sessionId: string, data: string): void {
  void displayTerminalOutput(data).then(() => {
    if (sessionId !== pacedTerminalSession) return
    void sdk.terminal.ack({ sessionId, chars: data.length }).catch(() => {})
  })
}

function handleTerminalExit(payload: LocalAiCliTerminalExit): void {
  if (payload.sessionId !== terminalSessionId.value) return
  writeTerminalOutput(
    `\r\n[exit ${payload.exitCode ?? payload.signal ?? t('terminal.closed')}]\r\n`
  )
  terminalSessionId.value = null
}

async function runSharedPiPrompt(value: string): Promise<void> {
  if (!provider.value || !sessionRef.value || phase.value === 'running') return
  const promptText = value.trim()
  if (!promptText) {
    writeTerminalOutput('> ')
    return
  }
  cleanupTask()
  const gen = ++taskGeneration
  phase.value = 'running'
  output.value = ''
  errorCode.value = ''
  approval.value = null
  prompt.value = ''
  try {
    const controller = await sdk.streamTask(
      {
        provider: provider.value,
        prompt: promptText,
        access: access.value,
        context: [],
        projectId: projectId.value,
        sessionRef: sessionRef.value,
        persistent: provider.value === 'pi'
      },
      {
        onData: (chunk) => {
          if (gen !== taskGeneration) return
          handleChunk(chunk)
        },
        onError: (error) => {
          if (gen !== taskGeneration) return
          log.error('Shared Pi terminal task stream failed')
          errorCode.value = stableTaskErrorCode(error, 'PROCESS_EXITED')
          if (phase.value === 'running') phase.value = 'failed'
        },
        onEnd: () => {
          if (gen !== taskGeneration) return
          streamController = null
          if (phase.value === 'running') phase.value = output.value ? 'done' : 'failed'
          if (terminalVisible.value) writeTerminalOutput('\r\n> ')
        }
      }
    )
    if (gen !== taskGeneration) {
      controller.cancel()
      return
    }
    streamController = controller
  } catch (error) {
    if (gen !== taskGeneration) return
    log.error('Failed to start shared Pi terminal task')
    errorCode.value = stableTaskErrorCode(error, 'PROCESS_START_FAILED')
    phase.value = 'failed'
    writeTerminalOutput(`\r\n[failed: ${errorCode.value}]\r\n> `)
  }
}

function handleSharedPiTerminalInput(data: string): void {
  if (provider.value !== 'pi') return
  for (const character of data) {
    if (character === '\u0003') {
      terminalInputBuffer = ''
      stop()
      writeTerminalOutput('^C\r\n> ')
      return
    }
    // While a turn runs, Ctrl+C is the only input that reaches it.
    if (phase.value === 'running') continue
    if (character === '\r' || character === '\n') {
      const value = terminalInputBuffer
      terminalInputBuffer = ''
      void runSharedPiPrompt(value)
      continue
    }
    if (character === '\u007f' || character === '\b') {
      if (terminalInputBuffer.length > 0) {
        terminalInputBuffer = terminalInputBuffer.slice(0, -1)
        writeTerminalOutput('\b \b')
      }
      continue
    }
    if (character === '\u001b') continue
    terminalInputBuffer += character
    writeTerminalOutput(character)
  }
}

function handleTerminalInput(data: string): void {
  if (provider.value === 'pi') {
    handleSharedPiTerminalInput(data)
    return
  }
  const sessionId = terminalSessionId.value
  if (!sessionId) return
  void sdk.terminal.write({ sessionId, data }).catch(() => {
    log.error('Failed to write local AI CLI terminal input')
  })
}

function handleTerminalResize(size: TerminalSize): void {
  if (provider.value === 'pi') return
  const sessionId = terminalSessionId.value
  if (!sessionId) return
  void sdk.terminal.resize({ sessionId, ...size }).catch(() => {
    log.error('Failed to resize local AI CLI terminal')
  })
}

function handleTerminalReady(view: TerminalInstance): void {
  terminalView.value = view
  const size = view.getSize()
  if (size) handleTerminalResize(size)
  if (provider.value === 'pi' || terminalSessionId.value) view.focus()
}
async function openSharedPiTerminal(): Promise<void> {
  if (!sessionRef.value) return
  activeView.value = 'terminal'
  terminalGeneration += 1
  terminalOpening.value = false
  terminalVisible.value = true
  terminalInputBuffer = ''
  await nextTick()
  terminalView.value?.reset()
  if (output.value.trim()) writeTerminalOutput(`\r\n${output.value.trim()}\r\n`)
  writeTerminalOutput('> ')
  terminalView.value?.focus()
}

async function openTerminal(): Promise<void> {
  if (!provider.value || !canOpenTerminal.value) return
  if (provider.value === 'pi') {
    await openSharedPiTerminal()
    return
  }
  activeView.value = 'terminal'
  const generation = ++terminalGeneration
  const controller = new AbortController()
  terminalCreateController = controller
  terminalOpening.value = true
  terminalVisible.value = true
  pendingTerminalEvents = []
  await nextTick()
  if (generation !== terminalGeneration) return
  terminalView.value?.reset()
  try {
    const initialSize = terminalView.value?.getSize()
    const creation = sdk.terminal.create(
      {
        provider: provider.value,
        access: access.value,
        projectId: projectId.value,
        sessionRef: sessionRef.value,
        cols: initialSize?.cols ?? 92,
        rows: initialSize?.rows ?? 24,
        flowControl: true
      },
      { signal: controller.signal }
    )
    terminalCreation = creation
    const result = await creation
    if (terminalCreation === creation) {
      terminalCreation = null
      terminalCreateController = null
    }
    if (generation !== terminalGeneration) {
      if (!controller.signal.aborted) await sdk.terminal.kill({ sessionId: result.sessionId })
      return
    }
    terminalSessionId.value = result.sessionId
    pacedTerminalSession = result.flowControl === true ? result.sessionId : null
    terminalOpening.value = false
    const earlyEvents = pendingTerminalEvents
    pendingTerminalEvents = []
    for (const event of earlyEvents) {
      if (event.kind === 'data') {
        if (event.sessionId === terminalSessionId.value)
          writeSessionOutput(event.sessionId, event.data)
      } else {
        handleTerminalExit(event.exit)
      }
    }
    await nextTick()
    if (generation !== terminalGeneration) return
    const view = terminalView.value
    const size = view?.getSize()
    if (size) handleTerminalResize(size)
    if (terminalSessionId.value) view?.focus()
  } catch {
    if (generation !== terminalGeneration) return
    await closeTerminal()
    log.error('Failed to open local AI CLI terminal')
    toast.error(t('localAiCliPanel.terminalFailed'))
  }
}

async function switchToTerminal(): Promise<void> {
  activeView.value = 'terminal'
  if (!terminalVisible.value && !terminalOpening.value && canOpenTerminal.value) {
    await openTerminal()
  } else {
    terminalVisible.value = true
    await nextTick()
    if (provider.value === 'pi' || terminalSessionId.value) terminalView.value?.focus()
  }
}

async function closeTerminal(): Promise<void> {
  terminalGeneration += 1
  const creation = terminalCreation
  const controller = terminalCreateController
  terminalCreation = null
  terminalCreateController = null
  const sessionId = terminalSessionId.value
  if (!sessionId) controller?.abort()
  terminalOpening.value = false
  terminalVisible.value = false
  pendingTerminalEvents = []
  terminalSessionId.value = null
  pacedTerminalSession = null
  terminalInputBuffer = ''
  terminalView.value = null
  if (sessionId) {
    await sdk.terminal.kill({ sessionId }).catch(() => {
      log.error('Failed to close local AI CLI terminal')
    })
  } else if (creation) {
    await creation
      .then((result) => sdk.terminal.kill({ sessionId: result.sessionId }))
      .catch((error: unknown) => {
        if (!(error instanceof Error) || error.name !== 'AbortError') {
          log.error('Failed to settle local AI CLI terminal creation')
        }
      })
  }
}

async function newTask(): Promise<void> {
  cleanupTask()
  await closeTerminal()
  activeView.value = 'gui'
  sessionRef.value = undefined
  prompt.value = ''
  contexts.value = []
  draftCapsule.value = undefined
  output.value = ''
  errorCode.value = ''
  approval.value = null
  phase.value = 'idle'
}

async function reset(): Promise<void> {
  visible.value = false
  cleanupTask()
  await closeTerminal()
  activeView.value = 'gui'
  prompt.value = ''
  contexts.value = []
  draftCapsule.value = undefined
  projectId.value = undefined
  sessionRef.value = undefined
  provider.value = ''
  output.value = ''
  errorCode.value = ''
  approval.value = null
  phase.value = 'idle'
}

async function close(): Promise<void> {
  await reset()
  emit('close')
}

const disposeTerminalData = sdk.terminal.onData((payload) => {
  if (payload.sessionId === terminalSessionId.value)
    writeSessionOutput(payload.sessionId, payload.data)
  else if (terminalOpening.value) pendingTerminalEvents.push({ kind: 'data', ...payload })
})
const disposeTerminalExit = sdk.terminal.onExit((payload) => {
  if (payload.sessionId === terminalSessionId.value) handleTerminalExit(payload)
  else if (terminalOpening.value) pendingTerminalEvents.push({ kind: 'exit', exit: payload })
})

onMounted(() => {
  window.addEventListener('focus', handleWindowFocus)
})

onBeforeUnmount(() => {
  window.removeEventListener('focus', handleWindowFocus)
  cleanupTask()
  void closeTerminal()
  disposeTerminalData()
  disposeTerminalExit()
})

const isOpen = computed(() => visible.value)

defineExpose({ open, reset, newTask, isOpen })
</script>

<template>
  <section v-if="visible" class="LocalAiCliPanel">
    <header class="LocalAiCliPanel__header">
      <div>
        <h2>{{ t('localAiCliPanel.title') }}</h2>
        <p>{{ t('localAiCliPanel.subtitle') }}</p>
      </div>
      <button type="button" :aria-label="t('localAiCliPanel.close')" @click="close">
        <span class="i-carbon-close" />
      </button>
    </header>

    <div v-if="!status?.enabled || providerChoices.length === 0" class="LocalAiCliPanel__empty">
      <!-- A status never read says nothing about whether the feature is on. -->
      <p v-if="!status && errorCode === 'LOCAL_AI_CLI_STATUS_FAILED'">
        {{ t('localAiCliPanel.failures.statusFailed') }}
      </p>
      <p v-else>{{ t('localAiCliPanel.disabled') }}</p>
      <TxButton size="sm" @click="openSettings">{{ t('localAiCliPanel.openSettings') }}</TxButton>
    </div>

    <template v-else>
      <div class="LocalAiCliPanel__controls">
        <select
          v-model="provider"
          :aria-label="t('localAiCliPanel.provider')"
          :disabled="providerLocked"
        >
          <option v-for="item in providerChoices" :key="item.id" :value="item.id">
            {{ item.label }} · {{ item.version }}
          </option>
        </select>
        <select v-model="access" :aria-label="t('localAiCliPanel.access')">
          <option value="answer-only">{{ t('localAiCliPanel.answerOnly') }}</option>
          <option value="workspace-read">{{ t('localAiCliPanel.workspaceRead') }}</option>
          <option
            v-if="selectedProviderStatus?.capabilities.taskWriteApproval"
            value="workspace-write"
          >
            {{ t('localAiCliPanel.workspaceWriteApproval') }}
          </option>
        </select>
      </div>

      <div class="LocalAiCliPanel__templates">
        <button
          v-for="item in templates"
          :key="item.label"
          type="button"
          @click="applyTemplate(item.value)"
        >
          {{ item.label }}
        </button>
      </div>

      <textarea
        v-model="prompt"
        :placeholder="t('localAiCliPanel.placeholder')"
        :disabled="phase === 'running'"
        maxlength="12000"
      />

      <div v-if="contexts.length" class="LocalAiCliPanel__contexts">
        <button
          v-for="(item, index) in contexts"
          :key="`${item.kind}:${index}`"
          type="button"
          :title="item.text"
          @click="contexts.splice(index, 1)"
        >
          {{ item.label }} <span class="i-carbon-close" />
        </button>
      </div>

      <div class="LocalAiCliPanel__actions">
        <TxButton v-if="phase !== 'running'" size="sm" :disabled="!canRun" @click="run">
          {{ t('localAiCliPanel.run') }}
        </TxButton>
        <TxButton v-else size="sm" variant="ghost" @click="stop">
          {{ t('localAiCliPanel.stop') }}
        </TxButton>
        <TxButton
          v-if="sessionRef && phase !== 'running'"
          size="sm"
          variant="ghost"
          @click="newTask"
        >
          {{ t('localAiCliPanel.newTask') }}
        </TxButton>
        <TxButton size="sm" variant="ghost" :disabled="!output" @click="copyResult">
          {{ t('localAiCliPanel.copy') }}
        </TxButton>
        <TxButton size="sm" variant="ghost" :disabled="!canPasteBack" @click="pasteBack">
          {{ t('localAiCliPanel.pasteBack') }}
        </TxButton>
        <TxButton v-if="canOpenTerminal" size="sm" variant="ghost" @click="openTerminal">
          {{ t('localAiCliPanel.continueInTerminal') }}
        </TxButton>
      </div>

      <div v-if="approval" class="LocalAiCliPanel__approval">
        <strong>{{ approval.toolName }}</strong>
        <span>{{ approval.summary }}</span>
        <div>
          <TxButton size="sm" variant="ghost" @click="resolveApproval('deny')">
            {{ t('localAiCliPanel.deny') }}
          </TxButton>
          <TxButton size="sm" @click="resolveApproval('allow-once')">
            {{ t('localAiCliPanel.allowOnce') }}
          </TxButton>
        </div>
      </div>

      <div v-if="phase !== 'idle' || terminalVisible" class="LocalAiCliPanel__view-toggle">
        <button
          type="button"
          class="LocalAiCliPanel__view-btn"
          :class="{ 'is-active': activeView === 'gui' }"
          @click="activeView = 'gui'"
        >
          <span class="i-carbon-chat" /> {{ t('localAiCliPanel.viewGui') }}
        </button>
        <button
          type="button"
          class="LocalAiCliPanel__view-btn"
          :class="{ 'is-active': activeView === 'terminal' }"
          @click="switchToTerminal"
        >
          <span class="i-carbon-terminal" /> {{ t('localAiCliPanel.viewTerminal') }}
        </button>
      </div>

      <div
        v-if="activeView === 'gui' && phase !== 'idle'"
        class="LocalAiCliPanel__result"
        :class="`is-${phase}`"
      >
        <p v-if="phase === 'running' && !output">{{ t('localAiCliPanel.running') }}</p>
        <p v-else-if="phase === 'failed'">{{ failureText }}</p>
        <p v-else-if="phase === 'cancelled'">{{ t('localAiCliPanel.cancelled') }}</p>
        <TxMarkdownView v-if="output" :content="output" theme="auto" />
      </div>

      <!-- Hidden, not unmounted, behind the GUI result: output written meanwhile still lands in
           the terminal and is acknowledged, and switching back finds the same screen. -->
      <TxTerminal
        v-if="terminalVisible"
        v-show="activeView === 'terminal' || !output"
        ref="terminalView"
        class="LocalAiCliPanel__terminal"
        :font-family="terminalFontFamily"
        :read-only="provider !== 'pi' && !terminalSessionId"
        :auto-focus="true"
        :screen-reader-mode="screenReaderMode"
        @ready="handleTerminalReady"
        @data="handleTerminalInput"
        @resize="handleTerminalResize"
      />
    </template>
  </section>
</template>

<style scoped lang="scss">
.LocalAiCliPanel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border: 1px solid color-mix(in srgb, var(--tx-color-primary) 24%, transparent);
  border-radius: 14px;
  background: color-mix(in srgb, var(--tx-bg-color-overlay) 92%, transparent);

  &__header,
  &__controls,
  &__actions,
  &__approval > div {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  &__header {
    justify-content: space-between;

    h2,
    p {
      margin: 0;
    }

    h2 {
      font-size: 14px;
    }

    p {
      color: var(--tx-text-color-secondary);
      font-size: 12px;
    }

    > button {
      border: 0;
      color: inherit;
      background: transparent;
      cursor: pointer;
    }
  }

  &__controls select,
  textarea {
    border: 1px solid color-mix(in srgb, var(--tx-border-color) 75%, transparent);
    border-radius: 9px;
    color: inherit;
    background: color-mix(in srgb, var(--tx-bg-color) 88%, transparent);
  }

  &__controls select {
    min-width: 0;
    padding: 6px 8px;
  }

  textarea {
    min-height: 84px;
    padding: 9px 10px;
    resize: vertical;
    font: inherit;
  }

  &__templates,
  &__contexts {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;

    button {
      padding: 4px 8px;
      border: 0;
      border-radius: 999px;
      color: var(--tx-text-color-secondary);
      background: color-mix(in srgb, var(--tx-color-primary) 9%, transparent);
      cursor: pointer;
    }
  }

  &__result,
  &__approval,
  &__empty {
    padding: 9px 10px;
    border-radius: 10px;
    background: color-mix(in srgb, var(--tx-fill-color) 56%, transparent);
  }

  &__view-toggle {
    display: inline-flex;
    align-self: flex-start;
    padding: 3px;
    border: 1px solid color-mix(in srgb, var(--tx-border-color) 70%, transparent);
    border-radius: 8px;
    background: color-mix(in srgb, var(--tx-bg-color) 75%, transparent);
    gap: 4px;
  }

  &__view-btn {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    padding: 3px 8px;
    border: 0;
    border-radius: 6px;
    color: var(--tx-text-color-secondary);
    background: transparent;
    font-size: 11px;
    cursor: pointer;
    transition: all 0.15s ease;

    &.is-active {
      color: var(--tx-color-primary);
      background: color-mix(in srgb, var(--tx-color-primary) 14%, transparent);
      font-weight: 500;
    }

    &:hover:not(.is-active) {
      color: var(--tx-text-color-primary);
      background: color-mix(in srgb, var(--tx-bg-color-overlay) 80%, transparent);
    }
  }

  &__approval {
    display: grid;
    gap: 6px;

    > div {
      justify-content: flex-end;
    }
  }

  &__terminal {
    height: 260px;
    overflow: hidden;
    border-radius: 10px;
    background: var(--tx-bg-color-overlay);
  }
}
</style>
