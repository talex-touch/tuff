<!--
  SettingA2aHost Component

  Tuff as a local-first A2A (Agent2Agent) host for external personal agents such as OpenClaw or
  Tuffer. Sits alongside SettingMcpHost on the MCP/interop page, following the same card frame and
  security contract (`a2a-protocol-contracts.md`): off by default, loopback-only, Bearer token kept
  in Tuff's local encrypted store and masked until explicitly revealed, and every task routed
  through Tuff's shared confirmation gate.
-->
<script lang="ts" name="SettingA2aHost" setup>
import type { A2aHostSdk, A2aHostState } from '@talex-touch/utils/transport/sdk/domains/a2a-host'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxInput } from '@talex-touch/tuffex/input'
import { TxRowSkeleton, useDeferredLoading } from '@talex-touch/tuffex/skeleton'
import { TxSwitch } from '@talex-touch/tuffex/switch'
import { useA2aHostSdk } from '@talex-touch/utils/renderer'
import { A2aHostFailureCode } from '@talex-touch/utils/transport/sdk/domains/a2a-host'
import { computed, onMounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import SettingChip from '~/components/settings/SettingChip.vue'
import SettingRow from '~/components/settings/SettingRow.vue'
import { describeFailure, failureMessage } from '~/utils/failure-text'
import { createRendererLogger } from '~/utils/renderer-log'

const FAILURE_KEYS: Record<string, string> = {
  [A2aHostFailureCode.SecureStoreUnavailable]: 'secureStoreUnavailable',
  [A2aHostFailureCode.TokenNotStored]: 'tokenNotStored',
  [A2aHostFailureCode.SettingsNotSaved]: 'settingsNotSaved',
  [A2aHostFailureCode.UnknownSkill]: 'unknownSkill',
  [A2aHostFailureCode.PortInUse]: 'portInUse',
  [A2aHostFailureCode.PortNotPermitted]: 'portNotPermitted',
  [A2aHostFailureCode.ListenFailed]: 'listenFailed'
}

const UNSAVED_SUFFIX = `\n${A2aHostFailureCode.SettingsNotSaved}`

const { t } = useI18n()
const a2aHostLog = createRendererLogger('SettingA2aHost')
const headingId = useId()

let cachedSdk: A2aHostSdk | null = null

function getA2aHostSdk(): A2aHostSdk {
  if (!cachedSdk) {
    if (typeof useA2aHostSdk !== 'function') {
      throw new Error('A2A host SDK is unavailable')
    }
    cachedSdk = useA2aHostSdk()
  }
  return cachedSdk
}

const a2aHost = ref<A2aHostState | null>(null)
const hostBusy = ref(false)
const hostTokenRevealed = ref(false)
const hostPortDraft = ref('')
/**
 * A state read that failed is distinct from a host that is switched off.
 * Keeping this flag prevents the section from showing "Off" when main could not be reached.
 */
const hostLoadFailed = ref(false)

/**
 * Only the initial read renders a skeleton; retries after a failure keep the failure row visible
 * rather than swapping back to placeholders.
 */
const hostLoaded = ref(false)
const showSkeleton = useDeferredLoading(() => !hostLoaded.value)

const hostRunning = computed(() => a2aHost.value?.running === true)
const hostReady = computed(() => !hostLoadFailed.value && a2aHost.value?.enabled === true)
const enabledHostSkillCount = computed(
  () => (a2aHost.value?.skills ?? []).filter((skill) => skill.enabled).length
)
const hostSkills = computed(() => (a2aHost.value?.enabled ? (a2aHost.value.skills ?? []) : []))

function extractFailureKey(failure: string): string | undefined {
  const code = failure.trim().split(':', 1)[0] ?? ''
  return Object.hasOwn(FAILURE_KEYS, code) ? FAILURE_KEYS[code] : undefined
}

function isA2aHostFailureCode(failure: string): boolean {
  const reason = failure.endsWith(UNSAVED_SUFFIX)
    ? failure.slice(0, -UNSAVED_SUFFIX.length)
    : failure
  return extractFailureKey(reason) !== undefined
}

function describeA2aHostFailure(failure: string): string {
  const unsaved = failure.endsWith(UNSAVED_SUFFIX)
  const reason = (unsaved ? failure.slice(0, -UNSAVED_SUFFIX.length) : failure).trim()
  const key = extractFailureKey(reason)
  let words: string
  if (key === 'listenFailed') {
    const detail = reason.slice(A2aHostFailureCode.ListenFailed.length).replace(/^:\s*/, '').trim()
    words = detail || t('settings.skillsMcp.a2aHost.failures.listenFailed')
  } else {
    words = key ? t(`settings.skillsMcp.a2aHost.failures.${key}`) : reason
  }
  return unsaved ? t('settings.skillsMcp.a2aHost.failures.startNotSaved', { reason: words }) : words
}

const hostStatusDescription = computed(() => {
  const state = a2aHost.value
  if (!state) return t('settings.skillsMcp.a2aHost.loading')
  if (state.lastError) {
    return t('settings.skillsMcp.a2aHost.errorDesc', {
      reason: describeA2aHostFailure(state.lastError)
    })
  }
  if (!state.enabled) return t('settings.skillsMcp.a2aHost.enableDesc')
  if (!state.running) return t('settings.skillsMcp.a2aHost.startingDesc')
  return t('settings.skillsMcp.a2aHost.runningDesc', { count: enabledHostSkillCount.value })
})

/** Bearer token stays masked as fixed-cap bullets until the user explicitly clicks Reveal. */
const hostTokenDisplay = computed(() => {
  const token = a2aHost.value?.token ?? ''
  return token ? '•'.repeat(Math.min(token.length, 32)) : '—'
})

function resolveAgentCardUrl(agentCardUrl: string | null, endpoint: string | null): string | null {
  if (agentCardUrl) return agentCardUrl
  if (!endpoint) return null
  try {
    return `${new URL(endpoint).origin}/.well-known/agent-card.json`
  } catch {
    return null
  }
}

/**
 * Standard OpenClaw / Tuffer A2A client snippet JSON combining the Agent Card discovery URL,
 * JSON-RPC / SSE endpoint, and Bearer authentication header.
 */
function buildClientConfig(
  agentCardUrl: string | null,
  endpoint: string | null,
  token: string
): string {
  if (!endpoint || !token) return ''
  const resolvedCardUrl = resolveAgentCardUrl(agentCardUrl, endpoint)
  return JSON.stringify(
    {
      a2aAgents: {
        tuff: {
          protocol: 'a2a',
          ...(resolvedCardUrl ? { agentCardUrl: resolvedCardUrl } : {}),
          url: endpoint,
          authentication: {
            scheme: 'Bearer',
            token
          },
          headers: {
            Authorization: `Bearer ${token}`
          }
        }
      }
    },
    null,
    2
  )
}

/** Real JSON snippet copied to clipboard so external agents can authenticate immediately. */
const hostClientConfig = computed(() => {
  const state = a2aHost.value
  return buildClientConfig(state?.agentCardUrl ?? null, state?.endpoint ?? null, state?.token ?? '')
})

/** Screen preview keeps the Bearer credential masked unless Reveal is toggled on. */
const hostClientConfigDisplay = computed(() => {
  const state = a2aHost.value
  const token = state?.token ?? ''
  return buildClientConfig(
    state?.agentCardUrl ?? null,
    state?.endpoint ?? null,
    hostTokenRevealed.value ? token : hostTokenDisplay.value
  )
})

function hostRiskTone(risk: 'read' | 'write' | 'execute'): 'neutral' | 'warning' | 'danger' {
  if (risk === 'write') return 'warning'
  if (risk === 'execute') return 'danger'
  return 'neutral'
}

async function loadA2aHost(): Promise<void> {
  try {
    a2aHost.value = await getA2aHostSdk().getState()
    hostLoadFailed.value = false
  } catch (error) {
    hostLoadFailed.value = true
    a2aHostLog.error('Failed to load the local A2A host state', error)
  } finally {
    hostLoaded.value = true
  }
}

async function runHostCommand(
  command: (sdk: A2aHostSdk) => Promise<A2aHostState>,
  failureKey: string
): Promise<void> {
  if (hostBusy.value) return
  hostBusy.value = true
  try {
    a2aHost.value = await command(getA2aHostSdk())
  } catch (error) {
    a2aHostLog.error('Local A2A host command failed', error)
    const failure = failureMessage(error)
    toast.error(t(failureKey), {
      description: isA2aHostFailureCode(failure)
        ? describeA2aHostFailure(failure)
        : describeFailure(error, t, '') || undefined
    })
  } finally {
    hostBusy.value = false
  }
}

function toggleA2aHost(enabled: boolean): void {
  void runHostCommand((sdk) => sdk.setEnabled(enabled), 'settings.skillsMcp.a2aHost.toggleFailed')
}

function setHostSkill(skillId: string, enabled: boolean): void {
  void runHostCommand(
    (sdk) => sdk.setSkillEnabled(skillId, enabled),
    'settings.skillsMcp.a2aHost.skillFailed'
  )
}

function rotateHostToken(): void {
  // Always re-arm the mask when rotating so the newly minted credential is never exposed unasked.
  hostTokenRevealed.value = false
  void runHostCommand((sdk) => sdk.rotateToken(), 'settings.skillsMcp.a2aHost.rotateFailed')
}

function applyHostPort(): void {
  const port = Number(hostPortDraft.value)
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    toast.error(t('settings.skillsMcp.a2aHost.portInvalid'))
    hostPortDraft.value = String(a2aHost.value?.port ?? '')
    return
  }
  void runHostCommand((sdk) => sdk.setPort(port), 'settings.skillsMcp.a2aHost.portFailed')
}

