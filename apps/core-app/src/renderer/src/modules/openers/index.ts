import type { ComputedRef } from 'vue'
import { toTfileUrl } from '@talex-touch/utils/network'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { OpenerEvents } from '@talex-touch/utils/transport/events'
import { onBeforeUnmount, watch } from 'vue'
import { openers } from '~/modules/storage/app-storage'
import { createRendererLogger } from '~/utils/renderer-log'

interface RemoteOpener {
  bundleId: string
  name: string
  logo: string
  path?: string
  lastResolvedAt?: string
}

const pendingResolutions = new Map<string, Promise<void>>()
const transport = useTuffTransport()
const openersLog = createRendererLogger('Openers')

async function requestOpener(extension: string, attempt = 0): Promise<void> {
  const normalized = extension.replace(/^\./, '').toLowerCase()
  if (!normalized || openers[normalized]) {
    return
  }

  if (pendingResolutions.has(normalized)) {
    return pendingResolutions.get(normalized)!
  }

  const promise = transport
    .send(OpenerEvents.app.resolve, { extension: normalized })
    .then((result: RemoteOpener | null) => {
      if (result && typeof result === 'object') {
        openers[normalized] = {
          bundleId: result.bundleId,
          name: result.name,
          logo: result.logo,
          path: result.path,
          lastResolvedAt: result.lastResolvedAt
        }
      }
    })
    .catch((error: unknown) => {
      const errorMsg = error instanceof Error ? error.message : String(error)
      const isMissingHandler = errorMsg.includes('No handler registered')
      if (isMissingHandler && attempt < 2) {
        openersLog.debug(
          `Opener handler not ready for .${normalized}, scheduling retry (attempt ${attempt + 1})`
        )
        setTimeout(
          () => {
            void requestOpener(extension, attempt + 1)
          },
          800 * (attempt + 1)
        )
        return
      }
      openersLog.warn(`Failed to resolve opener for .${normalized}`, error)
    })
    .finally(() => {
      pendingResolutions.delete(normalized)
    })

  pendingResolutions.set(normalized, promise)
  return promise
}

export function useOpenerAutoResolve(extension: ComputedRef<string | null | undefined>): void {
  let deferTimer: ReturnType<typeof setTimeout> | null = null
  const clearDeferred = (): void => {
    if (deferTimer !== null) {
      clearTimeout(deferTimer)
      deferTimer = null
    }
  }

  watch(
    extension,
    (ext) => {
      clearDeferred()
      if (!ext) return
      const normalized = ext.replace(/^\./, '').toLowerCase()
      if (!normalized || openers[normalized] || pendingResolutions.has(normalized)) {
        return
      }
      // Defer uncached opener IPC lookup briefly so rapid result renders and scrolling
      // never burst main-process LaunchServices queries for transient rows.
      deferTimer = setTimeout(() => {
        deferTimer = null
        void requestOpener(normalized)
      }, 60)
    },
    { immediate: true }
  )

  onBeforeUnmount(clearDeferred)
}

export function getOpenerByExtension(extension?: string | null): RemoteOpener | undefined {
  if (!extension) return undefined
  const normalized = extension.replace(/^\./, '').toLowerCase()
  const opener = openers[normalized] as RemoteOpener | undefined
  if (!opener) return undefined
  const logo = toTfileUrl(opener.logo)
  return logo === opener.logo ? opener : { ...opener, logo }
}
