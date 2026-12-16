import type { FlipSnapshot } from '~/modules/box/adapter/hooks/flip-layout'

export type { FlipSnapshot }

type FlipMod = typeof import('~/modules/box/adapter/hooks/flip-layout')
let mod: FlipMod | null = null
let loading = false

function warm(): void {
  if (mod || loading) return
  loading = true
  void import('~/modules/box/adapter/hooks/flip-layout')
    .then((m) => {
      mod = m
    })
    .catch(() => {})
}

export function captureFlipSnapshot(container: HTMLElement | null): FlipSnapshot | null {
  if (!mod) {
    warm()
    return null
  }
  return mod.captureFlipSnapshot(container)
}

export function playFlip(container: HTMLElement | null, snapshot: FlipSnapshot): void {
  mod?.playFlip(container, snapshot)
}
