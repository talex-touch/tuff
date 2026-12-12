<script setup lang="ts">
import { buildTuffexV1Registry, validateTuffexV1Markup } from '@tuffex-v1-machines'
import { computed, ref } from 'vue'

definePageMeta({
  layout: false,
})

useHead({
  title: 'TuffEx 1.0 Preview — Architecture, 64 Core Components & Migration Matrix',
  meta: [
    {
      name: 'description',
      content: 'Isolated TuffEx 1.0 incubation preview featuring the 64-component shared-engine registry, live AI markup guardrail validator, and 0.x to 1.0 migration matrix.',
    },
  ],
})

const registry = buildTuffexV1Registry()

const search = ref('')
const activeCategory = ref<string>('all')
const activeSurface = ref<'all' | 'content' | 'chrome'>('all')
const playgroundSource = ref(`<TxCard surface="solid">
  <TxHeading size="lg">TuffEx 1.0</TxHeading>
  <TxButton variant="primary" size="md">Launch</TxButton>
</TxCard>`)

const categories = computed(() => {
  const unique = new Set(registry.components.map(component => component.category))
  return ['all', ...Array.from(unique).sort()]
})

const filteredComponents = computed(() => {
  const query = search.value.trim().toLowerCase()
  return registry.components.filter((component) => {
    if (activeCategory.value !== 'all' && component.category !== activeCategory.value)
      return false
    if (activeSurface.value !== 'all' && component.surfaceRole !== activeSurface.value)
      return false
    if (!query)
      return true
    return (
      component.name.toLowerCase().includes(query)
      || component.tagName.toLowerCase().includes(query)
      || component.category.toLowerCase().includes(query)
      || component.parts.some(part => part.toLowerCase().includes(query))
    )
  })
})

const validationResult = computed(() => validateTuffexV1Markup(playgroundSource.value))

const migrationRows = [
  {
    legacyPkg: '@talex-touch/tuffex-core@0.3.2',
    v1Target: '@talex-touch/tuffex-v1-tokens + styles + machines',
    status: 'L0 Ready',
    notes: 'W3C DTCG tokens, 12 pure data-attr CSS layers, 64 headless machines & MCP guardrail engine.',
  },
  {
    legacyPkg: '@talex-touch/tuffex@0.9.15',
    v1Target: '@talex-touch/tuffex-v1-vue@1.0.0-alpha.0',
    status: 'Core 64 Ready',
    notes: '0.x stays frozen in maintenance; v1 Vue requires subpath export parity before switching consumers.',
  },
  {
    legacyPkg: '@talex-touch/tuffex-react@0.3.2',
    v1Target: '@talex-touch/tuffex-v1-react@1.0.0-alpha.0',
    status: 'Core 64 Ready',
    notes: 'Pure React 18/19 shell with zero @vue/reactivity runtime dependency.',
  },
  {
    legacyPkg: '@talex-touch/tuffex-wc@0.3.2',
    v1Target: '@talex-touch/tuffex-v1-wc@1.0.0-alpha.0',
    status: 'Core 64 Ready',
    notes: 'Native Shadow DOM Custom Elements v1 with adoptedStyleSheets (zero Vue/React runtime).',
  },
  {
    legacyPkg: '@talex-touch/tuffex-fx@0.9.15',
    v1Target: 'Vertical bridge (pending L2)',
    status: '0.x Published',
    notes: 'Now wired into the 0.x npm publish chain ahead of tuffex-wc; FX shaders/refraction migrate in L2.',
  },
  {
    legacyPkg: '@talex-touch/tuffex-ai@0.9.15',
    v1Target: 'Vertical bridge (pending L2)',
    status: '0.x Published',
    notes: 'Chat, streaming, reasoning, and tool-call surfaces; scheduled after core 64 consumer adoption.',
  },
  {
    legacyPkg: '@talex-touch/tuffex-charts@0.9.15',
    v1Target: 'Vertical bridge (pending L2)',
    status: '0.x Published',
    notes: 'D3/ECharts visualization layer; decoupled from L0 core bundle.',
  },
  {
    legacyPkg: '@talex-touch/tuffex-editors@0.9.15',
    v1Target: 'Vertical bridge (pending L2)',
    status: '0.x Published',
    notes: 'CodeMirror & Markdown editors; kept in dedicated vertical package.',
  },
  {
    legacyPkg: '@talex-touch/tuffex-terminal@0.9.15',
    v1Target: 'Vertical bridge (pending L2)',
    status: '0.x Published',
    notes: 'xterm.js terminal wrapper; kept in dedicated vertical package.',
  },
] as const
</script>

