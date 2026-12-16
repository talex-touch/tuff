let loaded = false

export function ensureCoreBoxExtraIcons(): void {
  if (loaded) return
  loaded = true
  void import('virtual:corebox-extra-icons.css').catch(() => {
    loaded = false
  })
}
