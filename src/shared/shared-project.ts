import type { ProjectSessionContext } from './ipc-channels'

export type SharedProjectTarget =
  | { kind: 'config' }
  | { kind: 'architecture'; section: 'premise' | 'worldbuilding' | 'synopsis' }
  | { kind: 'characters' }
  | { kind: 'blueprint' | 'draft'; chapterNumber: number }

export interface SharedProjectDocument {
  target: SharedProjectTarget
  revision: string
  value: unknown
}

/** value is a patch for config/blueprint, a full roster for characters, or text. */
export interface SharedProjectMutation {
  target: SharedProjectTarget
  expectedRevision: string
  value: unknown
}

export interface SharedProjectCommit {
  operationId: string
  reason: string
  changes: SharedProjectMutation[]
}

export interface SharedProjectReceipt {
  operationId: string
  idempotent: boolean
  documents: SharedProjectDocument[]
}

export interface SharedProjectChangeEvent {
  projectSession: ProjectSessionContext
  operationId: string
  targets: SharedProjectTarget[]
}

export interface SharedProjectDescription {
  session: ProjectSessionContext
  name: string
  blueprints: number[]
  drafts: Array<{ id: number; chapterNumber: number; version: number; status: string }>
}

export interface SharedProjectHistoryItem {
  sequence: number
  operationId: string
  reason: string
  createdAt: string
}

export interface SharedProjectChannels {
  'shared-project:describe': { args: [projectPath: string]; return: SharedProjectDescription }
  'shared-project:read': { args: [target: SharedProjectTarget]; return: SharedProjectDocument }
  'shared-project:commit': { args: [request: SharedProjectCommit]; return: SharedProjectReceipt }
  'shared-project:history': {
    args: [options?: { before?: number; limit?: number }]
    return: SharedProjectHistoryItem[]
  }
  'shared-project:change': { args: [operationId: string]; return: unknown }
}

export interface SharedProjectEvents {
  'shared-project:changed': SharedProjectChangeEvent
}
