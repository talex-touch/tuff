export { TxBaseAnchor } from './base-anchor'
export type {
  TxBaseAnchorAnimationOptions,
  TxBaseAnchorAnimationType,
  TxBaseAnchorExitGeometry,
  TxBaseAnchorHandle,
  TxBaseAnchorPlacement,
  TxBaseAnchorProps,
  TxBaseAnchorSide,
  TxBaseAnchorSurfaceMotionAdaptation,
  TxBaseAnchorVirtualReference,
} from './base-anchor'

export {
  getSurfaceEnvironment,
  getSurfacePerformanceMode,
  notifySurfaceWindowMotion,
  setSurfacePerformanceMode,
  setSurfacePowerSaving,
  SURFACE_LOW_BATTERY_LEVEL,
  SURFACE_MOTION_SETTLE_MS,
  SURFACE_POINTER_SPEED_THRESHOLD,
  TxBaseSurface,
} from './base-surface'
export type {
  SurfaceFrameTier,
  SurfacePerformanceMode,
  TxBaseSurfaceMode,
  TxBaseSurfacePreset,
  TxBaseSurfaceProps,
  TxBaseSurfaceRefractionProfile,
  TxBaseSurfaceRefractionRenderer,
  TxBaseSurfaceRefractionTone,
} from './base-surface'

export {
  borderBeamSizePresets,
  borderBeamSizeThemePresets,
  TxBorderBeam,
} from './border-beam'
export type {
  TxBorderBeamColorVariant,
  TxBorderBeamLook,
  TxBorderBeamMood,
  TxBorderBeamProps,
  TxBorderBeamSize,
  TxBorderBeamSizeConfig,
  TxBorderBeamSuccess,
  TxBorderBeamSuccessController,
  TxBorderBeamTheme,
  TxBorderBeamThemeColors,
} from './border-beam'

export { CRYSTALIZED_BALL_PRESETS, TxCrystalizedBall } from './crystalized-ball'
export type {
  TxCrystalizedBallMotion,
  TxCrystalizedBallParticleShape,
  TxCrystalizedBallPreset,
  TxCrystalizedBallProps,
  TxCrystalizedBallTheme,
} from './crystalized-ball'

export {
  defaultDistortionWaveStyle,
  DISTORTION_WAVE_PALETTES,
  distortionWaveBackgroundOf,
  distortionWaveDuration,
  distortionWaveFront,
  distortionWaveParticleAt,
  distortionWaveRimLumps,
  distortionWaveSnapshot,
  makeDistortionWaveParticles,
  newDistortionWaveFront,
  singleDistortionWavePalette,
  TxDistortionWave,
  WaveController,
  WaveRenderer,
} from './distortion-wave'
export type {
  DistortionWaveCaptureFunction,
  DistortionWaveCaptureRequest,
  DistortionWaveDotBuffer,
  DistortionWaveFrameOptions,
  DistortionWaveFront,
  DistortionWaveOptions,
  DistortionWavePalette,
  DistortionWavePaletteLike,
  DistortionWavePaletteName,
  DistortionWaveParticle,
  DistortionWavePlayOptions,
  DistortionWavePoint,
  DistortionWaveRect,
  DistortionWaveRendererOptions,
  DistortionWaveRgb,
  DistortionWaveScreenSlot,
  DistortionWaveSnapshot,
  DistortionWaveSnapshotOptions,
  DistortionWaveSourceLike,
  DistortionWaveSpot,
  DistortionWaveStyle,
  DistortionWaveStyleInput,
  DistortionWaveType,
  TxDistortionWaveHandle,
  TxDistortionWaveProps,
} from './distortion-wave'

export {
  FUSION_SURFACE_BREAK_PINCH,
  fusionSurfacePath,
  fusionSurfacePinch,
  springSteps,
  TxFusionSurface,
} from './fusion-surface'
export type {
  TxFusionSurfaceBud,
  TxFusionSurfaceBudShape,
  TxFusionSurfaceEdge,
  TxFusionSurfaceGeometry,
  TxFusionSurfaceGeometryInput,
  TxFusionSurfaceProps,
  TxFusionSurfaceRect,
  TxFusionSurfaceSpan,
  TxFusionSurfaceSplit,
  TxFusionSurfaceTransition,
} from './fusion-surface'

