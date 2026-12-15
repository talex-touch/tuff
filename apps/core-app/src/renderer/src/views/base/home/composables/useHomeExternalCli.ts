import type { ITuffIcon } from '@talex-touch/utils'
import type {
  WorkspaceExternalCliCommand,
  WorkspaceQueueDeliveryMode
} from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { ComputedRef, Ref } from 'vue'
import type { Router } from 'vue-router'
import type { UseAgentWorkspaceReturn } from '~/modules/conversation/useAgentWorkspace'
import type { HomeModelScope } from '~/modules/conversation/home-model-scope'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { computed, nextTick, provide, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { splitModelId } from '~/modules/conversation/model-display'
import { HERDR_LAUNCH_EXTERNAL_CLI_EVENT } from '~/modules/herdr/useHerdrRuntime'
import {
  canLaunchProfileInHerdr,
  formatChannelProtocolLabel,
  herdrLaunchKindForProfile,
  HOME_EXTERNAL_CLI_ACTIONS_KEY,
  isExternalCliProfile,
  selectedSchedulerName
} from '../workspace/scheduler'

export interface UseHomeExternalCliOptions {
  browserLanding: () => boolean
  conversationId: Ref<string | null>
  isStreaming: ComputedRef<boolean>
  draft: Ref<string>
  inputRef: ComputedRef<HTMLTextAreaElement | null>
  autoGrow: () => void
  handleKeydown: (event: KeyboardEvent) => void
  workspace: UseAgentWorkspaceReturn
  modelScope: HomeModelScope
  composerModel: ComputedRef<{ label: string; icon?: ITuffIcon; effort?: string }>
  effectiveWorkspaceRoot: ComputedRef<string | undefined>
  currentProject: ComputedRef<{ name: string; rootPath: string } | null>
  router: Router
}

/**
 * Coordinates Home's external CLI scheduler bindings: channel/mode badges, Herdr PTY handoff &
 * direct launch (via canonical `HERDR_LAUNCH_EXTERNAL_CLI_EVENT`), composer pill overrides,
 * ACP slash-command autocomplete, and mid-turn steering eligibility.
 */
export function useHomeExternalCli(options: UseHomeExternalCliOptions) {
  const { t } = useI18n()
  const transport = useTuffTransport()

  const activeSchedulerName = computed(() =>
    selectedSchedulerName(
      options.workspace.settings.value.mode,
      options.workspace.settings.value.profileId,
      options.workspace.profiles.value,
      t('home.workspace.mode.coordinator')
    )
  )

  const isExternalCliActive = computed(
    () =>
      !options.browserLanding() &&
      options.workspace.settings.value.mode === 'agent' &&
      isExternalCliProfile(options.workspace.settings.value.profileId)
  )

  const externalCliState = computed(() =>
    isExternalCliActive.value ? options.workspace.externalCli.value : null
  )

  options.modelScope.bindSchedulerContext({
    mode: () => options.workspace.settings.value.mode,
    profileId: () => options.workspace.settings.value.profileId,
    schedulerName: () => activeSchedulerName.value,
    externalCli: () => options.workspace.externalCli.value,
    externalCliSaving: () => options.workspace.externalCliConfigSaving.value,
    setExternalCliConfigOption: (configId, value) =>
      options.workspace.setExternalCliConfigOption(configId, value),
    setExternalCliMode: (modeId) => options.workspace.setExternalCliMode(modeId)
  })

  const externalCliChannelLabel = computed(() =>
    formatChannelProtocolLabel(externalCliState.value?.protocol)
  )

  const externalCliActiveMode = computed(() => {
    const cli = externalCliState.value
    if (!cli) return ''
    const modeOption = cli.configOptions.find(
      (option) => option.category === 'mode' || option.id === 'mode'
    )
    if (modeOption && modeOption.type === 'select') {
      const current = String(modeOption.currentValue ?? '')
      const matched = modeOption.options?.find((choice) => choice.value === current)
      if (matched?.name) return matched.name
      if (current) return current
    }
    const currentModeId = cli.modes?.currentModeId
    if (!currentModeId) return ''
    const matched = cli.modes?.availableModes.find((mode) => mode.id === currentModeId)
    return matched?.name?.trim() || currentModeId
  })

  const canHandoffToTerminal = computed(
    () =>
      !options.browserLanding() &&
      Boolean(options.conversationId.value) &&
      Boolean(options.workspace.state.value) &&
      isExternalCliActive.value &&
      canLaunchProfileInHerdr(options.workspace.settings.value.profileId)
  )

  async function handleHandoffToTerminal(): Promise<void> {
    if (!canHandoffToTerminal.value || options.workspace.handoffPending.value) return
    const result = await options.workspace.handoffToTerminal()
    if (!result?.address) return
    await options.router.push(`/home/herdr/${encodeURIComponent(result.address)}`)
  }

  const launchingCliProfileId = ref<string | null>(null)

  async function launchExternalCliInHerdr(profileId: string): Promise<void> {
    const kind = herdrLaunchKindForProfile(profileId)
    if (!kind || launchingCliProfileId.value) return
    launchingCliProfileId.value = profileId
    try {
      const cwd =
        options.effectiveWorkspaceRoot.value || options.currentProject.value?.rootPath || undefined
      const label = options.currentProject.value?.name || undefined
      const result = await transport.send(HERDR_LAUNCH_EXTERNAL_CLI_EVENT, {
        kind,
        ...(cwd ? { cwd } : {}),
        ...(label ? { label } : {})
      })
      if (!result?.address) {
        throw new Error('HERDR_LAUNCH_NO_ADDRESS')
      }
      await options.router.push(`/home/herdr/${encodeURIComponent(result.address)}`)
    } catch (error) {
      toast.error(t('home.externalCli.launchTerminalFailed'), {
        description: error instanceof Error ? error.message : String(error ?? '')
      })
    } finally {
      launchingCliProfileId.value = null
    }
  }

  provide(HOME_EXTERNAL_CLI_ACTIONS_KEY, {
    launchingProfileId: launchingCliProfileId,
    launchTerminal: launchExternalCliInHerdr
  })

  watch(
    () => [options.workspace.state.value?.conversationId, isExternalCliActive.value] as const,
    ([id, externalActive]) => {
      if (!id || !externalActive || options.workspace.externalCli.value) return
      void options.workspace.refreshExternalCliState()
    }
  )

  const composerPill = computed(() => {
    const base = options.composerModel.value
    if (options.browserLanding()) {
      return { ...base, scheduler: undefined }
    }
    if (!isExternalCliActive.value) {
      return { ...base, scheduler: activeSchedulerName.value }
    }
    const cli = externalCliState.value
    const acpModelOpt = cli?.configOptions.find(
      (option) => (option.category === 'model' || option.id === 'model') && option.type === 'select'
    )
    const acpThoughtOpt = cli?.configOptions.find(
      (option) =>
        (option.category === 'thought_level' ||
          option.id === 'thought_level' ||
          option.id === 'reasoning_effort') &&
        option.type === 'select'
    )
    let label = base.label
    let effort = base.effort
    if (acpModelOpt && acpModelOpt.currentValue !== undefined && acpModelOpt.currentValue !== '') {
      const current = String(acpModelOpt.currentValue)
      const matched = acpModelOpt.options?.find((item) => item.value === current)
      label = matched?.name || splitModelId(current).name
    } else if (!options.modelScope.resolvedChoice.value) {
      label = t('home.externalCli.cliDefault')
    }
    if (
      acpThoughtOpt &&
      acpThoughtOpt.currentValue !== undefined &&
      acpThoughtOpt.currentValue !== ''
    ) {
      const current = String(acpThoughtOpt.currentValue)
      const matched = acpThoughtOpt.options?.find((item) => item.value === current)
      effort = matched?.name || current
    }
    return {
      ...base,
      label,
      effort,
      scheduler: activeSchedulerName.value
    }
  })

  const slashDismissed = ref(false)
  const slashActiveIndex = ref(0)

  const slashQuery = computed<string | null>(() => {
    if (!isExternalCliActive.value || slashDismissed.value) return null
    const commands = externalCliState.value?.availableCommands ?? []
    if (commands.length === 0) return null
    const match = /^\/([^\s]*)$/.exec(options.draft.value)
    return match ? (match[1] ?? '').toLowerCase() : null
  })

  const matchedSlashCommands = computed<WorkspaceExternalCliCommand[]>(() => {
    const needle = slashQuery.value
    if (needle === null) return []
    const commands = externalCliState.value?.availableCommands ?? []
    if (!needle) return commands
    return commands.filter(
      (command) =>
        command.name.toLowerCase().includes(needle) ||
        (command.description?.toLowerCase().includes(needle) ?? false)
    )
  })

  watch(options.draft, () => {
    slashDismissed.value = false
    slashActiveIndex.value = 0
  })

  function applySlashCommand(command: WorkspaceExternalCliCommand): void {
    const cleanName = command.name.replace(/^\/+/, '')
    options.draft.value = `/${cleanName} `
    slashDismissed.value = true
    void nextTick(() => {
      options.autoGrow()
      const input = options.inputRef.value
      if (input) {
        input.focus()
        input.selectionStart = input.value.length
        input.selectionEnd = input.value.length
      }
    })
  }

  function handleComposerInputKeydown(event: KeyboardEvent): void {
    const list = matchedSlashCommands.value
    if (list.length > 0) {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        slashActiveIndex.value = (slashActiveIndex.value + 1) % list.length
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        slashActiveIndex.value = (slashActiveIndex.value - 1 + list.length) % list.length
        return
      }
      if ((event.key === 'Tab' || event.key === 'Enter') && !event.shiftKey) {
        const selected = list[slashActiveIndex.value] ?? list[0]
        if (selected) {
          event.preventDefault()
          applySlashCommand(selected)
          return
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        slashDismissed.value = true
        return
      }
    }
    options.handleKeydown(event)
  }

  const steerDeliveryMode = ref<WorkspaceQueueDeliveryMode>('steer')
  const activeSchedulerSupportsSteering = computed(() => {
    if (options.workspace.settings.value.mode !== 'agent') return false
    if (!isExternalCliActive.value) return true
    return options.workspace.externalCli.value?.supportsSteering === true
  })
  const canSteer = computed(
    () =>
      activeSchedulerSupportsSteering.value &&
      options.isStreaming.value &&
      !(options.workspace.state.value?.queueHeld ?? false)
  )
  watch([options.isStreaming, canSteer], ([live, steerAllowed]) => {
    if (live) steerDeliveryMode.value = steerAllowed ? 'steer' : 'queue'
    else if (!steerAllowed) steerDeliveryMode.value = 'queue'
  })

  return {
    activeSchedulerName,
    isExternalCliActive,
    externalCliState,
    externalCliChannelLabel,
    externalCliActiveMode,
    canHandoffToTerminal,
    handleHandoffToTerminal,
    launchExternalCliInHerdr,
    composerPill,
    slashActiveIndex,
    matchedSlashCommands,
    applySlashCommand,
    handleComposerInputKeydown,
    steerDeliveryMode,
    canSteer
  }
}
