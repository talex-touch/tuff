import type { FileIndexProgress } from '@talex-touch/utils/transport/events/types'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import { ref } from 'vue'

const fileIndexProgressEvent = defineRawEvent<void, AsyncIterable<FileIndexProgress>>(
  'app:file-index:progress',
  { stream: { enabled: true } }
)

export function useFileIndexMonitor() {
  const transport = useTuffTransport()
  const indexProgress = ref<FileIndexProgress | null>(null)

  const onProgressUpdate = (callback: (progress: FileIndexProgress) => void) => {
    let cancelled = false
    let controller: { cancel: () => void } | null = null

    void transport
      .stream(fileIndexProgressEvent, undefined, {
        onData: (data: FileIndexProgress) => {
          indexProgress.value = data
          callback(data)
        },
        onError: () => {}
      })
      .then((stream) => {
        if (cancelled) {
          stream.cancel()
          return
        }
        controller = stream
      })
      .catch(() => {})

    return () => {
      cancelled = true
      controller?.cancel()
    }
  }

  return {
    indexProgress,
    onProgressUpdate
  }
}
