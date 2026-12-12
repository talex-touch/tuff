import { ref } from 'vue'

export interface AuthShellOptions {
  loading?: boolean
  blockText?: string | null
  showAgreement?: boolean
  onBack?: (() => void) | null
}

const loading = ref(false)
const blockText = ref<string | null>(null)
const showAgreement = ref(false)
const backHandler = ref<(() => void) | null>(null)

export function useAuthShellState() {
  function setAuthShellState(next: AuthShellOptions) {
    if (next.loading !== undefined)
      loading.value = next.loading
    if (next.blockText !== undefined)
      blockText.value = next.blockText
    if (next.showAgreement !== undefined)
      showAgreement.value = next.showAgreement
    if (next.onBack !== undefined)
      backHandler.value = next.onBack
  }

  function resetAuthShellState() {
    loading.value = false
    blockText.value = null
    showAgreement.value = false
    backHandler.value = null
  }

  return {
    loading,
    blockText,
    showAgreement,
    backHandler,
    setAuthShellState,
    resetAuthShellState,
  }
}
