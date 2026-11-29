<script lang="ts" name="AppShell" setup>
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import MainWindowCommandPalette from '~/components/shell/MainWindowCommandPalette.vue'
import ShellSidebar from '~/components/shell/ShellSidebar.vue'
import ShellWindowControls from '~/components/shell/ShellWindowControls.vue'
import ShellTerminalPanel from '~/components/shell/ShellTerminalPanel.vue'
import { useMainWindowCommands } from '~/composables/useMainWindowCommands'
import { useKeepAliveHmrPrune } from '~/modules/layout/useKeepAliveHmrPrune'
import { useShellRightSidebar } from '~/modules/layout/useShellRightSidebar'
import { useShellSidebar } from '~/modules/layout/useShellSidebar'
import { useShellTerminal } from '~/modules/layout/useShellTerminal'
import { useWallpaper } from '~/modules/layout/useWallpaper'
import { reportPerfToMain } from '~/modules/perf/perf-report'
import { useRendererPlatform } from '~/modules/platform/renderer-platform'
import { appSetting } from '~/modules/storage/app-storage'
import {
  installLiveAnimationClock,
  type LiveAnimationClockController
} from '~/modules/style/live-animation-clock'
import { clearTdsThemePack, hydrateTdsThemePack } from '~/modules/tds-theme'
import { isBetaFeatureEnabled } from '../../../../shared/beta-features'
import {
  normalizeWindowPreference,
  themeStyle,
  triggerThemeTransition,
  type ThemeWindowPreference
} from '~/modules/storage/theme-style'

const windowPreference = computed<ThemeWindowPreference>(() =>
  normalizeWindowPreference(themeStyle.value.theme.window)
)
const isRefractionWindow = computed(() => windowPreference.value === 'refraction')
const isFilterWindow = computed(() => windowPreference.value === 'filter')
const isPureWindow = computed(() => windowPreference.value === 'pure')
const browserWorkspaceEnabled = computed(() => isBetaFeatureEnabled(appSetting, 'browserWorkspace'))
// Lazy, so a disabled beta never evaluates the tab strip or its shared workspace module.
const BrowserTabStrip = defineAsyncComponent(() => import('~/components/shell/BrowserTabStrip.vue'))
const coloring = computed(() => themeStyle.value.theme.addon.coloring)
const contrast = computed(() => themeStyle.value.theme.addon.contrast)
const routeTransitionStyle = computed(() => themeStyle.value.theme.transition?.route ?? 'slide')
const routeTransitionName = computed(() => {
  switch (routeTransitionStyle.value) {
    case 'fade':
      return 'route-fade'
    case 'zoom':
      return 'route-zoom'
    case 'slide':
    default:
      return 'route-slide'
  }
})
const { wallpaperActive, wallpaperStyle } = useWallpaper()
const { platform, isMac } = useRendererPlatform()
const { width: sidebarWidth, isDragging: isResizingSidebar } = useShellSidebar()
const {
  registerHost: registerRightSidebarHost,
  dockOpen: rightSidebarOpen,
  dockResizing: isResizingRightSidebar
} = useShellRightSidebar()
const { terminalOpen, terminalMounted, isResizingTerminal } = useShellTerminal()

let liveAnimationClock: LiveAnimationClockController | null = null

function bindRightSidebarHost(el: unknown): void {
  registerRightSidebarHost(el instanceof HTMLElement ? el : null)
}

onBeforeUnmount(() => {
  liveAnimationClock?.dispose()
  liveAnimationClock = null
  clearTdsThemePack()
  registerRightSidebarHost(null)
})
const touchBlur = computed(
  () => isRefractionWindow.value || isFilterWindow.value || wallpaperActive.value
)
const windowOpacityVars = computed<Record<string, string>>(() => {
  switch (windowPreference.value) {
    case 'pure':
      return {
        '--layout-window-header-opacity': '1',
        '--layout-window-aside-opacity': '1'
      }
    case 'refraction':
      return {
        '--layout-window-header-opacity': '0.85',
        '--layout-window-aside-opacity': '0.45'
      }
    case 'filter':
      return {
        '--layout-window-header-opacity': '0.8',
        '--layout-window-aside-opacity': '0.4'
      }
    default:
      return {
        '--layout-window-header-opacity': '1',
        '--layout-window-aside-opacity': '1'
      }
  }
})
const currentRoute = useRoute()
const isUnderSidebarBleedRoute = computed(() =>
  Boolean((currentRoute.meta as { underSidebarBleed?: boolean } | undefined)?.underSidebarBleed)
)

