import { describe, expect, it, vi } from 'vitest'
import {
  selectQuiesceRendererWindows,
  shouldQuiesceRendererWindow,
  type QuiesceCandidateWindowLike
} from './before-quit-quiesce'

function createWindowCandidate(options: {
  url?: string
  destroyed?: boolean
  webContentsDestroyed?: boolean
  crashed?: boolean
  throwOnGetUrl?: boolean
  noWebContents?: boolean
}): QuiesceCandidateWindowLike {
  if (options.noWebContents) {
    return {
      isDestroyed: () => options.destroyed === true,
      webContents: null
    }
  }

  return {
    isDestroyed: () => options.destroyed === true,
    webContents: {
      isDestroyed: () => options.webContentsDestroyed === true,
      isCrashed: () => options.crashed === true,
      getURL: () => {
        if (options.throwOnGetUrl) {
          throw new Error('webContents disposed')
        }
        return options.url ?? ''
      }
    }
  }
}

describe('before-quit-quiesce', () => {
  it('includes live CoreBox and MainWindow renderers over file:// and http://', () => {
    const corebox = createWindowCandidate({
      url: 'file:///Applications/Tuff.app/Contents/Resources/app.asar/out/renderer/corebox.html'
    })
    const mainWindow = createWindowCandidate({
      url: 'http://127.0.0.1:5173/index.html#/home'
    })

    expect(shouldQuiesceRendererWindow(corebox)).toBe(true)
    expect(shouldQuiesceRendererWindow(mainWindow)).toBe(true)
    expect(selectQuiesceRendererWindows([corebox, mainWindow])).toEqual([corebox, mainWindow])
  })

  it('skips prewarmed/hibernated stub windows, blank overlays, DevTools, crashed and destroyed windows', () => {
    const corebox = createWindowCandidate({
      url: 'http://127.0.0.1:41234/corebox.html'
    })
    const prewarmedEmpty = createWindowCandidate({ url: '' })
    const recycledBlank = createWindowCandidate({ url: 'about:blank' })
    const aboutSrcdoc = createWindowCandidate({ url: 'about:srcdoc' })
    const devtools = createWindowCandidate({ url: 'devtools://devtools/bundled/inspector.html' })
    const dataOverlay = createWindowCandidate({ url: 'data:text/html,<html></html>' })
    const vaultPrompt = createWindowCandidate({ url: 'tuff-vault-prompt://prompt/index.html' })
    const destroyedWin = createWindowCandidate({
      url: 'file:///app/index.html',
      destroyed: true
    })
    const destroyedContents = createWindowCandidate({
      url: 'file:///app/index.html',
      webContentsDestroyed: true
    })
    const crashed = createWindowCandidate({
      url: 'file:///app/index.html',
      crashed: true
    })
    const throwingUrl = createWindowCandidate({ throwOnGetUrl: true })
    const missingWebContents = createWindowCandidate({ noWebContents: true })

    expect(
      selectQuiesceRendererWindows([
        prewarmedEmpty,
        recycledBlank,
        aboutSrcdoc,
        devtools,
        dataOverlay,
        vaultPrompt,
        destroyedWin,
        destroyedContents,
        crashed,
        throwingUrl,
        missingWebContents,
        corebox
      ])
    ).toEqual([corebox])
  })

  it('handles null/undefined candidates gracefully', () => {
    const getUrlSpy = vi.fn(() => 'file:///app/corebox.html')
    const valid: QuiesceCandidateWindowLike = {
      isDestroyed: () => false,
      webContents: {
        isDestroyed: () => false,
        getURL: getUrlSpy
      }
    }

    expect(shouldQuiesceRendererWindow(null)).toBe(false)
    expect(shouldQuiesceRendererWindow(undefined)).toBe(false)
    expect(shouldQuiesceRendererWindow(valid)).toBe(true)
    expect(getUrlSpy).toHaveBeenCalledOnce()
  })
})
