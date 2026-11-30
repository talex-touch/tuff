// @vitest-environment jsdom
/**
 * The scheduler row inside the model menu: the coordinator and the enabled CLI profiles as chips,
 * the current one pressed, locked ones refused, profile switches behind the gear. TxFilterChips,
 * TxSwitch and TxSkeleton are the real ones.
 */
import type { AiAgentProfile } from '@talex-touch/utils/types/ai-orchestrator'
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import HomeSchedulerRow from './HomeSchedulerRow.vue'
import {
  canLaunchProfileInHerdr,
  cliProviderIdForProfile,
  formatChannelProtocolLabel,
  herdrLaunchKindForProfile,
  HOME_EXTERNAL_CLI_ACTIONS_KEY,
  isExternalCliProfile,
  schedulerShortName,
  selectedSchedulerName
} from './scheduler'

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

function profile(id: string, name: string, enabled = true): AiAgentProfile {
  return {
    id,
    name,
    enabled,
    runtimeProvider: 'pi-core',
    allowedToolIds: [],
    permissionPolicy: { mode: 'manual' }
  } as unknown as AiAgentProfile
}

const COORDINATOR = profile('tuff-pi', 'Tuff Pi Coordinator')
const CODEX = profile('cli-codex', 'Codex CLI')
const OFF = profile('cli-omp', 'OMP', false)
const PROFILES = [COORDINATOR, CODEX, OFF]

function mountRow(props: Record<string, unknown> = {}) {
  return mount(HomeSchedulerRow, {
    props: {
      mode: 'agent',
      profileId: 'tuff-pi',
      profiles: PROFILES,
      profilesLoading: false,
      profilesError: false,
      profileSaving: null,
      branchOnChange: false,
      locked: false,
      ...props
    },
    attachTo: document.body
  })
}

function chipButtons(wrapper: ReturnType<typeof mountRow>) {
  return wrapper.findAll('.HomeSchedulerRow-Chips button')
}

describe('scheduler naming', () => {
  it('drops the role word and falls back before profiles load', () => {
    expect(schedulerShortName('Tuff Pi Coordinator')).toBe('Tuff Pi')
    expect(schedulerShortName('Coordinator')).toBe('Coordinator')
    expect(selectedSchedulerName('agent', undefined, PROFILES, 'fb')).toBe('Tuff Pi')
    expect(selectedSchedulerName('agent', 'cli-codex', PROFILES, 'fb')).toBe('Codex CLI')
    expect(selectedSchedulerName('chat', 'cli-codex', PROFILES, 'fb')).toBe('Tuff Pi')
    expect(selectedSchedulerName('agent', undefined, [], 'fb')).toBe('fb')
  })
})

describe('HomeSchedulerRow', () => {
  it('lists the coordinator and the enabled CLI profiles, and reads profiles on mount', () => {
    const wrapper = mountRow()
    expect(chipButtons(wrapper).map((chip) => chip.text())).toEqual(['Tuff Pi', 'Codex CLI'])
    expect(wrapper.emitted('load-profiles')).toHaveLength(1)
    wrapper.unmount()
  })

  it('picks another scheduler, and ignores the one already running', async () => {
    const wrapper = mountRow()
    await chipButtons(wrapper)[0]!.trigger('click')
    expect(wrapper.emitted('select-agent')).toBeUndefined()
    await chipButtons(wrapper)[1]!.trigger('click')
    expect(wrapper.emitted('select-agent')).toEqual([['cli-codex']])
    wrapper.unmount()
  })

  it('refuses other schedulers while Main is mid-turn and says why', async () => {
    const wrapper = mountRow({ locked: true, branchOnChange: true })
    await chipButtons(wrapper)[1]!.trigger('click')
    expect(wrapper.emitted('select-agent')).toBeUndefined()
    expect(wrapper.get('.HomeSchedulerRow-Note').text()).toBe('home.workspace.mode.branchLocked')
    wrapper.unmount()
  })

  it('keeps the profile switches behind the gear', async () => {
    const wrapper = mountRow()
    expect(wrapper.find('.HomeSchedulerRow-Manage').exists()).toBe(false)
    await wrapper.get('.HomeSchedulerRow-Gear').trigger('click')
    expect(wrapper.findAll('.HomeSchedulerRow-ManageRow')).toHaveLength(3)
    wrapper.unmount()
  })

  it('exposes external CLI scheduler helpers and never enables Herdr launch for antigravity', () => {
    expect(isExternalCliProfile('default-pi')).toBe(false)
    expect(isExternalCliProfile('profile:cli:omp')).toBe(true)
    expect(cliProviderIdForProfile('default-pi')).toBeNull()
    expect(cliProviderIdForProfile('profile:cli:omp')).toBe('omp-cli')
    expect(cliProviderIdForProfile('profile:cli:codex')).toBe('codex-cli')
    expect(cliProviderIdForProfile('profile:cli:claude')).toBe('claude-cli')
    expect(herdrLaunchKindForProfile('profile:cli:codex')).toBe('codex')
    expect(canLaunchProfileInHerdr('profile:cli:omp')).toBe(true)
    expect(canLaunchProfileInHerdr('profile:cli:antigravity')).toBe(false)
    expect(formatChannelProtocolLabel('acp')).toBe('ACP')
    expect(formatChannelProtocolLabel('claude-stream-json')).toBe('Stream JSON')
    expect(formatChannelProtocolLabel('codex-app-server')).toBe('App Server')
    expect(formatChannelProtocolLabel('herdr-pty')).toBe('Herdr PTY')
  })

  it('launches an enabled external CLI directly into Herdr terminal from both inline button and manage list', async () => {
    const launchTerminal = vi.fn(async () => {})
    const profiles = [
      profile('default-pi', 'Tuff Pi Coordinator', true),
      profile('profile:cli:codex', 'Codex CLI', true),
      profile('profile:cli:omp', 'OMP CLI', true),
      profile('profile:cli:claude', 'Claude CLI', false)
    ]

    const wrapper = mount(HomeSchedulerRow, {
      props: {
        mode: 'agent',
        profileId: 'profile:cli:codex',
        profiles,
        profilesLoading: false,
        profilesError: false,
        profileSaving: null,
        branchOnChange: false,
        locked: false
      },
      global: {
        provide: {
          [HOME_EXTERNAL_CLI_ACTIONS_KEY as symbol]: {
            launchingProfileId: ref<string | null>(null),
            launchTerminal
          }
        }
      },
      attachTo: document.body
    })

    // Inline quick-launch button appears for active external CLI.
    const inlineBtn = wrapper.get('[data-testid="scheduler-launch-terminal"]')
    await inlineBtn.trigger('click')
    expect(wrapper.emitted('launch-terminal')).toEqual([['profile:cli:codex']])
    expect(launchTerminal).toHaveBeenCalledWith('profile:cli:codex')

    // Inside Manage Agents, enabled external CLIs get a terminal launch button; disabled ones & default-pi do not.
    await wrapper.get('.HomeSchedulerRow-Gear').trigger('click')
    expect(wrapper.find('[data-launch-profile-id="default-pi"]').exists()).toBe(false)
    expect(wrapper.find('[data-launch-profile-id="profile:cli:claude"]').exists()).toBe(false)
    await wrapper.get('[data-launch-profile-id="profile:cli:omp"]').trigger('click')
    expect(wrapper.emitted('launch-terminal')).toEqual([['profile:cli:codex'], ['profile:cli:omp']])
    expect(launchTerminal).toHaveBeenCalledWith('profile:cli:omp')

    wrapper.unmount()
  })
})