const wrapperStyle = computed<Record<string, string | number>>(() => {
  const style: Record<string, string | number> = {
    ...windowOpacityVars.value,
    // Written as CSS variables rather than pushed onto elements so a resize is a pure style
    // recalculation — ShellSidebar floats over AppShell-Main while safe-left keeps non-bleed
    // content aligned to its right edge.
    '--shell-sidebar-width': `${sidebarWidth.value}px`,
    '--shell-sidebar-safe-left': `${sidebarWidth.value}px`,
    '--shell-top-strip-height': browserWorkspaceEnabled.value ? '44px' : '52px'
  }
  if (wallpaperActive.value) {
    style['--fake-index'] = -2
  }
  return style
})

const routeTransitionStartedAt = new Map<string, number>()

/**
 * Dev only: after a hot update, a page KeepAlive holds off screen is dropped when its own component
 * was part of the update, so it does not keep running pre-update code (see `useKeepAliveHmrPrune`).
 * Production builds replace `import.meta.hot` with `undefined`, which leaves this `undefined` and
 * the composable out of the bundle.
 */
const keepAliveExclude = import.meta.hot
  ? useKeepAliveHmrPrune(import.meta.hot, useRouter())
  : undefined

function isKeepAliveRoute(route: { meta?: Record<string, unknown> } | null | undefined): boolean {
  return Boolean(route?.meta && (route.meta as { keepAlive?: boolean }).keepAlive)
}

function resolveRouteCacheKey(route: {
  name?: unknown
  fullPath?: string
  meta?: Record<string, unknown>
}): string {
  const metaKey = typeof route?.meta?.keepAliveKey === 'string' ? route.meta.keepAliveKey : ''
  if (metaKey) {
    return metaKey
  }

  return typeof route?.name === 'string' && route.name.length > 0
    ? route.name
    : route?.fullPath || 'unknown-route'
}

function onRouteEnterStart(fullPath: string): void {
  routeTransitionStartedAt.set(fullPath, performance.now())
}

/**
 * Vue fires this instead of `after-enter` when a transition is interrupted, so without it an
 * interrupted navigation left its entry behind forever (#836).
 *
 * The key is `route.fullPath` and conversation routes are `/home/c/<uuid>`, so the key space is
 * unbounded: clicking through the sidebar faster than the 0.35s transition added one entry per
 * conversation visited. AppShell is the root layout and never unmounts, so nothing cleared them.
 *
 * No report — an interrupted transition never finished, so it has no duration worth recording.
 */
function onRouteEnterCancelled(fullPath: string): void {
  routeTransitionStartedAt.delete(fullPath)
}

function onRouteEnterEnd(fullPath: string): void {
  const startedAt = routeTransitionStartedAt.get(fullPath)
  if (startedAt === undefined) {
    return
  }
  routeTransitionStartedAt.delete(fullPath)

  const durationMs = performance.now() - startedAt
  if (durationMs < 500 && fullPath !== '/details') {
    return
  }

  reportPerfToMain({
    kind: 'ui.route.transition',
    eventName: fullPath,
    durationMs,
    at: Date.now(),
    meta: {
      transition: routeTransitionName.value,
      style: routeTransitionStyle.value,
      phase: 'enter'
    }
  })
}

onMounted(() => {
  liveAnimationClock = installLiveAnimationClock()
  hydrateTdsThemePack()
  triggerThemeTransition(
    [innerWidth / 2, innerHeight / 2],
    themeStyle.value.theme.style.auto
      ? 'auto'
      : themeStyle.value.theme.style.dark
        ? 'dark'
        : 'light'
  )
})

/**
 * The shortcut layer is installed here because this is the MainWindow's root: one capture listener
 * for the whole window, and one command list the badges and the ⌘/ window both read. A page adds
 * its own commands (the composer's, the preview panel's) and unregisters them when it goes away.
 */
const { paletteOpen, commands, runCommand } = useMainWindowCommands()
</script>

