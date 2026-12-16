<script lang="ts" setup>
import type { IPlatform, ITouchPlugin } from '@talex-touch/utils/plugin'
import type { TuffEvent } from '@talex-touch/utils/transport/event/types'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import { PluginEvents } from '@talex-touch/utils/transport/events'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { TxMarkdownView } from '@talex-touch/tuffex/markdown-view'
import OSIcon from '~/components/icon/OSIcon.vue'

const pluginGetReadmeEvent: TuffEvent<{ name: string }, string> =
  (
    PluginEvents.api as typeof PluginEvents.api & {
      getReadme?: TuffEvent<{ name: string }, string>
    }
  ).getReadme ?? defineRawEvent<{ name: string }, string>('plugin:api:get-readme')

const props = defineProps<{
  plugin: ITouchPlugin
}>()

const { t } = useI18n()
const transport = useTuffTransport()
const lazyReadme = ref('')
let readmeRequestVersion = 0

watch(
  () => [props.plugin?.name, props.plugin?.readme] as const,
  async ([name, inlineReadme]) => {
    const version = ++readmeRequestVersion
    if (inlineReadme) {
      lazyReadme.value = inlineReadme
      return
    }
    lazyReadme.value = ''
    if (!name) return
    try {
      const fetched = await transport.send(pluginGetReadmeEvent, { name })
      if (version === readmeRequestVersion && typeof fetched === 'string') {
        lazyReadme.value = fetched
      }
    } catch {
      // Fallback gracefully when plugin has no README or handler is unavailable.
    }
  },
  { immediate: true }
)

const platforms = computed<IPlatform>(() => props.plugin?.platforms || {})
const readme = computed<string>(() => props.plugin?.readme || lazyReadme.value)
</script>

<template>
  <div class="PluginOverview w-full">
    <!-- Environment Cards -->
    <div v-if="platforms && Object.keys(platforms).length" class="glass-card mb-6">
      <div class="card-header">
        <i class="i-ri-computer-line" />
        <h3>{{ t('plugin.overview.environment') }}</h3>
      </div>
      <div class="platform-grid">
        <div
          v-for="(platform, platformName) in platforms"
          :key="platformName"
          class="platform-card"
          :class="{ enabled: platform?.enable }"
        >
          <OSIcon class="platform-icon" :os="platformName" />
          <span class="platform-name">{{ platformName }}</span>
          <div class="platform-status" :class="{ enabled: platform?.enable }">
            <div class="status-indicator" />
          </div>
          <div v-if="platform?.enable" class="platform-tags">
            <span v-for="tag in platform.os" :key="tag" class="tag">{{ tag }}</span>
            <span v-for="tag in platform.arch" :key="tag" class="tag arch">{{ tag }}</span>
          </div>
        </div>
      </div>
    </div>

    <!-- Documentation -->
    <template v-if="readme">
      <div class="card-header">
        <i class="i-ri-file-text-line" />
        <h3>{{ t('plugin.overview.documentation') }}</h3>
      </div>
      <div class="readme-content">
        <TxMarkdownView :content="readme" theme="auto" />
      </div>
    </template>
  </div>
</template>

<style lang="scss" scoped>
.PluginOverview {
  box-sizing: border-box;
  width: 100%;
}

.card-header {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  margin-bottom: 1.5rem;

  i {
    font-size: 1.25rem;
    color: var(--tx-color-primary);
  }

  h3 {
    margin: 0;
    font-size: 1.125rem;
    font-weight: 600;
    color: var(--tx-text-color-primary);
  }
}

.platform-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 1rem;
}

.platform-card {
  background: rgba(var(--tx-fill-color-rgb), 0.6);
  border: 1px solid rgba(var(--tx-border-color-rgb), 0.3);
  border-radius: 12px;
  padding: 1rem;
  transition: all 0.3s ease;
  display: flex;
  flex-direction: column;
  gap: 0.75rem;

  &.enabled {
    border-color: rgba(var(--tx-color-success-rgb), 0.3);
    background: rgba(var(--tx-color-success-rgb), 0.05);
  }

  &:not(.enabled) {
    opacity: 0.6;
  }
}

.platform-name {
  font-weight: 500;
  text-transform: capitalize;
  color: var(--tx-text-color-primary);
}

.platform-status {
  display: flex;
  align-items: center;
  gap: 0.5rem;

  .status-indicator {
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: var(--tx-color-info);
  }

  &.enabled .status-indicator {
    background: var(--tx-color-success);
    animation: pulse 2s infinite;
  }
}

.platform-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 0.375rem;

  .tag {
    background: rgba(var(--tx-color-primary-rgb), 0.1);
    color: var(--tx-color-primary);
    font-size: 0.625rem;
    font-weight: 500;
    padding: 0.25rem 0.5rem;
    border-radius: 6px;
    border: 1px solid rgba(var(--tx-color-primary-rgb), 0.2);

    &.arch {
      background: rgba(var(--tx-color-info-rgb), 0.1);
      color: var(--tx-color-info);
      border-color: rgba(var(--tx-color-info-rgb), 0.2);
    }
  }
}

.readme-content {
  position: relative;
  background: var(--tx-fill-color);
  border: 1px solid rgba(var(--tx-border-color-rgb), 0.3);
  border-radius: 12px;
  padding: 1.25rem 1.5rem;
  box-sizing: border-box;

  &::before {
    content: '';
    position: absolute;
    top: 0;
    left: 0;
    right: 0;
    height: 120px;
    opacity: 0.18;
    filter: blur(20px);
    background: linear-gradient(to bottom, var(--tx-color-primary-light-7) 0%, transparent 100%);
    border-radius: 12px 12px 0 0;
    pointer-events: none;
  }

  :deep(.tx-markdown-view) {
    position: relative;
    z-index: 1;
    color: var(--tx-text-color-primary);

    .markdown-body {
      background: transparent;
      color: inherit;
    }
  }
}

@keyframes pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.5;
  }
}
</style>
