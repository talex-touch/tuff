import { hasDocument, hasNavigator, hasWindow } from '@talex-touch/tuffex/utils'

/**
 * Detects WebKit engines including macOS Safari, iOS/iPadOS Safari, iOS WKWebView / Capacitor
 * embedded WebViews (which frequently omit `"Safari"` from `navigator.userAgent`), and iOS
 * third-party browsers (`CriOS`, `FxiOS`, `EdgiOS`, `OPiOS`) which all run on WebKit.
 */
export function isWebKitBrowser(
  userAgent: string = hasNavigator() ? navigator.userAgent : '',
  platform: string = hasNavigator() ? navigator.platform : '',
  maxTouchPoints: number = hasNavigator() ? (navigator.maxTouchPoints ?? 0) : 0,
): boolean {
  if (/\b(?:iPhone|iPad|iPod|CriOS|FxiOS|EdgiOS|OPiOS)\b/i.test(userAgent))
    return true

  // iPadOS 13+ desktop-mode Safari / WKWebView reports MacIntel/Macintosh with multi-touch.
  if (maxTouchPoints > 1 && (platform === 'MacIntel' || /Macintosh/i.test(userAgent)))
    return true

  // Keep headless jsdom test environments out of the WebKit bucket unless they mock iOS/Safari above.
  if (/\bjsdom\b/i.test(userAgent))
    return false

  // Blink / Chromium browsers include Chrome, Chromium, HeadlessChrome, or non-iOS Edge (Edg/EdgA/EdgW).
  if (/\b(?:Chrome|Chromium|HeadlessChrome|Edg(?:A|W)?)\b/i.test(userAgent))
    return false

  return /AppleWebKit|Safari/i.test(userAgent)
}

/**
 * Whether the active viewport uses a coarse primary pointer (phones, tablets, mobile WebViews).
 * SVG `feDisplacementMap` backdrop filters are expensive or unstable on mobile GPUs even on
 * Chromium-based Android WebViews, so coarse-pointer viewports downgrade to lightweight CSS blur.
 */
export function isCoarsePointerViewport(): boolean {
  if (!hasWindow() || typeof window.matchMedia !== 'function')
    return false
  return window.matchMedia('(pointer: coarse)').matches
}

/**
 * Whether CSS `backdrop-filter` (standard or WebKit-prefixed) is available for frosted glass fallback.
 */
export function supportsBackdropFilter(): boolean {
  if (!hasWindow())
    return false
  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function')
    return false
  return (
    CSS.supports('backdrop-filter', 'blur(10px)')
    || CSS.supports('-webkit-backdrop-filter', 'blur(10px)')
  )
}

/**
 * Whether `backdrop-filter: url(#filter)` actually bends the backdrop. Only Chromium does: WebKit
 * (Safari, iOS WKWebView, CriOS/FxiOS) and Firefox parse the value and paint nothing or glitch,
 * so the property check alone says yes where it should say no.
 */
export function supportsSVGFilters(filterId = 'tx-glass-lens-probe'): boolean {
  if (!hasWindow() || !hasNavigator() || !hasDocument())
    return false

  const agent = navigator.userAgent
  if (isWebKitBrowser(agent, navigator.platform, navigator.maxTouchPoints ?? 0) || /Firefox/i.test(agent))
    return false

  if (typeof CSS === 'undefined' || typeof CSS.supports !== 'function')
    return false

  const value = `url(#${filterId})`
  return CSS.supports('backdrop-filter', value) || CSS.supports('-webkit-backdrop-filter', value)
}

export function supportsLensRefraction(): boolean {
  return supportsSVGFilters('tx-glass-lens-probe')
}
