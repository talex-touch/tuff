import { hasDocument } from '@talex-touch/utils/env'
import { useTuffTransport } from '@talex-touch/utils/transport'
import { defineRawEvent } from '@talex-touch/utils/transport/event/builder'
import { computed, reactive, watch } from 'vue'
import { appSetting } from '~/modules/storage/app-storage'

const batteryStatusEvent = defineRawEvent<{ onBattery?: boolean; percent?: number | null }, void>(
  'power:battery-status'
)

const batteryStatus = reactive<{ onBattery: boolean; percent: number | null }>({
  onBattery: false,
  percent: null
})

let bound = false
function ensureBound(): void {
  if (bound) return
  bound = true
  try {
    useTuffTransport().on(batteryStatusEvent, (payload) => {
      if (!payload) return
      if (typeof payload.onBattery === 'boolean') batteryStatus.onBattery = payload.onBattery
      if (payload.percent === null || typeof payload.percent === 'number') {
        batteryStatus.percent = payload.percent
      }
    })
  } catch {
    // ignore
  }
}

export function useGlobalBatteryOptimizer() {
  ensureBound()
  const lowBatteryMode = computed(() => {
    if (appSetting.animation?.autoDisableOnLowBattery === false) return false
    return batteryStatus.onBattery && batteryStatus.percent !== null && batteryStatus.percent <= 15
  })

  watch(
    lowBatteryMode,
    (enabled) => {
      if (!hasDocument()) return
      if (enabled) {
        document.documentElement.setAttribute('data-low-battery-motion', '1')
      } else {
        document.documentElement.removeAttribute('data-low-battery-motion')
      }
    },
    { immediate: true }
  )

  return { batteryStatus, lowBatteryMode }
}
