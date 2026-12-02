<script setup lang="ts">
import { computed, onBeforeUnmount, reactive } from 'vue'

const { locale } = useI18n()

const loading = reactive({
  expand: false,
  replace: false,
})

const timers = new Map<keyof typeof loading, ReturnType<typeof setTimeout>>()

const copy = computed(() => {
  const isZh = locale.value === 'zh'
  return {
    ring: isZh ? '默认 (ring)' : 'Default (ring)',
    spokes: isZh ? '径向射线 (spokes)' : 'Radial spokes (spokes)',
    buttonHint: isZh ? '点击体验按钮内嵌加载' : 'Click to try Spinner-in-Button',
    save: isZh ? '保存' : 'Save',
    saveChanges: isZh ? '保存当前修改' : 'Save Changes',
  }
})

function trigger(key: keyof typeof loading) {
  if (loading[key])
    return
  loading[key] = true
  const prev = timers.get(key)
  if (prev)
    clearTimeout(prev)
  timers.set(key, setTimeout(() => {
    loading[key] = false
    timers.delete(key)
  }, 1400))
}

onBeforeUnmount(() => {
  for (const timer of timers.values())
    clearTimeout(timer)
  timers.clear()
})
</script>

<template>
  <div class="spinner-basic-demo not-prose">
    <div class="spinner-basic-demo__variants">
      <div class="spinner-basic-demo__cell">
        <TxSpinner :size="20" />
        <span class="spinner-basic-demo__label">{{ copy.ring }}</span>
      </div>
      <div class="spinner-basic-demo__cell">
        <TxSpinner variant="spokes" :size="20" />
        <span class="spinner-basic-demo__label">{{ copy.spokes }}</span>
      </div>
    </div>

    <div class="spinner-basic-demo__interactive">
      <span class="spinner-basic-demo__label">{{ copy.buttonHint }}</span>
      <div class="tuff-demo-row">
        <TxButton
          variant="primary"
          spinner-variant="spokes"
          :loading="loading.expand"
          @click="trigger('expand')"
        >
          {{ copy.saveChanges }}
        </TxButton>
        <TxButton
          variant="secondary"
          icon="i-carbon-save"
          spinner-variant="spokes"
          :loading="loading.replace"
          @click="trigger('replace')"
        >
          {{ copy.save }}
        </TxButton>
      </div>
    </div>
  </div>
</template>

<style scoped>
.spinner-basic-demo {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.spinner-basic-demo__variants {
  display: flex;
  flex-wrap: wrap;
  gap: 24px;
  align-items: center;
}

.spinner-basic-demo__cell {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: var(--tx-text-color-primary, #303133);
}

.spinner-basic-demo__interactive {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.spinner-basic-demo__label {
  font-size: 12px;
  color: var(--tx-text-color-secondary, #909399);
}
</style>