<template>
  <div class="v1-preview">
    <header class="v1-header">
      <div class="v1-header__inner">
        <div class="v1-brand">
          <span class="v1-badge">TuffEx 1.0 Incubation</span>
          <span class="v1-version">schema {{ registry.schemaVersion }} · {{ registry.count }} core components</span>
        </div>
        <nav class="v1-nav" aria-label="TuffEx documentation links">
          <NuxtLink to="/en" class="v1-nav__link">
            0.x Docs (EN)
          </NuxtLink>
          <NuxtLink to="/zh" class="v1-nav__link">
            0.x 文档 (ZH)
          </NuxtLink>
        </nav>
      </div>
    </header>

    <main class="v1-main">
      <section class="v1-hero">
        <h1 class="v1-hero__title">
          TuffEx 1.0 Shared-Engine Preview
        </h1>
        <p class="v1-hero__desc">
          Isolated preview workspace for <code>packages/tuffex-v1/*</code>. Runs with zero 0.x CSS coupling so Vue 3,
          React 19, and Shadow DOM Web Components parity can be inspected safely alongside frozen 0.x docs.
        </p>
        <div class="v1-stats">
          <div class="v1-stat">
            <span class="v1-stat__value">{{ registry.count }}</span>
            <span class="v1-stat__label">Core Components (3-Framework Parity)</span>
          </div>
          <div class="v1-stat">
            <span class="v1-stat__value">0</span>
            <span class="v1-stat__label">Runtime Deps in L0 (Tokens / Styles / Machines)</span>
          </div>
          <div class="v1-stat">
            <span class="v1-stat__value">5</span>
            <span class="v1-stat__label">0.x Vertical Packages in Publish Chain</span>
          </div>
        </div>
      </section>

      <section class="v1-section">
        <div class="v1-section__head">
          <h2>0.x → 1.0 Convergence &amp; Vertical Mapping</h2>
          <p>Exact package boundaries separating active 0.x production consumers from incubating 1.0 packages.</p>
        </div>
        <div class="v1-table-wrap">
          <table class="v1-table">
            <thead>
              <tr>
                <th>Active 0.x Package</th>
                <th>TuffEx 1.0 Target</th>
                <th>Status</th>
                <th>Migration Notes</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in migrationRows" :key="row.legacyPkg">
                <td><code>{{ row.legacyPkg }}</code></td>
                <td><code>{{ row.v1Target }}</code></td>
                <td><span class="v1-pill">{{ row.status }}</span></td>
                <td>{{ row.notes }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      <section class="v1-section">
        <div class="v1-section__head">
          <h2>Live AI Guardrail &amp; MCP Markup Validator</h2>
          <p>Backed directly by <code>validateTuffexV1Markup()</code> from <code>@talex-touch/tuffex-v1-machines</code>.</p>
        </div>
        <div class="v1-playground">
          <textarea
            v-model="playgroundSource"
            class="v1-textarea"
            rows="6"
            spellcheck="false"
            aria-label="TuffEx 1.0 markup snippet"
          />
          <div class="v1-diagnostics">
            <div class="v1-diagnostics__status" :class="validationResult.valid ? 'is-ok' : 'is-err'">
              {{ validationResult.valid ? 'Valid TuffEx 1.0 markup' : 'Guardrail violations detected' }}
            </div>
            <p v-if="validationResult.diagnostics.length === 0" class="v1-diagnostics__empty">
              0 errors, 0 warnings. Try adding <code>&lt;style&gt;</code>, a hex color like <code>#ff0000</code>, or
              <code>surface="refraction"</code> on <code>&lt;TxCard&gt;</code> to inspect guardrails.
            </p>
            <ul v-else class="v1-diagnostics__list">
              <li
                v-for="(diag, index) in validationResult.diagnostics"
                :key="`${diag.rule}-${index}`"
                class="v1-diagnostics__item"
                :class="`is-${diag.severity}`"
              >
                <strong>[{{ diag.severity }} · {{ diag.rule }}]</strong>
                <span>{{ diag.message }}</span>
              </li>
            </ul>
          </div>
        </div>
      </section>

      <section class="v1-section">
        <div class="v1-section__head">
          <h2>64-Component Core Registry ({{ filteredComponents.length }} / {{ registry.count }})</h2>
          <p>Live metadata from <code>buildTuffexV1Registry()</code> with structural <code>chrome</code> vs <code>content</code> surface roles.</p>
        </div>

        <div class="v1-controls">
          <input
            v-model="search"
            type="search"
            class="v1-search"
            placeholder="Filter by component name, tag, category, or part…"
            aria-label="Filter TuffEx 1.0 components"
          >
          <div class="v1-filter-row">
            <button
              v-for="role in (['all', 'content', 'chrome'] as const)"
              :key="role"
              type="button"
              class="v1-chip"
              :class="{ 'is-active': activeSurface === role }"
              @click="activeSurface = role"
            >
              surface: {{ role }}
            </button>
          </div>
          <div class="v1-filter-row">
            <button
              v-for="cat in categories"
              :key="cat"
              type="button"
              class="v1-chip"
              :class="{ 'is-active': activeCategory === cat }"
              @click="activeCategory = cat"
            >
              {{ cat }}
            </button>
          </div>
        </div>

        <div class="v1-grid">
          <article v-for="component in filteredComponents" :key="component.name" class="v1-card">
            <div class="v1-card__top">
              <strong>{{ component.name }}</strong>
              <span class="v1-role" :class="`v1-role--${component.surfaceRole}`">
                {{ component.surfaceRole }}
              </span>
            </div>
            <div class="v1-card__meta">
              <code>&lt;{{ component.tagName }}&gt;</code>
              <span>{{ component.category }}</span>
            </div>
            <div v-if="component.parts.length" class="v1-card__parts">
              parts: {{ component.parts.join(', ') }}
            </div>
          </article>
        </div>
      </section>
    </main>
  </div>
</template>

<style scoped>
.v1-preview {
  min-height: 100vh;
  background: #0b0c10;
  color: #f4f4f5;
  font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', sans-serif;
  line-height: 1.5;
}

.v1-header {
  position: sticky;
  top: 0;
  z-index: 20;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(11, 12, 16, 0.88);
  backdrop-filter: blur(12px);
}

.v1-header__inner {
  max-width: 1120px;
  margin: 0 auto;
  padding: 14px 24px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
}

.v1-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.v1-badge {
  display: inline-flex;
  align-items: center;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(167, 139, 250, 0.45);
  background: rgba(139, 92, 246, 0.18);
  color: #ddd6fe;
  font-size: 12px;
  font-weight: 600;
}

.v1-version {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.62);
}

.v1-nav {
  display: flex;
  gap: 10px;
}

.v1-nav__link {
  padding: 6px 12px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  color: rgba(255, 255, 255, 0.86);
  font-size: 13px;
  text-decoration: none;
}

.v1-nav__link:hover {
  background: rgba(255, 255, 255, 0.08);
  color: #fff;
}

.v1-main {
  max-width: 1120px;
  margin: 0 auto;
  padding: 40px 24px 72px;
  display: flex;
  flex-direction: column;
  gap: 44px;
}

.v1-hero__title {
  margin: 0;
  font-size: 32px;
  font-weight: 600;
  letter-spacing: -0.02em;
}

.v1-hero__desc {
  margin: 12px 0 0;
  max-width: 760px;
  color: rgba(255, 255, 255, 0.68);
  font-size: 14px;
}

.v1-stats {
  margin-top: 24px;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 14px;
}

.v1-stat {
  padding: 16px 18px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.03);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.v1-stat__value {
  font-size: 26px;
  font-weight: 700;
  color: #fff;
}

.v1-stat__label {
  font-size: 12px;
  color: rgba(255, 255, 255, 0.6);
}

.v1-section {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.v1-section__head h2 {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
}

.v1-section__head p {
  margin: 6px 0 0;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.6);
}

.v1-table-wrap {
  overflow-x: auto;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.02);
}

.v1-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
}

.v1-table th,
.v1-table td {
  padding: 12px 14px;
  text-align: left;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  vertical-align: top;
}

.v1-table th {
  color: rgba(255, 255, 255, 0.6);
  font-weight: 500;
}

.v1-pill {
  display: inline-flex;
  padding: 2px 8px;
  border-radius: 999px;
  background: rgba(56, 189, 248, 0.16);
  border: 1px solid rgba(56, 189, 248, 0.32);
  color: #bae6fd;
  font-size: 11px;
  white-space: nowrap;
}

.v1-playground {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(300px, 1fr));
  gap: 16px;
}

.v1-textarea {
  width: 100%;
  padding: 14px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.04);
  color: #f4f4f5;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 13px;
  resize: vertical;
}

.v1-diagnostics {
  padding: 16px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.03);
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.v1-diagnostics__status {
  font-size: 13px;
  font-weight: 600;
}

.v1-diagnostics__status.is-ok {
  color: #34d399;
}

.v1-diagnostics__status.is-err {
  color: #fca5a5;
}

.v1-diagnostics__empty {
  margin: 0;
  font-size: 13px;
  color: rgba(255, 255, 255, 0.62);
}

.v1-diagnostics__list {
  margin: 0;
  padding-left: 18px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
}

.v1-diagnostics__item.is-error {
  color: #fecaca;
}

.v1-diagnostics__item.is-warning {
  color: #fef08a;
}

.v1-controls {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.v1-search {
  width: 100%;
  max-width: 420px;
  height: 40px;
  padding: 0 14px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.05);
  color: #fff;
  font: inherit;
  font-size: 13px;
}

.v1-filter-row {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.v1-chip {
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.04);
  color: rgba(255, 255, 255, 0.78);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.v1-chip.is-active {
  border-color: rgba(167, 139, 250, 0.7);
  background: rgba(139, 92, 246, 0.24);
  color: #fff;
}

.v1-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 12px;
}

.v1-card {
  padding: 14px;
  border-radius: 12px;
  border: 1px solid rgba(255, 255, 255, 0.1);
  background: rgba(255, 255, 255, 0.03);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.v1-card__top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 14px;
}

.v1-card__meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.6);
}

.v1-card__parts {
  font-size: 11px;
  color: rgba(255, 255, 255, 0.45);
  word-break: break-word;
}

.v1-role {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 600;
  text-transform: uppercase;
}

.v1-role--content {
  background: rgba(52, 211, 153, 0.14);
  color: #a7f3d0;
}

.v1-role--chrome {
  background: rgba(167, 139, 250, 0.2);
  color: #ddd6fe;
}

code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 0.9em;
}
</style>
