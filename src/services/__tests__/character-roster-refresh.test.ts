import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CharacterRosterSnapshot } from '../../shared/character-roster'
import { EMPTY_CARD, useCharacterStore, type CharacterCard } from '../../stores/character-store'
import { useProjectStore } from '../../stores/project-store'
import { useEditorStore } from '../../stores/editor-store'
import { openBuiltinEditor } from '../../stores/open-builtin-editor'
import { characterRosterEntryFromCard } from '../character-roster-client'
import { refreshCharacterRosterIfStale } from '../character-roster-refresh'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../ipc-client', () => ({ ipc: { invokeWithProjectSession: invoke } }))
const session = { projectId: 'cast', projectPath: '/novels/cast', leaseId: 'current' }
const cards: CharacterCard[] = ['林岚', '周叔', '父亲', '秦泊', '陈禾', '叶澄']
  .map((name, index) => ({ ...EMPTY_CARD, characterId: `character-${index}`, name }))
const snapshot = (entries: CharacterCard[], revision: number): CharacterRosterSnapshot => ({
  schemaVersion: 1, revision, identityRevision: revision, status: entries.length ? 'ready' : 'empty',
  migrationState: 'ready', entries: entries.map(characterRosterEntryFromCard),
  renderedMarkdown: entries.map(card => card.name).join('、'), projectionHash: 'projection', factHash: 'facts', nameOnlyFactHash: 'names',
})
const initial = [useProjectStore, useCharacterStore, useEditorStore].map(store => store.getState())
beforeEach(() => {
  invoke.mockReset()
  useProjectStore.setState({ currentProject: { id: session.projectId, path: session.projectPath, sessionLease: session.leaseId, novelConfig: {} } as never })
  useEditorStore.setState({ draftLedgers: {}, tabs: [], activeTabId: null })
  useCharacterStore.getState().reset()
})
afterEach(() => {
  useProjectStore.setState(initial[0] as never, true)
  useCharacterStore.setState(initial[1] as never, true)
  useEditorStore.setState(initial[2] as never, true)
})

describe('cast cache reconciliation', () => {
  it('loads six adopted identities when the confirmed snapshot is newer than the empty cache', async () => {
    invoke.mockResolvedValueOnce(snapshot([], 0))
    await useCharacterStore.getState().load(session.projectPath, session)
    invoke.mockResolvedValueOnce(snapshot(cards, 1))
    await refreshCharacterRosterIfStale(session, snapshot(cards, 1))
    expect(useCharacterStore.getState().characters.map(card => card.characterId)).toEqual(cards.map(card => card.characterId))
    expect(useCharacterStore.getState().selectedId).toBe(cards[0].characterId)
    expect(invoke.mock.calls.every(([, channel]) => channel === 'db:character-roster-read')).toBe(true)
    await refreshCharacterRosterIfStale(session, snapshot(cards, 1))
    expect(invoke).toHaveBeenCalledTimes(2)
  })

  it('preserves unsaved author edits while bringing newly adopted characters into the same cache', async () => {
    invoke.mockResolvedValueOnce(snapshot(cards.slice(0, 1), 1))
    await useCharacterStore.getState().load(session.projectPath, session)
    useCharacterStore.getState().updateField(cards[0].characterId!, 'notes', '作者还没有保存的备注')
    invoke.mockResolvedValueOnce(snapshot(cards, 2))
    await refreshCharacterRosterIfStale(session, snapshot(cards, 2))
    expect(useCharacterStore.getState().characters).toHaveLength(6)
    expect(useCharacterStore.getState().characters[0].notes).toBe('作者还没有保存的备注')
  })

  it('refreshes an explicit cast navigation even when its tab already exists', async () => {
    invoke.mockResolvedValue(snapshot(cards, 1))
    openBuiltinEditor('character-editor', '角色名单', 'character')
    await vi.waitFor(() => expect(useCharacterStore.getState().characters).toHaveLength(6))
    invoke.mockClear()
    openBuiltinEditor('character-editor', '角色名单', 'character')
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
    expect(useEditorStore.getState().tabs).toHaveLength(1)
  })

  it('ignores an old same-path lease, including a read that finishes after reopening', async () => {
    await refreshCharacterRosterIfStale({ ...session, leaseId: 'old' }, snapshot(cards, 1))
    expect(invoke).not.toHaveBeenCalled()
    let resolve!: (value: CharacterRosterSnapshot) => void
    invoke.mockImplementationOnce(() => new Promise<CharacterRosterSnapshot>(accept => { resolve = accept }))
    const pending = refreshCharacterRosterIfStale(session, snapshot(cards, 1))
    useProjectStore.setState({ currentProject: { ...useProjectStore.getState().currentProject!, sessionLease: 'reopened' } })
    resolve(snapshot(cards, 1))
    await pending
    expect(useCharacterStore.getState().characters).toEqual([])
  })
})
