/**
 * One-directional registry exposing active Rust `NativeFileArena` search coverage to sibling
 * macOS file providers (such as `MacSpotlightFileProvider`) without creating an import cycle
 * into `file-provider.ts`.
 */
export interface NativeFileArenaCoverage {
  /** True when the Rust `NativeFileArena` is ready and serving non-content file searches. */
  isActive(): boolean
  /** Normalized root directories currently indexed and watched by the active arena. */
  getActiveRoots(): readonly string[]
}

let activeCoverage: NativeFileArenaCoverage | null = null

export function registerNativeFileArenaCoverage(coverage: NativeFileArenaCoverage): () => void {
  activeCoverage = coverage
  return () => {
    if (activeCoverage === coverage) activeCoverage = null
  }
}

export function getNativeFileArenaCoverage(): NativeFileArenaCoverage | null {
  return activeCoverage
}
