import type {
  PluginInstallRequest,
  PluginInstallResult,
  PluginProvider,
  PluginProviderContext
} from '@talex-touch/utils/plugin/providers'
import path from 'node:path'
import { PluginProviderType } from '@talex-touch/utils/plugin/providers'
import { t } from '../../../utils/i18n-helper'
import { createProviderLogger } from './logger'
import { downloadToTempFile, ensureRiskAccepted } from './utils'

const OFFICIAL_GITHUB_OWNERS = ['talex-touch']
const DEFAULT_BRANCH = 'main'

interface ParsedGithubSource {
  owner: string
  repo: string
  ref?: string
  assetPath?: string
  directUrl?: string
}

const GITHUB_HOSTS = new Set(['github.com', 'www.github.com'])
const RAW_HOSTS = new Set(['raw.githubusercontent.com'])

function parseGithubSource(source: string): ParsedGithubSource | undefined {
  const trimmed = source.trim()

  if (/^[\w.-]+\/[\w.-]+(@[\w./-]+)?$/.test(trimmed)) {
    const [repoPart, refPart] = trimmed.split('@')
    const [owner, repo] = repoPart.split('/')
    return { owner, repo, ref: refPart }
  }

  if (!trimmed.startsWith('http')) return undefined

  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    return undefined
  }

  if (RAW_HOSTS.has(url.hostname)) {
    const segments = url.pathname.split('/').filter(Boolean)
    if (segments.length < 4) return undefined
    const [owner, repo, ref, ...pathSegments] = segments
    return {
      owner,
      repo,
      ref,
      directUrl: url.toString(),
      assetPath: pathSegments.join('/')
    }
  }

  if (!GITHUB_HOSTS.has(url.hostname)) return undefined

  const segments = url.pathname.split('/').filter(Boolean)
  if (segments.length < 2) return undefined

  const [owner, repo, type, ...rest] = segments
  if (!type) {
    return { owner, repo }
  }

  if (type === 'releases' && rest[0] === 'download') {
    const [tag, ...assetSegments] = rest.slice(1)
    return {
      owner,
      repo,
      ref: tag,
      assetPath: assetSegments.join('/'),
      directUrl: url.toString()
    }
  }

  if (type === 'blob' && rest.length >= 2) {
    const [ref, ...assetSegments] = rest
    return {
      owner,
      repo,
      ref,
      assetPath: assetSegments.join('/')
    }
  }

  if (type === 'raw' && rest.length >= 2) {
    const [ref, ...assetSegments] = rest
    return {
      owner,
      repo,
      ref,
      assetPath: assetSegments.join('/'),
      directUrl: `https://raw.githubusercontent.com/${owner}/${repo}/${ref}/${assetSegments.join('/')}`
    }
  }

  if (type === 'tree' && rest.length >= 1) {
    const [ref] = rest
    return { owner, repo, ref }
  }

  if (type === 'archive') {
    return { owner, repo, directUrl: url.toString() }
  }

  return { owner, repo }
}

function resolveDownloadUrl(parsed: ParsedGithubSource): { url: string; extension: string } {
  if (parsed.directUrl) {
    return { url: parsed.directUrl, extension: path.extname(parsed.directUrl) || '.tar' }
  }

  if (parsed.assetPath) {
    const ref = parsed.ref || DEFAULT_BRANCH
    const url = `https://raw.githubusercontent.com/${parsed.owner}/${parsed.repo}/${ref}/${parsed.assetPath}`
    const extension = path.extname(parsed.assetPath) || '.tar'
    return { url, extension }
  }

  const ref = parsed.ref || DEFAULT_BRANCH
  const url = `https://codeload.github.com/${parsed.owner}/${parsed.repo}/tar.gz/${ref}`
  return { url, extension: '.tar.gz' }
}

export class GithubPluginProvider implements PluginProvider {
  readonly type = PluginProviderType.GITHUB
  private readonly log = createProviderLogger(this.type)

  canHandle(request: PluginInstallRequest): boolean {
    return Boolean(parseGithubSource(request.source))
  }

  async install(
    request: PluginInstallRequest,
    context?: PluginProviderContext
  ): Promise<PluginInstallResult> {
    this.log.info('准备从 GitHub 安装插件', {
      meta: { source: request.source }
    })

    try {
      const parsed = parseGithubSource(request.source)
      if (!parsed) {
        this.log.error('GitHub 来源解析失败', {
          meta: { source: request.source }
        })
        throw new Error('PLUGIN_SOURCE_INVALID')
      }

      const isOfficial = OFFICIAL_GITHUB_OWNERS.includes(parsed.owner)
      if (!isOfficial) {
        this.log.warn('检测到非官方 GitHub 仓库，执行风险确认', {
          meta: { owner: parsed.owner, repo: parsed.repo }
        })
        await ensureRiskAccepted(
          this.type,
          request,
          context,
          'needs_confirmation',
          t('nativeDialogs.pluginInstallRisk.githubDescription'),
          { owner: parsed.owner, repo: parsed.repo }
        )
      }

      const { url, extension } = resolveDownloadUrl(parsed)
      this.log.debug('解析 GitHub 下载地址', {
        meta: { url, extension }
      })
      const filePath = await downloadToTempFile(url, extension, context?.downloadOptions)

      this.log.success('GitHub 插件下载完成', {
        meta: {
          filePath,
          owner: parsed.owner,
          repo: parsed.repo,
          ref: parsed.ref ?? 'default'
        }
      })

      return {
        provider: this.type,
        official: isOfficial,
        filePath,
        metadata: {
          cleanupTempFile: true,
          owner: parsed.owner,
          repo: parsed.repo,
          ref: parsed.ref,
          assetPath: parsed.assetPath,
          downloadUrl: url
        }
      }
    } catch (error) {
      this.log.error('GitHub 插件安装流程失败', {
        meta: { source: request.source },
        error
      })
      throw error
    }
  }
}
