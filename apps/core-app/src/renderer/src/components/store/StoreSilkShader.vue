<script setup lang="ts" name="StoreSilkShader">
import { hasDocument, hasWindow } from '@talex-touch/utils/env'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'

export type StoreSilkPalette = 'periwinkle' | 'rose' | 'celadon' | 'amber'

const props = withDefaults(
  defineProps<{
    palette?: StoreSilkPalette
    speed?: number
    seed?: number
  }>(),
  {
    palette: 'periwinkle',
    speed: 0.24,
    seed: 0
  }
)

const canvasRef = ref<HTMLCanvasElement | null>(null)

interface PaletteRgb {
  base: [number, number, number]
  mid: [number, number, number]
  accent: [number, number, number]
  crest: [number, number, number]
}

const LIGHT_PALETTES: Record<StoreSilkPalette, PaletteRgb> = {
  // Matches the luminous airy periwinkle-lavender silk-mist reference
  periwinkle: {
    base: [0.992, 0.994, 1.0],
    mid: [0.75, 0.805, 0.995],
    accent: [0.56, 0.64, 0.985],
    crest: [0.85, 0.82, 0.995]
  },
  rose: {
    base: [0.998, 0.992, 0.994],
    mid: [0.975, 0.82, 0.875],
    accent: [0.91, 0.64, 0.78],
    crest: [0.83, 0.77, 0.98]
  },
  celadon: {
    base: [0.988, 0.998, 0.996],
    mid: [0.74, 0.91, 0.895],
    accent: [0.54, 0.79, 0.89],
    crest: [0.81, 0.945, 0.88]
  },
  amber: {
    base: [0.998, 0.994, 0.988],
    mid: [0.975, 0.865, 0.755],
    accent: [0.935, 0.71, 0.68],
    crest: [0.88, 0.81, 0.97]
  }
}

const DARK_PALETTES: Record<StoreSilkPalette, PaletteRgb> = {
  periwinkle: {
    base: [0.095, 0.102, 0.14],
    mid: [0.19, 0.24, 0.44],
    accent: [0.34, 0.41, 0.78],
    crest: [0.46, 0.42, 0.76]
  },
  rose: {
    base: [0.115, 0.095, 0.125],
    mid: [0.34, 0.19, 0.3],
    accent: [0.62, 0.32, 0.48],
    crest: [0.44, 0.32, 0.68]
  },
  celadon: {
    base: [0.088, 0.115, 0.125],
    mid: [0.15, 0.32, 0.34],
    accent: [0.24, 0.52, 0.58],
    crest: [0.32, 0.56, 0.48]
  },
  amber: {
    base: [0.12, 0.102, 0.095],
    mid: [0.36, 0.24, 0.19],
    accent: [0.64, 0.38, 0.32],
    crest: [0.48, 0.34, 0.58]
  }
}

const VERT_SRC = `
attribute vec2 a_pos;
varying vec2 v_uv;
void main() {
  v_uv = a_pos * 0.5 + 0.5;
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`