<template>
  <div
    class="AppShell fake-background"
    :class="[
      `platform-${platform}`,
      {
        'window-pure': isPureWindow,
        'window-refraction': isRefractionWindow,
        'window-filter': isFilterWindow,
        coloring,
        contrast,
        'touch-blur': touchBlur,
        'has-bleed-left': isUnderSidebarBleedRoute,
        'has-right-sidebar': rightSidebarOpen,
        'is-resizing': isResizingSidebar,
        'is-resizing-right-panel': isResizingRightSidebar,
        'is-resizing-terminal': isResizingTerminal
      }
    ]"
    :style="wrapperStyle"
  >
    <div v-if="wallpaperActive" class="AppWallpaper" :style="wallpaperStyle" />

    <ShellSidebar />

    <main class="AppShell-Main fake-background">
      <BrowserTabStrip v-if="browserWorkspaceEnabled" />
      <div class="AppShell-View" :class="{ 'is-bleed-left': isUnderSidebarBleedRoute }">
        <router-view v-slot="{ Component, route }">
          <!-- `out-in`, not the default overlap: overlapped route swaps leave
               both pages mounted for the transition window, and an interrupted
               leave (rapid navigation, HMR mid-flight) strands the old page in
               the DOM for good — observed as ghost cached views stacking up.
               Sequential swap closes that window entirely. -->
          <transition
            :name="routeTransitionName"
            mode="out-in"
            appear
            @before-enter="() => onRouteEnterStart(route.fullPath)"
            @after-enter="() => onRouteEnterEnd(route.fullPath)"
            @enter-cancelled="() => onRouteEnterCancelled(route.fullPath)"
          >
            <KeepAlive
              v-if="Component && isKeepAliveRoute(route)"
              :max="10"
              :exclude="keepAliveExclude"
            >
              <component :is="Component" :key="resolveRouteCacheKey(route)" />
            </KeepAlive>
            <component :is="Component" v-else-if="Component" :key="route.fullPath" />
          </transition>
        </router-view>
      </div>
      <ShellTerminalPanel v-if="terminalMounted" v-show="terminalOpen" />
    </main>

    <!-- Full-height right sidebar dock (top: 0 to bottom: 0), sibling of ShellSidebar & AppShell-Main. -->
    <div :ref="bindRightSidebarHost" class="AppShell-RightSidebar" />

    <ShellWindowControls v-if="!isMac" />

    <!-- Rendered here, not in HomePage: ⌘/ has to work from every MainWindow route, and the
         commands it lists belong to the window rather than to one page. -->
    <MainWindowCommandPalette v-model="paletteOpen" :commands="commands" @run="runCommand" />
  </div>
</template>

<style lang="scss">
@keyframes viewEnter {
  from {
    opacity: 0;
    transform: translateX(100%) scale(0.85);
  }

  to {
    opacity: 1;
    transform: translateX(0) scale(1);
  }
}

.route-slide-enter-active,
.route-slide-leave-active,
.route-fade-enter-active,
.route-fade-leave-active,
.route-zoom-enter-active,
.route-zoom-leave-active {
  position: absolute !important;
  inset: 0 !important;
  width: 100%;
  height: 100%;
  /* Half the overlap era's duration: with `out-in` the two halves run in
     sequence, so the old 0.35s would stretch a swap to 0.7s of waiting. */
  transition:
    opacity 0.22s cubic-bezier(0.25, 0.8, 0.25, 1),
    transform 0.22s cubic-bezier(0.25, 0.8, 0.25, 1),
    filter 0.22s cubic-bezier(0.25, 0.8, 0.25, 1);
  will-change: transform, opacity;
}

.route-slide-enter-active,
.route-fade-enter-active,
.route-zoom-enter-active {
  z-index: 2;
}

.route-slide-leave-active,
.route-fade-leave-active,
.route-zoom-leave-active {
  z-index: 1;
  pointer-events: none;
}

.route-slide-enter-from {
  opacity: 0;
  transform: translate3d(80px, 0, 0) scale(0.96);
  filter: brightness(1.05);
}

.route-slide-leave-to {
  opacity: 0;
  transform: translate3d(-40px, 0, 0) scale(0.92);
  filter: brightness(0.85);
}

.route-fade-enter-from {
  opacity: 0;
}

.route-fade-leave-to {
  opacity: 0;
}

.route-zoom-enter-from {
  opacity: 0;
  transform: scale(0.98);
  filter: blur(2px);
}

.route-zoom-leave-to {
  opacity: 0;
  transform: scale(1.02);
  filter: blur(2px);
}

.AppWallpaper {
  position: absolute;
  inset: 0;
  z-index: -1;
  background-size: cover;
  background-position: center;
  pointer-events: none;
  transition:
    opacity 200ms ease,
    filter 200ms ease;
}

