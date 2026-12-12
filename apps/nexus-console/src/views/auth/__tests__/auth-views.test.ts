import { flushPromises, mount } from '@vue/test-utils'
import { createMemoryHistory } from 'vue-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetSessionForTest, setSessionUserForTest } from '@/composables/useSession'
import { i18n, setConsoleLocale } from '@/i18n'
import { createConsoleRouter } from '@/router'
import DeviceAuthView from '@/views/auth/DeviceAuthView.vue'
import SignInView from '@/views/auth/SignInView.vue'

const apiMocks = vi.hoisted(() => ({
  getMe: vi.fn().mockResolvedValue(null),
  signOut: vi.fn().mockResolvedValue({ ok: true }),
  requestEmailSignIn: vi.fn().mockResolvedValue({ ok: true }),
  bindEmail: vi.fn().mockResolvedValue({ success: true, skipped: true }),
  getDeviceAuthInfo: vi.fn(),
  approveDeviceAuth: vi.fn().mockResolvedValue({ ok: true }),
  cancelDeviceAuth: vi.fn().mockResolvedValue({ ok: true }),
  sendDeviceAuthPresence: vi.fn().mockResolvedValue({ ok: true }),
}))

vi.mock('@/api/endpoints', () => ({
  API_ROUTES: {
    auth: {
      oauthGitHub: '/api/auth/signin/github',
      oauthLinuxDo: '/api/auth/signin/linuxdo',
    },
    deviceAuth: {
      presence: '/api/app-auth/device/presence',
    },
  },
  consoleApi: apiMocks,
}))

const USER_ACCOUNT = {
  id: 'u-1',
  email: 'user@tuff.dev',
  name: 'Normal User',
  image: null,
  role: 'user',
  locale: 'en' as const,
  emailVerified: true,
  emailState: 'verified',
  isRestricted: false,
  passkeyCount: 1,
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>()
  return {
    get length() {
      return store.size
    },
    clear() {
      store.clear()
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null
    },
    removeItem(key: string) {
      store.delete(key)
    },
    setItem(key: string, value: string) {
      store.set(key, String(value))
    },
  }
}

describe('classic auth views', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    })
    Object.defineProperty(window, 'sessionStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    })
    resetSessionForTest()
    setConsoleLocale('en')
    vi.stubGlobal('scrollTo', vi.fn())
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('renders classic SignInView methods, shows last-used badge, and submits email magic link', async () => {
    window.localStorage.setItem('tuff_last_login_method', 'linuxdo')
    setSessionUserForTest(null)
    const router = createConsoleRouter(createMemoryHistory())
    await router.push('/sign-in?redirect_url=%2Fdashboard')
    await router.isReady()

    const wrapper = mount(SignInView, {
      global: {
        plugins: [i18n, router],
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('LinuxDO')
    expect(wrapper.text()).toContain('GitHub')
    expect(wrapper.text()).toContain('Passkey')
    expect(wrapper.text()).toContain('Last used')

    await wrapper.get('#signin-email').setValue('alice@example.com')
    await wrapper.get('form.auth-email-form').trigger('submit')
    await vi.waitFor(() => {
      expect(router.currentRoute.value.path).toBe('/verify-waiting')
    })

    expect(apiMocks.requestEmailSignIn).toHaveBeenCalledWith({
      email: 'alice@example.com',
      callbackUrl: '/dashboard',
    })
    expect(window.localStorage.getItem('tuff_last_login_method')).toBe('magic')
    expect(router.currentRoute.value.query.email).toBe('alice@example.com')
    wrapper.unmount()
  })

  it('supports device_code + auth=long + one-time session_window reauth without sending closed presence', async () => {
    setSessionUserForTest(USER_ACCOUNT)
    apiMocks.getDeviceAuthInfo.mockResolvedValueOnce({
      status: 'pending',
      grantType: 'short',
      deviceName: 'MacBook Pro',
      devicePlatform: 'darwin',
      longTermAllowed: false,
      longTermReason: 'session_window',
      ipMismatch: false,
      ipMismatchWarning: false,
    })

    const router = createConsoleRouter(createMemoryHistory())
    await router.push('/device-auth?device_code=DEV-9988&auth=long')
    await router.isReady()

    const wrapper = mount(DeviceAuthView, {
      global: {
        plugins: [i18n, router],
      },
    })
    await flushPromises()

    expect(apiMocks.getDeviceAuthInfo).toHaveBeenCalledWith('DEV-9988')
    expect(wrapper.text()).toContain('MacBook Pro')
    expect(wrapper.text()).toContain('Long-lived authorization')
    expect(wrapper.text()).toContain('Continue to verify')

    const confirmBtn = wrapper.findAll('button').find(btn => btn.text().includes('Continue to verify'))
    expect(confirmBtn).toBeDefined()
    await confirmBtn!.trigger('click')
    await flushPromises()

    expect(router.currentRoute.value.path).toBe('/sign-in')
    expect(router.currentRoute.value.query.force_reauth).toBe('1')
    expect(router.currentRoute.value.query.reason).toBe('reauth')
    expect(router.currentRoute.value.query.redirect_url).toBe('/device-auth?code=DEV-9988&auth=long&reauth=1')

    wrapper.unmount()
    const presenceStates = apiMocks.sendDeviceAuthPresence.mock.calls.map(call => call[0]?.state)
    expect(presenceStates).not.toContain('closed')
  })

  it('falls back to short grant on reauth=1 when session_window is still expired', async () => {
    setSessionUserForTest(USER_ACCOUNT)
    apiMocks.getDeviceAuthInfo.mockResolvedValueOnce({
      status: 'pending',
      grantType: 'short',
      deviceName: 'Linux Workstation',
      devicePlatform: 'linux',
      longTermAllowed: false,
      longTermReason: 'session_window',
      ipMismatch: false,
      ipMismatchWarning: false,
    })

    const router = createConsoleRouter(createMemoryHistory())
    await router.push('/device-auth?user_code=USR-7777&auth=long&reauth=1')
    await router.isReady()

    const wrapper = mount(DeviceAuthView, {
      global: {
        plugins: [i18n, router],
      },
    })
    await flushPromises()

    expect(apiMocks.getDeviceAuthInfo).toHaveBeenCalledWith('USR-7777')
    expect(wrapper.text()).not.toContain('Continue to verify')
    expect(wrapper.text()).toContain('Confirm')
    wrapper.unmount()
  })
})
