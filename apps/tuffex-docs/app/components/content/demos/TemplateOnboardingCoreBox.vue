<script setup lang="ts">
// The small CoreBox window the Onboarding template draws twice: in the live
// preview column and on the last step. `dark` / `light` force its theme
// whatever the page's, so the Theme preference shows up here. Decorative: the
// template states every setting it reflects in text beside it.
//
// Forced through `data-theme`, not the `.dark` class: tuffex swaps its tokens
// for either, but the class would also switch UnoCSS `dark:` variants and
// match the site's own `.dark …` rules inside the window.
defineProps<{
  placeholder: string
  keys: string
  rows: Array<{ title: string, kind: string, icon: string }>
  dark?: boolean
  light?: boolean
}>()
</script>

<template>
  <!-- `data-theme="dark"` swaps the tuffex tokens for this subtree; a forced
       light window on a dark page swaps ink and surface below instead, since
       no token block restores light values under a dark page. -->
  <div
    class="h-[164px] w-full rounded-[14px] text-xs text-[var(--mini-ink)] [--mini-surface:var(--tx-bg-color)] [--mini-ink:var(--tx-text-color-primary)] [--mini-muted:var(--tx-text-color-secondary)] [--mini-line:var(--tx-border-color-lighter)] [box-shadow:0_0_0_1px_color-mix(in_srgb,var(--mini-ink)_12%,transparent),var(--tx-elevation-4,4px_8px_24px_rgba(0,0,0,0.08))]"
    :class="dark
      ? '[color-scheme:dark]'
      : light
        ? '[color-scheme:light] [.dark_&]:[--mini-surface:var(--tx-text-color-primary)] [.dark_&]:[--mini-ink:var(--tx-bg-color)] [.dark_&]:[--mini-muted:color-mix(in_srgb,var(--tx-bg-color)_55%,var(--tx-text-color-primary))] [.dark_&]:[--mini-line:color-mix(in_srgb,var(--tx-bg-color)_12%,transparent)]'
        : ''"
    :data-theme="dark ? 'dark' : light ? 'light' : undefined"
    aria-hidden="true"
  >
    <TxGlassSurface width="100%" height="100%" :border-radius="14" :blur="12" :saturation="1.4">
      <div class="flex h-full w-full flex-col rounded-[inherit] bg-[color-mix(in_srgb,var(--mini-surface)_80%,transparent)]">
        <div class="flex h-10 shrink-0 items-center gap-2 px-3 [box-shadow:inset_0_-1px_0_var(--mini-line)]">
          <TxIconChip :size="18" :radius="5" tone="ink" :font-size="10">
            T
          </TxIconChip>
          <span class="min-w-0 flex-1 truncate text-[13px] text-[var(--mini-muted)]">{{ placeholder }}</span>
          <span class="shrink-0 font-mono text-[11px] text-[var(--mini-muted)]">{{ keys }}</span>
        </div>
        <ul class="m-0 list-none p-1.5">
          <li
            v-for="(row, index) in rows"
            :key="row.title"
            class="flex h-[34px] items-center gap-2 rounded-lg px-2"
            :class="index === 0 ? 'bg-[color-mix(in_srgb,var(--tx-color-primary)_16%,transparent)]' : ''"
          >
            <i :class="row.icon" class="shrink-0 text-sm text-[var(--mini-muted)]" />
            <span class="min-w-0 flex-1 truncate">{{ row.title }}</span>
            <span class="text-[11px] text-[var(--mini-muted)]">{{ row.kind }}</span>
          </li>
        </ul>
      </div>
    </TxGlassSurface>
  </div>
</template>
