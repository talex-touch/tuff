import type {
  IntelligenceReasoningLevel,
  ReasoningEffortSetting
} from '@talex-touch/utils/intelligence/reasoning-effort'
import type { ConversationWorkspaceMode } from '@talex-touch/utils/transport/sdk/domains/agent-workspace'
import type { ComputedRef, InjectionKey } from 'vue'
import type { ModelRef } from './model-display'
import type { ReasoningRowState } from './reasoning-effort-display'
import type {
  WorkspaceExternalCliConfigOption,
  WorkspaceExternalCliModeState,
  WorkspaceExternalCliState
} from './useAgentWorkspace'
import type { ConversationModelSelection, ModelChoice } from './useModelOptions'
import { normalizeReasoningEffortSetting } from '@talex-touch/utils/intelligence/reasoning-effort'
import { computed, inject, provide, shallowRef } from 'vue'
import {
  cliProviderIdForProfile,
  isExternalCliProfile
} from '~/views/base/home/workspace/scheduler'
import { toModelRef } from './conversation-settings'
import { sameModelRef } from './model-display'
import { resolveReasoningRow } from './reasoning-effort-display'
import {
  filterChoicesForScheduler,
  isModelCompatibleWithScheduler,
  useModelOptions
} from './useModelOptions'
import { useReasoningEffort } from './useReasoningEffort'

/**
 * Reactive scheduler and live external-CLI state bound to a `HomeModelScope`.
 *
 * When the active scheduler is `default-pi` (Tuff Coordinator) or chat mode, the scope exposes the
 * full multi-provider model catalog. When the active scheduler is an external CLI
 * (`profile:cli:<kind>`), the scope strictly isolates models to `<kind>-cli` and surfaces any live
 * ACP `configOptions` / `modes` reported by the active session.
 */
export interface HomeModelSchedulerContext {
  mode: () => ConversationWorkspaceMode
  profileId: () => string | undefined
  /** Short human-readable label for the active external CLI (e.g. `OMP`, `Codex`, `Claude`). */
  schedulerName?: () => string
  /** Live external CLI session metadata from Main. */
  externalCli?: () => WorkspaceExternalCliState | null
  /** Config id currently being written to the live external CLI session, if any. */
  externalCliSaving?: () => string | null
  /** Updates a live ACP configOption on the active external CLI session. */
  setExternalCliConfigOption?: (
    configId: string,
    value: string | boolean
  ) => Promise<WorkspaceExternalCliState | null>
  /** Updates the live ACP session mode on the active external CLI session. */
  setExternalCliMode?: (modeId: string) => Promise<WorkspaceExternalCliState | null>
}

/**
 * Whose model and reasoning choice the Home pills read and write.
 *
 * Two owners exist. A blank `/home` has no conversation yet, so its pick is the global default in
 * `appSetting.conversation` — the value every new conversation starts from. A conversation Main
 * already holds keeps its own selection in its workspace settings; picking a model there must reach
 * that conversation only, never rewrite the default another conversation would inherit (A5).
 *
 * The loaded catalog stays global, while the choices exposed through this scope are strictly
 * isolated to the active scheduler so cross-CLI models can never leak.
 */
