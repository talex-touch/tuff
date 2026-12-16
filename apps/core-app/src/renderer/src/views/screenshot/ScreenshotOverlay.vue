<script setup lang="ts">
import type {
  ScreenshotGeometryPoint,
  ScreenshotGeometryRect,
  ScreenshotResizeHandle,
  ScreenshotSelectionAnchor
} from '@talex-touch/utils/renderer'
import {
  createScreenshotSelection,
  moveScreenshotSelection,
  nudgeScreenshotSelection,
  projectScreenshotSelection,
  resizeScreenshotSelection,
  setScreenshotSelectionSize,
  snapshotScreenshotSelection,
  screenshotGridCell
} from '@talex-touch/utils/renderer'
import type {
  ScreenshotOverlayCommand,
  ScreenshotOverlayOptions,
  ScreenshotOverlayState
} from '@talex-touch/utils/transport/events/screenshot-session'
import { ScreenshotSessionEvents } from '@talex-touch/utils/transport/events/screenshot-session'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { useI18n } from 'vue-i18n'
import {
  AnnotationDocument,
  HIT_BORDER_TOLERANCE_DIP,
  renderDocumentToPng,
  drawAnnotationObject,
  drawSelectionBox,
  DEFAULT_ANNOTATION_STYLE,
  PRESET_COLORS,
  PRESET_STROKE_WIDTHS,
  type AnnotationTool,
  type AnnotationStyle,
  type AnnotationObject,
  type AnnotationPoint
} from './annotation'
import {
  computeLoupePosition,
  computeLoupeSampleProjection,
  computeToolbarLayout,
  constrainAnnotationEndpoint,
  isEditableEventTarget,
  isMeaningfulAnnotation,
  nextCornerRadiusPreset,
  resolveAnnotationToolShortcut,
  resolveEditSurfaceGeometry,
  sampleRgbFromPixelBuffer,
  shouldDockBadgeInside,
  type InMemoryPixelBuffer
} from './screenshot-overlay-helpers'
import { getCurrentRendererPlatformState } from '~/modules/platform/renderer-platform'
import { shortcutChordLabel } from '~/modules/shortcuts/shortcut-chord'

interface PointerInteraction {
  kind: 'create' | 'move' | 'resize'
  start: ScreenshotGeometryPoint
  original?: ScreenshotGeometryRect
  handle?: ScreenshotResizeHandle
  pointerId: number
}

interface AnnotationDragState {
  kind: 'create' | 'move'
  start: AnnotationPoint
  initialObject?: AnnotationObject
  currentObject?: AnnotationObject
  movingIndex?: number
  moved?: boolean
}

interface TextDraft {
  canvasPoint: AnnotationPoint
  cssX: number
  cssY: number
  value: string
  fontSizeCss: number
}

const HANDLE_NAMES: ScreenshotResizeHandle[] = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']
const TARGET_GRID_POINTS = ['nw', 'n', 'ne', 'w', 'center', 'e', 'sw', 's', 'se'] as const
const GRID_CELL_KEYS = ['q', 'w', 'e', 'a', 's', 'd', 'z', 'x', 'c']

// 9 Viewfinder Points for clean rule-of-thirds framing when screen opens
const VIEWFINDER_POINTS = [
  { id: 'p1', x: '16.6%', y: '16.6%' },
  { id: 'p2', x: '50%', y: '16.6%' },
  { id: 'p3', x: '83.4%', y: '16.6%' },
  { id: 'p4', x: '16.6%', y: '50%' },
  { id: 'p5', x: '50%', y: '50%' },
  { id: 'p6', x: '83.4%', y: '50%' },
  { id: 'p7', x: '16.6%', y: '83.4%' },
  { id: 'p8', x: '50%', y: '83.4%' },
  { id: 'p9', x: '83.4%', y: '83.4%' }
]

const transport = useTuffTransport()
const { t } = useI18n()
// The undo/redo handlers accept ⌘ or Ctrl; the tooltip names the platform's own.
const isMacPlatform = getCurrentRendererPlatformState().isMac
const undoShortcut = shortcutChordLabel({ code: 'KeyZ' }, isMacPlatform)
const redoShortcut = shortcutChordLabel({ code: 'KeyY' }, isMacPlatform)
const handleLabels = computed<Record<ScreenshotResizeHandle, string>>(() => ({
  n: t('screenshot.overlay.handle.n'),
  ne: t('screenshot.overlay.handle.ne'),
  e: t('screenshot.overlay.handle.e'),
  se: t('screenshot.overlay.handle.se'),
  s: t('screenshot.overlay.handle.s'),
  sw: t('screenshot.overlay.handle.sw'),
  w: t('screenshot.overlay.handle.w'),
  nw: t('screenshot.overlay.handle.nw')
}))

const state = ref<ScreenshotOverlayState | null>(null)
const selection = ref<ScreenshotGeometryRect | null>(null)
const interaction = ref<PointerInteraction | null>(null)
const busy = ref(false)
const errorCode = ref('')
const widthInput = ref('')
const heightInput = ref('')
const selectedAnchor = ref<ScreenshotSelectionAnchor>('center')
const pointerLocal = ref<ScreenshotGeometryPoint | null>(null)

// DOM Elements
const toolbarRef = ref<HTMLElement | null>(null)
const frozenImgRef = ref<HTMLImageElement | null>(null)
const loupeCanvasRef = ref<HTMLCanvasElement | null>(null)
const textInputRef = ref<HTMLInputElement | null>(null)

// Live toolbar dimensions (measured via ResizeObserver so mode switches never clip off-screen)
const toolbarSize = ref({ width: 440, height: 38 })
const frozenImageLoaded = ref(false)
const copyConfirmed = ref(false)

// Pixel Loupe State (in-memory pixel cache eliminates per-pointermove GPU getImageData readbacks)
const loupeColorHex = ref('#007AFF')
const loupeColorRgb = ref('0, 122, 255')
let frozenPixelBuffer: InMemoryPixelBuffer | null = null
let frozenPixelSourceSrc = ''

// 9-grid keyboard navigation state
const gridNavActive = ref(false)
const gridStack = ref<ScreenshotGeometryRect[]>([])

// Inline Annotation Editing state
const isEditing = computed(() => state.value?.phase === 'editing')
const editState = computed(() => state.value?.edit ?? null)
const annotationDoc = shallowRef(new AnnotationDocument())
const annotationVersion = ref(0)
const activeTool = ref<AnnotationTool>('rectangle')
const currentStyle = ref<AnnotationStyle>({ ...DEFAULT_ANNOTATION_STYLE })
const styleCapsuleOpen = ref(false)
const baseImage = ref<HTMLImageElement | null>(null)
const canvasRef = ref<HTMLCanvasElement | null>(null)
const annotationDrag = ref<AnnotationDragState | null>(null)
const textDraft = ref<TextDraft | null>(null)

const canUndo = computed(() => {
  void annotationVersion.value
  return annotationDoc.value.canUndo
})
const canRedo = computed(() => {
  void annotationVersion.value
  return annotationDoc.value.canRedo
})

let pointerSequence = 0
let disposeStateListener: (() => void) | null = null
let toolbarResizeObserver: ResizeObserver | null = null
let lastHitTestAt = 0
let suppressEscapeUntil = 0
let commitDebounceTimer: ReturnType<typeof setTimeout> | null = null
let errorDismissTimer: ReturnType<typeof setTimeout> | null = null
let copyConfirmTimer: ReturnType<typeof setTimeout> | null = null

function bumpAnnotationState(): void {
  annotationVersion.value += 1
}

function showError(code: string): void {
  errorCode.value = code
  if (errorDismissTimer) clearTimeout(errorDismissTimer)
  errorDismissTimer = setTimeout(() => {
    errorCode.value = ''
    errorDismissTimer = null
  }, 3500)
}

function clearError(): void {
  errorCode.value = ''
  if (errorDismissTimer) {
    clearTimeout(errorDismissTimer)
    errorDismissTimer = null
  }
}

function flashCopyConfirmed(): void {
  copyConfirmed.value = true
  if (copyConfirmTimer) clearTimeout(copyConfirmTimer)
  copyConfirmTimer = setTimeout(() => {
    copyConfirmed.value = false
    copyConfirmTimer = null
  }, 1400)
}

const displayBounds = computed<ScreenshotGeometryRect | null>(
  () => state.value?.display?.bounds ?? null
)
const selectionBounds = computed<ScreenshotGeometryRect | null>(
  () => state.value?.desktopBounds ?? displayBounds.value
)
const isFrozen = computed(() => state.value?.mode === 'frozen')
const isObjectMode = computed(() => state.value?.targetMode === 'object')

const localCandidate = computed<ScreenshotGeometryRect | null>(() => {
  const current = state.value?.candidate?.bounds
  const display = displayBounds.value
  if (!current || !display) return null
  return projectScreenshotSelection(current, display)
})

const localSelection = computed<ScreenshotGeometryRect | null>(() => {
  const current = selection.value
  const display = displayBounds.value
  if (!current || !display) return null
  return projectScreenshotSelection(current, display)
})

const candidateStyle = computed(() => {
  const candidate = localCandidate.value
  if (!candidate) return { display: 'none' }
  return {
    left: `${candidate.x}px`,
    top: `${candidate.y}px`,
    width: `${candidate.width}px`,
    height: `${candidate.height}px`
  }
})

const selectionStyle = computed(() => {
  const current = localSelection.value
  if (!current) return { display: 'none' }
  const cornerRadius = optionState.value?.cornerRadius ?? 0
  return {
    left: `${current.x}px`,
    top: `${current.y}px`,
    width: `${current.width}px`,
    height: `${current.height}px`,
    ...(cornerRadius > 0 ? { borderRadius: `${cornerRadius}px` } : {})
  }
})

