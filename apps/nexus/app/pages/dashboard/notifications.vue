<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue'
import { TxButton } from '@talex-touch/tuffex/button'
import { TxRadio, TxRadioGroup, type TxRadioValue } from '@talex-touch/tuffex/radio'
import { TxSpinner } from '@talex-touch/tuffex/spinner'
import { TxTag } from '@talex-touch/tuffex/tag'
import { hasWindow } from '@talex-touch/utils/env'
import { registerPushServiceWorker } from '~/utils/push-service-worker'
import { requestJson } from '~/utils/request'

const LazyFlipDialog = defineAsyncComponent(() => import('~/components/base/dialog/FlipDialog.vue'))

definePageMeta({
  layout: 'dashboard',
})
defineI18nRoute(false)

const { t } = useI18n()
const browserSetupTriggerRef = ref<{ $el?: HTMLElement | null } | null>(null)
const toast = useToast()

type NotificationStatus = 'unread' | 'read'
type NotificationFilter = NotificationStatus | 'all'
type BrowserNotificationPermissionState = 'default' | 'denied' | 'granted' | 'unsupported'

interface BrowserNotificationItem {
  id: string
  userId: string
  action: string
  title: string
  body: string
  resourceType: string | null
  resourceId: string | null
  status: NotificationStatus
  metadata: Record<string, unknown> | null
  occurredAt: string
  createdAt: string
  readAt: string | null
}

interface InboxResponse {
  notifications: BrowserNotificationItem[]
  unreadCount: number
}

interface BrowserPushSubscriptionSummary {
  id: string
  userId: string
  endpointOrigin: string
  endpointHost: string
  expirationTime: number | null
  hasKeys: boolean
  createdAt: string
  updatedAt: string
}

interface BrowserPushSubscriptionsResponse {
  subscriptions: BrowserPushSubscriptionSummary[]
  generatedAt: string
}

interface RuntimeConfigWithWebPush {
  public?: {
    notificationWebPush?: {
      publicKey?: string
    }
  }
}

const runtimeConfig = useRuntimeConfig() as RuntimeConfigWithWebPush
const filter = ref<NotificationFilter>('unread')
const notifications = ref<BrowserNotificationItem[]>([])
const browserPushSubscriptions = ref<BrowserPushSubscriptionSummary[]>([])
const unreadCount = ref(0)
const navigationUnreadCount = useState<number>('dashboard-notification-unread-count', () => 0)
const loading = ref(false)
const actionLoading = ref(false)
const browserNotificationBusy = ref(false)
const browserPushBusy = ref(false)
const browserNotificationPermission = ref<BrowserNotificationPermissionState>('unsupported')
const browserNotificationError = ref<string | null>(null)
const error = ref<string | null>(null)
const browserSetupOverlayVisible = ref(false)

const filterOptions = computed(() => [
  {
    value: 'unread' as const,
    label: t('dashboard.notifications.filters.unread'),
  },
  {
    value: 'all' as const,
    label: t('dashboard.notifications.filters.all'),
  },
])
const selectedFilter = computed<TxRadioValue>({
  get: () => filter.value,
  set: (value) => {
    if (value === 'unread' || value === 'all')
      filter.value = value
  },
})

const visibleNotifications = computed(() => notifications.value)
const hasUnread = computed(() => unreadCount.value > 0)
const browserPushSubscription = computed(() => browserPushSubscriptions.value[0] ?? null)
const browserPushPublicKey = computed(() => runtimeConfig.public?.notificationWebPush?.publicKey ?? '')
const browserPushStatusLabel = computed(() => {
  if (!browserPushPublicKey.value)
    return t('dashboard.notifications.browser.errors.vapidMissing')
  return browserPushSubscription.value
    ? t('dashboard.notifications.browser.webPushEnabled')
    : t('dashboard.notifications.browser.webPushDisabled')
})
const browserNotificationPermissionLabel = computed(() => {
  if (browserNotificationPermission.value === 'granted')
    return t('dashboard.notifications.browser.permissionGranted')
  if (browserNotificationPermission.value === 'denied')
    return t('dashboard.notifications.browser.permissionDenied')
  if (browserNotificationPermission.value === 'default')
    return t('dashboard.notifications.browser.permissionPrompt')
  return t('dashboard.notifications.browser.permissionUnsupported')
})
const browserNotificationActionLabel = computed(() => {
  if (browserNotificationPermission.value === 'granted')
    return t('dashboard.notifications.browser.test')
  if (browserNotificationPermission.value === 'default')
    return t('dashboard.notifications.browser.enable')
  if (browserNotificationPermission.value === 'denied')
    return t('dashboard.notifications.browser.blocked')
  return t('dashboard.notifications.browser.unsupported')
})
const browserSetupActionLabel = computed(() => {
  return browserPushSubscription.value
    ? t('dashboard.notifications.browser.manageWebPush')
    : t('dashboard.notifications.browser.setupWebPush')
})
const browserSetupDialogMessage = computed(() => {
  const intro = t('dashboard.notifications.browser.setupDialogHint')
  if (!browserNotificationError.value)
    return intro
  return `${intro} ${t('dashboard.notifications.browser.setupDialogError', { error: browserNotificationError.value })}`
})