export interface HomeModelScope {
  /** `session` while the pills edit one conversation's own settings. */
  owner: ComputedRef<'global' | 'session'>
  /** Scheduler-scoped model choices: full catalog for `default-pi`, single CLI provider otherwise. */
  choices: ComputedRef<ModelChoice[]>
  /** Whether an external CLI scheduler (`profile:cli:<kind>`) is currently active. */
  isExternalCli: ComputedRef<boolean>
  /** Exclusive provider id for the active external CLI (e.g. `omp-cli`), or `null`. */
  externalCliProviderId: ComputedRef<string | null>
  /** Short display name for the active external CLI scheduler. */
  externalCliName: ComputedRef<string>
  /** Live external CLI session metadata when active, or `null`. */
  externalCli: ComputedRef<WorkspaceExternalCliState | null>
  /** Authoritative ACP `configOptions` exposed by a live external CLI session. */
  acpConfigOptions: ComputedRef<WorkspaceExternalCliConfigOption[]>
  /** Live ACP `modes` state exposed by the active external CLI session. */
  acpModes: ComputedRef<WorkspaceExternalCliModeState | undefined>
  /** Which ACP config option (or `'mode'`) is currently being persisted. */
  acpSaving: ComputedRef<string | null>
  setAcpConfigOption: (configId: string, value: string | boolean) => Promise<void>
  setAcpMode: (modeId: string) => Promise<void>
  /** Binds or replaces the reactive scheduler/external-CLI context for this scope. */
  bindSchedulerContext: (context: HomeModelSchedulerContext | null) => void
  /** The selection resolved against the scoped loaded choices; undefined is auto / CLI default. */
  resolvedChoice: ComputedRef<ModelChoice | undefined>
  routing: ComputedRef<ConversationModelSelection>
  isSelected: (choice: ModelRef) => boolean
  select: (choice: ModelChoice | ModelRef | null) => void
  effortSetting: ComputedRef<ReasoningEffortSetting>
  effortRow: ComputedRef<ReasoningRowState>
  pillLevel: ComputedRef<IntelligenceReasoningLevel | null>
  selectEffort: (value: ReasoningEffortSetting) => void
}

/** What a conversation's own settings say about routing; undefined fields mean auto. */
export interface SessionModelSettings {
  providerId?: string
  model?: string
  reasoningEffort?: ReasoningEffortSetting
}

export interface SessionModelScopeOptions {
  /** The active conversation's settings, or undefined while the global default is in charge. */
  settings: () => SessionModelSettings | undefined
  /** Writes a patch to the active conversation through Main. */
  configure: (patch: SessionModelSettings) => void
  /** Optional reactive scheduler & external CLI state; can also be attached via `bindSchedulerContext`. */
  scheduler?: HomeModelSchedulerContext
}

const HOME_MODEL_SCOPE: InjectionKey<HomeModelScope> = Symbol('HomeModelScope')

function createGlobalScope(): HomeModelScope {
  const models = useModelOptions()
  const effort = useReasoningEffort()
  return {
    owner: computed(() => 'global'),
    choices: models.choices,
    isExternalCli: computed(() => false),
    externalCliProviderId: computed(() => null),
    externalCliName: computed(() => ''),
    externalCli: computed(() => null),
    acpConfigOptions: computed(() => []),
    acpModes: computed(() => undefined),
    acpSaving: computed(() => null),
    setAcpConfigOption: async () => {},
    setAcpMode: async () => {},
    bindSchedulerContext: () => {},
    resolvedChoice: models.resolvedChoice,
    routing: models.routing,
    isSelected: models.isSelected,
    select: models.select,
    effortSetting: effort.setting,
    effortRow: effort.row,
    pillLevel: effort.pillLevel,
    selectEffort: effort.select
  }
}

/**
 * The scope HomePage provides: the active conversation's own settings when Main holds one, the
 * global default otherwise. Session reads resolve against the scheduler-scoped loaded choices, so
 * an unavailable or cross-CLI model reads as auto / CLI default here exactly as it would at send
 * time — while an unrelated stored value is never forwarded across CLIs.
 */
