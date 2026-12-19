import type { DiffSummaryPayload } from '@/protocol/types'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import MobileComposer from '@/components/MobileComposer.vue'
import MobileDiffCard from '@/components/MobileDiffCard.vue'
import { i18n } from '@/i18n'
import { encodePairingUri } from '@/protocol/pairing'
import { useCompanionStore } from '@/stores/companion'
import InboxView from '@/views/InboxView.vue'
import PairingView from '@/views/PairingView.vue'

function makeTestRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/pair', name: 'pair', component: { template: '<div />' } },
      { path: '/session/:id?', name: 'session', component: { template: '<div />' } },
      { path: '/inbox', name: 'inbox', component: { template: '<div />' } },
    ],
  })
}

const SAMPLE_DIFF: DiffSummaryPayload = {
  id: 'diff-1',
  title: 'Mobile E2EE Relay Diff',
  branch: 'task/feat/mobile-relay',
  additions: 48,
  deletions: 12,
  files: [
    {
      path: 'apps/tuff-mobile/src/services/companion-client.ts',
      additions: 30,
      deletions: 8,
      status: 'modified',
      lines: [
        { type: 'hunk', content: '@@ -1,3 +1,4 @@' },
        { type: 'del', oldLine: 2, content: 'const oldLine = true' },
        { type: 'add', newLine: 2, content: 'const newLine = true' },
      ],
    },
    {
      path: 'apps/tuff-mobile/src/composables/useMobileViewport.ts',
      additions: 18,
      deletions: 4,
      status: 'added',
      lines: [
        { type: 'add', newLine: 1, content: 'export const mobileSafe = true' },
      ],
    },
  ],
}