function readErrorMessage(errorValue: unknown): string {
  const candidate = errorValue as { data?: { statusMessage?: unknown, message?: unknown }, message?: unknown } | null
  const statusMessage = candidate?.data?.statusMessage
  if (typeof statusMessage === 'string' && statusMessage)
    return statusMessage
  const dataMessage = candidate?.data?.message
  if (typeof dataMessage === 'string' && dataMessage)
    return dataMessage
  // Anything the server authored above is written for the reader. `message` is
  // not: on a transport failure it is the raw ofetch line, internal request
  // path and query string included, so it only goes to the console.
  const message = candidate?.message
  if (typeof message === 'string' && message)
    console.warn('[dashboard/notifications] request failed:', message)
  return t('dashboard.notifications.errors.unknown')
}

function formatRelativeTime(value: string): string {
  const timestamp = Date.parse(value)
  if (!Number.isFinite(timestamp))
    return value || '-'

  const diffMs = Date.now() - timestamp
  const absMs = Math.abs(diffMs)
  const minute = 60 * 1000
  const hour = 60 * minute
  const day = 24 * hour
  if (absMs < minute)
    return t('dashboard.notifications.justNow')
  if (absMs < hour)
    return `${Math.round(absMs / minute)}${t('dashboard.notifications.minutesAgo')}`
  if (absMs < day)
    return `${Math.round(absMs / hour)}${t('dashboard.notifications.hoursAgo')}`
  return `${Math.round(absMs / day)}${t('dashboard.notifications.daysAgo')}`
}

function actionLabel(action: string): string {
  if (action === 'plugin.version.approved')
    return t('dashboard.notifications.actions.pluginApproved')
  if (action === 'plugin.version.rejected')
    return t('dashboard.notifications.actions.pluginRejected')
  if (action === 'plugin.version.pending')
    return t('dashboard.notifications.actions.pluginPending')
  return action
}

function resourceLabel(item: BrowserNotificationItem): string {
  if (!item.resourceType && !item.resourceId)
    return t('dashboard.notifications.resourceSystem', 'System')
  return [item.resourceType, item.resourceId].filter(Boolean).join(' / ')
}

function readBrowserNotificationPermission(): BrowserNotificationPermissionState {
  if (!import.meta.client || !hasWindow() || !('Notification' in window))
    return 'unsupported'
  return window.Notification.permission
}

function syncBrowserNotificationPermission() {
  browserNotificationPermission.value = readBrowserNotificationPermission()
}

function sendBrowserTestNotification() {
  if (!import.meta.client || !hasWindow() || !('Notification' in window))
    throw new Error(t('dashboard.notifications.browser.errors.unsupported'))
  if (window.Notification.permission !== 'granted')
    throw new Error(t('dashboard.notifications.browser.errors.permissionRequired'))

  const notification = new window.Notification(t('dashboard.notifications.browser.testTitle'), {
    body: t('dashboard.notifications.browser.testBody'),
    tag: 'tuff-dashboard-notification-test',
  })
  notification.onclick = () => window.focus()
}

function urlBase64ToArrayBuffer(value: string): ArrayBuffer {
  const padding = '='.repeat((4 - value.length % 4) % 4)
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = window.atob(base64)
  return Uint8Array.from([...raw].map(char => char.charCodeAt(0))).buffer as ArrayBuffer
}

