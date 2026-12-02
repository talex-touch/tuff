<script setup lang="ts">
import { computed, ref } from 'vue'
import DemoStage from '~/components/docs/DemoStage.vue'

const { locale } = useI18n()
const animating = ref(false)
const movingForFallback = ref(false)
const waitingForStopTransition = ref(false)
const activeStopTransitionCount = ref(0)

const labels = computed(() => {
  if (locale.value === 'zh') {
    return {
      start: '开始运动',
      stop: '停止运动',
      scrollHint: '↓ 可滚动内容',
      line: (i: number) => `第 ${i} 行内容 — 用于演示滚动`,
      noFallback: '无降级',
      withFallback: '有降级',
      hint: {
        idle: '静止状态 — 所有模式正常渲染',
        moving: '综合运动中 (缩放 + 宽高 + 位移 + 旋转)',
      },
    }
  }
  return {
    start: 'Start Motion',
    stop: 'Stop Motion',
    scrollHint: '↓ Scrollable content',
    line: (i: number) => `Line ${i} — scrollable demo content`,
    noFallback: 'No fallback',
    withFallback: 'With fallback',
    hint: {
      idle: 'Idle — all modes render normally',
      moving: 'Combined motion (scale + size + translate + rotate)',
    },
  }
})

type Mode = 'blur' | 'glass' | 'refraction'

interface CardDef {
  mode: Mode
  fallback: boolean
}

const cards = computed<CardDef[]>(() => [
  { mode: 'blur', fallback: false },
  { mode: 'blur', fallback: true },
  { mode: 'glass', fallback: false },
  { mode: 'glass', fallback: true },
  { mode: 'refraction', fallback: false },
  { mode: 'refraction', fallback: true },
])

function cardLabel(card: CardDef) {
  const tag = card.fallback ? labels.value.withFallback : labels.value.noFallback
  const modeNames: Record<Mode, string> = { blur: 'Blur', glass: 'Glass', refraction: 'Refraction' }
  return `${modeNames[card.mode]} — ${tag}`
}

function finalizeFallbackStop() {
  waitingForStopTransition.value = false
  activeStopTransitionCount.value = 0
  movingForFallback.value = false
}

function startMotion() {
  waitingForStopTransition.value = false
  activeStopTransitionCount.value = 0
  movingForFallback.value = true
  animating.value = true
}

function stopMotion() {
  animating.value = false
  waitingForStopTransition.value = true
  activeStopTransitionCount.value = cards.value.length
  if (activeStopTransitionCount.value === 0) {
    finalizeFallbackStop()
  }
}

function handleMotionToggle() {
  if (animating.value) {
    stopMotion()
    return
  }
  startMotion()
}

function handleMoverTransitionEnd(event: TransitionEvent) {
  if (!waitingForStopTransition.value)
    return
  if (event.target !== event.currentTarget)
    return
  if (event.propertyName !== 'transform')
    return
  if (activeStopTransitionCount.value <= 0)
    return
  activeStopTransitionCount.value -= 1
  if (activeStopTransitionCount.value === 0)
    finalizeFallbackStop()
}
</script>

