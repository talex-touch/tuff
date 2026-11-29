import { describe, expect, it } from 'vitest'
import {
  CURRENT_SDK_VERSION,
  HIGH_RISK_HOST_CAPABILITY_MIN_VERSION,
  SdkApi,
  checkSdkCompatibility,
  isSupportedSdkVersion,
  resolveSdkApiVersion,
} from '../plugin'

describe('sdk version markers', () => {
  it('sets 261130 as the current SDK and high-risk host capability baseline', () => {
    expect(CURRENT_SDK_VERSION).toBe(SdkApi.V261130)
    expect(HIGH_RISK_HOST_CAPABILITY_MIN_VERSION).toBe(SdkApi.V261130)
    expect(isSupportedSdkVersion(SdkApi.V261130)).toBe(true)
    expect(resolveSdkApiVersion(261130)).toBe(SdkApi.V261130)
    expect(resolveSdkApiVersion(20261130)).toBe(SdkApi.V261130)
    expect(resolveSdkApiVersion('20261130')).toBe(SdkApi.V261130)
    expect(checkSdkCompatibility(261130, 'touch-high-risk-plugin')).toEqual({
      compatible: true,
      enforcePermissions: true,
    })
  })

  it('accepts the 261011 marker (and 20261011) with permission enforcement', () => {
    expect(isSupportedSdkVersion(SdkApi.V261011)).toBe(true)
    expect(resolveSdkApiVersion(261011)).toBe(SdkApi.V261011)
    expect(resolveSdkApiVersion(20261011)).toBe(SdkApi.V261011)
    expect(resolveSdkApiVersion('20261011')).toBe(SdkApi.V261011)
    expect(checkSdkCompatibility(261011, 'touch-current-plugin')).toEqual({
      compatible: true,
      enforcePermissions: true,
    })
    expect(checkSdkCompatibility(20261011, 'touch-current-plugin')).toEqual({
      compatible: true,
      enforcePermissions: true,
    })
  })
  it('accepts the 261001 marker with permission enforcement', () => {
    expect(isSupportedSdkVersion(SdkApi.V261001)).toBe(true)
    expect(resolveSdkApiVersion(261001)).toBe(SdkApi.V261001)
    expect(checkSdkCompatibility(261001, 'touch-current-plugin')).toEqual({
      compatible: true,
      enforcePermissions: true,
    })
  })

  it('keeps prior supported markers compatible', () => {
    for (const version of [SdkApi.V260817, SdkApi.V260713]) {
      expect(isSupportedSdkVersion(version)).toBe(true)
      expect(resolveSdkApiVersion(version)).toBe(version)
      expect(checkSdkCompatibility(version, 'touch-existing-plugin')).toEqual({
        compatible: true,
        enforcePermissions: true,
      })
    }
  })

  it('keeps non-canonical historical markers blocked', () => {
    expect(isSupportedSdkVersion(260421)).toBe(false)
    expect(resolveSdkApiVersion(260421)).toBeUndefined()
    expect(checkSdkCompatibility(260421, 'touch-old-dev')).toMatchObject({
      compatible: false,
      enforcePermissions: false,
    })
  })
})