async function getServiceWorkerRegistration(): Promise<ServiceWorkerRegistration> {
  if (!import.meta.client || !hasWindow() || !('serviceWorker' in navigator))
    throw new Error(t('dashboard.notifications.browser.errors.serviceWorkerUnsupported'))
  if (!('PushManager' in window))
    throw new Error(t('dashboard.notifications.browser.errors.pushUnsupported'))
  return await registerPushServiceWorker(navigator.serviceWorker)
}

async function loadBrowserPushSubscriptions() {
  try {
    const data = await requestJson<BrowserPushSubscriptionsResponse>('/api/dashboard/notifications/push-subscriptions')
    browserPushSubscriptions.value = data.subscriptions
  }
  catch {
    browserPushSubscriptions.value = []
  }
}

async function handleBrowserPushSubscribe() {
  browserPushBusy.value = true
  browserNotificationError.value = null
  try {
    if (!browserPushPublicKey.value)
      throw new Error(t('dashboard.notifications.browser.errors.vapidMissing'))
    if (browserNotificationPermission.value !== 'granted')
      throw new Error(t('dashboard.notifications.browser.errors.permissionRequired'))

    const registration = await getServiceWorkerRegistration()
    const existing = await registration.pushManager.getSubscription()
    const subscription = existing ?? await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToArrayBuffer(browserPushPublicKey.value),
    })
    await requestJson('/api/dashboard/notifications/push-subscriptions', {
      method: 'POST',
      body: {
        subscription: subscription.toJSON(),
      },
    })
    await loadBrowserPushSubscriptions()
    toast.success(t('dashboard.notifications.browser.webPushSubscribed'))
  }
  catch (caught) {
    browserNotificationError.value = readErrorMessage(caught)
    toast.error(t('dashboard.notifications.browser.webPushSubscribeFailed'), browserNotificationError.value)
  }
  finally {
    browserPushBusy.value = false
  }
}

async function handleBrowserPushUnsubscribe() {
  const subscription = browserPushSubscription.value
  if (!subscription)
    return

  browserPushBusy.value = true
  browserNotificationError.value = null
  try {
    if (import.meta.client && hasWindow() && 'serviceWorker' in navigator) {
      const registration = await navigator.serviceWorker.ready
      const activeSubscription = await registration?.pushManager.getSubscription()
      await activeSubscription?.unsubscribe()
    }
    await requestJson(`/api/dashboard/notifications/push-subscriptions/${subscription.id}`, {
      method: 'DELETE',
    })
    await loadBrowserPushSubscriptions()
    toast.success(t('dashboard.notifications.browser.webPushUnsubscribed'))
  }
  catch (caught) {
    browserNotificationError.value = readErrorMessage(caught)
    toast.error(t('dashboard.notifications.browser.webPushUnsubscribeFailed'), browserNotificationError.value)
  }
  finally {
    browserPushBusy.value = false
  }
}

async function handleBrowserNotificationAction() {
  if (!import.meta.client || !hasWindow() || !('Notification' in window)) {
    browserNotificationError.value = t('dashboard.notifications.browser.errors.unsupported')
    return
  }

  browserNotificationBusy.value = true
  browserNotificationError.value = null
  try {
    if (window.Notification.permission === 'default') {
      browserNotificationPermission.value = await window.Notification.requestPermission()
    }
    else {
      syncBrowserNotificationPermission()
    }

    if (browserNotificationPermission.value !== 'granted') {
      browserNotificationError.value = t('dashboard.notifications.browser.errors.permissionRequired')
      return
    }

    sendBrowserTestNotification()
    await loadBrowserPushSubscriptions()
    toast.success(t('dashboard.notifications.browser.testSent'))
  }
  catch (caught) {
    browserNotificationError.value = readErrorMessage(caught)
    toast.error(t('dashboard.notifications.browser.testFailed'), browserNotificationError.value)
  }
  finally {
    browserNotificationBusy.value = false
  }
}

async function loadNotifications() {
  loading.value = true
  error.value = null
  try {
    const data = await requestJson<InboxResponse>('/api/dashboard/notifications/inbox', {
      query: {
        status: filter.value,
        limit: 100,
      },
    })
    notifications.value = data.notifications
    unreadCount.value = data.unreadCount
    navigationUnreadCount.value = data.unreadCount
  }
  catch (caught) {
    error.value = readErrorMessage(caught)
  }
  finally {
    loading.value = false
  }
}

