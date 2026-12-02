// Portable, zero-dependency WebGL1/GLSL Dynamic Island SDF metaball fusion renderer.
// Smoothly fuses a floating UI card's exact rounded-rectangle silhouette with the
// container's edge using polynomial smooth-minimum (`smin`), producing a tactile
// liquid bridge (concave fillets, surface-tension pinch, subtle optical dispersion
// along the stretched neck) while keeping DOM content 100% sharp above it.
//
// Performance & portability guarantees:
// - Single analytical GLSL ES 1.00 fullscreen triangle (zero loops, zero textures, zero Three.js).
// - `powerPreference: 'low-power'`, `depth: false`, `stencil: false`, `antialias: false`.
// - DPR capped at 2 for razor-sharp 1px hairline borders; 0% idle GPU/CPU (rAF sleeps at rest).
// - Reads theme surface & border colors dynamically; handles `webglcontextlost`/`restored`.
// - Returns `null` when WebGL is unavailable so the host keeps its native CSS card cleanly.

export interface FusionCardRect {
  x: number
  y: number
  w: number
  h: number
  radius: number
}

export interface FusionThemeColors {
  dark: boolean
  surface: [number, number, number]
  border: [number, number, number]
  wall: [number, number, number]
}

export interface FusionFrameInput {
  /** Whether the unified SDF silhouette should be drawn right now. */
  active: boolean
  /** Exact floating card geometry in CSS px relative to the workspace container. */
  card: FusionCardRect
  /** Horizontal gap in px from the card's right edge to the right wall (<=0 when overlapping). */
  gap: number
  /** Whether the panel has crossed into armed-to-dock state. */
  armed: boolean
  /** Override fusion strength [0, 1] (optional; derived smoothly from `gap` when omitted). */
  strength?: number
  /** Theme palette sampled from CSS tokens. */
  theme: FusionThemeColors
}

export interface EdgeFusionOptions {
  maxDpr?: number
  reducedMotion?: () => boolean
}

export interface EdgeFusionController {
  readonly visible: boolean
  update: (input: FusionFrameInput) => void
  triggerSnapRecoil: () => void
  hide: (immediate?: boolean) => void
  resize: (cssWidth: number, cssHeight: number) => void
  destroy: () => void
}

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

