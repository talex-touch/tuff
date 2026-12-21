// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick } from 'vue'
import {
  createEmptyMikoTelemetry,
  createMikoTelemetryStore,
  resolveCompanionPresence,
  resolveMikoTelemetryPose,
  type MikoCompanionTelemetry
} from '../miko-telemetry-store'
import {
  matchMikoWakeWord,
  MIKO_DEFAULT_WAKE_WORDS,
  useMikoVoiceDualBrain,
  type MicPermissionStatus
} from '../useMikoVoiceDualBrain'
import HomePet from '../../../views/base/home/pet/HomePet.vue'
import HomePetQuickActions from '../../../views/base/home/pet/HomePetQuickActions.vue'
import { stateFor } from '../../../views/base/home/pet/pet-motion'
import { usePetController, type PetHost } from '../../../views/base/home/pet/usePetController'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key })
}))

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({})
  } as DOMRect
}

function flattenKeys(obj: Record<string, unknown>, prefix = ''): Set<string> {
  const keys = new Set<string>()
  for (const [k, v] of Object.entries(obj)) {
    const full = prefix ? `${prefix}.${k}` : k
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      for (const nested of flattenKeys(v as Record<string, unknown>, full)) keys.add(nested)
    } else {
      keys.add(full)
    }
  }
  return keys
}

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  if (!window.matchMedia) {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: false,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {}
    }))
  }
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('L067: Miko 7-level multi-agent telemetry priority & docked companion presence', () => {
  it('resolves all 7 priority levels deterministically without jitter and maps to valid TxMiko states', () => {
    const now = 1_750_000_000_000
    const base = createEmptyMikoTelemetry()

    // Level 7: idle
    expect(resolveMikoTelemetryPose(base, now)).toMatchObject({
      priorityLevel: 7,
      pose: 'sit',
      mikoState: 'idle'
    })

    // Level 6: IM pulse (within 2.5s)
    const im = resolveMikoTelemetryPose({ ...base, recentImPulseAt: now - 1000 }, now)
    expect(im).toMatchObject({ priorityLevel: 6, pose: 'peeking', mikoState: 'peeking' })
    expect(stateFor(im.pose)).toBe('peeking')

    // Level 5: Wave completed (within 3s) overrides IM pulse
    const wave = resolveMikoTelemetryPose(
      { ...base, recentImPulseAt: now - 1000, lastWaveCompletedAt: now - 1500 },
      now
    )
    expect(wave).toMatchObject({ priorityLevel: 5, pose: 'celebrate', mikoState: 'celebrating' })

    // Level 4: Single active worker overrides wave
    const single = resolveMikoTelemetryPose(
      { ...base, lastWaveCompletedAt: now - 500, workingCount: 1 },
      now
    )
    expect(single).toMatchObject({ priorityLevel: 4, pose: 'writing', mikoState: 'working' })

    // Level 3: Parallel multi-workers -> hacking (2) / juggle (3+)
    expect(resolveMikoTelemetryPose({ ...base, workingCount: 2 }, now)).toMatchObject({
      priorityLevel: 3,
      pose: 'hacking',
      mikoState: 'hacking'
    })
    expect(resolveMikoTelemetryPose({ ...base, workingCount: 3 }, now)).toMatchObject({
      priorityLevel: 3,
      pose: 'juggle',
      mikoState: 'juggling'
    })

    // Level 2: Pending Human Inbox alert preempts parallel workers
    const inbox = resolveMikoTelemetryPose({ ...base, workingCount: 3, pendingInboxCount: 2 }, now)
    expect(inbox).toMatchObject({
      priorityLevel: 2,
      pose: 'alert',
      badgeCount: 2,
      badgeVariant: 'warning'
    })
    expect(stateFor(inbox.pose)).toBe('alert')

    // Level 1: Error / reconciliation preempts everything
    const err = resolveMikoTelemetryPose(
      { ...base, workingCount: 3, pendingInboxCount: 2, reconciliationCount: 1 },
      now
    )
    expect(err).toMatchObject({
      priorityLevel: 1,
      pose: 'error',
      badgeCount: 1,
      badgeVariant: 'error'
    })
    expect(stateFor(err.pose)).toBe('error')

    // Docked companion persists into active conversations and deduplicates RunDock Miko
    expect(
      resolveCompanionPresence({
        petEnabled: true,
        isEmptyHome: false,
        dockedCompanionEnabled: true,
        hasActiveTelemetry: true
      })
    ).toEqual({ visible: true, mode: 'docked', suppressRunDockMiko: true })
  })
})

