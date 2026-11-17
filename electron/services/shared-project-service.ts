import { createHash } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { NovelConfig, ProjectSessionContext } from '../../src/shared/ipc-channels'
import type {
  SharedProjectCommit, SharedProjectDescription, SharedProjectDocument, SharedProjectHistoryItem,
  SharedProjectReceipt, SharedProjectTarget, SharedProjectChangeEvent,
} from '../../src/shared/shared-project'
import { CREATIVE_STRATEGIES } from '../../src/shared/reasoning-types'
import { ProjectCoreRepository, type ProjectCoreData } from '../repositories/project-core-repository'
import { BlueprintRepository, type BlueprintData } from '../repositories/blueprint-repository'
import { DraftRepository } from '../repositories/draft-repository'
import { CharacterRosterRepository } from '../repositories/character-roster-repository'
import { commitAuthorCharacterRoster } from './character-roster-author'
import type { CharacterRosterEntry } from '../../src/shared/character-roster'
import { countDraftUnits } from '../../src/shared/draft-units'

export interface SharedProjectServiceOptions {
  connect: (projectPath: string) => ProjectSessionContext
  database: (session: ProjectSessionContext) => Database.Database
  changed: (event: SharedProjectChangeEvent) => void
}

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
function requireCondition(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code)
}
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (!object(value)) return value
  return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined)
    .map(key => [key, canonical(value[key])]))
}
function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}
function targetKey(target: SharedProjectTarget): string {
  requireCondition(object(target), 'SHARED_PROJECT_TARGET_INVALID')
  if (target.kind === 'config' || target.kind === 'characters') return target.kind
  if (target.kind === 'architecture') {
    requireCondition(['premise', 'worldbuilding', 'synopsis'].includes(target.section), 'SHARED_PROJECT_TARGET_INVALID')
    return 'architecture:' + target.section
  }
  requireCondition(['blueprint', 'draft'].includes(target.kind)
    && Number.isSafeInteger(target.chapterNumber) && target.chapterNumber > 0, 'SHARED_PROJECT_TARGET_INVALID')
  return target.kind + ':' + target.chapterNumber
}

export function sharedNovelConfig(core: ProjectCoreData): NovelConfig {
  return {
    genre: core.genre, subGenre: core.subGenre, targetAudience: core.targetAudience,
    totalChapters: core.totalChapters, wordsPerChapter: core.wordsPerChapter,
    writingLanguage: core.writingLanguage, creativeStrategy: core.creativeStrategy,
    narrativeThreadDormantChapterThreshold: core.narrativeThreadDormantChapterThreshold,
    plotStructure: core.plotStructure as NovelConfig['plotStructure'],
    narrativePOV: core.narrativePov as NovelConfig['narrativePOV'],
    writingStyle: core.writingStyle, referenceWorks: core.referenceWorks,
    globalGuidance: core.globalGuidance, goldenFinger: core.goldenFinger,
    coreOutline: core.coreOutline, worldSetting: core.worldSetting, protagonistProfile: core.protagonistProfile,
  }
}

const configText = new Set(['genre', 'subGenre', 'targetAudience', 'writingStyle', 'referenceWorks',
  'globalGuidance', 'goldenFinger', 'coreOutline', 'worldSetting', 'protagonistProfile'])
const configNumbers = new Set(['totalChapters', 'wordsPerChapter', 'narrativeThreadDormantChapterThreshold'])
const configEnums: Record<string, readonly string[]> = {
  writingLanguage: ['zh-CN', 'en-US'], creativeStrategy: CREATIVE_STRATEGIES,
  plotStructure: ['three_act', 'heros_journey', 'save_the_cat', 'kishotenketsu', 'multi_thread', 'freeform'],
  narrativePOV: ['third_limited', 'first_person', 'third_omniscient', 'multi_pov'],
}
const blueprintText = new Set(['title', 'role', 'purpose', 'keyEvents', 'suspenseHook', 'userGuidance'])