// Analytical SDF Dynamic Island fusion:
// Union of the live floating card rounded box and a gently bulging liquid wall
// edge via polynomial smooth-min (`smin`), with crisp 1px antialiased border,
// soft ambient elevation shadow, and subtle chromatic dispersion ONLY on the
// concave liquid neck where the two surfaces merge.
const FRAG_SRC = `
precision highp float;

varying vec2 vUv;

uniform vec2 uRes;
uniform vec4 uCard;        // x=centerX, y=centerY, z=halfW, w=halfH (in CSS px, top-down Y)
uniform float uRadius;     // card corner radius in CSS px
uniform float uWallX;      // right wall x coordinate in CSS px
uniform float uNeckY;      // spring-lagged vertical center of the liquid bridge
uniform float uSmoothK;    // polynomial smin fusion radius (0 = separate, up to ~118px = fused)
uniform float uBulge;      // subtle inward liquid mound on the right wall reaching for the card
uniform float uBridgeVis;  // [0..1] overall fusion intensity for dispersion & shadow modulation
uniform float uOpacity;    // [0..1] global surface opacity for clean enter/exit
uniform float uTime;
uniform float uDark;
uniform vec3 uSurface;
uniform vec3 uBorder;
uniform vec3 uWallFill;

float sdRoundBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

// Polynomial smooth-min returning (distance, blendFactor h in [0..1])
vec2 sminH(float a, float b, float k) {
  if (k <= 0.001) {
    return vec2(min(a, b), a < b ? 1.0 : 0.0);
  }
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  float d = mix(b, a, h) - k * h * (1.0 - h);
  return vec2(d, h);
}

float ign(vec2 fragCoord) {
  return fract(52.9829189 * fract(dot(fragCoord, vec2(0.06711056, 0.00583715))));
}

void main() {
  if (uOpacity <= 0.002) {
    gl_FragColor = vec4(0.0);
    return;
  }

  // Convert bottom-left WebGL UV to top-down CSS pixel coordinates
  vec2 p = vec2(vUv.x * uRes.x, (1.0 - vUv.y) * uRes.y);

  // 1. Floating card signed distance
  float dCard = sdRoundBox(p - uCard.xy, uCard.zw, uRadius);

  // 2. Right wall signed distance with an organic surface-tension mound facing the card
  float dy = p.y - uNeckY;
  float span = max(56.0, uCard.w * 0.92);
  float moundProfile = exp(-pow(dy / span, 2.0));
  // Subtle micro-breathing on the liquid meniscus while approaching
  float microOsc = 1.0 + 0.06 * sin(uTime * 3.4 - abs(dy) * 0.032) * uBridgeVis;
  float wallProfileX = uWallX - uBulge * moundProfile * microOsc;
  float dWall = wallProfileX - p.x;

  // Confine the smooth union vertically near the card so top/bottom corners stay crisp
  float vertGate = exp(-pow(dy / max(90.0, uCard.w * 1.55), 4.0));
  float k = uSmoothK * (0.28 + 0.72 * vertGate);

  // 3. Dynamic Island metaball smooth union!
  vec2 fused = sminH(dCard, dWall, k);
  float d = fused.x;
  float h = fused.y;
  // bridgeZone peaks at 1.0 right inside the stretched concave liquid neck!
  float bridgeZone = 4.0 * h * (1.0 - h) * uBridgeVis;

  // Keep the merged silhouette cleanly inside the workspace right edge
  float wallEdgeMask = smoothstep(uWallX + 1.0, uWallX - 1.5, p.x);

  // 4. Crisp antialiased SDF fill & 1px hairline border
  float fillMask = 1.0 - smoothstep(-0.65, 0.55, d);
  // Subtle translucent glass feel right across the stretched liquid bridge
  float neckSheer = 1.0 - bridgeZone * (uDark > 0.5 ? 0.14 : 0.10);
  float bodyAlpha = fillMask * neckSheer;

  // 1px inner hairline border matching the floating card's exact border token
  float borderBand = (1.0 - smoothstep(-0.2, 0.75, abs(d + 0.45))) * wallEdgeMask;

  // 5. Whisper-subtle chromatic optical dispersion ONLY along the stretched concave neck rim!
  float disp = 1.25 * bridgeZone;
  float rimR = exp(-pow((d + 0.4 - disp) / 1.45, 2.0));
  float rimG = exp(-pow((d + 0.4) / 1.45, 2.0));
  float rimB = exp(-pow((d + 0.4 + disp) / 1.45, 2.0));
  vec3 prismRim = vec3(rimR, rimG, rimB) * bridgeZone * wallEdgeMask;

  // Tiny transparent optical wave rippling inward through the liquid neck
  float neckWave = 0.0;
  if (bridgeZone > 0.05) {
    float wavePhase = (uWallX - p.x) * 0.22 + uTime * 3.2;
    neckWave = pow(0.5 + 0.5 * sin(wavePhase), 6.0) * bridgeZone * fillMask * 0.22;
  }

  // 6. Soft ambient drop shadow outside the unified liquid shape (matches CSS elevation)
  vec2 shadowP = p - vec2(0.0, 9.0);
  float dCardSh = sdRoundBox(shadowP - uCard.xy, uCard.zw, uRadius);
  float dWallSh = (uWallX - uBulge * 0.5 * moundProfile) - shadowP.x;
  float dSh = sminH(dCardSh, dWallSh, k * 0.85).x;
  float shadowOuter = exp(-max(0.0, dSh) / 16.0) * smoothstep(-1.0, 2.0, d);
  float shadowNear = exp(-max(0.0, d) / 4.5) * smoothstep(-0.5, 1.2, d);
  float shadowAlpha = (shadowOuter * (uDark > 0.5 ? 0.28 : 0.12) + shadowNear * (uDark > 0.5 ? 0.16 : 0.06)) * wallEdgeMask;

  // 7. Compose unified surface + border + optical dispersion + shadow (premultiplied alpha)
  vec3 surfaceCol = mix(uSurface, uWallFill, clamp((1.0 - h) * 0.35, 0.0, 0.35));
  vec3 outCol = vec3(0.0);
  float outA = 0.0;

  // Start with elevation shadow underneath
  vec3 shCol = vec3(0.0);
  outCol = shCol * shadowAlpha;
  outA = shadowAlpha;

  // Blend unified liquid surface over shadow
  outCol = surfaceCol * bodyAlpha + outCol * (1.0 - bodyAlpha);
  outA = bodyAlpha + outA * (1.0 - bodyAlpha);

  // Add subtle inward optical ripple shimmer inside the translucent liquid neck
  if (uDark > 0.5) {
    outCol += vec3(1.0) * neckWave * 0.14;
  } else {
    outCol = mix(outCol, vec3(0.14, 0.16, 0.2), neckWave * 0.14);
  }

  // Crisp 1px border hairline + whisper optical dispersion on the stretched neck
  float bAlpha = borderBand * (uDark > 0.5 ? 0.92 : 0.88);
  vec3 bCol = uBorder;
  if (uDark > 0.5) {
    // Faint neutral glass highlight + subtle chromatic edge on the stretched bridge
    vec3 specDisp = mix(vec3(rimG), vec3(rimR, rimG, rimB), 0.52) * bridgeZone;
    bCol = mix(bCol, vec3(0.92, 0.94, 0.98), bridgeZone * 0.24);
    outCol = bCol * bAlpha + outCol * (1.0 - bAlpha);
    outA = bAlpha + outA * (1.0 - bAlpha);
    // Add delicate glass dispersion glint right along the bridge fillet
    float dispA = max(max(prismRim.r, prismRim.g), prismRim.b) * 0.22;
    outCol += specDisp * 0.20;
    outA = clamp(outA + dispA * (1.0 - outA), 0.0, 1.0);
  } else {
    // Light mode: crisp neutral border + subtle refractive prism shadow along the bridge fillet
    outCol = bCol * bAlpha + outCol * (1.0 - bAlpha);
    outA = bAlpha + outA * (1.0 - bAlpha);
    float dispA = max(max(prismRim.r, prismRim.g), prismRim.b) * 0.16;
    vec3 lightPrism = vec3(
      0.18 + (rimG - rimR) * 0.42,
      0.19,
      0.21 + (rimG - rimB) * 0.42
    );
    outCol = lightPrism * dispA + outCol * (1.0 - dispA);
    outA = clamp(outA + dispA * (1.0 - outA), 0.0, 1.0);
  }

  outA = clamp(outA * uOpacity, 0.0, 1.0);
  outCol *= uOpacity;

  float dither = (ign(gl_FragCoord.xy) - 0.5) / 255.0;
  outA = clamp(outA + dither * step(0.004, outA), 0.0, 1.0);

  gl_FragColor = vec4(outCol, outA);
}
`

function compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
  const shader = gl.createShader(type)
  if (!shader)
    return null
  gl.shaderSource(shader, src)
  gl.compileShader(shader)
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader)
    return null
  }
  return shader
}

function createProgram(gl: WebGLRenderingContext): WebGLProgram | null {
  const vert = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC)
  const frag = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC)
  if (!vert || !frag) {
    if (vert)
      gl.deleteShader(vert)
    if (frag)
      gl.deleteShader(frag)
    return null
  }
  const prog = gl.createProgram()
  if (!prog) {
    gl.deleteShader(vert)
    gl.deleteShader(frag)
    return null
  }
  gl.attachShader(prog, vert)
  gl.attachShader(prog, frag)
  gl.linkProgram(prog)
  gl.deleteShader(vert)
  gl.deleteShader(frag)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    gl.deleteProgram(prog)
    return null
  }
  return prog
}

/** Parses any resolved CSS rgb()/rgba()/#hex color string into normalized [r, g, b]. */
export function parseCssRgb(color: string, fallback: [number, number, number]): [number, number, number] {
  const s = color.trim()
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(s)
  if (rgb) {
    return [
      Math.max(0, Math.min(1, Number(rgb[1]) / 255)),
      Math.max(0, Math.min(1, Number(rgb[2]) / 255)),
      Math.max(0, Math.min(1, Number(rgb[3]) / 255)),
    ]
  }
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(s)
  if (hex) {
    const raw = hex[1]!
    const full = raw.length === 3
      ? `${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`
      : raw
    return [
      Number.parseInt(full.slice(0, 2), 16) / 255,
      Number.parseInt(full.slice(2, 4), 16) / 255,
      Number.parseInt(full.slice(4, 6), 16) / 255,
    ]
  }
  return fallback
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

export function createEdgeFusionShader(
  canvas: HTMLCanvasElement,
  options: EdgeFusionOptions = {},
): EdgeFusionController | null {
  const maxDpr = options.maxDpr ?? 2
  const isReducedMotion = options.reducedMotion ?? (() => false)

  const gl = canvas.getContext('webgl', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    powerPreference: 'low-power',
  })
  if (!gl)
    return null

  let program: WebGLProgram | null = null
  let buffer: WebGLBuffer | null = null
  let uniforms: Record<string, WebGLUniformLocation | null> = {}
  let posLoc = -1
  let contextLost = false
  let destroyed = false
  let rafId: number | null = null
  let lastTs = 0
  let cssW = Math.max(1, canvas.clientWidth || 760)
  let cssH = Math.max(1, canvas.clientHeight || 540)

  const target = {
    active: false,
    cardX: 500,
    cardY: 220,
    halfW: 132,
    halfH: 190,
    radius: 14,
    smoothK: 0,
    bulge: 0,
    bridgeVis: 0,
    dark: 0,
    surface: [1, 1, 1] as [number, number, number],
    border: [0.89, 0.91, 0.93] as [number, number, number],
    wall: [1, 1, 1] as [number, number, number],
  }

  // Spring-damped Dynamic Island physics for the liquid neck & mound
  const cur = {
    opacity: 0,
    neckY: 220,
    neckVy: 0,
    smoothK: 0,
    smoothVk: 0,
    bulge: 0,
    bulgeVb: 0,
    bridgeVis: 0,
    time: 0,
  }

  function initGl(): boolean {
    if (!gl || gl.isContextLost())
      return false
    program = createProgram(gl)
    if (!program)
      return false
    buffer = gl.createBuffer()
    if (!buffer) {
      gl.deleteProgram(program)
      program = null
      return false
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)

    posLoc = gl.getAttribLocation(program, 'aPos')
    uniforms = {
      uRes: gl.getUniformLocation(program, 'uRes'),
      uCard: gl.getUniformLocation(program, 'uCard'),
      uRadius: gl.getUniformLocation(program, 'uRadius'),
      uWallX: gl.getUniformLocation(program, 'uWallX'),
      uNeckY: gl.getUniformLocation(program, 'uNeckY'),
      uSmoothK: gl.getUniformLocation(program, 'uSmoothK'),
      uBulge: gl.getUniformLocation(program, 'uBulge'),
      uBridgeVis: gl.getUniformLocation(program, 'uBridgeVis'),
      uOpacity: gl.getUniformLocation(program, 'uOpacity'),
      uTime: gl.getUniformLocation(program, 'uTime'),
      uDark: gl.getUniformLocation(program, 'uDark'),
      uSurface: gl.getUniformLocation(program, 'uSurface'),
      uBorder: gl.getUniformLocation(program, 'uBorder'),
      uWallFill: gl.getUniformLocation(program, 'uWallFill'),
    }
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.CULL_FACE)
    gl.clearColor(0, 0, 0, 0)
    syncSize()
    return true
  }

  function syncSize() {
    if (!gl || contextLost || destroyed)
      return
    const dpr = Math.min(window.devicePixelRatio || 1, maxDpr)
    const pw = Math.max(1, Math.round(cssW * dpr))
    const ph = Math.max(1, Math.round(cssH * dpr))
    if (canvas.width !== pw || canvas.height !== ph) {
      canvas.width = pw
      canvas.height = ph
    }
    gl.viewport(0, 0, pw, ph)
  }

  function clearCanvas() {
    if (!gl || contextLost || destroyed)
      return
    gl.clear(gl.COLOR_BUFFER_BIT)
  }

  function renderFrame() {
    if (!gl || !program || !buffer || contextLost || destroyed)
      return
    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer)
    gl.enableVertexAttribArray(posLoc)
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0)

    gl.uniform2f(uniforms.uRes ?? null, cssW, cssH)
    gl.uniform4f(uniforms.uCard ?? null, target.cardX, target.cardY, target.halfW, target.halfH)
    gl.uniform1f(uniforms.uRadius ?? null, target.radius)
    gl.uniform1f(uniforms.uWallX ?? null, cssW)
    gl.uniform1f(uniforms.uNeckY ?? null, cur.neckY)
    gl.uniform1f(uniforms.uSmoothK ?? null, Math.max(0, cur.smoothK))
    gl.uniform1f(uniforms.uBulge ?? null, Math.max(0, cur.bulge))
    gl.uniform1f(uniforms.uBridgeVis ?? null, Math.max(0, Math.min(1, cur.bridgeVis)))
    gl.uniform1f(uniforms.uOpacity ?? null, cur.opacity)
    gl.uniform1f(uniforms.uTime ?? null, cur.time)
    gl.uniform1f(uniforms.uDark ?? null, target.dark)
    gl.uniform3f(uniforms.uSurface ?? null, target.surface[0], target.surface[1], target.surface[2])
    gl.uniform3f(uniforms.uBorder ?? null, target.border[0], target.border[1], target.border[2])
    gl.uniform3f(uniforms.uWallFill ?? null, target.wall[0], target.wall[1], target.wall[2])

    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArrays(gl.TRIANGLES, 0, 3)
  }

  function stopLoop() {
    if (rafId !== null) {
      cancelAnimationFrame(rafId)
      rafId = null
    }
  }

  function ensureLoop() {
    if (rafId !== null || destroyed || contextLost)
      return
    if (isReducedMotion()) {
      clearCanvas()
      cur.opacity = 0
      return
    }
    lastTs = performance.now()
    const step = (now: number) => {
      if (destroyed || contextLost) {
        rafId = null
        return
      }
      const dt = Math.min(0.036, Math.max(0.004, (now - lastTs) / 1000))
      lastTs = now
      cur.time += dt

      // Fast opacity ramp when entering/leaving SDF handoff
      const targetOp = target.active ? 1 : 0
      cur.opacity += (targetOp - cur.opacity) * (1 - Math.exp(-(target.active ? 42 : 24) * dt))

      // Spring-driven Dynamic Island liquid bridge (elastic snap & slosh!)
      const integrate = (val: number, dst: number, vel: number, k: number, d: number) => {
        const acc = (dst - val) * k - vel * d
        const nv = vel + acc * dt
        return [val + nv * dt, nv] as const
      }

      ;[cur.neckY, cur.neckVy] = integrate(cur.neckY, target.cardY, cur.neckVy, 260, 22)
      ;[cur.smoothK, cur.smoothVk] = integrate(cur.smoothK, target.smoothK, cur.smoothVk, 320, 24)
      ;[cur.bulge, cur.bulgeVb] = integrate(cur.bulge, target.bulge, cur.bulgeVb, 300, 22)
      cur.bridgeVis += (target.bridgeVis - cur.bridgeVis) * (1 - Math.exp(-16 * dt))

      if (!target.active && cur.opacity < 0.01 && Math.abs(cur.bulge) < 0.25) {
        cur.opacity = 0
        cur.smoothK = 0
        cur.bulge = 0
        cur.bridgeVis = 0
        clearCanvas()
        rafId = null
        return
      }

      renderFrame()
      rafId = requestAnimationFrame(step)
    }
    rafId = requestAnimationFrame(step)
  }

  function onContextLost(e: Event) {
    e.preventDefault()
    contextLost = true
    stopLoop()
    program = null
    buffer = null
  }

  function onContextRestored() {
    contextLost = false
    if (!destroyed && initGl() && target.active)
      ensureLoop()
  }

  if (!initGl())
    return null

  canvas.addEventListener('webglcontextlost', onContextLost, false)
  canvas.addEventListener('webglcontextrestored', onContextRestored, false)

  return {
    get visible() {
      return cur.opacity > 0.02
    },
    update(input) {
      if (isReducedMotion()) {
        target.active = false
        cur.opacity = 0
        clearCanvas()
        return
      }
      const wasActive = target.active
      target.active = input.active
      target.cardX = input.card.x + input.card.w * 0.5
      target.cardY = input.card.y + input.card.h * 0.5
      target.halfW = input.card.w * 0.5
      target.halfH = input.card.h * 0.5
      target.radius = input.card.radius
      target.dark = input.theme.dark ? 1 : 0
      target.surface = input.theme.surface
      target.border = input.theme.border
      target.wall = input.theme.wall

      // Map gap (px from card right edge to right wall) -> Dynamic Island metaball tension:
      // gap ~120px..55px: right wall subtly reaches out (bulge)
      // gap ~55px..0px:   smooth-min neck snaps open and fuses card into right wall!
      const proximity = typeof input.strength === 'number'
        ? Math.max(0, Math.min(1, input.strength))
        : smoothstep(125, -10, input.gap)

      const neckRamp = smoothstep(82, 4, input.gap)
      target.smoothK = input.armed ? 116 : neckRamp * 108
      target.bulge = input.armed ? 14 : proximity * 14
      target.bridgeVis = input.armed ? 1 : smoothstep(95, 8, input.gap)

      if (!wasActive && input.active) {
        cur.neckY = target.cardY
        cur.neckVy = 0
        cur.opacity = 1 // Instant pixel-exact handoff on drag start (no 1-frame flash!)
      }

      if (input.active) {
        renderFrame()
        ensureLoop()
      }
      else if (cur.opacity > 0.01) {
        ensureLoop()
      }
    },
    triggerSnapRecoil() {
      // Elastic liquid rebound when the bridge snaps open or detaches
      cur.bulgeVb += 140
      cur.smoothVk += 180
      if (target.active || cur.opacity > 0.01)
        ensureLoop()
    },
    hide(immediate = false) {
      target.active = false
      target.smoothK = 0
      target.bulge = 0
      target.bridgeVis = 0
      if (immediate || isReducedMotion()) {
        stopLoop()
        cur.opacity = 0
        cur.smoothK = 0
        cur.bulge = 0
        cur.bridgeVis = 0
        clearCanvas()
      }
      else if (cur.opacity > 0.01) {
        ensureLoop()
      }
    },
    resize(width, height) {
      if (width <= 0 || height <= 0)
        return
      cssW = width
      cssH = height
      syncSize()
      if (cur.opacity > 0.01)
        renderFrame()
    },
    destroy() {
      destroyed = true
      stopLoop()
      canvas.removeEventListener('webglcontextlost', onContextLost, false)
      canvas.removeEventListener('webglcontextrestored', onContextRestored, false)
      if (!contextLost && gl && !gl.isContextLost()) {
        if (buffer)
          gl.deleteBuffer(buffer)
        if (program)
          gl.deleteProgram(program)
      }
      buffer = null
      program = null
    },
  }
}