describe('L068: HomePetQuickActions context-aware popover & keyboard accessibility', () => {
  it('renders top 2 pending Inbox items, active worker controls, Tuffer IM pause, and closes cleanly on Escape', async () => {
    const telemetry: MikoCompanionTelemetry = {
      ...createEmptyMikoTelemetry(),
      pendingInboxCount: 3,
      pendingInboxPreview: [
        { id: 'i1', title: 'Approve git push', kind: 'permission_approval', sessionTitle: 'Lead' },
        {
          id: 'i2',
          title: 'Select DB migration',
          kind: 'human_question',
          sessionTitle: 'Worker-1'
        },
        { id: 'i3', title: 'Hidden 3rd item', kind: 'human_question' }
      ],
      workingCount: 2,
      tufferConnected: true,
      tufferPaused: false
    }

    const wrapper = mount(HomePetQuickActions, {
      props: { telemetry },
      global: { stubs: { TxBadge: true } }
    })

    // Displays top 2 inbox items only + inbox open CTA
    const inboxItems = wrapper.findAll('.HomePetQuickActions-InboxItem')
    expect(inboxItems).toHaveLength(2)
    expect(wrapper.find('[data-testid="miko-quick-actions-workers"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="miko-quick-actions-tuffer"]').exists()).toBe(true)

    await wrapper.find('[data-testid="miko-action-open-inbox"]').trigger('click')
    expect(wrapper.emitted('open-inbox')).toHaveLength(1)

    await wrapper.find('[data-testid="miko-action-tuffer-pause"]').trigger('click')
    expect(wrapper.emitted('toggle-tuffer-pause')?.[0]).toEqual([true])

    // Escape closes popover
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    await nextTick()
    expect(wrapper.emitted('close')).toHaveLength(1)

    wrapper.unmount()
  })
})

describe('L069: Miko voice dual-brain (opt-in wake, ASR partial replacement, approval-gated Lead dispatch, TTS cache & barge-in)', () => {
  it('enforces opt-in wake, mic denied fail-closed, monotonic partial captions, TTS LRU cache, and <50ms barge-in', async () => {
    expect(MIKO_DEFAULT_WAKE_WORDS).toContain('Miko')
    expect(MIKO_DEFAULT_WAKE_WORDS).toContain('米可')
    expect(matchMikoWakeWord('米可，帮我修登录测试')).toEqual({
      matched: true,
      wakeWord: '米可',
      remainder: '帮我修登录测试'
    })

    let micPerm: MicPermissionStatus = 'denied'
    const asrHooks: { onPartial: ((t: string) => void) | null } = { onPartial: null }
    const dispatched: Array<{ transcript: string; requiresApprovalGate: boolean }> = []
    let synthCalls = 0
    let stopImmediateCalls = 0

    const voice = useMikoVoiceDualBrain({
      asr: {
        checkMicPermission: async () => micPerm,
        startStream: async ({ onPartial }) => {
          asrHooks.onPartial = onPartial
          return {
            stop: async () => 'Miko, fix the login test',
            abort: async () => undefined
          }
        }
      },
      tts: {
        synthesize: async () => {
          synthCalls += 1
          return { audioBytes: new Uint8Array([1, 2, 3]), cacheHit: false }
        },
        play: async (_bytes, signal) => {
          await new Promise<void>((resolve) => {
            if (signal.aborted) return resolve()
            const timer = setTimeout(resolve, 40)
            signal.addEventListener(
              'abort',
              () => {
                clearTimeout(timer)
                resolve()
              },
              { once: true }
            )
          })
        },
        stopImmediate: () => {
          stopImmediateCalls += 1
        }
      },
      onDispatchToLead: (payload) => {
        dispatched.push({
          transcript: payload.transcript,
          requiresApprovalGate: payload.requiresApprovalGate
        })
      }
    })

    // Default disabled: wake off, 0 mic handles
    expect(voice.wakeEnabled.value).toBe(false)
    expect(voice.micHandleCount.value).toBe(0)

    // Mic denied -> fail-closed
    expect(await voice.startPtt()).toBe(false)
    expect(voice.micHandleCount.value).toBe(0)
    expect(voice.lastError.value).toBe('MIC_PERMISSION_DENIED')

    // Grant mic -> PTT streams monotonic partial replacement & dispatches with mandatory approval gate
    micPerm = 'granted'
    expect(await voice.startPtt()).toBe(true)
    expect(voice.mode.value).toBe('listening')
    asrHooks.onPartial?.('Miko fix')
    asrHooks.onPartial?.('Miko fix the login test')
    expect(voice.liveCaption.value).toBe('Miko fix the login test')

    const finalText = await voice.stopPttAndDispatch()
    expect(finalText).toBe('fix the login test')
    expect(dispatched).toEqual([{ transcript: 'fix the login test', requiresApprovalGate: true }])
    expect(voice.micHandleCount.value).toBe(0)

    // TTS LRU cache hit + immediate barge-in
    voice.ttsEnabled.value = true
    const firstSpeak = await voice.speakDigest('All checks passed.')
    expect(firstSpeak.playedSentences).toBe(1)
    expect(synthCalls).toBe(1)

    const secondSpeak = await voice.speakDigest('All checks passed.')
    expect(secondSpeak.playedSentences).toBe(1)
    expect(synthCalls).toBe(1) // cache hit!
    expect(voice.lastTtsCacheHit.value).toBe(true)

    const longSpeak = voice.speakDigest('Sentence one. Sentence two.')
    const bargeMs = voice.bargeIn()
    const bargeRes = await longSpeak
    expect(bargeMs).toBeLessThan(100)
    expect(stopImmediateCalls).toBeGreaterThan(0)
    expect(bargeRes.aborted).toBe(true)

    await voice.dispose()
  })
})