export { TxGlassSurface } from './glass-surface'
export type {
  TxGlassSurfaceBlendMode,
  TxGlassSurfaceChannel,
  TxGlassSurfaceEngine,
  TxGlassSurfaceProfile,
  TxGlassSurfaceProps,
} from './glass-surface'

export { GRADIENT_ASCII_PRESETS, TxGradientAscii } from './gradient-ascii'
export type {
  TxGradientAsciiClickEffect,
  TxGradientAsciiPreset,
  TxGradientAsciiProps,
  TxGradientAsciiShape,
  TxGradientAsciiTheme,
} from './gradient-ascii'

export { TxGradualBlur } from './gradual-blur'
export type {
  TxGradualBlurAnimated,
  TxGradualBlurCurve,
  TxGradualBlurPosition,
  TxGradualBlurPreset,
  TxGradualBlurProps,
  TxGradualBlurTarget,
} from './gradual-blur'

export {
  BUILTIN_MORPH_ICONS,
  computeInitialD,
  createController,
  svgToIcon,
  TxIconMorph,
  TxMorphIcon,
} from './icon-morph'
export type {
  IconInput,
  MorphHandle,
  MorphOptions,
  ReducedMotionMode,
  SpringPreset,
  TxIconMorphHandle,
  TxIconMorphProps,
  TxMorphIconProps,
  TxMorphIconSource,
} from './icon-morph'

export {
  createCycle,
  createReveal,
  ease,
  effectiveCardBg,
  getFrameRate,
  getMaxDpr,
  IMAGE_FRAGMENT_SHADER,
  imageGenerationCreateInstance,
  imageGenerationDestroyInstance,
  imageGenerationHexToRgb,
  imageGenerationPresets,
  loadImage,
  parseCssColor,
  pickRandomImage,
  samplePaletteFromCanvas,
  setFrameRate,
  setInstanceCardBg,
  setInstanceColors,
  setInstancePaused,
  setInstancePreset,
  setInstanceStrength,
  setInstanceVisible,
  setMaxDpr,
  setSharedFragmentShader,
  TxImageGeneration,
  updateInstanceSize,
} from './image-generation'
export type {
  CreateInstanceOptions,
  CreateRevealOptions,
  Cycle,
  CycleEvent,
  CycleOptions,
  CyclePhase,
  EaseFn,
  ImageGenerationEasingKey,
  ImageGenerationInstance,
  ImageGenerationMaskShape,
  ImageGenerationPresetConfig,
  ImageGenerationPresetMode,
  ImageGenerationPresetName,
  ImageGenerationPresetTheme,
  MosaicConfig,
  RevealConfig,
  RevealStartOptions,
  RevealState,
  SampledPalette,
  TxImageGenerationCycleEvent,
  TxImageGenerationCycleHandler,
  TxImageGenerationHandle,
  TxImageGenerationPreset,
  TxImageGenerationProps,
  TxImageGenerationTheme,
} from './image-generation'

export {
  EVOLVE_DEFAULTS,
  liquidTransitionPresets,
  MOVE_DEFAULTS,
  resolveTransition,
  TxLiquid,
  TxLiquidItem,
} from './liquid'
export type {
  CornerRadii,
  DissolveOptions,
  EvolveOptions,
  LiquidEffect,
  LiquidTransition,
  LiquidTransitionPreset,
  MorphTuning,
  MoveOptions,
  MoveTuning,
  ResolvedTransition,
  SpringConfig,
  TxLiquidItemProps,
  TxLiquidProps,
} from './liquid'