export function provideHomeModelScope(options: SessionModelScopeOptions): HomeModelScope {
  const global = createGlobalScope()
  const models = useModelOptions()
  const { choices: allChoices, loaded } = models

  const schedulerCtx = shallowRef<HomeModelSchedulerContext | null>(options.scheduler ?? null)

  const activeMode = computed<ConversationWorkspaceMode>(
    () => schedulerCtx.value?.mode() ?? 'agent'
  )
  const activeProfileId = computed<string | undefined>(() => schedulerCtx.value?.profileId())

  const isExternalCli = computed(
    () => activeMode.value === 'agent' && isExternalCliProfile(activeProfileId.value)
  )
  const externalCliProviderId = computed<string | null>(() =>
    activeMode.value === 'agent' ? cliProviderIdForProfile(activeProfileId.value) : null
  )
  const externalCliName = computed(() =>
    isExternalCli.value ? (schedulerCtx.value?.schedulerName?.() ?? '') : ''
  )
  const externalCli = computed<WorkspaceExternalCliState | null>(() =>
    isExternalCli.value ? (schedulerCtx.value?.externalCli?.() ?? null) : null
  )
  const acpConfigOptions = computed<WorkspaceExternalCliConfigOption[]>(() =>
    isExternalCli.value ? (externalCli.value?.configOptions ?? []) : []
  )
  const acpModes = computed<WorkspaceExternalCliModeState | undefined>(() =>
    isExternalCli.value ? externalCli.value?.modes : undefined
  )
  const acpSaving = computed<string | null>(() =>
    isExternalCli.value ? (schedulerCtx.value?.externalCliSaving?.() ?? null) : null
  )

  const scopedChoices = computed<ModelChoice[]>(() =>
    filterChoicesForScheduler(allChoices.value, activeMode.value, activeProfileId.value)
  )

  const session = computed(() => options.settings())
  const owner = computed<'global' | 'session'>(() => (session.value ? 'session' : 'global'))

  const sessionRef = computed<ModelRef | null>(() => {
    const settings = session.value
    return settings?.providerId && settings.model
      ? { providerId: settings.providerId, model: settings.model }
      : null
  })

  const effectivePinnedRef = computed<ModelRef | null>(() => {
    const raw = session.value ? sessionRef.value : models.persistedSelection.value
    if (!raw) return null
    return isModelCompatibleWithScheduler(raw, activeMode.value, activeProfileId.value) ? raw : null
  })

  const resolvedChoice = computed<ModelChoice | undefined>(() => {
    const pinned = effectivePinnedRef.value
    if (!loaded.value || !pinned) return undefined
    return scopedChoices.value.find((choice) => sameModelRef(choice, pinned))
  })

  const routing = computed<ConversationModelSelection>(() => {
    const choice = resolvedChoice.value
    return choice ? toModelRef(choice) : {}
  })

  const effortSetting = computed<ReasoningEffortSetting>(() =>
    session.value
      ? normalizeReasoningEffortSetting(session.value.reasoningEffort)
      : global.effortSetting.value
  )

  const effortRow = computed<ReasoningRowState>(() =>
    session.value
      ? resolveReasoningRow(effortSetting.value, resolvedChoice.value)
      : resolveReasoningRow(effortSetting.value, resolvedChoice.value)
  )

  const scope: HomeModelScope = {
    owner,
    choices: scopedChoices,
    isExternalCli,
    externalCliProviderId,
    externalCliName,
    externalCli,
    acpConfigOptions,
    acpModes,
    acpSaving,
    setAcpConfigOption: async (configId, value) => {
      await schedulerCtx.value?.setExternalCliConfigOption?.(configId, value)
    },
    setAcpMode: async (modeId) => {
      await schedulerCtx.value?.setExternalCliMode?.(modeId)
    },
    bindSchedulerContext: (context) => {
      schedulerCtx.value = context
    },
    resolvedChoice,
    routing,
    isSelected: (choice) => {
      const pinned = effectivePinnedRef.value
      return pinned !== null && sameModelRef(pinned, choice)
    },
    select: (choice) => {
      if (
        choice &&
        !isModelCompatibleWithScheduler(choice, activeMode.value, activeProfileId.value)
      ) {
        return
      }
      if (!session.value) {
        global.select(choice)
        return
      }
      const next = choice ? toModelRef(choice) : null
      options.configure({ providerId: next?.providerId, model: next?.model })
    },
    effortSetting,
    effortRow,
    pillLevel: computed(() => effortRow.value.pillLevel),
    selectEffort: (value) => {
      if (!session.value) {
        global.selectEffort(value)
        return
      }
      options.configure({ reasoningEffort: normalizeReasoningEffortSetting(value) })
    }
  }
  provide(HOME_MODEL_SCOPE, scope)
  return scope
}

/** The scope provided by HomePage, or the global default for any other host of the menu. */
export function useHomeModelScope(): HomeModelScope {
  return inject(HOME_MODEL_SCOPE, null) ?? createGlobalScope()
}
