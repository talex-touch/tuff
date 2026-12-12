<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(defineProps<{
  activeKey: string | number
  duration?: number
  distance?: number
}>(), {
  duration: 240,
  distance: 32,
})

const cssVars = computed(() => ({
  '--auth-carousel-duration': `${Math.max(props.duration, 120)}ms`,
  '--auth-carousel-distance': `${Math.max(props.distance, 0)}px`,
}))
</script>

<template>
  <div class="AuthStepCarousel" :style="cssVars">
    <Transition name="auth-step-slide" mode="out-in">
      <div :key="activeKey" class="AuthStepCarousel-Item">
        <slot />
      </div>
    </Transition>
  </div>
</template>

<style scoped>
.AuthStepCarousel {
  position: relative;
  width: 100%;
  overflow: hidden;
}

.AuthStepCarousel-Item {
  width: 100%;
  will-change: transform, opacity;
}

.auth-step-slide-enter-active,
.auth-step-slide-leave-active {
  transition:
    transform var(--auth-carousel-duration, 240ms) cubic-bezier(0.22, 1, 0.36, 1),
    opacity var(--auth-carousel-duration, 240ms) ease;
}

.auth-step-slide-enter-from {
  opacity: 0;
  transform: translate3d(var(--auth-carousel-distance, 32px), 0, 0);
}

.auth-step-slide-leave-to {
  opacity: 0;
  transform: translate3d(calc(var(--auth-carousel-distance, 32px) * -1), 0, 0);
}

@media (prefers-reduced-motion: reduce) {
  .auth-step-slide-enter-active,
  .auth-step-slide-leave-active {
    transition: opacity 120ms ease;
  }

  .auth-step-slide-enter-from,
  .auth-step-slide-leave-to {
    transform: none;
  }
}
</style>
