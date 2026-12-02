import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { registerTuffexElements, WC_ELEMENTS_MANIFEST } from '../index'

beforeAll(() => {
  registerTuffexElements()
})

afterEach(() => {
  document.body.innerHTML = ''
})

describe('tx-touch-surface custom element', () => {
  it('exposes selectable in manifest and toggles .is-selectable cleanly', async () => {
    expect(WC_ELEMENTS_MANIFEST['touch-surface'].props).toContain('selectable')

    const container = document.createElement('div')
    container.innerHTML = '<tx-touch-surface><span>Touch me</span></tx-touch-surface>'
    document.body.appendChild(container)
    await nextTick()

    const host = container.querySelector('tx-touch-surface') as (HTMLElement & { selectable?: boolean }) | null
    expect(host).not.toBeNull()
    const surface = host?.querySelector('.tx-touch-surface') as HTMLElement | null
    expect(surface).not.toBeNull()
    expect(surface?.classList.contains('is-selectable')).toBe(false)

    host?.setAttribute('selectable', '')
    await nextTick()
    expect(surface?.classList.contains('is-selectable')).toBe(true)

    host?.removeAttribute('selectable')
    await nextTick()
    expect(surface?.classList.contains('is-selectable')).toBe(false)

    if (host)
      host.selectable = true
    await nextTick()
    expect(surface?.classList.contains('is-selectable')).toBe(true)
  })
})
