<script setup lang="ts">
import { computed, onBeforeUnmount, reactive } from 'vue'

const props = withDefaults(defineProps<{
  loadingLabel?: string
  idleLabel?: string
}>(), {
  loadingLabel: '',
  idleLabel: '',
})

const { locale } = useI18n()

type DemoKey = 'short' | 'long' | 'ring' | 'icon' | 'sync' | 'circle'

const loadingState = reactive<Record<DemoKey, boolean>>({
  short: false,
  long: false,
  ring: false,
  icon: false,
  sync: false,
  circle: false,
})

const timers = new Map<DemoKey, ReturnType<typeof setTimeout>>()

const labels = computed(() => {
  const isZh = locale.value === 'zh'
  return {
    expandTitle: isZh ? '无图标展开（弹簧顺滑撑开）' : 'Text-only expand (spring morph)',
    iconTitle: isZh ? '带图标原地变形（零宽度跳动）' : 'Leading-icon in-place morph (zero width jump)',
    save: isZh ? '保存' : 'Save',
    saveChanges: isZh ? '保存当前修改' : 'Save Changes',
    syncConfig: isZh ? '同步配置' : 'Sync Config',
    loading: props.loadingLabel || (isZh ? '加载中' : 'Loading'),
    idle: props.idleLabel || (isZh ? '点击加载' : 'Click to load'),
    edit: isZh ? '编辑' : 'Edit',
  }
})

function trigger(key: DemoKey, duration = 1400) {
  if (loadingState[key])
    return
  loadingState[key] = true
  const prev = timers.get(key)
  if (prev)
    clearTimeout(prev)
  timers.set(key, setTimeout(() => {
    loadingState[key] = false
    timers.delete(key)
  }, duration))
}

onBeforeUnmount(() => {
  for (const timer of timers.values())
    clearTimeout(timer)
  timers.clear()
})
</script>

<template>
  <div class="btn-loading-demo not-prose">
    <div class="btn-loading-demo__group">
      <div class="btn-loading-demo__caption">
        {{ labels.expandTitle }}
      </div>
      <div class="tuff-demo-row">
        <TxButton
          variant="primary"
          spinner-variant="spokes"
          :loading="loadingState.short"
          @click="trigger('short')"
        >
          {{ labels.save }}
        </TxButton>
        <TxButton
          variant="primary"
          spinner-variant="spokes"
          :loading="loadingState.long"
          @click="trigger('long')"
        >
          {{ labels.saveChanges }}
        </TxButton>
        <TxButton
          variant="secondary"
          :loading="loadingState.ring"
          @click="trigger('ring')"
        >
          {{ loadingState.ring ? labels.loading : labels.idle }}
        </TxButton>
      </div>
    </div>

    <div class="btn-loading-demo__group">
      <div class="btn-loading-demo__caption">
        {{ labels.iconTitle }}
      </div>
      <div class="tuff-demo-row">
        <TxButton
          variant="primary"
          icon="i-carbon-save"
          spinner-variant="spokes"
          :loading="loadingState.icon"
          @click="trigger('icon')"
        >
          {{ labels.save }}
        </TxButton>
        <TxButton
          variant="secondary"
          icon="i-carbon-cloud-upload"
          spinner-variant="spokes"
          :loading="loadingState.sync"
          @click="trigger('sync')"
        >
          {{ labels.syncConfig }}
        </TxButton>
        <TxButton
          circle
          icon="i-carbon-edit"
          spinner-variant="spokes"
          :loading="loadingState.circle"
          :aria-label="labels.edit"
          @click="trigger('circle')"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
.btn-loading-demo {
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.btn-loading-demo__group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.btn-loading-demo__caption {
  font-size: 12px;
  color: var(--tx-text-color-secondary, #909399);
}
</style>
