import type { HTMLAttributes, ReactNode } from 'react'
import { forwardRef, useMemo } from 'react'
import { cn } from '../../utils/cn'
import { TxCardItem } from '../base-a/layout'
import { TxIcon } from '../base-a/primitives'
import { TxSkeleton } from '../TxSkeleton'
import { TxTag } from '../TxTag'

export interface AgentItemProps {
  id: string
  name: string
  description?: string
  iconClass?: string
  selected?: boolean
  disabled?: boolean
  badgeText?: string | number
}

export interface TxAgentItemProps extends Omit<HTMLAttributes<HTMLDivElement>, 'id' | 'onSelect'>, AgentItemProps {
  badge?: ReactNode
  onSelect?: (id: string) => void
}

export const TxAgentItem = forwardRef<HTMLDivElement, TxAgentItemProps>((
  {
    id,
    name,
    description = '',
    iconClass = 'i-carbon-bot',
    selected = false,
    disabled = false,
    badgeText = '',
    badge,
    onSelect,
    className,
    ...rest
  },
  ref,
) => {
  const hasBadge = badge !== undefined && badge !== null
    ? true
    : (badgeText !== '' && badgeText !== undefined && badgeText !== null)

  return (
    <TxCardItem
      ref={ref}
      className={cn(
        'tx-agent-item',
        {
          'tx-agent-item--selected': Boolean(selected),
          'tx-agent-item--disabled': Boolean(disabled),
        },
        className,
      )}
      role="option"
      clickable
      disabled={disabled}
      active={selected}
      avatarSize={34}
      avatarShape="rounded"
      aria-selected={selected}
      aria-disabled={disabled}
      avatar={(
        <div className="tx-agent-item__icon" aria-hidden="true">
          <i className={iconClass} />
        </div>
      )}
      title={<span className="tx-agent-item__name">{name}</span>}
      description={description ? <span className="tx-agent-item__desc">{description}</span> : undefined}
      right={hasBadge
        ? (
            <TxTag className="tx-agent-item__badge" size="sm" variant="plain" pill>
              {badge ?? badgeText}
            </TxTag>
          )
        : undefined}
      onClick={() => {
        if (!disabled)
          onSelect?.(id)
      }}
      {...rest}
    />
  )
})

TxAgentItem.displayName = 'TxAgentItem'

export interface AgentsListGroup<T> {
  id: string
  title: string
  iconClass?: string
  items: T[]
  badgeText?: string | number
}

export interface AgentsListProps {
  loading?: boolean
  enabledTitle?: string
  disabledTitle?: string
  emptyText?: string
}

export interface TxAgentsListProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onSelect'>, AgentsListProps {
  agents: AgentItemProps[]
  selectedId?: string | null
  onSelect?: (id: string) => void
}

export const TxAgentsList = forwardRef<HTMLDivElement, TxAgentsListProps>((
  {
    agents,
    selectedId = null,
    loading = false,
    enabledTitle = 'Enabled',
    disabledTitle = 'Disabled',
    emptyText = 'No agents',
    onSelect,
    className,
    ...rest
  },
  ref,
) => {
  const groups = useMemo<AgentsListGroup<AgentItemProps>[]>(() => {
    const enabledAgents = agents.filter(a => !a.disabled)
    const disabledAgents = agents.filter(a => Boolean(a.disabled))
    const list: AgentsListGroup<AgentItemProps>[] = []

    if (enabledAgents.length > 0) {
      list.push({
        id: 'enabled',
        title: enabledTitle,
        iconClass: 'check-circle',
        items: enabledAgents,
        badgeText: enabledAgents.length,
      })
    }

    if (disabledAgents.length > 0) {
      list.push({
        id: 'disabled',
        title: disabledTitle,
        iconClass: 'x-circle',
        items: disabledAgents,
        badgeText: disabledAgents.length,
      })
    }

    return list
  }, [agents, enabledTitle, disabledTitle])

  return (
    <div ref={ref} className={cn('tx-agents-list', className)} {...rest}>
      {loading
        ? (
            <div className="tx-agents-list__loading">
              {Array.from({ length: 4 }, (_, index) => (
                <div key={index} className="tx-agents-list__skeleton-row">
                  <TxSkeleton variant="rect" width={34} height={34} radius={10} />
                  <div className="tx-agents-list__skeleton-lines">
                    <TxSkeleton width="45%" height={12} />
                    <TxSkeleton width="78%" height={10} />
                  </div>
                </div>
              ))}
            </div>
          )
        : agents.length > 0
          ? (
              groups.map(group => (
                <div key={group.id} className="tx-agents-list__group">
                  <div className="tx-agents-list__group-header">
                    {group.iconClass && <TxIcon name={group.iconClass} size={14} />}
                    <span className="tx-agents-list__group-title">{group.title}</span>
                    <span className="tx-agents-list__group-badge">{group.badgeText}</span>
                  </div>

                  <div className="tx-agents-list__items" role="listbox" aria-label={group.title}>
                    {group.items.map(agent => (
                      <TxAgentItem
                        key={agent.id}
                        {...agent}
                        selected={agent.id === selectedId}
                        onSelect={onSelect}
                      />
                    ))}
                  </div>
                </div>
              ))
            )
          : (
              <div className="tx-agents-list__empty">
                <svg className="tx-agents-list__empty-glyph" viewBox="0 0 32 32" aria-hidden="true">
                  <path d="M18 10h2v2h-2zm-6 0h2v2h-2z" />
                  <path d="M26 20h-5v-2h1a2 2 0 0 0 2-2v-4h2v-2h-2V8a2 2 0 0 0-2-2h-2V2h-2v4h-4V2h-2v4h-2a2 2 0 0 0-2 2v2H6v2h2v4a2 2 0 0 0 2 2h1v2H6a2 2 0 0 0-2 2v8h2v-8h20v8h2v-8a2 2 0 0 0-2-2M10 8h12v8H10Zm3 10h6v2h-6Z" />
                </svg>
                <div className="tx-agents-list__empty-text">{emptyText}</div>
              </div>
            )}
    </div>
  )
})

TxAgentsList.displayName = 'TxAgentsList'
