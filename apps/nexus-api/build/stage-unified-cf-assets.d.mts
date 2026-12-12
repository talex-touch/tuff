export interface StageUnifiedCfAssetsOptions {
  repoRoot: string
  tuffWebDir?: string
  consoleDir?: string
  outputDir?: string
}

export interface StageUnifiedCfAssetsResult {
  outputDir: string
  totalFiles: number
  consoleFiles: number
  headerRuleCount: number
  redirectRuleCount: number
}

export function countCloudflareHeaderRules(headersContent: string): number
export function mergeUnifiedHeaders(tuffWebHeaders: string): string
export function stageUnifiedCfAssets(options: StageUnifiedCfAssetsOptions): StageUnifiedCfAssetsResult
