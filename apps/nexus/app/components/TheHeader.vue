<script setup lang="ts">
import { computed, defineAsyncComponent, onMounted, onUnmounted, ref, watch } from 'vue'
import { sanitizeRedirect } from '~/composables/useOauthContext'
import { toLocalizedDocsPath } from '#shared/utils/docs-path'
import { resolveNexusShortLocale } from '~/utils/locale'

withDefaults(defineProps<{
  title?: string
}>(), {
  title: 'Tuff',
})

const HeaderUserMenu = defineAsyncComponent(() => import('./HeaderUserMenu.vue'))
const LazyUiDrawer = defineAsyncComponent(() => import('~/components/ui/Drawer.vue'))

const route = useRoute()
const { status } = useNexusAuth()

const scrolled = ref(false)
const mobileMenuOpen = ref(false)
const mobileMenuMounted = ref(false)

function openMobileMenu() {
  mobileMenuMounted.value = true
  mobileMenuOpen.value = true
}
const { locale, t } = useI18n()
const headerLocale = computed<'en' | 'zh'>(() => resolveNexusShortLocale(locale.value))
const docsLink = (path: string) => toLocalizedDocsPath(path, headerLocale.value)

function handleScroll() {
  scrolled.value = window.scrollY > 8
}

interface HeaderNavLink {
  to: string
  label: string
  external?: boolean
}

const links = computed<HeaderNavLink[]>(() => [
  { to: '/store', label: t('nav.store') },
  { to: docsLink('/docs/guide/start'), label: t('nav.tutorial') },
  { to: docsLink('/docs/dev'), label: t('nav.developer') },
  { to: `/tuffex/${headerLocale.value}`, label: 'TuffEx', external: true },
  { to: '/updates', label: t('nav.download') },
  { to: '/pricing', label: t('nav.pricing') },
])

const fullPath = computed(() => route.fullPath || '/')
const authRedirectTarget = computed(() => {
  return sanitizeRedirect(fullPath.value, '/dashboard')
})

const signInRoute = computed(() => ({
  path: '/sign-in',
  query: {
    redirect_url: authRedirectTarget.value,
  },
}))

const isAuthenticated = computed(() => status.value === 'authenticated')

const currentPath = computed(() => route.path || '/')
const normalizedPath = computed(() => {
  const path = currentPath.value
  const trimmed = path.replace(/^\/(en|zh)(?=\/|$)/i, '')
  return trimmed || '/'
})

const isDocs = computed(() => normalizedPath.value.startsWith('/docs'))
const isHome = computed(() => normalizedPath.value === '/')

function normalizeNavPath(path: string) {
  const trimmed = path.replace(/^\/(en|zh)(?=\/|$)/i, '')
  return trimmed || '/'
}

function isActiveLink(link: HeaderNavLink) {
  if (link.external)
    return false

  const path = normalizedPath.value
  const matches = (item: HeaderNavLink) => {
    if (item.external)
      return false
    const target = normalizeNavPath(item.to)
    if (target === '/')
      return path === '/'
    return path === target || path.startsWith(`${target}/`)
  }

  if (!matches(link))
    return false

  const bestMatch = links.value.reduce<HeaderNavLink | null>((best, item) => {
    if (!matches(item))
      return best
    if (!best || normalizeNavPath(item.to).length > normalizeNavPath(best.to).length)
      return item
    return best
  }, null)

  return bestMatch?.to === link.to
}

// Close the mobile drawer whenever navigation occurs.
watch(() => route.fullPath, () => {
  mobileMenuOpen.value = false
})

onMounted(() => {
  handleScroll()
  window.addEventListener('scroll', handleScroll, { passive: true })
})

onUnmounted(() => {
  window.removeEventListener('scroll', handleScroll)
})
</script>