const FRAG_SRC = `
precision mediump float;
varying vec2 v_uv;
uniform vec2 u_res;
uniform float u_time;
uniform float u_seed;
uniform vec3 u_base;
uniform vec3 u_mid;
uniform vec3 u_accent;
uniform vec3 u_crest;

float wave(vec2 p, float t) {
  float a = sin(p.x * 2.1 + t * 0.7 + cos(p.y * 1.9 - t * 0.45));
  float b = cos(p.y * 2.6 - t * 0.55 + sin(p.x * 1.7 + t * 0.35));
  float c = sin((p.x + p.y) * 1.85 - t * 0.42 + cos((p.x - p.y) * 1.45 + t * 0.3));
  return (a + b + c) / 3.0;
}

void main() {
  vec2 uv = v_uv;
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = vec2((uv.x - 0.5) * aspect, uv.y - 0.5) * 1.45;
  float t = u_time + u_seed * 4.3;

  // Two-pass organic domain warp to produce silky liquid folds and pearlescent crests
  vec2 q = vec2(
    wave(p + vec2(0.0, 0.4), t),
    wave(p + vec2(2.3, -1.1), t * 0.88)
  );
  vec2 r = vec2(
    wave(p + 0.72 * q + vec2(1.4, 2.7), t * 0.76),
    wave(p + 0.72 * q + vec2(-1.8, 0.9), t * 0.68)
  );

  float fold = wave(p + 0.85 * r, t * 0.62) * 0.5 + 0.5;
  float ridge = smoothstep(0.18, 0.88, fold);
  float sheen = pow(clamp(0.5 + 0.5 * (r.x * 0.65 + q.y * 0.55), 0.0, 1.0), 2.2);

  // Airy silk-mist gradient: softest & brightest along top-left editorial area, lush waves along bottom-right
  float mist = smoothstep(0.02, 0.92, (1.0 - uv.y) * 0.76 + uv.x * 0.34);
  float waveStrength = clamp(mist * (0.58 + 0.62 * ridge), 0.0, 1.0);

  vec3 col = mix(u_base, u_mid, smoothstep(0.06, 0.68, waveStrength));
  col = mix(col, u_accent, smoothstep(0.42, 0.96, waveStrength * (0.68 + 0.42 * (q.x * 0.5 + 0.5))));
  col = mix(col, u_crest, sheen * mist * 0.42);

  // Delicate luminous pearl highlight along silk fold ridges
  float highlight = smoothstep(0.62, 0.95, ridge * sheen) * mist * 0.24;
  col = mix(col, u_base, highlight);

  gl_FragColor = vec4(col, 1.0);
}
`

let gl: WebGLRenderingContext | null = null
let program: WebGLProgram | null = null
let buffer: WebGLBuffer | null = null
let rafId: number | null = null
let resizeObserver: ResizeObserver | null = null
let intersectionObserver: IntersectionObserver | null = null
let themeObserver: MutationObserver | null = null
let isVisible = true
let isDark = false
let startTime = 0

let uResLoc: WebGLUniformLocation | null = null
let uTimeLoc: WebGLUniformLocation | null = null
let uSeedLoc: WebGLUniformLocation | null = null
let uBaseLoc: WebGLUniformLocation | null = null
let uMidLoc: WebGLUniformLocation | null = null
let uAccentLoc: WebGLUniformLocation | null = null
let uCrestLoc: WebGLUniformLocation | null = null

function readDarkTheme(): boolean {
  if (!hasDocument()) return false
  const root = document.documentElement
  return (
    root.classList.contains('dark') ||
    root.getAttribute('data-theme') === 'dark' ||
    document.body?.classList.contains('dark') === true
  )
}

