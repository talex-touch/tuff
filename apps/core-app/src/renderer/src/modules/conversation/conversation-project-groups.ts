import type { LocalAiCliSessionSummary } from '@talex-touch/utils/transport/events/local-ai-cli'
import type { ConversationRecord } from '@talex-touch/utils/transport/sdk/domains/conversation'
import type { ProjectRecord } from '@talex-touch/utils/transport/sdk/domains/project'
import type { OrchestrationSessionState } from '@talex-touch/utils/types/session-orchestration'

export interface ConversationThreadRow {
  kind: 'conversation'
  key: string
  updatedAt: number
  conversation: ConversationRecord
  orchestrationState?: OrchestrationSessionState | null
  children?: ConversationThreadRow[]
}

export type ConversationProjectRow =
  | ConversationThreadRow
  | { kind: 'session'; key: string; updatedAt: number; session: LocalAiCliSessionSummary }

export interface ConversationProjectGroupOptions {
  /** Optional map of `childConversationId -> parentConversationId` for nested thread trees. */
  parentByConversationId?: ReadonlyMap<string, string>
  /** Optional map of `conversationId -> OrchestrationSessionState` for status dots. */
  stateByConversationId?: ReadonlyMap<string, OrchestrationSessionState>
}

export interface ConversationProjectGroup {
  key: string
  project: ProjectRecord | null
  rows: ConversationProjectRow[]
}

export interface ConversationProjectProjection {
  home: ConversationProjectGroup
  active: ConversationProjectGroup[]
  archived: ConversationProjectGroup[]
}

/** Pinned first, then most recently opened — the sidebar's folder order, also Home push's. */
export function orderProjects(left: ProjectRecord, right: ProjectRecord): number {
  if (left.pinned !== right.pinned) return left.pinned ? -1 : 1
  if (left.lastOpenedAt !== right.lastOpenedAt) return right.lastOpenedAt - left.lastOpenedAt
  return left.id.localeCompare(right.id)
}

function compareRows(left: ConversationProjectRow, right: ConversationProjectRow): number {
  return right.updatedAt - left.updatedAt || left.key.localeCompare(right.key)
}

function nestConversationRows(
  rows: readonly ConversationProjectRow[],
  parentByConversationId?: ReadonlyMap<string, string>
): ConversationProjectRow[] {
  if (!parentByConversationId || parentByConversationId.size === 0) {
    return [...rows].sort(compareRows)
  }

  const convRowById = new Map<string, ConversationThreadRow>()
  for (const row of rows) {
    if (row.kind === 'conversation') {
      convRowById.set(row.conversation.id, row)
    }
  }

  const childrenByParentId = new Map<string, ConversationThreadRow[]>()
  const nestedIds = new Set<string>()

  const createsCycle = (childId: string, candidateParentId: string): boolean => {
    let cursor: string | undefined = candidateParentId
    const visited = new Set<string>([childId])
    while (cursor) {
      if (visited.has(cursor)) return true
      visited.add(cursor)
      cursor = parentByConversationId.get(cursor)
    }
    return false
  }

  for (const row of rows) {
    if (row.kind !== 'conversation') continue
    const parentId = parentByConversationId.get(row.conversation.id)
    if (!parentId || parentId === row.conversation.id) continue
    if (!convRowById.has(parentId) || createsCycle(row.conversation.id, parentId)) continue
    nestedIds.add(row.conversation.id)
    const siblings = childrenByParentId.get(parentId)
    if (siblings) siblings.push(row)
    else childrenByParentId.set(parentId, [row])
  }

  const attachChildren = (row: ConversationThreadRow): ConversationThreadRow => {
    const directChildren = childrenByParentId.get(row.conversation.id)
    if (!directChildren || directChildren.length === 0) {
      return row
    }
    const sortedChildren = [...directChildren].sort(compareRows).map(attachChildren)
    return {
      ...row,
      children: sortedChildren
    }
  }

  const topLevel: ConversationProjectRow[] = []
  for (const row of rows) {
    if (row.kind === 'conversation') {
      if (nestedIds.has(row.conversation.id)) continue
      topLevel.push(attachChildren(row))
    } else {
      topLevel.push(row)
    }
  }
  return topLevel.sort(compareRows)
}

export function projectConversationGroups(
  projects: readonly ProjectRecord[],
  conversations: readonly ConversationRecord[],
  sessions: readonly LocalAiCliSessionSummary[],
  options?: ConversationProjectGroupOptions
): ConversationProjectProjection {
  const projectsById = new Map(projects.map((project) => [project.id, project]))
  const rowsByProject = new Map<string, ConversationProjectRow[]>()
  const homeRows: ConversationProjectRow[] = []

  const append = (projectId: string | null, row: ConversationProjectRow): void => {
    if (!projectId || !projectsById.has(projectId)) {
      homeRows.push(row)
      return
    }
    const rows = rowsByProject.get(projectId)
    if (rows) rows.push(row)
    else rowsByProject.set(projectId, [row])
  }

  const stateById = options?.stateByConversationId
  for (const conversation of conversations) {
    const orchestrationState = stateById?.get(conversation.id)
    append(conversation.projectId, {
      kind: 'conversation',
      key: `conversation:${conversation.id}`,
      updatedAt: conversation.updatedAt,
      conversation,
      ...(orchestrationState ? { orchestrationState } : {})
    })
  }
  for (const session of sessions) {
    append(session.projectId, {
      kind: 'session',
      key: `session:${session.sessionRef}`,
      updatedAt: session.lastSeenAt,
      session
    })
  }

  const toGroup = (project: ProjectRecord): ConversationProjectGroup => ({
    key: `project:${project.id}`,
    project,
    rows: nestConversationRows(rowsByProject.get(project.id) ?? [], options?.parentByConversationId)
  })
  const orderedProjects = [...projects].sort(orderProjects)
  return {
    home: {
      key: 'home',
      project: null,
      rows: nestConversationRows(homeRows, options?.parentByConversationId)
    },
    active: orderedProjects.filter((project) => !project.archived).map(toGroup),
    archived: orderedProjects.filter((project) => project.archived).map(toGroup)
  }
}
