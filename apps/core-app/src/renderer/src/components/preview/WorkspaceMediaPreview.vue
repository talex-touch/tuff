<script lang="ts" name="WorkspaceMediaPreview" setup>
import type { MediaKind } from './office-document-parser'
import { TxButton } from '@talex-touch/tuffex/button'
import { normalizeLocale } from '@talex-touch/utils/i18n'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { normalizeExtension } from './office-document-parser'
import { formatCompactFileSize } from './workspace-file-tree'

const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 2] as const

const props = withDefaults(
  defineProps<{
    fileName: string
    fileExt: string
    mimeType: string
    mediaKind: MediaKind
    fileSize?: number
    srcUrl?: string
    truncated?: boolean
  }>(),
  {
    fileSize: undefined,
    srcUrl: '',
    truncated: false
  }
)

const emit = defineEmits<{
  (event: 'open-external'): void
  (event: 'reveal-in-folder'): void
}>()

const { t, locale } = useI18n()

const isZh = computed(() => normalizeLocale(String(locale?.value ?? '')) === 'zh-CN')

const labels = computed(() =>
  isZh.value
    ? {
        audioBadge: '音频',
        videoBadge: '视频',
        speed: '倍速',
        loop: '循环播放',
        duration: '时长',
        resolution: '分辨率',
        tooLargeTitle: '媒体文件超出在线播放大小限制',
        tooLargeDesc: '为保持工作区响应流畅，在线预览支持最大 25 MB 媒体文件，请使用系统应用播放。',
        emptyTitle: '媒体文件为空',
        emptyDesc: '该文件字节数为 0，无音视频内容可播放。',
        unavailableTitle: '无法加载此媒体预览',
        unavailableDesc: '当前无法为此媒体文件创建播放源，请尝试使用系统播放器打开。',
        codecErrorTitle: '当前浏览器引擎不支持播放此媒体编码',
        codecErrorDesc: (ext: string) =>
          `文件（.${ext}）可能包含浏览器未内置解码器的音视频轨（如 HEVC / MKV 特殊编码），请使用系统播放器打开。`,
        playbackRateAria: (rate: number) => `播放速度 ${rate} 倍`,
        loopAria: '切换循环播放'
      }
    : {
        audioBadge: 'Audio',
        videoBadge: 'Video',
        speed: 'Speed',
        loop: 'Loop',
        duration: 'Duration',
        resolution: 'Resolution',
        tooLargeTitle: 'Media file exceeds inline preview size limit',
        tooLargeDesc:
          'Inline playback is capped at 25 MB to keep the workspace responsive. Open externally to play the full file.',
        emptyTitle: 'Media file is empty',
        emptyDesc: 'This file contains zero bytes and has no playable audio or video track.',
        unavailableTitle: 'Unable to load inline media preview',
        unavailableDesc:
          'Unable to prepare a playback source for this media file. Open it with your system media player.',
        codecErrorTitle: 'Codec or container is not playable inline',
        codecErrorDesc: (ext: string) =>
          `This .${ext} file may use a codec (such as HEVC or AC-3) not supported by Chromium. Open it with your system media player.`,
        playbackRateAria: (rate: number) => `Playback speed ${rate}x`,
        loopAria: 'Toggle loop playback'
      }
)

const normalizedExt = computed(() => normalizeExtension(props.fileExt))
const playbackRate = ref<number>(1)
const loopEnabled = ref(false)
const durationSec = ref<number | null>(null)
const currentSec = ref<number>(0)
const videoWidth = ref<number>(0)
const videoHeight = ref<number>(0)
const playbackError = ref(false)
const detectedAudioOnly = ref(false)

const mediaElRef = ref<HTMLMediaElement | null>(null)

const effectiveKind = computed<MediaKind>(() => {
  if (props.mediaKind === 'audio' || detectedAudioOnly.value) return 'audio'
  return 'video'
})

type MediaFallbackReason = 'too-large' | 'empty' | 'unavailable' | 'codec-unsupported'

