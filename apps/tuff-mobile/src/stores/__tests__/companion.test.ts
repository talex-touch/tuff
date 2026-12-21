import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setHapticsAdapterForTesting, setSecureStoreAdapterForTesting } from '@/platform/native-bridge'
import { useCompanionStore } from '../companion'

describe('useCompanionStore (Zustand)', () => {
  const memoryStore = new Map<string, string>()

  beforeEach(() => {
    memoryStore.clear()
    setSecureStoreAdapterForTesting({
      getItemAsync: async key => memoryStore.get(key) ?? null,
      setItemAsync: async (key, val) => { memoryStore.set(key, val) },
      deleteItemAsync: async (key) => { memoryStore.delete(key) },
    })
    setHapticsAdapterForTesting({
      impactAsync: async () => {},
      notificationAsync: async () => {},
    })
    useCompanionStore.getState().resetForTesting()
  })

  afterEach(() => {
    useCompanionStore.getState().resetForTesting()
    setSecureStoreAdapterForTesting(null)
    setHapticsAdapterForTesting(null)
  })

  it('connects to DemoCompanionClient, loads sessions & inbox, and supports quick capture', async () => {
    const sid = await useCompanionStore.getState().connectDemo(true)
    const state = useCompanionStore.getState()

    expect(sid).toBeTruthy()
    expect(state.activeHost).not.toBeNull()
    expect(state.transportMode).toBe('demo')
    expect(state.sessions.length).toBeGreaterThanOrEqual(3)
    expect(state.inboxItems.filter(i => i.status === 'pending').length).toBeGreaterThanOrEqual(2)

    const note = await state.captureQuickNote('Check native tabs on Xiaomi 14', ['mobile'])
    expect(note?.synced).toBe(true)
    expect(useCompanionStore.getState().quickNotes[0]?.text).toBe('Check native tabs on Xiaomi 14')
  })

  it('enforces DESKTOP_ONLY_SECRET_VAULT fail-closed on secret_vault_handoff inbox items', async () => {
    await useCompanionStore.getState().connectDemo(true)
    const vaultItem = useCompanionStore.getState().inboxItems.find(i => i.kind === 'secret_vault_handoff')
    expect(vaultItem).toBeDefined()

    await expect(
      useCompanionStore.getState().resolveInboxItem({
        itemId: vaultItem!.id,
        kind: 'secret_vault_handoff',
        decision: 'approve',
      }),
    ).rejects.toThrowError(/DESKTOP_ONLY_SECRET_VAULT/)
  })

  it('persists and hydrates preferences through secure storage', async () => {
    const store = useCompanionStore.getState()
    store.setTransportPreference('relay')
    store.setThemeMode('light')
    store.setLocale('en-US')
    store.setHapticsEnabled(false)

    await new Promise(resolve => setTimeout(resolve, 20))
    useCompanionStore.getState().resetForTesting()

    await useCompanionStore.getState().hydratePersistedState()
    const hydrated = useCompanionStore.getState()
    expect(hydrated.transportPreference).toBe('relay')
    expect(hydrated.themeMode).toBe('light')
    expect(hydrated.locale).toBe('en-US')
    expect(hydrated.hapticsEnabled).toBe(false)
  })
})
