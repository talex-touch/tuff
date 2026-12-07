import type {
  IExecuteArgs,
  IProviderActivate,
  ISearchProvider,
  TuffItem,
  TuffQuery,
  TuffSearchResult
} from '@talex-touch/utils'
import { TuffInputType, TuffItemBuilder, TuffSearchResultBuilder } from '@talex-touch/utils'
import { performance } from 'node:perf_hooks'
import type { ProviderContext } from '../box-tool/search-engine/types'
import type { QuickCameraOpenResult } from './events'

interface QuickCameraActionMeta {
  action: 'open-camera'
}

export interface QuickCameraProviderDeps {
  openCamera: () => Promise<QuickCameraOpenResult>
}

const CAMERA_KEYWORDS = [
  'open camera',
  'quick camera',
  'camera',
  'webcam',
  'mirror',
  'selfie',
  '打开相机',
  '相机',
  '摄像头',
  '照镜子'
]

function matchesCameraQuery(raw: string): boolean {
  const normalized = raw.trim().toLowerCase()
  if (!normalized) return false
  return CAMERA_KEYWORDS.some(
    (keyword) =>
      normalized.includes(keyword) || (normalized.length >= 3 && keyword.includes(normalized))
  )
}

export class QuickCameraSearchProvider implements ISearchProvider<ProviderContext> {
  readonly id = 'quick-camera-provider'
  readonly type = 'system' as const
  readonly name = 'Quick Camera'
  readonly supportedInputTypes = [TuffInputType.Text]
  readonly priority = 'fast' as const

  constructor(private readonly deps: QuickCameraProviderDeps) {}

  async onLoad(_context: ProviderContext): Promise<void> {
    // Strict lazy-load invariant (#20): zero window pre-warming and zero media probes at startup.
  }

  async onSearch(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult> {
    const startedAt = performance.now()
    if (signal.aborted || !matchesCameraQuery(query.text ?? '')) {
      return this.createResult(query, startedAt, [])
    }

    const item = new TuffItemBuilder(`${this.id}:open-camera`)
      .setSource(this.type, this.id, this.name, undefined, 'system')
      .setKind('action')
      .setTitle('Open Camera')
      .setSubtitle('Floating camera preview · Mirror flip · Snap photo to clipboard')
      .setIcon({ type: 'class', value: 'i-carbon-camera' })
      .setActions([
        {
          id: 'quick-camera-open',
          type: 'execute',
          label: 'Open Camera',
          primary: true
        }
      ])
      .setMeta({
        extension: {
          quickCamera: {
            action: 'open-camera'
          } satisfies QuickCameraActionMeta
        }
      })
      .build()

    return this.createResult(query, startedAt, [item])
  }

  async onExecute(args: IExecuteArgs): Promise<IProviderActivate | null> {
    const ext = args.item.meta?.extension as { quickCamera?: QuickCameraActionMeta } | undefined
    if (ext?.quickCamera?.action !== 'open-camera') {
      return null
    }
    await this.deps.openCamera()
    return null
  }

  private createResult(query: TuffQuery, startedAt: number, items: TuffItem[]): TuffSearchResult {
    const duration = performance.now() - startedAt
    return new TuffSearchResultBuilder(query)
      .setItems(items)
      .setDuration(duration)
      .setSources([
        {
          providerId: this.id,
          providerName: this.name,
          duration,
          resultCount: items.length,
          status: 'success'
        }
      ])
      .build()
  }
}