const fallbackReason = computed<MediaFallbackReason | null>(() => {
  if (props.truncated) return 'too-large'
  if (props.fileSize === 0) return 'empty'
  if (!props.srcUrl) return 'unavailable'
  if (playbackError.value) return 'codec-unsupported'
  return null
})

const fallbackTitle = computed(() => {
  if (fallbackReason.value === 'too-large') return labels.value.tooLargeTitle
  if (fallbackReason.value === 'empty') return labels.value.emptyTitle
  if (fallbackReason.value === 'unavailable') return labels.value.unavailableTitle
  return labels.value.codecErrorTitle
})

const fallbackDesc = computed(() => {
  if (fallbackReason.value === 'too-large') return labels.value.tooLargeDesc
  if (fallbackReason.value === 'empty') return labels.value.emptyDesc
  if (fallbackReason.value === 'unavailable') return labels.value.unavailableDesc
  return labels.value.codecErrorDesc(normalizedExt.value || 'media')
})

const fallbackIconClass = computed(() => {
  if (fallbackReason.value === 'codec-unsupported' || fallbackReason.value === 'unavailable') {
    return 'i-ri-file-warning-line'
  }
  return effectiveKind.value === 'audio' ? 'i-ri-music-2-line' : 'i-ri-film-line'
})

