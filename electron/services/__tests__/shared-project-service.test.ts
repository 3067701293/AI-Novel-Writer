import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { afterEach, expect, it, vi } from 'vitest'
import { prepareCanonicalStorageFixture } from '../../../test/helpers/canonical-project-fixture'
import { SharedProjectService } from '../shared-project-service'
import { ProjectCoreRepository } from '../../repositories/project-core-repository'
import { BlueprintRepository } from '../../repositories/blueprint-repository'
import { CharacterRosterRepository, refreshCharacterIdentityProjection } from '../../repositories/character-roster-repository'
import type { SharedProjectCommit, SharedProjectTarget } from '../../../src/shared/shared-project'
import type { ProjectSessionContext } from '../../../src/shared/ipc-channels'
import { getDesktopMigrationRegistry, CURRENT_DESKTOP_SCHEMA_VERSION } from '../../migrations/desktop-registry'
import { sqliteSchemaFingerprint } from '../../migrations/sqlite-schema-adapter'
import { startSharedProjectServer } from '../shared-project-server'

const Database = createRequire(import.meta.url)('better-sqlite3') as typeof import('better-sqlite3')
const cleanup: Array<() => void> = []
afterEach(() => cleanup.splice(0).forEach(dispose => dispose()))

function fixture() {
  const base = path.resolve('.runtime/.cache/shared-project-tests')
  fs.mkdirSync(base, { recursive: true })
  const root = fs.mkdtempSync(path.join(base, 'novel-'))
  prepareCanonicalStorageFixture(root)
  const db = new Database(path.join(root, '.ai-novel', 'project.db'))
  db.pragma('foreign_keys=ON')
  db.exec("INSERT INTO project_core(id,project_name,total_chapters,words_per_chapter) VALUES('main','测试小说',20,2000)")
  db.exec("INSERT INTO characters(character_id,name,role,motivation) VALUES('hero','林舟','protagonist','寻找亲人')")
  db.transaction(() => refreshCharacterIdentityProjection(db))()
  let active: ProjectSessionContext = { projectId: 'test-novel', leaseId: 'lease-one', projectPath: root }
  const changed = vi.fn()
  const service = new SharedProjectService({
    connect(projectPath) { if (projectPath !== root) throw new Error('SHARED_PROJECT_NOT_OPEN'); return { ...active } },
    database(session) {
      if (JSON.stringify(session) !== JSON.stringify(active)) throw new Error('PROJECT_SESSION_STALE')
      return db
    },
    changed,
  })
  cleanup.push(() => { db.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const session = service.describe(root).session
  const change = (target: SharedProjectTarget, value: unknown) =>
    ({ target, expectedRevision: service.read(active, target).revision, value })
  return { root, db, service, session, change, changed, reopen() { active = { ...active, leaseId: 'lease-two' } } }
}

it('shares all five author domains in one commit, with actual DB effects and before/after history', () => {
  const f = fixture(), roster = CharacterRosterRepository.read(f.db)
  roster.entries[0].motivation = '先保护妹妹，再寻找父亲'
  const result = f.service.commit(f.session, { operationId: 'outline-and-cast', reason: '采用新动机',
    changes: [
      f.change({ kind: 'config' }, { narrativePOV: 'first_person', globalGuidance: '保持克制' }),
      f.change({ kind: 'architecture', section: 'worldbuilding' }, '故事发生在矿山王国。'),
      f.change({ kind: 'characters' }, roster.entries),
      f.change({ kind: 'blueprint', chapterNumber: 3 }, { title: '归途', characters: ['林舟'] }),
      f.change({ kind: 'draft', chapterNumber: 3 }, '林舟在山口停住脚步。'),
    ] })
  expect(result.documents).toHaveLength(5)
  expect(ProjectCoreRepository.get(f.db)).toMatchObject({ narrativePov: 'first_person', worldbuilding: '故事发生在矿山王国。' })
  expect(CharacterRosterRepository.read(f.db).entries[0]).toMatchObject({ characterId: 'hero', motivation: '先保护妹妹，再寻找父亲' })
  expect(BlueprintRepository.getAll(f.db)[0]).toMatchObject({ chapterNumber: 3, title: '归途' })
  expect(f.service.read(f.session, { kind: 'draft', chapterNumber: 3 }).value).toMatchObject({ version: 1, content: '林舟在山口停住脚步。' })
  expect(f.changed).toHaveBeenCalledOnce()
  expect(f.service.history(f.session)).toMatchObject([{ operationId: 'outline-and-cast', reason: '采用新动机' }])
  expect(f.service.change(f.session, 'outline-and-cast')).toMatchObject({
    before: [expect.objectContaining({ target: { kind: 'config' } }), expect.anything(), expect.anything(),
      expect.objectContaining({ value: null }), expect.objectContaining({ value: null })],
  })
})

it('rejects stale reads after a GUI-side save without saving the other changes', () => {
  const f = fixture(), config = f.change({ kind: 'config' }, { wordsPerChapter: 3000 })
  ProjectCoreRepository.update({ wordsPerChapter: 2500 }, f.db)
  expect(() => f.service.commit(f.session, { operationId: 'stale', reason: '旧请求',
    changes: [f.change({ kind: 'architecture', section: 'premise' }, '不会保存'), config],
  })).toThrow('SHARED_PROJECT_REVISION_CONFLICT')
  expect(ProjectCoreRepository.get(f.db)).toMatchObject({ wordsPerChapter: 2500, premise: '' })
  expect(f.service.history(f.session)).toEqual([])
  expect(f.changed).not.toHaveBeenCalled()
})

it('rolls back identities, projections, config and audit if a later item fails', () => {
  const f = fixture(), roster = CharacterRosterRepository.read(f.db), original = structuredClone(roster)
  roster.entries[0].name = '林远'
  expect(() => f.service.commit(f.session, { operationId: 'rollback', reason: '无效跨对象修改',
    changes: [
      f.change({ kind: 'characters' }, roster.entries),
      f.change({ kind: 'config' }, { worldSetting: '不会保存' }),
      f.change({ kind: 'blueprint', chapterNumber: 1 }, { notes: '不能伪造定稿摘要' }),
    ],
  })).toThrow('SHARED_PROJECT_FIELD_NOT_EDITABLE')
  expect(CharacterRosterRepository.read(f.db)).toEqual(original)
  expect(ProjectCoreRepository.get(f.db)?.worldSetting).toBe('')
  expect(f.service.history(f.session)).toEqual([])
  expect(f.changed).not.toHaveBeenCalled()
})

it('creates new prose versions and retries idempotently without overwriting later work', () => {
  const f = fixture()
  const original: SharedProjectCommit = { operationId: 'first-prose', reason: '第一稿',
    changes: [f.change({ kind: 'draft', chapterNumber: 1 }, '第一版正文。')] }
  const first = f.service.commit(f.session, original)
  f.db.exec("UPDATE drafts SET status='finalized' WHERE chapter_number=1")
  f.service.commit(f.session, { operationId: 'second-prose', reason: '改写',
    changes: [f.change({ kind: 'draft', chapterNumber: 1 }, '第二版正文。')] })
  expect(f.service.commit(f.session, original)).toEqual({ ...first, idempotent: true })
  expect(f.service.describe(f.root).drafts).toMatchObject([
    { version: 1, status: 'finalized' }, { version: 2, status: 'draft' },
  ])
  expect(f.service.read(f.session, { kind: 'draft', chapterNumber: 1 }).value).toMatchObject({ content: '第二版正文。' })
  expect(() => f.service.commit(f.session, { ...original, reason: '相同ID不同内容' })).toThrow('SHARED_PROJECT_OPERATION_CONFLICT')
  expect(f.changed).toHaveBeenCalledTimes(2)
})

it('fences reopened sessions and never connects another novel', () => {
  const f = fixture(), request = { operationId: 'wrong-session', reason: '旧会话',
    changes: [f.change({ kind: 'config' }, { worldSetting: '不会写入' })] }
  f.reopen()
  expect(() => f.service.commit(f.session, request)).toThrow('PROJECT_SESSION_STALE')
  expect(() => f.service.describe(path.join(f.root, 'other'))).toThrow('SHARED_PROJECT_NOT_OPEN')
  const current = f.service.describe(f.root)
  expect(current.session.leaseId).toBe('lease-two')
  expect(f.service.history(current.session)).toEqual([])
})

it('registers the audit table in the real schema catalog for recognized reopening', () => {
  const f = fixture()
  expect(f.db.pragma('user_version', { simple: true })).toBe(CURRENT_DESKTOP_SCHEMA_VERSION)
  expect(getDesktopMigrationRegistry().recognizedSchemas).toContainEqual({
    version: CURRENT_DESKTOP_SCHEMA_VERSION, fingerprint: sqliteSchemaFingerprint(f.db),
  })
})

it('runs the real MCP child through authenticated loopback RPC into the project database', async () => {
  const f = fixture(), connection = path.join(f.root, 'test-connection.json')
  const stop = await startSharedProjectServer(f.service, connection)
  const child = spawn(process.execPath, ['tools/shared-project/mcp.mjs', '--project', f.root,
    '--connection-file', connection], { stdio: 'pipe' })
  const exit = new Promise<void>(resolve => child.once('exit', () => resolve()))
  const waiting = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>()
  const lines = createInterface({ input: child.stdout })
  let id = 0
  lines.on('line', line => {
    const message = JSON.parse(line) as { id: number; result?: unknown; error?: unknown }
    const pending = waiting.get(message.id)
    if (!pending) return
    waiting.delete(message.id)
    if (message.error) pending.reject(new Error(JSON.stringify(message.error)))
    else pending.resolve(message.result)
  })
  const call = (method: string, params: unknown): Promise<unknown> => new Promise((resolve, reject) => {
    const requestId = ++id
    const timer = setTimeout(() => { waiting.delete(requestId); reject(new Error('MCP_TEST_TIMEOUT')) }, 5000)
    waiting.set(requestId, { resolve: value => { clearTimeout(timer); resolve(value) },
      reject: error => { clearTimeout(timer); reject(error) } })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) + '\n')
  })
  const tool = async (name: string, args: unknown = {}) => await call('tools/call', { name, arguments: args }) as {
    isError?: boolean; content: Array<{ text: string }>
  }
  try {
    expect(fs.statSync(connection).mode & 0o777).toBe(0o600)
    await call('initialize', { protocolVersion: '2025-06-18' })
    const connected = await tool('connect_project')
    expect(JSON.parse(connected.content[0].text).session).toEqual(f.session)
    const initial = JSON.parse((await tool('read_project_document', { target: { kind: 'config' } })).content[0].text)
    ProjectCoreRepository.update({ globalGuidance: '界面刚保存的指导' }, f.db)
    const rejected = await tool('commit_project_changes', { operationId: 'old-read', reason: '过期读',
      changes: [{ target: { kind: 'config' }, expectedRevision: initial.revision, value: { worldSetting: '不会保存' } }] })
    expect(rejected.isError).toBe(true)
    expect(rejected.content[0].text).toContain('SHARED_PROJECT_REVISION_CONFLICT')
    const latest = JSON.parse((await tool('read_project_document', { target: { kind: 'config' } })).content[0].text)
    const request = { operationId: 'desktop-save', reason: '桌面 Agent 确认的新世界观',
      changes: [{ target: { kind: 'config' }, expectedRevision: latest.revision, value: { worldSetting: '山城' } }] }
    expect((await tool('commit_project_changes', request)).isError).not.toBe(true)
    expect(JSON.parse((await tool('commit_project_changes', request)).content[0].text).idempotent).toBe(true)
    expect(ProjectCoreRepository.get(f.db)).toMatchObject({ worldSetting: '山城', globalGuidance: '界面刚保存的指导' })
    expect(f.changed).toHaveBeenCalledOnce()
    expect(JSON.parse((await tool('list_project_changes')).content[0].text)).toMatchObject([{ operationId: 'desktop-save' }])
  } finally {
    lines.close()
    child.kill()
    await exit
    await stop()
  }
  expect(fs.existsSync(connection)).toBe(false)
})
