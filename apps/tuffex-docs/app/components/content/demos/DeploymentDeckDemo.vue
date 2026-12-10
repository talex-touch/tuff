<script setup lang="ts">
import type { DeploymentDeckStage } from '@talex-touch/tuffex-fx/deployment-deck'
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useI18n } from 'vue-i18n'

const { locale } = useI18n()

const failNext = ref(false)
const stepIndex = ref(2)
const elapsed = ref(1.2)
let timer: ReturnType<typeof setInterval> | null = null

const copy = computed(() => (locale.value === 'zh'
  ? {
      redeploy: '重新部署',
      failNext: '下次构建失败',
      titles: ['初始化环境', '拉取仓库', '安装依赖', '构建产物', '发布上线'],
      logs: [
        '正在华盛顿节点 (iad1) 启动容器',
        '已检出分支 main@d3e856a',
        '正在运行 "pnpm install --frozen-lockfile"',
        '正在收集静态页面数据与资源分片…',
        '已切换生产流量至最新边缘节点',
      ],
      errLog: '类型检查失败: apps/web/src/routes.ts(42,18)',
    }
  : {
      redeploy: 'Redeploy',
      failNext: 'Fail the build next time',
      titles: ['Initializing', 'Cloning', 'Installing', 'Building', 'Deploying'],
      logs: [
        'Running build in Washington, D.C. (iad1)',
        'Checked out main@d3e856a',
        'Running "pnpm install --frozen-lockfile"',
        'Collecting page data & optimizing chunks…',
        'Edge deployment promoted to production',
      ],
      errLog: 'Type error in apps/web/src/routes.ts(42,18)',
    }))

const tones = ['info', 'primary', 'primary', 'warning', 'success'] as const
const baseDurations = [2.4, 1.2, 3.8, 4.1, 1.6]
const timestamps = ['11:54:27.231', '11:54:29.804', '11:54:31.542', '11:54:36.892', '11:54:41.015']

const stages = computed<DeploymentDeckStage[]>(() =>
  copy.value.titles.map((title, idx) => {
    const isFailedBuild = failNext.value && idx === 3 && stepIndex.value >= 3
    let status: DeploymentDeckStage['status'] = 'pending'
    if (isFailedBuild)
      status = 'error'
    else if (idx < stepIndex.value)
      status = 'success'
    else if (idx === stepIndex.value)
      status = stepIndex.value >= 4 && elapsed.value >= 2.2 ? 'success' : 'running'

    return {
      id: `stage-${idx}`,
      title,
      status,
      duration: status === 'running' ? elapsed.value : status === 'pending' ? undefined : baseDurations[idx],
      progress: status === 'running' ? Math.min(0.95, elapsed.value / 2.6) : status === 'success' ? 1 : 0,
      timestamp: timestamps[idx],
      log: isFailedBuild ? copy.value.errLog : copy.value.logs[idx],
      tone: tones[idx],
    }
  }),
)

function startRun(initialStep = 0): void {
  if (timer)
    clearInterval(timer)
  stepIndex.value = initialStep
  elapsed.value = initialStep > 0 ? 1.1 : 0.2
  timer = setInterval(() => {
    elapsed.value = Number((elapsed.value + 0.3).toFixed(1))
    if (failNext.value && stepIndex.value === 3 && elapsed.value >= 1.2) {
      if (timer)
        clearInterval(timer)
      timer = null
      return
    }
    if (elapsed.value >= 2.4) {
      if (stepIndex.value < 4) {
        stepIndex.value += 1
        elapsed.value = 0.2
      }
      else if (timer) {
        clearInterval(timer)
        timer = null
      }
    }
  }, 320)
}

onMounted(() => {
  startRun(2)
})

onBeforeUnmount(() => {
  if (timer)
    clearInterval(timer)
})
</script>

<template>
  <div class="tx-demo-deploy-deck not-prose">
    <div class="tx-demo-deploy-deck__stage">
      <TxDeploymentDeck :stages="stages" style="max-width: 420px">
        <template #actions>
          <TxButton size="sm" variant="secondary" @click="startRun(0)">
            {{ copy.redeploy }}
          </TxButton>
          <label class="tx-demo-deploy-deck__toggle">
            <TxCheckbox v-model="failNext" />
            <span>{{ copy.failNext }}</span>
          </label>
        </template>
      </TxDeploymentDeck>
    </div>
  </div>
</template>

<style scoped>
.tx-demo-deploy-deck {
  width: 100%;
}

.tx-demo-deploy-deck__stage {
  display: flex;
  justify-content: center;
  padding: 28px 16px;
  border-radius: 14px;
  background: var(--tx-fill-color-darker, rgba(0, 0, 0, 0.22));
}

.tx-demo-deploy-deck__toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--tx-text-color-secondary);
  cursor: pointer;
}
</style>
