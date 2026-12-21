const CACHE_VERSION = 'v2'
const CACHE_NAME = `tuff-mobile-shell-${CACHE_VERSION}`
const APP_SHELL = [
  '/',
  '/manifest.webmanifest',
  '/icons/icon-192.svg',
  '/icons/icon-512.svg',
  '/icons/apple-touch-icon.svg',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting()
  }
})

// Zero-knowledge Web Push wake handler (L084): renders generic wake alert without plaintext payloads.
self.addEventListener('push', (event) => {
  let data = {}
  try {
    data = event.data ? event.data.json() : {}
  }
  catch {
    data = {}
  }
  const kind = typeof data.kind === 'string' ? data.kind : 'wake'
  const title = kind === 'approval_pending'
    ? 'Tuff Desktop · Approval Waiting'
    : kind === 'worker_ask'
      ? 'Tuff Desktop · Agent Question'
      : 'Tuff Companion'
  const body = 'Open Tuff Mobile to decrypt and review over E2EE.'
  const targetUrl = kind === 'approval_pending' || kind === 'worker_ask' ? '/inbox' : '/'

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/icons/icon-192.svg',
      badge: '/icons/icon-192.svg',
      tag: typeof data.wakeId === 'string' ? data.wakeId : 'tuff-wake',
      data: { url: targetUrl },
    }),
  )
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const targetUrl = (event.notification.data && event.notification.data.url) || '/'
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ('focus' in client) {
          client.navigate(targetUrl)
          return client.focus()
        }
      }
      if (self.clients.openWindow)
        return self.clients.openWindow(targetUrl)
      return undefined
    }),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET')
    return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/'))
    return

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.status === 200 && response.type === 'basic') {
          const clone = response.clone()
          caches.open(CACHE_NAME).then(cache => cache.put(request, clone)).catch(() => {})
        }
        return response
      })
      .catch(() => caches.match(request).then(cached => cached || caches.match('/'))),
  )
})
