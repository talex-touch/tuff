<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import type { PackageManager } from '~/utils/docs-install-command'
import type { FrameworkSupportStatus } from '~/data/tuffex-framework-matrix'
import {
  buildFrameworkImportSnippet,
  buildFrameworkInstallSnippet,
  getComponentFrameworkEntry,
} from '~/data/tuffex-framework-matrix'
import { useDocsFramework } from '~/composables/useDocsFramework'

const props = defineProps<{
  slug: string
}>()

const { locale, t } = useI18n()
const { framework } = useDocsFramework()
const packageManager = useState<PackageManager>('docs-install-manager', () => 'pnpm')

const localeKey = computed<'zh' | 'en'>(() => (locale.value === 'zh' ? 'zh' : 'en'))
const entry = computed(() => getComponentFrameworkEntry(props.slug))

const activeStatus = computed<FrameworkSupportStatus>(() => {
  if (!entry.value)
    return framework.value === 'vue' ? 'ready' : 'planned'
  return entry.value[framework.value]
})

const installSnippet = computed(() => buildFrameworkInstallSnippet(framework.value, packageManager.value))
const importSnippet = computed(() => (entry.value ? buildFrameworkImportSnippet(entry.value, framework.value) : ''))

const activeTargetSymbol = computed(() => {
  if (!entry.value)
    return ''
  if (framework.value === 'vue')
    return entry.value.vueExports[0] ?? ''
  if (framework.value === 'react')
    return entry.value.reactExports.join(', ')
  return entry.value.wcTags?.map(tag => `<${tag}>`).join(' ') ?? '—'
})

const statusNote = computed(() => {
  if (!entry.value)
    return ''
  if (activeStatus.value === 'unsupported')
    return localeKey.value === 'zh' ? (entry.value.notesZh ?? '') : (entry.value.notes ?? '')
  return ''
})

const copiedInstall = ref(false)
const copiedImport = ref(false)
let installTimer: ReturnType<typeof setTimeout> | null = null
let importTimer: ReturnType<typeof setTimeout> | null = null

async function copyText(text: string, which: 'install' | 'import') {
  if (!import.meta.client || !text)
    return
  try {
    await navigator.clipboard.writeText(text)
    if (which === 'install') {
      copiedInstall.value = true
      if (installTimer)
        clearTimeout(installTimer)
      installTimer = setTimeout(() => {
        copiedInstall.value = false
        installTimer = null
      }, 1500)
    }
    else {
      copiedImport.value = true
      if (importTimer)
        clearTimeout(importTimer)
      importTimer = setTimeout(() => {
        copiedImport.value = false
        importTimer = null
      }, 1500)
    }
  }
  catch {
    // Ignore clipboard rejection.
  }
}

onBeforeUnmount(() => {
  if (installTimer)
    clearTimeout(installTimer)
  if (importTimer)
    clearTimeout(importTimer)
})
</script>

<template>
  <section v-if="entry" class="docs-fw-strip not-prose" aria-label="Framework install and import">
    <p v-if="statusNote" class="docs-fw-strip__note">
      <span class="i-carbon-information docs-fw-strip__note-icon" aria-hidden="true" />
      <span>{{ statusNote }}</span>
    </p>

    <div v-else class="docs-fw-strip__snippets">
      <div class="docs-fw-strip__snippet-row">
        <span class="docs-fw-strip__snippet-label">{{ t('docs.framework.installLabel', localeKey === 'zh' ? '安装' : 'Install') }}</span>
        <code class="docs-fw-strip__code">{{ installSnippet }}</code>
        <span v-if="activeTargetSymbol" class="docs-fw-strip__symbol" :title="activeTargetSymbol">
          {{ activeTargetSymbol }}
        </span>
        <button
          type="button"
          class="docs-fw-strip__copy"
          :aria-label="copiedInstall ? t('docs.framework.copied', 'Copied') : t('docs.framework.copyInstall', 'Copy install')"
          :title="copiedInstall ? t('docs.framework.copied', 'Copied') : t('docs.framework.copyInstall', 'Copy install')"
          @click="copyText(installSnippet, 'install')"
        >
          <span :class="copiedInstall ? 'i-carbon-checkmark' : 'i-carbon-copy'" aria-hidden="true" />
        </button>
      </div>
      <div class="docs-fw-strip__snippet-row docs-fw-strip__snippet-row--multiline">
        <span class="docs-fw-strip__snippet-label">{{ t('docs.framework.importLabel', localeKey === 'zh' ? '引入' : 'Import') }}</span>
        <pre class="docs-fw-strip__pre"><code>{{ importSnippet }}</code></pre>
        <button
          type="button"
          class="docs-fw-strip__copy"
          :aria-label="copiedImport ? t('docs.framework.copied', 'Copied') : t('docs.framework.copyImport', 'Copy import')"
          :title="copiedImport ? t('docs.framework.copied', 'Copied') : t('docs.framework.copyImport', 'Copy import')"
          @click="copyText(importSnippet, 'import')"
        >
          <span :class="copiedImport ? 'i-carbon-checkmark' : 'i-carbon-copy'" aria-hidden="true" />
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.docs-fw-strip {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 12px 14px;
  border-radius: 14px;
  background: var(--docs-surface-subtle);
  box-shadow: inset 0 0 0 1px var(--docs-border-light);
  color: var(--docs-ink);
  font-size: 13px;
}

.docs-fw-strip__note {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin: 0;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--docs-surface);
  box-shadow: inset 0 0 0 1px var(--docs-border-light);
  color: var(--docs-ink-regular);
  font-size: 12px;
  line-height: 1.5;
}

.docs-fw-strip__note-icon {
  flex: none;
  margin-top: 2px;
  font-size: 14px;
  color: var(--docs-muted);
}

.docs-fw-strip__snippets {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.docs-fw-strip__snippet-row {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 6px 8px 6px 10px;
  border-radius: 9px;
  background: var(--docs-surface);
  box-shadow: inset 0 0 0 1px var(--docs-border-light);
}

.docs-fw-strip__snippet-row--multiline {
  align-items: flex-start;
}

.docs-fw-strip__snippet-label {
  flex: none;
  min-width: 44px;
  color: var(--docs-muted);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.docs-fw-strip__code,
.docs-fw-strip__pre {
  flex: 1;
  min-width: 0;
  margin: 0;
  overflow-x: auto;
  color: var(--docs-ink);
  font-family: var(--docs-mono-font);
  font-size: 12px;
  line-height: 1.55;
}

.docs-fw-strip__pre {
  white-space: pre;
}

.docs-fw-strip__symbol {
  flex: none;
  max-width: 180px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--docs-surface-subtle);
  color: var(--docs-ink-regular);
  font-family: var(--docs-mono-font);
  font-size: 11px;
}

.docs-fw-strip__copy {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--docs-ink-regular);
  cursor: pointer;
  font-size: 13px;
}

.docs-fw-strip__copy:hover {
  background: var(--docs-surface-subtle);
  color: var(--docs-ink);
}
</style>