function prefersReducedMotion(): boolean {
  return (
    hasWindow() &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

function compileShader(
  ctx: WebGLRenderingContext,
  type: number,
  source: string
): WebGLShader | null {
  const shader = ctx.createShader(type)
  if (!shader) return null
  ctx.shaderSource(shader, source)
  ctx.compileShader(shader)
  if (!ctx.getShaderParameter(shader, ctx.COMPILE_STATUS)) {
    ctx.deleteShader(shader)
    return null
  }
  return shader
}

function resizeCanvas(): void {
  const canvas = canvasRef.value
  if (!canvas || !gl) return
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return
  // Render soft silk at capped 0.75 logical pixel scale for silky blur & minimal GPU cost
  const dpr = Math.min(window.devicePixelRatio || 1, 1.5) * 0.65
  const width = Math.max(64, Math.round(rect.width * dpr))
  const height = Math.max(64, Math.round(rect.height * dpr))
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width
    canvas.height = height
    gl.viewport(0, 0, width, height)
  }
}

function renderFrame(now: number): void {
  if (!gl || !program || !canvasRef.value) return
  resizeCanvas()
  const canvas = canvasRef.value
  if (canvas.width === 0 || canvas.height === 0) return

  const paletteSet = isDark ? DARK_PALETTES : LIGHT_PALETTES
  const colors = paletteSet[props.palette] ?? paletteSet.periwinkle
  const elapsed = ((now - startTime) / 1000) * props.speed

  gl.useProgram(program)
  gl.uniform2f(uResLoc, canvas.width, canvas.height)
  gl.uniform1f(uTimeLoc, elapsed)
  gl.uniform1f(uSeedLoc, props.seed)
  gl.uniform3fv(uBaseLoc, colors.base)
  gl.uniform3fv(uMidLoc, colors.mid)
  gl.uniform3fv(uAccentLoc, colors.accent)
  gl.uniform3fv(uCrestLoc, colors.crest)
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
}

function stopLoop(): void {
  if (rafId !== null && hasWindow()) {
    window.cancelAnimationFrame(rafId)
    rafId = null
  }
}

function startLoop(): void {
  if (!gl || !program) return
  if (prefersReducedMotion()) {
    renderFrame(startTime + 2600)
    return
  }
  if (rafId !== null || !isVisible || (hasDocument() && document.hidden)) return
  const tick = (now: number) => {
    if (!isVisible || (hasDocument() && document.hidden)) {
      rafId = null
      return
    }
    renderFrame(now)
    rafId = window.requestAnimationFrame(tick)
  }
  rafId = window.requestAnimationFrame(tick)
}

function handleVisibilityChange(): void {
  if (!hasDocument()) return
  if (document.hidden) {
    stopLoop()
  } else {
    startLoop()
  }
}

function initWebGl(): boolean {
  const canvas = canvasRef.value
  if (!canvas) return false
  let ctx: WebGLRenderingContext | null = null
  try {
    ctx = canvas.getContext('webgl', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'low-power'
    })
  } catch {
    return false
  }
  if (!ctx) return false

  const vert = compileShader(ctx, ctx.VERTEX_SHADER, VERT_SRC)
  const frag = compileShader(ctx, ctx.FRAGMENT_SHADER, FRAG_SRC)
  if (!vert || !frag) {
    if (vert) ctx.deleteShader(vert)
    if (frag) ctx.deleteShader(frag)
    return false
  }

  const prog = ctx.createProgram()
  if (!prog) return false
  ctx.attachShader(prog, vert)
  ctx.attachShader(prog, frag)
  ctx.linkProgram(prog)
  ctx.deleteShader(vert)
  ctx.deleteShader(frag)
  if (!ctx.getProgramParameter(prog, ctx.LINK_STATUS)) {
    ctx.deleteProgram(prog)
    return false
  }

  const quad = ctx.createBuffer()
  ctx.bindBuffer(ctx.ARRAY_BUFFER, quad)
  ctx.bufferData(ctx.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), ctx.STATIC_DRAW)

  const posLoc = ctx.getAttribLocation(prog, 'a_pos')
  ctx.enableVertexAttribArray(posLoc)
  ctx.vertexAttribPointer(posLoc, 2, ctx.FLOAT, false, 0, 0)

  gl = ctx
  program = prog
  buffer = quad
  uResLoc = ctx.getUniformLocation(prog, 'u_res')
  uTimeLoc = ctx.getUniformLocation(prog, 'u_time')
  uSeedLoc = ctx.getUniformLocation(prog, 'u_seed')
  uBaseLoc = ctx.getUniformLocation(prog, 'u_base')
  uMidLoc = ctx.getUniformLocation(prog, 'u_mid')
  uAccentLoc = ctx.getUniformLocation(prog, 'u_accent')
  uCrestLoc = ctx.getUniformLocation(prog, 'u_crest')
  return true
}

watch(
  () => [props.palette, props.seed],
  () => {
    if (gl && program) {
      renderFrame(typeof performance !== 'undefined' ? performance.now() : 0)
    }
  }
)