.AppShell {
  position: relative;
  display: flex;
  width: 100%;
  height: 100%;
  box-sizing: border-box;

  --fake-opacity: var(--layout-window-aside-opacity, 0.5);

  &.window-refraction,
  &.window-filter {
    --fake-inner-opacity: 0.5;
  }

  &.window-pure {
    background: var(--shell-bg);
  }

  &.window-refraction .AppShell-View,
  &.window-filter .AppShell-View {
    --fake-opacity: 0.85;
  }

  // While the grip is held, suppress text selection across the whole shell and let the sidebar
  // track the pointer exactly — a width transition would lag behind the cursor and make the
  // snap thresholds fire at the wrong position.
  &.is-resizing {
    user-select: none;
    cursor: col-resize;

    // The sidebar is a window drag region whose geometry would otherwise be recomputed on every
    // frame of the resize. macOS re-syncs the window shape each time, which shows up as the
    // sidebar flickering behind the cursor.
    .ShellSidebar,
    .ShellChromeBar,
    .BrowserTabStrip,
    .HomeSidePanel-Header,
    [data-browser-window-drag] {
      -webkit-app-region: no-drag;
    }

    .AppShell-Main::before,
    .AppShell-Main > .BrowserTabStrip,
    .AppShell-Main > .ShellTerminalPanel,
    .AppShell-View {
      transition: none;
    }
  }

  &.is-resizing-right-panel {
    user-select: none;
    cursor: col-resize;

    .ShellSidebar,
    .ShellChromeBar,
    .BrowserTabStrip,
    .HomeSidePanel-Header,
    [data-browser-window-drag] {
      -webkit-app-region: no-drag;
    }
  }

  // When the right sidebar spans to the window's top-right edge, Windows/Linux window buttons
  // sit over the right sidebar header rather than over the middle browser tab strip.
  &.has-right-sidebar .BrowserTabStrip-Actions.shell-chrome-safe-inline-end {
    margin-right: 0;
  }

  &.is-resizing-terminal {
    user-select: none;
    cursor: row-resize;
  }
}

.AppShell-RightSidebar {
  position: relative;
  display: flex;
  flex: 0 0 auto;
  height: 100%;
  min-height: 0;
  z-index: 2;
}

.AppShell-Main {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-width: 0;
  min-height: 0;

  // Same reasoning as ShellSidebar: paint through `.fake-background`'s ::before so the
  // window's transparency survives. A solid `background` here would make the whole app opaque.
  background: transparent;
  --fake-color: var(--shell-bg);
  --fake-radius: 0;

  /**
   * Nearly solid, unlike the sidebar's 0.5.
   *
   * The v2 artboard paints this column flat `$bg` and reserves translucency for the sidebar —
   * that difference is what makes the split read as two surfaces. Sharing the sidebar's value
   * left body copy sitting straight on the wallpaper, with no stable backdrop behind it.
   * The remaining sliver keeps a hint of what is behind under the blur-backed window modes.
   */
  --fake-opacity: 0.94;

  // Keep the left strip under the floating ShellSidebar completely clear of AppShell-Main's
  // 0.94 backdrop so native macOS/window refraction and wallpaper show through the sidebar
  // untouched. Only scrolled horizontal carousel cards pass through that strip.
  &.fake-background::before {
    left: var(--shell-sidebar-safe-left);
    width: calc(100% - var(--shell-sidebar-safe-left));
    transition:
      left 0.2s cubic-bezier(0.32, 0.72, 0, 1),
      width 0.2s cubic-bezier(0.32, 0.72, 0, 1);
  }
}

.AppShell-Main > .BrowserTabStrip {
  margin-left: var(--shell-sidebar-safe-left);
  transition: margin-left 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

.AppShell-Main > .ShellTerminalPanel {
  margin-left: var(--shell-sidebar-safe-left);
  transition: margin-left 0.2s cubic-bezier(0.32, 0.72, 0, 1);
}

/**
 * Controls are not text. Selecting a button label serves nobody and turns any drag that starts on
 * one into a selection sweep across the page; body copy, values and paths stay selectable.
 */
.AppShell button,
.AppShell [role='button'],
.AppShell [role='tab'] {
  user-select: none;
}

.AppShell-View {
  z-index: 1;
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  margin-left: var(--shell-sidebar-safe-left);
  overflow: hidden;
  box-sizing: border-box;
  -webkit-app-region: no-drag;
  transition: margin-left 0.2s cubic-bezier(0.32, 0.72, 0, 1);

  &.is-bleed-left {
    margin-left: 0;
  }
}
</style>
