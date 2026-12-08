import type { GitHubRelease } from '@talex-touch/utils'
import { AppPreviewChannel } from '@talex-touch/utils'
import { describe, expect, it } from 'vitest'
import {
  compareUpdateVersions,
  parseComparableUpdateVersion,
  selectLatestUpdateRelease
} from './version'

function createRelease(tag: string, publishedAt: string): GitHubRelease {
  return {
    tag_name: tag,
    name: tag,
    published_at: publishedAt,
    body: '',
    assets: []
  }
}

describe('shared update version helpers', () => {
  it('normalizes snapshot preview versions into the beta channel', () => {
    const version = parseComparableUpdateVersion('2.4.9-SNAPSHOT.15')

    expect(version.channel).toBe(AppPreviewChannel.BETA)
    expect(version.prereleaseFamily).toBe('preview')
    expect(version.prereleaseIdentifiers).toEqual([15])
  })

  it('treats snapshot and beta prerelease numbers as the same preview sequence', () => {
    expect(compareUpdateVersions('2.4.9-SNAPSHOT.15', '2.4.9-beta.12')).toBe(1)
    expect(compareUpdateVersions('2.4.9-beta.15', '2.4.9-SNAPSHOT.15')).toBe(0)
  })

  it('keeps stable releases higher than preview releases of the same base version', () => {
    expect(compareUpdateVersions('2.4.9', '2.4.9-beta.99')).toBe(1)
    expect(compareUpdateVersions('v2.4.16', '2.4.16-beta.1')).toBe(1)
    expect(compareUpdateVersions('2.4.16-beta.1', 'v2.4.16')).toBe(-1)
  })

  it('treats identical beta versions as equal regardless of v-prefix, casing, whitespace, or build metadata', () => {
    expect(compareUpdateVersions('v2.4.16-beta.1', '2.4.16-beta.1')).toBe(0)
    expect(compareUpdateVersions('2.4.16-beta.1', 'v2.4.16-beta.1')).toBe(0)
    expect(compareUpdateVersions('  V2.4.16-BETA.1  ', '2.4.16-beta.1')).toBe(0)
    expect(compareUpdateVersions('v2.4.16-beta.1+20261208.abc', '2.4.16-beta.1')).toBe(0)
    expect(compareUpdateVersions('v2.4.16+build.42', '2.4.16')).toBe(0)
  })

  it('compares beta prerelease numbers numerically rather than lexicographically', () => {
    expect(compareUpdateVersions('v2.4.16-beta.2', '2.4.16-beta.1')).toBe(1)
    expect(compareUpdateVersions('v2.4.16-beta.1', '2.4.16-beta.2')).toBe(-1)
    expect(compareUpdateVersions('v2.4.16-beta.10', '2.4.16-beta.2')).toBe(1)
    expect(compareUpdateVersions('v2.4.16-beta.2', '2.4.16-beta.10')).toBe(-1)
    expect(compareUpdateVersions('v2.4.16-beta.1', '2.4.16-beta')).toBe(1)
  })

  it('preserves multi-hyphen prerelease tags and ignores build metadata in channel parsing', () => {
    const withBuild = parseComparableUpdateVersion('v2.4.16-beta.1+sha123')
    expect(withBuild.channel).toBe(AppPreviewChannel.BETA)
    expect(withBuild.prereleaseFamily).toBe('preview')
    expect(withBuild.prereleaseIdentifiers).toEqual([1])

    expect(compareUpdateVersions('v2.4.16-beta.1-rc.2', '2.4.16-beta.1')).not.toBe(0)
  })

  it('selects the newest release even when the provider returns an unsorted list', () => {
    const releases = [
      createRelease('v2.4.9-beta.12', '2026-04-15T10:56:44Z'),
      createRelease('v2.4.9-beta.15', '2026-04-17T10:56:44Z'),
      createRelease('v2.4.9-beta.10', '2026-03-31T05:59:00Z')
    ]

    expect(selectLatestUpdateRelease(releases)?.tag_name).toBe('v2.4.9-beta.15')
  })
})
