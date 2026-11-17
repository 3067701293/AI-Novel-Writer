import type { MigrationImplementation } from './registry'

export const M07_SHARED_PROJECT_SQL = [
  'CREATE TABLE shared_project_changes (',
  'sequence INTEGER PRIMARY KEY AUTOINCREMENT,',
  'operation_id TEXT NOT NULL UNIQUE,',
  'payload_hash TEXT NOT NULL,',
  'reason TEXT NOT NULL,',
  'before_json TEXT NOT NULL,',
  'receipt_json TEXT NOT NULL,',
  "created_at TEXT NOT NULL DEFAULT (datetime('now'))",
  ');',
].join('\n')

export function createM07Migration(verify: MigrationImplementation['verify']): MigrationImplementation {
  return {
    id: 'M07', from: 7, to: 8, owner: 'shared-project',
    migrate: db => db.executeMigrationSql(M07_SHARED_PROJECT_SQL),
    verify,
  }
}
