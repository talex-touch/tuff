export type TuffexNuxtPackageSlug =
  | 'tuffex'
  | 'tuffex-fx'
  | 'tuffex-ai'
  | 'tuffex-charts'
  | 'tuffex-editors'
  | 'tuffex-terminal'

export interface TuffexNuxtComponentRegistration {
  name: string
  filePath: string
  export: string
}

export declare const TUFFEX_NUXT_COMPONENT_CATALOG: Readonly<
  Record<
    TuffexNuxtPackageSlug,
    {
      readonly packageName: string
      readonly sourcePrefix: string
      readonly relativeSrcDir: string
    }
  >
>

export declare function readTuffexBarrelExports(barrel: string, followStar?: boolean): string[]

export declare function registerTuffexNuxtComponents(options: {
  packages: readonly TuffexNuxtPackageSlug[]
  workspaceRoot: string
  useTuffexSource: boolean
  addComponent: (component: TuffexNuxtComponentRegistration) => void
}): Map<string, string>
