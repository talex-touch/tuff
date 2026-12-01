<script setup lang="ts">
import { computed, onMounted, ref, shallowRef } from 'vue'
import { TxDataMosaic } from '#components'

const { locale } = useI18n()

const copy = computed(() => locale.value === 'zh'
  ? {
      label: '左侧是程序生成的气态巨行星原图，右侧是它的数值马赛克',
      divider: '原图与马赛克的分隔条',
      source: '原图',
      mosaic: '马赛克',
      readout: '分隔条位置',
    }
  : {
      label: 'A generated gas giant, shown as the image on the left and as a numbered mosaic on the right',
      divider: 'Divider between image and mosaic',
      source: 'Source',
      mosaic: 'Mosaic',
      readout: 'Divider at',
    })

const labels = computed(() => ({ split: copy.value.divider }))

const WIDTH = 640
const HEIGHT = 400
/** Planet radius, px. */
const RADIUS = 112
/** Minor over major axis of the ring: how far its plane leans toward the viewer. */
const RING_FLAT = 0.3
/** Turn of the whole system, radians. */
const TILT = -0.32

function mix(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/** Paints a banded gas giant and its ring on a black sky; false when 2D drawing is unavailable. */
function paintPlanet(canvas: HTMLCanvasElement): boolean {
  canvas.width = WIDTH
  canvas.height = HEIGHT
  const ctx = canvas.getContext('2d')
  if (!ctx)
    return false
  const image = ctx.createImageData(WIDTH, HEIGHT)
  const data = image.data
  const cos = Math.cos(TILT)
  const sin = Math.sin(TILT)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const dx = x + 0.5 - WIDTH / 2
      const dy = y + 0.5 - HEIGHT / 2
      // Into the planet's own frame, where the bands and the ring run level.
      const u = dx * cos + dy * sin
      const v = dy * cos - dx * sin
      let r = 0
      let g = 0
      let b = 0
      // Distance out along the ring plane in planet radii; a gap splits the ring in two.
      const rho = Math.hypot(u, v / RING_FLAT) / RADIUS
      let ring = 0
      if (rho > 1.25 && rho < 2.05 && (rho < 1.6 || rho > 1.67))
        ring = Math.min(1, (rho - 1.25) * 10, (2.05 - rho) * 10) * (0.6 + 0.25 * Math.sin(rho * 47))
      const out = (rho - 1.25) / 0.8
      const ringR = mix(226, 176, out)
      const ringG = mix(208, 150, out)
      const ringB = mix(170, 116, out)
      // The far half of the ring passes behind the disc.
      if (ring > 0 && v < 0) {
        r = ringR * ring
        g = ringG * ring
        b = ringB * ring
      }
      const d2 = (u * u + v * v) / (RADIUS * RADIUS)
      if (d2 < 1) {
        const lat = v / RADIUS
        const band = lat * 7.5 + 0.22 * Math.sin(u * 0.045 + lat * 19) + 0.08 * Math.sin(u * 0.11 - lat * 41)
        const tan = 0.5 + 0.5 * Math.sin(band * 2.3)
        const rust = (0.5 + 0.5 * Math.sin(band * 0.9 + 1.4)) * 0.5
        let pr = mix(mix(234, 198, tan), 168, rust)
        let pg = mix(mix(216, 152, tan), 92, rust)
        let pb = mix(mix(180, 106, tan), 58, rust)
        // A storm oval in the southern belt.
        const sx = (u - 0.36 * RADIUS) / (0.17 * RADIUS)
        const sy = (v - 0.3 * RADIUS) / (0.085 * RADIUS)
        const storm = sx * sx + sy * sy
        if (storm < 1) {
          const k = Math.sqrt(1 - storm) * 0.85
          pr = mix(pr, 188, k)
          pg = mix(pg, 86, k)
          pb = mix(pb, 54, k)
        }
        // Darker toward the limb.
        const shade = 0.35 + 0.65 * (Math.sqrt(1 - d2) ** 0.6)
        r = pr * shade
        g = pg * shade
        b = pb * shade
      }
      // The near half crosses in front of it.
      if (ring > 0 && v >= 0) {
        r = mix(r, ringR, ring)
        g = mix(g, ringG, ring)
        b = mix(b, ringB, ring)
      }
      const o = (y * WIDTH + x) * 4
      data[o] = r
      data[o + 1] = g
      data[o + 2] = b
      data[o + 3] = 255
    }
  }
  ctx.putImageData(image, 0, 0)
  return true
}

const planet = shallowRef<HTMLCanvasElement | null>(null)
const split = ref(0.5)
const percent = computed(() => Math.round(split.value * 100))

onMounted(() => {
  const canvas = document.createElement('canvas')
  if (paintPlanet(canvas))
    planet.value = canvas
})
</script>

<template>
  <div class="dm-split not-prose">
    <TxDataMosaic
      v-if="planet"
      v-model:split="split"
      :media="planet"
      stage="obsidian"
      :cell="16"
      :threshold="0.1"
      aspect-ratio="16 / 10"
      :aria-label="copy.label"
      :labels="labels"
    >
      <div class="dm-split__tags">
        <span class="dm-split__tag">{{ copy.source }}</span>
        <span class="dm-split__tag">{{ copy.mosaic }}</span>
      </div>
    </TxDataMosaic>
    <div v-else class="dm-split__placeholder" />
    <p class="dm-split__readout">
      {{ copy.readout }} {{ percent }}%
    </p>
  </div>
</template>

<style scoped>
.dm-split {
  display: grid;
  gap: 10px;
  font-size: 13px;
  color: var(--tx-text-color-primary);
}

.dm-split__tags {
  display: flex;
  justify-content: space-between;
  padding: 12px;
  pointer-events: none;
}

.dm-split__tag {
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  letter-spacing: 0.02em;
  background: color-mix(in srgb, #000 55%, transparent);
}

.dm-split__placeholder {
  aspect-ratio: 16 / 10;
  min-height: 220px;
  border-radius: 20px;
  background: var(--tx-data-mosaic-obsidian-bg, #040506);
}

.dm-split__readout {
  margin: 0;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  color: var(--tx-text-color-secondary);
}
</style>