export {
  BEND,
  BEND_DEFAULTS,
  CURSOR_LIGHT,
  CURSOR_LIGHT_DEFAULTS,
  FIGMA_INNER_SHADOW,
  FIT_CONTAIN,
  FIT_COVER,
  FIT_NONE,
  getSharedPreset,
  GLOW,
  GLOW_DEFAULTS,
  GLOW_MARKUP_KEYS,
  hexToRgba,
  isMetalFxSupported,
  METAL_BADGE_DEFAULTS,
  METAL_TEXT_DEFAULTS,
  metalFxBend,
  metalFxBendDefaults,
  metalFxCreateInstance,
  metalFxCursorLight,
  metalFxCursorLightDefaults,
  metalFxDestroyInstance,
  metalFxGlow,
  metalFxGlowDefaults,
  metalFxHexToRgb,
  metalFxHexToRgba,
  metalFxPresets,
  metalFxReflectionOccluder,
  metalFxReflectionOccluderDefaults,
  metalFxUpdateInstance,
  paintTextRun,
  pauseShared,
  redrawInstance,
  REFLECTION_OCCLUDER,
  REFLECTION_OCCLUDER_DEFAULTS,
  resetBendConfig,
  resetCursorLightConfig,
  resetGlowConfig,
  resetReflectionOccluderConfig,
  resumeShared,
  RIM_DEFAULTS,
  setBendConfig,
  setCursorLightConfig,
  setCursorSprite,
  setGlowConfig,
  setInstanceDeform,
  setReflectionOccluderConfig,
  setSharedPreset,
  setSharedPresetMode,
  SHAPE_CIRCLE,
  SHAPE_DAISY,
  SHAPE_DIAMOND,
  SHAPE_METABALLS,
  SHAPE_NONE,
  subscribeGlowConfig,
  textMaskDataUrl,
  TxMetalBadge,
  TxMetalFx,
  TxMetalText,
  updateInstance,
} from './metal-fx'
export type {
  BendConfig,
  CursorLightConfig,
  CursorSprite,
  DeformFn,
  DeformLayers,
  GlowConfig,
  MaskFn,
  MetalBadgeCore,
  MetalFxInstance,
  MetalFxPresetConfig,
  MetalFxPresetMode,
  MetalFxPresetName,
  MetalFxPresetTheme,
  ReflectionOccluderConfig,
  RimOptions,
  TextInnerShadow,
  TxMetalBadgeProps,
  TxMetalFxPreset,
  TxMetalFxProps,
  TxMetalFxReflectionTarget,
  TxMetalFxTheme,
  TxMetalFxVariant,
  TxMetalTextProps,
} from './metal-fx'

export { MICRO_SLATS_PRESETS, TxMicroSlats } from './micro-slats'
export type { TxMicroSlatsPreset, TxMicroSlatsProps } from './micro-slats'

export { TxNeonText } from './neon-text'
export type {
  TxNeonTextFlicker,
  TxNeonTextHandle,
  TxNeonTextIgnition,
  TxNeonTextProps,
  TxNeonTextTheme,
} from './neon-text'

export {
  buildPixelFieldPaletteLut,
  buildPixelFieldParticles,
  createPixelFieldRuntime,
  loadPixelFieldImageBitmap,
  PIXEL_FIELD_DARK_PALETTES,
  PIXEL_FIELD_DEFAULT_LABELS,
  PIXEL_FIELD_LIGHT_PALETTES,
  rasterizePixelFieldTextBitmap,
  renderPixelFieldFrame,
  resolvePixelFieldPalette,
  TxPixelField,
} from './pixel-field'
export type {
  PixelFieldPointerState,
  PixelFieldPulse,
  PixelFieldRuntimeState,
  PixelFieldStepConfig,
  TxPixelFieldHandle,
  TxPixelFieldInteraction,
  TxPixelFieldLabels,
  TxPixelFieldPalette,
  TxPixelFieldPaletteName,
  TxPixelFieldParticle,
  TxPixelFieldPreset,
  TxPixelFieldProps,
  TxPixelFieldStage,
} from './pixel-field'

export { PRISM_GLOW_CONES, TxPrismGlow } from './prism-glow'
export type {
  TxPrismGlowCone,
  TxPrismGlowPalette,
  TxPrismGlowPlacement,
  TxPrismGlowProps,
} from './prism-glow'

export { TxTouchSurface } from './touch-surface'
export type { TxTouchSurfaceBase, TxTouchSurfaceProps } from './touch-surface'
export { useLiquidTouch } from './use-liquid-touch'
export type { LiquidTouchOptions, LiquidTouchState } from './use-liquid-touch'
