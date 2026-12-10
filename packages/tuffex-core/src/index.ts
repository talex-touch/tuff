// Single Source of Truth Compatibility Matrix
export * from './compat-registry'

// Headless controllers
export * from './controllers/floating'
export * from './controllers/ripple'
export * from './controllers/stream-pacer'
export * from './machines/checkbox'
export * from './machines/collapse'
export * from './machines/dialog'
export * from './machines/select'
export * from './machines/slider'
export * from './machines/switch'
// Headless state machines
export * from './machines/tabs'
// Core reactivity primitives (@vue/reactivity + signal helpers)
export * from './reactivity'
// Framework-agnostic surface contract & canonical prop vocabularies
export * from './surface'
export * from './utils/animation/auto-resize'
// Animation primitives
export * from './utils/animation/easing'
export * from './utils/animation/flip'

export * from './utils/animation/jelly'
export * from './utils/animation/spring'
export * from './utils/animation/surface-menu-morph'
export * from './utils/animation/theme-transition'
export * from './utils/body-scroll-lock'
export * from './utils/clipboard'
export * from './utils/drawn-scale'

// Pure DOM, motion, and accessibility utilities
export * from './utils/env'
export * from './utils/escape-key'
export * from './utils/focus-trap'

export * from './utils/frame-loop'
export * from './utils/gesture'
export * from './utils/hover-intent'
export * from './utils/roving-focus'
export * from './utils/selection'
export * from './utils/shown-box'
export * from './utils/svg-sanitizer'
export * from './utils/vibrate'

export * from './utils/z-index-manager'
export * from './vocab'