async function markRead(ids: string[]) {
  if (!ids.length)
    return
  actionLoading.value = true
  try {
    await requestJson('/api/dashboard/notifications/inbox/read', {
      method: 'POST',
      body: { ids },
    })
    toast.success(t('dashboard.notifications.markedRead'))
    await loadNotifications()
  }
  catch (caught) {
    toast.error(t('dashboard.notifications.markReadFailed'), readErrorMessage(caught))
  }
  finally {
    actionLoading.value = false
  }
}

async function markAllRead() {
  if (!hasUnread.value)
    return
  actionLoading.value = true
  try {
    await requestJson('/api/dashboard/notifications/inbox/read', {
      method: 'POST',
      body: { all: true },
    })
    toast.success(t('dashboard.notifications.allMarkedRead'))
    await loadNotifications()
  }
  catch (caught) {
    toast.error(t('dashboard.notifications.markReadFailed'), readErrorMessage(caught))
  }
  finally {
    actionLoading.value = false
  }
}

watch(filter, () => {
  void loadNotifications()
})

onMounted(() => {
  syncBrowserNotificationPermission()
  void loadNotifications()
  void loadBrowserPushSubscriptions()
})
</script>

<template>
  <div class="mx-auto max-w-5xl space-y-6">
    <header class="flex flex-wrap items-start justify-between gap-4">
      <div>
        <h1 class="apple-heading-md">
          {{ t('dashboard.notifications.title') }}
        </h1>
        <p class="mt-2 text-sm text-black/50 dark:text-white/50">
          {{ t('dashboard.notifications.description') }}
        </p>
      </div>

      <TxButton
        ref="browserSetupTriggerRef"
        size="sm"
        variant="secondary"
        :loading="browserNotificationBusy || browserPushBusy"
        icon="i-carbon-send-alt"
        @click="browserSetupOverlayVisible = true"
      >
        {{ browserSetupActionLabel }}
      </TxButton>

      <LazyFlipDialog
        v-if="browserSetupOverlayVisible"
        v-model="browserSetupOverlayVisible"
        :reference="browserSetupTriggerRef?.$el || null"
        size="md"
        width="min(560px, calc(100vw - 32px))"
        max-height="calc(100dvh - 32px)"
        :header="false"
        :closable="false"
      >
        <template #default>
          <div class="space-y-4 p-4">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div class="min-w-0 space-y-1">
                <h2 class="text-base text-black font-semibold dark:text-white">
                  {{ t('dashboard.notifications.browser.setupDialogTitle') }}
                </h2>
                <p class="text-xs text-black/55 leading-5 dark:text-white/55">
                  {{ browserSetupDialogMessage }}
                </p>
              </div>
            </div>

            <div class="grid gap-2 text-sm sm:grid-cols-2">
              <div class="flex min-w-0 items-center justify-between gap-3 rounded-xl bg-black/[0.04] px-3 py-2 dark:bg-white/[0.06]">
                <span class="shrink-0 text-black/55 dark:text-white/55">
                  {{ t('dashboard.notifications.browser.permissionLabel') }}
                </span>
                <span class="truncate text-black font-medium dark:text-white">
                  {{ browserNotificationPermissionLabel }}
                </span>
              </div>
              <div class="flex min-w-0 items-center justify-between gap-3 rounded-xl bg-black/[0.04] px-3 py-2 dark:bg-white/[0.06]">
                <span class="shrink-0 text-black/55 dark:text-white/55">
                  {{ t('dashboard.notifications.browser.webPushLabel') }}
                </span>
                <span class="truncate text-black font-medium dark:text-white">
                  {{ browserPushStatusLabel }}
                </span>
              </div>
            </div>

            <div class="flex flex-wrap items-center justify-end gap-2">
              <TxButton
                size="sm"
                variant="secondary"
                :disabled="browserNotificationBusy || browserNotificationPermission === 'denied' || browserNotificationPermission === 'unsupported'"
                :loading="browserNotificationBusy"
                icon="i-carbon-notification"
                @click="handleBrowserNotificationAction"
              >
                {{ browserNotificationActionLabel }}
              </TxButton>
              <TxButton
                v-if="!browserPushSubscription"
                size="sm"
                variant="primary"
                :disabled="browserPushBusy || browserNotificationPermission !== 'granted' || !browserPushPublicKey"
                :loading="browserPushBusy"
                icon="i-carbon-send-alt"
                @click="handleBrowserPushSubscribe"
              >
                {{ t('dashboard.notifications.browser.webPushSubscribe') }}
              </TxButton>
              <TxButton
                v-else
                size="sm"
                variant="danger"
                :disabled="browserPushBusy"
                :loading="browserPushBusy"
                icon="i-carbon-notification-off"
                @click="handleBrowserPushUnsubscribe"
              >
                {{ t('dashboard.notifications.browser.webPushUnsubscribe') }}
              </TxButton>
            </div>
          </div>
        </template>
      </LazyFlipDialog>
    </header>

    <section class="apple-card-lg p-5">
      <div class="flex flex-wrap items-center justify-between gap-3">
        <TxRadioGroup v-model="selectedFilter" type="button" indicator-variant="glass" glass>
          <TxRadio
            v-for="option in filterOptions"
            :key="option.value"
            :value="option.value"
          >
            {{ option.label }}
          </TxRadio>
        </TxRadioGroup>
        <div class="flex flex-wrap items-center justify-end gap-2">
          <p class="text-xs text-black/45 dark:text-white/45">
            {{ t('dashboard.notifications.scopeHint') }}
          </p>
          <TxButton size="sm" variant="secondary" :loading="loading" @click="loadNotifications">
            {{ t('dashboard.notifications.refresh') }}
          </TxButton>
          <TxButton size="sm" variant="primary" :disabled="!hasUnread || actionLoading" :loading="actionLoading" icon="i-carbon-checkmark" @click="markAllRead">
            {{ t('dashboard.notifications.markAllRead') }}
          </TxButton>
        </div>
      </div>

      <div v-if="loading" class="flex items-center justify-center py-12">
        <TxSpinner :size="22" />
      </div>

      <TxEmptyState
        v-else-if="error"
        class="mt-5"
        variant="error"
        :title="error"
        description=""
        size="small"
        layout="vertical"
        :primary-action="{ label: t('dashboard.notifications.refresh'), variant: 'flat' }"
        @primary="loadNotifications"
      />

      <TxEmptyState
        v-else-if="!visibleNotifications.length"
        class="mt-5"
        variant="no-data"
        :title="filter === 'unread' ? t('dashboard.notifications.emptyUnread') : t('dashboard.notifications.emptyAll')"
        description=""
        size="small"
        layout="vertical"
      />

      <div v-else class="mt-5 divide-y divide-black/[0.06] dark:divide-white/[0.08]">
        <article
          v-for="item in visibleNotifications"
          :key="item.id"
          class="flex gap-4 py-4"
        >
          <div class="mt-1 flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl" :class="item.status === 'unread' ? 'bg-sky-500/12 text-sky-600 dark:text-sky-300' : 'bg-black/[0.04] text-black/45 dark:bg-white/[0.06] dark:text-white/45'">
            <span class="i-carbon-notification text-lg" aria-hidden="true" />
          </div>
          <div class="min-w-0 flex-1">
            <div class="flex flex-wrap items-start justify-between gap-3">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2">
                  <h2 class="truncate text-sm text-black font-semibold dark:text-white">
                    {{ item.title }}
                  </h2>
                  <TxTag v-if="item.status === 'unread'" size="sm" :label="t('dashboard.notifications.unread')" color="var(--tx-color-primary)" />
                </div>
                <p class="mt-1 text-xs text-black/50 dark:text-white/50">
                  {{ actionLabel(item.action) }} · {{ resourceLabel(item) }} · {{ formatRelativeTime(item.createdAt) }}
                </p>
              </div>
              <TxButton
                v-if="item.status === 'unread'"
                size="sm"
                variant="secondary"
                :disabled="actionLoading"
                @click="markRead([item.id])"
              >
                {{ t('dashboard.notifications.markRead') }}
              </TxButton>
            </div>
            <p class="mt-3 whitespace-pre-wrap text-sm text-black/70 leading-6 dark:text-white/70">
              {{ item.body }}
            </p>
          </div>
        </article>
      </div>
    </section>
  </div>
</template>
