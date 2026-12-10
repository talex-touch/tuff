import TxBotAvatar from '@tuffex-ai-src/bot-avatar/src/TxBotAvatar.vue'
import TxContextIndicator from '@tuffex-ai-src/context-indicator/src/TxContextIndicator.vue'
import TxInlineCitation from '@tuffex-ai-src/inline-citation/src/TxInlineCitation.vue'
import TxMatrixLoader from '@tuffex-ai-src/matrix-loader/src/TxMatrixLoader.vue'
import TxMiko from '@tuffex-ai-src/miko/src/TxMiko.vue'
import TxModeChip from '@tuffex-ai-src/mode-chip/src/TxModeChip.vue'
import TxThinkingOrb from '@tuffex-ai-src/thinking-orb/src/TxThinkingOrb.vue'
import TxWorkingIndicator from '@tuffex-ai-src/working-indicator/src/TxWorkingIndicator.vue'
import { createTxCustomElement } from '../runtime/factory'

// AI Suite tier A: 8 modules, 8 tags.

// 1. tx-bot-avatar (bot-avatar)
const botAvatarBundle = createTxCustomElement({
  tag: 'tx-bot-avatar',
  component: TxBotAvatar,
  props: {
    type: 'string',
    face: 'string',
    state: 'string',
    size: 'string-or-number',
    color: 'string',
    ink: 'string',
    brightness: 'number',
    saturation: 'number',
    speed: 'number',
    paused: 'boolean',
    seed: 'number',
    shading: 'boolean-or-string',
    shadow: 'number',
    highlight: 'number',
    depth: 'number',
    light: 'number',
    rim: 'number',
    spread: 'number',
    interactive: 'boolean',
    theme: 'string',
    turn: 'number',
    whirl: 'number',
    whirlSize: 'number',
    whirlWidth: 'number',
    whirlLength: 'number',
    whirlTilt: 'number',
    jumpHeight: 'number',
    jumpTime: 'number',
    jumpStretch: 'number',
    jumpSquash: 'number',
    jumpSquashTime: 'number',
    jumpSquashEase: 'string',
    jumpGroundTime: 'number',
    jumpGroundEase: 'string',
    jumpRiseTime: 'number',
    jumpRiseEase: 'string',
    jumpClickSquashTime: 'number',
    jumpSpin: 'number',
    jumpLean: 'number',
    jumpEvery: 'number',
    jumpLand: 'number',
    ariaLabel: 'string',
  },
  exposeMethods: ['canvas'],
})
export const TxBotAvatarElement = botAvatarBundle.ElementClass
export const defineTxBotAvatar = botAvatarBundle.define

// 2. tx-context-indicator (context-indicator)
const contextIndicatorBundle = createTxCustomElement({
  tag: 'tx-context-indicator',
  component: TxContextIndicator,
  props: {
    usedTokens: 'number',
    maxTokens: 'number',
    label: 'string',
    formatter: 'function',
  },
  propDefaults: { usedTokens: 0, maxTokens: 0 },
  slots: ['detail'],
})
export const TxContextIndicatorElement = contextIndicatorBundle.ElementClass
export const defineTxContextIndicator = contextIndicatorBundle.define

// 3. tx-inline-citation (inline-citation)
const inlineCitationBundle = createTxCustomElement({
  tag: 'tx-inline-citation',
  component: TxInlineCitation,
  props: {
    source: 'json',
    label: 'string',
    appear: 'boolean',
  },
  propDefaults: { source: { id: '', url: '' } },
  emits: ['open'],
  slots: ['default', 'icon'],
})
export const TxInlineCitationElement = inlineCitationBundle.ElementClass
export const defineTxInlineCitation = inlineCitationBundle.define

// 4. tx-matrix-loader (matrix-loader)
const matrixLoaderBundle = createTxCustomElement({
  tag: 'tx-matrix-loader',
  component: TxMatrixLoader,
  props: {
    state: 'string',
    size: 'string',
    displaySize: 'number',
    era: 'string',
    shape: 'string',
    gridSize: 'number',
    bulge: 'number',
    taper: 'number',
    fill: 'number',
    speed: 'number',
    intensity: 'number',
    noise: 'number',
    noiseFrequency: 'number',
    fxStrength: 'number',
    theme: 'string',
    color: 'string',
    transitionDuration: 'number',
    paused: 'boolean',
    time: 'number',
    label: 'string',
    labels: 'json',
    showLabel: 'boolean',
  },
  exposeMethods: ['renderFrame'],
})
export const TxMatrixLoaderElement = matrixLoaderBundle.ElementClass
export const defineTxMatrixLoader = matrixLoaderBundle.define

// 5. tx-miko (miko)
const mikoBundle = createTxCustomElement({
  tag: 'tx-miko',
  component: TxMiko,
  props: {
    state: 'string',
    size: 'string-or-number',
    color: 'string',
    labels: 'json',
    ariaLabel: 'string',
    interactive: 'boolean',
    random: 'boolean',
    randomInterval: 'number',
    demon: 'boolean',
    mutationChance: 'number',
  },
  emits: ['click', 'stateChange', 'update:state', 'mutate'],
  model: { prop: 'state', event: 'update:state', innerStateWhenUnset: true },
})
export const TxMikoElement = mikoBundle.ElementClass
export const defineTxMiko = mikoBundle.define

// 6. tx-mode-chip (mode-chip)
const modeChipBundle = createTxCustomElement({
  tag: 'tx-mode-chip',
  component: TxModeChip,
  props: {
    label: 'string',
    icon: 'string',
    tone: 'string',
    disabled: 'boolean',
  },
  propDefaults: { label: '' },
})
export const TxModeChipElement = modeChipBundle.ElementClass
export const defineTxModeChip = modeChipBundle.define

// 7. tx-thinking-orb (thinking-orb)
const thinkingOrbBundle = createTxCustomElement({
  tag: 'tx-thinking-orb',
  component: TxThinkingOrb,
  props: {
    state: 'string',
    size: 'number',
    displaySize: 'number',
    speed: 'number',
    paused: 'boolean',
    theme: 'string',
    variant: 'string',
    palette: 'string-or-json',
    label: 'string',
  },
})
export const TxThinkingOrbElement = thinkingOrbBundle.ElementClass
export const defineTxThinkingOrb = thinkingOrbBundle.define

// 8. tx-working-indicator (working-indicator)
const workingIndicatorBundle = createTxCustomElement({
  tag: 'tx-working-indicator',
  component: TxWorkingIndicator,
  props: {
    label: 'string',
    variant: 'string',
    startedAt: 'number',
    showElapsed: 'boolean',
    elapsedFormatter: 'function',
    ariaLabel: 'string',
  },
  slots: ['label'],
})
export const TxWorkingIndicatorElement = workingIndicatorBundle.ElementClass
export const defineTxWorkingIndicator = workingIndicatorBundle.define

export const AI_A_BUNDLES = [
  botAvatarBundle,
  contextIndicatorBundle,
  inlineCitationBundle,
  matrixLoaderBundle,
  mikoBundle,
  modeChipBundle,
  thinkingOrbBundle,
  workingIndicatorBundle,
] as const
