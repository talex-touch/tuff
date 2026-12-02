<script setup lang="ts">
import { computed, ref } from 'vue'

const { locale } = useI18n()

const showByIf = ref(true)
const visible = ref(true)

const copy = computed(() => {
  const isZh = locale.value === 'zh'
  return {
    vIfTitle: isZh ? 'v-if（无内置过渡）' : 'v-if (no built-in transition)',
    visibleTitle: isZh ? ':visible（内置过渡）' : ':visible (built-in transition)',
    toggle: isZh ? '切换' : 'Toggle',
    mounted: isZh ? '状态：已挂载' : 'Status: mounted',
    unmounted: isZh ? '状态：已卸载' : 'Status: unmounted',
    unmountedAfterLeave: isZh ? '状态：离场后卸载' : 'Status: unmounted (after leave)',
  }
})
</script>

<template>
  <div class="spinner-toggle-demo not-prose">
    <div class="spinner-toggle-demo__col">
      <div class="spinner-toggle-demo__head">
        <div class="spinner-toggle-demo__title">
          {{ copy.vIfTitle }}
        </div>
        <TxButton size="sm" @click="showByIf = !showByIf">
          {{ copy.toggle }}
        </TxButton>
      </div>
      <div class="spinner-toggle-demo__stage">
        <TxSpinner v-if="showByIf" />
        <TxSpinner v-if="showByIf" variant="spokes" />
        <span class="spinner-toggle-demo__status">
          {{ showByIf ? copy.mounted : copy.unmounted }}
        </span>
      </div>
    </div>

    <div class="spinner-toggle-demo__col">
      <div class="spinner-toggle-demo__head">
        <div class="spinner-toggle-demo__title">
          {{ copy.visibleTitle }}
        </div>
        <TxButton size="sm" @click="visible = !visible">
          {{ copy.toggle }}
        </TxButton>
      </div>
      <div class="spinner-toggle-demo__stage">
        <TxSpinner :visible="visible" />
        <TxSpinner variant="spokes" :visible="visible" />
        <span class="spinner-toggle-demo__status">
          {{ visible ? copy.mounted : copy.unmountedAfterLeave }}
        </span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.spinner-toggle-demo {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 16px;
  align-items: start;
}

.spinner-toggle-demo__col {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.spinner-toggle-demo__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.spinner-toggle-demo__title {
  font-size: 13px;
  font-weight: 600;
}

.spinner-toggle-demo__stage {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 28px;
}

.spinner-toggle-demo__status {
  font-size: 12px;
  color: var(--tx-text-color-secondary, #909399);
}
</style>
