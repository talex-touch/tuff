<script setup lang="ts">
import type { CSSProperties } from 'vue'
import { computed, inject, ref, watch } from 'vue'
import { TX_ICON_CONFIG_KEY, type CoreBoxIconConfig } from './icon-context'

function toSafeInlineSvgDataUri(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed.startsWith('<svg') || trimmed.length > 65_536) return ''
  if (/<(script|foreignObject|iframe|object|embed)\b/i.test(trimmed)) return ''
  if (/\bon[a-z]+\s*=/i.test(trimmed) || /(?:javascript|data):/i.test(trimmed)) return ''
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(trimmed)}`
}

export interface CoreBoxIconInput {
  type?: string
  value?: string
  status?: string
  colorful?: boolean
}

const props = withDefaults(
  defineProps<{
    icon?: CoreBoxIconInput | string | null
    size?: number | string
    alt?: string
    colorful?: boolean
    empty?: string
    loading?: boolean
    name?: string
  }>(),
  {
    icon: null,
    size: undefined,
    alt: '',
    colorful: true,
    empty: '',
    loading: false,
    name: ''
  }
)

const config = inject<CoreBoxIconConfig | null>(TX_ICON_CONFIG_KEY, null)
const imgFailed = ref(false)

const normalized = computed<CoreBoxIconInput | null>(() => {
  if (props.name) return { type: 'class', value: props.name }
  if (!props.icon) return null
  if (typeof props.icon === 'string') {
    const val = props.icon.trim()
    if (!val) return null
    if (val.startsWith('i-') || val.includes(' i-')) return { type: 'class', value: val }
    if (
      val.startsWith('http://') ||
      val.startsWith('https://') ||
      val.startsWith('data:') ||
      val.startsWith('tfile:') ||
      val.startsWith('file:') ||
      val.startsWith('/')
    ) {
      return { type: 'url', value: val }
    }
    return { type: 'emoji', value: val }
  }
  return props.icon
})

watch(
  () => [normalized.value?.type, normalized.value?.value],
  () => {
    imgFailed.value = false
  }
)

const sizeCss = computed(() => {
  if (props.size == null) return undefined
  return typeof props.size === 'number' ? `${props.size}px` : props.size
})

const wrapperStyle = computed<CSSProperties>(() => {
  const s = sizeCss.value
  if (!s) return {}
  return {
    width: s,
    height: s,
    fontSize: s
  }
})

const iconType = computed(() => normalized.value?.type ?? '')
const iconValue = computed(() => normalized.value?.value?.trim() ?? '')

const resolvedImgSrc = computed(() => {
  if (imgFailed.value || !iconValue.value) return ''
  if (iconType.value === 'url' || iconType.value === 'file') {
    if (config?.urlResolver) {
      return config.urlResolver(iconValue.value, iconType.value)
    }
    return iconValue.value
  }
  if (iconType.value === 'svg') {
    return toSafeInlineSvgDataUri(iconValue.value)
  }
  return ''
})

const showImage = computed(
  () =>
    (iconType.value === 'url' || iconType.value === 'file' || iconType.value === 'svg') &&
    !!resolvedImgSrc.value
)
const showClass = computed(() => iconType.value === 'class' && !!iconValue.value)
const showEmoji = computed(() => iconType.value === 'emoji' && !!iconValue.value)
const showFallback = computed(() => !showImage.value && !showClass.value && !showEmoji.value)
</script>

<template>
  <span class="tx-icon corebox-icon" :class="{ 'is-monochrome': !colorful }" :style="wrapperStyle">
    <img
      v-if="showImage"
      class="corebox-icon__img"
      :src="resolvedImgSrc"
      :alt="alt"
      decoding="async"
      draggable="false"
      @error="imgFailed = true"
    />
    <i v-else-if="showClass" class="corebox-icon__glyph" :class="iconValue" aria-hidden="true" />
    <span v-else-if="showEmoji" class="corebox-icon__emoji" aria-hidden="true">{{
      iconValue
    }}</span>
    <template v-else-if="showFallback">
      <slot name="empty">
        <img
          v-if="empty"
          class="corebox-icon__img"
          :src="empty"
          :alt="alt"
          decoding="async"
          draggable="false"
        />
        <i v-else class="corebox-icon__glyph i-ri-apps-line" aria-hidden="true" />
      </slot>
    </template>
  </span>
</template>

<style scoped>
.corebox-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  line-height: 1;
  vertical-align: middle;
}

.corebox-icon.is-monochrome .corebox-icon__img {
  filter: grayscale(1);
}

.corebox-icon__img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

.corebox-icon__glyph {
  display: inline-block;
  width: 1em;
  height: 1em;
  flex-shrink: 0;
}

.corebox-icon__emoji {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 0.85em;
  line-height: 1;
}
</style>