async function copyHostValue(value: string, successKey: string): Promise<void> {
  if (!value) return
  try {
    await navigator.clipboard.writeText(value)
    toast.success(t(successKey))
  } catch (error) {
    a2aHostLog.error('Clipboard write failed', error)
    toast.error(t('settings.skillsMcp.a2aHost.copyFailed'))
  }
}

watch(
  () => a2aHost.value?.port,
  (port) => {
    if (typeof port === 'number') hostPortDraft.value = String(port)
  },
  { immediate: true }
)

onMounted(() => {
  void loadA2aHost()
})
</script>

<template>
  <section class="SettingA2aHost" :aria-labelledby="headingId" data-testid="a2a-host">
    <header class="SettingA2aHost-Head">
      <div class="SettingA2aHost-Title">
        <h2 :id="headingId">{{ t('settings.skillsMcp.a2aHost.label') }}</h2>
        <SettingChip tone="info">{{ t('settings.platformTags.beta') }}</SettingChip>
      </div>
      <p>{{ t('settings.mcpPage.a2aHostDesc') }}</p>
    </header>

    <div v-if="showSkeleton" class="SettingA2aHost-Card" aria-hidden="true">
      <TxRowSkeleton :rows="1" description trailing />
    </div>

    <div v-else class="SettingA2aHost-Card">
      <SettingRow
        v-if="hostLoadFailed"
        :title="t('settings.skillsMcp.a2aHost.loadFailed')"
        :description="t('settings.skillsMcp.a2aHost.loadFailedDesc')"
      >
        <template #trailing>
          <TxButton variant="secondary" size="sm" @click="loadA2aHost">
            {{ t('settings.skillsMcp.retry') }}
          </TxButton>
        </template>
      </SettingRow>

      <SettingRow
        v-else
        :title="t('settings.skillsMcp.a2aHost.enableTitle')"
        :description="hostStatusDescription"
      >
        <template #trailing>
          <SettingChip :tone="hostRunning ? 'success' : 'neutral'">
            {{
              hostRunning
                ? t('settings.skillsMcp.a2aHost.running')
                : t('settings.skillsMcp.a2aHost.stopped')
            }}
          </SettingChip>
          <TxSwitch
            :model-value="a2aHost?.enabled ?? false"
            :disabled="hostBusy"
            @update:model-value="(value) => toggleA2aHost(Boolean(value))"
          />
        </template>
      </SettingRow>

      <SettingRow
        v-if="hostReady"
        :title="t('settings.skillsMcp.a2aHost.agentCardTitle')"
        :description="t('settings.skillsMcp.a2aHost.agentCardDesc')"
      >
        <template #trailing>
          <code class="SettingA2aHost-Code">{{ a2aHost?.agentCardUrl ?? '—' }}</code>
          <TxButton
            variant="secondary"
            size="sm"
            :disabled="!a2aHost?.agentCardUrl"
            @click="
              copyHostValue(
                a2aHost?.agentCardUrl ?? '',
                'settings.skillsMcp.a2aHost.agentCardCopied'
              )
            "
          >
            {{ t('settings.skillsMcp.a2aHost.copy') }}
          </TxButton>
        </template>
      </SettingRow>

      <SettingRow
        v-if="hostReady"
        :title="t('settings.skillsMcp.a2aHost.endpointTitle')"
        :description="t('settings.skillsMcp.a2aHost.endpointDesc')"
      >
        <template #trailing>
          <code class="SettingA2aHost-Code">{{ a2aHost?.endpoint ?? '—' }}</code>
          <TxButton
            variant="secondary"
            size="sm"
            :disabled="!a2aHost?.endpoint"
            @click="
              copyHostValue(a2aHost?.endpoint ?? '', 'settings.skillsMcp.a2aHost.endpointCopied')
            "
          >
            {{ t('settings.skillsMcp.a2aHost.copy') }}
          </TxButton>
        </template>
      </SettingRow>

      <SettingRow
        v-if="hostReady"
        :title="t('settings.skillsMcp.a2aHost.portTitle')"
        :description="t('settings.skillsMcp.a2aHost.portDesc')"
      >
        <template #trailing>
          <TxInput
            v-model="hostPortDraft"
            class="SettingA2aHost-Port"
            @keyup.enter="applyHostPort"
          />
          <TxButton size="sm" :loading="hostBusy" @click="applyHostPort">
            {{ t('settings.skillsMcp.a2aHost.apply') }}
          </TxButton>
        </template>
      </SettingRow>

      <SettingRow
        v-if="hostReady"
        :title="t('settings.skillsMcp.a2aHost.tokenTitle')"
        :description="t('settings.skillsMcp.a2aHost.tokenDesc')"
      >
        <template #trailing>
          <code class="SettingA2aHost-Code">
            {{ hostTokenRevealed ? a2aHost?.token : hostTokenDisplay }}
          </code>
          <TxButton variant="secondary" size="sm" @click="hostTokenRevealed = !hostTokenRevealed">
            {{
              hostTokenRevealed
                ? t('settings.skillsMcp.a2aHost.hide')
                : t('settings.skillsMcp.a2aHost.reveal')
            }}
          </TxButton>
          <TxButton
            variant="secondary"
            size="sm"
            :disabled="!a2aHost?.token"
            @click="copyHostValue(a2aHost?.token ?? '', 'settings.skillsMcp.a2aHost.tokenCopied')"
          >
            {{ t('settings.skillsMcp.a2aHost.copy') }}
          </TxButton>
          <TxButton variant="secondary" size="sm" :loading="hostBusy" @click="rotateHostToken">
            {{ t('settings.skillsMcp.a2aHost.rotate') }}
          </TxButton>
        </template>
      </SettingRow>

      <SettingRow
        v-for="skill in hostSkills"
        :key="skill.id"
        :title="skill.id"
        :description="skill.description"
      >
        <template #trailing>
          <SettingChip :tone="hostRiskTone(skill.risk)">
            {{ t(`settings.skillsMcp.a2aHost.risk.${skill.risk}`) }}
          </SettingChip>
          <TxSwitch
            :model-value="skill.enabled"
            :disabled="hostBusy"
            @update:model-value="(value) => setHostSkill(skill.id, Boolean(value))"
          />
        </template>
      </SettingRow>

      <div v-if="hostReady && hostClientConfig" class="SettingA2aHost-Config">
        <div class="SettingA2aHost-ConfigHead">
          <div class="SettingA2aHost-ConfigText">
            <h3>{{ t('settings.skillsMcp.a2aHost.configTitle') }}</h3>
            <p>{{ t('settings.skillsMcp.a2aHost.configDesc') }}</p>
          </div>
          <TxButton
            variant="secondary"
            size="sm"
            @click="copyHostValue(hostClientConfig, 'settings.skillsMcp.a2aHost.configCopied')"
          >
            {{ t('settings.skillsMcp.a2aHost.copy') }}
          </TxButton>
        </div>
        <pre class="SettingA2aHost-Snippet">{{ hostClientConfigDisplay }}</pre>
      </div>
    </div>
  </section>