const editSurface = computed(() => {
  const edit = editState.value
  const display = displayBounds.value
  if (!edit || !display) return null
  return resolveEditSurfaceGeometry(edit.bounds, display, edit.width, edit.height)
})

const editCanvasScale = computed(() => editSurface.value?.scale ?? 1)

const editContainerStyle = computed(() => {
  const surface = editSurface.value
  if (!surface) return { display: 'none' }
  const cornerRadius = optionState.value?.cornerRadius ?? 0
  return {
    left: `${surface.localBounds.x}px`,
    top: `${surface.localBounds.y}px`,
    width: `${surface.localBounds.width}px`,
    height: `${surface.localBounds.height}px`,
    ...(cornerRadius > 0 ? { borderRadius: `${cornerRadius}px` } : {})
  }
})

const safeAreaInsets = computed(() => ({
  top: state.value?.safeAreaInsets?.top ?? 0,
  right: state.value?.safeAreaInsets?.right ?? 0,
  bottom: state.value?.safeAreaInsets?.bottom ?? 0,
  left: state.value?.safeAreaInsets?.left ?? 0
}))

const selectionBadgeInside = computed(() =>
  shouldDockBadgeInside(localSelection.value, safeAreaInsets.value.top)
)

const candidateBadgeInside = computed(() =>
  shouldDockBadgeInside(localCandidate.value, safeAreaInsets.value.top)
)

const overlayStyle = computed<Record<string, string>>(() => ({
  '--screenshot-safe-top': `${safeAreaInsets.value.top}px`,
  '--screenshot-safe-right': `${safeAreaInsets.value.right}px`,
  '--screenshot-safe-bottom': `${safeAreaInsets.value.bottom}px`,
  '--screenshot-safe-left': `${safeAreaInsets.value.left}px`
}))

// Whether to show the Pixel Magnifier Loupe
const showLoupe = computed(() => {
  if (
    !isFrozen.value ||
    !frozenImageLoaded.value ||
    isEditing.value ||
    gridNavActive.value ||
    !pointerLocal.value
  ) {
    return false
  }
  if (interaction.value?.kind === 'create' || interaction.value?.kind === 'resize') return true
  return !selection.value
})

// Dynamic Loupe positioning (flips near edges and clamps cleanly inside safe area)
const loupeStyle = computed(() => {
  const pt = pointerLocal.value
  const display = displayBounds.value
  if (!pt || !display) return null
  const pos = computeLoupePosition(pt, display, safeAreaInsets.value)
  return {
    left: `${pos.left}px`,
    top: `${pos.top}px`
  }
})

// Smart Toolbar positioning: anchors to localSelection, flips above near bottom, and decides style capsule side
const toolbarLayout = computed(() => {
  const sel = localSelection.value
  const display = displayBounds.value
  if (!sel || !display) return null
  return computeToolbarLayout(sel, display, safeAreaInsets.value, toolbarSize.value)
})

const toolbarStyle = computed(() => {
  const layout = toolbarLayout.value
  if (!layout) return { display: 'none' }
  return {
    position: 'absolute' as const,
    left: `${layout.left}px`,
    top: `${layout.top}px`
  }
})

const styleCapsuleBelow = computed(() => toolbarLayout.value?.styleCapsulePlacement === 'below')

const optionState = computed(() => state.value?.options)
const hasOutputTarget = computed(() => Boolean(selection.value || state.value?.candidate))

// Active 9-grid region being navigated
const currentGridRegion = computed<ScreenshotGeometryRect | null>(() => {
  if (!gridNavActive.value || !displayBounds.value) return null
  return gridStack.value[gridStack.value.length - 1] ?? displayBounds.value
})

const gridCells = computed(() => {
  const region = currentGridRegion.value
  if (!region) return []
  return Array.from({ length: 9 }, (_, index) => ({
    index,
    key: GRID_CELL_KEYS[index].toUpperCase(),
    rect: screenshotGridCell(region, index)!
  }))
})

function localToGlobal(event: PointerEvent): ScreenshotGeometryPoint | null {
  const display = displayBounds.value
  if (!display) return null
  if (Number.isFinite(event.screenX) && Number.isFinite(event.screenY)) {
    return { x: event.screenX, y: event.screenY }
  }
  return {
    x: display.x + event.clientX,
    y: display.y + event.clientY
  }
}

function updateInputs(rect: ScreenshotGeometryRect | null): void {
  widthInput.value = rect ? String(Math.round(rect.width)) : ''
  heightInput.value = rect ? String(Math.round(rect.height)) : ''
}

function cacheFrozenPixelBuffer(img: HTMLImageElement): void {
  const src = img.currentSrc || img.src
  if (frozenPixelBuffer && frozenPixelSourceSrc === src) return
  frozenPixelBuffer = null
  frozenPixelSourceSrc = src
  if (img.naturalWidth <= 0 || img.naturalHeight <= 0) return
  try {
    const offscreen = document.createElement('canvas')
    offscreen.width = img.naturalWidth
    offscreen.height = img.naturalHeight
    const offCtx = offscreen.getContext('2d', { willReadFrequently: true })
    if (!offCtx) return
    offCtx.drawImage(img, 0, 0)
    const imageData = offCtx.getImageData(0, 0, img.naturalWidth, img.naturalHeight)
    frozenPixelBuffer = {
      data: imageData.data,
      width: imageData.width,
      height: imageData.height,
      format: 'rgba'
    }
  } catch {
    frozenPixelBuffer = null
  }
}

function handleFrozenImageLoad(): void {
  frozenImageLoaded.value = true
  const img = frozenImgRef.value
  if (img) {
    cacheFrozenPixelBuffer(img)
  }
  const pt = pointerLocal.value
  if (pt) {
    void nextTick(() => updateLoupeCanvas(pt.x, pt.y))
  }
}

async function dispatchCommand(command: ScreenshotOverlayCommand): Promise<boolean> {
  const current = state.value
  if (!current) return false
  clearError()
  try {
    const response = await transport.send(ScreenshotSessionEvents.overlay.command, {
      sessionId: current.sessionId,
      command
    })
    return response.accepted
  } catch {
    showError('transport-failed')
    return false
  }
}

function updateLoupeCanvas(localX: number, localY: number): void {
  const canvas = loupeCanvasRef.value
  const img = frozenImgRef.value
  const display = displayBounds.value
  if (!canvas || !img || !display) return
  if (!img.complete || img.naturalWidth === 0) return

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  const dipSampleW = 16
  const dipSampleH = 12
  const projection = computeLoupeSampleProjection(
    localX,
    localY,
    display.width,
    display.height,
    img.naturalWidth,
    img.naturalHeight,
    dipSampleW,
    dipSampleH,
    canvas.width,
    canvas.height
  )
  if (!projection) return

  ctx.imageSmoothingEnabled = false
  ctx.fillStyle = '#0b0c0e'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  if (projection.sw > 0 && projection.sh > 0) {
    ctx.drawImage(
      img,
      projection.sx,
      projection.sy,
      projection.sw,
      projection.sh,
      projection.dx,
      projection.dy,
      projection.dw,
      projection.dh
    )
  }

  // Sample exact target pixel color in O(1) from the cached in-memory pixel buffer
  // (zero GPU `ctx.getImageData` readbacks during pointer movement).
  const sampled = sampleRgbFromPixelBuffer(
    frozenPixelBuffer,
    localX,
    localY,
    display.width,
    display.height
  )
  if (sampled) {
    loupeColorHex.value = sampled.hex
    loupeColorRgb.value = sampled.rgb
  }

  // Pixel grid overlay
  const { cellW, cellH, centerCellX, centerCellY } = projection
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.08)'
  ctx.lineWidth = 0.5
  for (let x = 1; x < dipSampleW; x++) {
    ctx.beginPath()
    ctx.moveTo(x * cellW, 0)
    ctx.lineTo(x * cellW, canvas.height)
    ctx.stroke()
  }
  for (let y = 1; y < dipSampleH; y++) {
    ctx.beginPath()
    ctx.moveTo(0, y * cellH)
    ctx.lineTo(canvas.width, y * cellH)
    ctx.stroke()
  }

  // Dual-ring center pixel indicator (visible on both bright white and dark/blue surfaces)
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)'
  ctx.lineWidth = 2.5
  ctx.strokeRect(centerCellX, centerCellY, cellW, cellH)
  ctx.strokeStyle = '#007AFF'
  ctx.lineWidth = 1.25
  ctx.strokeRect(centerCellX, centerCellY, cellW, cellH)
}