onMounted(() => {
  isDark = readDarkTheme()
  startTime = typeof performance !== 'undefined' ? performance.now() : 0

  if (!initWebGl()) return

  if (typeof ResizeObserver !== 'undefined' && canvasRef.value) {
    resizeObserver = new ResizeObserver(() => {
      resizeCanvas()
      if (prefersReducedMotion()) {
        renderFrame(startTime + 2600)
      }
    })
    resizeObserver.observe(canvasRef.value)
  }

  if (typeof IntersectionObserver !== 'undefined' && canvasRef.value) {
    intersectionObserver = new IntersectionObserver((entries) => {
      const visible = entries.some((e) => e.isIntersecting)
      isVisible = visible
      if (visible) startLoop()
      else stopLoop()
    })
    intersectionObserver.observe(canvasRef.value)
  }

  if (typeof MutationObserver !== 'undefined' && hasDocument()) {
    themeObserver = new MutationObserver(() => {
      const nextDark = readDarkTheme()
      if (nextDark !== isDark) {
        isDark = nextDark
        renderFrame(typeof performance !== 'undefined' ? performance.now() : 0)
      }
    })
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme']
    })
  }

  if (hasDocument()) {
    document.addEventListener('visibilitychange', handleVisibilityChange)
  }

  startLoop()
})

onBeforeUnmount(() => {
  stopLoop()
  resizeObserver?.disconnect()
  intersectionObserver?.disconnect()
  themeObserver?.disconnect()
  if (hasDocument()) {
    document.removeEventListener('visibilitychange', handleVisibilityChange)
  }
  if (gl) {
    if (buffer) gl.deleteBuffer(buffer)
    if (program) gl.deleteProgram(program)
  }
  gl = null
  program = null
  buffer = null
})
</script>

<template>
  <div class="StoreSilkShader" :class="`is-palette-${palette}`" aria-hidden="true">
    <canvas ref="canvasRef" class="StoreSilkShader-Canvas" />
  </div>
</template>

<style scoped lang="scss">
.StoreSilkShader {
  position: absolute;
  inset: 0;
  z-index: 0;
  overflow: hidden;
  border-radius: inherit;
  pointer-events: none;

  // Graceful CSS silk fallback when WebGL is unavailable (e.g., jsdom tests)
  &.is-palette-periwinkle {
    background:
      radial-gradient(
        85% 90% at 82% 88%,
        color-mix(in srgb, var(--tx-color-primary) 34%, transparent),
        transparent 68%
      ),
      radial-gradient(
        65% 75% at 24% 92%,
        color-mix(in srgb, var(--tx-color-primary) 22%, var(--tx-color-danger) 12%),
        transparent 72%
      ),
      var(--tx-bg-color-overlay);
  }

  &.is-palette-rose {
    background:
      radial-gradient(
        85% 90% at 82% 88%,
        color-mix(in srgb, var(--tx-color-danger) 28%, transparent),
        transparent 68%
      ),
      radial-gradient(
        65% 75% at 24% 92%,
        color-mix(in srgb, var(--tx-color-warning) 20%, var(--tx-color-primary) 12%),
        transparent 72%
      ),
      var(--tx-bg-color-overlay);
  }

  &.is-palette-celadon {
    background:
      radial-gradient(
        85% 90% at 82% 88%,
        color-mix(in srgb, var(--tx-color-success) 28%, transparent),
        transparent 68%
      ),
      radial-gradient(
        65% 75% at 24% 92%,
        color-mix(in srgb, var(--tx-color-primary) 22%, transparent),
        transparent 72%
      ),
      var(--tx-bg-color-overlay);
  }

  &.is-palette-amber {
    background:
      radial-gradient(
        85% 90% at 82% 88%,
        color-mix(in srgb, var(--tx-color-warning) 30%, transparent),
        transparent 68%
      ),
      radial-gradient(
        65% 75% at 24% 92%,
        color-mix(in srgb, var(--tx-color-danger) 18%, var(--tx-color-primary) 10%),
        transparent 72%
      ),
      var(--tx-bg-color-overlay);
  }
}

.StoreSilkShader-Canvas {
  display: block;
  width: 100%;
  height: 100%;
}
</style>
