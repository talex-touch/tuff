import type { PaperCrumpleImageFit } from './types'

export interface PaperRgb {
  r: number
  g: number
  b: number
}

export interface PaperMesh {
  cols: number
  rows: number
  /** Base UV coords (cols+1)*(rows+1) */
  u: Float32Array
  v: Float32Array
  /** Deterministic crease height & radial fold bias per vertex */
  ridge: Float32Array
  pullX: Float32Array
  pullY: Float32Array
  grain: Float32Array
  /** Working 3D projected coordinates */
  px: Float32Array
  py: Float32Array
  pz: Float32Array
}

export interface PaperRenderOptions {
  crumple: number
  foldSharpness: number
  wrinkleDepth: number
  paperGrain: number
  roughness: number
  paperBack: PaperRgb
  lightStrength: number
  lightAngle: number
  shadows: boolean
  shadowOpacity: number
  offsetX: number
  offsetY: number
  tiltX: number
  tiltY: number
  rotation: number
  sheetWidth: number
  sheetHeight: number
  imageFit: PaperCrumpleImageFit
  image: HTMLImageElement | null
}

export function parsePaperHex(hex: string | undefined, fallback: PaperRgb): PaperRgb {
  if (!hex)
    return fallback
  const clean = hex.trim().replace(/^#/, '')
  if (!/^[0-9a-f]{3}$|^[0-9a-f]{6}$/i.test(clean))
    return fallback
  const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean
  const n = Number.parseInt(full, 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

function seededRand(seed: number): () => number {
  let s = (seed * 747796405 + 2891336453) >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 0x100000000
  }
}

export function createPaperMesh(foldDensity: number, foldSeed: number): PaperMesh {
  const density = Math.max(3, Math.min(12, Math.round(foldDensity)))
  const cols = Math.max(6, Math.min(16, density + 4))
  const rows = Math.max(5, Math.min(14, density + 3))
  const count = (cols + 1) * (rows + 1)

  const u = new Float32Array(count)
  const v = new Float32Array(count)
  const ridge = new Float32Array(count)
  const pullX = new Float32Array(count)
  const pullY = new Float32Array(count)
  const grain = new Float32Array(count)

  const rand = seededRand(foldSeed + density * 97)

  // Generate random crease planes crossing the sheet
  const planeCount = 6 + density * 2
  const planes: Array<{ nx: number, ny: number, offset: number, sign: number, amp: number }> = []
  for (let p = 0; p < planeCount; p++) {
    const a = rand() * Math.PI * 2
    planes.push({
      nx: Math.cos(a),
      ny: Math.sin(a),
      offset: (rand() - 0.5) * 0.9,
      sign: rand() > 0.5 ? 1 : -1,
      amp: 0.45 + rand() * 0.55,
    })
  }

  // Generate Voronoi cell centers for sharp paper facet valleys
  const siteCount = 5 + density
  const sites: Array<{ x: number, y: number, h: number }> = []
  for (let s = 0; s < siteCount; s++) {
    sites.push({
      x: rand() - 0.5,
      y: rand() - 0.5,
      h: (rand() - 0.5) * 2,
    })
  }

  for (let r = 0; r <= rows; r++) {
    const vv = r / rows
    for (let c = 0; c <= cols; c++) {
      const uu = c / cols
      const idx = r * (cols + 1) + c
      u[idx] = uu
      v[idx] = vv

      const x = uu - 0.5
      const y = vv - 0.5

      // Multi-plane fold contribution (sharp |d| V-creases)
      let planeSum = 0
      for (const pl of planes) {
        const d = x * pl.nx + y * pl.ny - pl.offset
        planeSum += pl.sign * pl.amp * Math.abs(d)
      }

      // Nearest Voronoi facet elevation difference
      let d1 = 99
      let d2 = 99
      let h1 = 0
      for (const st of sites) {
        const d = Math.hypot(x - st.x, y - st.y)
        if (d < d1) {
          d2 = d1
          d1 = d
          h1 = st.h
        }
        else if (d < d2) {
          d2 = d
        }
      }
      const ridgeEdge = Math.max(0, 1 - (d2 - d1) * 4.5)

      ridge[idx] = Math.tanh(planeSum * 0.62) * 0.65 + (h1 * 0.35 + (ridgeEdge - 0.35) * 0.55)
      pullX[idx] = (rand() - 0.5) * 0.24 - x * (0.48 + ridgeEdge * 0.25)
      pullY[idx] = (rand() - 0.5) * 0.24 - y * (0.48 + ridgeEdge * 0.25)
      grain[idx] = (rand() - 0.5) * 2
    }
  }

  return {
    cols,
    rows,
    u,
    v,
    ridge,
    pullX,
    pullY,
    grain,
    px: new Float32Array(count),
    py: new Float32Array(count),
    pz: new Float32Array(count),
  }
}

function drawAffineTexturedTriangle(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  sx0: number,
  sy0: number,
  sx1: number,
  sy1: number,
  sx2: number,
  sy2: number,
  dx0: number,
  dy0: number,
  dx1: number,
  dy1: number,
  dx2: number,
  dy2: number,
): void {
  const denom = (sx1 - sx0) * (sy2 - sy0) - (sx2 - sx0) * (sy1 - sy0)
  if (Math.abs(denom) < 1e-4)
    return

  const a = ((dx1 - dx0) * (sy2 - sy0) - (dx2 - dx0) * (sy1 - sy0)) / denom
  const b = ((dy1 - dy0) * (sy2 - sy0) - (dy2 - dy0) * (sy1 - sy0)) / denom
  const c = ((sx1 - sx0) * (dx2 - dx0) - (sx2 - sx0) * (dx1 - dx0)) / denom
  const d = ((sx1 - sx0) * (dy2 - dy0) - (sx2 - sx0) * (dy1 - dy0)) / denom
  const e = dx0 - a * sx0 - c * sy0
  const f = dy0 - b * sx0 - d * sy0

  ctx.save()
  ctx.beginPath()
  ctx.moveTo(dx0, dy0)
  ctx.lineTo(dx1, dy1)
  ctx.lineTo(dx2, dy2)
  ctx.closePath()
  ctx.clip()
  ctx.transform(a, b, c, d, e, f)
  ctx.drawImage(img, 0, 0)
  ctx.restore()
}

interface TriangleEntry {
  i0: number
  i1: number
  i2: number
  avgZ: number
}

export function renderPaperCrumple(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  mesh: PaperMesh,
  opts: PaperRenderOptions,
): void {
  if (width <= 0 || height <= 0)
    return

  ctx.clearRect(0, 0, width, height)

  const crumple = Math.max(0, Math.min(1, opts.crumple))
  const sharpness = Math.max(0, Math.min(1, opts.foldSharpness))
  const depth = Math.max(0, Math.min(1.4, opts.wrinkleDepth))
  const cx = width * 0.5 + opts.offsetX
  const cy = height * 0.5 + opts.offsetY

  const sw = Math.min(width * 0.86, opts.sheetWidth)
  const sh = Math.min(height * 0.86, opts.sheetHeight)
  const rotRad = (opts.rotation * Math.PI) / 180
  const cosR = Math.cos(rotRad)
  const sinR = Math.sin(rotRad)
  const tiltXRad = (opts.tiltX * Math.PI) / 180
  const tiltYRad = (opts.tiltY * Math.PI) / 180

  // 1. Soft ground shadow beneath the paper
  if (opts.shadows && opts.shadowOpacity > 0.005) {
    const shadowScale = 1 - crumple * 0.36
    const shadowRx = sw * 0.52 * shadowScale
    const shadowRy = sh * 0.48 * shadowScale
    const liftY = 10 + crumple * 16
    const grad = ctx.createRadialGradient(
      cx + opts.offsetX * 0.08,
      cy + liftY,
      shadowRx * 0.15,
      cx + opts.offsetX * 0.08,
      cy + liftY,
      Math.max(shadowRx, shadowRy) * 1.15,
    )
    const alpha = Math.min(0.45, opts.shadowOpacity * (1 + crumple * 0.65))
    grad.addColorStop(0, `rgba(0, 0, 0, ${alpha.toFixed(3)})`)
    grad.addColorStop(0.65, `rgba(0, 0, 0, ${(alpha * 0.36).toFixed(3)})`)
    grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
    ctx.fillStyle = grad
    ctx.beginPath()
    ctx.ellipse(cx + opts.offsetX * 0.08, cy + liftY, shadowRx * 1.15, shadowRy * 1.12, 0, 0, Math.PI * 2)
    ctx.fill()
  }

  // 2. Compute 3D displaced vertices
  const cols = mesh.cols
  const rows = mesh.rows
  const stride = cols + 1
  const count = stride * (rows + 1)
  const squeeze = crumple ** 1.08
  const creaseScale = 36 * depth * (0.65 + sharpness * 0.75)

  for (let i = 0; i < count; i++) {
    const u = mesh.u[i]!
    const v = mesh.v[i]!
    const baseX = (u - 0.5) * sw
    const baseY = (v - 0.5) * sh

    // Crumple inward toward a crinkled irregular ball + ridge elevation
    const pullAmt = squeeze * 0.78
    const radialWarpX = mesh.pullX[i]! * sw * pullAmt
    const radialWarpY = mesh.pullY[i]! * sh * pullAmt

    let x3 = baseX + radialWarpX
    let y3 = baseY + radialWarpY
    const z3 = mesh.ridge[i]! * creaseScale * (crumple ** (1.15 - sharpness * 0.35))
      - (Math.hypot(u - 0.5, v - 0.5) * 28 * squeeze)

    // Apply resting rotation
    const rx = x3 * cosR - y3 * sinR
    const ry = x3 * sinR + y3 * cosR
    x3 = rx
    y3 = ry

    // Apply interactive drag 3D tilt
    const ty = y3 * Math.cos(tiltXRad) - z3 * Math.sin(tiltXRad)
    const tz1 = y3 * Math.sin(tiltXRad) + z3 * Math.cos(tiltXRad)
    const tx = x3 * Math.cos(tiltYRad) + tz1 * Math.sin(tiltYRad)
    const tz2 = -x3 * Math.sin(tiltYRad) + tz1 * Math.cos(tiltYRad)

    // Mild perspective projection
    const persp = 680 / Math.max(240, 680 - tz2)
    mesh.px[i] = cx + tx * persp
    mesh.py[i] = cy + ty * persp
    mesh.pz[i] = tz2
  }

  // 3. Build triangles & depth-sort back-to-front
  const tris: TriangleEntry[] = []
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const tl = r * stride + c
      const tr = tl + 1
      const bl = tl + stride
      const br = bl + 1
      // Alternate quad diagonal like natural paper fold facets
      if ((r + c) % 2 === 0) {
        tris.push({ i0: tl, i1: tr, i2: br, avgZ: (mesh.pz[tl]! + mesh.pz[tr]! + mesh.pz[br]!) / 3 })
        tris.push({ i0: tl, i1: br, i2: bl, avgZ: (mesh.pz[tl]! + mesh.pz[br]! + mesh.pz[bl]!) / 3 })
      }
      else {
        tris.push({ i0: tl, i1: tr, i2: bl, avgZ: (mesh.pz[tl]! + mesh.pz[tr]! + mesh.pz[bl]!) / 3 })
        tris.push({ i0: tr, i1: br, i2: bl, avgZ: (mesh.pz[tr]! + mesh.pz[br]! + mesh.pz[bl]!) / 3 })
      }
    }
  }
  tris.sort((a, b) => a.avgZ - b.avgZ)

  // Directional light vector
  const lightRad = (opts.lightAngle * Math.PI) / 180
  const lx = Math.cos(lightRad) * 0.65
  const ly = Math.sin(lightRad) * 0.65
  const lz = 0.76
  const lLen = Math.hypot(lx, ly, lz)
  const nlx = lx / lLen
  const nly = ly / lLen
  const nlz = lz / lLen

  // Compute source crop rectangle if an image is loaded
  const img = opts.image && opts.image.complete && opts.image.naturalWidth > 0 ? opts.image : null
  let cropX = 0
  let cropY = 0
  let cropW = img ? img.naturalWidth : 1
  let cropH = img ? img.naturalHeight : 1
  if (img && opts.imageFit === 'cover') {
    const imgAspect = img.naturalWidth / img.naturalHeight
    const sheetAspect = sw / sh
    if (imgAspect > sheetAspect) {
      cropW = img.naturalHeight * sheetAspect
      cropX = (img.naturalWidth - cropW) * 0.5
    }
    else {
      cropH = img.naturalWidth / sheetAspect
      cropY = (img.naturalHeight - cropH) * 0.5
    }
  }

  const paperBase = opts.paperBack

  for (const tri of tris) {
    const { i0, i1, i2 } = tri
    const x0 = mesh.px[i0]!
    const y0 = mesh.py[i0]!
    const z0 = mesh.pz[i0]!
    const x1 = mesh.px[i1]!
    const y1 = mesh.py[i1]!
    const z1 = mesh.pz[i1]!
    const x2 = mesh.px[i2]!
    const y2 = mesh.py[i2]!
    const z2 = mesh.pz[i2]!

    const ux = x1 - x0
    const uy = y1 - y0
    const uz = z1 - z0
    const vx = x2 - x0
    const vy = y2 - y0
    const vz = z2 - z0

    // Surface normal via cross product
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const nLen = Math.hypot(nx, ny, nz) || 1
    nx /= nLen
    ny /= nLen
    nz /= nLen

    const isBackFacing = nz < 0
    if (isBackFacing) {
      nx = -nx
      ny = -ny
      nz = -nz
    }

    const ndotl = Math.max(0, nx * nlx + ny * nly + nz * nlz)
    const grainNoise = ((mesh.grain[i0]! + mesh.grain[i1]! + mesh.grain[i2]!) / 3) * opts.paperGrain * 24
    const shade = 0.58 + (ndotl - 0.55) * 0.44 * opts.lightStrength * (1.25 - opts.roughness * 0.4)

    if (img && !isBackFacing) {
      const sx0 = cropX + mesh.u[i0]! * cropW
      const sy0 = cropY + mesh.v[i0]! * cropH
      const sx1 = cropX + mesh.u[i1]! * cropW
      const sy1 = cropY + mesh.v[i1]! * cropH
      const sx2 = cropX + mesh.u[i2]! * cropW
      const sy2 = cropY + mesh.v[i2]! * cropH
      drawAffineTexturedTriangle(ctx, img, sx0, sy0, sx1, sy1, sx2, sy2, x0, y0, x1, y1, x2, y2)

      // Overlay facet lighting shadow/highlight over textured triangle
      const lightDelta = (shade - 0.82) + grainNoise / 255
      if (Math.abs(lightDelta) > 0.015 && crumple > 0.01) {
        ctx.beginPath()
        ctx.moveTo(x0, y0)
        ctx.lineTo(x1, y1)
        ctx.lineTo(x2, y2)
        ctx.closePath()
        if (lightDelta < 0) {
          ctx.fillStyle = `rgba(12, 10, 18, ${Math.min(0.62, -lightDelta * 1.15).toFixed(3)})`
        }
        else {
          ctx.fillStyle = `rgba(255, 253, 248, ${Math.min(0.32, lightDelta * 0.72).toFixed(3)})`
        }
        ctx.fill()
      }
    }
    else {
      // Shaded tactile cotton paper surface (or back side of a folded corner)
      const tint = isBackFacing ? 0.92 : 1
      const factor = Math.max(0.38, Math.min(1.16, shade * tint))
      const rr = Math.max(0, Math.min(255, Math.round(paperBase.r * factor + grainNoise)))
      const gg = Math.max(0, Math.min(255, Math.round(paperBase.g * factor + grainNoise)))
      const bb = Math.max(0, Math.min(255, Math.round(paperBase.b * factor + grainNoise)))

      ctx.beginPath()
      ctx.moveTo(x0, y0)
      ctx.lineTo(x1, y1)
      ctx.lineTo(x2, y2)
      ctx.closePath()
      ctx.fillStyle = `rgb(${rr}, ${gg}, ${bb})`
      ctx.fill()
      // Subtle hairline stroke hides sub-pixel anti-aliasing seams between adjacent triangles
      ctx.strokeStyle = `rgb(${rr}, ${gg}, ${bb})`
      ctx.lineWidth = 0.6
      ctx.stroke()

      // Built-in decorative ruled manuscript lines when no `src` image is provided
      if (!img && !isBackFacing && crumple < 0.92) {
        const vAvg = (mesh.v[i0]! + mesh.v[i1]! + mesh.v[i2]!) / 3
        const uAvg = (mesh.u[i0]! + mesh.u[i1]! + mesh.u[i2]!) / 3
        if (uAvg > 0.14 && uAvg < 0.86 && vAvg > 0.16 && vAvg < 0.84 && Math.floor(vAvg * 14) % 2 === 0) {
          ctx.strokeStyle = `rgba(38, 42, 54, ${(0.18 * (1 - crumple * 0.35)).toFixed(3)})`
          ctx.lineWidth = 0.9
          ctx.beginPath()
          ctx.moveTo((x0 + x1) * 0.5, (y0 + y1) * 0.5)
          ctx.lineTo((x1 + x2) * 0.5, (y1 + y2) * 0.5)
          ctx.stroke()
        }
      }
    }
  }
}
