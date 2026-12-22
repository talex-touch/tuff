import {
  BROWSER_MAX_FRAME_BYTES,
  BROWSER_QA_SNAPSHOT_MAX_BYTES,
  BROWSER_QA_SNAPSHOT_PROTOCOL_VERSION
} from '@talex-touch/utils/transport/sdk/domains/browser-connection'
import { describe, expect, it } from 'vitest'
import { buildSanitizedQaSnapshot } from '../../../../../browser-connector/src/chrome'
import { parseServerMessage } from '../../../../../browser-connector/src/protocol'
import { BrowserFrameDecoder, encodeBrowserFrame } from './protocol'

describe('browser native messaging framing', () => {
  it('reassembles split headers and bodies without publishing partial messages', () => {
    const frame = encodeBrowserFrame({ type: 'origin', origin: 'chrome-extension://allowed/' })
    const decoder = new BrowserFrameDecoder()
    expect(decoder.push(frame.subarray(0, 2))).toEqual([])
    expect(decoder.push(frame.subarray(2, 7))).toEqual([])
    expect(decoder.push(frame.subarray(7))).toEqual([
      { type: 'origin', origin: 'chrome-extension://allowed/' }
    ])
    expect(() => decoder.finish()).not.toThrow()
  })

  it('decodes multiple bounded frames from one read', () => {
    const decoder = new BrowserFrameDecoder()
    const input = Buffer.concat([
      encodeBrowserFrame({ type: 'refresh' }),
      encodeBrowserFrame({ type: 'error', error: 'x' })
    ])
    expect(decoder.push(input)).toEqual([{ type: 'refresh' }, { type: 'error', error: 'x' }])
  })

  it.each([
    ['empty frame', Buffer.from([0, 0, 0, 0]), 'BROWSER_FRAME_SIZE'],
    [
      'oversized frame',
      (() => {
        const header = Buffer.alloc(4)
        header.writeUInt32LE(BROWSER_MAX_FRAME_BYTES + 1)
        return header
      })(),
      'BROWSER_FRAME_SIZE'
    ],
    ['truncated body', Buffer.from([3, 0, 0, 0, 123]), 'BROWSER_FRAME_TRUNCATED']
  ] as const)('rejects %s with a bounded protocol error', (_name, input, error) => {
    const decoder = new BrowserFrameDecoder()
    if (error === 'BROWSER_FRAME_TRUNCATED') {
      expect(decoder.push(input)).toEqual([])
      expect(() => decoder.finish()).toThrow(error)
    } else {
      expect(() => decoder.push(input)).toThrow(error)
    }
  })

  it('rejects malformed UTF-8 and non-object JSON rather than passing them to the backend', () => {
    const invalidUtf8 = Buffer.from([2, 0, 0, 0, 0xc3, 0x28])
    expect(() => new BrowserFrameDecoder().push(invalidUtf8)).toThrow('BROWSER_FRAME_UTF8')
    const primitive = encodeBrowserFrame('not an object')
    expect(() => new BrowserFrameDecoder().push(primitive)).toThrow('BROWSER_FRAME_OBJECT')
  })

  it('rejects oversized outbound messages before allocating a frame', () => {
    expect(() => encodeBrowserFrame({ payload: 'x'.repeat(BROWSER_MAX_FRAME_BYTES) })).toThrow(
      'BROWSER_FRAME_SIZE'
    )
  })
})

describe('browser connector v2 qa-snapshot protocol and sanitization', () => {
  it('parses valid protocol v2 qa-snapshot requests and rejects invalid bounds', () => {
    const valid = parseServerMessage({
      type: 'qa-snapshot',
      protocolVersion: BROWSER_QA_SNAPSHOT_PROTOCOL_VERSION,
      requestId: 'req-qa-1',
      grantId: 'grant-qa-1',
      tabId: 42,
      expiresAt: 1_700_000_060_000,
      maxBytes: BROWSER_QA_SNAPSHOT_MAX_BYTES
    })
    expect(valid).toEqual({
      type: 'qa-snapshot',
      protocolVersion: 2,
      requestId: 'req-qa-1',
      grantId: 'grant-qa-1',
      tabId: 42,
      expiresAt: 1_700_000_060_000,
      maxBytes: BROWSER_QA_SNAPSHOT_MAX_BYTES
    })

    expect(() =>
      parseServerMessage({
        type: 'qa-snapshot',
        protocolVersion: 1,
        requestId: 'req-qa-2',
        grantId: 'grant-qa-2',
        tabId: 42,
        expiresAt: 1_700_000_060_000,
        maxBytes: BROWSER_QA_SNAPSHOT_MAX_BYTES
      })
    ).toThrow('invalidMessage')

    expect(() =>
      parseServerMessage({
        type: 'qa-snapshot',
        protocolVersion: 2,
        requestId: 'req-qa-3',
        grantId: 'grant-qa-3',
        tabId: 42,
        expiresAt: 1_700_000_060_000,
        maxBytes: BROWSER_QA_SNAPSHOT_MAX_BYTES + 1
      })
    ).toThrow('invalidMessage')
  })

  it('strips password inputs, cookies, Authorization headers, and enforces 256 KiB bound', () => {
    const snapshot = buildSanitizedQaSnapshot(
      42,
      'https://alice:topsecret@app.example.com/checkout?token=abc123&view=full#frag',
      'Checkout Cookie: sid=xyz999',
      {
        viewport: { width: 1440, height: 900, devicePixelRatio: 2 },
        consoleEntries: [
          {
            level: 'error',
            message: 'Auth failed with Authorization: Bearer super_secret_token_999',
            timestamp: 100
          }
        ],
        networkFailures: [
          {
            url: 'https://api.example.com/v1/user?api_key=key123&page=1',
            method: 'post',
            status: 401,
            errorText: 'Set-Cookie: session=abc; HttpOnly',
            timestamp: 101
          }
        ],
        domSummary: [
          { tag: 'input', inputType: 'password', label: 'Password' },
          { tag: 'input', inputType: 'text', autocomplete: 'current-password', label: 'Secret' },
          { tag: 'button', role: 'button', text: 'Submit order', testId: 'submit-btn' }
        ]
      },
      BROWSER_QA_SNAPSHOT_MAX_BYTES,
      1_000
    )

    expect(snapshot.protocolVersion).toBe(2)
    expect(snapshot.url).toBe('https://app.example.com/checkout?token=%5BREDACTED%5D&view=full')
    expect(snapshot.url).not.toContain('topsecret')
    expect(snapshot.url).not.toContain('abc123')
    expect(snapshot.title).not.toContain('sid=xyz999')
    expect(snapshot.consoleEntries[0].message).not.toContain('super_secret_token_999')
    expect(snapshot.networkFailures[0].url).not.toContain('key123')
    expect(snapshot.networkFailures[0].errorText).not.toContain('session=abc')
    expect(snapshot.domSummary).toEqual([
      { tag: 'button', role: 'button', text: 'Submit order', testId: 'submit-btn' }
    ])
    expect(snapshot.redactedFieldCount).toBeGreaterThanOrEqual(6)
    expect(Buffer.byteLength(JSON.stringify(snapshot), 'utf8')).toBeLessThanOrEqual(
      BROWSER_QA_SNAPSHOT_MAX_BYTES
    )
  })
})
