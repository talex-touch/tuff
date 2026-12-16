/**
 * DivisionBox Command Provider
 *
 * Integrates DivisionBox with CoreBox command panel.
 * Allows users to search and open DivisionBox instances through the command palette.
 */

import type { ISearchProvider, TuffItem, TuffQuery, TuffSearchResult } from '@talex-touch/utils'
import type { ProviderContext } from '../box-tool/search-engine/types'
import { TuffInputType } from '@talex-touch/utils'
import { divisionBoxCommandProviderLog } from './logger'
import { DivisionBoxManager } from './manager'
import { shortcutTriggerManager } from './shortcut-trigger'
import {
  recordAcceptedExecute,
  resolveExecuteEventId
} from '../box-tool/search-engine/execute-recorder'

type DivisionBoxCommandMeta = NonNullable<TuffItem['meta']> & {
  mappingId?: string
  config?: import('./shortcut-trigger').ShortcutMapping['config']
}

/**
 * DivisionBoxCommandProvider
 *
 * Provides DivisionBox commands in the CoreBox search interface.
 * Shows available DivisionBox shortcuts and allows opening them via command palette.
 */
export class DivisionBoxCommandProvider implements ISearchProvider<ProviderContext> {
  public readonly id = 'division-box-commands'
  public readonly type = 'plugin' as const
  public readonly name = 'DivisionBox Commands'
  public readonly icon = 'ri:window-line'
  public readonly priority = 'fast' as const
  public readonly supportedInputTypes = [TuffInputType.Text]

  private manager: DivisionBoxManager

  constructor() {
    this.manager = DivisionBoxManager.getInstance()
  }

  async onLoad(_context: ProviderContext): Promise<void> {
    divisionBoxCommandProviderLog.info('Provider loaded')
  }

  async onSearch(query: TuffQuery, signal: AbortSignal): Promise<TuffSearchResult> {
    const startTime = Date.now()
    if (signal?.aborted) {
      return {
        items: [],
        query,
        duration: 0,
        sources: [
          {
            providerId: this.id,
            providerName: this.name,
            duration: 0,
            resultCount: 0,
            status: 'success'
          }
        ]
      }
    }

    const keyword = query.text.toLowerCase()

    // Get all registered shortcut mappings
    const mappings = shortcutTriggerManager.getAllMappings()

    // Filter mappings and build TuffItems in a single abort-aware pass
    const items: TuffItem[] = []
    for (const mapping of mappings) {
      if (signal?.aborted) {
        const duration = Date.now() - startTime
        return {
          items: [],
          query,
          duration,
          sources: [
            {
              providerId: this.id,
              providerName: this.name,
              duration,
              resultCount: 0,
              status: 'success'
            }
          ]
        }
      }

      const searchableText = [mapping.config.title, mapping.config.pluginId, mapping.id]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()

      if (searchableText.includes(keyword)) {
        items.push(this.transformMappingToItem(mapping))
      }
    }

    const duration = Date.now() - startTime

    return {
      items,
      query,
      duration,
      sources: [
        {
          providerId: this.id,
          providerName: this.name,
          duration,
          resultCount: items.length,
          status: 'success'
        }
      ]
    }
  }

  /**
   * Transforms a shortcut mapping to a TuffItem
   */
  private transformMappingToItem(mapping: import('./shortcut-trigger').ShortcutMapping): TuffItem {
    const { config, defaultAccelerator } = mapping

    return {
      id: `division-box:${mapping.id}`,
      source: {
        id: this.id,
        type: this.type,
        name: this.name
      },
      kind: 'command',
      render: {
        mode: 'default',
        basic: {
          title: config.title,
          subtitle: `Open DivisionBox · ${defaultAccelerator}`,
          icon:
            config.icon && typeof config.icon === 'object'
              ? config.icon
              : config.icon
                ? {
                    type: 'class',
                    value: config.icon
                  }
                : {
                    type: 'emoji',
                    value: '📦'
                  }
        }
      },
      actions: [
        {
          id: 'open',
          type: 'execute',
          label: 'Open',
          shortcut: 'Enter'
        }
      ],
      meta: {
        mappingId: mapping.id,
        config
      } as DivisionBoxCommandMeta
    }
  }

  /**
   * Handles command execution
   *
   * Called when a user selects a DivisionBox command from the search results.
   *
   * @param item - The selected TuffItem
   */
  async onExecute(
    args: import('@talex-touch/utils').IExecuteArgs
  ): Promise<import('@talex-touch/utils').IProviderActivate | null> {
    const item = args.item
    try {
      // Handle opening a DivisionBox via shortcut mapping
      const mappingId =
        item.meta && 'mappingId' in item.meta ? (item.meta.mappingId as string) : undefined
      if (!mappingId) {
        divisionBoxCommandProviderLog.error('Missing mapping ID in command metadata', {
          meta: { itemId: item.id }
        })
        return null
      }

      const mapping = shortcutTriggerManager.getMapping(mappingId)
      if (!mapping) {
        divisionBoxCommandProviderLog.error('Shortcut mapping not found', {
          meta: { itemId: item.id, mappingId }
        })
        return null
      }

      // Execute beforeOpen callback if provided
      if (mapping.beforeOpen) {
        await mapping.beforeOpen()
      }

      // Create DivisionBox session
      const session = await this.manager.createSession(mapping.config)

      divisionBoxCommandProviderLog.info('DivisionBox opened from command provider', {
        meta: { mappingId, sessionId: session.sessionId }
      })

      // Execute afterOpen callback if provided
      if (mapping.afterOpen) {
        await mapping.afterOpen(session.sessionId)
      }

      // The session was created: opening the DivisionBox is the accepted major action. A missing
      // mapping, a throwing callback or a failed session creation landed in the catch above and
      // does not count. Fire-and-forget: the box is already open, a stats failure must not undo it.
      recordAcceptedExecute({
        item,
        sessionId: args.searchResult?.sessionId ?? null,
        entryPoint: 'core-box',
        eventId: resolveExecuteEventId(args.eventId)
      }).catch((error) => {
        divisionBoxCommandProviderLog.warn('Failed to record command usage', { error })
      })

      return null
    } catch (error) {
      divisionBoxCommandProviderLog.error('Failed to execute command', {
        meta: { itemId: item.id },
        error
      })
      return null
    }
  }
}

/**
 * Creates and returns a DivisionBoxCommandProvider instance
 */
export function createDivisionBoxCommandProvider(): DivisionBoxCommandProvider {
  return new DivisionBoxCommandProvider()
}