<template>
  <header
    class="TuffHeader"
    data-role="main-header"
  >
    <div
      class="TuffHeader-Main mx-auto flex flex-wrap items-center justify-between gap-4 border-1 border-transparent border-solid px-4 py-2 sm:flex-nowrap"
      :class="{
        'TuffHeader-Main--scrolled': scrolled,
      }"
    >
      <NuxtLink
        to="/"
        class="TuffHeader-Brand flex items-center gap-1 text-black font-semibold tracking-tight no-underline dark:text-light"
      >
        <IconComposer />
      </NuxtLink>

      <nav class="TuffHeader-Nav flex flex-1 items-center justify-between gap-2 overflow-hidden text-sm">
        <div class="TuffHeader-NavLinks ml-auto flex items-center gap-1 sm:gap-2">
          <NuxtLink
            v-for="link in links"
            :key="link.to"
            :to="link.to"
            :external="link.external || undefined"
            class="rounded-full px-2.5 py-1 text-black/65 font-medium no-underline transition-colors duration-200 hover:bg-dark/5 dark:text-light/70 hover:text-black dark:hover:bg-light/10 dark:hover:text-light"
            :data-active="isActiveLink(link) || undefined"
            :class="isActiveLink(link) ? 'is-active bg-dark/5 text-black dark:bg-light/15 dark:text-light' : ''"
          >
            {{ link.label }}
          </NuxtLink>
        </div>

        <HeaderControls
          class="TuffHeader-BarControls"
          :show-search-button="isDocs || isHome"
          :show-language-toggle="!isAuthenticated"
          :show-dark-toggle="!isHome && !isAuthenticated"
          :github-url="isHome ? 'https://github.com/talex-touch/tuff' : ''"
        />

        <div v-if="isHome" class="header-auth-divider" />

        <div class="TuffHeader-Auth flex shrink-0 items-center gap-2 sm:gap-3">
          <template v-if="status === 'unauthenticated'">
            <NuxtLink
              :to="signInRoute"
              class="shrink-0 whitespace-nowrap border border-primary/20 rounded-full bg-transparent px-3 py-1 text-sm text-black font-medium leading-none transition dark:border-light/15 hover:border-primary/40 hover:bg-dark/5 dark:text-light dark:hover:bg-light/10"
            >
              {{ t('nav.login') }}
            </NuxtLink>
          </template>
          <template v-else-if="isAuthenticated">
            <HeaderUserMenu />
          </template>
          <!-- Holds the sign-in button's width while the session is checked, which on a cold load
               takes seconds: everything left of it, the search included, jumped 52px when it came. -->
          <span
            v-else
            aria-hidden="true"
            class="invisible shrink-0 whitespace-nowrap border rounded-full px-3 py-1 text-sm font-medium leading-none"
          >
            {{ t('nav.login') }}
          </span>
        </div>

        <button
          type="button"
          class="TuffHeader-MenuButton"
          :aria-label="t('nav.menu')"
          :aria-expanded="mobileMenuOpen"
          aria-haspopup="dialog"
          @click="openMobileMenu"
        >
          <span class="i-carbon-menu" aria-hidden="true" />
        </button>
      </nav>
    </div>

    <ClientOnly>
      <LazyUiDrawer
        v-if="mobileMenuMounted"
        v-model:visible="mobileMenuOpen"
        :title="t('nav.menu')"
        direction="right"
        width="min(320px, 82vw)"
        :mobile-adapt="false"
        :z-index="10050"
      >
        <div class="flex flex-col gap-1">
          <NuxtLink
            v-for="link in links"
            :key="link.to"
            :to="link.to"
            :external="link.external || undefined"
            class="block rounded-xl px-3.5 py-3 text-black/70 font-medium no-underline transition-colors duration-200 hover:bg-dark/5 dark:text-light/70 hover:text-black dark:hover:bg-light/10 dark:hover:text-light"
            :class="isActiveLink(link) ? 'bg-dark/5 text-black dark:bg-light/15 dark:text-light' : ''"
            @click="mobileMenuOpen = false"
          >
            {{ link.label }}
          </NuxtLink>
        </div>

        <div class="mt-5 flex items-center justify-center gap-2 border-t border-black/10 pt-5 dark:border-white/10">
          <HeaderControls
            :show-search-button="false"
            :show-language-toggle="!isAuthenticated"
            :show-dark-toggle="true"
            github-url="https://github.com/talex-touch/tuff"
          />
        </div>

        <div class="mt-5">
          <NuxtLink
            v-if="status === 'unauthenticated'"
            :to="signInRoute"
            class="block w-full whitespace-nowrap border border-primary/20 rounded-full bg-transparent px-4 py-2.5 text-center text-sm text-black font-medium leading-none transition dark:border-light/15 hover:border-primary/40 hover:bg-dark/5 dark:text-light dark:hover:bg-light/10"
            @click="mobileMenuOpen = false"
          >
            {{ t('nav.login') }}
          </NuxtLink>
          <div v-else-if="isAuthenticated" class="flex justify-center">
            <HeaderUserMenu />
          </div>
        </div>
      </LazyUiDrawer>
    </ClientOnly>
  </header>
</template>

<style scoped>
.TuffHeader {
  z-index: 10000;
  position: fixed;

  top: 0;
  left: 0;

  width: 100%;
  /* Reserve the floating pill band (top offset + pill height). */
  height: 88px;
  pointer-events: none;
}

.TuffHeader-Main,
.TuffHeader-Main * {
  pointer-events: auto;
}