function validatedPatch(value: unknown, kind: 'config' | 'blueprint'): Record<string, unknown> {
  requireCondition(object(value) && Object.keys(value).length > 0, 'SHARED_PROJECT_PATCH_REQUIRED')
  for (const [key, field] of Object.entries(value)) {
    if ((kind === 'config' ? configText : blueprintText).has(key)) {
      requireCondition(typeof field === 'string', 'SHARED_PROJECT_FIELD_INVALID')
    } else if (kind === 'config' && configNumbers.has(key)) {
      requireCondition(Number.isSafeInteger(field) && Number(field) > 0, 'SHARED_PROJECT_FIELD_INVALID')
    } else if (kind === 'config' && Object.hasOwn(configEnums, key)) {
      requireCondition(typeof field === 'string' && configEnums[key].includes(field), 'SHARED_PROJECT_FIELD_INVALID')
    } else if (kind === 'blueprint' && key === 'characters') {
      requireCondition(Array.isArray(field) && field.every(item => typeof item === 'string' && item.trim()), 'SHARED_PROJECT_FIELD_INVALID')
    } else throw new Error('SHARED_PROJECT_FIELD_NOT_EDITABLE:' + key)
  }
  return value
}

/** One captured project DB; no SQL, arbitrary paths, or model credentials cross the boundary. */
export class SharedProjectService {
  constructor(private readonly options: SharedProjectServiceOptions) {}

  describe(projectPath: string): SharedProjectDescription {
    const session = this.options.connect(projectPath)
    const db = this.options.database(session)
    const core = ProjectCoreRepository.get(db)
    requireCondition(core, 'PROJECT_NOT_OPEN')
    return {
      session, name: core.projectName,
      blueprints: BlueprintRepository.getAll(db).map(item => item.chapterNumber),
      drafts: db.prepare('SELECT id,chapter_number AS chapterNumber,version,status FROM drafts ORDER BY chapter_number,version').all() as SharedProjectDescription['drafts'],
    }
  }

  read(session: ProjectSessionContext, target: SharedProjectTarget): SharedProjectDocument {
    return this.readFrom(this.options.database(session), target)
  }

  private readFrom(db: Database.Database, target: SharedProjectTarget): SharedProjectDocument {
    targetKey(target)
    let value: unknown
    const core = ProjectCoreRepository.get(db)
    requireCondition(core, 'PROJECT_NOT_OPEN')
    switch (target.kind) {
      case 'config': value = sharedNovelConfig(core); break
      case 'architecture': value = core[target.section]; break
      case 'characters': value = CharacterRosterRepository.read(db); break
      case 'blueprint':
        value = BlueprintRepository.getByChapter(target.chapterNumber, db)
        break
      case 'draft':
        value = db.prepare([
          'SELECT d.id,d.chapter_number AS chapterNumber,d.version,d.status,c.body AS content',
          'FROM drafts d JOIN contents c ON c.id=d.content_id',
          'WHERE d.chapter_number=? ORDER BY d.version DESC,d.id DESC LIMIT 1',
        ].join(' ')).get(target.chapterNumber) ?? null
    }
    return { target, revision: hash({ target, value }), value }
  }

  commit(session: ProjectSessionContext, request: SharedProjectCommit): SharedProjectReceipt {
    requireCondition(object(request) && typeof request.operationId === 'string'
      && request.operationId.trim() && request.operationId.length <= 150
      && typeof request.reason === 'string' && request.reason.trim() && request.reason.length <= 2000
      && Array.isArray(request.changes) && request.changes.length > 0 && request.changes.length <= 50,
    'SHARED_PROJECT_COMMIT_INVALID')
    const keys = request.changes.map(change => {
      requireCondition(object(change) && typeof change.expectedRevision === 'string'
        && /^[a-f0-9]{64}$/u.test(change.expectedRevision), 'SHARED_PROJECT_REVISION_REQUIRED')
      return targetKey(change.target)
    })
    requireCondition(new Set(keys).size === keys.length, 'SHARED_PROJECT_DUPLICATE_TARGET')
    const db = this.options.database(session)
    const payloadHash = hash({ projectId: session.projectId, request })
    const receipt = db.transaction(() => {
      this.options.database(session)
      const previous = db.prepare('SELECT payload_hash,receipt_json FROM shared_project_changes WHERE operation_id=?')
        .get(request.operationId) as { payload_hash: string; receipt_json: string } | undefined
      if (previous) {
        requireCondition(previous.payload_hash === payloadHash, 'SHARED_PROJECT_OPERATION_CONFLICT')
        return { ...JSON.parse(previous.receipt_json) as SharedProjectReceipt, idempotent: true }
      }
      const before = request.changes.map(change => this.readFrom(db, change.target))
      for (const [index, change] of request.changes.entries()) {
        requireCondition(before[index].revision === change.expectedRevision, 'SHARED_PROJECT_REVISION_CONFLICT:' + keys[index])
      }
      for (const [index, change] of request.changes.entries()) {
        this.apply(db, session, request.operationId, index, change.target, change.value, before[index].value)
      }
      const result: SharedProjectReceipt = {
        operationId: request.operationId, idempotent: false,
        documents: request.changes.map(change => this.readFrom(db, change.target)),
      }
      db.prepare('INSERT INTO shared_project_changes(operation_id,payload_hash,reason,before_json,receipt_json) VALUES(?,?,?,?,?)')
        .run(request.operationId, payloadHash, request.reason, JSON.stringify(before), JSON.stringify(result))
      return result
    }).immediate()
    if (!receipt.idempotent) {
      // Notification failure must never turn an already committed save into a reported failure.
      try { this.options.changed({ projectSession: session, operationId: request.operationId,
        targets: request.changes.map(change => change.target) }) } catch { /* read/history remain authoritative */ }
    }
    return receipt
  }