function startCreate(event: PointerEvent): void {
  if (busy.value || isEditing.value || gridNavActive.value || event.button !== 0) return
  const point = localToGlobal(event)
  if (!point) return
  interaction.value = {
    kind: 'create',
    start: point,
    pointerId: event.pointerId
  }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function startMove(event: PointerEvent): void {
  if (
    busy.value ||
    isEditing.value ||
    gridNavActive.value ||
    event.button !== 0 ||
    !localSelection.value
  )
    return
  const point = localToGlobal(event)
  if (!point || !selection.value) return
  interaction.value = {
    kind: 'move',
    start: point,
    original: { ...selection.value },
    pointerId: event.pointerId
  }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function startResize(handle: ScreenshotResizeHandle, event: PointerEvent): void {
  if (busy.value || isEditing.value || event.button !== 0 || !selection.value) return
  const point = localToGlobal(event)
  if (!point) return
  interaction.value = {
    kind: 'resize',
    handle,
    start: point,
    original: { ...selection.value },
    pointerId: event.pointerId
  }
  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)
}

function updatePointer(event: PointerEvent): void {
  pointerLocal.value = { x: event.clientX, y: event.clientY }
  updateLoupeCanvas(event.clientX, event.clientY)

  if (isEditing.value || gridNavActive.value) return
  const currentInteraction = interaction.value
  const bounds = selectionBounds.value
  const point = localToGlobal(event)
  if (!bounds || !point) return
  if (!currentInteraction) {
    if (selection.value || !isObjectMode.value) return
    if (performance.now() - lastHitTestAt >= 48) {
      lastHitTestAt = performance.now()
      void dispatchCommand({ type: 'pointer', point, sequence: ++pointerSequence })
    }
    return
  }

  if (currentInteraction.kind === 'create') {
    selection.value = createScreenshotSelection(currentInteraction.start, point, bounds, 4)
  } else if (currentInteraction.original) {
    const deltaX = point.x - currentInteraction.start.x
    const deltaY = point.y - currentInteraction.start.y
    selection.value =
      currentInteraction.kind === 'move'
        ? moveScreenshotSelection(currentInteraction.original, deltaX, deltaY, bounds)
        : resizeScreenshotSelection(
            currentInteraction.original,
            currentInteraction.handle ?? 'se',
            deltaX,
            deltaY,
            bounds,
            {
              aspectRatio: optionState.value?.aspectRatio
            }
          )
  }
  updateInputs(selection.value)
}

async function selectCandidate(): Promise<void> {
  const candidate = state.value?.candidate
  if (!candidate || busy.value) return
  const next = snapshotScreenshotSelection(candidate.bounds)
  selection.value = next
  updateInputs(next)
  await dispatchCommand({
    type: 'lock-candidate',
    sequence: candidate.sequence
  })
}

async function cycleCandidateLevel(): Promise<void> {
  const candidate = state.value?.candidate
  if (!candidate || busy.value || candidate.levels <= 1) return
  const nextLevel = (candidate.level + 1) % candidate.levels
  await dispatchCommand({
    type: 'set-candidate-level',
    sequence: candidate.sequence,
    level: nextLevel
  })
}

async function finishPointer(event: PointerEvent): Promise<void> {
  const currentInteraction = interaction.value
  if (!currentInteraction) return
  const point = localToGlobal(event)
  const candidateClick =
    currentInteraction.kind === 'create' &&
    point !== null &&
    Math.hypot(point.x - currentInteraction.start.x, point.y - currentInteraction.start.y) < 6 &&
    Boolean(state.value?.candidate)
  if (!candidateClick) {
    updatePointer(event)
  }
  interaction.value = null
  if (candidateClick) {
    await selectCandidate()
    return
  }
  if (selection.value) {
    await dispatchCommand({
      type: 'set-selection',
      selection: snapshotScreenshotSelection(selection.value)
    })
  }
}

async function setTargetMode(targetMode: 'free-region' | 'object'): Promise<void> {
  if (state.value?.targetMode === targetMode) return
  const accepted = await dispatchCommand({ type: 'set-target-mode', targetMode })
  if (accepted && state.value) {
    state.value = {
      ...state.value,
      targetMode,
      candidate: undefined,
      selection: undefined
    }
  }
  selection.value = null
  updateInputs(null)
}

async function setOption(patch: Partial<ScreenshotOverlayOptions>): Promise<void> {
  await dispatchCommand({ type: 'set-options', options: patch })
}

function toggleCursor(): void {
  void setOption({ cursor: !optionState.value?.cursor })
}

function cycleCornerRadius(): void {
  void setOption({ cornerRadius: nextCornerRadiusPreset(optionState.value?.cornerRadius) })
}

async function applyManualSize(): Promise<void> {
  const bounds = selectionBounds.value
  const current = selection.value
  if (!bounds || !current) return
  const width = Number(widthInput.value)
  const height = Number(heightInput.value)
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    updateInputs(current)
    return
  }
  const next = setScreenshotSelectionSize(current, width, height, bounds, {
    aspectRatio: optionState.value?.aspectRatio,
    anchor: selectedAnchor.value
  })
  selection.value = next
  updateInputs(next)
  await dispatchCommand({ type: 'set-selection', selection: snapshotScreenshotSelection(next) })
}

async function clearSelection(): Promise<void> {
  if (!selection.value) return
  selection.value = null
  updateInputs(null)
  await dispatchCommand({ type: 'clear-selection' })
}

// 9-Grid keyboard navigation handlers
function toggleGridNav(): void {
  if (selection.value || isEditing.value) return
  gridNavActive.value = !gridNavActive.value
  gridStack.value = []
}

function selectGridCell(index: number): void {
  const region = currentGridRegion.value
  if (!region) return
  const next = screenshotGridCell(region, index)
  if (!next) return
  gridStack.value.push(next)
}

function popGridNav(): void {
  if (gridStack.value.length > 0) {
    gridStack.value.pop()
  } else {
    gridNavActive.value = false
  }
}

// Inline Annotation Editing Handlers
function clearPendingEditCommit(): void {
  if (commitDebounceTimer) {
    clearTimeout(commitDebounceTimer)
    commitDebounceTimer = null
  }
}