.TuffHeader-Main {
  --header-backdrop-filter: blur(18px) saturate(180%);

  position: absolute;

  top: 1rem;
  /* Center with inset + margin so reveal animation can own transform safely. */
  left: 0;
  right: 0;
  margin-inline: auto;

  width: min(var(--nexus-frame-max), calc(100vw - var(--nexus-frame-gutter) - var(--nexus-frame-gutter)));
  max-width: calc(100vw - var(--nexus-frame-gutter) - var(--nexus-frame-gutter));

  border-radius: 24px;
  /* Narrowing on scroll carries the search trigger 108px. Glass fade lives on ::before
     so only compositor-friendly opacity transitions (never animating backdrop-filter). */
  transition: width 320ms cubic-bezier(0.22, 1, 0.36, 1);

  isolation: isolate;
  transform: translate3d(var(--wm-jitter-x1, 0px), var(--wm-jitter-y1, 0px), 0);
  animation: tuff-header-quick-reveal 280ms cubic-bezier(0.22, 0.61, 0.36, 1) both;
}

.TuffHeader-Main::before {
  content: '';
  position: absolute;
  inset: -1px;
  z-index: -1;
  border-radius: inherit;
  background-color: rgba(255, 255, 255, 0.58);
  box-shadow:
    inset 0 0 0 1px rgba(0, 0, 0, 0.1),
    0 18px 50px rgba(15, 23, 42, 0.08);
  -webkit-backdrop-filter: var(--header-backdrop-filter, blur(18px) saturate(180%));
  backdrop-filter: var(--header-backdrop-filter, blur(18px) saturate(180%));
  opacity: 0;
  pointer-events: none;
  transition: opacity 220ms cubic-bezier(0.22, 1, 0.36, 1);
}

.TuffHeader-Main--scrolled {
  width: min(var(--nexus-frame-compact), calc(100vw - 2rem));
  max-width: calc(100vw - 2rem);
}

.TuffHeader-Main--scrolled::before {
  opacity: 1;
}

.dark .TuffHeader-Main::before {
  background-color: rgba(8, 10, 12, 0.58);
  box-shadow:
    inset 0 0 0 1px rgba(255, 255, 255, 0.12),
    0 18px 50px rgba(0, 0, 0, 0.24);
}

.TuffHeader-Brand,
.TuffHeader-Nav,
.TuffHeader-NavLinks,
.TuffHeader-Auth {
  min-width: 0;
}

nav :deep(a) {
  letter-spacing: var(--wm-letter-space-1, 0px);
}

.header-auth-divider {
  width: 1px;
  height: 28px;
  background: rgba(0, 0, 0, 0.12);
}

.dark .header-auth-divider {
  background: rgba(255, 255, 255, 0.12);
}

/* Hamburger trigger: hidden on desktop, revealed once the bar collapses. */
.TuffHeader-MenuButton {
  display: none;
  width: 38px;
  height: 38px;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: rgba(20, 22, 24, 0.72);
  cursor: pointer;
  font-size: 1.35rem;
  line-height: 1;
  transition:
    background-color 160ms ease,
    color 160ms ease;
}

.TuffHeader-MenuButton:hover,
.TuffHeader-MenuButton:focus-visible {
  background: rgba(20, 22, 24, 0.06);
  color: rgba(20, 22, 24, 0.92);
  outline: none;
}

.dark .TuffHeader-MenuButton {
  color: rgba(248, 250, 247, 0.72);
}

.dark .TuffHeader-MenuButton:hover,
.dark .TuffHeader-MenuButton:focus-visible {
  background: rgba(248, 250, 247, 0.09);
  color: rgba(248, 250, 247, 0.92);
}

@keyframes tuff-header-quick-reveal {
  from {
    opacity: 0;
    filter: blur(4px);
    transform: translate3d(var(--wm-jitter-x1, 0px), calc(var(--wm-jitter-y1, 0px) - 6px), 0);
  }

  to {
    opacity: 1;
    filter: blur(0);
    transform: translate3d(var(--wm-jitter-x1, 0px), var(--wm-jitter-y1, 0px), 0);
  }
}

@media (prefers-reduced-motion: reduce) {
  .TuffHeader-Main {
    animation: none;
    transition: none;
  }

  .TuffHeader-Main::before {
    transition: none;
  }
}

@media (max-width: 960px) {
  .TuffHeader-Main {
    left: var(--nexus-frame-gutter);
    right: var(--nexus-frame-gutter);
    width: auto;
    max-width: none;
    margin-inline: 0;
    transform: translate3d(var(--wm-jitter-x1, 0px), var(--wm-jitter-y1, 0px), 0);
  }

  .TuffHeader-Main--scrolled {
    width: auto;
    max-width: none;
  }

  nav {
    justify-content: flex-end;
  }

  /* Collapse the desktop nav + controls; expose the hamburger drawer instead. */
  .TuffHeader-NavLinks,
  .TuffHeader-BarControls,
  .header-auth-divider,
  .TuffHeader-Auth {
    display: none;
  }

  .TuffHeader-MenuButton {
    display: inline-flex;
  }
}
</style>