  private apply(db: Database.Database, session: ProjectSessionContext, operationId: string, index: number,
    target: SharedProjectTarget, value: unknown, before: unknown): void {
    switch (target.kind) {
      case 'config': {
        const patch = validatedPatch(value, 'config')
        ProjectCoreRepository.update(Object.fromEntries(Object.entries(patch)
          .map(([key, entry]) => [key === 'narrativePOV' ? 'narrativePov' : key, entry])), db)
        break
      }
      case 'architecture':
        requireCondition(typeof value === 'string', 'SHARED_PROJECT_TEXT_REQUIRED')
        ProjectCoreRepository.update({ [target.section]: value }, db)
        break
      case 'blueprint': {
        const patch = validatedPatch(value, 'blueprint')
        const base = before as BlueprintData | null
        BlueprintRepository.upsert({
          chapterNumber: target.chapterNumber, title: '', role: '', purpose: '', keyEvents: '',
          characters: [], suspenseHook: '', userGuidance: '', notes: '', notesUpdatedAt: '',
          ...base, ...patch,
        } as BlueprintData, db)
        break
      }
      case 'characters': {
        requireCondition(Array.isArray(value), 'SHARED_PROJECT_ROSTER_REQUIRED')
        const roster = CharacterRosterRepository.read(db)
        commitAuthorCharacterRoster(db, {
          operationId: 'shared:' + operationId + ':' + index, schemaVersion: 1, intent: 'manual_edit',
          expectedRevision: roster.revision, expectedIdentityRevision: roster.identityRevision,
          entries: value as CharacterRosterEntry[],
        }, { projectId: session.projectId, epoch: session.leaseId }, () => { this.options.database(session) })
        break
      }
      case 'draft': {
        requireCondition(typeof value === 'string' && value.trim(), 'SHARED_PROJECT_TEXT_REQUIRED')
        DraftRepository.create({
          chapterNumber: target.chapterNumber, source: before ? 'rewrite' : 'write', content: value,
          wordCount: countDraftUnits(value),
        }, db)
      }
    }
  }

  history(session: ProjectSessionContext, options: { before?: number; limit?: number } = {}): SharedProjectHistoryItem[] {
    const db = this.options.database(session)
    requireCondition(Number.isSafeInteger(options.limit ?? 20) && (options.limit ?? 20) > 0
      && (options.limit ?? 20) <= 100 && Number.isSafeInteger(options.before ?? Number.MAX_SAFE_INTEGER),
    'SHARED_PROJECT_HISTORY_INVALID')
    return db.prepare([
      'SELECT sequence,operation_id AS operationId,reason,created_at AS createdAt FROM shared_project_changes',
      'WHERE sequence < ? ORDER BY sequence DESC LIMIT ?',
    ].join(' ')).all(options.before ?? Number.MAX_SAFE_INTEGER, options.limit ?? 20) as SharedProjectHistoryItem[]
  }

  change(session: ProjectSessionContext, operationId: string): unknown {
    const row = this.options.database(session).prepare(
      'SELECT reason,created_at AS createdAt,before_json,receipt_json FROM shared_project_changes WHERE operation_id=?',
    ).get(operationId) as { reason: string; createdAt: string; before_json: string; receipt_json: string } | undefined
    requireCondition(row, 'SHARED_PROJECT_CHANGE_NOT_FOUND')
    return { operationId, reason: row.reason, createdAt: row.createdAt,
      before: JSON.parse(row.before_json), receipt: JSON.parse(row.receipt_json) }
  }
}