function commitTextDraft(): void {
  const draft = textDraft.value
  if (!draft) return
  textDraft.value = null
  const text = draft.value.trim()
  if (!text) return
  const scale = editCanvasScale.value
  const fontSize = Math.round(draft.fontSizeCss * scale)
  annotationDoc.value.add({
    id: `anno_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    kind: 'text',
    x: draft.canvasPoint.x,
    y: draft.canvasPoint.y + fontSize * 0.85,
    text,
    color: currentStyle.value.color,
    strokeWidth: Math.max(1, Math.round(scale)),
    fontSize
  })
  bumpAnnotationState()
  redrawCanvas()
  void scheduleCommitEdit()
}

function cancelTextDraft(): void {
  textDraft.value = null
}

function selectAnnotationTool(tool: AnnotationTool): void {
  if (textDraft.value) commitTextDraft()
  activeTool.value = tool
  if (tool !== 'select') {
    annotationDoc.value.selectedIndex = null
    redrawCanvas()
  }
}

async function startEdit(): Promise<void> {
  if (!selection.value || busy.value || isEditing.value) return
  busy.value = true
  const accepted = await dispatchCommand({ type: 'begin-edit' })
  busy.value = false
  if (accepted) {
    annotationDoc.value = new AnnotationDocument()
    annotationDrag.value = null
    textDraft.value = null
    styleCapsuleOpen.value = false
    bumpAnnotationState()
  }
}

async function endEdit(): Promise<void> {
  if (!isEditing.value || busy.value) return
  clearPendingEditCommit()
  cancelTextDraft()
  annotationDrag.value = null
  styleCapsuleOpen.value = false
  busy.value = true
  await dispatchCommand({ type: 'end-edit' })
  busy.value = false
  baseImage.value = null
}

function redrawCanvas(): void {
  const canvas = canvasRef.value
  const img = baseImage.value
  if (!canvas || !img) return
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.clearRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

  const activeDrag = annotationDrag.value
  for (const [index, obj] of annotationDoc.value.objects.entries()) {
    if (
      activeDrag?.kind === 'move' &&
      activeDrag.movingIndex === index &&
      activeDrag.currentObject
    ) {
      drawAnnotationObject(ctx, activeDrag.currentObject)
    } else {
      drawAnnotationObject(ctx, obj)
    }
  }

  if (activeDrag?.kind === 'create' && activeDrag.currentObject) {
    drawAnnotationObject(ctx, activeDrag.currentObject)
  }

  const selected =
    activeDrag?.kind === 'move' && activeDrag.currentObject
      ? activeDrag.currentObject
      : annotationDoc.value.selectedObject
  if (selected && activeTool.value === 'select') {
    const bounds = AnnotationDocument.getBounds(selected)
    drawSelectionBox(ctx, bounds, 1 / editCanvasScale.value)
  }
}

async function scheduleCommitEdit(): Promise<void> {
  clearPendingEditCommit()
  commitDebounceTimer = setTimeout(async () => {
    commitDebounceTimer = null
    const edit = editState.value
    const img = baseImage.value
    if (!edit || !img || !isEditing.value) return
    try {
      const pngBytes = await renderDocumentToPng(img, edit.width, edit.height, annotationDoc.value)
      await dispatchCommand({
        type: 'commit-edit',
        editId: edit.editId,
        revision: annotationDoc.value.revision,
        png: pngBytes
      })
    } catch {
      // Ignored; next edit or output action will re-commit
    }
  }, 100)
}

function getCanvasPoint(event: PointerEvent): AnnotationPoint | null {
  const canvas = canvasRef.value
  if (!canvas) return null
  const rect = canvas.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return null
  const scaleX = canvas.width / rect.width
  const scaleY = canvas.height / rect.height
  return {
    x: (event.clientX - rect.left) * scaleX,
    y: (event.clientY - rect.top) * scaleY
  }
}

function handleCanvasPointerDown(event: PointerEvent): void {
  if (event.button !== 0 || !isEditing.value) return
  if (textDraft.value) {
    commitTextDraft()
  }
  const pt = getCanvasPoint(event)
  if (!pt) return
  const scale = editCanvasScale.value

  if (activeTool.value === 'text') {
    const surface = editSurface.value
    const fontSizeCss = Math.max(14, currentStyle.value.strokeWidth * 4 + 8)
    const cssX = surface
      ? Math.min(Math.max(4, pt.x / surface.scaleX), Math.max(4, surface.localBounds.width - 96))
      : pt.x
    const cssY = surface
      ? Math.min(
          Math.max(4, pt.y / surface.scaleY - fontSizeCss * 0.5),
          Math.max(4, surface.localBounds.height - fontSizeCss - 12)
        )
      : pt.y
    textDraft.value = {
      canvasPoint: pt,
      cssX: Math.round(cssX),
      cssY: Math.round(cssY),
      value: '',
      fontSizeCss
    }
    void nextTick(() => {
      textInputRef.value?.focus()
    })
    return
  }

  ;(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId)

  if (activeTool.value === 'select') {
    const hitIdx = annotationDoc.value.hitTest(pt, HIT_BORDER_TOLERANCE_DIP * scale)
    annotationDoc.value.selectedIndex = hitIdx
    if (hitIdx !== null) {
      const initialObj = annotationDoc.value.objects[hitIdx]
      annotationDrag.value = {
        kind: 'move',
        start: pt,
        initialObject: initialObj,
        currentObject: initialObj,
        movingIndex: hitIdx,
        moved: false
      }
    }
    redrawCanvas()
    return
  }

  annotationDoc.value.selectedIndex = null
  const id = `anno_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`
  const style = currentStyle.value
  const scaledStrokeWidth = Math.max(1, Math.round(style.strokeWidth * scale))
  let initialObj: AnnotationObject

  switch (activeTool.value) {
    case 'rectangle':
      initialObj = {
        id,
        kind: 'rectangle',
        x: pt.x,
        y: pt.y,
        width: 0,
        height: 0,
        color: style.color,
        strokeWidth: scaledStrokeWidth,
        filled: style.filled
      }
      break
    case 'ellipse':
      initialObj = {
        id,
        kind: 'ellipse',
        x: pt.x,
        y: pt.y,
        width: 0,
        height: 0,
        color: style.color,
        strokeWidth: scaledStrokeWidth,
        filled: style.filled
      }
      break
    case 'arrow':
      initialObj = {
        id,
        kind: 'arrow',
        start: pt,
        end: pt,
        color: style.color,
        strokeWidth: scaledStrokeWidth
      }
      break
    case 'line':
      initialObj = {
        id,
        kind: 'line',
        start: pt,
        end: pt,
        color: style.color,
        strokeWidth: scaledStrokeWidth
      }
      break
    case 'brush':
      initialObj = {
        id,
        kind: 'brush',
        points: [pt],
        color: style.color,
        strokeWidth: scaledStrokeWidth
      }
      break
    case 'pixelate':
      initialObj = {
        id,
        kind: 'pixelate',
        x: pt.x,
        y: pt.y,
        width: 0,
        height: 0,
        color: '',
        strokeWidth: 0,
        blockSize: Math.max(6, Math.round(8 * scale))
      }
      break
    default:
      return
  }

  annotationDrag.value = {
    kind: 'create',
    start: pt,
    initialObject: initialObj,
    currentObject: initialObj
  }
  redrawCanvas()
}

function handleCanvasPointerMove(event: PointerEvent): void {
  if (!annotationDrag.value || !isEditing.value) return
  const pt = getCanvasPoint(event)
  if (!pt) return
  const drag = annotationDrag.value

  if (drag.kind === 'create' && drag.initialObject) {
    const init = drag.initialObject
    switch (init.kind) {
      case 'rectangle': {
        const end = constrainAnnotationEndpoint('rectangle', drag.start, pt, event.shiftKey)
        const x = Math.min(drag.start.x, end.x)
        const y = Math.min(drag.start.y, end.y)
        const width = Math.abs(end.x - drag.start.x)
        const height = Math.abs(end.y - drag.start.y)
        drag.currentObject = { ...init, x, y, width, height }
        break
      }
      case 'ellipse': {
        const end = constrainAnnotationEndpoint('ellipse', drag.start, pt, event.shiftKey)
        const x = Math.min(drag.start.x, end.x)
        const y = Math.min(drag.start.y, end.y)
        const width = Math.abs(end.x - drag.start.x)
        const height = Math.abs(end.y - drag.start.y)
        drag.currentObject = { ...init, x, y, width, height }
        break
      }
      case 'arrow':
      case 'line': {
        const end = constrainAnnotationEndpoint(init.kind, drag.start, pt, event.shiftKey)
        drag.currentObject = { ...init, end }
        break
      }
      case 'brush': {
        const points = [...(init.points || []), pt]
        drag.currentObject = { ...init, points }
        drag.initialObject = { ...init, points }
        break
      }
      case 'pixelate': {
        const x = Math.min(drag.start.x, pt.x)
        const y = Math.min(drag.start.y, pt.y)
        const width = Math.abs(pt.x - drag.start.x)
        const height = Math.abs(pt.y - drag.start.y)
        drag.currentObject = { ...init, x, y, width, height }
        break
      }
    }
    redrawCanvas()
  } else if (drag.kind === 'move' && drag.initialObject) {
    const deltaX = pt.x - drag.start.x
    const deltaY = pt.y - drag.start.y
    if (deltaX !== 0 || deltaY !== 0) {
      drag.moved = true
    }
    drag.currentObject = AnnotationDocument.translate(drag.initialObject, deltaX, deltaY)
    redrawCanvas()
  }
}

function handleCanvasPointerUp(_event: PointerEvent): void {
  if (!annotationDrag.value) return
  const drag = annotationDrag.value
  annotationDrag.value = null

  let changed = false
  if (drag.kind === 'create' && drag.currentObject) {
    if (isMeaningfulAnnotation(drag.currentObject, Math.max(2, editCanvasScale.value))) {
      annotationDoc.value.add(drag.currentObject)
      changed = true
    }
  } else if (
    drag.kind === 'move' &&
    drag.moved &&
    drag.movingIndex !== undefined &&
    drag.currentObject
  ) {
    annotationDoc.value.replace(drag.movingIndex, drag.currentObject)
    annotationDoc.value.selectedIndex = drag.movingIndex
    changed = true
  }

  if (changed) {
    bumpAnnotationState()
    void scheduleCommitEdit()
  }
  redrawCanvas()
}

function undoAnnotation(): void {
  if (annotationDoc.value.undo()) {
    bumpAnnotationState()
    redrawCanvas()
    void scheduleCommitEdit()
  }
}

function redoAnnotation(): void {
  if (annotationDoc.value.redo()) {
    bumpAnnotationState()
    redrawCanvas()
    void scheduleCommitEdit()
  }
}

function deleteSelectedAnnotation(): void {
  if (annotationDoc.value.selectedIndex !== null) {
    annotationDoc.value.remove(annotationDoc.value.selectedIndex)
    annotationDoc.value.selectedIndex = null
    bumpAnnotationState()
    redrawCanvas()
    void scheduleCommitEdit()
  }
}

// Output command runner with edit revision pass-through
async function runOutput(action: 'copy' | 'save' | 'confirm'): Promise<void> {
  if (busy.value) return
  if (textDraft.value) commitTextDraft()
  clearPendingEditCommit()
  busy.value = true
  const revision = isEditing.value ? annotationDoc.value.revision : undefined

  // If in edit mode, commit the latest PNG only when this revision has not yet been committed
  if (
    isEditing.value &&
    editState.value &&
    baseImage.value &&
    editState.value.committedRevision !== annotationDoc.value.revision
  ) {
    try {
      const pngBytes = await renderDocumentToPng(
        baseImage.value,
        editState.value.width,
        editState.value.height,
        annotationDoc.value
      )
      await dispatchCommand({
        type: 'commit-edit',
        editId: editState.value.editId,
        revision: annotationDoc.value.revision,
        png: pngBytes
      })
    } catch {
      // Continue to output
    }
  }

  const result = await dispatchCommand({ type: action, revision })
  busy.value = false
  if (result && action === 'copy') {
    flashCopyConfirmed()
  } else if (!result) {
    showError('command-rejected')
  }
}

async function confirm(): Promise<void> {
  await runOutput('confirm')
}

async function cancel(): Promise<void> {
  if (busy.value) return
  clearPendingEditCommit()
  cancelTextDraft()
  busy.value = true
  const result = await dispatchCommand({ type: 'cancel' })
  busy.value = false
  if (!result) {
    showError('command-rejected')
  }
}

function handleKeydown(event: KeyboardEvent): void {
  if (Date.now() < suppressEscapeUntil && event.key === 'Escape') {
    event.preventDefault()
    return
  }

  // Never hijack typing inside dimension inputs, anchor/aspect selects, or inline text entry
  if (isEditableEventTarget(event.target)) {
    if (event.key === 'Escape') {
      event.preventDefault()
      ;(event.target as HTMLElement | null)?.blur?.()
    }
    return
  }

  if (event.key === 'Escape') {
    event.preventDefault()
    if (styleCapsuleOpen.value) {
      styleCapsuleOpen.value = false
      return
    }
    if (gridNavActive.value) {
      gridNavActive.value = false
      gridStack.value = []
      return
    }
    if (isEditing.value) {
      void endEdit()
      return
    }
    if (selection.value) {
      void clearSelection()
      return
    }
    void cancel()
    return
  }

  // Cmd/Ctrl+C and Cmd/Ctrl+S quick output actions whenever a target exists
  if ((event.metaKey || event.ctrlKey) && !event.altKey && hasOutputTarget.value) {
    const lower = event.key.toLowerCase()
    if (lower === 'c') {
      event.preventDefault()
      void runOutput('copy')
      return
    }
    if (lower === 's') {
      event.preventDefault()
      void runOutput('save')
      return
    }
  }

  // Space toggles free-region vs object mode when no selection
  if (event.key === ' ' && !selection.value && !isEditing.value && !gridNavActive.value) {
    event.preventDefault()
    void setTargetMode(isObjectMode.value ? 'free-region' : 'object')
    return
  }

  // In 9-grid navigation keys
  if (gridNavActive.value) {
    if (event.key === 'Backspace' || event.key === 'Delete') {
      event.preventDefault()
      popGridNav()
      return
    }
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      const reg = currentGridRegion.value
      if (reg) {
        selection.value = reg
        updateInputs(reg)
        gridNavActive.value = false
        gridStack.value = []
        void dispatchCommand({
          type: 'set-selection',
          selection: snapshotScreenshotSelection(reg),
          source: 'grid'
        })
      }
      return
    }
    const lowerKey = event.key.toLowerCase()
    const cellIdx = GRID_CELL_KEYS.indexOf(lowerKey)
    if (cellIdx !== -1) {
      event.preventDefault()
      void selectGridCell(cellIdx)
      return
    }
    const num = Number(event.key)
    if (num >= 1 && num <= 9) {
      event.preventDefault()
      void selectGridCell(num - 1)
      return
    }
    return
  }

  // In edit mode keys
  if (isEditing.value) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
      event.preventDefault()
      if (event.shiftKey) redoAnnotation()
      else undoAnnotation()
      return
    }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'y') {
      event.preventDefault()
      redoAnnotation()
      return
    }
    if (!event.metaKey && !event.ctrlKey && !event.altKey) {
      const toolShortcut = resolveAnnotationToolShortcut(event.key)
      if (toolShortcut) {
        event.preventDefault()
        selectAnnotationTool(toolShortcut)
        return
      }
    }
    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault()
      deleteSelectedAnnotation()
      return
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      void confirm()
      return
    }
    return
  }

  // In selection/candidate mode keys
  if (event.key === 'Enter') {
    event.preventDefault()
    void confirm()
    return
  }

  // 'G' toggles 9-grid navigation
  if ((event.key === 'g' || event.key === 'G') && !selection.value) {
    event.preventDefault()
    toggleGridNav()
    return
  }

  // 'E' starts annotation edit when selection exists
  if ((event.key === 'e' || event.key === 'E') && selection.value) {
    event.preventDefault()
    void startEdit()
    return
  }

  // Tab cycles candidate hierarchy level
  if (event.key === 'Tab' && state.value?.candidate) {
    event.preventDefault()
    void cycleCandidateLevel()
    return
  }

  // Backspace clears selection
  if ((event.key === 'Backspace' || event.key === 'Delete') && selection.value) {
    event.preventDefault()
    void clearSelection()
    return
  }

  const directions = {
    ArrowLeft: 'left',
    ArrowRight: 'right',
    ArrowUp: 'up',
    ArrowDown: 'down'
  } as const
  const direction = directions[event.key as keyof typeof directions]
  if (!direction || !selection.value || !selectionBounds.value) return
  event.preventDefault()
  const next = nudgeScreenshotSelection(
    selection.value,
    direction,
    event.shiftKey,
    selectionBounds.value,
    event.altKey ? 10 : 1,
    {
      aspectRatio: optionState.value?.aspectRatio,
      anchor: selectedAnchor.value
    }
  )
  selection.value = next
  updateInputs(next)
  void dispatchCommand({ type: 'set-selection', selection: snapshotScreenshotSelection(next) })
}

// Watch frozen frame URL changes so loupe only activates once pixels are ready
watch(
  () => state.value?.display?.frozenTfileUrl,
  (nextUrl) => {
    if (nextUrl !== frozenPixelSourceSrc) {
      frozenPixelBuffer = null
      frozenPixelSourceSrc = ''
    }
    frozenImageLoaded.value = Boolean(
      frozenImgRef.value?.complete && frozenImgRef.value.naturalWidth > 0
    )
    if (frozenImageLoaded.value) {
      handleFrozenImageLoad()
    }
  }
)

// Keep toolbar measurements reactive across mode switches (free-region / object / edit)
watch(toolbarRef, (el) => {
  toolbarResizeObserver?.disconnect()
  toolbarResizeObserver = null
  if (!el) return
  const syncSize = (): void => {
    if (el.offsetWidth > 0 && el.offsetHeight > 0) {
      toolbarSize.value = { width: el.offsetWidth, height: el.offsetHeight }
    }
  }
  syncSize()
  if (typeof ResizeObserver !== 'undefined') {
    toolbarResizeObserver = new ResizeObserver(syncSize)
    toolbarResizeObserver.observe(el)
  }
})

// Watch edit state to load base image
watch(
  () => state.value?.edit?.sourceUrl,
  (sourceUrl) => {
    if (sourceUrl) {
      const img = new Image()
      img.crossOrigin = 'anonymous'
      img.onload = () => {
        if (state.value?.edit?.sourceUrl !== sourceUrl) return
        baseImage.value = img
        redrawCanvas()
      }
      img.src = sourceUrl
    } else {
      baseImage.value = null
    }
  },
  { immediate: true }
)

onMounted(async () => {
  window.addEventListener('keydown', handleKeydown)
  disposeStateListener = transport.on(ScreenshotSessionEvents.overlay.state, (nextState) => {
    if (state.value && nextState.sessionId !== state.value.sessionId) return
    pointerSequence = Math.max(
      pointerSequence,
      nextState.pointerSequence ?? 0,
      nextState.candidate?.sequence ?? 0
    )
    state.value = nextState
    if (!interaction.value) {
      selection.value = nextState.selection ?? null
      updateInputs(selection.value)
    }
  })

  try {
    const initial = await transport.send(ScreenshotSessionEvents.overlay.ready, undefined)
    pointerSequence = Math.max(
      pointerSequence,
      initial.pointerSequence ?? 0,
      initial.candidate?.sequence ?? 0
    )
    state.value = initial
    selection.value = initial.selection ?? null
    updateInputs(selection.value)
  } catch {
    showError('overlay-unavailable')
  }
})

onBeforeUnmount(() => {
  frozenPixelBuffer = null
  frozenPixelSourceSrc = ''
  clearPendingEditCommit()
  clearError()
  if (copyConfirmTimer) {
    clearTimeout(copyConfirmTimer)
    copyConfirmTimer = null
  }
  toolbarResizeObserver?.disconnect()
  toolbarResizeObserver = null
  disposeStateListener?.()
  disposeStateListener = null
  window.removeEventListener('keydown', handleKeydown)
})
</script>

<template>
  <main
    class="screenshot-overlay"
    :class="{ 'is-live': !isFrozen, 'is-busy': busy, 'is-editing': isEditing }"
    :style="overlayStyle"
    @pointerdown="startCreate"
    @pointermove="updatePointer"
    @pointerup="finishPointer"
    @contextmenu.prevent="cancel"
  >
    <!-- Frozen frame backdrop -->
    <img
      v-if="state?.display?.frozenTfileUrl && isFrozen && !isEditing"
      ref="frozenImgRef"
      class="frozen-frame"
      :src="state?.display?.frozenTfileUrl"
      alt=""
      draggable="false"
      crossorigin="anonymous"
      @load="handleFrozenImageLoad"
    />

    <!-- Transparent feather-light mask -->
    <div v-if="!isEditing" class="desktop-mask" />

    <!-- 9-Point Viewfinder Grid (Active when no selection exists) -->
    <div
      v-if="!selection && !gridNavActive && !isEditing"
      class="viewfinder-grid"
      aria-hidden="true"
    >
      <div
        v-for="pt in VIEWFINDER_POINTS"
        :key="pt.id"
        class="viewfinder-point"
        :style="{ left: pt.x, top: pt.y }"
      >
        <span class="point-cross" />
      </div>
      <div class="viewfinder-hint">
        {{ t('screenshot.overlay.selectionHint') }}
      </div>
    </div>

    <!-- 9-Grid Keyboard Navigation Overlay -->
    <div v-if="gridNavActive && currentGridRegion" class="grid-nav-overlay">
      <div
        v-for="cell in gridCells"
        :key="cell.index"
        class="grid-nav-cell"
        :style="{
          left: `${cell.rect.x - (displayBounds?.x ?? 0)}px`,
          top: `${cell.rect.y - (displayBounds?.y ?? 0)}px`,
          width: `${cell.rect.width}px`,
          height: `${cell.rect.height}px`
        }"
        @click.stop="selectGridCell(cell.index)"
      >
        <span class="grid-cell-label">{{ cell.key }}</span>
      </div>
      <div class="grid-nav-hint">
        {{ t('screenshot.overlay.gridNavHint') }}
      </div>
    </div>

    <!-- Candidate hover highlight -->
    <section
      v-if="localCandidate && !selection && !gridNavActive && !isEditing"
      class="object-candidate"
      :style="candidateStyle"
      aria-hidden="true"
    >
      <span
        v-for="point in TARGET_GRID_POINTS"
        :key="point"
        class="target-grid-point"
        :class="`is-${point}`"
      />
      <div
        v-if="state?.candidate"
        class="candidate-tag"
        :class="{ 'is-inside': candidateBadgeInside }"
      >
        <span class="candidate-kind">{{
          state.candidate.kind === 'ui-element'
            ? t('screenshot.overlay.candidateUiElement')
            : t('screenshot.overlay.candidateWindow')
        }}</span>
        <span v-if="state.candidate.role" class="candidate-role">{{ state.candidate.role }}</span>
        <span v-if="state.candidate.levels > 1" class="candidate-level">
          {{
            t('screenshot.overlay.candidateLevel', {
              level: state.candidate.level + 1,
              levels: state.candidate.levels
            })
          }}
        </span>
      </div>
    </section>

    <!-- Normal Selection box -->
    <section
      v-if="localSelection && !isEditing"
      class="selection"
      :class="{
        'has-preview-border': optionState?.border,
        'has-preview-shadow': optionState?.shadow
      }"
      :style="selectionStyle"
      :aria-label="t('screenshot.overlay.selectionRegion')"
      @pointerdown.stop="startMove"
      @dblclick.stop="confirm"
    >
      <span
        v-for="point in TARGET_GRID_POINTS"
        :key="point"
        class="target-grid-point"
        :class="`is-${point}`"
      />
      <span class="selection-size" :class="{ 'is-inside': selectionBadgeInside }">
        {{ Math.round(selection?.width ?? 0) }} × {{ Math.round(selection?.height ?? 0) }}
      </span>
      <button
        v-for="handle in HANDLE_NAMES"
        :key="handle"
        type="button"
        class="resize-handle"
        :class="`is-${handle}`"
        :aria-label="t('screenshot.overlay.resizeHandle', { handle: handleLabels[handle] })"
        @pointerdown.stop="startResize(handle, $event)"
      />
    </section>

    <!-- Inline Annotation Canvas (CSS size in DIP, backing canvas in full Retina pixels) -->
    <div
      v-if="isEditing && editState && editSurface"
      class="annotation-canvas-container"
      :class="{ 'is-select-tool': activeTool === 'select', 'is-text-tool': activeTool === 'text' }"
      :style="editContainerStyle"
    >
      <canvas
        ref="canvasRef"
        :width="editState.width"
        :height="editState.height"
        class="annotation-canvas"
        @pointerdown="handleCanvasPointerDown"
        @pointermove="handleCanvasPointerMove"
        @pointerup="handleCanvasPointerUp"
      />
      <input
        v-if="textDraft"
        ref="textInputRef"
        v-model="textDraft.value"
        type="text"
        class="inline-text-editor"
        :placeholder="t('screenshot.editor.textPrompt')"
        :aria-label="t('screenshot.editor.textPrompt')"
        :style="{
          left: `${textDraft.cssX}px`,
          top: `${textDraft.cssY}px`,
          color: currentStyle.color,
          fontSize: `${textDraft.fontSizeCss}px`
        }"
        @pointerdown.stop
        @keydown.stop.enter.prevent="commitTextDraft"
        @keydown.stop.escape.prevent="cancelTextDraft"
        @blur="commitTextDraft"
      />
    </div>

    <!-- Pixel Magnifier Loupe: 8x Pixel Inspection with Color chip & Coordinates -->
    <aside v-if="showLoupe && loupeStyle" class="loupe-card" :style="loupeStyle" aria-hidden="true">
      <div class="loupe-canvas-wrapper">
        <canvas ref="loupeCanvasRef" width="138" height="96" class="loupe-canvas" />
      </div>
      <div class="loupe-meta">
        <div class="loupe-row">
          <span class="loupe-color-chip" :style="{ backgroundColor: loupeColorHex }" />
          <span class="loupe-color-hex">{{ loupeColorHex }}</span>
          <span class="loupe-color-rgb">{{ loupeColorRgb }}</span>
        </div>
        <div class="loupe-row secondary">
          <span class="loupe-mode-tag">{{
            isObjectMode
              ? t('screenshot.overlay.loupeObjectMode')
              : t('screenshot.overlay.loupeRegionMode')
          }}</span>
          <span class="loupe-coord">
            <template v-if="interaction?.kind === 'create' && selection">
              {{ Math.round(selection.width) }} × {{ Math.round(selection.height) }}
            </template>
            <template v-else>
              {{ Math.round(pointerLocal?.x ?? 0) }}, {{ Math.round(pointerLocal?.y ?? 0) }}
            </template>
          </span>
        </div>
      </div>
    </aside>

    <!-- Main macOS-Style Floating Toolbar: ONLY renders on the screen containing localSelection -->
    <footer
      v-if="state && localSelection"
      ref="toolbarRef"
      class="toolbar"
      :style="toolbarStyle"
      @pointerdown.stop
    >
      <!-- Normal selection controls -->
      <template v-if="!isEditing">
        <!-- Mode Switch: Free region vs Object selection -->
        <div class="segmented-control" role="group">
          <button
            type="button"
            class="seg-button"
            :class="{ active: !isObjectMode }"
            :title="t('screenshot.overlay.freeRegion')"
            @click.stop="setTargetMode('free-region')"
          >
            <i class="i-ri-crop-line" />
          </button>
          <button
            type="button"
            class="seg-button"
            :class="{ active: isObjectMode }"
            :title="t('screenshot.overlay.objectSelection')"
            @click.stop="setTargetMode('object')"
          >
            <i class="i-ri-window-line" />
          </button>
        </div>

        <span class="separator" />

        <!-- Dimension inputs with 9-Anchor selector -->
        <div v-if="!isObjectMode" class="dimension-badge">
          <select
            v-model="selectedAnchor"
            class="anchor-select"
            :title="t('screenshot.overlay.anchor')"
            @change="applyManualSize"
          >
            <option value="nw">↖</option>
            <option value="n">↑</option>
            <option value="ne">↗</option>
            <option value="w">←</option>
            <option value="center">·</option>
            <option value="e">→</option>
            <option value="sw">↙</option>
            <option value="s">↓</option>
            <option value="se">↘</option>
          </select>
          <input
            v-model="widthInput"
            class="dim-input"
            inputmode="numeric"
            @change="applyManualSize"
            @keydown.enter.prevent="applyManualSize"
          />
          <span class="dim-cross">×</span>
          <input
            v-model="heightInput"
            class="dim-input"
            inputmode="numeric"
            @change="applyManualSize"
            @keydown.enter.prevent="applyManualSize"
          />
        </div>

        <!-- Aspect Ratio -->
        <select
          v-if="!isObjectMode"
          class="aspect-select"
          :value="optionState?.aspectRatio ?? ''"
          :aria-label="t('screenshot.overlay.aspectRatio')"
          @change="
            setOption({
              aspectRatio: Number(($event.target as HTMLSelectElement).value) || undefined
            })
          "
        >
          <option value="">{{ t('screenshot.overlay.freeRatio') }}</option>
          <option :value="1">1:1</option>
          <option :value="4 / 3">4:3</option>
          <option :value="16 / 9">16:9</option>
        </select>

        <span class="separator" />

        <!-- Options: Cursor, Border, Shadow -->
        <button
          type="button"
          class="icon-button"
          :class="{ active: optionState?.cursor }"
          :aria-pressed="optionState?.cursor"
          :title="t('screenshot.overlay.cursor')"
          @click="toggleCursor"
        >
          <i class="i-ri-cursor-line" />
        </button>

        <button
          type="button"
          class="icon-button"
          :class="{ active: optionState?.border }"
          :aria-pressed="optionState?.border"
          :title="t('screenshot.overlay.border')"
          @click="setOption({ border: !optionState?.border })"
        >
          <i class="i-ri-shape-line" />
        </button>

        <button
          type="button"
          class="icon-button"
          :class="{ active: optionState?.shadow }"
          :aria-pressed="optionState?.shadow"
          :title="t('screenshot.overlay.shadow')"
          @click="setOption({ shadow: !optionState?.shadow })"
        >
          <i class="i-ri-contrast-drop-2-line" />
        </button>

        <button
          type="button"
          class="icon-button corner-radius-btn"
          :class="{ active: (optionState?.cornerRadius ?? 0) > 0 }"
          :aria-pressed="(optionState?.cornerRadius ?? 0) > 0"
          :title="t('screenshot.overlay.cornerRadius')"
          @click="cycleCornerRadius"
        >
          <i class="i-ri-rounded-corner" />
          <span v-if="(optionState?.cornerRadius ?? 0) > 0" class="corner-radius-badge">
            {{ optionState?.cornerRadius }}
          </span>
        </button>

        <span class="separator" />

        <!-- Enter Annotation Edit Mode -->
        <button
          type="button"
          class="icon-button highlight-tool"
          :title="t('screenshot.editor.annotation')"
          @click="startEdit"
        >
          <i class="i-ri-pencil-line" />
        </button>
      </template>

      <!-- Annotation Editing Toolbar -->
      <template v-else>
        <button
          type="button"
          class="icon-button"
          :class="{ active: activeTool === 'select' }"
          :title="t('screenshot.editor.toolSelect')"
          @click="selectAnnotationTool('select')"
        >
          <i class="i-ri-cursor-line" />
        </button>
        <button
          type="button"
          class="icon-button"
          :class="{ active: activeTool === 'rectangle' }"
          :title="t('screenshot.editor.toolRect')"
          @click="selectAnnotationTool('rectangle')"
        >
          <i class="i-ri-checkbox-blank-line" />
        </button>
        <button
          type="button"
          class="icon-button"
          :class="{ active: activeTool === 'ellipse' }"
          :title="t('screenshot.editor.toolEllipse')"
          @click="selectAnnotationTool('ellipse')"
        >
          <i class="i-ri-checkbox-blank-circle-line" />
        </button>
        <button
          type="button"
          class="icon-button"
          :class="{ active: activeTool === 'arrow' }"
          :title="t('screenshot.editor.toolArrow')"
          @click="selectAnnotationTool('arrow')"
        >
          <i class="i-ri-arrow-right-up-line" />
        </button>
        <button
          type="button"
          class="icon-button"
          :class="{ active: activeTool === 'line' }"
          :title="t('screenshot.editor.toolLine')"
          @click="selectAnnotationTool('line')"
        >
          <i class="i-ri-subtract-line" />
        </button>
        <button
          type="button"
          class="icon-button"
          :class="{ active: activeTool === 'brush' }"
          :title="t('screenshot.editor.toolPen')"
          @click="selectAnnotationTool('brush')"
        >
          <i class="i-ri-brush-line" />
        </button>
        <button
          type="button"
          class="icon-button"
          :class="{ active: activeTool === 'text' }"
          :title="t('screenshot.editor.toolText')"
          @click="selectAnnotationTool('text')"
        >
          <i class="i-ri-text" />
        </button>
        <button
          type="button"
          class="icon-button"
          :class="{ active: activeTool === 'pixelate' }"
          :title="t('screenshot.editor.toolMosaic')"
          @click="selectAnnotationTool('pixelate')"
        >
          <i class="i-ri-blur-off-line" />
        </button>

        <span class="separator" />

        <!-- Style capsule toggle -->
        <button
          type="button"
          class="icon-button style-toggle-btn"
          :class="{ active: styleCapsuleOpen }"
          :title="t('screenshot.editor.stylePanel')"
          @click="styleCapsuleOpen = !styleCapsuleOpen"
        >
          <span class="color-indicator" :style="{ backgroundColor: currentStyle.color }" />
        </button>

        <!-- Floating style capsule rendered above (or below when near top) the toolbar pill -->
        <div
          v-if="styleCapsuleOpen"
          class="style-capsule"
          :class="{ 'is-below': styleCapsuleBelow }"
          @pointerdown.stop
        >
          <div class="color-presets">
            <button
              v-for="color in PRESET_COLORS"
              :key="color"
              type="button"
              class="color-dot"
              :class="{ selected: currentStyle.color === color }"
              :style="{ backgroundColor: color }"
              @click="currentStyle.color = color"
            />
          </div>
          <div class="stroke-width-presets">
            <button
              v-for="w in PRESET_STROKE_WIDTHS"
              :key="w"
              type="button"
              class="stroke-btn"
              :class="{ selected: currentStyle.strokeWidth === w }"
              @click="currentStyle.strokeWidth = w"
            >
              <span class="stroke-sample" :style="{ height: `${w}px` }" />
            </button>
          </div>
          <button
            type="button"
            class="fill-toggle"
            :class="{ active: currentStyle.filled }"
            @click="currentStyle.filled = !currentStyle.filled"
          >
            {{
              currentStyle.filled
                ? t('screenshot.editor.styleFill')
                : t('screenshot.editor.styleStroke')
            }}
          </button>
        </div>

        <span class="separator" />

        <!-- History: Undo / Redo -->
        <button
          type="button"
          class="icon-button"
          :disabled="!canUndo"
          :title="t('screenshot.editor.undo', { shortcut: undoShortcut })"
          @click="undoAnnotation"
        >
          <i class="i-ri-arrow-go-back-line" />
        </button>
        <button
          type="button"
          class="icon-button"
          :disabled="!canRedo"
          :title="t('screenshot.editor.redo', { shortcut: redoShortcut })"
          @click="redoAnnotation"
        >
          <i class="i-ri-arrow-go-forward-line" />
        </button>

        <span class="separator" />

        <!-- Exit Edit Mode -->
        <button
          type="button"
          class="icon-button"
          :title="t('screenshot.editor.exitEdit')"
          @click="endEdit"
        >
          <i class="i-ri-close-circle-line" />
        </button>
      </template>

      <span class="separator" />

      <!-- Shared Output Buttons: Copy, Save, Cancel, Confirm -->
      <button
        type="button"
        class="icon-button"
        :class="{ 'is-copied': copyConfirmed }"
        :disabled="!hasOutputTarget || busy"
        :title="t('screenshot.editor.copy')"
        @click="runOutput('copy')"
      >
        <i :class="copyConfirmed ? 'i-ri-check-line' : 'i-ri-file-copy-line'" />
      </button>

      <button
        type="button"
        class="icon-button"
        :disabled="!hasOutputTarget || busy"
        :title="t('screenshot.editor.save')"
        @click="runOutput('save')"
      >
        <i class="i-ri-save-line" />
      </button>

      <button
        type="button"
        class="icon-button danger-btn"
        :title="t('screenshot.overlay.cancel')"
        @click="cancel"
      >
        <i class="i-ri-close-line" />
      </button>

      <button
        type="button"
        class="icon-button primary-confirm"
        :disabled="!hasOutputTarget || busy"
        :title="t('screenshot.editor.done')"
        @click="confirm"
      >
        <i class="i-ri-check-line" />
        <span>{{ t('screenshot.editor.done') }}</span>
      </button>
    </footer>

    <!-- Error Toast -->
    <output v-if="errorCode" class="error-status" aria-live="polite">
      {{ t(`screenshot.errors.${errorCode}`) }}
    </output>
  </main>
</template>

<style scoped>
:global(html),
:global(body),
:global(#app) {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: transparent !important;
  user-select: none;
  -webkit-user-select: none;
}

.screenshot-overlay {
  position: relative;
  width: 100vw;
  height: 100vh;
  cursor: crosshair;
  user-select: none;
  -webkit-user-select: none;
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, sans-serif;
}

.screenshot-overlay.is-editing {
  cursor: default;
}

/* Frozen frame: crisp desktop screenshot */
.frozen-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  object-fit: fill;
  pointer-events: none;
}

/* Feather-light ambient mask (not dark at all!) */
.desktop-mask {
  position: absolute;
  inset: 0;
  background: rgba(0, 0, 0, 0.04);
  pointer-events: none;
}

/* 9-Point Viewfinder Grid (Active when no selection exists) */
.viewfinder-grid {
  position: absolute;
  inset: 0;
  pointer-events: none;
}

.viewfinder-point {
  position: absolute;
  transform: translate(-50%, -50%);
  width: 16px;
  height: 16px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.point-cross {
  position: relative;
  width: 8px;
  height: 8px;
}

.point-cross::before,
.point-cross::after {
  content: '';
  position: absolute;
  background: rgba(255, 255, 255, 0.4);
}

.point-cross::before {
  top: 3.5px;
  left: 0;
  width: 8px;
  height: 1px;
}

.point-cross::after {
  left: 3.5px;
  top: 0;
  width: 1px;
  height: 8px;
}

.viewfinder-hint {
  position: absolute;
  bottom: calc(var(--screenshot-safe-bottom, 0px) + 32px);
  left: 50%;
  transform: translateX(-50%);
  padding: 6px 16px;
  background: rgba(24, 25, 28, 0.82);
  backdrop-filter: blur(20px) saturate(190%);
  -webkit-backdrop-filter: blur(20px) saturate(190%);
  border: 0.5px solid rgba(255, 255, 255, 0.18);
  border-radius: 20px;
  font-size: 12px;
  color: rgba(255, 255, 255, 0.82);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35);
  letter-spacing: 0.2px;
}

/* 9-Grid Keyboard Navigation */
.grid-nav-overlay {
  position: absolute;
  inset: 0;
  z-index: 8;
  pointer-events: auto;
}

.grid-nav-cell {
  position: absolute;
  box-sizing: border-box;
  border: 1px dashed rgba(0, 122, 255, 0.6);
  background: rgba(0, 122, 255, 0.05);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  transition: background 0.1s ease;
}

.grid-nav-cell:hover {
  background: rgba(0, 122, 255, 0.15);
}

.grid-cell-label {
  padding: 3px 8px;
  border-radius: 6px;
  background: rgba(0, 122, 255, 0.9);
  color: #ffffff;
  font-weight: 700;
  font-size: 13px;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.3);
}

.grid-nav-hint {
  position: absolute;
  bottom: calc(var(--screenshot-safe-bottom, 0px) + 32px);
  left: 50%;
  transform: translateX(-50%);
  padding: 6px 16px;
  border-radius: 20px;
  background: rgba(20, 20, 22, 0.88);
  backdrop-filter: blur(20px);
  color: #ffffff;
  font-size: 12px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
}

/* Candidate hover highlight */
.object-candidate {
  position: absolute;
  z-index: 4;
  box-sizing: border-box;
  border: 1.5px solid #007aff;
  background: rgba(0, 122, 255, 0.08);
  pointer-events: none;
}

.candidate-tag {
  position: absolute;
  top: -26px;
  left: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 5px;
  background: #007aff;
  color: #ffffff;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.32);
}

.candidate-tag.is-inside {
  top: 6px;
  left: 6px;
}

/* Selection Box */
.selection {
  position: absolute;
  z-index: 5;
  box-sizing: border-box;
  border: 1.5px solid #007aff;
  background: transparent;
  cursor: move;
  box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.45);
}

.selection.has-preview-border {
  outline: 1.5px solid rgba(148, 163, 184, 0.85);
  outline-offset: -2.5px;
}

.selection.has-preview-shadow {
  box-shadow:
    inset 0 0 12px rgba(0, 0, 0, 0.2),
    0 0 0 1px rgba(255, 255, 255, 0.45);
}

/* Cinematic translucent dimming ONLY outside the selection */
.selection::after {
  content: '';
  position: absolute;
  inset: -1.5px;
  border-radius: inherit;
  box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.28);
  pointer-events: none;
}

/* 9-Point Guide points on candidate and selection */
.target-grid-point {
  position: absolute;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #ffffff;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.4);
  transform: translate(-50%, -50%);
  pointer-events: none;
  opacity: 0.85;
}

.target-grid-point.is-nw {
  left: 0;
  top: 0;
}
.target-grid-point.is-n {
  left: 50%;
  top: 0;
}
.target-grid-point.is-ne {
  left: 100%;
  top: 0;
}
.target-grid-point.is-w {
  left: 0;
  top: 50%;
}
.target-grid-point.is-center {
  left: 50%;
  top: 50%;
  background: #007aff;
  width: 6px;
  height: 6px;
}
.target-grid-point.is-e {
  left: 100%;
  top: 50%;
}
.target-grid-point.is-sw {
  left: 0;
  top: 100%;
}
.target-grid-point.is-s {
  left: 50%;
  top: 100%;
}
.target-grid-point.is-se {
  left: 100%;
  top: 100%;
}

.selection-size {
  position: absolute;
  top: -26px;
  left: 0;
  padding: 2px 7px;
  border-radius: 5px;
  background: rgba(20, 20, 22, 0.88);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  border: 0.5px solid rgba(255, 255, 255, 0.16);
  color: #ffffff;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  pointer-events: none;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.32);
}

.selection-size.is-inside {
  top: 6px;
  left: 6px;
}

.resize-handle {
  position: absolute;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #ffffff;
  border: 1.5px solid #007aff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.38);
  transform: translate(-50%, -50%);
  padding: 0;
  cursor: pointer;
  z-index: 6;
}

/* Expanded invisible hit target around crisp 8px handle dot */
.resize-handle::after {
  content: '';
  position: absolute;
  inset: -5px;
  border-radius: 50%;
}

.resize-handle.is-nw {
  left: 0;
  top: 0;
  cursor: nwse-resize;
}
.resize-handle.is-n {
  left: 50%;
  top: 0;
  cursor: ns-resize;
}
.resize-handle.is-ne {
  left: 100%;
  top: 0;
  cursor: nesw-resize;
}
.resize-handle.is-w {
  left: 0;
  top: 50%;
  cursor: ew-resize;
}
.resize-handle.is-e {
  left: 100%;
  top: 50%;
  cursor: ew-resize;
}
.resize-handle.is-sw {
  left: 0;
  top: 100%;
  cursor: nesw-resize;
}
.resize-handle.is-s {
  left: 50%;
  top: 100%;
  cursor: ns-resize;
}
.resize-handle.is-se {
  left: 100%;
  top: 100%;
  cursor: nwse-resize;
}

/* Inline Annotation Canvas */
.annotation-canvas-container {
  position: absolute;
  z-index: 6;
  box-sizing: border-box;
  border: 1.5px solid #007aff;
  box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.28);
  cursor: crosshair;
  overflow: hidden;
}

.annotation-canvas-container.is-select-tool {
  cursor: default;
}

.annotation-canvas-container.is-text-tool {
  cursor: text;
}

.annotation-canvas {
  width: 100%;
  height: 100%;
  display: block;
}

.inline-text-editor {
  position: absolute;
  z-index: 12;
  min-width: 96px;
  max-width: calc(100% - 12px);
  padding: 2px 6px;
  border: 1.5px solid #007aff;
  border-radius: 4px;
  background: rgba(20, 21, 24, 0.78);
  backdrop-filter: blur(8px);
  -webkit-backdrop-filter: blur(8px);
  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', Roboto, sans-serif;
  line-height: 1.2;
  outline: none;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.38);
}

.inline-text-editor::placeholder {
  color: rgba(255, 255, 255, 0.45);
}

/* Pixel Magnifier Loupe */
.loupe-card {
  position: absolute;
  z-index: 90;
  width: 138px;
  box-sizing: border-box;
  background: rgba(26, 27, 30, 0.9);
  backdrop-filter: blur(20px) saturate(180%);
  -webkit-backdrop-filter: blur(20px) saturate(180%);
  border: 0.5px solid rgba(255, 255, 255, 0.2);
  border-radius: 10px;
  box-shadow: 0 14px 32px rgba(0, 0, 0, 0.45);
  overflow: hidden;
  pointer-events: none;
  user-select: none;
}

.loupe-canvas-wrapper {
  width: 138px;
  height: 96px;
  background: #000000;
  display: flex;
  align-items: center;
  justify-content: center;
}

.loupe-canvas {
  width: 138px;
  height: 96px;
  display: block;
  image-rendering: pixelated;
}

.loupe-meta {
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.loupe-row {
  display: flex;
  align-items: center;
  gap: 5px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  color: rgba(255, 255, 255, 0.9);
}

.loupe-color-chip {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  border: 0.5px solid rgba(255, 255, 255, 0.4);
  flex-shrink: 0;
}

.loupe-color-hex {
  font-weight: 600;
}

.loupe-color-rgb {
  color: rgba(255, 255, 255, 0.5);
  font-size: 9px;
  margin-left: auto;
}

.loupe-row.secondary {
  color: rgba(255, 255, 255, 0.6);
  font-size: 9px;
}

.loupe-mode-tag {
  color: rgba(255, 255, 255, 0.5);
}

.loupe-coord {
  margin-left: auto;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: #38bdf8;
}

/* macOS Native Frosted Glass Toolbar */
.toolbar {
  z-index: 100;
  display: flex;
  align-items: center;
  gap: 3px;
  padding: 4px 6px;
  height: 38px;
  box-sizing: border-box;
  background: rgba(30, 31, 34, 0.88);
  backdrop-filter: blur(24px) saturate(190%);
  -webkit-backdrop-filter: blur(24px) saturate(190%);
  border: 0.5px solid rgba(255, 255, 255, 0.18);
  border-radius: 10px;
  box-shadow:
    0 12px 32px rgba(0, 0, 0, 0.4),
    0 2px 6px rgba(0, 0, 0, 0.25);
  color: rgba(255, 255, 255, 0.9);
  user-select: none;
}

.toolbar .icon-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: rgba(255, 255, 255, 0.82);
  cursor: pointer;
  transition: all 0.12s ease;
  font-size: 14px;
}

.toolbar .icon-button:hover {
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
}

.toolbar .icon-button.active {
  background: #007aff;
  color: #ffffff;
}

.toolbar .icon-button:focus-visible,
.seg-button:focus-visible,
.aspect-select:focus-visible,
.anchor-select:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 1px;
}

.toolbar .icon-button.is-copied {
  background: rgba(52, 199, 89, 0.22);
  color: #34c759;
}

.corner-radius-btn {
  position: relative;
}

.corner-radius-badge {
  position: absolute;
  right: 1px;
  bottom: 1px;
  font-size: 8px;
  font-weight: 700;
  line-height: 1;
  font-variant-numeric: tabular-nums;
}

.toolbar .icon-button:disabled {
  opacity: 0.35;
  cursor: not-allowed;
}

.toolbar .separator {
  width: 1px;
  height: 18px;
  background: rgba(255, 255, 255, 0.14);
  margin: 0 3px;
}

/* Segmented Control (Mode Switch) */
.segmented-control {
  display: inline-flex;
  align-items: center;
  background: rgba(255, 255, 255, 0.08);
  border-radius: 6px;
  padding: 2px;
  gap: 2px;
}

.seg-button {
  width: 24px;
  height: 24px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: rgba(255, 255, 255, 0.7);
  cursor: pointer;
  font-size: 13px;
  transition: all 0.1s ease;
}

.seg-button.active {
  background: rgba(255, 255, 255, 0.2);
  color: #ffffff;
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.2);
}

/* Dimension Badge */
.dimension-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px 6px;
  background: rgba(255, 255, 255, 0.08);
  border-radius: 6px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  color: rgba(255, 255, 255, 0.85);
  font-variant-numeric: tabular-nums;
}

.anchor-select {
  background: transparent;
  border: none;
  color: rgba(255, 255, 255, 0.7);
  font-size: 11px;
  cursor: pointer;
  padding: 0;
  outline: none;
}

.dim-input {
  width: 36px;
  background: transparent;
  border: none;
  color: #ffffff;
  font-family: inherit;
  font-size: inherit;
  text-align: center;
  outline: none;
  padding: 0;
}

.dim-input:focus {
  background: rgba(255, 255, 255, 0.15);
  border-radius: 3px;
}

.dim-cross {
  color: rgba(255, 255, 255, 0.4);
}

.aspect-select {
  height: 26px;
  padding: 0 6px;
  border: none;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.85);
  font-size: 11px;
  outline: none;
  cursor: pointer;
}

.aspect-select option {
  background: #232528;
  color: #ffffff;
}

.highlight-tool {
  background: rgba(0, 122, 255, 0.15) !important;
  color: #38bdf8 !important;
}

.highlight-tool:hover {
  background: rgba(0, 122, 255, 0.3) !important;
}

/* Primary Confirm Button: Signature macOS Blue Pill */
.primary-confirm {
  width: auto !important;
  padding: 0 10px !important;
  height: 28px !important;
  background: #007aff !important;
  color: #ffffff !important;
  font-weight: 500;
  font-size: 12px;
  gap: 4px;
  border-radius: 6px !important;
  box-shadow: 0 2px 6px rgba(0, 122, 255, 0.35);
}

.primary-confirm:hover {
  background: #0a84ff !important;
}

.danger-btn:hover {
  background: rgba(255, 69, 58, 0.2) !important;
  color: #ff453a !important;
}

/* Style Capsule Popover */
.style-toggle-btn {
  position: relative;
}

.color-indicator {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 1.5px solid rgba(255, 255, 255, 0.8);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.3);
}

.style-capsule {
  position: absolute;
  bottom: calc(100% + 8px);
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  background: rgba(30, 31, 34, 0.94);
  backdrop-filter: blur(24px) saturate(190%);
  -webkit-backdrop-filter: blur(24px) saturate(190%);
  border: 0.5px solid rgba(255, 255, 255, 0.18);
  border-radius: 10px;
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.4);
  z-index: 110;
}

.style-capsule.is-below {
  bottom: auto;
  top: calc(100% + 8px);
}

.color-presets {
  display: flex;
  gap: 6px;
}

.color-dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: none;
  cursor: pointer;
  padding: 0;
  transition: transform 0.1s ease;
}

.color-dot.selected {
  outline: 2px solid #ffffff;
  outline-offset: 1px;
}

.stroke-width-presets {
  display: flex;
  gap: 4px;
}

.stroke-btn {
  width: 22px;
  height: 22px;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(255, 255, 255, 0.08);
  border: none;
  border-radius: 4px;
  cursor: pointer;
  padding: 0;
}

.stroke-btn.selected {
  background: rgba(0, 122, 255, 0.3);
  outline: 1px solid #007aff;
}

.stroke-sample {
  width: 14px;
  background: #ffffff;
  border-radius: 1px;
}

.fill-toggle {
  padding: 2px 8px;
  border-radius: 4px;
  border: none;
  background: rgba(255, 255, 255, 0.08);
  color: rgba(255, 255, 255, 0.8);
  font-size: 11px;
  cursor: pointer;
}

.fill-toggle.active {
  background: #007aff;
  color: #ffffff;
}

/* Error Toast */
.error-status {
  position: absolute;
  bottom: calc(var(--screenshot-safe-bottom, 0px) + 68px);
  right: var(--screenshot-safe-right, 0px);
  padding: 4px 10px;
  border-radius: 6px;
  background: rgba(239, 68, 68, 0.9);
  color: #ffffff;
  font-size: 12px;
}
</style>
