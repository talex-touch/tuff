<script setup lang="ts">
import { useId } from 'vue'

withDefaults(defineProps<{
  size?: number
}>(), {
  size: 18,
})

const clipId = `linuxdo-clip-${useId()}`
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 120 120"
    xmlns="http://www.w3.org/2000/svg"
    aria-hidden="true"
    class="LinuxdoIcon"
  >
    <clipPath :id="clipId">
      <circle cx="60" cy="60" r="47" />
    </clipPath>
    <circle fill="#f0f0f0" cx="60" cy="60" r="50" />
    <rect fill="#1c1c1e" :clip-path="`url(#${clipId})`" x="10" y="10" width="100" height="30" />
    <rect fill="#f0f0f0" :clip-path="`url(#${clipId})`" x="10" y="40" width="100" height="40" />
    <rect fill="#ffb003" :clip-path="`url(#${clipId})`" x="10" y="80" width="100" height="30" />
  </svg>
</template>

<style scoped>
.LinuxdoIcon {
  display: inline-block;
  flex-shrink: 0;
}
</style>