describe('Mobile Companion UI Components & Views', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('MobileDiffCard displays +48 -12 summary and expands to render colored diff lines', async () => {
    const wrapper = mount(MobileDiffCard, {
      props: { diff: SAMPLE_DIFF },
      global: { plugins: [i18n] },
    })

    expect(wrapper.text()).toContain('+48')
    expect(wrapper.text()).toContain('-12')
    expect(wrapper.text()).not.toContain('const newLine = true')

    // Single-file diff uses singular copy cleanly
    const singleWrapper = mount(MobileDiffCard, {
      props: { diff: { ...SAMPLE_DIFF, files: [SAMPLE_DIFF.files[0]!] } },
      global: { plugins: [i18n] },
    })
    expect(singleWrapper.text()).toMatch(/1 file changed|1 个变更文件/)
    singleWrapper.unmount()

    await wrapper.find('button').trigger('click')
    expect(wrapper.text()).toContain('const newLine = true')
    expect(wrapper.text()).toContain('const oldLine = true')

    // Switch to second file tab
    const fileButtons = wrapper.findAll('button').filter(b => b.text().includes('useMobileViewport.ts'))
    expect(fileButtons.length).toBe(1)
    await fileButtons[0]!.trigger('click')
    expect(wrapper.text()).toContain('export const mobileSafe = true')
  })

  it('MobileComposer exposes Steer & Queue while streaming and emits mode="steer"', async () => {
    const wrapper = mount(MobileComposer, {
      props: { streaming: true },
      global: { plugins: [i18n] },
    })

    // Empty while streaming -> Stop button
    expect(wrapper.find('[data-testid="composer-stop-btn"]').exists()).toBe(true)
    await wrapper.find('[data-testid="composer-stop-btn"]').trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)

    // Typing while streaming -> Steer & Queue buttons appear
    const input = wrapper.find('[data-testid="composer-input"]')
    await input.setValue('Prioritize LRU eviction first')
    expect(wrapper.find('[data-testid="composer-steer-btn"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="composer-queue-btn"]').exists()).toBe(true)

    await wrapper.find('[data-testid="composer-steer-btn"]').trigger('click')
    const emitted = wrapper.emitted('send')
    expect(emitted).toHaveLength(1)
    expect(emitted?.[0]?.[0]).toMatchObject({
      content: 'Prioritize LRU eviction first',
      mode: 'steer',
    })
  })

  it('MobileComposer revokes attachment preview object URLs on remove, send, and unmount', async () => {
    let counter = 0
    const createSpy = vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:mock-${++counter}`)
    const revokeSpy = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})

    const wrapper = mount(MobileComposer, {
      props: { streaming: false },
      global: { plugins: [i18n] },
    })

    const attachFile = async (name: string) => {
      const fileInput = wrapper.find('input[type="file"]')
      const file = new File(['img'], name, { type: 'image/png' })
      Object.defineProperty(fileInput.element, 'files', { value: [file], configurable: true })
      await fileInput.trigger('change')
    }

    // 1. Remove revokes object URL
    await attachFile('first.png')
    expect(createSpy).toHaveBeenCalledTimes(1)
    const removeBtn = wrapper.find('button[aria-label*="Remove"], button[aria-label*="移除"]')
    await removeBtn.trigger('click')
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-1')

    // 2. Send revokes object URL and strips stale blob URL
    await attachFile('second.png')
    await wrapper.find('[data-testid="composer-send-btn"]').trigger('click')
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-2')

    // 3. Unmount revokes any remaining draft attachment URL
    await attachFile('third.png')
    wrapper.unmount()
    expect(revokeSpy).toHaveBeenCalledWith('blob:mock-3')

    createSpy.mockRestore()
    revokeSpy.mockRestore()
  })

  it('InboxView enforces Secret Vault desktop-only guard and resolves worker_ask choices', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = makeTestRouter()
    await router.push('/inbox')
    await router.isReady()

    const store = useCompanionStore()
    await store.connectDemo(true)
    expect(store.pendingInboxCount).toBe(3)

    const wrapper = mount(InboxView, {
      global: { plugins: [pinia, i18n, router] },
    })
    await flushPromises()

    // Secret vault card must show desktop-only guard with ZERO approve/allow buttons
    const vaultCard = wrapper.find('[data-testid="secret-vault-guard-card"]')
    expect(vaultCard.exists()).toBe(true)
    expect(vaultCard.findAll('button')).toHaveLength(0)

    // Attempting programmatic resolution of secret_vault_handoff must throw
    await expect(store.resolveInboxItem({
      itemId: 'inbox-vault-3',
      kind: 'secret_vault_handoff',
      decision: 'approve',
    })).rejects.toThrowError(/desktop-only/i)

    // Click LRU option on TxChoiceCard inside worker_ask item
    const askCard = wrapper.find('[data-testid="inbox-card-inbox-ask-2"]')
    expect(askCard.exists()).toBe(true)
    const lruButton = askCard.findAll('button').find(b => b.text().includes('LRU'))
    expect(lruButton).toBeDefined()
    await lruButton!.trigger('click')
    await flushPromises()

    expect(store.pendingInboxCount).toBe(2)
    expect(store.resolvedInboxItems.some(i => i.id === 'inbox-ask-2' && i.resolution?.selectedOptions?.[0] === 'LRU')).toBe(true)
  })

  it('PairingView previews valid tuff://pair URIs and enters Live Demo cleanly', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const router = makeTestRouter()
    await router.push('/pair')
    await router.isReady()

    const wrapper = mount(PairingView, {
      global: { plugins: [pinia, i18n, router] },
    })

    const sampleUri = encodePairingUri({
      v: 1,
      hostId: 'host-studio',
      hostName: 'Alex Mac Studio',
      platform: 'macos',
      lanUrl: 'ws://192.168.1.10:47921',
      roomId: 'room-1',
      hostPublicKeyB64: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      pairingCode: '654321',
      expiresAt: Date.now() + 300_000,
    })

    const uriInput = wrapper.find('input')
    await uriInput.setValue(sampleUri)
    await flushPromises()
    expect(wrapper.text()).toContain('Alex Mac Studio')

    await wrapper.find('[data-testid="pair-try-demo-btn"]').trigger('click')
    await flushPromises()

    const store = useCompanionStore()
    expect(store.isConnected).toBe(true)
    expect(store.transportMode).toBe('demo')
    expect(router.currentRoute.value.name).toBe('session')
  })
})