</template>

<style lang="scss" scoped>
.SettingA2aHost {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: var(--shell-space-3);
  margin-top: var(--shell-space-4);
}

.SettingA2aHost-Head {
  display: flex;
  flex-direction: column;
  gap: var(--shell-space-1);
}

.SettingA2aHost-Title {
  display: flex;
  align-items: center;
  gap: var(--shell-space-2);
}

.SettingA2aHost-Title h2 {
  margin: 0;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-lg);
  font-weight: 600;
  text-wrap: balance;
}

.SettingA2aHost-Head p {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  line-height: 1.5;
  text-wrap: pretty;
}

.SettingA2aHost-Card {
  overflow: hidden;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-bg);
  --tx-skeleton-base-color: var(--shell-surface-2);
  --tx-skeleton-row-separator-color: var(--shell-border);

  > * + * {
    border-top: 1px solid var(--shell-border);
  }
}

.SettingA2aHost-Config {
  padding: 12px 16px;
}

.SettingA2aHost-ConfigHead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

.SettingA2aHost-ConfigText {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;

  h3 {
    margin: 0;
    color: var(--shell-text-primary);
    font-size: 13.5px;
    font-weight: 500;
  }

  p {
    margin: 0;
    color: var(--shell-text-secondary);
    font-size: var(--shell-fs-sm);
    line-height: 1.5;
    text-wrap: pretty;
  }
}

.SettingA2aHost-Code {
  max-width: 320px;
  overflow-x: auto;
  padding: 3px 8px;
  border-radius: var(--shell-radius-sm);
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-family: var(--shell-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: var(--shell-fs-sm);
  white-space: nowrap;
}

.SettingA2aHost-Port {
  width: 104px;
}

.SettingA2aHost-Snippet {
  max-height: 260px;
  margin: 10px 0;
  padding: 10px 12px;
  overflow: auto;
  border: 1px solid var(--shell-border);
  border-radius: var(--shell-radius-md);
  background: var(--shell-bg);
  color: var(--shell-text-secondary);
  font-family: var(--shell-font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  font-size: var(--shell-fs-sm);
  line-height: 1.5;
  white-space: pre;
}
</style>
