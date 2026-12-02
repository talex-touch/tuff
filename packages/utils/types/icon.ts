/**
 * Icon type definitions
 *
 * @description
 * Defines common icon interfaces and types, supporting emoji, url, file, class,
 * builtin, sanitized inline svg, and validated color swatch types.
 */

/**
 * Icon type enumeration
 * @description
 * - emoji: Emoji characters (e.g., "🚀")
 * - url: Remote URL (http/https) or Data URL (data:image/...)
 * - file: Local file path (relative to plugin root directory)
 * - class: Class name (e.g., "i-ri-rocket-line")
 * - builtin: Built-in icons (e.g., "chevron-down", "close", "search")
 * - svg: Sanitized inline SVG markup (validated by `sanitizePluginSvg`)
 * - swatch: Declarative color swatch (validated by `validateSwatchColor`)
 */
export type TuffIconType = 'emoji' | 'url' | 'file' | 'class' | 'builtin' | 'svg' | 'swatch'

/**
 * Shape variants for declarative `type: 'swatch'` icons.
 */
export type TuffSwatchShape = 'circle' | 'rounded' | 'split'

/**
 * Icon status enumeration
 * @description
 * - normal: Normal state
 * - loading: Loading state
 * - error: Error state
 */
export type TuffIconStatus = 'normal' | 'loading' | 'error'

/**
 * Common icon interface
 *
 * @description
 * Unified icon data structure supporting icon types, color swatches, inline SVG, and status management
 */
export interface ITuffIcon {
  /** Icon type */
  type: TuffIconType

  /** Icon value */
  value: string

  /**
   * Icon color.
   * @desc Applies to monochrome class/builtin/SVG-mask rendering. URL/file icons keep source colors when colorful is true.
   */
  color?: string

  /**
   * Secondary color for two-tone / split color swatches (`type: 'swatch'`).
   */
  secondary?: string

  /**
   * Geometry variant for `type: 'swatch'` icons (`'circle' | 'rounded' | 'split'`).
   */
  shape?: TuffSwatchShape

  /**
   * Icon Colorful (Only for URL/file type)
   * @desc This prop defines whether an addressable SVG icon should preserve source colors.
   * It is only applicable when the icon type is 'url' or 'file'.
   */
  colorful?: boolean

  /** Icon status (optional) */
  status?: TuffIconStatus

  /** Error message (when status is error) */
  error?: string
}