<template>
  <DemoStage
    default-backdrop="aurora"
    :min-height="420"
    padding="52px 20px 22px"
    align="stretch"
    class="sf-fb"
  >
    <template #header>
      <div class="sf-fb__controls">
        <TxButton size="sm" @click="handleMotionToggle">
          {{ animating ? labels.stop : labels.start }}
        </TxButton>
        <span class="sf-fb__hint">
          {{ animating ? labels.hint.moving : labels.hint.idle }}
        </span>
      </div>
    </template>

    <div class="sf-fb__grid">
      <div
        v-for="(card, idx) in cards"
        :key="idx"
        class="sf-fb__col"
      >
        <span
          class="sf-fb__tag"
          :class="card.fallback ? 'sf-fb__tag--good' : 'sf-fb__tag--bad'"
        >
          {{ card.fallback ? labels.withFallback : labels.noFallback }}
        </span>

        <div
          class="sf-fb__mover"
          :class="{ 'sf-fb__mover--moving': animating }"
          @transitionend="handleMoverTransitionEnd"
          @transitioncancel="handleMoverTransitionEnd"
        >
          <TxBaseSurface
            :mode="card.mode"
            :blur="12"
            :saturation="1.8"
            :moving="card.fallback ? movingForFallback : false"
            :auto-detect="false"
            fallback-mode="mask"
            :fallback-mask-opacity="0.32"
            :settle-delay="200"
            :radius="14"
            class="sf-fb__card"
          >
            <div class="sf-fb__card-header">
              {{ cardLabel(card) }}
            </div>
            <div class="sf-fb__card-scroll">
              <p class="sf-fb__scroll-hint">
                {{ labels.scrollHint }}
              </p>
              <p v-for="i in 10" :key="i" class="sf-fb__scroll-line">
                {{ labels.line(i) }}
              </p>
            </div>
          </TxBaseSurface>
        </div>
      </div>
    </div>
  </DemoStage>
</template>

<style scoped>
.sf-fb__controls {
  display: flex;
  align-items: center;
  gap: 12px;
}

.sf-fb__hint {
  font-size: 12px;
  color: var(--demo-stage-ink);
  text-shadow: var(--demo-stage-text-shadow);
  font-weight: 500;
}

.sf-fb__grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin-top: 8px;
}

@media (min-width: 900px) {
  .sf-fb__grid {
    grid-template-columns: 1fr 1fr 1fr;
  }
}

@media (max-width: 540px) {
  .sf-fb__grid {
    grid-template-columns: 1fr;
  }
}

.sf-fb__col {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.sf-fb__tag {
  font-size: 10px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 20px;
  width: fit-content;
  letter-spacing: 0.3px;
}

.sf-fb__tag--bad {
  background: color-mix(in srgb, var(--tx-color-danger, #f56c6c) 18%, var(--tx-bg-color-overlay, #ffffff));
  color: var(--tx-color-danger, #f56c6c);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-danger, #f56c6c) 32%, transparent);
}

.sf-fb__tag--good {
  background: color-mix(in srgb, var(--tx-color-success, #67c23a) 18%, var(--tx-bg-color-overlay, #ffffff));
  color: var(--tx-color-success, #67c23a);
  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--tx-color-success, #67c23a) 32%, transparent);
}

.sf-fb__mover {
  transition:
    transform 1.4s cubic-bezier(0.22, 1, 0.36, 1),
    width 1.4s cubic-bezier(0.22, 1, 0.36, 1),
    height 1.4s cubic-bezier(0.22, 1, 0.36, 1);
  transform: translateX(0) translateY(0) scale(1) rotate(0deg);
}

.sf-fb__mover--moving {
  transform: translateX(16px) translateY(-10px) scale(0.92) rotate(2.5deg);
}

.sf-fb__card {
  display: flex;
  flex-direction: column;
  overflow: hidden;
  width: 100%;
  min-height: 180px;
}

.sf-fb__card-header {
  padding: 8px 12px;
  font-weight: 600;
  font-size: 11px;
  border-bottom: 1px solid color-mix(in srgb, var(--tx-border-color, #dcdfe6) 40%, transparent);
  flex-shrink: 0;
  color: var(--tx-text-color-primary, #303133);
}

.sf-fb__card-scroll {
  padding: 6px 12px;
  max-height: 120px;
  overflow-y: auto;
  flex: 1;
}

.sf-fb__scroll-hint {
  font-size: 10px;
  color: var(--tx-text-color-secondary, #909399);
  margin: 0 0 4px;
}

.sf-fb__scroll-line {
  font-size: 11px;
  line-height: 1.7;
  margin: 0;
  color: var(--tx-text-color-regular, #606266);
}
</style>