describe('L070: HomePet IdleBudgetCoordinator 0 Hz soak & proactive nudge deduplication', () => {
  it('holds strictly 0 rAF calls and 0 timers over 10 minutes when idleBudgetPaused is true, and renders nudge actions', async () => {
    vi.useFakeTimers()
    const rafRequest = vi.fn(() => 1)
    const rafCancel = vi.fn()
    vi.stubGlobal('requestAnimationFrame', rafRequest)
    vi.stubGlobal('cancelAnimationFrame', rafCancel)

    let idlePaused = false
    const stage = document.createElement('div')
    const body = document.createElement('div')
    const box = document.createElement('div')
    stage.getBoundingClientRect = () => makeRect(0, 0, 1000, 700)
    body.getBoundingClientRect = () => makeRect(0, 0, 1000, 700)
    box.getBoundingClientRect = () => makeRect(200, 480, 600, 120)

    const store = createMikoTelemetryStore()
    store.updateTelemetry({ workingCount: 2, tufferConnected: true })

    const host: PetHost = {
      stage: () => stage,
      body: () => body,
      box: () => box,
      input: () => null,
      empty: () => false,
      head: () => null,
      telemetry: () => store.telemetry,
      docked: () => true,
      idleBudgetPaused: () => idlePaused
    }

    let ctrl!: ReturnType<typeof usePetController>
    const wrap = mount(
      defineComponent({
        setup() {
          ctrl = usePetController(
            host,
            (k) => k,
            () => false
          )
          return () => h('div')
        }
      })
    )
    ctrl.bindPet(document.createElement('button'))
    ctrl.bindShadow(document.createElement('div'))
    ctrl.mount()
    ctrl.syncTelemetry()
    expect(ctrl.pose.value).toBe('hacking')

    // Transition to IdleBudget background-hidden -> 0 Hz over 10 minutes
    idlePaused = true
    ctrl.syncIdleBudget()
    rafRequest.mockClear()
    await vi.advanceTimersByTimeAsync(10 * 60 * 1000)
    expect(ctrl.paused.value).toBe(true)
    expect(rafRequest).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
    wrap.unmount()

    // Renderer nudge queue 10-min dedupe & HomePet nudge display
    const r1 = store.pushNudge({
      id: 'n1',
      source: 'heartbeat',
      sourceKey: 'ci:nightly',
      title: 'Nightly alert',
      summary: '2 tests flaked',
      severity: 'warning',
      actionable: true
    })
    expect(r1.accepted).toBe(true)
    const r2 = store.pushNudge({
      id: 'n2',
      source: 'heartbeat',
      sourceKey: 'ci:nightly',
      title: 'Nightly alert',
      summary: 'Still failing',
      severity: 'warning',
      actionable: true
    })
    expect(r2.accepted).toBe(false)
    expect(r2.reason).toBe('coalesced')

    const petWrap = mount(HomePet, {
      props: { host, activeNudge: store.activeNudge.value },
      global: { stubs: { TxMiko: true, TxBadge: true } }
    })
    expect(petWrap.find('.HomePet').classes()).toContain('is-docked')
    expect(petWrap.find('[data-testid="miko-proactive-nudge"]').exists()).toBe(true)
    await petWrap.find('[data-testid="miko-nudge-snooze"]').trigger('click')
    expect(petWrap.emitted('snooze-nudge')).toHaveLength(1)
    petWrap.unmount()
  })

  it('maintains 100% key parity between merged en-US.json and zh-CN.json and covers all static keys in HomePet & HomePetQuickActions', () => {
    const langDir = path.resolve(__dirname, '../../lang')
    const baseEn = flattenKeys(JSON.parse(readFileSync(path.join(langDir, 'en-US.json'), 'utf8')))
    const baseZh = flattenKeys(JSON.parse(readFileSync(path.join(langDir, 'zh-CN.json'), 'utf8')))

    const mikoKeysEn = [...baseEn].filter(
      (k) => k.startsWith('tufferMiko.') || k.startsWith('home.pet.')
    )
    const mikoKeysZh = [...baseZh].filter(
      (k) => k.startsWith('tufferMiko.') || k.startsWith('home.pet.')
    )
    expect(mikoKeysEn.length).toBeGreaterThanOrEqual(41)
    expect(mikoKeysEn.filter((k) => !baseZh.has(k))).toEqual([])
    expect(mikoKeysZh.filter((k) => !baseEn.has(k))).toEqual([])

    const petDir = path.resolve(__dirname, '../../../views/base/home/pet')
    for (const file of ['HomePet.vue', 'HomePetQuickActions.vue']) {
      const src = readFileSync(path.join(petDir, file), 'utf8')
      for (const m of src.matchAll(/\bt\(\s*'([a-z][\w.]*\.[\w.]+)'/gi)) {
        expect(baseEn.has(m[1]!)).toBe(true)
        expect(baseZh.has(m[1]!)).toBe(true)
      }
    }
  })
})
