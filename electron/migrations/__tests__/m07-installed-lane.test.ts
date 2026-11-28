import { createRequire } from 'node:module'
import { expect, it } from 'vitest'
import { initializeLegacyBaselineSchema } from '../baseline-schema'
import { getDesktopMigrationRegistry } from '../desktop-registry'
import { createMigrationRegistry } from '../registry'
import { migrateSchema, verifySchema } from '../runner'
import { SqliteSchemaAdapter, sqliteSchemaFingerprint } from '../sqlite-schema-adapter'
import { assertPortableSourceSchema } from '../../services/portable-project-format'

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
function fixture() {
  const db = new Database(':memory:')
  db.pragma('foreign_keys=ON')
  initializeLegacyBaselineSchema(db)
  migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), 7)
  db.prepare('INSERT INTO contents(body) VALUES(?)').run('原有正文\r\n保留空白')
  return db
}
it('keeps schema7 backup validation and migrates live projects without changing author content', () => {
  const db = fixture()
  try {
    expect(assertPortableSourceSchema(db, 7)).toEqual({ tables: 51, fields: 481 })
    expect(() => assertPortableSourceSchema(db)).toThrow('PORTABLE_SCHEMA_UNSUPPORTED')
    const before = db.prepare('SELECT * FROM contents').all()
    expect(migrateSchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), 8).completedSteps).toEqual(['M07'])
    expect(db.prepare('SELECT * FROM contents').all()).toEqual(before)
    expect(db.prepare('SELECT * FROM shared_project_changes').all()).toEqual([])
    expect(assertPortableSourceSchema(db)).toEqual({ tables: 52, fields: 488 })
    expect(verifySchema(new SqliteSchemaAdapter(db), getDesktopMigrationRegistry(), 8).version).toBe(8)
  } finally { db.close() }
})
it('rolls back a failed M07 verification and remains a recognized unmodified schema7 project', () => {
  const db = fixture()
  try {
    const original = getDesktopMigrationRegistry(), fingerprint = sqliteSchemaFingerprint(db)
    const rejected = createMigrationRegistry(original.implementations.map(step => step.id === 'M07'
      ? { ...step, verify: () => false } : step), original.recognizedSchemas)
    expect(() => migrateSchema(new SqliteSchemaAdapter(db), rejected, 8)).toThrow('MIGRATION_VERIFICATION_FAILED')
    expect(sqliteSchemaFingerprint(db)).toBe(fingerprint)
    expect(db.pragma('user_version', { simple: true })).toBe(7)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name='shared_project_changes'").get()).toBeUndefined()
    expect(verifySchema(new SqliteSchemaAdapter(db), original, 7).version).toBe(7)
  } finally { db.close() }
})