function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return ''
  const total = Math.floor(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`
}

const formattedDuration = computed(() => formatDuration(durationSec.value))
const formattedCurrent = computed(() => formatDuration(currentSec.value))
const formattedResolution = computed(() =>
  videoWidth.value > 0 && videoHeight.value > 0 ? `${videoWidth.value}×${videoHeight.value}` : ''
)

function applyMediaPreferences(): void {
  const el = mediaElRef.value
  if (!el) return
  el.playbackRate = playbackRate.value
  el.loop = loopEnabled.value
}

function setPlaybackRate(rate: number): void {
  playbackRate.value = rate
  if (mediaElRef.value) {
    mediaElRef.value.playbackRate = rate
  }
}

function toggleLoop(): void {
  loopEnabled.value = !loopEnabled.value
  if (mediaElRef.value) {
    mediaElRef.value.loop = loopEnabled.value
  }
}

function handleLoadedMetadata(event: Event): void {
  const el = event.target as HTMLMediaElement | null
  if (!el) return
  playbackError.value = false
  durationSec.value = Number.isFinite(el.duration) ? el.duration : null
  if ('videoWidth' in el && 'videoHeight' in el) {
    const vid = el as HTMLVideoElement
    videoWidth.value = vid.videoWidth || 0
    videoHeight.value = vid.videoHeight || 0
    if (normalizedExt.value === 'webm' && vid.videoWidth === 0 && vid.videoHeight === 0) {
      detectedAudioOnly.value = true
    }
  }
  applyMediaPreferences()
}

function handleTimeUpdate(event: Event): void {
  const el = event.target as HTMLMediaElement | null
  if (!el || !Number.isFinite(el.currentTime)) return
  currentSec.value = el.currentTime
}

function handleRateChange(event: Event): void {
  const el = event.target as HTMLMediaElement | null
  if (!el || !Number.isFinite(el.playbackRate)) return
  playbackRate.value = el.playbackRate
}

function handleMediaError(): void {
  playbackError.value = true
}

watch(
  () => [props.srcUrl, props.fileExt, props.mediaKind] as const,
  () => {
    playbackError.value = false
    durationSec.value = null
    currentSec.value = 0
    videoWidth.value = 0
    videoHeight.value = 0
    detectedAudioOnly.value = false
  }
)

watch(mediaElRef, () => {
  applyMediaPreferences()
})
</script>

<template>
  <div
    class="WorkspaceMediaPreview"
    :data-media-kind="effectiveKind"
    data-testid="workspace-media-preview"
  >
    <!-- Header Metadata Bar -->
    <header class="WorkspaceMediaPreview-Header">
      <div class="WorkspaceMediaPreview-HeaderLead">
        <span class="WorkspaceMediaPreview-KindIcon" aria-hidden="true">
          <span :class="effectiveKind === 'audio' ? 'i-ri-music-2-line' : 'i-ri-film-line'" />
        </span>
        <span class="WorkspaceMediaPreview-FileName" :title="fileName">{{ fileName }}</span>
        <span class="WorkspaceMediaPreview-ExtBadge">{{ normalizedExt.toUpperCase() }}</span>
      </div>

      <div class="WorkspaceMediaPreview-HeaderMeta">
        <span v-if="fileSize !== undefined" class="WorkspaceMediaPreview-MetaItem">
          {{ formatCompactFileSize(fileSize) }}
        </span>
        <span
          v-if="formattedDuration"
          class="WorkspaceMediaPreview-MetaItem"
          data-testid="media-duration"
        >
          {{ formattedDuration }}
        </span>
        <span
          v-if="formattedResolution"
          class="WorkspaceMediaPreview-MetaItem"
          data-testid="media-resolution"
        >
          {{ formattedResolution }}
        </span>
      </div>
    </header>

    <!-- Fallback State (oversized or unsupported codec) -->
    <div
      v-if="fallbackReason"
      class="WorkspaceMediaPreview-Fallback"
      role="status"
      aria-live="polite"
      :data-fallback-reason="fallbackReason"
      data-testid="media-preview-fallback"
    >
      <span class="WorkspaceMediaPreview-FallbackIcon" aria-hidden="true">
        <span :class="fallbackIconClass" />
      </span>
      <p class="WorkspaceMediaPreview-FallbackTitle">
        {{ fallbackTitle }}
      </p>
      <p class="WorkspaceMediaPreview-FallbackDesc">
        {{ fallbackDesc }}
      </p>
      <p class="WorkspaceMediaPreview-FallbackMeta">
        {{ mimeType }}
        <template v-if="fileSize !== undefined"> · {{ formatCompactFileSize(fileSize) }}</template>
      </p>
      <div class="WorkspaceMediaPreview-FallbackActions">
        <TxButton
          size="sm"
          variant="secondary"
          data-testid="media-fallback-open-external"
          @click="emit('open-external')"
        >
          {{ t('home.fileLink.openWithSystem') }}
        </TxButton>
        <TxButton
          size="sm"
          variant="secondary"
          data-testid="media-fallback-reveal"
          @click="emit('reveal-in-folder')"
        >
          {{ t('home.fileLink.revealInFinder') }}
        </TxButton>
      </div>
    </div>

    <!-- Player Stage -->
    <div v-else class="WorkspaceMediaPreview-Stage">
      <div v-if="effectiveKind === 'video'" class="WorkspaceMediaPreview-VideoStage">
        <video
          ref="mediaElRef"
          class="WorkspaceMediaPreview-Video"
          :src="srcUrl"
          controls
          playsinline
          preload="metadata"
          :loop="loopEnabled"
          :aria-label="fileName"
          data-testid="media-video-player"
          @loadedmetadata="handleLoadedMetadata"
          @timeupdate="handleTimeUpdate"
          @ratechange="handleRateChange"
          @error="handleMediaError"
        />
      </div>

      <div v-else class="WorkspaceMediaPreview-AudioCard">
        <div class="WorkspaceMediaPreview-AudioHero">
          <span class="WorkspaceMediaPreview-AudioDisc" aria-hidden="true">
            <span class="i-ri-music-2-line" />
          </span>
          <div class="WorkspaceMediaPreview-AudioInfo">
            <p class="WorkspaceMediaPreview-AudioTitle">{{ fileName }}</p>
            <p class="WorkspaceMediaPreview-AudioSub">
              <span>{{ labels.audioBadge }}</span>
              <span v-if="normalizedExt"> · {{ normalizedExt.toUpperCase() }}</span>
              <span v-if="formattedDuration">
                · {{ formattedCurrent || '00:00' }} / {{ formattedDuration }}</span
              >
            </p>
          </div>
        </div>
        <audio
          ref="mediaElRef"
          class="WorkspaceMediaPreview-Audio"
          :src="srcUrl"
          controls
          preload="metadata"
          :loop="loopEnabled"
          :aria-label="fileName"
          data-testid="media-audio-player"
          @loadedmetadata="handleLoadedMetadata"
          @timeupdate="handleTimeUpdate"
          @ratechange="handleRateChange"
          @error="handleMediaError"
        />
      </div>

      <!-- Playback Controls Strip -->
      <div class="WorkspaceMediaPreview-Controls" data-testid="media-controls">
        <div class="WorkspaceMediaPreview-RateGroup" role="group" :aria-label="labels.speed">
          <span class="WorkspaceMediaPreview-ControlLabel">{{ labels.speed }}</span>
          <button
            v-for="rate in PLAYBACK_RATES"
            :key="rate"
            type="button"
            class="WorkspaceMediaPreview-RateBtn"
            :class="{ 'is-active': playbackRate === rate }"
            :aria-pressed="playbackRate === rate"
            :aria-label="labels.playbackRateAria(rate)"
            :data-testid="`media-rate-${rate}`"
            @click="setPlaybackRate(rate)"
          >
            {{ rate }}x
          </button>
        </div>

        <button
          type="button"
          class="WorkspaceMediaPreview-LoopBtn"
          :class="{ 'is-active': loopEnabled }"
          :aria-pressed="loopEnabled"
          :aria-label="labels.loopAria"
          data-testid="media-loop-toggle"
          @click="toggleLoop"
        >
          <span class="WorkspaceMediaPreview-LoopIcon" aria-hidden="true">
            <span :class="loopEnabled ? 'i-ri-repeat-one-line' : 'i-ri-repeat-line'" />
          </span>
          <span>{{ labels.loop }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style lang="scss" scoped>
.WorkspaceMediaPreview {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-height: 0;
  background: var(--shell-bg);
  color: var(--shell-text-primary);
  font-family: var(--shell-font-sans);
  font-size: var(--shell-fs-body);
}

.WorkspaceMediaPreview-Header {
  display: flex;
  flex: none;
  flex-wrap: wrap;
  gap: var(--shell-space-2);
  align-items: center;
  justify-content: space-between;
  min-height: 36px;
  padding: 5px var(--shell-space-3);
  border-bottom: 1px solid var(--shell-border);
  background: var(--shell-surface);
}

.WorkspaceMediaPreview-HeaderLead,
.WorkspaceMediaPreview-HeaderMeta {
  display: inline-flex;
  gap: var(--shell-space-2);
  align-items: center;
  min-width: 0;
}

.WorkspaceMediaPreview-KindIcon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  color: var(--shell-primary);
  font-size: 15px;
}

.WorkspaceMediaPreview-FileName {
  max-width: 320px;
  overflow: hidden;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-body);
  font-weight: var(--shell-font-weight-medium);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.WorkspaceMediaPreview-ExtBadge {
  flex: none;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--shell-surface-2);
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-semibold);
  letter-spacing: 0.04em;
}

.WorkspaceMediaPreview-MetaItem {
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-sm);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.WorkspaceMediaPreview-Stage {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--shell-space-4);
  align-items: center;
  justify-content: center;
  min-height: 0;
  padding: var(--shell-space-5) var(--shell-space-4);
  overflow: auto;
}

.WorkspaceMediaPreview-VideoStage {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  max-width: 960px;
  min-height: 0;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px var(--shell-border);
  overflow: hidden;
}

.WorkspaceMediaPreview-Video {
  display: block;
  width: 100%;
  max-height: 68vh;
  background: var(--shell-surface);
  outline: none;
}

.WorkspaceMediaPreview-AudioCard {
  display: flex;
  flex-direction: column;
  gap: var(--shell-space-4);
  width: 100%;
  max-width: 560px;
  padding: var(--shell-space-5);
  border-radius: var(--shell-radius-lg);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px var(--shell-border);
}

.WorkspaceMediaPreview-AudioHero {
  display: flex;
  gap: var(--shell-space-3);
  align-items: center;
  min-width: 0;
}

.WorkspaceMediaPreview-AudioDisc {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 48px;
  height: 48px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-primary-soft);
  color: var(--shell-primary);
  box-shadow: inset 0 0 0 1px var(--shell-primary-border);
  font-size: 22px;
}

.WorkspaceMediaPreview-AudioInfo {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.WorkspaceMediaPreview-AudioTitle {
  margin: 0;
  overflow: hidden;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  font-weight: var(--shell-font-weight-semibold);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.WorkspaceMediaPreview-AudioSub {
  margin: 0;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-sm);
  font-variant-numeric: tabular-nums;
}

.WorkspaceMediaPreview-Audio {
  width: 100%;
  min-height: 40px;
  outline: none;
}

.WorkspaceMediaPreview-Controls {
  display: flex;
  flex-wrap: wrap;
  gap: var(--shell-space-3);
  align-items: center;
  justify-content: center;
  padding: 6px var(--shell-space-3);
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  box-shadow: inset 0 0 0 1px var(--shell-border);
}

.WorkspaceMediaPreview-RateGroup {
  display: inline-flex;
  gap: 4px;
  align-items: center;
}

.WorkspaceMediaPreview-ControlLabel {
  margin-right: 4px;
  color: var(--shell-text-secondary);
  font-size: var(--shell-fs-caption);
  font-weight: var(--shell-font-weight-medium);
}

.WorkspaceMediaPreview-RateBtn,
.WorkspaceMediaPreview-LoopBtn {
  display: inline-flex;
  gap: 5px;
  align-items: center;
  justify-content: center;
  height: 26px;
  padding: 0 8px;
  border: none;
  border-radius: var(--shell-radius-sm);
  background: transparent;
  color: var(--shell-text-regular);
  font: inherit;
  font-size: var(--shell-fs-sm);
  font-weight: var(--shell-font-weight-medium);
  font-variant-numeric: tabular-nums;
  cursor: pointer;

  &:hover {
    background: var(--shell-surface-2);
    color: var(--shell-text-primary);
  }

  &.is-active {
    background: var(--shell-primary-soft);
    color: var(--shell-primary);
    box-shadow: inset 0 0 0 1px var(--shell-primary-border);
  }

  &:focus-visible {
    outline: 2px solid var(--shell-focus-ring);
    outline-offset: 1px;
  }
}

.WorkspaceMediaPreview-LoopIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 14px;
}

.WorkspaceMediaPreview-Fallback {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: var(--shell-space-2);
  align-items: center;
  justify-content: center;
  padding: var(--shell-space-6) var(--shell-space-5);
  text-align: center;
}

.WorkspaceMediaPreview-FallbackIcon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: var(--shell-radius-md);
  background: var(--shell-surface);
  color: var(--shell-text-secondary);
  box-shadow: inset 0 0 0 1px var(--shell-border);
  font-size: 22px;
}

.WorkspaceMediaPreview-FallbackTitle {
  margin: var(--shell-space-1) 0 0;
  color: var(--shell-text-primary);
  font-size: var(--shell-fs-md);
  font-weight: var(--shell-font-weight-semibold);
  text-wrap: balance;
}

.WorkspaceMediaPreview-FallbackDesc {
  max-width: 440px;
  margin: 0;
  color: var(--shell-text-regular);
  font-size: var(--shell-fs-sm);
  line-height: 1.55;
  text-wrap: pretty;
}

.WorkspaceMediaPreview-FallbackMeta {
  margin: 2px 0 var(--shell-space-2);
  color: var(--shell-text-muted);
  font-size: var(--shell-fs-caption);
  font-variant-numeric: tabular-nums;
}

.WorkspaceMediaPreview-FallbackActions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--shell-space-2);
  justify-content: center;
}
</style>
