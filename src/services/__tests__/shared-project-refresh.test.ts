import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { refreshSharedProject } from '../shared-project-refresh'
import { useProjectStore } from '../../stores/project-store'
import { useEditorStore } from '../../stores/editor-store'
import { useCharacterStore } from '../../stores/character-store'
import { useDraftStore } from '../../stores/draft-store'
import { globalEventBus } from '../../shared/event-bus'
import type { NovelConfig, ProjectData } from '../../shared/ipc-channels'
import type { SharedProjectChangeEvent } from '../../shared/shared-project'

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../ipc-client', () => ({ ipc: { invokeWithProjectSession: mocks.invoke } }))
const session = { projectId: 'novel-A', leaseId: 'lease-A', projectPath: '/novels/A' }
const base = { genre: '奇幻', globalGuidance: '原指导', worldSetting: '原设定', wordsPerChapter: 2000 } as NovelConfig
function event(targets: SharedProjectChangeEvent['targets']): SharedProjectChangeEvent {
  return { projectSession: session, operationId: 'external-save', targets }
}
beforeEach(() => {
  mocks.invoke.mockReset()
  useEditorStore.setState({ tabs: [], draftLedgers: {}, activeTabId: null })
  useProjectStore.setState({ currentProject: { id: session.projectId, sessionLease: session.leaseId,
    path: session.projectPath, name: '测试小说', novelConfig: { ...base } } as ProjectData })
  vi.spyOn(useProjectStore.getState(), 'refreshFileTree').mockResolvedValue()
  vi.spyOn(useCharacterStore.getState(), 'load').mockResolvedValue()
  vi.spyOn(useDraftStore.getState(), 'loadAllDrafts').mockResolvedValue()
})
afterEach(() => {
  vi.restoreAllMocks()
  useEditorStore.setState({ tabs: [], draftLedgers: {} })
  useProjectStore.setState({ currentProject: null })
})

it('adopts clean saved config without marking it as a new unsaved edit', async () => {
  mocks.invoke.mockResolvedValue({ value: { ...base, worldSetting: '新世界观' } })
  await refreshSharedProject(event([{ kind: 'config' }]))
  expect(useProjectStore.getState().currentProject?.novelConfig.worldSetting).toBe('新世界观')
  expect(useEditorStore.getState().draftLedgers.config).toBeUndefined()
})
it('keeps local config edits while receiving unrelated and conflicting external changes', async () => {
  useProjectStore.getState().updateNovelConfig({ globalGuidance: '本地未保存指导' })
  mocks.invoke.mockResolvedValue({ value: { ...base, globalGuidance: '外部指导', worldSetting: '外部设定' } })
  await refreshSharedProject(event([{ kind: 'config' }]))
  expect(useProjectStore.getState().currentProject?.novelConfig).toMatchObject({
    globalGuidance: '本地未保存指导', worldSetting: '外部设定',
  })
  expect(useEditorStore.getState().draftLedgers.config).toContain('本地未保存指导')
})
it('refreshes a clean architecture tab opened by the existing UI and preserves dirty tabs', async () => {
  useEditorStore.setState({ tabs: [
    { id: 'clean', name: '世界观', type: 'arch-file', filePath: 'ai-novel://core/worldbuilding',
      projectKey: session.projectPath, content: '旧内容', savedContent: '旧内容' },
    { id: 'dirty', name: '未保存世界观', type: 'arch-file', filePath: 'ai-novel://core/worldbuilding',
      projectKey: session.projectPath, content: '本地编辑', dirty: true },
  ] })
  mocks.invoke.mockResolvedValue({ value: '外部已保存的世界观' })
  await refreshSharedProject(event([{ kind: 'architecture', section: 'worldbuilding' }]))
  expect(useEditorStore.getState().tabs[0]).toMatchObject({ content: '外部已保存的世界观', savedContent: '外部已保存的世界观' })
  expect(useEditorStore.getState().tabs[1]).toMatchObject({ content: '本地编辑', dirty: true })
})
it('drops an old notification and late read after reopening the same path', async () => {
  useProjectStore.setState(state => ({ currentProject: { ...state.currentProject!, sessionLease: 'new-lease' } }))
  await refreshSharedProject(event([{ kind: 'config' }]))
  expect(mocks.invoke).not.toHaveBeenCalled()
  useProjectStore.setState(state => ({ currentProject: { ...state.currentProject!, sessionLease: session.leaseId } }))
  let finish!: (value: unknown) => void
  mocks.invoke.mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const refreshing = refreshSharedProject(event([{ kind: 'config' }]))
  useProjectStore.setState(state => ({ currentProject: { ...state.currentProject!, sessionLease: 'new-lease' } }))
  finish({ value: { ...base, worldSetting: '过期内容' } })
  await refreshing
  expect(useProjectStore.getState().currentProject?.novelConfig.worldSetting).toBe('原设定')
})
it('reloads new draft versions and tells the stage views about character edits', async () => {
  mocks.invoke.mockResolvedValue({ value: { status: 'ready', renderedMarkdown: '最新角色全文' } })
  useEditorStore.setState({ tabs: [{ id: 'cast-text', name: '角色名单全文', type: 'arch-file',
    filePath: 'ai-novel://core/characters', projectKey: session.projectPath, content: '原角色全文' }] })
  const updated = vi.fn(), off = globalEventBus.on('ARCH_FILE_UPDATED', updated)
  try {
    await refreshSharedProject(event([{ kind: 'characters' }, { kind: 'draft', chapterNumber: 2 }]))
    expect(useCharacterStore.getState().load).toHaveBeenCalledWith(session.projectPath, session)
    expect(useDraftStore.getState().loadAllDrafts).toHaveBeenCalledWith(session.projectPath, session)
    expect(updated).toHaveBeenCalledWith(expect.objectContaining({ fileName: 'characters.md', projectSession: session }))
    expect(useEditorStore.getState().tabs[0]).toMatchObject({ content: '最新角色全文', savedContent: '最新角色全文' })
  } finally { off() }
})
