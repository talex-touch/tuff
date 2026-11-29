import { describe, expect, it } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import {
  buildStoreDetailRouteLocation,
  isStoreDetailPath,
  isStoreSurfacePath,
  resolveStoreDetailRouteId,
  STORE_DETAIL_ROUTE_NAME
} from './store-detail-route'

function createStoreTestRouter() {
  const Stub = { template: '<div />' }
  return createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/store', name: '$I18n:router.pluginStore', component: Stub },
      { path: '/store/installed', name: '$I18n:router.installedPlugins', component: Stub },
      { path: '/store/publisher', name: '$I18n:router.storePublisher', component: Stub },
      { path: '/store/docs', name: '$I18n:router.storeDocs', component: Stub },
      { path: '/store/cli', name: '$I18n:router.storeCli', component: Stub },
      { path: '/store/:id(.+)', name: STORE_DETAIL_ROUTE_NAME, component: Stub }
    ]
  })
}

describe('store detail route matching for plain and multi-segment plugin IDs', () => {
  it.each([
    'json-formatter',
    'com.tuffex.clipboard.history',
    'npm:@talex-touch/touch-ai-sessions',
    'npm:@talex-touch/touch-workspace-scripts',
    'github:talex-touch/tuff-plugin-demo'
  ])('matches and decodes %s when pushed via buildStoreDetailRouteLocation', async (pluginId) => {
    const router = createStoreTestRouter()
    await router.push('/store')
    await router.isReady()

    await router.push(buildStoreDetailRouteLocation(pluginId, 'npm-official'))

    expect(router.currentRoute.value.name).toBe(STORE_DETAIL_ROUTE_NAME)
    expect(isStoreDetailPath(router.currentRoute.value.path)).toBe(true)
    expect(isStoreSurfacePath(router.currentRoute.value.path)).toBe(true)
    expect(resolveStoreDetailRouteId(router.currentRoute.value)).toBe(pluginId)
    expect(router.currentRoute.value.query.provider).toBe('npm-official')
  })

  it('also resolves unencoded deep links containing slashes', async () => {
    const router = createStoreTestRouter()
    await router.push('/store/npm:@talex-touch/touch-orca?provider=npm-official')
    await router.isReady()

    expect(router.currentRoute.value.name).toBe(STORE_DETAIL_ROUTE_NAME)
    expect(resolveStoreDetailRouteId(router.currentRoute.value)).toBe('npm:@talex-touch/touch-orca')
  })

  it.each([
    ['/store', '$I18n:router.pluginStore'],
    ['/store/installed', '$I18n:router.installedPlugins'],
    ['/store/publisher', '$I18n:router.storePublisher'],
    ['/store/docs', '$I18n:router.storeDocs'],
    ['/store/cli', '$I18n:router.storeCli']
  ])('keeps static store tab route %s higher priority than detail wildcard', async (path, name) => {
    const router = createStoreTestRouter()
    await router.push(path)
    await router.isReady()

    expect(router.currentRoute.value.name).toBe(name)
    expect(isStoreDetailPath(router.currentRoute.value.path)).toBe(false)
    expect(isStoreSurfacePath(router.currentRoute.value.path)).toBe(true)
    expect(resolveStoreDetailRouteId(router.currentRoute.value)).toBeNull()
  })
})
