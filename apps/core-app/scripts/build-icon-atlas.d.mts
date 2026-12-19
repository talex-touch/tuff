export interface IconAtlasCollectionSpec {
  prefix: 'ri' | 'carbon' | 'simple-icons'
  pkg: string
}

export interface IconAtlasBuildCollectionSummary {
  prefix: string
  icons: number
  aliases: number
  compressedBytes: number
  skipped: boolean
}

export interface IconAtlasBuildSummary {
  outputDir: string
  collections: IconAtlasBuildCollectionSummary[]
}

export declare const ICON_ATLAS_COLLECTIONS: readonly IconAtlasCollectionSpec[]
export declare function buildIconAtlas(outputDir?: string): IconAtlasBuildSummary
