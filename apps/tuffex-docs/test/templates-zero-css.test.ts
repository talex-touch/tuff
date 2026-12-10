import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const DEMOS_DIR = resolve(import.meta.dirname, '../app/components/content/demos')
const CONTENT_DIR = resolve(import.meta.dirname, '../content/docs/components')

describe('TuffEx docs templates zero custom CSS contract', () => {
  const templateFiles = readdirSync(DEMOS_DIR)
    .filter(name => name.startsWith('Template'))
    .sort()

  it('ships zero standalone Template*.css stylesheets', () => {
    const cssFiles = templateFiles.filter(name => name.endsWith('.css'))
    expect(cssFiles).toEqual([])
  })

  it('contains zero <style> blocks across all Template*.vue files', () => {
    const vueFiles = templateFiles.filter(name => name.endsWith('.vue'))
    expect(vueFiles.length).toBeGreaterThan(0)

    const offenders: string[] = []
    for (const file of vueFiles) {
      const source = readFileSync(join(DEMOS_DIR, file), 'utf8')
      if (/<style\b/i.test(source))
        offenders.push(file)
    }

    expect(offenders).toEqual([])
  })

  it('contains zero <style> blocks inside template-*.mdc documentation examples', () => {
    const mdcFiles = readdirSync(CONTENT_DIR)
      .filter(name => name.startsWith('template-') && name.endsWith('.mdc'))
      .sort()
    expect(mdcFiles.length).toBeGreaterThan(0)

    const offenders: string[] = []
    for (const file of mdcFiles) {
      const source = readFileSync(join(CONTENT_DIR, file), 'utf8')
      if (/<style\b/i.test(source))
        offenders.push(file)
    }

    expect(offenders).toEqual([])
  })
})
